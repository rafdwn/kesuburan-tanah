// =============================================================================
// SERVER API MONITORING KESUBURAN TANAH
//
// Alur singkat:
//   ESP32  --(POST /api/soil, header x-api-key)-->  server ini  -->  Supabase
//   Dashboard --(GET /api/soil, Bearer JWT)------>  server ini  <--  Supabase
//
// Isi file, berurutan:
//   1. Setup Express & koneksi Supabase
//   2. Pemetaan nama kolom database <-> nama field API
//   3. Aturan validasi data sensor
//   4. Helper keamanan & rate limit
//   5. Endpoint login (bcrypt + JWT)
//   6. Middleware autentikasi (API key perangkat & JWT dashboard)
//   7. Health check
//   8. Endpoint lahan
//   9. Endpoint kirim data sensor (dipakai perangkat)
//  10. Endpoint baca data sensor (dipakai dashboard)
//  11. Penanganan error
//  12. Menjalankan server lokal (di Vercel bagian ini dilewati)
// =============================================================================

const express = require("express");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const { createClient } = require("@supabase/supabase-js");
require("dotenv").config();

// =============================================================================
// 1. SETUP EXPRESS & KONEKSI SUPABASE
// =============================================================================

const app = express();
// Vercel menaruh satu proxy di depan aplikasi. Tanpa ini req.ip selalu IP
// proxy, sehingga rate limit menghitung semua pengguna sebagai satu IP.
app.set("trust proxy", 1);
// Body sensor hanya beberapa ratus byte; 8 KB longgar dan menutup kiriman besar.
// Lihat DOCS/KEAMANAN.md bagian 5.2.
app.use(express.json({ limit: "8kb" }));
// Dev lokal memakai Express. Di Vercel baris ini diabaikan (static disajikan platform).
app.use("/dashboard", express.static(path.join(__dirname, "public", "dashboard")));

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const TABLE = "kesuburan_tanah";
const LAHAN_TABLE = "lahan";
const ROLES = ["petani", "penyuluh"];

// =============================================================================
// 2. PEMETAAN NAMA KOLOM DATABASE <-> NAMA FIELD API
//
// Nama sengaja dibedakan supaya database ringkas dan API mudah dibaca:
//   database (singkat)      API (deskriptif)
//   ---------------------   --------------------------
//   temp                <-> temperature
//   hum                 <-> moisture
//   n / p / k           <-> nitrogen / phosphorus / potassium
//   ai_label            <-> classification
//   timestamp, ph, ec   <-> (sama, tidak dipetakan)
//
// Aturan repo: pemetaan HANYA boleh lewat tiga fungsi di bawah ini.
// =============================================================================

// Field dari perangkat -> kolom database, dipakai saat insert.
const toDb = ({ ph, temperature, moisture, nitrogen, phosphorus, potassium, ec, classification, recommendation, data_source }) => ({
  ph,
  temp: temperature,
  hum: moisture,
  n: nitrogen,
  p: phosphorus,
  k: potassium,
  ec,
  ai_label: classification,
  recommendation,
  data_source: data_source || "online"
});

// Kolom database -> field API, dipakai untuk respons penyuluh (data lengkap).
const toApi = (row) => ({
  timestamp: row.timestamp,
  ph: row.ph,
  temperature: row.temp,
  moisture: row.hum,
  nitrogen: row.n,
  phosphorus: row.p,
  potassium: row.k,
  ec: row.ec,
  classification: row.ai_label,
  recommendation: row.recommendation,
  // Data lama (sebelum kolom ini ada) dianggap online.
  data_source: row.data_source || "online"
});

// Petani menerima hasil klasifikasi, rekomendasi, dan nilai sensor terbaru.
// timestamp tetap tidak dikirim.
const toPetaniApi = (row) => ({
  classification: row.ai_label,
  recommendation: row.recommendation,
  nitrogen: row.n,
  phosphorus: row.p,
  potassium: row.k,
  ph: row.ph,
  ec: row.ec,
  moisture: row.hum,
  temperature: row.temp
});

