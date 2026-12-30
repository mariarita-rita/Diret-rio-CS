// Cliente ClickUp do lado do servidor: listas travadas, cache de leitura,
// mapeamento dos campos e indice para validar propriedade das tasks.
//
// Nada aqui aceita path livre vindo do cliente.

import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ehFeriado } from './calendario.js';

const BASE = 'https://api.clickup.com/api/v2';

// Os dois IDs de lista vivem SO aqui. Jamais chegam do cliente.
export const LISTA_CARTEIRA = '901327787926';
export const LISTA_METAS = '901327940637';
export const LISTAS_PERMITIDAS = new Set([LISTA_CARTEIRA, LISTA_METAS]);

// Log de propostas geradas pelo simulador Waipe. Lista separada das duas acima —
// nao entra em LISTAS_PERMITIDAS porque essa constante gate-keeps escopo de
// CLIENTE (localizarTask/set-field), e uma task de log nao e um cliente.
export const LISTA_PROPOSTAS_WAIPE = '901328973414';

/**
 * Projetos de implantacao Waipe (Projetos em Andamento). Task-pai = cliente,
 * subtask = agente do backlog daquele cliente. Tambem fora de LISTAS_PERMITIDAS
 * pelo mesmo motivo de LISTA_PROPOSTAS_WAIPE: aquele set gate-keeps escopo de
 * CLIENTE (localizarTask/set-field), e isto e outra entidade.
 */
export const LISTA_IMPLANTACOES_WAIPE = '901328976497';

/**
 * Reservas de agenda dos ISMs (Camada 1/Treinamento/reuniao) — cada task e
 * um horario reservado, com start_date/due_date com hora, que sincroniza
 * sozinho pra Google Calendar de quem ja tem a conta conectada no ClickUp
 * (nao precisa de nenhuma integracao OAuth propria). O link do Google Meet
 * continua manual: a API do ClickUp nao gera isso, so a UI de Calendario
 * deles (ou o proprio Google Calendar) — por isso a reserva guarda so o
 * link depois de colado, nao o cria.
 */
export const LISTA_RESERVAS_AGENDA = '901329017742';

/**
 * Fila CSQ da Daiane/Aline — cada task e um registro de "Atividade"
 * PERSISTIDA (mencao @Nome em comentario, diagnostico de churn, handoff de
 * renovacao pro CSM). E so um ponteiro pro projeto (`**Projeto:**` na
 * descricao, mesmo padrao de LISTA_RESERVAS_AGENDA) — nunca o projeto em
 * si, que continua vivendo so em LISTA_IMPLANTACOES_WAIPE. Tipos "virtuais"
 * (projeto parado, nao-comparecimento) NAO entram aqui: sao calculados
 * on-the-fly a partir de listarImplantacoes()/listarReservas() a cada
 * leitura, sem nada gravado (ver listarAtividadesCsqAcao em clickup.js).
 */
export const LISTA_ATIVIDADES_CSQ = '901329086459';

/**
 * Modelos de mensagem de abertura pro Umbler Talk (botão "Iniciar conversa" em
 * implantacao-waipe.html) — cada task e um modelo: name = nome do modelo,
 * description = texto. Compartilhado entre todo o time, sem dono.
 */
export const LISTA_MODELOS_MENSAGEM = '901329038100';

/**
 * Tokens OAuth do Google Calendar, um por ISM — 1 task por ISM (assignee =
 * o ISM), descricao = so o refresh token + quando conectou, no MESMO formato
 * de bloco JSON usado no fluxo Waipe (ver parseWaipeState/stringifyWaipeState
 * mais abaixo — aqui a descricao inteira e o bloco, sem texto de contexto
 * antes). Preenchida pelo callback do OAuth (api/google-oauth-callback.js),
 * lida por criarReservaAcao pra checar disponibilidade real e criar o Meet.
 */
export const LISTA_GOOGLE_TOKENS = '901329032234';

/**
 * Conversas do chat de geração de flow do Waipe Flow por IA — 1 task por
 * PESSOA (chave = sessao.nome, mesmo padrão de LISTA_GOOGLE_TOKENS/
 * obterTokenEmail/salvarTokenEmail logo abaixo), descricao = só o bloco
 * JSON com o histórico de mensagens, sem texto de contexto antes. Login
 * compartilhado (ex: AUTH_GESTAO usado por mais de uma pessoa) compartilha
 * a mesma conversa — limitação conhecida, aceita por ora.
 */
export const LISTA_FLOWS_IA = '901329145424';

// Campos da lista Carteira. ALERTAS é EXCEÇÃO: o mesmo campo (mesmo id,
// confirmado ao vivo via GET /list/{id}/field) também foi anexado à lista
// Implantação — ver CAMPO_ALERTAS/espelharAlertas mais abaixo.
const CF = {
  ID_NUCLEO: '6126a50b-7afb-40fd-8654-26a687f34258',
  MRR: '59888807-a3f3-42f0-aebd-f63032011ed1',
  GERENTE: '3898a8f4-bb21-46d7-88ee-79d164033fdf',
  PLANO_GESTOR: '806ccb6e-5368-43de-8fca-bcb7ba25d918',
  PLANO_UNIQUE: 'fd73720e-da1b-4e8b-aa8a-02d77f38b486',
  BASE_RENOV: '06f3d2e9-f32a-4146-ac21-844b500a174e',
  CRITERIO: '28f77e01-ba41-48c9-a07b-0e89bc9ac35b',
  ALERTAS: '6ce5db54-1a1d-4dfa-944d-4b01b8832549',
  CNPJ: '1e819aec-0121-44c2-8a92-302c2f0e4450',
  CIDADE: 'beaef1da-fffa-419f-9827-093b5452f8fc',
  FIN_STATUS: 'c290f699-8d56-437c-9319-1cf282430d12',
  OUTROS_SRV: 'f8397dca-a5a5-494e-815c-3206efa7c562',
  OBS: '114a9169-2a63-42b6-b9d3-8596232d0401',
  NPS: '49b335f4-98b9-40b6-acf6-f06ca3061621',
  ACOMP: '94b85690-3d47-4edf-9209-0a671cfb570b',
  MOTIVO_PERDA: '57b588ce-81f5-4728-94e5-b22d1966862a',
  DATA_CANCEL: '7a36a0b2-6de0-4f9b-8278-d7338e42b325',
  CSAT: '98acac2a-932b-4c60-8a16-bd2e211961d5',
  EVENTO_CAMP: '54ee7ad4-4689-4d79-bec7-5ac1373d96e9',
  CAMP_VENDIDOS: '4a4400e7-6bfd-423e-9467-9c6f11c458c9',
  CAMP_CORTESIA: '62514802-d199-462a-9a44-9e8389c74951',
  CAMP_VALOR: '748dbd02-1c2f-4f31-a5f7-5cc82bcd3cb0',
  CAMP_2025: '0ca6b980-8de1-47e6-bb87-1157e54d2525',
  OBS_EVENTO: '1089289b-c7e8-4ffa-97fc-02448d9ab909',
  OBS_CAMP_2026: '17ad4601-cce6-437f-97e4-9189a8a18c5d',
};

/**
 * Id do campo 🚨 Alertas — exportado à parte porque api/clickup.js precisa
 * dele fora da allowlist de escrita da Carteira, pra ler/gravar o MESMO
 * campo na task de Implantação (ver alertasDaTask/espelharAlertas).
 */
export const CAMPO_ALERTAS = CF.ALERTAS;

/**
 * Opcoes do campo Camp 2025 🔁, historico do evento do ano passado — importado uma
 * vez a partir da lista de check-in da Huggy, ver scripts/importar-camp2025.mjs.
 * Mesmo padrao de EVENTO_CAMP_OPCOES: front precisa do rotulo, allowlist precisa do id.
 */
export const CAMP_2025_OPCOES = [
  { id: '0f29ee16-418f-4c69-869d-2fc434b23fdd', rotulo: 'Participou ✨' },
  { id: 'c0b68e9d-54d4-47d1-bbe3-875ba8e1cc11', rotulo: 'Não compareceu 🚫' },
  { id: '587fc5e9-3ce8-472c-9e93-c6f18dc839d2', rotulo: 'Não podia na data 🗓️' },
];

/**
 * Opcoes do campo 📅 Evento: Camp 2026. Ficam aqui porque o front precisa dos
 * rotulos para montar o seletor, e a allowlist de escrita precisa dos ids.
 * Um id fora desta lista volta 403 — e a allowlist funcionando, nao bug.
 */
export const EVENTO_CAMP_OPCOES = [
  { id: '52fbe800-c9cf-4aca-b75e-fdbbb4ea7e07', rotulo: 'Convidado 💠' },
  { id: '69d511be-83fd-48e0-96ce-c4567a9c1e3f', rotulo: 'Inscrito ✅' },
  { id: '0a08b436-5e35-458b-a05d-93f816e81488', rotulo: 'Não Vai 🚫' },
  { id: '8ceeca28-bc44-4f86-b3ff-f6205c316dda', rotulo: 'Participou ✨' },
];

/**
 * Condicoes de verificacao automatica que uma regra de pontos pendente de
 * aprovacao pode usar pra se auto-aprovar contra o que ja esta sincronizado
 * do ClickUp (clientes.camp_2025_opcao_id / evento_camp_2026_opcao_id — ver
 * sincronizar() em api/trilhas-admin.js). Comparacao sempre por ID da opcao,
 * nunca por rotulo — mesmo cuidado de motivoPerdaId/EQUIPE_OPCAO: renomear a
 * opcao no ClickUp nao pode quebrar a regra em silencio.
 */
export const VERIFICACAO_CLICKUP = {
  camp_2025_participou: CAMP_2025_OPCOES.filter((o) => o.rotulo.startsWith('Participou')).map((o) => o.id),
  evento_camp_2026_confirmado: EVENTO_CAMP_OPCOES.filter((o) => o.rotulo.startsWith('Inscrito') || o.rotulo.startsWith('Participou')).map((o) => o.id),
};

/** Coluna de clientes (sincronizada em api/trilhas-admin.js `sincronizar()`) que cada verificação compara. */
export function colunaClienteParaVerificacao(verificacao) {
  return verificacao === 'camp_2025_participou' ? 'camp_2025_opcao_id' : 'evento_camp_2026_opcao_id';
}

/**
 * Opcao "Contratou em outro CNPJ" do campo Motivo da perda.
 *
 * Contratar em outro CNPJ e troca de titularidade: administrativamente gera um
 * cancelamento e um contrato novo, mas nao e venda nova nem perda real. Por isso o
 * card de resumo da gestao tira esse valor do MRR perdido — e SO ele. A lista de
 * cancelamentos, o total do cabecalho dela e o top 3 de motivos seguem contando
 * normalmente, porque ali o registro administrativo e o que se quer ver.
 *
 * Exportado para que a suite prove que o front e o servidor usam o MESMO id: a
 * regra vive no front (dashboard_carteiras.html, MOTIVO_MIGRACAO_CNPJ) e uma
 * divergencia entre os dois seria silenciosa.
 */
export const MOTIVO_MIGRACAO_CNPJ = '00c64f34-41e0-4fb2-8f70-17a55b803507';

/**
 * Opcao "⭐ Equipe" do campo Gerente de Contas, na lista Metas.
 *
 * A linha de equipe DECLARA o total do time, em vez de ele ser somado das quatro
 * individuais. Identificada por ID da opcao, nunca pelo rotulo:
 *
 * - o `value` desse campo chega como `orderindex` (a linha de equipe hoje vem como
 *   `4`), entao comparar por texto dependeria de resolver orderindex -> nome, e o
 *   nome carrega o emoji `⭐`, que se perde num copy-paste ou numa renomeacao;
 * - `orderindex` NAO serve de chave: e posicao na lista, e arrastar a opcao no
 *   ClickUp mudaria o `4` e quebraria a regra em silencio.
 *
 * Nenhum perfil de CSM casa com ela: pertenceAoCsm compara nome COMPLETO
 * normalizado por igualdade exata, e "⭐ Equipe" nao e nome de ninguem.
 */
export const EQUIPE_OPCAO = 'a9832e95-4c6b-4b53-834f-cebb5000a188';

// Campos da lista Metas
const CM = {
  MRR_ATINGIDO: '3f9f68a3-58f8-4a3c-9e40-131e6e7b940e',
  DOWNSELL: '099e8c77-5ea3-4ab2-81e4-0f12e18ea9f9',
  META: '66a8ff49-2a0e-4e6a-98db-7854e674a5cf',
  SUPER_META: '575f8269-a094-4ad5-8eaa-9806e128368a',
  ULTRA_META: '659aaee9-d3e9-4f89-aa65-b10e40178ab1',
  META_ESP: '28627910-6605-4389-bcca-5efccb2cc264',
  GERENTE: '3898a8f4-bb21-46d7-88ee-79d164033fdf',
  MES_REF: '6f335424-3dcc-4cf0-9df3-2cdb367efde3',
  ANO_BASE: '5c06c44f-135e-4139-ae0b-3d21cb9d6040',
};

/**
 * Status que marca o periodo corrente de trabalho na lista Metas.
 *
 * O periodo NAO vem do calendario, e sim deste status. O fechamento acontece depois
 * do fim do mes: em 03/08 o mes corrente de trabalho ainda e julho. Quem decide a
 * virada e a pessoa, movendo as linhas no ClickUp.
 *
 * ACOPLAMENTO: e o nome do status no ClickUp, em minusculas. Renomear la faz o
 * painel nao achar periodo corrente — o que aparece como ERRO VISIVEL (ver os
 * avisos de lerMetas), nunca como numero errado. A lista tem hoje quatro status:
 * `mes atual` (open), `meses fechados` (custom), `concluido` (done) e `finalizado`
 * (closed). Com include_closed=false os dois ultimos podem nao chegar.
 */
export const STATUS_MES_ATUAL = 'mês atual';

/**
 * Opcao de 📅 Mes Referencia -> numero do mes.
 *
 * Mapeado por ID da opcao, nao pelo rotulo nem pelo orderindex, pelo mesmo motivo de
 * EQUIPE_OPCAO: rotulo quebra ao renomear, orderindex quebra ao reordenar. O numero
 * serve para ORDENAR os periodos do mais recente para o mais antigo — o rotulo
 * "Janeiro" nao se ordena sozinho, e o campo nao tem ano.
 */
const MESES_OPCAO = new Map([
  ['862d5112-66ad-4143-8390-c2c6d9ca5793', 1],
  ['40780596-e94a-4e6b-ac23-21b692f89b1f', 2],
  ['45be10be-0492-4c5f-adff-315314a2a16f', 3],
  ['497d656f-3964-4729-8884-9d7b7221f503', 4],
  ['a88806dd-d478-4e13-a9d3-2e9d03fc37cf', 5],
  ['68ab70d4-0288-49b4-8c82-45769ed6ee59', 6],
  ['80ae72d6-3320-4066-bdb8-46a4ffdff41f', 7],
  ['4d3e89aa-f3ab-4b99-b33c-07d1ea4b16d4', 8],
  ['acca4e93-13a6-425c-aa05-c07d98a75fdb', 9],
  ['8f577868-8d4b-452d-ab38-26616e3c7f06', 10],
  ['6a5627f4-50a4-4276-8510-45a6e2ff3b05', 11],
  ['337e7243-d78e-4881-90e0-35fe423e8ca3', 12],
]);

