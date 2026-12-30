# Instalar o SyncReading

São três partes: o script no seu Google Drive, o app no GitHub Pages e a conexão dos aparelhos. As duas primeiras se fazem uma vez só, no computador.

## 1. Script no Google Drive

1. Abra [script.google.com](https://script.google.com) com a conta Google que vai guardar os livros e crie um **Novo projeto**. Dê o nome `SyncReading`.
2. Apague o conteúdo de `Código.gs` e cole o de [`apps-script/Code.gs`](../apps-script/Code.gs).
3. Em **Configurações do projeto** (engrenagem), ligue **Mostrar o arquivo de manifesto "appsscript.json" no editor**.
4. Volte ao editor, abra `appsscript.json` e troque o conteúdo pelo de [`apps-script/appsscript.json`](../apps-script/appsscript.json). Salve.
5. No alto, escolha a função `configurar` e clique em **Executar**. O Google pede autorização. Ele pode avisar que o app não foi verificado, porque o script é seu e não passou por revisão pública. Nesse caso, use **Avançado** para continuar.
6. O **Registro de execução** mostra `CÓDIGO SECRETO: …`. Guarde esse código como uma senha.
7. Clique em **Implantar → Nova implantação → App da Web**:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**
8. Copie o endereço que termina em `/exec`.

"Qualquer pessoa" é necessário para o app alcançar o script sem tela de login. Sem o código secreto, o script recusa o pedido. A permissão pedida vale só para os arquivos que o próprio SyncReading cria, não para o resto do seu Drive.

## 2. App no GitHub Pages

1. Crie um repositório **público** no GitHub, por exemplo `syncreading`. Ele contém só o código do app, nunca seus livros nem o código secreto.
2. Envie esta pasta para a branch `main`.
3. Em **Settings → Pages**, escolha **Source: GitHub Actions**.
4. Abra **Actions → Publicar → Run workflow** e rode na branch `main`. A primeira execução, feita antes do passo 3, aparece com erro, e isso é esperado.
5. Quando a nova execução terminar, o app estará em `https://SEU-USUARIO.github.io/syncreading/`.

## 3. Seus aparelhos

1. **No primeiro aparelho**, abra o app, vá em **Configurações**, informe o endereço `/exec` e o código secreto e toque em **Conectar**.
2. **Nos outros**, use **Conectar outro aparelho** no primeiro e leia o código QR com a câmera.
3. Instale como aplicativo:
   - **Android (Chrome):** menu ⋮ → **Instalar app**
   - **Windows (Chrome ou Edge):** ícone de instalar na barra de endereço
   - **iPhone e iPad (Safari):** Compartilhar → **Adicionar à Tela de Início**. O app instalado não herda a conexão feita no Safari: conecte dentro dele, em Configurações.

## Se precisar

- **Perdeu um aparelho:** execute `trocarCodigo` no editor do script e reconecte os outros com o código novo.
- **Mudou o `Code.gs`:** use **Implantar → Gerenciar implantações → Editar → Nova versão**. Uma *nova implantação* mudaria o endereço.
- **Não apague a pasta SyncReading do Drive.** Livros guardados só nela se perdem quando a lixeira é esvaziada.
