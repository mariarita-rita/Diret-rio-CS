// "Planejar meu dia" do gerente de contas: junta os casos abertos dos painéis
// de Cancelamentos e de Acompanhamento, dá uma prioridade a cada um e encaixa
// tudo no expediente (08h–18h, almoço de 1h30), em volta das reuniões do dia.
//
//   GET  /api/clickup?action=planejar-opcoes[&data=AAAA-MM-DD]
//        -> { nivel, nome, gerentes, agenda: { conectada, eventos, erro } }
//   POST /api/clickup?action=planejar-dia
//        { data, gerente?, inicioDia, fimDia, almoco:{inicio,fim}, compromissos:[{inicio,fim,titulo}], pendentes:[id] }
//        -> { blocos, naoCoube, feitosHoje, resumo }
//   GET  /api/clickup?action=conectar-agenda-planejar   (302 para o Google, agenda só leitura)
//
// Nada é gravado no ClickUp. O plano e o "feito" ficam no navegador; o que não
// foi feito volta no dia seguinte como "pendente" e ganha prioridade.
// As contas são determinísticas (sem IA): dá para explicar cada posição.

import { erro, lerCorpo, ErroCorpo } from './http.js';
import { casosAbertosCancelamento } from './cancelamento-painel.js';
import { casosAbertosAcompanhamento } from './acompanhamento-painel.js';
import { partesBrasilia } from './cancelamento.js';
import { obterTokenAgenda } from './clickup.js';
import { urlAutorizacaoGoogle, renovarAccessToken, listarEventos, ErroConfigGoogle } from './google.js';
import { pertenceAoCsm } from './auth.js';

export const ACOES_PLANEJAR_DIA = new Set(['planejar-opcoes', 'planejar-dia', 'conectar-agenda-planejar']);
const NIVEIS = new Set(['gestao', 'csm']);
const DIA_MS = 86400000;

// Duração estimada de cada tipo de atividade, em minutos.
export const MIN = { resposta: 10, contato: 10, interno: 10 };
const BLOCO_MAX_ITENS = 6; // um bloco de contatos tem no máximo 1 hora
const FECHAMENTO_MIN = 20;

