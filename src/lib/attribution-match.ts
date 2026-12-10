export type AttributionEntities = {
  campaigns: { campaign_id: string; ad_account_id: string; name: string | null }[]
  adSets: { ad_set_id: string; campaign_id: string; ad_account_id: string }[]
  ads: { ad_id: string; ad_set_id: string; campaign_id: string; ad_account_id: string }[]
}

export type AttributionMatch = {
  campaignId: string
  adSetId: string | null
  adId: string | null
  adAccountId: string
  matchField: string
  matchValue: string
} | null

/**
 * Matching unificado pedido → campanha/conjunto/anúncio.
 * Prioridade: IDs explícitos (ad_id > adset_id > campaign_id) >
 * utm_campaign como ID > nome (legado) > src como nome.
 * fbclid/gclid/ttclid nunca casam sozinhos nem bloqueiam fallback.
 */
export function matchTrackingToEntities(
  trackingParams: Record<string, string> | null,
  entities: AttributionEntities,
): AttributionMatch {
  if (!trackingParams) return null
  const campaignById = new Map(entities.campaigns.map(c => [c.campaign_id, c]))
  const adSetById = new Map(entities.adSets.map(a => [a.ad_set_id, a]))
  const adById = new Map(entities.ads.map(a => [a.ad_id, a]))
  const campaignByName = new Map(
    entities.campaigns.filter(c => c.name).map(c => [c.name!.trim().toLowerCase(), c]),
  )

  const adId = trackingParams.ad_id?.trim()
  if (adId && adById.has(adId)) {
    const ad = adById.get(adId)!
    return { campaignId: ad.campaign_id, adSetId: ad.ad_set_id, adId: ad.ad_id, adAccountId: ad.ad_account_id, matchField: 'ad_id', matchValue: adId }
  }
  const adSetId = (trackingParams.adset_id || trackingParams.ad_set_id)?.trim()
  if (adSetId && adSetById.has(adSetId)) {
    const adSet = adSetById.get(adSetId)!
    return { campaignId: adSet.campaign_id, adSetId: adSet.ad_set_id, adId: adId || null, adAccountId: adSet.ad_account_id, matchField: 'adset_id', matchValue: adSetId }
  }
  const campaignId = trackingParams.campaign_id?.trim()
  if (campaignId && campaignById.has(campaignId)) {
    const c = campaignById.get(campaignId)!
    return { campaignId: c.campaign_id, adSetId: adSetId || null, adId: adId || null, adAccountId: c.ad_account_id, matchField: 'campaign_id', matchValue: campaignId }
  }
  const utmCampaign = trackingParams.utm_campaign?.trim()
  if (utmCampaign && campaignById.has(utmCampaign)) {
    const c = campaignById.get(utmCampaign)!
    return { campaignId: c.campaign_id, adSetId: adSetId || null, adId: adId || null, adAccountId: c.ad_account_id, matchField: 'campaign_id', matchValue: utmCampaign }
  }
  if (utmCampaign && campaignByName.has(utmCampaign.toLowerCase())) {
    const c = campaignByName.get(utmCampaign.toLowerCase())!
    return { campaignId: c.campaign_id, adSetId: adSetId || null, adId: adId || null, adAccountId: c.ad_account_id, matchField: 'campaign_name', matchValue: utmCampaign }
  }
  const src = trackingParams.src?.trim()
  if (src && campaignByName.has(src.toLowerCase())) {
    const c = campaignByName.get(src.toLowerCase())!
    return { campaignId: c.campaign_id, adSetId: null, adId: null, adAccountId: c.ad_account_id, matchField: 'src', matchValue: src }
  }
  return null
}

