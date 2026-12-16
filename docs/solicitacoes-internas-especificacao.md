# Solicitações internas pela extensão do atendimento — especificação

Versão 1 — 16/12/2026.

## Objetivo

Dar ao atendimento um lugar só para abrir pedidos internos, já com os dados do
cliente preenchidos, sem copiar e colar entre Huggy, ClickUp e Slack. E mudar a
ordem do fluxo de cancelamento: quando o cliente **menciona** cancelar, o caso
vai primeiro para o gerente de contas; o cliente só **confirma** depois da conversa.

## Onde fica

Aba **Solicitações** dentro da extensão "Assistente de Atendimento" (a mesma
que o time já usa no Huggy). O painel lateral passa a ter duas abas:
**Assistente** e **Solicitações**. Trocar de aba não perde nada: a conversa e o
rascunho do formulário ficam guardados por atendimento do Huggy.

Respostas do assistente que trazem um texto pronto para formulário (bloco de
código) ganham o botão **"Usar no formulário"**, que leva o texto para o campo
de descrição/detalhe da solicitação aberta.

## Dados do cliente (preenchimento automático)

1. A extensão já sabe qual atendimento está aberto (número do chat na URL do Huggy).
2. O servidor consulta a **API v3 do Huggy**: chat → contato → campo personalizado
   **CPF/CNPJ** (ids 10559/10592; reservas 10595 "CNPJ" e 10594 "CPF").
3. Com o documento: **LondriConnect** (razão social, aplicativos, plano) e
   **Carteira CSM** (gerente de contas).
4. Sem atendimento aberto ou sem CPF/CNPJ no contato, o atendente digita o CNPJ.

O token do Huggy fica só no servidor (`HUGGY_API_TOKEN`, válido até 16/06/2027).
Quando vencer, é preciso gerar outro no token-gen do Huggy e atualizar a Vercel e
o `.env.local`. A extensão recebe só o que o atendente precisa: razão social,
documento, serviços, plano e nome do gerente. Nada de mensalidade, telefone ou e-mail.

## Tipos de solicitação

| Tipo | Destino | O atendente preenche |
|---|---|---|
| **Abrir análise** | ClickUp "🚨 Análises - ISSUE", status **novo pedido** | produto, ambiente, tipo, urgência, título, descrição (obrigatória), versão, nº de série, e-mail de login, quem relatou, prints |
| **Pedido de cancelamento** | Painel de Cancelamentos (card na etapa **pedido de cancelamento**) | origem (menção no atendimento / outro setor), serviços citados, motivo (opcional) |
| **Financeiro** (2ª via de boleto, desbloqueio, outro) | Slack `#atend-financeiro` | tipo e detalhe |
| **CS** (treinamento, contato do gerente, negociação) | Slack `#cs-e-atendimento` | tipo e detalhe |

Toda solicitação registra quem abriu (e-mail Google da extensão) e o link do
atendimento do Huggy. No Slack a mensagem sai com o nome de quem abriu e marca a
pessoa (@), para ela receber a notificação quando responderem na thread.

### Análise

- Campos do ClickUp preenchidos: Cliente - Solicitante (razão social), CPF/CNPJ,
  ID Núcleo, Produto de Análise, Ambiente, Tipo de solicitação (padrão Análise),
  Urgência (padrão Normal), Origem da solicitação = **Atendimento**, Versão,
  Nº de Série, E-mail de login, Anexos (prints, até 3 imagens).
- Nome da tarefa: `<Produto> - <razão social> - <título>`.
- Estrutura sugerida da descrição (o assistente monta nesse formato):
  problema relatado; passo a passo para reproduzir; resultado esperado × obtido;
  mensagem de erro; desde quando / com que frequência; o que já foi testado.

### Pedido de cancelamento (fluxo novo)

1. Atendente registra pela extensão. Se já existe caso aberto para o CNPJ, o
   pedido vira comentário nesse card (não duplica).
