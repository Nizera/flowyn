'use client'

import { useState } from 'react'
import { Loader2, Pencil, Plus, Tag, Trash2 } from 'lucide-react'
import type { CouponInput } from './actions'

export interface CouponRow {
  id: string
  code: string
  discount_type: 'percent' | 'fixed'
  discount_value: number
  plan_ids: string[] | null
  expires_at: string | null
  max_uses: number | null
  is_active: boolean
  confirmed_uses: number
}

interface PlanRow {
  id: string
  name: string
  price: number
  billing_type: string
}

interface Props {
  coupons: CouponRow[]
  plans: PlanRow[]
  productId: string
  unavailable: boolean
  createCoupon: (productId: string, data: CouponInput) => Promise<void>
  updateCoupon: (id: string, productId: string, data: CouponInput) => Promise<void>
  deleteCoupon: (id: string, productId: string) => Promise<void>
}

const inputClass = 'h-11 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:ring-2 focus:ring-orange-500/30'
const labelClass = 'mb-1.5 block text-sm font-semibold text-foreground'

function money(value: number) {
  return value.toFixed(2).replace('.', ',')
}

export function CouponManager({ coupons, plans, productId, unavailable, createCoupon, updateCoupon, deleteCoupon }: Props) {
  const [editing, setEditing] = useState<CouponRow | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [code, setCode] = useState('')
  const [discountType, setDiscountType] = useState<'percent' | 'fixed'>('percent')
  const [discountValue, setDiscountValue] = useState('')
  const [planIds, setPlanIds] = useState<string[]>([])
  const [expiresAt, setExpiresAt] = useState('')
  const [maxUses, setMaxUses] = useState('')
  const [isActive, setIsActive] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function openNew() {
    setEditing(null)
    setCode('')
    setDiscountType('percent')
    setDiscountValue('')
    setPlanIds([])
    setExpiresAt('')
    setMaxUses('')
    setIsActive(true)
    setError(null)
    setShowForm(true)
  }

  function openEdit(coupon: CouponRow) {
    setEditing(coupon)
    setCode(coupon.code)
    setDiscountType(coupon.discount_type)
    setDiscountValue(String(coupon.discount_value))
    setPlanIds(coupon.plan_ids ?? [])
    setExpiresAt(coupon.expires_at ? coupon.expires_at.slice(0, 10) : '')
    setMaxUses(coupon.max_uses ? String(coupon.max_uses) : '')
    setIsActive(coupon.is_active)
    setError(null)
    setShowForm(true)
  }

  async function handleSave() {
    setSaving(true)
    setError(null)
    const data: CouponInput = {
      code,
      discount_type: discountType,
      discount_value: Number(discountValue.replace(',', '.')),
      plan_ids: planIds,
      expires_at: expiresAt ? new Date(`${expiresAt}T23:59:59-03:00`).toISOString() : null,
      max_uses: maxUses ? Number(maxUses) : null,
      is_active: isActive,
    }
    try {
      if (editing) await updateCoupon(editing.id, productId, data)
      else await createCoupon(productId, data)
      setShowForm(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar cupom.')
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(coupon: CouponRow) {
    if (!window.confirm(`Excluir o cupom ${coupon.code}?`)) return
    setError(null)
    try {
      await deleteCoupon(coupon.id, productId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir cupom.')
    }
  }

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-foreground">
            <Tag className="h-5 w-5 text-orange-600" /> Cupons de desconto
          </h2>
          <p className="mt-1 text-sm text-muted">
            Crie códigos para clientes específicos usarem no checkout. O desconto incide sobre o subtotal (produto + order bumps).
          </p>
        </div>
        <button
          type="button"
          onClick={openNew}
          disabled={unavailable}
          className="flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-4 w-4" /> Novo cupom
        </button>
      </div>

      {unavailable && (
        <p role="alert" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
          Cupons ainda não estão disponíveis neste ambiente. Assim que a estrutura for ativada, esta tela passa a funcionar.
        </p>
      )}

      {error && !showForm && (
        <p role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</p>
      )}

      {showForm && (
        <div className="mt-5 rounded-2xl border border-border bg-background p-5">
          <h3 className="font-bold text-foreground">{editing ? `Editar ${editing.code}` : 'Novo cupom'}</h3>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="coupon-code" className={labelClass}>Código</label>
              <input id="coupon-code" value={code} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="CEIA10" maxLength={40} className={`${inputClass} uppercase`} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="coupon-type" className={labelClass}>Tipo</label>
                <select id="coupon-type" value={discountType} onChange={e => setDiscountType(e.target.value as 'percent' | 'fixed')} className={inputClass}>
                  <option value="percent">Percentual (%)</option>
                  <option value="fixed">Valor fixo (R$)</option>
                </select>
              </div>
              <div>
                <label htmlFor="coupon-value" className={labelClass}>{discountType === 'percent' ? 'Desconto (%)' : 'Desconto (R$)'}</label>
                <input id="coupon-value" value={discountValue} onChange={e => setDiscountValue(e.target.value)} inputMode="decimal" placeholder={discountType === 'percent' ? '10' : '5,00'} className={inputClass} />
              </div>
            </div>
            <div>
              <label htmlFor="coupon-expires" className={labelClass}>Validade (opcional)</label>
              <input id="coupon-expires" type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label htmlFor="coupon-max-uses" className={labelClass}>Limite de usos (opcional)</label>
              <input id="coupon-max-uses" value={maxUses} onChange={e => setMaxUses(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="Sem limite" className={inputClass} />
            </div>
          </div>

          {plans.length > 0 && (
            <fieldset className="mt-4">
              <legend className={labelClass}>Planos (nenhum marcado = todos os planos avulsos)</legend>
              <div className="flex flex-wrap gap-2">
                {plans.map(plan => {
                  const selected = planIds.includes(plan.id)
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setPlanIds(prev => selected ? prev.filter(id => id !== plan.id) : [...prev, plan.id])}
                      className={`rounded-full border px-3 py-1.5 text-sm font-semibold transition ${selected ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-border text-muted hover:text-foreground'}`}
                    >
                      {plan.name} · R$ {money(Number(plan.price))}
                    </button>
                  )
                })}
              </div>
            </fieldset>
          )}

          <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm font-semibold text-foreground">
            <input type="checkbox" checked={isActive} onChange={e => setIsActive(e.target.checked)} className="h-4 w-4 accent-orange-600" />
            Cupom ativo
          </label>

          {error && <p role="alert" className="mt-3 text-sm font-medium text-red-600">{error}</p>}

          <div className="mt-5 flex gap-2">
            <button type="button" onClick={() => void handleSave()} disabled={saving} className="flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-orange-700 disabled:opacity-50">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {editing ? 'Salvar alterações' : 'Criar cupom'}
            </button>
            <button type="button" onClick={() => setShowForm(false)} className="rounded-xl border border-border px-4 py-2.5 text-sm font-bold text-foreground transition hover:bg-surface">
              Cancelar
            </button>
          </div>
        </div>
      )}

      {!unavailable && coupons.length === 0 && !showForm && (
        <p className="mt-6 rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted">
          Nenhum cupom criado ainda para este produto.
        </p>
      )}

      {coupons.length > 0 && (
        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <caption className="sr-only">Cupons deste produto</caption>
            <thead>
              <tr className="border-b border-border text-muted">
                <th scope="col" className="py-2 pr-4 font-semibold">Código</th>
                <th scope="col" className="py-2 pr-4 font-semibold">Desconto</th>
                <th scope="col" className="py-2 pr-4 font-semibold">Usos</th>
                <th scope="col" className="py-2 pr-4 font-semibold">Validade</th>
                <th scope="col" className="py-2 pr-4 font-semibold">Status</th>
                <th scope="col" className="py-2 font-semibold"><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {coupons.map(coupon => (
                <tr key={coupon.id} className="border-b border-border">
                  <td className="py-3 pr-4 font-bold text-foreground">{coupon.code}</td>
                  <td className="py-3 pr-4 text-foreground">
                    {coupon.discount_type === 'percent' ? `${coupon.discount_value}%` : `R$ ${money(Number(coupon.discount_value))}`}
                  </td>
                  <td className="py-3 pr-4 text-foreground">
                    {coupon.confirmed_uses}{coupon.max_uses ? ` / ${coupon.max_uses}` : ''}
                  </td>
                  <td className="py-3 pr-4 text-foreground">
                    {coupon.expires_at ? new Date(coupon.expires_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'Sem vencimento'}
                  </td>
                  <td className="py-3 pr-4">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${coupon.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-surface text-muted'}`}>
                      {coupon.is_active ? 'Ativo' : 'Inativo'}
                    </span>
                  </td>
                  <td className="py-3">
                    <div className="flex justify-end gap-1">
                      <button type="button" aria-label={`Editar ${coupon.code}`} onClick={() => openEdit(coupon)} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted transition hover:bg-surface hover:text-foreground">
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button type="button" aria-label={`Excluir ${coupon.code}`} onClick={() => void handleDelete(coupon)} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted transition hover:bg-red-50 hover:text-red-600">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