export const hm = (s) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v >= 0 && v <= 24 * 60 ? v : null;
};
export const fmt = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const isoValido = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
export const meiaNoite = (iso) => Date.parse(`${iso}T00:00:00-03:00`);
const diasEntre = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DIA_MS);
const br = (iso) => iso.split('-').reverse().slice(0, 2).join('/');
const reais = (v) => `R$ ${Math.round(v).toLocaleString('pt-BR')}/mês`;
export const primeiraLinha = (t, n = 110) => {
  const s = String(t || '').split('\n')[0].trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

// ── Pontuação ────────────────────────────────────────────────────────────

const BASE_CANCELAMENTO = {
  'pedido de cancelamento': 60, 'em negociação': 50, 'em contato': 45, 'em acompanhamento': 30, 'cliente em risco': 30,
};
const BASE_ACOMPANHAMENTO = {
  'nova solicitação': 45, 'diagnóstico': 35, 'em andamento': 35, 'aguardando cliente': 25, 'aguardando prod/dev': 15, 'monitoramento': 10,
};

/** Pontos e motivos comuns: retorno combinado, cliente esperando, valor e pendência de ontem. */
function pontosComuns(c, ctx, it) {
  const ret = c.painel?.proximoRetorno;
  if (ret) {
    const dia = partesBrasilia(ret).iso;
    if (dia < ctx.data) {
      const d = diasEntre(dia, ctx.data);
      it.pontos += 30 + Math.min(20, 3 * d);
      it.motivos.push(`Retorno atrasado ${d} ${d === 1 ? 'dia' : 'dias'} (era ${br(dia)})`);
      it.retorno = 'atrasado';
    } else if (dia === ctx.data) {
      it.pontos += 35;
      it.motivos.push('Retorno combinado para hoje');
      it.retorno = 'hoje';
    } else {
      it.futuro = dia; // já tem dia marcado mais à frente
    }
  }
  const procurou = c.acompanhamento?.clienteProcurou || (c.osUltimoContatoCliente && c.osUltimoContatoCliente > (c.osUltimaInteracaoTime || 0) ? c.osUltimoContatoCliente : null);
  if (procurou) {
    it.pontos += 40;
    it.motivos.unshift(`Cliente procurou em ${br(partesBrasilia(procurou).iso)} e está sem resposta`);
    it.procurou = true;
  }
  const valor = Number(c.mensalidade) || 0;
  if (valor > 0) {
    it.pontos += Math.min(20, Math.round(valor / 50));
    if (valor >= 300) it.motivos.push(reais(valor));
  }
  if (ctx.pendentes.has(it.id)) {
    it.pontos += 25;
    it.pendente = true;
    it.motivos.unshift('Ficou do plano anterior');
  }
}

function itemCancelamento(c, ctx) {
  const it = { id: `cancelamentos:${c.id}`, casoId: c.id, painel: 'cancelamentos', razao: c.razao || c.nome, gerente: c.gerente || null,
    etapa: c.status, pontos: BASE_CANCELAMENTO[c.status] ?? 25, motivos: [] };
  const risco = String(c.nivelRisco || '').toLowerCase();
  if (/alto/.test(risco)) { it.pontos += 25; it.motivos.push('Risco alto'); }
  else if (/m[eé]dio/.test(risco)) { it.pontos += 12; it.motivos.push('Risco médio'); }
  const al = c.acompanhamento?.alerta;
  if (al) { it.pontos += al.nivel === 'alto' ? 20 : 10; it.motivos.push(al.dias ? `Sem contato do time há ${al.dias} dias` : 'Etapa sem contato registrado'); }
  if (/vencid/i.test(String(c.boletoSituacao || ''))) { it.pontos += 5; it.motivos.push('Boleto vencido'); }
  pontosComuns(c, ctx, it);

  if (it.procurou) Object.assign(it, { tipo: 'resposta', acao: 'Responder o cliente' });
  else if (c.status === 'pedido de cancelamento') {
    if (!c.confirmacaoEnviada) Object.assign(it, { tipo: 'tarefa', minutos: 20, acao: 'Conferir o pedido e enviar o link de confirmação' });
    else if (/confirmad/i.test(String(c.confirmacao || ''))) Object.assign(it, { tipo: 'tarefa', minutos: 30, acao: 'Concluir o cancelamento (backup, cobrança e desfecho)' });
    else Object.assign(it, { tipo: 'contato', acao: 'Cobrar a resposta do link de confirmação' });
  } else if (c.status === 'em negociação') Object.assign(it, { tipo: 'tarefa', minutos: 30, acao: 'Avançar a negociação (proposta ou retorno ao cliente)' });
  else if (c.status === 'cliente em risco' && !c.osUltimaInteracaoTime && !c.primeiroContato) Object.assign(it, { tipo: 'contato', acao: 'Primeiro contato de retenção' });
  else if (c.status === 'cliente em risco') Object.assign(it, { tipo: 'contato', acao: 'Contato de retenção' });
  else Object.assign(it, { tipo: 'contato', acao: 'Contato de acompanhamento' });
  if (c.fator || c.sinalRisco) it.detalhe = primeiraLinha(c.fator || c.sinalRisco);
  return it;
}

function itemAcompanhamento(c, ctx) {
  const it = { id: `acompanhamentos:${c.id}`, casoId: c.id, painel: 'acompanhamentos', razao: c.razao || c.nome, gerente: c.gerente || null,
    etapa: c.status, tipoAcomp: c.tipo || null, pontos: BASE_ACOMPANHAMENTO[c.status] ?? 20, motivos: [] };
  const al = c.acompanhamento?.alerta;
  if (al && al.codigo !== 'retorno_vencido') { it.pontos += 15; it.motivos.push(al.dias ? `Parado na etapa há ${al.dias} dias` : 'Parado na etapa'); }
  pontosComuns(c, ctx, it);

  if (it.procurou) Object.assign(it, { tipo: 'resposta', acao: 'Responder o cliente' });
  else if (it.retorno && !['nova solicitação', 'diagnóstico'].includes(c.status)) Object.assign(it, { tipo: 'contato', acao: 'Dar o retorno combinado ao cliente' });
  else if (c.status === 'nova solicitação') Object.assign(it, { tipo: 'tarefa', minutos: 30, acao: 'Começar: entender o pedido e marcar o primeiro contato' });
  else if (c.status === 'diagnóstico') Object.assign(it, { tipo: 'tarefa', minutos: 45, acao: 'Fazer o diagnóstico' });
  else if (c.status === 'em andamento') Object.assign(it, { tipo: 'tarefa', minutos: 30, acao: 'Avançar o acompanhamento' });
  else if (c.status === 'aguardando prod/dev') Object.assign(it, { tipo: 'interno', acao: 'Cobrar posição interna (N2 / desenvolvimento)' });
  else if (c.status === 'monitoramento') Object.assign(it, { tipo: 'contato', acao: 'Ver como o cliente está' });
  else Object.assign(it, { tipo: 'contato', acao: 'Cobrar o retorno do cliente' });
  it.detalhe = primeiraLinha(c.painel?.objetivo);
  return it;
}

/** Contato do time registrado no dia (Londrisoft OS ou registro no painel). */
function feitoNoDia(c, ctx) {
  const ini = meiaNoite(ctx.data);
  return [c.osUltimaInteracaoTime, c.painel?.ultimoRegistro].some((t) => Number(t) >= ini && Number(t) < ini + DIA_MS);
}

// ── Encaixe no expediente ────────────────────────────────────────────────

/** Intervalos livres [ini, fim) em minutos do dia, sem almoço nem compromissos. */
function intervalosLivres(inicio, fim, ocupados) {
  let livres = [[inicio, fim]];
  for (const [a, b] of ocupados) {
    livres = livres.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, a], [b, y]].filter(([p, q]) => q - p >= 5)));
  }
  return livres.sort((p, q) => p[0] - q[0]);
}

