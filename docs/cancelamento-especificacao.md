# Fluxo de cancelamento e retenção: especificação

Estado em 14/12/2026. Lista do ClickUp criada. **Formulário público** (`/cancelamento`) e **Painel de Cancelamentos** (`cancelamentos.html`, também como aba "🚨 Cancelamentos" no dashboard de carteiras) prontos, ainda não publicados. Faltam as automações ClickUp → Slack e as rotinas.

## 1. Lista no ClickUp

- **Lista:** Cancelamentos (`1400440000018487`), espaço "CS 🏆 Atendimento 💙", sem pasta (igual à Carteira CSM).
- **Link:** https://app.clickup.com/30982952/v/l/li/1400440000018487
- **Acesso:** a lista só alimenta o painel. Os gerentes **não** precisam de acesso a ela no ClickUp: tudo acontece no **Painel de Cancelamentos** do CS Hub (Vercel), que usa a chave do servidor (`CLICKUP_API_KEY`, que já enxerga a lista) e aplica as permissões do próprio painel, como o dashboard de carteiras (gerente vê a própria carteira, gestão vê tudo).

### Etapas (status)

| Etapa | Tipo | Quando |
|---|---|---|
| cliente em risco | open | Criado pela rotina diária de risco (Londrisoft OS), antes de qualquer pedido |
| pedido de cancelamento | custom | Criado pelo formulário do cliente (ou um "em risco" que formalizou o pedido) |
| em contato | custom | Gerente fez o primeiro contato (preencher "Data do primeiro contato") |
| em acompanhamento | custom | Tratativa sem negociação de valor (treinamento, pendência, ajuste de uso) |
| em negociação | custom | Negociação de valor ou condições |
| ajuste financeiro | custom | Retido com novo valor/condição: gerente envia o formulário ao financeiro |
| inativação financeira | custom | Cancelamento confirmado: financeiro faz as inativações internas |
| retido | done | Ganho |
| cancelado | closed | Perdido |

Na página, "retido" e "cancelado" aparecem como ganho e perdido, no formato de CRM.

### Campos

**Preenchidos pelo formulário**

| Campo | Tipo | ID |
|---|---|---|
| CNPJ/CPF | texto curto (só números) | `6effda2f-b781-485e-8f4a-7ce0ac4353dc` |
| Solicitante | texto curto | `e5614543-b3d9-461b-9420-5d822c3eaa2a` |
| E-mail | e-mail | `1782f383-f72a-4040-8c37-36d8f836a218` |
| Telefone / WhatsApp | texto curto | `1bcbbc5f-6b83-406f-b036-cb30036ef28a` |
| Melhor horário para contato | texto curto | `fd945366-147a-43e5-adda-ad900a3a2e6c` |
| É o responsável? | lista | `0c96caab-fdf2-43fb-ba98-5a45acef8e24` |
| Serviços a cancelar | etiquetas | `0d4145f2-a98a-4696-b9d9-96304137ddfc` |
| Possui outro CNPJ? | lista | `d5c86a26-7a5f-4914-a15f-79d5c9f43329` |
| Outros CNPJs | texto curto | `9c3ad66f-ad8b-45a7-bb15-ee687aac6a60` |
| Fator de cancelamento | lista | `b60b4339-cdde-4885-9f9a-a0f627030048` |
| Data prevista da baixa | data | `1dc2ef1d-a126-4e00-b87d-ec9cf36a9305` |
| Detalhe do motivo | texto longo | `a1de0bb2-9f87-40b4-81ed-9ebc811384d6` |
| O que faria continuar | texto longo | `82fef6d3-c613-4aef-86a0-5d0007bf76d5` |
| Aceite dos termos | data/hora | `4d8d80f0-a6a1-4bda-8605-09ebcca330a4` |
| Origem | lista (Formulário do cliente / Rotina de risco / Manual) | `da6cb11b-02bd-4e3b-87bb-15f77fd2dca5` |

