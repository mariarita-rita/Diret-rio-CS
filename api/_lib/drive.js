// Arquivos grandes das análises (backup, vídeo, TXT, XML) no Google Drive.
//
//   GET  /api/ia?action=assistente-conectar-drive  (cookie do CS Hub, só gestão)
//        -> autorização do Google; a volta é em /api/google-oauth-callback
//   POST /api/ia?action=assistente-enviar-drive    { doc, razao, nome, mime, tamanho }
//        -> { url } de um envio retomável; o navegador manda o arquivo DIRETO
//           para o Google, em partes. O arquivo nunca passa por aqui (a Vercel
//           recusa corpo acima de ~4,5 MB).
//
// Permissão: escopo drive.file — o app só enxerga o que ele mesmo criou, nunca
// o resto do Drive de quem autorizou. Consequência: ele não consegue gravar
// numa pasta criada à mão. Por isso cria a própria pasta raiz (PASTA_RAIZ), que
// a gestão arrasta para onde quiser: o id não muda ao mover.
//
// Compartilhamento: o app NÃO libera nada. Quem abre os links é quem tem acesso
// à pasta onde a raiz estiver (herança do Drive). Backup tem dados do cliente:
// nunca deixar a pasta como "qualquer pessoa com o link".
//
// Token: uma conta única para a empresa, na mesma lista dos outros tokens
// Google (LISTA_GOOGLE_TOKENS, `tipo:'drive'`).

import { LISTA_GOOGLE_TOKENS, listarTokensGoogle, atualizarTask, parseWaipeState } from './clickup.js';
import { renovarAccessToken, ErroGoogle } from './google.js';

export const PASTA_RAIZ = 'Assistente - Arquivos das análises';
export const MAX_BYTES_DRIVE = 5 * 1024 * 1024 * 1024;
const API = 'https://www.googleapis.com/drive/v3/files';
const TIPO_PASTA = 'application/vnd.google-apps.folder';

/** Conta não conectada, autorização revogada ou pasta apagada: a gestão resolve. */
export class ErroConfigDrive extends Error {
  constructor(mensagem) {
    super(mensagem);
    this.name = 'ErroConfigDrive';
  }
}

async function drive(url, accessToken, init = {}) {
  const r = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const corpo = await r.json().catch(() => null);
  if (!r.ok) throw new ErroGoogle(r.status, corpo);
  return corpo;
}

const criarPasta = (accessToken, dados) => drive(`${API}?supportsAllDrives=true&fields=id`, accessToken, {
  method: 'POST',
  body: JSON.stringify({ mimeType: TIPO_PASTA, ...dados }),
});

/** true se a pasta existe, o app enxerga e não está na lixeira. */
async function pastaValida(accessToken, id) {
  try {
    const p = await drive(`${API}/${encodeURIComponent(id)}?fields=id,trashed&supportsAllDrives=true`, accessToken);
    return p?.trashed === false;
  } catch (e) {
    if (e instanceof ErroGoogle && e.status === 404) return false;
    throw e;
  }
}

// ── Conexão ───────────────────────────────────────────────────────────────

async function conexao() {
  for (const t of await listarTokensGoogle()) {
    const estado = parseWaipeState(t.description);
    if (estado.tipo === 'drive' && estado.refreshToken) return { ...estado, taskId: t.id };
  }
  return null;
}

