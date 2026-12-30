// Proxy da Claude API.
//
//   POST /api/ia?action=analisar-transcricao            { transcricao, planoAtual? }
//        Usado pela aba de proposta da Arquitetura de Solução (ecossistema
//        Londrisoft) pra ler a transcrição de uma consultoria e sugerir os
//        demais produtos do ecossistema (Gestor, Simplaz, Unique, BIME APP).
//        O motor de sugestão de AGENTES do Waipe continua sendo o de sempre
//        (palavra-chave, no front) — esta ação só preenche cliente/segmento/
//        dores e aponta oportunidades de outros produtos, nunca escreve nada
//        no ClickUp. `planoAtual` (opcional, texto livre do CSM: o que o
//        cliente já contrata hoje) evita recomendar de novo o que o plano
//        atual já cobre — quando a dor já é coberta pelo plano atual e só
//        falta o cliente usar o recurso, a recomendação vira "Treinamento"
//        em vez de upgrade de plano.
//
//   POST /api/ia?action=resumir-conversa-umbler         { id }
//        SOB DEMANDA (nunca automático — custo por chamada): lê a conversa
//        recente no Umbler Talk desse projeto, resume com a IA, e grava o
//        resumo como COMENTÁRIO do projeto no ClickUp, marcado como resumo
//        de IA (ver MARCADOR_RESUMO_CONVERSA). Esse comentário é o registro
//        histórico que action=gerar-relatorio-finalizacao lê depois.
//
//   POST /api/ia?action=analisar-reuniao-implantacao    { id, transcricao }
//        Mesma ideia, pra transcrição de reunião (kickoff, diagnóstico etc)
//        — resume com a IA e grava como comentário marcado "[Resumo IA -
//        Reuniao ...]" (ver resumirReuniaoEPostar). Também identifica
//        comparecimento (compareceu/nao_compareceu/indeterminado) — a
//        varredura automática (api/cron.js) usa isso pra marcar a reserva.
//
//   POST /api/ia?action=sugerir-treinamentos            { id, transcricao }
//        Lê a transcrição de uma reunião qualquer (treinamento, alinhamento) e SUGERE os próximos treinamentos, cada um
//        com o motivo (dúvida do cliente, uso principal, não concluído na reunião, combinado). Não grava nada: o ISM
//        escolhe e edita, e o cronograma é montado por cronograma-hub op=rascunho.
//
//   POST /api/ia?action=gerar-relatorio-finalizacao     { id }
//        Gera o RASCUNHO do relatório de finalização do projeto, lendo TODO
//        o histórico de comentários do projeto (notas do ISM, atividades,
//        resumos de IA marcados pelos dois pontos acima, e-mails registrados
//        etc.) + dados objetivos (dias em aberto, CSM, ISM, reagendamentos).
//        Não depende de existir nenhum resumo de IA — um projeto sem nenhum
//        "Resumir conversa"/"Analisar reunião" ainda gera relatório a partir
//        dos comentários que existirem. Não salva nada sozinho: a tela
//        mostra o rascunho editável, e salvar passa pela ação normal
//        `atualizar-implantacao` (campo `finalizacao`), igual qualquer outro
//        campo do projeto.
//
//   POST /api/ia?action=gerar-secoes-proposta           { cliente, contexto,
//        secoes[], diagnosticoWaipe?, agentes?, outrasSolucoes? }
//        Gera o CONTEÚDO (texto + números já fornecidos, nunca inventados)
//        de seções narrativas opcionais da proposta comercial do simulador
//        Waipe — a "análise detalhada" que hoje só o gerente de contas
//        produz manualmente. `secoes` é a lista de ids já decididos pelo CSM
//        (cada um com um gatilho automático + override manual no simulador)
//        ANTES desta chamada — nunca gera mais do que foi pedido. O HTML
//        devolvido usa só classes já existentes no template gerado por
//        `buildProposalHTML()` (.callout/table/ul.clean) — o layout continua
//        inteiramente definido em código, a IA só escreve o conteúdo de
//        dentro dele. Não salva nada sozinho; a tela guarda o resultado
//        editável e ele entra no payload de `salvar-proposta-implantacao`
//        quando o CSM salvar.
//
//   POST /api/ia?action=carregar-flow-waipe             {}
//        Devolve o histórico salvo da conversa do chat de geração de flow
//        do Waipe Flow por IA (LISTA_FLOWS_IA, ver api/_lib/clickup.js) da
//        pessoa logada — chamado quando o widget abre, pra restaurar de
//        onde parou. Array vazio se ela nunca conversou.
//
//   POST /api/ia?action=gerar-flow-waipe                { mensagemUsuario }
//        Chat MULTI-TURNO (única ação desta função que sustenta ida-e-volta
//        — as outras são todas de um tiro só) pra gerar um flow do Waipe
//        Flow (produto interno, construtor de automações tipo n8n) pronto
//        pra importar. O "system" é o guia técnico completo e autossuficiente
//        em docs/guia-geracao-flows-por-ia.md (schema exato do JSON de
//        importação, os 21 tipos de node válidos, checklist e erros comuns —
//        ver o próprio arquivo), carregado uma vez por cold start e cacheado
//        (cache_control ephemeral, igual o catálogo/instruções estáticas
//        abaixo). Persiste a cada turno em LISTA_FLOWS_IA (1 task por
//        pessoa, chave = sessao.nome).
//
// Mesmo portão de sessão do resto do painel: consulta fica de fora (é uso
// pago, mesmo critério de podeEscrever já usado pro ClickUp). O limitador de
// chamadas por IP é COMPARTILHADO entre todas as ações desta função — é o
// controle de custo real (uso pontual, sob demanda, nunca em loop). O chat
// multi-turno gasta esse orçamento mais rápido que as ações de um tiro só —
// se apertar demais no uso real, ajustar MAX_CHAMADAS/JANELA_MS depois.

import fs from 'node:fs';
import path from 'node:path';
import { aplicarCors, erro, ipCliente, lerCorpo, taskIdValido, texto, ErroCorpo } from './_lib/http.js';
import { exigirSessao, podeEscrever, pertenceAoCsm, ErroConfig } from './_lib/auth.js';
import {
  criarComentario,
  csmDaDescricaoImplantacao,
  diasUteisEntre,
  ISM_OPCOES,
  listarAtividadesCsq,
  listarComentarios,
  listarImplantacoes,
  listarReservas,
  LISTA_IMPLANTACOES_WAIPE,
  obterConversaFlowIa,
  obterTask,
  parseWaipeState,
  projetoDaDescricaoReserva,
  reagendadoPorDaDescricaoReserva,
  internaDaDescricaoReserva,
  salvarConversaFlowIa,
  statusDaDescricaoReserva,
} from './_lib/clickup.js';
import { comAreaClickUp } from './_lib/clickup.js';
import { atividadeCsqParaFora, atividadesVirtuaisNaoComparecimento, atividadesVirtuaisParadas } from './clickup.js';
import { telefoneParaE164, buscarHistoricoConversa, ErroUmbler, ErroConfigUmbler } from './_lib/umbler.js';
import { tratarAssistente } from './_lib/assistente.js';
import { garantirFeriados } from './_lib/feriados.js';
import { INSTRUCOES_ESTRUTURAR_CRONOGRAMA, INSTRUCOES_SUGERIR_TREINAMENTOS, sanearEstruturaIa, sanearSugestoesIa, unidadesDoGrupo, contextoDeTreinamentos } from './_lib/cronograma.js';

const MODELO = 'claude-sonnet-5';
const ANTHROPIC_VERSION = '2023-06-01';
// Transcrição de reunião pode passar longe do teto padrão de 100KB do resto do
// painel — 600KB de corpo dá margem generosa pra uma reunião longa.
const LIMITE_CORPO_BYTES = 600 * 1024;
const MAX_TRANSCRICAO = 500000;

// Prefixo ESTÁVEL (sem acento, texto fixo) — é por ele que
// gerar-relatorio-finalizacao acha os resumos já registrados. Nunca muda o
// texto deste marcador sem migrar os comentários já gravados.
const MARCADOR_RESUMO_CONVERSA = '[Resumo IA - Conversa]';

// Guia técnico completo do Waipe Flow (schema do JSON, 21 tipos de node,
// checklist, erros comuns) — lido do disco uma vez por cold start (não a
// cada chamada) e usado como "system" de gerar-flow-waipe, com cache_control
// ephemeral (mesmo mecanismo de INSTRUCOES_SECOES_PROPOSTA mais abaixo).
// Atualizar o arquivo em docs/ quando o Waipe Flow mudar — não precisa
// mexer em código nenhum aqui.
const GUIA_FLOW_WAIPE_BRUTO = fs.readFileSync(
  path.join(process.cwd(), 'docs', 'guia-geracao-flows-por-ia.md'),
  'utf8'
);
// O guia em si (abaixo) foi escrito pra um prompt de "gere agora" — aqui
// precisa de moldura conversacional (fazer perguntas, e sempre entregar o
// JSON final num bloco ```json fechado) porque o front-end EXTRAI esse
// bloco por regex pra oferecer "copiar"/"baixar" (ver extrairJsonDoTexto em
// implantacao-waipe.html) — sem a instrução explícita o Claude tende a
// devolver o JSON solto ou com comentário dentro do bloco.
const SYSTEM_FLOW_WAIPE = `Você ajuda a equipe de Customer Success da Londrisoft a estruturar automações do Waipe Flow (produto interno, construtor de automações tipo n8n) a partir da descrição de um cliente: o que ele precisa, qual agente/processo o Waipe Flow deve cobrir, e notas de uma reunião de alinhamento.

Comportamento esperado:
- Se a descrição do cliente não tiver informação suficiente pra montar um flow correto (ex: não ficou claro qual sistema externo chamar, qual gatilho usar, ou o que fazer com o resultado), FAÇA PERGUNTAS antes de gerar o JSON — não invente detalhes de negócio importantes.
- Quando tiver informação suficiente, entregue o flow completo. A resposta deve ter um breve resumo em texto do que o flow faz, seguido do JSON completo dentro de um bloco cercado \`\`\`json ... \`\`\` (e SÓ o JSON dentro do bloco — sem comentários, sem reticências, sem "...resto igual"). Depois do bloco, se relevante, liste em texto livre o que o usuário precisa configurar após importar (credenciais, URLs de webhook etc — nunca dentro do JSON).
- Siga à risca o guia técnico abaixo: os 21 tipos de node são os ÚNICOS válidos, o schema do JSON é exato, e o checklist (Parte 6) e a tabela de erros comuns (Parte 7) existem justamente pra evitar um JSON que a importação rejeita. Confira o checklist antes de responder.
- Se o usuário pedir um ajuste num flow que você já gerou nesta conversa, devolva o JSON COMPLETO de novo (com o ajuste aplicado), nunca só o trecho alterado — quem for importar precisa do arquivo inteiro.

Guia técnico completo (fonte de verdade — não se desvie dele):

${GUIA_FLOW_WAIPE_BRUTO}`;
// Cap de mensagens ENVIADAS ao Claude por chamada — a persistência guarda o
// histórico inteiro, isso só limita o que vai no corpo da requisição, pra
// não deixar o custo/tempo por turno crescer sem fim numa conversa longa.
const MAX_MENSAGENS_ENVIADAS = 20;
const MAX_MENSAGEM_USUARIO = 8000;

