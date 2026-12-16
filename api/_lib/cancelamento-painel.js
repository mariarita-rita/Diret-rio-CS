// Painel de Cancelamentos (cancelamentos.html) — ações chamadas por
// api/clickup.js (mesma sessão do CS Hub, sem função nova na Vercel).
//
//   GET  ?action=cancelamentos                 -> { casos, meta }
//   GET  ?action=obter-cancelamento&id=        -> { caso, descricao, comentarios }
//   POST ?action=salvar-cancelamento           { id, status?, campos: { chave: valor } }
//   POST ?action=comentar-cancelamento         { id, texto }
//   GET  ?action=previa-backup-cancelamento&id= -> { permite, plano, email, versao, nrSerie, ... }
//   POST ?action=solicitar-backup-cancelamento { id, texto, backupAte, email?, versao?, nrSerie? }
//
// Permissões (decididas AQUI, não na tela):
//   gestao -> todos os casos, pode trocar o gerente;
//   csm    -> só casos cujo "Gerente de contas" é ele;
//   demais -> sem acesso (barrado em api/clickup.js antes de chegar aqui).
// Os gerentes não têm acesso à lista no ClickUp: tudo passa pela chave do servidor.

import { erro, lerCorpo, texto, taskIdValido, ErroCorpo } from './http.js';
import { pertenceAoCsm } from './auth.js';
import {
  CF_CANCELAMENTO as CF,
  LISTA_CANCELAMENTOS,
  atribuirSePossivel,
  atualizarTask,
  cfVal,
  cfOpcaoId,
  criarComentario,
  criarTaskAnaliseIssue,
  gravarCampo,
  limparCampo,
  listarCancelamentos,
  listarComentarios,
  metaListaCancelamentos,
  obterTaskComMarkdown,
} from './clickup.js';
import { planoPermiteBackup, opcaoGerente, usuarioGerente, camposCobranca, valorDosServicos } from './cancelamento.js';
import { gerarLinkConfirmacao } from './confirmacao-cancelamento.js';
import { dadosClientePorDocumento } from './londriconnect.js';

export const ACOES_PAINEL_CANCELAMENTO = new Set([
  'cancelamentos', 'obter-cancelamento', 'salvar-cancelamento', 'comentar-cancelamento',
  'previa-backup-cancelamento', 'solicitar-backup-cancelamento',
  'gerar-confirmacao-cancelamento', 'pedir-atualizacao-os',
]);
const NIVEIS_PAINEL = new Set(['gestao', 'csm']);

const BACKUP_OPCAO = {
  naoSeAplica: '1a6fb5c0-fa34-4adc-b300-36f7bad6ef64',
  pendente: '9ab6d423-2f5d-45fe-99c1-4ffd20936ba1',
  solicitado: 'd7f762bb-4fa2-404f-a761-13c15bfe5c7d',
  enviado: 'a6f840a6-4775-4c33-84d2-757ce1bb227d',
};
const MOTIVO_LIDERANCA = 'b7f5acf9-a45b-4ade-b8bd-deb60b2c4d5c';

// Análises - ISSUE (pedido de backup ao time técnico -> Jira).
const ISSUE = {
  CLIENTE: 'ba361d20-8b15-41fa-9b13-228a3a9c2be0',
  CNPJ: '1e819aec-0121-44c2-8a92-302c2f0e4450',
  ID_NUCLEO: '6126a50b-7afb-40fd-8654-26a687f34258',
  PRODUTO: 'eeb99eea-c75e-49f3-b735-1877b6b2c79f',
  PRODUTO_GESTOR: '9a43cab4-e13d-45b7-8319-2f2333354c9a',
  AMBIENTE: '9c32558a-a7c2-4792-8969-80a151c837a0',
  AMBIENTE_NUVEM: '3cc07d49-41ab-48e1-8a14-bbc109b219dc',
  TIPO: '033ba41b-87d4-4a72-b315-8e3c07be9d3e',
  TIPO_TAREFA: '0a7b6d41-b1d7-45ae-94d6-c64600c55224',
  ORIGEM: '3b57994d-bc18-477c-96d6-60c610c10ba8',
  ORIGEM_CS: 'a94a8271-8cc3-44cb-8bdf-c93e1ee742f1',
  URGENCIA: '4504a7ba-1e18-4973-b95f-1c230be0eafe',
  URGENCIA_NORMAL: '400f9ece-bdac-4420-b972-ef399bebfdd5',
  EMAIL: 'fff670ed-0523-4b57-aaf6-0158996093ca',
  VERSAO: '1361f92c-6766-4287-840c-8fb06e0c5d3b',
  NR_SERIE: '8a4270c4-4cae-4407-ba17-6ee8b71bc87f',
};
// Só neste status a automação da lista cria a issue no Jira.
const STATUS_AGUARDANDO_JIRA = 'aguardando jira';

