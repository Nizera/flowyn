import { NextRequest, NextResponse } from 'next/server'
import { createCreditCardPayment, createCreditCardInstallment, createCreditCardSubscription, createCustomer, createPixAutomaticAuthorization, createPixPayment, getPixQrCode, normalizeAsaasError, onlyDigits, type SubscriptionCycle } from '@/lib/asaas'
import { fulfillPaidOrder } from '@/lib/order-fulfillment'
import { getPlatformAccess } from '@/lib/platform-access'
import { createAdminClient } from '@/utils/supabase/admin'
import { isValidCardExpiry, isValidCardNumber, isValidCpfCnpj, isValidEmail, isValidPhone, isValidCvv, isValidPostalCode } from '@/lib/validation'
import { hashIdentifier } from '@/lib/hash'
import { decryptApiKey } from '@/lib/encryption'
import { getClientIp } from '@/lib/client-ip'
import { registerWaOrderNotice } from '@/lib/wa-order-notices'
import { verifyOrigin } from '@/lib/csrf'
import { sanitizeTrackingParams } from '@/lib/tracking-params'
import { attachCouponReservation, claimCouponReservation, releaseCouponReservation, resolveCoupon } from '@/lib/coupon-checkout'

type PlanProduct = {
  id: string
  name: string
  owner_id: string
  is_public: boolean
}

type PlanRow = {
  id: string
  name: string
  price: number
  currency: string | null
  billing_type: string
  billing_cycle: string | null
  product: PlanProduct
}

const PAID_STATUSES = new Set(['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'])

function today() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
}

function maskEmail(email: string) {
  const [localPart, domain] = email.split('@')
  return localPart && domain ? `${localPart.charAt(0)}***@${domain}` : '***'
}

function firstName(name: string) {
  return name.split(/\s+/)[0] || 'Cliente'
}

function sameWallet(left?: string | null, right?: string | null) {
  return Boolean(left && right && left.trim() === right.trim())
}

