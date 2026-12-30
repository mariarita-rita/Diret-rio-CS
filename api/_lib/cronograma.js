// Cronograma da implantação (etapas C e D do fluxo novo): o ISM planeja depois do kickoff e o cliente vê, ajusta
// datas, pede ajuste de conteúdo e confirma por uma página pública (cronograma.html).
//
// Divisão de responsabilidades (decisão do projeto): a IA só ESTRUTURA o que foi combinado na reunião
// (módulos, tópicos, duração, participantes, datas em que o cliente não pode); as DATAS são calculadas aqui, por
// código, com a agenda do ISM e as restrições do cliente. Nada é gravado sem o ISM confirmar.
//
// Estado: `estado.cronograma` na descrição do projeto (ClickUp), sempre normalizado por sanearCronograma.
//   status: rascunho -> publicado -> (ajuste_pedido <-> publicado) -> aceito
//   itens: treinamento | acompanhamento (reunião com o cliente, ligada a uma reserva da agenda)
//          config (trabalho interno, só tem prazo; não cria reserva nem evento no Google)
//
// Rotas:
//   POST /api/clickup?action=cronograma-hub   (sessão)  { id, op, ... }  ops: ler | transcricao | rascunho | salvar |
//        publicar | pedido | novo-link | descartar | config-feito
//   GET/POST /api/formulario-tributario?form=cronograma  (link assinado, sem sessão)
//        GET  ?t=<token>                       -> o que o cliente vê
//        POST { t, acao: 'slots', itemId }     -> horários livres do ISM para aquele encontro
//        POST { t, acao: 'ajustar-data', itemId, inicio }
//        POST { t, acao: 'pedir-ajuste', texto }
//        POST { t, acao: 'confirmar', versao }
//
// Tudo que vive em api/clickup.js (criar/reagendar reserva, disponibilidade) chega por `deps`, evitando import circular.

import { erro, ipCliente, lerCorpo, taskIdValido, texto, ErroCorpo } from './http.js';
import { podeEscrever, pertenceAoCsm } from './auth.js';
import { ehFeriado } from './calendario.js';
import { ordemCnpj, rotuloCurto, sanearGrupo } from './implantacoes-grupo.js';
import {
  ISM_OPCOES,
  LISTA_IMPLANTACOES_WAIPE,
  assinarTokenCronograma,
  atualizarTask,
  criarComentario,
  csmDaDescricaoImplantacao,
  googleEventIdDaDescricaoReserva,
  internaDaDescricaoReserva,
  linkDaDescricaoReserva,
  listarImplantacoes,
  listarReservas,
  obterTaskComSubtasks,
  obterTokenGoogle,
  parseWaipeState,
  projetoDaDescricaoReserva,
  proximaReservaIdDaDescricaoReserva,
  responsavelDaDescricaoReserva,
  statusDaDescricaoReserva,
  stringifyWaipeState,
  verificarTokenCronograma,
} from './clickup.js';
import { ErroGoogle, exportarDocGoogle, obterEvento, renovarAccessToken } from './google.js';

// ── Constantes ───────────────────────────────────────────────────────────────

const FUSO = '-03:00'; // Brasil sem horário de verão desde 2019
const DIA_INI = 8 * 60; // 08:00
const DIA_FIM = 18 * 60; // 18:00
const ALMOCO_INI = 12 * 60; // 12:00 – 13:30
const ALMOCO_FIM = 13 * 60 + 30;
const PASSO_MIN = 30;
const JANELA_DIAS = 55; // a disponibilidade do ISM é consultada em até 60 dias
const ISM_PADRAO_ID = 48933858; // Erica Fernanda
const MIMETYPE_GOOGLE_DOC = 'application/vnd.google-apps.document';
const KICKOFF_RE = /kick-?off/i;

export const MODULOS = {
  cadastro: { nome: 'Cadastro', duracaoMin: 90 },
  notas_fiscais: { nome: 'Notas Fiscais', duracaoMin: 90 },
  financeiro: { nome: 'Financeiro', duracaoMin: 60 },
  faturamento: { nome: 'Faturamento', duracaoMin: 120 },
  outro: { nome: 'Outro', duracaoMin: 60 },
};
const TIPOS_ITEM = new Set(['treinamento', 'acompanhamento', 'config']);
const STATUS_CRONOGRAMA = new Set(['rascunho', 'publicado', 'ajuste_pedido', 'aceito']);
const MAX_ITENS = 20;
const MAX_PEDIDOS = 20;
const LIMITE_SLOTS = 36;

// ── Datas (sempre em São Paulo) ──────────────────────────────────────────────

