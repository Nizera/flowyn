import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { todayBr } from '@/lib/date-br'
import { matchTrackingToEntities, type AttributionEntities } from '@/lib/attribution-match'
import {
  toNumber, ratioOrNull, ctrAll, cpcAll, cpm, cpa, roas as roasOf, costPerMessagingConversation,
  orderGross, orderNet, isWhatsAppTracking, isCtwaTracking,
  periodBoundsBr, brDateKey, eachDay, isAggregatedInsightRow,
} from '@/lib/dashboard-metrics'

const PAGE_SIZE = 1000

type OrderRow = {
  id: string
  status: string | null
  amount: string | number | null
  net_value: string | number | null
  tracking_params: Record<string, string> | null
  created_at: string
  customer_name: string | null
  product_id: string | null
  product: { name?: string | null; owner_id?: string } | { name?: string | null; owner_id?: string }[] | null
}

type InsightRow = {
  ad_account_id: string
  campaign_id: string
  campaign_name: string | null
  spend: string | number | null
  impressions: number | null
  clicks: number | null
  date: string
  messaging_conversations_started?: string | number | null
  publisher_platform?: string | null
  platform_position?: string | null
  impression_device?: string | null
}

/** Busca todas as páginas (.range em loop) de uma query Supabase. */
async function fetchAllPages<T>(buildQuery: () => any): Promise<T[]> {
  const rows: T[] = []
  for (let page = 0; ; page++) {
    const { data, error } = await buildQuery().range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    rows.push(...((data || []) as T[]))
    if (!data || data.length < PAGE_SIZE) break
  }
  return rows
}

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { searchParams } = new URL(req.url)
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
  const today = todayBr()
  const defaultStart = `${today.slice(0, 4)}-01-01`

  let startDate = searchParams.get('start_date') || defaultStart
  let endDate = searchParams.get('end_date') || today
  if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
    return NextResponse.json({ error: 'Invalid date format' }, { status: 400 })
  }
  if (startDate > endDate) {
    const tmp = startDate; startDate = endDate; endDate = tmp
  }
  const spanDays = (new Date(endDate).getTime() - new Date(startDate).getTime()) / 86_400_000
  if (spanDays > 365) {
    return NextResponse.json({ error: 'Date range cannot exceed 365 days' }, { status: 400 })
  }

  const adAccountId = searchParams.get('ad_account_id')
  if (adAccountId && !/^\d+$/.test(adAccountId)) {
    return NextResponse.json({ error: 'Invalid ad_account_id' }, { status: 400 })
  }

  const campaignIdsParam = searchParams.get('campaign_ids')
  const campaignIdsFilter = campaignIdsParam
    ? campaignIdsParam.split(',').map(s => s.trim()).filter(Boolean)
    : null
  const hasCampaignFilter = campaignIdsFilter !== null && campaignIdsFilter.length > 0
  const selectedCampaignIds = hasCampaignFilter ? new Set(campaignIdsFilter) : null

  const admin = createAdminClient()

  try {
    // 1. Contas do dono PRIMEIRO: insights (admin client, sem RLS) nunca são
    //    consultados sem escopo de dono. Sem ad_accounts, insights = [] e os
    //    pedidos continuam sendo exibidos.
    const ownedAccounts = await fetchAllPages<{ ad_account_id: string; last_sync_at: string | null }>(() =>
      admin
        .from('ad_accounts')
        .select('ad_account_id, last_sync_at')
        .eq('user_id', user.id)
        .order('ad_account_id', { ascending: true })
    )
    const ownedAccountIds = ownedAccounts.map(a => a.ad_account_id)

    if (adAccountId && !ownedAccountIds.includes(adAccountId)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const scopedAccounts = adAccountId
      ? ownedAccounts.filter(a => a.ad_account_id === adAccountId)
      : ownedAccounts
    const lastSyncAt = scopedAccounts
      .map(a => a.last_sync_at)
      .filter((v): v is string => !!v)
      .sort()
      .at(-1) || null

    // 2. Configuração de custos
    const { data: costConfig } = await supabase
      .from('cost_configurations')
      .select('tax_percentage, product_costs')
      .eq('user_id', user.id)
      .maybeSingle()

    const taxPercentage = toNumber(costConfig?.tax_percentage)
    const productCosts: { product_id?: string; cost?: string | number }[] =
      Array.isArray(costConfig?.product_costs) ? costConfig.product_costs : []

    // 3. Entidades do usuário para matching (todas, não só as com insight)
    const [campaignRows, adSetRows, adRows] = await Promise.all([
      fetchAllPages<{ campaign_id: string; ad_account_id: string; name: string | null; sync_enabled: boolean | null }>(() =>
        admin.from('campaigns')
          .select('campaign_id, ad_account_id, name, sync_enabled')
          .eq('user_id', user.id)
          .order('campaign_id', { ascending: true })
      ),
      fetchAllPages<AttributionEntities['adSets'][number]>(() =>
        admin.from('ad_sets')
          .select('ad_set_id, campaign_id, ad_account_id')
          .eq('user_id', user.id)
          .order('ad_set_id', { ascending: true })
      ),
      fetchAllPages<AttributionEntities['ads'][number]>(() =>
        admin.from('ads')
          .select('ad_id, ad_set_id, campaign_id, ad_account_id')
          .eq('user_id', user.id)
          .order('ad_id', { ascending: true })
      ),
    ])

    const disabledCampaignIds = new Set(
      campaignRows.filter(c => c.sync_enabled === false).map(c => c.campaign_id)
    )
    const entities: AttributionEntities = {
      campaigns: campaignRows.map(c => ({ campaign_id: c.campaign_id, ad_account_id: c.ad_account_id, name: c.name })),
      adSets: adSetRows,
      ads: adRows,
    }
    const campaignNameById = new Map(campaignRows.map(c => [c.campaign_id, c.name]))
    const syncedCampaigns = new Set(
      campaignRows.filter(c => c.sync_enabled !== false).map(c => c.campaign_id)
    ).size

    // 4. Insights SOMENTE do cache do sync (sem fallback ao vivo na Meta),
    //    escopados às contas do dono, paginados, só linhas agregadas
    //    (breakdown placement/device não entra para não duplicar gasto).
    let insights: InsightRow[] = []
    if (ownedAccountIds.length > 0) {
      const accountScope = adAccountId ? [adAccountId] : ownedAccountIds
      const buildInsightsQuery = (cols: string) => () => {
        let query = admin
          .from('ad_insights_cache')
          .select(cols)
          .eq('insight_level', 'campaign')
          .in('ad_account_id', accountScope)
          .gte('date', startDate)
          .lte('date', endDate)
          .order('date', { ascending: true })
          .order('campaign_id', { ascending: true })
        if (selectedCampaignIds) query = query.in('campaign_id', [...selectedCampaignIds])
        return query
      }
      const BASE_COLS = 'ad_account_id, campaign_id, campaign_name, spend, impressions, clicks, date'
      const DIM_COLS = 'publisher_platform, platform_position, impression_device'
      const MSG_COL = 'messaging_conversations_started'
      try {
        insights = await fetchAllPages<InsightRow>(buildInsightsQuery(`${BASE_COLS}, ${MSG_COL}, ${DIM_COLS}`))
      } catch (err) {
        // Colunas de breakdown e/ou de conversas podem não existir ainda
        // (migrations pendentes): degrada em cascata até o select mínimo.
        // Sem as colunas de breakdown, todas as linhas são agregadas.
        if (!/publisher_platform|platform_position|impression_device|messaging_conversations_started|column/i.test(String(err))) throw err
        try {
          insights = await fetchAllPages<InsightRow>(buildInsightsQuery(`${BASE_COLS}, ${DIM_COLS}`))
        } catch (err2) {
          if (!/publisher_platform|platform_position|impression_device|messaging_conversations_started|column/i.test(String(err2))) throw err2
          insights = await fetchAllPages<InsightRow>(buildInsightsQuery(BASE_COLS))
        }
      }
      insights = insights.filter(i => isAggregatedInsightRow(i) && !disabledCampaignIds.has(i.campaign_id))
    }

    // 5. Pedidos do período (limites em Brasília), select enxuto, paginado
    const { startTs, endTs } = periodBoundsBr(startDate, endDate)
    const orders = await fetchAllPages<OrderRow>(() =>
      supabase
        .from('orders')
        .select('id, status, amount, net_value, tracking_params, created_at, customer_name, product_id, product:products!inner(name, owner_id)')
        .eq('product.owner_id', user.id)
        .gte('created_at', startTs)
        .lte('created_at', endTs)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
    )

    // 6. Classificação de cada pedido (partição sem dupla contagem):
    //    - whatsapp: canal WhatsApp (ctwa_clid = originado de anúncio);
    //    - attributed: match Meta (IDs explícitos > utm_campaign ID/nome > src),
    //      respeitando filtro de campanhas, conta e campanhas desativadas;
    //    - untracked: resto.
    //    tracked = attributed + ctwa (WhatsApp de anúncio entra no ROAS).
    type Classification =
      | { kind: 'whatsapp'; ctwa: boolean }
      | { kind: 'attributed'; campaignId: string }
      | { kind: 'untracked' }

    function classify(order: OrderRow): Classification {
      const tp = order.tracking_params
      if (isWhatsAppTracking(tp)) return { kind: 'whatsapp', ctwa: isCtwaTracking(tp) }
      const match = matchTrackingToEntities(tp, entities)
      if (
        match
        && !disabledCampaignIds.has(match.campaignId)
        && (!selectedCampaignIds || selectedCampaignIds.has(match.campaignId))
        && (!adAccountId || match.adAccountId === adAccountId)
      ) {
        return { kind: 'attributed', campaignId: match.campaignId }
      }
      return { kind: 'untracked' }
    }

    const classified = orders.map(order => ({ order, cls: classify(order) }))
    const isTracked = (cls: Classification) =>
      cls.kind === 'attributed' || (cls.kind === 'whatsapp' && cls.ctwa)

    // 7. Agregados de pedidos pagos — base única BRUTA (amount).
    //    Líquido (net_value) só entra no lucro.
    let attributedOrders = 0
    let attributedRevenue = 0
    let whatsappOrders = 0
    let whatsappRevenue = 0
    let ctwaOrders = 0
    let ctwaRevenue = 0
    let trackedNetRevenue = 0
    let totalSales = 0
    let totalPaidOrders = 0
    const trackedProductIds = new Set<string>()
    const campaignOrders = new Map<string, { orders: number; revenue: number }>()
    const revenueByDay = new Map<string, number>()

    for (const { order, cls } of classified) {
      if (order.status !== 'paid') continue
      const gross = orderGross(order)
      totalSales += gross
      totalPaidOrders++

      if (cls.kind === 'whatsapp') {
        whatsappOrders++
        whatsappRevenue += gross
        if (cls.ctwa) {
          ctwaOrders++
          ctwaRevenue += gross
        }
      } else if (cls.kind === 'attributed') {
        attributedOrders++
        attributedRevenue += gross
        const entry = campaignOrders.get(cls.campaignId) || { orders: 0, revenue: 0 }
        entry.orders++
        entry.revenue += gross
        campaignOrders.set(cls.campaignId, entry)
      }

      if (isTracked(cls)) {
        trackedNetRevenue += orderNet(order)
        if (order.product_id) trackedProductIds.add(order.product_id)
        const day = brDateKey(order.created_at)
        revenueByDay.set(day, (revenueByDay.get(day) || 0) + gross)
      }
    }

    const trackedOrders = attributedOrders + ctwaOrders
    const trackedRevenue = attributedRevenue + ctwaRevenue
    // Mesma base bruta dos três termos: nunca negativo por mistura bruto/líquido.
    const untrackedOrders = totalPaidOrders - attributedOrders - whatsappOrders
    const untrackedRevenue = totalSales - attributedRevenue - whatsappRevenue

    // 8. Gasto / impressões / cliques (todos) do cache
    type CampaignAgg = {
      campaign_id: string
      campaign_name: string
      spend: number
      impressions: number
      clicks: number
      messaging_conversations: number
    }
    const campaignSpendMap = new Map<string, CampaignAgg>()
    const spendByDay = new Map<string, number>()
    for (const insight of insights) {
      const spend = toNumber(insight.spend)
      let entry = campaignSpendMap.get(insight.campaign_id)
      if (!entry) {
        entry = {
          campaign_id: insight.campaign_id,
          campaign_name: insight.campaign_name || campaignNameById.get(insight.campaign_id) || '',
          spend: 0,
          impressions: 0,
          clicks: 0,
          messaging_conversations: 0,
        }
        campaignSpendMap.set(insight.campaign_id, entry)
      }
      entry.spend += spend
      entry.impressions += insight.impressions || 0
      entry.clicks += insight.clicks || 0
      entry.messaging_conversations += toNumber(insight.messaging_conversations_started)
      spendByDay.set(insight.date, (spendByDay.get(insight.date) || 0) + spend)
    }
    // Campanhas com pedidos atribuídos mas sem insight no período também
    // aparecem na tabela (receita sem gasto), para a soma fechar com o total.
    for (const campaignId of campaignOrders.keys()) {
      if (!campaignSpendMap.has(campaignId)) {
        campaignSpendMap.set(campaignId, {
          campaign_id: campaignId,
          campaign_name: campaignNameById.get(campaignId) || '',
          spend: 0,
          impressions: 0,
          clicks: 0,
          messaging_conversations: 0,
        })
      }
    }

    const totalSpend = [...campaignSpendMap.values()].reduce((sum, c) => sum + c.spend, 0)
    const totalImpressions = [...campaignSpendMap.values()].reduce((sum, c) => sum + c.impressions, 0)
    const totalClicks = [...campaignSpendMap.values()].reduce((sum, c) => sum + c.clicks, 0)
    // Conversas WhatsApp iniciadas (CTWA): custo/conversa usa só o gasto das
    // campanhas que tiveram conversas — definição da Meta, sem diluir com
    // campanhas de outro objetivo.
    const totalMessagingConversations = [...campaignSpendMap.values()]
      .reduce((sum, c) => sum + c.messaging_conversations, 0)
    const spendWithConversations = [...campaignSpendMap.values()]
      .filter(c => c.messaging_conversations > 0)
      .reduce((sum, c) => sum + c.spend, 0)

    // 9. Lucro: líquido rastreado − gasto − imposto % sobre o BRUTO rastreado
    //    − custos. Custo fixo (sem product_id) uma única vez; custo por
    //    produto uma vez por produto com venda rastreada (semântica anterior).
    const fixedCost = productCosts
      .filter(item => !item.product_id)
      .reduce((sum, item) => sum + toNumber(item.cost), 0)
    const productCostMap = new Map<string, number>()
    for (const item of productCosts) {
      if (item.product_id) {
        productCostMap.set(item.product_id, (productCostMap.get(item.product_id) || 0) + toNumber(item.cost))
      }
    }
    let perProductCost = 0
    for (const pid of trackedProductIds) perProductCost += productCostMap.get(pid) || 0
    const totalProductionCost = fixedCost + perProductCost

    const totalTaxes = trackedRevenue * (taxPercentage / 100)
    const netProfit = trackedNetRevenue - totalSpend - totalTaxes - totalProductionCost
    const profitMarginRatio = ratioOrNull(netProfit, trackedRevenue)
    const roiRatio = ratioOrNull(netProfit, totalSpend)
    const ticketMedio = ratioOrNull(trackedRevenue, trackedOrders)

    // 10. Universo do donut/status: com filtro de campanhas, só rastreados
    //     (atribuídos às selecionadas + ctwa); sem filtro, todos os pedidos.
    const universe = hasCampaignFilter
      ? classified.filter(({ cls }) => isTracked(cls))
      : classified

    const paymentBreakdownMap = new Map<string, { count: number; total: number }>()
    for (const { order } of universe) {
      const status = order.status || 'unknown'
      const entry = paymentBreakdownMap.get(status) || { count: 0, total: 0 }
      entry.count++
      entry.total += orderGross(order)
      paymentBreakdownMap.set(status, entry)
    }

    const sumUniverse = (status: string) =>
      universe
        .filter(({ order }) => order.status === status)
        .reduce((sum, { order }) => sum + orderGross(order), 0)
    const countUniverse = (status: string) =>
      universe.filter(({ order }) => order.status === status).length

    const pendingRevenue = sumUniverse('pending')
    const refundedRevenue = sumUniverse('refunded')
    const chargebackRevenue = sumUniverse('chargeback')
    const chargebackCount = countUniverse('chargeback')
    const chargebackDenominator =
      countUniverse('paid') + countUniverse('refunded') + chargebackCount
    const chargebackRateRatio = ratioOrNull(chargebackCount, chargebackDenominator)

    // 11. Série diária com zero-fill em todo o período (dias de Brasília)
    const spendOverTime = eachDay(startDate, endDate).map(day => ({
      date: day,
      spend: spendByDay.get(day) || 0,
      revenue: revenueByDay.get(day) || 0,
    }))

    // 12. Tabela de campanhas (CTR/CPC sobre cliques (todos))
    const campaignBreakdown = [...campaignSpendMap.values()]
      .map(c => {
        const attributed = campaignOrders.get(c.campaign_id) || { orders: 0, revenue: 0 }
        return {
          campaign_id: c.campaign_id,
          campaign_name: c.campaign_name,
          spend: c.spend,
          impressions: c.impressions,
          clicks: c.clicks,
          ctr: ctrAll(c.clicks, c.impressions),
          cpc: cpcAll(c.spend, c.clicks),
          cpm: cpm(c.spend, c.impressions),
          orders: attributed.orders,
          revenue: attributed.revenue,
          cpa: cpa(c.spend, attributed.orders),
          roas: roasOf(attributed.revenue, c.spend),
        }
      })
      .sort((a, b) => b.spend - a.spend)

    const recentSales = universe
      .filter(({ order }) => !['refunded', 'refused', 'cancelled', 'chargeback'].includes(order.status || ''))
      .sort((a, b) => new Date(b.order.created_at).getTime() - new Date(a.order.created_at).getTime())
      .slice(0, 5)
      .map(({ order }) => {
        const product = Array.isArray(order.product) ? order.product[0] : order.product
        return {
          id: order.id,
          customer_name: order.customer_name,
          product_name: product?.name || null,
          amount: orderGross(order),
          status: order.status,
          created_at: order.created_at,
        }
      })

    return NextResponse.json({
      summary: {
        total_spend: totalSpend,
        total_revenue: trackedRevenue,
        total_sales: totalSales,
        total_paid: totalPaidOrders,
        tracked_revenue: trackedRevenue,
        tracked_orders: trackedOrders,
        attributed_revenue: attributedRevenue,
        attributed_orders: attributedOrders,
        whatsapp_revenue: whatsappRevenue,
        whatsapp_orders: whatsappOrders,
        ctwa_revenue: ctwaRevenue,
        ctwa_orders: ctwaOrders,
        untracked_revenue: untrackedRevenue,
        untracked_orders: untrackedOrders,
        total_taxes: totalTaxes,
        total_production_costs: totalProductionCost,
        net_profit: netProfit,
        total_orders: trackedOrders,
        roas: roasOf(trackedRevenue, totalSpend),
        roi: roiRatio === null ? null : roiRatio * 100,
        pending_revenue: pendingRevenue,
        refunded_revenue: refundedRevenue,
        profit_margin: profitMarginRatio === null ? null : profitMarginRatio * 100,
        arpu: ticketMedio,
        ticket_medio: ticketMedio,
        chargeback_rate: chargebackRateRatio === null ? null : chargebackRateRatio * 100,
        chargeback_count: chargebackCount,
        chargeback_revenue: chargebackRevenue,
        total_impressions: totalImpressions,
        total_clicks: totalClicks,
        total_messaging_conversations: totalMessagingConversations,
        cost_per_messaging_conversation: costPerMessagingConversation(spendWithConversations, totalMessagingConversations),
        aggregate_ctr: ctrAll(totalClicks, totalImpressions),
        aggregate_cpc: cpcAll(totalSpend, totalClicks),
        aggregate_cpm: cpm(totalSpend, totalImpressions),
      },
      payment_breakdown: [...paymentBreakdownMap.entries()].map(([status, data]) => ({
        status,
        count: data.count,
        total: data.total,
      })),
      recent_sales: recentSales,
      spend_over_time: spendOverTime,
      campaigns: campaignBreakdown,
      synced_campaigns: syncedCampaigns,
      data_source: 'cache',
      last_sync_at: lastSyncAt,
      period: { start_date: startDate, end_date: endDate },
    })
  } catch (err) {
    console.error('[dashboard] failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
