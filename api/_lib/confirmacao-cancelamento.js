// Confirmação do pedido de cancelamento pelo CLIENTE (confirmar-cancelamento.html).
//
//   GET  /api/formulario-tributario?form=confirmacao&t=<token>
//        -> { estado, resumo }   o que o gerente registrou, para o cliente conferir
//   POST /api/formulario-tributario?form=confirmacao
//        { t, acao: 'confirmar', nome, cargo, termoBackup, termoBloqueio }
//        { t, acao: 'corrigir', nome, texto }
//
// O link é gerado no Painel de Cancelamentos (gerarLinkConfirmacao). Token
// assinado com SESSION_SECRET: id do card + momento da emissão. Vale 7 dias e
// só a emissão mais recente (campo "Confirmação enviada em") funciona — gerar
// outro link invalida o anterior. Depois de respondido, não aceita de novo.
//
// Público, sem sessão: mostra só o que o cliente já sabe (empresa, serviços,
// motivo, valores e pendências). Nada de contato, gerente ou anotação interna.

import crypto from 'node:crypto';
import { erro, ipCliente, lerCorpo, texto, taskIdValido, ErroCorpo } from './http.js';
import {
  CF_CANCELAMENTO as CF,
  CONFIRMACAO_OPCAO,
  LISTA_CANCELAMENTOS,
  cfVal,
  cfOpcaoId,
  criarComentario,
  gravarCampo,
  obterTaskComMarkdown,
} from './clickup.js';
import { dadosClientePorDocumento } from './londriconnect.js';
import { boletosPendentes, camposCobranca, formatarDoc, partesBrasilia, DIA_LIMITE_SEM_BOLETO_DO_MES } from './cancelamento.js';

const VALIDADE_MS = 7 * 24 * 3600 * 1000;
const PREFIXO = 'confirmacao-cancelamento.v1.';
const BASE_PUBLICA = 'https://diretoriocs.vercel.app';

function segredo() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET ausente ou curto.');
  return s;
}
const b64 = (v) => Buffer.from(v).toString('base64url');
const assinar = (corpo) => b64(crypto.createHmac('sha256', segredo()).update(PREFIXO + corpo).digest());

export function assinarTokenConfirmacao(taskId, emitidoEm) {
  const corpo = b64(`${taskId}.${emitidoEm}`);
  return `${corpo}.${assinar(corpo)}`;
}

export function verificarTokenConfirmacao(token, agora = Date.now()) {
  const t = String(token || '');
  if (t.length > 300) return null;
  const [corpo, sig] = t.split('.');
  if (!corpo || !sig) return null;
  const esperado = Buffer.from(assinar(corpo));
  const recebido = Buffer.from(sig);
  if (esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) return null;
  const [taskId, em] = Buffer.from(corpo, 'base64url').toString('utf8').split('.');
  const emitidoEm = Number(em);
  if (!taskIdValido(taskId) || !Number.isFinite(emitidoEm)) return null;
  return { taskId, emitidoEm, expirado: agora - emitidoEm > VALIDADE_MS };
}

/** Link público para o cliente. Grava a emissão no card (invalida links anteriores). */
export async function gerarLinkConfirmacao(taskId) {
  const emitidoEm = Date.now();
  await gravarCampo(taskId, CF.CONFIRMACAO_ENVIADA, emitidoEm, { value_options: { time: true } });
  await gravarCampo(taskId, CF.CONFIRMACAO, CONFIRMACAO_OPCAO.aguardando);
  return { url: `${BASE_PUBLICA}/confirmar-cancelamento?t=${assinarTokenConfirmacao(taskId, emitidoEm)}`, emitidoEm, validoAte: emitidoEm + VALIDADE_MS };
}

// ── Limite por IP ─────────────────────────────────────────────────────────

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
  r.total += 1;
  return r.total > max;
}

// ── Leitura ───────────────────────────────────────────────────────────────

const reais = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dataBr = (ms) => new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

/** Carrega o card do token e diz em que estado está. */
async function carregar(token) {
  const tk = verificarTokenConfirmacao(token);
  if (!tk) return { estado: 'invalido' };
  const task = await obterTaskComMarkdown(tk.taskId);
  if (!task || String(task.list?.id) !== LISTA_CANCELAMENTOS) return { estado: 'invalido' };
  const enviadaEm = Number(cfVal(task, CF.CONFIRMACAO_ENVIADA)) || 0;
  const situacao = cfOpcaoId(task, CF.CONFIRMACAO);
  if (situacao === CONFIRMACAO_OPCAO.confirmada) return { estado: 'confirmada', task };
  if (Math.abs(enviadaEm - tk.emitidoEm) > 1000) return { estado: 'substituido', task };
  if (situacao === CONFIRMACAO_OPCAO.correcao) return { estado: 'correcao', task };
  if (tk.expirado) return { estado: 'expirado', task };
  return { estado: 'aguardando', task, tk };
}

