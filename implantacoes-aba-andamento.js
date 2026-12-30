// Aba "Andamento" do projeto aberto: visão geral. Só resume e edita o cabeçalho do projeto; o detalhe de cada assunto
// mora na aba dele (Itens, Agenda, Conversa e e-mail, Análises…), com um atalho "ver tudo" para lá.
// Componentes que outras abas podem oferecer e esta usa (todos opcionais):
//   HubProjeto.componentes.analisesResumo(el, ctx)    → resumo das análises abertas (aba Análises)
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc, K = HP.const;

  u.css('andamento', `
.an-prox li{display:flex;gap:10px;align-items:flex-start}
.an-prox .quando{min-width:92px;font-weight:800;font-size:12px}
.an-coment{padding:9px 0;border-bottom:1px solid #F2F4F7;font-size:12px}
.an-coment:last-child{border-bottom:0}
.an-coment .cab{color:var(--muted);font-size:11px;margin-bottom:3px}
.an-coment .txt{max-height:96px;overflow:hidden;position:relative}
.an-contato{display:grid;grid-template-columns:1fr 1fr auto;gap:8px;margin-bottom:6px}
`);

  const FASE_ITEM = Object.fromEntries([['nao_iniciado', 'Não iniciado'], ['em_andamento', 'Em andamento'], ['aguardando_cliente', 'Aguardando cliente'], ['aguardando_interno', 'Aguardando interno'], ['agendado', 'Agendado'], ['entregue', 'Entregue'], ['cancelado', 'Cancelado']]);
  const faseCor = { entregue: 'verde', cancelado: 'vermelho', aguardando_cliente: 'amarelo', aguardando_interno: 'amarelo' };
  const ROTULO_RISCO = { baixo: 'Baixo', medio: 'Médio', alto: 'Alto' };
  const ROTULO_SAT = { positiva: 'Positiva', neutra: 'Neutra', negativa: 'Negativa', indeterminada: 'Indeterminada' };

  // Roteiro do kickoff (30 a 45 min): a conversa que alimenta o cronograma. As chaves são gravadas no projeto.
  const ROTEIRO_KICKOFF = [
    ['apresentacao', 'Apresentar-se e explicar como funciona a implantação'],
    ['operacao', 'Ouvir o cliente: a operação dele e o que precisa do sistema'],
    ['urgencia', 'Confirmar a urgência real (ajuste no cabeçalho do projeto se mudar)'],
    ['plano', 'Confirmar o plano contratado e o que o cliente vai realmente usar'],
    ['responsaveis', 'Quem é o responsável pela implantação (dos dois lados) e quem participa de cada treinamento'],
    ['tributacao', 'Dados tributários: preencher aqui na reunião ou enviar o link ao cliente', 'tributarios'],
    ['certificado', 'Certificado digital: já possui? qual modelo?', 'tributarios'],
    ['diagnostico', 'Diagnóstico: ERP atual, estoque, notas fiscais, faturamento e focos específicos (ex.: montagem de kit)'],
    ['treinamentos', 'Definir os treinamentos (Cadastro, Notas Fiscais, Financeiro, Faturamento): foco, duração e ordem'],
    ['disponibilidade', 'Perguntar em quais datas e horários o cliente NÃO pode'],
    ['proximos', 'Avisar que o cronograma será enviado para ele confirmar'],
  ];

  /** Bloco "Kickoff": etapa, prazo, botões de agendar e o roteiro da reunião. Só na trilha padrão. */
  function kickoffCard(esq, ctx) {
    const p = ctx.projeto, k = p.kickoff, card = ctx.card, ck = card && card.kickoff;
    if (ctx.trilha !== 'padrao') return;
    if (!k) {
      if (!ctx.ehGestao) return;
      esq.insertAdjacentHTML('beforeend', '<div class="hp-card"><h3>🤝 Kickoff</h3><div class="hp-dica">Este projeto ainda não está no processo de kickoff (primeira reunião, que alimenta o cronograma).</div>'
        + '<div style="margin-top:8px"><button class="btn peq" type="button" id="ko-iniciar">Incluir no processo de kickoff</button></div></div>');
      esq.querySelector('#ko-iniciar').onclick = async () => {
        try { await u.apiPost('kickoff-hub', { id: p.id, op: 'iniciar' }); u.toast('Projeto incluído no processo de kickoff.'); await HP.recarregar({ aba: true }); }
        catch (e) { u.toast(u.erro(e), true); }
      };
      return;
    }
    const edita = ctx.podeEditar, etapa = ck ? ck.etapa : null, sla = ck && ck.sla;
    let status = '<span class="hp-dica">Carregando a situação do kickoff…</span>';
    const cron = card && card.cronograma;
    if (etapa === 'realizado') status = '<span class="selo verde">✅ Kickoff realizado</span> ' + (cron ? '<span class="hp-dica">Cronograma: <b>' + ({ rascunho: 'em rascunho', publicado: 'enviado ao cliente', ajuste_pedido: 'o cliente pediu ajuste', aceito: 'confirmado pelo cliente' }[cron.status] || cron.status) + '</b>.</span>' : '<span class="hp-dica">Próximo passo: planejar o cronograma com o que foi combinado.</span>');
    else if (etapa === 'agendado') status = '<span class="selo azul">📅 Kickoff agendado' + (ck.quando ? ' para ' + u.dataHoraCompleta(ck.quando) : '') + '</span> <span class="hp-dica">Depois da reunião, marque “Compareceu” na Agenda.</span>';
    else if (etapa === 'a_agendar') {
      status = (ck.faltou ? '<span class="selo vermelho">❌ O cliente não compareceu ao kickoff: reagende</span> ' : '<span class="selo amarelo">Kickoff ainda sem agendar</span> ')
        + (sla ? (sla.status === 'atrasado' ? '<span class="selo vermelho">Prazo estourado há ' + Math.abs(sla.diasUteisRestantes) + ' dia(s) útil(eis)</span>' : '<span class="hp-dica">Agendar até <b>' + u.dataBr(sla.limiteMs) + '</b> (' + sla.regua + ' dia(s) útil(eis), urgência ' + esc(K.URGENCIAS[p.urgencia] || p.urgencia).toLowerCase() + ')</span>') : '');
    }
    const ismId = (p.ismIds || [])[0], link = K.LINK_AGENDA_ISM[ismId] || (ismId ? '' : K.LINK_AGENDA_ISM[48933858]);
    const sugerida = HP.componentes.mensagens ? HP.componentes.mensagens.sugerida(ctx) : null;
    const enviadas = (k.mensagens || []).slice(-6);
    const feitos = ROTEIRO_KICKOFF.filter(([c]) => k.roteiro && k.roteiro[c]).length;
    const tribAba = ctx.projeto.precisaDadosTributarios;
    esq.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>🤝 Kickoff <span class="dica">primeira etapa: a reunião que define o cronograma</span>'
      + (ctx.ehGestao ? '<button class="hp-link" type="button" style="margin-left:auto" id="ko-remover" title="Tira este projeto do processo de kickoff">Remover do processo</button>' : '') + '</h3>'
      + '<div style="margin-bottom:10px">' + status + '</div>'
      + (etapa === 'realizado' && edita ? '<div class="hp-acoes" style="margin-bottom:12px"><button class="btn peq prim" type="button" id="ko-planejar">🗓️ ' + (cron ? 'Abrir o cronograma' : 'Planejar cronograma') + '</button></div>' : '')
      + (etapa !== 'realizado' && (edita || link) ? '<div class="hp-acoes" style="margin-bottom:12px">'
        + (edita ? '<button class="btn peq prim" type="button" id="ko-agendar">📅 Agendar kickoff</button>' : '')
        + (edita && HP.componentes.mensagens ? '<button class="btn peq' + (sugerida ? ' prim' : '') + '" type="button" id="ko-msg" title="Mensagem pronta para enviar ao cliente pelo WhatsApp">💬 ' + (sugerida ? 'Mensagem: ' + esc(HP.componentes.mensagens.MODELOS[sugerida].titulo) : 'Mensagem pronta') + '</button>' : '')
        + (link ? '<button class="btn peq" type="button" id="ko-link" title="Copia o link da agenda do ISM para mandar ao cliente escolher o horário">🔗 Copiar link de agendamento</button>' : '') + '</div>' : '')
      + (enviadas.length ? '<div class="hp-dica" style="margin-bottom:10px">Enviadas: ' + enviadas.map((m) => esc((HP.componentes.mensagens ? (HP.componentes.mensagens.MODELOS[m.chave] || {}).titulo : '') || m.chave) + ' em ' + u.dataBr(m.em)).join(' · ') + '</div>' : '')
      + '<div class="hp-dica" style="margin-bottom:6px"><b>Roteiro da reunião</b> (30 a 45 min) · <span id="ko-cont">' + feitos + '/' + ROTEIRO_KICKOFF.length + '</span></div>'
      + ROTEIRO_KICKOFF.map(([chave, texto, aba]) => '<label style="display:flex;gap:8px;align-items:flex-start;padding:4px 0;font-size:12.5px;cursor:' + (edita ? 'pointer' : 'default') + '">'
        + '<input type="checkbox" data-roteiro="' + chave + '"' + (k.roteiro && k.roteiro[chave] ? ' checked' : '') + (edita ? '' : ' disabled') + ' style="margin-top:2px"> <span>' + esc(texto)
        + (aba === 'tributarios' && tribAba ? ' <button class="hp-link" type="button" data-ir="tributarios">abrir Dados tributários →</button>' : '') + '</span></label>').join('')
      + '<div class="hp-dica" style="margin-top:8px">O painel reconhece a reunião pelo título (precisa ter “Kickoff”). Quando o cliente marca pelo link do Google, o título da página de agendamento deve começar com “Kickoff”.</div></div>');
    const cx = esq.querySelector('#ko-remover');
    if (cx) cx.onclick = async () => {
      if (!u.confirmar('Tirar este projeto do processo de kickoff? O prazo e o aviso de kickoff deixam de valer para ele.')) return;
      try { await u.apiPost('kickoff-hub', { id: p.id, op: 'remover' }); u.toast('Projeto fora do processo de kickoff.'); await HP.recarregar({ aba: true }); }
      catch (e) { u.toast(u.erro(e), true); }
    };
    const ag = esq.querySelector('#ko-agendar');
    if (ag) ag.onclick = () => {
      if (!HP.componentes.agenda) { u.toast('A aba Agenda não carregou. Atualize a página.', true); return; }
      HP.componentes.agenda.agendarGeral(ctx, { titulo: 'Kickoff — ' + (p.clienteNome || (card && card.cliente) || ''), rotulo: 'Agendar kickoff',
        dica: 'Reunião de 30 a 45 minutos com o roteiro ao lado. Mantenha “Kickoff” no título: é assim que o painel sabe que é o kickoff.' });
    };
    const pl = esq.querySelector('#ko-planejar');
    if (pl) pl.onclick = () => ctx.irParaAba('cronograma');
    const ms = esq.querySelector('#ko-msg');
    if (ms) ms.onclick = () => {
      const M = HP.componentes.mensagens;
      if (sugerida) { M.abrir(ctx, sugerida, { horaKickoff: ck && ck.quando }); return; }
      const opcoes = ['boasvindas', 'lembrete1', 'lembrete3', 'faltou', 'vespera'];
      const m = HP.modal({ titulo: '💬 Qual mensagem enviar?', largura: 480, corpo: opcoes.map((c) => '<button class="btn" type="button" data-msg="' + c + '" style="display:block;width:100%;text-align:left;margin-bottom:8px">' + esc(M.MODELOS[c].titulo) + '</button>').join('') });
      m.el.querySelectorAll('[data-msg]').forEach((b) => { b.onclick = () => { m.fechar(); M.abrir(ctx, b.dataset.msg, { horaKickoff: ck && ck.quando }); }; });
    };
    const lk = esq.querySelector('#ko-link');
    if (lk) lk.onclick = async () => { const ok = await u.copiar(link); u.toast(ok ? 'Link de agendamento copiado.' : 'Não deu para copiar o link.', !ok); };
    esq.querySelectorAll('[data-ir]').forEach((b) => { b.onclick = (ev) => { ev.preventDefault(); ctx.irParaAba(b.dataset.ir); }; });
    esq.querySelectorAll('[data-roteiro]').forEach((cb) => {
      cb.onchange = async () => {
        try {
          const r = await u.apiPost('kickoff-hub', { id: p.id, op: 'roteiro', chave: cb.dataset.roteiro, feito: cb.checked });
          p.kickoff = r.kickoff;
          const n = ROTEIRO_KICKOFF.filter(([c]) => r.kickoff && r.kickoff.roteiro && r.kickoff.roteiro[c]).length;
          const cont = esq.querySelector('#ko-cont'); if (cont) cont.textContent = n + '/' + ROTEIRO_KICKOFF.length;
        } catch (e) { u.toast(u.erro(e), true); cb.checked = !cb.checked; }
      };
    });
  }

  async function render(el, ctx) {
    const p = ctx.projeto;
    const edita = ctx.podeEditar;
    // Sem gerente, ou com um que saiu da equipe (o backend manda csmAtivo=false): libera o rodízio.
    const semGerente = !p.csm || p.csmAtivo === false;
    const produtos = ctx.solucoes.map((s) => s.produto + (s.planoSugerido ? ' — ' + s.planoSugerido : ''));
    if (ctx.agentes.length) produtos.push('Waipe — ' + u.plural(ctx.agentes.length, 'agente', 'agentes'));
    const origem = p.origemMoskitDealId ? 'Moskit · negócio ' + p.origemMoskitDealId : (p.origemMoskitProjetoId ? 'Moskit · projeto ' + p.origemMoskitProjetoId : 'Cadastro manual');
    const sla = ctx.card && ctx.card.sla;
    const fin = p.finalizacao || {};

    el.innerHTML =
      (ctx.somenteLeitura ? '<div class="hp-aviso">👁️ <b>Somente visualização.</b> Este projeto está ' + (p.csm ? 'na carteira de <b>' + esc(p.csm) + '</b>' : 'sem gerente de contas definido')
        + '. Você pode ler tudo e comentar (o comentário registra o seu nome, e o ISM vê). Só o gerente responsável edita o projeto ou envia mensagens.</div>' : '')
      + '<div class="hp-grid2"><div id="an-esq"></div><div id="an-dir"></div></div>';
    const esq = el.querySelector('#an-esq'), dir = el.querySelector('#an-dir');

    kickoffCard(esq, ctx);

    // ── Resumo ──────────────────────────────────────────────
    esq.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>Resumo do projeto</h3><div class="hp-kv">'
      + '<div><small>Itens contratados</small><b>' + (produtos.length ? produtos.map(esc).join('<br>') : '—') + '</b></div>'
      + '<div><small>Origem</small><b>' + esc(origem) + '</b></div>'
      + '<div><small>Criado em</small><b>' + u.dataBr(p.criadoEm) + '</b></div>'
      + '<div><small>ID Núcleo</small><b>' + esc(p.idNucleo || '—') + '</b></div>'
      + '<div><small>Gerente de contas</small><b id="an-gc">' + esc(p.csm || '—') + (p.csm && p.csmAtivo === false ? ' <span class="hp-dica">(saiu da equipe)</span>' : '') + '</b>'
      + (semGerente && edita ? '<div style="margin-top:6px"><button class="btn peq" type="button" id="an-definir-gc" title="Escolhe o próximo gerente de contas ativo no rodízio e deixa o cliente na Carteira CSM">🎯 Definir gerente de contas</button></div>' : '')
      + (!semGerente && edita ? '<div style="margin-top:6px"><button class="btn peq sec" type="button" id="an-pedir-acomp" title="Abre um card no painel de Acompanhamentos para o gerente de contas acompanhar este cliente junto com você">🤝 Solicitar acompanhamento</button></div>'
        + '<div id="an-acomp-caixa" style="display:none;margin-top:8px"><textarea class="hp-inp" id="an-acomp-texto" rows="3" maxlength="3000" placeholder="O que o gerente de contas precisa acompanhar neste cliente? (ex.: projeto complexo, cliente insatisfeito, treinamento presencial)"></textarea>'
        + '<div class="hp-linha" style="margin-top:6px"><button class="btn peq" type="button" id="an-acomp-enviar">Enviar pedido</button><button class="btn peq sec" type="button" id="an-acomp-cancelar">Cancelar</button></div></div>' : '')
      + (edita ? '<div style="margin-top:6px"><button class="btn peq sec" type="button" id="an-risco" title="Avisa o gerente de contas, no painel de Cancelamentos, que este cliente corre risco de cancelar">⚠️ Sinalizar risco de cancelamento</button></div>'
        + '<div id="an-risco-caixa" style="display:none;margin-top:8px"><select class="hp-sel" id="an-risco-nivel" style="width:auto"><option value="alto">Risco alto</option><option value="medio">Risco médio</option><option value="baixo">Risco baixo</option></select>'
        + '<textarea class="hp-inp" id="an-risco-sinal" rows="3" maxlength="400" style="margin-top:6px" placeholder="O que aconteceu? (ex.: cliente pediu para voltar ao sistema anterior, reclamou do atendimento, ameaçou cancelar)"></textarea>'
        + '<div class="hp-linha" style="margin-top:6px"><button class="btn peq" type="button" id="an-risco-enviar">Sinalizar</button><button class="btn peq sec" type="button" id="an-risco-cancelar">Cancelar</button></div></div>' : '') + '</div>'
      + '<div><small>Vendedor</small><b>' + esc(p.vendedor || '—') + '</b></div>'
      + '<div><small>Início real</small><b>' + u.dataBr(p.dataInicioReal) + '</b></div>'
      + '<div><small>Prazo do SLA (' + esc(K.URGENCIAS[p.urgencia] || p.urgencia) + ')</small><b>' + (sla ? u.dataBr(sla.limiteMs) : '—') + '</b></div>'
      + (p.dataFimReal ? '<div><small>Entregue em</small><b>' + u.dataBr(p.dataFimReal) + '</b></div>' : '')
      + (p.motivoUrgencia ? '<div style="grid-column:1/-1"><small>Motivo da urgência</small><b>' + esc(p.motivoUrgencia) + '</b></div>' : '')
      + (fin.riscoPercebido || fin.satisfacaoPercebida ? '<div><small>Risco · satisfação</small><b>' + esc(ROTULO_RISCO[fin.riscoPercebido] || '—') + ' · ' + esc(ROTULO_SAT[fin.satisfacaoPercebida] || '—') + '</b></div>' : '')
      + '</div></div>');

    // ── Alertas ─────────────────────────────────────────────
    esq.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>🚨 Alertas <span class="dica">mesmo campo da Carteira CSM</span></h3><div class="hp-chips" id="an-alertas">'
      + K.ALERTAS_OPCOES.map((a) => '<button type="button" class="hp-chip' + ((p.alertasIds || []).includes(a.id) ? ' on' : '') + '" data-alerta="' + a.id + '"' + (edita ? '' : ' disabled') + '>' + esc(a.nome) + '</button>').join('')
      + '</div></div>');
    esq.querySelectorAll('[data-alerta]').forEach((b) => {
      b.onclick = async () => {
        const atuais = (p.alertasIds || []).slice(); const i = atuais.indexOf(b.dataset.alerta);
        if (i < 0) atuais.push(b.dataset.alerta); else atuais.splice(i, 1);
        try { await HP.salvarProjeto({ alertas: atuais }); p.alertasIds = atuais; b.classList.toggle('on', i < 0); u.toast('Alertas atualizados.'); }
        catch (e) { u.toast(u.erro(e), true); }
      };
    });

    // ── Contexto ────────────────────────────────────────────
    esq.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>Contexto</h3>'
      + (ctx.ehGestao
        ? '<textarea class="hp-ta" id="an-contexto" rows="4">' + esc(p.contexto || '') + '</textarea><div style="margin-top:8px"><button class="btn peq prim" type="button" id="an-salvar-contexto">Salvar contexto</button></div>'
        : '<div style="white-space:pre-wrap">' + esc(p.contexto || '—') + '</div>') + '</div>');
    const bc = esq.querySelector('#an-salvar-contexto');
    if (bc) bc.onclick = async () => { try { await HP.salvarProjeto({ contexto: esq.querySelector('#an-contexto').value }); u.toast('Contexto salvo.'); } catch (e) { u.toast(u.erro(e), true); } };

    // ── ISM responsável ─────────────────────────────────────
    esq.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>ISM responsável pelo projeto</h3><div class="hp-linha" id="an-ism">'
      + K.ISM_OPCOES.map((i) => '<label style="display:flex;gap:6px;align-items:center;font-weight:600"><input type="checkbox" value="' + i.id + '"' + ((p.ismIds || []).includes(i.id) ? ' checked' : '') + (edita ? '' : ' disabled') + '> ' + esc(i.nome) + '</label>').join('')
      + '</div></div>');
    esq.querySelectorAll('#an-ism input').forEach((cb) => {
      cb.onchange = async () => {
        const ids = [...esq.querySelectorAll('#an-ism input:checked')].map((x) => Number(x.value));
        try { await HP.salvarProjeto({ ism: ids }); p.ismIds = ids; u.toast('ISM do projeto atualizado.'); await HP.recarregar(); }
        catch (e) { u.toast(u.erro(e), true); cb.checked = !cb.checked; }
      };
    });

    // ── Dados do cliente ────────────────────────────────────
    const contatoHtml = (c) => '<div class="an-contato"><input class="hp-in" data-c="nome" placeholder="Nome" value="' + esc(c.nome || '') + '"' + (edita ? '' : ' disabled') + '><input class="hp-in" data-c="telefone" placeholder="Telefone" value="' + esc(c.telefone || '') + '"' + (edita ? '' : ' disabled') + '>' + (edita ? '<button type="button" class="btn peq" data-remover title="Remover">✕</button>' : '') + '</div>';
    const d = (campo, rot, tipo) => '<div class="hp-campo"><label>' + rot + '</label><input class="hp-in" id="cli-' + campo + '" ' + (tipo ? 'type="' + tipo + '" ' : '') + 'value="' + esc(p[campo] || '') + '"' + (edita ? '' : ' disabled') + '></div>';
    esq.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>Dados do cliente</h3>'
      + '<div class="hp-form2">' + d('idNucleo', 'ID Núcleo') + d('cnpj', 'CNPJ') + d('nomeContato', 'Nome do contato') + d('telefone', 'Telefone') + '</div>'
      + d('email', 'E-mail', 'email')
      + '<div class="hp-campo"><label>Outros contatos <span class="hp-dica">(mesma empresa, outra pessoa)</span></label><div id="cli-extra">' + (p.contatosAdicionais || []).map(contatoHtml).join('') + '</div></div>'
      + (p.endereco && (p.endereco.logradouro || p.endereco.cidade) ? '<div class="hp-dica" style="margin-bottom:10px">Endereço: ' + esc([p.endereco.logradouro, p.endereco.numero, p.endereco.bairro, p.endereco.cidade, p.endereco.uf].filter(Boolean).join(', ')) + '</div>' : '')
      + '<div class="hp-acoes">'
      + (edita ? '<button class="btn peq" type="button" id="cli-add">+ Adicionar contato</button><button class="btn peq prim" type="button" id="cli-salvar">Salvar dados do cliente</button>' : '')
      + '<button class="btn peq sec" type="button" id="cli-whats">💬 Conversa no uTalk</button><button class="btn peq sec" type="button" id="cli-email">✍️ Escrever e-mail</button>'
      + '</div></div>');
    const extra = esq.querySelector('#cli-extra');
    extra.addEventListener('click', (ev) => { if (ev.target.matches('[data-remover]')) ev.target.closest('.an-contato').remove(); });
    if (esq.querySelector('#cli-add')) esq.querySelector('#cli-add').onclick = () => extra.insertAdjacentHTML('beforeend', contatoHtml({}));
    if (esq.querySelector('#cli-salvar')) esq.querySelector('#cli-salvar').onclick = async () => {
      const dados = {
        idNucleo: esq.querySelector('#cli-idNucleo').value.trim(), cnpj: esq.querySelector('#cli-cnpj').value.trim(), email: esq.querySelector('#cli-email').value.trim(),
        telefone: esq.querySelector('#cli-telefone').value.trim(), nomeContato: esq.querySelector('#cli-nomeContato').value.trim(),
        contatosAdicionais: [...extra.querySelectorAll('.an-contato')].map((r) => ({ nome: r.querySelector('[data-c=nome]').value.trim(), telefone: r.querySelector('[data-c=telefone]').value.trim() })).filter((c) => c.nome || c.telefone),
      };
      try { await HP.salvarProjeto(dados); u.toast('Dados do cliente salvos.'); await HP.recarregar(); } catch (e) { u.toast(u.erro(e), true); }
    };
    esq.querySelector('#cli-whats').onclick = () => ctx.irParaAba('conversa', { foco: 'whatsapp' });
    esq.querySelector('#cli-email').onclick = () => ctx.irParaAba('conversa', { foco: 'email' });
    const pedir = esq.querySelector('#an-pedir-acomp');
    if (pedir) {
      const caixa = esq.querySelector('#an-acomp-caixa'), texto = esq.querySelector('#an-acomp-texto'), enviar = esq.querySelector('#an-acomp-enviar');
      pedir.onclick = () => { caixa.style.display = caixa.style.display === 'none' ? '' : 'none'; if (caixa.style.display !== 'none') texto.focus(); };
      esq.querySelector('#an-acomp-cancelar').onclick = () => { caixa.style.display = 'none'; };
      enviar.onclick = async () => {
        const objetivo = texto.value.trim();
        if (!objetivo) { u.toast('Conte o que o gerente de contas precisa acompanhar.', true); texto.focus(); return; }
        enviar.disabled = true;
        try {
          const r = await u.apiPost('solicitar-acompanhamento-gerente', { id: p.id, objetivo });
          u.toast('Pedido enviado ao gerente de contas' + (r && r.gerente ? ' (' + r.gerente + ')' : '') + '. Fica registrado nos comentários do projeto.');
          caixa.style.display = 'none'; texto.value = '';
          await HP.recarregar({ aba: true });
        } catch (e) {
          const ex = e && e.dados && e.dados.existente;
          u.toast(ex ? 'Já existe um acompanhamento aberto para este cliente. Veja os comentários do projeto ou o painel de Acompanhamentos.' : u.erro(e), true);
          enviar.disabled = false;
        }
      };
    }
    const risco = esq.querySelector('#an-risco');
    if (risco) {
      const caixa = esq.querySelector('#an-risco-caixa'), sinal = esq.querySelector('#an-risco-sinal'), enviarR = esq.querySelector('#an-risco-enviar');
      risco.onclick = () => { caixa.style.display = caixa.style.display === 'none' ? '' : 'none'; if (caixa.style.display !== 'none') sinal.focus(); };
      esq.querySelector('#an-risco-cancelar').onclick = () => { caixa.style.display = 'none'; };
      enviarR.onclick = async () => {
        const texto = sinal.value.trim();
        if (texto.length < 5) { u.toast('Conte o que aconteceu para o gerente de contas.', true); sinal.focus(); return; }
        if (!u.confirmar('Sinalizar este cliente em risco de cancelamento? O gerente de contas recebe o card no painel de Cancelamentos.')) return;
        enviarR.disabled = true;
        try {
          const r = await u.apiPost('sinalizar-risco-cliente', { projetoId: p.id, nivel: esq.querySelector('#an-risco-nivel').value, sinal: texto });
          u.toast(r && r.existente ? 'Este cliente já tem um caso aberto no painel de Cancelamentos. Seu aviso foi registrado nele.' : 'Risco sinalizado' + (r && r.gerente ? ' para ' + r.gerente : '') + '.');
          caixa.style.display = 'none'; sinal.value = '';
        } catch (e) { u.toast(u.erro(e), true); enviarR.disabled = false; return; }
        enviarR.disabled = false;
      };
    }
    const dgc = esq.querySelector('#an-definir-gc');
    if (dgc) dgc.onclick = async () => {
      if (!u.confirmar('Definir o gerente de contas deste projeto pelo rodízio dos gerentes ativos? O cliente entra na Carteira CSM com esse gerente.')) return;
      dgc.disabled = true;
      try { const r = await u.apiPost('definir-gerente-contas', { id: p.id }); u.toast('Gerente de contas definido' + (r && r.gerente ? ': ' + r.gerente : '') + '.'); await HP.recarregar({ aba: true }); }
      catch (e) { u.toast(u.erro(e), true); dgc.disabled = false; }
    };

    // ── Itens (resumo) ──────────────────────────────────────
    const linhas = ctx.itens.map((i) => {
      const fase = i.tipo === 'solucao' ? i.fase : (i.validacao && i.validacao.status) || 'pendente';
      const rot = i.tipo === 'solucao' ? (FASE_ITEM[fase] || fase) : ({ pendente: 'Pendente', validado: 'Validado', cancelado: 'Cancelado' }[fase] || fase);
      const trilha = (i.tipo === 'solucao' && !/^\s*(waipe|deploy)/i.test(i.produto || '') && !(/^\s*treinamento/i.test(i.produto || '') && /^\s*(waipe|deploy)/i.test(i.planoSugerido || ''))) ? 'padrao' : 'waipe';
      return '<tr><td>' + esc(i.tipo === 'solucao' ? i.produto + (i.planoSugerido ? ' — ' + i.planoSugerido : '') : i.nome) + (i.tipo === 'agente' ? ' <span class="hp-dica">(agente)</span>' : '') + '</td>'
        + '<td><span class="selo ' + (faseCor[fase] || '') + '">' + esc(rot) + '</span></td><td class="hp-dica">' + esc(HP.host.NOME_TRILHA[trilha]) + '</td></tr>';
    }).join('');
    esq.insertAdjacentHTML('beforeend',
      '<div class="hp-card"><h3>Itens do projeto <span class="dica">cada item tem a própria jornada</span><button class="hp-link" type="button" style="margin-left:auto" id="an-ver-itens">Abrir itens →</button></h3>'
      + (linhas ? '<table class="hp-tab"><thead><tr><th>Item</th><th>Situação</th><th>Painel</th></tr></thead><tbody>' + linhas + '</tbody></table>' : '<div class="hp-vazio">Este projeto ainda não tem itens.</div>') + '</div>');
    esq.querySelector('#an-ver-itens').onclick = () => ctx.irParaAba('itens');
    // Projeto principal de um grupo: o card mostra os itens de TODOS os CNPJs (treinamentos de filiais ficam de fora: são do grupo).
    const G = HP.componentes.grupoUi && HP.componentes.grupoUi.grupoDoPrincipal(ctx);
    if (G) {
      const card = esq.querySelector('#an-ver-itens').closest('.hp-card');
      card.querySelector('h3').firstChild.textContent = 'Itens do grupo ';
      HP.componentes.grupoUi.dados(ctx).then((dg) => {
        if (HP.ctx !== ctx || !card.isConnected) return;
        const rotulo = HP.componentes.grupoUi.rotuloUnidade;
        const lin = dg.unidades.flatMap((un) => un.itens.filter((i) => !i.cobertoPeloGrupo).map((i) => {
          const rot = FASE_ITEM[i.fase] || i.fase;
          return '<tr><td>' + esc(i.produto + (i.planoSugerido ? ' — ' + i.planoSugerido : '')) + '</td><td><span class="selo azul" title="' + esc(un.cliente) + '">' + esc(rotulo(un, false)) + '</span></td>'
            + '<td><span class="selo ' + (faseCor[i.fase] || '') + '">' + esc(rot) + '</span></td></tr>';
        })).join('');
        const tab = card.querySelector('table.hp-tab, .hp-vazio');
        const html = lin ? '<table class="hp-tab"><thead><tr><th>Item</th><th>CNPJ</th><th>Situação</th></tr></thead><tbody>' + lin + '</tbody></table>' : '<div class="hp-vazio">O grupo ainda não tem itens.</div>';
        if (tab) tab.outerHTML = html; else card.insertAdjacentHTML('beforeend', html);
      }).catch(() => {});
    }

    // ── Coluna direita: análises, próximas reuniões, comentários ─
    dir.insertAdjacentHTML('beforeend', '<div id="an-analises"></div>'
      + '<div class="hp-card"><h3>Próximas reuniões<button class="hp-link" type="button" style="margin-left:auto" id="an-ver-agenda">Agenda →</button></h3><div id="an-agenda"><div class="hp-dica">Carregando…</div></div></div>'
      + '<div class="hp-card"><h3>Comentários recentes <span class="dica">' + (G ? 'de todos os CNPJs do grupo' : 'sempre no projeto') + '</span><button class="hp-link" type="button" style="margin-left:auto" id="an-ver-conversa">Ver tudo →</button></h3><div id="an-coment"><div class="hp-dica">Carregando…</div></div></div>');
    dir.querySelector('#an-ver-agenda').onclick = () => ctx.irParaAba('agenda');
    dir.querySelector('#an-ver-conversa').onclick = () => ctx.irParaAba('conversa');
    if (HP.componentes.analisesResumo) {
      try { HP.componentes.analisesResumo(dir.querySelector('#an-analises'), ctx); } catch (e) { console.error(e); }
    }

    const idsGrupo = G ? new Set(G.unidades.map((x) => x.id)) : null;
    const unidadePorId = G ? new Map(G.unidades.map((x) => [x.id, x])) : null;
    const chipCnpj = (id) => { const un = unidadePorId && unidadePorId.get(id); return un ? ' <span class="selo azul" title="' + esc(un.cliente) + '">' + esc(HP.componentes.grupoUi.rotuloUnidade(un, false)) + '</span>' : ''; };
    const [reservas, comentarios] = await Promise.all([
      u.apiGet('listar-reservas').then((r) => r.reservas || []).catch(() => null),
      (G ? u.apiGet('grupo-hub', { op: 'comentarios', id: p.id }) : u.apiGet('listar-comentarios', { taskId: p.id })).then((r) => r.comentarios || []).catch(() => null),
    ]);
    if (HP.ctx !== ctx || !el.isConnected) return;

    const agora = Date.now();
    const prox = reservas ? reservas.filter((r) => (idsGrupo ? idsGrupo.has(r.projetoId) : r.projetoId === p.id) && r.status === 'agendado' && r.fim > agora).sort((a, b) => a.inicio - b.inicio).slice(0, 4) : null;
    dir.querySelector('#an-agenda').innerHTML = prox === null ? '<div class="hp-erro">Não foi possível ler a agenda.</div>'
      : prox.length ? '<ul class="hp-item-lista an-prox">' + prox.map((r) => '<li><span class="quando">' + u.dataHora(r.inicio) + '</span><span>' + esc(r.titulo)
        + (r.itemId && ctx.itens.find((i) => i.id === r.itemId) ? ' <span class="selo" title="Item do projeto">🧩 ' + esc(HP.componentes.agenda ? HP.componentes.agenda.nomeItem(ctx.itens.find((i) => i.id === r.itemId)) : 'Item') + '</span>' : '')
        + chipCnpj(r.projetoId) + (r.interna ? ' <span class="selo roxo">🏢 Interna</span>' : '') + (r.serie ? ' <span class="selo">🔁 Série</span>' : '') + '<br><span class="hp-dica">' + esc(r.ismNome || '') + '</span></span></li>').join('') + '</ul>'
        : '<div class="hp-vazio">Nenhuma reunião agendada.</div>';

    const recentes = comentarios ? comentarios.slice().sort((a, b) => Number(b.data) - Number(a.data)).slice(0, 4) : null;
    dir.querySelector('#an-coment').innerHTML = recentes === null ? '<div class="hp-erro">Não foi possível ler os comentários.</div>'
      : recentes.length ? recentes.map((c) => '<div class="an-coment"><div class="cab"><b>' + esc(c.autor || '—') + '</b> · ' + u.dataHoraCompleta(c.data) + (G && c.unidadeId ? chipCnpj(c.unidadeId) : '') + '</div><div class="txt">' + u.md(String(c.texto || '').replace(/^\[\[(PIN|DESTAQUE)\]\]/g, '').slice(0, 320)) + '</div></div>').join('')
        : '<div class="hp-vazio">Sem comentários ainda.</div>';
  }

  HP.registrarAba({ id: 'andamento', titulo: 'Andamento', icone: '📋', ordem: 10, render });
})();
