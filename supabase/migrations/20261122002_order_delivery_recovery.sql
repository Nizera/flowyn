ALTER TABLE public.orders
  ADD COLUMN delivery_state text CHECK (delivery_state IN ('pending', 'processing', 'completed')),
  ADD COLUMN delivery_claim_until timestamptz;

CREATE INDEX orders_incomplete_delivery_idx ON public.orders (updated_at)
  WHERE status = 'paid' AND delivery_state IN ('pending', 'processing');

CREATE FUNCTION public.grant_paid_order_access(
  p_order_id uuid, p_user_id uuid, p_email text
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_product_id uuid;
BEGIN
  SELECT product_id INTO v_product_id FROM public.orders
    WHERE id = p_order_id AND status = 'paid' FOR UPDATE;
  IF NOT FOUND OR v_product_id IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.student_access (
    user_id, product_id, order_id, access_email, granted_at
  ) VALUES (
    p_user_id, v_product_id, p_order_id, p_email, now()
  )
  ON CONFLICT (user_id, product_id) DO UPDATE SET
    order_id = EXCLUDED.order_id,
    access_email = EXCLUDED.access_email,
    granted_at = EXCLUDED.granted_at,
    revoked_at = NULL,
    revoked_reason = NULL;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.grant_paid_order_access(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_paid_order_access(uuid, uuid, text) TO service_role;
