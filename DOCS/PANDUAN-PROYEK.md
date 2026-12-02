# Panduan Proyek: Dashboard Monitoring Kesuburan Tanah (Soil Cloud)

Dokumen ini menjelaskan proyek secara menyeluruh: konteks, arsitektur, kode, aturan, dan kondisi terkini. Tujuannya agar AI agent (atau anggota tim baru) bisa langsung memahami pekerjaan tanpa harus membaca seluruh source terlebih dahulu.

Dokumen ini adalah penjelasan arsitektur dan konteks. Aturan kerja operasional ada di `AGENTS.md` di root repo. Bila ada pertentangan, `AGENTS.md` dan `server.js` yang berlaku.

---

## 1. Ringkasan Proyek

Proyek PBL (Project Based Learning) semester 5: sistem monitoring kesuburan tanah berbasis IoT.

Alur besarnya:

1. **Perangkat ESP32** membaca sensor tanah lewat Modbus RS485 (kelembapan, suhu, N, P, K, pH, EC), menjalankan model **Random Forest** di perangkat untuk mengklasifikasikan tingkat kesuburan, lalu mengirim hasilnya sebagai JSON ke backend lewat HTTPS.
2. **Backend Express** menerima data, memvalidasi, dan menyimpannya ke **Supabase** (PostgreSQL).
3. **Dashboard web** menampilkan data tersebut ke dua jenis pengguna: **petani** (pemilik lahan) dan **penyuluh** (pendamping lapangan).

Pekerjaan utama di repo ini adalah **backend + dashboard web**. Kode firmware ESP32 berada di luar repo ini.

### Tujuan fungsional

- Petani melihat kondisi lahan yang sedang dipantau: nilai sensor terbaru, tingkat kesuburan, dan rekomendasi tindakan.
- Petani bisa memilih lahan mana yang menjadi tujuan penyimpanan data alat (lahan aktif).
- Penyuluh melihat data lengkap semua lahan: nilai sensor, grafik tren, dan riwayat pengukuran, dengan penanda apakah data masuk langsung (ONLINE) atau hasil sinkronisasi dari penyimpanan offline perangkat (SYNC).
- Data dari alat tetap aman: hanya bisa masuk dengan API key, duplikat kiriman ulang tidak menggandakan baris, dan data lama tetap diterima.

---

## 2. Pengguna dan Hak Akses

| Aspek | Petani | Penyuluh |
|---|---|---|
| Login | username + password | username + password |
| Melihat daftar lahan | ya | ya |
| Mengubah lahan aktif | **ya** (`PUT /api/lahan/:id/aktif`) | tidak (403) |
| Data sensor yang diterima | hanya lahan aktif, `limit` dipaksa 1, tanpa `timestamp` dan `data_source` | lahan pilihan sendiri (`?land_id=`), `limit` 1–200, data lengkap |
| Bagian dashboard | Ringkasan (parameter terbaru + klasifikasi) dan Rekomendasi | Ringkasan, Monitoring (grafik N/P/K), Rekomendasi, Riwayat (tabel) |
| Memilih lahan di dropdown | menentukan **tujuan penyimpanan** alat | hanya menentukan **data yang ditampilkan** |

Role dibaca dari payload JWT untuk menyusun tampilan, tetapi pembatasan data tetap dilakukan di server (frontend hanya kosmetik).

---

## 3. Arsitektur Sistem

```text
+-----------+   HTTPS POST /api/soil     +---------------------+   Supabase JS    +------------+
|  ESP32    | -------------------------> |  Express (server.js)| ---------------> |  Supabase  |
|  sensor   |   header x-api-key         |  Vercel serverless  |   service key    | PostgreSQL |
|  + RFID   |                            |  region: sin1       |                  |            |
+-----------+                            +---------------------+                  +------------+
                                                ^                                        |
                                                | HTTPS GET /api/soil (Bearer JWT)       |
                                                |                                        |
                                          +---------------------+                        |
                                          | Dashboard (vanilla JS) | <---- data JSON ----+
                                          | public/dashboard/     |
                                          +---------------------+
```

