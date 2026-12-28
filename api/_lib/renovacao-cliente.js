// Página de renovação do CLIENTE (renovacao.html) e rotina do Waipe Flow.
//
// Público, por link assinado (sem sessão):
//   GET  /api/formulario-tributario?form=renovacao&t=<token>  -> o que o cliente vê
//   POST /api/formulario-tributario?form=renovacao
//        { t, acao: 'aceitar' }
//        { t, acao: 'propor', valor, comentario? }                  (motivo = preço)
//        { t, acao: 'recusar', motivo, comentario? }                (outros motivos)
//        { t, acao: 'diagnostico', quer }                           (pede o diagnóstico gratuito; não é resposta)
//        { t, acao: 'aceitar-contra' } | { t, acao: 'nao-renovar' } (resposta à contraproposta)
//        o=email no link/corpo -> conta como clique e aceite vindos do e-mail
//   GET  /api/formulario-tributario?form=renovacao-abertura&t=<token> -> imagem de 1px do e-mail
//
// Rotina do Waipe (chave de máquina no cabeçalho x-chave-renovacao, igual a
// RENOVACAO_CHAVE_WAIPE na Vercel):
//   GET  /api/formulario-tributario?form=renovacao-waipe&acao=aptos      -> até 10 Aptos no formato do Forms (A a W)
//   POST /api/formulario-tributario?form=renovacao-waipe&acao=resultado  { id, ok, mensagem? }
//   POST /api/formulario-tributario?form=renovacao-waipe&acao=lote       { mes, quantidade }
//
// O cliente só vê empresa, produtos e valores. Nunca o mínimo aceito, o
// gerente ou anotação interna.

import crypto from 'node:crypto';
import { erro, ipCliente, lerCorpo, texto, ErroCorpo } from './http.js';
import { registrarMencaoCancelamento } from './cancelamento.js';
import { formatar } from './renovacao-calculo.js';
import { mesPorExtenso, rotuloMes } from './renovacao-base.js';
import {
  ETAPA,
  ETAPAS_ACEITE,
  MOTIVOS,
  calculoDoCaso,
  carregarCaso,
  carregarLista,
  colunasForms,
  comComunicacao,
  configDoMes,
  contatosComWhats,
  gravarCaso,
  mandarWhats,
  meta,
  modelosMensagem,
  opcaoPorNome,
  verificarTokenRenovacao,
} from './renovacao-nucleo.js';
import { gravarCampo } from './clickup.js';
import { dispararLote } from './renovacao-painel.js';

const { brl, r2 } = formatar;

// ── Limite por IP ────────────────────────────────────────────────────────

