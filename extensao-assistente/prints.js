// Prints na conversa: colar (Ctrl+V), arrastar ou "Anexar print". A imagem é
// reduzida aqui para JPEG (o servidor aceita ~4 MB por pergunta) e vai junto
// da pergunta. Fica só na memória do painel: não é gravada no navegador nem no
// registro das conversas. Usa $, chaveAtual e mostrarErro de sidepanel.js.

const PRINTS_POR_PERGUNTA = 3;
const PRINTS_NA_CONVERSA = 4; // os mais recentes são reenviados para o assistente continuar vendo
const PRINT_LADO_MAX = 1800;
const PRINTS_MAX_CHARS = 3.4 * 1024 * 1024; // base64 somado numa pergunta

let printsPendentes = {}; // chave da conversa -> [{ mime, base64 }]
let printsEmPreparo = 0;
const urlDoPrint = (p) => `data:${p.mime};base64,${p.base64}`;

async function reduzirPrint(arquivo) {
  const img = await createImageBitmap(arquivo);
  let lado = PRINT_LADO_MAX;
  for (const qualidade of [0.88, 0.75, 0.6]) {
    const escala = Math.min(1, lado / Math.max(img.width, img.height));
    const tela = document.createElement('canvas');
    tela.width = Math.max(1, Math.round(img.width * escala));
    tela.height = Math.max(1, Math.round(img.height * escala));
    const ctx = tela.getContext('2d');
    ctx.fillStyle = '#fff'; // PNG transparente ficaria preto em JPEG
    ctx.fillRect(0, 0, tela.width, tela.height);
    ctx.drawImage(img, 0, 0, tela.width, tela.height);
    const base64 = tela.toDataURL('image/jpeg', qualidade).split(',')[1];
    if (base64.length <= 0.8 * 1024 * 1024) return { mime: 'image/jpeg', base64 };
    lado = Math.round(lado * 0.8);
  }
  throw new Error('imagem grande demais');
}

async function adicionarPrints(arquivos) {
  const chave = chaveAtual;
  for (const f of arquivos) {
    const lista = (printsPendentes[chave] ||= []);
    if (lista.length + printsEmPreparo >= PRINTS_POR_PERGUNTA) {
      mostrarErro(`São até ${PRINTS_POR_PERGUNTA} prints por pergunta.`);
      break;
    }
    printsEmPreparo += 1;
    try {
      lista.push(await reduzirPrint(f));
    } catch {
      mostrarErro('Não consegui abrir essa imagem. Use PNG, JPG ou WebP.');
    } finally {
      printsEmPreparo -= 1;
    }
    window.printsDesenhar();
  }
}

window.printsDesenhar = function () {
  const caixa = $('prints');
  const lista = printsPendentes[chaveAtual] || [];
  caixa.textContent = '';
  caixa.hidden = !lista.length;
  for (const p of lista) {
    const img = Object.assign(document.createElement('img'), { src: urlDoPrint(p), alt: 'Print a enviar' });
    const x = Object.assign(document.createElement('button'), { type: 'button', textContent: '×', title: 'Tirar print' });
    x.setAttribute('aria-label', 'Tirar print');
    x.addEventListener('click', () => {
      lista.splice(lista.indexOf(p), 1);
      window.printsDesenhar();
    });
    const item = document.createElement('span');
    item.append(img, x);
    caixa.append(item);
  }
};
window.printsPreparando = () => printsEmPreparo > 0;
/** Tira da caixa os prints da pergunta que está saindo. */
window.printsTirar = function (chave) {
  const lista = printsPendentes[chave] || [];
  delete printsPendentes[chave];
  window.printsDesenhar();
  return lista;
};
window.printsDevolver = function (chave, lista) {
  if (lista.length) printsPendentes[chave] = [...lista, ...(printsPendentes[chave] || [])].slice(0, PRINTS_POR_PERGUNTA);
  window.printsDesenhar();
};
window.printsLimpar = function () {
  printsPendentes = {};
  window.printsDesenhar();
};

/** Miniaturas (ou o aviso, se o painel foi reaberto) dentro da mensagem enviada. */
window.printsNaMensagem = function (div, m) {
  if (!m.prints) return;
  const caixa = Object.assign(document.createElement('div'), { className: 'prints' });
  if (m.imagens?.length) for (const p of m.imagens) caixa.append(Object.assign(document.createElement('img'), { src: urlDoPrint(p), alt: 'Print enviado' }));
  else caixa.append(Object.assign(document.createElement('em'), { className: 'pequeno', textContent: `${m.prints} print(s) enviado(s)` }));
  div.append(caixa);
};

/** Mensagens para o servidor: só os prints mais recentes, dentro do limite de tamanho. */
window.mensagensParaEnvio = function (lista) {
  let vagas = PRINTS_NA_CONVERSA;
  let chars = PRINTS_MAX_CHARS;
  const saida = [];
  for (const m of [...lista].reverse()) {
    const cabem = [];
    for (const p of m.imagens || []) {
      if (vagas < 1 || p.base64.length > chars) continue;
      vagas -= 1;
      chars -= p.base64.length;
      cabem.push(p);
    }
    const perdidos = (m.prints || 0) - cabem.length;
    const nota = perdidos > 0 ? `[${perdidos} print(s) desta mensagem não estão mais disponíveis; use o que já foi lido deles na conversa]` : '';
    saida.unshift({ papel: m.papel, texto: [m.texto, nota].filter(Boolean).join('\n'), ...(cabem.length ? { imagens: cabem } : {}) });
  }
  return saida;
};

document.addEventListener('DOMContentLoaded', () => {
  const imagensDe = (itens) => [...(itens || [])].filter((f) => /^image\/(png|jpeg|webp|gif|bmp)$/.test(f.type));
  $('texto').addEventListener('paste', (ev) => {
    const fs = imagensDe(ev.clipboardData?.files);
    if (!fs.length) return;
    ev.preventDefault();
    adicionarPrints(fs);
  });
  $('anexar-print').addEventListener('click', () => $('arquivo-print').click());
  $('arquivo-print').addEventListener('change', (ev) => {
    const fs = imagensDe(ev.target.files);
    ev.target.value = '';
    adicionarPrints(fs);
  });
  for (const alvo of [$('conversa'), $('form')]) {
    alvo.addEventListener('dragover', (ev) => { if (ev.dataTransfer?.types?.includes('Files')) ev.preventDefault(); });
    alvo.addEventListener('drop', (ev) => {
      if (!ev.dataTransfer?.files?.length) return;
      ev.preventDefault();
      adicionarPrints(imagensDe(ev.dataTransfer.files));
    });
  }
});
