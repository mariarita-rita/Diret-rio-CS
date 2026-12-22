// Aba "Solicitações" do painel: abre análise (ClickUp), registra pedido de
// cancelamento (Painel de Cancelamentos) e envia pedidos ao financeiro e ao CS
// (Slack). Usa o token, o atendimento aberto e o $ de sidepanel.js.
//
// Um rascunho por atendimento do Huggy, guardado em chrome.storage.session
// (some ao fechar o navegador). Trocar de aba ou de atendimento não perde nada.
// Anexos não entram no rascunho (são grandes): ficam só enquanto o painel está aberto.

const MAX_ANEXOS = 3;
const MAX_BYTES_ANEXO = 1.5 * 1024 * 1024;

const TIPOS = {
  analise: { ajuda: 'Cria a tarefa em "Análises - ISSUE" (status novo pedido) no ClickUp.', botao: 'Abrir análise' },
  cancelamento: { ajuda: 'Cria o caso no Painel de Cancelamentos para o gerente de contas falar com o cliente. O cliente não recebe formulário agora.', botao: 'Registrar pedido' },
  financeiro: { ajuda: 'Envia para o canal #atend-financeiro no Slack. As respostas chegam na thread.', botao: 'Enviar ao financeiro' },
  squad: { ajuda: 'Envia a dúvida para o canal do squad no Slack: Gestor e Bime em #squad-gestor1, Unique em #squad-tech-unique. O CPF/CNPJ é opcional.', botao: 'Enviar para o squad' },
  comercial: { ajuda: 'Envia para o canal #sales-cs no Slack. Só para venda nova: não tem outro CNPJ contratado, ou tem e vai manter todos ativos. Troca, upgrade ou cancelamento de um CNPJ é com o gerente de contas. O CPF/CNPJ é opcional.', botao: 'Enviar para o Comercial' },
  cs: { ajuda: 'Envia para o canal #cs-e-atendimento no Slack. As respostas chegam na thread.', botao: 'Enviar ao CS' },
};
const PRODUTOS = ['Gestor', 'Unique', 'Simplaz', 'Bime', 'Analytics', 'IA', 'Workspace', 'Núcleo', 'Infra'];
const ASSUNTOS = {
  financeiro: [['boleto', '2ª via de boleto'], ['desbloqueio', 'Desbloqueio de acesso'], ['comprovante', 'Comprovante de pagamento para desbloqueio'], ['outro', 'Outro assunto financeiro']],
  cs: [['treinamento', 'Treinamento'], ['contato', 'Contato do gerente de contas'], ['negociacao', 'Negociação']],
};
const PRODUTOS_SQUAD = ['Gestor', 'Bime', 'Unique'];
const DOC_OPCIONAL = ['squad', 'comercial'];
const MODELO_ANALISE = '1. O que o usuário pretendia fazer? (A Jornada)\n\n2. O que ocorreu de errado? (O Sintoma)\n\n3. Como deveria ser o resultado? (A Regra)\n\n4. Abrangência:\n\n5. Testes realizados:\n\n6. Evidências e arquivos:';
// Campos que vêm do cadastro do cliente (trocam quando se busca outro CPF/CNPJ).
const CAMPOS_DO_CLIENTE = ['razao', 'idNucleo', 'versao', 'nrSerie', 'emailLogin', 'ambiente', 'produto', 'servicos'];
// Ambiente sugerido: Unique é sempre local; nos demais, plano Cloud/Nuvem = Nuvem, senão Local.
function ambienteSugerido(produto, c) {
  if (produto === 'Unique') return 'Local';
  if (/cloud|nuvem/i.test(c?.plano || '')) return 'Nuvem';
  return c?.plano || produto ? 'Local' : '';
}
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

let rascunhos = {}; // chave do atendimento -> rascunho
let clientes = {}; // chave do atendimento -> dados do cliente (só na memória do painel)
let anexos = {}; // "chave|tipo" -> [{ nome, mime, base64 }] (o print da análise não vai junto para o financeiro)
const chaveAnexos = (chave, tipo) => `${chave}|${tipo}`;
let abaAtual = 'assistente';
let enviandoSol = false;

const rascunhoAtual = () => (rascunhos[chaveAtual] ||= { tipo: null, doc: '', c: {} });
const clienteAtual = () => clientes[chaveAtual] || null;
async function salvarRascunhos() {
  await chrome.storage.session.set({ solicitacoesRascunhos: rascunhos }).catch(() => {});
}
function soDigitos(v) {
  return String(v || '').replace(/\D/g, '');
}
function formatarDoc(d) {
  d = soDigitos(d);
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return d;
}

