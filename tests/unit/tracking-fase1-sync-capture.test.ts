import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  TRACKING_MERGE_KEYS,
  mergeTrackingParams,
  parseTrackingCookie,
  pickIdentityValue,
  pickTrackingParams,
  resolveFbc,
} from '../../src/lib/tracking-merge.ts'
import { TRACKING_PARAM_KEYS } from '../../src/lib/tracking-params.ts'
import {
  isMetaTokenInvalidError,
  parseSyncWindowDays,
  resolveSyncWindow,
  sanitizeMetaErrorMessage,
} from '../../src/lib/meta-sync-window.ts'

test('allowlist do merge não diverge da allowlist server-side', () => {
  assert.deepEqual([...TRACKING_MERGE_KEYS], [...TRACKING_PARAM_KEYS])
})

test('merge parcial não apaga chaves anteriores (sobrescrita era o bug)', () => {
  const stored = {
    utm_source: 'facebook',
    utm_medium: 'cpc',
    utm_campaign: 'ceia',
    fbclid: 'clique-antigo',
  }
  // Nova visita só com fbclid novo: UTMs antigas sobrevivem.
  const merged = mergeTrackingParams(stored, { fbclid: 'clique-novo' })
  assert.deepEqual(merged, {
    utm_source: 'facebook',
    utm_medium: 'cpc',
    utm_campaign: 'ceia',
    fbclid: 'clique-novo',
  })
})

test('merge checkout: _fl_utm < sessionStorage < URL, por chave', () => {
  const merged = mergeTrackingParams(
    { utm_source: 'cookie', utm_campaign: 'cookie-camp', src: 'cookie-src' },
    { utm_campaign: 'session-camp', utm_content: 'session-content' },
    { utm_content: 'url-content', fbclid: 'abc' }
  )
  assert.deepEqual(merged, {
    utm_source: 'cookie',
    utm_campaign: 'session-camp',
    src: 'cookie-src',
    utm_content: 'url-content',
    fbclid: 'abc',
  })
})

test('merge ignora vazio, chave fora da allowlist e lixo', () => {
  const merged = mergeTrackingParams(
    { utm_source: 'facebook', utm_campaign: 'ceia' },
    { utm_source: '   ', utm_campaign: '', ctwa_clid: 'forjado', qualquer: 'x' },
    null,
    undefined,
    { fbclid: 123 as unknown as string }
  )
  assert.deepEqual(merged, {
    utm_source: 'facebook',
    utm_campaign: 'ceia',
    fbclid: '123',
  })
})

test('parseTrackingCookie lê JSON encoded/cru e lixo vira {}', () => {
  const encoded = encodeURIComponent(
    JSON.stringify({ utm_source: 'facebook', evil: 'x' })
  )
  assert.deepEqual(parseTrackingCookie(encoded), { utm_source: 'facebook' })
  assert.deepEqual(parseTrackingCookie('{"utm_medium":"cpc"}'), {
    utm_medium: 'cpc',
  })
  assert.deepEqual(parseTrackingCookie('não-é-json'), {})
  assert.deepEqual(parseTrackingCookie(null), {})
  assert.deepEqual(parseTrackingCookie(''), {})
})

test('pickTrackingParams limita às chaves pedidas', () => {
  assert.deepEqual(
    pickTrackingParams(
      { utm_source: 'facebook', _fbp: 'fb.1.1.2', fbclid: 'x' },
      ['utm_source', 'fbclid']
    ),
    { utm_source: 'facebook', fbclid: 'x' }
  )
})

test('_fbc atualiza com fbclid novo e preserva timestamp do mesmo clique', () => {
  const now = 1_700_000_000_000
  // Mesmo clique: mantém o _fbc original.
  assert.equal(
    resolveFbc('fb.1.111.clique-a', 'clique-a', now),
    'fb.1.111.clique-a'
  )
  // Clique novo: regenera (antes o _fbc antigo vencia para sempre).
  assert.equal(
    resolveFbc('fb.1.111.clique-a', 'clique-b', now),
    `fb.1.${now}.clique-b`
  )
  // Sem _fbc prévio / sem fbclid.
  assert.equal(resolveFbc(null, 'clique-b', now), `fb.1.${now}.clique-b`)
  assert.equal(resolveFbc('fb.1.111.clique-a', null, now), 'fb.1.111.clique-a')
  assert.equal(resolveFbc(null, null, now), null)
  // fbclid com pontos embutido no _fbc.
  assert.equal(
    resolveFbc('fb.1.111.a.b.c', 'a.b.c', now),
    'fb.1.111.a.b.c'
  )
})

