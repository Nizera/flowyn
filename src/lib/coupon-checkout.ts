import {
  computeCouponDiscount,
  isValidCouponCode,
  normalizeCouponCode,
  validateCouponForPlan,
  type CouponRecord,
} from '@/lib/coupons'

// Acesso ao banco dos cupons (admin client). Tolerante à ausência da
// migration: sem as tabelas, todo cupom é "inválido" e a venda segue
// sem desconto — cupom nunca bloqueia a compra.

import type { SupabaseClient } from '@supabase/supabase-js'

type AdminClient = SupabaseClient

export interface ResolvedCoupon {
  coupon: CouponRecord
  discountAmount: number
}

async function countCouponUses(supabase: AdminClient, couponId: string): Promise<number> {
  const { data, error } = await supabase
    .from('coupon_reservations')
    .select('id, status, expires_at')
    .eq('coupon_id', couponId)
    .or(`status.eq.confirmed,and(status.eq.reserved,expires_at.gt.${new Date().toISOString()})`)
  if (error || !Array.isArray(data)) return 0
  const now = Date.now()
  return data.filter((row: { status: string; expires_at: string }) =>
    row.status === 'confirmed'
    || (row.status === 'reserved' && new Date(row.expires_at).getTime() > now),
  ).length
}

export async function resolveCoupon(
  supabase: AdminClient,
  args: {
    rawCode: unknown
    productId: string
    productOwnerId: string
    planId: string
    planBillingType: string
    subtotal: number
  },
): Promise<ResolvedCoupon | null> {
  const code = normalizeCouponCode(args.rawCode)
  if (!code || !isValidCouponCode(code)) return null

  const { data, error } = await supabase
    .from('product_coupons')
    .select('id, product_id, owner_id, code, discount_type, discount_value, plan_ids, expires_at, max_uses, is_active')
    .eq('product_id', args.productId)
    .eq('code', code)
    .maybeSingle()
  if (error || !data) return null

  const coupon = data as CouponRecord & { owner_id: string }
  if (coupon.owner_id !== args.productOwnerId) return null
  const uses = coupon.max_uses !== null ? await countCouponUses(supabase, coupon.id) : 0
  const validation = validateCouponForPlan(coupon, {
    productId: args.productId,
    planId: args.planId,
    planBillingType: args.planBillingType,
    confirmedOrReservedUses: uses,
  })
  if (!validation.ok) return null

  const discountAmount = computeCouponDiscount(coupon, args.subtotal)
  if (discountAmount <= 0) return null
  return { coupon, discountAmount }
}

/**
 * Reserva atômica de um uso (trava o limite contra concorrência).
 * Retorna o id da reserva ou null se o limite estourou / tabela ausente.
 * A reserva expira: Pix pendente não trava o cupom para sempre.
 */
export async function claimCouponReservation(
  supabase: AdminClient,
  couponId: string,
  expiresAt: Date,
): Promise<string | null> {
  const { data, error } = await supabase.rpc('claim_coupon_reservation', {
    p_coupon_id: couponId,
    p_expires_at: expiresAt.toISOString(),
  })
  if (error || typeof data !== 'string' || !data) return null
  return data
}

export async function attachCouponReservation(
  supabase: AdminClient,
  reservationId: string,
  orderId: string,
): Promise<void> {
  const { error } = await supabase
    .from('coupon_reservations')
    .update({ order_id: orderId })
    .eq('id', reservationId)
  if (error) console.error('[Coupon] Failed to attach reservation to order.')
}

export async function releaseCouponReservation(
  supabase: AdminClient,
  reservationId: string,
): Promise<void> {
  await supabase
    .from('coupon_reservations')
    .update({ status: 'released' })
    .eq('id', reservationId)
    .eq('status', 'reserved')
}

/** Pagamento confirmado: a reserva vira uso definitivo (idempotente). */
export async function confirmCouponReservationForOrder(
  supabase: AdminClient,
  orderId: string,
): Promise<void> {
  const { error } = await supabase
    .from('coupon_reservations')
    .update({ status: 'confirmed' })
    .eq('order_id', orderId)
    .eq('status', 'reserved')
  if (error) console.error('[Coupon] Failed to confirm reservation for paid order.')
}
