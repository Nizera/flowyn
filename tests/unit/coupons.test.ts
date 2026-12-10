import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeCouponDiscount,
  couponCodeFromSearch,
  isValidCouponCode,
  normalizeCouponCode,
  validateCouponForPlan,
  type CouponRecord,
} from '../../src/lib/coupons.ts'

const baseCoupon: CouponRecord = {
  id: 'c1',
  product_id: 'p1',
  code: 'CEIA10',
  discount_type: 'percent',
  discount_value: 10,
  plan_ids: null,
  expires_at: null,
  max_uses: null,
  is_active: true,
}

const planArgs = {
  productId: 'p1',
  planId: 'pl1',
  planBillingType: 'one_time',
  confirmedOrReservedUses: 0,
}

test('percentual incide sobre subtotal com bumps', () => {
  assert.equal(computeCouponDiscount(baseCoupon, 32.70), 3.27)
})

test('valor fixo', () => {
  assert.equal(computeCouponDiscount({ discount_type: 'fixed', discount_value: 5 }, 14.90), 5)
})

test('desconto nunca deixa total abaixo de R$ 5', () => {
  assert.equal(computeCouponDiscount({ discount_type: 'percent', discount_value: 100 }, 14.90), 9.90)
  assert.equal(computeCouponDiscount({ discount_type: 'fixed', discount_value: 50 }, 14.90), 9.90)
  assert.equal(computeCouponDiscount(baseCoupon, 5), 0)
})

test('código normaliza e valida formato', () => {
  assert.equal(normalizeCouponCode(' ceia10 '), 'CEIA10')
  assert.equal(isValidCouponCode('CEIA10'), true)
  assert.equal(isValidCouponCode('A'), false)
  assert.equal(isValidCouponCode('CEIA 10'), false)
  assert.equal(normalizeCouponCode(123), '')
})

test('cupom pré-aplicado vem da URL (cupom ou coupon), normalizado', () => {
  assert.equal(couponCodeFromSearch('?cupom=CEIA990'), 'CEIA990')
  assert.equal(couponCodeFromSearch('?coupon=ceia990&utm_source=whatsapp'), 'CEIA990')
  assert.equal(couponCodeFromSearch('?utm_source=whatsapp'), '')
  assert.equal(couponCodeFromSearch('?cupom='), '')
  assert.equal(couponCodeFromSearch('?cupom=A'), '')
  assert.equal(couponCodeFromSearch('?cupom=CEIA%2010'), '')
  assert.equal(couponCodeFromSearch(''), '')
})

test('cupom válido para o plano', () => {
  assert.deepEqual(validateCouponForPlan(baseCoupon, planArgs), { ok: true })
  assert.deepEqual(
    validateCouponForPlan({ ...baseCoupon, plan_ids: ['pl1'] }, planArgs),
    { ok: true },
  )
})

test('rejeita produto errado, plano errado e recorrente', () => {
  assert.equal(validateCouponForPlan(baseCoupon, { ...planArgs, productId: 'p2' }).ok, false)
  assert.equal(validateCouponForPlan({ ...baseCoupon, plan_ids: ['pl2'] }, planArgs).ok, false)
  assert.equal(validateCouponForPlan(baseCoupon, { ...planArgs, planBillingType: 'recurring' }).ok, false)
})

test('rejeita inativo, expirado e limite atingido', () => {
  assert.equal(validateCouponForPlan({ ...baseCoupon, is_active: false }, planArgs).ok, false)
  assert.equal(
    validateCouponForPlan(
      { ...baseCoupon, expires_at: '2026-12-01T00:00:00Z' },
      { ...planArgs, now: new Date('2026-12-10T00:00:00Z') },
    ).ok,
    false,
  )
  assert.equal(
    validateCouponForPlan({ ...baseCoupon, max_uses: 3 }, { ...planArgs, confirmedOrReservedUses: 3 }).ok,
    false,
  )
  assert.equal(
    validateCouponForPlan({ ...baseCoupon, max_uses: 3 }, { ...planArgs, confirmedOrReservedUses: 2 }).ok,
    true,
  )
})

test('cupom inexistente não valida (venda segue sem desconto)', () => {
  assert.equal(validateCouponForPlan(null, planArgs).ok, false)
})
