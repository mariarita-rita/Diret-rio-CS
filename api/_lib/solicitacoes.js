// Solicitações internas abertas pela extensão do atendimento (aba "Solicitações").
//
//   GET  /api/ia?action=assistente-cliente&chat=<id Huggy>   (ou &doc=<CPF/CNPJ>)
//        -> dados do cliente para preencher os formulários
//   POST /api/ia?action=assistente-solicitar   { tipo, doc, chat?, huggyUrl?, ... }
//        tipo: analise | cancelamento | financeiro | cs | squad | comercial
//        (squad e comercial aceitam ficar sem CPF/CNPJ)
//   GET  /api/ia?action=assistente-situacao&chat=<id Huggy>  (ou &doc=)
//        -> abas "Situação do cliente" e "Análises" (só perfil suporte)
//
// Login e CORS: os mesmos do Assistente (token Google da extensão, só e-mails
// liberados) — ver api/_lib/assistente.js, que chama as funções daqui.
// Especificação: docs/solicitacoes-internas-especificacao.md.
//
// O que vai para o navegador é o que o atendente precisa para preencher:
// razão social, documento, serviços, plano, gerente e dados técnicos do
// sistema. Mensalidade, telefone e e-mail de contato do cliente não saem.
// A aba "Situação do cliente" (só perfil suporte, decidido pela Maria em
// 21/12/2026) mostra também os boletos (vencimento, valor e situação) e os
// produtos do último boleto, para o atendente orientar pendência e acesso.

import { erro, lerCorpo, texto, ErroCorpo } from './http.js';
import {
  LISTA_ANALISES_ISSUE,
  cancelamentosAbertosPorDocumento,
  carteiraPorIdNucleoFiltrada,
  criarTaskAnaliseIssue,
  anexarArquivoTask,
  gravarCampo,
  membroPorEmail,
  analisesDoCliente,
} from './clickup.js';
import { dadosClientePorDocumento, documentoValido, ErroConfigLondriConnect } from './londriconnect.js';
import { clienteDoChat, ErroConfigHuggy, ErroHuggy } from './huggy.js';
import { postarSlack, anexarNaThread, canalSlack, usuarioSlackPorEmail, escaparSlack, ErroConfigSlack, ErroSlack } from './slack.js';
import { servicosDoCliente, planoGestorRotulo, registrarMencaoCancelamento, formatarDoc, categoriaServico, partesBrasilia } from './cancelamento.js';
import { _interno as interCancelamento } from './cancelamento-painel.js';
import { abrirEnvioDrive, arquivosDoFormulario, ErroConfigDrive, MAX_BYTES_DRIVE } from './drive.js';
import { ErroGoogle } from './google.js';

// ── Campos da lista "🚨 Análises - ISSUE" ─────────────────────────────────

const ANALISE = {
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
};

export const OPCOES_ANALISE = {
  produtos: {
    Gestor: '9a43cab4-e13d-45b7-8319-2f2333354c9a',
    Unique: '8352c172-2a15-4b95-9ee1-b26c5b0040b0',
    Simplaz: '57e547a3-a51b-4e51-8644-65cd61263b81',
    Bime: 'e9ba344f-72fe-4c57-8b33-914b26d9edb8',
    Analytics: '3e168d74-5d48-481a-ab1d-5c239c5684be',
    IA: 'c98c0fd4-018d-463e-bfd6-c12bc2386b3e',
    Workspace: '93264273-c19e-41df-9d0f-f225ced8513b',
    Núcleo: '467f644a-6067-4124-9d4f-38b53ec5f82e',
    Infra: '75e72578-364d-49d9-8a51-65594759c102',
  },
  ambientes: { Nuvem: '3cc07d49-41ab-48e1-8a14-bbc109b219dc', Local: '1fe62c9c-1653-412d-8825-d7817599aac1' },
  tipos: {
    Análise: '24bb3ac7-4bb1-42b3-a762-a739002a9734',
    Bug: '297d3b83-1d91-4d1a-ab9b-4359d04afc56',
    Tarefa: '0a7b6d41-b1d7-45ae-94d6-c64600c55224',
  },
  origens: {
    Atendimento: '27a69957-4e9e-449e-bb70-eabfa485a6fa',
    'Acompanhamento CS': 'a94a8271-8cc3-44cb-8bdf-c93e1ee742f1',
    Implantação: '98d60c41-d19d-4fef-97ba-9b7c34c4d927',
    Comercial: '0bbbd05a-cfff-45f6-bfea-933c49cf6dc1',
  },
  // "Prioridade" do formulário do ClickUp = prioridade da própria tarefa (1 urgente ... 4 baixa).
  prioridades: { Urgente: 1, Alta: 2, Normal: 3, Baixa: 4 },
};

