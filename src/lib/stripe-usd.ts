// Fundação da venda em dólar via Stripe (Etapa 1 do plano
// PLANO-STRIPE-FLOWYN-USD.md).
//
// Esta etapa NÃO cobra nada: não há rota de checkout, webhook nem chamada
// ao Stripe aqui. Só a chave liga/desliga (desligada por padrão), os tipos
// de moeda da v1 e a formatação de valores em centavos por moeda.
// O fluxo Asaas em real não é tocado.

export type CurrencyCode = 'BRL' | 'USD'

export const SUPPORTED_CURRENCIES: readonly CurrencyCode[] = ['BRL', 'USD']

export function isSupportedCurrency(value: unknown): value is CurrencyCode {
  return value === 'BRL' || value === 'USD'
}

/**
 * Chave liga/desliga da venda em dólar.
 * Nasce desligada: só o valor exato "true" liga. Ausente, vazio, "1",
 * "TRUE" ou qualquer outro valor mantém desligado (falha fechado).
 */
export function isStripeUsdEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.STRIPE_USD_ENABLED === 'true'
}

export type PaymentProvider = 'asaas' | 'stripe'

/**
 * Regra aprovada: a moeda do plano escolhe o provedor.
 * Real cobra pelo Asaas; dólar cobra pelo Stripe. Nunca o contrário.
 */
export function providerForCurrency(currency: CurrencyCode): PaymentProvider {
  return currency === 'USD' ? 'stripe' : 'asaas'
}

/** Aviso simples mostrado abaixo do seletor de moeda na criação do plano. */
export function providerNoticeForCurrency(currency: CurrencyCode): string {
  return currency === 'USD'
    ? 'Pagamentos em dólar serão processados pelo Stripe.'
    : 'Pagamentos em real serão processados pelo Asaas.'
}

/**
 * Plano em dólar só pode ser criado com a venda em dólar ligada.
 * Com a flag desligada, só real. Valor fora da v1 nunca cria.
 */
export function canCreatePlanWithCurrency(
  currency: unknown,
  env: Record<string, string | undefined> = process.env,
): currency is CurrencyCode {
  if (!isSupportedCurrency(currency)) return false
  if (currency === 'USD') return isStripeUsdEnabled(env)
  return true
}

const LOCALE_BY_CURRENCY: Record<CurrencyCode, string> = {
  BRL: 'pt-BR',
  USD: 'es',
}

/**
 * Formata centavos inteiros na moeda declarada.
 * Ex.: formatMoneyCents(1799, 'USD') -> "17,99 US$" (locale es)
 *      formatMoneyCents(1799, 'BRL') -> "R$ 17,99"
 * Recusa valor não inteiro ou não finito: dinheiro não passa por float.
 */
export function formatMoneyCents(cents: number, currency: CurrencyCode): string {
  if (!Number.isInteger(cents)) {
    throw new Error(`formatMoneyCents: cents must be an integer, got ${cents}`)
  }
  if (!isSupportedCurrency(currency)) {
    throw new Error(`formatMoneyCents: unsupported currency ${String(currency)}`)
  }
  return new Intl.NumberFormat(LOCALE_BY_CURRENCY[currency], {
    style: 'currency',
    currency,
  }).format(cents / 100)
}
