import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { requireProPlan } from '@/lib/subscription'
import { verifyOrigin } from '@/lib/csrf'
import { orderGross, periodBoundsBr } from '@/lib/dashboard-metrics'

export async function POST(req: NextRequest) {
  const csrfError = verifyOrigin(req)
  if (csrfError) return csrfError

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await requireProPlan(user.id)
  } catch {
    return NextResponse.json({ error: 'Subscription required' }, { status: 403 })
  }

  try {
    const body = await req.json()
    const { ad_account_id, start_date, end_date, group_by } = body

    if (!ad_account_id || !start_date || !end_date) {
      return NextResponse.json({ error: 'ad_account_id, start_date, end_date required' }, { status: 400 })
    }

    // Período pela DATA DO PEDIDO (orders.created_at em Brasília), não pela
    // data de materialização da atribuição. Receita é a BRUTA do pedido
    // (orders.amount), não attributed_revenue (líquida).
    const { startTs, endTs } = periodBoundsBr(start_date, end_date)

    // Atribuições da conta, paginadas.
    const attributions: any[] = []
    const pageSize = 1000
    for (let page = 0; ; page++) {
      const { data, error } = await supabase
        .from('order_attributions')
        .select('order_id, campaign_id, utm_source, utm_medium, utm_content, click_id_type')
        .eq('ad_account_id', ad_account_id)
        .eq('user_id', user.id)
        .order('created_at', { ascending: true })
        .range(page * pageSize, page * pageSize + pageSize - 1)
      if (error) {
        return NextResponse.json({ error: 'Erro ao buscar atribuicoes.' }, { status: 500 })
      }
      attributions.push(...(data || []))
      if (!data || data.length < pageSize) break
    }

    // Pedidos correspondentes dentro do período, em lotes de IDs.
    const orderIds = [...new Set(attributions.map(a => a.order_id).filter(Boolean))]
    const grossByOrderId = new Map<string, number>()
    for (let i = 0; i < orderIds.length; i += 500) {
      const { data: orders, error } = await supabase
        .from('orders')
        .select('id, amount, created_at')
        .in('id', orderIds.slice(i, i + 500))
        .eq('status', 'paid')
        .gte('created_at', startTs)
        .lte('created_at', endTs)
      if (error) {
        return NextResponse.json({ error: 'Erro ao buscar pedidos.' }, { status: 500 })
      }
      for (const order of orders || []) {
        grossByOrderId.set(order.id, orderGross(order))
      }
    }

    const inPeriod = attributions.filter(a => grossByOrderId.has(a.order_id))

    // Fetch campaign names (escopo do usuário)
    const campaignIds = [...new Set(inPeriod.map(a => a.campaign_id))]
    const { data: campaigns } = campaignIds.length > 0
      ? await supabase
          .from('campaigns')
          .select('campaign_id, name')
          .eq('user_id', user.id)
          .in('campaign_id', campaignIds)
      : { data: [] }

    const campaignNames: Record<string, string> = {}
    for (const c of campaigns || []) {
      campaignNames[c.campaign_id] = c.name
    }

    // Group by the requested dimension
    const dimension = group_by || 'utm_source'
    const grouped: Record<string, { revenue: number; orders: number }> = {}

    for (const attr of inPeriod) {
      let key: string

      switch (dimension) {
        case 'utm_source':
          key = attr.utm_source || 'direct'
          break
        case 'utm_medium':
          key = attr.utm_medium || 'none'
          break
        case 'utm_content':
          key = attr.utm_content || 'none'
          break
        case 'campaign':
          key = campaignNames[attr.campaign_id] || attr.campaign_id
          break
        case 'click_id':
          key = attr.click_id_type || 'none'
          break
        default:
          key = attr.utm_source || 'direct'
      }

      if (!grouped[key]) {
        grouped[key] = { revenue: 0, orders: 0 }
      }
      grouped[key].revenue += grossByOrderId.get(attr.order_id) || 0
      grouped[key].orders += 1
    }

    // Sort by revenue descending
    const results = Object.entries(grouped)
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.revenue - a.revenue)

    return NextResponse.json({
      dimension,
      results,
      period: { start_date, end_date },
      period_basis: 'order_date',
      revenue_basis: 'gross',
    })
  } catch {
    return NextResponse.json({ error: 'Erro ao buscar atribuicoes.' }, { status: 500 })
  }
}
