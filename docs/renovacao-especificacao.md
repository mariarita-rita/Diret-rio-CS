# Painel de Renovações: especificação

Estado em 18/12/2026: **plano e esboço (`docs/esboco-renovacoes.html`) em aprovação, painel ainda não construído.** Este documento junta o
processo de DEZ/26 (PDF "Processo de renovação automática – resumo para o painel") e as
decisões da Maria tomadas na conversa de 18/12.

## 1. Visão geral

- **Onde fica:** aba "🔄 Renovações" em Gestão de clientes (`dashboard_carteiras.html`), página
  `renovacoes.html`, ações em `api/_lib/renovacao-painel.js` chamadas por `api/clickup.js`.
  Mesmo modelo dos painéis de Cancelamentos e Acompanhamento.
- **Acesso:** só gestão. Quem conduz a renovação é a Maria.
- **Dados:** lista nova "Renovações" no ClickUp, com um card por cliente por mês de renovação.
  Os campos são achados pelo nome, e os detalhes ficam no campo de texto JSON "Painel - dados".
- **Canal principal:** WhatsApp pelo uTalk, em lotes. O e-mail fica só para quem não responde.
- **Sem atendente até a recusa:** o cliente aceita ou negocia numa página própria. Uma pessoa só
  entra quando a negociação sai das regras.

## 2. Fluxo do mês

1. **Próximas renovações:** o painel lê no LondriConnect os contratos que terminam nos próximos
   meses e mostra quantos clientes renovam em cada mês.
2. **Iniciar validação do mês** (botão, gestão):
   - monta a base: uma linha por cliente, com todos os contratos ativos lidos e as regras de
     consolidação do PDF (itens somados, duplicados contam uma vez, retenção do Unique, à vista e
     parcelado divididos pelos meses);
   - deixa de fora o cliente cancelado no LondriConnect: não vira card, não entra em "Contratos para
     conferir" nem conta como cliente a renovar ou como não aceitou;
   - cria os cards;
   - puxa os contatos do LondriConnect;
   - separa os produtos pelo último boleto;
   - calcula o reajuste;
   - aponta as exceções (seção 5).
3. **Configuração inicial:** parâmetros gerais, mínimos por plano e regras para os grupos de
   exceção (seção 4).
4. **Validação:** a Maria resolve as pendências em lote ou caso a caso (mínimo à mão, reajuste
   diferenciado, contato, inadimplência).
5. **Iniciar fluxo automático** (botão, com os clientes já validados):
   - entram os clientes sem pendência, os de grupos resolvidos e os validados um a um;
   - quem está pendente ou em "Conferir depois" continua em validação e não segura os outros;
     depois de validado, segue pelo botão "Liberar validados";
   - quem já saiu da validação guarda as regras daquele momento: mudar uma regra do mês só
     recalcula quem ainda está em validação;
   - libera o disparo de WhatsApp em lotes;
   - quem não responder em X dias entra na lista de e-mail.
6. **Retorno do cliente** pela página de renovação (seção 6): aceite, valor proposto ou recusa.
7. **Envio ao Financeiro:** a rotina agendada do Waipe Flow envia os Aptos ao Forms (seção 8).
8. **Fechamento:** conferência do boleto do 1º vencimento e MRR efetivado (como no PDF).

## 3. Produtos e reajuste no card

**Corrigir produtos** (gestão): inclui, altera ou remove produtos à mão, com valor por mês ou do
contrato todo, vigência, forma de pagamento e 1º vencimento. O reajuste é recalculado pelas regras,
o motivo fica no histórico e "Reler produtos" só substitui a correção depois de confirmar. Cliente
efetivado não muda mais.

- **Produtos vindos do boleto:** são separados pela descrição do último boleto no LondriConnect,
  reaproveitando `itensDoBoleto` do painel de cancelamento.
- **Usuários aparecem sempre** (Usuário adicional, Usuário Unique, Bime App), com quantidade e
  valor, para mostrar o que compõe a mensalidade. Eles **vêm desmarcados**. Os outros produtos
  vêm marcados para reajuste.
- **Seletor de reajuste:** Automático (o critério do PDF), Valor de tabela, 15%, 10%, 5% ou
  Personalizado. Ele vem preenchido com o resultado do critério e pode ser trocado.
- **Personalizado:** o valor novo de cada produto marcado fica editável. É o caso de um cliente
  com Gestor e Unique que precisa de reajustes diferentes em cada um.
