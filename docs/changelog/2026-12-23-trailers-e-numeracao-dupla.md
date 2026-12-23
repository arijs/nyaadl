# Trailers não são episódios, e nomes com duas numerações

## Prompt original

> No Touka Gettan e Smash Hit, há arquivos "XX sec Trailer" e "XX sec preview", estes arquivos não são números de episódios. E o Smash Hit eu vi que possui no mesmo nome de arquivo duas numerações de episódios distintas.

## O que mudou e por quê

Corrige dois avisos que ficaram como pendência em [2026-12-23-episodios-faltando-por-pasta.md](2026-12-23-episodios-faltando-por-pasta.md).

- **Trailers e previews:** a duração (`104 sec Trailer`, `15 sec preview`) era lida como número de episódio. A duração agora é ignorada, e `Preview`, `Promo` e `Teaser` entram na lista de extras que já tinha `Trailer`, `CM` e `Special`.
- **Duas numerações:** em `Smash Hit! - 03(1.5) (DVD)`, o `(1.5)` era lido como etiqueta de versão, como `(v2)` ou `(repack)`. Cada episódio virava um grupo, 13 no total. Esse segundo número agora é ignorado ao agrupar, e vale o primeiro, que segue a ordem dos arquivos. O nome completo continua na lista de arquivos.

A mudança só afeta a contagem e os grupos da tela. A decisão de baixar ou não um torrent continua comparando os nomes como estão.

## Antes / depois

- **Touka Gettan:** antes `Missing ep 27–103, 105–135`; agora sem aviso.
- **Smash Hit:** antes 13 grupos e `Missing ep 13–14, 16–29`; agora 2 grupos (12 episódios, 1–12, e os extras) sem aviso.
- **Tenchi Muyo GXP:** `30 Sec Promo` tinha o mesmo problema; o aviso 27–29 sumiu.
- **Kyou Kara Maoh 3rd Season:** `01 (79)` tinha o mesmo problema; 14 grupos viraram 1.
- **Contagem corrigida, sem mudança de aviso:** Clannad, Nogizaka Haruka, Koufuku Graffiti, Anne Happy e Banana Fish, que contavam promos, previews ou CMs como episódios.

## Como foi testado

- Suíte completa: 393 de 393. `tsc --noEmit` e `vite build` sem erros. O projeto não tem linter.
- Comparação dos 4.296 targets reais antes e depois, só leitura: mudaram apenas as 9 pastas acima. As pastas com aviso foram de 51 para 48.
- No Chrome, em `http://localhost:5173`: Touka Gettan, Smash Hit e Kyou Kara Maoh.

## Testes criados/alterados

- `src/backend/services/localLibraryService.test.ts`: durações, trailers, previews, promos e numeração dupla.
- `src/backend/services/watchTargetFilesService.test.ts`: pasta com numeração dupla e previews, com arquivos reais em pasta temporária.

## Pendências

- Spy x Family Cour 2 480p ainda avisa 14–17: a pasta tem um arquivo com a numeração contínua da série (`Spy x Family - 18`, do SubsPlease) junto dos 01–13 do Cour 2.
- Tenchi Muyo GXP: os extras `Tenchi Web 1`, `3` e `4` ainda contam como episódios no grupo de extras, que por isso mostra uma nota cinza. Não geram aviso vermelho.
