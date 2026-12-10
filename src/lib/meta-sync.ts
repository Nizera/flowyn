import 'server-only'
import { createAdminClient } from '@/utils/supabase/admin'
import { GRAPH_API } from '@/lib/meta-graph-api'
import {
  META_ATTRIBUTION_WINDOWS,
  isMetaTokenInvalidError,
  resolveSyncWindow,
  sanitizeMetaErrorMessage,
  type MetaGraphError,
  type MetaSyncOptions,
  type ResolvedSyncWindow,
} from '@/lib/meta-sync-window'

export type { MetaSyncOptions } from '@/lib/meta-sync-window'

function extractActions(actions: any[] | undefined, type: string): number {
  if (!actions) return 0
  const match = actions.find((a: any) => a.action_type === type)
  // parseFloat: actions modeladas da Meta podem ser fracionárias; truncar
  // com parseInt subestimava compras/checkouts.
  return match ? (parseFloat(match.value || '0') || 0) : 0
}

function extractActionValues(values: any[] | undefined, type: string): number {
  if (!values) return 0
  const match = values.find((v: any) => v.action_type === type)
  return match ? (parseFloat(match.value || '0') || 0) : 0
}

function parseBudget(value: string | undefined): number | null {
  if (!value) return null
  return parseInt(value, 10)
}


export type SyncResult = {
  totalApiCalls: number
  totalRowsSynced: number
  errors: string[]
  rateLimitHeader: string | null
  /** Janela efetivamente sincronizada (incremental por default). */
  window: ResolvedSyncWindow
  /**
   * Status distinguível para o produtor: 'token_invalid' significa que o
   * token OAuth da conta expirou/foi revogado e precisa reconectar —
   * diferente de 'partial' (erro genérico em parte do sync).
   */
  status: 'completed' | 'partial' | 'token_invalid'
  errorCode: 'meta_token_invalid' | null
  tokenInvalid: boolean
  /** Breakdowns placement/device: 'disabled' até a migration ser aplicada
   *  e META_SYNC_BREAKDOWNS_ENABLED=true; 'schema_missing' se a flag ligou
   *  antes da migration (código tolerante, sync principal não falha). */
  breakdowns: 'disabled' | 'synced' | 'schema_missing'
}

class MetaTokenInvalidError extends Error {}