Poin penting:

- ESP32 **hanya** berbicara dengan backend (Vercel). Perangkat tidak pernah mengakses Supabase langsung.
- Backend memakai **service key** Supabase (`sb_secret_...`) yang tidak boleh bocor ke browser.
- Dashboard memakai **JWT** hasil login, bukan API key perangkat. Dua kredensial ini tidak bisa saling menggantikan.
- Dashboard adalah halaman statis tanpa build step: HTML + CSS + JS biasa, Chart.js dari CDN.

---

## 4. Stack dan Versi

| Komponen | Versi / Keterangan |
|---|---|
| Node.js (runtime produksi) | 24.x (runtime Vercel) |
| Express | 5.3.0 |
| @supabase/supabase-js | 2.118.0 |
| jsonwebtoken | 9.0.3 |
| bcryptjs | 2.4.3 (bukan paket native `bcrypt`) |
| express-rate-limit | 7.5.1 |
| dotenv | 16.4.5 |
| Chart.js | 4.4.1 (CDN jsdelivr) |
| Hosting | Vercel, region **sin1** (Singapore) |
| Database | Supabase (PostgreSQL) |

Tidak ada framework test, lint, typecheck, atau bundler. CommonJS murni.

---

## 5. Struktur Repository

```text
kesuburan-tanah-rev4/
├── server.js                     # Seluruh backend Express (sumber kebenaran)
├── api/index.js                  # Entry point Vercel: module.exports = require("../server.js")
├── vercel.json                   # Rewrite semua path ke /api + redirect /dashboard -> /dashboard/
├── package.json                  # Script: start, dev (nodemon), certs
├── .env.example                  # Contoh variabel lingkungan
├── AGENTS.md                     # Aturan kerja untuk AI agent (WAJIB dibaca)
├── public/dashboard/
│   ├── index.html                # Markup dashboard + overlay login
│   ├── app.js                    # Seluruh logika frontend (IIFE, vanilla JS)
│   └── style.css                 # Desain (CSS variables, responsif, dark-free)
├── scripts/
│   ├── create-user.js            # Buat akun: node scripts/create-user.js <username> <password> [petani|penyuluh]
│   ├── generate-certs.js         # Sertifikat TLS lokal (selfsigned)
│   ├── migrasi-lahan.sql         # Migrasi tabel lahan + RPC set_lahan_aktif
│   ├── migrasi-data-source.sql   # Catatan migrasi kolom data_source
│   └── test-role-lahan.js        # Harness uji 28 cek HTTP (database tiruan, tanpa tulis Supabase)
├── postman-import/
│   └── kesuburan-tanah.postman_collection.json   # Koleksi Postman (request 3j/3k/3l dst.)
└── DOCS/
    ├── RANGKUMAN.md              # Blueprint proyek
    ├── PRD.md                    # Kebutuhan produk + known issue
    ├── KEAMANAN.md               # Desain dan status keamanan
    ├── IMPLEMENTASI-KEAMANAN.md  # Bukti uji API key/validasi/TLS
    ├── IMPLEMENTASI-JWT.md       # Bukti uji bcrypt/JWT/rate limit
    ├── README.md                 # Desain UI
    ├── TABEL DATABSE.md          # Skema database
    └── PANDUAN-PROYEK.md         # Dokumen ini
```

Catatan: `certs/` ada di `.gitignore` dan tidak ada di checkout. Tanpa certs, server lokal berjalan lewat HTTP.

---

## 6. Alur Data End-to-End

### 6.1 Dari alat ke database