- **Cada linha marcada mostra a conta:** "R$ 336,44 → R$ 454,19 (+35%)".
- **Avisos:**
  - reajuste acima do teto;
  - valor novo abaixo do mínimo;
  - produto que não está na Tabela de Preços (Waipe e Classificador, por exemplo, ficam só com
    o percentual).
- **Card na lista:** mostra o **valor do reajuste** (R$/mês), como o "valor em risco" dos
  cancelamentos. No detalhe ficam também a mensalidade atual e a nova mensalidade total.

### Regras do critério automático (PDF)

1. Diferença = tabela − plano. Se for de R$ 20 ou mais, o plano vai para a tabela.
2. Se a diferença for menor que R$ 20 ou negativa, aplica 15%. Se o aumento passar de R$ 70, cai
   para 10%, e depois para 5%.
3. O Simplaz vai para a tabela do Simplaz.
4. Teto de 35% da mensalidade atual e do plano.
5. Nova mensalidade = mensalidade atual completa + reajuste.
6. Exceções: Gestor + Unique (Unique acima da tabela não tem reajuste), reajuste manual e cliente
   só Simplaz.

## 4. Configuração (gestão)

| Parâmetro | Padrão |
|---|---|
| Diferença mínima para ir à tabela | R$ 20,00 |
| Percentual abaixo do mínimo | 15% |
| Faixas de redução | 10% e 5% acima de R$ 70 |
| Teto do reajuste | 35% da mensalidade e do plano |
| Tolerância de retenção Unique | 1,5% e 6,15% |
| Corte de inadimplência | mais de 3 parcelas vencidas |
| Mínimo por plano | mínimo da Tabela de Preços (−15%; Simplaz −10%; NF-e mínimo fixo) |
| Lote de WhatsApp | quantidade, dias, horários e intervalo entre mensagens |
| Dias sem resposta para ir ao e-mail | a definir |

- **Mínimos por grupo de exceção:** por exemplo, o NF-e Nuvem pago em promoção de R$ 19,90 a
  R$ 63,70. A tela mostra quantos clientes estão no grupo, e a Maria define o mínimo do grupo.
- **Regra do valor mínimo:** a Maria ainda vai definir.
  - Ideia atual: quem já paga a tabela pode renovar pelo mesmo valor;
  - quem está muito abaixo da tabela precisa de um reajuste mínimo.
  - A estrutura fica pronta para receber a regra.
- **A confirmar:** a Tabela de Preços tem mínimo fixo para o NF-e (R$ 148 Nuvem, R$ 130 Local),
  mas a Maria disse que o NF-e não tem mínimo. Definir o que vale na renovação.
- **Tabela de Preços em um só lugar:** os valores passam do `tabela-precos-cs.html` para um
  arquivo usado pelas duas páginas.

## 5. Exceções apontadas ao iniciar a validação

- Boleto só com usuário adicional (o plano pode ter sido pago à vista e não estar no
  LondriConnect).
- Reajuste preso no teto de 35% e ainda muito abaixo da tabela (com agrupamento por padrão de
  valor, como o NF-e em promoção).
- Produto fora da Tabela de Preços.
- Cliente sem celular, ou com número de 10 dígitos que ganhou o 9 (precisa de confirmação).
- Contrato com datafim acima de 12 meses, ou com início em 01/12 do ano anterior e 1 parcela:
  foi o caso dos 12 clientes que ficaram fora da base em DEZ/26.
- Cliente com mais de um contrato ativo.
- Mais de 3 parcelas vencidas. Atraso de 1 parcela acima de 300 dias fica para conferir.
- Mesmo e-mail ou telefone em mais de um CNPJ.
- Valor que não existe como opção no Forms (Parcelado 7x ou mais, prazo de 9 meses, Unique Empresarial) ou cliente com Gestor e Unique.

## 6. Página de renovação do cliente (low touch)

O cliente recebe um link individual e assinado, no mesmo modelo de `confirmar-cancelamento.html`.

1. **O cliente vê** o plano, a mensalidade atual e a nova mensalidade total, com os botões
   **Aceitar** e **Não aceitar**.
