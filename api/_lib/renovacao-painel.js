// Painel de Renovações (renovacoes.html) — ações chamadas por api/clickup.js
// (mesma sessão do CS Hub, sem função nova na Vercel). Só a gestão acessa.
//
//   GET  ?action=renovacoes[&mes=AAAA-MM]          -> { mes, porMes: { [mes]: { casos, grupos, config } }, meses, meta, atualizadoEm }
//        sem mes: todos os meses recentes de uma vez (a tela troca de mês sem chamar de novo)
//   POST ?action=iniciar-validacao-renovacao       { mes }            -> cria até 12 cards por chamada
//   POST ?action=config-renovacao                  { mes, parametros?, minimos?, grupos?, iniciarFluxo?, lote? }
//   POST ?action=incluir-suspeito-renovacao        { mes, clienteId } -> cria o card de um contrato para conferir
//   GET  ?action=obter-renovacao&id=               -> { caso, descricao, comentarios, modelos, link }
//   POST ?action=salvar-renovacao                  { id, status?, registro?, painel?: { escolha, contatos }, negociado?, forms?: { [coluna]: valor | null } }
//   POST ?action=atualizar-itens-renovacao         { id }             -> relê os produtos no LondriConnect
//   POST ?action=link-renovacao                    { id }             -> link da página do cliente
//   POST ?action=whatsapp-renovacao                { id, telefone, mensagem, tipo }
//   POST ?action=disparar-lote-renovacao           { mes, quantidade }
//   POST ?action=responder-proposta-renovacao      { id, acao: aceitar|contra|gerente, valor?, mensagem, telefone? }
//   POST ?action=contatos-os-renovacao             { id }             -> telefones das conversas que o Londrisoft OS ligou ao cliente
//   POST ?action=atualizar-boletos-renovacao       { mes }
//   GET  ?action=email-renovacao&mes=              -> lista para o e-mail (quem não respondeu)
//   POST ?action=enviar-email-renovacao            { id, para?, assunto?, mensagem?, reenviar? }
//   GET  ?action=notificacoes-renovacao            -> sino

import { erro, lerCorpo, texto, ErroCorpo } from './http.js';
import {
  atribuirSePossivel,
  carteiraPorIdOuDocumento,
  criarComentario,
  cotaClickUp,
  criarTaskNaLista,
  gravarCampo,
  listarComentarios,
} from './clickup.js';
import { formatarDoc, registrarMencaoCancelamento, usuarioGerente } from './cancelamento.js';
import { eventosDosCasos, JANELA_DIAS } from './notificacoes.js';
import { celularDoChatHuggy } from './huggy.js';
import { PARAMETROS_PADRAO, parametros, formatar } from './renovacao-calculo.js';
import { catalogoDeItens, linhasDaTabela } from './renovacao-precos.js';
import {
  boletosDaRenovacao,
  boletosDeOutrosCadastros,
  docsCancelados,
  boletosDoCliente,
  contagemProximos,
  formaPagamento,
  parcelasEfetivas,
  primeiroVencimento,
  itensDoCliente,
  lerBaseDoMes,
  mesValido,
  rotuloMes,
  somarMeses,
  vigenciaDe,
} from './renovacao-base.js';
import {
  ETAPA,
  ETAPAS_ACEITE,
  ETAPAS_SEM_RESPOSTA,
  LISTA_RENOVACOES,
  MOTIVOS,
  NOMES_CAMPOS,
  PREFIXO_CONFIG,
  TITULO_GRUPO,
  calculoDoCaso,
  carregarCaso,
  colunasForms,
  OPCOES_FORMS,
  NOMES_FORMS,
  validarCampoForms,
  carregarLista,
  comComunicacao,
  configDoMes,
  contatosComWhats,
  gravarCaso,
  mandarWhats,
  marcarCompartilhados,
  meta,
  modelosMensagem,
  opcaoPorNome,
  urlDoLink,
} from './renovacao-nucleo.js';
import { ErroLote, FORM, camposDoForms, colunasDoLote, divergencia, enviarLote, faltaParaEnviar, lerForms, lerLancamentos, loteDisponivel } from './renovacao-forms.js';
import { cruzarLancamentos, desdeQuando, lancamentoValido } from './renovacao-lancamentos.js';
import { celularDoChatUtalk, telefoneParaE164 } from './umbler.js';
import {
  ErroEmailRenovacao,
  NOME_REMETENTE_PADRAO,
  contaDeEnvio,
  emailValido,
  emailsDoCaso,
  enviarPeloGmail,
  linkDoEmail,
  modeloEmail,
  montarEmail,
  urlDaAbertura,
} from './renovacao-email.js';

export const ACOES_PAINEL_RENOVACAO = new Set([
  'renovacoes', 'iniciar-validacao-renovacao', 'config-renovacao', 'incluir-suspeito-renovacao',
  'obter-renovacao', 'salvar-renovacao', 'atualizar-itens-renovacao', 'link-renovacao', 'whatsapp-renovacao',
  'disparar-lote-renovacao', 'responder-proposta-renovacao', 'contatos-os-renovacao', 'atualizar-boletos-renovacao',
  'email-renovacao', 'enviar-email-renovacao', 'notificacoes-renovacao', 'previa-renovacao',
  'enviar-forms-renovacao', 'lote-forms-renovacao', 'cancelados-renovacao', 'recusa-renovacao', 'lancamentos-renovacao',
]);

const { brl, r2 } = formatar;
const CRIAR_POR_CHAMADA = 12;
const LOTE_MAX = 5;

const hojeIso = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const mesAtual = () => hojeIso().slice(0, 7);
function assinatura(sessao) {
  return texto(sessao.nome, 60) || 'Gestão';
}
async function corpoOuErro(req, res) {
  try {
    return await lerCorpo(req);
  } catch (e) {
    if (e instanceof ErroCorpo) {
      erro(res, 400, 'corpo_invalido', e.message);
      return null;
    }
    throw e;
  }
}
function exigirLista(res, m) {
  if (m.faltando.length) {
    erro(res, 409, 'lista_incompleta', `Falta criar na lista Renovações do ClickUp: ${m.faltando.join(', ')}.`);
    return false;
  }
  return true;
}

/** Card com o cálculo e os grupos de exceção, pronto para a tela. */
/**
 * Situação do card que está em validação (null nas outras etapas):
 *   ok       = sem exceção, ou com todos os grupos dele resolvidos
 *   validado = a gestão validou este cliente
 *   depois   = a gestão deixou para conferir depois (não segura os outros)
 *   pendente = ainda tem exceção para olhar
 * Só "ok" e "validado" entram no fluxo automático.
 */
function situacaoValidacao(caso, excecoes, calc, config) {
  if (caso.status !== ETAPA.validacao) return null;
  const v = caso.painel?.validacao;
  const pendentes = excecoes.filter((cod) => !config?.grupos?.[cod]?.ok);
  const semValor = !(calc.final.nova > 0);
  const situacao = v?.tipo === 'depois' ? 'depois' : semValor ? 'pendente' : v?.tipo === 'validado' ? 'validado' : pendentes.length ? 'pendente' : 'ok';
  return { situacao, pendentes: pendentes.map((cod) => TITULO_GRUPO[cod] || (cod.startsWith('teto:') ? 'Teto do reajuste' : cod)) };
}
const liberado = (proj) => ['ok', 'validado'].includes(proj.validacao?.situacao);

/** O que a lista de envio ao Forms precisa mostrar de cada Apto. */
function dadosDoEnvio(caso, calc) {
  const f = colunasForms(caso, calc);
  return { formsFalta: faltaParaEnviar(f), formsVencimento: String(f.colunas.M || '').split('/').reverse().join('-') };
}

function projetar(caso, config, compartilhado) {
  const calc = calculoDoCaso(caso, config);
  const excecoes = [...calc.excecoes];
  if (compartilhado && compartilhado(caso)) excecoes.push('contato_compartilhado');
  return {
    ...caso,
    excecoes,
    ...(caso.status === ETAPA.apto ? dadosDoEnvio(caso, calc) : {}),
    validacao: situacaoValidacao(caso, excecoes, calc, config),
    boletoCerto: r2(calc.final.nova * mensalidadesPorBoleto(caso.painel?.contrato)),
    calc: {
      atual: calc.atual, reajuste: calc.reajuste, nova: calc.nova, minimo: calc.minimo, noTeto: calc.noTeto, teto: calc.teto, acimaTetoTotal: calc.acimaTetoTotal,
      regra: calc.regra, regraCampo: calc.importado ? 'Planilha' : calc.regraCampo, negociado: calc.negociado, final: calc.final, observacao: calc.observacao, importado: !!calc.importado,
      linhas: calc.linhas.map((l) => ({
        nome: l.nome, produto: l.produto, chave: l.chave, valor: l.valor, valorBoleto: l.valorBoleto, tabela: l.tabela, minimo: l.minimo,
        usuario: l.usuario, retencao: l.retencao, marcado: l.marcado, novo: l.novo, pct: l.pct, rotulo: l.rotulo, aviso: l.aviso || null,
      })),
    },
  };
}

function gruposDoMes(casos, config) {
  const grupos = new Map();
  for (const c of casos) {
    if (c.status === ETAPA.naoAceitou) continue;
    for (const cod of c.excecoes) {
      if (!grupos.has(cod)) {
        const prod = cod.startsWith('teto:') ? c.calc.linhas.find((l) => l.chave === cod.slice(5))?.produto || cod.slice(5) : null;
        grupos.set(cod, { codigo: cod, titulo: prod ? TITULO_GRUPO.teto(prod) : TITULO_GRUPO[cod] || cod, casos: [], ok: !!config.grupos?.[cod]?.ok, minimo: config.grupos?.[cod]?.minimo ?? null, valor: config.grupos?.[cod]?.valor ?? null });
      }
      grupos.get(cod).casos.push({ id: c.id, razao: c.razao, atual: c.calc.atual, nova: c.calc.final.nova, reajuste: c.calc.final.reajuste, situacao: c.validacao?.situacao || null });
    }
  }
  // Grupo resolvido: marcado por inteiro, ou sem nenhum cliente a conferir.
  return [...grupos.values()].map((g) => {
    const pend = g.casos.filter((c) => c.situacao === 'pendente').length;
    return { ...g, marcado: g.ok, ok: g.ok || !pend, pend, qtd: g.casos.length };
  });
}

/**
 * Incremento do mês (o número verde do cartão). Em fechamento ou fechado, conta só os
 * boletos com reajuste pagos, como na aba de fechamento da planilha; antes
 * disso, conta os aceites (Apto e Enviado ao Financeiro) e os já efetivados.
 */
export function incrementoDoMes(casos, config, recebidos = []) {
  const fim = congelado(config);
  if (fim) return fim.incremento;
  const etapas = /fecha/.test(estadoDoMes(casos, config)) ? new Set([ETAPA.efetivado]) : ETAPAS_ACEITE;
  return somaIncremento([...casos.filter((c) => etapas.has(c.status) && !c.painel?.recebidoNo), ...recebidos]);
}
const valorNoIncremento = (c) => (Number.isFinite(c.painel?.boleto?.reajustePago) ? c.painel.boleto.reajustePago : c.reajuste || 0);
const somaIncremento = (casos) => r2(casos.reduce((t, c) => t + valorNoIncremento(c), 0));

// ── Mês fechado com clientes que ainda não pagaram ───────────────────────
//
// Fechar o mês congela o incremento (config.fechamento). Quem não pagou segue
// em acompanhamento; quando pagar, conta no primeiro mês ainda aberto
// (painel.recebidoNo), separado, e não muda o mês fechado. OUT/26 e NOV/26
// fecharam antes disso e não têm config.fechamento: ficam como estão.

const congelado = (config) => (config?.fechado && config.fechamento) || null;

/** Mês que recebe os pagamentos atrasados de `mes`: o primeiro seguinte ainda aberto. */
export function mesQueRecebe(mes, configs) {
  let x = somarMeses(mes, 1);
  while (mesFechado(x, configs[x] || {})) x = somarMeses(x, 1);
  return x;
}
const recebidosNoMes = (todos, mes) => todos.filter((c) => c.mes !== mes && c.status === ETAPA.efetivado && c.painel?.recebidoNo === mes);
/** Clientes de um mês fechado que ainda podem pagar. */
const pendentesDoFechado = (casos) => casos.filter((c) => c.status !== ETAPA.efetivado && c.status !== ETAPA.naoAceitou && c.painel?.clienteId);
/** Os que contam como pendentes: cancelado no Portal continua sendo conferido, mas não entra na conta. */
const aindaPodemPagar = (casos) => pendentesDoFechado(casos).filter((c) => !c.painel.cancelado);

/** O que fica gravado ao fechar o mês. */
export function resumoDoFechamento(casos, config, recebidos, por, agora = Date.now()) {
  const aberto = { ...config, fechado: false };
  const incremento = incrementoDoMes(casos, aberto, recebidos);
  const anteriores = somaIncremento(recebidos);
  const pend = aindaPodemPagar(casos);
  return { em: agora, por, incremento, proprio: r2(incremento - anteriores), anteriores, pendentes: pend.length, aReceber: r2(pend.filter((c) => foiAoFinanceiro(c)).reduce((t, c) => t + (c.reajuste || 0), 0)) };
}

