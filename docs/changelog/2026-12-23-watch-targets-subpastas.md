# Watch targets: vídeos em subpastas

## Prompt original

> mostra também os vídeos que estão em subpastas

## O que mudou e por quê

A lista de watch targets só lia os vídeos soltos na pasta do target. Agora lê também as subpastas, em qualquer nível.
Isso era uma pendência de [2026-12-23-watch-targets-todos-os-videos.md](2026-12-23-watch-targets-todos-os-videos.md).

Cada subpasta é um grupo próprio, com contagem própria. Somar tudo foi descartado: muitas subpastas são temporadas, e
duas temporadas de 51 episódios (Kodocha) apareceriam como "51 eps". Pastas de extras (Extras, Specials, NCOP, PV...)
não avisam episódio faltando.

O torrent de um arquivo é procurado pelo próprio arquivo e depois pelas pastas acima dele, até a pasta do target.

A busca por torrent já baixado continua como era: até dois níveis de subpasta e 200 arquivos. O Details crawler usa a
lista nova, com os arquivos soltos na pasta vindo primeiro.

## Antes / depois

- Arquivos listados: de 66.598 para 71.007. Targets sem nenhum arquivo: de 97 para 38, que não têm vídeo nenhum.
- Target com uma subpasta: o nome dela aparece depois do root, na mesma linha.
- Target com várias: "102 files · 2 groups", e a seta abre os grupos, cada um com o nome da subpasta e seu botão Files.
- O rótulo "combos" passou a ser "groups".

## Como foi testado

- `tsx --test`, em duas metades: 390 de 390. `tsc -p tsconfig.json --noEmit` e `vite build`: sem erros. O projeto não
  tem linter.
- Comparação nos 4.296 targets reais, só com leitura: a contagem dos arquivos fora de subpastas não mudou em nenhum.
- No servidor real, Kodocha, Steins;Gate, Fool Night, Aikatsu! e Kyou Kara Maou: todos os arquivos consultados com o
  torrent identificado.
- No Chrome: uma subpasta (Fool Night) e várias (Kodocha). Sem erros no console e sem rolagem horizontal em 320 e
  390 px. A tela não tem teste automatizado, porque o projeto não tem testes de navegador.

## Testes criados/alterados

- `src/backend/services/watchTargetFilesService.test.ts`: grupos por subpasta, extras sem aviso de falta e torrent
  achado pela subpasta, com pastas reais temporárias.
