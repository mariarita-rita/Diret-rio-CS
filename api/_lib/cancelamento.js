// Formulário PÚBLICO de cancelamento (formulario-cancelamento.html).
//
//   GET  /api/formulario-tributario?form=cancelamento&cnpj=<só dígitos>
//        -> { encontrado, razao }   confirmação da razão social. Só CNPJ:
//           CPF nunca devolve nome (pessoa física). Nada além da razão sai.
//   POST /api/formulario-tributario?form=cancelamento   { ...respostas }
//        -> { ok, protocolo }       cria (ou atualiza) o card na lista
//           Cancelamentos, já enriquecido pelo servidor.
//
// Vive dentro de api/formulario-tributario.js só por causa do teto de 12
// Serverless Functions do plano Hobby da Vercel (os dois são formulários
// públicos, sem sessão). A lógica fica toda aqui.
//
// Sem sessão e sem token: qualquer pessoa com o link envia. Proteções:
//   - limite por IP (consulta e envio, separados);
//   - campo-isca (`site`) que gente não vê e robô preenche;
//   - tudo validado e cortado no tamanho aqui — o navegador não decide nada;
//   - contato, mensalidade etc. só ENTRAM no ClickUp, nunca saem para o
//     navegador (ver api/_lib/londriconnect.js).
// O que o cliente escreve vai para a tarefa como TEXTO do cliente — quem ler
// depois (inclusive a rotina de análise por IA) trata como dado, não instrução.

import { erro, ipCliente, lerCorpo, texto, taskIdValido, ErroCorpo } from './http.js';
import { podeEscrever } from './auth.js';
import {
  CF_CANCELAMENTO as CF,
  CSM_OPCOES,
  carteiraPorIdNucleoFiltrada,
  cancelamentosAbertosPorDocumento,
  criarTaskCancelamento,
  atualizarTask,
  criarComentario,
  gravarCampo,
  atribuirSePossivel,
  camposDaLista,
  LISTA_CANCELAMENTOS,
  CONFIRMACAO_OPCAO,
  LISTA_IMPLANTACOES_WAIPE,
  obterTaskComMarkdown,
  parseWaipeState,
} from './clickup.js';
import {
  documentoValido,
  cadastroParaFormulario,
  dadosClientePorDocumento,
  ErroConfigLondriConnect,
} from './londriconnect.js';

// ── Opções (id da opção no ClickUp ↔ chave enviada pelo formulário) ─────────

const RESPONSAVEL = {
  sim: 'bcc8ead5-9847-4e3f-a9de-44776625a320',
  nao: '2533d8de-a6c6-4576-85af-5fc12ca5021f',
};

const SERVICOS = {
  Todos: 'b1cd956e-4343-429f-a052-9910465557b1',
  Gestor: 'e781af04-c3b9-44ab-91e9-1b3b45b1f0f1',
  Unique: '7d59a1b7-644c-4924-ac92-16c55cd541be',
  Simplaz: '52a7d9ee-7782-4766-b420-ef3c614c6019',
  Analytics: 'a3f1c93f-850c-4100-9dc6-9d76028cca37',
  Bime: '259818ee-9f8b-4d53-8cc7-8426cc41726a',
  Waipe: '43b59d25-cbb7-442f-993a-f56a270dfc41',
  Outro: '1ed5a080-2c10-4896-8f7a-c2d6778a47b8',
};

/**
 * Serviços que o cliente vê no formulário. Com o CNPJ no LondriConnect, a
 * lista vem dos aplicativos do cadastro (servicosDoCliente); sem cadastro
 * (CPF, CNPJ não achado, falha), vale este catálogo. "Todos" e "Outro"
 * aparecem sempre.
 */
export const CATALOGO_SERVICOS = ['Gestor', 'Unique', 'Simplaz', 'Analytics', 'Bime', 'Waipe'];

/** Códigos internos ("nao_mapeado:X") com nome conhecido. Os demais não aparecem ao cliente. */
const CODIGO_SERVICO = {
  UNIQUE: 'Unique', UN_L0: 'Unique', UN_N2: 'Unique',
  GE_L0: 'Gestor', GE_N0: 'Gestor',
  BIMEWEB: 'Bime', BIMEAPP: 'Bime',
  ANALYTICSPRO: 'Analytics Pro',
  IA_UN: 'IA Unique',
  ASSERTIVA: 'Assertiva',
  CLASSTRIB: 'ClassTrib',
  IMPXLS: 'Importação de planilhas',
  FLOW: 'Flow',
  PHARMALINK: 'Pharmalink',
};

const NOME_PLANO = { nfe: 'NFe', basico: 'Básico', intermediario: 'Intermediário', avancado: 'Avançado' };

/** Um item de `clientes.aplicativos` -> nome amigável (ou null para esconder). */
function nomeServico(item) {
  const bruto = String(item || '').trim();
  if (!bruto) return null;
  const cod = bruto.match(/^nao_mapeado:(.*)$/i);
  if (cod) return CODIGO_SERVICO[cod[1].trim().toUpperCase()] || null;
  const n = normalizar(bruto);
  const g = n.match(/^gestor (?:plano )?(nfe|basico|intermediario|avancado) (nuvem|cloud|local)$/);
  if (g) return `Gestor — Plano ${NOME_PLANO[g[1]]} ${g[2] === 'local' ? 'Local' : 'Nuvem'}`;
  const u = bruto.match(/^unique plano (.+)$/i);
  if (u) return `Unique — Plano ${u[1].trim()}`;
  if (n === 'simplaz ativo') return 'Simplaz';
  return bruto.replace(/\s+/g, ' ');
}

const FAMILIAS = ['Gestor', 'Unique', 'Simplaz', 'Bime', 'Analytics'];

/**
 * Serviços do cadastro, em nomes que o cliente reconhece e sem repetição.
 * O genérico ("Gestor") some quando há o específico ("Gestor — Plano ...").
 */
export function servicosDoCliente(aplicativos) {
  const itens = Array.isArray(aplicativos) ? aplicativos : String(aplicativos || '').split(',');
  const nomes = [...new Set(itens.map(nomeServico).filter(Boolean))];
  const ordem = (nome) => {
    const i = ['Gestor', 'Unique', 'Simplaz', 'Analytics', 'Bime', 'Waipe'].indexOf(categoriaServico(nome));
    return i < 0 ? 99 : i;
  };
  return nomes
    .filter((nome) => !(FAMILIAS.includes(nome) && nomes.some((o) => o !== nome && o.startsWith(`${nome} `))))
    .sort((x, y) => ordem(x) - ordem(y) || x.localeCompare(y, 'pt-BR'))
    .slice(0, 30);
}

