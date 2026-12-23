import { createServerClient } from '@supabase/ssr'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

const publicRoutes = new Set([
  '/', '/login', '/register', '/forgot-password', '/reset-password',
  '/auth/callback', '/auth/recovery', '/checkout/success', '/accept-invite',
  '/terms', '/privacy', '/contato', '/sitemap.xml',
])

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl

  if (publicRoutes.has(pathname)) return NextResponse.next()
  if (pathname.startsWith('/_next/')) return NextResponse.next()
  if (pathname.startsWith('/brand/')) return NextResponse.next()
  // Ícones/imagem OG gerados (convenções do Next) e manifest precisam ser
  // públicos: prévia de link e PWA buscam sem sessão.
  if (['/manifest.json', '/opengraph-image', '/twitter-image', '/icon', '/apple-icon', '/favicon.ico'].includes(pathname)) return NextResponse.next()
  if (pathname.startsWith('/checkout/')) return NextResponse.next()
  if (pathname.startsWith('/webhook/')) return NextResponse.next()
  if (pathname === '/api/wa/evolution/webhook' && req.method === 'POST') return NextResponse.next()
  // External WhatsApp sales agent Pix endpoint; protected by WA_AGENT_SECRET in the route.
  if (pathname === '/api/wa/agent/pix') return NextResponse.next()
  if (pathname.startsWith('/api/checkout/') || pathname.startsWith('/api/webhooks/') || pathname.startsWith('/api/cron/') || pathname.startsWith('/api/admin/') || pathname.startsWith('/api/meta-ads/webhook') || pathname.startsWith('/api/meta-ads/data-deletion') || pathname === '/api/contact' || pathname === '/api/chat' || pathname === '/api/sentry' || pathname === '/api/wa/webhook') return NextResponse.next()
  // Cross-domain tracker: /t/[token].js (serve tracker.js), /r/[token] (redirect com UTMs)
  // e /api/tr/track (beacon endpoint). São públicos - visitantes anônimos.
  if (pathname.startsWith('/t/') && pathname.endsWith('.js')) return NextResponse.next()
  if (pathname.startsWith('/r/')) return NextResponse.next()
  if (pathname === '/api/tr/track') return NextResponse.next()
  if (pathname === '/api/producer-script') return NextResponse.next()

  let supabaseResponse = NextResponse.next({ request: req })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            req.cookies.set(name, value)
          )
          supabaseResponse = NextResponse.next({ request: req })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  if (!user) {
    const url = req.nextUrl.clone()
    url.pathname = '/login'
    url.searchParams.set('redirect', pathname + req.nextUrl.search)
    return NextResponse.redirect(url)
  }

  // RBAC: restrict /dashboard/* to producer and admin roles only
  if (pathname.startsWith('/dashboard')) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle()

    if (profile?.role !== 'producer' && profile?.role !== 'admin') {
      const url = req.nextUrl.clone()
      url.pathname = '/'
      return NextResponse.redirect(url)
    }
  }

  return supabaseResponse
}

export const config = {
  matcher: '/((?!_next/static|_next/image|favicon.ico).*)',
}
