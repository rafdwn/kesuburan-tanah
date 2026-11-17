// Buat atau ubah akun dashboard di tabel "user" Supabase.
// Password disimpan sebagai hash bcrypt (cost 10), bukan teks asli.
//
// Pakai:
//   node scripts/create-user.js <username> <password> [role]
// role: petani (default) atau penyuluh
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
const ROLES = ["petani", "penyuluh"];

const [username, password, role] = process.argv.slice(2);

if (!username || !password) {
  console.error("Pemakaian: node scripts/create-user.js <username> <password> [role]");
  process.exit(1);
}

if (role && !ROLES.includes(role)) {
  console.error(`Role harus salah satu dari: ${ROLES.join(", ")}`);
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
  const roleBaru = role || "petani";

  // Role hanya ditulis saat akun baru dibuat atau saat role dikirim,
  // supaya membetulkan password tidak mengubah role akun yang sudah ada.
  const { error } = existing
    ? await supabase
        .from(USER_TABLE)
        .update(role ? { password: password_hash, role: roleBaru } : { password: password_hash })
        .eq("id", existing.id)
    : await supabase
        .from(USER_TABLE)
        .insert({ username, password: password_hash, role: roleBaru, created_at: new Date().toISOString() });

  if (error) {
    console.error("Gagal menyimpan akun:", error.message);
    process.exit(1);
  }

  console.log(`Akun "${username}" siap (password tersimpan sebagai hash bcrypt).`);
})();