/** Serviço escrito (do cadastro ou do catálogo) -> opção do campo Serviços do ClickUp. */
export function categoriaServico(nome) {
  const n = normalizar(nome);
  if (n === 'todos') return 'Todos';
  if (/^gestor\b/.test(n)) return 'Gestor';
  if (/^(ia )?unique\b/.test(n)) return 'Unique';
  if (/^simplaz\b/.test(n)) return 'Simplaz';
  if (/^analytics\b/.test(n)) return 'Analytics';
  if (/^(ia )?bime\b/.test(n)) return 'Bime';
  if (/^waipe\b/.test(n)) return 'Waipe';
  return 'Outro';
}

/** "12.345.678/0001-90, 98.765..." -> documentos válidos, só dígitos, sem repetição. */
export function documentosDoTexto(v) {
  const pedacos = String(v || '').match(/\d[\d.\-/]*\d/g) || [];
  return [...new Set(pedacos.map((p) => p.replace(/\D/g, '')).filter((d) => documentoValido(d)))];
}

const OUTRO_CNPJ = {
  nao: { id: 'e0976f78-cdc7-4775-88df-12006c7cf7ab', rotulo: 'Não' },
  mantido: { id: 'ca4f5d65-d7cc-43ee-acfc-22d8b0879f76', rotulo: 'Sim, será mantido ativo' },
  cancelado: { id: '0fc3d95b-fa21-4626-a603-bb59eceef9c3', rotulo: 'Sim, também será cancelado' },
};

/** Fator → opção do ClickUp + a pergunta extra exibida (para a descrição). */
export const FATORES = {
  baixa: { id: 'e7ce62cf-da53-4d74-9f01-cf3f68dc1206', rotulo: 'CNPJ será baixado', pergunta: null },
  dificuldade: { id: 'd9a0e10c-d02c-4d7a-985e-b30e1fbc3678', rotulo: 'Dificuldade em operar o sistema', pergunta: 'Em qual parte do sistema sentiu mais dificuldade' },
  falhas: { id: '223491cb-d269-4c9e-87b2-192dda86b13e', rotulo: 'Falhas no serviço', pergunta: 'Qual falha aconteceu e desde quando' },
  necessidade: { id: 'f5ca94ad-88c7-4221-abb6-bcd5fb8b9dce', rotulo: 'Não atendeu minha necessidade', pergunta: 'O que sentiu falta' },
  demanda: { id: '099cb6c6-15b5-479a-8b96-627e9b2822ae', rotulo: 'Não há mais demanda para o serviço', pergunta: null },
  concorrencia: { id: '52e63133-742a-446a-8f94-82137cfae6cc', rotulo: 'Oferta melhor na concorrência', pergunta: 'Sobre a oferta ou proposta' },
  preco: { id: '7ca92b23-7053-4ae7-b1a1-331c7922c054', rotulo: 'Preço', pergunta: 'Valor que faria mais sentido' },
  suporte: { id: 'f5a5739b-f90f-4a49-ab06-236365e72bb1', rotulo: 'Suporte Técnico', pergunta: 'Experiência que não foi boa' },
  outro: { id: '5e76f3ac-592d-4535-8dc4-8509c146a008', rotulo: 'Outro', pergunta: 'Mais detalhes' },
};

const REPORTADO = { sim: 'Sim', nao: 'Não', nao_lembro: 'Não lembra' };

const ORIGEM_FORMULARIO = '27b1ab3f-3fa0-4d9c-8f9f-96c43ca94af0';

/** Opção do campo "Gerente de contas" da lista Cancelamentos, pelo primeiro nome. */
const GERENTE_OPCAO = {
  gian: '5510cdac-6ca7-4b44-9efd-9233b522fe04',
  lucineia: '2fbe18c3-c41c-410e-b2b1-45f591acb0ed',
  patricia: '383c290f-6a49-4dce-b3e4-b7a8a6bf239e',
};

const STATUS_PEDIDO = 'pedido de cancelamento';

// ── Plano Gestor, backup, boletos e multa ─────────────────────────────────

/** Opções do campo "Plano Gestor" da lista Cancelamentos (mesmos rótulos da Carteira CSM). */
const PLANO_GESTOR_OPCAO = {
  'nfe local': '18678ee4-2a9e-4c27-ba4e-5ba8d13d2596',
  'nfe cloud': '54b15f5c-9159-42ff-87dd-bd212d238482',
  'basico local': '974f34b7-080b-498e-9e13-c5c5541b43d1',
  'basico cloud': 'a388cae9-f670-418a-8017-4744b93aa4f0',
  'intermediario local': '390a9376-d716-40a8-9094-2d9fa786f3ab',
  'intermediario cloud': 'c139c202-2a82-4b68-a336-178551bb4f45',
  'avancado local': 'a596adbf-29c1-4096-871d-b68609c5e68f',
  'avancado cloud': '89ba2d8c-823e-462f-9d00-eabd4c0cb332',
  gerenciamento: 'bc985363-fca8-4604-9e37-fce9289f98d7',
};

const BOLETO_SITUACAO = {
  Pago: '11367070-7195-4439-8b6a-718964678b4e',
  'A vencer': '2e5cfb62-2264-4b6e-9ee7-857f0e570bd9',
  Vencido: 'c7234c5d-b129-4949-a527-3a1f3abcbf21',
  Cancelado: '64956a7e-85d8-468a-b627-92a5bb57c44b',
};

/** Percentual da multa sobre as mensalidades restantes do contrato. */
export const PERCENTUAL_MULTA = 0.3;
/** Pedido até este dia do mês: o boleto do mês atual não é cobrado. */
export const DIA_LIMITE_SEM_BOLETO_DO_MES = 3;

