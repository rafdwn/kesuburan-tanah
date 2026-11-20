-- Jalankan sekali di Supabase SQL Editor.
-- Menambah penanda sumber data kiriman ESP32: online (langsung) atau sync (dari SPIFFS).
-- Aman diulang; baris lama otomatis bernilai 'online' dan tidak ada data yang dihapus.
BEGIN;

ALTER TABLE public.kesuburan_tanah
  ADD COLUMN IF NOT EXISTS data_source TEXT NOT NULL DEFAULT 'online';

ALTER TABLE public.kesuburan_tanah
  DROP CONSTRAINT IF EXISTS kesuburan_tanah_data_source_check;

ALTER TABLE public.kesuburan_tanah
  ADD CONSTRAINT kesuburan_tanah_data_source_check
  CHECK (data_source IN ('online', 'sync'));

COMMIT;
