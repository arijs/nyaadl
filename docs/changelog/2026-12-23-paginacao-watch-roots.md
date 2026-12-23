# Paginação e filtros nos watched roots

## Prompt original

> A lista de watch targets já tem paginação e filtros... precisamos fazer o mesmo nos watch roots, que está listando tudo de uma vez

## O que mudou e por quê

Com 687 roots, a seção mostrava todos de uma vez, e o `/api/status` levava a lista completa a cada chamada. Os roots
agora seguem o padrão dos watch targets: o backend filtra e pagina (`POST /api/watchlist/roots`), e a tela recebe 10
por vez.

A lista saiu do `/api/status`, porque só essa seção a usava. A verificação dos roots no disco foi junto, para a rota
nova. Paginar só na tela foi descartado: o status continuaria carregando e verificando tudo.

## Antes / depois

- Lista de roots: antes, todos de uma vez; agora, 10 por página, com Previous e Next.
- Filtros novos: por caminho e por estado (todos, disponíveis, ausentes), com a contagem de cada um.
- O aviso de root ausente diz quantos são, considera todos os roots e tem um botão que lista só eles.
- Ao adicionar uma pasta, os filtros são limpos e a lista vai para a última página, onde ela aparece.
- Adicionar, remover ou recarregar roots também atualiza a lista de watch targets, que antes ficava desatualizada.
- `/api/status` não traz mais `watchRootStatuses`.

## Como foi testado

- `tsx --test`, em duas metades: 385 de 385. `tsc -p tsconfig.json --noEmit` e `vite build`: sem erros. O projeto não
  tem linter.
- No Chrome, sobre uma cópia da configuração real com um root inexistente a mais: paginar, buscar, busca sem resultado,
  listar só os ausentes, adicionar e remover. Sem erros no console e sem rolagem horizontal em 320, 390 e 768 px.
- A tela não tem teste automatizado, porque o projeto não tem testes de navegador.

## Testes criados/alterados

- `src/backend/services/watchTargetService.test.ts`: filtros, contagens e paginação dos roots.
- `src/backend/services/watchRootsE2e.test.ts` (novo): adicionar, listar, detectar pasta apagada e remover, com
  configuração e pastas reais temporárias.