export async function POST(req: NextRequest) {
  const csrfError = verifyOrigin(req)
  if (csrfError) return csrfError

  const rawBody = await req.text()
  if (rawBody.length > 16_384) {
    return NextResponse.json({ error: 'Requisição inválida.' }, { status: 413 })
  }
  let body: Record<string, unknown>
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 })
  }

  let step = 'init'
  let couponReservationId: string | null = null
  let couponPaymentCreated = false
  let couponSupabase: ReturnType<typeof createAdminClient> | null = null

  try {
    const supabase = createAdminClient()
    couponSupabase = supabase
    const clientIp = getClientIp(req)
    const userAgent = req.headers.get('user-agent') || 'Unknown'
    const { data: withinRateLimit, error: rateLimitError } = await supabase.rpc('consume_rate_limit', {
      requested_bucket: 'checkout',
      requested_identifier_hash: await hashIdentifier(clientIp),
      max_requests: 12,
      window_seconds: 60,
    })

    if (rateLimitError) {
      console.error('[Asaas Checkout] Rate limiter unavailable.')
      return NextResponse.json({ error: 'Checkout temporariamente indisponivel.' }, { status: 503 })
    }

    if (!withinRateLimit) {
      return NextResponse.json({ error: 'Muitas tentativas. Aguarde um minuto e tente novamente.' }, { status: 429 })
    }

    step = 'validate'

    const planId = String(body.plan_id || '')
    const customerName = String(body.customer_name || '').trim()
    const customerEmail = String(body.customer_email || '').trim()
    const customerDocument = onlyDigits(String(body.customer_document || ''))
    const customerPhone = onlyDigits(String(body.customer_phone || ''))
    const addOrderBump = Boolean(body.add_order_bump)
    const selectedOrderBumpIds: string[] = Array.isArray(body.selected_order_bump_ids)
      ? body.selected_order_bump_ids.filter((id: unknown): id is string => typeof id === 'string')
      : []
    const billingType = String(body.billing_type || 'CREDIT_CARD')
    // Tracking nunca bloqueia a compra: allowlist descarta chaves
    // desconhecidas (ex.: ctwa_clid forjado pelo web) e trunca valores.
    const trackingParams = sanitizeTrackingParams(body.tracking_params)

    if (billingType !== 'PIX' && billingType !== 'CREDIT_CARD') {
      return NextResponse.json({ error: 'Forma de pagamento invalida.' }, { status: 400 })
    }

    if (!planId || !customerName || !customerEmail || !customerDocument || (billingType === 'CREDIT_CARD' && !customerPhone)) {
      return NextResponse.json({ error: billingType === 'CREDIT_CARD' ? 'Preencha nome, e-mail, CPF/CNPJ e telefone.' : 'Preencha nome, e-mail e CPF/CNPJ.' }, { status: 400 })
    }

    if (!isValidEmail(customerEmail) || !isValidCpfCnpj(customerDocument) || (customerPhone && !isValidPhone(customerPhone))) {
      return NextResponse.json({ error: 'Informe um e-mail, CPF/CNPJ e telefone válidos.' }, { status: 400 })
    }

    // Idempotency: check for existing pending order from same customer/plan in last 5 min
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    const { data: existingPending } = await supabase
      .from('orders')
      .select('id, asaas_payment_id, asaas_status, pix_authorization_id')
      .eq('plan_id', planId)
      .eq('status', 'pending')
      .eq('customer_email', maskEmail(customerEmail))
      .gte('created_at', fiveMinutesAgo)
      .maybeSingle()

    if (existingPending?.asaas_payment_id) {
      // Return existing pending payment instead of creating a new one
      return NextResponse.json({
        success: false,
        status: 'PENDING',
        order_id: existingPending.id,
        payment_id: existingPending.asaas_payment_id,
        message: 'Você já tem um pagamento em andamento.',
      })
    }

    const cardNumber = onlyDigits(String((body.card as Record<string, unknown> | undefined)?.number || ''))
    const cardCcv = onlyDigits(String((body.card as Record<string, unknown> | undefined)?.ccv || ''))
    const cardHolderName = String((body.card as Record<string, unknown> | undefined)?.holderName || '').trim()
    const cardExpiryMonth = String((body.card as Record<string, unknown> | undefined)?.expiryMonth || '').padStart(2, '0')
    const cardExpiryYear = String((body.card as Record<string, unknown> | undefined)?.expiryYear || '')
    const holderPostalCode = onlyDigits(String((body.holder as Record<string, unknown> | undefined)?.postalCode || ''))
    const holderAddressNumber = String((body.holder as Record<string, unknown> | undefined)?.addressNumber || '').trim()

    if (billingType === 'CREDIT_CARD') {
      if (!isValidCardNumber(cardNumber) || !isValidCvv(cardCcv) || !isValidCardExpiry(cardExpiryMonth, cardExpiryYear) || !cardHolderName) {
        return NextResponse.json({ error: 'Confira os dados do cartão.' }, { status: 400 })
      }

      if (!isValidPostalCode(holderPostalCode) || !holderAddressNumber) {
        return NextResponse.json({ error: 'Informe o CEP e o número do endereço do titular do cartão.' }, { status: 400 })
      }
    }

    const { data: plan, error: planError } = await supabase
      .from('plans')
      .select(`
        *,
        product:products(
          id, name, owner_id, is_public
        )
      `)
      .eq('id', planId)
      .single<PlanRow>()

    if (planError || !plan) {
      return NextResponse.json({ error: 'Plano nao encontrado.' }, { status: 404 })
    }

    const product = plan.product

    // A moeda escolhe o provedor: plano em dólar cobra pelo Stripe,
    // nunca pelo Asaas em real.
    if (plan.currency === 'USD') {
      return NextResponse.json({ error: 'Checkout indisponivel para este plano.' }, { status: 404 })
    }

    if (plan.billing_type === 'recurring' && !customerPhone) {
      return NextResponse.json({ error: 'Informe o telefone para assinaturas.' }, { status: 400 })
    }
    if (!product.is_public) {
      return NextResponse.json({ error: 'Checkout indisponivel.' }, { status: 404 })
    }

    const producerAccess = await getPlatformAccess(product.owner_id)
    if (!producerAccess.allowed) {
      return NextResponse.json({ error: 'Checkout indisponivel. Produtor precisa regularizar a assinatura Flowyn Pro.' }, { status: 402 })
    }

    const { data: producerAccount } = await supabase
      .from('payment_accounts')
      .select('wallet_id, api_key, connection_mode')
      .eq('user_id', product.owner_id)
      .eq('provider', 'asaas')
      .single()

    const isStandalone = producerAccount?.connection_mode === 'standalone'

    if (isStandalone) {
      if (!producerAccount?.api_key) {
        return NextResponse.json({ error: 'Produtor ainda nao conectou a conta Asaas.' }, { status: 409 })
      }
    } else {
      if (!producerAccount?.wallet_id) {
        return NextResponse.json({ error: 'Produtor ainda nao conectou a carteira Asaas.' }, { status: 409 })
      }
    }

    let orderBumpAmount = 0
    const effectiveBumpIds: string[] = []

    if (selectedOrderBumpIds.length > 0) {
      const { data: selectedBumps } = await supabase
        .from('product_order_bumps')
        .select('id, price, plan_ids')
        .eq('product_id', product.id)
        .in('id', selectedOrderBumpIds)

      const validBumps = (selectedBumps ?? []).filter(bump => {
        if (!bump.plan_ids || !Array.isArray(bump.plan_ids) || bump.plan_ids.length === 0) return true
        return bump.plan_ids.includes(plan.id)
      })

      for (const bump of validBumps) {
        orderBumpAmount += Number(bump.price)
        effectiveBumpIds.push(bump.id)
      }
    } else if (addOrderBump) {
      const { data: allBumps } = await supabase
        .from('product_order_bumps')
        .select('id, price, plan_ids')
        .eq('product_id', product.id)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true })

      const bumps = (allBumps ?? []).filter(bump => {
        if (!bump.plan_ids || !Array.isArray(bump.plan_ids) || bump.plan_ids.length === 0) return true
        return bump.plan_ids.includes(plan.id)
      })

      if (bumps.length > 0) {
        orderBumpAmount = Number(bumps[0].price)
        effectiveBumpIds.push(bumps[0].id)
      }
    }
    const subtotalAmount = Number((Number(plan.price) + orderBumpAmount).toFixed(2))

    // Cupom: desconto sobre o subtotal (produto + bumps), validado e
    // reservado no servidor. Inválido = venda segue sem desconto.
    const resolvedCoupon = body.coupon_code
      ? await resolveCoupon(supabase, {
          rawCode: body.coupon_code,
          productId: product.id,
          productOwnerId: product.owner_id,
          planId: plan.id,
          planBillingType: plan.billing_type,
          subtotal: subtotalAmount,
        })
      : null
    if (resolvedCoupon) {
      const reservationHours = billingType === 'PIX' ? 25 : 2
      couponReservationId = await claimCouponReservation(
        supabase,
        resolvedCoupon.coupon.id,
        new Date(Date.now() + reservationHours * 60 * 60 * 1000),
      )
      if (!couponReservationId) {
        return NextResponse.json({ error: 'Este cupom acabou de esgotar. Tente finalizar sem o cupom.' }, { status: 409 })
      }
    }
    const couponDiscountAmount = resolvedCoupon?.discountAmount ?? 0
    const totalAmount = Number((subtotalAmount - couponDiscountAmount).toFixed(2))

    if (!Number.isFinite(Number(plan.price)) || Number(plan.price) < 5 || !Number.isFinite(totalAmount) || totalAmount < 5) {
      if (couponReservationId) await releaseCouponReservation(supabase, couponReservationId)
      return NextResponse.json({ error: 'O valor minimo e de R$ 5,00.' }, { status: 400 })
    }

    step = 'create_asaas_customer'

    const customerPayload = {
      name: customerName,
      cpfCnpj: customerDocument,
      email: customerEmail,
      mobilePhone: customerPhone || undefined,
      externalReference: customerEmail,
      notificationDisabled: true,
    }

    const asaasApiKey = isStandalone ? decryptApiKey(producerAccount!.api_key!) : process.env.ASAAS_API_KEY
    if (!asaasApiKey) {
      if (couponReservationId) await releaseCouponReservation(supabase, couponReservationId)
      console.error('[Asaas Checkout] No API key available.')
      return NextResponse.json({ error: 'Pagamento indisponível no momento.' }, { status: 503 })
    }

    const asaasCustomer = await createCustomer(customerPayload, asaasApiKey)

    const { data: order, error: orderError } = await supabase
      .from('orders')
      .insert({
        product_id: product.id,
        plan_id: plan.id,
        affiliate_id: null,
        customer_name: firstName(customerName),
        customer_email: maskEmail(customerEmail),
        amount: totalAmount,
        commission_rate: 0,
        commission_amount: 0,
        producer_amount: totalAmount,
        status: 'pending',
        asaas_customer_id: asaasCustomer.id,
        payment_provider: 'asaas',
        tracking_params: (trackingParams && Object.keys(trackingParams).length > 0) || effectiveBumpIds.length > 0
          ? { ...(trackingParams || {}), ...(effectiveBumpIds.length > 0 ? { order_bump_ids: effectiveBumpIds } : {}) }
          : null,
        client_ip: clientIp,
        user_agent: userAgent,
        includes_order_bump: orderBumpAmount > 0,
        order_bump_amount: orderBumpAmount,
        billing_type: plan.billing_type === 'recurring' ? 'recurring' : 'one_time',
        // Colunas do cupom só quando há cupom válido (pós-migration);
        // sem cupom o insert é idêntico ao anterior.
        ...(resolvedCoupon
          ? {
              coupon_id: resolvedCoupon.coupon.id,
              coupon_code: resolvedCoupon.coupon.code,
              coupon_discount_amount: couponDiscountAmount,
            }
          : {}),
      })
      .select('id')
      .single()

    if (orderError || !order) {
      if (couponReservationId) await releaseCouponReservation(supabase, couponReservationId)
      console.error('[Asaas Checkout] Order insert failed:', JSON.stringify({ code: orderError?.code, message: orderError?.message, details: orderError?.details, hint: orderError?.hint }))
      return NextResponse.json({ error: 'Erro ao registrar pedido.' }, { status: 500 })
    }

    if (couponReservationId) {
      await attachCouponReservation(supabase, couponReservationId, order.id)
    }

    const { error: privateCustomerError } = await supabase
      .from('order_customer_private')
      .insert({
        order_id: order.id,
        customer_name: customerName,
        customer_email: customerEmail,
        document_number: customerDocument,
        phone: customerPhone || null,
      })

    if (privateCustomerError) {
      console.error('[Asaas Checkout] Private customer insert failed:', JSON.stringify({ code: privateCustomerError?.code, message: privateCustomerError?.message, details: privateCustomerError?.details }))
      if (couponReservationId) await releaseCouponReservation(supabase, couponReservationId)
      await supabase.from('orders').delete().eq('id', order.id)
      return NextResponse.json({ error: 'Erro ao registrar os dados do pedido.' }, { status: 500 })
    }

    const mainWalletId = process.env.ASAAS_MAIN_WALLET_ID?.trim()
    const split = isStandalone
      ? []
      : (() => {
          const producerUsesMainWallet = !mainWalletId || sameWallet(producerAccount?.wallet_id, mainWalletId)
          return producerUsesMainWallet ? [] : [{ walletId: producerAccount!.wallet_id!, percentualValue: 100 }]
        })()

    if (billingType === 'PIX' && plan.billing_type !== 'recurring' && body.wa_checkout_ref && customerPhone) {
      try {
        await registerWaOrderNotice(supabase, body.wa_checkout_ref, order.id, plan.id, product.owner_id, customerPhone)
      } catch (error) {
        console.error('[WA Checkout] Could not link order to WhatsApp:', order.id)
      }
    }

    step = 'pix_payment'

    if (billingType === 'PIX') {
      if (plan.billing_type === 'recurring') {
        const planCycle = (plan.billing_cycle || 'MONTHLY') as 'MONTHLY' | 'QUARTERLY' | 'SEMIANNUALLY' | 'ANNUALLY'
      couponPaymentCreated = true
      const authorization = await createPixAutomaticAuthorization({
          customerId: asaasCustomer.id,
          frequency: planCycle,
          contractId: order.id,
          startDate: today(),
          value: totalAmount,
          description: `${product.name} - ${plan.name}`,
          immediateQrCode: {
            paymentCreationMode: 'SUBSCRIPTION',
            minLimitValue: totalAmount,
          },
        }, asaasApiKey)

        const pixQrCode = authorization.immediateQrCode?.encodedImage ?? null
        const pixKey = authorization.immediateQrCode?.payload ?? null

        await supabase
          .from('orders')
          .update({
            pix_authorization_id: authorization.id,
            asaas_status: authorization.status,
            updated_at: new Date().toISOString(),
          })
          .eq('id', order.id)

        await supabase
          .from('pix_automatic_authorizations')
          .upsert({
            authorization_id: authorization.id,
            customer_id: authorization.customerId,
            order_id: order.id,
            product_id: product.id,
            buyer_email: customerEmail,
            buyer_name: customerName,
            status: authorization.status,
            frequency: planCycle,
            value: totalAmount,
            start_date: today(),
            asaas_account_id: product.owner_id,
          }, { onConflict: 'authorization_id' })

        return NextResponse.json({
          success: false,
          order_id: order.id,
          payment_id: authorization.id,
          status: authorization.status,
          pixQrCode,
          pixKey,
          recurring: true,
          invoice_url: null,
        })
      }

      couponPaymentCreated = true
      const payment = await createPixPayment({
        customer: asaasCustomer.id,
        billingType: 'PIX',
        value: totalAmount,
        dueDate: new Date(Date.now() + 86400000).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }),
        description: `${product.name} - ${plan.name}`,
        externalReference: order.id,
        remoteIp: clientIp,
        ...(split.length > 0 ? { split } : {}),
      }, asaasApiKey)

      let pixQrCode = payment.pixQrCode ?? null
      let pixKey = payment.pixKey ?? null

      if (!pixQrCode || !pixKey) {
        step = 'pix_qrcode_fallback'
        try {
          const pixData = await getPixQrCode(payment.id, asaasApiKey)
          pixQrCode = pixData.encodedImage
          pixKey = pixData.payload
        } catch {
          console.error('[Asaas Checkout] PIX QR fallback also failed')
        }
      }

      await supabase
        .from('orders')
        .update({
          asaas_payment_id: payment.id,
          asaas_status: payment.status,
          updated_at: new Date().toISOString(),
        })
        .eq('id', order.id)

      return NextResponse.json({
        success: false,
        order_id: order.id,
        payment_id: payment.id,
        status: payment.status,
        pixQrCode: pixQrCode,
        pixKey: pixKey,
        invoice_url: payment.invoiceUrl ?? null,
      })
    }

    step = 'credit_card_payment'

    if (plan.billing_type === 'recurring') {
      const planCycle = (plan.billing_cycle || 'MONTHLY') as SubscriptionCycle
      const installmentCount = Number(body.installment_count) || 0

      if (installmentCount >= 2 && planCycle !== 'MONTHLY') {
      couponPaymentCreated = true
      const installmentPayment = await createCreditCardInstallment({
          customer: asaasCustomer.id,
          billingType: 'CREDIT_CARD',
          value: totalAmount,
          totalValue: totalAmount,
          installmentCount,
          dueDate: today(),
          description: `${product.name} - ${plan.name}`,
          externalReference: order.id,
          ...(split.length > 0 ? { split } : {}),
          creditCard: {
            holderName: cardHolderName,
            number: cardNumber,
            expiryMonth: cardExpiryMonth,
            expiryYear: cardExpiryYear,
            ccv: cardCcv,
          },
          creditCardHolderInfo: {
            name: String((body.holder as Record<string, unknown> | undefined)?.name || customerName).trim(),
            email: String((body.holder as Record<string, unknown> | undefined)?.email || customerEmail).trim(),
            cpfCnpj: onlyDigits(String((body.holder as Record<string, unknown> | undefined)?.cpfCnpj || customerDocument)),
            postalCode: holderPostalCode,
            addressNumber: holderAddressNumber,
            addressComplement: String((body.holder as Record<string, unknown> | undefined)?.addressComplement || '').trim() || null,
            mobilePhone: onlyDigits(String((body.holder as Record<string, unknown> | undefined)?.mobilePhone || customerPhone)),
          },
          remoteIp: clientIp,
        }, asaasApiKey)

        await supabase
          .from('orders')
          .update({
            asaas_payment_id: installmentPayment.id,
            asaas_status: installmentPayment.status,
            net_value: typeof installmentPayment.netValue === 'number' ? installmentPayment.netValue : null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', order.id)

        const isPaid = PAID_STATUSES.has(installmentPayment.status)
        if (isPaid) {
          await fulfillPaidOrder(supabase, order.id, installmentPayment.status)
        }

        return NextResponse.json({
          success: isPaid,
          order_id: order.id,
          payment_id: installmentPayment.id,
          status: installmentPayment.status,
          recurring: true,
          installment: true,
          installment_count: installmentCount,
          installment_value: totalAmount / installmentCount,
          invoice_url: installmentPayment.invoiceUrl,
        }, { headers: { 'Cache-Control': 'no-store, private', Pragma: 'no-cache' } })
      }

      couponPaymentCreated = true
      const subscription = await createCreditCardSubscription({
        customer: asaasCustomer.id,
        billingType: 'CREDIT_CARD',
        value: totalAmount,
        nextDueDate: today(),
        cycle: planCycle,
        description: `${product.name} - ${plan.name}`,
        externalReference: order.id,
        creditCard: {
          holderName: cardHolderName,
          number: cardNumber,
          expiryMonth: cardExpiryMonth,
          expiryYear: cardExpiryYear,
          ccv: cardCcv,
        },
        creditCardHolderInfo: {
          name: String((body.holder as Record<string, unknown> | undefined)?.name || customerName).trim(),
          email: String((body.holder as Record<string, unknown> | undefined)?.email || customerEmail).trim(),
          cpfCnpj: onlyDigits(String((body.holder as Record<string, unknown> | undefined)?.cpfCnpj || customerDocument)),
          postalCode: holderPostalCode,
          addressNumber: holderAddressNumber,
          addressComplement: String((body.holder as Record<string, unknown> | undefined)?.addressComplement || '').trim() || null,
          mobilePhone: onlyDigits(String((body.holder as Record<string, unknown> | undefined)?.mobilePhone || customerPhone)),
        },
        remoteIp: clientIp,
      }, asaasApiKey)

      await supabase
        .from('orders')
        .update({
          asaas_subscription_id: subscription.id,
          asaas_status: subscription.status,
          updated_at: new Date().toISOString(),
        })
        .eq('id', order.id)

      if (subscription.status === 'ACTIVE') {
        await fulfillPaidOrder(supabase, order.id, 'CONFIRMED')
      }

      return NextResponse.json({
        success: subscription.status === 'ACTIVE',
        order_id: order.id,
        payment_id: subscription.id,
        status: subscription.status,
        recurring: true,
        invoice_url: null,
      }, { headers: { 'Cache-Control': 'no-store, private', Pragma: 'no-cache' } })
    }

      couponPaymentCreated = true
      const payment = await createCreditCardPayment({
      customer: asaasCustomer.id,
      billingType: 'CREDIT_CARD',
      value: totalAmount,
      dueDate: today(),
      description: `${product.name} - ${plan.name}`,
      externalReference: order.id,
      ...(split.length > 0 ? { split } : {}),
      creditCard: {
        holderName: cardHolderName,
        number: cardNumber,
        expiryMonth: cardExpiryMonth,
        expiryYear: cardExpiryYear,
        ccv: cardCcv,
      },
      creditCardHolderInfo: {
        name: String((body.holder as Record<string, unknown> | undefined)?.name || customerName).trim(),
        email: String((body.holder as Record<string, unknown> | undefined)?.email || customerEmail).trim(),
        cpfCnpj: onlyDigits(String((body.holder as Record<string, unknown> | undefined)?.cpfCnpj || customerDocument)),
        postalCode: holderPostalCode,
        addressNumber: holderAddressNumber,
        addressComplement: String((body.holder as Record<string, unknown> | undefined)?.addressComplement || '').trim() || null,
        mobilePhone: onlyDigits(String((body.holder as Record<string, unknown> | undefined)?.mobilePhone || customerPhone)),
      },
      remoteIp: clientIp,
    }, asaasApiKey)

    await supabase
      .from('orders')
      .update({
        asaas_payment_id: payment.id,
        asaas_status: payment.status,
        net_value: typeof payment.netValue === 'number' ? payment.netValue : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', order.id)
      .neq('status', 'paid')

    if (PAID_STATUSES.has(payment.status)) {
      await fulfillPaidOrder(supabase, order.id, payment.status)
    }

    return NextResponse.json({
      success: PAID_STATUSES.has(payment.status),
      order_id: order.id,
      payment_id: payment.id,
      status: payment.status,
      invoice_url: payment.invoiceUrl,
    }, { headers: { 'Cache-Control': 'no-store, private', Pragma: 'no-cache' } })
  } catch (err: unknown) {
    if (couponReservationId && couponSupabase && !couponPaymentCreated) {
      await releaseCouponReservation(couponSupabase, couponReservationId).catch(() => {})
    }
    const message = err instanceof Error ? err.message : String(err)
    const errName = err instanceof Error ? err.name : typeof err
    console.error('[Asaas Checkout] Error:', { step, errName, message: message.slice(0, 200) })

    if (message.includes('ASAAS_API_KEY') || message.includes('api_key') || message.toLowerCase().includes('unauthorized') || message.toLowerCase().includes('invalid_api') || message.toLowerCase().includes('invalid api')) {
      return NextResponse.json({ error: 'Pagamento indisponível no momento. Tente novamente mais tarde.' }, { status: 503 })
    }

    if (message.includes('ENOTFOUND') || message.includes('ECONNREFUSED') || message.includes('ETIMEDOUT') || message.includes('fetch failed') || message.includes('econnreset')) {
      return NextResponse.json({ error: 'Serviço de pagamento temporariamente indisponível. Tente novamente em instantes.' }, { status: 503 })
    }

    if (message.includes('subaccount') || message.includes('split') || message.includes('wallet_id')) {
      return NextResponse.json({ error: 'Configuração de pagamento do produtor inválida. Ele precisa revisar a conta Asaas.' }, { status: 502 })
    }

    if (step === 'credit_card_payment' || step === 'credit_card_subscription') {
      return NextResponse.json({ error: normalizeAsaasError(err) }, { status: 422 })
    }

    if (step === 'pix_payment' || step === 'pix_qrcode_fallback') {
      if (message.includes('not available') || message.includes('not eligible') || message.includes(' PIX') || message.includes('pix_automatic')) {
        return NextResponse.json({ error: 'Pix Automatico nao disponivel para este produtor. Utilize cartao de credito para assinatura mensal.' }, { status: 422 })
      }
      return NextResponse.json({ error: normalizeAsaasError(err) }, { status: 502 })
    }

    return NextResponse.json({
      error: 'Erro ao processar pagamento. Entre em contato com o suporte informando o horário exato.',
    }, { status: 500 })
  }
}
