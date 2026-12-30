// Painel de Acompanhamento de clientes (acompanhamentos.html) — ações chamadas
// por api/clickup.js (mesma sessão do CS Hub, sem função nova na Vercel).
//
// Mesma estrutura do Painel de Cancelamentos, sem nada de cancelamento ou
// retenção: um card por acompanhamento (diagnóstico, treinamento, consultoria,
// oportunidade...) na lista "Acompanhamentos" do ClickUp.
//
//   GET  ?action=acompanhamentos                    -> { casos, meta }
//   GET  ?action=obter-acompanhamento&id=           -> { caso, descricao, comentarios }
//   GET  ?action=cliente-acompanhamento&idNucleo=|documento= -> cliente da carteira (para abrir)
//   POST ?action=criar-acompanhamento               { carteiraId | idNucleo | documento, tipo, objetivo, origem? }
//   POST ?action=salvar-acompanhamento              { id, status?, registro?, campos: { chave: valor } }
//   GET  ?action=situacao-acompanhamento&id=        -> produtos e boletos (LondriConnect, ao vivo)
//   GET  ?action=conversa-acompanhamento&id=&telefone= -> conversa no uTalk (só leitura)
//   POST ?action=whatsapp-acompanhamento            { id, telefone, mensagem }
//   GET  ?action=analises-acompanhamento&id=        -> análises N2 do cliente (todos os status)
//   POST ?action=slack-acompanhamento               { id, canal, comentario } -> posta a atualização no canal do projeto
//
// Os campos da lista são achados pelo NOME (criados à mão no ClickUp). Campo
// que falta não derruba o painel: a função dele some e a gestão vê o aviso.
//
// Permissões (decididas AQUI, não na tela):
//   gestao -> todos os casos, pode trocar o gerente;
//   csm    -> só casos e clientes da carteira dele;
//   demais -> sem acesso.

import { erro, lerCorpo, texto, taskIdValido, ErroCorpo } from './http.js';
import { podeEscrever } from './auth.js';
import { pertenceAoCsm } from './auth.js';
import {
  LISTA_ACOMPANHAMENTOS,
  CF_CARTEIRA_EM_ACOMPANHAMENTO,
  atribuirSePossivel,
  atualizarTask,
  carteiraPorIdOuDocumento,
  cfVal,
  cfOpcaoId,
  criarComentario,
  criarTaskNaLista,
  gravarCampo,
  limparCampo,
  listarComentarios,
  listarTasksDaLista,
  metaDaLista,
  obterTaskComMarkdown,
  resumoCarteira,
  tasksPorCampo,
  analisesDoCliente,
  LISTA_IMPLANTACOES_WAIPE,
  parseWaipeState,
} from './clickup.js';
import { usuarioGerente, partesBrasilia } from './cancelamento.js';
import { _interno as interCancelamento } from './cancelamento-painel.js';
import { dadosClientePorDocumento } from './londriconnect.js';
import { eventosDosCasos, JANELA_DIAS } from './notificacoes.js';
import { postarSlackNoCanal, escaparSlack, ErroSlack, ErroConfigSlack } from './slack.js';
import { telefoneParaE164, garantirContato, garantirConversa, enviarMensagem, buscarHistoricoConversa } from './umbler.js';

export const ACOES_PAINEL_ACOMPANHAMENTO = new Set([
  'acompanhamentos', 'obter-acompanhamento', 'cliente-acompanhamento', 'criar-acompanhamento',
  'salvar-acompanhamento', 'situacao-acompanhamento', 'conversa-acompanhamento', 'whatsapp-acompanhamento',
  'analises-acompanhamento', 'slack-acompanhamento', 'notificacoes-acompanhamento',
]);
const NIVEIS_PAINEL = new Set(['gestao', 'csm']);

/** Campos da lista, pelo nome (comparação sem acento, caixa nem emoji). */
export const NOMES_CAMPOS = {
  tipo: 'Tipo de acompanhamento',
  gerente: 'Gerente de contas',
  cnpj: 'CNPJ/CPF',
  idNucleo: 'ID Núcleo',
  mensalidade: 'Mensalidade',
  painel: 'Painel - dados',
  etapaDesde: 'Etapa desde',
  // Opcionais: gravados pela rotina diária do Londrisoft OS.
  osSincronizadoAte: 'OS - sincronizado até',
  osUltimaInteracaoTime: 'OS - última interação do time',
  osUltimoContatoCliente: 'OS - último contato do cliente',
};
/** Outros nomes aceitos para o mesmo campo. */
const OUTROS_NOMES = {
  mensalidade: ['MRR Líquido', 'MRR'],
};
/** Nome comparável: sem acento, sem emoji e sem pontuação solta. */
const chaveNome = (v) => normNome(v).replace(/[^a-z0-9/ -]/g, '').replace(/\s+/g, ' ').trim();
/** Sem estes o painel não abre acompanhamento nem filtra por gerente. */
const OBRIGATORIOS = ['tipo', 'gerente', 'cnpj', 'painel'];

/** Etapas da versão enxuta, na ordem do quadro (as que existirem na lista). */
export const ETAPAS_PADRAO = [
  'nova solicitação', 'diagnóstico', 'em andamento', 'aguardando cliente', 'aguardando prod/dev', 'monitoramento', 'finalizado',
];
export const STATUS_FINAL = 'finalizado';

/** Dias parado na etapa até o alerta "sem movimento". */
export const LIMITE_SEM_MOVIMENTO = {
  'nova solicitação': 2,
  'diagnóstico': 7,
  'em andamento': 7,
  'aguardando cliente': 10,
  'aguardando prod/dev': 15,
  'monitoramento': 30,
};

