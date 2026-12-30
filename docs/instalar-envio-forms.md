# Instalar o envio em lote ao Forms do Financeiro

Faça uma vez só, com a conta Google que já usava o envio da planilha (ela precisa poder editar o Forms).
O script da planilha não muda e não deve ser apagado.

O mesmo script também lê a planilha de respostas do Forms ("Novo demandas"), para a lista **Renegociados no
formulário**. A conta que instala precisa conseguir abrir essa planilha; basta poder ver.

## 1. Criar o script

1. Abra [script.new](https://script.new) e dê o nome **Envio ao Forms – CS Hub**.
2. Apague o que estiver no editor e cole todo o conteúdo de `scripts/forms-renovacao.gs`.
3. Salve, escolha a função **instalar** no topo e clique em **Executar**.
4. Autorize quando o Google pedir (Forms e Planilhas). Se aparecer "O Google não verificou este app", clique em **Avançado** e
   continue: o app é o seu próprio script.
5. Confira no registro se aparece "Planilha de respostas encontrada". Depois, copie o valor que aparece depois de `RENOVACAO_FORMS_CHAVE =`. Trate como senha: não
   mande por chat nem por e-mail.

## 2. Publicar o script

1. Clique em **Implantar → Nova implantação → App da Web**.
2. Em "Executar como", escolha **Eu**. Em "Quem pode acessar", escolha **Qualquer pessoa**. O CS Hub não tem login
   Google, e quem protege o endereço é a chave: sem ela, o script não responde nada.
3. Clique em **Implantar** e copie a **URL do app da Web** (termina em `/exec`).

## 3. Cadastrar na Vercel

No projeto do CS Hub, em **Settings → Environment Variables**, ambiente **Production**:

| Nome | Valor |
|---|---|
| `RENOVACAO_FORMS_URL` | a URL que termina em `/exec` |
| `RENOVACAO_FORMS_CHAVE` | a chave copiada do registro |

As variáveis só valem depois de um novo deploy.

## 4. Primeiro uso

1. No painel, abra **Disparos e rotinas → Ver e enviar** e clique em **Simular**. Nada é enviado.
2. Envie **um cliente só** e confirme com o Financeiro que a resposta chegou certa.
3. Depois, use o lote normalmente.

## Se algo mudar

- **Mudou o código do script:** Implantar → Gerenciar implantações → editar → **Nova versão**. A URL continua a mesma.
- **A chave vazou:** rode a função **trocarChave** e atualize a variável na Vercel.
- **Reenviar um cliente já enviado** (dados corrigidos, por exemplo): o script não repete. Use "Enviar pela extensão".
