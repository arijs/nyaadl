# Fila de mover torrents: itens falhavam porque `torrents/files` congela o qBittorrent

## Prompt original

> apaga a branch feat/move-queue. Escolhe um torrent rastreado pequeno, e testa pelo chrome a movimentação dele

## O que mudou e por quê

Primeira movimentação real da fila de [2026-12-23-fila-mover-torrents.md](2026-12-23-fila-mover-torrents.md). O item falhou duas vezes com "Timed out while contacting qBittorrent", antes de mover qualquer coisa.

- **Causa:** no qBittorrent com 28 mil torrents, `torrents/files` congela o programa inteiro, mesmo para um torrent de um arquivo: 23 s numa medição e mais de 60 s nas duas falhas. `torrents/info` responde em 0,2 s.
- **Torrent de um arquivo só:** o `content_path` é o próprio arquivo, então nome e tamanho saem do `torrents/info`, sem chamar `torrents/files`.
- **Batches:** continuam precisando de `torrents/files`, uma vez por item, com limite de 5 minutos em vez de 1.
- **`setLocation` e `recheck` que estouram o tempo:** o qBittorrent pode ter aceitado o pedido. O item passa a ser observado, em vez de falhar.

## Antes / depois

- **Antes:** cada item podia congelar o qBittorrent e falhar por tempo esgotado.
- **Depois:** torrents de um arquivo não causam o congelamento. Batches ainda podem causá-lo uma vez por item.

## Como foi testado

- `tsx --test` em duas metades paralelas: 370 de 370 (278 + 92). `tsc --noEmit`: sem erros.
- **Real, pelo painel no Chrome, com qBittorrent v5.2.3:** `[Erai-raws] Lycoris Recoil - Friends Are Thieves of Time - 01 [480p]` (36,8 MiB, em seeding).
  - Ida de `Q:` para `G:\nyaadl-teste`, por **Retry** do item que falhou e com recheck: concluída em 21 s.
  - Volta para a pasta original, com `"origem" -> "destino"` e sem recheck: concluída em 4 s.
  - Nos dois sentidos: SHA-256 idêntico, arquivo ausente na origem, estado `stalledUP` a 100%, 6 seeds e tracker ativo.

## Testes criados/alterados

- `src/backend/services/moveQueueService.test.ts`: dois testes de regressão (arquivos sem `torrents/files`; pedido que estoura o tempo).
- `src/backend/services/moveQueueE2e.test.ts`: confirma que `torrents/files` não é chamado para torrents de um arquivo.

## Pendências

- Mover um batch real, que ainda usa `torrents/files`.
- O torrent era pequeno demais para mostrar se o arquivo aparece no destino já com o tamanho final no começo da cópia.