/** Meses fechados que aparecem no fechamento de `mes`: o que já pagou nele e o que falta pagar. */
export function anterioresDoMes(todos, configs, mes) {
  const linha = (c) => ({
    id: c.id, mes: c.mes, razao: c.razao, cnpj: c.cnpj, gerente: c.gerente, status: c.status, reajuste: c.reajuste || 0, valor: valorNoIncremento(c), certo: r2(calculoDoCaso(c, configs[c.mes] || {}).final.nova * mensalidadesPorBoleto(c.painel?.contrato)),
    boleto: c.painel?.boleto || null, primeiroVencimento: c.painel?.primeiroVencimento || null, financeiro: foiAoFinanceiro(c), cancelado: !!c.painel?.cancelado, renegociado: c.painel?.boletoOk?.tipo === 'renegociado', recebidoEm: c.painel?.recebidoEm || null,
  });
  const out = [];
  for (const x of [...new Set(todos.map((c) => c.mes))].filter((k) => k && k < mes).sort()) {
    const recebidos = todos.filter((c) => c.mes === x && c.status === ETAPA.efetivado && c.painel?.recebidoNo === mes);
    const acompanha = !!congelado(configs[x]) && mesQueRecebe(x, configs) === mes;
    const pendentes = acompanha ? aindaPodemPagar(todos.filter((c) => c.mes === x)) : [];
    if (recebidos.length || pendentes.length) out.push({ mes: x, rotulo: rotuloMes(x), recebidos: recebidos.map(linha), pendentes: pendentes.map(linha), conferidoEm: configs[x]?.reconferencia?.em || null });
  }
  return out;
}

/** Casos que entram na conferência de boletos do mês. */
const conferiveis = (casos) => casos.filter((c) => c.status !== ETAPA.naoAceitou && c.painel?.clienteId);

/**
 * Conferência começada e não terminada: { feitos, total }. Enquanto existir,
 * o incremento do mês é parcial e a tela precisa dizer isso.
 */
export function conferenciaParcial(casos, config) {
  if (config.conferencia?.total) return { feitos: config.conferencia.feitos || 0, total: config.conferencia.total };
  if (config.ultimaConferencia) return null;
  const alvo = conferiveis(casos);
  const feitos = alvo.filter((c) => c.painel.boleto && c.painel.boleto.origem !== 'planilha').length;
  return feitos && feitos < alvo.length ? { feitos, total: alvo.length } : null;
}

/** Etapas com comunicação, resposta ou envio do Forms ainda por fazer. */
const ETAPAS_EM_ABERTO = new Set([...ETAPAS_SEM_RESPOSTA, ETAPA.proposta, ETAPA.apto]);
/** Meses finalizados antes de existir o botão "Marcar como fechado". */
const FECHADOS_ATE = '2026-11';
const mesFechado = (mes, config) => config.fechado ?? mes <= FECHADOS_ATE;

/**
 * Situação do mês no cartão: a iniciar → fluxo rodando → em fechamento → fechado.
 * Conferir boletos não muda a situação: o mês só entra em fechamento quando ele
 * chega e não resta ninguém para comunicar ou enviar ao Financeiro. Fechado é
 * decisão da gestão (config.fechado).
 */
function estadoDoMes(casos, config, hoje = mesAtual()) {
  if (!casos.length) return 'a iniciar';
  const { mes } = casos[0];
  if (mesFechado(mes, config)) return 'fechado';
  if (!config.fluxoIniciado && !casos.some((c) => c.status === ETAPA.efetivado)) return 'a iniciar';
  return mes <= hoje && !casos.some((c) => ETAPAS_EM_ABERTO.has(c.status)) ? 'em fechamento' : 'fluxo rodando';
}

// ── Listagem ─────────────────────────────────────────────────────────────

/** Na lista, os dados do Londrisoft OS vão resumidos (nomes de usuários e conversas só no card). */
function paraLista(caso) {
  if (caso.painel?.regras) {
    const { regras, ...painel } = caso.painel;
    return paraLista({ ...caso, painel });
  }
  const os = caso.painel?.os;
  if (!os) return caso;
  const { pessoas, ...usuarios } = os.usuarios || {};
  return { ...caso, painel: { ...caso.painel, os: { em: os.em, situacao: os.situacao || null, usuarios, grupo: os.grupo || null, conversas: (os.conversas || []).length } } };
}

async function listar(req, res) {
  const pedido = String(req.query?.mes || '');
  const { casos: todos, configs, m } = await carregarLista();
  const atual = mesAtual();
  const proximos = [somarMeses(atual, 1), somarMeses(atual, 2), somarMeses(atual, 3)];
  const comCards = [...new Set(todos.map((c) => c.mes).filter(mesValido))];
  const lista = [...new Set([...comCards, ...proximos])].sort();
  // O card de teste não é cliente: mês só com ele mostra a contagem do LondriConnect.
  const reais = (x) => todos.filter((c) => c.mes === x && !c.painel?.teste).length;
  const mes = mesValido(pedido) ? pedido : lista.find((x) => (configs[x] && !configs[x].fluxoIniciado) || false) || proximos[0];
  const contagem = await contagemProximos(lista.filter((x) => !reais(x)), docsRenovados(todos)).catch(() => ({}));
  const meses = lista.map((x) => {
    const doMes = todos.filter((c) => c.mes === x);
    const recebidos = recebidosNoMes(todos, x);
    const incremento = incrementoDoMes(doMes, configs[x] || {}, recebidos);
    const fim = congelado(configs[x]);
    return { deAnteriores: fim ? fim.anteriores || 0 : somaIncremento(recebidos), ...(fim ? { recebeEm: rotuloMes(mesQueRecebe(x, configs)) } : {}), mes: x, rotulo: rotuloMes(x), base: reais(x) || contagem[x] || 0, cards: reais(x), incremento, estado: estadoDoMes(doMes, configs[x] || {}), conferencia: conferenciaParcial(doMes, configs[x] || {}) };
  });

  // Meses antigos só vão quando pedidos: a resposta tem limite de tamanho.
  const corte = somarMeses(atual, -3);
  const enviar = mesValido(pedido) ? [pedido] : lista.filter((x) => x >= corte || x === mes);
  const porMes = {};
  // Quem já está cancelado no cadastro não precisa ir para os gerentes.
  const paraGerente = (c) => c.status === ETAPA.naoAceitou || c.status === ETAPA.negociacao;
  const recusas = todos.filter((c) => paraGerente(c) && enviar.includes(c.mes) && c.cnpj && !c.cancelamentoUrl);
  const jaCancelados = recusas.length ? await docsCancelados(recusas.map((c) => c.cnpj)).catch(() => new Set()) : new Set();
  for (const x of enviar) {
    const config = configs[x] || {};
    const doMes = todos.filter((c) => c.mes === x);
    const compartilhado = marcarCompartilhados(doMes);
    const casos = doMes.map((c) => ({ ...projetar(c, config, compartilhado), ...(paraGerente(c) && jaCancelados.has(c.cnpj) ? { jaCancelado: true } : {}) }));
    porMes[x] = {
      rotulo: rotuloMes(x),
      grupos: gruposDoMes(casos, config),
      casos: casos.map(paraLista),
      anteriores: anterioresDoMes(todos, configs, x),
      config: { ...config, parametros: parametros(config.parametros), padrao: PARAMETROS_PADRAO },
    };
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ mes, porMes, tabela: linhasDaTabela(), catalogo: catalogoDeItens(), meses, meta: m, formsLote: loteDisponivel(), atualizadoEm: Date.now() });
}

// ── Iniciar validação: cria os cards a partir do LondriConnect ───────────

/**
 * CNPJs que já têm renovação registrada (de qualquer mês, menos quem não
 * aceitou). A base de DEZ/26 trouxe contratos que terminavam em 12/2026 e
 * 01/2027: eles não podem entrar de novo em JAN e FEV.
 */
function docsRenovados(casos, antesDe = null) {
  const s = new Set();
  for (const c of casos) {
    if (!c.cnpj || c.status === ETAPA.naoAceitou) continue;
    if (antesDe && !(c.mes < antesDe && c.mes >= somarMeses(antesDe, -11))) continue;
    s.add(String(c.cnpj).replace(/\D/g, ''));
  }
  return s;
}

/** Diz se o cliente da base já tem card no mês ou já renovou em outro mês. */
function jaTemRenovacao(casos, mes) {
  const doMes = casos.filter((c) => c.mes === mes);
  const ids = new Set(doMes.map((c) => c.painel?.clienteId).filter(Boolean));
  const docs = new Set(doMes.map((c) => c.cnpj).filter(Boolean));
  const renovados = docsRenovados(casos, mes);
  return {
    noMes: (b) => ids.has(b.clienteId) || !!(b.doc && docs.has(b.doc)),
    emOutroMes: (b) => !!(b.doc && renovados.has(b.doc)),
  };
}

async function garantirConfig(mes, m, config) {
  if (config.id) return config;
  const painel = { tipo: 'config', validacaoIniciada: Date.now() };
  const campos = [{ id: m.ids.mes, value: mes }, { id: m.ids.painel, value: JSON.stringify(painel) }];
  const t = await criarTaskNaLista(LISTA_RENOVACOES, {
    name: `${PREFIXO_CONFIG} ${mes}`,
    markdown_description: `Configuração do mês de renovação ${rotuloMes(mes)} (parâmetros, mínimos e grupos de exceção). Usada pelo Painel de Renovações do CS Hub: não apague.`,
    status: ETAPA.validacao,
    custom_fields: campos,
  });
  return { id: t.id, ...painel };
}

function painelInicial(mes, b) {
  return {
    mes,
    clienteId: b.clienteId,
    contratoId: b.contratoId,
    contrato: b.contrato,
    itens: b.itens,
    itensFonte: b.itensFonte,
    itensVencimento: b.itensVencimento,
    escolha: { regra: 'auto' },
    contatos: b.contatos,
    inadimplencia: b.inadimplencia,
    primeiroVencimento: b.primeiroVencimento,
    aplicativos: b.aplicativos,
    statusCliente: b.statusCliente,
  };
}

async function criarCard(mes, b, m, config, gerentes) {
  const painel = painelInicial(mes, b);
  const calc = calculoDoCaso({ painel, cnpj: b.doc }, config);
  const param = calc.param;
  const inad = b.inadimplencia.parcelas > param.corteParcelas;
  const campos = [
    { id: m.ids.mes, value: mes },
    { id: m.ids.cnpj, value: b.doc },
    { id: m.ids.painel, value: JSON.stringify(painel) },
    { id: m.ids.mensalidade, value: calc.atual },
    { id: m.ids.reajuste, value: calc.final.reajuste },
    { id: m.ids.nova, value: calc.final.nova },
  ];
  if (m.ids.idNucleo && b.idNucleo) campos.push({ id: m.ids.idNucleo, value: b.idNucleo });
  if (m.ids.atraso && b.inadimplencia.valor) campos.push({ id: m.ids.atraso, value: b.inadimplencia.valor });
  if (m.ids.parcelasAtraso && b.inadimplencia.parcelas) campos.push({ id: m.ids.parcelasAtraso, value: b.inadimplencia.parcelas });
  const regraOp = opcaoPorNome(m.opcoes.regra, calc.regraCampo);
  if (regraOp) campos.push({ id: m.ids.regra, value: regraOp.id });
  if (m.ids.etapaDesde) campos.push({ id: m.ids.etapaDesde, value: Date.now(), value_options: { time: true } });
  let gerente = null;
  const cart = await carteiraPorIdOuDocumento({ idNucleo: b.idNucleo, documento: b.doc }).catch(() => null);
  if (cart?.gerente) {
    gerente = cart.gerente;
    const op = opcaoPorNome(m.opcoes.gerente, gerente);
    if (op) campos.push({ id: m.ids.gerente, value: op.id });
    else gerentes.add(gerente);
  }
  const descricao = [
    `**Renovação ${rotuloMes(mes)}** — base montada pelo CS Hub a partir do LondriConnect.`,
    '',
    `- **Contrato:** ${b.contrato.inicio?.split('-').reverse().join('/') || '?'} a ${b.contrato.fim?.split('-').reverse().join('/') || '?'} · ${b.contrato.forma} · ${b.contrato.vigencia}`,
    `- **Mensalidade atual:** ${brl(calc.atual)} → **nova:** ${brl(calc.final.nova)} (+${brl(calc.final.reajuste)})`,
    `- **1º vencimento previsto:** ${b.primeiroVencimento.split('-').reverse().join('/')}`,
    b.inadimplencia.parcelas ? `- **Em aberto:** ${b.inadimplencia.parcelas} parcela(s), ${brl(b.inadimplencia.valor)}` : '',
    cart?.url ? `- **Carteira CSM:** ${cart.url}` : '',
  ].filter(Boolean).join('\n');
  const t = await criarTaskNaLista(LISTA_RENOVACOES, {
    name: `${b.razao || 'Empresa sem razão social'} — ${b.doc ? formatarDoc(b.doc) : b.clienteId}`,
    markdown_description: descricao,
    status: inad ? ETAPA.inadimplente : ETAPA.validacao,
    custom_fields: campos,
  });
  const user = gerente ? usuarioGerente(gerente) : null;
  if (user) await atribuirSePossivel(t.id, [user]).catch(() => false);
  return t.id;
}

async function iniciarValidacao(req, res) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const mes = String(corpo.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  const m = await meta();
  if (!exigirLista(res, m)) return undefined;
  let config = await configDoMes(mes, m);
  if (config.fluxoIniciado) return erro(res, 409, 'fluxo_iniciado', 'O fluxo automático deste mês já foi iniciado.');
  const [{ base, suspeitos, cancelados }, { casos }] = await Promise.all([lerBaseDoMes(mes), carregarLista()]);
  config = await garantirConfig(mes, m, config);
  const ja = jaTemRenovacao(casos, mes);
  const jaRenovados = base.filter((b) => ja.emOutroMes(b)).length;
  const faltam = base.filter((b) => !ja.noMes(b) && !ja.emOutroMes(b));
  const gerentes = new Set();
  let criados = 0;
  for (const b of faltam.slice(0, CRIAR_POR_CHAMADA)) {
    await criarCard(mes, b, m, config, gerentes);
    criados++;
  }
  // Contratos para conferir ficam guardados na configuração (não viram card sozinhos).
  const lista = suspeitos.filter((s) => !ja.noMes(s) && !ja.emOutroMes(s)).map((s) => ({
    clienteId: s.clienteId, razao: s.razao, doc: s.doc, inicio: s.contrato.inicio, fim: s.contrato.fim, forma: s.contrato.forma, meses: s.contrato.meses,
    mensalidade: r2(s.itens.reduce((t, i) => t + i.valor, 0)),
  }));
  if (JSON.stringify(lista) !== JSON.stringify(config.suspeitos || [])) {
    const { id, ...resto } = config;
    await gravarCampo(id, m.ids.painel, JSON.stringify({ ...resto, suspeitos: lista }));
  }
  return res.status(200).json({ ok: true, total: base.length - jaRenovados, jaRenovados, cancelados, criados, restantes: Math.max(0, faltam.length - criados), suspeitos: lista.length, gerentesSemOpcao: [...gerentes] });
}

