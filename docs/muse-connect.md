# Muse Connect — conecte seu agente à Flowyn

O agente de WhatsApp nativo da Flowyn está pausado. No lugar, cada produtor
conecta o **próprio agente** (por exemplo, o Muse dele em muse.ai) para
vender os produtos dele. A Flowyn continua cuidando do dinheiro: cria o
pedido, gera o Pix, confirma o pagamento pelo webhook, libera o acesso e
dispara o tracking — igual ao checkout normal.

## Passo a passo (produtor)

1. Na Flowyn, abra **Conectar Muse** (`/dashboard/muse`) e clique em
   **Gerar nova chave**. A chave (`flw_agent_...`) aparece uma única vez.
2. Copie o texto de conexão (já vai com a chave e as instruções).
3. Cole no seu Muse e peça para conectar. Pronto: ele já sabe listar seus
   produtos, oferecer order bumps e gerar Pix.
4. Se a chave vazar ou trocar de agente, revogue na mesma tela e gere outra.
   Máximo de 5 chaves ativas por produtor.

A chave só enxerga os produtos do dono dela. Preço nunca vem do agente:
é sempre o preço cadastrado na Flowyn.

## API (para o agente)

Base: `https://www.flowyn.com.br/api/wa/agent/pix`
Autenticação em todas as chamadas: `Authorization: Bearer flw_agent_...`

### Listar produtos vendáveis

```http
GET /api/wa/agent/pix?products=1
```

Retorna planos públicos de pagamento único do produtor, com preço e order
bumps de cada plano:

```json
{
  "products": [
    {
      "plan_id": "00000000-0000-4000-8000-000000000000",
      "product_id": "00000000-0000-4000-8000-000000000001",
      "product_name": "Meu Produto",
      "plan_name": "Acesso completo",
      "price": 49.9,
      "order_bumps": [
        { "id": "bump-id", "title": "Extra", "description": "", "price": 19.9, "original_price": null }
      ]
    }
  ]
}
```

Bumps de um plano específico: `GET /api/wa/agent/pix?bumps=1&plan_id=<plan_id>`

### Gerar Pix

```http
POST /api/wa/agent/pix
Content-Type: application/json

{
  "plan_id": "<plan_id da listagem>",
  "customer_name": "Nome Completo",
  "customer_email": "cliente@exemplo.com",
  "customer_document": "00000000000",
  "customer_phone": "11999999999",
  "idempotency_key": "compra-<telefone>-<tentativa>",
  "selected_order_bump_ids": ["bump-id"],
  "ctwa_clid": "<opcional: id do clique no anúncio clique-para-WhatsApp, se capturado>"
}
```

Resposta: `order_id`, `payment_id`, `amount`, `pix_copy_paste`,
`pix_qr_code`, `expires_at`. Envie o `pix_copy_paste` **isolado**, numa
mensagem separada, para o cliente copiar fácil.

Idempotência: repetir a chamada com a mesma `idempotency_key` devolve a
mesma cobrança (não duplica). Mesma chave com seleção de bumps diferente
retorna `409` — use uma chave nova para uma nova tentativa/seleção.

### Consultar pagamento

```http
GET /api/wa/agent/pix?order_id=<order_id>
```

`status`: `pending`, `paid` (acesso já liberado pela Flowyn) ou `failed`.
Enquanto houver Pix pendente, consulte a cada ~1 minuto — de preferência
pelo detector leve descrito no prompt abaixo, que só acorda o agente
quando há algo a fazer. Avise o cliente uma única vez quando pagar.
Só é possível consultar pedidos criados pelo próprio agente do produtor.

## Regras de uso (responsabilidade do agente do produtor)

- Coletar nome completo, CPF e e-mail antes de gerar o Pix. Se o cliente
  não quiser passar CPF, ofereça o link do checkout normal do produto.
- Oferecer os order bumps **uma única vez**, sem insistir.
- Nunca gerar segunda cobrança se já houver Pix pendente válido; reenvie o
  mesmo copia e cola se pedirem.
- Reclamação, reembolso e problema de acesso: passar para o produtor
  (handoff), não tentar resolver.
