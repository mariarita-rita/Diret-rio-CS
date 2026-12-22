// GET /api/google-oauth-callback?code=...&state=...
//
// Destino do redirect que o Google manda de volta depois do consentimento
// OAuth (agenda OU e-mail — duas finalidades independentes, ver
// _lib/google.js). Fica FORA do dispatcher de api/clickup.js de proposito:
// la, toda acao passa por exigirSessao incondicionalmente (cookie de
// sessao), mas o cookie deste app e SameSite=Strict — nunca chega aqui,
// porque a navegacao vem de accounts.google.com (outro site), mesmo sendo
// um redirect de topo. A identidade de quem esta conectando (e PRA QUE)
// vem inteira do `state` assinado (ver assinarEstadoGoogle/
// verificarEstadoGoogle em _lib/google.js), gerado por
// conectar-agenda-google/conectar-email-google (esses sim, dentro do
// dispatcher normal, com sessao exigida).
//
// Nunca cacheavel, e nunca devolve JSON de erro pro usuario final — sempre
// redireciona de volta pro painel, com sucesso ou erro, pra nao deixar a
// pessoa "presa" numa tela de callback.

import { aplicarCors, erro } from './_lib/http.js';
import {
  verificarEstadoGoogle, trocarCodigoPorToken, obterEmailConectado, obterPerfilGoogle,
  dominioLoginPermitido, retornoLoginValido, ErroGoogle, ErroConfigGoogle,
} from './_lib/google.js';
import { assinarSessao, cookieSessao } from './_lib/auth.js';
import { assinarTokenAssistente, emailAssistentePermitido } from './_lib/assistente.js';
import { salvarTokenGoogle, salvarTokenEmail, salvarTokenAgenda } from './_lib/clickup.js';
import { concluirConexaoDrive } from './_lib/drive.js';

const DESTINOS_OK = { calendar: '/implantacao-waipe.html?googleConectado=1', email: '/implantacao-waipe.html?emailConectado=1', agenda: '/agenda-conectada.html', drive: '/drive-conectado.html' };
const DESTINOS_ERRO = { calendar: '/implantacao-waipe.html?googleErro=1', email: '/implantacao-waipe.html?emailErro=1', agenda: '/agenda-conectada.html#erro', drive: '/drive-conectado.html#erro' };
const DESTINO_LOGIN_ERRO = '/implantacao-waipe.html?loginGoogleErro=1';
const DESTINO_ERRO = '/implantacao-waipe.html?googleErro=1';
const DESTINO_ASSISTENTE_ERRO = '/assistente-conectado.html#erro=falha'; // fallback quando nem o `state` deu pra validar (nao sabemos a finalidade)

function redirecionar(res, destino) {
  res.setHeader('Location', destino);
  return res.status(302).end();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  // So sabemos se era pra agenda ou e-mail depois de validar o `state` — ate
  // la, cai no generico (raro: state ausente/adulterado/expirado).
  let destinoErro = DESTINO_ERRO;

  try {
    if (!aplicarCors(req, res)) {
      return erro(res, 403, 'origem_nao_permitida', 'Origem não permitida.');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'GET') {
      return erro(res, 405, 'metodo_nao_permitido', 'Método não permitido.');
    }

    const code = String(req.query?.code || '');
    const state = String(req.query?.state || '');
    if (!code || !state) return redirecionar(res, destinoErro);

    const estado = verificarEstadoGoogle(state);
    if (!estado) return redirecionar(res, destinoErro);
    destinoErro = estado.finalidade === 'login' ? DESTINO_LOGIN_ERRO
      : estado.finalidade === 'assistente' ? DESTINO_ASSISTENTE_ERRO
      : (DESTINOS_ERRO[estado.finalidade] || DESTINO_ERRO);

    // Login da extensão do Assistente de Atendimento: só identidade. O e-mail
    // precisa estar verificado e na allowlist ASSISTENTE_EMAILS (aceita Gmail).
    // O token vai no FRAGMENTO (#t=...), que nunca é enviado a servidor: a
    // própria extensão o lê na página assistente-conectado.html e o apaga da URL.
    if (estado.finalidade === 'assistente') {
      let tokensLogin;
      try {
        tokensLogin = await trocarCodigoPorToken(code);
      } catch (e) {
        if (e instanceof ErroGoogle) return redirecionar(res, destinoErro);
        throw e;
      }
      const perfil = await obterPerfilGoogle(tokensLogin.access_token);
      const email = perfil.email.trim().toLowerCase();
      if (!perfil.emailVerificado || !emailAssistentePermitido(email)) {
        console.error('[google-oauth-callback] assistente: e-mail fora da lista:', email.split('@')[1] || '?');
        return redirecionar(res, '/assistente-conectado.html#erro=nao_autorizado');
      }
      const token = assinarTokenAssistente({ email, nome: perfil.nome || email });
      return redirecionar(res, `/assistente-conectado.html#t=${encodeURIComponent(token)}`);
    }

    // Login do perfil "vendedor": só identidade. O domínio do e-mail é checado
    // AQUI, no servidor (o `hd` enviado ao Google é só dica de tela), e o
    // e-mail precisa estar verificado. Nada é guardado do Google (sem refresh token).
    if (estado.finalidade === 'login') {
      let tokensLogin;
      try {
        tokensLogin = await trocarCodigoPorToken(code);
      } catch (e) {
        if (e instanceof ErroGoogle) return redirecionar(res, destinoErro);
        throw e;
      }
      const perfil = await obterPerfilGoogle(tokensLogin.access_token);
      if (!perfil.emailVerificado || !dominioLoginPermitido(perfil.email)) {
        console.error('[google-oauth-callback] login recusado (dominio/verificacao):', perfil.email.split('@')[1] || '?');
        return redirecionar(res, destinoErro);
      }
      const email = perfil.email.trim().toLowerCase();
      const token = assinarSessao({ nivel: 'vendedor', nome: perfil.nome || email, email });
      res.setHeader('Set-Cookie', cookieSessao(token));
      return redirecionar(res, retornoLoginValido(estado.alvo));
    }

    let tokens;
    try {
      tokens = await trocarCodigoPorToken(code);
    } catch (e) {
      if (e instanceof ErroGoogle) return redirecionar(res, destinoErro);
      throw e;
    }
    if (!tokens?.refresh_token) return redirecionar(res, destinoErro);

    if (estado.finalidade === 'agenda') {
      await salvarTokenAgenda(estado.alvo, tokens.refresh_token);
    } else if (estado.finalidade === 'drive') {
      await concluirConexaoDrive({ refreshToken: tokens.refresh_token, accessToken: tokens.access_token });
    } else if (estado.finalidade === 'email') {
      const emailConectado = await obterEmailConectado(tokens.access_token);
      if (!emailConectado) return redirecionar(res, destinoErro);
      await salvarTokenEmail(estado.alvo, tokens.refresh_token, emailConectado);
    } else {
      await salvarTokenGoogle(estado.alvo, tokens.refresh_token);
    }
    return redirecionar(res, DESTINOS_OK[estado.finalidade] || DESTINOS_OK.calendar);
  } catch (e) {
    if (e instanceof ErroConfigGoogle) {
      console.error('[google-oauth-callback] config ausente:', e.message);
    } else {
      console.error('[google-oauth-callback] falha inesperada:', e);
    }
    return redirecionar(res, destinoErro);
  }
}
