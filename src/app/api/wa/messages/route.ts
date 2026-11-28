import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'

import { evolutionEnabled, sendEvolutionText } from '@/lib/wa-evolution'

export const dynamic = 'force-dynamic'

const WA_WORKER_URL = process.env.WA_WORKER_URL || 'http://localhost:3001'
const WA_WORKER_SECRET = process.env.WA_WORKER_SECRET || process.env.WORKER_SECRET || ''

// POST /api/wa/messages - Enviar mensagem
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await req.json()
    const { session_id, chat_jid, to_jid, body: messageBody, kind, media_url, quoted_id } = body

    if (!session_id || !chat_jid || !to_jid || !messageBody) {
      return NextResponse.json(
        { error: 'session_id, chat_jid, to_jid, and body are required' },
        { status: 400 }
      )
    }

    // Verificar se a sessão existe e pertence ao usuário
    const { data: session, error: sessionError } = await supabase
      .from('wa_sessions')
      .select('id, status, jid')
      .eq('id', session_id)
      .eq('user_id', user.id)
      .single()

    if (sessionError || !session) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    }

    if (session.status !== 'connected') {
      return NextResponse.json(
        { error: 'Session is not connected' },
        { status: 400 }
      )
    }

    if (evolutionEnabled && ((kind && kind !== 'text') || media_url || quoted_id)) {
      return NextResponse.json({ error: 'A conexão Evolution aceita mensagens de texto simples.' }, { status: 400 })
    }
    const admin = createAdminClient()
    const messageId = crypto.randomUUID()
    const timestamp = Date.now()

    // Inserir mensagem no banco
    const { data: message, error: insertError } = await admin
      .from('wa_messages')
      .insert({
        id: messageId,
        session_id,
        chat_jid,
        from_jid: session.jid || session_id,
        to_jid,
        body: messageBody,
        kind: kind || 'text',
        media_url: media_url || null,
        quoted_id: quoted_id || null,
        is_from_me: true,
        status: 'pending',
        timestamp,
      })
      .select()
      .single()

    if (insertError) throw insertError

    let providerMessageId: string
    try {
      if (evolutionEnabled) {
        providerMessageId = await sendEvolutionText(session_id, to_jid, messageBody)
      } else {
        const response = await fetch(`${WA_WORKER_URL}/api/messages/send`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${WA_WORKER_SECRET}`,
          },
          body: JSON.stringify({
            sessionId: session_id,
            to: to_jid,
            text: messageBody,
            type: kind || 'text',
            media: media_url,
          }),
          signal: AbortSignal.timeout(15000),
        })
        if (!response.ok) throw new Error(`Worker HTTP ${response.status}`)
        const result = await response.json()
        if (result.success !== true || typeof result.messageId !== 'string' || !result.messageId) {
          throw new Error('Worker did not confirm the message')
        }
        providerMessageId = result.messageId
      }
    } catch (error) {
      console.error('[WA Messages] Worker send failed:', error)
      const { error: updateError } = await admin
        .from('wa_messages')
        .update({ status: 'failed' })
        .eq('session_id', session_id)
        .eq('id', messageId)
      if (updateError) console.error('[WA Messages] Failed to record send error:', updateError)
      return NextResponse.json({ error: 'O worker não confirmou o envio.' }, { status: 502 })
    }

    const { error: statusError } = await admin
      .from('wa_messages')
      .update({ id: providerMessageId, status: 'sent' })
      .eq('session_id', session_id)
      .eq('id', messageId)
    if (statusError) console.error('[WA Messages] Failed to record confirmed send:', statusError)

    // Atualizar último mensagem do chat
    await supabase
      .from('wa_chats')
      .update({
        last_message: messageBody.substring(0, 100),
        last_message_at: timestamp,
      })
      .eq('session_id', session_id)
      .eq('chat_jid', chat_jid)

    return NextResponse.json({ message: { ...message, id: providerMessageId, status: 'sent' } }, { status: 201 })
  } catch (error) {
    console.error('[WA Messages] POST error:', error)
    return NextResponse.json(
      { error: 'Failed to send message' },
      { status: 500 }
    )
  }
}
