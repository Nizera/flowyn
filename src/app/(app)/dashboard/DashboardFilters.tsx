'use client'

import { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { Calendar, ChevronDown, Check, X } from 'lucide-react'

function todayBr(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
}

// Aritmética sobre YYYY-MM-DD (meio-dia UTC) para não deslocar por fuso.
// "Últimos N dias" é inclusivo: N dias terminando hoje (início = hoje − (N−1)).
function addDays(dateStr: string, delta: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + delta)
  return d.toISOString().slice(0, 10)
}

function getDefaultDateRange() {
  const today = todayBr()
  return { from: addDays(today, -6), to: today }
}

const DATE_PRESETS = [
  { label: 'Hoje', days: 1 },
  { label: 'Últimos 7 dias', days: 7 },
  { label: 'Últimos 14 dias', days: 14 },
  { label: 'Últimos 30 dias', days: 30 },
  { label: 'Últimos 90 dias', days: 90 },
  { label: 'Este mês', days: 'month' as const },
  { label: 'Mês passado', days: 'lastmonth' as const },
]

function formatDateRange(from: string, to: string) {
  const fmt = (d: string) => {
    const [y, m, day] = d.split('-')
    return `${day}/${m}`
  }
  return `${fmt(from)} – ${fmt(to)}`
}

function applyDatePreset(preset: typeof DATE_PRESETS[number]): { from: string; to: string } {
  const today = todayBr()
  if (preset.days === 'month') {
    return { from: `${today.slice(0, 7)}-01`, to: today }
  }
  if (preset.days === 'lastmonth') {
    const firstOfThisMonth = `${today.slice(0, 7)}-01`
    const lastOfLastMonth = addDays(firstOfThisMonth, -1)
    return { from: `${lastOfLastMonth.slice(0, 7)}-01`, to: lastOfLastMonth }
  }
  // Inclusivo: "Últimos 7 dias" = hoje e os 6 anteriores.
  return { from: addDays(today, -((preset.days as number) - 1)), to: today }
}


// Aba deslizante dos presets de período: um indicador em gradiente
// laranja→âmbar desliza (260ms) até o preset ativo, medido pela posição
// real do botão (funciona na grade mobile e na linha desktop, sem deslocar
// o layout). Sem preset ativo (período personalizado) o indicador some.
// A lógica de filtro/datas não muda: só o fundo do botão ativo vira o pill.
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function PresetGroup({
  activeLabel,
  onSelect,
  containerClassName,
  buttonClassName,
  ariaLabel,
}: {
  activeLabel: string | undefined
  onSelect: (preset: typeof DATE_PRESETS[number]) => void
  containerClassName: string
  buttonClassName: string
  ariaLabel: string
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [pill, setPill] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  // Só anima depois da primeira medição, para não deslizar vindo do canto.
  const [ready, setReady] = useState(false)
  const activeIndex = DATE_PRESETS.findIndex(preset => preset.label === activeLabel)

  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    function measure() {
      const button = activeIndex >= 0 ? buttonRefs.current[activeIndex] : null
      if (!button) {
        setPill(null)
        return
      }
      setPill({
        left: button.offsetLeft,
        top: button.offsetTop,
        width: button.offsetWidth,
        height: button.offsetHeight,
      })
    }
    measure()
    const frame = requestAnimationFrame(() => setReady(true))
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [activeIndex])

  return (
    <div ref={containerRef} className={`relative ${containerClassName}`} role="group" aria-label={ariaLabel}>
      <span
        aria-hidden="true"
        className="flowyn-preset-pill"
        data-ready={ready || undefined}
        style={pill ? { ...pill, opacity: 1 } : { opacity: 0 }}
      />
      {DATE_PRESETS.map((preset, index) => {
        const isActive = preset.label === activeLabel
        return (
          <button
            key={preset.label}
            ref={element => { buttonRefs.current[index] = element }}
            aria-pressed={isActive}
            onClick={() => onSelect(preset)}
            className={`relative z-10 transition-colors duration-200 ${buttonClassName} ${
              isActive ? 'text-white' : 'text-muted hover:bg-surface/70 hover:text-foreground'
            }`}
          >
            {preset.label}
          </button>
        )
      })}
    </div>
  )
}

type CampaignOption = { campaign_id: string; name: string }

interface DashboardFiltersProps {
  dateRange: { from: string; to: string }
  onDateRangeChange: (range: { from: string; to: string }) => void
  selectedCampaigns: Set<string> | null
  onCampaignsChange: (ids: Set<string> | null) => void
  campaigns: CampaignOption[]
}