1. ESP32 membaca sensor (Modbus), mengkalibrasi nilai, menjalankan Random Forest, lalu menyusun JSON.
2. Bila WiFi tersedia, payload dikirim langsung ke `POST /api/soil` dengan header `x-api-key`. Bila gagal atau offline, payload disimpan di SPIFFS (antrean lokal).
3. Saat koneksi pulih, antrean dikirim ulang satu per satu dengan `data_source: "sync"`.
4. Backend memvalidasi body, mencari lahan aktif, memeriksa duplikat, lalu insert ke tabel `kesuburan_tanah`.
5. Kolom `land_id` diisi server dari lahan aktif, bukan dari payload. Payload perangkat tidak berisi `land_id`.

### 6.2 Dari database ke dashboard

1. Pengguna login (`POST /api/login`), token JWT disimpan di `localStorage` dengan key `soilcloud_token`.
2. Dashboard memanggil `GET /api/lahan` untuk mengisi dropdown lahan.
3. Dashboard memanggil `GET /api/soil` setiap **2 detik** (polling) dan merender ulang kartu, grafik, dan tabel.
4. Respons 401 di mana pun akan menghapus token dan menampilkan layar login.

---

## 7. Endpoint API (Lengkap)

Ada 6 endpoint di `server.js`.

### 7.1 `GET /` , health check

- Publik, tanpa auth.
- Respons: `{ "status": "ok", "message": "API Kesuburan Tanah berjalan" }`.

### 7.2 `POST /api/login`

- Rate limit: **10 percobaan / 15 menit** per IP.
- Body: `{ "username": "...", "password": "..." }`.
- Batas panjang: username ≤ 32, password ≤ 128.
- Password diverifikasi dengan `bcrypt.compare`.
- Akun lama yang masih menyimpan password plaintext akan gagal dengan `401` (bukan `500`).
- Sukses: `{ "success": true, "message": "Login berhasil", "token": "<JWT>" }`.
- JWT berlaku **7 hari**, ditandatangani HS256.
- Bentuk respons ini dipakai frontend; jangan diubah.

### 7.3 `GET /api/lahan`

- Auth: Bearer JWT.
- Respons: daftar lahan `{ id, nama, is_active }` urut `id` menaik.

### 7.4 `PUT /api/lahan/:id/aktif`

- Auth: Bearer JWT, **khusus role petani** (penyuluh mendapat `403`).
- `id` harus bilangan bulat ≥ 1 (jika tidak: `400`).
- Lahan tidak ada: `404`.
- Mengubah lahan aktif lewat RPC `set_lahan_aktif` (satu transaksi: matikan semua, aktifkan target), sehingga hanya ada satu lahan aktif.
- Respons: `{ success: true, message: "Lahan aktif diperbarui", data: { id, nama } }`.

### 7.5 `POST /api/soil` (dari perangkat)

- Auth: header `x-api-key` (dibandingkan timing-safe).
- Rate limit: **20 request / menit** per IP. ESP32 mengirim tiap 15–60 detik, jadi 20 memberi margin untuk antrean SPIFFS yang dikirim ulang.
- Body maksimum 8 KB.
- Field wajib (10): `timestamp, temperature, moisture, nitrogen, phosphorus, potassium, ph, ec, classification, recommendation`.
- Field opsional: `data_source` (`online` atau `sync`). Tidak dikirim berarti `online` (kompatibilitas alat lama).

Validasi yang dijalankan (`validateSensorBody`):

| Aturan | Isi | Contoh pesan error |
|---|---|---|
| V2 | Semua field wajib ada; nilai `0` sah (jangan cek falsy) | `Invalid or incomplete data` |
| V3 | Field numerik harus bertipe `number` dan finite; string angka ditolak | `ph must be a valid number` |
| V4a | Rentang: pH 0–14; suhu -10–60; kelembapan 0–100; N/P/K/EC 0–1000 | `ec must be between 0 and 1000` |
| V4b | `classification` ≤ 32 karakter, `recommendation` ≤ 300 karakter, keduanya string | `recommendation must be at most 300 characters` |
| V4c | `timestamp` harus tanggal yang bisa di-parse | `timestamp bukan tanggal yang sah` |
| V4d | `data_source` hanya `online`/`sync` | `data_source harus online atau sync` |
| Rentang waktu | Maksimal 7 hari ke belakang, maksimal 10 menit ke depan | `timestamp di luar rentang wajar` |

