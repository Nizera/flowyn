'use client'

import { useCallback, useEffect, useState } from 'react'
import { Bot, Copy, Check, KeyRound, Trash2 } from 'lucide-react'

type AgentToken = {
  id: string
  name: string
  token_prefix: string
  scopes: string[]
  last_used_at: string | null
  revoked_at: string | null
  created_at: string
}

const API_BASE = 'https://www.flowyn.com.br/api/wa/agent/pix'

function connectionText(token: string) {
  return [
    'Você é meu agente de vendas no WhatsApp. Monte toda a estrutura abaixo, do zero, e só atenda lead real depois de testar comigo. Não presuma que já existe algo instalado: verifique meu ambiente primeiro e me diga o que encontrou antes de instalar qualquer coisa.',
    '',
    '## 1. Conexão com a Flowyn (minha plataforma de vendas)',
    'Endpoint: ' + API_BASE,
    'Header em todas as chamadas: Authorization: Bearer ' + token,
    'Essa chave é secreta: guarde em arquivo local com permissão restrita (0600), nunca exponha em mensagens, logs, prints ou relatórios, e nunca envie para terceiros.',
    '',
    'Chamadas disponíveis:',
    '- Listar o que posso vender (produto, plan_id, preço e order bumps):',
    '  GET ' + API_BASE + '?products=1',
    '- Gerar Pix de um plano:',
    '  POST ' + API_BASE,
    '  JSON: { plan_id, customer_name, customer_email, customer_document, customer_phone, idempotency_key, selected_order_bump_ids, ctwa_clid (opcional: id do clique no anúncio, se capturado na conversa) }',
    '  idempotency_key: chave única por tentativa de compra (ex.: compra-<telefone>-<data>-1). Repetir a mesma chave devolve a mesma cobrança; nunca reutilize a chave com seleção de bumps diferente.',
    '- Consultar pagamento:',
    '  GET ' + API_BASE + '?order_id=<order_id>  (status: pending, paid ou failed)',
    'Preço nunca é você quem define: use só os preços da listagem. A Flowyn cria o pedido, confirma o pagamento e libera o acesso automaticamente.',
    '',
    '## 2. WhatsApp via Evolution API local',
    '- Instale e suba a Evolution API localmente no meu ambiente (Docker se estiver disponível; senão o método oficial compatível com o ambiente). Deixe rodando de forma persistente, com banco de dados próprio e chave de API gerada por você, guardada com o mesmo cuidado da chave da Flowyn.',
    '- Crie uma instância para o WhatsApp do meu produto e me mostre o QR Code para eu escanear com o número do produto (de preferência um número dedicado, não meu número pessoal). Confirme que a instância ficou conectada (estado open) antes de seguir.',
    '- Configure o monitoramento de forma econômica (para não gastar token à toa): um script/hook leve de pré-checagem, sem LLM, conferindo a cada ~1 minuto, que só acorda você (o agente) quando houver mensagem recebida nova, Pix pendente aguardando verificação ou instância desconectada. Sem novidade, ninguém acorda. Não use um cron de agente a cada minuto. Mantenha também um fallback periódico (ex.: de hora em hora) com as mesmas instruções, caso o detector falhe. Guarde estado persistente (última mensagem tratada, ids já respondidos, Pix pendentes, opt-outs) para nunca responder duas vezes nem perder conversa se reiniciar. Teste o detector nos dois sentidos antes de ativar: sem novidade = silêncio; com mensagem nova ou Pix pendente = acorda.',
    '- Nunca responda conversas antigas/anteriores à ativação, grupos, status ou reações. Comece do zero a partir do momento em que eu aprovar a ativação.',
    '',
    '## 3. Regras do atendimento',
    '- Uma mensagem curta e natural por vez, sem rajada e sem duplicar. Antes de responder, releia o histórico recente da conversa.',
    '- Qualifique primeiro (pergunte o que fizer sentido para o produto, ex.: para quantas pessoas/qual a necessidade) e apresente os benefícios um por vez. Sem preço na abertura.',
    '- Só avance para a compra quando o lead demonstrar interesse. Colete nome completo, CPF e e-mail (o telefone é o da conversa). Se não quiser passar CPF, ofereça o link do checkout normal do produto e me avise.',
    '- Com os dados completos, ofereça os order bumps do plano uma única vez (nome e preço de cada, total sem e com os bumps), sem insistir. Espere a resposta antes de gerar o Pix.',
    '- Gere o Pix pelo endpoint da Flowyn com o plan_id e os bumps escolhidos. Envie uma mensagem curta com o valor total e a garantia do produto, e em mensagem separada o pix_copy_paste isolado, para copiar fácil.',
    '- Nunca gere segunda cobrança se já houver Pix pendente válido para a conversa; se pedirem, reenvie o mesmo copia e cola.',
    '- Pix pendente é uma das condições que acordam você pelo detector leve: a cada despertar com Pix pendente, consulte o status na Flowyn (enquanto houver Pix pendente, a checagem acontece a cada ~1 minuto pelo detector). Pago = avise uma única vez que o pagamento foi confirmado e o acesso foi liberado no e-mail; expirado/falho = ofereça uma única vez gerar outro Pix ou mandar o link do checkout.',
    '- Handoff: reclamação, reembolso, problema de pagamento/acesso ou pedido fora do roteiro = pare de responder e me avise com telefone, última mensagem e contexto.',
    '- Opt-out: se a pessoa recusar ou pedir para parar, encerre educadamente no máximo uma vez, registre o número e nunca mais chame.',
    '- Me reporte apenas: conversa nova atendida, oferta de bump feita/aceita/recusada, Pix gerado/pago/expirado, handoff, opt-out ou desconexão. Sem novidade, fique em silêncio.',
    '',
    '## 4. Teste antes de valer',
    '- Primeiro conecte e confirme o WhatsApp conectado.',
    '- Depois faça um teste completo comigo pelo meu número pessoal, como se eu fosse um lead: qualificação, coleta de dados, oferta de bumps e geração do Pix (eu decido se pago o Pix de teste).',
    '- Só ative para leads reais depois que eu aprovar o teste.',
    '',
    'Comece verificando meu ambiente e me apresentando o plano do que vai instalar, antes de executar.',
  ].join('\n')
}

