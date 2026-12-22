// Painel lateral do Assistente de Atendimento.
//
// Uma conversa por atendimento do Huggy ou por cliente do CS Hub: o botão do
// Huggy avisa qual chat está aberto e o botão do card do CS Hub avisa qual
// cliente (chrome.storage.session "contexto", gravado pelo background.js), e o
// painel troca de conversa sozinho.
//
// Perfis: o servidor diz quais a pessoa tem ("suporte", "cs" ou os dois). O
// perfil ativo vem do lugar de onde o painel foi aberto (Huggy = suporte, CS Hub
// = CS) e decide as abas e os tipos de solicitação que aparecem: todo elemento
// com data-perfis="..." só aparece para os perfis listados. Para uma aba nova
// valer só para um perfil, basta o atributo no sidepanel.html.
// Fora de um atendimento usa uma conversa "livre", que recomeça depois de
// 30 minutos parada. As conversas ficam em chrome.storage.session (somem ao
// fechar o navegador) e cada pergunta também é registrada no servidor.
const BASE = 'https://diretoriocs.vercel.app';
const API = `${BASE}/api/ia`;
const LIVRE = 'livre';
const EXPIRA_LIVRE_MS = 30 * 60 * 1000;
const EXPIRA_ATENDIMENTO_MS = 12 * 60 * 60 * 1000;
const MAX_CONVERSAS = 40;

const $ = (id) => document.getElementById(id);
let token = null;
let nomeUsuario = '';
let perfis = ['suporte']; // perfis da pessoa, vindos do servidor
let contexto = null; // { origem: 'huggy' | 'cshub', id, url?, doc?, nome? }
let perfilAtivo = 'suporte';
let conversas = {}; // chave (id do chat ou 'livre') -> { id, atendimento, mensagens, ultima }
let chaveAtual = LIVRE;
let mensagens = []; // mensagens da conversa atual: [{ papel: 'usuario' | 'assistente', texto }]
let enviando = false;
let conversaEnviando = null;

function novaConversa(chave) {
  return { id: crypto.randomUUID(), atendimento: chave === LIVRE ? null : chave, mensagens: [], ultima: Date.now() };
}
function conversaAtual() {
  let c = conversas[chaveAtual];
  const limite = chaveAtual === LIVRE ? EXPIRA_LIVRE_MS : EXPIRA_ATENDIMENTO_MS;
  if (!c || (!enviando && c.mensagens.length && Date.now() - c.ultima > limite)) {
    c = novaConversa(chaveAtual);
    conversas[chaveAtual] = c;
  }
  return c;
}
function selecionar(chave) {
  chaveAtual = chave || LIVRE;
  window.printsDesenhar?.();
  mensagens = conversaAtual().mensagens;
}
async function salvarConversas() {
  const chaves = Object.keys(conversas).sort((a, b) => conversas[b].ultima - conversas[a].ultima);
  for (const k of chaves.slice(MAX_CONVERSAS)) delete conversas[k];
  // As imagens ficam só na memória do painel (o armazenamento tem limite de 10 MB).
  const semImagens = Object.fromEntries(Object.entries(conversas).map(([k, c]) => [k, {
    ...c,
    mensagens: c.mensagens.map(({ imagens, ...m }) => (imagens?.length ? { ...m, prints: imagens.length } : m)),
  }]));
  await chrome.storage.session.set({ assistenteConversas: semImagens }).catch(() => {});
}
function atualizarCabecalho() {
  let onde;
  if (chaveAtual === LIVRE) onde = perfilAtivo === 'cs' ? 'Nenhum cliente aberto no CS Hub' : 'Nenhum atendimento aberto no Huggy';
  else if (contexto?.origem === 'cshub' && contexto.id === chaveAtual) onde = `Cliente ${contexto.nome || contexto.doc}`;
  else onde = `Atendimento ${chaveAtual}`;
  $('quem').textContent = nomeUsuario ? `${nomeUsuario} · ${onde}` : onde;
}

// ── Contexto e perfil ─────────────────────────────────────────────────────
function chaveDoContexto(ctx) {
  const id = ctx?.id;
  return typeof id === 'string' && /^[0-9A-Za-z_-]{1,40}$/.test(id) ? id : LIVRE;
}
function escolherPerfil() {
  const desejado = contexto?.origem === 'cshub' ? 'cs' : contexto?.origem === 'huggy' ? 'suporte' : null;
  if (desejado && perfis.includes(desejado)) return desejado;
  return perfis.includes('suporte') ? 'suporte' : perfis[0] || 'suporte';
}
/** Mostra só os elementos (abas, tipos de solicitação, exemplos) do perfil ativo. */
function aplicarPerfil() {
  perfilAtivo = escolherPerfil();
  document.querySelectorAll('[data-perfis]').forEach((el) => {
    el.classList.toggle('fora-do-perfil', !el.dataset.perfis.split(/\s+/).includes(perfilAtivo));
  });
  window.solicitacoesTrocouPerfil?.();
}
window.perfilDoPainel = () => perfilAtivo;
window.contextoDoPainel = () => contexto;