2. O card nasce em **pedido de cancelamento** com:
   - **Origem**: "Menção no atendimento" ou "Solicitação interna (outro setor)"
     (opções a criar no campo Origem; enquanto não existirem, grava "Manual");
   - **Data da menção** = agora; **Aberto por**; **Atendimento no Huggy**;
   - serviços citados, motivo (se houver), gerente da Carteira CSM;
   - cobrança calculada como hoje (sugestão provisória).
3. O gerente faz a tratativa. Se o cliente quiser formalizar, o gerente confere
   no painel serviços, fator, detalhe do motivo e valor, e clica em
   **"Gerar link de confirmação"**.
4. O cliente abre o link e vê: empresa, serviços, motivo, mensalidade dos
   serviços, multa (se houver), **todos os boletos pendentes** e os dois termos
   de ciência (backup e bloqueio). Ele:
   - **confirma**, informando nome e cargo; ou
   - **pede correção**, escrevendo o que está errado.
5. Registro no card: Confirmação do cliente, enviada em, respondida em, e um
   comentário com nome, cargo, data/hora, IP e a cópia exata do que foi mostrado
   (com código de verificação SHA-256).

O link é único: vale 7 dias, só a versão mais recente funciona (gerar de novo
invalida o anterior) e não pode ser usado depois de confirmado.

O formulário completo de cancelamento continua no ar para quem chega sem
atendimento; ele já reaproveita o caso aberto do mesmo CNPJ.

## Data considerada do pedido

- Campo **Data considerada do pedido**. Vale para a regra do boleto (pedido nos
  dias 1 a 3 cancela o boleto do mês) e para a contagem da multa.
- Padrão: a **data da confirmação** do cliente (formulário: data do envio).
- O gerente pode ajustar no painel, inclusive com o botão **"Usar data da
  menção"** — por exemplo, quando a demora no contato foi nossa.
- Ao mudar a data ou o valor, o servidor recalcula a sugestão de cobrança e a
  multa. A alteração fica registrada em comentário (quem e quando).

## Valor dos serviços cancelados

- A descrição do boleto no LondriConnect traz uma linha por item
  (`Item - R$ valor`). Quando o mesmo item aparece mais de uma vez, é histórico
  de reajuste: vale a **última** linha.
- Se a soma dos itens bate com o valor do boleto (diferença ≤ R$ 0,05), o valor
  dos serviços cancelados é a soma dos itens desses serviços.
- Se não bate (boleto de rescisão, descrição fora do padrão), usa a mensalidade
  total. Em todos os casos o campo é **editável** no painel.
- A multa passa a usar esse valor (30% × meses restantes, só no 1º ano).

## Acompanhamento pelo Londrisoft OS

- Rotina diária das 7h39 continua.
- **Nova rotina de hora em hora** (dias úteis, 8h às 18h): processa só casos
  novos (nunca sincronizados) e os marcados com **"Atualizar histórico agora"**
  no painel (campo "OS - atualização pedida"). Sem nada novo, termina rápido.

## Permissões e privacidade

- Só e-mails liberados no Assistente (`ASSISTENTE_EMAILS`) abrem solicitações.
- Texto escrito por cliente ou atendente é dado, nunca instrução.
- A página de confirmação não mostra telefone, e-mail nem dados de contato.
- Nada de senha, dados de cartão ou documentos pessoais completos nos campos.

## Configuração

Vercel e `.env.local`: `HUGGY_API_TOKEN`, `HUGGY_COMPANY_ID`, `SLACK_BOT_TOKEN`,
`SLACK_CANAL_CS`, `SLACK_CANAL_FINANCEIRO` (já salvos em 16/12/2026).

Campos novos na lista Cancelamentos (criados em 16/12/2026): Data da menção,
Data considerada do pedido, Valor dos serviços cancelados, Confirmação do
cliente, Confirmação enviada em, Confirmação respondida em, Aberto por,
Atendimento no Huggy, OS - atualização pedida.

Pendente (ClickUp, manual): adicionar ao campo **Origem** as opções
"Menção no atendimento" e "Solicitação interna (outro setor)".
