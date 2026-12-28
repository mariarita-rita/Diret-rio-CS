// Grupo de implantação: vários projetos (um por CNPJ) do MESMO cliente que são tocados juntos (ex.: matriz e filiais).
// Cada projeto continua sendo um projeto no ClickUp, com os próprios itens, tributação, certificado e cobrança.
// O que muda é só o vínculo (`estado.grupo = { id, principal }`) e a forma de mostrar: o Hub exibe UM cartão por grupo
// e conta UMA demanda por grupo. Funções puras (sem rede) — a leitura/gravação fica em implantacoes-hub.js.

const GRUPO_ID_RE = /^g[a-z0-9]{4,24}$/;

/** Vínculo que o front recebe (nunca devolve lixo gravado à mão). */
export function sanearGrupo(g) {
  if (!g || typeof g !== 'object') return null;
  const id = String(g.id || '');
  if (!GRUPO_ID_RE.test(id)) return null;
  return { id, principal: g.principal === true, em: Number(g.em) || null, por: String(g.por || '').slice(0, 60) };
}

export function novoGrupoId(agora = Date.now()) {
  return `g${agora.toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0')}`;
}

export const soDigitos = (s) => String(s || '').replace(/\D/g, '');

/** Os 8 primeiros dígitos do CNPJ identificam a empresa: matriz e filiais compartilham a mesma raiz. */
export function raizCnpj(cnpj) {
  const d = soDigitos(cnpj);
  return d.length === 14 ? d.slice(0, 8) : '';
}

/** Dígitos 9 a 12 do CNPJ: "0001" é a matriz. */
export function ordemCnpj(cnpj) {
  const d = soDigitos(cnpj);
  return d.length === 14 ? d.slice(8, 12) : '';
}

/** Nome curto da unidade para mostrar ao cliente: "(CGB)" do nome, ou Matriz/Sede, senão o começo do nome. */
export function rotuloCurto(cliente, cnpj) {
  const nome = String(cliente || '');
  const m = /\(([^)]+)\)\s*$/.exec(nome);
  if (m && !/^\s*matriz\s*$/i.test(m[1])) return m[1].trim().slice(0, 30);
  if (/matriz/i.test(nome) || ordemCnpj(cnpj) === '0001') return 'Matriz';
  if (/sede/i.test(nome)) return 'Sede';
  return nome.replace(/\s+/g, ' ').trim().slice(0, 30);
}

const SEM_ACENTO = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const PREFIXO_NOME = /^(cliente novo|migra[cç][aã]o[^-–—:]*|simplaz|troca de titularidade|homologa[cç][aã]o[^-–—:]*|ativa[cç][aã]o de servi[cç]o|reativa[cç][aã]o|treinamento[^-–—:]*|implanta[cç][aã]o[^-–—:]*)\s*[-–—:]\s*/i;
const SUFIXO_LEGAL = new Set(['ltda', 'eireli', 'me', 'epp', 'sa', 'cia', 's', 'a']);

/**
 * Nome "base" do cliente para comparar projetos: sem prefixo interno ("Cliente Novo -", "Simplaz -"), sem o que vem entre
 * parênteses (a sigla da filial), sem acento e sem sufixo societário. Duas filiais da mesma empresa dão a mesma chave.
 */
export function nomeBase(nome) {
  let n = SEM_ACENTO(nome).toLowerCase();
  n = n.replace(/\([^)]*\)/g, ' ').replace(/^[\s>\-–—:]+/, '');
  for (let i = 0; i < 3 && PREFIXO_NOME.test(n); i++) n = n.replace(PREFIXO_NOME, '');
  const tokens = n.replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean).filter((t) => !SUFIXO_LEGAL.has(t));
  return tokens.join(' ');
}

/** Qual projeto do conjunto sugerir como principal: a matriz (CNPJ 0001 ou "matriz/sede" no nome), senão o mais antigo. */
export function principalSugerido(membros) {
  const lista = [...membros];
  const matriz = lista.find((m) => ordemCnpj(m.cnpj) === '0001') || lista.find((m) => /\b(matriz|sede)\b/i.test(String(m.cliente || '')));
  if (matriz) return matriz.id;
  return lista.sort((a, b) => (a.criadoEm || 0) - (b.criadoEm || 0))[0]?.id || null;
}

