# Panduan Deploy Google Apps Script Web App (`gas/Code.gs`)

## 1. Buat Proyek Apps Script Baru
1. Buka **[https://script.google.com](https://script.google.com)** memakai akun Google pemilik arsip Drive.
2. Klik **New project**, ganti nama proyek menjadi `Gudang Arsip Stok PDF`.
3. Buka **Project Settings** (ikon gerigi kiri):
   - Set **Time zone** ke `(GMT+08:00) Makassar` (`Asia/Makassar`).
4. Hapus seluruh isi `Code.gs` bawaan, tempel isi file `C:\gudang-stok-pwa\gas\Code.gs`, lalu tekan **Ctrl+S**.

## 2. Isi Script Properties & Berikan Izin Drive
1. Pada dropdown fungsi di toolbar atas editor, pilih **`initArsipConfigIfEmpty`**, lalu klik **Run**.
2. Saat diminta **Review permissions**, izinkan akses Google Drive (akun pemilik).
3. Buka **Execution log**: salin nilai `DRIVE_ARCHIVE_SECRET` (64 karakter hex acak) dan simpan aman untuk diisi nanti ke Supabase Secret **`GOOGLE_DRIVE_SECRET`** pada Tahap 4/5.
   - Opsional: bila ingin mengarsipkan ke folder Google Drive tertentu (bukan root Drive), buka **Project Settings > Script Properties > Add script property**, isi `ROOT_FOLDER_ID` dengan ID folder tujuan.

## 3. Deploy sebagai Web App
1. Klik **Deploy > New deployment**.
2. Pilih jenis **Web app**.
3. Isi konfigurasi:
   - **Description:** `Arsip PDF Stok Gudang v1`
   - **Execute as:** `Me (email Anda)`
   - **Who has access:** `Anyone` *(tetap aman karena setiap POST wajib membawa `DRIVE_ARCHIVE_SECRET`)*
4. Klik **Deploy**, lalu salin **Web app URL** (berakhiran `/exec`) untuk diisi nanti ke Supabase Secret **`GOOGLE_DRIVE_ENDPOINT`**.
5. **Penting saat memperbarui kode nanti:** gunakan **Deploy > Manage deployments > Edit > Version: New version** agar URL `/exec` tidak berubah.

## 4. Pengujian Raw Binary Tanpa Konversi
Jalankan di **Terminal PowerShell Windows**:

    & "C:\gudang-stok-pwa\gas\uji_upload_drive.ps1"

Kriteria lulus:
- Langkah `[1/2]` mengembalikan `ok: true` dan `root_folder_name: "Arsip_Stok"`.
- Langkah `[2/2]` mengembalikan `ok: true`, `mime_type: "application/pdf"`, `integrity_verified: true`, serta `actual_sha256` dan `stored_sha256` sama persis dengan hash lokal PowerShell.
- Di Google Drive muncul folder `Arsip_Stok/YYYY-MM/` berisi file `UJI_ARSIP_RAW_....pdf` berikon **PDF** (bukan ikon Google Docs).