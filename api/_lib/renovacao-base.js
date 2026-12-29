// Base de renovação lida do LondriConnect — SÓ do lado do servidor.
//
// Mês de renovação M (AAAA-MM) = contratos ativos que terminam no mês anterior
// (M−1), como no processo de DEZ/26. Uma linha por cliente:
//   contratos.cliente_id -> financeiro_clientes (CNPJ, contato) -> financeiro_boletos
//   CNPJ -> clientes (razão social, ID Núcleo, aplicativos).
// Depois da renovação o LondriConnect reescreve as datas do contrato; por isso
// só os meses que ainda não renovaram aparecem com a base cheia.
//
// Também aponta o contrato suspeito de DEZ/26: início no mesmo mês do ano
// anterior, 1 parcela, e fim gravado depois de M−1 (à vista com data errada).

import { ErroConfigLondriConnect } from './londriconnect.js';
import { itensDoBoleto } from './cancelamento.js';

const URL_PADRAO = 'https://qgnjwetxbtrhvpnxvneq.supabase.co/rest/v1';
const TIMEOUT_MS = 15000;
const DIA_MS = 86400000;

function chave() {
  const k = String(process.env.SUPABASE_LONDRICONNECT_KEY || '').trim();
  if (!k) throw new ErroConfigLondriConnect();
  return k;
}

async function consultar(tabela, query) {
  const k = chave();
  const base = String(process.env.SUPABASE_LONDRICONNECT_URL || URL_PADRAO).replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${base}/${tabela}?${query}`, { headers: { apikey: k, Authorization: `Bearer ${k}` }, signal: ctrl.signal });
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

/** Consulta com `campo=in.(...)` em pedaços (URL curta). */
async function emLotes(tabela, campo, valores, resto, tamanho = 60) {
  const out = [];
  const unicos = [...new Set(valores.filter(Boolean))];
  for (let i = 0; i < unicos.length; i += tamanho) {
    const lista = unicos.slice(i, i + tamanho).map((v) => `"${String(v).replace(/"/g, '')}"`).join(',');
    out.push(...(await consultar(tabela, `${campo}=in.(${encodeURIComponent(lista)})&${resto}`)));
  }
  return out;
}

// ── Datas ────────────────────────────────────────────────────────────────

export function mesValido(m) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
}
export function somarMeses(mes, n) {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
export function ultimoDia(mes) {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
}
const NOMES_MES = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
export function rotuloMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  return `${NOMES_MES[m - 1]}/${String(a).slice(2)}`;
}
const NOMES_MES_LONGO = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export function mesPorExtenso(mes) {
  const [a, m] = mes.split('-').map(Number);
  return `${NOMES_MES_LONGO[m - 1]} de ${a}`;
}

function mesesEntre(inicio, fim) {
  if (!inicio || !fim) return null;
  const [a1, m1, d1] = inicio.slice(0, 10).split('-').map(Number);
  const [a2, m2, d2] = fim.slice(0, 10).split('-').map(Number);
  let meses = (a2 - a1) * 12 + (m2 - m1) + (d2 >= d1 - 1 ? 1 : 0);
  if (meses <= 0) meses = 1;
  return meses;
}

// ── Contato ──────────────────────────────────────────────────────────────

/**
 * Celular a partir do que veio no cadastro. 11 dígitos com 9 após o DDD = ok;
 * 10 dígitos com 6 a 9 após o DDD ganha o 9 e fica "a confirmar"; fixo = null.
 */
export function celularDe(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 11 && d[2] === '9') return { numero: d, confirmar: false };
  if (d.length === 10 && /[6-9]/.test(d[2])) return { numero: `${d.slice(0, 2)}9${d.slice(2)}`, confirmar: true };
  return null;
}
function fixoDe(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  return d.length === 10 ? d : null;
}
function emailsDe(...vs) {
  const out = [];
  for (const v of vs) {
    for (const e of String(v || '').split(/[;,\s]+/)) {
      const x = e.trim().toLowerCase();
      if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x) && !out.includes(x)) out.push(x);
    }
  }
  return out;
}

