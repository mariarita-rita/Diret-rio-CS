// E-mail de renovação pelo Gmail do CS Hub, com acompanhamento.
//
// Quem envia: a conta compartilhada do CS Hub, se estiver conectada; senão, o
// Gmail conectado no login de quem clicou. O nome que o cliente vê vem da
// configuração do mês (lote.emailNome). Um endereço diferente (lote.emailDe)
// só funciona se já for um "Enviar como" confirmado nessa conta: sem isso o
// Gmail troca pelo endereço da própria conta.
//
// Acompanhamento, guardado em painel.email do card:
//   em, para, por, envios  -> o disparo
//   abriuEm                -> imagem invisível (aproximado: há apps que bloqueiam
//                             ou carregam a imagem sozinhos)
//   clicouEm               -> a página de renovação abriu pelo link do e-mail
// A conversão é quem clicou no e-mail e aceitou.

import { CONTA_EMAIL_COMPARTILHADA, obterTokenEmail } from './clickup.js';
import { renovarAccessToken, ErroGoogle } from './google.js';
import { mesPorExtenso } from './renovacao-base.js';
import { BASE_PUBLICA, assinarTokenRenovacao, urlDoLink } from './renovacao-nucleo.js';

export const NOME_REMETENTE_PADRAO = 'Sucesso do Cliente | Londrisoft';

const EMAIL_RE = /^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/;
export const emailValido = (v) => {
  const e = String(v || '').trim().toLowerCase();
  return e.length <= 120 && EMAIL_RE.test(e) ? e : null;
};

/** E-mails do card, o contato principal primeiro. */
export function emailsDoCaso(caso) {
  const vistos = new Set();
  const out = [];
  for (const c of caso.painel?.contatos || []) {
    const email = emailValido(c.email);
    if (!email || vistos.has(email)) continue;
    vistos.add(email);
    out.push({ nome: String(c.nome || '').trim(), email, responsavel: !!c.responsavel });
  }
  return out.sort((a, b) => Number(b.responsavel) - Number(a.responsavel));
}

/** Texto padrão. Não traz o valor: a página apresenta os benefícios antes. */
export function modeloEmail(caso, nome = '') {
  const primeiro = String(nome || '').trim().split(/\s+/)[0];
  const mes = caso.mes ? mesPorExtenso(caso.mes) : 'breve';
  return {
    assunto: `A renovação da ${caso.razao} com a Londrisoft`,
    mensagem: `Olá${primeiro ? `, ${primeiro}` : ''}! Tudo bem?\n\nO contrato da ${caso.razao} com a Londrisoft renova em ${mes}. Antes disso, preparamos uma página para você ver o que avançou neste ano, o que a sua empresa tem à disposição e como fica a renovação.\n\nLeva cerca de 2 minutos, e você responde por lá mesmo:\n\n{link}\n\nSe ficar alguma dúvida, é só responder este e-mail. Obrigado pela parceria!\n\nTime de Sucesso do Cliente\nLondrisoft`,
  };
}

export const linkDoEmail = (id, em) => `${urlDoLink(id, em)}&o=email`;
export const urlDaAbertura = (id, em) => `${BASE_PUBLICA}/api/formulario-tributario?form=renovacao-abertura&t=${assinarTokenRenovacao(id, em)}`;

const html = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const umaLinha = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
const palavraB64 = (s) => `=?UTF-8?B?${Buffer.from(umaLinha(s), 'utf8').toString('base64')}?=`;
const corpoB64 = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');

/** Mensagem MIME (texto + HTML) pronta para a API do Gmail. */
export function montarEmail({ nomeRemetente, de, para, assunto, mensagem, link, pixel }) {
  const comLink = mensagem.includes('{link}') ? mensagem : `${mensagem}\n\n{link}`;
  const botao = `<p style="margin:26px 0"><a href="${html(link)}" style="display:inline-block;background:#0A41B4;color:#ffffff;text-decoration:none;font-weight:600;padding:14px 26px;border-radius:8px">Ver a minha renovação</a></p>`;
  const blocos = comLink.split(/\n{2,}/).map((b) => (b.trim() === '{link}'
    ? botao
    : `<p style="margin:0 0 16px">${html(b).replace(/\n/g, '<br>').replaceAll('{link}', `<a href="${html(link)}">${html(link)}</a>`)}</p>`)).join('');
  const paginaHtml = `<!DOCTYPE html><html lang="pt-BR"><body style="margin:0;background:#F0F4FF;padding:24px 12px;font-family:Inter,Segoe UI,Arial,sans-serif;font-size:16px;line-height:1.55;color:#374151"><div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden"><div style="background:#000035;color:#ffffff;padding:18px 28px;font-size:18px;font-weight:700">Londrisoft</div><div style="padding:28px">${blocos}</div></div><img src="${html(pixel)}" width="1" height="1" alt="" style="display:block;border:0"></body></html>`;
  const limite = `renov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  return [
    `From: ${palavraB64(nomeRemetente)} <${de}>`,
    `To: ${para}`,
    `Subject: ${palavraB64(assunto)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${limite}"`,
    '',
    `--${limite}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    corpoB64(comLink.replaceAll('{link}', link)),
    `--${limite}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    corpoB64(paginaHtml),
    `--${limite}--`,
  ].join('\r\n');
}

export class ErroEmailRenovacao extends Error {
  constructor(status, codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroEmailRenovacao';
    this.status = status;
    this.codigo = codigo;
  }
}

/** Conta que envia: { email, accessToken }. */
export async function contaDeEnvio(nomeLogin) {
  const token = (await obterTokenEmail(CONTA_EMAIL_COMPARTILHADA)) || (await obterTokenEmail(nomeLogin));
  const email = emailValido(token?.emailConectado);
  if (!token || !email) throw new ErroEmailRenovacao(409, 'email_nao_conectado', 'Nenhum Gmail conectado para este login. Conecte pelo card de e-mail de um projeto no CS Hub.');
  try {
    return { email, accessToken: await renovarAccessToken(token.refreshToken) };
  } catch (e) {
    if (!(e instanceof ErroGoogle)) throw e;
    console.error(`[renovacao] Gmail: ${e.status}`);
    throw new ErroEmailRenovacao(409, 'email_conexao_invalida', 'A conexão do Gmail expirou. Conecte de novo pelo card de e-mail de um projeto no CS Hub.');
  }
}

export async function enviarPeloGmail(accessToken, mime) {
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(mime, 'utf8').toString('base64url') }),
  });
  if (r.ok) return;
  await r.text().catch(() => '');
  console.error(`[renovacao] Gmail envio: ${r.status}`);
  if (r.status === 429 || r.status === 403) throw new ErroEmailRenovacao(502, 'gmail_limite', 'O Gmail recusou o envio, provavelmente pelo limite diário da conta. Tente mais tarde.');
  throw new ErroEmailRenovacao(502, 'gmail', 'O Gmail não aceitou o envio agora.');
}
