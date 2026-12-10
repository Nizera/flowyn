-- Conversas iniciadas no WhatsApp (campanhas CTWA) no cache de insights.
--
-- A Meta já devolve `onsite_conversion.messaging_conversation_started_7d`
-- nas actions do insights, e o sync (src/lib/meta-sync.ts) extraía o valor
-- mas o descartava por falta de coluna. Com esta coluna o dashboard mostra
-- conversas iniciadas e custo por conversa (gasto das campanhas com
-- conversas / conversas), definição da Meta para CTWA.
--
-- NÃO APLICADA automaticamente: aplicar manualmente (Supabase) antes do
-- deploy. O código é tolerante nos dois sentidos:
--  - pré-migration: o upsert do sync retira a coluna e segue como hoje;
--    o dashboard lê 0 conversas (card oculto);
--  - pós-migration: o valor passa a ser gravado e exibido.
-- Linhas antigas ganham DEFAULT 0; o próximo sync incremental preenche.

ALTER TABLE public.ad_insights_cache
  ADD COLUMN IF NOT EXISTS messaging_conversations_started NUMERIC NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.ad_insights_cache.messaging_conversations_started IS
  'Conversas iniciadas no WhatsApp (onsite_conversion.messaging_conversation_started_7d); 0 = sem dado/CTWA fora do período';