/** O que o cliente vê. Mesmo objeto vai, com hash, para o registro da confirmação. */
async function montarResumo(task, agora = Date.now()) {
  const v = (id) => cfVal(task, id);
  const doc = String(v(CF.CNPJ) || '').replace(/\D/g, '');
  const info = doc ? await dadosClientePorDocumento(doc).catch(() => null) : null;
  const naoCobrarMulta = !!v(CF.NAO_COBRAR_MULTA);
  const dataConsiderada = Number(v(CF.DATA_CONSIDERADA)) || null;
  const dataPedido = dataConsiderada || agora;
  const dia = partesBrasilia(dataPedido).dia;
  const valorServicos = Number(v(CF.VALOR_SERVICOS)) || Number(v(CF.MENSALIDADE)) || 0;
  const multa = naoCobrarMulta ? 0 : Number(v(CF.MULTA_ESTIMADA)) || 0;
  const pendentes = info ? boletosPendentes(info.boletos, agora) : [];
  return {
    empresa: String(task.name || '').split(' — ')[0].trim(),
    documento: doc ? formatarDoc(doc) : '',
    servicos: (v(CF.SERVICOS) || []).map((s) => String(s)),
    fator: v(CF.FATOR) || '',
    motivo: String(v(CF.DETALHE) || '').slice(0, 2000),
    mensalidadeServicos: valorServicos ? reais(valorServicos) : '',
    multa: multa > 0 ? reais(multa) : '',
    semMulta: !multa,
    dataPedido: dataConsiderada ? dataBr(dataConsiderada) : `${dataBr(agora)} (data desta confirmação)`,
    regraMes: dia <= DIA_LIMITE_SEM_BOLETO_DO_MES
      ? `Pedido até o dia ${DIA_LIMITE_SEM_BOLETO_DO_MES}: o boleto deste mês é cancelado e o acesso é encerrado na formalização.`
      : 'O boleto deste mês é devido e o acesso continua até o fim do mês.',
    pendencias: pendentes.map((b) => ({ vencimento: b.vencimento.split('-').reverse().join('/'), valor: reais(b.valor), situacao: b.situacao })),
    totalPendente: pendentes.length ? reais(pendentes.reduce((t, b) => t + b.valor, 0)) : '',
  };
}

// ── Entrada ───────────────────────────────────────────────────────────────

export async function tratarConfirmacaoCancelamento(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const ip = ipCliente(req);
    if (req.method === 'GET') {
      if (estourou(ip, 40, 10 * 60 * 1000)) return erro(res, 429, 'muitas_tentativas', 'Muitas consultas seguidas. Aguarde alguns minutos.');
      const r = await carregar(req.query?.t);
      if (r.estado !== 'aguardando') return res.status(200).json({ estado: r.estado });
      return res.status(200).json({ estado: 'aguardando', resumo: await montarResumo(r.task) });
    }
    if (req.method === 'POST') {
      if (estourou(ip, 10, 60 * 60 * 1000)) return erro(res, 429, 'muitas_tentativas', 'Muitos envios seguidos. Aguarde um pouco.');
      let corpo;
      try {
        corpo = await lerCorpo(req, { limiteBytes: 16 * 1024 });
      } catch (e) {
        if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
        throw e;
      }
      return await responder(req, res, corpo, ip);
    }
    return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido.');
  } catch (e) {
    console.error('[confirmacao] falha:', e?.name, e?.message);
    return erro(res, 500, 'erro_interno', 'Não foi possível registrar agora. Tente de novo em instantes.');
  }
}

