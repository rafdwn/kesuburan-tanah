HANYA ADA 2 TABEL (user dan kesuburan\_tanah) =



user =

id (int8. primary key, ini generate otomatis dari supabase)

username (text)

password (text)

created\_at (timestamptz)





kesuburan\_tanah =

id (int8. primary key, ini generate otomatis dari supabase)

timestamp (timestamp)

hum (numeric)

temp (numeric)

n (numeric)

p (numeric)

k (numeric)

ph (numeric)

ec (numeric)

ai\_label (text, boleh kosong)

recommendation (text, boleh kosong)

