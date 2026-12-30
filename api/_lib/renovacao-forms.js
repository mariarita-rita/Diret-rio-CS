// Envio dos Aptos ao Forms "Comercial - Financeiro - CS" pela extensão do navegador
// (extensao-moskit), a mesma que os vendedores usam no Moskit.
//
// O Forms exige login do Google e registra o e-mail de quem envia, que o Financeiro
// usa para mandar a cópia. Por isso o envio sai da aba de quem clicou, e não daqui:
// o servidor confere as opções com o Forms de agora e devolve os campos prontos.

export const FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSftTW3egRhUZjxWV3Z0IdHZ7KFsnHOmWsmhy5k-EqSCa0sA4Q';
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

/** Respostas por número da pergunta, no formato que a extensão digita no Forms. */
export function camposDoForms(colunas) {
  const campos = { [TIPO_SOLICITACAO]: 'Renovação', [FUNIL]: 'Renovação' };
  for (const [col, id] of Object.entries(PERGUNTAS)) {
    const v = colunas[col];
    if (v === undefined || v === null || v === '') continue;
    if (DATAS.has(col)) campos[id] = String(v).split('/').reverse().join('-');
    else campos[id] = VALORES.has(col) ? Number(v).toFixed(2).replace('.', ',') : String(v);
  }
  return campos;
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

/** Opções de cada pergunta na página atual do Forms. */
export async function lerForms() {
  const { status, html } = await buscar(`${FORM}/viewform`);
  const dados = html.match(/FB_PUBLIC_LOAD_DATA_ = ([\s\S]*?);\s*<\/script>/)?.[1];
  if (status !== 200 || !dados) throw new Error(`Forms indisponível (${status})`);
  const opcoes = new Map();
  for (const q of JSON.parse(dados)[1][1]) for (const e of q[4] || []) opcoes.set(e[0], e[1] ? e[1].map((o) => o[0]) : null);
  return { opcoes };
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

// ── Lote, pelo script do Google (scripts/forms-renovacao.gs) ─────────────

const URL_SCRIPT = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
const urlDoScript = () => String(process.env.RENOVACAO_FORMS_URL || '').trim();
const chaveDoScript = () => String(process.env.RENOVACAO_FORMS_CHAVE || '').trim();
/** O lote só existe depois de instalar o script (docs/instalar-envio-forms.md). */
export const loteDisponivel = () => URL_SCRIPT.test(urlDoScript()) && !!chaveDoScript();

const ERROS_SCRIPT = {
  chave: 'A chave do script não confere com a da Vercel.',
  ocupado: 'Outro envio está em andamento. Espere um minuto e tente de novo.',
  forms: 'O script não conseguiu abrir o Forms.',
};

/** Colunas no formato que o script espera, com o nível do Simplaz à parte. */
export function colunasDoLote(colunas, linhas) {
  const nivel = linhas.map((l) => String(l.nome || '').match(/simplaz.*\b(ouro|prata|bronze)\b/i)?.[1]).find(Boolean);
  const out = { ...colunas, SIMPLAZ: nivel ? nivel[0].toUpperCase() + nivel.slice(1).toLowerCase() : '' };
  for (const col of VALORES) out[col] = Number(colunas[col]).toFixed(2).replace('.', ',');
  return out;
}

/**
 * Envia (ou só simula) até 10 clientes. O script guarda quem já foi, então
 * repetir depois de uma queda não duplica. Lança ErroLote se não houve resposta.
 */
export async function enviarLote(clientes, simular) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 50000);
  let r;
  try {
    const resp = await fetch(urlDoScript(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chave: chaveDoScript(), simular: simular !== false, clientes }), signal: ctrl.signal });
    r = JSON.parse(await resp.text());
  } catch (e) {
    console.error(`[renovacao] script do forms: ${e?.name}`);
    throw new ErroLote('O script do Google não respondeu.');
  } finally {
    clearTimeout(timer);
  }
  if (!r?.ok || !Array.isArray(r.resultados)) throw new ErroLote(ERROS_SCRIPT[r?.erro] || 'O script do Google recusou o pedido.', true);
  return new Map(r.resultados.map((x) => [x.id, x]));
}

/** Respostas do Forms lançadas por outros consultores desde a data. Só leitura. */
export async function lerLancamentos(desde) {
  let r;
  try {
    const resp = await fetch(urlDoScript(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chave: chaveDoScript(), acao: 'respostas', desde }), signal: AbortSignal.timeout(45000) });
    r = JSON.parse(await resp.text());
  } catch (e) {
    console.error(`[renovacao] respostas do forms: ${e?.name}`);
    throw new ErroLote('O script do Google não respondeu.');
  }
  if (r?.erro === 'pedido') throw new ErroLote('O script do Google está em uma versão antiga. Atualize o código e publique uma nova versão.');
  if (r?.erro === 'planilha') throw new ErroLote('O script não conseguiu ler a planilha de respostas. Confira se a conta que instalou tem acesso a ela.');
  if (!r?.ok || !Array.isArray(r.respostas)) throw new ErroLote(ERROS_SCRIPT[r?.erro] || 'O script do Google recusou o pedido.');
  return r.respostas;
}

/** `nadaEnviado`: o script respondeu antes de tentar qualquer cliente. */
export class ErroLote extends Error {
  constructor(mensagem, nadaEnviado = false) {
    super(mensagem);
    this.nadaEnviado = nadaEnviado;
  }
}
