import { redirect } from 'next/navigation'
import Link from 'next/link'
import { BookOpen, Building2, CreditCard, Palette, ShoppingBag, Tag, Users } from 'lucide-react'
import { createClient } from '@/utils/supabase/server'
import { createAdminClient } from '@/utils/supabase/admin'
import { CouponManager, type CouponRow } from './CouponManager'
import { createCoupon, updateCoupon, deleteCoupon } from './actions'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ id: string }> }

export default async function CouponsPage({ params }: Props) {
  const { id: productId } = await params
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: product } = await supabase
    .from('products')
    .select('id, name')
    .eq('id', productId)
    .eq('owner_id', user.id)
    .single()

  if (!product) redirect('/dashboard/products')

  const { data: coupons, error: couponsError } = await supabase
    .from('product_coupons')
    .select('id, code, discount_type, discount_value, plan_ids, expires_at, max_uses, is_active, created_at')
    .eq('product_id', productId)
    .eq('owner_id', user.id)
    .order('created_at', { ascending: false })

  // Usos confirmados vêm das reservas (tabela sem acesso do usuário final);
  // leitura pelo admin já escopada aos cupons deste produto/dono.
  const confirmedUses = new Map<string, number>()
  if (!couponsError && coupons && coupons.length > 0) {
    const admin = createAdminClient()
    const { data: reservations } = await admin
      .from('coupon_reservations')
      .select('coupon_id')
      .in('coupon_id', coupons.map(c => c.id))
      .eq('status', 'confirmed')
    for (const row of reservations ?? []) {
      confirmedUses.set(row.coupon_id, (confirmedUses.get(row.coupon_id) ?? 0) + 1)
    }
  }

  const { data: plans } = await supabase
    .from('plans')
    .select('id, name, price, billing_type')
    .eq('product_id', productId)
    .order('price', { ascending: true })

  const rows: CouponRow[] = (coupons ?? []).map(coupon => ({
    ...coupon,
    discount_value: Number(coupon.discount_value),
    confirmed_uses: confirmedUses.get(coupon.id) ?? 0,
  }))

  return (
    <section className="overflow-hidden rounded-[10px] bg-card px-4 py-4 sm:px-8 sm:py-8 shadow-[0_1px_0_rgba(15,23,42,0.04)]">
      <ProductTabs productId={productId} active="coupons" />

      <CouponManager
        coupons={rows}
        plans={plans ?? []}
        productId={productId}
        unavailable={Boolean(couponsError)}
        createCoupon={createCoupon}
        updateCoupon={updateCoupon}
        deleteCoupon={deleteCoupon}
      />
    </section>
  )
}

function ProductTabs({ productId, active }: { productId: string; active: string }) {
  const tabs = [
    { href: `/dashboard/products/${productId}`, label: 'Detalhes', icon: Building2, key: 'details' },
    { href: `/dashboard/products/${productId}/plans`, label: 'Planos', icon: CreditCard, key: 'plans' },
    { href: `/dashboard/products/${productId}/content`, label: 'Conteudo', icon: BookOpen, key: 'content' },
    { href: `/dashboard/products/${productId}/journey`, label: 'Mentoria', icon: Users, key: 'journey' },
    { href: `/dashboard/products/${productId}/checkout-editor`, label: 'Checkout', icon: Palette, key: 'checkout' },
    { href: `/dashboard/products/${productId}/order-bumps`, label: 'Order Bumps', icon: ShoppingBag, key: 'order-bumps' },
    { href: `/dashboard/products/${productId}/coupons`, label: 'Cupons', icon: Tag, key: 'coupons' },
  ]
  return (
    <div className="mt-8 flex gap-2 overflow-x-auto border-b border-border">
      {tabs.map(tab => {
        const Icon = tab.icon
        const isActive = tab.key === active
        return (
          <Link key={tab.key} href={tab.href} className={`flex shrink-0 items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold transition ${isActive ? 'border-orange-500 text-orange-600' : 'border-transparent text-muted hover:text-foreground'}`}>
            <Icon className="h-4 w-4" />
            {tab.label}
          </Link>
        )
      })}
    </div>
  )
}
