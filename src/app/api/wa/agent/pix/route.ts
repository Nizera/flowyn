import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createCustomer, createPixPayment, getPixQrCode, normalizeAsaasError, onlyDigits } from '@/lib/asaas'
import { decryptApiKey } from '@/lib/encryption'
import { hashIdentifier } from '@/lib/hash'
import { getPlatformAccess } from '@/lib/platform-access'
import { isValidCpfCnpj, isValidEmail, isValidPhone } from '@/lib/validation'
import { createAdminClient } from '@/utils/supabase/admin'

// Endpoint for the external WhatsApp sales agent (Ceia de Casa, Evolution
// local). It reuses the normal checkout order flow so the existing Asaas
// webhook confirms the order, delivers the product and fires tracking.
// Protected by a dedicated shared secret (WA_AGENT_SECRET), never the
// producer's Asaas key. Price/product are resolved server-side from the
// configured plan; nothing about the amount comes from the caller.

const DEFAULT_PLAN_ID = 'afe9b4b0-6f23-4266-b1b1-6e3b22aeee6a' // Ceia de Casa checkout/plan
const PAID_STATUSES = new Set(['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'])
const FAILED_STATUSES = new Set(['REFUNDED', 'REFUND_REQUESTED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE', 'EXPIRED', 'OVERDUE', 'FAILED'])

type BumpRow = {
  id: string
  title: string
  description: string | null
  price: number
  original_price: number | null
  plan_ids: string[] | null
}

type PlanRow = {
  id: string
  name: string
  price: number
  billing_type: string
  product: { id: string; name: string; owner_id: string; is_public: boolean }
}

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store, private', Pragma: 'no-cache' } })
}

function isAuthorized(req: NextRequest): boolean {
  const expected = process.env.WA_AGENT_SECRET || ''
  const provided = req.headers.get('x-wa-agent-secret') || ''
  if (!expected || !provided) return false
  const a = createHash('sha256').update(provided).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

function maskEmail(email: string) {
  const [localPart, domain] = email.split('@')
  return localPart && domain ? `${localPart.charAt(0)}***@${domain}` : '***'
}

function firstName(name: string) {
  return name.split(/\s+/)[0] || 'Cliente'
}

function normalizePhone(raw: string) {
  let digits = onlyDigits(raw)
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2)
  }
  return digits
}

function sameWallet(left?: string | null, right?: string | null) {
  return Boolean(left && right && left.trim() === right.trim())
}

async function loadPlanAndAccount(supabase: ReturnType<typeof createAdminClient>) {
  const planId = process.env.WA_AGENT_PLAN_ID?.trim() || DEFAULT_PLAN_ID
  const { data: plan, error } = await supabase
    .from('plans')
    .select('id, name, price, billing_type, product:products(id, name, owner_id, is_public)')
    .eq('id', planId)
    .single<PlanRow>()
  if (error || !plan || !plan.product?.is_public || plan.billing_type === 'recurring') return null

  const producerAccess = await getPlatformAccess(plan.product.owner_id)
  if (!producerAccess.allowed) return null

  const { data: producerAccount } = await supabase
    .from('payment_accounts')
    .select('wallet_id, api_key, connection_mode')
    .eq('user_id', plan.product.owner_id)
    .eq('provider', 'asaas')
    .single()

  const isStandalone = producerAccount?.connection_mode === 'standalone'
  if (isStandalone ? !producerAccount?.api_key : !producerAccount?.wallet_id) return null

  const asaasApiKey = isStandalone ? decryptApiKey(producerAccount!.api_key!) : process.env.ASAAS_API_KEY
  if (!asaasApiKey) return null

  const mainWalletId = process.env.ASAAS_MAIN_WALLET_ID?.trim()
  const split = isStandalone || !mainWalletId || sameWallet(producerAccount?.wallet_id, mainWalletId)
    ? []
    : [{ walletId: producerAccount!.wallet_id!, percentualValue: 100 }]

  return { plan, asaasApiKey, split }
}