/**
 * Mesma resolução de posse usada em api/clickup.js (resolverImplantacao) —
 * duplicada aqui (função pequena) pra não acoplar os dois arquivos por causa
 * de uma função interna que não é exportada da lib.
 */
async function resolverImplantacao(taskId) {
  const tarefa = await obterTask(taskId);
  if (!tarefa || String(tarefa.list?.id || '') !== LISTA_IMPLANTACOES_WAIPE) return null;
  if (!tarefa.parent) return { tarefa, projeto: tarefa };
  const projeto = await obterTask(String(tarefa.parent));
  if (!projeto) return null;
  return { tarefa, projeto };
}

// "ism" ve/edita tudo igual "gestao" dentro de implantacao — so csm continua
// restrito a propria carteira. A diferenca de nivel fica so nos dados
// financeiros (carteira/metas/cliente), nunca aqui.
function checarPosseProjeto(sessao, projeto) {
  const csm = csmDaDescricaoImplantacao(projeto.description);
  if (sessao.nivel === 'csm' && !pertenceAoCsm(csm, sessao.csm)) {
    return 'Este projeto não está na sua carteira.';
  }
  return null;
}

class ErroConfigIa extends Error {
  constructor() {
    super('ANTHROPIC_API_KEY nao configurada.');
    this.name = 'ErroConfigIa';
  }
}

export class ErroUpstreamIa extends Error {
  constructor(status) {
    super(`Claude API respondeu ${status}`);
    this.name = 'ErroUpstreamIa';
    this.status = status;
  }
}

// ── Rate limit por IP, mesmo padrão de api/login.js ────────────────────────
// Aqui a preocupação não é força bruta, é custo: uma chamada de IA é paga por
// uso, e isso trava um loop acidental gastando a cota — o controle de custo
// de verdade é o baixo volume de uso (uso pontual, não contínuo) + cache de
// prompt no bloco de catálogo, que se repete em toda chamada.
const JANELA_MS = 10 * 60 * 1000;
const MAX_CHAMADAS = 15;
const MAX_ENTRADAS = 5000;
const chamadas = new Map();

function limparExpirados(agora) {
  for (const [ip, reg] of chamadas) {
    if (agora - reg.inicio > JANELA_MS) chamadas.delete(ip);
  }
  if (chamadas.size > MAX_ENTRADAS) chamadas.clear();
}

function limiteAtingido(ip, agora) {
  const reg = chamadas.get(ip);
  if (!reg) return false;
  if (agora - reg.inicio > JANELA_MS) {
    chamadas.delete(ip);
    return false;
  }
  return reg.total >= MAX_CHAMADAS;
}

function registrarChamada(ip, agora) {
  const reg = chamadas.get(ip);
  if (!reg || agora - reg.inicio > JANELA_MS) {
    chamadas.set(ip, { total: 1, inicio: agora });
    return;
  }
  reg.total += 1;
}

// ── Catálogo condensado — não os PDFs crus, grandes e granulares demais ────

const CATALOGO_PRODUTOS = `
CATÁLOGO DE PRODUTOS DO ECOSSISTEMA LONDRISOFT — Gestor, Simplaz Gestor, Simplaz Unique, Unique, BIME APP (o Waipe não entra neste catálogo: ele já tem seu próprio motor de recomendação por palavra-chave, separado desta lista — não recomende agentes ou funcionalidades do Waipe aqui):

GESTOR (ERP) — 4 planos, por funcionalidade, cada um inclui o anterior:
- NF-e: só emissão de nota fiscal eletrônica, sem controle de vendas/estoque/financeiro.
- Básico: adiciona vendas, estoque e financeiro simples, PDV, cadastro de clientes/fornecedores.
- Intermediário: adiciona código de barras, simulação de preço, contratos, financeiro mais completo, integração com Mercado Livre.
- Avançado: multi-filial/multi-empresa, gerente de conta dedicado, consolidação financeira entre filiais. Inclui também o Módulo Indústria (produção, ordem de fabricação, ficha técnica) — MAS esse módulo não tem mais manutenção ativa: NUNCA recomende como oferta pronta; se o perfil do cliente parecer precisar dele, use o campo "atencao" pedindo pra verificar disponibilidade com a coordenação antes de ofertar.

SIMPLAZ GESTOR (empresários que já usam o Gestor) — NÃO emite nota fiscal (quem emite é o próprio Gestor, desde o plano NF-e); o Simplaz importa automaticamente o XML de saída do Gestor (sem precisar mandar por e-mail pro contador) e manifesta as notas fiscais de ENTRADA. Bronze/Prata/Ouro: a diferença é o volume de manifestação de entrada por mês (Bronze até 20 XML/mês, Prata até 150, Ouro até 300) e número de usuários — nunca confunda com o volume de notas que o cliente emite, nem com armazenamento (que é igual nos 3 planos).

SIMPLAZ UNIQUE (mesma função do Simplaz Gestor — manifestação de notas de ENTRADA, nunca emissão —, mas pra contadores que atendem vários clientes) — Bronze/Prata/Ouro: mesma lógica, aqui medida em notas por mês (Bronze até 1.000, Prata até 2.000, Ouro até 4.000) e usuários, MAIS a Integração Unique, que só existe a partir do plano Prata — é o gatilho de feature real desta linha.

UNIQUE (software contábil completo — folha, fiscal, contábil) — 4 planos:
- Light: até 6 empresas geridas, 1 usuário grátis, só os módulos essenciais.
- Plus: empresas ilimitadas, 2 usuários grátis, adiciona remessa bancária, relatórios customizados/com marca própria, painéis administrativos.
- Premium: 5 usuários grátis, gerente de conta dedicado, acesso prioritário a atualizações, cálculo de Simples Nacional integrado, depreciação de bens.
- Empresarial: 50 usuários grátis, mesmo conjunto do Premium em escala maior, pra operações grandes.

BIME APP (aplicativo de vendas externas) — sem níveis; critério binário: o cliente tem vendedor(es) atuando externamente que precisam lançar pedido/venda remotamente (fora do escritório)? Se sim, recomende o BIME APP.
`.trim();

const REGRAS_WAIPE = `
REGRAS DO DIAGNÓSTICO WAIPE (Individual/Time/Enterprise — preencha "waipeDiagnostico" com o que a transcrição indicar sobre o uso do Waipe especificamente):
- "usuarios": quantas pessoas vão usar o Waipe (mínimo 1).
- "empresas": quantas empresas do grupo econômico precisam consultar dados no Waipe (mínimo 1).
- "governanca": "sim" se o cliente precisa controlar quem acessa o quê (permissões por usuário); senão "nao".
- "auditoria": "sim" se precisa auditar o uso ou ter relatório por pessoa; senão "nao".
- "automacao": "personalizada" SÓ quando o cliente precisa mudar a estrutura de uma automação ou integrar o Waipe Flow a um sistema externo — isso é o único caminho pro Enterprise; "pronta" em qualquer outro caso (só ativar modelos prontos e ajustar parâmetros).
- "enterprisePorVolume": "sim" se o cliente pede Enterprise só por causa de volume, número de usuários ou de empresas (isso NÃO justifica Enterprise sozinho, é um sinal de alerta) — senão "nao".
- Quando a transcrição não der sinal suficiente pra um campo, use o padrão seguro: usuarios=1, empresas=1, governanca="nao", auditoria="nao", automacao="pronta", enterprisePorVolume="nao".
`.trim();

const REGRA_PLANO_ATUAL = `
REGRA DO PLANO ATUAL DO CLIENTE (só se aplica quando a mensagem do usuário trouxer "Plano atual do cliente"):
- Compare cada necessidade identificada na transcrição com o que esse plano atual já cobre — lembre que, dentro de uma mesma linha (Gestor, Simplaz Gestor, Simplaz Unique, Unique), cada plano inclui tudo do(s) plano(s) anterior(es) (ver CATALOGO_PRODUTOS abaixo).
- Se a funcionalidade que resolveria a dor já está incluída no plano atual do cliente (ele só não usa ou não sabe usar) — NÃO recomende upgrade de plano para essa dor. Recomende em vez disso "produto":"Treinamento", com "planoSugerido" descrevendo em poucas palavras o que treinar (ex: "Uso do financeiro do Gestor Intermediário") e "motivo" explicando a dor que o treinamento resolve.
- Se a funcionalidade NÃO está no plano atual do cliente — recomende o plano/produto necessário normalmente (upgrade ou produto novo).
- Quando o plano atual não for informado, recomende normalmente sem essa comparação (não dá pra saber se falta treinamento ou plano).`.trim();

