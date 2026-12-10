import { NextResponse } from 'next/server'
import { createClient } from '@/utils/supabase/server'

// Status que compoem o Total Comissao (cancelled fica fora).
const TOTAL_STATUSES = new Set(['paid', 'split', 'pending', 'withdrawing'])

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id, referral_code, asaas_wallet_id')
    .eq('id', user.id)
    .maybeSingle()

  if (profileError) {
    return NextResponse.json({ error: 'Erro ao carregar indicações.' }, { status: 500 })
  }

  // Sem referral_code nao zera: indicados/comissoes existentes continuam
  // sendo buscados por referrer_id; so o codigo volta null.
  const [countResult, referralsResult] = await Promise.all([
    supabase
      .from('referrals')
      .select('id', { count: 'exact', head: true })
      .eq('referrer_id', user.id),
    supabase
      .from('referrals')
      .select('id, referred_id, referral_code, first_payment_at, created_at')
      .eq('referrer_id', user.id)
      .order('created_at', { ascending: false })
      .limit(200),
  ])

  if (countResult.error || referralsResult.error) {
    return NextResponse.json({ error: 'Erro ao carregar indicações.' }, { status: 500 })
  }

  // Comissoes via join por referrer_id, sem depender da lista (limitada)
  // de indicados. Pagina para nao truncar os totais.
  let totalCommission = 0
  let paidCommission = 0
  let pendingCommission = 0

  const PAGE_SIZE = 1000
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data: page, error } = await supabase
      .from('referral_commissions')
      .select('amount, status, referral:referrals!inner(referrer_id)')
      .eq('referral.referrer_id', user.id)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE_SIZE - 1)

    if (error) {
      return NextResponse.json({ error: 'Erro ao carregar indicações.' }, { status: 500 })
    }
    for (const c of page ?? []) {
      const amt = Number(c.amount) || 0
      if (TOTAL_STATUSES.has(c.status)) totalCommission += amt
      if (c.status === 'paid' || c.status === 'split') paidCommission += amt
      if (c.status === 'pending') pendingCommission += amt
    }
    if (!page || page.length < PAGE_SIZE) break
  }

  // Recentes para exibicao (mesmo join, sem depender da lista de indicados)
  const { data: recent, error: recentError } = await supabase
    .from('referral_commissions')
    .select('id, amount, status, created_at, paid_at, payment_id, referral:referrals!inner(referrer_id)')
    .eq('referral.referrer_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50)

  if (recentError) {
    return NextResponse.json({ error: 'Erro ao carregar indicações.' }, { status: 500 })
  }

  const commissions = (recent ?? []).map(({ referral: _referral, ...c }) => c)

  return NextResponse.json({
    code: profile?.referral_code ?? null,
    wallet_connected: !!profile?.asaas_wallet_id,
    stats: {
      total_referred: countResult.count ?? 0,
      total_commission: totalCommission,
      paid_commission: paidCommission,
      pending_commission: pendingCommission,
    },
    commissions,
    referrals: referralsResult.data ?? [],
  })
}
