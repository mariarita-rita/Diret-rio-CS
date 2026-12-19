// Botão "Assistente" nos cards de cliente do CS Hub.
//
// A extensão não desenha nada sozinha no CS Hub: cada página marca onde o botão
// aparece, com um elemento assim (de preferência um <button>):
//
//   <button class="assistente-btn" data-assistente-doc="12345678000199"
//           data-assistente-nome="Razão social">Assistente</button>
//
// Este script só (1) marca a página com <html data-lsft-assistente> para o CSS do
// CS Hub mostrar esses botões, que ficam escondidos para quem não tem a extensão,
// e (2) trata o clique: abre o painel com uma conversa daquele cliente (CNPJ/CPF).
// Assim, incluir o assistente em outra tela do CS Hub não exige versão nova da
// extensão: basta a página ter o botão marcado.
(function () {
  if (document.documentElement.hasAttribute('data-lsft-assistente')) return;
  document.documentElement.setAttribute('data-lsft-assistente', '');

  function extensaoAtiva() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  document.addEventListener(
    'click',
    (ev) => {
      const alvo = ev.target instanceof Element ? ev.target.closest('[data-assistente-doc]') : null;
      if (!alvo) return;
      // Fase de captura: o clique não chega ao card (que abriria o detalhe).
      ev.preventDefault();
      ev.stopPropagation();
      const doc = String(alvo.getAttribute('data-assistente-doc') || '').replace(/\D/g, '');
      if (doc.length !== 11 && doc.length !== 14) {
        alert('Este cliente está sem CPF/CNPJ no card. Abra o assistente pelo ícone da extensão.');
        return;
      }
      if (!extensaoAtiva()) {
        alert('O Assistente de Atendimento foi atualizado. Atualize esta página (tecla F5) para voltar a usar o botão.');
        return;
      }
      const nome = String(alvo.getAttribute('data-assistente-nome') || '').trim().slice(0, 120);
      try {
        chrome.runtime.sendMessage({ tipo: 'abrir-cliente', doc, nome }, (r) => {
          if (chrome.runtime.lastError || !r?.ok) {
            alert('Clique no ícone da extensão "Assistente de Atendimento" (barra do navegador) para abrir o painel.');
          }
        });
      } catch {
        alert('O Assistente de Atendimento foi atualizado. Atualize esta página (tecla F5) para voltar a usar o botão.');
      }
    },
    true
  );
})();
