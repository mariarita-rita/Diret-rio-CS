// Cálculo do reajuste da renovação — funções puras (sem rede), usadas pelo
// painel, pela página do cliente e pelos testes.
//
// Regras do processo de DEZ/26 (docs/renovacao-especificacao.md, seção 3):
//   1. diferença = tabela − valor do item;
//   2. diferença ≥ R$ 20 (configurável): o item vai para a tabela;
//   3. diferença menor ou negativa: 15%; se o aumento passar de R$ 70, 10%; depois 5%;
//   4. Simplaz vai para a tabela do Simplaz (nunca abaixa);
//   5. teto: o reajuste total não passa de 35% da mensalidade atual;
//   6. Gestor + Unique: Unique acima da tabela fica sem reajuste;
//   7. retenção de imposto do Unique (1,5% / 6,15%) conta como valor cheio.
// Itens de usuário aparecem, mas vêm desmarcados. Fora da tabela: só o percentual.

import { itemDeUsuario, minimoDeTabela, nomeDaChave, precoDeTabela, produtoDoItem } from './renovacao-precos.js';

export const PARAMETROS_PADRAO = {
  difMinTabela: 20,
  pct1: 15,
  pct2: 10,
  pct3: 5,
  limiteReducao: 70,
  tetoPct: 35,
  retencoesUnique: [1.5, 6.15],
  corteParcelas: 3,
};