export const TEXTO_PADRAO_BACKUP = 'Cliente solicita backup, pois solicitou o cancelamento do contrato.';
const AVISO_PLANO_LOCAL =
  'O backup pelo fluxo de cancelamento é só para Gestor em plano nuvem (NFe, Básico, Intermediário ou Avançado Cloud). ' +
  'Em plano local o backup é responsabilidade do cliente (consta no termo de ciência). ' +
  'Confira o plano do cliente: se o campo Plano Gestor estiver errado, corrija primeiro e depois solicite.';

/**
 * Campos que o painel pode gravar. Lista FECHADA: qualquer outro campo do card
 * (dados do formulário, enriquecimento) é só leitura no painel.
 */
const EDITAVEIS = {
  acaoRetencao: { id: CF.ACAO_RETENCAO, tipo: 'opcao' },
  novoValor: { id: CF.NOVO_VALOR, tipo: 'valor' },
  formFinanceiro: { id: CF.FORM_FINANCEIRO, tipo: 'bool' },
  primeiroContato: { id: CF.PRIMEIRO_CONTATO, tipo: 'data' },
  backup: { id: CF.BACKUP, tipo: 'opcao' },
  planoGestor: { id: CF.PLANO_GESTOR, tipo: 'opcao' },
  naoCobrarMulta: { id: CF.NAO_COBRAR_MULTA, tipo: 'bool' },
  motivoIsencao: { id: CF.MOTIVO_ISENCAO, tipo: 'opcao' },
  justificativaIsencao: { id: CF.JUSTIFICATIVA_ISENCAO, tipo: 'texto' },
  nivelRisco: { id: CF.NIVEL_RISCO, tipo: 'opcao' },
  gerente: { id: CF.GERENTE, tipo: 'opcao', soGestao: true },
  // Pedido pela extensão + confirmação do cliente
  fator: { id: CF.FATOR, tipo: 'opcao' },
  detalhe: { id: CF.DETALHE, tipo: 'texto' },
  servicos: { id: CF.SERVICOS, tipo: 'rotulos' },
  valorServicos: { id: CF.VALOR_SERVICOS, tipo: 'valor' },
  dataConsiderada: { id: CF.DATA_CONSIDERADA, tipo: 'data' },
};
/** Mudanças que pedem novo cálculo de boleto/multa. */
const AFETAM_COBRANCA = new Set(['dataConsiderada', 'valorServicos', 'servicos']);

// ── Metadados (etapas e opções), em cache curto ──────────────────────────

let metaCache = null;
const META_TTL_MS = 10 * 60 * 1000;

async function meta() {
  if (metaCache && Date.now() - metaCache.em < META_TTL_MS) return metaCache.valor;
  const { statuses, campos } = await metaListaCancelamentos();
  const opcoes = {};
  for (const [chave, def] of Object.entries(EDITAVEIS)) {
    if (def.tipo !== 'opcao' && def.tipo !== 'rotulos') continue;
    const f = campos.find((c) => c.id === def.id);
    opcoes[chave] = (f?.type_config?.options || []).map((o) => ({ id: o.id, nome: o.name || o.label, cor: o.color || null }));
  }
  const valor = {
    etapas: statuses
      .slice()
      .sort((a, b) => (a.orderindex ?? 0) - (b.orderindex ?? 0))
      .map((s) => ({ nome: s.status, cor: s.color, tipo: s.type })),
    opcoes,
    textoPadraoBackup: TEXTO_PADRAO_BACKUP,
    avisoPlanoLocal: AVISO_PLANO_LOCAL,
    motivoLiderancaId: MOTIVO_LIDERANCA,
  };
  metaCache = { em: Date.now(), valor };
  return valor;
}

// ── Leitura de um card ───────────────────────────────────────────────────

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

function razaoDoNome(nome) {
  return String(nome || '').split(' — ')[0].trim();
}

/** Ids das opções marcadas num campo de rótulos. */
function rotulosIds(t, id) {
  const f = (t.custom_fields || []).find((c) => c.id === id);
  return Array.isArray(f?.value) ? f.value.map((x) => (typeof x === 'object' && x ? x.id : x)).filter(Boolean) : [];
}

