// Allowlist de parâmetros de tracking aceitos do navegador.
//
// Tracking nunca pode bloquear uma compra nem virar vetor de injeção:
// chaves fora da lista (ex.: ctwa_clid, que só o endpoint autenticado do
// agente WhatsApp pode gravar) são descartadas, valores são truncados.
export const TRACKING_PARAM_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'src',
  'sck',
  'fbclid',
  'gclid',
  'ttclid',
  '_fbp',
  '_fbc',
  '_fl_uid',
  'fl_sid',
  'campaign_id',
  'adset_id',
  'ad_id',
] as const

const ALLOWED = new Set<string>(TRACKING_PARAM_KEYS)
const MAX_VALUE_LENGTH = 256

export function sanitizeTrackingParams(
  input: unknown
): Record<string, string> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!ALLOWED.has(key)) continue
    if (typeof value !== 'string' && typeof value !== 'number') continue
    const text = String(value).trim()
    if (!text) continue
    out[key] = text.slice(0, MAX_VALUE_LENGTH)
  }
  return Object.keys(out).length > 0 ? out : undefined
}
