// Integração com contas Google — OAuth por PESSOA (conexão individual, não
// delegação por dominio): cada um autoriza a propria conta uma vez, o
// backend guarda so o refresh token (ver LISTA_GOOGLE_TOKENS em clickup.js).
// Duas finalidades independentes, com escopos e autorizacoes separadas —
// conectar a agenda NAO da permissao de mandar e-mail, e vice-versa, entao
// quem ja tinha conectado a agenda antes do envio de e-mail existir continua
// sem gmail.send ate conectar o e-mail tambem (sem reconsentimento forçado):
//   - calendar: checar disponibilidade real + criar reuniao com Meet
//     automatico ao registrar uma reserva.
//   - email: mandar e-mail pro cliente direto do painel (por pessoa, ou por
//     uma conta compartilhada — ver CONTA_EMAIL_COMPARTILHADA em clickup.js).
//
// Escopos minimos: calendar.events (criar evento) + calendar.freebusy (checar
// disponibilidade) pra agenda; gmail.send (mandar e-mail) + userinfo.email
// (descobrir qual endereco foi autorizado, so pra mostrar na tela) pro e-mail.

import crypto from 'node:crypto';

const ESCOPOS_CALENDAR = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
  // drive.readonly: le o conteudo de arquivos que o ISM nao criou (a
  // anotacao do Gemini fica no Drive dele, dona = conta do Google Meet,
  // nao a nossa) — e o escopo minimo que a API do Google oferece pra
  // isso, nao da pra restringir so a pasta "Google Meet". Quem conectou
  // antes deste escopo existir so passa a ver anexo de reuniao depois de
  // reconectar (ver varredura de reunioes/cron.js (job=analise-reunioes)).
  'https://www.googleapis.com/auth/drive.readonly',
].join(' ');

const ESCOPOS_EMAIL = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

// Agenda do gerente de contas (finalidade "agenda"), para o "Planejar meu dia":
// só LÊ os eventos do dia. Nada de criar evento nem de ler o Drive.
const ESCOPOS_AGENDA = 'https://www.googleapis.com/auth/calendar.events.readonly';

// Arquivos das análises (finalidade "drive"): drive.file só alcança o que o
// próprio app criou, nunca o resto do Drive (ver _lib/drive.js).
const ESCOPOS_DRIVE = 'https://www.googleapis.com/auth/drive.file';

// Login (finalidade "login"): só identidade, sem acesso a dado nenhum do Google
// — nada de refresh token, nada guardado. Usado pelo perfil "vendedor".
const ESCOPOS_LOGIN = 'openid email profile';

const ESTADO_TTL_MS = 10 * 60 * 1000; // 10min — so precisa durar o consentimento no Google

export class ErroConfigGoogle extends Error {
  constructor(mensagem) {
    super(mensagem);
    this.name = 'ErroConfigGoogle';
  }
}

export class ErroGoogle extends Error {
  constructor(status, corpo) {
    super(`Google respondeu ${status}`);
    this.name = 'ErroGoogle';
    this.status = status;
    this.corpo = corpo;
  }
}

function credenciais() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) {
    throw new ErroConfigGoogle('GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET/GOOGLE_REDIRECT_URI ausentes.');
  }
  return { clientId, clientSecret, redirectUri };
}

// ── state assinado (mesmo esquema HMAC de assinarSessao/verificarSessao em
// auth.js, payload proprio — nao reutiliza aquelas funcoes diretamente
// porque o formato do payload e outro). Usa o mesmo SESSION_SECRET: mesmo
// limite de confianca, sem precisar de segredo novo so pra isso. ──────────

function segredo() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new ErroConfigGoogle('SESSION_SECRET ausente ou com menos de 32 caracteres.');
  return s;
}

function hmac(dados) {
  return crypto.createHmac('sha256', segredo()).update(dados).digest();
}

const b64 = (buf) => Buffer.from(buf).toString('base64url');

/**
 * `alvo` e o `ismId` numerico (finalidade "calendar") ou uma chave string
 * (finalidade "email" — nome de login ou CONTA_EMAIL_COMPARTILHADA). O tipo
 * de `alvo` fica por conta de quem assina; aqui so carrega o que foi dado.
 */
