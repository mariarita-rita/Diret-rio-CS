// Processos do CSM, lidos do documento "Base de conhecimento interna" do
// ClickUp (Menu Principal > Processos do CSM). Vão inteiros no system prompt
// do assistente só no perfil CS; o suporte nunca recebe esse conteúdo.
//
// Só a seção do CSM é lida (a página raiz e as subpáginas dela), nunca o resto
// do documento. Guardado por alguns minutos por instância: editar a página no
// ClickUp reflete no assistente sem deploy. Se o ClickUp falhar, usa a última
// versão boa.

const WORKSPACE = '30982952';
const DOC_PADRAO = 'xhgt8-10803';
const PAGINA_PADRAO = 'xhgt8-56793';
const TIMEOUT_MS = 15000;
const TTL_MS = 10 * 60 * 1000;
const MAX_PAGINAS = 40;
const MAX_CHARS = 120000;
const RE_ID = /^[A-Za-z0-9_-]{1,64}$/;

let cache = { em: 0, texto: null };

async function cu(caminho) {
  const chave = process.env.CLICKUP_API_KEY;
  if (!chave) throw new Error('CLICKUP_API_KEY ausente.');
  const r = await fetch(`https://api.clickup.com/api/v3/workspaces/${WORKSPACE}${caminho}`, {
    headers: { Authorization: chave },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`ClickUp ${r.status}`);
  return r.json();
}

function acharPagina(paginas, id) {
  for (const p of paginas || []) {
    if (p.id === id) return p;
    const achou = acharPagina(p.pages, id);
    if (achou) return achou;
  }
  return null;
}

function achatar(pagina, out = []) {
  out.push(pagina);
  for (const filha of pagina.pages || []) achatar(filha, out);
  return out;
}

export async function processosCsmCompletos() {
  if (cache.texto && Date.now() - cache.em < TTL_MS) return cache.texto;
  const doc = process.env.CLICKUP_DOC_CSM || DOC_PADRAO;
  const raizId = process.env.CLICKUP_PAGINA_CSM || PAGINA_PADRAO;
  if (!RE_ID.test(doc) || !RE_ID.test(raizId)) throw new Error('ID do documento do CSM inválido.');
  try {
    const listagem = await cu(`/docs/${doc}/page_listing?max_page_depth=-1`);
    const raiz = acharPagina(Array.isArray(listagem) ? listagem : listagem?.pages, raizId);
    if (!raiz) return cache.texto || '';
    const paginas = achatar(raiz).slice(0, MAX_PAGINAS);
    const textos = await Promise.all(
      paginas.map((p) =>
        cu(`/docs/${doc}/pages/${p.id}?content_format=text/md`)
          .then((j) => {
            const corpo = String(j?.content || '').trim();
            return corpo ? `# ${j?.name || p.name || ''}\n\n${corpo}` : '';
          })
          .catch(() => '')
      )
    );
    const texto = textos.filter(Boolean).join('\n\n---\n\n').slice(0, MAX_CHARS);
    if (texto) cache = { em: Date.now(), texto };
    return texto || cache.texto || '';
  } catch (e) {
    if (cache.texto) {
      console.error(`[processos-csm] usando cache antigo (${e?.message})`);
      return cache.texto;
    }
    throw e;
  }
}
