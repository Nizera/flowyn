import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sanitizeTrackingParams, TRACKING_PARAM_KEYS } from '../../src/lib/tracking-params.ts'
import {
  normalizePhoneWithDdi,
  countryFromPhone,
  resolveTestEventCode,
  sha256Hex,
} from '../../src/lib/meta-matching.ts'

test('tracking com todas as chaves legítimas não é rejeitado nem truncado', () => {
  const input = Object.fromEntries(TRACKING_PARAM_KEYS.map((k) => [k, `v-${k}`]))
  const out = sanitizeTrackingParams(input)
  assert.equal(Object.keys(out ?? {}).length, TRACKING_PARAM_KEYS.length)
  assert.equal(out?.campaign_id, 'v-campaign_id')
  assert.equal(out?.adset_id, 'v-adset_id')
  assert.equal(out?.ad_id, 'v-ad_id')
})

test('ctwa_clid e chaves arbitrárias do navegador são descartadas', () => {
  const out = sanitizeTrackingParams({
    utm_source: 'facebook',
    ctwa_clid: 'forjado',
    wa_agent: 'ceia-whatsapp',
    qualquer: 'x',
  })
  assert.deepEqual(out, { utm_source: 'facebook' })
})

test('valores longos são truncados, tipos inválidos ignorados, vazio vira undefined', () => {
  const out = sanitizeTrackingParams({
    utm_campaign: 'a'.repeat(400),
    fbclid: 123,
    gclid: { nested: true },
    src: '   ',
  })
  assert.equal(out?.utm_campaign.length, 256)
  assert.equal(out?.fbclid, '123')
  assert.equal(out?.gclid, undefined)
  assert.equal(sanitizeTrackingParams(null), undefined)
  assert.equal(sanitizeTrackingParams('utm_source=x'), undefined)
  assert.equal(sanitizeTrackingParams({}), undefined)
})

test('telefone brasileiro ganha DDI 55; com DDI é mantido', () => {
  assert.equal(normalizePhoneWithDdi('(15) 99825-9573'), '5515998259573')
  assert.equal(normalizePhoneWithDdi('1533334444'), '551533334444')
  assert.equal(normalizePhoneWithDdi('5515998259573'), '5515998259573')
  assert.equal(normalizePhoneWithDdi('+55 15 99825-9573'), '5515998259573')
  assert.equal(normalizePhoneWithDdi('123'), '')
  assert.equal(normalizePhoneWithDdi(null), '')
  assert.equal(countryFromPhone('5515998259573'), 'br')
  assert.equal(countryFromPhone('14155552671'), null)
})

test('external_id hasheado é estável e normalizado', () => {
  assert.equal(sha256Hex(' ABC '), sha256Hex('abc'))
  assert.equal(sha256Hex('abc').length, 64)
})

test('test_event_code não vaza em produção sem allowlist do pixel', () => {
  const env = { META_CAPI_TEST_EVENT_CODE: 'TEST123' }
  assert.equal(resolveTestEventCode({ ...env, NODE_ENV: 'development' }, '111'), 'TEST123')
  assert.equal(resolveTestEventCode({ ...env, NODE_ENV: 'production' }, '111'), undefined)
  assert.equal(
    resolveTestEventCode(
      { ...env, NODE_ENV: 'production', META_CAPI_TEST_EVENT_PIXEL_IDS: '222, 111' },
      '111'
    ),
    'TEST123'
  )
  assert.equal(resolveTestEventCode({ NODE_ENV: 'development' }, '111'), undefined)
})
