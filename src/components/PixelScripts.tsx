'use client'

import Script from 'next/script'
import { useEffect, useMemo } from 'react'
import { isValidPixelId } from '@/lib/pixel-id-validation'

interface PixelConfig {
  platform: 'meta' | 'google' | 'tiktok'
  pixel_id: string
}

interface Props {
  pixels: PixelConfig[]
  planId?: string
  productId?: string
  value?: number
}

type FbqFunction = (event: string, ...args: unknown[]) => void
type GtagFunction = (...args: unknown[]) => void
interface TiktokTtq {
  track: (event: string, payload?: Record<string, unknown>) => void
  load: (id: string) => void
  page: () => void
}

declare global {
  interface Window {
    fbq?: FbqFunction
    gtag?: GtagFunction
    ttq?: TiktokTtq
    dataLayer?: unknown[]
  }
}

export function PixelScripts({ pixels, planId, productId, value }: Props) {
  // CORREÇÃO W1 (auditoria tracking): valida cada pixel_id contra um regex estrito
  // antes de injetar em strings de JS. IDs inválidos são descartados silenciosamente
  // para não quebrar o carregamento de pixels válidos na mesma página.
  // CORREÇÃO W2 (auditoria tracking): useMemo para estabilizar as referências de
  // array e evitar que o useEffect re-rode a cada render do parent.
  const metaPixels = useMemo(
    () => pixels.filter(p => p.platform === 'meta' && isValidPixelId('meta', p.pixel_id)),
    [pixels]
  )
  const googlePixels = useMemo(
    () => pixels.filter(p => p.platform === 'google' && isValidPixelId('google', p.pixel_id)),
    [pixels]
  )
  const tiktokPixels = useMemo(
    () => pixels.filter(p => p.platform === 'tiktok' && isValidPixelId('tiktok', p.pixel_id)),
    [pixels]
  )

  // Memoize a string signature to detect actual changes (arrays come from props
  // with new refs every render even when contents are identical).
  const metaSig = useMemo(() => metaPixels.map(p => p.pixel_id).join(','), [metaPixels])
  const googleSig = useMemo(() => googlePixels.map(p => p.pixel_id).join(','), [googlePixels])
  const tiktokSig = useMemo(() => tiktokPixels.map(p => p.pixel_id).join(','), [tiktokPixels])

  // Fire PageView on mount and register global purchase handler
  useEffect(() => {
    // Garante o stub do fbq ANTES do init: o <Script afterInteractive> abaixo
    // pode ainda não ter executado quando este efeito roda (corrida de
    // hidratação). Sem o stub, window.fbq! lançava TypeError, o efeito morria
    // sem retry e o pixel nunca inicializava no checkout — o Pixel Helper não
    // via pixel nenhum, embora o CAPI pudesse registrar em outras visitas.
    // Com o stub criado aqui, init/trackSingle entram na fila e o fbevents.js
    // processa ao carregar; o Script abaixo vira no-op (if (f.fbq) return).
    if (metaPixels.length > 0 && !window.fbq) {
      const fbqStub = function (...args: unknown[]) {
        const self = fbqStub as unknown as {
          callMethod?: (...a: unknown[]) => void
          queue: unknown[]
        }
        if (self.callMethod) self.callMethod(...args)
        else self.queue.push(args)
      } as unknown as FbqFunction & { queue: unknown[]; loaded: boolean; version: string; push: unknown }
      fbqStub.queue = []
      fbqStub.loaded = true
      fbqStub.version = '2.0'
      fbqStub.push = fbqStub
      window.fbq = fbqStub
      const script = document.createElement('script')
      script.async = true
      script.src = 'https://connect.facebook.net/en_US/fbevents.js'
      const first = document.getElementsByTagName('script')[0]
      first?.parentNode?.insertBefore(script, first)
    }

    // Meta PageView — gera event_id para dedup com CAPI server-side
    metaPixels.forEach(p => {
      window.fbq!('init', p.pixel_id)
      const pageViewId = `pv_${crypto.randomUUID()}`
      const pageViewParams: Record<string, unknown> = {}
      if (productId) {
        pageViewParams.content_ids = [productId]
        pageViewParams.content_type = 'product'
      }
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        pageViewParams.value = value
        pageViewParams.currency = 'BRL'
      }
      window.fbq!('trackSingle', p.pixel_id, 'PageView', pageViewParams, { eventID: pageViewId })

      // Lê tracking params de URL/cookies para attribuição no funnel
      const urlParams = new URLSearchParams(window.location.search)
      const trackingParams: Record<string, string> = {}
      const knownKeys = [
        'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
        'src', 'sck', 'gclid', 'fbclid', 'ttclid', 'campaign_id', 'adset_id', 'ad_id',
        // Identidade repassada pela landing externa na URL do checkout
        '_fbp', '_fbc', '_fl_uid',
      ]
      for (const k of knownKeys) {
        const v = urlParams.get(k)
        if (v) trackingParams[k] = v
      }
      // Cookies _fbp/_fbc/_fl_uid como fallback (a URL da landing tem prioridade)
      try {
        for (const c of document.cookie.split('; ')) {
          const [k, v] = c.split('=', 2) as [string, string | undefined]
          if ((k === '_fbp' || k === '_fbc' || k === '_fl_uid') && v && !trackingParams[k]) {
            trackingParams[k] = v
          }
        }
      } catch {}

      // External ID persistente para Advanced Matching (~15% melhoria)
      const externalId = trackingParams._fl_uid || undefined

      // Envia ao backend para CAPI (com event_id para dedup + tracking_params para attribuição)
      try {
        fetch('/api/checkout/funnel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event_name: 'page_view',
            event_id: pageViewId,
            plan_id: planId,
            pixel_id: p.pixel_id,
            tracking_params: Object.keys(trackingParams).length > 0 ? trackingParams : undefined,
            session_id: urlParams.get('fl_sid') || undefined,
            external_id: externalId,
          }),
        }).catch(() => {})
      } catch {}
    })

    // Google page_view fires automatically via gtag config

    // TikTok ViewContent
    if (window.ttq) {
      tiktokPixels.forEach(p => {
        window.ttq!.load(p.pixel_id)
        window.ttq!.page()
      })
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metaSig, googleSig, tiktokSig])

  return (
    <>
      {/* ── META PIXEL ── */}
      {metaPixels.length > 0 && (
        <Script id="meta-pixel" strategy="afterInteractive">
          {`
            !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
            n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
            n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
            t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
            document,'script','https://connect.facebook.net/en_US/fbevents.js');
          `}
        </Script>
      )}

      {/* ── GOOGLE ADS ── */}
      {googlePixels.map(p => (
        <Script
          key={`gtag-${p.pixel_id}`}
          id={`gtag-${p.pixel_id}`}
          strategy="afterInteractive"
          src={`https://www.googletagmanager.com/gtag/js?id=${p.pixel_id}`}
        />
      ))}
      {googlePixels.length > 0 && (
        <Script id="google-gtag-init" strategy="afterInteractive">
          {`
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            window.gtag = gtag;
            gtag('js', new Date());
            ${googlePixels.map(p => `gtag('config','${p.pixel_id}');`).join('\n')}
          `}
        </Script>
      )}

      {/* ── TIKTOK PIXEL ── */}
      {tiktokPixels.length > 0 && (
        <Script id="tiktok-pixel" strategy="afterInteractive">
          {`
            !function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];
            ttq.methods=["page","track","identify","instances","debug","on","off","once",
            "ready","alias","group","enableCookie","disableCookie"];ttq.setAndDefer=function(t,e){
            t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};
            for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);
            ttq.instance=function(t){for(var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)
            ttq.setAndDefer(e,ttq.methods[n]);return e};ttq.load=function(e,n){var i="https://analytics.tiktok.com/i18n/pixel/events.js";
            ttq._i=ttq._i||{};ttq._i[e]=[];ttq._i[e]._u=i;ttq._t=ttq._t||{};ttq._t[e]=+new Date;
            ttq._o=ttq._o||{};ttq._o[e]=n||{};var o=document.createElement("script");
            o.type="text/javascript";o.async=!0;o.src=i+"?sdkid="+e+"&lib="+t;
            var a=document.getElementsByTagName("script")[0];a.parentNode.insertBefore(o,a)};
            ${tiktokPixels.map(p => `ttq.load('${p.pixel_id}'); ttq.page();`).join('\n')}
            }(window,document,'ttq');
          `}
        </Script>
      )}
    </>
  )
}
