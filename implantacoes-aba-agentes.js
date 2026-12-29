// Aba "Agentes Waipe" do projeto aberto: o fluxo de implantação de cada agente (alinhamento → construção → testes → entrega).
// Replica, no formato do painel novo, o pipeline que a página antiga (implantacao-waipe.html) tem para os agentes Waipe e
// grava nos MESMOS campos (etapaAtual, prioridade, agenteAtualId, concluidos, camada1Checks no projeto; estrutura, checks,
// diagnóstico e validação em cada agente), então as duas telas convivem sem divergir.
//
// Quem abre esta aba direto num agente: ctx.irParaAba('agentes', { agenteId, sub? }). sub = alinhamento|construcao|testes|entrega.
// Edição só na trilha Waipe e Deploy (ctx.trilha === 'waipe'); na trilha padrão os agentes aparecem só para leitura (🔗).
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc, K = HP.const;

  u.css('agentes', `
.ag-etapas{display:flex;gap:6px;flex-wrap:wrap}
.ag-etapa{flex:1 1 128px;border:1px solid var(--border-2);background:#fff;border-radius:9px;padding:8px 10px;text-align:left;font-size:12px;font-weight:700;color:var(--muted);cursor:pointer}
.ag-etapa:disabled{cursor:default}
.ag-etapa.feita{background:var(--green-bg);color:var(--green);border-color:#86EFAC}
.ag-etapa.atual{background:var(--primary-50);color:var(--primary-dark);border-color:var(--primary)}
.ag-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
.ag-card{border:1px solid var(--border);border-radius:10px;padding:12px 14px;background:#fff;display:flex;flex-direction:column;gap:6px;cursor:pointer}
.ag-card:hover{border-color:var(--primary)}
.ag-card.atual{border-color:var(--primary);box-shadow:0 0 0 2px var(--primary-100)}
.ag-card.fim{opacity:.72}
.ag-card h4{margin:0;font-size:13px}
.ag-meta{font-size:11.5px;color:var(--muted)}
.ag-barra{height:5px;border-radius:3px;background:#E4E7EC;overflow:hidden;flex:1}
.ag-barra>i{display:block;height:100%;background:var(--primary)}
.ag-prog{display:grid;grid-template-columns:auto 1fr auto;gap:2px 8px;align-items:center;font-size:11px;color:var(--muted)}
.ag-topo{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px}
.ag-topo h3{margin:0;font-size:16px}
.ag-subs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px}
.ag-sub{border:1px solid var(--border-2);background:#fff;border-radius:999px;padding:6px 13px;font-size:12px;font-weight:700;color:var(--muted);cursor:pointer}
.ag-sub.ativa{background:var(--primary);border-color:var(--primary);color:#fff}
.ag-sub small{margin-left:5px;font-weight:600;opacity:.85}
.ag-check{display:flex;gap:9px;align-items:flex-start;padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px;font-size:12.5px;background:#fff;cursor:pointer}
.ag-check.feito{background:#F0FDF4;border-color:#BBF7D0;color:var(--green)}
.ag-check input{margin-top:2px}
.ag-check input:disabled+span{cursor:default}
.ag-lista{margin:4px 0 0 18px;padding:0;font-size:12.5px}
.ag-pergunta{margin:10px 0 12px}
.ag-pergunta>div{font-size:12.5px;margin-bottom:5px}
.ag-pergunta .hp-sel{width:auto;display:inline-block;margin-right:8px}
.ag-pergunta .hp-in{width:auto;display:inline-block;min-width:240px}
.ag-rot{margin:14px 0 6px;font-size:10.5px;font-weight:800;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.ag-acoes{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:14px}
.ag-fila li{display:flex;gap:8px;align-items:center;justify-content:space-between}
.ag-fila li button{border:0;background:none;padding:0;text-align:left;font-weight:700;font-size:12.5px;color:var(--text);cursor:pointer}
.ag-fila li button:hover{color:var(--primary-dark)}
.ag-coment{padding:10px 0;border-bottom:1px solid #F2F4F7;font-size:12.5px}
.ag-coment:last-child{border-bottom:0}
.ag-coment.destaque{background:#FFF6D8;border-radius:8px;padding:9px 10px;margin:4px 0}
.ag-coment .cab{color:var(--muted);font-size:11px;margin-bottom:3px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.ag-coment .cab b{color:var(--text)}
.ag-coment img{max-width:240px;max-height:240px;border-radius:8px;display:block;margin-top:6px;cursor:zoom-in}
.ag-mini{border:1px solid var(--border-2);background:#fff;border-radius:6px;padding:1px 7px;font-size:11px;cursor:pointer}
.ag-mini.on{border-color:var(--primary);color:var(--primary-dark)}
.ag-fx-v{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid #F2F4F7;font-size:12.5px}
.ag-fx-v .corpo{flex:1 1 260px;min-width:0}
.ag-json{width:100%;font-family:ui-monospace,Consolas,monospace;font-size:12px}
`);

  // ── Regras do pipeline (as mesmas da página antiga) ─────────────────────────
  const ETAPAS = [
    { id: 'escopo', label: 'Escopo fechado', icone: '📋', ajuda: 'Confirme a Camada 1 (Núcleo e usuários) e acompanhe o painel de agentes. Depois siga para o Alinhamento.' },
    { id: 'alinhamento', label: 'Alinhamento', icone: '🤝', ajuda: 'Na reunião com o cliente, revise a estrutura de cada agente e marque Validado, Adiar ou Cancelar.' },
    { id: 'construcao', label: 'Construção', icone: '🛠️', ajuda: 'Monte o agente atual seguindo o checklist e guarde o fluxo (JSON) do Flow.' },
    { id: 'testes', label: 'Testes', icone: '✅', ajuda: 'Valide com os usuários-chave e obtenha a aprovação do cliente.' },
    { id: 'entrega', label: 'Entrega', icone: '🚀', ajuda: 'Treine o público, faça o go-live e marque o agente como entregue.' },
  ];
  const ETAPAS_DO_AGENTE = ['construcao', 'testes', 'entrega'];
  const PASSOS = {
    construcao: [
      'Mapear a fonte de dados no ERP Gestor (e CRM, quando aplicável)',
      'Validar os pré-requisitos específicos deste agente com o cliente',
      'Configurar regras e parâmetros do agente',
      'Definir canal de entrega e destinatários',
      'Montar o layout da mensagem/dashboard',
    ],
    testes: [
      'Validar com o(s) usuário(s)-chave (o público deste agente)',
      'Conferir se o dado bate com um relatório manual/real do cliente',
      'Ajustar parâmetros conforme o feedback do teste',
      'Aprovação do cliente para este agente específico',
    ],
    entrega: [
      'Treinamento do público deste agente',
      'Go-live do agente',
      'Confirmar que o cliente está recebendo normalmente',
    ],
  };
  const CAMPO_CHECKS = { construcao: 'buildChecks', testes: 'testChecks', entrega: 'entregaChecks' };
  const SUBS = [
    { id: 'alinhamento', rotulo: '🤝 Alinhamento' }, { id: 'construcao', rotulo: '🛠️ Construção' },
    { id: 'testes', rotulo: '✅ Testes' }, { id: 'entrega', rotulo: '🚀 Entrega' },
  ];
  // Perguntas de viabilidade: só aparecem as que o canal/sistemas do agente pedem.
  const PERGUNTAS = [
    { id: 'whatsapp_api', texto: 'Já possui API oficial do WhatsApp Business ativa e configurada?', gatilho: (e) => /whatsapp/i.test(e.canal || '') },
    { id: 'emails', texto: 'Já tem os e-mails que vão disparar/receber esta rotina?', gatilho: (e) => /e-?mail/i.test(e.canal || '') },
    { id: 'sms', texto: 'Já possui provedor de SMS contratado?', gatilho: (e) => /sms/i.test(e.canal || '') },
    { id: 'assinatura', texto: 'Já possui plataforma de assinatura digital contratada?', gatilho: (e) => /assinatura/i.test(e.canal || '') || (e.sistemas || []).some((s) => /assinatura/i.test(s)) },
    { id: 'ferramenta_terceiro', texto: 'Já possui liberação/acesso (API, credenciais) das ferramentas externas envolvidas?', gatilho: (e) => (e.sistemas || []).some((s) => !/erp gestor|crm|ploomes/i.test(s)) },
    { id: 'tv_local', texto: 'A TV/tela de exibição já está disponível no local?', gatilho: (e) => /tv|painel/i.test(e.canal || '') },
  ];
  const FLOW_MARCADOR = '[[FLOW]]';
  const FLOW_MAX_CHARS = 39000; // mesmo teto do servidor
  const RE_URL_IMAGEM = /(https?:\/\/\S+\.(?:png|jpe?g|gif|webp))(?:\?\S*)?/i;

  // Aspas retas corrompem o estado gravado (WaipeState): nunca vão em motivo, nota ou estrutura.
  const semAspas = (s) => String(s ?? '').replace(/"/g, "'");

  // ── Estado derivado ─────────────────────────────────────────────────────────
  const stValid = (a) => (a.validacao && a.validacao.status) || 'pendente';
  const concl = (p) => (Array.isArray(p.concluidos) ? p.concluidos : []);
  const prio = (p) => (Array.isArray(p.prioridade) ? p.prioridade : []);
  const entregue = (p, a) => concl(p).includes(a.id);
  const filaAberta = (p) => prio(p).filter((id) => !concl(p).includes(id));
  const camada1Pronta = (p) => !!(p.camada1Checks && p.camada1Checks['0'] && p.camada1Checks['1']);
  const podeEditar = (ctx) => ctx.podeEditar && ctx.trilha === 'waipe';
  const perguntasDe = (estrutura) => PERGUNTAS.filter((q) => q.gatilho(estrutura || {}));
  const feitos = (obj, n) => { let c = 0; for (let i = 0; i < n; i++) if (obj && obj[i]) c++; return c; };
  const progresso = (a) => ({
    construcao: [feitos(a.buildChecks, PASSOS.construcao.length), PASSOS.construcao.length],
    testes: [feitos(a.testChecks, PASSOS.testes.length), PASSOS.testes.length],
    entrega: [feitos(a.entregaChecks, PASSOS.entrega.length), PASSOS.entrega.length],
  });
  const nomeCurto = (n) => String(n || '').split(' & ')[0].split(' (')[0];

  function statusAgente(ctx, a) {
    const p = ctx.projeto, v = a.validacao || { status: 'pendente', motivo: '' };
    if (entregue(p, a)) return { chave: 'entregue', cls: 'verde', rot: '✅ Entregue' + (a.dueDate ? ' em ' + u.dataBr(a.dueDate) : '') };
    if (p.agenteAtualId === a.id) return { chave: 'atual', cls: 'azul', rot: p.etapaAtual === 'testes' ? '🧪 Em testes' : (p.etapaAtual === 'entrega' ? '🚀 Em entrega' : '🛠️ Em construção') };
    if (v.status === 'validado') { const pos = filaAberta(p).indexOf(a.id); return { chave: 'fila', cls: 'azul', rot: '☑️ Validado' + (pos >= 0 ? ' — ' + (pos + 1) + 'º na fila' : '') }; }
    if (v.status === 'adiado') return { chave: 'adiado', cls: 'amarelo', rot: '⏸️ Adiado' + (v.motivo ? ' — ' + v.motivo : '') };
    if (v.status === 'cancelado') return { chave: 'cancelado', cls: 'vermelho', rot: '🚫 Cancelado' + (v.motivo ? ' — ' + v.motivo : '') };
    return { chave: 'pendente', cls: '', rot: '🔎 A validar' };
  }

  function ordenar(ctx) {
    const p = ctx.projeto, fila = prio(p);
    const peso = (a) => {
      if (entregue(p, a)) return 4;
      const s = stValid(a);
      if (p.agenteAtualId === a.id) return 0;
      if (s === 'validado') return 1;
      if (s === 'pendente') return 2;
      if (s === 'adiado') return 3;
      return 5;
    };
    return ctx.agentes.slice().sort((x, y) => (peso(x) - peso(y)) || ((fila.indexOf(x.id) + 1 || 99) - (fila.indexOf(y.id) + 1 || 99)) || x.nome.localeCompare(y.nome, 'pt-BR'));
  }

  // Quem assume o lugar de "agente atual" quando o atual sai da fila (desfazer, cancelar, entregar).
  const proximoDaFila = (p, excluirId, concluidosExtra) => prio(p).find((id) => id !== excluirId && !concl(p).includes(id) && !(concluidosExtra || []).includes(id)) || null;

  // ── Persistência ────────────────────────────────────────────────────────────
  async function salvarAgente(a, patch, msg) {
    try { await u.apiPost('atualizar-agente', { taskId: a.id, ...patch }); return true; }
    catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e) || msg || 'Não deu para salvar este agente.', true); return false; }
  }
  async function salvarProjeto(ctx, patch) {
    try { await ctx.salvarProjeto(patch); return true; }
    catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e) || 'Não deu para salvar o projeto.', true); return false; }
  }

  function pedirMotivo({ titulo, texto, rotuloOk, classeOk }) {
    return new Promise((resolve) => {
      const m = HP.modal({
        titulo,
        corpo: '<div class="hp-campo"><label>' + esc(texto) + '</label><textarea class="hp-ta" id="ag-motivo" maxlength="300" placeholder="Motivo (opcional)"></textarea></div><div class="hp-dica">Não use aspas no texto.</div>',
        botoes: [
          { texto: 'Voltar', aoClicar: ({ fechar }) => { fechar(); resolve(null); } },
          { texto: rotuloOk, classe: classeOk || 'prim', aoClicar: ({ el, fechar }) => { const v = el.querySelector('#ag-motivo').value.trim(); fechar(); resolve(semAspas(v)); } },
        ],
      });
      const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { obs.disconnect(); resolve(null); } });
      obs.observe(document.body, { childList: true });
      setTimeout(() => { const t = m.el.querySelector('#ag-motivo'); if (t) t.focus(); }, 30);
    });
  }

  // ── Ações de pipeline (projeto + agente) ────────────────────────────────────
  async function trocarEtapa(ctx, etapa) {
    const p = ctx.projeto;
    if (etapa === p.etapaAtual) return;
    if (etapa !== 'escopo' && !camada1Pronta(p) && !u.confirmar('A Camada 1 (Núcleo e usuários liberados) ainda não foi concluída. Seguir mesmo assim?')) return;
    const patch = { etapaAtual: etapa };
    if (ETAPAS_DO_AGENTE.includes(etapa)) {
      if (!prio(p).length) { u.toast('Valide ao menos um agente no Alinhamento antes de seguir para ' + ETAPAS.find((e) => e.id === etapa).label + '.', true); return; }
      const aberta = filaAberta(p);
      if (!(p.agenteAtualId && aberta.includes(p.agenteAtualId)) && aberta.length) patch.agenteAtualId = aberta[0];
    }
    if (await salvarProjeto(ctx, patch)) await ctx.recarregar({ aba: true });
  }

  // Faz de `a` o agente atual do projeto e leva o projeto para `etapa` (pede confirmação se tirar o lugar de outro).
  async function irParaEtapaDoAgente(ctx, a, etapa) {
    const p = ctx.projeto;
    const outro = p.agenteAtualId && p.agenteAtualId !== a.id ? ctx.agentes.find((x) => x.id === p.agenteAtualId) : null;
    if (outro && !entregue(p, outro) && !u.confirmar('O agente atual do projeto é «' + outro.nome + '». Passar «' + a.nome + '» a ser o agente atual?')) return false;
    return salvarProjeto(ctx, { etapaAtual: etapa, agenteAtualId: a.id });
  }

  async function validar(ctx, a) {
    const p = ctx.projeto;
    if (!u.confirmar('Marcar «' + a.nome + '» como validado com o cliente? Ele entra na fila de construção.')) return;
    if (!(await salvarAgente(a, { validacao: { status: 'validado', motivo: '' } }))) return;
    const novaPrio = prio(p).includes(a.id) ? prio(p) : prio(p).concat(a.id);
    if (!(await salvarProjeto(ctx, { prioridade: novaPrio }))) return;
    u.toast('Agente validado e na fila de construção.');
    await ctx.recarregar({ aba: true });
  }

  async function adiar(ctx, a) {
    const motivo = await pedirMotivo({ titulo: 'Adiar agente', texto: 'Motivo de adiar «' + a.nome + '»:', rotuloOk: 'Adiar' });
    if (motivo === null) return;
    if (!(await salvarAgente(a, { validacao: { status: 'adiado', motivo } }))) return;
    await ctx.recarregar({ aba: true });
  }

  // Tira o agente da fila (cancelar/desfazer) e, se era o atual, passa a vez para o próximo.
  async function sairDaFila(ctx, a, novaValidacao) {
    const p = ctx.projeto;
    if (!(await salvarAgente(a, { validacao: novaValidacao }))) return false;
    const novaPrio = prio(p).filter((id) => id !== a.id);
    const patch = { prioridade: novaPrio };
    if (p.agenteAtualId === a.id) patch.agenteAtualId = proximoDaFila({ prioridade: novaPrio, concluidos: concl(p) }, a.id);
    if (!(await salvarProjeto(ctx, patch))) return false;
    await ctx.recarregar({ aba: true });
    return true;
  }
  async function cancelar(ctx, a) {
    if (!u.confirmar('Cancelar «' + a.nome + '»? Ele sai da fila de priorização, mas continua visível no painel.')) return;
    const motivo = await pedirMotivo({ titulo: 'Cancelar agente', texto: 'Motivo de cancelar «' + a.nome + '»:', rotuloOk: 'Cancelar agente', classeOk: 'prim' });
    if (motivo === null) return;
    await sairDaFila(ctx, a, { status: 'cancelado', motivo });
  }
  async function desfazerValidacao(ctx, a) {
    if (!u.confirmar('Desfazer a validação de «' + a.nome + '»? Ele volta para pendente e sai da fila de construção.')) return;
    await sairDaFila(ctx, a, { status: 'pendente', motivo: '' });
  }

  async function entregar(ctx, a) {
    const p = ctx.projeto;
    if (!u.confirmar('Marcar «' + a.nome + '» como entregue?')) return;
    if (!(await salvarAgente(a, { status: 'concluído', dueDate: u.isoDia(Date.now()) }))) return;
    const novosConcl = Array.from(new Set(concl(p).concat(a.id)));
    const patch = { concluidos: novosConcl };
    let proximo = null;
    if (p.agenteAtualId === a.id || !p.agenteAtualId) {
      proximo = proximoDaFila({ prioridade: prio(p), concluidos: novosConcl }, a.id);
      patch.agenteAtualId = proximo;
      if (proximo) patch.etapaAtual = 'construcao';
    }
    if (!(await salvarProjeto(ctx, patch))) return;
    const prox = proximo && ctx.agentes.find((x) => x.id === proximo);
    u.toast(prox ? 'Agente entregue! Próximo da fila: ' + prox.nome : 'Agente entregue!' + (filaAberta({ prioridade: prio(p), concluidos: novosConcl }).length ? '' : ' A fila validada foi concluída; volte ao Alinhamento para validar o próximo.'));
    await ctx.recarregar({ aba: true });
  }

  async function reabrirEntrega(ctx, a) {
    const p = ctx.projeto;
    if (!u.confirmar('Reabrir a entrega de «' + a.nome + '»? Ele volta a contar como em andamento.')) return;
    if (!(await salvarAgente(a, { status: 'in progress', dueDate: null }))) return;
    const patch = { concluidos: concl(p).filter((id) => id !== a.id) };
    if (!p.agenteAtualId) { patch.agenteAtualId = a.id; patch.etapaAtual = 'entrega'; }
    if (!(await salvarProjeto(ctx, patch))) return;
    await ctx.recarregar({ aba: true });
  }

  // ── Fluxo (JSON do Flow) por agente: uma versão = um comentário [[FLOW]] na task do agente ───────────
  function metaComentario(bruto) {
    let t = String(bruto || ''), pin = false, destaque = false, mudou = true;
    while (mudou) {
      mudou = false;
      if (t.startsWith('[[PIN]]')) { pin = true; t = t.slice(7); mudou = true; }
      if (t.startsWith('[[DESTAQUE]]')) { destaque = true; t = t.slice(12); mudou = true; }
    }
    return { pin, destaque, texto: t };
  }
  const jsonValido = (t) => { try { JSON.parse(t); return true; } catch (_) { return false; } };
  function versoesFluxoDe(comentarios) {
    const fluxos = (comentarios || []).filter((c) => metaComentario(c.texto).texto.startsWith(FLOW_MARCADOR))
      .map((c) => ({ id: c.id, autor: c.autor, data: Number(c.data) || 0, json: metaComentario(c.texto).texto.slice(FLOW_MARCADOR.length) }));
    fluxos.sort((x, y) => x.data - y.data);
    fluxos.forEach((f, i) => { f.versao = i + 1; });
    return fluxos;
  }

  async function abrirFluxo(ctx, a, aposMudar) {
    const edita = podeEditar(ctx);
    const m = HP.modal({ titulo: '📐 Fluxo — ' + a.nome, largura: 780, corpo: '<div id="ag-fx"><div class="hp-carregando">Carregando…</div></div>' });
    const raiz = m.el.querySelector('#ag-fx');
    let alvoId = null;

    async function carregar() {
      let lista;
      try { lista = (await u.apiGet('listar-comentarios', { taskId: a.id })).comentarios || []; }
      catch (e) { if (e.message !== 'sessao') raiz.innerHTML = '<div class="hp-erro">Não deu para carregar os fluxos deste agente.</div>'; return; }
      desenhar(versoesFluxoDe(lista));
    }

    function desenhar(versoes) {
      const proxima = versoes.length + 1;
      raiz.innerHTML =
        '<div class="hp-dica" style="margin-bottom:10px">Cole o JSON exportado do Flow. Cada save vira uma versão (V1, V2…); dá para atualizar uma versão já salva ou guardar uma nova.</div>'
        + (versoes.length ? versoes.slice().reverse().map((v) =>
          '<div class="ag-fx-v"><div class="corpo"><b>V' + v.versao + '</b>' + (v.versao === versoes.length ? ' <span class="selo azul">atual</span>' : '') + ' '
          + (jsonValido(v.json) ? '<span class="selo verde">JSON válido</span>' : '<span class="selo amarelo">⚠ JSON incompleto ou inválido</span>')
          + '<br><span class="ag-meta">' + esc(v.autor) + ' · ' + u.dataHoraCompleta(v.data) + ' · ' + v.json.length.toLocaleString('pt-BR') + ' caracteres</span></div>'
          + '<button class="btn peq sec" type="button" data-fx-copiar="' + esc(v.id) + '">Copiar JSON</button>'
          + (edita ? '<button class="btn peq sec" type="button" data-fx-editar="' + esc(v.id) + '">Editar esta versão</button>' : '') + '</div>').join('')
          : '<div class="hp-vazio">Nenhum fluxo salvo ainda para este agente.</div>')
        + (edita
          ? '<div class="ag-rot" id="ag-fx-rotulo">JSON do fluxo</div><textarea class="hp-ta ag-json" id="ag-fx-texto" rows="9" placeholder="Cole aqui o JSON exportado do Flow…"></textarea>'
            + '<div class="hp-dica" id="ag-fx-contador" style="margin-top:4px">0 / ' + FLOW_MAX_CHARS.toLocaleString('pt-BR') + ' caracteres</div><div class="hp-erro" id="ag-fx-erro" style="display:none;margin-top:6px"></div>'
            + '<div class="hp-acoes" style="margin-top:10px"><button class="btn sec" type="button" id="ag-fx-nova">' + (versoes.length ? 'Salvar como V' + proxima + ' (nova versão)' : 'Salvar fluxo (V1)') + '</button>'
            + '<button class="btn sec" type="button" id="ag-fx-atualizar" style="display:none"></button></div>'
          : '<div class="hp-dica" style="margin-top:12px">Você pode copiar o JSON, mas não salvar fluxos neste projeto.</div>');

      raiz.querySelectorAll('[data-fx-copiar]').forEach((b) => {
        b.onclick = async () => {
          const v = versoes.find((x) => String(x.id) === b.dataset.fxCopiar); if (!v) return;
          u.toast((await u.copiar(v.json)) ? 'JSON da V' + v.versao + ' copiado.' : 'Não deu para copiar.', false);
        };
      });
      if (!edita) return;
      const ta = raiz.querySelector('#ag-fx-texto'), contador = raiz.querySelector('#ag-fx-contador'), erroEl = raiz.querySelector('#ag-fx-erro');
      const btnNova = raiz.querySelector('#ag-fx-nova'), btnAtualizar = raiz.querySelector('#ag-fx-atualizar');
      const mostrarErro = (msg) => { erroEl.textContent = msg; erroEl.style.display = msg ? 'block' : 'none'; };
      const contar = () => { const n = ta.value.trim().length; contador.textContent = n.toLocaleString('pt-BR') + ' / ' + FLOW_MAX_CHARS.toLocaleString('pt-BR') + ' caracteres'; contador.style.color = n > FLOW_MAX_CHARS ? 'var(--red)' : ''; };
      ta.oninput = contar;
      raiz.querySelectorAll('[data-fx-editar]').forEach((b) => {
        b.onclick = () => {
          const v = versoes.find((x) => String(x.id) === b.dataset.fxEditar); if (!v) return;
          alvoId = v.id; ta.value = v.json; contar(); mostrarErro('');
          raiz.querySelector('#ag-fx-rotulo').textContent = 'Editando a V' + v.versao + ' — Atualizar substitui esta versão; Salvar como V' + proxima + ' guarda uma nova e mantém a antiga';
          btnAtualizar.textContent = 'Atualizar V' + v.versao; btnAtualizar.style.display = 'inline-flex';
          ta.focus(); ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
      });
      const textoParaSalvar = () => {
        mostrarErro('');
        const t = ta.value.trim();
        if (!t) { mostrarErro('Cole o JSON do fluxo antes de salvar.'); return null; }
        if (t.length > FLOW_MAX_CHARS) { mostrarErro('Fluxo grande demais (' + t.length.toLocaleString('pt-BR') + ' caracteres; o máximo é ' + FLOW_MAX_CHARS.toLocaleString('pt-BR') + ').'); return null; }
        if (!jsonValido(t) && !u.confirmar('Este texto não é um JSON válido (pode estar incompleto). Salvar mesmo assim?')) return null;
        return t;
      };
      const rodar = async (btn, ocupado, fn, msgOk) => {
        const rotulo = btn.textContent; btn.disabled = true; btn.textContent = ocupado;
        try { await fn(); u.toast(msgOk); alvoId = null; if (aposMudar) aposMudar(); await carregar(); }
        catch (e) { if (e.message !== 'sessao') mostrarErro(u.erro(e)); btn.disabled = false; btn.textContent = rotulo; }
      };
      btnNova.onclick = () => { const t = textoParaSalvar(); if (t !== null) rodar(btnNova, 'Salvando…', () => u.apiPost('comentar-implantacao', { taskId: a.id, texto: FLOW_MARCADOR + t }), 'Fluxo salvo como V' + proxima + '.'); };
      btnAtualizar.onclick = () => { if (!alvoId) return; const t = textoParaSalvar(); if (t !== null) rodar(btnAtualizar, 'Atualizando…', () => u.apiPost('atualizar-fluxo-implantacao', { taskId: a.id, comentarioId: alvoId, texto: t }), 'Fluxo atualizado.'); };
    }
    carregar();
  }

  // ── Comentários do agente ───────────────────────────────────────────────────
  function abrirImagem(url) { HP.modal({ titulo: 'Imagem anexada', largura: 960, corpo: '<img src="' + esc(url) + '" alt="imagem anexada" style="max-width:100%;border-radius:8px">' }); }

  async function renderComentarios(box, ctx, a, aoCarregar) {
    const nivel = ctx.session && ctx.session.nivel;
    const podeComentar = !!nivel && nivel !== 'consulta' && nivel !== 'vendedor';
    const titulo = '<h3>💬 Comentários deste agente</h3>';
    box.innerHTML = '<div class="hp-card">' + titulo + '<div class="hp-carregando">Carregando…</div></div>';
    let lista;
    try { lista = (await u.apiGet('listar-comentarios', { taskId: a.id })).comentarios || []; }
    catch (e) { if (e.message !== 'sessao') box.innerHTML = '<div class="hp-card">' + titulo + '<div class="hp-erro">Não deu para carregar os comentários.</div></div>'; return; }
    const versoes = versoesFluxoDe(lista);
    const versaoDe = {}; versoes.forEach((f) => { versaoDe[f.id] = f.versao; });
    if (aoCarregar) aoCarregar(versoes);
    const fixados = lista.filter((c) => metaComentario(c.texto).pin), demais = lista.filter((c) => !metaComentario(c.texto).pin);

    const itemHtml = (c) => {
      const meta = metaComentario(c.texto);
      const botoes = (nivel && nivel !== 'consulta' && nivel !== 'vendedor'
        ? '<button type="button" class="ag-mini' + (meta.pin ? ' on' : '') + '" data-fixar="' + esc(c.id) + '" data-atual="' + (meta.pin ? 1 : 0) + '" title="' + (meta.pin ? 'Desafixar' : 'Fixar no topo') + '">📌</button>'
          + '<button type="button" class="ag-mini' + (meta.destaque ? ' on' : '') + '" data-destacar="' + esc(c.id) + '" data-atual="' + (meta.destaque ? 1 : 0) + '" title="' + (meta.destaque ? 'Remover destaque' : 'Destacar') + '">🖍️</button>' : '')
        + (ctx.ehGestao ? '<button type="button" class="ag-mini" data-excluir="' + esc(c.id) + '" title="Excluir (Gestão)" style="color:var(--red)">✕</button>' : '');
      const cab = '<div class="cab">' + (meta.pin ? '<span class="selo azul">📌 Fixado</span>' : '');
      if (meta.texto.startsWith(FLOW_MARCADOR)) {
        const json = meta.texto.slice(FLOW_MARCADOR.length);
        return '<div class="ag-coment' + (meta.destaque ? ' destaque' : '') + '">' + cab + '📐 <b>Fluxo salvo V' + (versaoDe[c.id] || '') + '</b>' + (jsonValido(json) ? '' : ' <span class="selo amarelo">⚠ incompleto</span>')
          + ' — ' + esc(c.autor) + ' · ' + u.dataHoraCompleta(c.data) + ' <button type="button" class="ag-mini" data-copiar-fluxo="' + esc(c.id) + '">Copiar JSON</button>' + botoes + '</div></div>';
      }
      const img = RE_URL_IMAGEM.exec(meta.texto || '');
      const semImg = img ? (meta.texto.slice(0, img.index) + meta.texto.slice(img.index + img[0].length)).trim() : meta.texto;
      return '<div class="ag-coment' + (meta.destaque ? ' destaque' : '') + '">' + cab + '<b>' + esc(c.autor) + '</b> · ' + u.dataHoraCompleta(c.data) + botoes + '</div>'
        + (semImg ? '<div>' + u.md(semImg) + '</div>' : '') + (img ? '<img src="' + esc(img[0]) + '" data-img="' + esc(img[0]) + '" alt="print anexado">' : '') + '</div>';
    };

    box.innerHTML = '<div class="hp-card">' + titulo
      + (podeComentar
        ? '<textarea class="hp-ta" id="ag-novo" rows="3" placeholder="Escreva um comentário (o seu nome fica registrado)…"></textarea>'
          + '<div class="hp-linha" style="justify-content:space-between;margin-top:6px"><span class="hp-dica">Enter comenta · Shift+Enter pula linha · Ctrl+V cola um print</span><button class="btn peq prim" type="button" id="ag-comentar">Comentar</button></div><div id="ag-previa" style="margin-top:8px"></div>'
        : '')
      + '<div style="margin-top:10px">' + (!lista.length ? '<div class="hp-vazio">Nenhum comentário ainda.</div>'
        : (fixados.length ? fixados.map(itemHtml).join('') + '<div style="border-top:1px solid var(--border);margin:6px 0"></div>' : '') + demais.map(itemHtml).join('')) + '</div></div>';

    box.querySelectorAll('[data-copiar-fluxo]').forEach((b) => {
      b.onclick = async () => { const v = versoes.find((x) => String(x.id) === b.dataset.copiarFluxo); if (v) u.toast((await u.copiar(v.json)) ? 'JSON da V' + v.versao + ' copiado.' : 'Não deu para copiar.', false); };
    });
    box.querySelectorAll('[data-img]').forEach((i) => { i.onclick = () => abrirImagem(i.dataset.img); });
    const recarregarLista = () => renderComentarios(box, ctx, a, aoCarregar);
    const acao = (seletor, nome, campo) => box.querySelectorAll(seletor).forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        try { await u.apiPost('marcar-comentario-implantacao', { taskId: a.id, comentarioId: b.dataset[nome], [campo]: b.dataset.atual !== '1' }); await recarregarLista(); }
        catch (e) { b.disabled = false; if (e.message !== 'sessao') u.toast(u.erro(e), true); }
      };
    });
    acao('[data-fixar]', 'fixar', 'pin'); acao('[data-destacar]', 'destacar', 'destaque');
    box.querySelectorAll('[data-excluir]').forEach((b) => {
      b.onclick = async () => {
        if (!u.confirmar('Excluir este comentário? Não tem como desfazer.')) return;
        b.disabled = true;
        try { await u.apiPost('excluir-comentario-implantacao', { taskId: a.id, comentarioId: b.dataset.excluir }); await recarregarLista(); }
        catch (e) { b.disabled = false; if (e.message !== 'sessao') u.toast(u.erro(e), true); }
      };
    });
    if (!podeComentar) return;
    const ta = box.querySelector('#ag-novo'), btn = box.querySelector('#ag-comentar'), previa = box.querySelector('#ag-previa');
    let imagem = null;
    const mostrarPrevia = () => {
      previa.innerHTML = imagem ? '<span class="selo"><img src="' + imagem.previewUrl + '" alt="" style="height:34px;border-radius:5px"> print pronto <button type="button" class="ag-mini" id="ag-sem-print">✕</button></span>' : '';
      const x = previa.querySelector('#ag-sem-print'); if (x) x.onclick = () => { imagem = null; mostrarPrevia(); };
    };
    ta.onpaste = async (ev) => {
      const itens = (ev.clipboardData && ev.clipboardData.items) || [];
      const it = Array.from(itens).find((i) => i.type && i.type.startsWith('image/'));
      if (!it) return;
      ev.preventDefault();
      const arq = it.getAsFile(); if (!arq) return;
      if (arq.size > 4 * 1024 * 1024) { u.toast('Print maior que 4 MB — não deu para colar.', true); return; }
      try { const f = await u.lerArquivo(arq); imagem = { nomeArquivo: 'print.png', mimeType: f.mimeType, base64: f.base64, previewUrl: 'data:' + f.mimeType + ';base64,' + f.base64 }; mostrarPrevia(); }
      catch (_) { u.toast('Não deu para colar o print.', true); }
    };
    ta.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey) { ev.preventDefault(); btn.click(); } };
    btn.onclick = async () => {
      const texto = ta.value.trim();
      if (!texto && !imagem) return;
      const corpo = { taskId: a.id, texto };
      if (imagem) corpo.imagem = { nomeArquivo: imagem.nomeArquivo, mimeType: imagem.mimeType, base64: imagem.base64 };
      btn.disabled = true;
      try { await u.apiPost('comentar-implantacao', corpo); await recarregarLista(); }
      catch (e) { btn.disabled = false; if (e.message !== 'sessao') u.toast(u.erro(e) || 'Não deu para comentar.', true); }
    };
  }

  // ── Tela 1: visão geral dos agentes ─────────────────────────────────────────
  const avisoSomenteLeitura = (ctx) => {
    if (ctx.trilha === 'padrao') {
      return '<div class="hp-aviso">🔗 <b>Acompanhado por outro ISM.</b> Estes agentes são tocados na trilha <b>Waipe e Deploy</b>; aqui você só acompanha o andamento. Os comentários seguem liberados. '
        + '<a href="?trilha=waipe#projeto=' + encodeURIComponent(ctx.id) + '" target="_blank" rel="noopener">Abrir na aba Waipe e Deploy ↗</a></div>';
    }
    return ctx.podeEditar ? '' : '<div class="hp-aviso">👁️ <b>Somente visualização.</b> Você acompanha os agentes e pode comentar; só quem é responsável pelo projeto altera o fluxo.</div>';
  };

  function renderLista(el, ctx) {
    const p = ctx.projeto, edita = podeEditar(ctx), ags = ordenar(ctx);
    const total = ags.length;
    const nEnt = ags.filter((a) => entregue(p, a)).length;
    const nFila = ags.filter((a) => stValid(a) === 'validado' && !entregue(p, a)).length;
    const nVal = ags.filter((a) => ['pendente', 'adiado'].includes(stValid(a))).length;
    const nCanc = ags.filter((a) => stValid(a) === 'cancelado').length;
    const etapaIdx = ETAPAS.findIndex((e) => e.id === p.etapaAtual);
    const etapa = ETAPAS[etapaIdx];

    el.innerHTML = avisoSomenteLeitura(ctx)
      + '<div class="hp-grid2"><div id="ag-esq"></div><div id="ag-dir"></div></div>';
    const esq = el.querySelector('#ag-esq'), dir = el.querySelector('#ag-dir');

    esq.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>Painel de agentes <span class="dica">' + u.plural(total, 'agente', 'agentes') + ' · ' + nEnt + ' entregues · ' + nFila + ' na fila · ' + nVal + ' a validar' + (nCanc ? ' · ' + nCanc + ' cancelados' : '') + '</span></h3>'
      + (edita ? '<div class="hp-acoes" style="margin-bottom:10px"><button class="btn peq prim" type="button" id="ag-add">+ Adicionar agente</button></div>' : '')
      + (total ? '' : '<div class="hp-vazio">Nenhum agente definido ainda. Quando definir com o cliente, use «+ Adicionar agente».</div>')
      + '<div class="ag-grid">' + ags.map((a) => {
        const s = statusAgente(ctx, a), e = a.estrutura || {}, pg = progresso(a);
        const mostra = stValid(a) === 'validado' || entregue(p, a);
        const barra = (n) => '<div class="ag-barra"><i style="width:' + Math.round((n[0] / n[1]) * 100) + '%"></i></div>';
        return '<div class="ag-card' + (p.agenteAtualId === a.id && !entregue(p, a) ? ' atual' : '') + (['cancelado', 'entregue'].includes(s.chave) ? ' fim' : '') + '" data-abrir="' + esc(a.id) + '" tabindex="0" role="button">'
          + '<h4>' + esc(a.nome) + '</h4>'
          + '<div class="ag-meta">' + esc(e.frente || '') + (e.canal ? ' · ' + esc(e.canal) : '') + '</div>'
          + '<div><span class="selo ' + s.cls + '">' + esc(s.rot) + '</span></div>'
          + (mostra ? '<div class="ag-prog"><span>Construção</span>' + barra(pg.construcao) + '<span>' + pg.construcao[0] + '/' + pg.construcao[1] + '</span>'
            + '<span>Testes</span>' + barra(pg.testes) + '<span>' + pg.testes[0] + '/' + pg.testes[1] + '</span>'
            + '<span>Entrega</span>' + barra(pg.entrega) + '<span>' + pg.entrega[0] + '/' + pg.entrega[1] + '</span></div>' : '')
          + (a.ism && a.ism.length ? '<div class="ag-meta">ISM: ' + esc(a.ism.join(', ')) + '</div>' : '')
          + '<div class="hp-acoes"><button class="btn peq prim" type="button" data-abrir="' + esc(a.id) + '">Abrir</button><button class="btn peq sec" type="button" data-fluxo="' + esc(a.id) + '" title="Salvar, atualizar ou copiar o JSON do fluxo deste agente">📐 Fluxo</button></div></div>';
      }).join('') + '</div></div>');

    dir.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>Etapa do projeto <span class="dica">' + (edita ? 'clique para mudar' : '') + '</span></h3><div class="ag-etapas">'
      + ETAPAS.map((e, i) => '<button type="button" class="ag-etapa' + (i < etapaIdx ? ' feita' : '') + (i === etapaIdx ? ' atual' : '') + '" data-etapa="' + e.id + '" ' + (edita ? '' : 'disabled') + '>' + (i < etapaIdx ? '✓' : e.icone) + ' ' + (i + 1) + '. ' + esc(e.label) + '</button>').join('')
      + '</div><div class="hp-dica" style="margin-top:10px">' + (etapa ? esc(etapa.ajuda) : 'Proposta ainda não fechada: o fluxo começa quando o fechamento for confirmado.') + '</div></div>'
      + '<div class="hp-card"><h3>Camada 1 — Ativação do Waipe ' + (camada1Pronta(p) ? '<span class="selo verde">pronta</span>' : '<span class="selo amarelo">pendente</span>') + '</h3>'
      + '<div class="hp-dica" style="margin-bottom:8px">Pré-requisito antes do Alinhamento: só depois disso o time começa a validar os agentes com o cliente.</div>'
      + ['Adicionar o serviço Waipe no Núcleo', 'Liberar os usuários'].map((t, i) => '<label class="ag-check' + (p.camada1Checks && p.camada1Checks[i] ? ' feito' : '') + '"><input type="checkbox" data-camada="' + i + '" ' + (p.camada1Checks && p.camada1Checks[i] ? 'checked' : '') + ' ' + (edita ? '' : 'disabled') + '><span>' + esc(t) + '</span></label>').join('')
      + '</div>');

    el.querySelectorAll('[data-abrir]').forEach((b) => {
      b.onclick = (ev) => { ev.stopPropagation(); ctx.irParaAba('agentes', { agenteId: b.dataset.abrir }); };
      b.onkeydown = (ev) => { if (ev.key === 'Enter' && b.classList.contains('ag-card')) ctx.irParaAba('agentes', { agenteId: b.dataset.abrir }); };
    });
    el.querySelectorAll('[data-fluxo]').forEach((b) => {
      b.onclick = (ev) => { ev.stopPropagation(); const a = ags.find((x) => x.id === b.dataset.fluxo); if (a) abrirFluxo(ctx, a); };
    });
    el.querySelectorAll('[data-etapa]').forEach((b) => { b.onclick = () => trocarEtapa(ctx, b.dataset.etapa); });
    const addAg = el.querySelector('#ag-add'); if (addAg) addAg.onclick = () => abrirModalAdicionar(ctx);
    el.querySelectorAll('[data-camada]').forEach((cb) => {
      cb.onchange = async () => {
        const novo = Object.assign({}, p.camada1Checks, { [cb.dataset.camada]: cb.checked });
        if (await salvarProjeto(ctx, { camada1Checks: novo })) await ctx.recarregar({ aba: true });
        else cb.checked = !cb.checked;
      };
    });
  }

  // ── Tela 2: um agente ───────────────────────────────────────────────────────
  const subLembrada = new Map(); // projeto:agente → última sub-aba aberta (sobrevive ao recarregar)
  function subPadrao(ctx, a) {
    const p = ctx.projeto;
    if (entregue(p, a)) return 'entrega';
    if (stValid(a) !== 'validado') return 'alinhamento';
    if (p.agenteAtualId === a.id && ETAPAS_DO_AGENTE.includes(p.etapaAtual)) return p.etapaAtual;
    return 'construcao';
  }

  function renderAgente(el, ctx, a, params) {
    const p = ctx.projeto, edita = podeEditar(ctx), chave = ctx.id + ':' + a.id;
    let sub = SUBS.some((s) => s.id === params.sub) ? params.sub : (subLembrada.get(chave) || subPadrao(ctx, a));
    const dis = edita ? '' : 'disabled';
    const status = () => statusAgente(ctx, a);

    el.innerHTML = avisoSomenteLeitura(ctx)
      + '<div class="ag-topo"><button class="btn peq sec" type="button" id="ag-voltar">← Todos os agentes</button><h3>' + esc(a.nome) + '</h3><span id="ag-status"></span></div>'
      + '<div class="hp-grid2"><div><div class="ag-subs" id="ag-subs"></div><div id="ag-conteudo"></div><div id="ag-coment"></div></div><div id="ag-lateral"></div></div>';
    el.querySelector('#ag-voltar').onclick = () => ctx.irParaAba('agentes', {});

    const desenharStatus = () => { const s = status(); el.querySelector('#ag-status').innerHTML = '<span class="selo ' + s.cls + '">' + esc(s.rot) + '</span>' + (p.agenteAtualId === a.id && !entregue(p, a) ? ' <span class="selo roxo">⭐ Agente atual do projeto</span>' : ''); };

    function desenharSubs() {
      const pg = progresso(a);
      el.querySelector('#ag-subs').innerHTML = SUBS.map((s) => '<button type="button" class="ag-sub' + (s.id === sub ? ' ativa' : '') + '" data-sub="' + s.id + '">' + s.rotulo
        + (pg[s.id] ? '<small>' + pg[s.id][0] + '/' + pg[s.id][1] + '</small>' : '') + '</button>').join('');
      el.querySelectorAll('[data-sub]').forEach((b) => { b.onclick = () => { sub = b.dataset.sub; subLembrada.set(chave, sub); desenharSubs(); desenharConteudo(); }; });
    }

    // Aviso de "este agente ainda não está na vez" nas etapas de construção/testes/entrega.
    function bannerDaVez() {
      if (entregue(p, a)) return '<div class="hp-aviso">✅ Este agente já foi entregue' + (a.dueDate ? ' em <b>' + u.dataBr(a.dueDate) + '</b>' : '') + '. O checklist fica só para consulta.'
        + (edita ? ' <button class="btn peq" type="button" id="ag-reabrir">Reabrir entrega</button>' : '') + '</div>';
      if (stValid(a) !== 'validado') return '<div class="hp-aviso atencao">Este agente ainda não foi validado no <b>Alinhamento</b>. Valide-o com o cliente antes de construir.</div>';
      if (p.agenteAtualId !== a.id) {
        const outro = ctx.agentes.find((x) => x.id === p.agenteAtualId);
        const pos = filaAberta(p).indexOf(a.id) + 1;
        return '<div class="hp-aviso">Este agente está na <b>fila de construção</b>' + (pos ? ' (' + pos + 'º)' : '') + '.' + (outro && !entregue(p, outro) ? ' O agente atual do projeto é <b>' + esc(outro.nome) + '</b>.' : ' Nenhum agente está em construção agora.')
          + (edita ? ' <button class="btn peq prim" type="button" id="ag-tornar-atual">Começar a construção deste agente →</button>' : '') + '</div>';
      }
      return '';
    }
    const podeMarcar = () => edita && stValid(a) === 'validado' && !entregue(p, a);

    function ligarBanner() {
      const r = el.querySelector('#ag-reabrir'); if (r) r.onclick = () => reabrirEntrega(ctx, a);
      const t = el.querySelector('#ag-tornar-atual');
      if (t) t.onclick = async () => { if (await irParaEtapaDoAgente(ctx, a, 'construcao')) { subLembrada.set(chave, 'construcao'); await ctx.recarregar({ aba: true }); } };
    }

    function checklistHtml(etapa, habilitado) {
      const checks = a[CAMPO_CHECKS[etapa]] || {};
      return PASSOS[etapa].map((t, i) => '<label class="ag-check' + (checks[i] ? ' feito' : '') + '"><input type="checkbox" data-chk="' + etapa + '" data-i="' + i + '" ' + (checks[i] ? 'checked' : '') + ' ' + (habilitado ? '' : 'disabled') + '><span>' + esc(t) + '</span></label>').join('');
    }
    function ligarChecks(raiz) {
      raiz.querySelectorAll('[data-chk]').forEach((cb) => {
        cb.onchange = async () => {
          const campo = CAMPO_CHECKS[cb.dataset.chk], marca = cb.closest('.ag-check');
          a[campo] = a[campo] || {}; a[campo][cb.dataset.i] = cb.checked; marca.classList.toggle('feito', cb.checked);
          if (!(await salvarAgente(a, { [campo]: a[campo] }, 'Não deu para salvar o progresso deste agente.'))) {
            a[campo][cb.dataset.i] = !cb.checked; cb.checked = !cb.checked; marca.classList.toggle('feito', cb.checked);
          }
          desenharSubs();
        };
      });
    }

    function estruturaResumo() {
      const e = a.estrutura || {}, entrega = e.entrega || [], sistemas = e.sistemas || [], prereq = e.prereq || [];
      return '<div class="hp-card"><h3>' + esc(a.nome) + (e.frente ? ' <span class="selo azul">' + esc(e.frente) + '</span>' : '') + '</h3><div class="hp-grid2" style="gap:14px"><div class="hp-kv" style="grid-template-columns:1fr">'
        + '<div><small>Público</small><b>' + esc(e.publico || '—') + '</b></div><div><small>Canal · Frequência</small><b>' + esc(e.canal || '—') + ' · ' + esc(e.frequencia || '—') + '</b></div>'
        + '<div><small>Sistemas envolvidos</small><b>' + esc(sistemas.join(', ') || '—') + '</b></div></div>'
        + '<div><div class="ag-rot" style="margin-top:0">O que entrega</div><ul class="ag-lista">' + (entrega.length ? entrega.map((x) => '<li>' + esc(x) + '</li>').join('') : '<li>—</li>') + '</ul></div></div>'
        + (prereq.length ? '<div class="ag-rot">Pré-requisitos específicos</div><ul class="ag-lista">' + prereq.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') + '</div>';
    }

    function painelAlinhamento(alvo) {
      const e = a.estrutura || {}, perguntas = perguntasDe(e), diag = a.diagnostico || {}, prereq = e.prereq || [];
      const v = a.validacao || { status: 'pendente', motivo: '' }, s = status();
      alvo.innerHTML =
        '<div class="hp-card"><h3>Estrutura do agente <span class="dica">Confirme e edite com o cliente — o que mudar aqui atualiza a estrutura do agente.</span></h3>'
        + '<div class="hp-form2">' + [['frente', 'Frente / área'], ['frequencia', 'Frequência'], ['canal', 'Canal'], ['publico', 'Público']].map(([k, r]) =>
          '<div class="hp-campo"><label>' + r + '</label><input class="hp-in" data-ed="' + k + '" maxlength="200" value="' + esc(e[k] || '') + '" ' + dis + '></div>').join('') + '</div>'
        + ((e.entrega || []).length ? '<div class="ag-rot" style="margin-top:0">O que entrega</div><ul class="ag-lista">' + e.entrega.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '')
        + ((e.sistemas || []).length ? '<div class="ag-rot">Sistemas envolvidos</div><div class="ag-meta" style="font-size:12.5px">' + esc(e.sistemas.join(', ')) + '</div>' : '')
        + '<div class="hp-dica" style="margin-top:8px">Não use aspas nos textos: elas são trocadas por apóstrofo ao salvar.</div></div>'
        + (perguntas.length ? '<div class="hp-card"><h3>Perguntas de viabilidade</h3>' + perguntas.map((q) => {
          const r = diag[q.id] || {};
          return '<div class="ag-pergunta"><div>' + esc(q.texto) + '</div><select class="hp-sel" data-diag="' + q.id + '" data-campo="resposta" ' + dis + '>'
            + [['', '—'], ['sim', 'Sim'], ['nao', 'Não'], ['andamento', 'Em andamento']].map(([val, rot]) => '<option value="' + val + '"' + ((r.resposta || '') === val ? ' selected' : '') + '>' + rot + '</option>').join('') + '</select>'
            + '<input class="hp-in" data-diag="' + q.id + '" data-campo="nota" maxlength="300" placeholder="Nota (opcional)" value="' + esc(r.nota || '') + '" ' + dis + '></div>';
        }).join('') + '</div>' : '')
        + (prereq.length ? '<div class="hp-card"><h3>Checklist — o que precisa ser solicitado</h3>' + prereq.map((t, i) => {
          const feito = !!(a.prereqChecks || {})[i];
          return '<label class="ag-check' + (feito ? ' feito' : '') + '"><input type="checkbox" data-prereq="' + i + '" ' + (feito ? 'checked' : '') + ' ' + dis + '><span>' + esc(t) + '</span></label>';
        }).join('') + '</div>' : '')
        + '<div class="hp-card"><h3>Validação com o cliente <span class="selo ' + s.cls + '">' + esc(s.rot) + '</span></h3>'
        + (v.motivo && ['adiado', 'cancelado'].includes(v.status) ? '<div class="hp-dica">Motivo: ' + esc(v.motivo) + '</div>' : '')
        + (!camada1Pronta(p) && v.status !== 'validado' ? '<div class="hp-aviso atencao" style="margin-top:8px">A Camada 1 (Núcleo e usuários) ainda está pendente. Conclua na visão geral antes de validar.</div>' : '')
        + (edita && !entregue(p, a) ? '<div class="ag-acoes">'
          + (v.status === 'validado' ? '<button class="btn sec" type="button" id="ag-desfazer">↩️ Desfazer validação</button>'
            : '<button class="btn sec" type="button" id="ag-adiar">Adiar</button>' + (v.status === 'cancelado' ? '' : '<button class="btn sec" type="button" id="ag-cancelar" style="color:var(--red)">Cancelar agente</button>') + '<button class="btn prim" type="button" id="ag-validar">✅ Validado</button>')
          + '</div>' : '') + '</div>';

      alvo.querySelectorAll('[data-ed]').forEach((inp) => {
        inp.onchange = async () => {
          const est = Object.assign({}, a.estrutura, { [inp.dataset.ed]: semAspas(inp.value) });
          est.nome = est.nome || a.nome; // o servidor descarta a estrutura sem nome
          inp.value = est[inp.dataset.ed];
          if (await salvarAgente(a, { estrutura: est })) { a.estrutura = est; u.toast('Estrutura atualizada.'); }
        };
      });
      alvo.querySelectorAll('[data-diag]').forEach((inp) => {
        inp.onchange = async () => {
          a.diagnostico = a.diagnostico || {};
          const d = a.diagnostico[inp.dataset.diag] = a.diagnostico[inp.dataset.diag] || { resposta: '', nota: '' };
          d[inp.dataset.campo] = inp.dataset.campo === 'nota' ? semAspas(inp.value) : inp.value;
          if (inp.dataset.campo === 'nota') inp.value = d.nota;
          await salvarAgente(a, { diagnostico: a.diagnostico });
        };
      });
      alvo.querySelectorAll('[data-prereq]').forEach((cb) => {
        cb.onchange = async () => {
          a.prereqChecks = a.prereqChecks || {}; a.prereqChecks[cb.dataset.prereq] = cb.checked; cb.closest('.ag-check').classList.toggle('feito', cb.checked);
          if (!(await salvarAgente(a, { prereqChecks: a.prereqChecks }))) { a.prereqChecks[cb.dataset.prereq] = !cb.checked; cb.checked = !cb.checked; cb.closest('.ag-check').classList.toggle('feito', cb.checked); }
        };
      });
      const liga = (id, fn) => { const b = alvo.querySelector(id); if (b) b.onclick = () => fn(ctx, a); };
      liga('#ag-validar', validar); liga('#ag-adiar', adiar); liga('#ag-cancelar', cancelar); liga('#ag-desfazer', desfazerValidacao);
    }

    function painelEtapa(alvo, etapa) {
      const habil = podeMarcar();
      let html = bannerDaVez();
      if (etapa === 'construcao') html += estruturaResumo();
      if (etapa === 'testes') html += '<div class="hp-dica" style="margin-bottom:8px">Público a validar: <b>' + esc((a.estrutura || {}).publico || '—') + '</b></div>';
      const pg = progresso(a)[etapa];
      html += '<div class="hp-card"><h3>' + (etapa === 'construcao' ? 'Por onde começar — checklist de construção' : (etapa === 'testes' ? 'Testes' : 'Entrega')) + ' <span class="dica">' + pg[0] + ' de ' + pg[1] + ' passos</span></h3>' + checklistHtml(etapa, habil) + '</div>';
      if (etapa === 'construcao') {
        html += '<div class="hp-card"><h3>📐 Fluxo do agente</h3><div class="hp-dica" style="margin-bottom:8px">Depois de montar no Flow (ou de mapear com o cliente no Miro), guarde aqui o JSON exportado. Cada save vira uma versão (V1, V2…) na task deste agente, e dá para atualizar uma versão já salva.</div>'
          + '<div class="hp-linha"><button class="btn sec" type="button" id="ag-abrir-fluxo">📐 ' + (edita ? 'Salvar / atualizar fluxo' : 'Ver fluxo') + '</button><span class="hp-dica" data-fx-resumo>…</span></div></div>';
      }
      if (edita && habil) {
        html += '<div class="ag-acoes">'
          + (etapa === 'testes' ? '<button class="btn sec" type="button" data-ir="construcao">← Voltar à Construção</button>' : '')
          + (etapa === 'entrega' ? '<button class="btn sec" type="button" data-ir="testes">← Voltar aos Testes</button>' : '')
          + (etapa === 'construcao' ? '<button class="btn prim" type="button" data-ir="testes">Agente construído, ir para Testes →</button>' : '')
          + (etapa === 'testes' ? '<button class="btn prim" type="button" data-ir="entrega">Testado e aprovado, ir para Entrega →</button>' : '')
          + (etapa === 'entrega' ? '<button class="btn prim" type="button" id="ag-entregar">🎉 Marcar «' + esc(nomeCurto(a.nome)) + '» como entregue</button>' : '') + '</div>';
      }
      alvo.innerHTML = html;
      ligarBanner(); ligarChecks(alvo);
      alvo.querySelectorAll('[data-ir]').forEach((b) => {
        b.onclick = async () => { if (await irParaEtapaDoAgente(ctx, a, b.dataset.ir)) { subLembrada.set(chave, b.dataset.ir); await ctx.recarregar({ aba: true }); } };
      });
      const ent = alvo.querySelector('#ag-entregar'); if (ent) ent.onclick = () => entregar(ctx, a);
      const fx = alvo.querySelector('#ag-abrir-fluxo'); if (fx) fx.onclick = () => abrirFluxo(ctx, a, () => renderComentarios(el.querySelector('#ag-coment'), ctx, a, resumirFluxo));
    }

    function desenharConteudo() {
      const alvo = el.querySelector('#ag-conteudo');
      if (sub === 'alinhamento') painelAlinhamento(alvo); else painelEtapa(alvo, sub);
      resumirFluxo(ultimasVersoes);
    }
    let ultimasVersoes = null;
    function resumirFluxo(versoes) {
      if (versoes) ultimasVersoes = versoes;
      const alvo = el.querySelector('[data-fx-resumo]'); if (!alvo || !ultimasVersoes) return;
      const v = ultimasVersoes[ultimasVersoes.length - 1];
      alvo.textContent = v ? 'Versão atual: V' + v.versao + ' · ' + v.autor + ' · ' + u.dataHoraCompleta(v.data) : 'Nenhum fluxo salvo ainda.';
    }

    function desenharLateral() {
      const fila = prio(p).map((id) => ctx.agentes.find((x) => x.id === id)).filter(Boolean);
      el.querySelector('#ag-lateral').innerHTML =
        '<div class="hp-card"><h3>Responsável e prazo</h3><div class="ag-rot" style="margin-top:0">ISM responsável por este agente</div>'
        + '<div class="hp-chips" style="flex-direction:column;gap:6px">' + K.ISM_OPCOES.map((o) => '<label style="display:flex;gap:7px;align-items:center;font-size:12.5px"><input type="checkbox" data-ism="' + o.id + '" ' + ((a.ismIds || []).includes(o.id) ? 'checked' : '') + ' ' + dis + '> ' + esc(o.nome) + '</label>').join('') + '</div>'
        + '<div class="hp-campo" style="margin-top:12px"><label>' + (entregue(p, a) ? 'Data da entrega' : 'Prazo / data de entrega') + '</label><input type="date" class="hp-in" id="ag-data" value="' + (a.dueDate ? u.isoDia(a.dueDate) : '') + '" ' + dis + '></div></div>'
        + '<div class="hp-card"><h3>Fila de construção <span class="dica">' + filaAberta(p).length + ' aberto(s)</span></h3>'
        + (fila.length ? '<ul class="hp-item-lista ag-fila">' + fila.map((x) => { const s = statusAgente(ctx, x); return '<li><button type="button" data-abrir="' + esc(x.id) + '"' + (x.id === a.id ? ' style="color:var(--primary-dark)"' : '') + '>' + esc(x.nome) + '</button><span class="selo ' + s.cls + '">' + esc(s.rot.replace(/ — \d+º na fila/, '')) + '</span></li>'; }).join('') + '</ul>'
          : '<div class="hp-vazio">Nenhum agente validado ainda.</div>')
        + '</div>';
      el.querySelectorAll('#ag-lateral [data-abrir]').forEach((b) => { b.onclick = () => ctx.irParaAba('agentes', { agenteId: b.dataset.abrir }); });
      el.querySelectorAll('[data-ism]').forEach((cb) => {
        cb.onchange = async () => {
          const ids = Array.from(el.querySelectorAll('[data-ism]')).filter((c) => c.checked).map((c) => parseInt(c.dataset.ism, 10));
          if (await salvarAgente(a, { ism: ids }, 'Não deu para salvar o ISM do agente.')) { a.ismIds = ids; a.ism = K.ISM_OPCOES.filter((o) => ids.includes(o.id)).map((o) => o.nome); u.toast('ISM do agente atualizado.'); }
          else cb.checked = !cb.checked;
        };
      });
      const d = el.querySelector('#ag-data');
      if (d) d.onchange = async () => {
        const anterior = a.dueDate;
        if (await salvarAgente(a, { dueDate: d.value || null })) { a.dueDate = d.value ? Date.parse(d.value + 'T12:00:00-03:00') : null; u.toast('Data atualizada.'); desenharStatus(); }
        else { a.dueDate = anterior; d.value = anterior ? u.isoDia(anterior) : ''; }
      };
    }

    desenharStatus(); desenharSubs(); desenharConteudo(); desenharLateral();
    renderComentarios(el.querySelector('#ag-coment'), ctx, a, resumirFluxo);
  }

  // ── Adicionar agentes (projeto que só define a lista com o cliente depois) ───────────────────────────
  function abrirModalAdicionar(ctx) {
    const existentes = new Set(ctx.agentes.map((a) => String(a.nome || '').trim().toLowerCase()));
    const m = HP.modal({
      titulo: 'Adicionar agentes ao projeto', largura: 560,
      corpo: '<div class="hp-campo"><label>Nome dos agentes (um por linha)</label><textarea class="hp-ta" id="ag-n-nomes" rows="6" maxlength="2400" placeholder="ex.: Cobrador Cordial&#10;Analista de Vendas Diário"></textarea></div>'
        + '<div class="hp-campo"><label>Frente (opcional, vale para todos os agentes desta lista)</label><input class="hp-in" id="ag-n-frente" maxlength="120" placeholder="ex.: Vendas, Financeiro, Pós-venda"></div>'
        + '<div class="hp-dica">Cada agente entra como «a validar»: frequência, canal e entrega se completam na etapa de Alinhamento, com o cliente. Cabem até 20 por vez.</div>',
      botoes: [
        { texto: 'Cancelar', aoClicar: ({ fechar }) => fechar() },
        {
          texto: 'Adicionar', classe: 'prim',
          aoClicar: async ({ el: fundo, fechar, botao }) => {
            const frente = semAspas(fundo.querySelector('#ag-n-frente').value).trim();
            const vistos = new Set();
            const nomes = semAspas(fundo.querySelector('#ag-n-nomes').value).split('\n').map((x) => x.trim().replace(/\s+/g, ' ')).filter((x) => {
              const k = x.toLowerCase(); if (!x || vistos.has(k)) return false; vistos.add(k); return true;
            });
            if (!nomes.length) { u.toast('Escreva o nome de pelo menos um agente.', true); return; }
            if (nomes.length > 20) { u.toast('Adicione no máximo 20 agentes por vez.', true); return; }
            const repetidos = nomes.filter((n) => existentes.has(n.toLowerCase()));
            if (repetidos.length) { u.toast('Já existe no projeto: ' + repetidos.join(', ') + '.', true); return; }
            botao.disabled = true; botao.textContent = 'Adicionando…';
            try {
              const r = await u.apiPost('adicionar-agente-implantacao', { id: ctx.projeto.id, agentes: nomes.map((nome) => (frente ? { nome, frente } : { nome })) });
              fechar();
              const n = (r && r.ids ? r.ids.length : nomes.length);
              u.toast(n === 1 ? 'Agente adicionado.' : n + ' agentes adicionados.');
              await ctx.recarregar({ aba: true });
            } catch (e) {
              if (e.message !== 'sessao') u.toast(u.erro(e), true);
              botao.disabled = false; botao.textContent = 'Adicionar';
            }
          },
        },
      ],
    });
    const ta = m.el.querySelector('#ag-n-nomes'); if (ta) ta.focus();
  }
  HP.componentes.agentes = { adicionar: abrirModalAdicionar };

  // ── Registro da aba ─────────────────────────────────────────────────────────
  HP.registrarAba({
    id: 'agentes', titulo: 'Agentes Waipe', icone: '🤖', ordem: 25,
    visivel: (ctx) => ctx.agentes.length > 0 || podeEditar(ctx), // sem agente ainda, a aba existe para quem edita: é por ela que se adiciona
    badge: (ctx) => { const v = ctx.agentes.filter((a) => stValid(a) === 'validado').length; return ctx.agentes.length ? v + '/' + ctx.agentes.length : null; },
    render: async (el, ctx, params) => {
      const a = params && params.agenteId ? ctx.agentes.find((x) => x.id === params.agenteId) : null;
      if (a) renderAgente(el, ctx, a, params); else renderLista(el, ctx);
    },
  });
})();