test('pickIdentityValue: fl_sid da landing vence cookie local', () => {
  assert.equal(pickIdentityValue('sid-landing', 'sid-cookie'), 'sid-landing')
  assert.equal(pickIdentityValue(null, 'sid-cookie'), 'sid-cookie')
  assert.equal(pickIdentityValue('  ', undefined, null), null)
})

// 2026-12-10 12:00 em São Paulo (UTC-3) = 15:00Z.
const NOW = new Date('2026-12-10T15:00:00Z')

test('janela incremental default: últimos 7 dias incluindo hoje', () => {
  const window = resolveSyncWindow({}, NOW)
  assert.equal(window.mode, 'incremental')
  assert.equal(window.until, '2026-12-10')
  assert.equal(window.since, '2026-12-04')
  assert.equal(window.windowDays, 7)
  assert.equal(window.attributionWindow, '7d_click+1d_view')
})

test('janela incremental configurável por opção e env, com clamp', () => {
  assert.equal(resolveSyncWindow({ windowDays: 3 }, NOW).since, '2026-12-08')
  assert.equal(resolveSyncWindow({}, NOW, '14').since, '2026-11-27')
  // Opção vence env; inválido cai para o default; teto de 90 dias.
  assert.equal(resolveSyncWindow({ windowDays: 2 }, NOW, '14').windowDays, 2)
  assert.equal(resolveSyncWindow({ windowDays: 0 }, NOW, 'lixo').windowDays, 7)
  assert.equal(resolveSyncWindow({ windowDays: 365 }, NOW).windowDays, 90)
  assert.equal(parseSyncWindowDays('30'), 30)
  assert.equal(parseSyncWindowDays('-5'), null)
  assert.equal(parseSyncWindowDays(''), null)
})

test('syncFromDate legado NÃO alarga a janela incremental', () => {
  const window = resolveSyncWindow({ syncFromDate: '2025-01-01' }, NOW)
  assert.equal(window.mode, 'incremental')
  assert.equal(window.since, '2026-12-04')
})

test('reconciliação completa só explícita, desde syncFromDate', () => {
  const full = resolveSyncWindow(
    { mode: 'full', syncFromDate: '2026-11-01' },
    NOW
  )
  assert.equal(full.mode, 'full')
  assert.equal(full.since, '2026-11-01')
  assert.equal(full.until, '2026-12-10')
  assert.equal(full.windowDays, null)

  const fullIso = resolveSyncWindow(
    { full: true, syncFromDate: '2026-11-01T03:00:00.000Z' },
    NOW
  )
  assert.equal(fullIso.since, '2026-11-01')

  // Sem data: fallback de 90 dias; data futura não inverte a janela.
  assert.equal(resolveSyncWindow({ mode: 'full' }, NOW).since, '2026-09-12')
  assert.equal(
    resolveSyncWindow({ mode: 'full', syncFromDate: '2027-01-01' }, NOW).since,
    '2026-12-10'
  )
})

test('janela usa data de São Paulo, não UTC', () => {
  // 2026-12-10T01:00Z ainda é 2026-12-09 22:00 em São Paulo.
  const window = resolveSyncWindow({ windowDays: 1 }, new Date('2026-12-10T01:00:00Z'))
  assert.equal(window.until, '2026-12-09')
  assert.equal(window.since, '2026-12-09')
})

test('token inválido é distinguível de permissão/rate limit', () => {
  assert.equal(isMetaTokenInvalidError({ code: 190, error_subcode: 463 }), true)
  assert.equal(isMetaTokenInvalidError({ code: 102 }), true)
  assert.equal(
    isMetaTokenInvalidError({ message: 'Invalid OAuth access token.' }),
    true
  )
  assert.equal(isMetaTokenInvalidError({ code: 200 }), false) // permissão
  assert.equal(isMetaTokenInvalidError({ code: 17 }), false) // rate limit
  assert.equal(isMetaTokenInvalidError({ code: 100, message: 'bad param' }), false)
  assert.equal(isMetaTokenInvalidError(null), false)
})

test('mensagem de erro nunca expõe o token', () => {
  const token = 'EAAB-token-secreto'
  const out = sanitizeMetaErrorMessage(
    `falha com ${token} e access_token=${token}&x=1`,
    token
  )
  assert.ok(!out.includes(token))
  assert.ok(out.includes('[redacted]'))
})
