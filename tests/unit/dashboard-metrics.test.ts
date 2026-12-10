import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ctrAll, cpcAll, cpm, cpa, roas, ratioOrNull, costPerMessagingConversation,
  orderGross, orderNet, isWhatsAppTracking, isCtwaTracking,
  periodBoundsBr, brDateKey, eachDay, allocateFixedCost, isAggregatedInsightRow,
} from '../../src/lib/dashboard-metrics.ts'

test('CTR/CPC/CPM seguem as definições da Meta sobre cliques (todos)', () => {
  assert.equal(ctrAll(50, 1000), 5)
  assert.equal(cpcAll(100, 50), 2)
  assert.equal(cpm(100, 1000), 100)
})

test('razão sem denominador é null, não zero', () => {
  assert.equal(ctrAll(10, 0), null)
  assert.equal(cpcAll(100, 0), null)
  assert.equal(cpm(100, 0), null)
  assert.equal(cpa(100, 0), null)
  assert.equal(roas(100, 0), null)
  assert.equal(ratioOrNull(0, 10), 0)
})

test('custo por conversa WhatsApp: gasto das campanhas com conversas ÷ conversas; sem conversa é null', () => {
  assert.equal(costPerMessagingConversation(30, 6), 5)
  assert.equal(costPerMessagingConversation(30, 0), null)
  assert.equal(costPerMessagingConversation(0, 6), 0)
})

test('receita bruta inclui bump; líquida usa net_value com fallback', () => {
  assert.equal(orderGross({ amount: '32.70', net_value: '30.10' }), 32.7)
  assert.equal(orderNet({ amount: '32.70', net_value: '30.10' }), 30.1)
  assert.equal(orderNet({ amount: 14.9, net_value: null }), 14.9)
  assert.equal(orderGross({ amount: null }), 0)
})

test('WhatsApp e CTWA são canais identificáveis', () => {
  assert.equal(isWhatsAppTracking({ wa_agent: 'ceia-whatsapp' }), true)
  assert.equal(isWhatsAppTracking({ utm_source: 'whatsapp', utm_medium: 'ctwa' }), true)
  assert.equal(isWhatsAppTracking({ utm_source: 'facebook' }), false)
  assert.equal(isWhatsAppTracking(null), false)
  assert.equal(isCtwaTracking({ wa_agent: 'ceia-whatsapp', ctwa_clid: 'abc12345xyz' }), true)
  assert.equal(isCtwaTracking({ wa_agent: 'ceia-whatsapp' }), false)
})

test('período e dia em Brasília', () => {
  assert.deepEqual(periodBoundsBr('2026-12-01', '2026-12-10'), {
    startTs: '2026-12-01T00:00:00-03:00',
    endTs: '2026-12-10T23:59:59.999-03:00',
  })
  // 2026-12-11T01:30Z ainda é 2026-12-10 em Brasília
  assert.equal(brDateKey('2026-12-11T01:30:00Z'), '2026-12-10')
  assert.deepEqual(eachDay('2026-12-09', '2026-12-11'), ['2026-12-09', '2026-12-10', '2026-12-11'])
})

test('custo fixo rateado por pedidos, nunca em campanha sem pedidos', () => {
  assert.equal(allocateFixedCost(100, 1, 4), 25)
  assert.equal(allocateFixedCost(100, 0, 4), 0)
  assert.equal(allocateFixedCost(100, 3, 0), 0)
})

test('linha de breakdown não é linha agregada', () => {
  assert.equal(isAggregatedInsightRow({}), true)
  assert.equal(isAggregatedInsightRow({ publisher_platform: '', platform_position: '', impression_device: '' }), true)
  assert.equal(isAggregatedInsightRow({ publisher_platform: 'facebook' }), false)
  assert.equal(isAggregatedInsightRow({ impression_device: 'iphone' }), false)
})