/** Projeção de um card para o painel. Telefone e e-mail só vão porque o gerente precisa ligar. */
function mapCaso(t) {
  const v = (id) => cfVal(t, id);
  const tags = (t.tags || []).map((x) => x.name);
  const plano = v(CF.PLANO_GESTOR);
  return {
    id: t.id,
    url: t.url || `https://app.clickup.com/t/${t.id}`,
    nome: t.name,
    razao: razaoDoNome(t.name),
    status: String(t.status?.status || '').toLowerCase(),
    criadoEm: num(t.date_created),
    atualizadoEm: num(t.date_updated),
    fechadoEm: num(t.date_closed) || num(t.date_done),
    tags,
    analisado: tags.some((x) => /^analisado/i.test(x)),

    cnpj: v(CF.CNPJ),
    idNucleo: num(v(CF.ID_NUCLEO)),
    solicitante: v(CF.SOLICITANTE),
    email: v(CF.EMAIL),
    telefone: v(CF.TELEFONE),
    horario: v(CF.HORARIO),
    responsavel: v(CF.RESPONSAVEL),
    servicos: v(CF.SERVICOS) || [],
    outroCnpj: v(CF.OUTRO_CNPJ),
    outrosCnpjs: v(CF.OUTROS_CNPJS),
    fator: v(CF.FATOR),
    dataBaixa: num(v(CF.DATA_BAIXA)),
    detalhe: v(CF.DETALHE),
    continuar: v(CF.CONTINUAR),
    aceite: num(v(CF.ACEITE)),
    origem: v(CF.ORIGEM),

    situacaoNucleo: v(CF.SITUACAO_NUCLEO),
    aplicativos: v(CF.APLICATIVOS),
    mensalidade: num(v(CF.MENSALIDADE)),
    clienteDesde: num(v(CF.CLIENTE_DESDE)),
    cidadeUf: v(CF.CIDADE_UF),
    gerente: v(CF.GERENTE),
    gerenteId: cfOpcaoId(t, CF.GERENTE),
    carteiraUrl: v(CF.CARTEIRA_URL),

    nivelRisco: v(CF.NIVEL_RISCO),
    nivelRiscoId: cfOpcaoId(t, CF.NIVEL_RISCO),
    sinalRisco: v(CF.SINAL_RISCO),

    acaoRetencao: v(CF.ACAO_RETENCAO),
    acaoRetencaoId: cfOpcaoId(t, CF.ACAO_RETENCAO),
    novoValor: num(v(CF.NOVO_VALOR)),
    formFinanceiro: !!v(CF.FORM_FINANCEIRO),
    primeiroContato: num(v(CF.PRIMEIRO_CONTATO)),

    backup: v(CF.BACKUP),
    backupId: cfOpcaoId(t, CF.BACKUP),
    planoGestor: plano,
    planoGestorId: cfOpcaoId(t, CF.PLANO_GESTOR),
    permiteBackup: planoPermiteBackup(plano),

    contratoInicio: num(v(CF.CONTRATO_INICIO)),
    contratoFim: num(v(CF.CONTRATO_FIM)),
    multaEstimada: num(v(CF.MULTA_ESTIMADA)),
    boletoVenc: num(v(CF.BOLETO_VENC)),
    boletoSituacao: v(CF.BOLETO_SITUACAO),
    boletoValor: num(v(CF.BOLETO_VALOR)),
    sugestaoCobranca: v(CF.SUGESTAO_COBRANCA),
    naoCobrarMulta: !!v(CF.NAO_COBRAR_MULTA),
    motivoIsencao: v(CF.MOTIVO_ISENCAO),
    motivoIsencaoId: cfOpcaoId(t, CF.MOTIVO_ISENCAO),
    justificativaIsencao: v(CF.JUSTIFICATIVA_ISENCAO),

    etapaDesde: num(v(CF.ETAPA_DESDE)),
    osSincronizadoAte: num(v(CF.OS_SINCRONIZADO_ATE)),
    osUltimaInteracaoTime: num(v(CF.OS_ULTIMA_INTERACAO_TIME)),
    osUltimoContatoCliente: num(v(CF.OS_ULTIMO_CONTATO_CLIENTE)),
    osAtualizacaoPedida: !!v(CF.OS_ATUALIZACAO_PEDIDA),

    fatorId: cfOpcaoId(t, CF.FATOR),
    servicosIds: rotulosIds(t, CF.SERVICOS),
    dataMencao: num(v(CF.DATA_MENCAO)),
    dataConsiderada: num(v(CF.DATA_CONSIDERADA)),
    valorServicos: num(v(CF.VALOR_SERVICOS)),
    confirmacao: v(CF.CONFIRMACAO),
    confirmacaoEnviada: num(v(CF.CONFIRMACAO_ENVIADA)),
    confirmacaoRespondida: num(v(CF.CONFIRMACAO_RESPONDIDA)),
    abertoPor: v(CF.ABERTO_POR),
    huggyUrl: v(CF.HUGGY_ATENDIMENTO),
  };
}