// ── Markdown simples e seguro (escapa tudo antes de formatar) ────────────
function escapar(t) {
  return t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function inline(t) {
  let s = escapar(t);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|\s)_([^_\n]+)_/g, '$1<em>$2</em>');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  return s;
}
function markdown(texto) {
  const linhas = texto.replace(/\r/g, '').split('\n');
  let html = '';
  let lista = null;
  let pre = null;
  let citacao = null;
  const fecharLista = () => { if (lista) { html += `</${lista}>`; lista = null; } };
  const fecharCitacao = () => {
    if (citacao) { html += `<blockquote>${citacao.map((l) => (l.trim() ? `<p>${inline(l)}</p>` : '')).join('')}</blockquote>`; citacao = null; }
  };
  for (const linha of linhas) {
    const cit = pre === null && linha.match(/^\s*>\s?(.*)$/);
    if (cit) { fecharLista(); (citacao ||= []).push(cit[1]); continue; }
    fecharCitacao();
    if (linha.trim().startsWith('```')) {
      if (pre === null) { fecharLista(); pre = []; } else { html += `<pre>${escapar(pre.join('\n'))}</pre>`; pre = null; }
      continue;
    }
    if (pre !== null) { pre.push(linha); continue; }
    const ul = linha.match(/^\s*[-*•]\s+(.*)$/);
    const ol = linha.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      const tipo = ul ? 'ul' : 'ol';
      if (lista !== tipo) { fecharLista(); html += `<${tipo}>`; lista = tipo; }
      html += `<li>${inline((ul || ol)[1])}</li>`;
      continue;
    }
    fecharLista();
    if (!linha.trim()) continue;
    const titulo = linha.match(/^#{1,6}\s+(.*)$/);
    html += titulo ? `<p><strong>${inline(titulo[1])}</strong></p>` : `<p>${inline(linha)}</p>`;
  }
  if (pre !== null) html += `<pre>${escapar(pre.join('\n'))}</pre>`;
  fecharCitacao();
  fecharLista();
  return html;
}

// ── Tela ──────────────────────────────────────────────────────────────────
function mostrarLogin() {
  $('tela-login').hidden = false;
  $('conversa').hidden = true;
  $('form').hidden = true;
  $('nova').hidden = true;
  $('sair').hidden = true;
  $('quem').textContent = '';
  $('abas').hidden = true;
  $('solicitacoes').hidden = true;
  $('situacao').hidden = true;
  $('analises').hidden = true;
}
function mostrarConversa() {
  $('tela-login').hidden = true;
  $('conversa').hidden = false;
  $('form').hidden = false;
  $('nova').hidden = false;
  $('sair').hidden = false;
  atualizarCabecalho();
  desenhar();
  window.solicitacoesLogado?.();
}

function desenhar() {
  const caixa = $('mensagens');
  caixa.innerHTML = '';
  $('vazio').hidden = mensagens.length > 0;
  for (const [indice, m] of mensagens.entries()) {
    const div = document.createElement('div');
    div.className = `msg ${m.papel === 'usuario' ? 'usuario' : 'assistente'}`;
    if (m.papel === 'usuario') {
      div.textContent = m.texto;
      window.printsNaMensagem(div, m);
    } else {
      div.innerHTML = markdown(m.texto);
      // Mensagem sugerida ao cliente (bloco de citação): botão próprio para copiar só ela.
      div.querySelectorAll('blockquote').forEach((bq) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'link copiar-msg';
        b.textContent = 'Copiar mensagem';
        b.addEventListener('click', async () => {
          const texto = [...bq.querySelectorAll('p')].map((p) => p.innerText).join('\n');
          try { await navigator.clipboard.writeText(texto); b.textContent = 'Copiada'; } catch { b.textContent = 'Não copiou'; }
          setTimeout(() => { b.textContent = 'Copiar mensagem'; }, 1500);
        });
        bq.after(b);
      });
      // Texto pronto para formulário (bloco de código): leva para a aba Solicitações.
      div.querySelectorAll('pre').forEach((pre) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'link usar-form';
        b.textContent = { squad: 'Enviar para o squad', comercial: 'Enviar para o Comercial' }[window.destinoDoTexto?.(pre.textContent)] || 'Usar no formulário';
        b.addEventListener('click', () => window.usarNoFormulario?.(pre.textContent));
        pre.after(b);
      });
      const rodape = document.createElement('div');
      rodape.className = 'rodape';
      const copiar = document.createElement('button');
      copiar.type = 'button';
      copiar.className = 'link';
      copiar.textContent = 'Copiar tudo';
      copiar.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(m.texto); copiar.textContent = 'Copiado'; } catch { copiar.textContent = 'Não copiou'; }
        setTimeout(() => { copiar.textContent = 'Copiar tudo'; }, 1500);
      });
      rodape.appendChild(montarAvaliacao(m, indice));
      rodape.appendChild(copiar);
      div.appendChild(rodape);
      if (m.nota === -1 && !m.comentarioEnviado) div.appendChild(montarComentario(m, indice));
    }
    caixa.appendChild(div);
  }
  if (enviando && conversaEnviando === conversas[chaveAtual]) {
    const p = document.createElement('div');
    p.className = 'msg assistente pensando';
    p.textContent = 'Analisando o caso e consultando a base…';
    caixa.appendChild(p);
  }
  $('conversa').scrollTop = $('conversa').scrollHeight;
}

