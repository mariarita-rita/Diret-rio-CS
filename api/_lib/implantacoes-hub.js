// Painel de Implantações no CS Hub (implantacoes.html) — ações chamadas por api/clickup.js
// (mesma sessão do CS Hub, sem função nova na Vercel).
//
// UM projeto no ClickUp, DUAS trilhas de acompanhamento:
//   padrao -> Gestor, Unique, Simplaz, Treinamento e demais itens (aba "Implantações")
//   waipe  -> agentes Waipe, planos Waipe e Deploy (aba "Waipe e Deploy")
// Um projeto com itens das duas trilhas aparece nas duas abas (espelhado): cada ISM mexe na
// sua trilha e só enxerga a outra. Nada é copiado — os dois painéis leem o mesmo card.
//
// Convivência com a página antiga (implantacao-waipe.html): a fase da trilha PADRÃO continua
// sendo `faseProjetoManual` (e as datas/pausa de SLA de sempre), então SLA, relatório de
// finalização e indicadores seguem iguais. A trilha Waipe ganha campos novos
// (`faseWaipeManual`, `pausaSlaDesdeWaipe`, `pausaSlaAcumuladaDiasUteisWaipe`) APENAS quando o projeto
// também tem itens da trilha padrão; projeto só-Waipe usa os campos de sempre (ver camposDaTrilha). O projeto só é
// "migrado" para o novo painel quando a gestão marca `painelHub` — os demais não mudam em nada.
//
//   GET  ?action=implantacoes-hub&trilha=padrao|waipe -> { cards, eventos, naoMigrados?, ... }
//   POST ?action=migrar-implantacao-hub   { id, migrar }          (só gestão)
//   POST ?action=mover-fase-hub           { id, trilha, fase }
//   POST ?action=kickoff-hub              { id, op: 'iniciar'|'roteiro'|'remover', chave?, feito? }
//   GET  ?action=grupo-hub[&id=]          -> sugestões de grupo (ou candidatos para o projeto `id`)
//   POST ?action=grupo-hub                { op: 'criar'|'adicionar'|'remover'|'principal'|'csm'|'mover-item', ... }
//
// GRUPO DE IMPLANTAÇÃO (matriz e filiais do mesmo cliente): um projeto por CNPJ continua existindo, mas ligados por
// `estado.grupo = { id, principal }`. O Hub mostra UM cartão por grupo (o do principal) e conta UMA demanda por grupo;
// o gerente de contas é o mesmo para todas as unidades (copiado do principal). Ver implantacoes-grupo.js.
//
// KICKOFF COMO PRIMEIRA ETAPA (trilha padrão): projeto novo nasce com `estado.kickoff` = { iniciadoEm, roteiro }.
// A etapa NÃO é gravada, é derivada das reservas do projeto cujo título tem "kickoff" (sem item, não interna):
// nenhuma/cancelada/não compareceu -> a_agendar; agendada -> agendado; compareceu -> realizado. O SLA firme
// é só o de AGENDAR o kickoff (1/2/3/3 dias úteis por urgência); depois dele o card fica sem SLA até haver
// cronograma combinado com o cliente. Projeto sem `estado.kickoff` (os já migrados) segue com a régua de sempre.

import { erro, lerCorpo, taskIdValido, ErroCorpo } from './http.js';
import { pertenceAoCsm } from './auth.js';
import { ehFeriado } from './calendario.js';
import { resumoCronograma } from './cronograma.js';
import { partesBrasilia } from './cancelamento.js';
import { urlAutorizacaoGoogle, ErroConfigGoogle } from './google.js';
import { montarPlano, eventosDaAgenda, hm, fmt, isoValido, meiaNoite, primeiraLinha, lerHorario, MIN } from './planejar-dia.js';
import { itensDoPlano } from './planejar-implantacao.js';
import { analisesDoSinoPorProjeto } from './implantacoes-analises.js';
import { itemCobertoPeloGrupo, sanearGrupo, novoGrupoId, sugerirGrupos, motivoDeParecer } from './implantacoes-grupo.js';
import {
  LISTA_IMPLANTACOES_WAIPE,
  alertasDaTask,
  atualizarTask,
  carteiraPorIdOuDocumento,
  contextoSemEstado,
  criarComentario,
  csmDaDescricaoImplantacao,
  diasUteisEntre,
  internaDaDescricaoReserva,
  itemDaDescricaoReserva,
  listarImplantacoes,
  listarReservas,
  obterTaskComSubtasks,
  parseWaipeState,
  ISM_OPCOES,
  projetoDaDescricaoReserva,
  responsavelDaDescricaoReserva,
  statusDaDescricaoReserva,
  stringifyWaipeState,
} from './clickup.js';

export const ACOES_PAINEL_IMPLANTACOES = new Set(['implantacoes-hub', 'migrar-implantacao-hub', 'mover-fase-hub', 'kickoff-hub', 'grupo-hub', 'unificar-projetos-hub', 'planejar-implantacao-opcoes', 'planejar-implantacao', 'conectar-agenda-implantacao']);

export const TRILHAS = ['padrao', 'waipe'];
const NIVEIS_LEITURA = new Set(['gestao', 'csm', 'ism', 'csq']);
const NIVEIS_ESCRITA = new Set(['gestao', 'csm', 'ism', 'csq']);
const JANELA_FINALIZADOS_MS = 90 * 24 * 60 * 60 * 1000;
const JANELA_EVENTOS_MS = 7 * 24 * 60 * 60 * 1000;

// Mesma régua de SLA da página antiga (SLA_DIAS_UTEIS em implantacao-waipe.html): dias ÚTEIS
// por urgência, contados a partir de dataInicioReal. Provisório também para a trilha Waipe.
const REGUA_SLA = { urgente: 3, alta: 5, normal: 10, baixa: 15 };
const FASES_FINAIS = new Set(['entregue', 'cancelado']);

// Prazo (dias úteis, a partir da chegada do projeto) para AGENDAR o kickoff, por urgência.
const REGUA_KICKOFF = { urgente: 1, alta: 2, normal: 3, baixa: 3 };
const KICKOFF_RE = /kick-?off/i;
const CHAVE_ROTEIRO_RE = /^[a-z]{3,24}$/;
const CHAVE_MSG_RE = /^[a-z0-9_]{3,30}$/;
const ROTEIRO_MAX = 20;

/** Estado do kickoff que o front recebe (só o que importa; nunca devolve lixo gravado à mão). */
export function sanearKickoff(k) {
  if (!k || typeof k !== 'object') return null;
  const roteiro = {};
  for (const [chave, v] of Object.entries(k.roteiro && typeof k.roteiro === 'object' ? k.roteiro : {}).slice(0, ROTEIRO_MAX)) {
    if (CHAVE_ROTEIRO_RE.test(chave) && v === true) roteiro[chave] = true;
  }
  const mensagens = (Array.isArray(k.mensagens) ? k.mensagens : []).slice(-40).map((m) => (m && typeof m === 'object' && CHAVE_MSG_RE.test(String(m.chave || '')) && Number(m.em)
    ? { chave: String(m.chave), em: Number(m.em), por: String(m.por || '').slice(0, 60) } : null)).filter(Boolean);
  // Lembretes que a automação já criou para o ISM (não repete) e a chave que tira o projeto da automação de WhatsApp.
  const lembretes = (Array.isArray(k.lembretes) ? k.lembretes : []).slice(-10).map((l) => (l && typeof l === 'object' && CHAVE_MSG_RE.test(String(l.chave || '')) && Number(l.em)
    ? { chave: String(l.chave), em: Number(l.em) } : null)).filter(Boolean);
  return { iniciadoEm: Number(k.iniciadoEm) || null, roteiro, mensagens, ...(lembretes.length ? { lembretes } : {}), ...(k.auto === false ? { auto: false } : {}) };
}

/**
 * Etapa do kickoff de um projeto a partir das reservas dele. `reservas` são as tasks cruas da lista de
 * reservas. Só vale reserva do projeto, com "kickoff" no título, sem item e não interna.
 */
export function etapaDoKickoff(projetoId, reservas) {
  const doKickoff = (reservas || []).filter((r) => projetoDaDescricaoReserva(r.description) === projetoId
    && KICKOFF_RE.test(String(r.name || ''))
    && !internaDaDescricaoReserva(r.description)
    && !itemDaDescricaoReserva(r.description));
  const status = (r) => statusDaDescricaoReserva(r.description);
  const inicio = (r) => Number(r.start_date) || Number(r.due_date) || 0;
  const feitos = doKickoff.filter((r) => status(r) === 'compareceu');
  if (feitos.length) return { etapa: 'realizado', quando: null, realizadoEm: Math.max(...feitos.map(inicio)) || null, faltou: false };
  const pendentes = doKickoff.filter((r) => status(r) === 'agendado').sort((a, b) => inicio(a) - inicio(b));
  if (pendentes.length) return { etapa: 'agendado', quando: inicio(pendentes[0]) || null, faltou: false };
  // faltouEm = início do kickoff mais recente em que o cliente não compareceu (a automação de WhatsApp usa para não repetir).
  const faltas = doKickoff.filter((r) => status(r) === 'nao_compareceu');
  return { etapa: 'a_agendar', quando: null, faltou: faltas.length > 0, faltouEm: faltas.length ? (Math.max(...faltas.map(inicio)) || null) : null };
}

/** SLA de AGENDAR o kickoff — mesma forma do slaDaTrilha (a tela já sabe desenhar), sem pausa. */
export function slaDoKickoff({ iniciadoEm, urgencia }, agora) {
  if (!iniciadoEm) return null;
  const regua = REGUA_KICKOFF[urgencia] || REGUA_KICKOFF.normal;
  const limiteMs = adicionarDiasUteis(iniciadoEm, regua);
  const atrasado = agora > limiteMs;
  const restantes = atrasado ? -diasUteisEntre(limiteMs, agora) : diasUteisEntre(agora, limiteMs);
  return { limiteMs, regua, diasUteisRestantes: restantes, status: atrasado ? 'atrasado' : (restantes <= 1 ? 'proximo' : 'no_prazo'), tipo: 'kickoff' };
}

/** Campos do estado que pertencem a cada trilha (a padrão reaproveita os campos antigos). */
const CAMPOS = {
  padrao: { manual: 'faseProjetoManual', desde: 'pausaSlaDesde', acumulado: 'pausaSlaAcumuladaDiasUteis' },
  waipe: { manual: 'faseWaipeManual', desde: 'pausaSlaDesdeWaipe', acumulado: 'pausaSlaAcumuladaDiasUteisWaipe' },
};

/**
 * Campos de estado de uma trilha NUM projeto. Projeto só-Waipe (sem nenhum item da trilha padrão) tem
 * UMA fase só, e ela já mora nos campos de sempre (faseProjetoManual e pausa de SLA): é o que a página
 * antiga, o relatório das 07h e os indicadores leem. Só quando o projeto tem as duas trilhas a Waipe
 * passa a usar campos próprios, porque os de sempre ficam com a padrão.
 */
export function camposDaTrilha(trilha, trilhasDoProjeto) {
  if (trilha === 'waipe' && !trilhasDoProjeto.includes('padrao')) return CAMPOS.padrao;
  return CAMPOS[trilha];
}

// ── Núcleo puro (testável sem rede) ──────────────────────────────────────────

/**
 * Trilha de um item (subtask). Agente Waipe (sem tipo "solucao") e qualquer solução cujo produto
 * comece com "Waipe" ou "Deploy" ficam na trilha Waipe; o resto fica na padrão.
 */
export function trilhaDoItem(estadoItem) {
  if (!estadoItem || estadoItem.tipo !== 'solucao') return 'waipe';
  return solucaoEhDaTrilhaWaipe(estadoItem.produto, estadoItem.planoSugerido) ? 'waipe' : 'padrao';
}

