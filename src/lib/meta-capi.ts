import { createAdminClient } from '@/utils/supabase/admin'
import { decryptApiKey } from '@/lib/encryption'
// CORREÇÃO W5 (auditoria tracking): META_GRAPH_API era hardcoded aqui e em
// meta-graph-api.ts. Agora importamos o GRAPH_API canonico (single source of truth).
import { GRAPH_API } from '@/lib/meta-graph-api'
import { resolveCapiActionSource } from '@/lib/wa-sales-marking'
import { normalizePhoneWithDdi, countryFromPhone, resolveTestEventCode, sha256Hex } from '@/lib/meta-matching'
import { capiRetryDelayMs, CAPI_OUTBOX_MAX_ATTEMPTS } from '@/lib/capi-outbox-policy'
export { capiRetryDelayMs, CAPI_OUTBOX_MAX_ATTEMPTS }

// Token global META_CAPI_ACCESS_TOKEN mantido APENAS como fallback para pixels
// da própria Flowyn (ambiente dev/teste). Em produção multi-produtor, cada pixel
// deve ter seu próprio capi_access_token (ou um ad_account access_token válido).
const FALLBACK_CAPI_TOKEN = process.env.META_CAPI_ACCESS_TOKEN || ''

// Eventos suportados pela Meta Conversions API
export type CapiEventName = 'PageView' | 'ViewContent' | 'InitiateCheckout' | 'AddPaymentInfo' | 'Purchase' | 'Refund'

// Dados base para qualquer evento CAPI
export interface CapiEventData {
  eventId: string                    // ID do evento para dedup com pixel client-side
  eventName: CapiEventName
  pixelId?: string                   // Opcional: override do pixel (senão resolve via plan_id)
  planId?: string                    // Usado para resolver pixel via plan_pixels
  productId?: string
  producerId: string
  clientIp: string
  userAgent: string
  eventSourceUrl: string
  trackingParams?: Record<string, string> | null
  externalId?: string                // ID anônimo persistente (_fl_uid) para Advanced Matching
  value?: number                     // Valor do plano/produto (eventos de funil)
  currency?: string                  // Moeda do valor (padrão BRL)
  eventTime?: string | number        // Momento real do evento (ex.: pagamento); padrão: agora
}

// Dados específicos do evento Purchase (extende o base)
export interface CapiOrderData extends CapiEventData {
  eventName: 'Purchase' | 'Refund'
  orderId: string
  amount: number
  customerEmail: string
  customerPhone: string
  customerName: string
  customerDocument: string
}

// Dados para eventos de funil (PageView, ViewContent, InitiateCheckout)
export interface CapiFunnelData extends CapiEventData {
  eventName: 'PageView' | 'ViewContent' | 'InitiateCheckout' | 'AddPaymentInfo'
  customerEmail?: string
  customerPhone?: string
  customerName?: string
}

const sha256 = sha256Hex

function normalizeName(name?: string | null): string {
  if (!name) return ''
  return name.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z\s]/g, '')
}

/**
 * Resolve qual access_token usar para enviar eventos CAPI deste pixel.
 *
 * Prioridade (correção CAPI-per-producer — issue #2/#3 da auditoria tracking):
 * 1. capi_access_token do próprio pixel (campo novo em `pixels.capi_access_token`)
 * 2. access_token do ad_account do produtor (deferred via `getDecryptedToken` from meta-oauth)
 * 3. fallback global META_CAPI_ACCESS_TOKEN (para pixels da própria plataforma)
 *
 * Retorna null se nenhum token estiver configurado — caller deve skipar o envio.
 */
async function resolveCapiAccessToken(
  supabase: ReturnType<typeof createAdminClient>,
  pixelRowId: string,
  producerId: string,
  encryptedPixelCapiToken: string | null
): Promise<string | null> {
  // 1. Token do próprio pixel (mais específico)
  if (encryptedPixelCapiToken) {
    try {
      const decrypted = decryptApiKey(encryptedPixelCapiToken)
      if (decrypted) return decrypted
    } catch (err) {
      console.warn('[Meta CAPI] Falha ao decriptar capi_access_token do pixel:', err)
    }
  }

  // 2. access_token do ad_account do produtor (qualquer conta ativa dele)
  try {
    const { getDecryptedToken } = await import('@/lib/meta-oauth')
    // getDecryptedToken espera (adAccountId, userId). Não sabemos qual ad_account
    // está vinculada a este pixel, então buscamos a primeira conta ativa do produtor.
    const { data: adAccount } = await supabase
      .from('ad_accounts')
      .select('ad_account_id')
      .eq('user_id', producerId)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (adAccount?.ad_account_id) {
      const token = await getDecryptedToken(adAccount.ad_account_id, producerId)
      if (token) return token
    }
  } catch (err) {
    console.warn('[Meta CAPI] Falha ao buscar ad_account access_token do produtor:', err)
  }

  // 3. Fallback global: só com opt-in explícito (produção multi-produtor não
  // deve enviar evento de um produtor com token de outro/da plataforma)
  if (FALLBACK_CAPI_TOKEN && process.env.META_CAPI_ALLOW_GLOBAL_FALLBACK === 'true') return FALLBACK_CAPI_TOKEN

  return null
}