// ── Abas ──────────────────────────────────────────────────────────────────
// Aba -> elementos que ela mostra. Situação e Análises são desenhadas por situacao.js.
const ABAS = { assistente: ['conversa', 'form', 'nova'], solicitacoes: ['solicitacoes'], situacao: ['situacao'], analises: ['analises'] };
function mostrarAba(aba) {
  if (!ABAS[aba]) aba = 'assistente';
  abaAtual = aba;
  for (const [nome, ids] of Object.entries(ABAS)) {
    const ativa = nome === aba;
    $(`aba-${nome}`).classList.toggle('ativa', ativa);
    $(`aba-${nome}`).setAttribute('aria-selected', String(ativa));
    for (const id of ids) $(id).hidden = !ativa;
  }
  if (aba === 'solicitacoes') desenharSolicitacao();
  if (aba === 'situacao' || aba === 'analises') window.situacaoMostrar?.(aba);
}
for (const nome of Object.keys(ABAS)) $(`aba-${nome}`).addEventListener('click', () => mostrarAba(nome));

// Chamados por sidepanel.js
window.solicitacoesLogado = async function () {
  $('abas').hidden = false;
  const salvo = await chrome.storage.session.get('solicitacoesRascunhos').catch(() => ({}));
  rascunhos = salvo.solicitacoesRascunhos && typeof salvo.solicitacoesRascunhos === 'object' ? salvo.solicitacoesRascunhos : {};
  mostrarAba(abaAtual);
};
window.solicitacoesDeslogado = function () {
  $('abas').hidden = true;
  $('solicitacoes').hidden = true;
  $('situacao').hidden = true;
  $('analises').hidden = true;
  window.situacaoDeslogado?.();
  window.driveLimpar?.();
  rascunhos = {};
  clientes = {};
  anexos = {};
  chrome.storage.session.remove('solicitacoesRascunhos').catch(() => {});
};
window.solicitacoesTrocouAtendimento = function () {
  if (abaAtual === 'solicitacoes') desenharSolicitacao();
  if (abaAtual === 'situacao' || abaAtual === 'analises') window.situacaoMostrar?.(abaAtual);
};
/** Documento do cliente deste atendimento já conhecido pela aba Solicitações. */
window.docDoAtendimento = () => soDigitos(clientes[chaveAtual]?.documento || rascunhos[chaveAtual]?.doc || '');
/** Perfil mudou (Huggy x CS Hub): aba ou tipo que saiu do perfil volta ao padrão. */
window.solicitacoesTrocouPerfil = function () {
  const r = rascunhos[chaveAtual];
  const botaoTipo = r?.tipo && document.querySelector(`.tipo[data-tipo="${r.tipo}"]`);
  if (botaoTipo?.classList.contains('fora-do-perfil')) {
    r.tipo = null;
    delete r.resultado;
  }
  if ($(`aba-${abaAtual}`)?.classList.contains('fora-do-perfil')) mostrarAba('assistente');
  else if (abaAtual === 'solicitacoes') desenharSolicitacao();
};
/** Cliente aberto pelo card do CS Hub (chave "cs-<CPF/CNPJ>"), ou null. */
function docDoCsHub() {
  const ctx = window.contextoDoPainel?.();
  return ctx?.origem === 'cshub' && ctx.id === chaveAtual ? String(ctx.doc || '') : null;
}

/** 'squad' ou 'comercial' quando o bloco do assistente começa com a linha de destino. */
window.destinoDoTexto = (texto) => {
  if (/^\s*d[úu]vida para o squad\s*:/i.test(texto)) return 'squad';
  if (/^\s*venda nova para o comercial/i.test(texto)) return 'comercial';
  return null;
};

/** Botão "Usar no formulário" das respostas do assistente. */
window.usarNoFormulario = function (texto) {
  const r = rascunhoAtual();
  // Dúvida para o squad e venda nova: a primeira linha diz o destino.
  const destino = window.destinoDoTexto(texto);
  if (destino) {
    const [primeira, ...resto] = texto.trim().split('\n');
    r.tipo = destino;
    delete r.resultado;
    r.c[destino === 'squad' ? 'duvida' : 'interesse'] = resto.join('\n').trim();
    if (destino === 'squad') r.c.produtoSquad = PRODUTOS_SQUAD.find((p) => new RegExp(`\\b${p}\\b`, 'i').test(primeira)) || '';
    salvarRascunhos();
    mostrarAba('solicitacoes');
    return;
  }
  // Texto com a estrutura de análise vai sempre para "Abrir análise"; o resto, para o tipo escolhido.
  if (/\(a jornada\)|\(o sintoma\)|\(a regra\)|abrang[êe]ncia|passo a passo|resultado esperado/i.test(texto)) r.tipo = 'analise';
  else if (!r.tipo) r.tipo = 'cancelamento';
  delete r.resultado;
  const campo = r.tipo === 'analise' ? 'descricao' : r.tipo === 'cancelamento' ? 'motivo' : 'detalhe';
  let corpo = texto.trim();
  // Na análise, o assistente manda o título na primeira linha ("Assunto: ...").
  const assunto = r.tipo === 'analise' && corpo.match(/^assunto:\s*(.+)\n+/i);
  if (assunto) {
    r.c.titulo = assunto[1].trim().slice(0, 120);
    corpo = corpo.slice(assunto[0].length).trim();
  }
  r.c[campo] = corpo;
  salvarRascunhos();
  mostrarAba('solicitacoes');
};

