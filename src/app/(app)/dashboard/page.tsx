'use client'

import { useEffect, useState, useMemo, useCallback, useRef } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { BadgeCard } from '@/components/BadgeCard'
import { DashboardFilters } from './DashboardFilters'
import { CheckCircle, Undo, Clock, AlertCircle, RefreshCw, XCircle, Ban, AlertTriangle, HelpCircle, TrendingUp } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { currency } from '@/lib/format'
import { KpiSparkline } from './KpiSparkline'

const FunnelChart = dynamic(
  () => import('./FunnelChart').then(m => ({ default: m.FunnelChart })),
  { loading: () => <div className="h-[200px] animate-pulse rounded-xl bg-surface" /> },
)
const RevenueSpendChart = dynamic(
  () => import('./RevenueSpendChart').then(m => ({ default: m.RevenueSpendChart })),
  { loading: () => <div className="h-[300px] animate-pulse rounded-xl bg-surface" /> },
)
const RevenueWaveBackground = dynamic(
  () => import('./RevenueWaveBackground').then(m => ({ default: m.RevenueWaveBackground })),
  { ssr: false, loading: () => null },
)

interface Summary {
  total_revenue: number
  total_spend: number
  total_sales: number
  total_paid: number
  tracked_revenue: number
  tracked_orders: number
  attributed_revenue: number
  attributed_orders: number
  whatsapp_revenue: number
  whatsapp_orders: number
  ctwa_revenue: number
  ctwa_orders: number
  untracked_revenue: number
  untracked_orders: number
  roas: number | null
  net_profit: number
  total_orders: number
  pending_revenue: number
  refunded_revenue: number
  profit_margin: number | null
  arpu: number | null
  ticket_medio: number | null
  chargeback_rate: number | null
  chargeback_count: number
  chargeback_revenue: number
  total_impressions: number
  total_clicks: number
  total_messaging_conversations: number
  cost_per_messaging_conversation: number | null
  aggregate_ctr: number | null
  aggregate_cpc: number | null
  aggregate_cpm: number | null
  total_taxes: number
  total_production_costs: number
  roi: number | null
}

interface Sale {
  id?: string
  customer_name?: string
  product_name?: string
  amount: number
  status: string
}

interface PaymentBreakdown {
  status: string
  count: number
  total: number
}

interface DashboardData {
  summary: Summary
  recent_sales?: Sale[]
  spend_over_time: Array<{ date: string; spend: number; revenue: number }>
  payment_breakdown?: PaymentBreakdown[]
  campaigns?: Array<{
    campaign_id: string; campaign_name: string; spend: number; impressions: number; clicks: number
    ctr: number | null; cpc: number | null; cpm: number | null
    orders: number; revenue: number; cpa: number | null; roas: number | null
  }>
  synced_campaigns?: number
  data_source?: string
  last_sync_at?: string | null
}

const EMPTY_SUMMARY: Summary = {
  total_revenue: 0, total_spend: 0, total_sales: 0, total_paid: 0,
  tracked_revenue: 0, tracked_orders: 0,
  attributed_revenue: 0, attributed_orders: 0,
  whatsapp_revenue: 0, whatsapp_orders: 0, ctwa_revenue: 0, ctwa_orders: 0,
  untracked_revenue: 0, untracked_orders: 0,
  roas: null, net_profit: 0, total_orders: 0, pending_revenue: 0, refunded_revenue: 0,
  profit_margin: null, arpu: null, ticket_medio: null, chargeback_rate: null, chargeback_count: 0,
  chargeback_revenue: 0, total_impressions: 0, total_clicks: 0,
  total_messaging_conversations: 0, cost_per_messaging_conversation: null,
  aggregate_ctr: null, aggregate_cpc: null, aggregate_cpm: null,
  total_taxes: 0, total_production_costs: 0, roi: null,
}

function formatRatio(value: number | null | undefined, suffix = 'x'): string {
  return value === null || value === undefined ? '—' : `${value.toFixed(2)}${suffix}`
}

function getDefaultDateRange() {
  // Últimos 7 dias inclusivos: hoje e os 6 anteriores (fuso de Brasília).
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
  const from = new Date(`${today}T12:00:00Z`)
  from.setUTCDate(from.getUTCDate() - 6)
  return { from: from.toISOString().slice(0, 10), to: today }
}