Perilaku simpan:

- Lahan aktif dicari dulu; bila belum ada lahan aktif: `400 "Belum ada lahan aktif"`.
- **Anti-duplikat**: cek `land_id` + `data_source` + `timestamp` yang sama persis sampai milidetik. Bila sudah ada: `200 { success: true, message: "Data sudah tersimpan" }` tanpa insert. Kode 200 (bukan 201) dipakai perangkat sebagai tanda sudah tersimpan.
- Sukses insert: `201 { success: true, message: "Data saved successfully", data: [ ... ] }`.

### 7.6 `GET /api/soil` (dashboard)

- Auth: Bearer JWT.

**Petani:**

- Otomatis memakai lahan aktif. Bila belum ada: `400 "Belum ada lahan aktif"`.
- `limit` dipaksa 1.
- Respons per baris: `classification, recommendation, nitrogen, phosphorus, potassium, ph, ec, moisture, temperature`. **Tanpa** `timestamp` dan **tanpa** `data_source`.

**Penyuluh:**

- Wajib `?land_id=N` (bila tidak valid: `400 "land_id wajib diisi"`; bila lahan tidak ada: `404`).
- `limit` dijepit 1–200, default 200.
- Respons lengkap: `timestamp, ph, temperature, moisture, nitrogen, phosphorus, potassium, ec, classification, recommendation, data_source`.

Urutan data: `timestamp` menurun, lalu `id` menurun.

### 7.7 Penanganan error global

- Body bukan JSON: `400 "Body bukan JSON yang sah"`.
- Body terlalu besar: `413 "Body terlalu besar"`.
- Error lain: status sesuai error atau `500`; pesan ke klien generik (`Internal server error`), detail hanya ke log server.

---

## 8. Skema Database (Supabase)

### 8.1 Tabel `user`

| Kolom | Keterangan |
|---|---|
| `id` | primary key |
| `username` | unik |
| `password` | hash bcrypt |
| `role` | `petani` atau `penyuluh` |

Akun dibuat lewat `scripts/create-user.js` (minimal 8 karakter). Tidak ada registrasi publik.

### 8.2 Tabel `lahan`

| Kolom | Keterangan |
|---|---|
| `id` | primary key |
| `nama` | nama lahan |
| `is_active` | boolean; hanya satu yang `true` |

Fungsi RPC `set_lahan_aktif(target_id)` dibuat oleh `scripts/migrasi-lahan.sql`. Tanpa fungsi ini, `PUT /api/lahan/:id/aktif` akan gagal `500`.

### 8.3 Tabel `kesuburan_tanah`

| Kolom | Keterangan |
|---|---|
| `id` | primary key |
| `timestamp` | waktu pengukuran dari alat |
| `hum` | kelembapan (%) |
| `temp` | suhu (°C) |
| `n`, `p`, `k` | nitrogen, phosphorus, potassium (mg/kg) |
| `ph` | pH tanah |
| `ec` | EC tanah (µS/cm) |
| `ai_label` | hasil klasifikasi Random Forest |
| `recommendation` | teks rekomendasi |
| `data_source` | `online` atau `sync`, NOT NULL, default `online`, dengan CHECK constraint |
| `land_id` | NOT NULL, FK ke `lahan.id` |
| `created_at` | waktu insert (audit, tidak dipakai API/dashboard) |

Pemetaan nama: kolom DB memakai huruf kecil dan singkat (`temp`, `hum`, `n`, `p`, `k`, `ai_label`), sedangkan API memakai nama panjang (`temperature`, `moisture`, `nitrogen`, `phosphorus`, `potassium`, `classification`). Pemetaan hanya ada di `toDb()`, `toApi()`, dan `toPetaniApi()` di `server.js`. Jangan memakai alias PostgREST.

