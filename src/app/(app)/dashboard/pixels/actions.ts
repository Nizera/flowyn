'use server'

import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { encryptApiKey, decryptApiKey } from '@/lib/encryption'
import { GRAPH_API } from '@/lib/meta-graph-api'


// Valida token CAPI pelo uso real antes de salvar: POST de evento de
// teste em /{pixelId}/events com test_event_code (não entra nos dados
// reais). Token de integração direta só autoriza escrita de eventos e
// NÃO lê o dataset — validar com GET reprova token legítimo com 400.
// Só erro OAuth definitivo (190: inválido/expirado) bloqueia; qualquer
// outro erro/falha de rede não impede salvar.
async function validateMetaPixelToken(pixelId: string, token: string): Promise<string | null> {
  try {
    const res = await fetch(`${GRAPH_API}/${pixelId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        access_token: token,
        test_event_code: 'FLOWYN_TOKEN_VALIDATION',
        data: [{
          event_name: 'PageView',
          event_time: Math.floor(Date.now() / 1000),
          event_id: `flowyn-token-validation-${Date.now()}`,
          action_source: 'website',
          event_source_url: 'https://www.flowyn.com.br/dashboard/pixels',
          user_data: { client_user_agent: 'Flowyn token validation' },
        }],
      }),
      signal: AbortSignal.timeout(5000),
    })
    if (res.ok) return null
    const body = await res.json().catch(() => null)
    if (body?.error?.code === 190) {
      return 'Token CAPI inválido ou expirado. Gere um novo no Gerenciador de Eventos (Configurações > API de Conversões) e tente de novo.'
    }
    return null
  } catch {
    return null
  }
}

export async function createPixel(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Não autenticado' }

  const name = formData.get('name') as string
  const platform = formData.get('platform') as string
  const pixel_id = formData.get('pixel_id') as string
  // CAPI token opcional — só usado para platform=meta. Encriptado antes de salvar.
  const capi_access_token = (formData.get('capi_access_token') as string | null)?.trim() || ''

  if (!name || !platform || !pixel_id) return { error: 'Preencha todos os campos' }

  const pixelPatterns: Record<string, RegExp> = {
    meta: /^\d{10,20}$/,
    google: /^AW-\d+$/,
    tiktok: /^[A-Z0-9]{10,30}$/i,
  }
  const pattern = pixelPatterns[platform]
  if (pattern && !pattern.test(pixel_id)) {
    return { error: `Formato de Pixel ID inválido para ${platform}` }
  }

  if (platform === 'meta' && capi_access_token) {
    const validationError = await validateMetaPixelToken(pixel_id, capi_access_token)
    if (validationError) return { error: validationError }
  }

  // Dedup: mesmo pixel_id+plataforma do usuário retorna o existente.
  const { data: existing } = await supabase
    .from('pixels')
    .select('id, pixel_id, public_token')
    .eq('user_id', user.id)
    .eq('platform', platform)
  const duplicate = (existing ?? []).find((row) => {
    try { return decryptApiKey(row.pixel_id) === pixel_id } catch { return false }
  })
  if (duplicate) {
    return { success: true, id: duplicate.id, public_token: duplicate.public_token, duplicated: true }
  }

  // CAPI token só faz sentido para Meta. Defensive: clear se plataforma != meta.
  const encryptedCapiToken = (platform === 'meta' && capi_access_token)
    ? encryptApiKey(capi_access_token)
    : null

  const { data: inserted, error } = await supabase.from('pixels').insert({
    user_id: user.id,
    name,
    platform,
    pixel_id: encryptApiKey(pixel_id),
    capi_access_token: encryptedCapiToken,
    is_active: true,
  }).select('id, public_token').single()

  if (error) return { error: error.message }
  revalidatePath('/dashboard/pixels')
  return { success: true, id: inserted?.id, public_token: inserted?.public_token }
}

export async function togglePixel(pixelId: string, isActive: boolean) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return

  await supabase
    .from('pixels')
    .update({ is_active: isActive })
    .eq('id', pixelId)
    .eq('user_id', user.id)

  revalidatePath('/dashboard/pixels')
}

// Atualiza apenas o token CAPI de um pixel existente ( META Conversions API ).
// Aceita string vazia para limpar. Retorna { success: true } ou { error: string }.
export async function updatePixelCapiToken(pixelId: string, capiToken: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Não autenticado' }

  const token = (capiToken || '').trim()
  if (token) {
    const { data: pixelRow } = await supabase
      .from('pixels')
      .select('pixel_id, platform')
      .eq('id', pixelId)
      .eq('user_id', user.id)
      .maybeSingle()
    if (pixelRow?.platform === 'meta') {
      let plainPixelId = ''
      try { plainPixelId = decryptApiKey(pixelRow.pixel_id) } catch {}
      if (plainPixelId) {
        const validationError = await validateMetaPixelToken(plainPixelId, token)
        if (validationError) return { error: validationError }
      }
    }
  }
  const encrypted = token ? encryptApiKey(token) : null

  const { error } = await supabase
    .from('pixels')
    .update({ capi_access_token: encrypted })
    .eq('id', pixelId)
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/dashboard/pixels')
  return { success: true, has_token: Boolean(token) }
}

export async function deletePixel(pixelId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return

  await supabase
    .from('pixels')
    .delete()
    .eq('id', pixelId)
    .eq('user_id', user.id)

  revalidatePath('/dashboard/pixels')
}

export async function addPlanPixel(planId: string, pixelId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Não autenticado' }

  const { data: plan } = await supabase
    .from('plans')
    .select('id, product:products!inner(owner_id)')
    .eq('id', planId)
    .single()
  if (!plan) return { error: 'Plano não encontrado' }
  const productOwner = Array.isArray(plan.product) ? plan.product[0]?.owner_id : (plan.product as Record<string, string>)?.owner_id
  if (productOwner !== user.id) {
    return { error: 'Acesso negado' }
  }

  const { data: pixel } = await supabase
    .from('pixels')
    .select('id')
    .eq('id', pixelId)
    .eq('user_id', user.id)
    .single()
  if (!pixel) return { error: 'Pixel não encontrado' }

  const { error } = await supabase.from('plan_pixels').insert({ plan_id: planId, pixel_id: pixelId })
  if (error) return { error: error.message }
  revalidatePath('/dashboard/products')
  return { success: true }
}

export async function removePlanPixel(planPixelId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Não autenticado' }

  const { data: planPixel } = await supabase
    .from('plan_pixels')
    .select('id, plan:plans!inner(product:products!inner(owner_id))')
    .eq('id', planPixelId)
    .single()
  if (!planPixel) return { error: 'Registro não encontrado' }
  const planData = Array.isArray(planPixel.plan) ? planPixel.plan[0] : planPixel.plan
  const rawProduct = planData ? (planData as Record<string, unknown>).product : null
  const productData = Array.isArray(rawProduct) ? rawProduct[0] : rawProduct
  const owner = productData ? (productData as Record<string, string>)?.owner_id : null
  if (owner !== user.id) {
    return { error: 'Acesso negado' }
  }

  const { error } = await supabase.from('plan_pixels').delete().eq('id', planPixelId)
  if (error) return { error: error.message }
  revalidatePath('/dashboard/products')
  return { success: true }
}
