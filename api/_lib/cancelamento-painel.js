// Painel de Cancelamentos (cancelamentos.html) — ações chamadas por
// api/clickup.js (mesma sessão do CS Hub, sem função nova na Vercel).
//
//   GET  ?action=cancelamentos                 -> { casos, meta }
//   GET  ?action=obter-cancelamento&id=        -> { caso, descricao, comentarios }
//   POST ?action=salvar-cancelamento           { id, status?, campos: { chave: valor } }
//   POST ?action=comentar-cancelamento         { id, texto }
//   GET  ?action=previa-backup-cancelamento&id= -> { permite, plano, email, versao, nrSerie, ... }
//   POST ?action=solicitar-backup-cancelamento { id, texto, backupAte, email?, versao?, nrSerie? }
//   GET  ?action=situacao-cancelamento&id=     -> produtos (itens do boleto), boletos e regra da multa (LondriConnect, ao vivo)
//   POST ?action=atualizar-cobranca-cancelamento { id } -> regrava boleto, multa e sugestão com dados frescos
//   GET  ?action=conversa-cancelamento&id=&telefone= -> conversa no uTalk (só leitura, não cria nada)
//   POST ?action=whatsapp-cancelamento         { id, telefone, mensagem } -> manda pelo uTalk
//   POST ?action=gerar-confirmacao-cancelamento { id, canal?: 'whats', telefone? } -> gera o link e, com canal
//        'whats', já manda pelo uTalk (mesmo canal e integração do painel de implantação).
// Telefones só dos contatos do próprio caso: o painel não manda mensagem para número qualquer.
//
// "Painel - dados" (campo de texto com JSON): contatos, itens em risco,
// desfecho ("o que dificultou reter", detalhamento, "não era risco") e próximo
// retorno. O campo é achado pelo NOME, então pode ser criado à mão no ClickUp.
//
// Permissões (decididas AQUI, não na tela):
//   gestao -> todos os casos, pode trocar o gerente;
//   csm    -> só casos cujo "Gerente de contas" é ele;
//   demais -> sem acesso (barrado em api/clickup.js antes de chegar aqui).
// Os gerentes não têm acesso à lista no ClickUp: tudo passa pela chave do servidor.

import { erro, lerCorpo, texto, taskIdValido, ErroCorpo } from './http.js';
import { pertenceAoCsm } from './auth.js';
import { eventosDosCasos, JANELA_DIAS } from './notificacoes.js';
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
  analisesDoCliente,
} from './clickup.js';
import {
  planoPermiteBackup, opcaoGerente, usuarioGerente, camposCobranca, valorDosServicos, itensDoBoleto, partesBrasilia,
} from './cancelamento.js';
import { gerarLinkConfirmacao } from './confirmacao-cancelamento.js';
import { dadosClientePorDocumento } from './londriconnect.js';
import { telefoneParaE164, garantirContato, garantirConversa, enviarMensagem, buscarHistoricoConversa } from './umbler.js';

