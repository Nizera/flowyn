import { NextRequest, NextResponse } from 'next/server'
import { fulfillPaidOrder, revokePaidOrder } from '@/lib/order-fulfillment'
import { processPlatformSubscriptionPayment } from '@/lib/platform-subscription'
import { enforcePlanLimits } from '@/lib/subscription'
import { retrievePayment } from '@/lib/asaas'
import { createAdminClient } from '@/utils/supabase/admin'
import { safeTokenEqual } from '@/lib/safe-bearer-compare'
import { checkStaticPixPayment, isStaticPixOrder } from '@/lib/wa-static-pix'

const PAID_EVENTS = new Set(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'PAYMENT_RECEIVED_IN_CASH'])
const FAILED_EVENTS = new Set([
  'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED',
  'PAYMENT_REPROVED_BY_RISK_ANALYSIS',
])
const REFUND_EVENTS = new Set([
  'PAYMENT_REFUNDED',
  'PAYMENT_PARTIALLY_REFUNDED',
  'PAYMENT_REFUND_IN_PROGRESS',
])
const CHARGEBACK_EVENTS = new Set([
  'PAYMENT_CHARGEBACK_REQUESTED',
  'PAYMENT_CHARGEBACK_DISPUTE',
  'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
])
const SPLIT_EVENTS = new Set([
  'PAYMENT_SPLIT_CANCELLED',
  'PAYMENT_SPLIT_DIVERGENCE_BLOCK',
  'PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED',
])
const PIX_AUTOMATIC_AUTH_ACTIVATED = new Set(['PIX_AUTOMATIC_RECURRING_AUTHORIZATION_ACTIVATED'])
const PIX_AUTOMATIC_AUTH_CANCELLED = new Set(['PIX_AUTOMATIC_RECURRING_AUTHORIZATION_CANCELLED'])
const PIX_AUTOMATIC_AUTH_EXPIRED = new Set(['PIX_AUTOMATIC_RECURRING_AUTHORIZATION_EXPIRED'])
const PIX_AUTOMATIC_AUTH_REFUSED = new Set(['PIX_AUTOMATIC_RECURRING_AUTHORIZATION_REFUSED'])
const PIX_AUTOMATIC_AUTH_TERMINATED = new Set(['PIX_AUTOMATIC_RECURRING_AUTHORIZATION_TERMINATED'])
const PIX_AUTOMATIC_PAYMENT_FAILED = new Set([
  'PIX_AUTOMATIC_RECURRING_PAYMENT_INSTRUCTION_REFUSED',
  'PIX_AUTOMATIC_RECURRING_PAYMENT_FAILED',
])
const OVERDUE_EVENTS = new Set([
  'PAYMENT_OVERDUE',
  'PAYMENT_DUNNING_REQUESTED',
])
const SUBSCRIPTION_EVENTS_CANCELLED = new Set([
  'SUBSCRIPTION_INACTIVATED',
  'SUBSCRIPTION_DELETED',
  'SUBSCRIPTION_EXPIRED',
])

type PaymentPayload = {
  id?: unknown
  externalReference?: unknown
  status?: unknown
  billingType?: unknown
  value?: unknown
  netValue?: unknown
  subscription?: unknown
  authorizationId?: unknown
  authorizationStatus?: unknown
  customerId?: unknown
  pixQrCodeId?: unknown
}

function safeErrorMessage(error: unknown) {
  return error instanceof Error ? error.message.slice(0, 500) : 'Unexpected webhook processing error'
}

function getOrderId(externalReference: unknown) {
  const value = externalReference ? String(externalReference) : ''
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null
}

function sanitizePayload(eventType: string, payment: PaymentPayload) {
  return {
    event: eventType,
    payment: {
      id: payment.id ? String(payment.id) : null,
      externalReference: payment.externalReference ? String(payment.externalReference) : null,
      status: payment.status ? String(payment.status) : null,
      billingType: payment.billingType ? String(payment.billingType) : null,
      value: typeof payment.value === 'number' ? payment.value : null,
      subscription: payment.subscription ? String(payment.subscription) : null,
      pixQrCodeId: payment.pixQrCodeId ? String(payment.pixQrCodeId) : null,
    },
  }
}

