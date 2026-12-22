// Envio de mensagens ao Slack pelo bot "solicitacoes-londrisoft" — só servidor.
//
// Permissões do bot: chat:write, chat:write.customize (a mensagem sai com o
// nome de quem abriu a solicitação), users:read e users:read.email (achar o @
// de quem abriu, para ele ser notificado das respostas na thread) e files:write
// (comprovante enviado ao financeiro).
// O bot precisa estar convidado nos canais (/invite @solicitacoes-londrisoft).

const TIMEOUT_MS = 8000;

export class ErroConfigSlack extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'ErroConfigSlack';
  }
}
export class ErroSlack extends Error {
  constructor(codigo) {
    super(`Slack: ${codigo}`);
    this.name = 'ErroSlack';
    this.codigo = codigo;
  }
}

/** Canais por destino. Ids vêm do ambiente (SLACK_CANAL_*). */
export function canalSlack(destino) {
  const id = {
    cs: process.env.SLACK_CANAL_CS,
    financeiro: process.env.SLACK_CANAL_FINANCEIRO,
    comercial: process.env.SLACK_CANAL_COMERCIAL,
    'squad-gestor': process.env.SLACK_CANAL_SQUAD_GESTOR,
    'squad-unique': process.env.SLACK_CANAL_SQUAD_UNIQUE,
  }[destino];
  if (!id || !/^[CG][A-Z0-9]+$/.test(String(id).trim())) throw new ErroConfigSlack(`Canal do Slack não configurado: ${destino}`);
  return String(id).trim();
}

async function slack(metodo, { corpo, query } = {}) {
  const token = String(process.env.SLACK_BOT_TOKEN || '').trim();
  if (!token) throw new ErroConfigSlack('SLACK_BOT_TOKEN não configurado.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const url = `https://slack.com/api/${metodo}${query ? `?${new URLSearchParams(query)}` : ''}`;
    const r = await fetch(url, {
      method: corpo ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(corpo ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: ctrl.signal,
    });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new ErroSlack(j.error || `http_${r.status}`);
    return j;
  } finally {
    clearTimeout(timer);
  }
}

const usuarios = new Map();
/** Id do Slack pelo e-mail (cache). null se a pessoa não estiver no Slack. */
export async function usuarioSlackPorEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return null;
  if (usuarios.has(e)) return usuarios.get(e);
  try {
    const j = await slack('users.lookupByEmail', { query: { email: e } });
    const id = j.user?.id || null;
    usuarios.set(e, id);
    return id;
  } catch (err) {
    if (err instanceof ErroSlack && err.codigo === 'users_not_found') {
      usuarios.set(e, null);
      return null;
    }
    throw err;
  }
}

/** Escapa &, < e > (o resto do mrkdwn do Slack fica como texto). */
export function escaparSlack(t) {
  return String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Posta no canal com o nome de quem abriu.
 * @returns {Promise<{ canal: string, ts: string, link: string|null }>}
 */
export async function postarSlack({ destino, texto, nomeAutor }) {
  const canal = canalSlack(destino);
  const j = await slack('chat.postMessage', {
    corpo: {
      channel: canal,
      text: texto,
      username: nomeAutor ? `${nomeAutor} (via Solicitações)` : undefined,
      unfurl_links: false,
      unfurl_media: false,
    },
  });
  let link = null;
  try {
    const p = await slack('chat.getPermalink', { query: { channel: canal, message_ts: j.ts } });
    link = p.permalink || null;
  } catch {
    // Sem permalink a solicitação já foi enviada; só não mostra o link.
  }
  return { canal, ts: j.ts, link };
}

/**
 * Posta num canal informado pelo painel (id C…/G… ou "#nome"). O bot precisa
 * estar no canal. Devolve o id real do canal, para guardar.
 * @returns {Promise<{ canal: string, ts: string, link: string|null }>}
 */
export async function postarSlackNoCanal({ canal, texto, nomeAutor, origem = 'CS Hub' }) {
  const j = await slack('chat.postMessage', {
    corpo: {
      channel: canal,
      text: texto,
      username: nomeAutor ? `${nomeAutor} (via ${origem})` : undefined,
      unfurl_links: false,
      unfurl_media: false,
    },
  });
  const id = j.channel || canal;
  let link = null;
  try {
    const p = await slack('chat.getPermalink', { query: { channel: id, message_ts: j.ts } });
    link = p.permalink || null;
  } catch {
    // Sem permalink a mensagem já foi; só não mostra o link.
  }
  return { canal: id, ts: j.ts, link };
}

/** Anexa um arquivo na thread de uma mensagem já enviada (precisa de files:write). */
export async function anexarNaThread({ canal, ts, nome, mime, base64 }) {
  const dados = Buffer.from(base64, 'base64');
  const u = await slack('files.getUploadURLExternal', { query: { filename: nome, length: String(dados.length) } });
  const r = await fetch(u.upload_url, {
    method: 'POST',
    headers: { 'Content-Type': mime || 'application/octet-stream' },
    body: dados,
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new ErroSlack(`upload_${r.status}`);
  await slack('files.completeUploadExternal', { corpo: { files: [{ id: u.file_id, title: nome }], channel_id: canal, thread_ts: ts } });
}