export function assinarEstadoGoogle(finalidade, alvo) {
  const corpo = b64(JSON.stringify({ finalidade, alvo, iat: Date.now() }));
  return `${corpo}.${b64(hmac(corpo))}`;
}

/** Valida assinatura, validade e forma do state. Retorna { finalidade, alvo } ou null. */
export function verificarEstadoGoogle(token) {
  if (typeof token !== 'string' || token.length > 512) return null;
  const ponto = token.indexOf('.');
  if (ponto < 1 || ponto === token.length - 1) return null;

  const corpo = token.slice(0, ponto);
  const assinatura = Buffer.from(token.slice(ponto + 1));
  const esperada = Buffer.from(b64(hmac(corpo)));
  if (assinatura.length !== esperada.length) return null;
  if (!crypto.timingSafeEqual(assinatura, esperada)) return null;

  let p;
  try {
    p = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!p || !['calendar', 'email', 'login', 'assistente', 'agenda', 'drive'].includes(p.finalidade)) return null;
  if (p.alvo === undefined || p.alvo === null || typeof p.iat !== 'number') return null;
  if (Date.now() - p.iat > ESTADO_TTL_MS) return null;
  return { finalidade: p.finalidade, alvo: p.alvo };
}

/** URL de consentimento do Google pra uma finalidade+alvo especificos (state carrega os dois). */
export function urlAutorizacaoGoogle(finalidade, alvo) {
  const { clientId, redirectUri } = credenciais();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: finalidade === 'login' || finalidade === 'assistente' ? ESCOPOS_LOGIN : finalidade === 'email' ? ESCOPOS_EMAIL : finalidade === 'agenda' ? ESCOPOS_AGENDA : finalidade === 'drive' ? ESCOPOS_DRIVE : ESCOPOS_CALENDAR,
    state: assinarEstadoGoogle(finalidade, alvo),
  });
  if (finalidade === 'assistente') {
    // Login da extensão do Assistente de Atendimento: só identidade, e SEM `hd`
    // — parte da equipe entra com Gmail. Quem pode é decidido no callback,
    // pela allowlist ASSISTENTE_EMAILS (ver _lib/assistente.js).
    params.set('prompt', 'select_account');
  } else if (finalidade === 'login') {
    // select_account: deixa trocar de conta se o navegador tiver várias logadas.
    // `hd` é só dica de UI — a checagem de verdade do domínio é no servidor
    // (ver dominioLoginPermitido).
    params.set('prompt', 'select_account');
    const dominio = dominiosLoginPermitidos()[0];
    if (dominio) params.set('hd', dominio);
  } else {
    params.set('access_type', 'offline');
    params.set('prompt', 'consent');
  }
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function tokenRequest(body) {
  const { clientId, clientSecret, redirectUri } = credenciais();
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, ...body }),
  });
  const corpo = await r.json().catch(() => null);
  if (!r.ok) throw new ErroGoogle(r.status, corpo);
  return corpo;
}

/** Troca o `code` do redirect do Google por { access_token, refresh_token, ... }. */
export async function trocarCodigoPorToken(code) {
  return tokenRequest({ code, grant_type: 'authorization_code' });
}

/** Renova o access_token a partir do refresh_token salvo. Chamado a cada operação (sem cache — baixo volume). */
export async function renovarAccessToken(refreshToken) {
  const r = await tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' });
  return r.access_token;
}

/** Fetch autenticado (Bearer) generico contra qualquer API do Google — usado
 * pelos wrappers de path fixo abaixo (calendarRequest) e diretamente por
 * quem chama uma API de base diferente (userinfo, Gmail). */
async function googleApiRequest(url, accessToken, init = {}) {
  const r = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const corpo = await r.json().catch(() => null);
  if (!r.ok) throw new ErroGoogle(r.status, corpo);
  return corpo;
}

async function calendarRequest(path, accessToken, init = {}) {
  return googleApiRequest(`https://www.googleapis.com/calendar/v3${path}`, accessToken, init);
}

