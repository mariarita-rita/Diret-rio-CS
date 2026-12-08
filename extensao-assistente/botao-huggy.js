// Botão "Assistente" fixo na lateral direita da tela do Huggy. Não lê nada da página:
// só abre o painel lateral da extensão.
(function () {
  if (document.getElementById('lsft-assistente-botao')) return;

  const botao = document.createElement('button');
  botao.id = 'lsft-assistente-botao';
  botao.type = 'button';
  botao.title = 'Abrir o Assistente de Atendimento';
  botao.textContent = 'Assistente';
  Object.assign(botao.style, {
    position: 'fixed',
    right: '0',
    top: '45%',
    zIndex: '2147483646',
    writingMode: 'vertical-rl',
    transform: 'rotate(180deg)',
    padding: '14px 8px',
    border: 'none',
    borderRadius: '0 8px 8px 0',
    background: '#1d4ed8',
    color: '#fff',
    font: '600 13px system-ui, -apple-system, "Segoe UI", sans-serif',
    letterSpacing: '.5px',
    cursor: 'pointer',
    boxShadow: '0 2px 8px rgba(0,0,0,.25)',
  });

  botao.addEventListener('click', () => {
    chrome.runtime.sendMessage({ tipo: 'abrir-painel' }, (r) => {
      if (chrome.runtime.lastError || !r?.ok) {
        alert('Clique no ícone da extensão "Assistente de Atendimento" (barra do navegador) para abrir o painel.');
      }
    });
  });

  document.body.appendChild(botao);
})();