O texto livre "Descreva o motivo do seu cancelamento" vai na descrição da tarefa.

**Preenchidos pelo servidor (LondriConnect + Carteira CSM, pelo CNPJ)**

| Campo | Fonte | ID |
|---|---|---|
| ID NÚCLEO | `clientes.empresa_id` (campo do workspace, o mesmo da Carteira) | `6126a50b-7afb-40fd-8654-26a687f34258` |
| Situação no Núcleo | `clientes.status` | `92069259-82c0-45a1-99ae-14c7514fdb4c` |
| Aplicativos contratados | `clientes.aplicativos` | `f415634a-ff65-4349-a6b1-d9383e4f6715` |
| Mensalidade (R$) | MRR da **Carteira CSM** (valores vêm só de lá: uma manutenção só, feita pela Maria a partir do LondriConnect) | `e7aa0474-47ef-4dcb-b1b6-5e57dc19f09d` |
| Cliente desde | `contratos.datainicio` mais antigo | `7790976c-4e53-45e2-a18c-46bc7e171559` |
| Cidade/UF | `clientes.cidade` / `estado` | `45f7fb56-68f7-4b72-9490-bf6b1cd486df` |
| Gerente de contas | Carteira CSM | `314bcc01-77bd-403c-af67-23460b48eed9` |
| Plano Gestor | LondriConnect (`clientes.aplicativos`, ex.: "Gestor Plano Basico Nuvem"). Da Carteira CSM vêm só mensalidade e gerente | `73ba301c-556c-4118-951e-ae43232b622c` |
| Início do contrato / Fim do contrato | `contratos` vigente (mais recente sem cancelamento) | `50febda8-8034-4bc7-8331-d3871e4f9324` / `b69b2a69-a660-46d8-94a1-95753ff2860c` |
| Último boleto — vencimento / situação (Pago, A vencer, Vencido, Cancelado) / valor | `financeiro_boletos` | `64d9647c-daf7-4ccc-81e6-159478b398a5` / `3d2c2b38-8e0f-49f0-a2bd-ead6b5604558` / `dc3bbe08-d4d5-4363-a8d7-81e0a5b18b0d` |
| Multa estimada (R$) | calculada (regra abaixo) | `b02e0de1-5c65-45a7-941b-f35ff2c8777d` |
| Sugestão de cobrança | calculada (regra abaixo) | `4f9f1ace-cb27-415a-ae43-38f5310bea4b` |
| Cliente na carteira | link da tarefa na Carteira CSM | `d07cd687-8e66-466c-b8aa-14dfb2b530ec` |

**Preenchidos pela rotina de risco**

| Campo | ID |
|---|---|
| Nível de risco (Alto / Médio / Baixo) | `1dc25866-8f47-436d-820f-adae4e7f145a` |
| Sinal de risco (por que entrou) | `30921625-cfb8-485a-898d-b42e666aefaf` |

**Preenchidos pelo gerente de contas**

| Campo | ID |
|---|---|
| Ação de retenção | `b06d8ff5-a34d-4ff9-ac68-16941619a061` |
| Novo valor mensal (R$) | `0e3242b5-a9b8-42a7-be2f-be8096f8a02b` |
| Formulário ao financeiro enviado | `0785d52a-dabf-409f-a393-fa5616925511` |
| Data do primeiro contato (SLA) | `8240de16-3fbf-4e11-a229-c6cd6c25cead` |
| Backup (Não se aplica / Pendente de solicitação / Solicitado / Enviado) | `35fc61c3-f76e-40b7-a10a-535222b0787a` |
| Não cobrar multa | `79717ce2-9570-4707-b171-f0d2f05d0b88` |
| Motivo da isenção da multa (Fora do período de multa / Autorizado pela liderança / Falha nossa, não cumprimos o contratado) | `79f18c81-d159-4dd1-96fa-f63bed064720` |
| Justificativa da isenção | `84e90b87-d036-4698-bda0-098b4105907c` |

### Cobrança e multa (sugestão; o gerente decide)