const INSTRUCOES = `Você vai ler a transcrição de uma reunião de consultoria da Londrisoft com um cliente e ajudar o time de Customer Success a montar a arquitetura de solução do ecossistema Londrisoft: qual o plano Waipe ideal (quando fizer sentido para o cliente), quais outros produtos/planos do ecossistema (Gestor, Simplaz, Unique, BIME APP) ofertar — ou, quando o cliente já tiver o plano certo e só não estiver usando um recurso dele, um treinamento — e por quê.

A mensagem do usuário pode opcionalmente trazer, antes da transcrição, uma linha "Plano atual do cliente no ecossistema Londrisoft" — use-a conforme a REGRA DO PLANO ATUAL abaixo.

Responda APENAS com um JSON (sem texto antes ou depois, sem bloco de código markdown), neste formato exato:
{"cliente":"nome do cliente/empresa mencionado, ou string vazia se não identificado","segmento":"segmento/ramo de atuação, ou string vazia","dores":"resumo em texto simples (não markdown) das dores e do contexto do cliente hoje, como uma nota de CSM — até 800 caracteres","waipeDiagnostico":{"usuarios":1,"empresas":1,"governanca":"sim|nao","auditoria":"sim|nao","automacao":"pronta|personalizada","enterprisePorVolume":"sim|nao"},"recomendacoes":[{"produto":"Gestor|Simplaz Gestor|Simplaz Unique|Unique|BIME APP|Treinamento","planoSugerido":"nome do plano/tier (ou, para Treinamento, uma descrição curta do que treinar)","motivo":"por que esse produto/plano/treinamento resolve uma dor especifica mencionada","atencao":"presente SO no caso do Modulo Industria ou outra ressalva que precise checagem manual — omita nos outros casos","quantidadeSugerida":"numero de usuarios/vendedores, SOMENTE quando a transcricao citar uma quantidade clara para um produto cobrado por usuario (hoje so o BIME APP) — null nos demais casos"}]}

Regras gerais: só recomende um produto (ou treinamento) se a transcrição realmente sugerir a necessidade dele — não invente; "recomendacoes" pode ser array vazio; nunca recomende o Módulo Indústria como oferta pronta; "quantidadeSugerida" só quando a transcrição der um número explícito, senão null (não estime nem arredonde); para produtos que não sejam "Treinamento", "planoSugerido" usa exatamente os nomes de plano do catálogo abaixo (ex: "Básico"/"Intermediário"/"Avançado", "Bronze"/"Prata"/"Ouro", "Light"/"Plus"/"Premium"/"Empresarial") — nunca traduza ou invente uma variação em inglês desses nomes.

${REGRA_PLANO_ATUAL}

${REGRAS_WAIPE}

${CATALOGO_PRODUTOS}`;

// ── Parse tolerante do texto devolvido — o modelo às vezes embrulha em ``` ──
function jsonTolerante(texto) {
  const tentativas = [texto];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(texto);
  if (fence) tentativas.push(fence[1]);
  const inicio = texto.indexOf('{');
  const fim = texto.lastIndexOf('}');
  if (inicio !== -1 && fim > inicio) tentativas.push(texto.slice(inicio, fim + 1));
  for (const t of tentativas) {
    try {
      return JSON.parse(t);
    } catch {
      /* tenta a próxima */
    }
  }
  return null;
}

const PRODUTOS_VALIDOS = new Set(['Gestor', 'Simplaz Gestor', 'Simplaz Unique', 'Unique', 'BIME APP', 'Treinamento']);
const SIM_NAO_VALIDOS = new Set(['sim', 'nao']);
const AUTOMACAO_VALIDOS = new Set(['pronta', 'personalizada']);

/** Inteiro dentro de uma faixa, ou o padrão se vier algo fora do esperado. */
function inteiroEntre(v, min, max, padrao) {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n < min || n > max) return padrao;
  return n;
}

/** Como inteiroEntre, mas devolve null (não um padrão) quando o dado não é confiável — usado em campos opcionais onde "sem informação" é diferente de um valor default. */
function inteiroOuNulo(v, min, max) {
  if (v === null || v === undefined) return null;
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/** Valor dentro de um conjunto fechado, ou o padrão. */
function enumOuPadrao(v, validos, padrao) {
  return typeof v === 'string' && validos.has(v) ? v : padrao;
}

/** Mesmos campos e mesmos padrões seguros do formulário manual (1 usuário, 1 empresa, tudo "nao"/"pronta"). */
function sanearWaipeDiagnostico(bruto) {
  return {
    usuarios: inteiroEntre(bruto?.usuarios, 1, 500, 1),
    empresas: inteiroEntre(bruto?.empresas, 1, 500, 1),
    governanca: enumOuPadrao(bruto?.governanca, SIM_NAO_VALIDOS, 'nao'),
    auditoria: enumOuPadrao(bruto?.auditoria, SIM_NAO_VALIDOS, 'nao'),
    automacao: enumOuPadrao(bruto?.automacao, AUTOMACAO_VALIDOS, 'pronta'),
    enterprisePorVolume: enumOuPadrao(bruto?.enterprisePorVolume, SIM_NAO_VALIDOS, 'nao'),
  };
}

/** Nunca confia na resposta da IA crua — saneia tudo antes de devolver ao navegador. */
function sanearResultado(bruto) {
  const recomendacoesBrutas = Array.isArray(bruto?.recomendacoes) ? bruto.recomendacoes : [];
  const recomendacoes = recomendacoesBrutas
    .slice(0, 10)
    .map((r) => {
      const produto = typeof r?.produto === 'string' ? r.produto.trim() : '';
      if (!PRODUTOS_VALIDOS.has(produto)) return null;
      const quantidadeSugerida = inteiroOuNulo(r?.quantidadeSugerida, 1, 500);
      return {
        produto,
        planoSugerido: texto(r?.planoSugerido, 80),
        motivo: texto(r?.motivo, 400),
        ...(texto(r?.atencao, 300) ? { atencao: texto(r?.atencao, 300) } : {}),
        ...(quantidadeSugerida !== null ? { quantidadeSugerida } : {}),
      };
    })
    .filter(Boolean);

  return {
    cliente: texto(bruto?.cliente, 120),
    segmento: texto(bruto?.segmento, 120),
    dores: texto(bruto?.dores, 800),
    waipeDiagnostico: sanearWaipeDiagnostico(bruto?.waipeDiagnostico),
    recomendacoes,
  };
}

/**
 * Chamada crua à Claude API — devolve só o texto da resposta. Cada ação faz
 * seu próprio parse/saneamento (JSON estruturado ou texto livre, conforme o
 * caso), porque o formato esperado muda de ação pra ação.
 */
async function chamarClaudeTexto({ system, mensagem, maxTokens }) {
  const chave = process.env.ANTHROPIC_API_KEY;
  if (!chave) throw new ErroConfigIa();

  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': chave,
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: MODELO,
      max_tokens: maxTokens,
      // Sem isso o modelo gasta a maior parte do orçamento de max_tokens
      // "pensando" (thinking_tokens) e corta a resposta antes de fechar —
      // não precisamos do raciocínio exposto, só do resultado final.
      thinking: { type: 'disabled' },
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: mensagem }],
    }),
  });

  if (!r.ok) {
    await r.text().catch(() => '');
    throw new ErroUpstreamIa(r.status);
  }
  const corpo = await r.json();
  const respostaTexto = corpo?.content?.find((b) => b.type === 'text')?.text || '';
  if (!respostaTexto.trim()) {
    console.error(`[ia] resposta_vazia (stop_reason=${corpo?.stop_reason})`);
    throw new Error('resposta_vazia');
  }
  return respostaTexto;
}

/**
 * Mesma chamada crua acima, mas MULTI-TURNO: manda o histórico inteiro de
 * mensagens em vez de uma única `mensagem` de usuário — é o que
 * gerar-flow-waipe usa pra sustentar uma conversa de ida-e-volta (nenhuma
 * outra ação deste arquivo precisa disso, todas são de um tiro só).
 * `mensagens` já vem pronta no formato da API (`{ role, content }`).
 */
async function chamarClaudeConversa({ system, mensagens, maxTokens }) {
  const chave = process.env.ANTHROPIC_API_KEY;
  if (!chave) throw new ErroConfigIa();

  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': chave,
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: MODELO,
      max_tokens: maxTokens,
      thinking: { type: 'disabled' },
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: mensagens,
    }),
  });

  if (!r.ok) {
    await r.text().catch(() => '');
    throw new ErroUpstreamIa(r.status);
  }
  const corpo = await r.json();
  const respostaTexto = corpo?.content?.find((b) => b.type === 'text')?.text || '';
  if (!respostaTexto.trim()) {
    console.error(`[ia] resposta_vazia (stop_reason=${corpo?.stop_reason})`);
    throw new Error('resposta_vazia');
  }
  return respostaTexto;
}

async function chamarClaude(transcricao, planoAtual) {
  const mensagem = [
    planoAtual ? `Plano atual do cliente no ecossistema Londrisoft (o que ele já contrata hoje): ${planoAtual}` : null,
    `Transcrição da reunião:\n\n${transcricao}`,
  ].filter(Boolean).join('\n\n');
  const respostaTexto = await chamarClaudeTexto({
    system: INSTRUCOES,
    mensagem,
    maxTokens: 4096,
  });
  const parsed = jsonTolerante(respostaTexto);
  if (!parsed) {
    console.error(`[ia] resposta_nao_json: ${respostaTexto.slice(0, 500)}`);
    throw new Error('resposta_nao_json');
  }
  return sanearResultado(parsed);
}

// ── Ação: analisar-transcricao (proposta comercial) ────────────────────────

async function analisarTranscricaoAcao(req, res) {
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: LIMITE_CORPO_BYTES });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }

  const transcricao = texto(corpo.transcricao, MAX_TRANSCRICAO);
  if (transcricao.length < 20) {
    return erro(res, 400, 'transcricao_invalida', 'Cole a transcrição da reunião antes de analisar.');
  }
  const planoAtual = texto(corpo.planoAtual, 500);

  let resultado;
  try {
    resultado = await chamarClaude(transcricao, planoAtual);
  } catch (e) {
    if (e instanceof ErroUpstreamIa) return erro(res, 502, 'falha_ia', 'A IA não respondeu — tente novamente em instantes.');
    if (e.message === 'resposta_nao_json' || e.message === 'resposta_vazia') {
      return erro(res, 502, 'falha_ia', 'A IA não devolveu um resultado válido — tente novamente.');
    }
    throw e;
  }
  return res.status(200).json(resultado);
}

// ── Ação: resumir-conversa-umbler ──────────────────────────────────────────

