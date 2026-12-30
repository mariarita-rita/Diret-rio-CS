// Feriados e recessos da empresa — janela da Gestão no CS Hub (Implantações).
// Os dias cadastrados aqui não contam como dia útil: prazos de SLA, cronogramas, "próximo dia útil" do planejador.
// Usa do implantacoes.html: session, esc, toast, apiGet, apiPost e HP.modal (implantacoes-projeto.js).
(function () {
  'use strict';
  var m = null;

  var dataBr = function (iso) { return iso.split('-').reverse().join('/'); };
  var diaSemana = function (iso) { return ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][new Date(iso + 'T12:00:00Z').getUTCDay()]; };

  function periodoTxt(f) {
    return f.de === f.ate
      ? diaSemana(f.de) + ', ' + dataBr(f.de)
      : diaSemana(f.de) + ' ' + dataBr(f.de) + ' a ' + diaSemana(f.ate) + ' ' + dataBr(f.ate) + ' (' + f.dias + ' dias)';
  }

  function lista(feriados) {
    if (!feriados.length) return '<p style="color:var(--muted);margin:6px 0">Nenhum feriado ou recesso cadastrado.</p>';
    return '<div style="display:flex;flex-direction:column;gap:6px;max-height:280px;overflow:auto">' + feriados.map(function (f) {
      return '<div style="display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border);border-radius:8px">'
        + '<div style="flex:1"><b>' + esc(f.descricao) + '</b><div style="font-size:12px;color:var(--muted)">' + esc(periodoTxt(f)) + (f.por ? ' · cadastrado por ' + esc(f.por) : '') + '</div></div>'
        + '<button type="button" class="btn peq" data-excluir="' + esc(f.id) + '" title="Excluir este feriado" style="color:var(--red)">Excluir</button></div>';
    }).join('') + '</div>';
  }

  async function desenhar() {
    var corpo = m.el.querySelector('.fe-corpo');
    var r;
    try { r = await apiGet('feriados'); } catch (e) { corpo.innerHTML = '<p style="color:var(--red)">Não consegui carregar os feriados: ' + esc(e.message || 'erro') + '</p>'; return; }
    corpo.innerHTML = lista(r.feriados || []);
    corpo.querySelectorAll('[data-excluir]').forEach(function (b) {
      b.onclick = async function () {
        if (!confirm('Excluir este feriado? Os prazos voltam a contar esse dia.')) return;
        b.disabled = true;
        try { await apiPost('excluir-feriado', { id: b.dataset.excluir }); toast('Feriado excluído.'); window.CalendarioEmpresa && CalendarioEmpresa.carregar(true); await desenhar(); }
        catch (e) { toast(e.message || 'Erro ao excluir.', true); b.disabled = false; }
      };
    });
  }

  async function adicionar() {
    var de = m.el.querySelector('#fe-de').value, ate = m.el.querySelector('#fe-ate').value || de, nome = m.el.querySelector('#fe-nome').value.trim();
    if (!de) { toast('Escolha a data do feriado (ou o primeiro dia do recesso).', true); return; }
    if (nome.length < 3) { toast('Dê um nome ao feriado ou recesso.', true); return; }
    var b = m.el.querySelector('#fe-add'); b.disabled = true;
    try {
      await apiPost('salvar-feriado', { de: de, ate: ate, descricao: nome });
      toast('Feriado cadastrado.');
      m.el.querySelector('#fe-de').value = ''; m.el.querySelector('#fe-ate').value = ''; m.el.querySelector('#fe-nome').value = '';
      window.CalendarioEmpresa && CalendarioEmpresa.carregar(true);
      await desenhar();
    } catch (e) { toast(e.message || 'Erro ao salvar.', true); }
    b.disabled = false;
  }

  function abrir() {
    if (!session || session.nivel !== 'gestao') return;
    m = HP.modal({
      titulo: '📅 Feriados e recessos',
      largura: 620,
      corpo: '<p style="margin:0 0 10px;color:var(--muted);font-size:13px">Dias em que a empresa não tem expediente. Eles não contam como dia útil nos prazos de SLA, nos cronogramas nem no "próximo dia útil" do planejador. Sábados e domingos já são tratados automaticamente.</p>'
        + '<div class="fe-corpo"><p style="color:var(--muted)">Carregando…</p></div>'
        + '<h4 style="margin:16px 0 6px">Cadastrar</h4>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">'
        + '<label style="font-size:12px">De<br><input type="date" id="fe-de" style="min-height:34px"></label>'
        + '<label style="font-size:12px">Até <span style="color:var(--muted)">(opcional)</span><br><input type="date" id="fe-ate" style="min-height:34px"></label>'
        + '<label style="font-size:12px;flex:1;min-width:180px">Nome<br><input type="text" id="fe-nome" maxlength="100" placeholder="Ex.: Recesso de fim de ano" style="width:100%;min-height:34px"></label>'
        + '<button type="button" class="btn" id="fe-add">Cadastrar</button></div>'
        + '<p style="margin:8px 0 0;font-size:12px;color:var(--muted)">Para um recesso de vários dias, preencha "De" e "Até". A mudança vale na hora para você e em até 15 minutos para as demais pessoas.</p>',
      botoes: [{ texto: 'Fechar', classe: 'sec', aoClicar: function (x) { x.fechar(); } }],
    });
    m.el.querySelector('#fe-add').onclick = adicionar;
    desenhar();
  }

  window.abrirFeriados = abrir;
  window.feriadosIniciar = function () {
    var b = document.getElementById('btn-feriados');
    if (b) b.hidden = !(typeof session !== 'undefined' && session && session.nivel === 'gestao');
  };
})();