Kunci logis anti-duplikat: (`land_id`, `data_source`, `timestamp` sampai milidetik). Diimplementasikan di kode, bukan sebagai UNIQUE constraint.

---

## 9. Keamanan

| Aspek | Implementasi |
|---|---|
| Password | bcryptjs, cost 10 |
| JWT | HS256, 7 hari, `algorithms: ["HS256"]` dikunci saat verify (tidak menerima `none`) |
| API key perangkat | header `x-api-key`, dibandingkan dengan `crypto.timingSafeEqual`; fail closed bila env kosong |
| Rate limit login | 10 / 15 menit |
| Rate limit kirim data | 20 / menit |
| Batas body | 8 KB |
| Validasi input | tipe, rentang, panjang teks, rentang waktu |
| Pesan error | generik ke klien; detail Supabase hanya di log server |
| `trust proxy` | `app.set("trust proxy", 1)` wajib agar rate limit memakai IP klien di Vercel |
| TLS lokal | `npm run certs` membuat sertifikat; server memakai HTTPS bila certs ada |
| RLS Supabase | **belum aktif** (langkah manual, lihat `DOCS/KEAMANAN.md` §4.3) |

Env yang dibutuhkan: `SUPABASE_URL`, `SUPABASE_KEY` (service secret `sb_secret_...`, hanya server), `API_KEY`, `JWT_SECRET`. `JWT_SECRET` wajib; kosong berarti login `500` dan middleware `401` (fail closed). Nilai lokal dan Vercel harus sama.

---

## 10. Dashboard Frontend (Pekerjaan Utama)

### 10.1 Prinsip

- 3 file saja: `index.html`, `app.js`, `style.css`. Tanpa bundler, tanpa framework.
- Satu IIFE di `app.js` berisi seluruh logika.
- Bahasa UI: Indonesia.
- Font: Plus Jakarta Sans (Google Fonts). Chart.js 4.4.1 dari jsDelivr.

### 10.2 Struktur `index.html`

1. **Overlay login** (`#loginOverlay`): form username/password, pesan error.
2. **Topbar**: brand, tombol Keluar, pemilih lahan (`#landSelect`) dengan label yang berubah per role, dan indikator "Diperbarui".
3. **Banner lahan** (`#landBanner`): keterangan lahan aktif / tujuan penyimpanan.
4. **Indikator loading ganti lahan** (`#landLoading`): spinner + teks "Memuat data lahan...".
5. **Tab navigasi**: Ringkasan, Monitoring, Rekomendasi, Riwayat (dua terakhir per role disembunyikan).
6. **Section `#ringkasan`**: panel "Parameter Terbaru" (khusus petani) + grid kartu sensor.
7. **Section `#monitoring`**: panel grafik N/P/K (penyuluh) + panel Rekomendasi.
8. **Section `#riwayat`**: select jumlah baris (10/20/50/100/200) dan tabel riwayat.
9. **Footer**: keterangan sumber data dan interval pembaruan.

### 10.3 Perilaku per role

`applyRoleLayout()` menyusun tampilan berdasarkan role di JWT dan menulis `document.body.dataset.role`.

**Petani** melihat:

- Panel "Parameter Terbaru": N, P, K, pH, EC, kelembapan, suhu (tanpa timestamp).
- Panel Rekomendasi berisi kotak Tingkat Kesuburan + teks rekomendasi.
- Pemilih lahan = penentu tujuan penyimpanan (`PUT /api/lahan/:id/aktif`).
- Tidak melihat grafik, tabel riwayat, maupun sumber data.
- Grid kartu sensor (`#sensorCards`) disembunyikan sepenuhnya untuk petani (CSS), karena semua informasinya sudah ada di panel Parameter Terbaru + Rekomendasi.

**Penyuluh** melihat:

