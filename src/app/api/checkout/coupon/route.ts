import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { verifyOrigin } from '@/lib/csrf'
import { getClientIp } from '@/lib/client-ip'
import { hashIdentifier } from '@/lib/hash'
import { resolveCoupon } from '@/lib/coupon-checkout'

// Prévia do cupom no checkout: valida no servidor e devolve o desconto.
// Mensagem genérica para qualquer inválido (não vaza existência/escopo).
// A cobrança recalcula tudo de novo; esta prévia nunca decide preço.

export async function POST(req: NextRequest) {
  const csrfError = verifyOrigin(req)
  if (csrfError) return csrfError

  const rawBody = await req.text()
  if (rawBody.length > 4_096) {
    return NextResponse.json({ valid: false }, { status: 413 })
  }
  let body: Record<string, unknown>
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ valid: false }, { status: 400 })
  }

  const planId = String(body.plan_id || '')
  if (!planId) return NextResponse.json({ valid: false }, { status: 400 })

  const supabase = createAdminClient()
  const { data: withinRateLimit, error: rateLimitError } = await supabase.rpc('consume_rate_limit', {
    requested_bucket: 'checkout-coupon',
    requested_identifier_hash: await hashIdentifier(getClientIp(req)),
    max_requests: 20,
    window_seconds: 60,
  })
  if (rateLimitError || !withinRateLimit) {
    return NextResponse.json({ valid: false }, { status: 429 })
  }

  const { data: plan } = await supabase
    .from('plans')
    .select('id, price, billing_type, product:products(id, owner_id, is_public)')
    .eq('id', planId)
    .single()
  const product = plan?.product as { id: string; owner_id: string; is_public: boolean } | undefined
  if (!plan || !product?.is_public) {
    return NextResponse.json({ valid: false })
  }

  const selectedBumpIds: string[] = Array.isArray(body.selected_order_bump_ids)
    ? body.selected_order_bump_ids.filter((id: unknown): id is string => typeof id === 'string')
    : []
  let bumpAmount = 0
  if (selectedBumpIds.length > 0) {
    const { data: bumps } = await supabase
      .from('product_order_bumps')
      .select('id, price, plan_ids')
      .eq('product_id', product.id)
      .in('id', selectedBumpIds)
    for (const bump of bumps ?? []) {
      if (!bump.plan_ids || !Array.isArray(bump.plan_ids) || bump.plan_ids.length === 0 || bump.plan_ids.includes(plan.id)) {
        bumpAmount += Number(bump.price)
      }
    }
  }
  const subtotal = Number((Number(plan.price) + bumpAmount).toFixed(2))

  const resolved = await resolveCoupon(supabase, {
    rawCode: body.coupon_code,
    productId: product.id,
    productOwnerId: product.owner_id,
    planId: plan.id,
    planBillingType: plan.billing_type,
    subtotal,
  })
  if (!resolved) {
    return NextResponse.json({ valid: false, message: 'Cupom inválido ou expirado.' })
  }

  return NextResponse.json({
    valid: true,
    code: resolved.coupon.code,
    discount_amount: resolved.discountAmount,
    total_amount: Number((subtotal - resolved.discountAmount).toFixed(2)),
  })
}
