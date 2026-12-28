// Envio dos Aptos ao Forms "Comercial - Financeiro - CS" direto pelo CS Hub.
//
// O formulário é público (não pede login). Antes de enviar, a página dele é
// lida de novo: se uma opção mudou lá, o card não é enviado. O Google não dá
// um recibo por resposta, então qualquer resultado duvidoso vira "conferir",
// e nunca é reenviado sozinho, para não duplicar no Financeiro.

const FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSftTW3egRhUZjxWV3Z0IdHZ7KFsnHOmWsmhy5k-EqSCa0sA4Q';
const TIMEOUT_MS = 12000;

/** Coluna do painel -> número da pergunta no Forms. "C" (reajuste) só existe na observação. */
export const PERGUNTAS = {
  A: 1881466119, B: 649755029, D: 582292360, E: 1464215092, F: 194286024, G: 1003856315, H: 368414024, I: 808532151, J: 94328336,
  K: 729853123, L: 1145974582, M: 177526392, N: 2116462472, O: 1273316485, P: 531557871, Q: 1221743681, R: 358569146, S: 1727985337,
  T: 1314469355, U: 1840672222, V: 2036952452, W: 1721927294,
};
const TIPO_SOLICITACAO = 1685908223;
const FUNIL = 1512619258;
const DATAS = new Set(['M', 'P']);
const VALORES = new Set(['N', 'O', 'R']);
const ESCOLHAS = ['B', 'H', 'I', 'J', 'Q', 'S', 'T'];
/** Produto cujo caminho no Forms é outro (sem mensalidade): só à mão. */
const PRODUTO_MANUAL = /^Treinamento Avulso/;

/** O que falta para o Forms aceitar o envio, em palavras. */
export function faltaParaEnviar({ colunas, falta }) {
  const out = [...falta];
  for (const [col, nome] of [['A', 'ID Núcleo'], ['D', 'CPF/CNPJ'], ['E', 'razão social'], ['G', 'e-mail'], ['U', 'observação']]) {
    if (!String(colunas[col] ?? '').trim()) out.push(nome);
  }
  if (!(Number(colunas.N) > 0)) out.push('mensalidade');
  if (PRODUTO_MANUAL.test(colunas.H)) out.push('este produto só pode ser enviado à mão');
  return out;
}

/**
 * Corpo do envio, com o caminho de páginas que cada produto percorre no Forms.
 * `email` = quem o Forms registra como autor, e que recebe a cópia da resposta.
 */
export function corpoDoForms(colunas, ocultos = {}, email = '') {
  const corpo = new URLSearchParams();
  if (email) corpo.append('emailAddress', email);
  const por = (id, v) => corpo.append(`entry.${id}`, String(v));
  por(TIPO_SOLICITACAO, 'Renovação');
  por(FUNIL, 'Renovação');
  for (const [col, id] of Object.entries(PERGUNTAS)) {
    const v = colunas[col];
    if (v === undefined || v === null || v === '') continue;
    if (DATAS.has(col)) {
      const [d, m, a] = String(v).split('/').map(Number);
      por(`${id}_year`, a);
      por(`${id}_month`, m);
      por(`${id}_day`, d);
    } else por(id, VALORES.has(col) ? Number(v).toFixed(2).replace('.', ',') : v);
  }
  for (const [k, v] of Object.entries(ocultos)) corpo.append(k, v);
  // Páginas: 0 cliente, 1 produto, 2 venda, 3 plano Gestor, 4 plano Unique.
  corpo.append('pageHistory', { Gestor: '0,1,3,2', Unique: '0,1,4,2' }[colunas.H] || '0,1,2');
  return corpo;
}

async function buscar(url, opcoes = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { ...opcoes, signal: ctrl.signal });
    return { status: r.status, html: await r.text() };
  } finally {
    clearTimeout(timer);
  }
}

/** Página atual do Forms: opções de cada pergunta e os campos ocultos do envio. */
export async function lerForms() {
  const { status, html } = await buscar(`${FORM}/viewform`);
  const dados = html.match(/FB_PUBLIC_LOAD_DATA_ = ([\s\S]*?);\s*<\/script>/)?.[1];
  if (status !== 200 || !dados) throw new Error(`Forms indisponível (${status})`);
  const opcoes = new Map();
  for (const q of JSON.parse(dados)[1][1]) for (const e of q[4] || []) opcoes.set(e[0], e[1] ? e[1].map((o) => o[0]) : null);
  const fbzx = html.match(/name="fbzx" value="([^"]+)"/)?.[1] || '';
  return { opcoes, ocultos: { fvv: '1', ...(fbzx ? { fbzx, partialResponse: `[null,null,"${fbzx}"]` } : {}), submissionTimestamp: '-1' } };
}

/** Diferença entre o card e o Forms de agora, ou null se está tudo igual. */
export function divergencia(colunas, opcoes) {
  for (const id of [TIPO_SOLICITACAO, FUNIL, ...Object.values(PERGUNTAS)]) if (!opcoes.has(id)) return 'o Forms mudou: uma pergunta não existe mais';
  for (const col of ESCOLHAS) {
    const v = colunas[col];
    if (v && !opcoes.get(PERGUNTAS[col])?.includes(v)) return `"${v}" não existe mais no Forms`;
  }
  return null;
}

/** Envia uma resposta. { ok } | { recusado } (nada foi registrado; `login` = vale para todos) | { duvida }. */
export async function enviarAoForms(colunas, forms, email) {
  let r;
  try {
    r = await buscar(`${FORM}/formResponse`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: corpoDoForms(colunas, forms.ocultos, email).toString() });
  } catch (e) {
    return { duvida: `sem resposta do Google (${e?.name || 'erro'})` };
  }
  // Com "Coletar e-mails: verificado" ou "Limitar a 1 resposta", o Google só aceita quem está logado.
  if (r.status === 401 || r.status === 403) return { login: true, recusado: 'o Forms está exigindo login do Google. Em Configurações > Respostas, a coleta de e-mails não pode ficar em "Verificado": escolha a opção em que a pessoa digita o e-mail' };
  if (r.status === 400) return { recusado: 'o Forms recusou os dados' };
  if (r.status === 200 && !/name="fbzx"/.test(r.html)) return { ok: true };
  return { duvida: `resposta inesperada do Google (${r.status})` };
}