/**
 * Solução da trilha Waipe/Deploy: produto que começa com "Waipe" ou "Deploy", ou treinamento cujo plano é de
 * Waipe/Deploy (ex.: produto "Treinamento" + plano "Deploy 1" = "Treinamento — Deploy 1"). Treinamento de
 * Gestor/Simplaz continua na trilha padrão. Mesma regra nos arquivos do front (itens, andamento).
 */
export function solucaoEhDaTrilhaWaipe(produto, planoSugerido) {
  const waipeOuDeploy = (t) => /^\s*(waipe|deploy)/i.test(String(t || ''));
  return waipeOuDeploy(produto) || (/^\s*treinamento/i.test(String(produto || '')) && waipeOuDeploy(planoSugerido));
}

/**
 * Item concluído = solução entregue/cancelada, ou agente ENTREGUE (id na lista `concluidos` do projeto) ou cancelado.
 * "Validado" NÃO é concluído: é só o alinhamento da ideia do agente com o cliente; depois vêm construção, testes e entrega.
 */
function itemConcluido(estadoItem, faseItem, entregue) {
  if (estadoItem.tipo === 'solucao') return FASES_FINAIS.has(faseItem);
  const status = (estadoItem.validacao || {}).status || 'pendente';
  return !!entregue || status === 'cancelado';
}

/** Mesmo critério de itemConcluido, para a trava de finalização de uma trilha (lista crua de tasks de item). */
export function itensDaTrilhaConcluidos(brutos, estadoProjeto) {
  if (!brutos.length) return false;
  const entregues = new Set(Array.isArray(estadoProjeto && estadoProjeto.concluidos) ? estadoProjeto.concluidos.map(String) : []);
  return brutos.every((t) => {
    const e = parseWaipeState(t.description);
    if (itemCobertoPeloGrupo(estadoProjeto, e)) return true;
    const fase = e.tipo === 'solucao' ? (e.fase || 'nao_iniciado') : null;
    return itemConcluido(e, fase, entregues.has(String(t.id)));
  });
}

/** Soma N dias úteis a partir de um instante (calendário de São Paulo, igual ao front). */
export function adicionarDiasUteis(inicioMs, dias) {
  const chave = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const d = new Date(`${chave(inicioMs)}T12:00:00Z`);
  let restam = dias;
  while (restam > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dia = d.getUTCDay();
    if (dia !== 0 && dia !== 6 && !ehFeriado(d.toISOString().slice(0, 10))) restam--;
  }
  return d.getTime();
}

/**
 * Situação do SLA de uma trilha — `null` quando já finalizada ou sem data de início. Mesma conta do
 * slaInfo() da página antiga: o prazo anda junto com o tempo parado em Agendado/Aguardando cliente.
 */
export function slaDaTrilha({ inicioMs, urgencia, fase, faseManual, pausaDesde, pausaAcumulado }, agora, pausadas) {
  if (!inicioMs || FASES_FINAIS.has(fase)) return null;
  const regua = REGUA_SLA[urgencia] || REGUA_SLA.normal;
  let pausados = Number(pausaAcumulado) || 0;
  const pausadoAgora = pausadas.has(faseManual);
  if (pausadoAgora && pausaDesde) pausados += diasUteisEntre(pausaDesde, agora);
  const limiteMs = adicionarDiasUteis(inicioMs, regua + pausados);
  const atrasado = agora > limiteMs;
  const restantes = atrasado ? -diasUteisEntre(limiteMs, agora) : diasUteisEntre(agora, limiteMs);
  return {
    limiteMs,
    regua,
    diasUteisRestantes: restantes,
    status: pausadoAgora ? 'pausado' : (atrasado ? 'atrasado' : (restantes <= 2 ? 'proximo' : 'no_prazo')),
  };
}

/**
 * Lê um projeto e seus itens: quais trilhas ele tem, a fase de cada uma (manual, senão derivada dos
 * itens) e o progresso. `subtasks` são as tasks cruas dos itens (com description).
 */
export function analisarProjeto(task, subtasks, deps) {
  const estado = parseWaipeState(task.description);
  const entregues = new Set(Array.isArray(estado.concluidos) ? estado.concluidos.map(String) : []);
  const itens = (subtasks || []).map((s) => {
    const e = parseWaipeState(s.description);
    const trilha = trilhaDoItem(e);
    const fase = e.tipo === 'solucao' ? (deps.FASES_ITEM_VALIDAS.has(e.fase) ? e.fase : 'nao_iniciado') : null;
    // Treinamento de unidade de grupo (que não é a principal) é do grupo: não conta no progresso nem trava a entrega.
    const coberto = itemCobertoPeloGrupo(estado, e);
    return {
      id: s.id,
      nome: String(s.name || '').slice(0, 120),
      trilha,
      tipo: e.tipo === 'solucao' ? 'solucao' : 'agente',
      fase,
      validacao: e.tipo === 'solucao' ? null : ((e.validacao || {}).status || 'pendente'),
      concluido: coberto || itemConcluido(e, fase, entregues.has(String(s.id))),
      coberto,
    };
  });
  const trilhas = TRILHAS.filter((t) => itens.some((i) => i.trilha === t));
  // Projeto ainda sem nenhum item: só existe a trilha padrão (é o comportamento da página antiga).
  if (!trilhas.length) trilhas.push('padrao');

  const solucoes = (t) => itens.filter((i) => i.trilha === t && i.tipo === 'solucao' && !i.coberto).map((i) => i.fase);
  const nAgentes = itens.filter((i) => i.tipo === 'agente').length;
  // A fase derivada do Waipe compara agentes entregues com o total de agentes: só ids de agente entram na conta
  // (a lista `concluidos` do projeto também guarda soluções entregues, que não podem completar os agentes).
  const idsAgentes = new Set(itens.filter((i) => i.tipo === 'agente').map((i) => i.id));
  const estadoDosAgentes = { ...estado, concluidos: [...entregues].filter((id) => idsAgentes.has(id)) };
  const faseWaipeSintetica = deps.faseWaipeDerivada(estadoDosAgentes, nAgentes);
  const valida = (f) => (deps.FASES_ITEM_VALIDAS.has(f) ? f : null);
  const fases = {
    padrao: valida(estado[CAMPOS.padrao.manual]) || deps.derivarFaseProjeto(solucoes('padrao')),
    waipe: valida(estado[camposDaTrilha('waipe', trilhas).manual])
      || deps.derivarFaseProjeto(faseWaipeSintetica ? [...solucoes('waipe'), faseWaipeSintetica] : solucoes('waipe')),
  };
  const progresso = {};
  for (const t of TRILHAS) {
    const doTrilha = itens.filter((i) => i.trilha === t && !i.coberto);
    progresso[t] = { total: doTrilha.length, concluidos: doTrilha.filter((i) => i.concluido).length };
  }
  return { estado, itens, trilhas, fases, progresso };
}

/**
 * Nova gravação de estado quando a fase de UMA trilha muda: mesma conta da página antiga para
 * pausa de SLA e data de fim, aplicada nos campos da trilha. O projeto inteiro só finaliza (status
 * "concluído" + dataFimReal) quando TODAS as trilhas que ele tem estiverem em entregue/cancelado.
 */
export function transicaoFase({ estado, statusAtual, trilha, novaFase, trilhasDoProjeto, fasesEfetivas, agora, pausadas }) {
  const c = camposDaTrilha(trilha, trilhasDoProjeto);
  const faseAntiga = estado[c.manual] || null;
  const estavaPausado = pausadas.has(faseAntiga);
  const estaPausado = pausadas.has(novaFase);
  const fimTrilha = { ...(estado.fimTrilha || {}) };
  fimTrilha[trilha] = FASES_FINAIS.has(novaFase) ? (fimTrilha[trilha] || agora) : null;

  const novoEstado = {
    ...estado,
    [c.manual]: novaFase,
    [c.desde]: estaPausado ? (estavaPausado ? (estado[c.desde] || agora) : agora) : null,
    [c.acumulado]: (!estaPausado && estavaPausado && estado[c.desde])
      ? (Number(estado[c.acumulado]) || 0) + diasUteisEntre(estado[c.desde], agora)
      : (Number(estado[c.acumulado]) || 0),
    fimTrilha,
  };

  const todasFinais = trilhasDoProjeto.every((t) => FASES_FINAIS.has(t === trilha ? novaFase : fasesEfetivas[t]));
  let status = null;
  if (todasFinais) {
    novoEstado.dataFimReal = estado.dataFimReal || agora;
    if (statusAtual !== 'concluído') status = 'concluído';
  } else {
    // Reabrir: sai do "concluído" e limpa a data de fim, como a página antiga faz.
    if (statusAtual === 'concluído') status = 'in progress';
    else if (statusAtual === 'pendente') status = 'in progress';
    novoEstado.dataFimReal = null;
  }
  return { estado: novoEstado, status };
}

/** Situação de um projeto numa trilha, pelas mesmas regras do card (fase, se já acabou, se saiu da janela de 90 dias). */
function situacaoNaTrilha(p, a, trilha, agora) {
  const aberto = (p.status?.status || '') !== 'concluído';
  let fase = a.fases[trilha];
  // Projeto fechado pelo status nativo, mas com fase que não diz isso: mostra em Entregue.
  if (!aberto && !FASES_FINAIS.has(fase)) fase = 'entregue';
  const final = FASES_FINAIS.has(fase);
  const fimEm = Number(a.estado.fimTrilha?.[trilha]) || Number(a.estado.dataFimReal) || Number(p.date_updated) || 0;
  return { aberto, fase, final, fimEm, foraDaJanela: final && agora - fimEm > JANELA_FINALIZADOS_MS };
}

/** Ordem de preferência da fase mostrada no cartão do grupo quando o representante já terminou e outras unidades não. */
const PRIORIDADE_FASE_GRUPO = ['em_andamento', 'aguardando_interno', 'aguardando_cliente', 'agendado', 'nao_iniciado'];

/**
 * Cards de uma trilha, a partir da lista crua (projetos + subtasks juntos), só dos projetos migrados.
 *
 * GRUPOS: projetos ligados por `estado.grupo` (matriz e filiais) viram UM cartão, o do representante (o principal, ou, se ele
 * não está nesta trilha/painel, o mais antigo que está). As outras unidades ficam em `card.grupo.unidades` (com o card de cada
 * uma, para abrir o projeto). Reuniões e "última atividade" das unidades são creditadas ao representante, então kickoff,
 * aviso de parado e não comparecimento valem pelo grupo, não por CNPJ. Devolve também `tasks` e `reservas` já ajustadas
 * para o sino (eventosDoSino).
 */
