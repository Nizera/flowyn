import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildWaAgentTrackingParams,
  isValidCtwaClid,
  isWhatsAppOrder,
  resolveCapiActionSource,
} from '../../src/lib/wa-sales-marking.ts'

test('legado marca UTMs de WhatsApp preservando os campos atuais', () => {
  const params = buildWaAgentTrackingParams({ mode: 'legacy', idempotencyKey: 'chave-123' })
  assert.equal(params.wa_agent, 'ceia-whatsapp')
  assert.equal(params.wa_agent_idempotency_key, 'chave-123')
  assert.equal(params.source, 'whatsapp_agent')
  assert.equal(params.utm_source, 'whatsapp')
  assert.equal(params.utm_medium, 'ctwa')
  assert.equal(params.utm_campaign, 'ceia-whatsapp')
  assert.equal('order_bump_ids' in params, false)
  assert.equal('ctwa_clid' in params, false)
  assert.equal('wa_agent_user_id' in params, false)
})

test('produtor marca UTMs genericas e mantem dono e bumps', () => {
  const params = buildWaAgentTrackingParams({
    mode: 'producer',
    userId: 'user-1',
    idempotencyKey: 'chave-456',
    orderBumpIds: ['bump-1', 'bump-2'],
  })
  assert.equal(params.wa_agent, 'muse-connect')
  assert.equal(params.wa_agent_user_id, 'user-1')
  assert.equal(params.source, 'producer_agent')
  assert.equal(params.utm_source, 'whatsapp')
  assert.equal(params.utm_medium, 'ctwa')
  assert.equal(params.utm_campaign, 'muse-connect')
  assert.deepEqual(params.order_bump_ids, ['bump-1', 'bump-2'])
})

test('ctwa_clid valido entra no pedido; invalido fica de fora', () => {
  const clid = 'ARa1b2C3d4E5f6G7h8I9j0K'
  assert.equal(isValidCtwaClid(clid), true)
  assert.equal(buildWaAgentTrackingParams({ mode: 'legacy', idempotencyKey: 'k1234567', ctwaClid: clid }).ctwa_clid, clid)
  assert.equal(isValidCtwaClid('curto'), false)
  assert.equal(isValidCtwaClid('tem espaco e simbolo!'), false)
  assert.equal(isValidCtwaClid('a'.repeat(513)), false)
  assert.equal(isValidCtwaClid(123), false)
  assert.equal('ctwa_clid' in buildWaAgentTrackingParams({ mode: 'legacy', idempotencyKey: 'k1234567', ctwaClid: 'invalido!' }), false)
})

test('isWhatsAppOrder reconhece so pedidos do agente', () => {
  assert.equal(isWhatsAppOrder({ wa_agent: 'ceia-whatsapp' }), true)
  assert.equal(isWhatsAppOrder({ wa_agent: 'muse-connect' }), true)
  assert.equal(isWhatsAppOrder({ utm_source: 'whatsapp' }), false)
  assert.equal(isWhatsAppOrder({ wa_agent: '' }), false)
  assert.equal(isWhatsAppOrder(null), false)
  assert.equal(isWhatsAppOrder(undefined), false)
  assert.equal(isWhatsAppOrder('whatsapp'), false)
})

test('CAPI vira business_messaging so com ctwa_clid valido', () => {
  const clid = 'ARa1b2C3d4E5f6G7h8I9j0K'
  assert.deepEqual(resolveCapiActionSource({ ctwa_clid: clid }), {
    actionSource: 'business_messaging',
    messagingChannel: 'whatsapp',
    ctwaClid: clid,
  })
  assert.deepEqual(resolveCapiActionSource({ utm_source: 'whatsapp' }), { actionSource: 'website' })
  assert.deepEqual(resolveCapiActionSource({ ctwa_clid: 'invalido!' }), { actionSource: 'website' })
  assert.deepEqual(resolveCapiActionSource(null), { actionSource: 'website' })
  assert.deepEqual(resolveCapiActionSource(undefined), { actionSource: 'website' })
})
