# Importar pastas de torrents que já estão no qBittorrent

## Prompt original

> O nyaadl adiciona os watch roots e watch targets só do que é adicionado por ele no qbittorrent. Eu quero fazer um jeito do nyaadl importar torrents que já estão no QB, opcionalmente filtrado por categorias/tags e paginado, e rastrear esses watch roots e targets de torrents baixados por fora do nyaadl.

## O que mudou e por quê

Cerca de 19 mil dos 28 mil torrents do qBittorrent estavam em pastas que o nyaadl não rastreava. Agora ele agrupa os torrents por pasta e deixa escolher quais passar a rastrear.

Decisões do usuário (2026-12-23):

- **O que rastrear:** o root inteiro ou só algumas pastas dele. Rastrear apenas roots traria tudo o que está em pastas misturadas, como `I:\`.
- **Histórico:** os torrents importados que vieram do Nyaa são registrados como `already_downloaded`.

Escolhas de implementação:

- **A paginação é do nyaadl, não do qBittorrent:** ele leva de 3 a 13 s por consulta, qualquer que seja o tamanho da página.
- **Replay de um `already_downloaded` sem arquivo local reconhecido:** antes reenviava o torrent, e falhava se nenhum target casasse. Com milhares de batches importados isso seria comum. Agora, se o torrent está no qBittorrent, ou se não há target para recebê-lo, ele só é listado. `force resubmit` não mudou.
- **`normalizeText` guarda os resultados:** com 8 mil targets, casar uma página de 75 torrents levava 5,7 s e passou a levar 0,25 s.
- **Torrents importados têm `page: 0`:** nunca vieram de uma listagem, e por isso não disparam a releitura dos snapshots a cada início.

O funcionamento está descrito em "Import from qBittorrent", no [README](../../README.md).

## Antes / depois

- **Antes:** só entravam roots digitados à mão ou criados ao aprovar um torrent.
- **Depois:**
  - Novo painel **Import from qBittorrent** em Watched roots: filtro por tag, categoria e caminho, lista paginada e importação de roots ou pastas.
  - Pastas avulsas aparecem em Watch targets, com o botão **Stop watching**.
  - `data/folders-config.json` pode ter a lista `targets`. Arquivos antigos continuam válidos.
  - Rotas novas em `/api/qbittorrent/import` e `DELETE /api/watchlist/targets`.
  - Mover torrents para uma pasta avulsa não avisa mais que o destino está fora dos roots.

## Como foi testado

- `tsx --test` em duas metades paralelas: 380 de 380 (275 + 105).
- `tsc --noEmit`: sem erros. `vite build`: concluído. O projeto não tem linter.
- **E2E automatizado:** servidor HTTP que imita o qBittorrent e pastas reais. Cobre filtro, importação, reimportação sem duplicar, replay e remoção.
- **qBittorrent real (v5.2.3), só leituras:** backend sobre uma cópia de `data/`, em outra porta. Listou 726 roots. O filtro por tag levou de 3 a 11 s na primeira consulta e 0,2 s na página seguinte. Importou na cópia `L:\2023.2 Primavera`, com 1.141 registros no histórico, e uma pasta avulsa, em 1,9 s.
- **Tela, no Chrome (janela larga e 390 px):** filtrar, paginar, buscar, importar e parar de rastrear, sem erros no console.

## Testes criados/alterados

- `src/backend/services/qbittorrentImportService.test.ts` (novo)
- `src/backend/services/qbittorrentImportE2e.test.ts` (novo)
- `src/backend/services/watchTargetService.test.ts`
- `src/backend/services/decisionBackfillService.test.ts`

## Pendências

- O filtro por categoria só foi testado sem categorias, porque o qBittorrent usado não tem nenhuma.
