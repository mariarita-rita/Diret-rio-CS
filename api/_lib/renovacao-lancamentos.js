// Renegociações lançadas no Forms "Comercial - Financeiro - CS".
//
// O gerente de contas às vezes renegocia depois do envio da renovação e lança
// o valor novo direto no formulário. Aqui as respostas (lidas pelo script do
// Google, ver renovacao-forms.js) são cruzadas com os cards pelo CNPJ. Nada é
// gravado: a gestão decide cada caso na lista "Renegociados no formulário".

const so = (v) => String(v ?? '').replace(/\D/g, '');
const docIgual = (a, b) => {
  const x = so(a);
  const y = so(b);
  if (!x || !y) return false;
  const n = Math.max(x.length, y.length) > 11 ? 14 : 11; // a planilha perde os zeros à esquerda
  return x.padStart(n, '0') === y.padStart(n, '0');
};

/** "R$ 1.250,00", "399,85", "260" ou número → número. null se não der para ler. */
export function valorLancado(v) {
  if (typeof v === 'number') return v > 0 ? Math.round(v * 100) / 100 : null;
  const t = String(v ?? '').match(/\d[\d.,]*/)?.[0]?.replace(/[.,]+$/, '');
  if (!t) return null;
  const n = t.includes(',') ? Number(t.replace(/\./g, '').replace(',', '.')) : /^\d{1,3}(\.\d{3})+$/.test(t) ? Number(t.replace(/\./g, '')) : Number(t);
  return n > 0 && n < 100000 ? Math.round(n * 100) / 100 : null;
}

const perto = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.02;
export const ehRenovacao = (tipo) => /^renova/i.test(String(tipo || ''));
export const chaveDoLancamento = (l) => `${l.em}|${l.consultor}`.slice(0, 120);

/** Primeiro dia que interessa para o mês: renovação sai até 3 meses antes. */
export function desdeQuando(mes, tipo = 'Renovação') {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1 - (ehRenovacao(tipo) ? 3 : 1), 1)).toISOString().slice(0, 10);
}

/**
 * `casos`: cards já projetados (com calc). Devolve só o que pede decisão.
 * grupo "bate" = renovação com o mesmo valor de um boleto do cliente: pode ser
 * confirmada em lote. O resto vai para "decidir", um a um.
 */
export function cruzarLancamentos(casos, lancamentos, mes) {
  const linhas = [];
  let iguais = 0;
  for (const c of casos) {
    const l = lancamentos
      .filter((x) => docIgual(x.doc, c.cnpj) && !/^cs\b/i.test(String(x.consultor).trim()) && String(x.em).slice(0, 10) >= desdeQuando(mes, x.tipo))
      .sort((a, b) => String(b.em).localeCompare(String(a.em)))[0];
    if (!l) continue;
    const chave = chaveDoLancamento(l);
    if (c.painel?.lancamento?.chave === chave) continue;
    const mensalidade = valorLancado(l.mrr);
    const b = c.painel?.boleto || null;
    const fator = b?.fator || 1;
    const ok = c.painel?.boletoOk;
    const bateBoleto = !!mensalidade && (perto(b?.valor / fator, mensalidade) || perto(b?.outroPago?.valor / fator, mensalidade));
    const okMenor = ok?.tipo === 'menor' && /^Renegocia/.test(ok.motivo) && Math.abs((ok.valor || 0) - (b?.valor || 0)) < 0.01 && perto(b?.valor / fator, mensalidade);
    if (okMenor || perto(mensalidade, c.calc.final.nova)) {
      iguais++;
      continue;
    }
    linhas.push({
      id: c.id, chave, consultor: String(l.consultor).slice(0, 60), em: l.em, tipo: String(l.tipo || '').slice(0, 40),
      prazo: String(l.prazo || '').slice(0, 40), forma: String(l.forma || '').slice(0, 40), mensalidade,
      grupo: ehRenovacao(l.tipo) && bateBoleto ? 'bate' : 'decidir',
      pagouCheio: !!b?.pago && !bateBoleto && !!mensalidade && b.valor / fator > mensalidade,
      marcado: ok?.tipo === 'renegociado' ? ok.mensalidade || null : null,
    });
  }
  return { linhas, iguais };
}

/** Confere o que a tela mandou sobre um lançamento. */
export function lancamentoValido(p) {
  const chave = String(p?.chave || '').slice(0, 120);
  const [em, consultor] = [chave.slice(0, chave.indexOf('|')), chave.slice(chave.indexOf('|') + 1)];
  if (!/^\d{4}-\d{2}-\d{2}T/.test(em) || Number.isNaN(Date.parse(em)) || !consultor) return { erro: 'Lançamento inválido.' };
  if (!['aplicar', 'ignorar'].includes(p.decisao)) return { erro: 'Escolha o que fazer com o lançamento.' };
  const mensalidade = Math.round((Number(p.mensalidade) || 0) * 100) / 100;
  if (p.decisao === 'aplicar' && !(mensalidade > 0 && mensalidade < 100000)) return { erro: 'O lançamento não tem um valor de mensalidade.' };
  return { lanc: { chave, consultor: consultor.replace(/[<>\n\r]/g, ' ').slice(0, 60), em, tipo: String(p.tipo || '').replace(/[<>\n\r]/g, ' ').slice(0, 40), mensalidade: mensalidade || null, decisao: p.decisao } };
}
