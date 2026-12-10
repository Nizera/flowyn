// Cupom de desconto do checkout: regras puras (sem banco), testáveis.
// O servidor é a única fonte de verdade do preço: o navegador só manda o
// código, nunca o valor do desconto.

export const MIN_CHARGE_AMOUNT = 5

export type CouponDiscountType = 'percent' | 'fixed'

export interface CouponRecord {
  id: string
  product_id: string
  code: string
  discount_type: CouponDiscountType
  discount_value: number
  plan_ids: string[] | null
  expires_at: string | null
  max_uses: number | null
  is_active: boolean
}

export function normalizeCouponCode(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().toUpperCase().slice(0, 40)
}

export function isValidCouponCode(code: string): boolean {
  return /^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)
}

/**
 * Cupom pré-aplicado via link (ex.: checkout?cupom=CEIA990, enviado no
 * WhatsApp para lead qualificado). Aceita `cupom` ou `coupon`; devolve o
 * código normalizado somente se o formato for válido. A validade real
 * (existência, expiração, escopo, limite) continua sendo do servidor.
 */
export function couponCodeFromSearch(search: string): string {
  const params = new URLSearchParams(search)
  const raw = params.get('cupom') || params.get('coupon')
  if (!raw) return ''
  const code = normalizeCouponCode(raw)
  return isValidCouponCode(code) ? code : ''
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

/**
 * Desconto sobre o subtotal (produto + order bumps aceitos), com teto para
 * o total nunca ficar abaixo do mínimo da Asaas (R$ 5) nem negativo.
 */
export function computeCouponDiscount(
  coupon: Pick<CouponRecord, 'discount_type' | 'discount_value'>,
  subtotal: number,
): number {
  if (!Number.isFinite(subtotal) || subtotal <= MIN_CHARGE_AMOUNT) return 0
  const value = Number(coupon.discount_value)
  if (!Number.isFinite(value) || value <= 0) return 0
  const raw = coupon.discount_type === 'percent'
    ? subtotal * Math.min(value, 100) / 100
    : value
  const capped = Math.min(raw, subtotal - MIN_CHARGE_AMOUNT)
  return Math.max(0, round2(capped))
}

export type CouponRejection =
  | 'invalid_code'
  | 'not_found'
  | 'inactive'
  | 'expired'
  | 'wrong_product'
  | 'wrong_plan'
  | 'recurring_plan'
  | 'limit_reached'

/**
 * Valida escopo/validade do cupom para um plano. `confirmedOrReservedUses`
 * é a contagem atual (pagos + reservas vigentes); a trava atômica contra
 * concorrência é a reserva no banco, esta checagem é a prévia.
 */
export function validateCouponForPlan(
  coupon: CouponRecord | null,
  args: {
    productId: string
    planId: string
    planBillingType: string
    confirmedOrReservedUses: number
    now?: Date
  },
): { ok: true } | { ok: false; reason: CouponRejection } {
  if (!coupon) return { ok: false, reason: 'not_found' }
  if (coupon.product_id !== args.productId) return { ok: false, reason: 'wrong_product' }
  if (!coupon.is_active) return { ok: false, reason: 'inactive' }
  if (coupon.expires_at && new Date(coupon.expires_at).getTime() <= (args.now ?? new Date()).getTime()) {
    return { ok: false, reason: 'expired' }
  }
  if (coupon.plan_ids && coupon.plan_ids.length > 0 && !coupon.plan_ids.includes(args.planId)) {
    return { ok: false, reason: 'wrong_plan' }
  }
  // Cupom vale para compra avulsa; assinatura recorrente ficaria com o
  // desconto para sempre, o que não é a intenção do empurrãozinho.
  if (args.planBillingType === 'recurring') return { ok: false, reason: 'recurring_plan' }
  if (coupon.max_uses !== null && args.confirmedOrReservedUses >= coupon.max_uses) {
    return { ok: false, reason: 'limit_reached' }
  }
  return { ok: true }
}