const INSTRUCOES_RESUMO_CONVERSA = `Você vai ler uma conversa de WhatsApp entre o time de Customer Success da Londrisoft e um cliente, durante um projeto de implantação de soluções do ecossistema Londrisoft (Waipe, Gestor, Simplaz, Unique, BIME APP, entre outros — o projeto pode envolver só um desses sistemas, não necessariamente o Waipe).

Resuma em até 4 frases, em texto simples (sem markdown, sem título): o assunto tratado, o status atual (ex: aguardando resposta do cliente, confirmou horário, relatou um problema, pediu pra remarcar), e qualquer sinal de satisfação ou insatisfação do cliente que apareça na conversa. Seja objetivo — não invente informação que não está na conversa. Se a conversa for só sobre agendamento, sem nada relevante além disso, diga isso em uma frase só.`;

async function resumirConversaUmblerAcao(req, res, sessao) {
  let corpo;
  try {
    corpo = await lerCorpo(req);
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');

  const resolvido = await resolverImplantacao(corpo.id);
  if (!resolvido) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  const { projeto } = resolvido;
  const negado = checarPosseProjeto(sessao, projeto);
  if (negado) return erro(res, 403, 'fora_da_carteira', negado);

  const estado = parseWaipeState(projeto.description);
  const telefoneE164 = telefoneParaE164(estado.telefone);
  if (!telefoneE164) {
    return erro(res, 400, 'telefone_invalido', 'Cadastre o telefone do cliente (Resumo do projeto) antes de resumir a conversa.');
  }

  let historico;
  try {
    historico = await buscarHistoricoConversa(telefoneE164);
  } catch (e) {
    if (e instanceof ErroUmbler || e instanceof ErroConfigUmbler) throw e;
    throw e;
  }
  if (!historico || !historico.mensagens?.length) {
    return erro(res, 400, 'sem_conversa', 'Não há conversa registrada ainda com esse telefone no Umbler Talk.');
  }

  const textoConversa = historico.mensagens
    .map((m) => `${m.deCliente ? 'Cliente' : 'Equipe'}: ${m.texto}`)
    .join('\n');

  let resumo;
  try {
    resumo = texto(await chamarClaudeTexto({ system: INSTRUCOES_RESUMO_CONVERSA, mensagem: textoConversa, maxTokens: 400 }), 2000);
  } catch (e) {
    if (e instanceof ErroUpstreamIa) return erro(res, 502, 'falha_ia', 'A IA não respondeu — tente novamente em instantes.');
    if (e.message === 'resposta_vazia') return erro(res, 502, 'falha_ia', 'A IA não devolveu um resumo válido.');
    throw e;
  }
  if (!resumo) return erro(res, 502, 'falha_ia', 'A IA não devolveu um resumo válido.');

  await criarComentario(projeto.id, `${MARCADOR_RESUMO_CONVERSA}\n${resumo}`);
  return res.status(200).json({ ok: true, resumo });
}

// ── Ação: analisar-reuniao-implantacao ─────────────────────────────────────

const INSTRUCOES_RESUMO_REUNIAO = `Você vai ler a transcrição de uma reunião entre o time de Implantação da Londrisoft e um cliente, durante um projeto de implantação de soluções do ecossistema Londrisoft (Waipe, Gestor, Simplaz, Unique, BIME APP, entre outros — o projeto pode envolver só um desses sistemas, não necessariamente o Waipe).

Sua resposta precisa ter EXATAMENTE este formato, nesta ordem:

COMPARECIMENTO: <compareceu|nao_compareceu|indeterminado>
RESUMO: <o resumo>

Regras pra "COMPARECIMENTO":
- "compareceu": a transcrição mostra o cliente (ou alguém da empresa dele) participando de verdade da conversa com o time da Londrisoft.
- "nao_compareceu": a transcrição indica claramente que só o time da Londrisoft falou (esperando, ligando, comentando a ausência) e o cliente nunca apareceu/respondeu.
- "indeterminado": a transcrição não permite concluir isso com segurança — por exemplo, é vazia, curta demais, claramente um teste, ou não tem relação nenhuma com uma reunião de implantação real. Nesse caso NÃO adivinhe; use "indeterminado".

Regras pro "RESUMO" (texto simples, sem markdown, sem título, até 250 palavras): as ferramentas/sistemas que o cliente usa hoje, regras ou processos importantes que ele mencionou, quais agentes, produtos ou funcionalidades foram discutidos como prioridade, e qualquer sinal de satisfação, insatisfação ou risco percebido. Seja objetivo — não invente informação que não está na transcrição. Se a transcrição não corresponder a uma reunião real de implantação, diga isso claramente no resumo em vez de inventar conteúdo.`;

const COMPARECIMENTO_VALIDOS = new Set(['compareceu', 'nao_compareceu', 'indeterminado']);

/**
 * Núcleo de "analisar-reuniao-implantacao", sem req/res — usado tanto pela
 * ação HTTP (transcrição colada à mão) quanto pela varredura automática
 * (api/cron.js (job=analise-reunioes), sem sessão nenhuma, transcrição puxada do
 * Drive do ISM). Lança `ErroUpstreamIa`/`ErroResumoVazio` em vez de escrever
 * em `res` — quem chama decide o que fazer com cada erro (a ação HTTP mapeia
 * pra 502; a varredura só loga e segue pra próxima reunião).
 *
 * `nomeReserva` (opcional — só a varredura automática tem, o botão manual não
 * tem reserva nenhuma vinculada) entra no cabeçalho do comentário pra quem lê
 * saber de qual compromisso da agenda veio aquele resumo, sem precisar abrir
 * a aba de Agenda. O texto do cabeçalho não é mais um marcador fixo (não há
 * nenhuma busca programática por ele hoje — conferido antes desta mudança),
 * só precisa continuar reconhecível como "resumo gerado por IA" pra quem lê.
 *
 * Devolve `{ resumo, comparecimento }` — quem chama (a varredura) decide se e
 * como usar `comparecimento` pra marcar a reserva (ver jobAnaliseReunioes em
 * api/cron.js). "indeterminado" nunca deve virar uma marcação de comparecimento
 * — é o sinal explícito de "a IA não teve confiança pra decidir".
 */
export class ErroResumoVazio extends Error {
  constructor() {
    super('A IA não devolveu um resumo válido.');
    this.name = 'ErroResumoVazio';
  }
}

function parsearRespostaResumoReuniao(resposta) {
  const m = /COMPARECIMENTO:\s*(compareceu|nao_compareceu|indeterminado)\s*\n+RESUMO:\s*([\s\S]+)/i.exec(resposta || '');
  if (!m) return { comparecimento: 'indeterminado', resumo: texto(resposta, 3000) };
  const comparecimento = COMPARECIMENTO_VALIDOS.has(m[1].toLowerCase()) ? m[1].toLowerCase() : 'indeterminado';
  return { comparecimento, resumo: texto(m[2], 3000) };
}

export async function resumirReuniaoEPostar(projetoId, transcricao, { nomeReserva = null } = {}) {
  let resposta;
  try {
    resposta = await chamarClaudeTexto({ system: INSTRUCOES_RESUMO_REUNIAO, mensagem: transcricao, maxTokens: 1000 });
  } catch (e) {
    if (e instanceof ErroUpstreamIa) throw e;
    if (e.message === 'resposta_vazia') throw new ErroResumoVazio();
    throw e;
  }
  const { comparecimento, resumo } = parsearRespostaResumoReuniao(resposta);
  if (!resumo) throw new ErroResumoVazio();

  const cabecalho = `[Resumo IA - Reuniao${nomeReserva ? ' ' + texto(nomeReserva, 200) : ''} - análise feita a partir da transcrição do meet feita pelo Gemini]`;
  await criarComentario(projetoId, `${cabecalho}\n${resumo}`);
  return { resumo, comparecimento };
}

async function analisarReuniaoImplantacaoAcao(req, res, sessao) {
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: LIMITE_CORPO_BYTES });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');

  const transcricao = texto(corpo.transcricao, MAX_TRANSCRICAO);
  if (transcricao.length < 20) {
    return erro(res, 400, 'transcricao_invalida', 'Cole a transcrição da reunião antes de analisar.');
  }

  const resolvido = await resolverImplantacao(corpo.id);
  if (!resolvido) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  const { projeto } = resolvido;
  const negado = checarPosseProjeto(sessao, projeto);
  if (negado) return erro(res, 403, 'fora_da_carteira', negado);

  let resumo;
  try {
    ({ resumo } = await resumirReuniaoEPostar(projeto.id, transcricao));
  } catch (e) {
    if (e instanceof ErroUpstreamIa) return erro(res, 502, 'falha_ia', 'A IA não respondeu — tente novamente em instantes.');
    if (e instanceof ErroResumoVazio) return erro(res, 502, 'falha_ia', e.message);
    throw e;
  }

  return res.status(200).json({ ok: true, resumo });
}

// ── Ação: estruturar-cronograma ────────────────────────────────────────────
// A IA só ESTRUTURA a reunião de kickoff (módulos, tópicos, pessoas, datas em que o cliente não pode). As datas
// do cronograma são calculadas por código em _lib/cronograma.js (ação cronograma-hub op=rascunho) e nada é gravado aqui.
async function estruturarCronogramaAcao(req, res, sessao) {
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: LIMITE_CORPO_BYTES });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');
  const transcricao = texto(corpo.transcricao, MAX_TRANSCRICAO);
  if (transcricao.length < 20) return erro(res, 400, 'transcricao_invalida', 'Cole ou busque a transcrição do kickoff antes de estruturar.');

  const resolvido = await resolverImplantacao(corpo.id);
  if (!resolvido) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  const negado = checarPosseProjeto(sessao, resolvido.projeto);
  if (negado) return erro(res, 403, 'fora_da_carteira', negado);

  const hojeMs = Date.now();
  const hoje = new Date(hojeMs).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  // Projeto em um grupo de CNPJs: a IA pode dizer para quais unidades vale cada treinamento (só com os ids abaixo).
  const unidades = await unidadesDoGrupo(parseWaipeState(resolvido.projeto.description)).catch(() => []);
  const blocoGrupo = unidades.length
    ? `\n\nEste projeto é de um GRUPO de ${unidades.length} CNPJs. Em cada treinamento, quando a reunião deixar claro que ele é só para algumas unidades (ex.: "um financeiro só da matriz e outro das filiais"), acrescente o campo "unidades" com os ids abaixo; se o treinamento vale para o grupo todo, omita o campo ou deixe lista vazia. Use SOMENTE estes ids:\n${unidades.map((x) => `- ${x.id} = ${x.rotulo}${x.principal ? ' (principal)' : ''} · ${x.cliente}`).join('\n')}`
    : '';
  let bruto;
  try {
    bruto = await chamarClaudeTexto({
      system: INSTRUCOES_ESTRUTURAR_CRONOGRAMA,
      mensagem: `Data de hoje: ${hoje}.${blocoGrupo}\n\nTranscrição do kickoff:\n${transcricao}`,
      maxTokens: 3000,
    });
  } catch (e) {
    if (e instanceof ErroUpstreamIa) return erro(res, 502, 'falha_ia', 'A IA não respondeu — tente novamente em instantes.');
    throw e;
  }
  const estrutura = sanearEstruturaIa(jsonTolerante(bruto), hojeMs, unidades.length ? new Set(unidades.map((x) => x.id)) : null);
  if (!estrutura) return erro(res, 502, 'falha_ia', 'Não consegui identificar treinamentos na transcrição. Monte o cronograma à mão.');
  return res.status(200).json({ ok: true, estrutura });
}

