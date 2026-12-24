# COL-T01 — Esito della lista di controllo

Lista: `docs/verifiche/col-t01.md`. Eseguita dal 24/12/2026. Gli esiti dei passi dell'utente sono scritti sotto sua dettatura.

## A. Fase test

| # | Esito |
|---|---|
| A1 | Come atteso (24/12/2026, fase test). Lint e typecheck verdi. `pnpm test`: 4 test falliti, tutti attesi (i tre di `readme-col-t01.test.ts`, per il segnaposto di COL-T01 nel README, e quello di `configurazioni.test.ts` su `.env.collaudo.example`, che non c'era), e 5846 passati. Nel primo giro completo era andata rossa anche una prova di `tests/unit/infra/backup-sh.test.ts` (OPS-002), che COL-T01 non tocca: rilanciata da sola passa (73 su 73), e il secondo giro completo ha solo i 4 attesi. |
| A2 | Come atteso (24/12/2026, fase test). Le prove del collaudo non sono state lanciate. `test:e2e` con la configurazione normale: 117 passate, nessuna di `tests/e2e/collaudo/`. |

## B. Fase codice, in locale

| # | Esito |
|---|---|
| B1 | Come atteso (24/12/2026). Sezione «COL-T01» del README scritta: k6 2.4.0 (rilascio del 12/11/2026), impronta SHA-256 del `.deb` letta nel file `k6-v2.4.0-checksums.txt` del rilascio; `AUTH_RATE_LIMIT_TEST_ALLOW_IP` con il modo di leggere l'indirizzo, il blocco per scrivere la riga, la ricreazione dell'app, la nota su `check-env-app.sh` e la rimozione nel passaggio alle chiavi reali. `.env.collaudo.example` scritto con i tre nomi vuoti e un commento. `pnpm lint`, `pnpm typecheck` e `pnpm test` verdi: 5850 test su 5850. |
| B2 | Come atteso (24/12/2026): `test:e2e` con la configurazione normale, 117 passate, nessuna prova del collaudo. |

## P. Preparativi

| # | Esito |
|---|---|

## G. Il giro automatico

| # | Esito |
|---|---|

## S. Le prove semi-automatiche

| # | Esito |
|---|---|

## R. Le prove manuali

| # | Esito |
|---|---|

## Z. Pulizia

| # | Esito |
|---|---|
