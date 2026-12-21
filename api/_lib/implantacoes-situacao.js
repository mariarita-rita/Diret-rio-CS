// Aba "Situação do cliente" do projeto aberto no CS Hub: produtos contratados, boletos e cadastro lidos ao vivo
// do LondriConnect. Mesmo desenho de situacao() em cancelamento-painel.js (situacao-cancelamento) e de
// situacao-acompanhamento. Despachado por api/clickup.js (ACOES_IMPL_SITUACAO).
//
//   GET ?action=situacao-implantacao&id=<projeto>  -> { encontrado, boletos, itens, contrato, cadastro, ... }
//
// Quem lê: gestão, gerente de contas, ISM e auxiliar — qualquer projeto, como em obter-implantacao (o gerente de outra
// carteira só lê). O ISM VÊ boletos e inadimplência (decisão da operação). Consulta e vendedor ficam de fora.
import { erro, taskIdValido } from './http.js';
import { LISTA_IMPLANTACOES_WAIPE, obterTask, parseWaipeState } from './clickup.js';
import { partesBrasilia } from './cancelamento.js';
import { _interno as interCancelamento } from './cancelamento-painel.js';
import { dadosClientePorDocumento } from './londriconnect.js';

export const ACOES_IMPL_SITUACAO = new Set([
  'situacao-implantacao',
]);

const NIVEIS_SITUACAO = new Set(['gestao', 'csm', 'ism', 'csq']);
const DIA_MS = 86400000;

/** Carrega o projeto-pai e confere que é mesmo um projeto de implantação (nunca um item nem outra lista). */
async function projetoDaRequisicao(res, id) {
  if (!taskIdValido(id)) { erro(res, 400, 'task_invalida', 'id inválido.'); return null; }
  const pai = await obterTask(id);
  if (!pai || String(pai.list?.id || '') !== LISTA_IMPLANTACOES_WAIPE || pai.parent) {
    erro(res, 404, 'nao_encontrado', 'Projeto não encontrado.');
    return null;
  }
  return pai;
}

async function situacao(req, res) {
  const pai = await projetoDaRequisicao(res, String(req.query?.id || ''));
  if (!pai) return undefined;
  res.setHeader('Cache-Control', 'no-store');

  const doc = String(parseWaipeState(pai.description).cnpj || '').replace(/\D/g, '');
  if (!doc) return res.status(200).json({ encontrado: false, motivo: 'Este projeto não tem CNPJ/CPF. Cadastre o CNPJ na aba Andamento (Dados do cliente) para consultar o LondriConnect.' });

  let info;
  try {
    info = await dadosClientePorDocumento(doc);
  } catch (e) {
    // Mensagem do erro vai para o log do servidor; o usuário só recebe um aviso amigável (a chave nunca aparece).
    console.error(`[implantacoes-situacao] LondriConnect falhou em ${pai.id}: ${e?.name} ${e?.message}`);
    return erro(res, 502, 'londriconnect', 'Não foi possível consultar o LondriConnect agora. Tente de novo em instantes.');
  }
  if (!info) return res.status(200).json({ encontrado: false, motivo: 'Documento não encontrado no LondriConnect.' });

  const agora = Date.now();
  const hoje = partesBrasilia(agora).iso;
  const boletos = info.boletos.map((b) => {
    const s = b.cancelado ? 'Cancelado' : b.pago ? 'Pago' : b.vencimento < hoje ? 'Vencido' : 'A vencer';
    const diasAtraso = s === 'Vencido'
      ? Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${b.vencimento}T12:00:00Z`)) / DIA_MS)
      : 0;
    return { vencimento: b.vencimento, valor: b.valor, situacao: s, diasAtraso };
  });
  const atuais = interCancelamento.itensAtuais(info.boletos);
  return res.status(200).json({
    encontrado: true,
    atualizadoEm: agora,
    status: info.status,
    aplicativos: info.aplicativos,
    cidadeUf: info.cidadeUf,
    clienteDesde: info.clienteDesde,
    contrato: info.contrato,
    // Cadastro no LondriConnect, para conferir com o que está no projeto (ID Núcleo, e-mail...).
    cadastro: { razao: info.razao, idNucleo: info.idNucleo, email: info.email, versaoSistema: info.versaoSistema, nrSerie: info.nrSerie },
    boletos,
    itens: atuais ? atuais.itens.map((i) => ({ nome: i.nome, valor: i.valor, familia: i.familia })) : [],
    itensDoBoleto: atuais?.vencimento || null,
  });
}

/** `sessao` já foi validada por api/clickup.js (vendedor nunca chega aqui). */
export async function tratarImplSituacao(req, res, sessao, acao) {
  if (!NIVEIS_SITUACAO.has(sessao.nivel)) {
    return erro(res, 403, 'nivel_nao_permitido', 'Este perfil não tem acesso à situação financeira do cliente.');
  }
  if (req.method === 'GET' && acao === 'situacao-implantacao') return situacao(req, res);
  return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido para esta ação.');
}
