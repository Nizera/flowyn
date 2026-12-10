// Marcação de origem das vendas fechadas pelo agente de WhatsApp.
//
// Pedidos criados pelo endpoint do agente (legado Ceia ou Muse Connect)
// gravam UTMs fixas em tracking_params para a atribuição existente e o
// Purchase CAPI enxergarem a origem. Quando o agente captura o ctwa_clid
// (identificador do clique no anúncio clique-para-WhatsApp), ele viaja no
// pedido e o Purchase vira evento de mensageria na Meta.

const CTWA_CLID_PATTERN = /^[A-Za-z0-9._-]{8,512}$/

export function isValidCtwaClid(value: unknown): value is string {
  return typeof value === 'string' && CTWA_CLID_PATTERN.test(value.trim())
}

export type WaAgentTrackingInput = {
  mode: 'legacy' | 'producer'
  userId?: string
  idempotencyKey: string
  orderBumpIds?: string[]
  ctwaClid?: string | null
}

export function buildWaAgentTrackingParams(input: WaAgentTrackingInput): Record<string, unknown> {
  const waAgent = input.mode === 'legacy' ? 'ceia-whatsapp' : 'muse-connect'
  return {
    wa_agent: waAgent,
    ...(input.mode === 'producer' && input.userId ? { wa_agent_user_id: input.userId } : {}),
    wa_agent_idempotency_key: input.idempotencyKey,
    source: input.mode === 'legacy' ? 'whatsapp_agent' : 'producer_agent',
    utm_source: 'whatsapp',
    utm_medium: 'ctwa',
    utm_campaign: waAgent,
    ...(input.orderBumpIds && input.orderBumpIds.length > 0 ? { order_bump_ids: input.orderBumpIds } : {}),
    ...(isValidCtwaClid(input.ctwaClid) ? { ctwa_clid: input.ctwaClid.trim() } : {}),
  }
}

export function isWhatsAppOrder(trackingParams: unknown): boolean {
  if (!trackingParams || typeof trackingParams !== 'object') return false
  const params = trackingParams as Record<string, unknown>
  return typeof params.wa_agent === 'string' && params.wa_agent.length > 0
}

export type CapiActionSource =
  | { actionSource: 'website' }
  | { actionSource: 'business_messaging'; messagingChannel: 'whatsapp'; ctwaClid: string }

// Sem ctwa_clid válido, mantém exatamente o comportamento atual (website).
export function resolveCapiActionSource(
  trackingParams?: Record<string, string> | null,
): CapiActionSource {
  const ctwaClid = trackingParams?.ctwa_clid
  if (isValidCtwaClid(ctwaClid)) {
    return { actionSource: 'business_messaging', messagingChannel: 'whatsapp', ctwaClid: ctwaClid.trim() }
  }
  return { actionSource: 'website' }
}