export function construirCardsHub({ tasks, trilha, sessao, agora = Date.now(), deps, reservas = [] }) {
  const projetos = tasks.filter((t) => !t.parent);
  const subsPorProjeto = new Map();
  for (const t of tasks) {
    if (!t.parent) continue;
    if (!subsPorProjeto.has(t.parent)) subsPorProjeto.set(t.parent, []);
    subsPorProjeto.get(t.parent).push(t);
  }

  const analises = [];
  for (const p of projetos) {
    const a = analisarProjeto(p, subsPorProjeto.get(p.id) || [], deps);
    if (a.estado.etapaAtual === 'proposta') continue; // proposta ainda não é implantação
    analises.push({ p, a, grupo: sanearGrupo(a.estado.grupo) });
  }

  // Grupos com 2 ou mais unidades (um grupo que sobrou com 1 projeto é tratado como projeto comum).
  const membrosPorGrupo = new Map();
  for (const it of analises) {
    if (!it.grupo) continue;
    if (!membrosPorGrupo.has(it.grupo.id)) membrosPorGrupo.set(it.grupo.id, []);
    membrosPorGrupo.get(it.grupo.id).push(it);
  }
  const grupos = new Map();
  for (const [gid, membros] of membrosPorGrupo) {
    if (membros.length < 2) { membros.forEach((m) => { m.grupo = null; }); continue; }
    membros.sort((x, y) => (Number(x.p.date_created) || 0) - (Number(y.p.date_created) || 0));
    const principal = membros.find((m) => m.grupo.principal) || membros[0];
    const elegiveis = membros.filter((m) => m.a.estado.painelHub && m.a.trilhas.includes(trilha) && !situacaoNaTrilha(m.p, m.a, trilha, agora).foraDaJanela);
    const rep = elegiveis.includes(principal) ? principal : (elegiveis[0] || null);
    grupos.set(gid, { id: gid, membros, principal, rep });
    membros.forEach((m) => { m.grupoInfo = grupos.get(gid); });
  }

  // Quem é representante de quem + créditos de reunião/atividade para o sino.
  const repDe = new Map();
  const ultimaAtividade = new Map();
  for (const g of grupos.values()) {
    if (!g.rep) continue;
    for (const m of g.membros) if (m !== g.rep) repDe.set(m.p.id, g.rep.p.id);
    ultimaAtividade.set(g.rep.p.id, Math.max(...g.membros.map((m) => Number(m.p.date_updated) || 0)));
  }
  const trocarProjetoNaReserva = (r) => {
    const alvo = repDe.get(projetoDaDescricaoReserva(r.description));
    return alvo ? { ...r, description: String(r.description).replace(/(\*{0,2}Projeto:\*{0,2}\s*)\S+/, `$1${alvo}`) } : r;
  };
  const reservasDoSino = repDe.size ? reservas.map(trocarProjetoNaReserva) : reservas;
  const tasksDoSino = ultimaAtividade.size ? tasks.map((t) => (ultimaAtividade.has(t.id) ? { ...t, date_updated: String(ultimaAtividade.get(t.id)) } : t)) : tasks;

  const cartoes = new Map();
  const naoMigrados = [];
  const montarCard = (it) => {
    const { p, a } = it;
    const sit = situacaoNaTrilha(p, a, trilha, agora);
    const { fase, final, fimEm } = sit;
    const c = camposDaTrilha(trilha, a.trilhas);
    const urgencia = deps.sanearUrgencia(a.estado.urgencia);
    const sla = slaDaTrilha({
      inicioMs: Number(a.estado.dataInicioReal) || null,
      urgencia,
      fase,
      faseManual: a.estado[c.manual] || null,
      pausaDesde: Number(a.estado[c.desde]) || null,
      pausaAcumulado: a.estado[c.acumulado],
    }, agora, deps.FASES_SLA_PAUSADAS);

    // Kickoff: só na trilha padrão e só nos projetos que entraram no processo (`estado.kickoff`). Enquanto o
    // kickoff não é agendado o SLA é o dele; depois, o card fica sem SLA até existir cronograma combinado.
    const kickoffEstado = trilha === 'padrao' ? sanearKickoff(a.estado.kickoff) : null;
    let kickoff = null;
    let slaCard = sla;
    if (kickoffEstado && !final) {
      // O representante enxerga as reuniões de todas as unidades (reservasDoSino); as demais só as próprias.
      kickoff = { ...etapaDoKickoff(p.id, repDe.has(p.id) ? reservas : reservasDoSino), iniciadoEm: kickoffEstado.iniciadoEm };
      slaCard = kickoff.etapa === 'a_agendar' ? slaDoKickoff({ iniciadoEm: kickoffEstado.iniciadoEm, urgencia }, agora) : null;
      kickoff.sla = slaCard;
    }

    const outraTrilha = TRILHAS.find((t) => t !== trilha);
    const ismIds = deps.ismIdsDoProjeto(p, a.estado);
    return {
      id: p.id,
      cliente: String(a.estado.cliente || p.name || '').slice(0, 120),
      status: p.status?.status || '',
      csm: csmDaDescricaoImplantacao(p.description),
      ism: deps.nomesIsm(ismIds.map((id) => ({ id }))),
      ismIds,
      urgencia,
      trilhas: a.trilhas,
      fase,
      progresso: a.progresso[trilha],
      sla: slaCard,
      kickoff,
      cronograma: trilha === 'padrao' ? resumoCronograma(a.estado.cronograma) : null,
      fimEm: final ? fimEm : null,
      outra: a.trilhas.includes(outraTrilha)
        ? { trilha: outraTrilha, fase: a.fases[outraTrilha], progresso: a.progresso[outraTrilha] }
        : null,
      itens: a.itens.map((i) => ({ id: i.id, nome: i.nome, trilha: i.trilha, fase: i.fase, validacao: i.validacao, concluido: i.concluido, coberto: !!i.coberto })),
      temMensagemNova: deps.temMensagemNovaParaViewer(a.estado, sessao),
      ultimaMensagemEm: Number(a.estado.ultimaMensagemClienteEm) || null,
      alertas: alertasDaTask(p).alertas,
      dataCriacao: Number(p.date_created) || null,
      dataInicioReal: Number(a.estado.dataInicioReal) || null,
    };
  };

  for (const it of analises) {
    const { p, a } = it;
    if (a.estado.unificadoCom) continue; // projeto encerrado porque foi unificado a outro: o cartão é o do destino
    const aberto = (p.status?.status || '') !== 'concluído';
    if (!a.estado.painelHub) {
      if (aberto) {
        const g = it.grupoInfo;
        const grupoMigrado = !!g && g.membros.some((m) => m.a.estado.painelHub);
        // Grupo inteiro ainda no painel antigo: uma linha só, pelo principal (migrar leva o grupo todo).
        if (g && !grupoMigrado && it !== g.principal) continue;
        naoMigrados.push({
          id: p.id,
          cliente: String(a.estado.cliente || p.name || '').slice(0, 120),
          trilhas: g && !grupoMigrado ? TRILHAS.filter((t) => g.membros.some((m) => m.a.trilhas.includes(t))) : a.trilhas,
          ism: deps.nomesIsm(deps.ismIdsDoProjeto(p, a.estado).map((id) => ({ id }))),
          csm: csmDaDescricaoImplantacao(p.description),
          grupo: g ? { id: g.id, total: g.membros.length, doGrupoTodo: !grupoMigrado } : null,
        });
      }
      continue;
    }
    if (!a.trilhas.includes(trilha)) continue;
    if (situacaoNaTrilha(p, a, trilha, agora).foraDaJanela) continue; // fora dos últimos 90 dias
    cartoes.set(p.id, montarCard(it));
  }

  // Monta o bloco `grupo` do cartão do representante e anexa a referência nos cartões das outras unidades.
  const pessoasUnicas = (xs) => [...new Set(xs.filter(Boolean))];
  for (const g of grupos.values()) {
    if (!g.rep) continue;
    const repCard = cartoes.get(g.rep.p.id);
    if (!repCard) continue;
    const unidades = g.membros.map((m) => {
      const temTrilha = m.a.trilhas.includes(trilha);
      const sit = temTrilha ? situacaoNaTrilha(m.p, m.a, trilha, agora) : null;
      const card = m === g.rep ? null : (cartoes.get(m.p.id) || null);
      if (card) card.grupo = { id: g.id, principalId: g.principal.p.id, ehPrincipal: m === g.principal, representanteId: g.rep.p.id, total: g.membros.length };
      return {
        id: m.p.id,
        cliente: String(m.a.estado.cliente || m.p.name || '').slice(0, 120),
        cnpj: String(m.a.estado.cnpj || '').replace(/\D/g, '').slice(0, 14),
        csm: csmDaDescricaoImplantacao(m.p.description),
        ism: deps.nomesIsm(deps.ismIdsDoProjeto(m.p, m.a.estado).map((id) => ({ id }))),
        trilhas: m.a.trilhas,
        fase: sit ? sit.fase : null,
        final: sit ? sit.final : false,
        aberta: (m.p.status?.status || '') !== 'concluído',
        progresso: temTrilha ? m.a.progresso[trilha] : null,
        painelHub: !!m.a.estado.painelHub,
        principal: m === g.principal,
        representante: m === g.rep,
        card,
      };
    });
    const doGrupo = unidades.map((u) => u.card || (u.representante ? repCard : null)).filter(Boolean);
    const progresso = unidades.reduce((s, u) => (u.progresso ? { total: s.total + u.progresso.total, concluidos: s.concluidos + u.progresso.concluidos } : s), { total: 0, concluidos: 0 });
    const csms = pessoasUnicas(unidades.map((u) => u.csm));
    repCard.grupo = {
      id: g.id,
      principalId: g.principal.p.id,
      representanteId: g.rep.p.id,
      ehPrincipal: g.rep === g.principal,
      total: unidades.length,
      abertas: unidades.filter((u) => u.aberta && !u.final).length,
      entregues: unidades.filter((u) => !u.aberta || u.final).length,
      progresso,
      csms,
      csmDivergente: csms.length > 1,
      unidades,
    };
    // Cartão do grupo: mensagem nova e alertas valem para qualquer unidade.
    repCard.temMensagemNova = doGrupo.some((c) => c.temMensagemNova);
    repCard.ultimaMensagemEm = Math.max(0, ...doGrupo.map((c) => Number(c.ultimaMensagemEm) || 0)) || null;
    repCard.alertas = pessoasUnicas(doGrupo.flatMap((c) => c.alertas || []));
    // O representante já terminou mas há unidades em andamento: o cartão não pode ir para Entregue.
    if (FASES_FINAIS.has(repCard.fase)) {
      const abertas = doGrupo.filter((c) => c !== repCard && !FASES_FINAIS.has(c.fase));
      const escolhida = abertas.sort((x, y) => PRIORIDADE_FASE_GRUPO.indexOf(x.fase) - PRIORIDADE_FASE_GRUPO.indexOf(y.fase))[0];
      if (escolhida) { repCard.fase = escolhida.fase; repCard.sla = escolhida.sla; repCard.fimEm = null; }
    }
  }

  const cards = [...cartoes.values()].filter((c) => !repDe.has(c.id));
  return { cards, naoMigrados, tasks: tasksDoSino, reservas: reservasDoSino };
}

/**
 * Análises que pedem atenção entram em `card.analises` (o sino e o planejador só leem daí). O grupo de CNPJs tem um card só:
 * a análise de qualquer unidade vai para o card do representante. Falha na leitura não derruba o quadro.
 */
async function anexarAnalisesAosCards(cards, tasks, agora) {
  try {
    const projetos = tasks.filter((t) => !t.parent).map((t) => {
      const e = parseWaipeState(t.description);
      return { id: t.id, idNucleo: e.idNucleo, cnpj: e.cnpj };
    });
    const mapa = await analisesDoSinoPorProjeto(projetos, { agora });
    if (!mapa.size) return;
    const cardDe = new Map();
    for (const c of cards) {
      cardDe.set(c.id, c);
      for (const u of c.grupo?.unidades || []) if (!cardDe.has(u.id)) cardDe.set(u.id, c);
    }
    for (const [projetoId, lista] of mapa) {
      const c = cardDe.get(projetoId);
      if (c) c.analises = [...(c.analises || []), ...lista];
    }
  } catch (e) {
    console.error(`[implantacoes-hub] análises do sino falharam: ${e?.status || e?.name}`);
  }
}

const AVISO_ANALISE = {
  'entregar': { titulo: 'Análise pronta para entregar ao cliente', texto: 'Aprovada: falta repassar o resultado ao cliente' },
  'interacao pendente': { titulo: 'Análise: o time técnico espera seu retorno', texto: 'Interação pendente' },
  'falta de dados': { titulo: 'Análise: faltam dados do cliente', texto: 'O time técnico pediu mais informações' },
  'publicado': { titulo: 'Análise publicada', texto: 'Já está em produção' },
  'finalizado': { titulo: 'Análise finalizada', texto: 'Encerrada pelo time técnico' },
  'cancelado': { titulo: 'Análise cancelada', texto: 'Cancelada' },
};

