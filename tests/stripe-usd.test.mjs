// Testes da Etapa 1 (fundação Stripe USD).
// Rodar: node --test tests/stripe-usd.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isStripeUsdEnabled,
  isSupportedCurrency,
  formatMoneyCents,
} from '../src/lib/stripe-usd.ts'

test('flag nasce desligada e falha fechado', () => {
  assert.equal(isStripeUsdEnabled({}), false)
  assert.equal(isStripeUsdEnabled({ STRIPE_USD_ENABLED: '' }), false)
  assert.equal(isStripeUsdEnabled({ STRIPE_USD_ENABLED: 'false' }), false)
  assert.equal(isStripeUsdEnabled({ STRIPE_USD_ENABLED: '1' }), false)
  assert.equal(isStripeUsdEnabled({ STRIPE_USD_ENABLED: 'TRUE' }), false)
  assert.equal(isStripeUsdEnabled({ STRIPE_USD_ENABLED: 'true' }), true)
})

test('moedas suportadas na v1 são só BRL e USD', () => {
  assert.equal(isSupportedCurrency('BRL'), true)
  assert.equal(isSupportedCurrency('USD'), true)
  assert.equal(isSupportedCurrency('EUR'), false)
  assert.equal(isSupportedCurrency('usd'), false)
  assert.equal(isSupportedCurrency(undefined), false)
})

test('formata centavos por moeda sem float', () => {
  assert.match(formatMoneyCents(1799, 'BRL'), /17,99/)
  assert.match(formatMoneyCents(1799, 'USD'), /17,99/)
  assert.match(formatMoneyCents(0, 'USD'), /0,00/)
  assert.throws(() => formatMoneyCents(17.99, 'USD'))
  assert.throws(() => formatMoneyCents(Number.NaN, 'USD'))
  assert.throws(() => formatMoneyCents(100, 'EUR'))
})
