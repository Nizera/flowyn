'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

// O Supabase também pode devolver o erro do link de recuperação no hash
// (#error=access_denied&error_code=otp_expired), que o servidor não enxerga.
// Se for esse o caso, manda para pedir um novo link com mensagem clara.
export default function AuthLinkErrorRedirect() {
  const router = useRouter()

  useEffect(() => {
    const hash = window.location.hash.replace(/^#/, '')
    if (!hash) return
    const params = new URLSearchParams(hash)
    if (params.get('error_code') === 'otp_expired' || params.get('error') === 'access_denied') {
      router.replace(`/forgot-password?error=${encodeURIComponent('Link expirado ou já usado. Peça um novo link de recuperação.')}`)
    }
  }, [router])

  return null
}