2. **Se aceitar**, o card vai para Apto, e a data de assinatura é a data do aceite.
3. **Se não aceitar**, a página pergunta o motivo de forma convidativa.
4. **Se o motivo for preço**, antes de qualquer outra coisa vem a pergunta aberta:
   "Qual valor mensal faria mais sentido para você continuar com a gente?" (o texto final ainda
   será ajustado).
   - **Valor menor que a mensalidade atual:** aparece em vermelho "Este valor é inferior ao que
     você já paga hoje", e a página não deixa enviar.
   - **Valor igual ou acima do mínimo aceito:** a proposta é aceita automaticamente, e o card vai
     para Apto com esse valor.
   - **Valor entre a mensalidade atual e o mínimo:** o card vai para **Proposta do cliente**
     (coluna amarela), e a Maria recebe o aviso no sino (seção 6.1).
   - **Mínimo aceito** = itens sem reajuste + soma dos mínimos dos itens com reajuste. Ele nunca
     fica abaixo da mensalidade atual.
5. **Outros motivos** (trocar de sistema, não usa tudo, encerrando a empresa, outro): o cliente
   pode deixar um comentário opcional, e o card vai para **Não aceitou**.
   - Um card é criado no fluxo de Cancelamentos com o gerente de contas, para a tentativa de
     retenção, com o link entre os dois cards.
   - **Continua contando na renovação:** quantidade, mensalidade em risco, reajuste perdido e
     motivo (seção 10).
   - **Recusa por outro canal** (e-mail do marketing, WhatsApp, ligação): a gestão manda pelo
     bloco "Não aceitaram" ("Mandar aos gerentes") ou, no card, em Mover etapa → Não aceitou.
     Informa canal, motivo e comentário. Se já houver caso aberto para o documento, a recusa vira
     comentário nele. Quem está cancelado no LondriConnect não vai. A mesma lista mostra a recusa
     pela página cujo card de cancelamento não pôde ser aberto na hora.
   - A lista traz também quem está em **Negociação interna** nos meses abertos (é onde entraram os
     "Não enviar"/"Aguardar" da planilha de DEZ/26). Ao mandar, passam para Não aceitou.
   - Mês fechado: o card que já está em Não aceitou pode ser mandado, sem regravar etapa nem valores.

### 6.0 Apresentação antes da mensalidade

A página abre com quatro etapas antes do valor: Início, Avanços, Ecossistema ("Você já usa" vem dos
produtos do card), Seu gerente (com o pedido de diagnóstico gratuito) e só então Mensalidade. O texto muda
para escritório contábil quando o cliente usa o Unique. Dá para ir direto à mensalidade.

### 6.1 Resposta à proposta do cliente

- **Onde aparece:** coluna "Proposta do cliente" no quadro, aviso no sino e indicador "Propostas
  esperando você". O card abre na aba **Proposta**, com o que ele paga hoje, a nossa proposta, o
  mínimo, o valor que ele propôs, o motivo e o comentário.
- **Três respostas possíveis:**
  - **Aceitar o valor proposto:** o card vai para Apto com esse valor, e a data de assinatura é a
    data da proposta. O cliente recebe a confirmação.
  - **Fazer uma contraproposta:** a Maria digita o valor. A tela avisa se ficar abaixo do que ele
    já paga. O cliente recebe um link para a página em modo "resposta", com "Você propôs" e
    "Podemos fazer", e só dois botões: **Aceitar a proposta** e **Não quero renovar**. Não há opção de "falar com alguém", para não incentivar novas rodadas de negociação. "Não quero renovar" mostra que o gerente de contas vai entrar em contato e leva o card para Não aceitou. O card fica em
    "Proposta do cliente · aguardando resposta".
  - **Passar para o gerente de contas:** o card vai para Negociação interna, e o gerente é avisado.