Calculadas no envio do formulário, com a data do pedido (horário de Brasília). Código em `analisarCobranca` (`api/_lib/cancelamento.js`).

- O boleto que vence no mês é referente ao mês: o contrato é anual e cobrado mensalmente (não é pré-pago). Vencimentos padrão: dias 4 e 15.
- **Pedido nos dias 1 a 3:** cancelar o boleto do mês e bloquear o acesso já.
- **Pedido a partir do dia 4:** o boleto do mês é devido; o cliente usa o sistema até o fim do mês.
- **Boleto vencido antes do pedido e não pago:** devido, cobrar normalmente.
- **Multa:** 30% sobre as mensalidades restantes até o fim do contrato vigente (meses depois do mês do pedido × mensalidade da Carteira CSM). Só no **1º ano** de cliente (desde o contrato mais antigo). Depois disso, a sugestão diz "fora do período de multa". Sem data de fim de contrato ou sem mensalidade, a multa não é calculada e a sugestão avisa.
- Clientes com vencimento fora dos dias 4 e 15, e exceções, ficam a critério do gerente.
- O status de pagamento depende da sincronização do LondriConnect com o Portal.

### Isenção de multa (no painel)

- Campo **Não cobrar multa**. Ao marcar, o painel exige o **Motivo da isenção**:
  - Fora do período de multa (cobramos só no 1º ano de contrato);
  - Autorizado pela liderança (inclui casos excepcionais);
  - Falha nossa (não cumprimos o que foi contratado).
- **Justificativa da isenção:** resumo da situação e de quem autorizou. Obrigatória para "Autorizado pela liderança", opcional nos outros.

**Análise automática:** comentário que começa com `[Análise IA - Cancelamento]` e etiqueta `analisado`.

### Backup (só Gestor em plano nuvem)

- **Travado para Gestor em plano nuvem/cloud:** NFe Cloud, Básico Cloud, Intermediário Cloud ou Avançado Cloud (campo **Plano Gestor** do card).
- Plano local, Unique (produto local) e demais produtos: **o painel não deixa solicitar**. Mostra o aviso: "O backup pelo fluxo de cancelamento é só para Gestor em plano nuvem. Em plano local o backup é responsabilidade do cliente (consta no termo de ciência). Confira o plano do cliente."
- Se o plano do card estiver errado, o gerente **corrige o campo Plano Gestor primeiro** e só então o botão libera.
- Pedidos específicos de outros produtos seguem o fluxo interno normal, direto com o time (não por este canal), para mapearmos esses casos.
- Regra em código: `planoPermiteBackup` (`api/_lib/cancelamento.js`), para o painel usar.

- Pode ser solicitado assim que o cancelamento é confirmado (sem possibilidade de retenção). O envio pode acontecer em qualquer etapa depois disso.
- A página mostra um lembrete em todo card com cancelamento confirmado e Backup = "Pendente de solicitação".
- **Botão "Solicitar backup"** no card do painel: abre uma caixa com
  - **texto editável**, já preenchido com a sugestão padrão: "Cliente solicita backup, pois solicitou o cancelamento do contrato." A pessoa usa como está, edita ou acrescenta observações específicas (ex.: cliente ainda vai usar o sistema até tal data, extrair só na finalização do cancelamento, não desativar o banco ainda);
  - **data "Backup até"**, aberta para preenchimento (data de referência dos dados a extrair).
