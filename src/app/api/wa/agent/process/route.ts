import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { processWaAgentMessage } from '@/lib/wa-agent'

export const dynamic = 'force-dynamic'

// POST /api/wa/agent/process - Processar mensagem com agente IA
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()

    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await req.json()
    const { session_id, chat_jid, message, contact_name, product_id } = body

    if (!session_id || !chat_jid || !message) {
      return NextResponse.json(
        { error: 'session_id, chat_jid, and message are required' },
        { status: 400 }
      )
    }

    const result = await processWaAgentMessage(supabase, user.id, {
      session_id, chat_jid, message, contact_name, product_id,
    })
    return NextResponse.json(result || { action: 'reply', message: 'Agente não configurado' })
  } catch (error) {
    console.error('[WA Agent Process] error:', error)
    return NextResponse.json(
      { action: 'reply', message: 'Erro ao processar mensagem' },
      { status: 500 }
    )
  }
}