/** Eventos do sino: SLA estourado, mensagem nova do cliente, projeto parado e não comparecimento. */
export function eventosDoSino({ cards, tasks, reservas, agora = Date.now(), deps }) {
  const eventos = [];
  const abertos = cards.filter((c) => !FASES_FINAIS.has(c.fase));
  const porId = new Map(abertos.map((c) => [c.id, c]));
  const dataBr = (ms) => new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
  for (const c of abertos) {
    if (c.kickoff?.etapa === 'realizado' && !c.cronograma) {
      eventos.push({
        id: `cron:${c.id}:planejar`,
        tipo: 'cronograma', titulo: 'Kickoff realizado: planejar o cronograma', projetoId: c.id, cliente: c.cliente,
        texto: 'Use a aba Cronograma para montar o plano com o cliente', data: c.kickoff.realizadoEm || agora,
      });
    }
    if (c.cronograma?.ajustesAbertos) {
      eventos.push({
        id: `cron:${c.id}:ajuste:${c.cronograma.pedidoAbertoEm}`,
        tipo: 'cronograma', titulo: 'Cliente pediu ajuste no cronograma', projetoId: c.id, cliente: c.cliente,
        texto: String(c.cronograma.pedidoAbertoTexto || '').slice(0, 140), data: c.cronograma.pedidoAbertoEm || agora,
      });
    }
    if (c.cronograma?.aceitoEm && agora - c.cronograma.aceitoEm <= JANELA_EVENTOS_MS) {
      eventos.push({
        id: `cron:${c.id}:aceito:${c.cronograma.aceitoEm}`,
        tipo: 'cronograma', titulo: 'Cliente confirmou o cronograma', projetoId: c.id, cliente: c.cliente,
        texto: `Versão ${c.cronograma.versao}`, data: c.cronograma.aceitoEm,
      });
    }
    if (c.kickoff?.etapa === 'a_agendar') {
      // O prazo do kickoff substitui o aviso genérico de SLA enquanto o kickoff não está agendado.
      const k = c.kickoff, s = k.sla;
      if (s?.status === 'atrasado') {
        eventos.push({
          id: `kickoff:${c.id}:atrasado:${new Date(s.limiteMs).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })}`,
          tipo: 'kickoff', titulo: k.faltou ? 'Kickoff: cliente não compareceu' : 'Kickoff sem agendar', projetoId: c.id, cliente: c.cliente,
          texto: `Prazo para agendar estourou há ${Math.abs(s.diasUteisRestantes)} dia(s) útil(eis)`, data: s.limiteMs,
        });
      } else if (s) {
        eventos.push({
          id: `kickoff:${c.id}:novo`,
          tipo: 'kickoff', titulo: k.faltou ? 'Kickoff: reagendar' : 'Projeto novo: agendar o kickoff', projetoId: c.id, cliente: c.cliente,
          texto: `Agendar até ${dataBr(s.limiteMs)}`, data: k.iniciadoEm || agora,
        });
      }
    } else if (c.sla?.status === 'atrasado') {
      eventos.push({
        id: `sla:${c.id}:${new Date(c.sla.limiteMs).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })}`,
        tipo: 'sla', titulo: 'SLA estourado', projetoId: c.id, cliente: c.cliente,
        texto: `Atrasado há ${Math.abs(c.sla.diasUteisRestantes)} dia(s) útil(eis)`, data: c.sla.limiteMs,
      });
    }
    for (const a of c.analises || []) {
      const av = AVISO_ANALISE[a.status];
      if (!av) continue;
      eventos.push({
        id: `analise:${a.id}:${a.status}`, // muda com o status: cada mudança volta como aviso novo
        tipo: 'analise', titulo: av.titulo, projetoId: c.id, cliente: c.cliente,
        texto: `${String(a.nome || '').slice(0, 90)}${a.jira ? ` · ${a.jira}` : ''} — ${av.texto}`, data: Number(a.atualizadaEm) || agora,
      });
    }
    if (c.temMensagemNova && c.ultimaMensagemEm && agora - c.ultimaMensagemEm <= JANELA_EVENTOS_MS) {
      eventos.push({
        id: `wa:${c.id}:${c.ultimaMensagemEm}`,
        tipo: 'whatsapp', titulo: 'Nova mensagem do cliente', projetoId: c.id, cliente: c.cliente,
        texto: 'O cliente respondeu no WhatsApp', data: c.ultimaMensagemEm,
      });
    }
  }
  const tarefasDosAbertos = tasks.filter((t) => !t.parent && porId.has(t.id));
  for (const a of deps.atividadesVirtuaisParadas(tarefasDosAbertos, reservas)) {
    const t = tarefasDosAbertos.find((x) => x.id === a.projetoId);
    eventos.push({
      id: `parado:${a.projetoId}:${Number(t?.date_updated) || 0}`,
      tipo: 'parado', titulo: 'Projeto parado', projetoId: a.projetoId, cliente: porId.get(a.projetoId)?.cliente || a.cliente,
      texto: `Sem interação há ${a.diasUteis} dias úteis`, data: Number(t?.date_updated) || agora,
    });
  }
  const idsAbertos = new Set(porId.keys());
  for (const a of deps.atividadesVirtuaisNaoComparecimento(reservas, idsAbertos)) {
    const r = reservas.find((x) => `nao_compareceu:${x.id}` === a.id);
    eventos.push({
      id: a.id,
      tipo: 'nao_compareceu', titulo: 'Reunião sem comparecimento', projetoId: a.projetoId,
      cliente: porId.get(a.projetoId)?.cliente || a.cliente, texto: 'Marcada como não compareceu e ainda sem reagendar',
      data: Number(r?.due_date) || Number(r?.start_date) || agora,
    });
  }
  return eventos.sort((x, y) => y.data - x.data).slice(0, 60);
}

// ── Ações HTTP ───────────────────────────────────────────────────────────────

async function corpoJson(req, res) {
  try {
    return await lerCorpo(req);
  } catch (e) {
    if (e instanceof ErroCorpo) { erro(res, 400, 'corpo_invalido', e.message); return null; }
    throw e;
  }
}

async function listarHub(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_LEITURA.has(sessao.nivel)) {
    return erro(res, 403, 'nivel_nao_permitido', 'Este perfil não tem acesso ao painel de Implantações.');
  }
  const trilha = req.query?.trilha === 'waipe' ? 'waipe' : 'padrao';
  const [tasks, reservas] = await Promise.all([listarImplantacoes(), listarReservas()]);
  const agora = Date.now();
  const { cards, naoMigrados, tasks: tasksDoSino, reservas: reservasDoSino } = construirCardsHub({ tasks, trilha, sessao, agora, deps, reservas });
  await anexarAnalisesAosCards(cards, tasks, agora);
  const eventos = eventosDoSino({ cards, tasks: tasksDoSino, reservas: reservasDoSino, agora, deps });
  return res.status(200).json({
    trilha,
    agora,
    nivel: sessao.nivel,
    nome: sessao.nome || '',
    ismId: sessao.ismId || null,
    csmSessao: sessao.csm || null,
    cards,
    eventos,
    // Só a gestão escolhe o que migra; os demais nem recebem a lista.
    naoMigrados: sessao.nivel === 'gestao' ? naoMigrados : [],
  });
}

// ── Planejar meu dia (ISM) ───────────────────────────────────────────────
// Mesma mecânica do planejamento de Cancelamentos/Acompanhamento (planejar-dia.js), com as atividades do processo de
// implantação (planejar-implantacao.js). Nada é gravado: o plano e o "feito" ficam no navegador de quem usa.
const NIVEIS_PLANEJAR = new Set(['gestao', 'ism']);
const ISM_PADRAO_ID = 48933858; // Erica: responsável padrão quando o projeto não tem ISM definido

const RESERVA_ABERTA = (r) => !['cancelado', 'reagendado', 'compareceu', 'nao_compareceu'].includes(String(statusDaDescricaoReserva(r.description)).toLowerCase());

/** Para quem é o plano: o ISM logado; a Gestão escolhe (Erica por padrão). */
function ismDoPlano(sessao, pedido) {
  if (sessao.nivel === 'ism') return Number(sessao.ismId) || null;
  const id = Number(pedido);
  return ISM_OPCOES.some((o) => o.id === id) ? id : ISM_PADRAO_ID;
}

/** Reuniões do painel (agendadas) do ISM no dia, em minutos desde 00:00, sem repetir as que já estão na agenda do Google. */
function reunioesDoPainelNoDia(reservas, ismId, data, eventosGoogle) {
  const ini = meiaNoite(data), fim = ini + 86400000;
  const out = [];
  for (const r of reservas) {
    if (!RESERVA_ABERTA(r)) continue;
    const resp = Number(r.assignees?.[0]?.id) || Number(responsavelDaDescricaoReserva(r.description)) || null;
    if (resp !== ismId) continue;
    const a = Number(r.start_date), b = Number(r.due_date) || a + 3600000;
    if (!a || a < ini || a >= fim) continue;
    const ia = Math.max(0, Math.round((a - ini) / 60000)), ib = Math.min(24 * 60, Math.round((Math.max(b, a + 900000) - ini) / 60000));
    if (ib <= ia) continue;
    // O painel cria o evento no Google: se já veio de lá (mesmo início, até 10 min de diferença), não conta duas vezes.
    if ((eventosGoogle || []).some((e) => Math.abs((hm(e.inicio) ?? -999) - ia) <= 10)) continue;
    out.push({ inicio: fmt(ia), fim: fmt(ib), titulo: primeiraLinha(r.name || 'Reunião', 80), doPainel: true });
  }
  return out.sort((x, y) => x.inicio.localeCompare(y.inicio));
}

async function planejarImplantacaoOpcoes(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_PLANEJAR.has(sessao.nivel)) return erro(res, 403, 'nivel_nao_permitido', 'O planejamento do dia é do ISM (e da Gestão, para acompanhar).');
  const data = isoValido(req.query?.data) ? req.query.data : partesBrasilia(Date.now()).iso;
  const ismId = ismDoPlano(sessao, req.query?.ismId);
  if (!ismId) return erro(res, 403, 'nivel_nao_permitido', 'Perfil sem ISM definido.');
  const ehMeu = sessao.nivel === 'ism' && Number(sessao.ismId) === ismId;
  const [agenda, reservas] = await Promise.all([ehMeu ? eventosDaAgenda(sessao.nome, data) : Promise.resolve({ conectada: false, eventos: [] }), listarReservas()]);
  const doPainel = reunioesDoPainelNoDia(reservas, ismId, data, agenda.eventos);
  return res.status(200).json({
    nivel: sessao.nivel, nome: sessao.nome || '', data, ismId, minhaAgenda: ehMeu,
    isms: sessao.nivel === 'gestao' ? ISM_OPCOES : [],
    agenda: { ...agenda, eventos: [...agenda.eventos, ...doPainel] },
  });
}

