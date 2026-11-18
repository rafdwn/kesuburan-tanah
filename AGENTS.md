# AGENTS.md

API monitoring kesuburan tanah (Soil Cloud) — Express 5 + Supabase, deploy Vercel. Proyek PBL semester 5; dokumen dan UI memakai **Bahasa Indonesia**.

## Posisi & stack

- Repo nyata ada di `kesuburan-tanah/` (git root). Semua perintah dijalankan dari folder itu; folder induk hanya pembungkus.
- CommonJS, tanpa build step. Backend satu file `server.js`; Vercel masuk lewat `api/index.js` → `server.js`. Frontend vanilla di `public/dashboard/`, Chart.js dari CDN.
- Tidak ada framework test, lint, atau typecheck. Verifikasi = jalankan server lalu panggil endpoint (Postman/curl), harness stub seperti di `DOCS/IMPLEMENTASI-JWT.md`, atau `node scripts/test-role-lahan.js` untuk alur role/lahan (database tiruan, tanpa tulis ke Supabase).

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
- `POST /api/soil` — wajib `x-api-key`; 10 field wajib; angka harus `number` (string `"6.2"` ditolak, `0` sah); rentang sensor; teks ≤32/≤300; `timestamp` ≤7 hari lalu dan ≤10 menit ke depan; body ≤8 KB. Data masuk ke **lahan aktif**; bila belum ada lahan aktif dibalas `400 "Belum ada lahan aktif"`. Payload ESP32 tidak berisi `land_id`.
- `GET /api/soil` — wajib Bearer JWT. Petani: otomatis lahan aktif, `limit` dipaksa 1, respons berisi klasifikasi, rekomendasi, dan nilai sensor terbaru (NPK, pH, EC, kelembapan, suhu) tanpa `timestamp`. Penyuluh: wajib `?land_id=N`, `limit` dijepit 1–200 (default 200), respons lengkap.
- `GET /api/lahan` — wajib Bearer JWT; mengembalikan `id, nama, is_active` untuk kedua role.
- `PUT /api/lahan/:id/aktif` — hanya role `petani` (penyuluh `403`); memanggil RPC `set_lahan_aktif` agar hanya satu lahan aktif.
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

- Kolom DB huruf kecil: `timestamp, hum, temp, n, p, k, ph, ec, ai_label, recommendation, land_id`. Field API: `temperature, moisture, nitrogen, phosphorus, potassium, classification`. `id` dan `land_id` tidak dikirim.
- Pemetaan hanya di `toDb()`, `toApi()`, dan `toPetaniApi()`. Jangan pakai alias PostgREST; ubah bentuk data cukup di fungsi-fungsi itu.

## Frontend

- `public/dashboard/` berisi 3 file, tanpa bundler. Jangan tambah framework atau build step.
- Token di `localStorage` key `soilcloud_token`; respons `401` → hapus token dan tampilkan login. Role dibaca dari payload JWT untuk menyusun tampilan; pembatasan data tetap di server.
- Petani: pemilih lahan menentukan **tujuan penyimpanan** alat (`PUT /api/lahan/:id/aktif`), melihat panel Parameter Terbaru (NPK, pH, EC, kelembapan, suhu), kartu Tingkat Kesuburan, lalu panel Rekomendasi — ditumpuk satu kolom, tanpa timestamp/grafik/riwayat. Penyuluh: pemilih lahan hanya mengubah data yang ditampilkan (`?land_id=`), data lengkap, dan tidak boleh mengubah lahan aktif.
- Polling 5 detik; indikator online/offline sinkron dengan polling (5 detik). `initSession()` dipanggil setelah login dan saat halaman dimuat dengan token yang sudah ada, lalu memulai polling.
- Navigasi tab memakai scroll manual + `history.replaceState`, tanpa hash. Jangan diubah menjadi anchor `#`. Untuk petani, tab Monitoring dan Riwayat disembunyikan.
- Chart.js dari CDN; tanpa internet grafik menampilkan catatan fallback. `aria-labelledby` section split mengikuti role (`chartTitle` untuk penyuluh, `recTitle` untuk petani).

## Vercel

- Semua path di-rewrite ke `/api`; file statis hanya dilayani dari `public/**` (Express `static` diabaikan di Vercel).
- `/dashboard` → `/dashboard/` redirect permanen.
- Perubahan Environment Variables baru berlaku setelah **Redeploy**.
- Rate limit memakai store memori; di serverless hitungan bisa ter-reset saat instance baru dibuat (batas praktis, bukan jaminan).

## Supabase & pengujian

- `SUPABASE_KEY` adalah secret `sb_secret_...`, hanya untuk server. Klien yang tampak browser ditolak (`Forbidden use of secret API key in browser`): PowerShell `Invoke-RestMethod` kena, sedangkan `curl.exe`, Node, dan Postman aman.
- Tabel: `user` (punya kolom `role`), `lahan` (id, nama, is_active), `kesuburan_tanah` (punya `land_id` NOT NULL, FK ke `lahan.id`).
- Migrasi role/lahan: jalankan `scripts/migrasi-lahan.sql` di Supabase SQL Editor. File ini membuat fungsi RPC `set_lahan_aktif` (matikan semua lahan lalu aktifkan target dalam satu transaksi + lock). Tanpa RPC ini, `PUT /api/lahan/:id/aktif` gagal `500`.
- Akun dibuat dengan role: `node scripts/create-user.js <username> <password> [petani|penyuluh]`. Tanpa argumen role, default `petani`; role hanya ditulis ulang bila argumen dikirim.
- Setelah menguji `POST /api/soil`, hapus baris uji agar tabel tetap kosong.
- Uji `429` mengunci login 15 menit; restart server lokal mereset store. Jalankan uji rate limit paling akhir.

## Shell (Windows/PowerShell)

- Kirim JSON lewat file: `curl.exe --data-binary "@body.json"`. `-d '{...}'` inline rusak karena PowerShell mengubah kutip ganda.
- Satu perintah per baris; PowerShell tidak menerima sambungan `\`.
- Jangan `Stop-Process node`; selalu `Stop-Process -Id <PID>` agar tidak membunuh Node lain.

## Dokumen

- `DOCS/RANGKUMAN.md` blueprint; `KEAMANAN.md` desain dan status; `IMPLEMENTASI-KEAMANAN.md` bukti uji API key/validasi/TLS; `IMPLEMENTASI-JWT.md` bukti uji bcrypt/JWT/rate limit; `PRD.md` kebutuhan + known issue; `README.md` desain UI; `TABEL DATABSE.md` skema.
- Dokumen mencampur target dan status, dan nomor baris di dalamnya sudah banyak bergeser. `server.js` adalah sumber kebenaran.
- Perubahan role/lahan belum ditulis ulang di seluruh dokumen; `AGENTS.md`, `DOCS/TABEL DATABSE.md`, dan `scripts/migrasi-lahan.sql` adalah acuan terbaru untuk fitur ini.
- Jangan menandai fitur "selesai" kalau belum ada di kode atau belum diuji. Yang masih terbuka: RLS di Supabase, log percobaan login, cookie `httpOnly`.