const pad = (n) => String(n).padStart(2, '0');
const RE_ISO = /^\d{4}-\d{2}-\d{2}$/;
const RE_HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const isoDiaSP = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
export const epocaSP = (iso, minutos = 0) => Date.parse(`${iso}T${pad(Math.floor(minutos / 60))}:${pad(minutos % 60)}:00${FUSO}`);
const minutosSP = (ms) => {
  const p = new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false }).split(':');
  return Number(p[0]) * 60 + Number(p[1]);
};
const horaTxt = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
const isoValido = (s) => typeof s === 'string' && RE_ISO.test(s) && !Number.isNaN(epocaSP(s, 12 * 60)) && isoDiaSP(epocaSP(s, 12 * 60)) === s;
const horaParaMin = (h) => { const m = RE_HORA.exec(String(h || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const somaDias = (iso, n) => isoDiaSP(epocaSP(iso, 12 * 60) + n * 86400000);
const diaSemana = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay(); // o dia da semana de uma data civil não depende do fuso
export const ehUtil = (iso) => { const d = diaSemana(iso); return d >= 1 && d <= 5 && !ehFeriado(iso); };
const proximoUtil = (iso) => { let d = somaDias(iso, 1); while (!ehUtil(d)) d = somaDias(d, 1); return d; };
const anteriorUtil = (iso) => { let d = somaDias(iso, -1); while (!ehUtil(d)) d = somaDias(d, -1); return d; };
const somaUteis = (iso, n) => { let d = iso; for (let i = 0; i < n; i += 1) d = proximoUtil(d); return d; };

// ── Normalização do estado ───────────────────────────────────────────────────

const ID_RE = /^[a-z0-9]{2,12}$/;
const lista = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const textos = (v, maxItens, maxChars) => lista(v, maxItens).map((x) => texto(String(x ?? ''), maxChars)).filter(Boolean);

function sanearPessoa(p) {
  if (!p || typeof p !== 'object') return null;
  const nome = texto(p.nome, 80);
  if (!nome) return null;
  return { nome, papel: texto(p.papel, 80), lado: p.lado === 'londrisoft' ? 'londrisoft' : 'cliente', responsavel: p.responsavel === true };
}

function sanearIndisponibilidade(i) {
  if (!i || typeof i !== 'object') return null;
  const de = isoValido(i.de) ? i.de : null;
  const ate = isoValido(i.ate) && de && i.ate >= de ? i.ate : null;
  const n = i.diaSemana === null || i.diaSemana === undefined || i.diaSemana === '' ? NaN : Number(i.diaSemana);
  const dow = Number.isInteger(n) && n >= 0 && n <= 6 ? n : null;
  if (!de && dow === null) return null;
  const periodo = ['manha', 'tarde'].includes(i.periodo) ? i.periodo : 'dia';
  return { de, ate, diaSemana: de ? null : dow, periodo, motivo: texto(i.motivo, 120) };
}

function sanearItem(i, vistos) {
  if (!i || typeof i !== 'object') return null;
  const tipo = TIPOS_ITEM.has(i.tipo) ? i.tipo : null;
  if (!tipo) return null;
  let id = ID_RE.test(String(i.id || '')) ? String(i.id) : '';
  if (!id || vistos.has(id)) id = `i${vistos.size + 1}${Math.floor(Math.random() * 1296).toString(36)}`;
  vistos.add(id);
  const modulo = MODULOS[i.modulo] ? i.modulo : 'outro';
  const duracao = Number(i.duracaoMin);
  const dur = Number.isFinite(duracao) && duracao > 0 ? Math.min(480, Math.max(15, Math.round(duracao / 15) * 15)) : MODULOS[modulo].duracaoMin;
  const data = isoValido(i.data) ? i.data : null;
  const min = horaParaMin(i.hora);
  return {
    id,
    tipo,
    titulo: texto(i.titulo, 140) || (tipo === 'treinamento' ? `Treinamento · ${MODULOS[modulo].nome}` : tipo === 'acompanhamento' ? 'Acompanhamento pós-implantação' : 'Configuração interna'),
    modulo: tipo === 'treinamento' ? modulo : null,
    topicos: textos(i.topicos, 8, 140),
    duracaoMin: tipo === 'config' ? null : dur,
    data,
    hora: tipo === 'config' ? null : (min === null ? null : horaTxt(min)),
    participantes: textos(i.participantes, 10, 80),
    dependeDados: tipo === 'config' && i.dependeDados === true,
    reservaId: taskIdValido(String(i.reservaId || '')) ? String(i.reservaId) : null,
    feito: tipo === 'config' && i.feito === true,
    observacao: texto(i.observacao, 300),
    // Grupo de CNPJs: para quais unidades vale o encontro (ids dos projetos). Vazio = o grupo todo (ou projeto sem grupo).
    unidades: [...new Set(lista(i.unidades, 30).map((x) => String(x ?? '')).filter((x) => taskIdValido(x)))],
  };
}

/** Normaliza o cronograma gravado no projeto; null quando não há (ou não é utilizável). */
export function sanearCronograma(c) {
  if (!c || typeof c !== 'object') return null;
  const vistos = new Set();
  const r = c.resumo && typeof c.resumo === 'object' ? c.resumo : {};
  const pedidos = lista(c.pedidos, MAX_PEDIDOS).map((p, k) => {
    if (!p || typeof p !== 'object' || !texto(p.texto, 1200)) return null;
    return {
      id: ID_RE.test(String(p.id || '')) ? String(p.id) : `p${k + 1}`,
      texto: texto(p.texto, 1200),
      em: Number(p.em) || 0,
      status: ['aberto', 'aplicado', 'respondido'].includes(p.status) ? p.status : 'aberto',
      resolvidoEm: Number(p.resolvidoEm) || null,
    };
  }).filter(Boolean);
  const aceite = c.aceite && typeof c.aceite === 'object' && Number(c.aceite.em)
    ? { em: Number(c.aceite.em), versao: Number(c.aceite.versao) || 1 }
    : null;
  return {
    versao: Math.max(1, Number(c.versao) || 1),
    status: STATUS_CRONOGRAMA.has(c.status) ? c.status : 'rascunho',
    criadoEm: Number(c.criadoEm) || null,
    atualizadoEm: Number(c.atualizadoEm) || null,
    publicadoEm: Number(c.publicadoEm) || null,
    kickoffEm: Number(c.kickoffEm) || null,
    origem: c.origem === 'manual' ? 'manual' : 'ia',
    linkVersao: Math.max(1, Math.floor(Number(c.linkVersao) || 1)),
    abriuEm: Number(c.abriuEm) || null,
    resumo: {
      operacao: texto(r.operacao, 600),
      urgencia: ['baixa', 'normal', 'alta', 'urgente'].includes(r.urgencia) ? r.urgencia : null,
      tributacao: ['pendente', 'recebida', 'nao_informada'].includes(r.tributacao) ? r.tributacao : 'nao_informada',
      certificado: ['pendente', 'recebido', 'nao_possui', 'nao_informado'].includes(r.certificado) ? r.certificado : 'nao_informado',
      certificadoModelo: texto(r.certificadoModelo, 60),
      diagnostico: texto(r.diagnostico, 800),
    },
    indisponibilidades: lista(c.indisponibilidades, 20).map(sanearIndisponibilidade).filter(Boolean),
    dataLimiteDados: isoValido(c.dataLimiteDados) ? c.dataLimiteDados : null,
    pessoas: lista(c.pessoas, 12).map(sanearPessoa).filter(Boolean),
    itens: lista(c.itens, MAX_ITENS).map((i) => sanearItem(i, vistos)).filter(Boolean),
    pedidos,
    aceite,
  };
}

/** Resumo mínimo para o cartão do Kanban e o sino. */
export function resumoCronograma(c) {
  const s = sanearCronograma(c);
  if (!s) return null;
  return {
    status: s.status,
    versao: s.versao,
    publicadoEm: s.publicadoEm,
    aceitoEm: s.aceite ? s.aceite.em : null,
    ajustesAbertos: s.pedidos.filter((p) => p.status === 'aberto').length,
    pedidoAbertoEm: Math.max(0, ...s.pedidos.filter((p) => p.status === 'aberto').map((p) => p.em)) || null,
    pedidoAbertoTexto: ((s.pedidos.filter((p) => p.status === 'aberto').sort((x, y) => y.em - x.em)[0]) || {}).texto || '',
    itensComCliente: s.itens.filter((i) => i.tipo !== 'config').length,
    // Para o "Planejar meu dia" do ISM: o que ainda falta fazer por dentro.
    abriuEm: s.abriuEm,
    dadosPendentes: s.resumo.tributacao === 'pendente' || s.resumo.certificado === 'pendente',
    dataLimiteDados: s.dataLimiteDados,
    configsAbertas: s.itens.filter((i) => i.tipo === 'config' && !i.feito && i.data).slice(0, 12)
      .map((i) => ({ id: i.id, titulo: i.titulo, data: i.data, dependeDados: i.dependeDados, nUnidades: (i.unidades || []).length })),
  };
}

// ── Cálculo das datas ────────────────────────────────────────────────────────

function candidatosInicio(dur) {
  const candidatos = [];
  for (let m = DIA_INI; m + dur <= DIA_FIM; m += PASSO_MIN) {
    if (m < ALMOCO_FIM && m + dur > ALMOCO_INI) continue; // atravessa o almoço
    candidatos.push(m);
  }
  const preferidos = [14 * 60, 10 * 60, 15 * 60, 9 * 60, 16 * 60, 11 * 60];
  return candidatos.sort((a, b) => {
    const ia = preferidos.indexOf(a);
    const ib = preferidos.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return a - b;
  });
}

function bloqueadoPeloCliente(iso, ini, fim, indisponibilidades) {
  const dow = diaSemana(iso);
  return (indisponibilidades || []).some((i) => {
    const noDia = i.de ? iso >= i.de && iso <= (i.ate || i.de) : i.diaSemana === dow;
    if (!noDia) return false;
    if (i.periodo === 'dia') return true;
    if (i.periodo === 'manha') return ini < ALMOCO_INI;
    return fim > ALMOCO_INI; // tarde
  });
}

function conflita(iso, ini, fim, ocupados) {
  const a = epocaSP(iso, ini);
  const b = epocaSP(iso, fim);
  return (ocupados || []).some((o) => Number(o.inicio) < b && Number(o.fim) > a);
}

/** Primeiro horário livre no dia para uma reunião de `dur` minutos (ou null). */
export function primeiroHorarioLivre(iso, dur, ocupados, indisponibilidades) {
  if (!ehUtil(iso)) return null;
  for (const m of candidatosInicio(dur)) {
    if (bloqueadoPeloCliente(iso, m, m + dur, indisponibilidades)) continue;
    if (conflita(iso, m, m + dur, ocupados)) continue;
    return m;
  }
  return null;
}

/** Todos os horários livres de um dia, em ordem cronológica. */
function horariosLivresDoDia(iso, dur, ocupados, indisponibilidades) {
  if (!ehUtil(iso)) return [];
  return candidatosInicio(dur)
    .filter((m) => !bloqueadoPeloCliente(iso, m, m + dur, indisponibilidades) && !conflita(iso, m, m + dur, ocupados))
    .sort((a, b) => a - b);
}

const TITULO_CONFIG = {
  inicial: 'Configuração inicial: cadastros e parâmetros base',
  notas: 'Configuração: tributação e emissão de notas',
  junto: 'Configuração inicial e de emissão de notas',
};

/**
 * Monta o rascunho do cronograma a partir da estrutura (vinda da IA ou digitada) e da agenda do ISM.
 * Regras: dias úteis, 08h–18h com almoço de 1h30, fora das datas informadas pelo cliente, cada configuração interna
 * no dia útil anterior ao treinamento que ela prepara. Devolve `{ cronograma, avisos }`.
 */
export function montarRascunho(estrutura, { hojeMs = Date.now(), bloqueios = [] } = {}) {
  const e = estrutura && typeof estrutura === 'object' ? estrutura : {};
  const avisos = [];
  const indisponibilidades = lista(e.indisponibilidades, 20).map(sanearIndisponibilidade).filter(Boolean);
  const ocupados = bloqueios.map((b) => ({ inicio: Number(b.inicio), fim: Number(b.fim) })).filter((b) => b.inicio && b.fim);
  const hoje = isoDiaSP(hojeMs);
  const limite = somaDias(hoje, JANELA_DIAS);
  const itens = [];
  let n = 0;
  const id = () => { n += 1; return `i${n}`; };

  const treinos = lista(e.treinamentos, 12).filter((t) => t && typeof t === 'object').map((t) => {
    const modulo = MODULOS[t.modulo] ? t.modulo : 'outro';
    const dur = sanearItem({ tipo: 'treinamento', modulo, duracaoMin: t.duracaoMin }, new Set()).duracaoMin;
    return { modulo, dur, titulo: texto(t.titulo, 140) || `Treinamento · ${MODULOS[modulo].nome}`, topicos: textos(t.topicos, 8, 140), participantes: textos(t.participantes, 10, 80), unidades: lista(t.unidades, 30).map(String).filter((x) => taskIdValido(x)) };
  });

  const piso = proximoUtil(hoje); // nada acontece antes do próximo dia útil
  let cursor = piso;
  const colocados = [];
  // Projeto já em andamento (planejado a partir de uma reunião de treinamento, sem kickoff): sem configurações internas.
  const comConfig = e.configuracoes !== false;
  treinos.forEach((t, k) => {
    const precisaConfig = comConfig && (k === 0 || t.modulo === 'notas_fiscais');
    // O primeiro treinamento tem configuração antes: ela começa no próximo dia útil e o treinamento vem depois.
    let dia = k === 0 && comConfig ? proximoUtil(cursor) : cursor;
    let horario = null;
    for (let tentativas = 0; tentativas < 80 && dia <= limite; tentativas += 1) {
      horario = primeiroHorarioLivre(dia, t.dur, ocupados, indisponibilidades);
      if (horario !== null) break;
      dia = proximoUtil(dia);
    }
    if (horario === null) {
      avisos.push(`Não encontrei horário livre para "${t.titulo}" nos próximos ${JANELA_DIAS} dias. Defina a data à mão.`);
      colocados.push({ ...t, dia: null, horario: null, precisaConfig, k });
      return;
    }
    ocupados.push({ inicio: epocaSP(dia, horario), fim: epocaSP(dia, horario + t.dur) });
    colocados.push({ ...t, dia, horario, precisaConfig, k });
    cursor = proximoUtil(dia);
  });

  // Configurações internas: no dia útil anterior ao treinamento correspondente (nunca antes do próximo dia útil).
  const configs = new Map();
  colocados.forEach((t) => {
    if (!t.precisaConfig) return;
    const nota = t.modulo === 'notas_fiscais';
    const titulo = t.k === 0 && nota ? TITULO_CONFIG.junto : nota ? TITULO_CONFIG.notas : TITULO_CONFIG.inicial;
    let data = t.dia ? anteriorUtil(t.dia) : null;
    if (data && data < piso) data = piso;
    configs.set(t.k, { tipo: 'config', id: id(), titulo, data, dependeDados: nota, topicos: [], participantes: [] });
  });

  colocados.forEach((t) => {
    if (configs.has(t.k)) itens.push(configs.get(t.k));
    itens.push({
      tipo: 'treinamento', id: id(), modulo: t.modulo, titulo: t.titulo, topicos: t.topicos, duracaoMin: t.dur,
      data: t.dia, hora: t.horario === null ? null : horaTxt(t.horario), participantes: t.participantes, dependeDados: false, unidades: t.unidades,
    });
  });

  // Acompanhamento pós-implantação: 5 dias úteis depois do último treinamento.
  if (e.acompanhamento !== false && colocados.some((t) => t.dia)) {
    const ultimo = colocados.filter((t) => t.dia).map((t) => t.dia).sort().pop();
    let dia = somaUteis(ultimo, 5);
    let horario = null;
    for (let tentativas = 0; tentativas < 40 && dia <= limite; tentativas += 1) {
      horario = primeiroHorarioLivre(dia, 30, ocupados, indisponibilidades);
      if (horario !== null) break;
      dia = proximoUtil(dia);
    }
    if (horario !== null) {
      itens.push({ tipo: 'acompanhamento', id: id(), titulo: 'Acompanhamento pós-implantação', topicos: ['Conferir o uso real do sistema', 'Tirar dúvidas e fechar a implantação'], duracaoMin: 30, data: dia, hora: horaTxt(horario), participantes: [] });
    } else avisos.push('Não encontrei horário para o acompanhamento pós-implantação. Defina a data à mão.');
  }

  // Prazo para o cliente mandar tributação e certificado: dia útil anterior à primeira configuração que depende deles.
  const comDados = itens.filter((i) => i.tipo === 'config' && i.dependeDados && i.data).sort((a, b) => a.data.localeCompare(b.data))[0];
  let dataLimiteDados = null;
  if (comDados) {
    dataLimiteDados = anteriorUtil(comDados.data);
    if (dataLimiteDados < piso) dataLimiteDados = piso;
  }

  const bruto = {
    versao: 1,
    status: 'rascunho',
    criadoEm: hojeMs,
    atualizadoEm: hojeMs,
    origem: e.origem === 'manual' ? 'manual' : 'ia',
    resumo: {
      operacao: e.operacao, urgencia: e.urgencia, tributacao: e.tributacao, certificado: e.certificado,
      certificadoModelo: e.certificadoModelo, diagnostico: e.diagnostico,
    },
    indisponibilidades,
    dataLimiteDados,
    pessoas: e.pessoas,
    itens,
  };
  return { cronograma: sanearCronograma(bruto), avisos };
}

// ── Estrutura vinda da IA ────────────────────────────────────────────────────

export const INSTRUCOES_ESTRUTURAR_CRONOGRAMA = `Você vai ler a transcrição da reunião de KICKOFF de uma implantação da Londrisoft (ERP Gestor/Unique/Simplaz e outros) e ESTRUTURAR o que foi combinado com o cliente. Você NÃO escolhe datas de treinamento: só extrai o que foi dito.

Responda APENAS com um JSON (sem texto antes ou depois, sem bloco de código), neste formato:
{"operacao":"resumo curto da operação do cliente (até 500 caracteres)","urgencia":"baixa|normal|alta|urgente|null","tributacao":"pendente|recebida|nao_informada","certificado":"pendente|recebido|nao_possui|nao_informado","certificadoModelo":"A1, A3 etc., ou vazio","diagnostico":"sistema atual, estoque, notas fiscais, faturamento e focos específicos mencionados (até 600 caracteres)","pessoas":[{"nome":"","papel":"","lado":"cliente|londrisoft","responsavel":false}],"indisponibilidades":[{"de":"YYYY-MM-DD","ate":"YYYY-MM-DD ou vazio","diaSemana":null,"periodo":"dia|manha|tarde","motivo":""}],"treinamentos":[{"modulo":"cadastro|notas_fiscais|financeiro|faturamento|outro","titulo":"","topicos":["..."],"duracaoMin":90,"participantes":["nome"]}],"acompanhamento":true}

Regras:
- Não invente. Se algo não foi dito, deixe vazio, null, "nao_informada"/"nao_informado" ou lista vazia.
- "treinamentos": só o que foi combinado ou claramente necessário pelo que o cliente disse usar. Os módulos de referência são cadastro, notas_fiscais, financeiro e faturamento, sem ordem obrigatória; o conteúdo varia por cliente (ex.: faturamento com montagem de kit). Cada treinamento tem de 2 a 6 "topicos" curtos que reflitam o foco dito na reunião. "duracaoMin": a duração dita; se não foi dita, use 90 para cadastro e notas_fiscais, 60 para financeiro e 120 para faturamento.
- "pessoas": quem a reunião cita (nome e papel). Marque "responsavel": true para quem foi indicado como responsável pela implantação (do lado do cliente e do lado da Londrisoft). "participantes" de cada treinamento: nomes que foram indicados para aquele treinamento; vazio se não foi dito.
- "indisponibilidades": datas ou períodos em que o cliente disse que NÃO pode. Use a data de hoje informada na mensagem para resolver datas sem ano. Para algo recorrente ("às terças de manhã") use "diaSemana" (0=domingo ... 6=sábado), "de" vazio e o período. Datas devem ser YYYY-MM-DD.
- "tributacao": "recebida" só se o cliente já passou os dados; "pendente" se ainda vai enviar. "certificado": "recebido" só se o arquivo e a senha já foram entregues; "pendente" se o cliente possui mas ainda não enviou; "nao_possui" se não tem; o modelo vai em "certificadoModelo".
- "acompanhamento": false só se a reunião disse que não haverá acompanhamento pós-implantação; caso contrário true.`;

// ── Sugestão de treinamentos a partir de uma reunião qualquer (treinamento, alinhamento) ──────────────────

export const MOTIVOS_SUGESTAO = { duvida: 'Dúvida do cliente', uso_principal: 'Vai usar bastante', nao_concluido: 'Não concluído na reunião', combinado: 'Combinado na reunião' };

export const INSTRUCOES_SUGERIR_TREINAMENTOS = `Você vai ler a transcrição de uma reunião de uma implantação da Londrisoft (ERP Gestor/Unique/Simplaz e outros). Pode ser um treinamento, um alinhamento ou uma conversa de acompanhamento: o projeto já está em andamento. Sua tarefa é SUGERIR os próximos treinamentos para o ISM montar o cronograma. O ISM decide, então sugira com base no que a reunião mostrou, sem inventar.

Responda APENAS com um JSON (sem texto antes ou depois, sem bloco de código), neste formato:
{"resumoReuniao":"o que a reunião tratou e o que o cliente demonstrou, até 500 caracteres","sugestoes":[{"modulo":"cadastro|notas_fiscais|financeiro|faturamento|outro","titulo":"título curto","topicos":["tópico"],"duracaoMin":60,"participantes":["nome"],"motivos":["duvida|uso_principal|nao_concluido|combinado"],"porque":"uma frase dizendo o que na reunião levou a esta sugestão","prioridade":"alta|media|baixa"}],"jaCoberto":["assuntos que a reunião já resolveu bem e não precisam de novo treinamento"],"pessoas":[{"nome":"","papel":"","lado":"cliente|londrisoft","responsavel":false}],"indisponibilidades":[{"de":"AAAA-MM-DD","ate":"AAAA-MM-DD ou null","diaSemana":null,"periodo":"dia|manha|tarde","motivo":""}],"acompanhamento":true}

Regras:
- Não invente. Cada sugestão precisa de um fundamento na reunião, escrito em "porque" (ex.: "perguntou duas vezes como emitir nota de devolução"). Sem fundamento, não sugira.
- "motivos" (um ou mais): "duvida" = o cliente demonstrou dúvida ou dificuldade; "uso_principal" = o cliente disse que vai usar muito essa funcionalidade ou ela é o centro da operação dele; "nao_concluido" = o assunto começou na reunião e ficou pela metade, ou foi adiado por falta de tempo; "combinado" = ficou combinado fazer um treinamento ou uma sessão específica.
- "prioridade": alta para o que trava a operação do cliente ou foi pedido por ele; baixa para o que é só complemento.
- Os módulos de referência são cadastro, notas_fiscais, financeiro e faturamento, sem ordem obrigatória; o conteúdo varia conforme o foco da operação (ex.: faturamento com montagem de kit). Use "outro" para o que não for desses módulos. Ponha em "topicos" só os pontos principais (até 8), no foco do que a reunião mostrou. Ordene as sugestões na ordem em que fariam mais sentido.
- Não repita o que a mensagem diz que já está no cronograma ou já foi treinado. Se a reunião fechou bem um assunto, liste em "jaCoberto" em vez de sugerir.
- "participantes": só quem a reunião indicou para aquele assunto; vazio se não ficou claro.
- "indisponibilidades": datas ou períodos em que o cliente disse que NÃO pode. Use a data de hoje informada na mensagem para resolver datas sem ano. Para algo recorrente ("às terças de manhã") use "diaSemana" (0=domingo a 6=sábado) sem "de".
- Se a reunião não trouxer base para nenhuma sugestão, devolva "sugestoes" vazio.`;

/** Valida e limpa o JSON de sugestões devolvido pela IA; null quando não há nenhuma sugestão aproveitável. */
export function sanearSugestoesIa(json, hojeMs = Date.now(), idsUnidades = null) {
  if (!json || typeof json !== 'object') return null;
  const hoje = isoDiaSP(hojeMs);
  const sugestoes = lista(json.sugestoes, 12).map((t) => {
    if (!t || typeof t !== 'object') return null;
    const modulo = MODULOS[t.modulo] ? t.modulo : 'outro';
    const motivos = [...new Set(lista(t.motivos, 6).map(String).filter((m) => MOTIVOS_SUGESTAO[m]))];
    return {
      modulo,
      titulo: texto(t.titulo, 140) || `Treinamento · ${MODULOS[modulo].nome}`,
      topicos: textos(t.topicos, 8, 140),
      duracaoMin: Number.isFinite(Number(t.duracaoMin)) ? Number(t.duracaoMin) : null,
      participantes: textos(t.participantes, 10, 80),
      motivos,
      porque: texto(t.porque, 300),
      prioridade: ['alta', 'media', 'baixa'].includes(t.prioridade) ? t.prioridade : 'media',
      unidades: idsUnidades ? [...new Set(lista(t.unidades, 30).map(String).filter((x) => idsUnidades.has(x)))] : [],
    };
  }).filter((t) => t && t.porque); // sem fundamento na reunião, não vale como sugestão
  if (!sugestoes.length) return null;
  return {
    resumoReuniao: texto(json.resumoReuniao, 600),
    sugestoes,
    jaCoberto: textos(json.jaCoberto, 10, 160),
    pessoas: lista(json.pessoas, 12).map(sanearPessoa).filter(Boolean),
    indisponibilidades: lista(json.indisponibilidades, 20).map(sanearIndisponibilidade).filter((i) => i && (!i.de || (i.ate || i.de) >= hoje)),
    acompanhamento: json.acompanhamento !== false,
  };
}

/** Valida e limpa o JSON devolvido pela IA; null quando não dá para aproveitar. */
export function sanearEstruturaIa(json, hojeMs = Date.now(), idsUnidades = null) {
  if (!json || typeof json !== 'object') return null;
  const hoje = isoDiaSP(hojeMs);
  const treinamentos = lista(json.treinamentos, 12).map((t) => {
    if (!t || typeof t !== 'object') return null;
    return {
      modulo: MODULOS[t.modulo] ? t.modulo : 'outro',
      titulo: texto(t.titulo, 140),
      topicos: textos(t.topicos, 8, 140),
      duracaoMin: Number.isFinite(Number(t.duracaoMin)) ? Number(t.duracaoMin) : null,
      participantes: textos(t.participantes, 10, 80),
      // só ids de unidades do grupo que a IA recebeu; qualquer outra coisa é descartada (vazio = grupo todo)
      unidades: idsUnidades ? [...new Set(lista(t.unidades, 30).map(String).filter((x) => idsUnidades.has(x)))] : [],
    };
  }).filter(Boolean);
  if (!treinamentos.length) return null;
  const indisponibilidades = lista(json.indisponibilidades, 20).map(sanearIndisponibilidade)
    .filter((i) => i && (!i.de || (i.ate || i.de) >= hoje)); // datas que já passaram não importam
  return {
    operacao: texto(json.operacao, 600),
    urgencia: json.urgencia,
    tributacao: json.tributacao,
    certificado: json.certificado,
    certificadoModelo: texto(json.certificadoModelo, 60),
    diagnostico: texto(json.diagnostico, 800),
    pessoas: lista(json.pessoas, 12).map(sanearPessoa).filter(Boolean),
    indisponibilidades,
    treinamentos,
    acompanhamento: json.acompanhamento !== false,
  };
}

// ── Horário real (reserva vigente) ───────────────────────────────────────────

function reservaVigente(item, porId) {
  let r = item.reservaId ? porId.get(item.reservaId) : null;
  for (let guarda = 0; r && statusDaDescricaoReserva(r.description) === 'reagendado' && guarda < 12; guarda += 1) {
    const prox = proximaReservaIdDaDescricaoReserva(r.description);
    r = prox ? porId.get(prox) : null;
  }
  return r || null;
}

/** Itens com o horário REAL da agenda (a reserva pode ter sido reagendada na aba Agenda ou pelo cliente). */
export function itensComHorarioReal(cron, reservas) {
  const porId = new Map((reservas || []).map((r) => [r.id, r]));
  return cron.itens.map((i) => {
    if (i.tipo === 'config') return { ...i };
    const r = reservaVigente(i, porId);
    if (!r) {
      const ini = i.data && i.hora ? epocaSP(i.data, horaParaMin(i.hora)) : null;
      return { ...i, inicio: ini, fim: ini && i.duracaoMin ? ini + i.duracaoMin * 60000 : null, situacao: i.reservaId ? 'sem_reserva' : 'a_publicar', reservaVigenteId: null, linkReuniao: '' };
    }
    const st = statusDaDescricaoReserva(r.description);
    return {
      ...i,
      inicio: Number(r.start_date) || null,
      fim: Number(r.due_date) || null,
      situacao: st === 'compareceu' ? 'realizado' : st === 'nao_compareceu' ? 'nao_compareceu' : 'agendado',
      reservaVigenteId: r.id,
      linkReuniao: linkDaDescricaoReserva(r.description) || '',
    };
  });
}

/** Início (ms) do kickoff realizado mais recente do projeto, ou null. */
export function kickoffRealizadoEm(projetoId, reservas) {
  const inicios = (reservas || []).filter((r) => projetoDaDescricaoReserva(r.description) === projetoId
    && KICKOFF_RE.test(String(r.name || '')) && !internaDaDescricaoReserva(r.description)
    && statusDaDescricaoReserva(r.description) === 'compareceu').map((r) => Number(r.start_date)).filter(Boolean);
  return inicios.length ? Math.max(...inicios) : null;
}

// ── Carregamento do projeto ──────────────────────────────────────────────────

async function carregarProjeto(id) {
  const { pai, subtasks } = await obterTaskComSubtasks(id).catch(() => ({ pai: null, subtasks: [] }));
  if (!pai || String(pai.list?.id || '') !== LISTA_IMPLANTACOES_WAIPE || pai.parent) return null;
  return { pai, subtasks, estado: parseWaipeState(pai.description) };
}

/** O que a IA precisa saber do projeto para sugerir treinamentos: o plano contratado e o que o cronograma atual já prevê. */
export async function contextoDeTreinamentos(projetoId) {
  const proj = await carregarProjeto(projetoId);
  if (!proj) return null;
  const cron = sanearCronograma(proj.estado.cronograma);
  return {
    plano: planoDoProjeto(proj.subtasks),
    jaPlanejados: cron ? cron.itens.filter((i) => i.tipo === 'treinamento').map((i) => ({ titulo: i.titulo, data: i.data })) : [],
  };
}

/**
 * Unidades (CNPJs) do grupo do projeto, principal primeiro; [] quando o projeto não está em um grupo.
 * Uma leitura da lista de projetos; só é chamada ao montar o cronograma por IA e ao abrir a página do cliente.
 */
export async function unidadesDoGrupo(estado) {
  const g = sanearGrupo(estado && estado.grupo);
  if (!g) return [];
  const todos = (await listarImplantacoes()).filter((t) => !t.parent).map((t) => ({ t, e: parseWaipeState(t.description) }))
    .filter(({ e }) => { const x = sanearGrupo(e.grupo); return x && x.id === g.id; });
  if (todos.length < 2) return [];
  return todos.map(({ t, e }) => {
    const cnpj = String(e.cnpj || '').replace(/\D/g, '').slice(0, 14);
    const cliente = texto(e.cliente, 120) || t.name;
    return { id: t.id, cliente, cnpj, principal: sanearGrupo(e.grupo).principal === true, rotulo: rotuloCurto(cliente, cnpj) };
  }).sort((a, b) => (b.principal ? 1 : 0) - (a.principal ? 1 : 0) || ordemCnpj(a.cnpj).localeCompare(ordemCnpj(b.cnpj)));
}

async function gravarCronograma(pai, estado, cronograma) {
  await atualizarTask(pai.id, { markdown_description: stringifyWaipeState(pai.description, { ...estado, cronograma }) });
}

const ismDoProjeto = (pai, estado, deps) => {
  const ids = deps.ismIdsDoProjeto(pai, estado).filter((i) => ISM_OPCOES.some((o) => o.id === i));
  return ids[0] || ISM_PADRAO_ID;
};
/** Nome do cliente para falar com ele: tira o prefixo interno do projeto ("Cliente Novo - X", "Migração Nuvem - X"). */
export const nomeClienteLimpo = (s) => {
  const bruto = String(s || '').trim();
  const limpo = bruto.replace(/^(cliente novo|migra[çc][ãa]o[^-–—:]*)\s*[-–—:]\s*/i, '').trim();
  return limpo || bruto;
};
const nomeIsm = (id) => ISM_OPCOES.find((o) => o.id === Number(id))?.nome || '';
const linkDoCronograma = (pai, cron, deps) => `${deps.SITE_ORIGEM}/cronograma.html?t=${encodeURIComponent(assinarTokenCronograma(pai.id, cron.linkVersao))}`;
const fmtDia = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '—');
const fmtDataHora = (ms) => `${fmtDia(isoDiaSP(ms))} às ${horaTxt(minutosSP(ms))}`;
const autorMarcado = (nome) => (nome ? `[[AUTOR:${texto(nome, 60).replace(/\]/g, '')}]]` : '');

function planoDoProjeto(subtasks) {
  const nomes = [];
  for (const t of subtasks || []) {
    const e = parseWaipeState(t.description);
    if (e.tipo !== 'solucao') continue;
    if (/^\s*(waipe|deploy)/i.test(String(e.produto || '')) || (/^\s*treinamento/i.test(String(e.produto || '')) && /^\s*(waipe|deploy)/i.test(String(e.planoSugerido || '')))) continue;
    const nome = [texto(e.produto, 60), texto(e.planoSugerido, 60)].filter(Boolean).join(' ');
    if (nome && !nomes.includes(nome)) nomes.push(nome);
  }
  return nomes.join(' + ');
}

// ── Transcrição do kickoff (sob demanda) ─────────────────────────────────────

/** Reuniões já realizadas (ou pelo menos já passadas) com o cliente, das mais novas para as mais antigas. */
function reunioesPassadas(reservas, projetoIds, agora) {
  const ids = new Set(projetoIds);
  return reservas.filter((r) => ids.has(projetoDaDescricaoReserva(r.description)) && !internaDaDescricaoReserva(r.description)
    && !['reagendado', 'cancelado'].includes(statusDaDescricaoReserva(r.description)) && Number(r.start_date) <= agora)
    .sort((a, b) => Number(b.start_date) - Number(a.start_date));
}

/**
 * Anotação do Meet de uma reunião do projeto. Sem `reservaId`, a do kickoff mais recente (comportamento de sempre);
 * com `reservaId`, a reunião escolhida (treinamento, alinhamento…), que precisa ser do projeto ou de uma unidade do grupo.
 */
async function buscarTranscricaoKickoff(projetoId, agora = Date.now(), { reservaId = null, projetoIds = null } = {}) {
  const reservas = await listarReservas();
  const passadas = reunioesPassadas(reservas, projetoIds || [projetoId], agora);
  let alvo;
  if (reservaId) {
    alvo = passadas.find((r) => r.id === reservaId);
    if (!alvo) return { encontrada: false, motivo: 'sem_reuniao' };
  } else {
    const kicks = passadas.filter((r) => projetoDaDescricaoReserva(r.description) === projetoId && KICKOFF_RE.test(String(r.name || '')));
    alvo = kicks.find((r) => googleEventIdDaDescricaoReserva(r.description)) || kicks[0];
  }
  if (!alvo) return { encontrada: false, motivo: 'sem_reuniao' };
  const reserva = { id: alvo.id, nome: texto(alvo.name, 200), inicio: Number(alvo.start_date) || null };
  const eventoId = googleEventIdDaDescricaoReserva(alvo.description);
  const ismId = Number(responsavelDaDescricaoReserva(alvo.description)) || Number(alvo.assignees?.[0]?.id) || null;
  if (!eventoId || !ismId) return { encontrada: false, motivo: 'sem_google', reserva };
  const token = await obterTokenGoogle(ismId);
  if (!token) return { encontrada: false, motivo: 'sem_google', reserva };
  try {
    const acesso = await renovarAccessToken(token.refreshToken);
    const evento = await obterEvento(acesso, eventoId);
    const anexo = (evento?.attachments || []).find((a) => a.mimeType === MIMETYPE_GOOGLE_DOC);
    if (!anexo?.fileId) return { encontrada: false, motivo: 'sem_anotacao_ainda', reserva };
    const doc = await exportarDocGoogle(acesso, anexo.fileId);
    if (!doc || doc.trim().length < 20) return { encontrada: false, motivo: 'anotacao_vazia', reserva };
    return { encontrada: true, texto: doc.slice(0, 60000), reserva };
  } catch (e) {
    if (!(e instanceof ErroGoogle)) throw e;
    return { encontrada: false, motivo: 'google_erro', reserva };
  }
}

// ── Ações do ISM ─────────────────────────────────────────────────────────────

const OPS_ISM = new Set(['ler', 'transcricao', 'reunioes', 'rascunho', 'salvar', 'publicar', 'pedido', 'novo-link', 'descartar', 'excluir', 'config-feito']);

function visaoIsm(cron, reservas, pai, deps) {
  if (!cron) return { cronograma: null, link: null };
  return {
    cronograma: { ...cron, itens: itensComHorarioReal(cron, reservas) },
    link: cron.status !== 'rascunho' ? linkDoCronograma(pai, cron, deps) : null,
  };
}

export async function acaoCronogramaHub(req, res, sessao, deps) {
  res.setHeader('Cache-Control', 'no-store');
  if (!podeEscrever(sessao)) return erro(res, 403, 'somente_leitura', 'Seu perfil tem acesso somente de leitura.');
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: 200 * 1024 });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');
  if (!OPS_ISM.has(corpo.op)) return erro(res, 400, 'op_invalida', 'Operação inválida.');
  const proj = await carregarProjeto(corpo.id);
  if (!proj) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  const { pai, subtasks, estado } = proj;
  if (sessao.nivel === 'csm' && !pertenceAoCsm(csmDaDescricaoImplantacao(pai.description), sessao.csm)) {
    return erro(res, 403, 'fora_da_carteira', 'Este projeto não está na sua carteira.');
  }
  if (!estado.painelHub) return erro(res, 409, 'nao_migrado', 'Este projeto ainda está no painel antigo.');

  const agora = Date.now();
  const cron = sanearCronograma(estado.cronograma);
  const op = corpo.op;

  if (op === 'ler') {
    const reservas = cron ? await listarReservas() : [];
    return res.status(200).json({ ok: true, ...visaoIsm(cron, reservas, pai, deps) });
  }

  // Ids do projeto e das unidades do grupo: a reunião de treinamento pode ter sido marcada em qualquer uma delas.
  const idsDoProjeto = async () => [pai.id, ...(await unidadesDoGrupo(estado).catch(() => [])).map((x) => x.id)];

  if (op === 'reunioes') {
    const ids = await idsDoProjeto();
    const lista = reunioesPassadas(await listarReservas(), ids, agora).slice(0, 20).map((r) => ({
      id: r.id, nome: texto(r.name, 160), inicio: Number(r.start_date) || null, kickoff: KICKOFF_RE.test(String(r.name || '')),
      projetoId: projetoDaDescricaoReserva(r.description), doGoogle: !!googleEventIdDaDescricaoReserva(r.description),
    }));
    return res.status(200).json({ ok: true, reunioes: lista });
  }

  if (op === 'transcricao') {
    const reservaId = corpo.reservaId ? String(corpo.reservaId) : null;
    if (reservaId && !taskIdValido(reservaId)) return erro(res, 400, 'reserva_invalida', 'Reunião inválida.');
    const r = await buscarTranscricaoKickoff(pai.id, agora, { reservaId, projetoIds: reservaId ? await idsDoProjeto() : null });
    return res.status(200).json({ ok: true, ...r });
  }

  if (op === 'rascunho') {
    if (cron && cron.status !== 'rascunho' && corpo.substituir !== true) {
      return erro(res, 409, 'ja_publicado', 'Este projeto já tem um cronograma publicado. Edite o existente.');
    }
    if (cron && cron.itens.some((i) => i.reservaId)) {
      return erro(res, 409, 'tem_reservas', 'O cronograma atual já tem reuniões na agenda. Edite o existente em vez de refazer.');
    }
    const ismId = ismDoProjeto(pai, estado, deps);
    const bloqueios = await deps.disponibilidadeIsmCore(ismId, agora, agora + (JANELA_DIAS + 4) * 86400000);
    const estrutura = corpo.estrutura && typeof corpo.estrutura === 'object' ? corpo.estrutura : {};
    const { cronograma: novo, avisos } = montarRascunho({ ...estrutura, origem: corpo.manual === true ? 'manual' : 'ia' }, { hojeMs: agora, bloqueios });
    const reservas = await listarReservas();
    // Data da reunião que originou o cronograma (o cliente lê "o que combinamos na nossa reunião de …"): a escolhida pelo
    // ISM (treinamento, alinhamento), se válida e já passada; senão a do kickoff realizado.
    const origemMs = Number(corpo.reuniaoEm);
    const reuniaoEm = Number.isFinite(origemMs) && origemMs > agora - 400 * 86400000 && origemMs <= agora ? origemMs : null;
    const final = { ...novo, linkVersao: cron ? cron.linkVersao : 1, kickoffEm: reuniaoEm || kickoffRealizadoEm(pai.id, reservas) };
    await gravarCronograma(pai, estado, final);
    return res.status(200).json({ ok: true, cronograma: { ...final, itens: itensComHorarioReal(final, reservas) }, avisos });
  }

  if (!cron) return erro(res, 409, 'sem_cronograma', 'Este projeto ainda não tem cronograma. Planeje primeiro.');

  if (op === 'descartar') {
    if (cron.status !== 'rascunho' || cron.itens.some((i) => i.reservaId)) {
      return erro(res, 409, 'nao_descartavel', 'Só dá para descartar um rascunho que ainda não criou reuniões.');
    }
    await gravarCronograma(pai, estado, null);
    return res.status(200).json({ ok: true, cronograma: null });
  }

  // Exclui o cronograma inteiro, inclusive o já publicado: cancela as reuniões que ainda não aconteceram (agenda do Google e
  // ClickUp) e invalida o link do cliente. Reunião já realizada fica como está (é histórico).
  if (op === 'excluir') {
    if (corpo.confirmar !== true) return erro(res, 400, 'confirmacao_necessaria', 'Confirme a exclusão do cronograma.');
    const reservas = await listarReservas();
    const porId = new Map(reservas.map((r) => [r.id, r]));
    const aCancelar = new Map();
    let mantidas = 0;
    for (const i of cron.itens) {
      if (i.tipo === 'config' || !i.reservaId) continue;
      const r = reservaVigente(i, porId);
      if (!r || projetoDaDescricaoReserva(r.description) !== pai.id) continue;
      if (statusDaDescricaoReserva(r.description) === 'agendado' && Number(r.start_date) > agora) aCancelar.set(r.id, r);
      else mantidas += 1;
    }
    let canceladas = 0;
    for (const id of aCancelar.keys()) { if (await deps.cancelarReservaCore(id)) canceladas += 1; }
    await gravarCronograma(pai, estado, null);
    await criarComentario(pai.id, `${autorMarcado(sessao.nome)}🗑️ **Cronograma da implantação excluído** por ${sessao.nome}. ${canceladas} reunião(ões) cancelada(s) na agenda${mantidas ? `; ${mantidas} já realizada(s) ou passada(s) mantida(s)` : ''}. O link enviado ao cliente deixou de funcionar.`).catch(() => {});
    return res.status(200).json({ ok: true, cronograma: null, canceladas, mantidas });
  }

  if (op === 'novo-link') {
    const novo = { ...cron, linkVersao: cron.linkVersao + 1, atualizadoEm: agora };
    await gravarCronograma(pai, estado, novo);
    return res.status(200).json({ ok: true, ...visaoIsm(novo, await listarReservas(), pai, deps) });
  }

  if (op === 'config-feito') {
    const item = cron.itens.find((i) => i.id === String(corpo.itemId || '') && i.tipo === 'config');
    if (!item) return erro(res, 400, 'item_invalido', 'Item inválido.');
    const novo = { ...cron, atualizadoEm: agora, itens: cron.itens.map((i) => (i.id === item.id ? { ...i, feito: corpo.feito === true } : i)) };
    await gravarCronograma(pai, estado, novo);
    return res.status(200).json({ ok: true, ...visaoIsm(novo, await listarReservas(), pai, deps) });
  }

  if (op === 'pedido') {
    const pedido = cron.pedidos.find((p) => p.id === String(corpo.pedidoId || ''));
    if (!pedido) return erro(res, 400, 'pedido_invalido', 'Pedido de ajuste inválido.');
    const status = ['aplicado', 'respondido'].includes(corpo.status) ? corpo.status : null;
    if (!status) return erro(res, 400, 'status_invalido', 'Status inválido.');
    const pedidos = cron.pedidos.map((p) => (p.id === pedido.id ? { ...p, status, resolvidoEm: agora } : p));
    let novoStatus = cron.status;
    if (cron.status === 'ajuste_pedido' && !pedidos.some((p) => p.status === 'aberto')) novoStatus = cron.aceite && cron.aceite.versao === cron.versao ? 'aceito' : 'publicado';
    const novo = { ...cron, pedidos, status: novoStatus, atualizadoEm: agora };
    await gravarCronograma(pai, estado, novo);
    return res.status(200).json({ ok: true, ...visaoIsm(novo, await listarReservas(), pai, deps) });
  }

  if (op === 'salvar') {
    const entrada = sanearCronograma({
      ...(corpo.cronograma && typeof corpo.cronograma === 'object' ? corpo.cronograma : {}),
      versao: cron.versao, status: cron.status, linkVersao: cron.linkVersao, pedidos: cron.pedidos, aceite: cron.aceite,
      publicadoEm: cron.publicadoEm, criadoEm: cron.criadoEm, abriuEm: cron.abriuEm, kickoffEm: cron.kickoffEm, origem: cron.origem,
    });
    if (!entrada || !entrada.itens.length) return erro(res, 400, 'cronograma_invalido', 'O cronograma precisa de pelo menos um item.');
    // reservaId é do servidor; "feito" só vale para configuração, e quem muda é a op config-feito (aqui preserva o que já existia).
    const antigos = new Map(cron.itens.map((i) => [i.id, i]));
    const itens = entrada.itens.map((i) => {
      const a = antigos.get(i.id);
      return { ...i, reservaId: a ? a.reservaId : null, feito: a ? a.feito : false };
    });
    const novo = { ...entrada, itens, atualizadoEm: agora };
    await gravarCronograma(pai, estado, novo);
    return res.status(200).json({ ok: true, ...visaoIsm(novo, await listarReservas(), pai, deps) });
  }

  // op === 'publicar'
  return publicar({ res, sessao, deps, pai, subtasks, estado, cron, agora });
}