- Kartu sensor (termasuk kartu Tingkat Kesuburan), grafik tren N/P/K, panel rekomendasi, dan tabel riwayat lengkap dengan kolom Sumber Data.
- Pemilih lahan hanya mengganti data yang ditampilkan (`?land_id=`), tidak mengubah lahan aktif.

### 10.4 Format angka (disamakan dengan LCD alat)

Dua formatter di `app.js`:

- `truncValue`: `Math.trunc` (dipotong, bukan dibulatkan) untuk N, P, K, EC.
- `oneDecimalValue`: 1 desimal untuk pH, kelembapan, suhu.

Ini sengaja meniru `kode.txt` ESP32: LCD memakai `(int)n` untuk N/P/K/EC dan `%.1f` untuk pH/suhu/kelembapan. Nilai mentah di database tetap penuh; pembulatan hanya untuk tampilan.

### 10.5 Polling dan siklus muat data

- `REFRESH_MS = 2000` (2 detik).
- `startPolling()` memanggil `loadData()` setiap 2 detik; `stopPolling()` dipanggil saat logout atau sesi berakhir.
- `loadData()` mengembalikan promise dan menyimpan promise berjalan di `pendingLoad`. Bila ada request yang sedang jalan (`isFetching`), pemanggil berikutnya menunggu promise itu selesai lalu memuat ulang. Ini mencegah data lahan lama menimpa data lahan baru.
- `landLoadSeq` (nomor urut) memastikan penutup indikator dari perubahan lahan lama tidak mematikan indikator milik perubahan yang lebih baru.
- Spinner `#landLoading` ditutup tepat setelah data baru dirender, bukan saat fetch selesai seadanya, sehingga indikator sinkron dengan isi tabel.

### 10.6 Ganti lahan

- Penyuluh: simpan pilihan ke `localStorage` (`soilcloud_land`), `resetView()`, muat data baru.
- Petani: `PUT /api/lahan/:id/aktif` dulu, lalu perbarui state dan muat data lahan baru. Selama proses, dropdown dinonaktifkan dan spinner tampil. Bila gagal, dropdown dikembalikan ke lahan aktif sebelumnya dan alert error ditampilkan.

### 10.7 Riwayat pengukuran

Kolom tabel: Sumber Data, Waktu, N, P, K, pH, Kelembapan, Suhu, EC, Kesuburan.

- Sumber Data ditampilkan sebagai badge: ONLINE (hijau) atau SYNC (biru). Field kosong dianggap `online` (data lama).
- Suhu dan EC menampilkan satuan (`°C`, `µS/cm`).
- Kolom Kesuburan diberi atribut level (`high`/`mid`/`low`) untuk pewarnaan.

### 10.8 Grafik

- Chart.js line chart, maksimal 40 titik terakhir, tiga seri: Nitrogen, Phosphorus, Potassium.
- Bila CDN gagal dimuat, muncul catatan fallback (bukan grafik kosong).
- Data diurutkan naik berdasarkan waktu sebelum diplot.

### 10.9 Aksesibilitas dan UX

- Tab memakai scroll manual + `history.replaceState` (tanpa hash `#`); jangan diubah menjadi anchor biasa.
- `aria-labelledby` pada section split mengikuti role: `chartTitle` untuk penyuluh, `recTitle` untuk petani.
- `#landLoading` memakai `role="status"` dan `aria-live="polite"`.
- Spinner dimatikan otomatis saat `prefers-reduced-motion`.
- Indikator "flash" pada kartu saat nilai berubah.
- Responsif: layout kartu dan panel menumpuk di layar sempit.

### 10.10 State penting di `app.js`

| Variabel | Fungsi |
|---|---|
| `state.role` | role dari JWT |
| `state.lands`, `state.activeLand`, `state.landId` | data lahan dan pilihan aktif |
| `isFetching`, `pendingLoad` | kontrol request berjalan |
| `landLoadSeq` | urutan perubahan lahan |
| `hasRendered` | apakah data pertama sudah tampil |
| `prevValues` | nilai sebelumnya untuk animasi flash |
| `chart`, `pollTimer` | instance Chart.js dan timer polling |
| `spyIds`, `preferredTab`, `lastZone` | logika tab aktif saat scroll |

