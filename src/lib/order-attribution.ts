import { createAdminClient } from '@/utils/supabase/admin'

import { matchTrackingToEntities, type AttributionEntities } from '@/lib/attribution-match'
export { matchTrackingToEntities, type AttributionEntities, type AttributionMatch } from '@/lib/attribution-match'

async function loadEntities(supabase: ReturnType<typeof createAdminClient>, userId: string): Promise<AttributionEntities> {
  const [campaigns, adSets, ads] = await Promise.all([
    supabase.from('campaigns').select('campaign_id, ad_account_id, name').eq('user_id', userId),
    supabase.from('ad_sets').select('ad_set_id, campaign_id, ad_account_id').eq('user_id', userId),
    supabase.from('ads').select('ad_id, ad_set_id, campaign_id, ad_account_id').eq('user_id', userId),
  ])
  return {
    campaigns: campaigns.data ?? [],
    adSets: adSets.data ?? [],
    ads: ads.data ?? [],
  }
}

type OrderRow = {
  id: string
  status: string
  net_value: string | number | null
  amount: string | number | null
  tracking_params: Record<string, string> | null
}

async function upsertAttribution(
  supabase: ReturnType<typeof createAdminClient>,
  userId: string,
  order: OrderRow,
  entities: AttributionEntities,
): Promise<'created' | 'unattributed' | 'skipped'> {
  if (order.status !== 'paid') return 'skipped'
  const match = matchTrackingToEntities(order.tracking_params, entities)
  if (!match) return 'unattributed'
  const tp = order.tracking_params ?? {}
  const click = tp.fbclid ? ['fbclid', tp.fbclid] : tp.gclid ? ['gclid', tp.gclid] : tp.ttclid ? ['ttclid', tp.ttclid] : [null, null]
  const { error } = await supabase.from('order_attributions').upsert({
    order_id: order.id,
    user_id: userId,
    ad_account_id: match.adAccountId,
    campaign_id: match.campaignId,
    ad_set_id: match.adSetId,
    ad_id: match.adId,
    attribution_type: 'utm',
    match_field: match.matchField,
    match_value: match.matchValue,
    utm_source: tp.utm_source || null,
    utm_medium: tp.utm_medium || null,
    utm_content: tp.utm_content || null,
    utm_term: tp.utm_term || null,
    click_id_type: click[0],
    click_id_value: click[1],
    attributed_revenue: parseFloat(String(order.net_value ?? order.amount ?? 0)) || 0,
    attributed_quantity: 1,
  }, { onConflict: 'order_id,campaign_id,attribution_type' })
  if (error) throw new Error(error.message)
  return 'created'
}

/** Atribui um pedido pago (webhook/fulfillment). Não lança para o chamador decidir. */
export async function attributeOrder(orderId: string): Promise<'created' | 'unattributed' | 'skipped'> {
  const supabase = createAdminClient()
  const { data: order } = await supabase
    .from('orders')
    .select('id, status, net_value, amount, tracking_params, product:products!inner(owner_id)')
    .eq('id', orderId)
    .maybeSingle()
  if (!order) return 'skipped'
  const product = Array.isArray(order.product) ? order.product[0] : order.product
  const userId = (product as { owner_id?: string } | null)?.owner_id
  if (!userId) return 'skipped'
  const entities = await loadEntities(supabase, userId)
  return upsertAttribution(supabase, userId, order as OrderRow, entities)
}

/** Corrige atribuição em reembolso/chargeback: remove a linha do pedido. */
export async function removeOrderAttribution(orderId: string): Promise<void> {
  const supabase = createAdminClient()
  await supabase.from('order_attributions').delete().eq('order_id', orderId)
}

export async function materializeOrderAttributions(
  userId: string,
  startDate?: string,
  endDate?: string
): Promise<{ created: number; skipped: number; unattributed: number; errors: string[] }> {
  const supabase = createAdminClient()
  const errors: string[] = []
  let created = 0, skipped = 0, unattributed = 0
  const entities = await loadEntities(supabase, userId)
  if (!entities.campaigns.length) return { created: 0, skipped: 0, unattributed: 0, errors: ['No campaigns found'] }

  const pageSize = 500
  for (let page = 0; ; page++) {
    let query = supabase
      .from('orders')
      .select('id, status, net_value, amount, tracking_params, created_at, product:products!inner(owner_id)')
      .eq('product.owner_id', userId)
      .eq('status', 'paid')
      .not('tracking_params', 'is', null)
      .order('created_at', { ascending: true })
      .range(page * pageSize, page * pageSize + pageSize - 1)
    if (startDate) query = query.gte('created_at', startDate)
    if (endDate) query = query.lte('created_at', endDate + 'T23:59:59')
    const { data: orders, error } = await query
    if (error) return { created, skipped, unattributed, errors: [...errors, error.message] }
    if (!orders?.length) break
    for (const order of orders) {
      try {
        const result = await upsertAttribution(supabase, userId, order as OrderRow, entities)
        if (result === 'created') created++
        else if (result === 'unattributed') unattributed++
        else skipped++
      } catch (e) {
        errors.push(`Order ${order.id}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    if (orders.length < pageSize) break
  }
  return { created, skipped, unattributed, errors }
}