function ocupar(livres, ini, dur) {
  const i = livres.findIndex(([x, y]) => ini >= x && ini + dur <= y);
  const [x, y] = livres[i];
  livres.splice(i, 1, ...[[x, ini], [ini + dur, y]].filter(([p, q]) => q - p >= 5));
}

const TITULO_BLOCO = {
  resposta: 'Responder quem procurou',
  'contato:cancelamentos': 'Contatos de cancelamento e retenção',
  'contato:acompanhamentos': 'Contatos de acompanhamento',
  interno: 'Cobrar posições internas',
  'contato:implantacoes-kickoff': 'Kickoff e cronograma: horários e confirmações',
  'contato:implantacoes': 'Contatos com clientes em implantação',
};
const DICA_BLOCO = {
  resposta: 'Clientes que mandaram mensagem e ainda não tiveram resposta do time.',
  'contato:cancelamentos': 'Mande WhatsApp para todos de uma vez e tente marcar uma conversa com quem responder. Registre cada tentativa no painel.',
  'contato:acompanhamentos': 'Mensagem ou ligação rápida para cobrar retorno e combinar o próximo passo. Registre no painel.',
  interno: 'Pergunte no Slack ou no Jira como está cada análise e anote a posição no card.',
  'contato:implantacoes-kickoff': 'Ofereça horários ou o link da agenda para o kickoff e cobre, de forma curta, quem ainda não respondeu. Quem agendar já aparece na sua agenda.',
  'contato:implantacoes': 'Mensagem curta para retomar quem está parado ou combinar o próximo passo. Registre no projeto.',
};

