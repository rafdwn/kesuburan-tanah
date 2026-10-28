# Implementasi Keamanan — bcrypt, JWT, dan Rate Limit Login

| Item | Keterangan |
|---|---|
| Proyek | Soil Cloud API / Monitoring Kesuburan Tanah |
| Bagian | Autentikasi pengguna dashboard (melengkapi `IMPLEMENTASI-KEAMANAN.md`) |
| File utama | `server.js`, `scripts/create-user.js`, `.env.example`, `package.json` |
| Dokumen acuan | `DOCS/KEAMANAN.md` bagian 3.2–3.5, 4.1, 5.5; `DOCS/PRD.md` FR-AUTH |
| Status | Terpasang dan diuji: 22/22 skenario stub, plus login sukses + baca data ke Supabase asli |

Dokumen ini mencatat bagian keamanan yang sebelumnya masih "versi polos": password tanpa hash, token placeholder, `GET /api/soil` terbuka, dan login tanpa rate limit.

---

## 1. Ringkasan yang dikerjakan

| No | Komponen | Implementasi | Lokasi |
|---|---|---|---|
| 1 | Hash password | `bcrypt.hash(password, 10)` saat membuat akun | `scripts/create-user.js` |
| 2 | Verifikasi password | `bcrypt.compare`, dibungkus `try/catch` agar baris lama non-hash tidak jadi `500` | `server.js` — `POST /api/login` |
| 3 | Token | `jwt.sign({ sub, username }, JWT_SECRET, { expiresIn: "7d" })` | `server.js` — `POST /api/login` |
| 4 | Verifikasi token | `jwt.verify(token, secret, { algorithms: ["HS256"] })`, gagal → `401` | `server.js` — `authenticateUser` |
| 5 | Proteksi baca | `GET /api/soil` memakai `authenticateUser` | `server.js` |
| 6 | Rate limit login | 10 percobaan / 15 menit per IP → `429` | `server.js` — `loginLimiter` |
| 7 | Batas panjang login | username ≤ 32, password ≤ 128 → `400` | `server.js` — `POST /api/login` |
| 8 | Fail closed | `JWT_SECRET` kosong → login `500`, middleware `401` + log | `server.js` |
| 9 | Proxy Vercel | `app.set("trust proxy", 1)` agar `req.ip` bukan IP proxy | `server.js` |
| 10 | RLS | SQL dijalankan manual di Supabase (belum dijalankan dari repo) | §4 dokumen ini |

Bentuk respons login tetap `{ success, message, token }`, jadi `public/dashboard/app.js` tidak diubah.

---

## 2. Konfigurasi

`.env` lokal dan Environment Variables Vercel harus berisi nilai yang sama:

```env
JWT_SECRET=<string-acak-panjang>
```

Membuat nilai:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Kalau `JWT_SECRET` berbeda antara lokal dan Vercel, semua token ditolak (`401`) dan penyebabnya sulit terlihat. Setelah menambah variabel di Vercel, **Redeploy**.

Dependensi baru: `bcryptjs`, `jsonwebtoken`, `express-rate-limit` (`package.json`).

---

## 3. Urutan deploy dan migrasi akun

1. Deploy kode baru ke Vercel (dengan `JWT_SECRET` sudah diset).
2. Jalankan ulang pembuatan akun supaya password tersimpan sebagai hash:
   ```powershell
   node scripts/create-user.js <username> <password>
   ```
3. Login dari dashboard, pastikan token terisi dan data tampil.

Penting: setelah langkah 1, akun yang masih menyimpan password polos **tidak bisa login** (bcrypt menganggapnya tidak cocok). Lakukan langkah 2 segera setelah deploy dan jangan dijadwalkan dekat demo. Password baru minimal 8 karakter.

Token lama di browser (placeholder base64) otomatis ditolak; dashboard menghapusnya dan kembali ke layar login.

---

## 4. RLS di Supabase (manual)

Jalankan di SQL Editor:

```sql
alter table public.kesuburan_tanah enable row level security;
alter table public."user" enable row level security;

-- opsional, lapis kedua:
revoke all on public."user" from anon, authenticated;
revoke all on public.kesuburan_tanah from anon, authenticated;
```

Tanpa policy. Server tetap bisa membaca/menulis karena memakai secret key yang melewati RLS. Jangan menambahkan policy `using (true)` — itu membuka tabel untuk kunci publik. Status RLS tidak bisa diverifikasi dari repositori; cek badge RLS di Supabase.

---

## 5. Hasil pengujian

Diuji dengan harness yang mengganti `@supabase/supabase-js` dengan stub, sehingga pipeline Express asli (body limit, error handler, middleware, bcrypt, JWT, rate limit) tetap berjalan. **22/22 skenario lulus.**

