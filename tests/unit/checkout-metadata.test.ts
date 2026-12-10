import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCheckoutMetadata } from '../../src/lib/checkout-metadata.ts'

test('checkout metadata uses the product instead of Flowyn marketing', () => {
  const metadata = buildCheckoutMetadata({
    planId: 'afe9b4b0-6f23-4266-b1b1-6e3b22aeee6a',
    product: {
      name: 'Ceia de Casa – Receitas de Natal',
      short_description: 'Cardápio completo para seis pessoas.',
      logo_url: 'https://example.com/ceia.png',
    },
    config: { bannerImageUrl: 'https://example.com/banner.png' },
  })

  assert.equal(metadata.title, 'Ceia de Casa – Receitas de Natal')
  assert.equal(metadata.description, 'Cardápio completo para seis pessoas.')
  const og = metadata.openGraph as { title?: string; description?: string; images?: Array<{ url: string }> }
  assert.equal(og.title, 'Ceia de Casa – Receitas de Natal')
  assert.equal(og.images?.[0]?.url, 'https://example.com/banner.png')
  assert.doesNotMatch(JSON.stringify(metadata), /infoprodutores|97\/mes/)
})

test('checkout metadata falls back neutrally without a product', () => {
  const metadata = buildCheckoutMetadata({ planId: 'x' })
  assert.equal(metadata.title, 'Finalizar compra')
  assert.doesNotMatch(JSON.stringify(metadata), /infoprodutores|97\/mes/)
})

test('checkout metadata rejects unsafe image urls and strips html', () => {
  const metadata = buildCheckoutMetadata({
    planId: 'x',
    product: {
      name: '<b>Produto</b>',
      description: '<p>Descrição</p>',
      logo_url: 'javascript:alert(1)',
    },
  })
  assert.equal(metadata.title, 'Produto')
  assert.equal(metadata.description, 'Descrição')
  const og = metadata.openGraph as { images?: unknown }
  assert.equal(og.images, undefined)
})
