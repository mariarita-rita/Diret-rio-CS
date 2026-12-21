// Aba "Situação do cliente" do projeto aberto: produtos contratados, boletos e cadastro do cliente, lidos ao vivo do
// LondriConnect pelo servidor (situacao-implantacao). Mesmo desenho do Cancelamentos/Acompanhamento. O ISM também vê
// boletos e inadimplência. Os contatos vêm do próprio projeto (ctx.projeto), não do LondriConnect.
(function () {
  'use strict';
  const HP = window.HubProjeto, u = HP.u, esc = u.esc;

  u.css('situacao', `
.si-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}
.si-tile{background:#fff;border:1px solid var(--border);border-radius:10px;padding:10px 12px}
.si-tile small{display:block;color:var(--muted);font-size:10.5px;margin-bottom:3px}
.si-tile b{font-size:18px;color:var(--strong)}
.si-tile.ruim{border-color:#FCA5A5;background:var(--red-bg)}.si-tile.ruim b{color:var(--red)}
.si-topo{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.si-num{text-align:right;white-space:nowrap}
.si-tab td.si-num,.si-tab th.si-num{text-align:right}
@media(max-width:1000px){.si-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
`);

  const SELO_BOLETO = { Pago: ['verde', 'pago'], Vencido: ['vermelho', 'vencido'], 'A vencer': ['azul', 'a vencer'], Cancelado: ['', 'cancelado'] };
  const seloBoleto = (s) => { const [cls, txt] = SELO_BOLETO[s] || ['', esc(s)]; return '<span class="selo ' + cls + '">' + txt + '</span>'; };
  const dataDoIso = (iso) => u.dataBr(Date.parse(iso + 'T12:00:00-03:00'));

  function tempoDeCasa(ms) {
    const meses = Math.max(0, Math.floor((Date.now() - ms) / (30.4375 * 86400000)));
    const a = Math.floor(meses / 12), m = meses % 12;
    if (!a) return u.plural(m, 'mês', 'meses');
    return u.plural(a, 'ano', 'anos') + (m ? ' e ' + u.plural(m, 'mês', 'meses') : '');
  }

  async function render(el, ctx) {
    const p = ctx.projeto;
    let versao = 0; // descarta resposta de uma consulta antiga quando a pessoa clica em Atualizar duas vezes

    async function carregar() {
      const minha = ++versao;
      el.innerHTML = '<div class="hp-carregando">Consultando o LondriConnect…</div>';
      let d = null, falha = '';
      try { d = await u.apiGet('situacao-implantacao', { id: ctx.id }); }
      catch (e) { if (e && e.message === 'sessao') return; falha = u.erro(e); }
      if (minha !== versao || !el.isConnected) return;
      desenhar(d, falha);
    }

    function topo(d) {
      return '<div class="si-topo"><button class="btn peq sec" type="button" id="si-atualizar">↻ Atualizar dados do LondriConnect</button>'
        + '<span class="hp-dica">' + (d && d.atualizadoEm ? 'Consultado em ' + u.dataHoraCompleta(d.atualizadoEm) : '') + '</span></div>';
    }
    const ligar = () => { const b = el.querySelector('#si-atualizar'); if (b) b.onclick = carregar; };

    function desenhar(d, falha) {
      if (falha) { el.innerHTML = topo(null) + '<div class="hp-erro">' + esc(falha) + '</div>'; ligar(); return; }
      if (!d.encontrado) { el.innerHTML = topo(null) + '<div class="hp-aviso atencao">' + esc(d.motivo || 'Cliente não encontrado no LondriConnect.') + '</div>'; ligar(); return; }

      const abertos = d.boletos.filter((b) => b.situacao === 'Vencido' || b.situacao === 'A vencer');
      const vencidos = d.boletos.filter((b) => b.situacao === 'Vencido');
      const maiorAtraso = vencidos.reduce((m, b) => Math.max(m, b.diasAtraso), 0);
      const somaItens = d.itens.reduce((s, i) => s + i.valor, 0);
      const cad = d.cadastro || {};
      const nucleoDifere = cad.idNucleo && p.idNucleo && String(cad.idNucleo) !== String(p.idNucleo).trim();
      const contatos = [];
      if (p.nomeContato || p.email || p.telefone) contatos.push({ nome: p.nomeContato, cargo: 'Contato principal', email: p.email, fone: p.telefone });
      (p.contatosAdicionais || []).forEach((c) => contatos.push({ nome: c.nome, cargo: 'Outro contato', fone: c.telefone }));

      el.innerHTML = topo(d)
        + (vencidos.length ? '<div class="hp-aviso atencao">⚠️ <b>Inadimplência:</b> ' + u.plural(vencidos.length, 'boleto vencido', 'boletos vencidos') + ' (' + u.reais(vencidos.reduce((s, b) => s + b.valor, 0)) + '), o mais antigo há ' + u.plural(maiorAtraso, 'dia', 'dias') + '. Vale conferir com o gerente de contas antes de contatar o cliente.</div>' : '')
        + '<div class="si-tiles">'
        + '<div class="si-tile"><small>Cliente desde</small><b>' + (d.clienteDesde ? esc(tempoDeCasa(d.clienteDesde)) : '—') + '</b></div>'
        + '<div class="si-tile"><small>Situação no cadastro</small><b>' + esc(d.status || '—') + '</b></div>'
        + '<div class="si-tile ' + (vencidos.length ? 'ruim' : '') + '"><small>Boletos em atraso</small><b>' + vencidos.length + '</b></div>'
        + '<div class="si-tile ' + (maiorAtraso ? 'ruim' : '') + '"><small>Maior atraso</small><b>' + (maiorAtraso ? u.plural(maiorAtraso, 'dia', 'dias') : '—') + '</b></div></div>'
        + '<div class="hp-grid2"><div>'
        + '<div class="hp-card"><h3>Boletos <span class="dica">últimos 12</span></h3>'
        + (d.boletos.length
          ? '<table class="hp-tab si-tab"><thead><tr><th>Vencimento</th><th class="si-num">Valor</th><th>Situação</th><th class="si-num">Atraso</th></tr></thead><tbody>'
            + d.boletos.map((b) => '<tr><td>' + dataDoIso(b.vencimento) + '</td><td class="si-num">' + u.reais(b.valor) + '</td><td>' + seloBoleto(b.situacao) + '</td><td class="si-num">' + (b.diasAtraso ? u.plural(b.diasAtraso, 'dia', 'dias') : '—') + '</td></tr>').join('') + '</tbody></table>'
          : '<div class="hp-vazio">Nenhum boleto encontrado.</div>')
        + '</div>'
        + '<div class="hp-card"><h3>Produtos contratados <span class="dica">' + (d.contrato ? 'contrato ' + u.dataBr(d.contrato.inicio) + ' até ' + u.dataBr(d.contrato.fim) : 'contrato vigente não encontrado') + '</span></h3>'
        + (d.itens.length
          ? '<table class="hp-tab si-tab"><thead><tr><th>Produto / plano</th><th class="si-num">Valor</th></tr></thead><tbody>'
            + d.itens.map((i) => '<tr><td>' + esc(i.nome) + '</td><td class="si-num">' + u.reais(i.valor) + '</td></tr>').join('')
            + '<tr><td><b>Total no boleto</b></td><td class="si-num"><b>' + u.reais(somaItens) + '</b></td></tr></tbody></table>'
            + '<div class="hp-dica" style="margin-top:8px">Itens do boleto de ' + dataDoIso(d.itensDoBoleto) + '.</div>'
          : '<div class="hp-vazio">Não deu para separar os produtos pelo boleto. Aplicativos no cadastro: ' + esc(d.aplicativos || '—') + '</div>')
        + '</div></div><div>'
        + '<div class="hp-card"><h3>Cadastro no LondriConnect</h3><div class="hp-kv">'
        + '<div><small>Razão social</small><b>' + esc(cad.razao || '—') + '</b></div>'
        + '<div><small>CNPJ / CPF</small><b>' + esc(u.cnpjFmt(p.cnpj) || '—') + '</b></div>'
        + '<div><small>ID Núcleo</small><b>' + esc(cad.idNucleo || '—') + (nucleoDifere ? ' <span class="selo amarelo" title="O ID Núcleo do projeto é ' + esc(p.idNucleo) + '">≠ projeto</span>' : '') + '</b></div>'
        + '<div><small>Cidade / UF</small><b>' + esc(d.cidadeUf || '—') + '</b></div>'
        + '<div><small>Aplicativos</small><b>' + esc(d.aplicativos || '—') + '</b></div>'
        + '<div><small>Versão do sistema</small><b>' + esc(cad.versaoSistema || '—') + '</b></div>'
        + '<div><small>Nº de série</small><b>' + esc(cad.nrSerie || '—') + '</b></div>'
        + '<div><small>E-mail do cadastro</small><b>' + esc(cad.email || '—') + '</b></div>'
        + '<div><small>Em aberto</small><b>' + u.reais(abertos.reduce((s, b) => s + b.valor, 0)) + '</b></div></div></div>'
        + '<div class="hp-card"><h3>Contatos do projeto <span class="dica">editáveis na aba Andamento</span></h3>'
        + (contatos.length
          ? '<ul class="hp-item-lista">' + contatos.map((c) => '<li><b>' + esc(c.nome || '—') + '</b>' + (c.cargo ? ' <span class="hp-dica">' + esc(c.cargo) + '</span>' : '')
            + '<br><span class="hp-dica">' + [c.email, c.fone].filter(Boolean).map(esc).join(' · ') + '</span></li>').join('') + '</ul>'
          : '<div class="hp-vazio">Nenhum contato cadastrado no projeto.</div>')
        + '</div></div></div>';
      ligar();
    }

    await carregar();
  }

  HP.registrarAba({ id: 'situacao', titulo: 'Situação do cliente', icone: '🧾', ordem: 60, render });
})();
