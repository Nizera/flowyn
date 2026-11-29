import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { evolutionEnabled, evolutionState, sendEvolutionText } from './wa-evolution'

const directJid = /^\d{7,15}@s\.whatsapp\.net$/
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export function matchesCheckoutPhone(phone: string, jid: string) {
  if (!directJid.test(jid)) return false
  const number = jid.split('@')[0]
  return phone === number || ((phone.length === 10 || phone.length === 11) && number === '55' + phone)
}

export async function linkWaCheckout(
  db: SupabaseClient, reply: string, planId: string, sessionId: string, jid: string,
) {
  const checkout = `https://www.flowyn.com.br/checkout/${planId}`
  if (!directJid.test(jid) || !reply.includes(checkout)) return reply
  const { data, error } = await db.from('wa_checkout_links')
    .insert({ plan_id: planId, session_id: sessionId, chat_jid: jid }).select('id').single()
  if (error || !data) {
    console.error('[WA Checkout] Link unavailable:', error?.code)
    return reply
  }
  return reply.replaceAll(checkout, `${checkout}?wa_ref=${data.id}`)
}

export async function registerWaOrderNotice(
  db: SupabaseClient, reference: unknown, orderId: string, planId: string, ownerId: string, phone: string,
) {
  if (typeof reference !== 'string' || !uuid.test(reference)) return
  const { data: link, error } = await db.from('wa_checkout_links')
    .select('session_id, chat_jid, session:wa_sessions!inner(user_id)')
    .eq('id', reference).eq('plan_id', planId).eq('session.user_id', ownerId)
    .gt('expires_at', new Date().toISOString()).maybeSingle()
  if (error) throw error
  if (!link || !matchesCheckoutPhone(phone, link.chat_jid)) return
  const { error: insertError } = await db.from('wa_order_notices')
    .upsert({ order_id: orderId, session_id: link.session_id, chat_jid: link.chat_jid },
      { onConflict: 'order_id', ignoreDuplicates: true })
  if (insertError) throw insertError
}

export async function sendWaOrderNotice(db: SupabaseClient, orderId: string) {
  if (!evolutionEnabled) return
  const { data: notice, error } = await db.from('wa_order_notices')
    .select('session_id, chat_jid, order:orders!inner(status, delivery_state, product:products!inner(name, owner_id)), session:wa_sessions!inner(user_id)')
    .eq('order_id', orderId).eq('status', 'pending')
    .lte('next_attempt_at', new Date().toISOString())
    .eq('order.status', 'paid').eq('order.delivery_state', 'completed').maybeSingle()
  if (error) throw error
  if (!notice) return
  const order = Array.isArray(notice.order) ? notice.order[0] : notice.order
  const product = Array.isArray(order?.product) ? order.product[0] : order?.product
  const session = Array.isArray(notice.session) ? notice.session[0] : notice.session
  if (!product || product.owner_id !== session?.user_id) return

  const { data: claim, error: claimError } = await db.from('wa_order_notices')
    .update({ status: 'sending' }).eq('order_id', orderId).eq('status', 'pending')
    .lte('next_attempt_at', new Date().toISOString()).select('order_id').maybeSingle()
  if (claimError) throw claimError
  if (!claim) return

  let state: string | null = null
  try { state = await evolutionState(notice.session_id) } catch { /* No message was attempted. */ }
  if (state !== 'open') {
    const { error: retryError } = await db.from('wa_order_notices')
      .update({ status: 'pending', next_attempt_at: new Date(Date.now() + 300_000).toISOString() })
      .eq('order_id', orderId).eq('status', 'sending')
    if (retryError) throw retryError
    return
  }

  const body = `Pagamento confirmado! Enviamos o acesso a ${product.name} para o e-mail informado na compra. Se precisar de ajuda para encontrar o material, pode responder por aqui.`
  let messageId: string
  try {
    messageId = await sendEvolutionText(notice.session_id, notice.chat_jid, body)
  } catch (sendError) {
    const { error: markError } = await db.from('wa_order_notices')
      .update({ status: 'uncertain' }).eq('order_id', orderId).eq('status', 'sending')
    if (markError) throw markError
    throw sendError
  }

  const { error: sentError } = await db.from('wa_order_notices')
    .update({ status: 'sent', provider_message_id: messageId }).eq('order_id', orderId).eq('status', 'sending')
  if (sentError) throw sentError
  const { error: logError } = await db.rpc('record_wa_message', {
    p_session_id: notice.session_id, p_message_id: messageId, p_chat_jid: notice.chat_jid,
    p_body: body, p_kind: 'text', p_media_url: null, p_sender_name: null,
    p_from_me: true, p_timestamp: Date.now(),
  })
  if (logError) throw logError
}

export async function retryWaOrderNotices(db: SupabaseClient) {
  if (!evolutionEnabled) return
  const { data, error } = await db.from('wa_order_notices')
    .select('order_id, order:orders!inner(status, delivery_state)')
    .eq('status', 'pending').eq('order.status', 'paid').eq('order.delivery_state', 'completed')
    .lte('next_attempt_at', new Date().toISOString()).order('next_attempt_at').limit(5)
  if (error) throw error
  const results = await Promise.allSettled((data || []).map(row => sendWaOrderNotice(db, row.order_id)))
  for (const result of results) {
    if (result.status === 'rejected') console.error('[WA Checkout] Notice retry failed')
  }
}
