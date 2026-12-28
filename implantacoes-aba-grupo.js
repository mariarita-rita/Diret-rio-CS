// Aba "Grupo" do projeto aberto: matriz e filiais do mesmo cliente (um projeto por CNPJ) tocadas juntas.
// O quadro mostra UM cartão por grupo (o do principal) e conta UMA demanda; aqui o ISM vê as unidades, define o principal,
// junta ou tira unidades e iguala o gerente de contas. Servidor: ação `grupo-hub` (api/_lib/implantacoes-hub.js).
// Kickoff, cronograma, conversa e agenda ficam no projeto PRINCIPAL; itens, tributação e cobrança seguem em cada CNPJ.
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc;

  // ── Peças comuns às abas que mostram o grupo todo (Itens, Andamento, Agenda) ────────────────────────────────────────
  /** Rótulo curto de uma unidade: "(CGB)" do nome, ou Matriz/Sede, mais a ordem do CNPJ (0001-30). */
  function rotuloUnidade(un, comEmoji = true) {
    const m = /\(([^)]+)\)\s*$/.exec(un.cliente || '');
    const nome = m ? m[1].trim() : (/matriz/i.test(un.cliente) ? 'Matriz' : (/sede/i.test(un.cliente) ? 'Sede' : String(un.cliente || '').slice(0, 18)));
    const cnpj = un.cnpj && un.cnpj.length === 14 ? ' · ' + un.cnpj.slice(8, 12) + '-' + un.cnpj.slice(12) : '';
    return (comEmoji ? '🏢 ' : '') + nome + cnpj + (un.principal ? ' ⭐' : '');
  }
  /** Contexto de uma unidade do grupo: o do projeto aberto, trocando o projeto (id, contato e quem atende) pelo do CNPJ. */
  function ctxDaUnidade(ctx, un) {
    if (un.id === ctx.id) return ctx;
    return Object.assign(Object.create(ctx), { _base: ctx, id: un.id, projeto: Object.assign({}, un.projeto), podeEditar: !!un.editavel, somenteLeitura: !un.editavel });
  }
  // Uma leitura de itens/unidades serve todas as abas do projeto aberto (renovada quando o projeto recarrega ou fecha).
  let cacheDados = { id: null, em: 0, promessa: null };
  const limparCache = () => { cacheDados = { id: null, em: 0, promessa: null }; };
  function dados(ctx) {
    const agora = Date.now();
    if (cacheDados.promessa && cacheDados.id === ctx.id && agora - cacheDados.em < 8000) return cacheDados.promessa;
    const promessa = u.apiGet('grupo-hub', { op: 'itens', id: ctx.id }).then((d) => {
      // A agenda e o andamento dão nome aos itens dos outros CNPJs por aqui (itens de todas as unidades, de qualquer trilha).
      ctx._itensGrupo = (d.unidades || []).flatMap((un) => un.itens.map((item) => ({ item, unidade: un })));
      return d;
    });
    cacheDados = { id: ctx.id, em: agora, promessa };
    promessa.catch(limparCache);
    return promessa;
  }
  HP.on('recarregado', limparCache); HP.on('fechado', limparCache);
  /** O projeto é o principal de um grupo? (só ele junta as visões dos outros CNPJs.) */
  function grupoDoPrincipal(ctx) {
    const g = HP.host.grupoPorProjeto ? HP.host.grupoPorProjeto(ctx.id) : null;
    return g && g.principalId === ctx.id ? g : null;
  }
  HP.componentes.grupoUi = { rotuloUnidade, ctxDaUnidade, dados, grupoDoPrincipal };

  const MOTIVO = { mesmo_cnpj: 'mesmo CNPJ', mesma_raiz: 'mesma empresa (raiz do CNPJ)', nome_parecido: 'nome parecido' };

  /** Dados do grupo do projeto aberto, vindos do cartão do quadro (o do principal carrega a lista de unidades). */
  function grupoDoProjeto(ctx) {
    const h = HP.host;
    return h.grupoPorProjeto ? h.grupoPorProjeto(ctx.id) : null;
  }

  const faseNome = (f) => (f ? (HP.host.FASE_NOME[f] || f) : '—');

  async function chamar(corpo, msgOk) {
    try {
      const r = await u.apiPost('grupo-hub', corpo);
      u.toast(msgOk || 'Grupo atualizado.');
      await HP.recarregar({ aba: true });
      return r;
    } catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); return null; }
  }

  // ── Modal: escolher quais projetos juntar ────────────────────────────────────
  async function abrirSeletor(ctx, g) {
    let dados;
    try { dados = await u.apiGet('grupo-hub', { id: ctx.id }); } catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); return; }
    const parecidos = dados.parecidos || [];
    const todos = (dados.todos || []).filter((p) => !parecidos.some((x) => x.id === p.id));
    const escolhidos = new Set(g ? [] : parecidos.map((p) => p.id));
    let principalId = ctx.id;
    let busca = '';
    const linha = (p, motivo) => '<label class="gr-lin"><input type="checkbox" data-id="' + esc(p.id) + '"' + (escolhidos.has(p.id) ? ' checked' : '') + '>'
      + '<span class="gr-nome">' + esc(p.cliente) + '<small>' + (p.cnpj ? esc(u.cnpjFmt(p.cnpj)) : 'sem CNPJ') + ' · GC: ' + esc(p.csm || '—') + ' · ISM: ' + (p.ism.length ? esc(p.ism.join(', ')) : '—') + '</small></span>'
      + (motivo ? '<span class="selo amarelo" title="Por que o sistema sugere">sugerido: ' + esc(MOTIVO[motivo] || motivo) + '</span>' : '') + '</label>';
    const m = HP.modal({
      titulo: g ? 'Adicionar unidades ao grupo' : 'Agrupar com outros CNPJs', largura: 760,
      corpo: '<div class="hp-aviso">Cada CNPJ continua com o próprio projeto (itens, tributação, certificado e cobrança). O grupo só junta o acompanhamento: <b>1 cartão e 1 demanda</b> no quadro, e o mesmo gerente de contas em todas as unidades (o do projeto principal).</div>'
        + '<div class="hp-campo"><label>Buscar projeto</label><input class="hp-in" id="gr-busca" placeholder="Nome ou CNPJ…" autocomplete="off"></div>'
        + '<div id="gr-lista"></div>'
        + (g ? '' : '<div class="hp-campo" style="margin-top:10px"><label>Projeto principal do grupo</label><select class="hp-sel" id="gr-principal"></select><div class="hp-dica">Geralmente a Matriz. Dá para trocar depois.</div></div>'),
      botoes: [
        { texto: 'Cancelar', classe: 'sec', aoClicar: ({ fechar }) => fechar() },
        { texto: g ? 'Adicionar ao grupo' : 'Criar grupo', classe: 'prim', aoClicar: async ({ fechar, botao }) => {
          const ids = [...escolhidos];
          if (!ids.length) { u.toast('Escolha pelo menos um projeto.', true); return; }
          botao.disabled = true;
          let ok = true;
          if (g) { for (const id of ids) { const r = await u.apiPost('grupo-hub', { op: 'adicionar', id, grupoId: g.id }).catch((e) => { u.toast(u.erro(e), true); return null; }); if (!r) { ok = false; break; } } }
          else {
            const r = await u.apiPost('grupo-hub', { op: 'criar', ids: [ctx.id, ...ids], principalId }).catch((e) => { u.toast(u.erro(e), true); return null; });
            ok = !!r;
          }
          botao.disabled = false;
          if (ok) { u.toast(g ? 'Unidades adicionadas.' : 'Grupo criado.'); fechar(); await HP.recarregar({ aba: true }); }
        } },
      ],
    });
    const el = m.el;
    const nomeDe = (id) => (id === ctx.id ? ctx.projeto.cliente : ([...parecidos, ...(dados.todos || [])].find((p) => p.id === id) || {}).cliente || id);
    const atualizaPrincipal = () => {
      const sel = el.querySelector('#gr-principal'); if (!sel) return;
      const ids = [ctx.id, ...escolhidos];
      if (!ids.includes(principalId)) principalId = ctx.id;
      sel.innerHTML = ids.map((id) => '<option value="' + esc(id) + '"' + (id === principalId ? ' selected' : '') + '>' + esc(nomeDe(id)) + '</option>').join('');
      sel.onchange = () => { principalId = sel.value; };
    };
    const desenha = () => {
      const f = u.norm(busca);
      const ok = (p) => !f || u.norm(p.cliente).includes(f) || u.soDigitos(p.cnpj).includes(u.soDigitos(busca) || '§');
      const a = parecidos.filter(ok), b = todos.filter(ok).slice(0, 60);
      el.querySelector('#gr-lista').innerHTML =
        (a.length ? '<div class="hp-dica" style="margin:6px 0">Parecem do mesmo cliente</div>' + a.map((p) => linha(p, p.motivo)).join('') : '')
        + '<div class="hp-dica" style="margin:10px 0 6px">Outros projetos abertos' + (todos.length > 60 ? ' (mostrando 60; use a busca)' : '') + '</div>'
        + (b.length ? b.map((p) => linha(p)).join('') : '<div class="hp-vazio">Nenhum projeto encontrado.</div>');
      el.querySelectorAll('#gr-lista input[type=checkbox]').forEach((c) => { c.onchange = () => { if (c.checked) escolhidos.add(c.dataset.id); else escolhidos.delete(c.dataset.id); atualizaPrincipal(); }; });
    };
    el.querySelector('#gr-busca').oninput = (ev) => { busca = ev.target.value; desenha(); };
    desenha(); atualizaPrincipal();
  }

  // ── Aba ──────────────────────────────────────────────────────────────────────
  async function render(el, ctx) {
    const g = grupoDoProjeto(ctx);
    const edita = ctx.podeEditar;
    u.css('grupo', `
.gr-lin{display:flex;align-items:center;gap:10px;padding:8px 6px;border-bottom:1px solid #F2F4F7;cursor:pointer}
.gr-lin:hover{background:#F9FAFB}
.gr-nome{flex:1;font-size:12.5px;font-weight:600}
.gr-nome small{display:block;font-weight:500;color:var(--muted);font-size:11px;margin-top:2px}
.gr-tab td small{display:block;color:var(--muted);font-size:11px;margin-top:2px}
.gr-resumo{display:flex;gap:18px;flex-wrap:wrap;margin-bottom:10px;font-size:12.5px}
.gr-resumo b{font-size:15px}
.gr-resumo small{display:block;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.03em}
`);

    if (!g && ctx.projeto.grupo) {
      el.innerHTML = '<div class="hp-card"><h3>Grupo de CNPJs</h3><div class="hp-aviso atencao">Este projeto faz parte de um grupo, mas nenhuma unidade dele aparece nesta aba do painel (por exemplo, o grupo só tem itens em outra trilha ou já foi entregue há mais de 90 dias). Abra o projeto na outra aba para ver e alterar o grupo.</div></div>';
      return;
    }
    if (!g) {
      el.innerHTML = '<div class="hp-card"><h3>Grupo de CNPJs <span class="dica">matriz e filiais do mesmo cliente</span></h3>'
        + '<div class="hp-vazio" style="margin-bottom:12px">Este projeto não faz parte de um grupo.<br>Se o cliente tem outros CNPJs (matriz e filiais), junte-os para acompanhar tudo em <b>um cartão só</b>.</div>'
        + (edita ? '<div class="hp-acoes"><button class="btn prim" type="button" id="gr-novo">Agrupar com outros CNPJs</button></div>' : '<div class="hp-dica">Seu perfil só visualiza este projeto.</div>')
        + '</div>';
      if (edita) el.querySelector('#gr-novo').onclick = () => abrirSeletor(ctx, null);
      return;
    }

    const principal = g.unidades.find((x) => x.principal);
    const csmOpcoes = [...new Set(g.unidades.map((x) => x.csm).filter(Boolean))];
    const podeCsm = ctx.session && (ctx.session.nivel === 'gestao' || (ctx.session.nivel === 'csm' && principal && u.norm(principal.csm) === u.norm(ctx.session.csm)));
    el.innerHTML =
      '<div class="hp-card"><h3>Grupo de CNPJs <span class="dica">1 cartão e 1 demanda no quadro</span></h3>'
      + '<div class="gr-resumo">'
      + '<div><small>Unidades</small><b>' + g.total + '</b></div>'
      + '<div><small>Entregues</small><b>' + g.entregues + ' de ' + g.total + '</b></div>'
      + '<div><small>Itens</small><b>' + g.progresso.concluidos + ' de ' + g.progresso.total + '</b></div>'
      + '<div><small>Gerente de contas</small><b>' + (g.csmDivergente ? '<span style="color:var(--red)">divergente</span>' : esc(g.csms[0] || '—')) + '</b></div>'
      + '</div>'
      + (g.csmDivergente
        ? '<div class="hp-aviso atencao">As unidades estão com gerentes de contas diferentes (' + g.csms.map(esc).join(', ') + '). Todas as unidades de um grupo devem ter o mesmo.'
          + (podeCsm ? ' <span class="hp-linha" style="margin-top:8px"><select class="hp-sel" id="gr-csm" style="width:auto">' + csmOpcoes.map((c) => '<option' + (principal && principal.csm === c ? ' selected' : '') + '>' + esc(c) + '</option>').join('') + '</select><button class="btn peq prim" type="button" id="gr-igualar">Igualar em todas as unidades</button></span>' : ' A Gestão ou o gerente do projeto principal pode igualar.') + '</div>'
        : '')
      + '<table class="hp-tab gr-tab"><thead><tr><th>Unidade</th><th>Fase</th><th>Itens</th><th>Equipe</th><th>Painel</th><th></th></tr></thead><tbody>'
      + g.unidades.map((x) => '<tr' + (x.id === ctx.id ? ' style="background:#F9FAFB"' : '') + '>'
        + '<td><b>' + esc(x.cliente) + '</b>' + (x.principal ? ' <span class="selo azul" title="Kickoff, cronograma, conversa e agenda ficam neste projeto">⭐ Principal</span>' : '') + (x.id === ctx.id ? ' <span class="selo">você está aqui</span>' : '') + '<small>' + (x.cnpj ? esc(u.cnpjFmt(x.cnpj)) : 'sem CNPJ') + '</small></td>'
        + '<td>' + esc(faseNome(x.fase)) + (x.final ? ' ✅' : '') + '</td>'
        + '<td>' + (x.progresso ? x.progresso.concluidos + '/' + x.progresso.total : '—') + '</td>'
        + '<td>GC: ' + esc(x.csm || '—') + '<small>ISM: ' + (x.ism.length ? esc(x.ism.join(', ')) : '—') + '</small></td>'
        + '<td>' + (x.painelHub ? 'novo' : '<span class="selo amarelo" title="Esta unidade ainda está no painel antigo">antigo</span>') + '</td>'
        + '<td><div class="hp-acoes">' + (x.id !== ctx.id ? '<button class="hp-link" type="button" data-abrir="' + esc(x.id) + '">Abrir</button>' : '')
        + (edita && !x.principal ? '<button class="hp-link" type="button" data-principal="' + esc(x.id) + '">Tornar principal</button>' : '')
        + (edita ? '<button class="hp-link" type="button" style="color:var(--red)" data-remover="' + esc(x.id) + '">Tirar do grupo</button>' : '') + '</div></td></tr>').join('')
      + '</tbody></table>'
      + (edita ? '<div class="hp-acoes" style="margin-top:12px"><button class="btn peq" type="button" id="gr-add">+ Adicionar unidade</button></div>' : '')
      + '<div class="hp-dica" style="margin-top:10px">Itens, tributação, certificado e cobrança continuam por CNPJ (cada projeto). Kickoff, cronograma, conversa e agenda são do projeto principal. O prazo e os avisos valem pelo grupo todo, e o planejamento do dia considera o número de CNPJs.</div>'
      + '</div>';

    el.querySelectorAll('[data-abrir]').forEach((b) => { b.onclick = () => HP.abrir(b.dataset.abrir, { trilha: ctx.trilha, aba: 'grupo' }); });
    el.querySelectorAll('[data-principal]').forEach((b) => {
      b.onclick = async () => { if (u.confirmar('Tornar «' + (g.unidades.find((x) => x.id === b.dataset.principal) || {}).cliente + '» o projeto principal do grupo? O cartão do quadro, o kickoff e a conversa passam a ser dele.')) await chamar({ op: 'principal', id: b.dataset.principal }, 'Projeto principal alterado.'); };
    });
    el.querySelectorAll('[data-remover]').forEach((b) => {
      b.onclick = async () => {
        const un = g.unidades.find((x) => x.id === b.dataset.remover) || {};
        if (!u.confirmar('Tirar «' + un.cliente + '» do grupo? Ele volta a ter um cartão próprio no quadro.' + (g.total <= 2 ? '\n\nComo o grupo ficaria com 1 projeto, ele será desfeito.' : ''))) return;
        await chamar({ op: 'remover', id: b.dataset.remover }, 'Unidade tirada do grupo.');
      };
    });
    if (el.querySelector('#gr-add')) el.querySelector('#gr-add').onclick = () => abrirSeletor(ctx, g);
    if (el.querySelector('#gr-igualar')) el.querySelector('#gr-igualar').onclick = async () => {
      const csm = el.querySelector('#gr-csm').value;
      if (u.confirmar('Passar todas as unidades do grupo para o gerente de contas «' + csm + '»?')) await chamar({ op: 'csm', id: ctx.id, csm }, 'Gerente de contas igualado.');
    };
  }

  HP.registrarAba({
    id: 'grupo', titulo: 'Grupo', icone: '🏢', ordem: 15,
    visivel: (ctx) => !!(ctx.projeto && ctx.projeto.painelHub !== false),
    badge: (ctx) => { const g = grupoDoProjeto(ctx); return g ? g.total + ' CNPJs' : null; },
    render,
  });
})();
