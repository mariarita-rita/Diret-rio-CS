// Botão "Enviar arquivo grande" da análise: backup, vídeo, TXT e XML vão DIRETO
// do navegador para o Google Drive, em partes, e o link entra na análise.
//
// O servidor só abre o envio (assistente-enviar-drive) e devolve uma URL do
// Google que vale para aquele arquivo. Queda de internet no meio: o envio
// continua de onde parou. Fechar o painel cancela o que está em andamento.
//
// Arquivo pronto fica no rascunho (c.arquivosDrive). Usa $, API, token e
// chaveAtual de sidepanel.js; el, rascunhos e salvarRascunhos de solicitacoes.js.

const DRIVE_MAX_BYTES = 5 * 1024 * 1024 * 1024;
const DRIVE_MAX_ARQUIVOS = 10;
const DRIVE_PARTE = 16 * 1024 * 1024; // o Google exige múltiplo de 256 KB
const DRIVE_TENTATIVAS = 6;

let enviosDrive = {}; // chave do atendimento -> [{ nome, tamanho, enviado, erro, cancelado, xhr }]

function driveTamanho(b) {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(b / 1024))} KB`;
}

/** PUT na URL do envio. Resolve { status, corpo, range }; status 0 = sem conexão. */
function drivePut(envio, url, parte, faixa, aoAndar) {
  return new Promise((ok) => {
    const xhr = new XMLHttpRequest();
    envio.xhr = xhr;
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Range', faixa);
    if (aoAndar) xhr.upload.onprogress = (ev) => aoAndar(ev.loaded);
    xhr.onload = () => {
      let corpo = null;
      try { corpo = JSON.parse(xhr.responseText); } catch { /* 308 vem sem corpo */ }
      ok({ status: xhr.status, corpo, range: xhr.getResponseHeader('Range') });
    };
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => ok({ status: 0, corpo: null, range: null });
    xhr.send(parte);
  });
}
/** Próximo byte que o Google espera ("bytes=0-1023" -> 1024; sem Range -> 0). */
const driveProximo = (range) => (/-(\d+)$/.test(range || '') ? Number(range.match(/-(\d+)$/)[1]) + 1 : 0);

async function driveMandar(envio, arquivo, url, aoAndar) {
  let inicio = 0;
  let falhas = 0;
  let consultar = false; // depois de uma falha, pergunta ao Google até onde chegou
  for (;;) {
    if (envio.cancelado) throw new Error('cancelado');
    const base = inicio;
    const fim = Math.min(inicio + DRIVE_PARTE, arquivo.size);
    const r = consultar
      ? await drivePut(envio, url, null, `bytes */${arquivo.size}`)
      : await drivePut(envio, url, arquivo.slice(inicio, fim), `bytes ${inicio}-${fim - 1}/${arquivo.size}`, (n) => aoAndar(base + n));
    if (envio.cancelado) throw new Error('cancelado');
    if (r.status === 200 || r.status === 201) {
      if (!r.corpo?.id) throw new Error('O Google não confirmou o arquivo. Tente de novo.');
      return r.corpo;
    }
    if (r.status === 308) {
      const proximo = driveProximo(r.range);
      if (proximo > inicio) falhas = 0;
      else if (!consultar && (falhas += 1) >= DRIVE_TENTATIVAS) throw new Error('O envio não avançou. Tente de novo.');
      inicio = proximo;
      consultar = false;
      aoAndar(inicio);
      continue;
    }
    if (r.status === 0 || r.status === 429 || r.status >= 500) {
      falhas += 1;
      if (falhas >= DRIVE_TENTATIVAS) throw new Error('A conexão caiu durante o envio. Tente de novo.');
      await new Promise((ok) => setTimeout(ok, Math.min(30000, 1000 * 2 ** falhas)));
      consultar = true;
      continue;
    }
    throw new Error('O Google Drive recusou o arquivo. Tente de novo.');
  }
}

async function driveEnviar(chave, arquivo) {
  const r = (rascunhos[chave] ||= { tipo: 'analise', doc: '', c: {} });
  const envio = { nome: arquivo.name, tamanho: arquivo.size, enviado: 0 };
  (enviosDrive[chave] ||= []).push(envio);
  driveDesenhar(chave);
  try {
    if (!arquivo.size) throw new Error('O arquivo está vazio.');
    if (arquivo.size > DRIVE_MAX_BYTES) throw new Error('Passa de 5 GB.');
    const resp = await fetch(`${API}?action=assistente-enviar-drive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ doc: soDigitos(r.doc), razao: r.c.razao || clientes[chave]?.razao || '', nome: arquivo.name, mime: arquivo.type, tamanho: arquivo.size }),
    });
    const j = await resp.json().catch(() => ({}));
    if (resp.status === 401) {
      driveTirar(chave, envio);
      return sessaoExpirada();
    }
    if (!resp.ok || !j.url) throw new Error(j.error || 'Não foi possível abrir o envio.');
    const pronto = await driveMandar(envio, arquivo, j.url, (n) => {
      envio.enviado = Math.min(n, arquivo.size);
      driveDesenhar(chave);
    });
    driveTirar(chave, envio);
    const rasc = (rascunhos[chave] ||= { tipo: 'analise', doc: '', c: {} });
    (rasc.c.arquivosDrive ||= []).push({ id: pronto.id, nome: arquivo.name, tamanho: arquivo.size });
    salvarRascunhos();
  } catch (e) {
    if (envio.cancelado) driveTirar(chave, envio);
    else envio.erro = e.message || 'Falha no envio.';
  }
  driveDesenhar(chave);
}