function getOrderStatus(eventType: string) {
  if (eventType === 'PAYMENT_REFUNDED') return 'refunded'
  if (eventType === 'PAYMENT_PARTIALLY_REFUNDED') return 'partially_refunded'
  if (eventType === 'PAYMENT_REFUND_IN_PROGRESS') return 'refund_in_progress'
  if (eventType === 'PAYMENT_CHARGEBACK_REQUESTED') return 'chargeback_requested'
  if (eventType === 'PAYMENT_CHARGEBACK_DISPUTE') return 'chargeback_dispute'
  if (eventType === 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL') return 'chargeback_reversal_pending'
  if (FAILED_EVENTS.has(eventType)) return 'failed'
  return null
}

function getTransferStatus(eventType: string) {
  if (eventType === 'PAYMENT_SPLIT_CANCELLED') return 'split_cancelled'
  if (eventType === 'PAYMENT_SPLIT_DIVERGENCE_BLOCK') return 'split_blocked'
  if (eventType === 'PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED') return 'split_block_finished'
  return null
}

export async function POST(req: NextRequest) {
  const expectedToken = process.env.ASAAS_WEBHOOK_SECRET
  const receivedToken = req.headers.get('asaas-access-token')

  if (!expectedToken) {
    console.error('[Asaas Webhook] ASAAS_WEBHOOK_SECRET is not configured.')
    return NextResponse.json({ error: 'Webhook is not configured' }, { status: 503 })
  }

  if (!receivedToken || !safeTokenEqual(receivedToken, expectedToken)) {
    return NextResponse.json({ error: 'Invalid webhook token' }, { status: 401 })
  }

  let payload: { id?: unknown; event?: unknown; payment?: PaymentPayload }
  try {
    payload = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 })
  }

  const eventId = payload.id ? String(payload.id) : ''
  const eventType = payload.event ? String(payload.event) : ''
  const payment = payload.payment || {}
  const paymentId = payment.id ? String(payment.id) : null
  const orderId = getOrderId(payment.externalReference)
  const authorizationId = payment.authorizationId ? String(payment.authorizationId) : null

  if (!eventId || !eventType) {
    return NextResponse.json({ error: 'Webhook event id and type are required' }, { status: 400 })
  }

  const supabase = createAdminClient()
  // Pix estático sem dados: a cobrança criada pela Asaas pode não trazer o
  // externalReference do pedido; o vínculo é o pixQrCodeId gravado nele.
  let resolvedOrderId = orderId
  const pixQrCodeId = payment.pixQrCodeId ? String(payment.pixQrCodeId) : null
  if (!resolvedOrderId && pixQrCodeId) {
    const { data: staticOrder } = await supabase
      .from('orders')
      .select('id')
      .eq('tracking_params->>pix_qr_code_id', pixQrCodeId)
      .maybeSingle()
    resolvedOrderId = staticOrder?.id ?? null
  }
  const sanitizedPayload = sanitizePayload(eventType, payment)
  const { error: insertError } = await supabase
    .from('asaas_webhook_events')
    .insert({
      event_id: eventId,
      event_type: eventType,
      payment_id: paymentId,
      order_id: resolvedOrderId,
      payload: sanitizedPayload,
      status: 'pending',
    })

  if (insertError) {
    if (insertError.code === '23505') {
      const { data: existing } = await supabase
        .from('asaas_webhook_events')
        .select('event_id, status')
        .eq('event_id', eventId)
        .maybeSingle()

      if (existing) {
        return NextResponse.json({ received: true, duplicate: true, status: existing.status })
      }
    }

    console.error('[Asaas Webhook] Could not persist event.')
    return NextResponse.json({ error: 'Could not persist webhook event' }, { status: 500 })
  }

  await supabase
    .from('asaas_webhook_events')
    .update({ status: 'failed', last_error: 'Recovered after stale processing timeout.' })
    .eq('event_id', eventId)
    .eq('status', 'processing')
    .lt('processing_started_at', new Date(Date.now() - 5 * 60 * 1000).toISOString())

  const { data: claimedEvent } = await supabase
    .from('asaas_webhook_events')
    .update({
      status: 'processing',
      processing_started_at: new Date().toISOString(),
      last_error: null,
    })
    .eq('event_id', eventId)
    .in('status', ['pending', 'failed'])
    .select('event_id, attempt_count')
    .maybeSingle()

  if (!claimedEvent) {
    return NextResponse.json({ received: true, duplicate: true })
  }

  try {
    const platformSubscriptionHandled = await processPlatformSubscriptionPayment(eventType, payment)

    const isPixAuthEvent =
      PIX_AUTOMATIC_AUTH_ACTIVATED.has(eventType) ||
      PIX_AUTOMATIC_AUTH_CANCELLED.has(eventType) ||
      PIX_AUTOMATIC_AUTH_EXPIRED.has(eventType) ||
      PIX_AUTOMATIC_AUTH_REFUSED.has(eventType) ||
      PIX_AUTOMATIC_AUTH_TERMINATED.has(eventType)

    if (isPixAuthEvent && authorizationId) {
      const authStatus =
        PIX_AUTOMATIC_AUTH_ACTIVATED.has(eventType) ? 'ACTIVE' :
        PIX_AUTOMATIC_AUTH_CANCELLED.has(eventType) ? 'CANCELLED' :
        PIX_AUTOMATIC_AUTH_EXPIRED.has(eventType) ? 'EXPIRED' :
        PIX_AUTOMATIC_AUTH_REFUSED.has(eventType) ? 'REFUSED' :
        PIX_AUTOMATIC_AUTH_TERMINATED.has(eventType) ? 'TERMINATED' :
        eventType

      await supabase
        .from('pix_automatic_authorizations')
        .update({ status: authStatus, updated_at: new Date().toISOString() })
        .eq('authorization_id', authorizationId)

      const { data: auth } = await supabase
        .from('pix_automatic_authorizations')
        .select('order_id')
        .eq('authorization_id', authorizationId)
        .maybeSingle()

      if (auth?.order_id) {
        if (['CANCELLED', 'EXPIRED', 'REFUSED', 'TERMINATED'].includes(authStatus)) {
          await revokePaidOrder(supabase, auth.order_id, eventType)
        }
      }

      await supabase
        .from('asaas_webhook_events')
        .update({
          status: 'done',
          processed_at: new Date().toISOString(),
          attempt_count: Number(claimedEvent.attempt_count || 0) + 1,
        })
        .eq('event_id', eventId)

      return NextResponse.json({ received: true })
    }

    if (!platformSubscriptionHandled && resolvedOrderId && paymentId) {
      // Check if this is a WhatsApp PIX payment (externalReference starts with "wa_")
      const extRef = payment.externalReference ? String(payment.externalReference) : ''
      if (extRef.startsWith('wa_')) {
        // Update wa_pix_payments status
        const pixStatus = PAID_EVENTS.has(eventType) ? 'confirmed' : eventType
        await supabase
          .from('wa_pix_payments')
          .update({ status: pixStatus, updated_at: new Date().toISOString() })
          .eq('external_reference', extRef)
      }

      const orderUpdate: Record<string, string | number | null> = {
        asaas_payment_id: paymentId,
        asaas_status: payment.status ? String(payment.status) : eventType,
        updated_at: new Date().toISOString(),
      }
      if (typeof payment.netValue === 'number') {
        orderUpdate.net_value = payment.netValue
      }
      const orderStatus = getOrderStatus(eventType)
      const transferStatus = getTransferStatus(eventType)

      if (orderStatus) orderUpdate.status = orderStatus
      if (transferStatus) orderUpdate.transfer_status = transferStatus

      await supabase.from('orders').update(orderUpdate).eq('id', resolvedOrderId)
    }

    if (!platformSubscriptionHandled && resolvedOrderId && PAID_EVENTS.has(eventType)) {
      const { data: orderAmountRow } = await supabase
        .from('orders')
        .select('amount')
        .eq('id', resolvedOrderId)
        .maybeSingle()

      const expectedAmount = orderAmountRow ? Number(orderAmountRow.amount) : null

      let webhookApiKey = process.env.ASAAS_API_KEY!

      if (resolvedOrderId) {
        const { data: orderForKey } = await supabase
          .from('orders')
          .select('product_id')
          .eq('id', resolvedOrderId)
          .maybeSingle()

        if (orderForKey?.product_id) {
          const { data: productOwner } = await supabase
            .from('products')
            .select('owner_id')
            .eq('id', orderForKey.product_id)
            .maybeSingle()

          if (productOwner?.owner_id) {
            const { data: producerAcct } = await supabase
              .from('payment_accounts')
              .select('api_key, connection_mode')
              .eq('user_id', productOwner.owner_id)
              .eq('provider', 'asaas')
              .maybeSingle()

            if (producerAcct?.connection_mode === 'standalone' && producerAcct?.api_key) {
              const { decryptApiKey } = await import('@/lib/encryption')
              webhookApiKey = decryptApiKey(producerAcct.api_key)
            }
          }
        }
      }

      let verifiedValue: number | null = null
      let verifiedStatus: string | null = null
      let verifiedPixQrCodeId: string | null = null
      try {
        const asaasPayment = await retrievePayment(paymentId!, webhookApiKey)
        verifiedValue = Number(asaasPayment.value)
        verifiedStatus = asaasPayment.status ? String(asaasPayment.status) : null
        verifiedPixQrCodeId = asaasPayment.pixQrCodeId ? String(asaasPayment.pixQrCodeId) : pixQrCodeId
      } catch (verificationError) {
        const currentAttempts = Number(claimedEvent.attempt_count || 0) + 1
        const isMaxAttempts = currentAttempts >= 3

        await supabase.from('security_audit_log').insert({
          action: 'WEBHOOK_PAYMENT_VERIFICATION_FAILED',
          entity_type: 'order',
          entity_id: resolvedOrderId,
          metadata: {
            payment_id: paymentId,
            event_type: eventType,
            attempt: currentAttempts,
            error: verificationError instanceof Error ? verificationError.message.slice(0, 500) : 'Unexpected verification error',
          },
        })
        await supabase
          .from('asaas_webhook_events')
          .update({
            status: isMaxAttempts ? 'done' : 'pending',
            processed_at: new Date().toISOString(),
            attempt_count: currentAttempts,
            last_error: verificationError instanceof Error ? verificationError.message.slice(0, 500) : 'Verification error',
          })
          .eq('event_id', eventId)
        return NextResponse.json({ received: true })
      }

      if (!Number.isFinite(verifiedValue)) {
        await supabase.from('security_audit_log').insert({
          action: 'WEBHOOK_PAYMENT_VERIFICATION_FAILED',
          entity_type: 'order',
          entity_id: resolvedOrderId,
          metadata: { payment_id: paymentId, reason: 'invalid_value_type', verified_value: verifiedValue },
        })
        await supabase
          .from('asaas_webhook_events')
          .update({
            status: 'done',
            processed_at: new Date().toISOString(),
            attempt_count: Number(claimedEvent.attempt_count || 0) + 1,
          })
          .eq('event_id', eventId)
        return NextResponse.json({ received: true })
      }

      if (!verifiedStatus || !['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'].includes(verifiedStatus)) {
        await supabase.from('security_audit_log').insert({
          action: 'WEBHOOK_PAYMENT_VERIFICATION_FAILED',
          entity_type: 'order',
          entity_id: resolvedOrderId,
          metadata: {
            payment_id: paymentId,
            event_type: eventType,
            webhook_status: eventType,
            verified_status: verifiedStatus,
            reason: 'verified_status_not_paid',
          },
        })
        await supabase
          .from('asaas_webhook_events')
          .update({
            status: 'done',
            processed_at: new Date().toISOString(),
            attempt_count: Number(claimedEvent.attempt_count || 0) + 1,
          })
          .eq('event_id', eventId)
        return NextResponse.json({ received: true })
      }

      const paidAmount = verifiedValue

      const { data: orderTrackingRow } = await supabase
        .from('orders')
        .select('tracking_params')
        .eq('id', resolvedOrderId)
        .maybeSingle()
      const staticCheck = isStaticPixOrder(orderTrackingRow?.tracking_params)
        ? checkStaticPixPayment({
            expectedPixQrCodeId: (orderTrackingRow?.tracking_params as Record<string, unknown> | null)?.pix_qr_code_id as string | undefined,
            verifiedPixQrCodeId,
            expectedAmount,
            verifiedValue: paidAmount,
            verifiedStatus,
          })
        : null

      if (staticCheck && !staticCheck.ok) {
        await supabase.from('security_audit_log').insert({
          action: 'STATIC_PIX_PAYMENT_REJECTED',
          entity_type: 'order',
          entity_id: resolvedOrderId,
          metadata: { payment_id: paymentId, reason: staticCheck.reason, expected_amount: expectedAmount, paid_amount: paidAmount },
        })
      } else if (expectedAmount === null || paidAmount === null || Math.abs(expectedAmount - paidAmount) > 0.01) {
        await supabase.from('security_audit_log').insert({
          action: 'PAYMENT_VALUE_MISMATCH',
          entity_type: 'order',
          entity_id: resolvedOrderId,
          metadata: { payment_id: paymentId, expected_amount: expectedAmount, paid_amount: paidAmount },
        })
      } else {
        await fulfillPaidOrder(supabase, resolvedOrderId, verifiedStatus)
      }
    }

    if (!platformSubscriptionHandled && resolvedOrderId && (REFUND_EVENTS.has(eventType) || CHARGEBACK_EVENTS.has(eventType) || SPLIT_EVENTS.has(eventType))) {
      const revokeResult = await revokePaidOrder(supabase, resolvedOrderId, eventType)
      await supabase.from('security_audit_log').insert({
        action: eventType,
        entity_type: 'order',
        entity_id: resolvedOrderId,
        metadata: { payment_id: paymentId, access_revoked: !revokeResult.skipped },
      })
    }

    if (SUBSCRIPTION_EVENTS_CANCELLED.has(eventType) && payment.subscription) {
      const subscriptionId = String(payment.subscription)

      // Handle platform subscription cancellation
      const { data: platformSub } = await supabase
        .from('platform_subscriptions')
        .select('id, user_id')
        .eq('asaas_subscription_id', subscriptionId)
        .maybeSingle()

      if (platformSub) {
        // NÃO setar current_period_ends_at = now. O usuário mantém acesso até
        // o fim do período que já pagou. Apenas mudamos o status para 'cancelled'.
        // O effectivePlan continua 'pro' enquanto current_period_ends_at > now (subscription.ts:88).
        // Quando o período expirar, o cron de grace-period faz o downgrade.
        await supabase
          .from('platform_subscriptions')
          .update({
            status: 'cancelled',
            updated_at: new Date().toISOString(),
          })
          .eq('id', platformSub.id)

        // Don't downgrade plan immediately — let grace-period cron handle it when current_period_ends_at passes
        await supabase.from('security_audit_log').insert({
          action: eventType,
          entity_type: 'platform_subscription',
          entity_id: platformSub.id,
          metadata: { subscription_id: subscriptionId, user_id: platformSub.user_id, deferred_revocation: true },
        })

        // Enforcement: desabilita produtos excedentes do plano free
        // (caso o profiles.plan já tenha sido alterado pra 'free' por outro path)
        const { disabled } = await enforcePlanLimits(platformSub.user_id)
        if (disabled > 0) {
          console.log(`[Asaas Webhook] Disabled ${disabled} excess products for user ${platformSub.user_id}`)
        }
      }

      // Handle product subscription cancellation — revoga TODAS as orders paid
      // (antes: limit(1) só revogava a primeira, deixando as subsequentes ativas)
      const { data: subscriptionOrders } = await supabase
        .from('orders')
        .select('id, product_id')
        .eq('asaas_subscription_id', subscriptionId)
        .eq('status', 'paid')

      if (subscriptionOrders && subscriptionOrders.length > 0) {
        for (const subOrder of subscriptionOrders) {
          await revokePaidOrder(supabase, subOrder.id, eventType)
        }
        await supabase.from('security_audit_log').insert({
          action: eventType,
          entity_type: 'subscription',
          entity_id: subscriptionId,
          metadata: { order_ids: subscriptionOrders.map(o => o.id), product_ids: subscriptionOrders.map(o => o.product_id) },
        })
      }
    }

    if (PIX_AUTOMATIC_PAYMENT_FAILED.has(eventType) || OVERDUE_EVENTS.has(eventType)) {
      if (resolvedOrderId) {
        await supabase
          .from('orders')
          .update({
            asaas_status: eventType,
            status: 'failed',
            updated_at: new Date().toISOString(),
          })
          .eq('id', resolvedOrderId)

        const { data: failedOrder } = await supabase
          .from('orders')
          .select('product_id, pix_authorization_id')
          .eq('id', resolvedOrderId)
          .maybeSingle()

        if (failedOrder?.pix_authorization_id) {
          const { data: recentFailures } = await supabase
            .from('orders')
            .select('id')
            .eq('pix_authorization_id', failedOrder.pix_authorization_id)
            .eq('status', 'failed')
            .gte('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())

          const failureCount = recentFailures?.length || 0

          if (failureCount >= 3) {
            const { data: auth } = await supabase
              .from('pix_automatic_authorizations')
              .select('order_id')
              .eq('authorization_id', failedOrder.pix_authorization_id)
              .maybeSingle()

            if (auth?.order_id) {
              await revokePaidOrder(supabase, auth.order_id, eventType)
              await supabase.from('security_audit_log').insert({
                action: 'RECURRING_ACCESS_REVOKED',
                entity_type: 'order',
                entity_id: auth.order_id,
                metadata: {
                  authorization_id: failedOrder.pix_authorization_id,
                  failure_count: failureCount,
                  reason: eventType,
                },
              })
            }
          }
        }
      }
    }

    await supabase
      .from('asaas_webhook_events')
      .update({
        status: 'done',
        processed_at: new Date().toISOString(),
        attempt_count: Number(claimedEvent.attempt_count || 0) + 1,
      })
      .eq('event_id', eventId)

    return NextResponse.json({ received: true })
  } catch (error) {
    const message = safeErrorMessage(error)
    await supabase
      .from('asaas_webhook_events')
      .update({
        status: 'failed',
        attempt_count: Number(claimedEvent.attempt_count || 0) + 1,
        last_error: message,
      })
      .eq('event_id', eventId)

    console.error('[Asaas Webhook] Processing failed.')
    return NextResponse.json({ error: 'Webhook processing error' }, { status: 500 })
  }
}
