/**
 * ENVIO EM LOTE AO FORMS DO FINANCEIRO, CHAMADO PELO CS HUB
 * -----------------------------------------------------------------------------
 * Mesma lógica do script "Forms Renovação" da planilha (FormApp, perguntas pelo
 * título, opções lidas do próprio Forms). A diferença é que os clientes chegam
 * do painel de Renovações, e não de uma aba.
 *
 * Trava contra repetição: cada cliente enviado fica registrado aqui pelo código
 * do card. Se o CS Hub pedir de novo, o script responde "já enviado" e não envia.
 *
 * Também lê as respostas recentes dos outros consultores, para o painel achar
 * as renegociações lançadas direto no Forms. Só leitura: a planilha não muda.
 *
 * Instalação: docs/instalar-envio-forms.md
 */

const FORM_ID = '1bXcV0L6JNaRLpo7d47WBIFbb2FYXF4-eNru2FtCm3Zc'; // "Comercial - Financeiro - CS"
const PLANILHA_ID = '1F6j7WeDbqCCxb8AspOcjnpUN4CuJpS3EPmgYcFr-GF4'; // respostas do Forms ("Novo demandas")
const MAX_POR_CHAMADA = 10;
const LINHAS_LIDAS = 2500; // as últimas da planilha: vários meses de respostas

/** Coluna enviada pelo CS Hub -> começo do título da pergunta no Forms. */
const MAPA = [
  { col: 'B', titulo: 'Nome do Consultor' },
  { col: 'A', titulo: 'MD Cliente' },
  { col: 'D', titulo: 'CPF/CNPJ' },
  { col: 'E', titulo: 'Razão Social' },
  { col: 'F', titulo: 'Nome contato e Telefone/Whats' },
  { col: 'G', titulo: 'E-mail' },
  { fixo: 'Renovação', titulo: 'Tipo solicitação' },
  { col: 'H', titulo: 'Produto Contratado' },
  { col: 'J', titulo: 'Planos Gestor' , so: 'Gestor' },
  { col: 'I', titulo: 'Planos Unique', so: 'Unique' },
  { col: 'K', titulo: 'Qtd de usuários (Gestor MOB)' },
  { col: 'L', titulo: 'Qtd usuários (Sistema Gestor, Unique, Analytics' },
  { col: 'M', titulo: 'Data 1° vencimento' },
  { col: 'N', titulo: 'MRR (Valor da mensalidade)' },
  { col: 'O', titulo: 'ARR (Valor anual contrato)' },
  { col: 'P', titulo: 'Data que o contrato foi assinado' },
  { col: 'Q', titulo: 'Já é da Base?' },
  { col: 'R', titulo: 'Valor do Onbording' },
  { col: 'S', titulo: 'Prazo/ periodicidade contratual' },
  { col: 'T', titulo: 'Forma de pagamento' },
  { fixo: 'Renovação', titulo: 'Qual o funil?' },
  { col: 'U', titulo: 'Deseja adicionar alguma observação?' },
  { col: 'V', titulo: 'Observação sobre o pagamento Onbording' },
  { col: 'W', titulo: 'Número de série:' },
  { col: 'SIMPLAZ', titulo: 'Selecione o plano', so: 'Simplaz' },
];

/* ============================ INSTALAÇÃO ============================ */

/** Rode uma vez pelo editor: autoriza o Forms, cria a chave e mostra no registro. */
function instalar() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('CHAVE')) {
    props.setProperty('CHAVE', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  }
  prepararItens_(FormApp.openById(FORM_ID));
  Logger.log('Forms encontrado e perguntas conferidas.');
  try {
    lerRespostas_(Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'yyyy-MM-dd'));
    Logger.log('Planilha de respostas encontrada.');
  } catch (err) {
    Logger.log('ATENÇÃO: sem acesso à planilha de respostas. O envio funciona, mas a lista de renegociados não. ' + err.message);
  }
  Logger.log('RENOVACAO_FORMS_CHAVE = ' + props.getProperty('CHAVE'));
}

