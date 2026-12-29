// Aba "Análises" do projeto aberto no CS Hub: análises que a implantação abriu para o time técnico
// (lista "🚨 Análises - ISSUE" do ClickUp, origem = Implantação) e o pedido de uma nova.
// Modelo: previa-backup-cancelamento / solicitar-backup-cancelamento em cancelamento-painel.js.
// Despachado por api/clickup.js (ACOES_IMPL_ANALISES). A página nada guarda: tudo vive no card do ClickUp.
//
//   GET  ?action=analises-implantacao&id=<projeto>          -> lista as análises do projeto (resumo + atalhos)
//   GET  ?action=previa-analise-implantacao&id=<projeto>    -> dados do cliente já preenchidos + opções do formulário
//   POST ?action=solicitar-analise-implantacao {id, assunto, titulo, descricao, produto, ambiente, tipoSolicitacao,
//                                               prioridade, razao, versao?, nrSerie?, emailLogin?, contatoNome,
//                                               contatoEmail, contatoWhats, repetir?}
//
// Ligação análise ↔ projeto (decisão):
//   1. O card nasce com ID Núcleo e CNPJ do projeto (campos da própria lista) e com a linha
//      "Projeto de implantação: <link do projeto no ClickUp>" na descrição.
//   2. A leitura busca pelos campos ID Núcleo / CNPJ do cliente (mesmo critério de analisesDoCliente),
//      mantém só origem = Implantação e descarta o card que aponta para OUTRO projeto do mesmo cliente.
//      Card sem a linha do projeto (aberto pelo formulário do ClickUp) aparece como "do cliente".
//
// Permissões (decididas aqui, não na tela): lê quem vê implantação (gestão, gerentes, ISM, auxiliar, consulta);
// pede análise gestão, ISM, auxiliar e o gerente DONO do projeto (mesma regra da página antiga).
//
// Gestão da análise dentro do projeto (o ISM faz o que o analista fazia no ClickUp; não há mais a figura do analista):
//   GET  ?action=analise-detalhe-implantacao&id=<projeto>&analiseId=<card>   -> status permitidos + comentários do card
//   POST ?action=analise-status-implantacao   {id, analiseId, status}        -> muda o status do card no ClickUp
//   POST ?action=analise-comentar-implantacao {id, analiseId, texto, jira?, arquivo?, arquivosDrive?}
//                                                                            -> comenta no card e, se pedido, no Jira
//   POST ?action=analise-drive-implantacao    {id, nome, mime, tamanho}      -> abre o envio de arquivo grande ao Drive
// Os comentários do Jira continuam chegando ao card pela integração (prefixo [Jira]). O envio para o Jira usa a API
// do Jira direto (variáveis JIRA_EMAIL, JIRA_API_TOKEN e, opcional, JIRA_BASE_URL; sem a base, usa o endereço da
// issue gravado no card). A integração antiga do Make não é mais usada.

import { erro, lerCorpo, texto, taskIdValido, ErroCorpo } from './http.js';
import { abrirEnvioDrive, arquivosDoFormulario, ErroConfigDrive } from './drive.js';
import { ErroGoogle } from './google.js';
import { pertenceAoCsm } from './auth.js';
import {
  LISTA_IMPLANTACOES_WAIPE,
  LISTA_ANALISES_ISSUE,
  obterTask,
  parseWaipeState,
  csmDaDescricaoImplantacao,
  tasksPorCampo,
  cfVal,
  cfOpcaoId,
  criarTaskAnaliseIssue,
  atualizarTask,
  gravarCampo,
  atribuirSePossivel,
  criarComentario,
  listarComentarios,
  anexarArquivoTask,
  metaDaLista,
  membroPorEmail,
} from './clickup.js';
import { OPCOES_ANALISE } from './solicitacoes.js';
import { dadosClientePorDocumento, documentoValido } from './londriconnect.js';
import { servicosDoCliente, planoGestorRotulo, categoriaServico, formatarDoc } from './cancelamento.js';

export const ACOES_IMPL_ANALISES = new Set([
  'analises-implantacao', 'previa-analise-implantacao', 'solicitar-analise-implantacao',
  'analise-detalhe-implantacao', 'analise-status-implantacao', 'analise-comentar-implantacao', 'analise-drive-implantacao',
]);

// ── Constantes ──────────────────────────────────────────────────────────────

/** Campos da lista Análises - ISSUE (os mesmos de solicitacoes.js e clickup.js: CF_ANALISE). */
const CAMPO = {
  CLIENTE: 'ba361d20-8b15-41fa-9b13-228a3a9c2be0',
  CNPJ: '1e819aec-0121-44c2-8a92-302c2f0e4450',
  ID_NUCLEO: '6126a50b-7afb-40fd-8654-26a687f34258',
  PRODUTO: 'eeb99eea-c75e-49f3-b735-1877b6b2c79f',
  AMBIENTE: '9c32558a-a7c2-4792-8969-80a151c837a0',
  TIPO: '033ba41b-87d4-4a72-b315-8e3c07be9d3e',
  ORIGEM: '3b57994d-bc18-477c-96d6-60c610c10ba8',
  EMAIL: 'fff670ed-0523-4b57-aaf6-0158996093ca',
  VERSAO: '1361f92c-6766-4287-840c-8fb06e0c5d3b',
  NR_SERIE: '8a4270c4-4cae-4407-ba17-6ee8b71bc87f',
  SOLICITANTE: '329ce990-7626-4ca2-946e-9966ae696784',
  JIRA_KEY: 'a6bb8abe-f823-4233-94d4-bfa8419f32cd',
  JIRA_URL: 'ab6f4475-b006-487b-be16-c910115b997a',
  JIRA_STATUS: '382f2d5a-7148-4760-8944-56f65d8676e7',
};
const ORIGEM_IMPLANTACAO = OPCOES_ANALISE.origens['Implantação'];
// Só neste status a automação da lista cria a issue no Jira (a mudança é que dispara; ver solicitarBackup).
const STATUS_AGUARDANDO_JIRA = 'aguardando jira';
/** Atalho do "monitoramento de análises" (a lista inteira no ClickUp). Cada linha também leva ao próprio card. */
export const URL_MONITORAMENTO = 'https://app.clickup.com/30982952/v/li/901326473282';
/** O pedido vira responsável do card (como o backup faz com o gerente); o ClickUp ignora quem não tem acesso à lista. */
const ATRIBUIR_AO_SOLICITANTE = true;

