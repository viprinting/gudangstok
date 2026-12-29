-- =============================================================================
-- TAMBAHAN TAHAP 3: Pendaftaran Profil Akun Operasional Gudang (Gilang & Susi)
-- File   : sql/02_seed_akun_gudang.sql
-- Target : SQL Editor Supabase — IDEMPOTENT (SQL murni, tanpa GAS/TS)
--
-- LANGKAH WAJIB SEBELUM MENJALANKAN SQL INI:
--   1. Buka Dashboard Supabase > Authentication > Users > Add user > Create new user
--   2. Buat akun 1:
--        Email   : gilang@blimi.internal  (atau email asli pilihan Anda)
--        Password: (isi password kuat pilihan Anda)
--        Centang : Auto Confirm User
--   3. Buat akun 2:
--        Email   : susi@blimi.internal    (atau email asli pilihan Anda)
--        Password: (isi password kuat pilihan Anda)
--        Centang : Auto Confirm User
--   4. Bila memakai alamat email berbeda, sesuaikan email di blok DO di bawah.
--
-- PEMETAAN ROLE (patuh CHECK gudang_profil_role_check: staf | kepala_gudang | owner):
--   - Gilang ("kepala gudang") -> role = 'kepala_gudang', cabang = 'blimi', aktif = true
--   - Susi   ("Staf Packing")  -> role = 'staf',          cabang = 'blimi', aktif = true
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_akun record;
  v_user_id uuid;
BEGIN
  FOR v_akun IN
    SELECT *
    FROM (VALUES
      ('gilang@blimi.internal'::text, 'Gilang'::text, 'kepala_gudang'::text, 'blimi'::text, true),
      ('susi@blimi.internal'::text,   'Susi'::text,   'staf'::text,          'blimi'::text, true)
    ) AS t(email, nama_lengkap, role, cabang, aktif)
  LOOP
    SELECT u.id INTO v_user_id
    FROM auth.users u
    WHERE lower(u.email) = lower(v_akun.email)
    LIMIT 1;

    IF v_user_id IS NULL THEN
      RAISE EXCEPTION 'User Auth dengan email % belum ada di auth.users. Buat dulu di Dashboard Supabase > Authentication > Users > Add user (centang Auto Confirm User), lalu jalankan ulang SQL ini.', v_akun.email;
    END IF;

    INSERT INTO public.gudang_profil (user_id, nama_lengkap, role, cabang, aktif)
    VALUES (v_user_id, v_akun.nama_lengkap, v_akun.role, v_akun.cabang, v_akun.aktif)
    ON CONFLICT (user_id) DO UPDATE
      SET nama_lengkap = EXCLUDED.nama_lengkap,
          role         = EXCLUDED.role,
          cabang       = EXCLUDED.cabang,
          aktif        = EXCLUDED.aktif;

    RAISE NOTICE 'OK: Profil % (%) terdaftar dengan role=% cabang=% aktif=%',
      v_akun.nama_lengkap, v_akun.email, v_akun.role, v_akun.cabang, v_akun.aktif;
  END LOOP;
END $$;

COMMIT;

-- Verifikasi akhir profil gudang + email Auth
SELECT
  gp.user_id,
  u.email,
  gp.nama_lengkap,
  gp.role,
  gp.cabang,
  gp.aktif,
  (u.email_confirmed_at IS NOT NULL) AS auth_confirmed
FROM public.gudang_profil gp
JOIN auth.users u ON u.id = gp.user_id
ORDER BY gp.role, gp.nama_lengkap;