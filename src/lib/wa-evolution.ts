import 'server-only'

export const evolutionEnabled = process.env.WA_PROVIDER === 'evolution'
const prefix = 'flowyn-'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

function instanceName(id: string) {
  if (!uuid.test(id)) throw new Error('Invalid WhatsApp session ID')
  return prefix + id
}

export function evolutionSessionId(instance: unknown) {
  if (typeof instance !== 'string' || !instance.startsWith(prefix)) return null
  const id = instance.slice(prefix.length)
  return uuid.test(id) ? id : null
}

async function request<T>(path: string, method = 'GET', body?: object): Promise<T | null> {
  const url = process.env.EVOLUTION_API_URL
  const key = process.env.EVOLUTION_API_KEY
  if (!url || !key) throw new Error('Evolution API is not configured')
  const response = await fetch(new URL(path, url), {
    method,
    headers: { apikey: key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Evolution API HTTP ${response.status}`)
  return response.json() as Promise<T>
}

export async function evolutionState(id: string) {
  const result = await request<{ instance?: { state?: string } }>(`/instance/connectionState/${instanceName(id)}`)
  return result?.instance?.state ?? null
}

export async function pairEvolution(id: string) {
  const name = instanceName(id)
  const url = process.env.EVOLUTION_WEBHOOK_URL
  const token = process.env.EVOLUTION_WEBHOOK_SECRET
  if (!url || !token) throw new Error('Evolution webhook is not configured')
  if (!await evolutionState(id)) {
    await request('/instance/create', 'POST', { instanceName: name, integration: 'WHATSAPP-BAILEYS', qrcode: false })
  }

  const webhook = await request(`/webhook/set/${name}`, 'POST', {
    webhook: {
      url,
      enabled: true,
      byEvents: false,
      base64: false,
      headers: { Authorization: `Bearer ${token}` },
      events: ['MESSAGES_UPSERT', 'CONNECTION_UPDATE'],
    },
  })
  if (!webhook) throw new Error('Evolution webhook was not registered')

  for (let attempt = 0; attempt < 5; attempt++) {
    if (await evolutionState(id) === 'open') return { status: 'connected', qr: null }
    const qr = await request<{ base64?: string }>(`/instance/connect/${name}`)
    if (qr?.base64?.startsWith('data:image/png;base64,')) return { status: 'qr_pending', qr: qr.base64 }
    await new Promise(resolve => setTimeout(resolve, 750))
  }
  throw new Error('Evolution did not return a QR code')
}

export async function sendEvolutionText(id: string, recipient: string, text: string) {
  const number = recipient.replace(/@s\.whatsapp\.net$/, '')
  if (!/^\d{7,15}$/.test(number)) throw new Error('Unsupported Evolution recipient')
  const result = await request<{ key?: { id?: string } }>(
    `/message/sendText/${instanceName(id)}`, 'POST', { number, text },
  )
  if (!result?.key?.id) throw new Error('Evolution did not confirm the message')
  return result.key.id
}

export async function endEvolutionSession(id: string, action: 'logout' | 'delete') {
  await request(`/instance/${action}/${instanceName(id)}`, 'DELETE')
}