export function normalizar(v) {
  return String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Rótulo do Plano Gestor lido dos aplicativos do LondriConnect (fonte do
 * plano; da Carteira CSM só vêm mensalidade e gerente). Formatos que existem
 * na base: "Gestor Plano Basico Nuvem", "Gestor Plano Nfe Local",
 * "Gestor Intermediario Local" (sem "Plano"). Só "Gestor" ou
 * "nao_mapeado:GE_L0" não dizem o plano -> null (o gerente preenche no painel).
 */
export function planoGestorRotulo(aplicativos) {
  const m = normalizar(aplicativos).match(/gestor (?:plano )?(nfe|basico|intermediario|avancado)\s*(nuvem|cloud|local)/);
  if (!m) return null;
  const nomes = { nfe: 'NFe', basico: 'Basico', intermediario: 'Intermediario', avancado: 'Avançado' };
  return `${nomes[m[1]]} ${m[2] === 'local' ? 'Local' : 'Cloud'}`;
}

/**
 * Backup pelo fluxo de cancelamento: SÓ Gestor em plano nuvem/cloud (NFe,
 * Básico, Intermediário ou Avançado Cloud). Plano local, Unique (sempre local)
 * e os demais produtos não passam por aqui — backup de sistema local é
 * responsabilidade do cliente, e pedidos específicos de outros produtos vão
 * pelo fluxo interno normal. O painel usa isto para travar o botão.
 */
export function planoPermiteBackup(planoRotulo) {
  const n = normalizar(planoRotulo);
  return /^(nfe|basico|intermediario|avancado) (cloud|nuvem)$/.test(n);
}

export function partesBrasilia(ms) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
  const [ano, mes, dia] = f.format(new Date(ms)).split('-').map(Number);
  return { ano, mes, dia, iso: `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}` };
}
const dataBr = (iso) => String(iso).slice(0, 10).split('-').reverse().join('/');
const reais = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function situacaoBoleto(b, hojeIso) {
  if (b.cancelado) return 'Cancelado';
  if (b.pago) return 'Pago';
  return b.vencimento < hojeIso ? 'Vencido' : 'A vencer';
}

/**
 * Sugestão de cobrança no dia do pedido, pela regra padrão (o gerente decide):
 *  - boleto vence no mês = referente ao mês (o contrato é anual, cobrado por mês);
 *  - pedido nos dias 1 a 3: cancela o boleto do mês e bloqueia o acesso já;
 *  - a partir do dia 4: o boleto do mês é devido e o cliente usa até o fim do mês;
 *  - boleto vencido antes do pedido e não pago: devido;
 *  - multa: 30% das mensalidades restantes até o fim do contrato, só no 1º ano
 *    de cliente (depois disso, "fora do período de multa").
 */
export function analisarCobranca({ agoraMs, boletos = [], contrato = null, clienteDesde = null, mensalidade = 0 }) {
  const hoje = partesBrasilia(agoraMs);
  const prefixoMes = hoje.iso.slice(0, 7);
  const ativos = boletos.filter((b) => !b.cancelado);
  const linhas = [];

  const ultimo = boletos[0]
    ? { vencimento: boletos[0].vencimento, valor: boletos[0].valor, situacao: situacaoBoleto(boletos[0], hoje.iso) }
    : null;

  const doMes = ativos.filter((b) => b.vencimento.startsWith(prefixoMes));
  if (!boletos.length) {
    linhas.push('Nenhum boleto encontrado no LondriConnect para este documento — conferir com o financeiro.');
  } else if (!doMes.length) {
    linhas.push('Nenhum boleto com vencimento neste mês no LondriConnect — conferir com o financeiro.');
  } else {
    for (const b of doMes) {
      const sit = situacaoBoleto(b, hoje.iso);
      const ref = `boleto do mês (venc. ${dataBr(b.vencimento)}, ${reais(b.valor)}, ${sit.toLowerCase()})`;
      if (hoje.dia <= DIA_LIMITE_SEM_BOLETO_DO_MES && !b.pago) {
        linhas.push(`Pedido no dia ${hoje.dia}: pela regra, cancelar o ${ref} e bloquear o acesso já.`);
      } else if (b.pago) {
        linhas.push(`O ${ref} já está pago; o cliente pode usar até o fim do mês.`);
      } else {
        linhas.push(`O ${ref} é devido: o cliente pode usar o sistema até o fim do mês.`);
      }
    }
  }

  const anteriores = ativos.filter((b) => !b.pago && b.vencimento < hoje.iso && !b.vencimento.startsWith(prefixoMes));
  if (anteriores.length) {
    const total = anteriores.reduce((s, b) => s + b.valor, 0);
    linhas.push(`${anteriores.length} boleto(s) de meses anteriores em aberto, total ${reais(total)} — devidos, cobrar normalmente.`);
  }

  let multa = null;
  const umAnoMs = 365 * 24 * 3600 * 1000;
  if (!contrato?.fim) {
    linhas.push('Contrato sem data de fim no LondriConnect — multa não calculada.');
  } else if (clienteDesde && agoraMs - clienteDesde >= umAnoMs) {
    linhas.push(`Cliente desde ${new Date(clienteDesde).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} (mais de 1 ano): fora do período de multa.`);
  } else {
    const fim = partesBrasilia(contrato.fim);
    const meses = Math.max(0, (fim.ano * 12 + fim.mes) - (hoje.ano * 12 + hoje.mes));
    if (!mensalidade) {
      linhas.push(`Contrato até ${dataBr(fim.iso)} (${meses} mensalidade(s) restantes), mas sem mensalidade na Carteira CSM — multa não calculada.`);
    } else {
      multa = Math.round(PERCENTUAL_MULTA * mensalidade * meses * 100) / 100;
      linhas.push(`Multa estimada: 30% × ${meses} mensalidade(s) restantes de ${reais(mensalidade)} (contrato até ${dataBr(fim.iso)}) = ${reais(multa)}.`);
    }
  }

  linhas.push('Sugestão pela regra padrão (vencimentos dias 4 e 15). Exceções ficam a critério do gerente.');
  return { ultimo, multa, texto: linhas.join('\n') };
}

// ── Limite por IP (mesmo padrão de api/login.js) ──────────────────────────

const MAX_ENTRADAS = 5000;
function limitador(janelaMs, max) {
  const mapa = new Map();
  return function estourou(ip) {
    const agora = Date.now();
    if (mapa.size > MAX_ENTRADAS) mapa.clear();
    const reg = mapa.get(ip);
    if (!reg || agora - reg.inicio > janelaMs) {
      mapa.set(ip, { inicio: agora, total: 1 });
      return false;
    }
    reg.total += 1;
    return reg.total > max;
  };
}
const limiteConsulta = limitador(10 * 60 * 1000, 30);
const limiteEnvio = limitador(60 * 60 * 1000, 5);

// ── Entrada ────────────────────────────────────────────────────────────────