/** Rode se a chave vazar. Depois troque também na Vercel. */
function trocarChave() {
  PropertiesService.getScriptProperties().deleteProperty('CHAVE');
  instalar();
}

/* ============================ CHAMADA DO CS HUB ============================ */

function doPost(e) {
  let pedido;
  try { pedido = JSON.parse(e.postData.contents); } catch (err) { return json_({ erro: 'pedido' }); }
  const props = PropertiesService.getScriptProperties();
  const chave = props.getProperty('CHAVE');
  if (!chave || String(pedido.chave || '') !== chave) return json_({ erro: 'chave' });
  if (pedido.acao === 'respostas') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(pedido.desde || ''))) return json_({ erro: 'pedido' });
    try { return json_({ ok: true, respostas: lerRespostas_(pedido.desde) }); }
    catch (err) { return json_({ erro: 'planilha' }); }
  }
  const clientes = pedido.clientes;
  if (!Array.isArray(clientes) || !clientes.length || clientes.length > MAX_POR_CHAMADA) return json_({ erro: 'pedido' });

  const trava = LockService.getScriptLock();
  if (!trava.tryLock(20000)) return json_({ erro: 'ocupado' });
  try {
    const form = FormApp.openById(FORM_ID);
    const itens = prepararItens_(form);
    return json_({ ok: true, resultados: clientes.map(function (c) { return enviarUm_(form, itens, props, c, pedido.simular !== false); }) });
  } catch (err) {
    return json_({ erro: 'forms', detalhe: String(err && err.message || err).slice(0, 200) });
  } finally {
    trava.releaseLock();
  }
}

/** Só envia com simular:false. O registro é gravado antes e depois do envio. */
function enviarUm_(form, itens, props, cliente, simular) {
  const id = String(cliente.id || '');
  if (!/^[a-z0-9]{5,20}$/i.test(id)) return { id: id, erro: 'código do card inválido' };
  const reg = 'env_' + id;
  const antes = props.getProperty(reg);
  if (antes && antes.indexOf('enviado ') === 0) return { id: id, ok: true, ja: antes.slice(8) };
  if (antes) return { id: id, duvida: true, erro: 'um envio anterior parou no meio' };

  let respostas;
  try {
    respostas = montarRespostas_(itens, cliente.colunas || {});
  } catch (err) {
    return { id: id, erro: err.message };
  }
  if (simular) return { id: id, ok: true, simulado: true };

  const resp = form.createResponse();
  try {
    respostas.forEach(function (r) { resp.withItemResponse(r[0].createResponse(r[1])); });
  } catch (err) {
    return { id: id, erro: err.message };
  }
  props.setProperty(reg, 'enviando');
  try {
    resp.submit();
  } catch (err) {
    return { id: id, duvida: true, erro: err.message };
  }
  const quando = Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'dd/MM/yyyy, HH:mm:ss');
  props.setProperty(reg, 'enviado ' + quando);
  return { id: id, ok: true, quando: quando };
}

/* ===================== LEITURA DO FORMULÁRIO ===================== */

function prepararItens_(form) {
  const T = FormApp.ItemType;
  const todos = form.getItems()
    .map(function (i) { return { item: i, tipo: i.getType(), titulo: normalizar_(i.getTitle()) }; })
    .filter(function (x) { return [T.TEXT, T.PARAGRAPH_TEXT, T.DATE, T.MULTIPLE_CHOICE, T.LIST].indexOf(x.tipo) > -1; });
  const mapa = {};
  MAPA.forEach(function (m) {
    const alvo = normalizar_(m.titulo);
    const x = todos.find(function (t) { return t.titulo === alvo; }) || todos.find(function (t) { return t.titulo.indexOf(alvo) === 0; });
    if (!x) throw new Error('Pergunta não encontrada no Forms: "' + m.titulo + '"');
    let it;
    let opcoes = null;
    switch (x.tipo) {
      case T.TEXT: it = x.item.asTextItem(); break;
      case T.PARAGRAPH_TEXT: it = x.item.asParagraphTextItem(); break;
      case T.DATE: it = x.item.asDateItem(); break;
      case T.MULTIPLE_CHOICE: it = x.item.asMultipleChoiceItem(); break;
      case T.LIST: it = x.item.asListItem(); break;
    }
    if (x.tipo === T.MULTIPLE_CHOICE || x.tipo === T.LIST) opcoes = it.getChoices().map(function (c) { return c.getValue(); });
    mapa[m.titulo] = { it: it, data: x.tipo === T.DATE, obrig: it.isRequired(), opcoes: opcoes };
  });
  return mapa;
}