export const RESULTADOS = [
  'Objetivo atingido',
  'Atingido em parte',
  'Não atingido',
  'Cliente não respondeu',
  'Virou outra demanda',
];
export const ORIGENS = ['Gerente de contas', 'Atendimento', 'Comercial', 'Implantação', 'Marketing', 'Cliente pediu', 'Interno'];
const CANAIS_CONTATO = ['Ligação', 'WhatsApp', 'E-mail', 'Reunião', 'Tentativa sem resposta'];

const DIA_MS = 86400000;
const normNome = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const msOuNull = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const textoOuVazio = (v, max) => texto(typeof v === 'string' ? v : '', max);

/** Dados do painel vindos do navegador, validados. `undefined` = inválido. */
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
    })).filter((c) => c.nome || c.whats || c.email);
  }
  if (v.objetivo !== undefined) out.objetivo = textoOuVazio(v.objetivo, 3000);
  if (v.proximoRetorno !== undefined) out.proximoRetorno = msOuNull(v.proximoRetorno);
  if (v.resultado !== undefined) {
    const r = textoOuVazio(v.resultado, 60);
    if (r && !RESULTADOS.includes(r)) return undefined;
    out.resultado = r;
  }
  if (v.resumoFinal !== undefined) out.resumoFinal = textoOuVazio(v.resumoFinal, 3000);
  if (v.oportunidade !== undefined) out.oportunidade = textoOuVazio(v.oportunidade, 1000);
  if (v.canalSlack !== undefined) {
    if (v.canalSlack === null || v.canalSlack === '') out.canalSlack = null;
    else {
      const c = canalSlackDe(v.canalSlack);
      if (!c) return undefined;
      out.canalSlack = c;
    }
  }
  return out;
}

/**
 * Canal do Slack a partir do que o gerente colou: link do canal, id (C…/G…)
 * ou nome (#projeto-x). Devolve { id } ou { nome }, ou null se não der.
 */