/** Monta as "unidades" (blocos de contato e tarefas) e encaixa por prioridade. */
export function montarPlano(itens, { inicioDia, fimDia, almoco, compromissos, agoraMin = null }) {
  const ocupados = [[almoco.inicio, almoco.fim], ...compromissos.map((c) => [c.inicio, c.fim])].filter(([a, b]) => b > a);
  let inicio = inicioDia;
  if (agoraMin != null) inicio = Math.max(inicioDia, Math.ceil(agoraMin / 15) * 15);
  const livres = intervalosLivres(inicio, fimDia, ocupados);

  // Fechamento do dia: últimos 20 minutos livres antes do fim do expediente.
  const blocos = [];
  const ultimo = livres[livres.length - 1];
  if (ultimo && ultimo[1] === fimDia && ultimo[1] - ultimo[0] >= FECHAMENTO_MIN + 30) {
    const ini = fimDia - FECHAMENTO_MIN;
    ocupar(livres, ini, FECHAMENTO_MIN);
    blocos.push({ inicio: ini, fim: fimDia, tipo: 'fechamento', titulo: 'Fechamento do dia', dica: 'Registre no painel os contatos feitos e marque aqui o que ficou pronto. O que faltar entra primeiro no plano de amanhã.', itens: [] });
  }

  const ordenados = [...itens].sort((a, b) => b.pontos - a.pontos);
  const grupos = new Map();
  const unidades = [];
  for (const it of ordenados) {
    if (it.tipo === 'tarefa') { unidades.push({ chave: 'tarefa', pontos: it.pontos, itens: [it], minutos: it.minutos }); continue; }
    const chave = it.tipo === 'contato' ? `contato:${it.painel}` : it.tipo;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(it);
  }
  for (const [chave, lista] of grupos) {
    for (let i = 0; i < lista.length; i += BLOCO_MAX_ITENS) {
      const fatia = lista.slice(i, i + BLOCO_MAX_ITENS);
      // Responder quem procurou vai sempre na frente.
      unidades.push({ chave, pontos: fatia[0].pontos + (chave === 'resposta' ? 1000 : 0), itens: fatia });
    }
  }
  unidades.sort((a, b) => b.pontos - a.pontos);

  const naoCoube = [];
  while (unidades.length) {
    const u = unidades.shift();
    if (u.chave === 'tarefa') {
      const gap = livres.find(([x, y]) => y - x >= u.minutos);
      if (!gap) { naoCoube.push(...u.itens); continue; }
      const ini = gap[0];
      ocupar(livres, ini, u.minutos);
      const it = u.itens[0];
      blocos.push({ inicio: ini, fim: ini + u.minutos, tipo: 'tarefa', titulo: it.acao, itens: u.itens });
      continue;
    }
    // Bloco de contatos: cabe inteiro, ou entra o que couber e o resto volta para a fila.
    const porItem = MIN[u.itens[0].tipo] || 10;
    const gap = livres.find(([x, y]) => y - x >= Math.min(u.itens.length * porItem, 20));
    if (!gap) { naoCoube.push(...u.itens); continue; }
    const cabem = Math.min(u.itens.length, Math.floor((gap[1] - gap[0]) / porItem));
    const dentro = u.itens.slice(0, cabem);
    const resto = u.itens.slice(cabem);
    const ini = gap[0];
    const dur = dentro.length * porItem;
    ocupar(livres, ini, dur);
    blocos.push({ inicio: ini, fim: ini + dur, tipo: 'bloco', titulo: TITULO_BLOCO[u.chave], dica: DICA_BLOCO[u.chave], itens: dentro });
    if (resto.length) {
      unidades.push({ ...u, itens: resto, pontos: resto[0].pontos + (u.chave === 'resposta' ? 1000 : 0) });
      unidades.sort((a, b) => b.pontos - a.pontos);
    }
  }

  for (const [a, b] of ocupados) {
    if (b <= inicio || a >= fimDia) continue;
    const ehAlmoco = a === almoco.inicio && b === almoco.fim;
    const c = ehAlmoco ? null : compromissos.find((x) => x.inicio === a && x.fim === b);
    blocos.push({ inicio: Math.max(a, inicio), fim: Math.min(b, fimDia), tipo: ehAlmoco ? 'almoco' : 'agenda', titulo: ehAlmoco ? 'Almoço' : (c?.titulo || 'Compromisso'), itens: [] });
  }
  blocos.sort((a, b) => a.inicio - b.inicio || a.fim - b.fim);
  const livresMin = livres.reduce((s, [x, y]) => s + (y - x), 0);
  return { blocos: blocos.map((b) => ({ ...b, inicioHm: fmt(b.inicio), fimHm: fmt(b.fim) })), naoCoube, livresMin };
}