function montarRespostas_(itens, colunas) {
  const respostas = [];
  const faltando = [];
  MAPA.forEach(function (m) {
    if (m.so && colunas.H !== m.so) return;
    const info = itens[m.titulo];
    const bruto = m.fixo !== undefined ? m.fixo : colunas[m.col];
    let valor = bruto === undefined || bruto === null ? '' : String(bruto).trim();
    if (!valor) {
      if (info.obrig && m.col !== 'SIMPLAZ') faltando.push(m.titulo);
      return;
    }
    if (info.data) valor = parseData_(valor, m.titulo);
    else if (info.opcoes) {
      const achou = info.opcoes.find(function (o) { return normalizar_(o) === normalizar_(valor); });
      if (!achou) throw new Error('"' + valor + '" não é opção em "' + m.titulo + '"');
      valor = achou;
    }
    respostas.push([info.it, valor]);
  });
  if (faltando.length) throw new Error('falta: ' + faltando.join(', '));
  return respostas;
}

/* ===================== RESPOSTAS JÁ ENVIADAS ===================== */

/** Início do título da coluna de cada campo que o painel usa. Contatos ficam de fora. */
const COLUNAS_RESPOSTA = {
  consultor: 'Nome do Consultor', doc: 'CPF/CNPJ', tipo: 'Tipo solicitação', mrr: 'MRR (Valor da mensalidade)',
  prazo: 'Prazo/ periodicidade contratual', forma: 'Forma de pagamento',
};

/** Respostas desde a data (aaaa-mm-dd), sem as de CS/Marketing. */
function lerRespostas_(desde) {
  const aba = SpreadsheetApp.openById(PLANILHA_ID).getSheets()
    .find(function (s) { return normalizar_(s.getName()).indexOf('respostas ao formulario') === 0; });
  if (!aba) throw new Error('aba de respostas não encontrada');
  const titulos = aba.getRange(1, 1, 1, aba.getLastColumn()).getValues()[0].map(normalizar_);
  const col = {};
  Object.keys(COLUNAS_RESPOSTA).forEach(function (k) {
    col[k] = titulos.findIndex(function (t) { return t.indexOf(normalizar_(COLUNAS_RESPOSTA[k])) === 0; });
    if (col[k] < 0) throw new Error('coluna não encontrada: ' + COLUNAS_RESPOSTA[k]);
  });
  const ultima = aba.getLastRow();
  const primeira = Math.max(2, ultima - LINHAS_LIDAS + 1);
  if (ultima < 2) return [];
  return aba.getRange(primeira, 1, ultima - primeira + 1, titulos.length).getValues().map(function (l) {
    if (Object.prototype.toString.call(l[0]) !== '[object Date]') return null;
    const r = { em: Utilities.formatDate(l[0], 'America/Sao_Paulo', "yyyy-MM-dd'T'HH:mm:ss") };
    Object.keys(col).forEach(function (k) { const v = l[col[k]]; r[k] = typeof v === 'number' ? v : String(v).slice(0, 80); });
    return r;
  }).filter(function (r) { return r && r.em.slice(0, 10) >= desde && normalizar_(r.consultor).indexOf('cs') !== 0; });
}

/* ============================== UTILITÁRIOS ============================== */

function parseData_(txt, titulo) {
  const m = String(txt).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) throw new Error('Data inválida em "' + titulo + '": ' + txt);
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 12, 0, 0);
}

function normalizar_(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