export function DashboardFilters({
  dateRange,
  onDateRangeChange,
  selectedCampaigns,
  onCampaignsChange,
  campaigns,
}: DashboardFiltersProps) {
  const [showDatePicker, setShowDatePicker] = useState(false)
  const [showCampaignPicker, setShowCampaignPicker] = useState(false)
  // Seleção em rascunho enquanto o seletor está aberto: marcar/desmarcar
  // campanhas é só estado local e não dispara refetch da tela a cada clique.
  // O filtro aplicado (e persistido pelo pai) só muda ao clicar em "Aplicar".
  const [draftCampaigns, setDraftCampaigns] = useState<Set<string> | null>(selectedCampaigns)
  const dateRef = useRef<HTMLDivElement>(null)
  const campaignRef = useRef<HTMLDivElement>(null)

  function toggleCampaignPicker() {
    if (!showCampaignPicker) {
      // Ao abrir, o rascunho parte da seleção aplicada.
      setDraftCampaigns(selectedCampaigns ? new Set(selectedCampaigns) : null)
    }
    setShowCampaignPicker(!showCampaignPicker)
    setShowDatePicker(false)
  }

  function applyCampaigns() {
    onCampaignsChange(draftCampaigns && draftCampaigns.size > 0 ? draftCampaigns : null)
    setShowCampaignPicker(false)
  }

  function cancelCampaigns() {
    setDraftCampaigns(selectedCampaigns ? new Set(selectedCampaigns) : null)
    setShowCampaignPicker(false)
  }

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (dateRef.current && !dateRef.current.contains(e.target as Node)) setShowDatePicker(false)
      if (campaignRef.current && !campaignRef.current.contains(e.target as Node)) setShowCampaignPicker(false)
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') { setShowDatePicker(false); setShowCampaignPicker(false) }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [])

  const activePreset = DATE_PRESETS.find(p => {
    const applied = applyDatePreset(p)
    return applied.from === dateRange.from && applied.to === dateRange.to
  })

  const hasCampaignFilter = selectedCampaigns !== null && selectedCampaigns.size > 0
  const hasDraftFilter = draftCampaigns !== null && draftCampaigns.size > 0

  return (
    <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
      {/* Date Presets */}
      <PresetGroup
        activeLabel={activePreset?.label}
        onSelect={preset => onDateRangeChange(applyDatePreset(preset))}
        ariaLabel="Período"
        containerClassName="grid grid-cols-3 gap-1.5 rounded-2xl border border-border bg-card p-1.5 [&>*:last-child]:col-span-3 sm:flex sm:flex-wrap sm:items-center sm:gap-1 sm:rounded-xl sm:p-1 sm:[&>*:last-child]:col-span-1"
        buttonClassName="flex min-h-11 items-center justify-center rounded-xl px-2 py-2 text-center text-[13px] font-bold leading-tight sm:min-h-9 sm:whitespace-nowrap sm:rounded-lg sm:px-3 sm:py-1.5 sm:text-xs"
      />

      <div className="flex items-stretch gap-2 sm:contents">
      {/* Custom Date Range */}
      <div className="relative min-w-0 flex-1 sm:flex-none" ref={dateRef}>
        <button
          aria-haspopup="dialog"
          aria-expanded={showDatePicker}
          onClick={() => { setShowDatePicker(!showDatePicker); setShowCampaignPicker(false) }}
          className="flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-border bg-card px-3 py-2 text-[13px] font-bold text-muted transition-colors hover:bg-surface hover:text-foreground sm:min-h-9 sm:w-auto sm:rounded-lg sm:py-1.5 sm:text-xs"
        >
          <Calendar className="h-4 w-4 shrink-0" />
          {formatDateRange(dateRange.from, dateRange.to)}
          <ChevronDown className="w-3 h-3" />
        </button>
        {showDatePicker && (
          <div role="dialog" aria-label="Período personalizado" className="flowyn-glass-popover absolute left-0 top-full z-50 mt-2 w-[calc(100vw-2rem)] max-w-sm overflow-hidden rounded-2xl border border-border bg-card p-4 shadow-xl max-sm:fixed max-sm:left-4 max-sm:right-4 max-sm:w-auto sm:w-80 sm:p-5">
            <p className="text-[10px] font-bold text-muted uppercase tracking-wider mb-2">Período personalizado</p>
            <div className="mb-5 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="dashboard-date-from" className="mb-1.5 block text-xs font-semibold text-muted">De</label>
                <input
                  id="dashboard-date-from"
                  type="date"
                  value={dateRange.from}
                  onChange={e => { if (e.target.value) onDateRangeChange({ ...dateRange, from: e.target.value }) }}
                  className="h-12 w-full rounded-xl border border-border bg-background/70 px-3 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-orange-500 sm:h-10 sm:rounded-lg sm:text-sm"
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="dashboard-date-to" className="mb-1.5 block text-xs font-semibold text-muted">Até</label>
                <input
                  id="dashboard-date-to"
                  type="date"
                  value={dateRange.to}
                  onChange={e => { if (e.target.value) onDateRangeChange({ ...dateRange, to: e.target.value }) }}
                  className="h-12 w-full rounded-xl border border-border bg-background/70 px-3 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-orange-500 sm:h-10 sm:rounded-lg sm:text-sm"
                />
              </div>
            </div>
            <div className="border-t border-border pt-3">
              <p className="text-[10px] font-bold text-muted uppercase tracking-wider mb-2">Atalhos</p>
              <PresetGroup
                activeLabel={activePreset?.label}
                onSelect={preset => { onDateRangeChange(applyDatePreset(preset)); setShowDatePicker(false) }}
                ariaLabel="Atalhos de período"
                containerClassName="grid grid-cols-2 gap-1.5 rounded-2xl border border-border bg-card p-1.5"
                buttonClassName="flex min-h-11 items-center rounded-xl px-3 py-2 text-left text-[13px] font-semibold leading-tight sm:min-h-9 sm:rounded-lg sm:text-xs"
              />
            </div>
          </div>
        )}
      </div>

      {/* Divider */}
      <div className="hidden sm:block w-px h-5 bg-border" aria-hidden="true" />

      {/* Campaign Selector */}
      {campaigns.length > 0 && (
        <div className="relative min-w-0 flex-1 sm:flex-none" ref={campaignRef}>
          <button
            aria-haspopup="dialog"
            aria-expanded={showCampaignPicker}
            onClick={toggleCampaignPicker}
            className={`flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-[13px] font-bold transition-colors sm:min-h-9 sm:w-auto sm:rounded-lg sm:py-1.5 sm:text-xs ${
              hasCampaignFilter
                ? 'bg-gradient-to-r from-[#ff5a00] to-[#ffa500] text-white shadow-[0_8px_20px_rgba(255,106,0,0.28)]'
                : 'bg-card text-muted border border-border hover:bg-surface hover:text-foreground'
            }`}
          >
            <span className="min-w-0 truncate sm:max-w-[140px]">
              {hasCampaignFilter
                ? `${selectedCampaigns.size} campanha${selectedCampaigns.size > 1 ? 's' : ''}`
                : 'Todas as campanhas'}
            </span>
            <ChevronDown className="w-3 h-3" />
          </button>
          {showCampaignPicker && (
            <div role="dialog" aria-label="Selecionar campanhas" className="flowyn-glass-popover absolute right-0 top-full z-50 mt-2 w-[calc(100vw-2rem)] max-w-sm overflow-hidden rounded-2xl border border-border bg-card shadow-xl max-sm:fixed max-sm:left-4 max-sm:right-4 max-sm:w-auto sm:left-0 sm:right-auto sm:w-72">
              <div className="py-2 max-h-64 overflow-y-auto">
                <button
                  aria-pressed={!hasDraftFilter}
                  onClick={() => setDraftCampaigns(null)}
                  className="flex min-h-11 w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-foreground transition-colors hover:bg-surface"
                >
                  <span className={`w-4 h-4 rounded border flex items-center justify-center ${
                    !hasDraftFilter ? 'bg-orange-500 border-orange-500' : 'border-border'
                  }`}>
                    {!hasDraftFilter && <Check className="w-3 h-3 text-white" />}
                  </span>
                  Todas as campanhas
                </button>
                <div className="border-t border-border my-1" />
                {campaigns.map(c => {
                  const isSelected = draftCampaigns?.has(c.campaign_id) ?? false
                  return (
                    <button
                      key={c.campaign_id}
                      onClick={() => {
                        const next = new Set<string>(draftCampaigns ?? [])
                        if (isSelected) {
                          next.delete(c.campaign_id)
                        } else {
                          next.add(c.campaign_id)
                        }
                        setDraftCampaigns(next.size > 0 ? next : null)
                      }}
                      aria-pressed={isSelected}
                      title={c.name || c.campaign_id}
                      className="flex min-h-11 w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-foreground transition-colors hover:bg-surface"
                    >
                      <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        isSelected ? 'bg-orange-500 border-orange-500' : 'border-border'
                      }`}>
                        {isSelected && <Check className="w-3 h-3 text-white" />}
                      </span>
                      <span className="truncate">{c.name || c.campaign_id}</span>
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2.5">
                <span className="text-[11px] font-semibold text-muted">
                  {hasDraftFilter
                    ? `${draftCampaigns.size} selecionada${draftCampaigns.size > 1 ? 's' : ''}`
                    : 'Todas'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={cancelCampaigns}
                    className="min-h-11 rounded-xl px-4 py-2 text-[13px] font-bold text-muted transition-colors hover:bg-surface hover:text-foreground sm:min-h-9 sm:rounded-lg sm:px-3 sm:py-1.5 sm:text-xs"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={applyCampaigns}
                    className="min-h-11 rounded-xl bg-gradient-to-r from-[#ff5a00] to-[#ffa500] px-4 py-2 text-[13px] font-bold text-white transition-opacity hover:opacity-90 sm:min-h-9 sm:rounded-lg sm:px-3 sm:py-1.5 sm:text-xs"
                  >
                    Aplicar
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Clear filters */}
      {(hasCampaignFilter || activePreset === undefined) && (
        <button
          onClick={() => {
            onDateRangeChange(getDefaultDateRange())
            onCampaignsChange(null)
          }}
          className="flex min-h-11 shrink-0 items-center gap-1 rounded-xl px-3 py-2 text-[13px] font-bold text-rose-700 transition-colors hover:bg-rose-500/10 dark:text-rose-400 sm:min-h-9 sm:rounded-lg sm:px-2 sm:py-1.5 sm:text-xs"
        >
          <X className="w-3 h-3" />
          Limpar
        </button>
      )}
      </div>
    </div>
  )
}