/**
 * Situação resumida mostrada no painel, a partir do status do ClickUp.
 * PROPOSTA — confirmar com a usuária (principalmente o que conta como "aprovada"). Basta editar esta tabela.
 */
export const SITUACOES = {
  enviada: { rotulo: 'Enviada', cor: 'azul', status: ['novo pedido', 'aguardando jira'] },
  analise: { rotulo: 'Em análise', cor: 'azul', status: ['analise tribe tech', 'sprint backlog', 'analisando n2', 'block'] },
  retorno: { rotulo: 'Aguardando retorno', cor: 'amarelo', status: ['interacao pendente', 'aguardando cliente', 'falta de dados'] },
  aprovada: { rotulo: 'Aprovada', cor: 'verde', status: ['publicado', 'entregar', 'finalizado'] },
  cancelada: { rotulo: 'Cancelada', cor: 'vermelho', status: ['cancelado'] },
};
/** Situações que ainda pedem atenção (contam no selo da aba). */
const ABERTAS = new Set(['enviada', 'analise', 'retorno']);

const norm = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** Situação resumida. Status desconhecido: aberto = em análise; fechado no ClickUp = aprovada. */
export function situacaoDaAnalise(status, tipoStatus = '') {
  const n = norm(status);
  for (const [chave, def] of Object.entries(SITUACOES)) if (def.status.includes(n)) return chave;
  return tipoStatus === 'closed' || tipoStatus === 'done' ? 'aprovada' : 'analise';
}

/**
 * Assuntos sugeridos: só preenchem tipo/ambiente e a dica do que informar. MODELOS PROVISÓRIOS — a lista real de
 * assuntos que a implantação usa precisa ser conferida pela usuária (não consegui ler os cards: cota do ClickUp).
 */
export const ASSUNTOS = {
  migracao_nuvem: { rotulo: 'Migração para nuvem', tipo: 'Tarefa', ambiente: 'Nuvem', dica: 'Servidor atual, tamanho aproximado do banco, janela desejada e quem acompanha pelo cliente.' },
  homologacao_boleto: { rotulo: 'Homologação de boleto', tipo: 'Tarefa', ambiente: '', dica: 'Banco, convênio/carteira, conta e contato no banco.' },
  integracao: { rotulo: 'Integração ou configuração técnica', tipo: 'Análise', ambiente: '', dica: 'Qual sistema ou equipamento, o que deve acontecer e o que acontece hoje.' },
  dados: { rotulo: 'Importação ou ajuste de dados', tipo: 'Tarefa', ambiente: '', dica: 'Qual base ou arquivo, o que importar ou ajustar e o prazo combinado com o cliente.' },
  problema: { rotulo: 'Problema encontrado na implantação', tipo: 'Bug', ambiente: '', dica: 'Passo a passo, o que era esperado, o que aconteceu e mensagem de erro ou tela.' },
  duvida: { rotulo: 'Análise ou dúvida técnica', tipo: 'Análise', ambiente: '', dica: 'Descreva a dúvida e o que já foi tentado.' },
  outro: { rotulo: 'Outro assunto', tipo: 'Análise', ambiente: '', dica: '' },
};

// ── Leitura das análises ────────────────────────────────────────────────────

const DIA = 86400000;
const CACHE_TTL_MS = 40 * 1000;
const cache = new Map(); // projetoId -> { em, itens } (poupa a cota do ClickUp ao alternar abas)

const RE_PROJETO = /implanta\S*:\**\s*https?:\/\/app\.clickup\.com\/t\/([\w-]+)/i;
const RE_ASSUNTO = /assunto:\**\s*([^\n]+)/i;

function descricaoDe(t) {
  return String(t.markdown_description || t.description || t.text_content || '');
}

function ehOrigemImplantacao(t) {
  return cfOpcaoId(t, CAMPO.ORIGEM) === ORIGEM_IMPLANTACAO || norm(cfVal(t, CAMPO.ORIGEM)) === 'implantacao';
}

function nomesPessoas(v) {
  return Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? x.username || x.email || '' : x)).filter(Boolean).join(', ') || null : null;
}

function resumir(t, projetoId, agora) {
  const tipoStatus = t.status?.type || '';
  const status = norm(t.status?.status);
  const situacao = situacaoDaAnalise(t.status?.status, tipoStatus);
  const encerrada = !ABERTAS.has(situacao);
  const criada = Number(t.date_created) || null;
  const fechada = encerrada ? Number(t.date_closed) || Number(t.date_done) || Number(t.date_updated) || null : null;
  const d = descricaoDe(t);
  const apontaPara = (RE_PROJETO.exec(d) || [])[1] || null;
  const jira = cfVal(t, CAMPO.JIRA_KEY) || null;
  return {
    id: t.id,
    url: t.url || `https://app.clickup.com/t/${t.id}`,
    nome: t.name,
    assunto: (RE_ASSUNTO.exec(d) || [])[1]?.trim() || null,
    tipo: cfVal(t, CAMPO.TIPO) || null,
    produto: cfVal(t, CAMPO.PRODUTO) || null,
    prioridade: t.priority?.priority || null,
    status,
    statusRotulo: t.status?.status || '',
    // Cor do status na lista do ClickUp (a tela espelha nome e cor, porque a automação do Jira mexe nesses status).
    statusCor: /^#[0-9a-f]{6}$/i.test(String(t.status?.color || '')) ? String(t.status.color).toLowerCase() : null,
    situacao,
    situacaoRotulo: SITUACOES[situacao].rotulo,
    situacaoCor: SITUACOES[situacao].cor,
    aberta: !encerrada,
    jira,
    jiraUrl: cfVal(t, CAMPO.JIRA_URL) || null,
    jiraStatus: cfVal(t, CAMPO.JIRA_STATUS) || null,
    criadaEm: criada,
    atualizadaEm: Number(t.date_updated) || null,
    fechadaEm: fechada,
    dias: criada ? Math.max(0, Math.floor(((fechada || agora) - criada) / DIA)) : null,
    solicitante: nomesPessoas(cfVal(t, CAMPO.SOLICITANTE)),
    // 'projeto' = o card aponta para este projeto; 'cliente' = sem marca de projeto (aberto fora do painel).
    vinculo: apontaPara === projetoId ? 'projeto' : 'cliente',
    _apontaPara: apontaPara,
  };
}

