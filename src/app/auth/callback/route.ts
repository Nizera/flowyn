import { NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { isSafeRedirectPath } from '@/lib/validation'
import { getAppUrl } from '@/lib/app-url'

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const code = searchParams.get('code')
  const next = searchParams.get('next') ?? '/login?success=email_confirmed'
  const safeNext = isSafeRedirectPath(next) ? next : '/login?success=email_confirmed'
  const appUrl = getAppUrl()

  if (code) {
    const cookieStore = await cookies()

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll()
          },
          setAll(cookiesToSet) {
            try {
              cookiesToSet.forEach(({ name, value, options }) =>
                cookieStore.set(name, value, options)
              )
            } catch {
              // Server Component — ignorar
            }
          },
        },
      }
    )

    const { error } = await supabase.auth.exchangeCodeForSession(code)

    if (!error) {
      return NextResponse.redirect(`${appUrl}${safeNext}`)
    }
  }

  // Link de recuperação expirado/já usado (ou callback de recuperação sem
  // código válido): volta para pedir um novo link, com mensagem clara,
  // em vez de cair no login sem explicação.
  const isRecovery = safeNext.startsWith('/reset-password')
  if (
    searchParams.get('error_code') === 'otp_expired' ||
    searchParams.get('error') === 'access_denied' ||
    isRecovery
  ) {
    return NextResponse.redirect(
      `${appUrl}/forgot-password?error=${encodeURIComponent('Link expirado ou já usado. Peça um novo link de recuperação.')}`
    )
  }

  return NextResponse.redirect(
    `${appUrl}/login?error=${encodeURIComponent('Link inválido ou expirado')}`
  )
}
