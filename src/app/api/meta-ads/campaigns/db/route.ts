import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { requireProPlan } from '@/lib/subscription'
import { getDecryptedToken } from '@/lib/meta-oauth'
import { GRAPH_API } from '@/lib/meta-graph-api'
import { META_ATTRIBUTION_WINDOWS } from '@/lib/meta-sync-window'
import {
  cpa as cpaRatio,
  cpcAll,
  cpm as cpmRatio,
  ctrAll,
  isAggregatedInsightRow,
  ratioOrNull,
  roas as roasRatio,
  toNumber,
} from '@/lib/dashboard-metrics'

type InsightTotals = {
  spend: number
  impressions: number
  clicks: number
  reach: number
  conversions: number
  conversion_value: number
  landing_page_views: number
  initiate_checkout: number
}

const EMPTY_TOTALS: InsightTotals = {
  spend: 0, impressions: 0, clicks: 0, reach: 0,
  conversions: 0, conversion_value: 0,
  landing_page_views: 0, initiate_checkout: 0,
}

// Cliques são "cliques (todos)" da Meta; conversões/valor são compras (Meta).
// Razão sem denominador é null ("—" na UI), nunca 0.
function withRatios(totals: InsightTotals) {
  return {
    ...totals,
    cpc: cpcAll(totals.spend, totals.clicks),
    cpm: cpmRatio(totals.spend, totals.impressions),
    ctr: ctrAll(totals.clicks, totals.impressions),
    cpv: ratioOrNull(totals.spend, totals.landing_page_views),
    cpi: ratioOrNull(totals.spend, totals.initiate_checkout),
    cpa: cpaRatio(totals.spend, totals.conversions),
    roas: roasRatio(totals.conversion_value, totals.spend),
  }
}

function todayBr(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
}

/** Soma dias a um YYYY-MM-DD sem depender do fuso do processo. */
function addDays(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10)
}