---

## 11. Konfigurasi dan Deployment

### 11.1 Variabel lingkungan

```dotenv
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_KEY=sb_secret_...
API_KEY=<kunci perangkat>
JWT_SECRET=<rahasia acak>
PORT=3000        # opsional, lokal
```

`.env` berisi rahasia asli: jangan ditampilkan, jangan di-commit, jangan di-screenshot. `.env.example` hanya berisi placeholder.

### 11.2 Menjalankan lokal

```bash
npm install
cp .env.example .env    # isi nilainya
npm run certs           # opsional; tanpa ini server jalan HTTP
npm run dev             # nodemon, atau npm start
```

- Tanpa certs: `http://localhost:3000`.
- Dengan certs: `https://localhost:3000`; `curl` perlu `-k`.
- `server.js` hanya `listen` bila `require.main === module` dan `NODE_ENV !== "production"`.

### 11.3 Vercel

- `vercel.json`: semua path di-rewrite ke `/api`, dan `/dashboard` redirect permanen ke `/dashboard/`.
- File statis hanya disajikan dari `public/**`. `express.static` diabaikan di Vercel.
- Region fungsi: **sin1** (Singapore). Diubah lewat Settings → Functions → Function Region, lalu Redeploy.
- Perubahan Environment Variables baru berlaku setelah **Redeploy**.
- Rate limit memakai store memori. Di serverless hitungan bisa ter-reset saat instance baru dibuat; ini batas praktis, bukan jaminan.
- Runtime Node.js 24.x.

### 11.4 Supabase

- `SUPABASE_KEY` adalah secret service (`sb_secret_...`), hanya untuk server. Klien yang terdeteksi browser akan ditolak (`Forbidden use of secret API key in browser`): PowerShell `Invoke-RestMethod` kena, sedangkan `curl.exe`, Node, dan Postman aman.
- Dua migrasi wajib dijalankan manual di SQL Editor: `scripts/migrasi-lahan.sql` (tabel lahan + RPC `set_lahan_aktif`) dan penambahan kolom `data_source` (catatan di `scripts/migrasi-data-source.sql`; kolom dan CHECK constraint dibuat lewat GUI Table Editor).
- Setelah menguji `POST /api/soil` di production, hapus baris uji agar tabel tetap bersih.

---

## 12. Pengujian

### 12.1 Harness HTTP

```bash
node scripts/test-role-lahan.js
```

Menjalankan **28 cek HTTP** memakai database tiruan (mengganti `@supabase/supabase-js` lewat `Module._load`), tanpa menulis ke Supabase. Mencakup: JWT per role, bentuk respons petani vs penyuluh, lahan aktif, anti-duplikat, `data_source`, `PUT` lahan aktif, dan penolakan penyuluh.

### 12.2 Postman

`postman-import/kesuburan-tanah.postman_collection.json` berisi request untuk semua endpoint, termasuk:
- `3j`: kirim data `sync` (201)
- `3k`: kirim ulang payload yang sama (200, "Data sudah tersimpan")
- `3l`: `data_source` salah (400)

### 12.3 Uji UI

Untuk menguji dashboard tanpa menyentuh Supabase, dipakai server stub sementara yang mengganti `@supabase/supabase-js` dan `dotenv`, plus Playwright untuk memeriksa DOM. Stub dibuat di folder temp dan **selalu dihapus** setelah uji; tidak boleh tertinggal di repo.

### 12.4 Catatan pengujian

- Uji rate limit `429` mengunci login 15 menit; restart server lokal mereset store. Jalankan paling akhir.
- Di PowerShell: kirim JSON lewat file (`curl.exe --data-binary "@body.json"`), satu perintah per baris, dan jangan `Stop-Process node` (pakai `-Id`).