export const REGRAS = ['auto', 'tabela', '15', '10', '5', 'pers'];
export const NOME_REGRA = { auto: 'Automático', tabela: 'Valor de tabela', 15: '15%', 10: '10%', 5: '5%', pers: 'Personalizado' };

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const brl = (v) => 'R$ ' + r2(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** Parâmetros do mês com os padrões preenchidos e valores fora de faixa descartados. */
export function parametros(p = {}) {
  const out = { ...PARAMETROS_PADRAO };
  for (const k of ['difMinTabela', 'pct1', 'pct2', 'pct3', 'limiteReducao', 'tetoPct', 'corteParcelas']) {
    const v = Number(p?.[k]);
    if (Number.isFinite(v) && v >= 0 && v <= 10000) out[k] = v;
  }
  if (Array.isArray(p?.retencoesUnique)) {
    const l = p.retencoesUnique.map(Number).filter((v) => Number.isFinite(v) && v > 0 && v < 30);
    if (l.length) out.retencoesUnique = l;
  }
  return out;
}

/**
 * Valor mensal de um item a partir do boleto: no à vista/parcelado o boleto
 * traz o contrato dividido em menos parcelas que meses de vigência.
 */
export function fatorMensal(parcelas, meses) {
  const p = Number(parcelas);
  const m = Number(meses);
  if (!Number.isFinite(p) || !Number.isFinite(m) || p <= 0 || m <= 0 || p >= m) return 1;
  return p / m;
}

/**
 * Itens do cliente prontos para o cálculo: casa cada um com a tabela, aplica a
 * retenção do Unique e marca os de usuário.
 * @param {{nome:string, valor:number}[]} itensBoleto valores já mensais
 */
export function prepararItens(itensBoleto, { meses = 12, nuvem = false, param = PARAMETROS_PADRAO, minimos = {} } = {}) {
  return (itensBoleto || []).map((i) => {
    const nome = String(i.nome || '').trim();
    const chave = produtoDoItem(nome, { nuvem });
    const tabela = chave ? precoDeTabela(chave, meses) : null;
    const usuario = itemDeUsuario(nome) || chave === 'bime-usuario' || /-usuario$/.test(chave || '');
    let valor = r2(i.valor);
    let retencao = false;
    if (chave && chave.startsWith('unique') && tabela) {
      for (const t of param.retencoesUnique) {
        if (Math.abs(valor - tabela * (1 - t / 100)) <= 0.05) {
          valor = tabela;
          retencao = true;
          break;
        }
      }
    }
    return {
      nome,
      valorBoleto: r2(i.valor),
      valor,
      chave,
      produto: chave ? nomeDaChave(chave) : null,
      tabela,
      minimo: chave && !usuario ? minimoDeTabela(chave, meses, minimos) : null,
      usuario,
      retencao,
      quantidade: i.quantidade || null,
    };
  });
}

/**
 * Percentual da regra dos 15%: cai para 10% e depois 5% quando o reajuste
 * TOTAL do cliente (itens no percentual + idas à tabela, como o Simplaz) passa
 * do limite. É o que dá o exemplo do processo: NFe 149,52 a 15% (+22,43) mais
 * Simplaz +47,95 passa de R$ 70, então o NFe fica em 10% (+14,95).
 */
function percentualDoCliente(itensPct, somaFixa, param) {
  for (const pct of [param.pct1, param.pct2, param.pct3]) {
    const soma = somaFixa + itensPct.reduce((s, it) => s + it.valor * pct / 100, 0);
    if (soma <= param.limiteReducao || pct === param.pct3) return pct;
  }
  return param.pct3;
}

/** Reajuste automático de um item (antes do teto). `ctx.pct` vem de percentualDoCliente. */
function autoItem(it, ctx) {
  const { param } = ctx;
  if (it.chave && it.chave.startsWith('simplaz')) {
    if (it.tabela && it.tabela > it.valor) return { novo: it.tabela, rotulo: 'tabela' };
    return { novo: it.valor, rotulo: 'sem reajuste', aviso: 'Já paga a tabela do Simplaz ou mais.' };
  }
  if (it.chave && it.chave.startsWith('unique') && ctx.temGestor && it.tabela && it.valor >= it.tabela) {
    return { novo: it.valor, rotulo: 'sem reajuste', aviso: 'Gestor + Unique: Unique acima da tabela fica sem reajuste.' };
  }
  if (it.tabela && it.tabela - it.valor >= param.difMinTabela) return { novo: it.tabela, rotulo: 'tabela' };
  const pct = ctx.pct ?? param.pct1;
  return { novo: r2(it.valor * (1 + pct / 100)), rotulo: `${pct}%`, ...(it.tabela ? {} : { aviso: 'Fora da Tabela de Preços: só o percentual.' }) };
}

/**
 * Calcula o reajuste do cliente.
 * @param {object[]} itens saída de prepararItens
 * @param {object} escolha { regra, marcados: {nome: bool}, manual: {nome: valor}, minimoManual }
 */
export function calcular(itens, escolha = {}, { param = PARAMETROS_PADRAO } = {}) {
  const regra = REGRAS.includes(String(escolha.regra)) ? String(escolha.regra) : 'auto';
  const marcados = escolha.marcados || {};
  const manual = escolha.manual || {};
  const temGestor = itens.some((i) => i.chave && i.chave.startsWith('gestor') && !i.usuario);
  const ctx = { param, temGestor };
  const atual = r2(itens.reduce((s, i) => s + i.valor, 0));
  const estaMarcado = (it) => (marcados[it.nome] !== undefined ? !!marcados[it.nome] : !it.usuario);

  // Percentual único do cliente para os itens que caem na regra dos 15%.
  if (regra === 'auto' || regra === 'pers') {
    const naRegra = [];
    let somaFixa = 0;
    for (const it of itens.filter(estaMarcado)) {
      if (regra === 'pers' && Number(manual[it.nome]) > 0) { somaFixa += Number(manual[it.nome]) - it.valor; continue; }
      const r = autoItem(it, { ...ctx, pct: 0 });
      if (r.rotulo === '0%') naRegra.push(it);
      else somaFixa += r.novo - it.valor;
    }
    ctx.pct = percentualDoCliente(naRegra, somaFixa, param);
  }

  let linhas = itens.map((it) => {
    const marcado = estaMarcado(it);
    if (!marcado) return { ...it, marcado, novo: it.valor, rotulo: '' };
    let r;
    if (regra === 'auto') r = autoItem(it, ctx);
    else if (regra === 'tabela') {
      r = it.tabela ? { novo: Math.max(it.tabela, it.valor), rotulo: 'tabela' } : { novo: it.valor, rotulo: 'sem reajuste', aviso: 'Sem valor de tabela: fica sem reajuste nesta regra.' };
    } else if (regra === 'pers') {
      const m = Number(manual[it.nome]);
      r = Number.isFinite(m) && m > 0 ? { novo: r2(m), rotulo: 'manual' } : { ...autoItem(it, ctx), rotulo: 'manual' };
    } else {
      r = { novo: r2(it.valor * (1 + Number(regra) / 100)), rotulo: `${regra}%` };
    }
    return { ...it, marcado, ...r };
  });

  let reajuste = r2(linhas.reduce((s, l) => s + (l.novo - l.valor), 0));
  const teto = r2(atual * param.tetoPct / 100);
  let noTeto = false;
  if (regra === 'auto' && reajuste > teto && reajuste > 0) {
    noTeto = true;
    const f = teto / reajuste;
    linhas = linhas.map((l) => (l.novo > l.valor ? { ...l, novo: r2(l.valor + (l.novo - l.valor) * f), rotulo: `teto ${param.tetoPct}%` } : l));
    reajuste = r2(linhas.reduce((s, l) => s + (l.novo - l.valor), 0));
  }
  linhas = linhas.map((l) => {
    const pct = l.valor ? r2((l.novo - l.valor) / l.valor * 100) : 0;
    const acimaTeto = regra !== 'auto' && l.marcado && pct > param.tetoPct;
    return { ...l, pct, ...(acimaTeto && !l.aviso ? { aviso: `Acima do teto de ${param.tetoPct}%.` } : {}) };
  });
  const nova = r2(atual + reajuste);
  const minimo = minimoAceito(linhas, { atual, nova, minimoManual: escolha.minimoManual });
  const regraCampo = noTeto ? 'Teto 35%' : regra === 'pers' ? 'Personalizado' : NOME_REGRA[regra];
  return { regra, regraCampo, linhas, atual, reajuste, nova, noTeto, teto, minimo, acimaTetoTotal: reajuste > teto };
}

/**
 * Menor mensalidade que a página do cliente aceita sozinha. Itens com mínimo de
 * tabela entram pelo mínimo (nunca acima do valor novo nem abaixo do atual);
 * os demais, pelo valor atual. Nunca abaixo da mensalidade atual.
 */
export function minimoAceito(linhas, { atual, nova, minimoManual } = {}) {
  const manual = Number(minimoManual);
  if (Number.isFinite(manual) && manual > 0) return r2(Math.min(Math.max(manual, atual), nova));
  const soma = linhas.reduce((s, l) => {
    if (!l.marcado || l.usuario || l.minimo == null) return s + l.valor;
    return s + Math.min(Math.max(l.minimo, l.valor), l.novo);
  }, 0);
  return r2(Math.min(Math.max(soma, atual), nova));
}

/** Observação para o Financeiro (coluna U do Forms), no modelo do processo. */
export function observacaoFinanceiro(calc, retorno = '') {
  const partes = calc.linhas.filter((l) => l.marcado && r2(l.novo - l.valor) !== 0).map((l) => {
    const como = l.rotulo === 'tabela' ? 'ajuste ao valor de tabela'
      : l.rotulo === 'manual' ? 'reajuste definido manualmente'
        : l.rotulo.startsWith('teto') ? `reajuste limitado ao ${l.rotulo}`
          : `reajuste de ${l.rotulo}`;
    return `${l.nome}: ${como} (${brl(l.valor)} → ${brl(l.novo)}; +${brl(l.novo - l.valor)})`;
  });
  const base = partes.length ? `${partes.join('. ')}. ` : 'Sem reajuste. ';
  const txt = `${base}Reajuste total: +${brl(calc.reajuste)}/mês. Mensalidade atual ${brl(calc.atual)} → nova mensalidade ${brl(calc.nova)}.`;
  return retorno ? `${txt} | ${retorno}` : txt;
}

export const formatar = { brl, r2 };
