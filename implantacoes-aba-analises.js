// Aba "Análises" do projeto aberto (CS Hub): análises que a implantação abriu para o time técnico (ClickUp · Análises - ISSUE,
// origem Implantação), situação resumida de cada uma e o pedido de uma nova (padrão do backup de Cancelamentos).
// O ISM gerencia a análise aqui mesmo (status, comentários, envio ao Jira); o detalhe completo continua no monitoramento.
// Servidor: api/_lib/implantacoes-analises.js.
// Oferece às outras abas:
//   HubProjeto.componentes.analisesResumo(el, ctx)   → cartão "Análises abertas" (usado na aba Andamento)
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc;

  u.css('analises', `
.ana-tab td{vertical-align:top}
.ana-tab tr.enc td{background:#FAFBFC}
.ana-tab tr.enc td b{color:#475467;font-weight:700}
.ana-sub{margin-top:3px;font-size:11px;color:var(--muted)}
.ana-filtros{display:flex;gap:6px;align-items:center;margin:0 0 10px;flex-wrap:wrap}
.ana-filtros .hp-chip.on{background:var(--primary-50);border-color:var(--primary-100);color:var(--primary-dark)}
.ana-res li{display:flex;gap:8px;align-items:flex-start;justify-content:space-between}
.ana-res li b{font-size:12.5px}
.ana-modal .hp-campo{margin-bottom:9px}
.ana-modal details{margin:4px 0 10px;border:1px solid var(--border);border-radius:8px;padding:8px 12px;background:#FAFBFC}
.ana-modal summary{cursor:pointer;font-size:12px;font-weight:700;color:#344054}
.ana-msg{margin-top:8px;font-size:12px}
.ana-msg.erro{color:var(--red);font-weight:600}
.ana-ok{text-align:center;padding:12px 4px}
.ana-ok .grande{font-size:34px}
.ana-ger-cab{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.ana-ger .hp-card{margin-bottom:10px}
.ana-coms{max-height:300px;overflow:auto;display:flex;flex-direction:column;gap:8px}
.ana-com{border:1px solid var(--border);border-radius:8px;padding:8px 10px;background:#fff}
.ana-com.jira{background:#F5F8FF;border-color:#C7D7FE}
.ana-com.painel{background:#F6FEF9;border-color:#B7E4C7}
.ana-com-cab{display:flex;gap:8px;align-items:center;font-size:11.5px;color:var(--muted);margin-bottom:4px}
.ana-com-cab b{color:var(--text)}
.ana-com-txt{font-size:12.5px;line-height:1.45;word-break:break-word}
.ana-ger-acoes{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:8px}
.ana-ger-acoes label{font-size:12px;display:flex;gap:6px;align-items:center}
`);

  // ── Dados (um por projeto aberto; o servidor também guarda 40 s para poupar a cota do ClickUp) ──
  const dados = new Map(); // id do projeto -> { valor, erro, promessa, em }
  const FRESCO_MS = 30 * 1000;

  function obter(ctx, forcar) {
    let e = dados.get(ctx.id);
    if (!e) { e = { valor: null, erro: null, promessa: null, em: 0 }; dados.set(ctx.id, e); }
    if (e.promessa && !forcar) return e.promessa;
    if (e.valor && !forcar && Date.now() - e.em < FRESCO_MS) return Promise.resolve(e.valor);
    const p = u.apiGet('analises-implantacao', forcar ? { id: ctx.id, atualizar: '1' } : { id: ctx.id })
      .then((r) => { e.valor = r; e.erro = null; e.em = Date.now(); return r; })
      .catch((err) => { e.erro = err; throw err; })
      .finally(() => { if (e.promessa === p) e.promessa = null; });
    e.promessa = p;
    return p;
  }

  const linkSeguro = (url) => (/^https?:\/\//i.test(String(url || '')) ? String(url) : '');
  const diasTxt = (a) => (a.dias == null ? '' : a.aberta ? (a.dias === 0 ? 'aberta hoje' : u.plural(a.dias, 'dia', 'dias') + ' em aberto') : 'levou ' + u.plural(a.dias, 'dia', 'dias'));

  // Espelha o status do ClickUp (nome e cor da lista): as automações do Jira movem esses status. O agrupamento
  // (Abertas/Aprovadas) continua só nos filtros e no selo da aba.
  function selo(a) {
    const dica = 'Status no ClickUp. Situação resumida: ' + a.situacaoRotulo;
    const cor = /^#[0-9a-f]{6}$/i.test(String(a.statusCor || '')) ? a.statusCor : '';
    if (!cor) return '<span class="selo ' + esc(a.situacaoCor) + '" title="' + esc(dica) + '">' + esc(a.statusRotulo || a.situacaoRotulo) + '</span>';
    const n = parseInt(cor.slice(1), 16);
    const claro = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 170;
    return '<span class="selo" style="background:' + cor + ';border-color:' + cor + ';color:' + (claro ? '#1D2939' : '#fff') + ';text-transform:uppercase;font-size:10.5px;letter-spacing:.02em" title="' + esc(dica) + '">' + esc(a.statusRotulo) + '</span>';
  }

  function linha(a) {
    const jira = a.jira
      ? (linkSeguro(a.jiraUrl) ? '<a href="' + esc(linkSeguro(a.jiraUrl)) + '" target="_blank" rel="noopener">' + esc(a.jira) + '</a>' : esc(a.jira))
        + (a.jiraStatus ? '<div class="ana-sub">' + esc(a.jiraStatus) + '</div>' : '')
      : '<span class="hp-dica">—</span>';
    const sub = [a.assunto ? esc(a.assunto) : '', a.aberta ? 'aberta em ' + u.dataBr(a.criadaEm) : 'aberta em ' + u.dataBr(a.criadaEm) + (a.fechadaEm ? ', encerrada em ' + u.dataBr(a.fechadaEm) : ''), esc(diasTxt(a)), a.solicitante ? 'por ' + esc(a.solicitante) : ''].filter(Boolean).join(' · ');
    return '<tr class="' + (a.aberta ? '' : 'enc') + '"><td><b>' + esc(a.nome) + '</b>'
      + (a.vinculo === 'cliente' ? ' <span class="selo" title="Card sem marca de projeto (aberto fora do painel): ligado pelo ID Núcleo ou CNPJ do cliente.">do cliente</span>' : '')
      + '<div class="ana-sub">' + sub + '</div></td>'
      + '<td><span class="selo">' + esc(a.tipo || '—') + '</span></td><td>' + esc(a.produto || '—') + '</td><td>' + selo(a) + '</td><td>' + jira + '</td>'
      + '<td style="white-space:nowrap"><button class="btn peq prim" type="button" data-gerir="' + esc(a.id) + '">Gerenciar</button>'
      + (linkSeguro(a.url) ? '<div class="ana-sub"><a href="' + esc(a.url) + '" target="_blank" rel="noopener">Abrir no ClickUp ↗</a></div>' : '') + '</td></tr>';
  }

  // ── Cartão de resumo (Andamento) ────────────────────────────────────────────
  HP.componentes.analisesResumo = (el, ctx) => {
    const moldura = (corpo) => '<div class="hp-card"><h3>Análises abertas pela implantação <span class="dica">ClickUp · Análises - ISSUE</span>'
      + '<button class="hp-link" type="button" style="margin-left:auto" data-ver>Ver todas →</button></h3>' + corpo + '</div>';
    const ligar = () => { const b = el.querySelector('[data-ver]'); if (b) b.onclick = () => ctx.irParaAba('analises'); };
    el.innerHTML = moldura('<div class="hp-dica">Carregando…</div>'); ligar();
    obter(ctx).then((r) => {
      if (HP.ctx !== ctx || !el.isConnected) return;
      const abertas = r.analises.filter((a) => a.aberta).slice(0, 3);
      el.innerHTML = moldura(r.aviso ? '<div class="hp-dica">' + esc(r.aviso) + '</div>'
        : abertas.length ? '<ul class="hp-item-lista ana-res">' + abertas.map((a) => '<li><span><b>' + esc(a.nome) + '</b><div class="ana-sub">' + esc(diasTxt(a)) + (a.jira ? ' · ' + esc(a.jira) : '') + '</div></span>' + selo(a) + '</li>').join('') + '</ul>'
          : '<div class="hp-vazio">Nenhuma análise aberta' + (r.aprovadas ? ' (' + u.plural(r.aprovadas, 'aprovada', 'aprovadas') + ')' : '') + '.</div>');
      ligar();
    }).catch((e) => {
      if (HP.ctx !== ctx || !el.isConnected || (e && e.message === 'sessao')) return;
      el.innerHTML = moldura('<div class="hp-erro">Não foi possível ler as análises. ' + esc(u.erro(e)) + '</div>'); ligar();
    });
  };

  // ── Aba ─────────────────────────────────────────────────────────────────────
  async function desenhar(el, ctx, filtro) {
    el.innerHTML = '<div class="hp-carregando">Carregando análises…</div>';
    let r;
    try { r = await obter(ctx); } catch (e) {
      if (e && e.message === 'sessao') return;
      if (HP.ctx !== ctx || !el.isConnected) return;
      el.innerHTML = '<div class="hp-erro">Não foi possível ler as análises: ' + esc(u.erro(e)) + ' <button class="btn peq" type="button" data-tentar>Tentar de novo</button></div>';
      el.querySelector('[data-tentar]').onclick = () => desenhar(el, ctx, filtro);
      return;
    }
    if (HP.ctx !== ctx || !el.isConnected) return;
    HP.atualizarAbas();

    const todas = r.analises;
    const visiveis = filtro === 'abertas' ? todas.filter((a) => a.aberta) : filtro === 'aprovadas' ? todas.filter((a) => a.situacao === 'aprovada') : todas;
    const podeSolicitar = ctx.podeEditar && r.podeSolicitar && !r.aviso;
    const dicaBotao = !ctx.podeEditar || !r.podeSolicitar ? 'Só o ISM, a gestão e o gerente de contas do projeto pedem análise.' : (r.aviso || '');
    const chip = (id, texto, n) => '<button type="button" class="hp-chip' + (filtro === id ? ' on' : '') + '" data-f="' + id + '">' + texto + ' (' + n + ')</button>';

    el.innerHTML =
      (!ctx.podeEditar ? '<div class="hp-aviso">👁️ Você vê as análises deste projeto. Só o ISM, a gestão e o gerente de contas do projeto pedem uma nova.</div>' : '')
      + (r.aviso ? '<div class="hp-aviso atencao">' + esc(r.aviso) + '</div>' : '')
      + '<div class="hp-card"><h3>Análises abertas pela implantação <span class="dica">ClickUp · Análises - ISSUE · origem Implantação</span>'
      + '<span style="margin-left:auto;display:flex;gap:8px;align-items:center">'
      + '<button class="btn peq" type="button" data-atualizar title="Reler do ClickUp">↻</button>'
      + '<a class="btn peq sec" target="_blank" rel="noopener" href="' + esc(r.monitoramentoUrl) + '">Abrir monitoramento ↗</a>'
      + '<button class="btn peq prim" type="button" data-solicitar ' + (podeSolicitar ? '' : 'disabled') + ' title="' + esc(dicaBotao) + '">+ Solicitar análise</button></span></h3>'
      + (todas.length ? '<div class="ana-filtros">' + chip('todas', 'Todas', todas.length) + chip('abertas', 'Abertas', r.abertas) + chip('aprovadas', 'Aprovadas', r.aprovadas) + '</div>' : '')
      + (visiveis.length
        ? '<table class="hp-tab ana-tab"><thead><tr><th>Assunto</th><th>Tipo</th><th>Produto</th><th>Situação</th><th>Jira</th><th></th></tr></thead><tbody>' + visiveis.map(linha).join('') + '</tbody></table>'
        : '<div class="hp-vazio">' + (todas.length ? 'Nenhuma análise neste filtro.' : 'Nenhuma análise aberta pela implantação para este cliente.') + '</div>')
      + '<div class="hp-dica" style="margin-top:10px">Use <b>Gerenciar</b> para mudar o status, comentar e enviar o comentário ao Jira. Os comentários do Jira aparecem ali também (marcados como Jira).</div></div>';

    el.querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => desenhar(el, ctx, b.dataset.f); });
    el.querySelector('[data-atualizar]').onclick = async () => {
      try { await obter(ctx, true); } catch (e) { if (e && e.message !== 'sessao') u.toast(u.erro(e), true); return; }
      desenhar(el, ctx, filtro);
    };
    el.querySelectorAll('[data-gerir]').forEach((b) => {
      b.onclick = () => abrirGestao(ctx, b.dataset.gerir, async () => {
        try { await obter(ctx, true); } catch (_) { /* a lista volta a tentar ao reabrir */ }
        if (HP.ctx === ctx && el.isConnected) desenhar(el, ctx, filtro);
        HP.atualizarAbas();
      });
    });
    el.querySelector('[data-solicitar]').onclick = () => abrirSolicitacao(ctx, async () => {
      try { await obter(ctx, true); } catch (_) { /* a lista volta a tentar ao reabrir */ }
      if (HP.ctx === ctx && el.isConnected) desenhar(el, ctx, filtro);
      HP.atualizarAbas();
    });
  }


  // ── Gerenciar a análise (status, comentários e envio ao Jira): o ISM faz o que o analista fazia no ClickUp ──
  const ORIGEM_ROTULO = { jira: 'Jira', painel: 'Painel', clickup: 'ClickUp' };
  async function abrirGestao(ctx, analiseId, aoMudar) {
    const m = HP.modal({
      titulo: 'Gerenciar análise', largura: 820,
      corpo: '<div class="hp-carregando">Carregando…</div>',
      botoes: [{ texto: 'Fechar', aoClicar: ({ fechar }) => fechar() }],
    });
    const corpoEl = m.el.querySelector('.corpo');

    async function carregar() {
      let d;
      try { d = await u.apiGet('analise-detalhe-implantacao', { id: ctx.id, analiseId }); } catch (e) {
        if (e && e.message === 'sessao') { m.fechar(); return; }
        corpoEl.innerHTML = '<div class="hp-erro">' + esc(u.erro(e)) + '</div>';
        return;
      }
      if (!m.el.isConnected) return;
      desenharGestao(d);
    }

    function desenharGestao(d) {
      const a = d.analise;
      const podeAgir = ctx.podeEditar && d.podeGerenciar;
      const jiraLink = a.jira ? (linkSeguro(a.jiraUrl) ? '<a href="' + esc(a.jiraUrl) + '" target="_blank" rel="noopener">' + esc(a.jira) + ' ↗</a>' : esc(a.jira)) : '<span class="hp-dica">sem issue no Jira ainda</span>';
      const coms = d.comentarios.length
        ? d.comentarios.map((c) => '<div class="ana-com ' + esc(c.origem) + '"><div class="ana-com-cab"><b>' + esc(c.autor || '—') + '</b><span class="selo">' + esc(ORIGEM_ROTULO[c.origem] || 'ClickUp') + '</span><span>' + esc(u.dataHoraCompleta(c.data)) + '</span></div><div class="ana-com-txt">' + u.md(c.texto) + '</div></div>').join('')
        : '<div class="hp-vazio">Nenhum comentário ainda.</div>';
      const jiraCaixa = d.jira.chave
        ? '<label title="' + esc(d.jira.aviso || '') + '"><input type="checkbox" id="ag-jira" ' + (d.jira.pode ? 'checked' : 'disabled') + '> Enviar também ao Jira (' + esc(d.jira.chave) + ')</label>'
        : '';
      corpoEl.innerHTML = '<div class="ana-ger">'
        + '<div class="ana-ger-cab"><b>' + esc(a.nome) + '</b>' + selo(a) + '<span>' + jiraLink + '</span>'
        + (linkSeguro(a.url) ? '<a href="' + esc(a.url) + '" target="_blank" rel="noopener" style="margin-left:auto">Abrir no ClickUp ↗</a>' : '') + '</div>'
        + '<div class="hp-dica" style="margin:-6px 0 10px">Status no ClickUp: <b>' + esc(a.statusRotulo) + '</b>' + (a.jiraStatus ? ' · Jira: ' + esc(a.jiraStatus) : '') + '</div>'
        + (!podeAgir ? '<div class="hp-aviso">👁️ Você vê esta análise. Só o ISM, a gestão e o gerente de contas do projeto mudam o status e comentam.</div>' : '')
        + (podeAgir && d.statusOpcoes.length
          ? '<div class="hp-card"><h3>Status</h3><div class="ana-ger-acoes" style="margin-top:0"><select class="hp-sel" id="ag-status"><option value="">Mudar para…</option>'
            + d.statusOpcoes.map((o) => '<option value="' + esc(o.valor) + '">' + esc(o.rotulo) + '</option>').join('') + '</select>'
            + '<button class="btn peq prim" type="button" data-mudar>Alterar status</button></div>'
            + '<div class="hp-dica" style="margin-top:6px">Altera o status do card no ClickUp. Os status do time técnico seguem pela automação.</div></div>'
          : '')
        + '<div class="hp-card"><h3>Comentários (' + d.comentarios.length + ') <button class="btn peq" type="button" style="margin-left:auto" data-recarregar title="Reler">↻</button></h3><div class="ana-coms">' + coms + '</div></div>'
        + (podeAgir
          ? '<div class="hp-card"><h3>Novo comentário</h3>'
            + '<textarea class="hp-ta" id="ag-texto" rows="4" maxlength="4000" placeholder="Escreva o comentário…"></textarea>'
            + '<div class="ana-ger-acoes"><input type="file" id="ag-arq">' + jiraCaixa + '<button class="btn peq prim" type="button" data-comentar style="margin-left:auto">Comentar</button></div>'
            + '<div class="hp-dica" style="margin-top:6px">Arquivos até ' + Math.round(d.maxAnexoDireto / 1048576) + ' MB seguem anexados ao card (e à issue, se marcada). Maiores vão para o Google Drive e o comentário leva o link.'
            + (d.jira.aviso ? ' <b>' + esc(d.jira.aviso) + '</b>' : '') + '</div>'
            + '<div class="ana-msg" id="ag-msg"></div></div>'
          : '')
        + '</div>';

      const q = (id) => corpoEl.querySelector('#ag-' + id);
      const msg = (t, erroMsg) => { const el = q('msg'); if (!el) return; el.className = 'ana-msg' + (erroMsg ? ' erro' : ''); el.textContent = t || ''; };
      corpoEl.querySelector('[data-recarregar]').onclick = carregar;

      const btnMudar = corpoEl.querySelector('[data-mudar]');
      if (btnMudar) btnMudar.onclick = async () => {
        const sel = q('status');
        if (!sel.value) { u.toast('Escolha o novo status.', true); return; }
        const rotulo = sel.options[sel.selectedIndex].text;
        if (['cancelado', 'finalizado', 'entregar'].includes(sel.value) && !u.confirmar('Mudar a análise para «' + rotulo + '»?')) return;
        btnMudar.disabled = true;
        try {
          await u.apiPost('analise-status-implantacao', { id: ctx.id, analiseId, status: sel.value });
          u.toast('Status alterado.');
          aoMudar();
          await carregar();
        } catch (e) {
          if (e && e.message === 'sessao') { m.fechar(); return; }
          btnMudar.disabled = false;
          u.toast(u.erro(e), true);
        }
      };

      async function subirNoDrive(arq) {
        const ab = await u.apiPost('analise-drive-implantacao', { id: ctx.id, nome: arq.name, mime: arq.type, tamanho: arq.size });
        const resp = await new Promise((ok, falha) => {
          const xhr = new XMLHttpRequest();
          xhr.open('PUT', ab.url);
          xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) msg('Enviando o arquivo ao Drive… ' + Math.round((ev.loaded * 100) / ev.total) + '%'); };
          xhr.onload = () => { let corpo = null; try { corpo = JSON.parse(xhr.responseText); } catch (_) { /* sem corpo */ } ok({ status: xhr.status, corpo }); };
          xhr.onerror = xhr.onabort = xhr.ontimeout = () => falha(new Error('Sem conexão ao enviar o arquivo. Tente de novo.'));
          xhr.send(arq);
        });
        if (resp.status < 200 || resp.status >= 300 || !resp.corpo || !resp.corpo.id) throw new Error('O Google não confirmou o arquivo. Tente de novo.');
        return { id: resp.corpo.id, nome: arq.name };
      }

      const btnCom = corpoEl.querySelector('[data-comentar]');
      if (btnCom) btnCom.onclick = async () => {
        const texto = q('texto').value.trim();
        const arq = q('arq').files[0] || null;
        if (!texto && !arq) { msg('Escreva o comentário ou escolha um arquivo.', true); return; }
        const corpo = { id: ctx.id, analiseId, texto, jira: !!(q('jira') && q('jira').checked) };
        btnCom.disabled = true;
        msg(arq && arq.size > d.maxAnexoDireto ? 'Enviando o arquivo ao Drive…' : 'Enviando…');
        try {
          if (arq) { if (arq.size <= d.maxAnexoDireto) corpo.arquivo = await u.lerArquivo(arq); else corpo.arquivosDrive = [await subirNoDrive(arq)]; }
          const r = await u.apiPost('analise-comentar-implantacao', corpo);
          if (r.jira && r.jira.pedido && !r.jira.enviado) u.toast('Comentário salvo no ClickUp, mas não foi ao Jira: ' + r.jira.motivo, true);
          else u.toast(r.jira && r.jira.enviado ? 'Comentário enviado ao ClickUp e ao Jira.' : 'Comentário enviado.');
          await carregar();
        } catch (e) {
          if (e && e.message === 'sessao') { m.fechar(); return; }
          btnCom.disabled = false;
          msg(u.erro(e), true);
        }
      };
    }
    carregar();
  }

  // ── Solicitar análise (modal; mesmo desenho do backup de Cancelamentos: dados já preenchidos, editáveis) ──
  async function abrirSolicitacao(ctx, aoCriar) {
    const m = HP.modal({
      titulo: 'Solicitar análise ao time técnico', largura: 780,
      corpo: '<div class="hp-carregando">Carregando dados do cliente…</div>',
      botoes: [
        { texto: 'Cancelar', aoClicar: ({ fechar }) => fechar() },
        { texto: 'Criar solicitação', classe: 'prim', aoClicar: () => enviar() },
      ],
    });
    const corpoEl = m.el.querySelector('.corpo');
    const rodape = m.el.querySelector('footer');
    const btnOk = rodape.querySelector('[data-b="1"]');
    btnOk.disabled = true;

    let p;
    try { p = await u.apiGet('previa-analise-implantacao', { id: ctx.id }); } catch (e) {
      if (e && e.message === 'sessao') { m.fechar(); return; }
      corpoEl.innerHTML = '<div class="hp-erro">' + esc(u.erro(e)) + '</div>';
      return;
    }
    const d = p.dados, op = p.opcoes;
    const sel = (id, lista, atual, vazio) => '<select class="hp-sel" id="sa-' + id + '">' + (vazio ? '<option value="">' + esc(vazio) + '</option>' : '')
      + lista.map((x) => { const v = typeof x === 'string' ? x : x.id, t = typeof x === 'string' ? x : x.rotulo; return '<option value="' + esc(v) + '"' + (v === atual ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('') + '</select>';
    const campo = (rot, html) => '<div class="hp-campo"><label>' + rot + '</label>' + html + '</div>';
    const inp = (id, valor, extra) => '<input class="hp-in" id="sa-' + id + '" value="' + esc(valor || '') + '" ' + (extra || '') + '>';

    corpoEl.innerHTML = '<div class="ana-modal">'
      + '<div class="hp-aviso">Abre um card em <b>Análises - ISSUE</b> (origem <b>Implantação</b>) e o passa para <b>aguardando jira</b>, que cria a issue no Jira. O link fica registrado nos comentários do projeto.</div>'
      + (p.abertas.length ? '<div class="hp-aviso atencao">Este projeto já tem ' + u.plural(p.abertas.length, 'análise aberta', 'análises abertas') + ': '
        + p.abertas.slice(0, 3).map((a) => '<a href="' + esc(a.url) + '" target="_blank" rel="noopener">' + esc(a.nome) + '</a> (' + esc(a.situacaoRotulo.toLowerCase()) + ')').join('; ') + '. Confira antes de abrir outra.</div>' : '')
      + '<div class="hp-form2">' + campo('Assunto *', sel('assunto', op.assuntos, '', 'Escolha o assunto…')) + campo('Tipo de solicitação *', sel('tipo', op.tipos, '', 'Escolha…')) + '</div>'
      + campo('Título * <span class="hp-dica">curto, aparece no card e no Jira</span>', inp('titulo', '', 'maxlength="120" placeholder="Ex.: Erro ao importar clientes em lote"'))
      + '<div class="hp-form2">' + campo('Produto *', sel('produto', op.produtos, d.produto, 'Escolha…')) + campo('Ambiente *', sel('ambiente', op.ambientes, d.ambiente, 'Escolha…')) + '</div>'
      + campo('Prioridade *', sel('prioridade', op.prioridades, 'Normal'))
      + campo('Descrição *', '<textarea class="hp-ta" id="sa-descricao" rows="6" maxlength="8000" placeholder="Descreva o pedido com detalhes."></textarea><div class="hp-dica" id="sa-dica"></div>')
      + '<div class="hp-form2">' + campo('Contato do cliente *', inp('contato-nome', d.contatoNome, 'placeholder="Nome"')) + campo('E-mail do contato *', inp('contato-email', d.contatoEmail, 'type="email"')) + '</div>'
      + campo('WhatsApp do contato * <span class="hp-dica">com DDD</span>', inp('contato-whats', d.contatoWhats))
      + '<details><summary>Dados do cliente (do LondriConnect; edite se estiver errado)</summary><div style="margin-top:10px">'
      + '<div class="hp-form2">' + campo('Razão social', inp('razao', d.razao)) + campo('CNPJ / CPF <span class="hp-dica">do projeto</span>', inp('cnpj', d.cnpjFormatado || d.cnpj, 'disabled')) + '</div>'
      + '<div class="hp-form2">' + campo('ID Núcleo <span class="hp-dica">do projeto</span>', inp('idnucleo', d.idNucleo, 'disabled')) + campo('Versão do sistema', inp('versao', d.versao)) + '</div>'
      + '<div class="hp-form2">' + campo('Nº de série', inp('serie', d.nrSerie)) + campo('E-mail de login', inp('login', d.emailLogin)) + '</div>'
      + '</div></details>'
      + '<div class="ana-msg" id="sa-msg"></div></div>';
    if (p.aviso) corpoEl.querySelector('#sa-msg').innerHTML = '<span class="ana-msg erro">' + esc(p.aviso) + '</span>';
    btnOk.disabled = !!p.aviso;

    const q = (id) => corpoEl.querySelector('#sa-' + id);
    const msg = (t, erro) => { const el = corpoEl.querySelector('#sa-msg'); el.className = 'ana-msg' + (erro ? ' erro' : ''); el.textContent = t || ''; };
    q('assunto').onchange = () => {
      const a = op.assuntos.find((x) => x.id === q('assunto').value);
      if (!a) { q('dica').textContent = ''; return; }
      if (a.tipo) q('tipo').value = a.tipo;
      if (a.ambiente) q('ambiente').value = a.ambiente;
      q('dica').textContent = a.dica ? 'O que informar: ' + a.dica : '';
    };

    async function enviar(repetir) {
      const v = (id) => q(id).value.trim();
      const corpo = {
        id: ctx.id, assunto: v('assunto'), titulo: v('titulo'), descricao: v('descricao'), produto: v('produto'), ambiente: v('ambiente'),
        tipoSolicitacao: v('tipo'), prioridade: v('prioridade'), razao: v('razao'), versao: v('versao'), nrSerie: v('serie'), emailLogin: v('login'),
        contatoNome: v('contato-nome'), contatoEmail: v('contato-email'), contatoWhats: v('contato-whats'),
      };
      if (repetir === true) corpo.repetir = true;
      const falta = !corpo.assunto ? 'Escolha o assunto.' : !corpo.tipoSolicitacao ? 'Escolha o tipo de solicitação.' : corpo.titulo.length < 5 ? 'Escreva um título curto (mínimo 5 letras).'
        : !corpo.produto ? 'Escolha o produto.' : !corpo.ambiente ? 'Escolha o ambiente (Nuvem ou Local).' : corpo.descricao.length < 20 ? 'Descreva o pedido com mais detalhes (mínimo 20 letras).'
        : corpo.contatoNome.length < 2 ? 'Informe o nome do contato do cliente.' : !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(corpo.contatoEmail) ? 'Informe um e-mail válido do contato.'
        : (u.soDigitos(corpo.contatoWhats).length < 10 || u.soDigitos(corpo.contatoWhats).length > 13) ? 'Informe o WhatsApp do contato com DDD.' : '';
      if (falta) { msg(falta, true); return; }
      msg('Criando a solicitação…');
      btnOk.disabled = true;
      try {
        const r = await u.apiPost('solicitar-analise-implantacao', corpo);
        const link = linkSeguro(r.tarefa && r.tarefa.url);
        corpoEl.innerHTML = '<div class="ana-ok"><div class="grande">' + (r.aguardandoJira ? '✅' : '⚠️') + '</div><h3 style="margin:6px 0">Solicitação criada</h3>'
          + '<p style="font-size:12.5px;color:#344054">' + (r.aguardandoJira ? 'O card foi aberto em Análises - ISSUE no status <b>aguardando jira</b>. A situação aparece aqui conforme o time técnico avança.' : esc(r.aviso || 'O card foi criado, mas não passou para aguardando jira. Peça à gestão para mover no ClickUp.')) + '</p>'
          + (link ? '<p><a class="btn peq prim" target="_blank" rel="noopener" href="' + esc(link) + '">Abrir o card ↗</a></p>' : '') + '</div>';
        rodape.innerHTML = '<button type="button" class="btn" data-fechar>Fechar</button>';
        rodape.querySelector('[data-fechar]').onclick = () => m.fechar();
        u.toast('Solicitação criada.');
        aoCriar();
      } catch (e) {
        if (e && e.message === 'sessao') { m.fechar(); return; }
        if (e && e.code === 'analise_ja_aberta' && !repetir) {
          btnOk.disabled = false; msg('');
          if (u.confirmar(e.message)) enviar(true);
          return;
        }
        btnOk.disabled = false;
        msg(u.erro(e), true);
      }
    }
    q('assunto').focus();
  }

  HP.registrarAba({
    id: 'analises', titulo: 'Análises', icone: '🔎', ordem: 50,
    badge: (ctx) => { const e = dados.get(ctx.id); const n = e && e.valor ? e.valor.abertas : 0; return n ? String(n) : null; },
    render: (el, ctx) => desenhar(el, ctx, 'todas'),
  });

  // A contagem na aba aparece já na abertura do projeto (uma leitura, repartida com o cartão da Andamento).
  HP.on('aberto', (ctx) => { obter(ctx).then(() => { if (HP.ctx === ctx) HP.atualizarAbas(); }).catch(() => {}); });
  HP.on('fechado', () => dados.clear());
})();
