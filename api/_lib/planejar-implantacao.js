// "Planejar meu dia" do ISM (painel de Implantações): transforma o que está aberto nos projetos em atividades
// priorizadas e encaixa no expediente, em volta das reuniões do dia. Mesma mecânica do planejamento de Cancelamentos
// e Acompanhamento (planejar-dia.js: encaixe, blocos de contato, almoço, fechamento); aqui só mudam as atividades.
//
// O processo que o plano acompanha: o ISM faz tudo, do começo ao fim. Primeiro o kickoff (agendar, cobrar quem não
// respondeu), depois o cronograma (planejar, publicar, responder ajuste, cobrar a confirmação) e então as configurações
// internas que antecedem cada treinamento. Contas determinísticas, sem IA: dá para explicar cada posição no plano.
//
// GRUPO DE CNPJs (ex.: IN SOLO, 8 unidades): é UMA demanda por grupo no plano, mas o trabalho interno é maior. O prazo
// de agendar kickoff e mandar mensagem conta como o de qualquer projeto; já as configurações (e o planejamento do
// cronograma) têm o tempo estimado multiplicado pelo tamanho do grupo (ver FATOR_*), e as atividades longas são
// quebradas em blocos de até 90 minutos para caberem entre as reuniões.
//
// Funções puras (sem rede): `itensDoPlano`. A leitura dos projetos e da agenda fica em implantacoes-hub.js.

import { primeiraLinha } from './planejar-dia.js';

const DIA_MS = 86400000;
export const BLOCO_MAX_MIN = 90; // atividade interna mais longa que isso é partida em blocos
export const CONFIG_BASE_MIN = 60;
export const CRONOGRAMA_BASE_MIN = 30;

const URGENCIA_PONTOS = { urgente: 30, alta: 20, normal: 0, baixa: -5 };

const ate15 = (m) => Math.max(15, Math.ceil(m / 15) * 15);
const fatorGrupo = (n, passo, teto) => (n > 1 ? Math.min(teto, 1 + passo * (n - 1)) : 1);
/** Configuração interna: 60 min × fator (grupo de 8 CNPJs ≈ 3h30). */
export const fatorConfig = (n) => fatorGrupo(n, 0.35, 4);
/** Planejar o cronograma: um pouco mais de trabalho por unidade (grupo de 8 ≈ 1h15). */
export const fatorCronograma = (n) => fatorGrupo(n, 0.2, 2.5);

const dd = (ms) => new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
const isoDe = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const diasCorridos = (ms, agora) => Math.max(0, Math.floor((agora - ms) / DIA_MS));
const hmMin = (min) => { const h = Math.floor(min / 60), m = min % 60; return h ? `${h}h${m ? String(m).padStart(2, '0') : ''}` : `${m} min`; };
const atrasoTxt = (n) => (n > 0 ? ` há ${n === 1 ? '1 dia útil' : `${n} dias úteis`}` : ' hoje');
const diasEntreIso = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DIA_MS);

/** Parte uma atividade interna longa em blocos de até BLOCO_MAX_MIN (ids e títulos próprios, mesma prioridade). */
function partir(it) {
  if (it.tipo !== 'tarefa' || it.minutos <= BLOCO_MAX_MIN) return [it];
  const n = Math.ceil(it.minutos / BLOCO_MAX_MIN);
  const cada = ate15(Math.ceil(it.minutos / n));
  return Array.from({ length: n }, (_, k) => ({
    ...it, id: `${it.id}:p${k + 1}`, minutos: cada, acao: `${it.acao} (parte ${k + 1} de ${n})`,
    pontos: it.pontos - k, // as partes seguem em ordem
  }));
}

/**
 * Atividades do ISM `ismId` para o dia `data` (AAAA-MM-DD), a partir dos cards do quadro (um por demanda: o grupo de
 * CNPJs já vem como UM card) e dos eventos do sino (parado, reunião sem comparecimento).
 * `pendentes`: ids que ficaram do plano anterior (ganham prioridade).
 * `concluidos`: partes ("parte 2 de 3") de atividades longas que o ISM já marcou como feitas em outro dia: não voltam.
 */