/** Cards de origem Implantação do cliente (por ID Núcleo e/ou CNPJ), sem repetição. */
async function buscarDoCliente({ idNucleo, cnpj }) {
  const buscas = [];
  if (idNucleo) buscas.push(tasksPorCampo(LISTA_ANALISES_ISSUE, CAMPO.ID_NUCLEO, idNucleo));
  if (cnpj) {
    // O CNPJ da lista às vezes tem pontuação: busca as duas formas (como analisesDoCliente).
    buscas.push(tasksPorCampo(LISTA_ANALISES_ISSUE, CAMPO.CNPJ, cnpj));
    if (formatarDoc(cnpj) !== cnpj) buscas.push(tasksPorCampo(LISTA_ANALISES_ISSUE, CAMPO.CNPJ, formatarDoc(cnpj)));
  }
  const unicas = new Map();
  for (const t of (await Promise.all(buscas)).flat()) if (ehOrigemImplantacao(t)) unicas.set(t.id, t);
  return [...unicas.values()];
}

async function analisesDoProjeto(proj, { agora = Date.now(), forcar = false } = {}) {
  const c = cache.get(proj.pai.id);
  if (!forcar && c && agora - c.em < CACHE_TTL_MS) return c.itens;
  const itens = (await buscarDoCliente(proj))
    .map((t) => resumir(t, proj.pai.id, agora))
    .filter((a) => !a._apontaPara || a._apontaPara === proj.pai.id)
    .map(({ _apontaPara, ...resto }) => resto)
    .sort((a, b) => (a.aberta === b.aberta ? (b.criadaEm || 0) - (a.criadaEm || 0) : a.aberta ? -1 : 1));
  cache.set(proj.pai.id, { em: agora, itens });
  return itens;
}

/**
 * Para o sino do painel de Implantações (ainda NÃO ligado em implantacoes-hub.js): análises aprovadas de origem
 * Implantação, agrupadas por projeto, com 1 chamada ao ClickUp.
 *   projetos: [{ id, idNucleo, cnpj }]   desde: ms (só as aprovadas/atualizadas depois disso)
 *   -> Map<projetoId, [{ id, url, nome, jira, aprovadaEm }]>
 * Liga pelo link do projeto na descrição; sem ele, pelo ID Núcleo/CNPJ (só se for de um único projeto).
 * Lê só a 1ª página (100 cards de origem Implantação): suficiente hoje (~16); se passar disso, paginar.
 */
export async function analisesAprovadasPorProjeto(projetos, { desde = 0, agora = Date.now() } = {}) {
  const tarefas = (await tasksPorCampo(LISTA_ANALISES_ISSUE, CAMPO.ORIGEM, ORIGEM_IMPLANTACAO)).filter(ehOrigemImplantacao);
  const ids = new Set(projetos.map((p) => p.id));
  const porNucleo = new Map();
  const porDoc = new Map();
  for (const p of projetos) {
    if (p.idNucleo) porNucleo.set(String(p.idNucleo), [...(porNucleo.get(String(p.idNucleo)) || []), p.id]);
    const doc = String(p.cnpj || '').replace(/\D/g, '');
    if (doc) porDoc.set(doc, [...(porDoc.get(doc) || []), p.id]);
  }
  const out = new Map();
  for (const t of tarefas) {
    const a = resumir(t, '', agora);
    if (a.situacao !== 'aprovada') continue;
    const quando = a.fechadaEm || a.atualizadaEm || 0;
    if (quando < desde) continue;
    let alvo = a._apontaPara && ids.has(a._apontaPara) ? [a._apontaPara] : null;
    if (!alvo && !a._apontaPara) {
      const n = String(cfVal(t, CAMPO.ID_NUCLEO) || '');
      const doc = String(cfVal(t, CAMPO.CNPJ) || '').replace(/\D/g, '');
      const cand = (n && porNucleo.get(n)) || (doc && porDoc.get(doc)) || [];
      if (cand.length === 1) alvo = cand;
    }
    for (const id of alvo || []) out.set(id, [...(out.get(id) || []), { id: a.id, url: a.url, nome: a.nome, jira: a.jira, aprovadaEm: quando }]);
  }
  return out;
}

/**
 * Status que viram aviso no sino e/ou atividade do planejador. Pendências (o ISM precisa agir) valem enquanto o card
 * estiver no status; os encerramentos só por 7 dias.
 */
export const STATUS_PENDENTES_ISM = new Set(['entregar', 'interacao pendente', 'falta de dados']);
const STATUS_ENCERRAMENTO = new Set(['publicado', 'finalizado', 'cancelado']);
const JANELA_AVISO_MS = 7 * DIA;
const cacheSino = { em: 0, mapa: null };

/**
 * Análises de origem Implantação que pedem atenção, agrupadas por projeto, com 1 leitura da lista (paginada).
 *   projetos: [{ id, idNucleo, cnpj }]
 *   -> Map<projetoId, [{ id, url, nome, jira, status, statusRotulo, situacao, atualizadaEm }]>
 * Liga ao projeto pela linha "Projeto de implantação" da descrição; sem ela, pelo ID Núcleo/CNPJ, só se for de um único
 * projeto (como analisesAprovadasPorProjeto). Guarda 45 s: o quadro e o planejador chamam muitas vezes.
 */
export async function analisesDoSinoPorProjeto(projetos, { agora = Date.now() } = {}) {
  if (cacheSino.mapa && agora - cacheSino.em < 45 * 1000) return cacheSino.mapa;
  const tarefas = [];
  for (let pagina = 0; pagina < 5; pagina++) {
    const lote = await tasksPorCampo(LISTA_ANALISES_ISSUE, CAMPO.ORIGEM, ORIGEM_IMPLANTACAO, pagina);
    tarefas.push(...lote);
    if (lote.length < 100) break;
  }
  const ids = new Set(projetos.map((p) => p.id));
  const porNucleo = new Map();
  const porDoc = new Map();
  for (const p of projetos) {
    const n = String(Number(String(p.idNucleo ?? '').replace(/\D/g, '')) || '');
    if (n) porNucleo.set(n, [...(porNucleo.get(n) || []), p.id]);
    const doc = String(p.cnpj || '').replace(/\D/g, '');
    if (doc) porDoc.set(doc, [...(porDoc.get(doc) || []), p.id]);
  }
  const mapa = new Map();
  for (const t of tarefas.filter(ehOrigemImplantacao)) {
    const a = resumir(t, '', agora);
    const interessa = STATUS_PENDENTES_ISM.has(a.status) || (STATUS_ENCERRAMENTO.has(a.status) && agora - (a.atualizadaEm || 0) <= JANELA_AVISO_MS);
    if (!interessa) continue;
    let alvo = a._apontaPara && ids.has(a._apontaPara) ? a._apontaPara : null;
    if (!alvo && !a._apontaPara) {
      const n = String(Number(cfVal(t, CAMPO.ID_NUCLEO)) || '');
      const doc = String(cfVal(t, CAMPO.CNPJ) || '').replace(/\D/g, '');
      const cand = (n && porNucleo.get(n)) || (doc && porDoc.get(doc)) || [];
      if (cand.length === 1) alvo = cand[0];
    }
    if (!alvo) continue;
    mapa.set(alvo, [...(mapa.get(alvo) || []), { id: a.id, url: a.url, nome: a.nome, jira: a.jira, status: a.status, statusRotulo: a.statusRotulo, situacao: a.situacao, atualizadaEm: a.atualizadaEm }]);
  }
  cacheSino.em = agora; cacheSino.mapa = mapa;
  return mapa;
}