function validarParaPublicar(cron, agora) {
  const problemas = [];
  const reunioes = cron.itens.filter((i) => i.tipo !== 'config');
  if (!reunioes.some((i) => i.tipo === 'treinamento')) problemas.push('Inclua pelo menos um treinamento.');
  for (const i of reunioes) {
    if (!i.data || !i.hora) { problemas.push(`Defina data e horário de "${i.titulo}".`); continue; }
    const ini = epocaSP(i.data, horaParaMin(i.hora));
    if (!i.reservaId && ini <= agora) problemas.push(`"${i.titulo}" está no passado.`);
  }
  const marcados = reunioes.filter((i) => i.data && i.hora)
    .map((i) => ({ i, a: epocaSP(i.data, horaParaMin(i.hora)), b: epocaSP(i.data, horaParaMin(i.hora) + i.duracaoMin) }))
    .sort((x, y) => x.a - y.a);
  for (let k = 1; k < marcados.length; k += 1) {
    if (marcados[k].a < marcados[k - 1].b) problemas.push(`"${marcados[k].i.titulo}" começa antes de "${marcados[k - 1].i.titulo}" terminar.`);
  }
  return problemas;
}

async function publicar({ res, sessao, deps, pai, subtasks, estado, cron, agora }) {
  const problemas = validarParaPublicar(cron, agora);
  if (problemas.length) return res.status(400).json({ error: problemas[0], code: 'cronograma_incompleto', problemas });

  const ismId = ismDoProjeto(pai, estado, deps);
  const cliente = nomeClienteLimpo(texto(estado.cliente, 120) || pai.name);
  const convidados = [texto(estado.email, 200)].filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  const reservas = await listarReservas();
  const porId = new Map(reservas.map((r) => [r.id, r]));
  const itens = cron.itens.map((i) => ({ ...i }));
  const falhas = [];
  let criadas = 0;
  let remarcadas = 0;

  for (const i of itens) {
    if (i.tipo === 'config') continue;
    const inicio = epocaSP(i.data, horaParaMin(i.hora));
    const fim = inicio + i.duracaoMin * 60000;
    const vigente = reservaVigente(i, porId);
    if (vigente && statusDaDescricaoReserva(vigente.description) === 'agendado') {
      if (Number(vigente.start_date) === inicio && Number(vigente.due_date) === fim) { i.reservaId = vigente.id; continue; }
      const r = await deps.reagendarReservaCore({ id: vigente.id, reagendadoPor: 'londrisoft', novoInicio: inicio, novoFim: fim });
      if (r.erro) { falhas.push({ itemId: i.id, titulo: i.titulo, motivo: r.erro.corpo?.error || 'Não foi possível reagendar.' }); continue; }
      i.reservaId = r.id; remarcadas += 1; continue;
    }
    if (vigente) { i.reservaId = vigente.id; continue; } // já realizada: não mexe
    const r = await deps.criarReservaCore({
      titulo: `${i.titulo} — ${cliente}`.slice(0, 200), ismId, inicio, fim, convidados, projetoId: pai.id,
      observacao: i.topicos.length ? `Tópicos: ${i.topicos.join('; ')}` : '', interna: false, item: null,
    });
    if (r.erro) { falhas.push({ itemId: i.id, titulo: i.titulo, motivo: r.erro.corpo?.error || 'Não foi possível agendar.' }); continue; }
    i.reservaId = r.id; criadas += 1;
  }

  if (falhas.length) {
    // O que já foi criado fica registrado (sem duplicar numa nova tentativa).
    await gravarCronograma(pai, estado, { ...cron, itens, atualizadoEm: agora });
    return res.status(409).json({ error: falhas[0].motivo, code: 'conflito_agenda', falhas });
  }

  const jaPublicado = !!cron.publicadoEm;
  const publicado = { ...cron, itens, status: 'publicado', publicadoEm: agora, atualizadoEm: agora, versao: jaPublicado ? cron.versao + 1 : cron.versao, aceite: null };
  await gravarCronograma(pai, estado, publicado);

  const linhas = itens.map((i) => (i.tipo === 'config'
    ? `• ${fmtDia(i.data)} — ${i.titulo} (interno)`
    : `• ${fmtDia(i.data)} ${i.hora} — ${i.titulo} (${i.duracaoMin} min)${i.participantes.length ? ` · ${i.participantes.join(', ')}` : ''}`));
  const resumo = [
    `📅 **Cronograma da implantação ${jaPublicado ? 'atualizado' : 'publicado'}** (versão ${publicado.versao}) por ${sessao.nome}`,
    ...linhas,
    publicado.dataLimiteDados ? `Prazo para o cliente enviar tributação e certificado: ${fmtDia(publicado.dataLimiteDados)}.` : '',
    `Reuniões: ${criadas} criada(s), ${remarcadas} remarcada(s).`,
  ].filter(Boolean).join('\n');
  await criarComentario(pai.id, `${autorMarcado(sessao.nome)}${resumo}`).catch(() => {});

  return res.status(200).json({ ok: true, criadas, remarcadas, ...visaoIsm(publicado, await listarReservas(), pai, deps), plano: planoDoProjeto(subtasks), ismNome: nomeIsm(ismId) });
}