export async function tratarFormularioCancelamento(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') return await consultarCnpj(req, res);
    if (req.method === 'POST') return await enviar(req, res);
    return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido.');
  } catch (e) {
    if (e instanceof ErroConfigLondriConnect) {
      console.error('[cancelamento] SUPABASE_LONDRICONNECT_KEY ausente.');
    } else {
      console.error('[cancelamento] falha:', e?.name, e?.message);
    }
    return erro(res, 500, 'erro_interno', 'Não foi possível registrar agora — tente de novo em instantes.');
  }
}

async function consultarCnpj(req, res) {
  if (limiteConsulta(ipCliente(req))) {
    return erro(res, 429, 'muitas_tentativas', 'Muitas consultas seguidas. Aguarde alguns minutos.');
  }
  const doc = String(req.query?.cnpj || '').replace(/\D/g, '');
  if (!documentoValido(doc)) return erro(res, 400, 'documento_invalido', 'CPF ou CNPJ inválido.');
  // CPF: segue sem confirmação (não expomos nome de pessoa física).
  if (doc.length === 11) return res.status(200).json({ encontrado: false, razao: null });
  // Só razão social e nomes de produtos saem daqui: nada de contato ou valor.
  const cad = await cadastroParaFormulario(doc);
  if (!cad) return res.status(200).json({ encontrado: false, razao: null, servicos: [] });
  return res.status(200).json({ encontrado: true, razao: cad.razao, servicos: servicosDoCliente(cad.aplicativos) });
}

const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;

/** Valida e saneia o corpo. Devolve { erro } ou { dados }. */
export function validarCancelamento(c) {
  const doc = String(c.documento || '').replace(/\D/g, '');
  if (!documentoValido(doc)) return { erro: 'Informe um CPF ou CNPJ válido.' };

  const nome = texto(c.nome, 120);
  if (!nome) return { erro: 'Informe seu nome.' };
  const email = texto(c.email, 160);
  if (!RE_EMAIL.test(email)) return { erro: 'Informe um e-mail válido.' };
  const telefone = texto(c.telefone, 30);
  const telDigitos = telefone.replace(/\D/g, '');
  if (telDigitos.length < 10 || telDigitos.length > 13) return { erro: 'Informe um telefone com DDD.' };
  const horario = texto(c.horario, 80);

  if (!RESPONSAVEL[c.responsavel]) return { erro: 'Informe se você é o responsável pela empresa.' };

  // Nomes livres (vêm do cadastro do cliente): só texto curto; a opção do
  // ClickUp sai de categoriaServico, e o nome exato vai para a descrição.
  const servicos = Array.isArray(c.servicos)
    ? [...new Set(c.servicos.map((s) => texto(s, 80)).filter(Boolean))].slice(0, 30)
    : [];
  if (!servicos.length) return { erro: 'Selecione os serviços que deseja cancelar.' };
  const servicoOutro = servicos.includes('Outro') ? texto(c.servicoOutro, 120) : '';
  if (servicos.includes('Outro') && !servicoOutro) return { erro: 'Conte qual é o outro serviço.' };

  if (!OUTRO_CNPJ[c.outroCnpj]) return { erro: 'Informe se você possui outro CNPJ conosco.' };
  let outrosCnpjs = '';
  if (c.outroCnpj !== 'nao') {
    const docs = documentosDoTexto(c.outrosCnpjs).filter((d) => d !== doc).slice(0, 10);
    if (!docs.length) return { erro: 'Informe o outro CNPJ (ou CPF) que você possui conosco.' };
    outrosCnpjs = docs.map(formatarDoc).join(', ');
  }

  const fator = FATORES[c.fator] ? c.fator : null;
  if (!fator) return { erro: 'Selecione o fator de cancelamento.' };
  const detalhe = texto(c.detalhe, 2000);
  const dataBaixa = fator === 'baixa' && RE_DATA.test(String(c.dataBaixa || '')) ? String(c.dataBaixa) : '';
  const reportado = fator === 'falhas' && REPORTADO[c.reportado] ? c.reportado : '';

  const motivo = texto(c.motivo, 4000);
  if (motivo.length < 5) return { erro: 'Descreva o motivo do cancelamento.' };
  const continuar = texto(c.continuar, 2000);

  if (c.termoBackup !== true || c.termoBloqueio !== true) {
    return { erro: 'Confirme os dois termos de ciência.' };
  }

  return {
    dados: {
      doc,
      razaoInformada: texto(c.razaoInformada, 160),
      nome, email, telefone, horario,
      responsavel: c.responsavel,
      servicos, servicoOutro,
      outroCnpj: c.outroCnpj, outrosCnpjs,
      fator, detalhe, dataBaixa, reportado,
      motivo, continuar,
    },
  };
}

function dataBrParaMs(iso) {
  // Meio-dia de Brasília: evita a data "voltar um dia" ao exibir em UTC-3.
  return Date.parse(`${iso}T12:00:00-03:00`);
}

export function formatarDoc(doc) {
  if (doc.length === 14) return doc.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  return doc.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
}

export function opcaoGerente(nomeGerente) {
  const primeiro = String(nomeGerente || '').trim().split(/\s+/)[0].toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '');
  return GERENTE_OPCAO[primeiro] || null;
}

export function usuarioGerente(nomeGerente) {
  const primeiro = String(nomeGerente || '').trim().split(/\s+/)[0].toLowerCase();
  const achado = CSM_OPCOES.find((o) => o.nome.toLowerCase().startsWith(primeiro));
  return achado ? achado.id : null;
}

/** Texto da descrição: respostas do cliente, legíveis para o gerente. */
export function montarDescricao(d, razao, protocoloData) {
  const f = FATORES[d.fator];
  const linhas = [
    `**Pedido de cancelamento enviado pelo cliente** em ${protocoloData}.`,
    '',
    `- **Empresa:** ${razao || '(não localizada no LondriConnect)'} — ${formatarDoc(d.doc)}`,
    `- **Solicitante:** ${d.nome} (${d.responsavel === 'sim' ? 'responsável/sócio/dono' : 'NÃO é o responsável — diz que o responsável pediu; confirmar autorização'})`,
    `- **Contato:** ${d.email} · ${d.telefone}${d.horario ? ` · melhor horário: ${d.horario}` : ''}`,
    `- **Serviços a cancelar:** ${d.servicos.join(', ')}${d.servicoOutro ? ` (outro: ${d.servicoOutro})` : ''}`,
    `- **Outro CNPJ:** ${OUTRO_CNPJ[d.outroCnpj].rotulo}${d.outrosCnpjs ? ` — ${d.outrosCnpjs}` : ''}`,
    `- **Fator:** ${f.rotulo}`,
  ];
  if (d.dataBaixa) linhas.push(`- **Data prevista da baixa:** ${d.dataBaixa.split('-').reverse().join('/')}`);
  if (d.reportado) linhas.push(`- **Já reportou nos nossos canais:** ${REPORTADO[d.reportado]}`);
  if (d.detalhe) linhas.push(`- **${f.pergunta || 'Detalhe'}:** ${d.detalhe}`);
  linhas.push('', '**Motivo nas palavras do cliente:**', '', `> ${d.motivo.replace(/\n/g, '\n> ')}`);
  if (d.continuar) {
    linhas.push('', '**O que faria o cliente continuar:**', '', `> ${d.continuar.replace(/\n/g, '\n> ')}`);
  }
  linhas.push('', '_Termos de ciência (backup de sistema local e bloqueio do acesso) aceitos no envio._');
  return linhas.join('\n');
}

