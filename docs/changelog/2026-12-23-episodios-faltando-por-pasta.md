# Aviso de episódio faltando por pasta

## Prompt original

> o que podemos fazer no aviso de episódio faltando quando há versões misturadas?

> faz a opção 3

A opção 3 era: um aviso por pasta, somando todas as versões e visível sem abrir os grupos, mais uma nota discreta em cada versão que tem o buraco.

## O que mudou e por quê

O aviso "Missing ep" era calculado em cada grupo de versão (fonte, tag, multisub). Quando uma versão completava a outra, o episódio aparecia como faltando mesmo estando na pasta: o Behemoth 720p acusava o 4 na versão HIDIVE, e a AMZN tem o 4. O aviso também só aparecia ao abrir os grupos.

Agora a conta junta os episódios de todas as versões da mesma pasta. Cada subpasta tem a própria conta, para uma temporada não cobrir a falta de outra. Pastas de extras continuam sem aviso.

Alternativas descartadas: só esconder o aviso quando outra versão tem o episódio (o aviso continuaria escondido nos grupos) e o aviso por pasta sem a nota (não daria para saber qual versão está incompleta). O usuário escolheu a opção 3 em 2026-12-23.

A decisão de baixar ou não um torrent não usa essa conta e não mudou.

## Antes / depois

- **Aviso vermelho:** antes, um por versão, dentro dos grupos. Agora, um por pasta, logo abaixo do caminho do root, sem precisar abrir nada. Com vários grupos, o de uma subpasta começa com o nome dela.
- **Nota cinza na versão:** `Ep 4 only in another version`, nos grupos abertos.
- **Números seguidos:** antes `14, 15, 16, 17, 18`; agora `14–18`.
- **Buraco entre versões:** passa a ser avisado (Clannad After Story tem 1–22 em uma versão e 25 em outra: `Missing ep 23–24`).
- **`POST /api/watchlist/targets`:** `missingEpisodes` saiu de cada grupo e foi para a linha do target, por pasta. Os grupos ganharam `otherVersionEpisodes`.

## Como foi testado

- Suíte completa: 392 de 392. `tsc --noEmit` e `vite build` sem erros. O projeto não tem linter.
- Nos 4.296 targets reais, só leitura: as pastas com aviso caíram de 85 para 51, e 47 versões ganharam a nota cinza.
- No Chrome, em `http://localhost:5173`, com os dados reais: Behemoth, Clannad, Clannad After Story, Black Jack TV e Churuya-san. Em 320 e 390 px não há rolagem horizontal.

## Testes criados/alterados

- `src/backend/services/watchTargetFilesService.test.ts`: versão que completa a outra, buraco entre versões, temporadas separadas e extras sem aviso, com arquivos reais em pasta temporária.
- `src/backend/services/localLibraryService.test.ts`: ajustado ao novo formato.
- `src/frontend/lib/episodeRanges.test.ts`: números seguidos em faixas.

## Pendências

- Alguns avisos ainda são duvidosos, porque o número lido no nome não é de episódio ou é de outra numeração: Spy x Family Cour 2 480p (14–17), Touka Gettan, Tenchi Muyo GXP e Smash Hit.