// ── Acompanhamento real (Londrisoft OS) ──────────────────────────────────
//
// A rotina diária do Claude lê o Londrisoft OS e grava nos campos "OS - ..."
// a última ligação/mensagem/reunião do time e até quando já sincronizou.
// Aqui só se compara datas; o alerta sai igual na lista e no detalhe.

const DIA_MS = 86400000;
const STATUS_ENCERRADOS = new Set(['retido', 'cancelado']);
/** Etapas em que o gerente diz estar falando com o cliente. */
export const ETAPAS_DE_CONTATO = new Set(['em contato', 'em acompanhamento', 'em negociação']);
/** Dias sem interação do time até virar "sem acompanhamento real". */
export const LIMITE_SEM_ACOMPANHAMENTO = {
  'pedido de cancelamento': 2,
  'em contato': 3,
  'em negociação': 3,
  'em acompanhamento': 7,
  'cliente em risco': 7,
};
/** Interação até 2 dias antes da mudança de etapa ainda conta para ela. */
const TOLERANCIA_ANTES_DA_ETAPA_MS = 2 * DIA_MS;
/** Depois de mudar a etapa, o gerente tem 1 dia antes do alerta. */
const CARENCIA_ETAPA_MS = DIA_MS;

function diaMes(ms) {
  const d = new Date(ms - 3 * 3600000);
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * { alerta: {codigo, nivel, texto} | null, clienteProcurou: ms | null, sincronizado: bool }
 * nivel: "alto" (etapa sem registro) ou "medio" (sem acompanhamento real).
 */
export function avaliarAcompanhamento(c, agora = Date.now()) {
  const r = { alerta: null, clienteProcurou: null, sincronizado: !!c.osSincronizadoAte };
  if (STATUS_ENCERRADOS.has(c.status) || !c.osSincronizadoAte) return r;
  const sinc = c.osSincronizadoAte;
  const ultTime = c.osUltimaInteracaoTime || 0;
  const desde = c.etapaDesde || c.criadoEm || 0;

  if (c.osUltimoContatoCliente && c.osUltimoContatoCliente > ultTime) r.clienteProcurou = c.osUltimoContatoCliente;

  if (ETAPAS_DE_CONTATO.has(c.status) && desde && sinc >= desde && agora - desde >= CARENCIA_ETAPA_MS &&
      ultTime < desde - TOLERANCIA_ANTES_DA_ETAPA_MS) {
    r.alerta = {
      codigo: 'etapa_sem_registro',
      nivel: 'alto',
      texto: `Em "${c.status}" desde ${diaMes(desde)}, mas sem ligação, mensagem ou reunião do time registrada no Londrisoft OS.`,
    };
    return r;
  }

  const limite = LIMITE_SEM_ACOMPANHAMENTO[c.status];
  if (limite) {
    const ref = Math.max(ultTime, c.criadoEm || 0);
    const dias = Math.floor((agora - ref) / DIA_MS);
    if (ref && dias > limite) {
      r.alerta = {
        codigo: 'sem_acompanhamento',
        nivel: 'medio',
        dias,
        texto: ultTime
          ? `Sem interação do time com o cliente há ${dias} dias (última em ${diaMes(ultTime)}, Londrisoft OS).`
          : `Nenhuma interação do time com o cliente desde a abertura do caso (${dias} dias, Londrisoft OS).`,
      };
    }
  }
  return r;
}


function comAcompanhamento(caso, agora = Date.now()) {
  return { ...caso, acompanhamento: avaliarAcompanhamento(caso, agora) };
}

function podeVer(sessao, caso) {
  if (sessao.nivel === 'gestao') return true;
  if (sessao.nivel === 'csm') return !!caso.gerente && pertenceAoCsm(caso.gerente, sessao.csm);
  return false;
}

/** Lê o card e confere a permissão. Devolve { task, caso } ou já responde o erro. */
async function carregarComPermissao(res, sessao, id) {
  if (!taskIdValido(id)) {
    erro(res, 400, 'id_invalido', 'Card inválido.');
    return null;
  }
  const task = await obterTaskComMarkdown(id);
  // Card de outra lista nunca passa por aqui, mesmo com id válido.
  if (!task || String(task.list?.id) !== LISTA_CANCELAMENTOS) {
    erro(res, 404, 'nao_encontrado', 'Card não encontrado.');
    return null;
  }
  const caso = mapCaso(task);
  if (!podeVer(sessao, caso)) {
    erro(res, 403, 'sem_permissao', 'Este caso não é da sua carteira.');
    return null;
  }
  return { task, caso };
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

/** Nome de quem está usando o painel, para os comentários (a chave do ClickUp é uma só). */
function assinatura(sessao) {
  return texto(sessao.nome, 60) || (sessao.nivel === 'gestao' ? 'Gestão' : 'Painel');
}

// ── Ações ────────────────────────────────────────────────────────────────

async function listar(res, sessao) {
  const [tasks, m] = await Promise.all([listarCancelamentos(), meta()]);
  const agora = Date.now();
  const casos = tasks.map(mapCaso).filter((c) => podeVer(sessao, c)).map((c) => comAcompanhamento(c, agora));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ casos, meta: m, sessao: { nivel: sessao.nivel, csm: sessao.csm, nome: sessao.nome } });
}

