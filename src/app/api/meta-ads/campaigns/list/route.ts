import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { getDecryptedToken } from '@/lib/meta-oauth'
import { GRAPH_API } from '@/lib/meta-graph-api'
import { META_ATTRIBUTION_WINDOWS } from '@/lib/meta-sync-window'
import { isAggregatedInsightRow, toNumber } from '@/lib/dashboard-metrics'

// Estatísticas da lista são sempre dos últimos 30 dias inclusivos
// (hoje − 29, America/Sao_Paulo) — a tela rotula esse período.
function last30Days(): { since: string; until: string } {
  const until = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
  const [y, m, d] = until.split('-').map(Number)
  const since = new Date(Date.UTC(y, m - 1, d - 29)).toISOString().slice(0, 10)
  return { since, until }
}

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const adAccountId = searchParams.get('ad_account_id')
  if (!adAccountId) return NextResponse.json({ error: 'ad_account_id required' }, { status: 400 })

  const admin = createAdminClient()
  const { since, until } = last30Days()
  const period = { start_date: since, end_date: until, days: 30 }

  // 1. Try local DB first
  const { data: campaigns, error: campaignsError } = await admin
    .from('campaigns')
    .select('campaign_id, name, status, effective_status, sync_enabled, daily_budget, lifetime_budget, objective')
    .eq('user_id', user.id)
    .eq('ad_account_id', adAccountId)
    .order('name', { ascending: true })

  if (campaignsError) {
    return NextResponse.json({ error: 'Erro ao buscar campanhas.' }, { status: 500 })
  }

  // Filter out placeholder records from response (DO NOT delete from DB on GET)
  const realCampaigns = (campaigns || []).filter(c => c.name && c.name !== c.campaign_id)

  if (realCampaigns.length > 0) {
    const campaignIds = realCampaigns.map(c => c.campaign_id)

    // Paginado e só linhas agregadas (breakdowns somados junto
    // multiplicariam gasto/cliques/compras).
    const insights: any[] = []
    const pageSize = 1000
    for (let page = 0; ; page++) {
      const { data, error } = await admin
        .from('ad_insights_cache')
        .select('*')
        .eq('ad_account_id', adAccountId)
        .eq('insight_level', 'campaign')
        .in('campaign_id', campaignIds)
        .gte('date', since)
        .lte('date', until)
        .order('date', { ascending: true })
        .range(page * pageSize, page * pageSize + pageSize - 1)
      if (error) {
        return NextResponse.json({ error: 'Erro ao buscar métricas das campanhas.' }, { status: 500 })
      }
      insights.push(...(data || []))
      if (!data || data.length < pageSize) break
    }

    const spendMap: Record<string, { spend: number; clicks: number; impressions: number; conversions: number; conversion_value: number }> = {}
    for (const row of insights.filter(isAggregatedInsightRow)) {
      if (!spendMap[row.campaign_id]) {
        spendMap[row.campaign_id] = { spend: 0, clicks: 0, impressions: 0, conversions: 0, conversion_value: 0 }
      }
      // NUMERIC pode vir como string: somar com toNumber, nunca concatenar.
      spendMap[row.campaign_id].spend += toNumber(row.spend)
      spendMap[row.campaign_id].clicks += toNumber(row.clicks)
      spendMap[row.campaign_id].impressions += toNumber(row.impressions)
      spendMap[row.campaign_id].conversions += toNumber(row.conversions)
      spendMap[row.campaign_id].conversion_value += toNumber(row.conversion_value)
    }

    const enriched = realCampaigns.map(c => ({
      ...c,
      stats: spendMap[c.campaign_id] || { spend: 0, clicks: 0, impressions: 0, conversions: 0, conversion_value: 0 },
    }))

    return NextResponse.json({ campaigns: enriched, period })
  }

  // 2. Fallback: fetch directly from Meta API when local DB is empty
  const accessToken = await getDecryptedToken(adAccountId, user.id)
  if (!accessToken) {
    return NextResponse.json(
      { error: 'Conta Meta sem token válido. Reconecte a conta.' },
      { status: 502 }
    )
  }

  try {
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
      `${GRAPH_API}/act_${adAccountId}/campaigns?fields=id,name,status,effective_status,objective,daily_budget,lifetime_budget,created_time&limit=500`
    )
    if (campaignsResult.error) {
      console.error('[Campaigns List] Meta API error:', campaignsResult.error)
      return NextResponse.json({ error: 'Erro ao buscar campanhas no Meta.' }, { status: 502 })
    }
    const metaCampaigns = campaignsResult.data

    // Mesmo período (30 dias) e mesma janela de atribuição do sync/cache.
    const attributionParam =
      `&action_attribution_windows=${encodeURIComponent(JSON.stringify(META_ATTRIBUTION_WINDOWS))}` +
      '&use_unified_attribution_setting=false'
    const insightsResult = await metaApiCallAll(
      `${GRAPH_API}/act_${adAccountId}/insights?fields=campaign_id,impressions,clicks,spend,actions,action_values&level=campaign&time_range={'since':'${since}','until':'${until}'}${attributionParam}&limit=500`
    )
    if (insightsResult.error) {
      console.error('[Campaigns List] Meta insights error:', insightsResult.error)
      return NextResponse.json({ error: 'Erro ao buscar métricas no Meta.' }, { status: 502 })
    }
    const insightsMap: Record<string, any> = {}
    for (const insight of insightsResult.data) {
      insightsMap[insight.campaign_id] = insight
    }

    const enriched = metaCampaigns.map((c: any) => {
      const insight = insightsMap[c.id]
      const purchases = insight?.actions?.find((a: any) => a.action_type === 'purchase')
      const purchaseValue = insight?.action_values?.find((a: any) => a.action_type === 'purchase')
      return {
        campaign_id: c.id,
        name: c.name,
        status: c.status,
        effective_status: c.effective_status || c.status,
        sync_enabled: true,
        daily_budget: c.daily_budget ? parseInt(c.daily_budget) : null,
        lifetime_budget: c.lifetime_budget ? parseInt(c.lifetime_budget) : null,
        objective: c.objective || null,
        stats: {
          spend: toNumber(insight?.spend),
          clicks: toNumber(insight?.clicks),
          impressions: toNumber(insight?.impressions),
          conversions: toNumber(purchases?.value),
          conversion_value: toNumber(purchaseValue?.value),
        },
      }
    })

    return NextResponse.json({ campaigns: enriched, period })
  } catch (err) {
    console.error('[Campaigns List] Meta API fallback error:', err)
    return NextResponse.json({ error: 'Erro ao buscar campanhas no Meta.' }, { status: 502 })
  }
}