// ── Ação: sugerir-treinamentos ─────────────────────────────────────────────
// Projetos já em andamento (ex.: migrados do painel antigo, sem kickoff): a partir de uma reunião de treinamento ou
// alinhamento, a IA sugere o que treinar a seguir. Só lê e sugere; datas e gravação ficam com cronograma-hub.
async function sugerirTreinamentosAcao(req, res, sessao) {
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: LIMITE_CORPO_BYTES });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');
  const transcricao = texto(corpo.transcricao, MAX_TRANSCRICAO);
  if (transcricao.length < 20) return erro(res, 400, 'transcricao_invalida', 'Cole ou busque a transcrição da reunião antes de pedir sugestões.');

  const resolvido = await resolverImplantacao(corpo.id);
  if (!resolvido) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  const negado = checarPosseProjeto(sessao, resolvido.projeto);
  if (negado) return erro(res, 403, 'fora_da_carteira', negado);

  const hojeMs = Date.now();
  const hoje = new Date(hojeMs).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const unidades = await unidadesDoGrupo(parseWaipeState(resolvido.projeto.description)).catch(() => []);
  const blocoGrupo = unidades.length
    ? `\n\nEste projeto é de um GRUPO de ${unidades.length} CNPJs. Em cada sugestão, quando a reunião deixar claro que ela é só para algumas unidades, acrescente o campo "unidades" com os ids abaixo; se vale para o grupo todo, omita o campo. Use SOMENTE estes ids:\n${unidades.map((x) => `- ${x.id} = ${x.rotulo}${x.principal ? ' (principal)' : ''} · ${x.cliente}`).join('\n')}`
    : '';
  const ctx = await contextoDeTreinamentos(corpo.id).catch(() => null);
  const blocoProjeto = ctx
    ? `\n\nPlano contratado: ${ctx.plano || 'não informado'}.${ctx.jaPlanejados.length ? ` Treinamentos que o cronograma atual já prevê (não os sugira de novo): ${ctx.jaPlanejados.map((t) => t.titulo).join('; ')}.` : ''}`
    : '';
  let bruto;
  try {
    bruto = await chamarClaudeTexto({
      system: INSTRUCOES_SUGERIR_TREINAMENTOS,
      mensagem: `Data de hoje: ${hoje}.${blocoProjeto}${blocoGrupo}\n\nTranscrição da reunião:\n${transcricao}`,
      maxTokens: 3500,
    });
  } catch (e) {
    if (e instanceof ErroUpstreamIa) return erro(res, 502, 'falha_ia', 'A IA não respondeu — tente novamente em instantes.');
    throw e;
  }
  const sugestoes = sanearSugestoesIa(jsonTolerante(bruto), hojeMs, unidades.length ? new Set(unidades.map((x) => x.id)) : null);
  if (!sugestoes) return erro(res, 502, 'falha_ia', 'Não encontrei na reunião base para sugerir treinamentos. Monte o cronograma à mão ou use outra reunião.');
  return res.status(200).json({ ok: true, ...sugestoes });
}

// ── Ação: gerar-relatorio-finalizacao ──────────────────────────────────────

const INSTRUCOES_RELATORIO_FINAL = `Você vai gerar o RASCUNHO de um relatório de finalização de um projeto de implantação de soluções do ecossistema Londrisoft (Waipe, Gestor, Simplaz, Unique, BIME APP, entre outros — o projeto pode ser só de um desses sistemas, não necessariamente o Waipe), com base no HISTÓRICO COMPLETO de comentários do projeto (notas do ISM, atividades registradas, resumos de conversa/reunião, e-mails, sinalizações de risco de relatórios anteriores etc. — tudo que ficou registrado ao longo do projeto, não só os resumos gerados por IA) e nos dados objetivos informados. Não invente além do que o histórico e os dados objetivos dizem — mas TAMBÉM não exija uma frase explícita quando o comportamento registrado já é um sinal claro (ex: cliente que some, recusa repetida de agendamento, ou pede cancelamento, é sinal de insatisfação mesmo que ele nunca tenha dito literalmente "estou insatisfeito").

Responda APENAS com um JSON (sem texto antes ou depois, sem bloco de código), neste formato exato:
{"resumoGeral":"resumo em texto simples do que aconteceu no projeto, até 800 caracteres — inclua qualquer risco ou ponto de atenção identificado no histórico (ex: pendência técnica/cadastral não resolvida, cliente pouco responsivo, sinal de possível cancelamento), não só uma narrativa neutra dos fatos","riscoPercebido":"baixo|medio|alto","causaDaDemora":"string vazia só se o histórico realmente não der nenhum sinal de causa de atraso, senão uma frase curta com a causa","satisfacaoPercebida":"positiva|neutra|negativa|indeterminada","riscoChurn":true|false}

Regras:
- "satisfacaoPercebida": só use "indeterminada" quando o histórico realmente não tiver NENHUM sinal, nem direto nem indireto. Comportamento conta como sinal: cliente que pede cancelamento, para de responder, recusa treinamento repetidas vezes, ou reclama de algo tecnicamente não resolvido — isso é ao menos "neutra" (ou "negativa", se o sinal for mais forte), não "indeterminada". Só é "positiva" quando há elogio, confirmação de uso satisfatório, ou fechamento tranquilo.
- "riscoPercebido" reflete o risco de o cliente ter terminado insatisfeito ou com algo mal resolvido, não risco comercial.
- "riscoChurn": true SOMENTE se houver sinal de que o cliente mencionou ou deu a entender que pode CANCELAR/ENCERRAR o contrato ou está repensando a continuidade (ex: "vamos avaliar se ainda precisamos do sistema", "não sei se vamos seguir", pedido de cancelamento, rompimento de um contrato relacionado que deixa o uso em dúvida). Não marque true só por insatisfação geral ou demora — isso é "riscoPercebido", um conceito diferente. Na dúvida, false.
- "causaDaDemora": procure ativamente no histórico qualitativo (não só nos números de reagendamento) — ex: "cliente sobrecarregado com outra obrigação", "pendência cadastral/técnica externa", "cliente trocou de fornecedor/sistema", "demora em responder contato". Se os dados objetivos mostrarem vários reagendamentos ou não comparecimentos, isso sozinho já é sinal suficiente mesmo sem uma causa qualitativa explícita.
- O objetivo é minimizar o quanto a pessoa que revisa precisa complementar à mão — prefira uma inferência razoável e sinalizada como tal a deixar o campo genérico ou vazio.`;

export class ErroSemRegistros extends Error {
  constructor() {
    super('Nenhum comentário foi registrado neste projeto ainda.');
    this.name = 'ErroSemRegistros';
  }
}

export class ErroRelatorioNaoJson extends Error {
  constructor() {
    super('A IA não devolveu um resultado válido.');
    this.name = 'ErroRelatorioNaoJson';
  }
}

/**
 * Núcleo de `gerar-relatorio-finalizacao`, sem req/res — usado tanto pela
 * ação HTTP (sob demanda, revisão manual) quanto pela rotina automática
 * (api/cron/relatorio-finalizacao.js, sem sessão de usuário nenhuma). Lança
 * `ErroSemRegistros`/`ErroRelatorioNaoJson`/`ErroUpstreamIa` em vez de
 * escrever em `res` — quem chama decide o que fazer com cada erro (a ação
 * HTTP mapeia pra 400/502; a rotina só loga e segue pro próximo projeto).
 */