async function obter(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  const comentarios = (await listarComentarios(r.task.id).catch(() => []))
    .map((c) => ({
      id: c.id,
      texto: String(c.comment_text || ''),
      autor: c.user?.username || '',
      data: num(c.date),
    }))
    .sort((a, b) => (b.data || 0) - (a.data || 0));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    caso: comAcompanhamento(r.caso),
    descricao: String(r.task.markdown_description || r.task.description || ''),
    comentarios,
  });
}

/** Converte o valor vindo do navegador para o formato do campo. `undefined` = inválido. */
function converter(def, valor, opcoesValidas) {
  if (valor === null || valor === '') return null;
  if (def.tipo === 'opcao') return opcoesValidas.some((o) => o.id === valor) ? valor : undefined;
  if (def.tipo === 'bool') return valor === true || valor === false ? valor : undefined;
  if (def.tipo === 'valor') {
    const n = Number(valor);
    return Number.isFinite(n) && n >= 0 && n < 10_000_000 ? Math.round(n * 100) / 100 : undefined;
  }
  if (def.tipo === 'data') {
    const n = Number(valor);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  if (def.tipo === 'texto') return texto(valor, 2000) || null;
  if (def.tipo === 'rotulos') {
    if (!Array.isArray(valor) || valor.length > 20) return undefined;
    return valor.every((x) => opcoesValidas.some((o) => o.id === x)) ? [...new Set(valor)] : undefined;
  }
  return undefined;
}

async function salvar(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  const { caso } = r;
  const m = await meta();

  // 1) Valida tudo antes de gravar qualquer coisa.
  const mudancas = [];
  const pedidos = corpo.campos && typeof corpo.campos === 'object' ? corpo.campos : {};
  for (const [chave, valor] of Object.entries(pedidos)) {
    const def = EDITAVEIS[chave];
    if (!def) return erro(res, 400, 'campo_invalido', 'Campo não editável pelo painel.');
    if (def.soGestao && sessao.nivel !== 'gestao') {
      return erro(res, 403, 'sem_permissao', 'Só a gestão pode trocar o gerente de contas.');
    }
    const v = converter(def, valor, m.opcoes[chave] || []);
    if (v === undefined) return erro(res, 400, 'valor_invalido', 'Valor inválido para o campo.');
    mudancas.push({ chave, def, valor: v });
  }

  let status = null;
  if (corpo.status !== undefined && corpo.status !== null && corpo.status !== '') {
    status = String(corpo.status).toLowerCase();
    if (!m.etapas.some((e) => e.nome === status)) return erro(res, 400, 'etapa_invalida', 'Etapa inválida.');
  }

  // Estado final (atual + mudanças) para as regras que cruzam campos.
  const final = { ...caso };
  for (const x of mudancas) {
    if (x.def.tipo === 'opcao') final[`${x.chave}Id`] = x.valor;
    else if (x.def.tipo === 'rotulos') { final.servicosNovos = x.valor || []; final.servicos = x.valor || []; }
    else final[x.chave] = x.valor;
  }
  if (final.naoCobrarMulta) {
    if (!final.motivoIsencaoId) {
      return erro(res, 400, 'motivo_isencao', 'Informe o motivo da isenção da multa.');
    }
    if (final.motivoIsencaoId === MOTIVO_LIDERANCA && !String(final.justificativaIsencao || '').trim()) {
      return erro(res, 400, 'justificativa_isencao', 'Para "Autorizado pela liderança", descreva a situação e quem autorizou.');
    }
  }
  if (pedidos.backup !== undefined) {
    const vaiPara = mudancas.find((x) => x.chave === 'backup')?.valor;
    if ((vaiPara === BACKUP_OPCAO.solicitado || vaiPara === BACKUP_OPCAO.pendente) &&
        !planoPermiteBackup(rotuloOpcao(m, 'planoGestor', final.planoGestorId))) {
      return erro(res, 409, 'plano_sem_backup', AVISO_PLANO_LOCAL);
    }
  }

  // 2) Regras automáticas das etapas.
  const agora = Date.now();
  if (status === 'em contato' && !final.primeiroContato && !mudancas.some((x) => x.chave === 'primeiroContato')) {
    mudancas.push({ chave: 'primeiroContato', def: EDITAVEIS.primeiroContato, valor: agora });
  }
  const cancelamentoConfirmado = status === 'inativação financeira' || status === 'cancelado';
  if (cancelamentoConfirmado && !final.backupId && !mudancas.some((x) => x.chave === 'backup')) {
    const permite = planoPermiteBackup(rotuloOpcao(m, 'planoGestor', final.planoGestorId));
    mudancas.push({
      chave: 'backup',
      def: EDITAVEIS.backup,
      valor: permite ? BACKUP_OPCAO.pendente : BACKUP_OPCAO.naoSeAplica,
    });
  }

  // 3) Grava.
  for (const x of mudancas) {
    if (x.valor === null || (x.def.tipo === 'rotulos' && !x.valor.length)) await limparCampo(caso.id, x.def.id);
    else await gravarCampo(caso.id, x.def.id, x.valor, x.def.tipo === 'data' ? { value_options: { time: true } } : {});
  }
  if (status && status !== caso.status) {
    await atualizarTask(caso.id, { status });
    await gravarCampo(caso.id, CF.ETAPA_DESDE, agora, { value_options: { time: true } }).catch(() => {});
  }
  const troca = mudancas.find((x) => x.chave === 'gerente');
  if (troca && troca.valor) {
    const novoUser = usuarioGerente(rotuloOpcao(m, 'gerente', troca.valor));
    if (novoUser) {
      const antigos = (r.task.assignees || []).map((a) => a.id).filter((idU) => idU !== novoUser);
      await atribuirSePossivel(caso.id, [novoUser], antigos);
    }
  }

  if (status && status !== caso.status) {
    await criarComentario(caso.id, `${assinatura(sessao)} (painel) moveu o caso de "${caso.status}" para "${status}".`).catch(() => {});
  }
  if (mudancas.some((x) => AFETAM_COBRANCA.has(x.chave))) {
    await recalcularCobranca(caso, final, mudancas, sessao, m).catch((e) => {
      console.error(`[painel-cancelamento] recálculo falhou em ${caso.id}: ${e?.name} ${e?.message}`);
    });
  }

  const atualizado = await obterTaskComMarkdown(caso.id);
  return res.status(200).json({ ok: true, caso: comAcompanhamento(mapCaso(atualizado)) });
}

const dataBrMs = (ms) => new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

/**
 * Data do pedido, valor ou serviços mudaram: recalcula boleto, multa e
 * sugestão com dados frescos do LondriConnect. Serviços mudaram e o valor não
 * foi digitado junto -> o valor volta a ser lido do boleto.
 */
async function recalcularCobranca(caso, final, mudancas, sessao, m) {
  const doc = String(caso.cnpj || '').replace(/\D/g, '');
  const info = doc ? await dadosClientePorDocumento(doc) : null;
  const notas = [];
  const mudou = (k) => mudancas.find((x) => x.chave === k);

  let valor = final.valorServicos;
  let fonte = 'manual';
  if (mudou('servicos') && !mudou('valorServicos') && info) {
    const nomes = rotulosNomes(m, final);
    const v = valorDosServicos({ boletos: info.boletos, servicos: nomes, mensalidade: caso.mensalidade || 0 });
    valor = v.valor;
    fonte = v.fonte;
    if (valor > 0) await gravarCampo(caso.id, CF.VALOR_SERVICOS, valor);
    notas.push(`serviços alterados (${nomes.join(', ') || 'nenhum'}); valor dos serviços recalculado: R$ ${Number(valor || 0).toFixed(2).replace('.', ',')}`);
  }
  if (mudou('valorServicos')) notas.push(`valor dos serviços cancelados: ${valor === null ? 'apagado' : `R$ ${Number(valor).toFixed(2).replace('.', ',')}`}`);
  const dataPedido = final.dataConsiderada || caso.dataMencao || caso.criadoEm || Date.now();
  if (mudou('dataConsiderada')) notas.push(`data considerada do pedido: ${final.dataConsiderada ? dataBrMs(final.dataConsiderada) : 'apagada (volta a ser a data da confirmação)'}`);

  if (info) {
    const base = valor || caso.mensalidade || 0;
    for (const c of camposCobranca(info, { agoraMs: dataPedido, mensalidade: base, fonteValor: valor ? fonte : 'mensalidade' })) {
      await gravarCampo(caso.id, c.id, c.value).catch(() => {});
    }
  }
  await criarComentario(caso.id, `${assinatura(sessao)} (painel) alterou: ${notas.join('; ')}. Boleto e multa recalculados com a data ${dataBrMs(dataPedido)}.`).catch(() => {});
}

function rotulosNomes(m, final) {
  const ids = final.servicosNovos || final.servicosIds || [];
  return ids.map((id) => (m.opcoes.servicos || []).find((o) => o.id === id)?.nome).filter(Boolean);
}

function rotuloOpcao(m, chave, idOpcao) {
  return (m.opcoes[chave] || []).find((o) => o.id === idOpcao)?.nome || null;
}

async function comentar(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  const t = texto(corpo.texto, 4000);
  if (!t) return erro(res, 400, 'texto_vazio', 'Escreva o comentário.');
  await criarComentario(r.caso.id, `${assinatura(sessao)} (painel): ${t}`);
  return res.status(200).json({ ok: true });
}

/** Dados para a caixa de backup, já preenchidos pelo LondriConnect (o gerente pode editar). */
async function previaBackup(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  const { caso } = r;
  let info = null;
  if (caso.cnpj) info = await dadosClientePorDocumento(String(caso.cnpj).replace(/\D/g, '')).catch(() => null);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    permite: caso.permiteBackup,
    plano: caso.planoGestor,
    aviso: caso.permiteBackup ? null : AVISO_PLANO_LOCAL,
    backup: caso.backup,
    texto: TEXTO_PADRAO_BACKUP,
    email: info?.email || '',
    versao: info?.versaoSistema || '',
    nrSerie: info?.nrSerie || '',
  });
}

