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
//
// KICKOFF COMO PRIMEIRA ETAPA (trilha padrão): projeto novo nasce com `estado.kickoff` = { iniciadoEm, roteiro }.
// A etapa NÃO é gravada, é derivada das reservas do projeto cujo título tem "kickoff" (sem item, não interna):
// nenhuma/cancelada/não compareceu -> a_agendar; agendada -> agendado; compareceu -> realizado. O SLA firme
// é só o de AGENDAR o kickoff (1/2/3/3 dias úteis por urgência); depois dele o card fica sem SLA até haver
// cronograma combinado com o cliente. Projeto sem `estado.kickoff` (os já migrados) segue com a régua de sempre.

import { erro, lerCorpo, taskIdValido, ErroCorpo } from './http.js';
import { pertenceAoCsm } from './auth.js';
import { resumoCronograma } from './cronograma.js';
import {
  LISTA_IMPLANTACOES_WAIPE,
  alertasDaTask,
  atualizarTask,
  csmDaDescricaoImplantacao,
  diasUteisEntre,
  internaDaDescricaoReserva,
  itemDaDescricaoReserva,
  listarImplantacoes,
  listarReservas,
  obterTaskComSubtasks,
  parseWaipeState,
  projetoDaDescricaoReserva,
  statusDaDescricaoReserva,
  stringifyWaipeState,
} from './clickup.js';

export const ACOES_PAINEL_IMPLANTACOES = new Set(['implantacoes-hub', 'migrar-implantacao-hub', 'mover-fase-hub', 'kickoff-hub']);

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
  return { iniciadoEm: Number(k.iniciadoEm) || null, roteiro, mensagens };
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
  return { etapa: 'a_agendar', quando: null, faltou: doKickoff.some((r) => status(r) === 'nao_compareceu') };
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
  return /^\s*(waipe|deploy)/i.test(String(estadoItem.produto || '')) ? 'waipe' : 'padrao';
}

/** Item concluído = solução entregue/cancelada ou agente validado/cancelado (mesmo critério de todosItensConcluidos). */
function itemConcluido(estadoItem, faseItem) {
  if (estadoItem.tipo === 'solucao') return FASES_FINAIS.has(faseItem);
  const status = (estadoItem.validacao || {}).status || 'pendente';
  return status === 'validado' || status === 'cancelado';
}