const isPetani = (user) => user?.role === "petani";

// =============================================================================
// 3. ATURAN VALIDASI DATA SENSOR (dipakai POST /api/soil)
// =============================================================================

const NUMERIC_FIELDS = ["ph", "temperature", "moisture", "nitrogen", "phosphorus", "potassium", "ec"];
const REQUIRED_FIELDS = ["timestamp", ...NUMERIC_FIELDS, "classification", "recommendation"];
const RANGE = {
  ph: [0, 100],
  temperature: [-10, 360],
  moisture: [0, 200],
  nitrogen: [0, 2000],
  phosphorus: [0, 2000],
  potassium: [0, 2000],
  ec: [0, 2000]
};
const TEXT_LIMITS = { classification: 32, recommendation: 300 };
const DATA_SOURCES = ["online", "sync"];
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 hari
const MAX_FUTURE_MS = 10 * 60 * 1000; // 10 menit

// Kolom yang dibutuhkan toApi/toPetaniApi + id untuk pengurutan.
// Select eksplisit supaya Supabase tidak mengirim kolom yang tak terpakai.
const SOIL_COLUMNS = "id, timestamp, ph, temp, hum, n, p, k, ec, ai_label, recommendation, data_source";

// =============================================================================
// 4. HELPER KEAMANAN & RATE LIMIT
// =============================================================================

// Perbandingan waktu tetap, supaya panjang/isi kunci tidak bocor lewat timing.
const safeEqual = (a, b) => {
  const A = Buffer.from(String(a ?? ""));
  const B = Buffer.from(String(b ?? ""));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};

// Rate limit perangkat: mencegah banjir data bila kunci bocor.
// ESP32 mengirim tiap 15-60 detik (4-5 req/menit); 20 req/menit memberi margin
// untuk antrean SPIFFS yang dikirim ulang saat koneksi pulih.
const soilLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Terlalu banyak permintaan, coba lagi nanti" }
});

// =============================================================================
// 5. ENDPOINT LOGIN (bcrypt + JWT + rate limit)
// =============================================================================

// --- login dashboard: bcrypt + JWT + rate limit ----------------------------
// Bentuk respons ({ success, message, token }) sengaja tidak berubah agar
// frontend tidak perlu ikut diubah. Aturan: DOCS/KEAMANAN.md bagian 3.2–3.3.
const USER_TABLE = "user"; // kata kunci SQL; supabase-js menangani quoting
const USERNAME_MAX = 32;
const PASSWORD_MAX = 128;

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Terlalu banyak percobaan, coba lagi nanti" }
});

app.post("/api/login", loginLimiter, async (req, res) => {
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";

  if (!username || !password) {
    return res.status(400).json({ success: false, message: "username dan password wajib diisi" });
  }

  // Batas panjang mencegah hash bcrypt dijalankan atas masukan raksasa.
  if (username.length > USERNAME_MAX || password.length > PASSWORD_MAX) {
    return res.status(400).json({ success: false, message: "username atau password terlalu panjang" });
  }

  if (!process.env.JWT_SECRET) {
    console.error("JWT_SECRET belum diset; token login tidak bisa dibuat.");
    return res.status(500).json({ success: false, message: "Gagal memproses login" });
  }

  const { data, error } = await supabase
    .from(USER_TABLE)
    .select("id, username, password, role")
    .eq("username", username)
    .maybeSingle();

  if (error) {
    console.error("Supabase error (login):", error);
    return res.status(500).json({ success: false, message: "Gagal memproses login" });
  }

  // Bandingkan password dengan hash bcrypt di database.
  // Baris lama yang masih plaintext bukan hash bcrypt: perlakukan sebagai
  // tidak cocok (bukan 500). Buat ulang akun lewat scripts/create-user.js.
  let passwordCocok = false;
  if (data) {
    try {
      passwordCocok = await bcrypt.compare(password, data.password);
    } catch (err) {
      passwordCocok = false;
    }
  }

  // Username tidak ada dan password salah sengaja dibalas sama.
  if (!passwordCocok) {
    return res.status(401).json({ success: false, message: "Username atau password salah" });
  }

  if (!ROLES.includes(data.role)) {
    return res.status(403).json({ success: false, message: "Role akun tidak valid" });
  }

  const token = jwt.sign(
    { sub: data.id, username: data.username, role: data.role },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );
  res.json({ success: true, message: "Login berhasil", token });
});
// =============================================================================
// 6. MIDDLEWARE AUTENTIKASI
// =============================================================================