function dataIsoParaBr(iso) {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('/') : null;
}

async function solicitarBackup(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  const { caso } = r;

  // Trava no servidor, não só na tela: só Gestor em plano nuvem.
  if (!caso.permiteBackup) return erro(res, 409, 'plano_sem_backup', AVISO_PLANO_LOCAL);
  if (caso.backupId === BACKUP_OPCAO.solicitado || caso.backupId === BACKUP_OPCAO.enviado) {
    if (corpo.repetir !== true) {
      return erro(res, 409, 'backup_ja_solicitado', `O backup deste cliente já está como "${caso.backup}". Confirme se quer abrir outro pedido.`);
    }
  }

  const textoPedido = texto(corpo.texto, 3000);
  if (!textoPedido) return erro(res, 400, 'texto_vazio', 'Escreva o texto da solicitação.');
  const ateBr = dataIsoParaBr(String(corpo.backupAte || ''));
  if (!ateBr) return erro(res, 400, 'data_invalida', 'Informe até qual data o backup deve ser feito.');
  const email = texto(corpo.email, 200);
  const versao = texto(corpo.versao, 60);
  const nrSerie = texto(corpo.nrSerie, 60);
  const razao = caso.razao || caso.nome;

  const descricao = [
    `**Solicitação:** ${textoPedido}`,
    '',
    `**Backup até:** ${ateBr}`,
    `**Plano:** ${caso.planoGestor}`,
    `**Solicitado por:** ${assinatura(sessao)}, pelo Painel de Cancelamentos`,
    `**Card do cancelamento:** ${caso.url}`,
  ].join('\n');

  const campos = [
    { id: ISSUE.CLIENTE, value: razao },
    { id: ISSUE.PRODUTO, value: ISSUE.PRODUTO_GESTOR },
    { id: ISSUE.AMBIENTE, value: ISSUE.AMBIENTE_NUVEM },
    { id: ISSUE.TIPO, value: ISSUE.TIPO_TAREFA },
    { id: ISSUE.ORIGEM, value: ISSUE.ORIGEM_CS },
    { id: ISSUE.URGENCIA, value: ISSUE.URGENCIA_NORMAL },
  ];
  if (caso.cnpj) campos.push({ id: ISSUE.CNPJ, value: String(caso.cnpj) });
  if (caso.idNucleo) campos.push({ id: ISSUE.ID_NUCLEO, value: caso.idNucleo });
  if (email) campos.push({ id: ISSUE.EMAIL, value: email });
  if (versao) campos.push({ id: ISSUE.VERSAO, value: versao });
  if (nrSerie) campos.push({ id: ISSUE.NR_SERIE, value: nrSerie });

  const gerenteUser = usuarioGerente(caso.gerente);
  const criada = await criarTaskAnaliseIssue({
    name: `BACKUP - ${razao}`,
    markdown_description: descricao,
    priority: 2,
    custom_fields: campos,
  });
  if (gerenteUser) await atribuirSePossivel(criada.id, [gerenteUser]).catch(() => false);
  // Cria e DEPOIS muda para "aguardando jira": a integração com o Jira reage à
  // mudança de status; criada direto no status, a automação pode não disparar.
  await atualizarTask(criada.id, { status: STATUS_AGUARDANDO_JIRA });

  const link = criada.url || `https://app.clickup.com/t/${criada.id}`;
  await gravarCampo(caso.id, CF.BACKUP, BACKUP_OPCAO.solicitado);
  await criarComentario(
    caso.id,
    `${assinatura(sessao)} (painel) solicitou o backup ao time técnico (Análises - ISSUE, status "aguardando jira"): ${link}\nBackup até: ${ateBr}\n${textoPedido}`
  ).catch(() => {});

  return res.status(200).json({ ok: true, tarefa: { id: criada.id, url: link } });
}

