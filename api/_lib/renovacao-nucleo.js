// Núcleo do Painel de Renovações: o que o painel (sessão da gestão), a página
// do cliente (link assinado) e a rotina do Waipe (chave de máquina) usam em
// comum — campos da lista, leitura do card, cálculo, configuração do mês,
// link do cliente, mensagens e as mudanças de etapa.
//
// Lista "Renovações" no ClickUp. Campos achados pelo NOME. Um card por
// cliente e mês de renovação; um card "⚙️ Configuração AAAA-MM" por mês guarda
// os parâmetros, mínimos e grupos de exceção resolvidos (Painel - dados).

import crypto from 'node:crypto';
import { taskIdValido } from './http.js';
import {
  atualizarTask,
  cfOpcaoId,
  cfVal,
  criarComentario,
  criarTaskNaLista,
  gravarCampo,
  limparCampo,
  listarTasksDaLista,
  metaDaLista,
  obterTaskComMarkdown,
} from './clickup.js';
import { calcular, observacaoFinanceiro, parametros, prepararItens, formatar } from './renovacao-calculo.js';
import { mesPorExtenso, rotuloMes } from './renovacao-base.js';
import { telefoneParaE164, garantirContato, garantirConversa, enviarMensagem } from './umbler.js';

export const LISTA_RENOVACOES = '1400440000019323';
export const BASE_PUBLICA = 'https://diretoriocs.vercel.app';
const { brl, r2 } = formatar;
const DIA_MS = 86400000;

export const NOMES_CAMPOS = {
  painel: 'Painel - dados',
  cnpj: 'CNPJ/CPF',
  idNucleo: 'ID Núcleo',
  etapaDesde: 'Etapa desde',
  gerente: 'Gerente de contas',
  mes: 'Mês de renovação',
  mensalidade: 'Mensalidade atual',
  reajuste: 'Reajuste',
  nova: 'Nova mensalidade',
  proposto: 'Valor proposto',
  atraso: 'Valor em atraso',
  parcelasAtraso: 'Parcelas em atraso',
  assinatura: 'Data de assinatura',
  regra: 'Regra de reajuste',
  motivo: 'Motivo da recusa',
  forms: 'Resultado Forms',
  cancelamento: 'Card de cancelamento',
};
const OBRIGATORIOS = ['painel', 'cnpj', 'mes', 'mensalidade', 'reajuste', 'nova'];

export const ETAPA = {
  validacao: 'em validação',
  pronto: 'pronto para disparo',
  whatsapp: 'whatsapp enviado',
  email: 'e-mail enviado',
  proposta: 'proposta do cliente',
  apto: 'apto',
  negociacao: 'negociação interna',
  inadimplente: 'inadimplente',
  enviado: 'enviado ao financeiro',
  efetivado: 'efetivado',
  naoAceitou: 'não aceitou',
};
export const ETAPAS_PADRAO = Object.values(ETAPA);
/** Etapas em que o cliente já aceitou (contam no incremento). */
export const ETAPAS_ACEITE = new Set([ETAPA.apto, ETAPA.enviado, ETAPA.efetivado]);
/** Etapas em que o cliente ainda não respondeu. */
export const ETAPAS_SEM_RESPOSTA = new Set([ETAPA.validacao, ETAPA.pronto, ETAPA.whatsapp, ETAPA.email]);

export const MOTIVOS = {
  preco: 'O valor ficou alto',
  nao_usa: 'Não uso tudo o que contratei',
  trocar: 'Vou trocar de sistema',
  encerrando: 'Estou encerrando a empresa',
  outro: 'Outro motivo',
};

export const PREFIXO_CONFIG = '⚙️ Configuração';

const normNome = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
const chaveNome = (v) => normNome(v).replace(/[^a-z0-9/ -]/g, '').replace(/\s+/g, ' ').trim();
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
export const opcaoPorNome = (ops, nome) => (ops || []).find((o) => normNome(o.nome) === normNome(nome)) || null;

// ── Metadados da lista (cache curto) ─────────────────────────────────────

let metaCache = null;
const META_TTL_MS = 10 * 60 * 1000;

export async function meta() {
  if (metaCache && Date.now() - metaCache.em < META_TTL_MS) return metaCache.valor;
  const { statuses, campos } = await metaDaLista(LISTA_RENOVACOES);
  const ids = {};
  const opcoes = {};
  for (const [chave, nome] of Object.entries(NOMES_CAMPOS)) {
    const f = campos.find((c) => chaveNome(c.name) === chaveNome(nome));
    ids[chave] = f?.id || null;
    if (f && (f.type === 'drop_down' || f.type === 'labels')) {
      opcoes[chave] = (f.type_config?.options || []).map((o) => ({ id: o.id, nome: o.name || o.label, cor: o.color || null }));
    }
  }
  const ordem = (s) => {
    const i = ETAPAS_PADRAO.indexOf(String(s.status).toLowerCase());
    return i < 0 ? 100 + (s.orderindex ?? 0) : i;
  };
  const etapas = statuses.slice().sort((a, b) => ordem(a) - ordem(b)).map((s) => ({ nome: String(s.status).toLowerCase(), cor: s.color, tipo: s.type }));
  const valor = {
    ids,
    opcoes,
    etapas,
    faltando: OBRIGATORIOS.filter((k) => !ids[k]).map((k) => NOMES_CAMPOS[k]),
    faltandoEtapas: ETAPAS_PADRAO.filter((e) => !etapas.some((x) => x.nome === e)),
    motivos: MOTIVOS,
  };
  metaCache = { em: Date.now(), valor };
  return valor;
}

