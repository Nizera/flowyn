import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'

export const dynamic = 'force-dynamic'

// GET /api/wa/agent/config - Buscar config do agente
export async function GET(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { searchParams } = new URL(req.url)
    const sessionId = searchParams.get('session_id')

    if (!sessionId) {
      return NextResponse.json(
        { error: 'session_id is required' },
        { status: 400 }
      )
    }

    const { data, error } = await supabase
      .from('wa_agent_configs')
      .select('*')
      .eq('user_id', user.id)
      .eq('session_id', sessionId)
      .single()

    if (error && error.code !== 'PGRST116') throw error

    const { data: plans, error: plansError } = await supabase.from('plans')
      .select('id, name, price, product:products!inner(name, owner_id, is_public)')
      .eq('product.owner_id', user.id).eq('product.is_public', true)
      .neq('billing_type', 'recurring').gt('price', 0).order('name')
    if (plansError) throw plansError

    return NextResponse.json({ config: data || null, plans })
  } catch (error) {
    console.error('[WA Agent Config] GET error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch config' },
      { status: 500 }
    )
  }
}

// POST /api/wa/agent/config - Criar/atualizar config do agente
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await req.json()
    const {
      session_id,
      is_enabled,
      provider,
      api_key,
      model,
      api_url,
      system_prompt,
      max_tokens,
      temperature,
      fallback_message,
      human_handoff_message,
      checkout_plan_id,
      evolution_auto_reply,
    } = body

    if (!session_id) {
      return NextResponse.json(
        { error: 'session_id is required' },
        { status: 400 }
      )
    }

    // Verificar ownership da sessão
    const { data: session } = await supabase
      .from('wa_sessions')
      .select('user_id')
      .eq('id', session_id)
      .eq('user_id', user.id)
      .single()

    if (!session) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    }

    if (checkout_plan_id != null) {
      const { data: plan, error: planError } = await supabase.from('plans')
        .select('id, product:products!inner(owner_id, is_public)')
        .eq('id', checkout_plan_id).eq('product.owner_id', user.id)
        .eq('product.is_public', true).neq('billing_type', 'recurring').gt('price', 0).maybeSingle()
      if (planError) throw planError
      if (!plan) return NextResponse.json({ error: 'Selecione um plano público de pagamento único da sua conta.' }, { status: 400 })
    }

    if (evolution_auto_reply === true && (!is_enabled || !api_key || api_url || !['openai', 'nvidia', 'google'].includes(provider || 'openai'))) {
      return NextResponse.json({ error: 'Ative o agente e configure OpenAI, NVIDIA ou Google com chave e sem URL personalizada.' }, { status: 400 })
    }

    const { data, error } = await supabase
      .from('wa_agent_configs')
      .upsert({
        user_id: user.id,
        ...(checkout_plan_id !== undefined ? { checkout_plan_id } : {}),
        ...(evolution_auto_reply !== undefined ? { evolution_auto_reply: evolution_auto_reply === true } : {}),
        session_id,
        is_enabled: is_enabled ?? false,
        provider: provider || 'openai',
        api_key: api_key || null,
        model: model || 'gpt-4o',
        api_url: api_url || null,
        system_prompt: system_prompt || null,
        max_tokens: max_tokens || 1024,
        temperature: temperature || 0.7,
        fallback_message: fallback_message || null,
        human_handoff_message: human_handoff_message || null,
      }, { onConflict: 'user_id,session_id' })
      .select()
      .single()

    if (error) throw error

    return NextResponse.json({ config: data }, { status: 201 })
  } catch (error) {
    console.error('[WA Agent Config] POST error:', error)
    return NextResponse.json(
      { error: 'Failed to save config' },
      { status: 500 }
    )
  }
}