async function incluirSuspeito(req, res) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const mes = String(corpo.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  const m = await meta();
  const config = await configDoMes(mes, m);
  const [{ suspeitos }, { casos }] = await Promise.all([lerBaseDoMes(mes), carregarLista()]);
  const b = suspeitos.find((s) => s.clienteId === String(corpo.clienteId || ''));
  if (!b) return erro(res, 404, 'nao_encontrado', 'Contrato não encontrado na lista para conferir.');
  const ja = jaTemRenovacao(casos, mes);
  if (ja.noMes(b)) return erro(res, 409, 'ja_no_mes', 'Este cliente já tem card neste mês.');
  if (ja.emOutroMes(b)) return erro(res, 409, 'ja_renovado', 'Este cliente já tem renovação registrada em outro mês.');
  const id = await criarCard(mes, b, m, config, new Set());
  if (config.id) {
    const { id: cid, ...resto } = config;
    await gravarCampo(cid, m.ids.painel, JSON.stringify({ ...resto, suspeitos: (resto.suspeitos || []).filter((s) => s.clienteId !== b.clienteId) }));
  }
  return res.status(200).json({ ok: true, id });
}

// ── Configuração do mês ──────────────────────────────────────────────────

async function salvarConfig(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const mes = String(corpo.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  const m = await meta();
  if (!exigirLista(res, m)) return undefined;
  const config = await garantirConfig(mes, m, await configDoMes(mes, m));
  const { id, ...atual } = config;
  const novo = { ...atual };
  if (corpo.parametros && typeof corpo.parametros === 'object') novo.parametros = parametros(corpo.parametros);
  if (corpo.minimos && typeof corpo.minimos === 'object') {
    const mins = {};
    for (const [k, v] of Object.entries(corpo.minimos)) {
      if (/^[a-z-]{3,40}$/.test(k) && Number(v) > 0 && Number(v) < 100000) mins[k] = r2(v);
    }
    novo.minimos = mins;
  }
  if (corpo.grupos && typeof corpo.grupos === 'object') {
    const grupos = { ...(atual.grupos || {}) };
    for (const [k, v] of Object.entries(corpo.grupos)) {
      if (!/^[a-z_:-]{3,60}$/.test(k) || !v || typeof v !== 'object') continue;
      grupos[k] = { ok: v.ok === true, ...(Number(v.minimo) > 0 ? { minimo: r2(v.minimo) } : {}), ...(Number(v.valor) > 0 ? { valor: r2(v.valor) } : {}) };
    }
    novo.grupos = grupos;
  }
  if (corpo.lote && typeof corpo.lote === 'object') {
    const q = Math.min(50, Math.max(1, Number(corpo.lote.quantidade) || 10));
    novo.lote = { quantidade: q, dias: texto(corpo.lote.dias, 60), horarios: texto(corpo.lote.horarios, 60), diasEmail: Math.min(30, Math.max(1, Number(corpo.lote.diasEmail) || 5)), emailNome: texto(corpo.lote.emailNome, 80), emailDe: emailValido(corpo.lote.emailDe) || '' };
  }
  if (typeof corpo.fechado === 'boolean') {
    if (corpo.fechado) {
      const { casos } = await carregarLista();
      const doMes = casos.filter((c) => c.mes === mes);
      if (estadoDoMes(doMes, { ...atual, fechado: false }) !== 'em fechamento') return erro(res, 409, 'mes_aberto', 'Este mês ainda tem comunicação ou envio ao Financeiro por fazer.');
      if (conferenciaParcial(doMes, atual)) return erro(res, 409, 'conferencia_parcial', 'A conferência dos boletos deste mês não terminou. Clique em "Continuar conferência" antes de fechar.');
      if (!congelado(atual)) novo.fechamento = resumoDoFechamento(doMes, atual, recebidosNoMes(casos, mes), assinatura(sessao));
    } else delete novo.fechamento;
    novo.fechado = corpo.fechado;
    novo.fechadoPor = assinatura(sessao);
    novo.fechadoEm = Date.now();
  }
  // Inicia o fluxo com quem já está validado, ou libera os que foram validados
  // depois. Quem está pendente ou "para depois" continua em validação.
  let fila = null;
  if (corpo.iniciarFluxo === true) {
    const { casos } = await carregarLista();
    const doMes = casos.filter((c) => c.mes === mes);
    const compartilhado = marcarCompartilhados(doMes);
    const proj = doMes.map((c) => projetar(c, novo, compartilhado));
    const liberados = new Set(proj.filter(liberado).map((c) => c.id));
    const prontos = doMes.some((c) => c.status === ETAPA.pronto);
    if (!liberados.size && !prontos && !atual.fluxoIniciado) return erro(res, 409, 'sem_validados', 'Nenhum cliente validado para iniciar o fluxo.');
    if (!atual.fluxoIniciado) {
      novo.fluxoIniciado = Date.now();
      novo.fluxoIniciadoPor = assinatura(sessao);
    }
    fila = doMes.filter((c) => liberados.has(c.id)).map((caso) => ({ caso, custo: 5 }));
  }
  if (JSON.stringify(novo) !== JSON.stringify(atual)) await gravarCampo(id, m.ids.painel, JSON.stringify(novo));
  if (!fila) return res.status(200).json({ ok: true, config: { id, ...novo }, movidos: 0, restantes: 0 });
  // Em lotes, por causa do limite de gravações por minuto do ClickUp.
  const lote = await gravarLoteBoletos(fila, (x) => gravarCaso(x.caso, m, { status: ETAPA.pronto, config: novo, autor: `${assinatura(sessao)} (${atual.fluxoIniciado ? 'validado, liberado para o fluxo' : 'início do fluxo'})` }));
  const restantes = fila.length - lote.gravados - lote.falhas;
  return res.status(200).json({ ok: true, config: { id, ...novo }, movidos: lote.gravados, falhas: lote.falhas, restantes, esperarSegundos: restantes ? lote.esperar : 0 });
}

// ── Um card ──────────────────────────────────────────────────────────────

async function carregarOuErro(res, id) {
  const r = await carregarCaso(String(id || ''));
  if (!r) {
    erro(res, 404, 'nao_encontrado', 'Card de renovação não encontrado.');
    return null;
  }
  return r;
}

async function obter(req, res) {
  const r = await carregarOuErro(res, req.query?.id);
  if (!r) return undefined;
  const config = await configDoMes(r.caso.mes, r.m);
  const caso = projetar(r.caso, config);
  const comentarios = (await listarComentarios(r.task.id).catch(() => []))
    .map((c) => ({ id: c.id, texto: String(c.comment_text || ''), autor: c.user?.username || '', data: Number(c.date) || null }))
    .sort((a, b) => (b.data || 0) - (a.data || 0));
  const contatos = contatosComWhats(r.caso);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    caso,
    descricao: String(r.task.markdown_description || r.task.description || ''),
    comentarios,
    modelos: modelosMensagem(r.caso, caso.calc, contatos[0]?.nome),
    contatosWhats: contatos,
    emails: emailsDoCaso(r.caso),
    modeloEmail: modeloEmail(r.caso, emailsDoCaso(r.caso)[0]?.nome),
    link: r.caso.painel?.linkEmitidoEm ? urlDoLink(r.caso.id, r.caso.painel.linkEmitidoEm) : null,
    forms: { ...colunasForms(r.caso, calculoDoCaso(r.caso, config)), nomes: NOMES_FORMS, opcoes: OPCOES_FORMS },
  });
}

function limparContatos(lista) {
  if (!Array.isArray(lista) || lista.length > 10) return undefined;
  const t = (v, n) => texto(typeof v === 'string' ? v : '', n);
  return lista.map((c) => ({
    nome: t(c?.nome, 80), cargo: t(c?.cargo, 60), responsavel: c?.responsavel === true, whats: t(c?.whats, 30),
    fixo: t(c?.fixo, 30), email: t(c?.email, 120), horario: t(c?.horario, 120), confirmar: c?.confirmar === true, origem: t(c?.origem, 30),
  })).filter((c) => c.nome || c.whats || c.email || c.fixo);
}
function limparEscolha(e) {
  if (!e || typeof e !== 'object') return undefined;
  const regra = ['auto', 'tabela', '15', '10', '5', 'pers'].includes(String(e.regra)) ? String(e.regra) : 'auto';
  const marcados = {};
  const manual = {};
  for (const [k, v] of Object.entries(e.marcados || {}).slice(0, 30)) marcados[String(k).slice(0, 120)] = v === true;
  for (const [k, v] of Object.entries(e.manual || {}).slice(0, 30)) if (Number(v) > 0 && Number(v) < 100000) manual[String(k).slice(0, 120)] = r2(v);
  const out = { regra, marcados, manual };
  if (Number(e.minimoManual) > 0) out.minimoManual = r2(e.minimoManual);
  return out;
}

// "Está certo" do fechamento: a gestão confere um boleto menor ou não gerado e
// diz por quê. O registro guarda o boleto que foi conferido: se o valor mudar, o
// ok deixa de valer e o cliente volta para a lista (a tela compara os dois).
const MOTIVOS_OK = {
  menor: ['Renegociação com o gerente de contas', 'Retenção de imposto', 'Outro motivo'],
  nao_gerado: ['Vencimento combinado para outra data', 'Outro motivo'],
  renegociado: ['Renegociação com o gerente de contas', 'Upsell ou migração, já conta no resultado do CS', 'Outro motivo'],
};
const MOTIVO_UPSELL = MOTIVOS_OK.renegociado[1];

export function okDoBoleto(boleto, pedido, por, agora = Date.now()) {
  const tipo = { gerado_sem_reajuste: 'menor', pago_sem_reajuste: 'menor', nao_gerado: 'nao_gerado', gerado_reajustado: 'renegociado' }[boleto?.situacao];
  if (!tipo) return { erro: 'Este boleto não está na lista para conferir.' };
  if (!MOTIVOS_OK[tipo].includes(pedido?.motivo)) return { erro: 'Escolha o motivo.' };
  const nota = texto(pedido.nota, 300);
  if (pedido.motivo === 'Outro motivo' && !nota) return { erro: 'Escreva o motivo na observação.' };
  const previsto = String(pedido.previsto || '');
  if (pedido.motivo === 'Vencimento combinado para outra data' && (!/^\d{4}-\d{2}-\d{2}$/.test(previsto) || Number.isNaN(Date.parse(previsto)))) return { erro: 'Informe a data combinada.' };
  const mensalidade = tipo === 'renegociado' && pedido.motivo !== 'Outro motivo' ? r2(Number(pedido.mensalidade) || 0) : 0;
  if (tipo === 'renegociado' && pedido.motivo !== 'Outro motivo' && !(mensalidade > 0 && mensalidade < 100000)) return { erro: 'Informe a nova mensalidade combinada.' };
  return { ok: { ...(mensalidade ? { mensalidade } : {}), tipo, motivo: pedido.motivo, nota, valor: tipo === 'nao_gerado' ? null : boleto.valor, previsto: tipo === 'nao_gerado' && previsto ? previsto : null, por, em: agora } };
}

/** Renegociação ou upsell que o gerente lançou no Forms: vale para qualquer situação do boleto. */
export function okDoLancamento(boleto, lanc, anterior, por, agora = Date.now()) {
  const jaCerto = boleto?.valor && Math.abs(boleto.valor / (boleto.fator || 1) - lanc.mensalidade) < 0.02;
  return {
    mensalidade: lanc.mensalidade, tipo: 'renegociado', motivo: /^(upsell|cross)/i.test(lanc.tipo) ? MOTIVO_UPSELL : MOTIVOS_OK.renegociado[0],
    nota: `Forms: ${lanc.consultor}, ${lanc.em.slice(0, 10).split('-').reverse().join('/')}`,
    valor: boleto?.valor && !jaCerto ? boleto.valor : null, previsto: null, por, em: agora,
    ...(anterior?.etapaAntes ? { etapaAntes: anterior.etapaAntes } : {}),
  };
}

const FORMA_OK = /^(Mensal|À vista|Parcelado ([2-9]|1[0-2])x)$/;

/**
 * Produtos corrigidos à mão no card (o LondriConnect às vezes não tem o boleto
 * antigo ou traz o valor errado). Os valores já chegam por mês.
 * @returns {{ erro: string } | { painel: object, nota: string }}
 */
