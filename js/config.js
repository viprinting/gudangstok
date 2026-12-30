/* Konfigurasi publik Frontend PWA - DILARANG menaruh service_role / secret di file ini */
window.GUDANG_CONFIG = Object.freeze({
  APP_NAME: "Gudang Stok BLIMI",
  APP_SHORT_NAME: "StokBLIMI",
  DEFAULT_CABANG: "blimi",
  TIMEZONE: "Asia/Makassar",
  WA_EMAIL_DOMAIN: "blimi.internal",
  SW_CACHE_VERSION: "v2",
  SUPABASE_PROJECT_REF: "kpnknwizyzdyefrpwyjh",
  SUPABASE_URL: "https://kpnknwizyzdyefrpwyjh.supabase.co",
  // Tempel Publishable / Anon Key dari Dashboard Supabase > Project Settings > API Keys
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtwbmtud2l6eXpkeWVmcnB3eWpoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0ODEyNTEsImV4cCI6MjExMzA1NzI1MX0.xKlUop3iDBNZu_wWOZB0elsvarkp9QBSle55NUhKo34",
  // Opsional: isi URL domain frontend final (mis. https://namadomain.vercel.app)
  PUBLIC_VERIFY_BASE_URL: "",
  VERIFY_EXTERNAL_URL: "https://tte.komdigi.go.id/verifyPDF",
  SIGNED_URL_TTL_SECONDS: 120
});