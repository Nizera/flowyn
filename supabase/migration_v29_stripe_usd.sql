-- migration_v29_stripe_usd.sql
-- Etapa 1 do plano Stripe USD (PLANO-STRIPE-FLOWYN-USD.md).
--
-- PROPOSTA REVISÁVEL — NÃO APLICADA. Aplicar somente com ok explícito do
-- Daniel, em janela combinada. Rollback: desligar STRIPE_USD_ENABLED basta
-- para parar vendas novas; colunas/tabelas novas podem ficar sem uso.
--
-- Só adiciona: nenhuma coluna existente é removida ou renomeada, e o fluxo
-- Asaas em real não muda. Constraints novas entram NOT VALID (valem para
-- linhas novas sem travar escrita validando a tabela inteira); validar
-- depois com ALTER TABLE ... VALIDATE CONSTRAINT, conferindo o tamanho
-- real da tabela.

-- 1) Pedido passa a guardar moeda e valores do provedor.
--    amount continua existindo para o fluxo Asaas; a fonte de verdade do
--    pedido USD é amount_cents + currency.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'BRL',
  ADD COLUMN IF NOT EXISTS amount_cents INTEGER,
  ADD COLUMN IF NOT EXISTS settled_amount_cents INTEGER,
  ADD COLUMN IF NOT EXISTS provider_fee_cents INTEGER,
  ADD COLUMN IF NOT EXISTS fx_rate NUMERIC,
  ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'pt-BR',
  ADD COLUMN IF NOT EXISTS stripe_checkout_session_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_charge_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT,
  ADD COLUMN IF NOT EXISTS refunded_amount_cents INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_currency_check'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_currency_check
      CHECK (currency IN ('BRL', 'USD')) NOT VALID;
  END IF;
END $$;

-- Uma sessão de checkout gera no máximo um pedido.
CREATE UNIQUE INDEX IF NOT EXISTS orders_stripe_session_unique
  ON public.orders (stripe_checkout_session_id)
  WHERE stripe_checkout_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS orders_currency_status_idx
  ON public.orders (currency, status, created_at DESC);

-- 2) Plano em dólar usa a coluna currency que já existe (v25).
--    Preço do plano USD fica em centavos para casar com o Stripe.
ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS price_cents INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'plans_currency_check'
  ) THEN
    ALTER TABLE public.plans
      ADD CONSTRAINT plans_currency_check
      CHECK (currency IN ('BRL', 'USD')) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'plans_usd_price_check'
  ) THEN
    ALTER TABLE public.plans
      ADD CONSTRAINT plans_usd_price_check
      CHECK (currency <> 'USD' OR (price_cents IS NOT NULL AND price_cents > 0))
      NOT VALID;
  END IF;
END $$;

-- 3) Eventos do Stripe, idempotência no mesmo padrão do Asaas.
CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'received',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  payload_sanitized JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;
-- Sem policy pública: só o servidor (service role) lê e escreve.

-- 4) Disputas, para alerta e acompanhamento.
CREATE TABLE IF NOT EXISTS public.stripe_disputes (
  dispute_id TEXT PRIMARY KEY,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  reason TEXT,
  status TEXT NOT NULL,
  evidence_due_by TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.stripe_disputes ENABLE ROW LEVEL SECURITY;
-- Sem policy pública: só o servidor (service role) lê e escreve.