// ── Cliente ───────────────────────────────────────────────────────────────
async function buscarCliente({ doc, chat } = {}) {
  const chave = chaveAtual;
  const params = doc ? `doc=${encodeURIComponent(doc)}` : `chat=${encodeURIComponent(chat)}`;
  const docAnterior = clientes[chave]?.documento || rascunhos[chave]?.doc || '';
  clientes[chave] = { carregando: true };
  if (chave === chaveAtual) desenharCliente();
  try {
    const r = await fetch(`${API}?action=assistente-cliente&${params}`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) return sessaoExpirada();
    if (!r.ok) throw new Error(j.error || 'Não foi possível buscar o cliente.');
    clientes[chave] = j;
    const rasc = (rascunhos[chave] ||= { tipo: null, doc: '', c: {} });
    // Outro CPF/CNPJ: os dados do cliente anterior saem do rascunho e o formulário
    // volta a ser preenchido com o cadastro do documento buscado.
    if (j.documento && docAnterior && soDigitos(docAnterior) !== j.documento) {
      for (const k of CAMPOS_DO_CLIENTE) delete rasc.c[k];
    }
    if (j.documento) rasc.doc = j.documento;
    salvarRascunhos();
  } catch (e) {
    clientes[chave] = { erro: e.message || 'Falha de conexão.' };
  }
  if (chave === chaveAtual) desenharSolicitacao();
}
async function sessaoExpirada() {
  await chrome.storage.local.remove('assistenteToken');
  token = null;
  mostrarLogin();
}

function desenharCliente() {
  const caixa = $('sol-cliente');
  const r = rascunhoAtual();
  const c = clienteAtual();
  $('sol-doc').value = r.doc ? formatarDoc(r.doc) : '';
  caixa.innerHTML = '';
  if (!c) {
    caixa.innerHTML = '<span class="pequeno">Digite o CPF/CNPJ e clique em Buscar.</span>';
    return;
  }
  if (c.carregando) {
    caixa.innerHTML = '<span class="pequeno">Buscando o cliente…</span>';
    return;
  }
  if (c.erro) {
    caixa.appendChild(Object.assign(document.createElement('div'), { className: 'alerta', textContent: c.erro }));
    return;
  }
  if (c.aviso) caixa.appendChild(Object.assign(document.createElement('div'), { className: 'pequeno', textContent: c.aviso }));
  if (!c.documento) return;
  if (!c.encontrado) {
    caixa.appendChild(Object.assign(document.createElement('div'), { className: 'alerta', textContent: 'Documento não encontrado no cadastro (LondriConnect). Confira o número.' }));
    return;
  }
  const razao = Object.assign(document.createElement('div'), { className: 'razao', textContent: c.razao });
  const partes = [
    c.idNucleo ? `ID Núcleo ${c.idNucleo}` : '',
    c.situacao,
    c.plano ? `Plano ${c.plano}` : '',
    c.gerente ? `Gerente: ${c.gerente}` : 'Sem gerente na Carteira',
  ].filter(Boolean);
  const meta = Object.assign(document.createElement('div'), { className: 'meta', textContent: partes.join(' · ') });
  const serv = Object.assign(document.createElement('div'), { className: 'meta', textContent: c.servicos?.length ? `Serviços: ${c.servicos.join(', ')}` : '' });
  caixa.append(razao, meta, serv);
  if (c.fonte === 'huggy') caixa.appendChild(Object.assign(document.createElement('div'), { className: 'meta', textContent: 'Identificado pelo contato do Huggy.' }));
  if (c.cancelamentoAberto) {
    caixa.appendChild(Object.assign(document.createElement('div'), {
      className: 'alerta',
      textContent: `Já existe caso de cancelamento aberto (etapa: ${c.cancelamentoAberto.etapa}). Um novo pedido vira comentário nesse caso.`,
    }));
  }
}