// ── Página pública do cliente ────────────────────────────────────────────────

const acessos = new Map();
function estourou(ip, max, janelaMs) {
  const agora = Date.now();
  if (acessos.size > 5000) acessos.clear();
  const chave = `${max}:${ip}`;
  const r = acessos.get(chave);
  if (!r || agora - r.inicio > janelaMs) { acessos.set(chave, { inicio: agora, total: 1 }); return false; }
  r.total += 1;
  return r.total > max;
}

async function projetoDoLink(res, token) {
  const t = verificarTokenCronograma(String(token || ''));
  if (!t || !taskIdValido(t.taskId)) { erro(res, 404, 'link_invalido', 'Link inválido ou expirado.'); return null; }
  const proj = await carregarProjeto(t.taskId);
  const cron = proj ? sanearCronograma(proj.estado.cronograma) : null;
  if (!proj || !cron || cron.status === 'rascunho' || cron.linkVersao !== t.versao) { erro(res, 404, 'link_invalido', 'Link inválido ou expirado.'); return null; }
  return { ...proj, cron, unidades: await unidadesDoGrupo(proj.estado) };
}

function visaoCliente({ pai, subtasks, estado, cron, unidades = [] }, reservas, deps) {
  const rotuloDe = new Map(unidades.map((x) => [x.id, x.rotulo]));
  const itens = itensComHorarioReal(cron, reservas).filter((i) => i.tipo !== 'config' && i.inicio).sort((a, b) => a.inicio - b.inicio);
  const ismId = ismDoProjeto(pai, estado, deps);
  const previsao = itens.map((i) => i.inicio).sort((a, b) => b - a)[0] || null;
  const dados = estado.dadosTributarios && typeof estado.dadosTributarios === 'object' ? estado.dadosTributarios : {};
  const tributacaoPendente = cron.resumo.tributacao === 'pendente' && !dados.preenchidoEm;
  const certificadoPendente = cron.resumo.certificado === 'pendente';
  const configNotas = cron.itens.find((i) => i.tipo === 'config' && i.dependeDados);
  return {
    cliente: nomeClienteLimpo(texto(estado.cliente, 120) || pai.name),
    plano: planoDoProjeto(subtasks),
    ism: { nome: nomeIsm(ismId) },
    reuniaoEm: cron.kickoffEm || null,
    status: cron.status,
    versao: cron.versao,
    aceite: cron.aceite,
    pedidoAberto: cron.pedidos.some((p) => p.status === 'aberto'),
    pessoas: cron.pessoas,
    // Grupo de CNPJs: o cliente vê para quem vale cada encontro (null = todos) e quais unidades fazem parte.
    unidades: unidades.length ? unidades.map((x) => ({ id: x.id, rotulo: x.rotulo, principal: x.principal })) : null,
    responsavelCliente: (cron.pessoas.find((p) => p.lado === 'cliente' && p.responsavel) || {}).nome || '',
    pendencias: {
      tributacao: tributacaoPendente,
      certificado: certificadoPendente,
      certificadoModelo: cron.resumo.certificadoModelo,
      limite: cron.dataLimiteDados,
      configuracaoPrevistaEm: configNotas ? configNotas.data : null,
      linkTributario: tributacaoPendente && deps.linkTributario ? deps.linkTributario(pai) : null,
    },
    encontros: itens.map((i) => ({
      id: i.id, tipo: i.tipo, titulo: i.titulo, topicos: i.topicos, participantes: i.participantes, duracaoMin: i.duracaoMin,
      paraUnidades: unidades.length && i.unidades && i.unidades.length ? i.unidades.map((x) => rotuloDe.get(x)).filter(Boolean) : null,
      inicio: i.inicio, fim: i.fim, situacao: i.situacao, link: i.linkReuniao || '',
      podeAjustar: i.situacao === 'agendado' && i.inicio > Date.now() + 12 * 3600000,
    })),
    proximos: itens.filter((i) => i.situacao !== 'realizado').length,
    previsaoFim: previsao,
  };
}