// ── Avaliação 👍/👎 de cada resposta (vai para a gestão) ─────────────────
async function enviarAvaliacao(m, indice, comentario) {
  const conversa = conversas[chaveAtual];
  if (!conversa) return false;
  try {
    const r = await fetch(`${API}?action=assistente-avaliar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ conversa_id: conversa.id, indice, nota: m.nota, comentario: comentario || '' }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

function montarAvaliacao(m, indice) {
  const caixa = document.createElement('span');
  caixa.className = 'avaliacao';
  const rotulo = document.createElement('span');
  rotulo.className = 'pequeno';
  rotulo.textContent = 'Ajudou?';
  caixa.appendChild(rotulo);
  for (const [nota, icone, titulo] of [[1, '👍', 'Ajudou'], [-1, '👎', 'Não ajudou']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `nota${m.nota === nota ? ' marcada' : ''}`;
    b.textContent = icone;
    b.title = titulo;
    b.setAttribute('aria-pressed', String(m.nota === nota));
    b.addEventListener('click', async () => {
      if (m.nota === nota) return;
      m.nota = nota;
      m.comentarioEnviado = false;
      salvarConversas();
      desenhar();
      if (!(await enviarAvaliacao(m, indice))) mostrarErro('Não foi possível registrar a avaliação. Tente de novo.');
    });
    caixa.appendChild(b);
  }
  return caixa;
}

function montarComentario(m, indice) {
  const form = document.createElement('form');
  form.className = 'comentario';
  const campo = document.createElement('input');
  campo.type = 'text';
  campo.maxLength = 1000;
  campo.placeholder = 'O que faltou? (opcional)';
  const ok = document.createElement('button');
  ok.type = 'submit';
  ok.className = 'link';
  ok.textContent = 'Enviar';
  form.append(campo, ok);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const texto = campo.value.trim();
    if (!texto) return;
    ok.disabled = true;
    if (await enviarAvaliacao(m, indice, texto)) {
      m.comentarioEnviado = true;
      salvarConversas();
      form.replaceWith(Object.assign(document.createElement('p'), { className: 'pequeno', textContent: 'Obrigado! Isso ajuda a melhorar o assistente.' }));
    } else {
      ok.disabled = false;
      mostrarErro('Não foi possível enviar o comentário. Tente de novo.');
    }
  });
  return form;
}

function mostrarErro(texto) {
  const div = document.createElement('div');
  div.className = 'msg erro';
  div.textContent = texto;
  $('mensagens').appendChild(div);
  $('conversa').scrollTop = $('conversa').scrollHeight;
}

// ── Sessão ────────────────────────────────────────────────────────────────
async function conferirSessao() {
  const dados = await chrome.storage.local.get('assistenteToken');
  token = dados.assistenteToken || null;
  if (!token) return mostrarLogin();
  try {
    const r = await fetch(`${API}?action=assistente-sessao`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status === 401) {
      await chrome.storage.local.remove('assistenteToken');
      token = null;
      return mostrarLogin();
    }
    const j = await r.json().catch(() => ({}));
    nomeUsuario = j.nome || j.email || '';
    if (Array.isArray(j.perfis) && j.perfis.length) perfis = j.perfis.filter((p) => p === 'suporte' || p === 'cs');
    if (!perfis.length) perfis = ['suporte'];
  } catch {
    // Sem rede: deixa conversar mesmo assim; o envio mostra o erro se persistir.
  }
  const salvo = await chrome.storage.session.get(['assistenteConversas', 'contexto']).catch(() => ({}));
  conversas = salvo.assistenteConversas && typeof salvo.assistenteConversas === 'object' ? salvo.assistenteConversas : {};
  contexto = salvo.contexto || null;
  selecionar(chaveDoContexto(contexto));
  aplicarPerfil();
  mostrarConversa();
}

// ── Envio ─────────────────────────────────────────────────────────────────
async function enviar(texto) {
  texto = texto.trim();
  if (enviando || window.printsPreparando()) return;
  const imagens = window.printsTirar(chaveAtual);
  if (!texto && !imagens.length) return;
  const conversa = conversaAtual();
  mensagens = conversa.mensagens;
  mensagens.push({ papel: 'usuario', texto, ...(imagens.length ? { imagens, prints: imagens.length } : {}) });
  conversa.ultima = Date.now();
  enviando = true;
  conversaEnviando = conversa;
  $('enviar').disabled = true;
  $('texto').value = '';
  desenhar();
  try {
    const r = await fetch(`${API}?action=assistente-perguntar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ conversa_id: conversa.id, atendimento: conversa.atendimento, perfil: perfilAtivo, mensagens: window.mensagensParaEnvio(conversa.mensagens) }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) {
      await chrome.storage.local.remove('assistenteToken');
      conversa.mensagens.pop();
      enviando = false;
      mostrarLogin();
      return;
    }
    if (!r.ok || !j.resposta) throw new Error(j.error || 'Não foi possível obter a resposta.');
    conversa.mensagens.push({ papel: 'assistente', texto: j.resposta });
    conversa.ultima = Date.now();
    salvarConversas();
  } catch (e) {
    // Tira a pergunta sem resposta do histórico (a API exige alternância) e devolve o texto à caixa.
    conversa.mensagens.pop();
    window.printsDevolver(Object.keys(conversas).find((k) => conversas[k] === conversa) || chaveAtual, imagens);
    if (conversa === conversas[chaveAtual]) $('texto').value = texto;
    enviando = false;
    desenhar();
    mostrarErro(e.message || 'Falha de conexão. Tente de novo.');
    $('enviar').disabled = false;
    return;
  }
  enviando = false;
  $('enviar').disabled = false;
  mensagens = conversaAtual().mensagens;
  desenhar();
}

