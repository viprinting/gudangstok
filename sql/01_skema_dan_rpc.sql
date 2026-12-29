-- =============================================================================
-- TAHAP 2: Skema SQL, Storage Privat, RLS Immutable, & RPC Gudang
-- File   : sql/01_skema_dan_rpc.sql
-- Target : SQL Editor Supabase (PostgreSQL) — IDEMPOTENT & ATOMIK
-- Catatan:
--   - TIDAK menyentuh tabel/trigger POS/WA (stok, log_notifikasi_telegram, dll.)
--   - TIDAK menyentuh bucket resi-print-temp
--   - Mematuhi role asli gudang_profil: 'staf', 'kepala_gudang', 'owner'
--   - Mematuhi CHECK master_barang.stok_saat_ini >= 0
--   - Tanpa kode TypeScript/Deno maupun Google Apps Script
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. PERLUASAN AMAN TABEL GUDANG LAMA (TANPA UPDATE BARIS SELESAI)
-- -----------------------------------------------------------------------------
ALTER TABLE public.transaksi_stok
  ADD COLUMN IF NOT EXISTS cabang_asal text NOT NULL DEFAULT 'Gudang Pusat',
  ADD COLUMN IF NOT EXISTS sumber_transaksi text NOT NULL DEFAULT 'PENGAJUAN',
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'transaksi_stok_sumber_transaksi_check'
      AND conrelid = 'public.transaksi_stok'::regclass
  ) THEN
    ALTER TABLE public.transaksi_stok
      ADD CONSTRAINT transaksi_stok_sumber_transaksi_check
      CHECK (sumber_transaksi = ANY (ARRAY[
        'PENGAJUAN'::text,
        'LANGSUNG_MASUK'::text,
        'LANGSUNG_KELUAR'::text,
        'LANGSUNG_PENYESUAIAN'::text
      ]));
  END IF;
END $$;

ALTER TABLE public.transaksi_stok_detail
  ADD COLUMN IF NOT EXISTS qty_diterima numeric,
  ADD COLUMN IF NOT EXISTS catatan_selisih text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'transaksi_stok_detail_qty_diterima_check'
      AND conrelid = 'public.transaksi_stok_detail'::regclass
  ) THEN
    ALTER TABLE public.transaksi_stok_detail
      ADD CONSTRAINT transaksi_stok_detail_qty_diterima_check
      CHECK (qty_diterima IS NULL OR qty_diterima >= 0::numeric);
  END IF;
END $$;

