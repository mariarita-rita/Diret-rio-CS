// Mensagens AUTOMÁTICAS do kickoff por WhatsApp (uTalk), para o projeto novo da trilha padrão.
//
// O que faz (tudo derivado do estado do projeto, sem agenda própria):
//   1. projeto criado               -> "boasvindas" com o link da agenda do ISM;
//   2. 2º dia útil sem agendar      -> "lembrete1";  4º dia útil -> "lembrete3" (2 dias úteis depois do lembrete1);
//   3. kickoff marcado "não compareceu" -> "faltou" com o link da agenda;
//   4. cliente segue sem agendar    -> lembrete (Atividade CSQ) para o ISM cobrar: 1 dia útil depois da última
//      mensagem automática (do "faltou" ou do "lembrete3").
// Cada envio é gravado em `estado.kickoff.mensagens` (por: "Automático"), o que impede repetir e mantém o botão manual
// do Hub coerente. Só sai em dia útil, entre 8h e 18h (horário de São Paulo); o que sobrar espera a rotina da manhã.
//
// SEGURANÇA: só envia de verdade com KICKOFF_AUTO=on na Vercel. Sem isso tudo é simulação (devolve o plano, não manda
// nada, não grava nada). Projeto individual sai da automação com `estado.kickoff.auto = false` (kickoff-hub op "auto").
//
// Os textos são os mesmos de implantacoes-mensagens.js (front). Se um mudar, mude o outro.

import {
  listarImplantacoes, listarReservas, obterTask, parseWaipeState, stringifyWaipeState, atualizarTask, criarComentario,
  criarAtividadeCsq, diasUteisEntre, ISM_OPCOES,
} from './clickup.js';
import { garantirFeriados } from './feriados.js';
import { ehFeriado } from './calendario.js';
import { etapaDoKickoff, sanearKickoff } from './implantacoes-hub.js';
import { telefoneParaE164, garantirContato, garantirConversa, enviarMensagem, ErroUmbler, ErroConfigUmbler } from './umbler.js';

const ISM_PADRAO_ID = 48933858; // Erica
/** Link de agendamento de cada ISM (igual a LINK_AGENDA_ISM em implantacoes-projeto.js). Quem não tem link não recebe automático. */
const LINK_AGENDA_ISM = { 48933858: 'https://calendar.app.google/z99QeykCu81KCLsj7' };
const ORCAMENTO_MS = 8000; // a função serverless é curta: o que não couber fica para a próxima rodada
const DIAS_LEMBRETE1 = 2, DIAS_ENTRE_LEMBRETES = 2, DIAS_LEMBRETE_ISM = 1;
const HORA_INI = 8, HORA_FIM = 18;

const MODELOS = {
  boasvindas: { titulo: 'Boas-vindas e convite para o kickoff', texto:
`Olá, {contato}! Aqui é {ism}, da Londrisoft. 😊
Vou acompanhar a implantação de {cliente} do começo ao fim.

Para começar, vamos fazer uma reunião rápida de {duracao}, para eu conhecer a operação de vocês e já montarmos juntos o cronograma.

Escolha o melhor horário por aqui: {link_agenda}
Se preferir, posso falar agora mesmo. É só me avisar!

Qualquer dúvida, pode responder esta mensagem.` },
  lembrete1: { titulo: 'Lembrete do kickoff', texto:
`Oi, {contato}! Passando só para lembrar do nosso primeiro encontro da implantação. Ele é rápido e já destrava todas as próximas etapas.
Quando puder, escolha um horário: {link_agenda}` },
  lembrete3: { titulo: 'Segundo lembrete do kickoff', texto:
`Oi, {contato}! Ainda não conseguimos marcar nossa reunião inicial. Tem algum período que fica melhor para você, manhã ou tarde? Me diga e eu encaixo na minha agenda.
Se preferir escolher direto: {link_agenda}` },
  faltou: { titulo: 'Cliente não compareceu ao kickoff', texto:
`Oi, {contato}! Senti sua falta no nosso encontro {quando}. Sem problema, acontece! Vamos remarcar? {link_agenda}` },
};

const primeiroNome = (s) => String(s || '').trim().split(/\s+/)[0] || '';
/** "Cliente Novo - X" / "Migração Nuvem - X" -> "X" (o nome interno do projeto não vai para o cliente). */
const nomeCliente = (s) => { const b = String(s || '').trim(); return b.replace(/^(cliente novo|migra[çc][ãa]o[^-–—:]*)\s*[-–—:]\s*/i, '').trim() || b; };
const diaSP = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const horaSP = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
const dataBR = (ms) => new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });

/** Dia útil (sem fim de semana nem feriado/recesso cadastrado) e dentro do expediente, no horário de São Paulo. */
export function dentroDoExpediente(agora) {
  const dia = diaSP(agora), dow = new Date(`${dia}T12:00:00Z`).getUTCDay();
  if (dow === 0 || dow === 6 || ehFeriado(dia)) return false;
  const hora = Number(new Date(agora).toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false })) % 24;
  return hora >= HORA_INI && hora < HORA_FIM;
}