// ── Leitura de um card ───────────────────────────────────────────────────

export function lerPainel(t, idCampo) {
  if (!idCampo) return {};
  const f = (t.custom_fields || []).find((c) => c.id === idCampo);
  if (!f || typeof f.value !== 'string' || !f.value.trim()) return {};
  try {
    const v = JSON.parse(f.value);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export const ehConfig = (t) => String(t.name || '').startsWith(PREFIXO_CONFIG);

export function mapCaso(t, m) {
  const v = (chave) => (m.ids[chave] ? cfVal(t, m.ids[chave]) : null);
  const status = String(t.status?.status || '').toLowerCase();
  return {
    id: t.id,
    url: t.url || `https://app.clickup.com/t/${t.id}`,
    nome: t.name,
    razao: String(t.name || '').split(' — ')[0].trim(),
    status,
    criadoEm: num(t.date_created),
    atualizadoEm: num(t.date_updated),
    mes: String(v('mes') || '').trim(),
    gerente: v('gerente'),
    gerenteId: m.ids.gerente ? cfOpcaoId(t, m.ids.gerente) : null,
    cnpj: String(v('cnpj') || '').replace(/\D/g, ''),
    idNucleo: num(v('idNucleo')),
    mensalidade: num(v('mensalidade')),
    reajuste: num(v('reajuste')),
    nova: num(v('nova')),
    proposto: num(v('proposto')),
    atraso: num(v('atraso')),
    parcelasAtraso: num(v('parcelasAtraso')),
    assinatura: num(v('assinatura')),
    regra: v('regra'),
    regraId: m.ids.regra ? cfOpcaoId(t, m.ids.regra) : null,
    motivo: v('motivo'),
    forms: v('forms'),
    cancelamentoUrl: v('cancelamento'),
    etapaDesde: num(v('etapaDesde')),
    painel: lerPainel(t, m.ids.painel),
  };
}

/** Todas as tasks da lista: cards de cliente e cards de configuração, por mês. */
export async function carregarLista() {
  const [tasks, m] = await Promise.all([listarTasksDaLista(LISTA_RENOVACOES), meta()]);
  const casos = [];
  const configs = {};
  for (const t of tasks) {
    const c = mapCaso(t, m);
    if (ehConfig(t)) configs[c.mes] = { id: t.id, ...c.painel };
    else casos.push(c);
  }
  return { casos, configs, m };
}

export async function carregarCaso(id) {
  if (!taskIdValido(id)) return null;
  const [task, m] = await Promise.all([obterTaskComMarkdown(id), meta()]);
  if (!task || String(task.list?.id) !== LISTA_RENOVACOES || ehConfig(task)) return null;
  return { task, caso: mapCaso(task, m), m };
}

/**
 * Configuração de um mês (card ⚙️). Sem card: objeto vazio. Percorre todas as
 * páginas (há meses com mais de 100 cards) e deixa o erro do ClickUp subir:
 * tratar falha como "sem configuração" criaria um segundo card ⚙️.
 */
export async function configDoMes(mes, m) {
  const meta_ = m || (await meta());
  if (!meta_.ids.mes) return {};
  const { tasksPorCampo } = await import('./clickup.js');
  for (let pagina = 0; pagina < 20; pagina++) {
    const tasks = await tasksPorCampo(LISTA_RENOVACOES, meta_.ids.mes, mes, pagina);
    const t = tasks.find(ehConfig);
    if (t) return { id: t.id, ...lerPainel(t, meta_.ids.painel) };
    if (tasks.length < 100) break;
  }
  return {};
}

// ── Cálculo do card ──────────────────────────────────────────────────────

const ehNuvem = (itens) => /\b(cloud|nuvem)\b/i.test((itens || []).map((i) => i.nome).join(' '));

/** Mínimos por produto que valem para este card (config do mês + grupo de exceção). */
function minimosDoCaso(excecoes, config) {
  const out = { ...(config?.minimos || {}) };
  for (const [cod, g] of Object.entries(config?.grupos || {})) {
    if (!cod.startsWith('teto:') || !(Number(g?.minimo) > 0)) continue;
    if (excecoes.includes(cod)) out[cod.slice(5)] = Number(g.minimo);
  }
  return out;
}

/**
 * Reajuste do card: cálculo pela regra escolhida e, se houver valor negociado
 * (proposta aceita), o valor final passa a ser o negociado.
 */
export function calculoDoCaso(caso, configDoMesAtual = {}) {
  const p = caso.painel || {};
  // Quem já saiu da validação segue com as regras daquele momento: mudar uma
  // regra para os que ficaram não altera o valor de quem já foi comunicado.
  const config = p.regras && caso.status !== ETAPA.validacao ? { ...configDoMesAtual, ...p.regras } : configDoMesAtual;
  const param = parametros(config.parametros);
  const meses = p.contrato?.meses || 12;
  const prep = (minimos) => prepararItens(p.itens || [], { meses, nuvem: ehNuvem(p.itens), param, minimos });
  // 1ª passada sem os ajustes de grupo, só para saber em que grupos o card cai.
  const base = calcular(prep(config?.minimos || {}), p.escolha || {}, { param });
  const excecoes = excecoesDoCaso(caso, base, param);
  let calc = base;
  if (Object.keys(config?.grupos || {}).some((k) => excecoes.includes(k))) {
    const itens = prep(minimosDoCaso(excecoes, config));
    calc = calcular(itens, escolhaComGrupo(p.escolha || {}, itens, excecoes, config), { param });
  }
  const negociado = Number(p.negociado?.valor) > 0 ? r2(p.negociado.valor) : null;
  // Card importado da planilha "Renovações automáticas 2026": valem os valores
  // que foram ao Financeiro, não o recálculo com as regras de hoje.
  const pl = p.planilha;
  // Renegociação feita pelo gerente depois do envio: muda só o valor novo.
  const renegociado = p.negociado?.origem === 'renegociacao' ? negociado : null;
  if (pl && Number(pl.nova) > 0 && (!negociado || renegociado)) {
    const atual = r2(pl.atual);
    const nova = renegociado ?? r2(pl.nova);
    const linhas = calc.linhas.map((l) => ({ ...l, marcado: false, novo: l.valor, pct: 0, rotulo: '', aviso: null }));
    return {
      ...calc, linhas, atual, reajuste: r2(nova - atual), nova, noTeto: false, acimaTetoTotal: false,
      minimo: Math.max(atual, Math.min(calc.minimo, nova)), excecoes: [], negociado: renegociado, importado: true,
      final: { nova, reajuste: r2(nova - atual) }, param,
      observacao: (!renegociado && pl.observacao) || `Mensalidade atual ${brl(atual)} → nova mensalidade ${brl(nova)} (+${brl(nova - atual)}/mês).`,
    };
  }
  const nova = negociado ?? calc.nova;
  const retorno = textoRetorno(p);
  const observacao = negociado
    ? `Valor negociado com o cliente: mensalidade atual ${brl(calc.atual)} → nova mensalidade ${brl(nova)} (${nova < calc.atual ? '-' : '+'}${brl(Math.abs(nova - calc.atual))}/mês). Reajuste calculado antes da negociação: +${brl(calc.reajuste)}/mês.${retorno ? ` | ${retorno}` : ''}`
    : observacaoFinanceiro(calc, retorno);
  return { ...calc, excecoes, negociado, final: { nova, reajuste: r2(nova - calc.atual) }, param, observacao };
}

/**
 * Valor de reajuste definido para o grupo (ex.: NF-e em promoção vai para
 * R$ 89,90): vale para o card que segue no Automático; quem já escolheu outra
 * regra no card fica com a escolha dele.
 */
function escolhaComGrupo(escolha, itens, excecoes, config) {
  if ((escolha.regra || 'auto') !== 'auto') return escolha;
  const manual = {};
  for (const cod of excecoes) {
    const v = Number(config?.grupos?.[cod]?.valor);
    if (!cod.startsWith('teto:') || !(v > 0)) continue;
    for (const it of itens) if (it.chave === cod.slice(5)) manual[it.nome] = v;
  }
  if (!Object.keys(manual).length) return escolha;
  return { ...escolha, regra: 'pers', manual: { ...(escolha.manual || {}), ...manual } };
}

/** "Retorno" do cliente acrescentado à observação do Financeiro. */
export function textoRetorno(p) {
  const r = p.retorno;
  if (!r) return '';
  const quando = r.em ? new Date(r.em).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '';
  const canal = { link: 'pela página de renovação', email: 'pelo e-mail, na página de renovação', whatsapp: 'pelo WhatsApp', manual: 'registrado pelo CS', pagamento: 'pelo pagamento do boleto reajustado' }[r.canal] || '';
  if (r.tipo === 'aceite') return `Retorno: cliente ACEITOU a renovação ${canal}${quando ? ` em ${quando}` : ''}.`;
  if (r.tipo === 'proposta') return `Retorno: renovação negociada ${canal}, valor de ${brl(r.valor)}${quando ? ` em ${quando}` : ''}.`;
  return '';
}

// ── Exceções (grupos para a validação) ───────────────────────────────────

export const TITULO_GRUPO = {
  so_usuario: 'Só usuário adicional no boleto',
  teto: (prod) => `Teto de 35% e ainda abaixo da tabela · ${prod}`,
  fora_tabela: 'Produto fora da Tabela de Preços',
  sem_celular: 'Sem celular para WhatsApp',
  nono_digito: 'Número que ganhou o 9 (a confirmar)',
  varios_contratos: 'Mais de um contrato ativo',
  inadimplente: 'Mais parcelas vencidas que o corte',
  atraso_longo: '1 parcela em atraso há mais de 300 dias',
  contato_compartilhado: 'Mesmo e-mail ou telefone em mais de um CNPJ',
  forms_sem_opcao: 'Valor sem opção no Forms',
  sem_itens: 'Sem produtos no último boleto',
};

/** Códigos de exceção de um card (já com o cálculo). */
export function excecoesDoCaso(caso, calc, param) {
  const p = caso.painel || {};
  const out = [];
  if (!(p.itens || []).length) out.push('sem_itens');
  // Só usuário no boleto: o plano costuma ter sido pago à vista e não aparecer.
  else if (calc.linhas.length && calc.linhas.every((l) => l.usuario)) out.push('so_usuario');
  if (calc.noTeto) {
    const principal = calc.linhas.filter((l) => l.marcado && l.tabela).sort((a, b) => (b.tabela - b.novo) - (a.tabela - a.novo))[0];
    if (principal && principal.novo < principal.tabela * 0.85) out.push(`teto:${principal.chave}`);
  }
  if (calc.linhas.some((l) => !l.chave && !l.usuario && l.marcado)) out.push('fora_tabela');
  const contatos = p.contatos || [];
  if (!contatos.some((c) => telefoneParaE164(c.whats))) out.push('sem_celular');
  if (contatos.some((c) => c.confirmar && c.whats)) out.push('nono_digito');
  if ((p.contrato?.ativos || 1) > 1) out.push('varios_contratos');
  const parc = p.inadimplencia?.parcelas || 0;
  if (parc > param.corteParcelas) out.push('inadimplente');
  else if (parc === 1 && (p.inadimplencia?.dias || 0) > 300) out.push('atraso_longo');
  if (formsSemOpcao(p, calc.linhas).length) out.push('forms_sem_opcao');
  return out;
}

/** Marca contato compartilhado entre CNPJs diferentes do mesmo mês. */
export function marcarCompartilhados(casos) {
  const donos = new Map();
  for (const c of casos) {
    for (const ct of c.painel?.contatos || []) {
      for (const k of [ct.email && `e:${String(ct.email).toLowerCase()}`, ct.whats && `t:${String(ct.whats).replace(/\D/g, '')}`].filter(Boolean)) {
        if (!donos.has(k)) donos.set(k, new Set());
        donos.get(k).add(c.cnpj);
      }
    }
  }
  const repetidos = new Set([...donos].filter(([, s]) => s.size > 1).map(([k]) => k));
  return (c) => (c.painel?.contatos || []).some((ct) => repetidos.has(ct.email && `e:${String(ct.email).toLowerCase()}`) || repetidos.has(ct.whats && `t:${String(ct.whats).replace(/\D/g, '')}`));
}

// ── Link do cliente (token assinado) ─────────────────────────────────────

const VALIDADE_LINK_MS = 45 * DIA_MS;
const PREFIXO_TOKEN = 'renovacao.v1.';
function segredo() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET ausente ou curto.');
  return s;
}
const b64 = (v) => Buffer.from(v).toString('base64url');
const assinar = (corpo) => b64(crypto.createHmac('sha256', segredo()).update(PREFIXO_TOKEN + corpo).digest());

export function assinarTokenRenovacao(taskId, emitidoEm) {
  const corpo = b64(`${taskId}.${emitidoEm}`);
  return `${corpo}.${assinar(corpo)}`;
}
export function verificarTokenRenovacao(token, agora = Date.now()) {
  const t = String(token || '');
  if (t.length > 300) return null;
  const [corpo, sig] = t.split('.');
  if (!corpo || !sig) return null;
  const esperado = Buffer.from(assinar(corpo));
  const recebido = Buffer.from(sig);
  if (esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) return null;
  const [taskId, em] = Buffer.from(corpo, 'base64url').toString('utf8').split('.');
  const emitidoEm = Number(em);
  if (!taskIdValido(taskId) || !Number.isFinite(emitidoEm)) return null;
  return { taskId, emitidoEm, expirado: agora - emitidoEm > VALIDADE_LINK_MS };
}
export const urlDoLink = (taskId, emitidoEm) => `${BASE_PUBLICA}/renovacao?t=${assinarTokenRenovacao(taskId, emitidoEm)}`;

// ── Gravação ─────────────────────────────────────────────────────────────

/**
 * Grava no card o painel e os campos derivados do cálculo, e muda a etapa.
 * `extra` = { proposto, assinatura, motivoId, forms, cancelamentoUrl }.
 */
export async function gravarCaso(caso, m, { painel, status, config, extra = {}, comentario, autor = 'CS Hub' } = {}) {
  let painelFinal = painel || caso.painel || {};
  if (status && status !== caso.status) {
    if (caso.status === ETAPA.validacao && config) painelFinal = { ...painelFinal, regras: { parametros: config.parametros, minimos: config.minimos, grupos: config.grupos } };
    else if (status === ETAPA.validacao && painelFinal.regras) {
      const { regras, ...resto } = painelFinal;
      painelFinal = resto;
    }
  }
  const calc = calculoDoCaso({ ...caso, painel: painelFinal }, config);
  const escritas = [];
  const json = JSON.stringify(painelFinal);
  if (json.length > 30000) throw new Error('painel grande demais');
  if (m.ids.painel && json !== JSON.stringify(caso.painel || {})) escritas.push([m.ids.painel, json]);
  if (m.ids.mensalidade && r2(caso.mensalidade) !== calc.atual) escritas.push([m.ids.mensalidade, calc.atual]);
  if (m.ids.reajuste && r2(caso.reajuste) !== calc.final.reajuste) escritas.push([m.ids.reajuste, calc.final.reajuste]);
  if (m.ids.nova && r2(caso.nova) !== calc.final.nova) escritas.push([m.ids.nova, calc.final.nova]);
  const regraNome = calc.negociado ? 'Personalizado' : calc.regraCampo;
  const regraOp = opcaoPorNome(m.opcoes.regra, regraNome);
  if (regraOp && regraOp.id !== caso.regraId) escritas.push([m.ids.regra, regraOp.id]);
  if (extra.proposto !== undefined && m.ids.proposto) escritas.push([m.ids.proposto, extra.proposto]);
  if (extra.assinatura && m.ids.assinatura) escritas.push([m.ids.assinatura, extra.assinatura]);
  if (extra.motivoId && m.ids.motivo) escritas.push([m.ids.motivo, extra.motivoId]);
  if (extra.forms !== undefined && m.ids.forms) escritas.push([m.ids.forms, extra.forms]);
  if (extra.cancelamentoUrl && m.ids.cancelamento) escritas.push([m.ids.cancelamento, extra.cancelamentoUrl]);
  for (const [id, valor] of escritas) {
    if (valor === null) await limparCampo(caso.id, id);
    else await gravarCampo(caso.id, id, valor);
  }
  const agora = Date.now();
  const mudou = status && status !== caso.status && m.etapas.some((e) => e.nome === status);
  if (mudou) {
    await atualizarTask(caso.id, { status });
    if (m.ids.etapaDesde) await gravarCampo(caso.id, m.ids.etapaDesde, agora, { value_options: { time: true } }).catch(() => {});
  }
  const textos = [];
  if (comentario) textos.push(comentario);
  if (mudou) textos.push(`${autor} moveu de "${caso.status}" para "${status}".`);
  if (textos.length) await criarComentario(caso.id, textos.join('\n')).catch(() => {});
  return { ...caso, painel: painelFinal, status: mudou ? status : caso.status, mensalidade: calc.atual, reajuste: calc.final.reajuste, nova: calc.final.nova };
}

// ── Mensagens ────────────────────────────────────────────────────────────

const primeiroNome = (n) => {
  const p = String(n || '').trim().split(/\s+/)[0] || '';
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : '';
};
const saudacao = (nome) => (nome ? `Olá, ${primeiroNome(nome)}!` : 'Olá!');

/** Modelos de mensagem. `{link}` é trocado pelo link na hora do envio. */
export function modelosMensagem(caso, calc, contatoNome = '') {
  const s = saudacao(contatoNome);
  const razao = caso.razao;
  const mes = caso.mes ? mesPorExtenso(caso.mes) : 'a renovação';
  const proposto = Number(caso.painel?.proposta?.valor) || 0;
  const neg = caso.painel?.negociado;
  const contra = Number(caso.painel?.contra?.valor) || 0;
  const m = {
    renovacao: `${s} Tudo bem? 😊\nAqui é do time de Sucesso do Cliente da Londrisoft.\n\nO contrato da *${razao}* renova em ${mes}, e a sua nova mensalidade já está disponível para confirmação.\n\n👉 *Confira a sua nova mensalidade e confirme a renovação:*\n{link}\n\nLeva cerca de 2 minutos. Se ficar alguma dúvida, é só responder por aqui. Obrigado pela parceria!`,
    // Segundo envio, para quem ainda não respondeu.
    lembrete: `${s} Tudo bem?\n\nO contrato da *${razao}* renova em ${mes}, e *ainda não recebemos a sua confirmação*.\n\nPara manter o contrato ativo e o seu sistema em operação, sem imprevistos, pedimos que você confira a nova mensalidade e confirme a renovação o quanto antes:\n{link}\n\nLeva cerca de 2 minutos. Se precisar de ajuda, é só responder por aqui. 😊`,
    aceitarProposta: `${s} Obrigado por nos enviar a sua proposta para a renovação da ${razao}. 😊\n\nAnalisamos com carinho e conseguimos aceitar o valor de ${brl(proposto)} por mês. A sua renovação já está confirmada, e o nosso Financeiro segue com os próximos passos.\n\nObrigado por continuar com a gente!`,
    contraproposta: `${s} Obrigado por nos enviar a sua proposta para a renovação da ${razao}. 😊\n\nAnalisamos com carinho o valor que você sugeriu (${brl(proposto)}) e conseguimos chegar a {valor} por mês.\n\nVocê pode conferir e responder por aqui:\n{link}`,
    gerente: `${s} Obrigado por nos enviar a sua proposta para a renovação da ${razao}. 😊\n\nPara chegarmos juntos ao melhor formato, o nosso time de gerentes de contas vai entrar em contato com você nos próximos dias.`,
    confirmacao: `${s} Recebemos a sua confirmação da renovação da ${razao}. 😊\n\nA nova mensalidade fica em {valor}, e o nosso Financeiro segue com os próximos passos. Obrigado por continuar com a gente!`,
  };
  // Reenvio das respostas: só existe depois que a proposta foi respondida.
  const origem = neg?.origem === 'forms' ? neg.antes?.origem : neg?.origem;
  m.reenvioAceite = origem === 'proposta' ? m.aceitarProposta.replace(brl(proposto), brl(neg.valor))
    : origem === 'contraproposta' ? m.confirmacao.replaceAll('{valor}', brl(neg.valor)) : null;
  m.reenvioContra = caso.status === ETAPA.proposta && contra ? m.contraproposta.replaceAll('{valor}', brl(contra)) : null;
  return m;
}

/** Contatos do card com WhatsApp válido (só eles recebem mensagem). */
export function contatosComWhats(caso) {
  const vistos = new Set();
  const out = [];
  for (const c of caso.painel?.contatos || []) {
    const e164 = telefoneParaE164(c.whats);
    if (!e164 || vistos.has(e164)) continue;
    vistos.add(e164);
    out.push({ nome: String(c.nome || '').trim(), e164, confirmar: !!c.confirmar, responsavel: !!c.responsavel });
  }
  return out.sort((a, b) => Number(b.responsavel) - Number(a.responsavel));
}

/** Manda WhatsApp pelo uTalk para um contato do card. */
export async function mandarWhats(caso, destino, texto) {
  const contactId = await garantirContato(destino.e164, destino.nome || caso.razao);
  if (!contactId) throw new Error('uTalk não devolveu o contato');
  const conv = await garantirConversa(contactId);
  if (!conv) throw new Error('uTalk não devolveu a conversa');
  await enviarMensagem(conv.id, texto);
}

/** Registro de comunicação no painel (histórico do card). */
export function comComunicacao(painel, item) {
  const lista = Array.isArray(painel.comunicacao) ? painel.comunicacao.slice(-29) : [];
  return { ...painel, comunicacao: [...lista, { em: Date.now(), ...item }] };
}

// ── Forms do Financeiro ──────────────────────────────────────────────────

const dataBr = (v) => {
  if (!v) return '';
  const iso = typeof v === 'number' ? new Date(v - 3 * 3600 * 1000).toISOString().slice(0, 10) : String(v).slice(0, 10);
  return iso.split('-').reverse().join('/');
};

export const NOMES_FORMS = {
  A: 'MD Cliente (ID Núcleo)', B: 'Nome do Consultor', C: 'Valor do reajuste', D: 'CPF/CNPJ', E: 'Razão Social', F: 'Nome contato e Telefone/Whats', G: 'E-mail',
  H: 'Produto Contratado', I: 'Planos Unique', J: 'Planos Gestor', K: 'Qtd de usuários (Gestor MOB)', L: 'Qtd usuários (Gestor, Unique, Analytics, Simplaz)', M: 'Data 1º vencimento',
  N: 'MRR (mensalidade)', O: 'ARR (valor anual)', P: 'Data de assinatura', Q: 'Já é da base?', R: 'Valor do onboarding', S: 'Prazo / periodicidade', T: 'Forma de pagamento',
  U: 'Observação', V: 'Observação do onboarding', W: 'Número de série',
};
/**
 * Opções dos campos de escolha, escritas exatamente como no Forms "Comercial -
 * Financeiro - CS" (inclusive os erros de digitação de lá: o Google recusa
 * qualquer texto diferente). Conferidas em 28/12/2026. Mudou lá, mude aqui.
 */
export const OPCOES_FORMS = {
  B: ['Clayton', 'Gian Luca', 'Patricia', 'Adriano', 'CS/Marketing', 'Raul Tomiotto'],
  H: ['Gestor', 'Unique', 'Treinamento Avulso/ Impressora/ certificado', 'Analytics Inteligência de vendas', 'Simplaz', 'Assessoria de Dados', 'Projeto de Dados',
    'Analytics Plano Basico - Modular', 'Consulta CPF', 'IA Londrisoft', 'Waipe', 'Classificador Tributário', 'Bime', 'Bime APP', 'Usuários', 'Londrosift Camp', 'Gerenciamento'],
  I: ['Unique Ligt parceria', 'Unique Light', 'Unique Plus', 'Unique Plus parceria', 'Unique Preminum parceria', 'Unique Premium'],
  J: ['NFe Local', 'NFe Nuvem', 'Starter', 'Basico Local', 'Basico Nuvem', 'Avançado Local', 'Avançado nuvem', 'Intermediário Local', 'Intermediário Nuvem'],
  Q: ['Sim', 'Não'],
  S: ['Anual', 'Semestral', 'Trimestral', 'Unico'],
  T: ['Mensal', 'A vista', 'Parcelado 2x', 'Parcelado 3x', 'Parcelado 4x', 'Parcelado 5x', 'Parcelado 6x'],
};
const PLANO_FORMS = {
  'gestor-local-nfe': 'NFe Local', 'gestor-nuvem-nfe': 'NFe Nuvem', 'gestor-local-basico': 'Basico Local', 'gestor-nuvem-basico': 'Basico Nuvem',
  'gestor-local-avancado': 'Avançado Local', 'gestor-nuvem-avancado': 'Avançado nuvem', 'gestor-local-intermediario': 'Intermediário Local', 'gestor-nuvem-intermediario': 'Intermediário Nuvem',
  'unique-light': 'Unique Light', 'unique-plus': 'Unique Plus', 'unique-premium': 'Unique Premium',
};

const familiaDe = (l) => {
  if (l.chave) return l.chave.split('-')[0];
  const n = String(l.nome || '').toLowerCase();
  if (/\bunique\b/.test(n)) return 'unique';
  if (/simplaz/.test(n)) return 'simplaz';
  if (/waipe/.test(n)) return 'waipe';
  if (/^gerenciamento\b/.test(n)) return 'gerenciamento';
  if (/consulta cpf/.test(n)) return 'cpf';
  if (/analytics.*vendas/.test(n)) return 'analytics';
  return '';
};
const PRODUTO_FORMS = { gestor: 'Gestor', unique: 'Unique', simplaz: 'Simplaz', waipe: 'Waipe', cpf: 'Consulta CPF', gerenciamento: 'Gerenciamento', analytics: 'Analytics Inteligência de vendas' };

/** "Anual mensal", "À vista", "anual parcelado 3" -> opção do Forms (ou o texto original). */
function pagamentoForms(v) {
  const t = String(v || 'Mensal');
  const parc = t.match(/parcelado\s*(\d+)/i);
  if (parc) return `Parcelado ${parc[1]}x`;
  if (/vista/i.test(t)) return 'A vista';
  return /mensal/i.test(t) ? 'Mensal' : t;
}
const prazoForms = (v) => (/^3 meses$/i.test(String(v || '')) ? 'Trimestral' : v || 'Anual');

/**
 * Campos de escolha do Forms (H, I, J, S, T), já com as correções da gestão.
 * O Forms aceita um produto por envio: vai o sistema (Gestor ou Unique) de maior
 * valor; os demais produtos seguem na observação.
 */
function escolhasForms(p, linhas) {
  const ed = p.formsEditado || {};
  const maior = (f) => linhas.filter((l) => !l.usuario && familiaDe(l) === f).sort((a, b) => b.valor - a.valor)[0];
  const gestor = maior('gestor');
  const unique = maior('unique');
  const sistemas = [gestor, unique].filter(Boolean).sort((a, b) => b.valor - a.valor);
  const outros = linhas.filter((l) => !l.usuario && PRODUTO_FORMS[familiaDe(l)]).sort((a, b) => b.valor - a.valor);
  const principal = sistemas[0] || outros[0];
  const H = ed.H ?? (principal ? PRODUTO_FORMS[familiaDe(principal)] : '');
  return {
    H,
    I: H === 'Unique' ? ed.I ?? PLANO_FORMS[unique?.chave] ?? '' : '',
    J: H === 'Gestor' ? ed.J ?? PLANO_FORMS[gestor?.chave] ?? '' : '',
    S: prazoForms(ed.S ?? p.contrato?.vigencia),
    T: pagamentoForms(ed.T ?? p.contrato?.forma),
    doisSistemas: sistemas.length > 1 && ed.H === undefined,
  };
}

/** O que ainda não tem opção válida no Forms, em palavras. */
function formsSemOpcao(p, linhas) {
  const e = escolhasForms(p, linhas);
  const out = [];
  if (!OPCOES_FORMS.H.includes(e.H)) out.push('produto contratado');
  if (e.doisSistemas) out.push('escolher Gestor ou Unique');
  if (e.H === 'Unique' && !OPCOES_FORMS.I.includes(e.I)) out.push('plano Unique');
  if (e.H === 'Gestor' && !OPCOES_FORMS.J.includes(e.J)) out.push('plano Gestor');
  if (!OPCOES_FORMS.S.includes(e.S)) out.push('prazo');
  if (!OPCOES_FORMS.T.includes(e.T)) out.push('forma de pagamento');
  return out;
}

const FORMS_VALOR = new Set(['C', 'N', 'O', 'R']);
const FORMS_INTEIRO = new Set(['K', 'L']);
const FORMS_DATA = new Set(['M', 'P']);

/** Valida um campo editado do Forms: { valor } ou { erro }. */
export function validarCampoForms(col, bruto) {
  const nome = NOMES_FORMS[col];
  if (!nome) return { erro: 'Campo do Forms inválido.' };
  if (FORMS_VALOR.has(col) || FORMS_INTEIRO.has(col)) {
    const n = typeof bruto === 'number' ? bruto : NaN;
    const minimo = col === 'C' ? -1000000 : 0;
    if (!Number.isFinite(n) || n < minimo || n > 10000000 || (col === 'N' && n <= 0) || (FORMS_INTEIRO.has(col) && !Number.isInteger(n))) return { erro: `${nome}: número inválido.` };
    return { valor: r2(n) };
  }
  const t = String(bruto ?? '').trim().slice(0, col === 'U' || col === 'V' ? 3000 : 200);
  if (FORMS_DATA.has(col)) {
    const [, d, m, a] = t.match(/^(\d{2})\/(\d{2})\/(\d{4})$/) || [];
    const dt = new Date(Date.UTC(+a, +m - 1, +d));
    if (!a || dt.getUTCDate() !== +d || dt.getUTCMonth() !== +m - 1) return { erro: `${nome}: use o formato dd/mm/aaaa.` };
  }
  if (col === 'D') {
    const doc = t.replace(/\D/g, '');
    if (doc.length !== 11 && doc.length !== 14) return { erro: `${nome}: informe 11 ou 14 números.` };
    return { valor: doc };
  }
  if (col === 'G' && t && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return { erro: `${nome}: e-mail inválido.` };
  if (['B', 'E', 'H', 'Q', 'S', 'T'].includes(col) && !t) return { erro: `${nome}: não pode ficar vazio.` };
  if (OPCOES_FORMS[col] && t && !OPCOES_FORMS[col].includes(t)) return { erro: `${nome}: "${t}" não existe no Forms do Financeiro.` };
  return { valor: t };
}

/** Linha do Forms "Comercial - Financeiro - CS" (colunas A a W) e o que falta. */
export function colunasForms(caso, calc) {
  const p = caso.painel || {};
  const linhas = calc.linhas;
  const escolha = escolhasForms(p, linhas);
  const qtd = (filtro, unit) => linhas.filter(filtro).reduce((t, l) => t + (unit && l.tabela ? Math.max(1, Math.round(l.valor / l.tabela)) : 1), 0);
  const ct = (p.contatos || []);
  const cel = ct.find((c) => c.whats) || ct.find((c) => c.fixo) || {};
  const tel = String(cel.whats || cel.fixo || '').replace(/\D/g, '');
  const colunas = {
    A: caso.idNucleo || '',
    B: 'CS/Marketing',
    C: calc.final.reajuste,
    D: String(caso.cnpj || ''),
    E: caso.razao,
    F: [cel.nome, tel ? `55${tel}` : ''].filter(Boolean).join(' '),
    G: ct.find((c) => c.email)?.email || '',
    H: escolha.H,
    I: escolha.I,
    J: escolha.J,
    K: qtd((l) => l.chave === 'bime-usuario', true),
    L: qtd((l) => l.usuario && l.chave !== 'bime-usuario', true),
    M: dataBr(p.primeiroVencimento),
    N: calc.final.nova,
    O: r2(calc.final.nova * 12),
    P: dataBr(caso.assinatura),
    Q: 'Sim',
    R: 0,
    S: escolha.S,
    T: escolha.T,
    U: [calc.observacao, p.observacao].filter(Boolean).join(' | '),
    V: '-',
    W: 0,
  };
  // Correções da gestão na aba Financeiro. A mensalidade (N) não fica aqui: ela
  // vira o valor negociado do card, para a conferência do boleto bater.
  const editados = [];
  for (const [col, valor] of Object.entries(p.formsEditado || {})) {
    if (!(col in colunas) || col === 'N') continue;
    if (!['H', 'I', 'J', 'S', 'T'].includes(col)) colunas[col] = valor;
    editados.push(col);
  }
  if (p.negociado?.origem === 'forms') editados.push('N');
  const falta = formsSemOpcao(p, linhas);
  if (String(colunas.F).replace(/\D/g, '').length < 10) falta.push('telefone');
  if (!colunas.P) falta.push('data de assinatura');
  if (!colunas.M) falta.push('1º vencimento');
  return { colunas, falta, editados };
}

export { rotuloMes, brl, r2 };
