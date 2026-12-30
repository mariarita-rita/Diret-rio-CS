// Calendário da empresa: feriados e recessos em que NÃO há expediente.
//
// Módulo sem dependências, de propósito: os cálculos de dias úteis (SLA, prazos, cronograma) são síncronos e
// vivem em arquivos que não podem importar o ClickUp sem criar ciclo. Quem carrega a lista do ClickUp é
// `feriados.js` (que chama `definirFeriados`); aqui só fica o conjunto de datas e as contas simples.

let feriados = new Set(); // datas 'AAAA-MM-DD' (calendário de São Paulo)

/** Substitui o conjunto de feriados (lista de datas 'AAAA-MM-DD'). */
export function definirFeriados(datas) {
  feriados = new Set((datas || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d))));
}

/** `iso` ('AAAA-MM-DD') é feriado/recesso cadastrado? */
export function ehFeriado(iso) {
  return feriados.has(String(iso));
}

/** Todas as datas de `de` até `ate` (inclusive), 'AAAA-MM-DD'. Limita a `max` dias para não explodir com datas erradas. */
export function datasDoPeriodo(de, ate, max = 60) {
  const out = [];
  const d = new Date(`${de}T12:00:00Z`);
  const fim = new Date(`${ate || de}T12:00:00Z`);
  while (d <= fim && out.length < max) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