/** Campos personalizados de um envio (formulário + enriquecimento). */
export function montarCampos(d, info, carteira, agoraMs) {
  const campos = [
    { id: CF.CNPJ, value: d.doc },
    { id: CF.SOLICITANTE, value: d.nome },
    { id: CF.EMAIL, value: d.email },
    { id: CF.TELEFONE, value: d.telefone },
    { id: CF.RESPONSAVEL, value: RESPONSAVEL[d.responsavel] },
    { id: CF.SERVICOS, value: opcoesServicos(d.servicos) },
    { id: CF.OUTRO_CNPJ, value: OUTRO_CNPJ[d.outroCnpj].id },
    { id: CF.FATOR, value: FATORES[d.fator].id },
    { id: CF.ACEITE, value: agoraMs, value_options: { time: true } },
    { id: CF.ORIGEM, value: ORIGEM_FORMULARIO },
    // Formulário preenchido pelo próprio cliente = pedido formal nesta data.
    { id: CF.DATA_CONSIDERADA, value: agoraMs, value_options: { time: true } },
  ];
  if (d.horario) campos.push({ id: CF.HORARIO, value: d.horario });
  if (d.outrosCnpjs) campos.push({ id: CF.OUTROS_CNPJS, value: d.outrosCnpjs });
  if (d.dataBaixa) campos.push({ id: CF.DATA_BAIXA, value: dataBrParaMs(d.dataBaixa) });
  const detalhe = [d.detalhe, d.reportado ? `Já reportou nos nossos canais: ${REPORTADO[d.reportado]}` : '']
    .filter(Boolean).join('\n');
  if (detalhe) campos.push({ id: CF.DETALHE, value: detalhe });
  if (d.continuar) campos.push({ id: CF.CONTINUAR, value: d.continuar });
  campos.push(...camposEnriquecimento(info, carteira, { agoraMs, servicos: d.servicos }));
  return campos;
}

/** Serviços escritos -> opções (sem repetição) do campo "Serviços a cancelar". */
export function opcoesServicos(servicos) {
  return [...new Set((servicos || []).map((s) => SERVICOS[categoriaServico(s)]))];
}

/**
 * Campos que vêm do LondriConnect e da Carteira CSM (cadastro, plano, gerente,
 * valor dos serviços e cobrança). Usado pelo formulário, pela menção no
 * atendimento e pelo recálculo do painel.
 */
export function camposEnriquecimento(info, carteira, { agoraMs, servicos = [], valorServicos = null }) {
  const campos = [];
  if (info) {
    if (info.idNucleo) campos.push({ id: CF.ID_NUCLEO, value: info.idNucleo });
    if (info.status) campos.push({ id: CF.SITUACAO_NUCLEO, value: info.status });
    if (info.aplicativos) campos.push({ id: CF.APLICATIVOS, value: info.aplicativos.slice(0, 500) });
    if (info.clienteDesde) campos.push({ id: CF.CLIENTE_DESDE, value: info.clienteDesde });
    if (info.cidadeUf) campos.push({ id: CF.CIDADE_UF, value: info.cidadeUf });
  }
  if (carteira) {
    campos.push({ id: CF.CARTEIRA_URL, value: carteira.url });
    if (carteira.mrr > 0) campos.push({ id: CF.MENSALIDADE, value: carteira.mrr });
    const g = opcaoGerente(carteira.gerente);
    if (g) campos.push({ id: CF.GERENTE, value: g });
  }

  const plano = planoGestorRotulo(info?.aplicativos);
  if (plano) campos.push({ id: CF.PLANO_GESTOR, value: PLANO_GESTOR_OPCAO[normalizar(plano)] });

  if (info) {
    if (info.contrato?.inicio) campos.push({ id: CF.CONTRATO_INICIO, value: info.contrato.inicio });
    if (info.contrato?.fim) campos.push({ id: CF.CONTRATO_FIM, value: info.contrato.fim });
    const valor = valorServicos !== null && valorServicos !== undefined
      ? { valor: valorServicos, fonte: 'manual' }
      : valorDosServicos({ boletos: info.boletos, servicos, mensalidade: carteira?.mrr || 0 });
    if (valor.valor > 0 && valor.fonte !== 'manual') campos.push({ id: CF.VALOR_SERVICOS, value: valor.valor });
    campos.push(...camposCobranca(info, { agoraMs, mensalidade: valor.valor, fonteValor: valor.fonte }));
  }
  return campos;
}

/** Boleto, multa e sugestão de cobrança para uma data de pedido e um valor de mensalidade. */
export function camposCobranca(info, { agoraMs, mensalidade, fonteValor = null }) {
  const campos = [];
  const cobranca = analisarCobranca({
    agoraMs,
    boletos: info.boletos,
    contrato: info.contrato,
    clienteDesde: info.clienteDesde,
    mensalidade: mensalidade || 0,
  });
  if (cobranca.ultimo) {
    campos.push({ id: CF.BOLETO_VENC, value: Date.parse(`${cobranca.ultimo.vencimento}T12:00:00-03:00`) });
    campos.push({ id: CF.BOLETO_VALOR, value: cobranca.ultimo.valor });
    campos.push({ id: CF.BOLETO_SITUACAO, value: BOLETO_SITUACAO[cobranca.ultimo.situacao] });
  }
  if (cobranca.multa !== null) campos.push({ id: CF.MULTA_ESTIMADA, value: cobranca.multa });
  const nota = {
    boleto: 'Base da multa: mensalidade só dos serviços cancelados, lida da descrição do boleto (editável no painel).',
    mensalidade: 'Base da multa: mensalidade total da Carteira CSM — não foi possível separar o valor por serviço pelo boleto (ajuste no painel se precisar).',
    manual: 'Base da multa: valor dos serviços cancelados informado no painel.',
  }[fonteValor];
  campos.push({ id: CF.SUGESTAO_COBRANCA, value: nota ? `${cobranca.texto}\n${nota}` : cobranca.texto });
  return campos;
}