/**
 * ALLOWLIST de escrita — exatamente os 4 campos que o dashboard usa.
 * Qualquer outro fieldId resulta em 403.
 * Os valores tambem sao validados: os campos de opcao/lista so aceitam os IDs
 * de opcao que o formulario oferece.
 */
export const CAMPOS_ESCRITA = {
  [CF.ACOMP]: {
    nome: 'Em acompanhamento',
    tipo: 'checkbox',
  },
  'd15028f2-40c6-44da-a5dc-3d608eef6f48': {
    nome: 'Etapa',
    tipo: 'opcao',
    opcoes: new Set(['94eb0e3e-de65-432d-b74d-a342689d5d85']),
  },
  'a4acad54-a6da-477f-b1fc-b3cbf56bbd08': {
    nome: 'Tipo de solicitacao',
    tipo: 'opcao',
    opcoes: new Set([
      '95a588fd-93b6-435e-bcea-0d92053b9fde', // Acompanhamento
      '5bf34afa-7aac-42d3-9681-8f7950881605', // Diagnostico
      '489f815d-7155-415d-af04-c4f03688d785', // Risco de Churn
      '52dcd948-9d90-4cd1-9254-536c1c2fbb0d', // Oportunidade de up e cross
    ]),
  },
  // Acrescentado explicitamente, campo a campo e opcao a opcao. NAO existe regra
  // generica de "qualquer drop_down": a allowlist continua sendo uma lista fechada.
  [CF.EVENTO_CAMP]: {
    nome: 'Evento: Camp 2026',
    tipo: 'opcao',
    opcoes: new Set(EVENTO_CAMP_OPCOES.map((o) => o.id)),
    /**
     * UNICO campo limpavel, de proposito. O campo existe para o gerente sinalizar sem
     * precisar de acesso ao ClickUp; se corrigir um clique errado exigisse abrir o
     * ClickUp, ele funcionaria pela metade. "Nao Vai 🚫" cobre "o cliente nao vai",
     * nao cobre "marquei a linha errada".
     *
     * Etapa, Tipo de solicitacao, Alertas e Em acompanhamento NAO sao limpaveis:
     * fazem parte do fluxo de acompanhamento, onde apagar nao e desfazer — Etapa
     * vazia deixaria a task fora do fluxo, e Alertas tem `[]` como limpeza legitima
     * via POST, que ja funciona.
     */
    limpavel: true,
  },
  // Campanha de metas do Camp 2026 (quantidade + comissão). Numeros, nao opcoes: sem
  // Set de ids para validar, so o teto em `max` contra digitacao errada.
  [CF.CAMP_VENDIDOS]: {
    nome: 'Camp 2026 - Ingressos vendidos',
    tipo: 'numero',
    max: 999,
  },
  [CF.CAMP_CORTESIA]: {
    nome: 'Camp 2026 - Ingressos cortesia',
    tipo: 'numero',
    max: 999,
  },
  [CF.CAMP_VALOR]: {
    nome: 'Camp 2026 - Valor vendido (R$)',
    tipo: 'numero',
    max: 999999,
  },
  // Historico do evento do ano passado, importado do check-in da Huggy. Editavel pelo
  // CSM depois da importacao pra corrigir um cruzamento errado, mesmo esquema de
  // permissao dos outros campos da campanha — sem `limpavel`, como eles: corrigir e
  // escolher outra opcao, nao apagar.
  [CF.CAMP_2025]: {
    nome: 'Camp 2025',
    tipo: 'opcao',
    opcoes: new Set(CAMP_2025_OPCOES.map((o) => o.id)),
  },
  [CF.OBS_EVENTO]: {
    nome: 'Observação do evento 2025',
    tipo: 'texto',
    max: 500,
  },
  [CF.OBS_CAMP_2026]: {
    nome: 'Observação do CAMP 2026',
    tipo: 'texto',
    max: 500,
  },
  [CF.ALERTAS]: {
    nome: 'Alertas',
    tipo: 'lista',
    opcoes: new Set([
      'ddaddf7d-9ffa-49de-9b53-6e63acbbceb3', // Risco de Churn
      '06759f74-83bb-427a-8ddd-77aa2f9f94c5', // Cliente Insatisfeito
      'dca403db-9fe3-43ce-9877-674fd45c181a', // Baixa Utilizacao
      '2f6c9a19-8788-45be-b0b4-1e8bf2090d1e', // Inadimplencia
      'f12e9041-767e-41b3-9f6e-9fdd277496c5', // Nao responde
    ]),
  },
};

// ── Erros ─────────────────────────────────────────────────────────────────

export class ErroUpstream extends Error {
  /**
   * Guarda o status e, quando o upstream informa, os segundos até a cota liberar.
   * O corpo da resposta nunca sai daqui.
   */
  constructor(status, esperaSegundos = null) {
    super(`ClickUp respondeu ${status}`);
    this.name = 'ErroUpstream';
    this.status = status;
    this.esperaSegundos = esperaSegundos;
  }
}

export class ErroConfigClickUp extends Error {
  constructor() {
    super('CLICKUP_API_KEY nao configurada.');
    this.name = 'ErroConfigClickUp';
  }
}

// ── Token por área ────────────────────────────────────────────────────────
// A cota do ClickUp e por token (100/min no plano atual). Cada area pode ter o seu proprio token,
// guardado numa variavel de ambiente propria; sem ela, cai no CLICKUP_API_KEY de sempre, entao
// configurar um token novo nunca quebra nada e pode ser feito area por area.
//   ism         -> CLICKUP_API_KEY_ISM          (painel de Implantacoes, agenda, cronograma, crons)
//   renovacoes  -> CLICKUP_API_KEY_RENOVACOES
//   cs          -> CLICKUP_API_KEY_CS           (acompanhamento de clientes e cancelamentos)
// A area vem do contexto da requisicao (AsyncLocalStorage), nunca do navegador.
const VARIAVEL_DA_AREA = {
  ism: 'CLICKUP_API_KEY_ISM',
  renovacoes: 'CLICKUP_API_KEY_RENOVACOES',
  cs: 'CLICKUP_API_KEY_CS',
};
const contextoDaArea = new AsyncLocalStorage();

/** Executa `fn` com as chamadas ao ClickUp usando o token da area (ou o geral, se a area nao tiver token). */
export function comAreaClickUp(area, fn) {
  return contextoDaArea.run(String(area || ''), fn);
}

/** Area efetiva: so conta como area propria se o token dela estiver configurado. */
function areaEfetiva() {
  const a = contextoDaArea.getStore();
  const nome = VARIAVEL_DA_AREA[a];
  return nome && process.env[nome] ? a : 'geral';
}

function chave() {
  const area = areaEfetiva();
  const k = area === 'geral' ? process.env.CLICKUP_API_KEY : process.env[VARIAVEL_DA_AREA[area]];
  if (!k) throw new ErroConfigClickUp();
  return k;
}

// ── Cota do ClickUp ───────────────────────────────────────────────────────
// O limite e por TOKEN e por MINUTO. Cada area tem o seu token (ver "Token por area" acima); o que
// nao tem token proprio divide o geral com todas as pessoas usando o dashboard. O ClickUp informa o
// estado em toda resposta, e antes esses cabecalhos eram descartados junto com o
// resto — o que tornava o custo por operacao uma estimativa.
// Um registro por token (area): a cota de cada um e independente.
const cotas = new Map();
function cotaDaArea(area) {
  if (!cotas.has(area)) cotas.set(area, { limite: null, restante: null, reset: null, anunciado: false });
  return cotas.get(area);
}

/** Estado de cota observado nesta instancia, do token da area atual. Somente numeros, nada sensivel. */
export function cotaClickUp() {
  return { ...cotaDaArea(areaEfetiva()) };
}

function registrarCota(r, area) {
  const cota = cotaDaArea(area);
  const limite = Number(r.headers.get('x-ratelimit-limit'));
  const restante = Number(r.headers.get('x-ratelimit-remaining'));
  const reset = Number(r.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(limite)) cota.limite = limite;
  if (Number.isFinite(restante)) cota.restante = restante;
  if (Number.isFinite(reset)) cota.reset = reset;

  // Uma linha por processo, so para registrar o limite do plano.
  if (!cota.anunciado && cota.limite !== null) {
    cota.anunciado = true;
    console.log(`[clickup] cota do plano (${area}): ${cota.limite}/min (restante agora: ${cota.restante})`);
  }

  // Uma leitura de carteira inteira consome ~28 chamadas. Avisar antes de estourar.
  if (cota.limite && cota.restante !== null && cota.restante <= Math.max(30, cota.limite * 0.2)) {
    console.error(`[clickup] COTA BAIXA (${area}): restante=${cota.restante}/${cota.limite} reset=${cota.reset}`);
  }
}

/** Segundos a esperar, preferindo Retry-After e caindo para X-RateLimit-Reset. */
function esperaDe(r) {
  const ra = Number(r.headers.get('retry-after'));
  if (Number.isFinite(ra) && ra > 0) return Math.ceil(ra);
  const reset = Number(r.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) {
    // Alguns retornos vem em epoch de segundos, outros em segundos relativos.
    const agora = Math.floor(Date.now() / 1000);
    const delta = reset > agora ? reset - agora : reset;
    if (delta > 0 && delta <= 3600) return Math.ceil(delta);
  }
  return null;
}

/**
 * Chamada bruta ao ClickUp. O token nunca aparece em retorno, erro ou log.
 *
 * `semCorpo` existe para o DELETE de campo personalizado, que responde 200 com corpo
 * VAZIO. Sem isso o `r.json()` lançaria DEPOIS de a escrita ter sido aplicada, e a
 * funcao devolveria 500 para uma operacao bem-sucedida — o front reverteria o seletor
 * e a pessoa acharia que nao limpou, quando limpou. E a mentira que a reversao em erro
 * existe para evitar, ao contrario.
 */