export async function montarRelatorioFinalizacao(projeto) {
  const comentarios = await listarComentarios(projeto.id);
  // Histórico inteiro, do mais antigo pro mais recente (ClickUp devolve
  // mais recente primeiro) — antes só entravam os comentários marcados
  // como resumo de IA, o que deixava o rascunho raso sempre que a maior
  // parte do histórico real (notas do ISM, atividades, e-mails, riscos
  // sinalizados em relatórios) nunca passava por "Resumir conversa"/
  // "Analisar reunião".
  const historicoCompleto = comentarios
    .map((c) => String(c.comment_text || ''))
    .filter(Boolean)
    .reverse();
  if (!historicoCompleto.length) {
    throw new ErroSemRegistros();
  }

  const csm = csmDaDescricaoImplantacao(projeto.description);
  const ismNomes = (projeto.assignees || [])
    .map((a) => ISM_OPCOES.find((i) => i.id === Number(a.id))?.nome)
    .filter(Boolean);
  // Prefere as datas reais (dataInicioReal/dataFimReal — ver
  // criarProjetoImplantacao/atualizarImplantacaoAcao) quando existirem: um
  // projeto migrado do Moskit só passou a existir no ClickUp muito depois
  // do início de verdade, então `date_created` sozinho dava "0 dias" pra
  // qualquer migração. Cai pro `date_created` de sempre quando o projeto
  // não tem essas datas (nasceu antes desse campo existir).
  const estadoProjeto = parseWaipeState(projeto.description);
  const inicioParaCalculo = Number.isFinite(Number(estadoProjeto.dataInicioReal))
    ? Number(estadoProjeto.dataInicioReal)
    : Number(projeto.date_created);
  const fimParaCalculo = Number.isFinite(Number(estadoProjeto.dataFimReal))
    ? Number(estadoProjeto.dataFimReal)
    : Date.now();
  const diasEmAberto = Number.isFinite(inicioParaCalculo)
    ? Math.max(0, Math.round((fimParaCalculo - inicioParaCalculo) / 86400000))
    : null;

  // Comparecimento/reagendamento das reservas desse projeto — fato objetivo
  // pro relatorio (nao rascunho da IA), usado tambem pra disputa de
  // reembolso/multa: mostra se a demora foi falta do cliente ou nossa.
  // Reunião interna (sem o cliente) fica fora das estatísticas de comparecimento/reagendamento.
  const reservasDoProjeto = (await listarReservas()).filter((t) => projetoDaDescricaoReserva(t.description) === projeto.id && !internaDaDescricaoReserva(t.description));
  const naoComparecimentos = reservasDoProjeto.filter((t) => statusDaDescricaoReserva(t.description) === 'nao_compareceu').length;
  const reservasReagendadas = reservasDoProjeto.filter((t) => statusDaDescricaoReserva(t.description) === 'reagendado');
  const reagendamentos = reservasReagendadas.length;
  const reagendamentosLondrisoft = reservasReagendadas.filter((t) => reagendadoPorDaDescricaoReserva(t.description) === 'londrisoft').length;
  const reagendamentosCliente = reservasReagendadas.filter((t) => reagendadoPorDaDescricaoReserva(t.description) === 'cliente').length;

  const dadosObjetivos = [
    diasEmAberto !== null ? `Dias em aberto: ${diasEmAberto}.` : null,
    `CSM: ${csm || '—'}.`,
    `ISM responsável: ${ismNomes.length ? ismNomes.join(', ') : '—'}.`,
    naoComparecimentos || reagendamentos
      ? `Não comparecimentos do cliente: ${naoComparecimentos}. Reagendamentos: ${reagendamentos} (${reagendamentosLondrisoft} por nós, ${reagendamentosCliente} pelo cliente).`
      : null,
  ].filter(Boolean).join(' ');

  const mensagem = `${dadosObjetivos}\n\nHistórico completo de comentários do projeto (do mais antigo pro mais recente):\n\n${historicoCompleto.join('\n\n---\n\n')}`;

  const respostaTexto = await chamarClaudeTexto({ system: INSTRUCOES_RELATORIO_FINAL, mensagem, maxTokens: 1536 });
  const parsed = jsonTolerante(respostaTexto);
  if (!parsed) {
    console.error(`[ia] relatorio_nao_json: ${respostaTexto.slice(0, 500)}`);
    throw new ErroRelatorioNaoJson();
  }

  return {
    ok: true,
    resumoGeral: texto(parsed.resumoGeral, 2000),
    riscoPercebido: RISCO_PERCEBIDO_VALIDOS.has(parsed.riscoPercebido) ? parsed.riscoPercebido : '',
    causaDaDemora: texto(parsed.causaDaDemora, 500),
    satisfacaoPercebida: SATISFACAO_PERCEBIDA_VALIDOS.has(parsed.satisfacaoPercebida) ? parsed.satisfacaoPercebida : 'indeterminada',
    // Sugestão pro alerta 🚨 Risco de Churn (campo do ClickUp, não do
    // relatório) — quem revisa decide se marca de verdade; a IA nunca grava
    // o campo sozinha (ver atualizar-implantacao/espelharAlertas em
    // api/clickup.js, que só mexem no campo quando o corpo pede).
    riscoChurn: parsed.riscoChurn === true,
    resumosConsiderados: historicoCompleto.length,
    // Fatos objetivos (nao rascunho da IA pra revisar) — calculados aqui,
    // nao inventados pelo modelo.
    diasEmAberto,
    naoComparecimentos,
    reagendamentos,
    reagendamentosLondrisoft,
    reagendamentosCliente,
  };
}