function driveTirar(chave, envio) {
  enviosDrive[chave] = (enviosDrive[chave] || []).filter((x) => x !== envio);
}
function driveCancelar(chave, envio) {
  envio.cancelado = true;
  envio.xhr?.abort();
  driveTirar(chave, envio);
  driveDesenhar(chave);
}

function driveDesenhar(chave) {
  if (chave !== chaveAtual) return;
  const lista = document.getElementById('sol-drive-lista');
  if (!lista) return;
  lista.textContent = '';
  const prontos = rascunhos[chave]?.c?.arquivosDrive || [];
  for (const a of prontos) {
    const tirar = el('button', { type: 'button', className: 'link', textContent: 'Tirar', title: 'Tira o link da análise. O arquivo continua no Drive.' });
    tirar.addEventListener('click', () => {
      const c = rascunhos[chave].c;
      c.arquivosDrive = c.arquivosDrive.filter((x) => x !== a);
      salvarRascunhos();
      driveDesenhar(chave);
    });
    lista.append(el('div', { className: 'drive-item' }, [
      el('span', { className: 'drive-nome', textContent: `✓ ${a.nome} (${driveTamanho(a.tamanho)})`, title: a.nome }), tirar,
    ]));
  }
  for (const e of enviosDrive[chave] || []) {
    const sair = el('button', { type: 'button', className: 'link', textContent: e.erro ? 'Fechar' : 'Cancelar' });
    sair.addEventListener('click', () => driveCancelar(chave, e));
    const pct = e.tamanho ? Math.floor((e.enviado / e.tamanho) * 100) : 0;
    lista.append(el('div', { className: 'drive-item' }, [
      el('span', { className: 'drive-nome', textContent: e.nome, title: e.nome }),
      e.erro ? null : el('span', { textContent: `${pct}% de ${driveTamanho(e.tamanho)}` }),
      sair,
    ]));
    if (e.erro) lista.append(el('div', { className: 'drive-erro', textContent: e.erro }));
    else lista.append(el('progress', { max: 100, value: pct }));
  }
}

// Chamados por solicitacoes.js
window.driveEmAndamento = (chave) => (enviosDrive[chave] || []).some((e) => !e.erro);
window.driveLimpar = function (chave) {
  for (const k of chave === undefined ? Object.keys(enviosDrive) : [chave]) {
    for (const e of [...(enviosDrive[k] || [])]) driveCancelar(k, e);
    delete enviosDrive[k];
  }
};
window.campoArquivoGrande = function (caixa) {
  const chave = chaveAtual;
  const input = el('input', { type: 'file', multiple: true, hidden: true });
  const botao = el('button', { type: 'button', className: 'secundario', textContent: 'Enviar arquivo grande' });
  botao.addEventListener('click', () => {
    mostrarErroSol('');
    if (soDigitos(rascunhos[chave]?.doc).length < 11) return mostrarErroSol('Informe o CPF/CNPJ do cliente, no topo, antes de enviar o arquivo.');
    input.click();
  });
  input.addEventListener('change', () => {
    const ja = (rascunhos[chave]?.c?.arquivosDrive || []).length + (enviosDrive[chave] || []).filter((e) => !e.erro).length;
    const escolhidos = [...input.files];
    input.value = '';
    if (ja + escolhidos.length > DRIVE_MAX_ARQUIVOS) return mostrarErroSol(`São até ${DRIVE_MAX_ARQUIVOS} arquivos grandes por análise.`);
    for (const f of escolhidos) driveEnviar(chave, f);
  });
  const rot = el('div', { className: 'rotulo', textContent: 'Arquivos grandes ' });
  rot.append(el('span', { className: 'opcional', textContent: '(opcional)' }));
  caixa.append(el('div', { className: 'campo' }, [
    rot,
    el('div', {}, [botao, input]),
    el('p', { className: 'pequeno', textContent: 'Backup, vídeo, TXT ou XML, até 5 GB cada. Vai para o Google Drive e o link entra na análise. Não feche o painel durante o envio.' }),
    el('div', { id: 'sol-drive-lista', className: 'drive-lista' }),
  ]));
};
