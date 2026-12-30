'use client'

import { useState } from 'react'
import {
  providerNoticeForCurrency,
  type CurrencyCode,
} from '@/lib/stripe-usd'

const inputClass =
  'h-12 w-full rounded-xl border-0 bg-surface px-4 text-sm font-medium text-foreground outline-none transition placeholder:text-muted focus:bg-card focus:ring-2 focus:ring-orange-500/20'

/**
 * Seletor de moeda do plano com aviso do provedor logo abaixo.
 * A moeda escolhe o caixa: real processa pelo Asaas, dólar pelo Stripe.
 * Com a venda em dólar desligada, a opção dólar fica desabilitada e o
 * servidor recusa plano USD de qualquer forma.
 */
export function PlanCurrencyField({
  stripeUsdEnabled,
}: {
  stripeUsdEnabled: boolean
}) {
  const [currency, setCurrency] = useState<CurrencyCode>('BRL')

  return (
    <label className="block">
      <span className="mb-2 block text-sm font-medium text-foreground">
        Moeda
      </span>
      <select
        name="currency"
        className={inputClass}
        value={currency}
        onChange={e => setCurrency(e.target.value as CurrencyCode)}
      >
        <option value="BRL">Real (BRL)</option>
        <option value="USD" disabled={!stripeUsdEnabled}>
          {stripeUsdEnabled ? 'Dólar (USD)' : 'Dólar (USD) — em breve'}
        </option>
      </select>
      <span aria-live="polite" className="mt-2 block text-xs leading-5 text-muted">
        {providerNoticeForCurrency(currency)}
      </span>
    </label>
  )
}