// ── Projeto e permissões ────────────────────────────────────────────────────

/** Lê o projeto e calcula as permissões. Devolve null (e já respondeu) se não puder seguir. */
async function carregarProjeto(res, sessao, id) {
  if (!taskIdValido(id)) { erro(res, 400, 'task_invalida', 'id inválido.'); return null; }
  const pai = await obterTask(id);
  if (!pai || String(pai.list?.id || '') !== LISTA_IMPLANTACOES_WAIPE || pai.parent) {
    erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
    return null;
  }
  const estado = parseWaipeState(pai.description);
  const n = Number(String(estado.idNucleo ?? '').replace(/\D/g, ''));
  const doc = String(estado.cnpj ?? '').replace(/\D/g, '');
  let podeEscrever = false;
  if (sessao.nivel === 'gestao' || sessao.nivel === 'ism' || sessao.nivel === 'csq') podeEscrever = true;
  else if (sessao.nivel === 'csm') podeEscrever = !!sessao.csm && pertenceAoCsm(csmDaDescricaoImplantacao(pai.description), sessao.csm);
  return {
    pai, estado, podeEscrever,
    cliente: texto(estado.cliente || pai.name, 160),
    idNucleo: n > 0 ? n : null,
    cnpj: documentoValido(doc) ? doc : '',
  };
}

function negarEscrita(res, sessao) {
  if (sessao.nivel === 'consulta') return erro(res, 403, 'somente_leitura', 'Seu perfil tem acesso somente de leitura.');
  return erro(res, 403, 'fora_da_carteira', 'Você não pode pedir análise neste projeto (só o ISM, a gestão e o gerente de contas dele).');
}

const NIVEIS_LEITURA = new Set(['gestao', 'csm', 'ism', 'csq', 'consulta']);
const SEM_IDENTIFICACAO = 'O projeto não tem ID Núcleo nem CNPJ. Preencha um dos dois em "Dados do cliente" (aba Andamento): é com eles que a análise fica ligada ao projeto.';

async function corpoJson(req, res) {
  try { return await lerCorpo(req); } catch (e) {
    if (e instanceof ErroCorpo) { erro(res, 400, 'corpo_invalido', e.message); return null; }
    throw e;
  }
}

// ── Ações ───────────────────────────────────────────────────────────────────

async function listar(req, res, sessao) {
  const proj = await carregarProjeto(res, sessao, String(req.query?.id || ''));
  if (!proj) return undefined;
  res.setHeader('Cache-Control', 'no-store');
  if (!proj.idNucleo && !proj.cnpj) {
    return res.status(200).json({ analises: [], abertas: 0, aprovadas: 0, podeSolicitar: proj.podeEscrever, aviso: SEM_IDENTIFICACAO, monitoramentoUrl: URL_MONITORAMENTO, situacoes: SITUACOES });
  }
  const analises = await analisesDoProjeto(proj, { forcar: req.query?.atualizar === '1' });
  return res.status(200).json({
    analises,
    abertas: analises.filter((a) => a.aberta).length,
    aprovadas: analises.filter((a) => a.situacao === 'aprovada').length,
    podeSolicitar: proj.podeEscrever,
    aviso: null,
    monitoramentoUrl: URL_MONITORAMENTO,
    situacoes: Object.fromEntries(Object.entries(SITUACOES).map(([k, v]) => [k, { rotulo: v.rotulo, cor: v.cor }])),
  });
}

function produtoPrincipal(servicos) {
  for (const f of ['Gestor', 'Unique', 'Simplaz', 'Bime', 'Analytics']) if (servicos.some((s) => categoriaServico(s) === f)) return f;
  return '';
}

async function previa(req, res, sessao) {
  const proj = await carregarProjeto(res, sessao, String(req.query?.id || ''));
  if (!proj) return undefined;
  if (!proj.podeEscrever) return negarEscrita(res, sessao);
  const info = proj.cnpj ? await dadosClientePorDocumento(proj.cnpj).catch(() => null) : null;
  const servicos = info ? servicosDoCliente(info.aplicativos) : [];
  const plano = planoGestorRotulo(info?.aplicativos);
  const produto = produtoPrincipal(servicos);
  const abertas = proj.idNucleo || proj.cnpj ? (await analisesDoProjeto(proj, { forcar: true })).filter((a) => a.aberta) : [];
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    projeto: { id: proj.pai.id, cliente: proj.cliente },
    aviso: proj.idNucleo || proj.cnpj ? null : SEM_IDENTIFICACAO,
    dados: {
      razao: info?.razao || proj.cliente,
      cnpj: proj.cnpj,
      cnpjFormatado: proj.cnpj ? formatarDoc(proj.cnpj) : '',
      idNucleo: proj.idNucleo || info?.idNucleo || null,
      versao: info?.versaoSistema || '',
      nrSerie: info?.nrSerie || '',
      emailLogin: info?.email || '',
      contatoNome: texto(proj.estado.nomeContato, 120),
      contatoEmail: texto(proj.estado.email, 160),
      contatoWhats: texto(proj.estado.telefone, 30),
      produto,
      ambiente: produto === 'Unique' ? 'Local' : plano ? (/cloud|nuvem/i.test(plano) ? 'Nuvem' : 'Local') : '',
    },
    opcoes: {
      assuntos: Object.entries(ASSUNTOS).map(([id, a]) => ({ id, rotulo: a.rotulo, tipo: a.tipo, ambiente: a.ambiente, dica: a.dica })),
      produtos: Object.keys(OPCOES_ANALISE.produtos),
      ambientes: Object.keys(OPCOES_ANALISE.ambientes),
      tipos: Object.keys(OPCOES_ANALISE.tipos),
      prioridades: Object.keys(OPCOES_ANALISE.prioridades),
    },
    abertas: abertas.map((a) => ({ id: a.id, nome: a.nome, assunto: a.assunto, situacaoRotulo: a.situacaoRotulo, url: a.url })),
  });
}

