'use client'

import { useState, useRef, useEffect } from 'react'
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
    <div className="flex flex-wrap items-center gap-2">
      {/* Date Presets */}
      <div className="flex max-w-full items-center gap-1 overflow-x-auto pb-1 -mb-1" role="group" aria-label="Período">
        {DATE_PRESETS.map(preset => (
          <button
            key={preset.label}
            aria-pressed={activePreset?.label === preset.label}
            onClick={() => onDateRangeChange(applyDatePreset(preset))}
            className={`min-h-9 shrink-0 whitespace-nowrap px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
              activePreset?.label === preset.label
                ? 'bg-orange-600 text-white'
                : 'bg-card text-muted border border-border hover:bg-surface hover:text-foreground'
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Custom Date Range */}
      <div className="relative" ref={dateRef}>
        <button
          aria-haspopup="dialog"
          aria-expanded={showDatePicker}
          onClick={() => { setShowDatePicker(!showDatePicker); setShowCampaignPicker(false) }}
          className="flex min-h-9 items-center gap-2 px-3 py-1.5 text-xs font-bold text-muted bg-card border border-border rounded-lg hover:bg-surface hover:text-foreground transition-colors"
        >
          <Calendar className="w-3.5 h-3.5" />
          {formatDateRange(dateRange.from, dateRange.to)}
          <ChevronDown className="w-3 h-3" />
        </button>
        {showDatePicker && (
          <div role="dialog" aria-label="Período personalizado" className="absolute top-full left-0 mt-1 w-80 max-w-[calc(100vw-2rem)] bg-card border border-border rounded-xl shadow-xl z-50 p-5 overflow-hidden">
            <p className="text-[10px] font-bold text-muted uppercase tracking-wider mb-2">Período personalizado</p>
            <div className="flex gap-2 mb-5">
              <div className="flex-1 min-w-0">
                <label htmlFor="dashboard-date-from" className="block text-[11px] font-semibold text-muted mb-1.5">De</label>
                <input
                  id="dashboard-date-from"
                  type="date"
                  value={dateRange.from}
                  onChange={e => { if (e.target.value) onDateRangeChange({ ...dateRange, from: e.target.value }) }}
                  className="w-full px-2.5 py-2 text-[13px] border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500 bg-background text-foreground [color-scheme:dark]"
                />
              </div>
              <div className="flex-1 min-w-0">
                <label htmlFor="dashboard-date-to" className="block text-[11px] font-semibold text-muted mb-1.5">Até</label>
                <input
                  id="dashboard-date-to"
                  type="date"
                  value={dateRange.to}
                  onChange={e => { if (e.target.value) onDateRangeChange({ ...dateRange, to: e.target.value }) }}
                  className="w-full px-2.5 py-2 text-[13px] border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500 bg-background text-foreground [color-scheme:dark]"
                />
              </div>
            </div>
            <div className="border-t border-border pt-3">
              <p className="text-[10px] font-bold text-muted uppercase tracking-wider mb-2">Atalhos</p>
              <div className="grid grid-cols-2 gap-1">
                {DATE_PRESETS.map(preset => (
                  <button
                    key={preset.label}
                    onClick={() => { onDateRangeChange(applyDatePreset(preset)); setShowDatePicker(false) }}
                    aria-pressed={activePreset?.label === preset.label}
                    className={`min-h-9 text-left px-3 py-2 text-xs font-semibold rounded-lg transition-colors ${
                      activePreset?.label === preset.label
                        ? 'bg-orange-600 text-white'
                        : 'text-foreground hover:bg-surface'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Divider */}
      <div className="hidden sm:block w-px h-5 bg-border" aria-hidden="true" />

      {/* Campaign Selector */}
      {campaigns.length > 0 && (
        <div className="relative" ref={campaignRef}>
          <button
            aria-haspopup="dialog"
            aria-expanded={showCampaignPicker}
            onClick={toggleCampaignPicker}
            className={`flex min-h-9 items-center gap-2 px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
              hasCampaignFilter
                ? 'bg-orange-600 text-white'
                : 'bg-card text-muted border border-border hover:bg-surface hover:text-foreground'
            }`}
          >
            <span className="max-w-[140px] truncate">
              {hasCampaignFilter
                ? `${selectedCampaigns.size} campanha${selectedCampaigns.size > 1 ? 's' : ''}`
                : 'Todas as campanhas'}
            </span>
            <ChevronDown className="w-3 h-3" />
          </button>
          {showCampaignPicker && (
            <div role="dialog" aria-label="Selecionar campanhas" className="absolute top-full left-0 mt-1 w-72 max-w-[calc(100vw-2rem)] bg-card border border-border rounded-xl shadow-lg z-50 overflow-hidden">
              <div className="py-2 max-h-64 overflow-y-auto">
                <button
                  aria-pressed={!hasDraftFilter}
                  onClick={() => setDraftCampaigns(null)}
                  className="w-full min-h-10 flex items-center gap-2 px-4 py-2 text-sm text-foreground hover:bg-surface transition-colors text-left"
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
                      className="w-full min-h-10 flex items-center gap-2 px-4 py-2 text-sm text-foreground hover:bg-surface transition-colors text-left"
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
                    className="min-h-9 px-3 py-1.5 text-xs font-bold text-muted rounded-lg hover:bg-surface hover:text-foreground transition-colors"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={applyCampaigns}
                    className="min-h-9 px-3 py-1.5 text-xs font-bold bg-orange-600 text-white rounded-lg hover:bg-orange-700 transition-colors"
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
          className="flex min-h-9 items-center gap-1 px-2 py-1.5 text-xs font-bold text-rose-700 dark:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-colors"
        >
          <X className="w-3 h-3" />
          Limpar
        </button>
      )}
    </div>
  )
}