async function gerarRelatorioFinalizacaoAcao(req, res, sessao) {
  // Só Gestão — mesma trava de quem pode SALVAR (`finalizacao` em
  // atualizarImplantacaoAcao, api/clickup.js); antes só o botão era
  // escondido no front pra quem não é Gestão, sem trava correspondente
  // aqui (quem chamasse a API direto gastava uma chamada de IA à toa).
  if (sessao.nivel !== 'gestao') {
    return erro(res, 403, 'nivel_nao_permitido', 'Só o perfil Gestão pode gerar o relatório de finalização.');
  }
  let corpo;
  try {
    corpo = await lerCorpo(req);
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  if (!taskIdValido(corpo.id)) return erro(res, 400, 'task_invalida', 'id inválido.');

  const resolvido = await resolverImplantacao(corpo.id);
  if (!resolvido) return erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
  const { projeto } = resolvido;
  const negado = checarPosseProjeto(sessao, projeto);
  if (negado) return erro(res, 403, 'fora_da_carteira', negado);

  let relatorio;
  try {
    relatorio = await montarRelatorioFinalizacao(projeto);
  } catch (e) {
    if (e instanceof ErroSemRegistros) return erro(res, 400, 'sem_registros', e.message);
    if (e instanceof ErroRelatorioNaoJson) return erro(res, 502, 'falha_ia', 'A IA não devolveu um resultado válido — tente novamente.');
    if (e instanceof ErroUpstreamIa) return erro(res, 502, 'falha_ia', 'A IA não respondeu — tente novamente em instantes.');
    if (e.message === 'resposta_vazia') return erro(res, 502, 'falha_ia', 'A IA não devolveu um resultado válido.');
    throw e;
  }

  return res.status(200).json(relatorio);
}

// ── Ação: analise-atencao-equipe ────────────────────────────────────────────
//
// Primeira versão, só pra Gestão (nunca automática, sob demanda — a usuária
// quer testar antes de decidir se abre pra ISM ou vira rotina diária). Todo
// o cruzamento (SLA/sem-ISM/possível esquecimento/parado/não comparecimento/
// lembretes) é calculado aqui, em código — a IA só recebe os fatos já prontos
// e escreve um resumo priorizado, nunca infere nem inventa nada. Reaproveita
// os 3 mesmos fetches que já alimentam listar-atividades-csq (nenhuma
// chamada nova ao ClickUp por projeto).

const SLA_DIAS_UTEIS_IA = { urgente: 3, alta: 5, normal: 10, baixa: 15 };
const FASES_SLA_PAUSADAS_IA = new Set(['agendado', 'aguardando_cliente']);

const INSTRUCOES_ATENCAO_EQUIPE = `Você ajuda a Gestão de Sucesso do Cliente da Londrisoft a decidir onde focar a atenção da equipe de implantação, entre todos os projetos em aberto.

Você recebe fatos objetivos, já calculados por código (nada aqui foi inferido por você), organizados em categorias:
- semIsm: projeto aberto sem nenhum ISM responsável atribuído.
- slaAtrasado / slaVencendo / slaPausado: situação do prazo de SLA de cada projeto (diasAtraso/diasRestantes em dias úteis).
- possivelEsquecimento: todos os itens do projeto já foram marcados entregues/cancelados, mas o projeto em si nunca foi fechado — provável esquecimento do ISM.
- projetosParados: sem nenhuma interação registrada há vários dias úteis, sem agendamento futuro.
- naoComparecimento: reunião marcada como "não compareceu" e nunca reagendada.
- lembretes: lembrete/churn/renovação já registrado manualmente, ainda pendente.

Escreva em português, direto e acionável, pra quem gerencia a equipe (não pra um ISM individual sobre o próprio dia). Organize por prioridade (mais urgente primeiro) e agrupe por ISM responsável quando fizer sentido. Seja conciso — liste os projetos, não escreva parágrafos longos. Se uma categoria vier vazia, não a mencione. Nunca invente um fato que não esteja nos dados — só reorganize e priorize o que foi dado.`;

async function analiseAtencaoEquipeAcao(req, res, sessao) {
  if (sessao.nivel !== 'gestao') {
    return erro(res, 403, 'somente_gestao', 'Só o perfil Gestão pode gerar essa análise.');
  }

  await garantirFeriados(); // o SLA em dias úteis pula os feriados cadastrados
  const [tasks, reservas, registradas] = await Promise.all([
    listarImplantacoes(),
    listarReservas(),
    listarAtividadesCsq(),
  ]);
  const projetos = tasks.filter((t) => !t.parent);
  const abertos = projetos.filter((t) => t.status?.status !== 'concluído');
  const projetosValidosIds = new Set(projetos.map((t) => t.id));
  const nomeIsm = (id) => ISM_OPCOES.find((i) => i.id === Number(id))?.nome || null;
  const agora = Date.now();

  const semIsm = [];
  const slaAtrasado = [];
  const slaVencendo = [];
  const slaPausado = [];
  const possivelEsquecimento = [];

  for (const t of abertos) {
    const estado = parseWaipeState(t.description);
    if (estado.etapaAtual === 'proposta') continue;

    const ismIds = t.assignees?.length
      ? t.assignees.map((a) => Number(a.id))
      : (Array.isArray(estado.ismIds) ? estado.ismIds.map(Number) : []);
    const ismNomes = ismIds.map(nomeIsm).filter(Boolean);
    const cliente = texto(estado.cliente, 120) || t.name;
    const fase = estado.faseProjetoManual || null;

    if (!ismIds.length) {
      semIsm.push({ cliente, projetoId: t.id });
    }

    const agentesTotal = Number(estado.agentesTotal) || 0;
    const concluidos = Array.isArray(estado.concluidos) ? estado.concluidos.length : 0;
    if (agentesTotal > 0 && concluidos >= agentesTotal && fase !== 'entregue' && fase !== 'cancelado') {
      possivelEsquecimento.push({ cliente, projetoId: t.id, ism: ismNomes.join(', ') || null });
    }

    if (Number.isFinite(Number(estado.dataInicioReal)) && fase !== 'entregue' && fase !== 'cancelado') {
      const urgencia = estado.urgencia || 'normal';
      const regua = SLA_DIAS_UTEIS_IA[urgencia] || SLA_DIAS_UTEIS_IA.normal;
      const pausadoAgora = FASES_SLA_PAUSADAS_IA.has(fase);
      let diasPausados = Number(estado.pausaSlaAcumuladaDiasUteis) || 0;
      if (pausadoAgora && estado.pausaSlaDesde) {
        diasPausados += diasUteisEntre(Number(estado.pausaSlaDesde), agora);
      }
      const diasDecorridos = diasUteisEntre(Number(estado.dataInicioReal), agora) - diasPausados;
      const restantes = regua - diasDecorridos;
      const item = { cliente, projetoId: t.id, ism: ismNomes.join(', ') || null, urgencia };
      if (pausadoAgora) slaPausado.push(item);
      else if (restantes < 0) slaAtrasado.push({ ...item, diasAtraso: -restantes });
      else if (restantes <= 2) slaVencendo.push({ ...item, diasRestantes: restantes });
    }
  }

  const projetosParados = atividadesVirtuaisParadas(projetos, reservas)
    .map((a) => ({ cliente: a.cliente, projetoId: a.projetoId, diasUteis: a.diasUteis }));
  const naoComparecimento = atividadesVirtuaisNaoComparecimento(reservas, projetosValidosIds)
    .map((a) => ({ cliente: a.cliente, projetoId: a.projetoId }));

  const nomeProjeto = new Map(projetos.map((t) => [t.id, t.name]));
  const lembretes = registradas
    .map(atividadeCsqParaFora)
    .filter((a) => a.status !== 'resolvida' && projetosValidosIds.has(a.projetoId))
    .map((a) => ({
      cliente: nomeProjeto.get(a.projetoId) || '',
      tipo: a.tipo,
      alvo: a.alvo,
      prazo: a.dueDate ? new Date(a.dueDate).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : null,
    }));

  const fatos = { semIsm, slaAtrasado, slaVencendo, slaPausado, possivelEsquecimento, projetosParados, naoComparecimento, lembretes };
  const totalAchados = Object.values(fatos).reduce((n, arr) => n + arr.length, 0);
  if (!totalAchados) {
    return res.status(200).json({
      ok: true,
      analise: 'Nada precisando de atenção agora — todos os projetos em aberto estão dentro do prazo, com ISM atribuído e sem pendências detectadas.',
    });
  }

  const analise = await chamarClaudeTexto({
    system: INSTRUCOES_ATENCAO_EQUIPE,
    mensagem: JSON.stringify(fatos),
    maxTokens: 2000,
  });

  return res.status(200).json({ ok: true, analise: texto(analise, 6000) });
}

const RISCO_PERCEBIDO_VALIDOS = new Set(['baixo', 'medio', 'alto']);
const SATISFACAO_PERCEBIDA_VALIDOS = new Set(['positiva', 'neutra', 'negativa', 'indeterminada']);

// ── Ação: gerar-secoes-proposta ────────────────────────────────────────────
//
// Ids duplicados de propósito do catálogo client-side (waipe-diagnostico.html,
// CATALOGO_SECOES_PROPOSTA) — mesmo espírito de resolverImplantacao duplicado
// no topo deste arquivo: função/constante pequena, não vale acoplar os dois
// lados só por isso. Mudar aqui sem mudar lá (ou vice-versa) faz uma seção
// pedida pelo CSM simplesmente não voltar na resposta (fica de fora do
// whitelist), nunca quebra nada — mas os dois devem ficar em sincronia.
const IDS_SECOES_PROPOSTA_VALIDAS = new Set([
  'abertura_narrativa',
  'custo_do_problema',
  'tempo_devolvido_agentes',
  'cenarios_comparativos',
]);

// Prompt ESTÁTICO (não interpola a lista de seções pedidas nem dados do
// cliente) pra manter o cache de prompt (`cache_control` em chamarClaudeTexto)
// válido em toda chamada, não só quando o mesmo conjunto de seções se repete
// — é o que mantém o custo desta ação na mesma ordem de grandeza das outras
// três (resumo de conversa/reunião), bem longe do custo de gerar o HTML
// inteiro da proposta do zero.
const INSTRUCOES_SECOES_PROPOSTA = `Você escreve seções narrativas de uma proposta comercial da Londrisoft (ecossistema Londrisoft: Waipe, Gestor, Simplaz, Unique, BIME APP — sistemas que podem se integrar entre si ou ser propostos separadamente, nenhum é a base dos outros), no mesmo padrão de tom que os gerentes de conta mais experientes já usam: direto, endereça o cliente pelo nome/segmento, nunca genérico ou robótico.

Você recebe: o nome do cliente, um resumo de contexto/dores (texto livre do CSM ou extraído de transcrição), e os DADOS DISPONÍVEIS desta proposta (diagnóstico Waipe, agentes selecionados com o que cada um substitui, outras soluções incluídas). Você recebe também a lista exata de seções que devem ser escritas nesta chamada — escreva SOMENTE essas, uma por id.

REGRA MAIS IMPORTANTE: nunca invente número (hora, valor, quantidade, percentual) que não esteja explicitamente nos dados recebidos. Quando não houver dado numérico suficiente pra uma seção, escreva de forma qualitativa (sem inventar a estimativa) em vez de forçar um número.

REGRA DO INVESTIMENTO TOTAL: sempre que precisar citar o valor mensal total sendo proposto (soma de tudo incluído nesta proposta — Waipe e/ou outras soluções do ecossistema), NUNCA escreva o número você mesmo — escreva literalmente o marcador {{INVESTIMENTO_TOTAL}} no lugar do valor (ex: "por {{INVESTIMENTO_TOTAL}}/mês"). Esse marcador é substituído pelo valor calculado no momento em que a proposta é montada — se você escrever o número direto, ele fica congelado e pode ficar errado assim que o CSM mudar algo no diagnóstico depois de gerar esta seção.

REGRA DE FORMATO — NUNCA escreva parede de texto corrido. Cada seção é um documento visual, não um parágrafo de e-mail: intercale os elementos abaixo, nunca mais de 2 frases seguidas dentro do mesmo <p> sem quebrar pra um componente visual. Um CSM que abrir a proposta tem que entender o ponto principal so de bater o olho, antes de ler qualquer frase inteira.

Catálogo de seções (escreva só as pedidas):

- "abertura_narrativa": abertura curta (2 a 3 parágrafos curtos, nunca um bloco só) que nomeia a dor central do cliente em linguagem direta, no estilo "Hoje a empresa X funciona, mas funciona presa em [gargalo específico]" — usa o contexto/dores recebido, nunca genérico. Feche com UMA frase de impacto em <p class="destaque">.
- "custo_do_problema": quantifica o que o problema custa hoje, em tempo e/ou dinheiro, usando SOMENTE números presentes no contexto recebido (se não houver número, descreva o custo qualitativamente — trabalho manual, retrabalho, risco — sem estimar). Separe cada ponto de risco/custo num <div class="callout red"> ou <div class="callout warn"> (risco maior = red, atenção = warn) com <span class="lbl">RÓTULO CURTO</span> — nunca deixe o "custo" só narrado em parágrafo.
- "tempo_devolvido_agentes": só faz sentido quando a lista de agentes foi enviada. Para cada agente, uma linha objetiva (nome + o que substitui + tempo devolvido, citando o texto de "substitui" de cada agente quando disponível) — prefira <table> (colunas: Agente | Substitui | Tempo devolvido) a parágrafo corrido quando houver 2+ agentes; com 1 agente só, pode ser um <div class="callout green">. Nunca invente uma linha de horas que não veio nos dados.
- "cenarios_comparativos": SEMPRE em <table>, nunca em parágrafo — colunas são os cenários (ex: "Hoje" / "Com a solução proposta" / se houver outras soluções incluídas, mais uma coluna combinando as duas), linhas são os pontos de comparação. Use <td class="bom"> pra o que resolve/melhora, <td class="atencao"> pra ressalva, <td class="risco"> pra o que continua sendo problema se nada mudar; marque a linha mais decisiva com <tr class="destaque-linha">. Baseie tudo nos dados de investimento/diagnóstico recebidos, nunca em receita ou resultado financeiro hipotético do cliente. Se alguma linha citar o investimento mensal total proposto, use {{INVESTIMENTO_TOTAL}} (ver REGRA DO INVESTIMENTO TOTAL) — nunca o número calculado por você.

Formato de saída — responda APENAS com um JSON (sem texto antes ou depois, sem bloco de código markdown):
{"secoes":[{"id":"um dos ids pedidos","titulo":"título curto e específico para este cliente (não repita o nome genérico do catálogo)","html":"conteúdo HTML desta seção"}]}

Regras do campo "html": só o corpo da seção (nunca <html>, <head> ou <style>). Classes disponíveis, e SÓ estas (nenhuma outra existe no template):
- <p>, <h3>, <h4>, <strong> — texto corrido, sempre curto.
- <p class="destaque">frase de impacto</p> — UM destaque em negrito/cor por seção, não mais que isso.
- <div class="callout"><span class="lbl">RÓTULO</span>texto</div> — neutro/informativo. Variantes: "callout green" (positivo, resolve o problema), "callout warn" (atenção), "callout red" (risco/urgente).
- <span class="tag">texto</span> — selo inline curto (variantes: "tag green", "tag warn", "tag red").
- <ul class="clean"><li>...</li></ul> — lista com seta; variantes "clean check" (✔ verde, pra o que já resolve) e "clean no" (✕ vermelho, pra o que NÃO resolve/ainda falta).
- <table><tr><th>...</th></tr><tr><td>...</td></tr></table> — sempre que houver comparação (cenários, agentes, prós/contras). Células: "num" (número alinhado à direita), "bom"/"atencao"/"risco" (veredito colorido). Linha inteira em destaque: <tr class="destaque-linha">.

Use emoji com moderação (no máximo 1 por rótulo de callout ou item de lista) só quando ajudar a escanear rápido (ex: ⚠️ em risco, ✅ em resolvido, 📈 em crescimento) — nunca em toda frase. Um item de "secoes" por id pedido, na mesma ordem recebida.`;

/** Remove <script>...</script> e atributos on*="..." do HTML gerado — defesa
 * barata contra o modelo emitir algo executável; o CSM ainda revisa o texto
 * antes de baixar/enviar, mas a pré-visualização usa `srcdoc`, que executa
 * JS, então mais vale nunca deixar passar um <script> daqui pra frente. */
function limparHtmlGerado(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*"(?:[^"\\]|\\.)*"/gi, '')
    .replace(/\son\w+\s*=\s*'(?:[^'\\]|\\.)*'/gi, '');
}

