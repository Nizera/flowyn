import 'server-only'

// Histórias de Natal: quem compra o bump de irmão/irmã recebe dois códigos
// (plano + IRM-). O código do irmão ficava escondido no PDF de instruções
// anexo e a cliente não entendia que eram dois livrinhos. Quando o pedido
// inclui o bump, o link de entrega já vai com os dois códigos no fragmento
// (#c=PLANO&i=IRMAO) e o gerador abre direto em "2 livrinhos".
//
// Regra restrita a este produto: só mexe no link se ele for do gerador do
// Histórias de Natal, já tiver o código do plano (#c=) e ainda não tiver o
// código do irmão (#i=). Qualquer outro produto/link passa intacto.
// O código do irmão mora em variável de ambiente, nunca no repositório;
// sem ela, o comportamento antigo (código no PDF anexo) continua valendo.

export const SIBLING_DELIVERY_NOTE =
  'Você comprou 2 livrinhos: um para cada criança. Toque no botão laranja, ' +
  'digite o nome das duas crianças e baixe os dois PDFs, um de cada vez. ' +
  'Não precisa procurar código nenhum: o acesso aos dois já vai no botão.'

export function withSiblingCode(
  deliveryUrl: string,
  includesOrderBump: boolean | null | undefined,
): { url: string; note?: string } {
  if (!includesOrderBump) return { url: deliveryUrl }

  const siblingCode = process.env.HISTORIAS_NATAL_IRMAO_CODE?.trim()
  if (!siblingCode) return { url: deliveryUrl }

  let parsed: URL
  try {
    parsed = new URL(deliveryUrl)
  } catch {
    return { url: deliveryUrl }
  }

  const isNatalGenerator =
    parsed.hostname === 'natal-com-meu-nome.vercel.app' &&
    parsed.pathname.startsWith('/gerador')
  if (!isNatalGenerator) return { url: deliveryUrl }

  const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''))
  if (!fragment.get('c') || fragment.get('i') || fragment.get('irmao')) {
    return { url: deliveryUrl }
  }

  fragment.set('i', siblingCode)
  parsed.hash = fragment.toString()
  return { url: parsed.toString(), note: SIBLING_DELIVERY_NOTE }
}