export function produtosManuais(painel, pedido, por, agora = Date.now()) {
  const itens = [];
  for (const i of (Array.isArray(pedido?.itens) ? pedido.itens : []).slice(0, 30)) {
    const nome = texto(i?.nome, 120).trim();
    const valor = r2(i?.valor);
    if (!nome) return { erro: 'Escreva o nome de todos os produtos.' };
    if (!(valor > 0 && valor < 100000)) return { erro: `Informe o valor de "${nome}".` };
    if (itens.some((x) => x.nome.toLowerCase() === nome.toLowerCase())) return { erro: `"${nome}" aparece duas vezes. Some os valores em uma linha só.` };
    itens.push({ nome, valor });
  }
  if (!itens.length) return { erro: 'Deixe pelo menos um produto.' };
  const meses = Number(pedido.meses);
  if (!Number.isInteger(meses) || meses < 1 || meses > 60) return { erro: 'Vigência inválida.' };
  const forma = String(pedido.forma || '');
  if (!FORMA_OK.test(forma)) return { erro: 'Forma de pagamento inválida.' };
  const venc = String(pedido.primeiroVencimento || '');
  if (venc && (!/^\d{4}-\d{2}-\d{2}$/.test(venc) || Number.isNaN(Date.parse(venc)))) return { erro: 'Data do 1º vencimento inválida.' };
  const antes = (painel.itens || []).map((i) => `${i.nome} ${brl(i.valor)}`).join(' + ') || 'nenhum produto';
  const nomes = new Set(itens.map((i) => i.nome));
  const soDaqui = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => nomes.has(k)));
  const e = painel.escolha || { regra: 'auto' };
  const parcelas = forma === 'Mensal' ? meses : forma === 'À vista' ? 1 : Number(forma.match(/\d+/)[0]);
  const { negociado, planilha, ...resto } = painel;
  return {
    painel: {
      ...resto,
      itens,
      itensFonte: 'manual',
      itensVencimento: null,
      itensManual: { por, em: agora },
      escolha: { ...e, marcados: soDaqui(e.marcados), manual: soDaqui(e.manual) },
      contrato: { ...painel.contrato, meses, vigencia: vigenciaDe(meses), forma, parcelas, formaCorrigida: true },
      ...(venc ? { primeiroVencimento: venc } : {}),
    },
    nota: `${por} corrigiu os produtos à mão: ${antes} → ${itens.map((i) => `${i.nome} ${brl(i.valor)}`).join(' + ')} (${vigenciaDe(meses)}, ${forma}).${texto(pedido.nota, 500) ? ` Motivo: ${texto(pedido.nota, 500)}` : ''}`,
  };
}

// O lançamento do gerente no Forms também é um envio ao Financeiro.
const foiAoFinanceiro = (c) => c.painel?.lancamento?.decisao === 'aplicar' || c.status === ETAPA.enviado || c.status === ETAPA.efetivado || /^enviado/i.test(String(c.forms || ''));

/**
 * Boleto menor, já pago e com ok que ainda vale: o reajuste que conta no
 * incremento. Na retenção de imposto o reajuste é cheio (o cliente paga o
 * resto como imposto); nos outros motivos, só a diferença realmente paga.
 */
export function reajusteComOk(ok, boleto, calc) {
  if (ok?.tipo !== 'menor' || boleto?.situacao !== 'pago_sem_reajuste' || Math.abs((ok.valor || 0) - boleto.valor) >= 0.01) return null;
  return ok.motivo === 'Retenção de imposto' ? r2(calc.final.reajuste) : r2(Math.max(0, boleto.valor / (boleto.fator || 1) - calc.atual));
}

/**
 * Boletos que valem depois de uma renegociação: o antigo, que ficou em aberto
 * com o valor anterior, sai da conta. Sem o boleto novo ainda, fica o antigo.
 */
export function semBoletoAntigo(boletos, ok, fator = 1) {
  if (ok?.tipo !== 'renegociado' || !ok.mensalidade) return boletos;
  const certo = (b) => Math.abs(b.valor / fator - ok.mensalidade) < 0.02;
  const novos = boletos.filter((b) => b.pagamento || b.valorPago > 0 || certo(b) || Math.abs(b.valor - ok.valor) >= 0.01);
  return novos.length ? novos : boletos;
}

/** Relê os boletos de um cliente só, logo depois de registrar ou desfazer uma renegociação. */
async function reconferirUm(caso, config) {
  try {
    const ate = [somarMeses(caso.mes, 1), somarMeses(mesAtual(), 1)].sort().pop();
    const por = await boletosDaRenovacao(caso.mes, [caso.painel.clienteId], ate);
    if (!por.get(caso.painel.clienteId)?.length) return null;
    return planejarConferencia([caso], por, caso.mes, config).mudancas[0] || null;
  } catch (e) {
    console.error(`[renovacao] reconferir ${caso.id}: ${e?.message}`);
    return null; // a próxima "Atualizar pelo LondriConnect" resolve
  }
}

async function salvar(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarOuErro(res, corpo.id);
  if (!r) return undefined;
  const { caso, m } = r;
  const config = await configDoMes(caso.mes, m);
  let painel = { ...(caso.painel || {}) };
  if (corpo.painel?.contatos !== undefined) {
    const c = limparContatos(corpo.painel.contatos);
    if (!c) return erro(res, 400, 'contatos', 'Contatos inválidos.');
    painel.contatos = c;
  }
  if (corpo.painel?.escolha !== undefined) {
    const e = limparEscolha(corpo.painel.escolha);
    if (!e) return erro(res, 400, 'escolha', 'Reajuste inválido.');
    painel.escolha = e;
    delete painel.negociado;
    delete painel.planilha;
  }
  if (corpo.painel?.observacao !== undefined) painel.observacao = texto(corpo.painel.observacao, 2000);
  if (corpo.negociado === null) delete painel.negociado;
  else if (Number(corpo.negociado?.valor) > 0) painel.negociado = { valor: r2(corpo.negociado.valor), origem: 'manual', em: Date.now() };

  let notaOk = '';
  let statusOk = null;
  if (corpo.produtos !== undefined) {
    if (caso.status === ETAPA.efetivado) return erro(res, 409, 'efetivado', 'Este cliente já está efetivado: os produtos não mudam mais.');
    const r2p = produtosManuais(painel, corpo.produtos, assinatura(sessao));
    if (r2p.erro) return erro(res, 400, 'produtos', r2p.erro);
    painel = r2p.painel;
    notaOk = r2p.nota;
  }
  if (corpo.validacao !== undefined) {
    const tipo = corpo.validacao?.tipo;
    if (corpo.validacao !== null && !['validado', 'depois'].includes(tipo)) return erro(res, 400, 'validacao', 'Validação inválida.');
    if (caso.status !== ETAPA.validacao && !(caso.status === ETAPA.pronto && tipo === 'depois')) return erro(res, 409, 'fora_da_validacao', 'Este cliente já saiu da validação.');
    const nota = texto(corpo.validacao?.nota, 300);
    if (corpo.validacao === null) delete painel.validacao;
    else painel.validacao = { tipo, nota, por: assinatura(sessao), em: Date.now() };
    if (caso.status === ETAPA.pronto) statusOk = ETAPA.validacao;
    notaOk = [notaOk, corpo.validacao === null ? `${assinatura(sessao)} reabriu a validação.` : tipo === 'validado' ? `${assinatura(sessao)} validou o cliente.` : `${assinatura(sessao)} deixou para conferir depois${nota ? `: ${nota}` : ''}.`].filter(Boolean).join('\n');
  }
  // Lançamento do Forms: aplicar usa o mesmo caminho do "Está certo" com renegociação.
  let pedidoOk = corpo.boletoOk;
  let lanc = null;
  if (corpo.lancamento !== undefined) {
    if (caso.status === ETAPA.efetivado && mesFechado(caso.mes, config)) return erro(res, 409, 'mes_fechado', 'Este mês já foi fechado: quem já está efetivado não muda.');
    if (corpo.lancamento === null) {
      const okAntes = painel.lancamento?.decisao === 'aplicar' && painel.lancamento.okAntes;
      if (okAntes) {
        // Já havia um ok antes do lançamento: volta para ele, não para "sem conferir".
        const antes = painel.negociado?.origem === 'renegociacao' ? painel.negociado.antes : painel.negociado;
        painel.boletoOk = okAntes;
        delete painel.lancamento;
        if (okAntes.mensalidade) painel.negociado = { valor: okAntes.mensalidade, origem: 'renegociacao', em: Date.now(), ...(antes ? { antes } : {}) };
        else if (antes) painel.negociado = antes;
        else delete painel.negociado;
        const r = await reconferirUm({ ...caso, painel }, config);
        if (r) painel = r.painel;
        if (r?.status) statusOk = r.status;
        notaOk = `${assinatura(sessao)} desfez o uso do lançamento do Forms.`;
      } else if (painel.lancamento?.decisao === 'aplicar') pedidoOk = null;
      else notaOk = `${assinatura(sessao)} voltou o lançamento do Forms para decidir.`;
      delete painel.lancamento;
    } else {
      const v = lancamentoValido(corpo.lancamento);
      if (v.erro) return erro(res, 400, 'lancamento', v.erro);
      lanc = v.lanc;
      const okAntes = painel.lancamento?.decisao === 'aplicar' ? painel.lancamento.okAntes : painel.boletoOk;
      painel.lancamento = { ...lanc, ...(okAntes && lanc.decisao === 'aplicar' ? { okAntes } : {}), por: assinatura(sessao), decididoEm: Date.now() };
      if (lanc.decisao === 'ignorar') notaOk = `${assinatura(sessao)} manteve o valor do painel e ignorou o lançamento do Forms (${lanc.consultor}, ${lanc.tipo}${lanc.mensalidade ? `, ${brl(lanc.mensalidade)}` : ''}).`;
    }
  }
  const aplicar = lanc?.decisao === 'aplicar';
  if (pedidoOk === null) {
    if (painel.lancamento?.decisao === 'aplicar') delete painel.lancamento;
    if (painel.boletoOk?.etapaAntes && caso.status === ETAPA.efetivado) statusOk = painel.boletoOk.etapaAntes;
    if (painel.boletoOk && painel.boleto) {
      const { reajustePago, ...boleto } = painel.boleto;
      if (boleto.situacao === 'pago_sem_reajuste') painel.boleto = boleto;
    }
    if (painel.boletoOk) notaOk = `${assinatura(sessao)} desfez o ok do boleto.`;
    const renegociou = painel.boletoOk?.tipo === 'renegociado' && painel.boletoOk.mensalidade;
    delete painel.boletoOk;
    if (renegociou) {
      if (painel.negociado?.origem === 'renegociacao') {
        if (painel.negociado.antes) painel.negociado = painel.negociado.antes;
        else delete painel.negociado;
      }
      const r = painel.boleto ? await reconferirUm({ ...caso, painel, status: statusOk || caso.status }, config) : null;
      if (r) painel = r.painel;
      if (r?.status) statusOk = r.status;
    }
  } else if (aplicar || pedidoOk !== undefined) {
    const o = aplicar ? { ok: okDoLancamento(painel.boleto, lanc, painel.boletoOk, assinatura(sessao)) } : okDoBoleto(painel.boleto, pedidoOk, assinatura(sessao));
    if (o.erro) return erro(res, 400, 'boleto_ok', o.erro);
    painel.boletoOk = o.ok;
    if (o.ok.mensalidade) {
      const antes = painel.negociado?.origem === 'renegociacao' ? painel.negociado.antes : painel.negociado;
      painel.negociado = { valor: o.ok.mensalidade, origem: 'renegociacao', em: Date.now(), ...(antes ? { antes } : {}) };
      const r = painel.boleto ? await reconferirUm({ ...caso, painel }, config) : null;
      if (r) painel = r.painel;
      if (r?.status) statusOk = r.status;
    }
    const pago = foiAoFinanceiro(caso) ? reajusteComOk(o.ok, painel.boleto, calculoDoCaso({ ...caso, painel }, config)) : null;
    if (pago !== null) {
      painel.boleto = { ...painel.boleto, reajustePago: pago };
      if (caso.status !== ETAPA.efetivado) {
        painel.boletoOk.etapaAntes = caso.status;
        statusOk = ETAPA.efetivado;
      }
    }
    notaOk = aplicar ? `${assinatura(sessao)} usou o valor lançado no Forms por ${lanc.consultor} (${lanc.tipo}, ${lanc.em.slice(0, 10).split('-').reverse().join('/')}): nova mensalidade ${brl(lanc.mensalidade)}.` : `${assinatura(sessao)} conferiu o boleto (${{ menor: `gerado com ${brl(o.ok.valor || 0)}`, nao_gerado: 'ainda não gerado', renegociado: `de ${brl(o.ok.valor || 0)}, em aberto` }[o.ok.tipo]}) e marcou como certo: ${[o.ok.motivo, o.ok.mensalidade ? `nova mensalidade ${brl(o.ok.mensalidade)}` : '', o.ok.previsto ? `para ${o.ok.previsto.split('-').reverse().join('/')}` : '', o.ok.nota].filter(Boolean).join(' · ')}.`;
  }

  // Correção do Forms Financeiro. null devolve o campo ao cálculo automático.
  let notaForms = '';
  if (corpo.forms && typeof corpo.forms === 'object') {
    const antes = colunasForms(caso, calculoDoCaso(caso, config)).colunas;
    const edit = { ...(painel.formsEditado || {}) };
    const mudou = [];
    for (const [col, bruto] of Object.entries(corpo.forms).slice(0, 23)) {
      if (!Object.hasOwn(NOMES_FORMS, col)) return erro(res, 400, 'forms', 'Campo do Forms inválido.');
      if (bruto === null) {
        delete edit[col];
        if (col === 'N' && painel.negociado?.origem === 'forms') {
          if (painel.negociado.antes) painel.negociado = painel.negociado.antes;
          else delete painel.negociado;
        }
        mudou.push(`${NOMES_FORMS[col]}: voltou ao automático`);
        continue;
      }
      const v = validarCampoForms(col, bruto);
      if (v.erro) return erro(res, 400, 'forms', v.erro);
      if (col === 'N') {
        const anterior = painel.negociado?.origem === 'forms' ? painel.negociado.antes : painel.negociado;
        painel.negociado = { valor: v.valor, origem: 'forms', em: Date.now(), ...(anterior ? { antes: anterior } : {}) };
      } else edit[col] = v.valor;
      mudou.push(`${NOMES_FORMS[col]}: ${antes[col] === '' ? 'vazio' : antes[col]} → ${v.valor === '' ? 'vazio' : v.valor}`);
    }
    if (Object.keys(edit).length) painel.formsEditado = edit;
    else delete painel.formsEditado;
    if (mudou.length) notaForms = `${assinatura(sessao)} (painel) editou o Forms Financeiro:\n${mudou.join('\n')}`.slice(0, 4000);
  }

  let status = corpo.status ? String(corpo.status).toLowerCase() : statusOk;
  if (status && !m.etapas.some((e) => e.nome === status)) return erro(res, 400, 'etapa_invalida', 'Etapa inválida.');
  const extra = {};
  if (status === ETAPA.apto && !ETAPAS_ACEITE.has(caso.status)) {
    painel.aceitePor = painel.aceitePor || 'manual';
    painel.retorno = painel.retorno || { tipo: 'aceite', canal: 'manual', em: Date.now() };
    if (!caso.assinatura) extra.assinatura = Date.now();
  }
  // Efetivado depois de o mês fechar: conta no mês aberto, não no que já fechou.
  if (status === ETAPA.efetivado && caso.status !== ETAPA.efetivado && congelado(config)) {
    painel.recebidoNo = mesQueRecebe(caso.mes, (await carregarLista()).configs);
    painel.recebidoEm = Date.now();
    notaOk = [notaOk, `${rotuloMes(caso.mes)} já estava fechado: conta em ${rotuloMes(painel.recebidoNo)}.`].filter(Boolean).join('\n');
  } else if (caso.status === ETAPA.efetivado && status && status !== ETAPA.efetivado) {
    delete painel.recebidoNo;
    delete painel.recebidoEm;
  }
  const registro = texto(corpo.registro, 4000);
  const atualizado = await gravarCaso(caso, m, {
    painel, status, config, extra,
    comentario: [registro ? `${assinatura(sessao)} (painel): ${registro}` : '', notaForms, notaOk].filter(Boolean).join('\n'),
    autor: `${assinatura(sessao)} (painel)`,
  });
  return res.status(200).json({ ok: true, caso: projetar(atualizado, config) });
}