const ASSUNTOS = {
  financeiro: { boleto: '2ª via de boleto', desbloqueio: 'Desbloqueio de acesso', comprovante: 'Comprovante de pagamento para desbloqueio', outro: 'Outro assunto financeiro' },
  cs: { treinamento: 'Treinamento', contato: 'Contato do gerente de contas', negociacao: 'Negociação' },
};

// Canais de dúvida dos squads (base interna, "Canais do Slack"). Produto fora
// daqui não tem canal definido: a dúvida vai para a supervisão.
const SQUADS = {
  Gestor: { destino: 'squad-gestor', canal: '#squad-gestor1' },
  Bime: { destino: 'squad-gestor', canal: '#squad-gestor1' },
  Unique: { destino: 'squad-unique', canal: '#squad-tech-unique' },
};

const MIME_ANEXO = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf']);
const MAX_ANEXOS = 3;
const MAX_BYTES_ANEXO = 1.5 * 1024 * 1024;

// ── Limite por pessoa ─────────────────────────────────────────────────────

const envios = new Map();
function muitosEnvios(email) {
  const agora = Date.now();
  if (envios.size > 2000) envios.clear();
  const r = envios.get(email);
  if (!r || agora - r.inicio > 10 * 60 * 1000) {
    envios.set(email, { inicio: agora, total: 1 });
    return false;
  }
  r.total += 1;
  return r.total > 20;
}

// ── Cliente ───────────────────────────────────────────────────────────────

/** Família do produto principal pelos aplicativos (para pré-selecionar na análise). */
function produtoPrincipal(servicos) {
  for (const f of ['Gestor', 'Unique', 'Simplaz', 'Bime', 'Analytics']) {
    if (servicos.some((s) => categoriaServico(s) === f)) return f;
  }
  return '';
}

/**
 * Documento do cliente: o digitado (&doc=) ou o do contato do chat no Huggy.
 * Devolve { doc, contato, fonte, aviso }; doc vazio quando não deu para achar.
 */
async function documentoDoPedido(req) {
  let doc = String(req.query?.doc || '').replace(/\D/g, '');
  const chat = String(req.query?.chat || '');
  let contato = '';
  let fonte = 'digitado';
  let aviso = null;
  if (!doc && chat) {
    try {
      const r = await clienteDoChat(chat);
      if (r?.documento) {
        doc = r.documento;
        fonte = 'huggy';
      }
      contato = r?.contato || '';
      if (r && !r.documento) aviso = 'O contato deste atendimento não tem CPF/CNPJ no Huggy. Digite o documento.';
    } catch (e) {
      if (e instanceof ErroConfigHuggy) aviso = 'Integração com o Huggy não configurada. Digite o documento.';
      else if (e instanceof ErroHuggy && e.status === 401) aviso = 'O acesso ao Huggy expirou (avise a gestão do CS). Digite o documento.';
      else aviso = 'Não foi possível consultar o Huggy agora. Digite o documento.';
      console.error(`[solicitacoes] huggy: ${e?.name} ${e?.status || ''}`);
    }
  }
  return { doc, contato, fonte, aviso };
}