/** Contatos do card a partir do LondriConnect (mesma estrutura dos outros painéis). */
export function contatosDoCadastro(fc, cli) {
  const nome = String(fc?.contato || '').trim().slice(0, 80);
  const emails = emailsDe(fc?.email, cli?.email);
  const contatos = [];
  const vistos = new Set();
  for (const bruto of [fc?.celular, fc?.fone, cli?.fone]) {
    const c = celularDe(bruto);
    if (!c || vistos.has(c.numero)) continue;
    vistos.add(c.numero);
    contatos.push({ nome, cargo: '', responsavel: contatos.length === 0, whats: c.numero, email: contatos.length === 0 ? emails[0] || '' : '', horario: '', confirmar: c.confirmar, origem: 'LondriConnect' });
  }
  if (!contatos.length) {
    const fixo = fixoDe(fc?.fone) || fixoDe(cli?.fone);
    contatos.push({ nome, cargo: '', responsavel: true, whats: '', fixo: fixo || '', email: emails[0] || '', horario: '', confirmar: false, origem: 'LondriConnect' });
  }
  for (const e of emails.slice(1, 3)) contatos.push({ nome: '', cargo: '', responsavel: false, whats: '', email: e, horario: '', origem: 'LondriConnect' });
  return contatos;
}

// ── Itens e valores ──────────────────────────────────────────────────────