/**
 * O que fazer agora com UM projeto em processo de kickoff. Função pura (testada à parte).
 * `kickoff` = estado saneado; `etapa` = etapaDoKickoff (com `faltou` e `faltouEm`).
 * Devolve { tipo: 'enviar', chave, motivo } | { tipo: 'lembrete_ism', chave, motivo } | null.
 */
export function decidirKickoffAuto({ kickoff, etapa, agora }) {
  if (!kickoff || kickoff.auto === false || !etapa || etapa.etapa !== 'a_agendar') return null;
  const msgs = kickoff.mensagens || [];
  const ultima = (chave, desde = 0) => msgs.filter((m) => m.chave === chave && m.em >= desde).sort((a, b) => b.em - a.em)[0] || null;
  const temLembrete = (chave, desde = 0) => (kickoff.lembretes || []).some((l) => l.chave === chave && l.em >= desde);

  if (etapa.faltou) {
    const desde = etapa.faltouEm || 0;
    const env = ultima('faltou', desde);
    if (!env) return { tipo: 'enviar', chave: 'faltou', motivo: 'Cliente não compareceu ao kickoff' };
    if (!temLembrete('reagendar', desde) && diasUteisEntre(env.em, agora) >= DIAS_LEMBRETE_ISM) {
      return { tipo: 'lembrete_ism', chave: 'reagendar', motivo: 'O cliente não reagendou depois da mensagem automática' };
    }
    return null;
  }
  const b = ultima('boasvindas');
  if (!b) return { tipo: 'enviar', chave: 'boasvindas', motivo: 'Projeto novo sem boas-vindas' };
  const l1 = ultima('lembrete1');
  if (!l1) return diasUteisEntre(b.em, agora) >= DIAS_LEMBRETE1 ? { tipo: 'enviar', chave: 'lembrete1', motivo: 'Sem agendar há 2 dias úteis' } : null;
  const l3 = ultima('lembrete3');
  if (!l3) return diasUteisEntre(l1.em, agora) >= DIAS_ENTRE_LEMBRETES ? { tipo: 'enviar', chave: 'lembrete3', motivo: 'Sem agendar há 4 dias úteis' } : null;
  if (!temLembrete('agendar') && diasUteisEntre(l3.em, agora) >= DIAS_LEMBRETE_ISM) {
    return { tipo: 'lembrete_ism', chave: 'agendar', motivo: 'O cliente não agendou depois dos dois lembretes automáticos' };
  }
  return null;
}

/** Quem conduz o projeto: ISM gravado na task, depois no estado, senão a Erica. */
function ismDoProjeto(t, estado) {
  const ids = new Set(ISM_OPCOES.map((o) => o.id));
  const doAssignee = (t.assignees || []).map((a) => Number(a.id)).filter((id) => ids.has(id));
  const doEstado = (Array.isArray(estado.ismIds) ? estado.ismIds : []).map(Number).filter((id) => ids.has(id));
  const id = doAssignee[0] || doEstado[0] || ISM_PADRAO_ID;
  return { id, nome: ISM_OPCOES.find((o) => o.id === id)?.nome || 'Erica Fernanda' };
}

function renderizar(chave, { estado, nomeTask, ism, link, etapa, agora }) {
  const quando = etapa && etapa.faltouEm
    ? (diaSP(etapa.faltouEm) === diaSP(agora) ? `de hoje às ${horaSP(etapa.faltouEm)}` : `do dia ${dataBR(etapa.faltouEm)} às ${horaSP(etapa.faltouEm)}`)
    : 'de hoje';
  const v = {
    cliente: nomeCliente(estado.cliente || nomeTask), contato: primeiroNome(estado.nomeContato), ism: ism.nome,
    duracao: '45 minutos', link_agenda: link, quando,
  };
  let t = MODELOS[chave].texto;
  if (!v.contato) t = t.replace(/, \{contato\}/g, '').replace(/\{contato\}/g, '');
  return t.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)).replace(/\n{3,}/g, '\n\n').trim();
}

const linhasAtividade = ({ projetoId, alvo }) => [`**Projeto:** ${projetoId}`, '**Tipo:** lembrete', `**Alvo:** ${alvo}`].join('\n\n');

/** Relê o projeto e grava o que mudou em `estado.kickoff` (mensagens enviadas / lembretes criados). */
async function gravarKickoff(taskId, mutar) {
  const t = await obterTask(taskId);
  if (!t) return;
  const estado = parseWaipeState(t.description);
  const kickoff = sanearKickoff(estado.kickoff);
  if (!kickoff) return;
  await atualizarTask(taskId, { markdown_description: stringifyWaipeState(t.description, { ...estado, kickoff: mutar(kickoff) }) });
}

/**
 * Roda a automação. `projetoId` limita a um projeto (gatilhos de criação e de "não compareceu"); sem ele varre todos.
 * `dryRun` (ou KICKOFF_AUTO diferente de "on") só devolve o plano.
 */