export const ACOES_PAINEL_CANCELAMENTO = new Set([
  'cancelamentos', 'obter-cancelamento', 'salvar-cancelamento', 'comentar-cancelamento',
  'previa-backup-cancelamento', 'solicitar-backup-cancelamento',
  'gerar-confirmacao-cancelamento', 'pedir-atualizacao-os',
  'situacao-cancelamento', 'atualizar-cobranca-cancelamento',
  'conversa-cancelamento', 'whatsapp-cancelamento', 'analises-cancelamento', 'notificacoes-cancelamento',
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
  // Informados pelo gerente quando o LondriConnect não tem (vale para a multa e para métricas).
  clienteDesde: { id: CF.CLIENTE_DESDE, tipo: 'dia' },
  contratoInicio: { id: CF.CONTRATO_INICIO, tipo: 'dia' },
  contratoFim: { id: CF.CONTRATO_FIM, tipo: 'dia' },
  // Contatos, itens em risco e desfecho (JSON). id resolvido pelo nome do campo.
  painel: { id: null, tipo: 'painel' },
};

/** Nome do campo de texto que guarda os dados do painel. */
export const NOME_CAMPO_PAINEL = 'Painel - dados';
/** Etapa de encerramento para o sinal de risco que não se confirmou. */
export const STATUS_NAO_RISCO = 'não era risco';

export const MOTIVOS_NAO_RISCO = [
  'A IA interpretou errado a conversa',
  'Demanda pontual, já resolvida',
  'Cliente em acompanhamento normal da carteira',
  'Outro',
];
export const DIFICULTOU_RETER = [
  'Nada, foi tranquilo',
  'Preço',
  'Produto não atendia',
  'Cliente já tinha decidido',
  'Atendimento / suporte',
  'Demora no contato',
  'Outro',
];
/**
 * O que falta no desfecho para o caso poder ficar em `status`. Só vale para as
 * três etapas de encerramento; nas outras devolve []. A tela tem a mesma lista
 * (faltaDesfecho em cancelamentos.html): mudou aqui, mude lá.
 */
export function faltaDesfecho(status, c) {
  const p = c.painel || {};
  const n = p.naoRisco || {};
  const vazio = (v) => v === null || v === undefined || String(v).trim() === '';
  const regras = {
    retido: [
      ['Ação de retenção', c.acaoRetencaoId],
      ['Novo valor mensal', c.novoValor],
      ['O que dificultou reter', p.dificultouReter],
      ['Detalhamento do gerente', p.detalheDesfecho],
    ],
    cancelado: [
      ['Serviços a cancelar', (c.servicos || []).length ? 'ok' : ''],
      ['Fator (motivo)', c.fatorId],
      ['Valor dos serviços cancelados', c.valorServicos],
      ['Data considerada do pedido', c.dataConsiderada],
      ['O que dificultou reter', p.dificultouReter],
      ['Detalhamento', c.detalhe],
    ],
    [STATUS_NAO_RISCO]: [
      ['Por que não era risco', n.motivo],
      ['Data do contato que confirmou', n.dataContato],
      ['Descrição', n.descricao],
    ],
  };
  return (regras[status] || []).filter(([, v]) => vazio(v)).map(([rotulo]) => rotulo);
}
const CANAIS_CONTATO = ['Ligação', 'WhatsApp', 'E-mail', 'Reunião', 'Tentativa sem resposta'];

const normNome = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
const ehCampoPainel = (f) => normNome(f?.name) === normNome(NOME_CAMPO_PAINEL);

const msOuNull = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const textoOuVazio = (v, max) => texto(typeof v === 'string' ? v : '', max);

/**
 * Valida e normaliza os dados do painel vindos do navegador. Campos fora da
 * lista são descartados; `undefined` = inválido.
 */
export function limparPainel(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = {};
  if (v.contatos !== undefined) {
    if (!Array.isArray(v.contatos) || v.contatos.length > 10) return undefined;
    out.contatos = v.contatos.map((c) => ({
      nome: textoOuVazio(c?.nome, 80),
      cargo: textoOuVazio(c?.cargo, 60),
      responsavel: c?.responsavel === true,
      whats: textoOuVazio(c?.whats, 30),
      email: textoOuVazio(c?.email, 120),
      horario: textoOuVazio(c?.horario, 120),
      recebeLink: c?.recebeLink === true,
    })).filter((c) => c.nome || c.whats || c.email);
    // Só um contato recebe o link de confirmação.
    let achou = false;
    for (const c of out.contatos) { if (c.recebeLink) { if (achou) c.recebeLink = false; achou = true; } }
  }
  if (v.itensRisco !== undefined) {
    if (!Array.isArray(v.itensRisco) || v.itensRisco.length > 40) return undefined;
    out.itensRisco = v.itensRisco
      .map((i) => ({ nome: textoOuVazio(i?.nome, 120), valor: Math.round(Number(i?.valor) * 100) / 100 }))
      .filter((i) => i.nome && Number.isFinite(i.valor) && i.valor >= 0);
  }
  if (v.dificultouReter !== undefined) {
    const d = textoOuVazio(v.dificultouReter, 60);
    if (d && !DIFICULTOU_RETER.includes(d)) return undefined;
    out.dificultouReter = d;
  }
  if (v.detalheDesfecho !== undefined) out.detalheDesfecho = textoOuVazio(v.detalheDesfecho, 3000);
  if (v.proximoRetorno !== undefined) out.proximoRetorno = msOuNull(v.proximoRetorno);
  if (v.naoRisco !== undefined) {
    const n = v.naoRisco;
    if (n === null) out.naoRisco = null;
    else {
      if (typeof n !== 'object') return undefined;
      const motivo = textoOuVazio(n.motivo, 80);
      if (motivo && !MOTIVOS_NAO_RISCO.includes(motivo)) return undefined;
      out.naoRisco = {
        motivo,
        dataContato: msOuNull(n.dataContato),
        descricao: textoOuVazio(n.descricao, 3000),
        seguirCarteira: n.seguirCarteira !== false,
      };
    }
  }
  return out;
}

/** JSON do campo "Painel - dados" de uma task ({} se vazio ou inválido). */
function lerPainel(t) {
  const f = (t.custom_fields || []).find(ehCampoPainel);
  if (!f || typeof f.value !== 'string' || !f.value.trim()) return {};
  try {
    const v = JSON.parse(f.value);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
/** Mudanças que pedem novo cálculo de boleto/multa. */
const AFETAM_COBRANCA = new Set(['dataConsiderada', 'valorServicos', 'servicos', 'clienteDesde', 'contratoInicio', 'contratoFim']);

/**
 * Vigência do contrato e "cliente desde" informados pelo gerente (marcados em
 * painel.informado) valem no lugar do LondriConnect; sem marca, o que estiver
 * no card só entra quando o LondriConnect não tem o dado.
 */
export function comInformado(info, caso) {
  const inf = caso.painel?.informado || {};
  const out = { ...info };
  const contratoCard = caso.contratoFim ? { inicio: caso.contratoInicio || null, fim: caso.contratoFim } : null;
  if ((inf.contrato || !info.contrato?.fim) && contratoCard) out.contrato = contratoCard;
  if ((inf.clienteDesde || !info.clienteDesde) && caso.clienteDesde) out.clienteDesde = caso.clienteDesde;
  return out;
}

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
  const campoPainel = campos.find(ehCampoPainel);
  const valor = {
    campoPainelId: campoPainel?.id || null,
    // Texto curto no ClickUp aceita só 2048 caracteres; o tipo "Texto" (longo) aguenta bem mais.
    campoPainelLimite: campoPainel?.type === 'short_text' ? 2048 : 30000,
    motivosNaoRisco: MOTIVOS_NAO_RISCO,
    dificultouReter: DIFICULTOU_RETER,
    canaisContato: CANAIS_CONTATO,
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
    painel: lerPainel(t),
  };
}

// ── Acompanhamento real (Londrisoft OS) ──────────────────────────────────
//
// A rotina diária do Claude lê o Londrisoft OS e grava nos campos "OS - ..."
// a última ligação/mensagem/reunião do time e até quando já sincronizou.
// Aqui só se compara datas; o alerta sai igual na lista e no detalhe.

const DIA_MS = 86400000;
const STATUS_ENCERRADOS = new Set(['retido', 'cancelado', STATUS_NAO_RISCO]);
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


/** Casos abertos que a pessoa pode ver, para o "Planejar meu dia". */
export async function casosAbertosCancelamento(sessao, agora = Date.now()) {
  const tasks = await listarCancelamentos();
  return tasks.map(mapCaso).filter((c) => podeVer(sessao, c) && !STATUS_ENCERRADOS.has(c.status)).map((c) => comAcompanhamento(c, agora));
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
  if (def.tipo === 'dia') {
    // AAAA-MM-DD -> meio-dia de Brasília (não vira o dia anterior no fuso).
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return undefined;
    const n = Date.parse(`${valor}T12:00:00-03:00`);
    const ano = Number(valor.slice(0, 4));
    return Number.isFinite(n) && ano >= 1990 && ano <= 2100 ? n : undefined;
  }
  if (def.tipo === 'texto') return texto(valor, 2000) || null;
  if (def.tipo === 'painel') return limparPainel(valor);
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
    if (def.tipo === 'painel') {
      if (!m.campoPainelId) {
        return erro(res, 409, 'campo_painel', `Falta criar o campo "${NOME_CAMPO_PAINEL}" (texto) na lista Cancelamentos do ClickUp.`);
      }
      const limpo = converter(def, valor, []);
      if (!limpo) return erro(res, 400, 'valor_invalido', 'Dados do painel inválidos.');
      // Mescla com o que já está salvo: cada aba manda só a sua parte.
      const junto = { ...(caso.painel || {}), ...limpo };
      const json = JSON.stringify(junto);
      if (json.length > m.campoPainelLimite) {
        return erro(res, 400, 'painel_grande', m.campoPainelLimite < 30000
          ? `Os dados do painel passaram do limite do campo "${NOME_CAMPO_PAINEL}" (texto curto, 2048 caracteres). Ele precisa ser do tipo Texto no ClickUp.`
          : 'Dados do painel grandes demais.');
      }
      mudancas.push({ chave, def: { ...def, id: m.campoPainelId }, valor: json, painel: junto });
      continue;
    }
    const v = converter(def, valor, m.opcoes[chave] || []);
    if (v === undefined) return erro(res, 400, 'valor_invalido', 'Valor inválido para o campo.');
    mudancas.push({ chave, def, valor: v });
  }

  let status = null;
  if (corpo.status !== undefined && corpo.status !== null && corpo.status !== '') {
    status = String(corpo.status).toLowerCase();
    if (!m.etapas.some((e) => e.nome === status)) {
      if (status === STATUS_NAO_RISCO) {
        return erro(res, 409, 'etapa_nao_risco', `Falta criar a etapa "${STATUS_NAO_RISCO}" (tipo concluído) na lista Cancelamentos do ClickUp.`);
      }
      return erro(res, 400, 'etapa_invalida', 'Etapa inválida.');
    }
  }
  const painelFinal = mudancas.find((x) => x.chave === 'painel')?.painel || caso.painel || {};
  const registro = texto(corpo.registro, 4000);

  // Estado final (atual + mudanças) para as regras que cruzam campos.
  const final = { ...caso };
  for (const x of mudancas) {
    if (x.def.tipo === 'opcao') final[`${x.chave}Id`] = x.valor;
    else if (x.def.tipo === 'rotulos') { final.servicosNovos = x.valor || []; final.servicos = x.valor || []; }
    else if (x.def.tipo === 'painel') final.painel = x.painel;
    else final[x.chave] = x.valor;
  }
  // Encerrar exige o desfecho completo. Em caso já encerrado, só impede apagar
  // o que estava preenchido (os antigos, incompletos, continuam editáveis).
  const statusFinal = status || caso.status;
  const jaFaltava = statusFinal === caso.status ? faltaDesfecho(caso.status, caso) : [];
  const falta = faltaDesfecho(statusFinal, final).filter((r) => !jaFaltava.includes(r));
  if (falta.length) {
    return erro(res, 400, 'desfecho_incompleto', `Para encerrar como "${statusFinal}", preencha no Desfecho: ${falta.join(', ')}. Nada foi salvo.`);
  }
  if (final.naoCobrarMulta) {
    if (!final.motivoIsencaoId) {
      return erro(res, 400, 'motivo_isencao', 'Informe o motivo da isenção da multa.');
    }
    if (final.motivoIsencaoId === MOTIVO_LIDERANCA && !String(final.justificativaIsencao || '').trim()) {
      return erro(res, 400, 'justificativa_isencao', 'Para "Autorizado pela liderança", descreva a situação e quem autorizou.');
    }
  }
  if (final.contratoInicio && final.contratoFim && final.contratoFim <= final.contratoInicio) {
    return erro(res, 400, 'vigencia_invalida', 'O fim da vigência precisa ser depois do início.');
  }
  if (final.clienteDesde && final.clienteDesde > Date.now()) {
    return erro(res, 400, 'cliente_desde_invalido', '"Cliente desde" não pode ser uma data futura.');
  }
  const mudouInformado = { clienteDesde: 'clienteDesde' in pedidos, contrato: 'contratoInicio' in pedidos || 'contratoFim' in pedidos };
  if ((mudouInformado.clienteDesde || mudouInformado.contrato) && m.campoPainelId) {
    // Guarda quem informou e quando: separa o dado digitado do que veio do LondriConnect nas métricas.
    const informado = { ...(painelFinal.informado || {}) };
    const marca = { por: assinatura(sessao), em: Date.now() };
    if (mudouInformado.clienteDesde) informado.clienteDesde = final.clienteDesde ? marca : undefined;
    if (mudouInformado.contrato) informado.contrato = final.contratoFim ? marca : undefined;
    const junto = { ...painelFinal, informado: JSON.parse(JSON.stringify(informado)) };
    const iP = mudancas.findIndex((x) => x.chave === 'painel');
    const item = { chave: 'painel', def: { ...EDITAVEIS.painel, id: m.campoPainelId }, valor: JSON.stringify(junto), painel: junto };
    if (iP >= 0) mudancas[iP] = item; else mudancas.push(item);
    final.painel = junto;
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
    else await gravarCampo(caso.id, x.def.id, x.valor, x.def.tipo === 'data' ? { value_options: { time: true } } : x.def.tipo === 'dia' ? { value_options: { time: false } } : {});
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

  if (registro) await criarComentario(caso.id, `${assinatura(sessao)} (painel): ${registro}`).catch(() => {});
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
  const bruto = doc ? await dadosClientePorDocumento(doc) : null;
  const info = bruto ? comInformado(bruto, final) : null;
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
  if (mudou('clienteDesde')) notas.push(`cliente desde: ${final.clienteDesde ? dataBrMs(final.clienteDesde) : 'apagado'} (informado no painel)`);
  if (mudou('contratoInicio') || mudou('contratoFim')) notas.push(`vigência do contrato: ${final.contratoFim ? `${final.contratoInicio ? dataBrMs(final.contratoInicio) : '?'} a ${dataBrMs(final.contratoFim)}` : 'apagada'} (informada no painel)`);
  if (mudou('dataConsiderada')) notas.push(`data considerada do pedido: ${final.dataConsiderada ? dataBrMs(final.dataConsiderada) : 'apagada (volta a ser a data da confirmação)'}`);

  if (info) {
    const base = valor || caso.mensalidade || 0;
    for (const c of camposCobranca(info, { agoraMs: dataPedido, mensalidade: base, fonteValor: valor ? fonte : 'mensalidade' })) {
      await gravarCampo(caso.id, c.id, c.value).catch(() => {});
    }
  }
  const oQue = notas.length ? `alterou: ${notas.join('; ')}.` : 'atualizou os dados do LondriConnect.';
  await criarComentario(caso.id, `${assinatura(sessao)} (painel) ${oQue} Boleto e multa recalculados com a data ${dataBrMs(dataPedido)}.`).catch(() => {});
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
  let destino = null;
  if (corpo.canal === 'whats') {
    destino = contatoDoCaso(caso, corpo.telefone);
    if (!destino) return erro(res, 400, 'telefone', 'Escolha um contato do caso com WhatsApp válido (aba Cadastro e contatos).');
  }
  const link = await gerarLinkConfirmacao(caso.id);
  await criarComentario(caso.id, `${assinatura(sessao)} (painel) gerou o link de confirmação para o cliente (válido até ${new Date(link.validoAte).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}). Links anteriores deixaram de valer.`).catch(() => {});
  const mensagem = [
    'Olá! Conforme conversamos, segue o resumo do seu pedido de cancelamento para você conferir.',
    'Se estiver tudo certo, é só confirmar pelo link. Se algo estiver diferente do combinado, você pode pedir a correção por lá mesmo.',
    link.url,
    'O link vale por 7 dias.',
  ].join('\n\n');
  let enviado = false;
  let envioErro = null;
  if (destino) {
    try {
      await mandarWhatsapp(caso, destino, mensagem);
      enviado = true;
      await criarComentario(caso.id, `${assinatura(sessao)} (painel) enviou o link de confirmação pelo WhatsApp (uTalk) para ${destino.nome || 'o contato'}.`).catch(() => {});
    } catch (e) {
      console.error(`[painel-cancelamento] uTalk falhou em ${caso.id}: ${e?.name} ${e?.status || ''}`);
      envioErro = 'O link foi gerado, mas o WhatsApp não saiu pelo uTalk. Copie a mensagem e envie por lá.';
    }
  }
  return res.status(200).json({ ok: true, url: link.url, validoAte: link.validoAte, mensagem, enviado, envioErro });
}

// ── WhatsApp pelo uTalk ──────────────────────────────────────────────────

/** Contatos do caso com telefone (painel + o que veio do pedido). */
function contatosComTelefone(caso) {
  const lista = Array.isArray(caso.painel?.contatos) ? caso.painel.contatos : [];
  const todos = [...lista.map((c) => ({ nome: c.nome, telefone: c.whats })), { nome: caso.solicitante, telefone: caso.telefone }];
  const vistos = new Set();
  const out = [];
  for (const c of todos) {
    const e164 = telefoneParaE164(c.telefone);
    if (!e164 || vistos.has(e164)) continue;
    vistos.add(e164);
    out.push({ nome: String(c.nome || '').trim(), e164 });
  }
  return out;
}
/** O telefone pedido, se for de um contato do caso. */
function contatoDoCaso(caso, telefone) {
  const e164 = telefoneParaE164(telefone);
  return e164 ? contatosComTelefone(caso).find((c) => c.e164 === e164) || null : null;
}
async function mandarWhatsapp(caso, destino, mensagem) {
  const contactId = await garantirContato(destino.e164, destino.nome || caso.razao);
  if (!contactId) throw new Error('uTalk não devolveu o contato');
  const conversa = await garantirConversa(contactId);
  if (!conversa) throw new Error('uTalk não devolveu a conversa');
  await enviarMensagem(conversa.id, mensagem);
  return conversa;
}

async function conversa(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  res.setHeader('Cache-Control', 'no-store');
  const contatos = contatosComTelefone(r.caso);
  if (!contatos.length) return res.status(200).json({ ok: true, semTelefone: true, contatos: [] });
  const destino = req.query?.telefone ? contatoDoCaso(r.caso, req.query.telefone) : contatos[0];
  if (!destino) return erro(res, 400, 'telefone', 'Telefone não é de um contato deste caso.');
  const historico = await buscarHistoricoConversa(destino.e164);
  return res.status(200).json({ ok: true, contatos, telefone: destino.e164, contatoNome: destino.nome, ...(historico || { semConversa: true }) });
}

async function whatsapp(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  const mensagem = texto(corpo.mensagem, 4096);
  if (!mensagem) return erro(res, 400, 'texto_vazio', 'Escreva a mensagem.');
  const destino = contatoDoCaso(r.caso, corpo.telefone);
  if (!destino) return erro(res, 400, 'telefone', 'Escolha um contato do caso com WhatsApp válido.');
  await mandarWhatsapp(r.caso, destino, mensagem);
  await criarComentario(r.caso.id, `${assinatura(sessao)} (painel) mandou WhatsApp (uTalk) para ${destino.nome || destino.e164}: ${mensagem.slice(0, 500)}`).catch(() => {});
  return res.status(200).json({ ok: true });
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

// ── Situação do cliente (LondriConnect, ao vivo) ─────────────────────────

const DIA_EM_MS = 86400000;

/** Itens (produto e valor) do boleto mais recente cuja descrição fecha com o valor. */
function itensAtuais(boletos) {
  for (const b of boletos) {
    if (b.cancelado) continue;
    const itens = itensDoBoleto(b.descricao).filter((i) => i.familia !== null);
    if (!itens.length) continue;
    const soma = Math.round(itens.reduce((t, i) => t + i.valor, 0) * 100) / 100;
    if (Math.abs(soma - b.valor) > 0.05) continue;
    return { vencimento: b.vencimento, itens };
  }
  return null;
}

/** Meses restantes de multa, pela mesma regra de analisarCobranca (1º ano de cliente). */
function regraMulta(info, agora) {
  if (!info.contrato?.fim) return { aplica: false, meses: 0, motivo: 'Contrato sem data de fim no LondriConnect: multa não calculada.' };
  if (info.clienteDesde && agora - info.clienteDesde >= 365 * DIA_EM_MS) {
    return { aplica: false, meses: 0, motivo: 'Cliente há mais de 1 ano: fora do período de multa.' };
  }
  const fim = partesBrasilia(info.contrato.fim);
  const hoje = partesBrasilia(agora);
  const meses = Math.max(0, (fim.ano * 12 + fim.mes) - (hoje.ano * 12 + hoje.mes));
  return { aplica: true, meses, motivo: '' };
}

/** 'informado' (gerente, pelo painel), 'londriconnect', 'card' (gravado antes no card) ou null. */
function fonteDado(valor, marca, doLc) {
  if (!valor) return null;
  if (marca) return 'informado';
  return doLc ? 'londriconnect' : 'card';
}

async function situacao(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  const doc = String(r.caso.cnpj || '').replace(/\D/g, '');
  res.setHeader('Cache-Control', 'no-store');
  if (!doc) return res.status(200).json({ encontrado: false, motivo: 'Caso sem CNPJ/CPF.' });
  let info;
  try {
    info = await dadosClientePorDocumento(doc);
  } catch (e) {
    console.error(`[painel-cancelamento] LondriConnect falhou em ${r.caso.id}: ${e?.name} ${e?.message}`);
    return erro(res, 502, 'londriconnect', 'Não foi possível consultar o LondriConnect agora. Tente de novo em instantes.');
  }
  if (!info) return res.status(200).json({ encontrado: false, motivo: 'Documento não encontrado no LondriConnect.' });
  const lc = { contrato: info.contrato, clienteDesde: info.clienteDesde };
  info = comInformado(info, r.caso);
  const inf = r.caso.painel?.informado || {};
  const agora = Date.now();
  const hoje = partesBrasilia(agora).iso;
  const boletos = info.boletos.map((b) => {
    const situacaoB = b.cancelado ? 'Cancelado' : b.pago ? 'Pago' : b.vencimento < hoje ? 'Vencido' : 'A vencer';
    const diasAtraso = situacaoB === 'Vencido'
      ? Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${b.vencimento}T12:00:00Z`)) / DIA_EM_MS)
      : 0;
    return { vencimento: b.vencimento, valor: b.valor, situacao: situacaoB, diasAtraso };
  });
  const atuais = itensAtuais(info.boletos);
  return res.status(200).json({
    encontrado: true,
    atualizadoEm: agora,
    status: info.status,
    aplicativos: info.aplicativos,
    cidadeUf: info.cidadeUf,
    clienteDesde: info.clienteDesde,
    contrato: info.contrato,
    // De onde veio cada dado: 'londriconnect' ou 'informado' (com quem e quando).
    fonteClienteDesde: fonteDado(info.clienteDesde, inf.clienteDesde, lc.clienteDesde),
    fonteContrato: fonteDado(info.contrato?.fim, inf.contrato, lc.contrato?.fim),
    informado: { clienteDesde: inf.clienteDesde || null, contrato: inf.contrato || null },
    boletos,
    itens: atuais ? atuais.itens.map((i) => ({ nome: i.nome, valor: i.valor, familia: i.familia })) : [],
    itensDoBoleto: atuais?.vencimento || null,
    multa: regraMulta(info, agora),
  });
}

/** Botão "Atualizar dados do LondriConnect": regrava boleto, multa e sugestão no card. */
async function atualizarCobranca(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  const m = await meta();
  await recalcularCobranca(r.caso, { ...r.caso }, [], sessao, m);
  const atualizado = await obterTaskComMarkdown(r.caso.id);
  return res.status(200).json({ ok: true, caso: comAcompanhamento(mapCaso(atualizado)) });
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
  if (get && acao === 'situacao-cancelamento') return situacao(req, res, sessao);
  if (post && acao === 'atualizar-cobranca-cancelamento') return atualizarCobranca(req, res, sessao);
  if (get && acao === 'conversa-cancelamento') return conversa(req, res, sessao);
  if (post && acao === 'whatsapp-cancelamento') return whatsapp(req, res, sessao);
  if (get && acao === 'analises-cancelamento') return analises(req, res, sessao);
  if (get && acao === 'notificacoes-cancelamento') return notificacoes(res, sessao);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
}

/** Sino: eventos recentes dos casos que a pessoa pode ver. */
async function notificacoes(res, sessao) {
  const todos = (await listarCancelamentos()).map(mapCaso);
  const visiveis = new Set(todos.filter((c) => podeVer(sessao, c)).map((c) => c.id));
  const eventos = await eventosDosCasos('cancelamentos', todos, {
    quemSou: sessao.nome,
    criacao: (c) => ({
      tipo: 'novo',
      titulo: c.status === 'pedido de cancelamento' ? 'Novo pedido de cancelamento' : 'Novo caso no painel',
      texto: [c.status && c.status !== 'pedido de cancelamento' ? c.status : '', c.origem ? `origem: ${c.origem}` : ''].filter(Boolean).join(' · '),
    }),
  });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ eventos: eventos.filter((e) => visiveis.has(e.casoId)), janelaDias: JANELA_DIAS });
}

/** Análises N2 do cliente (lista Análises - ISSUE), de todos os status, pelo ID Núcleo. */
async function analises(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  const { caso } = r;
  if (!caso.idNucleo && !caso.cnpj) return res.status(200).json({ analises: [], aviso: 'Card sem ID Núcleo e sem CNPJ.' });
  const lista = await analisesDoCliente({ idNucleo: caso.idNucleo, cnpj: caso.cnpj });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ analises: lista, porIdNucleo: !!caso.idNucleo });
}

// Para os testes.
export const _interno = {
  comInformado, mapCaso, converter, BACKUP_OPCAO, opcaoGerente, avaliarAcompanhamento, limparPainel, itensAtuais, regraMulta, contatosComTelefone, contatoDoCaso };
