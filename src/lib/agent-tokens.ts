import { createHash, randomBytes } from 'crypto'

// Tokens de agente por produtor (Muse Connect): o produtor gera uma chave
// na Flowyn e entrega ao proprio agente externo (ex.: o Muse dele). O token
// em texto puro so existe na resposta de criacao; no banco fica o hash.

export const AGENT_TOKEN_PREFIX = 'flw_agent_'
export const AGENT_TOKEN_SCOPES = ['products:read', 'pix:create', 'pix:read'] as const
export type AgentTokenScope = (typeof AGENT_TOKEN_SCOPES)[number]

const TOKEN_BODY_PATTERN = /^[A-Za-z0-9_-]{32,}$/

export function generateAgentToken(): string {
  return AGENT_TOKEN_PREFIX + randomBytes(32).toString('base64url')
}

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function isAgentTokenFormat(token: string): boolean {
  if (!token.startsWith(AGENT_TOKEN_PREFIX)) return false
  return TOKEN_BODY_PATTERN.test(token.slice(AGENT_TOKEN_PREFIX.length))
}

// Prefixo exibivel na UI para o produtor identificar a chave sem revela-la.
export function agentTokenDisplayPrefix(token: string): string {
  return token.slice(0, AGENT_TOKEN_PREFIX.length + 6)
}

export function extractBearerToken(authorizationHeader: string | null): string | null {
  if (!authorizationHeader) return null
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i)
  const token = match?.[1]?.trim()
  return token && isAgentTokenFormat(token) ? token : null
}

export type AgentAuth = {
  userId: string
  tokenId: string
  scopes: string[]
}

type AgentTokenRow = {
  id: string
  user_id: string
  scopes: string[] | null
  revoked_at: string | null
}

// Autentica um token de agente contra a tabela agent_tokens. Recebe o client
// admin (service role) para nao acoplar este modulo ao utils de supabase e
// manter as funcoes puras acima testaveis isoladamente.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function authenticateAgentToken(admin: any, token: string): Promise<AgentAuth | null> {
  if (!isAgentTokenFormat(token)) return null
  const { data, error } = await admin
    .from('agent_tokens')
    .select('id, user_id, scopes, revoked_at')
    .eq('token_hash', hashAgentToken(token))
    .maybeSingle()
  const row = data as AgentTokenRow | null
  if (error || !row || row.revoked_at) return null

  // last_used_at e telemetria: falha aqui nao pode derrubar a requisicao.
  try {
    await admin
      .from('agent_tokens')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', row.id)
  } catch {
    // ignora
  }

  return { userId: row.user_id, tokenId: row.id, scopes: row.scopes ?? [] }
}

export function hasScope(auth: AgentAuth, scope: AgentTokenScope): boolean {
  return auth.scopes.includes(scope)
}