// ── Formulários ───────────────────────────────────────────────────────────
function el(tag, props = {}, filhos = []) {
  const e = Object.assign(document.createElement(tag), props);
  for (const f of [].concat(filhos)) if (f) e.append(f);
  return e;
}
function campo(rotulo, controle, opcional) {
  const id = `sc-${Math.random().toString(36).slice(2, 8)}`;
  controle.id = id;
  const lab = el('label', { htmlFor: id, textContent: rotulo });
  if (opcional) lab.append(' ', el('span', { className: 'opcional', textContent: '(opcional)' }));
  return el('div', { className: 'campo' }, [lab, controle]);
}
function ligar(controle, chave, padrao = '') {
  const r = rascunhoAtual();
  const v = r.c[chave];
  if (controle.type === 'checkbox') controle.checked = v ?? padrao;
  else controle.value = v ?? padrao;
  if (r.c[chave] === undefined && padrao !== '') r.c[chave] = padrao;
  controle.addEventListener(controle.tagName === 'SELECT' || controle.type === 'checkbox' ? 'change' : 'input', () => {
    r.c[chave] = controle.type === 'checkbox' ? controle.checked : controle.value;
    salvarRascunhos();
  });
  return controle;
}
function selecao(opcoes, chave, padrao) {
  const s = el('select');
  for (const o of opcoes) {
    const [valor, rotulo] = Array.isArray(o) ? o : [o, o];
    s.append(el('option', { value: valor, textContent: rotulo }));
  }
  return ligar(s, chave, padrao);
}
function texto(chave, padrao, props = {}) {
  return ligar(el('input', { type: 'text', ...props }), chave, padrao);
}
function area(chave, props = {}) {
  return ligar(el('textarea', props), chave, '');
}

function camposAnalise(caixa, c) {
  // Mesmos campos do formulário "Solicitação de Análise" do ClickUp (* = obrigatório lá).
  caixa.append(
    el('div', { className: 'bloco-titulo', textContent: 'Cliente' }),
    campo('Razão social *', texto('razao', c?.razao || '', { maxLength: 160 })),
    el('div', { className: 'dupla' }, [
      campo('CPF/CNPJ', el('input', { type: 'text', value: formatarDoc(rascunhoAtual().doc), readOnly: true, title: 'Vem do campo Cliente, no topo' })),
      campo('ID Núcleo', texto('idNucleo', c?.idNucleo ? String(c.idNucleo) : '', { inputMode: 'numeric', maxLength: 12 })),
    ]),
    el('div', {
      className: 'conferir',
      textContent: 'Confira com o cliente se é este CPF/CNPJ que está com o problema. Quem tem mais de uma empresa pode estar falando de outra. Se for outro, digite o documento no campo Cliente, no topo, e clique em Buscar: os dados do formulário são trocados.',
    }),
    el('div', { className: 'bloco-titulo', textContent: 'Problema' }),
    campo('Assunto (título do problema) *', texto('titulo', '', { maxLength: 120, placeholder: 'Ex.: erro ao emitir NF-e de devolução' })),
    campo('Descrição do problema *', area('descricao', { className: 'grande', maxLength: 8000, placeholder: MODELO_ANALISE })),
  );
  const r = rascunhoAtual();
  if (!r.c.descricao) {
    const b = el('button', { type: 'button', className: 'link', textContent: 'Inserir modelo da descrição' });
    b.addEventListener('click', () => {
      r.c.descricao = MODELO_ANALISE;
      salvarRascunhos();
      desenharSolicitacao();
    });
    caixa.append(el('div', { className: 'campo' }, b));
  }
  caixa.append(
    el('div', { className: 'bloco-titulo', textContent: 'Contato do cliente' }),
    el('p', { className: 'pequeno', textContent: 'Confirme com o cliente: o retorno da análise vai por e-mail e as orientações podem ir pelo WhatsApp.' }),
    campo('Nome do contato *', texto('quemRelatou', c?.contato || '', { maxLength: 120 })),
    el('div', { className: 'dupla' }, [
      campo('E-mail do contato *', texto('contatoEmail', '', { type: 'email', maxLength: 160 })),
      campo('WhatsApp com DDD *', texto('contatoWhats', '', { inputMode: 'tel', maxLength: 20, placeholder: '(43) 99999-9999' })),
    ]),
  );
  caixa.append(
    el('div', { className: 'bloco-titulo', textContent: 'Sistema' }),
    el('div', { className: 'dupla' }, [
      campo('Versão do sistema', texto('versao', c?.versao || '', { maxLength: 60 })),
      campo('Nº de série', texto('nrSerie', c?.nrSerie || '', { maxLength: 60 })),
    ]),
    campo('E-mail de login', texto('emailLogin', c?.emailLogin || '', { maxLength: 160 })),
    el('div', {
      className: 'conferir',
      textContent: 'Confirme com o cliente o e-mail que ele usa para entrar no sistema. Este é o e-mail do cadastro, que nem sempre é o do login.',
    }),
  );
  const selProduto = selecao([['', 'Escolha…'], ...PRODUTOS], 'produto', c?.produto || '');
  const selAmbiente = selecao([['', 'Escolha…'], 'Nuvem', 'Local'], 'ambiente', ambienteSugerido(r.c.produto ?? c?.produto, c));
  // Trocou o produto: o ambiente acompanha (Unique = Local; demais pelo plano).
  selProduto.addEventListener('change', () => {
    const sug = ambienteSugerido(selProduto.value, c);
    if (sug) {
      selAmbiente.value = sug;
      r.c.ambiente = sug;
      salvarRascunhos();
    }
  });
  caixa.append(
    el('div', { className: 'dupla' }, [campo('Ambiente *', selAmbiente), campo('Produto de análise *', selProduto)]),
    el('div', { className: 'bloco-titulo', textContent: 'Classificação' }),
    el('div', { className: 'dupla' }, [
      campo('Prioridade *', selecao([['', 'Escolha…'], 'Urgente', 'Alta', 'Normal', 'Baixa'], 'prioridade', 'Normal')),
      campo('Tipo de solicitação *', selecao([['', 'Escolha…'], 'Análise', 'Bug', 'Tarefa'], 'tipoSolicitacao', 'Análise')),
    ]),
    campo('Origem da solicitação *', selecao(['Atendimento', 'Acompanhamento CS', 'Implantação', 'Comercial'], 'origemAnalise', 'Atendimento')),
    el('p', { className: 'pequeno', textContent: `Solicitante da análise: ${nomeUsuario || 'você'} (quem está logado na extensão).` }),
  );

  campoAnexos(caixa, 'analise', 'Prints do caminho, dos filtros e do erro (até 3, imagem ou PDF, 1,5 MB cada). Sem print, justifique na descrição. Backup, TXT, XML ou vídeo: use "Enviar arquivo grande", abaixo.');
  window.campoArquivoGrande(caixa);
}

