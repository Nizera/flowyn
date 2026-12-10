import crypto from 'crypto'

// Helpers puros de matching CAPI (testáveis sem Supabase/Next).

export function sha256Hex(data: string): string {
  return crypto.createHash('sha256').update(data.toLowerCase().trim()).digest('hex')
}

/**
 * Normaliza telefone para o formato que a Meta espera (E.164 sem '+'):
 * número brasileiro local (10-11 dígitos) ganha o DDI 55; quem já vem
 * com DDI (12-13 dígitos começando com 55) é mantido.
 */
export function normalizePhoneWithDdi(phone?: string | null): string {
  if (!phone) return ''
  const digits = phone.replace(/\D/g, '')
  if (digits.length === 10 || digits.length === 11) return `55${digits}`
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) return digits
  return digits.length >= 8 ? digits : ''
}

export function countryFromPhone(normalizedPhone: string): string | null {
  return normalizedPhone.startsWith('55') && normalizedPhone.length >= 12 ? 'br' : null
}

/**
 * test_event_code só entra no payload fora de produção, ou em produção
 * apenas para pixels explicitamente allowlisted via env — nunca vaza
 * para todos os produtores por acidente.
 */
export function resolveTestEventCode(
  env: { NODE_ENV?: string; META_CAPI_TEST_EVENT_CODE?: string; META_CAPI_TEST_EVENT_PIXEL_IDS?: string },
  pixelId: string
): string | undefined {
  const code = env.META_CAPI_TEST_EVENT_CODE?.trim()
  if (!code) return undefined
  if (env.NODE_ENV !== 'production') return code
  const allowlist = (env.META_CAPI_TEST_EVENT_PIXEL_IDS || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
  return allowlist.includes(pixelId) ? code : undefined
}
