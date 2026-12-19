import { sendWaOrderNotice } from '@/lib/wa-order-notices'
import 'server-only'
import { getResendClient } from '@/lib/resend'
import { deliveryEmail, deliveryEmailText, studentPasswordEmail } from '@/lib/email-templates'
import { getAppUrl } from '@/lib/app-url'
import { createStudentPasswordSetupUrl, findAuthUserIdByEmail } from '@/lib/student-password-link'
import { sendCapiEvent, sendCapiRefundEvent } from '@/lib/meta-capi'
import { attributeOrder, removeOrderAttribution } from '@/lib/order-attribution'
import { sendFirstSaleCertificateEmail } from '@/lib/certificate-email'
import { sendWebhook } from '@/lib/webhooks'
import { sendPushToProducer } from '@/lib/push'
import { confirmCouponReservationForOrder } from '@/lib/coupon-checkout'
import { isStaticPixOrder } from '@/lib/wa-static-pix'
import { withSiblingCode } from '@/lib/sibling-delivery'

import type { SupabaseClient } from '@supabase/supabase-js'

type SupabaseAdmin = SupabaseClient

export function isAccessProduct(productType?: string | null): boolean {
  return productType === 'course' || productType === 'mentoria'
}

type Product = {
  id: string
  name: string
  product_type?: string | null
  delivery_type?: string | null
  delivery_url?: string | null
  deliverable_file_paths?: string[] | null
}

type TemplateSession = {
  title?: string | null
  description?: string | null
  meeting_url?: string | null
  sort_order?: number | null
}

async function sendEmailWithRetry(
  params: { from: string; to: string; subject: string; html: string; text?: string },
  supabase: SupabaseAdmin,
  orderId: string,
  eventType: string,
  maxAttempts = 4,
) {
  const resend = getResendClient()
  if (!resend) return false

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let sendError: string | null = null
    try {
      const { error } = await resend.emails.send(params)
      if (!error) {
        await supabase.from('notification_events').insert({
          product_id: null,
          recipient_email: params.to,
          event_type: eventType,
          status: 'sent',
          sent_at: new Date().toISOString(),
        })
        return true
      }
      sendError = error.message || 'unknown'
    } catch (err) {
      sendError = err instanceof Error ? err.message : 'unknown'
    }

    console.error(`[email-retry] Attempt ${attempt}/${maxAttempts} failed:`, sendError, { orderId, eventType })

    if (attempt < maxAttempts) {
      const delayMs = Math.pow(2, attempt) * 1000
      await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }

  await supabase.from('notification_events').insert({
    product_id: null,
    recipient_email: params.to,
    event_type: eventType,
    status: 'failed',
    metadata: { order_id: orderId, error: 'email_send_failed_after_retry' },
  })
  console.error('[Delivery] Email send failed after retry:', { orderId, eventType })
  return false
}

async function buildFileLinks(product: Product, supabase: SupabaseAdmin) {
  const links: { label: string; url: string; isFile: boolean }[] = []
  const failedPaths: string[] = []

  if (Array.isArray(product.deliverable_file_paths)) {
    for (const path of product.deliverable_file_paths) {
      const { data: signed, error: storageError } = await supabase.storage
        .from('product-files')
        .createSignedUrl(path, 60 * 60 * 48)

      if (signed?.signedUrl) {
        links.push({ label: links.length > 0 ? `Baixar arquivo ${links.length + 1}` : 'Baixar arquivo', url: signed.signedUrl, isFile: true })
      } else {
        console.error(
          `[buildFileLinks] Failed to create signed URL for ${path}:`,
          storageError?.message || 'unknown',
        )
        failedPaths.push(path)
      }
    }
  }

  if (failedPaths.length > 0) {
    console.warn(`[buildFileLinks] ${failedPaths.length} file(s) failed for product — links will be empty`)
    await supabase.from('security_audit_log').insert({
      action: 'STORAGE_SIGNED_URL_FAILED',
      entity_type: 'product',
      entity_id: product.id,
      metadata: { failed_paths: failedPaths },
    })
  }

  return links
}

