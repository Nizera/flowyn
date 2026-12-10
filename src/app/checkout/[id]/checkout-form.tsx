'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, CreditCard, Loader2, Lock, Mail, MapPin, Phone, Search, ShieldCheck, User as UserIcon, QrCode } from 'lucide-react'
import { formatCardNumber, formatCpfCnpj, formatPhone, formatPostalCode, lookupPostalCode, type CepAddress } from '@/lib/brazil-fields'
import { processAndCollectParams } from 'meta-capi-param-builder-clientjs'
import {
  mergeTrackingParams,
  parseTrackingCookie,
  pickTrackingParams,
  resolveFbc,
} from '@/lib/tracking-merge'
import { couponCodeFromSearch } from '@/lib/coupons'

interface OrderBumpData {
  id?: string
  active: boolean
  title: string | null
  description: string | null
  price: number | null
  originalPrice?: number | null
  imageUrl: string | null
}

interface CheckoutFormProps {
  planId: string
  productId?: string
  amount: number
  orderBump?: OrderBumpData
  orderBumps?: OrderBumpData[]
  primaryColor?: string
  guaranteeText?: string
  previewMode?: boolean
  recurring?: boolean
  billingCycle?: string
}

function money(value: number) {
  return value.toFixed(2).replace('.', ',')
}

function digits(value: string) {
  return value.replace(/\D/g, '')
}

