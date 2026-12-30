// Aba "Finalização" do projeto aberto: relatório de finalização (resumo, risco, satisfação, causa da demora) e os fatos
// objetivos (dias, não comparecimentos, reagendamentos). Mesma regra da página antiga:
//  - o relatório é gerado sozinho pela rotina diária (07h) depois que o projeto é finalizado;
//  - só a GESTÃO gera sob demanda (IA) e edita; ISM e gerente de contas só leem;
//  - gerar exige todos os itens do projeto entregues ou cancelados.
// A IA nunca marca o alerta de churn sozinha: ela sugere, a Gestão decide ("Marcar nos Alertas").
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc, K = HP.const;
  const CHURN_ID = (K.ALERTAS_OPCOES.find((a) => a.nome === 'Risco de Churn') || {}).id;

  u.css('finalizacao', `
.fn-stats{display:flex;gap:16px;flex-wrap:wrap;margin:4px 0 14px;font-size:12px;font-weight:600}
.fn-churn{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 14px;padding:9px 12px;border-radius:8px;background:var(--red-bg);color:var(--red);font-size:12.5px;font-weight:600}
.fn-leitura{white-space:pre-wrap;font-size:12.5px;line-height:1.5}
`);

  const RISCO = { baixo: ['verde', 'Baixo'], medio: ['amarelo', 'Médio'], alto: ['vermelho', 'Alto'] };
  const SATISFACAO = { positiva: ['verde', 'Positiva'], neutra: ['', 'Neutra'], negativa: ['vermelho', 'Negativa'], indeterminada: ['', 'Indeterminada'] };
  const selo = (mapa, v) => (mapa[v] ? '<span class="selo ' + mapa[v][0] + '">' + mapa[v][1] + '</span>' : '<span class="hp-dica">—</span>');

  // Agente concluído = entregue (id em projeto.concluidos) ou cancelado; "validado" é só o alinhamento da ideia.
  const itemConcluido = (i, entregues) => (i.tipo === 'solucao'
    ? K.FASES_FINAIS.includes(i.fase || 'nao_iniciado')
    : (entregues.includes(i.id) || (i.validacao || {}).status === 'cancelado'));

  function estatisticas(f) {
    if (!f || f.diasEmAberto === null || f.diasEmAberto === undefined) return '';
    return '<div class="fn-stats">'
      + '<span>⏱️ ' + u.plural(f.diasEmAberto, 'dia', 'dias') + ' de projeto</span>'
      + '<span>🚫 ' + (f.naoComparecimentos || 0) + ' não comparecimento(s) do cliente</span>'
      + '<span>🔁 ' + (f.reagendamentos || 0) + ' reagendamento(s) (' + (f.reagendamentosLondrisoft || 0) + ' por nós, ' + (f.reagendamentosCliente || 0) + ' pelo cliente)</span></div>';
  }

  async function render(el, ctx) {
    const p = ctx.projeto;
    const gestao = ctx.ehGestao;
    let fin = p.finalizacao || {};          // o que está salvo (ou o rascunho gerado agora, antes de salvar)
    let churnSugerido = false;              // sugestão da última geração desta sessão
    let rascunho = false;                   // gerado agora e ainda não salvo
    const todosConcluidos = ctx.itens.length > 0 && ctx.itens.every((i) => itemConcluido(i, Array.isArray(ctx.projeto.concluidos) ? ctx.projeto.concluidos : []));

    function desenhar() {
      const temRelatorio = !!(fin.resumoGeral || fin.geradoEm); // recalcula a cada desenho: o rascunho gerado agora também conta
      const jaChurn = CHURN_ID && (p.alertasIds || []).includes(CHURN_ID);
      let corpo;
      if (gestao) {
        corpo = '<div class="hp-acoes"><button class="btn peq prim" type="button" id="fn-gerar"' + (todosConcluidos ? '' : ' disabled title="Só disponível quando todos os itens do projeto estiverem entregues ou cancelados."') + '>🤖 Gerar relatório de finalização</button>'
          + (fin.geradoEm ? '<span class="hp-dica">Último relatório em ' + u.dataHoraCompleta(fin.geradoEm) + '</span>' : '') + '</div>'
          + (!todosConcluidos ? '<div class="hp-dica" style="margin-top:6px">Ainda há itens em andamento neste projeto. A geração libera quando todos estiverem entregues ou cancelados.</div>' : '')
          + '<div style="margin-top:14px">' + estatisticas(fin) + '</div>'
          + (churnSugerido && !jaChurn ? '<div class="fn-churn">🚨 A IA identificou sinal de risco de churn neste histórico. <button class="btn peq" type="button" id="fn-churn">Marcar nos Alertas</button></div>' : '')
          + (temRelatorio ? formulario() : '<div class="hp-vazio">Ainda não há relatório. A rotina das 07h gera sozinha depois que o projeto é finalizado, ou você pode gerar agora quando todos os itens estiverem concluídos.</div>');
      } else if (temRelatorio) {
        corpo = estatisticas(fin)
          + '<div class="hp-form2"><div class="hp-campo"><label>Risco percebido</label><div>' + selo(RISCO, fin.riscoPercebido) + '</div></div>'
          + '<div class="hp-campo"><label>Satisfação percebida</label><div>' + selo(SATISFACAO, fin.satisfacaoPercebida) + '</div></div></div>'
          + '<div class="hp-campo"><label>Resumo geral</label><div class="fn-leitura">' + esc(fin.resumoGeral || '—') + '</div></div>'
          + '<div class="hp-campo"><label>Causa da demora</label><div class="fn-leitura">' + esc(fin.causaDaDemora || '—') + '</div></div>'
          + '<div class="hp-dica">Gerado em ' + u.dataHoraCompleta(fin.geradoEm) + '. Só a Gestão edita este relatório.</div>';
      } else {
        corpo = '<div class="hp-vazio">O relatório de finalização ainda não foi gerado. Ele é criado automaticamente (rotina diária das 07h) depois que o projeto é finalizado, e revisado pela Gestão.</div>';
      }
      el.innerHTML = '<div class="hp-card"><h3>Finalização do projeto' + (gestao ? ' <span class="dica">gerado por IA a partir dos comentários do projeto; revise antes de salvar</span>' : '') + '</h3>'
        + (p.dataFimReal ? '<div class="hp-dica" style="margin-bottom:10px">Projeto finalizado em ' + u.dataBr(p.dataFimReal) + '.</div>' : '')
        + corpo + '</div>';
      ligar();
    }

    function formulario() {
      const op = (lista, atual, rot) => lista.map((v) => '<option value="' + v + '"' + ((atual || '') === v ? ' selected' : '') + '>' + (v ? rot[v] : '—') + '</option>').join('');
      return '<div class="hp-campo"><label for="fn-resumo">Resumo geral</label><textarea class="hp-ta" id="fn-resumo" rows="4" maxlength="2000">' + esc(fin.resumoGeral || '') + '</textarea></div>'
        + '<div class="hp-form2"><div class="hp-campo"><label for="fn-risco">Risco percebido</label><select class="hp-sel" id="fn-risco">'
        + op(['', 'baixo', 'medio', 'alto'], fin.riscoPercebido, { baixo: 'Baixo', medio: 'Médio', alto: 'Alto' }) + '</select></div>'
        + '<div class="hp-campo"><label for="fn-sat">Satisfação percebida</label><select class="hp-sel" id="fn-sat">'
        + op(['', 'positiva', 'neutra', 'negativa', 'indeterminada'], fin.satisfacaoPercebida, { positiva: 'Positiva', neutra: 'Neutra', negativa: 'Negativa', indeterminada: 'Indeterminada' }) + '</select></div></div>'
        + '<div class="hp-campo"><label for="fn-causa">Causa da demora (se houver)</label><input class="hp-in" id="fn-causa" maxlength="500" value="' + esc(fin.causaDaDemora || '') + '"></div>'
        + '<div class="hp-acoes"><button class="btn prim" type="button" id="fn-salvar">Salvar</button><span class="hp-dica" id="fn-msg">' + (rascunho ? 'Rascunho ainda não salvo.' : '') + '</span></div>';
    }

    /** Guarda o que está digitado antes de redesenhar (senão marcar o alerta apagaria a edição ainda não salva). */
    function guardarDigitado() {
      const campo = (id) => el.querySelector('#' + id);
      if (!campo('fn-resumo')) return;
      fin = Object.assign({}, fin, { resumoGeral: campo('fn-resumo').value, riscoPercebido: campo('fn-risco').value, satisfacaoPercebida: campo('fn-sat').value, causaDaDemora: campo('fn-causa').value });
      if (campo('fn-msg').textContent) rascunho = true;
    }

    function ligar() {
      const $ = (id) => el.querySelector('#' + id);
      if (!gestao) return;
      $('fn-gerar').onclick = async (ev) => {
        const b = ev.currentTarget, rotulo = b.textContent; b.disabled = true; b.textContent = 'Gerando…';
        try {
          const r = await u.apiIa('gerar-relatorio-finalizacao', { id: ctx.id });
          // rascunho: ainda não está salvo; a Gestão revisa e clica em Salvar (mantém geradoEm antigo até lá)
          fin = Object.assign({}, fin, {
            resumoGeral: r.resumoGeral || '', riscoPercebido: r.riscoPercebido || '', satisfacaoPercebida: r.satisfacaoPercebida || '', causaDaDemora: r.causaDaDemora || '',
            diasEmAberto: r.diasEmAberto, naoComparecimentos: r.naoComparecimentos, reagendamentos: r.reagendamentos,
            reagendamentosLondrisoft: r.reagendamentosLondrisoft, reagendamentosCliente: r.reagendamentosCliente,
          });
          churnSugerido = !!r.riscoChurn;
          rascunho = true;
          desenhar();
          u.toast('Rascunho gerado a partir de ' + r.resumosConsiderados + ' comentário(s) do histórico do projeto. Revise antes de salvar.');
        } catch (e) {
          if (e.message !== 'sessao') u.toast(u.erro(e), true);
          b.disabled = false; b.textContent = rotulo;
        }
      };
      if ($('fn-churn')) $('fn-churn').onclick = async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        const atuais = (p.alertasIds || []).slice();
        if (CHURN_ID && !atuais.includes(CHURN_ID)) atuais.push(CHURN_ID);
        try { await HP.salvarProjeto({ alertas: atuais }); p.alertasIds = atuais; u.toast('Alerta de risco de churn marcado.'); churnSugerido = false; guardarDigitado(); desenhar(); }
        catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); b.disabled = false; }
      };
      if ($('fn-salvar')) {
        el.querySelectorAll('textarea,input,select').forEach((c) => c.addEventListener('input', () => { $('fn-msg').textContent = 'Há alterações não salvas.'; }));
        $('fn-salvar').onclick = async (ev) => {
          const b = ev.currentTarget; b.disabled = true;
          // mesmo payload da página antiga; os fatos objetivos vêm da última geração (ou do que já estava salvo)
          const novo = {
            resumoGeral: $('fn-resumo').value.trim(), riscoPercebido: $('fn-risco').value, satisfacaoPercebida: $('fn-sat').value,
            causaDaDemora: $('fn-causa').value.trim(), geradoEm: Date.now(),
            diasEmAberto: fin.diasEmAberto != null ? fin.diasEmAberto : null,
            naoComparecimentos: fin.naoComparecimentos || 0, reagendamentos: fin.reagendamentos || 0,
            reagendamentosLondrisoft: fin.reagendamentosLondrisoft || 0, reagendamentosCliente: fin.reagendamentosCliente || 0,
          };
          try { await HP.salvarProjeto({ finalizacao: novo }); fin = novo; rascunho = false; u.toast('Finalização salva.'); desenhar(); }
          catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); b.disabled = false; }
        };
      }
    }

    desenhar();
  }

  HP.registrarAba({ id: 'finalizacao', titulo: 'Finalização', icone: '🏁', ordem: 80, render });
})();
