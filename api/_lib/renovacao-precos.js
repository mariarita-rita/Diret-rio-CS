// Tabela de Preços 2026 para o Painel de Renovações — mesmos valores de
// tabela-precos-cs.html (que segue com a cópia dele para exibição). Ao mudar um
// preço lá, mude aqui também.
//
// Cada item do boleto do LondriConnect ("Basico Cloud", "Simplaz Prata",
// "Unique Premium", "Waipe - Time"...) é casado com uma linha da tabela por
// produtoDoItem(). O mínimo de cada linha segue a política da tabela:
//   padrao   -> tabela −15%      limite10 -> tabela −10% (Simplaz)
//   minFixo  -> valor fixo       sem      -> a própria tabela (sem desconto)
//   semMinimo/consulta/negociacao -> sem mínimo (null)

const PRECOS = {
  // Gestor: [anual, semestral], política e mínimo fixo (NF-e)
  'gestor-local-avancado': { nome: 'Gestor Local · Avançado', anual: 636.0, semestral: 955.0, pol: 'padrao' },
  'gestor-local-intermediario': { nome: 'Gestor Local · Intermediário', anual: 360.0, semestral: 585.0, pol: 'padrao' },
  'gestor-local-basico': { nome: 'Gestor Local · Básico', anual: 259.0, semestral: 390.0, pol: 'padrao' },
  'gestor-local-nfe': { nome: 'Gestor Local · NF-e', anual: 140.0, semestral: 120.0, pol: 'minFixo', min: 130.0 },
  'gestor-nuvem-avancado': { nome: 'Gestor Nuvem · Avançado', anual: 719.0, semestral: 1150.0, pol: 'padrao' },
  'gestor-nuvem-intermediario': { nome: 'Gestor Nuvem · Intermediário', anual: 419.0, semestral: 655.0, pol: 'padrao' },
  'gestor-nuvem-basico': { nome: 'Gestor Nuvem · Básico', anual: 299.0, semestral: 467.0, pol: 'padrao' },
  'gestor-nuvem-nfe': { nome: 'Gestor Nuvem · NF-e', anual: 169.0, semestral: 155.0, pol: 'minFixo', min: 148.0 },
  'gestor-local-usuario': { nome: 'Usuário adicional (Gestor Local)', anual: 19.9, pol: 'sem', usuario: true },
  'gestor-nuvem-usuario': { nome: 'Usuário adicional (Gestor Nuvem)', anual: 29.85, pol: 'sem', usuario: true },
  // Unique
  'unique-light': { nome: 'Unique · Light', anual: 238.7, pol: 'sem' },
  'unique-plus': { nome: 'Unique · Plus', anual: 447.0, pol: 'padrao' },
  'unique-premium': { nome: 'Unique · Premium', anual: 677.0, pol: 'padrao' },
  'unique-empresarial': { nome: 'Unique · Empresarial', anual: 447.0, pol: 'padrao' },
  // Simplaz (Empresário)
  'simplaz-bronze': { nome: 'Simplaz · Bronze', anual: 47.9, pol: 'limite10' },
  'simplaz-prata': { nome: 'Simplaz · Prata', anual: 95.9, pol: 'limite10' },
  'simplaz-ouro': { nome: 'Simplaz · Ouro', anual: 167.9, pol: 'limite10' },
  // Waipe
  'waipe-individual': { nome: 'Waipe · Individual', anual: 99.0, pol: 'semMinimo' },
  'waipe-time': { nome: 'Waipe · Time', anual: 249.0, pol: 'semMinimo' },
  // Bime App (por usuário)
  'bime-usuario': { nome: 'Bime App · Usuário', anual: 69.9, pol: 'sem', usuario: true },
};

const norm = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();

/** É item de usuário (aparece no card, mas vem desmarcado para reajuste). */
export function itemDeUsuario(nome) {
  return /\busuario|\busuarios|\bbime\b|\bmob\b|\bmobile\b|\bvendedor/.test(norm(nome));
}

/**
 * Chave da tabela para um item do boleto. null = produto fora da tabela.
 * @param {string} nome descrição do item no boleto
 * @param {{ nuvem?: boolean }} ctx se o cliente é nuvem (para usuário adicional sem "cloud" no nome)
 */