/**
 * Resolve o pixel_id e configuração a partir de plan_id ou pixel_id direto.
 */
async function resolvePixel(
  supabase: ReturnType<typeof createAdminClient>,
  planId?: string,
  pixelIdOverride?: string,
  producerId?: string
) {
  // Se pixelId foi passado diretamente, usa ele. Aceita tanto o UUID interno
  // da linha em `pixels` quanto o ID Meta do pixel (o checkout envia o ID
  // Meta, que fica criptografado na coluna pixel_id — por isso a comparação
  // precisa descriptografar as linhas ativas do produtor).
  if (pixelIdOverride) {
    let overrideQuery = supabase
      .from('pixels')
      .select('id, pixel_id, platform, is_active, capi_access_token')
      .eq('id', pixelIdOverride)
    if (producerId) overrideQuery = overrideQuery.eq('user_id', producerId)
    const { data: pixel } = await overrideQuery.maybeSingle()

    if (pixel?.is_active && pixel.platform === 'meta') {
      return pixel
    }

    let query = supabase
      .from('pixels')
      .select('id, pixel_id, platform, is_active, capi_access_token')
      .eq('platform', 'meta')
      .eq('is_active', true)
    if (producerId) query = query.eq('user_id', producerId)
    const { data: candidates } = await query.limit(50)
    const match = (candidates ?? []).find(
      (candidate) => decryptApiKey(candidate.pixel_id) === pixelIdOverride
    )
    if (match) return match
  }

  // Resolve via plan_pixels (pode haver mais de um pixel por plano)
  if (planId) {
    const { data: planPixels } = await supabase
      .from('plan_pixels')
      .select('pixel:pixels(id, pixel_id, platform, is_active, capi_access_token)')
      .eq('plan_id', planId)
      .limit(10)

    for (const planPixel of planPixels ?? []) {
      const raw = planPixel?.pixel
      const pixelRow = Array.isArray(raw) ? raw[0] : raw
      if (pixelRow?.is_active && pixelRow.platform === 'meta') {
        return pixelRow
      }
    }
  }

  return null
}

type PixelRow = { id: string; pixel_id: string; platform: string; is_active: boolean; capi_access_token: string | null }

/** Todos os pixels Meta ativos do plano (multi-pixel), ou o override único. */
async function resolvePixels(
  supabase: ReturnType<typeof createAdminClient>,
  planId?: string,
  pixelIdOverride?: string,
  producerId?: string
): Promise<PixelRow[]> {
  if (pixelIdOverride) {
    const one = await resolvePixel(supabase, undefined, pixelIdOverride, producerId)
    return one ? [one as PixelRow] : []
  }
  if (planId) {
    const { data: planPixels } = await supabase
      .from('plan_pixels')
      .select('pixel:pixels(id, pixel_id, platform, is_active, capi_access_token, user_id)')
      .eq('plan_id', planId)
      .limit(10)
    const rows: PixelRow[] = []
    const seen = new Set<string>()
    for (const planPixel of planPixels ?? []) {
      const raw = (planPixel as { pixel?: unknown })?.pixel
      const row = (Array.isArray(raw) ? raw[0] : raw) as (PixelRow & { user_id?: string }) | null
      if (!row?.is_active || row.platform !== 'meta') continue
      if (producerId && row.user_id && row.user_id !== producerId) continue
      if (seen.has(row.id)) continue
      seen.add(row.id)
      rows.push(row)
    }
    if (rows.length) return rows
  }
  const one = await resolvePixel(supabase, planId, undefined, producerId)
  return one ? [one as PixelRow] : []
}


/**
 * Envia um evento CAPI para a Meta.
 * Suporta PageView, ViewContent, InitiateCheckout e Purchase.
 *
 * Para Purchase, mantém compatibilidade com a interface CapiOrderData existente.
 * Para eventos de funil, usa CapiFunnelData.
 */
export async function sendCapiEvent(data: CapiOrderData | CapiFunnelData) {
  const supabase = createAdminClient()
  const pixels = await resolvePixels(supabase, data.planId, data.pixelId, data.producerId)
  if (!pixels.length) {
    console.warn('[Meta CAPI] No active Meta pixel linked to this event — skipping')
    await logTrackingEvent(supabase, data, 'skipped', 'No active Meta pixel linked')
    return null
  }
  let last: unknown = null
  for (const pixelRow of pixels) {
    last = await deliverToPixel(supabase, data, pixelRow)
  }
  return last
}