export async function GET(req: NextRequest) {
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
    const { searchParams } = new URL(req.url)
    const adAccountId = searchParams.get('ad_account_id')
    const dateFrom = searchParams.get('date_from')
    const dateTo = searchParams.get('date_to')

    if (!adAccountId) {
      return NextResponse.json({ error: 'ad_account_id required' }, { status: 400 })
    }

    const admin = createAdminClient()

    // Verify user owns this account
    const { data: account } = await admin
      .from('ad_accounts')
      .select('id')
      .eq('ad_account_id', adAccountId)
      .eq('user_id', user.id)
      .single()

    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    // Período default: últimos 30 dias inclusivos (hoje − 29) em Brasília.
    // date_from/date_to são usados como vieram (YYYY-MM-DD), sem converter
    // via Date — isso recuava um dia pelo fuso.
    const until = dateTo || todayBr()
    const since = dateFrom || addDays(until, -29)

    // Fetch campaigns from local DB
    const { data: campaigns, error: campaignsError } = await admin
      .from('campaigns')
      .select('*')
      .eq('ad_account_id', adAccountId)
      .eq('user_id', user.id)
      .order('updated_at', { ascending: false })

    if (campaignsError) {
      return NextResponse.json({ error: 'Erro ao buscar campanhas.' }, { status: 500 })
    }

    // Filter out placeholder records from response (DO NOT delete from DB on GET)
    const realCampaigns = (campaigns || []).filter(c => c.name && c.name !== c.campaign_id)

    // If local DB has campaigns, use them
    if (realCampaigns.length > 0) {
      // Insights paginados (PostgREST corta em 1000 linhas) e só linhas
      // agregadas: breakdowns placement/device somados junto
      // triplicariam conjunto/anúncio.
      async function fetchInsights(level: string): Promise<any[]> {
        const rows: any[] = []
        const pageSize = 1000
        for (let page = 0; ; page++) {
          const { data, error } = await admin
            .from('ad_insights_cache')
            .select('*')
            .eq('ad_account_id', adAccountId)
            .eq('insight_level', level)
            .gte('date', since)
            .lte('date', until)
            .order('date', { ascending: true })
            .range(page * pageSize, page * pageSize + pageSize - 1)
          if (error) throw new Error(error.message)
          rows.push(...(data || []))
          if (!data || data.length < pageSize) break
        }
        return rows.filter(isAggregatedInsightRow)
      }

      const [campaignInsights, adsetInsights, adInsights] = await Promise.all([
        fetchInsights('campaign'),
        fetchInsights('adset'),
        fetchInsights('ad'),
      ])

      function reduceInsights(rows: any[]) {
        // parseFloat nas métricas NUMERIC: compras/checkouts modelados
        // podem ser fracionários.
        const totals = rows.reduce((acc: InsightTotals, curr: any) => ({
          spend: acc.spend + toNumber(curr.spend),
          impressions: acc.impressions + toNumber(curr.impressions),
          clicks: acc.clicks + toNumber(curr.clicks),
          reach: acc.reach + toNumber(curr.reach),
          conversions: acc.conversions + toNumber(curr.conversions),
          conversion_value: acc.conversion_value + toNumber(curr.conversion_value),
          landing_page_views: acc.landing_page_views + toNumber(curr.landing_page_views),
          initiate_checkout: acc.initiate_checkout + toNumber(curr.initiate_checkout),
        }), { ...EMPTY_TOTALS })
        return withRatios(totals)
      }

      const { data: adSets } = await admin
        .from('ad_sets')
        .select('*')
        .eq('ad_account_id', adAccountId)
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false })

      const { data: ads } = await admin
        .from('ads')
        .select('*')
        .eq('ad_account_id', adAccountId)
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false })

      const enrichedCampaigns = realCampaigns.map(c => ({
        ...c,
        insights: reduceInsights(campaignInsights.filter(i => i.campaign_id === c.campaign_id))
      }))

      const enrichedAdSets = (adSets || []).map(a => ({
        ...a,
        insights: reduceInsights(adsetInsights.filter(i => i.ad_set_id === a.ad_set_id))
      }))

      const enrichedAds = (ads || []).map(a => ({
        ...a,
        insights: reduceInsights(adInsights.filter(i => i.ad_id === a.ad_id))
      }))

      return NextResponse.json({
        campaigns: enrichedCampaigns,
        ad_sets: enrichedAdSets,
        ads: enrichedAds,
      })
    }

    // Fallback: local DB empty — fetch from Meta API
    const accessToken = await getDecryptedToken(adAccountId, user.id)
    if (!accessToken) {
      return NextResponse.json(
        { error: 'Conta Meta sem token válido. Reconecte a conta.' },
        { status: 502 }
      )
    }

    const timeRange = `{'since':'${since}','until':'${until}'}`
    // Mesma janela de atribuição do sync (7d_click+1d_view), não o default
    // da conta — senão fallback e cache divergem.
    const attributionParam =
      `&action_attribution_windows=${encodeURIComponent(JSON.stringify(META_ATTRIBUTION_WINDOWS))}` +
      '&use_unified_attribution_setting=false'

    // Paginação por cursor (paging.next): limit=500 seco truncava contas
    // grandes e períodos longos (time_increment=1 gera linha/dia/entidade).
    async function metaApiCallAll(url: string): Promise<{ data: any[]; error?: string }> {
      const all: any[] = []
      let currentUrl: string | null = url
      let safety = 0
      while (currentUrl && safety < 100) {
        safety++
        const res: Response = await fetch(currentUrl, { headers: { Authorization: `Bearer ${accessToken}` } })
        const json: any = await res.json().catch(() => ({}))
        if (!res.ok || json.error) {
          return { data: all, error: json.error?.message || `HTTP ${res.status}` }
        }
        if (Array.isArray(json.data)) all.push(...json.data)
        currentUrl = json.paging?.next || null
      }
      return { data: all }
    }

    const campaignsResult = await metaApiCallAll(
      `${GRAPH_API}/act_${adAccountId}/campaigns?fields=id,name,status,effective_status,objective,daily_budget,lifetime_budget,bid_strategy,created_time,updated_time&limit=500`
    )
    if (campaignsResult.error) {
      return NextResponse.json({ error: 'Erro ao buscar dados no Meta.' }, { status: 502 })
    }
    const metaCampaigns = campaignsResult.data

    const [campaignInsightsResult, adsetsResult, adsetInsightsResult, adsResult, adInsightsResult] =
      await Promise.all([
        metaApiCallAll(
          `${GRAPH_API}/act_${adAccountId}/insights?fields=campaign_id,campaign_name,impressions,clicks,spend,ctr,cpc,cpm,reach,frequency,actions,action_values,quality_ranking,engagement_rate_ranking,conversion_rate_ranking&level=campaign&time_increment=1&time_range=${timeRange}${attributionParam}&limit=500`
        ),
        metaApiCallAll(
          `${GRAPH_API}/act_${adAccountId}/adsets?fields=id,name,campaign_id,status,effective_status,optimization_goal,billing_event,daily_budget,lifetime_budget,start_time,end_time&limit=500`
        ),
        metaApiCallAll(
          `${GRAPH_API}/act_${adAccountId}/insights?fields=campaign_id,adset_id,adset_name,impressions,clicks,spend,ctr,cpc,cpm,reach,frequency,actions,action_values&level=adset&time_increment=1&time_range=${timeRange}${attributionParam}&limit=500`
        ),
        metaApiCallAll(
          `${GRAPH_API}/act_${adAccountId}/ads?fields=id,name,adset_id,campaign_id,status,effective_status,creative{id,name,object_story_spec}&limit=500`
        ),
        metaApiCallAll(
          `${GRAPH_API}/act_${adAccountId}/insights?fields=campaign_id,adset_id,ad_id,ad_name,impressions,clicks,spend,ctr,cpc,cpm,reach,frequency,actions,action_values&level=ad&time_increment=1&time_range=${timeRange}${attributionParam}&limit=500`
        ),
      ])

    // If campaign-level insights have 0 spend, try ad-level without time_increment (aggregated)
    let effectiveCampaignInsights = campaignInsightsResult.data
    const campTotalSpend = effectiveCampaignInsights.reduce((s: number, r: any) => s + toNumber(r.spend), 0)
    if (campTotalSpend === 0 && effectiveCampaignInsights.length > 0) {
      const aggAdResult = await metaApiCallAll(
        `${GRAPH_API}/act_${adAccountId}/insights?fields=campaign_id,campaign_name,impressions,clicks,spend,ctr,cpc,cpm,reach,actions,action_values&level=ad&time_range=${timeRange}${attributionParam}&limit=500`
      )
      if (aggAdResult.data.length > 0) {
        const aggTotalSpend = aggAdResult.data.reduce((s: number, r: any) => s + toNumber(r.spend), 0)
        if (aggTotalSpend > 0) {
          // Aggregate ad-level into campaign-level rows
          const aggMap: Record<string, any> = {}
          for (const row of aggAdResult.data) {
            const cid = row.campaign_id
            if (!aggMap[cid]) {
              aggMap[cid] = {
                campaign_id: cid,
                campaign_name: row.campaign_name || '',
                impressions: 0, clicks: 0, spend: 0, reach: 0,
                actions: [] as any[], action_values: [] as any[],
              }
            }
            aggMap[cid].impressions += toNumber(row.impressions)
            aggMap[cid].clicks += toNumber(row.clicks)
            aggMap[cid].spend += toNumber(row.spend)
            aggMap[cid].reach += toNumber(row.reach)
            // Merge actions by action_type (sum values, fracionário ok)
            if (row.actions) {
              for (const action of row.actions) {
                const existing = aggMap[cid].actions.find((a: any) => a.action_type === action.action_type)
                if (existing) {
                  existing.value = String(toNumber(existing.value) + toNumber(action.value))
                } else {
                  aggMap[cid].actions.push({ ...action })
                }
              }
            }
            if (row.action_values) {
              for (const val of row.action_values) {
                const existing = aggMap[cid].action_values.find((v: any) => v.action_type === val.action_type)
                if (existing) {
                  existing.value = String(toNumber(existing.value) + toNumber(val.value))
                } else {
                  aggMap[cid].action_values.push({ ...val })
                }
              }
            }
          }
          effectiveCampaignInsights = Object.values(aggMap)
        }
      }
    }

    function extractActions(actions: any[] | undefined, type: string): number {
      if (!actions) return 0
      const match = actions.find((a: any) => a.action_type === type)
      return match ? toNumber(match.value) : 0
    }

    function extractActionValues(values: any[] | undefined, type: string): number {
      if (!values) return 0
      const match = values.find((v: any) => v.action_type === type)
      return match ? toNumber(match.value) : 0
    }

    function mapInsight(row: any): InsightTotals {
      return {
        spend: toNumber(row.spend),
        impressions: toNumber(row.impressions),
        clicks: toNumber(row.clicks),
        reach: toNumber(row.reach),
        conversions: extractActions(row.actions, 'purchase'),
        conversion_value: extractActionValues(row.action_values, 'purchase'),
        landing_page_views: extractActions(row.actions, 'landing_page_view'),
        initiate_checkout: extractActions(row.actions, 'initiate_checkout'),
      }
    }

    // Chaveia pelo ID DO NÍVEL: usar campaign_id primeiro zerava
    // conjunto/anúncio (todas as linhas caíam na chave da campanha).
    function buildInsightMap(data: any[] | undefined, idField: 'campaign_id' | 'adset_id' | 'ad_id') {
      const map: Record<string, any[]> = {}
      for (const row of data || []) {
        const id = row[idField]
        if (!id) continue
        if (!map[id]) map[id] = []
        map[id].push(row)
      }
      return map
    }

    function reduceAggregated(rows: any[]) {
      const totals = rows.map(mapInsight).reduce((acc, curr) => ({
        spend: acc.spend + curr.spend,
        impressions: acc.impressions + curr.impressions,
        clicks: acc.clicks + curr.clicks,
        reach: acc.reach + curr.reach,
        conversions: acc.conversions + curr.conversions,
        conversion_value: acc.conversion_value + curr.conversion_value,
        landing_page_views: acc.landing_page_views + curr.landing_page_views,
        initiate_checkout: acc.initiate_checkout + curr.initiate_checkout,
      }), { ...EMPTY_TOTALS })
      return withRatios(totals)
    }

    const campaignInsightMap = buildInsightMap(effectiveCampaignInsights, 'campaign_id')
    const adsetInsightMap = buildInsightMap(adsetInsightsResult.data, 'adset_id')
    const adInsightMap = buildInsightMap(adInsightsResult.data, 'ad_id')

    const enrichedCampaigns = metaCampaigns.map((c: any) => ({
      campaign_id: c.id,
      name: c.name,
      status: c.status,
      effective_status: c.effective_status || c.status,
      objective: c.objective || null,
      daily_budget: c.daily_budget || null,
      lifetime_budget: c.lifetime_budget || null,
      insights: reduceAggregated(campaignInsightMap[c.id] || []),
    }))

    const enrichedAdSets = adsetsResult.data.map((a: any) => ({
      ad_set_id: a.id,
      name: a.name,
      campaign_id: a.campaign_id,
      status: a.status,
      effective_status: a.effective_status || a.status,
      daily_budget: a.daily_budget || null,
      lifetime_budget: a.lifetime_budget || null,
      insights: reduceAggregated(adsetInsightMap[a.id] || []),
    }))

    const enrichedAds = adsResult.data.map((a: any) => ({
      ad_id: a.id,
      name: a.name,
      campaign_id: a.campaign_id,
      ad_set_id: a.adset_id,
      status: a.status,
      effective_status: a.effective_status || a.status,
      insights: reduceAggregated(adInsightMap[a.id] || []),
    }))

    return NextResponse.json({
      campaigns: enrichedCampaigns,
      ad_sets: enrichedAdSets,
      ads: enrichedAds,
    })
  } catch (error) {
    console.error('[Campaigns DB] Error:', error)
    return NextResponse.json({ error: 'Erro ao buscar dados de campanhas.' }, { status: 500 })
  }
}
