-- Fase 1 traqueamento: outbox CAPI em tracking_events + fechamento RLS pixels.
-- NÃO aplicada automaticamente: requer aprovação explícita (código tolera ausência).

ALTER TABLE public.tracking_events ADD COLUMN IF NOT EXISTS pixel_id TEXT;
ALTER TABLE public.tracking_events ADD COLUMN IF NOT EXISTS payload JSONB;
ALTER TABLE public.tracking_events ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.tracking_events ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;
ALTER TABLE public.tracking_events ADD COLUMN IF NOT EXISTS event_time TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_tracking_events_outbox
  ON public.tracking_events(status, next_retry_at)
  WHERE status = 'pending';

COMMENT ON COLUMN public.tracking_events.payload IS 'Payload CAPI sem access_token, para retry do outbox';

-- Pixels: nenhum acesso anon; authenticated só nas próprias linhas.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'pixels') THEN
    EXECUTE 'ALTER TABLE public.pixels ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON public.pixels FROM anon';
    EXECUTE 'DROP POLICY IF EXISTS "pixels_anon_select" ON public.pixels';
    EXECUTE 'DROP POLICY IF EXISTS "Allow anon read pixels" ON public.pixels';
    EXECUTE 'DROP POLICY IF EXISTS "Users manage own pixels" ON public.pixels';
    EXECUTE 'CREATE POLICY "Users manage own pixels" ON public.pixels FOR ALL TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()))';
  END IF;
END $$;