/**
 * Link de confirmação para o cliente. Exige serviços e motivo (fator) no card:
 * é exatamente o que o cliente vai conferir.
 */
async function gerarConfirmacao(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  const { caso } = r;
  if (STATUS_ENCERRADOS.has(caso.status)) return erro(res, 409, 'encerrado', 'Caso encerrado: não dá para pedir confirmação.');
  if (!caso.servicos.length) return erro(res, 400, 'servicos', 'Marque os serviços que serão cancelados antes de gerar o link.');
  if (!caso.fatorId) return erro(res, 400, 'fator', 'Escolha o fator (motivo) do cancelamento antes de gerar o link.');
  const link = await gerarLinkConfirmacao(caso.id);
  await criarComentario(caso.id, `${assinatura(sessao)} (painel) gerou o link de confirmação para o cliente (válido até ${new Date(link.validoAte).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}). Links anteriores deixaram de valer.`).catch(() => {});
  const mensagem = [
    'Olá! Conforme conversamos, segue o resumo do seu pedido de cancelamento para você conferir.',
    'Se estiver tudo certo, é só confirmar pelo link. Se algo estiver diferente do combinado, você pode pedir a correção por lá mesmo.',
    link.url,
    'O link vale por 7 dias.',
  ].join('\n\n');
  return res.status(200).json({ ok: true, url: link.url, validoAte: link.validoAte, mensagem });
}

