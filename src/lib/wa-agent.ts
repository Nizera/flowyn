import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isNativeWaAgentEnabled } from '@/lib/feature-flags'

const PROVIDER_ENDPOINTS: Record<string, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
  google: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
}

interface Skill {
  id: string
  name: string
  slug: string
  description: string | null
  content: string | null
  trigger_type: string
  trigger_config: Record<string, unknown>
  action_type: string
  action_config: Record<string, unknown>
  priority: number
}

export async function processWaAgentMessage(
  supabase: SupabaseClient,
  ownerId: string,
  { session_id, chat_jid, message, contact_name, product_id, incoming_message_id }: {
    session_id: string
    chat_jid: string
    message: string
    contact_name?: string
    product_id?: string
    incoming_message_id?: string
  },
  automatic = false,
  evolution = false,
) {
  // Agente nativo aposentado por enquanto (Muse Connect no lugar).
  // Religar: WA_NATIVE_AGENT_ENABLED=true. Ver src/lib/feature-flags.ts.
  if (!isNativeWaAgentEnabled()) return null

  // Buscar config do agente
  const { data: config, error: configError } = await supabase
    .from('wa_agent_configs')
    .select('*')
    .eq('session_id', session_id)
    .eq('user_id', ownerId)
    .eq('is_enabled', true)
    .maybeSingle()

  if (configError) throw configError
  if (!config || (automatic && (!config.api_key || config.api_url || !['openai', 'nvidia', 'google'].includes(config.provider)))) {
    return null
  }

  if (evolution && config.evolution_auto_reply !== true) return null

  const wantsPix = /^\s*(?:quero (?:pagar (?:no|por|via) )?pix|pagar (?:no|por|via) pix|gerar pix|pix)[.!?]?\s*$/i.test(message)
  let offerContext: string | null = null
  let checkoutPlanId: string | undefined
  if (config.checkout_plan_id) {
    const { data: plan, error } = await supabase.from('plans')
      .select('id, price, billing_type, name, product:products!inner(name, description, owner_id, is_public)')
      .eq('id', config.checkout_plan_id)
      .eq('product.owner_id', ownerId)
      .eq('product.is_public', true)
      .maybeSingle()
    if (error) throw error

    const price = Number(plan?.price)
    if (plan && plan.billing_type !== 'recurring' && Number.isFinite(price) && price > 0) {
      const product = Array.isArray(plan.product) ? plan.product[0] : plan.product
      const amount = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(price)
      const checkout = `https://www.flowyn.com.br/checkout/${plan.id}`
      checkoutPlanId = plan.id
      if (wantsPix) {
        return {
          action: 'reply',
          checkout_plan_id: checkoutPlanId,
          message: `A oferta está por ${amount}. Para pagar por Pix, abra ${checkout} e preencha seus dados. O código copia e cola aparece no checkout. O acesso é liberado após a confirmação do pagamento.`,
        }
      }
      offerContext = `Oferta vinculada: ${product?.name || plan.name}. Plano: ${plan.name}. Preço: ${amount}. Checkout: ${checkout}. ${product?.description || ''}`
    } else if (wantsPix) {
      return { action: 'reply', message: 'Vou precisar que um atendente confira a oferta antes de seguir com o Pix.' }
    }
  }

  // Buscar skills ativas
  const { data: skills } = await supabase
    .from('wa_skills')
    .select('*')
    .or(`user_id.eq.${config.user_id},is_system.eq.true`)
    .eq('is_enabled', true)
    .order('priority', { ascending: false })

  // Buscar contexto da conversa
  const { data: conversationContext } = await supabase
    .from('wa_conversation_context')
    .select('*')
    .eq('session_id', session_id)
    .eq('chat_jid', chat_jid)
    .single()

  // Detectar skill baseada na mensagem
  const matchedSkill = matchSkill(message, skills || [])

  // Coletar markdown de todas as skills relevantes (matched +始终激活的 skills)
  const skillContents: string[] = offerContext ? [offerContext] : []
  if (matchedSkill?.content) {
    skillContents.push(`## Skill Ativa: ${matchedSkill.name}\n\n${matchedSkill.content}`)
  }

  // Adicionar skills始终激活 (greeting, etc) que devem sempre estar no contexto
  const alwaysOnSkills = (skills || []).filter(s =>
    s.content && s.slug !== matchedSkill?.slug &&
    (s.trigger_config as { always_on?: boolean })?.always_on === true
  )
  for (const skill of alwaysOnSkills) {
    skillContents.push(`## Skill: ${skill.name}\n\n${skill.content}`)
  }

  // Buscar skills de produto se tiver product_id
  if (product_id) {
    const { data: product } = await supabase
      .from('products')
      .select('name, description, price')
      .eq('id', product_id)
      .eq('owner_id', ownerId)
      .maybeSingle()

    if (product) {
      skillContents.push(`## Produto Atual\n\nNome: ${product.name}\nDescrição: ${product.description || 'N/A'}\nPreço: R$ ${product.price}`)
    }
  }

  let history = conversationContext?.context?.history || []
  if (automatic && incoming_message_id) {
    const { data: priorMessages, error: historyError } = await supabase.from('wa_messages')
      .select('body, is_from_me')
      .eq('session_id', session_id).eq('chat_jid', chat_jid)
      .eq('kind', 'text').neq('id', incoming_message_id)
      .order('timestamp', { ascending: false }).order('id', { ascending: false }).limit(10)
    if (historyError) throw historyError
    history = (priorMessages || []).reverse().map(item => ({
      role: item.is_from_me ? 'assistant' : 'user',
      content: item.body,
    }))
  }

  // Chamar LLM com contexto das skills
  const llmResponse = await callLLM(config, {
    message,
    contact_name,
    conversation_history: history,
    skill_context: skillContents.length > 0 ? skillContents.join('\n\n---\n\n') : null,
    matched_skill: matchedSkill?.slug || null,
  })

  // Atualizar contexto
  await supabase
    .from('wa_conversation_context')
    .upsert({
      session_id,
      chat_jid,
      last_skill_used: matchedSkill?.slug || null,
      last_intent: llmResponse.intent || null,
      messages_count: (conversationContext?.messages_count || 0) + 1,
    }, { onConflict: 'session_id,chat_jid' })

  const { diagnostic, ...reply } = llmResponse
  return {
    ...reply,
    checkout_plan_id: checkoutPlanId,
    skill_used: matchedSkill?.slug || null,
    ...(!automatic && diagnostic ? { diagnostic } : {}),
  }
}

