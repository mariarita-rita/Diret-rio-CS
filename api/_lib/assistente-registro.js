// Registro das conversas do Assistente de Atendimento num projeto Supabase
// PRÓPRIO, separado do projeto das trilhas de clientes (api/_lib/supabase.js).
// Schema: sql/assistente-schema.sql. Só REST (PostgREST), sem SDK.
//
// Variáveis de ambiente:
//   ASSISTENTE_SUPABASE_URL  -> https://<projeto>.supabase.co
//   ASSISTENTE_SUPABASE_KEY  -> chave secreta do projeto (sb_secret_... ou a
//                               antiga service_role). Nunca vai para o navegador.
//
// Sem essas variáveis o assistente funciona normalmente, só não registra.

const RETENCAO_DIAS = 180;

export class ErroConfigRegistro extends Error {
  constructor() {
    super('ASSISTENTE_SUPABASE_URL/ASSISTENTE_SUPABASE_KEY não configuradas.');
    this.name = 'ErroConfigRegistro';
  }
}

class ErroRegistro extends Error {
  constructor(status) {
    super(`Supabase (assistente) respondeu ${status}`);
    this.name = 'ErroRegistro';
    this.status = status;
  }
}

function credenciais() {
  const url = String(process.env.ASSISTENTE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(process.env.ASSISTENTE_SUPABASE_KEY || '').trim();
  if (!url || !key) throw new ErroConfigRegistro();
  return { url, key };
}

async function sb(path, init = {}) {
  const { url, key } = credenciais();
  // Chaves novas (sb_secret_...) não são JWT: vão só no header apikey.
  // A chave antiga service_role (JWT) vai também como Bearer.
  const auth = key.startsWith('sb_') ? {} : { Authorization: `Bearer ${key}` };
  const r = await fetch(`${url}/rest/v1${path}`, {
    ...init,
    headers: { apikey: key, ...auth, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!r.ok) {
    await r.text().catch(() => '');
    throw new ErroRegistro(r.status);
  }
  return null;
}

/** Uma linha por conversa: a cada pergunta a linha é regravada com o histórico atualizado. */
export async function salvarConversaAssistente({ id, email, atendimento, mensagens, perguntas, alertas }) {
  await sb('/assistente_conversas?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      id,
      email,
      atendimento: atendimento || null,
      mensagens,
      perguntas,
      alertas,
      atualizada_em: new Date().toISOString(),
    }),
  });
}

/** Grava (ou troca) a avaliação 👍/👎 de uma resposta. */
export async function salvarAvaliacaoAssistente({ conversaId, indice, email, nota, comentario }) {
  await sb('/assistente_avaliacoes?on_conflict=conversa_id,indice', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      conversa_id: conversaId,
      indice,
      email,
      nota,
      comentario: comentario || null,
      atualizada_em: new Date().toISOString(),
    }),
  });
}

/** Apaga conversas e avaliações paradas há mais de RETENCAO_DIAS (LGPD: guardar só o necessário). */
export async function limparConversasAssistenteAntigas() {
  const limite = encodeURIComponent(new Date(Date.now() - RETENCAO_DIAS * 24 * 60 * 60 * 1000).toISOString());
  await sb(`/assistente_conversas?atualizada_em=lt.${limite}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  await sb(`/assistente_avaliacoes?atualizada_em=lt.${limite}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
}
