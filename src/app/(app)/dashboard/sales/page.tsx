import { createClient } from '@/utils/supabase/server'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { CheckCircle2, Clock, MessageCircle, XCircle } from 'lucide-react'
import { isWhatsAppOrder } from '@/lib/wa-sales-marking'

type SalesOrderRow = {
  id: string
  amount: string | number | null
  status: string
  customer_name: string | null
  customer_email: string | null
  product: { name?: string } | null
  plan: { name?: string } | null
  wa_agent: string | null
  created_at: string
}

function currency(value: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value || 0)
}

export default async function SalesPage(props: { searchParams: Promise<{ origem?: string }> }) {
  const { origem } = await props.searchParams
  const onlyWhatsApp = origem === 'whatsapp'
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: myProducts } = await supabase
    .from('products')
    .select('id')
    .eq('owner_id', user.id)

  const productIds = myProducts?.map(p => p.id) || []
  let orders: SalesOrderRow[] = []

  if (productIds.length > 0) {
    const { data } = await supabase
      .from('orders')
      .select('id, amount, status, customer_name, customer_email, wa_agent:tracking_params->>wa_agent, created_at, product:products(name), plan:plans(name)')
      .in('product_id', productIds)
      .order('created_at', { ascending: false })

    orders = (data || []) as SalesOrderRow[]
  }

  const paidOrders = orders.filter(o => o.status === 'paid')
  const totalRevenue = paidOrders.reduce((acc, o) => acc + Number(o.amount), 0)
  const paidCount = paidOrders.length
  const pendingCount = orders.filter(o => o.status === 'pending').length
  const averageTicket = paidCount > 0 ? totalRevenue / paidCount : 0
  const visibleOrders = onlyWhatsApp ? orders.filter(o => isWhatsAppOrder({ wa_agent: o.wa_agent })) : orders

  return (
    <section className="overflow-hidden rounded-[10px] bg-card px-4 py-4 sm:px-8 sm:py-8 shadow-[0_1px_0_rgba(15,23,42,0.04)]">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-2xl font-semibold text-foreground">Minhas vendas</h2>
          <p className="mt-2 text-sm text-muted">Acompanhe transacoes, status e valores recebidos.</p>
        </div>
      </div>

      <div className="mt-10 border-y border-border">
        <RowTitle title="Resumo" description="Indicadores principais." />
        <div className="grid gap-6 py-6 md:grid-cols-4">
          <Summary label="Faturamento" value={currency(totalRevenue)} />
          <Summary label="Ticket medio" value={currency(averageTicket)} />
          <Summary label="Aprovadas" value={String(paidCount)} />
          <Summary label="Pendentes" value={String(pendingCount)} />
        </div>
      </div>

      <div className="border-b border-border">
        <RowTitle title="Transacoes" description="Historico de pedidos." />
        <div className="flex flex-wrap gap-2 pt-4" role="group" aria-label="Filtrar por origem">
          <OriginFilter href="/dashboard/sales" active={!onlyWhatsApp} label="Todas" />
          <OriginFilter href="/dashboard/sales?origem=whatsapp" active={onlyWhatsApp} label="WhatsApp" />
        </div>
        <div className="py-6">
          {visibleOrders.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center">
              <h3 className="font-semibold text-foreground">{onlyWhatsApp ? 'Nenhuma venda pelo WhatsApp ainda' : 'Nenhuma transacao ainda'}</h3>
              <p className="mt-1 text-sm text-muted">{onlyWhatsApp ? 'Vendas fechadas pelo agente no WhatsApp aparecerao aqui.' : 'Quando alguem comprar seus produtos, as vendas aparecerao aqui.'}</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[850px] text-left text-sm">
                <thead className="border-b border-border text-sm font-medium text-foreground">
                  <tr>
                    <th className="px-5 py-4">Cliente</th>
                    <th className="px-5 py-4">Produto / Plano</th>
                    <th className="px-5 py-4 text-right">Valor</th>
                    <th className="px-5 py-4 text-center">Status</th>
                    <th className="px-5 py-4 text-right">Data</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {visibleOrders.map(order => (
                    <tr key={order.id} className="transition hover:bg-surface">
                      <td className="whitespace-nowrap px-5 py-4">
                        <p className="font-semibold text-foreground">{order.customer_name}</p>
                        <p className="text-xs text-muted">{order.customer_email}</p>
                      </td>
                      <td className="whitespace-nowrap px-5 py-4">
                        <p className="font-medium text-foreground">{order.product?.name || '-'}</p>
                        <p className="flex items-center gap-2 text-xs text-muted">
                          <span>{order.plan?.name || '-'}</span>
                          {isWhatsAppOrder({ wa_agent: order.wa_agent }) && <WhatsAppBadge />}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-5 py-4 text-right font-bold text-foreground">{currency(Number(order.amount))}</td>
                      <td className="whitespace-nowrap px-5 py-4 text-center">
                        <Status status={order.status} />
                      </td>
                      <td className="whitespace-nowrap px-5 py-4 text-right text-xs text-muted">
                        {new Date(order.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

function WhatsAppBadge() {
  return <span className="inline-flex items-center gap-1 rounded-full bg-green-50 px-2 py-0.5 text-[11px] font-bold text-green-700"><MessageCircle className="h-3 w-3" /> WhatsApp</span>
}

function OriginFilter({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'true' : undefined}
      className={`inline-flex min-h-9 items-center rounded-full border px-3.5 py-1.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40 ${active ? 'border-foreground bg-foreground text-background' : 'border-border text-muted hover:bg-surface hover:text-foreground'}`}
    >
      {label}
    </Link>
  )
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-2 text-xl font-semibold text-foreground">{value}</p>
    </div>
  )
}

function Status({ status }: { status: string }) {
  if (status === 'paid') {
    return <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700"><CheckCircle2 className="h-3 w-3" /> Pago</span>
  }
  if (status === 'refunded') {
    return <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-xs font-bold text-red-700"><XCircle className="h-3 w-3" /> Reembolsado</span>
  }
  return <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-700"><Clock className="h-3 w-3" /> Pendente</span>
}

function RowTitle({ title, description }: { title: string; description: string }) {
  return (
    <div className="pt-6">
      <h3 className="text-base font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-sm text-muted">{description}</p>
    </div>
  )
}