const acessos = new Map();
function estourou(ip, max, janelaMs) {
  const agora = Date.now();
  if (acessos.size > 5000) acessos.clear();
  const chave = `${max}:${ip}`;
  const r = acessos.get(chave);
  if (!r || agora - r.inicio > janelaMs) {
    acessos.set(chave, { inicio: agora, total: 1 });
    return false;
  }
  r.total++;
  return r.total > max;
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

/** Card do token, só se for o link mais recente. */
async function casoDoToken(res, token) {
  const tk = verificarTokenRenovacao(token);
  if (!tk) {
    erro(res, 403, 'link_invalido', 'Este link não é válido. Fale com a gente pelo WhatsApp de onde ele veio.');
    return null;
  }
  const r = await carregarCaso(tk.taskId);
  if (!r) {
    erro(res, 404, 'link_invalido', 'Não encontramos esta renovação.');
    return null;
  }
  if (Number(r.caso.painel?.linkEmitidoEm) !== tk.emitidoEm) {
    erro(res, 410, 'link_substituido', 'Este link foi substituído por um mais recente. Use o último link que enviamos.');
    return null;
  }
  if (tk.expirado) {
    erro(res, 410, 'link_expirado', 'Este link expirou. Responda a mensagem que enviamos e mandamos um novo.');
    return null;
  }
  return r;
}

function estadoParaCliente(caso, calc) {
  const p = caso.painel || {};
  if (ETAPAS_ACEITE.has(caso.status)) return { estado: 'respondido', resultado: 'aceito', valor: calc.final.nova };
  if (caso.status === ETAPA.naoAceitou) return { estado: 'respondido', resultado: 'nao_aceitou' };
  if (caso.status === ETAPA.negociacao) return { estado: 'respondido', resultado: 'gerente' };
  if (caso.status === ETAPA.proposta && p.contra?.valor) return { estado: 'contraproposta', proposta: r2(p.proposta?.valor), contra: r2(p.contra.valor) };
  if (caso.status === ETAPA.proposta) return { estado: 'respondido', resultado: 'proposta_enviada', valor: r2(p.proposta?.valor) };
  if (caso.status === ETAPA.inadimplente) return { estado: 'respondido', resultado: 'gerente' };
  return { estado: 'aberto' };
}

/**
 * Produtos que o cliente já usa (itens do boleto e aplicativos do
 * LondriConnect) e o perfil da apresentação: quem tem Unique é contador.
 */
export function ecossistema(caso, calc) {
  const txt = [...calc.linhas.map((l) => `${l.nome} ${l.produto || ''}`), String(caso.painel?.aplicativos || '')]
    .join(' | ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const usa = [];
  if (calc.linhas.some((l) => String(l.chave || '').startsWith('gestor-') && !l.usuario) || /gestor/.test(txt)) usa.push('gestor');
  if (/bime app|bime mob|vendedor externo/.test(txt)) usa.push('app');
  if (/\bbime\b(?! (app|mob))/.test(txt)) usa.push('bime');
  if (/simplaz/.test(txt)) usa.push('simplaz');
  if (/waipe/.test(txt)) usa.push('waipe');
  if (/\bhub\b|marketplace/.test(txt)) usa.push('hub');
  if (/unique/.test(txt)) usa.push('unique');
  return { usa, perfil: usa.includes('unique') ? 'contador' : 'empresario' };
}

async function ver(req, res) {
  if (estourou(ipCliente(req), 60, 10 * 60 * 1000)) return erro(res, 429, 'muitas_tentativas', 'Muitos acessos seguidos. Aguarde alguns minutos.');
  const r = await casoDoToken(res, req.query?.t);
  if (!r) return undefined;
  const { caso, m } = r;
  const config = await configDoMes(caso.mes, m);
  const calc = calculoDoCaso(caso, config);
  const p = caso.painel || {};
  const agora = Date.now();
  const clicouAgora = req.query?.o === 'email' && p.email?.em && !p.email.clicouEm;
  if (!p.abriuEm || clicouAgora) {
    const email = clicouAgora ? { ...p.email, clicouEm: agora, abriuEm: p.email.abriuEm || agora } : p.email;
    await gravarCaso(caso, m, { painel: { ...p, abriuEm: p.abriuEm || agora, ...(email ? { email } : {}) }, config }).catch(() => {});
  }
  return res.status(200).json({
    razao: caso.razao,
    mes: caso.mes ? mesPorExtenso(caso.mes) : '',
    rotuloMes: caso.mes ? rotuloMes(caso.mes) : '',
    atual: calc.atual,
    nova: calc.final.nova,
    itens: calc.linhas.map((l) => ({ nome: l.produto || l.nome, atual: l.valor, novo: l.novo, reajustado: r2(l.novo - l.valor) > 0 })),
    motivos: Object.entries(MOTIVOS).map(([id, nome]) => ({ id, nome })),
    ...ecossistema(caso, calc),
    diagnostico: !!p.diagnostico,
    ...estadoParaCliente(caso, calc),
  });
}

/** Card de cancelamento para o gerente de contas tentar reter. */
async function abrirCancelamento(caso, motivo, comentario) {
  if (!caso.cnpj) return null;
  const texto_ = `Não aceitou a renovação ${caso.mes ? rotuloMes(caso.mes) : ''} pela página de renovação. Motivo: ${motivo}.${comentario ? ` Comentário do cliente: ${comentario}` : ''}`;
  return registrarMencaoCancelamento({
    doc: caso.cnpj,
    servicos: [],
    motivo: texto_,
    origem: 'interno',
    setor: 'Renovação',
    abertoPor: { nome: 'Página de renovação (cliente)', email: 'renovacao@cs-hub' },
  }).catch((e) => {
    console.error(`[renovacao] card de cancelamento ${caso.id}: ${e?.name} ${e?.message}`);
    return null;
  });
}

async function responder(req, res) {
  if (estourou(ipCliente(req), 15, 10 * 60 * 1000)) return erro(res, 429, 'muitas_tentativas', 'Muitas respostas seguidas. Aguarde alguns minutos.');
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await casoDoToken(res, corpo.t);
  if (!r) return undefined;
  const { caso, m } = r;
  const config = await configDoMes(caso.mes, m);
  const calc = calculoDoCaso(caso, config);
  const est = estadoParaCliente(caso, calc);
  const acao = String(corpo.acao || '');
  const canal = corpo.o === 'email' && caso.painel?.email?.em ? 'email' : 'link';
  const comentario = texto(corpo.comentario, 1000);
  const agora = Date.now();
  const autor = 'Cliente (página de renovação)';
  let painel = { ...caso.painel };
  const extra = {};
  let status = null;
  let registro = '';
  let resposta = {};

  if (acao === 'diagnostico') {
    const quer = corpo.quer === true;
    if (quer !== !!painel.diagnostico) {
      painel.diagnostico = quer ? { em: agora } : null;
      await gravarCaso(caso, m, { painel, config, autor, comentario: quer ? 'Cliente pediu o DIAGNÓSTICO GRATUITO com o gerente de contas pela página de renovação.' : 'Cliente desmarcou o pedido de diagnóstico gratuito.' });
    }
    return res.status(200).json({ ok: true });
  }

  const aberto = est.estado === 'aberto';
  const contra = est.estado === 'contraproposta';
  if (!aberto && !contra) return erro(res, 409, 'ja_respondido', 'Esta renovação já foi respondida. Obrigado!');

  if (acao === 'aceitar' && aberto) {
    painel = { ...painel, aceitePor: 'link', retorno: { tipo: 'aceite', canal, em: agora } };
    status = ETAPA.apto;
    extra.assinatura = agora;
    registro = `Cliente ACEITOU a renovação pela página (${brl(calc.final.nova)}).`;
    resposta = { resultado: 'aceito', valor: calc.final.nova };
  } else if (acao === 'propor' && aberto) {
    const valor = r2(corpo.valor);
    if (!(valor > 0) || valor > 1000000) return erro(res, 400, 'valor', 'Informe um valor mensal.');
    if (valor < calc.atual) return erro(res, 400, 'abaixo_atual', 'Este valor é inferior ao que você já paga hoje.');
    painel = { ...painel, proposta: { valor, em: agora, motivo: 'preco', comentario } };
    extra.proposto = valor;
    const motivoOp = opcaoPorNome(m.opcoes.motivo, MOTIVOS.preco);
    if (motivoOp) extra.motivoId = motivoOp.id;
    if (valor >= calc.minimo || valor >= calc.final.nova) {
      const final = Math.min(valor, calc.final.nova);
      painel = { ...painel, negociado: { valor: final, origem: 'proposta', em: agora }, aceitePor: 'proposta', retorno: { tipo: 'proposta', canal, valor: final, em: agora } };
      status = ETAPA.apto;
      extra.assinatura = agora;
      registro = `Cliente propôs ${brl(valor)} e a proposta foi aceita automaticamente (igual ou acima do mínimo).${comentario ? `\nComentário: ${comentario}` : ''}`;
      resposta = { resultado: 'aceito', valor: final };
      const destino = contatosComWhats(caso)[0];
      if (destino) {
        const msg = modelosMensagem(caso, calc, destino.nome).confirmacao.replaceAll('{valor}', brl(final));
        await mandarWhats(caso, destino, msg).then(() => {
          painel = comComunicacao(painel, { canal: 'whatsapp', tipo: 'confirmacao', para: destino.e164.slice(-4), por: 'automático' });
        }).catch((e) => console.error(`[renovacao] confirmação ${caso.id}: ${e?.message}`));
      }
    } else {
      status = ETAPA.proposta;
      registro = `Cliente propôs ${brl(valor)} (abaixo do mínimo de ${brl(calc.minimo)}). Aguardando resposta da gestão.${comentario ? `\nComentário: ${comentario}` : ''}`;
      resposta = { resultado: 'proposta_enviada', valor };
    }
  } else if (acao === 'recusar' && aberto) {
    const motivo = MOTIVOS[String(corpo.motivo || '')];
    if (!motivo || corpo.motivo === 'preco') return erro(res, 400, 'motivo', 'Escolha um motivo.');
    const motivoOp = opcaoPorNome(m.opcoes.motivo, motivo);
    if (motivoOp) extra.motivoId = motivoOp.id;
    const canc = await abrirCancelamento(caso, motivo, comentario);
    if (canc?.url) extra.cancelamentoUrl = canc.url;
    painel = { ...painel, recusa: { motivo: corpo.motivo, comentario, em: agora, cancelamento: canc ? { id: canc.id, url: canc.url } : null } };
    status = ETAPA.naoAceitou;
    registro = `Cliente NÃO ACEITOU a renovação. Motivo: ${motivo}.${comentario ? `\nComentário: ${comentario}` : ''}${canc?.url ? `\nCard em Cancelamentos: ${canc.url}` : ''}`;
    resposta = { resultado: 'nao_aceitou' };
  } else if (acao === 'aceitar-contra' && contra) {
    const valor = r2(painel.contra.valor);
    painel = { ...painel, negociado: { valor, origem: 'contraproposta', em: agora }, aceitePor: 'proposta', retorno: { tipo: 'proposta', canal, valor, em: agora } };
    status = ETAPA.apto;
    extra.assinatura = agora;
    registro = `Cliente ACEITOU a contraproposta de ${brl(valor)}.`;
    resposta = { resultado: 'aceito', valor };
  } else if (acao === 'nao-renovar' && contra) {
    const motivoOp = opcaoPorNome(m.opcoes.motivo, MOTIVOS.preco);
    if (motivoOp) extra.motivoId = motivoOp.id;
    const canc = await abrirCancelamento(caso, `${MOTIVOS.preco} (recusou a contraproposta de ${brl(painel.contra.valor)})`, comentario);
    if (canc?.url) extra.cancelamentoUrl = canc.url;
    painel = { ...painel, recusa: { motivo: 'preco', comentario, em: agora, depoisDaContra: true, cancelamento: canc ? { id: canc.id, url: canc.url } : null } };
    status = ETAPA.naoAceitou;
    registro = `Cliente recusou a contraproposta de ${brl(painel.contra.valor)} (não quer renovar). O gerente de contas entra em contato.${canc?.url ? `\nCard em Cancelamentos: ${canc.url}` : ''}`;
    resposta = { resultado: 'nao_aceitou_contra' };
  } else {
    return erro(res, 400, 'acao', 'Resposta inválida.');
  }
  await gravarCaso(caso, m, { painel, status, config, extra, autor, comentario: registro });
  return res.status(200).json({ ok: true, ...resposta });
}

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const aberturas = new Set();

/** Imagem do e-mail: marca a primeira abertura e sempre devolve o GIF. */
export async function tratarAberturaEmail(req, res) {
  const tk = verificarTokenRenovacao(req.query?.t);
  const chave = tk && `${tk.taskId}.${tk.emitidoEm}`;
  if (tk && !tk.expirado && !aberturas.has(chave) && !estourou(ipCliente(req), 120, 10 * 60 * 1000)) {
    try {
      const [r, m] = await Promise.all([carregarCaso(tk.taskId), meta()]);
      const p = r?.caso.painel;
      if (p?.email?.em && !p.email.abriuEm && Number(p.linkEmitidoEm) === tk.emitidoEm) {
        await gravarCampo(tk.taskId, m.ids.painel, JSON.stringify({ ...p, email: { ...p.email, abriuEm: Date.now() } }));
      }
      if (p?.email?.em) {
        if (aberturas.size > 5000) aberturas.clear();
        aberturas.add(chave);
      }
    } catch (e) {
      console.error(`[renovacao] abertura de e-mail: ${e?.name} ${e?.status || ''}`);
    }
  }
  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  return res.status(200).end(PIXEL);
}

export async function tratarPaginaRenovacao(req, res) {
  if (req.method === 'GET') return ver(req, res);
  if (req.method === 'POST') return responder(req, res);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido.');
}

// ── Rotina do Waipe Flow (chave de máquina) ──────────────────────────────

function chaveOk(req) {
  const esperada = String(process.env.RENOVACAO_CHAVE_WAIPE || '');
  const recebida = String(req.headers?.['x-chave-renovacao'] || '');
  if (esperada.length < 24 || recebida.length !== esperada.length) return false;
  return crypto.timingSafeEqual(Buffer.from(esperada), Buffer.from(recebida));
}

async function aptos(res) {
  const { casos, configs } = await carregarLista();
  const lista = casos.filter((c) => c.status === ETAPA.apto && !/^(enviado|enviando|conferir)/i.test(String(c.forms || '')))
    .sort((a, b) => (a.etapaDesde || 0) - (b.etapaDesde || 0)).slice(0, 10)
    .map((c) => {
      const calc = calculoDoCaso(c, configs[c.mes] || {});
      const f = colunasForms(c, calc);
      return { id: c.id, mes: c.mes, ...f };
    });
  return res.status(200).json({ aptos: lista, fixos: { tipoSolicitacao: 'Renovação', funil: 'Renovação' } });
}

async function resultado(req, res) {
  const corpo = await corpoOuErro(req, res);
  if (!corpo) return undefined;
  const r = await carregarCaso(String(corpo.id || ''));
  if (!r) return erro(res, 404, 'nao_encontrado', 'Card não encontrado.');
  const { caso, m } = r;
  const config = await configDoMes(caso.mes, m);
  const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  if (corpo.ok === true) {
    await gravarCaso(caso, m, { status: ETAPA.enviado, config, extra: { forms: `Enviado ${quando}` }, autor: 'Waipe Flow (Forms)', comentario: `Forms do Financeiro enviado pela rotina do Waipe em ${quando}.` });
  } else {
    const msg = texto(corpo.mensagem, 300) || 'erro sem detalhe';
    await gravarCaso(caso, m, { config, extra: { forms: `Erro: ${msg}` }, autor: 'Waipe Flow (Forms)', comentario: `A rotina do Waipe não conseguiu enviar o Forms: ${msg}` });
  }
  return res.status(200).json({ ok: true });
}

export async function tratarWaipeRenovacao(req, res) {
  if (!chaveOk(req)) return erro(res, 401, 'chave_invalida', 'Chave inválida.');
  const acao = String(req.query?.acao || '');
  if (req.method === 'GET' && acao === 'aptos') return aptos(res);
  if (req.method === 'POST' && acao === 'resultado') return resultado(req, res);
  if (req.method === 'POST' && acao === 'lote') {
    const corpo = await corpoOuErro(req, res);
    if (!corpo) return undefined;
    const mes = String(corpo.mes || '');
    if (!/^\d{4}-\d{2}$/.test(mes)) return erro(res, 400, 'mes', 'Mês inválido.');
    const r = await dispararLote(mes, Number(corpo.quantidade) || 1, 'Waipe Flow (lote agendado)');
    if (r.erro) return erro(res, ...r.erro);
    return res.status(200).json(r);
  }
  return erro(res, 405, 'metodo_nao_permitido', 'Ação inválida.');
}