async function planejarImplantacao(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_PLANEJAR.has(sessao.nivel)) return erro(res, 403, 'nivel_nao_permitido', 'O planejamento do dia é do ISM (e da Gestão, para acompanhar).');
  const corpo = await corpoJson(req, res);
  if (!corpo) return undefined;
  const hoje = partesBrasilia(Date.now()).iso;
  const data = isoValido(corpo.data) ? corpo.data : hoje;
  if (data < hoje) return erro(res, 400, 'data', 'Escolha hoje ou um dia à frente.');
  const inicioDia = lerHorario(corpo.inicioDia, 8 * 60), fimDia = lerHorario(corpo.fimDia, 18 * 60);
  const almoco = { inicio: lerHorario(corpo.almoco?.inicio, 12 * 60), fim: lerHorario(corpo.almoco?.fim, 13 * 60 + 30) };
  if (fimDia - inicioDia < 60) return erro(res, 400, 'horario', 'O expediente precisa ter pelo menos 1 hora.');
  if (almoco.fim < almoco.inicio) return erro(res, 400, 'almoco', 'O fim do almoço precisa ser depois do início.');
  const compromissos = (Array.isArray(corpo.compromissos) ? corpo.compromissos : []).slice(0, 30)
    .map((c) => ({ inicio: hm(c?.inicio), fim: hm(c?.fim), titulo: primeiraLinha(c?.titulo || 'Compromisso', 80) }))
    .filter((c) => c.inicio != null && c.fim != null && c.fim > c.inicio);
  const pendentes = new Set((Array.isArray(corpo.pendentes) ? corpo.pendentes : []).slice(0, 300).map(String));
  const concluidos = new Set((Array.isArray(corpo.concluidos) ? corpo.concluidos : []).slice(0, 300).map(String));
  const ismId = ismDoPlano(sessao, corpo.ismId);
  if (!ismId) return erro(res, 403, 'nivel_nao_permitido', 'Perfil sem ISM definido.');

  const [tasks, reservas] = await Promise.all([listarImplantacoes(), listarReservas()]);
  const agora = Date.now();
  const { cards, tasks: tasksDoSino, reservas: reservasDoSino } = construirCardsHub({ tasks, trilha: 'padrao', sessao, agora, deps, reservas });
  await anexarAnalisesAosCards(cards, tasks, agora);
  const eventos = eventosDoSino({ cards, tasks: tasksDoSino, reservas: reservasDoSino, agora, deps });
  const itens = itensDoPlano({ cards, eventos, ismId, data, agora, pendentes, concluidos, ismPadraoId: ISM_PADRAO_ID });
  for (const it of itens) if (!it.minutos) it.minutos = MIN[it.tipo] || 10;

  const agoraMin = data === hoje ? Math.round((agora - meiaNoite(data)) / 60000) : null;
  const plano = montarPlano(itens, { inicioDia, fimDia, almoco, compromissos, agoraMin });
  const agendados = plano.blocos.reduce((s, b) => s + b.itens.length, 0);
  const grupos = new Set(itens.filter((i) => i.grupoTotal > 1).map((i) => i.casoId));
  return res.status(200).json({
    data, ismId, geradoEm: agora,
    blocos: plano.blocos, naoCoube: plano.naoCoube,
    resumo: { candidatos: itens.length, agendados, naoCoube: plano.naoCoube.length, livresMin: plano.livresMin, grupos: grupos.size },
  });
}

async function conectarAgendaImplantacao(res, sessao) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_PLANEJAR.has(sessao.nivel)) return erro(res, 403, 'nivel_nao_permitido', 'Sem acesso.');
  try {
    res.setHeader('Location', urlAutorizacaoGoogle('agenda', sessao.nome));
  } catch (e) {
    if (e instanceof ErroConfigGoogle) return erro(res, 500, 'google_nao_configurado', 'Integração com o Google ainda não foi configurada.');
    throw e;
  }
  return res.status(302).end();
}

/**
 * Gerente de contas do cliente na Carteira CSM do ClickUp (fonte da verdade: o painel antigo só fazia rodízio manual).
 * 1 chamada filtrada. Cliente fora da Carteira, sem gerente ou falha de leitura = null: a migração segue sem mexer no CSM.
 */
async function gerenteDaCarteira(estado) {
  try {
    const c = await carteiraPorIdOuDocumento({ idNucleo: estado.idNucleo, documento: estado.cnpj });
    return String(c?.gerente || '').trim() || null;
  } catch (e) {
    console.error(`[implantacoes-hub] carteira falhou na migração: ${e?.status || e?.name}`);
    return null;
  }
}

/** Troca (ou cria) a linha "**CSM:**" do texto livre do projeto. */
function comCsm(textoLivre, csm) {
  return /\*{0,2}CSM:\*{0,2}\s*.+/.test(textoLivre)
    ? textoLivre.replace(/(\*{0,2}CSM:\*{0,2}\s*).+/, (_, pre) => pre + csm)
    : `**CSM:** ${csm}\n\n${textoLivre}`;
}

async function migrarHub(req, res, sessao) {
  res.setHeader('Cache-Control', 'no-store');
  if (sessao.nivel !== 'gestao') return erro(res, 403, 'somente_gestao', 'Só a Gestão escolhe os projetos do novo painel.');
  const corpo = await corpoJson(req, res);
  if (!corpo) return undefined;
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');
  const { pai } = await obterTaskComSubtasks(corpo.id).catch(() => ({ pai: null }));
  if (!pai || String(pai.list?.id || '') !== LISTA_IMPLANTACOES_WAIPE || pai.parent) {
    return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  }
  const estado = parseWaipeState(pai.description);
  if (estado.etapaAtual === 'proposta') return erro(res, 400, 'ainda_proposta', 'Proposta ainda não é um projeto de implantação.');
  const migrar = corpo.migrar !== false;
  // `soNoNovo`: além de migrar, esconde o projeto do painel antigo (só vale para quem está migrado). Omitido = não muda.
  const soNoNovo = typeof corpo.soNoNovo === 'boolean' ? corpo.soNoNovo : null;
  // Projeto de um grupo: migrar (ou devolver ao painel antigo) leva todas as unidades juntas.
  const alvos = [{ pai, estado }];
  const g = sanearGrupo(estado.grupo);
  if (g) {
    const todas = await listarImplantacoes();
    for (const t of todas) {
      if (t.parent || t.id === pai.id) continue;
      const e = parseWaipeState(t.description);
      if (sanearGrupo(e.grupo)?.id === g.id) alvos.push({ pai: t, estado: e });
    }
  }
  // Ao migrar, o gerente de contas passa a ser o da Carteira CSM (grupo: o do principal vale para todas as unidades).
  const csmDaCarteira = new Map();
  if (migrar) {
    const principal = alvos.find((a) => sanearGrupo(a.estado.grupo)?.principal) || alvos[0];
    const doGrupo = g ? await gerenteDaCarteira(principal.estado) : null;
    for (const alvo of alvos) {
      if (alvo.estado.etapaAtual === 'proposta') continue;
      csmDaCarteira.set(alvo.pai.id, g ? doGrupo : await gerenteDaCarteira(alvo.estado));
    }
  }
  const csm = { atualizados: [], semCarteira: [] };
  let n = 0;
  for (const alvo of alvos) {
    if (alvo.estado.etapaAtual === 'proposta') continue;
    const novoEstado = { ...alvo.estado, painelHub: migrar, painelHubEm: migrar ? (alvo.estado.painelHubEm || Date.now()) : null };
    if (!migrar) novoEstado.painelHubSoNovo = false;
    else if (soNoNovo !== null) novoEstado.painelHubSoNovo = soNoNovo;
    let descricao = alvo.pai.description;
    if (migrar) {
      const novo = csmDaCarteira.get(alvo.pai.id);
      const atual = csmDaDescricaoImplantacao(alvo.pai.description);
      if (!novo) csm.semCarteira.push(alvo.pai.id);
      else if (novo !== atual) {
        descricao = comCsm(contextoSemEstado(alvo.pai.description), novo);
        csm.atualizados.push({ id: alvo.pai.id, de: atual || null, para: novo });
      }
    }
    await atualizarTask(alvo.pai.id, { markdown_description: stringifyWaipeState(descricao, novoEstado) });
    n++;
  }
  return res.status(200).json({ ok: true, migrado: migrar, soNoNovo: migrar ? (soNoNovo === null ? undefined : soNoNovo) : false, unidades: n, ...(migrar ? { csm } : {}) });
}

async function moverFaseHub(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_ESCRITA.has(sessao.nivel)) return erro(res, 403, 'somente_leitura', 'Seu perfil tem acesso somente de leitura.');
  const corpo = await corpoJson(req, res);
  if (!corpo) return undefined;
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');
  if (!TRILHAS.includes(corpo.trilha)) return erro(res, 400, 'trilha_invalida', 'trilha inválida.');
  if (!deps.FASES_ITEM_VALIDAS.has(corpo.fase)) return erro(res, 400, 'fase_invalida', 'fase inválida.');

  const { pai, subtasks } = await obterTaskComSubtasks(corpo.id).catch(() => ({ pai: null, subtasks: [] }));
  if (!pai || String(pai.list?.id || '') !== LISTA_IMPLANTACOES_WAIPE || pai.parent) {
    return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  }
  // CSM abre qualquer projeto, mas só mexe nos da própria carteira (mesma regra da página antiga).
  if (sessao.nivel === 'csm' && !pertenceAoCsm(csmDaDescricaoImplantacao(pai.description), sessao.csm)) {
    return erro(res, 403, 'fora_da_carteira', 'Este projeto não está na sua carteira.');
  }
  const a = analisarProjeto(pai, subtasks, deps);
  if (!a.estado.painelHub) {
    return erro(res, 409, 'nao_migrado', 'Este projeto ainda está no painel antigo. A gestão precisa migrá-lo para o novo painel.');
  }
  if (!a.trilhas.includes(corpo.trilha)) {
    return erro(res, 400, 'trilha_sem_itens', 'Este projeto não tem itens nessa trilha.');
  }
  const faseAtualManual = a.estado[camposDaTrilha(corpo.trilha, a.trilhas).manual] || null;
  // Trava de finalização, por trilha: só entra em entregue/cancelado com todos os itens DA TRILHA
  // concluídos (mesmo critério de todosItensConcluidos, que a página antiga aplica ao projeto todo).
  if (FASES_FINAIS.has(corpo.fase) && corpo.fase !== faseAtualManual) {
    const brutosDaTrilha = subtasks.filter((s) => trilhaDoItem(parseWaipeState(s.description)) === corpo.trilha);
    if (!itensDaTrilhaConcluidos(brutosDaTrilha, a.estado)) {
      return erro(res, 400, 'itens_pendentes', 'Todos os itens desta trilha precisam estar Entregues ou Cancelados antes de finalizá-la.');
    }
  }
  const t = transicaoFase({
    estado: a.estado,
    statusAtual: pai.status?.status || '',
    trilha: corpo.trilha,
    novaFase: corpo.fase,
    trilhasDoProjeto: a.trilhas,
    fasesEfetivas: a.fases,
    agora: Date.now(),
    pausadas: deps.FASES_SLA_PAUSADAS,
  });
  const payload = { markdown_description: stringifyWaipeState(pai.description, t.estado) };
  if (t.status) payload.status = t.status;
  await atualizarTask(pai.id, payload);
  return res.status(200).json({ ok: true, fase: corpo.fase, projetoFinalizado: t.status === 'concluído' });
}


/**
 * Kickoff do projeto: `iniciar` e `remover` são da gestão (é ela quem decide quais projetos entram no
 * processo); `roteiro` marca/desmarca um passo do roteiro e é de quem edita o projeto.
 */