/** Domínios de e-mail aceitos no login Google (env GOOGLE_LOGIN_DOMINIOS, lista separada por vírgula). */
export function dominiosLoginPermitidos() {
  return String(process.env.GOOGLE_LOGIN_DOMINIOS || 'londrisoft.londrina.br')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

/** true só se o e-mail termina em @dominio de um dos domínios aceitos (comparação exata do trecho após o último @). */
export function dominioLoginPermitido(email) {
  const e = String(email || '').trim().toLowerCase();
  const i = e.lastIndexOf('@');
  if (i < 1) return false;
  return dominiosLoginPermitidos().includes(e.slice(i + 1));
}

/**
 * Destino pós-login: só a página do painel, opcionalmente com ?negocio=<id>.
 * Allowlist rígida — o `retorno` viaja pelo state e nunca pode virar open redirect.
 */
export function retornoLoginValido(retorno) {
  const r = String(retorno || '');
  return /^\/implantacao-waipe\.html(\?negocio=\d{1,12})?$/.test(r) ? r : '/implantacao-waipe.html';
}

/** { email, emailVerificado, nome } da conta que acabou de logar. */
export async function obterPerfilGoogle(accessToken) {
  const r = await googleApiRequest('https://www.googleapis.com/oauth2/v2/userinfo', accessToken);
  return { email: r?.email || '', emailVerificado: r?.verified_email === true, nome: r?.name || '' };
}

/** Endereco de e-mail da conta que acabou de autorizar (usado logo apos trocar
 * o code por token, pra saber QUAL Gmail foi conectado e mostrar na tela). */
export async function obterEmailConectado(accessToken) {
  const r = await googleApiRequest('https://www.googleapis.com/oauth2/v2/userinfo', accessToken);
  return r?.email || null;
}

/**
 * Monta a mensagem RFC 2822 e manda via Gmail API (`users.messages.send`).
 * Assunto e corpo em portugues tem acento — Subject vai como "encoded-word"
 * (RFC 2047, base64) e o corpo como base64 com charset UTF-8 explicito,
 * senao acento chega quebrado do outro lado.
 */
export async function enviarEmailGmail(accessToken, { de, para, assunto, corpoTexto }) {
  const assuntoCodificado = `=?UTF-8?B?${Buffer.from(String(assunto || ''), 'utf8').toString('base64')}?=`;
  const corpoBase64 = Buffer.from(String(corpoTexto || ''), 'utf8').toString('base64');
  const mensagem = [
    `From: ${de}`,
    `To: ${para.join(', ')}`,
    `Subject: ${assuntoCodificado}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    corpoBase64,
  ].join('\r\n');
  const raw = Buffer.from(mensagem, 'utf8').toString('base64url');
  return googleApiRequest('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', accessToken, {
    method: 'POST',
    body: JSON.stringify({ raw }),
  });
}

/**
 * Todos os blocos ocupados da agenda primária do ISM entre inicio/fim
 * (epoch ms), via FreeBusy — a MESMA fonte usada por consultarFreeBusy pra
 * checar conflito na hora de criar/reagendar reserva. Usado pelo calendário
 * de disponibilidade (disponibilidadeIsmAcao) pra garantir que o que é
 * mostrado na grade é exatamente o que vai ser checado na hora de salvar;
 * `listarEventos` (events.list) é uma fonte DIFERENTE e pode divergir do
 * FreeBusy em casos que o Google trata de forma distinta entre as duas APIs
 * (ex: convites ainda não respondidos, eventos de calendários secundários
 * espelhados só no FreeBusy) — usar a mesma API nos dois lugares elimina
 * essa divergência por completo, em vez de tentar cobrir caso a caso.
 */
export async function listarFreeBusy(accessToken, inicio, fim) {
  const r = await calendarRequest('/freeBusy', accessToken, {
    method: 'POST',
    body: JSON.stringify({
      timeMin: new Date(inicio).toISOString(),
      timeMax: new Date(fim).toISOString(),
      items: [{ id: 'primary' }],
    }),
  });
  return r?.calendars?.primary?.busy || [];
}

/** Consulta se a agenda primária do ISM tem algo marcado entre inicio/fim (epoch ms). */
export async function consultarFreeBusy(accessToken, inicio, fim) {
  const ocupado = await listarFreeBusy(accessToken, inicio, fim);
  return ocupado.length ? ocupado[0] : null;
}

/**
 * Lista os eventos da agenda primária do ISM entre inicio/fim (epoch ms) —
 * usado pra achar reservas feitas pelo próprio cliente numa página de
 * agendamento do Google (fora do nosso fluxo de criar-reserva).
 */
export async function listarEventos(accessToken, inicio, fim) {
  const params = new URLSearchParams({
    timeMin: new Date(inicio).toISOString(),
    timeMax: new Date(fim).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '250',
  });
  const r = await calendarRequest(`/calendars/primary/events?${params.toString()}`, accessToken);
  return r?.items || [];
}

/**
 * Cria o evento na agenda primária do ISM com Meet automático. Devolve
 * `{ id, hangoutLink }` (hangoutLink null se por algum motivo o Google não
 * criar o Meet). `id` fica gravado na reserva (GoogleEventId) pra depois a
 * varredura de reuniões (cron.js (job=analise-reunioes)) achar o evento de volta.
 * `attendees`, quando presente, e-mail o cliente/outros participantes como
 * convidados do evento — `sendUpdates=all` faz o Google mandar o convite
 * por e-mail pra eles (sem convidados, mantém o comportamento de sempre:
 * nenhuma notificação).
 */
export async function criarEventoComMeet(accessToken, { titulo, inicio, fim, attendees, descricao }) {
  const corpo = {
    summary: titulo,
    start: { dateTime: new Date(inicio).toISOString() },
    end: { dateTime: new Date(fim).toISOString() },
    conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
  };
  // Link do projeto no painel + observação livre (pedido da Erica,
  // 2026-09-29) — só aparece pra quem abre o evento direto na agenda do
  // Google, não é lido de volta em nenhum lugar do painel.
  if (descricao) corpo.description = descricao;
  const temConvidados = Array.isArray(attendees) && attendees.length > 0;
  if (temConvidados) {
    corpo.attendees = attendees.map((email) => ({ email }));
  }
  const r = await calendarRequest(
    `/calendars/primary/events?conferenceDataVersion=1&sendUpdates=${temConvidados ? 'all' : 'none'}`,
    accessToken,
    { method: 'POST', body: JSON.stringify(corpo) },
  );
  return { id: r?.id || null, hangoutLink: r?.hangoutLink || null };
}

/**
 * Um evento específico da agenda primária do ISM, pelo id (GoogleEventId
 * gravado na reserva) — inclui `attachments[]` quando o evento tem algo
 * vinculado (ex: a anotação do Gemini depois que a reunião termina). Usado
 * só pela varredura de reuniões (cron.js (job=analise-reunioes)), nunca no fluxo
 * de agenda normal.
 */
export async function obterEvento(accessToken, googleEventId) {
  return calendarRequest(`/calendars/primary/events/${encodeURIComponent(googleEventId)}`, accessToken);
}

/**
 * Cancela (deleta) o evento na agenda primária do ISM — usado ao cancelar ou
 * reagendar uma reserva no painel, senão o evento fica "fantasma" na agenda
 * do Google depois que a reserva já não existe mais aqui (bug real,
 * 2026-09-29: Daiane cancelou uma reserva da Erica no painel e o evento
 * continuou aparecendo na agenda do Google dela). 404/410 (evento já não
 * existe mais — ex: apagado manualmente na própria agenda) não é erro pra
 * quem chama: o resultado prático já é o desejado, o evento sumiu.
 */
export async function excluirEventoGoogle(accessToken, googleEventId) {
  try {
    await calendarRequest(`/calendars/primary/events/${encodeURIComponent(googleEventId)}`, accessToken, { method: 'DELETE' });
  } catch (e) {
    if (e instanceof ErroGoogle && (e.status === 404 || e.status === 410)) return;
    throw e;
  }
}

/**
 * Exporta o conteúdo em texto puro de um Google Doc que o ISM não criou
 * (a anotação do Gemini pertence à conta do Google Meet, compartilhada
 * com ele) — precisa do escopo drive.readonly (ver ESCOPOS_CALENDAR).
 * Doc é formato nativo do Google, não tem bytes pra baixar direto, por
 * isso `export` em vez de `files.get?alt=media`.
 */
export async function exportarDocGoogle(accessToken, fileId) {
  const r = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text%2Fplain`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!r.ok) {
    const corpo = await r.json().catch(() => null);
    throw new ErroGoogle(r.status, corpo);
  }
  return r.text();
}