// Fail closed: kalau API_KEY tidak diset, semua request perangkat ditolak.
const authenticateApiKey = (req, res, next) => {
  if (!process.env.API_KEY) {
    console.error("API_KEY belum diset; request perangkat ditolak.");
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  if (!safeEqual(req.headers["x-api-key"], process.env.API_KEY)) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  next();
};

// Verifikasi JWT dashboard: tanda tangan, masa berlaku, dan algoritma.
const authenticateUser = (req, res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  if (!process.env.JWT_SECRET) {
    console.error("JWT_SECRET belum diset; request dashboard ditolak.");
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
    if (!ROLES.includes(req.user.role)) {
      return res.status(401).json({ success: false, message: "Silakan login kembali" });
    }
    next();
  } catch (error) {
    res.status(401).json({ success: false, message: "Unauthorized" });
  }
};

// =============================================================================
// 7. HEALTH CHECK
// =============================================================================

app.get("/", (req, res) => {
  res.json({ status: "ok", message: "API Kesuburan Tanah berjalan" });
});

// =============================================================================
// 8. ENDPOINT LAHAN
// =============================================================================

// Role diambil dari JWT, bukan dari permintaan klien.
const requireRole = (...allowedRoles) => (req, res, next) => {
  if (!allowedRoles.includes(req.user?.role)) {
    return res.status(403).json({ success: false, message: "Akses ditolak" });
  }
  next();
};

const getActiveLahan = async () => {
  const { data, error } = await supabase
    .from(LAHAN_TABLE)
    .select("id, nama")
    .eq("is_active", true)
    .maybeSingle();

  if (error) throw error;
  return data;
};

app.get("/api/lahan", authenticateUser, async (req, res) => {
  const { data, error } = await supabase
    .from(LAHAN_TABLE)
    .select("id, nama, is_active")
    .order("id", { ascending: true });

  if (error) {
    console.error("Supabase error:", error);
    return res.status(500).json({ success: false, message: "Failed to retrieve data" });
  }

  res.json({ success: true, message: "Data retrieved successfully", data });
});

app.put("/api/lahan/:id/aktif", authenticateUser, requireRole("petani"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ success: false, message: "id tidak valid" });
  }

  try {
    const { data: target, error: targetError } = await supabase
      .from(LAHAN_TABLE)
      .select("id, nama")
      .eq("id", id)
      .maybeSingle();

    if (targetError) throw targetError;
    if (!target) {
      return res.status(404).json({ success: false, message: "Lahan tidak ditemukan" });
    }

    // Dua update dalam satu transaksi: matikan semua, lalu aktifkan target.
    const { error } = await supabase.rpc("set_lahan_aktif", { target_id: id });
    if (error) throw error;

    res.json({ success: true, message: "Lahan aktif diperbarui", data: target });
  } catch (error) {
    console.error("Supabase error:", error);
    res.status(500).json({ success: false, message: "Failed to update data" });
  }
});

// =============================================================================
// 9. ENDPOINT KIRIM DATA SENSOR — POST /api/soil (dipakai perangkat ESP32)
// =============================================================================