---

## 13. Konvensi Penting untuk Perubahan Kode

1. `server.js` adalah sumber kebenaran. Dokumen di `DOCS/` mencampur target dan status, dan nomor barisnya sudah banyak bergeser.
2. Jangan mengubah bentuk respons login `{ success, message, token }`.
3. Jangan membuat `GET /api/soil/latest` (pernah membuang seminggu kerja).
4. Pemetaan nama field hanya di `toDb()`, `toApi()`, `toPetaniApi()`.
5. Payload perangkat tidak berisi `land_id`; server mengisinya dari lahan aktif.
6. `x-api-key` tidak membuka GET; JWT tidak membuka POST.
7. Jangan menambah framework atau build step ke frontend.
8. Jangan menghapus `app.set("trust proxy", 1)`.
9. Jangan menandai fitur "selesai" bila belum ada di kode atau belum diuji.
10. Dokumen dan UI berbahasa Indonesia; commit message singkat dalam bahasa Indonesia.

---

## 14. Status Terkini dan Pekerjaan Terbuka

### Sudah berjalan

- Login bcrypt + JWT 7 hari + rate limit.
- CRUD data sensor via `POST /api/soil` dengan validasi lengkap dan anti-duplikat milidetik.
- Pemisahan role petani/penyuluh di server dan tampilan.
- Pemilihan lahan aktif dengan RPC transaksional.
- Dashboard: kartu sensor, panel parameter terbaru petani, grafik N/P/K, tabel riwayat dengan badge sumber data, polling 2 detik, loading ganti lahan yang sinkron dengan data baru.
- Pembulatan tampilan disamakan dengan LCD alat.
- Region Vercel dipindah ke sin1.
- Riwayat commit terakhir di `main` mencakup: `revisi page`, `rev loading`, `ubah rate limit jadi 20`, `tes ubah interval`, `perbaikan suhu dan ec`, `perbaikan tampilan`, `r1 qos` (di-revert oleh `Revert "r1 qos"`), `refactor`, `perbaikan pembulatan`, `r2 pembulatan`.

### Belum selesai / terbuka

- **RLS Supabase belum aktif** (langkah manual, `DOCS/KEAMANAN.md` §4.3). Jangan klaim aktif tanpa mengecek.
- Log percobaan login belum tersimpan ke database.
- Cookie `httpOnly` belum dipakai; token masih di `localStorage`.
- Rate limit store memori: hitungan bisa ter-reset di serverless.
- Anti-duplikat hanya menangkap `timestamp` identik sampai milidetik; bila firmware membentuk ulang timestamp saat retry, duplikat bisa lolos (diketahui dan diterima).
- QoS (`X-QoS-Sent-At` / `X-QoS-Delay-Ms`) sudah di-revert dari backend. Pengukuran QoS dilakukan dari sisi ESP32 (Serial Monitor) dan log Vercel.

---

## 15. Glosarium

| Istilah | Arti |
|---|---|
| **Lahan aktif** | Satu lahan di tabel `lahan` dengan `is_active = true`; tujuan penyimpanan data dari alat |
| **ONLINE** | Data yang dikirim langsung saat perangkat terhubung |
| **SYNC** | Data lama dari antrean SPIFFS yang dikirim ulang saat koneksi pulih |
| **SPIFFS** | Penyimpanan flash di ESP32 untuk antrean offline |
| **RPC `set_lahan_aktif`** | Fungsi PostgreSQL yang mematikan semua lahan lalu mengaktifkan satu, dalam satu transaksi |
| **Penyuluh** | Role pendamping; melihat semua lahan, tidak boleh mengubah lahan aktif |
| **Petani** | Role pemilik lahan; mengikuti lahan aktif |
| **Harness** | Skrip uji yang mengganti dependency (Supabase) dengan tiruan |
| **sin1** | Kode region Vercel untuk Singapore |