async function kickoffHub(req, res, sessao) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_ESCRITA.has(sessao.nivel)) return erro(res, 403, 'somente_leitura', 'Seu perfil tem acesso somente de leitura.');
  const corpo = await corpoJson(req, res);
  if (!corpo) return undefined;
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');
  if (!['iniciar', 'roteiro', 'remover', 'mensagem', 'auto'].includes(corpo.op)) return erro(res, 400, 'op_invalida', 'Operação inválida.');
  if (!['roteiro', 'mensagem', 'auto'].includes(corpo.op) && sessao.nivel !== 'gestao') {
    return erro(res, 403, 'somente_gestao', 'Só a Gestão inclui ou tira um projeto do processo de kickoff.');
  }
  const { pai } = await obterTaskComSubtasks(corpo.id).catch(() => ({ pai: null }));
  if (!pai || String(pai.list?.id || '') !== LISTA_IMPLANTACOES_WAIPE || pai.parent) {
    return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  }
  if (sessao.nivel === 'csm' && !pertenceAoCsm(csmDaDescricaoImplantacao(pai.description), sessao.csm)) {
    return erro(res, 403, 'fora_da_carteira', 'Este projeto não está na sua carteira.');
  }
  const estado = parseWaipeState(pai.description);
  if (!estado.painelHub && corpo.op !== 'auto') return erro(res, 409, 'nao_migrado', 'Este projeto ainda está no painel antigo.');

  let kickoff = sanearKickoff(estado.kickoff);
  if (corpo.op === 'iniciar') {
    if (!kickoff) kickoff = { iniciadoEm: Date.now(), roteiro: {} };
  } else if (corpo.op === 'remover') {
    kickoff = null;
  } else if (corpo.op === 'mensagem') {
    // Só registra que uma mensagem pronta foi enviada (o envio em si é o iniciar-conversa-umbler do Hub).
    if (!kickoff) return erro(res, 409, 'sem_kickoff', 'Este projeto não está no processo de kickoff.');
    const chave = String(corpo.chave || '');
    if (!CHAVE_MSG_RE.test(chave)) return erro(res, 400, 'chave_invalida', 'Mensagem inválida.');
    kickoff = { ...kickoff, mensagens: [...kickoff.mensagens, { chave, em: Date.now(), por: String(sessao.nome || '').slice(0, 60) }].slice(-40) };
  } else if (corpo.op === 'auto') {
    // Liga/desliga as mensagens automáticas de WhatsApp do kickoff só neste projeto (ver kickoff-automacao.js).
    if (!kickoff) return erro(res, 409, 'sem_kickoff', 'Este projeto não está no processo de kickoff.');
    const { auto, ...resto } = kickoff;
    kickoff = corpo.ligado === false ? { ...resto, auto: false } : resto;
  } else {
    if (!kickoff) return erro(res, 409, 'sem_kickoff', 'Este projeto não está no processo de kickoff.');
    const chave = String(corpo.chave || '');
    if (!CHAVE_ROTEIRO_RE.test(chave)) return erro(res, 400, 'chave_invalida', 'Passo do roteiro inválido.');
    const roteiro = { ...kickoff.roteiro };
    if (corpo.feito === true) {
      if (!(chave in roteiro) && Object.keys(roteiro).length >= ROTEIRO_MAX) return erro(res, 400, 'roteiro_cheio', 'Passos demais no roteiro.');
      roteiro[chave] = true;
    } else delete roteiro[chave];
    kickoff = { ...kickoff, roteiro };
  }
  await atualizarTask(pai.id, { markdown_description: stringifyWaipeState(pai.description, { ...estado, kickoff }) });
  return res.status(200).json({ ok: true, kickoff });
}

// ── Grupo de implantação ─────────────────────────────────────────────────────

const PERFIS_GRUPO = new Set(['gestao', 'ism', 'csm']);
const OPS_GRUPO = new Set(['criar', 'adicionar', 'remover', 'principal', 'csm', 'mover-item']);
const GRUPO_MAX_UNIDADES = 30;

const infoProjeto = (t) => { const estado = parseWaipeState(t.description); return { task: t, id: t.id, estado, grupo: sanearGrupo(estado.grupo) }; };
const projetoAberto = (i) => (i.task.status?.status || '') !== 'concluído' && i.estado.etapaAtual !== 'proposta';

/** Quem pode mexer numa unidade do grupo: gestão sempre; ISM se é ISM do projeto (ou ele não tem ISM); CSM se é da carteira. */
function podeMexerNaUnidade(sessao, info, deps) {
  if (sessao.nivel === 'gestao') return true;
  if (sessao.nivel === 'ism') {
    const ids = (deps.ismIdsDoProjeto(info.task, info.estado) || []).map(String);
    return !ids.length || ids.includes(String(sessao.ismId));
  }
  if (sessao.nivel === 'csm') return pertenceAoCsm(csmDaDescricaoImplantacao(info.task.description), sessao.csm);
  return false;
}

/** Grava o estado (e, se pedido, o gerente de contas) de um projeto. `mutar` recebe uma cópia do estado. */
async function gravarProjetoGrupo(info, mutar, csmNovo) {
  const novo = mutar({ ...info.estado });
  let texto = contextoSemEstado(info.task.description);
  if (csmNovo) {
    texto = /\*{0,2}CSM:\*{0,2}\s*.+/.test(texto)
      ? texto.replace(/(\*{0,2}CSM:\*{0,2}\s*).+/, (_, pre) => pre + csmNovo)
      : `**CSM:** ${csmNovo}\n\n${texto}`;
  }
  await atualizarTask(info.id, { markdown_description: stringifyWaipeState(texto, novo) });
}

/** Resumo enxuto de um projeto para a tela de grupo. */
const resumoProjetoGrupo = (i, deps) => ({
  id: i.id,
  cliente: String(i.estado.cliente || i.task.name || '').slice(0, 120),
  cnpj: String(i.estado.cnpj || '').replace(/\D/g, '').slice(0, 14),
  csm: csmDaDescricaoImplantacao(i.task.description),
  ism: deps.nomesIsm((deps.ismIdsDoProjeto(i.task, i.estado) || []).map((id) => ({ id }))),
  painelHub: !!i.estado.painelHub,
  criadoEm: Number(i.task.date_created) || 0,
});

/**
 * Sugestões de grupo. Sem `id`: conjuntos de projetos abertos, ainda sem grupo, que parecem do mesmo cliente
 * (mesmo CNPJ, mesma raiz de CNPJ ou nome parecido). Com `id`: candidatos para juntar a esse projeto
 * (`parecidos`, com o motivo) e a lista completa de projetos abertos sem grupo (`todos`) para escolha manual.
 */
async function grupoSugestoes(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_LEITURA.has(sessao.nivel)) return erro(res, 403, 'nivel_nao_permitido', 'Este perfil não tem acesso ao painel de Implantações.');
  const tasks = await listarImplantacoes();
  const infos = tasks.filter((t) => !t.parent).map(infoProjeto);
  const tamanhoGrupo = new Map();
  for (const i of infos) if (i.grupo) tamanhoGrupo.set(i.grupo.id, (tamanhoGrupo.get(i.grupo.id) || 0) + 1);
  const semGrupo = infos.filter((i) => projetoAberto(i) && !(i.grupo && tamanhoGrupo.get(i.grupo.id) >= 2));
  const lista = semGrupo.map((i) => resumoProjetoGrupo(i, deps));
  const csms = [...new Set(infos.map((i) => csmDaDescricaoImplantacao(i.task.description)).filter(Boolean))].sort();
  const id = String(req.query?.id || '');
  if (id) {
    if (!taskIdValido(id)) return erro(res, 400, 'task_invalida', 'id inválido.');
    const ref = lista.find((p) => p.id === id) || (infos.find((i) => i.id === id) ? resumoProjetoGrupo(infos.find((i) => i.id === id), deps) : null);
    if (!ref) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
    const parecidos = lista.filter((p) => p.id !== id).map((p) => ({ ...p, motivo: motivoDeParecer(p, ref) })).filter((p) => p.motivo);
    return res.status(200).json({ parecidos, todos: lista.filter((p) => p.id !== id), csms });
  }
  const conjuntos = sugerirGrupos(lista).map((c) => ({ motivo: c.motivo, principalSugerido: c.principalSugerido, projetos: c.projetos }));
  return res.status(200).json({ sugestoes: conjuntos, csms });
}

/**
 * Itens (soluções) de TODAS as unidades do grupo do projeto `id`, numa leitura só (uma listagem do ClickUp, sem uma chamada
 * por projeto). É o que a aba Itens do principal mostra em "Grupo todo". Anexos não vêm na listagem: abra o projeto da unidade.
 */
async function grupoItens(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_LEITURA.has(sessao.nivel)) return erro(res, 403, 'nivel_nao_permitido', 'Este perfil não tem acesso ao painel de Implantações.');
  const id = String(req.query?.id || '');
  if (!taskIdValido(id)) return erro(res, 400, 'task_invalida', 'id inválido.');
  const tasks = await listarImplantacoes();
  const subsPorPai = new Map();
  for (const t of tasks) if (t.parent) { if (!subsPorPai.has(t.parent)) subsPorPai.set(t.parent, []); subsPorPai.get(t.parent).push(t); }
  const infos = tasks.filter((t) => !t.parent).map(infoProjeto);
  const alvo = infos.find((i) => i.id === id);
  if (!alvo) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  if (!alvo.grupo) return erro(res, 404, 'sem_grupo', 'Este projeto não está em um grupo.');
  const membros = infos.filter((i) => i.grupo?.id === alvo.grupo.id);
  if (membros.length < 2) return erro(res, 404, 'sem_grupo', 'Este projeto não está em um grupo.');
  const ordem = (i) => (i.grupo.principal ? '0' : '1') + String(i.estado.cnpj || '').replace(/\D/g, '').slice(8, 12).padStart(4, '9') + String(i.task.name || '');
  membros.sort((a, b) => ordem(a).localeCompare(ordem(b), 'pt-BR'));
  const unidades = membros.map((m) => {
    const csm = csmDaDescricaoImplantacao(m.task.description);
    const ismIds = deps.ismIdsDoProjeto(m.task, m.estado) || [];
    const somenteLeitura = sessao.nivel === 'csm' && !pertenceAoCsm(csm, sessao.csm);
    return {
      id: m.id,
      cliente: String(m.estado.cliente || m.task.name || '').slice(0, 120),
      cnpj: String(m.estado.cnpj || '').replace(/\D/g, '').slice(0, 14),
      principal: m.grupo.principal === true,
      csm,
      ism: deps.nomesIsm(ismIds.map((x) => ({ id: x }))),
      painelHub: !!m.estado.painelHub,
      editavel: !somenteLeitura && NIVEIS_ESCRITA.has(sessao.nivel),
      // O mesmo recorte que a tela de agendar usa do projeto (contato do cliente e quem atende).
      projeto: { id: m.id, cliente: String(m.estado.cliente || m.task.name || '').slice(0, 120), email: String(m.estado.email || '').slice(0, 200), telefone: String(m.estado.telefone || '').slice(0, 30), nomeContato: String(m.estado.nomeContato || '').slice(0, 120), ismIds, csm },
      itens: (subsPorPai.get(m.id) || []).filter((sub) => parseWaipeState(sub.description).tipo === 'solucao').map((sub) => deps.mapearItemImplantacao(sub, m.estado)),
    };
  });
  return res.status(200).json({ grupoId: alvo.grupo.id, unidades });
}

/**
 * Comentários de TODOS os CNPJs do grupo, juntos e do mais novo para o mais antigo, cada um com o CNPJ de origem. É o
 * "andamento geral" do grupo. Lê um projeto por vez em pequenos lotes (o ClickUp não tem leitura em massa de comentários).
 */
async function grupoComentarios(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!NIVEIS_LEITURA.has(sessao.nivel)) return erro(res, 403, 'nivel_nao_permitido', 'Este perfil não tem acesso ao painel de Implantações.');
  const id = String(req.query?.id || '');
  if (!taskIdValido(id)) return erro(res, 400, 'task_invalida', 'id inválido.');
  const infos = (await listarImplantacoes()).filter((t) => !t.parent).map(infoProjeto);
  const alvo = infos.find((i) => i.id === id);
  if (!alvo) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  const membros = alvo.grupo ? infos.filter((i) => i.grupo?.id === alvo.grupo.id) : [];
  if (membros.length < 2) return erro(res, 404, 'sem_grupo', 'Este projeto não está em um grupo.');
  const todos = [];
  for (let i = 0; i < membros.length; i += 6) {
    const lote = membros.slice(i, i + 6);
    const lidos = await Promise.all(lote.map((m) => deps.comentariosMapeados(m.id).then((lista) => ({ m, lista })).catch(() => ({ m, lista: null }))));
    for (const { m, lista } of lidos) {
      if (!lista) { todos.falhou = (todos.falhou || 0) + 1; continue; }
      for (const c of lista) todos.push({ ...c, unidadeId: m.id, cliente: String(m.estado.cliente || m.task.name || '').slice(0, 120), cnpj: String(m.estado.cnpj || '').replace(/\D/g, '').slice(0, 14), principal: m.grupo.principal === true });
    }
  }
  todos.sort((a, b) => Number(b.data || 0) - Number(a.data || 0));
  return res.status(200).json({ comentarios: todos.slice(0, 80), total: todos.length, falhas: todos.falhou || 0 });
}

