// GET/POST /api/formulario-tributario?id=&token=
//
// Endpoint público (sem sessão) por trás de formulario-tributario.html — o
// link que o cliente recebe pra preencher os dados tributários direto no
// projeto de implantação, sem precisar de e-mail/telefone pra ida e volta.
// Só existe pra "Cliente Novo" (origem Moskit) com Gestor ou Bime na
// proposta (ver dadosTributariosCampos, em api/clickup.js) — é lá que o
// link com o token é gerado.
//
// Protegido por um token assinado (HMAC, ver assinarTokenProjeto/
// verificarTokenProjeto em api/_lib/clickup.js) amarrado ao `id` do
// projeto — sem sessão de usuário nenhuma, então sem o token qualquer id
// de task poderia ser lido/escrito por qualquer um. GET só devolve o nome
// do cliente e se já foi preenchido (nunca o resto do estado do projeto).
//
// GET /api/formulario-tributario?codigo= (via rewrite de
// /formulario-tributario/:codigo, ver vercel.json) — variante de link CURTO
// pro WhatsApp: confere a assinatura curta (assinarLinkCurto/
// verificarLinkCurto, HMAC truncado), reassina com o token COMPLETO de
// sempre e redireciona pra formulario-tributario.html, que faz a
// verificação normal — nenhuma segurança nova, só indireção pra encurtar o
// link visível. Vive NESTE arquivo (não um arquivo próprio) só por causa do
// teto de 12 Serverless Functions do plano Hobby do Vercel — sem relação de
// domínio com o resto, além de ambos serem sobre o mesmo formulário.
//
// GET/POST /api/formulario-tributario?form=cancelamento — o formulário
// público de CANCELAMENTO (formulario-cancelamento.html) também mora neste
// arquivo, pelo mesmo teto de funções. Lógica toda em api/_lib/cancelamento.js.

import { aplicarCors, erro, lerCorpo, taskIdValido, texto, ErroCorpo } from './_lib/http.js';
import {
  obterTask,
  atualizarTask,
  parseWaipeState,
  stringifyWaipeState,
  contextoSemEstado,
  anexarArquivoTask,
  verificarTokenProjeto,
  verificarLinkCurto,
  assinarTokenProjeto,
  LISTA_IMPLANTACOES_WAIPE,
} from './_lib/clickup.js';
import { comAreaClickUp } from './_lib/clickup.js';
import { sanearDadosTributarios, dadosTributariosParaGravar, lerArquivoAnexo, depsCronograma } from './clickup.js';
import { tratarPaginaCronograma } from './_lib/cronograma.js';
import { garantirFeriados } from './_lib/feriados.js';
import { tratarFormularioCancelamento } from './_lib/cancelamento.js';
import { tratarConfirmacaoCancelamento } from './_lib/confirmacao-cancelamento.js';
import { tratarAberturaEmail, tratarPaginaRenovacao, tratarWaipeRenovacao } from './_lib/renovacao-cliente.js';

// Mesmo teto de api/clickup.js (base64 do anexo + JSON ao redor) — duplicado
// de propósito, é só uma constante pequena, não vale acoplar os arquivos.
const LIMITE_CORPO_FORMULARIO = 6 * 1024 * 1024;

// Formularios publicos do cliente (dados tributarios, cronograma): fluxo de Implantacoes, token proprio da area.
export default function handler(req, res) {
  return comAreaClickUp('ism', () => tratarRequisicaoPublica(req, res));
}