const limparDesc = (s) => String(s || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');

/**
 * Itens mensais do cliente: descrição do último boleto que fecha com o valor;
 * sem isso, os itens da última parcela do contrato. À vista e parcelado são
 * divididos pelos meses de vigência.
 */
export function itensDoCliente({ boletos = [], itensContrato = [], parcelas, meses }) {
  const fator = parcelas && meses && parcelas < meses ? parcelas / meses : 1;
  const r2 = (v) => Math.round(v * fator * 100) / 100;
  for (const b of boletos) {
    if (b.datacancelamento) continue;
    const itens = itensDoBoleto(limparDesc(b.descricao)).filter((i) => i.familia !== null);
    if (!itens.length) continue;
    const soma = Math.round(itens.reduce((t, i) => t + i.valor, 0) * 100) / 100;
    if (Math.abs(soma - Number(b.valor)) > 0.05) continue;
    return { fonte: 'boleto', vencimento: String(b.datavencimento).slice(0, 10), itens: itens.map((i) => ({ nome: i.nome, valor: r2(i.valor) })) };
  }
  if (itensContrato.length) {
    const ultima = Math.max(...itensContrato.map((i) => Number(i.parcela) || 0));
    const daParcela = itensContrato.filter((i) => (Number(i.parcela) || 0) === ultima);
    const porNome = new Map();
    for (const i of daParcela) {
      const nome = String(i.descricao || '').trim();
      if (!nome) continue;
      porNome.set(nome, (porNome.get(nome) || 0) + (Number(i.vlrtotal) || 0));
    }
    if (porNome.size) return { fonte: 'contrato', vencimento: null, itens: [...porNome].map(([nome, valor]) => ({ nome, valor: r2(valor) })) };
  }
  return { fonte: null, vencimento: null, itens: [] };
}

/** Parcelas vencidas e não pagas (regra do processo). */
export function inadimplenciaDe(boletos, hojeIso) {
  const abertos = boletos.filter((b) => !b.datacancelamento && !b.datapagamento && !(Number(b.valorpago) > 0)
    && String(b.datavencimento).slice(0, 10) < hojeIso);
  if (!abertos.length) return { parcelas: 0, valor: 0, dias: 0 };
  const maisAntigo = abertos.map((b) => String(b.datavencimento).slice(0, 10)).sort()[0];
  return {
    parcelas: abertos.length,
    valor: Math.round(abertos.reduce((t, b) => t + (Number(b.valor) || 0), 0) * 100) / 100,
    dias: Math.round((Date.parse(`${hojeIso}T12:00:00Z`) - Date.parse(`${maisAntigo}T12:00:00Z`)) / DIA_MS),
  };
}

/**
 * Parcelas que valem de fato. Há contratos gravados no LondriConnect como
 * à vista (1 parcela) ou parcelados, mas o cliente recebe boleto todo mês:
 * nesses, dividir o boleto pelos meses do contrato dá uma mensalidade errada
 * (ex.: R$ 260,00 ÷ 17 = R$ 15,29). Mais meses com boleto nos últimos 8 meses
 * do que parcelas no contrato = paga mensal.
 */
export function parcelasEfetivas(parcelas, meses, boletos = [], hojeIso = new Date().toISOString().slice(0, 10)) {
  const p = Number(parcelas) || meses;
  if (!meses || p >= meses) return { parcelas: p, corrigido: false };
  const desde = somarMeses(hojeIso.slice(0, 7), -8);
  const mesesComBoleto = new Set(boletos
    .filter((b) => !b.datacancelamento && b.datavencimento && String(b.datavencimento).slice(0, 7) >= desde && String(b.datavencimento).slice(0, 10) <= hojeIso)
    .map((b) => String(b.datavencimento).slice(0, 7)));
  if (mesesComBoleto.size >= 2 && mesesComBoleto.size > p) return { parcelas: meses, corrigido: true, original: p };
  return { parcelas: p, corrigido: false };
}

export function formaPagamento(parcelas, meses) {
  const p = Number(parcelas) || 0;
  if (!p || !meses || p >= meses) return 'Mensal';
  if (p === 1) return 'À vista';
  return `Parcelado ${p}x`;
}
export function vigenciaDe(meses) {
  if (meses >= 11 && meses <= 13) return 'Anual';
  if (meses === 6) return 'Semestral';
  return `${meses} meses`;
}

/**
 * Data do 1º vencimento da renovação (regras do processo):
 * padrão e parcelado = dia do último vencimento, no mês de renovação;
 * à vista = dia e mês do pagamento + o tempo do contrato.
 */
export function primeiroVencimento({ mes, forma, boletos = [], diaFechamento, meses }) {
  const validos = boletos.filter((b) => !b.datacancelamento && b.datavencimento);
  const dia = (iso) => Number(String(iso).slice(8, 10));
  const montar = (m, d) => {
    const ult = Number(ultimoDia(m).slice(8, 10));
    return `${m}-${String(Math.min(d, ult)).padStart(2, '0')}`;
  };
  if (forma === 'À vista') {
    const pago = validos.find((b) => b.datapagamento);
    if (pago) {
      const base = String(pago.datapagamento).slice(0, 7);
      return montar(somarMeses(base, meses || 12), dia(pago.datapagamento));
    }
  }
  const ref = validos[0]?.datavencimento;
  const d = ref ? dia(ref) : Number(diaFechamento) || 10;
  return montar(mes, d);
}

// ── Leitura da base ──────────────────────────────────────────────────────

/** Cliente cancelado no LondriConnect: fica fora da base de renovação e de toda contagem. */
const ehCancelado = (status) => /^cancelad/i.test(String(status || '').trim());

/** CNPJs/CPFs cancelados. Se houver mais de um cadastro, basta um não cancelado para o cliente ficar. */
export async function docsCancelados(docs) {
  const linhas = await emLotes('clientes', 'cnpj_cpf', docs, 'select=cnpj_cpf,status');
  const cancelados = new Set(linhas.filter((l) => ehCancelado(l.status)).map((l) => l.cnpj_cpf));
  for (const l of linhas) if (!ehCancelado(l.status)) cancelados.delete(l.cnpj_cpf);
  return cancelados;
}

/** Quantos contratos renovam em cada um dos próximos meses (para o seletor de meses). */
export async function contagemProximos(meses, jaRenovados = new Set()) {
  const out = {};
  await Promise.all(meses.map(async (m) => {
    const ant = somarMeses(m, -1);
    const linhas = await consultar('contratos', `select=cliente_id&datacancelamento=is.null&datafim=gte.${ant}-01&datafim=lte.${ultimoDia(ant)}T23:59:59`).catch(() => null);
    if (!linhas) { out[m] = null; return; }
    const ids = [...new Set(linhas.map((l) => l.cliente_id))];
    if (!ids.length) { out[m] = 0; return; }
    const fin = await emLotes('financeiro_clientes', 'cliente_id', ids, 'select=cliente_id,cnpj_cpf').catch(() => null);
    if (!fin) { out[m] = ids.length; return; }
    const docPor = new Map(fin.map((f) => [f.cliente_id, String(f.cnpj_cpf || '').replace(/\D/g, '')]));
    const cancelados = await docsCancelados([...docPor.values()]).catch(() => new Set());
    out[m] = ids.filter((id) => !jaRenovados.has(docPor.get(id)) && !cancelados.has(docPor.get(id))).length;
  }));
  return out;
}

/** cliente_id do LondriConnect para cada CNPJ/CPF (cards importados da planilha). */
export async function clientesPorDoc(docs) {
  const fin = await emLotes('financeiro_clientes', 'cnpj_cpf', docs, 'select=cliente_id,cnpj_cpf,status');
  const out = new Map();
  for (const f of fin) {
    const d = String(f.cnpj_cpf || '').replace(/\D/g, '');
    if (!out.has(d) || /^ativo$/i.test(String(f.status || '').trim())) out.set(d, f.cliente_id);
  }
  return out;
}

/**
 * Base do mês: uma entrada por cliente, com contrato, itens, contato e
 * inadimplência. Não grava nada. `suspeitos` = contratos à vista com fim
 * possivelmente gravado errado: vão para conferência, não direto para a base.
 * Clientes cancelados não entram em nenhuma das duas listas.
 * @returns {Promise<{ base: object[], suspeitos: object[], cancelados: number }>}
 */
export async function lerBaseDoMes(mes, { agora = Date.now() } = {}) {
  if (!mesValido(mes)) throw new Error('mes invalido');
  const ant = somarMeses(mes, -1);
  const anoAntes = somarMeses(mes, -12);
  const sel = 'select=contrato_id,cliente_id,cnpj_cpf,parcelas,datainicio,datafim,diafechamento,datacancelamento';
  const [noMes, suspeitos] = await Promise.all([
    consultar('contratos', `${sel}&datacancelamento=is.null&datafim=gte.${ant}-01&datafim=lte.${ultimoDia(ant)}T23:59:59&limit=3000`),
    consultar('contratos', `${sel}&datacancelamento=is.null&parcelas=eq.1&datainicio=gte.${anoAntes}-01&datainicio=lte.${ultimoDia(anoAntes)}&datafim=gt.${ultimoDia(ant)}&limit=500`),
  ]);
  const contratos = [...noMes.map((c) => ({ ...c, suspeito: false })), ...suspeitos.map((c) => ({ ...c, suspeito: true }))];
  const clienteIds = [...new Set(contratos.map((c) => c.cliente_id))];
  if (!clienteIds.length) return { base: [], suspeitos: [], cancelados: 0 };

  const desde = somarMeses(ant, -14);
  const [fin, todosContratos, boletos, itensContrato] = await Promise.all([
    emLotes('financeiro_clientes', 'cliente_id', clienteIds, 'select=cliente_id,cnpj_cpf,nome,fantasia,fone,celular,email,contato,status,diamensalidade'),
    emLotes('contratos', 'cliente_id', clienteIds, 'select=contrato_id,cliente_id,datafim&datacancelamento=is.null'),
    emLotes('financeiro_boletos', 'cliente_id', clienteIds, `select=cliente_id,datavencimento,valor,valorpago,datapagamento,datacancelamento,descricao&datavencimento=gte.${desde}-01&order=datavencimento.desc&limit=20000`, 40),
    emLotes('contrato_itens', 'contrato_id', contratos.map((c) => c.contrato_id), 'select=contrato_id,parcela,descricao,vlrtotal&order=parcela.desc&limit=20000', 40),
  ]);
  const finPor = new Map(fin.map((f) => [f.cliente_id, f]));
  const docs = [...new Set(fin.map((f) => String(f.cnpj_cpf || '').replace(/\D/g, '')).filter((d) => d.length === 11 || d.length === 14))];
  const clientes = await emLotes('clientes', 'cnpj_cpf', docs, 'select=cnpj_cpf,razao,empresa_id,status,aplicativos,email,fone');
  const cliPor = new Map();
  for (const c of clientes) {
    const atual = cliPor.get(c.cnpj_cpf);
    if (!atual || /^ativo$/i.test(String(c.status || '').trim()) || (ehCancelado(atual.status) && !ehCancelado(c.status))) cliPor.set(c.cnpj_cpf, c);
  }
  const boletosPor = new Map();
  for (const b of boletos) {
    if (!boletosPor.has(b.cliente_id)) boletosPor.set(b.cliente_id, []);
    boletosPor.get(b.cliente_id).push(b);
  }
  const itensPor = new Map();
  for (const i of itensContrato) {
    if (!itensPor.has(i.contrato_id)) itensPor.set(i.contrato_id, []);
    itensPor.get(i.contrato_id).push(i);
  }
  const contratosAtivosPor = new Map();
  for (const c of todosContratos) contratosAtivosPor.set(c.cliente_id, (contratosAtivosPor.get(c.cliente_id) || 0) + 1);

  const hoje = new Date(agora - 3 * 3600 * 1000).toISOString().slice(0, 10);
  const porCliente = new Map();
  // Contratos normais primeiro: o suspeito só entra se o cliente não tiver outro no mês.
  for (const k of [...contratos].sort((x, y) => Number(x.suspeito) - Number(y.suspeito))) {
    if (porCliente.has(k.cliente_id)) continue;
    const f = finPor.get(k.cliente_id) || {};
    const doc = String(f.cnpj_cpf || k.cnpj_cpf || '').replace(/\D/g, '');
    const cli = cliPor.get(doc) || null;
    const meses = mesesEntre(k.datainicio, k.datafim) || 12;
    const bols = boletosPor.get(k.cliente_id) || [];
    const efet = parcelasEfetivas(Number(k.parcelas) || meses, meses, bols, hoje);
    const parcelas = efet.parcelas;
    const forma = formaPagamento(parcelas, meses);
    const itens = itensDoCliente({ boletos: bols, itensContrato: itensPor.get(k.contrato_id) || [], parcelas, meses });
    porCliente.set(k.cliente_id, {
      clienteId: k.cliente_id,
      contratoId: k.contrato_id,
      doc,
      razao: String(cli?.razao || f.nome || f.fantasia || '').trim(),
      idNucleo: Number(cli?.empresa_id) || null,
      statusCliente: String(cli?.status || '').trim(),
      aplicativos: Array.isArray(cli?.aplicativos) ? cli.aplicativos.join(', ') : String(cli?.aplicativos || ''),
      contrato: {
        inicio: String(k.datainicio || '').slice(0, 10) || null,
        fim: String(k.datafim || '').slice(0, 10) || null,
        parcelas,
        meses,
        forma,
        vigencia: vigenciaDe(meses),
        suspeito: !!k.suspeito,
        ...(efet.corrigido ? { parcelasNoContrato: efet.original, formaCorrigida: true } : {}),
        ativos: contratosAtivosPor.get(k.cliente_id) || 1,
      },
      itens: itens.itens,
      itensFonte: itens.fonte,
      itensVencimento: itens.vencimento,
      contatos: contatosDoCadastro(f, cli),
      inadimplencia: inadimplenciaDe(bols, hoje),
      primeiroVencimento: primeiroVencimento({ mes, forma, boletos: bols, diaFechamento: k.diafechamento, meses }),
    });
  }
  const lidos = [...porCliente.values()];
  const todos = lidos.filter((c) => !ehCancelado(c.statusCliente));
  return { base: todos.filter((c) => !c.contrato.suspeito), suspeitos: todos.filter((c) => c.contrato.suspeito), cancelados: lidos.length - todos.length };
}

/**
 * Boletos do mês de renovação para a conferência (fechamento). Uma consulta
 * por lote de clientes. Falha = null (o chamador marca "não verificado").
 * `ateMes` = último mês de vencimento lido (os pendentes de um mês fechado olham mais longe).
 */
export async function boletosDaRenovacao(mes, clienteIds, ateMes = somarMeses(mes, 1)) {
  const de = `${somarMeses(mes, -1)}-20`;
  const ate = ultimoDia(ateMes);
  const linhas = await emLotes('financeiro_boletos', 'cliente_id', clienteIds,
    `select=cliente_id,datavencimento,valor,valorpago,datapagamento,datacancelamento,descricao&datavencimento=gte.${de}&datavencimento=lte.${ate}&order=datavencimento.asc&limit=20000`, 40);
  const por = new Map();
  for (const b of linhas) {
    if (b.datacancelamento) continue;
    if (!por.has(b.cliente_id)) por.set(b.cliente_id, []);
    por.get(b.cliente_id).push({
      vencimento: String(b.datavencimento).slice(0, 10),
      valor: Number(b.valor) || 0,
      valorPago: Number(b.valorpago) || 0,
      pagamento: b.datapagamento ? String(b.datapagamento).slice(0, 10) : null,
    });
  }
  return por;
}

/**
 * Boletos em outros cadastros do mesmo CNPJ/CPF. O LondriConnect às vezes tem
 * dois cadastros financeiros do cliente, e o card aponta para o que não tem boleto.
 * @param {{ cnpj: string, clienteId: string }[]} clientes
 * @returns {Promise<Map<string, { clienteId: string, boletos: object[] }[]>>} por CNPJ/CPF
 */
export async function boletosDeOutrosCadastros(mes, clientes, ateMes) {
  const out = new Map();
  if (!clientes.length) return out;
  const usado = new Map(clientes.map((c) => [c.cnpj, c.clienteId]));
  const fin = await emLotes('financeiro_clientes', 'cnpj_cpf', [...usado.keys()], 'select=cliente_id,cnpj_cpf');
  const outros = fin.map((f) => ({ clienteId: f.cliente_id, cnpj: String(f.cnpj_cpf || '').replace(/\D/g, '') })).filter((f) => usado.has(f.cnpj) && usado.get(f.cnpj) !== f.clienteId);
  if (!outros.length) return out;
  const por = await boletosDaRenovacao(mes, outros.map((o) => o.clienteId), ateMes);
  for (const o of outros) if (por.has(o.clienteId)) out.set(o.cnpj, [...(out.get(o.cnpj) || []), { clienteId: o.clienteId, boletos: por.get(o.clienteId) }]);
  return out;
}

/** Boletos recentes e itens de um cliente só (botão "Atualizar produtos" do card). */
export async function boletosDoCliente(clienteId) {
  return consultar('financeiro_boletos', `cliente_id=eq.${encodeURIComponent(clienteId)}&select=cliente_id,datavencimento,valor,valorpago,datapagamento,datacancelamento,descricao&order=datavencimento.desc&limit=14`);
}

export const _interno = { mesesEntre, emailsDe, limparDesc };
