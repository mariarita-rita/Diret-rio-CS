// Roda só em diretoriocs.vercel.app/assistente-conectado.html, logo depois do login Google.
// Pega o token do fragmento (#t=...), guarda na extensão e apaga da barra de endereço.
(function () {
  const hash = location.hash || '';
  const marcar = (status) => document.documentElement.setAttribute('data-assistente-status', status);

  const m = hash.match(/[#&]t=([^&]+)/);
  if (m) {
    const token = decodeURIComponent(m[1]);
    history.replaceState(null, '', location.pathname);
    chrome.storage.local.set({ assistenteToken: token }, () => {
      marcar(chrome.runtime.lastError ? 'erro' : 'ok');
    });
    return;
  }
  if (/erro=nao_autorizado/.test(hash)) marcar('nao_autorizado');
  else if (/erro=/.test(hash)) marcar('erro');
})();