/** Evento de reembolso/chargeback: mesmo matching do Purchase, valor negativo. */
export async function sendCapiRefundEvent(data: Omit<CapiOrderData, 'eventName' | 'eventId'>) {
  return sendCapiEvent({
    ...data,
    eventName: 'Refund',
    eventId: `refund_${data.orderId}`,
    amount: -Math.abs(data.amount),
  })
}

function buildPayload(data: CapiOrderData | CapiFunnelData, pixelId: string) {
  const userData: Record<string, unknown> = {
    client_ip_address: data.clientIp,
    client_user_agent: data.userAgent,
  }
  let customerEmail = '', customerPhone = '', customerName = ''
  if ('customerEmail' in data) {
    customerEmail = data.customerEmail || ''
    customerPhone = data.customerPhone || ''
    customerName = data.customerName || ''
  }
  if (customerEmail) userData.em = [sha256(customerEmail)]
  const cleanPhone = normalizePhoneWithDdi(customerPhone)
  if (cleanPhone) {
    userData.ph = [sha256(cleanPhone)]
    const country = countryFromPhone(cleanPhone)
    if (country) userData.country = [sha256(country)]
  }
  const cleanName = normalizeName(customerName)
  if (cleanName) {
    const parts = cleanName.split(/\s+/)
    if (parts[0]) userData.fn = [sha256(parts[0])]
    if (parts.slice(1).join(' ')) userData.ln = [sha256(parts.slice(1).join(' '))]
  }
  if (data.trackingParams?._fbp) userData.fbp = data.trackingParams._fbp
  if (data.trackingParams?._fbc) userData.fbc = data.trackingParams._fbc
  else if (data.trackingParams?.fbclid) userData.fbc = `fb.1.${Date.now()}.${data.trackingParams.fbclid}`
  if (data.externalId) userData.external_id = [sha256(data.externalId)]

  const customData: Record<string, unknown> = {}
  if (data.productId) { customData.content_ids = [data.productId]; customData.content_type = 'product' }
  if ((data.eventName === 'Purchase' || data.eventName === 'Refund') && 'amount' in data) {
    customData.value = (data as CapiOrderData).amount
    customData.currency = 'BRL'
    customData.order_id = (data as CapiOrderData).orderId
    customData.content_type = 'product'
  } else if (typeof data.value === 'number' && Number.isFinite(data.value) && data.value > 0) {
    customData.value = data.value
    customData.currency = data.currency || 'BRL'
  }
  if (data.trackingParams) {
    const tp = data.trackingParams
    for (const k of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','campaign_id','adset_id','ad_id'] as const) {
      if (tp[k]) customData[k] = tp[k]
    }
  }
  const actionSource = resolveCapiActionSource(data.trackingParams)
  if (actionSource.actionSource === 'business_messaging') userData.ctwa_clid = actionSource.ctwaClid
  const eventTime = data.eventTime
    ? Math.floor(new Date(data.eventTime).getTime() / 1000)
    : Math.floor(Date.now() / 1000)
  const testEventCode = resolveTestEventCode(process.env, pixelId)
  return {
    ...(testEventCode ? { test_event_code: testEventCode } : {}),
    data: [{
      event_name: data.eventName,
      event_time: Number.isFinite(eventTime) && eventTime > 0 ? eventTime : Math.floor(Date.now() / 1000),
      event_id: data.eventId,
      action_source: actionSource.actionSource,
      ...(actionSource.actionSource === 'business_messaging'
        ? { messaging_channel: actionSource.messagingChannel }
        : { event_source_url: data.eventSourceUrl }),
      user_data: userData,
      custom_data: Object.keys(customData).length ? customData : undefined,
    }],
  }
}

