import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { brDateKey, periodBoundsBr } from '@/lib/dashboard-metrics'

export const dynamic = 'force-dynamic'

// GET /api/wa/dashboard/stats - Estatísticas do dashboard
export async function GET(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Buscar session_ids do usuário
    const { data: userSessions, error: sessionsError } = await supabase
      .from('wa_sessions')
      .select('id')
      .eq('user_id', user.id)

    if (sessionsError) {
      return NextResponse.json({ error: 'Failed to fetch stats' }, { status: 500 })
    }

    const sessionIds = userSessions?.map(s => s.id) || []

    if (sessionIds.length === 0) {
      return NextResponse.json({
        stats: {
          active_sessions: 0,
          messages_today: 0,
          active_chats: 0,
          unread_messages: 0,
          closed_today: 0,
          waiting_chats: 0,
        }
      })
    }

    // "Hoje" e o dia civil em America/Sao_Paulo, nao 24h moveis.
    const todayBr = brDateKey(new Date().toISOString())
    const { startTs } = periodBoundsBr(todayBr, todayBr)
    const startMs = Date.parse(startTs)
    const endMs = startMs + 24 * 60 * 60 * 1000
    const endTs = new Date(endMs).toISOString()

    const [
      sessionsResult,
      messagesResult,
      chatsResult,
      closedResult,
      waitingResult,
    ] = await Promise.all([
      // Sessões ativas
      supabase
        .from('wa_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('status', 'connected'),

      // Mensagens de hoje (dia BR; timestamp e epoch ms)
      supabase
        .from('wa_messages')
        .select('id', { count: 'exact', head: true })
        .in('session_id', sessionIds)
        .gte('timestamp', startMs)
        .lt('timestamp', endMs),

      // Chats abertos
      supabase
        .from('wa_chats')
        .select('id', { count: 'exact', head: true })
        .in('session_id', sessionIds)
        .eq('status', 'open'),

      // Fechados hoje (dia BR)
      supabase
        .from('wa_chats')
        .select('id', { count: 'exact', head: true })
        .in('session_id', sessionIds)
        .eq('status', 'closed')
        .gte('updated_at', startTs)
        .lt('updated_at', endTs),

      // Aguardando
      supabase
        .from('wa_chats')
        .select('id', { count: 'exact', head: true })
        .in('session_id', sessionIds)
        .eq('status', 'waiting'),
    ])

    const results = [sessionsResult, messagesResult, chatsResult, closedResult, waitingResult]
    if (results.some(r => r.error)) {
      return NextResponse.json({ error: 'Failed to fetch stats' }, { status: 500 })
    }

    // Nao lidas = soma de unread_count (nao numero de chats com nao lidas).
    let unreadMessages = 0
    const PAGE_SIZE = 1000
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: page, error } = await supabase
        .from('wa_chats')
        .select('unread_count')
        .in('session_id', sessionIds)
        .gt('unread_count', 0)
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1)

      if (error) {
        return NextResponse.json({ error: 'Failed to fetch stats' }, { status: 500 })
      }
      unreadMessages += (page ?? []).reduce((sum, c) => sum + (Number(c.unread_count) || 0), 0)
      if (!page || page.length < PAGE_SIZE) break
    }

    const stats = {
      active_sessions: sessionsResult.count || 0,
      messages_today: messagesResult.count || 0,
      active_chats: chatsResult.count || 0,
      unread_messages: unreadMessages,
      closed_today: closedResult.count || 0,
      waiting_chats: waitingResult.count || 0,
    }

    return NextResponse.json({ stats })
  } catch (error) {
    console.error('[WA Dashboard] GET error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch stats' },
      { status: 500 }
    )
  }
}