export async function rodarKickoffAuto({ projetoId = null, dryRun = false, agora = Date.now() } = {}) {
  const ligado = process.env.KICKOFF_AUTO === 'on';
  const simular = dryRun || !ligado;
  await garantirFeriados();
  const reservas = await listarReservas();
  let tasks;
  if (projetoId) { const t = await obterTask(projetoId); tasks = t ? [t] : []; } else tasks = await listarImplantacoes();
  const noExpediente = dentroDoExpediente(agora);
  const saida = { ligado, simulacao: simular, noExpediente, plano: [], aguardando: [], enviadas: [], lembretes: [], pulados: [], erros: [], incompleto: false };
  const inicio = Date.now();

  for (const t of tasks) {
    if (t.parent) continue;
    const estado = parseWaipeState(t.description);
    const kickoff = sanearKickoff(estado.kickoff);
    if (!kickoff) continue;
    const cliente = nomeCliente(estado.cliente || t.name);
    const encerrado = String(t.status?.status || '').toLowerCase() === 'concluído' || ['entregue', 'cancelado'].includes(estado.faseProjetoManual) || estado.unificadoCom;
    if (encerrado) continue;
    if (kickoff.auto === false) { saida.pulados.push({ id: t.id, cliente, motivo: 'automação desligada neste projeto' }); continue; }
    if (estado.grupo && estado.grupo.principal !== true) continue; // unidade de grupo: o kickoff é do principal

    const etapa = etapaDoKickoff(t.id, reservas);
    const decisao = decidirKickoffAuto({ kickoff, etapa, agora });
    if (!decisao) continue;

    const ism = ismDoProjeto(t, estado);
    const base = { id: t.id, cliente, ism: ism.nome, chave: decisao.chave, tipo: decisao.tipo, motivo: decisao.motivo };

    if (decisao.tipo === 'lembrete_ism') {
      saida.plano.push(base);
      if (simular) continue;
      try {
        const hoje = diaSP(agora);
        await criarAtividadeCsq({
          name: `Lembrete: ${t.name}`.slice(0, 200), assignees: [ism.id], due_date: Date.parse(`${hoje}T12:00:00-03:00`), due_date_time: true,
          markdown_description: linhasAtividade({ projetoId: t.id, alvo: `${ism.nome} — Cobrar o agendamento do kickoff: ${decisao.motivo}.` }),
        });
        await gravarKickoff(t.id, (k) => ({ ...k, lembretes: [...(k.lembretes || []), { chave: decisao.chave, em: agora }].slice(-10) }));
        saida.lembretes.push({ id: t.id, cliente, chave: decisao.chave });
      } catch (e) { saida.erros.push({ id: t.id, cliente, erro: String(e?.message || e).slice(0, 160) }); }
      continue;
    }

    // enviar mensagem
    const link = LINK_AGENDA_ISM[ism.id] || '';
    const celular = telefoneParaE164(estado.telefone);
    if (!link) { saida.pulados.push({ ...base, motivo: `${ism.nome} não tem link de agenda cadastrado` }); continue; }
    if (!celular) { saida.pulados.push({ ...base, motivo: 'projeto sem telefone válido do cliente' }); continue; }
    const mensagem = renderizar(decisao.chave, { estado, nomeTask: t.name, ism, link, etapa, agora });
    saida.plano.push({ ...base, mensagem });
    if (!noExpediente) { saida.aguardando.push({ id: t.id, cliente, chave: decisao.chave }); continue; }
    if (simular) continue;
    if (Date.now() - inicio > ORCAMENTO_MS) { saida.incompleto = true; continue; }
    try {
      const contactId = await garantirContato(celular, String(estado.nomeContato || '').trim() || t.name);
      const conversa = contactId ? await garantirConversa(contactId) : null;
      if (!conversa) throw new Error('uTalk não devolveu a conversa');
      await enviarMensagem(conversa.id, mensagem);
    } catch (e) {
      if (e instanceof ErroConfigUmbler) { saida.erros.push({ erro: 'uTalk não configurado' }); break; }
      saida.erros.push({ id: t.id, cliente, erro: e instanceof ErroUmbler ? `uTalk respondeu ${e.status}` : String(e?.message || e).slice(0, 160) });
      continue;
    }
    try {
      await gravarKickoff(t.id, (k) => ({ ...k, mensagens: [...k.mensagens, { chave: decisao.chave, em: agora, por: 'Automático' }].slice(-40) }));
      await criarComentario(t.id, `📲 Mensagem enviada automaticamente ao cliente pelo WhatsApp: ${MODELOS[decisao.chave].titulo}.`).catch(() => {});
    } catch (e) { saida.erros.push({ id: t.id, cliente, erro: `enviada, mas não gravou o registro: ${String(e?.message || e).slice(0, 120)}` }); }
    saida.enviadas.push({ id: t.id, cliente, chave: decisao.chave });
  }
  return saida;
}

/** Gatilho de evento (projeto criado, kickoff "não compareceu"): nunca derruba a ação de quem chamou. */
export async function dispararKickoffAuto(projetoId) {
  try {
    if (process.env.KICKOFF_AUTO !== 'on' || !projetoId) return null;
    return await rodarKickoffAuto({ projetoId });
  } catch (e) {
    console.error('[kickoff-auto] falha no gatilho:', e?.status || e?.name || e?.message);
    return null;
  }
}