// Limite por pessoa: evita pedido duplicado por clique repetido, sem atrapalhar quem abre vários seguidos.
const envios = new Map();
function muitosEnvios(chave, maximo = 15) {
  const agora = Date.now();
  if (envios.size > 500) envios.clear();
  const r = envios.get(chave);
  if (!r || agora - r.inicio > 10 * 60 * 1000) { envios.set(chave, { inicio: agora, total: 1 }); return false; }
  r.total += 1;
  return r.total > maximo;
}

async function solicitar(req, res, sessao) {
  const corpo = await corpoJson(req, res);
  if (!corpo) return undefined;
  const proj = await carregarProjeto(res, sessao, String(corpo.id || ''));
  if (!proj) return undefined;
  if (!proj.podeEscrever) return negarEscrita(res, sessao);
  if (!proj.idNucleo && !proj.cnpj) return erro(res, 409, 'sem_identificacao', SEM_IDENTIFICACAO);
  if (muitosEnvios(sessao.nome || sessao.nivel)) return erro(res, 429, 'muitos_envios', 'Muitas solicitações em pouco tempo. Aguarde alguns minutos.');

  const assunto = ASSUNTOS[corpo.assunto] ? corpo.assunto : null;
  if (!assunto) return erro(res, 400, 'assunto', 'Escolha o assunto.');
  const titulo = texto(corpo.titulo, 120);
  if (titulo.length < 5) return erro(res, 400, 'titulo', 'Escreva um título curto para a análise.');
  const descricao = texto(corpo.descricao, 8000);
  if (descricao.length < 20) return erro(res, 400, 'descricao', 'Descreva o pedido com mais detalhes.');
  const produto = OPCOES_ANALISE.produtos[corpo.produto] ? corpo.produto : null;
  if (!produto) return erro(res, 400, 'produto', 'Escolha o produto.');
  const ambiente = OPCOES_ANALISE.ambientes[corpo.ambiente] ? corpo.ambiente : null;
  if (!ambiente) return erro(res, 400, 'ambiente', 'Escolha o ambiente (Nuvem ou Local).');
  const tipo = OPCOES_ANALISE.tipos[corpo.tipoSolicitacao] ? corpo.tipoSolicitacao : null;
  if (!tipo) return erro(res, 400, 'tipo', 'Escolha o tipo de solicitação.');
  const prioridade = OPCOES_ANALISE.prioridades[corpo.prioridade] ? corpo.prioridade : null;
  if (!prioridade) return erro(res, 400, 'prioridade', 'Escolha a prioridade.');
  const razao = texto(corpo.razao, 160) || proj.cliente;
  if (!razao) return erro(res, 400, 'razao', 'Informe a razão social do cliente.');
  // Contato do cliente (IT-SUP-002, obrigatório no fluxo da extensão): vai na descrição para o retorno da análise.
  const contatoNome = texto(corpo.contatoNome, 120);
  if (contatoNome.length < 2) return erro(res, 400, 'contato', 'Informe o nome do contato do cliente.');
  const contatoEmail = texto(corpo.contatoEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contatoEmail)) return erro(res, 400, 'contato', 'Informe um e-mail válido do contato.');
  const whats = String(corpo.contatoWhats ?? '').replace(/\D/g, '');
  if (whats.length < 10 || whats.length > 13) return erro(res, 400, 'contato', 'Informe o WhatsApp do contato com DDD.');

  // Pedido repetido: mesmo assunto ainda aberto no projeto pede confirmação (como o backup).
  if (corpo.repetir !== true) {
    const iguais = (await analisesDoProjeto(proj, { forcar: true })).filter((a) => a.aberta && (norm(a.assunto) === norm(ASSUNTOS[assunto].rotulo) || norm(a.nome).includes(norm(titulo))));
    if (iguais.length) {
      return erro(res, 409, 'analise_ja_aberta', `Já existe análise aberta parecida neste projeto («${iguais[0].nome}», ${iguais[0].situacaoRotulo.toLowerCase()}). Confirme se quer abrir outra.`);
    }
  }

  const autor = texto(sessao.nome, 80) || 'Painel';
  const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const linhas = [
    descricao,
    '',
    'Contato do cliente:',
    `• Nome: ${contatoNome}`,
    `• E-mail: ${contatoEmail}`,
    `• WhatsApp: ${texto(corpo.contatoWhats, 20)}`,
    '',
    '---',
    `**Assunto:** ${ASSUNTOS[assunto].rotulo}`,
    `**Projeto de implantação:** https://app.clickup.com/t/${proj.pai.id}`,
    `**Cliente:** ${razao}${proj.cnpj ? ' — ' + formatarDoc(proj.cnpj) : ''}${proj.idNucleo ? ` (ID Núcleo ${proj.idNucleo})` : ''}`,
    `_Aberta pelo painel de Implantações em ${quando}, por ${autor}._`,
  ];

  const campos = [
    { id: CAMPO.CLIENTE, value: razao },
    { id: CAMPO.PRODUTO, value: OPCOES_ANALISE.produtos[produto] },
    { id: CAMPO.TIPO, value: OPCOES_ANALISE.tipos[tipo] },
    { id: CAMPO.ORIGEM, value: ORIGEM_IMPLANTACAO },
    { id: CAMPO.AMBIENTE, value: OPCOES_ANALISE.ambientes[ambiente] },
  ];
  if (proj.cnpj) campos.push({ id: CAMPO.CNPJ, value: proj.cnpj });
  if (proj.idNucleo) campos.push({ id: CAMPO.ID_NUCLEO, value: proj.idNucleo });
  const versao = texto(corpo.versao, 60);
  const nrSerie = texto(corpo.nrSerie, 60);
  const emailLogin = texto(corpo.emailLogin, 160);
  if (versao) campos.push({ id: CAMPO.VERSAO, value: versao });
  if (nrSerie) campos.push({ id: CAMPO.NR_SERIE, value: nrSerie });
  if (emailLogin) campos.push({ id: CAMPO.EMAIL, value: emailLogin });

  const criada = await criarTaskAnaliseIssue({
    name: `${produto} - ${razao} - ${titulo}`.slice(0, 250),
    markdown_description: linhas.join('\n'),
    priority: OPCOES_ANALISE.prioridades[prioridade],
    custom_fields: campos,
  });
  const link = criada.url || `https://app.clickup.com/t/${criada.id}`;
  cache.delete(proj.pai.id);

  // Solicitante: o ISM logado já tem id de usuário do ClickUp (ismId); os demais só se o e-mail do login bater com um membro.
  let solicitanteId = Number(sessao.ismId) > 0 ? Number(sessao.ismId) : null;
  if (!solicitanteId && sessao.email) solicitanteId = await membroPorEmail(sessao.email).catch(() => null);
  let solicitante = false;
  if (solicitanteId) {
    solicitante = await gravarCampo(criada.id, CAMPO.SOLICITANTE, { add: [solicitanteId], rem: [] }).then(() => true).catch((e) => {
      console.error(`[impl-analises] solicitante falhou em ${criada.id}: ${e?.status || e?.name}`);
      return false;
    });
    if (ATRIBUIR_AO_SOLICITANTE) await atribuirSePossivel(criada.id, [solicitanteId]).catch(() => false);
  }

  // Cria e DEPOIS muda para "aguardando jira": a integração com o Jira reage à mudança de status.
  let aguardandoJira = true;
  try {
    await atualizarTask(criada.id, { status: STATUS_AGUARDANDO_JIRA });
  } catch (e) {
    aguardandoJira = false;
    console.error(`[impl-analises] status falhou em ${criada.id}: ${e?.status || e?.name}`);
  }

  // Comentário no PROJETO (a tela só mostra o comentário do projeto-pai): fica o link do card salvo no histórico.
  const autorMarcado = sessao.nome ? `[[AUTOR:${texto(sessao.nome, 60).replace(/\]/g, '')}]]` : '';
  await criarComentario(proj.pai.id, `${autorMarcado}🔎 Solicitou análise ao time técnico (${ASSUNTOS[assunto].rotulo}): ${titulo}\n${link}${aguardandoJira ? '' : '\n⚠️ O card foi criado, mas não passou para aguardando jira — avise a gestão.'}`).catch(() => {});

  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    ok: true,
    tarefa: { id: criada.id, url: link },
    aguardandoJira,
    solicitante,
    aviso: aguardandoJira ? null : 'O card foi criado, mas não foi possível passá-lo para "aguardando jira". Peça à gestão para mover no ClickUp.',
  });
}


