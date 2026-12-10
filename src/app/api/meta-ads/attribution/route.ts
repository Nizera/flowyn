import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { requireProPlan } from '@/lib/subscription'
import { verifyOrigin } from '@/lib/csrf'
import { matchTrackingToEntities, type AttributionEntities } from '@/lib/attribution-match'
import {
  allocateFixedCost,
  cpcAll,
  cpm as cpmRatio,
  ctrAll,
  isAggregatedInsightRow,
  isWhatsAppTracking,
  orderGross,
  orderNet,
  periodBoundsBr,
  ratioOrNull,
  roas as roasRatio,
  toNumber,
} from '@/lib/dashboard-metrics'

// Receita exibida/ROAS é BRUTA (orders.amount, inclui bumps); líquida
// (net_value) só entra no lucro. Razão sem denominador é null ("—" na UI).
// Cliques são cliques (todos) da Meta.
type CampaignAttribution = {
  campaign_id: string
  campaign_name: string
  ad_account_id: string
  total_spend: number
  total_clicks: number
  total_impressions: number
  total_reach: number
  total_leads: number
  total_landing_page_views: number
  total_initiate_checkout: number
  avg_cpc: number | null
  avg_cpm: number | null
  avg_ctr: number | null
  avg_cpv: number | null
  avg_cpi: number | null
  avg_cpa: number | null
  attributed_orders: number
  /** Receita atribuída BRUTA. */
  attributed_revenue: number
  attributed_net_revenue: number
  gross_profit: number
  total_fees: number
  total_taxes: number
  total_production_costs: number
  net_profit: number
  roas: number | null
  roi: number | null
}

type Bucket = { orders: number; gross_revenue: number; net_revenue: number }

