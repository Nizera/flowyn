import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { todayBr } from '@/lib/date-br'
import { matchTrackingToEntities, type AttributionEntities } from '@/lib/attribution-match'
import { periodBoundsBr, isAggregatedInsightRow } from '@/lib/dashboard-metrics'

const PAGE_SIZE = 1000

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

type InsightRow = {
  campaign_id: string
  clicks: number | null
  landing_page_views: number | null
  publisher_platform?: string | null
  platform_position?: string | null
  impression_device?: string | null
}

type EventRow = {
  session_id: string | null
  utm_campaign: string | null
  src?: string | null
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

  const { startTs, endTs } = periodBoundsBr(startDate, endDate)
  const admin = createAdminClient()

  try {
    // 1. Contas do dono: insights só com escopo de dono. Sem contas, cliques/
    //    LPV da Meta são 0, mas tracking próprio e pedidos continuam contando.
    const ownedAccounts = await fetchAllPages<{ ad_account_id: string; last_sync_at: string | null }>(() =>
      admin
        .from('ad_accounts')
        .select('ad_account_id, last_sync_at')
        .eq('user_id', user.id)
        .order('ad_account_id', { ascending: true })
    )
    const ownedAccountIds = ownedAccounts.map(a => a.ad_account_id)
    const accountScope = adAccountId
      ? ownedAccountIds.filter(id => id === adAccountId)
      : ownedAccountIds
    const lastSyncAt = ownedAccounts
      .filter(a => accountScope.includes(a.ad_account_id))
      .map(a => a.last_sync_at)
      .filter((v): v is string => !!v)
      .sort()
      .at(-1) || null

    // 2. Entidades do usuário para matching (pedidos e eventos)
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

    /**
     * Match com as campanhas selecionadas usando IDs explícitos
     * (campaign_id/adset_id/ad_id), utm_campaign como ID ou nome, ou src.
     * Sem filtro, tudo conta.
     */
    function matchesSelection(trackingParams: Record<string, string> | null): boolean {
      if (!selectedCampaignIds) return true
      const match = matchTrackingToEntities(trackingParams, entities)
      return !!match
        && selectedCampaignIds.has(match.campaignId)
        && !disabledCampaignIds.has(match.campaignId)
    }

    // 3. Cliques (todos) + landing page views do CACHE do sync (sem fallback
    //    ao vivo na Meta), todas as contas do dono, sem campanhas desativadas,
    //    só linhas agregadas (breakdown não duplica).
    let totalClicks = 0
    let cachedLandingPageViews = 0
    if (accountScope.length > 0) {
      const buildInsightsQuery = (withDims: boolean) => () => {
        let query = admin
          .from('ad_insights_cache')
          .select(withDims
            ? 'campaign_id, clicks, landing_page_views, publisher_platform, platform_position, impression_device'
            : 'campaign_id, clicks, landing_page_views')
          .eq('insight_level', 'campaign')
          .in('ad_account_id', accountScope)
          .gte('date', startDate)
          .lte('date', endDate)
          .order('date', { ascending: true })
          .order('campaign_id', { ascending: true })
        if (selectedCampaignIds) query = query.in('campaign_id', [...selectedCampaignIds])
        return query
      }
      let insights: InsightRow[]
      try {
        insights = await fetchAllPages<InsightRow>(buildInsightsQuery(true))
      } catch (err) {
        if (!/publisher_platform|platform_position|impression_device|column/i.test(String(err))) throw err
        insights = await fetchAllPages<InsightRow>(buildInsightsQuery(false))
      }
      for (const insight of insights) {
        if (!isAggregatedInsightRow(insight)) continue
        if (disabledCampaignIds.has(insight.campaign_id)) continue
        totalClicks += insight.clicks || 0
        cachedLandingPageViews += insight.landing_page_views || 0
      }
    }

    // 4. Produtos do usuário (sem produtos, etapas próprias são 0, mas a LPV
    //    da Meta do cache NÃO zera)
    const products = await fetchAllPages<{ id: string }>(() =>
      supabase
        .from('products')
        .select('id')
        .eq('owner_id', user.id)
        .order('id', { ascending: true })
    )
    const productIds = products.map(p => p.id)

    // 5. Tracking próprio: page views (funnel_events + externos deduplicados
    //    por sessão) e initiate checkouts. Com filtro, casa utm_campaign
    //    (ID ou nome) / src do evento ou a sessão que viu a página casando.
    let ownTrackingPageViews = 0
    let initiateCheckouts = 0
    if (productIds.length > 0) {
      const [funnelPageViews, externalPageViews, checkoutEvents] = await Promise.all([
        fetchAllPages<EventRow>(() =>
          supabase
            .from('funnel_events')
            .select('session_id, utm_campaign, src')
            .eq('event_name', 'page_view')
            .in('product_id', productIds)
            .gte('created_at', startTs)
            .lte('created_at', endTs)
            .order('created_at', { ascending: true })
        ),
        fetchAllPages<EventRow>(() =>
          supabase
            .from('tracking_external_events')
            .select('session_id, utm_campaign')
            .eq('event_name', 'page_view')
            .eq('user_id', user.id)
            .in('product_id', productIds)
            .gte('created_at', startTs)
            .lte('created_at', endTs)
            .order('created_at', { ascending: true })
        ),
        fetchAllPages<EventRow>(() =>
          supabase
            .from('funnel_events')
            .select('session_id, utm_campaign, src')
            .eq('event_name', 'initiate_checkout')
            .in('product_id', productIds)
            .gte('created_at', startTs)
            .lte('created_at', endTs)
            .order('created_at', { ascending: true })
        ),
      ])

      const eventTracking = (e: EventRow): Record<string, string> => {
        const tp: Record<string, string> = {}
        if (e.utm_campaign) tp.utm_campaign = e.utm_campaign
        if (e.src) tp.src = e.src
        return tp
      }

      const funnelSessions = new Set(
        funnelPageViews.map(e => e.session_id).filter((s): s is string => !!s)
      )
      const externalUnique = externalPageViews.filter(
        e => !e.session_id || !funnelSessions.has(e.session_id)
      )
      ownTrackingPageViews = selectedCampaignIds
        ? [...funnelPageViews, ...externalUnique].filter(e => matchesSelection(eventTracking(e))).length
        : funnelPageViews.length + externalUnique.length

      if (selectedCampaignIds) {
        const matchingSessions = new Set(
          [...funnelPageViews, ...externalPageViews]
            .filter(e => matchesSelection(eventTracking(e)))
            .map(e => e.session_id)
            .filter((s): s is string => !!s)
        )
        initiateCheckouts = checkoutEvents.filter(e =>
          matchesSelection(eventTracking(e))
          || (!!e.session_id && matchingSessions.has(e.session_id))
        ).length
      } else {
        initiateCheckouts = checkoutEvents.length
      }
    }

    // LPV: cache da Meta quando houver; senão tracking próprio. A fonte de
    // cada etapa vai rotulada na resposta (meta/own/orders).
    const pageViewsFromMeta = cachedLandingPageViews > 0
    const pageViews = pageViewsFromMeta ? cachedLandingPageViews : ownTrackingPageViews

    // 6. Pedidos: iniciadas = pending+paid, aprovadas = paid. Com filtro,
    //    matching por IDs explícitos/utm_campaign (ID ou nome)/src.
    let salesInitiated = 0
    let salesApproved = 0
    if (productIds.length > 0) {
      const orders = await fetchAllPages<{ status: string; tracking_params: Record<string, string> | null }>(() =>
        supabase
          .from('orders')
          .select('status, tracking_params')
          .in('product_id', productIds)
          .in('status', ['pending', 'paid'])
          .gte('created_at', startTs)
          .lte('created_at', endTs)
          .order('created_at', { ascending: true })
      )
      const counted = selectedCampaignIds
        ? orders.filter(o => matchesSelection(o.tracking_params))
        : orders
      salesInitiated = counted.length
      salesApproved = counted.filter(o => o.status === 'paid').length
    }

    const stages = [
      { name: 'Cliques', value: totalClicks, source: 'meta' as const },
      { name: 'Visita na Página', value: pageViews, source: pageViewsFromMeta ? 'meta' as const : 'own' as const },
      { name: 'Initiate Checkout', value: initiateCheckouts, source: 'own' as const },
      { name: 'Vendas Iniciadas', value: salesInitiated, source: 'orders' as const },
      { name: 'Vendas Aprovadas', value: salesApproved, source: 'orders' as const },
    ]

    const conversionRates: { from: string; to: string; rate: number | null }[] = []
    for (let i = 0; i < stages.length - 1; i++) {
      const from = stages[i]
      const to = stages[i + 1]
      conversionRates.push({
        from: from.name,
        to: to.name,
        rate: from.value > 0 ? (to.value / from.value) * 100 : null,
      })
    }
    if (stages.length >= 2) {
      const first = stages[0]
      const last = stages[stages.length - 1]
      conversionRates.push({
        from: first.name,
        to: last.name,
        rate: first.value > 0 ? (last.value / first.value) * 100 : null,
      })
    }

    return NextResponse.json({
      stages,
      conversion_rates: conversionRates,
      data_source: 'cache',
      last_sync_at: lastSyncAt,
      period: { start_date: startDate, end_date: endDate },
    })
  } catch (err) {
    console.error('[funnel] failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