/** Anexos pequenos (imagem ou PDF), guardados só enquanto o painel está aberto. */
function campoAnexos(caixa, tipo, ajuda, obrigatorio) {
  const chave = chaveAnexos(chaveAtual, tipo);
  const lista = el('div', { className: 'anexos-lista' });
  const desenharLista = () => {
    const a = anexos[chave] || [];
    lista.textContent = a.length ? a.map((x) => x.nome).join(', ') : ajuda;
  };
  const input = el('input', { type: 'file', multiple: true, accept: 'image/png,image/jpeg,image/webp,image/gif,application/pdf' });
  input.addEventListener('change', async () => {
    const lst = (anexos[chave] ||= []);
    for (const f of input.files) {
      if (lst.length >= MAX_ANEXOS) break;
      if (f.size > MAX_BYTES_ANEXO) {
        mostrarErroSol(`"${f.name}" passa de 1,5 MB.`);
        continue;
      }
      const base64 = await new Promise((ok, falha) => {
        const leitor = new FileReader();
        leitor.onload = () => ok(String(leitor.result).split(',')[1] || '');
        leitor.onerror = falha;
        leitor.readAsDataURL(f);
      });
      lst.push({ nome: f.name, mime: f.type, base64 });
    }
    input.value = '';
    desenharLista();
  });
  const limpar = el('button', { type: 'button', className: 'link', textContent: 'Remover anexos' });
  limpar.addEventListener('click', () => { anexos[chave] = []; desenharLista(); });
  const rot = el('div', { className: 'rotulo', textContent: obrigatorio ? 'Anexos *' : 'Anexos ' });
  if (!obrigatorio) rot.append(el('span', { className: 'opcional', textContent: '(opcional)' }));
  caixa.append(el('div', { className: 'campo' }, [rot, input, lista, limpar]));
  desenharLista();
}

