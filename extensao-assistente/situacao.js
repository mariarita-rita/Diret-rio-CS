// Abas "Situação" e "Análises" do painel (só perfil suporte: o CS já vê esses
// dados no card do cliente no CS Hub; o servidor também recusa outro perfil).
//
// Uma consulta por atendimento (GET assistente-situacao) alimenta as duas abas:
// cadastro, boletos e produtos do LondriConnect e as análises do cliente no
// ClickUp. O cliente vem do contato do chat no Huggy ou do CPF/CNPJ já usado
// na aba Solicitações; dá para digitar outro. Usa $, API, token, chaveAtual e
// LIVRE de sidepanel.js e mostrarAba de solicitacoes.js.

let situacoes = {}; // chave -> { carregando } | { erro } | resposta do servidor
let docDigitado = {}; // chave -> CPF/CNPJ digitado nestas abas

function sNo(tag, props = {}, filhos = []) {
  const e = Object.assign(document.createElement(tag), props);
  for (const f of [].concat(filhos)) if (f) e.append(f);
  return e;
}
const sDigitos = (v) => String(v || '').replace(/\D/g, '');
const sData = (v) => {
  if (!v) return '';
  const iso = typeof v === 'number' ? new Date(v).toISOString().slice(0, 10) : String(v).slice(0, 10);
  return iso.split('-').reverse().join('/');
};
const sReais = (n) => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

async function carregarSituacao(chave, { doc } = {}) {
  let params = '';
  const d = sDigitos(doc || docDigitado[chave] || window.docDoAtendimento?.() || '');
  if (d.length >= 11) params = `doc=${d}`;
  else if (chave !== LIVRE && !chave.startsWith('cs-')) params = `chat=${encodeURIComponent(chave)}`;
  if (!params) {
    situacoes[chave] = { semCliente: true };
    return;
  }
  situacoes[chave] = { carregando: true };
  redesenharSit(chave);
  try {
    const r = await fetch(`${API}?action=assistente-situacao&${params}`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) {
      await chrome.storage.local.remove('assistenteToken');
      token = null;
      mostrarLogin();
      return;
    }
    if (!r.ok) throw new Error(j.error || 'Não foi possível consultar o cliente agora.');
    situacoes[chave] = j;
  } catch (e) {
    situacoes[chave] = { erro: e.message || 'Falha de conexão.' };
  }
  redesenharSit(chave);
}

function redesenharSit(chave) {
  if (chave !== chaveAtual) return;
  if (!$('situacao').hidden) desenharAbaSit('situacao');
  if (!$('analises').hidden) desenharAbaSit('analises');
}

/** Bloco do topo das duas abas: busca por CPF/CNPJ e identificação do cliente. */
function blocoBusca(s) {
  const input = sNo('input', { type: 'text', inputMode: 'numeric', placeholder: 'CPF ou CNPJ', maxLength: 18, autocomplete: 'off' });
  input.value = docDigitado[chaveAtual] ? docDigitado[chaveAtual] : s?.documentoFormatado || '';
  const buscar = sNo('button', { type: 'button', className: 'secundario', textContent: 'Buscar' });
  const atualizar = () => {
    const d = sDigitos(input.value);
    if (d.length !== 11 && d.length !== 14) {
      input.focus();
      return;
    }
    docDigitado[chaveAtual] = d;
    carregarSituacao(chaveAtual, { doc: d });
  };
  buscar.addEventListener('click', atualizar);
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); atualizar(); } });
  const bloco = sNo('section', { className: 'bloco' }, [
    sNo('div', { className: 'bloco-titulo', textContent: 'Cliente' }),
    sNo('div', { className: 'linha' }, [input, buscar]),
  ]);
  const info = sNo('div', { className: 'cliente-info' });
  bloco.append(info);
  if (!s || s.semCliente) {
    info.append(sNo('span', { className: 'pequeno', textContent: 'Digite o CPF/CNPJ e clique em Buscar.' }));
  } else if (s.carregando) {
    info.append(sNo('span', { className: 'pequeno', textContent: 'Consultando o cliente…' }));
  } else if (s.erro) {
    info.append(sNo('div', { className: 'alerta', textContent: s.erro }));
  } else {
    if (s.aviso) info.append(sNo('div', { className: 'pequeno', textContent: s.aviso }));
    if (s.encontrado) {
      info.append(sNo('div', { className: 'razao', textContent: s.razao }));
      const meta = [s.documentoFormatado, s.situacao, s.cidadeUf].filter(Boolean).join(' · ');
      info.append(sNo('div', { className: 'meta', textContent: meta }));
      const atual = sNo('button', { type: 'button', className: 'link', textContent: 'Atualizar' });
      atual.addEventListener('click', () => carregarSituacao(chaveAtual));
      info.append(sNo('div', { className: 'meta' }, [
        `Consultado às ${new Date(s.atualizadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}${s.fonte === 'huggy' ? ' · identificado pelo contato do Huggy' : ''} · `,
        atual,
      ]));
    }
  }
  return bloco;
}

function linhaDado(rotulo, valor) {
  if (!valor) return null;
  return sNo('div', { className: 'dado' }, [sNo('span', { className: 'rotulo', textContent: rotulo }), sNo('span', { textContent: valor })]);
}

