// Definições únicas das métricas do dashboard.
//
// Convenções (auditoria 2026-12-10):
// - Receita exibida (rastreada, total, ticket, ROAS) é BRUTA: orders.amount,
//   que já inclui order bumps. É a base comparável ao valor de compra da Meta.
// - Receita líquida (net_value, pós-taxa Asaas) só entra no lucro.
// - Razão sem denominador é null ("sem dados"), nunca 0 disfarçado de resultado.
// - Cliques do cache são "cliques (todos)" da Meta, não cliques no link:
//   CTR/CPC calculados sobre eles devem ser rotulados como (todos).

export function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''))
  return Number.isFinite(n) ? n : 0
}

/** Razão ou null quando o denominador é zero/ausente. */
export function ratioOrNull(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null
  return numerator / denominator
}

/** CTR (%) sobre cliques (todos), definição Meta: cliques/impressões×100. */
export function ctrAll(clicks: number, impressions: number): number | null {
  const r = ratioOrNull(clicks, impressions)
  return r === null ? null : r * 100
}

/** CPC (todos): gasto/cliques. */
export function cpcAll(spend: number, clicks: number): number | null {
  return ratioOrNull(spend, clicks)
}

/** CPM: gasto/impressões×1000. */
export function cpm(spend: number, impressions: number): number | null {
  const r = ratioOrNull(spend, impressions)
  return r === null ? null : r * 1000
}

/** CPA: gasto/conversões. */
export function cpa(spend: number, conversions: number): number | null {
  return ratioOrNull(spend, conversions)
}

/** ROAS: receita bruta atribuída/gasto. */
export function roas(grossRevenue: number, spend: number): number | null {
  return ratioOrNull(grossRevenue, spend)
}

/**
 * Custo por conversa iniciada no WhatsApp (definição Meta para CTWA):
 * gasto das campanhas com conversas / conversas iniciadas. O gasto de
 * campanhas sem nenhuma conversa NÃO entra no numerador.
 */
export function costPerMessagingConversation(
  spendWithConversations: number,
  conversationsStarted: number
): number | null {
  return ratioOrNull(spendWithConversations, conversationsStarted)
}

type OrderAmounts = { amount?: unknown; net_value?: unknown }

/** Receita bruta do pedido (inclui bumps). */
export function orderGross(order: OrderAmounts): number {
  return toNumber(order.amount)
}

/** Receita líquida pós-taxa; fallback para o bruto só quando net é desconhecido. */
export function orderNet(order: OrderAmounts): number {
  const net = toNumber(order.net_value)
  return net > 0 ? net : orderGross(order)
}

export function isWhatsAppTracking(trackingParams: unknown): boolean {
  if (!trackingParams || typeof trackingParams !== 'object') return false
  const tp = trackingParams as Record<string, unknown>
  return (typeof tp.wa_agent === 'string' && tp.wa_agent.length > 0)
    || tp.utm_source === 'whatsapp'
}

/** Venda WhatsApp originada de clique em anúncio (tem ctwa_clid). */
export function isCtwaTracking(trackingParams: unknown): boolean {
  if (!trackingParams || typeof trackingParams !== 'object') return false
  const tp = trackingParams as Record<string, unknown>
  return isWhatsAppTracking(tp)
    && typeof tp.ctwa_clid === 'string'
    && tp.ctwa_clid.trim().length >= 8
}

/** Limites inclusivos do período em America/Sao_Paulo (UTC-3, sem DST desde 2019). */
export function periodBoundsBr(startDate: string, endDate: string): { startTs: string; endTs: string } {
  return {
    startTs: `${startDate}T00:00:00-03:00`,
    endTs: `${endDate}T23:59:59.999-03:00`,
  }
}

/** Dia (YYYY-MM-DD) de um timestamp no fuso de Brasília. */
export function brDateKey(timestamp: string): string {
  return new Date(timestamp).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
}

/** Lista inclusiva de dias YYYY-MM-DD entre início e fim. */
export function eachDay(startDate: string, endDate: string): string[] {
  const days: string[] = []
  const cursor = new Date(`${startDate}T12:00:00Z`)
  const end = new Date(`${endDate}T12:00:00Z`)
  while (cursor <= end) {
    days.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return days
}

/**
 * Custos fixos do período (product_costs sem product_id) são aplicados uma
 * única vez no total. Na quebra por campanha, rateia proporcionalmente aos
 * pedidos atribuídos; campanha sem pedidos não recebe custo.
 */
export function allocateFixedCost(totalFixedCost: number, partOrders: number, totalOrders: number): number {
  if (totalFixedCost <= 0 || partOrders <= 0 || totalOrders <= 0) return 0
  return totalFixedCost * (partOrders / totalOrders)
}

/** Linha agregada de insights (sem dimensões de breakdown). */
export function isAggregatedInsightRow(row: {
  publisher_platform?: string | null
  platform_position?: string | null
  impression_device?: string | null
}): boolean {
  return !row.publisher_platform && !row.platform_position && !row.impression_device
}