-- Index performa untuk antrian, riwayat, & pencarian barcode
CREATE INDEX IF NOT EXISTS idx_transaksi_stok_status_created
  ON public.transaksi_stok (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transaksi_stok_diajukan_oleh
  ON public.transaksi_stok (diajukan_oleh, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transaksi_stok_penerima_id
  ON public.transaksi_stok (penerima_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transaksi_stok_detail_trx
  ON public.transaksi_stok_detail (transaksi_id);
CREATE INDEX IF NOT EXISTS idx_barcode_sesi_token_trx_active
  ON public.barcode_sesi_token (transaksi_id, expires_at DESC)
  WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_barcode_sesi_token_kode_active
  ON public.barcode_sesi_token (kode_cadangan)
  WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_log_mutasi_stok_trx
  ON public.log_mutasi_stok (transaksi_id);
CREATE INDEX IF NOT EXISTS idx_log_mutasi_stok_barang_created
  ON public.log_mutasi_stok (barang_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 2. TABEL BARU: BUKTI VERIFIKASI, LOG ARSIP/DISTRIBUSI, & RATE LIMIT PUBLIK
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bukti_verifikasi_stok (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  transaksi_id uuid NOT NULL,
  no_bukti text NOT NULL,
  canonical_payload jsonb NOT NULL,
  payload_hmac text NOT NULL,
  pdf_sha256 text,
  ukuran_byte bigint,
  status_ttd text NOT NULL DEFAULT 'MENUNGGU_TTD_PSRE',
  signature_mode text NOT NULL,
  psre_provider text,
  psre_ref_id text,
  sertifikat_serial text,
  tsa_timestamp timestamptz,
  ltv_embedded boolean NOT NULL DEFAULT false,
  emeterai_serial text,
  log_mutasi_last_hash text,
  storage_path text,
  signed_at timestamptz,
  error_terakhir text,
  waktu_terbit timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bukti_verifikasi_stok_pkey PRIMARY KEY (id),
  CONSTRAINT bukti_verifikasi_stok_transaksi_id_key UNIQUE (transaksi_id),
  CONSTRAINT bukti_verifikasi_stok_no_bukti_key UNIQUE (no_bukti),
  CONSTRAINT bukti_verifikasi_stok_transaksi_id_fkey
    FOREIGN KEY (transaksi_id) REFERENCES public.transaksi_stok(id) ON DELETE RESTRICT,
  CONSTRAINT bukti_verifikasi_stok_payload_hmac_check
    CHECK (payload_hmac ~ '^[0-9a-f]{64}$'),
  CONSTRAINT bukti_verifikasi_stok_pdf_sha256_check
    CHECK (pdf_sha256 IS NULL OR pdf_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT bukti_verifikasi_stok_ukuran_byte_check
    CHECK (ukuran_byte IS NULL OR ukuran_byte > 0),
  CONSTRAINT bukti_verifikasi_stok_status_ttd_check
    CHECK (status_ttd = ANY (ARRAY[
      'MENUNGGU_TTD_PSRE'::text,
      'SIGNED'::text,
      'GAGAL_TTD'::text
    ])),
  CONSTRAINT bukti_verifikasi_stok_signature_mode_check
    CHECK (signature_mode = ANY (ARRAY[
      'PSRE_RESMI'::text,
      'SELF_SIGNED_DEMO'::text
    ])),
  CONSTRAINT bukti_verifikasi_stok_signed_complete_check
    CHECK (
      status_ttd <> 'SIGNED'::text
      OR (
        pdf_sha256 IS NOT NULL
        AND storage_path IS NOT NULL
        AND btrim(storage_path) <> ''
        AND ukuran_byte IS NOT NULL
      )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bukti_verifikasi_pdf_sha256_unique
  ON public.bukti_verifikasi_stok (pdf_sha256)
  WHERE pdf_sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bukti_verifikasi_psre_ref_id
  ON public.bukti_verifikasi_stok (psre_ref_id)
  WHERE psre_ref_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bukti_verifikasi_status_ttd
  ON public.bukti_verifikasi_stok (status_ttd, waktu_terbit DESC);

CREATE TABLE IF NOT EXISTS public.arsip_dokumen_stok_log (
  id bigserial NOT NULL,
  bukti_id uuid,
  transaksi_id uuid NOT NULL,
  channel text NOT NULL,
  status text NOT NULL,
  attempt_no integer NOT NULL DEFAULT 1,
  telegram_message_id text,
  drive_file_id text,
  drive_web_url text,
  storage_path text,
  psre_ref_id text,
  http_status integer,
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  triggered_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT arsip_dokumen_stok_log_pkey PRIMARY KEY (id),
  CONSTRAINT arsip_dokumen_stok_log_bukti_id_fkey
    FOREIGN KEY (bukti_id) REFERENCES public.bukti_verifikasi_stok(id) ON DELETE RESTRICT,
  CONSTRAINT arsip_dokumen_stok_log_transaksi_id_fkey
    FOREIGN KEY (transaksi_id) REFERENCES public.transaksi_stok(id) ON DELETE RESTRICT,
  CONSTRAINT arsip_dokumen_stok_log_triggered_by_fkey
    FOREIGN KEY (triggered_by) REFERENCES auth.users(id),
  CONSTRAINT arsip_dokumen_stok_log_channel_check
    CHECK (channel = ANY (ARRAY[
      'STORAGE'::text,
      'TELEGRAM'::text,
      'TELEGRAM_DRAFT'::text,
      'GOOGLE_DRIVE'::text,
      'PSRE_SIGN'::text
    ])),
  CONSTRAINT arsip_dokumen_stok_log_status_check
    CHECK (status = ANY (ARRAY[
      'PENDING'::text,
      'SUKSES'::text,
      'GAGAL'::text
    ])),
  CONSTRAINT arsip_dokumen_stok_log_attempt_check
    CHECK (attempt_no >= 1)
);

CREATE INDEX IF NOT EXISTS idx_arsip_log_trx_channel_created
  ON public.arsip_dokumen_stok_log (transaksi_id, channel, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_arsip_log_bukti_created
  ON public.arsip_dokumen_stok_log (bukti_id, created_at DESC)
  WHERE bukti_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.verifikasi_rate_limit (
  id bigserial NOT NULL,
  bucket_key text NOT NULL,
  window_start timestamptz NOT NULL,
  hit_count integer NOT NULL DEFAULT 1,
  CONSTRAINT verifikasi_rate_limit_pkey PRIMARY KEY (id),
  CONSTRAINT verifikasi_rate_limit_bucket_window_key UNIQUE (bucket_key, window_start),
  CONSTRAINT verifikasi_rate_limit_hit_count_check CHECK (hit_count >= 1)
);

CREATE INDEX IF NOT EXISTS idx_verifikasi_rate_limit_window
  ON public.verifikasi_rate_limit (window_start);

-- -----------------------------------------------------------------------------
-- 3. STORAGE BUCKET PRIVAT KHUSUS ARSIP BUKTI PDF (TERPISAH DARI resi-print-temp)
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'arsip-bukti-stok',
  'arsip-bukti-stok',
  false,
  15728640,
  ARRAY['application/pdf']::text[]
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Sengaja TIDAK membuat policy storage.objects untuk anon/authenticated pada bucket ini.
-- Seluruh upload & signed URL unduh berjangka pendek wajib melalui Edge Function (service_role).

-- -----------------------------------------------------------------------------
-- 4. FUNGSI HELPER (ROLE, MASKING, NOMOR BUKTI, & TRIGGER IMMUTABLE)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_gudang_my_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT gp.role
  FROM public.gudang_profil gp
  WHERE gp.user_id = auth.uid()
    AND gp.aktif = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.fn_gudang_is_active()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.fn_gudang_my_role() IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.fn_gudang_has_role(p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(public.fn_gudang_my_role() = ANY(p_roles), false);
$$;

CREATE OR REPLACE FUNCTION public.fn_mask_nama(p_nama text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_nama IS NULL OR btrim(p_nama) = '' THEN '***'
    ELSE upper(left(btrim(p_nama), 1)) || '***'
  END;
$$;

CREATE OR REPLACE FUNCTION public.fn_next_nomor_bukti(p_prefix text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean_prefix text;
  v_day_wita text;
  v_base text;
  v_next int;
BEGIN
  v_clean_prefix := upper(regexp_replace(COALESCE(p_prefix, 'TRX'), '[^A-Z0-9]', '', 'g'));
  IF v_clean_prefix = '' THEN
    v_clean_prefix := 'TRX';
  END IF;

  v_day_wita := to_char(now() AT TIME ZONE 'Asia/Makassar', 'YYYYMMDD');
  v_base := v_clean_prefix || '-' || v_day_wita;

  -- Kunci advisory per prefix+hari agar penomoran bebas bentrok walau paralel
  PERFORM pg_advisory_xact_lock(hashtext('gudang_nb_' || v_base));

  SELECT COALESCE(MAX((substring(ts.nomor_bukti FROM '([0-9]+)$'))::int), 0) + 1
  INTO v_next
  FROM public.transaksi_stok ts
  WHERE ts.nomor_bukti LIKE v_base || '-%'
    AND ts.nomor_bukti ~ ('^' || v_base || '-[0-9]+$');

  RETURN v_base || '-' || lpad(v_next::text, 4, '0');
END;
$$;

-- Hardening trigger ledger immutable
CREATE OR REPLACE FUNCTION public.fn_ledger_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'log_mutasi_stok bersifat append-only (tidak boleh diubah atau dihapus)';
END;
$$;

-- Hardening trigger pengunci transaksi SELESAI (hanya telegram_sent_at yang boleh diperbarui)
CREATE OR REPLACE FUNCTION public.fn_lock_completed_trx()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status = 'SELESAI' THEN
    RAISE EXCEPTION 'Transaksi SELESAI tidak boleh dihapus';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'SELESAI' THEN
    IF NEW.telegram_sent_at IS DISTINCT FROM OLD.telegram_sent_at
       AND NEW.id IS NOT DISTINCT FROM OLD.id
       AND NEW.nomor_bukti IS NOT DISTINCT FROM OLD.nomor_bukti
       AND NEW.jenis IS NOT DISTINCT FROM OLD.jenis
       AND NEW.tujuan_cabang IS NOT DISTINCT FROM OLD.tujuan_cabang
       AND NEW.cabang_asal IS NOT DISTINCT FROM OLD.cabang_asal
       AND NEW.sumber_transaksi IS NOT DISTINCT FROM OLD.sumber_transaksi
       AND NEW.status IS NOT DISTINCT FROM OLD.status
       AND NEW.diajukan_oleh IS NOT DISTINCT FROM OLD.diajukan_oleh
       AND NEW.diajukan_at IS NOT DISTINCT FROM OLD.diajukan_at
       AND NEW.penyerah_id IS NOT DISTINCT FROM OLD.penyerah_id
       AND NEW.penyerah_scan_at IS NOT DISTINCT FROM OLD.penyerah_scan_at
       AND NEW.penerima_id IS NOT DISTINCT FROM OLD.penerima_id
       AND NEW.penerima_scan_at IS NOT DISTINCT FROM OLD.penerima_scan_at
       AND NEW.bukti_hash IS NOT DISTINCT FROM OLD.bukti_hash
       AND NEW.catatan IS NOT DISTINCT FROM OLD.catatan
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Transaksi SELESAI bersifat immutable (hanya telegram_sent_at yang dapat dicatat)';
  END IF;

  RETURN NEW;
END;
$$;

-- Trigger immutable bukti_verifikasi_stok (izinkan transisi asinkron menuju SIGNED, lalu kunci permanen)
CREATE OR REPLACE FUNCTION public.fn_bukti_verifikasi_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bukti_verifikasi_stok tidak boleh dihapus';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status_ttd = 'SIGNED' THEN
      RAISE EXCEPTION 'bukti_verifikasi_stok berstatus SIGNED bersifat immutable permanen';
    END IF;

    -- Kolom identitas & payload kanonik tetap terkunci bahkan saat transisi asinkron
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.transaksi_id IS DISTINCT FROM OLD.transaksi_id
       OR NEW.no_bukti IS DISTINCT FROM OLD.no_bukti
       OR NEW.canonical_payload IS DISTINCT FROM OLD.canonical_payload
       OR NEW.payload_hmac IS DISTINCT FROM OLD.payload_hmac
       OR NEW.signature_mode IS DISTINCT FROM OLD.signature_mode
       OR NEW.log_mutasi_last_hash IS DISTINCT FROM OLD.log_mutasi_last_hash
       OR NEW.waktu_terbit IS DISTINCT FROM OLD.waktu_terbit
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'Kolom inti bukti_verifikasi_stok tidak boleh diubah setelah diterbitkan';
    END IF;

    NEW.updated_at := now();
    IF NEW.status_ttd = 'SIGNED' AND NEW.signed_at IS NULL THEN
      NEW.signed_at := now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bukti_verifikasi_immutable ON public.bukti_verifikasi_stok;
CREATE TRIGGER trg_bukti_verifikasi_immutable
  BEFORE UPDATE OR DELETE ON public.bukti_verifikasi_stok
  FOR EACH ROW EXECUTE FUNCTION public.fn_bukti_verifikasi_immutable();

-- Trigger immutable arsip_dokumen_stok_log (append-only audit log pengiriman/TTD)
CREATE OR REPLACE FUNCTION public.fn_arsip_log_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'arsip_dokumen_stok_log bersifat append-only (tidak boleh diubah atau dihapus)';
END;
$$;

DROP TRIGGER IF EXISTS trg_arsip_log_immutable ON public.arsip_dokumen_stok_log;
CREATE TRIGGER trg_arsip_log_immutable
  BEFORE UPDATE OR DELETE ON public.arsip_dokumen_stok_log
  FOR EACH ROW EXECUTE FUNCTION public.fn_arsip_log_immutable();

-- -----------------------------------------------------------------------------
-- 5. RLS KETAT & HAK AKSES TABEL (SELURUH TABEL GUDANG)
-- -----------------------------------------------------------------------------
ALTER TABLE public.gudang_profil ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.master_barang ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaksi_stok ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaksi_stok_detail ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barcode_sesi_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.log_mutasi_stok ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bukti_verifikasi_stok ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.arsip_dokumen_stok_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.verifikasi_rate_limit ENABLE ROW LEVEL SECURITY;

-- Cabut akses anon & mutasi langsung client
REVOKE ALL ON TABLE
  public.gudang_profil,
  public.master_barang,
  public.transaksi_stok,
  public.transaksi_stok_detail,
  public.barcode_sesi_token,
  public.log_mutasi_stok,
  public.bukti_verifikasi_stok,
  public.arsip_dokumen_stok_log,
  public.verifikasi_rate_limit
FROM anon;

REVOKE ALL ON TABLE public.verifikasi_rate_limit FROM authenticated;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
  public.transaksi_stok,
  public.transaksi_stok_detail,
  public.barcode_sesi_token,
  public.log_mutasi_stok,
  public.bukti_verifikasi_stok,
  public.arsip_dokumen_stok_log
FROM authenticated;

REVOKE TRUNCATE ON TABLE
  public.gudang_profil,
  public.master_barang
FROM authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.gudang_profil TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.master_barang TO authenticated;
GRANT SELECT ON TABLE
  public.transaksi_stok,
  public.transaksi_stok_detail,
  public.barcode_sesi_token,
  public.log_mutasi_stok,
  public.arsip_dokumen_stok_log
TO authenticated;

-- Kolom sensitif payload_hmac tidak pernah dibuka untuk client PostgREST langsung
GRANT SELECT (
  id, transaksi_id, no_bukti, pdf_sha256, ukuran_byte, status_ttd,
  signature_mode, psre_provider, psre_ref_id, sertifikat_serial,
  tsa_timestamp, ltv_embedded, emeterai_serial, log_mutasi_last_hash,
  storage_path, signed_at, error_terakhir, waktu_terbit, created_at, updated_at
) ON TABLE public.bukti_verifikasi_stok TO authenticated;

-- Hapus policy lama jika pernah ada lalu buat ulang bersih
DROP POLICY IF EXISTS "gudang_profil_select_policy" ON public.gudang_profil;
DROP POLICY IF EXISTS "gudang_profil_insert_owner" ON public.gudang_profil;
DROP POLICY IF EXISTS "gudang_profil_update_owner" ON public.gudang_profil;
DROP POLICY IF EXISTS "gudang_profil_delete_owner" ON public.gudang_profil;

CREATE POLICY "gudang_profil_select_policy"
  ON public.gudang_profil FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.fn_gudang_has_role(ARRAY['kepala_gudang'::text, 'owner'::text])
  );

CREATE POLICY "gudang_profil_insert_owner"
  ON public.gudang_profil FOR INSERT TO authenticated
  WITH CHECK (public.fn_gudang_has_role(ARRAY['owner'::text]));

CREATE POLICY "gudang_profil_update_owner"
  ON public.gudang_profil FOR UPDATE TO authenticated
  USING (public.fn_gudang_has_role(ARRAY['owner'::text]))
  WITH CHECK (public.fn_gudang_has_role(ARRAY['owner'::text]));

CREATE POLICY "gudang_profil_delete_owner"
  ON public.gudang_profil FOR DELETE TO authenticated
  USING (public.fn_gudang_has_role(ARRAY['owner'::text]));

-- master_barang: dibaca semua role aktif; dikelola owner saja
DROP POLICY IF EXISTS "master_barang_select_active" ON public.master_barang;
DROP POLICY IF EXISTS "master_barang_insert_owner" ON public.master_barang;
DROP POLICY IF EXISTS "master_barang_update_owner" ON public.master_barang;
DROP POLICY IF EXISTS "master_barang_delete_owner" ON public.master_barang;

CREATE POLICY "master_barang_select_active"
  ON public.master_barang FOR SELECT TO authenticated
  USING (public.fn_gudang_is_active());

CREATE POLICY "master_barang_insert_owner"
  ON public.master_barang FOR INSERT TO authenticated
  WITH CHECK (public.fn_gudang_has_role(ARRAY['owner'::text]));

CREATE POLICY "master_barang_update_owner"
  ON public.master_barang FOR UPDATE TO authenticated
  USING (public.fn_gudang_has_role(ARRAY['owner'::text]))
  WITH CHECK (public.fn_gudang_has_role(ARRAY['owner'::text]));

CREATE POLICY "master_barang_delete_owner"
  ON public.master_barang FOR DELETE TO authenticated
  USING (public.fn_gudang_has_role(ARRAY['owner'::text]));

-- transaksi_stok: read-only client via RLS; mutasi wajib lewat RPC
DROP POLICY IF EXISTS "transaksi_stok_select_role" ON public.transaksi_stok;
CREATE POLICY "transaksi_stok_select_role"
  ON public.transaksi_stok FOR SELECT TO authenticated
  USING (
    public.fn_gudang_has_role(ARRAY['kepala_gudang'::text, 'owner'::text])
    OR (
      public.fn_gudang_has_role(ARRAY['staf'::text])
      AND (diajukan_oleh = auth.uid() OR penerima_id = auth.uid())
    )
  );

-- transaksi_stok_detail: mengikuti akses header transaksi_stok
DROP POLICY IF EXISTS "transaksi_stok_detail_select_role" ON public.transaksi_stok_detail;
CREATE POLICY "transaksi_stok_detail_select_role"
  ON public.transaksi_stok_detail FOR SELECT TO authenticated
  USING (
    public.fn_gudang_has_role(ARRAY['kepala_gudang'::text, 'owner'::text])
    OR (
      public.fn_gudang_has_role(ARRAY['staf'::text])
      AND EXISTS (
        SELECT 1 FROM public.transaksi_stok ts
        WHERE ts.id = transaksi_stok_detail.transaksi_id
          AND (ts.diajukan_oleh = auth.uid() OR ts.penerima_id = auth.uid())
      )
    )
  );

-- barcode_sesi_token: hanya kepala_gudang & owner
DROP POLICY IF EXISTS "barcode_sesi_token_select_mgr" ON public.barcode_sesi_token;
CREATE POLICY "barcode_sesi_token_select_mgr"
  ON public.barcode_sesi_token FOR SELECT TO authenticated
  USING (public.fn_gudang_has_role(ARRAY['kepala_gudang'::text, 'owner'::text]));

-- log_mutasi_stok: hanya kepala_gudang & owner
DROP POLICY IF EXISTS "log_mutasi_stok_select_mgr" ON public.log_mutasi_stok;
CREATE POLICY "log_mutasi_stok_select_mgr"
  ON public.log_mutasi_stok FOR SELECT TO authenticated
  USING (public.fn_gudang_has_role(ARRAY['kepala_gudang'::text, 'owner'::text]));

-- bukti_verifikasi_stok: hanya kepala_gudang & owner (staf membaca status aman lewat RPC)
DROP POLICY IF EXISTS "bukti_verifikasi_stok_select_mgr" ON public.bukti_verifikasi_stok;
CREATE POLICY "bukti_verifikasi_stok_select_mgr"
  ON public.bukti_verifikasi_stok FOR SELECT TO authenticated
  USING (public.fn_gudang_has_role(ARRAY['kepala_gudang'::text, 'owner'::text]));

-- arsip_dokumen_stok_log: hanya kepala_gudang & owner
DROP POLICY IF EXISTS "arsip_log_select_mgr" ON public.arsip_dokumen_stok_log;
CREATE POLICY "arsip_log_select_mgr"
  ON public.arsip_dokumen_stok_log FOR SELECT TO authenticated
  USING (public.fn_gudang_has_role(ARRAY['kepala_gudang'::text, 'owner'::text]));

-- verifikasi_rate_limit: nol policy untuk anon/authenticated (service_role saja)

-- -----------------------------------------------------------------------------
-- 6. RPC HARDENED: PENGAJUAN, QR SERAH-TERIMA, & KONFIRMASI TERIMA
-- -----------------------------------------------------------------------------

-- 6A. Hardening rpc_ajukan_permintaan (signature asli dipertahankan)
CREATE OR REPLACE FUNCTION public.rpc_ajukan_permintaan(
  p_tujuan_cabang text,
  p_catatan text,
  p_items jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_profil public.gudang_profil%ROWTYPE;
  v_trx_id uuid;
  v_nomor text;
  v_tujuan text;
  v_item jsonb;
  v_barang_id uuid;
  v_qty numeric;
  v_satuan text;
  v_seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Wajib login terlebih dahulu';
  END IF;

  SELECT * INTO v_profil
  FROM public.gudang_profil
  WHERE user_id = auth.uid()
    AND aktif = true;

  IF NOT FOUND OR NOT (v_profil.role = ANY (ARRAY['staf'::text, 'kepala_gudang'::text, 'owner'::text])) THEN
    RAISE EXCEPTION 'Akun Anda tidak aktif atau tidak memiliki akses gudang';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang harus dipilih pada pengajuan';
  END IF;

  v_tujuan := COALESCE(NULLIF(btrim(p_tujuan_cabang), ''), v_profil.cabang);
  v_nomor := public.fn_next_nomor_bukti('PBK');

  INSERT INTO public.transaksi_stok (
    nomor_bukti, jenis, cabang_asal, tujuan_cabang, sumber_transaksi,
    status, diajukan_oleh, diajukan_at, catatan, updated_at
  )
  VALUES (
    v_nomor, 'KELUAR', v_profil.cabang, v_tujuan, 'PENGAJUAN',
    'DIAJUKAN', auth.uid(), now(), NULLIF(btrim(COALESCE(p_catatan, '')), ''), now()
  )
  RETURNING id INTO v_trx_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_barang_id := (v_item->>'barang_id')::uuid;
    v_qty := (v_item->>'qty_diminta')::numeric;

    IF v_barang_id IS NULL THEN
      RAISE EXCEPTION 'barang_id tidak valid pada salah satu item';
    END IF;
    IF v_barang_id = ANY (v_seen) THEN
      RAISE EXCEPTION 'Barang duplikat ditemukan dalam satu pengajuan; gabungkan jumlahnya';
    END IF;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'qty_diminta harus lebih besar dari 0';
    END IF;

    SELECT mb.satuan INTO v_satuan
    FROM public.master_barang mb
    WHERE mb.id = v_barang_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Barang dengan ID % tidak ditemukan di master_barang', v_barang_id;
    END IF;

    v_seen := array_append(v_seen, v_barang_id);

    INSERT INTO public.transaksi_stok_detail (
      transaksi_id, barang_id, qty_diminta, qty_fisik, qty_diterima, satuan, catatan_selisih
    )
    VALUES (
      v_trx_id, v_barang_id, v_qty, 0, NULL, v_satuan,
      NULLIF(btrim(COALESCE(v_item->>'catatan_selisih', '')), '')
    );
  END LOOP;

  RETURN v_trx_id;
END;
$$;

-- 6B. Hardening rpc_buat_atau_perpanjang_qr (signature asli dipertahankan; fix bug NULL NOT IN; max 24 jam)
CREATE OR REPLACE FUNCTION public.rpc_buat_atau_perpanjang_qr(
  p_transaksi_id uuid,
  p_items_fisik jsonb DEFAULT NULL::jsonb,
  p_durasi_detik integer DEFAULT 86400
)
RETURNS TABLE(
  token_mentah text,
  kode_cadangan text,
  expires_at timestamp with time zone,
  diperpanjang_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_role text;
  v_trx public.transaksi_stok%ROWTYPE;
  v_raw text;
  v_hash text;
  v_kode text;
  v_exp timestamptz;
  v_prev_cnt int := 0;
  v_it jsonb;
  v_qty_fisik numeric;
  v_detail_id uuid;
  v_updated_cnt int;
  v_try int;
  v_total_positif int;
  v_stok_cek record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Wajib login terlebih dahulu';
  END IF;

  SELECT gp.role INTO v_role
  FROM public.gudang_profil gp
  WHERE gp.user_id = auth.uid()
    AND gp.aktif = true;

  -- Fix bug NULL NOT IN: cek IS NULL secara eksplisit
  IF v_role IS NULL OR NOT (v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text])) THEN
    RAISE EXCEPTION 'Hanya Kepala Gudang atau Owner aktif yang boleh membuat/memperpanjang QR';
  END IF;

  SELECT * INTO v_trx
  FROM public.transaksi_stok
  WHERE id = p_transaksi_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaksi tidak ditemukan';
  END IF;
  IF v_trx.status = ANY (ARRAY['SELESAI'::text, 'DITOLAK'::text, 'DIBATALKAN'::text]) THEN
    RAISE EXCEPTION 'Transaksi berstatus % tidak dapat dibuatkan QR', v_trx.status;
  END IF;

  IF p_items_fisik IS NOT NULL THEN
    IF jsonb_typeof(p_items_fisik) <> 'array' THEN
      RAISE EXCEPTION 'Format p_items_fisik harus berupa JSON array';
    END IF;

    FOR v_it IN SELECT * FROM jsonb_array_elements(p_items_fisik) LOOP
      v_detail_id := (v_it->>'detail_id')::uuid;
      v_qty_fisik := (v_it->>'qty_fisik')::numeric;

      IF v_detail_id IS NULL OR v_qty_fisik IS NULL OR v_qty_fisik < 0 THEN
        RAISE EXCEPTION 'detail_id tidak valid atau qty_fisik bernilai negatif';
      END IF;

      UPDATE public.transaksi_stok_detail
      SET qty_fisik = v_qty_fisik,
          catatan_selisih = COALESCE(NULLIF(btrim(COALESCE(v_it->>'catatan_selisih', '')), ''), catatan_selisih)
      WHERE id = v_detail_id
        AND transaksi_id = p_transaksi_id;

      GET DIAGNOSTICS v_updated_cnt = ROW_COUNT;
      IF v_updated_cnt = 0 THEN
        RAISE EXCEPTION 'Item detail % tidak ditemukan pada transaksi ini', v_detail_id;
      END IF;
    END LOOP;
  END IF;

  -- Pastikan minimal ada 1 item qty_fisik > 0 & stok mencukupi untuk KELUAR
  SELECT COUNT(*) INTO v_total_positif
  FROM public.transaksi_stok_detail d
  WHERE d.transaksi_id = p_transaksi_id
    AND d.qty_fisik > 0;

  IF v_total_positif = 0 THEN
    RAISE EXCEPTION 'Isi qty_fisik minimal 1 barang lebih dari 0 sebelum menerbitkan QR';
  END IF;

  IF v_trx.jenis = 'KELUAR' THEN
    FOR v_stok_cek IN
      SELECT d.qty_fisik, mb.sku, mb.nama_barang, mb.stok_saat_ini
      FROM public.transaksi_stok_detail d
      JOIN public.master_barang mb ON mb.id = d.barang_id
      WHERE d.transaksi_id = p_transaksi_id
        AND d.qty_fisik > 0
    LOOP
      IF v_stok_cek.stok_saat_ini < v_stok_cek.qty_fisik THEN
        RAISE EXCEPTION 'Stok % (%) tidak cukup: sisa %, qty fisik %',
          v_stok_cek.nama_barang, v_stok_cek.sku, v_stok_cek.stok_saat_ini, v_stok_cek.qty_fisik;
      END IF;
    END LOOP;
  END IF;

  SELECT COALESCE(MAX(b.diperpanjang_count) + 1, 0) INTO v_prev_cnt
  FROM public.barcode_sesi_token b
  WHERE b.transaksi_id = p_transaksi_id;

  -- Hanguskan token aktif sebelumnya untuk transaksi yang sama
  UPDATE public.barcode_sesi_token
  SET expires_at = now()
  WHERE transaksi_id = p_transaksi_id
    AND used_at IS NULL
    AND expires_at > now();

  v_raw := encode(gen_random_bytes(24), 'hex');
  v_hash := encode(digest(v_raw, 'sha256'), 'hex');

  -- Pastikan kode cadangan 6 digit tidak bentrok dengan token aktif lain
  FOR v_try IN 1..15 LOOP
    v_kode := lpad(((('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint % 900000) + 100000)::text, 6, '0');
    IF NOT EXISTS (
      SELECT 1 FROM public.barcode_sesi_token b
      WHERE b.kode_cadangan = v_kode
        AND b.used_at IS NULL
        AND b.expires_at > now()
    ) THEN
      EXIT;
    END IF;
  END LOOP;

  v_exp := now() + make_interval(secs => GREATEST(30, LEAST(COALESCE(p_durasi_detik, 86400), 86400)));

  INSERT INTO public.barcode_sesi_token (
    transaksi_id, token_hash, kode_cadangan, dibuat_oleh, expires_at, diperpanjang_count
  )
  VALUES (
    p_transaksi_id, v_hash, v_kode, auth.uid(), v_exp, v_prev_cnt
  );

  UPDATE public.transaksi_stok
  SET status = 'MENUNGGU_TERIMA',
      penyerah_id = COALESCE(penyerah_id, auth.uid()),
      penyerah_scan_at = COALESCE(penyerah_scan_at, now()),
      updated_at = now()
  WHERE id = p_transaksi_id;

  RETURN QUERY SELECT v_raw, v_kode, v_exp, v_prev_cnt;
END;
$$;

-- 6C. Hardening rpc_konfirmasi_terima_qr (signature asli dipertahankan; anti double-scan & anti fork ledger)
CREATE OR REPLACE FUNCTION public.rpc_konfirmasi_terima_qr(
  p_token_atau_kode text
)
RETURNS TABLE(
  transaksi_id uuid,
  nomor_bukti text,
  bukti_hash text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_role text;
  v_tok public.barcode_sesi_token%ROWTYPE;
  v_trx public.transaksi_stok%ROWTYPE;
  v_hash_input text;
  v_det record;
  v_stok_lama numeric;
  v_stok_baru numeric;
  v_prev_hash text;
  v_curr_hash text;
  v_items_snap text;
  v_bukti_hash text;
  v_clean text := btrim(COALESCE(p_token_atau_kode, ''));
  v_now timestamptz := now();
  v_mutated_cnt int := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Wajib login terlebih dahulu';
  END IF;

  SELECT gp.role INTO v_role
  FROM public.gudang_profil gp
  WHERE gp.user_id = auth.uid()
    AND gp.aktif = true;

  IF v_role IS NULL OR NOT (v_role = ANY (ARRAY['staf'::text, 'owner'::text])) THEN
    RAISE EXCEPTION 'Hanya Staf atau Owner aktif yang boleh mengonfirmasi penerimaan barang';
  END IF;

  IF v_clean = '' THEN
    RAISE EXCEPTION 'Token QR atau kode cadangan wajib diisi';
  END IF;

  IF v_clean LIKE 'GUDANG:TX:%' THEN
    v_clean := substring(v_clean FROM 11);
  END IF;

  v_hash_input := encode(digest(v_clean, 'sha256'), 'hex');

  SELECT * INTO v_tok
  FROM public.barcode_sesi_token
  WHERE (token_hash = v_hash_input OR kode_cadangan = v_clean)
    AND used_at IS NULL
    AND expires_at > v_now
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'QR/kode tidak valid, sudah digunakan, atau kedaluwarsa. Minta Kepala Gudang klik Perpanjang QR.';
  END IF;

  SELECT * INTO v_trx
  FROM public.transaksi_stok
  WHERE id = v_tok.transaksi_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaksi tidak ditemukan';
  END IF;
  IF v_trx.status = 'SELESAI' THEN
    RAISE EXCEPTION 'Transaksi sudah dikonfirmasi selesai sebelumnya';
  END IF;
  IF v_trx.status <> 'MENUNGGU_TERIMA' THEN
    RAISE EXCEPTION 'Status transaksi (%) tidak valid untuk serah-terima QR', v_trx.status;
  END IF;
  IF v_trx.jenis NOT IN ('MASUK', 'KELUAR') THEN
    RAISE EXCEPTION 'Jenis transaksi (%) tidak mendukung konfirmasi QR', v_trx.jenis;
  END IF;
  IF v_trx.penyerah_id = auth.uid() THEN
    RAISE EXCEPTION 'Penerima tidak boleh akun yang sama dengan Penyerah';
  END IF;

  -- Serialisasi penulisan buku besar hash-chain agar tidak pernah fork
  PERFORM pg_advisory_xact_lock(hashtext('gudang_ledger_chain_lock'));

  -- Kunci master_barang secara terurut berdasarkan barang_id untuk cegah deadlock
  FOR v_det IN
    SELECT d.id AS detail_id, d.barang_id, d.qty_diminta, d.qty_fisik,
           m.stok_saat_ini, m.sku, m.nama_barang
    FROM public.transaksi_stok_detail d
    JOIN public.master_barang m ON m.id = d.barang_id
    WHERE d.transaksi_id = v_trx.id
    ORDER BY d.barang_id ASC
    FOR UPDATE OF m
  LOOP
    IF v_det.qty_fisik = 0 THEN
      -- Baris dengan qty_fisik 0 tetap direkam qty_diterima = 0 tanpa mutasi stok
      UPDATE public.transaksi_stok_detail
      SET qty_diterima = 0
      WHERE id = v_det.detail_id;
      CONTINUE;
    END IF;

    IF v_trx.jenis = 'KELUAR' AND v_det.stok_saat_ini < v_det.qty_fisik THEN
      RAISE EXCEPTION 'Stok % (%) tidak cukup (sisa %, diserahkan %)',
        v_det.nama_barang, v_det.sku, v_det.stok_saat_ini, v_det.qty_fisik;
    END IF;

    v_stok_lama := v_det.stok_saat_ini;
    v_stok_baru := CASE
      WHEN v_trx.jenis = 'MASUK' THEN v_stok_lama + v_det.qty_fisik
      ELSE v_stok_lama - v_det.qty_fisik
    END;

    UPDATE public.master_barang
    SET stok_saat_ini = v_stok_baru,
        updated_at = v_now
    WHERE id = v_det.barang_id;

    UPDATE public.transaksi_stok_detail
    SET qty_diterima = v_det.qty_fisik
    WHERE id = v_det.detail_id;

    v_prev_hash := NULL;
    SELECT l.current_hash INTO v_prev_hash
    FROM public.log_mutasi_stok l
    ORDER BY l.id DESC
    LIMIT 1;
    v_prev_hash := COALESCE(v_prev_hash, 'GENESIS');

    v_curr_hash := encode(digest(
      v_prev_hash || '|' || v_trx.id::text || '|' || v_det.barang_id::text || '|' ||
      (v_stok_baru - v_stok_lama)::text || '|' || v_stok_lama::text || '|' ||
      v_stok_baru::text || '|' || v_now::text,
      'sha256'
    ), 'hex');

    INSERT INTO public.log_mutasi_stok (
      transaksi_id, barang_id, qty_mutasi, stok_sebelum, stok_sesudah, prev_hash, current_hash, created_at
    )
    VALUES (
      v_trx.id, v_det.barang_id, v_stok_baru - v_stok_lama, v_stok_lama, v_stok_baru, v_prev_hash, v_curr_hash, v_now
    );

    v_mutated_cnt := v_mutated_cnt + 1;
  END LOOP;

  IF v_mutated_cnt = 0 THEN
    RAISE EXCEPTION 'Tidak ada barang dengan qty fisik > 0 untuk dikonfirmasi';
  END IF;

  SELECT string_agg(
    d.barang_id::text || ':' || d.qty_diminta::text || '->' || COALESCE(d.qty_diterima, d.qty_fisik)::text,
    ',' ORDER BY d.barang_id, d.id
  )
  INTO v_items_snap
  FROM public.transaksi_stok_detail d
  WHERE d.transaksi_id = v_trx.id;

  v_bukti_hash := encode(digest(
    v_trx.nomor_bukti || '|' || COALESCE(v_trx.penyerah_id::text, '') || '|' ||
    auth.uid()::text || '|' || COALESCE(v_items_snap, ''),
    'sha256'
  ), 'hex');

  UPDATE public.barcode_sesi_token
  SET used_at = v_now,
      digunakan_oleh = auth.uid()
  WHERE id = v_tok.id;

  UPDATE public.transaksi_stok
  SET status = 'SELESAI',
      penerima_id = auth.uid(),
      penerima_scan_at = v_now,
      bukti_hash = v_bukti_hash,
      updated_at = v_now
  WHERE id = v_trx.id;

  RETURN QUERY SELECT v_trx.id, v_trx.nomor_bukti, v_bukti_hash;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. RPC BARU: MUTASI LANGSUNG ATOMIK KEPALA GUDANG / OWNER
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_mutasi_langsung(
  p_jenis text,
  p_tujuan_cabang text,
  p_catatan text,
  p_items jsonb,
  p_izin_stok_minus boolean DEFAULT false
)
RETURNS TABLE(
  transaksi_id uuid,
  nomor_bukti text,
  bukti_hash text,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_profil public.gudang_profil%ROWTYPE;
  v_jenis text := upper(btrim(COALESCE(p_jenis, '')));
  v_prefix text;
  v_sumber text;
  v_nomor text;
  v_tujuan text;
  v_trx_id uuid;
  v_now timestamptz := now();
  v_item jsonb;
  v_barang_id uuid;
  v_qty_input numeric;
  v_mode text;
  v_delta numeric;
  v_cat_item text;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_mb public.master_barang%ROWTYPE;
  v_stok_lama numeric;
  v_stok_baru numeric;
  v_prev_hash text;
  v_curr_hash text;
  v_items_snap text;
  v_bukti_hash text;
  v_row_count int := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Wajib login terlebih dahulu';
  END IF;

  SELECT * INTO v_profil
  FROM public.gudang_profil
  WHERE user_id = auth.uid()
    AND aktif = true;

  IF NOT FOUND OR NOT (v_profil.role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text])) THEN
    RAISE EXCEPTION 'Hanya Kepala Gudang atau Owner aktif yang boleh melakukan mutasi stok langsung';
  END IF;

  IF v_jenis NOT IN ('MASUK', 'KELUAR', 'PENYESUAIAN') THEN
    RAISE EXCEPTION 'Jenis mutasi harus MASUK, KELUAR, atau PENYESUAIAN';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Minimal 1 barang wajib dimasukkan';
  END IF;

  IF p_izin_stok_minus THEN
    RAISE EXCEPTION 'Constraint database master_barang_stok_saat_ini_check melarang stok bernilai minus (>= 0). Sesuaikan jumlah atau lakukan restok terlebih dahulu.';
  END IF;

  IF v_jenis = 'MASUK' THEN
    v_prefix := 'MSK';
    v_sumber := 'LANGSUNG_MASUK';
  ELSIF v_jenis = 'KELUAR' THEN
    v_prefix := 'KLR';
    v_sumber := 'LANGSUNG_KELUAR';
  ELSE
    v_prefix := 'PYS';
    v_sumber := 'LANGSUNG_PENYESUAIAN';
  END IF;

  v_tujuan := COALESCE(NULLIF(btrim(p_tujuan_cabang), ''), v_profil.cabang);
  v_nomor := public.fn_next_nomor_bukti(v_prefix);

  -- Buat header berstatus antara dulu agar detail & hash dapat ditulis bersih sebelum dikunci SELESAI
  INSERT INTO public.transaksi_stok (
    nomor_bukti, jenis, cabang_asal, tujuan_cabang, sumber_transaksi,
    status, diajukan_oleh, diajukan_at, penyerah_id, penyerah_scan_at,
    catatan, updated_at
  )
  VALUES (
    v_nomor, v_jenis, v_profil.cabang, v_tujuan, v_sumber,
    'SIAP_DIAMBIL', auth.uid(), v_now, auth.uid(), v_now,
    NULLIF(btrim(COALESCE(p_catatan, '')), ''), v_now
  )
  RETURNING id INTO v_trx_id;

  -- Serialisasi penulisan ledger hash-chain
  PERFORM pg_advisory_xact_lock(hashtext('gudang_ledger_chain_lock'));

  -- Proses item urut barang_id untuk hindari deadlock
  FOR v_item IN
    SELECT elem
    FROM jsonb_array_elements(p_items) AS elem
    ORDER BY (elem->>'barang_id') ASC
  LOOP
    v_barang_id := (v_item->>'barang_id')::uuid;
    v_qty_input := (v_item->>'qty')::numeric;
    v_mode := upper(btrim(COALESCE(v_item->>'mode', 'DELTA')));
    v_cat_item := NULLIF(btrim(COALESCE(v_item->>'catatan_selisih', '')), '');

    IF v_barang_id IS NULL THEN
      RAISE EXCEPTION 'barang_id wajib diisi pada setiap item';
    END IF;
    IF v_barang_id = ANY (v_seen) THEN
      RAISE EXCEPTION 'Barang duplikat ditemukan dalam satu input mutasi';
    END IF;
    IF v_qty_input IS NULL THEN
      RAISE EXCEPTION 'qty wajib diisi pada setiap item';
    END IF;

    v_seen := array_append(v_seen, v_barang_id);

    SELECT * INTO v_mb
    FROM public.master_barang
    WHERE id = v_barang_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Barang ID % tidak ditemukan di master_barang', v_barang_id;
    END IF;

    v_stok_lama := v_mb.stok_saat_ini;

    IF v_jenis = 'MASUK' THEN
      IF v_qty_input <= 0 THEN
        RAISE EXCEPTION 'Qty barang masuk % harus lebih dari 0', v_mb.nama_barang;
      END IF;
      v_delta := v_qty_input;
    ELSIF v_jenis = 'KELUAR' THEN
      IF v_qty_input <= 0 THEN
        RAISE EXCEPTION 'Qty barang keluar % harus lebih dari 0', v_mb.nama_barang;
      END IF;
      v_delta := -v_qty_input;
    ELSE
      -- PENYESUAIAN mendukung mode OPNAME (stok fisik akhir) atau DELTA (+/-)
      IF v_mode = 'OPNAME' THEN
        IF v_qty_input < 0 THEN
          RAISE EXCEPTION 'Nilai opname fisik % tidak boleh negatif', v_mb.nama_barang;
        END IF;
        v_delta := v_qty_input - v_stok_lama;
        v_cat_item := btrim(COALESCE(v_cat_item, '') || format(' [OPNAME %s -> %s]', v_stok_lama, v_qty_input));
      ELSE
        v_delta := v_qty_input;
        IF v_delta > 0 THEN
          v_cat_item := btrim(COALESCE(v_cat_item, '') || ' [PLUS]');
        ELSIF v_delta < 0 THEN
          v_cat_item := btrim(COALESCE(v_cat_item, '') || ' [MINUS]');
        END IF;
      END IF;

      IF v_delta = 0 THEN
        RAISE EXCEPTION 'Selisih penyesuaian barang % adalah 0 (tidak ada perubahan stok)', v_mb.nama_barang;
      END IF;
    END IF;

    v_stok_baru := v_stok_lama + v_delta;
    IF v_stok_baru < 0 THEN
      RAISE EXCEPTION 'Stok % (%) tidak cukup: sisa %, mutasi %',
        v_mb.nama_barang, v_mb.sku, v_stok_lama, v_delta;
    END IF;

    UPDATE public.master_barang
    SET stok_saat_ini = v_stok_baru,
        updated_at = v_now
    WHERE id = v_mb.id;

    -- Detail menyimpan besaran positif sesuai CHECK qty_diminta > 0; tanda +/- ada di log_mutasi_stok
    INSERT INTO public.transaksi_stok_detail (
      transaksi_id, barang_id, qty_diminta, qty_fisik, qty_diterima, satuan, catatan_selisih
    )
    VALUES (
      v_trx_id, v_mb.id, abs(v_delta), abs(v_delta), abs(v_delta), v_mb.satuan, NULLIF(v_cat_item, '')
    );

    v_prev_hash := NULL;
    SELECT l.current_hash INTO v_prev_hash
    FROM public.log_mutasi_stok l
    ORDER BY l.id DESC
    LIMIT 1;
    v_prev_hash := COALESCE(v_prev_hash, 'GENESIS');

    v_curr_hash := encode(digest(
      v_prev_hash || '|' || v_trx_id::text || '|' || v_mb.id::text || '|' ||
      v_delta::text || '|' || v_stok_lama::text || '|' || v_stok_baru::text || '|' || v_now::text,
      'sha256'
    ), 'hex');

    INSERT INTO public.log_mutasi_stok (
      transaksi_id, barang_id, qty_mutasi, stok_sebelum, stok_sesudah, prev_hash, current_hash, created_at
    )
    VALUES (
      v_trx_id, v_mb.id, v_delta, v_stok_lama, v_stok_baru, v_prev_hash, v_curr_hash, v_now
    );

    v_row_count := v_row_count + 1;
  END LOOP;

  IF v_row_count = 0 THEN
    RAISE EXCEPTION 'Tidak ada item mutasi yang diproses';
  END IF;

  SELECT string_agg(
    d.barang_id::text || ':' || d.qty_diminta::text || '->' || COALESCE(d.qty_diterima, d.qty_fisik)::text,
    ',' ORDER BY d.barang_id, d.id
  )
  INTO v_items_snap
  FROM public.transaksi_stok_detail d
  WHERE d.transaksi_id = v_trx_id;

  v_bukti_hash := encode(digest(
    v_nomor || '|' || auth.uid()::text || '|' || auth.uid()::text || '|' || COALESCE(v_items_snap, ''),
    'sha256'
  ), 'hex');

  UPDATE public.transaksi_stok
  SET status = 'SELESAI',
      penerima_id = auth.uid(),
      penerima_scan_at = v_now,
      bukti_hash = v_bukti_hash,
      updated_at = v_now
  WHERE id = v_trx_id;

  RETURN QUERY SELECT v_trx_id, v_nomor, v_bukti_hash, 'SELESAI'::text;
END;
$$;

-- 7B. Tolak (kepala_gudang/owner) atau batalkan draft milik sendiri (staf)
CREATE OR REPLACE FUNCTION public.rpc_tolak_atau_batal_transaksi(
  p_transaksi_id uuid,
  p_aksi text,
  p_alasan text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_trx public.transaksi_stok%ROWTYPE;
  v_aksi text := upper(btrim(COALESCE(p_aksi, '')));
  v_catatan_baru text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Wajib login terlebih dahulu';
  END IF;

  SELECT gp.role INTO v_role
  FROM public.gudang_profil gp
  WHERE gp.user_id = auth.uid()
    AND gp.aktif = true;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Akun gudang tidak aktif';
  END IF;

  SELECT * INTO v_trx
  FROM public.transaksi_stok
  WHERE id = p_transaksi_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaksi tidak ditemukan';
  END IF;
  IF v_trx.status = ANY (ARRAY['SELESAI'::text, 'DITOLAK'::text, 'DIBATALKAN'::text]) THEN
    RAISE EXCEPTION 'Transaksi berstatus % tidak dapat diubah', v_trx.status;
  END IF;

  IF v_aksi = 'DITOLAK' THEN
    IF NOT (v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text])) THEN
      RAISE EXCEPTION 'Hanya Kepala Gudang atau Owner yang boleh menolak pengajuan';
    END IF;
  ELSIF v_aksi = 'DIBATALKAN' THEN
    IF v_role = 'staf' AND (v_trx.diajukan_oleh <> auth.uid() OR v_trx.status <> 'DIAJUKAN') THEN
      RAISE EXCEPTION 'Staf hanya dapat membatalkan draft pengajuan miliknya yang berstatus DIAJUKAN';
    END IF;
  ELSE
    RAISE EXCEPTION 'Aksi harus DITOLAK atau DIBATALKAN';
  END IF;

  -- Hanguskan token QR aktif bila ada
  UPDATE public.barcode_sesi_token
  SET expires_at = now()
  WHERE transaksi_id = p_transaksi_id
    AND used_at IS NULL
    AND expires_at > now();

  v_catatan_baru := CASE
    WHEN NULLIF(btrim(COALESCE(p_alasan, '')), '') IS NOT NULL THEN
      COALESCE(v_trx.catatan || E'\n', '') || '[' || v_aksi || ': ' || btrim(p_alasan) || ']'
    ELSE v_trx.catatan
  END;

  UPDATE public.transaksi_stok
  SET status = v_aksi,
      catatan = v_catatan_baru,
      updated_at = now()
  WHERE id = p_transaksi_id;

  RETURN v_aksi;
END;
$$;

-- 7C. Query riwayat & antrian aman untuk frontend (staf hanya lihat miliknya & tanpa hash internal)
CREATE OR REPLACE FUNCTION public.rpc_riwayat_transaksi_gudang(
  p_limit integer DEFAULT 50,
  p_status text DEFAULT NULL,
  p_jenis text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_lim int := GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Wajib login terlebih dahulu';
  END IF;

  v_role := public.fn_gudang_my_role();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Akun gudang tidak aktif';
  END IF;

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY row_obj->>'created_at' DESC), '[]'::jsonb)
  INTO v_result
  FROM (
    SELECT jsonb_build_object(
      'id', ts.id,
      'nomor_bukti', ts.nomor_bukti,
      'jenis', ts.jenis,
      'sumber_transaksi', ts.sumber_transaksi,
      'cabang_asal', ts.cabang_asal,
      'tujuan_cabang', ts.tujuan_cabang,
      'status', ts.status,
      'catatan', ts.catatan,
      'created_at', ts.created_at,
      'diajukan_at', ts.diajukan_at,
      'penyerah_scan_at', ts.penyerah_scan_at,
      'penerima_scan_at', ts.penerima_scan_at,
      'telegram_sent_at', ts.telegram_sent_at,
      'diajukan_oleh', ts.diajukan_oleh,
      'diajukan_nama', gp_aj.nama_lengkap,
      'penyerah_id', ts.penyerah_id,
      'penyerah_nama', gp_py.nama_lengkap,
      'penerima_id', ts.penerima_id,
      'penerima_nama', gp_pn.nama_lengkap,
      'jumlah_item', (SELECT COUNT(*) FROM public.transaksi_stok_detail d WHERE d.transaksi_id = ts.id),
      'total_qty_diminta', COALESCE((SELECT SUM(d.qty_diminta) FROM public.transaksi_stok_detail d WHERE d.transaksi_id = ts.id), 0),
      'total_qty_diterima', COALESCE((SELECT SUM(COALESCE(d.qty_diterima, d.qty_fisik)) FROM public.transaksi_stok_detail d WHERE d.transaksi_id = ts.id), 0),
      'bukti', CASE WHEN bv.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id', bv.id,
        'status_ttd', bv.status_ttd,
        'signature_mode', bv.signature_mode,
        'psre_provider', bv.psre_provider,
        'sertifikat_serial', bv.sertifikat_serial,
        'tsa_timestamp', bv.tsa_timestamp,
        'ltv_embedded', bv.ltv_embedded,
        'waktu_terbit', bv.waktu_terbit,
        'pdf_sha256_potongan', CASE WHEN bv.pdf_sha256 IS NOT NULL THEN left(bv.pdf_sha256, 10) || '...' || right(bv.pdf_sha256, 10) ELSE NULL END,
        'ukuran_byte', bv.ukuran_byte,
        'error_terakhir', bv.error_terakhir,
        'has_storage', (bv.storage_path IS NOT NULL AND btrim(bv.storage_path) <> ''),
        'log_mutasi_last_hash', CASE WHEN v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text]) THEN bv.log_mutasi_last_hash ELSE NULL END
      ) END,
      'arsip_ringkas', CASE WHEN v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text]) THEN jsonb_build_object(
        'telegram_status', (
          SELECT al.status FROM public.arsip_dokumen_stok_log al
          WHERE al.transaksi_id = ts.id AND al.channel = 'TELEGRAM'
          ORDER BY al.id DESC LIMIT 1
        ),
        'drive_status', (
          SELECT al.status FROM public.arsip_dokumen_stok_log al
          WHERE al.transaksi_id = ts.id AND al.channel = 'GOOGLE_DRIVE'
          ORDER BY al.id DESC LIMIT 1
        ),
        'drive_web_url', (
          SELECT al.drive_web_url FROM public.arsip_dokumen_stok_log al
          WHERE al.transaksi_id = ts.id AND al.channel = 'GOOGLE_DRIVE' AND al.status = 'SUKSES'
          ORDER BY al.id DESC LIMIT 1
        )
      ) ELSE NULL END
    ) AS row_obj
    FROM public.transaksi_stok ts
    LEFT JOIN public.gudang_profil gp_aj ON gp_aj.user_id = ts.diajukan_oleh
    LEFT JOIN public.gudang_profil gp_py ON gp_py.user_id = ts.penyerah_id
    LEFT JOIN public.gudang_profil gp_pn ON gp_pn.user_id = ts.penerima_id
    LEFT JOIN public.bukti_verifikasi_stok bv ON bv.transaksi_id = ts.id
    WHERE (
      v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text])
      OR (ts.diajukan_oleh = auth.uid() OR ts.penerima_id = auth.uid())
    )
    AND (p_status IS NULL OR btrim(p_status) = '' OR ts.status = upper(btrim(p_status)))
    AND (p_jenis IS NULL OR btrim(p_jenis) = '' OR ts.jenis = upper(btrim(p_jenis)))
    ORDER BY ts.created_at DESC
    LIMIT v_lim
  ) sub;

  RETURN v_result;
END;
$$;

-- 7D. Detail lengkap satu transaksi untuk UI (patuh role)
CREATE OR REPLACE FUNCTION public.rpc_detail_transaksi_gudang(
  p_transaksi_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_trx public.transaksi_stok%ROWTYPE;
  v_items jsonb;
  v_bukti jsonb;
  v_logs jsonb;
  v_token_info jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Wajib login terlebih dahulu';
  END IF;

  v_role := public.fn_gudang_my_role();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Akun gudang tidak aktif';
  END IF;

  SELECT * INTO v_trx
  FROM public.transaksi_stok
  WHERE id = p_transaksi_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaksi tidak ditemukan';
  END IF;

  IF v_role = 'staf' AND v_trx.diajukan_oleh IS DISTINCT FROM auth.uid() AND v_trx.penerima_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Anda tidak memiliki akses ke transaksi ini';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'detail_id', d.id,
      'barang_id', d.barang_id,
      'sku', mb.sku,
      'barcode_sku', mb.barcode_sku,
      'nama_barang', mb.nama_barang,
      'satuan', d.satuan,
      'qty_diminta', d.qty_diminta,
      'qty_fisik', d.qty_fisik,
      'qty_diterima', COALESCE(d.qty_diterima, d.qty_fisik),
      'stok_saat_ini', mb.stok_saat_ini,
      'catatan_selisih', d.catatan_selisih
    ) ORDER BY mb.nama_barang ASC
  ), '[]'::jsonb)
  INTO v_items
  FROM public.transaksi_stok_detail d
  JOIN public.master_barang mb ON mb.id = d.barang_id
  WHERE d.transaksi_id = p_transaksi_id;

  SELECT CASE WHEN bv.id IS NULL THEN NULL ELSE jsonb_build_object(
    'id', bv.id,
    'no_bukti', bv.no_bukti,
    'status_ttd', bv.status_ttd,
    'signature_mode', bv.signature_mode,
    'psre_provider', bv.psre_provider,
    'psre_ref_id', CASE WHEN v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text]) THEN bv.psre_ref_id ELSE NULL END,
    'sertifikat_serial', bv.sertifikat_serial,
    'tsa_timestamp', bv.tsa_timestamp,
    'ltv_embedded', bv.ltv_embedded,
    'emeterai_serial', bv.emeterai_serial,
    'pdf_sha256', bv.pdf_sha256,
    'ukuran_byte', bv.ukuran_byte,
    'signed_at', bv.signed_at,
    'waktu_terbit', bv.waktu_terbit,
    'error_terakhir', bv.error_terakhir,
    'has_storage', (bv.storage_path IS NOT NULL AND btrim(bv.storage_path) <> ''),
    'log_mutasi_last_hash', CASE WHEN v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text]) THEN bv.log_mutasi_last_hash ELSE NULL END
  ) END
  INTO v_bukti
  FROM public.bukti_verifikasi_stok bv
  WHERE bv.transaksi_id = p_transaksi_id;

  IF v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text]) THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', al.id,
        'channel', al.channel,
        'status', al.status,
        'attempt_no', al.attempt_no,
        'telegram_message_id', al.telegram_message_id,
        'drive_file_id', al.drive_file_id,
        'drive_web_url', al.drive_web_url,
        'http_status', al.http_status,
        'error_message', al.error_message,
        'created_at', al.created_at
      ) ORDER BY al.id DESC
    ), '[]'::jsonb)
    INTO v_logs
    FROM (
      SELECT * FROM public.arsip_dokumen_stok_log
      WHERE transaksi_id = p_transaksi_id
      ORDER BY id DESC LIMIT 30
    ) al;

    SELECT jsonb_build_object(
      'aktif', (b.expires_at > now() AND b.used_at IS NULL),
      'expires_at', b.expires_at,
      'diperpanjang_count', b.diperpanjang_count,
      'used_at', b.used_at
    )
    INTO v_token_info
    FROM public.barcode_sesi_token b
    WHERE b.transaksi_id = p_transaksi_id
    ORDER BY b.created_at DESC
    LIMIT 1;
  ELSE
    v_logs := '[]'::jsonb;
    v_token_info := NULL;
  END IF;

  RETURN jsonb_build_object(
    'transaksi', jsonb_build_object(
      'id', v_trx.id,
      'nomor_bukti', v_trx.nomor_bukti,
      'jenis', v_trx.jenis,
      'sumber_transaksi', v_trx.sumber_transaksi,
      'cabang_asal', v_trx.cabang_asal,
      'tujuan_cabang', v_trx.tujuan_cabang,
      'status', v_trx.status,
      'catatan', v_trx.catatan,
      'created_at', v_trx.created_at,
      'diajukan_at', v_trx.diajukan_at,
      'penyerah_scan_at', v_trx.penyerah_scan_at,
      'penerima_scan_at', v_trx.penerima_scan_at,
      'telegram_sent_at', v_trx.telegram_sent_at,
      'diajukan_oleh', v_trx.diajukan_oleh,
      'diajukan_nama', (SELECT nama_lengkap FROM public.gudang_profil WHERE user_id = v_trx.diajukan_oleh),
      'penyerah_id', v_trx.penyerah_id,
      'penyerah_nama', (SELECT nama_lengkap FROM public.gudang_profil WHERE user_id = v_trx.penyerah_id),
      'penerima_id', v_trx.penerima_id,
      'penerima_nama', (SELECT nama_lengkap FROM public.gudang_profil WHERE user_id = v_trx.penerima_id)
    ),
    'items', v_items,
    'bukti', v_bukti,
    'arsip_logs', v_logs,
    'token_terakhir', v_token_info
  );
