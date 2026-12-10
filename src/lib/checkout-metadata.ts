import type { Metadata } from 'next'

export type CheckoutMetadataProduct = {
  name?: string | null
  short_description?: string | null
  description?: string | null
  logo_url?: string | null
  checkout_banner_url?: string | null
}

export type CheckoutMetadataConfig = {
  subheadline?: string | null
  bannerImageUrl?: string | null
  mockupImageUrl?: string | null
}

const FALLBACK_TITLE = 'Finalizar compra'
const FALLBACK_DESCRIPTION = 'Pagamento seguro e acesso liberado após a confirmação.'

function cleanText(value: unknown, maxLength: number) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim()
}

function safeImageUrl(value: unknown) {
  const url = String(value || '').trim()
  if (!url || url.length > 1000) return ''
  if (url.startsWith('https://')) return url
  if (url.startsWith('/') && !url.startsWith('//')) return url
  return ''
}

export function buildCheckoutMetadata(input: {
  planId: string
  product?: CheckoutMetadataProduct | null
  config?: CheckoutMetadataConfig | null
}): Metadata {
  const productName = cleanText(input.product?.name, 120)
  const title = productName || FALLBACK_TITLE
  const description =
    cleanText(input.config?.subheadline, 200) ||
    cleanText(input.product?.short_description, 200) ||
    cleanText(input.product?.description, 200) ||
    FALLBACK_DESCRIPTION
  const image =
    safeImageUrl(input.config?.bannerImageUrl) ||
    safeImageUrl(input.config?.mockupImageUrl) ||
    safeImageUrl(input.product?.checkout_banner_url) ||
    safeImageUrl(input.product?.logo_url)
  const url = `/checkout/${encodeURIComponent(input.planId)}`

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      url,
      siteName: 'Flowyn',
      locale: 'pt_BR',
      type: 'website',
      ...(image ? { images: [{ url: image, alt: title }] } : {}),
    },
    twitter: {
      card: image ? 'summary_large_image' : 'summary',
      title,
      description,
      ...(image ? { images: [image] } : {}),
    },
  }
}