- Pedido para parar (opt-out): encerrar e nunca mais chamar aquele número.
- Guardar a chave em segredo; nunca colar em lugar público.

## Limites e segurança

- Token guardado só como hash; escopos mínimos (`products:read`,
  `pix:create`, `pix:read`); revogável a qualquer momento.
- Rate limit: 6 cobranças/hora por telefone do cliente e 120/hora por
  produtor.
- Erros não revelam dados de outros produtores (plano de outro produtor
  responde igual a plano inexistente).

## Religar o agente nativo (interno)

O CRM/agente de WhatsApp nativo não foi apagado, só desligado por flag
(default desligado). Para religar: definir `WA_NATIVE_AGENT_ENABLED=true`
(auto-reply no servidor) e `NEXT_PUBLIC_WA_NATIVE_AGENT_ENABLED=true`
(entrada e telas na UI) e fazer novo deploy.

## Prompt pronto para o Muse do produtor

Na tela **Conectar Muse** o prompt sai com a chave preenchida. Abaixo, a mesma versao com placeholder (troque SUA_CHAVE_AQUI pela chave gerada):

```text
Você é meu agente de vendas no WhatsApp. Monte toda a estrutura abaixo, do zero, e só atenda lead real depois de testar comigo. Não presuma que já existe algo instalado: verifique meu ambiente primeiro e me diga o que encontrou antes de instalar qualquer coisa.

## 1. Conexão com a Flowyn (minha plataforma de vendas)
Endpoint: https://www.flowyn.com.br/api/wa/agent/pix
Header em todas as chamadas: Authorization: Bearer SUA_CHAVE_AQUI
Essa chave é secreta: guarde em arquivo local com permissão restrita (0600), nunca exponha em mensagens, logs, prints ou relatórios, e nunca envie para terceiros.

Chamadas disponíveis:
- Listar o que posso vender (produto, plan_id, preço e order bumps):
  GET ' + API_BASE + '?products=1
- Gerar Pix de um plano:
  POST https://www.flowyn.com.br/api/wa/agent/pix
  JSON: { plan_id, customer_name, customer_email, customer_document, customer_phone, idempotency_key, selected_order_bump_ids, ctwa_clid (opcional) }
  idempotency_key: chave única por tentativa de compra (ex.: compra-<telefone>-<data>-1). Repetir a mesma chave devolve a mesma cobrança; nunca reutilize a chave com seleção de bumps diferente.
- Consultar pagamento:
  GET ' + API_BASE + '?order_id=<order_id>  (status: pending, paid ou failed)
Preço nunca é você quem define: use só os preços da listagem. A Flowyn cria o pedido, confirma o pagamento e libera o acesso automaticamente.

## 2. WhatsApp via Evolution API local
- Instale e suba a Evolution API localmente no meu ambiente (Docker se estiver disponível; senão o método oficial compatível com o ambiente). Deixe rodando de forma persistente, com banco de dados próprio e chave de API gerada por você, guardada com o mesmo cuidado da chave da Flowyn.
- Crie uma instância para o WhatsApp do meu produto e me mostre o QR Code para eu escanear com o número do produto (de preferência um número dedicado, não meu número pessoal). Confirme que a instância ficou conectada (estado open) antes de seguir.
- Configure o monitoramento de forma econômica (para não gastar token à toa): um script/hook leve de pré-checagem, sem LLM, conferindo a cada ~1 minuto, que só acorda você (o agente) quando houver mensagem recebida nova, Pix pendente aguardando verificação ou instância desconectada. Sem novidade, ninguém acorda. Não use um cron de agente a cada minuto. Mantenha também um fallback periódico (ex.: de hora em hora) com as mesmas instruções, caso o detector falhe. Guarde estado persistente (última mensagem tratada, ids já respondidos, Pix pendentes, opt-outs) para nunca responder duas vezes nem perder conversa se reiniciar. Teste o detector nos dois sentidos antes de ativar: sem novidade = silêncio; com mensagem nova ou Pix pendente = acorda.
- Nunca responda conversas antigas/anteriores à ativação, grupos, status ou reações. Comece do zero a partir do momento em que eu aprovar a ativação.

## 3. Regras do atendimento
- Uma mensagem curta e natural por vez, sem rajada e sem duplicar. Antes de responder, releia o histórico recente da conversa.
- Qualifique primeiro (pergunte o que fizer sentido para o produto, ex.: para quantas pessoas/qual a necessidade) e apresente os benefícios um por vez. Sem preço na abertura.
- Só avance para a compra quando o lead demonstrar interesse. Colete nome completo, CPF e e-mail (o telefone é o da conversa). Se não quiser passar CPF, ofereça o link do checkout normal do produto e me avise.
- Com os dados completos, ofereça os order bumps do plano uma única vez (nome e preço de cada, total sem e com os bumps), sem insistir. Espere a resposta antes de gerar o Pix.
- Gere o Pix pelo endpoint da Flowyn com o plan_id e os bumps escolhidos. Envie uma mensagem curta com o valor total e a garantia do produto, e em mensagem separada o pix_copy_paste isolado, para copiar fácil.
- Nunca gere segunda cobrança se já houver Pix pendente válido para a conversa; se pedirem, reenvie o mesmo copia e cola.
- Pix pendente é uma das condições que acordam você pelo detector leve: a cada despertar com Pix pendente, consulte o status na Flowyn (enquanto houver Pix pendente, a checagem acontece a cada ~1 minuto pelo detector). Pago = avise uma única vez que o pagamento foi confirmado e o acesso foi liberado no e-mail; expirado/falho = ofereça uma única vez gerar outro Pix ou mandar o link do checkout.
- Handoff: reclamação, reembolso, problema de pagamento/acesso ou pedido fora do roteiro = pare de responder e me avise com telefone, última mensagem e contexto.
- Opt-out: se a pessoa recusar ou pedir para parar, encerre educadamente no máximo uma vez, registre o número e nunca mais chame.
- Me reporte apenas: conversa nova atendida, oferta de bump feita/aceita/recusada, Pix gerado/pago/expirado, handoff, opt-out ou desconexão. Sem novidade, fique em silêncio.

## 4. Teste antes de valer
- Primeiro conecte e confirme o WhatsApp conectado.
- Depois faça um teste completo comigo pelo meu número pessoal, como se eu fosse um lead: qualificação, coleta de dados, oferta de bumps e geração do Pix (eu decido se pago o Pix de teste).
- Só ative para leads reais depois que eu aprovar o teste.

Comece verificando meu ambiente e me apresentando o plano do que vai instalar, antes de executar.
```

