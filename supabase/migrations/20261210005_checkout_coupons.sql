-- Cupom de desconto no checkout (percentual ou valor fixo, por produto/plano,
-- validade e limite de usos opcionais). Código tolera a ausência desta
-- migration: sem as tabelas, cupom é inválido e a venda segue sem desconto.

CREATE TABLE IF NOT EXISTS public.product_coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL,
  code TEXT NOT NULL,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value NUMERIC NOT NULL CHECK (discount_value > 0),
  plan_ids UUID[],
  expires_at TIMESTAMPTZ,
  max_uses INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT product_coupons_percent_range
    CHECK (discount_type <> 'percent' OR discount_value <= 100)
);

CREATE UNIQUE INDEX IF NOT EXISTS product_coupons_product_code_uidx
  ON public.product_coupons (product_id, upper(code));
CREATE INDEX IF NOT EXISTS product_coupons_owner_idx
  ON public.product_coupons (owner_id);

ALTER TABLE public.product_coupons ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_coupons FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_coupons TO authenticated;

DROP POLICY IF EXISTS "Producers manage own coupons" ON public.product_coupons;
CREATE POLICY "Producers manage own coupons" ON public.product_coupons
  FOR ALL TO authenticated
  USING (
    owner_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.products p
                WHERE p.id = product_coupons.product_id AND p.owner_id = auth.uid())
  )
  WITH CHECK (
    owner_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.products p
                WHERE p.id = product_coupons.product_id AND p.owner_id = auth.uid())
  );

-- Reserva de uso: segura o limite contra concorrência enquanto o pagamento
-- está pendente e expira sozinha (Pix não trava o cupom para sempre).
-- Uso definitivo = status 'confirmed' (pagamento confirmado).
CREATE TABLE IF NOT EXISTS public.coupon_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id UUID NOT NULL REFERENCES public.product_coupons(id) ON DELETE CASCADE,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'confirmed', 'released')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS coupon_reservations_coupon_idx
  ON public.coupon_reservations (coupon_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS coupon_reservations_order_uidx
  ON public.coupon_reservations (order_id) WHERE order_id IS NOT NULL;

ALTER TABLE public.coupon_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.coupon_reservations FROM anon;
REVOKE ALL ON public.coupon_reservations FROM authenticated;

-- Claim atômico: trava a linha do cupom, revalida ativo/validade/limite e
-- insere a reserva. Retorna o id da reserva ou NULL se não puder usar.
CREATE OR REPLACE FUNCTION public.claim_coupon_reservation(
  p_coupon_id UUID,
  p_expires_at TIMESTAMPTZ
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_coupon public.product_coupons%ROWTYPE;
  v_uses INTEGER;
  v_reservation_id UUID;
BEGIN
  SELECT * INTO v_coupon
  FROM public.product_coupons
  WHERE id = p_coupon_id
  FOR UPDATE;

  IF NOT FOUND OR NOT v_coupon.is_active THEN
    RETURN NULL;
  END IF;

  IF v_coupon.expires_at IS NOT NULL AND v_coupon.expires_at <= now() THEN
    RETURN NULL;
  END IF;

  IF v_coupon.max_uses IS NOT NULL THEN
    SELECT count(*) INTO v_uses
    FROM public.coupon_reservations
    WHERE coupon_id = p_coupon_id
      AND (status = 'confirmed'
           OR (status = 'reserved' AND expires_at > now()));
    IF v_uses >= v_coupon.max_uses THEN
      RETURN NULL;
    END IF;
  END IF;

  INSERT INTO public.coupon_reservations (coupon_id, expires_at)
  VALUES (p_coupon_id, p_expires_at)
  RETURNING id INTO v_reservation_id;

  RETURN v_reservation_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_coupon_reservation(UUID, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_coupon_reservation(UUID, TIMESTAMPTZ) FROM anon;
REVOKE ALL ON FUNCTION public.claim_coupon_reservation(UUID, TIMESTAMPTZ) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.claim_coupon_reservation(UUID, TIMESTAMPTZ) TO service_role;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS coupon_id UUID REFERENCES public.product_coupons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS coupon_code TEXT,
  ADD COLUMN IF NOT EXISTS coupon_discount_amount NUMERIC NOT NULL DEFAULT 0;
