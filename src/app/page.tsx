import { redirect } from 'next/navigation'
import { createClient } from '@/utils/supabase/server'
import HeroSection from '@/components/landing/HeroSection'
import ProblemSection from '@/components/landing/ProblemSection'
import FeaturesSection from '@/components/landing/FeaturesSection'
import TrackingSection from '@/components/landing/TrackingSection'
import RecursosSection from '@/components/landing/RecursosSection'
import PricingSection from '@/components/landing/PricingSection'
import FaqSection from '@/components/landing/FaqSection'
import CtaSection from '@/components/landing/CtaSection'
import Footer from '@/components/landing/Footer'
import ChatWidget from '@/components/landing/ChatWidget'
import AuthLinkErrorRedirect from '@/components/AuthLinkErrorRedirect'

export default async function Home(props: {
  searchParams: Promise<{ error?: string; error_code?: string; code?: string }>
}) {
  const searchParams = await props.searchParams

  // Link de recuperação rejeitado pelo Supabase (expirado ou já usado):
  // ele redireciona para a raiz com error_code=otp_expired. Em vez de cair
  // mudo na landing/login, manda para pedir um novo link.
  if (searchParams.error_code === 'otp_expired' || searchParams.error === 'access_denied') {
    redirect(`/forgot-password?error=${encodeURIComponent('Link expirado ou já usado. Peça um novo link de recuperação.')}`)
  }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (user) redirect('/dashboard')

  // Link de recuperação válido, mas o redirectTo não está na allowlist do
  // Supabase: ele devolve o code para a Site URL (raiz) em vez de
  // /auth/callback?next=/reset-password. Sem sessão ativa, encaminha o
  // code ao callback para trocar por sessão e cair na redefinição.
  // Não há OAuth no app e o cadastro define emailRedirectTo próprio para
  // o callback, então code na raiz sem sessão é tratado como recuperação.
  if (searchParams.code) {
    redirect(`/auth/callback?code=${encodeURIComponent(searchParams.code)}&next=/reset-password`)
  }

  return (
    <main>
      <AuthLinkErrorRedirect />
      <HeroSection />
      <ProblemSection />
      <FeaturesSection />
      <TrackingSection />
      <RecursosSection />
      <PricingSection />
      <FaqSection />
      <CtaSection />
      <Footer />
      <ChatWidget />
    </main>
  )
}
