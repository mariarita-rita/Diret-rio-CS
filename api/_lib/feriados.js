// Feriados e recessos da empresa (dias sem expediente), cadastrados pela Gestão.
//
//   GET  ?action=feriados          lista (qualquer perfil logado, menos vendedor): { feriados, dias, pode }
//   POST ?action=salvar-feriado    { de, ate?, descricao }  — só Gestão
//   POST ?action=excluir-feriado   { id }                   — só Gestão
//
// Onde fica: uma task por período na lista LISTA_GOOGLE_TOKENS, que já guarda registros tipados (`tipo`) além dos
// tokens — aqui `tipo: 'feriado'`, sem `ismId` nem `refreshToken`, então as rotinas que leem os tokens ignoram.
// Os dias úteis do sistema (SLA, prazos, cronograma, "próximo dia útil" das telas) passam a pular essas datas.
//
// A lista é guardada em memória por 15 minutos em cada instância; ao salvar ou excluir a instância que atendeu
// já atualiza na hora e as outras convergem no máximo em 15 minutos.

import { erro, lerCorpo, texto, taskIdValido, ErroCorpo } from './http.js';
import {
  listarFeriadosRegistrados,
  salvarFeriadoRegistrado,
  removerFeriadoRegistrado,
} from './clickup.js';
import { definirFeriados, datasDoPeriodo } from './calendario.js';

export const ACOES_FERIADOS = new Set(['feriados', 'salvar-feriado', 'excluir-feriado']);

const TTL_MS = 15 * 60 * 1000;
const RETENTAR_EM_MS = 60 * 1000;
const MAX_REGISTROS = 300;
const MAX_DIAS_POR_PERIODO = 45;
const RE_ISO = /^\d{4}-\d{2}-\d{2}$/;

let carregadoEm = 0;
let carregando = null;
let registros = []; // [{ id, de, ate, descricao, por, em }]

const isoValido = (s) => {
  if (!RE_ISO.test(String(s))) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

function aplicar(lista) {
  registros = lista;
  definirFeriados(lista.flatMap((r) => datasDoPeriodo(r.de, r.ate, MAX_DIAS_POR_PERIODO)));
}

/** Garante a lista carregada (no máximo 1 chamada ao ClickUp a cada 15 min por instância). Nunca lança: sem ClickUp, segue com o que tem. */
export async function garantirFeriados({ forcar = false } = {}) {
  if (!forcar && Date.now() - carregadoEm < TTL_MS) return;
  if (carregando) return carregando;
  carregando = (async () => {
    try {
      aplicar(await listarFeriadosRegistrados());
      carregadoEm = Date.now();
    } catch (e) {
      console.error('[feriados] não carregou:', e?.status || e?.name || e?.message);
      carregadoEm = Date.now() - TTL_MS + RETENTAR_EM_MS; // tenta de novo em 1 minuto
    } finally {
      carregando = null;
    }
  })();
  return carregando;
}

function paraTela(r) {
  return { id: r.id, de: r.de, ate: r.ate, descricao: r.descricao, por: r.por || null, dias: datasDoPeriodo(r.de, r.ate, MAX_DIAS_POR_PERIODO).length };
}

export async function tratarFeriados(req, res, sessao, acao) {
  res.setHeader('Cache-Control', 'no-store');
  const gestao = sessao.nivel === 'gestao';

  if (acao === 'feriados') {
    if (req.method !== 'GET') return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
    await garantirFeriados({ forcar: gestao });
    const lista = [...registros].sort((a, b) => a.de.localeCompare(b.de));
    return res.status(200).json({
      ok: true,
      pode: gestao,
      feriados: lista.map(paraTela),
      dias: [...new Set(lista.flatMap((r) => datasDoPeriodo(r.de, r.ate, MAX_DIAS_POR_PERIODO)))],
    });
  }

  if (req.method !== 'POST') return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
  if (!gestao) return erro(res, 403, 'somente_gestao', 'Só a Gestão cadastra feriados e recessos.');
  let corpo;
  try {
    corpo = await lerCorpo(req);
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }
  await garantirFeriados({ forcar: true });

  if (acao === 'excluir-feriado') {
    const id = String(corpo.id || '');
    if (!taskIdValido(id) || !registros.some((r) => r.id === id)) return erro(res, 404, 'nao_encontrado', 'Feriado não encontrado.');
    await removerFeriadoRegistrado(id);
    await garantirFeriados({ forcar: true });
    return res.status(200).json({ ok: true });
  }

  // salvar-feriado
  const de = String(corpo.de || '');
  const ate = String(corpo.ate || corpo.de || '');
  if (!isoValido(de) || !isoValido(ate)) return erro(res, 400, 'data', 'Informe a data (ou o período) do feriado.');
  if (ate < de) return erro(res, 400, 'periodo', 'A data final não pode ser antes da inicial.');
  if (datasDoPeriodo(de, ate, MAX_DIAS_POR_PERIODO + 1).length > MAX_DIAS_POR_PERIODO) {
    return erro(res, 400, 'periodo_longo', `O período pode ter no máximo ${MAX_DIAS_POR_PERIODO} dias.`);
  }
  const descricao = texto(corpo.descricao, 100);
  if (descricao.length < 3) return erro(res, 400, 'descricao', 'Dê um nome ao feriado ou recesso (ex.: Recesso de fim de ano).');
  if (registros.length >= MAX_REGISTROS) return erro(res, 400, 'limite', 'Há feriados demais cadastrados. Exclua os antigos.');
  if (registros.some((r) => r.de === de && r.ate === ate)) return erro(res, 409, 'ja_existe', 'Já existe um feriado cadastrado nesse período.');
  const por = texto(sessao.nome, 60) || 'Gestão';
  const criado = await salvarFeriadoRegistrado({ de, ate, descricao, por });
  await garantirFeriados({ forcar: true });
  return res.status(200).json({ ok: true, id: criado?.id || null });
}