async function responder(req, res, corpo, ip) {
  const r = await carregar(corpo?.t);
  if (r.estado !== 'aguardando') return res.status(409).json({ estado: r.estado });
  const task = r.task;
  const nome = texto(corpo.nome, 120);
  if (nome.length < 3) return erro(res, 400, 'nome', 'Informe seu nome completo.');
  const agora = Date.now();
  const quando = new Date(agora).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const navegador = texto(req.headers['user-agent'], 200);

  if (corpo.acao === 'corrigir') {
    const t = texto(corpo.texto, 2000);
    if (t.length < 5) return erro(res, 400, 'texto', 'Conte o que precisa ser corrigido.');
    await gravarCampo(task.id, CF.CONFIRMACAO, CONFIRMACAO_OPCAO.correcao);
    await gravarCampo(task.id, CF.CONFIRMACAO_RESPONDIDA, agora, { value_options: { time: true } });
    await criarComentario(task.id, [
      `**O cliente pediu correção** pelo link de confirmação em ${quando}.`,
      `- Quem respondeu: ${nome}`,
      `- IP: ${ip} · Navegador: ${navegador || '-'}`,
      '',
      'O que o cliente escreveu (texto do cliente):',
      `> ${t.replace(/\n/g, '\n> ')}`,
      '',
      '_Corrija no painel e gere um novo link de confirmação._',
    ].join('\n'));
    return res.status(200).json({ ok: true, estado: 'correcao' });
  }

  if (corpo.acao !== 'confirmar') return erro(res, 400, 'acao', 'Ação inválida.');
  const cargo = texto(corpo.cargo, 80);
  if (!cargo) return erro(res, 400, 'cargo', 'Informe seu cargo ou relação com a empresa.');
  if (corpo.termoBackup !== true || corpo.termoBloqueio !== true) return erro(res, 400, 'termos', 'Confirme os dois termos de ciência.');

  const resumo = await montarResumo(task, agora);
  const registro = { ...resumo, confirmadoPor: nome, cargo, confirmadoEm: new Date(agora).toISOString(), termos: ['backup', 'bloqueio'] };
  const hash = crypto.createHash('sha256').update(JSON.stringify(registro)).digest('hex');

  await gravarCampo(task.id, CF.CONFIRMACAO, CONFIRMACAO_OPCAO.confirmada);
  await gravarCampo(task.id, CF.CONFIRMACAO_RESPONDIDA, agora, { value_options: { time: true } });
  await gravarCampo(task.id, CF.ACEITE, agora, { value_options: { time: true } }).catch(() => {});
  if (!cfVal(task, CF.SOLICITANTE)) await gravarCampo(task.id, CF.SOLICITANTE, nome).catch(() => {});

  // Data padrão do pedido = confirmação, se o gerente não ajustou antes.
  if (!cfVal(task, CF.DATA_CONSIDERADA)) {
    await gravarCampo(task.id, CF.DATA_CONSIDERADA, agora, { value_options: { time: true } });
    const doc = String(cfVal(task, CF.CNPJ) || '').replace(/\D/g, '');
    const info = doc ? await dadosClientePorDocumento(doc).catch(() => null) : null;
    if (info) {
      const valor = Number(cfVal(task, CF.VALOR_SERVICOS)) || Number(cfVal(task, CF.MENSALIDADE)) || 0;
      for (const c of camposCobranca(info, { agoraMs: agora, mensalidade: valor, fonteValor: cfVal(task, CF.VALOR_SERVICOS) ? 'manual' : 'mensalidade' })) {
        await gravarCampo(task.id, c.id, c.value).catch(() => {});
      }
    }
  }

  const linhas = [
    `**Cancelamento confirmado pelo cliente** pelo link em ${quando}.`,
    `- Quem confirmou: ${nome} — ${cargo}`,
    `- IP: ${ip} · Navegador: ${navegador || '-'}`,
    `- Termos de ciência (backup e bloqueio do acesso): aceitos`,
    '',
    '**O que foi mostrado ao cliente:**',
    `- Empresa: ${resumo.empresa} ${resumo.documento}`,
    `- Serviços: ${resumo.servicos.join(', ') || '-'}`,
    `- Motivo: ${resumo.fator}${resumo.motivo ? ` — ${resumo.motivo}` : ''}`,
    `- Mensalidade dos serviços: ${resumo.mensalidadeServicos || '-'}`,
    `- Multa: ${resumo.multa || 'não se aplica'}`,
    `- Data do pedido: ${resumo.dataPedido}`,
    `- ${resumo.regraMes}`,
    `- Pendências: ${resumo.pendencias.length ? `${resumo.pendencias.map((p) => `${p.vencimento} ${p.valor} (${p.situacao.toLowerCase()})`).join('; ')} — total ${resumo.totalPendente}` : 'nenhuma'}`,
    '',
    `Código de verificação (SHA-256 do registro): ${hash}`,
  ];
  await criarComentario(task.id, linhas.join('\n'));
  return res.status(200).json({ ok: true, estado: 'confirmada' });
}
