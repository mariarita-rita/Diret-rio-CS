// Leva para os cards do Painel de Renovações o que o Londrisoft OS sabe do
// cliente: usuários, grupo econômico, situação no Portal e as conversas de onde
// saem os telefones. O conector do OS só existe dentro do Claude, então o passo é:
//   1. no Claude, consultar a ferramenta "cliente" do Londrisoft OS para cada
//      CNPJ das renovações em aberto;
//   2. rodar este script apontando para o registro da conversa (.jsonl) ou para
//      um .json com a lista dos resultados da ferramenta.
// Uso: node scripts/renovacao-os.mjs <conversa.jsonl|resultados.json> [--gravar]
// Sem --gravar só mostra o que mudaria. Nunca imprime telefone nem nome de contato.
import fs from 'node:fs';

const RAIZ = new URL('../', import.meta.url);
for (const l of fs.readFileSync(new URL('.env.local', RAIZ), 'utf8').split(/\r?\n/)) {
  const m = l.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
}
const { carregarLista, gravarCampo } = await import(new URL('api/_lib/renovacao-nucleo.js', RAIZ))
  .then(async (n) => ({ ...n, gravarCampo: n.gravarCampo || (await import(new URL('api/_lib/clickup.js', RAIZ))).gravarCampo }));

const [arquivo, ...flags] = process.argv.slice(2);
const GRAVAR = flags.includes('--gravar');
const LIMITE_CAMPO = 30000;
if (!arquivo) { console.error('Informe o arquivo.'); process.exit(1); }

const ehCliente = (r) => r && typeof r === 'object' && r.doc && r.portal && 'grupo_economico' in r;
function* textos(x) {
  if (typeof x === 'string') yield x;
  else if (Array.isArray(x)) for (const i of x) yield* textos(i);
  else if (x && typeof x === 'object') yield* textos(x.text ?? x.content ?? null);
}
function lerResultados() {
  const bruto = fs.readFileSync(arquivo, 'utf8');
  const out = new Map(); // doc -> { r, em }: fica o mais recente
  const guardar = (r, em) => { if (ehCliente(r)) out.set(r.doc, { r, em }); };
  if (!arquivo.endsWith('.jsonl')) {
    for (const r of [JSON.parse(bruto)].flat()) guardar(r, Date.now());
    return out;
  }
  for (const linha of bruto.split('\n')) {
    if (!linha.includes('grupo_economico')) continue;
    let d; try { d = JSON.parse(linha); } catch { continue; }
    for (const b of [d.message?.content].flat()) {
      if (b?.type !== 'tool_result') continue;
      for (const t of textos(b.content)) { try { guardar(JSON.parse(t), Date.parse(d.timestamp) || Date.now()); } catch { /* não é o JSON do cliente */ } }
    }
  }
  return out;
}

const curto = (v, n = 80) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
const raiz = (doc) => String(doc || '').slice(0, 8);

/** Empresas ligadas só por vínculo que ninguém conferiu ficam como prováveis. */
function grupoDe(r) {
  const g = r.grupo_economico;
  if (!g?.grupo || (g.empresas || []).length < 2) return null;
  const certas = new Set([raiz(r.doc)]);
  for (let mudou = true; mudou;) {
    mudou = false;
    for (const v of g.vinculos || []) {
      if (v.revisar || certas.has(v.a) === certas.has(v.b)) continue;
      certas.add(v.a); certas.add(v.b); mudou = true;
    }
  }
  const empresas = g.empresas.slice(0, 15).map((e) => ({ nome: curto(e.nome), doc: e.doc, situacao: curto(e.contrato, 40), ...(certas.has(raiz(e.doc)) ? {} : { provavel: true }) }));
  return { empresas, provavel: empresas.some((e) => e.provavel) };
}

function resumir({ r, em }) {
  const u = r.portal.usuarios || {};
  return {
    em,
    situacao: curto(r.portal.cadastro?.[0]?.status, 40) || null,
    usuarios: u.resumo ? {
      ativos: u.resumo.ativos, total: u.resumo.usuarios,
      pessoas: (u.pessoas || []).slice(0, 40).map((p) => ({ nome: curto(p.nome, 60), ativo: !!p.ativo, apps: curto([...new Set(p.aplicativos || [])].join(', '), 120) })),
    } : null,
    grupo: grupoDe(r),
    conversas: (r.conversas || []).filter((c) => c.chat_id_origem && ['utalk', 'huggy'].includes(c.plataforma)).slice(0, 6)
      .map((c) => ({ chatId: String(c.chat_id_origem), plataforma: c.plataforma, em: c.criado_em })),
  };
}

const resultados = lerResultados();
const { casos, m } = await carregarLista();
let n = 0;
for (const caso of casos) {
  const achado = resultados.get(String(caso.cnpj || '').replace(/\D/g, ''));
  if (!achado || (caso.painel?.os?.em || 0) >= achado.em) continue;
  const os = resumir(achado);
  const json = JSON.stringify({ ...caso.painel, os });
  const aviso = json.length > LIMITE_CAMPO ? ' · GRANDE DEMAIS, pulado' : '';
  console.log(`${caso.mes} ${caso.razao} · ${os.situacao} · usuários ${os.usuarios ? `${os.usuarios.ativos}/${os.usuarios.total}` : 'não informado'} · grupo ${os.grupo?.empresas.length || 0} · conversas ${os.conversas.length}${aviso}`);
  if (aviso) continue;
  if (GRAVAR) { await gravarCampo(caso.id, m.ids.painel, json); await new Promise((ok) => setTimeout(ok, 1500)); }
  n++;
}
console.log(`${GRAVAR ? 'Gravados' : 'Simulação, mudariam'}: ${n} card(s), de ${resultados.size} cliente(s) consultados no Londrisoft OS.`);