async function atualizarItens(req, res) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarOuErro(res, corpo.id);
  if (!r) return undefined;
  const { caso, m } = r;
  const p = caso.painel || {};
  if (!p.clienteId) return erro(res, 409, 'sem_cliente', 'Card sem o cliente do LondriConnect.');
  if (p.itensFonte === 'manual' && corpo.substituir !== true) return erro(res, 409, 'itens_manuais', 'Os produtos deste card foram corrigidos à mão.');
  let boletos;
  try {
    boletos = await boletosDoCliente(p.clienteId);
  } catch (e) {
    console.error(`[renovacao] LondriConnect itens ${caso.id}: ${e?.message}`);
    return erro(res, 502, 'londriconnect', 'Não foi possível consultar o LondriConnect agora.');
  }
  const meses = p.contrato?.meses || 12;
  const efet = parcelasEfetivas(p.contrato?.parcelasNoContrato || p.contrato?.parcelas, meses, boletos);
  const it = itensDoCliente({ boletos, parcelas: efet.parcelas, meses });
  if (!it.itens.length) return erro(res, 409, 'sem_itens', 'Nenhum boleto recente fecha com a soma dos itens. Os produtos atuais foram mantidos.');
  const config = await configDoMes(caso.mes, m);
  let contrato = p.contrato;
  let primeiroVenc = p.primeiroVencimento;
  let nota = '';
  if (efet.corrigido && !p.contrato?.formaCorrigida) {
    const forma = formaPagamento(efet.parcelas, meses);
    contrato = { ...p.contrato, parcelas: efet.parcelas, forma, parcelasNoContrato: efet.original, formaCorrigida: true };
    primeiroVenc = primeiroVencimento({ mes: caso.mes, forma, boletos, meses }) || primeiroVenc;
    nota = ` O contrato está no LondriConnect com ${efet.original} parcela(s), mas o cliente recebe boleto todo mês: tratado como mensal.`;
  }
  const atualizado = await gravarCaso(caso, m, { painel: { ...p, contrato, primeiroVencimento: primeiroVenc, itens: it.itens, itensFonte: it.fonte, itensVencimento: it.vencimento, itensManual: undefined, validacao: p.validacao?.tipo === 'validado' ? undefined : p.validacao }, config, comentario: `Produtos relidos do último boleto no LondriConnect.${nota}` });
  return res.status(200).json({ ok: true, caso: projetar(atualizado, config) });
}

/** Prévia do cálculo sem gravar (a tela recalcula enquanto a gestão mexe). */
async function previa(req, res) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const mes = String(corpo.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  const e = limparEscolha(corpo.escolha);
  if (!e) return erro(res, 400, 'escolha', 'Reajuste inválido.');
  const itens = Array.isArray(corpo.itens) ? corpo.itens.slice(0, 30).map((i) => ({ nome: texto(i?.nome, 120), valor: r2(i?.valor) })).filter((i) => i.nome) : [];
  const contrato = { meses: Math.min(60, Math.max(1, Number(corpo.meses) || 12)) };
  const doMes = await configCurta(mes);
  const regras = corpo.regras && typeof corpo.regras === 'object' ? corpo.regras : null;
  const config = regras ? { ...doMes, ...regras } : doMes;
  const caso = { painel: { itens, contrato, escolha: e, contatos: [] } };
  return res.status(200).json({ calc: projetar({ ...caso, cnpj: '' }, config).calc });
}

const configsCurtas = new Map();
async function configCurta(mes) {
  const c = configsCurtas.get(mes);
  if (c && Date.now() - c.em < 60000) return c.valor;
  const valor = await configDoMes(mes);
  configsCurtas.set(mes, { em: Date.now(), valor });
  return valor;
}

// ── Link e WhatsApp ──────────────────────────────────────────────────────

/** Emite um link novo (invalida os anteriores) e devolve { url, painel }. */
function emitirLink(caso, painel = caso.painel || {}) {
  const em = Date.now();
  return { url: urlDoLink(caso.id, em), painel: { ...painel, linkEmitidoEm: em } };
}

async function gerarLink(req, res) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarOuErro(res, corpo.id);
  if (!r) return undefined;
  const { url, painel } = emitirLink(r.caso);
  await gravarCampo(r.caso.id, r.m.ids.painel, JSON.stringify(painel));
  return res.status(200).json({ ok: true, url });
}

function destinoDoCaso(caso, telefone) {
  const contatos = contatosComWhats(caso);
  if (!telefone) return contatos[0] || null;
  const e164 = telefoneParaE164(telefone);
  return contatos.find((c) => c.e164 === e164) || null;
}

async function whatsapp(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarOuErro(res, corpo.id);
  if (!r) return undefined;
  const { caso, m } = r;
  const tipo = ['renovacao', 'lembrete', 'livre', 'resposta-aceitar', 'resposta-contra'].includes(corpo.tipo) ? corpo.tipo : 'livre';
  if (tipo === 'resposta-contra' && !(caso.status === ETAPA.proposta && caso.painel?.contra?.valor)) return erro(res, 409, 'sem_contra', 'Registre a contraproposta na aba Proposta antes de reenviar.');
  let mensagem = texto(corpo.mensagem, 4096);
  if (!mensagem) return erro(res, 400, 'texto_vazio', 'Escreva a mensagem.');
  const destino = destinoDoCaso(caso, corpo.telefone);
  if (!destino) return erro(res, 400, 'telefone', 'Escolha um contato do card com WhatsApp válido.');
  let painel = caso.painel || {};
  if (mensagem.includes('{link}')) {
    const l = emitirLink(caso, painel);
    painel = l.painel;
    mensagem = mensagem.replaceAll('{link}', l.url);
  }
  await mandarWhats(caso, destino, mensagem);
  painel = comComunicacao(painel, { canal: 'whatsapp', tipo, para: destino.e164.slice(-4), por: assinatura(sessao) });
  const status = (tipo === 'renovacao' || tipo === 'lembrete') && (caso.status === ETAPA.validacao || caso.status === ETAPA.pronto) ? ETAPA.whatsapp : null;
  const config = await configDoMes(caso.mes, m);
  const atualizado = await gravarCaso(caso, m, {
    painel, status, config,
    comentario: `${assinatura(sessao)} (painel) mandou WhatsApp (uTalk) para ${destino.nome || destino.e164}: ${mensagem.slice(0, 500)}`,
    autor: `${assinatura(sessao)} (painel)`,
  });
  return res.status(200).json({ ok: true, caso: projetar(atualizado, config) });
}

/** Cliente cancelado (LondriConnect ou Portal pelo Londrisoft OS): fica fora dos disparos em lote. */
const canceladoNoPortal = (c) => !!c.painel?.cancelado || /^cancelad/i.test(c.painel?.os?.situacao || '');

/** Próximo lote de WhatsApp do mês (botão do painel ou rotina do Waipe). */
export async function dispararLote(mes, quantidade, autor) {
  const m = await meta();
  const config = await configDoMes(mes, m);
  if (!config.fluxoIniciado) return { erro: [409, 'fluxo_nao_iniciado', 'Inicie o fluxo automático do mês antes do disparo.'] };
  const { casos } = await carregarLista();
  const prontos = casos.filter((c) => c.mes === mes && c.status === ETAPA.pronto && contatosComWhats(c).length && !canceladoNoPortal(c));
  // Consulta na hora: o cliente pode ter cancelado depois da última leitura.
  const cancelados = await docsCancelados(prontos.map((c) => c.cnpj)).catch(() => null);
  if (!cancelados) return { erro: [502, 'londriconnect', 'Não foi possível conferir os cancelados no LondriConnect. Tente de novo.'] };
  const fila = prontos.filter((c) => !cancelados.has(c.cnpj));
  const semWhats = casos.filter((c) => c.mes === mes && c.status === ETAPA.pronto && !contatosComWhats(c).length).length;
  const enviados = [];
  const falhas = [];
  for (const c of fila.slice(0, Math.min(LOTE_MAX, Math.max(1, quantidade || 1)))) {
    try {
      const destino = contatosComWhats(c)[0];
      const calc = calculoDoCaso(c, config);
      const { url, painel } = emitirLink(c);
      const msg = modelosMensagem(c, calc, destino.nome).renovacao.replaceAll('{link}', url);
      await mandarWhats(c, destino, msg);
      await gravarCaso(c, m, {
        painel: comComunicacao(painel, { canal: 'whatsapp', tipo: 'renovacao', para: destino.e164.slice(-4), por: autor }),
        status: ETAPA.whatsapp, config, autor,
        comentario: `${autor} mandou a mensagem de renovação pelo WhatsApp (uTalk) para ${destino.nome || destino.e164}.`,
      });
      enviados.push(c.razao);
    } catch (e) {
      console.error(`[renovacao] lote ${c.id}: ${e?.name} ${e?.message}`);
      falhas.push(c.razao);
    }
  }
  return { ok: true, enviados, falhas, restantes: Math.max(0, fila.length - enviados.length - falhas.length), semWhats, cancelados: prontos.length - fila.length };
}

async function lote(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const mes = String(corpo.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  const r = await dispararLote(mes, Number(corpo.quantidade) || 1, `${assinatura(sessao)} (lote do painel)`);
  if (r.erro) return erro(res, ...r.erro);
  return res.status(200).json(r);
}

// ── Resposta à proposta do cliente ───────────────────────────────────────

async function responderProposta(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarOuErro(res, corpo.id);
  if (!r) return undefined;
  const { caso, m } = r;
  const p = caso.painel || {};
  if (!p.proposta?.valor) return erro(res, 409, 'sem_proposta', 'Este card não tem proposta do cliente.');
  const config = await configDoMes(caso.mes, m);
  const calc = calculoDoCaso(caso, config);
  const acao = String(corpo.acao || '');
  const autor = `${assinatura(sessao)} (painel)`;
  let mensagem = texto(corpo.mensagem, 4096);
  const destino = destinoDoCaso(caso, corpo.telefone);
  let painel = { ...p };
  let status = null;
  const extra = {};
  let registro = '';

  if (acao === 'aceitar') {
    painel.negociado = { valor: r2(p.proposta.valor), origem: 'proposta', em: Date.now() };
    painel.aceitePor = 'proposta';
    painel.retorno = { tipo: 'proposta', canal: 'link', valor: r2(p.proposta.valor), em: p.proposta.em || Date.now() };
    status = ETAPA.apto;
    extra.assinatura = p.proposta.em || Date.now();
    registro = `${autor} aceitou a proposta do cliente de ${brl(p.proposta.valor)}.`;
  } else if (acao === 'contra') {
    const valor = r2(corpo.valor);
    if (!(valor > 0)) return erro(res, 400, 'valor', 'Informe o valor da contraproposta.');
    if (valor < calc.atual) return erro(res, 400, 'abaixo_atual', `A contraproposta fica abaixo do que o cliente já paga (${brl(calc.atual)}).`);
    const l = emitirLink(caso, painel);
    painel = { ...l.painel, contra: { valor, em: Date.now(), por: assinatura(sessao) } };
    if (mensagem) mensagem = mensagem.replaceAll('{link}', l.url).replaceAll('{valor}', brl(valor));
    registro = `${autor} fez contraproposta de ${brl(valor)} (cliente propôs ${brl(p.proposta.valor)}).`;
  } else if (acao === 'gerente') {
    status = ETAPA.negociacao;
    painel.negociacao = { em: Date.now(), por: assinatura(sessao) };
    registro = `${autor} passou a negociação para o gerente de contas${caso.gerente ? ` (${caso.gerente})` : ''}.`;
  } else {
    return erro(res, 400, 'acao', 'Resposta inválida.');
  }
  if (mensagem) {
    if (!destino) return erro(res, 400, 'telefone', 'O card não tem contato com WhatsApp. Desmarque o envio ou cadastre o contato.');
    await mandarWhats(caso, destino, mensagem);
    painel = comComunicacao(painel, { canal: 'whatsapp', tipo: `resposta-${acao}`, para: destino.e164.slice(-4), por: assinatura(sessao) });
  }
  const atualizado = await gravarCaso(caso, m, { painel, status, config, extra, autor, comentario: registro + (mensagem ? `\nMensagem enviada: ${mensagem.slice(0, 500)}` : '') });
  return res.status(200).json({ ok: true, caso: projetar(atualizado, config) });
}

// ── Huggy ────────────────────────────────────────────────────────────────

/**
 * Telefones do cliente a partir das conversas que o Londrisoft OS ligou ao
 * CNPJ. O OS não entrega o número, só a conversa (painel.os.conversas, gravado
 * por scripts/renovacao-os.mjs); o número vem do uTalk ou da Huggy.
 */
async function contatosOs(req, res) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarOuErro(res, corpo.id);
  if (!r) return undefined;
  const { caso, m } = r;
  const conversas = (caso.painel?.os?.conversas || []).slice(0, 6);
  if (!caso.painel?.os) return erro(res, 409, 'sem_os', 'Este cliente ainda não foi atualizado pelo Londrisoft OS. Peça a atualização no Claude.');
  const contatos = caso.painel?.contatos || [];
  const vistos = new Set(contatos.map((c) => telefoneParaE164(c.whats)).filter(Boolean));
  const novos = [];
  let falhas = 0;
  for (const cv of conversas) {
    try {
      const achado = cv.plataforma === 'huggy' ? await celularDoChatHuggy(cv.chatId) : await celularDoChatUtalk(cv.chatId);
      const e164 = telefoneParaE164(achado?.celular);
      if (!e164 || vistos.has(e164)) continue;
      vistos.add(e164);
      novos.push({ nome: texto(achado.nome, 80), cargo: '', responsavel: false, whats: e164.slice(3), fixo: '', email: '', horario: '', confirmar: false, origem: 'Londrisoft OS' });
    } catch (e) {
      console.error(`[renovacao] contato OS ${caso.id}: ${e?.name} ${e?.status || ''}`);
      falhas++;
    }
  }
  if (!novos.length) {
    if (falhas && falhas === conversas.length) return erro(res, 502, 'contatos_os', 'O uTalk e a Huggy não responderam agora. Tente de novo em alguns minutos.');
    return res.status(200).json({ ok: true, novos: 0, caso: null });
  }
  if (!contatosComWhats(caso).length) {
    for (const c of contatos) c.responsavel = false;
    novos[0].responsavel = true;
  }
  const config = await configDoMes(caso.mes, m);
  const painel = { ...caso.painel, contatos: [...contatos, ...novos].slice(0, 10) };
  const atualizado = await gravarCaso(caso, m, { painel, config, comentario: `WhatsApp encontrado pelo Londrisoft OS (${novos.length}).` });
  return res.status(200).json({ ok: true, novos: novos.length, caso: projetar(atualizado, config) });
}

