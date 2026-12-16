// Abre/fecha o painel lateral pelo ícone da extensão e pelo botão "Assistente"
// na tela do Huggy, e repassa ao painel qual atendimento (chat) está aberto.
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
    chrome.storage.session.set({ huggyAtendimento: { id, url, em: Date.now() } }).catch(() => {});
    return false;
  }
  if (msg?.tipo === 'entrar') {
    chrome.tabs.create({ url: `${BASE}/api/ia?action=assistente-login` });
    responder({ ok: true });
    return false;
  }
  return false;
});
