$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$WebAppUrl = (Read-Host "Masukkan URL Web App GAS (berakhiran /exec)").Trim()
$Secret    = (Read-Host "Masukkan DRIVE_ARCHIVE_SECRET").Trim()

if ([string]::IsNullOrWhiteSpace($WebAppUrl) -or [string]::IsNullOrWhiteSpace($Secret)) {
  throw "URL Web App dan Secret wajib diisi."
}

Write-Host "`n[1/2] Uji PING ke Google Apps Script..." -ForegroundColor Cyan
$PingBody = @{
  action = 'ping'
  secret = $Secret
} | ConvertTo-Json -Compress

$PingResp = Invoke-RestMethod -Uri $WebAppUrl -Method Post -ContentType 'application/json; charset=utf-8' -Body $PingBody
$PingResp | ConvertTo-Json -Depth 5

if (-not $PingResp.ok) {
  throw "PING GAGAL: $($PingResp.error_code) - $($PingResp.error)"
}

Write-Host "`n[2/2] Uji upload raw binary PDF + verifikasi SHA-256 bit-for-bit..." -ForegroundColor Cyan
$PdfLines = @(
  '%PDF-1.4',
  '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
  '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
  '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
  'trailer << /Root 1 0 R >>',
  '%%EOF'
)
$PdfBytes = [System.Text.Encoding]::ASCII.GetBytes(($PdfLines -join "`n") + "`n")
$ShaObj = [System.Security.Cryptography.SHA256]::Create()
$ExpectedSha = ([BitConverter]::ToString($ShaObj.ComputeHash($PdfBytes)) -replace '-', '').ToLowerInvariant()
$ShaObj.Dispose()
$Base64Pdf = [Convert]::ToBase64String($PdfBytes)

$PeriodeYm = Get-Date -Format 'yyyy-MM'
$TestName  = "UJI_ARSIP_RAW_$(Get-Date -Format 'yyyyMMdd_HHmmss').pdf"

$UploadBody = @{
  action          = 'upload_pdf'
  secret          = $Secret
  no_bukti        = 'UJI-ARSIP-0001'
  file_name       = $TestName
  periode_ym      = $PeriodeYm
  signature_mode  = 'SELF_SIGNED_DEMO'
  expected_sha256 = $ExpectedSha
  file_base64     = $Base64Pdf
} | ConvertTo-Json -Compress

$UploadResp = Invoke-RestMethod -Uri $WebAppUrl -Method Post -ContentType 'application/json; charset=utf-8' -Body $UploadBody
$UploadResp | ConvertTo-Json -Depth 5

if (-not $UploadResp.ok) {
  throw "UPLOAD GAGAL: $($UploadResp.error_code) - $($UploadResp.error)"
}
if ($UploadResp.actual_sha256 -ne $ExpectedSha -or $UploadResp.stored_sha256 -ne $ExpectedSha) {
  throw "INTEGRITAS GAGAL: SHA-256 tidak identik!"
}
if ($UploadResp.mime_type -ne 'application/pdf') {
  throw "MIME SALAH: $($UploadResp.mime_type) (seharusnya application/pdf)"
}

Write-Host "`nOK - File tersimpan sebagai raw binary PDF tanpa konversi Google Docs!" -ForegroundColor Green
Write-Host "Folder : $($UploadResp.folder_path)" -ForegroundColor Green
Write-Host "SHA256 : $ExpectedSha" -ForegroundColor Green
Write-Host "Link   : $($UploadResp.drive_web_url)" -ForegroundColor Green
Write-Host "Catatan: Anda boleh menghapus file $TestName di Google Drive setelah selesai cek." -ForegroundColor Gray