export function CheckoutForm({
  planId,
  productId,
  amount,
  orderBump,
  orderBumps = [],
  primaryColor = '#059669',
  guaranteeText,
  previewMode = false,
  recurring = false,
  billingCycle = 'MONTHLY',
}: CheckoutFormProps) {
  const [paymentMethod, setPaymentMethod] = useState<'credit_card' | 'pix'>(recurring ? 'credit_card' : 'pix')
  const [installmentCount, setInstallmentCount] = useState(1)
  const [selectedBumpIds, setSelectedBumpIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pixQrCode, setPixQrCode] = useState<string | null>(null)
  const [pixKey, setPixKey] = useState<string | null>(null)
  const [pixPaymentId, setPixPaymentId] = useState<string | null>(null)
  const [pixInvoiceUrl, setPixInvoiceUrl] = useState<string | null>(null)
  const [pixCopied, setPixCopied] = useState(false)
  const [checkingPayment, setCheckingPayment] = useState(false)
  const [paymentStatusMessage, setPaymentStatusMessage] = useState<string | null>(null)
  const statusCheckInFlight = useRef(false)
  const initiateCheckoutFired = useRef(false)
  const initiateCheckoutEventId = useRef(`ic_${crypto.randomUUID()}`)

  const [customerName, setCustomerName] = useState('')
  const [customerEmail, setCustomerEmail] = useState('')
  const [customerDocument, setCustomerDocument] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')

  const [cardHolderName, setCardHolderName] = useState('')
  const [cardNumber, setCardNumber] = useState('')
  const [expiryMonth, setExpiryMonth] = useState('')
  const [expiryYear, setExpiryYear] = useState('')
  const [ccv, setCcv] = useState('')
  const [postalCode, setPostalCode] = useState('')
  const [addressNumber, setAddressNumber] = useState('')
  const [addressComplement, setAddressComplement] = useState('')
  const [postalCodeAddress, setPostalCodeAddress] = useState<CepAddress | null>(null)
  const [postalCodeError, setPostalCodeError] = useState<string | null>(null)
  const [searchingPostalCode, setSearchingPostalCode] = useState(false)
  const [couponCode, setCouponCode] = useState('')
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discount: number } | null>(null)
  const [couponMessage, setCouponMessage] = useState<string | null>(null)
  const [applyingCoupon, setApplyingCoupon] = useState(false)
  const urlCouponAttempted = useRef(false)
  const [trackingParams, setTrackingParams] = useState<Record<string, string> | undefined>(undefined)
  const [trackingReady, setTrackingReady] = useState(false)

  useEffect(() => {
    // Initialize Meta CAPI param builder — sets _fbc/_fbp cookies with correct timestamps
    // before we read them below. Must run before the cookie-reading loop.
    try { processAndCollectParams(window.location.href) } catch {}

    const params = new URLSearchParams(window.location.search)
    const knownParams = [
      'utm_source', 'utm_campaign', 'utm_medium', 'utm_content', 'utm_term',
      'src', 'sck', 'gclid', 'fbclid', 'ttclid', 'campaign_id', 'adset_id', 'ad_id',
      // Identidade repassada pela landing externa na URL do checkout
      '_fbp', '_fbc', '_fl_uid',
      // fl_sid: session ID gerado pelo tracker.js na landing externa (v1 API)
      // e injetado no redirect via query string. Permite correlacionar page_view
      // externo com o checkout iniciado na Flowyn. Ver /t/[token]/route.ts.
      'fl_sid',
    ]

    // Merge sem perdas de todas as fontes, por chave (antes era bloco a
    // bloco: URL parcial apagava o sessionStorage e _fl_utm só entrava se a
    // URL viesse vazia). Prioridade da menor para a maior:
    // cookie _fl_utm < sessionStorage < URL (clique mais recente).
    const cookieJar: Record<string, string> = {}
    for (const c of document.cookie.split('; ')) {
      const eq = c.indexOf('=')
      if (eq > 0) cookieJar[c.slice(0, eq)] = c.slice(eq + 1)
    }
    // _fl_utm só existe neste domínio se plantado por visita anterior ao
    // próprio checkout/redirect (cookie da landing externa não é acessível).
    const fromCookieUtm = parseTrackingCookie(cookieJar._fl_utm)

    let fromSession: Record<string, string> = {}
    try {
      const stored = sessionStorage.getItem('flowyn_tracking')
      if (stored) fromSession = pickTrackingParams(JSON.parse(stored), knownParams)
    } catch {}

    const fromUrl: Record<string, string> = {}
    for (const key of knownParams) {
      const val = params.get(key)
      if (val) fromUrl[key] = val
    }

    const result = mergeTrackingParams(fromCookieUtm, fromSession, fromUrl)

    // Identidade em cookie local preenche lacunas (URL da landing vence);
    // _fl_sid local correlaciona quando a URL não trouxe fl_sid.
    const safeDecode = (value: string | undefined) => {
      if (!value) return undefined
      try { return decodeURIComponent(value) } catch { return value }
    }
    const identityFromCookies = pickTrackingParams(
      {
        _fbp: safeDecode(cookieJar._fbp),
        _fbc: safeDecode(cookieJar._fbc),
        _fl_uid: safeDecode(cookieJar._fl_uid),
        fl_sid: safeDecode(cookieJar._fl_sid),
      },
      ['_fbp', '_fbc', '_fl_uid', 'fl_sid']
    )
    for (const [key, val] of Object.entries(identityFromCookies)) {
      if (!result[key]) result[key] = val
    }

    // _fbc coerente com o fbclid mais recente: clique novo regenera,
    // mesmo clique preserva o timestamp original.
    const resolvedFbc = resolveFbc(result._fbc, result.fbclid)
    if (resolvedFbc) result._fbc = resolvedFbc

    // Persiste o merge (não só a URL) para navegação posterior na aba não
    // perder chaves de fontes anteriores.
    try { sessionStorage.setItem('flowyn_tracking', JSON.stringify(result)) } catch {}

    // Planta cookies de identidade recebidos neste domínio: visita futura
    // ao checkout sem query string mantém _fbp/_fbc/_fl_uid/fl_sid e as
    // UTMs (_fl_utm) em vez de perder a atribuição cross-domain.
    const plantCookie = (name: string, value: string | undefined, days: number) => {
      if (!value) return
      const expires = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toUTCString()
      const secure = window.location.protocol === 'https:' ? '; Secure' : ''
      document.cookie =
        `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax${secure}`
    }
    plantCookie('_fbp', result._fbp, 90)
    plantCookie('_fbc', result._fbc, 90)
    plantCookie('_fl_uid', result._fl_uid, 365)
    plantCookie('_fl_sid', result.fl_sid, 30)
    const utmSubset = pickTrackingParams(result, [
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
      'src', 'sck', 'fbclid', 'gclid', 'ttclid', 'campaign_id', 'adset_id', 'ad_id',
    ])
    if (Object.keys(utmSubset).length > 0) {
      plantCookie('_fl_utm', JSON.stringify(utmSubset), 30)
    }

    setTrackingParams(Object.keys(result).length > 0 ? result : undefined)
    setTrackingReady(true)
  }, [planId, previewMode])

  const fireInitiateCheckout = useCallback(() => {
    // Só dispara depois que os trackingParams foram montados, senão o CAPI
    // sai sem UTMs/_fbp/_fbc/fl_sid (o efeito de tracking é assíncrono).
    if (!trackingReady || initiateCheckoutFired.current || previewMode) return
    // Landing já disparou IC no clique (tracker injeta fl_ic=1): não duplicar.
    try {
      if (new URLSearchParams(window.location.search).get('fl_ic') === '1') {
        initiateCheckoutFired.current = true
        return
      }
    } catch {}
    initiateCheckoutFired.current = true
    const eventId = initiateCheckoutEventId.current
    if (window.fbq) {
      const icParams: Record<string, unknown> = { currency: 'BRL' }
      if (amount > 0) icParams.value = amount
      if (productId) {
        icParams.content_ids = [productId]
        icParams.content_type = 'product'
      }
      window.fbq('track', 'InitiateCheckout', icParams, { eventID: eventId })
    }
    // External ID persistente para Advanced Matching (URL da landing ou cookie)
    let externalId: string | undefined = trackingParams?._fl_uid
    if (!externalId) {
      try {
        const uidMatch = document.cookie.match(/(?:^|; )_fl_uid=([^;]*)/)
        if (uidMatch) externalId = decodeURIComponent(uidMatch[1])
      } catch {}
    }
    fetch('/api/checkout/funnel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plan_id: planId,
        event_name: 'initiate_checkout',
        event_id: eventId,
        tracking_params: trackingParams,
        session_id: trackingParams?.fl_sid || null,
        customer_email: customerEmail || undefined,
        customer_phone: customerPhone || undefined,
        customer_name: customerName || undefined,
        external_id: externalId,
      }),
    }).catch(() => {})
  }, [planId, productId, amount, previewMode, trackingReady, trackingParams, customerEmail, customerPhone, customerName])

  // InitiateCheckout na primeira interação com o formulário (não no load):
  // sinal mais honesto e com chance de já ter PII digitada.
  useEffect(() => {
    if (!trackingReady) return
    const onFocusIn = () => fireInitiateCheckout()
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [trackingReady, fireInitiateCheckout])

  async function searchPostalCode() {
    if (digits(postalCode).length !== 8) {
      setPostalCodeAddress(null)
      setPostalCodeError('Digite os 8 números do CEP.')
      return
    }
    setSearchingPostalCode(true)
    setPostalCodeError(null)
    try {
      setPostalCodeAddress(await lookupPostalCode(postalCode))
    } catch (lookupError) {
      setPostalCodeAddress(null)
      setPostalCodeError(lookupError instanceof Error ? lookupError.message : 'CEP não encontrado.')
    } finally {
      setSearchingPostalCode(false)
    }
  }

  const bumpPrice = useMemo(() => {
    return orderBumps.reduce((sum, bump) => {
      if (bump.id && selectedBumpIds.has(bump.id) && bump.price) {
        return sum + Number(bump.price)
      }
      return sum
    }, 0)
  }, [orderBumps, selectedBumpIds])

  const subtotalAmount = amount + bumpPrice
  const couponDiscount = appliedCoupon?.discount ?? 0
  const totalAmount = Math.max(0, subtotalAmount - couponDiscount)

  async function applyCoupon(code: string, bumpIds: string[]) {
    if (!code.trim() || previewMode) return
    setApplyingCoupon(true)
    setCouponMessage(null)
    try {
      const res = await fetch('/api/checkout/coupon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan_id: planId, coupon_code: code, selected_order_bump_ids: bumpIds }),
      })
      const data = await res.json()
      if (data.valid) {
        setAppliedCoupon({ code: data.code, discount: Number(data.discount_amount) || 0 })
        setCouponMessage(`Cupom ${data.code} aplicado: -R$ ${money(Number(data.discount_amount) || 0)}`)
      } else {
        setAppliedCoupon(null)
        setCouponMessage(data.message || 'Cupom inválido ou expirado.')
      }
    } catch {
      setAppliedCoupon(null)
      setCouponMessage('Não foi possível validar o cupom agora.')
    } finally {
      setApplyingCoupon(false)
    }
  }

  // Link com cupom pré-aplicado (ex.: checkout?cupom=CEIA990, enviado no
  // WhatsApp para lead qualificado): lê da URL uma única vez, preenche o
  // campo e valida no servidor igual ao clique manual. Cupom inválido ou
  // expirado só mostra a mensagem do servidor; o checkout segue normal,
  // sem desconto e sem bloquear a compra.
  useEffect(() => {
    if (urlCouponAttempted.current || previewMode) return
    urlCouponAttempted.current = true
    const code = couponCodeFromSearch(window.location.search)
    if (!code) return
    // A URL é um sistema externo: sincronizar o campo uma única vez, na montagem.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCouponCode(code)
    void applyCoupon(code, [])
    // applyCoupon lê planId/previewMode do escopo; roda só na montagem.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Bumps mudaram com cupom aplicado: desconto incide sobre o subtotal,
  // então revalida no servidor para o total exibido continuar exato.
  function toggleBump(bumpId: string) {
    const next = new Set(selectedBumpIds)
    if (next.has(bumpId)) next.delete(bumpId)
    else next.add(bumpId)
    setSelectedBumpIds(next)
    if (appliedCoupon) void applyCoupon(appliedCoupon.code, Array.from(next))
  }

  const cycleMonths = billingCycle === 'QUARTERLY' ? 3 : billingCycle === 'SEMIANNUALLY' ? 6 : billingCycle === 'ANNUALLY' ? 12 : 1
  const maxInstallments = cycleMonths > 1 ? Math.min(cycleMonths, 12) : 1
  const showInstallments = recurring && cycleMonths > 1 && paymentMethod === 'credit_card'
  const installmentValue = showInstallments && installmentCount > 1 ? totalAmount / installmentCount : totalAmount

  // TODO(M9): This DOM manipulation is an anti-pattern. The totalAmount should
  // be lifted to the parent page via props/callback instead of mutating the DOM.
  useEffect(() => {
    const el = document.getElementById('checkout-total-amount')
    if (el) el.innerText = `R$ ${money(totalAmount)}`
  }, [totalAmount])

  const checkPixPayment = useCallback(async (showPendingMessage = false) => {
    if (!pixPaymentId || statusCheckInFlight.current) return

    statusCheckInFlight.current = true
    setCheckingPayment(true)

    try {
      const response = await fetch(`/api/checkout/status?order_id=${encodeURIComponent(pixPaymentId)}&customer_email=${encodeURIComponent(customerEmail)}`, {
        cache: 'no-store',
      })
      const data = await response.json()

      if (!response.ok) {
        if (showPendingMessage) setPaymentStatusMessage(data.error || 'Não foi possível verificar o pagamento agora.')
        return
      }

      if (data.paid) {
        setPaymentStatusMessage('Pagamento confirmado! Redirecionando...')
        await new Promise(r => setTimeout(r, 500))
        window.location.href = `/checkout/success?order_id=${pixPaymentId}`
        return
      }

      if (data.failed) {
        setPaymentStatusMessage('O pagamento não foi concluído. Gere uma nova cobrança ou escolha outra forma de pagamento.')
      } else if (showPendingMessage) {
        setPaymentStatusMessage('Pagamento ainda aguardando confirmação do Asaas.')
      }
    } catch {
      if (showPendingMessage) setPaymentStatusMessage('Falha ao consultar o pagamento. Tente novamente em instantes.')
    } finally {
      statusCheckInFlight.current = false
      setCheckingPayment(false)
    }
  }, [pixPaymentId, customerEmail])

  useEffect(() => {
    if (!pixPaymentId) return

    const initialCheck = window.setTimeout(() => void checkPixPayment(), 0)
    const interval = window.setInterval(() => void checkPixPayment(), 4000)
    return () => {
      window.clearTimeout(initialCheck)
      window.clearInterval(interval)
    }
  }, [checkPixPayment, pixPaymentId])

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (previewMode) {
      setError('Preview do checkout: nenhum pagamento será processado.')
      return
    }
    setLoading(true)
    setError(null)

    try {
      const body: Record<string, unknown> = {
        plan_id: planId,
        customer_name: customerName,
        customer_email: customerEmail,
        customer_document: customerDocument,
        customer_phone: customerPhone,
        add_order_bump: selectedBumpIds.size > 0,
        selected_order_bump_ids: Array.from(selectedBumpIds),
        coupon_code: appliedCoupon?.code || undefined,
        billing_type: paymentMethod === 'pix' ? 'PIX' : 'CREDIT_CARD',
        wa_checkout_ref: new URLSearchParams(window.location.search).get('wa_ref'),
        tracking_params: trackingParams,
        installment_count: showInstallments && installmentCount > 1 ? installmentCount : undefined,
      }

      if (paymentMethod === 'credit_card') {
        body.card = {
          holderName: cardHolderName || customerName,
          number: cardNumber,
          expiryMonth,
          expiryYear,
          ccv,
        }
        body.holder = {
          name: cardHolderName || customerName,
          email: customerEmail,
          cpfCnpj: customerDocument,
          postalCode,
          addressNumber,
          addressComplement,
          mobilePhone: customerPhone,
        }
      }

      const res = await fetch('/api/checkout/asaas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      const data = await res.json()

      if (!res.ok) {
        setError(data.error || 'Erro ao processar pagamento.')
        return
      }

      // AddPaymentInfo: Pix gerado ou cartão submetido (pedido criado).
      // event_id determinístico por pedido = dedup browser x CAPI e anti-retry.
      if (data.order_id && !previewMode) {
        fireInitiateCheckout()
        const apiEventId = `api_${data.order_id}`
        if (window.fbq) {
          const apiParams: Record<string, unknown> = { currency: 'BRL', value: totalAmount }
          if (productId) {
            apiParams.content_ids = [productId]
            apiParams.content_type = 'product'
          }
          window.fbq('track', 'AddPaymentInfo', apiParams, { eventID: apiEventId })
        }
        fetch('/api/checkout/funnel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          keepalive: true,
          body: JSON.stringify({
            plan_id: planId,
            event_name: 'add_payment_info',
            event_id: apiEventId,
            tracking_params: trackingParams,
            session_id: trackingParams?.fl_sid || null,
            value: totalAmount,
            customer_email: customerEmail || undefined,
            customer_phone: customerPhone || undefined,
            customer_name: customerName || undefined,
            external_id: trackingParams?._fl_uid || undefined,
          }),
        }).catch(() => {})
      }

      if (paymentMethod === 'pix') {
        const qrCode = data.pixQrCode || null
        const invoiceUrl = data.invoice_url || null

        setPixQrCode(qrCode)
        setPixKey(data.pixKey || null)
        setPixPaymentId(data.order_id || null)
        setPixInvoiceUrl(invoiceUrl)
        if (!qrCode && !invoiceUrl) {
          setError('A cobrança Pix foi criada, mas o QR Code ainda não ficou disponível. Tente novamente em instantes.')
        }
        setLoading(false)
        return
      }

      if (!data.success) {
        setError(data.error || 'Pagamento não aprovado. Confira os dados e tente novamente.')
        return
      }

      window.location.href = `/checkout/success?order_id=${data.order_id}`
    } catch {
      setError('Erro de conexao. Verifique sua internet e tente novamente.')
    } finally {
      if (paymentMethod === 'credit_card') {
        setCardNumber('')
        setExpiryMonth('')
        setExpiryYear('')
        setCcv('')
      }
      setLoading(false)
    }
  }

  const inputClass =
    'w-full bg-card border border-border rounded-xl py-3.5 pl-11 pr-4 text-base text-foreground placeholder:text-muted focus:ring-2 transition-all outline-none'
  const plainInputClass =
    'w-full bg-card border border-border rounded-xl py-3.5 px-4 text-base text-foreground placeholder:text-muted focus:ring-2 outline-none'
  const focusStyle = {
    '--tw-ring-color': `${primaryColor}26`,
  } as React.CSSProperties

  if (pixQrCode) {
    return (
      <div className="space-y-6 text-center">
        <div className="rounded-2xl bg-background p-6">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full" style={{ backgroundColor: `${primaryColor}15` }}>
            <QrCode className="h-7 w-7" style={{ color: primaryColor }} />
          </div>
          <h3 className="text-lg font-black text-foreground">Pagamento via PIX</h3>
          <p className="mt-1 text-sm text-muted">Escaneie o QR Code abaixo com o app do seu banco para pagar.</p>
        </div>

        <div className="flex justify-center">
          <img src={`data:image/png;base64,${pixQrCode}`} alt="PIX QR Code" className="h-64 w-64 rounded-2xl border border-border" />
        </div>

        {pixKey && (
          <div className="rounded-2xl border border-border bg-background p-4">
            <p className="mb-2 text-xs font-semibold text-muted">Ou copie o codigo PIX:</p>
            <div className="flex gap-2">
              <input readOnly value={pixKey} className="flex-1 rounded-xl border border-border bg-card px-4 py-3 text-xs text-foreground" />
              <button
                onClick={() => { void navigator.clipboard.writeText(pixKey); setPixCopied(true); window.setTimeout(() => setPixCopied(false), 2500) }}
                className="rounded-xl px-4 py-3 text-sm font-bold text-white transition"
                style={{ backgroundColor: primaryColor }}
              >
                {pixCopied ? 'Copiado!' : 'Copiar'}
              </button>
            </div>
          </div>
        )}

        <p className="text-sm text-muted">
          Após o pagamento, a confirmação pode levar alguns segundos.
        </p>

        {paymentStatusMessage && (
          <p className="rounded-xl border border-border bg-background px-4 py-3 text-sm font-medium text-foreground">
            {paymentStatusMessage}
          </p>
        )}

        <button
          type="button"
          onClick={() => void checkPixPayment(true)}
          disabled={checkingPayment}
          className="inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-bold text-white transition"
          style={{ backgroundColor: primaryColor }}
        >
          {checkingPayment ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
          {checkingPayment ? 'Verificando...' : 'Ja paguei'}
        </button>
      </div>
    )
  }

  if (pixPaymentId) {
    return (
      <div className="space-y-6 text-center">
        <div className="rounded-2xl bg-background p-6">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full" style={{ backgroundColor: `${primaryColor}15` }}>
            <QrCode className="h-7 w-7" style={{ color: primaryColor }} />
          </div>
          <h3 className="text-lg font-black text-foreground">Pagamento via PIX</h3>
          <p className="mt-1 text-sm text-muted">Pedido criado com sucesso! Finalize o pagamento no ambiente do Asaas.</p>
        </div>

        {pixInvoiceUrl ? (
          <a
            href={pixInvoiceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-bold text-white transition"
            style={{ backgroundColor: primaryColor }}
          >
            Pagar no Asaas
            <ArrowRight className="h-4 w-4" />
          </a>
        ) : (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
            O QR Code ainda não ficou disponível. Aguarde alguns instantes antes de tentar novamente.
          </p>
        )}
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} autoComplete="on" className="space-y-6">
      {/* Payment method toggle */}
      <div className="flex gap-2 rounded-2xl border border-border bg-background p-1.5">
        <button
          type="button"
          disabled={recurring}
          className={`flex flex-1 items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold transition ${
            recurring ? 'cursor-not-allowed opacity-40' : paymentMethod === 'pix' ? 'bg-card text-foreground shadow-sm' : 'text-muted hover:text-foreground'
          }`}
          onClick={() => { if (!recurring) setPaymentMethod('pix') }}
        >
          <QrCode className="h-4 w-4" />
          PIX
        </button>
        <button
          type="button"
          className={`flex flex-1 items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold transition ${
            paymentMethod === 'credit_card' ? 'bg-card text-foreground shadow-sm' : 'text-muted hover:text-foreground'
          }`}
          onClick={() => setPaymentMethod('credit_card')}
        >
          <CreditCard className="h-4 w-4" />
          Cartão
        </button>
      </div>

      {recurring && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-700">
          {cycleMonths > 1
            ? `Para assinaturas ${billingCycle === 'QUARTERLY' ? 'trimestrais' : billingCycle === 'SEMIANNUALLY' ? 'semestrais' : 'anuais'}, o pagamento via PIX requer o Pix Automático, que ainda não está disponível. Utilize cartão de crédito para assinar.`
            : 'Para assinaturas mensais, o pagamento via PIX requer o Pix Automático, que ainda não está disponível. Utilize cartão de crédito para assinar.'}
        </div>
      )}

      <div className="space-y-4">
        <div>
          <label htmlFor="customer_name" className="mb-2 block text-sm font-semibold text-foreground">
            Nome completo
          </label>
          <div className="relative">
            <UserIcon className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
            <input
              id="customer_name"
              name="name"
              autoComplete="name"
              required
              value={customerName}
              onChange={e => {
                setCustomerName(e.target.value)
                if (!cardHolderName) setCardHolderName(e.target.value)
              }}
              placeholder="Seu nome completo"
              className={inputClass}
              style={focusStyle}
            />
          </div>
        </div>

        <div>
          <label htmlFor="customer_email" className="mb-2 block text-sm font-semibold text-foreground">
            E-mail
          </label>
          <div className="relative">
            <Mail className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
            <input
              id="customer_email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={customerEmail}
              onChange={e => setCustomerEmail(e.target.value)}
              placeholder="seu@email.com"
              className={inputClass}
              style={focusStyle}
            />
          </div>
        </div>

        <p className="-mt-2 text-xs text-muted">É neste e-mail que você recebe o acesso após a confirmação do pagamento.</p>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="customer_document" className="mb-2 block text-sm font-semibold text-foreground">
              CPF/CNPJ
            </label>
            <div className="relative">
              <ShieldCheck className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
              <input
                id="customer_document"
                required
                value={customerDocument}
                onChange={e => setCustomerDocument(formatCpfCnpj(e.target.value))}
                inputMode="numeric"
                maxLength={18}
                placeholder="000.000.000-00"
                className={inputClass}
                style={focusStyle}
              />
            </div>
          </div>

          <div>
            <label htmlFor="customer_phone" className="mb-2 block text-sm font-semibold text-foreground">
              Celular{paymentMethod === 'pix' && !recurring ? ' (opcional)' : ''}
            </label>
            <div className="relative">
              <Phone className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
              <input
                id="customer_phone"
                name="tel"
                type="tel"
                autoComplete="tel"
                required={paymentMethod === 'credit_card' || recurring}
                value={customerPhone}
                onChange={e => setCustomerPhone(formatPhone(e.target.value))}
                inputMode="tel"
                maxLength={15}
                placeholder="(11) 99999-9999"
                className={inputClass}
                style={focusStyle}
              />
            </div>
          </div>
        </div>
      </div>

      {orderBumps.length > 0 && orderBumps.map((bump) => {
        if (!bump.active || !bump.price) return null
        const isSelected = bump.id ? selectedBumpIds.has(bump.id) : false
        return (
          <button
            key={bump.id || bump.title}
            type="button"
            className="w-full rounded-2xl border-2 p-4 text-left transition-all"
            style={{
              backgroundColor: isSelected ? `${primaryColor}10` : '#f8fafc',
              borderColor: isSelected ? primaryColor : '#e2e8f0',
              borderStyle: isSelected ? 'solid' : 'dashed',
            }}
            onClick={() => {
              if (!bump.id) return
              toggleBump(bump.id)
            }}
          >
            <div className="flex gap-3">
              <div
                className="mt-1 flex h-5 w-5 items-center justify-center rounded border"
                style={{
                  backgroundColor: isSelected ? primaryColor : '#ffffff',
                  borderColor: isSelected ? primaryColor : '#cbd5e1',
                }}
              >
                {isSelected && <span className="text-xs font-bold text-white">✓</span>}
              </div>
              {bump.imageUrl && (
                <img src={bump.imageUrl} alt={bump.title || 'Order bump'} className="h-16 w-16 rounded-lg border border-border object-cover" />
              )}
              <div className="flex-1">
                <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-red-700">
                  Oferta especial
                </span>
                <h4 className="mt-2 font-bold leading-tight text-foreground">{bump.title || 'Adicionar ao pedido'}</h4>
                <p className="mt-1 text-sm text-muted">{bump.description}</p>
                <div className="mt-2 flex items-center gap-2">
                  <p className="font-bold" style={{ color: primaryColor }}>
                    R$ {money(Number(bump.price))}
                  </p>
                  {bump.originalPrice && bump.originalPrice > bump.price && (
                    <span className="text-sm text-muted line-through">
                      R$ {money(bump.originalPrice)}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </button>
        )
      })}

      {paymentMethod === 'credit_card' && (
        <div className="space-y-4 rounded-2xl border border-border bg-background p-5">
          <div className="flex items-center gap-2 font-bold text-foreground">
            <CreditCard className="h-5 w-5" style={{ color: primaryColor }} />
            Cartão de crédito
          </div>

          <div>
            <label htmlFor="card_holder" className="mb-2 block text-sm font-semibold text-foreground">
              Nome impresso no cartão
            </label>
            <input
              id="card_holder"
              required
              value={cardHolderName}
              onChange={e => setCardHolderName(e.target.value)}
              placeholder="Como aparece no cartão"
              className={plainInputClass}
              style={focusStyle}
            />
          </div>

          <div>
            <label htmlFor="card_number" className="mb-2 block text-sm font-semibold text-foreground">
              Número do cartão
            </label>
            <input
              id="card_number"
              required
              inputMode="numeric"
              autoComplete="off"
              value={cardNumber}
              onChange={e => setCardNumber(formatCardNumber(e.target.value))}
              maxLength={23}
              placeholder="0000 0000 0000 0000"
              className={plainInputClass}
              style={focusStyle}
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <input required inputMode="numeric" autoComplete="off" value={expiryMonth} onChange={e => setExpiryMonth(digits(e.target.value).slice(0, 2))} placeholder="MM" className={plainInputClass} style={focusStyle} />
            <input required inputMode="numeric" autoComplete="off" value={expiryYear} onChange={e => setExpiryYear(digits(e.target.value).slice(0, 4))} placeholder="AAAA" className={plainInputClass} style={focusStyle} />
            <input required inputMode="numeric" autoComplete="off" value={ccv} onChange={e => setCcv(digits(e.target.value).slice(0, 4))} placeholder="CVV" className={plainInputClass} style={focusStyle} />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="postal_code" className="mb-2 block text-sm font-semibold text-foreground">
                CEP do titular
              </label>
              <div className="relative">
                <MapPin className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
                <input
                  id="postal_code"
                  required
                  inputMode="numeric"
                  autoComplete="postal-code"
                  minLength={9}
                  maxLength={9}
                  value={postalCode}
                  onChange={e => {
                    setPostalCode(formatPostalCode(e.target.value))
                    setPostalCodeAddress(null)
                    setPostalCodeError(null)
                  }}
                  onBlur={() => {
                    if (digits(postalCode).length === 8 && !postalCodeAddress) void searchPostalCode()
                  }}
                  placeholder="00000-000"
                  className={`${inputClass} pr-12`}
                  style={focusStyle}
                />
                <button type="button" aria-label="Buscar CEP" onClick={() => void searchPostalCode()} disabled={searchingPostalCode || digits(postalCode).length !== 8} className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted transition hover:bg-surface hover:text-foreground disabled:opacity-40">
                  {searchingPostalCode ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                </button>
              </div>
              {postalCodeError && <p className="mt-2 text-xs font-medium text-red-600">{postalCodeError}</p>}
            </div>
            <div>
              <label htmlFor="address_number" className="mb-2 block text-sm font-semibold text-foreground">
                Número
              </label>
              <input id="address_number" required inputMode="numeric" maxLength={10} value={addressNumber} onChange={e => setAddressNumber(digits(e.target.value).slice(0, 10))} placeholder="123" className={plainInputClass} style={focusStyle} />
            </div>
          </div>

          {postalCodeAddress && (
            <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{[postalCodeAddress.street, postalCodeAddress.neighborhood, `${postalCodeAddress.city} - ${postalCodeAddress.state}`].filter(Boolean).join(', ')}</span>
            </div>
          )}

          <input value={addressComplement} onChange={e => setAddressComplement(e.target.value)} placeholder="Complemento (opcional)" className={plainInputClass} style={focusStyle} />

          {showInstallments && (
            <div className="rounded-xl border border-border bg-background p-4">
              <label className="mb-2 block text-xs font-bold uppercase tracking-wide text-muted">
                Parcelamento no cartão
              </label>
              <div className="relative">
                <select
                  value={installmentCount}
                  onChange={e => setInstallmentCount(Number(e.target.value))}
                  className="h-12 w-full appearance-none rounded-xl border border-border bg-card px-4 pr-10 text-sm font-semibold text-foreground outline-none transition focus:ring-2 focus:ring-orange-500/20"
                >
                  {Array.from({ length: maxInstallments }, (_, i) => i + 1).map(count => {
                    const value = totalAmount / count
                    return (
                      <option key={count} value={count}>
                        {count}x de R$ {money(value)}{count === 1 ? ' (a vista)' : ''}
                      </option>
                    )
                  })}
                </select>
                <div className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted">
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
                  </svg>
                </div>
              </div>
              <p className="mt-2 text-[11px] text-muted">
                {installmentCount === 1
                  ? `Pagamento a vista de R$ ${money(totalAmount)}`
                  : `${installmentCount}x de R$ ${money(installmentValue)} = R$ ${money(totalAmount)} sem juros`}
              </p>
            </div>
          )}
        </div>
      )}

      {paymentMethod === 'pix' && (
        <div className="rounded-2xl border border-border bg-background p-5">
          <div className="flex items-center gap-2 font-bold text-foreground">
            <QrCode className="h-5 w-5" style={{ color: primaryColor }} />
            Pagamento via PIX
          </div>
          <p className="mt-2 text-sm leading-6 text-muted">
            Após finalizar, um QR Code PIX será gerado para você pagar diretamente pelo app do seu banco. A confirmação é instantânea.
          </p>
        </div>
      )}

      {!recurring && (
        <div className="rounded-2xl border border-border bg-background p-5">
          <label htmlFor="coupon_code" className="mb-2 block text-sm font-semibold text-foreground">
            Cupom de desconto
          </label>
          <div className="flex gap-2">
            <input
              id="coupon_code"
              value={couponCode}
              onChange={e => setCouponCode(e.target.value.toUpperCase())}
              placeholder="Digite o código"
              maxLength={40}
              autoComplete="off"
              className={`${plainInputClass} flex-1 uppercase`}
              style={focusStyle}
            />
            <button
              type="button"
              disabled={applyingCoupon || !couponCode.trim()}
              onClick={() => void applyCoupon(couponCode, Array.from(selectedBumpIds))}
              className="shrink-0 rounded-xl border border-border px-4 text-sm font-bold text-foreground transition hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
            >
              {applyingCoupon ? 'Aplicando...' : 'Aplicar'}
            </button>
          </div>
          {couponMessage && (
            <p role="status" className={`mt-2 text-xs font-medium ${appliedCoupon ? 'text-emerald-700' : 'text-red-600'}`}>
              {couponMessage}
            </p>
          )}
          {appliedCoupon && (
            <div className="mt-3 space-y-1 text-sm">
              <div className="flex justify-between text-muted">
                <span>Subtotal</span>
                <span>R$ {money(subtotalAmount)}</span>
              </div>
              <div className="flex justify-between font-medium text-emerald-700">
                <span>Desconto ({appliedCoupon.code})</span>
                <span>-R$ {money(couponDiscount)}</span>
              </div>
              <div className="flex justify-between font-bold text-foreground">
                <span>Total</span>
                <span>R$ {money(totalAmount)}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={loading}
        style={{ backgroundColor: primaryColor }}
        className="flex w-full items-center justify-center gap-2 rounded-xl px-6 py-4 text-lg font-bold text-white shadow-lg transition-all disabled:cursor-not-allowed disabled:opacity-50"
      >
        {loading ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin" />
            Processando...
          </>
        ) : (
          <>
            <Lock className="h-5 w-5" />
            {paymentMethod === 'pix' ? `Gerar QR Code PIX · R$ ${money(totalAmount)}` : showInstallments && installmentCount > 1
              ? `Finalizar compra ${installmentCount}x R$ ${money(installmentValue)}`
              : `Finalizar compra R$ ${money(totalAmount)}`}
          </>
        )}
      </button>

      <p className="text-center text-xs text-muted">
        {paymentMethod === 'pix' ? 'Pagamento seguro processado pela Asaas. Acesso enviado para o seu e-mail após a confirmação.' : 'Pagamento processado pela Asaas. Os dados do cartão não são enviados para a Flowyn.'}
      </p>

      {guaranteeText && (
        <p className="flex items-start justify-center gap-1.5 text-center text-xs font-semibold text-muted">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{guaranteeText}</span>
        </p>
      )}
    </form>
  )
}
