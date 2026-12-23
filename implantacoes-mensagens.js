// Mensagens prontas da implantação (kickoff e cronograma): o ISM abre, revisa, e envia com 1 clique pelo uTalk
// (WhatsApp) ou copia. Não é disparo automático: sempre passa pelos olhos do ISM. O envio fica registrado no
// projeto (kickoff-hub op "mensagem") para o card mostrar "enviada em dd/mm".
// Oferece (para as outras abas): HubProjeto.componentes.mensagens.abrir(ctx, chave, extra) e .sugerida(ctx).
// Os textos seguem docs/fluxo-implantacao-interativo.html (M1 a M9), sem palavras com gênero.
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc, K = HP.const;

  const MODELOS = {
    boasvindas: {
      titulo: 'Boas-vindas e convite para o kickoff', grupo: 'Kickoff', exige: ['link_agenda'],
      texto: `Olá, {contato}! Aqui é {ism}, da Londrisoft. 😊
Vou acompanhar a implantação de {cliente} do começo ao fim.

Para começar, vamos fazer uma reunião rápida de {duracao}, para eu conhecer a operação de vocês e já montarmos juntos o cronograma.

Escolha o melhor horário por aqui: {link_agenda}
Se preferir, posso falar agora mesmo. É só me avisar!

Qualquer dúvida, pode responder esta mensagem.`,
    },
    lembrete1: {
      titulo: 'Lembrete do kickoff (1º dia útil)', grupo: 'Kickoff', exige: ['link_agenda'],
      texto: `Oi, {contato}! Passando só para lembrar do nosso primeiro encontro da implantação. Ele é rápido e já destrava todas as próximas etapas.
Quando puder, escolha um horário: {link_agenda}`,
    },
    lembrete3: {
      titulo: 'Segundo lembrete (3º dia útil)', grupo: 'Kickoff', exige: ['link_agenda'],
      texto: `Oi, {contato}! Ainda não conseguimos marcar nossa reunião inicial. Tem algum período que fica melhor para você, manhã ou tarde? Me diga e eu encaixo na minha agenda.
Se preferir escolher direto: {link_agenda}`,
    },
    faltou: {
      titulo: 'Cliente não compareceu ao kickoff', grupo: 'Kickoff', exige: ['link_agenda'],
      texto: `Oi, {contato}! Senti sua falta no nosso encontro de hoje{hora_prefixo}. Sem problema, acontece! Vamos remarcar? {link_agenda}`,
    },
    vespera: {
      titulo: 'Confirmação do kickoff (véspera)', grupo: 'Kickoff', exige: [],
      texto: `Oi, {contato}! Confirmando nosso encontro {quando_kickoff}.{meet_linha}
Se puder, já deixe à mão: quem será o responsável pela implantação aí na empresa e quem vai usar o sistema no dia a dia.`,
    },
    cronograma: {
      titulo: 'Envio do cronograma ao cliente', grupo: 'Cronograma', exige: ['link_cronograma'],
      texto: `Olá, {contato}! Conforme combinamos na nossa reunião{data_reuniao}, montei o cronograma da implantação de {cliente}.

Nele você vê os encontros, os temas de cada treinamento e quem participa de cada um: {link_cronograma}

Se alguma data não servir, é só ajustar por lá. Se quiser mudar algo (incluir um assunto, trocar o foco de um treinamento), use o botão "Preciso de um ajuste".
{pedido_dados}`,
    },
    tributacao: {
      titulo: 'Cobrança de tributação e certificado', grupo: 'Cronograma', exige: [],
      texto: `Oi, {contato}! Para eu configurar a emissão de notas antes do nosso treinamento{treinamento_txt}, ainda preciso de:
• dados tributários
• certificado digital (arquivo) e a senha dele

Pode mandar por aqui{formulario_txt}.
Sem isso não consigo deixar tudo pronto a tempo, e aí precisaríamos remarcar o treinamento.`,
    },
    ajuste: {
      titulo: 'Cronograma atualizado após pedido de ajuste', grupo: 'Cronograma', exige: ['link_cronograma'],
      texto: `Oi, {contato}! Atualizei o cronograma com o que você pediu. Dá uma olhada: {link_cronograma}
Se estiver tudo certo, é só clicar em "Confirmar cronograma".`,
    },
    confirmado: {
      titulo: 'Agradecimento pela confirmação do cronograma', grupo: 'Cronograma', exige: [],
      texto: `Que ótimo, {contato}! Cronograma confirmado. 🙌
{proximo_encontro}Qualquer dúvida até lá, pode falar comigo por aqui mesmo.`,
    },
  };

  const primeiro = (s) => String(s || '').trim().split(/\s+/)[0] || '';
  /** "Cliente Novo - X" / "Migração Nuvem - X" -> "X" (o nome interno do projeto não vai para o cliente). */
  const nomeCliente = (s) => { const b = String(s || '').trim(); return b.replace(/^(cliente novo|migra[çc][ãa]o[^-–—:]*)\s*[-–—:]\s*/i, '').trim() || b; };
  const dd = (ms) => new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
  const hh = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  const durTxt = (min) => (min >= 60 ? Math.floor(min / 60) + 'h' + (min % 60 ? String(min % 60).padStart(2, '0') : '') : min + ' minutos');

  function contatos(p) {
    const l = [];
    if (p.telefone) l.push({ tel: p.telefone, rot: (p.nomeContato || 'Contato principal') + ' — ' + p.telefone, nome: p.nomeContato || '' });
    (p.contatosAdicionais || []).forEach((c) => { if (c.telefone) l.push({ tel: c.telefone, rot: (c.nome || 'Contato') + ' — ' + c.telefone, nome: c.nome || '' }); });
    return l;
  }

  function linkAgendaDoIsm(p) {
    const ismId = (p.ismIds || [])[0];
    return K.LINK_AGENDA_ISM[ismId] || (ismId ? '' : K.LINK_AGENDA_ISM[48933858]) || '';
  }

  /** Valores dos marcadores {…} do projeto aberto (o que não for conhecido fica vazio e o modal avisa). */
  function variaveis(ctx, extra) {
    const p = ctx.projeto, card = ctx.card, ck = card && card.kickoff;
    const ismNome = (card && card.ism && card.ism[0]) || (p.ism && p.ism[0]) || '';
    const v = {
      cliente: nomeCliente(p.clienteNome || (card && card.cliente) || ''),
      contato: primeiro(extra.contatoNome || p.nomeContato),
      ism: ismNome,
      duracao: durTxt(45),
      link_agenda: linkAgendaDoIsm(p),
      link_cronograma: extra.linkCronograma || '',
      link_tributario: extra.linkTributario || '',
    };
    // textos compostos (só aparecem quando há dado para eles)
    v.hora_prefixo = extra.horaKickoff ? ' às ' + hh(extra.horaKickoff) : '';
    v.quando_kickoff = extra.horaKickoff ? (new Date(extra.horaKickoff).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) === new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) ? 'amanhã' : 'no dia ' + dd(extra.horaKickoff)) + ', às ' + hh(extra.horaKickoff) : '{quando_kickoff}';
    v.meet_linha = extra.meet ? ' Link da reunião: ' + extra.meet : '';
    v.data_reuniao = (ck && ck.realizadoEm) || extra.dataReuniao ? ' de ' + dd((ck && ck.realizadoEm) || extra.dataReuniao) : '';
    v.pedido_dados = extra.dataLimite
      ? '\nPara começarmos as configurações, preciso que você me envie até ' + dd(new Date(extra.dataLimite + 'T12:00:00-03:00').getTime()) + ': os dados tributários e o certificado digital com a senha. ' + (v.link_tributario ? 'Pode ser pelo formulário (' + v.link_tributario + ') ou aqui mesmo pelo WhatsApp.' : 'Pode enviar aqui mesmo pelo WhatsApp.')
      : '';
    v.treinamento_txt = extra.treinamento ? ' de ' + extra.treinamento.titulo + (extra.treinamento.inicio ? ', em ' + dd(extra.treinamento.inicio) : '') : '';
    v.formulario_txt = v.link_tributario ? ' ou pelo formulário: ' + v.link_tributario : '';
    v.proximo_encontro = extra.proximoEncontro ? 'Nosso próximo encontro é em ' + dd(extra.proximoEncontro) + ' às ' + hh(extra.proximoEncontro) + '. ' : '';
    return v;
  }

  function preencher(modelo, v) {
    let t = modelo.texto;
    if (!v.contato) t = t.replace(/, \{contato\}/g, '').replace(/\{contato\}/g, '');
    t = t.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
    return t.replace(/\n{3,}/g, '\n\n').trim();
  }

  /** Qual mensagem do kickoff faz sentido agora (ou null). Olha o que já foi enviado (kickoff.mensagens). */
  function sugerida(ctx) {
    const k = ctx.projeto.kickoff, ck = ctx.card && ctx.card.kickoff;
    if (!k || !ck) return null;
    const enviadas = new Set((k.mensagens || []).map((m) => m.chave));
    if (ck.etapa === 'agendado') return enviadas.has('vespera') ? null : 'vespera';
    if (ck.etapa !== 'a_agendar') return null;
    if (ck.faltou) return 'faltou';
    if (!enviadas.has('boasvindas')) return 'boasvindas';
    if (!enviadas.has('lembrete1')) return 'lembrete1';
    if (!enviadas.has('lembrete3')) return 'lembrete3';
    return null;
  }

  /**
   * Abre o modal da mensagem pronta. `extra` leva dados que só quem chama conhece (link do cronograma, treinamento…).
   * `aoEnviar` roda depois do envio pelo WhatsApp (para a aba que chamou atualizar a tela).
   */
  function abrir(ctx, chave, extra = {}) {
    const modelo = MODELOS[chave];
    if (!modelo) return;
    const p = ctx.projeto, lista = contatos(p);
    const podeEnviar = ctx.podeEditar && lista.length > 0;
    let contatoSel = lista[0] || { tel: '', nome: '' };
    const v = () => variaveis(ctx, { ...extra, contatoNome: contatoSel.nome });
    const pendentes = (t) => [...new Set((t.match(/\{(\w+)\}/g) || []))];
    const faltas = modelo.exige.filter((k) => !v()[k]);
    const m = HP.modal({
      titulo: '💬 ' + modelo.titulo, largura: 600,
      corpo: (lista.length > 1 ? '<label class="hp-dica">Enviar para<select id="ms-contato" class="hp-sel" style="margin:4px 0 8px;width:100%">' + lista.map((c, i) => '<option value="' + i + '">' + esc(c.rot) + '</option>').join('') + '</select></label>' : '')
        + (!lista.length ? '<div class="hp-aviso">Este projeto não tem telefone de contato. Copie a mensagem e envie por onde preferir.</div>' : '')
        + (faltas.length ? '<div class="hp-aviso">Falta preencher: <b>' + esc(faltas.join(', ')) + '</b>. ' + (faltas.includes('link_agenda') ? 'Não há link de agendamento cadastrado para este ISM. ' : '') + 'Complete no texto antes de enviar.</div>' : '')
        + '<textarea id="ms-txt" class="hp-input" style="width:100%;min-height:230px;font:inherit;font-size:13px;line-height:1.45;padding:10px"></textarea>'
        + '<div class="hp-dica" id="ms-av" style="margin-top:6px"></div>'
        + '<div class="hp-dica" style="margin-top:4px">Revise e ajuste o tom antes de enviar. O envio fica registrado no projeto.</div>',
      botoes: [
        { texto: 'Copiar texto', aoClicar: async () => { const ok = await u.copiar(m.el.querySelector('#ms-txt').value); u.toast(ok ? 'Texto copiado.' : 'Não deu para copiar.', !ok); } },
        ...(podeEnviar ? [{ texto: '📲 Enviar pelo WhatsApp', classe: 'prim', aoClicar: enviar }] : []),
      ],
    });
    const txt = m.el.querySelector('#ms-txt'), av = m.el.querySelector('#ms-av');
    const montar = () => { txt.value = preencher(modelo, v()); atualizarAviso(); };
    const atualizarAviso = () => {
      const pend = pendentes(txt.value);
      av.innerHTML = pend.length ? '<span style="color:#B45309">⚠️ Ainda há trechos para completar: ' + esc(pend.join(' ')) + '</span>' : '';
    };
    txt.addEventListener('input', atualizarAviso);
    const sel = m.el.querySelector('#ms-contato');
    if (sel) sel.onchange = () => { contatoSel = lista[Number(sel.value)]; montar(); };
    montar();

    async function enviar({ botao }) {
      const texto = txt.value.trim();
      if (!texto) return;
      const pend = pendentes(texto);
      if (pend.length && !u.confirmar('A mensagem ainda tem trechos para completar (' + pend.join(' ') + '). Enviar mesmo assim?')) return;
      if (!u.confirmar('Enviar esta mensagem agora pelo WhatsApp (uTalk) para ' + (contatoSel.nome || contatoSel.tel) + '?')) return;
      botao.disabled = true; const orig = botao.textContent; botao.textContent = 'Enviando…';
      try {
        const x = await u.apiPost('iniciar-conversa-umbler', { id: p.id, mensagem: texto, telefone: contatoSel.tel });
        if (!x.mensagemEnviada) { u.toast(x.mensagemErro || 'A mensagem não foi enviada.', true); botao.disabled = false; botao.textContent = orig; return; }
        try { const r = await u.apiPost('kickoff-hub', { id: p.id, op: 'mensagem', chave }); if (p.kickoff) p.kickoff = r.kickoff; } catch (_) { /* projeto fora do processo de kickoff: só não registra */ }
        u.toast('Mensagem enviada pelo WhatsApp.');
        m.fechar();
        if (extra.aoEnviar) extra.aoEnviar(chave);
        else await HP.recarregar({ aba: true });
      } catch (e) { u.toast(u.erro(e), true); botao.disabled = false; botao.textContent = orig; }
    }
  }

  HP.componentes.mensagens = { MODELOS, abrir, sugerida, preencher, nomeCliente };
})();