// Same bump availability rule as the normal checkout: bumps of the product
// whose plan_ids is empty or includes the plan.
async function loadAvailableBumps(supabase: ReturnType<typeof createAdminClient>, productId: string, planId: string): Promise<BumpRow[]> {
  const { data } = await supabase
    .from('product_order_bumps')
    .select('id, title, description, price, original_price, plan_ids')
    .eq('product_id', productId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
  return ((data ?? []) as BumpRow[]).filter(bump => {
    if (!bump.plan_ids || !Array.isArray(bump.plan_ids) || bump.plan_ids.length === 0) return true
    return bump.plan_ids.includes(planId)
  })
}

export async function POST(req: NextRequest) {
  if (!process.env.WA_AGENT_SECRET) return json({ error: 'Agente nao configurado.' }, 503)
  if (!isAuthorized(req)) return json({ error: 'Nao autorizado.' }, 401)

  const rawBody = await req.text()
  if (rawBody.length > 8_192) return json({ error: 'Requisicao invalida.' }, 413)
  let body: Record<string, unknown>
  try {
    body = JSON.parse(rawBody)
  } catch {
    return json({ error: 'JSON invalido.' }, 400)
  }

  const customerName = String(body.customer_name || '').trim()
  const customerEmail = String(body.customer_email || '').trim().toLowerCase()
  const customerDocument = onlyDigits(String(body.customer_document || ''))
  const customerPhone = normalizePhone(String(body.customer_phone || ''))
  const idempotencyKey = String(body.idempotency_key || '').trim()
  const selectedOrderBumpIds: string[] = Array.isArray(body.selected_order_bump_ids)
    ? [...new Set(body.selected_order_bump_ids.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 64))]
    : []
  if (body.selected_order_bump_ids !== undefined && !Array.isArray(body.selected_order_bump_ids)) {
    return json({ error: 'Order bumps invalidos.' }, 400)
  }
  if (selectedOrderBumpIds.length > 10) return json({ error: 'Order bumps invalidos.' }, 400)

  if (!customerName || customerName.length < 2 || customerName.length > 120) {
    return json({ error: 'Informe o nome do cliente.' }, 400)
  }
  if (!isValidEmail(customerEmail)) return json({ error: 'Informe um e-mail valido.' }, 400)
  if (!isValidCpfCnpj(customerDocument)) return json({ error: 'Informe um CPF valido.' }, 400)
  if (!isValidPhone(customerPhone)) return json({ error: 'Informe um telefone valido.' }, 400)
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    return json({ error: 'Chave de idempotencia invalida.' }, 400)
  }

  const supabase = createAdminClient()

  try {
    const loaded = await loadPlanAndAccount(supabase)
    if (!loaded) return json({ error: 'Checkout indisponivel.' }, 409)
    const { plan, asaasApiKey, split } = loaded
    const baseAmount = Number(Number(plan.price).toFixed(2))
    if (!Number.isFinite(baseAmount) || baseAmount < 5) return json({ error: 'Valor invalido.' }, 400)

    // Idempotency: same key returns the same charge instead of a new one.
    const { data: existing } = await supabase
      .from('orders')
      .select('id, status, asaas_payment_id, asaas_status, amount, includes_order_bump, order_bump_amount, tracking_params')
      .eq('plan_id', plan.id)
      .eq('tracking_params->>wa_agent_idempotency_key', idempotencyKey)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (existing) {
      const existingBumpIds: string[] = Array.isArray(existing.tracking_params?.order_bump_ids)
        ? existing.tracking_params.order_bump_ids.filter((id: unknown): id is string => typeof id === 'string')
        : []
      const sameBumps = existingBumpIds.length === selectedOrderBumpIds.length
        && existingBumpIds.every(id => selectedOrderBumpIds.includes(id))
      if (!sameBumps) {
        // Same idempotency key with a different bump selection: never create
        // a second charge; the caller must use a new key for a new selection.
        return json({ error: 'Chave de idempotencia ja usada com outra selecao de order bumps. Use uma nova chave.', order_id: existing.id, status: existing.asaas_status || existing.status, amount: existing.amount, order_bump_ids: existingBumpIds }, 409)
      }
      if (existing.status === 'paid' || PAID_STATUSES.has(existing.asaas_status || '')) {
        return json({ order_id: existing.id, payment_id: existing.asaas_payment_id, status: 'paid', paid: true, amount: existing.amount, idempotent: true })
      }
      if (existing.status === 'pending' && existing.asaas_payment_id && !FAILED_STATUSES.has(existing.asaas_status || '')) {
        const pixData = await getPixQrCode(existing.asaas_payment_id, asaasApiKey)
        return json({
          order_id: existing.id,
          payment_id: existing.asaas_payment_id,
          status: existing.asaas_status || 'PENDING',
          paid: false,
          amount: existing.amount,
          pix_copy_paste: pixData.payload,
          pix_qr_code: pixData.encodedImage,
          expires_at: pixData.expirationDate,
          idempotent: true,
        })
      }
      return json({ error: 'Cobrança anterior encerrada. Use uma nova chave.', order_id: existing.id, status: existing.asaas_status || existing.status }, 409)
    }

    // Validate selected bumps server-side exactly like the checkout: only
    // bumps of this product available for this plan, price from the database.
    let orderBumpAmount = 0
    const effectiveBumps: BumpRow[] = []
    if (selectedOrderBumpIds.length > 0) {
      const availableBumps = await loadAvailableBumps(supabase, plan.product.id, plan.id)
      for (const bumpId of selectedOrderBumpIds) {
        const bump = availableBumps.find(b => b.id === bumpId)
        if (!bump || !Number.isFinite(Number(bump.price)) || Number(bump.price) <= 0) {
          return json({ error: 'Order bump invalido para este produto.' }, 400)
        }
        orderBumpAmount += Number(bump.price)
        effectiveBumps.push(bump)
      }
      orderBumpAmount = Number(orderBumpAmount.toFixed(2))
    }
    const amount = Number((baseAmount + orderBumpAmount).toFixed(2))
    if (!Number.isFinite(amount) || amount < 5) return json({ error: 'Valor invalido.' }, 400)

    const { data: withinRateLimit, error: rateLimitError } = await supabase.rpc('consume_rate_limit', {
      requested_bucket: 'wa_agent_pix',
      requested_identifier_hash: await hashIdentifier(customerPhone),
      max_requests: 6,
      window_seconds: 3600,
    })
    if (rateLimitError) return json({ error: 'Servico temporariamente indisponivel.' }, 503)
    if (!withinRateLimit) return json({ error: 'Muitas cobrancas para este numero. Aguarde.' }, 429)

    const asaasCustomer = await createCustomer({
      name: customerName,
      cpfCnpj: customerDocument,
      email: customerEmail,
      mobilePhone: customerPhone,
      externalReference: customerEmail,
      notificationDisabled: true,
    }, asaasApiKey)

    const { data: order, error: orderError } = await supabase
      .from('orders')
      .insert({
        product_id: plan.product.id,
        plan_id: plan.id,
        affiliate_id: null,
        customer_name: firstName(customerName),
        customer_email: maskEmail(customerEmail),
        amount,
        commission_rate: 0,
        commission_amount: 0,
        producer_amount: amount,
        status: 'pending',
        asaas_customer_id: asaasCustomer.id,
        payment_provider: 'asaas',
        tracking_params: {
          wa_agent: 'ceia-whatsapp',
          wa_agent_idempotency_key: idempotencyKey,
          source: 'whatsapp_agent',
          ...(effectiveBumps.length > 0 ? { order_bump_ids: effectiveBumps.map(b => b.id) } : {}),
        },
        client_ip: null,
        user_agent: 'wa-agent',
        includes_order_bump: orderBumpAmount > 0,
        order_bump_amount: orderBumpAmount,
        billing_type: 'one_time',
      })
      .select('id')
      .single()

    if (orderError || !order) {
      console.error('[WA Agent Pix] Order insert failed:', orderError?.code)
      return json({ error: 'Erro ao registrar pedido.' }, 500)
    }

    const { error: privateError } = await supabase
      .from('order_customer_private')
      .insert({
        order_id: order.id,
        customer_name: customerName,
        customer_email: customerEmail,
        document_number: customerDocument,
        phone: customerPhone,
      })

    if (privateError) {
      await supabase.from('orders').delete().eq('id', order.id)
      return json({ error: 'Erro ao registrar os dados do pedido.' }, 500)
    }

    const payment = await createPixPayment({
      customer: asaasCustomer.id,
      billingType: 'PIX',
      value: amount,
      dueDate: new Date(Date.now() + 86400000).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }),
      description: `${plan.product.name} - ${plan.name}`,
      externalReference: order.id,
      ...(split.length > 0 ? { split } : {}),
    }, asaasApiKey)

    let pixCopyPaste = payment.pixKey ?? null
    let pixQrCode = payment.pixQrCode ?? null
    let expiresAt: string | null = null
    try {
      const pixData = await getPixQrCode(payment.id, asaasApiKey)
      pixCopyPaste = pixData.payload
      pixQrCode = pixData.encodedImage
      expiresAt = pixData.expirationDate
    } catch {
      if (!pixCopyPaste) throw new Error('pix_qrcode_unavailable')
    }

    await supabase
      .from('orders')
      .update({ asaas_payment_id: payment.id, asaas_status: payment.status, updated_at: new Date().toISOString() })
      .eq('id', order.id)

    return json({
      order_id: order.id,
      payment_id: payment.id,
      status: payment.status,
      paid: false,
      amount,
      base_amount: baseAmount,
      order_bump_amount: orderBumpAmount,
      order_bumps: effectiveBumps.map(b => ({ id: b.id, title: b.title, price: Number(b.price) })),
      pix_copy_paste: pixCopyPaste,
      pix_qr_code: pixQrCode,
      expires_at: expiresAt,
      invoice_url: payment.invoiceUrl ?? null,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[WA Agent Pix] Error:', message.slice(0, 200))
    if (message.toLowerCase().includes('unauthorized') || message.includes('ASAAS_API_KEY')) {
      return json({ error: 'Pagamento indisponivel no momento.' }, 503)
    }
    return json({ error: normalizeAsaasError(err) }, 502)
  }
}

