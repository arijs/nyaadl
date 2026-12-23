# Watch targets: todos os vídeos da pasta, episódios agrupados e batches

## Prompt original

> sim, pode fazer as duas correções.
> Outra coisa: o torrent #258711 "[A-E]_Tenshi_na_Konamaiki_01-50_[Complete]" me diz "Missing ep 36.", mas o arquivo "[a-e]_Tenshi_na_Konamaiki_36_[DVD]_v2.avi" existe (229.9 MiB).
> Nesse mesmo torrent, acho que precisamos de um tratamento melhor para batches/lotes, pra mostrar os dados do torrent na pasta em vez de repetir em cada arquivo

As "duas correções" são mostrar todos os vídeos da pasta e contar os episódios de arquivos como `Ep01-03`.

## O que mudou e por quê

- **Todos os vídeos:** a lista só trazia arquivos com nome e resolução compatíveis com os da pasta. Isso escondia
  27.702 arquivos, e 1.504 targets com vídeos apareciam vazios. A pasta inteira é o target, então agora todos entram.
- **Vários episódios por arquivo:** `Ep01-03`, `01 & 02` e `11-12` contam todos os episódios.
- **Ep 36:** o `_v2` solto no fim do nome impedia a leitura. O 50 (`50_Final_Episode`) também não era lido. Outros
  formatos encontrados nos targets reais foram incluídos, e o número que se repete em todos os arquivos é tratado como
  parte do título (`Ulysses 31`).
- **Batches:** a lista de arquivos é agrupada por torrent, e os dados dele aparecem uma vez, no topo.

A leitura de episódios nova vale só para a tela e para a ordem dos arquivos. A regra que decide o que baixar ou o que
já foi baixado não mudou. O Details crawler usa a mesma lista de arquivos, então passa a achar o torrent de mais targets.

Corrige limitações citadas em [2026-12-23-clareza-watch-targets.md](2026-12-23-clareza-watch-targets.md).

## Antes / depois

- Arquivos listados: de 38.896 para 66.598. Targets sem nenhum arquivo: de 1.601 para 97.
- Konamaiki: de "48 eps (1–49), missing 36" para "50 files · 50 eps (1–50)", com o torrent #258711 mostrado uma vez.
- Detective Academy Q: de 24 para 46 arquivos, sem o aviso de 13 a 34 faltando.
- Arquivos sem torrent também são agrupados, com uma só mensagem.

## Como foi testado

- `tsx --test`, em duas metades: 389 de 389. `tsc -p tsconfig.json --noEmit` e `vite build`: sem erros. O projeto não
  tem linter.
- Contagem comparada antes e depois nos 4.296 targets reais, só com leitura: nenhum perdeu episódios.
- No Chrome: Konamaiki, Detective Academy Q e Mushishi (batches), Frieren (um torrent por episódio) e Gin no Saji (sem
  torrent). Sem erros no console e sem rolagem horizontal em 320 e 390 px. O agrupamento na tela não tem teste
  automatizado, porque o projeto não tem testes de navegador.

## Testes criados/alterados

- `src/backend/services/localLibraryService.test.ts`: novos testes de leitura de episódios e de contagem de todos os
  vídeos. Dois testes de `countMatchingLocalFiles` foram removidos junto com a função, que filtrava arquivos pelo nome.

## Pendências

- Vídeos em subpastas do target não aparecem na lista.
- O aviso de episódio faltando é calculado por versão (fonte ou etiqueta no nome). Se os episódios da pasta estão
  divididos entre versões, uma pode indicar falta de um episódio que está na outra.
