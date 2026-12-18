# OPS-T04 — Esito della lista di controllo

Lista: `docs/verifiche/ops-t04.md`. Eseguita dal 17/12/2026. Gli esiti dei passi dell'utente sono scritti sotto sua dettatura (risposte e schermate mandate a Claude, senza il DSN e senza il token).

Ritorno ai test del 18/12/2026, dalla fase codice: in `tests/unit/config/next-config-sentry.test.ts` il modulo simulato diventa `@sentry/nextjs/config` (in Sentry 11 `withSentryConfig` si esporta solo da lì) e prima di ogni test `vi.resetModules()` (Vitest 5 azzera le chiamate dei mock prima di ogni test, e il secondo test non trovava la chiamata). La lista di controllo non cambia.

## A. Fase test

| # | Esito |
|---|---|
| A1 | Come atteso (17/12/2026, fase test). Lint verde; typecheck rosso solo per i moduli e le esportazioni nuove che mancano. `pnpm test`: 16 file falliti e 132 passati su 148, 43 test falliti e 4949 passati su 4992, solo nei file nuovi; i test di `check-health-deep.sh` e `check-sentry-dsn.sh` passano. |
| A2 | Come atteso (17/12/2026, fase test): 2 file falliti e 94 passati su 96, 6 test falliti e 1340 passati su 1346, solo in `health-deep.test.ts` (route mancante) e `ops-record-host-metrics.test.ts` (comando ancora segnaposto, uscita 64). |

## B. Fase codice, in locale

| # | Esito |
|---|---|
| B1 | Riuscito (18/12/2026, dopo il ritorno ai test): `pnpm lint` e `pnpm typecheck` verdi; `pnpm test` 148 file, 5126 test su 5126. |
| B2 | Riuscito (18/12/2026): `bash .claude/hooks/gabbia.sh test:int` → 96 file, 1354 test su 1354, compresi `health-deep.test.ts` e `ops-record-host-metrics.test.ts`. |
| B3 | Riuscito (18/12/2026), dopo due correzioni di `next.config.ts` annotate nella specifica 08 (note della fase codice di OPS-T04): `buildTimeInstrumentation: false` e via `experimental.clientTraceMetadata`. Prima delle correzioni falliva da 5 a 13 test su 82, tutti con l'accesso nel browser. Dopo: tre serie complete, due con 82 test su 82 e una con 81 su 82 (`login-limits-passkey.spec.ts:245`: dopo il clic su «Entra con la passkey» la pagina è rimasta su `/accedi`), passato nella serie successiva. Lo stesso file da solo con `--repeat-each=3` fallisce in tutti e 9 i test, con la pagina di accesso che si ricarica senza fermarsi, anche con `next.config.ts`, layout e `instrumentation.ts` di `main` e senza `instrumentation-client.ts`: il problema c'era già prima del compito. |
| B4 | Riuscito (18/12/2026): `pnpm-workspace.yaml` uguale a `main`, senza le righe `minimumReleaseAgeExclude`; `pnpm install --frozen-lockfile` riuscito. Commit `47ae4ce` sul ramo `ops-t04`. |

## C. Server di test

| # | Esito |
|---|---|
| C1 | Riuscito (18/12/2026, dettato dall'utente). Organizzazione `foondaco` con i dati nell'Unione europea; progetto Next.js `javascript-nextjs` (nome dato da Sentry); «Prevent Storing of IP Addresses», «Data Scrubber» e «Use Default Scrubbers» accesi; DSN salvato nel gestore di password, con `ingest.de.sentry.io`. Il comando `npx @sentry/wizard` proposto da Sentry non è stato eseguito. |