// ── Valor por serviço (descrição do boleto) e boletos pendentes ───────────

const RE_ITEM_BOLETO = /^(.+?)\s+-\s+R\$\s*([\d.]+,\d{2})\s*$/;

/**
 * Itens da descrição do boleto ("Item - R$ 1.299,00", um por linha). O mesmo
 * item repetido é histórico de reajuste: vale a ÚLTIMA linha dele.
 */
export function itensDoBoleto(descricao) {
  const itens = new Map();
  for (const linha of String(descricao || '').split('\n')) {
    const m = linha.trim().match(RE_ITEM_BOLETO);
    if (!m) continue;
    const nome = m[1].trim();
    const valor = Number(m[2].replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(valor)) continue;
    itens.delete(nome); // reinsere no fim: ordem = última aparição
    itens.set(nome, valor);
  }
  return [...itens].map(([nome, valor]) => ({ nome, valor, familia: familiaItemBoleto(nome) }));
}

/** Item do boleto -> família de serviço (mesmos nomes do campo Serviços). null = ignorar (rescisão). */
export function familiaItemBoleto(nome) {
  const n = normalizar(nome);
  if (/rescis|multa|juros/.test(n)) return null;
  if (/^(nfe|basico|intermediario|avancado|gerenciamento|gestor)\b/.test(n)) return 'Gestor';
  if (/unique/.test(n)) return 'Unique';
  if (/simplaz/.test(n)) return 'Simplaz';
  if (/analytics/.test(n)) return 'Analytics';
  if (/bime/.test(n)) return 'Bime';
  if (/waipe/.test(n)) return 'Waipe';
  return 'Outro';
}

/**
 * Mensalidade dos serviços que estão sendo cancelados. Usa o boleto mais
 * recente cuja descrição fecha com o valor (soma dos itens = valor do boleto);
 * se nenhum fecha, ou o serviço não aparece nos itens, cai na mensalidade total.
 * @returns {{ valor: number, fonte: 'boleto'|'mensalidade', itens?: object[] }}
 */
export function valorDosServicos({ boletos = [], servicos = [], mensalidade = 0 }) {
  const todos = !servicos.length || servicos.some((s) => categoriaServico(s) === 'Todos');
  const familias = new Set(servicos.map(categoriaServico));
  for (const b of boletos) {
    if (b.cancelado) continue;
    const itens = itensDoBoleto(b.descricao);
    if (!itens.length || itens.some((i) => i.familia === null)) continue;
    const soma = Math.round(itens.reduce((t, i) => t + i.valor, 0) * 100) / 100;
    if (Math.abs(soma - b.valor) > 0.05) continue;
    const escolhidos = todos ? itens : itens.filter((i) => familias.has(i.familia));
    const valor = Math.round(escolhidos.reduce((t, i) => t + i.valor, 0) * 100) / 100;
    if (valor > 0) return { valor, fonte: 'boleto', itens: escolhidos };
    break;
  }
  return { valor: Number(mensalidade) || 0, fonte: 'mensalidade' };
}

/** Boletos não pagos e não cancelados, do mais antigo ao mais novo. */
export function boletosPendentes(boletos = [], agoraMs = Date.now()) {
  const hoje = partesBrasilia(agoraMs).iso;
  return boletos
    .filter((b) => !b.pago && !b.cancelado)
    .map((b) => ({ vencimento: b.vencimento, valor: b.valor, situacao: b.vencimento < hoje ? 'Vencido' : 'A vencer' }))
    .sort((a, b) => a.vencimento.localeCompare(b.vencimento));
}

// ── Pedido registrado pela equipe (extensão do atendimento) ───────────────

const ORIGEM_MANUAL = '5ccfac29-7a25-439c-85a5-ed860a4543d6';
let origensCache = null;

/** Opção do campo Origem pelo nome (as opções novas são criadas à mão no ClickUp). */
async function opcaoOrigem(tipo) {
  if (!origensCache || Date.now() - origensCache.em > 10 * 60 * 1000) {
    const campos = await camposDaLista(LISTA_CANCELAMENTOS).catch(() => []);
    const f = campos.find((c) => c.id === CF.ORIGEM);
    origensCache = { em: Date.now(), opcoes: (f?.type_config?.options || []).map((o) => ({ id: o.id, nome: normalizar(o.name) })) };
  }
  const re = tipo === 'atendimento' ? /mencao|atendimento/ : /interna|outro setor/;
  return origensCache.opcoes.find((o) => re.test(o.nome))?.id || ORIGEM_MANUAL;
}

const ROTULO_ORIGEM = { atendimento: 'Menção no atendimento', interno: 'Solicitação interna (outro setor)' };

/**
 * Cliente mencionou cancelamento (atendimento, ligação ao financeiro...).
 * Cria o card em "pedido de cancelamento" para o gerente de contas — ou, se já
 * há caso aberto para o documento, comenta nele.
 * @returns {Promise<{ id: string, url: string, existente: boolean, gerente: string|null }>}
 */
