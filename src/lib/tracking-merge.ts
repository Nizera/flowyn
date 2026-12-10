// Merge sem perdas de parâmetros de tracking (Fase 1, item 12).
//
// Regra central: fontes são mescladas chave a chave, nunca sobrescritas em
// bloco. Uma visita parcial (ex.: só fbclid novo, sem UTMs) atualiza as
// chaves que traz e preserva as anteriores; chave vazia/ausente nunca apaga
// valor existente. A ordem dos argumentos é da menor para a maior prioridade
// (a última fonte vence por chave).
//
// Helper puro e client-safe (sem server-only): usado pelo checkout, pelo
// redirect /r/ e espelhado manualmente no JS do tracker /t/ (que é uma
// string servida ao browser e não pode importar este módulo).

// Mesma allowlist de src/lib/tracking-params.ts (duplicada de propósito para
// este módulo não ter imports e poder ser testado com node --test; o teste
// unitário garante que as duas listas não divergem).
export const TRACKING_MERGE_KEYS = [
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

const ALLOWED = new Set<string>(TRACKING_MERGE_KEYS)
const MAX_VALUE_LENGTH = 256

export type TrackingParams = Record<string, string>

/**
 * Mescla fontes de tracking (cookie, sessionStorage, URL, referer...) sem
 * perder chaves: cada fonte só sobrescreve as chaves que realmente traz.
 * Chaves fora da allowlist e valores vazios/não-textuais são ignorados.
 */
export function mergeTrackingParams(
  ...sources: Array<Record<string, unknown> | null | undefined>
): TrackingParams {
  const out: TrackingParams = {}
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    for (const [key, value] of Object.entries(source)) {
      if (!ALLOWED.has(key)) continue
      if (typeof value !== 'string' && typeof value !== 'number') continue
      const text = String(value).trim()
      if (!text) continue
      out[key] = text.slice(0, MAX_VALUE_LENGTH)
    }
  }
  return out
}

/** Extrai só as chaves pedidas de uma fonte (ex.: query string já lida). */
export function pickTrackingParams(
  source: Record<string, unknown> | null | undefined,
  keys: readonly string[] = TRACKING_MERGE_KEYS
): TrackingParams {
  if (!source) return {}
  const picked: Record<string, unknown> = {}
  for (const key of keys) {
    if (key in source) picked[key] = source[key]
  }
  return mergeTrackingParams(picked)
}

/**
 * Lê o cookie _fl_utm (JSON url-encoded ou cru). Qualquer lixo vira {}
 * em vez de derrubar a captura.
 */
export function parseTrackingCookie(
  raw: string | null | undefined
): TrackingParams {
  if (!raw) return {}
  for (const candidate of [raw, safeDecode(raw)]) {
    if (!candidate) continue
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return mergeTrackingParams(parsed as Record<string, unknown>)
      }
    } catch {}
  }
  return {}
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/** fbclid embutido num _fbc no formato fb.<subdomain>.<timestamp>.<fbclid>. */
export function fbclidFromFbc(fbc: string | null | undefined): string | null {
  if (!fbc) return null
  const parts = fbc.split('.')
  if (parts.length < 4 || parts[0] !== 'fb') return null
  // fbclid pode conter pontos: tudo depois do timestamp é o clique.
  const click = parts.slice(3).join('.')
  return click || null
}

/**
 * _fbc coerente com o fbclid mais recente:
 * - fbclid novo (diferente do embutido no _fbc atual) regenera o _fbc com
 *   timestamp de agora — antes o _fbc antigo vencia para sempre e o clique
 *   novo nunca chegava à Meta;
 * - mesmo fbclid preserva o _fbc existente (timestamp original do clique);
 * - sem fbclid, mantém o _fbc que houver.
 */
export function resolveFbc(
  existingFbc: string | null | undefined,
  fbclid: string | null | undefined,
  nowMs: number = Date.now()
): string | null {
  const click = fbclid?.trim()
  if (!click) return existingFbc?.trim() || null
  if (existingFbc && fbclidFromFbc(existingFbc) === click) return existingFbc
  return `fb.1.${nowMs}.${click}`
}

/**
 * Identidade de sessão/usuário sem quebrar correlação: o primeiro candidato
 * não-vazio vence. No redirect, o fl_sid vindo da landing (query) tem
 * prioridade sobre o cookie local — sobrescrever com um ID novo quebrava a
 * correlação landing↔checkout.
 */
export function pickIdentityValue(
  ...candidates: Array<string | null | undefined>
): string | null {
  for (const candidate of candidates) {
    const text = candidate?.trim()
    if (text) return text.slice(0, MAX_VALUE_LENGTH)
  }
  return null
}