/**
 * Agrupa projetos que parecem do mesmo cliente. `projetos` = [{ id, cliente, cnpj, criadoEm }] (só os ainda sem grupo).
 * Liga por CNPJ idêntico, pela mesma raiz de CNPJ ou pelo nome base igual; devolve só conjuntos com 2 ou mais.
 * `motivo` do conjunto = o vínculo mais forte encontrado ('mesmo_cnpj' > 'mesma_raiz' > 'nome_parecido').
 */
export function sugerirGrupos(projetos) {
  const pai = new Map(projetos.map((p) => [p.id, p.id]));
  const achar = (x) => { while (pai.get(x) !== x) { pai.set(x, pai.get(pai.get(x))); x = pai.get(x); } return x; };
  const unir = (a, b) => { const ra = achar(a), rb = achar(b); if (ra !== rb) pai.set(ra, rb); };
  const forca = new Map(); // idDaRaiz -> menor "força" ligando o conjunto (0 = mesmo cnpj, 1 = raiz, 2 = nome)
  const ligacoes = [];
  const porChave = (chave, nivel) => {
    const m = new Map();
    for (const p of projetos) { const k = chave(p); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(p); }
    for (const grupo of m.values()) for (let i = 1; i < grupo.length; i++) { unir(grupo[0].id, grupo[i].id); ligacoes.push([grupo[0].id, nivel]); }
  };
  porChave((p) => soDigitos(p.cnpj).length === 14 ? soDigitos(p.cnpj) : '', 0);
  porChave((p) => raizCnpj(p.cnpj), 1);
  porChave((p) => { const b = nomeBase(p.cliente); return b.split(' ').length >= 2 ? b : ''; }, 2);
  for (const [id, nivel] of ligacoes) { const r = achar(id); forca.set(r, Math.min(forca.has(r) ? forca.get(r) : 9, nivel)); }
  const conjuntos = new Map();
  for (const p of projetos) { const r = achar(p.id); if (!conjuntos.has(r)) conjuntos.set(r, []); conjuntos.get(r).push(p); }
  const NOME = ['mesmo_cnpj', 'mesma_raiz', 'nome_parecido'];
  const saida = [];
  for (const [r, membros] of conjuntos) {
    if (membros.length < 2) continue;
    // o motivo vale para o conjunto como achado, mas recalcula pela raiz atual (união pode ter mudado a raiz)
    let nivel = 2;
    for (const [id, n] of ligacoes) if (achar(id) === achar(membros[0].id)) nivel = Math.min(nivel, n);
    saida.push({ motivo: NOME[nivel], principalSugerido: principalSugerido(membros), projetos: membros });
  }
  return saida.sort((a, b) => b.projetos.length - a.projetos.length || String(a.projetos[0].cliente).localeCompare(String(b.projetos[0].cliente)));
}

/**
 * Treinamento de uma unidade que NÃO é o principal é do GRUPO (um treinamento só, no projeto principal), então não conta
 * no progresso nem trava a entrega da unidade. Nada é apagado: o item continua existindo no projeto da unidade.
 * `estadoProjeto` = estado do projeto dono do item; `estadoItem` = estado da subtask.
 */
export function itemCobertoPeloGrupo(estadoProjeto, estadoItem) {
  const g = sanearGrupo(estadoProjeto && estadoProjeto.grupo);
  if (!g || g.principal) return false;
  return !!estadoItem && estadoItem.tipo === 'solucao' && /^\s*treinamento/i.test(String(estadoItem.produto || ''));
}

/** Motivo pelo qual um projeto `p` parece do mesmo grupo de `ref` (ou null). Usado na busca de candidatos. */
export function motivoDeParecer(p, ref) {
  const a = soDigitos(p.cnpj), b = soDigitos(ref.cnpj);
  if (a.length === 14 && a === b) return 'mesmo_cnpj';
  if (raizCnpj(p.cnpj) && raizCnpj(p.cnpj) === raizCnpj(ref.cnpj)) return 'mesma_raiz';
  const na = nomeBase(p.cliente), nb = nomeBase(ref.cliente);
  if (na && na === nb && na.split(' ').length >= 2) return 'nome_parecido';
  return null;
}
