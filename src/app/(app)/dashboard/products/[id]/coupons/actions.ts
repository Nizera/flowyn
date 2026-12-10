'use server'

import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { isValidCouponCode, normalizeCouponCode } from '@/lib/coupons'

export type CouponInput = {
  code: string
  discount_type: 'percent' | 'fixed'
  discount_value: number
  plan_ids?: string[]
  expires_at?: string | null
  max_uses?: number | null
  is_active: boolean
}

async function requireOwnedProduct(productId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Não autenticado')
  const { data: product } = await supabase
    .from('products')
    .select('owner_id')
    .eq('id', productId)
    .single()
  if (!product || product.owner_id !== user.id) throw new Error('Produto não encontrado')
  return { supabase, user }
}

function validateInput(data: CouponInput) {
  const code = normalizeCouponCode(data.code)
  if (!isValidCouponCode(code) || code.length < 6) throw new Error('Código inválido: use pelo menos 6 caracteres (letras, números, hífen ou underline).')
  if (data.discount_type !== 'percent' && data.discount_type !== 'fixed') throw new Error('Tipo de desconto inválido.')
  const value = Number(data.discount_value)
  if (!Number.isFinite(value) || value <= 0) throw new Error('Valor do desconto deve ser maior que zero.')
  if (data.discount_type === 'percent' && value > 100) throw new Error('Percentual máximo é 100%.')
  if (data.max_uses != null && (!Number.isInteger(data.max_uses) || data.max_uses <= 0)) {
    throw new Error('Limite de usos deve ser um número inteiro maior que zero.')
  }
  if (data.expires_at && Number.isNaN(new Date(data.expires_at).getTime())) {
    throw new Error('Data de validade inválida.')
  }
  return { code, value }
}

export async function createCoupon(productId: string, data: CouponInput) {
  const { supabase, user } = await requireOwnedProduct(productId)
  const { code, value } = validateInput(data)
  if (data.plan_ids?.length) {
    const { data: plans } = await supabase.from('plans').select('id').eq('product_id', productId).in('id', data.plan_ids)
    if (!plans || plans.length !== new Set(data.plan_ids).size) throw new Error('Plano inválido para este produto.')
  }
  const { error } = await supabase.from('product_coupons').insert({
    product_id: productId,
    owner_id: user.id,
    code,
    discount_type: data.discount_type,
    discount_value: value,
    plan_ids: data.plan_ids?.length ? data.plan_ids : null,
    expires_at: data.expires_at || null,
    max_uses: data.max_uses ?? null,
    is_active: data.is_active,
  })
  if (error) {
    if (error.code === '23505') throw new Error('Já existe um cupom com esse código neste produto.')
    throw new Error('Erro ao salvar o cupom. Tente novamente.')
  }
  revalidatePath(`/dashboard/products/${productId}/coupons`)
}

export async function updateCoupon(id: string, productId: string, data: CouponInput) {
  const { supabase, user } = await requireOwnedProduct(productId)
  const { code, value } = validateInput(data)
  if (data.plan_ids?.length) {
    const { data: plans } = await supabase.from('plans').select('id').eq('product_id', productId).in('id', data.plan_ids)
    if (!plans || plans.length !== new Set(data.plan_ids).size) throw new Error('Plano inválido para este produto.')
  }
  const { error } = await supabase
    .from('product_coupons')
    .update({
      code,
      discount_type: data.discount_type,
      discount_value: value,
      plan_ids: data.plan_ids?.length ? data.plan_ids : null,
      expires_at: data.expires_at || null,
      max_uses: data.max_uses ?? null,
      is_active: data.is_active,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('product_id', productId)
    .eq('owner_id', user.id)
  if (error) {
    if (error.code === '23505') throw new Error('Já existe um cupom com esse código neste produto.')
    throw new Error('Erro ao salvar o cupom. Tente novamente.')
  }
  revalidatePath(`/dashboard/products/${productId}/coupons`)
}

export async function deleteCoupon(id: string, productId: string) {
  const { supabase, user } = await requireOwnedProduct(productId)
  const { error } = await supabase
    .from('product_coupons')
    .delete()
    .eq('id', id)
    .eq('product_id', productId)
    .eq('owner_id', user.id)
  if (error) throw new Error('Erro ao salvar o cupom. Tente novamente.')
  revalidatePath(`/dashboard/products/${productId}/coupons`)
}