export function itensDoPlano({ cards, eventos = [], ismId, data, agora = Date.now(), pendentes = new Set(), concluidos = new Set(), ismPadraoId = null }) {
  const itens = [];
  const porProjeto = new Map();
  const ehPendente = (id) => pendentes.has(id) || [...pendentes].some((p) => p.startsWith(`${id}:p`));
  const doIsm = (c) => (c.ismIds || []).map(Number).includes(Number(ismId)) || (!(c.ismIds || []).length && Number(ismId) === Number(ismPadraoId));

  for (const c of cards) {
    if (!doIsm(c)) continue;
    if (['entregue', 'cancelado'].includes(c.fase)) continue;
    const g = c.grupo && c.grupo.total > 1 ? c.grupo : null;
    const nGrupo = g ? g.total : 1;
    const razao = `${c.cliente}${g ? ` · grupo de ${g.total} CNPJs` : ''}`;
    const slaAtrasado = c.sla && c.sla.status === 'atrasado';
    const bonus = (URGENCIA_PONTOS[c.urgencia] ?? 0) + (slaAtrasado ? 20 : 0);
    const motivosProjeto = [];
    if (c.urgencia === 'urgente' || c.urgencia === 'alta') motivosProjeto.push(c.urgencia === 'urgente' ? 'Urgência: urgente' : 'Urgência: alta');
    // Kickoff a agendar já mostra o próprio prazo estourado; não repete o do card.
    if (slaAtrasado && !(c.kickoff && c.kickoff.etapa === 'a_agendar')) motivosProjeto.push(`SLA estourado${atrasoTxt(Math.abs(c.sla.diasUteisRestantes))}`);

    const novo = (chave, campos) => {
      const id = `implantacoes:${c.id}:${chave}`;
      const it = {
        id, casoId: c.id, painel: 'implantacoes', razao, grupoTotal: nGrupo, minutos: 10, motivos: [], ...campos,
        pontos: (campos.pontos ?? 30) + bonus,
      };
      it.motivos = [...(campos.motivos || []), ...motivosProjeto];
      if (ehPendente(id)) { it.pontos += 25; it.motivos.unshift('Ficou do plano anterior'); it.pendente = true; }
      (porProjeto.get(c.id) || porProjeto.set(c.id, []).get(c.id)).push(it);
      itens.push(...partir(it).filter((p) => !(/:p\d+$/.test(p.id) && concluidos.has(p.id))));
      return it;
    };

    // 1) cliente esperando resposta no WhatsApp
    if (c.temMensagemNova) novo('resposta', { tipo: 'resposta', acao: 'Responder o cliente (WhatsApp)', pontos: 50, minutos: 10, motivos: ['Cliente respondeu e está sem resposta'] });

    // 2) kickoff
    const k = c.kickoff;
    if (k && k.etapa === 'a_agendar') {
      const dias = k.iniciadoEm ? diasCorridos(k.iniciadoEm, agora) : 0;
      const acao = k.faltou ? 'Reagendar o kickoff (o cliente não compareceu)'
        : dias >= 2 ? `Cobrar o agendamento do kickoff (sem agendar há ${dias} dias)` : 'Oferecer horários ou o link da agenda para o kickoff';
      const motivos = k.sla ? [k.sla.status === 'atrasado' ? `Prazo para agendar estourou${atrasoTxt(Math.abs(k.sla.diasUteisRestantes))}` : `Agendar até ${dd(k.sla.limiteMs)}`] : [];
      novo('kickoff', { tipo: 'contato', painel: 'implantacoes-kickoff', acao, pontos: 55 + (k.sla && k.sla.status === 'atrasado' ? 30 : 0) + (k.faltou ? 10 : 0), motivos });
    } else if (k && k.etapa === 'realizado' && !c.cronograma) {
      const min = ate15(CRONOGRAMA_BASE_MIN * fatorCronograma(nGrupo));
      novo('planejar', {
        tipo: 'tarefa', acao: 'Planejar o cronograma com a transcrição do kickoff', minutos: min,
        pontos: 70 + (k.realizadoEm ? Math.min(20, 5 * diasCorridos(k.realizadoEm, agora)) : 0),
        motivos: ['Kickoff realizado, cliente espera o cronograma'], detalhe: g ? `grupo de ${g.total} CNPJs: mais tempo que os ${CRONOGRAMA_BASE_MIN} min de um projeto comum` : null,
      });
    }

    // 2b) análises do time técnico: entregar o resultado ao cliente e responder interação pendente
    for (const a of c.analises || []) {
      const parado = a.atualizadaEm ? diasCorridos(a.atualizadaEm, agora) : 0;
      const nomeCurto = primeiraLinha(String(a.nome || 'análise').replace(/^.* - /, ''), 70);
      const ref = a.jira ? ` (${a.jira})` : '';
      if (a.status === 'entregar') {
        novo(`analise:${a.id}`, {
          tipo: 'contato', acao: `Entregar ao cliente o resultado da análise: ${nomeCurto}`, minutos: 15,
          pontos: 60 + Math.min(20, 4 * parado), motivos: [`Análise aprovada${ref}: falta repassar ao cliente${parado ? ` (há ${parado} dia(s))` : ''}`],
        });
      } else if (a.status === 'interacao pendente') {
        novo(`analise:${a.id}`, {
          tipo: 'tarefa', acao: `Responder o time técnico na análise: ${nomeCurto}`, minutos: 15,
          pontos: 65 + Math.min(20, 4 * parado), motivos: [`O time técnico aguarda retorno${ref}${parado ? ` há ${parado} dia(s)` : ''}`],
        });
      }
    }

    // 3) cronograma
    const cr = c.cronograma;
    if (cr) {
      if (cr.status === 'rascunho') novo('rascunho', { tipo: 'tarefa', acao: 'Revisar e publicar o cronograma', minutos: 15, pontos: 55, motivos: ['Cronograma ainda é rascunho'] });
      if (cr.ajustesAbertos) novo('ajuste', { tipo: 'tarefa', acao: 'Responder o pedido de ajuste do cliente no cronograma', minutos: 15, pontos: 65 + (cr.pedidoAbertoEm ? Math.min(15, 3 * diasCorridos(cr.pedidoAbertoEm, agora)) : 0), motivos: ['Cliente pediu ajuste'], detalhe: primeiraLinha(cr.pedidoAbertoTexto, 100) });
      if (cr.status === 'publicado' && !cr.aceitoEm && cr.publicadoEm && diasCorridos(cr.publicadoEm, agora) >= 2) {
        novo('confirmar', { tipo: 'contato', painel: 'implantacoes-kickoff', acao: cr.abriuEm ? 'Cobrar a confirmação do cronograma' : 'Reenviar o link do cronograma (o cliente ainda não abriu)', pontos: 40, motivos: [`Cronograma enviado em ${dd(cr.publicadoEm)}, sem confirmação`] });
      }
      // configurações internas que antecedem os treinamentos
      const configs = (cr.configsAbertas || []).filter((cf) => cf.data && cf.data <= data);
      let cobrouDados = false;
      for (const cf of configs) {
        const atraso = Math.max(0, diasEntreIso(cf.data, data));
        const motivoPrazo = atraso ? `Prazo era ${dd(Date.parse(`${cf.data}T12:00:00-03:00`))}` : 'Prazo é hoje';
        if (cf.dependeDados && cr.dadosPendentes) {
          if (cobrouDados) continue;
          cobrouDados = true;
          novo('dados', { tipo: 'contato', painel: 'implantacoes-kickoff', acao: 'Cobrar tributação e certificado: a configuração depende deles', pontos: 50 + Math.min(25, 5 * atraso), motivos: [motivoPrazo + (cr.dataLimiteDados ? ` · dados até ${dd(Date.parse(`${cr.dataLimiteDados}T12:00:00-03:00`))}` : '')] });
          continue;
        }
        const n = cf.nUnidades > 0 ? cf.nUnidades : nGrupo;
        const min = ate15(CONFIG_BASE_MIN * fatorConfig(n));
        novo(`config:${cf.id}`, {
          tipo: 'tarefa', acao: `Configuração interna: ${primeiraLinha(cf.titulo, 70)}`, minutos: min, pontos: 55 + Math.min(25, 5 * atraso),
          motivos: [motivoPrazo, ...(n > 1 ? [`${n} CNPJs: configuração estimada em ${hmMin(min)}`] : [])],
          detalhe: n > 1 ? `Bloco único seria de ${hmMin(min)}; o plano quebra em partes de até ${hmMin(BLOCO_MAX_MIN)}` : null,
        });
      }
    }
  }

  // 4) sinais do sino: projeto parado e reunião sem comparecimento (só onde ainda não há atividade de contato)
  const cardPorId = new Map(cards.map((c) => [c.id, c]));
  for (const ev of eventos) {
    const c = cardPorId.get(ev.projetoId);
    if (!c || !doIsm(c) || ['entregue', 'cancelado'].includes(c.fase)) continue;
    const jaTem = (porProjeto.get(c.id) || []).some((i) => i.tipo === 'contato' || i.tipo === 'resposta');
    if (ev.tipo === 'nao_compareceu') {
      const id = `implantacoes:${c.id}:faltou:${ev.id}`;
      if (itens.some((i) => i.id === id)) continue;
      itens.push({ id, casoId: c.id, painel: 'implantacoes-kickoff', razao: c.cliente, grupoTotal: c.grupo?.total || 1, tipo: 'contato', minutos: 10, acao: 'Reagendar a reunião (o cliente não compareceu)', pontos: 45 + (URGENCIA_PONTOS[c.urgencia] ?? 0) + (pendentes.has(id) ? 25 : 0), motivos: [...(pendentes.has(id) ? ['Ficou do plano anterior'] : []), 'Marcada como não compareceu e sem nova data'] });
    } else if (ev.tipo === 'parado' && !jaTem) {
      const id = `implantacoes:${c.id}:parado`;
      if (itens.some((i) => i.id === id)) continue;
      itens.push({ id, casoId: c.id, painel: 'implantacoes', razao: c.cliente, grupoTotal: c.grupo?.total || 1, tipo: 'contato', minutos: 10, acao: 'Retomar o contato: o projeto está parado', pontos: 30 + (URGENCIA_PONTOS[c.urgencia] ?? 0) + (pendentes.has(id) ? 25 : 0), motivos: [...(pendentes.has(id) ? ['Ficou do plano anterior'] : []), ev.texto || 'Sem interação há dias'] });
    }
  }
  return itens;
}

export const _interno = { partir, ate15, hmMin };