- **Tom da mensagem:** sempre de resposta à proposta ("Obrigado por nos enviar a sua proposta…
  analisamos e conseguimos chegar a…"), nunca como a primeira comunicação da renovação. Há três
  modelos, um para cada resposta, e o texto pode ser ajustado antes de enviar.
- **Envio:** sai na hora pelo uTalk, fora dos lotes, só para o contato do card.
- **Proposta acima do mínimo:** não passa pela Maria. Vai direto para Apto, e a confirmação sai
  sozinha.

## 7. Contatos e comunicação

- **Contatos já cadastrados:** o card nasce com os contatos preenchidos, na mesma estrutura de
  contatos de Cancelamentos e Acompanhamento.
  - Origem: celular e e-mail do LondriConnect (`financeiro_clientes` e `clientes`).
  - O celular tem 11 dígitos com 9 depois do DDD. Um número de 10 dígitos ganha o 9 e fica
    "a confirmar".
- **Dados do Londrisoft OS** (substitui a busca direta na Huggy): usuários cadastrados, grupo econômico,
  situação no Portal e conversas do cliente. O conector só existe dentro do Claude, então a atualização é
  um pedido no chat: **"atualizar as renovações pelo Londrisoft OS"**. O Claude consulta a ferramenta
  `cliente` para cada CNPJ em aberto e roda `scripts/renovacao-os.mjs` (primeiro sem `--gravar`).
  - O OS não entrega telefone. O botão "Buscar WhatsApp pelo Londrisoft OS" pega o número nas conversas
    que ele ligou ao cliente (uTalk ou Huggy).
  - Vínculo de grupo que ninguém conferiu aparece como "provável".
  - Cliente "Cancelado" no Portal ganha um selo e fica fora dos disparos em lote (WhatsApp e e-mail).
- **E-mail para quem não responde:** sai pelo Gmail conectado no CS Hub (`api/_lib/renovacao-email.js`),
  sem o Marketing. Usa a conta compartilhada, se houver, ou a do login de quem clica. O nome do remetente
  é configurável; outro endereço só funciona se já estiver confirmado em "Enviar como" no Gmail.
  - Métricas: enviados, abertura (aproximada), clique e aceite de quem clicou.
  - O texto do e-mail não traz o valor. O link do WhatsApp continua valendo.

- **Modelos de WhatsApp:** mensagem de renovação (chama para conferir a nova mensalidade, sem mostrar o
  valor), segundo envio (pede a confirmação para manter o contrato ativo), reenvio da proposta aceita e
  reenvio da contraproposta. Os dois reenvios só aparecem depois da resposta na aba Proposta.

## 8. Envio ao Financeiro (Waipe Flow)

- **Edição do Forms:** a gestão corrige qualquer campo na aba Financeiro (`painel.formsEditado`). A
  mensalidade (N) vira o valor negociado do card, para o boleto ser conferido com o valor novo. Cada
  mudança fica no histórico, e cada campo pode voltar ao automático. Depois do envio, a edição só muda o painel.

- **Opções iguais às do Forms** (`OPCOES_FORMS` em `renovacao-nucleo.js`, conferidas em 28/12/2026): os campos de
  escolha só aceitam o texto exato do formulário. O Forms aceita um produto por envio: vai o sistema de maior
  valor (Gestor ou Unique), e os outros produtos seguem na observação. O plano do Simplaz também vai na
  observação, porque a opção "Simplaz" do Forms não leva à pergunta do plano.

- **Envio em lote (28/12/2026):** "Ver e enviar" manda os clientes marcados ao script do Google
  (`scripts/forms-renovacao.gs`, instalação em `docs/instalar-envio-forms.md`), que usa o FormApp como o script da
  planilha. São 5 por chamada, com "Simular" antes. O script guarda quem já foi e não repete, mesmo se a conexão
  cair. O FormApp não registra o e-mail de quem envia. Sem as variáveis `RENOVACAO_FORMS_*`, só a extensão aparece.
- **Envio pela extensão (28/12/2026):** "Ver e enviar", em Disparos e rotinas, abre o Forms em uma aba e a extensão do
  Moskit (`extensao-moskit/financeiro.js`) preenche e envia com o login de quem clicou. O Forms exige login e o
  Financeiro usa o e-mail registrado para a cópia aos vendedores, por isso o servidor não envia direto. O servidor
  confere as opções, marca "Enviando" e devolve os campos; quem enviou confirma, e o card vai para "Enviado ao
  Financeiro". Enquanto não há confirmação, o card não pode ser enviado de novo.
  A rotina do Waipe abaixo não foi criada; os endpoints dela continuam disponíveis.

- **Rotina agendada no Waipe Flow**, nos dias e horários escolhidos:
  1. busca os Aptos no CS Hub;
  2. envia cada um ao Forms "Comercial - Financeiro - CS", de 10 em 10;
  3. avisa o CS Hub, que marca o card como Enviado ou grava o erro.
- **No CS Hub:** endpoints próprios para a rotina, com chave de máquina. Eles só listam os Aptos já
  no formato das colunas A a W e gravam o resultado. A chave fica nas credenciais do Waipe.
- **Login:** o Forms abre sem login Google (visto em 28/12/2026). Se passar a exigir, a rotina do Waipe chama um script do
  Google (web app) que faz o envio pelo FormApp.
- **O disparo de WhatsApp em lotes** pode usar o mesmo modelo: uma rotina do Waipe chama
  "disparar próximo lote" no CS Hub.

## 8.1 Conferência dos boletos e contabilização

- **Botão "Atualizar pelo LondriConnect"** no painel do mês. Não há rotina automática, para não
  fazer consultas desnecessárias à API. A tela mostra a data da última conferência.
- **O que a conferência faz** (mesma lógica do script "Verificar renovações"):
  - **Boleto com reajuste pago:** o card vai para **Efetivado** e entra no MRR do fechamento.
  - **Pagou o valor reajustado sem ter aceitado:** conta como aceite ("aceite pelo pagamento").
    - Se ainda não foi ao Forms, vai para **Apto**, e a rotina do Waipe envia.
    - Se já foi ao Forms, vai direto para **Efetivado**.
  - **Boleto gerado sem reajuste ou com reajuste menor:** vira pendência para o Financeiro, com o
    valor correto.
  - **A vencer ou em atraso:** só atualiza a situação. A tela separa em duas listas pela data de hoje: "Boleto com reajuste a vencer" e "vencido, sem pagamento" (com dias de atraso e aviso quando há outro boleto pago no período).
  - **Falha na consulta:** fica como "não verificado" e nunca conta como "não encontrado".
- **Como cada número é contado:**
  - **Aceitos** = aceitou pelo link + proposta aceita (automática ou pela Maria) + aceite pelo
    pagamento. O indicador mostra os três separados.
  - **Efetivado** = boleto com reajuste pago. É o MRR incrementado do fechamento.
  - **Não aceitou** continua na base do mês mesmo depois de ir para Cancelamentos.

## 9. Etapas da lista (proposta)

Base → Em validação → Pronto para disparo → WhatsApp enviado → E-mail enviado → Proposta do
cliente → Aceitou (Apto) → Negociação interna → Enviado ao Financeiro → Efetivado.

Saídas: Não aceitou (com card em Cancelamentos), Inadimplente fora do fluxo.

## 10. Indicadores

- **Cartão de cada mês:** o incremento do mês fica em verde no canto (reajuste dos aceitos e dos boletos pagos), para comparar os meses sem precisar abrir cada um.

- **Clientes na base** e **reajuste previsto** (se todos aceitarem).
- **Aceitos:** quantidade e reajuste, separados entre link, proposta e pagamento.
- **Propostas esperando você.**
- **Não aceitaram:** quantidade, **mensalidade em risco** (a mensalidade atual inteira) e
  **reajuste perdido**, com a divisão por motivo.
- **Enviados ao Financeiro** e aptos na fila do Waipe.
- **Sem resposta**, e quantos já foram para o e-mail.
- **Inadimplentes na base:** quantidade, **valor somado em aberto** e quantos ficaram fora do
  fluxo, para decidir se esses clientes serão trabalhados ou tratados como desistentes.
- **Funil do mês:** base → WhatsApp enviado → abriu o link → respondeu → aceitou → enviado ao
  Financeiro → boleto pago, com as saídas ao lado (não aceitou, proposta esperando, negociação
  interna, inadimplente fora do fluxo).
- **Cadastro duplicado e cancelados na conferência:** sem boleto no cadastro do card, a conferência procura nos
  outros cadastros do mesmo CNPJ e corrige o card. Cliente "Cancelado" no LondriConnect (`painel.cancelado`) sai das
  pendências, vai para uma lista própria com "Mover para Não aceitou" e não entra no lote de WhatsApp nem no Forms.
- **Situação do mês:** A iniciar → Fluxo rodando → Em fechamento → Fechado. Conferir boletos não muda a
  situação. O mês entra em fechamento quando ele chega e não há mais cliente para comunicar, responder ou enviar
  ao Financeiro. "Fechado" é marcado pela gestão no bloco Fechamento (OUT/26 e NOV/26 já nasceram fechados).
  Até o fechamento, o valor verde é o previsto (reajustes aceitos); depois, só os boletos com reajuste pagos.
- **Boleto do mês menor e o seguinte certo:** a renovação é o boleto seguinte (o do mês era só um usuário adicional,
  ou o Financeiro corrigiu no próximo). O cliente vai para "a vencer" ou "pago" conforme esse boleto, em mês aberto
  ou fechado. O boleto menor que já tem ok fica como foi conferido.
- **Renegociação nos vencidos e a vencer:** "Está certo" pede a nova mensalidade, que vira o valor negociado do card
  (`origem: 'renegociacao'`; o valor atual não muda). A conferência ignora o boleto antigo em aberto e procura o do
  valor novo: pago, o cliente vai para Efetivado com a diferença combinada. "Upsell ou migração" vai para Efetivado
  sem somar no incremento, porque já conta no resultado do CS. Desfazer volta ao valor e à etapa anteriores.
- **Renegociados no formulário:** o script do Google lê as respostas do Forms que não são de CS/Marketing (3 meses
  antes para renovação, 1 mês para os outros tipos) e `renovacao-lancamentos.js` cruza com os cards pelo CNPJ, só pelo
  lançamento mais recente. Valor igual ao do painel não aparece. Renovação que bate com um boleto pode ser confirmada
  em lote; o resto é um a um. "Usar o lançado" segue o caminho da renegociação acima, também para quem já pagou o
  valor cheio: conta só a diferença renegociada. A decisão fica em `painel.lancamento`. Mês fechado: não muda efetivados.
- **Dois boletos no mesmo vencimento:** vale o que tem o valor certo. Se nenhum tem, mas a soma dá o valor certo,
  contam juntos (cobrança dividida). A linha "Boleto com reajuste pago" inclui os menores com ok, igual ao incremento.
- **Relatório para enviar:** botão no bloco Fechamento (mês em fechamento ou fechado). Monta um texto editável com
  valores pagos, boletos pendentes, o que está em verificação com o Financeiro, MRR e ARR (MRR x 12) e o link do
  painel já no mês (`renovacoes.html?mes=AAAA-MM`). Antes de fechar, sai como "resultado parcial".
- **Fechar com clientes sem pagar:** ao marcar como fechado, o incremento do mês fica congelado
  (`config.fechamento`: valor, quem fechou, quantos faltavam). Quem não pagou segue em acompanhamento e, quando
  pagar, conta no **primeiro mês ainda aberto** (`painel.recebidoNo`), em "Boletos de DEZ/26 pagos só em JAN/27".
  Quem continuar sem pagar quando esse mês fechar passa para o seguinte. A conferência é pelo botão "Conferir
  DEZ/26 pelo LondriConnect", dentro do fechamento do mês aberto, e só lê quem ficou pendente.
  - Marcar "Está certo" em um mês fechado também conta no mês aberto.
  - A regra vale para os meses fechados pelo botão. OUT/26 e NOV/26 já nasceram fechados e não mudam.
- **Quem falta pagar.** O aviso ao fechar separa os clientes por situação do boleto, cada um em uma linha só.
  Cancelado no LondriConnect fica fora da conta, mas continua sendo conferido. Quem está em "Não aceitou"
  não aparece em "Boleto ainda não gerado".
- **Fechamento:** resultado da última conferência dos boletos (seção 8.1). Cada item abre a lista de
  clientes. Em "reajuste menor" e "não gerado", a gestão marca **Está certo** com o motivo (renegociação,
  retenção de imposto, vencimento combinado). O ok (`painel.boletoOk`) sai da contagem de pendências e deixa
  de valer se o valor do boleto mudar ou se a data combinada passar. Boleto menor com ok
  e pago vai para Efetivado (se já tinha ido ao Financeiro) e soma no incremento: reajuste cheio na retenção
  de imposto, só a diferença paga nos outros motivos. Desfazer o ok devolve a etapa.
  O boleto é comparado com o valor certo da parcela: à vista = mensalidade × meses do contrato; parcelado =
  esse total dividido pelas parcelas. O incremento continua por mês.
  "Copiar pendências" leva os menores e os não gerados que já foram ao Financeiro, sem os que têm ok.
- **MRR** previsto, aceito, negociado, enviado e efetivado, por plano e por regra.

## 11. Ordem de construção

1. Lista e campos no ClickUp (a Maria cria à mão, seguindo o passo a passo) e esboço visual do
   card e da página do cliente.
2. Base, cálculo, configuração, exceções e card com produtos (sem disparo).
3. Contatos (Londrisoft OS), página de renovação do cliente, disparo de WhatsApp pelo uTalk em lotes.
4. Endpoints da rotina e rotina do Waipe para o Forms.
5. Fechamento e indicadores.

## 12. Pendências da Maria

- Regra do valor mínimo (por plano e por grupo de exceção).
- Mínimo do NF-e na renovação.
- Dias sem resposta para ir ao e-mail (hoje 5, configurável). O e-mail sai pelo CS Hub (decidido em 22/12/2026).
