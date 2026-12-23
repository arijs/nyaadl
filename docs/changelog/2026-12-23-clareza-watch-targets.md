# Watch targets: caminho do root, contagem de episódios e torrents de batch

## Prompt original

> Eu não entendo algumas coisas no bloco de watch targets... veja o exemplo do print. Preciso que seja mostrado o caminho completo do root e não só o nome, pois temos muitos casos de roots com o mesmo nome em caminhos/discos diferentes.
> Também, não sei por que mostra "0 eps" mas há vários arquivos no target. Não sei por que tem o botão "rebuild qb index", e quando eu ia querer/precisar clicar nele.

O print mostra `[-__-'] Macross Frontier [BD 720p FLAC]`, com "0 eps" e "25 file(s) not in the qBittorrent index".

## O que mudou e por quê

- **Root:** a tela mostrava só o nome da pasta, e o filtro juntava roots de mesmo nome em discos diferentes. Agora tudo
  usa o caminho completo.
- **"0 eps":** o episódio só era reconhecido em `Título - 01` ou `S01E01`. A contagem agora lê também `Título 01 [BD]`,
  `Título_-_01_` e `Título Ep01`, e a tela sempre diz quantos arquivos há. A leitura nova é mais solta, então vale só
  para a contagem: a regra que decide se um torrent já foi baixado não mudou.
- **Botão de reconstruir o índice:** aparecia por um erro. O qBittorrent registra um batch pela pasta, e o nyaadl só
  procurava pelo caminho de cada arquivo. No índice real, 17.830 de 38.896 arquivos estavam nessa situação; só 1.029
  não têm torrent conhecido no índice. Agora a pasta também é procurada.
- Quando dois torrents têm o mesmo conteúdo, vale o que tem link do Nyaa (85 casos no índice real).

## Antes / depois

- Linha do target: de `2008.2 Primavera / no-source / mono · 0 eps` para
  `K:\2008.2 Primavera / no-source / mono · 25 files · 25 eps (1–25)`.
- Sem número de episódio no nome (filmes, OVAs, aberturas), aparece só a quantidade de arquivos.
- Filtro de root: uma opção por caminho. A busca por texto também aceita o caminho.
- Arquivos de batch mostram o torrent de onde vieram.
- O botão agora se chama `Reload torrent list`, só aparece se sobrar arquivo sem torrent, e o texto ao lado diz quando
  usar: depois de mover ou renomear torrents no qBittorrent. Torrents novos são achados sozinhos.

## Como foi testado

- `tsx --test`, em duas metades: 389 de 389. `tsc -p tsconfig.json --noEmit` e `vite build`: sem erros. O projeto não
  tem linter.
- Contagem nova conferida sobre os 4.296 targets reais, só com leitura.
- No Chrome, com o target do print: 25 arquivos, 25 episódios, todos com o torrent #826022, sem o botão. Sem erros no
  console e sem rolagem horizontal em 320, 390 e 768 px.

## Testes criados/alterados

- `src/backend/services/watchTargetService.test.ts`: roots de mesmo nome em caminhos diferentes.
- `src/backend/services/watchTargetFilesService.test.ts`: batch achado pela pasta e contagem de arquivos e episódios.
- `src/backend/services/qbittorrentIndexService.test.ts`: dois torrents com o mesmo conteúdo.

## Pendências

- Arquivo com vários episódios (`Ep01-03`) conta como um só, e os outros podem aparecer como faltando.
- Um arquivo colocado à mão na pasta de um batch aparece como parte desse batch.