// ── Ações ────────────────────────────────────────────────────────────────

/** Sessão "como se fosse" o gerente escolhido (a gestão pode planejar para alguém). */
function sessaoAlvo(sessao, gerente) {
  if (sessao.nivel === 'csm') return { sessao, gerente: sessao.csm };
  if (gerente) return { sessao: { nivel: 'csm', csm: gerente, nome: gerente }, gerente };
  return { sessao, gerente: null };
}

export async function eventosDaAgenda(chave, data) {
  const tok = await obterTokenAgenda(chave).catch(() => null);
  if (!tok) return { conectada: false, eventos: [] };
  try {
    const access = await renovarAccessToken(tok.refreshToken);
    const ini = meiaNoite(data);
    const itens = await listarEventos(access, ini, ini + DIA_MS);
    const eventos = itens
      .filter((e) => e.status !== 'cancelled' && e.start?.dateTime && e.transparency !== 'transparent')
      .filter((e) => !(e.attendees || []).some((a) => a.self && a.responseStatus === 'declined'))
      .map((e) => {
        const a = Math.max(0, Math.round((Date.parse(e.start.dateTime) - ini) / 60000));
        const b = Math.min(24 * 60, Math.round((Date.parse(e.end?.dateTime || e.start.dateTime) - ini) / 60000));
        return { inicio: fmt(a), fim: fmt(b), titulo: primeiraLinha(e.summary || 'Compromisso', 80), daAgenda: true };
      })
      .filter((e) => e.fim > e.inicio);
    return { conectada: true, eventos };
  } catch (e) {
    console.error('[planejar-dia] agenda:', e?.message || e);
    return { conectada: true, eventos: [], erro: 'Não foi possível ler a sua agenda agora. Informe as reuniões à mão ou conecte de novo.' };
  }
}

async function opcoes(req, res, sessao) {
  const data = isoValido(req.query?.data) ? req.query.data : partesBrasilia(Date.now()).iso;
  let gerentes = [];
  if (sessao.nivel === 'gestao') {
    const [a, b] = await Promise.all([casosAbertosCancelamento(sessao), casosAbertosAcompanhamento(sessao)]);
    gerentes = [...new Set([...a, ...b].map((c) => c.gerente).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'pt-BR'));
  }
  const agenda = await eventosDaAgenda(sessao.nome, data);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ nivel: sessao.nivel, nome: sessao.nome, csm: sessao.csm || null, gerentes, agenda, data });
}

export function lerHorario(v, padrao) {
  const n = hm(v);
  return n == null ? padrao : n;
}

