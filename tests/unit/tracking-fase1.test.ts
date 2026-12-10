import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capiRetryDelayMs, CAPI_OUTBOX_MAX_ATTEMPTS } from '../../src/lib/capi-outbox-policy.ts'
import { matchTrackingToEntities } from '../../src/lib/attribution-match.ts'

const entities = {
  campaigns: [{ campaign_id: '111', ad_account_id: 'act_1', name: 'Ceia Natal' }],
  adSets: [{ ad_set_id: '222', campaign_id: '111', ad_account_id: 'act_1' }],
  ads: [{ ad_id: '333', ad_set_id: '222', campaign_id: '111', ad_account_id: 'act_1' }],
}

test('backoff do outbox cresce e tem teto', () => {
  assert.equal(capiRetryDelayMs(0), 60_000)
  assert.ok(capiRetryDelayMs(2) > capiRetryDelayMs(1))
  assert.equal(capiRetryDelayMs(99), 21_600_000)
  assert.equal(CAPI_OUTBOX_MAX_ATTEMPTS, 8)
})

test('atribuição por ad_id desce até anúncio/conjunto/campanha', () => {
  const m = matchTrackingToEntities({ ad_id: '333', campaign_id: '999' }, entities)
  assert.equal(m?.campaignId, '111')
  assert.equal(m?.adSetId, '222')
  assert.equal(m?.adId, '333')
  assert.equal(m?.matchField, 'ad_id')
})

test('atribuição por campaign_id e legado por nome', () => {
  assert.equal(matchTrackingToEntities({ campaign_id: '111' }, entities)?.matchField, 'campaign_id')
  assert.equal(matchTrackingToEntities({ utm_campaign: ' ceia natal ' }, entities)?.matchField, 'campaign_name')
})

test('fbclid não casa sozinho nem bloqueia fallback src', () => {
  assert.equal(matchTrackingToEntities({ fbclid: 'abc' }, entities), null)
  assert.equal(matchTrackingToEntities({ fbclid: 'abc', src: 'Ceia Natal' }, entities)?.matchField, 'src')
})

test('sem match retorna null (não atribuído explícito)', () => {
  assert.equal(matchTrackingToEntities({ utm_source: 'google' }, entities), null)
  assert.equal(matchTrackingToEntities(null, entities), null)
})