// ── Conferência dos boletos (fechamento) ─────────────────────────────────

/** Situação do boleto da renovação frente à nova mensalidade. */
/**
 * Boletos que valem para a conferência do mês. Um boleto que vence antes do
 * mês de renovação e ainda está no valor antigo é a mensalidade anterior, não
 * a renovação: sem este corte, clientes adiantados na base de DEZ/26 (que
 * renovam em JAN e FEV) apareceriam como "boleto sem reajuste".
 */
export function boletosDoMes(boletos, mes, nova, fator = 1) {
  return (boletos || []).filter((b) => b.vencimento >= `${mes}-01` || b.valor >= nova * fator - TOLERANCIA * fator);
}

/** 1º vencimento usado como referência: nunca antes do mês de renovação. */
export function vencimentoNoMes(primeiroVenc, mes) {
  if (!primeiroVenc || primeiroVenc >= `${mes}-01`) return primeiroVenc;
  const [a, m] = mes.split('-').map(Number);
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return `${mes}-${String(Math.min(Number(primeiroVenc.slice(8, 10)), ultimo)).padStart(2, '0')}`;
}

const TOLERANCIA = 0.055; // por mês, por causa do arredondamento da mensalidade

/**
 * Quantas mensalidades cabem em cada boleto: à vista anual = 12, semestral à
 * vista = 6, anual em 3x = 4, mensal = 1. A nova mensalidade vezes isto é o
 * valor certo do boleto.
 */
export function mensalidadesPorBoleto(contrato) {
  const forma = String(contrato?.forma || '');
  const meses = /semestral/i.test(`${forma} ${contrato?.vigencia || ''}`) ? 6 : Number(contrato?.meses) || 12;
  const n = /vista/i.test(forma) ? 1 : Number(forma.match(/parcelad[oa]\D*(\d+)/i)?.[1]) || meses;
  return n >= meses ? 1 : meses / n;
}

/**
 * O boleto da renovação: o de vencimento mais perto do previsto. Com mais de um
 * no mesmo vencimento, vale o que tem o valor certo; se nenhum tem mas a soma
 * deles dá o valor certo, a cobrança veio dividida e eles contam juntos.
 */
function boletoDaRenovacao(boletos, primeiroVenc, nova, fator) {
  const longe = (b) => (primeiroVenc ? Math.abs(Date.parse(b.vencimento) - Date.parse(primeiroVenc)) : 0);
  const { vencimento } = boletos.slice().sort((a, b) => longe(a) - longe(b) || a.vencimento.localeCompare(b.vencimento))[0];
  const juntos = boletos.filter((b) => b.vencimento === vencimento);
  const dif = (valor) => Math.min(Math.abs(valor - nova), Math.abs(valor - nova * fator));
  const melhor = juntos.slice().sort((a, b) => dif(a.valor) - dif(b.valor) || b.valor - a.valor)[0];
  const total = r2(juntos.reduce((t, b) => t + b.valor, 0));
  if (juntos.length < 2 || dif(melhor.valor) < TOLERANCIA || dif(total) >= TOLERANCIA) return { alvo: melhor, usados: [melhor] };
  const pagos = juntos.every((b) => b.pagamento || b.valorPago > 0);
  return { alvo: { vencimento, valor: total, valorPago: pagos ? total : 0, pagamento: pagos ? juntos.map((b) => b.pagamento || '').sort().pop() || null : null }, usados: juntos };
}

export function situacaoBoleto(boletos, nova, primeiroVenc, atual, fatorContrato = 1) {
  if (!boletos?.length) return { situacao: 'nao_gerado' };
  const { alvo, usados } = boletoDaRenovacao(boletos, primeiroVenc, nova, fatorContrato);
  // Contrato gravado como à vista ou parcelado, mas cobrado todo mês com o valor certo.
  const fator = Math.abs(alvo.valor - nova) < TOLERANCIA ? 1 : fatorContrato;
  const reajustado = alvo.valor >= (nova - TOLERANCIA) * fator;
  const pago = !!alvo.pagamento || alvo.valorPago > 0;
  const out = { situacao: reajustado ? (pago ? 'pago_reajustado' : 'gerado_reajustado') : (pago ? 'pago_sem_reajuste' : 'gerado_sem_reajuste'), vencimento: alvo.vencimento, valor: alvo.valor, pago, pagamento: alvo.pagamento, esperado: r2(nova * fator), ...(fator !== 1 ? { fator } : {}) };
  // Sem pagamento neste boleto, mas com outro do período pago: pode ser cobrança em dobro.
  const outroPago = pago ? null : boletos.find((b) => !usados.includes(b) && (b.pagamento || b.valorPago > 0));
  if (usados.length > 1) out.dividido = usados.map((b) => b.valor);
  if (outroPago) out.outroPago = { vencimento: outroPago.vencimento, valor: outroPago.valor, pagamento: outroPago.pagamento };
  if (pago && reajustado && Number.isFinite(atual)) out.reajustePago = r2(Math.max(0, nova - atual));
  return out;
}

/**
 * Boleto do mês menor que o certo, mas o seguinte já veio com o valor certo:
 * a renovação é o seguinte (o do mês era só um usuário adicional, ou saiu antes
 * da correção do Financeiro). Vale o pago; sem pago, o primeiro em aberto.
 */
export function corrigidoDepois(s, boletos, nova, atual, fatorContrato = 1) {
  if (!/sem_reajuste$/.test(s.situacao)) return s;
  const certo = (b) => b.vencimento > s.vencimento && b.valor >= (nova - TOLERANCIA) * (Math.abs(b.valor - nova) < TOLERANCIA ? 1 : fatorContrato);
  const depois = (boletos || []).filter(certo).sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  const vale = depois.find((b) => b.pagamento || b.valorPago > 0) || depois[0];
  if (vale) return { ...situacaoBoleto([vale], nova, null, atual, fatorContrato), corrigiu: { vencimento: s.vencimento, valor: s.valor } };
  return s;
}

// A conferência grava de 1 a 5 vezes por cliente, e o ClickUp aceita 100
// chamadas por minuto para o time inteiro. Por isso cada chamada faz só um
// lote que cabe na cota e devolve quanto falta; a tela pede o próximo.
const COTA_RESERVADA = 25; // fica para o resto do CS Hub
const CHAMADAS_POR_LOTE = 60;
const LOTE_BOLETOS_MS = 40 * 1000;

/** Boletos do outro cadastro do mesmo CNPJ que melhor batem com a nova mensalidade. */
function melhorCadastro(lista, mes, nova, fator) {
  const dif = (x) => Math.min(...x.boletos.map((b) => Math.abs(b.valor - nova * fator)));
  return (lista || []).map((x) => ({ ...x, boletos: boletosDoMes(x.boletos, mes, nova, fator) })).filter((x) => x.boletos.length).sort((a, b) => dif(a) - dif(b))[0] || null;
}

/**
 * O que a conferência encontrou e o que falta gravar. Não grava nada.
 * `outros` = boletos em outros cadastros do CNPJ; `cancelados` = CNPJs
 * cancelados no LondriConnect (null = não foi possível consultar).
 * `recebeNo` = mês que recebe os pagamentos, quando o mês conferido já fechou.
 */
export function planejarConferencia(casos, porCliente, mes, config, agora = Date.now(), { outros = new Map(), cancelados = null, recebeNo = null } = {}) {
  const alvo = conferiveis(casos);
  const resumo = { verificados: alvo.length, naoVerificados: 0, pagos: 0, pagosSemAceite: 0, pendencias: 0, semBoleto: 0, vencidos: 0, cancelados: 0 };
  const hoje = new Date(agora - 3 * 3600e3).toISOString().slice(0, 10);
  const mudancas = [];
  for (const c of alvo) {
    const atual = c.painel.boleto || null;
    // Fechamentos vindos da planilha (OUT e NOV) já foram conferidos à mão.
    if (c.status === ETAPA.efetivado && atual?.origem === 'planilha') {
      resumo.pagos++;
      continue;
    }
    const calc = calculoDoCaso(c, config);
    const fator = mensalidadesPorBoleto(c.painel.contrato);
    let boletos = boletosDoMes(porCliente.get(c.painel.clienteId), mes, calc.final.nova, fator);
    const outro = boletos.length ? null : melhorCadastro(outros.get(c.cnpj), mes, calc.final.nova, fator);
    if (outro) boletos = outro.boletos;
    boletos = semBoletoAntigo(boletos, c.painel.boletoOk, fator);
    const cancelado = cancelados ? cancelados.has(c.cnpj) : !!c.painel.cancelado;
    const foraPorCancelar = cancelado && c.status !== ETAPA.efetivado;
    const okRenegociado = c.painel.boletoOk?.tipo === 'renegociado' ? c.painel.boletoOk : null;
    // À vista ou parcelado, a mensalidade digitada pode diferir em centavos do total dividido.
    const nova = (okRenegociado?.mensalidade && boletos.map((b) => b.valor / fator).find((v) => Math.abs(v - calc.final.nova) < 0.02)) || calc.final.nova;
    let s = situacaoBoleto(boletos, nova, vencimentoNoMes(c.painel.primeiroVencimento, mes), calc.atual, fator);
    // O boleto menor que já tem ok fica como foi conferido.
    const okMenor = c.painel.boletoOk?.tipo === 'menor' && Math.abs((c.painel.boletoOk.valor || 0) - (s.valor || 0)) < 0.01;
    if (!okMenor) s = corrigidoDepois(s, boletos, nova, calc.atual, fator);
    if (okRenegociado?.motivo === MOTIVO_UPSELL && s.pago) s = { ...s, reajustePago: 0 };
    if (foraPorCancelar) resumo.cancelados++;
    else if (s.situacao === 'nao_gerado') resumo.semBoleto++;
    else if (s.situacao === 'gerado_reajustado' && s.vencimento < hoje && !(okRenegociado && Math.abs(okRenegociado.valor - s.valor) < 0.01)) resumo.vencidos++;
    const ok = c.painel.boletoOk;
    const pagoComOk = foiAoFinanceiro(c) ? reajusteComOk(ok, s, calc) : null;
    const okVale = ok?.tipo === 'menor' && Math.abs((ok.valor || 0) - (s.valor || 0)) < 0.01;
    if ((s.situacao === 'gerado_sem_reajuste' || s.situacao === 'pago_sem_reajuste') && !okVale && !foraPorCancelar) resumo.pendencias++;
    const painel = { ...c.painel, boleto: { ...s, ...(pagoComOk !== null ? { reajustePago: pagoComOk } : {}), verificadoEm: agora } };
    if (outro) painel.clienteId = outro.clienteId;
    if (cancelado) painel.cancelado = true;
    else delete painel.cancelado;
    let status = null;
    if (pagoComOk !== null) {
      resumo.pagos++;
      if (c.status !== ETAPA.efetivado) {
        painel.boletoOk = { ...ok, etapaAntes: c.status };
        status = ETAPA.efetivado;
      }
    } else if (ok?.etapaAntes && c.status === ETAPA.efetivado && s.situacao !== 'pago_reajustado') {
      status = ok.etapaAntes; // o boleto mudou depois do ok: volta para conferir
    } else if (c.status === ETAPA.efetivado && atual?.situacao === 'pago_reajustado' && /sem_reajuste$/.test(s.situacao)) {
      status = ETAPA.enviado; // foi efetivado por um boleto que não tem o reajuste completo
    }
    const extra = {};
    if (s.situacao === 'pago_reajustado') {
      resumo.pagos++;
      const foiAoForms = foiAoFinanceiro(c);
      if (!ETAPAS_ACEITE.has(c.status) && c.status !== ETAPA.efetivado) {
        painel.aceitePor = painel.aceitePor || 'pagamento';
        painel.retorno = painel.retorno || { tipo: 'aceite', canal: 'pagamento', em: Date.parse(`${s.pagamento || s.vencimento}T12:00:00-03:00`) };
        if (!c.assinatura) extra.assinatura = painel.retorno.em;
      }
      if (painel.aceitePor === 'pagamento') resumo.pagosSemAceite++;
      status = foiAoForms ? ETAPA.efetivado : ETAPA.apto;
      if (status === c.status) status = null;
    }
    if (okRenegociado?.mensalidade && status === ETAPA.efetivado) painel.boletoOk = { ...okRenegociado, etapaAntes: c.status };
    if (recebeNo && status === ETAPA.efetivado) {
      painel.recebidoNo = recebeNo;
      painel.recebidoEm = agora;
    }
    const igual = atual && painel.clienteId === c.painel.clienteId && !!painel.cancelado === !!c.painel.cancelado && JSON.stringify({ ...painel.boleto, verificadoEm: 0 }) === JSON.stringify({ ...atual, verificadoEm: 0 });
    if (igual && !status) continue;
    mudancas.push({ caso: c, painel, status, extra, custo: 1 + (status ? 3 : 0) + (extra.assinatura ? 1 : 0) });
  }
  return { total: alvo.length, resumo, mudancas };
}

