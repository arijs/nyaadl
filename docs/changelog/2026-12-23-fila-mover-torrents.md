# Fila para mover torrents de pasta pelo nyaadl

## Prompt original

> a api http do qbittorrent permite mover torrents de pasta e manter o rastreamento/seeding no novo local?

> Sim, quero adicionar suporte a mover os torrents pelo nyaadl, mas que o nyaadl observe as pastas durante a transferência e que detecte quando a transferência acabar e confira o torrent no qb ao terminar. Inclusive com suporte a uma fila de transferências, pra mover um lote de torrents em série, um de cada vez, usando um campo de texto como entrada, com os caminhos de origem e destino, e o nyaadl identifique o torrent pelo caminho ou avise se não encontrar

> O texto do input deve ter suporte a 'escapar' os caminhos, para as setas "->" não causarem um possível conflito se houver um caminho com uma "seta" dentro

## O que mudou e por quê

Mover séries entre discos sem perder o seeding exigia fazer uma a uma na interface do qBittorrent. O nyaadl agora faz isso em fila, com `torrents/setLocation`: quem move os arquivos é o qBittorrent, e o nyaadl observa e confere.

Decisões do usuário (2026-12-23):

- **Formato da lista:** `> pasta-mãe` com as origens abaixo, e ` -> caminho final` para dar destino ou nome próprio a uma origem.
- **Escape:** caminhos entre aspas duplas. A barra invertida não serve de escape porque é o separador do Windows. Linha ambígua é recusada, nunca adivinhada.
- **Conferência:** rápida por padrão, com recheck opcional por lote.
- **Falha:** pausa a fila, para um disco cheio não derrubar os itens seguintes.

Escolhas de implementação:

- **Um item por torrent:** na maioria das pastas de série há um torrent por episódio.
- **O fim é decidido pelo qBittorrent** (saiu de `moving` e o `save_path` é o novo). O tamanho dos arquivos no destino serve só para mostrar o progresso.
- **Torrents que dividem arquivos são recusados:** mover um deixaria o outro sem eles. Só dividir a pasta não impede.
- **Arquivo já existente no destino bloqueia o item:** o qBittorrent manteria o existente em vez de copiar.
- **Fora do escopo:** renomear o conteúdo do próprio torrent, que exige `renameFile`/`renameFolder`.

O funcionamento está descrito em "Move torrents", no [README](../../README.md).

## Antes / depois

- **Antes:** o nyaadl só adicionava torrents ao qBittorrent.
- **Depois:**
  - Nova seção **Move torrents** no painel: colar a lista, conferir, adicionar à fila e acompanhar.
  - Novas rotas em `/api/moves` e novo arquivo `data/move-queue.json`.
  - A pasta de origem é removida quando fica vazia, e os watch targets são relidos.
  - Erros do qBittorrent em consultas passam a incluir o texto da resposta.

## Como foi testado

- `tsx --test` em duas metades paralelas: 368 de 368 (278 + 90).
- `tsc --noEmit`: sem erros. `vite build`: concluído. O projeto não tem linter.
- **E2E automatizado:** do texto colado até a fila concluída, com login, recheck e arquivos movidos de verdade, contra um servidor HTTP que imita o qBittorrent.
- **qBittorrent real (v5.2.3), só a prévia, sem mover nada:** backend sobre uma cópia de `data/`. Reconheceu uma série com 12 torrents e um batch. Recusou, com o motivo certo, arquivos compartilhados ("Earl and Fairy"), parte de um batch, caminho inexistente e seta ambígua. Seis linhas em 8,7 s.
- **Tela, em Edge headless (1200 px e 390 px):** prévia real e fila simulada, sem erros no console nem rolagem horizontal.

## Testes criados/alterados

- `src/backend/services/moveListService.test.ts` (novo)
- `src/backend/services/moveQueueService.test.ts` (novo)
- `src/backend/services/moveQueueE2e.test.ts` (novo)
- `src/backend/services/qbittorrentIndexService.test.ts` (campo `save_path` no exemplo)

## Pendências

- Mover um torrent real entre dois discos. Falta confirmar se, no Windows, o arquivo já aparece no destino com o tamanho final no começo da cópia. Nesse caso, os bytes mostrados durante a cópia não são confiáveis; a detecção do fim não é afetada.