END;
$$;

-- 7E. Audit integritas rantai hash log_mutasi_stok (owner & kepala_gudang)
CREATE OR REPLACE FUNCTION public.rpc_verifikasi_integritas_ledger(
  p_limit integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_total bigint;
  v_anomali jsonb;
  v_valid boolean;
  v_last_hash text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Wajib login terlebih dahulu';
  END IF;

  v_role := public.fn_gudang_my_role();
  IF v_role IS NULL OR NOT (v_role = ANY (ARRAY['kepala_gudang'::text, 'owner'::text])) THEN
    RAISE EXCEPTION 'Hanya Kepala Gudang atau Owner yang boleh menjalankan audit ledger';
  END IF;

  SELECT COUNT(*) INTO v_total FROM public.log_mutasi_stok;

  SELECT l.current_hash INTO v_last_hash
  FROM public.log_mutasi_stok l
  ORDER BY l.id DESC LIMIT 1;

  WITH chain AS (
    SELECT
      l.id,
      l.transaksi_id,
      l.qty_mutasi,
      l.stok_sebelum,
      l.stok_sesudah,
      l.prev_hash,
      l.current_hash,
      LAG(l.current_hash, 1, 'GENESIS') OVER (ORDER BY l.id ASC) AS expected_prev_hash
    FROM public.log_mutasi_stok l
  )
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'log_id', c.id,
      'transaksi_id', c.transaksi_id,
      'masalah', CASE
        WHEN c.prev_hash IS DISTINCT FROM c.expected_prev_hash THEN 'RANTAI_PREV_HASH_PUTUS'
        WHEN (c.stok_sebelum + c.qty_mutasi) IS DISTINCT FROM c.stok_sesudah THEN 'SELISIH_HITUNGAN_STOK'
        WHEN c.current_hash !~ '^[0-9a-f]{64}$' THEN 'FORMAT_HASH_TIDAK_VALID'
      END
    ) ORDER BY c.id DESC
  ), '[]'::jsonb)
  INTO v_anomali
  FROM (
    SELECT * FROM chain
    WHERE prev_hash IS DISTINCT FROM expected_prev_hash
       OR (stok_sebelum + qty_mutasi) IS DISTINCT FROM stok_sesudah
       OR current_hash !~ '^[0-9a-f]{64}$'
    ORDER BY id DESC
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 500), 1000))
  ) c;

  v_valid := (jsonb_array_length(v_anomali) = 0);

  RETURN jsonb_build_object(
    'integritas_valid', v_valid,
    'total_baris_ledger', v_total,
    'last_hash', v_last_hash,
    'jumlah_anomali', jsonb_array_length(v_anomali),
    'anomali', v_anomali,
    'diperiksa_pada_wita', to_char(now() AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI:SS WITA')
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. RPC KHUSUS EDGE FUNCTION (SERVICE_ROLE ONLY — ANTI-ENUMERASI & RATE LIMIT)
-- -----------------------------------------------------------------------------

-- 8A. Ambil record bukti internal untuk verifikasi HMAC constant-time di Edge Function
CREATE OR REPLACE FUNCTION public.rpc_get_bukti_by_no_bukti_internal(
  p_no_bukti text
)
RETURNS TABLE(
  bukti_id uuid,
  transaksi_id uuid,
  no_bukti text,
  payload_hmac text,
  pdf_sha256 text,
  status_ttd text,
  signature_mode text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    bv.id,
    bv.transaksi_id,
    bv.no_bukti,
    bv.payload_hmac,
    bv.pdf_sha256,
    bv.status_ttd,
    bv.signature_mode
  FROM public.bukti_verifikasi_stok bv
  WHERE upper(bv.no_bukti) = upper(btrim(COALESCE(p_no_bukti, '')))
  LIMIT 1;
$$;

-- 8B. Cek keaslian bukti PDF (dipanggil HANYA oleh Edge Function verifikasi-bukti)
CREATE OR REPLACE FUNCTION public.rpc_cek_keaslian_bukti_pdf(
  p_pdf_sha256 text DEFAULT NULL,
  p_no_bukti text DEFAULT NULL,
  p_include_internal boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sha text := NULLIF(lower(btrim(COALESCE(p_pdf_sha256, ''))), '');
  v_nb text := NULLIF(upper(btrim(COALESCE(p_no_bukti, ''))), '');
  v_bv public.bukti_verifikasi_stok%ROWTYPE;
  v_bv_nb public.bukti_verifikasi_stok%ROWTYPE;
  v_trx public.transaksi_stok%ROWTYPE;
  v_items jsonb;
  v_qty_total numeric := 0;
  v_item_count int := 0;
  v_arsip jsonb := NULL;
  v_gp_aj text;
  v_gp_py text;
  v_gp_pn text;
BEGIN
  IF v_sha IS NULL AND v_nb IS NULL THEN
    RETURN jsonb_build_object('status_verifikasi', 'TIDAK_DITEMUKAN', 'alasan', 'PARAMETER_KOSONG');
  END IF;

  IF v_sha IS NOT NULL AND v_sha !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status_verifikasi', 'TIDAK_VALID', 'alasan', 'FORMAT_HASH_TIDAK_VALID');
  END IF;

  -- Jalur 1: Verifikasi berdasarkan SHA-256 file PDF
  IF v_sha IS NOT NULL THEN
    SELECT * INTO v_bv
    FROM public.bukti_verifikasi_stok
    WHERE pdf_sha256 = v_sha
    LIMIT 1;

    IF NOT FOUND THEN
      -- Jika disertai no_bukti, cek apakah ada bukti terdaftar dengan hash berbeda
      IF v_nb IS NOT NULL THEN
        SELECT * INTO v_bv_nb
        FROM public.bukti_verifikasi_stok
        WHERE upper(no_bukti) = v_nb
        LIMIT 1;

        IF FOUND THEN
          RETURN jsonb_build_object(
            'status_verifikasi', 'TIDAK_VALID',
            'alasan', 'HASH_PDF_BERBEDA',
            'no_bukti', v_bv_nb.no_bukti,
            'status_ttd', v_bv_nb.status_ttd,
            'signature_mode', v_bv_nb.signature_mode,
            'hash_cocok', false,
            'pdf_sha256_input_potongan', left(v_sha, 12) || '...' || right(v_sha, 12)
          );
        END IF;
      END IF;

      RETURN jsonb_build_object(
        'status_verifikasi', 'TIDAK_DITEMUKAN',
        'alasan', 'HASH_TIDAK_TERDAFTAR',
        'hash_cocok', false,
        'pdf_sha256_input_potongan', left(v_sha, 12) || '...' || right(v_sha, 12)
      );
    END IF;

    -- Hash cocok, cek jika no_bukti yang dikirim tidak selaras
    IF v_nb IS NOT NULL AND upper(v_bv.no_bukti) <> v_nb THEN
      RETURN jsonb_build_object(
        'status_verifikasi', 'TIDAK_VALID',
        'alasan', 'NO_BUKTI_TIDAK_COCOK_DENGAN_HASH',
        'hash_cocok', false
      );
    END IF;

    IF v_bv.status_ttd <> 'SIGNED' THEN
      RETURN jsonb_build_object(
        'status_verifikasi', 'TIDAK_VALID',
        'alasan', 'DOKUMEN_BELUM_SIGNED_FINAL',
        'no_bukti', v_bv.no_bukti,
        'status_ttd', v_bv.status_ttd
      );
    END IF;
  ELSE
    -- Jalur 2: Tanpa p_pdf_sha256 (hanya boleh dipanggil Edge Function setelah validasi HMAC/login)
    SELECT * INTO v_bv
    FROM public.bukti_verifikasi_stok
    WHERE upper(no_bukti) = v_nb
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('status_verifikasi', 'TIDAK_DITEMUKAN', 'alasan', 'NO_BUKTI_TIDAK_TERDAFTAR');
    END IF;
  END IF;

  SELECT * INTO v_trx FROM public.transaksi_stok WHERE id = v_bv.transaksi_id;
  SELECT nama_lengkap INTO v_gp_aj FROM public.gudang_profil WHERE user_id = v_trx.diajukan_oleh;
  SELECT nama_lengkap INTO v_gp_py FROM public.gudang_profil WHERE user_id = v_trx.penyerah_id;
  SELECT nama_lengkap INTO v_gp_pn FROM public.gudang_profil WHERE user_id = v_trx.penerima_id;

  SELECT
    COUNT(*)::int,
    COALESCE(SUM(COALESCE(d.qty_diterima, d.qty_fisik)), 0)
  INTO v_item_count, v_qty_total
  FROM public.transaksi_stok_detail d
  WHERE d.transaksi_id = v_trx.id;

  IF p_include_internal THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'sku', mb.sku,
        'nama_barang', mb.nama_barang,
        'qty_diminta', d.qty_diminta,
        'qty_fisik', d.qty_fisik,
        'qty_diterima', COALESCE(d.qty_diterima, d.qty_fisik),
        'satuan', d.satuan,
        'catatan_selisih', d.catatan_selisih
      ) ORDER BY mb.nama_barang ASC
    ), '[]'::jsonb)
    INTO v_items
    FROM public.transaksi_stok_detail d
    JOIN public.master_barang mb ON mb.id = d.barang_id
    WHERE d.transaksi_id = v_trx.id;

    SELECT jsonb_build_object(
      'telegram_sent_at', v_trx.telegram_sent_at,
      'telegram_message_id', (
        SELECT al.telegram_message_id FROM public.arsip_dokumen_stok_log al
        WHERE al.transaksi_id = v_trx.id AND al.channel = 'TELEGRAM' AND al.status = 'SUKSES'
        ORDER BY al.id DESC LIMIT 1
      ),
      'drive_file_id', (
        SELECT al.drive_file_id FROM public.arsip_dokumen_stok_log al
        WHERE al.transaksi_id = v_trx.id AND al.channel = 'GOOGLE_DRIVE' AND al.status = 'SUKSES'
        ORDER BY al.id DESC LIMIT 1
      ),
      'drive_web_url', (
        SELECT al.drive_web_url FROM public.arsip_dokumen_stok_log al
        WHERE al.transaksi_id = v_trx.id AND al.channel = 'GOOGLE_DRIVE' AND al.status = 'SUKSES'
        ORDER BY al.id DESC LIMIT 1
      )
    ) INTO v_arsip;

    RETURN jsonb_build_object(
      'status_verifikasi', CASE WHEN v_bv.status_ttd = 'SIGNED' THEN 'VALID' ELSE 'MENUNGGU_TTD' END,
      'mode_akses', 'INTERNAL',
      'hash_cocok', (v_sha IS NOT NULL AND v_bv.pdf_sha256 = v_sha),
      'transaksi_id', v_trx.id,
      'bukti_id', v_bv.id,
      'no_bukti', v_bv.no_bukti,
      'jenis', v_trx.jenis,
      'sumber_transaksi', v_trx.sumber_transaksi,
      'status_transaksi', v_trx.status,
      'cabang_asal', v_trx.cabang_asal,
      'tujuan_cabang', v_trx.tujuan_cabang,
      'catatan', v_trx.catatan,
      'waktu_terbit_wita', to_char(v_bv.waktu_terbit AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI:SS WITA'),
      'waktu_terima_wita', CASE WHEN v_trx.penerima_scan_at IS NOT NULL THEN to_char(v_trx.penerima_scan_at AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI:SS WITA') ELSE NULL END,
      'status_ttd', v_bv.status_ttd,
      'signature_mode', v_bv.signature_mode,
      'tersertifikasi_psre', (v_bv.signature_mode = 'PSRE_RESMI' AND v_bv.status_ttd = 'SIGNED'),
      'label_keabsahan', CASE WHEN v_bv.signature_mode = 'PSRE_RESMI' THEN 'TERTANDATANGANI PSrE RESMI' ELSE 'INTERNAL / BELUM TERSERTIFIKASI PSrE' END,
      'psre_provider', v_bv.psre_provider,
      'sertifikat_serial', v_bv.sertifikat_serial,
      'tsa_timestamp_wita', CASE WHEN v_bv.tsa_timestamp IS NOT NULL THEN to_char(v_bv.tsa_timestamp AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI:SS WITA') ELSE NULL END,
      'ltv_embedded', v_bv.ltv_embedded,
      'emeterai_serial', v_bv.emeterai_serial,
      'pdf_sha256', v_bv.pdf_sha256,
      'pdf_sha256_potongan', CASE WHEN v_bv.pdf_sha256 IS NOT NULL THEN left(v_bv.pdf_sha256, 12) || '...' || right(v_bv.pdf_sha256, 12) ELSE NULL END,
      'ukuran_byte', v_bv.ukuran_byte,
      'storage_path', v_bv.storage_path,
      'log_mutasi_last_hash', v_bv.log_mutasi_last_hash,
      'jumlah_jenis_item', v_item_count,
      'total_qty_diterima', v_qty_total,
      'items', v_items,
      'petugas_lengkap', jsonb_build_object(
        'pengaju_nama', v_gp_aj,
        'penyiap_nama', v_gp_py,
        'penerima_nama', v_gp_pn
      ),
      'arsip', v_arsip
    );
  ELSE
    -- Mode PUBLIK terbatas: TANPA SKU, user_id, email, nama lengkap, sisa stok, canonical_payload, HMAC, storage_path, drive URL, atau ledger hash
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'nama_barang', mb.nama_barang,
        'qty_diterima', COALESCE(d.qty_diterima, d.qty_fisik),
        'satuan', d.satuan
      ) ORDER BY mb.nama_barang ASC
    ), '[]'::jsonb)
    INTO v_items
    FROM public.transaksi_stok_detail d
    JOIN public.master_barang mb ON mb.id = d.barang_id
    WHERE d.transaksi_id = v_trx.id;

    RETURN jsonb_build_object(
      'status_verifikasi', CASE WHEN v_bv.status_ttd = 'SIGNED' THEN 'VALID' ELSE 'MENUNGGU_TTD' END,
      'mode_akses', 'PUBLIK',
      'hash_cocok', (v_sha IS NOT NULL AND v_bv.pdf_sha256 = v_sha),
      'no_bukti', v_bv.no_bukti,
      'status_transaksi', v_trx.status,
      'cabang_asal', v_trx.cabang_asal,
      'tujuan_cabang', v_trx.tujuan_cabang,
      'waktu_terbit_wita', to_char(v_bv.waktu_terbit AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI:SS WITA'),
      'waktu_terima_wita', CASE WHEN v_trx.penerima_scan_at IS NOT NULL THEN to_char(v_trx.penerima_scan_at AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI:SS WITA') ELSE NULL END,
      'status_ttd', v_bv.status_ttd,
      'signature_mode', v_bv.signature_mode,
      'tersertifikasi_psre', (v_bv.signature_mode = 'PSRE_RESMI' AND v_bv.status_ttd = 'SIGNED'),
      'label_keabsahan', CASE WHEN v_bv.signature_mode = 'PSRE_RESMI' THEN 'TERTANDATANGANI PSrE RESMI' ELSE 'INTERNAL / BELUM TERSERTIFIKASI PSrE' END,
      'psre_provider', v_bv.psre_provider,
      'sertifikat_serial', v_bv.sertifikat_serial,
      'tsa_timestamp_wita', CASE WHEN v_bv.tsa_timestamp IS NOT NULL THEN to_char(v_bv.tsa_timestamp AT TIME ZONE 'Asia/Makassar', 'YYYY-MM-DD HH24:MI:SS WITA') ELSE NULL END,
      'ltv_embedded', v_bv.ltv_embedded,
      'emeterai_serial', v_bv.emeterai_serial,
      'pdf_sha256_potongan', CASE WHEN v_bv.pdf_sha256 IS NOT NULL THEN left(v_bv.pdf_sha256, 12) || '...' || right(v_bv.pdf_sha256, 12) ELSE NULL END,
      'jumlah_jenis_item', v_item_count,
      'total_qty_diterima', v_qty_total,
      'items', v_items,
      'petugas_masked', jsonb_build_object(
        'pengaju', 'Staf Pengaju (' || public.fn_mask_nama(v_gp_aj) || ')',
        'penyiap', 'Kepala Gudang (' || public.fn_mask_nama(v_gp_py) || ')',
        'penerima', 'Staf Penerima (' || public.fn_mask_nama(v_gp_pn) || ')'
      )
    );
  END IF;
END;
$$;

-- 8C. Rate limiter atomik berbasis database untuk Edge Function publik
CREATE OR REPLACE FUNCTION public.rpc_cek_rate_limit_verifikasi(
  p_bucket_key text,
  p_max_hits integer DEFAULT 30,
  p_window_seconds integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_win_sec int := GREATEST(10, LEAST(COALESCE(p_window_seconds, 60), 3600));
  v_max int := GREATEST(1, LEAST(COALESCE(p_max_hits, 30), 1000));
  v_epoch bigint := floor(extract(epoch FROM now()))::bigint;
  v_win_start timestamptz := to_timestamp((v_epoch / v_win_sec) * v_win_sec);
  v_reset_at timestamptz := v_win_start + make_interval(secs => v_win_sec);
  v_hits int;
BEGIN
  IF p_bucket_key IS NULL OR btrim(p_bucket_key) = '' THEN
    RETURN jsonb_build_object('allowed', false, 'remaining', 0, 'reset_at', v_reset_at);
  END IF;

  INSERT INTO public.verifikasi_rate_limit (bucket_key, window_start, hit_count)
  VALUES (left(btrim(p_bucket_key), 128), v_win_start, 1)
  ON CONFLICT (bucket_key, window_start)
  DO UPDATE SET hit_count = public.verifikasi_rate_limit.hit_count + 1
  RETURNING hit_count INTO v_hits;

  -- Pembersihan ringan data rate-limit lebih dari 24 jam
  IF random() < 0.02 THEN
    DELETE FROM public.verifikasi_rate_limit
    WHERE window_start < now() - interval '24 hours';
  END IF;

  RETURN jsonb_build_object(
    'allowed', (v_hits <= v_max),
    'remaining', GREATEST(0, v_max - v_hits),
    'hit_count', v_hits,
    'reset_at', v_reset_at
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. PENGUNCIAN HAK EXECUTE SELURUH FUNGSI GUDANG (CABUT PUBLIC & ANON)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_gudang_my_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_gudang_my_role() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.fn_gudang_is_active() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_gudang_is_active() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.fn_gudang_has_role(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_gudang_has_role(text[]) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.fn_mask_nama(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_mask_nama(text) TO service_role;

REVOKE ALL ON FUNCTION public.fn_next_nomor_bukti(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_next_nomor_bukti(text) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ledger_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lock_completed_trx() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_bukti_verifikasi_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_arsip_log_immutable() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.rpc_ajukan_permintaan(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_ajukan_permintaan(text, text, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_buat_atau_perpanjang_qr(uuid, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_buat_atau_perpanjang_qr(uuid, jsonb, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_konfirmasi_terima_qr(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_konfirmasi_terima_qr(text) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_mutasi_langsung(text, text, text, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_mutasi_langsung(text, text, text, jsonb, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_tolak_atau_batal_transaksi(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_tolak_atau_batal_transaksi(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_riwayat_transaksi_gudang(integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_riwayat_transaksi_gudang(integer, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_detail_transaksi_gudang(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_detail_transaksi_gudang(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_verifikasi_integritas_ledger(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_verifikasi_integritas_ledger(integer) TO authenticated;

-- Fungsi internal Edge Function (DILARANG dibuka ke anon/authenticated)
REVOKE ALL ON FUNCTION public.rpc_get_bukti_by_no_bukti_internal(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_bukti_by_no_bukti_internal(text) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_cek_keaslian_bukti_pdf(text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_cek_keaslian_bukti_pdf(text, text, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_cek_rate_limit_verifikasi(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_cek_rate_limit_verifikasi(text, integer, integer) TO service_role;

COMMIT;

-- =============================================================================
-- SELESAI — Lanjutkan dengan query verifikasi singkat di bawah (read-only) bila perlu:
-- SELECT id, name, public FROM storage.buckets WHERE name = 'arsip-bukti-stok';
-- SELECT tablename, count(*) AS jml_policy FROM pg_policies
-- WHERE schemaname = 'public' AND tablename IN (
--   'gudang_profil','master_barang','transaksi_stok','transaksi_stok_detail',
--   'barcode_sesi_token','log_mutasi_stok','bukti_verifikasi_stok',
--   'arsip_dokumen_stok_log','verifikasi_rate_limit'
-- ) GROUP BY tablename ORDER BY tablename;
-- =============================================================================