- Ao confirmar, o painel **cria a tarefa direto** na lista [🚨 Análises - ISSUE](https://app.clickup.com/30982952/v/li/901326473282) (`901326473282`), sem abrir formulário:

| Campo na Análises - ISSUE | Valor |
|---|---|
| Nome | `BACKUP - <Razão Social>` |
| Status | **`aguardando jira`** (obrigatório: só nesse status a tarefa é criada no Jira; em outro status fica parada) |
| Descrição | `Solicitação:` + texto editado + `Backup até: dd/mm/aaaa` + link do card de cancelamento |
| Cliente - Solicitante (`ba361d20-8b15-41fa-9b13-228a3a9c2be0`) | Razão Social |
| CPF/CNPJ (`1e819aec-0121-44c2-8a92-302c2f0e4450`) | CNPJ |
| ID NÚCLEO (`6126a50b-7afb-40fd-8654-26a687f34258`) | ID Núcleo |
| Produto de Análise (`eeb99eea-c75e-49f3-b735-1877b6b2c79f`) | Gestor / Unique (pelo aplicativo do cliente, editável na caixa) |
| Ambiente (`9c32558a-a7c2-4792-8969-80a151c837a0`) | Nuvem |
| Tipo de solicitação (`033ba41b-87d4-4a72-b315-8e3c07be9d3e`) | Tarefa |
| Origem da solicitação (`3b57994d-bc18-477c-96d6-60c610c10ba8`) | Acompanhamento CS |
| E-mail de login (`fff670ed-0523-4b57-aaf6-0158996093ca`), Versão do Sistema (`1361f92c-6766-4287-840c-8fb06e0c5d3b`), Nº de Série (`8a4270c4-4cae-4407-ba17-6ee8b71bc87f`) | LondriConnect (`clientes.email`, `versao_sistema`, `nr_serie_gestor`/`nr_serie_unique`), editáveis na caixa |
| Responsável | Gerente de contas do cliente |
| Prioridade | Alta |

- Depois de criada, o card de cancelamento recebe Backup = "Solicitado" e um comentário com o link da tarefa de backup. "Enviado" é marcado pelo gerente quando o backup for entregue.
- Exemplo de tarefa de referência: [BACKUP - D.K.C](https://app.clickup.com/t/86ajh6etv).

### Segurança da chave do LondriConnect

`SUPABASE_LONDRICONNECT_KEY` é a chave `anon` do Supabase, mas lê a base inteira (clientes, financeiro, contratos). Ela fica **só no servidor**. O formulário público devolve no máximo a razão social e os nomes dos aplicativos do CNPJ, e nunca devolve contato ou valor. Vale revisar a RLS do Supabase.

### Painel de Cancelamentos (`cancelamentos.html`)

- Mesmo login do CS Hub. Só **gestão** (vê tudo e pode trocar o gerente) e **gerente de contas** (vê só os casos em que é o Gerente de contas). Regra no servidor: `api/_lib/cancelamento-painel.js`, ações em `/api/clickup?action=...` (sem função nova na Vercel).
- Quadro por etapa, com retido e cancelado como ganho e perdido (últimos 90 dias). Resumo: em risco, pedidos sem tratativa, valor em risco, retidos e cancelados no mês, pedidos sem 1º contato (SLA 1 dia útil) e backups a solicitar.
- Card: contato, risco, pedido do cliente, dados do cliente, cobrança e multa (com isenção), retenção, backup, análise IA (comentários `[Análise IA`) e comentários.
- Regras automáticas ao mudar a etapa: "em contato" preenche a data do 1º contato se estiver vazia; "inativação financeira" ou "cancelado" marcam o backup como "Pendente de solicitação" (plano nuvem) ou "Não se aplica" (demais).
- Toda mudança de etapa grava "Etapa desde".
- Acompanhamento real: a rotina diária `docs/prompt-rotina-acompanhamento-os.md` traz as interações do Londrisoft OS para a linha do tempo e grava as datas "OS - ...". O painel sinaliza:
  - etapa de contato sem registro;
  - sem acompanhamento há mais dias que o limite da etapa;
  - cliente que nos procurou depois do último contato do time.
- Comentários feitos pelo painel saem com o nome de quem está logado (a chave do ClickUp é uma só).
- **Responsável no ClickUp é opcional:** a lista é compartilhada só com a Maria, e o ClickUp recusa atribuir quem não tem acesso. O formulário e o painel tentam atribuir o gerente e seguem sem ele se não der.
- Pedido de backup: cria a tarefa na Análises - ISSUE e **depois** muda para `aguardando jira` (a integração reage à mudança de status).

## 2. Formulário do cliente

O formulário é público e fica no CS Hub, no mesmo modelo de `formulario-tributario.html`. O endpoint entra em `api/formulario-tributario.js`, porque já estamos no teto de 12 funções do plano Hobby. As perguntas extras usam tom convidativo ("gostaria de compartilhar...?"), nunca imperativo.

**Etapa 1: Identificação**
1. CPF/CNPJ. O sistema confirma: "Esta solicitação é para *Razão Social*?" (sim / não, corrigir).
2. Nome.
3. E-mail.
4. Telefone / WhatsApp.
5. Melhor horário para contato.
6. Você é o responsável, sócio ou dono da empresa?
   - Sim, sou o responsável
   - Não, mas o responsável me pediu para fazer esta solicitação
7. Quais serviços deseja cancelar? (múltipla escolha). Com o CNPJ achado no LondriConnect, as opções são **os aplicativos do cadastro da empresa** (ex.: "Gestor — Plano Básico Nuvem", "Simplaz Bronze", "IA Bime"), sem catálogo aberto. Sem cadastro (CPF, CNPJ não achado), vale o catálogo Gestor · Unique · Simplaz · Analytics · Bime · Waipe. "Todos" e "Outro" (texto) aparecem sempre. O nome exato vai para a descrição; o campo Serviços do ClickUp recebe a família (Gestor, Unique, Simplaz, Analytics, Bime, Waipe ou Outro). Códigos internos sem nome conhecido (DEPLOY, ESPEC, EXGESTOR, CL_CTD_P2) não aparecem ao cliente. Mapa em `servicosDoCliente` (`api/_lib/cancelamento.js`).
8. Você possui outro CNPJ conosco? Não · Sim
   - Se sim: **o outro CNPJ é obrigatório** (aceita mais de um, separados por vírgula; validado no navegador e no servidor) e "Esse outro CNPJ vai continuar ativo ou também deve ser cancelado?" Será mantido ativo · Também será cancelado.

**Etapa 2: Motivo**

9. Fator de cancelamento (lista atual + Outro), com uma pergunta extra opcional:

| Fator | Pergunta extra |
|---|---|
| CNPJ será baixado | Já tem uma data prevista para a baixa? (data, opcional). O fluxo segue normal: o gerente sempre faz contato. |
| Dificuldade em operar o sistema | Gostaria de contar em qual parte do sistema sentiu mais dificuldade? |
| Falhas no serviço | Gostaria de compartilhar qual falha aconteceu e desde quando? E esse problema já foi reportado em algum dos nossos canais? (Sim / Não / Não lembro) |
| Não atendeu minha necessidade | Gostaria de contar o que sentiu falta? |
| Não há mais demanda para o serviço | (nenhuma) |
| Oferta melhor na concorrência | Gostaria de compartilhar um pouco mais sobre essa oferta ou proposta? Assim conseguimos avaliar internamente. |
| Preço | Gostaria de comentar qual valor faria mais sentido para você? |
| Suporte Técnico | Gostaria de comentar sobre alguma experiência que não foi boa para você? |
| Outro | Gostaria de contar um pouco mais? |

10. Descreva o motivo do seu cancelamento (parágrafo, obrigatório, como hoje).
11. Existe algo que faria você continuar com a Londrisoft? (opcional)

**Etapa 3: Ciência (as duas caixas são obrigatórias)**

12. "Em caso de sistema local, o backup é de inteira responsabilidade do cliente, pois não temos acesso ao armazenamento dos dados." [ ] Estou ciente
13. "Por se tratar de uma prestação de serviços, ao realizar o cancelamento seu acesso ao sistema será bloqueado." [ ] Estou ciente

**Tela final:** "Recebemos sua solicitação (protocolo X). Um gerente de contas vai entrar em contato em até 1 dia útil."

**Ao enviar:** cria a tarefa em "pedido de cancelamento" (prioridade alta) com Origem = Formulário do cliente, enriquecida pelo servidor (LondriConnect + Carteira) e com o gerente de contas como responsável. Se já existir caso aberto para o CNPJ (ex.: "cliente em risco" ou reenvio), atualiza esse card, muda para "pedido de cancelamento" e registra o novo envio em comentário, em vez de criar outro. Protocolo mostrado ao cliente: `CANC-<id da tarefa>`.

**Proteções:** limite por IP (30 consultas de CNPJ a cada 10 min; 5 envios por hora), campo-isca contra robôs, validação de tudo no servidor. A consulta pública devolve só a razão social e os nomes dos aplicativos de um CNPJ (CPF não devolve nada).

**Enriquecimento no envio:** mensalidade e gerente da Carteira CSM; cadastro, Plano Gestor, contrato vigente e boletos do LondriConnect; sugestão de cobrança e multa estimada pela regra acima.

**Ainda não faz:** mudar o status do cliente na Carteira CSM para "em risco" (decidir junto com o painel, porque mexe nos números do dashboard de carteiras).

## 3. Próximos passos (em ordem)

1. **Formulário + endpoint público** (em `api/formulario-tributario.js`), com proteção contra spam e enriquecimento pelo servidor.
2. **Painel de Cancelamentos no CS Hub (Vercel)**, no formato do painel de implantação / monitoramento: cards por etapa, campos do cancelamento, análise IA, lembrete de backup e botão "Solicitar backup" (cria a tarefa direto na Análises - ISSUE, em `aguardando jira`). Permissões ficam no painel, não no ClickUp: o gerente vê só a própria carteira; a gestão vê tudo.
3. **Automações no ClickUp → Slack** (configuradas no ClickUp):
   - tarefa criada → alerta no canal dos gerentes;
   - etiqueta `analisado` adicionada → aviso de que a análise está no card.
4. **Rotina de análise dos pedidos** (tarefa agendada do Claude): busca as tarefas sem `analisado`, consulta o Londrisoft OS (cliente, grupo econômico, saúde, atendimentos e pendências, piores conversas), cruza com a tabela de margens e publica o comentário `[Análise IA - Cancelamento]` com a sugestão de abordagem. O texto do cliente é tratado só como dado.
5. **Rotina diária de clientes em risco** (tarefa agendada, uma vez por dia): prompt pronto em [prompt-rotina-clientes-em-risco.md](prompt-rotina-clientes-em-risco.md). Cruza o risco do Londrisoft OS (churn e saúde) com sinais recentes, cria até 10 cards por dia em "cliente em risco" (Origem = Rotina de risco), sem duplicar CNPJ com caso aberto.
6. **Tabela de margens e regras de abordagem**: definir por motivo × faixa de mensalidade × tempo de casa. Fica num documento do ClickUp que a rotina lê.
7. **Painel de indicadores de cancelamento** (tempo real ou diário):
   - maiores motivos;
   - valor cancelado (Mensalidade dos cancelados) e valor retido (Novo valor mensal ou Mensalidade dos retidos);
   - cancelamentos e retenções por gerente de contas;
   - clientes em risco tratados, parados (sem mudança de etapa há X dias), retidos e que chegaram ao cancelamento;
   - SLA: tempo entre a criação e o primeiro contato, e entre a criação e a decisão (retido/cancelado);
   - backups pendentes.

## 4. Pendências de decisão

- **Publicar o formulário:** cadastrar `SUPABASE_LONDRICONNECT_KEY` nas variáveis de ambiente do projeto na Vercel (Production e Development). Sem ela o formulário responde erro.

- Link do formulário aberto (CNPJ validado no servidor) ou por cliente: sugestão de link aberto com validação.
- Prazo de primeiro contato do SLA (sugestão: 1 dia útil).
- Critério de "parado" para os clientes em risco.
- Tabela de margens de retenção.
- Onde as rotinas vão rodar: tarefa agendada local (computador ligado) ou na nuvem (testar o acesso aos conectores).
