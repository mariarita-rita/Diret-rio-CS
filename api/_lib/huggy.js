// Leitura da API v3 do Huggy — SÓ do lado do servidor.
//
// Usada pela extensão do atendimento para descobrir o cliente do atendimento
// aberto: chat -> contato -> campo personalizado "CPF/CNPJ". O token
// (HUGGY_API_TOKEN, gerado no token-gen do Huggy com o app "N8N") lê a base
// inteira de contatos; por isso nunca vai ao navegador e daqui só sai o
// documento e o primeiro nome do contato.
//
// O token vale 6 meses (o atual vence em 16/06/2027). Vencido, a API responde
// 401 e as solicitações seguem pedindo o CNPJ digitado — até alguém gerar outro
// token e atualizar a Vercel.

const BASE = 'https://api.huggy.app/v3';
const TIMEOUT_MS = 8000;

/** Campos personalizados do contato com documento, em ordem de preferência. */
const CAMPOS_DOCUMENTO = ['10559', '10592', '10595', '10594'];

export class ErroConfigHuggy extends Error {
  constructor() {
    super('HUGGY_API_TOKEN nao configurado.');
    this.name = 'ErroConfigHuggy';
  }
}
export class ErroHuggy extends Error {
  constructor(status) {
    super(`Huggy respondeu ${status}`);
    this.name = 'ErroHuggy';
    this.status = status;
  }
}

async function huggy(caminho) {
  const token = String(process.env.HUGGY_API_TOKEN || '').trim();
  if (!token) throw new ErroConfigHuggy();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${BASE}${caminho}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!r.ok) {
      await r.text().catch(() => '');
      throw new ErroHuggy(r.status);
    }
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Só dígitos, e só se tiver tamanho de CPF ou CNPJ. */
function documento(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  return d.length === 11 || d.length === 14 ? d : null;
}

/**
 * Cliente do atendimento aberto no Huggy.
 * @returns {Promise<{ documento: string|null, contato: string }|null>} null se o chat não existir
 */
export async function clienteDoChat(chatId) {
  if (!/^\d{1,20}$/.test(String(chatId || ''))) return null;
  let chat;
  try {
    chat = await huggy(`/chats/${chatId}`);
  } catch (e) {
    if (e instanceof ErroHuggy && e.status === 404) return null;
    throw e;
  }
  const contatoId = chat?.contactId || chat?.chatCustomer?.id;
  if (!contatoId) return { documento: null, contato: '' };
  const c = await huggy(`/contacts/${contatoId}`);
  const campos = { ...(c?.customFields || {}), ...(c?.custom_fields || {}) };
  let doc = null;
  for (const id of CAMPOS_DOCUMENTO) {
    doc = documento(campos[id]);
    if (doc) break;
  }
  const primeiroNome = String(c?.name || '').trim().split(/\s+/)[0] || '';
  return { documento: doc, contato: primeiroNome.slice(0, 40) };
}

/**
 * Celulares de contatos da Huggy achados por e-mail ou telefone (Painel de
 * Renovações, botão "Buscar WhatsApp na Huggy"). Só aceita contato cujo
 * e-mail/telefone bate exatamente com o procurado, e só devolve nome e celular.
 * @returns {Promise<{ nome: string, celular: string, por: string }[]>}
 */
export async function celularesNaHuggy({ emails = [], telefones = [] } = {}) {
  const achados = new Map();
  const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');
  const celular = (v) => {
    let d = soDigitos(v);
    if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
    if (d.length === 11 && d[2] === '9') return d;
    if (d.length === 10 && /[6-9]/.test(d[2])) return `${d.slice(0, 2)}9${d.slice(2)}`;
    return null;
  };
  const guardar = (c, por) => {
    for (const v of [c?.mobile, c?.whatsappID, c?.phone]) {
      const cel = celular(v);
      if (cel && !achados.has(cel)) achados.set(cel, { nome: String(c?.name || '').trim().slice(0, 80), celular: cel, por });
    }
  };
  for (const e of emails.slice(0, 3)) {
    const email = String(e || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue;
    const r = await huggy(`/contacts?email=${encodeURIComponent(email)}`);
    const lista = Array.isArray(r) ? r : r?.data || [];
    for (const c of lista) if (String(c?.email || '').trim().toLowerCase() === email) guardar(c, 'e-mail');
  }
  for (const t of telefones.slice(0, 3)) {
    const d = soDigitos(t);
    if (d.length < 10) continue;
    const com55 = d.startsWith('55') ? d : `55${d}`;
    const r = await huggy(`/contacts?phone=${encodeURIComponent(com55)}`);
    const lista = Array.isArray(r) ? r : r?.data || [];
    for (const c of lista) {
      if ([c?.mobile, c?.phone, c?.whatsappID].some((v) => soDigitos(v).endsWith(d.slice(-8)))) guardar(c, 'telefone');
    }
  }
  return [...achados.values()];
}