// Validasi body POST /api/soil (aturan V2–V4, lihat DOCS/IMPLEMENTASI-KEAMANAN.md).
// Mengembalikan pesan error untuk klien, atau null jika semua nilai sah.
const validateSensorBody = (body) => {
  // V2: semua field wajib ada. Nilai 0 tetap sah, jadi jangan pakai cek falsy.
  const semuaFieldAda = REQUIRED_FIELDS.every((f) => body[f] !== undefined && body[f] !== null && body[f] !== "");
  if (!semuaFieldAda) return "Invalid or incomplete data";

  // V3: field numerik harus bertipe number dan finite. String angka ditolak.
  for (const field of NUMERIC_FIELDS) {
    if (typeof body[field] !== "number" || !Number.isFinite(body[field])) {
      return `${field} must be a valid number`;
    }
  }

  // V4a: rentang nilai sensor.
  for (const [field, [min, max]] of Object.entries(RANGE)) {
    if (body[field] < min || body[field] > max) {
      return `${field} must be between ${min} and ${max}`;
    }
  }

  // V4b: classification dan recommendation harus teks dengan panjang wajar.
  for (const [field, max] of Object.entries(TEXT_LIMITS)) {
    if (typeof body[field] !== "string") {
      return `${field} must be a valid text`;
    }
    if (body[field].length > max) {
      return `${field} must be at most ${max} characters`;
    }
  }

  // V4c: timestamp harus tanggal sah dan masuk akal.
  if (typeof body.timestamp !== "string" || Number.isNaN(Date.parse(body.timestamp))) {
    return "timestamp bukan tanggal yang sah";
  }

  // V4d: data_source opsional; perangkat lama tanpa field ini dianggap online.
  if (body.data_source !== undefined && !DATA_SOURCES.includes(body.data_source)) {
    return "data_source harus online atau sync";
  }

  const umur = Date.now() - Date.parse(body.timestamp);
  if (umur > MAX_AGE_MS || umur < -MAX_FUTURE_MS) {
    return "timestamp di luar rentang wajar";
  }

  return null;
};

app.post("/api/soil", soilLimiter, authenticateApiKey, async (req, res) => {
  const body = req.body || {};

  const errorValidasi = validateSensorBody(body);
  if (errorValidasi) {
    return res.status(400).json({ success: false, message: errorValidasi });
  }
  const dataSource = body.data_source || "online";

  let lahanAktif;
  try {
    lahanAktif = await getActiveLahan();
  } catch (error) {
    console.error("Supabase error:", error);
    return res.status(500).json({ success: false, message: "Failed to save data" });
  }

  if (!lahanAktif) {
    return res.status(400).json({ success: false, message: "Belum ada lahan aktif" });
  }

  // Idempotensi untuk kiriman ulang dari SPIFFS: kombinasi lahan + sumber data
  // dengan timestamp yang sama persis (sampai milidetik) tidak disimpan dua kali.
  // Pencocokan persis dipakai supaya pengukuran berbeda dalam menit yang sama
  // tetap masuk walau nilai sensornya kebetulan identik.
  // Balasan 200 (bukan 201) dipakai perangkat sebagai tanda sudah tersimpan.
  const { data: duplikat, error: duplikatError } = await supabase
    .from(TABLE)
    .select("id")
    .eq("land_id", lahanAktif.id)
    .eq("data_source", dataSource)
    .eq("timestamp", new Date(Date.parse(body.timestamp)).toISOString())
    .limit(1);

  if (duplikatError) {
    console.error("Supabase error:", duplikatError);
    return res.status(500).json({ success: false, message: "Failed to save data" });
  }

  if (duplikat && duplikat.length) {
    return res.status(200).json({ success: true, message: "Data sudah tersimpan", data: [] });
  }

  const { data, error } = await supabase
    .from(TABLE)
    .insert([{ timestamp: body.timestamp, land_id: lahanAktif.id, ...toDb({ ...body, data_source: dataSource }) }])
    .select(SOIL_COLUMNS);

  if (error) {
    // Detail Supabase hanya ke log server, jangan ke klien.
    console.error("Supabase error:", error);
    return res.status(500).json({ success: false, message: "Failed to save data" });
  }

  res.status(201).json({ success: true, message: "Data saved successfully", data: data.map(toApi) });
});

// =============================================================================
// 10. ENDPOINT BACA DATA SENSOR — GET /api/soil (dipakai dashboard)
// =============================================================================