async function planejar(req, res, sessao) {
  const corpo = await lerCorpo(req);
  const hoje = partesBrasilia(Date.now()).iso;
  const data = isoValido(corpo.data) ? corpo.data : hoje;
  if (data < hoje) return erro(res, 400, 'data', 'Escolha hoje ou um dia à frente.');
  const inicioDia = lerHorario(corpo.inicioDia, 8 * 60);
  const fimDia = lerHorario(corpo.fimDia, 18 * 60);
  const almoco = { inicio: lerHorario(corpo.almoco?.inicio, 12 * 60), fim: lerHorario(corpo.almoco?.fim, 13 * 60 + 30) };
  if (fimDia - inicioDia < 60) return erro(res, 400, 'horario', 'O expediente precisa ter pelo menos 1 hora.');
  if (almoco.fim < almoco.inicio) return erro(res, 400, 'almoco', 'O fim do almoço precisa ser depois do início.');
  const compromissos = (Array.isArray(corpo.compromissos) ? corpo.compromissos : []).slice(0, 30)
    .map((c) => ({ inicio: hm(c?.inicio), fim: hm(c?.fim), titulo: primeiraLinha(c?.titulo || 'Compromisso', 80) }))
    .filter((c) => c.inicio != null && c.fim != null && c.fim > c.inicio);
  const pendentes = new Set((Array.isArray(corpo.pendentes) ? corpo.pendentes : []).slice(0, 300).map(String));

  const alvo = sessaoAlvo(sessao, sessao.nivel === 'gestao' ? String(corpo.gerente || '').slice(0, 80) : null);
  if (sessao.nivel === 'gestao' && !alvo.gerente) return erro(res, 400, 'gerente', 'Escolha para qual gerente é o plano.');
  const agora = Date.now();
  const [canc, acomp] = await Promise.all([casosAbertosCancelamento(alvo.sessao, agora), casosAbertosAcompanhamento(alvo.sessao, agora)]);
  const ctx = { data, pendentes };
  const doGerente = (c) => !alvo.gerente || (c.gerente && pertenceAoCsm(c.gerente, alvo.gerente));

  const itens = [];
  const feitosHoje = [];
  const futuros = [];
  for (const [lista, fn] of [[canc, itemCancelamento], [acomp, itemAcompanhamento]]) {
    for (const c of lista.filter(doGerente)) {
      const it = fn(c, ctx);
      if (!it.minutos) it.minutos = MIN[it.tipo] || 10;
      if (data === hoje && feitoNoDia(c, ctx) && !it.procurou) { feitosHoje.push(it); continue; }
      // Retorno marcado para outro dia: fica de fora, a não ser que o cliente tenha procurado.
      if (it.futuro && !it.procurou && !it.pendente) { futuros.push(it); continue; }
      itens.push(it);
    }
  }

  const agoraMin = data === hoje ? Math.round((agora - meiaNoite(data)) / 60000) : null;
  const plano = montarPlano(itens, { inicioDia, fimDia, almoco, compromissos, agoraMin });
  const agendados = plano.blocos.reduce((s, b) => s + b.itens.length, 0);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    data, gerente: alvo.gerente, geradoEm: agora,
    blocos: plano.blocos,
    naoCoube: plano.naoCoube,
    feitosHoje,
    retornosFuturos: futuros.length,
    resumo: { candidatos: itens.length, agendados, naoCoube: plano.naoCoube.length, livresMin: plano.livresMin, feitosHoje: feitosHoje.length },
  });
}

async function conectarAgenda(res, sessao) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.setHeader('Location', urlAutorizacaoGoogle('agenda', sessao.nome));
  } catch (e) {
    if (e instanceof ErroConfigGoogle) return erro(res, 500, 'google_nao_configurado', 'Integração com o Google ainda não foi configurada.');
    throw e;
  }
  return res.status(302).end();
}

export async function tratarPlanejarDia(req, res, sessao, acao) {
  if (!NIVEIS.has(sessao.nivel)) return erro(res, 403, 'nivel_nao_permitido', 'Sem acesso ao planejamento do dia.');
  if (sessao.nivel === 'csm' && !sessao.csm) return erro(res, 403, 'nivel_nao_permitido', 'Perfil sem carteira definida.');
  try {
    if (acao === 'planejar-opcoes' && req.method === 'GET') return await opcoes(req, res, sessao);
    if (acao === 'conectar-agenda-planejar' && req.method === 'GET') return await conectarAgenda(res, sessao);
    if (acao === 'planejar-dia' && req.method === 'POST') return await planejar(req, res, sessao);
    return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido.');
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo', e.message);
    throw e;
  }
}

export const _interno = { montarPlano, itemCancelamento, itemAcompanhamento, intervalosLivres, hm, fmt };
