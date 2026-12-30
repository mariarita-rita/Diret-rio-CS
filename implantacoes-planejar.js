/* "Planejar meu dia" do ISM (painel de Implantações).
 * Mesma ideia do planejamento de Cancelamentos e Acompanhamento: o servidor junta o que está aberto, prioriza e encaixa
 * no expediente, em volta das reuniões do dia. O plano e o que foi marcado como feito ficam neste navegador; o que não
 * foi feito volta no próximo plano como pendente. Projetos de grupo de CNPJs aparecem como UMA atividade, com o tempo
 * de configuração maior (e quebrada em partes de até 1h30).
 * Usa do implantacoes.html: session, TRILHA, esc, toast, apiGet, apiPost, abrirCard. */
(function () {
  'use strict';
  const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const ID_PARTE = /:p\d+$/;
  let opc = null, comps = [], dataSel = null, ismSel = null;

  const css = document.createElement('style');
  css.textContent = `
.pl-over{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,53,.45)}
.pl-over[hidden]{display:none}
.pl-modal{width:min(860px,100%);max-height:calc(100vh - 40px);display:flex;flex-direction:column;background:#fff;border-radius:14px;box-shadow:0 24px 64px rgba(0,0,53,.35);overflow:hidden}
.pl-modal>header{display:flex;align-items:flex-start;gap:12px;padding:16px 20px;border-bottom:1px solid var(--border)}
.pl-modal>header h2{margin:0;font-size:17px;color:var(--strong)}
.pl-modal>header p{margin:2px 0 0;font-size:12px;color:var(--muted)}
.pl-modal>header .fechar{margin-left:auto;width:32px;height:32px;border:0;border-radius:7px;background:#F2F4F7;cursor:pointer;font-size:16px}
.pl-corpo{padding:16px 20px;overflow:auto}
.pl-rodape{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 20px;border-top:1px solid var(--border);background:#FAFBFC}
.pl-rodape .dir{margin-left:auto;display:flex;gap:8px}
.pl-sec{margin-bottom:18px}.pl-sec h3{margin:0 0 8px;font-size:13px;color:var(--strong)}
.pl-sec .ajuda{margin:-4px 0 10px;font-size:12px;color:var(--muted)}
.pl-linha{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}
.pl-linha label{display:flex;flex-direction:column;gap:4px;font-size:11px;font-weight:700;color:#344054}
.pl-linha input,.pl-linha select{height:36px;padding:0 9px;border:1px solid var(--border);border-radius:7px;font:inherit;font-size:12.5px}
.pl-dias{display:flex;gap:8px;flex-wrap:wrap}
.pl-chip{height:32px;padding:0 12px;border:1px solid var(--border-2);border-radius:999px;background:#fff;font:inherit;font-size:12px;font-weight:700;cursor:pointer;color:#344054}
.pl-chip.on{background:var(--primary-50);border-color:var(--primary);color:var(--primary-dark)}
.pl-comp{display:grid;grid-template-columns:96px 96px 1fr 32px;gap:8px;align-items:center;margin-bottom:6px}
.pl-comp input{height:34px;padding:0 8px;border:1px solid var(--border);border-radius:7px;font:inherit;font-size:12px}
.pl-comp .rm{height:34px;border:0;border-radius:7px;background:#F2F4F7;cursor:pointer;color:#475467;font-size:15px}
.pl-aviso{padding:10px 12px;border-radius:9px;background:#F9FAFB;border:1px solid var(--border);font-size:12px;color:#344054;margin-bottom:10px}
.pl-aviso.ok{background:var(--green-bg);border-color:#A6F4C5}.pl-aviso.erro{background:var(--red-bg);border-color:#FECDCA}
.pl-lnk{background:none;border:0;padding:0;font:inherit;font-weight:700;color:var(--primary-dark);cursor:pointer;text-decoration:underline}
.pl-resumo{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}
.pl-resumo span{padding:6px 10px;border-radius:8px;background:#F2F4F7;font-size:12px;font-weight:600;color:#344054}
.pl-resumo span b{color:var(--strong)}
.pl-bloco{display:grid;grid-template-columns:92px 1fr;gap:12px;margin-bottom:10px}
.pl-hora{font-size:12px;font-weight:800;color:var(--strong);padding-top:11px;font-variant-numeric:tabular-nums}
.pl-card{border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:#fff}
.pl-card.agenda{background:#F2F4F7;border-style:dashed}.pl-card.almoco{background:#FFFBEB;border-color:#FDE68A}
.pl-card.fechamento{background:var(--primary-50);border-color:#BFD7FF}
.pl-card.bloco{border-left:4px solid var(--primary)}.pl-card.bloco.resposta{border-left-color:#16A34A}
.pl-card h4{margin:0;font-size:13px;color:var(--strong)}.pl-card .dica{margin:2px 0 6px;font-size:11.5px;color:#475467}
.pl-item{display:flex;gap:9px;align-items:flex-start;padding:7px 0;border-top:1px solid #F2F4F7}
.pl-item:first-of-type{border-top:0}
.pl-item input{margin-top:2px;width:16px;height:16px;accent-color:var(--primary);flex:0 0 auto}
.pl-item .txt{min-width:0;flex:1}
.pl-item .cli{background:none;border:0;padding:0;font:inherit;font-size:12.5px;font-weight:700;color:var(--primary-dark);cursor:pointer;text-align:left}
.pl-item .cli:hover{text-decoration:underline}
.pl-item .ac{font-size:12px;color:#344054}.pl-item .leve{color:var(--muted)}
.pl-item .mot{display:flex;flex-wrap:wrap;gap:4px;margin-top:3px}
.pl-item .mot span{font-size:10.5px;padding:2px 7px;border-radius:999px;background:#F2F4F7;color:#475467}
.pl-item .mot span.forte{background:var(--red-bg);color:var(--red)}.pl-item .mot span.pend{background:var(--yellow-bg);color:var(--yellow)}
.pl-item .mot span.grupo{background:var(--laranja-bg);color:var(--laranja)}
.pl-item.feito{opacity:.5}.pl-item.feito .ac,.pl-item.feito .cli{text-decoration:line-through}
.pl-vazio{padding:22px;text-align:center;color:var(--muted);font-size:13px}
.pl-mais{margin-top:10px;border:1px solid var(--border);border-radius:10px;padding:8px 12px}.pl-mais summary{cursor:pointer;font-size:12.5px;font-weight:700;color:#344054}
`;
  document.head.appendChild(css);

  const raiz = document.createElement('div');
  raiz.className = 'pl-over'; raiz.hidden = true;
  raiz.innerHTML = '<section class="pl-modal" role="dialog" aria-modal="true" aria-labelledby="pl-titulo"><header><div><h2 id="pl-titulo">Planejar meu dia</h2><p id="pl-sub"></p></div><button type="button" class="fechar" aria-label="Fechar" data-pl="fechar">✕</button></header><div class="pl-corpo" id="pl-corpo"></div><footer class="pl-rodape" id="pl-rodape"></footer></section>';
  document.body.appendChild(raiz);
  const $ = (id) => document.getElementById(id);

  // ── utilidades de data e de armazenamento ──
  const isoDeMs = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const proximoDiaUtil = (iso) => {
    if (window.CalendarioEmpresa) return CalendarioEmpresa.proximoDiaUtil(iso); // pula também os feriados cadastrados pela Gestão
    let t = Date.parse(iso + 'T12:00:00-03:00'); do { t += 86400000; } while ([0, 6].includes(new Date(t - 3 * 3600000).getUTCDay())); return isoDeMs(t);
  };
  const nomeDia = (iso) => { const d = new Date(Date.parse(iso + 'T12:00:00-03:00') - 3 * 3600000); return DIAS[d.getUTCDay()] + ', ' + iso.split('-').reverse().slice(0, 2).join('/'); };
  const hmDur = (min) => { const h = Math.floor(min / 60), m = min % 60; return h ? h + 'h' + (m ? String(m).padStart(2, '0') : '') : m + ' min'; };
  const chavePlanos = () => 'cshub-planos-impl:' + ((typeof session !== 'undefined' && session && session.nome) || '') + ':' + (ismSel || '');
  const lerPlanos = () => { try { return JSON.parse(localStorage.getItem(chavePlanos())) || {}; } catch (_) { return {}; } };
  const salvarPlanos = (p) => { const ks = Object.keys(p).sort().slice(-10), o = {}; ks.forEach((k) => { o[k] = p[k]; }); try { localStorage.setItem(chavePlanos(), JSON.stringify(o)); } catch (_) { /* cheio: segue sem guardar */ } };
  const prefsHorario = () => { let p = null; try { p = JSON.parse(localStorage.getItem('cshub-plano-horario')); } catch (_) { /* sem preferência */ } return Object.assign({ inicioDia: '08:00', fimDia: '18:00', almIni: '12:00', almFim: '13:30' }, p || {}); };

  /** Ids que ficaram de planos de dias anteriores (e não foram marcados como feitos). */
  function pendentesAntes(data) {
    const ids = new Set();
    for (const [d, p] of Object.entries(lerPlanos()).sort((x, y) => x[0].localeCompare(y[0]))) {
      if (d >= data) continue;
      const feitos = new Set(p.feitos || []);
      for (const it of [...p.blocos.flatMap((b) => b.itens), ...(p.naoCoube || [])]) if (!feitos.has(it.id)) ids.add(it.id);
      for (const id of feitos) ids.delete(id);
    }
    return [...ids];
  }
  /** Partes de atividades longas já feitas em outro dia: o servidor não repete. */
  function concluidosAntes(data) {
    const ids = new Set();
    for (const [d, p] of Object.entries(lerPlanos())) if (d !== data) for (const id of (p.feitos || [])) if (ID_PARTE.test(id)) ids.add(id);
    return [...ids];
  }

  // ── abrir / fechar ──
  function abrir() {
    raiz.hidden = false;
    const hoje = isoDeMs(Date.now()), p = lerPlanos()[hoje];
    if (p) renderPlano(p); else passoAgenda(hoje);
  }
  function fechar() { raiz.hidden = true; }
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !raiz.hidden) fechar(); });
  window.abrirPlanejadorImplantacao = abrir;
  window.planejarIniciar = () => {
    const b = $('btn-planejar');
    if (b) b.hidden = !(typeof TRILHA !== 'undefined' && TRILHA === 'padrao' && typeof session !== 'undefined' && session && ['gestao', 'ism'].includes(session.nivel));
  };

  // ── passo 1: dia, agenda e expediente ──
  async function passoAgenda(data) {
    dataSel = data;
    $('pl-sub').textContent = 'O que fazer primeiro nas implantações: kickoffs, cronogramas, configurações e respostas.';
    $('pl-corpo').innerHTML = '<div class="pl-vazio">Buscando a agenda…</div>'; $('pl-rodape').innerHTML = '';
    try {
      opc = await apiGet('planejar-implantacao-opcoes', { data, ...(ismSel ? { ismId: ismSel } : {}) });
    } catch (e) {
      if (e.message === 'sessao') return;
      $('pl-corpo').innerHTML = '<div class="pl-aviso erro">Não foi possível abrir o planejamento: ' + esc(e.message) + '</div>'; return;
    }
    ismSel = String(opc.ismId);
    comps = (opc.agenda.eventos || []).map((e) => ({ ...e }));
    renderPassoAgenda();
  }
  function renderPassoAgenda() {
    const h = prefsHorario(), hoje = isoDeMs(Date.now()), amanha = proximoDiaUtil(hoje), ag = opc.agenda || {};
    const nPainel = (ag.eventos || []).filter((e) => e.doPainel).length, nGoogle = (ag.eventos || []).length - nPainel;
    let aviso = '';
    if (!opc.minhaAgenda) aviso = '<div class="pl-aviso">A agenda do Google lida é a de quem está logado. Aqui entram as reuniões marcadas pelo painel' + (nPainel ? ' (' + nPainel + ')' : '') + '; informe o resto à mão.</div>';
    else if (ag.erro) aviso = '<div class="pl-aviso erro">' + esc(ag.erro) + ' <button type="button" class="pl-lnk" data-pl="conectar">Conectar de novo</button></div>';
    else if (ag.conectada) aviso = '<div class="pl-aviso ok">Puxei ' + nGoogle + ' compromisso(s) da sua agenda do Google' + (nPainel ? ' e ' + nPainel + ' reunião(ões) do painel que ainda não estavam nela' : '') + '. Confira e ajuste se precisar.</div>';
    else aviso = '<div class="pl-aviso">Conecte a sua agenda do Google para as reuniões entrarem sozinhas. Ela só é lida, nada é criado nem alterado. <button type="button" class="pl-lnk" data-pl="conectar">Conectar minha agenda</button> ' + (nPainel ? '(as ' + nPainel + ' reunião(ões) marcadas pelo painel já entraram abaixo)' : '') + '</div>';
    $('pl-corpo').innerHTML = `
      <div class="pl-sec"><h3>Qual dia?</h3><div class="pl-dias">${[[hoje, 'Hoje'], [amanha, 'Próximo dia útil']].map(([d, n]) => `<button type="button" class="pl-chip ${d === dataSel ? 'on' : ''}" data-pl="dia" data-d="${d}">${n} · ${nomeDia(d)}</button>`).join('')}</div></div>
      ${opc.nivel === 'gestao' ? `<div class="pl-sec"><h3>Plano de quem?</h3><div class="pl-linha"><label>ISM<select id="pl-ism">${opc.isms.map((o) => `<option value="${o.id}" ${String(o.id) === ismSel ? 'selected' : ''}>${esc(o.nome)}</option>`).join('')}</select></label></div></div>` : ''}
      <div class="pl-sec"><h3>Já tem reunião ou compromisso marcado neste dia?</h3><p class="ajuda">O plano encaixa as atividades nos horários livres, em volta do que estiver aqui.</p>${aviso}<div id="pl-comps"></div><button type="button" class="btn sec" data-pl="add">+ Adicionar compromisso</button></div>
      <div class="pl-sec"><h3>Expediente</h3><div class="pl-linha">
        <label>Início<input type="time" id="pl-ini" value="${h.inicioDia}"></label><label>Fim<input type="time" id="pl-fim" value="${h.fimDia}"></label>
        <label>Almoço, de<input type="time" id="pl-alm-ini" value="${h.almIni}"></label><label>até<input type="time" id="pl-alm-fim" value="${h.almFim}"></label></div></div>
      <div id="pl-erro"></div>`;
    renderComps();
    $('pl-rodape').innerHTML = '<span class="leve" style="font-size:12px;color:var(--muted)">O que não couber entra primeiro no plano do próximo dia.</span><div class="dir"><button type="button" class="btn sec" data-pl="fechar">Cancelar</button><button type="button" class="btn prim" id="pl-montar" data-pl="montar">Montar meu dia</button></div>';
  }
  function renderComps() {
    const el = $('pl-comps'); if (!el) return;
    el.innerHTML = comps.map((c, i) => `<div class="pl-comp"><input type="time" aria-label="Início" value="${esc(c.inicio)}" data-i="${i}" data-c="inicio"><input type="time" aria-label="Fim" value="${esc(c.fim)}" data-i="${i}" data-c="fim"><input type="text" aria-label="Descrição" placeholder="Ex.: kickoff com cliente" maxlength="80" value="${esc(c.titulo)}" data-i="${i}" data-c="titulo"><button type="button" class="rm" aria-label="Tirar" data-pl="rm" data-i="${i}">×</button></div>`).join('')
      || '<p class="ajuda" style="margin:0 0 8px;font-size:12px;color:var(--muted)">Nenhum compromisso. Se tiver reunião, adicione aqui.</p>';
  }

  // ── montar ──
  async function montar() {
    const v = (id) => $(id).value;
    const h = { inicioDia: v('pl-ini'), fimDia: v('pl-fim'), almIni: v('pl-alm-ini'), almFim: v('pl-alm-fim') };
    const err = $('pl-erro');
    if (comps.some((c) => (c.inicio || c.fim) && !(c.inicio && c.fim && c.fim > c.inicio))) { err.innerHTML = '<div class="pl-aviso erro">Confira os horários dos compromissos: cada um precisa de início e fim, com o fim depois do início.</div>'; return; }
    try { localStorage.setItem('cshub-plano-horario', JSON.stringify(h)); } catch (_) { /* sem preferência */ }
    const btn = $('pl-montar'); btn.disabled = true; btn.textContent = 'Montando…';
    try {
      const p = await apiPost('planejar-implantacao', {
        data: dataSel, ismId: ismSel ? Number(ismSel) : undefined, inicioDia: h.inicioDia, fimDia: h.fimDia, almoco: { inicio: h.almIni, fim: h.almFim },
        compromissos: comps.filter((c) => c.inicio && c.fim).map((c) => ({ inicio: c.inicio, fim: c.fim, titulo: c.titulo })),
        pendentes: pendentesAntes(dataSel), concluidos: concluidosAntes(dataSel),
      });
      const planos = lerPlanos(), anterior = planos[dataSel];
      p.feitos = anterior ? anterior.feitos || [] : [];
      planos[dataSel] = p; salvarPlanos(planos);
      renderPlano(p);
    } catch (e) {
      if (e.message === 'sessao') return;
      err.innerHTML = '<div class="pl-aviso erro">Não foi possível montar o plano: ' + esc(e.message) + '</div>'; btn.disabled = false; btn.textContent = 'Montar meu dia';
    }
  }

  // ── passo 2: o plano ──
  function itemHtml(it, feitos) {
    const feito = feitos.has(it.id);
    const mot = (it.motivos || []).slice(0, 4).map((m) => `<span class="${/estour|Urgência: urgente|não compareceu|sem resposta/i.test(m) ? 'forte' : /plano anterior/.test(m) ? 'pend' : /CNPJs:/.test(m) ? 'grupo' : ''}">${esc(m)}</span>`).join('');
    const tag = it.grupoTotal > 1 ? `<span class="mot" style="display:inline-flex;margin-left:6px"><span class="grupo">Grupo · ${it.grupoTotal} CNPJs</span></span>` : '';
    return `<div class="pl-item ${feito ? 'feito' : ''}"><input type="checkbox" ${feito ? 'checked' : ''} data-pl="feito" data-id="${esc(it.id)}" aria-label="Feito: ${esc(it.razao)}">
      <div class="txt"><button type="button" class="cli" data-pl="abrir" data-caso="${esc(it.casoId)}">${esc(String(it.razao).replace(/ · grupo de \d+ CNPJs$/, ''))}</button>${tag}
      <div class="ac">${esc(it.acao)}${it.detalhe ? ` <span class="leve">· ${esc(it.detalhe)}</span>` : ''}${it.tipo === 'tarefa' ? ` <span class="leve">· ${hmDur(it.minutos)}</span>` : ''}</div>${mot ? `<div class="mot">${mot}</div>` : ''}</div></div>`;
  }
  function renderPlano(p) {
    dataSel = p.data;
    const feitos = new Set(p.feitos || []), todos = p.blocos.flatMap((b) => b.itens), nFeitos = todos.filter((i) => feitos.has(i.id)).length, hoje = isoDeMs(Date.now());
    $('pl-sub').textContent = (p.data === hoje ? 'Hoje' : 'Dia') + ': ' + nomeDia(p.data) + ' · montado às ' + new Date(p.geradoEm).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
    const r = p.resumo || {};
    const resumo = `<div class="pl-resumo"><span><b>${todos.length}</b> atividades no plano</span><span><b>${nFeitos}</b> ${nFeitos === 1 ? 'feita' : 'feitas'}</span>${p.naoCoube.length ? `<span><b>${p.naoCoube.length}</b> ficam para o próximo dia</span>` : ''}${r.grupos ? `<span><b>${r.grupos}</b> ${r.grupos === 1 ? 'grupo de CNPJs' : 'grupos de CNPJs'} (configuração pesa mais)</span>` : ''}${r.livresMin != null ? `<span><b>${hmDur(r.livresMin)}</b> livres</span>` : ''}</div>`;
    const blocos = p.blocos.map((b) => {
      const cls = b.tipo === 'bloco' ? 'bloco' + (b.titulo === 'Responder quem procurou' ? ' resposta' : '') : b.tipo;
      const cab = b.tipo === 'tarefa' ? '' : `<h4>${esc(b.titulo)}${b.itens.length > 1 ? ` <span class="leve">· ${b.itens.length} clientes</span>` : ''}</h4>${b.dica ? `<p class="dica">${esc(b.dica)}</p>` : ''}`;
      return `<div class="pl-bloco"><div class="pl-hora">${b.inicioHm}–${b.fimHm}</div><div class="pl-card ${cls}">${cab}${b.itens.map((it) => itemHtml(it, feitos)).join('')}</div></div>`;
    }).join('');
    const nao = p.naoCoube.length ? `<details class="pl-mais"><summary>Não coube neste dia (${p.naoCoube.length}): entra primeiro no próximo plano</summary>${p.naoCoube.map((it) => itemHtml(it, feitos)).join('')}</details>` : '';
    $('pl-corpo').innerHTML = resumo + (blocos || '<div class="pl-vazio">Nada para planejar neste dia.</div>') + nao;
    $('pl-rodape').innerHTML = `<button type="button" class="btn sec" data-pl="refazer" data-d="${p.data}">Refazer o plano</button><button type="button" class="btn sec" data-pl="copiar">Copiar o plano</button><div class="dir"><button type="button" class="btn prim" data-pl="fechar">Fechar</button></div>`;
  }
  function marcarFeito(id, ok) {
    const planos = lerPlanos(), p = planos[dataSel]; if (!p) return;
    const s = new Set(p.feitos || []); ok ? s.add(id) : s.delete(id); p.feitos = [...s]; salvarPlanos(planos); renderPlano(p);
  }
  function copiar() {
    const p = lerPlanos()[dataSel]; if (!p) return;
    const linhas = ['Plano do dia: ' + nomeDia(p.data), ''];
    for (const b of p.blocos) {
      linhas.push(`${b.inicioHm}–${b.fimHm}  ${b.tipo === 'tarefa' ? b.itens[0].acao + ': ' + b.itens[0].razao : b.titulo}`);
      if (b.tipo !== 'tarefa') for (const it of b.itens) linhas.push(`   • ${it.razao} — ${it.acao}`);
    }
    if (p.naoCoube.length) linhas.push('', 'Ficou para o próximo dia: ' + p.naoCoube.map((i) => i.razao).join('; '));
    const txt = linhas.join('\n');
    (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject(new Error('sem área de transferência'))).then(() => toast('Plano copiado.'), () => prompt('Copie o plano:', txt));
  }

  // ── eventos (delegados) ──
  raiz.addEventListener('click', (ev) => {
    if (ev.target === raiz) { fechar(); return; }
    const b = ev.target.closest('[data-pl]'); if (!b) return;
    const a = b.dataset.pl;
    if (a === 'fechar') fechar();
    else if (a === 'dia' || a === 'refazer') passoAgenda(b.dataset.d);
    else if (a === 'add') { comps.push({ inicio: '', fim: '', titulo: '' }); renderComps(); }
    else if (a === 'rm') { comps.splice(Number(b.dataset.i), 1); renderComps(); }
    else if (a === 'montar') montar();
    else if (a === 'copiar') copiar();
    else if (a === 'conectar') window.open('/api/clickup?action=conectar-agenda-implantacao', '_blank');
    else if (a === 'abrir') { fechar(); if (typeof window.abrirCard === 'function') window.abrirCard(b.dataset.caso); }
  });
  raiz.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.matches('[data-pl="feito"]')) marcarFeito(t.dataset.id, t.checked);
    else if (t.id === 'pl-ism') { ismSel = t.value; passoAgenda(dataSel); }
  });
  raiz.addEventListener('input', (ev) => {
    const t = ev.target; if (!t.dataset || t.dataset.c == null) return;
    comps[Number(t.dataset.i)][t.dataset.c] = t.value;
  });
  window.addEventListener('storage', (ev) => { if (ev.key === 'cshub-agenda-conectada' && !raiz.hidden && $('pl-comps')) passoAgenda(dataSel); });
})();
