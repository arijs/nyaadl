# Contagem de watch targets por root mais rápida

## Prompt original

> sim, otimiza a contagem de targets por root

## O que mudou e por quê

Depois da importação de [2026-12-23-importar-pastas-qbittorrent.md](2026-12-23-importar-pastas-qbittorrent.md), o
nyaadl passou de 17 para 687 roots, com 4.296 watch targets. A contagem comparava cada root com todos os targets, cerca
de 3 milhões de comparações de texto a cada `/api/status`. A página de watch targets fazia a mesma busca.

Agora cada pasta procura o seu root subindo pelas pastas-pai, em uma tabela de roots. A mesma busca atende a contagem,
a página de watch targets, a ordem do crawler de detalhes e o aviso de destino da fila de movimentação.

Guardar a contagem em cache foi descartado: calcular leva poucos milissegundos, e o cache teria de ser invalidado a
cada mudança de root ou target.

## Antes / depois

- `/api/status`: de cerca de 590 ms para cerca de 100 ms. O que resta é quase todo a verificação dos 687 roots no disco.
- Página de watch targets: de cerca de 400 ms para cerca de 50 ms.
- Root cujo nome é o começo do nome de outro (`Q:\S` e `Q:\S 2`): os targets do segundo não contam mais no primeiro.
- Root dentro de outro root: os targets do root interno contam só nele, e não mais nos dois.

Nos dados atuais não há nenhum dos dois últimos casos, e nenhuma contagem mudou.

## Como foi testado

- `tsx --test`, em duas metades: 382 de 382. `tsc -p tsconfig.json --noEmit`: sem erros. O projeto não tem linter.
- Contagem antiga e nova sobre a configuração real: 687 roots, nenhuma diferença; de cerca de 500 ms para 6 ms.
- Servidor real reiniciado em `http://localhost:8900`, com os tempos acima medidos antes e depois.

## Testes criados/alterados

- `src/backend/services/watchTargetService.test.ts`: root mais profundo, prefixo igual entre roots e contagem por root.