// ── Gestão da análise: status, comentários e Jira ───────────────────────────

/**
 * Status que o ISM pode definir (acompanhamento e fechamento). Os do time técnico (analise tribe tech, sprint backlog,
 * analisando n2, block) seguem só pela automação do ClickUp e por quem é do time. Valores sem acento: o nome real vem
 * da lista (statusReal).
 */
export const STATUS_ISM = [
  { valor: 'aguardando jira', rotulo: 'Enviar ao Jira (aguardando jira)' },
  { valor: 'interacao pendente', rotulo: 'Interação pendente' },
  { valor: 'aguardando cliente', rotulo: 'Aguardando cliente' },
  { valor: 'falta de dados', rotulo: 'Falta de dados' },
  { valor: 'entregar', rotulo: 'Entregar' },
  { valor: 'finalizado', rotulo: 'Finalizado' },
  { valor: 'cancelado', rotulo: 'Cancelado' },
];
/** Anexo direto (vai no corpo em base64): a Vercel aceita ~4,5 MB por requisição, então 3 MB do arquivo. Acima disso, Drive. */
export const MAX_ANEXO_DIRETO = 3 * 1024 * 1024;
const MAX_ARQUIVO_DRIVE = 500 * 1024 * 1024;
const LIMITE_CORPO_COMENTARIO = 4.4 * 1024 * 1024;
const MARCA_PAINEL = 'Painel de Implantações';
const RE_JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const RE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const EXT_BLOQUEADAS = /\.(exe|bat|cmd|com|scr|msi|js|vbs|ps1|jar|apk|dll|sh)$/i;

let statusCache = { em: 0, mapa: null };
/** Nome real do status na lista (com acento e caixa), a partir do valor normalizado. '' = lista sem status lidos. */
async function statusReal(valor) {
  const agora = Date.now();
  if (!statusCache.mapa || agora - statusCache.em > 15 * 60 * 1000) {
    const m = await metaDaLista(LISTA_ANALISES_ISSUE);
    statusCache = { em: agora, mapa: new Map((m.statuses || []).map((x) => [norm(x.status), x.status])) };
  }
  if (!statusCache.mapa.size) return valor;
  return statusCache.mapa.get(valor) || null;
}

/** Credenciais e endereço do Jira; ok=false diz o que falta (sem expor nada secreto). */
function jiraConfig(analise) {
  const email = String(process.env.JIRA_EMAIL || '').trim();
  const token = String(process.env.JIRA_API_TOKEN || '').trim();
  let base = String(process.env.JIRA_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!base && analise?.jiraUrl) base = (/^(https:\/\/[a-z0-9-]+\.atlassian\.net)\//i.exec(String(analise.jiraUrl)) || [])[1] || '';
  if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/i.test(base)) base = '';
  const key = analise?.jira && RE_JIRA_KEY.test(String(analise.jira).trim()) ? String(analise.jira).trim() : '';
  const falta = !key ? 'O card ainda não tem a chave do Jira.' : !email || !token ? 'O acesso ao Jira não está configurado no painel.' : !base ? 'Não foi possível descobrir o endereço do Jira.' : '';
  return { ok: !falta, falta, email, token, base, key };
}