export async function clienteParaSolicitacao(req, res) {
  const { doc, contato, fonte, aviso: avisoHuggy } = await documentoDoPedido(req);
  if (!doc) return res.status(200).json({ encontrado: false, aviso: avisoHuggy, contato });
  if (!documentoValido(doc)) return erro(res, 400, 'documento_invalido', 'CPF ou CNPJ inválido.');

  const info = await dadosClientePorDocumento(doc);
  const [carteira, abertos] = await Promise.all([
    info?.idNucleo ? carteiraPorIdNucleoFiltrada(info.idNucleo).catch(() => null) : null,
    cancelamentosAbertosPorDocumento(doc).catch(() => []),
  ]);
  const servicos = info ? servicosDoCliente(info.aplicativos) : [];
  const plano = planoGestorRotulo(info?.aplicativos);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    encontrado: !!info,
    fonte,
    aviso: avisoHuggy,
    documento: doc,
    documentoFormatado: formatarDoc(doc),
    razao: info?.razao || '',
    idNucleo: info?.idNucleo || null,
    situacao: info?.status || '',
    servicos,
    plano: plano || '',
    // Unique é sempre local; nos demais, plano Cloud/Nuvem = Nuvem, senão Local.
    ambiente: produtoPrincipal(servicos) === 'Unique' ? 'Local' : plano ? (/cloud|nuvem/i.test(plano) ? 'Nuvem' : 'Local') : '',
    produto: produtoPrincipal(servicos),
    gerente: carteira?.gerente || '',
    versao: info?.versaoSistema || '',
    nrSerie: info?.nrSerie || '',
    emailLogin: info?.email || '',
    contato,
    cancelamentoAberto: abertos[0] ? { etapa: String(abertos[0].status?.status || '') } : null,
  });
}

// ── Situação do cliente e análises (abas do perfil suporte) ───────────────

const DIA_MS = 86400000;