export async function registrarMencaoCancelamento({ doc, servicos = [], motivo = '', origem = 'atendimento', setor = '', abertoPor, huggyUrl = '' }) {
  const info = await dadosClientePorDocumento(doc).catch((e) => {
    if (e instanceof ErroConfigLondriConnect) throw e;
    return null;
  });
  const carteira = info?.idNucleo ? await carteiraPorIdNucleoFiltrada(info.idNucleo).catch(() => null) : null;
  const agora = Date.now();
  const quando = new Date(agora).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const razao = info?.razao || '';
  const rotulo = ROTULO_ORIGEM[origem] || ROTULO_ORIGEM.atendimento;
  const quem = `${abertoPor.nome} (${abertoPor.email})${setor ? ` — ${setor}` : ''}`;

  const linhas = [
    `**Cancelamento mencionado** em ${quando} — ${rotulo}.`,
    '',
    `- **Empresa:** ${razao || '(não localizada no LondriConnect)'} — ${formatarDoc(doc)}`,
    `- **Registrado por:** ${quem}`,
    `- **Serviços citados:** ${servicos.length ? servicos.join(', ') : 'não informado'}`,
  ];
  if (huggyUrl) linhas.push(`- **Atendimento no Huggy:** ${huggyUrl}`);
  if (motivo) linhas.push('', '**O que o cliente disse (registro da equipe):**', '', `> ${motivo.replace(/\n/g, '\n> ')}`);
  linhas.push('', '_Próximo passo: o gerente de contas entra em contato. Se o cliente quiser formalizar, gere o link de confirmação no Painel de Cancelamentos._');
  const descricao = linhas.join('\n');

  const abertos = await cancelamentosAbertosPorDocumento(doc);
  if (abertos.length) {
    const t = abertos[0];
    await criarComentario(t.id, `Nova menção de cancelamento registrada pela equipe.\n\n${descricao}`);
    if (!cfValLocal(t, CF.DATA_MENCAO)) await gravarCampo(t.id, CF.DATA_MENCAO, agora, { value_options: { time: true } }).catch(() => {});
    if (huggyUrl && !cfValLocal(t, CF.HUGGY_ATENDIMENTO)) await gravarCampo(t.id, CF.HUGGY_ATENDIMENTO, huggyUrl).catch(() => {});
    return { id: t.id, url: t.url || `https://app.clickup.com/t/${t.id}`, existente: true, gerente: carteira?.gerente || null };
  }

  const campos = [
    { id: CF.CNPJ, value: doc },
    { id: CF.ORIGEM, value: await opcaoOrigem(origem) },
    { id: CF.DATA_MENCAO, value: agora, value_options: { time: true } },
    { id: CF.ABERTO_POR, value: quem.slice(0, 250) },
    { id: CF.CONFIRMACAO, value: CONFIRMACAO_OPCAO.naoEnviada },
  ];
  if (servicos.length) campos.push({ id: CF.SERVICOS, value: opcoesServicos(servicos) });
  if (motivo) campos.push({ id: CF.DETALHE, value: motivo });
  if (huggyUrl) campos.push({ id: CF.HUGGY_ATENDIMENTO, value: huggyUrl });
  campos.push(...camposEnriquecimento(info, carteira, { agoraMs: agora, servicos }));

  const criado = await criarTaskCancelamento({
    name: `${razao || 'Empresa não localizada'} — ${formatarDoc(doc)}`,
    markdown_description: descricao,
    status: STATUS_PEDIDO,
    priority: 2,
    custom_fields: campos,
  });
  const gerenteId = carteira ? usuarioGerente(carteira.gerente) : null;
  if (gerenteId) await atribuirSePossivel(criado.id, [gerenteId]).catch(() => false);
  return { id: criado.id, url: criado.url || `https://app.clickup.com/t/${criado.id}`, existente: false, gerente: carteira?.gerente || null };
}

const STATUS_EM_RISCO = 'cliente em risco';
const NIVEL_RISCO_OPCAO = {
  alto: { id: '8f76a14f-476e-4f27-93f1-fa3c52f632ba', rotulo: 'Alto', prioridade: 2 },
  medio: { id: '95327900-bd3f-4b29-bb08-68ada253ad0f', rotulo: 'Médio', prioridade: 3 },
  baixo: { id: 'dcae64ed-6ebc-45ce-8f1f-785fb97784e4', rotulo: 'Baixo', prioridade: 3 },
};

/**
 * POST ?action=sinalizar-risco-cliente { doc? , projetoId?, nivel, sinal, detalhe? } — o time sinaliza um cliente em
 * risco de cancelar. Cria o card em "cliente em risco" no Painel de Cancelamentos, com o gerente de contas do cliente
 * como responsável, ou, se o cliente já tem caso aberto, só comenta nele. Vale para gestão, gerente de contas e ISM
 * (o ISM não abre o painel de Cancelamentos, mas é quem percebe o risco no projeto). Origem: "Solicitação interna".
 * Com `projetoId`, o CNPJ vem do projeto de implantação. O que a pessoa escreve entra como texto, não como instrução.
 */
