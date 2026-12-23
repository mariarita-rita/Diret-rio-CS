// Gerente de contas de um cliente, para o Assistente responder na conversa.
//
// O gerente vem SEMPRE da lista Carteiras CSM do ClickUp. O LondriConnect só
// ajuda a achar o cliente pelo nome: ler a Carteira inteira custa ~29 chamadas
// da cota do ClickUp (100/min, dividida com o time todo), então isso só
// acontece quando o caminho barato não resolve (e fica 5 min em cache).
//
// Mensalidade, contato e situação financeira não saem daqui.

import { getCarteira, carteiraPorIdOuDocumento } from './clickup.js';
import { clientesPorNome, dadosClientePorDocumento } from './londriconnect.js';
import { clienteDoChat } from './huggy.js';

const MAX_RESULTADOS = 8;
const MAX_CONSULTAS = 12; // acima disso o nome é genérico demais: pede o CNPJ

// Palavras que não ajudam a achar a empresa.
const COMUNS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'ltda', 'me', 'epp', 'eireli', 'sa', 's', 'mei', 'cia', 'empresa', 'cliente']);

const normalizar = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function palavrasDaBusca(termo) {
  const todas = [...new Set(normalizar(termo).split(' ').filter(Boolean))];
  const uteis = todas.filter((p) => !COMUNS.has(p));
  return (uteis.length ? uteis : todas).slice(0, 8);
}

function formatar(d) {
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return '';
}

function paraResposta(l) {
  return {
    cliente: l.nome,
    documento: formatar(String(l.cnpj || '').replace(/\D/g, '')),
    id_nucleo: Number(l.idNucleo) || null,
    cidade: l.cidade || '',
    etapa_na_carteira: l.status || '',
    gerente_de_contas: l.gerente || 'sem gerente definido na Carteira',
  };
}

async function porDocumento(doc) {
  const direto = await carteiraPorIdOuDocumento({ documento: doc });
  if (direto) return direto;
  // Card da Carteira sem o documento: tenta pelo ID Núcleo do cadastro.
  const info = await dadosClientePorDocumento(doc).catch(() => null);
  return info?.idNucleo ? carteiraPorIdOuDocumento({ idNucleo: info.idNucleo }) : null;
}

/** Busca por nome numa lista de cards: todas as palavras; se nada, a maioria. */
export function filtrarPorNome(linhas, palavras) {
  const pontuadas = linhas
    .map((l) => {
      const partes = normalizar(l.nome).split(' ');
      return { l, n: palavras.filter((p) => partes.some((x) => x.startsWith(p))).length };
    })
    .filter((x) => x.n > 0);
  const exatas = pontuadas.filter((x) => x.n === palavras.length);
  if (exatas.length) return { achados: exatas.map((x) => x.l), aproximado: false };
  if (palavras.length < 2) return { achados: [], aproximado: false };
  const minimo = Math.floor(palavras.length / 2) + 1;
  return {
    achados: pontuadas.filter((x) => x.n >= minimo).sort((a, b) => b.n - a.n).map((x) => x.l),
    aproximado: true,
  };
}

async function porNome(termo) {
  const palavras = palavrasDaBusca(termo);
  if (!palavras.length || palavras.join('').length < 3) return { achados: [], curto: true };
  const candidatos = await clientesPorNome(palavras).catch((e) => {
    console.error(`[gerente] LondriConnect por nome falhou: ${e?.name}`);
    return [];
  });
  const ids = [...new Set(candidatos.map((c) => c.idNucleo).filter(Boolean))];
  if (ids.length > MAX_CONSULTAS) return { achados: [], generico: true };
  if (ids.length) {
    const cards = (await Promise.all(ids.map((idNucleo) => carteiraPorIdOuDocumento({ idNucleo })))).filter(Boolean);
    if (cards.length) return { achados: cards, aproximado: false };
  }
  const { linhas } = await getCarteira();
  return filtrarPorNome(linhas, palavras);
}

/** Documento do cliente aberto no painel: "cs-<doc>" (CS Hub) ou id do chat (Huggy). */
async function documentoDaConversa(atendimento) {
  const a = String(atendimento || '');
  const cs = a.match(/^cs-(\d{11}|\d{14})$/);
  if (cs) return cs[1];
  if (!/^\d{1,20}$/.test(a)) return null;
  const r = await clienteDoChat(a).catch(() => null);
  return r?.documento || null;
}

/**
 * @param {string} termo nome, CPF/CNPJ ou ID Núcleo; vazio = cliente da conversa
 * @param {string|null} atendimento chave da conversa no painel
 */
export async function consultarGerente(termo, atendimento) {
  const t = String(termo || '').trim().slice(0, 160);
  if (!t) {
    const doc = await documentoDaConversa(atendimento);
    if (!doc) return { aviso: 'Não há cliente identificado nesta conversa. Peça o nome da empresa ou o CPF/CNPJ.' };
    const card = await porDocumento(doc);
    return card
      ? { origem: 'cliente aberto na conversa', total: 1, resultados: [paraResposta(card)] }
      : { aviso: 'O cliente aberto na conversa não está na lista Carteiras CSM.' };
  }

  // Só números (com ou sem máscara): documento ou ID Núcleo.
  const digitos = t.replace(/\D/g, '');
  if (digitos && /^[\d.\-/\s]+$/.test(t)) {
    const ehDoc = digitos.length === 11 || digitos.length === 14;
    if (!ehDoc && digitos.length > 9) return { aviso: 'O número informado não é um CPF, CNPJ ou ID Núcleo válido. Peça para conferir.' };
    const card = ehDoc ? await porDocumento(digitos) : await carteiraPorIdOuDocumento({ idNucleo: digitos });
    return card
      ? { total: 1, resultados: [paraResposta(card)] }
      : { aviso: 'Nenhum cliente com esse número na lista Carteiras CSM.' };
  }

  const { achados, aproximado, curto, generico } = await porNome(t);
  if (generico) return { aviso: 'Há muitos clientes com esse nome. Peça o nome completo, o CPF/CNPJ ou o ID Núcleo.' };
  if (curto) return { aviso: 'Nome curto demais para buscar. Peça o nome completo ou o CPF/CNPJ.' };
  if (!achados.length) return { aviso: 'Nenhum cliente com esse nome na lista Carteiras CSM. Peça o CPF/CNPJ ou a razão social.' };
  return {
    ...(aproximado ? { aviso: 'Nenhum nome bateu por completo: estes são só parecidos. Confirme com a pessoa qual é antes de afirmar o gerente.' } : {}),
    total: achados.length,
    resultados: achados.slice(0, MAX_RESULTADOS).map(paraResposta),
  };
}
