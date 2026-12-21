// Aba "Dados tributários" do projeto aberto. Só existe quando o servidor diz que o projeto precisa (projeto vindo do Moskit como
// "Cliente Novo" com Gestor ou Bime: ctx.projeto.precisaDadosTributarios, igual ao cartão da página antiga).
// O cliente preenche pelo formulário público (link abaixo); aqui o ISM confere e corrige. A senha do certificado chega do
// servidor vazia para quem só lê o projeto (gerente de outra carteira) e é cifrada ao gravar.
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc;

  const REGIMES = ['', 'Simples Nacional', 'Lucro Presumido', 'Lucro Real'];

  async function render(el, ctx) {
    const p = ctx.projeto;
    const t = p.dadosTributarios || {};
    const edita = ctx.podeEditar;
    const dis = edita ? '' : ' disabled';
    const campo = (rotulo, id, valor, extra) => '<div class="hp-campo"><label for="' + id + '">' + rotulo + '</label><input class="hp-in" id="' + id + '" autocomplete="off" value="' + esc(valor || '') + '"' + dis + (extra || '') + '></div>';

    el.innerHTML =
      (ctx.somenteLeitura ? '<div class="hp-aviso">👁️ <b>Somente visualização.</b> A senha do certificado digital só aparece para o gerente responsável pelo projeto.</div>' : '')
      + '<div class="hp-card"><h3>Dados tributários <span class="dica">usados para configurar a emissão fiscal antes da reunião de início</span></h3>'
      + (t.preenchidoEm
        ? '<div class="hp-aviso">✅ Preenchido pelo cliente em ' + u.dataHoraCompleta(t.preenchidoEm) + '.</div>'
        : '<div class="hp-aviso atencao">O cliente ainda não preencheu o formulário.'
          + (p.linkFormularioTributario ? ' <button class="hp-link" type="button" id="tb-link">🔗 Copiar link do formulário</button>' : '') + '</div>')
      + '<div class="hp-form2">'
      + '<div class="hp-campo"><label for="tb-regime">Regime tributário</label><select class="hp-sel" id="tb-regime"' + dis + '>'
      + REGIMES.map((v) => '<option value="' + esc(v) + '"' + (t.regimeTributario === v ? ' selected' : '') + '>' + (esc(v) || '—') + '</option>').join('') + '</select></div>'
      + campo('CST ICMS / CSOSN', 'tb-cst', t.cstIcmsCsosn)
      + campo('PIS e COFINS', 'tb-pis', t.pisCofins)
      + campo('CFOP de vendas', 'tb-cfop', t.cfopVendas)
      + campo('Nº da última NF emitida', 'tb-nf', t.numeroUltimaNf)
      + '<div class="hp-campo"><label for="tb-cert">Certificado digital</label><select class="hp-sel" id="tb-cert"' + dis + '>'
      + '<option value="nao"' + (!t.temCertificadoDigital ? ' selected' : '') + '>Não</option><option value="sim"' + (t.temCertificadoDigital ? ' selected' : '') + '>Sim</option></select></div>'
      + '</div>'
      + '<div class="hp-campo"><label for="tb-senha">Senha do certificado</label>'
      + '<div class="hp-linha"><input class="hp-in" type="password" id="tb-senha" autocomplete="new-password" style="flex:1" value="' + esc(t.senhaCertificado || '') + '"' + dis + (edita ? '' : ' placeholder="Visível só para o gerente do projeto"') + '>'
      + (edita ? '<button class="btn peq sec" type="button" id="tb-ver" title="Mostrar ou ocultar a senha">👁</button>' : '') + '</div>'
      + '<div class="hp-dica">Usada só para vincular o certificado ao sistema e fazer a parametrização fiscal. Não é compartilhada com terceiros.</div></div>'
      + (edita ? '<div class="hp-acoes"><button class="btn prim" type="button" id="tb-salvar">Salvar dados tributários</button><span class="hp-dica" id="tb-msg"></span></div>' : '')
      + '</div>';

    const $ = (id) => el.querySelector('#' + id);
    if ($('tb-link')) $('tb-link').onclick = async () => { const ok = await u.copiar(location.origin + p.linkFormularioTributario); u.toast(ok ? 'Link do formulário copiado.' : 'Não deu para copiar o link.', !ok); };
    if (!edita) return;
    $('tb-ver').onclick = () => { $('tb-senha').type = $('tb-senha').type === 'password' ? 'text' : 'password'; };
    el.querySelectorAll('input,select').forEach((c) => { c.addEventListener('input', () => { $('tb-msg').textContent = 'Há alterações não salvas.'; }); });
    $('tb-salvar').onclick = async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      // mesmo payload da página antiga: funde com o que já estava salvo (preenchidoEm e demais campos ficam)
      const novo = Object.assign({}, p.dadosTributarios || {}, {
        regimeTributario: $('tb-regime').value,
        cstIcmsCsosn: $('tb-cst').value.trim(),
        pisCofins: $('tb-pis').value.trim(),
        cfopVendas: $('tb-cfop').value.trim(),
        numeroUltimaNf: $('tb-nf').value.trim(),
        temCertificadoDigital: $('tb-cert').value === 'sim',
        senhaCertificado: $('tb-senha').value,
      });
      try { await HP.salvarProjeto({ dadosTributarios: novo }); u.toast('Dados tributários salvos.'); $('tb-msg').textContent = ''; }
      catch (e) { if (e.message !== 'sessao') u.toast(u.erro(e), true); }
      finally { b.disabled = false; }
    };
  }

  HP.registrarAba({
    id: 'tributarios', titulo: 'Dados tributários', icone: '📑', ordem: 70,
    visivel: (ctx) => !!(ctx.projeto && ctx.projeto.precisaDadosTributarios),
    badge: (ctx) => (ctx.projeto.dadosTributarios && ctx.projeto.dadosTributarios.preenchidoEm ? null : 'pendente'),
    render,
  });
})();
