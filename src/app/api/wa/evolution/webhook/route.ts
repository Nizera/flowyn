import { after, NextResponse } from 'next/server'
import { safeBearerCompare } from '@/lib/safe-bearer-compare'
import { evolutionEnabled, evolutionSessionId, sendEvolutionText } from '@/lib/wa-evolution'
import { linkWaCheckout } from '@/lib/wa-order-notices'
import { processWaAgentMessage } from '@/lib/wa-agent'
import { createAdminClient } from '@/utils/supabase/admin'

export async function POST(request: Request) {
  if (!evolutionEnabled || !safeBearerCompare(
    request.headers.get('authorization') || '',
    process.env.EVOLUTION_WEBHOOK_SECRET || '',
  )) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const payload = await request.json()
    const sessionId = evolutionSessionId(payload?.instance)
    if (!sessionId) return NextResponse.json({ ignored: true })

    const supabase = createAdminClient()
    const { data: session, error } = await supabase.from('wa_sessions')
      .select('id, user_id, status, allow_groups').eq('id', sessionId).maybeSingle()
    if (error) throw error
    if (!session) return NextResponse.json({ ignored: true })

    const { data, event } = payload
    if (event === 'connection.update') {
      const status = { open: 'connected', close: 'disconnected' }[data?.state as 'open' | 'close']
      if (status) {
        const { error: updateError } = await supabase.from('wa_sessions')
          .update({ status }).eq('id', sessionId)
        if (updateError) throw updateError
      }
    }

    if (event === 'messages.upsert') {
      const messages = Array.isArray(data) ? data : [data]
      for (const item of messages) {
        const key = item?.key
        const body = item?.message?.conversation ?? item?.message?.extendedTextMessage?.text
        const jid = [key?.remoteJidAlt, key?.remoteJid].find(value =>
          typeof value === 'string' && (
            /^\d+@s\.whatsapp\.net$/.test(value) ||
            (session.allow_groups && value.endsWith('@g.us'))
          ),
        )
        if (key?.fromMe !== false || typeof key.id !== 'string' || !jid || typeof body !== 'string') continue
        const date = Number(item.messageTimestamp)
        const { data: recorded, error: writeError } = await supabase.rpc('record_wa_message', {
          p_session_id: sessionId,
          p_message_id: key.id,
          p_chat_jid: jid,
          p_body: body,
          p_kind: 'text',
          p_media_url: null,
          p_sender_name: typeof item.pushName === 'string' ? item.pushName : null,
          p_from_me: false,
          p_timestamp: Number.isSafeInteger(date) && date > 0 ? date * (date < 1e12 ? 1000 : 1) : Date.now(),
        })
        if (writeError) throw writeError
        if (recorded !== true || session.status !== 'connected' ||
            !jid.endsWith('@s.whatsapp.net') || !body.trim()) continue

        after(async () => {
          try {
            const { data: chat, error: chatError } = await supabase.from('wa_chats')
              .select('status').eq('session_id', sessionId).eq('chat_jid', jid).single()
            if (chatError) throw chatError
            if (chat.status === 'closed') return

            const reply = await processWaAgentMessage(supabase, session.user_id, {
              session_id: sessionId, chat_jid: jid, message: body, incoming_message_id: key.id,
            }, true, true)
            if (reply?.action !== 'reply' || typeof reply.message !== 'string' || !reply.message.trim()) return
            const outgoingBody = reply.checkout_plan_id
              ? await linkWaCheckout(supabase, reply.message, reply.checkout_plan_id, sessionId, jid)
              : reply.message
            const replyId = await sendEvolutionText(sessionId, jid, outgoingBody)
            const { error: replyError } = await supabase.rpc('record_wa_message', {
              p_session_id: sessionId, p_message_id: replyId, p_chat_jid: jid,
              p_body: outgoingBody, p_kind: 'text', p_media_url: null,
              p_sender_name: null, p_from_me: true, p_timestamp: Date.now(),
            })
            if (replyError) throw replyError
          } catch (agentError) {
            console.error('[WA Evolution] Agent reply failed:', agentError)
          }
        })
      }
    }

    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('[WA Evolution] Webhook error:', error)
    return NextResponse.json({ error: 'Webhook error' }, { status: 500 })
  }
}