/** Horários livres do ISM para remarcar um encontro (próximos dias úteis, dentro da janela). */
async function slotsParaItem({ cron, pai, estado, deps, item }) {
  const agora = Date.now();
  const ismId = ismDoProjeto(pai, estado, deps);
  const dur = item.duracaoMin || 60;
  const hoje = isoDiaSP(agora);
  const de = proximoUtil(hoje);
  const ate = somaDias(hoje, 28);
  const ocupados = await deps.disponibilidadeIsmCore(ismId, epocaSP(de, 0), epocaSP(ate, 24 * 60 - 1));
  const out = [];
  for (let d = de; d <= ate && out.length < LIMITE_SLOTS; d = somaDias(d, 1)) {
    for (const m of horariosLivresDoDia(d, dur, ocupados, cron.indisponibilidades)) {
      if (out.length >= LIMITE_SLOTS) break;
      out.push({ inicio: epocaSP(d, m), fim: epocaSP(d, m + dur) });
    }
  }
  return out;
}

async function responderLink(req, res, deps) {
  if (estourou(ipCliente(req), 60, 10 * 60 * 1000)) return erro(res, 429, 'muitas_tentativas', 'Muitos acessos seguidos. Aguarde alguns minutos.');
  let corpo = {};
  if (req.method === 'POST') {
    try {
      corpo = await lerCorpo(req, { limiteBytes: 16 * 1024 });
    } catch (e) {
      if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
      throw e;
    }
  }
  const proj = await projetoDoLink(res, req.method === 'GET' ? req.query?.t : corpo.t);
  if (!proj) return undefined;
  const { pai, estado, cron } = proj;
  const agora = Date.now();

  if (req.method === 'GET') {
    if (!cron.abriuEm) await gravarCronograma(pai, estado, { ...cron, abriuEm: agora }).catch(() => {});
    return res.status(200).json(visaoCliente(proj, await listarReservas(), deps));
  }
  if (req.method !== 'POST') return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido.');

  const acao = String(corpo.acao || '');
  const reservas = await listarReservas();
  const itensReais = itensComHorarioReal(cron, reservas);

  if (acao === 'slots' || acao === 'ajustar-data') {
    const item = itensReais.find((i) => i.id === String(corpo.itemId || '') && i.tipo !== 'config');
    if (!item || item.situacao !== 'agendado' || !item.reservaVigenteId) return erro(res, 400, 'item_invalido', 'Este encontro não pode ser remarcado por aqui.');
    if (!(item.inicio > agora + 12 * 3600000)) return erro(res, 409, 'muito_proximo', 'Este encontro está muito próximo para ser remarcado por aqui. Fale com a gente pelo WhatsApp.');
    const slots = await slotsParaItem({ cron, pai, estado, deps, item });
    if (acao === 'slots') return res.status(200).json({ ok: true, slots });

    const slot = slots.find((s) => s.inicio === Number(corpo.inicio));
    if (!slot) return erro(res, 409, 'horario_indisponivel', 'Esse horário não está mais disponível. Escolha outro.');
    const r = await deps.reagendarReservaCore({ id: item.reservaVigenteId, reagendadoPor: 'cliente', novoInicio: slot.inicio, novoFim: slot.fim });
    if (r.erro) return erro(res, 409, 'horario_indisponivel', 'Esse horário não está mais disponível. Escolha outro.');
    const itens = cron.itens.map((i) => (i.id === item.id ? { ...i, reservaId: r.id, data: isoDiaSP(slot.inicio), hora: horaTxt(minutosSP(slot.inicio)) } : i));
    // Remarcar muda o que o cliente confirmou: pede nova confirmação.
    const reconfirmar = cron.status === 'aceito';
    const novo = { ...cron, itens, atualizadoEm: agora, status: reconfirmar ? 'publicado' : cron.status, aceite: reconfirmar ? null : cron.aceite };
    await gravarCronograma(pai, estado, novo);
    await criarComentario(pai.id, `${autorMarcado('Cliente (página do cronograma)')}🔁 O cliente remarcou "${item.titulo}" de ${fmtDataHora(item.inicio)} para ${fmtDataHora(slot.inicio)} pela página do cronograma.`).catch(() => {});
    return res.status(200).json({ ok: true, ...visaoCliente({ ...proj, cron: novo }, await listarReservas(), deps) });
  }

  if (acao === 'pedir-ajuste') {
    const t = texto(corpo.texto, 1200);
    if (t.length < 5) return erro(res, 400, 'texto_invalido', 'Conte o que você gostaria de ajustar.');
    if (cron.pedidos.filter((p) => p.status === 'aberto').length >= 5) return erro(res, 429, 'pedidos_demais', 'Já recebemos seus pedidos de ajuste. Vamos responder em breve.');
    const pedido = { id: `p${cron.pedidos.length + 1}${agora.toString(36).slice(-3)}`, texto: t, em: agora, status: 'aberto', resolvidoEm: null };
    const novo = { ...cron, pedidos: [...cron.pedidos, pedido].slice(-MAX_PEDIDOS), status: 'ajuste_pedido', atualizadoEm: agora };
    await gravarCronograma(pai, estado, novo);
    await criarComentario(pai.id, `${autorMarcado('Cliente (página do cronograma)')}✏️ **Pedido de ajuste no cronograma** (versão ${cron.versao}):\n${t}`).catch(() => {});
    return res.status(200).json({ ok: true, ...visaoCliente({ ...proj, cron: novo }, reservas, deps) });
  }

  if (acao === 'confirmar') {
    if (Number(corpo.versao) !== cron.versao) return erro(res, 409, 'versao_antiga', 'O cronograma foi atualizado. Recarregue a página para ver a versão mais recente.');
    if (cron.pedidos.some((p) => p.status === 'aberto')) return erro(res, 409, 'pedido_aberto', 'Você pediu um ajuste. Assim que atualizarmos, você poderá confirmar.');
    if (cron.status === 'aceito') return res.status(200).json({ ok: true, ...visaoCliente(proj, reservas, deps) });
    const novo = { ...cron, status: 'aceito', aceite: { em: agora, versao: cron.versao }, atualizadoEm: agora };
    await gravarCronograma(pai, estado, novo);
    await criarComentario(pai.id, `${autorMarcado('Cliente (página do cronograma)')}✅ **Cronograma confirmado pelo cliente** em ${fmtDataHora(agora)} (versão ${cron.versao}).`).catch(() => {});
    return res.status(200).json({ ok: true, ...visaoCliente({ ...proj, cron: novo }, reservas, deps) });
  }

  return erro(res, 400, 'acao_invalida', 'Ação inválida.');
}

export async function tratarPaginaCronograma(req, res, deps) {
  if (req.method === 'GET' || req.method === 'POST') return responderLink(req, res, deps);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido.');
}