/** Fim da autorização: garante a pasta raiz e guarda o token. Reconectar mantém a pasta. */
export async function concluirConexaoDrive({ refreshToken, accessToken }) {
  const atual = await conexao();
  let pastaId = atual?.pastaId || null;
  if (pastaId && !(await pastaValida(accessToken, pastaId))) pastaId = null;
  if (!pastaId) pastaId = (await criarPasta(accessToken, { name: PASTA_RAIZ })).id;
  const descricao = JSON.stringify({ tipo: 'drive', refreshToken, pastaId, conectadoEm: Date.now() });
  acesso = null;
  if (atual) {
    await atualizarTask(atual.taskId, { markdown_description: descricao });
    return pastaId;
  }
  const r = await fetch(`https://api.clickup.com/api/v2/list/${LISTA_GOOGLE_TOKENS}/task`, {
    method: 'POST',
    headers: { Authorization: String(process.env.CLICKUP_API_KEY || '').trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Google Drive - arquivos das análises', markdown_description: descricao }),
  });
  if (!r.ok) throw new Error(`ClickUp respondeu ${r.status} ao guardar a conexão do Drive`);
  return pastaId;
}

let acesso = null; // { token, pastaId, ate } — o access token do Google vale 1h
async function acessoDrive() {
  if (acesso && acesso.ate > Date.now()) return acesso;
  const c = await conexao();
  if (!c?.pastaId) throw new ErroConfigDrive('Drive não conectado.');
  let token;
  try {
    token = await renovarAccessToken(c.refreshToken);
  } catch (e) {
    if (e instanceof ErroGoogle && (e.status === 400 || e.status === 401)) throw new ErroConfigDrive('Autorização do Drive expirada ou revogada.');
    throw e;
  }
  if (!(await pastaValida(token, c.pastaId))) throw new ErroConfigDrive('Pasta raiz do Drive apagada ou na lixeira.');
  acesso = { token, pastaId: c.pastaId, ate: Date.now() + 45 * 60 * 1000 };
  return acesso;
}

// ── Envio ─────────────────────────────────────────────────────────────────

const limparNome = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Mantém a extensão do arquivo mesmo quando o nome é cortado. */
export function nomeNoDrive(nome, agora = new Date()) {
  const limpo = limparNome(nome, 400) || 'arquivo';
  const ext = (limpo.match(/\.[A-Za-z0-9]{1,10}$/) || [''])[0];
  const base = limpo.slice(0, limpo.length - ext.length).slice(0, 120).trim() || 'arquivo';
  const quando = agora.toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 16).replace(':', 'h');
  return `${quando} - ${base}${ext}`;
}

/** Subpasta do cliente, achada pelo documento (o nome pode ser mudado à mão). */
async function pastaDoCliente(a, doc, razao) {
  const q = `'${a.pastaId}' in parents and trashed = false and mimeType = '${TIPO_PASTA}' and appProperties has { key='doc' and value='${doc}' }`;
  const params = new URLSearchParams({ q, fields: 'files(id)', pageSize: '1', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
  const achadas = await drive(`${API}?${params}`, a.token);
  if (achadas?.files?.[0]) return achadas.files[0].id;
  const nome = [limparNome(razao, 120), doc].filter(Boolean).join(' - ');
  return (await criarPasta(a.token, { name: nome, parents: [a.pastaId], appProperties: { doc } })).id;
}

/** Abre um envio retomável. Devolve a URL que o navegador usa para mandar o arquivo. */
export async function abrirEnvioDrive({ doc, razao, nome, mime, tamanho, autor }) {
  const a = await acessoDrive();
  const pasta = await pastaDoCliente(a, doc, razao);
  const tipo = /^[\w.+-]+\/[\w.+-]+$/.test(mime || '') && !/google-apps/.test(mime) ? mime : 'application/octet-stream';
  const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${a.token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': tipo,
      'X-Upload-Content-Length': String(tamanho),
    },
    body: JSON.stringify({
      name: nomeNoDrive(nome),
      parents: [pasta],
      description: `Enviado pelo Assistente de Atendimento, por ${autor.nome} (${autor.email}).`,
    }),
  });
  const url = r.headers.get('location');
  if (!r.ok || !url) {
    if (r.status === 401) acesso = null;
    throw new ErroGoogle(r.status, await r.json().catch(() => null));
  }
  return url;
}

const RE_ID = /^[A-Za-z0-9_-]{15,100}$/;

/** Arquivos já enviados, vindos do formulário. O link é montado aqui, a partir do id. */
export function arquivosDoFormulario(lista) {
  if (!Array.isArray(lista)) return [];
  return lista
    .filter((x) => RE_ID.test(String(x?.id || '')))
    .slice(0, 10)
    .map((x) => ({ nome: limparNome(x.nome, 200).replace(/[[\]]/g, '') || 'arquivo', link: `https://drive.google.com/file/d/${x.id}/view` }));
}