/** Boletos com a situação do dia (Pago, A vencer, Vencido, Cancelado). */
export function boletosComSituacao(boletos, agora = Date.now()) {
  const hoje = partesBrasilia(agora).iso;
  return boletos.map((b) => {
    const situacao = b.cancelado ? 'Cancelado' : b.pago ? 'Pago' : b.vencimento < hoje ? 'Vencido' : 'A vencer';
    const diasAtraso = situacao === 'Vencido'
      ? Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${b.vencimento}T12:00:00Z`)) / DIA_MS)
      : 0;
    return { vencimento: b.vencimento, valor: b.valor, situacao, diasAtraso };
  });
}

export async function situacaoParaAssistente(req, res) {
  const { doc, fonte, aviso } = await documentoDoPedido(req);
  res.setHeader('Cache-Control', 'no-store');
  if (!doc) return res.status(200).json({ encontrado: false, aviso });
  if (!documentoValido(doc)) return erro(res, 400, 'documento_invalido', 'CPF ou CNPJ inválido.');

  let info;
  try {
    info = await dadosClientePorDocumento(doc);
  } catch (e) {
    if (e instanceof ErroConfigLondriConnect) return erro(res, 503, 'londriconnect_config', 'A consulta ao LondriConnect não está configurada.');
    console.error(`[solicitacoes] situacao: LondriConnect falhou: ${e?.name} ${e?.message}`);
    return erro(res, 502, 'londriconnect', 'Não foi possível consultar o LondriConnect agora. Tente de novo em instantes.');
  }
  if (!info) return res.status(200).json({ encontrado: false, documentoFormatado: formatarDoc(doc), aviso: 'Documento não encontrado no LondriConnect.' });

  const [carteira, analises] = await Promise.all([
    info.idNucleo ? carteiraPorIdNucleoFiltrada(info.idNucleo).catch(() => null) : null,
    analisesDoCliente({ idNucleo: info.idNucleo, cnpj: doc }).catch((e) => {
      console.error(`[solicitacoes] situacao: analises falharam: ${e?.name} ${e?.status || ''}`);
      return null;
    }),
  ]);
  const agora = Date.now();
  const boletos = boletosComSituacao(info.boletos, agora);
  const atuais = interCancelamento.itensAtuais(info.boletos);
  const servicos = servicosDoCliente(info.aplicativos);
  return res.status(200).json({
    encontrado: true,
    fonte,
    aviso,
    atualizadoEm: agora,
    documentoFormatado: formatarDoc(doc),
    razao: info.razao,
    situacao: info.status,
    cidadeUf: info.cidadeUf,
    servicos,
    plano: planoGestorRotulo(info.aplicativos) || '',
    gerente: carteira?.gerente || '',
    versao: info.versaoSistema || '',
    clienteDesde: info.clienteDesde,
    contrato: info.contrato,
    boletos,
    pendentes: boletos.filter((b) => b.situacao === 'Vencido').length,
    itens: atuais ? atuais.itens.map((i) => ({ nome: i.nome, valor: i.valor })) : [],
    itensDoBoleto: atuais?.vencimento || null,
    analises: analises
      ? analises.slice(0, 30).map((a) => ({
          url: a.url, nome: a.nome, status: a.status, cor: a.cor, encerrada: a.encerrada, cancelada: a.cancelada,
          criadaEm: a.criadaEm, fechadaEm: a.fechadaEm, dias: a.dias, paradaHa: a.paradaHa,
          jira: a.jira, jiraStatus: a.jiraStatus, produto: a.produto, tipo: a.tipo,
        }))
      : null,
  });
}

// ── Envio ─────────────────────────────────────────────────────────────────

function huggyUrlSegura(v) {
  const u = String(v || '').trim();
  return /^https:\/\/(www\.)?huggy\.app\/[\w\-./?=&#%]{0,280}$/.test(u) ? u : '';
}

export async function enviarSolicitacao(req, res, sessao) {
  if (muitosEnvios(sessao.email)) return erro(res, 429, 'muitos_envios', 'Muitas solicitações em pouco tempo. Aguarde alguns minutos.');
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: 4 * 1024 * 1024 });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  const doc = String(corpo?.doc || '').replace(/\D/g, '');
  const docOpcional = corpo?.tipo === 'squad' || corpo?.tipo === 'comercial';
  if (!documentoValido(doc) && !(docOpcional && !doc)) {
    return erro(res, 400, 'documento_invalido', docOpcional ? 'CPF ou CNPJ inválido. Corrija ou deixe em branco.' : 'Informe o CPF ou CNPJ do cliente.');
  }
  const huggyUrl = huggyUrlSegura(corpo.huggyUrl);
  const autor = { nome: texto(sessao.nome, 80) || sessao.email, email: sessao.email };

  try {
    if (corpo.tipo === 'analise') return await enviarAnalise(res, corpo, doc, huggyUrl, autor);
    if (corpo.tipo === 'cancelamento') return await enviarCancelamento(res, corpo, doc, huggyUrl, autor);
    if (corpo.tipo === 'financeiro' || corpo.tipo === 'cs') return await enviarSlack(res, corpo, doc, huggyUrl, autor);
    if (corpo.tipo === 'squad') return await enviarSquad(res, corpo, doc, huggyUrl, autor);
    if (corpo.tipo === 'comercial') return await enviarComercial(res, corpo, doc, huggyUrl, autor);
    return erro(res, 400, 'tipo_invalido', 'Tipo de solicitação inválido.');
  } catch (e) {
    if (e instanceof ErroConfigSlack) {
      console.error(`[solicitacoes] ${e.message}`);
      return erro(res, 500, 'slack_nao_configurado', 'Envio ao Slack não configurado no servidor. Avise a gestão do CS.');
    }
    if (e instanceof ErroSlack) {
      console.error(`[solicitacoes] slack=${e.codigo}`);
      const msg = e.codigo === 'not_in_channel' || e.codigo === 'channel_not_found'
        ? 'O bot do Slack não está no canal de destino. Avise a gestão do CS.'
        : 'Falha ao enviar para o Slack. Tente de novo.';
      return erro(res, 502, 'erro_slack', msg);
    }
    if (e instanceof ErroConfigLondriConnect) throw e;
    throw e;
  }
}

/** Abre o envio de um arquivo grande direto para o Drive (ver drive.js). */
export async function abrirEnvioParaDrive(req, res, sessao) {
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: 8 * 1024 });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  const doc = String(corpo?.doc || '').replace(/\D/g, '');
  if (!documentoValido(doc)) return erro(res, 400, 'documento_invalido', 'Informe o CPF ou CNPJ do cliente antes de enviar o arquivo.');
  const nome = texto(corpo?.nome, 400);
  if (!nome) return erro(res, 400, 'nome', 'Arquivo sem nome.');
  const tamanho = Number(corpo?.tamanho);
  if (!Number.isSafeInteger(tamanho) || tamanho < 1) return erro(res, 400, 'tamanho', 'O arquivo está vazio.');
  if (tamanho > MAX_BYTES_DRIVE) return erro(res, 400, 'tamanho', 'O arquivo passa de 5 GB.');
  if (muitosEnvios(`drive:${sessao.email}`)) return erro(res, 429, 'muitos_envios', 'Muitos envios em pouco tempo. Aguarde alguns minutos.');
  try {
    const url = await abrirEnvioDrive({
      doc,
      razao: texto(corpo?.razao, 160),
      nome,
      mime: texto(corpo?.mime, 120),
      tamanho,
      autor: { nome: texto(sessao.nome, 80) || sessao.email, email: sessao.email },
    });
    return res.status(200).json({ url });
  } catch (e) {
    if (e instanceof ErroConfigDrive) {
      console.error(`[solicitacoes] drive: ${e.message}`);
      return erro(res, 503, 'drive_nao_conectado', 'O Google Drive não está conectado. Avise a gestão do CS.');
    }
    if (e instanceof ErroGoogle) {
      const motivo = e.corpo?.error?.errors?.[0]?.reason || '';
      console.error(`[solicitacoes] drive=${e.status} ${motivo}`);
      if (motivo === 'storageQuotaExceeded') return erro(res, 502, 'drive_cheio', 'O Google Drive está sem espaço. Avise a gestão do CS.');
      return erro(res, 502, 'erro_drive', 'Falha ao falar com o Google Drive. Tente de novo.');
    }
    throw e;
  }
}

/** Anexos do formulário (imagem ou PDF). Devolve { anexos } ou { problema }. */
function anexosDoFormulario(c) {
  const anexos = Array.isArray(c.anexos) ? c.anexos.slice(0, MAX_ANEXOS) : [];
  for (const a of anexos) {
    if (!MIME_ANEXO.has(a?.mime) || typeof a.base64 !== 'string') return { problema: 'Anexo inválido (use imagem ou PDF).' };
    if (a.base64.length * 0.75 > MAX_BYTES_ANEXO) return { problema: 'Cada anexo pode ter no máximo 1,5 MB.' };
  }
  return { anexos };
}
const nomeAnexo = (a, i) => texto(a.nome, 100).replace(/[^\w.\- ]/g, '_') || `anexo-${i + 1}`;

async function enviarAnalise(res, c, doc, huggyUrl, autor) {
  const produto = OPCOES_ANALISE.produtos[c.produto] ? c.produto : null;
  if (!produto) return erro(res, 400, 'produto', 'Escolha o produto.');
  const titulo = texto(c.titulo, 120);
  if (titulo.length < 5) return erro(res, 400, 'titulo', 'Escreva um título curto para a análise.');
  const descricao = texto(c.descricao, 8000);
  if (descricao.length < 20) return erro(res, 400, 'descricao', 'Descreva o problema com mais detalhes.');
  const ambiente = OPCOES_ANALISE.ambientes[c.ambiente] ? c.ambiente : null;
  if (!ambiente) return erro(res, 400, 'ambiente', 'Escolha o ambiente (Nuvem ou Local).');
  const tipo = OPCOES_ANALISE.tipos[c.tipoSolicitacao] ? c.tipoSolicitacao : null;
  if (!tipo) return erro(res, 400, 'tipo', 'Escolha o tipo de solicitação.');
  const prioridade = OPCOES_ANALISE.prioridades[c.prioridade] ? c.prioridade : null;
  if (!prioridade) return erro(res, 400, 'prioridade', 'Escolha a prioridade.');
  const origem = OPCOES_ANALISE.origens[c.origemAnalise] ? c.origemAnalise : 'Atendimento';
  const { anexos, problema } = anexosDoFormulario(c);
  if (problema) return erro(res, 400, 'anexo', problema);

  const info = await dadosClientePorDocumento(doc).catch(() => null);
  // O atendente pode corrigir razão social e ID Núcleo (vêm do cadastro, editáveis).
  const razao = texto(c.razao, 160) || info?.razao || '';
  if (!razao) return erro(res, 400, 'razao', 'Informe a razão social do cliente.');
  const idNucleoDigitado = Number(String(c.idNucleo ?? '').replace(/\D/g, ''));
  const idNucleo = idNucleoDigitado > 0 ? idNucleoDigitado : info?.idNucleo || null;
  // Contato do cliente (IT-SUP-002, obrigatório): vai na descrição para o retorno da análise.
  const quemRelatou = texto(c.quemRelatou, 120);
  if (quemRelatou.length < 2) return erro(res, 400, 'contato', 'Informe o nome do contato do cliente.');
  const contatoEmail = texto(c.contatoEmail, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contatoEmail)) return erro(res, 400, 'contato', 'Informe um e-mail válido do contato.');
  const whats = String(c.contatoWhats ?? '').replace(/\D/g, '');
  if (whats.length < 10 || whats.length > 13) return erro(res, 400, 'contato', 'Informe o WhatsApp do contato com DDD.');
  const huggyId = /^[0-9A-Za-z_-]{1,40}$/.test(String(c.huggyId ?? '')) ? String(c.huggyId) : '';
  const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

  // Descrição primeiro (é o que vai para o Jira); dados de origem no fim.
  const arquivos = arquivosDoFormulario(c.arquivosDrive);
  const linhas = [
    descricao,
    ...(arquivos.length ? ['', 'Arquivos no Google Drive:', ...arquivos.map((a) => `• [${a.nome}](${a.link})`)] : []),
    '',
    'Contato do cliente (confirmado no atendimento):',
    `• Nome: ${quemRelatou}`,
    `• E-mail: ${contatoEmail}`,
    `• WhatsApp: ${texto(c.contatoWhats, 20)}`,
    '',
    '---',
    `_Aberta pela extensão do atendimento em ${quando}, por ${autor.nome} (${autor.email})._`,
  ];
  if (huggyUrl) linhas.push(`_Atendimento no Huggy: ${huggyUrl}_`);

  const campos = [
    { id: ANALISE.CLIENTE, value: razao },
    { id: ANALISE.CNPJ, value: doc },
    { id: ANALISE.PRODUTO, value: OPCOES_ANALISE.produtos[produto] },
    { id: ANALISE.TIPO, value: OPCOES_ANALISE.tipos[tipo] },
    { id: ANALISE.ORIGEM, value: OPCOES_ANALISE.origens[origem] },
    { id: ANALISE.AMBIENTE, value: OPCOES_ANALISE.ambientes[ambiente] },
  ];
  if (idNucleo) campos.push({ id: ANALISE.ID_NUCLEO, value: idNucleo });
  const versao = texto(c.versao, 60);
  const nrSerie = texto(c.nrSerie, 60);
  const emailLogin = texto(c.emailLogin, 160);
  if (versao) campos.push({ id: ANALISE.VERSAO, value: versao });
  if (nrSerie) campos.push({ id: ANALISE.NR_SERIE, value: nrSerie });
  if (emailLogin) campos.push({ id: ANALISE.EMAIL, value: emailLogin });

  const criada = await criarTaskAnaliseIssue({
    // IT-SUP-002: o ID da conversa do Huggy vai no título.
    name: `${produto} - ${razao} - ${titulo}`.slice(0, huggyId ? 230 : 250) + (huggyId ? ` — HUGGY #${huggyId}` : ''),
    markdown_description: linhas.join('\n'),
    status: 'novo pedido',
    priority: OPCOES_ANALISE.prioridades[prioridade],
    custom_fields: campos,
  });
  // Solicitante = quem está abrindo (usuário do ClickUp com o mesmo e-mail do login da extensão).
  let solicitante = false;
  const membro = await membroPorEmail(autor.email).catch(() => null);
  if (membro) {
    solicitante = await gravarCampo(criada.id, ANALISE.SOLICITANTE, { add: [membro], rem: [] })
      .then(() => true)
      .catch((e) => {
        console.error(`[solicitacoes] solicitante falhou em ${criada.id}: ${e?.status || e?.name}`);
        return false;
      });
  }
  let anexados = 0;
  for (const [i, a] of anexos.entries()) {
    try {
      await anexarArquivoTask(criada.id, { nomeArquivo: nomeAnexo(a, i), mimeType: a.mime, base64: a.base64 });
      anexados += 1;
    } catch (e) {
      console.error(`[solicitacoes] anexo falhou em ${criada.id}: ${e?.status || e?.name}`);
    }
  }
  return res.status(200).json({
    ok: true,
    tipo: 'analise',
    link: criada.url || `https://app.clickup.com/t/${criada.id}`,
    anexados,
    anexosFalharam: anexos.length - anexados,
    solicitante,
    lista: LISTA_ANALISES_ISSUE,
  });
}

