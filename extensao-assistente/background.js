// Abre o painel lateral pelo ícone da extensão e pelo botão "Assistente" na tela do Huggy.
const BASE = 'https://diretoriocs.vercel.app';

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (msg?.tipo === 'abrir-painel' && sender.tab) {
    // Precisa ser chamado direto no tratamento do clique (gesto do usuário).
    chrome.sidePanel
      .open({ tabId: sender.tab.id, windowId: sender.tab.windowId })
      .then(() => responder({ ok: true }))
      .catch(() => responder({ ok: false }));
    return true;
  }
  if (msg?.tipo === 'entrar') {
    chrome.tabs.create({ url: `${BASE}/api/ia?action=assistente-login` });
    responder({ ok: true });
    return false;
  }
  return false;
});