| No | Pengujian | Hasil |
|---|---|---|
| 1 | Login password salah → `401`, pesan umum | Lulus |
| 2 | Username tidak ada → `401`, pesan identik | Lulus |
| 3 | Akun lama berisi plaintext → `401`, bukan `500` | Lulus |
| 4 | Login benar → `200` + JWT 3 segmen | Lulus |
| 5 | Payload JWT hanya `sub` + `username` | Lulus |
| 6 | Masa berlaku JWT 7 hari | Lulus |
| 7 | Password 129 karakter → `400` | Lulus |
| 8 | `GET /api/soil` tanpa token → `401` | Lulus |
| 9 | `GET /api/soil` dengan `x-api-key` saja → `401` | Lulus |
| 10 | `GET /api/soil` dengan Bearer → `200` + data | Lulus |
| 11 | Respons tanpa `id`, memakai nama field API | Lulus |
| 12 | Token ditandatangani secret lain → `401` | Lulus |
| 13 | Token diubah 1 karakter → `401` | Lulus |
| 14 | Token kedaluwarsa → `401` | Lulus |
| 15 | `?limit=-5` → 1 baris | Lulus |
| 16 | `?limit=99999` → 200 baris | Lulus |
| 17 | `POST /api/soil` dengan JWT saja → `401` | Lulus |
| 18 | `POST /api/soil` dengan `x-api-key` → `201` | Lulus |
| 19 | Insert memakai nama kolom DB (`temp`, `hum`, `ai_label`) | Lulus |
| 20 | Body > 8 KB → `413` | Lulus |
| 21 | Percobaan login ke-11 dan seterusnya → `429` | Lulus |
| 22 | `429` pertama tepat pada percobaan ke-11 | Lulus |

Yang belum diuji di sesi ini: RLS dari kunci publik, perilaku rate limit lintas instance Vercel, dan alur dashboard di browser (login → data tampil → keluar).

### 5.1 Uji koneksi Supabase asli

Dijalankan dengan `.env` proyek (bukan stub), server lokal di port sementara:

| Pengujian | Hasil |
|---|---|
| `POST /api/login` dengan username tidak dikenal | `401` + pesan umum (bukan `500`) — kueri ke tabel `user` berhasil, nama tabel/kolom cocok |
| Membuat akun sementara `_uji_keamanan` dengan `scripts/create-user.js` | Akun tersimpan, password berupa hash bcrypt |
| Login akun tersebut dengan password benar | `200` + token JWT 3 segmen |
| `GET /api/soil?limit=1` dengan token hasil login | `200` |
| `GET /api/soil?limit=-5` dengan JWT | `200` |
| `GET /api/soil` dengan token dirusak | `401` |
| `GET /api/soil` tanpa token | `401` |
| `GET /` | `200` |
| Akun sementara dihapus setelah uji | `0` baris tersisa |

Artinya jalur tulis akun, login bcrypt, pembuatan JWT, dan baca data sudah berjalan end-to-end di Supabase asli. Yang masih perlu dilakukan manual: membuat/mengulang akun asli dengan hash, menjalankan SQL RLS, dan mengeset `JWT_SECRET` di Vercel.

---

## 6. Uji manual singkat (PowerShell)

Simpan body login ke `login.json` agar kutip tidak rusak:

```json
{ "username": "petani", "password": "rahasia123" }
```

```powershell
curl.exe -k -i -X POST "https://localhost:3000/api/login" -H "Content-Type: application/json" --data-binary "@login.json"
```

Ambil token lalu panggil data:

```powershell
$r = curl.exe -k -s -X POST "https://localhost:3000/api/login" -H "Content-Type: application/json" --data-binary "@login.json" | ConvertFrom-Json
curl.exe -k -i "https://localhost:3000/api/soil?limit=1" -H "Authorization: Bearer $($r.token)"
```

Harapan: tanpa header → `401`; dengan token → `200`; 11 percobaan login cepat → `429` (lalu terkunci 15 menit; restart server lokal mereset store).

---

## 7. Batasan yang tetap berlaku

- Token disimpan di `localStorage` → rentan XSS; upgrade ke cookie `httpOnly` belum dikerjakan.
- Logout hanya menghapus token di browser; token yang sudah disalin tetap sah sampai 7 hari.
- Tidak ada log percobaan login (tidak ada jejak audit).
- `POST /api/soil` belum punya rate limit.
- Rate limit memakai store memori; di Vercel hitungan bisa ter-reset saat instance baru dibuat.
- Satu peran pengguna; semua akun melihat data yang sama.