function matchSkill(message: string, skills: Skill[]): Skill | null {
  const lowerMessage = message.toLowerCase()

  for (const skill of skills) {
    const config = skill.trigger_config

    if (skill.trigger_type === 'keyword') {
      const keywords = (config as { keywords?: string[] }).keywords || []
      if (keywords.some(k => lowerMessage.includes(k.toLowerCase()))) {
        return skill
      }
    }

    if (skill.trigger_type === 'intent') {
      const intents = (config as { intents?: string[] }).intents || []
      // Simple intent matching - in production, use NLP
      const intentMap: Record<string, string[]> = {
        greeting: ['oi', 'olá', 'ola', 'bom dia', 'boa tarde', 'boa noite', 'hello', 'hi'],
        buy: ['comprar', 'quero', 'adquirir', 'pix', 'pagar', 'pay', 'buy'],
        payment_status: ['paguei', 'confirmado', 'status', 'pagamento', 'paid'],
        human: ['atendente', 'humano', 'suporte', 'pessoa', 'attendant'],
      }

      for (const intent of intents) {
        const keywords = intentMap[intent] || []
        if (keywords.some(k => lowerMessage.includes(k))) {
          return skill
        }
      }
    }
  }

  return null
}

async function callLLM(
  config: {
    provider: string
    api_key: string | null
    model: string
    api_url: string | null
    system_prompt: string | null
    max_tokens: number
    temperature: number
    fallback_message: string
  },
  context: {
    message: string
    contact_name?: string
    conversation_history: Array<{ role: string; content: string }>
    skill_context?: string | null
    matched_skill?: string | null
  }
): Promise<{ action: string; message: string; intent?: string; diagnostic?: {
  provider: string; model: string; code: string; http_status?: number
} }> {
  function fallback(code: string, httpStatus?: number) {
    return {
      action: 'reply',
      message: config.fallback_message,
      diagnostic: { provider: config.provider, model: config.model, code, http_status: httpStatus },
    }
  }

  const apiKey = config.api_key?.trim()
  if (!apiKey) return fallback('missing_api_key')

  const basePrompt = config.system_prompt || 'Você é um assistente de vendas via WhatsApp. Responda de forma friendly e objetiva em português brasileiro.'

  // Montar system prompt com contexto das skills
  let systemPrompt = basePrompt

  if (context.skill_context) {
    systemPrompt = `${basePrompt}

---SKILLS DISPONÍVEIS---

Leia e siga as instruções abaixo cuidadosamente. Elas definem como você deve se comportar nesta conversa:

${context.skill_context}

---FIM DAS SKILLS---

Responda ao cliente seguindo fielmente as instruções acima. Seja natural e humanizado.`
  }

  const contactInfo = context.contact_name ? `\n\nNome do contato: ${context.contact_name}` : ''

  const messages = [
    { role: 'system', content: systemPrompt },
    ...context.conversation_history.slice(-10),
    { role: 'user', content: context.message + contactInfo },
  ]

  try {
    const endpoint = config.api_url || PROVIDER_ENDPOINTS[config.provider] || PROVIDER_ENDPOINTS.openai

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        max_tokens: config.max_tokens,
        temperature: config.temperature,
      }),
      signal: AbortSignal.timeout(30000),
    })

    if (!response.ok) {
      console.error('[WA Agent] LLM error:', response.status)
      return fallback('provider_http_error', response.status)
    }

    const data = await response.json()
    const choice = data.choices?.[0]
    const reply = choice?.message?.content || data.content?.[0]?.text
    if (typeof reply !== 'string' || !reply.trim()) {
      return fallback(choice?.finish_reason === 'length' ? 'token_limit' : 'empty_provider_response')
    }

    // Detectar intenção da resposta
    const intent = detectIntent(reply)

    return {
      action: 'reply',
      message: reply,
      intent: intent ?? undefined,
    }
  } catch (error) {
    console.error('[WA Agent] LLM call error:', error)
    return fallback(error instanceof Error && error.name === 'TimeoutError'
      ? 'provider_timeout' : 'provider_request_failed')
  }
}

function detectIntent(text: string): string | null {
  const lowerText = text.toLowerCase()

  if (lowerText.includes('pix') || lowerText.includes('pagamento')) return 'payment'
  if (lowerText.includes('comprar') || lowerText.includes('adquirir')) return 'purchase'
  if (lowerText.includes('atendente') || lowerText.includes('humano')) return 'transfer'
  if (lowerText.includes('obrigado') || lowerText.includes('agradeco')) return 'thanks'

  return null
}