/** Cria, altera e desfaz grupos. Mantém o gerente de contas igual em todas as unidades (copiado do principal). */
async function grupoOperar(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!PERFIS_GRUPO.has(sessao.nivel)) return erro(res, 403, 'sem_permissao', 'Seu perfil não pode alterar grupos.');
  const corpo = await corpoJson(req, res);
  if (!corpo) return undefined;
  if (!OPS_GRUPO.has(corpo.op)) return erro(res, 400, 'op_invalida', 'Operação inválida.');

  const tasks = await listarImplantacoes();
  const infos = tasks.filter((t) => !t.parent).map(infoProjeto);
  const porId = new Map(infos.map((i) => [i.id, i]));
  const membrosDe = (gid) => infos.filter((i) => i.grupo?.id === gid);
  // Grupo que sobrou com 1 projeto não conta (é só lixo de um desfazer interrompido).
  const grupoDe = (i) => (i.grupo && membrosDe(i.grupo.id).length >= 2 ? i.grupo : null);
  const principalDe = (membros) => membros.find((m) => m.grupo.principal) || [...membros].sort((a, b) => (Number(a.task.date_created) || 0) - (Number(b.task.date_created) || 0))[0];
  const agora = Date.now();
  const por = String(sessao.nome || '').slice(0, 60);
  const nega = () => erro(res, 403, 'sem_permissao', 'Você só altera grupos de projetos que são seus (ISM do projeto, gerente de contas da carteira ou Gestão).');
  const csmDoProjeto = (i) => csmDaDescricaoImplantacao(i.task.description);
  const exigirIds = () => {
    for (const id of [corpo.id, ...(Array.isArray(corpo.ids) ? corpo.ids : [])].filter((x) => x != null)) if (!taskIdValido(id)) return false;
    return true;
  };
  if (!exigirIds()) return erro(res, 400, 'task_invalida', 'id inválido.');

  // ── criar: { ids: [...], principalId } ──
  if (corpo.op === 'criar') {
    const ids = [...new Set((Array.isArray(corpo.ids) ? corpo.ids : []).map(String))];
    if (ids.length < 2) return erro(res, 400, 'poucos_projetos', 'Escolha pelo menos 2 projetos para formar um grupo.');
    if (ids.length > GRUPO_MAX_UNIDADES) return erro(res, 400, 'projetos_demais', `Um grupo tem no máximo ${GRUPO_MAX_UNIDADES} unidades.`);
    const principalId = String(corpo.principalId || ids[0]);
    if (!ids.includes(principalId)) return erro(res, 400, 'principal_invalido', 'O principal precisa ser um dos projetos do grupo.');
    const alvos = ids.map((id) => porId.get(id));
    if (alvos.some((a) => !a)) return erro(res, 404, 'nao_encontrado', 'Algum projeto não foi encontrado.');
    if (alvos.some((a) => !projetoAberto(a))) return erro(res, 400, 'projeto_encerrado', 'Só projetos abertos entram em um grupo.');
    if (alvos.some((a) => grupoDe(a))) return erro(res, 409, 'ja_em_grupo', 'Algum projeto já faz parte de um grupo. Remova-o do grupo atual primeiro.');
    const principal = porId.get(principalId);
    // gestão: tudo; ISM: de algum projeto do grupo; CSM: da carteira do principal.
    const permitido = sessao.nivel === 'gestao'
      || (sessao.nivel === 'ism' && alvos.some((a) => podeMexerNaUnidade(sessao, a, deps)))
      || (sessao.nivel === 'csm' && podeMexerNaUnidade(sessao, principal, deps));
    if (!permitido) return nega();
    const gid = novoGrupoId(agora);
    const csmGrupo = csmDoProjeto(principal);
    for (const a of alvos) {
      await gravarProjetoGrupo(a, (e) => ({ ...e, grupo: { id: gid, principal: a.id === principalId, em: agora, por } }), csmGrupo && csmDoProjeto(a) !== csmGrupo ? csmGrupo : null);
    }
    return res.status(200).json({ ok: true, grupoId: gid, unidades: alvos.length, csm: csmGrupo || null });
  }

  // ── mover-item: { itemId, paraId } — passa um item (solução ou agente) de um CNPJ do grupo para outro ──
  // Serve para o item que entrou no CNPJ errado (ex.: "Gestor Básico" das filiais cadastrado na matriz). O item é o mesmo
  // (mesmo id): as reuniões já ligadas a ele continuam ligadas e aparecem nele; só muda de qual projeto ele é.
  if (corpo.op === 'mover-item') {
    const itemId = String(corpo.itemId || ''), paraId = String(corpo.paraId || '');
    if (!taskIdValido(itemId) || !taskIdValido(paraId)) return erro(res, 400, 'task_invalida', 'id inválido.');
    const item = tasks.find((t) => t.id === itemId && t.parent);
    if (!item) return erro(res, 404, 'nao_encontrado', 'Item não encontrado.');
    const origem = porId.get(String(item.parent)), destino = porId.get(paraId);
    if (!origem || !destino) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
    if (origem.id === destino.id) return erro(res, 400, 'mesmo_projeto', 'O item já está neste CNPJ.');
    const gO = grupoDe(origem), gD = grupoDe(destino);
    if (!gO || !gD || gO.id !== gD.id) return erro(res, 400, 'fora_do_grupo', 'Só dá para mover itens entre CNPJs do mesmo grupo.');
    // Encerrado = concluído no ClickUp ou já entregue/cancelado em alguma das trilhas.
    const encerrado = (i) => !projetoAberto(i) || ['entregue', 'cancelado'].includes(i.estado.faseProjetoManual) || ['entregue', 'cancelado'].includes(i.estado.faseWaipeManual);
    if (encerrado(destino)) return erro(res, 400, 'projeto_encerrado', 'O CNPJ de destino já foi entregue ou encerrado.');
    const tipo = parseWaipeState(item.description).tipo;
    if (tipo !== 'solucao' && tipo !== 'agente') return erro(res, 400, 'item_invalido', 'Este item não pode ser movido.');
    if (!(sessao.nivel === 'gestao' || (podeMexerNaUnidade(sessao, origem, deps) && podeMexerNaUnidade(sessao, destino, deps)))) return nega();
    await atualizarTask(itemId, { parent: destino.id });
    return res.status(200).json({ ok: true, itemId, de: origem.id, para: destino.id });
  }

  // As demais operações partem de uma unidade (`id`) ou do grupo (`grupoId`).
  const alvo = corpo.id ? porId.get(String(corpo.id)) : null;
  if (corpo.id && !alvo) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');

  // ── adicionar: { id, grupoId } ──
  if (corpo.op === 'adicionar') {
    if (!alvo) return erro(res, 400, 'task_invalida', 'Informe o projeto a adicionar.');
    if (!projetoAberto(alvo)) return erro(res, 400, 'projeto_encerrado', 'Só projetos abertos entram em um grupo.');
    if (grupoDe(alvo)) return erro(res, 409, 'ja_em_grupo', 'Este projeto já faz parte de um grupo.');
    const membros = membrosDe(String(corpo.grupoId || ''));
    if (membros.length < 2) return erro(res, 404, 'grupo_inexistente', 'Grupo não encontrado.');
    if (membros.length >= GRUPO_MAX_UNIDADES) return erro(res, 400, 'projetos_demais', `Um grupo tem no máximo ${GRUPO_MAX_UNIDADES} unidades.`);
    const principal = principalDe(membros);
    const permitido = sessao.nivel === 'gestao'
      || (sessao.nivel === 'ism' && [alvo, ...membros].some((m) => podeMexerNaUnidade(sessao, m, deps)))
      || (sessao.nivel === 'csm' && podeMexerNaUnidade(sessao, principal, deps));
    if (!permitido) return nega();
    const csmGrupo = csmDoProjeto(principal);
    await gravarProjetoGrupo(alvo, (e) => ({ ...e, grupo: { id: principal.grupo.id, principal: false, em: agora, por } }), csmGrupo && csmDoProjeto(alvo) !== csmGrupo ? csmGrupo : null);
    return res.status(200).json({ ok: true, grupoId: principal.grupo.id, unidades: membros.length + 1 });
  }

  // ── remover: { id } ──
  if (corpo.op === 'remover') {
    if (!alvo || !alvo.grupo) return erro(res, 400, 'sem_grupo', 'Este projeto não está em um grupo.');
    const membros = membrosDe(alvo.grupo.id);
    const principal = principalDe(membros);
    const permitido = sessao.nivel === 'gestao'
      || (sessao.nivel === 'ism' && membros.some((m) => podeMexerNaUnidade(sessao, m, deps)))
      || (sessao.nivel === 'csm' && (podeMexerNaUnidade(sessao, alvo, deps) || (principal && podeMexerNaUnidade(sessao, principal, deps))));
    if (!permitido) return nega();
    const restantes = membros.filter((m) => m.id !== alvo.id);
    await gravarProjetoGrupo(alvo, (e) => { const { grupo, ...resto } = e; return resto; });
    if (restantes.length === 1) {
      await gravarProjetoGrupo(restantes[0], (e) => { const { grupo, ...resto } = e; return resto; });
    } else if (alvo.grupo.principal || !restantes.some((m) => m.grupo.principal)) {
      const novo = principalDe(restantes);
      await gravarProjetoGrupo(novo, (e) => ({ ...e, grupo: { ...e.grupo, principal: true } }));
    }
    return res.status(200).json({ ok: true, grupoDesfeito: restantes.length <= 1, unidades: restantes.length });
  }

  // ── principal: { id } ──
  if (corpo.op === 'principal') {
    if (!alvo || !alvo.grupo) return erro(res, 400, 'sem_grupo', 'Este projeto não está em um grupo.');
    const membros = membrosDe(alvo.grupo.id);
    if (membros.length < 2) return erro(res, 400, 'sem_grupo', 'Este projeto não está em um grupo.');
    const atual = principalDe(membros);
    const permitido = sessao.nivel === 'gestao'
      || (sessao.nivel === 'ism' && membros.some((m) => podeMexerNaUnidade(sessao, m, deps)))
      || (sessao.nivel === 'csm' && (podeMexerNaUnidade(sessao, atual, deps) || podeMexerNaUnidade(sessao, alvo, deps)));
    if (!permitido) return nega();
    for (const m of membros) {
      const deveSer = m.id === alvo.id;
      if (m.grupo.principal === deveSer) continue;
      await gravarProjetoGrupo(m, (e) => ({ ...e, grupo: { ...e.grupo, principal: deveSer, em: agora, por } }));
    }
    return res.status(200).json({ ok: true, principalId: alvo.id });
  }

  // ── csm: { id | grupoId, csm } — iguala o gerente de contas de todas as unidades ──
  const gid = alvo?.grupo?.id || String(corpo.grupoId || '');
  const membros = membrosDe(gid);
  if (membros.length < 2) return erro(res, 400, 'sem_grupo', 'Grupo não encontrado.');
  const principal = principalDe(membros);
  const permitido = sessao.nivel === 'gestao' || (sessao.nivel === 'csm' && podeMexerNaUnidade(sessao, principal, deps));
  if (!permitido) return erro(res, 403, 'sem_permissao', 'Só a Gestão ou o gerente de contas do projeto principal altera o gerente de contas do grupo.');
  const conhecidos = new Set(infos.map((i) => csmDoProjeto(i)).filter(Boolean));
  const csm = String(corpo.csm || '').trim();
  if (!csm || !conhecidos.has(csm)) return erro(res, 400, 'csm_invalido', 'Escolha um gerente de contas da lista.');
  let n = 0;
  for (const m of membros) {
    if (csmDoProjeto(m) === csm) continue;
    await gravarProjetoGrupo(m, (e) => e, csm);
    n++;
  }
  return res.status(200).json({ ok: true, csm, alteradas: n });
}

// ── Unificar dois projetos do mesmo cliente ─────────────────────────────────

const vazio = (v) => v == null || v === '' || (Array.isArray(v) ? v.length === 0 : (typeof v === 'object' && !Object.values(v).some((x) => !vazio(x))));
const soDigitos = (v) => String(v || '').replace(/\D/g, '');