async function buildOrderBumpLinks(includesOrderBump: boolean | null | undefined, product: Product, supabase: SupabaseAdmin) {
  const links: { label: string; url: string; isFile: boolean }[] = []
  const failedPaths: string[] = []

  if (includesOrderBump) {
    const { data: orderBumps } = await supabase
      .from('product_order_bumps')
      .select('file_paths')
      .eq('product_id', product.id)
      .order('sort_order', { ascending: true })

    if (orderBumps) {
      for (const bump of orderBumps) {
        const paths = bump.file_paths as string[] | null
        if (Array.isArray(paths)) {
          for (const path of paths) {
            const { data: signed, error: storageError } = await supabase.storage
              .from('product-files')
              .createSignedUrl(path, 60 * 60 * 48)

            if (signed?.signedUrl) {
              links.push({ label: links.length > 0 ? `Baixar arquivo bônus ${links.length + 1}` : 'Baixar arquivo bônus', url: signed.signedUrl, isFile: true })
            } else {
              console.error(
                `[buildOrderBumpLinks] Failed to create signed URL for ${path}:`,
                storageError?.message || 'unknown',
              )
              failedPaths.push(path)
            }
          }
        }
      }
    }
  }

  if (failedPaths.length > 0) {
    console.warn(`[buildOrderBumpLinks] ${failedPaths.length} file(s) failed for order bump — links will be empty`)
    await supabase.from('security_audit_log').insert({
      action: 'STORAGE_SIGNED_URL_FAILED',
      entity_type: 'product',
      entity_id: product.id,
      metadata: { failed_paths: failedPaths, source: 'order_bump' },
    })
  }

  return links
}

export async function fulfillPaidOrder(
  supabase: SupabaseAdmin,
  orderId: string,
  providerStatus?: string,
  { recoverLegacyDelivery = false } = {},
) {
  const now = new Date()
  const claimUntil = new Date(now.getTime() + 10 * 60_000).toISOString()
  const claim = { delivery_state: 'processing', delivery_claim_until: claimUntil }
  const selection = '*, product:products(id, owner_id, name, product_type, delivery_type, delivery_url, deliverable_file_paths)'
  let { data: orderData, error: orderError } = await supabase
    .from('orders')
    .update({
      ...claim,
      status: 'paid',
      asaas_status: providerStatus || null,
      paid_at: now.toISOString(),
      updated_at: now.toISOString(),
    })
    .eq('id', orderId)
    .in('status', ['pending', 'failed'])
    .select(selection)
    .maybeSingle()

  if (orderError) throw orderError
  if (!orderData) {
    ({ data: orderData, error: orderError } = await supabase
      .from('orders')
      .update({ ...claim, updated_at: now.toISOString() })
      .eq('id', orderId)
      .eq('status', 'paid')
      .or([
        'delivery_state.eq.pending',
        `and(delivery_state.eq.processing,delivery_claim_until.lt.${now.toISOString()})`,
        ...(recoverLegacyDelivery ? ['delivery_state.is.null'] : []),
      ].join(','))
      .select(selection)
      .maybeSingle())
  }

  if (orderError) throw orderError
  if (!orderData) return { skipped: true }

  // Uso do cupom só vira definitivo com pagamento confirmado (idempotente;
  // sem a migration do cupom, é um no-op).
  await confirmCouponReservationForOrder(supabase, orderId).catch(() => {})

  const releaseDelivery = async (state: 'pending' | 'completed') => {
    const { data, error } = await supabase.from('orders')
      .update({ delivery_state: state, delivery_claim_until: null, updated_at: new Date().toISOString() })
      .eq('id', orderId)
      .eq('status', 'paid')
      .eq('delivery_claim_until', claimUntil)
      .select('id')
      .maybeSingle()
    if (error) throw error
    return Boolean(data)
  }

  try {
    const result = await deliverPaidOrder(supabase, orderData)
    if (!await releaseDelivery('completed')) return { skipped: true }
    await sendWaOrderNotice(supabase, orderId).catch(() => {
      console.error('[WA Checkout] Could not send delivery notice:', orderId)
    })
    await notifyAboutPaidOrder(supabase, orderData, result)
    return { skipped: false, error: null }
  } catch (error) {
    await releaseDelivery('pending')
    console.error('[Delivery] Order fulfillment remains pending:', orderId, error)
    return { skipped: false, error: 'delivery_pending' }
  }
}

