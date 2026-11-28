import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'

import { evolutionEnabled, pairEvolution } from '@/lib/wa-evolution'

export const dynamic = 'force-dynamic'

const WA_WORKER_URL = process.env.WA_WORKER_URL || 'http://localhost:3001'
const WA_WORKER_SECRET = process.env.WA_WORKER_SECRET || process.env.WORKER_SECRET || ''

// POST /api/wa/sessions/[id]/pair - Gerar QR Code
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params

    // Verificar se a sessão existe e pertence ao usuário
    const { data: session, error: fetchError } = await supabase
      .from('wa_sessions')
      .select('id, status')
      .eq('id', id)
      .eq('user_id', user.id)
      .single()

    if (fetchError || !session) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    }

    if (evolutionEnabled) {
      const result = await pairEvolution(id)
      let update = createAdminClient().from('wa_sessions')
        .update({ status: result.status }).eq('id', id).eq('user_id', user.id)
      if (result.status === 'qr_pending') update = update.neq('status', 'connected')
      const { error } = await update
      if (error) throw error
      return NextResponse.json(result)
    }

    if (session.status === 'connected') {
      return NextResponse.json(
        { error: 'Session is already connected' },
        { status: 400 }
      )
    }

    // Chamar WA Worker para gerar QR Code
    const response = await fetch(`${WA_WORKER_URL}/api/sessions/${id}/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${WA_WORKER_SECRET}`,
      },
    })

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ message: 'Worker error' }))
      return NextResponse.json(
        { error: errorData.message || 'Failed to pair session' },
        { status: response.status }
      )
    }

    await response.json()

    // O Baileys gera o QR de forma assíncrona — poll até ficar pronto
    let qr: string | null = null
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500))
      const qrRes = await fetch(`${WA_WORKER_URL}/api/sessions/${id}/qr`, {
        headers: { Authorization: `Bearer ${WA_WORKER_SECRET}` },
      })
      if (qrRes.ok) {
        const qrData = await qrRes.json()
        if (qrData.qr) {
          qr = qrData.qr
          break
        }
      }
    }

    const { error: updateError } = await createAdminClient()
      .from('wa_sessions')
      .update({ status: 'qr_pending' })
      .eq('id', id)
      .eq('user_id', user.id)
      .neq('status', 'connected')
    if (updateError) throw updateError

    return NextResponse.json({ status: 'qr_pending', qr })
  } catch (error) {
    console.error('[WA Sessions] PAIR error:', error)
    return NextResponse.json(
      { error: 'Failed to pair session' },
      { status: 500 }
    )
  }
}
