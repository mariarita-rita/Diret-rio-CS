// Aba "Conversa e e-mail" do projeto aberto: tudo que o time conversa sobre o cliente num lugar só.
//   · Comentários do projeto (o histórico que o relatório de finalização lê)  · Conversa no uTalk (WhatsApp)
//   · E-mail (Gmail pessoal ou conta compartilhada)  · Anexos do projeto  · Resumos de reunião (Meet + colar transcrição)
// Regras que vêm do servidor e esta tela só espelha:
//   - qualquer gerente de contas LÊ e COMENTA em qualquer projeto (o comentário sai com o nome de quem comentou);
//   - fixar/destacar, anexar, mandar mensagem/e-mail e pedir resumo à IA só o dono da carteira (ctx.podeEditar);
//   - excluir comentário só a Gestão.
// Aceita params.foco = 'whatsapp' | 'email' (o Andamento manda ao clicar nos atalhos do cliente).
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc;

  u.css('conversa', `
.cv-chips{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto}
.cv-compor{border:1px solid var(--border);border-radius:9px;padding:10px;background:#FAFBFC;margin-bottom:14px}
.cv-compor .hp-ta{min-height:64px;background:#fff}
.cv-barra{display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap}
.cv-barra .esp{margin-left:auto}
.cv-barra select{min-height:30px;padding:3px 8px;border:1px solid var(--border-2);border-radius:7px;background:#fff;font-size:12px}
.cv-contador{font-size:11px;color:var(--muted)}
.cv-contador.alto{color:var(--red);font-weight:700}
.cv-prev{display:none;margin-top:8px}
.cv-prev .in{display:inline-flex;align-items:center;gap:8px;background:#fff;border:1px solid var(--border);padding:6px 10px;border-radius:8px}
.cv-prev img{max-width:60px;max-height:60px;border-radius:6px}
.cv-com{padding:10px 12px;border:1px solid #EEF0F4;border-left:3px solid #D0D5DD;border-radius:8px;margin-bottom:8px;background:#fff;overflow-wrap:anywhere}
.cv-com.destaque{background:#FFF6D8;border-left-color:#F59E0B}
.cv-com.pin{border-left-color:var(--primary)}
.cv-com.tp-email{border-left-color:#6366F1}
.cv-com.tp-ia{border-left-color:#10B981}
.cv-com.tp-flow{border-left-color:#8B5CF6;background:#FAF8FF}
.cv-cab{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:11.5px;color:var(--muted);margin-bottom:4px}
.cv-cab b{color:var(--text);font-size:12.5px}
.cv-cab .acoes{margin-left:auto;display:flex;gap:2px}
.cv-ic{border:0;background:none;cursor:pointer;font-size:13px;padding:2px 5px;border-radius:6px;opacity:.55}
.cv-ic:hover{opacity:1;background:#F2F4F7}
.cv-ic.on{opacity:1}
.cv-corpo{font-size:12.5px;line-height:1.5}
.cv-corpo.recolhido{max-height:150px;overflow:hidden;-webkit-mask-image:linear-gradient(#000 70%,transparent);mask-image:linear-gradient(#000 70%,transparent)}
.cv-corpo code{background:#F2F4F7;padding:1px 4px;border-radius:4px;font-size:11.5px}
.cv-corpo ul,.cv-corpo ol{margin:4px 0 4px 18px;padding:0}
.cv-corpo img.anexo{max-width:260px;max-height:260px;border-radius:8px;display:block;margin-top:6px;cursor:zoom-in}
.cv-sep{margin:12px 0 8px;font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.cv-dia{text-align:center;margin:10px 0 4px;font-size:10.5px;color:var(--muted);font-weight:700;text-transform:uppercase}
.cv-bolha{max-width:86%;padding:7px 10px;border-radius:10px;margin:4px 0;font-size:12.5px;white-space:pre-wrap;overflow-wrap:anywhere}
.cv-bolha small{display:block;font-size:10.5px;color:var(--muted);margin-bottom:2px}
.cv-bolha.cliente{background:#F2F4F7;margin-right:auto;border-bottom-left-radius:3px}
.cv-bolha.equipe{background:#E0EAFF;margin-left:auto;border-bottom-right-radius:3px}
.cv-conversa{max-height:340px;overflow:auto;padding:2px 4px}
.cv-meta{display:flex;gap:6px 14px;flex-wrap:wrap;font-size:11.5px;color:var(--muted);margin-bottom:6px}
.cv-anexo{display:flex;align-items:center;gap:8px;padding:5px 0;font-size:12.5px;color:inherit;text-decoration:none;border-bottom:1px solid #F2F4F7}
.cv-anexo span:last-child{text-decoration:underline;overflow-wrap:anywhere}
.cv-mini{font-size:12px;padding:6px 0;border-bottom:1px solid #F2F4F7}
.cv-mini:last-child{border-bottom:0}
.cv-flash{animation:cvFlash 1.6s ease-out}
@keyframes cvFlash{0%{box-shadow:0 0 0 3px rgba(37,99,235,.55)}100%{box-shadow:0 0 0 3px rgba(37,99,235,0)}}
.cv-erro-inline{color:var(--red);font-size:12px;margin-top:8px;display:none}
.cv-modelo{border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin-bottom:8px;cursor:pointer;font-size:12px}
.cv-modelo:hover{background:#F5F8FF;border-color:#BFD0FF}
.cv-modelo b{display:block;margin-bottom:2px}
.cv-modelo pre{margin:4px 0 0;white-space:pre-wrap;font-family:inherit;color:var(--muted);max-height:70px;overflow:hidden}
.cv-lightbox{position:fixed;inset:0;background:rgba(16,16,53,.8);z-index:120;display:flex;align-items:center;justify-content:center;padding:24px;cursor:zoom-out}
.cv-lightbox img{max-width:92vw;max-height:92vh;border-radius:8px;box-shadow:0 8px 32px rgba(0,0,0,.4)}
.cv-ditando{border-color:var(--red)!important;color:var(--red)!important}
`);

  // ── Texto rico (o mesmo markdown leve da página antiga; o texto é escapado ANTES de qualquer troca) ──
  const RE_IMG = /(https?:\/\/\S+\.(?:png|jpe?g|gif|webp))(?:\?\S*)?/i;
  const MAX_ARQUIVO = 4 * 1024 * 1024;
  const MAX_COMENTARIO = 2000;
  const FLOW = '[[FLOW]]';
  const EMAIL_ENVIADO = /^📧 \*\*E-mail enviado/;
  const RESUMO_IA = /^\[Resumo IA/;
  const RESUMO_REUNIAO = /^\[Resumo IA - Reuni/i;

  function inline(s) {
    return s
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>')
      .replace(/(^|[\s(])_([^_\s][^_\n]*?)_(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)<]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  }
  function rico(bruto) {
    const linhas = esc(String(bruto || '').trim()).replace(/\r\n?/g, '\n').split('\n');
    const out = []; let lista = null;
    const fechar = () => { if (lista) { out.push('</' + lista + '>'); lista = null; } };
    const abrir = (t) => { if (lista === t) return; fechar(); out.push('<' + t + '>'); lista = t; };
    linhas.forEach((l) => {
      let m = /^\s*[-*•]\s+(.*)$/.exec(l);
      if (m) { abrir('ul'); out.push('<li>' + inline(m[1]) + '</li>'); return; }
      m = /^\s*\d+[.)]\s+(.*)$/.exec(l);
      if (m) { abrir('ol'); out.push('<li>' + inline(m[1]) + '</li>'); return; }
      fechar();
      m = /^\s*#{1,3}\s+(.*)$/.exec(l);
      if (m) { out.push('<div style="font-weight:700;margin-top:6px">' + inline(m[1]) + '</div>'); return; }
      if (!l.trim()) { out.push('<div style="height:6px"></div>'); return; }
      out.push('<div>' + inline(l) + '</div>');
    });
    fechar();
    return out.join('');
  }

  // [[PIN]] e [[DESTAQUE]] vivem no começo do texto (mesma regra do servidor, metaComentarioTexto).
  function metaTexto(bruto) {
    let t = String(bruto || ''), pin = false, destaque = false, mudou = true;
    while (mudou) {
      mudou = false;
      if (t.indexOf('[[PIN]]') === 0) { pin = true; t = t.slice(7); mudou = true; }
      if (t.indexOf('[[DESTAQUE]]') === 0) { destaque = true; t = t.slice(12); mudou = true; }
    }
    return { pin, destaque, texto: t };
  }
  const tipoDe = (t) => (t.indexOf(FLOW) === 0 ? 'flow' : EMAIL_ENVIADO.test(t) ? 'email' : RESUMO_IA.test(t) ? 'ia' : 'normal');
  const jsonValido = (t) => { try { JSON.parse(t); return true; } catch (_) { return false; } };

  function lightbox(url) {
    const f = document.createElement('div');
    f.className = 'cv-lightbox';
    f.innerHTML = '<img alt="Imagem anexada">';
    f.querySelector('img').src = url;
    f.onclick = () => f.remove();
    document.body.appendChild(f);
  }

  const lerBase64 = (blob) => new Promise((ok, falha) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result || ''); const i = s.indexOf(','); ok(i >= 0 ? s.slice(i + 1) : s); };
    r.onerror = () => falha(r.error);
    r.readAsDataURL(blob);
  });

  // Ditado por voz (só Chrome/Edge). Anexa o que foi falado ao texto do campo.
  function ligarDitado(botao, campo) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { botao.title = 'Ditado por voz funciona no Chrome e no Edge.'; botao.onclick = () => u.toast('Ditado por voz funciona no Chrome e no Edge.', true); return; }
    const rec = new SR(); rec.lang = 'pt-BR'; rec.continuous = true; rec.interimResults = false;
    let gravando = false;
    const parou = () => { gravando = false; botao.classList.remove('cv-ditando'); botao.title = 'Ditar por voz'; };
    rec.addEventListener('result', (e) => {
      let t = '';
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) t += e.results[i][0].transcript;
      if (!t) return;
      const a = campo.value; campo.value = a && !/\s$/.test(a) ? a + ' ' + t.trim() : a + t.trim();
      campo.dispatchEvent(new Event('input'));
    });
    rec.addEventListener('end', parou);
    rec.addEventListener('error', () => { parou(); u.toast('Não deu para captar o áudio. Confira a permissão do microfone.', true); });
    botao.onclick = () => {
      if (gravando) { rec.stop(); return; }
      try { rec.start(); gravando = true; botao.classList.add('cv-ditando'); botao.title = 'Gravando… clique para parar'; } catch (_) { /* start duplo */ }
    };
  }

  // Quem pode ser avisado com @Nome (lista fechada no servidor: vira atividade na fila da pessoa).
  const MENCIONAVEIS = () => HP.const.ISM_OPCOES.map((i) => i.nome).concat(['Gian Luca', 'Patricia Carvalho', 'Aline']);

  async function render(el, ctx, params) {
    const p = ctx.projeto;
    const nivel = ctx.session && ctx.session.nivel;
    const podeComentar = ['gestao', 'ism', 'csq', 'csm'].includes(nivel);
    const envia = ctx.podeEditar;                         // mensagem, e-mail, anexo, IA, fixar/destacar
    const vivo = () => HP.ctx === ctx && el.isConnected;
    const est = { lista: null, filtro: 'todos', limite: 30, expandidos: new Set(), erroLista: false };

    el.innerHTML =
      (ctx.somenteLeitura ? '<div class="hp-aviso">👁️ <b>Projeto de outra carteira.</b> Você lê tudo e pode comentar (o comentário registra o seu nome). Mensagem ao cliente, e-mail, anexo e resumo por IA só o gerente responsável.</div>'
        : (!podeComentar ? '<div class="hp-aviso">👁️ <b>Somente leitura.</b> O seu perfil não comenta nem envia mensagens.</div>' : ''))
      + '<div class="hp-grid2"><div id="cv-esq"></div><div id="cv-dir"></div></div>';
    const esq = el.querySelector('#cv-esq'), dir = el.querySelector('#cv-dir');
    // Principal de um grupo: o comentário pode ser sobre um CNPJ específico (fica no projeto dele e aparece no Andamento do grupo).
    const gUi = HP.componentes.grupoUi, gp = gUi && gUi.grupoDoPrincipal(ctx);
    const seletorCnpj = gp ? '<div class="cv-barra" style="margin-bottom:6px"><label class="hp-dica" for="cv-unidade"><b>Comentar sobre</b></label><select id="cv-unidade" class="hp-sel" style="width:auto">'
      + gp.unidades.slice().sort((a, b) => (b.principal ? 1 : 0) - (a.principal ? 1 : 0)).map((x) => '<option value="' + esc(x.id) + '"' + (x.id === p.id ? ' selected' : '') + '>' + esc(x.principal ? 'Grupo todo / principal (' + gUi.rotuloUnidade(x, false) + ')' : gUi.rotuloUnidade(x, false)) + '</option>').join('') + '</select></div>' : '';
    esq.innerHTML = '<div class="hp-card" id="cv-card-com"><h3>💬 Comentários do projeto <span class="dica">sempre no projeto, com o nome de quem comentou</span><span class="cv-chips" id="cv-filtros"></span></h3>'
      + (podeComentar
        ? '<div class="cv-compor">' + seletorCnpj + '<textarea class="hp-ta" id="cv-novo" maxlength="' + MAX_COMENTARIO + '" placeholder="Escreva uma atualização para o time…"></textarea>'
          + '<div class="cv-prev" id="cv-prev"></div>'
          + '<div class="cv-barra"><select id="cv-mencao" title="Avisar alguém: vira uma atividade na fila da pessoa"><option value="">@ Avisar…</option>' + MENCIONAVEIS().map((n) => '<option>' + esc(n) + '</option>').join('') + '</select>'
          + '<button type="button" class="btn peq" id="cv-voz" title="Ditar por voz">🎤</button>'
          + '<span class="cv-contador" id="cv-cont">0/' + MAX_COMENTARIO + '</span>'
          + '<button type="button" class="btn peq prim esp" id="cv-comentar">Comentar</button></div>'
          + '<div class="hp-dica" style="margin-top:6px">Enter comenta · Shift+Enter pula linha · Ctrl+V cola um print · **negrito**, *itálico*, - lista, # título.</div></div>'
        : '')
      + '<div id="cv-lista"><div class="hp-dica">Carregando…</div></div></div>';
    dir.innerHTML = '<div class="hp-card" id="cv-card-utalk"></div><div class="hp-card" id="cv-card-email"></div><div class="hp-card" id="cv-card-anexos"></div><div class="hp-card" id="cv-card-reuniao"></div>';
    const cardUtalk = dir.querySelector('#cv-card-utalk'), cardEmail = dir.querySelector('#cv-card-email');
    const cardAnexos = dir.querySelector('#cv-card-anexos'), cardReuniao = dir.querySelector('#cv-card-reuniao');

    // ═════════ Comentários ═════════
    const listaEl = esq.querySelector('#cv-lista');
    const versaoFlow = () => {
      const f = (est.lista || []).filter((c) => metaTexto(c.texto).texto.indexOf(FLOW) === 0).sort((a, b) => Number(a.data) - Number(b.data));
      return Object.fromEntries(f.map((c, i) => [c.id, i + 1]));
    };
    const autorDe = (c, tipo, t) => {
      if (tipo === 'email') { const m = /E-mail enviado por (.+?)\*\*/.exec(t); return m ? m[1] : (c.autor || '—'); }
      if (tipo === 'ia') return '🤖 Resumo IA';
      return c.autor || '—';
    };

    function comentarioHtml(c, versoes) {
      const meta = metaTexto(c.texto), t = meta.texto, tipo = tipoDe(t);
      const selos = (meta.pin ? '<span class="selo azul">📌 Fixado</span>' : '')
        + (tipo === 'email' ? '<span class="selo roxo">📧 E-mail enviado</span>' : '')
        + (tipo === 'flow' ? '<span class="selo roxo">📐 Fluxo salvo' + (versoes[c.id] ? ' V' + versoes[c.id] : '') + '</span>' : '');
      const acoes = (envia && c.id ? '<button type="button" class="cv-ic' + (meta.pin ? ' on' : '') + '" data-act="pin" data-id="' + esc(c.id) + '" title="' + (meta.pin ? 'Desafixar' : 'Fixar no topo, para todo mundo ver primeiro') + '">📌</button>'
        + '<button type="button" class="cv-ic' + (meta.destaque ? ' on' : '') + '" data-act="destaque" data-id="' + esc(c.id) + '" title="' + (meta.destaque ? 'Remover destaque' : 'Destacar (fundo diferenciado)') + '">🖍️</button>' : '')
        + (ctx.ehGestao && c.id ? '<button type="button" class="cv-ic" data-act="excluir" data-id="' + esc(c.id) + '" title="Excluir este comentário (Gestão)" style="color:var(--red)">✕</button>' : '');
      let corpo;
      if (tipo === 'flow') {
        const json = t.slice(FLOW.length);
        corpo = '<div class="cv-corpo">' + (jsonValido(json) ? '' : '<span class="selo amarelo" title="Este JSON está incompleto ou inválido. Abra o fluxo do agente e atualize.">⚠ incompleto</span> ')
          + '<button type="button" class="btn peq" data-act="flow" data-id="' + esc(c.id) + '">Copiar JSON</button></div>';
      } else {
        const m = RE_IMG.exec(t);
        const semImg = m ? (t.slice(0, m.index) + t.slice(m.index + m[0].length)).trim() : t;
        const longo = semImg.length > 700 || semImg.split('\n').length > 10;
        const aberto = est.expandidos.has(c.id);
        corpo = '<div class="cv-corpo' + (longo && !aberto ? ' recolhido' : '') + '">' + (semImg ? rico(semImg) : '')
          + (m ? '<img class="anexo" src="' + esc(m[0]) + '" data-act="img" data-url="' + esc(m[0]) + '" alt="Print anexado">' : '') + '</div>'
          + (longo ? '<button type="button" class="hp-link" data-act="mais" data-id="' + esc(c.id) + '">' + (aberto ? 'Ver menos' : 'Ver mais') + '</button>' : '');
      }
      return '<div class="cv-com tp-' + tipo + (meta.pin ? ' pin' : '') + (meta.destaque ? ' destaque' : '') + '"><div class="cv-cab"><b>' + esc(autorDe(c, tipo, t)) + '</b><span>' + u.dataHoraCompleta(c.data) + '</span>' + selos
        + '<span class="acoes">' + acoes + '</span></div>' + corpo + '</div>';
    }

    const contagens = () => {
      const l = est.lista || [], n = { todos: l.length, pin: 0, email: 0, ia: 0, flow: 0 };
      l.forEach((c) => { const m = metaTexto(c.texto); const tp = tipoDe(m.texto); if (m.pin) n.pin++; if (tp === 'email') n.email++; else if (tp === 'ia') n.ia++; else if (tp === 'flow') n.flow++; });
      return n;
    };
    const passaFiltro = (c) => {
      if (est.filtro === 'todos') return true;
      const m = metaTexto(c.texto), tp = tipoDe(m.texto);
      return est.filtro === 'pin' ? m.pin : tp === est.filtro;
    };

    function desenharLista() {
      if (!vivo()) return;
      const fil = esq.querySelector('#cv-filtros');
      if (est.erroLista) { listaEl.innerHTML = '<div class="hp-erro">Não foi possível carregar os comentários. <button type="button" class="btn peq" data-act="recarregar">Tentar de novo</button></div>'; fil.innerHTML = ''; return; }
      if (!est.lista) return;
      const n = contagens();
      const chip = (id, rot, q) => (q || id === 'todos' ? '<button type="button" class="hp-chip' + (est.filtro === id ? ' on' : '') + '" data-filtro="' + id + '" style="' + (est.filtro === id ? 'background:var(--primary-50);border-color:var(--primary-100);color:var(--primary-dark)' : '') + '">' + rot + ' ' + q + '</button>' : '');
      fil.innerHTML = chip('todos', 'Todos', n.todos) + chip('pin', '📌 Fixados', n.pin) + chip('email', '📧 E-mails', n.email) + chip('ia', '🤖 Resumos IA', n.ia) + chip('flow', '📐 Fluxos', n.flow);
      const versoes = versaoFlow();
      const alvo = est.lista.filter(passaFiltro);
      if (!alvo.length) { listaEl.innerHTML = '<div class="hp-vazio">' + (est.lista.length ? 'Nenhum comentário neste filtro.' : 'Nenhum comentário ainda.') + '</div>'; return; }
      let html;
      if (est.filtro === 'todos') {
        const fixados = alvo.filter((c) => metaTexto(c.texto).pin), demais = alvo.filter((c) => !metaTexto(c.texto).pin);
        const visiveis = demais.slice(0, est.limite);
        html = (fixados.length ? '<div class="cv-sep">📌 Fixados</div>' + fixados.map((c) => comentarioHtml(c, versoes)).join('') + (visiveis.length ? '<div class="cv-sep">Recentes</div>' : '') : '')
          + visiveis.map((c) => comentarioHtml(c, versoes)).join('')
          + (demais.length > visiveis.length ? '<button type="button" class="btn peq" data-act="limite">Mostrar mais ' + Math.min(30, demais.length - visiveis.length) + ' de ' + (demais.length - visiveis.length) + '</button>' : '');
      } else {
        const visiveis = alvo.slice(0, est.limite);
        html = visiveis.map((c) => comentarioHtml(c, versoes)).join('')
          + (alvo.length > visiveis.length ? '<button type="button" class="btn peq" data-act="limite">Mostrar mais ' + Math.min(30, alvo.length - visiveis.length) + ' de ' + (alvo.length - visiveis.length) + '</button>' : '');
      }
      listaEl.innerHTML = html;
    }

    async function carregarComentarios() {
      try {
        const r = await u.apiGet('listar-comentarios', { taskId: p.id });
        est.lista = (r.comentarios || []).slice().sort((a, b) => Number(b.data) - Number(a.data));
        est.erroLista = false;
      } catch (e) { if (e && e.message === 'sessao') throw e; est.erroLista = true; if (!est.lista) est.lista = []; }
    }
    // Releitura depois de qualquer ação que mexa em comentário (comentar, fixar, e-mail enviado, resumo de IA…).
    async function refrescar() {
      await carregarComentarios();
      if (!vivo()) return;
      desenharLista(); desenharEmailsEnviados(); desenharResumosReuniao();
    }

    async function marcar(id, campo, valor) {
      try { await u.apiPost('marcar-comentario-implantacao', { taskId: p.id, comentarioId: id, [campo]: valor }); await refrescar(); }
      catch (e) { u.toast(u.erro(e), true); }
    }

    esq.addEventListener('click', async (ev) => {
      const f = ev.target.closest('[data-filtro]');
      if (f) { est.filtro = f.dataset.filtro; est.limite = 30; desenharLista(); return; }
      const b = ev.target.closest('[data-act]'); if (!b) return;
      const id = b.dataset.id, act = b.dataset.act;
      const alvo = id && (est.lista || []).find((c) => String(c.id) === String(id));
      if (act === 'recarregar') { listaEl.innerHTML = '<div class="hp-dica">Carregando…</div>'; await refrescar(); }
      else if (act === 'limite') { est.limite += 30; desenharLista(); }
      else if (act === 'mais') { if (est.expandidos.has(id)) est.expandidos.delete(id); else est.expandidos.add(id); desenharLista(); }
      else if (act === 'img') lightbox(b.dataset.url);
      else if (act === 'flow' && alvo) { const ok = await u.copiar(metaTexto(alvo.texto).texto.slice(FLOW.length)); u.toast(ok ? 'JSON do fluxo copiado.' : 'Não deu para copiar.', !ok); }
      else if (act === 'pin' && alvo) { b.disabled = true; await marcar(id, 'pin', !metaTexto(alvo.texto).pin); }
      else if (act === 'destaque' && alvo) { b.disabled = true; await marcar(id, 'destaque', !metaTexto(alvo.texto).destaque); }
      else if (act === 'excluir' && alvo) {
        if (!u.confirmar('Excluir este comentário? Não tem como desfazer.')) return;
        b.disabled = true;
        try { await u.apiPost('excluir-comentario-implantacao', { taskId: p.id, comentarioId: id }); u.toast('Comentário excluído.'); await refrescar(); }
        catch (e) { u.toast(u.erro(e), true); b.disabled = false; }
      }
    });

    // ── caixa de comentar ──
    if (podeComentar) {
      const ta = esq.querySelector('#cv-novo'), btn = esq.querySelector('#cv-comentar'), prev = esq.querySelector('#cv-prev'), cont = esq.querySelector('#cv-cont');
      let imagem = null;
      const contar = () => { const n = ta.value.length; cont.textContent = n + '/' + MAX_COMENTARIO; cont.classList.toggle('alto', n > MAX_COMENTARIO * 0.9); };
      ta.addEventListener('input', contar);
      const mostrarPrev = () => {
        if (!imagem) { prev.style.display = 'none'; prev.innerHTML = ''; return; }
        prev.style.display = 'block';
        prev.innerHTML = '<span class="in"><img alt="Print colado"><span class="hp-dica">print pronto para enviar</span><button type="button" class="cv-ic on" data-x title="Remover">✕</button></span>';
        prev.querySelector('img').src = 'data:' + imagem.mimeType + ';base64,' + imagem.base64;
        prev.querySelector('[data-x]').onclick = () => { imagem = null; mostrarPrev(); };
      };
      ta.addEventListener('paste', (e) => {
        const it = [...((e.clipboardData && e.clipboardData.items) || [])].find((i) => i.type && i.type.indexOf('image/') === 0);
        if (!it) return;
        e.preventDefault();
        const arq = it.getAsFile(); if (!arq) return;
        if (arq.size > MAX_ARQUIVO) { u.toast('Print maior que 4 MB. Não deu para colar.', true); return; }
        lerBase64(arq).then((b64) => { imagem = { nomeArquivo: 'print.png', mimeType: arq.type || 'image/png', base64: b64 }; mostrarPrev(); }).catch(() => u.toast('Não deu para colar o print.', true));
      });
      ta.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        if (e.ctrlKey || e.metaKey) { e.preventDefault(); const i = ta.selectionStart; ta.setRangeText('\n', i, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); return; }
        if (!e.shiftKey) { e.preventDefault(); btn.click(); }
      });
      esq.querySelector('#cv-mencao').onchange = (ev) => {
        const nome = ev.target.value; if (!nome) return;
        const i = ta.selectionStart, antes = ta.value.slice(0, i);
        ta.setRangeText((antes && !/\s$/.test(antes) ? ' ' : '') + '@' + nome + ' ', i, ta.selectionEnd, 'end');
        ev.target.value = ''; ta.focus(); ta.dispatchEvent(new Event('input'));
      };
      ligarDitado(esq.querySelector('#cv-voz'), ta);
      btn.onclick = async () => {
        const texto = ta.value.trim();
        if (!texto && !imagem) return;
        const unidadeSel = esq.querySelector('#cv-unidade'), alvoId = unidadeSel ? unidadeSel.value : p.id;
        const corpo = { taskId: alvoId, texto };
        if (imagem) corpo.imagem = imagem;
        btn.disabled = true;
        try {
          await u.apiPost('comentar-implantacao', corpo);
          ta.value = ''; imagem = null; mostrarPrev(); contar();
          u.toast(alvoId !== p.id ? 'Comentário registrado no CNPJ escolhido. Aparece no Andamento do grupo.' : 'Comentário registrado.');
          est.filtro = 'todos'; await refrescar();
        } catch (e) { u.toast(u.erro(e), true); }
        finally { btn.disabled = false; ta.focus(); }
      };
    }

    // ═════════ uTalk (WhatsApp) ═════════
    const contatos = () => {
      const l = [];
      if (p.telefone) l.push({ tel: p.telefone, rot: (p.nomeContato || 'Contato principal') + ' — ' + p.telefone });
      (p.contatosAdicionais || []).forEach((c) => { if (c.telefone) l.push({ tel: c.telefone, rot: (c.nome || 'Contato') + ' — ' + c.telefone }); });
      return l;
    };
    const ut = { tel: (contatos()[0] || {}).tel || '' };
    const temWaipe = ctx.agentes.length || ctx.solucoes.some((s) => /^\s*waipe/i.test(s.produto || ''));
    const aberturaPadrao = () => 'Olá, tudo bem? Aqui é ' + ((p.ism && p.ism[0]) || '[seu nome]') + ' da Londrisoft. Gostaria de agendar um horário para iniciar a implantação' + (temWaipe ? ' do seu Waipe' : '') + '.';
    const cabUtalk = () => '<h3>💬 Conversa no uTalk <a class="hp-link" style="margin-left:auto" href="https://app-utalk.umbler.com" target="_blank" rel="noopener" title="Abrir no uTalk">↗ abrir</a></h3>';

    async function desenharUtalk() {
      if (!vivo()) return;
      const lista = contatos();
      const seletor = lista.length > 1 ? '<select class="hp-sel" id="ut-contato" style="margin-bottom:8px">' + lista.map((o) => '<option value="' + esc(o.tel) + '"' + (o.tel === ut.tel ? ' selected' : '') + '>' + esc(o.rot) + '</option>').join('') + '</select>' : '';
      const ligarSeletor = () => { const s = cardUtalk.querySelector('#ut-contato'); if (s) s.onchange = () => { ut.tel = s.value; desenharUtalk(); }; };
      cardUtalk.innerHTML = cabUtalk() + seletor + '<div id="ut-corpo"><div class="hp-dica">Carregando…</div></div>';
      ligarSeletor();
      const corpo = cardUtalk.querySelector('#ut-corpo');
      if (!ut.tel) {
        corpo.innerHTML = '<div class="hp-vazio">Cadastre o telefone do cliente para ver a conversa aqui.<br><button type="button" class="hp-link" id="ut-dados">Ir para os dados do cliente →</button></div>';
        corpo.querySelector('#ut-dados').onclick = () => ctx.irParaAba('andamento');
        return;
      }
      let r;
      try { r = await u.apiGet('historico-conversa-umbler', { id: p.id, telefone: ut.tel }); }
      catch (e) { if (!vivo()) return; corpo.innerHTML = '<div class="hp-erro">Não deu para carregar a conversa. <button type="button" class="btn peq" id="ut-de-novo">Tentar de novo</button></div>'; corpo.querySelector('#ut-de-novo').onclick = desenharUtalk; return; }
      if (!vivo()) return;
      if (r.semTelefone) { corpo.innerHTML = '<div class="hp-vazio">O telefone deste contato é inválido. Corrija nos dados do cliente.</div>'; return; }

      const compor = (existente) => {
        if (!envia) return '<div class="hp-dica" style="margin-top:8px">Só o gerente responsável manda mensagem ao cliente.</div>';
        return '<div id="ut-compor" style="' + (existente ? 'display:none;' : '') + 'margin-top:10px">'
          + '<textarea class="hp-ta" id="ut-txt" rows="3" placeholder="' + (existente ? 'Escreva a resposta. Vai na mesma conversa.' : 'Mensagem de abertura (apague para só abrir a conversa, sem mandar nada)') + '">' + (existente ? '' : esc(aberturaPadrao())) + '</textarea>'
          + '<div class="cv-barra"><button type="button" class="btn peq prim" id="ut-enviar">' + (existente ? 'Enviar' : 'Iniciar conversa') + '</button>'
          + '<button type="button" class="btn peq" id="ut-modelo">Usar modelo</button><button type="button" class="btn peq" id="ut-salvar-modelo">💾 Salvar como modelo</button>'
          + (existente ? '<button type="button" class="btn peq esp" id="ut-cancelar">Cancelar</button>' : '') + '</div></div>'
          + (existente ? '<div class="cv-barra" id="ut-botoes"><button type="button" class="btn peq" id="ut-responder">↩️ Responder</button><button type="button" class="btn peq" id="ut-resumir" title="Resume a conversa e registra nos comentários do projeto">🤖 Resumir com IA</button><button type="button" class="btn peq" id="ut-atualizar" title="Ler de novo">↻</button></div>' : '');
      };

      if (r.semConversa) {
        corpo.innerHTML = (r.contatoNome ? '<div class="cv-meta"><span>Contato: <b>' + esc(r.contatoNome) + '</b></span></div>' : '') + '<div class="hp-vazio">Nenhuma conversa iniciada ainda com esse telefone.</div>' + compor(false);
      } else {
        const msgs = (r.mensagens || []).slice().sort((a, b) => (a.dataMs || 0) - (b.dataMs || 0));
        const rotCliente = r.clienteNome || 'Cliente';
        let dia = '';
        const bolhas = msgs.map((m) => {
          const d = m.dataMs ? u.isoDia(m.dataMs) : '';
          const sep = d && d !== dia ? (dia = d, '<div class="cv-dia">' + u.dataBr(m.dataMs) + '</div>') : '';
          return sep + '<div class="cv-bolha ' + (m.deCliente ? 'cliente' : 'equipe') + '"><small>' + esc(m.deCliente ? rotCliente : (m.autor || 'Equipe')) + ' · ' + u.hora(m.dataMs) + '</small>' + esc(m.texto) + '</div>';
        }).join('');
        corpo.innerHTML = '<div class="cv-meta"><span>Contato: <b>' + esc(r.contatoNome || rotCliente) + '</b></span><span>Status: <b>' + (r.aberta ? 'Aberta' : 'Fechada') + '</b>' + (r.setor ? ' · ' + esc(r.setor) : '') + '</span><span>Última mensagem: ' + (r.ultimaMensagemEm ? u.dataHoraCompleta(r.ultimaMensagemEm) : '—') + '</span></div>'
          + '<div class="cv-conversa" id="ut-msgs">' + (bolhas || '<div class="hp-dica">Sem mensagens recentes.</div>') + '</div>' + compor(true);
        const m = corpo.querySelector('#ut-msgs'); if (m) m.scrollTop = m.scrollHeight;
      }
      const $c = (s) => corpo.querySelector(s);
      const txt = $c('#ut-txt');
      if ($c('#ut-responder')) $c('#ut-responder').onclick = () => { $c('#ut-compor').style.display = 'block'; $c('#ut-botoes').style.display = 'none'; txt.focus(); };
      if ($c('#ut-cancelar')) $c('#ut-cancelar').onclick = () => { $c('#ut-compor').style.display = 'none'; $c('#ut-botoes').style.display = 'flex'; };
      if ($c('#ut-atualizar')) $c('#ut-atualizar').onclick = desenharUtalk;
      if ($c('#ut-modelo')) $c('#ut-modelo').onclick = () => escolherModelo((texto) => { txt.value = texto; txt.focus(); });
      if ($c('#ut-salvar-modelo')) $c('#ut-salvar-modelo').onclick = () => salvarModelo(txt.value, '');
      if ($c('#ut-resumir')) $c('#ut-resumir').onclick = async (ev) => {
        const b = ev.currentTarget, orig = b.textContent; b.disabled = true; b.textContent = 'Resumindo…';
        try { await u.apiIa('resumir-conversa-umbler', { id: p.id }); u.toast('Resumo registrado nos comentários do projeto.'); est.filtro = 'todos'; await refrescar(); }
        catch (e) { u.toast(u.erro(e), true); }
        finally { b.disabled = false; b.textContent = orig; }
      };
      if ($c('#ut-enviar')) $c('#ut-enviar').onclick = async (ev) => {
        const existente = !r.semConversa, texto = txt.value.trim();
        if (existente && !texto) return;
        const b = ev.currentTarget; b.disabled = true; b.textContent = 'Enviando…';
        try {
          const x = await u.apiPost('iniciar-conversa-umbler', { id: p.id, mensagem: texto, telefone: ut.tel });
          const setor = x.setor ? ' (setor ' + x.setor + ')' : '';
          const partes = [x.chatNovo ? 'Conversa nova criada no uTalk' + setor + '.' : (existente ? '' : 'Esse cliente já tinha conversa aberta no uTalk' + setor + '.')];
          if (texto) partes.push(x.mensagemEnviada ? (existente ? 'Resposta enviada.' : 'Mensagem enviada.') : (x.mensagemErro || 'Mensagem não enviada.'));
          else partes.push('Nenhuma mensagem enviada. Abra o app para escrever.');
          u.toast(partes.filter(Boolean).join(' '), !!(texto && !x.mensagemEnviada));
          await desenharUtalk();
        } catch (e) { u.toast(u.erro(e), true); b.disabled = false; b.textContent = existente ? 'Enviar' : 'Iniciar conversa'; }
      };
    }

    // ═════════ Modelos de mensagem (uTalk e e-mail usam os mesmos) ═════════
    function escolherModelo(aoEscolher) {
      const m = HP.modal({ titulo: 'Modelos de mensagem', largura: 520, corpo: '<div id="md-lista" class="hp-dica">Carregando…</div>' });
      u.apiGet('listar-modelos-mensagem').then((r) => {
        const modelos = r.modelos || [], box = m.el.querySelector('#md-lista'); if (!box) return;
        if (!modelos.length) { box.innerHTML = '<div class="hp-vazio">Nenhum modelo salvo ainda. Escreva uma mensagem e use «Salvar como modelo».</div>'; return; }
        box.className = '';
        box.innerHTML = modelos.map((x, i) => '<div class="cv-modelo" data-i="' + i + '"><b>' + esc(x.nome) + '</b>' + (x.assunto ? '<span class="hp-dica">Assunto: ' + esc(x.assunto) + '</span>' : '') + '<pre>' + esc(x.texto) + '</pre></div>').join('');
        box.querySelectorAll('[data-i]').forEach((d) => { d.onclick = () => { const x = modelos[Number(d.dataset.i)]; m.fechar(); aoEscolher(x.texto, x.assunto); }; });
      }).catch(() => { const box = m.el.querySelector('#md-lista'); if (box) box.innerHTML = '<div class="hp-erro">Não deu para carregar os modelos.</div>'; });
    }
    async function salvarModelo(texto, assunto) {
      if (!String(texto).trim()) { u.toast('Escreva a mensagem antes de salvar como modelo.', true); return; }
      const nome = window.prompt('Nome do modelo:');
      if (!nome || !nome.trim()) return;
      try { await u.apiPost('salvar-modelo-mensagem', { nome: nome.trim(), texto: String(texto).trim(), assunto: String(assunto || '').trim() }); u.toast('Modelo salvo.'); }
      catch (e) { u.toast(u.erro(e), true); }
    }

    // ═════════ E-mail ═════════
    const mail = { status: null, erro: false };
    function desenharEmailsEnviados() {
      const box = cardEmail.querySelector('#em-enviados'); if (!box) return;
      const env = (est.lista || []).filter((c) => EMAIL_ENVIADO.test(metaTexto(c.texto).texto));
      box.innerHTML = env.length
        ? '<div class="cv-sep" style="margin-top:12px">E-mails enviados</div>' + env.slice(0, 6).map((c) => {
          const t = metaTexto(c.texto).texto, ass = /\*\*Assunto:\*\*\s*(.+)/.exec(t), para = /\*\*Para:\*\*\s*(.+)/.exec(t), de = /E-mail enviado por (.+?)\*\*/.exec(t);
          return '<div class="cv-mini"><b>' + esc(ass ? ass[1].trim() : '(sem assunto)') + '</b><div class="hp-dica">' + (para ? 'para ' + esc(para[1].trim()) + ' · ' : '') + (de ? 'por ' + esc(de[1]) + ' · ' : '') + u.dataBr(c.data) + '</div></div>';
        }).join('') + (env.length > 6 ? '<button type="button" class="hp-link" id="em-ver-todos">Ver os ' + env.length + ' no histórico →</button>' : '')
        : '';
      const v = box.querySelector('#em-ver-todos');
      if (v) v.onclick = () => { est.filtro = 'email'; desenharLista(); esq.querySelector('#cv-card-com').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    }
    async function desenharEmail() {
      if (!vivo()) return;
      cardEmail.innerHTML = '<h3>📧 E-mail</h3><div id="em-corpo"><div class="hp-dica">Carregando…</div></div><div id="em-enviados"></div>';
      const corpo = cardEmail.querySelector('#em-corpo');
      try { mail.status = await u.apiGet('status-email-google'); mail.erro = false; }
      catch (e) { if (!vivo()) return; mail.erro = true; corpo.innerHTML = '<div class="hp-erro">Não deu para checar a conexão do e-mail. <button type="button" class="btn peq" id="em-de-novo">Tentar de novo</button></div>'; corpo.querySelector('#em-de-novo').onclick = desenharEmail; return; }
      if (!vivo()) return;
      const s = mail.status;
      let h = '';
      h += s.pessoal.conectado ? '<div class="cv-mini">Você: conectado como <b>' + esc(s.pessoal.email) + '</b></div>' : '<div class="cv-mini"><a class="hp-link" href="/api/clickup?action=conectar-email-google" target="_blank" rel="noopener">Conectar o seu Gmail ↗</a></div>';
      if (s.compartilhada.conectado) h += '<div class="cv-mini">Conta compartilhada: <b>' + esc(s.compartilhada.email) + '</b></div>';
      else if (s.podeConectarCompartilhada) h += '<div class="cv-mini"><a class="hp-link" href="/api/clickup?action=conectar-email-google&tipo=compartilhada" target="_blank" rel="noopener">Conectar a conta compartilhada ↗</a></div>';
      if (envia) h += '<div class="cv-barra"><button type="button" class="btn peq prim" id="em-escrever"' + (!s.pessoal.conectado && !s.compartilhada.conectado ? ' disabled title="Conecte um Gmail primeiro"' : '') + '>✍️ Escrever e-mail</button></div>';
      else h += '<div class="hp-dica" style="margin-top:8px">Só o gerente responsável manda e-mail ao cliente.</div>';
      if (envia && !s.pessoal.conectado && !s.compartilhada.conectado) h += '<div class="hp-dica" style="margin-top:6px">Conecte um Gmail para mandar e-mail ao cliente. Depois de conectar, volte aqui e atualize a aba.</div>';
      corpo.innerHTML = h;
      const b = corpo.querySelector('#em-escrever'); if (b) b.onclick = abrirEmail;
      desenharEmailsEnviados();
    }
    function abrirEmail() {
      const s = mail.status; if (!s) return;
      const opcoes = [];
      if (s.pessoal.conectado) opcoes.push({ valor: 'pessoal', rot: 'Meu e-mail (' + s.pessoal.email + ')' });
      if (s.compartilhada.conectado) opcoes.push({ valor: 'compartilhada', rot: 'Conta compartilhada (' + s.compartilhada.email + ')' });
      if (!opcoes.length) { u.toast('Conecte um Gmail primeiro.', true); return; }
      const m = HP.modal({
        titulo: '✍️ Escrever e-mail', largura: 600,
        corpo: '<div class="hp-campo"><label>De</label>' + (opcoes.length > 1 ? '<select class="hp-sel" id="em-de">' + opcoes.map((o) => '<option value="' + o.valor + '">' + esc(o.rot) + '</option>').join('') + '</select>' : '<div>' + esc(opcoes[0].rot) + '</div><input type="hidden" id="em-de" value="' + opcoes[0].valor + '">') + '</div>'
          + '<div class="hp-campo"><label>Para</label><input class="hp-in" id="em-para" value="' + esc(p.email || '') + '" placeholder="E-mails separados por vírgula"></div>'
          + '<div class="hp-campo"><label>Assunto</label><input class="hp-in" id="em-assunto" maxlength="200"></div>'
          + '<div class="hp-campo"><label>Mensagem</label><textarea class="hp-ta" id="em-texto" rows="8" maxlength="10000"></textarea></div>'
          + '<div class="cv-erro-inline" id="em-erro"></div>',
        botoes: [
          { texto: 'Usar modelo', aoClicar: () => escolherModelo((texto, assunto) => { m.el.querySelector('#em-texto').value = texto; if (assunto) m.el.querySelector('#em-assunto').value = assunto; }) },
          { texto: '💾 Salvar como modelo', aoClicar: () => salvarModelo(m.el.querySelector('#em-texto').value, m.el.querySelector('#em-assunto').value) },
          {
            texto: 'Enviar', classe: 'prim',
            aoClicar: async ({ botao, fechar }) => {
              const q = (sel) => m.el.querySelector(sel), erroEl = q('#em-erro');
              erroEl.style.display = 'none';
              const para = q('#em-para').value.split(/[,;]/).map((x) => x.trim()).filter(Boolean), assunto = q('#em-assunto').value.trim(), texto = q('#em-texto').value.trim();
              if (!para.length || !assunto || !texto) { erroEl.textContent = 'Preencha destinatário, assunto e mensagem.'; erroEl.style.display = 'block'; return; }
              botao.disabled = true;
              try {
                const r = await u.apiPost('enviar-email-implantacao', { id: p.id, remetente: q('#em-de').value, destinatarios: para, assunto, corpo: texto });
                u.toast('E-mail enviado de ' + r.enviadoComo + '.');
                fechar(); est.filtro = 'todos'; await refrescar();
              } catch (e) { erroEl.textContent = u.erro(e); erroEl.style.display = 'block'; botao.disabled = false; }
            },
          },
        ],
      });
      m.el.querySelector('#em-assunto').focus();
    }

    // ═════════ Anexos ═════════
    function desenharAnexos() {
      if (!vivo()) return;
      const anexos = Array.isArray(p.anexos) ? p.anexos : (p.anexos = []);
      cardAnexos.innerHTML = '<h3>📎 Anexos do projeto <span class="dica">' + anexos.length + '</span></h3>'
        + (anexos.length ? anexos.map((a) => '<a class="cv-anexo" href="' + esc(a.url) + '" target="_blank" rel="noopener"><span>' + (/^(png|jpe?g|gif|webp)$/i.test(a.extensao || '') ? '🖼️' : (/^pdf$/i.test(a.extensao || '') ? '📄' : '📎')) + '</span><span>' + esc(a.nome) + '</span></a>').join('') : '<div class="hp-dica">Nenhum anexo ainda.</div>')
        + (envia ? '<div class="cv-barra"><input type="file" id="an-arquivo" style="display:none"><button type="button" class="btn peq" id="an-btn">+ Anexar arquivo</button><span class="hp-dica" id="an-status">até 4 MB</span></div>' : '');
      const inp = cardAnexos.querySelector('#an-arquivo'), btn = cardAnexos.querySelector('#an-btn'), st = cardAnexos.querySelector('#an-status');
      if (!inp) return;
      btn.onclick = () => inp.click();
      inp.onchange = async () => {
        const f = inp.files && inp.files[0]; if (!f) return;
        if (f.size > MAX_ARQUIVO) { u.toast('Arquivo maior que 4 MB. Não deu para anexar.', true); inp.value = ''; return; }
        st.textContent = 'Enviando…'; btn.disabled = true;
        try {
          const arq = await u.lerArquivo(f);
          const r = await u.apiPost('anexar-arquivo-implantacao', { id: p.id, ...arq });
          anexos.push(r.anexo); u.toast('Arquivo anexado.'); desenharAnexos();
        } catch (e) { u.toast(u.erro(e), true); st.textContent = 'até 4 MB'; btn.disabled = false; inp.value = ''; }
      };
    }

    // ═════════ Resumos de reunião ═════════
    function desenharResumosReuniao() {
      const box = cardReuniao.querySelector('#re-lista'); if (!box) return;
      const rs = (est.lista || []).filter((c) => RESUMO_REUNIAO.test(metaTexto(c.texto).texto));
      box.innerHTML = rs.length
        ? '<div class="cv-sep">Resumos já registrados (' + rs.length + ')</div>' + rs.slice(0, 3).map((c) => {
          const t = metaTexto(c.texto).texto, cab = /^\[([^\]]+)\]/.exec(t);
          return '<div class="cv-mini"><b>' + esc(cab ? cab[1].replace(/ - análise feita.*$/i, '') : 'Resumo de reunião') + '</b><div class="hp-dica">' + u.dataHoraCompleta(c.data) + '</div></div>';
        }).join('') + '<button type="button" class="hp-link" id="re-ver">Ver nos comentários →</button>'
        : '';
      const v = box.querySelector('#re-ver');
      if (v) v.onclick = () => { est.filtro = 'ia'; desenharLista(); esq.querySelector('#cv-card-com').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    }
    function desenharReuniao() {
      cardReuniao.innerHTML = '<h3>📝 Reuniões e transcrições</h3>'
        + '<div class="hp-dica">As reuniões do Meet com transcrição do Gemini são resumidas sozinhas toda noite e entram nos comentários como <b>Resumo IA</b>. Se a reunião foi fora do Meet, cole a transcrição aqui.</div>'
        + (envia ? '<div class="cv-barra"><button type="button" class="btn peq" id="re-abrir">Colar transcrição</button></div>'
          + '<div id="re-painel" style="display:none;margin-top:8px"><textarea class="hp-ta" id="re-txt" rows="6" maxlength="500000" placeholder="Cole aqui a transcrição da reunião…"></textarea>'
          + '<div class="cv-barra"><button type="button" class="btn peq prim" id="re-analisar">Analisar</button><button type="button" class="btn peq" id="re-cancelar">Cancelar</button></div></div>' : '')
        + '<div id="re-lista"></div>';
      const abrir = cardReuniao.querySelector('#re-abrir');
      if (abrir) {
        const painel = cardReuniao.querySelector('#re-painel'), txt = cardReuniao.querySelector('#re-txt'), ana = cardReuniao.querySelector('#re-analisar');
        abrir.onclick = () => { abrir.style.display = 'none'; painel.style.display = 'block'; txt.focus(); };
        cardReuniao.querySelector('#re-cancelar').onclick = () => { painel.style.display = 'none'; abrir.style.display = 'inline-block'; };
        ana.onclick = async () => {
          const t = txt.value.trim();
          if (t.length < 20) { u.toast('Cole a transcrição da reunião antes de analisar.', true); return; }
          const orig = ana.textContent; ana.disabled = true; ana.textContent = 'Analisando…';
          try {
            await u.apiIa('analisar-reuniao-implantacao', { id: p.id, transcricao: t });
            u.toast('Resumo da reunião registrado nos comentários do projeto.');
            txt.value = ''; painel.style.display = 'none'; abrir.style.display = 'inline-block'; est.filtro = 'todos'; await refrescar();
          } catch (e) { u.toast(u.erro(e), true); }
          finally { ana.disabled = false; ana.textContent = orig; }
        };
      }
      desenharResumosReuniao();
    }

    // ═════════ Montagem ═════════
    desenharAnexos(); desenharReuniao();
    await Promise.all([carregarComentarios().then(() => { desenharLista(); desenharResumosReuniao(); }), desenharUtalk(), desenharEmail()]);
    if (!vivo()) return;
    desenharEmailsEnviados();

    // Abrir esta aba "consome" o aviso de mensagem nova para quem abriu (o ponteiro é por pessoa, no servidor).
    if (p.temMensagemNova && podeComentar && !ctx._conversaVista) {
      ctx._conversaVista = true;
      u.apiPost('marcar-conversa-vista', { id: p.id }).then(() => ctx.recarregar()).catch(() => { ctx._conversaVista = false; });
    }

    // Atalhos vindos do Andamento.
    const destaca = (card) => { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); card.classList.remove('cv-flash'); void card.offsetWidth; card.classList.add('cv-flash'); };
    if (params && params.foco === 'whatsapp') {
      destaca(cardUtalk);
      const r = cardUtalk.querySelector('#ut-responder'), t = cardUtalk.querySelector('#ut-txt');
      if (r) r.click(); else if (t) t.focus();
    } else if (params && params.foco === 'email') {
      destaca(cardEmail);
      const b = cardEmail.querySelector('#em-escrever'); if (b && !b.disabled) abrirEmail();
    }
  }

  HP.registrarAba({
    id: 'conversa', titulo: 'Conversa e e-mail', icone: '💬', ordem: 40,
    badge: (ctx) => (ctx.projeto && ctx.projeto.temMensagemNova ? 'novo' : null),
    render,
  });
})();