export function canalSlackDe(v) {
  const bruto = typeof v === 'object' && v ? v.id || v.nome || '' : String(v || '');
  const s = String(bruto).trim();
  const link = s.match(/\/archives\/([CG][A-Z0-9]{6,})/);
  if (link) return { id: link[1] };
  if (/^[CG][A-Z0-9]{6,}$/.test(s)) return { id: s, ...(typeof v === 'object' && v?.nome ? { nome: textoOuVazio(v.nome, 80).replace(/^#/, '') } : {}) };
  const nome = s.replace(/^#/, '').toLowerCase();
  if (/^[a-z0-9][a-z0-9._-]{0,79}$/.test(nome)) return { nome };
  return null;
}

function lerPainel(t, idCampo) {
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

// ── Metadados, em cache curto ────────────────────────────────────────────

let metaCache = null;
const META_TTL_MS = 10 * 60 * 1000;

async function meta() {
  if (metaCache && Date.now() - metaCache.em < META_TTL_MS) return metaCache.valor;
  const { statuses, campos } = await metaDaLista(LISTA_ACOMPANHAMENTOS);
  const ids = {};
  const opcoes = {};
  const tipos = {};
  for (const [chave, nome] of Object.entries(NOMES_CAMPOS)) {
    const aceitos = [nome, ...(OUTROS_NOMES[chave] || [])].map(chaveNome);
    const f = campos.find((c) => aceitos.includes(chaveNome(c.name)));
    ids[chave] = f?.id || null;
    tipos[chave] = f?.type || null;
    if (f && (f.type === 'drop_down' || f.type === 'labels')) {
      opcoes[chave] = (f.type_config?.options || []).map((o) => ({ id: o.id, nome: o.name || o.label, cor: o.color || null }));
    }
  }
  const ordem = (s) => {
    const i = ETAPAS_PADRAO.indexOf(String(s.status).toLowerCase());
    return i < 0 ? 100 + (s.orderindex ?? 0) : i;
  };
  const etapas = statuses.slice().sort((a, b) => ordem(a) - ordem(b))
    .map((s) => ({ nome: String(s.status).toLowerCase(), cor: s.color, tipo: s.type }));
  const valor = {
    ids,
    opcoes,
    etapas,
    faltando: OBRIGATORIOS.filter((k) => !ids[k]).map((k) => NOMES_CAMPOS[k]),
    faltandoEtapas: ETAPAS_PADRAO.filter((e) => !etapas.some((x) => x.nome === e)),
    campoPainelLimite: tipos.painel === 'short_text' ? 2048 : 30000,
    resultados: RESULTADOS,
    origens: ORIGENS,
    canaisContato: CANAIS_CONTATO,
    limites: LIMITE_SEM_MOVIMENTO,
  };
  metaCache = { em: Date.now(), valor };
  return valor;
}

// ── Leitura de um card ───────────────────────────────────────────────────

function razaoDoNome(nome) {
  return String(nome || '').split(' — ')[0].trim();
}

function mapCaso(t, m) {
  const v = (chave) => (m.ids[chave] ? cfVal(t, m.ids[chave]) : null);
  const status = String(t.status?.status || '').toLowerCase();
  return {
    id: t.id,
    url: t.url || `https://app.clickup.com/t/${t.id}`,
    nome: t.name,
    razao: razaoDoNome(t.name),
    status,
    encerrado: status === STATUS_FINAL || t.status?.type === 'closed' || t.status?.type === 'done',
    criadoEm: num(t.date_created),
    atualizadoEm: num(t.date_updated),
    fechadoEm: num(t.date_closed) || num(t.date_done),
    tipo: v('tipo'),
    tipoId: m.ids.tipo ? cfOpcaoId(t, m.ids.tipo) : null,
    gerente: v('gerente'),
    gerenteId: m.ids.gerente ? cfOpcaoId(t, m.ids.gerente) : null,
    cnpj: String(v('cnpj') || '').replace(/\D/g, ''),
    idNucleo: num(v('idNucleo')),
    mensalidade: num(v('mensalidade')),
    etapaDesde: num(v('etapaDesde')),
    osSincronizadoAte: num(v('osSincronizadoAte')),
    osUltimaInteracaoTime: num(v('osUltimaInteracaoTime')),
    osUltimoContatoCliente: num(v('osUltimoContatoCliente')),
    painel: lerPainel(t, m.ids.painel),
  };
}

/** Última vez que o caso andou: etapa, registro de contato ou criação. */
function ultimoMovimento(c) {
  return Math.max(c.etapaDesde || 0, c.painel?.ultimoRegistro || 0, c.criadoEm || 0);
}

/**
 * { alerta: {codigo, nivel, texto, dias?} | null }
 * "retorno_vencido" (alto): passou a data do próximo retorno combinado.
 * "sem_movimento" (medio): parado na etapa há mais dias que o limite dela.
 */
export function avaliarAcompanhamento(c, agora = Date.now()) {
  if (c.encerrado) return { alerta: null };
  const ret = c.painel?.proximoRetorno;
  if (ret) {
    const hoje = partesBrasilia(agora).iso;
    const dia = partesBrasilia(ret).iso;
    if (dia < hoje) {
      const dias = Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${dia}T12:00:00Z`)) / DIA_MS);
      return { alerta: { codigo: 'retorno_vencido', nivel: 'alto', dias, texto: `O retorno combinado era para ${dia.split('-').reverse().join('/')} (${dias} ${dias === 1 ? 'dia' : 'dias'} atrás).` } };
    }
    return { alerta: null };
  }
  const limite = LIMITE_SEM_MOVIMENTO[c.status];
  const ref = ultimoMovimento(c);
  if (limite && ref) {
    const dias = Math.floor((agora - ref) / DIA_MS);
    if (dias > limite) {
      return { alerta: { codigo: 'sem_movimento', nivel: 'medio', dias, texto: `Sem registro de contato nem mudança de etapa há ${dias} dias.` } };
    }
  }
  return { alerta: null };
}

const comAlerta = (c, agora = Date.now()) => ({ ...c, acompanhamento: avaliarAcompanhamento(c, agora) });

function podeVerGerente(sessao, gerente) {
  if (sessao.nivel === 'gestao') return true;
  if (sessao.nivel === 'csm') return !!gerente && pertenceAoCsm(gerente, sessao.csm);
  return false;
}

async function carregarComPermissao(res, sessao, id) {
  if (!taskIdValido(id)) {
    erro(res, 400, 'id_invalido', 'Card inválido.');
    return null;
  }
  const [task, m] = await Promise.all([obterTaskComMarkdown(id), meta()]);
  if (!task || String(task.list?.id) !== LISTA_ACOMPANHAMENTOS) {
    erro(res, 404, 'nao_encontrado', 'Card não encontrado.');
    return null;
  }
  const caso = mapCaso(task, m);
  if (!podeVerGerente(sessao, caso.gerente)) {
    erro(res, 403, 'sem_permissao', 'Este acompanhamento não é da sua carteira.');
    return null;
  }
  return { task, caso, m };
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

function assinatura(sessao) {
  return texto(sessao.nome, 60) || (sessao.nivel === 'gestao' ? 'Gestão' : 'Painel');
}

const opcaoPorNome = (ops, nome) => (ops || []).find((o) => normNome(o.nome) === normNome(nome)) || null;

// ── Ações ────────────────────────────────────────────────────────────────

/** Acompanhamentos abertos que a pessoa pode ver, para o "Planejar meu dia". */
export async function casosAbertosAcompanhamento(sessao, agora = Date.now()) {
  const [tasks, m] = await Promise.all([listarTasksDaLista(LISTA_ACOMPANHAMENTOS), meta()]);
  return tasks.map((t) => mapCaso(t, m)).filter((c) => !c.encerrado && podeVerGerente(sessao, c.gerente)).map((c) => comAlerta(c, agora));
}

async function listar(res, sessao) {
  const [tasks, m] = await Promise.all([listarTasksDaLista(LISTA_ACOMPANHAMENTOS), meta()]);
  const agora = Date.now();
  const casos = tasks.map((t) => mapCaso(t, m)).filter((c) => podeVerGerente(sessao, c.gerente)).map((c) => comAlerta(c, agora));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ casos, meta: m, sessao: { nivel: sessao.nivel, csm: sessao.csm, nome: sessao.nome } });
}

async function obter(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  const comentarios = (await listarComentarios(r.task.id).catch(() => []))
    .map((c) => ({ id: c.id, texto: String(c.comment_text || ''), autor: c.user?.username || '', data: num(c.date) }))
    .sort((a, b) => (b.data || 0) - (a.data || 0));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    caso: comAlerta(r.caso),
    descricao: String(r.task.markdown_description || r.task.description || ''),
    comentarios,
  });
}

/** Cliente da carteira para abrir um acompanhamento (com os que já estão abertos). */
async function acharCliente(sessao, { carteiraId, idNucleo, documento }) {
  let cli = null;
  if (carteiraId) {
    if (!taskIdValido(carteiraId)) return { erro: [400, 'id_invalido', 'Cliente inválido.'] };
    cli = resumoCarteira(await obterTaskComMarkdown(carteiraId));
  } else {
    cli = await carteiraPorIdOuDocumento({ idNucleo, documento });
  }
  if (!cli) return { erro: [404, 'cliente_nao_encontrado', 'Cliente não encontrado na Carteira CSM (confira o ID Núcleo ou o CNPJ).'] };
  if (!podeVerGerente(sessao, cli.gerente)) return { erro: [403, 'sem_permissao', 'Este cliente não é da sua carteira.'] };
  return { cli };
}

async function abertosDoCliente(m, cli) {
  if (!m.ids.cnpj || !cli.cnpj) return [];
  const tasks = await tasksPorCampo(LISTA_ACOMPANHAMENTOS, m.ids.cnpj, cli.cnpj).catch(() => []);
  return tasks.map((t) => mapCaso(t, m)).filter((c) => !c.encerrado);
}

async function clienteParaAbrir(req, res, sessao) {
  const q = req.query || {};
  const r = await acharCliente(sessao, { carteiraId: q.carteiraId, idNucleo: q.idNucleo, documento: q.documento });
  if (r.erro) return erro(res, ...r.erro);
  const m = await meta();
  const abertos = await abertosDoCliente(m, r.cli);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    cliente: { carteiraId: r.cli.id, nome: r.cli.nome, cnpj: r.cli.cnpj, idNucleo: r.cli.idNucleo, gerente: r.cli.gerente, mensalidade: r.cli.mrr },
    abertos: abertos.map((c) => ({ id: c.id, tipo: c.tipo, status: c.status })),
    tipos: m.opcoes.tipo || [],
    origens: ORIGENS,
  });
}

async function criar(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const m = await meta();
  if (m.faltando.length) {
    return erro(res, 409, 'lista_incompleta', `Falta criar na lista Acompanhamentos do ClickUp: ${m.faltando.join(', ')}.`);
  }
  const r = await acharCliente(sessao, { carteiraId: corpo.carteiraId, idNucleo: corpo.idNucleo, documento: corpo.documento });
  if (r.erro) return erro(res, ...r.erro);
  const { cli } = r;
  const tipo = (m.opcoes.tipo || []).find((o) => o.id === corpo.tipo) || opcaoPorNome(m.opcoes.tipo, corpo.tipo);
  if (!tipo) return erro(res, 400, 'tipo', 'Escolha o tipo de acompanhamento.');
  const objetivo = texto(corpo.objetivo, 3000);
  if (!objetivo) return erro(res, 400, 'objetivo', 'Descreva o objetivo do acompanhamento.');
  const origem = ORIGENS.includes(corpo.origem) ? corpo.origem : null;
  const abertos = await abertosDoCliente(m, cli);
  const repetido = abertos.find((c) => c.tipoId === tipo.id);
  if (repetido && corpo.repetir !== true) {
    return erro(res, 409, 'ja_aberto', `Já existe um acompanhamento de "${tipo.nome}" aberto para este cliente (etapa "${repetido.status}").`);
  }

  const criada = await abrirCardAcompanhamento({ m, cli, tipo, objetivo, origem, sessao });
  return res.status(200).json({ ok: true, id: criada.id, url: criada.url || `https://app.clickup.com/t/${criada.id}` });
}

/**
 * Cria o card na lista Acompanhamentos: campos, descrição, gerente responsável e marca na
 * Carteira. Usada pelo painel de acompanhamentos e pelo pedido feito dentro do projeto de
 * implantação. `linhasExtra` entra na descrição (ex.: link do projeto).
 */
async function abrirCardAcompanhamento({ m, cli, tipo, objetivo, origem, sessao, linhasExtra = [] }) {
  const gerenteOp = opcaoPorNome(m.opcoes.gerente, cli.gerente);
  const agora = Date.now();
  const painel = { objetivo, origem, carteira: { id: cli.id, url: cli.url } };
  const campos = [
    { id: m.ids.tipo, value: tipo.id },
    { id: m.ids.cnpj, value: cli.cnpj },
    { id: m.ids.painel, value: JSON.stringify(painel) },
  ];
  if (gerenteOp) campos.push({ id: m.ids.gerente, value: gerenteOp.id });
  if (m.ids.idNucleo && cli.idNucleo) campos.push({ id: m.ids.idNucleo, value: cli.idNucleo });
  if (m.ids.mensalidade && cli.mrr) campos.push({ id: m.ids.mensalidade, value: cli.mrr });
  if (m.ids.etapaDesde) campos.push({ id: m.ids.etapaDesde, value: agora, value_options: { time: true } });

  const status = m.etapas.some((e) => e.nome === ETAPAS_PADRAO[0]) ? ETAPAS_PADRAO[0] : undefined;
  const descricao = [
    `**Objetivo:** ${objetivo}`,
    origem ? `**Origem:** ${origem}` : '',
    `**Aberto por:** ${assinatura(sessao)}, pelo CS Hub`,
    ...linhasExtra,
    `**Carteira CSM:** ${cli.url}`,
  ].filter(Boolean).join('\n');
  const criada = await criarTaskNaLista(LISTA_ACOMPANHAMENTOS, {
    name: `${cli.nome} — ${tipo.nome}`,
    markdown_description: descricao,
    ...(status ? { status } : {}),
    custom_fields: campos,
  });
  const user = usuarioGerente(cli.gerente);
  if (user) await atribuirSePossivel(criada.id, [user]).catch(() => false);
  // Card da carteira fica marcado enquanto houver acompanhamento aberto.
  await gravarCampo(cli.id, CF_CARTEIRA_EM_ACOMPANHAMENTO, true).catch((e) => {
    console.error(`[painel-acompanhamento] marcar carteira ${cli.id}: ${e?.name} ${e?.message}`);
  });
  if (!gerenteOp && cli.gerente) {
    await criarComentario(criada.id, `Gerente "${cli.gerente}" da carteira não existe nas opções do campo "${NOMES_CAMPOS.gerente}". Ajuste no painel.`).catch(() => {});
  }
  return criada;
}

/**
 * POST ?action=solicitar-acompanhamento-gerente { id, objetivo, tipo? } — o ISM (ou a Gestão/CSM) pede, de
 * dentro do projeto de implantação, o acompanhamento do gerente de contas do cliente. Cria o card na lista
 * Acompanhamentos (origem "Implantação"), atribuído ao gerente da Carteira, com o link do projeto, e deixa um
 * comentário no projeto. Vale para qualquer perfil que edita implantação: o ISM não vê a carteira dos outros,
 * mas pode pedir o acompanhamento do cliente do próprio projeto. O cliente precisa estar na Carteira CSM (se não
 * estiver, o ISM define antes o gerente de contas, o que cadastra o cliente lá).
 */
export async function solicitarAcompanhamentoDaImplantacao(req, res, sessao) {
  res.setHeader('Cache-Control', 'no-store');
  if (!podeEscrever(sessao)) return erro(res, 403, 'somente_leitura', 'Seu perfil tem acesso somente de leitura.');
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');

  const objetivo = texto(corpo.objetivo, 3000);
  if (!objetivo) return erro(res, 400, 'objetivo', 'Descreva o que o gerente de contas precisa acompanhar.');

  const projeto = await obterTaskComMarkdown(corpo.id);
  if (!projeto || String(projeto.list?.id) !== LISTA_IMPLANTACOES_WAIPE || projeto.parent) {
    return erro(res, 404, 'nao_encontrado', 'Projeto de implantação não encontrado.');
  }
  // Estado do projeto: lido da descrição em texto simples, que o ClickUp devolve estável. O markdown escapa
  // colchetes e outros caracteres e quebra o JSON — ler dele primeiro fazia o projeto parecer sem ID Núcleo nem CNPJ
  // e o cliente "fora da Carteira" mesmo estando lá. O markdown fica só de reserva (mesma regra de cancelamento.js).
  let estado = parseWaipeState(projeto.description || '');
  if (!estado.cnpj && !estado.idNucleo) estado = parseWaipeState(projeto.markdown_description || '');
  const idNucleo = texto(estado.idNucleo, 60);
  const cnpj = texto(estado.cnpj, 20);
  const cli = await carteiraPorIdOuDocumento({ idNucleo: idNucleo && idNucleo !== '0' ? idNucleo : null, documento: cnpj });
  if (!cli) {
    return erro(res, 404, 'cliente_fora_da_carteira', 'Este cliente ainda não está na Carteira CSM. Defina o gerente de contas no projeto e peça de novo.');
  }
  if (!cli.gerente) {
    return erro(res, 409, 'sem_gerente', 'O cliente está na Carteira, mas sem gerente de contas. Defina o gerente de contas e peça de novo.');
  }

  const m = await meta();
  if (m.faltando.length) {
    return erro(res, 409, 'lista_incompleta', `Falta criar na lista Acompanhamentos do ClickUp: ${m.faltando.join(', ')}.`);
  }
  const tipo = (corpo.tipo && ((m.opcoes.tipo || []).find((o) => o.id === corpo.tipo) || opcaoPorNome(m.opcoes.tipo, corpo.tipo)))
    || opcaoPorNome(m.opcoes.tipo, 'Acompanhamento') || (m.opcoes.tipo || [])[0];
  if (!tipo) return erro(res, 409, 'sem_tipo', 'A lista Acompanhamentos não tem nenhum tipo cadastrado.');

  const abertos = await abertosDoCliente(m, cli);
  const repetido = abertos.find((c) => c.tipoId === tipo.id);
  if (repetido && corpo.repetir !== true) {
    return res.status(409).json({
      error: `Já existe um acompanhamento de "${tipo.nome}" aberto para este cliente (etapa "${repetido.status}").`,
      code: 'ja_aberto',
      existente: { id: repetido.id, url: `https://diretoriocs.vercel.app/acompanhamentos.html?abrir=${repetido.id}` },
    });
  }

  const linkProjeto = `https://diretoriocs.vercel.app/implantacoes.html#projeto=${projeto.id}`;
  const criada = await abrirCardAcompanhamento({
    m, cli, tipo, objetivo, origem: 'Implantação', sessao,
    linhasExtra: [`**Projeto de implantação:** ${linkProjeto}`],
  });
  const link = `https://diretoriocs.vercel.app/acompanhamentos.html?abrir=${criada.id}`;
  await criarComentario(projeto.id, `**Acompanhamento do gerente de contas solicitado por ${assinatura(sessao)}** (${cli.gerente}).\n\n${objetivo}\n\nCard: ${link}`.slice(0, 2000)).catch((e) => {
    console.error(`[implantacao] comentário do acompanhamento ${projeto.id}: ${e?.name} ${e?.message}`);
  });
  return res.status(200).json({ ok: true, id: criada.id, url: link, gerente: cli.gerente });
}

const EDITAVEIS = {
  tipo: { chave: 'tipo', tipo: 'opcao' },
  gerente: { chave: 'gerente', tipo: 'opcao', soGestao: true },
  painel: { chave: 'painel', tipo: 'painel' },
};

/**
 * O que falta para finalizar o acompanhamento. A tela tem a mesma lista
 * (faltasDoCaso em acompanhamentos.html): mudou aqui, mude lá.
 */
export function faltaFinalizar(tipoId, p = {}) {
  return [
    ['Tipo de acompanhamento', tipoId],
    ['Objetivo', p.objetivo],
    ['Resultado', p.resultado],
    ['Oportunidade identificada', p.oportunidade],
    ['Resumo', p.resumoFinal],
  ].filter(([, v]) => !String(v ?? '').trim()).map(([rotulo]) => rotulo);
}

async function salvar(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  const { caso, m } = r;

  const mudancas = [];
  const pedidos = corpo.campos && typeof corpo.campos === 'object' ? corpo.campos : {};
  let painelFinal = { ...(caso.painel || {}) };
  for (const [chave, valor] of Object.entries(pedidos)) {
    const def = EDITAVEIS[chave];
    if (!def) return erro(res, 400, 'campo_invalido', 'Campo não editável pelo painel.');
    if (def.soGestao && sessao.nivel !== 'gestao') return erro(res, 403, 'sem_permissao', 'Só a gestão pode trocar o gerente de contas.');
    const idCampo = m.ids[def.chave];
    if (!idCampo) return erro(res, 409, 'campo_faltando', `Falta criar o campo "${NOMES_CAMPOS[def.chave]}" na lista Acompanhamentos do ClickUp.`);
    if (def.tipo === 'painel') {
      const limpo = limparPainel(valor);
      if (!limpo) return erro(res, 400, 'valor_invalido', 'Dados do painel inválidos.');
      painelFinal = { ...painelFinal, ...limpo };
      continue;
    }
    if (valor === null || valor === '') {
      mudancas.push({ chave, id: idCampo, valor: null });
      continue;
    }
    if (!(m.opcoes[def.chave] || []).some((o) => o.id === valor)) return erro(res, 400, 'valor_invalido', 'Opção inválida.');
    mudancas.push({ chave, id: idCampo, valor });
  }

  let status = null;
  if (corpo.status !== undefined && corpo.status !== null && corpo.status !== '') {
    status = String(corpo.status).toLowerCase();
    if (!m.etapas.some((e) => e.nome === status)) return erro(res, 400, 'etapa_invalida', 'Etapa inválida.');
    if (status === caso.status) status = null;
  }
  const finalizando = status === STATUS_FINAL;
  // Finalizar exige tudo. Em finalizado antigo e incompleto, só impede apagar o que já havia.
  if (finalizando || (caso.encerrado && !status)) {
    const mudouTipo = mudancas.find((x) => x.chave === 'tipo');
    const jaFaltava = finalizando ? [] : faltaFinalizar(caso.tipoId, caso.painel);
    const falta = faltaFinalizar(mudouTipo ? mudouTipo.valor : caso.tipoId, painelFinal).filter((r) => !jaFaltava.includes(r));
    if (falta.length) return erro(res, 400, 'desfecho_incompleto', `Para finalizar, preencha: ${falta.join(', ')}. Nada foi salvo.`);
  }

  const registro = texto(corpo.registro, 4000);
  const agora = Date.now();
  if (registro) painelFinal.ultimoRegistro = agora;
  const mudouPainel = JSON.stringify(painelFinal) !== JSON.stringify(caso.painel || {});
  if (mudouPainel) {
    const json = JSON.stringify(painelFinal);
    if (json.length > m.campoPainelLimite) {
      return erro(res, 400, 'painel_grande', m.campoPainelLimite < 30000
        ? `Os dados passaram do limite do campo "${NOMES_CAMPOS.painel}" (texto curto). Ele precisa ser do tipo Texto no ClickUp.`
        : 'Dados do painel grandes demais.');
    }
    mudancas.push({ chave: 'painel', id: m.ids.painel, valor: json });
  }

  for (const x of mudancas) {
    if (x.valor === null) await limparCampo(caso.id, x.id);
    else await gravarCampo(caso.id, x.id, x.valor);
  }
  if (status) {
    await atualizarTask(caso.id, { status });
    if (m.ids.etapaDesde) await gravarCampo(caso.id, m.ids.etapaDesde, agora, { value_options: { time: true } }).catch(() => {});
  }
  const troca = mudancas.find((x) => x.chave === 'gerente' && x.valor);
  if (troca) {
    const nome = (m.opcoes.gerente || []).find((o) => o.id === troca.valor)?.nome;
    const novoUser = usuarioGerente(nome);
    if (novoUser) {
      const antigos = (r.task.assignees || []).map((a) => a.id).filter((idU) => idU !== novoUser);
      await atribuirSePossivel(caso.id, [novoUser], antigos);
    }
  }

  if (registro) await criarComentario(caso.id, `${assinatura(sessao)} (painel): ${registro}`).catch(() => {});
  if (status) await criarComentario(caso.id, `${assinatura(sessao)} (painel) moveu o acompanhamento de "${caso.status}" para "${status}".`).catch(() => {});
  if (finalizando) await desmarcarCarteiraSeUltimo(caso, m).catch(() => {});

  const atualizado = await obterTaskComMarkdown(caso.id);
  return res.status(200).json({ ok: true, caso: comAlerta(mapCaso(atualizado, m)) });
}

/** Sem outro acompanhamento aberto do cliente, tira a marca "Em acompanhamento" da carteira. */
async function desmarcarCarteiraSeUltimo(caso, m) {
  const carteiraId = caso.painel?.carteira?.id;
  if (!carteiraId || !caso.cnpj) return;
  const outros = (await abertosDoCliente(m, { cnpj: caso.cnpj })).filter((c) => c.id !== caso.id);
  if (!outros.length) await gravarCampo(carteiraId, CF_CARTEIRA_EM_ACOMPANHAMENTO, false);
}

// ── WhatsApp pelo uTalk (só para os contatos do caso) ────────────────────

function contatosComTelefone(caso) {
  const lista = Array.isArray(caso.painel?.contatos) ? caso.painel.contatos : [];
  const vistos = new Set();
  const out = [];
  for (const c of lista) {
    const e164 = telefoneParaE164(c.whats);
    if (!e164 || vistos.has(e164)) continue;
    vistos.add(e164);
    out.push({ nome: String(c.nome || '').trim(), e164 });
  }
  return out;
}
function contatoDoCaso(caso, telefone) {
  const e164 = telefoneParaE164(telefone);
  return e164 ? contatosComTelefone(caso).find((c) => c.e164 === e164) || null : null;
}

async function conversa(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  res.setHeader('Cache-Control', 'no-store');
  const contatos = contatosComTelefone(r.caso);
  if (!contatos.length) return res.status(200).json({ ok: true, semTelefone: true, contatos: [] });
  const destino = req.query?.telefone ? contatoDoCaso(r.caso, req.query.telefone) : contatos[0];
  if (!destino) return erro(res, 400, 'telefone', 'Telefone não é de um contato deste acompanhamento.');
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
  if (!destino) return erro(res, 400, 'telefone', 'Escolha um contato do acompanhamento com WhatsApp válido.');
  const contactId = await garantirContato(destino.e164, destino.nome || r.caso.razao);
  if (!contactId) throw new Error('uTalk não devolveu o contato');
  const conv = await garantirConversa(contactId);
  if (!conv) throw new Error('uTalk não devolveu a conversa');
  await enviarMensagem(conv.id, mensagem);
  await criarComentario(r.caso.id, `${assinatura(sessao)} (painel) mandou WhatsApp (uTalk) para ${destino.nome || destino.e164}: ${mensagem.slice(0, 500)}`).catch(() => {});
  return res.status(200).json({ ok: true });
}

// ── Situação do cliente (LondriConnect, ao vivo, sem multa) ──────────────

async function situacao(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  const doc = String(r.caso.cnpj || '').replace(/\D/g, '');
  res.setHeader('Cache-Control', 'no-store');
  if (!doc) return res.status(200).json({ encontrado: false, motivo: 'Acompanhamento sem CNPJ/CPF.' });
  let info;
  try {
    info = await dadosClientePorDocumento(doc);
  } catch (e) {
    console.error(`[painel-acompanhamento] LondriConnect falhou em ${r.caso.id}: ${e?.name} ${e?.message}`);
    return erro(res, 502, 'londriconnect', 'Não foi possível consultar o LondriConnect agora. Tente de novo em instantes.');
  }
  if (!info) return res.status(200).json({ encontrado: false, motivo: 'Documento não encontrado no LondriConnect.' });
  const agora = Date.now();
  const hoje = partesBrasilia(agora).iso;
  const boletos = info.boletos.map((b) => {
    const s = b.cancelado ? 'Cancelado' : b.pago ? 'Pago' : b.vencimento < hoje ? 'Vencido' : 'A vencer';
    const diasAtraso = s === 'Vencido' ? Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${b.vencimento}T12:00:00Z`)) / DIA_MS) : 0;
    return { vencimento: b.vencimento, valor: b.valor, situacao: s, diasAtraso };
  });
  const atuais = interCancelamento.itensAtuais(info.boletos);
  return res.status(200).json({
    encontrado: true,
    atualizadoEm: agora,
    status: info.status,
    aplicativos: info.aplicativos,
    cidadeUf: info.cidadeUf,
    clienteDesde: info.clienteDesde,
    contrato: info.contrato,
    boletos,
    itens: atuais ? atuais.itens.map((i) => ({ nome: i.nome, valor: i.valor, familia: i.familia })) : [],
    itensDoBoleto: atuais?.vencimento || null,
  });
}

/** Ponto de entrada, chamado por api/clickup.js depois de exigirSessao. */
export async function tratarPainelAcompanhamento(req, res, sessao, acao) {
  if (!NIVEIS_PAINEL.has(sessao.nivel)) {
    return erro(res, 403, 'nivel_nao_permitido', 'O Acompanhamento de clientes é para os gerentes de contas e a gestão.');
  }
  if (sessao.nivel === 'csm' && !sessao.csm) return erro(res, 403, 'nivel_nao_permitido', 'Perfil sem carteira definida.');
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  if (get && acao === 'acompanhamentos') return listar(res, sessao);
  if (get && acao === 'obter-acompanhamento') return obter(req, res, sessao);
  if (get && acao === 'cliente-acompanhamento') return clienteParaAbrir(req, res, sessao);
  if (post && acao === 'criar-acompanhamento') return criar(req, res, sessao);
  if (post && acao === 'salvar-acompanhamento') return salvar(req, res, sessao);
  if (get && acao === 'situacao-acompanhamento') return situacao(req, res, sessao);
  if (get && acao === 'conversa-acompanhamento') return conversa(req, res, sessao);
  if (post && acao === 'whatsapp-acompanhamento') return whatsapp(req, res, sessao);
  if (get && acao === 'analises-acompanhamento') return analises(req, res, sessao);
  if (get && acao === 'notificacoes-acompanhamento') return notificacoes(res, sessao);
  if (post && acao === 'slack-acompanhamento') return enviarSlack(req, res, sessao);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
}

// Para os testes.
// ── Sino de notificações ─────────────────────────────────────────────────

async function notificacoes(res, sessao) {
  const [tasks, m] = await Promise.all([listarTasksDaLista(LISTA_ACOMPANHAMENTOS), meta()]);
  const agora = Date.now();
  const todos = tasks.map((t) => mapCaso(t, m));
  const visiveis = todos.filter((c) => podeVerGerente(sessao, c.gerente));
  const ids = new Set(visiveis.map((c) => c.id));
  const eventos = (await eventosDosCasos('acompanhamentos', todos, {
    agora,
    quemSou: sessao.nome,
    criacao: (c) => ({ tipo: 'novo', titulo: `Novo acompanhamento${c.tipo ? `: ${c.tipo}` : ''}`, texto: String(c.painel?.objetivo || '').split('\n')[0].slice(0, 160) }),
  })).filter((e) => ids.has(e.casoId));
  // Retornos combinados que vencem hoje ou já passaram (não vêm de comentário).
  const hoje = partesBrasilia(agora).iso;
  for (const c of visiveis) {
    const ret = c.painel?.proximoRetorno;
    if (c.encerrado || !ret) continue;
    const dia = partesBrasilia(ret).iso;
    if (dia > hoje) continue;
    eventos.push({
      id: `r${c.id}-${dia}`, casoId: c.id, razao: c.razao || c.nome, gerente: c.gerente || null,
      tipo: 'retorno', aba: 'acompanhamento',
      titulo: dia === hoje ? 'Retorno combinado para hoje' : 'Retorno combinado atrasado',
      texto: `Combinado para ${dia.split('-').reverse().join('/')}`,
      data: Date.parse(`${dia}T08:00:00-03:00`),
    });
  }
  eventos.sort((a, b) => b.data - a.data);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ eventos, janelaDias: JANELA_DIAS });
}

// ── Histórico de análises N2 ─────────────────────────────────────────────

async function analises(req, res, sessao) {
  const r = await carregarComPermissao(res, sessao, String(req.query?.id || ''));
  if (!r) return undefined;
  if (!r.caso.idNucleo && !r.caso.cnpj) return res.status(200).json({ analises: [], aviso: 'Card sem ID Núcleo e sem CNPJ.' });
  const lista = await analisesDoCliente({ idNucleo: r.caso.idNucleo, cnpj: r.caso.cnpj });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ analises: lista, porIdNucleo: !!r.caso.idNucleo });
}

// ── Atualização no canal do Slack do projeto ─────────────────────────────

const dataCurta = (ms) => (ms ? partesBrasilia(ms).iso.split('-').reverse().join('/') : null);

/** Último contato registrado: no painel ou, se mais recente, o que o Londrisoft OS viu do time. */
export function ultimoContatoDoCaso(c) {
  const ms = Math.max(c.painel?.ultimoRegistro || 0, c.osUltimaInteracaoTime || 0);
  return ms || null;
}

/** Texto da atualização (mrkdwn do Slack). */
export function textoAtualizacaoSlack(c, comentario, autor) {
  const linhas = [
    `*Atualização do acompanhamento: ${escaparSlack(c.razao || c.nome)}*`,
    `• *Tipo:* ${escaparSlack(c.tipo || '—')}`,
    `• *Status:* ${escaparSlack(c.status ? c.status.charAt(0).toUpperCase() + c.status.slice(1) : '—')}`,
    `• *Último contato:* ${dataCurta(ultimoContatoDoCaso(c)) || 'sem registro'}`,
    `• *Próximo retorno:* ${dataCurta(c.painel?.proximoRetorno) || 'não combinado'}`,
    `• *Gerente de contas:* ${escaparSlack(c.gerente || '—')}`,
  ];
  const com = String(comentario || '').trim();
  if (com) linhas.push('', escaparSlack(com));
  linhas.push('', `<${c.url}|Abrir o card no ClickUp>${autor ? ` · enviado por ${escaparSlack(autor)} pelo CS Hub` : ''}`);
  return linhas.join('\n');
}

async function enviarSlack(req, res, sessao) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarComPermissao(res, sessao, String(corpo.id || ''));
  if (!r) return undefined;
  const { caso, m } = r;
  const canal = canalSlackDe(corpo.canal || caso.painel?.canalSlack);
  if (!canal) return erro(res, 400, 'canal', 'Informe o canal do Slack do projeto (cole o link do canal ou o nome, como #projeto-cliente).');
  const comentario = texto(corpo.comentario, 3000);
  if (!comentario) return erro(res, 400, 'comentario', 'Escreva o comentário da atualização.');
  const autor = assinatura(sessao);
  let enviado;
  try {
    enviado = await postarSlackNoCanal({
      canal: canal.id || `#${canal.nome}`,
      texto: textoAtualizacaoSlack(caso, comentario, autor),
      nomeAutor: autor,
      origem: 'CS Hub',
    });
  } catch (e) {
    if (e instanceof ErroConfigSlack) return erro(res, 503, 'slack_config', 'O envio ao Slack não está configurado no servidor.');
    if (e instanceof ErroSlack) {
      const msg = {
        not_in_channel: 'O bot do CS Hub não está nesse canal. No Slack, digite no canal: /invite @solicitacoes-londrisoft e tente de novo.',
        channel_not_found: 'Canal não encontrado. Cole o link do canal (botão direito no canal > Copiar link) ou confira o nome. Em canal privado, convide antes o bot: /invite @solicitacoes-londrisoft.',
        is_archived: 'Esse canal está arquivado.',
      }[e.codigo] || `O Slack recusou o envio (${e.codigo}).`;
      return erro(res, 409, 'slack', msg);
    }
    throw e;
  }
  // Guarda o canal (já com o id) para o próximo envio sair direto.
  const novoCanal = { id: enviado.canal, ...(canal.nome ? { nome: canal.nome } : caso.painel?.canalSlack?.nome ? { nome: caso.painel.canalSlack.nome } : {}) };
  if (m.ids.painel && JSON.stringify(caso.painel?.canalSlack || null) !== JSON.stringify(novoCanal)) {
    await gravarCampo(caso.id, m.ids.painel, JSON.stringify({ ...(caso.painel || {}), canalSlack: novoCanal })).catch(() => {});
  }
  await criarComentario(caso.id, `${autor} (painel) enviou atualização no Slack${canal.nome ? ` (#${canal.nome})` : ''}: ${comentario}${enviado.link ? `\n${enviado.link}` : ''}`).catch(() => {});
  return res.status(200).json({ ok: true, link: enviado.link, canal: novoCanal });
}

export const _interno = { mapCaso, avaliarAcompanhamento, limparPainel, contatosComTelefone, contatoDoCaso, meta: () => meta(), ultimoMovimento };
