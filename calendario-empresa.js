// Calendário da empresa no navegador: feriados e recessos (cadastrados pela Gestão no CS Hub) em que não há expediente.
// Carrega a lista de /api/clickup?action=feriados (guardada 10 min no navegador) e oferece as contas de dia útil que
// as telas usam. As funções são síncronas: enquanto a lista não chegou, valem só sábado e domingo (como antes).
(function () {
  'use strict';
  var CHAVE = 'cshub-feriados-v1', VALIDADE = 10 * 60 * 1000;
  var dias = {}, ultimaTentativa = 0, carregando = null;

  function aplicar(lista) { dias = {}; (lista || []).forEach(function (d) { dias[d] = 1; }); }
  try {
    var c = JSON.parse(sessionStorage.getItem(CHAVE) || 'null');
    if (c && Date.now() - c.em < VALIDADE) aplicar(c.dias);
  } catch (_) { /* sem cache */ }

  function isoDeMs(ms) { return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); }

  function carregar(forcar) {
    if (carregando) return carregando;
    if (!forcar) {
      try { var c = JSON.parse(sessionStorage.getItem(CHAVE) || 'null'); if (c && Date.now() - c.em < VALIDADE) return Promise.resolve(c.dias); } catch (_) { /* segue */ }
    }
    ultimaTentativa = Date.now();
    carregando = fetch('/api/clickup?action=feriados', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j && Array.isArray(j.dias)) {
          aplicar(j.dias);
          try { sessionStorage.setItem(CHAVE, JSON.stringify({ em: Date.now(), dias: j.dias })); } catch (_) { /* cheio */ }
        }
        return j;
      })
      .catch(function () { return null; })
      .then(function (j) { carregando = null; return j; });
    return carregando;
  }

  // Quem pergunta antes de a lista chegar (ou antes do login) dispara uma carga em segundo plano, no máximo 1 por minuto.
  function lembrarDeCarregar() { if (!carregando && Date.now() - ultimaTentativa > 60000) carregar(false); }

  function ehFeriado(iso) { lembrarDeCarregar(); return !!dias[iso]; }
  function ehUtil(iso) {
    var d = new Date(iso + 'T12:00:00Z').getUTCDay();
    return d !== 0 && d !== 6 && !ehFeriado(iso);
  }
  function proximoDiaUtil(iso) {
    var t = Date.parse(iso + 'T12:00:00-03:00'), r;
    do { t += 86400000; r = isoDeMs(t); } while (!ehUtil(r));
    return r;
  }

  window.CalendarioEmpresa = { carregar: carregar, ehFeriado: ehFeriado, ehUtil: ehUtil, proximoDiaUtil: proximoDiaUtil };
  carregar(false);
})();