/**
 * POST ?action=unificar-projetos-hub { origemId, destinoId, entregarItemIds?, simular? } — só Gestão.
 * Cliente que fechou um projeto (ex.: Waipe) e depois contratou outro serviço (ex.: Deploy): os itens (agentes e soluções) do projeto
 * de origem passam para o de destino, que passa a ser o único. Cada item continua o mesmo (mesmo id): comentários, reuniões e
 * histórico ficam com ele. Junto vão a lista de concluídos, a ordem dos agentes e os dados do cliente que o destino não tem.
 * A origem é encerrada (concluída no ClickUp) e some dos dois painéis, com comentário nas duas pontas.
 * Os anexos do card ficam no projeto encerrado (o ClickUp não move anexo entre cards): o comentário do destino aponta para ele.
 * `entregarItemIds`: itens do DESTINO que já foram entregues no projeto de origem (ex.: Waipe Enterprise). `simular`: só mostra o plano.
 * Pode ser repetida: se o ClickUp limitar no meio, a repetição continua de onde parou.
 */
async function unificarProjetosHub(req, res, sessao) {
  res.setHeader('Cache-Control', 'no-store');
  if (sessao.nivel !== 'gestao') return erro(res, 403, 'somente_gestao', 'Só a Gestão unifica projetos.');
  const corpo = await corpoJson(req, res);
  if (!corpo) return undefined;
  const origemId = String(corpo.origemId || ''), destinoId = String(corpo.destinoId || '');
  const entregarIds = [...new Set((Array.isArray(corpo.entregarItemIds) ? corpo.entregarItemIds : []).map(String))];
  if (![origemId, destinoId, ...entregarIds].every(taskIdValido)) return erro(res, 400, 'task_invalida', 'id inválido.');
  if (origemId === destinoId) return erro(res, 400, 'mesmo_projeto', 'Origem e destino são o mesmo projeto.');
  const simular = corpo.simular === true;

  const [o, d] = await Promise.all([
    obterTaskComSubtasks(origemId).catch(() => ({ pai: null })),
    obterTaskComSubtasks(destinoId).catch(() => ({ pai: null })),
  ]);
  const projetoValido = (x) => x.pai && String(x.pai.list?.id || '') === LISTA_IMPLANTACOES_WAIPE && !x.pai.parent;
  if (!projetoValido(o) || !projetoValido(d)) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  const eO = parseWaipeState(o.pai.description), eD = parseWaipeState(d.pai.description);

  const itensOrigem = o.subtasks.filter((t) => ['agente', 'solucao'].includes(parseWaipeState(t.description).tipo));

  if (eO.unificadoCom && eO.unificadoCom !== destinoId) return erro(res, 409, 'ja_unificado', 'A origem já foi unificada a outro projeto.');
  if ((o.pai.status?.status || '') === 'concluído' && !eO.unificadoCom) return erro(res, 400, 'projeto_encerrado', 'O projeto de origem já está encerrado.');
  if ((d.pai.status?.status || '') === 'concluído') return erro(res, 400, 'projeto_encerrado', 'O projeto de destino já está encerrado.');
  if (eO.etapaAtual === 'proposta' || eD.etapaAtual === 'proposta') return erro(res, 400, 'ainda_proposta', 'Proposta ainda não é um projeto de implantação.');
  if (sanearGrupo(eO.grupo) || sanearGrupo(eD.grupo)) return erro(res, 400, 'em_grupo', 'Projeto de grupo de CNPJs não é unificado por aqui.');
  const mesmoCnpj = soDigitos(eO.cnpj).length >= 11 && soDigitos(eO.cnpj) === soDigitos(eD.cnpj);
  const nucO = String(eO.idNucleo || '').trim(), nucD = String(eD.idNucleo || '').trim();
  const mesmoNucleo = !!nucO && nucO !== '0' && nucO === nucD;
  if (!mesmoCnpj && !mesmoNucleo) return erro(res, 400, 'clientes_diferentes', 'Só projetos do mesmo cliente (mesmo CNPJ ou ID Núcleo) podem ser unificados.');

  const itensDestino = new Map(d.subtasks.map((t) => [t.id, t]));
  for (const id of entregarIds) {
    const t = itensDestino.get(id);
    if (!t || parseWaipeState(t.description).tipo !== 'solucao') return erro(res, 400, 'item_invalido', 'Só soluções do projeto de destino podem ser marcadas como entregues.');
  }

  const movidos = itensOrigem.map((t) => ({ id: t.id, nome: String(t.name || '').slice(0, 120), concluido: (eO.concluidos || []).includes(t.id) }));
  const plano = {
    movidos,
    entregues: entregarIds.map((id) => ({ id, nome: String(itensDestino.get(id).name || '').slice(0, 120) })),
    origem: { id: o.pai.id, cliente: String(eO.cliente || o.pai.name || '').slice(0, 120) },
    destino: { id: d.pai.id, cliente: String(eD.cliente || d.pai.name || '').slice(0, 120) },
  };
  if (simular) return res.status(200).json({ ok: true, simulacao: true, ...plano });

  const agora = Date.now();
  const por = String(sessao.nome || '').slice(0, 60);
  const idsMovidos = new Set(movidos.map((m) => m.id));

  // O plano fica gravado na origem ANTES de mover: se o ClickUp limitar no meio, a repetição sabe a lista completa.
  const itensUnif = Array.isArray(eO.unificadoItens) ? eO.unificadoItens : movidos.map((m) => ({ id: m.id, nome: m.nome, concluido: m.concluido }));
  let eOrigem = eO;
  if (movidos.length && !eO.unificadoItens) {
    eOrigem = { ...eO, unificadoCom: d.pai.id, unificadoEm: eO.unificadoEm || agora, unificadoPor: eO.unificadoPor || por, unificadoItens: itensUnif };
    await atualizarTask(o.pai.id, { markdown_description: stringifyWaipeState(o.pai.description, eOrigem) });
  }
  for (const m of movidos) await atualizarTask(m.id, { parent: d.pai.id });

  // Itens do destino já entregues na origem.
  const concluidosDestino = new Set(Array.isArray(eD.concluidos) ? eD.concluidos : []);
  for (const id of entregarIds) {
    const t = itensDestino.get(id);
    const e = parseWaipeState(t.description);
    if (e.fase !== 'entregue') await atualizarTask(id, { markdown_description: stringifyWaipeState(t.description, { ...e, fase: 'entregue' }), status: 'concluído' });
    concluidosDestino.add(id);
  }

  // "Já é do destino": o que acabou de chegar, o que chegou numa rodada anterior e o que já era do destino.
  const doDestino = (id) => idsMovidos.has(id) || itensDestino.has(id) || itensUnif.some((i) => i.id === id);
  const lista = (v) => (Array.isArray(v) ? v : []);
  for (const id of lista(eOrigem.concluidos)) if (doDestino(id)) concluidosDestino.add(id);
  const prioridade = [...lista(eD.prioridade)];
  for (const id of lista(eOrigem.prioridade)) if (doDestino(id) && !prioridade.includes(id)) prioridade.push(id);

  const novoDestino = { ...eD, concluidos: [...concluidosDestino], prioridade, unificadoDe: [...new Set([...lista(eD.unificadoDe), o.pai.id])] };
  // Dados do cliente que só a origem tem (o destino mantém o que já tem).
  for (const campo of ['email', 'telefone', 'nomeContato', 'contatosAdicionais', 'dadosTributarios', 'endereco', 'faseWaipe']) {
    if (vazio(eD[campo]) && !vazio(eOrigem[campo])) novoDestino[campo] = eOrigem[campo];
  }
  if (vazio(eD.agenteAtualId) && doDestino(eOrigem.agenteAtualId)) novoDestino.agenteAtualId = eOrigem.agenteAtualId;
  const destinoMudou = JSON.stringify(novoDestino) !== JSON.stringify(eD);
  if (destinoMudou) await atualizarTask(d.pai.id, { markdown_description: stringifyWaipeState(d.pai.description, novoDestino) });

  // Comentários nas duas pontas, uma única vez, com a lista completa (inclusive o que veio em rodadas anteriores).
  const comentar = !eOrigem.unificadoComentado && itensUnif.length > 0;
  if (comentar) {
    const itens = itensUnif.map((m) => `• ${m.nome}${m.concluido ? ' (concluído)' : ''}`).join('\n');
    const entregues = plano.entregues.length ? `\nMarcado como entregue: ${plano.entregues.map((e) => e.nome).join(', ')}.` : '';
    const link = (id) => `https://diretoriocs.vercel.app/implantacoes.html#projeto=${id}`;
    await criarComentario(o.pai.id, `Projeto unificado ao projeto «${plano.destino.cliente}» em ${new Date(agora).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}, por ${por || 'Gestão'}. Os ${itensUnif.length} itens (agentes e soluções) foram para lá e continuam com o histórico.\n${link(d.pai.id)}\n\n${itens}`).catch(() => {});
    await criarComentario(d.pai.id, `Recebeu ${itensUnif.length} itens do projeto «${plano.origem.cliente}», que foi encerrado e unificado a este, por ${por || 'Gestão'}.${entregues}\nOs anexos do projeto anterior continuam nele: ${o.pai.url || `https://app.clickup.com/t/${o.pai.id}`}\n\n${itens}`).catch(() => {});
  }

  const novaOrigem = {
    ...eOrigem,
    concluidos: lista(eOrigem.concluidos).filter((id) => !doDestino(id)),
    prioridade: lista(eOrigem.prioridade).filter((id) => !doDestino(id)),
    ...(doDestino(eOrigem.agenteAtualId) ? { agenteAtualId: null } : {}),
    unificadoCom: d.pai.id,
    unificadoEm: eOrigem.unificadoEm || agora,
    unificadoPor: eOrigem.unificadoPor || por,
    ...(comentar ? { unificadoComentado: agora } : {}),
    painelHub: true,
    painelHubSoNovo: true,
    painelHubEm: eOrigem.painelHubEm || agora,
  };
  const origemMudou = JSON.stringify(novaOrigem) !== JSON.stringify(eO) || (o.pai.status?.status || '') !== 'concluído';
  if (origemMudou) await atualizarTask(o.pai.id, { markdown_description: stringifyWaipeState(o.pai.description, novaOrigem), status: 'concluído' });

  const nada = !movidos.length && !destinoMudou && !origemMudou && !comentar;
  return res.status(200).json({ ok: true, ...plano, origemEncerrada: true, ...(nada ? { jaUnificado: true } : {}) });
}

/** Despacha as ações deste painel. `deps` traz o que vive em api/clickup.js (evita import circular). */
export async function tratarPainelImplantacoes(req, res, sessao, acao, deps) {
  if (acao === 'planejar-implantacao-opcoes' && req.method === 'GET') return planejarImplantacaoOpcoes(req, res, sessao, deps);
  if (acao === 'planejar-implantacao' && req.method === 'POST') return planejarImplantacao(req, res, sessao, deps);
  if (acao === 'conectar-agenda-implantacao' && req.method === 'GET') return conectarAgendaImplantacao(res, sessao);
  if (acao === 'implantacoes-hub' && req.method === 'GET') return listarHub(req, res, sessao, deps);
  if (acao === 'migrar-implantacao-hub' && req.method === 'POST') return migrarHub(req, res, sessao);
  if (acao === 'mover-fase-hub' && req.method === 'POST') return moverFaseHub(req, res, sessao, deps);
  if (acao === 'kickoff-hub' && req.method === 'POST') return kickoffHub(req, res, sessao);
  if (acao === 'grupo-hub' && req.method === 'GET') return req.query?.op === 'itens' ? grupoItens(req, res, sessao, deps) : req.query?.op === 'comentarios' ? grupoComentarios(req, res, sessao, deps) : grupoSugestoes(req, res, sessao, deps);
  if (acao === 'grupo-hub' && req.method === 'POST') return grupoOperar(req, res, sessao, deps);
  if (acao === 'unificar-projetos-hub' && req.method === 'POST') return unificarProjetosHub(req, res, sessao);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
}