/** Segundos até a cota do ClickUp renovar (1 a 60). */
function esperaDaCota(cota) {
  const s = Math.ceil((cota.reset || 0) - Date.now() / 1000);
  return s > 0 && s <= 60 ? s + 1 : 60;
}

/** Grava as mudanças até acabar a cota ou o tempo. `gravar` recebe uma mudança. */
export async function gravarLoteBoletos(mudancas, gravar, { cota = cotaClickUp, agora = Date.now } = {}) {
  const inicio = agora();
  let gravados = 0;
  let falhas = 0;
  let gastas = 0;
  let esperar = 0;
  for (const x of mudancas) {
    const { restante } = cota();
    if (restante !== null && restante - x.custo < COTA_RESERVADA) {
      esperar = esperaDaCota(cota());
      break;
    }
    if (gastas + x.custo > CHAMADAS_POR_LOTE || agora() - inicio > LOTE_BOLETOS_MS) break;
    try {
      await gravar(x);
      gravados++;
    } catch (e) {
      if (e?.status === 429) {
        esperar = e.esperaSegundos || 60;
        break;
      }
      console.error(`[renovacao] boleto ${x.caso.id}: ${e?.name} ${e?.message}`);
      falhas++;
    }
    gastas += x.custo;
  }
  return { gravados, falhas, esperar };
}