type PaidOrder = Record<string, any> & {
  id: string
  includes_order_bump?: boolean | null
  product: (Product & { owner_id: string }) | null
}

async function deliverPaidOrder(supabase: SupabaseAdmin, orderData: PaidOrder) {
  const orderId = orderData.id
  const product = orderData.product as Product | null
  if (!product) {
    console.error(`[fulfillPaidOrder] Product not found for order ${orderId} — product may have been deleted`)
    await supabase.from('security_audit_log').insert({
      action: 'FULFILLMENT_NO_PRODUCT',
      entity_type: 'order',
      entity_id: orderId,
      metadata: { reason: 'product_deleted_or_missing' },
    })
    throw new Error('missing_product')
  }
  const { data: privateCustomer } = await supabase
    .from('order_customer_private')
    .select('customer_name, customer_email, document_number, phone')
    .eq('order_id', orderId)
    .maybeSingle()

  const deliveryCustomerName = privateCustomer?.customer_name || orderData.customer_name
  const deliveryCustomerEmail = privateCustomer?.customer_email || orderData.customer_email
  // Material antes do pagamento: o agente já entregou na conversa e não há
  // e-mail do comprador. Pagamento confirmado só marca a venda e dispara
  // tracking/notificações; nenhuma entrega por e-mail é tentada.
  if (isStaticPixOrder(orderData.tracking_params) && !deliveryCustomerEmail) {
    return {
      deliveryCustomerEmail: '',
      deliveryCustomerName: deliveryCustomerName || 'Cliente WhatsApp',
      privateCustomer,
    }
  }
  const appUrl = getAppUrl()
  let platformAccessUrl: string | null = null

  if (isAccessProduct(product?.product_type)) {
    let studentUserId = await findAuthUserIdByEmail(supabase, deliveryCustomerEmail)
    let setupPasswordUrl: string | null = null
    const productPath = `/learn/${product.id}`
    platformAccessUrl = `${appUrl}/login?redirect=${encodeURIComponent(productPath)}`

    if (!studentUserId) {
      const { data: createdUser } = await supabase.auth.admin.createUser({
        email: deliveryCustomerEmail,
        email_confirm: true,
        user_metadata: {
          full_name: deliveryCustomerName,
          role: 'customer',
        },
      })

      studentUserId = createdUser?.user?.id || null

    }

    if (studentUserId) {
      const { data: accessGranted, error: accessError } = await supabase.rpc('grant_paid_order_access', {
        p_order_id: orderId,
        p_user_id: studentUserId,
        p_email: deliveryCustomerEmail,
      })
      if (accessError) throw accessError
      if (!accessGranted) throw new Error('Order is no longer eligible for access')

      const { data: student, error: studentError } = await supabase.auth.admin.getUserById(studentUserId)
      if (studentError) throw studentError
      if (!student.user?.last_sign_in_at) {
        setupPasswordUrl = await createStudentPasswordSetupUrl(supabase, deliveryCustomerEmail, product.id)
        if (!setupPasswordUrl) throw new Error('Could not create a student password link')
      }

      if (product.product_type === 'mentoria') {
        const { data: existingSessions } = await supabase
          .from('mentorship_sessions')
          .select('id')
          .eq('product_id', product.id)
          .eq('student_id', studentUserId)
          .limit(1)

        if (!existingSessions || existingSessions.length === 0) {
          const { data: templateSessions } = await supabase
            .from('mentorship_sessions')
            .select('title, description, meeting_url, sort_order')
            .eq('product_id', product.id)
            .is('student_id', null)
            .order('sort_order', { ascending: true })

          if (templateSessions?.length) {
            await supabase.from('mentorship_sessions').insert(
              templateSessions.map((session: TemplateSession) => ({
                product_id: product!.id,
                student_id: studentUserId,
                title: session.title,
                description: session.description,
                meeting_url: session.meeting_url,
                sort_order: session.sort_order,
                status: 'planned',
              }))
            )
          }
        }
      }
    } else {
      throw new Error('Student account could not be resolved')
    }

    const fileLinks = product ? await buildFileLinks(product, supabase) : []
    const bumpLinks = product ? await buildOrderBumpLinks(orderData.includes_order_bump, product, supabase) : []
    const allFileLinks = [...fileLinks, ...bumpLinks]

    if (setupPasswordUrl) {
      const sent = await sendEmailWithRetry({
        from: 'Flowyn <noreply@flowyn.com.br>',
        to: deliveryCustomerEmail,
        subject: `Defina sua senha para acessar "${product!.name}"`,
        html: studentPasswordEmail({
          customerName: deliveryCustomerName,
          productName: product!.name,
          setupUrl: setupPasswordUrl,
          learnUrl: platformAccessUrl!,
          accessLinks: allFileLinks.length > 0 ? allFileLinks : undefined,
        }),
      }, supabase, orderId, 'student_password_setup')
      if (!sent) throw new Error('Delivery email was not accepted')
    } else if (platformAccessUrl) {
      const accessLinks = [{ label: 'Acessar meu conteúdo', url: platformAccessUrl, isFile: false }, ...allFileLinks]
      const sent = await sendEmailWithRetry({
        from: 'Flowyn <noreply@flowyn.com.br>',
        to: deliveryCustomerEmail,
        subject: `Seu acesso a "${product!.name}" está pronto!`,
        html: deliveryEmail({
          customerName: deliveryCustomerName,
          productName: product!.name,
          accessLinks,
        }),
        text: deliveryEmailText({
          customerName: deliveryCustomerName,
          productName: product!.name,
          accessLinks,
        }),
      }, supabase, orderId, 'delivery_access')
      if (!sent) throw new Error('Delivery email was not accepted')
    }
  }

  if (!isAccessProduct(product?.product_type)) {
    const hasContent = product.delivery_url || (Array.isArray(product.deliverable_file_paths) && product.deliverable_file_paths.length > 0)

    if (!hasContent) {
      console.warn('[Delivery] External product has no delivery_url or files:', { orderId, productId: product.id })
      throw new Error('Product has no delivery content')
    }

    const accessLinks: { label: string; url: string; isFile: boolean }[] = []

    // Bump de irmão (Histórias de Natal): o botão já leva os dois códigos e
    // o e-mail avisa que são dois livrinhos. Sem bump, link e texto intactos.
    const sibling = product.delivery_url
      ? withSiblingCode(product.delivery_url, orderData.includes_order_bump)
      : null
    if (sibling) {
      accessLinks.push({
        label: sibling.note ? 'Acessar meus 2 livrinhos' : 'Acessar meu conteúdo',
        url: sibling.url,
        isFile: false,
      })
    }

    accessLinks.push(...await buildFileLinks(product, supabase))
    accessLinks.push(...await buildOrderBumpLinks(orderData.includes_order_bump, product, supabase))

    if (accessLinks.length === 0) throw new Error('No delivery links could be generated')
    if (accessLinks.length > 0) {
      const sent = await sendEmailWithRetry({
        from: 'Flowyn <noreply@flowyn.com.br>',
        to: deliveryCustomerEmail,
        subject: `Seu acesso a "${product.name}" está pronto!`,
        html: deliveryEmail({
          customerName: deliveryCustomerName,
          productName: product.name,
          accessLinks,
          extraNote: sibling?.note,
        }),
        text: deliveryEmailText({
          customerName: deliveryCustomerName,
          productName: product.name,
          accessLinks,
          extraNote: sibling?.note,
        }),
      }, supabase, orderId, 'delivery_access')
      if (!sent) throw new Error('Delivery email was not accepted')
    }
  }

  return { deliveryCustomerEmail, deliveryCustomerName, privateCustomer }
}