export default function MuseConnectPage() {
  const [tokens, setTokens] = useState<AgentToken[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newToken, setNewToken] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/agent-tokens')
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Erro ao carregar chaves')
      setTokens(data.tokens ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar chaves')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    fetch('/api/agent-tokens')
      .then(async res => {
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Erro ao carregar chaves')
        if (!cancelled) setTokens(data.tokens ?? [])
      })
      .catch(err => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Erro ao carregar chaves')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function createToken() {
    setCreating(true)
    setError(null)
    try {
      const res = await fetch('/api/agent-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Muse' }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Erro ao criar chave')
      setNewToken(data.token)
      setCopied(false)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar chave')
    } finally {
      setCreating(false)
    }
  }

  async function revokeToken(id: string) {
    setError(null)
    try {
      const res = await fetch(`/api/agent-tokens?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Erro ao revogar chave')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao revogar chave')
    }
  }

  async function copyText(text: string) {
    await navigator.clipboard.writeText(text)
    setCopied(true)
  }

  const active = tokens.filter(t => !t.revoked_at)

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header className="space-y-2">
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <Bot className="h-6 w-6 text-emerald-400" />
          Conectar meu agente
        </h1>
        <p className="text-sm text-zinc-400">
          Gere uma chave e entregue ao seu agente (como o seu Muse, em
          muse.ai). Com ela, ele lista seus produtos, oferece os order
          bumps e gera Pix na conversa — a Flowyn cria o pedido, confirma o
          pagamento e libera o acesso. A chave só enxerga os seus produtos e
          pode ser revogada a qualquer momento.
        </p>
      </header>

      {error && (
        <div className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}

      {newToken && (
        <section className="space-y-3 rounded-xl border border-emerald-900 bg-emerald-950/30 p-4">
          <h2 className="flex items-center gap-2 font-medium">
            <KeyRound className="h-4 w-4 text-emerald-400" />
            Chave criada — copie agora
          </h2>
          <p className="text-sm text-zinc-400">
            Ela é exibida uma única vez. Cole o prompt abaixo no seu Muse:
            ele instala a Evolution API, conecta o WhatsApp do produto e
            monta o agente de vendas já com a sua chave preenchida.
          </p>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-zinc-950 p-3 text-xs text-zinc-200">
            {connectionText(newToken)}
          </pre>
          <button
            onClick={() => copyText(connectionText(newToken))}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copiado' : 'Copiar instruções com a chave'}
          </button>
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-medium">Suas chaves</h2>
          <button
            onClick={createToken}
            disabled={creating}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {creating ? 'Gerando…' : 'Gerar nova chave'}
          </button>
        </div>

        {loading ? (
          <p className="text-sm text-zinc-400">Carregando…</p>
        ) : active.length === 0 ? (
          <p className="text-sm text-zinc-400">
            Nenhuma chave ativa. Gere uma para conectar seu agente.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-800 rounded-xl border border-zinc-800">
            {active.map(token => (
              <li key={token.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">
                    {token.name} <span className="text-zinc-500">{token.token_prefix}…</span>
                  </p>
                  <p className="text-xs text-zinc-500">
                    Criada em {new Date(token.created_at).toLocaleDateString('pt-BR')}
                    {token.last_used_at
                      ? ` · último uso ${new Date(token.last_used_at).toLocaleString('pt-BR')}`
                      : ' · ainda não usada'}
                  </p>
                </div>
                <button
                  onClick={() => revokeToken(token.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 px-3 py-1.5 text-xs text-zinc-300 hover:border-red-900 hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Revogar
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2 text-sm text-zinc-400">
        <h2 className="font-medium text-zinc-200">Como funciona</h2>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Gere a chave aqui e copie o prompt pronto.</li>
          <li>Cole no seu Muse (muse.ai): ele instala a Evolution API local, conecta o WhatsApp do produto via QR e monta o agente.</li>
          <li>Teste com ele pelo seu número pessoal antes de atender lead real.</li>
          <li>Pagamento confirmado libera o acesso automaticamente, como no checkout.</li>
        </ol>
        <p>
          A conversa com o cliente, o handoff e o opt-out ficam com o seu
          agente. Se a chave vazar, revogue aqui e gere outra.
        </p>
      </section>

      {!newToken && (
        <section className="space-y-3">
          <h2 className="font-medium">Prompt pronto para o seu Muse</h2>
          <p className="text-sm text-zinc-400">
            Gere uma chave para o prompt sair com ela preenchida, ou copie
            abaixo e troque <code>SUA_CHAVE_AQUI</code> pela sua chave.
          </p>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-zinc-950 p-3 text-xs text-zinc-200">
            {connectionText('SUA_CHAVE_AQUI')}
          </pre>
          <button
            onClick={() => copyText(connectionText('SUA_CHAVE_AQUI'))}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 px-4 py-2 text-sm font-medium text-zinc-200 hover:border-emerald-900"
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copiado' : 'Copiar prompt'}
          </button>
        </section>
      )}
    </div>
  )
}