function camposCancelamento(caixa, c) {
  const r = rascunhoAtual();
  r.c.origem ||= 'atendimento';
  const origem = el('div', { className: 'marcas' });
  for (const [valor, rotulo] of [['atendimento', 'Mencionou no atendimento'], ['interno', 'Pedido de outro setor']]) {
    const i = el('input', { type: 'radio', name: 'sol-origem', value: valor, checked: r.c.origem === valor });
    i.addEventListener('change', () => { r.c.origem = valor; salvarRascunhos(); desenharSolicitacao(); });
    origem.append(el('label', {}, [i, rotulo]));
  }
  caixa.append(el('div', { className: 'campo' }, [el('div', { className: 'rotulo', textContent: 'Como chegou o pedido' }), origem]));
  if (r.c.origem === 'interno') caixa.append(campo('Setor *', texto('setor', '', { maxLength: 60, placeholder: 'Ex.: Financeiro (ligação do cliente)' })));

  const lista = ['Todos', ...((c && c.servicos) || [])];
  r.c.servicos ||= [];
  const marcas = el('div', { className: 'marcas' });
  for (const s of lista) {
    const i = el('input', { type: 'checkbox', value: s, checked: r.c.servicos.includes(s) });
    i.addEventListener('change', () => {
      const set = new Set(r.c.servicos);
      if (i.checked) set.add(s); else set.delete(s);
      r.c.servicos = [...set];
      salvarRascunhos();
    });
    marcas.append(el('label', {}, [i, s]));
  }
  const rotS = el('div', { className: 'rotulo', textContent: 'Serviços citados ' });
  rotS.append(el('span', { className: 'opcional', textContent: '(opcional)' }));
  caixa.append(el('div', { className: 'campo' }, [rotS, marcas]));
  if (!c?.servicos?.length) caixa.append(el('p', { className: 'pequeno', textContent: 'Busque o cliente para listar os serviços do cadastro.' }));
  caixa.append(campo('O que o cliente disse / motivo', area('motivo', { maxLength: 4000, placeholder: 'Ex.: disse que vai trocar de sistema por causa do preço; citou só o Unique.' }), true));
  caixa.append(el('p', { className: 'pequeno', textContent: 'O gerente de contas recebe o caso e entra em contato. Se o cliente quiser formalizar, ele confirma depois por um link, sem refazer o formulário.' }));
}

function camposSquad(caixa) {
  caixa.append(
    campo('Produto *', selecao([['', 'Escolha…'], ...PRODUTOS_SQUAD], 'produtoSquad', '')),
    campo('Dúvida *', area('duvida', { className: 'grande', maxLength: 3000, placeholder: 'A pergunta em uma frase. Depois: tela e caminho, o que o cliente precisa fazer, o que você já verificou e a mensagem de erro, se houver.' })),
    el('p', { className: 'pequeno', textContent: 'Quer ajuda para escrever? Peça ao assistente: "escreve a dúvida para o squad". Erro já confirmado no sistema vai por análise.' }),
  );
}

function camposComercial(caixa, c) {
  caixa.append(
    campo('Nome de quem quer contratar *', texto('leadNome', c?.contato || '', { maxLength: 120 })),
    el('div', { className: 'dupla' }, [
      campo('WhatsApp com DDD *', texto('leadWhats', '', { inputMode: 'tel', maxLength: 20, placeholder: '(43) 99999-9999' })),
      campo('Empresa', texto('leadEmpresa', '', { maxLength: 160 })),
    ]),
    campo('O que quer contratar *', area('interesse', { maxLength: 3000, placeholder: 'Ex.: abriu uma segunda loja e quer o Gestor para o CNPJ novo, mantendo o atual.' })),
  );
}

function camposSlack(caixa, tipo, c) {
  const selAssunto = selecao([['', 'Escolha…'], ...ASSUNTOS[tipo]], 'assunto', '');
  if (tipo === 'financeiro') selAssunto.addEventListener('change', () => desenharSolicitacao());
  caixa.append(
    campo('Assunto *', selAssunto),
    campo('Detalhe *', area('detalhe', { maxLength: 3000, placeholder: tipo === 'financeiro' ? 'Ex.: cliente pediu 2ª via do boleto de dezembro com novo vencimento.' : 'Ex.: cliente quer treinamento do módulo fiscal para 2 usuários.' })),
  );
  if (tipo === 'financeiro') {
    const comprovante = rascunhoAtual().c.assunto === 'comprovante';
    campoAnexos(caixa, 'financeiro', comprovante ? 'Comprovante em imagem ou PDF (até 3, 1,5 MB cada). Vai na thread da mensagem.' : 'Imagem ou PDF (até 3, 1,5 MB cada). Vai na thread da mensagem.', comprovante);
  }
  const u = ligar(el('input', { type: 'checkbox' }), 'urgente', false);
  caixa.append(el('label', { className: 'campo', style: 'flex-direction:row;align-items:center;gap:6px;font-size:12px' }, [u, 'Urgente']));
  if (tipo === 'cs' && c?.gerente) caixa.append(el('p', { className: 'pequeno', textContent: `Gerente de contas: ${c.gerente}.` }));
}

