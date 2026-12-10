'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Target, Star, Award, Medal, Trophy, Crown, Gem, TrendingUp, ChevronRight } from 'lucide-react'

interface BadgeReward {
  badge_type: string
  label: string
  description: string
  icon_name: string
  min_sales: number
  physical_reward_name: string | null
  functional_reward: string
  achieved: boolean
  achieved_at: string | null
  is_next: boolean
}

interface BadgeCardProps {
  totalSales?: number
}

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  Target,
  Star,
  Award,
  Medal,
  Trophy,
  Crown,
  Gem,
}

function formatCompact(value: number) {
  // 1 casa decimal com vírgula: 1.499 → R$ 1,5k (não R$ 1k)
  if (value >= 1_000_000) return `R$ ${(value / 1_000_000).toFixed(1).replace('.', ',')}M`
  if (value >= 1_000) return `R$ ${(value / 1_000).toFixed(1).replace('.', ',')}k`
  return `R$ ${value.toFixed(0)}`
}

export function BadgeCard({ totalSales: initialSales }: BadgeCardProps) {
  const [data, setData] = useState<{
    total_sales: number
    current_badge: BadgeReward | null
    next_badge: BadgeReward | null
    badges: BadgeReward[]
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  void initialSales

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    fetch('/api/goals')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = await res.json()
        if (typeof json?.total_sales !== 'number') throw new Error('Resposta inválida')
        setData(json)
      })
      .catch(() => setError('Falha ao carregar a meta de vendas.'))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { load() }, [load])

  if (loading && !data) {
    return (
      <div className="bg-card rounded-2xl p-5 border border-border shadow-sm h-full flex items-center justify-center min-h-[200px]" aria-busy="true" aria-label="Carregando meta de vendas">
        <div className="w-8 h-8 border-[3px] border-orange-200 dark:border-orange-500/20 border-t-orange-600 rounded-full animate-spin" aria-hidden="true" />
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="bg-card rounded-2xl p-5 border border-border shadow-sm h-full flex flex-col items-center justify-center gap-3 min-h-[200px] text-center">
        <p className="text-xs font-semibold text-muted">{error || 'Meta de vendas indisponível.'}</p>
        <button
          onClick={load}
          className="flex min-h-9 items-center px-3 text-xs font-bold text-orange-700 dark:text-orange-300 hover:underline"
        >
          Tentar novamente
        </button>
      </div>
    )
  }

  const totalSales = data.total_sales
  const currentBadge = data.current_badge
  const nextBadge = data.next_badge

  // Progresso para o próximo badge, clamp 0–100 e sem divisão por zero
  const progressBase = currentBadge?.min_sales || 0
  const progressRange = nextBadge ? nextBadge.min_sales - progressBase : 0
  const progressPct = !nextBadge
    ? 100
    : progressRange <= 0
      ? (totalSales >= nextBadge.min_sales ? 100 : 0)
      : Math.min(100, Math.max(0, ((totalSales - progressBase) / progressRange) * 100))

  const BadgeIcon = currentBadge
    ? ICON_MAP[currentBadge.icon_name] || Target
    : Target

  return (
    <div className="bg-card rounded-2xl p-5 border border-border shadow-sm h-full flex flex-col justify-between relative overflow-hidden">
      <div className="flex items-center justify-between mb-3 relative z-10">
        <span className="text-xs font-bold text-muted uppercase tracking-wider">Meta de Vendas</span>
        {currentBadge && (
          <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 px-2.5 py-0.5 rounded-full border border-emerald-500/20">
            <TrendingUp className="h-3 w-3" />
            {currentBadge.label}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-12 items-center gap-4 my-auto relative z-10">
        {/* Left: Donut chart */}
        <div className="sm:col-span-5 flex flex-col items-center justify-center">
          <div className="relative w-24 h-24 shrink-0" role="progressbar" aria-label="Progresso da meta de vendas" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progressPct)} aria-valuetext={`${progressPct.toFixed(0)}% da meta`}>
            <svg className="w-full h-full transform -rotate-90" viewBox="0 0 100 100">
              <circle cx="50" cy="50" fill="none" r="40" stroke="currentColor" className="text-surface border-border" strokeWidth="9" />
              <circle
                className="transition-[stroke-dashoffset] duration-700 ease-out text-primary"
                cx="50" cy="50" fill="none" r="40"
                stroke="currentColor"
                strokeDasharray="251.2"
                strokeDashoffset={251.2 - (251.2 * progressPct) / 100}
                strokeLinecap="round"
                strokeWidth="9"
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="text-xl font-black text-foreground leading-none tabular-nums">{progressPct.toFixed(0)}%</span>
              <span className="text-[10px] font-medium text-muted mt-0.5">da meta</span>
            </div>
          </div>
        </div>

        {/* Right: Badge info */}
        <div className="sm:col-span-7 flex flex-col items-center sm:items-start text-center sm:text-left min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <div className="p-2 rounded-xl bg-primary/10 text-primary border border-primary/20">
              <BadgeIcon className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-black text-foreground">
                {currentBadge?.label || 'Iniciante'}
              </p>
              <p className="text-[11px] text-muted">{currentBadge ? 'Excelente progresso!' : 'Começando agora'}</p>
            </div>
          </div>

          <div className="mt-2 w-full pt-2 border-t border-border/50">
            <p className="text-xs font-bold text-foreground">
              {formatCompact(totalSales)}
              {nextBadge && (
                <span className="text-muted font-normal"> / {formatCompact(nextBadge.min_sales)}</span>
              )}
            </p>
            {nextBadge && (
              <p title={`Próximo nível: ${nextBadge.label} (${formatCompact(nextBadge.min_sales)})`} className="text-[11px] text-orange-700 dark:text-orange-300 font-semibold mt-0.5 truncate">
                Próximo nível: {nextBadge.label} ({formatCompact(nextBadge.min_sales)})
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Link para página completa */}
      <Link
        href="/dashboard/goals"
        className="mt-4 flex min-h-9 items-center justify-center gap-1 text-[11px] font-bold text-orange-700 dark:text-orange-300 hover:underline transition-colors relative z-10"
      >
        Ver todas conquistas
        <ChevronRight className="h-3 w-3" />
      </Link>
    </div>
  )
}