export async function syncAccountFull(
  supabase: ReturnType<typeof createAdminClient>,
  userId: string,
  adAccountId: string,
  accessToken: string,
  // Legado: string era a data inicial e todo sync ressincronizava desde o
  // início. Agora string é só o piso da reconciliação completa; o default
  // é incremental (últimos N dias). Full só com { mode: 'full' } explícito.
  syncOptions?: string | MetaSyncOptions
): Promise<SyncResult> {
  let totalApiCalls = 0
  let totalRowsSynced = 0
  const errors: string[] = []
  let rateLimitHeader: string | null = null
  let tokenInvalid = false
  let breakdownsState: SyncResult['breakdowns'] = 'disabled'
  const options: MetaSyncOptions =
    typeof syncOptions === 'string'
      ? { syncFromDate: syncOptions }
      : (syncOptions ?? {})
  const window = resolveSyncWindow(
    options,
    new Date(),
    process.env.META_SYNC_WINDOW_DAYS
  )
  const timeRange = JSON.stringify({ since: window.since, until: window.until })
  const attributionParam =
    `&action_attribution_windows=${encodeURIComponent(JSON.stringify(META_ATTRIBUTION_WINDOWS))}` +
    '&use_unified_attribution_setting=false'

  function buildResult(): SyncResult {
    return {
      totalApiCalls,
      totalRowsSynced,
      errors,
      rateLimitHeader,
      window,
      status: tokenInvalid
        ? 'token_invalid'
        : errors.length > 0
          ? 'partial'
          : 'completed',
      errorCode: tokenInvalid ? 'meta_token_invalid' : null,
      tokenInvalid,
      breakdowns: breakdownsState,
    }
  }

  // Alerta de token inválido: sync_logs com status próprio + notificação
  // in-app existente (dedup: no máximo uma não-lida por conta em 24h, para
  // o cron de 30 min não virar spam). Tolerante a tabela ausente/erro —
  // alerta nunca derruba o sync. Nunca grava o token.
  async function recordTokenInvalidAlert(): Promise<void> {
    try {
      await supabase.from('sync_logs').insert({
        user_id: userId,
        ad_account_id: adAccountId,
        sync_type: window.mode,
        status: 'token_invalid',
        api_calls_made: totalApiCalls,
        rows_synced: totalRowsSynced,
        error_message:
          'meta_token_invalid: token OAuth inválido ou expirado; reconecte a conta Meta.',
        completed_at: new Date().toISOString(),
      })
    } catch (err) {
      console.warn('[Meta Sync] sync_logs token_invalid insert failed:', err)
    }
    try {
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      const { data: existing } = await supabase
        .from('in_app_notifications')
        .select('id')
        .eq('user_id', userId)
        .eq('notification_type', 'meta_token_invalid')
        .eq('is_read', false)
        .eq('metadata->>ad_account_id', adAccountId)
        .gte('created_at', since24h)
        .limit(1)
      if (!existing || existing.length === 0) {
        await supabase.from('in_app_notifications').insert({
          user_id: userId,
          title: 'Conta Meta desconectada',
          body: 'O token da sua conta de anúncios expirou ou foi revogado e o sync de campanhas parou. Reconecte a conta para voltar a sincronizar gasto e resultados.',
          href: '/dashboard/ads',
          notification_type: 'meta_token_invalid',
          metadata: { ad_account_id: adAccountId, error_code: 'meta_token_invalid' },
        })
      }
    } catch (err) {
      console.warn('[Meta Sync] token_invalid notification failed:', err)
    }
  }

  // CORREÇÃO W9 (auditoria tracking): advisory lock defensivo via sync_lock_until.
  // Janela de lock: 5 min (sync típico leva <2 min).
  // Atomic: update WHERE lock is null or expired, then check rows affected.
  const lockUntil = new Date(Date.now() + 5 * 60_000).toISOString()
  const now = new Date().toISOString()
  const { data: lockData, error: lockError } = await supabase
    .from('ad_accounts')
    .update({ sync_lock_until: lockUntil })
    .eq('ad_account_id', adAccountId)
    .eq('user_id', userId)
    .or(`sync_lock_until.is.null,sync_lock_until.lt.${now}`)
    .select('id')

  if (lockError) {
    if (!/column .* does not exist|Could not find the column/i.test(lockError.message)) {
      console.warn('[Meta Sync] Lock set failed (continuing):', lockError.message)
    } else {
      console.warn('[Meta Sync] sync_lock_until column not applied yet — running without advisory lock.')
    }
  }

  // If lock update succeeded but no rows were affected, another sync holds the lock
  if (!lockError && (!lockData || lockData.length === 0)) {
    console.warn(`[Meta Sync] Lock held by another process for ${adAccountId} — skipping`)
    errors.push('Sync já em andamento para esta conta (advisory lock ativo). Tente novamente em alguns minutos.')
    return buildResult()
  }

  try {

  // Registra erro da Meta sem expor o token. Token inválido aborta o sync
  // (continuar só queimaria rate limit) e vira status distinguível.
  function noteMetaError(prefix: string, error: MetaGraphError): void {
    const message = sanitizeMetaErrorMessage(
      error.message || 'Erro desconhecido da Meta',
      accessToken
    )
    if (isMetaTokenInvalidError(error)) {
      tokenInvalid = true
      errors.push(
        `meta_token_invalid: token da conta de anúncios inválido ou expirado — reconecte a conta Meta. (${prefix}: ${message})`
      )
      throw new MetaTokenInvalidError(message)
    }
    errors.push(`${prefix}: ${message}`)
  }

  function metaApiCall(url: string): Promise<{ data: any; header: string | null }> {
    return fetch(url).then(async res => {
      const header = res.headers.get('x-business-use-case-usage')
        || res.headers.get('x-ad-account-usage')
        || res.headers.get('x-fb-ads-insights-throttle')
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}))
        const graphError: MetaGraphError = {
          ...(errBody?.error || {}),
          message: errBody?.error?.message || `HTTP ${res.status}`,
          httpStatus: res.status,
        }
        return { data: { error: graphError }, header }
      }
      const data = await res.json()
      // Graph às vezes devolve 200 com { error } — normaliza igual.
      if (data?.error) {
        return { data: { error: { ...data.error, httpStatus: res.status } }, header }
      }
      return { data, header }
    }).catch(err => {
      return {
        data: { error: { message: sanitizeMetaErrorMessage(err?.message || 'Network error', accessToken) } },
        header: null,
      }
    })
  }

  // Paginação por cursor (paging.next) para entidades e insights — sem
  // limit=500 seco truncando contas com mais de 500 campanhas/conjuntos/ads.
  async function fetchAllPages(
    url: string,
    prefix: string
  ): Promise<{ allData: any[]; header: string | null; pages: number }> {
    const allData: any[] = []
    let currentUrl: string | null = url
    let lastHeader: string | null = null
    let safety = 0

    while (currentUrl && safety < 100) {
      safety++
      const { data, header } = await metaApiCall(currentUrl)
      lastHeader = header

      if (data.error) {
        // Lança MetaTokenInvalidError se for token; senão registra e para
        // esta coleção (mantém o que já veio nas páginas anteriores).
        noteMetaError(prefix, data.error)
        break
      }

      if (data.data) {
        allData.push(...data.data)
      }

      currentUrl = data.paging?.next || null

      if (currentUrl) {
        await delay(50)
      }
    }

    return { allData, header: lastHeader, pages: safety }
  }

  function delay(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  async function upsertEntityRows(
    table: string,
    rows: any[],
    onConflict: string
  ): Promise<string | null> {
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await supabase
        .from(table)
        .upsert(rows.slice(i, i + 500), { onConflict })
      if (error) return error.message
    }
    return null
  }

  // 1. Sync Campaigns (paginado por cursor)
  const { allData: campaignsList, header: ch, pages: campaignPages } = await fetchAllPages(
    `${GRAPH_API}/act_${adAccountId}/campaigns?fields=id,name,status,effective_status,objective,buying_type,daily_budget,lifetime_budget,bid_strategy,special_ad_categories,created_time,updated_time&limit=500&access_token=${accessToken}`,
    'Campaigns'
  )
  totalApiCalls += campaignPages
  rateLimitHeader = ch
  const campaignsData = { data: campaignsList }

  if (campaignsData.data.length > 0) {
    console.log(`[Meta Sync] Campaigns returned from Meta API: ${campaignsData.data.length}`)
    console.log('[Meta Sync] Campaign names:', campaignsData.data.map((c: any) => `${c.name} (${c.id}) [${c.effective_status}]`))
    const now = new Date().toISOString()
    const campaignRows = campaignsData.data.map((c: any) => ({
      user_id: userId,
      ad_account_id: adAccountId,
      campaign_id: c.id,
      name: c.name,
      status: c.status,
      effective_status: c.effective_status,
      objective: c.objective,
      buying_type: c.buying_type,
      daily_budget: parseBudget(c.daily_budget),
      lifetime_budget: parseBudget(c.lifetime_budget),
      bid_strategy: c.bid_strategy,
      special_ad_categories: c.special_ad_categories || [],
      created_time: c.created_time,
      updated_time: c.updated_time,
      synced_at: now,
      updated_at: now,
    }))
    const upsertErr = await upsertEntityRows(
      'campaigns', campaignRows, 'user_id,ad_account_id,campaign_id'
    )
    if (upsertErr) {
      console.error('[Meta Sync] Campaigns batch upsert error:', upsertErr)
      errors.push(`Campaigns upsert: ${upsertErr}`)
    }
    totalRowsSynced += campaignsData.data.length
    console.log(`[Meta Sync] Synced ${campaignsData.data.length} campaigns to local DB`)
  }

  // Fetch excluded campaign IDs (sync_enabled = false)
  const { data: excludedRows } = await supabase
    .from('campaigns')
    .select('campaign_id')
    .eq('user_id', userId)
    .eq('ad_account_id', adAccountId)
    .eq('sync_enabled', false)

  const excludedCampaignIds = new Set((excludedRows || []).map(r => r.campaign_id))

  // Delete insights for excluded campaigns
  if (excludedCampaignIds.size > 0) {
    const excludedArr = Array.from(excludedCampaignIds)
    await supabase
      .from('ad_insights_cache')
      .delete()
      .eq('ad_account_id', adAccountId)
      .in('campaign_id', excludedArr)
    await supabase
      .from('campaign_insights')
      .delete()
      .eq('ad_account_id', adAccountId)
      .in('campaign_id', excludedArr)
  }

  // 2. Sync Ad Sets (paginado por cursor)
  const { allData: adsetsList, header: ah, pages: adsetPages } = await fetchAllPages(
    `${GRAPH_API}/act_${adAccountId}/adsets?fields=id,name,campaign_id,status,effective_status,optimization_goal,billing_event,bid_strategy,bid_amount,budget_remaining,daily_budget,lifetime_budget,start_time,end_time,targeting&limit=500&access_token=${accessToken}`,
    'AdSets'
  )
  totalApiCalls += adsetPages
  rateLimitHeader = ah
  const adsetsData = { data: adsetsList }

  if (adsetsData.data.length > 0) {
    const adsetNow = new Date().toISOString()
    const adsetRows = adsetsData.data.map((a: any) => ({
      user_id: userId,
      ad_account_id: adAccountId,
      campaign_id: a.campaign_id,
      ad_set_id: a.id,
      name: a.name,
      status: a.status,
      effective_status: a.effective_status,
      optimization_goal: a.optimization_goal,
      billing_event: a.billing_event,
      bid_strategy: a.bid_strategy,
      bid_amount: a.bid_amount,
      budget_remaining: parseBudget(a.budget_remaining),
      daily_budget: parseBudget(a.daily_budget),
      lifetime_budget: parseBudget(a.lifetime_budget),
      start_time: a.start_time,
      end_time: a.end_time,
      targeting: a.targeting || {},
      synced_at: adsetNow,
      updated_at: adsetNow,
    }))
    const adsetUpsertErr = await upsertEntityRows(
      'ad_sets', adsetRows, 'user_id,ad_account_id,ad_set_id'
    )
    if (adsetUpsertErr) {
      console.error('[Meta Sync] AdSets batch upsert error:', adsetUpsertErr)
      errors.push(`AdSets upsert: ${adsetUpsertErr}`)
    }
    totalRowsSynced += adsetsData.data.length
  }

  // 3. Sync Ads + Creatives (paginado por cursor)
  const { allData: adsList, header: adh, pages: adPages } = await fetchAllPages(
    `${GRAPH_API}/act_${adAccountId}/ads?fields=id,name,adset_id,campaign_id,status,effective_status,creative{id,name,object_story_spec,effective_object_story_id,url_tags},tracking_specs,ad_review_feedback&limit=500&access_token=${accessToken}`,
    'Ads'
  )
  totalApiCalls += adPages
  rateLimitHeader = adh
  const adsData = { data: adsList }

  if (adsData.data.length > 0) {
    const adNow = new Date().toISOString()
    const adRows = adsData.data.map((a: any) => {
      const creative = a.creative || {}
      const storySpec = creative.object_story_spec || {}
      const linkData = storySpec.link_data || {}
      const photoData = storySpec.photo_data || {}
      const videoData = storySpec.video_data || {}

      return {
        user_id: userId,
        ad_account_id: adAccountId,
        campaign_id: a.campaign_id,
        ad_set_id: a.adset_id,
        ad_id: a.id,
        name: a.name,
        status: a.status,
        effective_status: a.effective_status,
        creative_id: creative.id || null,
        title: linkData.name || linkData.caption || null,
        body: linkData.message || null,
        description: linkData.description || null,
        cta_type: linkData.call_to_action?.type || null,
        cta_text: linkData.call_to_action?.value?.text || null,
        image_url: photoData.url || linkData.picture || null,
        thumbnail_url: linkData.picture || null,
        video_id: videoData.id || null,
        website_url: linkData.link || null,
        trackings: a.tracking_specs || {},
        synced_at: adNow,
        updated_at: adNow,
      }
    })
    const adUpsertErr = await upsertEntityRows(
      'ads', adRows, 'user_id,ad_account_id,ad_id'
    )
    if (adUpsertErr) {
      console.error('[Meta Sync] Ads batch upsert error:', adUpsertErr)
      errors.push(`Ads upsert: ${adUpsertErr}`)
    }
    totalRowsSynced += adsData.data.length
  }

  // Helper to upsert insights in batches.
  // Breakdowns (placement/device) exigem colunas novas em ad_insights_cache
  // (migration 20261210002, NÃO aplicada por este código). Código tolerante
  // nos dois sentidos:
  // - pré-migration: linhas agregadas usam o onConflict antigo;
  // - pós-migration (unique inclui as dimensões): o upsert antigo falha com
  //   "no unique or exclusion constraint matching" e tentamos de novo com
  //   dimensões vazias + onConflict novo;
  // - linhas de breakdown só são buscadas com META_SYNC_BREAKDOWNS_ENABLED
  //   =true; se a flag ligar antes da migration, o erro de coluna vira
  //   breakdowns='schema_missing' (warning), sem falhar o sync principal.
  let schemaHasBreakdownDims: boolean | null = null
  // Coluna de conversas WhatsApp (migration 20261210004): null = ainda não
  // testada neste sync; false = ausente (upsert refeito sem ela, como antes).
  let schemaHasMessagingColumn: boolean | null = null
  const stripMessagingColumn = <T extends { messaging_conversations_started?: unknown }>(rows: T[]) =>
    rows.map(row => {
      const copy = { ...row }
      delete copy.messaging_conversations_started
      return copy
    })
  const AGGREGATE_CONFLICT =
    'ad_account_id,campaign_id,ad_set_id,ad_id,insight_level,date'
  const BREAKDOWN_CONFLICT =
    'ad_account_id,campaign_id,ad_set_id,ad_id,insight_level,date,publisher_platform,platform_position,impression_device'

  async function upsertInsights(
    rows: any[],
    level: string,
    breakdown = false
  ): Promise<void> {
    const BATCH_SIZE = 500

    function mapRow(row: any, withDims: boolean) {
      const purchases = extractActions(row.actions, 'purchase')
      const purchaseValue = extractActionValues(row.action_values, 'purchase')
      const leadCount = extractActions(row.actions, 'lead')
      // Conversas WhatsApp iniciadas (campanhas CTWA), gravadas na coluna
      // messaging_conversations_started (migration 20261210004). Pré-migration
      // o upsert falha por coluna ausente e o batch é refeito sem a coluna
      // (ver retry abaixo) — o sync segue como antes, sem perder o restante.
      const messagingConversations = extractActions(
        row.actions,
        'onsite_conversion.messaging_conversation_started_7d'
      )
      const base = {
        ad_account_id: adAccountId,
        campaign_id: row.campaign_id,
        // campaign_name é só o nome da campanha; nunca gravar nome do
        // conjunto/anúncio aqui (quebra matching por nome e rótulos).
        campaign_name: row.campaign_name || '',
        ad_set_id: row.adset_id || '',
        ad_id: row.ad_id || '',
        insight_level: level,
        spend: parseFloat(row.spend || '0'),
        clicks: parseInt(row.clicks || '0'),
        impressions: parseInt(row.impressions || '0'),
        reach: parseInt(row.reach || '0'),
        leads: Math.round(leadCount), // coluna INTEGER
        cpc: parseFloat(row.cpc || '0'),
        cpm: parseFloat(row.cpm || '0'),
        ctr: parseFloat(row.ctr || '0'),
        cost_per_lead: leadCount > 0 ? parseFloat(row.spend || '0') / leadCount : 0,
        conversions: purchases,
        conversion_value: purchaseValue,
        purchase_count: purchases,
        purchase_value: purchaseValue,
        initiate_checkout: extractActions(row.actions, 'initiate_checkout'),
        add_to_cart: extractActions(row.actions, 'add_to_cart'),
        landing_page_views: extractActions(row.actions, 'landing_page_view'),
        // unique_clicks real da Meta (coluna NUMERIC NOT NULL); sem o campo
        // na resposta grava 0 — nunca cópia de clicks (todos).
        unique_clicks: parseFloat(row.unique_clicks || '0') || 0,
        frequency: parseFloat(row.frequency || '0'),
        quality_ranking: row.quality_ranking || null,
        engagement_rate_ranking: row.engagement_rate_ranking || null,
        conversion_rate_ranking: row.conversion_rate_ranking || null,
        date: row.date_start,
        messaging_conversations_started: messagingConversations,
      }
      if (!withDims) return base
      return {
        ...base,
        publisher_platform: row.publisher_platform || '',
        platform_position: row.platform_position || '',
        impression_device: row.impression_device || '',
        attribution_window: window.attributionWindow,
      }
    }

    function isActiveRow(row: ReturnType<typeof mapRow>) {
      return (
        !excludedCampaignIds.has(row.campaign_id) &&
        (row.spend > 0 ||
          row.impressions > 0 ||
          row.clicks > 0 ||
          row.conversions > 0 ||
          row.landing_page_views > 0 ||
          row.initiate_checkout > 0 ||
          row.add_to_cart > 0 ||
          row.messaging_conversations_started > 0)
      )
    }

    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const slice = rows.slice(i, i + BATCH_SIZE)
      const withDims = breakdown || schemaHasBreakdownDims === true
      const mapped = slice.map(row => mapRow(row, withDims)).filter(isActiveRow)
      let batch = schemaHasMessagingColumn === false ? stripMessagingColumn(mapped) : mapped
      if (batch.length === 0) continue

      let { error } = await supabase
        .from('ad_insights_cache')
        .upsert(batch, { onConflict: withDims ? BREAKDOWN_CONFLICT : AGGREGATE_CONFLICT })

      // Pré-migration das conversas: coluna ausente → refaz o batch sem ela
      // (comportamento anterior) e não tenta de novo neste sync.
      if (
        error &&
        schemaHasMessagingColumn !== false &&
        /messaging_conversations_started|column .* does not exist|Could not find the .* column|schema cache/i.test(
          error.message
        )
      ) {
        schemaHasMessagingColumn = false
        batch = stripMessagingColumn(mapped)
        ;({ error } = await supabase
          .from('ad_insights_cache')
          .upsert(batch, { onConflict: withDims ? BREAKDOWN_CONFLICT : AGGREGATE_CONFLICT }))
      } else if (!error) {
        schemaHasMessagingColumn = true
      }

      // Pós-migration: unique antiga não existe mais; retry com dimensões.
      if (
        error &&
        !withDims &&
        /no unique or exclusion constraint|42P10/i.test(error.message)
      ) {
        schemaHasBreakdownDims = true
        const mappedDims = slice.map(row => mapRow(row, true)).filter(isActiveRow)
        batch = schemaHasMessagingColumn === false ? stripMessagingColumn(mappedDims) : mappedDims
        ;({ error } = await supabase
          .from('ad_insights_cache')
          .upsert(batch, { onConflict: BREAKDOWN_CONFLICT }))
        if (!error) schemaHasMessagingColumn = true
      }

      if (error) {
        if (
          breakdown &&
          /column .* does not exist|Could not find the .* column|schema cache/i.test(
            error.message
          )
        ) {
          breakdownsState = 'schema_missing'
          console.warn(
            '[Meta Sync] Breakdowns habilitados mas migration de ad_insights_cache ainda não aplicada — pulando breakdowns.'
          )
          return
        }
        errors.push(`Insights batch (${level}${breakdown ? ' breakdown' : ''}): ${error.message}`)
      } else {
        if (withDims) schemaHasBreakdownDims = true
        totalRowsSynced += batch.length
      }
    }
  }

  async function fetchInsights(
    level: string,
    fields: string,
    prefix: string,
    breakdowns?: string
  ): Promise<any[]> {
    const breakdownParam = breakdowns
      ? `&breakdowns=${encodeURIComponent(breakdowns)}`
      : ''
    const { allData, header, pages } = await fetchAllPages(
      `${GRAPH_API}/act_${adAccountId}/insights?fields=${fields}&level=${level}&time_increment=1&time_range=${timeRange}${attributionParam}${breakdownParam}&limit=500&access_token=${accessToken}`,
      prefix
    )
    totalApiCalls += pages
    rateLimitHeader = header
    return allData
  }

  // 4-6. Insights por nível, janela incremental/full + atribuição explícita
  // (action_attribution_windows=7d_click,1d_view — não mais o default da conta).
  const campaignInsightsData = await fetchInsights(
    'campaign',
    'campaign_id,campaign_name,impressions,clicks,unique_clicks,spend,ctr,cpc,cpm,reach,frequency,actions,action_values,quality_ranking,engagement_rate_ranking,conversion_rate_ranking',
    'Campaign insights'
  )
  if (campaignInsightsData.length > 0) {
    await upsertInsights(campaignInsightsData, 'campaign')
  }

  const adsetInsightsData = await fetchInsights(
    'adset',
    'campaign_id,campaign_name,adset_id,adset_name,impressions,clicks,unique_clicks,spend,ctr,cpc,cpm,reach,frequency,actions,action_values',
    'AdSet insights'
  )
  if (adsetInsightsData.length > 0) {
    await upsertInsights(adsetInsightsData, 'adset')
  }

  const adInsightsData = await fetchInsights(
    'ad',
    'campaign_id,campaign_name,adset_id,ad_id,ad_name,impressions,clicks,unique_clicks,spend,ctr,cpc,cpm,reach,frequency,actions,action_values',
    'Ad insights'
  )
  if (adInsightsData.length > 0) {
    await upsertInsights(adInsightsData, 'ad')
  }

  // 7. Breakdowns placement/device (nível anúncio; rollup por campanha é
  // possível a partir daí). Desligado por default até a migration
  // 20261210002 ser aplicada em produção e a flag ser ligada.
  if (process.env.META_SYNC_BREAKDOWNS_ENABLED === 'true') {
    breakdownsState = 'synced'
    const placementData = await fetchInsights(
      'ad',
      'campaign_id,campaign_name,adset_id,ad_id,ad_name,impressions,clicks,unique_clicks,spend,ctr,cpc,cpm,reach,frequency,actions,action_values',
      'Placement breakdown insights',
      'publisher_platform,platform_position'
    )
    if (placementData.length > 0) {
      await upsertInsights(placementData, 'ad', true)
    }
    if ((breakdownsState as SyncResult['breakdowns']) !== 'schema_missing') {
      const deviceData = await fetchInsights(
        'ad',
        'campaign_id,campaign_name,adset_id,ad_id,ad_name,impressions,clicks,unique_clicks,spend,ctr,cpc,cpm,reach,frequency,actions,action_values',
        'Device breakdown insights',
        'impression_device'
      )
      if (deviceData.length > 0) {
        await upsertInsights(deviceData, 'ad', true)
      }
    }
  }

  return buildResult()
  } catch (err) {
    if (err instanceof MetaTokenInvalidError) {
      await recordTokenInvalidAlert()
      return buildResult()
    }
    throw err
  } finally {
    // CORREÇÃO W9 (auditoria tracking): libera o advisory lock ao final do sync
    // (sucesso ou erro). Setamos sync_lock_until = NULL para permitir próximos syncs.
    await supabase
      .from('ad_accounts')
      .update({ sync_lock_until: null })
      .eq('ad_account_id', adAccountId)
      .eq('user_id', userId)
      .eq('sync_lock_until', lockUntil)
      .then(({ error }) => {
        if (error && !/column .* does not exist/i.test(error.message)) {
          console.warn('[Meta Sync] Failed to release lock:', error.message)
        }
      })
  }
}