async function notifyAboutPaidOrder(
  supabase: SupabaseAdmin,
  orderData: PaidOrder,
  { deliveryCustomerEmail, deliveryCustomerName, privateCustomer }: Awaited<ReturnType<typeof deliverPaidOrder>>,
) {
  const orderId = orderData.id
  const product = orderData.product
  // ── Meta CAPI (server-side) ──
  try {
    const trackingParams = orderData.tracking_params as Record<string, string> | null | undefined
    const externalId = trackingParams?._fl_uid || undefined

    await sendCapiEvent({
      eventId: `order_${orderId}`,
      eventName: 'Purchase',
      orderId,
      planId: orderData.plan_id,
      productId: orderData.product_id,
      producerId: orderData.product?.owner_id || '',
      amount: Number(orderData.amount) || 0,
      customerEmail: privateCustomer?.customer_email || orderData.customer_email,
      customerPhone: privateCustomer?.phone || '',
      customerName: privateCustomer?.customer_name || orderData.customer_name,
      customerDocument: privateCustomer?.document_number || '',
      clientIp: orderData.client_ip || '127.0.0.1',
      userAgent: orderData.user_agent || 'Unknown',
      eventSourceUrl: `${getAppUrl()}/checkout/${orderData.plan_id}`,
      trackingParams,
      externalId,
      eventTime: orderData.paid_at || undefined,
    })
    await attributeOrder(orderId).catch((e) => console.error('[Attribution] attributeOrder failed:', e))
  } catch (capiError) {
    console.error('[fulfillPaidOrder] CAPI event failed:', capiError)
  }

  // ── Referral commission (20% of net value, one-time per referral) ──
  if (orderData.referral_id) {
    try {
      const { data: referral } = await supabase
        .from('referrals')
        .select('id, referrer_id, first_payment_at')
        .eq('id', orderData.referral_id)
        .maybeSingle()

      if (referral) {
        if (!referral.first_payment_at) {
          // Prefer net_value (post-Asaas-fee) if available; fallback to gross only if net is genuinely unknown
          const netValue = typeof orderData.net_value === 'number' && orderData.net_value > 0
            ? Number(orderData.net_value)
            : Number(orderData.amount) * 0.9  // approximate net as 90% of gross if net_value not yet set
          const commissionAmount = Math.round(netValue * 20) / 100

          if (commissionAmount > 0) {
            await supabase.from('referral_commissions').insert({
              referral_id: referral.id,
              payment_id: orderId,
              amount: commissionAmount,
              status: 'pending',
            })

            await supabase
              .from('referrals')
              .update({ first_payment_at: new Date().toISOString() })
              .eq('id', referral.id)
              .is('first_payment_at', null)

            console.log(`[Referral] Commission created: R$${commissionAmount} for referral ${referral.id}`)
          }
        }
      }
    } catch (referralError) {
      console.error('[Referral] Commission error (non-blocking):', referralError)
    }
  }

  // ── First Sale Achievement (Badge "Iniciante") ──
  try {
    const producerId = orderData.product?.owner_id

    // ── Send external webhooks ──
    if (producerId) {
      try {
        await sendWebhook(producerId, 'payment.confirmed', {
          customer_email: deliveryCustomerEmail,
          customer_name: deliveryCustomerName,
          product_id: orderData.product_id,
          order_id: orderId,
          amount: orderData.amount,
        })
      } catch (webhookError) {
        console.error('[fulfillPaidOrder] External webhook failed (non-blocking):', webhookError)
      }

      // Push notification to producer
      try {
        const formattedAmount = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(orderData.amount) || 0)
        await sendPushToProducer(supabase, producerId, {
          title: 'Nova venda!',
          body: `${deliveryCustomerName} comprou ${product?.name || 'seu produto'} — ${formattedAmount}`,
          tag: 'flowyn-sale',
          url: '/dashboard/sales',
        })
      } catch (pushError) {
        console.error('[fulfillPaidOrder] Push notification failed (non-blocking):', pushError)
      }
    }
    if (producerId) {
      // Check if producer already has the "iniciante" badge
      const { data: existingBadge } = await supabase
        .from('user_achievements')
        .select('id')
        .eq('user_id', producerId)
        .eq('badge_type', 'iniciante')
        .maybeSingle()

      if (!existingBadge) {
        // Calculate total sales for this producer
        const { data: allOrders } = await supabase
          .from('orders')
          .select('amount, product:products!inner(owner_id)')
          .eq('product.owner_id', producerId)
          .eq('status', 'paid')

        const totalSales = (allOrders || []).reduce((sum: number, o: any) => sum + (o.amount || 0), 0)

        // Insert the iniciante badge
        await supabase.from('user_achievements').insert({
          user_id: producerId,
          badge_type: 'iniciante',
          total_sales_at_achievement: totalSales,
        })

        console.log(`[Achievement] Iniciante badge unlocked for producer ${producerId}`)

        // Send certificate email
        const { data: producerProfile } = await supabase
          .from('profiles')
          .select('full_name, email')
          .eq('id', producerId)
          .maybeSingle()

        if (producerProfile?.email) {
          const certificateUrl = `${getAppUrl()}/api/goals/certificate?badge=iniciante`
          await sendFirstSaleCertificateEmail({
            producerEmail: producerProfile.email,
            producerName: producerProfile.full_name || 'Produtor',
            certificateUrl,
            saleAmount: Number(orderData.amount) || 0,
          })
          console.log(`[Achievement] Certificate email sent to ${producerProfile.email}`)
        }
      }
    }
  } catch (achievementError) {
    console.error('[Achievement] First sale badge error (non-blocking):', achievementError)
  }

  return { skipped: false }
}

