function escapeHtml(str: string) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;')
}

const G = '#f97316'
const DARK_BG = '#0a0a0a'
const CARD_STYLE = `background:${DARK_BG};border-radius:20px;overflow:hidden;max-width:560px;width:100%;`

function emailShell(content: string, title: string, preheader?: string) {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    @media only screen and (max-width:600px){
      .email-card{border-radius:0 !important;}
      .email-pad{padding-left:24px !important;padding-right:24px !important;}
      .email-btn{display:block !important;padding-left:16px !important;padding-right:16px !important;}
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:'Segoe UI',Arial,sans-serif;">
  ${preheader ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}</div>` : ''}
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 0;">
    <tr>
      <td align="center">
        <table cellpadding="0" cellspacing="0" class="email-card" style="${CARD_STYLE}">

          <!-- Logo -->
          <tr>
            <td style="padding:32px 40px 24px;border-bottom:1px solid rgba(255,255,255,0.08);">
              <span style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.04em;font-family:'Segoe UI',Arial,sans-serif;">
                Flo<span style="color:${G}">wyn</span>
              </span>
            </td>
          </tr>

          ${content}

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

function emailFooter() {
  return `
          <!-- Divider -->
          <tr>
            <td style="padding:0 40px;">
              <div style="height:1px;background:rgba(255,255,255,0.07);"></div>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:24px 40px;text-align:center;">
              <p style="color:rgba(255,255,255,0.35);font-size:12px;margin:0 0 8px;">
                Precisa de ajuda? Fale com o suporte:
                <a href="mailto:suporte@flowyn.com.br" style="color:${G};text-decoration:none;font-weight:700;">suporte@flowyn.com.br</a>
              </p>
              <p style="color:rgba(255,255,255,0.25);font-size:12px;margin:0 0 4px;">
                Você recebeu este e-mail porque realizou uma compra na plataforma Flowyn.
              </p>
              <p style="color:rgba(255,255,255,0.15);font-size:11px;margin:0;">
                &copy; ${new Date().getFullYear()} Flowyn. Todos os direitos reservados.
              </p>
            </td>
          </tr>`
}

export function deliveryEmail(opts: {
  customerName: string
  productName: string
  accessLinks: { label: string; url: string; isFile: boolean }[]
  extraNote?: string
}) {
  const { customerName, productName, accessLinks, extraNote } = opts
  const safeName = escapeHtml(customerName)
  const safeProduct = escapeHtml(productName)

  const content = `
          <!-- Success Icon -->
          <tr>
            <td align="center" style="padding:40px 40px 0;">
              <table cellpadding="0" cellspacing="0" border="0"><tr>
                <td align="center" valign="middle" style="width:72px;height:72px;border-radius:50%;background:rgba(249,115,22,0.12);border:2px solid rgba(249,115,22,0.3);font-size:28px;color:#22c55e;text-align:center;line-height:1;">
                  &#10003;
                </td>
              </tr></table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:24px 40px 32px;text-align:center;">
              <h1 style="color:#fff;font-size:26px;font-weight:800;letter-spacing:-0.04em;margin:0 0 12px;">
                Compra confirmada!
              </h1>
              <p style="color:rgba(255,255,255,0.55);font-size:15px;line-height:1.65;margin:0 0 8px;">
                Ol&aacute;, <strong style="color:#fff;">${safeName}</strong>!
              </p>
              <p style="color:rgba(255,255,255,0.55);font-size:15px;line-height:1.65;margin:0 0 32px;">
                Seu acesso a <strong style="color:#fff;">${safeProduct}</strong> est&aacute; pronto.
                ${accessLinks.length > 0 ?
                accessLinks.map((link, i) => {
                  const primary = i === 0 && !link.isFile
                  return `
              <div style="margin-bottom:12px;">
                <a href="${escapeHtml(link.url)}" class="email-btn"
                   style="display:inline-block;${primary ? `background:${G};color:#0a0a0a;` : 'background:rgba(255,255,255,0.08);color:#fff;border:1px solid rgba(255,255,255,0.16);'}font-weight:800;font-size:${primary ? 17 : 15}px;
                          padding:${primary ? '18px 44px' : '14px 32px'};border-radius:14px;text-decoration:none;letter-spacing:-0.02em;">
                  ${escapeHtml(link.label)}
                </a>
              </div>`
                }).join('')
              : `
              <p style="color:rgba(255,255,255,0.4);font-size:14px;">
                Seu acesso est&aacute; sendo processado. Em caso de d&uacute;vidas, entre em contato pelo suporte.
              </p>`}

              ${extraNote ? `
              <div style="background:rgba(34,197,94,0.10);border:1px solid rgba(34,197,94,0.30);border-radius:12px;padding:16px 18px;margin-top:20px;text-align:left;">
                <p style="color:rgba(255,255,255,0.80);font-size:14px;line-height:1.65;margin:0;">
                  &#127873; ${escapeHtml(extraNote)}
                </p>
              </div>` : ''}

              ${accessLinks.some(link => link.isFile) ? `
              <div style="background:rgba(249,115,22,0.10);border:1px solid rgba(249,115,22,0.25);border-radius:12px;padding:14px 18px;margin-top:24px;">
                <p style="color:rgba(255,255,255,0.65);font-size:13px;line-height:1.6;margin:0;">
                  &#9200; Os links de download expiram em <strong style="color:#fff;">48 horas</strong>.
                  Baixe e salve os arquivos no seu aparelho para acessar quando quiser.
                </p>
              </div>` : ''}
            </td>
          </tr>
          ${emailFooter()}`

  return emailShell(content, `Seu acesso a ${productName}`, `Compra confirmada! Seu acesso a ${productName} está pronto.`)
}


export function deliveryEmailText(opts: {
  customerName: string
  productName: string
  accessLinks: { label: string; url: string; isFile: boolean }[]
  extraNote?: string
}) {
  const lines = [
    'Flowyn — Compra confirmada!',
    '',
    `Olá, ${opts.customerName}!`,
    '',
    `Seu acesso a ${opts.productName} está pronto.`,
    '',
  ]
  if (opts.extraNote) {
    lines.push(opts.extraNote)
    lines.push('')
  }
  for (const link of opts.accessLinks) {
    lines.push(`${link.label}:`)
    lines.push(link.url)
    lines.push('')
  }
  if (opts.accessLinks.some(link => link.isFile)) {
    lines.push('Atenção: os links de download expiram em 48 horas. Baixe e salve os arquivos no seu aparelho.')
    lines.push('')
  }
  lines.push('Precisa de ajuda? Fale com o suporte: suporte@flowyn.com.br')
  lines.push('')
  lines.push(`© ${new Date().getFullYear()} Flowyn. Todos os direitos reservados.`)
  return lines.join('\n')
}

export function studentPasswordEmail(opts: {
  customerName: string
  productName: string
  setupUrl: string
  learnUrl: string
  accessLinks?: { label: string; url: string; isFile: boolean }[]
}) {
  const safeCustomer = escapeHtml(opts.customerName)
  const safeProduct = escapeHtml(opts.productName)
  const hasLinks = opts.accessLinks && opts.accessLinks.length > 0

  const content = `
          <tr>
            <td style="padding:36px 40px;text-align:center;">
              <h1 style="color:#fff;font-size:26px;margin:0 0 12px;">Seu acesso est&aacute; pronto</h1>
              <p style="color:rgba(255,255,255,0.58);font-size:15px;line-height:1.65;margin:0 0 24px;">
                Ol&aacute;, <strong style="color:#fff;">${safeCustomer}</strong>. Criamos sua &aacute;rea do aluno para acessar <strong style="color:#fff;">${safeProduct}</strong>.
              </p>
              <a href="${escapeHtml(opts.setupUrl)}" style="display:inline-block;background:${G};color:#0a0a0a;font-weight:800;font-size:16px;padding:16px 34px;border-radius:14px;text-decoration:none;">
                Definir senha e entrar
              </a>
              <p style="color:rgba(255,255,255,0.35);font-size:12px;line-height:1.6;margin:22px 0 0;">
                Se voc&ecirc; j&aacute; definiu sua senha, acesse: <a href="${escapeHtml(opts.learnUrl)}" style="color:${G};">minha &aacute;rea do aluno</a>.
              </p>
              ${hasLinks ? `
              <div style="margin-top:28px;padding-top:24px;border-top:1px solid rgba(255,255,255,0.08);">
                <p style="color:rgba(255,255,255,0.58);font-size:14px;margin:0 0 16px;">Tamb&eacute;m baixe seus arquivos:</p>
                ${opts.accessLinks!.map(link => `
                <div style="margin-bottom:10px;">
                  <a href="${escapeHtml(link.url)}" style="display:inline-block;background:rgba(255,255,255,0.08);color:#fff;font-weight:700;font-size:14px;padding:12px 28px;border-radius:10px;text-decoration:none;border:1px solid rgba(255,255,255,0.12);">
                    ${escapeHtml(link.label)}
                  </a>
                </div>`).join('')}
                <p style="color:rgba(255,255,255,0.3);font-size:11px;margin:16px 0 0;">
                  &#9888;&#65039; Links de arquivo expiram em 48 horas. Salve ap&oacute;s o download.
                </p>
              </div>` : ''}
            </td>
          </tr>
          ${emailFooter()}`

  return emailShell(content, `Seu acesso a ${opts.productName}`)
}

export function learningNotificationEmail(opts: {
  title: string
  message: string
  actionLabel: string
  actionUrl: string
}) {
  const safeTitle = escapeHtml(opts.title)
  const safeMessage = escapeHtml(opts.message)
  const safeLabel = escapeHtml(opts.actionLabel)

  const content = `
          <tr>
            <td style="padding:36px 40px;text-align:center;">
              <h1 style="color:#fff;font-size:24px;margin:0 0 12px;">${safeTitle}</h1>
              <p style="color:rgba(255,255,255,0.58);font-size:15px;line-height:1.65;margin:0 0 24px;">${safeMessage}</p>
              <a href="${escapeHtml(opts.actionUrl)}" style="display:inline-block;background:${G};color:#0a0a0a;font-weight:800;font-size:15px;padding:14px 30px;border-radius:14px;text-decoration:none;">
                ${safeLabel}
              </a>
            </td>
          </tr>
          ${emailFooter()}`

  return emailShell(content, opts.title)
}

export function firstSaleCertificateEmail(opts: {
  producerName: string
  certificateUrl: string
  saleAmount: number
}) {
  const safeName = escapeHtml(opts.producerName)
  const formattedAmount = opts.saleAmount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

  const content = `
          <!-- Trophy Icon -->
          <tr>
            <td align="center" style="padding:40px 40px 0;">
              <table cellpadding="0" cellspacing="0" border="0"><tr>
                <td align="center" valign="middle" style="width:80px;height:80px;border-radius:50%;background:linear-gradient(135deg,rgba(249,115,22,0.2),rgba(245,158,11,0.2));border:2px solid rgba(249,115,22,0.4);font-size:36px;text-align:center;line-height:1;">
                  &#127942;
                </td>
              </tr></table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:24px 40px 32px;text-align:center;">
              <h1 style="color:#fff;font-size:28px;font-weight:800;letter-spacing:-0.04em;margin:0 0 12px;">
                Parab&eacute;ns, ${safeName}!
              </h1>
              <p style="color:rgba(255,255,255,0.55);font-size:16px;line-height:1.65;margin:0 0 8px;">
                Voc&ecirc; realizou sua <strong style="color:#fff;">primeira venda</strong> na Flowyn!
              </p>
              <p style="color:rgba(255,255,255,0.55);font-size:16px;line-height:1.65;margin:0 0 24px;">
                Valor: <strong style="color:${G};">${formattedAmount}</strong>
              </p>

              <!-- Certificate Card -->
              <div style="background:rgba(255,255,255,0.05);border-radius:16px;padding:24px;margin:0 0 24px;border:1px solid rgba(255,255,255,0.08);">
                <p style="color:rgba(255,255,255,0.4);font-size:12px;margin:0 0 8px;text-transform:uppercase;letter-spacing:1px;">Sua conquista</p>
                <p style="color:#fff;font-size:20px;font-weight:800;margin:0 0 4px;">&#127919; Vendedor Iniciante</p>
                <p style="color:rgba(255,255,255,0.5);font-size:14px;margin:0;">Badge conquistado com sucesso!</p>
              </div>

              <!-- CTA Button -->
              <a href="${escapeHtml(opts.certificateUrl)}" style="display:inline-block;background:${G};color:#0a0a0a;font-weight:800;font-size:16px;padding:16px 40px;border-radius:14px;text-decoration:none;letter-spacing:-0.02em;">
                Baixar Sua Placa
              </a>

              <p style="color:rgba(255,255,255,0.35);font-size:13px;line-height:1.6;margin:24px 0 0;">
                Esta &eacute; s&oacute; o come&ccedil;o! Continue vendas para desbloquear novas conquistas e pr&ecirc;mios ainda melhores.
              </p>
            </td>
          </tr>

          <!-- Progress Preview -->
          <tr>
            <td style="padding:0 40px 32px;">
              <div style="background:rgba(255,255,255,0.03);border-radius:12px;padding:20px;border:1px solid rgba(255,255,255,0.06);">
                <p style="color:rgba(255,255,255,0.4);font-size:11px;margin:0 0 12px;text-transform:uppercase;letter-spacing:1px;">Pr&oacute;xima conquista</p>
                <div style="display:flex;align-items:center;gap:12px;">
                  <span style="font-size:24px;">&#11088;</span>
                  <div style="flex:1;">
                    <p style="color:#fff;font-size:14px;font-weight:700;margin:0;">Vendedor</p>
                    <p style="color:rgba(255,255,255,0.4);font-size:12px;margin:4px 0 0;">Atingir R$ 10.000 em vendas</p>
                  </div>
                  <span style="color:${G};font-size:12px;font-weight:700;">Pulseira Flowyn</span>
                </div>
              </div>
            </td>
          </tr>
          ${emailFooter()}`

  return emailShell(content, 'Parabéns pela sua primeira venda!')
}

// ── Supabase Auth Email Templates ──

export function supabaseConfirmSignup() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Confirme seu cadastro</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:'Segoe UI',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 0;">
    <tr>
      <td align="center">
        <table cellpadding="0" cellspacing="0" class="email-card" style="${CARD_STYLE}">

          <!-- Logo -->
          <tr>
            <td style="padding:32px 40px 24px;border-bottom:1px solid rgba(255,255,255,0.08);">
              <span style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.04em;font-family:'Segoe UI',Arial,sans-serif;">
                Flo<span style="color:${G}">wyn</span>
              </span>
            </td>
          </tr>

          <!-- Icon -->
          <tr>
            <td align="center" style="padding:40px 40px 0;">
              <table cellpadding="0" cellspacing="0" border="0"><tr>
                <td align="center" valign="middle" style="width:72px;height:72px;border-radius:50%;background:rgba(249,115,22,0.12);border:2px solid rgba(249,115,22,0.3);font-size:28px;color:#f97316;text-align:center;line-height:1;">
                  &#9993;
                </td>
              </tr></table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:24px 40px 32px;text-align:center;">
              <h1 style="color:#fff;font-size:26px;font-weight:800;letter-spacing:-0.04em;margin:0 0 12px;">
                Confirme seu cadastro
              </h1>
              <p style="color:rgba(255,255,255,0.55);font-size:15px;line-height:1.65;margin:0 0 8px;">
                Ol&aacute;!
              </p>
              <p style="color:rgba(255,255,255,0.55);font-size:15px;line-height:1.65;margin:0 0 32px;">
                Voc&ecirc; est&aacute; quase pronto. Clique no bot&atilde;o abaixo para confirmar seu e-mail e ativar sua conta.
              </p>

              <a href="{{ .ConfirmationURL }}" style="display:inline-block;background:${G};color:#0a0a0a;font-weight:800;font-size:16px;padding:16px 40px;border-radius:14px;text-decoration:none;letter-spacing:-0.02em;">
                Confirmar e-mail
              </a>

              <p style="color:rgba(255,255,255,0.35);font-size:12px;line-height:1.6;margin:24px 0 0;">
                Se voc&ecirc; n&atilde;o criou esta conta, pode ignorar este e-mail com seguran&ccedil;a.
              </p>
            </td>
          </tr>

          ${emailFooter()}

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

export function supabaseResetPassword() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Recupere sua senha</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:'Segoe UI',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 0;">
    <tr>
      <td align="center">
        <table cellpadding="0" cellspacing="0" class="email-card" style="${CARD_STYLE}">

          <!-- Logo -->
          <tr>
            <td style="padding:32px 40px 24px;border-bottom:1px solid rgba(255,255,255,0.08);">
              <span style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.04em;font-family:'Segoe UI',Arial,sans-serif;">
                Flo<span style="color:${G}">wyn</span>
              </span>
            </td>
          </tr>

          <!-- Icon -->
          <tr>
            <td align="center" style="padding:40px 40px 0;">
              <table cellpadding="0" cellspacing="0" border="0"><tr>
                <td align="center" valign="middle" style="width:72px;height:72px;border-radius:50%;background:rgba(249,115,22,0.12);border:2px solid rgba(249,115,22,0.3);font-size:28px;color:#f97316;text-align:center;line-height:1;">
                  &#128274;
                </td>
              </tr></table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:24px 40px 32px;text-align:center;">
              <h1 style="color:#fff;font-size:26px;font-weight:800;letter-spacing:-0.04em;margin:0 0 12px;">
                Recupere sua senha
              </h1>
              <p style="color:rgba(255,255,255,0.55);font-size:15px;line-height:1.65;margin:0 0 8px;">
                Ol&aacute;!
              </p>
              <p style="color:rgba(255,255,255,0.55);font-size:15px;line-height:1.65;margin:0 0 32px;">
                Recebemos uma solicita&ccedil;&atilde;o para redefinir a senha da sua conta. Clique no bot&atilde;o abaixo para criar uma nova senha.
              </p>

              <a href="{{ .ConfirmationURL }}" style="display:inline-block;background:${G};color:#0a0a0a;font-weight:800;font-size:16px;padding:16px 40px;border-radius:14px;text-decoration:none;letter-spacing:-0.02em;">
                Redefinir senha
              </a>

              <p style="color:rgba(255,255,255,0.35);font-size:12px;line-height:1.6;margin:24px 0 0;">
                Se voc&ecirc; n&atilde;o solicitou a redefini&ccedil;&atilde;o de senha, pode ignorar este e-mail com seguran&ccedil;a. Sua senha atual permanecer&aacute; inalterada.
              </p>
            </td>
          </tr>

          ${emailFooter()}

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}