async function enviarCancelamento(res, c, doc, huggyUrl, autor) {
  const origem = c.origem === 'interno' ? 'interno' : 'atendimento';
  const setor = origem === 'interno' ? texto(c.setor, 60) : '';
  if (origem === 'interno' && !setor) return erro(res, 400, 'setor', 'Informe de qual setor veio o pedido.');
  const servicos = Array.isArray(c.servicos) ? [...new Set(c.servicos.map((s) => texto(s, 80)).filter(Boolean))].slice(0, 30) : [];
  const motivo = texto(c.motivo, 4000);
  const r = await registrarMencaoCancelamento({ doc, servicos, motivo, origem, setor, abertoPor: autor, huggyUrl });
  return res.status(200).json({ ok: true, tipo: 'cancelamento', existente: r.existente, gerente: r.gerente });
}

async function enviarSlack(res, c, doc, huggyUrl, autor) {
  const destino = c.tipo;
  const rotulo = ASSUNTOS[destino][c.assunto];
  if (!rotulo) return erro(res, 400, 'assunto', 'Escolha o assunto.');
  const detalhe = texto(c.detalhe, 3000);
  if (detalhe.length < 5) return erro(res, 400, 'detalhe', 'Descreva a solicitação.');
  const urgente = c.urgente === true;
  const { anexos, problema } = destino === 'financeiro' ? anexosDoFormulario(c) : { anexos: [] };
  if (problema) return erro(res, 400, 'anexo', problema);
  if (c.assunto === 'comprovante' && !anexos.length) return erro(res, 400, 'anexo', 'Anexe o comprovante de pagamento (imagem ou PDF).');

  const info = await dadosClientePorDocumento(doc).catch(() => null);
  const carteira = destino === 'cs' && info?.idNucleo ? await carteiraPorIdNucleoFiltrada(info.idNucleo).catch(() => null) : null;
  const slackId = await usuarioSlackPorEmail(autor.email).catch(() => null);
  const quem = slackId ? `<@${slackId}>` : escaparSlack(autor.nome);
  const cliente = `${escaparSlack(info?.razao || 'Cliente não localizado')} — ${formatarDoc(doc)}${info?.idNucleo ? ` (ID Núcleo ${info.idNucleo})` : ''}`;

  const linhas = [
    `${urgente ? '*URGENTE* · ' : ''}*Solicitação ${destino === 'cs' ? 'ao CS' : 'ao financeiro'}: ${rotulo}*`,
    `*Cliente:* ${cliente}`,
  ];
  if (carteira?.gerente) linhas.push(`*Gerente de contas:* ${await gerenteNoSlack(carteira.gerente)}`);
  linhas.push(`*Aberto por:* ${quem}`);
  if (huggyUrl) linhas.push(`*Atendimento:* <${huggyUrl}|abrir no Huggy>`);
  linhas.push(`*Detalhe:*\n${escaparSlack(detalhe)}`);
  linhas.push('_Respondam nesta thread para quem abriu ser notificado._');

  const r = await postarSlack({ destino, texto: linhas.join('\n'), nomeAutor: autor.nome });
  // A mensagem já foi: anexo que falhar é avisado no painel, sem reenviar tudo.
  let falharam = 0;
  for (const [i, a] of anexos.entries()) {
    try {
      await anexarNaThread({ canal: r.canal, ts: r.ts, nome: nomeAnexo(a, i), mime: a.mime, base64: a.base64 });
    } catch (e) {
      falharam += 1;
      console.error(`[solicitacoes] anexo slack falhou: ${e?.codigo || e?.name}`);
    }
  }
  return res.status(200).json({ ok: true, tipo: destino, link: r.link, marcado: !!slackId, anexosFalharam: falharam });
}