export async function revokePaidOrder(supabase: SupabaseAdmin, orderId: string, reason: string) {
  const { data: existingOrder } = await supabase
    .from('orders')
    .select('id, status, amount')
    .eq('id', orderId)
    .single()

  if (!existingOrder || existingOrder.status !== 'paid') {
    return { skipped: true }
  }

  const { data: orderData, error: orderError } = await supabase
    .from('orders')
    .update({
      status: 'refunded',
      asaas_status: reason,
      updated_at: new Date().toISOString(),
    })
    .eq('id', orderId)
    .eq('status', 'paid')
    .select('*, product:products(id, owner_id, product_type, delivery_type)')
    .single()

  if (orderError || !orderData) {
    return { skipped: true, error: orderError?.message }
  }

  const product = orderData.product as Product | null

  if (isAccessProduct(product?.product_type)) {
    const { data: privateCustomer } = await supabase
      .from('order_customer_private')
      .select('customer_email')
      .eq('order_id', orderId)
      .single()

    const email = privateCustomer?.customer_email || orderData.customer_email
    if (email && product) {
      const { data: student } = await supabase
        .from('student_access')
        .select('user_id')
        .eq('access_email', email)
        .eq('product_id', product.id)
        .maybeSingle()

      if (student?.user_id) {
        await supabase
          .from('student_access')
          .update({ revoked_at: new Date().toISOString(), revoked_reason: reason })
          .eq('user_id', student.user_id)
          .eq('product_id', product.id)
      }
    }
  }

  // Reembolso: corrige atribuição interna e avisa a Meta (valor negativo)
  await removeOrderAttribution(orderId).catch(() => {})
  try {
    const { data: privateCustomer } = await supabase
      .from('order_customer_private')
      .select('customer_name, customer_email, document_number, phone')
      .eq('order_id', orderId)
      .maybeSingle()
    const trackingParams = orderData.tracking_params as Record<string, string> | null | undefined
    await sendCapiRefundEvent({
      orderId,
      planId: orderData.plan_id,
      productId: orderData.product_id,
      producerId: (product as (Product & { owner_id?: string }) | null)?.owner_id || '',
      amount: Number(orderData.amount) || 0,
      customerEmail: privateCustomer?.customer_email || orderData.customer_email || '',
      customerPhone: privateCustomer?.phone || '',
      customerName: privateCustomer?.customer_name || orderData.customer_name || '',
      customerDocument: privateCustomer?.document_number || '',
      clientIp: orderData.client_ip || '127.0.0.1',
      userAgent: orderData.user_agent || 'Unknown',
      eventSourceUrl: `${getAppUrl()}/checkout/${orderData.plan_id}`,
      trackingParams,
      externalId: trackingParams?._fl_uid || undefined,
    })
  } catch (e) {
    console.error('[Refund] CAPI refund event failed:', e)
  }

  // Cancel any non-terminal referral commission for this payment
  await supabase
    .from('referral_commissions')
    .update({ status: 'cancelled' })
    .eq('payment_id', orderId)
    .in('status', ['pending', 'split', 'withdrawing'])

  return { skipped: false }
}
