# Remover a rolagem horizontal em telas estreitas

## Prompt original

> vamos arrumar a rolagem horizontal, mesmo que seja anterior a esta mudança

## O que mudou e por quê

Em 390 px a página ficava 594 px mais larga que a tela. O problema foi visto ao testar a [importação de pastas do qBittorrent](2026-12-23-importar-pastas-qbittorrent.md) e já existia. Eram três causas, todas de largura mínima:

- **Blacklist manager:** a coluna da lista crescia até caber o título mais longo.
- **Scraping status:** o campo de busca tinha largura mínima fixa, ao lado do título da seção.
- **Watched roots e Execution state:** em 320 px, a coluna não encolhia abaixo do conteúdo.

## Antes / depois

- **Antes:** no celular era preciso rolar a página para o lado.
- **Depois:**
  - A página cabe na tela a partir de 320 px.
  - No celular, os títulos longos da blacklist quebram linha, e os controles de Scraping status ficam abaixo do título.
  - Em telas largas o visual é o mesmo. Um título da blacklist que não couber é cortado e aparece inteiro ao passar o mouse.

## Como foi testado

- **No Chrome, com todas as seções abertas:** 320, 390, 640, 768, 1200 e 1400 px, com a blacklist real (329 itens). Nenhuma rolagem horizontal e nenhum elemento além da borda.
- `tsx --test`: 380 de 380. `tsc --noEmit`: sem erros. `vite build`: concluído.

## Testes criados/alterados

Nenhum. O projeto não tem teste em navegador, e largura de layout só pode ser medida em um.