// ── Eventos ───────────────────────────────────────────────────────────────
$('entrar').addEventListener('click', () => chrome.runtime.sendMessage({ tipo: 'entrar' }));
$('sair').addEventListener('click', async () => {
  await chrome.storage.local.remove('assistenteToken');
  await chrome.storage.session.remove('assistenteConversas').catch(() => {});
  conversas = {};
  mensagens = [];
  token = null;
  window.printsLimpar();
  window.solicitacoesDeslogado?.();
  mostrarLogin();
});
$('nova').addEventListener('click', () => {
  if (enviando) return;
  conversas[chaveAtual] = novaConversa(chaveAtual);
  mensagens = conversas[chaveAtual].mensagens;
  salvarConversas();
  desenhar();
  $('texto').focus();
});
$('form').addEventListener('submit', (ev) => { ev.preventDefault(); enviar($('texto').value); });
$('texto').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); enviar($('texto').value); }
});
document.querySelectorAll('.exemplo').forEach((b) => b.addEventListener('click', () => enviar(b.textContent)));

$('recolher').addEventListener('click', () => window.close());

// Login concluído em outra aba: o conectar.js grava o token e o painel atualiza sozinho.
// Troca de atendimento no Huggy ou de cliente no CS Hub: o painel troca de conversa.
chrome.storage.onChanged.addListener((mudancas, area) => {
  if (area === 'local' && mudancas.assistenteToken) conferirSessao();
  if (area === 'session' && mudancas.contexto) {
    const antes = contexto;
    contexto = mudancas.contexto.newValue || null;
    const id = chaveDoContexto(contexto);
    if (id === chaveAtual && antes?.origem === contexto?.origem) return;
    selecionar(id);
    aplicarPerfil();
    if (token && $('tela-login').hidden) {
      atualizarCabecalho();
      desenhar();
      window.solicitacoesTrocouAtendimento?.();
    }
  }
});

// Conexão com o background: permite que o botão "Assistente" do Huggy feche o painel.
function conectarAoBackground() {
  const port = chrome.runtime.connect({ name: 'painel' });
  chrome.windows.getCurrent().then((w) => port.postMessage({ tipo: 'ola', windowId: w.id })).catch(() => {});
  port.onMessage.addListener((msg) => {
    if (msg?.tipo === 'fechar') window.close();
  });
  port.onDisconnect.addListener(() => setTimeout(conectarAoBackground, 500));
}
conectarAoBackground();

conferirSessao();