/**
 * E-mail do Slack de cada gerente de contas (nomes de GERENTE_OPCOES, em
 * clickup.js). Gerente novo entra aqui para ser mencionado; sem isso, a
 * mensagem sai só com o nome.
 */
const EMAIL_GERENTE = new Map([
  ['gian luca', 'gianluca@londrisoft.londrina.br'],
  ['patricia carvalho', 'patriciacarvalho@londrisoft.londrina.br'],
]);

/** Gerente para a mensagem: @ do Slack quando der, senão o nome. */
async function gerenteNoSlack(nome) {
  const chave = String(nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const id = await usuarioSlackPorEmail(EMAIL_GERENTE.get(chave)).catch(() => null);
  return id ? `<@${id}>` : escaparSlack(nome);
}
export const _testesGerente = gerenteNoSlack;

/** Quem abriu, para a linha "Aberto por": @ do Slack quando a pessoa está lá. */
async function autorNoSlack(autor) {
  const id = await usuarioSlackPorEmail(autor.email).catch(() => null);
  return { marcado: !!id, quem: id ? `<@${id}>` : escaparSlack(autor.nome) };
}

/** Dúvida para o canal do squad. O cliente é opcional (dúvida geral de uso). */
async function enviarSquad(res, c, doc, huggyUrl, autor) {
  const squad = Object.hasOwn(SQUADS, String(c.produtoSquad)) ? SQUADS[c.produtoSquad] : null;
  if (!squad) return erro(res, 400, 'produto', 'Escolha o produto da dúvida.');
  const duvida = texto(c.duvida, 3000);
  if (duvida.length < 15) return erro(res, 400, 'duvida', 'Escreva a dúvida com mais detalhes.');
  canalSlack(squad.destino); // canal não configurado: avisa antes das consultas

  const [info, { quem, marcado }] = await Promise.all([
    doc ? dadosClientePorDocumento(doc).catch(() => null) : null,
    autorNoSlack(autor),
  ]);
  const linhas = [`*Dúvida do atendimento: ${c.produtoSquad}*`];
  if (doc) linhas.push(`*Cliente:* ${escaparSlack(info?.razao || 'Não localizado')} — ${formatarDoc(doc)}${info?.versaoSistema ? ` · versão ${escaparSlack(info.versaoSistema)}` : ''}`);
  linhas.push(`*Aberto por:* ${quem}`);
  if (huggyUrl) linhas.push(`*Atendimento:* <${huggyUrl}|abrir no Huggy>`);
  linhas.push('', escaparSlack(duvida), '', '_Respondam nesta thread para quem abriu ser notificado._');
  const r = await postarSlack({ destino: squad.destino, texto: linhas.join('\n'), nomeAutor: autor.nome });
  return res.status(200).json({ ok: true, tipo: 'squad', canal: squad.canal, link: r.link, marcado });
}

/** Venda nova para o comercial. Quem ainda não é cliente pode não ter CNPJ. */
async function enviarComercial(res, c, doc, huggyUrl, autor) {
  const nome = texto(c.leadNome, 120);
  if (nome.length < 2) return erro(res, 400, 'nome', 'Informe o nome de quem quer contratar.');
  const fone = String(c.leadWhats ?? '').replace(/\D/g, '');
  if (fone.length < 10 || fone.length > 13) return erro(res, 400, 'whats', 'Informe o WhatsApp com DDD.');
  const interesse = texto(c.interesse, 3000);
  if (interesse.length < 5) return erro(res, 400, 'interesse', 'Conte o que a pessoa quer contratar.');
  canalSlack('comercial');

  const [info, { quem, marcado }] = await Promise.all([
    doc ? dadosClientePorDocumento(doc).catch(() => null) : null,
    autorNoSlack(autor),
  ]);
  const empresa = texto(c.leadEmpresa, 160) || info?.razao || '';
  const linhas = [
    '*Venda nova: contato vindo do atendimento*',
    `*Contato:* ${escaparSlack(nome)} · WhatsApp ${escaparSlack(texto(c.leadWhats, 20))}`,
  ];
  if (empresa || doc) linhas.push(`*Empresa:* ${[escaparSlack(empresa), doc && formatarDoc(doc)].filter(Boolean).join(' — ')}`);
  linhas.push(`*Já é cliente:* ${info ? 'sim, com este CPF/CNPJ no cadastro' : doc ? 'este CPF/CNPJ não está no cadastro' : 'não verificado (sem CPF/CNPJ)'}`);
  linhas.push(`*Aberto por:* ${quem}`);
  if (huggyUrl) linhas.push(`*Atendimento:* <${huggyUrl}|abrir no Huggy>`);
  linhas.push(`*Interesse:*\n${escaparSlack(interesse)}`, '_Respondam nesta thread para quem abriu ser notificado._');
  const r = await postarSlack({ destino: 'comercial', texto: linhas.join('\n'), nomeAutor: autor.nome });
  return res.status(200).json({ ok: true, tipo: 'comercial', link: r.link, marcado });
}
