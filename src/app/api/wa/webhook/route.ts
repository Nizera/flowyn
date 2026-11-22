import { after, NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { processWaAgentMessage } from '@/lib/wa-agent'

export const dynamic = 'force-dynamic'

const WA_WORKER_SECRET = process.env.WA_WORKER_SECRET || process.env.WORKER_SECRET || ''
const WA_WORKER_URL = process.env.WA_WORKER_URL || 'http://localhost:3001'

// POST /api/wa/webhook - Receber eventos do WA Worker
export async function POST(req: NextRequest) {
  try {
    // Autenticação
    const authHeader = req.headers.get('authorization')
    if (!WA_WORKER_SECRET || authHeader !== `Bearer ${WA_WORKER_SECRET}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const supabase = createAdminClient()

    const body = await req.json()
    const { type, data } = body

    if (!type || !data) {
      return NextResponse.json({ error: 'type and data are required' }, { status: 400 })
    }

    switch (type) {
      case 'connection_update':
      case 'session.connected':
      case 'session.disconnected':
        return await handleConnectionUpdate(supabase, data, type)
      case 'message':
      case 'message.received':
        return await handleMessage(supabase, data)
      case 'message_ack':
      case 'message.status':
        return await handleMessageAck(supabase, data)
      case 'chat_update':
        return await handleChatUpdate(supabase, data)
      case 'presence_update':
        return await handlePresenceUpdate(supabase, data)
      case 'qr':
        return await handleQR(supabase, data)
      default:
        console.warn('[WA Webhook] Unknown type:', type)
        return NextResponse.json({ success: true })
    }
  } catch (error) {
    console.error('[WA Webhook] Error:', error)
    return NextResponse.json({ error: 'Webhook error' }, { status: 500 })
  }
}

async function requireWrite(result: PromiseLike<{ error: { message: string } | null }>) {
  const { error } = await result
  if (error) throw new Error(error.message)
}

async function handleConnectionUpdate(supabase: any, data: any, type: string) {
  const { sessionId, userId, status: rawStatus, phoneNumber } = data

  const targetSessionId = sessionId || userId

  if (!targetSessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 })
  }

  let newStatus: string
  if (type === 'session.connected' || rawStatus === 'connected') {
    newStatus = 'connected'
  } else if (type === 'session.disconnected' || rawStatus === 'logged_out') {
    newStatus = 'disconnected'
  } else {
    newStatus = rawStatus === 'connected' ? 'connected' : 'disconnected'
  }

  const update: Record<string, unknown> = { status: newStatus }
  if (phoneNumber) update.phone_number = phoneNumber
  if (newStatus === 'connected') update.jid = null

  await requireWrite(supabase
    .from('wa_sessions')
    .update(update)
    .eq('id', targetSessionId))

  return NextResponse.json({ success: true })
}

async function handleMessage(supabase: any, data: any) {
  const { sessionId, userId, message, phone, pushName, content, messageId, timestamp } = data

  const targetSessionId = sessionId || userId

  if (!targetSessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 })
  }

  // Support both old format (message object) and new format (flat fields from worker)
  const msgId = message?.id || messageId
  const chatJid = message?.from || (phone ? `${phone}@s.whatsapp.net` : null)
  const isFromMe = message?.fromMe === true || message?.fromMe === 'true'
  const body = message?.body || content || ''
  const msgType = message?.type || 'text'
  const rawTimestamp = Number(message?.timestamp ?? timestamp ?? Date.now())
  const msgTimestamp = Number.isFinite(rawTimestamp) && rawTimestamp > 0
    ? Math.trunc(rawTimestamp < 1e12 ? rawTimestamp * 1000 : rawTimestamp)
    : Date.now()

  if (!chatJid || !msgId) {
    return NextResponse.json({ error: 'chatJid and messageId required' }, { status: 400 })
  }

  const { data: recorded, error } = await supabase.rpc('record_wa_message', {
    p_session_id: targetSessionId,
    p_message_id: msgId,
    p_chat_jid: chatJid,
    p_body: body,
    p_kind: msgType,
    p_media_url: message?.media || null,
    p_sender_name: pushName || message?.pushName || null,
    p_from_me: isFromMe,
    p_timestamp: msgTimestamp,
  })
  if (error) throw error

  if (recorded && !isFromMe && msgType === 'text' && typeof body === 'string' && body.trim() &&
      typeof chatJid === 'string' && chatJid.endsWith('@s.whatsapp.net')) {
    after(async () => {
      try {
        const { data: session, error: sessionError } = await supabase.from('wa_sessions')
          .select('user_id, status')
          .eq('id', targetSessionId)
          .maybeSingle()
        if (sessionError) throw sessionError
        if (session?.status !== 'connected') return

        const reply = await processWaAgentMessage(supabase, session.user_id, {
          session_id: targetSessionId,
          chat_jid: chatJid,
          message: body,
          contact_name: pushName || message?.pushName,
        }, true)
        if (reply?.action !== 'reply' || typeof reply.message !== 'string' || !reply.message.trim()) return

        const response = await fetch(`${WA_WORKER_URL}/api/messages/send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${WA_WORKER_SECRET}` },
          body: JSON.stringify({ sessionId: targetSessionId, to: chatJid, text: reply.message }),
          signal: AbortSignal.timeout(15000),
        })
        if (!response.ok) throw new Error(`Worker HTTP ${response.status}`)
        const sent = await response.json()
        if (sent.success !== true || !sent.messageId) throw new Error('Worker did not confirm the agent reply')
        await requireWrite(supabase.rpc('record_wa_message', {
          p_session_id: targetSessionId,
          p_message_id: sent.messageId,
          p_chat_jid: chatJid,
          p_body: reply.message,
          p_kind: 'text',
          p_media_url: null,
          p_sender_name: null,
          p_from_me: true,
          p_timestamp: Date.now(),
        }))
      } catch (error) {
        console.error('[WA Webhook] Agent reply failed:', error)
      }
    })
  }

  return NextResponse.json({ success: true })
}

async function handleMessageAck(supabase: any, data: any) {
  const { sessionId, userId, messageId, ack, status: workerStatus } = data

  if (!messageId) {
    return NextResponse.json({ error: 'messageId required' }, { status: 400 })
  }

  // Baileys ack values: 1=SENT, 2=DELIVERED, 3=READ, 4=PLAYED
  // Worker may also send pre-mapped status string
  let status: string
  if (workerStatus) {
    status = workerStatus
  } else if (ack === 1) {
    status = 'sent'
  } else if (ack === 2) {
    status = 'delivered'
  } else if (ack === 3) {
    status = 'read'
  } else {
    status = 'sent'
  }

  const targetSessionId = sessionId || userId

  await requireWrite(supabase
    .from('wa_messages')
    .update({ status })
    .eq('id', messageId)
    .eq('session_id', targetSessionId))

  return NextResponse.json({ success: true })
}

async function handleChatUpdate(supabase: any, data: any) {
  const { sessionId, chat } = data

  if (!sessionId || !chat) {
    return NextResponse.json({ error: 'sessionId and chat required' }, { status: 400 })
  }

  await requireWrite(supabase
    .from('wa_chats')
    .upsert({
      session_id: sessionId,
      chat_jid: chat.jid,
      name: chat.name || null,
      last_message: chat.lastMessage || null,
      last_message_at: chat.lastMessageAt || Date.now(),
      unread_count: chat.unreadCount || 0,
      is_group: chat.isGroup || false,
    }, { onConflict: 'session_id,chat_jid' }))

  return NextResponse.json({ success: true })
}

async function handlePresenceUpdate(supabase: any, data: any) {
  // Presence updates are transient, no need to persist
  return NextResponse.json({ success: true })
}

async function handleQR(supabase: any, data: {
  sessionId: string
  qr: string
  attempt: number
}) {
  const { sessionId } = data

  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 })
  }

  await requireWrite(supabase
    .from('wa_sessions')
    .update({ status: 'qr_pending' })
    .eq('id', sessionId))

  return NextResponse.json({ success: true })
}
