// Abre/fecha o painel lateral pelo ícone da extensão, pelo botão "Assistente"
// na tela do Huggy e pelos botões dos cards do CS Hub, e repassa ao painel o
// contexto atual (chrome.storage.session "contexto"):
//   { origem: 'huggy', id: <nº do chat> | null, url }           — suporte
//   { origem: 'cshub', id: 'cs-<CPF/CNPJ>', doc, nome }         — CS
const BASE = 'https://diretoriocs.vercel.app';

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

// Painéis abertos, por janela. O painel se conecta ao abrir e a conexão cai
// quando ele fecha. Se o service worker reiniciar, o painel reconecta sozinho.
const paineis = new Map(); // windowId -> Port

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'painel') return;
  let janela = null;
  port.onMessage.addListener((msg) => {
    if (msg?.tipo === 'ola' && typeof msg.windowId === 'number') {
      janela = msg.windowId;
      paineis.set(janela, port);
    }
  });
  port.onDisconnect.addListener(() => {
    if (janela !== null && paineis.get(janela) === port) paineis.delete(janela);
  });
});

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (msg?.tipo === 'alternar-painel' && sender.tab) {
    const port = paineis.get(sender.tab.windowId);
    if (port) {
      port.postMessage({ tipo: 'fechar' });
      responder({ ok: true, aberto: false });
      return false;
    }
    // Precisa ser chamado direto no tratamento do clique (gesto do usuário),
    // sem await antes.
    chrome.sidePanel
      .open({ windowId: sender.tab.windowId })
      .then(() => responder({ ok: true, aberto: true }))
      .catch(() => responder({ ok: false }));
    return true;
  }
  if (msg?.tipo === 'atendimento' && sender.tab) {
    const id = typeof msg.id === 'string' && /^[0-9A-Za-z_-]{1,40}$/.test(msg.id) ? msg.id : null;
    let url = null;
    try {
      const u = new URL(String(msg.url || ''));
      if (id && u.protocol === 'https:' && /(^|\.)huggy\.app$/.test(u.hostname) && u.searchParams.get('chat') === id) url = u.href;
    } catch {
      url = null;
    }
    chrome.storage.session.set({ contexto: { origem: 'huggy', id, url, em: Date.now() } }).catch(() => {});
    return false;
  }
  if (msg?.tipo === 'abrir-cliente' && sender.tab) {
    const doc = String(msg.doc || '').replace(/\D/g, '');
    if (doc.length !== 11 && doc.length !== 14) {
      responder({ ok: false });
      return false;
    }
    const nome = String(msg.nome || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    // Abre (sem alternar: clicar em outro cliente com o painel aberto só troca a
    // conversa). Precisa ser chamado direto no clique, sem await antes.
    chrome.sidePanel
      .open({ windowId: sender.tab.windowId })
      .then(() => responder({ ok: true }))
      .catch(() => responder({ ok: false }));
    chrome.storage.session.set({ contexto: { origem: 'cshub', id: `cs-${doc}`, doc, nome, em: Date.now() } }).catch(() => {});
    return true;
  }
  if (msg?.tipo === 'entrar') {
    chrome.tabs.create({ url: `${BASE}/api/ia?action=assistente-login` });
    responder({ ok: true });
    return false;
  }
  return false;
});
