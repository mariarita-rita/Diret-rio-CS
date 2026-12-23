// Leitura do LondriConnect (Supabase) — SÓ do lado do servidor.
//
// A chave (SUPABASE_LONDRICONNECT_KEY) é a `anon` do Supabase, mas lê a base
// INTEIRA de clientes, financeiro e contratos (contato, mensalidade...). Por
// isso ela nunca vai ao navegador, e quem chama daqui decide o que pode sair
// para fora: o formulário público de cancelamento devolve no máximo a razão
// social de um CNPJ — nunca contato, valor ou nome de pessoa física.
//
// Mesmas tabelas/colunas que os scripts do Apps Script (apps-script-cs) já
// usam: clientes, contratos e financeiro_boletos. CNPJ/CPF gravado só com
// dígitos em `cnpj_cpf`.

const URL_PADRAO = 'https://qgnjwetxbtrhvpnxvneq.supabase.co/rest/v1';
const TIMEOUT_MS = 8000;

export class ErroConfigLondriConnect extends Error {
  constructor() {
    super('SUPABASE_LONDRICONNECT_KEY nao configurada.');
    this.name = 'ErroConfigLondriConnect';
  }
}

function chave() {
  const k = String(process.env.SUPABASE_LONDRICONNECT_KEY || '').trim();
  if (!k) throw new ErroConfigLondriConnect();
  return k;
}

function base() {
  return String(process.env.SUPABASE_LONDRICONNECT_URL || URL_PADRAO).replace(/\/+$/, '');
}

async function consultar(tabela, query) {
  const k = chave();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${base()}/${tabela}?${query}`, {
      headers: { apikey: k, Authorization: `Bearer ${k}` },
      signal: ctrl.signal,
    });
    if (!r.ok) {
      await r.text().catch(() => '');
      throw new Error(`LondriConnect ${tabela} respondeu ${r.status}`);
    }
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  } finally {
    clearTimeout(timer);
  }
}

/** Só dígitos. CNPJ tem 14, CPF 11 — o resto é recusado por quem chama. */
export function documentoValido(doc) {
  return /^(\d{11}|\d{14})$/.test(String(doc || ''));
}

/**
 * Razão social de um CNPJ, para a confirmação no formulário público.
 * CPF devolve sempre `null`: o nome de uma pessoa física não sai para quem só
 * digitou um número.
 */
export async function razaoSocialPorCnpj(cnpj) {
  if (!/^\d{14}$/.test(cnpj)) return null;
  const linhas = await consultar('clientes', `cnpj_cpf=eq.${cnpj}&select=razao,status&limit=5`);
  const melhor = escolherCliente(linhas);
  return melhor ? String(melhor.razao || '').trim() || null : null;
}

/**
 * Razão social e aplicativos de um CNPJ, para o formulário público mostrar
 * a empresa e os serviços que ela tem. CPF -> null (pessoa física).
 */
export async function cadastroParaFormulario(cnpj) {
  if (!/^\d{14}$/.test(cnpj)) return null;
  const linhas = await consultar('clientes', `cnpj_cpf=eq.${cnpj}&select=razao,status,aplicativos&limit=5`);
  const melhor = escolherCliente(linhas);
  const razao = melhor ? String(melhor.razao || '').trim() : '';
  return razao ? { razao, aplicativos: melhor.aplicativos || [] } : null;
}

/**
 * Clientes cuja razão social tem TODAS as palavras (só letras e números, sem
 * acento — como a razão é gravada). Só o ID Núcleo e a razão.
 */
export async function clientesPorNome(palavras) {
  const limpas = palavras.filter((p) => /^[a-z0-9]+$/i.test(p));
  if (!limpas.length) return [];
  const filtro = limpas.map((p) => `razao.ilike.*${p}*`).join(',');
  const linhas = await consultar('clientes', `and=(${filtro})&select=empresa_id,razao&limit=50`);
  return linhas.map((l) => ({ idNucleo: Number(l.empresa_id) || null, razao: String(l.razao || '').trim() }));
}

/** Mais de um cadastro para o mesmo documento: prefere o "Ativo". */
function escolherCliente(linhas) {
  if (!linhas.length) return null;
  return linhas.find((l) => /^ativo$/i.test(String(l.status || '').trim())) || linhas[0];
}

function dataIsoParaMs(v) {
  if (!v) return null;
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Dados internos do cliente para enriquecer a tarefa de cancelamento.
 * Nunca falha a chamada inteira por causa de uma tabela: o que não vier fica
 * de fora (o gerente ainda tem o CNPJ para consultar).
 *
 * @returns {Promise<object|null>} null se o documento não existir em `clientes`
 */
export async function dadosClientePorDocumento(doc) {
  const linhas = await consultar(
    'clientes',
    `cnpj_cpf=eq.${doc}&select=empresa_id,razao,status,aplicativos,cidade,estado,email,versao_sistema,nr_serie_gestor,nr_serie_unique&limit=5`
  );
  const c = escolherCliente(linhas);
  if (!c) return null;

  // A mensalidade NÃO vem daqui: valores vêm só da Carteira CSM (lista do
  // ClickUp que a Maria mantém atualizada a partir do LondriConnect — uma
  // manutenção só). Daqui saem cadastro, contratos e boletos.
  const [contratos, boletos] = await Promise.all([
    consultar(
      'contratos',
      `cnpj_cpf=eq.${doc}&select=datainicio,datafim,datacancelamento&datainicio=not.is.null&order=datainicio.desc&limit=20`
    ).catch(() => []),
    consultar(
      'financeiro_boletos',
      `cnpj=eq.${doc}&select=datavencimento,valor,valorpago,datapagamento,datacancelamento,descricao&order=datavencimento.desc&limit=12`
    ).catch(() => []),
  ]);

  // Cliente desde = início do contrato mais antigo. Contrato vigente = o mais
  // recente sem cancelamento.
  const inicios = contratos.map((k) => dataIsoParaMs(k.datainicio)).filter((v) => v !== null);
  const clienteDesde = inicios.length ? Math.min(...inicios) : null;
  const vigente = contratos.find((k) => !k.datacancelamento) || null;
  const contrato = vigente
    ? { inicio: dataIsoParaMs(vigente.datainicio), fim: dataIsoParaMs(vigente.datafim) }
    : null;

  const apps = Array.isArray(c.aplicativos)
    ? c.aplicativos
    : String(c.aplicativos || '').split(',');
  const aplicativos = apps
    .map((a) => String(a || '').trim())
    .filter((a) => a && !a.startsWith('nao_mapeado'))
    .join(', ');

  return {
    razao: String(c.razao || '').trim(),
    idNucleo: Number(c.empresa_id) || null,
    status: String(c.status || '').trim(),
    aplicativos,
    cidadeUf: [c.cidade, c.estado].map((x) => String(x || '').trim()).filter(Boolean).join('/'),
    email: String(c.email || '').trim(),
    versaoSistema: String(c.versao_sistema || '').trim(),
    nrSerie: String(c.nr_serie_gestor || c.nr_serie_unique || '').trim(),
    clienteDesde,
    contrato,
    boletos: boletos.map((b) => ({
      vencimento: String(b.datavencimento || '').slice(0, 10) || null,
      valor: Number(b.valor) || 0,
      pago: !!b.datapagamento || Number(b.valorpago) > 0,
      cancelado: !!b.datacancelamento,
      descricao: String(b.descricao || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, 2000),
    })).filter((b) => b.vencimento),
  };
}