/** Marca o caso para a próxima rodada (de hora em hora) da rotina do Londrisoft OS. */
async function pedirAtualizacaoOs(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  await gravarCampo(r.caso.id, CF.OS_ATUALIZACAO_PEDIDA, true);
  return res.status(200).json({ ok: true });
}

/** Ponto de entrada, chamado por api/clickup.js depois de exigirSessao. */
export async function tratarPainelCancelamento(req, res, sessao, acao) {
  if (!NIVEIS_PAINEL.has(sessao.nivel)) {
    return erro(res, 403, 'nivel_nao_permitido', 'O Painel de Cancelamentos é para os gerentes de contas e a gestão.');
  }
  // Perfil csm sem nome de carteira não vê nada; melhor dizer do que listar vazio.
  if (sessao.nivel === 'csm' && !sessao.csm) {
    return erro(res, 403, 'nivel_nao_permitido', 'Perfil sem carteira definida.');
  }
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  if (get && acao === 'cancelamentos') return listar(res, sessao);
  if (get && acao === 'obter-cancelamento') return obter(req, res, sessao);
  if (post && acao === 'salvar-cancelamento') return salvar(req, res, sessao);
  if (post && acao === 'comentar-cancelamento') return comentar(req, res, sessao);
  if (get && acao === 'previa-backup-cancelamento') return previaBackup(req, res, sessao);
  if (post && acao === 'solicitar-backup-cancelamento') return solicitarBackup(req, res, sessao);
  if (post && acao === 'gerar-confirmacao-cancelamento') return gerarConfirmacao(req, res, sessao);
  if (post && acao === 'pedir-atualizacao-os') return pedirAtualizacaoOs(req, res, sessao);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
}

// Para os testes.
export const _interno = { mapCaso, converter, BACKUP_OPCAO, opcaoGerente, avaliarAcompanhamento };
