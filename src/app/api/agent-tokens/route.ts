import { NextRequest, NextResponse } from 'next/server'
import {
  AGENT_TOKEN_SCOPES,
  agentTokenDisplayPrefix,
  generateAgentToken,
  hashAgentToken,
} from '@/lib/agent-tokens'
import { verifyOrigin } from '@/lib/csrf'
import { createAdminClient } from '@/utils/supabase/admin'
import { createClient } from '@/utils/supabase/server'

// Gerenciamento dos tokens de agente do produtor (Muse Connect), usado pela
// tela /dashboard/muse. Autenticacao por sessao; todas as queries escopadas
// por user_id. O token em texto puro so aparece na resposta do POST.

const MAX_ACTIVE_TOKENS = 5

async function requireUser() {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  return error || !user ? null : user
}

export async function GET() {
  const user = await requireUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('agent_tokens')
    .select('id, name, token_prefix, scopes, last_used_at, revoked_at, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50)
  if (error) return NextResponse.json({ error: 'Erro ao listar chaves' }, { status: 500 })
  return NextResponse.json({ tokens: data ?? [] })
}

export async function POST(req: NextRequest) {
  const originError = verifyOrigin(req)
  if (originError) return originError
  const user = await requireUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  let name = 'Muse'
  try {
    const body = await req.json()
    if (typeof body?.name === 'string' && body.name.trim()) {
      name = body.name.trim().slice(0, 60)
    }
  } catch {
    // corpo opcional
  }

  const admin = createAdminClient()
  const { count, error: countError } = await admin
    .from('agent_tokens')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .is('revoked_at', null)
  if (countError) return NextResponse.json({ error: 'Erro ao criar chave' }, { status: 500 })
  if ((count ?? 0) >= MAX_ACTIVE_TOKENS) {
    return NextResponse.json(
      { error: `Limite de ${MAX_ACTIVE_TOKENS} chaves ativas. Revogue uma antes de criar outra.` },
      { status: 409 },
    )
  }

  const token = generateAgentToken()
  const { data, error } = await admin
    .from('agent_tokens')
    .insert({
      user_id: user.id,
      name,
      token_hash: hashAgentToken(token),
      token_prefix: agentTokenDisplayPrefix(token),
      scopes: [...AGENT_TOKEN_SCOPES],
    })
    .select('id, name, token_prefix, scopes, created_at')
    .single()
  if (error || !data) return NextResponse.json({ error: 'Erro ao criar chave' }, { status: 500 })

  // Unica vez que o token em texto puro sai do servidor.
  return NextResponse.json({ token, ...data }, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const originError = verifyOrigin(req)
  if (originError) return originError
  const user = await requireUser()
  if (!user) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })

  const id = req.nextUrl.searchParams.get('id') || ''
  if (!id) return NextResponse.json({ error: 'Informe a chave' }, { status: 400 })

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('agent_tokens')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', user.id)
    .is('revoked_at', null)
    .select('id')
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'Erro ao revogar chave' }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Chave não encontrada' }, { status: 404 })
  return NextResponse.json({ revoked: true, id: data.id })
}