const emptyBucket = (): Bucket => ({ orders: 0, gross_revenue: 0, net_revenue: 0 })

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
    const rawBody = await req.text()
    if (rawBody.length > 16_384) {
      return NextResponse.json({ error: 'Request too large' }, { status: 413 })
    }
    const body = JSON.parse(rawBody)
    const { ad_account_id, start_date, end_date } = body

    if (!ad_account_id || !start_date || !end_date) {
      return NextResponse.json({ error: 'ad_account_id, start_date, end_date required' }, { status: 400 })
    }

    // 1. Verify user owns this ad account
    const { data: accountOwner } = await supabase
      .from('ad_accounts')
      .select('user_id')
      .eq('ad_account_id', ad_account_id)
      .eq('user_id', user.id)
      .single()

    if (!accountOwner) {
      return NextResponse.json({ error: 'Account not found or unauthorized' }, { status: 404 })
    }

    // Paginação genérica: PostgREST corta em 1000 linhas por resposta.
    async function fetchAll<T>(
      build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
    ): Promise<T[]> {
      const rows: T[] = []
      const pageSize = 1000
      for (let page = 0; ; page++) {
        const { data, error } = await build(page * pageSize, page * pageSize + pageSize - 1)
        if (error) throw new Error(error.message)
        rows.push(...(data || []))
        if (!data || data.length < pageSize) break
      }
      return rows
    }

    // 2. Entidades do usuário (todas as contas) para o matching unificado
    // por IDs explícitos; campanhas sync_enabled=false desta conta ficam
    // fora do gasto (consistente com o dashboard).
    const [userCampaigns, userAdSets, userAds] = await Promise.all([
      fetchAll<any>((from, to) => supabase
        .from('campaigns')
        .select('campaign_id, ad_account_id, name, sync_enabled')
        .eq('user_id', user.id)
        .order('campaign_id', { ascending: true })
        .range(from, to)),
      fetchAll<any>((from, to) => supabase
        .from('ad_sets')
        .select('ad_set_id, campaign_id, ad_account_id')
        .eq('user_id', user.id)
        .order('ad_set_id', { ascending: true })
        .range(from, to)),
      fetchAll<any>((from, to) => supabase
        .from('ads')
        .select('ad_id, ad_set_id, campaign_id, ad_account_id')
        .eq('user_id', user.id)
        .order('ad_id', { ascending: true })
        .range(from, to)),
    ])

    const entities: AttributionEntities = {
      campaigns: userCampaigns,
      adSets: userAdSets,
      ads: userAds,
    }
    const campaignNameById = new Map(userCampaigns.map(c => [c.campaign_id, c.name as string | null]))
    const disabledCampaignIds = new Set(
      userCampaigns
        .filter(c => c.ad_account_id === ad_account_id && c.sync_enabled === false)
        .map(c => c.campaign_id)
    )

    // 3. Insights nível campanha, só linhas agregadas (breakdowns somados
    // junto multiplicariam o gasto), sem campanhas desativadas no sync.
    const rawInsights = await fetchAll<any>((from, to) => supabase
      .from('ad_insights_cache')
      .select('*')
      .eq('ad_account_id', ad_account_id)
      .eq('insight_level', 'campaign')
      .gte('date', start_date)
      .lte('date', end_date)
      .order('date', { ascending: true })
      .range(from, to))
    const insights = rawInsights.filter(
      row => isAggregatedInsightRow(row) && !disabledCampaignIds.has(row.campaign_id)
    )

    // 4. Cost configurations
    const { data: costConfig } = await supabase
      .from('cost_configurations')
      .select('*')
      .eq('user_id', user.id)
      .single()

    const taxPercentage = toNumber(costConfig?.tax_percentage)
    const productCosts = costConfig?.product_costs || []

    // 5. Pedidos pagos do período em America/Sao_Paulo (paginado).
    const { startTs, endTs } = periodBoundsBr(start_date, end_date)
    const orders = await fetchAll<any>((from, to) => supabase
      .from('orders')
      .select('id, amount, net_value, product_id, tracking_params, created_at, product:products!inner(owner_id)')
      .eq('status', 'paid')
      .eq('product.owner_id', user.id)
      .gte('created_at', startTs)
      .lte('created_at', endTs)
      .order('created_at', { ascending: true })
      .range(from, to))

    // 6. Mapa de campanhas a partir dos insights
    const campaignMap: Record<string, CampaignAttribution> = {}
    const campaignProductIds: Record<string, Set<string>> = {}

    function ensureCampaign(campaignId: string, fallbackName?: string | null): CampaignAttribution {
      if (!campaignMap[campaignId]) {
        campaignMap[campaignId] = {
          campaign_id: campaignId,
          campaign_name: campaignNameById.get(campaignId) || fallbackName || campaignId,
          ad_account_id,
          total_spend: 0,
          total_clicks: 0,
          total_impressions: 0,
          total_reach: 0,
          total_leads: 0,
          total_landing_page_views: 0,
          total_initiate_checkout: 0,
          avg_cpc: null,
          avg_cpm: null,
          avg_ctr: null,
          avg_cpv: null,
          avg_cpi: null,
          avg_cpa: null,
          attributed_orders: 0,
          attributed_revenue: 0,
          attributed_net_revenue: 0,
          gross_profit: 0,
          total_fees: 0,
          total_taxes: 0,
          total_production_costs: 0,
          net_profit: 0,
          roas: null,
          roi: null,
        }
        campaignProductIds[campaignId] = new Set()
      }
      return campaignMap[campaignId]
    }

    for (const insight of insights) {
      const campaign = ensureCampaign(insight.campaign_id, insight.campaign_name)
      campaign.total_spend += toNumber(insight.spend)
      campaign.total_clicks += toNumber(insight.clicks)
      campaign.total_impressions += toNumber(insight.impressions)
      campaign.total_reach += toNumber(insight.reach)
      campaign.total_leads += toNumber(insight.leads)
      campaign.total_landing_page_views += toNumber(insight.landing_page_views)
      campaign.total_initiate_checkout += toNumber(insight.initiate_checkout)
    }

    // 7. Atribuição dos pedidos: matching unificado (IDs explícitos >
    // utm_campaign ID/nome > src). WhatsApp vai para bucket próprio;
    // pedido sem match nesta conta (inclui match em outra conta ou em
    // campanha sync_enabled=false) vai para "Não atribuído" — receita
    // nunca some nem infla ROAS de campanha sem gasto.
    const unattributed = emptyBucket()
    const whatsapp = emptyBucket()

    for (const order of orders) {
      const gross = orderGross(order)
      const net = orderNet(order)
      const trackingParams = order.tracking_params as Record<string, string> | null

      if (isWhatsAppTracking(trackingParams)) {
        whatsapp.orders += 1
        whatsapp.gross_revenue += gross
        whatsapp.net_revenue += net
        continue
      }

      const match = matchTrackingToEntities(trackingParams, entities)
      if (
        !match ||
        match.adAccountId !== ad_account_id ||
        disabledCampaignIds.has(match.campaignId)
      ) {
        unattributed.orders += 1
        unattributed.gross_revenue += gross
        unattributed.net_revenue += net
        continue
      }

      const campaign = ensureCampaign(match.campaignId)
      campaign.attributed_orders += 1
      campaign.attributed_revenue += gross
      campaign.attributed_net_revenue += net
      if (order.product_id) campaignProductIds[match.campaignId].add(order.product_id)
    }

    // 8. Custos: entradas com product_id são custo do produto vendido na
    // campanha; entradas sem product_id são custo fixo do período,
    // aplicado uma vez no total e rateado por pedidos entre campanhas
    // (campanha sem pedidos não recebe custo fixo).
    const productCostMap = new Map<string, number>()
    let fixedCostTotal = 0
    for (const item of productCosts) {
      const pid = (item as any).product_id as string | undefined
      const cost = toNumber((item as any).cost)
      if (pid) productCostMap.set(pid, (productCostMap.get(pid) || 0) + cost)
      else fixedCostTotal += cost
    }

    const campaigns = Object.values(campaignMap)
    const totalAttributedOrders = campaigns.reduce((sum, c) => sum + c.attributed_orders, 0)
    let allocatedFixedCost = 0

    for (const campaign of campaigns) {
      let productionCost = 0
      for (const pid of campaignProductIds[campaign.campaign_id]) {
        productionCost += productCostMap.get(pid) || 0
      }
      const fixedShare = allocateFixedCost(
        fixedCostTotal,
        campaign.attributed_orders,
        totalAttributedOrders
      )
      allocatedFixedCost += fixedShare
      productionCost += fixedShare

      // Imposto sobre a receita BRUTA atribuída.
      campaign.total_taxes = campaign.attributed_revenue * (taxPercentage / 100)
      campaign.total_fees = 0
      campaign.total_production_costs = productionCost

      campaign.gross_profit = campaign.attributed_revenue - campaign.total_spend
      // Lucro usa receita LÍQUIDA.
      campaign.net_profit = campaign.attributed_net_revenue
        - campaign.total_spend
        - campaign.total_taxes
        - campaign.total_production_costs

      campaign.roas = roasRatio(campaign.attributed_revenue, campaign.total_spend)
      const roiRatio = ratioOrNull(campaign.net_profit, campaign.total_spend)
      campaign.roi = roiRatio === null ? null : roiRatio * 100

      campaign.avg_cpc = cpcAll(campaign.total_spend, campaign.total_clicks)
      campaign.avg_cpm = cpmRatio(campaign.total_spend, campaign.total_impressions)
      campaign.avg_ctr = ctrAll(campaign.total_clicks, campaign.total_impressions)
      campaign.avg_cpv = ratioOrNull(campaign.total_spend, campaign.total_landing_page_views)
      campaign.avg_cpi = ratioOrNull(campaign.total_spend, campaign.total_initiate_checkout)
      campaign.avg_cpa = ratioOrNull(campaign.total_spend, campaign.attributed_orders)
    }

    const totalSpend = campaigns.reduce((sum, c) => sum + c.total_spend, 0)
    const totalRevenue = campaigns.reduce((sum, c) => sum + c.attributed_revenue, 0)
    // Custo fixo entra uma vez no total mesmo sem pedidos atribuídos para
    // ratear (nesse caso allocatedFixedCost = 0 e o restante é deduzido aqui).
    const totalNetProfit = campaigns.reduce((sum, c) => sum + c.net_profit, 0)
      - (fixedCostTotal - allocatedFixedCost)

    return NextResponse.json({
      campaigns,
      unattributed,
      whatsapp,
      period: { start_date, end_date },
      summary: {
        total_spend: totalSpend,
        /** Receita atribuída BRUTA (só campanhas; buckets à parte). */
        total_revenue: totalRevenue,
        total_net_profit: totalNetProfit,
        total_orders: totalAttributedOrders,
        overall_roas: roasRatio(totalRevenue, totalSpend),
      },
    })
  } catch (error) {
    console.error('[Attribution] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
