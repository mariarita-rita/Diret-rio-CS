// Projeto aberto do painel de Implantações (CS Hub): tela cheia com cabeçalho, ações e abas.
// Este arquivo é o NÚCLEO. Cada aba mora no próprio arquivo (implantacoes-aba-*.js) e se registra aqui:
//
//   HubProjeto.registrarAba({
//     id: 'agenda', titulo: 'Agenda', ordem: 30,
//     visivel: (ctx) => true,                 // opcional
//     badge: (ctx) => '3' | null,             // opcional (texto curto ao lado do título)
//     render: (el, ctx) => void | Promise,    // monta a aba dentro de `el`
//   });
//
// `ctx` (um objeto só por projeto aberto; os campos são atualizados em recarregar()):
//   ctx.id, ctx.trilha ('padrao'|'waipe'), ctx.projeto (= obter-implantacao.projeto), ctx.itens (= .agentes: soluções e agentes),
//   ctx.card (resumo do quadro, com fase/sla/outra da trilha), ctx.session {nivel,nome,csm,ismId},
//   ctx.podeEditar (false para consulta e para gerente em projeto de outra carteira), ctx.somenteLeitura, ctx.ehGestao,
//   ctx.solucoes / ctx.agentes (itens separados por tipo), ctx.recarregar({aba}), ctx.irParaAba(id, params), ctx.salvarProjeto(parcial).
// Componentes que uma aba oferece às outras: HubProjeto.componentes.<nome> (ver cada aba).
(function () {
  'use strict';
  if (window.HubProjeto) return;
  const HP = window.HubProjeto = { abas: [], componentes: {}, ctx: null, host: null, abaAtiva: null, _css: new Set(), _ouv: {} };

  // ── Constantes (as mesmas da página antiga) ─────────────────────────────────
  HP.const = {
    ISM_OPCOES: [
      { id: 118125102, nome: 'Bruno Vaz' }, { id: 48933858, nome: 'Erica Fernanda' },
    ],
    ALERTAS_OPCOES: [
      { id: 'ddaddf7d-9ffa-49de-9b53-6e63acbbceb3', nome: 'Risco de Churn' }, { id: '06759f74-83bb-427a-8ddd-77aa2f9f94c5', nome: 'Insatisfação' },
      { id: 'dca403db-9fe3-43ce-9877-674fd45c181a', nome: 'Baixa utilização' }, { id: '2f6c9a19-8788-45be-b0b4-1e8bf2090d1e', nome: 'Inadimplência' },
      { id: 'f12e9041-767e-41b3-9f6e-9fdd277496c5', nome: 'Não responde aos contatos' },
    ],
    PRODUTOS_SOLUCAO: ['Gestor', 'Simplaz Gestor', 'Simplaz Unique', 'Unique', 'BIME APP', 'Bime', 'Deploy', 'Treinamento', 'Migração Nuvem', 'Homologação de Boleto', 'Nota de Serviço', 'Londrisoft Camp 2026', 'Waipe Individual', 'Waipe Team', 'Waipe Enterprise', 'Cadastro Inteligente', 'Analytics', 'Outro'],
    URGENCIAS: { urgente: 'Urgente', alta: 'Alta', normal: 'Normal', baixa: 'Baixa' },
    SLA_DIAS_UTEIS: { urgente: 3, alta: 5, normal: 10, baixa: 15 },
    // Página de agendamento do Google de cada ISM (o cliente escolhe o horário do kickoff). O evento volta ao painel
    // casado pelo CNPJ (pergunta da própria página) e o título dele precisa ter "Kickoff" para valer como kickoff.
    LINK_AGENDA_ISM: { 48933858: 'https://calendar.app.google/z99QeykCu81KCLsj7' },
    FASES_FINAIS: ['entregue', 'cancelado'],
  };

  // ── Utilitários comuns (use estes nas abas, não reescreva) ──────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TZ = 'America/Sao_Paulo';
  const u = HP.u = {
    esc,
    norm: (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim(),
    dataBr: (ms) => (ms ? new Date(Number(ms)).toLocaleDateString('pt-BR', { timeZone: TZ }) : '—'),
    dataHora: (ms) => (ms ? new Date(Number(ms)).toLocaleString('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''),
    dataHoraCompleta: (ms) => (ms ? new Date(Number(ms)).toLocaleString('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''),
    hora: (ms) => (ms ? new Date(Number(ms)).toLocaleTimeString('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }) : ''),
    isoDia: (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Number(ms))),
    reais: (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })),
    plural: (n, um, varios) => n + ' ' + (n === 1 ? um : varios),
    soDigitos: (v) => String(v || '').replace(/\D/g, ''),
    cnpjFmt: (d) => { d = String(d || '').replace(/\D/g, ''); return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : String(d || ''); },
    // markdown mínimo e seguro: **negrito**, `código`, links http(s) e quebras de linha (texto já escapado antes)
    md: (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>').replace(/\n/g, '<br>'),
    toast: (m, erro) => HP.host.toast(m, erro),
    api: (url, opts) => HP.host.api(url, opts),
    apiGet: (acao, params) => HP.host.apiGet(acao, params),
    apiPost: (acao, body) => HP.host.apiPost(acao, body),
    // IA (ações em /api/ia). Mesmo tratamento de erro/sessão do apiPost.
    apiIa: (acao, body) => HP.host.api('/api/ia?action=' + acao, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    /** Mensagem de erro amigável a partir de uma exceção do api(). */
    erro: (e) => (e && e.message && e.message !== 'sessao' ? e.message : 'Não foi possível concluir. Tente de novo.'),
    /** Injeta CSS uma única vez (id único por aba). */
    css(id, texto) { if (HP._css.has(id)) return; HP._css.add(id); const s = document.createElement('style'); s.id = 'hp-css-' + id; s.textContent = texto; document.head.appendChild(s); },
    confirmar: (msg) => window.confirm(msg),
    /** Lê arquivo de <input type=file> como {nomeArquivo, mimeType, base64}. */
    lerArquivo: (file) => new Promise((ok, falha) => { const r = new FileReader(); r.onload = () => ok({ nomeArquivo: file.name, mimeType: file.type || 'application/octet-stream', base64: String(r.result).split(',')[1] || '' }); r.onerror = () => falha(new Error('Não foi possível ler o arquivo.')); r.readAsDataURL(file); }),
    copiar: async (t) => { try { await navigator.clipboard.writeText(t); return true; } catch (_) { return false; } },
  };

  HP.on = (ev, fn) => { (HP._ouv[ev] = HP._ouv[ev] || []).push(fn); };
  const emitir = (ev, ...a) => (HP._ouv[ev] || []).forEach((fn) => { try { fn(...a); } catch (e) { console.error(e); } });

  HP.registrarAba = (def) => {
    HP.abas = HP.abas.filter((a) => a.id !== def.id).concat(def).sort((a, b) => (a.ordem || 0) - (b.ordem || 0));
  };

  // ── CSS do núcleo (classes que as abas podem usar) ──────────────────────────
  u.css('nucleo', `
.hp-view{position:fixed;left:0;right:0;bottom:0;top:54px;z-index:45;background:var(--bg);display:flex;flex-direction:column;overflow:hidden}
body.embutido .hp-view{top:0}
.hp-cab{background:#fff;border-bottom:1px solid var(--border);padding:12px 22px 0}
.hp-linha1{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.hp-linha1 h2{margin:0;font-size:17px;display:flex;align-items:center;gap:8px}
.hp-linha1 .dir{margin-left:auto;display:flex;gap:8px;flex-wrap:wrap}
.hp-selos{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0 8px}
.hp-selos select{min-height:30px;padding:3px 8px;border:1px solid var(--border-2);border-radius:7px;background:#fff;font-size:12px;font-weight:700}
.hp-sub{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11.5px;color:var(--muted);margin-bottom:8px}
.hp-abas{display:flex;gap:2px;overflow-x:auto;margin-top:6px}
.hp-aba{border:0;background:none;padding:9px 14px;font-size:12.5px;font-weight:700;color:var(--muted);cursor:pointer;border-bottom:3px solid transparent;white-space:nowrap}
.hp-aba:hover{color:var(--text)}
.hp-aba.ativa{color:var(--primary-dark);border-bottom-color:var(--primary)}
.hp-aba .bdg{margin-left:6px;display:inline-block;min-width:18px;padding:1px 6px;border-radius:9px;background:#EEF2FF;color:#3730A3;font-size:10.5px;text-align:center}
.hp-corpo{flex:1;overflow:auto;padding:18px 22px 40px}
.hp-corpo>.hp-aba-corpo{max-width:1280px;margin:0 auto}
.hp-grid2{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:16px;align-items:start}
.hp-grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
@media(max-width:1000px){.hp-grid2,.hp-grid3{grid-template-columns:1fr}}
.hp-card{background:#fff;border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin-bottom:14px}
.hp-card>h3{margin:0 0 10px;font-size:13.5px;display:flex;align-items:center;gap:8px}
.hp-card>h3 .dica,.hp-dica{font-weight:500;color:var(--muted);font-size:11.5px}
.hp-card.leitura{background:#F9FAFB;border-style:dashed}
.hp-kv{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px 16px}
.hp-kv small{display:block;margin-bottom:3px;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.03em}
.hp-kv b{font-size:12.5px;word-break:break-word}
.hp-campo{display:flex;flex-direction:column;gap:4px;margin-bottom:10px}
.hp-campo>label{font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.hp-in,.hp-sel,.hp-ta{width:100%;min-height:34px;padding:6px 10px;border:1px solid var(--border-2);border-radius:7px;background:#fff;font-size:12.5px;color:var(--text)}
.hp-ta{min-height:70px;resize:vertical;font-family:inherit}
.hp-in:disabled,.hp-sel:disabled,.hp-ta:disabled{background:#F9FAFB;color:var(--muted)}
.hp-linha{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.hp-form2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 12px}
.hp-chips{display:flex;gap:6px;flex-wrap:wrap}
.hp-chip{border:1px solid var(--border-2);background:#fff;border-radius:999px;padding:4px 10px;font-size:11.5px;font-weight:600;color:#344054;cursor:pointer}
.hp-chip.on{background:var(--red-bg);border-color:#FCA5A5;color:var(--red)}
.hp-chip:disabled{cursor:default;opacity:.6}
.hp-tab{width:100%;border-collapse:collapse;font-size:12px}
.hp-tab th{text-align:left;color:var(--muted);font-size:10.5px;font-weight:700;padding:6px 8px;border-bottom:1px solid var(--border);text-transform:uppercase;letter-spacing:.03em}
.hp-tab td{padding:8px;border-bottom:1px solid #F2F4F7;vertical-align:top}
.hp-vazio{padding:18px;text-align:center;color:var(--muted);border:1px dashed var(--border-2);border-radius:8px;font-size:12px}
.hp-erro{padding:12px 14px;border-radius:8px;background:var(--red-bg);color:var(--red);font-size:12.5px}
.hp-aviso{background:var(--primary-50);border:1px solid var(--primary-100);color:#1E3A8A;border-radius:8px;padding:9px 12px;font-size:12px;margin-bottom:14px}
.hp-aviso.atencao{background:var(--yellow-bg);border-color:#FCD34D;color:var(--yellow)}
.hp-carregando{padding:30px;text-align:center;color:var(--muted)}
.hp-acoes{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.hp-link{background:none;border:0;padding:0;color:var(--primary-dark);font-weight:700;font-size:12px;cursor:pointer}
.hp-link:hover{text-decoration:underline}
.hp-item-lista{list-style:none;margin:0;padding:0}
.hp-item-lista li{padding:9px 0;border-bottom:1px solid #F2F4F7}
.hp-item-lista li:last-child{border-bottom:0}
.hp-modal-fundo{position:fixed;inset:0;z-index:80;background:rgba(0,0,53,.45);display:flex;align-items:center;justify-content:center;padding:24px}
.hp-modal{background:#fff;border-radius:12px;width:min(720px,100%);max-height:100%;overflow:auto;box-shadow:0 24px 64px rgba(0,0,53,.35)}
.hp-modal>header{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--border);font-weight:800}
.hp-modal>header button{margin-left:auto;border:0;background:#F2F4F7;border-radius:8px;width:30px;height:30px;cursor:pointer}
.hp-modal>.corpo{padding:16px 18px}
.hp-modal>footer{padding:12px 18px;border-top:1px solid var(--border);display:flex;gap:8px;justify-content:flex-end}
`);

  // ── Estado e DOM ────────────────────────────────────────────────────────────
  let raiz = null;
  const $ = (sel, el) => (el || raiz).querySelector(sel);

  HP.iniciar = (host) => {
    HP.host = host;
    raiz = document.createElement('div');
    raiz.className = 'hp-view oculto';
    raiz.id = 'hp-view';
    document.body.appendChild(raiz);
  };

  /** Abre um projeto. opts: { trilha, aba, params } */
  HP.abrir = async (id, opts = {}) => {
    const h = HP.host;
    HP.fechado = false;
    HP.abaAtiva = null; // abrir outro projeto sem fechar o anterior (ex.: pelo sino) não pode reaproveitar a aba aberta
    raiz.classList.remove('oculto');
    raiz.innerHTML = '<div class="hp-carregando">Carregando projeto…</div>';
    const ctx = HP.ctx = {
      id, trilha: opts.trilha || h.trilha, projeto: null, itens: [], card: null,
      session: h.session(), recarregar: (o) => HP.recarregar(o), irParaAba: (a, p) => HP.selecionarAba(a, p),
      salvarProjeto: (p) => HP.salvarProjeto(p),
    };
    try {
      await carregarDados(ctx);
    } catch (e) {
      if (e.message === 'sessao') return;
      raiz.innerHTML = '<div class="hp-corpo"><div class="hp-erro">Não foi possível abrir o projeto: ' + esc(e.message) + ' <button class="btn peq" type="button" id="hp-erro-voltar">Voltar ao quadro</button></div></div>';
      $('#hp-erro-voltar').onclick = () => HP.fechar();
      return;
    }
    montarCabecalho();
    const visiveis = abasVisiveis();
    const alvo = visiveis.find((a) => a.id === opts.aba) || visiveis[0];
    if (alvo) HP.selecionarAba(alvo.id, opts.params);
    history.replaceState(null, '', location.pathname + location.search + '#projeto=' + encodeURIComponent(id));
    emitir('aberto', ctx);
  };

  HP.fechar = async () => {
    HP.fechado = true;
    HP.ctx = null; HP.abaAtiva = null;
    raiz.classList.add('oculto'); raiz.innerHTML = '';
    history.replaceState(null, '', location.pathname + location.search);
    emitir('fechado');
    if (HP.host.aoFechar) await HP.host.aoFechar();
  };

  async function carregarDados(ctx) {
    const h = HP.host;
    const r = await h.apiGet('obter-implantacao', { id: ctx.id });
    ctx.projeto = r.projeto;
    ctx.itens = r.agentes || [];
    ctx.solucoes = ctx.itens.filter((i) => i.tipo === 'solucao');
    ctx.agentes = ctx.itens.filter((i) => i.tipo === 'agente');
    ctx.card = h.cardPorId(ctx.id) || null;
    ctx.session = h.session();
    const n = ctx.session?.nivel;
    ctx.somenteLeitura = !!r.projeto.somenteLeitura;
    ctx.ehGestao = n === 'gestao';
    ctx.podeEditar = !ctx.somenteLeitura && ['gestao', 'ism', 'csq', 'csm'].includes(n);
    return ctx;
  }

  /** Relê o projeto (e o quadro). opts: { aba:true } re-renderiza a aba aberta; { quadro:false } não relê o quadro. */
  HP.recarregar = async (opts = {}) => {
    const ctx = HP.ctx; if (!ctx) return;
    try {
      if (opts.quadro !== false) await HP.host.recarregarQuadro();
      await carregarDados(ctx);
    } catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); return; }
    if (HP.ctx !== ctx) return;
    montarCabecalho(true);
    emitir('recarregado', ctx);
    if (opts.aba) HP.selecionarAba(HP.abaAtiva, HP._paramsAba, true);
  };

  /** Salva campos do projeto (atualizar-implantacao) com os campos-base que a ação exige. */
  HP.salvarProjeto = async (parcial) => {
    const p = HP.ctx.projeto;
    const r = await u.apiPost('atualizar-implantacao', {
      id: p.id, etapaAtual: p.etapaAtual, prioridade: p.prioridade, agenteAtualId: p.agenteAtualId,
      concluidos: p.concluidos, camada1Checks: p.camada1Checks, ...parcial,
    });
    Object.assign(p, parcial);
    return r;
  };

  // ── Cabeçalho ───────────────────────────────────────────────────────────────
  const abasVisiveis = () => HP.abas.filter((a) => { try { return !a.visivel || a.visivel(HP.ctx); } catch (_) { return false; } });
  const faseFinal = (f) => HP.const.FASES_FINAIS.includes(f);

  function montarCabecalho(soAtualizar) {
    const ctx = HP.ctx, h = HP.host, p = ctx.projeto, c = ctx.card;
    const fase = c ? c.fase : null;
    const nomeTrilha = h.NOME_TRILHA[ctx.trilha];
    const outra = c && c.outra;
    const gr = h.grupoPorProjeto ? h.grupoPorProjeto(p.id) : null;
    const unidadeDoGrupo = gr ? gr.unidades.find((x) => x.id === p.id) : null;
    const selo = (cls, t, tit) => '<span class="selo ' + cls + '"' + (tit ? ' title="' + esc(tit) + '"' : '') + '>' + t + '</span>';
    const doTrilha = c ? c.itens.filter((i) => i.trilha === ctx.trilha) : [];
    const pendentes = doTrilha.filter((i) => !i.concluido).length;
    const jaFinal = faseFinal(fase);
    const motivoBloqueio = !ctx.podeEditar ? 'Você não pode alterar este projeto.' : (pendentes ? 'Faltam ' + pendentes + ' item(ns) desta trilha para entregar ou cancelar.' : '');
    const guardado = soAtualizar && $('#hp-abas') ? $('#hp-abas').innerHTML : null;

    raiz.innerHTML =
      '<div class="hp-cab">'
      + '<div class="hp-linha1"><button class="btn peq sec" type="button" id="hp-voltar">← Quadro</button>'
      + '<h2><span id="hp-nome">' + esc(p.cliente) + '</span>'
      + (ctx.podeEditar ? '<button class="btn peq" type="button" id="hp-renomear" title="Renomear projeto">✏️</button>' : '') + '</h2>'
      + '<div class="dir">'
      + '<button class="btn peq sec" type="button" id="hp-link">🔗 Copiar link</button>'
      + (p.painelHubSoNovo ? '' : '<a class="btn peq sec" target="_blank" rel="noopener" href="implantacao-waipe.html?projeto=' + encodeURIComponent(p.id) + '" title="Abre este projeto na página antiga (durante a transição)">Página antiga ↗</a>')
      + (ctx.ehGestao ? '<button class="btn peq" type="button" id="hp-voltar-antigo">Voltar ao painel antigo</button><button class="btn peq" type="button" id="hp-excluir" style="color:var(--red)">🗑️ Excluir</button>' : '')
      + '</div></div>'
      + '<div class="hp-selos">'
      + (ctx.somenteLeitura ? selo('amarelo', '👁️ Somente visualização', 'Este projeto está ' + (p.csm ? 'na carteira de ' + p.csm : 'sem gerente de contas definido') + '. Você lê tudo e pode comentar.') : '')
      + '<select id="hp-fase" ' + (ctx.podeEditar ? '' : 'disabled') + ' title="Fase em ' + esc(nomeTrilha) + '">'
      + h.FASES.map(([f, n]) => '<option value="' + f + '"' + (f === fase ? ' selected' : '') + '>' + esc(n) + '</option>').join('') + '</select>'
      + '<select id="hp-urg" ' + (ctx.podeEditar ? '' : 'disabled') + ' title="Urgência">'
      + Object.entries(HP.const.URGENCIAS).map(([k, v]) => '<option value="' + k + '"' + (k === p.urgencia ? ' selected' : '') + '>Urgência ' + v.toLowerCase() + '</option>').join('') + '</select>'
      + (c ? h.slaSelo(c) : '')
      + selo('', '🧑‍💻 ' + (p.ism && p.ism.length ? esc(p.ism.join(', ')) : 'sem ISM'))
      + selo('', '🤝 ' + esc(p.csm || 'sem gerente de contas'))
      + (outra ? '<span class="selo roxo" title="Este projeto também é acompanhado em ' + esc(h.NOME_TRILHA[outra.trilha]) + '">🔗 ' + esc(h.NOME_TRILHA[outra.trilha]) + ': ' + esc(h.FASE_NOME[outra.fase] || outra.fase) + ' (' + outra.progresso.concluidos + '/' + outra.progresso.total + ')</span>' : '')
      + (gr ? selo('azul', '🏢 Grupo · ' + gr.total + ' CNPJs', 'Matriz e filiais acompanhadas juntas: 1 cartão e 1 demanda no quadro') : '')
      + (ctx.projeto.temMensagemNova ? selo('amarelo', '💬 Mensagem nova do cliente') : '')
      + '</div>'
      + '<div class="hp-sub"><span><b>' + (c ? c.progresso.concluidos + ' de ' + c.progresso.total : '—') + '</b> itens de ' + esc(nomeTrilha) + ' entregues'
      + (jaFinal ? ' · trilha finalizada' : ' · a finalização só abre com todos entregues ou cancelados') + '</span>'
      + '<button class="btn peq prim" type="button" id="hp-finalizar" ' + (ctx.podeEditar && !pendentes && !jaFinal ? '' : 'disabled') + ' title="' + esc(jaFinal ? 'Esta trilha já está finalizada.' : motivoBloqueio) + '">'
      + (outra ? 'Finalizar trilha ' + esc(nomeTrilha) : 'Finalizar projeto') + '</button></div>'
      + (gr && unidadeDoGrupo && !unidadeDoGrupo.principal ? '<div class="hp-aviso" style="margin:0 0 8px">🏢 Esta é uma <b>unidade do grupo</b>. Kickoff, cronograma e conversa ficam no projeto principal, e lá dá para mexer nos itens e agendar de todos os CNPJs. <button class="hp-link" type="button" id="hp-grupo-principal">Abrir o principal</button></div>' : '')
      + '<div class="hp-abas" id="hp-abas"></div></div>'
      + '<div class="hp-corpo" id="hp-corpo"></div>';

    $('#hp-voltar').onclick = () => HP.fechar();
    $('#hp-link').onclick = async () => { const ok = await u.copiar(location.origin + location.pathname + '?trilha=' + ctx.trilha + '#projeto=' + encodeURIComponent(p.id)); u.toast(ok ? 'Link copiado.' : 'Não deu para copiar o link.', !ok); };
    if ($('#hp-renomear')) $('#hp-renomear').onclick = renomear;
    if ($('#hp-grupo-principal')) $('#hp-grupo-principal').onclick = () => HP.abrir(gr.principalId, { trilha: ctx.trilha });
    if ($('#hp-voltar-antigo')) $('#hp-voltar-antigo').onclick = async () => { if (await h.voltarAoAntigo(ctx.id)) HP.fechar(); };
    if ($('#hp-excluir')) $('#hp-excluir').onclick = excluir;
    $('#hp-fase').onchange = async (ev) => { const nova = ev.target.value; if (!(await mudarFase(nova))) ev.target.value = fase; };
    $('#hp-urg').onchange = async (ev) => {
      try { await HP.salvarProjeto({ urgencia: ev.target.value }); u.toast('Urgência atualizada.'); await HP.recarregar({ aba: HP.abaAtiva === 'andamento' }); }
      catch (e) { u.toast(u.erro(e), true); ev.target.value = p.urgencia; }
    };
    $('#hp-finalizar').onclick = async () => {
      if (!u.confirmar('Finalizar ' + (outra ? 'a trilha «' + nomeTrilha + '»' : 'o projeto') + ' de ' + p.cliente + '?')) return;
      await mudarFase('entregue', true);
    };
    renderAbas();
    if (guardado !== null && HP.abaAtiva) {
      // cabeçalho refeito: o corpo da aba aberta é mantido como está (a aba decide se re-renderiza)
    }
  }

  function renderAbas() {
    const el = $('#hp-abas'); if (!el) return;
    el.innerHTML = abasVisiveis().map((a) => {
      let b = ''; try { b = a.badge ? a.badge(HP.ctx) : ''; } catch (_) {}
      return '<button class="hp-aba' + (a.id === HP.abaAtiva ? ' ativa' : '') + '" type="button" data-aba="' + a.id + '">' + (a.icone ? a.icone + ' ' : '') + esc(a.titulo) + (b ? '<span class="bdg">' + esc(b) + '</span>' : '') + '</button>';
    }).join('');
    el.querySelectorAll('[data-aba]').forEach((b) => { b.onclick = () => HP.selecionarAba(b.dataset.aba); });
  }

  /** Atualiza só as etiquetas das abas (ex.: contagem de análises abertas). */
  HP.atualizarAbas = () => renderAbas();

  HP.selecionarAba = async (id, params, forcar) => {
    const ctx = HP.ctx; if (!ctx) return;
    const aba = abasVisiveis().find((a) => a.id === id) || abasVisiveis()[0];
    if (!aba) return;
    if (!forcar && HP.abaAtiva === aba.id && !params) return;
    HP.abaAtiva = aba.id; HP._paramsAba = params;
    renderAbas();
    const corpo = $('#hp-corpo'); if (!corpo) return;
    corpo.scrollTop = 0;
    corpo.innerHTML = '<div class="hp-aba-corpo" id="hp-aba-corpo"><div class="hp-carregando">Carregando…</div></div>';
    const el = $('#hp-aba-corpo');
    try {
      el.innerHTML = '';
      await aba.render(el, ctx, params || {});
    } catch (e) {
      if (e && e.message === 'sessao') return;
      console.error('[hub-projeto] erro na aba', aba.id, e);
      el.innerHTML = '<div class="hp-erro">Não foi possível carregar a aba «' + esc(aba.titulo) + '»: ' + esc((e && e.message) || 'erro desconhecido') + '</div>';
    }
  };

  // ── Ações do cabeçalho ──────────────────────────────────────────────────────
  async function mudarFase(fase, finalizar) {
    const ctx = HP.ctx, h = HP.host;
    if (!ctx.podeEditar) { u.toast('Este projeto não está na sua carteira.', true); return false; }
    if (!finalizar && faseFinal(fase) && !u.confirmar('Marcar a trilha «' + h.NOME_TRILHA[ctx.trilha] + '» de ' + ctx.projeto.cliente + ' como ' + h.FASE_NOME[fase] + '?')) return false;
    try {
      const r = await u.apiPost('mover-fase-hub', { id: ctx.id, trilha: ctx.trilha, fase });
      u.toast(r.projetoFinalizado ? 'Fase atualizada. Projeto finalizado (todas as trilhas concluídas).' : 'Fase atualizada.');
      await HP.recarregar({ aba: HP.abaAtiva === 'andamento' });
      return true;
    } catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); return false; }
  }

  function renomear() {
    const ctx = HP.ctx, p = ctx.projeto;
    const el = $('#hp-nome');
    el.innerHTML = '<input class="hp-in" id="hp-nome-in" style="min-width:320px" value="' + esc(p.cliente) + '"> <button class="btn peq prim" type="button" id="hp-nome-ok">Salvar</button> <button class="btn peq" type="button" id="hp-nome-x">Cancelar</button>';
    $('#hp-renomear').style.display = 'none';
    const inp = $('#hp-nome-in'); inp.focus(); inp.select();
    $('#hp-nome-x').onclick = () => montarCabecalho(true);
    const salvar = async () => {
      const nome = inp.value.trim(); if (!nome) { u.toast('O nome não pode ficar vazio.', true); return; }
      try { await u.apiPost('renomear-implantacao', { id: p.id, nome }); u.toast('Projeto renomeado.'); await HP.recarregar({ aba: HP.abaAtiva === 'andamento' }); }
      catch (e) { u.toast(u.erro(e), true); }
    };
    $('#hp-nome-ok').onclick = salvar; inp.onkeydown = (ev) => { if (ev.key === 'Enter') salvar(); if (ev.key === 'Escape') montarCabecalho(true); };
  }

  async function excluir() {
    const p = HP.ctx.projeto;
    if (!u.confirmar('Excluir o projeto "' + p.cliente + '" e todos os itens dele? Isso apaga tudo no ClickUp (comentários, anexos, checklist) e não tem como desfazer.')) return;
    try { await u.apiPost('excluir-implantacao', { id: p.id }); u.toast('Projeto excluído.'); await HP.fechar(); }
    catch (e) { u.toast(u.erro(e), true); }
  }

  /** Modal simples reutilizável pelas abas: HP.modal({titulo, corpo (html), botoes:[{texto, classe, aoClicar}]}) → {el, fechar} */
  HP.modal = ({ titulo, corpo, botoes = [], largura }) => {
    const fundo = document.createElement('div');
    fundo.className = 'hp-modal-fundo';
    fundo.innerHTML = '<div class="hp-modal"' + (largura ? ' style="width:min(' + largura + 'px,100%)"' : '') + '><header>' + esc(titulo) + '<button type="button" aria-label="Fechar">✕</button></header><div class="corpo">' + corpo + '</div>'
      + (botoes.length ? '<footer>' + botoes.map((b, i) => '<button type="button" class="btn ' + (b.classe || '') + '" data-b="' + i + '">' + esc(b.texto) + '</button>').join('') + '</footer>' : '') + '</div>';
    document.body.appendChild(fundo);
    const fechar = () => fundo.remove();
    fundo.querySelector('header button').onclick = fechar;
    fundo.addEventListener('mousedown', (e) => { if (e.target === fundo) fechar(); });
    fundo.querySelectorAll('[data-b]').forEach((b) => { b.onclick = () => botoes[Number(b.dataset.b)].aoClicar({ el: fundo, fechar, botao: b }); });
    return { el: fundo, fechar };
  };
})();
