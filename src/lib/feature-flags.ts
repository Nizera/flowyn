// Feature flags.
//
// Agente/CRM de WhatsApp nativo da Flowyn: aposentado por enquanto
// (decisao de 10/12/2026) em favor de cada produtor conectar o proprio
// agente externo (Muse Connect, /dashboard/muse). Nada foi apagado: dados,
// telas e codigo continuam no lugar. Para religar, defina
// WA_NATIVE_AGENT_ENABLED=true (server, auto-reply) e
// NEXT_PUBLIC_WA_NATIVE_AGENT_ENABLED=true (UI) e faca novo deploy.
export function isNativeWaAgentEnabled(): boolean {
  return process.env.WA_NATIVE_AGENT_ENABLED === 'true'
}

export function isNativeWaAgentUiEnabled(): boolean {
  return process.env.NEXT_PUBLIC_WA_NATIVE_AGENT_ENABLED === 'true'
}
