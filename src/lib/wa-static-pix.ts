// Funil "material antes do pagamento": Pix sem nome/CPF/e-mail do comprador.
//
// A cobrança é um QR Code Pix estático único por pedido (Asaas
// POST /v3/pix/qrCodes/static, allowsMultiplePayments=false). Não existe
// cliente nem cobrança prévia na Asaas: quando o pagamento entra, a Asaas
// cria a cobrança e o webhook traz o pixQrCodeId, que é o vínculo com o
// pedido gravado em tracking_params.pix_qr_code_id.

export const WA_STATIC_PIX_MODE = 'static_no_customer_data'
export const WA_STATIC_PIX_EXPIRATION_SECONDS = 48 * 60 * 60

export type PixAddressKey = {
  id?: string
  key?: string
  type?: string
  status?: string
}

// Escolhe uma chave ativa da conta. Prefere EVP (aleatória) para não expor
// CPF/e-mail/telefone do produtor no copia e cola; qualquer ativa serve.
export function pickPixAddressKey(keys: PixAddressKey[] | null | undefined): string | null {
  const active = (keys ?? []).filter(k => k && typeof k.key === 'string' && k.key.length > 0 && (k.status === 'ACTIVE' || !k.status))
  if (active.length === 0) return null
  const evp = active.find(k => k.type === 'EVP')
  return (evp ?? active[0]).key as string
}

export function isStaticPixOrder(trackingParams: unknown): boolean {
  if (!trackingParams || typeof trackingParams !== 'object') return false
  const params = trackingParams as Record<string, unknown>
  return params.wa_pix_mode === WA_STATIC_PIX_MODE
}

export function staticPixExpiresAt(nowMs: number): string {
  return new Date(nowMs + WA_STATIC_PIX_EXPIRATION_SECONDS * 1000).toISOString()
}

export function isStaticPixExpired(trackingParams: unknown, nowMs: number): boolean {
  if (!trackingParams || typeof trackingParams !== 'object') return false
  const expiresAt = (trackingParams as Record<string, unknown>).pix_expires_at
  if (typeof expiresAt !== 'string') return false
  const parsed = Date.parse(expiresAt)
  return Number.isFinite(parsed) && parsed <= nowMs
}

const PAID_PROVIDER_STATUSES = new Set(['CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH'])

export type StaticPixWebhookCheck =
  | { ok: true }
  | { ok: false; reason: 'qr_mismatch' | 'value_mismatch' | 'status_not_paid' | 'invalid_value' }

// Validação do pagamento recebido contra o pedido, antes de marcar venda.
// QR desconhecido é resolvido antes (sem pedido, nada é marcado); aqui o
// pixQrCodeId verificado na Asaas precisa ser o do pedido, o valor precisa
// bater com o preço resolvido no servidor e o status precisa ser de pago.
export function checkStaticPixPayment(input: {
  expectedPixQrCodeId: string | null | undefined
  verifiedPixQrCodeId: string | null | undefined
  expectedAmount: number | null | undefined
  verifiedValue: number | null | undefined
  verifiedStatus: string | null | undefined
}): StaticPixWebhookCheck {
  if (!input.expectedPixQrCodeId || !input.verifiedPixQrCodeId || input.expectedPixQrCodeId !== input.verifiedPixQrCodeId) {
    return { ok: false, reason: 'qr_mismatch' }
  }
  if (typeof input.verifiedValue !== 'number' || !Number.isFinite(input.verifiedValue)) {
    return { ok: false, reason: 'invalid_value' }
  }
  if (typeof input.expectedAmount !== 'number' || Math.abs(input.expectedAmount - input.verifiedValue) > 0.01) {
    return { ok: false, reason: 'value_mismatch' }
  }
  if (!input.verifiedStatus || !PAID_PROVIDER_STATUSES.has(input.verifiedStatus)) {
    return { ok: false, reason: 'status_not_paid' }
  }
  return { ok: true }
}

// Separação material principal x bônus neste funil: o primeiro arquivo
// entregável é o material principal (liberado antes do pagamento) e os
// demais são bônus (só após pagamento confirmado). Se o produto usa
// delivery_url como material principal, todos os arquivos são bônus.
// Produtor deve ordenar deliverable_file_paths nessa ordem.
export function splitDeliverablePaths(
  deliveryUrl: string | null | undefined,
  filePaths: string[] | null | undefined,
): { mainPaths: string[]; bonusPaths: string[] } {
  const paths = Array.isArray(filePaths) ? filePaths.filter(path => typeof path === 'string' && path.length > 0) : []
  if (deliveryUrl) return { mainPaths: [], bonusPaths: paths }
  return { mainPaths: paths.slice(0, 1), bonusPaths: paths.slice(1) }
}
