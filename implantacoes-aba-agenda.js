// Aba "Agenda" do projeto aberto (CS Hub): reuniões do projeto, agendamento com disponibilidade real do ISM,
// séries de repetição, reunião interna, comparecimento, reagendamento, lembretes/atividades da fila CSQ e
// agendamentos do Google que ficaram sem projeto. A agenda é única do projeto (não existe agenda por trilha).
// Mesmos payloads e regras da página antiga (implantacao-waipe.html: renderAgenda e calendário de disponibilidade).
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc, K = HP.const;
  const TZ = 'America/Sao_Paulo';

  // CSMs que também agendam reunião (retenção/renovação) — mesmos ids do servidor (RESPONSAVEL_IDS_VALIDOS).
  const CSM_OPCOES = [{ id: 99916966, nome: 'Gian Luca' }, { id: 118095192, nome: 'Patricia Carvalho' }];
  // Agenda manual de quem ainda não conectou o Google (só o Bruno tem página própria de agendamento).
  const LINK_AGENDA_MANUAL = { 118125102: 'https://calendar.app.google/hJxRUZAzrF6EhPEr8' };
  // Quem pode ser alvo de uma atividade CSQ (mesma lista fechada do servidor, PESSOAS_MENCIONAVEIS).
  const PESSOAS_ALVO = [{ id: 48749540, nome: 'Aline' }].concat(K.ISM_OPCOES, CSM_OPCOES);
  const REPETICAO_MAX = 26;
  const FREQ_ROTULO = { 1: 'Diária', 5: 'Dias úteis', 7: 'Semanal', 14: 'Quinzenal', 30: 'Mensal' };
  const PROXIMOS_VISIVEIS = 3;
  const NIVEIS_FILA = ['csq', 'gestao', 'ism'];
  const NIVEIS_CRIAR_ATIVIDADE = ['csq', 'gestao', 'csm', 'ism'];
  const TIPO_ATIVIDADE = {
    projeto_parado: { emoji: '⏸️', label: 'Parado' }, nao_compareceu: { emoji: '❌', label: 'Não compareceu' },
    mencao: { emoji: '💬', label: 'Menção' }, churn: { emoji: '🚨', label: 'Churn' },
    renovacao: { emoji: '🔄', label: 'Renovação' }, lembrete: { emoji: '🔔', label: 'Lembrete' },
  };

  u.css('agenda', `
.ag-res{border:1px solid var(--border);border-radius:10px;padding:11px 13px;margin-top:10px;background:#fff}
.ag-res.ag-int{background:#FAF5FF;border-color:#E9D5FF}
.ag-res .ag-topo{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}
.ag-res .ag-tit{font-size:13px}
.ag-res .ag-quando{display:block;margin-top:2px;font-size:11.5px;color:var(--muted)}
.ag-res .ag-meta{margin-top:5px;font-size:11.5px;color:var(--muted);word-break:break-word}
.ag-res .ag-acoes{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.ag-selo{display:inline-block;margin-left:6px;padding:1px 8px;border-radius:999px;background:#F2F4F7;color:#475467;font-size:10.5px;font-weight:700;vertical-align:middle}
.ag-res.ag-int .ag-selo.int{background:#F3E8FF;color:#6B21A8}
.ag-ok{color:#047857;font-weight:700}.ag-nok{color:var(--red);font-weight:700}
.ag-painel{margin-top:9px;padding:10px;background:#F9FAFB;border:1px solid var(--border);border-radius:8px}
.ag-linha{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px}
.ag-linha .hp-in,.ag-linha .hp-sel{width:auto}
.ag-sub{font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.03em;margin:14px 0 2px}
.ag-det summary{cursor:pointer;font-size:12px;color:var(--muted);margin-top:10px}
.ag-cal{margin-top:8px;border:1px solid var(--border);border-radius:9px;padding:10px;background:#fff;max-width:420px}
.ag-cal .nav{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-weight:700;font-size:12.5px}
.ag-cal .nav button{border:1px solid var(--border-2);background:#fff;border-radius:6px;width:28px;height:26px;cursor:pointer}
.ag-grade{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;text-align:center}
.ag-dsem{font-size:10px;color:var(--muted);font-weight:700;padding:2px 0}
.ag-dia{position:relative;padding:6px 0;border-radius:6px;font-size:12px;border:1px solid transparent;background:#F9FAFB}
.ag-dia[data-dia]{cursor:pointer;background:#fff;border-color:var(--border)}
.ag-dia[data-dia]:hover{border-color:var(--primary)}
.ag-dia.vazio{background:none}
.ag-dia.passado{color:#C0C5CF;background:none}
.ag-dia.ocupado::after{content:'';position:absolute;right:4px;top:4px;width:6px;height:6px;border-radius:50%;background:#F59E0B}
.ag-dia.sel{background:var(--primary);color:#fff;border-color:var(--primary)}
.ag-slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(58px,1fr));gap:5px;margin-top:6px}
.ag-slot{padding:5px 0;border:1px solid var(--border-2);background:#fff;border-radius:6px;font-size:11.5px;cursor:pointer}
.ag-slot:hover:not(:disabled){border-color:var(--primary)}
.ag-slot:disabled{background:#F2F4F7;color:#A0A7B4;cursor:not-allowed;text-decoration:line-through}
.ag-slot.sel{background:var(--primary);color:#fff;border-color:var(--primary)}
.ag-erro{display:none;margin-top:8px;color:var(--red);font-size:12px}
.ag-ativ{padding:8px 0;border-bottom:1px solid #F2F4F7;font-size:12px}
.ag-ativ:last-child{border-bottom:0}
`);

  // ── Estado compartilhado (badge da aba e aviso da última série criada) ─────
  let cache = { projetoId: null, pendentes: 0 };
  let resumoSerie = null;
  let ativCache = { em: 0, lista: null };

  const p2 = (n) => String(n).padStart(2, '0');
  // Item (solução ou agente) a que uma reunião pertence: o nome vem dos itens do projeto aberto.
  const nomeItem = (i) => (i.tipo === 'solucao' ? String(i.produto || 'Item') + (i.planoSugerido ? ' — ' + i.planoSugerido : '') : String(i.nome || 'Agente'));
  const ehDeploy = (i) => !!i && i.tipo === 'solucao' && /^\s*deploy/i.test(String(i.produto || ''));
  const nomeDoItemId = (id) => {
    const c = HP.ctx; if (!c) return 'Item';
    const i = c.itens.find((x) => x.id === id) || ((c._itensGrupo || []).find((x) => x.item.id === id) || {}).item; // itens de outros CNPJs do grupo
    return i ? nomeItem(i) : 'Item';
  };
  const semAspas = (t) => String(t == null ? '' : t).replace(/"/g, "'"); // aspas literais quebram o estado gravado
  const ehPendente = (r) => (r.status || 'agendado') === 'agendado' && !(r.interna && r.fim && r.fim < Date.now());
  // No principal de um grupo a etiqueta da aba conta as reuniões pendentes de todos os CNPJs; nos demais, só as do projeto.
  const idsDoGrupo = (ctx) => { const g = HP.componentes.grupoUi && HP.componentes.grupoUi.grupoDoPrincipal(ctx); return g ? new Set(g.unidades.map((x) => x.id)) : null; };
  const guardarCache = (id, reservas, ids) => { cache = { projetoId: id, pendentes: (reservas || []).filter((r) => (ids ? ids.has(r.projetoId) : r.projetoId === id) && ehPendente(r)).length }; };
  const dispararInput = (el) => { if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } };
  const fmtDiaSerie = (ms) => new Date(ms).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: TZ });
  const fmtDiaLongo = (ms) => new Date(ms).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: TZ });
  const msDe = (dia, hora) => Date.parse(dia + 'T' + hora + ':00-03:00'); // Brasil sem horário de verão: -03:00 fixo

  // ── Datas da série (soma em dias/meses de calendário, nunca em milissegundos) ──
  const isoMais = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
  const diaDaSemana = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
  function datasDaSerie(dataIso, horaIni, horaFim, freq, fimIso) {
    if (!dataIso || !horaIni || !horaFim || !freq || !fimIso) return [];
    const [y, m, d] = dataIso.split('-').map(Number);
    const lista = []; let dia = dataIso;
    for (let k = 0; k <= REPETICAO_MAX; k++) {
      if (k > 0) {
        if (freq === 30) {
          // sempre a partir do dia ORIGINAL (31/01 -> 28/02 -> 31/03), nunca do anterior
          const alvo = new Date(Date.UTC(y, m - 1 + k, 1));
          const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
          dia = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth(), Math.min(d, ultimo))).toISOString().slice(0, 10);
        } else if (freq === 5) {
          dia = isoMais(dia, 1);
          while (diaDaSemana(dia) === 0 || diaDaSemana(dia) === 6) dia = isoMais(dia, 1);
        } else dia = isoMais(dia, freq);
      }
      if (dia > fimIso) break;
      const ini = msDe(dia, horaIni), fim = msDe(dia, horaFim);
      if (isNaN(ini) || isNaN(fim)) break;
      lista.push({ inicio: ini, fim });
    }
    return lista;
  }

  // ── Calendário de disponibilidade (mês → dia → horários) ───────────────────
  // Só apoia a escolha: a checagem real de conflito acontece no servidor ao registrar/reagendar.
  // Cada instância tem estado próprio (o formulário novo e o painel de reagendar de cada reserva).
  function calendario(wrap, ismId, alvo) {
    if (!ismId) { wrap.innerHTML = '<div class="hp-dica" style="margin-top:6px">Selecione o responsável para ver a disponibilidade dele.</div>'; return; }
    const hoje = u.isoDia(Date.now());
    let ano = Number(hoje.slice(0, 4)), mes = Number(hoje.slice(5, 7));
    let selIso = null, dur = 60, versao = 0;
    const cacheMes = {};
    const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

    async function ocupadosDoMes() {
      const chave = ano + '-' + mes;
      if (cacheMes[chave]) return cacheMes[chave];
      const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
      const ini = Date.parse(ano + '-' + p2(mes) + '-01T00:00:00-03:00'), fim = Date.parse(ano + '-' + p2(mes) + '-' + p2(ultimo) + 'T23:59:59-03:00');
      try { const r = await u.apiGet('disponibilidade-ism', { ismId, inicio: ini, fim }); return (cacheMes[chave] = r.ocupados || []); } catch (_) { return []; }
    }

    async function desenhar() {
      const minha = ++versao;
      wrap.innerHTML = '<div class="ag-cal"><div class="hp-dica">Carregando disponibilidade…</div></div>';
      const ocupados = await ocupadosDoMes();
      if (minha !== versao || !wrap.isConnected) return;
      const diasOcupados = new Set();
      ocupados.forEach((o) => {
        if (!o.inicio || !o.fim) return;
        for (let d = u.isoDia(o.inicio), ate = u.isoDia(o.fim - 1), n = 0; d <= ate && n < 40; d = isoMais(d, 1), n++) diasOcupados.add(d);
      });
      const primeiro = new Date(Date.UTC(ano, mes - 1, 1)).getUTCDay();
      const total = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
      let celulas = '';
      for (let i = 0; i < primeiro; i++) celulas += '<div class="ag-dia vazio"></div>';
      for (let d = 1; d <= total; d++) {
        const iso = ano + '-' + p2(mes) + '-' + p2(d);
        const passado = iso < hoje;
        celulas += '<div class="ag-dia' + (passado ? ' passado' : '') + (diasOcupados.has(iso) ? ' ocupado' : '') + (iso === selIso ? ' sel' : '') + '"' + (passado ? '' : ' data-dia="' + iso + '"') + '>' + d + '</div>';
      }
      let detalhe = '';
      if (selIso) {
        const doDia = ocupados.filter((o) => o.inicio < msDe(selIso, '23:59') && o.fim > msDe(selIso, '00:00'));
        let slots = '';
        for (let min = 8 * 60; min < 19 * 60; min += 30) {
          const hora = p2(Math.floor(min / 60)) + ':' + p2(min % 60);
          const ini = msDe(selIso, hora), fim = ini + dur * 60000;
          const conflito = doDia.find((o) => o.inicio < fim && o.fim > ini);
          const passou = ini < Date.now();
          slots += '<button type="button" class="ag-slot" data-slot="' + min + '"' + (conflito || passou ? ' disabled title="' + esc(conflito ? (conflito.titulo || 'Ocupado') : 'Horário já passou') + '"' : '') + '>' + hora + '</button>';
        }
        const [, mm, dd] = selIso.split('-');
        detalhe = '<div style="margin-top:10px"><div class="hp-dica" style="display:flex;gap:8px;align-items:center">Horários de ' + dd + '/' + mm
          + ' · duração <select class="hp-sel" data-dur style="width:auto;min-height:26px;padding:1px 6px">'
          + [30, 60, 90, 120].map((m) => '<option value="' + m + '"' + (m === dur ? ' selected' : '') + '>' + (m < 60 ? m + ' min' : (m / 60) + 'h' + (m % 60 ? '30' : '')) + '</option>').join('') + '</select></div>'
          + '<div class="ag-slots">' + slots + '</div></div>';
      }
      wrap.innerHTML = '<div class="ag-cal"><div class="nav"><button type="button" data-nav="-1" aria-label="Mês anterior">‹</button><span>' + MESES[mes - 1] + ' de ' + ano + '</span><button type="button" data-nav="1" aria-label="Próximo mês">›</button></div>'
        + '<div class="ag-grade">' + ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((d) => '<div class="ag-dsem">' + d + '</div>').join('') + celulas + '</div>' + detalhe
        + '<div class="hp-dica" style="margin-top:8px">● dia com compromisso. Horário riscado = ocupado na agenda do responsável (reservas e Google).</div></div>';
      wrap.querySelectorAll('[data-nav]').forEach((b) => { b.onclick = () => { const nm = new Date(Date.UTC(ano, mes - 1 + Number(b.dataset.nav), 1)); ano = nm.getUTCFullYear(); mes = nm.getUTCMonth() + 1; selIso = null; desenhar(); }; });
      wrap.querySelectorAll('[data-dia]').forEach((c) => { c.onclick = () => { selIso = c.dataset.dia; if (alvo.data) { alvo.data.value = selIso; dispararInput(alvo.data); } desenhar(); }; });
      const sd = wrap.querySelector('[data-dur]'); if (sd) sd.onchange = () => { dur = parseInt(sd.value, 10) || 60; desenhar(); };
      wrap.querySelectorAll('[data-slot]').forEach((b) => {
        b.onclick = () => {
          const min = Number(b.dataset.slot), fimMin = min + dur;
          if (alvo.horaIni) { alvo.horaIni.value = p2(Math.floor(min / 60)) + ':' + p2(min % 60); dispararInput(alvo.horaIni); }
          if (alvo.horaFim) { alvo.horaFim.value = p2(Math.floor(fimMin / 60)) + ':' + p2(fimMin % 60); dispararInput(alvo.horaFim); }
          wrap.querySelectorAll('.ag-slot').forEach((s) => s.classList.remove('sel')); b.classList.add('sel');
        };
      });
    }
    desenhar();
  }

  // ── Lista de reservas ───────────────────────────────────────────────────────
  // Quando o projeto aberto é o principal de um grupo, a lista traz as reuniões de todos os CNPJs: cada uma leva o do seu CNPJ.
  let unidadesGrupo = null;
  const seloCnpj = (r) => { const un = unidadesGrupo && unidadesGrupo.get(r.projetoId); return un ? '<span class="ag-selo" title="' + esc(un.cliente) + '">' + esc(HP.componentes.grupoUi.rotuloUnidade(un, true)) + '</span>' : ''; };

  function reservaHtml(r, todas, ed) {
    const st = r.status || 'agendado';
    const selos = seloCnpj(r) + (ehKickoff(r) ? '<span class="ag-selo" title="Reunião de kickoff do projeto">🤝 Kickoff</span>' : '')
      + (r.itemId ? '<span class="ag-selo" title="Reunião ligada a este item do projeto">🧩 ' + esc(nomeDoItemId(r.itemId)) + '</span>' : '')
      + (r.interna ? '<span class="ag-selo int">🏢 Interna</span>' : '')
      + (r.serie ? '<span class="ag-selo">🔁 ' + esc(FREQ_ROTULO[r.serie.intervaloDias] || 'Recorrente') + ' · ' + r.serie.indice + ' de ' + r.serie.total + '</span>' : '');
    const link = r.linkReuniao
      ? '<div class="ag-meta">Link: <a href="' + esc(r.linkReuniao) + '" target="_blank" rel="noopener">' + esc(r.linkReuniao) + '</a></div>'
      : (ed ? '<div class="ag-linha"><input class="hp-in" style="flex:1;min-width:200px" data-link-in="' + esc(r.id) + '" placeholder="Cole aqui o link do Meet depois de criar a reunião"><button type="button" class="btn peq" data-ag="salvar-link" data-id="' + esc(r.id) + '">Salvar link</button></div>' : '');
    const conv = r.convidados && r.convidados.length ? '<div class="ag-meta">Convidados: ' + esc(r.convidados.join(', ')) + '</div>' : '';

    let estado = '', painel = '';
    const reagendarBtn = ed ? '<button type="button" class="btn peq" data-ag="abrir-reagendar" data-id="' + esc(r.id) + '" data-ism="' + esc(r.ismId) + '">🔁 Reagendar</button>' : '';
    const painelReagendar = ed ? '<div class="ag-painel" data-painel="' + esc(r.id) + '" style="display:none">'
      + '<div data-cal="' + esc(r.id) + '"></div>'
      + '<div class="ag-linha"><input type="date" class="hp-in" data-re="data" data-id="' + esc(r.id) + '"><input type="time" class="hp-in" data-re="ini" data-id="' + esc(r.id) + '"><span class="hp-dica">até</span><input type="time" class="hp-in" data-re="fim" data-id="' + esc(r.id) + '"></div>'
      + (r.interna
        ? '<input type="radio" name="por-' + esc(r.id) + '" value="londrisoft" checked hidden>'
        : '<div class="ag-linha"><label><input type="radio" name="por-' + esc(r.id) + '" value="cliente" checked> Cliente pediu</label><label><input type="radio" name="por-' + esc(r.id) + '" value="londrisoft"> Nós pedimos</label></div>')
      + '<div class="ag-linha"><button type="button" class="btn peq prim" data-ag="confirmar-reagendar" data-id="' + esc(r.id) + '">Confirmar</button><button type="button" class="btn peq" data-ag="fechar-reagendar" data-id="' + esc(r.id) + '">Cancelar</button></div>'
      + '<div class="ag-erro" data-re-erro="' + esc(r.id) + '"></div></div>' : '';

    if (st === 'compareceu') estado = '<div class="ag-meta ag-ok">✅ Compareceu</div>';
    else if (st === 'nao_compareceu') estado = '<div class="ag-meta ag-nok">❌ Não compareceu</div>';
    else if (st === 'reagendado') {
      const prox = (todas || []).find((x) => x.id === r.proximaReservaId);
      estado = '<div class="ag-meta">🔁 Reagendado (pedido por: ' + (r.reagendadoPor === 'cliente' ? 'Cliente' : 'Londrisoft') + ')' + (prox ? ' → nova data: ' + u.dataHoraCompleta(prox.inicio) : '') + '</div>';
    } else if (r.interna) {
      // reunião interna: sem comparecimento do cliente; só reagendar (e cancelar), e só enquanto não passou
      if (ed && !(r.fim && r.fim < Date.now())) { estado = '<div class="ag-acoes">' + reagendarBtn + '</div>'; painel = painelReagendar; }
    } else if (ed) {
      estado = '<div class="ag-acoes"><button type="button" class="btn peq" data-ag="comparecimento" data-st="compareceu" data-id="' + esc(r.id) + '">✅ Compareceu</button>'
        + '<button type="button" class="btn peq" data-ag="comparecimento" data-st="nao_compareceu" data-id="' + esc(r.id) + '">❌ Não compareceu</button>' + reagendarBtn + '</div>';
      painel = painelReagendar;
    }
    const cancelar = ed && st === 'agendado' ? '<button type="button" class="btn peq" style="color:var(--red)" data-ag="cancelar" data-id="' + esc(r.id) + '">Cancelar</button>' : '';
    return '<div class="ag-res' + (r.interna ? ' ag-int' : '') + '"><div class="ag-topo"><span class="ag-tit"><b>' + esc(r.titulo) + '</b>' + selos + ' — ' + esc(r.ismNome || '—')
      + '<span class="ag-quando">' + u.dataHoraCompleta(r.inicio) + ' até ' + u.dataHoraCompleta(r.fim) + '</span></span>' + cancelar + '</div>' + link + conv + estado + painel + '</div>';
  }

  // 3 próximos pendentes à vista; o resto dos pendentes e o histórico ficam recolhidos (série de 26 não toma a tela).
  function listaHtml(reservas, ed) {
    if (!reservas.length) return '<div class="hp-vazio" style="margin-top:8px">Nenhum horário registrado ainda.</div>';
    const pend = reservas.filter(ehPendente), hist = reservas.filter((r) => !ehPendente(r));
    const vis = pend.slice(0, PROXIMOS_VISIVEIS), resto = pend.slice(PROXIMOS_VISIVEIS);
    let html = vis.length ? vis.map((r) => reservaHtml(r, reservas, ed)).join('') : '<div class="hp-vazio" style="margin-top:8px">Nenhum compromisso pendente.</div>';
    if (resto.length) html += '<details class="ag-det"><summary>Ver mais ' + u.plural(resto.length, 'compromisso pendente', 'compromissos pendentes') + '</summary>' + resto.map((r) => reservaHtml(r, reservas, ed)).join('') + '</details>';
    if (hist.length) html += '<details class="ag-det"><summary>Histórico (' + hist.length + ')</summary>' + hist.map((r) => reservaHtml(r, reservas, ed)).join('') + '</details>';
    return html;
  }

  // ── Formulário: agendar novo horário ────────────────────────────────────────
  // Mesmo critério do servidor (api/_lib/implantacoes-hub.js): "kickoff" no título, sem item e não interna.
  const ehKickoff = (r) => /kick-?off/i.test(String(r.titulo || '')) && !r.itemId && !r.interna;

  function formHtml(ctx, item, dica) {
    const emailCliente = ctx.projeto.email || '';
    const ismIds = ctx.projeto.ismIds || [];
    const unico = ismIds.length === 1 && K.ISM_OPCOES.some((o) => o.id === ismIds[0]) ? ismIds[0] : null;
    const opt = (o) => '<option value="' + o.id + '"' + (o.id === unico ? ' selected' : '') + '>' + esc(o.nome) + '</option>';
    return (dica ? '<div class="hp-dica" style="margin-bottom:8px">' + dica + '</div>' : '')
      + (item ? '<div class="ag-sub">Agendar reunião do item: <b>' + esc(nomeItem(item)) + '</b></div>'
        + (ehDeploy(item) ? '<div class="hp-dica" style="margin-bottom:8px">Consultoria do Deploy: use a repetição para as reuniões fixas (semanal, quinzenal, mensal). Reunião de Deploy não muda a fase do projeto nem pausa o SLA.</div>' : '')
      : '<div class="ag-sub">Agendar novo horário <span class="hp-dica">(reunião geral do projeto — para a entrega de um item, agende pelo próprio item)</span></div>')
      + '<div class="ag-linha"><input class="hp-in" id="ag-titulo" style="flex:1;min-width:180px" placeholder="Título (ex: Camada 1 — Alinhamento)">'
      + '<select class="hp-sel" id="ag-ism">' + (unico ? '' : '<option value="">Selecionar responsável…</option>')
      + '<optgroup label="ISM">' + K.ISM_OPCOES.map(opt).join('') + '</optgroup><optgroup label="CSM">' + CSM_OPCOES.map(opt).join('') + '</optgroup></select></div>'
      + '<div id="ag-cal-novo"></div>'
      + '<div class="ag-linha"><input type="date" class="hp-in" id="ag-data"><input type="time" class="hp-in" id="ag-ini"><span class="hp-dica">até</span><input type="time" class="hp-in" id="ag-fim"></div>'
      + '<div class="ag-linha"><span class="hp-dica" title="Cada encontro vira uma reserva própria, com horário checado e Meet próprios. Dia ocupado é pulado e avisado. Máximo de ' + REPETICAO_MAX + ' encontros por vez."><b>Repetição</b> ⓘ</span>'
      + '<select class="hp-sel" id="ag-repete"><option value="0">Não repete</option><option value="1">Todo dia</option><option value="5">Todo dia útil (seg a sex)</option><option value="7">Toda semana</option><option value="14">A cada 2 semanas</option><option value="30">Todo mês (mesmo dia)</option></select>'
      + '<span id="ag-ate" style="display:none;align-items:center;gap:6px"><span class="hp-dica">até</span><input type="date" class="hp-in" id="ag-repete-fim"></span></div>'
      + '<div id="ag-previa" class="hp-dica" style="display:none;margin-top:6px"></div>'
      + '<div style="margin-top:10px"><label style="display:flex;gap:8px;align-items:center;font-size:12.5px;cursor:pointer" title="Procedimento técnico, verificação sobre o cliente ou alinhamento entre equipes. Não puxa o e-mail do cliente, não conta como agendamento com o cliente (sem Compareceu/Não compareceu, fora das estatísticas de não comparecimento e do aviso de projeto parado) e não muda a fase do projeto."><input type="checkbox" id="ag-interna"> <span><b>Reunião interna</b> (sem o cliente)</span></label></div>'
      + '<div class="hp-campo" style="margin-top:8px"><label>Convidados</label><input class="hp-in" id="ag-conv" value="' + esc(emailCliente) + '" placeholder="E-mails dos convidados, separados por vírgula">'
      + '<span class="hp-dica">' + (emailCliente ? 'Já veio com o e-mail cadastrado do cliente.' : 'Separe os e-mails por vírgula.') + ' O convite só sai automático se o responsável tiver a agenda do Google conectada.</span></div>'
      + '<div class="hp-campo"><label>Observação (opcional)</label><textarea class="hp-ta" id="ag-obs" rows="2" placeholder="Aparece só no evento da agenda do Google, não fica registrada no painel"></textarea></div>'
      + '<div class="ag-linha"><button type="button" class="btn prim" id="ag-reservar">Registrar reserva</button></div><div class="ag-erro" id="ag-erro"></div>';
  }

  function ligarForm(el, ctx, opts) {
    opts = opts || {};
    const concluir = () => (opts.aoConcluir ? opts.aoConcluir() : ctx.recarregar({ aba: true }));
    const $ = (s) => el.querySelector(s);
    if (opts.item) $('#ag-titulo').value = semAspas(nomeItem(opts.item));
    else if (opts.titulo) $('#ag-titulo').value = semAspas(opts.titulo);
    const selIsm = $('#ag-ism');
    const alvo = { data: $('#ag-data'), horaIni: $('#ag-ini'), horaFim: $('#ag-fim') };
    const montarCal = () => calendario($('#ag-cal-novo'), parseInt(selIsm.value, 10) || 0, alvo);
    montarCal(); selIsm.onchange = montarCal;
    const emailCli = ctx.projeto.email || '';

    $('#ag-interna').onchange = (ev) => {
      const campo = $('#ag-conv');
      if (ev.target.checked) { if (campo.value.trim() === emailCli.trim()) campo.value = ''; campo.placeholder = 'E-mails dos colegas (opcional), separados por vírgula'; }
      else { if (!campo.value.trim() && emailCli) campo.value = emailCli; campo.placeholder = 'E-mails dos convidados, separados por vírgula'; }
    };

    const atualizarPrevia = () => {
      const f = parseInt($('#ag-repete').value, 10) || 0, previa = $('#ag-previa');
      $('#ag-ate').style.display = f ? 'inline-flex' : 'none';
      if (!f) { previa.style.display = 'none'; return; }
      const lista = datasDaSerie($('#ag-data').value, $('#ag-ini').value, $('#ag-fim').value, f, $('#ag-repete-fim').value);
      previa.textContent = !lista.length ? 'Escolha data, horários e até quando repetir para ver os encontros.'
        : lista.length > REPETICAO_MAX ? 'Mais de ' + REPETICAO_MAX + ' encontros — escolha uma data final mais próxima.'
          : lista.length + ' encontro(s): ' + fmtDiaSerie(lista[0].inicio) + (lista.length > 1 ? ' até ' + fmtDiaSerie(lista[lista.length - 1].inicio) : '') + '.';
      previa.style.display = 'block';
    };
    ['#ag-repete', '#ag-repete-fim', '#ag-data', '#ag-ini', '#ag-fim'].forEach((s) => { const e = $(s); e.addEventListener('change', atualizarPrevia); e.addEventListener('input', atualizarPrevia); });

    const erroEl = $('#ag-erro'), btn = $('#ag-reservar');
    const mostrarErro = (t) => { erroEl.textContent = t; erroEl.style.display = 'block'; };
    const msgConflito = (e) => (e && e.code === 'conflito_horario_google' ? 'Conflito na agenda REAL do Google desse responsável nesse horário — escolha outro.'
      : e && e.code === 'conflito_horario' ? 'Este responsável já tem reserva nesse horário — escolha outro.' : u.erro(e));
    const ehConflito = (e) => e && (e.code === 'conflito_horario' || e.code === 'conflito_horario_google');

    btn.onclick = async () => {
      erroEl.style.display = 'none';
      const titulo = semAspas($('#ag-titulo').value.trim());
      const ismId = parseInt(selIsm.value, 10);
      const data = $('#ag-data').value, horaIni = $('#ag-ini').value, horaFim = $('#ag-fim').value;
      if (!titulo || !data || !horaIni || !horaFim) return mostrarErro('Preencha título, data e os dois horários.');
      if (!ismId) return mostrarErro('Selecione o responsável.');
      const inicio = msDe(data, horaIni), fim = msDe(data, horaFim);
      if (!(fim > inicio)) return mostrarErro('O horário final precisa ser depois do inicial.');
      const convidados = $('#ag-conv').value.split(',').map((s) => s.trim()).filter(Boolean);
      const observacao = semAspas($('#ag-obs').value.trim());
      const interna = $('#ag-interna').checked;
      const freq = parseInt($('#ag-repete').value, 10) || 0;

      let serie = [{ inicio, fim }];
      if (freq) {
        const dataFim = $('#ag-repete-fim').value;
        if (!dataFim) return mostrarErro('Escolha até que dia a repetição vai.');
        if (freq === 5 && [0, 6].includes(diaDaSemana(data))) return mostrarErro('Para repetir em dias úteis, escolha um dia útil (seg a sex) como primeiro encontro.');
        serie = datasDaSerie(data, horaIni, horaFim, freq, dataFim);
        if (serie.length < 2) return mostrarErro('A data final precisa ser depois do primeiro encontro (pelo menos uma repetição).');
        if (serie.length > REPETICAO_MAX) return mostrarErro('No máximo ' + REPETICAO_MAX + ' encontros por vez — escolha uma data final mais próxima (dá para repetir de novo depois).');
        if (!u.confirmar('Criar ' + serie.length + ' reservas, de ' + fmtDiaSerie(serie[0].inicio) + ' até ' + fmtDiaSerie(serie[serie.length - 1].inicio) + '?')) return;
      }
      const serieId = (Math.random().toString(36) + '00000000').slice(2, 10);
      const dados = (oc, i) => {
        const d = { projetoId: ctx.id, titulo, ismId, inicio: oc.inicio, fim: oc.fim, convidados, observacao };
        if (serie.length > 1) d.serie = { id: serieId, indice: i + 1, total: serie.length, intervaloDias: freq };
        if (interna) d.interna = true;
        if (opts.item) d.itemId = opts.item.id;
        return d;
      };
      btn.disabled = true;

      if (serie.length === 1) {
        try {
          const r = await u.apiPost('criar-reserva', dados(serie[0], 0));
          u.toast(r && r.linkReuniao ? 'Reservado! Meet criado automático' + (r.convidados && r.convidados.length ? ' — convite enviado para ' + r.convidados.length + ' convidado(s).' : '.') : 'Reservado!');
          await concluir();
        } catch (e) { if (e.message !== 'sessao') mostrarErro(msgConflito(e)); btn.disabled = false; }
        return;
      }

      // Série: uma reserva por vez (reaproveita checagem de conflito, Google e Meet). Falha no PRIMEIRO encontro aborta
      // tudo; conflito nos seguintes só pula o dia; qualquer outro erro no meio para ali e o que já foi criado fica.
      const previa = $('#ag-previa');
      let criados = 0, interrompidoEm = null, erroInterrupcao = '';
      const pulados = [];
      try {
        for (let i = 0; i < serie.length; i++) {
          previa.style.display = 'block'; previa.textContent = 'Criando reservas… ' + (i + 1) + ' de ' + serie.length;
          try { await u.apiPost('criar-reserva', dados(serie[i], i)); criados++; }
          catch (e) {
            if (i === 0) throw e;
            if (ehConflito(e)) { pulados.push(serie[i].inicio); continue; }
            interrompidoEm = i; erroInterrupcao = u.erro(e); break;
          }
        }
      } catch (e) {
        if (e.message === 'sessao') return;
        previa.style.display = 'none'; mostrarErro(msgConflito(e)); btn.disabled = false; return;
      }

      const nomeResp = (selIsm.selectedOptions[0] || {}).textContent || '';
      const diaSem = new Date(serie[0].inicio).toLocaleDateString('pt-BR', { weekday: 'long', timeZone: TZ });
      const fem = !/^(s[áa]bado|domingo)/i.test(diaSem);
      const hI = u.hora(serie[0].inicio), hF = u.hora(serie[0].fim);
      const diaMes = Number(new Date(serie[0].inicio).toLocaleDateString('pt-BR', { day: 'numeric', timeZone: TZ }));
      const freqTxt = freq === 1 ? 'Todos os dias' : freq === 5 ? 'Todos os dias úteis (segunda a sexta)' : freq === 14 ? 'A cada 2 semanas, ' + (fem ? 'na ' : 'no ') + diaSem
        : freq === 30 ? 'Todo mês, no dia ' + diaMes + (diaMes > 28 ? ' (em meses mais curtos, no último dia do mês)' : '') : (fem ? 'Toda ' : 'Todo ') + diaSem;
      let coment = '🔁 Agendamento recorrente' + (interna ? ' (reunião interna, sem o cliente)' : '') + ': ' + titulo + (opts.item ? ' (item: ' + nomeItem(opts.item) + ')' : '') + '\n' + freqTxt + ', das ' + hI + ' às ' + hF
        + ', de ' + u.dataBr(serie[0].inicio) + ' até ' + u.dataBr(serie[serie.length - 1].inicio) + ' (' + serie.length + ' encontros previstos). Responsável: ' + nomeResp + '.';
      const partes = [];
      if (interrompidoEm === null) {
        partes.push('✅ ' + criados + ' de ' + serie.length + ' reservas criadas.');
        coment += '\n✅ Reservas criadas: ' + criados + ' de ' + serie.length + '.';
      } else {
        partes.push('⚠️ A repetição parou no encontro ' + (interrompidoEm + 1) + ' de ' + serie.length + ' (' + erroInterrupcao + ').', criados + ' reserva(s) já criada(s) continuam na lista.');
        coment += '\n⚠️ A criação parou no encontro ' + (interrompidoEm + 1) + ' de ' + serie.length + ' (' + erroInterrupcao + '). Reservas criadas: ' + criados + '.';
      }
      if (pulados.length) {
        partes.push('Dias pulados por conflito de horário: ' + pulados.map(fmtDiaSerie).join(', ') + '.');
        coment += '\n⚠️ Não criado por conflito na agenda: ' + pulados.map(fmtDiaLongo).join('; ') + '.';
      }
      if (interrompidoEm !== null) {
        partes.push('Os encontros de ' + fmtDiaSerie(serie[interrompidoEm].inicio) + ' em diante NÃO foram criados.');
        coment += '\n❌ Não criados (de ' + fmtDiaLongo(serie[interrompidoEm].inicio) + ' em diante): é preciso agendar de novo a partir dessa data.';
      } else coment += '\nCada encontro é uma reserva independente — para cancelar ou reagendar um deles, use a aba Agenda do projeto.';
      resumoSerie = partes.join(' ');
      try { await u.apiPost('comentar-implantacao', { taskId: ctx.id, texto: coment }); }
      catch (_) { u.toast('As reservas foram criadas, mas não deu para postar o resumo nos comentários.', true); }
      // Pelo item não há a faixa de resumo da aba Agenda: o resumo vai num aviso.
      if (opts.item) { u.toast(resumoSerie, interrompidoEm !== null || pulados.length > 0); resumoSerie = null; }
      await concluir();
    };
  }

  // ── Ações sobre cada reserva (delegação de eventos) ────────────────────────
  function ligarLista(el, ctx) {
    el.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-ag]'); if (!b || !el.contains(b)) return;
      const id = b.dataset.id, acao = b.dataset.ag;
      const q = (s) => el.querySelector(s);
      try {
        if (acao === 'cancelar') {
          if (!u.confirmar('Cancelar esta reserva? O horário fica livre de novo.')) return;
          b.disabled = true; await u.apiPost('cancelar-reserva', { id }); u.toast('Reserva cancelada.'); await ctx.recarregar({ aba: true });
        } else if (acao === 'salvar-link') {
          const link = (q('[data-link-in="' + id + '"]') || {}).value || '';
          if (!link.trim()) return;
          if (!/^https?:\/\//i.test(link.trim())) { u.toast('Cole o link completo, começando com https://', true); return; }
          b.disabled = true; await u.apiPost('atualizar-reserva', { id, linkReuniao: link.trim() }); u.toast('Link salvo.'); await ctx.recarregar({ aba: true });
        } else if (acao === 'comparecimento') {
          b.disabled = true; await u.apiPost('marcar-comparecimento-reserva', { id, status: b.dataset.st });
          u.toast(b.dataset.st === 'compareceu' ? 'Comparecimento registrado.' : 'Não comparecimento registrado.'); await ctx.recarregar({ aba: true });
        } else if (acao === 'abrir-reagendar') {
          const painel = q('[data-painel="' + id + '"]'); painel.style.display = 'block';
          const cal = q('[data-cal="' + id + '"]');
          if (!cal.dataset.pronto) {
            cal.dataset.pronto = '1';
            calendario(cal, parseInt(b.dataset.ism, 10) || 0, { data: q('[data-re="data"][data-id="' + id + '"]'), horaIni: q('[data-re="ini"][data-id="' + id + '"]'), horaFim: q('[data-re="fim"][data-id="' + id + '"]') });
          }
        } else if (acao === 'fechar-reagendar') {
          q('[data-painel="' + id + '"]').style.display = 'none';
        } else if (acao === 'confirmar-reagendar') {
          const erroEl = q('[data-re-erro="' + id + '"]'); erroEl.style.display = 'none';
          const data = q('[data-re="data"][data-id="' + id + '"]').value, hI = q('[data-re="ini"][data-id="' + id + '"]').value, hF = q('[data-re="fim"][data-id="' + id + '"]').value;
          if (!data || !hI || !hF) { erroEl.textContent = 'Preencha a nova data e os dois horários.'; erroEl.style.display = 'block'; return; }
          const novoInicio = msDe(data, hI), novoFim = msDe(data, hF);
          if (!(novoFim > novoInicio)) { erroEl.textContent = 'O horário final precisa ser depois do inicial.'; erroEl.style.display = 'block'; return; }
          const por = q('input[name="por-' + id + '"]:checked');
          b.disabled = true;
          try {
            const r = await u.apiPost('reagendar-reserva', { id, novoInicio, novoFim, reagendadoPor: por ? por.value : 'cliente' });
            u.toast(r && r.linkReuniao ? 'Reagendado! Meet criado automático.' : 'Reagendado!'); await ctx.recarregar({ aba: true });
          } catch (e) {
            if (e.message === 'sessao') return;
            erroEl.textContent = e.code === 'conflito_horario_google' ? 'Conflito na agenda REAL do Google desse responsável nesse novo horário — escolha outro.'
              : e.code === 'conflito_horario' ? 'Este responsável já tem reserva nesse horário.' : u.erro(e);
            erroEl.style.display = 'block'; b.disabled = false;
          }
        }
      } catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); b.disabled = false; }
    });
  }

  // ── Lembretes e atividades da fila CSQ ─────────────────────────────────────
  const dataSP = (ms) => u.isoDia(ms);
  function somaDiasUteis(inicioMs, dias) {
    let d = dataSP(inicioMs), resta = dias;
    while (resta > 0) { d = isoMais(d, 1); if (![0, 6].includes(diaDaSemana(d)) && !(window.CalendarioEmpresa && CalendarioEmpresa.ehFeriado(d))) resta--; }
    return d;
  }

  async function buscarAtividades() {
    if (ativCache.lista && Date.now() - ativCache.em < 60000) return ativCache.lista;
    const r = await u.apiGet('listar-atividades-csq');
    ativCache = { em: Date.now(), lista: r.atividades || [] };
    return ativCache.lista;
  }

  function detalheAtividade(a) {
    if (a.titulo) return a.titulo;
    if (a.tipo === 'projeto_parado') return 'Sem interação há ' + u.plural(a.diasUteis, 'dia útil', 'dias úteis') + ', sem agendamento futuro.';
    if (a.tipo === 'nao_compareceu') return 'Reserva marcada como não compareceu, aguardando reagendar.';
    return '';
  }

  function abrirModalAtividade(ctx) {
    const corpo = '<div class="hp-form2"><div class="hp-campo"><label>Tipo</label><select class="hp-sel" id="ag-at-tipo"><option value="lembrete">🔔 Lembrete</option><option value="churn">🚨 Diagnóstico de cancelamento</option><option value="renovacao">🔄 Handoff de renovação</option></select></div>'
      + '<div class="hp-campo"><label>Responsável</label><select class="hp-sel" id="ag-at-alvo"><option value="">Selecionar responsável…</option>' + PESSOAS_ALVO.map((p) => '<option value="' + p.id + '">' + esc(p.nome) + '</option>').join('') + '</select></div></div>'
      + '<div class="hp-campo"><label>Observação (opcional)</label><textarea class="hp-ta" id="ag-at-obs" rows="3"></textarea></div>'
      + '<div class="hp-campo"><label>Prazo (opcional)</label><div class="ag-linha" style="margin-top:0"><input type="date" class="hp-in" id="ag-at-prazo">'
      + ['urgente', 'alta', 'normal', 'baixa'].map((k) => '<button type="button" class="btn peq" data-prazo="' + K.SLA_DIAS_UTEIS[k] + '">' + K.URGENCIAS[k] + ' (' + K.SLA_DIAS_UTEIS[k] + 'd)</button>').join('') + '</div></div>'
      + '<div class="ag-erro" id="ag-at-erro"></div>';
    const m = HP.modal({
      titulo: '✍️ Criar atividade', corpo, largura: 560,
      botoes: [{ texto: 'Cancelar', aoClicar: ({ fechar }) => fechar() }, {
        texto: 'Registrar', classe: 'prim',
        aoClicar: async ({ el, fechar, botao }) => {
          const erroEl = el.querySelector('#ag-at-erro'); erroEl.style.display = 'none';
          const alvoId = parseInt(el.querySelector('#ag-at-alvo').value, 10);
          if (!alvoId) { erroEl.textContent = 'Selecione um responsável.'; erroEl.style.display = 'block'; return; }
          botao.disabled = true;
          try {
            await u.apiPost('criar-atividade-csq', { projetoId: ctx.id, tipo: el.querySelector('#ag-at-tipo').value, alvoId, observacao: semAspas(el.querySelector('#ag-at-obs').value.trim()), dueDate: el.querySelector('#ag-at-prazo').value || null });
            ativCache = { em: 0, lista: null }; fechar(); u.toast('Registrado na fila de Atividades.'); await ctx.recarregar({ aba: true });
          } catch (e) { if (e.message !== 'sessao') { erroEl.textContent = u.erro(e); erroEl.style.display = 'block'; } botao.disabled = false; }
        },
      }],
    });
    m.el.querySelectorAll('[data-prazo]').forEach((b) => { b.onclick = () => { m.el.querySelector('#ag-at-prazo').value = somaDiasUteis(Date.now(), Number(b.dataset.prazo)); }; });
  }

  async function montarAtividades(box, ctx, ed) {
    const nivel = ctx.session && ctx.session.nivel;
    const veFila = NIVEIS_FILA.includes(nivel), podeCriar = ed && NIVEIS_CRIAR_ATIVIDADE.includes(nivel);
    if (!veFila && !podeCriar) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="hp-card"><h3>📌 Lembretes e atividades' + (podeCriar ? '<button class="btn peq" type="button" style="margin-left:auto" id="ag-criar-ativ">✍️ Criar atividade</button>' : '') + '</h3><div id="ag-ativ-lista" class="hp-dica">' + (veFila ? 'Carregando…' : 'Churn, renovação ou lembrete deste projeto aparecem na fila do CSQ.') + '</div></div>';
    if (podeCriar) box.querySelector('#ag-criar-ativ').onclick = () => abrirModalAtividade(ctx);
    if (!veFila) return;
    const lista = box.querySelector('#ag-ativ-lista');
    try {
      const todas = (await buscarAtividades()).filter((a) => a.projetoId === ctx.id);
      if (!box.isConnected) return;
      lista.className = '';
      lista.innerHTML = todas.length ? todas.map((a) => {
        const info = TIPO_ATIVIDADE[a.tipo] || { emoji: '•', label: a.tipo || 'Atividade' };
        const resolvivel = ed && a.id && ['mencao', 'churn', 'renovacao', 'lembrete'].includes(a.tipo);
        return '<div class="ag-ativ"><b>' + info.emoji + ' ' + esc(info.label) + '</b>' + (a.dueDate ? ' <span class="hp-dica">· prazo ' + u.dataBr(a.dueDate) + '</span>' : '')
          + '<div class="hp-dica">' + esc(detalheAtividade(a) || a.alvo || '') + '</div>'
          + (a.alvo && a.titulo ? '<div class="hp-dica">' + esc(a.alvo) + '</div>' : '')
          + (resolvivel ? '<button type="button" class="btn peq" style="margin-top:6px" data-resolver="' + esc(a.id) + '">Marcar como resolvida</button>' : '') + '</div>';
      }).join('') : '<div class="hp-dica">Nenhuma atividade pendente para este projeto.</div>';
      lista.querySelectorAll('[data-resolver]').forEach((b) => {
        b.onclick = async () => {
          b.disabled = true;
          try { await u.apiPost('resolver-atividade-csq', { id: b.dataset.resolver }); ativCache = { em: 0, lista: null }; u.toast('Atividade resolvida.'); await ctx.recarregar({ aba: true }); }
          catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); b.disabled = false; }
        };
      });
    } catch (e) { lista.className = 'hp-dica'; lista.textContent = 'Não foi possível carregar as atividades.'; }
  }

  // ── Conexão do Google e agendamentos sem projeto ───────────────────────────
  function montarGoogle(box, statusGoogle, ed) {
    const pessoas = K.ISM_OPCOES.concat(CSM_OPCOES);
    const linhas = pessoas.map((o) => {
      const on = !!statusGoogle[o.id];
      const conectar = ed ? ' <a href="/api/clickup?action=conectar-agenda-google&ismId=' + o.id + '" target="_blank" rel="noopener">' + (on ? 'reconectar' : 'conectar') + '</a>' : '';
      const manual = !on && LINK_AGENDA_MANUAL[o.id] ? ' · <a href="' + esc(LINK_AGENDA_MANUAL[o.id]) + '" target="_blank" rel="noopener">agendar manualmente ↗</a>' : '';
      return '<li style="display:flex;gap:8px;align-items:center"><span>' + (on ? '🟢' : '⚪') + '</span><span style="flex:1">' + esc(o.nome) + '</span><span class="hp-dica">' + (on ? 'agenda conectada' : 'não conectada') + conectar + manual + '</span></li>';
    }).join('');
    const faltam = pessoas.some((o) => !statusGoogle[o.id] && K.ISM_OPCOES.some((i) => i.id === o.id));
    box.innerHTML = '<div class="hp-card"><h3>Agenda do Google <span class="dica">horário real e Meet automático</span></h3>'
      + (faltam ? '<div class="hp-aviso" style="margin-bottom:10px">Com a agenda conectada, registrar a reserva aqui já checa o horário real do responsável e cria o Meet sozinho. Sem conexão, a reserva vale só como registro do que foi combinado.</div>' : '')
      + '<ul class="hp-item-lista">' + linhas + '</ul></div>';
  }

  function montarSemProjeto(box, ctx) {
    box.innerHTML = '<div class="hp-card"><h3>Agendamentos do Google sem projeto <span class="dica">marcados pelo cliente</span></h3>'
      + '<div class="hp-dica" style="margin-bottom:8px">Quando o cliente marca numa página de agendamento do Google e o CNPJ não bate com nenhum projeto, o horário fica solto. Busque aqui e vincule a este projeto.</div>'
      + '<button type="button" class="btn peq" id="ag-buscar">🔎 Buscar agendamentos soltos</button><div id="ag-soltos" style="margin-top:8px"></div></div>';
    const lista = box.querySelector('#ag-soltos'), btn = box.querySelector('#ag-buscar');
    btn.onclick = async () => {
      btn.disabled = true; lista.innerHTML = '<div class="hp-dica">Buscando nas agendas…</div>';
      try {
        const r = await u.apiPost('sincronizar-agendamentos-google', {});
        if (r.vinculados && r.vinculados.length) u.toast(r.vinculados.length + ' agendamento(s) do Google vinculado(s) automaticamente por CNPJ.');
        const soltos = r.naoVinculados || [];
        lista.innerHTML = soltos.length ? soltos.map((a, i) => '<div class="ag-ativ"><b>' + esc(a.titulo) + '</b><div class="hp-dica">' + esc(a.ismNome) + ' · ' + u.dataHoraCompleta(a.inicio) + ' · CNPJ ' + esc(u.cnpjFmt(a.cnpj)) + '</div>'
          + '<button type="button" class="btn peq" style="margin-top:6px" data-vincular="' + i + '">Vincular a este projeto</button></div>').join('') : '<div class="hp-dica">Nenhum agendamento solto agora.</div>';
        lista.querySelectorAll('[data-vincular]').forEach((b) => {
          b.onclick = async () => {
            const a = soltos[Number(b.dataset.vincular)];
            b.disabled = true;
            try {
              await u.apiPost('vincular-agendamento-google', { projetoId: ctx.id, ismId: a.ismId, googleEventId: a.googleEventId, titulo: a.titulo, inicio: a.inicio, fim: a.fim, linkReuniao: a.linkReuniao });
              u.toast('Agendamento vinculado.'); await ctx.recarregar({ aba: true });
            } catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); b.disabled = false; }
          };
        });
      } catch (e) { if (e.message !== 'sessao') lista.innerHTML = '<div class="hp-erro">' + esc(u.erro(e)) + '</div>'; }
      btn.disabled = false;
    };
  }

  // Filtro da lista por item (só aparece quando alguma reunião está ligada a um item).
  function montarFiltroItem(esq, reservas, ed) {
    const ids = [...new Set(reservas.filter((r) => r.itemId).map((r) => r.itemId))];
    const box = esq.querySelector('#ag-filtro-item'); if (!box || !ids.length) return;
    box.innerHTML = '<div class="ag-linha" style="margin:8px 0"><label class="hp-dica" for="ag-filtro">Mostrar</label><select class="hp-sel" style="width:auto" id="ag-filtro"><option value="">Todas as reuniões</option><option value="__geral">Gerais (sem item)</option>'
      + ids.map((id) => '<option value="' + esc(id) + '">' + esc(nomeDoItemId(id)) + '</option>').join('') + '</select></div>';
    box.querySelector('#ag-filtro').onchange = (ev) => {
      const v = ev.target.value;
      esq.querySelector('#ag-lista').innerHTML = listaHtml(v === '' ? reservas : v === '__geral' ? reservas.filter((r) => !r.itemId) : reservas.filter((r) => r.itemId === v), ed);
    };
  }

  // ── Componentes oferecidos às outras abas (agendar por item) ────────────────
  // Uma leitura só serve todos os itens da tela (guarda a promessa, então chamadas simultâneas não repetem a leitura).
  // A leitura é de TODAS as reservas (a ação devolve todas); cada projeto filtra a sua. Assim a visão do grupo, que mostra os
  // itens de vários CNPJs ao mesmo tempo, faz uma leitura só em vez de uma por unidade.
  let reservasCache = { em: 0, promessa: null };
  function reservasTodas() {
    const agora = Date.now();
    if (reservasCache.promessa && agora - reservasCache.em < 8000) return reservasCache.promessa;
    const promessa = u.apiGet('listar-reservas').then((r) => r.reservas || []);
    reservasCache = { em: agora, promessa };
    promessa.catch(() => { if (reservasCache.promessa === promessa) reservasCache = { em: 0, promessa: null }; });
    return promessa;
  }
  function reservasDoProjeto(ctx) {
    return reservasTodas().then((todas) => {
      if (HP.ctx && ctx.id === HP.ctx.id) guardarCache(ctx.id, todas, idsDoGrupo(HP.ctx)); // a etiqueta da aba conta as reuniões do projeto aberto (e do grupo, no principal)
      return todas.filter((x) => x.projetoId === ctx.id).sort((a, b) => (a.inicio || 0) - (b.inicio || 0));
    });
  }
  HP.on('recarregado', () => { reservasCache = { em: 0, promessa: null }; });
  HP.on('fechado', () => { reservasCache = { em: 0, promessa: null }; });

  /** Abre o formulário de agendamento (o mesmo da aba Agenda) já ligado ao item. */
  function agendarItem(ctx, item) {
    if (!ctx.podeEditar) { u.toast('Seu perfil só visualiza a agenda.', true); return; }
    const m = HP.modal({ titulo: '📅 Agendar — ' + nomeItem(item) + (ctx._base ? ' · ' + ctx.projeto.cliente : ''), corpo: '<div class="ag-modal">' + formHtml(ctx, item) + '</div>', largura: 760 });
    ligarForm(m.el, ctx, { item, aoConcluir: async () => { m.fechar(); await ctx.recarregar({ aba: true }); } });
  }

  /** Formulário de agendamento geral do projeto (sem item) com o título já preenchido — usado pelo kickoff. */
  function agendarGeral(ctx, { titulo, rotulo, dica }) {
    if (!ctx.podeEditar) { u.toast('Seu perfil só visualiza a agenda.', true); return; }
    const m = HP.modal({ titulo: '📅 ' + (rotulo || 'Agendar'), corpo: '<div class="ag-modal">' + formHtml(ctx, null, dica) + '</div>', largura: 760 });
    ligarForm(m.el, ctx, { titulo, aoConcluir: async () => { m.fechar(); await ctx.recarregar({ aba: true }); } });
  }

  /** Mostra, dentro de `el`, as reuniões do item (3 próximas à vista, resto recolhido) com as mesmas ações da Agenda. Devolve a lista. */
  async function reunioesDoItem(el, ctx, item, editavel) {
    const ed = editavel === undefined ? ctx.podeEditar : editavel;
    // Pelo id do item (único), não pelo projeto: se o item mudou de CNPJ, as reuniões dele vão junto.
    const lista = (await reservasTodas()).filter((r) => r.itemId === item.id).sort((a, b) => (a.inicio || 0) - (b.inicio || 0));
    if (HP.ctx && ctx.id === HP.ctx.id) guardarCache(ctx.id, await reservasTodas(), idsDoGrupo(HP.ctx));
    if (HP.ctx !== (ctx._base || ctx) || !el.isConnected) return lista; // `_base`: contexto de uma unidade do grupo, derivado do projeto aberto
    el.innerHTML = lista.length ? listaHtml(lista, ed) : '<div class="hp-dica">Nenhuma reunião agendada para este item.</div>';
    if (lista.length && !el.dataset.ligado) { el.dataset.ligado = '1'; ligarLista(el, ctx); }
    return lista;
  }
  HP.componentes.agenda = { agendarItem, agendarGeral, reunioesDoItem, ehPendente, nomeItem };

  // Reunião geral num grupo: escolhe o CNPJ e o formulário passa a valer para ele (contato e ISM daquele CNPJ).
  function montarFormGrupo(box, ctx, unidades) {
    if (!unidades.length) return;
    const G = HP.componentes.grupoUi;
    const desenhar = (id) => {
      const un = unidades.find((x) => x.id === id) || unidades[0];
      const cu = G.ctxDaUnidade(ctx, un);
      box.innerHTML = '<div class="ag-linha" style="margin-top:12px"><label class="hp-dica" for="ag-unidade"><b>Reunião do CNPJ</b></label><select class="hp-sel" id="ag-unidade" style="width:auto">'
        + unidades.map((x) => '<option value="' + esc(x.id) + '"' + (x.id === un.id ? ' selected' : '') + '>' + esc(G.rotuloUnidade(x, false) + ' — ' + x.cliente) + '</option>').join('') + '</select></div>' + formHtml(cu);
      box.querySelector('#ag-unidade').onchange = (ev) => desenhar(ev.target.value);
      ligarForm(box, cu);
    };
    desenhar(ctx.id);
  }

  // ── Render da aba ───────────────────────────────────────────────────────────
  async function render(el, ctx) {
    el.innerHTML = '<div class="hp-carregando">Carregando agenda…</div>';
    const [resp, sg] = await Promise.all([u.apiGet('listar-reservas'), u.apiGet('status-google-agenda').catch(() => ({ status: {} }))]);
    if (HP.ctx !== ctx || !el.isConnected) return;
    const ed = ctx.podeEditar;
    const G = HP.componentes.grupoUi && HP.componentes.grupoUi.grupoDoPrincipal(ctx);
    const dg = G ? await HP.componentes.grupoUi.dados(ctx).catch(() => null) : null;
    if (HP.ctx !== ctx || !el.isConnected) return;
    unidadesGrupo = dg ? new Map(dg.unidades.map((x) => [x.id, x])) : null;
    const reservas = (resp.reservas || []).filter((r) => (unidadesGrupo ? unidadesGrupo.has(r.projetoId) : r.projetoId === ctx.id)).sort((a, b) => (a.inicio || 0) - (b.inicio || 0));
    guardarCache(ctx.id, resp.reservas, unidadesGrupo ? new Set(unidadesGrupo.keys()) : null); HP.atualizarAbas();
    const aviso = resumoSerie; resumoSerie = null;

    el.innerHTML = (ctx.somenteLeitura ? '<div class="hp-aviso">👁️ <b>Somente visualização.</b> Você lê a agenda deste projeto, mas só o gerente responsável e o ISM agendam, reagendam ou cancelam.</div>'
        : !ed ? '<div class="hp-aviso">👁️ Seu perfil só visualiza a agenda.</div>' : '')
      + '<div class="hp-grid2"><div id="ag-esq"></div><div id="ag-dir"></div></div>';
    const esq = el.querySelector('#ag-esq'), dir = el.querySelector('#ag-dir');
    const pend = reservas.filter(ehPendente).length;
    esq.innerHTML = '<div class="hp-card"><h3>📅 Agenda do projeto <span class="dica">' + (pend ? u.plural(pend, 'compromisso pendente', 'compromissos pendentes') : 'nada pendente') + '</span></h3>'
      + (aviso ? '<div class="hp-aviso atencao">' + esc(aviso) + '</div>' : '')
      + '<div class="hp-dica">' + (unidadesGrupo ? 'Horários combinados com o ISM para <b>todos os CNPJs do grupo</b> (cada reunião mostra o seu CNPJ). Vale para todas as trilhas.' : 'Horários combinados com o ISM para este projeto. Vale para todas as trilhas do projeto.') + '</div>'
      + '<div id="ag-filtro-item"></div><div id="ag-lista">' + listaHtml(reservas, ed) + '</div><div id="ag-form-box">' + (ed && !unidadesGrupo ? formHtml(ctx) : '') + '</div></div>';
    ligarLista(esq, ctx);
    montarFiltroItem(esq, reservas, ed);
    if (ed && !unidadesGrupo) ligarForm(esq, ctx);
    if (ed && unidadesGrupo) montarFormGrupo(esq.querySelector('#ag-form-box'), ctx, dg.unidades.filter((x) => x.editavel));
    dir.innerHTML = '<div id="ag-ativ"></div><div id="ag-google"></div>' + (ed ? '<div id="ag-soltos-box"></div>' : '');
    montarAtividades(dir.querySelector('#ag-ativ'), ctx, ed);
    montarGoogle(dir.querySelector('#ag-google'), sg.status || {}, ed);
    if (ed) montarSemProjeto(dir.querySelector('#ag-soltos-box'), ctx);
  }

  HP.registrarAba({
    id: 'agenda', titulo: 'Agenda', icone: '📅', ordem: 30,
    badge: (ctx) => (cache.projetoId === ctx.id && cache.pendentes ? String(cache.pendentes) : null),
    render,
  });
  // Contagem de pendentes na etiqueta da aba já ao abrir o projeto (uma leitura leve da lista de reservas).
  HP.on('aberto', (ctx) => {
    u.apiGet('listar-reservas').then((r) => { if (HP.ctx === ctx) { guardarCache(ctx.id, r.reservas, idsDoGrupo(ctx)); HP.atualizarAbas(); } }).catch(() => {});
  });
})();
