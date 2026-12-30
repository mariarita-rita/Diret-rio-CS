// Aba "Itens e agentes" do projeto aberto: soluções (Gestor, Unique, Simplaz, Treinamento, Deploy…) com fase,
// checklist da jornada, anexos e valores, mais o resumo dos agentes Waipe. Só a trilha aberta é editável; os itens da
// outra trilha (projeto espelhado, acompanhado por outro ISM) aparecem em somente leitura.
// O fluxo profundo de cada agente (escopo, alinhamento, construção, testes, entrega) mora na aba "Agentes" (outro módulo):
// aqui só há o resumo e o atalho `ctx.irParaAba('agentes', { agenteId })`.
(function () {
  'use strict';
  const HP = window.HubProjeto;
  if (!HP) return;
  const u = HP.u, esc = u.esc, K = HP.const;

  u.css('itens', `
.it-topo{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.it-topo h3{margin:0;font-size:14px}
.it-topo .dir{margin-left:auto;display:flex;gap:8px}
.it-grupo{margin-bottom:22px}
.it-grupo>.it-tit{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 10px;font-size:13px;font-weight:800}
.it-grupo>.it-tit .hp-dica{font-weight:500}
.it-card{background:#fff;border:1px solid var(--border);border-radius:10px;margin-bottom:10px;overflow:hidden}
.it-card.leitura{background:#F9FAFB;border-style:dashed}
.it-cab{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:11px 14px;cursor:pointer}
.it-cab:hover{background:#F9FAFB}
.it-seta{width:14px;color:var(--muted);font-size:11px;flex:none}
.it-nome{font-weight:800;font-size:13px}
.it-meta{font-size:11.5px;color:var(--muted)}
.it-cab .dir{margin-left:auto;display:flex;align-items:center;gap:8px}
.it-barra{display:inline-block;width:64px;height:6px;border-radius:3px;background:#E4E7EC;overflow:hidden;vertical-align:middle}
.it-barra i{display:block;height:100%;background:var(--primary)}
.it-corpo{display:none;padding:2px 16px 14px;border-top:1px solid #F2F4F7}
.it-card.aberto .it-corpo{display:block}
.it-corpo h4{margin:14px 0 6px;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.it-chk{display:flex;align-items:flex-start;gap:8px;padding:6px 8px;border-radius:7px;font-size:12.5px}
.it-chk:hover{background:#F9FAFB}
.it-chk.feito span{color:var(--muted);text-decoration:line-through}
.it-chk input{margin-top:2px}
.it-anexo{display:flex;align-items:center;gap:6px;padding:3px 0;font-size:12.5px}
.it-anexo a{color:inherit}
.it-ag-linha{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap;padding:11px 14px;border-bottom:1px solid #F2F4F7}
.it-ag-linha:last-child{border-bottom:0}
.it-ag-info{flex:1;min-width:220px}
.it-ag-info .it-nome{display:block;margin-bottom:3px}
.it-ag-box{background:#fff;border:1px solid var(--border);border-radius:10px}
.it-ag-botoes{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}
.it-ag-reun:not(:empty){padding:0 14px 12px;border-bottom:1px solid #F2F4F7}
.it-ag-reun-t{font-size:11px;font-weight:700;color:var(--muted);margin-bottom:6px}
.it-ag-box>.it-ag-reun:last-child{border-bottom:0}
.it-camada{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin-bottom:10px}
.it-modo{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px}
.it-prod{margin:18px 0 8px;display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:800}
.it-prod .hp-dica{font-weight:500}
`);

  const FASES_ITEM = ['agendado', 'nao_iniciado', 'em_andamento', 'aguardando_cliente', 'aguardando_interno', 'cancelado', 'entregue'];
  const FASE_ROTULO = { agendado: 'Agendado', nao_iniciado: 'Não iniciado', em_andamento: 'Em andamento', aguardando_cliente: 'Aguardando cliente', aguardando_interno: 'Aguardando interno (bloqueio)', cancelado: 'Cancelado', entregue: 'Entregue' };
  const FASE_COR = { agendado: 'roxo', em_andamento: 'azul', aguardando_cliente: 'amarelo', aguardando_interno: 'laranja', cancelado: 'vermelho', entregue: 'verde' };
  const ETAPA_ROTULO = { escopo: 'Escopo fechado', alinhamento: 'Alinhamento', construcao: 'Construção', testes: 'Testes', entrega: 'Entrega' };
  const PLANOS_SUGERIDOS = ['Básico Cloud', 'Básico Local', 'NFe Cloud', 'NFe Local', 'Intermediário Cloud', 'Intermediário Local', 'Avançado Cloud', 'Avançado Local', 'Light', 'Plus', 'Premium', 'Bronze', 'Prata', 'Ouro'];
  const MAX_ANEXO_BYTES = 4 * 1024 * 1024;
  const FINAIS = K.FASES_FINAIS;

  // Cartões abertos/fechados por projeto: sobrevive ao re-render depois de cada gravação.
  const abertos = new Map();
  const estaAberto = (projetoId, itemId, padrao) => { const m = abertos.get(projetoId); return m && m.has(itemId) ? m.get(itemId) : padrao; };
  const lembrar = (projetoId, itemId, v) => { if (!abertos.has(projetoId)) abertos.set(projetoId, new Map()); abertos.get(projetoId).set(itemId, v); };

  // Mesma regra do servidor (trilhaDoItem em api/_lib/implantacoes-hub.js).
  const trilhaDe = (i) => (i.tipo === 'solucao' && !/^\s*(waipe|deploy)/i.test(i.produto || '') && !(/^\s*treinamento/i.test(i.produto || '') && /^\s*(waipe|deploy)/i.test(i.planoSugerido || '')) ? 'padrao' : 'waipe');
  const nomeTrilha = (t) => HP.host.NOME_TRILHA[t] || t;
  const semAspas = (s) => String(s || '').replace(/"/g, "'"); // aspas retas corrompem o estado salvo no ClickUp

  const tituloSolucao = (o) => o.produto + (o.planoSugerido ? ' — ' + o.planoSugerido : '') + (o.variante ? ' (' + o.variante + ')' : '');
  const progressoChecklist = (o) => {
    const total = Array.isArray(o.checklist) ? o.checklist.length : 0;
    const feitos = total ? o.checklist.filter((_, k) => o.checklistChecks && o.checklistChecks[k]).length : 0;
    return { total, feitos };
  };

  function badge(ctx) {
    const c = ctx.card && ctx.card.progresso;
    if (c) return c.total ? c.concluidos + '/' + c.total : null;
    const doTrilha = ctx.itens.filter((i) => trilhaDe(i) === ctx.trilha);
    if (!doTrilha.length) return null;
    const entregues = (ctx.projeto && Array.isArray(ctx.projeto.concluidos)) ? ctx.projeto.concluidos : [];
    const feitos = doTrilha.filter((i) => (i.tipo === 'solucao' ? FINAIS.includes(i.fase) : (entregues.includes(i.id) || (i.validacao || {}).status === 'cancelado'))).length;
    return feitos + '/' + doTrilha.length;
  }

  // ── Solução ─────────────────────────────────────────────────────────────────
  function anexosHtml(o, editavel) {
    const lista = (o.anexos || []).map((a) => {
      const icone = /^(png|jpe?g|gif|webp)$/i.test(a.extensao || '') ? '🖼️' : (/^pdf$/i.test(a.extensao || '') ? '📄' : '📎');
      return '<div class="it-anexo"><span>' + icone + '</span><a href="' + esc(a.url) + '" target="_blank" rel="noopener">' + esc(a.nome) + '</a></div>';
    }).join('');
    return '<h4>📎 Anexos deste item</h4>' + (lista || '<div class="hp-dica">Nenhum anexo ainda.</div>')
      + (editavel ? '<div style="margin-top:8px"><input type="file" data-arquivo style="display:none"><button class="btn peq" type="button" data-anexar>+ Anexar arquivo</button> <span class="hp-dica" data-anexo-status></span></div>' : '');
  }

  function checklistHtml(o, editavel) {
    if (!Array.isArray(o.checklist)) return '<div class="hp-aviso atencao">Procedimento técnico a detalhar com a coordenação (envolve troca de ambiente Local ↔ Nuvem).</div>';
    if (!o.checklist.length) return '<div class="hp-dica">Sem passos no checklist.</div>';
    const checks = o.checklistChecks || {};
    return o.checklist.map((passo, k) => '<label class="it-chk' + (checks[k] ? ' feito' : '') + '"><input type="checkbox" data-chk="' + k + '"' + (checks[k] ? ' checked' : '') + (editavel ? '' : ' disabled') + '><span>' + esc(passo) + '</span></label>').join('');
  }

    const rotuloUnidade = (un) => HP.componentes.grupoUi.rotuloUnidade(un);

  function cardSolucao(o, editavel, aberto, projetoId, opts = {}) {
    const coberto = !!o.cobertoPeloGrupo;
    if (coberto) editavel = false; // treinamento de filial: é do grupo, mora no principal
    const fase = FASES_ITEM.includes(o.fase) ? o.fase : 'nao_iniciado';
    const { total, feitos } = progressoChecklist(o);
    const valor = o.valorTabela != null ? o.valorTabela : o.valorManual;
    const trilha = trilhaDe(o);
    const kv = [
      o.planoSugerido ? ['Plano / variação', o.planoSugerido] : null,
      o.variante ? ['Ambiente', o.variante] : null,
      ['Valor', u.reais(valor) + (o.quantidade > 1 ? ' × ' + o.quantidade : '') + '/mês'],
      o.vigenciaMeses ? ['Vigência', o.vigenciaMeses + ' meses' + (o.isencaoSetup ? ' — setup isento' : '')] : null,
    ].filter(Boolean);
    return '<div class="it-card' + (editavel ? '' : ' leitura') + (aberto ? ' aberto' : '') + '" data-item="' + esc(o.id) + '">'
      + '<div class="it-cab" data-alternar><span class="it-seta">' + (aberto ? '▾' : '▸') + '</span>'
      + '<span class="it-nome">' + esc(tituloSolucao(o)) + '</span>'
      + (opts.unidade ? '<span class="selo azul" title="' + esc(opts.unidade.cliente) + '">' + esc(rotuloUnidade(opts.unidade)) + '</span>' : '')
      + '<span class="selo ' + (FASE_COR[fase] || '') + '" data-selo-fase>' + esc(FASE_ROTULO[fase]) + '</span>'
      + (coberto ? '<span class="selo roxo" title="O treinamento é um só para o grupo todo e fica no projeto principal. Não conta no progresso nem trava a entrega deste CNPJ.">👥 treinamento do grupo</span>'
        : (editavel ? '' : (opts.semPermissao ? '<span class="selo amarelo" title="Este CNPJ está na carteira de outro gerente. Você lê, mas só o gerente responsável edita.">👁️ só leitura</span>'
          : '<span class="selo roxo" title="Este item é acompanhado em «' + esc(nomeTrilha(trilha)) + '» por outro ISM. Aqui você só lê.">🔗 acompanhado por outro ISM</span>')))
      + '<span class="selo azul" data-reun-badge style="display:none"></span>'
      + '<span class="it-meta" data-progresso>' + (total ? '<span class="it-barra"><i style="width:' + Math.round(feitos / total * 100) + '%"></i></span> ' + feitos + '/' + total + ' no checklist' : 'checklist a detalhar') + '</span>'
      + '<span class="dir">' + (editavel && !FINAIS.includes(fase) ? '<button class="btn peq" type="button" data-agendar-item title="Agendar uma reunião para este item">📅 Agendar</button><button class="btn peq" type="button" data-entregar title="Marcar este item como entregue">👍 Entregue</button>' + (opts.unidade ? '<button class="btn peq sec" type="button" data-mover title="O item está no CNPJ errado? Passe para outro CNPJ do grupo">↔ Mover</button>' : '') : '') + '</span></div>'
      + '<div class="it-corpo">'
      + (editavel ? '<div class="hp-linha" style="margin-top:12px"><label class="hp-dica" for="it-fase-' + esc(o.id) + '">Fase do item</label><select class="hp-sel" style="width:auto" id="it-fase-' + esc(o.id) + '" data-fase>'
        + FASES_ITEM.map((f) => '<option value="' + f + '"' + (f === fase ? ' selected' : '') + '>' + esc(FASE_ROTULO[f]) + '</option>').join('') + '</select></div>' : '')
      + (o.motivo ? '<div class="hp-dica" style="margin-top:10px">' + esc(o.motivo) + '</div>' : '')
      + '<div class="hp-kv" style="margin-top:12px">' + kv.map(([r, v]) => '<div><small>' + esc(r) + '</small><b>' + esc(v) + '</b></div>').join('') + '</div>'
      + (o.observacoes ? '<h4>Observações para a implantação</h4><div style="white-space:pre-wrap;font-size:12.5px">' + esc(o.observacoes) + '</div>' : '')
      + '<h4>Reuniões deste item</h4><div data-reunioes><div class="hp-dica">Carregando…</div></div>'
      + '<h4>Checklist da jornada</h4><div data-checklist>' + checklistHtml(o, editavel) + '</div>'
      + (opts.semAnexos ? '<div class="hp-dica" style="margin-top:12px">Os anexos ficam no projeto de cada CNPJ.</div>' : '<div data-anexos>' + anexosHtml(o, editavel) + '</div>')
      + '</div></div>';
  }

  // ── Agentes Waipe (resumo; o fluxo completo é da aba "Agentes") ────────────
  function statusAgente(a, p) {
    const v = a.validacao || { status: 'pendente', motivo: '' };
    const entregue = (p.concluidos || []).includes(a.id);
    const fila = (p.prioridade || []).indexOf(a.id);
    if (entregue) return { texto: '✅ Entregue' + (a.dueDate ? ' em ' + u.dataBr(a.dueDate) : ''), cor: 'verde' };
    if (p.agenteAtualId === a.id) return { texto: p.etapaAtual === 'testes' ? '🧪 Em testes' : (p.etapaAtual === 'entrega' ? '🚀 Em entrega' : '🛠️ Em construção'), cor: 'azul' };
    if (v.status === 'validado') return { texto: '☑️ Validado' + (fila >= 0 ? ' — ' + (fila + 1) + 'º na fila' : ''), cor: 'azul' };
    if (v.status === 'adiado') return { texto: '⏸️ Adiado' + (v.motivo ? ' — ' + v.motivo : ''), cor: 'amarelo' };
    if (v.status === 'cancelado') return { texto: '🚫 Cancelado' + (v.motivo ? ' — ' + v.motivo : ''), cor: 'vermelho' };
    return { texto: '🔎 A validar', cor: '' };
  }

  function abaAgentesDisponivel() {
    const aba = HP.abas.find((a) => a.id === 'agentes');
    if (!aba) return false;
    try { return !aba.visivel || !!aba.visivel(HP.ctx); } catch (_) { return false; }
  }

  function agentesHtml(ctx, editavel) {
    const p = ctx.projeto;
    const camada = p.camada1Checks || {};
    const camadaFeitas = [camada['0'], camada['1']].filter(Boolean).length;
    const pode = abaAgentesDisponivel();
    const dica = pode ? '' : ' title="O fluxo dos agentes fica na aba Agentes; ela não está disponível nesta tela."';
    const linhas = ctx.agentes.map((a) => {
      const e = a.estrutura || {};
      const st = statusAgente(a, p);
      const prereq = Array.isArray(e.prereq) ? e.prereq : [];
      const prereqFeitos = prereq.filter((_, k) => a.prereqChecks && a.prereqChecks[k]).length;
      const marcadas = (m) => Object.values(m || {}).filter(Boolean).length;
      const etapas = [['construção', marcadas(a.buildChecks)], ['testes', marcadas(a.testChecks)], ['entrega', marcadas(a.entregaChecks)]].filter(([, n]) => n);
      return '<div class="it-ag-linha" data-agente="' + esc(a.id) + '"><div class="it-ag-info"><span class="it-nome">' + esc(a.nome) + '</span>'
        + '<span class="selo ' + st.cor + '">' + esc(st.texto) + '</span>'
        + '<div class="it-meta" style="margin-top:5px">' + esc([e.frente, e.canal].filter(Boolean).join(' · ') || 'Estrutura ainda não preenchida')
        + (a.ism && a.ism.length ? ' · ISM: ' + esc(a.ism.join(', ')) : '')
        + (prereq.length ? ' · pré-requisitos ' + prereqFeitos + '/' + prereq.length : '')
        + (etapas.length ? ' · marcados: ' + etapas.map(([r, n]) => r + ' ' + n).join(', ') : '') + '</div></div>'
        + '<span class="it-ag-botoes">' + (editavel ? '<button class="btn peq" type="button" data-agendar-agente="' + esc(a.id) + '" title="Agendar uma reunião para este agente">📅 Agendar</button>' : '')
        + '<button class="btn peq sec" type="button" data-abrir-agente="' + esc(a.id) + '"' + (pode ? '' : ' disabled') + dica + '>' + (editavel ? 'Abrir no fluxo do agente' : 'Ver no fluxo do agente') + '</button></span></div>'
        + '<div class="it-ag-reun" data-reunioes-agente="' + esc(a.id) + '"></div>';
    }).join('');
    return '<div class="it-camada"><span>Camada 1 — Ativação do Waipe: <b>' + camadaFeitas + '/2</b></span><span>Etapa do fluxo: <b>' + esc(ETAPA_ROTULO[p.etapaAtual] || p.etapaAtual || '—') + '</b></span></div>'
      + '<div class="it-ag-box">' + linhas + '</div>';
  }

  // ── Aba ─────────────────────────────────────────────────────────────────────
  // Monta o HTML sem nenhum await: assim o núcleo consegue restaurar a rolagem logo depois de recarregar.
  // Modo de visão por projeto: 'grupo' (itens de todos os CNPJs) ou 'este'. O principal abre no grupo.
  const modos = new Map();
  const grupoDe = (ctx) => (HP.host.grupoPorProjeto ? HP.host.grupoPorProjeto(ctx.id) : null);
  const modoDe = (ctx, g) => (g ? (modos.get(ctx.id) || (g.principalId === ctx.id ? 'grupo' : 'este')) : 'este');

  function render(el, ctx) {
    const g = grupoDe(ctx);
    if (g && modoDe(ctx, g) === 'grupo') return renderGrupo(el, ctx, g);
    ctx._itensGrupo = null;
    const edita = ctx.podeEditar;
    const aqui = ctx.trilha, outra = aqui === 'padrao' ? 'waipe' : 'padrao';
    const solucoesAqui = ctx.solucoes.filter((i) => trilhaDe(i) === aqui);
    const solucoesOutra = ctx.solucoes.filter((i) => trilhaDe(i) === outra);
    const abrirPorPadrao = solucoesAqui.length <= 3;

    const grupo = (trilha, solucoes, editavel) => {
      const comAgentes = trilha === 'waipe' && ctx.agentes.length > 0;
      if (!solucoes.length && !comAgentes && !editavel) return '';
      return '<div class="it-grupo" data-trilha="' + trilha + '"><h3 class="it-tit">' + (editavel ? '' : '🔗 ') + esc(nomeTrilha(trilha))
        + '<span class="hp-dica">' + (editavel ? 'itens desta trilha — você acompanha e edita' : 'acompanhado por outro ISM — somente leitura') + '</span></h3>'
        + (solucoes.length ? solucoes.map((o) => cardSolucao(o, editavel && edita, estaAberto(ctx.id, o.id, editavel ? abrirPorPadrao : false), ctx.id)).join('')
          : (comAgentes ? '' : '<div class="hp-vazio">Nenhum item nesta trilha ainda.' + (edita ? ' Use «+ Adicionar item».' : '') + '</div>'))
        + (comAgentes ? '<h3 class="it-tit" style="margin-top:14px">Agentes Waipe <span class="hp-dica">' + u.plural(ctx.agentes.length, 'agente', 'agentes') + '</span></h3>' + agentesHtml(ctx, editavel && edita)
          : (trilha === 'waipe' && editavel && edita ? '<div class="hp-vazio" style="margin-top:10px">Nenhum agente Waipe definido ainda. Quando definir com o cliente, use «+ Adicionar agente».</div>' : ''))
        + '</div>';
    };

    el.innerHTML =
      (g ? seletorModo(ctx, g, 'este') : '')
      + (!edita ? '<div class="hp-aviso">👁️ <b>Somente visualização.</b> ' + (ctx.somenteLeitura ? 'Este projeto está ' + (ctx.projeto.csm ? 'na carteira de <b>' + esc(ctx.projeto.csm) + '</b>' : 'sem gerente de contas definido') + '. Só o gerente responsável edita os itens.' : 'O seu perfil só consulta os itens.') + '</div>' : '')
      + '<div class="it-topo"><h3>Itens e agentes do projeto</h3><span class="hp-dica">cada item tem a própria jornada e checklist</span>'
      + '<span class="dir">' + (edita && ctx.trilha === 'waipe' ? '<button class="btn sec" type="button" id="it-add-ag">+ Adicionar agente</button> ' : '') + (edita ? '<button class="btn prim" type="button" id="it-add">+ Adicionar item</button>' : '') + '</span></div>'
      + grupo(aqui, solucoesAqui, true)
      + grupo(outra, solucoesOutra, false);

    ligar(el, ctx);
    ligarModo(el, ctx);
    carregarReunioes(el, ctx, aqui);
  }

  function seletorModo(ctx, g, modo) {
    return '<div class="it-modo"><span class="hp-dica">Ver itens de:</span><div class="hp-chips">'
      + '<button class="hp-chip' + (modo === 'grupo' ? ' on' : '') + '" type="button" data-modo="grupo">🏢 Grupo todo (' + g.total + ' CNPJs)</button>'
      + '<button class="hp-chip' + (modo === 'este' ? ' on' : '') + '" type="button" data-modo="este">Só este CNPJ</button></div></div>';
  }
  function ligarModo(el, ctx) {
    el.querySelectorAll('[data-modo]').forEach((b) => { b.onclick = () => { modos.set(ctx.id, b.dataset.modo); HP.selecionarAba('itens', undefined, true); }; });
  }

  // Reuniões ligadas a cada item (a leitura é uma só para a tela inteira). Não bloqueia o desenho da aba.
  function carregarReunioes(el, ctx, trilhaAqui) {
    const A = HP.componentes.agenda; if (!A) return;
    const edita = ctx.podeEditar;
    ctx.solucoes.forEach(async (o) => {
      const card = el.querySelector('[data-item="' + o.id + '"]'); if (!card) return;
      try {
        const lista = await A.reunioesDoItem(card.querySelector('[data-reunioes]'), ctx, o, edita && trilhaDe(o) === trilhaAqui);
        const pend = lista.filter(A.ehPendente).length, selo = card.querySelector('[data-reun-badge]');
        if (selo && pend) { selo.textContent = '📅 ' + u.plural(pend, 'reunião', 'reuniões'); selo.style.display = ''; }
      } catch (_) { const b = card.querySelector('[data-reunioes]'); if (b) b.innerHTML = '<div class="hp-dica">Não foi possível ler as reuniões agora.</div>'; }
    });
    ctx.agentes.forEach(async (a) => {
      const box = el.querySelector('[data-reunioes-agente="' + a.id + '"]'); if (!box) return;
      try {
        const lista = await A.reunioesDoItem(box, ctx, a, edita && trilhaAqui === 'waipe');
        if (!lista.length) box.innerHTML = ''; else box.insertAdjacentHTML('afterbegin', '<div class="it-ag-reun-t">📅 Reuniões deste agente</div>');
      } catch (_) { box.innerHTML = ''; }
    });
  }

  // Reuniões dos itens da visão do grupo: cada item lê as do projeto do próprio CNPJ (a leitura das reservas é uma só).
  function carregarReunioesGrupo(el, ctx, lista) {
    const A = HP.componentes.agenda; if (!A) return;
    lista.forEach(async ({ item, ctxItem, editavel }) => {
      const card = el.querySelector('[data-item="' + item.id + '"]'); if (!card) return;
      try {
        const reun = await A.reunioesDoItem(card.querySelector('[data-reunioes]'), ctxItem, item, editavel);
        const pend = reun.filter(A.ehPendente).length, selo = card.querySelector('[data-reun-badge]');
        if (selo && pend) { selo.textContent = '📅 ' + u.plural(pend, 'reunião', 'reuniões'); selo.style.display = ''; }
      } catch (_) { const b = card.querySelector('[data-reunioes]'); if (b) b.innerHTML = '<div class="hp-dica">Não foi possível ler as reuniões agora.</div>'; }
    });
  }

  const ctxDaUnidade = (ctx, un) => HP.componentes.grupoUi.ctxDaUnidade(ctx, un);

  // ── Visão do grupo: itens de todos os CNPJs numa tela só ────────────────────
  function renderGrupo(el, ctx, g) {
    el.innerHTML = seletorModo(ctx, g, 'grupo') + '<div id="it-grupo-box"><div class="hp-carregando">Carregando os itens dos ' + g.total + ' CNPJs…</div></div>';
    ligarModo(el, ctx);
    const box = el.querySelector('#it-grupo-box');
    HP.componentes.grupoUi.dados(ctx).then((dados) => {
      if (HP.ctx !== ctx || !box.isConnected) return;
      desenharGrupo(box, ctx, g, dados);
    }).catch((e) => { if (e.message !== 'sessao' && box.isConnected) box.innerHTML = '<div class="hp-erro">Não foi possível ler os itens do grupo: ' + esc(u.erro(e)) + '</div>'; });
  }

  function desenharGrupo(box, ctx, g, dados) {
    const unidades = dados.unidades || [];
    const todos = [];
    unidades.forEach((un) => un.itens.forEach((item) => { if (trilhaDe(item) === ctx.trilha) todos.push({ item, unidade: un, ctxItem: ctxDaUnidade(ctx, un), editavel: !!un.editavel }); }));
    const ehTrein = (x) => /^\s*treinamento/i.test(x.item.produto || '');
    const treinamentos = todos.filter((x) => x.unidade.principal && ehTrein(x));
    const cobertos = todos.filter((x) => x.item.cobertoPeloGrupo);
    const demais = todos.filter((x) => !treinamentos.includes(x) && !x.item.cobertoPeloGrupo);
    const feito = (x) => FINAIS.includes(x.item.fase);
    const card = (x) => cardSolucao(x.item, x.editavel, estaAberto(x.unidade.id, x.item.id, false), x.unidade.id, { unidade: x.unidade, semAnexos: true, semPermissao: !x.unidade.editavel });
    const porProduto = new Map();
    demais.forEach((x) => { const k = x.item.produto || 'Outros'; if (!porProduto.has(k)) porProduto.set(k, []); porProduto.get(k).push(x); });
    const edita = unidades.some((x) => x.editavel);

    box.innerHTML =
      '<div class="it-topo"><h3>Itens do grupo</h3><span class="hp-dica">' + u.plural(todos.length - cobertos.length, 'item', 'itens') + ' em ' + unidades.length + ' CNPJs · ' + todos.filter((x) => !x.item.cobertoPeloGrupo && feito(x)).length + ' entregues</span>'
      + '<span class="dir">' + (edita ? '<button class="btn prim" type="button" id="it-add">+ Adicionar item</button>' : '') + '</span></div>'
      + '<div class="it-grupo"><h3 class="it-tit">Treinamentos do grupo <span class="hp-dica">um treinamento só, vale para todos os CNPJs (o público de cada um se define no cronograma)</span></h3>'
      + (treinamentos.length ? treinamentos.map(card).join('') : '<div class="hp-vazio">O projeto principal não tem itens de treinamento. Adicione em «+ Adicionar item».</div>')
      + (cobertos.length ? '<div class="hp-dica">Os ' + cobertos.length + ' itens de treinamento dos outros CNPJs não aparecem aqui: valem os do grupo, não contam no progresso e não travam a entrega de cada CNPJ.</div>' : '') + '</div>'
      + '<div class="it-grupo"><h3 class="it-tit">Itens por CNPJ <span class="hp-dica">agende, mude a fase e marque como entregue direto daqui</span></h3>'
      + (porProduto.size ? [...porProduto.entries()].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR')).map(([prod, lista]) => '<div class="it-prod">' + esc(prod) + '<span class="hp-dica">' + lista.filter(feito).length + ' de ' + lista.length + ' entregues</span></div>' + lista.map(card).join('')).join('')
        : '<div class="hp-vazio">Nenhum item nesta trilha ainda.</div>')
      + '</div>';

    ligar(box, ctx, { buscar: (id) => (todos.find((x) => x.item.id === id) || {}).item, ctxDoItem: (o) => (todos.find((x) => x.item.id === o.id) || { ctxItem: ctx }).ctxItem, unidades: unidades.filter((x) => x.editavel) });
    const add = box.querySelector('#it-add'); if (add) add.onclick = () => abrirModalAdicionar(ctx, unidades.filter((x) => x.editavel));
    carregarReunioesGrupo(box, ctx, todos);
  }

  // O núcleo re-renderiza a aba (e zera a rolagem) depois de cada gravação; devolvemos a pessoa ao ponto em que estava.
  async function manterRolagem(fn) {
    const corpo = document.getElementById('hp-corpo');
    const topo = corpo ? corpo.scrollTop : 0;
    await fn();
    const novo = document.getElementById('hp-corpo');
    if (novo) novo.scrollTop = topo;
  }

  function ligar(el, ctx, extra) {
    // `extra` (visão do grupo): os itens vêm de vários projetos e cada um agenda pelo contexto do seu CNPJ.
    const buscar = extra && extra.buscar ? extra.buscar : (id) => ctx.solucoes.find((s) => s.id === id);
    const ctxDoItem = extra && extra.ctxDoItem ? extra.ctxDoItem : () => ctx;
    const itemDe = (nodo) => { const c = nodo.closest('[data-item]'); return c ? buscar(c.dataset.item) : null; };
    const gravarFase = async (o, fase, voltar) => {
      if (fase === 'cancelado' && !u.confirmar('Marcar «' + tituloSolucao(o) + '» como cancelado?')) { if (voltar) voltar(); return; }
      try {
        await u.apiPost('atualizar-agente', { taskId: o.id, fase });
        u.toast(fase === 'entregue' ? 'Item marcado como entregue.' : 'Fase do item atualizada.');
        await manterRolagem(() => ctx.recarregar({ aba: true }));
      } catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); if (voltar) voltar(); }
    };

    el.addEventListener('click', async (ev) => {
      const t = ev.target;
      const botaoAbrir = t.closest('[data-abrir-agente]');
      if (botaoAbrir) { ctx.irParaAba('agentes', { agenteId: botaoAbrir.dataset.abrirAgente }); return; }
      const agendarItem = t.closest('[data-agendar-item]');
      if (agendarItem) { const o = itemDe(agendarItem); if (o && HP.componentes.agenda) HP.componentes.agenda.agendarItem(ctxDoItem(o), o); return; }
      const mover = t.closest('[data-mover]');
      if (mover) { const o = itemDe(mover); if (o && extra && extra.unidades) abrirModalMover(ctx, o, extra.unidades, (id) => (extra.ctxDoItem(o) || {}).id === id); return; }
      const agendarAgente = t.closest('[data-agendar-agente]');
      if (agendarAgente) { const a = ctx.agentes.find((x) => x.id === agendarAgente.dataset.agendarAgente); if (a && HP.componentes.agenda) HP.componentes.agenda.agendarItem(ctx, a); return; }
      const entregar = t.closest('[data-entregar]');
      if (entregar) {
        const o = itemDe(entregar); if (!o) return;
        entregar.disabled = true; entregar.textContent = 'Salvando…';
        await gravarFase(o, 'entregue', () => { entregar.disabled = false; entregar.textContent = '👍 Entregue'; });
        return;
      }
      const anexar = t.closest('[data-anexar]');
      if (anexar) { anexar.closest('[data-anexos]').querySelector('[data-arquivo]').click(); return; }
      const cab = t.closest('[data-alternar]');
      if (cab && !t.closest('button,select,input,a')) {
        const card = cab.closest('.it-card');
        const aberto = card.classList.toggle('aberto');
        cab.querySelector('.it-seta').textContent = aberto ? '▾' : '▸';
        lembrar(ctx.id, card.dataset.item, aberto);
      }
    });

    el.addEventListener('change', async (ev) => {
      const t = ev.target;
      const o = itemDe(t); if (!o && !t.matches('[data-arquivo]')) return;
      if (t.matches('select[data-fase]')) {
        const anterior = o.fase;
        await gravarFase(o, t.value, () => { t.value = anterior; });
        return;
      }
      if (t.matches('input[data-chk]')) {
        const k = t.dataset.chk, antes = !!(o.checklistChecks || {})[k];
        o.checklistChecks = { ...(o.checklistChecks || {}), [k]: t.checked };
        t.closest('.it-chk').classList.toggle('feito', t.checked);
        const { total, feitos } = progressoChecklist(o);
        const prog = t.closest('.it-card').querySelector('[data-progresso]');
        prog.innerHTML = '<span class="it-barra"><i style="width:' + Math.round(feitos / total * 100) + '%"></i></span> ' + feitos + '/' + total + ' no checklist';
        try { await u.apiPost('atualizar-agente', { taskId: o.id, checklistChecks: o.checklistChecks }); }
        catch (e) {
          if (e.message !== 'sessao') u.toast('Não deu para salvar o checklist. ' + u.erro(e), true);
          o.checklistChecks = { ...o.checklistChecks, [k]: antes }; t.checked = antes; t.closest('.it-chk').classList.toggle('feito', antes);
          const r = progressoChecklist(o);
          prog.innerHTML = '<span class="it-barra"><i style="width:' + Math.round(r.feitos / r.total * 100) + '%"></i></span> ' + r.feitos + '/' + r.total + ' no checklist';
        }
        return;
      }
      if (t.matches('[data-arquivo]')) {
        const arq = t.files && t.files[0]; if (!arq) return;
        const card = t.closest('[data-item]'), alvo = buscar(card.dataset.item), status = card.querySelector('[data-anexo-status]'), botao = card.querySelector('[data-anexar]');
        if (arq.size > MAX_ANEXO_BYTES) { u.toast('Arquivo maior que 4 MB — não deu para anexar.', true); t.value = ''; return; }
        status.textContent = 'Enviando…'; botao.disabled = true;
        try {
          const dados = await u.lerArquivo(arq);
          const r = await u.apiPost('anexar-arquivo-implantacao', { id: alvo.id, ...dados });
          alvo.anexos = (alvo.anexos || []).concat([r.anexo]);
          card.querySelector('[data-anexos]').innerHTML = anexosHtml(alvo, true);
          u.toast('Arquivo anexado.');
        } catch (e) {
          if (e.message !== 'sessao') u.toast(u.erro(e), true);
          status.textContent = ''; botao.disabled = false; t.value = '';
        }
      }
    });

    const add = el.querySelector('#it-add');
    if (add && !(extra && extra.buscar)) add.onclick = () => abrirModalAdicionar(ctx);
    const addAg = el.querySelector('#it-add-ag');
    if (addAg && HP.componentes.agentes) addAg.onclick = () => HP.componentes.agentes.adicionar(ctx);
  }

  // ── Adicionar item ──────────────────────────────────────────────────────────
  /** Passa um item para outro CNPJ do grupo (o item é o mesmo; só muda de qual projeto ele é). */
  function abrirModalMover(ctx, item, unidades, ehOrigem) {
    const destinos = unidades.filter((x) => !ehOrigem(x.id));
    if (!destinos.length) { u.toast('Não há outro CNPJ do grupo que você possa alterar.', true); return; }
    HP.modal({
      titulo: 'Mover item para outro CNPJ', largura: 520,
      corpo: '<div class="hp-dica" style="margin-bottom:10px"><b>' + esc(tituloSolucao(item)) + '</b>. As reuniões já agendadas para este item continuam ligadas a ele.</div>'
        + '<div class="hp-campo"><label>Passar para o CNPJ</label><select class="hp-sel" id="it-mv-destino">' + destinos.map((x) => '<option value="' + esc(x.id) + '">' + esc(rotuloUnidade(x).replace('🏢 ', '').replace(' ⭐', '') + ' — ' + x.cliente) + '</option>').join('') + '</select></div>',
      botoes: [
        { texto: 'Cancelar', aoClicar: ({ fechar }) => fechar() },
        {
          texto: 'Mover', classe: 'prim',
          aoClicar: async ({ el: fundo, fechar, botao }) => {
            botao.disabled = true; botao.textContent = 'Movendo…';
            try {
              await u.apiPost('grupo-hub', { op: 'mover-item', itemId: item.id, paraId: fundo.querySelector('#it-mv-destino').value });
              fechar(); u.toast('Item movido.');
              await manterRolagem(() => ctx.recarregar({ aba: true }));
            } catch (e) {
              if (e.message !== 'sessao') u.toast(u.erro(e), true);
              botao.disabled = false; botao.textContent = 'Mover';
            }
          },
        },
      ],
    });
  }

  function abrirModalAdicionar(ctx, unidades) {
    const padrao = ctx.trilha === 'waipe' ? 'Deploy' : 'Gestor';
    const m = HP.modal({
      titulo: unidades ? 'Adicionar item a um CNPJ do grupo' : 'Adicionar item ao projeto', largura: 560,
      corpo: (unidades ? '<div class="hp-campo"><label>CNPJ</label><select class="hp-sel" id="it-n-unidade">' + unidades.map((x) => '<option value="' + esc(x.id) + '"' + (x.id === ctx.id ? ' selected' : '') + '>' + esc(rotuloUnidade(x).replace('🏢 ', '').replace(' ⭐', '') + ' — ' + x.cliente) + '</option>').join('') + '</select></div>' : '')
        + '<div class="hp-form2"><div class="hp-campo"><label>Produto</label><select class="hp-sel" id="it-n-produto">'
        + K.PRODUTOS_SOLUCAO.map((p) => '<option value="' + esc(p) + '"' + (p === padrao ? ' selected' : '') + '>' + esc(p) + '</option>').join('') + '</select></div>'
        + '<div class="hp-campo"><label>Plano / variação (opcional)</label><input class="hp-in" id="it-n-plano" list="it-n-planos" maxlength="80" placeholder="ex.: Básico, NFe Cloud, Sicoob"><datalist id="it-n-planos">'
        + PLANOS_SUGERIDOS.map((p) => '<option value="' + esc(p) + '">').join('') + '</datalist></div></div>'
        + '<div class="hp-campo"><label>Ambiente (opcional)</label><select class="hp-sel" id="it-n-variante"><option value="">—</option><option value="Nuvem">Nuvem</option><option value="Local">Local</option></select></div>'
        + '<div class="hp-campo"><label>Observações (opcional)</label><textarea class="hp-ta" id="it-n-obs" maxlength="500" rows="3"></textarea></div>'
        + '<div class="hp-dica" id="it-n-dica"></div>',
      botoes: [
        { texto: 'Cancelar', aoClicar: ({ fechar }) => fechar() },
        {
          texto: 'Salvar item', classe: 'prim',
          aoClicar: async ({ el: fundo, fechar, botao }) => {
            const g = (id) => fundo.querySelector(id);
            const produto = g('#it-n-produto').value;
            botao.disabled = true; botao.textContent = 'Salvando…';
            try {
              await u.apiPost('adicionar-item-implantacao', {
                id: g('#it-n-unidade') ? g('#it-n-unidade').value : ctx.projeto.id, produto, planoSugerido: semAspas(g('#it-n-plano').value).trim(),
                variante: g('#it-n-variante').value || null, observacoes: semAspas(g('#it-n-obs').value).trim(),
              });
              fechar();
              const destino = trilhaDe({ tipo: 'solucao', produto });
              u.toast('Item adicionado' + (destino !== ctx.trilha ? ' (aparece em ' + nomeTrilha(destino) + ').' : '.'));
              await manterRolagem(() => ctx.recarregar({ aba: true }));
            } catch (e) {
              if (e.message !== 'sessao') u.toast(u.erro(e), true);
              botao.disabled = false; botao.textContent = 'Salvar item';
            }
          },
        },
      ],
    });
    const raiz = m.el;
    const dica = () => {
      const destino = trilhaDe({ tipo: 'solucao', produto: raiz.querySelector('#it-n-produto').value });
      raiz.querySelector('#it-n-dica').textContent = destino === ctx.trilha ? '' : 'Este item será acompanhado em «' + nomeTrilha(destino) + '», não nesta trilha.';
    };
    raiz.querySelector('#it-n-produto').onchange = dica; dica();
    // aspas retas corrompem o estado do projeto no ClickUp: trocadas por aspas simples enquanto digita
    raiz.querySelectorAll('#it-n-plano,#it-n-obs').forEach((c) => c.addEventListener('input', () => { if (c.value.includes('"')) c.value = semAspas(c.value); }));
  }

  HP.registrarAba({ id: 'itens', titulo: 'Itens e agentes', icone: '🧩', ordem: 20, badge, render });
})();