export function produtoDoItem(nome, ctx = {}) {
  const n = norm(nome);
  const nuvem = /\b(cloud|nuvem)\b/.test(n) ? true : /\blocal\b/.test(n) ? false : !!ctx.nuvem;
  const amb = nuvem ? 'nuvem' : 'local';
  if (/bime|vendedor externo/.test(n)) return 'bime-usuario';
  if (/usuario/.test(n) && /unique/.test(n)) return null; // Usuário Unique: sem preço na tabela
  if (/usuario/.test(n)) return `gestor-${amb}-usuario`;
  if (/simplaz/.test(n)) {
    if (/personaliz|diamante|contador/.test(n)) return null;
    if (/ouro/.test(n)) return 'simplaz-ouro';
    if (/prata/.test(n)) return 'simplaz-prata';
    if (/bronze/.test(n)) return 'simplaz-bronze';
    return null;
  }
  if (/unique/.test(n)) {
    if (/light|ligth/.test(n)) return 'unique-light';
    if (/premium/.test(n)) return 'unique-premium';
    if (/empresarial/.test(n)) return 'unique-empresarial';
    if (/plus/.test(n)) return 'unique-plus';
    return null;
  }
  if (/waipe/.test(n)) {
    if (/time/.test(n)) return 'waipe-time';
    if (/individual/.test(n)) return 'waipe-individual';
    return null;
  }
  if (/^(plano )?(nf-?e)\b/.test(n) || /\bnf-?e (cloud|nuvem|local)\b/.test(n)) return `gestor-${amb}-nfe`;
  if (/\bavancado\b/.test(n)) return `gestor-${amb}-avancado`;
  if (/\bintermediario\b/.test(n)) return `gestor-${amb}-intermediario`;
  if (/\bbasico\b/.test(n)) return `gestor-${amb}-basico`;
  return null;
}

/** Preço de tabela de uma chave para a vigência (meses). null se não houver. */
export function precoDeTabela(chave, mesesVigencia = 12) {
  const p = PRECOS[chave];
  if (!p) return null;
  if (mesesVigencia && mesesVigencia <= 6 && p.semestral) return p.semestral;
  return p.anual;
}

/** Mínimo de uma chave pela política da tabela (null = sem mínimo). */
export function minimoDeTabela(chave, mesesVigencia = 12, minimosConfig = {}) {
  if (minimosConfig && Number.isFinite(Number(minimosConfig[chave])) && Number(minimosConfig[chave]) > 0) {
    return Number(minimosConfig[chave]);
  }
  const p = PRECOS[chave];
  if (!p) return null;
  const t = precoDeTabela(chave, mesesVigencia);
  const r2 = (v) => Math.round(v * 100) / 100;
  if (p.pol === 'padrao') return r2(t * 0.85);
  if (p.pol === 'limite10') return r2(t * 0.9);
  if (p.pol === 'minFixo') return p.min;
  if (p.pol === 'sem') return t;
  return null;
}

export function nomeDaChave(chave) {
  return PRECOS[chave]?.nome || null;
}

/** Linhas da tabela (para a tela de configuração dos mínimos). */
export function linhasDaTabela(mesesVigencia = 12) {
  return Object.entries(PRECOS).filter(([, p]) => !p.usuario).map(([chave, p]) => ({
    chave,
    nome: p.nome,
    tabela: precoDeTabela(chave, mesesVigencia),
    minimoPadrao: minimoDeTabela(chave, mesesVigencia),
    politica: p.pol,
  }));
}

/** Nome do item como o LondriConnect escreve no boleto (é o que vai ao Forms). */
function itemDaChave(chave) {
  const g = chave.match(/^gestor-(local|nuvem)-(avancado|intermediario|basico|nfe|usuario)$/);
  if (g) {
    const plano = { avancado: 'Avancado', intermediario: 'Intermediario', basico: 'Basico', nfe: 'NFe', usuario: 'Usuario Adicional' }[g[2]];
    return `${plano} ${g[1] === 'nuvem' ? 'Cloud' : 'Local'}`;
  }
  if (chave === 'bime-usuario') return 'Bime App';
  return PRECOS[chave].nome.replace(' · ', chave.startsWith('waipe') ? ' - ' : ' ');
}

/** Produtos que a gestão pode incluir à mão no card. */
export function catalogoDeItens() {
  return Object.entries(PRECOS).map(([chave, p]) => ({ chave, item: itemDaChave(chave), tabela: p.anual, usuario: !!p.usuario }));
}

export const _interno = { PRECOS, norm };
