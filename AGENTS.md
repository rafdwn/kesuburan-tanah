# AGENTS.md

API monitoring kesuburan tanah (Soil Cloud) — Express 5 + Supabase, deploy Vercel. Proyek PBL semester 5; dokumen dan UI memakai **Bahasa Indonesia**.

## Posisi & stack

- Repo nyata ada di `kesuburan-tanah/` (git root). Semua perintah dijalankan dari folder itu; folder induk hanya pembungkus.
- CommonJS, tanpa build step. Backend satu file `server.js`; Vercel masuk lewat `api/index.js` → `server.js`. Frontend vanilla di `public/dashboard/`, Chart.js dari CDN.
- Tidak ada test, lint, atau typecheck. Verifikasi = jalankan server lalu panggil endpoint (Postman/curl), atau harness stub seperti di `DOCS/IMPLEMENTASI-JWT.md`.

## Setup

```bash
npm install
cp .env.example .env   # isi SUPABASE_URL, SUPABASE_KEY, API_KEY, JWT_SECRET
npm run certs          # opsional; tanpa ini server jalan HTTP + peringatan
npm run dev            # atau: npm start
```

- `certs/` gitignored dan tidak ada di checkout. Tanpa certs: `http://localhost:3000`. Dengan certs: `https://localhost:3000`, `curl` perlu `-k`.
- `server.js` hanya listen bila `require.main === module` dan `NODE_ENV !== "production"`.
- `.env` berisi rahasia asli: jangan tampilkan isinya, jangan commit, jangan screenshot.

## Endpoint

- `GET /` — health check, publik.
- `POST /api/login` — bcrypt + JWT 7 hari + rate limit 10 percobaan/15 menit + batas panjang (username ≤32, password ≤128). Bentuk respons `{ success, message, token }` dipakai frontend; jangan diubah.
- `POST /api/soil` — wajib `x-api-key`; 10 field wajib; angka harus `number` (string `"6.2"` ditolak, `0` sah); rentang sensor; teks ≤32/≤300; `timestamp` ≤7 hari lalu dan ≤10 menit ke depan; body ≤8 KB.
- `GET /api/soil?limit=N` — wajib Bearer JWT; `limit` dijepit 1–200 (default 200).
- `x-api-key` tidak membuka GET; JWT tidak membuka POST. Jangan bikin `GET /api/soil/latest` (pernah membuang seminggu kerja).

## Keamanan (jangan dipasang setengah jalan)

- `JWT_SECRET` wajib ada. Kosong → login `500`, middleware `401` (fail closed). Nilai lokal dan Vercel harus sama.
- `app.set("trust proxy", 1)` diperlukan agar rate limit memakai IP klien di Vercel; jangan dihapus.
- Verifikasi JWT membatasi `algorithms: ["HS256"]`; jangan menerima `none` atau algoritma lain.
- Password memakai `bcryptjs` (bukan paket `bcrypt`) dengan cost 10. Akun hanya dibuat lewat `scripts/create-user.js`, minimal 8 karakter.
- Baris `user.password` lama yang masih plaintext menghasilkan `401`, bukan `500`. Setelah deploy, buat ulang akun dengan skrip; akun lama tidak bisa login.
- Pesan error ke klien harus generik; detail Supabase hanya ke log server.
- RLS adalah langkah manual di Supabase (`DOCS/KEAMANAN.md` §4.3), bukan otomatis dari kode. Jangan klaim aktif tanpa mengecek.

## Pemetaan field

- Kolom DB huruf kecil: `timestamp, hum, temp, n, p, k, ph, ec, ai_label, recommendation`. Field API: `temperature, moisture, nitrogen, phosphorus, potassium, classification`. `id` tidak dikirim.
- Pemetaan hanya di `toDb()` dan `toApi()`. Jangan pakai alias PostgREST; ubah bentuk data cukup di dua fungsi itu.

## Frontend

- `public/dashboard/` berisi 3 file, tanpa bundler. Jangan tambah framework atau build step.
- Token di `localStorage` key `soilcloud_token`; respons `401` → hapus token dan tampilkan login.
- Polling 5 detik; indikator online/offline sinkron dengan polling (5 detik). Hanya dimulai saat halaman dimuat dengan token yang sudah ada. Login baru belum memulai interval (bug diketahui; reload untuk mengaktifkan). Jangan menganggapnya perilaku yang diinginkan.
- Navigasi tab memakai scroll manual + `history.replaceState`, tanpa hash. Jangan diubah menjadi anchor `#`.
- Chart.js dari CDN; tanpa internet grafik menampilkan catatan fallback.

## Vercel

- Semua path di-rewrite ke `/api`; file statis hanya dilayani dari `public/**` (Express `static` diabaikan di Vercel).
- `/dashboard` → `/dashboard/` redirect permanen.
- Perubahan Environment Variables baru berlaku setelah **Redeploy**.
- Rate limit memakai store memori; di serverless hitungan bisa ter-reset saat instance baru dibuat (batas praktis, bukan jaminan).

## Supabase & pengujian

- `SUPABASE_KEY` adalah secret `sb_secret_...`, hanya untuk server. Klien yang tampak browser ditolak (`Forbidden use of secret API key in browser`): PowerShell `Invoke-RestMethod` kena, sedangkan `curl.exe`, Node, dan Postman aman.
- Tabel: `kesuburan_tanah` dan `user`.
- Setelah menguji `POST /api/soil`, hapus baris uji agar tabel tetap kosong.
- Uji `429` mengunci login 15 menit; restart server lokal mereset store. Jalankan uji rate limit paling akhir.

## Shell (Windows/PowerShell)

- Kirim JSON lewat file: `curl.exe --data-binary "@body.json"`. `-d '{...}'` inline rusak karena PowerShell mengubah kutip ganda.
- Satu perintah per baris; PowerShell tidak menerima sambungan `\`.
- Jangan `Stop-Process node`; selalu `Stop-Process -Id <PID>` agar tidak membunuh Node lain.

## Dokumen

- `DOCS/RANGKUMAN.md` blueprint; `KEAMANAN.md` desain dan status; `IMPLEMENTASI-KEAMANAN.md` bukti uji API key/validasi/TLS; `IMPLEMENTASI-JWT.md` bukti uji bcrypt/JWT/rate limit; `PRD.md` kebutuhan + known issue; `README.md` desain UI; `TABEL DATABSE.md` skema.
- Dokumen mencampur target dan status, dan nomor baris di dalamnya sudah banyak bergeser. `server.js` adalah sumber kebenaran.
- Jangan menandai fitur "selesai" kalau belum ada di kode atau belum diuji. Yang masih terbuka: RLS di Supabase, rate limit `POST /api/soil`, log percobaan login, cookie `httpOnly`.
