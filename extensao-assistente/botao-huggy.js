// Botão "Assistente" fixo na lateral direita da tela do Huggy: abre e fecha o
// painel lateral. Também avisa a extensão qual atendimento está aberto (só o
// número do chat que aparece no endereço, ex.: ...&chat=592302478), para o
// painel manter uma conversa separada por atendimento. Não lê o conteúdo do chat.
(function () {
  if (document.getElementById('lsft-assistente-botao')) return;

  const botao = document.createElement('button');
  botao.id = 'lsft-assistente-botao';
  botao.type = 'button';
  botao.title = 'Abrir ou recolher o Assistente de Atendimento';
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

  // Quando a extensão é atualizada ou recarregada, este script antigo continua na
  // página, mas perde a ligação com ela ("Extension context invalidated").
  // Aí só atualizar a página do Huggy (F5) resolve.
  function extensaoAtiva() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }
  function avisarAtualizarPagina() {
    alert('O Assistente de Atendimento foi atualizado. Atualize esta página do Huggy (tecla F5) para voltar a usar o botão.');
  }

  botao.addEventListener('click', () => {
    if (!extensaoAtiva()) return avisarAtualizarPagina();
    avisarAtendimento(true);
    try {
      chrome.runtime.sendMessage({ tipo: 'alternar-painel' }, (r) => {
        if (chrome.runtime.lastError || !r?.ok) {
          alert('Clique no ícone da extensão "Assistente de Atendimento" (barra do navegador) para abrir o painel.');
        }
      });
    } catch {
      avisarAtualizarPagina();
    }
  });

  document.body.appendChild(botao);

  // ── Atendimento aberto ──────────────────────────────────────────────────
  let ultimo;
  function atendimentoAtual() {
    try {
      return new URL(location.href).searchParams.get('chat') || null;
    } catch {
      return null;
    }
  }
  function avisarAtendimento(forcar) {
    if (!extensaoAtiva()) return clearInterval(vigia);
    if (document.visibilityState !== 'visible') return;
    const id = atendimentoAtual();
    if (!forcar && id === ultimo) return;
    ultimo = id;
    try {
      // Só o endereço do chat (sem os demais parâmetros), para o link no card/Slack.
      const url = id ? `${location.origin}${location.pathname}?chat=${encodeURIComponent(id)}` : null;
      chrome.runtime.sendMessage({ tipo: 'atendimento', id, url });
    } catch {
      // Extensão recarregada: esta página precisa ser atualizada (F5).
    }
  }
  // O Huggy troca de chat sem recarregar a página: confere o endereço a cada segundo.
  const vigia = setInterval(() => avisarAtendimento(false), 1000);
  document.addEventListener('visibilitychange', () => avisarAtendimento(true));
  window.addEventListener('focus', () => avisarAtendimento(true));
  avisarAtendimento(true);
})();