async function tratarRequisicaoPublica(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  try {
    if (!aplicarCors(req, res)) {
      return erro(res, 403, 'origem_nao_permitida', 'Origem não permitida.');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();

    // Formulário público de cancelamento — mora aqui só pelo teto de funções
    // do plano Hobby (ver api/_lib/cancelamento.js, onde está toda a lógica).
    if (req.query?.form === 'cancelamento') return await tratarFormularioCancelamento(req, res);
    // Confirmação do cancelamento pelo cliente (link gerado no painel).
    if (req.query?.form === 'confirmacao') return await tratarConfirmacaoCancelamento(req, res);
    // Página de renovação do cliente (link assinado) e rotina do Waipe (chave de máquina).
    if (req.query?.form === 'renovacao') return await tratarPaginaRenovacao(req, res);
    if (req.query?.form === 'renovacao-abertura') return await tratarAberturaEmail(req, res);
    if (req.query?.form === 'renovacao-waipe') return await tratarWaipeRenovacao(req, res);
    // Cronograma da implantação (link assinado enviado ao cliente), em _lib/cronograma.js.
    if (req.query?.form === 'cronograma') {
      await garantirFeriados(); // dias livres para remarcar não incluem feriados
      return await tratarPaginaCronograma(req, res, depsCronograma());
    }

    if (req.query?.codigo !== undefined) return await linkCurtoAcao(res, req.query.codigo);

    const id = String(req.query?.id || '');
    const token = String(req.query?.token || '');
    if (!taskIdValido(id)) {
      return erro(res, 400, 'link_invalido', 'Link inválido.');
    }
    const idDoToken = verificarTokenProjeto(token);
    if (!idDoToken || idDoToken !== id) {
      return erro(res, 403, 'link_invalido', 'Link inválido ou expirado.');
    }

    const projeto = await obterTask(id);
    if (!projeto || String(projeto.list?.id || '') !== LISTA_IMPLANTACOES_WAIPE || projeto.parent) {
      return erro(res, 404, 'link_invalido', 'Link inválido.');
    }

    if (req.method === 'GET') return await lerFormularioAcao(res, projeto);
    if (req.method === 'POST') return await salvarFormularioAcao(req, res, projeto);
    return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido.');
  } catch (e) {
    console.error('[formulario-tributario] falha:', e?.name, e?.message);
    return erro(res, 500, 'erro_interno', 'Não foi possível carregar o formulário agora — tente de novo em instantes.');
  }
}

async function linkCurtoAcao(res, codigo) {
  const taskId = verificarLinkCurto(String(codigo || ''));
  if (!taskId) {
    return erro(res, 404, 'link_invalido', 'Link inválido ou expirado.');
  }
  const token = assinarTokenProjeto(taskId);
  res.setHeader('Location', `/formulario-tributario.html?id=${encodeURIComponent(taskId)}&token=${encodeURIComponent(token)}`);
  return res.status(302).end();
}

async function lerFormularioAcao(res, projeto) {
  const estado = parseWaipeState(projeto.description);
  const dadosTributarios = sanearDadosTributarios(estado.dadosTributarios);
  return res.status(200).json({
    cliente: texto(estado.cliente, 120) || projeto.name,
    jaPreenchido: !!dadosTributarios.preenchidoEm,
  });
}

async function salvarFormularioAcao(req, res, projeto) {
  let corpo;
  try {
    corpo = await lerCorpo(req, { limiteBytes: LIMITE_CORPO_FORMULARIO });
  } catch (e) {
    if (e instanceof ErroCorpo) return erro(res, 400, 'corpo_invalido', e.message);
    throw e;
  }

  const dadosTributarios = sanearDadosTributarios({ ...corpo.dadosTributarios, preenchidoEm: Date.now() });

  if (corpo.certificadoArquivo) {
    const arquivo = lerArquivoAnexo(corpo.certificadoArquivo);
    if (arquivo.erro) return erro(res, 400, 'arquivo_invalido', arquivo.erro);
    await anexarArquivoTask(projeto.id, arquivo);
  }

  const estadoAtual = parseWaipeState(projeto.description);
  await atualizarTask(projeto.id, {
    markdown_description: stringifyWaipeState(contextoSemEstado(projeto.description), {
      ...estadoAtual,
      // dadosTributariosParaGravar cifra a senha do certificado antes de ir
      // pro JSON gravado (sanearDadosTributarios acima devolve em claro).
      dadosTributarios: dadosTributariosParaGravar(dadosTributarios),
    }),
  });

  return res.status(200).json({ ok: true });
}
