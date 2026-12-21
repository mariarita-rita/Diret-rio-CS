// Leitura da base de conhecimento no GitBook (só leitura, nunca escreve).
//
// Duas bases na mesma organização:
//   - PÚBLICA: os espaços publicados no docs.londrisoft.com.br (Gestor, Bime...).
//     Resultados vêm com link público, que o atendente pode mandar ao cliente.
//   - INTERNA: o espaço "Base Interna - Processos" (GITBOOK_ESPACO_INTERNO),
//     que NÃO está em site nenhum — não aparece na busca nem na IA do site.
//     Resultados vêm sem link (o cliente não acessa; o atendente também não
//     precisa abrir o GitBook, o assistente lê o conteúdo por ele).
//   - CSM: o espaço "Processos do CSM" (GITBOOK_ESPACO_CSM), privado. Vai
//     inteiro no system prompt só no perfil CS; fica fora da busca e da
//     leitura de páginas (o suporte nunca recebe esse conteúdo).
//
// O token (GITBOOK_TOKEN) é pessoal de quem o gerou e enxerga o que essa
// pessoa enxerga. Vive só em variável de ambiente, nunca no navegador.

const API = 'https://api.gitbook.com/v1';
const TIMEOUT_MS = 15000;
const RE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const ORG_PADRAO = 'C0QIKjiIureON1rObskp';
const ESPACO_INTERNO_PADRAO = 'UF4Yphz1CSvrf9BpYQ5F';
const ESPACO_CSM_PADRAO = '4TZIF5G7h7ViK0rUjbhd';

export class ErroConfigGitbook extends Error {
  constructor() {
    super('GITBOOK_TOKEN nao configurado.');
    this.name = 'ErroConfigGitbook';
  }
}

export class ErroGitbook extends Error {
  constructor(status) {
    super(`GitBook respondeu ${status}`);
    this.name = 'ErroGitbook';
    this.status = status;
  }
}

const orgId = () => process.env.GITBOOK_ORG_ID || ORG_PADRAO;
export const espacoInternoId = () => process.env.GITBOOK_ESPACO_INTERNO || ESPACO_INTERNO_PADRAO;
export const espacoCsmId = () => process.env.GITBOOK_ESPACO_CSM || ESPACO_CSM_PADRAO;

async function gb(caminho) {
  const token = process.env.GITBOOK_TOKEN;
  if (!token) throw new ErroConfigGitbook();
  const r = await fetch(API + caminho, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) {
    await r.text().catch(() => '');
    throw new ErroGitbook(r.status);
  }
  return r.json();
}

// ── Espaços da organização (cache por instância) ──────────────────────────
// Mapa id -> { titulo, publicado } pra montar o link público de cada artigo e
// saber se um resultado é da base interna.

const TTL_ESPACOS_MS = 30 * 60 * 1000;
let cacheEspacos = { em: 0, mapa: null };

async function espacos() {
  if (cacheEspacos.mapa && Date.now() - cacheEspacos.em < TTL_ESPACOS_MS) return cacheEspacos.mapa;
  const j = await gb(`/orgs/${orgId()}/spaces?limit=100`);
  const mapa = new Map();
  for (const s of j?.items || []) {
    mapa.set(s.id, { titulo: s.title || '', publicado: s.urls?.published || null });
  }
  cacheEspacos = { em: Date.now(), mapa };
  return mapa;
}

function linkPublico(espaco, caminho) {
  if (!espaco?.publicado) return null;
  const base = espaco.publicado.endsWith('/') ? espaco.publicado : `${espaco.publicado}/`;
  return base + String(caminho || '').replace(/^\/+/, '');
}

function baseDoEspaco(id) {
  return id === espacoInternoId() ? 'interna' : 'publica';
}

