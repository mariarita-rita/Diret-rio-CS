// Aba "Cronograma" (trilha padrão): depois do kickoff o ISM planeja o cronograma de implantação com o cliente.
//   1. Busca a transcrição do Meet (ou cola) e a IA ESTRUTURA o que foi combinado (módulos, tópicos, pessoas, datas em que
//      o cliente não pode). As DATAS são calculadas pelo servidor com a agenda real do ISM.
//   2. O ISM edita o rascunho (nada vai ao cliente nem à agenda antes de publicar).
//   3. Publicar cria as reuniões na agenda (Meet incluso) e gera o link da página do cliente (cronograma.html), onde ele
//      ajusta datas, pede ajuste de conteúdo e confirma. O ISM acompanha pedidos e aceite aqui e no sino.
// Projeto sem kickoff (migrado/já em andamento): em vez de estruturar o kickoff, a IA SUGERE os próximos treinamentos a partir
// de uma reunião de treinamento ou alinhamento (dúvidas do cliente, o que ele vai usar mais, o que ficou sem concluir) e o ISM
// escolhe e edita antes de virar rascunho.
// Servidor: api/_lib/cronograma.js (ação cronograma-hub); IA: ações estruturar-cronograma e sugerir-treinamentos em api/ia.js.
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc;

  u.css('cronograma', `
.cr-linha{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:start}
.cr-item{border:1px solid var(--border);border-radius:9px;padding:10px 12px;margin-bottom:10px;background:#fff}
.cr-item.config{background:#F9FAFB;border-style:dashed}
.cr-item .cab{display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap}
.cr-item .cab .tipo{font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
.cr-item .cab .ex{margin-left:auto}
.cr-g{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}
.cr-g label{font-size:10.5px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.03em;display:flex;flex-direction:column;gap:3px}
.cr-g .larga{grid-column:1/-1}
.cr-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--border-2);border-radius:999px;padding:3px 10px;font-size:11.5px;background:#fff;margin:0 6px 6px 0}
.cr-chip button{border:0;background:none;cursor:pointer;color:var(--muted);padding:0}
.cr-pessoa{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px 8px;align-items:center;padding:8px 0;border-bottom:1px solid #F2F4F7}
.cr-pessoa .ctl{grid-column:1/-1;display:flex;gap:10px;align-items:center}
.cr-pessoa .ctl select{width:auto;min-width:120px}
.cr-ev{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid #F2F4F7;font-size:12.5px}
.cr-ev:last-child{border-bottom:0}
.cr-ev .qd{min-width:106px;font-weight:800;font-size:12px}
.cr-link{display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:var(--primary-50);border:1px solid var(--primary-100);border-radius:8px;padding:8px 10px;font-size:12px;word-break:break-all}
.cr-pedido{border:1px solid #FCD34D;background:var(--yellow-bg);border-radius:8px;padding:10px 12px;margin-bottom:8px;font-size:12.5px}
.cr-pedido.fechado{background:#F9FAFB;border-color:var(--border);color:var(--muted)}
.cr-sug{border-left:4px solid var(--primary)}.cr-sug.off{opacity:.55}
.cr-mot{display:inline-block;font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:999px;background:#F2F4F7;color:#475467;margin:0 5px 4px 0}
.cr-mot.duvida{background:var(--yellow-bg);color:var(--yellow)}.cr-mot.uso_principal{background:var(--primary-50);color:var(--primary-dark)}
.cr-mot.nao_concluido{background:var(--laranja-bg);color:var(--laranja)}.cr-mot.combinado{background:var(--green-bg);color:var(--green)}
.cr-porque{font-size:12px;color:#475467;margin:2px 0 8px}
`);

  const MODULOS = { cadastro: 'Cadastro', notas_fiscais: 'Notas Fiscais', financeiro: 'Financeiro', faturamento: 'Faturamento', outro: 'Outro' };
  const DUR_PADRAO = { cadastro: 90, notas_fiscais: 90, financeiro: 60, faturamento: 120, outro: 60 };
  const STATUS = {
    rascunho: ['amarelo', 'Rascunho (o cliente ainda não vê)'], publicado: ['azul', 'Enviado ao cliente'],
    ajuste_pedido: ['vermelho', 'O cliente pediu ajuste'], aceito: ['verde', 'Confirmado pelo cliente'],
  };
  const SIT = { agendado: 'agendado', realizado: 'realizado ✅', nao_compareceu: 'não compareceu', a_publicar: 'a publicar', sem_reserva: 'sem reunião na agenda' };
  const dia = (iso) => (iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '—');
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const SP = { timeZone: 'America/Sao_Paulo' };
  const semana = (ms) => new Date(ms).toLocaleDateString('pt-BR', { ...SP, weekday: 'short' }).replace('.', '');
  const semanaIso = (iso) => (iso ? new Date(iso + 'T12:00:00-03:00').toLocaleDateString('pt-BR', { ...SP, weekday: 'short' }).replace('.', '') : '');

  async function render(el, ctx) {
    const p = ctx.projeto;
    const est = { cron: null, link: null, edit: null, avisos: [], transcricao: '', buscando: false, estruturando: false };
    el.innerHTML = '<div class="hp-vazio">Carregando o cronograma…</div>';
    try { const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'ler' }); est.cron = r.cronograma; est.link = r.link; }
    catch (e) { el.innerHTML = '<div class="hp-erro">' + esc(u.erro(e)) + '</div>'; return; }
    est.edit = est.cron && est.cron.status === 'rascunho' ? clone(est.cron) : null;
    // Principal de um grupo: cada encontro diz para quais CNPJs vale (vazio = grupo todo).
    const gUi = HP.componentes.grupoUi;
    est.unidadesG = null;
    if (gUi && gUi.grupoDoPrincipal(ctx)) { try { est.unidadesG = (await gUi.dados(ctx)).unidades; } catch (_) { est.unidadesG = null; } }
    const edita = ctx.podeEditar;
    const M = () => HP.componentes.mensagens;
    const $ = (s) => el.querySelector(s);

    // ── dados para as mensagens prontas ──
    const extraMsg = () => {
      const c = est.cron || {};
      const itens = c.itens || [];
      const futuros = itens.filter((i) => i.tipo !== 'config' && i.inicio && i.inicio > Date.now() && i.situacao === 'agendado').sort((a, b) => a.inicio - b.inicio);
      const notas = futuros.find((i) => i.modulo === 'notas_fiscais') || futuros[0];
      const pend = p.linkFormularioTributario ? location.origin + p.linkFormularioTributario : '';
      return {
        linkCronograma: est.link || '', linkTributario: pend, dataLimite: c.dataLimiteDados || null, dataReuniao: c.kickoffEm || null,
        treinamento: notas ? { titulo: notas.titulo, inicio: notas.inicio } : null, proximoEncontro: futuros[0] ? futuros[0].inicio : null,
        aoEnviar: () => {},
      };
    };

    function topo() {
      const c = est.cron;
      if (!c) return '';
      const [cls, rot] = STATUS[c.status] || ['cinza', c.status];
      return '<div class="hp-linha" style="margin-bottom:12px"><span class="selo ' + cls + '">' + esc(rot) + '</span>'
        + (c.status !== 'rascunho' ? '<span class="hp-dica">versão ' + c.versao + (c.publicadoEm ? ' · publicada em ' + u.dataHoraCompleta(c.publicadoEm) : '') + (c.abriuEm ? ' · o cliente abriu em ' + u.dataHoraCompleta(c.abriuEm) : ' · o cliente ainda não abriu') + '</span>' : '')
        + (c.aceite ? '<span class="selo verde">✅ confirmado em ' + u.dataHoraCompleta(c.aceite.em) + '</span>' : '') + '</div>';
    }

    // ══════════ 1) Sem cronograma: planejar ══════════
    // Duas origens: o kickoff (processo novo: a IA estrutura o que foi combinado) ou uma reunião de treinamento/alinhamento
    // qualquer (projeto migrado ou já em andamento: a IA SUGERE os próximos treinamentos e o ISM escolhe).
    const fmtReuniao = (r) => u.dataHoraCompleta(r.inicio) + ' · ' + r.nome + (r.kickoff ? ' (kickoff)' : '');
    function desenharPlanejar() {
      est.sug = null;
      const ck = ctx.card && ctx.card.kickoff;
      const semProcesso = !ck; // sem etapa de kickoff: veio do painel antigo ou já estava em andamento
      const aviso = semProcesso
        ? '<div class="hp-aviso">Este projeto não passou pela etapa de kickoff (veio do painel antigo ou já estava em andamento). Escolha a reunião de <b>treinamento ou alinhamento</b> mais recente e peça sugestões do que treinar a seguir: a IA aponta as dúvidas do cliente, o que ele vai usar mais e o que ficou sem concluir, e você escolhe e ajusta.</div>'
        : (ck.etapa !== 'realizado'
          ? '<div class="hp-aviso atencao">O cronograma costuma ser planejado <b>depois do kickoff</b>' + (ck.etapa === 'agendado' ? ' (que está agendado' + (ck.quando ? ' para ' + u.dataHoraCompleta(ck.quando) : '') + ')' : '') + '. Você pode montar agora assim mesmo, mas sem a transcrição a IA não tem o que estruturar.</div>' : '');
      const btnKick = '<button class="btn ' + (semProcesso ? '' : 'prim') + '" type="button" id="cr-ia">✨ Estruturar o kickoff com IA e montar o rascunho</button>';
      const btnSug = '<button class="btn ' + (semProcesso ? 'prim' : '') + '" type="button" id="cr-sug">💡 Sugerir treinamentos a partir desta reunião</button>';
      el.innerHTML = aviso + '<div class="hp-card"><h3>🗓️ Planejar cronograma <span class="dica">a IA só lê a reunião; as datas saem da sua agenda real</span></h3>'
        + (edita ? '<div class="hp-campo"><label>Reunião de origem</label><div class="hp-acoes"><select class="hp-sel" id="cr-reuniao" style="max-width:520px"><option value="">' + (semProcesso ? 'Carregando as reuniões…' : 'Automático: o kickoff mais recente') + '</option></select>'
          + '<button class="btn peq" type="button" id="cr-buscar">🔎 Buscar transcrição no Meet</button><span class="hp-dica" id="cr-busca-st"></span></div></div>'
          + '<div class="hp-campo"><label>Transcrição ou anotações da reunião</label><textarea id="cr-trans" class="hp-ta" style="min-height:200px" placeholder="Cole aqui a transcrição ou as anotações (ou escolha a reunião e use o botão acima)">' + esc(est.transcricao) + '</textarea></div>'
          + '<div class="hp-acoes">' + (semProcesso ? btnSug + btnKick : btnKick + btnSug) + '<button class="btn" type="button" id="cr-manual">Montar do zero (sem IA)</button></div>'
          + '<div class="hp-dica" style="margin-top:8px">Nada vai ao cliente nem à agenda antes de você revisar e publicar. A IA não escolhe datas: ela lê módulos, tópicos, pessoas e as datas em que o cliente não pode.</div>'
          : '<div class="hp-vazio">Ainda não há cronograma neste projeto.</div>')
        + '</div>';
      if (!edita) return;
      const trans = $('#cr-trans'), sel = $('#cr-reuniao');
      trans.addEventListener('input', () => { est.transcricao = trans.value; });
      const reuniaoEscolhida = () => (est.reunioes || []).find((r) => r.id === sel.value) || null;
      const carregarReunioes = async () => {
        try {
          if (!est.reunioes) est.reunioes = (await u.apiPost('cronograma-hub', { id: p.id, op: 'reunioes' })).reunioes || [];
        } catch (_) { est.reunioes = []; }
        if (!sel.isConnected) return;
        const rs = est.reunioes;
        sel.innerHTML = '<option value="">' + (semProcesso ? (rs.length ? 'Cole a transcrição abaixo (sem reunião escolhida)' : 'Nenhuma reunião do projeto na agenda: cole a transcrição') : 'Automático: o kickoff mais recente') + '</option>'
          + rs.map((r) => '<option value="' + esc(r.id) + '">' + esc(fmtReuniao(r)) + '</option>').join('');
        if (semProcesso && rs.length) sel.value = (rs.find((r) => !r.kickoff) || rs[0]).id;
      };
      carregarReunioes();
      $('#cr-buscar').onclick = async (ev) => {
        const b = ev.currentTarget, st = $('#cr-busca-st'); b.disabled = true; st.textContent = 'Buscando…';
        try {
          const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'transcricao', ...(sel.value ? { reservaId: sel.value } : {}) });
          if (r.encontrada) { est.transcricao = r.texto; trans.value = r.texto; st.textContent = 'Encontrada: ' + (r.reserva ? r.reserva.nome : 'reunião') + '.'; }
          else {
            const msg = { sem_reuniao: sel.value ? 'Não achei essa reunião. Cole a transcrição.' : 'Não há reunião de kickoff já realizada neste projeto. Escolha outra reunião na lista ou cole a transcrição.', sem_google: 'A agenda do Google do ISM não está conectada, ou a reunião não foi criada pelo painel. Cole a transcrição.',
              sem_anotacao_ainda: 'O Google ainda não anexou a anotação desta reunião (costuma levar alguns minutos). Tente de novo mais tarde ou cole a transcrição.', anotacao_vazia: 'A anotação do Meet está vazia. Cole a transcrição.', google_erro: 'Não consegui ler o Google agora. Cole a transcrição.' }[r.motivo] || 'Não encontrei a transcrição. Cole-a abaixo.';
            st.textContent = msg;
          }
        } catch (e) { st.textContent = ''; u.toast(u.erro(e), true); }
        finally { b.disabled = false; }
      };
      $('#cr-ia').onclick = async (ev) => {
        const b = ev.currentTarget, t = trans.value.trim(), rotulo = b.textContent;
        if (t.length < 20) { u.toast('Cole ou busque a transcrição do kickoff primeiro.', true); return; }
        b.disabled = true; b.textContent = 'Lendo a reunião…';
        try {
          const a = await u.apiIa('estruturar-cronograma', { id: p.id, transcricao: t });
          b.textContent = 'Montando as datas com a sua agenda…';
          const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'rascunho', estrutura: a.estrutura, ...(reuniaoEscolhida() ? { reuniaoEm: reuniaoEscolhida().inicio } : {}) });
          est.cron = r.cronograma; est.edit = clone(r.cronograma); est.avisos = r.avisos || [];
          desenhar();
        } catch (e) { u.toast(u.erro(e), true); b.disabled = false; b.textContent = rotulo; }
      };
      $('#cr-sug').onclick = async (ev) => {
        const b = ev.currentTarget, t = trans.value.trim(), rotulo = b.textContent;
        if (t.length < 20) { u.toast('Cole ou busque a transcrição da reunião primeiro.', true); return; }
        b.disabled = true; b.textContent = 'Lendo a reunião…';
        try {
          const a = await u.apiIa('sugerir-treinamentos', { id: p.id, transcricao: t });
          const r = reuniaoEscolhida();
          est.sug = { ...a, reuniaoEm: r ? r.inicio : null, config: false, acomp: a.acompanhamento !== false };
          est.sug.sugestoes.forEach((s) => { s.sel = s.prioridade !== 'baixa'; });
          desenharSugestoes();
        } catch (e) { u.toast(u.erro(e), true); b.disabled = false; b.textContent = rotulo; }
      };
      $('#cr-manual').onclick = async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        try {
          const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'rascunho', manual: true, estrutura: { treinamentos: [{ modulo: 'cadastro' }, { modulo: 'notas_fiscais' }], acompanhamento: true, ...(semProcesso ? { configuracoes: false } : {}) } });
          est.cron = r.cronograma; est.edit = clone(r.cronograma); est.avisos = r.avisos || [];
          desenhar();
        } catch (e) { u.toast(u.erro(e), true); b.disabled = false; }
      };
    }

    // ── Sugestões de treinamento (a partir de uma reunião): o ISM escolhe, edita e ordena; depois vira rascunho ──
    const MOTIVO = { duvida: '💬 Dúvida do cliente', uso_principal: '⭐ Vai usar bastante', nao_concluido: '⏳ Não concluído na reunião', combinado: '🤝 Combinado na reunião' };
    const PRIOR = { alta: 'Prioridade alta', media: 'Prioridade média', baixa: 'Prioridade baixa' };
    function desenharSugestoes() {
      const s = est.sug, n = s.sugestoes.filter((x) => x.sel).length;
      const card = (x, k) => '<div class="cr-item cr-sug' + (x.sel ? '' : ' off') + '" data-s="' + k + '">'
        + '<div class="cab"><label style="flex-direction:row;align-items:center;gap:6px;text-transform:none;font-size:12.5px;color:var(--strong)"><input type="checkbox" data-sf="sel"' + (x.sel ? ' checked' : '') + '> Incluir no cronograma</label>'
        + '<span class="hp-dica">' + PRIOR[x.prioridade] + '</span>'
        + '<span class="ex"><button class="hp-link" type="button" data-sup="' + k + '"' + (k === 0 ? ' disabled' : '') + ' title="Mover para cima">↑</button> <button class="hp-link" type="button" data-sdown="' + k + '"' + (k === s.sugestoes.length - 1 ? ' disabled' : '') + ' title="Mover para baixo">↓</button></span></div>'
        + '<div>' + x.motivos.map((m) => '<span class="cr-mot ' + m + '">' + MOTIVO[m] + '</span>').join('') + '</div>'
        + '<div class="cr-porque">' + esc(x.porque) + '</div>'
        + '<div class="cr-g"><label class="larga">Título<input class="hp-in" data-sf="titulo" value="' + esc(x.titulo) + '"></label>'
        + '<label>Módulo<select class="hp-sel" data-sf="modulo">' + Object.entries(MODULOS).map(([c, nm]) => '<option value="' + c + '"' + (x.modulo === c ? ' selected' : '') + '>' + nm + '</option>').join('') + '</select></label>'
        + '<label>Duração (min)<input class="hp-in" type="number" min="15" max="480" step="15" data-sf="duracaoMin" value="' + (x.duracaoMin || DUR_PADRAO[x.modulo] || 60) + '"></label>'
        + '<label class="larga">Tópicos (um por linha)<textarea class="hp-ta" style="min-height:64px" data-sf="topicos">' + esc((x.topicos || []).join('\n')) + '</textarea></label>'
        + '<label class="larga">Quem participa (separe por vírgula)<input class="hp-in" data-sf="participantes" value="' + esc((x.participantes || []).join(', ')) + '"></label>'
        + (est.unidadesG ? '<div class="larga"><span class="hp-dica">Vale para</span> <div class="hp-chips"><button type="button" class="hp-chip' + ((x.unidades || []).length ? '' : ' on') + '" data-sun-todos="' + k + '">Grupo todo</button>'
          + est.unidadesG.map((g) => '<button type="button" class="hp-chip' + ((x.unidades || []).includes(g.id) ? ' on' : '') + '" data-sun="' + k + '" data-id="' + esc(g.id) + '" title="' + esc(g.cliente) + '">' + esc(gUi.rotuloUnidade(g, false)) + '</button>').join('') + '</div></div>' : '')
        + '</div></div>';
      el.innerHTML = '<div class="hp-card"><h3>💡 Sugestões de treinamento <span class="dica">a partir da reunião' + (s.reuniaoEm ? ' de ' + u.dataHoraCompleta(s.reuniaoEm) : '') + '</span></h3>'
        + (s.resumoReuniao ? '<div class="hp-aviso"><b>O que a reunião mostrou:</b> ' + esc(s.resumoReuniao) + '</div>' : '')
        + '<div class="hp-dica" style="margin-bottom:10px">Marque os que entram, ajuste título, tópicos e duração, e ordene. Só entra no cronograma o que estiver marcado. Nada é enviado ao cliente ainda.</div>'
        + s.sugestoes.map(card).join('')
        + (s.jaCoberto && s.jaCoberto.length ? '<details style="margin:6px 0 12px"><summary class="hp-dica" style="cursor:pointer">Já resolvido na reunião (' + s.jaCoberto.length + '): não foi sugerido</summary><ul style="margin:6px 0 0 18px;font-size:12.5px">' + s.jaCoberto.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul></details>' : '')
        + '<div class="cr-item config"><label style="flex-direction:row;align-items:center;gap:6px;text-transform:none;font-size:12.5px;margin-bottom:6px"><input type="checkbox" id="sg-config"' + (s.config ? ' checked' : '') + '> Incluir configurações internas antes dos treinamentos <span class="hp-dica">(deixe desmarcado se o projeto já está configurado)</span></label>'
        + '<label style="flex-direction:row;align-items:center;gap:6px;text-transform:none;font-size:12.5px"><input type="checkbox" id="sg-acomp"' + (s.acomp ? ' checked' : '') + '> Incluir um acompanhamento 5 dias úteis depois do último treinamento</label></div>'
        + '<div class="hp-acoes"><button class="btn" type="button" id="sg-voltar">← Voltar</button><button class="btn prim" type="button" id="sg-montar"' + (n ? '' : ' disabled') + '>Montar o rascunho com ' + n + ' treinamento' + (n === 1 ? '' : 's') + '</button></div></div>';
      const trocar = (a, b) => { const l = s.sugestoes; [l[a], l[b]] = [l[b], l[a]]; desenharSugestoes(); };
      el.querySelectorAll('[data-sup]').forEach((b) => { b.onclick = () => trocar(Number(b.dataset.sup), Number(b.dataset.sup) - 1); });
      el.querySelectorAll('[data-sdown]').forEach((b) => { b.onclick = () => trocar(Number(b.dataset.sdown), Number(b.dataset.sdown) + 1); });
      el.querySelectorAll('.cr-sug').forEach((box) => {
        const x = s.sugestoes[Number(box.dataset.s)];
        box.querySelectorAll('[data-sf]').forEach((inp) => {
          const f = inp.dataset.sf;
          inp.addEventListener(f === 'sel' || f === 'modulo' ? 'change' : 'input', () => {
            if (f === 'sel') { x.sel = inp.checked; desenharSugestoes(); return; }
            if (f === 'duracaoMin') x.duracaoMin = Number(inp.value) || null;
            else if (f === 'topicos') x.topicos = inp.value.split('\n').map((t) => t.trim()).filter(Boolean).slice(0, 8);
            else if (f === 'participantes') x.participantes = inp.value.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 10);
            else x[f] = inp.value;
          });
        });
      });
      el.querySelectorAll('[data-sun-todos]').forEach((b) => { b.onclick = () => { s.sugestoes[Number(b.dataset.sunTodos)].unidades = []; desenharSugestoes(); }; });
      el.querySelectorAll('[data-sun]').forEach((b) => {
        b.onclick = () => { const x = s.sugestoes[Number(b.dataset.sun)], id = b.dataset.id, set = new Set(x.unidades || []); set.has(id) ? set.delete(id) : set.add(id); x.unidades = [...set]; desenharSugestoes(); };
      });
      $('#sg-config').onchange = (ev) => { s.config = ev.target.checked; };
      $('#sg-acomp').onchange = (ev) => { s.acomp = ev.target.checked; };
      $('#sg-voltar').onclick = () => { est.sug = null; desenharPlanejar(); };
      $('#sg-montar').onclick = async (ev) => {
        const b = ev.currentTarget, escolhidos = s.sugestoes.filter((x) => x.sel);
        if (!escolhidos.length) return;
        b.disabled = true; b.textContent = 'Montando as datas com a sua agenda…';
        try {
          const estrutura = {
            treinamentos: escolhidos.map((x) => ({ modulo: x.modulo, titulo: x.titulo, topicos: x.topicos, duracaoMin: x.duracaoMin, participantes: x.participantes, unidades: x.unidades || [] })),
            pessoas: s.pessoas, indisponibilidades: s.indisponibilidades, acompanhamento: s.acomp, configuracoes: s.config,
          };
          const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'rascunho', estrutura, ...(s.reuniaoEm ? { reuniaoEm: s.reuniaoEm } : {}) });
          est.cron = r.cronograma; est.edit = clone(r.cronograma); est.avisos = r.avisos || []; est.sug = null;
          desenhar();
        } catch (e) { u.toast(u.erro(e), true); b.disabled = false; b.textContent = 'Montar o rascunho'; }
      };
    }

    // ══════════ 2) Editor (rascunho ou edição de um publicado) ══════════
    const novoId = () => 'n' + Math.floor(Math.random() * 1e6).toString(36);
    const chipsUnidades = (i) => {
      const sel = new Set(i.unidades || []);
      return '<button type="button" class="hp-chip' + (sel.size ? '' : ' on') + '" data-un-todos="1">Grupo todo</button>'
        + est.unidadesG.map((x) => '<button type="button" class="hp-chip' + (sel.has(x.id) ? ' on' : '') + '" data-un-id="' + esc(x.id) + '" title="' + esc(x.cliente) + '">' + esc(gUi.rotuloUnidade(x, false)) + '</button>').join('');
    };
    // Linha "🏢 Vale para: Matriz, CGB" (só quando o projeto é o principal de um grupo).
    const paraQuem = (i) => {
      if (!est.unidadesG) return '';
      const nomes = (i.unidades || []).map((id) => { const x = est.unidadesG.find((y) => y.id === id); return x ? gUi.rotuloUnidade(x, false) : null; }).filter(Boolean);
      return '<div class="hp-dica">🏢 ' + (i.tipo === 'config' ? 'CNPJ: ' : 'Vale para: ') + (nomes.length ? esc(nomes.join(', ')) : 'grupo todo') + '</div>';
    };
    function linhaItem(i, k) {
      const config = i.tipo === 'config', reun = !config;
      return '<div class="cr-item ' + (config ? 'config' : '') + '" data-i="' + k + '">'
        + '<div class="cab"><span class="tipo">' + (i.tipo === 'treinamento' ? 'Treinamento' : i.tipo === 'acompanhamento' ? 'Acompanhamento' : 'Configuração interna (sem o cliente)') + '</span>'
        + (i.reservaId ? '<span class="selo azul" title="Já tem reunião na agenda: mudar data ou hora remarca a reunião ao publicar">na agenda</span>' : '')
        + '<button class="hp-link ex" type="button" data-rm="' + k + '">remover</button></div>'
        + '<div class="cr-g">'
        + '<label class="larga">Título<input class="hp-in" data-f="titulo" value="' + esc(i.titulo) + '"></label>'
        + (i.tipo === 'treinamento' ? '<label>Módulo<select class="hp-sel" data-f="modulo">' + Object.entries(MODULOS).map(([c, n]) => '<option value="' + c + '"' + (i.modulo === c ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label>' : '')
        + '<label>' + (config ? 'Pronto até' : 'Data') + '<input class="hp-in" type="date" data-f="data" value="' + esc(i.data || '') + '"></label>'
        + (reun ? '<label>Horário<input class="hp-in" type="time" data-f="hora" value="' + esc(i.hora || '') + '"></label>'
          + '<label>Duração (min)<input class="hp-in" type="number" min="15" max="480" step="15" data-f="duracaoMin" value="' + (i.duracaoMin || '') + '"></label>' : '')
        + (config ? '<label style="flex-direction:row;align-items:center;gap:6px;text-transform:none;font-size:12px"><input type="checkbox" data-f="dependeDados"' + (i.dependeDados ? ' checked' : '') + '> depende da tributação e do certificado</label>' : '')
        + (reun ? '<label class="larga">Tópicos (um por linha)<textarea class="hp-ta" style="min-height:64px" data-f="topicos">' + esc((i.topicos || []).join('\n')) + '</textarea></label>'
          + '<label class="larga">Quem participa (separe por vírgula)<input class="hp-in" data-f="participantes" value="' + esc((i.participantes || []).join(', ')) + '"></label>' : '')
        + (est.unidadesG ? '<div class="larga" data-un="' + k + '"><span class="hp-dica">' + (config ? 'Configuração de qual CNPJ' : 'Vale para') + '</span> <div class="hp-chips">' + chipsUnidades(i) + '</div></div>' : '')
        + '</div></div>';
    }

    function desenharEditor() {
      const c = est.edit, r = c.resumo;
      const pend = est.cron && est.cron.status !== 'rascunho';
      const opt = (valor, lista) => lista.map(([v, n]) => '<option value="' + v + '"' + (valor === v ? ' selected' : '') + '>' + n + '</option>').join('');
      el.innerHTML = topo()
        + (est.avisos.length ? '<div class="hp-aviso atencao">' + est.avisos.map((a) => '⚠️ ' + esc(a)).join('<br>') + '</div>' : '')
        + '<div class="hp-aviso">' + (pend ? 'Você está <b>editando um cronograma já enviado</b>. Ao publicar, as reuniões mudadas são remarcadas na agenda, o cliente recebe a nova versão no mesmo link e precisa confirmar de novo.'
          : 'Este é um <b>rascunho</b>: o cliente ainda não vê nada e a agenda não foi tocada. As datas foram calculadas com a sua agenda real, em dias úteis, entre 08h e 18h, sem o almoço e fora das datas em que o cliente disse que não pode.') + '</div>'
        + '<div class="hp-grid2"><div>'
        + '<div class="hp-card"><h3>📌 O que foi combinado</h3><div class="hp-form2">'
        + '<div class="hp-campo" style="grid-column:1/-1"><label>Operação do cliente</label><textarea class="hp-ta" data-r="operacao">' + esc(r.operacao) + '</textarea></div>'
        + '<div class="hp-campo"><label>Tributação</label><select class="hp-sel" data-r="tributacao">' + opt(r.tributacao, [['pendente', 'Pendente: o cliente ainda vai enviar'], ['recebida', 'Recebida'], ['nao_informada', 'Não informada']]) + '</select></div>'
        + '<div class="hp-campo"><label>Certificado digital</label><select class="hp-sel" data-r="certificado">' + opt(r.certificado, [['pendente', 'Pendente: falta enviar com a senha'], ['recebido', 'Recebido'], ['nao_possui', 'Não possui'], ['nao_informado', 'Não informado']]) + '</select></div>'
        + '<div class="hp-campo"><label>Modelo do certificado</label><input class="hp-in" data-r="certificadoModelo" value="' + esc(r.certificadoModelo) + '" placeholder="A1, A3…"></div>'
        + '<div class="hp-campo"><label>Prazo para o cliente enviar os dados</label><input class="hp-in" type="date" data-c="dataLimiteDados" value="' + esc(c.dataLimiteDados || '') + '"></div>'
        + '<div class="hp-campo" style="grid-column:1/-1"><label>Diagnóstico</label><textarea class="hp-ta" data-r="diagnostico">' + esc(r.diagnostico) + '</textarea></div></div></div>'
        + '<div class="hp-card"><h3>🗓️ Encontros e configurações <span class="dica">revise datas, tópicos e participantes</span></h3>'
        + c.itens.map(linhaItem).join('')
        + '<div class="hp-acoes"><button class="btn peq" type="button" data-add="treinamento">+ Treinamento</button><button class="btn peq" type="button" data-add="config">+ Configuração interna</button><button class="btn peq" type="button" data-add="acompanhamento">+ Acompanhamento</button><button class="hp-link" type="button" id="cr-ordenar">ordenar por data</button></div></div>'
        + '</div><div>'
        + '<div class="hp-card"><h3>👥 Pessoas <span class="dica">aparecem no resumo do cliente</span></h3>'
        + (c.pessoas.length ? '<div class="hp-dica" style="margin-bottom:2px">Nome e papel de cada pessoa. Marque quem é o responsável pela implantação de cada lado.</div>' : '')
        + c.pessoas.map((x, k) => '<div class="cr-pessoa" data-p="' + k + '"><input class="hp-in" data-pf="nome" value="' + esc(x.nome) + '"><input class="hp-in" data-pf="papel" value="' + esc(x.papel) + '" placeholder="papel"><div class="ctl"><select class="hp-sel" data-pf="lado"><option value="cliente"' + (x.lado === 'cliente' ? ' selected' : '') + '>Cliente</option><option value="londrisoft"' + (x.lado === 'londrisoft' ? ' selected' : '') + '>Londrisoft</option></select><label style="font-size:12px;display:flex;gap:4px;align-items:center"><input type="checkbox" data-pf="responsavel"' + (x.responsavel ? ' checked' : '') + '>responsável pela implantação</label><button class="hp-link" type="button" data-prm="' + k + '" style="margin-left:auto">remover</button></div></div>').join('')
        + '<button class="btn peq" type="button" id="cr-add-pessoa">+ Pessoa</button></div>'
        + '<div class="hp-card"><h3>🚫 Quando o cliente NÃO pode</h3>'
        + (c.indisponibilidades.length ? c.indisponibilidades.map((x, k) => '<span class="cr-chip">' + (x.de ? dia(x.de) + (x.ate && x.ate !== x.de ? ' a ' + dia(x.ate) : '') : 'toda ' + ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'][x.diaSemana]) + (x.periodo === 'manha' ? ' (manhã)' : x.periodo === 'tarde' ? ' (tarde)' : '') + (x.motivo ? ' · ' + esc(x.motivo) : '') + ' <button type="button" data-irm="' + k + '">✕</button></span>').join('') : '<div class="hp-dica">Nenhuma data informada.</div>')
        + '<div class="hp-linha" style="margin-top:8px"><input class="hp-in" type="date" id="cr-ind-de" style="width:140px"><input class="hp-in" type="date" id="cr-ind-ate" style="width:140px" title="até (opcional)"><select class="hp-sel" id="cr-ind-per" style="width:110px"><option value="dia">dia todo</option><option value="manha">manhã</option><option value="tarde">tarde</option></select><button class="btn peq" type="button" id="cr-ind-add">Adicionar</button></div>'
        + '<div class="hp-dica" style="margin-top:6px">Depois de mudar aqui, as datas dos encontros <b>não</b> são recalculadas sozinhas: ajuste-as nos cartões ao lado.</div></div>'
        + '</div></div>'
        + '<div class="hp-acoes" style="position:sticky;bottom:0;background:var(--bg);padding:10px 0">'
        + '<button class="btn" type="button" id="cr-salvar">💾 Salvar' + (pend ? ' alterações' : ' rascunho') + '</button>'
        + '<button class="btn prim" type="button" id="cr-publicar">' + (pend ? '📤 Publicar atualização e remarcar reuniões' : '📤 Publicar: criar as reuniões e gerar o link do cliente') + '</button>'
        + (pend ? '<button class="btn" type="button" id="cr-cancelar-edicao">Cancelar edição</button>' : '<button class="btn" type="button" id="cr-descartar" style="color:var(--red)">Descartar rascunho</button>') + '</div>';
      ligarEditor();
    }

    function ligarEditor() {
      const c = est.edit;
      el.querySelectorAll('[data-r]').forEach((x) => { x.addEventListener('input', () => { c.resumo[x.dataset.r] = x.value; }); });
      el.querySelectorAll('[data-c]').forEach((x) => { x.addEventListener('input', () => { c[x.dataset.c] = x.value || null; }); });
      el.querySelectorAll('.cr-item').forEach((card) => {
        const i = c.itens[Number(card.dataset.i)];
        const boxUn = card.querySelector('[data-un]');
        if (boxUn) boxUn.addEventListener('click', (ev) => {
          const b = ev.target.closest('button'); if (!b) return;
          const sel = new Set(i.unidades || []);
          if (b.dataset.unTodos) sel.clear(); else if (sel.has(b.dataset.unId)) sel.delete(b.dataset.unId); else sel.add(b.dataset.unId);
          i.unidades = [...sel];
          boxUn.querySelector('.hp-chips').innerHTML = chipsUnidades(i);
        });
        card.querySelectorAll('[data-f]').forEach((x) => {
          const evento = () => {
            const f = x.dataset.f;
            if (x.type === 'checkbox') i[f] = x.checked;
            else if (f === 'topicos') i[f] = x.value.split('\n').map((s) => s.trim()).filter(Boolean);
            else if (f === 'participantes') i[f] = x.value.split(',').map((s) => s.trim()).filter(Boolean);
            else if (f === 'duracaoMin') i[f] = Number(x.value) || null;
            else if (f === 'data') i[f] = x.value || null;
            else if (f === 'hora') i[f] = x.value || null;
            else i[f] = x.value;
            if (f === 'modulo' && !i.duracaoMin) i.duracaoMin = DUR_PADRAO[x.value];
          };
          x.addEventListener('input', evento); x.addEventListener('change', evento);
        });
      });
      el.querySelectorAll('[data-pf]').forEach((x) => {
        const k = Number(x.closest('[data-p]').dataset.p);
        const evento = () => { c.pessoas[k][x.dataset.pf] = x.type === 'checkbox' ? x.checked : x.value; };
        x.addEventListener('input', evento); x.addEventListener('change', evento);
      });
      el.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => {
        const i = c.itens[Number(b.dataset.rm)];
        if (i.reservaId && !u.confirmar('Este encontro já está na agenda. Remover do cronograma NÃO cancela a reunião na agenda (cancele-a na aba Agenda). Remover do cronograma mesmo assim?')) return;
        c.itens.splice(Number(b.dataset.rm), 1); desenharEditor();
      }; });
      el.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => {
        const t = b.dataset.add;
        c.itens.push(t === 'config' ? { id: novoId(), tipo: 'config', titulo: 'Configuração interna', data: null, topicos: [], participantes: [], dependeDados: false }
          : t === 'acompanhamento' ? { id: novoId(), tipo: 'acompanhamento', titulo: 'Acompanhamento pós-implantação', topicos: [], duracaoMin: 30, data: null, hora: null, participantes: [] }
            : { id: novoId(), tipo: 'treinamento', modulo: 'outro', titulo: 'Treinamento', topicos: [], duracaoMin: 60, data: null, hora: null, participantes: [] });
        desenharEditor();
      }; });
      $('#cr-ordenar').onclick = () => { c.itens.sort((a, b) => (a.data || '9999').localeCompare(b.data || '9999') || (a.hora || '').localeCompare(b.hora || '')); desenharEditor(); };
      $('#cr-add-pessoa').onclick = () => { c.pessoas.push({ nome: '', papel: '', lado: 'cliente', responsavel: false }); desenharEditor(); };
      el.querySelectorAll('[data-prm]').forEach((b) => { b.onclick = () => { c.pessoas.splice(Number(b.dataset.prm), 1); desenharEditor(); }; });
      el.querySelectorAll('[data-irm]').forEach((b) => { b.onclick = () => { c.indisponibilidades.splice(Number(b.dataset.irm), 1); desenharEditor(); }; });
      $('#cr-ind-add').onclick = () => {
        const de = $('#cr-ind-de').value, ate = $('#cr-ind-ate').value;
        if (!de) { u.toast('Escolha a data.', true); return; }
        c.indisponibilidades.push({ de, ate: ate && ate >= de ? ate : null, diaSemana: null, periodo: $('#cr-ind-per').value, motivo: '' }); desenharEditor();
      };
      const salvar = async () => {
        const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'salvar', cronograma: est.edit });
        est.cron = r.cronograma; est.link = r.link; est.edit = clone(r.cronograma);
      };
      $('#cr-salvar').onclick = async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        try { await salvar(); est.avisos = []; u.toast('Cronograma salvo.'); desenharEditor(); } catch (e) { u.toast(u.erro(e), true); b.disabled = false; }
      };
      $('#cr-publicar').onclick = async (ev) => {
        const pendente = est.cron && est.cron.status !== 'rascunho';
        if (!u.confirmar(pendente ? 'Publicar a atualização? As reuniões que mudaram de data serão remarcadas na agenda e o cliente precisará confirmar de novo.'
          : 'Publicar o cronograma? As reuniões serão criadas na agenda (com Meet e convite por e-mail ao cliente) e o link da página do cliente será gerado.')) return;
        const b = ev.currentTarget; b.disabled = true; b.textContent = 'Publicando…';
        try {
          await salvar();
          const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'publicar' });
          est.cron = r.cronograma; est.link = r.link; est.edit = null; est.avisos = [];
          u.toast('Cronograma publicado: ' + r.criadas + ' reunião(ões) criada(s)' + (r.remarcadas ? ', ' + r.remarcadas + ' remarcada(s)' : '') + '.');
          HP.recarregar({ quadro: true }).catch(() => {});
          desenhar();
          if (M()) M().abrir(ctx, pendente ? 'ajuste' : 'cronograma', { ...extraMsg(), aoEnviar: () => HP.recarregar({ aba: true }) });
        } catch (e) {
          const falhas = e.dados && e.dados.falhas;
          u.toast(u.erro(e) + (falhas && falhas.length > 1 ? ' (' + falhas.length + ' reuniões com problema)' : ''), true);
          b.disabled = false; b.textContent = '📤 Publicar';
          try { const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'ler' }); est.cron = r.cronograma; est.edit = clone(r.cronograma); } catch (_) { /* mantém a edição */ }
        }
      };
      const dsc = $('#cr-descartar');
      if (dsc) dsc.onclick = async () => {
        if (!u.confirmar('Descartar este rascunho? Ele ainda não criou nada na agenda.')) return;
        try { await u.apiPost('cronograma-hub', { id: p.id, op: 'descartar' }); est.cron = null; est.edit = null; est.avisos = []; desenhar(); HP.recarregar({ quadro: true }).catch(() => {}); } catch (e) { u.toast(u.erro(e), true); }
      };
      const cx = $('#cr-cancelar-edicao');
      if (cx) cx.onclick = () => { est.edit = null; desenhar(); };
    }

    // ══════════ 3) Publicado: acompanhamento ══════════
    function desenharPublicado() {
      const c = est.cron, itens = c.itens;
      const pendente = c.pedidos.filter((x) => x.status === 'aberto');
      const msg = (chave, rot, prim) => (edita && M() ? '<button class="btn peq' + (prim ? ' prim' : '') + '" type="button" data-msg="' + chave + '">💬 ' + rot + '</button>' : '');
      const tribPend = c.resumo.tributacao === 'pendente' || c.resumo.certificado === 'pendente';
      el.innerHTML = topo()
        + (pendente.length ? '<div class="hp-card"><h3>✏️ Pedidos de ajuste do cliente</h3>' + pendente.map((x) => '<div class="cr-pedido"><div style="white-space:pre-wrap">' + esc(x.texto) + '</div><div class="hp-dica" style="margin:4px 0 8px">Enviado em ' + u.dataHoraCompleta(x.em) + '</div>'
          + (edita ? '<div class="hp-acoes"><button class="btn peq prim" type="button" data-ped="' + x.id + '" data-st="aplicado">Apliquei no cronograma</button><button class="btn peq" type="button" data-ped="' + x.id + '" data-st="respondido">Respondi sem alterar</button></div>' : '') + '</div>').join('')
          + '<div class="hp-dica">Edite o cronograma abaixo, publique a atualização e marque “Apliquei”. O cliente recebe a nova versão no mesmo link.</div></div>' : '')
        + '<div class="hp-grid2"><div>'
        + '<div class="hp-card"><h3>🔗 Link do cliente <span class="dica">a página onde ele vê, ajusta datas, pede ajuste e confirma</span></h3>'
        + '<div class="cr-link"><span id="cr-link-txt">' + esc(est.link || '') + '</span></div>'
        + '<div class="hp-acoes" style="margin-top:8px"><button class="btn peq" type="button" id="cr-copiar">Copiar link</button><a class="btn peq" href="' + esc(est.link || '#') + '" target="_blank" rel="noopener">Abrir como o cliente vê ↗</a>'
        + (edita ? '<button class="btn peq" type="button" id="cr-novo-link" title="Gera um link novo; o anterior deixa de funcionar">Gerar novo link</button>' : '') + '</div>'
        + (edita ? '<div class="hp-acoes" style="margin-top:10px"><button class="btn peq" type="button" id="cr-excluir" style="color:var(--red)" title="Apaga o cronograma, invalida o link e cancela as reuniões ainda não realizadas">🗑 Excluir cronograma</button></div>' : '')
        + (edita && M() ? '<div class="hp-acoes" style="margin-top:10px">' + msg('cronograma', 'Enviar o cronograma', c.status === 'publicado' && !c.abriuEm) + msg('ajuste', 'Avisar que atualizei', !!c.pedidos.some((x) => x.status === 'aplicado') && c.status === 'publicado') + (tribPend ? msg('tributacao', 'Cobrar tributação e certificado') : '') + (c.aceite ? msg('confirmado', 'Agradecer a confirmação') : '') + '</div>' : '') + '</div>'
        + '<div class="hp-card"><h3>🗓️ Encontros e configurações</h3>'
        + itens.map((i) => {
          if (i.tipo === 'config') return '<div class="cr-ev"><div class="qd">' + dia(i.data) + ' <span class="hp-dica">' + esc(semanaIso(i.data)) + '</span></div><div style="flex:1"><div><b>' + esc(i.titulo) + '</b> <span class="selo cinza">interno</span>' + (i.dependeDados ? ' <span class="selo amarelo">depende da tributação/certificado</span>' : '') + '</div>' + paraQuem(i) + '</div>'
            + (edita ? '<label style="font-size:12px;display:flex;gap:4px;align-items:center"><input type="checkbox" data-cfg="' + i.id + '"' + (i.feito ? ' checked' : '') + '> pronto</label>' : (i.feito ? '<span class="selo verde">pronto</span>' : '')) + '</div>';
          const sit = SIT[i.situacao] || i.situacao;
          return '<div class="cr-ev"><div class="qd">' + (i.inicio ? u.dataBr(i.inicio).slice(0, 5) + ' ' + u.hora(i.inicio) + ' <span class="hp-dica">' + esc(semana(i.inicio)) + '</span>' : '—') + '</div><div style="flex:1"><div><b>' + esc(i.titulo) + '</b> <span class="selo ' + (i.situacao === 'realizado' ? 'verde' : i.situacao === 'nao_compareceu' ? 'vermelho' : 'azul') + '">' + esc(sit) + '</span> <span class="hp-dica">' + (i.duracaoMin || '') + ' min</span></div>'
            + ((i.topicos || []).length ? '<div class="hp-dica">' + i.topicos.map(esc).join(' · ') + '</div>' : '') + ((i.participantes || []).length ? '<div class="hp-dica">Participam: ' + esc(i.participantes.join(', ')) + '</div>' : '') + paraQuem(i) + '</div>'
            + (i.linkReuniao ? '<a class="hp-link" href="' + esc(i.linkReuniao) + '" target="_blank" rel="noopener">Meet ↗</a>' : '') + '</div>';
        }).join('')
        + (edita ? '<div class="hp-acoes" style="margin-top:10px"><button class="btn" type="button" id="cr-editar">✏️ Editar cronograma</button></div><div class="hp-dica" style="margin-top:6px">As datas mostradas são as da <b>agenda</b>: se você ou o cliente remarcar uma reunião, ela aparece aqui.</div>' : '') + '</div>'
        + '</div><div>'
        + '<div class="hp-card"><h3>📌 Combinado</h3><div class="hp-kv"><div><small>Tributação</small><b>' + ({ pendente: 'Pendente', recebida: 'Recebida', nao_informada: 'Não informada' }[c.resumo.tributacao]) + '</b></div><div><small>Certificado</small><b>' + ({ pendente: 'Pendente', recebido: 'Recebido', nao_possui: 'Não possui', nao_informado: 'Não informado' }[c.resumo.certificado]) + (c.resumo.certificadoModelo ? ' (' + esc(c.resumo.certificadoModelo) + ')' : '') + '</b></div><div><small>Prazo dos dados</small><b>' + dia(c.dataLimiteDados) + '</b></div></div>'
        + (c.resumo.operacao ? '<div class="hp-dica" style="margin-top:8px">' + esc(c.resumo.operacao) + '</div>' : '') + '</div>'
        + (c.pessoas.length ? '<div class="hp-card"><h3>👥 Pessoas</h3>' + c.pessoas.map((x) => '<div style="font-size:12.5px;margin-bottom:4px"><b>' + esc(x.nome) + '</b> <span class="hp-dica">' + (x.lado === 'londrisoft' ? 'Londrisoft' : 'Cliente') + (x.papel ? ' · ' + esc(x.papel) : '') + (x.responsavel ? ' · responsável' : '') + '</span></div>').join('') + '</div>' : '')
        + (c.pedidos.some((x) => x.status !== 'aberto') ? '<div class="hp-card"><h3>Pedidos anteriores</h3>' + c.pedidos.filter((x) => x.status !== 'aberto').map((x) => '<div class="cr-pedido fechado">' + esc(x.texto) + '<div class="hp-dica">' + (x.status === 'aplicado' ? 'Aplicado' : 'Respondido') + (x.resolvidoEm ? ' em ' + u.dataBr(x.resolvidoEm) : '') + '</div></div>').join('') + '</div>' : '')
        + '</div></div>';
      ligarPublicado();
    }

    function ligarPublicado() {
      const cp = $('#cr-copiar'); if (cp) cp.onclick = async () => { const ok = await u.copiar(est.link); u.toast(ok ? 'Link copiado.' : 'Não deu para copiar.', !ok); };
      const nl = $('#cr-novo-link');
      if (nl) nl.onclick = async () => {
        if (!u.confirmar('Gerar um link novo? O link que você já enviou ao cliente deixa de funcionar e você precisará reenviar.')) return;
        try { const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'novo-link' }); est.cron = r.cronograma; est.link = r.link; desenhar(); u.toast('Novo link gerado.'); } catch (e) { u.toast(u.erro(e), true); }
      };
      const ex = $('#cr-excluir');
      if (ex) ex.onclick = async () => {
        const futuras = est.cron.itens.filter((i) => i.tipo !== 'config' && i.reservaId && i.inicio && i.inicio > Date.now() && i.situacao === 'agendado').length;
        if (!u.confirmar('Excluir este cronograma? O link enviado ao cliente deixa de funcionar' + (futuras ? ' e ' + futuras + ' reunião(ões) ainda não realizada(s) serão canceladas na agenda (o cliente pode continuar vendo o convite no Google até o evento sumir). Reuniões já realizadas ficam como estão.' : '.') + ' Isso não pode ser desfeito.')) return;
        ex.disabled = true;
        try {
          const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'excluir', confirmar: true });
          est.cron = null; est.edit = null; est.link = null; est.avisos = []; est.reunioes = null; desenhar();
          HP.recarregar({ quadro: true, aba: true }).catch(() => {});
          u.toast('Cronograma excluído' + (r.canceladas ? ' e ' + r.canceladas + ' reunião(ões) cancelada(s).' : '.'));
        } catch (e) { u.toast(u.erro(e), true); ex.disabled = false; }
      };
      const ed = $('#cr-editar'); if (ed) ed.onclick = () => { est.edit = clone(est.cron); est.avisos = []; desenharEditor(); };
      el.querySelectorAll('[data-msg]').forEach((b) => { b.onclick = () => M().abrir(ctx, b.dataset.msg, { ...extraMsg(), aoEnviar: () => HP.recarregar({ aba: true }) }); });
      el.querySelectorAll('[data-ped]').forEach((b) => { b.onclick = async () => {
        b.disabled = true;
        try { const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'pedido', pedidoId: b.dataset.ped, status: b.dataset.st }); est.cron = r.cronograma; est.link = r.link; desenhar(); HP.recarregar({ quadro: true }).catch(() => {}); u.toast('Pedido de ajuste marcado.'); }
        catch (e) { u.toast(u.erro(e), true); b.disabled = false; }
      }; });
      el.querySelectorAll('[data-cfg]').forEach((cb) => { cb.onchange = async () => {
        try { const r = await u.apiPost('cronograma-hub', { id: p.id, op: 'config-feito', itemId: cb.dataset.cfg, feito: cb.checked }); est.cron = r.cronograma; }
        catch (e) { u.toast(u.erro(e), true); cb.checked = !cb.checked; }
      }; });
    }

    function desenhar() {
      if (est.edit) desenharEditor();
      else if (est.cron && est.cron.status !== 'rascunho') desenharPublicado();
      else if (est.cron) { est.edit = clone(est.cron); desenharEditor(); }
      else desenharPlanejar();
    }
    desenhar();
  }

  HP.registrarAba({
    id: 'cronograma', titulo: 'Cronograma', icone: '🗓️', ordem: 12,
    // Também nos projetos sem kickoff (migrados ou já em andamento): o cronograma sai de uma reunião de treinamento.
    visivel: (ctx) => ctx.trilha === 'padrao' && !!ctx.projeto,
    badge: (ctx) => {
      const c = ctx.card && ctx.card.cronograma;
      if (c && c.ajustesAbertos) return 'ajuste';
      if (c && c.status === 'rascunho') return 'rascunho';
      if (!c && ctx.card && ctx.card.kickoff && ctx.card.kickoff.etapa === 'realizado') return 'planejar';
      return null;
    },
    render,
  });
})();