/** Soma N dias úteis a partir de um instante (calendário de São Paulo, igual ao front). */
export function adicionarDiasUteis(inicioMs, dias) {
  const chave = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const d = new Date(`${chave(inicioMs)}T12:00:00Z`);
  let restam = dias;
  while (restam > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dia = d.getUTCDay();
    if (dia !== 0 && dia !== 6) restam--;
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
  const itens = (subtasks || []).map((s) => {
    const e = parseWaipeState(s.description);
    const trilha = trilhaDoItem(e);
    const fase = e.tipo === 'solucao' ? (deps.FASES_ITEM_VALIDAS.has(e.fase) ? e.fase : 'nao_iniciado') : null;
    return {
      id: s.id,
      nome: String(s.name || '').slice(0, 120),
      trilha,
      tipo: e.tipo === 'solucao' ? 'solucao' : 'agente',
      fase,
      validacao: e.tipo === 'solucao' ? null : ((e.validacao || {}).status || 'pendente'),
      concluido: itemConcluido(e, fase),
    };
  });
  const trilhas = TRILHAS.filter((t) => itens.some((i) => i.trilha === t));
  // Projeto ainda sem nenhum item: só existe a trilha padrão (é o comportamento da página antiga).
  if (!trilhas.length) trilhas.push('padrao');

  const solucoes = (t) => itens.filter((i) => i.trilha === t && i.tipo === 'solucao').map((i) => i.fase);
  const nAgentes = itens.filter((i) => i.tipo === 'agente').length;
  const faseWaipeSintetica = deps.faseWaipeDerivada(estado, nAgentes);
  const valida = (f) => (deps.FASES_ITEM_VALIDAS.has(f) ? f : null);
  const fases = {
    padrao: valida(estado[CAMPOS.padrao.manual]) || deps.derivarFaseProjeto(solucoes('padrao')),
    waipe: valida(estado[camposDaTrilha('waipe', trilhas).manual])
      || deps.derivarFaseProjeto(faseWaipeSintetica ? [...solucoes('waipe'), faseWaipeSintetica] : solucoes('waipe')),
  };
  const progresso = {};
  for (const t of TRILHAS) {
    const doTrilha = itens.filter((i) => i.trilha === t);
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

/** Cards de uma trilha, a partir da lista crua (projetos + subtasks juntos), só dos projetos migrados. */
export function construirCardsHub({ tasks, trilha, sessao, agora = Date.now(), deps, reservas = [] }) {
  const projetos = tasks.filter((t) => !t.parent);
  const subsPorProjeto = new Map();
  for (const t of tasks) {
    if (!t.parent) continue;
    if (!subsPorProjeto.has(t.parent)) subsPorProjeto.set(t.parent, []);
    subsPorProjeto.get(t.parent).push(t);
  }
  const cards = [];
  const naoMigrados = [];
  for (const p of projetos) {
    const a = analisarProjeto(p, subsPorProjeto.get(p.id) || [], deps);
    if (a.estado.etapaAtual === 'proposta') continue; // proposta ainda não é implantação
    const aberto = (p.status?.status || '') !== 'concluído';
    if (!a.estado.painelHub) {
      if (aberto) {
        naoMigrados.push({
          id: p.id,
          cliente: String(a.estado.cliente || p.name || '').slice(0, 120),
          trilhas: a.trilhas,
          ism: deps.nomesIsm(deps.ismIdsDoProjeto(p, a.estado).map((id) => ({ id }))),
          csm: csmDaDescricaoImplantacao(p.description),
        });
      }
      continue;
    }
    if (!a.trilhas.includes(trilha)) continue;

    let fase = a.fases[trilha];
    // Projeto fechado pelo status nativo, mas com fase que não diz isso: mostra em Entregue.
    if (!aberto && !FASES_FINAIS.has(fase)) fase = 'entregue';
    const final = FASES_FINAIS.has(fase);
    const fimEm = Number(a.estado.fimTrilha?.[trilha]) || Number(a.estado.dataFimReal) || Number(p.date_updated) || 0;
    if (final && agora - fimEm > JANELA_FINALIZADOS_MS) continue; // fora dos últimos 90 dias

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
      kickoff = { ...etapaDoKickoff(p.id, reservas), iniciadoEm: kickoffEstado.iniciadoEm };
      slaCard = kickoff.etapa === 'a_agendar' ? slaDoKickoff({ iniciadoEm: kickoffEstado.iniciadoEm, urgencia }, agora) : null;
      kickoff.sla = slaCard;
    }

    const outraTrilha = TRILHAS.find((t) => t !== trilha);
    const ismIds = deps.ismIdsDoProjeto(p, a.estado);
    cards.push({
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
      itens: a.itens.map((i) => ({ nome: i.nome, trilha: i.trilha, fase: i.fase, validacao: i.validacao, concluido: i.concluido })),
      temMensagemNova: deps.temMensagemNovaParaViewer(a.estado, sessao),
      ultimaMensagemEm: Number(a.estado.ultimaMensagemClienteEm) || null,
      alertas: alertasDaTask(p).alertas,
      dataCriacao: Number(p.date_created) || null,
      dataInicioReal: Number(a.estado.dataInicioReal) || null,
    });
  }
  return { cards, naoMigrados };
}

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
  const { cards, naoMigrados } = construirCardsHub({ tasks, trilha, sessao, agora, deps, reservas });
  const eventos = eventosDoSino({ cards, tasks, reservas, agora, deps });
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
  const novoEstado = { ...estado, painelHub: migrar, painelHubEm: migrar ? (estado.painelHubEm || Date.now()) : null };
  await atualizarTask(pai.id, { markdown_description: stringifyWaipeState(pai.description, novoEstado) });
  return res.status(200).json({ ok: true, migrado: migrar });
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
    if (!deps.todosItensConcluidos(brutosDaTrilha)) {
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
  if (!['iniciar', 'roteiro', 'remover', 'mensagem'].includes(corpo.op)) return erro(res, 400, 'op_invalida', 'Operação inválida.');
  if (!['roteiro', 'mensagem'].includes(corpo.op) && sessao.nivel !== 'gestao') {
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
  if (!estado.painelHub) return erro(res, 409, 'nao_migrado', 'Este projeto ainda está no painel antigo.');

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

/** Despacha as ações deste painel. `deps` traz o que vive em api/clickup.js (evita import circular). */
export async function tratarPainelImplantacoes(req, res, sessao, acao, deps) {
  if (acao === 'implantacoes-hub' && req.method === 'GET') return listarHub(req, res, sessao, deps);
  if (acao === 'migrar-implantacao-hub' && req.method === 'POST') return migrarHub(req, res, sessao);
  if (acao === 'mover-fase-hub' && req.method === 'POST') return moverFaseHub(req, res, sessao, deps);
  if (acao === 'kickoff-hub' && req.method === 'POST') return kickoffHub(req, res, sessao);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
}
