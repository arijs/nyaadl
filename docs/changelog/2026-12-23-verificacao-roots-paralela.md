# Verificação dos roots no disco em paralelo

## Prompt original

> dá pra otimizar mais a verificação dos roots no disco?

## O que mudou e por quê

Depois de [2026-12-23-contagem-targets-por-root.md](2026-12-23-contagem-targets-por-root.md), o que restava do tempo do
`/api/status` era a verificação dos 687 roots, feita uma pasta por vez. Agora todas são consultadas em paralelo.

Descartado: listar só as 9 pastas-pai dos roots (1 ms, contra 16 ms). Exigiria tratar à parte raiz de disco, links e
maiúsculas/minúsculas para ganhar cerca de 15 ms. Guardar o resultado em cache também foi descartado, porque a tela
demoraria a mostrar um disco desligado.

## Antes / depois

- `/api/status`: de cerca de 100 ms para cerca de 35 ms.
- O estado, os avisos e a ordem dos roots na tela não mudam.

## Como foi testado

- `tsx --test`, em duas metades: 383 de 383. `tsc -p tsconfig.json --noEmit` e `vite build`: sem erros. O projeto não
  tem linter.
- Servidor real em `http://localhost:8900`: a lista dos 687 roots é idêntica antes e depois, na mesma ordem.

## Testes criados/alterados

- `src/backend/services/watchlistService.test.ts` (novo): ordem dos roots, pasta que não existe e caminho que não é pasta.
