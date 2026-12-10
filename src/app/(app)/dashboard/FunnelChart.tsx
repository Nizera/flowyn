'use client'

import { useEffect, useState } from 'react'
import { MousePointerClick, Eye, ShoppingCart, CreditCard, CheckCircle } from 'lucide-react'

type FunnelStage = {
  name: string
  value: number
  source?: 'meta' | 'own' | 'orders'
  color: string
  description: string
  icon: React.ReactNode
}

const SOURCE_LABELS: Record<string, string> = {
  meta: 'Meta',
  own: 'Tracking próprio',
  orders: 'Pedidos',
}

const STAGE_META = [
  { color: '#3b82f6', description: 'Usuários clicaram no anúncio', Icon: MousePointerClick },
  { color: '#8b5cf6', description: 'Usuários visitaram a página', Icon: Eye },
  { color: '#ec4899', description: 'Usuários iniciaram o checkout', Icon: ShoppingCart },
  { color: '#f97316', description: 'Compras iniciadas', Icon: CreditCard },
  { color: '#10b981', description: 'Compras aprovadas', Icon: CheckCircle },
]

export function FunnelChart({ adAccountId, dateRange, selectedCampaigns }: { adAccountId?: string; dateRange?: { from: string; to: string }; selectedCampaigns?: Set<string> | null }) {
  const [stages, setStages] = useState<FunnelStage[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    setError(null)
    const controller = new AbortController()
    const params = new URLSearchParams()
    if (adAccountId) params.set('ad_account_id', adAccountId)
    if (dateRange) {
      params.set('start_date', dateRange.from)
      params.set('end_date', dateRange.to)
    }
    if (selectedCampaigns && selectedCampaigns.size > 0) {
      params.set('campaign_ids', Array.from(selectedCampaigns).join(','))
    }
    fetch(`/api/meta-ads/funnel?${params.toString()}`, { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then((data: { stages?: Array<{ name: string; value: number; source?: 'meta' | 'own' | 'orders' }> }) => {
        const enriched = (data.stages || []).map((s, i: number) => {
          const meta = STAGE_META[i]
          const IconComp = meta?.Icon
          return {
            name: s.name,
            value: s.value,
            source: s.source,
            color: meta?.color || '#64748b',
            description: meta?.description || '',
            icon: IconComp ? <IconComp className="h-4 w-4" /> : null,
          }
        })
        setStages(enriched)
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setError('Falha ao carregar funil')
      })
      .finally(() => setLoading(false))
    return () => controller.abort()
  }, [adAccountId, dateRange, selectedCampaigns, reloadKey])

  if (loading) {
    return (
      <div className="bg-card p-5 rounded-2xl border border-border shadow-sm">
        <h3 className="font-bold mb-4 text-sm text-foreground">Funil de Conversão</h3>
        <div className="py-8 text-center text-sm text-muted">Carregando...</div>
      </div>
    )
  }

  if ((error && stages.length === 0) || stages.length === 0) {
    return (
      <div className="bg-card p-5 rounded-2xl border border-border shadow-sm">
        <h3 className="font-bold mb-4 text-sm text-foreground">Funil de Conversão</h3>
        <div className="py-8 text-center text-sm text-muted">
          {error || 'Nenhum dado de funil disponível'}
        </div>
        {error && (
          <button
            onClick={() => { setError(null); setLoading(true); setReloadKey(k => k + 1) }}
            className="mx-auto block text-xs font-bold text-primary hover:underline"
          >
            Tentar novamente
          </button>
        )}
      </div>
    )
  }

  const hasData = stages.some(s => s.value > 0)
  const topValue = stages[0]?.value > 0 ? stages[0].value : Math.max(...stages.map(s => s.value), 1)
  // Conversão entre etapas pode passar de 100% porque as fontes são distintas
  // (Meta × tracking próprio × pedidos): mostra o valor real com aviso.
  const hasOver100 = stages.some((stage, i) =>
    i > 0 && stages[i - 1].value > 0 && stage.value > stages[i - 1].value)

  return (
    <div className="bg-card p-5 rounded-2xl border border-border shadow-sm h-full flex flex-col">
      <div className="flex items-center justify-between mb-4">
        <h4 className="text-sm font-bold text-foreground">Funil de Conversão</h4>
        <span className="text-[10px] font-semibold text-muted bg-surface px-2 py-0.5 rounded-full border border-border/50">
          Visão Geral
        </span>
      </div>

      <div className="flex flex-col gap-2 flex-1">
        {stages.map((stage, i) => {
          // Largura proporcional ao % real da primeira etapa (clamp visual em
          // 100; mínimo visual só com o % real exibido ao lado do valor).
          const pctOfTop = hasData ? (stage.value / topValue) * 100 : 0
          const width = hasData
            ? (stage.value > 0 ? Math.min(100, Math.max(pctOfTop, 8)) : 4)
            : 0

          // Badge entre a etapa i e i+1: valor[i+1] / valor[i].
          const nextVal = i < stages.length - 1 ? stages[i + 1].value : null
          const convRate = nextVal !== null && stage.value > 0
            ? (nextVal / stage.value) * 100
            : null

          return (
            <div key={stage.name} className="relative">
              <div className="w-full bg-surface/40 rounded-xl h-11 overflow-hidden relative flex items-center px-3 justify-between border border-border/40 group hover:border-border transition-all">
                <div
                  className="absolute top-0 bottom-0 left-1/2 -translate-x-1/2 rounded-lg transition-all duration-500 ease-out"
                  style={{
                    width: `${width}%`,
                    backgroundColor: hasData ? `${stage.color}20` : 'rgba(148, 163, 184, 0.08)',
                    borderLeft: hasData ? `3px solid ${stage.color}` : '2px solid rgba(148, 163, 184, 0.2)',
                    borderRight: hasData ? `3px solid ${stage.color}` : '2px solid rgba(148, 163, 184, 0.2)',
                  }}
                />

                <div className="flex items-center gap-2 relative z-10 text-foreground">
                  <div
                    className="p-1 rounded-md flex items-center justify-center transition-transform group-hover:scale-110"
                    style={{
                      backgroundColor: `${stage.color}18`,
                      color: stage.color,
                    }}
                  >
                    {stage.icon}
                  </div>
                  <span className="text-[11px] font-bold text-foreground">{stage.name}</span>
                  {stage.source && (
                    <span className="text-[9px] font-semibold text-muted bg-surface px-1.5 py-0.5 rounded-full border border-border/50">
                      {SOURCE_LABELS[stage.source] || stage.source}
                    </span>
                  )}
                {i === stages.length - 1 && stage.value === 0 && stages.some(s => s.value > 0) && (
                  <span className="text-[9px] text-muted ml-1">— aguardando confirmações</span>
                )}
                </div>

                <span className="text-xs font-black relative z-10 text-foreground font-mono">
                  {stage.value.toLocaleString('pt-BR')}
                  {hasData && i > 0 && (
                    <span className="text-[9px] font-semibold text-muted ml-1">
                      ({pctOfTop.toFixed(1).replace('.', ',')}%)
                    </span>
                  )}
                </span>
              </div>

              {i < stages.length - 1 && (
                <div className="flex justify-center -my-1 relative z-20">
                  <div
                    className="bg-card border border-border rounded-full px-2 py-0.5 text-[9px] font-bold text-muted shadow-xs"
                    title={convRate !== null && convRate > 100 ? 'Acima de 100%: etapas de fontes distintas' : undefined}
                  >
                    {convRate === null ? '—' : `${convRate.toFixed(1).replace('.', ',')}%`}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {hasOver100 && (
        <p className="text-[9px] text-muted mt-2">
          Conversões acima de 100% ocorrem porque as etapas vêm de fontes distintas (Meta, tracking próprio e pedidos).
        </p>
      )}
    </div>
  )
}
