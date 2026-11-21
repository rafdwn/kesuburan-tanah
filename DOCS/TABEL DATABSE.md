ADA 3 TABEL (user, lahan, kesuburan_tanah) =


user =

id (int8. primary key, ini generate otomatis dari supabase)

username (text)

password (text, berisi hash bcrypt)

role (text, isi: petani atau penyuluh)

created_at (timestamptz)


lahan =

id (int8. primary key, ini generate otomatis dari supabase)

nama (text, contoh: Lahan A, Lahan B, Lahan C)

is_active (boolean, hanya satu baris yang boleh true; tujuan penyimpanan data alat)


kesuburan_tanah =

id (int8. primary key, ini generate otomatis dari supabase)

timestamp (timestamp)

hum (numeric)

temp (numeric)

n (numeric)

p (numeric)

k (numeric)

ph (numeric)

ec (numeric)

ai_label (text, boleh kosong)

recommendation (text, boleh kosong)

land_id (int8, NOT NULL, foreign key ke lahan.id)

created_at (timestamptz, terisi otomatis saat baris masuk)

data_source (text, NOT NULL, default 'online'; isi: online atau sync; dijaga constraint kesuburan_tanah_data_source_check)


Catatan =
- Data lama diarahkan ke Lahan A (id = 1).
- payload ESP32 tidak berisi land_id; server mengisi land_id dari lahan yang sedang aktif.
- Fungsi set_lahan_aktif(target_id) dibuat lewat scripts/migrasi-lahan.sql.
- data_source: online = dikirim langsung, sync = hasil sinkronisasi dari SPIFFS. Kolom dibuat lewat scripts/migrasi-data-source.sql; baris lama otomatis bernilai online.
- Server menolak duplikat kiriman ulang: lahan + data_source dengan timestamp yang sama persis (sampai milidetik) tidak disimpan dua kali (dibalas 200, bukan 201). Pengukuran berbeda dalam menit yang sama tetap masuk walau nilai sensornya identik.
- created_at hanya disimpan untuk audit; belum dipakai API maupun dashboard.