/** Nunca confia na resposta da IA crua — só ids do catálogo, tamanhos travados, HTML limpo. */
function sanearSecoesGeradas(bruto) {
  const secoesBrutas = Array.isArray(bruto?.secoes) ? bruto.secoes : [];
  return secoesBrutas
    .slice(0, IDS_SECOES_PROPOSTA_VALIDAS.size)
    .map((s) => {
      const id = typeof s?.id === 'string' ? s.id.trim() : '';
      if (!IDS_SECOES_PROPOSTA_VALIDAS.has(id)) return null;
      const html = limparHtmlGerado(texto(s?.html, 6000));
      if (!html) return null;
      return { id, titulo: texto(s?.titulo, 150), html };
    })
    .filter(Boolean);
}

async function gerarSecoesPropostaAcao(req, res) {
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: LIMITE_CORPO_BYTES });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }

  const idsPedidos = Array.isArray(corpo.secoes)
    ? [...new Set(corpo.secoes.filter((id) => typeof id === 'string' && IDS_SECOES_PROPOSTA_VALIDAS.has(id)))]
    : [];
  if (!idsPedidos.length) {
    return erro(res, 400, 'secoes_invalidas', 'Marque ao menos uma seção antes de gerar a análise detalhada.');
  }

  const cliente = texto(corpo.cliente, 120) || 'o cliente';
  const contexto = texto(corpo.contexto, 4000);
  const agentes = Array.isArray(corpo.agentes) ? corpo.agentes.slice(0, 20) : [];
  const outrasSolucoes = Array.isArray(corpo.outrasSolucoes) ? corpo.outrasSolucoes.slice(0, 10) : [];
  const diagnosticoWaipe = corpo.diagnosticoWaipe && typeof corpo.diagnosticoWaipe === 'object' ? corpo.diagnosticoWaipe : null;

  const mensagem = [
    `Cliente: ${cliente}`,
    contexto ? `Contexto/dores: ${contexto}` : null,
    `Seções a escrever (nesta ordem, só estas): ${idsPedidos.join(', ')}`,
    diagnosticoWaipe ? `Diagnóstico Waipe: ${JSON.stringify(diagnosticoWaipe)}` : null,
    agentes.length ? `Agentes Waipe selecionados: ${JSON.stringify(agentes)}` : 'Nenhum agente Waipe selecionado nesta proposta.',
    outrasSolucoes.length ? `Outras soluções incluídas: ${JSON.stringify(outrasSolucoes)}` : 'Nenhuma outra solução (Gestor/Simplaz/Unique/BIME APP) incluída nesta proposta.',
  ].filter(Boolean).join('\n\n');

  let respostaTexto;
  try {
    respostaTexto = await chamarClaudeTexto({ system: INSTRUCOES_SECOES_PROPOSTA, mensagem, maxTokens: 6000 });
  } catch (e) {
    if (e instanceof ErroUpstreamIa) return erro(res, 502, 'falha_ia', 'A IA não respondeu — tente novamente em instantes.');
    if (e.message === 'resposta_vazia') return erro(res, 502, 'falha_ia', 'A IA não devolveu um resultado válido.');
    throw e;
  }
  const parsed = jsonTolerante(respostaTexto);
  if (!parsed) {
    console.error(`[ia] secoes_proposta_nao_json: ${respostaTexto.slice(0, 500)}`);
    return erro(res, 502, 'falha_ia', 'A IA não devolveu um resultado válido — tente novamente.');
  }

  const secoes = sanearSecoesGeradas(parsed);
  return res.status(200).json({ ok: true, secoes });
}

// ── Ações: carregar-flow-waipe / gerar-flow-waipe (chat multi-turno) ───────
// Único par de ações desta função que sustenta uma CONVERSA (as demais são
// todas de um tiro só) — ver cabeçalho do arquivo e o guia em
// docs/guia-geracao-flows-por-ia.md.

async function carregarFlowWaipeAcao(req, res, sessao) {
  const { mensagens } = await obterConversaFlowIa(sessao.nome);
  return res.status(200).json({ ok: true, mensagens });
}

/** "Nova conversa" — zera o histórico salvo, sem chamar a IA (não é uma pergunta, não gasta cota). */
async function limparFlowWaipeAcao(req, res, sessao) {
  await salvarConversaFlowIa(sessao.nome, []);
  return res.status(200).json({ ok: true });
}

async function gerarFlowWaipeAcao(req, res, sessao) {
  let corpo;
  try {
    corpo = await lerCorpo(req);
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  const mensagemUsuario = texto(corpo.mensagemUsuario, MAX_MENSAGEM_USUARIO);
  if (!mensagemUsuario) {
    return erro(res, 400, 'mensagem_invalida', 'Escreva uma mensagem antes de enviar.');
  }

  const { mensagens: historico } = await obterConversaFlowIa(sessao.nome);
  const historicoComNova = [...historico, { papel: 'user', texto: mensagemUsuario }];

  // Só o que vai NA CHAMADA é limitado (MAX_MENSAGENS_ENVIADAS) — o que fica
  // salvo (historicoComNova/historicoFinal) é sempre o histórico completo.
  const paraEnviar = historicoComNova.slice(-MAX_MENSAGENS_ENVIADAS).map((m) => ({
    role: m.papel === 'assistant' ? 'assistant' : 'user',
    content: m.texto,
  }));

  let respostaTexto;
  try {
    respostaTexto = texto(
      await chamarClaudeConversa({ system: SYSTEM_FLOW_WAIPE, mensagens: paraEnviar, maxTokens: 8192 }),
      60000
    );
  } catch (e) {
    if (e instanceof ErroUpstreamIa) return erro(res, 502, 'falha_ia', 'A IA não respondeu — tente novamente em instantes.');
    if (e.message === 'resposta_vazia') return erro(res, 502, 'falha_ia', 'A IA não devolveu uma resposta válida.');
    throw e;
  }
  if (!respostaTexto) return erro(res, 502, 'falha_ia', 'A IA não devolveu uma resposta válida.');

  const historicoFinal = [...historicoComNova, { papel: 'assistant', texto: respostaTexto }];
  await salvarConversaFlowIa(sessao.nome, historicoFinal);

  return res.status(200).json({ ok: true, resposta: respostaTexto });
}

const ACOES_IA = {
  'analisar-transcricao': analisarTranscricaoAcao,
  'resumir-conversa-umbler': resumirConversaUmblerAcao,
  'analisar-reuniao-implantacao': analisarReuniaoImplantacaoAcao,
  'estruturar-cronograma': estruturarCronogramaAcao,
  'sugerir-treinamentos': sugerirTreinamentosAcao,
  'gerar-relatorio-finalizacao': gerarRelatorioFinalizacaoAcao,
  'analise-atencao-equipe': analiseAtencaoEquipeAcao,
  'gerar-secoes-proposta': gerarSecoesPropostaAcao,
  'carregar-flow-waipe': carregarFlowWaipeAcao,
  'gerar-flow-waipe': gerarFlowWaipeAcao,
  'limpar-flow-waipe': limparFlowWaipeAcao,
};

// Acoes de IA do fluxo de Implantacoes usam o token proprio da area (CLICKUP_API_KEY_ISM); as demais, o geral.
const ACOES_IA_GERAIS = new Set(['analise-atencao-equipe']);

export default function handler(req, res) {
  let area = 'ism';
  try { if (ACOES_IA_GERAIS.has(String(req.query?.action || ''))) area = 'geral'; } catch { /* query ilegivel */ }
  return comAreaClickUp(area, () => tratarRequisicaoIa(req, res));
}

async function tratarRequisicaoIa(req, res) {
  let acao = '';
  try {
    acao = String(req.query?.action || '');

    // Assistente de Atendimento (extensão do Huggy): login, CORS e limite
    // próprios — não usa o cookie do painel. Ver api/_lib/assistente.js.
    if (acao.startsWith('assistente-')) return await tratarAssistente(req, res, acao);

    if (!aplicarCors(req, res)) {
      return erro(res, 403, 'origem_nao_permitida', 'Origem não permitida.');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();

    const sessao = exigirSessao(req, res);
    if (!sessao) return undefined;

    const acaoFn = ACOES_IA[acao];
    if (req.method !== 'POST' || !acaoFn) {
      return erro(res, 400, 'acao_invalida', 'Ação inválida.');
    }

    res.setHeader('Cache-Control', 'no-store');
    if (!podeEscrever(sessao)) {
      return erro(res, 403, 'somente_leitura', 'Seu perfil tem acesso somente de leitura.');
    }

    // Limitador de custo COMPARTILHADO entre as 4 ações — cada uma custa
    // uma chamada paga, então o teto é único, não por ação.
    const agora = Date.now();
    const ip = ipCliente(req);
    limparExpirados(agora);
    if (limiteAtingido(ip, agora)) {
      res.setHeader('Retry-After', String(Math.ceil(JANELA_MS / 1000)));
      return erro(res, 429, 'muitas_tentativas', 'Muitas análises em pouco tempo. Aguarde alguns minutos.');
    }
    registrarChamada(ip, agora);

    return await acaoFn(req, res, sessao);
  } catch (e) {
    if (e instanceof ErroConfig || e instanceof ErroConfigIa) {
      console.error('[ia] configuracao:', e.message);
      return erro(res, 500, 'nao_configurado', 'Análise por IA não configurada no servidor.');
    }
    if (e instanceof ErroConfigUmbler) {
      console.error('[ia] configuracao Umbler:', e.message);
      return erro(res, 500, 'umbler_nao_configurado', 'Integração com o Umbler Talk não está configurada no servidor.');
    }
    if (e instanceof ErroUmbler) {
      console.error(`[ia] falha_umbler=${e.status}`);
      return erro(res, 502, 'erro_umbler', 'Falha ao falar com o Umbler Talk.');
    }
    console.error(`[ia] falha inesperada em action=${acao}: ${e?.name}: ${e?.message}`);
    return erro(res, 500, 'erro_interno', 'Erro interno ao processar a análise.');
  }
}