async function jiraFetch(cfg, caminho, init = {}) {
  const r = await fetch(cfg.base + caminho, {
    ...init,
    headers: { Authorization: 'Basic ' + Buffer.from(cfg.email + ':' + cfg.token).toString('base64'), Accept: 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) {
    await r.text().catch(() => '');
    const motivo = r.status === 401 || r.status === 403 ? 'o Jira recusou o acesso do painel' : r.status === 404 ? 'a issue não foi encontrada no Jira' : r.status === 429 ? 'o Jira pediu para esperar um pouco' : 'o Jira respondeu com erro ' + r.status;
    throw Object.assign(new Error(motivo), { status: r.status });
  }
  return r;
}

/** Corpo de comentário no formato do Jira (ADF): um parágrafo por linha, links clicáveis. */
function adfDoc(linhas) {
  return {
    type: 'doc', version: 1,
    content: linhas.filter((l) => String(typeof l === 'object' ? l.texto : l).trim()).map((l) => ({
      type: 'paragraph',
      content: [typeof l === 'object' && l.link ? { type: 'text', text: l.texto, marks: [{ type: 'link', attrs: { href: l.link } }] } : { type: 'text', text: String(typeof l === 'object' ? l.texto : l) }],
    })),
  };
}

/** Comenta na issue e, se houver, anexa o arquivo. Devolve { ok, motivo }. Nunca lança. */
async function enviarAoJira(cfg, { autor, texto: msg, links, arquivo }) {
  try {
    if (arquivo) {
      const form = new FormData();
      form.append('file', new Blob([Buffer.from(arquivo.base64, 'base64')], { type: arquivo.mimeType }), arquivo.nomeArquivo);
      await jiraFetch(cfg, '/rest/api/3/issue/' + encodeURIComponent(cfg.key) + '/attachments', { method: 'POST', headers: { 'X-Atlassian-Token': 'no-check' }, body: form });
    }
    const linhas = ['[' + MARCA_PAINEL + ' · ' + autor + ']', ...String(msg || '').split(/\r?\n/), ...(arquivo ? ['Anexo: ' + arquivo.nomeArquivo] : []), ...links.map((l) => ({ texto: l.nome, link: l.link }))];
    await jiraFetch(cfg, '/rest/api/3/issue/' + encodeURIComponent(cfg.key) + '/comment', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: adfDoc(linhas) }),
    });
    return { ok: true, motivo: '' };
  } catch (e) {
    console.error('[impl-analises] jira falhou em ' + cfg.key + ': ' + (e?.status || e?.name));
    return { ok: false, motivo: e?.status ? e.message : 'não foi possível falar com o Jira' };
  }
}

const AUTOR_RE = /^\[\[AUTOR:([^\]]*)\]\]/;
function mapearComentario(c) {
  const bruto = String(c.comment_text || '');
  const m = AUTOR_RE.exec(bruto);
  const corpo = (m ? bruto.slice(m[0].length) : bruto).trim();
  const doJira = /^\[Jira\]/i.test(corpo);
  return {
    id: c.id,
    autor: m ? m[1] : (c.user?.username || ''),
    texto: corpo.slice(0, 6000),
    data: Number(c.date) || null,
    origem: doJira ? 'jira' : m ? 'painel' : 'clickup',
    // O que o painel mandou ao Jira volta pela integração como "[Jira] ..."; o original já aparece como comentário do painel.
    eco: doJira && corpo.includes(MARCA_PAINEL),
  };
}

/** Projeto + permissão de escrita + a análise (tem de pertencer ao projeto). Responde e devolve null se não puder seguir. */
async function carregarAnalise(res, sessao, projetoId, analiseId, { escrever, forcar }) {
  const proj = await carregarProjeto(res, sessao, String(projetoId || ''));
  if (!proj) return null;
  if (escrever && !proj.podeEscrever) { negarEscrita(res, sessao); return null; }
  if (!taskIdValido(String(analiseId || ''))) { erro(res, 400, 'analise_invalida', 'Análise inválida.'); return null; }
  if (!proj.idNucleo && !proj.cnpj) { erro(res, 409, 'sem_identificacao', SEM_IDENTIFICACAO); return null; }
  const analise = (await analisesDoProjeto(proj, { forcar })).find((a) => a.id === String(analiseId));
  if (!analise) { erro(res, 404, 'analise_nao_encontrada', 'Esta análise não pertence a este projeto.'); return null; }
  return { proj, analise };
}

const autorMarcado = (sessao) => (sessao.nome ? '[[AUTOR:' + texto(sessao.nome, 60).replace(/\]/g, '') + ']]' : '');

async function detalhe(req, res, sessao) {
  const r = await carregarAnalise(res, sessao, req.query?.id, req.query?.analiseId, { escrever: false, forcar: false });
  if (!r) return undefined;
  const { proj, analise } = r;
  const comentarios = (await listarComentarios(analise.id)).map(mapearComentario).filter((c) => !c.eco);
  const jira = jiraConfig(analise);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    analise,
    podeGerenciar: proj.podeEscrever,
    statusOpcoes: STATUS_ISM.filter((s) => norm(analise.status) !== s.valor && !(s.valor === 'aguardando jira' && analise.jira)).map((s) => ({ valor: s.valor, rotulo: s.rotulo })),
    jira: { chave: jira.key || null, pode: jira.ok, aviso: jira.key && !jira.ok ? jira.falta : null },
    maxAnexoDireto: MAX_ANEXO_DIRETO,
    comentarios,
  });
}

async function mudarStatus(req, res, sessao) {
  const corpo = await corpoJson(req, res);
  if (!corpo) return undefined;
  const r = await carregarAnalise(res, sessao, corpo.id, corpo.analiseId, { escrever: true, forcar: true });
  if (!r) return undefined;
  const { proj, analise } = r;
  const alvo = STATUS_ISM.find((s) => s.valor === norm(corpo.status));
  if (!alvo) return erro(res, 400, 'status_invalido', 'Este status não pode ser definido por aqui.');
  if (norm(analise.status) === alvo.valor) return erro(res, 409, 'mesmo_status', 'A análise já está neste status.');
  if (alvo.valor === 'aguardando jira' && analise.jira) return erro(res, 409, 'ja_no_jira', 'Esta análise já tem issue no Jira (' + analise.jira + '). Enviar de novo criaria uma issue duplicada.');
  if (muitosEnvios('st:' + (sessao.nome || sessao.nivel), 60)) return erro(res, 429, 'muitos_envios', 'Muitas alterações em pouco tempo. Aguarde alguns minutos.');
  const real = await statusReal(alvo.valor);
  if (!real) return erro(res, 409, 'status_inexistente', 'O status «' + alvo.rotulo + '» não existe na lista de análises. Avise a gestão.');
  await atualizarTask(analise.id, { status: real });
  cache.delete(proj.pai.id);
  cacheSino.mapa = null; // o sino e o planejador leem o novo status já na próxima abertura
  const autor = texto(sessao.nome, 80) || 'Painel';
  await criarComentario(analise.id, autorMarcado(sessao) + '🔁 Status alterado de «' + analise.statusRotulo + '» para «' + real + '» pelo painel de Implantações (' + autor + ').').catch(() => null);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ ok: true, status: real, situacao: situacaoDaAnalise(real, ''), situacaoRotulo: SITUACOES[situacaoDaAnalise(real, '')].rotulo });
}

