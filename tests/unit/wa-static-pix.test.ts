import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkStaticPixPayment,
  isStaticPixExpired,
  isStaticPixOrder,
  pickPixAddressKey,
  splitDeliverablePaths,
  staticPixExpiresAt,
  WA_STATIC_PIX_MODE,
} from '../../src/lib/wa-static-pix.ts'

test('pickPixAddressKey prefere chave EVP ativa e ignora inativas', () => {
  assert.equal(pickPixAddressKey([
    { key: 'produtor@exemplo.com', type: 'EMAIL', status: 'ACTIVE' },
    { key: 'evp-123', type: 'EVP', status: 'ACTIVE' },
  ]), 'evp-123')
  assert.equal(pickPixAddressKey([
    { key: 'evp-off', type: 'EVP', status: 'AWAITING_DELETION' },
    { key: '11999999999', type: 'PHONE', status: 'ACTIVE' },
  ]), '11999999999')
  assert.equal(pickPixAddressKey([]), null)
  assert.equal(pickPixAddressKey(null), null)
  assert.equal(pickPixAddressKey([{ key: 'x', type: 'EVP', status: 'ERROR' }]), null)
})

test('pedido static é reconhecido pelo tracking e expira em 48h', () => {
  const now = Date.parse('2026-12-10T12:00:00.000Z')
  const tracking = { wa_pix_mode: WA_STATIC_PIX_MODE, pix_expires_at: staticPixExpiresAt(now) }
  assert.equal(isStaticPixOrder(tracking), true)
  assert.equal(isStaticPixOrder({ wa_agent: 'ceia-whatsapp' }), false)
  assert.equal(isStaticPixExpired(tracking, now + 47 * 3600_000), false)
  assert.equal(isStaticPixExpired(tracking, now + 49 * 3600_000), true)
  assert.equal(isStaticPixExpired({}, now), false)
})

const baseCheck = {
  expectedPixQrCodeId: 'qr-1',
  verifiedPixQrCodeId: 'qr-1',
  expectedAmount: 14.9,
  verifiedValue: 14.9,
  verifiedStatus: 'RECEIVED',
}

test('webhook pago com QR e valor certos passa', () => {
  assert.deepEqual(checkStaticPixPayment(baseCheck), { ok: true })
  assert.deepEqual(checkStaticPixPayment({ ...baseCheck, verifiedStatus: 'CONFIRMED' }), { ok: true })
})

test('QR divergente ou ausente nunca marca venda', () => {
  assert.deepEqual(checkStaticPixPayment({ ...baseCheck, verifiedPixQrCodeId: 'qr-2' }), { ok: false, reason: 'qr_mismatch' })
  assert.deepEqual(checkStaticPixPayment({ ...baseCheck, verifiedPixQrCodeId: null }), { ok: false, reason: 'qr_mismatch' })
  assert.deepEqual(checkStaticPixPayment({ ...baseCheck, expectedPixQrCodeId: null }), { ok: false, reason: 'qr_mismatch' })
})

test('valor divergente nunca marca venda', () => {
  assert.deepEqual(checkStaticPixPayment({ ...baseCheck, verifiedValue: 9.9 }), { ok: false, reason: 'value_mismatch' })
  assert.deepEqual(checkStaticPixPayment({ ...baseCheck, verifiedValue: Number.NaN }), { ok: false, reason: 'invalid_value' })
})

test('status não pago nunca marca venda', () => {
  assert.deepEqual(checkStaticPixPayment({ ...baseCheck, verifiedStatus: 'PENDING' }), { ok: false, reason: 'status_not_paid' })
  assert.deepEqual(checkStaticPixPayment({ ...baseCheck, verifiedStatus: null }), { ok: false, reason: 'status_not_paid' })
})

test('material principal é o primeiro arquivo e bônus são os demais', () => {
  assert.deepEqual(splitDeliverablePaths(null, ['principal.pdf', 'planner.pdf', 'kit.pdf']), {
    mainPaths: ['principal.pdf'],
    bonusPaths: ['planner.pdf', 'kit.pdf'],
  })
  assert.deepEqual(splitDeliverablePaths('https://exemplo.com/material', ['bonus.pdf']), {
    mainPaths: [],
    bonusPaths: ['bonus.pdf'],
  })
  assert.deepEqual(splitDeliverablePaths(null, []), { mainPaths: [], bonusPaths: [] })
  assert.deepEqual(splitDeliverablePaths(null, null), { mainPaths: [], bonusPaths: [] })
})