function desenharSolicitacao() {
  if ($('solicitacoes').hidden) return;
  const r = rascunhoAtual();
  const c = clienteAtual();
  // Cliente aberto pelo card do CS Hub: o CPF/CNPJ já vem do card.
  const docCs = docDoCsHub();
  if (docCs && !r.doc) {
    r.doc = docCs;
    salvarRascunhos();
  }
  // Primeira vez neste atendimento do Huggy: identifica o cliente pelo chat.
  if (!c && chaveAtual !== LIVRE && !r.doc && !chaveAtual.startsWith('cs-')) {
    buscarCliente({ chat: chaveAtual });
    return;
  }
  if (!c && r.doc && soDigitos(r.doc).length >= 11) {
    buscarCliente({ doc: r.doc });
    return;
  }
  desenharCliente();
  document.querySelectorAll('.tipo').forEach((b) => {
    const ativo = b.dataset.tipo === r.tipo;
    b.classList.toggle('ativo', ativo);
    b.setAttribute('aria-checked', String(ativo));
  });
  $('sol-tipo-ajuda').textContent = r.tipo ? TIPOS[r.tipo].ajuda : 'Escolha o que precisa abrir.';
  $('sol-form').hidden = !r.tipo;
  $('sol-erro').hidden = true;
  const caixa = $('sol-campos');
  caixa.innerHTML = '';
  if (!r.tipo) return;
  $('sol-enviar').textContent = TIPOS[r.tipo].botao;
  const dados = c && c.encontrado ? c : null;
  if (r.tipo === 'analise') camposAnalise(caixa, dados);
  else if (r.tipo === 'cancelamento') camposCancelamento(caixa, dados);
  else if (r.tipo === 'squad') camposSquad(caixa);
  else if (r.tipo === 'comercial') camposComercial(caixa, dados);
  else camposSlack(caixa, r.tipo, dados);
  if (r.tipo === 'analise') driveDesenhar(chaveAtual);
  if (r.resultado) mostrarOk(r.resultado);
  else $('sol-ok').hidden = true;
}

function mostrarErroSol(t) {
  $('sol-erro').textContent = t;
  $('sol-erro').hidden = !t;
}
function mostrarOk(res) {
  const box = $('sol-ok');
  box.innerHTML = '';
  box.append(el('div', { textContent: res.texto }));
  if (res.link) box.append(el('a', { href: res.link, target: '_blank', rel: 'noopener noreferrer', textContent: res.rotuloLink || 'Abrir' }));
  box.hidden = false;
}

// ── Envio ─────────────────────────────────────────────────────────────────
function validar(r) {
  const c = r.c;
  const nDoc = soDigitos(r.doc).length;
  if (nDoc !== 11 && nDoc !== 14 && !(DOC_OPCIONAL.includes(r.tipo) && !nDoc)) return 'Informe e busque o CPF/CNPJ do cliente.';
  if (r.tipo === 'squad') {
    if (!c.produtoSquad) return 'Escolha o produto da dúvida.';
    if (String(c.duvida || '').trim().length < 15) return 'Escreva a dúvida com mais detalhes.';
  }
  if (r.tipo === 'comercial') {
    if (String(c.leadNome || '').trim().length < 2) return 'Informe o nome de quem quer contratar.';
    const f = soDigitos(c.leadWhats).length;
    if (f < 10 || f > 13) return 'Informe o WhatsApp com DDD.';
    if (String(c.interesse || '').trim().length < 5) return 'Conte o que a pessoa quer contratar.';
  }
  if (r.tipo === 'analise') {
    if (!String(c.razao || clienteAtual()?.razao || '').trim()) return 'Informe a razão social.';
    if (String(c.titulo || '').trim().length < 5) return 'Escreva o assunto (título do problema).';
    if (String(c.descricao || '').trim().length < 20 || String(c.descricao || '').trim() === MODELO_ANALISE) return 'Descreva o problema com mais detalhes.';
    if (String(c.quemRelatou || '').trim().length < 2) return 'Informe o nome do contato do cliente.';
    if (!RE_EMAIL.test(String(c.contatoEmail || '').trim())) return 'Informe um e-mail válido do contato (confirme com o cliente).';
    const whats = soDigitos(c.contatoWhats);
    if (whats.length < 10 || whats.length > 13) return 'Informe o WhatsApp do contato com DDD.';
    if (!c.ambiente) return 'Escolha o ambiente.';
    if (!c.produto) return 'Escolha o produto de análise.';
    if (!c.prioridade) return 'Escolha a prioridade.';
    if (!c.tipoSolicitacao) return 'Escolha o tipo de solicitação.';
  }
  if (r.tipo === 'cancelamento' && c.origem === 'interno' && !String(c.setor || '').trim()) return 'Informe de qual setor veio o pedido.';
  if ((r.tipo === 'financeiro' || r.tipo === 'cs') && !c.assunto) return 'Escolha o assunto.';
  if ((r.tipo === 'financeiro' || r.tipo === 'cs') && String(c.detalhe || '').trim().length < 5) return 'Descreva a solicitação.';
  if (r.tipo === 'financeiro' && c.assunto === 'comprovante' && !anexos[chaveAnexos(chaveAtual, 'financeiro')]?.length) return 'Anexe o comprovante de pagamento.';
  return null;
}