async function comentar(req, res, sessao) {
  let corpo;
  try { corpo = await lerCorpo(req, { limiteBytes: LIMITE_CORPO_COMENTARIO }); } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  const r = await carregarAnalise(res, sessao, corpo?.id, corpo?.analiseId, { escrever: true, forcar: false });
  if (!r) return undefined;
  const { proj, analise } = r;
  if (muitosEnvios('com:' + (sessao.nome || sessao.nivel), 60)) return erro(res, 429, 'muitos_envios', 'Muitos comentários em pouco tempo. Aguarde alguns minutos.');

  const msg = texto(corpo.texto, 4000);
  const links = arquivosDoFormulario(corpo.arquivosDrive);
  let arquivo = null;
  if (corpo.arquivo) {
    const nomeArquivo = texto(corpo.arquivo.nomeArquivo, 150);
    const mimeType = typeof corpo.arquivo.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(corpo.arquivo.mimeType.trim()) ? corpo.arquivo.mimeType.trim().toLowerCase() : 'application/octet-stream';
    const base64 = typeof corpo.arquivo.base64 === 'string' ? corpo.arquivo.base64.trim() : '';
    if (!nomeArquivo || !base64 || !RE_BASE64.test(base64)) return erro(res, 400, 'arquivo_invalido', 'Arquivo inválido ou corrompido.');
    if (EXT_BLOQUEADAS.test(nomeArquivo)) return erro(res, 400, 'arquivo_invalido', 'Este tipo de arquivo não pode ser enviado.');
    if (Math.floor((base64.length * 3) / 4) > MAX_ANEXO_DIRETO) return erro(res, 400, 'arquivo_grande', 'Arquivo acima de 3 MB: ele deve subir pelo Google Drive.');
    arquivo = { nomeArquivo, mimeType, base64 };
  }
  if (!msg && !arquivo && !links.length) return erro(res, 400, 'texto', 'Escreva o comentário ou anexe um arquivo.');

  const autor = texto(sessao.nome, 80) || 'Painel';
  if (arquivo) {
    try { await anexarArquivoTask(analise.id, arquivo); } catch (e) {
      console.error('[impl-analises] anexo falhou em ' + analise.id + ': ' + (e?.status || e?.name));
      return erro(res, 502, 'anexo_falhou', 'Não foi possível anexar o arquivo ao card. Nada foi enviado.');
    }
  }
  const pedirJira = corpo.jira === true;
  let jira = { pedido: pedirJira, enviado: false, motivo: '' };
  if (pedirJira) {
    const cfg = jiraConfig(analise);
    if (!cfg.ok) jira.motivo = cfg.falta;
    else {
      const j = await enviarAoJira(cfg, { autor, texto: msg, links, arquivo });
      jira = { pedido: true, enviado: j.ok, motivo: j.motivo };
    }
  }
  const linhas = [
    msg,
    ...(arquivo ? ['📎 ' + arquivo.nomeArquivo + ' (anexado ao card)'] : []),
    ...links.map((l) => '📎 ' + l.nome + ': ' + l.link),
    ...(pedirJira ? [jira.enviado ? '↗ Enviado também ao Jira (' + analise.jira + ').' : '⚠️ Não foi enviado ao Jira: ' + jira.motivo + '.'] : []),
  ].filter(Boolean);
  const criado = await criarComentario(analise.id, autorMarcado(sessao) + linhas.join('\n'));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ ok: true, comentarioId: criado?.id || null, jira });
}

async function abrirDrive(req, res, sessao) {
  let corpo;
  try { corpo = await lerCorpo(req, { limiteBytes: 8 * 1024 }); } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  const proj = await carregarProjeto(res, sessao, String(corpo?.id || ''));
  if (!proj) return undefined;
  if (!proj.podeEscrever) return negarEscrita(res, sessao);
  if (!proj.cnpj) return erro(res, 409, 'sem_cnpj', 'O projeto precisa ter CNPJ para guardar arquivos grandes no Drive. Preencha em "Dados do cliente" (aba Andamento).');
  const nome = texto(corpo?.nome, 400);
  const tamanho = Number(corpo?.tamanho);
  if (!nome) return erro(res, 400, 'nome', 'Arquivo sem nome.');
  if (EXT_BLOQUEADAS.test(nome)) return erro(res, 400, 'nome', 'Este tipo de arquivo não pode ser enviado.');
  if (!Number.isSafeInteger(tamanho) || tamanho < 1) return erro(res, 400, 'tamanho', 'O arquivo está vazio.');
  if (tamanho > MAX_ARQUIVO_DRIVE) return erro(res, 400, 'tamanho', 'O arquivo passa de 500 MB.');
  if (muitosEnvios('drive:' + (sessao.nome || sessao.nivel), 40)) return erro(res, 429, 'muitos_envios', 'Muitos envios em pouco tempo. Aguarde alguns minutos.');
  try {
    const url = await abrirEnvioDrive({ doc: proj.cnpj, razao: proj.cliente, nome, mime: texto(corpo?.mime, 120), tamanho, autor: { nome: texto(sessao.nome, 80) || 'Painel', email: sessao.email || '' } });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ url });
  } catch (e) {
    if (e instanceof ErroConfigDrive) { console.error('[impl-analises] drive: ' + e.message); return erro(res, 503, 'drive_nao_conectado', 'O Google Drive não está conectado. Avise a gestão do CS.'); }
    if (e instanceof ErroGoogle) { console.error('[impl-analises] drive=' + e.status); return erro(res, 502, 'erro_drive', 'Falha ao falar com o Google Drive. Tente de novo.'); }
    throw e;
  }
}

/** `sessao` já foi validada por api/clickup.js (vendedor nunca chega aqui). */
export async function tratarImplAnalises(req, res, sessao, acao) {
  if (!NIVEIS_LEITURA.has(sessao.nivel)) return erro(res, 403, 'nivel_nao_permitido', 'Este perfil não tem acesso a esta ação.');
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  if (get && acao === 'analises-implantacao') return listar(req, res, sessao);
  if (get && acao === 'previa-analise-implantacao') return previa(req, res, sessao);
  if (post && acao === 'solicitar-analise-implantacao') return solicitar(req, res, sessao);
  if (get && acao === 'analise-detalhe-implantacao') return detalhe(req, res, sessao);
  if (post && acao === 'analise-status-implantacao') return mudarStatus(req, res, sessao);
  if (post && acao === 'analise-comentar-implantacao') return comentar(req, res, sessao);
  if (post && acao === 'analise-drive-implantacao') return abrirDrive(req, res, sessao);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
}

// Para os testes.
export const _interno = { resumir, situacaoDaAnalise, RE_PROJETO, ABERTAS, mapearComentario, jiraConfig, adfDoc };
