import 'server-only'

export type CheckoutCustomizationConfig = {
  primaryColor: string
  backgroundColor: string
  buttonText: string
  headline: string
  subheadline: string
  securityText: string
  guaranteeText: string
  bannerImageUrl: string
  bannerMobileImageUrl: string
  mockupImageUrl: string
  orderBumpImageUrl: string
  benefits: string[]
  testimonials: Array<{ name: string; text: string; imageUrl: string }>
  faq: Array<{ question: string; answer: string }>
  urgencyPhrases: string[]
  urgencyBarColor: string
  upsellEnabled: boolean
  upsellUrl: string
  upsellButtonText: string
  upsellHeadline: string
  blocks: {
    banner: boolean
    benefits: boolean
    testimonials: boolean
    faq: boolean
    guarantee: boolean
    urgency: boolean
  }
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i

export const DEFAULT_GUARANTEE_TEXT =
  'Garantia de 7 dias: se não for para você, peça o reembolso em até 7 dias após a compra, conforme o Código de Defesa do Consumidor.'

// Texto antigo que ocupava o campo de garantia sem falar de garantia.
// Configurações salvas com ele são migradas para o texto novo.
const LEGACY_GUARANTEE_TEXT = 'Acesso enviado automaticamente após a confirmação do pagamento.'

export const DEFAULT_CHECKOUT_FAQ = [
  {
    question: 'Como recebo o acesso?',
    answer: 'O acesso é enviado para o seu e-mail logo após a confirmação do pagamento.',
  },
  {
    question: 'O Pix confirma na hora?',
    answer: 'Sim. Assim que você paga o Pix no app do seu banco, a confirmação é instantânea e o acesso é liberado.',
  },
  {
    question: 'E se eu não gostar?',
    answer: 'Você tem garantia de 7 dias: se não for para você, peça o reembolso em até 7 dias após a compra, conforme o Código de Defesa do Consumidor.',
  },
]

export function defaultCheckoutConfig(product?: {
  name?: string | null
  short_description?: string | null
  description?: string | null
  checkout_banner_url?: string | null
  logo_url?: string | null
  order_bump_image_url?: string | null
}): CheckoutCustomizationConfig {
  return {
    primaryColor: '#f97316',
    backgroundColor: '#ffffff',
    buttonText: 'Finalizar compra',
    headline: product?.name ? `Garanta seu acesso ao ${product.name}` : 'Garanta seu acesso agora',
    subheadline: product?.short_description || product?.description || 'Pagamento seguro e acesso liberado após confirmação.',
    securityText: 'Pagamento seguro via Asaas',
    guaranteeText: DEFAULT_GUARANTEE_TEXT,
    bannerImageUrl: product?.checkout_banner_url || '',
    bannerMobileImageUrl: '',
    mockupImageUrl: product?.logo_url || '',
    orderBumpImageUrl: product?.order_bump_image_url || '',
    benefits: ['Acesso imediato', 'Checkout seguro', 'Suporte do produtor'],
    testimonials: [],
    faq: DEFAULT_CHECKOUT_FAQ,
    urgencyPhrases: ['Oferta por tempo limitado', 'Garanta seu acesso agora', 'Acesso imediato apos a compra'],
    urgencyBarColor: '#f97316',
    upsellEnabled: false,
    upsellUrl: '',
    upsellButtonText: '',
    upsellHeadline: '',
    blocks: {
      banner: true,
      benefits: true,
      testimonials: false,
      faq: true,
      guarantee: true,
      urgency: true,
    },
  }
}

function safeText(value: unknown, fallback = '') {
  return String(value || fallback).replace(/[<>]/g, '').slice(0, 500)
}

function safeUrl(value: unknown) {
  const url = String(value || '').trim()
  if (!url) return ''
  if (url.startsWith('https://') || url.startsWith('/')) return url.slice(0, 1000)
  return ''
}

function safeStringArray(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback
  return value.map(item => safeText(item)).filter(Boolean).slice(0, 8)
}

export function normalizeCheckoutConfig(input: unknown, product?: Parameters<typeof defaultCheckoutConfig>[0]): CheckoutCustomizationConfig {
  const defaults = defaultCheckoutConfig(product)
  const data = (input && typeof input === 'object' ? input : {}) as Partial<CheckoutCustomizationConfig>
  const blocks = (data.blocks && typeof data.blocks === 'object' ? data.blocks : {}) as Partial<CheckoutCustomizationConfig['blocks']>

  const savedGuaranteeText = safeText(data.guaranteeText, defaults.guaranteeText)
  const guaranteeText = savedGuaranteeText === LEGACY_GUARANTEE_TEXT ? defaults.guaranteeText : savedGuaranteeText

  const customFaq = Array.isArray(data.faq)
    ? data.faq.map(item => ({
        question: safeText((item as { question?: unknown })?.question),
        answer: safeText((item as { answer?: unknown })?.answer),
      })).filter(item => item.question && item.answer).slice(0, 8)
    : []
  // Sem FAQ customizado salvo, usa o FAQ padrão. Configurações antigas
  // gravavam faq=[] e blocks.faq=false como padrão do editor, sem o
  // produtor ter escolhido desligar; só respeitamos o desligamento
  // explícito quando existe FAQ customizado salvo.
  const faq = customFaq.length > 0 ? customFaq : defaults.faq
  const faqBlockEnabled = customFaq.length > 0 ? (blocks.faq ?? defaults.blocks.faq) : true

  return {
    primaryColor: HEX_COLOR.test(String(data.primaryColor || '')) ? String(data.primaryColor) : defaults.primaryColor,
    backgroundColor: HEX_COLOR.test(String(data.backgroundColor || '')) ? String(data.backgroundColor) : defaults.backgroundColor,
    buttonText: safeText(data.buttonText, defaults.buttonText),
    headline: safeText(data.headline, defaults.headline),
    subheadline: safeText(data.subheadline, defaults.subheadline),
    securityText: safeText(data.securityText, defaults.securityText),
    guaranteeText,
    bannerImageUrl: safeUrl(data.bannerImageUrl) || defaults.bannerImageUrl,
    bannerMobileImageUrl: safeUrl(data.bannerMobileImageUrl) || defaults.bannerMobileImageUrl,
    mockupImageUrl: safeUrl(data.mockupImageUrl) || defaults.mockupImageUrl,
    orderBumpImageUrl: safeUrl(data.orderBumpImageUrl) || defaults.orderBumpImageUrl,
    benefits: safeStringArray(data.benefits, defaults.benefits),
    testimonials: Array.isArray(data.testimonials)
      ? data.testimonials.map(item => ({
          name: safeText((item as { name?: unknown })?.name),
          text: safeText((item as { text?: unknown })?.text),
          imageUrl: safeUrl((item as { imageUrl?: unknown })?.imageUrl),
        })).filter(item => item.name && item.text).slice(0, 6)
      : defaults.testimonials,
    faq,
    urgencyPhrases: safeStringArray(data.urgencyPhrases, defaults.urgencyPhrases),
    urgencyBarColor: HEX_COLOR.test(String(data.urgencyBarColor || '')) ? String(data.urgencyBarColor) : defaults.urgencyBarColor,
    upsellEnabled: Boolean(data.upsellEnabled),
    upsellUrl: safeUrl(data.upsellUrl),
    upsellButtonText: safeText(data.upsellButtonText),
    upsellHeadline: safeText(data.upsellHeadline),
    blocks: {
      banner: blocks.banner ?? defaults.blocks.banner,
      benefits: blocks.benefits ?? defaults.blocks.benefits,
      testimonials: blocks.testimonials ?? defaults.blocks.testimonials,
      faq: faqBlockEnabled,
      guarantee: blocks.guarantee ?? defaults.blocks.guarantee,
      urgency: blocks.urgency ?? defaults.blocks.urgency,
    },
  }
}