// Dashboard memakai JWT (Bearer); perangkat memakai x-api-key di POST.
// Dua kunci tidak bisa saling menggantikan (DOCS/KEAMANAN.md bagian 4.1).
// Batas jumlah baris riwayat: 1–200, default 200. Petani selalu 1 (lihat handler).
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 200;
// `limit` boleh dikirim sebagai query string apa pun; bila tidak valid
// (misal "abc" atau 0) kembali ke DEFAULT_LIMIT, lalu dijepit ke 1–200.
const parseLimit = (raw) => {
  const angka = Number(raw);
  const nilai = Number.isFinite(angka) ? Math.trunc(angka) || DEFAULT_LIMIT : DEFAULT_LIMIT;
  return Math.max(1, Math.min(nilai, MAX_LIMIT));
};

app.get("/api/soil", authenticateUser, async (req, res) => {
  const limit = isPetani(req.user) ? 1 : parseLimit(req.query.limit);

  try {
    // Petani selalu melihat lahan aktif; penyuluh wajib memilih lahan.
    let landId;
    if (isPetani(req.user)) {
      const lahanAktif = await getActiveLahan();
      if (!lahanAktif) {
        return res.status(400).json({ success: false, message: "Belum ada lahan aktif" });
      }
      landId = lahanAktif.id;
    } else {
      landId = Number(req.query.land_id);
      if (!Number.isInteger(landId) || landId < 1) {
        return res.status(400).json({ success: false, message: "land_id wajib diisi" });
      }

      const { data: lahan, error: lahanError } = await supabase
        .from(LAHAN_TABLE)
        .select("id")
        .eq("id", landId)
        .maybeSingle();

      if (lahanError) throw lahanError;
      if (!lahan) {
        return res.status(404).json({ success: false, message: "Lahan tidak ditemukan" });
      }
    }

    const { data, error } = await supabase
      .from(TABLE)
      .select(SOIL_COLUMNS)
      .eq("land_id", landId)
      .order("timestamp", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit);

    if (error) throw error;

    const format = isPetani(req.user) ? toPetaniApi : toApi;
    res.json({ success: true, message: "Data retrieved successfully", data: data.map(format) });
  } catch (error) {
    console.error("Supabase error:", error);
    res.status(500).json({ success: false, message: "Failed to retrieve data" });
  }
});

// =============================================================================
// 11. PENANGANAN ERROR
// =============================================================================

// Body tidak bisa di-parse, terlalu besar, dan error tak terduga berakhir di sini.
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, message: "Body bukan JSON yang sah" });
  }
  if (err.type === "entity.too.large") {
    return res.status(413).json({ success: false, message: "Body terlalu besar" });
  }

  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error("Server error:", err);
  res.status(status).json({
    success: false,
    message: status >= 500 ? "Internal server error" : "Invalid JSON body"
  });
});

// =============================================================================
// 12. MENJALANKAN SERVER LOKAL (di Vercel bagian ini dilewati)
// =============================================================================

// Vercel memakai module.exports dan NODE_ENV=production, jadi listen dilewati.
if (require.main === module && process.env.NODE_ENV !== "production") {
  const port = process.env.PORT || 3000;
  const keyPath = path.join(__dirname, "certs", "key.pem");
  const certPath = path.join(__dirname, "certs", "cert.pem");

  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    https
      .createServer(
        {
          key: fs.readFileSync(keyPath),
          cert: fs.readFileSync(certPath),
          minVersion: "TLSv1.2"
        },
        app
      )
      .listen(port, () => console.log(`HTTPS server running on https://localhost:${port}`));
  } else {
    // Jangan fallback diam-diam: beri tahu bahwa koneksi lokal tidak memakai TLS.
    console.warn("certs/key.pem atau certs/cert.pem tidak ditemukan. Server berjalan lewat HTTP (tanpa TLS).");
    console.warn("Jalankan `npm run certs` untuk membuat sertifikat lokal.");
    app.listen(port, () => console.log(`HTTP server running on http://localhost:${port}`));
  }
}

module.exports = app;
