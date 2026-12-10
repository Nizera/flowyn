'use client'

import { useMemo } from 'react'
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'

interface TooltipEntry {
  dataKey: string
  color: string
  value: number
}

interface DataPoint {
  date: string
  spend: number
  revenue: number
}

interface Props {
  data: DataPoint[]
  compact?: boolean
}

import { currency } from '@/lib/format'

function formatDate(dateStr: string) {
  const d = new Date(dateStr + 'T12:00:00')
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

function CustomTooltip({ active, payload, label }: { active?: boolean; payload?: TooltipEntry[]; label?: string | number }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-lg tabular-nums">
      <p className="mb-2 text-xs font-semibold text-muted">{formatDate(label as string)}</p>
      {payload.map((entry: TooltipEntry) => (
        <div key={entry.dataKey as string} className="flex items-center gap-2 text-sm">
          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-muted">{entry.dataKey === 'revenue' ? 'Receita' : 'Gasto'}:</span>
          <span className="font-bold text-foreground">{currency(entry.value as number)}</span>
        </div>
      ))}
      {payload.length === 2 && (
        <div className="mt-2 border-t border-border/60 pt-2 text-xs font-bold">
          {(() => {
            const rev = (payload.find(p => p.dataKey === 'revenue')?.value as number) || 0
            const spd = (payload.find(p => p.dataKey === 'spend')?.value as number) || 0
            const diff = rev - spd
            return (
              <div className="flex items-center justify-between gap-4">
                <span className="text-muted font-semibold">Receita − gasto:</span>
                <span className={diff >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}>
                  {currency(diff)}
                </span>
              </div>
            )
          })()}
        </div>
      )}
    </div>
  )
}

// Sem seletor próprio: o gráfico segue o período do dashboard (a série já
// vem recortada e com zero-fill da API).
export function RevenueSpendChart({ data, compact }: Props) {
  const filteredData = data || []

  const { totalRevenue, totalSpend, roas } = useMemo(() => {
    const rev = filteredData.reduce((s, d) => s + (d.revenue || 0), 0)
    const spd = filteredData.reduce((s, d) => s + (d.spend || 0), 0)
    return { totalRevenue: rev, totalSpend: spd, roas: spd > 0 ? rev / spd : null }
  }, [filteredData])

  return (
    <div className="flex flex-col h-full justify-between">
      <div className="flex flex-wrap items-center justify-between mb-4 gap-4">
        <div>
          <h3 className={`${compact ? 'text-sm' : 'text-base'} font-bold text-foreground`}>Receita vs Investimento</h3>
          {!compact && <p className="text-[11px] text-muted mt-0.5">Visão comparativa de fluxo de caixa e investimento em tráfego.</p>}
        </div>
      </div>

      {!compact && (
        <div className="grid grid-cols-3 gap-2 sm:gap-6 mb-6 p-3 bg-surface/40 rounded-xl border border-border/40">
          <div>
            <p className="text-[10px] font-bold text-muted uppercase tracking-wider">Receita Total</p>
            <p className="text-sm sm:text-lg font-black text-orange-700 dark:text-orange-400 mt-0.5 tabular-nums">{currency(totalRevenue)}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold text-muted uppercase tracking-wider">Investimento Ads</p>
            <p className="text-sm sm:text-lg font-black text-foreground mt-0.5">{currency(totalSpend)}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold text-muted uppercase tracking-wider">ROAS Médio</p>
            <p className="text-sm sm:text-lg font-black text-emerald-700 dark:text-emerald-400 mt-0.5 tabular-nums">{roas === null ? '—' : `${roas.toFixed(2)}x`}</p>
          </div>
        </div>
      )}

      {compact && (
        <div className="flex items-center gap-4 mb-4 text-[11px]">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-chart-revenue" />
            <span className="font-semibold text-muted">Receita</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-chart-spend" />
            <span className="font-semibold text-muted">Gasto</span>
          </div>
        </div>
      )}

      <div className={`${compact ? 'h-44' : 'h-64 sm:h-72'} w-full`}>
        {filteredData.length === 0 ? (
          <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-border px-4 text-center text-sm text-muted">
            Nenhum dado disponível para este período
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={filteredData} margin={{ top: 5, right: 10, left: -10, bottom: 0 }}>
              <defs>
                <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--color-chart-revenue)" stopOpacity={0.16} />
                  <stop offset="95%" stopColor="var(--color-chart-revenue)" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="colorSpend" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--color-chart-spend)" stopOpacity={0.12} />
                  <stop offset="95%" stopColor="var(--color-chart-spend)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis
                dataKey="date"
                tickFormatter={formatDate}
                tick={{ fontSize: 11, fill: 'var(--color-muted)', fontWeight: 600 }}
                axisLine={false}
                tickLine={false}
                dy={6}
              />
              <YAxis
                tickFormatter={v => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1 }).format(v)}
                tick={{ fontSize: 11, fill: 'var(--color-muted)', fontWeight: 600 }}
                axisLine={false}
                tickLine={false}
                dx={-6}
              />
              <Tooltip content={<CustomTooltip />} />
              <Area
                type="monotone"
                dataKey="revenue"
                stroke="var(--color-chart-revenue)"
                strokeWidth={2.5}
                fill="url(#colorRevenue)"
                dot={false}
                activeDot={{ r: 5, strokeWidth: 2, fill: 'var(--color-chart-revenue)' }}
              />
              <Area
                type="monotone"
                dataKey="spend"
                stroke="var(--color-chart-spend)"
                strokeWidth={2}
                fill="url(#colorSpend)"
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, fill: 'var(--color-chart-spend)' }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  )
}