-- Fase 1 (item 11): breakdowns placement/device + janela de atribuição
-- explícita no sync Meta.
--
-- NÃO APLICADA automaticamente: aplicar manualmente (Supabase) e só depois
-- ligar META_SYNC_BREAKDOWNS_ENABLED=true no ambiente. O código de
-- src/lib/meta-sync.ts é tolerante antes/depois desta migration:
--  - antes: linhas agregadas usam a unique antiga; breakdowns ficam
--    desligados (ou viram breakdowns='schema_missing' se a flag ligar antes);
--  - depois: a unique inclui as dimensões e o upsert agregado tenta de novo
--    com dimensões vazias ao detectar a constraint nova.
--
-- Linhas agregadas existentes ganham dimensões '' (default), então a nova
-- unique não colide com o histórico. Linhas de breakdown têm pelo menos uma
-- dimensão preenchida (placement: publisher_platform/platform_position;
-- device: impression_device), o que as distingue da linha agregada.

ALTER TABLE public.ad_insights_cache
  ADD COLUMN IF NOT EXISTS publisher_platform TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS platform_position TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS impression_device TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS attribution_window TEXT;

-- A unique antiga impediria linhas de breakdown do mesmo anúncio/dia.
ALTER TABLE public.ad_insights_cache
  DROP CONSTRAINT IF EXISTS ad_insights_cache_multi_level_key;
ALTER TABLE public.ad_insights_cache
  DROP CONSTRAINT IF EXISTS ad_insights_cache_unique;
ALTER TABLE public.ad_insights_cache
  DROP CONSTRAINT IF EXISTS ad_insights_cache_ad_account_id_campaign_id_date_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ad_insights_cache_breakdown_key'
  ) THEN
    ALTER TABLE public.ad_insights_cache
      ADD CONSTRAINT ad_insights_cache_breakdown_key
      UNIQUE (
        ad_account_id, campaign_id, ad_set_id, ad_id, insight_level, date,
        publisher_platform, platform_position, impression_device
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_insights_breakdown_placement
  ON public.ad_insights_cache (ad_account_id, date, publisher_platform, platform_position)
  WHERE publisher_platform <> '';
CREATE INDEX IF NOT EXISTS idx_insights_breakdown_device
  ON public.ad_insights_cache (ad_account_id, date, impression_device)
  WHERE impression_device <> '';

COMMENT ON COLUMN public.ad_insights_cache.publisher_platform IS
  'Breakdown placement (facebook/instagram/...); vazio = linha agregada';
COMMENT ON COLUMN public.ad_insights_cache.platform_position IS
  'Breakdown placement (feed/story/reels/...); vazio = linha agregada';
COMMENT ON COLUMN public.ad_insights_cache.impression_device IS
  'Breakdown device (iphone/android/desktop/...); vazio = linha agregada';
COMMENT ON COLUMN public.ad_insights_cache.attribution_window IS
  'Janela de atribuição pedida à Meta no sync (ex.: 7d_click+1d_view)';