const cortar = (t, max) => {
  const s = String(t || '').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

/**
 * Busca em TODOS os espaços da organização (públicos + interno).
 * Devolve no máximo `limite` páginas, já com base, link e trechos.
 */
export async function buscarBase(consulta, limite = 8) {
  const q = cortar(consulta, 400);
  if (!q) return [];
  const [mapa, j] = await Promise.all([
    espacos(),
    gb(`/orgs/${orgId()}/search?query=${encodeURIComponent(q)}&limit=10`),
  ]);
  const paginas = [];
  for (const item of j?.items || []) {
    const espaco = mapa.get(item.id);
    // Espaço fora do mapa (ex.: criado depois do cache, ou não publicado e que
    // não é o interno): só entra se for o interno — nunca expõe espaço
    // privado desconhecido.
    const base = baseDoEspaco(item.id);
    if (!espaco && base !== 'interna') continue;
    if (base === 'publica' && !espaco?.publicado) continue;
    for (const p of item.pages || []) {
      paginas.push({
        espaco_id: item.id,
        espaco: item.title || espaco?.titulo || '',
        base,
        pagina_id: p.id,
        titulo: p.title || '',
        link: base === 'publica' ? linkPublico(espaco, p.path) : null,
        score: Number(p.score) || 0,
        trechos: (p.sections || [])
          .slice(0, 2)
          .map((s) => cortar(`${s.title ? `${s.title}: ` : ''}${s.body || ''}`, 600))
          .filter(Boolean),
      });
    }
  }
  paginas.sort((a, b) => b.score - a.score);
  return paginas.slice(0, limite).map(({ score, ...resto }) => resto);
}

/** Conteúdo completo (markdown) de uma página, só de espaços desta organização. */
export async function lerPagina(espacoId, paginaId) {
  if (!RE_ID.test(String(espacoId || '')) || !RE_ID.test(String(paginaId || ''))) return null;
  const mapa = await espacos();
  const base = baseDoEspaco(espacoId);
  const espaco = mapa.get(espacoId);
  if (!espaco && base !== 'interna') return null;
  // Mesma regra da busca: só espaço publicado ou o interno. O do CSM nunca.
  if (base === 'publica' && !espaco?.publicado) return null;
  if (espacoId === espacoCsmId()) return null;
  const j = await gb(`/spaces/${espacoId}/content/page/${paginaId}?format=markdown`);
  return {
    titulo: j?.title || '',
    base,
    link: base === 'publica' ? linkPublico(espaco, j?.path) : null,
    markdown: cortar(j?.markdown, 15000),
  };
}

// ── Base interna inteira (vai no system prompt do assistente) ─────────────
// O espaço interno é pequeno (guia de triagem, procedimentos). Lido inteiro e
// guardado por alguns minutos por instância: editar o GitBook reflete no
// assistente sem deploy. Se o GitBook falhar, usa a última versão boa.

const TTL_INTERNO_MS = 10 * 60 * 1000;
const MAX_PAGINAS_INTERNO = 40;
const MAX_CHARS_INTERNO = 120000;
const caches = new Map(); // id do espaço -> { em, texto }

function achatarPaginas(paginas, out = []) {
  for (const p of paginas || []) {
    if (p.type === 'document' || p.kind === 'sheet') out.push(p);
    achatarPaginas(p.pages, out);
  }
  return out;
}

async function espacoCompleto(id, nome) {
  const cache = caches.get(id) || { em: 0, texto: null };
  if (cache.texto && Date.now() - cache.em < TTL_INTERNO_MS) return cache.texto;
  try {
    const conteudo = await gb(`/spaces/${id}/content`);
    const paginas = achatarPaginas(conteudo?.pages).slice(0, MAX_PAGINAS_INTERNO);
    const textos = await Promise.all(
      paginas.map((p) =>
        gb(`/spaces/${id}/content/page/${p.id}?format=markdown`)
          .then((j) => String(j?.markdown || '').trim())
          .catch(() => '')
      )
    );
    const texto = textos.filter(Boolean).join('\n\n---\n\n').slice(0, MAX_CHARS_INTERNO);
    if (texto) caches.set(id, { em: Date.now(), texto });
    return texto || cache.texto;
  } catch (e) {
    if (cache.texto) {
      console.error(`[gitbook] ${nome}: usando cache antigo (${e?.name})`);
      return cache.texto;
    }
    throw e;
  }
}

export const baseInternaCompleta = () => espacoCompleto(espacoInternoId(), 'base interna');

/** Processos do CSM inteiros. Só para o perfil CS. */
export const baseCsmCompleta = () => espacoCompleto(espacoCsmId(), 'processos do CSM');