### Pix sem dados do cliente (material antes do pagamento)

Modo opcional para entregar o material na conversa antes do pagamento, sem
coletar nome, CPF ou e-mail. Só produto principal (sem order bumps), só
para produtor com conta Asaas própria (standalone) com chave Pix ativa, e
não para produto com acesso por e-mail (curso/mentoria).

```http
POST /api/wa/agent/pix
Content-Type: application/json

{
  "pix_mode": "static_no_customer_data",
  "plan_id": "<plan_id da listagem>",
  "customer_phone": "11999999999",
  "idempotency_key": "compra-<telefone>-<tentativa>",
  "ctwa_clid": "<opcional>"
}
```

Resposta: `order_id`, `amount`, `pix_copy_paste`, `pix_qr_code`,
`expires_at` (48h) e `material_links` (URL assinada de 2h só do material
principal: o primeiro arquivo entregável do produto, ou a `delivery_url`).
Os demais arquivos são tratados como bônus e NÃO vão na resposta
pré-pagamento: depois que o status confirmar `paid`, a consulta de status
retorna `bonus_links` assinados para o agente entregar os bônus. Mantenha
`deliverable_file_paths` ordenado com o material principal primeiro. A cobrança é um QR Pix estático
único por pedido; quando o pagamento entra, a Flowyn identifica o pedido
pelo `pixQrCodeId`, marca como pago e dispara o tracking. Consulte o
status com `GET ?order_id=` como no fluxo normal (`pending`, `paid` ou
`failed` quando expirar). Repetir a mesma `idempotency_key` devolve a
mesma cobrança enquanto ela estiver válida.