async function cu(path, init = {}, { semCorpo = false } = {}) {
  const area = areaEfetiva();
  const r = await fetch(BASE + path, {
    ...init,
    headers: {
      Authorization: chave(),
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });

  registrarCota(r, area);

  if (!r.ok) {
    // Corpo lido e descartado para nao vazar detalhe do upstream ao navegador.
    await r.text().catch(() => '');
    const espera = r.status === 429 ? esperaDe(r) : null;
    if (r.status === 429) {
      console.error(
        `[clickup] 429 limite de requisicoes (${area}). espera=${espera !== null ? espera + 's' : 'nao informada'} ` +
          `restante=${cotaDaArea(area).restante}/${cotaDaArea(area).limite}`
      );
    }
    throw new ErroUpstream(r.status, espera);
  }
  if (semCorpo) {
    await r.text().catch(() => '');
    return {};
  }
  return r.json();
}

// ── Leitura dos campos personalizados (portado do front) ──────────────────

/** id de opcao -> rotulo, aprendido do type_config nas leituras. Ver cfVal. */
const rotulosAprendidos = new Map();

function cfVal(task, id) {
  const f = task.custom_fields?.find((x) => x.id === id);
  if (!f) return null;

  if (f.type === 'labels') {
    const opts = f.type_config?.options || [];
    // Aprende id -> rotulo do proprio ClickUp. E o que permite refletir uma escrita
    // no cache sem reler a lista inteira, e sem hardcodar acentuacao de rotulo.
    for (const o of opts) {
      if (o?.id) rotulosAprendidos.set(o.id, o.label || o.name || null);
    }
    if (!Array.isArray(f.value) || f.value.length === 0) return [];
    return f.value
      .map((v) => {
        if (typeof v === 'object' && v !== null) return v.label || v.name || null;
        const opt = opts.find((o) => o.id === v || o.orderindex === v);
        return opt?.label || opt?.name || null;
      })
      .filter(Boolean);
  }

  if (f.value === null || f.value === undefined) return null;

  if (f.type === 'drop_down') {
    // Aprende id -> rotulo tambem para drop_down, pelo mesmo motivo dos labels:
    // refletirEscrita precisa do rotulo da opcao gravada para atualizar a linha em
    // cache sem reler a lista inteira, e sem hardcodar acentuacao nem emoji.
    for (const o of f.type_config?.options || []) {
      if (o?.id) rotulosAprendidos.set(o.id, o.name || o.label || null);
    }
    const opt = f.type_config?.options?.find((o) => o.orderindex === f.value || o.id === f.value);
    return opt?.name || null;
  }
  if (f.type === 'checkbox') return f.value === true || f.value === 'true';
  return f.value;
}

/**
 * Id da opcao escolhida num drop_down — o UUID estavel, nunca o rotulo.
 *
 * Mesma motivacao de cfLabelIds, para o outro tipo de campo: cfVal() traduz
 * drop_down para o NOME da opcao e descarta o id, e regra de negocio casada por
 * rotulo quebra em silencio quando alguem renomeia a opcao no ClickUp.
 *
 * O `value` de um drop_down vem como `orderindex` (numero) OU como id da opcao
 * (string) — a API alterna entre os dois. Por isso a busca replica a de cfVal e
 * so entao devolve `opt.id`: `orderindex` NAO serve de chave, porque e posicao na
 * lista e muda quando alguem reordena as opcoes.
 */
function cfOpcaoId(task, id) {
  const f = task.custom_fields?.find((x) => x.id === id);
  if (!f || f.type !== 'drop_down') return null;
  if (f.value === null || f.value === undefined) return null;
  const opt = f.type_config?.options?.find((o) => o.orderindex === f.value || o.id === f.value);
  return opt?.id || null;
}

/**
 * Ids crus de um campo de labels.
 * mapTask traduz labels para NOMES e, ao fazer isso, perdia os ids — e sem eles o
 * front era obrigado a casar rotulo por texto para pre-marcar os alertas. Casamento
 * por texto e a mesma fragilidade de substring que ja nos mordeu em pertenceAoCsm, e
 * aqui alimenta uma escrita: marcar a tag errada GRAVA a tag errada.
 */
function cfLabelIds(task, id) {
  const f = task.custom_fields?.find((x) => x.id === id);
  if (!f || f.type !== 'labels' || !Array.isArray(f.value)) return [];
  return f.value
    .map((v) => (v && typeof v === 'object' ? v.id : v))
    .filter((v) => typeof v === 'string' && v);
}

/**
 * Alertas (🚨) de uma task de Implantação, lida direto do custom_fields do
 * ClickUp (GET /task/{id} já traz isso, sem precisar de include_custom_fields
 * — esse parâmetro só existe pra endpoint de LISTAGEM). Mesmo par
 * rotulo+id de mapTask, pro front pré-marcar por ID e mostrar o rotulo.
 */
export function alertasDaTask(task) {
  return {
    alertas: cfVal(task, CF.ALERTAS) || [],
    alertasIds: cfLabelIds(task, CF.ALERTAS),
  };
}

/** Linha da carteira enviada ao navegador — bem menor que a task crua. */
function mapTask(t) {
  return {
    id: t.id,
    nome: t.name,
    status: (t.status?.status || '').toLowerCase(),
    descricao: t.description || '',
    idNucleo: cfVal(t, CF.ID_NUCLEO),
    mrr: Number(cfVal(t, CF.MRR)) || 0,
    gerente: cfVal(t, CF.GERENTE),
    planoGestor: cfVal(t, CF.PLANO_GESTOR),
    planoUnique: cfVal(t, CF.PLANO_UNIQUE),
    baseRenov: cfVal(t, CF.BASE_RENOV),
    criterio: cfVal(t, CF.CRITERIO),
    alertas: cfVal(t, CF.ALERTAS) || [],
    alertasIds: cfLabelIds(t, CF.ALERTAS),
    cnpj: cfVal(t, CF.CNPJ),
    cidade: cfVal(t, CF.CIDADE),
    finStatus: cfVal(t, CF.FIN_STATUS),
    outrosSrv: cfVal(t, CF.OUTROS_SRV) || [],
    obs: cfVal(t, CF.OBS),
    nps: cfVal(t, CF.NPS),
    acomp: cfVal(t, CF.ACOMP),
    motivoPerda: cfVal(t, CF.MOTIVO_PERDA),
    // Id da opcao ao lado do rotulo: o resumo da gestao exclui "Contratou em outro
    // CNPJ" do MRR perdido, e essa regra compara por ID. Ver MOTIVO_MIGRACAO_CNPJ.
    motivoPerdaId: cfOpcaoId(t, CF.MOTIVO_PERDA),
    dataCancel: cfVal(t, CF.DATA_CANCEL),
    csat: cfVal(t, CF.CSAT),
    // Rotulo para exibir e id para pre-selecionar o seletor. Mesmo padrao de
    // motivoPerdaId: o id e o que alimenta a escrita, e casar por texto para gravar
    // significaria gravar a opcao errada quando alguem renomear no ClickUp.
    eventoCamp: cfVal(t, CF.EVENTO_CAMP),
    eventoCampId: cfOpcaoId(t, CF.EVENTO_CAMP),
    campVendidos: Number(cfVal(t, CF.CAMP_VENDIDOS)) || 0,
    campCortesia: Number(cfVal(t, CF.CAMP_CORTESIA)) || 0,
    campValor: Number(cfVal(t, CF.CAMP_VALOR)) || 0,
    camp2025: cfVal(t, CF.CAMP_2025),
    camp2025Id: cfOpcaoId(t, CF.CAMP_2025),
    obsEvento: cfVal(t, CF.OBS_EVENTO),
    obsCamp2026: cfVal(t, CF.OBS_CAMP_2026),
  };
}

function mapMeta(t) {
  const mesRefId = cfOpcaoId(t, CM.MES_REF);
  const anoBruto = cfVal(t, CM.ANO_BASE);
  // Ano Base e texto livre: ja veio "Outubro/2026" em vez de "2026" e o periodo
  // inteiro sumiu do painel. Extrai o ano de 4 digitos de onde estiver.
  const ano = Number(String(anoBruto ?? '').match(/\b(\d{4})\b/)?.[1]);
  return {
    id: t.id,
    nome: t.name,
    // Status da propria task: e o que define o periodo corrente. Ver STATUS_MES_ATUAL.
    statusMeta: (t.status?.status || '').toLowerCase(),
    gerente: cfVal(t, CM.GERENTE),
    // Id da opcao ao lado do rotulo, pelo mesmo motivo de motivoPerdaId: a linha de
    // equipe e identificada por ID, nunca pelo texto "⭐ Equipe". Ver EQUIPE_OPCAO.
    gerenteId: cfOpcaoId(t, CM.GERENTE),
    mrrAt: Number(cfVal(t, CM.MRR_ATINGIDO)) || 0,
    downsell: Number(cfVal(t, CM.DOWNSELL)) || 0,
    meta: Number(cfVal(t, CM.META)) || 0,
    superMeta: Number(cfVal(t, CM.SUPER_META)) || 0,
    ultraMeta: Number(cfVal(t, CM.ULTRA_META)) || 0,
    metaEsp: Number(cfVal(t, CM.META_ESP)) || 0,
    mesRef: cfVal(t, CM.MES_REF),
    mesRefId,
    // Numero do mes e ano, para ordenar periodos. null quando o campo esta vazio ou
    // com opcao desconhecida — quem consome trata como "periodo indefinido" em vez
    // de assumir um mes qualquer.
    mesNum: MESES_OPCAO.get(mesRefId) ?? null,
    anoBase: Number.isInteger(ano) && ano >= 2000 && ano <= 2100 ? ano : null,
  };
}

// ── Cache de leitura (por instancia, TTL de 5 min) ─────────────────────────

const TTL_MS = 5 * 60 * 1000;
const TTL_TASK_MS = 5 * 60 * 1000;
const MAX_PAGINAS = 100;

const cacheCarteira = { em: 0, dados: null, pendente: null };
const cacheMetas = { em: 0, dados: null, pendente: null };
const cacheTasks = new Map(); // taskId -> { em, permitida, listId, gerente }

async function comCache(slot, produzir) {
  const agora = Date.now();
  if (slot.dados && agora - slot.em < TTL_MS) return slot.dados;
  if (slot.pendente) return slot.pendente;

  slot.pendente = (async () => {
    const dados = await produzir();
    slot.dados = dados;
    slot.em = Date.now();
    return dados;
  })();

  try {
    return await slot.pendente;
  } finally {
    // Em caso de falha o cache antigo continua valendo; a proxima chamada tenta de novo.
    slot.pendente = null;
  }
}

/**
 * Paginacao completa da lista, em lotes concorrentes.
 * No navegador esse laco era sequencial e sem prazo; aqui ele roda dentro de uma
 * funcao serverless, que tem limite de tempo. Buscar LOTE paginas por vez corta o
 * tempo de parede sem chegar perto do limite de requisicoes do ClickUp.
 * Promise.all preserva a ordem, então a ordem das tasks nao muda.
 *
 * `lote` e parametro porque as duas listas tem escalas opostas. A Carteira tem 2797
 * tasks (28 paginas) e o lote de 4 corta o tempo de parede. A lista Metas tem 5
 * linhas por mes: com lote 4 ela custaria 4 chamadas para buscar 5 registros, contra
 * 1 antes de paginar. Com lote 1 e o `last_page` do ClickUp, volta a 1 chamada
 * enquanto couber numa pagina, e 2 quando passar de 100 linhas.
 */
async function buscarPaginado(listaId, extra, lote = 4) {
  const LOTE = Math.max(1, lote);
  const out = [];
  let fim = false;

  for (let page = 0; page < MAX_PAGINAS && !fim; page += LOTE) {
    const paginas = [];
    for (let i = 0; i < LOTE && page + i < MAX_PAGINAS; i++) paginas.push(page + i);

    const respostas = await Promise.all(
      paginas.map((p) => cu(`/list/${listaId}/task?page=${p}&limit=100&${extra}`))
    );

    for (const r of respostas) {
      const tasks = r.tasks || [];
      if (tasks.length === 0) {
        fim = true;
        break;
      }
      out.push(...tasks);
      // As paginas seguintes do lote, se houver, vem depois do fim da lista.
      if (r.last_page) {
        fim = true;
        break;
      }
    }
  }
  return out;
}

/** Carteira completa, paginada inteiramente aqui no servidor, + indice por task. */
export async function getCarteira() {
  return comCache(cacheCarteira, async () => {
    const tasks = await buscarPaginado(
      LISTA_CARTEIRA,
      'include_closed=true&include_custom_fields=true'
    );
    const linhas = tasks.map(mapTask);
    const porId = new Map();
    for (const l of linhas) porId.set(l.id, { listId: LISTA_CARTEIRA, gerente: l.gerente, linha: l });
    return { linhas, porId };
  });
}

/** Dados do slot SE ja estiverem quentes. Nunca dispara busca. */
function soSeQuente(slot) {
  return slot.dados && Date.now() - slot.em < TTL_MS ? slot.dados : null;
}

/**
 * Localiza o cliente na lista Carteira e devolve a linha completa.
 * Usado pelo /api/moskit para derivar do ClickUp — e nao do corpo enviado pelo
 * navegador — os dados de identificacao do cliente e o responsavel.
 *
 * CUSTO: aproveita a carteira se ela ja estiver quente; senao busca UMA task.
 * A versao anterior chamava getCarteira() e, se nao achasse, invalidava e chamava
 * de novo — 28 a 56 chamadas ao ClickUp para resolver um cliente, contra uma cota
 * medida de 100/min compartilhada por todo o time.
 *
 * @returns {Promise<object|null>} a linha da carteira, ou null se nao existir
 */
export async function localizarCliente(taskId) {
  const carteira = soSeQuente(cacheCarteira);
  if (carteira) {
    const achado = carteira.porId.get(taskId);
    if (achado) return achado.linha;
  }

  const task = await buscarTaskUnica(taskId);
  if (!task) return null;
  // Cliente vem SO da lista Carteira. Metas nao serve aqui.
  if (String(task?.list?.id || '') !== LISTA_CARTEIRA) return null;
  return mapTask(task);
}

/**
 * Linha do cliente lida DIRETO do ClickUp, sem passar pelo cache. Custa 1 chamada.
 *
 * Existe porque a escrita de alertas envia o array COMPLETO dos selecionados, e a
 * selecao inicial vem do que a tela mostra. Com dado velho, um alerta acrescentado
 * por outra pessoa nao esta no array enviado e desaparece sem aviso. O dashboard
 * antigo lia direto do ClickUp, entao essa janela era de segundos; o cache que
 * introduzimos a esticou para minutos. Isto devolve a janela ao tamanho anterior.
 *
 * localizarCliente() continua preferindo o cache: no caminho do Moskit os dados de
 * identificacao (ID Nucleo, CNPJ, razao social) nao mudam.
 */
export async function lerClienteFresco(taskId) {
  const task = await buscarTaskUnica(taskId);
  if (!task) return null;
  if (String(task?.list?.id || '') !== LISTA_CARTEIRA) return null;

  const linha = mapTask(task);
  // Se o cache estiver quente, aproveita para alinha-lo com o que acabamos de ler.
  const alvo = soSeQuente(cacheCarteira)?.porId.get(taskId);
  if (alvo?.linha) Object.assign(alvo.linha, linha);
  return linha;
}

/** Busca uma task por id. Devolve null quando o ClickUp diz que nao existe. */
async function buscarTaskUnica(taskId) {
  try {
    return await cu(`/task/${taskId}?include_subtasks=false`);
  } catch (e) {
    if (e instanceof ErroUpstream && (e.status === 404 || e.status === 400)) return null;
    throw e;
  }
}

/**
 * Lista Metas inteira, paginada.
 *
 * Antes era UMA chamada sem `page`: acima de 100 linhas as mais antigas
 * desapareciam em silencio. Com 5 linhas por mes sao 60 no primeiro ano e 120 no
 * segundo, entao o teto seria batido em 2027 sem nenhum sinal.
 *
 * `include_closed=false` de proposito: FINALIZADO e arquivo, e o seletor de periodo
 * so oferece o que ainda esta em jogo. O efeito colateral aceito e nao dar para
 * abrir um mes finalizado no painel.
 *
 * Lote 1 para nao trocar 1 chamada por 4 numa lista pequena — ver buscarPaginado.
 */
export async function getMetas() {
  return comCache(cacheMetas, async () => {
    const tasks = await buscarPaginado(LISTA_METAS, 'include_closed=false', 1);
    const linhas = tasks.map(mapMeta);
    const porId = new Map();
    for (const l of linhas) porId.set(l.id, { listId: LISTA_METAS, gerente: l.gerente });
    return { linhas, porId };
  });
}

/**
 * Confirma que a task pertence a uma das duas listas permitidas e devolve o
 * gerente dono dela. Usa os indices ja carregados; se a task for nova e ainda
 * nao estiver no cache, faz UMA chamada extra e guarda o resultado.
 *
 * @returns {Promise<{listId:string, gerente:string|null}|null>} null = fora do escopo
 */
export async function localizarTask(taskId) {
  const agora = Date.now();

  // 1. Indice de tasks ja resolvidas: ZERO chamadas.
  const guardado = cacheTasks.get(taskId);
  if (guardado && agora - guardado.em < TTL_TASK_MS) {
    return guardado.permitida ? { listId: guardado.listId, gerente: guardado.gerente } : null;
  }

  // 2. Caches de leitura, SO se ja estiverem quentes: ZERO chamadas.
  //    Aqui NAO chamamos getCarteira()/getMetas() de proposito. Elas custam 28 e 1
  //    chamadas quando frias, e uma escrita nao pode pagar isso: a ordem anterior
  //    (carteira inteira primeiro) fazia cada set-field custar 29 chamadas de uma
  //    cota medida em 100/min, e invalidarCarteira() garantia que a escrita
  //    seguinte pagasse de novo.
  const carteira = soSeQuente(cacheCarteira);
  if (carteira) {
    const naCarteira = carteira.porId.get(taskId);
    if (naCarteira) return naCarteira;
  }
  const metas = soSeQuente(cacheMetas);
  if (metas) {
    const nasMetas = metas.porId.get(taskId);
    if (nasMetas) return nasMetas;
  }

  // 3. A task sozinha: UMA chamada. Nao encontrar no cache quente nao decide nada
  //    — a task pode ser nova, ou estar na outra lista.
  const task = await buscarTaskUnica(taskId);
  if (!task) {
    cacheTasks.set(taskId, { em: agora, permitida: false });
    return null;
  }

  const listId = String(task?.list?.id || '');
  if (!LISTAS_PERMITIDAS.has(listId)) {
    cacheTasks.set(taskId, { em: agora, permitida: false });
    return null;
  }

  const gerente = cfVal(task, CF.GERENTE);
  if (cacheTasks.size > 2000) cacheTasks.clear();
  cacheTasks.set(taskId, { em: agora, permitida: true, listId, gerente });
  return { listId, gerente };
}

/** POST em /task/{taskId}/field/{fieldId}. Ambos os ids ja validados pelo endpoint. */
export async function gravarCampo(taskId, fieldId, value, extra = {}) {
  // `extra` hoje só serve para `value_options` (ex.: { time: true } em campo
  // de data, senão o ClickUp guarda só o dia e o horário se perde).
  return cu(`/task/${taskId}/field/${fieldId}`, {
    method: 'POST',
    body: JSON.stringify({ value, ...extra }),
  });
}

/**
 * Apaga o valor de um campo personalizado.
 *
 * No ClickUp isso e DELETE no mesmo endpoint — nao existe "POST com value null".
 * E o UNICO caminho de escrita do proxy que nao e POST, e chega aqui somente para os
 * campos marcados `limpavel` em CAMPOS_ESCRITA. Hoje so o Evento: Camp 2026.
 *
 * Responde 200 com corpo vazio, por isso `semCorpo`.
 */
export async function limparCampo(taskId, fieldId) {
  return cu(`/task/${taskId}/field/${fieldId}`, { method: 'DELETE' }, { semCorpo: true });
}

/**
 * Cria uma task de log em LISTA_PROPOSTAS_WAIPE — uma por proposta gerada no
 * simulador Waipe. `payload` ja vem validado e saneado pelo endpoint
 * (log-proposta, em clickup.js); esta funcao so faz o POST.
 */
export async function criarTaskPropostaWaipe(payload) {
  return cu(`/list/${LISTA_PROPOSTAS_WAIPE}/task`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Cria a task-pai de um projeto de implantacao em LISTA_IMPLANTACOES_WAIPE.
 * `payload` ja vem validado pelo endpoint (criar-implantacao, em clickup.js).
 */
export async function criarTaskImplantacao(payload) {
  return cu(`/list/${LISTA_IMPLANTACOES_WAIPE}/task`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** Cria uma subtask (agente do backlog) presa a `parentId`, na mesma lista. */
export async function criarSubtaskAgente(parentId, payload) {
  return cu(`/list/${LISTA_IMPLANTACOES_WAIPE}/task`, {
    method: 'POST',
    body: JSON.stringify({ ...payload, parent: parentId }),
  });
}

/**
 * Ids das opções do campo dropdown "👤 Gerente de Contas" (CF.GERENTE) na
 * lista Carteiras — confirmados ao vivo via GET /list/{LISTA_CARTEIRA}/field
 * (não tem como descobrir isso só lendo tasks, já que cfVal traduz o id pra
 * nome e descarta o id). Ordem AQUI é a ordem do rodízio (ver
 * definir-gerente-contas em clickup.js) — não é ordem alfabética nem a
 * mesma do ClickUp.
 */
// Guilherme Camargo (opção e9e55de1-cf37-48c9-9760-c6d50c474dde) e Lucineia Felix
// (cbcf04f4-da02-4ff7-8515-c2e3ab53961e) saíram da equipe em dez/2026: fora do
// rodízio, e as carteiras deles foram redistribuídas entre Gian e Patricia.
export const GERENTE_OPCOES = [
  { nome: 'Gian Luca', id: '7fe6407b-3c75-48b1-bfb5-d429be6d68d8' },
  { nome: 'Patricia Carvalho', id: 'c6e1ad22-ed55-42ea-9ea7-88ff3df65a18' },
];

/**
 * Cria o cliente na lista Carteiras — parte do fluxo "Definir Gerente de
 * Contas" (definir-gerente-contas, em clickup.js): junto com o rodízio,
 * isso substitui o processo manual de "rodar a API do ClickUp pra buscar
 * no Londriconnect" pra dar entrada num cliente novo. `idNucleo` é
 * NUMBER no ClickUp (campo "ID NÚCLEO"); `cnpj` é texto curto.
 */
export async function criarClienteCarteira({ nome, idNucleo, cnpj, gerenteOpcaoId }) {
  const criado = await cu(`/list/${LISTA_CARTEIRA}/task`, {
    method: 'POST',
    body: JSON.stringify({
      name: nome,
      custom_fields: [
        { id: CF.ID_NUCLEO, value: Number(idNucleo) || 0 },
        { id: CF.CNPJ, value: cnpj },
        { id: CF.GERENTE, value: gerenteOpcaoId },
      ],
    }),
  });
  invalidarCarteira();
  return criado;
}

/**
 * Atualiza só o Gerente de Contas de um cliente que JÁ existe na Carteira
 * (mesmo ID Núcleo) — usado por definir-gerente-contas quando
 * localizarCarteiraPorIdNucleo acha uma entrada existente, pra não criar
 * uma segunda task duplicada pro mesmo cliente (ex: outro projeto de
 * implantação do mesmo ID Núcleo já passou por este fluxo antes).
 */
export async function atualizarGerenteCarteira(taskId, gerenteOpcaoId) {
  await gravarCampo(taskId, CF.GERENTE, gerenteOpcaoId);
  invalidarCarteira();
}

// ── Token assinado de projeto ────────────────────────────────────────────
// Mesmo esquema HMAC de assinarEstadoGoogle/verificarEstadoGoogle
// (api/_lib/google.js) — payload base64url + HMAC-SHA256 com
// SESSION_SECRET, comparação em tempo constante. Usado pelo link público do
// formulário de dados tributários (api/formulario-tributario.js): sem isso,
// bastaria adivinhar/iterar o id de outro projeto pra ler/escrever nele.
// Sem expiração de propósito — o cliente pode levar dias pra preencher.

export class ErroConfigToken extends Error {
  constructor() {
    super('SESSION_SECRET ausente ou com menos de 32 caracteres.');
    this.name = 'ErroConfigToken';
  }
}

function segredoToken() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new ErroConfigToken();
  return s;
}

function hmacToken(dados) {
  return crypto.createHmac('sha256', segredoToken()).update(dados).digest();
}

const b64Token = (buf) => Buffer.from(buf).toString('base64url');

/** Token que amarra um link público a UM projeto específico (taskId). */
export function assinarTokenProjeto(taskId) {
  const corpo = b64Token(JSON.stringify({ taskId: String(taskId) }));
  return `${corpo}.${b64Token(hmacToken(corpo))}`;
}

/** Valida o token; devolve o taskId amarrado, ou null se inválido/adulterado. */
export function verificarTokenProjeto(token) {
  if (typeof token !== 'string' || token.length > 512) return null;
  const ponto = token.indexOf('.');
  if (ponto < 1 || ponto === token.length - 1) return null;

  const corpo = token.slice(0, ponto);
  const assinatura = Buffer.from(token.slice(ponto + 1));
  const esperada = Buffer.from(b64Token(hmacToken(corpo)));
  if (assinatura.length !== esperada.length) return null;
  if (!crypto.timingSafeEqual(assinatura, esperada)) return null;

  let p;
  try {
    p = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!p || typeof p.taskId !== 'string' || !p.taskId) return null;
  return p.taskId;
}

/**
 * Token do link do CRONOGRAMA do cliente: amarra o link a UM projeto e a uma versão de link
 * (`linkVersao` no estado do cronograma). Trocar a versão no painel derruba o link antigo. Assinatura própria
 * (prefixo "cronograma:"), então o token do formulário tributário NÃO abre esta página, nem o contrário.
 */
export function assinarTokenCronograma(taskId, versao = 1) {
  const corpo = b64Token(JSON.stringify({ t: String(taskId), v: Number(versao) || 1 }));
  return `${corpo}.${b64Token(hmacToken(`cronograma:${corpo}`))}`;
}

/** Valida o token do cronograma; devolve `{ taskId, versao }` ou null. */
export function verificarTokenCronograma(token) {
  if (typeof token !== 'string' || token.length > 512) return null;
  const ponto = token.indexOf('.');
  if (ponto < 1 || ponto === token.length - 1) return null;
  const corpo = token.slice(0, ponto);
  const assinatura = Buffer.from(token.slice(ponto + 1));
  const esperada = Buffer.from(b64Token(hmacToken(`cronograma:${corpo}`)));
  if (assinatura.length !== esperada.length) return null;
  if (!crypto.timingSafeEqual(assinatura, esperada)) return null;
  let p;
  try {
    p = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!p || typeof p.t !== 'string' || !p.t || !Number.isInteger(p.v)) return null;
  return { taskId: p.t, versao: p.v };
}

/**
 * Versão CURTA do token acima — pra link de WhatsApp/SMS, onde tamanho
 * importa e o destino (formulario-tributario.html) já reaplica a mesma
 * verificação de sempre (verificarTokenProjeto) depois do redirect; este
 * código só precisa resistir a adivinhação, não durar uma sessão inteira.
 * Assinatura truncada em 8 bytes (64 bits) — inviável de forçar por
 * tentativa num endpoint com rede de por meio, mas bem mais curta que a
 * assinatura SHA-256 inteira (32 bytes) do token completo. Mesmo segredo
 * (SESSION_SECRET) e mesmo HMAC de assinarTokenProjeto/verificarTokenProjeto,
 * só reaproveitados aqui num formato mais compacto.
 */
export function assinarLinkCurto(taskId) {
  const id = String(taskId);
  const assinatura = hmacToken(id).subarray(0, 8);
  return `${id}.${b64Token(assinatura)}`;
}

/** Valida o código curto; devolve o taskId, ou null se inválido/adulterado. */
export function verificarLinkCurto(codigo) {
  if (typeof codigo !== 'string' || codigo.length > 100) return null;
  const ponto = codigo.lastIndexOf('.');
  if (ponto < 1 || ponto === codigo.length - 1) return null;

  const id = codigo.slice(0, ponto);
  const assinatura = Buffer.from(codigo.slice(ponto + 1));
  const esperada = Buffer.from(b64Token(hmacToken(id).subarray(0, 8)));
  if (assinatura.length !== esperada.length) return null;
  if (!crypto.timingSafeEqual(assinatura, esperada)) return null;
  return id;
}

// ── Segredo cifrado em repouso (senha do certificado digital) ───────────
// AES-256-GCM com chave derivada de SESSION_SECRET (mesmo segredo usado nos
// tokens acima — nenhuma variável de ambiente nova). Existe porque a senha
// do certificado digital do cliente, diferente dos outros campos
// tributários, é uma credencial de verdade: gravar ela em texto puro no
// bloco JSON da description deixaria visível pra qualquer pessoa com acesso
// à lista no ClickUp (time inteiro, não só quem está de fato configurando
// o certificado), fora de exports/auditoria do próprio ClickUp. Cifrado,
// só quem chama a API com sessão autenticada (mesma trava de sempre) lê o
// valor em claro de volta — ver sanearDadosTributarios/dadosTributariosParaGravar
// em api/clickup.js.
function chaveCripto() {
  return crypto.createHash('sha256').update(segredoToken()).digest();
}

/** Cifra um texto (ex: senha do certificado). String vazia devolve string vazia — nada a cifrar. */
export function criptografarSegredo(texto) {
  if (!texto) return '';
  const iv = crypto.randomBytes(12);
  const cifra = crypto.createCipheriv('aes-256-gcm', chaveCripto(), iv);
  const cifrado = Buffer.concat([cifra.update(String(texto), 'utf8'), cifra.final()]);
  return Buffer.concat([iv, cifra.getAuthTag(), cifrado]).toString('base64');
}

/** Decifra o que criptografarSegredo produziu. Qualquer valor malformado/de outra chave devolve '' (nunca lança). */
export function descriptografarSegredo(valorCifrado) {
  if (!valorCifrado) return '';
  try {
    const buf = Buffer.from(valorCifrado, 'base64');
    // iv (12) + authTag (16) + pelo menos 1 byte cifrado — abaixo disso nao
    // e um valor que criptografarSegredo poderia ter produzido. Sem esse
    // corte, um authTag curto (base64 truncado/lixo) cai num aviso de
    // depreciacao do Node (GCM com tag < 128 bits) antes mesmo de falhar.
    if (buf.length < 29) return '';
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const cifrado = buf.subarray(28);
    const decifra = crypto.createDecipheriv('aes-256-gcm', chaveCripto(), iv);
    decifra.setAuthTag(tag);
    return Buffer.concat([decifra.update(cifrado), decifra.final()]).toString('utf8');
  } catch {
    return '';
  }
}

/** PUT generico em /task/{id} — nome, descricao, status, due_date. */
export async function atualizarTask(taskId, payload) {
  return cu(`/task/${taskId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

/** Cria uma reserva de agenda em LISTA_RESERVAS_AGENDA. */
export async function criarReserva(payload) {
  return cu(`/list/${LISTA_RESERVAS_AGENDA}/task`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** Todas as reservas de agenda — lista pequena (so os horarios marcados), 1 chamada basta. */
export async function listarReservas() {
  return buscarPaginado(LISTA_RESERVAS_AGENDA, '', 1);
}

/** Cria um registro de Atividade CSQ (mencao/churn/renovacao) em LISTA_ATIVIDADES_CSQ. */
export async function criarAtividadeCsq(payload) {
  return cu(`/list/${LISTA_ATIVIDADES_CSQ}/task`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** Todas as Atividades CSQ registradas — lista pequena, 1 chamada basta. */
export async function listarAtividadesCsq() {
  return buscarPaginado(LISTA_ATIVIDADES_CSQ, '', 1);
}

/** Todas as tasks de LISTA_GOOGLE_TOKENS — no maximo 1 por ISM, lista minuscula. */
export async function listarTokensGoogle() {
  return buscarPaginado(LISTA_GOOGLE_TOKENS, '', 1);
}

/** Todos os modelos de mensagem salvos — lista pequena, 1 chamada basta. */
export async function listarModelosMensagem() {
  return buscarPaginado(LISTA_MODELOS_MENSAGEM, '', 1);
}

export async function criarModeloMensagem(payload) {
  return cu(`/list/${LISTA_MODELOS_MENSAGEM}/task`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// Identifica de quem e cada task pelo PROPRIO conteudo salvo (campo ismId no
// JSON), nunca pelo assignee do ClickUp — o assignee e so um bonus visual pra
// quem abrir a lista manualmente; depender dele pra achar o token e fragil
// (um ISM sem acesso de guest configurado NESSA lista especifica faz o
// ClickUp aceitar a criacao da task mas descartar o assignee em silencio,
// sem erro nenhum — foi exatamente isso que aconteceu na primeira conexao
// real testada).
function tokenDoIsm(tasks, ismId) {
  return tasks.find((t) => Number(parseWaipeState(t.description).ismId) === Number(ismId));
}

/** Refresh token salvo do ISM, ou null se ele nunca conectou o Google. */
export async function obterTokenGoogle(ismId) {
  const tasks = await listarTokensGoogle();
  const task = tokenDoIsm(tasks, ismId);
  if (!task) return null;
  const estado = parseWaipeState(task.description);
  return estado.refreshToken ? { ...estado, taskId: task.id } : null;
}

/** Cria ou atualiza a task de token do ISM (1 por pessoa, achada pelo ismId salvo). */
export async function salvarTokenGoogle(ismId, refreshToken) {
  const nome = ISM_OPCOES.find((o) => o.id === Number(ismId))?.nome || String(ismId);
  const estado = { ismId: Number(ismId), refreshToken, conectadoEm: Date.now() };
  const tasks = await listarTokensGoogle();
  const existente = tokenDoIsm(tasks, ismId);
  if (existente) {
    return atualizarTask(existente.id, { markdown_description: JSON.stringify(estado) });
  }
  return cu(`/list/${LISTA_GOOGLE_TOKENS}/task`, {
    method: 'POST',
    body: JSON.stringify({
      name: `Google Calendar — ${nome}`,
      assignees: [Number(ismId)],
      markdown_description: JSON.stringify(estado),
    }),
  });
}

// ── Conexao de e-mail (envio via Gmail) — mesma lista LISTA_GOOGLE_TOKENS,
// autorizacao INDEPENDENTE da agenda (escopo separado, ver _lib/google.js).
// Cada pessoa conecta o proprio Gmail (chave = sessao.nome), ou a Gestao
// conecta uma conta unica compartilhada (chave = CONTA_EMAIL_COMPARTILHADA)
// pra quem nao quiser conectar a propria. Tasks de e-mail tem `tipo:'email'`
// e uma `chave` STRING (nunca `ismId`), entao convivem na mesma lista sem
// colidir com os tokens de calendar (que nao tem `tipo`/`chave`). Sem
// assignee — `chave` nao e necessariamente um id de usuario do ClickUp. ──

export const CONTA_EMAIL_COMPARTILHADA = 'compartilhada';

// Feriados e recessos da empresa (Gestão): mesma lista, `tipo:'feriado'`, uma task por período. Sem `ismId` nem
// `refreshToken`, então as rotinas que leem os tokens ignoram. Ver _lib/feriados.js.
function estadoDeFeriado(t) {
  const e = parseWaipeState(t.description);
  if (e.tipo !== 'feriado' || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.de))) return null;
  return { id: t.id, de: e.de, ate: /^\d{4}-\d{2}-\d{2}$/.test(String(e.ate)) && e.ate >= e.de ? e.ate : e.de, descricao: String(e.descricao || t.name || ''), por: e.por || null, em: Number(e.em) || null };
}
export async function listarFeriadosRegistrados() {
  return (await listarTokensGoogle()).map(estadoDeFeriado).filter(Boolean);
}
export async function salvarFeriadoRegistrado({ de, ate, descricao, por }) {
  const estado = { tipo: 'feriado', de, ate, descricao, por, em: Date.now() };
  return cu(`/list/${LISTA_GOOGLE_TOKENS}/task`, {
    method: 'POST',
    body: JSON.stringify({ name: `Feriado — ${descricao}`, markdown_description: JSON.stringify(estado) }),
  });
}
export async function removerFeriadoRegistrado(taskId) {
  return cu(`/task/${taskId}`, { method: 'DELETE' }, { semCorpo: true });
}

// Agenda (só leitura) do gerente de contas para o "Planejar meu dia": mesma
// lista, `tipo:'agenda'`, chave = nome de login.
function tokenDeAgenda(tasks, chave) {
  return tasks.find((t) => {
    const estado = parseWaipeState(t.description);
    return estado.tipo === 'agenda' && estado.chave === chave;
  });
}
export async function obterTokenAgenda(chave) {
  const task = tokenDeAgenda(await listarTokensGoogle(), chave);
  if (!task) return null;
  const estado = parseWaipeState(task.description);
  return estado.refreshToken ? { ...estado, taskId: task.id } : null;
}
export async function salvarTokenAgenda(chave, refreshToken) {
  const estado = { tipo: 'agenda', chave, refreshToken, conectadoEm: Date.now() };
  const existente = tokenDeAgenda(await listarTokensGoogle(), chave);
  if (existente) return atualizarTask(existente.id, { markdown_description: JSON.stringify(estado) });
  return cu(`/list/${LISTA_GOOGLE_TOKENS}/task`, {
    method: 'POST',
    body: JSON.stringify({ name: `Agenda (leitura) — ${chave}`, markdown_description: JSON.stringify(estado) }),
  });
}

function tokenDeEmail(tasks, chave) {
  return tasks.find((t) => {
    const estado = parseWaipeState(t.description);
    return estado.tipo === 'email' && estado.chave === chave;
  });
}

/** Refresh token de e-mail salvo pra essa chave (nome de login, ou a conta
 * compartilhada), ou null se nunca foi conectado. */
export async function obterTokenEmail(chave) {
  const tasks = await listarTokensGoogle();
  const task = tokenDeEmail(tasks, chave);
  if (!task) return null;
  const estado = parseWaipeState(task.description);
  return estado.refreshToken ? { ...estado, taskId: task.id } : null;
}

/** Cria ou atualiza a task de token de e-mail dessa chave (1 por chave). */
export async function salvarTokenEmail(chave, refreshToken, emailConectado) {
  const nomeExibicao = chave === CONTA_EMAIL_COMPARTILHADA ? 'Conta compartilhada' : chave;
  const estado = { tipo: 'email', chave, refreshToken, emailConectado, conectadoEm: Date.now() };
  const tasks = await listarTokensGoogle();
  const existente = tokenDeEmail(tasks, chave);
  if (existente) {
    return atualizarTask(existente.id, { markdown_description: JSON.stringify(estado) });
  }
  return cu(`/list/${LISTA_GOOGLE_TOKENS}/task`, {
    method: 'POST',
    body: JSON.stringify({
      name: `Gmail (envio) — ${nomeExibicao}`,
      markdown_description: JSON.stringify(estado),
    }),
  });
}

// ── Snapshot pré-calculado da aba Indicadores — mesma lista
// LISTA_GOOGLE_TOKENS (`tipo:'indicadores_snapshot'`, distinto de token de
// calendar/e-mail pela ausência/diferença de `tipo`, mesmo convívio já usado
// pelos tokens de e-mail acima). Gerado 1x/dia pelo cron (job=snapshot-
// indicadores, ~10min depois do relatório de finalização das 7h) — antes
// disso, a aba Indicadores reaproveitava projetosCache, que só existia se
// alguém já tivesse aberto a lista de projetos primeiro (buscando o
// histórico INTEIRO de Entregue/Cancelado, que só cresce). Base64 (não
// JSON puro em markdown_description) pelo mesmo motivo da conversa do Flow
// IA logo abaixo: o resumo de finalização gerado por IA pode conter
// caractere de markdown que o ClickUp canoniza e corrompe o JSON salvo. ──

function codificarSnapshotIndicadores(estado) {
  return Buffer.from(JSON.stringify(estado), 'utf8').toString('base64');
}
function decodificarSnapshotIndicadores(description) {
  try {
    return JSON.parse(Buffer.from(String(description || '').trim(), 'base64').toString('utf8'));
  } catch (e) {
    return null;
  }
}

function taskDoSnapshotIndicadores(tasks) {
  return tasks.find((t) => decodificarSnapshotIndicadores(t.description)?.tipo === 'indicadores_snapshot');
}

/** `{ linhas, geradoEm }` do último snapshot salvo, ou null se nunca rodou. */
export async function obterSnapshotIndicadores() {
  const tasks = await listarTokensGoogle();
  const task = taskDoSnapshotIndicadores(tasks);
  if (!task) return null;
  const estado = decodificarSnapshotIndicadores(task.description);
  if (!estado || !Array.isArray(estado.linhas)) return null;
  return { linhas: estado.linhas, geradoEm: Number(estado.geradoEm) || null };
}

/** Cria ou atualiza a task única do snapshot (1 no total, não 1 por pessoa). */
export async function salvarSnapshotIndicadores(linhas) {
  const corpo = codificarSnapshotIndicadores({ tipo: 'indicadores_snapshot', linhas, geradoEm: Date.now() });
  const tasks = await listarTokensGoogle();
  const existente = taskDoSnapshotIndicadores(tasks);
  if (existente) {
    return atualizarTask(existente.id, { markdown_description: corpo });
  }
  return cu(`/list/${LISTA_GOOGLE_TOKENS}/task`, {
    method: 'POST',
    body: JSON.stringify({
      name: 'Snapshot — Indicadores',
      markdown_description: corpo,
    }),
  });
}

// ── Conversas do chat de geração de flow do Waipe Flow por IA — mesma
// chave de tokenDeEmail acima (sessao.nome), mas NUNCA usa parseWaipeState/
// stringifyWaipeState aqui: as mensagens da IA legitimamente contêm blocos
// ```json cercados por crase — confirmado ao vivo que o ClickUp CANONIZA o
// markdown_description (interpreta as crases como marcação real e as some
// na volta), corrompendo o JSON gravado assim que a task é salva. Descrição
// vira base64 puro (alfabeto sem nenhum caractere especial de markdown) —
// o ClickUp não tem o que reinterpretar. ─────────────────────────────────

function codificarConversaFlowIa(estado) {
  return Buffer.from(JSON.stringify(estado), 'utf8').toString('base64');
}
function decodificarConversaFlowIa(description) {
  try {
    return JSON.parse(Buffer.from(String(description || '').trim(), 'base64').toString('utf8'));
  } catch (e) {
    return null;
  }
}

async function listarConversasFlowIa() {
  return buscarPaginado(LISTA_FLOWS_IA, '', 1);
}

function conversaDoNome(tasks, nome) {
  return tasks.find((t) => decodificarConversaFlowIa(t.description)?.nome === nome);
}

/** Histórico salvo da pessoa, ou array vazio se ela nunca conversou. */
export async function obterConversaFlowIa(nome) {
  const tasks = await listarConversasFlowIa();
  const task = conversaDoNome(tasks, nome);
  if (!task) return { taskId: null, mensagens: [] };
  const estado = decodificarConversaFlowIa(task.description);
  return { taskId: task.id, mensagens: Array.isArray(estado?.mensagens) ? estado.mensagens : [] };
}

/** Cria ou atualiza a task de conversa dessa pessoa (1 por nome). */
export async function salvarConversaFlowIa(nome, mensagens) {
  const corpo = codificarConversaFlowIa({ nome, mensagens, atualizadoEm: Date.now() });
  const tasks = await listarConversasFlowIa();
  const existente = conversaDoNome(tasks, nome);
  if (existente) {
    return atualizarTask(existente.id, { markdown_description: corpo });
  }
  return cu(`/list/${LISTA_FLOWS_IA}/task`, {
    method: 'POST',
    body: JSON.stringify({
      name: `Flow IA — ${nome}`,
      markdown_description: corpo,
    }),
  });
}

/**
 * DELETE /task/{id} — usado pra cancelar uma reserva, e (nível Gestão) pra
 * excluir um projeto de teste inteiro. O ClickUp exclui as subtasks junto
 * (agentes/soluções) — não precisa apagar uma a uma. Responde 200 com corpo
 * vazio.
 */
export async function excluirTask(taskId) {
  return cu(`/task/${taskId}`, { method: 'DELETE' }, { semCorpo: true });
}

/**
 * DELETE /comment/{id} — exclui um comentário nativo do ClickUp (nota do
 * ISM, resumo de IA etc). Só o nível Gestão pode chamar isso (ver
 * excluir-comentario-implantacao, em clickup.js) — comentário é histórico
 * do projeto, apagar é exceção, não fluxo normal.
 */
export async function excluirComentario(comentarioId) {
  return cu(`/comment/${comentarioId}`, { method: 'DELETE' }, { semCorpo: true });
}

/** GET de uma task sozinha, sem subtasks. `null` se o ClickUp disser 404/400. */
export async function obterTask(taskId) {
  try {
    return await cu(`/task/${taskId}`);
  } catch (e) {
    if (e instanceof ErroUpstream && (e.status === 404 || e.status === 400)) return null;
    throw e;
  }
}

/**
 * Todas as tasks-pai de LISTA_IMPLANTACOES_WAIPE. Lote 1: e uma lista pequena
 * (uma linha por cliente em implantacao), mesmo raciocinio de getMetas.
 */
export async function listarImplantacoes() {
  // include_custom_fields=true: sem isso, custom_fields vem vazio pra cada
  // task e alertasDaTask() nunca acharia o campo Alertas (🚨) na listagem —
  // só o GET de uma task sozinha (obterTask/obterTaskComSubtasks) traz isso
  // por padrão, o endpoint de LISTAGEM precisa do parâmetro explícito.
  //
  // subtasks=true: faz as subtasks (agentes/soluções) virem junto na MESMA
  // lista paginada, cada uma com `parent` apontando pro projeto — dá pra
  // montar os "itens" de cada projeto (listarImplantacoesAcao) sem 1
  // chamada extra por projeto. Quem só queria os projetos (ex: o rodízio
  // de definir-gerente-contas) não quebra: as subtasks não têm os campos
  // que esses laços procuram (rodizioEm, cnpj…), então são ignoradas ali.
  return buscarPaginado(LISTA_IMPLANTACOES_WAIPE, 'include_closed=true&include_custom_fields=true&subtasks=true', 1);
}

/**
 * Só os projetos (e itens) ainda ABERTOS — usada pelo auto-refresh de
 * 1min da lista de projetos (ver implantacao-waipe.html). A versão
 * completa pagina o histórico inteiro (todo projeto Entregue/Cancelado já
 * existente) a cada chamada — sem custo hoje, mas cresce todo santo dia
 * (2026-09-28: a usuária notou isso numa demonstração ao vivo, cota
 * compartilhada de 100/min estourando só de trocar de aba algumas vezes).
 * O tick recorrente não precisa reler esse histórico — só o que pode ter
 * mudado de status/ISM/CSM de verdade, que é sempre um conjunto pequeno e
 * estável (os projetos em andamento). Quem chama funde o resultado com o
 * que já tinha em cache pros já-fechados, em vez de substituir tudo.
 *
 * `include_closed=false` sozinho NÃO funciona aqui — testado ao vivo
 * (2026-09-28): combinado com `subtasks=true`, o ClickUp devolve os
 * mesmos 243 registros com ou sem a flag, apesar de "concluído" ser um
 * status do tipo "done" na lista. `statuses[]` filtrando pelo nome exato
 * dos status abertos é o que de fato reduz (243 → 179 no teste). Só tem
 * dois hoje ("pendente" e "in progress" — "concluído" é o terceiro e
 * único fechado); se um novo status for criado na lista, ele PRECISA
 * entrar aqui também, senão os projetos nele somem do auto-refresh.
 */
export async function listarImplantacoesAbertas() {
  return buscarPaginado(
    LISTA_IMPLANTACOES_WAIPE,
    'include_custom_fields=true&subtasks=true&statuses%5B%5D=pendente&statuses%5B%5D=in%20progress',
    1
  );
}

/**
 * Uma task-pai (projeto) e suas subtasks (agentes), cada uma com a descricao
 * completa. `include_subtasks=true` no GET devolve os IDS das subtasks; o
 * conteudo de cada uma (description) so vem confiavel buscando-a de novo —
 * por isso o Promise.all abaixo, no mesmo padrao de buscarPaginado.
 */
export async function obterTaskComSubtasks(taskId) {
  const pai = await cu(`/task/${taskId}?include_subtasks=true`);
  const subIds = Array.isArray(pai.subtasks) ? pai.subtasks.map((s) => s.id).filter(Boolean) : [];
  const subtasks = subIds.length ? await Promise.all(subIds.map((id) => cu(`/task/${id}`))) : [];
  return { pai, subtasks };
}

/** Comentario nativo do ClickUp numa task (nota do ISM durante o fluxo). */
export async function criarComentario(taskId, texto) {
  return cu(`/task/${taskId}/comment`, {
    method: 'POST',
    body: JSON.stringify({ comment_text: texto }),
  });
}

/** Edita o texto de um comentario ja existente (ex: corrigir um nome digitado errado numa migracao) — preserva a data/posicao original, diferente de excluir+recriar. */
export async function atualizarComentario(comentarioId, texto) {
  return cu(`/comment/${comentarioId}`, {
    method: 'PUT',
    body: JSON.stringify({ comment_text: texto }),
  });
}

/**
 * Comentarios nativos de uma task, mais recentes primeiro (como o ClickUp
 * devolve) — paginado por completo. O ClickUp so devolve ate 25 por
 * chamada; sem paginar, qualquer task com mais de 25 comentarios (comum
 * depois de uma migracao com dezenas de notas/atividades, ou so de uso
 * normal ao longo do tempo) perdia os mais antigos em silencio — tanto no
 * card "Comentarios" quanto no relatorio de finalizacao por IA, que
 * justamente precisa do historico inteiro.
 */
/** Só a primeira página de comentários (os ~25 mais recentes): para as notificações. */
export async function comentariosRecentes(taskId) {
  const r = await cu(`/task/${taskId}/comment`);
  return Array.isArray(r.comments) ? r.comments : [];
}

export async function listarComentarios(taskId) {
  const todos = [];
  let start, startId;
  for (let volta = 0; volta < 100; volta++) {
    const qs = start != null ? `?start=${start}&start_id=${startId}` : '';
    const r = await cu(`/task/${taskId}/comment${qs}`);
    const comentariosDaPagina = Array.isArray(r.comments) ? r.comments : [];
    if (!comentariosDaPagina.length) break;
    todos.push(...comentariosDaPagina);
    const ultimo = comentariosDaPagina[comentariosDaPagina.length - 1];
    if (!ultimo?.date || (start === ultimo.date && startId === ultimo.id)) break;
    start = ultimo.date;
    startId = ultimo.id;
    if (comentariosDaPagina.length < 25) break;
  }
  return todos;
}

/**
 * Upload de anexo (multipart/form-data) — a unica chamada ao ClickUp que nao
 * pode passar por `cu()`: o `fetch` precisa gerar o boundary sozinho a partir
 * do `FormData`, e `cu()` sempre forca `Content-Type: application/json`.
 * Mesmo tratamento de cota/erro de `cu()`, só que sem JSON.stringify no corpo.
 */
async function cuMultipart(path, form) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { Authorization: chave() },
    body: form,
  });
  registrarCota(r);
  if (!r.ok) {
    await r.text().catch(() => '');
    throw new ErroUpstream(r.status, r.status === 429 ? esperaDe(r) : null);
  }
  return r.json();
}

/**
 * Anexa um arquivo a uma task (projeto ou subtask de implantacao) — usado
 * tanto pelo botao de anexo no "Resumo do projeto" quanto por um print colado
 * num comentario (que primeiro sobe como anexo, depois entra no texto do
 * comentario como link). `base64` ja vem decodificado do corpo da requisicao
 * pelo endpoint (anexar-arquivo-implantacao, em clickup.js) — aqui so monta o
 * multipart e envia.
 */
export async function anexarArquivoTask(taskId, { nomeArquivo, mimeType, base64 }) {
  const buffer = Buffer.from(base64, 'base64');
  const blob = new Blob([buffer], { type: mimeType || 'application/octet-stream' });
  const form = new FormData();
  form.append('attachment', blob, nomeArquivo);
  return cuMultipart(`/task/${taskId}/attachment`, form);
}

/**
 * ISMs (Implementation Success Managers) responsaveis por implantacao — papel
 * diferente do CSM (que e dono de carteira, atribuido por texto). Aqui e
 * assignee DE VERDADE do ClickUp, por isso a allowlist e por id de usuario do
 * workspace (confirmados via clickup_get_workspace_members), no mesmo espirito
 * de CAMPOS_ESCRITA: um id fora daqui e descartado, nunca vira 500.
 */
export const ISM_OPCOES = [
  { id: 118125102, nome: 'Bruno Vaz' },
  { id: 48933858, nome: 'Erica Fernanda' },
];

/**
 * CSMs (donos de carteira) que TAMBEM agendam reunião com cliente (retenção/
 * renovação) — mesmo espírito de ISM_OPCOES: ids reais de membro do
 * workspace (confirmados via clickup_get_workspace_members), não os UUIDs de
 * opção de campo de GERENTE_OPCOES (aquilo é só o valor de um dropdown,
 * nunca assignable). Usado pra generalizar a agenda (RESPONSAVEL_IDS_VALIDOS
 * em clickup.js) e pra allowlist de menção (PESSOAS_MENCIONAVEIS).
 */
export const CSM_OPCOES = [
  { id: 99916966, nome: 'Gian Luca' },
  { id: 118095192, nome: 'Patricia Carvalho' },
];

/**
 * Quem pode ser acionado por "@Nome" num comentário (ver mencoesNoTexto em
 * clickup.js) — allowlist fechada, nunca texto livre. A Aline não tem
 * id de ISM/CSM (ismId:null na sessão — ver PERFIS em _lib/auth.js), por isso
 * entra à parte aqui. (Daiane e Vanessa saíram do fluxo de implantação em 2026-12.)
 */
export const PESSOAS_MENCIONAVEIS = [
  { id: 48749540, nome: 'Aline' },
  ...ISM_OPCOES,
  ...CSM_OPCOES,
];

// ── Estado do fluxo Waipe embutido na descricao ────────────────────────────
//
// O workflow de status do ClickUp e fixo por espaco (pendente/in progress/
// agendado/bloqueado/cancelado/concluido/Closed — confirmado lendo
// LISTA_PROPOSTAS_WAIPE, mesmo espaco) e nao ha ferramenta para criar um novo
// conjunto de status por lista. Por isso a etapa fina do fluxo (escopo ->
// alinhamento -> construcao -> testes -> entrega), a fila de prioridade e os
// checklists por agente NAO viram status: viram um bloco JSON no fim da
// descricao da task.
//
// IMPORTANTE, confirmado com uma task real: o ClickUp reescreve
// `markdown_description` para texto simples na leitura (`description` e
// `text_content`) e DESCARTA toda sintaxe markdown — negrito, divisor `---`,
// fence de codigo, tudo. Um delimitador como ```` ```waipe-state ```` some
// no round-trip; so o TEXTO fica. Por isso o bloco nao e localizado por
// marcador nenhum: e o ULTIMO valor JSON valido da descricao, procurado de
// tras para frente a partir do `{` mais proximo do fim.
function localizarBlocoEstado(description) {
  const texto = String(description || '');
  let pos = texto.length;
  for (;;) {
    const idx = texto.lastIndexOf('{', pos - 1);
    if (idx === -1) return null;
    try {
      return { inicio: idx, valor: JSON.parse(texto.slice(idx).trim()) };
    } catch {
      pos = idx;
    }
  }
}

/** Le o bloco de estado de uma descricao. `{}` se ausente ou corrompido. */
export function parseWaipeState(description) {
  return localizarBlocoEstado(description)?.valor || {};
}

/** Descricao sem o bloco de estado — o texto que faz sentido mostrar a uma pessoa. */
export function contextoSemEstado(description) {
  const texto = String(description || '');
  const achado = localizarBlocoEstado(texto);
  return (achado ? texto.slice(0, achado.inicio) : texto).trimEnd();
}

/** Substitui (ou acrescenta) o bloco de estado ao final da descricao. */
export function stringifyWaipeState(description, state) {
  return `${contextoSemEstado(description)}\n\n${JSON.stringify(state)}`;
}

/**
 * Extrai o nome do CSM da linha gravada por criar-implantacao. Aceita com ou
 * sem `**` ao redor: a task RECEM-CRIADA ainda tem o markdown intacto no
 * corpo que acabamos de montar, mas qualquer leitura de volta do ClickUp ja
 * devolve isso como texto simples (ver nota acima).
 */
export function csmDaDescricaoImplantacao(description) {
  const m = /\*{0,2}CSM:\*{0,2}\s*(.+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Mesma tecnica de extracao por linha, pra reserva de agenda: qual projeto ela referencia. */
export function projetoDaDescricaoReserva(description) {
  const m = /\*{0,2}Projeto:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Idem, pro link do Google Meet colado depois que a reserva foi criada. */
export function linkDaDescricaoReserva(description) {
  const m = /\*{0,2}Link:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Idem, pro id do evento do Google Calendar (marca que essa reserva veio de lá — evita duplicar no proximo sincronismo). */
export function googleEventIdDaDescricaoReserva(description) {
  const m = /\*{0,2}GoogleEventId:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Idem, marca que a varredura de reunioes (cron.js (job=analise-reunioes)) ja processou essa reserva — nunca reprocessa. */
export function transcricaoAnalisadaDaDescricaoReserva(description) {
  return /\*{0,2}TranscricaoAnalisada:\*{0,2}\s*true/.test(String(description || ''));
}

/** Idem, pros e-mails de convidados do Meet (cliente + outros participantes) — lista separada por virgula, sem espaco. */
export function convidadosDaDescricaoReserva(description) {
  const m = /\*{0,2}Convidados:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].split(',').filter(Boolean) : [];
}

/**
 * Comparecimento/reagendamento da reserva — mesmas linhas `**Campo:**`,
 * ausencia de `Status` significa "agendado" (pendente, ainda nao aconteceu).
 * Existe pra rastrear falta/reagendamento do cliente (auditoria de disputa
 * — ver relatorio de finalizacao) sem precisar vasculhar historico manual.
 */
export function statusDaDescricaoReserva(description) {
  const m = /\*{0,2}Status:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : 'agendado';
}

/** Quem pediu o reagendamento — so faz sentido quando Status=reagendado. */
export function reagendadoPorDaDescricaoReserva(description) {
  const m = /\*{0,2}ReagendadoPor:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Id da nova reserva criada pelo reagendamento — liga a reserva antiga (so leitura, historico) a nova. */
export function proximaReservaIdDaDescricaoReserva(description) {
  const m = /\*{0,2}ProximaReservaId:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/**
 * Reunião INTERNA (alinhamento técnico/entre equipes, sem o cliente) —
 * gravada como `**Tipo:** interna`. Interna não conta como agendamento com o
 * cliente: sem comparecimento, fora das estatísticas de
 * não comparecimento/reagendamento e do "projeto parado".
 */
export function internaDaDescricaoReserva(description) {
  return /\*{0,2}Tipo:\*{0,2}\s*interna/i.test(String(description || ''));
}

/**
 * Série de repetição (ex: toda terça às 14h) a que a reserva pertence —
 * gravada como `**Serie:** <id>|<indice>|<total>|<frequencia>` (frequencia: 1 diária, 5 dias úteis, 7 semanal, 14 quinzenal, 30 mensal). Só serve
 * pra exibir "🔁 3 de 7" na Agenda; cada reserva da série é independente
 * (horário, Meet e cancelamento próprios). Devolve null se não for de série.
 */
export function serieDaDescricaoReserva(description) {
  const m = /\*{0,2}Serie:\*{0,2}\s*([A-Za-z0-9]{4,20})\|(\d{1,3})\|(\d{1,3})\|(\d{1,3})/.exec(String(description || ''));
  if (!m) return null;
  return { id: m[1], indice: Number(m[2]), total: Number(m[3]), intervaloDias: Number(m[4]) };
}

/**
 * Item (subtask: solução ou agente) a que a reunião pertence — gravado como
 * `**Item:** <taskId>`. Reserva sem a linha é "do projeto" (reunião geral).
 */
export function itemDaDescricaoReserva(description) {
  const m = /\*{0,2}Item:\*{0,2}\s*([A-Za-z0-9]+)/.exec(String(description || ''));
  return m ? m[1] : '';
}

/**
 * Id (ISM ou CSM) responsavel pela reserva, gravado no CONTEUDO da task —
 * fallback pro `assignees` nativo do ClickUp, que e descartado em silencio
 * na criacao quando a pessoa nao tem acesso de guest configurado NESSA
 * lista especifica (mesmo comportamento ja documentado em
 * LISTA_GOOGLE_TOKENS/tokenDoIsm, confirmado ao vivo pra CSM: acontece com
 * qualquer pessoa nova numa lista, nao e exclusivo de CSM). Sem isso, uma
 * reserva de CSM perderia o dono assim que o assignee fosse descartado.
 */
export function responsavelDaDescricaoReserva(description) {
  const m = /\*{0,2}Responsavel:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

// ── Atividades CSQ — mesma tecnica de extracao por linha das reservas ─────

/** Qual projeto de implantacao essa Atividade referencia. */
export function projetoDaDescricaoAtividade(description) {
  const m = /\*{0,2}Projeto:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Tipo da Atividade: 'mencao' | 'churn' | 'renovacao'. */
export function tipoDaDescricaoAtividade(description) {
  const m = /\*{0,2}Tipo:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Id do comentario que originou a Atividade (so faz sentido pro tipo 'mencao'). */
export function origemDaDescricaoAtividade(description) {
  const m = /\*{0,2}Origem:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Nome de quem foi mencionado/acionado, ou do CSM alvo do handoff. */
export function alvoDaDescricaoAtividade(description) {
  const m = /\*{0,2}Alvo:\*{0,2}\s*(.+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Ausencia de `Status` significa "pendente" — mesmo padrao de statusDaDescricaoReserva. */
export function statusDaDescricaoAtividade(description) {
  const m = /\*{0,2}Status:\*{0,2}\s*(\S+)/.exec(String(description || ''));
  return m ? m[1].trim() : 'pendente';
}

/** Texto livre curto de fechamento, preenchido ao resolver a Atividade. */
export function resolucaoDaDescricaoAtividade(description) {
  const m = /\*{0,2}Resolucao:\*{0,2}\s*(.+)/.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/**
 * Dias UTEIS estritos (segunda-sexta) entre duas datas, timezone
 * America/Sao_Paulo (mesmo raciocinio de limitesHojeSP em clickup.js: sem
 * horario de verao desde 2019, -03:00 fixo). Conta dias de calendario
 * completos cruzados — sexta 18h -> segunda 9h da 1 dia util (so cruzou o
 * fim de semana), nao 3 dias corridos.
 */
export function diasUteisEntre(inicioMs, fimMs) {
  const inicio = Number(inicioMs);
  const fim = Number(fimMs);
  if (!Number.isFinite(inicio) || !Number.isFinite(fim) || fim <= inicio) return 0;
  const chaveDia = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  let cursor = new Date(`${chaveDia(inicio)}T12:00:00Z`);
  const fimChave = chaveDia(fim);
  let dias = 0;
  while (cursor.toISOString().slice(0, 10) < fimChave) {
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
    const diaSemana = cursor.getUTCDay(); // 0=domingo, 6=sabado
    // Feriado/recesso cadastrado pela Gestão (calendario.js) também não conta.
    if (diaSemana !== 0 && diaSemana !== 6 && !ehFeriado(cursor.toISOString().slice(0, 10))) dias++;
  }
  return dias;
}

/**
 * Modelo de mensagem com assunto opcional (pra reuso no e-mail, alem do
 * corpo livre ja usado pelo Utalk) — uma linha `**Assunto:**` na frente do
 * texto, mesmo estilo de extracao por linha das outras funcoes aqui.
 */
export function assuntoDoModelo(description) {
  const m = /^\*{0,2}Assunto:\*{0,2}\s*(.+)$/m.exec(String(description || ''));
  return m ? m[1].trim() : '';
}

/** Corpo do modelo, sem a linha de assunto (se tiver uma). */
export function corpoDoModelo(description) {
  return contextoSemEstado(description).replace(/^\*{0,2}Assunto:\*{0,2}\s*.+\n*/, '').trim();
}

export function soDigitos(v) {
  return String(v || '').replace(/\D/g, '');
}

/**
 * A pagina de "Horarios de agendamento" do Google grava a resposta de cada
 * pergunta personalizada na descricao do evento como blocos separados por
 * linha em branco: primeira linha = rotulo da pergunta, linha(s) seguintes =
 * resposta. Acha o bloco cujo rotulo menciona "CNPJ" (cada ISM precisa nomear
 * a propria pergunta assim ao criar a pagina) e devolve so os digitos.
 */
export function cnpjDoAgendamentoGoogle(description) {
  // Formato real confirmado ao vivo (evento de teste, 2026-09-28): a
  // descrição não usa linha em branco nenhuma pra separar pergunta de
  // pergunta — vem tudo num texto só, com "<br>" marcando cada nova
  // pergunta e o rótulo embrulhado em "<b>...</b>":
  //   "<b>Reservado por</b>\nMaria Rita\n...\n<br><b>CNPJ (sem pontuação)</b>\n02564645235687\n<br>..."
  // Normaliza <br> pra quebra de bloco (\n\n) e tira as tags <b>/</b> antes
  // de procurar o rótulo — sem isso, cada evento virava um bloco só e o
  // sincronismo nunca achava o CNPJ de jeito nenhum.
  const texto = String(description || '').replace(/<br\s*\/?>/gi, '\n\n');
  const blocos = texto.split(/\n\s*\n/);
  for (const bloco of blocos) {
    const linhas = bloco.replace(/<\/?b>/gi, '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!linhas.length || !/cnpj/i.test(linhas[0])) continue;
    // A resposta pode vir em linha(s) separada(s) da pergunta ou colada na
    // mesma linha ("CNPJ (sem pontuação): 123...") — o rótulo em si nunca
    // tem dígito, então ler o bloco inteiro cobre os dois formatos sem
    // risco de pegar dígito da pergunta por engano.
    const digitos = soDigitos(linhas.join(''));
    if (digitos) return digitos;
  }
  return null;
}

/**
 * Invalida o cache da carteira. Ultimo recurso: a proxima leitura paga ~28 chamadas.
 *
 * `cacheTasks` NAO e limpo: ele guarda listId e gerente, e nenhum campo da allowlist
 * de escrita altera qualquer um dos dois. Limpar era desperdicio de cota.
 */
export function invalidarCarteira() {
  cacheCarteira.em = 0;
}

/**
 * Reflete uma escrita já confirmada na linha em cache, em vez de derrubar o cache.
 *
 * Motivo: a linha em cache ficava velha depois de escrever, e a pessoa via o valor
 * antigo — marcava de novo, e cada recarga custa ~28 chamadas de uma cota de 100/min
 * compartilhada pelo time. Derrubar o cache resolveria a corretude ao custo de 28
 * chamadas na leitura seguinte; refletir custa zero.
 *
 * Só é chamada depois de `200` do ClickUp, então a escrita está aplicada.
 */
export function refletirEscrita(taskId, fieldId, valor) {
  const carteira = soSeQuente(cacheCarteira);
  if (!carteira) return; // cache frio: a proxima leitura ja vem do ClickUp
  const alvo = carteira.porId.get(taskId);
  if (!alvo?.linha) return;

  if (fieldId === CF.ACOMP) {
    alvo.linha.acomp = valor === true;
    return;
  }

  if (fieldId === CF.ALERTAS) {
    const rotulos = (Array.isArray(valor) ? valor : []).map((id) => rotulosAprendidos.get(id));
    if (rotulos.some((r) => !r)) {
      // Rotulo desconhecido: preferir custo a divergencia.
      invalidarCarteira();
      return;
    }
    alvo.linha.alertas = rotulos;
    alvo.linha.alertasIds = Array.isArray(valor) ? [...valor] : [];
    return;
  }

  if (fieldId === CF.EVENTO_CAMP) {
    // null = campo limpo (DELETE). Nada a aprender, nada a invalidar.
    if (valor === null) {
      alvo.linha.eventoCamp = null;
      alvo.linha.eventoCampId = null;
      return;
    }
    const rotulo = rotulosAprendidos.get(valor);
    if (!rotulo) {
      // Rotulo desconhecido: preferir custo a divergencia, como nos alertas.
      invalidarCarteira();
      return;
    }
    alvo.linha.eventoCamp = rotulo;
    alvo.linha.eventoCampId = valor;
    return;
  }

  if (fieldId === CF.CAMP_VENDIDOS) {
    alvo.linha.campVendidos = valor;
    return;
  }
  if (fieldId === CF.CAMP_CORTESIA) {
    alvo.linha.campCortesia = valor;
    return;
  }
  if (fieldId === CF.CAMP_VALOR) {
    alvo.linha.campValor = valor;
    return;
  }

  if (fieldId === CF.CAMP_2025) {
    const rotulo = rotulosAprendidos.get(valor);
    if (!rotulo) {
      invalidarCarteira();
      return;
    }
    alvo.linha.camp2025 = rotulo;
    alvo.linha.camp2025Id = valor;
    return;
  }
  if (fieldId === CF.OBS_EVENTO) {
    alvo.linha.obsEvento = valor;
    return;
  }
  if (fieldId === CF.OBS_CAMP_2026) {
    alvo.linha.obsCamp2026 = valor;
    return;
  }

  // Etapa e Tipo de solicitacao nao aparecem na linha que mapTask devolve — nao ha
  // nada a refletir, e o cache continua valido.
}

// ── Alertas (🚨) compartilhado entre Carteira e Implantação ────────────────
//
// É o MESMO campo do ClickUp (mesmo id, anexado às duas listas — ver
// CAMPO_ALERTAS acima), mas o VALOR é armazenado por task: marcar risco de
// churn na Carteira não aparece sozinho na Implantação do mesmo cliente, e
// vice-versa. As três funções abaixo resolvem isso no nível da aplicação
// (não existe webhook do ClickUp aqui) — toda escrita feita pelos NOSSOS
// dois painéis passa por aqui antes de responder; uma edição feita direto na
// UI do ClickUp, por fora dos dois painéis, não dispara o espelhamento.
//
// A chave de ligação é o ID NÚCLEO, não o CNPJ: é o campo que já amarra as
// conexões entre ferramentas em todo o resto do app (ver o comentário em
// obterImplantacaoAcao, api/clickup.js) — inclusive projetos migrados do
// Moskit que não têm CNPJ preenchido de forma confiável.

/** Linha da Carteira (com `id` e `gerente`) com este ID Núcleo, ou null se não existir (ainda). */
export async function localizarLinhaCarteiraPorIdNucleo(idNucleo) {
  const chave = String(idNucleo || '').trim();
  if (!chave || chave === '0') return null;
  const { linhas } = await getCarteira();
  return linhas.find((l) => String(l.idNucleo || '').trim() === chave) || null;
}

/** Task da Carteira com este ID Núcleo, ou null se não existir (ainda). */
export async function localizarCarteiraPorIdNucleo(idNucleo) {
  const linha = await localizarLinhaCarteiraPorIdNucleo(idNucleo);
  return linha ? linha.id : null;
}

/**
 * Task de Implantação com este ID Núcleo, ou null.
 * CUSTO: listarImplantacoes() não tem cache (lista pequena, sempre lida
 * fresca — ver o próprio listarImplantacoes) — cada chamada pagina a lista
 * inteira. Aceitável aqui porque só roda numa escrita de Alertas, não numa
 * leitura de tela.
 */
export async function localizarImplantacaoPorIdNucleo(idNucleo) {
  const chave = String(idNucleo || '').trim();
  if (!chave || chave === '0') return null;
  const tasks = await listarImplantacoes();
  for (const t of tasks) {
    const estado = parseWaipeState(t.description);
    if (String(estado.idNucleo || '').trim() === chave) return t.id;
  }
  return null;
}

/**
 * Espelha um valor de Alertas já gravado numa task (Carteira OU Implantação)
 * na task irmã do mesmo cliente, se existir.
 *
 * `origemListaId` diz de qual lista veio a escrita, pra procurar o par na
 * lista OPOSTA. `valor` é sempre o array completo de ids selecionados (a
 * própria semântica do campo — POST com [] é a forma legítima de limpar,
 * nunca DELETE, mesma regra de escreverCampo/validarValor em api/clickup.js).
 *
 * Sem task irmã encontrada (cliente ainda não tem Carteira, ou é um projeto
 * de Implantação que nunca definiu gerente de contas), não faz nada — nunca
 * cria task nova só pra isto. Quem chama decide se avisa o usuário ou só
 * loga (best-effort: a escrita principal já foi aplicada e não deve falhar
 * por causa do espelhamento).
 */
export async function espelharAlertas(origemListaId, idNucleo, valor) {
  const destino = origemListaId === LISTA_CARTEIRA
    ? await localizarImplantacaoPorIdNucleo(idNucleo)
    : await localizarCarteiraPorIdNucleo(idNucleo);
  if (!destino) return false;

  const valorSaneado = Array.isArray(valor) ? valor : [];
  await gravarCampo(destino, CF.ALERTAS, valorSaneado);

  // Só a Carteira tem cache de leitura (getCarteira) — reflete nele pelo
  // mesmo motivo de refletirEscrita: sem isso, a tela mostraria o alerta
  // desatualizado até o TTL de 5 min expirar. listarImplantacoes() nunca é
  // cacheada, então o lado Implantação não precisa desse passo.
  if (origemListaId !== LISTA_CARTEIRA) {
    refletirEscrita(destino, CF.ALERTAS, valorSaneado);
  }
  return true;
}

// ── Cancelamentos ──────────────────────────────────────────────────────────
// Lista que alimenta o Painel de Cancelamentos (spec completa em
// docs/cancelamento-especificacao.md). Os gerentes NÃO têm acesso direto a
// ela no ClickUp: tudo passa por este servidor, com a chave do painel.

export const LISTA_CANCELAMENTOS = '1400440000018487';

/** Campos da lista Cancelamentos. ID_NUCLEO é o mesmo campo da Carteira. */
export const CF_CANCELAMENTO = {
  CNPJ: '6effda2f-b781-485e-8f4a-7ce0ac4353dc',
  SOLICITANTE: 'e5614543-b3d9-461b-9420-5d822c3eaa2a',
  EMAIL: '1782f383-f72a-4040-8c37-36d8f836a218',
  TELEFONE: '1bcbbc5f-6b83-406f-b036-cb30036ef28a',
  HORARIO: 'fd945366-147a-43e5-adda-ad900a3a2e6c',
  RESPONSAVEL: '0c96caab-fdf2-43fb-ba98-5a45acef8e24',
  SERVICOS: '0d4145f2-a98a-4696-b9d9-96304137ddfc',
  OUTRO_CNPJ: 'd5c86a26-7a5f-4914-a15f-79d5c9f43329',
  OUTROS_CNPJS: '9c3ad66f-ad8b-45a7-bb15-ee687aac6a60',
  FATOR: 'b60b4339-cdde-4885-9f9a-a0f627030048',
  DATA_BAIXA: '1dc2ef1d-a126-4e00-b87d-ec9cf36a9305',
  DETALHE: 'a1de0bb2-9f87-40b4-81ed-9ebc811384d6',
  CONTINUAR: '82fef6d3-c613-4aef-86a0-5d0007bf76d5',
  ACEITE: '4d8d80f0-a6a1-4bda-8605-09ebcca330a4',
  ORIGEM: 'da6cb11b-02bd-4e3b-87bb-15f77fd2dca5',
  ID_NUCLEO: CF.ID_NUCLEO,
  SITUACAO_NUCLEO: '92069259-82c0-45a1-99ae-14c7514fdb4c',
  APLICATIVOS: 'f415634a-ff65-4349-a6b1-d9383e4f6715',
  MENSALIDADE: 'e7aa0474-47ef-4dcb-b1b6-5e57dc19f09d',
  CLIENTE_DESDE: '7790976c-4e53-45e2-a18c-46bc7e171559',
  CIDADE_UF: '45f7fb56-68f7-4b72-9490-bf6b1cd486df',
  GERENTE: '314bcc01-77bd-403c-af67-23460b48eed9',
  CARTEIRA_URL: 'd07cd687-8e66-466c-b8aa-14dfb2b530ec',
  NIVEL_RISCO: '1dc25866-8f47-436d-820f-adae4e7f145a',
  SINAL_RISCO: '30921625-cfb8-485a-898d-b42e666aefaf',
  ACAO_RETENCAO: 'b06d8ff5-a34d-4ff9-ac68-16941619a061',
  NOVO_VALOR: '0e3242b5-a9b8-42a7-be2f-be8096f8a02b',
  FORM_FINANCEIRO: '0785d52a-dabf-409f-a393-fa5616925511',
  PRIMEIRO_CONTATO: '8240de16-3fbf-4e11-a229-c6cd6c25cead',
  BACKUP: '35fc61c3-f76e-40b7-a10a-535222b0787a',
  PLANO_GESTOR: '73ba301c-556c-4118-951e-ae43232b622c',
  CONTRATO_INICIO: '50febda8-8034-4bc7-8331-d3871e4f9324',
  CONTRATO_FIM: 'b69b2a69-a660-46d8-94a1-95753ff2860c',
  MULTA_ESTIMADA: 'b02e0de1-5c65-45a7-941b-f35ff2c8777d',
  BOLETO_VENC: '64d9647c-daf7-4ccc-81e6-159478b398a5',
  BOLETO_SITUACAO: '3d2c2b38-8e0f-49f0-a2bd-ead6b5604558',
  BOLETO_VALOR: 'dc3bbe08-d4d5-4363-a8d7-81e0a5b18b0d',
  SUGESTAO_COBRANCA: '4f9f1ace-cb27-415a-ae43-38f5310bea4b',
  NAO_COBRAR_MULTA: '79717ce2-9570-4707-b171-f0d2f05d0b88',
  MOTIVO_ISENCAO: '79f18c81-d159-4dd1-96fa-f63bed064720',
  JUSTIFICATIVA_ISENCAO: '84e90b87-d036-4698-bda0-098b4105907c',
  // Acompanhamento real (rotina diária do Londrisoft OS + painel)
  ETAPA_DESDE: '707b64eb-f02b-412f-962c-74f4c24e7e28',
  OS_SINCRONIZADO_ATE: '57f9167e-d754-4f85-a4b0-6ebf6c637491',
  OS_ULTIMA_INTERACAO_TIME: 'f94e0174-6f4d-46e6-b56c-2f492755ddbb',
  OS_ULTIMO_CONTATO_CLIENTE: '282ce7ca-0310-406d-b6dc-27ee4cd6eca9',
  OS_ATUALIZACAO_PEDIDA: '76930c54-72e1-4aa6-9009-c8d5afaa45b5',
  // Pedido pela extensão do atendimento + confirmação do cliente (16/12/2026)
  DATA_MENCAO: 'd19c09c5-770a-41e2-8c57-b48be1daaa93',
  DATA_CONSIDERADA: 'f5b24ea6-ad7c-4c8f-80f2-335e9dbb105b',
  VALOR_SERVICOS: '7c49e016-011e-4f00-a035-a30bffff01ff',
  CONFIRMACAO: 'a8b4bf03-3c1a-4b5f-949e-40f6ab950566',
  CONFIRMACAO_ENVIADA: '8953f2a6-af16-4f58-a803-219d7b5c24b2',
  CONFIRMACAO_RESPONDIDA: '373adef6-17c4-4dd7-843b-0b449cbc076e',
  ABERTO_POR: 'ad3be02f-4b42-48f4-aeae-bf5a175738d6',
  HUGGY_ATENDIMENTO: '274db125-5ded-4de6-9418-1bc444f7b8ce',
};

/** Opções do campo "Confirmação do cliente". */
export const CONFIRMACAO_OPCAO = {
  naoEnviada: 'a9d01acd-d033-4bd1-a42f-1775c0d5a562',
  aguardando: '85fc51fe-90aa-406f-b830-38e25b76b3f5',
  confirmada: 'deaeb6a5-a230-4f6d-9b64-bf57656f18a1',
  correcao: 'c7bce6b1-4ec5-4246-8529-5c2c7c8de238',
};

/** Etapas que encerram o caso (retido, cancelado ou o sinal de risco que não se confirmou). */
const STATUS_CANCELAMENTO_ENCERRADO = new Set(['retido', 'cancelado', 'não era risco']);

export async function criarTaskCancelamento(payload) {
  return cu(`/list/${LISTA_CANCELAMENTOS}/task`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Casos em aberto (nem retido nem cancelado) para este CNPJ/CPF — 1 chamada,
 * filtrada no próprio ClickUp. É o que evita um card duplicado quando o
 * cliente já entrou como "cliente em risco" ou reenviou o formulário.
 */
export async function cancelamentosAbertosPorDocumento(doc) {
  const filtro = encodeURIComponent(
    JSON.stringify([{ field_id: CF_CANCELAMENTO.CNPJ, operator: '=', value: String(doc) }])
  );
  const r = await cu(`/list/${LISTA_CANCELAMENTOS}/task?include_closed=true&custom_fields=${filtro}`);
  return (r.tasks || []).filter(
    (t) => !STATUS_CANCELAMENTO_ENCERRADO.has(String(t.status?.status || '').toLowerCase())
  );
}

/**
 * Cliente da Carteira CSM com este ID Núcleo — 1 chamada filtrada no ClickUp,
 * em vez de getCarteira() (que pagina a lista inteira, ~28 chamadas de uma
 * cota de 100/min compartilhada pelo time). Rota pública (formulário) não
 * pode custar isso a cada envio.
 *
 * @returns {Promise<{id: string, url: string, gerente: string|null, mrr: number}|null>}
 */
export async function carteiraPorIdNucleoFiltrada(idNucleo) {
  const n = Number(idNucleo);
  if (!Number.isFinite(n) || n <= 0) return null;
  const filtro = encodeURIComponent(
    JSON.stringify([{ field_id: CF.ID_NUCLEO, operator: '=', value: n }])
  );
  const r = await cu(`/list/${LISTA_CARTEIRA}/task?include_closed=true&custom_fields=${filtro}`);
  const t = (r.tasks || [])[0];
  if (!t) return null;
  return {
    id: t.id,
    url: t.url || `https://app.clickup.com/t/${t.id}`,
    gerente: cfVal(t, CF.GERENTE),
    mrr: Number(cfVal(t, CF.MRR)) || 0,
  };
}

// ── Painel de Cancelamentos (leitura em lote e backup) ────────────────────

/** Lista de Análises - ISSUE: pedidos ao time técnico que viram issue no Jira. */
export const LISTA_ANALISES_ISSUE = '901326473282';

/** Todas as tasks da lista Cancelamentos, inclusive retido/cancelado (paginado, 100 por página). */
export async function listarCancelamentos() {
  const todas = [];
  for (let page = 0; page < 30; page++) {
    const r = await cu(`/list/${LISTA_CANCELAMENTOS}/task?include_closed=true&subtasks=false&page=${page}`);
    const tasks = Array.isArray(r.tasks) ? r.tasks : [];
    todas.push(...tasks);
    if (r.last_page !== false || tasks.length < 100) break;
  }
  return todas;
}

/** Metadados da lista Cancelamentos: etapas e campos (com as opções dos drop-downs). */
export async function metaListaCancelamentos() {
  const [lista, campos] = await Promise.all([
    cu(`/list/${LISTA_CANCELAMENTOS}`),
    cu(`/list/${LISTA_CANCELAMENTOS}/field`),
  ]);
  return { statuses: lista.statuses || [], campos: campos.fields || [] };
}

/** Task com a descrição em markdown (o GET simples devolve só texto puro). */
export async function obterTaskComMarkdown(taskId) {
  try {
    return await cu(`/task/${taskId}?include_markdown_description=true`);
  } catch (e) {
    if (e instanceof ErroUpstream && (e.status === 404 || e.status === 400)) return null;
    throw e;
  }
}

/** Campos da lista de Análises usados no histórico do cliente. */
const CF_ANALISE = {
  ID_NUCLEO: '6126a50b-7afb-40fd-8654-26a687f34258',
  CNPJ: '1e819aec-0121-44c2-8a92-302c2f0e4450',
  JIRA_KEY: 'a6bb8abe-f823-4233-94d4-bfa8419f32cd',
  JIRA_URL: 'ab6f4475-b006-487b-be16-c910115b997a',
  JIRA_STATUS: '382f2d5a-7148-4760-8944-56f65d8676e7',
  PRODUTO: 'eeb99eea-c75e-49f3-b735-1877b6b2c79f',
  TIPO: '033ba41b-87d4-4a72-b315-8e3c07be9d3e',
  URGENCIA: '4504a7ba-1e18-4973-b95f-1c230be0eafe',
  ORIGEM: '3b57994d-bc18-477c-96d6-60c610c10ba8',
  SOLICITANTE: '329ce990-7626-4ca2-946e-9966ae696784',
};

async function analisesPorCampo(fieldId, valor) {
  const filtro = encodeURIComponent(JSON.stringify([{ field_id: fieldId, operator: '=', value: valor }]));
  const todas = [];
  for (let page = 0; page < 5; page++) {
    const r = await cu(`/list/${LISTA_ANALISES_ISSUE}/task?include_closed=true&subtasks=true&page=${page}&custom_fields=${filtro}`);
    const tasks = Array.isArray(r.tasks) ? r.tasks : [];
    todas.push(...tasks);
    if (r.last_page !== false || tasks.length < 100) break;
  }
  return todas;
}

/**
 * Histórico de análises (N2) do cliente, de todos os status. Busca pelo ID
 * Núcleo, que é o identificador padrão; o CNPJ/CPF cobre análise antiga sem ID.
 * Dias: aberta = desde a criação até hoje; encerrada = da criação ao fechamento.
 */
export async function analisesDoCliente({ idNucleo, cnpj }, agora = Date.now()) {
  const n = Number(idNucleo);
  const doc = String(cnpj || '').replace(/\D/g, '');
  const buscas = [];
  if (Number.isFinite(n) && n > 0) buscas.push(analisesPorCampo(CF_ANALISE.ID_NUCLEO, n));
  if (doc.length === 11 || doc.length === 14) {
    // O CNPJ/CPF da lista às vezes está com pontuação: busca as duas formas.
    const fmt = doc.length === 14
      ? doc.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
      : doc.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
    buscas.push(analisesPorCampo(CF_ANALISE.CNPJ, doc), analisesPorCampo(CF_ANALISE.CNPJ, fmt));
  }
  const unicas = new Map();
  for (const t of (await Promise.all(buscas)).flat()) unicas.set(t.id, t);
  const DIA = 86400000;
  return [...unicas.values()].map((t) => {
    const tipoStatus = t.status?.type || '';
    const encerrada = tipoStatus === 'closed' || tipoStatus === 'done';
    const criada = Number(t.date_created) || null;
    const fechada = encerrada ? Number(t.date_closed) || Number(t.date_done) || Number(t.date_updated) || null : null;
    const solicitante = cfVal(t, CF_ANALISE.SOLICITANTE);
    return {
      id: t.id,
      url: t.url || `https://app.clickup.com/t/${t.id}`,
      nome: t.name,
      status: String(t.status?.status || '').toLowerCase(),
      cor: t.status?.color || null,
      encerrada,
      cancelada: tipoStatus === 'done',
      criadaEm: criada,
      fechadaEm: fechada,
      dias: criada ? Math.max(0, Math.floor(((fechada || agora) - criada) / DIA)) : null,
      paradaHa: !encerrada && Number(t.date_updated) ? Math.max(0, Math.floor((agora - Number(t.date_updated)) / DIA)) : null,
      jira: cfVal(t, CF_ANALISE.JIRA_KEY) || null,
      jiraUrl: cfVal(t, CF_ANALISE.JIRA_URL) || null,
      jiraStatus: cfVal(t, CF_ANALISE.JIRA_STATUS) || null,
      produto: cfVal(t, CF_ANALISE.PRODUTO) || null,
      tipo: cfVal(t, CF_ANALISE.TIPO) || null,
      urgencia: cfVal(t, CF_ANALISE.URGENCIA) || null,
      origem: cfVal(t, CF_ANALISE.ORIGEM) || null,
      solicitante: Array.isArray(solicitante) ? solicitante.map((u) => (u && typeof u === 'object' ? u.username || u.email || '' : u)).filter(Boolean).join(', ') || null : null,
    };
  }).sort((a, b) => (a.encerrada - b.encerrada) || (b.criadaEm || 0) - (a.criadaEm || 0));
}

export async function criarTaskAnaliseIssue(payload) {
  return cu(`/list/${LISTA_ANALISES_ISSUE}/task`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Atribui/remove responsáveis sem derrubar a operação. O ClickUp recusa (400,
 * ITEM_087) quem não tem acesso à lista — e a lista Cancelamentos fica só com a
 * Maria: os gerentes trabalham pelo painel. Então a atribuição é um extra.
 * @returns {Promise<boolean>} true se atribuiu
 */
export async function atribuirSePossivel(taskId, add = [], rem = []) {
  if (!add.length && !rem.length) return false;
  try {
    await cu(`/task/${taskId}`, { method: 'PUT', body: JSON.stringify({ assignees: { add, rem } }) });
    return true;
  } catch (e) {
    if (e instanceof ErroUpstream && e.status === 400) {
      console.warn(`[clickup] responsavel nao atribuido em ${taskId} (sem acesso a lista?)`);
      return false;
    }
    throw e;
  }
}

export { cfVal, cfOpcaoId };

// ── Painel de Acompanhamento de clientes (lista Acompanhamentos) ──────────

/** Um card por acompanhamento de cliente da carteira (sem relação com cancelamento). */
export const LISTA_ACOMPANHAMENTOS = '1400440000019109';
/** Checkbox "Em acompanhamento CSM" do card da Carteira CSM. */
export const CF_CARTEIRA_EM_ACOMPANHAMENTO = '94b85690-3d47-4edf-9209-0a671cfb570b';

/** Todas as tasks de uma lista (paginado, 100 por página). */
export async function listarTasksDaLista(listaId) {
  const todas = [];
  for (let page = 0; page < 30; page++) {
    const r = await cu(`/list/${listaId}/task?include_closed=true&subtasks=false&page=${page}`);
    const tasks = Array.isArray(r.tasks) ? r.tasks : [];
    todas.push(...tasks);
    if (r.last_page !== false || tasks.length < 100) break;
  }
  return todas;
}

/** Etapas e campos (com opções) de uma lista. */
export async function metaDaLista(listaId) {
  const [lista, campos] = await Promise.all([cu(`/list/${listaId}`), cu(`/list/${listaId}/field`)]);
  return { statuses: lista.statuses || [], campos: campos.fields || [] };
}

export async function criarTaskNaLista(listaId, payload) {
  return cu(`/list/${listaId}/task`, { method: 'POST', body: JSON.stringify(payload) });
}

/** Tasks de uma lista com um campo igual a um valor (1 chamada, filtrada no ClickUp; até 100 por página). */
export async function tasksPorCampo(listaId, fieldId, valor, pagina = 0) {
  const filtro = encodeURIComponent(JSON.stringify([{ field_id: fieldId, operator: '=', value: valor }]));
  const r = await cu(`/list/${listaId}/task?include_closed=true&page=${pagina}&custom_fields=${filtro}`);
  return r.tasks || [];
}

/** Resumo de um card da Carteira CSM (null se a task não for da carteira). */
export function resumoCarteira(t) {
  if (!t || String(t.list?.id || '') !== LISTA_CARTEIRA) return null;
  const idN = Number(cfVal(t, CF.ID_NUCLEO));
  return {
    id: t.id,
    url: t.url || `https://app.clickup.com/t/${t.id}`,
    nome: t.name,
    cnpj: String(cfVal(t, CF.CNPJ) || '').replace(/\D/g, ''),
    idNucleo: Number.isFinite(idN) && idN > 0 ? idN : null,
    gerente: cfVal(t, CF.GERENTE),
    mrr: Number(cfVal(t, CF.MRR)) || 0,
    cidade: cfVal(t, CF.CIDADE),
    status: String(t.status?.status || '').toLowerCase(),
  };
}

/** Cliente da carteira pelo ID Núcleo ou pelo CNPJ/CPF (1 chamada). */
export async function carteiraPorIdOuDocumento({ idNucleo, documento }) {
  const n = Number(idNucleo);
  if (Number.isFinite(n) && n > 0) {
    const t = (await tasksPorCampo(LISTA_CARTEIRA, CF.ID_NUCLEO, n))[0];
    return t ? resumoCarteira({ ...t, list: { id: LISTA_CARTEIRA } }) : null;
  }
  const d = String(documento || '').replace(/\D/g, '');
  if (d.length !== 11 && d.length !== 14) return null;
  // O campo da carteira guarda o documento com ou sem máscara: tenta os dois.
  const mascara = d.length === 14
    ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
    : d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  for (const v of [d, mascara]) {
    const t = (await tasksPorCampo(LISTA_CARTEIRA, CF.CNPJ, v))[0];
    if (t) return resumoCarteira({ ...t, list: { id: LISTA_CARTEIRA } });
  }
  return null;
}

// ── Membros do workspace (para "Solicitante" e responsáveis) ──────────────

let membrosCache = null;
const MEMBROS_TTL_MS = 60 * 60 * 1000;

/** Id de membro do workspace pelo e-mail (cache de 1h). null se não achar. */
export async function membroPorEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return null;
  if (!membrosCache || Date.now() - membrosCache.em > MEMBROS_TTL_MS) {
    const r = await cu('/team');
    const mapa = new Map();
    for (const t of r.teams || []) {
      for (const m of t.members || []) {
        const u = m.user || {};
        if (u.email && u.id) mapa.set(String(u.email).toLowerCase(), Number(u.id));
      }
    }
    membrosCache = { em: Date.now(), mapa };
  }
  return membrosCache.mapa.get(e) || null;
}

/** Campos (com opções) de uma lista qualquer — usado para achar opções pelo nome. */
export async function camposDaLista(listaId) {
  const r = await cu(`/list/${listaId}/field`);
  return r.fields || [];
}