async function postToMeta(pixelId: string, accessToken: string, payload: unknown) {
  const response = await fetch(`${GRAPH_API}/${pixelId}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(payload as object), access_token: accessToken }),
    signal: AbortSignal.timeout(10_000),
  })
  const result = await response.json().catch(() => ({}))
  return { ok: Boolean((result as { events_received?: unknown }).events_received), result }
}

async function deliverToPixel(
  supabase: ReturnType<typeof createAdminClient>,
  data: CapiOrderData | CapiFunnelData,
  pixelRow: PixelRow,
) {
  const pixelId = decryptApiKey(pixelRow.pixel_id)
  const payload = buildPayload(data, pixelId)
  // Outbox: persiste antes de enviar (colunas da migration fase1). Se a
  // migration ainda não foi aplicada, cai para envio direto + log legado.
  let outboxId: string | null = null
  const { data: inserted, error: insertError } = await supabase
    .from('tracking_events')
    .insert({
      order_id: 'orderId' in data ? (data as CapiOrderData).orderId : null,
      product_id: data.productId || null,
      producer_id: data.producerId,
      platform: 'meta',
      event_name: data.eventName,
      event_id: data.eventId,
      status: 'pending',
      pixel_id: pixelId,
      payload,
      attempts: 0,
      next_retry_at: new Date().toISOString(),
      event_time: new Date(payload.data[0].event_time * 1000).toISOString(),
    })
    .select('id')
    .maybeSingle()
  if (!insertError && inserted?.id) outboxId = inserted.id

  const accessToken = await resolveCapiAccessToken(supabase, pixelRow.id, data.producerId, pixelRow.capi_access_token)
  if (!accessToken) {
    if (outboxId) await markOutbox(supabase, outboxId, 'failed', 1, 'No CAPI access token available')
    else await logTrackingEvent(supabase, data, 'skipped', 'No CAPI access token available')
    return null
  }
  try {
    const { ok, result } = await postToMeta(pixelId, accessToken, payload)
    if (outboxId) {
      await markOutbox(supabase, outboxId, ok ? 'sent' : 'failed', 1,
        ok ? null : JSON.stringify((result as { error?: unknown }).error ?? result).slice(0, 500), result)
    } else {
      await logTrackingEvent(supabase, data, ok ? 'sent' : 'failed',
        ok ? null : JSON.stringify((result as { error?: unknown }).error ?? result).slice(0, 500), result)
    }
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (outboxId) await markOutbox(supabase, outboxId, 'failed', 1, message.slice(0, 500))
    else await logTrackingEvent(supabase, data, 'failed', message.slice(0, 500))
    console.error(`[Meta CAPI] ${data.eventName} send error:`, message)
    return null
  }
}

async function markOutbox(
  supabase: ReturnType<typeof createAdminClient>,
  id: string, status: string, attempts: number,
  errorMessage: string | null, response?: unknown,
) {
  const retryable = status === 'failed' && attempts < CAPI_OUTBOX_MAX_ATTEMPTS
  await supabase.from('tracking_events').update({
    status: retryable ? 'pending' : status,
    attempts,
    error_message: errorMessage,
    response: response ?? null,
    next_retry_at: retryable ? new Date(Date.now() + capiRetryDelayMs(attempts)).toISOString() : null,
  }).eq('id', id)
}

/** Reprocessa eventos CAPI pendentes do outbox (cron). Idempotente: mesmo event_id. */
export async function processCapiOutbox(limit = 50): Promise<{ processed: number; sent: number; failed: number }> {
  const supabase = createAdminClient()
  const { data: rows, error } = await supabase
    .from('tracking_events')
    .select('id, producer_id, pixel_id, payload, attempts, event_name')
    .eq('status', 'pending')
    .lte('next_retry_at', new Date().toISOString())
    .order('next_retry_at', { ascending: true })
    .limit(limit)
  if (error || !rows?.length) return { processed: 0, sent: 0, failed: 0 }
  let sent = 0, failed = 0
  for (const row of rows) {
    const attempts = (row.attempts ?? 0) + 1
    const pixelRow = row.pixel_id
      ? await resolvePixel(supabase, undefined, row.pixel_id, row.producer_id)
      : null
    const token = pixelRow
      ? await resolveCapiAccessToken(supabase, pixelRow.id, row.producer_id, pixelRow.capi_access_token)
      : null
    if (!pixelRow || !token || !row.payload) {
      await markOutbox(supabase, row.id, 'failed', attempts, 'Pixel/token indisponível no retry')
      failed++
      continue
    }
    try {
      const { ok, result } = await postToMeta(row.pixel_id, token, row.payload)
      await markOutbox(supabase, row.id, ok ? 'sent' : 'failed', attempts,
        ok ? null : JSON.stringify((result as { error?: unknown }).error ?? result).slice(0, 500), result)
      if (ok) sent++; else failed++
    } catch (e) {
      await markOutbox(supabase, row.id, 'failed', attempts, (e instanceof Error ? e.message : String(e)).slice(0, 500))
      failed++
    }
  }
  return { processed: rows.length, sent, failed }
}

async function logTrackingEvent(
  supabase: ReturnType<typeof createAdminClient>,
  data: CapiEventData,
  status: string,
  errorMessage: string | null,
  response?: unknown
) {
  try {
    await supabase.from('tracking_events').insert({
      order_id: 'orderId' in data ? (data as CapiOrderData).orderId : null,
      product_id: data.productId || null,
      producer_id: data.producerId,
      platform: 'meta',
      event_name: data.eventName,
      event_id: data.eventId,
      status,
      response: response || null,
      error_message: errorMessage,
    })
  } catch (err) {
    console.warn('[Meta CAPI] Failed to log tracking event:', err)
  }
}

export type { CapiOrderData as CapiPurchaseData }
