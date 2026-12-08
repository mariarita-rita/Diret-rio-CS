// Painel lateral do Assistente de Atendimento.
// A conversa fica só neste navegador (chrome.storage.session: some ao fechar o navegador).
const BASE = 'https://diretoriocs.vercel.app';
const API = `${BASE}/api/ia`;

const $ = (id) => document.getElementById(id);
let token = null;
let mensagens = []; // [{ papel: 'usuario' | 'assistente', texto }]
let enviando = false;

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
  const fecharLista = () => { if (lista) { html += `</${lista}>`; lista = null; } };
  for (const linha of linhas) {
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
}
function mostrarConversa(nome) {
  $('tela-login').hidden = true;
  $('conversa').hidden = false;
  $('form').hidden = false;
  $('nova').hidden = false;
  $('sair').hidden = false;
  $('quem').textContent = nome || '';
  desenhar();
}

function desenhar() {
  const caixa = $('mensagens');
  caixa.innerHTML = '';
  $('vazio').hidden = mensagens.length > 0;
  for (const m of mensagens) {
    const div = document.createElement('div');
    div.className = `msg ${m.papel === 'usuario' ? 'usuario' : 'assistente'}`;
    if (m.papel === 'usuario') {
      div.textContent = m.texto;
    } else {
      div.innerHTML = markdown(m.texto);
      const rodape = document.createElement('div');
      rodape.className = 'rodape';
      const copiar = document.createElement('button');
      copiar.type = 'button';
      copiar.className = 'link';
      copiar.textContent = 'Copiar';
      copiar.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(m.texto); copiar.textContent = 'Copiado'; } catch { copiar.textContent = 'Não copiou'; }
        setTimeout(() => { copiar.textContent = 'Copiar'; }, 1500);
      });
      rodape.appendChild(copiar);
      div.appendChild(rodape);
    }
    caixa.appendChild(div);
  }
  if (enviando) {
    const p = document.createElement('div');
    p.className = 'msg assistente pensando';
    p.textContent = 'Analisando o caso e consultando a base…';
    caixa.appendChild(p);
  }
  $('conversa').scrollTop = $('conversa').scrollHeight;
}

function mostrarErro(texto) {
  const div = document.createElement('div');
  div.className = 'msg erro';
  div.textContent = texto;
  $('mensagens').appendChild(div);
  $('conversa').scrollTop = $('conversa').scrollHeight;
}

const salvarConversa = () => chrome.storage.session.set({ assistenteConversa: mensagens }).catch(() => {});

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
    const salvo = await chrome.storage.session.get('assistenteConversa').catch(() => ({}));
    mensagens = Array.isArray(salvo.assistenteConversa) ? salvo.assistenteConversa : [];
    mostrarConversa(j.nome || j.email || '');
  } catch {
    // Sem rede: deixa conversar mesmo assim; o envio mostra o erro se persistir.
    mostrarConversa('');
  }
}

// ── Envio ─────────────────────────────────────────────────────────────────
async function enviar(texto) {
  texto = texto.trim();
  if (!texto || enviando) return;
  mensagens.push({ papel: 'usuario', texto });
  enviando = true;
  $('enviar').disabled = true;
  $('texto').value = '';
  desenhar();
  try {
    const r = await fetch(`${API}?action=assistente-perguntar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ mensagens }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) {
      await chrome.storage.local.remove('assistenteToken');
      mensagens.pop();
      enviando = false;
      mostrarLogin();
      return;
    }
    if (!r.ok || !j.resposta) throw new Error(j.error || 'Não foi possível obter a resposta.');
    mensagens.push({ papel: 'assistente', texto: j.resposta });
    salvarConversa();
  } catch (e) {
    // Tira a pergunta sem resposta do histórico (a API exige alternância) e devolve o texto à caixa.
    mensagens.pop();
    $('texto').value = texto;
    enviando = false;
    desenhar();
    mostrarErro(e.message || 'Falha de conexão. Tente de novo.');
    $('enviar').disabled = false;
    return;
  }
  enviando = false;
  $('enviar').disabled = false;
  desenhar();
}

// ── Eventos ───────────────────────────────────────────────────────────────
$('entrar').addEventListener('click', () => chrome.runtime.sendMessage({ tipo: 'entrar' }));
$('sair').addEventListener('click', async () => {
  await chrome.storage.local.remove('assistenteToken');
  await chrome.storage.session.remove('assistenteConversa').catch(() => {});
  mensagens = [];
  token = null;
  mostrarLogin();
});
$('nova').addEventListener('click', () => {
  if (enviando) return;
  mensagens = [];
  salvarConversa();
  desenhar();
  $('texto').focus();
});
$('form').addEventListener('submit', (ev) => { ev.preventDefault(); enviar($('texto').value); });
$('texto').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); enviar($('texto').value); }
});
document.querySelectorAll('.exemplo').forEach((b) => b.addEventListener('click', () => enviar(b.textContent)));

// Login concluído em outra aba: o conectar.js grava o token e o painel atualiza sozinho.
chrome.storage.onChanged.addListener((mudancas, area) => {
  if (area === 'local' && mudancas.assistenteToken) conferirSessao();
});

conferirSessao();