export async function sinalizarRiscoClienteAcao(req, res, sessao) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
  if (!podeEscrever(sessao)) return erro(res, 403, 'somente_leitura', 'Seu perfil tem acesso somente de leitura.');
  let corpo;
  try {
    corpo = await lerCorpo(req);
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }

  const nivel = NIVEL_RISCO_OPCAO[normalizar(corpo.nivel)];
  if (!nivel) return erro(res, 400, 'nivel', 'Escolha o nível de risco: alto, médio ou baixo.');
  const sinal = texto(corpo.sinal, 400);
  if (sinal.length < 5) return erro(res, 400, 'sinal', 'Descreva o sinal de risco (o que aconteceu).');
  const detalhe = texto(corpo.detalhe, 2000);

  let doc = String(corpo.doc || '').replace(/\D/g, '');
  let projeto = null;
  let nomeProjeto = '';
  let idNucleoProjeto = '';
  if (corpo.projetoId) {
    if (!taskIdValido(corpo.projetoId)) return erro(res, 400, 'task_invalida', 'projetoId inválido.');
    const t = await obterTaskComMarkdown(corpo.projetoId);
    if (!t || String(t.list?.id) !== LISTA_IMPLANTACOES_WAIPE || t.parent) {
      return erro(res, 404, 'nao_encontrado', 'Projeto de implantação não encontrado.');
    }
    projeto = t;
    // Estado do projeto: lido da descrição em texto simples (é assim que o ClickUp a devolve de forma estável).
    let estado = parseWaipeState(t.description || '');
    if (!estado.cnpj && !estado.idNucleo) estado = parseWaipeState(t.markdown_description || '');
    nomeProjeto = texto(estado.cliente, 160) || texto(t.name, 160);
    idNucleoProjeto = texto(estado.idNucleo, 60);
    if (!doc) doc = String(estado.cnpj || '').replace(/\D/g, '');
  }
  if (!documentoValido(doc)) {
    return erro(res, 400, 'doc', projeto
      ? 'Este projeto não tem CNPJ cadastrado. Preencha o CNPJ no projeto e tente de novo.'
      : 'Informe o CNPJ ou CPF do cliente (só números).');
  }

  const autor = texto(sessao.nome, 80) || (sessao.nivel === 'gestao' ? 'Gestão' : 'Painel');
  const quem = sessao.email ? `${autor} (${sessao.email})` : autor;
  const agora = Date.now();
  const quando = new Date(agora).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const linkProjeto = projeto ? `https://diretoriocs.vercel.app/implantacoes.html#projeto=${projeto.id}` : '';
  const texto1 = [
    `**Cliente sinalizado em risco** por ${quem} em ${quando}. Nível: ${nivel.rotulo}.`,
    '',
    `**Sinal:** ${sinal}`,
    detalhe ? `\n${detalhe}` : null,
    linkProjeto ? `\n**Projeto de implantação:** ${linkProjeto}` : null,
  ].filter((l) => l !== null).join('\n');

  const abertos = await cancelamentosAbertosPorDocumento(doc);
  if (abertos.length) {
    const t = abertos[0];
    await criarComentario(t.id, `[Sinalização do time] Novo sinal de risco.\n\n${texto1}`.slice(0, 4000));
    return res.status(200).json({ ok: true, existente: true, id: t.id, url: `https://diretoriocs.vercel.app/cancelamentos.html?abrir=${t.id}`, gerente: null });
  }

  const info = await dadosClientePorDocumento(doc).catch((e) => {
    if (e instanceof ErroConfigLondriConnect) throw e;
    return null;
  });
  const idNucleo = info?.idNucleo || (idNucleoProjeto && idNucleoProjeto !== '0' ? idNucleoProjeto : null);
  const carteira = idNucleo ? await carteiraPorIdNucleoFiltrada(idNucleo).catch(() => null) : null;
  const razao = info?.razao || nomeProjeto || '';

  const campos = [
    { id: CF.CNPJ, value: doc },
    { id: CF.ORIGEM, value: await opcaoOrigem('interno') },
    { id: CF.NIVEL_RISCO, value: nivel.id },
    { id: CF.SINAL_RISCO, value: sinal },
    { id: CF.ABERTO_POR, value: `${quem} — pelo CS Hub`.slice(0, 250) },
  ];
  const enriquecimento = camposEnriquecimento(info, carteira, { agoraMs: agora });
  for (const c of enriquecimento) if (!campos.some((x) => x.id === c.id)) campos.push(c);
  if (!info && idNucleo && !campos.some((x) => x.id === CF.ID_NUCLEO)) campos.push({ id: CF.ID_NUCLEO, value: idNucleo });

  const criado = await criarTaskCancelamento({
    name: `${razao || 'Empresa não localizada'} — ${formatarDoc(doc)}`,
    markdown_description: texto1,
    status: STATUS_EM_RISCO,
    priority: nivel.prioridade,
    custom_fields: campos,
  });
  const gerenteId = carteira ? usuarioGerente(carteira.gerente) : null;
  if (gerenteId) await atribuirSePossivel(criado.id, [gerenteId]).catch(() => false);
  await criarComentario(criado.id, `[Sinalização do time] ${texto1}`.slice(0, 4000)).catch(() => {});
  return res.status(200).json({
    ok: true,
    existente: false,
    id: criado.id,
    url: `https://diretoriocs.vercel.app/cancelamentos.html?abrir=${criado.id}`,
    gerente: carteira?.gerente || null,
  });
}

function cfValLocal(t, id) {
  const f = (t.custom_fields || []).find((c) => c.id === id);
  return f && f.value !== undefined && f.value !== null && f.value !== '' ? f.value : null;
}

async function enviar(req, res) {
  if (limiteEnvio(ipCliente(req))) {
    return erro(res, 429, 'muitas_tentativas', 'Recebemos vários envios seguidos deste endereço. Aguarde um pouco ou fale com a gente pelos canais de atendimento.');
  }

  let corpo;
  try {
    corpo = await lerCorpo(req);
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }

  // Campo-isca: invisível para gente. Preenchido = robô. Responde "ok" sem
  // gravar nada, para o robô não aprender a contornar.
  if (texto(corpo.site, 200)) return res.status(200).json({ ok: true, protocolo: null });

  const validado = validarCancelamento(corpo);
  if (validado.erro) return erro(res, 400, 'dados_invalidos', validado.erro);
  const d = validado.dados;

  // Enriquecimento: nunca impede o registro do pedido. Falhou? Grava sem.
  const info = await dadosClientePorDocumento(d.doc).catch((e) => {
    if (e instanceof ErroConfigLondriConnect) throw e;
    console.error('[cancelamento] LondriConnect indisponível:', e?.message);
    return null;
  });
  const carteira = info?.idNucleo
    ? await carteiraPorIdNucleoFiltrada(info.idNucleo).catch((e) => {
        console.error('[cancelamento] Carteira indisponível:', e?.message);
        return null;
      })
    : null;

  const razao = info?.razao || d.razaoInformada || '';
  const agora = Date.now();
  const dataBr = new Date(agora).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const campos = montarCampos(d, info, carteira, agora);
  const descricao = montarDescricao(d, razao, dataBr);
  const gerenteId = carteira ? usuarioGerente(carteira.gerente) : null;

  // Já existe caso aberto (ex.: entrou como "cliente em risco", ou o cliente
  // reenviou)? Atualiza esse card em vez de criar outro.
  const abertos = await cancelamentosAbertosPorDocumento(d.doc);
  let taskId;
  if (abertos.length) {
    const t = abertos[0];
    taskId = t.id;
    await atualizarTask(taskId, { status: STATUS_PEDIDO, priority: 2 });
    for (const c of campos) {
      if (c.id === CF.ORIGEM) continue; // mantém a origem de quando o caso abriu
      await gravarCampo(taskId, c.id, c.value, c.value_options ? { value_options: c.value_options } : {}).catch((e) => {
        console.error(`[cancelamento] campo ${c.id} não gravado em ${taskId}:`, e?.message);
      });
    }
    await criarComentario(taskId, `Novo envio do formulário de cancelamento pelo cliente.\n\n${descricao}`);
  } else {
    const criado = await criarTaskCancelamento({
      name: `${razao || 'Empresa não localizada'} — ${formatarDoc(d.doc)}`,
      markdown_description: descricao,
      status: STATUS_PEDIDO,
      priority: 2,
      custom_fields: campos,
    });
    taskId = criado.id;
  }
  // Responsável no ClickUp é um extra: o gerente trabalha pelo painel, e a
  // lista pode não estar compartilhada com ele (o ClickUp recusaria a criação).
  if (gerenteId) await atribuirSePossivel(taskId, [gerenteId]).catch(() => false);

  return res.status(200).json({ ok: true, protocolo: `CANC-${String(taskId).toUpperCase()}` });
}