async function enviarSolicitacao(ev) {
  ev.preventDefault();
  if (enviandoSol) return;
  const r = rascunhoAtual();
  const chave = chaveAtual;
  const problema = validar(r);
  if (problema) return mostrarErroSol(problema);
  if (r.tipo === 'analise' && window.driveEmAndamento(chave)) return mostrarErroSol('Espere o arquivo terminar de subir para o Drive ou cancele o envio.');
  mostrarErroSol('');
  // Link e nº do chat só quando a solicitação sai de um atendimento do Huggy.
  const ctx = window.contextoDoPainel?.();
  const doHuggy = chave !== LIVRE && ctx?.origem === 'huggy' && ctx.id === chave;
  const huggyUrl = doHuggy ? ctx.url || '' : '';
  const corpo = { tipo: r.tipo, doc: soDigitos(r.doc), huggyUrl, ...r.c };
  if (r.tipo === 'analise') {
    if (doHuggy) corpo.huggyId = String(chave);
  }
  if (r.tipo === 'analise' || r.tipo === 'financeiro') corpo.anexos = anexos[chaveAnexos(chave, r.tipo)] || [];
  if (r.tipo === 'cancelamento') corpo.servicos = r.c.servicos || [];
  if (r.tipo === 'financeiro' || r.tipo === 'cs') corpo.urgente = r.c.urgente === true;

  enviandoSol = true;
  const btn = $('sol-enviar');
  const rotulo = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Enviando…';
  try {
    const resp = await fetch(`${API}?action=assistente-solicitar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(corpo),
    });
    const j = await resp.json().catch(() => ({}));
    if (resp.status === 401) return sessaoExpirada();
    if (!resp.ok || !j.ok) throw new Error(j.error || 'Não foi possível enviar.');
    let res;
    if (j.tipo === 'analise') {
      res = {
        texto: `Análise aberta no ClickUp.${j.anexosFalharam ? ` ${j.anexosFalharam} anexo(s) não subiram; anexe direto no card.` : ''}${j.solicitante ? '' : ' O Solicitante não foi preenchido (seu e-mail não tem usuário no ClickUp): preencha no card.'}`,
        link: j.link,
        rotuloLink: 'Abrir no ClickUp',
      };
    } else if (j.tipo === 'cancelamento') {
      res = { texto: j.existente ? 'O cliente já tinha caso aberto: o pedido foi registrado como comentário nele.' : `Caso criado no Painel de Cancelamentos${j.gerente ? ` para ${j.gerente}` : ''}.`, link: 'https://diretoriocs.vercel.app/cancelamentos.html', rotuloLink: 'Abrir o painel' };
    } else {
      res = { texto: `Enviado ao Slack${j.canal ? ` (${j.canal})` : ''}.${j.anexosFalharam ? ` ${j.anexosFalharam} anexo(s) não subiram: abra a mensagem no Slack e anexe na thread.` : ''}${j.marcado ? ' Você foi marcado na mensagem e será avisado das respostas.' : ''}`, link: j.link, rotuloLink: 'Abrir no Slack' };
    }
    // Rascunho limpo; o resultado fica visível até a próxima solicitação.
    rascunhos[chave] = { tipo: r.tipo, doc: r.doc, c: {}, resultado: res };
    anexos[chaveAnexos(chave, r.tipo)] = [];
    salvarRascunhos();
    if (chave === chaveAtual) desenharSolicitacao();
  } catch (e) {
    if (chave === chaveAtual) mostrarErroSol(e.message || 'Falha de conexão. Tente de novo.');
  } finally {
    enviandoSol = false;
    btn.disabled = false;
    btn.textContent = rotulo;
  }
}

// ── Eventos ───────────────────────────────────────────────────────────────
document.querySelectorAll('.tipo').forEach((b) => b.addEventListener('click', () => {
  const r = rascunhoAtual();
  if (r.tipo !== b.dataset.tipo) {
    r.tipo = b.dataset.tipo;
    delete r.resultado;
    salvarRascunhos();
  }
  desenharSolicitacao();
}));
$('sol-buscar').addEventListener('click', () => {
  const d = soDigitos($('sol-doc').value);
  if (d.length !== 11 && d.length !== 14) return mostrarErroSol('CPF tem 11 dígitos e CNPJ, 14.');
  rascunhoAtual().doc = d;
  salvarRascunhos();
  buscarCliente({ doc: d });
});
$('sol-doc').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); $('sol-buscar').click(); } });
$('sol-form').addEventListener('submit', enviarSolicitacao);
$('sol-limpar').addEventListener('click', () => {
  const r = rascunhoAtual();
  window.driveLimpar(chaveAtual);
  rascunhos[chaveAtual] = { tipo: r.tipo, doc: r.doc, c: {} };
  if (r.tipo) anexos[chaveAnexos(chaveAtual, r.tipo)] = [];
  salvarRascunhos();
  desenharSolicitacao();
});