function desenharSituacao(caixa, s) {
  if (!s?.encontrado) return;
  // Cadastro e contrato
  const cad = sNo('section', { className: 'bloco' }, [sNo('div', { className: 'bloco-titulo', textContent: 'Cadastro' })]);
  [
    linhaDado('Serviços', s.servicos?.join(', ')),
    linhaDado('Plano', s.plano),
    linhaDado('Versão', s.versao),
    linhaDado('Gerente de contas', s.gerente || 'Sem gerente na Carteira'),
    linhaDado('Cliente desde', sData(s.clienteDesde)),
    linhaDado('Contrato', s.contrato ? `${sData(s.contrato.inicio)}${s.contrato.fim ? ` a ${sData(s.contrato.fim)}` : ''}` : 'Sem contrato vigente no LondriConnect'),
  ].forEach((l) => l && cad.append(l));
  caixa.append(cad);

  // Financeiro
  const fin = sNo('section', { className: 'bloco' }, [sNo('div', { className: 'bloco-titulo', textContent: 'Financeiro' })]);
  if (s.pendentes > 0) {
    const vencidos = s.boletos.filter((b) => b.situacao === 'Vencido');
    const total = vencidos.reduce((t, b) => t + (Number(b.valor) || 0), 0);
    fin.append(sNo('div', { className: 'alerta', textContent: `${s.pendentes} boleto${s.pendentes > 1 ? 's' : ''} vencido${s.pendentes > 1 ? 's' : ''} sem pagamento (${sReais(total)}). Para 2ª via ou desbloqueio, use Solicitações > Financeiro.` }));
  } else if (s.boletos?.length) {
    fin.append(sNo('div', { className: 'ok-linha', textContent: 'Nenhum boleto vencido em aberto.' }));
  }
  if (!s.boletos?.length) fin.append(sNo('p', { className: 'pequeno', textContent: 'Nenhum boleto encontrado no LondriConnect.' }));
  else {
    const lista = sNo('div', { className: 'boletos' });
    for (const b of s.boletos) {
      lista.append(sNo('div', { className: 'boleto' }, [
        sNo('span', { textContent: sData(b.vencimento) }),
        sNo('span', { className: 'valor', textContent: sReais(b.valor) }),
        sNo('span', { className: `selo ${b.situacao.toLowerCase().replace(/\s+/g, '-')}`, textContent: b.situacao === 'Vencido' && b.diasAtraso ? `Vencido há ${b.diasAtraso} d` : b.situacao }),
      ]));
    }
    fin.append(lista);
  }
  fin.append(sNo('p', { className: 'pequeno', textContent: 'A situação de pagamento depende da sincronização do LondriConnect com o Portal.' }));
  caixa.append(fin);

  // Produtos do último boleto
  if (s.itens?.length) {
    const prod = sNo('section', { className: 'bloco' }, [sNo('div', { className: 'bloco-titulo', textContent: `Produtos no boleto de ${sData(s.itensDoBoleto)}` })]);
    for (const i of s.itens) prod.append(linhaDado(i.nome, sReais(i.valor)));
    caixa.append(prod);
  }
}

function itemAnalise(a) {
  const titulo = sNo('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer', textContent: a.nome || 'Análise' });
  const meta = [
    a.status ? a.status.charAt(0).toUpperCase() + a.status.slice(1) : '',
    a.produto,
    a.encerrada
      ? (a.fechadaEm ? `encerrada em ${sData(a.fechadaEm)}` : 'encerrada')
      : `aberta há ${a.dias ?? '?'} d${a.paradaHa ? ` · sem movimento há ${a.paradaHa} d` : ''}`,
    a.jira ? `Jira ${a.jira}${a.jiraStatus ? ` (${a.jiraStatus})` : ''}` : '',
  ].filter(Boolean).join(' · ');
  const item = sNo('div', { className: 'analise' }, [titulo, sNo('div', { className: 'meta', textContent: meta })]);
  if (a.cor) item.style.borderLeftColor = a.cor;
  return item;
}

function desenharAnalises(caixa, s) {
  if (!s?.encontrado) return;
  if (s.analises === null) {
    caixa.append(sNo('div', { className: 'bloco' }, [sNo('div', { className: 'alerta', textContent: 'Não foi possível consultar as análises no ClickUp agora. Tente Atualizar.' })]));
    return;
  }
  const abertas = s.analises.filter((a) => !a.encerrada);
  const encerradas = s.analises.filter((a) => a.encerrada).slice(0, 10);
  const bAbertas = sNo('section', { className: 'bloco' }, [sNo('div', { className: 'bloco-titulo', textContent: `Abertas (${abertas.length})` })]);
  if (!abertas.length) bAbertas.append(sNo('p', { className: 'pequeno', textContent: 'Nenhuma análise aberta para este cliente.' }));
  abertas.forEach((a) => bAbertas.append(itemAnalise(a)));
  if (abertas.length) bAbertas.append(sNo('p', { className: 'pequeno', textContent: 'Antes de abrir uma análise nova, confira se o problema não é o mesmo de uma destas.' }));
  caixa.append(bAbertas);
  if (encerradas.length) {
    const bEnc = sNo('section', { className: 'bloco' }, [sNo('div', { className: 'bloco-titulo', textContent: 'Encerradas recentes' })]);
    encerradas.forEach((a) => bEnc.append(itemAnalise(a)));
    caixa.append(bEnc);
  }
}

function desenharAbaSit(aba) {
  const caixa = $(aba);
  const s = situacoes[chaveAtual];
  caixa.innerHTML = '';
  caixa.append(blocoBusca(s));
  if (aba === 'situacao') desenharSituacao(caixa, s);
  else desenharAnalises(caixa, s);
}

// Chamados por solicitacoes.js
window.situacaoMostrar = function (aba) {
  const s = situacoes[chaveAtual];
  if (!s || (s.semCliente && (window.docDoAtendimento?.() || docDigitado[chaveAtual]))) {
    carregarSituacao(chaveAtual).then(() => redesenharSit(chaveAtual));
  }
  desenharAbaSit(aba);
};
window.situacaoDeslogado = function () {
  situacoes = {};
  docDigitado = {};
};
