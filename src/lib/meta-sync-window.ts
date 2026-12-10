// Janela do sync Meta + classificação de erro de token (Fase 1, item 11).
//
// Helper puro (sem server-only/Supabase) para ser testável com node --test;
// src/lib/meta-sync.ts consome daqui.

export const DEFAULT_SYNC_WINDOW_DAYS = 7
export const MAX_SYNC_WINDOW_DAYS = 90
/** Fallback da reconciliação completa quando não há data inicial conhecida. */
export const FULL_SYNC_FALLBACK_DAYS = 90

/**
 * Janela de atribuição explícita pedida à Meta nos insights. Antes valia o
 * default da conta (não registrado em lugar nenhum); agora o sync pede
 * sempre 7d_click + 1d_view e expõe o valor no resultado/sync_logs.
 */
export const META_ATTRIBUTION_WINDOWS = ['7d_click', '1d_view'] as const
export const META_ATTRIBUTION_WINDOW_LABEL = META_ATTRIBUTION_WINDOWS.join('+')

export type MetaSyncMode = 'incremental' | 'full'

export interface MetaSyncOptions {
  /**
   * 'incremental' (default): só os últimos `windowDays` dias.
   * 'full': reconciliação completa desde `syncFromDate` — só quando pedido
   * explicitamente (cron ?full=1 ou chamador passando mode:'full').
   */
  mode?: MetaSyncMode
  /** Atalho para mode:'full'. */
  full?: boolean
  /** Dias da janela incremental (default 7, clamp 1..90). */
  windowDays?: number
  /** Data inicial da reconciliação completa (ISO ou YYYY-MM-DD). */
  syncFromDate?: string | null
}

export interface ResolvedSyncWindow {
  mode: MetaSyncMode
  /** YYYY-MM-DD (America/Sao_Paulo), inclusivo. */
  since: string
  /** YYYY-MM-DD (America/Sao_Paulo), inclusivo. */
  until: string
  /** Dias efetivamente cobertos pela janela incremental; null no full. */
  windowDays: number | null
  attributionWindow: string
}

/** Normaliza dias de janela vindos de opção/env/query. Inválido → null. */
export function parseSyncWindowDays(
  value: unknown
): number | null {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : NaN
  if (!Number.isFinite(num)) return null
  const days = Math.floor(num)
  if (days < 1) return null
  return Math.min(days, MAX_SYNC_WINDOW_DAYS)
}

function saoPauloDateString(date: Date): string {
  return date.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
}

/** Soma dias a um YYYY-MM-DD sem depender do fuso do processo. */
export function addDaysToDateString(dateString: string, deltaDays: number): string {
  const [y, m, d] = dateString.split('-').map(Number)
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return utc.toISOString().slice(0, 10)
}

function normalizeSinceDate(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10)
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return null
  return saoPauloDateString(parsed)
}

/**
 * Resolve a janela do sync.
 *
 * - Incremental (default): últimos N dias incluindo hoje (N = opção >
 *   env META_SYNC_WINDOW_DAYS > 7). A data antiga de `syncFromDate` NÃO
 *   alarga a janela: chamadores legados que passam sync_from_date/created_at
 *   deixam de ressincronizar desde o início a cada 30 min.
 * - Full (explícito): desde `syncFromDate` (ou 90 dias atrás sem data).
 */
export function resolveSyncWindow(
  options: MetaSyncOptions = {},
  now: Date = new Date(),
  envWindowDays?: string | null
): ResolvedSyncWindow {
  const until = saoPauloDateString(now)
  const mode: MetaSyncMode =
    options.mode === 'full' || options.full ? 'full' : 'incremental'

  if (mode === 'full') {
    const since =
      normalizeSinceDate(options.syncFromDate) ??
      addDaysToDateString(until, -(FULL_SYNC_FALLBACK_DAYS - 1))
    return {
      mode,
      // Data inicial no futuro não pode gerar janela invertida.
      since: since > until ? until : since,
      until,
      windowDays: null,
      attributionWindow: META_ATTRIBUTION_WINDOW_LABEL,
    }
  }

  const windowDays =
    parseSyncWindowDays(options.windowDays) ??
    parseSyncWindowDays(envWindowDays) ??
    DEFAULT_SYNC_WINDOW_DAYS
  return {
    mode,
    since: addDaysToDateString(until, -(windowDays - 1)),
    until,
    windowDays,
    attributionWindow: META_ATTRIBUTION_WINDOW_LABEL,
  }
}

export interface MetaGraphError {
  message?: string
  type?: string
  code?: number
  error_subcode?: number
  httpStatus?: number
}

/**
 * Token OAuth inválido/expirado/revogado é distinguível de erro genérico:
 * código 190 (OAuthException: token inválido/expirado, subcodes 463/467/458
 * etc.) e 102 (sessão inválida). Permissão insuficiente (200/10) e rate
 * limit (4/17/32/613) NÃO são token inválido — reconectar não resolve.
 */
export function isMetaTokenInvalidError(
  error: MetaGraphError | null | undefined
): boolean {
  if (!error) return false
  if (error.code === 190 || error.code === 102) return true
  // Sem código estruturado, só classifica pela mensagem inequívoca da Meta.
  if (error.code == null && error.message) {
    return /invalid oauth access token|session has expired|error validating access token/i.test(
      error.message
    )
  }
  return false
}

/** Remove qualquer ocorrência do token de uma mensagem antes de logar/expor. */
export function sanitizeMetaErrorMessage(
  message: string,
  accessToken?: string | null
): string {
  let out = message
  if (accessToken) out = out.split(accessToken).join('[redacted]')
  // Defesa extra: access_token=... em URLs ecoadas pela API.
  out = out.replace(/access_token=[^&\s"']+/gi, 'access_token=[redacted]')
  return out.slice(0, 500)
}
