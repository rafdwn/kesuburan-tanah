-- Jalankan sekali di Supabase SQL Editor sebelum memilih lahan lewat API.
BEGIN;

CREATE OR REPLACE FUNCTION public.set_lahan_aktif(target_id BIGINT)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  LOCK TABLE public.lahan IN EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM public.lahan WHERE id = target_id) THEN
    RAISE EXCEPTION 'Lahan tidak ditemukan';
  END IF;
  UPDATE public.lahan SET is_active = FALSE WHERE is_active = TRUE;
  UPDATE public.lahan SET is_active = TRUE WHERE id = target_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_lahan_aktif(BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_lahan_aktif(BIGINT) TO service_role;

COMMIT;
