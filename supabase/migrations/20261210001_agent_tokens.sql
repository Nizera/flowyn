-- Tokens de agente por produtor (Muse Connect).
-- Permite que o produtor conecte o proprio agente externo (ex.: o Muse
-- dele, muse.ai) a Flowyn para vender os produtos dele via
-- /api/wa/agent/pix, sem compartilhar segredo unico nem credenciais da conta.
-- O token em texto puro e exibido uma unica vez na criacao; aqui guardamos
-- apenas o hash SHA-256. Acesso somente via service role (rotas server-side
-- escopadas por user_id); RLS ligado sem policies publicas.

CREATE TABLE IF NOT EXISTS public.agent_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Muse',
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['products:read', 'pix:create', 'pix:read'],
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS agent_tokens_user_id_idx
  ON public.agent_tokens (user_id, created_at DESC);

ALTER TABLE public.agent_tokens ENABLE ROW LEVEL SECURITY;

-- Sem policies para anon/authenticated: somente a service role (rotas
-- server-side) acessa, sempre filtrando por user_id do produtor autenticado
-- ou do dono do token.
REVOKE ALL ON public.agent_tokens FROM anon, authenticated;

-- Idempotencia do agente sob concorrencia: duas chamadas simultaneas com a
-- mesma chave no mesmo plano nao podem criar dois pedidos/cobrancas. O
-- insert do segundo falha com 23505 e a rota devolve o pedido existente.
-- ATENCAO ao aplicar: se ja existirem pedidos duplicados com a mesma chave
-- (legado Ceia), a criacao do indice falha; conferir antes com:
--   SELECT plan_id, tracking_params->>'wa_agent_idempotency_key', count(*)
--   FROM public.orders
--   WHERE tracking_params->>'wa_agent_idempotency_key' IS NOT NULL
--   GROUP BY 1, 2 HAVING count(*) > 1;
CREATE UNIQUE INDEX IF NOT EXISTS orders_wa_agent_idempotency_uidx
  ON public.orders (plan_id, (tracking_params->>'wa_agent_idempotency_key'))
  WHERE tracking_params->>'wa_agent_idempotency_key' IS NOT NULL;
