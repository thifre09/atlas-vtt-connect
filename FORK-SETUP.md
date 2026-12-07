# Como publicar e instalar esta build

Este repositório é o [Connect for Atlas VTT](https://github.com/evolJoaoBento/atlas-vtt-connect) no commit `cac136e` (6 de dezembro de 2026), com um commit por cima que altera só estes arquivos: `manifest.json` (descrição e versão 0.15.1), `versions.json`, `README.md` (aviso de fork) e este guia. **O código-fonte é o do original.**

O objetivo é simples: o original não publica releases desde a 0.9.0, então esta cópia existe para o GitHub compilar o plugin por você (o fluxo `release.yml` já faz isso quando você cria uma tag).

> **Importante:** quem preparou este pacote não conseguiu compilar nem rodar os testes (sem acesso a instalação de pacotes). Se a compilação no GitHub falhar, o erro aparece no log do Actions; nesse caso, copie o log e peça ajuda. Também não testei o plugin dentro do Obsidian.

## O que você precisa

- Uma conta gratuita no GitHub.
- Git instalado no computador.
- Obsidian 1.8.7 ou mais novo, no desktop.
- Atlas VTT instalado pelos plugins da comunidade, numa versão entre 0.15 e 0.22.

Jogadores que entram pelo navegador não instalam nada.

## 1. Criar o repositório no GitHub

1. No GitHub, **New repository**. Escolha um nome (por exemplo `atlas-vtt-connect`), marque **Public** e **não** adicione README, .gitignore nem licença (deixe vazio).
2. Coloque o arquivo `packaging-changes-v2.patch` numa pasta de trabalho, abra um terminal nessa pasta e rode (troque `SEU-USUARIO` e `NOME-DO-REPO`):

```
git clone https://github.com/evolJoaoBento/atlas-vtt-connect.git
cd atlas-vtt-connect
git checkout -B main cac136ea4f11d342b91080284e2a8bca4f78fc12
git apply --ignore-whitespace ../packaging-changes-v2.patch
git add -A
git commit -m "Community build of Connect for Atlas VTT 0.15.1"
git remote rename origin upstream
git remote add origin https://github.com/SEU-USUARIO/NOME-DO-REPO.git
git push -u origin main
```

O `checkout` fixa o commit exato que foi revisado, mesmo que o autor original continue publicando mudanças. Se o `git commit` pedir seu nome e e-mail, configure com `git config --global user.name "Seu Nome"` e `git config --global user.email "voce@exemplo.com"`.

Mantenha o repositório **público**: a licença (AGPL-3.0) exige que o código de uma versão que você distribui fique acessível.

## 2. Ligar o GitHub Pages (a página que os jogadores abrem)

1. No repositório: **Settings → Pages → Source: GitHub Actions**.
2. Vá em **Actions → "Publish the player page" → Run workflow** (o primeiro push aconteceu antes de o Pages estar ligado, então rode à mão).
3. Quando ficar verde, a página estará em `https://SEU-USUARIO.github.io/NOME-DO-REPO/`. Abra esse endereço para conferir que carrega.

## 3. Gerar a release (os arquivos do plugin)

No terminal, na mesma pasta:

```
git tag 0.15.1
git push origin 0.15.1
```

A tag precisa ser exatamente `0.15.1`, sem `v` na frente: o fluxo confere que ela é igual à versão do `manifest.json`.

Em **Actions → Release** o GitHub roda verificação de tipos, lint, testes e a compilação. Se ficar verde, a aba **Releases** terá três arquivos: `main.js`, `styles.css` e `manifest.json`. Se ficar vermelho, abra o passo que falhou e copie o final do log.

## 4. Instalar no Obsidian

1. Se você tiver o Connect antigo instalado, desative e remova antes. O id do plugin é o mesmo (`atlas-vtt-connect`), então os dois não podem coexistir.
2. Garanta que o **Atlas VTT** está instalado e ativado.
3. Crie a pasta `SEU-VAULT/.obsidian/plugins/atlas-vtt-connect/` e coloque nela os três arquivos da release.
4. Em **Configurações → Plugins da comunidade**, atualize a lista e ative **Connect for Atlas VTT**.

Quem for jogar pelo Obsidian (em vez do navegador) precisa instalar do mesmo jeito, com a mesma versão.

## 5. Apontar a página de jogadores para a sua

Em **Configurações → Connect for Atlas VTT → Player page**, coloque `https://SEU-USUARIO.github.io/NOME-DO-REPO/` (com a barra no final).

Motivo: o plugin e a página precisam ser da mesma versão. A página padrão pertence ao autor original e muda quando ele atualiza; a sua só muda quando você mandar.

## 6. Teste antes da mesa de verdade

Com um amigo:

1. No Atlas, abra um mapa, clique em **Online session → Start online session → Copy link**.
2. O amigo abre o link, digita um nome e entra; você clica em **Allow**.
3. Clique com o botão direito num token → **Controlled by** → marque o amigo. Ele deve conseguir arrastar o token.
4. Peça para ele abrir a ficha (ícone de pergaminho) e rolar um dado.

## O que a conexão usa (privacidade)

PeerJS Cloud (`0.peerjs.com`) para os jogadores se encontrarem, o servidor STUN do Google (`stun.l.google.com:19302`) e a sua página do GitHub Pages. O jogo em si vai direto entre você e os jogadores. Detalhes em `PRIVACY.md`.

Em redes restritas (escritórios, escolas, dados móveis), a conexão direta pode falhar. Nesse caso, adicione um servidor de retransmissão (TURN) em **Configurações → Connect for Atlas VTT → Relay (TURN) servers**.

## Problemas comuns

- **O link de entrada não abre:** o Pages não foi publicado. Refaça o passo 2.
- **Aviso de versões diferentes:** você e os jogadores do Obsidian precisam estar com a mesma versão do plugin.
- **Aviso pedindo para instalar o Atlas, ou dizendo que ele não tem a API de extensões:** confira se o Atlas VTT está instalado, ativado e numa versão entre 0.15 e 0.22.
- **O `git apply` falhou:** confirme que você está na pasta `atlas-vtt-connect` clonada, no commit `cac136e` (o `checkout` do passo 1), e que o caminho do arquivo `.patch` está certo.

## Atualizar no futuro

O autor original continua publicando mudanças. Para trazê-las (o remoto `upstream` já existe depois do passo 1):

```
git fetch upstream
git merge upstream/main
```

Resolva conflitos (provavelmente só em `manifest.json`, `versions.json` e `README.md`), aumente a versão nos dois arquivos de versão, crie uma tag nova e instale de novo. Se o `README.md` do original passar a mudar a faixa de Atlas compatível, vale ler antes de atualizar o seu Atlas.