/** Move para "Não aceitou" quem a conferência achou cancelado, em lotes. */
async function moverCancelados(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const mes = String(corpo.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  const { casos, configs, m } = await carregarLista();
  const marcados = casos.filter((c) => c.mes === mes && c.painel?.cancelado && c.status !== ETAPA.naoAceitou && c.status !== ETAPA.efetivado);
  const cancelados = await docsCancelados(marcados.map((c) => c.cnpj)).catch(() => null);
  if (!cancelados) return erro(res, 502, 'londriconnect', 'Não foi possível conferir os cancelados no LondriConnect. Tente de novo.');
  const fila = marcados.filter((c) => cancelados.has(c.cnpj)).map((caso) => ({ caso, custo: 3 }));
  const lote = await gravarLoteBoletos(fila, (x) => gravarCaso(x.caso, m, { status: ETAPA.naoAceitou, config: configs[mes] || {}, autor: `${assinatura(sessao)} (cancelado no LondriConnect)` }));
  const restantes = fila.length - lote.gravados - lote.falhas;
  return res.status(200).json({ ok: true, movidos: lote.gravados, falhas: lote.falhas, restantes, esperarSegundos: restantes ? lote.esperar : 0 });
}

// ── "Não aceitou" → painel de Cancelamentos ──────────────────────────────

const CANAIS_RECUSA = ['E-mail do marketing', 'WhatsApp', 'Ligação', 'Outro'];

/**
 * Recusa que não veio pela página do cliente (e-mail do marketing, conversa):
 * registra o motivo e abre o card em Cancelamentos para o gerente de contas.
 * Serve também para a recusa pela página cujo card não pôde ser aberto na hora.
 * Card que já estava em "Não aceitou" (inclusive de mês fechado) não tem etapa
 * nem valores regravados: só o motivo e o link do cancelamento.
 */
async function registrarRecusa(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarOuErro(res, corpo.id);
  if (!r) return undefined;
  const { caso, m } = r;
  const motivo = String(corpo.motivo || '');
  if (!Object.hasOwn(MOTIVOS, motivo)) return erro(res, 400, 'motivo', 'Escolha o motivo.');
  const canal = String(corpo.canal || '');
  if (!CANAIS_RECUSA.includes(canal)) return erro(res, 400, 'canal', 'Informe por onde o cliente respondeu.');
  const comentario = texto(corpo.comentario, 1000);
  if (caso.cancelamentoUrl) return erro(res, 409, 'ja_enviado', 'Este cliente já está no painel de Cancelamentos.');
  if (!caso.cnpj) return erro(res, 409, 'sem_documento', 'Este card está sem CNPJ/CPF: preencha no ClickUp antes de mandar.');
  if (caso.status === ETAPA.efetivado) return erro(res, 409, 'efetivado', 'Este cliente já está efetivado.');
  const config = await configDoMes(caso.mes, m);
  const mover = caso.status !== ETAPA.naoAceitou;
  // Com o valor congelado no fechamento, mover a etapa não muda o mês fechado.
  if (mover && mesFechado(caso.mes, config) && !congelado(config)) return erro(res, 409, 'mes_fechado', 'Este mês está fechado: reabra o mês antes de mudar a etapa.');
  const cancelados = await docsCancelados([caso.cnpj]).catch(() => null);
  if (!cancelados) return erro(res, 502, 'londriconnect', 'Não foi possível consultar o LondriConnect agora. Tente de novo.');
  if (cancelados.has(caso.cnpj)) return erro(res, 409, 'ja_cancelado', 'Este cliente já está cancelado no LondriConnect: não há o que reter.');

  const quem = assinatura(sessao);
  const canc = await registrarMencaoCancelamento({
    doc: caso.cnpj,
    motivo: `Não aceitou a renovação ${rotuloMes(caso.mes)} (resposta por: ${canal}). Motivo: ${MOTIVOS[motivo]}.${comentario ? ` Comentário: ${comentario}` : ''}`,
    origem: 'interno',
    setor: 'Renovação',
    abertoPor: { nome: quem, email: 'renovacao@cs-hub' },
  });
  const agora = Date.now();
  const anterior = caso.painel?.recusa || {};
  const painel = { ...caso.painel, recusa: { ...anterior, motivo, canal, comentario: comentario || anterior.comentario || '', em: anterior.em || agora, por: quem, cancelamento: { id: canc.id, url: canc.url, em: agora } } };
  const motivoId = opcaoPorNome(m.opcoes.motivo, MOTIVOS[motivo])?.id;
  const nota = `${quem} (painel) mandou para Cancelamentos. Motivo: ${MOTIVOS[motivo]} (${canal}).${comentario ? `\nComentário: ${comentario}` : ''}\nCard em Cancelamentos: ${canc.url}`;
  if (mover) {
    await gravarCaso(caso, m, { painel, status: ETAPA.naoAceitou, config, extra: { cancelamentoUrl: canc.url, ...(motivoId ? { motivoId } : {}) }, autor: `${quem} (painel)`, comentario: nota });
  } else {
    await gravarCampo(caso.id, m.ids.painel, JSON.stringify(painel));
    if (motivoId && m.ids.motivo) await gravarCampo(caso.id, m.ids.motivo, motivoId);
    if (m.ids.cancelamento) await gravarCampo(caso.id, m.ids.cancelamento, canc.url);
    await criarComentario(caso.id, nota).catch(() => {});
  }
  return res.status(200).json({ ok: true, url: canc.url, existente: canc.existente, gerente: canc.gerente });
}

// ── Envio dos Aptos ao Forms do Financeiro ───────────────────────────────

/**
 * Um card por vez, em dois passos. Sem `resultado`: confere tudo, marca
 * "Enviando" e devolve os campos para a extensão preencher na aba de quem
 * clicou. Com `resultado`: a pessoa diz se a aba confirmou o envio.
 */
async function enviarForms(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const ctx = await carregarCaso(String(corpo.id || ''));
  if (!ctx?.caso) return erro(res, 404, 'nao_encontrado', 'Cliente não encontrado.');
  const { caso, m } = ctx;
  const config = await configDoMes(caso.mes, m);
  const autor = `${assinatura(sessao)} (envio ao Forms)`;
  const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  if (/^enviado/i.test(caso.forms || '') || caso.status !== ETAPA.apto) return erro(res, 409, 'ja_enviado', 'Este cliente não está mais na fila de envio. Atualize a página.');
  const emAndamento = /^(enviando|conferir)/i.test(caso.forms || '');

  if (corpo.resultado) {
    if (!emAndamento) return erro(res, 409, 'sem_envio', 'Este cliente ainda não foi enviado.');
    if (corpo.resultado === 'enviado') {
      await gravarCaso(caso, m, { status: ETAPA.enviado, config, extra: { forms: `Enviado ${quando}` }, autor, comentario: `Forms do Financeiro enviado pela extensão, confirmado em ${quando}.` });
    } else {
      await gravarCampo(caso.id, m.ids.forms, 'Não enviado');
    }
    return res.status(200).json({ ok: true });
  }

  // O lote pode ter chegado ao Forms sem a resposta voltar. Só o script sabe se foi.
  if (LOTE_SEM_RESPOSTA.test(caso.forms || '')) return erro(res, 409, 'lote', 'O último envio em lote deste cliente ficou sem resposta. Envie pelo lote, que não repete quem já foi.');
  if (emAndamento) return erro(res, 409, 'em_andamento', 'Este cliente já foi aberto no Forms. Confirme antes se o envio aconteceu.');
  const { colunas, ...resto } = colunasForms(caso, calculoDoCaso(caso, config));
  const falta = faltaParaEnviar({ colunas, ...resto });
  if (falta.length) return erro(res, 409, 'incompleto', `Falta: ${falta.join(', ')}.`);
  const cancelado = caso.painel?.cancelado || (await docsCancelados([caso.cnpj]).catch(() => new Set())).has(caso.cnpj);
  if (cancelado) return erro(res, 409, 'cancelado', 'Este cliente está cancelado no LondriConnect.');
  let forms;
  try {
    forms = await lerForms();
  } catch (e) {
    console.error(`[renovacao] forms: ${e?.message}`);
    return erro(res, 502, 'forms_indisponivel', 'O Forms do Financeiro não abriu. Nada foi enviado. Tente de novo.');
  }
  const mudou = divergencia(colunas, forms.opcoes);
  if (mudou) return erro(res, 409, 'forms_mudou', `Nada foi enviado: ${mudou}.`);
  await gravarCampo(caso.id, m.ids.forms, `Enviando ${quando}`);
  return res.status(200).json({ ok: true, url: `${FORM}/viewform`, campos: camposDoForms(colunas) });
}

const LOTE_SEM_RESPOSTA = /^lote/i;
const LOTE_FORMS = 5;

/**
 * Envia os cards escolhidos pelo script do Google, 5 por chamada. A tela chama
 * de novo com os que sobraram. `simular`: valida no script sem enviar nem gravar.
 */
async function loteForms(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  if (!loteDisponivel()) return erro(res, 409, 'nao_instalado', 'O envio em lote ainda não foi instalado.');
  const mes = String(corpo.mes || '');
  const ids = new Set((Array.isArray(corpo.ids) ? corpo.ids : []).slice(0, 500).map(String));
  if (!mesValido(mes) || !ids.size) return erro(res, 400, 'dados', 'Escolha ao menos um cliente.');
  const simular = corpo.simular === true;
  const { casos, configs, m } = await carregarLista();
  const config = configs[mes] || {};
  const escolhidos = casos.filter((c) => ids.has(c.id) && c.mes === mes && c.status === ETAPA.apto && !c.painel?.cancelado && !/^(enviado|enviando|conferir)/i.test(c.forms || ''));
  const cancelados = await docsCancelados(escolhidos.map((c) => c.cnpj)).catch(() => null);
  if (!cancelados) return erro(res, 502, 'londriconnect', 'Não foi possível conferir os cancelados no LondriConnect. Nada foi enviado.');

  const falhas = [];
  const fila = [];
  for (const caso of escolhidos) {
    const calc = calculoDoCaso(caso, config);
    const f = colunasForms(caso, calc);
    const falta = faltaParaEnviar(f);
    if (cancelados.has(caso.cnpj)) falhas.push({ id: caso.id, razao: caso.razao, erro: 'cancelado no LondriConnect' });
    else if (falta.length) falhas.push({ id: caso.id, razao: caso.razao, erro: `falta: ${falta.join(', ')}` });
    else fila.push({ caso, colunas: colunasDoLote(f.colunas, calc.linhas) });
  }
  const lote = fila.slice(0, simular ? 10 : LOTE_FORMS);
  // Cada envio grava umas 5 vezes no ClickUp; sem folga, a tela espera e chama de novo.
  if (!simular && lote.length && (cotaClickUp().restante ?? 100) - lote.length * 5 < COTA_RESERVADA) {
    return res.status(200).json({ ok: true, enviados: [], falhas: [], feitos: [], restantes: fila.length, esperarSegundos: esperaDaCota(cotaClickUp()) });
  }
  const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  if (!simular) for (const x of lote) await gravarCampo(x.caso.id, m.ids.forms, `Lote sem resposta ${quando}`);

  let respostas = new Map();
  if (lote.length) {
    try {
      respostas = await enviarLote(lote.map((x) => ({ id: x.caso.id, colunas: x.colunas })), simular);
    } catch (e) {
      if (!(e instanceof ErroLote)) throw e;
      if (e.nadaEnviado && !simular) for (const x of lote) await gravarCampo(x.caso.id, m.ids.forms, x.caso.forms || 'Não enviado');
      return erro(res, 502, 'script', `${e.message} ${e.nadaEnviado || simular ? 'Nada foi enviado neste lote.' : 'Pode clicar em enviar de novo: quem já foi não é repetido.'}`);
    }
  }
  const autor = `${assinatura(sessao)} (envio ao Forms em lote)`;
  const enviados = [];
  const ja = [];
  for (const { caso } of lote) {
    const r = respostas.get(caso.id) || { erro: 'sem resposta do script', duvida: true };
    if (r.ok) {
      (r.ja ? ja : enviados).push(caso.razao);
      if (!simular) {
        const em = r.ja || r.quando || quando;
        await gravarCaso(caso, m, { status: ETAPA.enviado, config, extra: { forms: `Enviado ${em}` }, autor, comentario: `Forms do Financeiro enviado em lote pelo painel em ${em}.` });
      }
    } else {
      falhas.push({ id: caso.id, razao: caso.razao, erro: r.duvida ? `${r.erro}. Confira com o Financeiro se chegou` : r.erro });
      if (!simular) await gravarCampo(caso.id, m.ids.forms, `${r.duvida ? 'Conferir' : 'Erro'}: ${texto(r.erro, 150)}`);
    }
  }
  return res.status(200).json({ ok: true, enviados, ja, falhas, feitos: [...lote.map((x) => x.caso.id), ...falhas.map((x) => x.id)], restantes: fila.length - lote.length });
}

async function atualizarBoletos(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const mes = String(corpo.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  const { casos, configs, m } = await carregarLista();
  const config = configs[mes] || {};
  // Mês fechado: confere só quem ficou sem pagar, e o que pagou conta no mês aberto.
  const recebeNo = congelado(config) ? mesQueRecebe(mes, configs) : null;
  const ateMes = recebeNo ? somarMeses(recebeNo, 1) : undefined;
  const todosDoMes = casos.filter((c) => c.mes === mes);
  const doMes = recebeNo ? pendentesDoFechado(todosDoMes) : todosDoMes;
  const jaFeitos = recebeNo ? todosDoMes.filter((c) => c.painel?.recebidoNo === recebeNo).length : 0;
  let porCliente;
  let outros;
  let cancelados;
  try {
    const alvo = conferiveis(doMes);
    [porCliente, cancelados] = await Promise.all([boletosDaRenovacao(mes, alvo.map((c) => c.painel.clienteId), ateMes), docsCancelados(alvo.map((c) => c.cnpj)).catch(() => null)]);
    const semBoleto = alvo.filter((c) => c.cnpj && !(porCliente.get(c.painel.clienteId) || []).some((b) => b.vencimento >= `${mes}-01`));
    outros = await boletosDeOutrosCadastros(mes, semBoleto.map((c) => ({ cnpj: c.cnpj, clienteId: c.painel.clienteId })), ateMes);
  } catch (e) {
    console.error(`[renovacao] boletos ${mes}: ${e?.message}`);
    return res.status(200).json({ ok: true, falhou: true });
  }
  const agora = Date.now();
  const { total: conferidos, resumo, mudancas } = planejarConferencia(doMes, porCliente, mes, config, agora, { outros, cancelados, recebeNo });
  const total = conferidos + jaFeitos;
  let recebidos = 0;
  const autor = `${assinatura(sessao)} (conferência de boletos)`;
  const lote = await gravarLoteBoletos(mudancas, async (x) => {
    const recebido = !!recebeNo && x.status === ETAPA.efetivado;
    await gravarCaso(x.caso, m, { painel: x.painel, status: x.status, config, extra: x.extra, autor, comentario: recebido ? `Pago depois do fechamento de ${rotuloMes(mes)}: conta em ${rotuloMes(recebeNo)}.` : '' });
    if (recebido) recebidos++;
  });
  const restantes = mudancas.length - lote.gravados;
  if (config.id) {
    const { id, conferencia, ...resto } = config;
    const novo = recebeNo
      ? { ...resto, ...(restantes ? {} : { reconferencia: { em: agora } }) }
      : restantes
      ? { ...resto, conferencia: { em: agora, feitos: total - restantes, total } }
      : { ...resto, ultimaConferencia: { em: agora, resumo } };
    if (!recebeNo || !restantes) await gravarCampo(id, m.ids.painel, JSON.stringify(novo)).catch((e) => console.error(`[renovacao] andamento ${mes}: ${e?.message}`));
  }
  return res.status(200).json({ ok: true, falhou: false, total, feitos: total - restantes, restantes, falhas: lote.falhas, esperarSegundos: restantes ? lote.esperar : 0, resumo, ...(recebeNo ? { recebidos, recebeNo: rotuloMes(recebeNo) } : {}) });
}

// ── Renegociações lançadas no Forms por outros consultores ───────────────

async function listarLancamentos(req, res) {
  const mes = String(req.query?.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  if (!loteDisponivel()) return erro(res, 409, 'nao_instalado', 'O script do Google ainda não foi instalado.');
  const [{ casos, configs }, respostas] = await Promise.all([carregarLista(), lerLancamentos(desdeQuando(mes)).catch((e) => e)]);
  if (respostas instanceof ErroLote) return erro(res, 502, 'script', respostas.message);
  if (respostas instanceof Error) throw respostas;
  const config = configs[mes] || {};
  const fechado = mesFechado(mes, config);
  if (fechado && !congelado(config)) return erro(res, 409, 'mes_fechado', 'Este mês já foi fechado.');
  const alvo = casos.filter((c) => c.mes === mes && c.status !== ETAPA.naoAceitou && !(fechado && c.status === ETAPA.efetivado)).map((c) => projetar(c, config));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ mes, em: Date.now(), ...cruzarLancamentos(alvo, respostas, mes) });
}

// ── Lista para o e-mail (quem não respondeu) ─────────────────────────────

async function listaEmail(req, res) {
  const mes = String(req.query?.mes || '');
  if (!mesValido(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
  const { casos, configs } = await carregarLista();
  const config = configs[mes] || {};
  const dias = config.lote?.diasEmail || 5;
  const limite = Date.now() - dias * 86400000;
  const alvo = casos.filter((c) => c.mes === mes && ((c.status === ETAPA.whatsapp && (c.etapaDesde || 0) < limite)
    || (c.status === ETAPA.pronto && !contatosComWhats(c).length) || c.status === ETAPA.email));
  const linhas = alvo.map((c) => {
    const calc = calculoDoCaso(c, config);
    return {
      id: c.id, razao: c.razao,
      plano: calc.linhas.filter((l) => !l.usuario).map((l) => l.produto || l.nome).join(' + '),
      nova: calc.final.nova,
      email: emailsDoCaso(c)[0]?.email || '',
      etapa: c.status,
      envio: c.painel?.email || null,
    };
  });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ linhas, dias, remetente: config.lote?.emailNome || NOME_REMETENTE_PADRAO });
}

const VALIDADE_MINIMA_MS = 15 * 86400000; // do link que já existe, para reaproveitar
const LINK_DURA_MS = 45 * 86400000;

async function enviarEmail(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarOuErro(res, corpo.id);
  if (!r) return undefined;
  const { caso, m } = r;
  const emails = emailsDoCaso(caso);
  const pedido = corpo.para ? emailValido(corpo.para) : emails[0]?.email;
  const destino = emails.find((e) => e.email === pedido);
  if (!destino) return erro(res, 400, 'sem_email', 'O card não tem um contato com esse e-mail. Cadastre na aba Contatos.');
  if (!ETAPAS_SEM_RESPOSTA.has(caso.status)) return erro(res, 409, 'ja_respondeu', 'Este cliente já respondeu ou saiu do fluxo.');
  const anterior = caso.painel?.email || null;
  if (anterior?.em && Date.now() - anterior.em < 86400000 && corpo.reenviar !== true) {
    return erro(res, 409, 'email_recente', 'Este cliente já recebeu o e-mail nas últimas 24 horas.');
  }
  const modelo = modeloEmail(caso, destino.nome);
  const assunto = texto(corpo.assunto, 180) || modelo.assunto;
  const mensagem = texto(corpo.mensagem, 6000) || modelo.mensagem;
  const config = await configDoMes(caso.mes, m);
  try {
    const conta = await contaDeEnvio(sessao.nome);
    // Reaproveita o link do WhatsApp, para ele continuar valendo.
    let em = Number(caso.painel?.linkEmitidoEm) || 0;
    if (!em || Date.now() - em > LINK_DURA_MS - VALIDADE_MINIMA_MS) em = Date.now();
    const autor = assinatura(sessao);
    const painel = comComunicacao({
      ...caso.painel, linkEmitidoEm: em,
      email: { em: Date.now(), para: destino.email, por: autor, envios: (anterior?.envios || 0) + 1, abriuEm: anterior?.abriuEm || null, clicouEm: anterior?.clicouEm || null },
    }, { canal: 'email', tipo: 'renovacao', para: destino.email, por: autor });
    // Registra ANTES de enviar: o link já abre quando o cliente recebe, e uma
    // falha do ClickUp depois do envio não faz o e-mail sair duas vezes.
    await gravarCampo(caso.id, m.ids.painel, JSON.stringify(painel));
    try {
      await enviarPeloGmail(conta.accessToken, montarEmail({
        nomeRemetente: config.lote?.emailNome || NOME_REMETENTE_PADRAO,
        de: config.lote?.emailDe || conta.email,
        para: destino.email, assunto, mensagem,
        link: linkDoEmail(caso.id, em), pixel: urlDaAbertura(caso.id, em),
      }));
    } catch (e) {
      await gravarCampo(caso.id, m.ids.painel, JSON.stringify(caso.painel || {})).catch(() => {});
      throw e;
    }
    const gravado = { ...caso, painel };
    const atualizado = await gravarCaso(gravado, m, {
      status: ETAPA.email, config, autor: `${autor} (painel)`,
      comentario: `${autor} (painel) enviou o e-mail de renovação para ${destino.email}.`,
    }).catch((e) => {
      console.error(`[renovacao] e-mail enviado, etapa não gravada ${caso.id}: ${e?.name} ${e?.status || ''}`);
      return gravado;
    });
    return res.status(200).json({ ok: true, caso: projetar(atualizado, config) });
  } catch (e) {
    if (e instanceof ErroEmailRenovacao) return erro(res, e.status, e.codigo, e.message);
    throw e;
  }
}

// ── Sino ─────────────────────────────────────────────────────────────────

async function notificacoes(res, sessao) {
  const { casos } = await carregarLista();
  const eventos = await eventosDosCasos('renovacoes', casos, { quemSou: sessao.nome });
  for (const c of casos) {
    if (c.status === ETAPA.proposta && c.painel?.proposta?.valor && !c.painel?.contra) {
      eventos.push({ id: `p${c.id}-${c.painel.proposta.em}`, casoId: c.id, razao: c.razao, gerente: c.gerente, tipo: 'proposta', aba: 'proposta', titulo: 'Proposta do cliente esperando você', texto: `Propôs ${brl(c.painel.proposta.valor)}`, data: c.painel.proposta.em || c.atualizadoEm });
    }
  }
  eventos.sort((a, b) => b.data - a.data);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ eventos: eventos.slice(0, 80), janelaDias: JANELA_DIAS });
}

/** Ponto de entrada, chamado por api/clickup.js depois de exigirSessao. */
export async function tratarPainelRenovacao(req, res, sessao, acao) {
  if (sessao.nivel !== 'gestao') return erro(res, 403, 'nivel_nao_permitido', 'O Painel de Renovações é da gestão.');
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  if (get && acao === 'renovacoes') return listar(req, res);
  if (post && acao === 'iniciar-validacao-renovacao') return iniciarValidacao(req, res);
  if (post && acao === 'config-renovacao') return salvarConfig(req, res, sessao);
  if (post && acao === 'incluir-suspeito-renovacao') return incluirSuspeito(req, res);
  if (get && acao === 'obter-renovacao') return obter(req, res);
  if (post && acao === 'salvar-renovacao') return salvar(req, res, sessao);
  if (post && acao === 'atualizar-itens-renovacao') return atualizarItens(req, res);
  if (post && acao === 'link-renovacao') return gerarLink(req, res);
  if (post && acao === 'whatsapp-renovacao') return whatsapp(req, res, sessao);
  if (post && acao === 'disparar-lote-renovacao') return lote(req, res, sessao);
  if (post && acao === 'responder-proposta-renovacao') return responderProposta(req, res, sessao);
  if (post && acao === 'contatos-os-renovacao') return contatosOs(req, res);
  if (post && acao === 'enviar-email-renovacao') return enviarEmail(req, res, sessao);
  if (post && acao === 'atualizar-boletos-renovacao') return atualizarBoletos(req, res, sessao);
  if (post && acao === 'enviar-forms-renovacao') return enviarForms(req, res, sessao);
  if (post && acao === 'lote-forms-renovacao') return loteForms(req, res, sessao);
  if (post && acao === 'cancelados-renovacao') return moverCancelados(req, res, sessao);
  if (post && acao === 'recusa-renovacao') return registrarRecusa(req, res, sessao);
  if (get && acao === 'lancamentos-renovacao') return listarLancamentos(req, res);
  if (get && acao === 'email-renovacao') return listaEmail(req, res);
  if (get && acao === 'notificacoes-renovacao') return notificacoes(res, sessao);
  if (post && acao === 'previa-renovacao') return previa(req, res);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
}

export const _interno = { projetar, gruposDoMes, estadoDoMes, limparEscolha, limparContatos, situacaoBoleto, ETAPAS_SEM_RESPOSTA, NOMES_CAMPOS };
