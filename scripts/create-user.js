// Buat atau ubah akun dashboard di tabel "user" Supabase.
// Password disimpan sebagai hash bcrypt (cost 10), bukan teks asli.
//
// Pakai:
//   node scripts/create-user.js <username> <password>
//
// Catatan: skrip ini menimpa password akun yang sudah ada. Akun lama yang
// masih berisi password polos wajib dibuat ulang lewat skrip ini agar bisa
// login dengan server yang memakai bcrypt.compare.

require("dotenv").config();
const bcrypt = require("bcryptjs");
const { createClient } = require("@supabase/supabase-js");

const USER_TABLE = "user"; // kata kunci SQL; supabase-js menangani quoting
const USERNAME_MAX = 32;
const PASSWORD_MIN = 8;
const BCRYPT_COST = 10;

const [username, password] = process.argv.slice(2);

if (!username || !password) {
  console.error("Pemakaian: node scripts/create-user.js <username> <password>");
  process.exit(1);
}

if (username.length > USERNAME_MAX) {
  console.error(`Username maksimal ${USERNAME_MAX} karakter.`);
  process.exit(1);
}

if (password.length < PASSWORD_MIN) {
  console.error(`Password minimal ${PASSWORD_MIN} karakter.`);
  process.exit(1);
}

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY) {
  console.error("SUPABASE_URL / SUPABASE_KEY belum diset. Salin .env.example ke .env dan isi nilainya.");
  process.exit(1);
}

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

(async () => {
  // Cek apakah username sudah ada
  const { data: existing, error: checkErr } = await supabase
    .from(USER_TABLE)
    .select("id")
    .eq("username", username)
    .maybeSingle();

  if (checkErr) {
    console.error("Gagal memeriksa akun:", checkErr.message);
    process.exit(1);
  }

  const password_hash = await bcrypt.hash(password, BCRYPT_COST);

  const { error } = existing
    ? await supabase.from(USER_TABLE).update({ password: password_hash }).eq("id", existing.id)
    : await supabase
        .from(USER_TABLE)
        .insert({ username, password: password_hash, created_at: new Date().toISOString() });

  if (error) {
    console.error("Gagal menyimpan akun:", error.message);
    process.exit(1);
  }

  console.log(`Akun "${username}" siap (password tersimpan sebagai hash bcrypt).`);
})();