const STORAGE_KEY = 'flowyn_dashboard_filters'

function loadPersistedFilters(): { dateRange: { from: string; to: string }; selectedCampaigns: string[] | null } | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.dateRange?.from && parsed?.dateRange?.to) return parsed
    return null
  } catch {
    return null
  }
}

function persistFilters(dateRange: { from: string; to: string }, selectedCampaigns: Set<string> | null) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      dateRange,
      selectedCampaigns: selectedCampaigns ? Array.from(selectedCampaigns) : null,
    }))
  } catch {}
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [syncingAll, setSyncingAll] = useState(false)
  const [syncMessage, setSyncMessage] = useState<string | null>(null)

  const persisted = useMemo(() => loadPersistedFilters(), [])
  const [dateRange, setDateRange] = useState(persisted?.dateRange || getDefaultDateRange)
  const [selectedCampaigns, setSelectedCampaigns] = useState<Set<string> | null>(
    persisted?.selectedCampaigns ? new Set(persisted.selectedCampaigns) : null
  )
  const [campaigns, setCampaigns] = useState<Array<{ campaign_id: string; name: string }>>([])

  async function handleSyncAllActive() {
    setSyncingAll(true)
    setSyncMessage(null)
    const failures: string[] = []
    try {
      const resAccounts = await fetch('/api/meta-ads/campaigns?action=accounts')
      if (!resAccounts.ok) throw new Error(`HTTP ${resAccounts.status}`)
      const dataAccounts = await resAccounts.json()
      const activeAccounts = (dataAccounts.accounts || []).filter((a: any) => a.sync_enabled !== false)

      for (const acc of activeAccounts) {
        const label = acc.ad_account_name || acc.ad_account_id
        try {
          const res = await fetch('/api/meta-ads/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ad_account_id: acc.ad_account_id }),
          })
          const body = await res.json().catch(() => ({}))
          if (!res.ok) {
            failures.push(`${label}: ${body?.error || `HTTP ${res.status}`}`)
          } else if (Array.isArray(body?.errors) && body.errors.length > 0) {
            failures.push(`${label}: ${body.errors.join('; ')}`)
          }
        } catch {
          failures.push(`${label}: falha de rede`)
        }
      }
      if (activeAccounts.length === 0) {
        setSyncMessage('Nenhuma conta ativa para sincronizar.')
      } else if (failures.length > 0) {
        setSyncMessage(`Erro ao sincronizar — ${failures.join(' · ')}`)
      } else {
        setSyncMessage('Sincronização concluída.')
      }
    } catch (e) {
      console.error('Sync all error:', e)
      setSyncMessage('Erro ao sincronizar: não foi possível listar as contas.')
    } finally {
      setSyncingAll(false)
      // Atualiza os números com o que houver no cache, sem recarregar a página.
      fetchDataRef.current?.()
    }
  }

  // Fetch campaigns for the filter selector
  useEffect(() => {
    fetch('/api/meta-ads/campaigns?action=list')
      .then(async (res) => {
        if (!res.ok) return
        const d = await res.json()
        setCampaigns(d.campaigns || [])
      })
      .catch(() => {})
  }, [])

  // Persist filters to localStorage
  useEffect(() => {
    persistFilters(dateRange, selectedCampaigns)
  }, [dateRange, selectedCampaigns])

  const fetchRequestRef = useRef(0)
  const fetchDataRef = useRef<(() => void) | null>(null)

  const fetchData = useCallback(async () => {
    const requestId = ++fetchRequestRef.current
    setLoading(true)
    setError(null)
    const params = new URLSearchParams({
      start_date: dateRange.from,
      end_date: dateRange.to,
    })
    if (selectedCampaigns && selectedCampaigns.size > 0) {
      params.set('campaign_ids', Array.from(selectedCampaigns).join(','))
    }
    try {
      const res = await fetch(`/api/meta-ads/dashboard?${params}`)
      if (!res.ok) {
        if (res.status === 401) {
          window.location.href = '/sign-in'
          return
        }
        throw new Error(`HTTP ${res.status}`)
      }
      const d = await res.json()
      // Ignora resposta de uma busca antiga se outra já foi disparada.
      if (requestId !== fetchRequestRef.current) return
      setData(d as DashboardData)
    } catch (e: any) {
      if (requestId !== fetchRequestRef.current) return
      if (e?.name !== 'AbortError') setError('Falha ao carregar. Tente novamente.')
    } finally {
      if (requestId === fetchRequestRef.current) setLoading(false)
    }
  }, [dateRange, selectedCampaigns])

  fetchDataRef.current = fetchData

  useEffect(() => {
    fetchData()
  }, [fetchData])

  const s = useMemo<Summary>(() => data?.summary || EMPTY_SUMMARY, [data])

  const [tooltip, setTooltip] = useState<{ x: number; y: number; label: string; value: string } | null>(null)

  const spendOverTime = data?.spend_over_time || []

  // Sparklines só onde há série real: ROAS diário (dias com gasto) e
  // receita − gasto por dia (aproximação rotulada no card de lucro).
  const roasSparkline = spendOverTime
    .filter(d => (d.spend || 0) > 0)
    .map(d => (d.revenue || 0) / d.spend)
  const profitApproxSparkline = spendOverTime.map(d => (d.revenue || 0) - (d.spend || 0))

  // Skeleton de página inteira só no carregamento inicial. Nas trocas de
  // filtro, mantém a tela (e o seletor aberto) e só atualiza os números.
  if (loading && !data) {
    return (
      <div className="space-y-6 animate-pulse tabular-nums" aria-busy="true" aria-label="Carregando dashboard">
        <div className="flex items-center justify-end"><div className="h-10 w-32 rounded-xl bg-surface" /></div>
        <div className="flex gap-2">{[...Array(7)].map((_, i) => <div key={i} className="h-9 w-20 rounded-lg bg-surface" />)}</div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-8 bg-card rounded-2xl p-6 border border-border min-h-[220px]">
            <div className="h-3 w-32 bg-surface rounded mb-2" />
            <div className="h-10 w-48 bg-surface rounded mb-4" />
            <div className="grid grid-cols-3 gap-4 pt-4">{[...Array(3)].map((_, i) => <div key={i}><div className="h-3 w-20 bg-surface rounded mb-1" /><div className="h-6 w-16 bg-surface rounded" /></div>)}</div>
          </section>
          <div className="lg:col-span-4 bg-card rounded-2xl p-6 border border-border min-h-[220px]">
            <div className="h-3 w-24 bg-surface rounded mb-2" /><div className="h-10 w-32 bg-surface rounded mb-4" /><div className="h-3 w-20 bg-surface rounded" />
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">{[...Array(5)].map((_, i) => <div key={i} className="bg-card rounded-2xl p-4 border border-border h-28"><div className="h-3 w-20 bg-surface rounded mb-2" /><div className="h-7 w-16 bg-surface rounded" /></div>)}</div>
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">{[...Array(4)].map((_, i) => <div key={i} className="bg-card rounded-2xl p-5 border border-border h-64"><div className="h-4 w-32 bg-surface rounded mb-4" /><div className="space-y-3">{[...Array(5)].map((_, j) => <div key={j} className="h-8 bg-surface rounded" />)}</div></div>)}</div>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]" role="alert">
        <div className="flex flex-col items-center gap-4 text-center">
          <AlertCircle className="w-12 h-12 text-rose-500" />
          <p className="text-sm text-foreground font-medium">{error}</p>
          <button
            onClick={() => window.location.reload()}
            className="min-h-10 rounded-lg bg-orange-600 px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-orange-700"
          >
            Tentar novamente
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6 tabular-nums">
      {/* Sync button + freshness of cached Meta data */}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className="text-[11px] font-semibold text-muted">
          {data?.last_sync_at
            ? `Dados até ${new Date(data.last_sync_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
            : 'sem sincronização'}
        </span>
        <button
          onClick={handleSyncAllActive}
          disabled={syncingAll}
          className="flex min-h-10 items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-bold text-foreground shadow-sm transition-colors hover:bg-surface disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
          {syncingAll ? 'Sincronizando...' : 'Sincronizar'}
        </button>
      </div>
      {syncMessage && (
        <div role="status" className="rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-semibold text-foreground">
          {syncMessage}
        </div>
      )}
      {error && data && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
          <span>{error} Exibindo os dados anteriores.</span>
          <button onClick={() => fetchData()} className="min-h-9 px-2 font-bold hover:underline">
            Tentar novamente
          </button>
        </div>
      )}

      {/* Filters: barra fixa ao rolar (dentro da área rolável do layout) */}
      <div className="sticky top-0 z-20 -mx-4 flex flex-wrap items-center gap-3 border-b border-border/60 bg-background/90 px-4 py-3 backdrop-blur-xl md:-mx-8 md:px-8">
        <DashboardFilters
          dateRange={dateRange}
          onDateRangeChange={setDateRange}
          selectedCampaigns={selectedCampaigns}
          onCampaignsChange={setSelectedCampaigns}
          campaigns={campaigns}
        />
        {loading && data && (
          <span className="flex items-center gap-1.5 text-[11px] font-semibold text-muted">
            <RefreshCw className="h-3 w-3 animate-spin" />
            Atualizando...
          </span>
        )}
      </div>

      {/* Resultado: receita, meta e KPIs financeiros (cada métrica uma vez) */}
      <section aria-labelledby="dashboard-resultado" className="space-y-4">
        <div>
          <h2 id="dashboard-resultado" className="text-base font-black text-foreground">Resultado</h2>
          <p className="text-xs text-muted">Receita, lucro e reembolsos no período.</p>
        </div>
      {/* Hero Revenue Card & Sales Goal Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section className="lg:col-span-8 bg-card text-foreground rounded-2xl p-6 border border-border shadow-sm relative overflow-hidden flex flex-col justify-between group min-h-[220px]">
          <div className="relative z-10 flex-1 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-bold text-muted uppercase tracking-wider">Receita Rastreada (bruta)</span>
                <span className="text-[11px] font-semibold text-muted bg-secondary px-2.5 py-0.5 rounded-full border border-border">
                  {(() => {
                    const days = Math.round((new Date(`${dateRange.to}T12:00:00Z`).getTime() - new Date(`${dateRange.from}T12:00:00Z`).getTime()) / 86400000) + 1
                    return days === 1 ? 'Hoje' : `Últimos ${days} dias`
                  })()}
                </span>
              </div>
              <h2 className="text-3xl md:text-4xl font-black text-foreground tracking-tight mt-1 font-sans">
                {currency(s.tracked_revenue)}
              </h2>
              {(s.tracked_orders > 0 || s.whatsapp_orders > 0) && (
                <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 mt-2 flex items-start gap-1.5 bg-emerald-500/10 px-2.5 py-1 rounded-xl w-fit leading-snug">
                  <TrendingUp className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
                  <span>
                    {s.attributed_orders} vendas via campanhas Meta Ads
                    {s.whatsapp_orders > 0 && ` · ${s.whatsapp_orders} via WhatsApp (${currency(s.whatsapp_revenue)})`}
                    {s.ctwa_orders > 0 && ` · ${s.ctwa_orders} de anúncio no WhatsApp incluídas no rastreado`}
                  </span>
                </p>
              )}
            </div>

            {/* Animated orange line divider */}
            <RevenueWaveBackground data={spendOverTime} />

            <div className="grid grid-cols-3 gap-4 pt-4">
              <div>
                <p className="text-xs font-bold text-muted">Pedidos Rastreados</p>
                <p className="text-base sm:text-lg font-black text-foreground mt-0.5">{s.tracked_orders}</p>
              </div>
              <div>
                <p className="text-xs font-bold text-muted">Ticket Médio</p>
                <p className="text-base sm:text-lg font-black text-foreground mt-0.5">{s.ticket_medio === null ? '—' : currency(s.ticket_medio)}</p>
              </div>
              <div>
                <p className="text-xs font-bold text-muted">ROAS</p>
                <p className="text-base sm:text-lg font-black text-primary mt-0.5">{formatRatio(s.roas)}</p>
              </div>
            </div>
          </div>
        </section>

        <div className="lg:col-span-4 flex flex-col">
          <BadgeCard totalSales={s.total_sales} />
        </div>
      </div>

      {/* KPI Grid: sparkline só onde há série real (ROAS e receita − gasto) */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        <KpiCard
          label="Não Rastreados"
          subtitle={selectedCampaigns && selectedCampaigns.size > 0 ? "Não atribuídas a esta campanha" : "Vendas orgânicas/diretas"}
          value={s.untracked_orders.toLocaleString('pt-BR')}
        />
        <KpiCard
          label="Vendas Totais"
          subtitle="Receita bruta"
          value={currency(s.total_sales)}
        />
        <KpiCard
          label="ROAS"
          subtitle="Retorno sobre investimento"
          value={formatRatio(s.roas)}
          sparklineData={roasSparkline}
          sparklineColor="var(--color-chart-positive)"
        />
        <KpiCard
          label="Lucro Líquido"
          subtitle="Após custos e impostos · curva aprox.: receita − gasto/dia"
          value={currency(s.net_profit)}
          isPositive={s.net_profit >= 0}
          sparklineData={profitApproxSparkline}
          sparklineColor="var(--color-chart-positive-strong)"
        />
        <KpiCard
          label="Reembolsos"
          subtitle="Valor devolvido (bruto)"
          value={currency(s.refunded_revenue)}
        />
      </div>

      </section>

      {/* Aquisição: funil, receita × investimento e campanhas */}
      <section aria-labelledby="dashboard-aquisicao" className="space-y-4">
        <div>
          <h2 id="dashboard-aquisicao" className="text-base font-black text-foreground">Aquisição</h2>
          <p className="text-xs text-muted">De onde vêm as vendas e quanto custa trazê-las.</p>
        </div>
        {(s.total_messaging_conversations ?? 0) > 0 && (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
            <KpiCard
              label="Conversas no WhatsApp"
              subtitle="Iniciadas via anúncio (CTWA)"
              value={(s.total_messaging_conversations ?? 0).toLocaleString('pt-BR')}
            />
            <KpiCard
              label="Custo por conversa"
              subtitle="Gasto das campanhas com conversas ÷ conversas"
              value={s.cost_per_messaging_conversation === null || s.cost_per_messaging_conversation === undefined ? '—' : currency(s.cost_per_messaging_conversation)}
            />
          </div>
        )}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Conversion Funnel */}
        <section>
          <FunnelChart dateRange={dateRange} selectedCampaigns={selectedCampaigns} />
        </section>

        {/* Revenue vs Ad Spend Chart (Compact) */}
        <section className="bg-card rounded-2xl p-5 border border-border shadow-sm">
          <RevenueSpendChart data={data?.spend_over_time || []} compact />
        </section>

        </div>
      {/* Campaign Breakdown Table */}
      <section className="bg-card rounded-2xl p-5 border border-border shadow-sm">
        <h3 className="text-sm font-bold text-foreground mb-4">Desempenho por Campanha</h3>
        {data?.campaigns && data.campaigns.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left border-collapse">
              <caption className="sr-only">Desempenho por campanha no período selecionado</caption>
              <thead>
                <tr className="border-b border-border text-muted">
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider">Campanha</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">Investimento</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">Cliques (todos)</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">Impressões</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">CTR (todos)</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">CPC (todos)</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">CPM</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">Pedidos</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">Receita</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">CPA</th>
                  <th scope="col" className="py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-right">ROAS</th>
                </tr>
              </thead>
              <tbody>
                {data.campaigns.map((c) => (
                  <tr key={c.campaign_id} className="border-b border-border/50 hover:bg-surface/50 transition-colors">
                    <td className="py-2.5 px-3 text-[11px] font-semibold text-foreground truncate max-w-[200px]" title={c.campaign_name || c.campaign_id}>{c.campaign_name || c.campaign_id}</td>
                    <td className="py-2.5 px-3 text-[11px] font-black text-foreground text-right">{currency(c.spend)}</td>
                    <td className="py-2.5 px-3 text-[11px] font-bold text-foreground text-right">{c.clicks.toLocaleString('pt-BR')}</td>
                    <td className="py-2.5 px-3 text-[11px] font-bold text-foreground text-right">{c.impressions.toLocaleString('pt-BR')}</td>
                    <td className="py-2.5 px-3 text-[11px] font-bold text-muted text-right">{c.ctr === null ? '—' : `${c.ctr.toFixed(2).replace('.', ',')}%`}</td>
                    <td className="py-2.5 px-3 text-[11px] font-bold text-muted text-right">{c.cpc === null ? '—' : currency(c.cpc)}</td>
                    <td className="py-2.5 px-3 text-[11px] font-bold text-muted text-right">{c.cpm === null ? '—' : currency(c.cpm)}</td>
                    <td className="py-2.5 px-3 text-[11px] font-bold text-foreground text-right">{c.orders.toLocaleString('pt-BR')}</td>
                    <td className="py-2.5 px-3 text-[11px] font-black text-foreground text-right">{currency(c.revenue)}</td>
                    <td className="py-2.5 px-3 text-[11px] font-bold text-muted text-right">{c.cpa === null ? '—' : currency(c.cpa)}</td>
                    <td className="py-2.5 px-3 text-[11px] font-bold text-muted text-right">{formatRatio(c.roas)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="py-8 text-center text-[11px] text-muted">
            Nenhuma campanha com dados no período. Sincronize as contas Meta Ads para ver o desempenho aqui.
          </p>
        )}
      </section>

      </section>

      {/* Operação: status dos pagamentos, vendas recentes e resumo */}
      <section aria-labelledby="dashboard-operacao" className="space-y-4">
        <div>
          <h2 id="dashboard-operacao" className="text-base font-black text-foreground">Operação</h2>
          <p className="text-xs text-muted">Pagamentos, pedidos recentes e canais.</p>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
        {/* Payment Status Donut */}
        <section className="bg-card rounded-2xl p-5 border border-border shadow-sm flex flex-col">
          <h3 className="text-sm font-bold text-foreground mb-4">Receita por Status</h3>
          {(() => {
            const statusColors: Record<string, string> = {
              paid: 'var(--color-status-paid)',
              pending: 'var(--color-status-pending)',
              refunded: 'var(--color-status-refunded)',
              chargeback: 'var(--color-status-chargeback)',
              cancelled: 'var(--color-status-cancelled)',
              refused: 'var(--color-status-refused)',
              failed: 'var(--color-status-failed)',
            }
            const statusLabels: Record<string, string> = {
              paid: 'Pago',
              pending: 'Pendente',
              refunded: 'Reembolsado',
              chargeback: 'Chargeback',
              cancelled: 'Cancelado',
              refused: 'Recusado',
              failed: 'Falhou',
            }

            const breakdown = data?.payment_breakdown || []
            const segments = breakdown
              .filter(b => b.count > 0)
              .map(b => ({
                status: b.status,
                label: statusLabels[b.status] || 'Outro',
                value: b.total,
                count: b.count,
                color: statusColors[b.status] || 'var(--color-status-unknown)',
              }))

            const totalCount = segments.reduce((sum, seg) => sum + seg.count, 0)
            const total = segments.reduce((sum, seg) => sum + seg.value, 0) || 1
            const circumference = 251.2

            let offset = 0
            const arcs = segments.map((seg) => {
              const pct = seg.value / total
              const dash = circumference * pct
              const gap = circumference - dash
              const arc = { ...seg, strokeDasharray: `${dash} ${gap}`, strokeDashoffset: -offset }
              offset += dash
              return arc
            })

            if (segments.length === 0) {
              return (
                <div className="flex-1 flex items-center justify-center">
                  <p className="text-xs text-muted text-center">Nenhum dado de receita disponível</p>
                </div>
              )
            }

            return (
              <div className="flex-1 flex flex-col items-center justify-center gap-4">
                <div className="relative w-32 h-32 shrink-0" role="img" aria-label="Distribuição de vendas por status">
                  <svg className="w-full h-full transform -rotate-90" viewBox="0 0 100 100">
                    {arcs.map((arc, i) => (
                      <circle
                        key={i}
                        cx="50" cy="50" fill="none" r="40"
                        stroke={arc.color}
                        strokeWidth="14"
                        strokeDasharray={arc.strokeDasharray}
                        strokeDashoffset={arc.strokeDashoffset}
                        className="transition-[stroke-dasharray,stroke-dashoffset] duration-300"
                        style={{ cursor: 'pointer' }}
                        onMouseEnter={(e) => setTooltip({ x: e.clientX + 12, y: e.clientY - 10, label: arc.label, value: currency(arc.value) })}
                        onMouseMove={(e) => setTooltip(prev => prev ? { ...prev, x: e.clientX + 12, y: e.clientY - 10 } : null)}
                        onMouseLeave={() => setTooltip(null)}
                      />
                    ))}
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
                    <span className="text-[10px] font-bold text-muted uppercase tracking-wider">Total</span>
                    <span className="text-base font-black text-foreground">{totalCount.toLocaleString('pt-BR')}</span>
                  </div>
                  {tooltip && (
                    <div
                      className="fixed px-3 py-2 text-xs font-bold text-white bg-slate-900 rounded-xl shadow-lg pointer-events-none z-50"
                      style={{ left: tooltip.x, top: tooltip.y }}
                    >
                      {tooltip.label}: {tooltip.value}
                    </div>
                  )}
                </div>
                <div className="w-full flex flex-col space-y-1.5">
                  {segments.map((seg, i) => {
                    const pct = ((seg.value / total) * 100).toFixed(1)
                    return (
                      <div key={i} className="flex items-center justify-between gap-2 px-1">
                        <div className="flex items-center gap-1.5">
                          <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: seg.color }} />
                          <span className="text-[11px] font-bold text-muted">{seg.label}</span>
                        </div>
                        <div className="text-right">
                          <span className="text-[11px] font-black text-foreground font-mono">{seg.count.toLocaleString('pt-BR')}</span>
                          <span className="text-[10px] text-muted ml-1">({pct}%)</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })()}
        </section>

          <div className="lg:col-span-2 flex [&>section]:flex-1">
      {/* Recent Sales Table (Compact) */}
      <section className="bg-card rounded-2xl p-5 border border-border shadow-sm flex flex-col">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-bold text-foreground">Vendas Recentes</h3>
          <Link href="/dashboard/sales" className="inline-flex min-h-8 items-center text-[11px] font-bold text-orange-700 dark:text-orange-300 bg-primary/10 px-2.5 py-0.5 rounded-full border border-primary/30 hover:bg-primary/20 transition-colors">
            Ver todas
          </Link>
        </div>
        <div className="overflow-x-auto flex-1">
          <table className="w-full min-w-[340px] text-left border-collapse">
            <caption className="sr-only">Lista de vendas recentes</caption>
            <thead>
              <tr className="border-b border-border text-muted">
                <th scope="col" className="py-2 px-2 text-[10px] font-bold uppercase tracking-wider">Pedido</th>
                <th scope="col" className="py-2 px-2 text-[10px] font-bold uppercase tracking-wider">Cliente</th>
                <th scope="col" className="py-2 px-2 text-[10px] font-bold uppercase tracking-wider text-right">Valor</th>
                <th scope="col" className="py-2 px-2 text-[10px] font-bold uppercase tracking-wider">Status</th>
              </tr>
            </thead>
            <tbody>
              {Array.isArray(data?.recent_sales) && data.recent_sales.length > 0 ? (
                data.recent_sales.slice(0, 5).map((sale, i) => (
                  <tr key={sale.id || `${sale.customer_name}-${sale.amount}-${i}`} className="border-b border-border/50 hover:bg-surface/50 transition-colors">
                    <td className="py-2 px-2 text-[11px] font-mono text-muted">#{sale.id?.slice(0, 8) || `00${i + 1}`}</td>
                    <td className="py-2 px-2 text-[11px] font-semibold text-foreground truncate max-w-[80px]" title={sale.customer_name || undefined}>{sale.customer_name || 'Cliente'}</td>
                    <td className="py-2 px-2 text-[11px] font-black text-foreground text-right">{currency(sale.amount)}</td>
                    <td className="py-2 px-2">
                      <StatusBadge status={sale.status} />
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4} className="py-8 text-center">
                    <p className="text-[11px] text-muted mb-1">Nenhuma venda recente</p>
                    <p className="text-[11px] text-muted">Vendas aparecerão aqui após o primeiro pagamento</p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

          </div>
        </div>
      {/* KPI Summary Footer Bar (Nexora Style) */}
      <div className="bg-card rounded-2xl p-4 sm:p-5 border border-border shadow-sm grid grid-cols-2 lg:grid-cols-4 gap-4 text-center items-center">
        <div>
          <p className="text-[10px] font-bold text-muted uppercase tracking-wider">Pedidos Pagos</p>
          <p className="text-xs sm:text-sm font-black text-foreground mt-0.5">{s.total_paid.toLocaleString('pt-BR')}</p>
        </div>
        <div>
          <p className="text-[10px] font-bold text-muted uppercase tracking-wider">Margem de Lucro</p>
          <p className="text-xs sm:text-sm font-black text-foreground mt-0.5">{s.profit_margin === null ? '—' : `${s.profit_margin.toFixed(1).replace('.', ',')}%`}</p>
        </div>
        <div>
          <p className="text-[10px] font-bold text-muted uppercase tracking-wider">Campanhas Sincronizadas</p>
          <p className="text-xs sm:text-sm font-black text-foreground mt-0.5">{data?.synced_campaigns ?? campaigns.length}</p>
        </div>
        <div>
          <p className="text-[10px] font-bold text-muted uppercase tracking-wider">Canal Principal</p>
          <p className="text-xs sm:text-sm font-black text-primary mt-0.5">
            {s.attributed_revenue === 0 && s.whatsapp_revenue === 0
              ? '—'
              : s.whatsapp_revenue > s.attributed_revenue ? 'WhatsApp' : 'Meta Ads'}
          </p>
        </div>
      </div>
      </section>
    </div>
  )
}

interface KpiCardProps {
  label: string
  subtitle?: string
  value: string | number
  isPositive?: boolean
  sparklineData?: number[]
  sparklineColor?: string
}

function KpiCard({ label, subtitle, value, isPositive, sparklineData, sparklineColor }: KpiCardProps) {
  return (
    <div className="bg-card rounded-2xl p-4 border border-border shadow-sm flex flex-col justify-between relative overflow-hidden transition-shadow hover:shadow-md group min-h-[104px]">
      <div className="mb-2">
        <span className="text-[10px] sm:text-xs font-bold text-muted uppercase tracking-wider block">{label}</span>
        {subtitle && <span className="text-[11px] leading-snug text-muted block mt-0.5">{subtitle}</span>}
        <h3 title={String(value)} className={`text-lg sm:text-xl font-black tracking-tight truncate mt-1 ${isPositive === false ? 'text-rose-700 dark:text-rose-400' : isPositive === true ? 'text-emerald-700 dark:text-emerald-400' : 'text-foreground'}`}>{value}</h3>
      </div>

      {/* Sparkline só com série real (≥2 pontos); sem dados, nada é desenhado */}
      {sparklineData && sparklineData.length >= 2 && (
        <div className="w-full shrink-0 -mx-4 -mb-4 overflow-hidden rounded-b-2xl">
          <KpiSparkline data={sparklineData} color={sparklineColor || 'var(--color-chart-revenue)'} isPositive={isPositive} />
        </div>
      )}
    </div>
  )
}

const STATUS_CONFIG: Record<string, { bg: string; icon: LucideIcon; label: string }> = {
  paid: { bg: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-500', icon: CheckCircle, label: 'Pago' },
  pending: { bg: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-500', icon: Clock, label: 'Pendente' },
  refunded: { bg: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-500', icon: Undo, label: 'Reembolsado' },
  chargeback: { bg: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-500', icon: AlertCircle, label: 'Chargeback' },
  cancelled: { bg: 'bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-400', icon: XCircle, label: 'Cancelado' },
  refused: { bg: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-500', icon: Ban, label: 'Recusado' },
  failed: { bg: 'bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-400', icon: AlertTriangle, label: 'Falhou' },
}

const UNKNOWN_STATUS = { bg: 'bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-400', icon: HelpCircle, label: 'Outro' }

function StatusBadge({ status }: { status: string }) {
  const c = STATUS_CONFIG[status] || UNKNOWN_STATUS
  const Icon = c.icon
  return (
    <span className={`inline-flex items-center gap-1 ${c.bg} text-[10px] font-bold px-2 py-0.5 rounded-full`}>
      <Icon className="w-3 h-3" /> {c.label}
    </span>
  )
}