export async function GET(req: NextRequest) {
  if (!process.env.WA_AGENT_SECRET) return json({ error: 'Agente nao configurado.' }, 503)
  if (!isAuthorized(req)) return json({ error: 'Nao autorizado.' }, 401)

  const supabase = createAdminClient()

  if (req.nextUrl.searchParams.get('bumps') === '1') {
    const loaded = await loadPlanAndAccount(supabase)
    if (!loaded) return json({ error: 'Checkout indisponivel.' }, 409)
    const { plan } = loaded
    const bumps = await loadAvailableBumps(supabase, plan.product.id, plan.id)
    return json({
      product_name: plan.product.name,
      plan_name: plan.name,
      base_amount: Number(Number(plan.price).toFixed(2)),
      order_bumps: bumps.map(b => ({
        id: b.id,
        title: b.title,
        description: b.description || '',
        price: Number(b.price),
        original_price: b.original_price ? Number(b.original_price) : null,
      })),
    })
  }

  const orderId = req.nextUrl.searchParams.get('order_id') || ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
    return json({ error: 'Pedido invalido.' }, 400)
  }

  const { data: order } = await supabase
    .from('orders')
    .select('id, status, asaas_status, asaas_payment_id, amount, includes_order_bump, order_bump_amount, created_at, updated_at')
    .eq('id', orderId)
    .eq('tracking_params->>wa_agent', 'ceia-whatsapp')
    .maybeSingle()

  if (!order) return json({ error: 'Pedido nao encontrado.' }, 404)

  const paid = order.status === 'paid' || PAID_STATUSES.has(order.asaas_status || '')
  const failed = FAILED_STATUSES.has(order.asaas_status || '') || ['cancelled', 'refunded', 'expired'].includes(order.status || '')
  return json({
    order_id: order.id,
    payment_id: order.asaas_payment_id,
    status: paid ? 'paid' : failed ? 'failed' : 'pending',
    asaas_status: order.asaas_status,
    paid,
    amount: order.amount,
    includes_order_bump: Boolean(order.includes_order_bump),
    order_bump_amount: Number(order.order_bump_amount || 0),
    created_at: order.created_at,
    updated_at: order.updated_at,
  })
}
