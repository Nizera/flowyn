-- Read-only: identify paid orders whose delivery predates tracking.
-- Access is evidence for member-area products only. Missing access is not
-- proof of failed delivery for products delivered by link or email.
SELECT
  o.id AS order_id,
  o.paid_at,
  p.product_type,
  p.delivery_type,
  EXISTS (
    SELECT 1 FROM public.student_access a
    WHERE a.order_id = o.id AND a.revoked_at IS NULL
  ) AS has_active_access_linked_to_order
FROM public.orders o
LEFT JOIN public.products p ON p.id = o.product_id
WHERE o.status = 'paid' AND o.delivery_state IS NULL
ORDER BY o.paid_at NULLS LAST, o.id;
