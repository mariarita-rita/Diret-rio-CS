// Notificações dos painéis de Cancelamentos e de Acompanhamento (o sino).
//
// Não há tabela de notificações: os eventos saem dos comentários recentes dos
// cards (rotina do Londrisoft OS, análise da IA, resposta do cliente ao link de
// confirmação, registros de outras pessoas no painel) e da criação dos cards.
// O "lido" fica no navegador de cada pessoa (localStorage), pelo id do evento.
//
// Custo: só os cards que mudaram nos últimos JANELA_DIAS dias, no máximo
// MAX_CARDS, uma chamada de comentários cada; o resultado fica em cache por
// CACHE_MS na instância (vale para todo mundo, a permissão é filtrada depois).

import { comentariosRecentes } from './clickup.js';

export const JANELA_DIAS = 7;
const MAX_CARDS = 30;
const CACHE_MS = 3 * 60 * 1000;
const DIA_MS = 86400000;
const cache = new Map();

const curto = (t, n = 160) => {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const semMarkdown = (t) => String(t || '').replace(/\*\*/g, '').replace(/^_|_$/g, '');

/** Primeira linha útil de uma seção ("Nome: texto") num comentário da IA. */
function secao(txt, nomes) {
  const linhas = String(txt).split('\n');
  for (const nome of nomes) {
    const i = linhas.findIndex((l) => new RegExp(`^[\\s\\-*•#]*\\**\\s*${nome}`, 'i').test(l));
    if (i < 0) continue;
    const resto = linhas[i].replace(/^[^:]*:\s*\**\s*/, '').trim();
    if (resto) return resto;
    const prox = linhas.slice(i + 1).find((l) => l.trim());
    if (prox) return prox.replace(/^[\s\-*•]+/, '');
  }
  return '';
}

/**
 * Um comentário vira evento (ou nada). `quemSou` = nome da sessão, para não
 * notificar a pessoa do que ela mesma fez no painel.
 */
export function eventoDoComentario(c, quemSou) {
  const txt = String(c.comment_text || '');
  const data = Number(c.date) || 0;
  const base = { id: `c${c.id}`, data };
  if (/^\s*\[Londrisoft OS\]/i.test(txt)) {
    const linhas = txt.split('\n').filter((l) => /^\s*(?:[-•]\s*)?\d{4}-\d{2}-\d{2}/.test(l));
    const cliente = linhas.filter((l) => /\|\s*Cliente:/i.test(l));
    const ult = (cliente.length ? cliente : linhas).slice(-1)[0] || '';
    const resumo = ult.split('|').slice(3).join('|').trim();
    const semResposta = /\|\s*Cliente:/i.test(linhas.slice(-1)[0] || '');
    return cliente.length
      ? { ...base, tipo: 'cliente', titulo: semResposta ? 'Cliente procurou e está sem resposta' : 'Cliente entrou em contato', texto: curto(resumo), aba: 'acompanhamento' }
      : { ...base, tipo: 'os', titulo: `Novo registro no Londrisoft OS${linhas.length > 1 ? ` (${linhas.length} interações)` : ''}`, texto: curto(resumo), aba: 'acompanhamento' };
  }
  if (/^\s*\[Análise IA/i.test(txt)) {
    const t = secao(txt, ['Urgência', 'Por que está em risco', 'Sugestão de próximo passo', 'Pontos de atenção', 'Resumo do cliente']);
    return { ...base, tipo: 'ia', titulo: 'Nova análise da IA', texto: curto(t), aba: 'acompanhamento' };
  }
  if (/Cancelamento confirmado pelo cliente/i.test(txt)) {
    const quem = (txt.match(/Quem confirmou:\s*([^\n]+)/) || [])[1] || '';
    return { ...base, tipo: 'confirmado', titulo: 'Cliente confirmou o cancelamento pelo link', texto: curto(quem), aba: 'desfecho' };
  }
  if (/O cliente pediu correção/i.test(txt)) {
    const pedido = (txt.match(/\n>\s*([^\n]+)/) || [])[1] || '';
    return { ...base, tipo: 'correcao', titulo: 'Cliente pediu correção no link de confirmação', texto: curto(pedido), aba: 'acompanhamento' };
  }
  const painel = txt.match(/^([^\n]{1,80}?) \(painel\)(:?)\s*([\s\S]*)$/);
  if (painel) {
    const autor = painel[1].trim();
    if (quemSou && autor.toLowerCase() === String(quemSou).toLowerCase()) return null;
    const resto = painel[3];
    if (/^enviou atualização no Slack/i.test(resto)) return { ...base, tipo: 'painel', titulo: `${autor} enviou atualização no Slack`, texto: curto(resto.replace(/^enviou atualização no Slack[^:]*:\s*/i, '').split('\n')[0]), aba: 'acompanhamento' };
    if (/^moveu /i.test(resto)) return { ...base, tipo: 'painel', titulo: `${autor} mudou a etapa`, texto: curto(resto.replace(/^moveu (o caso|o acompanhamento)?\s*/i, '')), aba: 'acompanhamento' };
    return { ...base, tipo: 'painel', titulo: `Registro de ${autor}`, texto: curto(semMarkdown(resto)), aba: 'acompanhamento' };
  }
  // Comentário escrito direto no ClickUp por alguém.
  const autor = c.user?.username || '';
  if (quemSou && autor && autor.toLowerCase() === String(quemSou).toLowerCase()) return null;
  return { ...base, tipo: 'comentario', titulo: autor ? `Comentário de ${autor}` : 'Comentário no card', texto: curto(semMarkdown(txt)), aba: 'acompanhamento' };
}

/**
 * Eventos dos casos (já projetados pelo painel). Cada caso precisa de
 * { id, razao, gerente, criadoEm, atualizadoEm, encerrado? }.
 * `chave` separa o cache de cada painel.
 */
export async function eventosDosCasos(chave, casos, { agora = Date.now(), quemSou = '', criacao } = {}) {
  const limite = agora - JANELA_DIAS * DIA_MS;
  let brutos = cache.get(chave);
  if (!brutos || agora - brutos.em > CACHE_MS) {
    const recentes = casos.filter((c) => (c.atualizadoEm || 0) >= limite)
      .sort((a, b) => (b.atualizadoEm || 0) - (a.atualizadoEm || 0)).slice(0, MAX_CARDS);
    const porCaso = {};
    for (let i = 0; i < recentes.length; i += 5) {
      await Promise.all(recentes.slice(i, i + 5).map(async (c) => {
        porCaso[c.id] = (await comentariosRecentes(c.id).catch(() => [])).filter((x) => Number(x.date) >= limite);
      }));
    }
    brutos = { em: agora, porCaso };
    cache.set(chave, brutos);
  }
  const eventos = [];
  for (const c of casos) {
    const ctx = { casoId: c.id, razao: c.razao || c.nome, gerente: c.gerente || null };
    for (const com of brutos.porCaso[c.id] || []) {
      const e = eventoDoComentario(com, quemSou);
      if (e) eventos.push({ ...e, ...ctx });
    }
    if ((c.criadoEm || 0) >= limite && criacao) {
      const e = criacao(c);
      if (e) eventos.push({ id: `n${c.id}`, data: c.criadoEm, aba: 'acompanhamento', ...e, ...ctx });
    }
  }
  return eventos.sort((a, b) => b.data - a.data).slice(0, 80);
}

export const _interno = { eventoDoComentario, secao };
