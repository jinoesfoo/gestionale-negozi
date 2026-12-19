# OPS-T04 — Lista di controllo: controllo approfondito, metriche dell'host, controllo esterno e Sentry

Questa lista resta ferma dopo la fase test; gli esiti si scrivono in `docs/verifiche/ops-t04-esito.md`. Le parti automatiche sono:
- i test unitari, con `pnpm test`:
  - `tests/unit/server/ops/health-deep.test.ts` e `tests/unit/cli/ops-record-host-metrics.test.ts`;
  - `tests/unit/lib/sentry-*.test.ts`, `tests/unit/instrumentation-sentry.test.ts`, `tests/unit/instrumentation-client.test.ts`, `tests/unit/worker-sentry.test.ts`, `tests/unit/app/layout-sentry.test.ts`, `tests/unit/config/next-config-sentry.test.ts`;
  - quelli degli script e del timer in `tests/unit/infra/`;
- i test d'integrazione `tests/integration/app/health-deep.test.ts` e `tests/integration/app/ops-record-host-metrics.test.ts`, con `test:int` nella gabbia;
- gli script `infra/scripts/check-health-deep.sh` e `infra/scripts/check-sentry-dsn.sh`, sui server.

I comandi esatti delle righe stanno in `infra/README.md`, nelle sezioni «Monitoraggio (OPS-T04)» e «File di ambiente dei server», sottosezione OPS-T04. I comandi si possono correggere durante la fase codice; i controlli e gli esiti attesi no. Le scelte dietro ogni riga stanno nelle note del piano di OPS-T04, in `specs/08-operativita.md`.

Chi esegue:
- **C** = Claude: in locale; sui server con `ssh test` e `ssh prod`, come `deploy`. Ogni comando verso `prod` lo conferma l'utente.
- **U** = utente:
  - dal suo terminale: i file di `/srv/app/env/` (`test-admin` o `prod-admin`, poi `sudo -iu deploy`);
  - dai siti di Sentry, di UptimeRobot e di GitHub (rilascio `v*`);
  - dal telefono, con l'app di UptimeRobot;
  - dal browser, per la prova di Sentry nel browser.

  L'utente detta a Claude l'esito: una risposta o una schermata per riga, mai un «ok» per più righe. Le schermate di Sentry e di UptimeRobot non devono mostrare il DSN né l'indirizzo con `k=`.

`HEALTH_TOKEN` e il DSN di Sentry non passano mai in chat, nelle schermate, in git né nei file del progetto. Il DSN lo scrive l'utente nei file di ambiente dei server. Il token, per il controllo di UptimeRobot, l'utente lo copia dal file di ambiente al sito di UptimeRobot. Gli script di controllo stampano solo codici, nomi di controlli e «sì»/«no».

Valori (non segreti):

| Cosa | Valore |
|---|---|
| Server di test | `145.14.158.72`, dominio `foondaco.it` |
| Produzione | `91.108.122.251`, dominio `foondaco.com` |
| Sentry | organizzazione con i dati nell'Unione europea; un progetto Next.js per app, worker e browser; ambienti `test` e `prod` |
| Controllo esterno | UptimeRobot, piano Solo (10 controlli ogni 60 secondi), regione Europa |
| `<casuale>` dei controlli `verifica-` | due stringhe di 12 lettere minuscole, una per dominio, scelte in fase codice e annotate in `infra/README.md` |

Se un esito non è quello atteso ci si ferma: Claude annota nell'esito cosa ha visto, e il passo successivo si decide con l'utente.

## A. Fase test

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| A1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test`, con i test nuovi | Lint verde. Typecheck rosso solo perché mancano i moduli nuovi (`@/server/ops/health-deep`, `@/server/db/health-deep`, `@/server/ops/host-metrics`, `@/lib/sentry-*`, `@/instrumentation-client`, la route `api/health/deep`) e le esportazioni nuove (`onRequestError`, `insertHostMetric`). In `pnpm test` falliscono solo i test nuovi, per il motivo giusto: il modulo o l'esportazione che manca, lo script o l'unità che non esiste, il layout e `next.config.ts` ancora senza Sentry. Passano i test di `check-health-deep.sh` e di `check-sentry-dsn.sh` e tutti i test che c'erano prima |
| A2 | C | `bash .claude/hooks/gabbia.sh test:int` | Falliscono solo `health-deep.test.ts` e `ops-record-host-metrics.test.ts` (moduli mancanti, comando ancora segnaposto); gli altri passano |

## B. Fase codice, in locale

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| B1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test` | Tutti verdi, compresi i test di OPS-T04 |
| B2 | C | `bash .claude/hooks/gabbia.sh test:int` | Verde, compresi `health-deep.test.ts` e `ops-record-host-metrics.test.ts` |
| B3 | C | `bash .claude/hooks/gabbia.sh test:e2e` | Verde: con il DSN segnaposto il layout non scrive i meta di Sentry e le pagine si comportano come prima |
| B4 | C | `pnpm-workspace.yaml` | Senza le righe `minimumReleaseAgeExclude` della 11.28.0; `pnpm install --frozen-lockfile` riesce |

## C. Server di test, fase codice, con l'immagine del ramo

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| C1 | U | Sentry, dal sito: <ol><li>organizzazione con i dati nell'Unione europea;</li><li>progetto Next.js;</li><li>nelle impostazioni del progetto, «Prevent Storing of IP Addresses» acceso;</li><li>«Data Scrubber» e «Use Default Scrubbers» accesi.</li></ol> | Una risposta per voce: la regione è l'Unione europea, il progetto esiste, le tre impostazioni sono accese |
| C2 | U, poi C | L'utente scrive il DSN vero in `SENTRY_DSN` di `app.env` e di `worker.env` del server di test (stessa riga nei due file). Poi Claude esegue `check-sentry-dsn.sh` sul server di test | Tre righe «sì»: valore uguale nei due file, non segnaposto, ingestione UE. Uscita 0 |
| C3 | U, poi C | L'utente controlla con `/stato` su joo che non ci sia un compito in chiusura in attesa di un `v*`. Poi Claude: <ol><li>attiva il fermo dei rilasci (`TEST_DEPLOY_HOLD=1`);</li><li>spinge il ramo;</li><li>lancia `deploy-test.yml` sul ramo `ops-t04`.</li></ol> | Il rilascio del ramo riesce; `https://app.foondaco.it/api/health` riporta la versione del commit del ramo |
| C4 | C | Installa `host-metrics.service` e `host-metrics.timer` sul server di test (utente `deploy`, `~/.config/systemd/user/`), abilita e avvia il timer; controlla con `df` che `/var/lib/docker` stia sul file system misurato | `systemctl --user list-timers` mostra `host-metrics.timer`. Entro 10 minuti il registro di `host-metrics.service` mostra «Registrato: disco N%, memoria M%.» con valori plausibili, uguali a quelli di `df` e `free` arrotondati |
| C5 | C | `check-health-deep.sh` sul server di test | Senza token 401, con l'header 200, con `k` 200; uscita 0. Con un 503 lo script nomina i controlli falliti: ci si ferma |
| C6 | C, poi U | `check-health-deep.sh --prova-sentry` sul server di test. Poi l'utente apre Sentry | Quarta chiamata: 500. In Sentry compare un nuovo errore «Prova di Sentry (app…)»: <ul><li>al posto dell'email, del numero e del token dopo `/invito/` c'è `[filtrato]`;</li><li>ambiente `test`, versione uguale a quella di `/api/health`;</li><li>niente indirizzo IP e niente utente.</li></ul> Una risposta per voce |
| C7 | C, poi U | `/srv/app/dc kill -s SIGUSR2 worker`; poi `/srv/app/dc ps worker` | Il worker resta acceso: stesso container, senza riavvii. In Sentry compare «Prova di Sentry (worker…)» con `[filtrato]` e ambiente `test` |
| C8 | U | Nel browser: <ol><li>apre `https://app.foondaco.it/accedi`;</li><li>cerca nel sorgente della pagina `sentry-dsn`;</li><li>nella console degli strumenti per sviluppatori incolla `setTimeout(() => { throw new Error('Prova browser OPS-T04 mario.rossi@example.com 123456 /invito/prova-browser') })`.</li></ol> | Il meta `sentry-dsn` c'è: l'utente risponde «sì» senza copiarne il valore. In Sentry compare l'errore del browser: `[filtrato]` al posto dell'email, del numero e del token, ambiente `test` |
| C9 | U | UptimeRobot, piano Solo, con gli avvisi sul telefono: l'app di UptimeRobot oppure Telegram (scelta dell'utente del 19/12/2026: su Android le notifiche dell'app non si attivano). Cinque controlli HTTP(S), ogni 60 secondi, regione Europa, avviso dopo 1 minuto sul telefono: <ul><li>`https://foondaco.it/api/health`;</li><li>`https://app.foondaco.it/api/health`;</li><li>`https://admin.foondaco.it/api/health`;</li><li>`https://app.foondaco.it/api/health/deep?k=<HEALTH_TOKEN del server di test>`;</li><li>`https://verifica-<casuale>.foondaco.it/`, con «Up HTTP Status Codes» solo 404 e il controllo dei certificati acceso.</li></ul> | I cinque controlli sono «Up» |
| C10 | C | `curl` di `https://verifica-<casuale>.foondaco.it/`, con il codice e l'esito della verifica del certificato | `404` e certificato valido (jolly `*.foondaco.it`) |
| C11 | C, poi U | `/srv/app/dc stop app` sul server di test; dopo l'avviso, `/srv/app/dc start app` | Entro 3 minuti arriva sul telefono (app di UptimeRobot o Telegram) l'avviso dei controlli dell'app. Dopo l'avvio, i controlli tornano «Up» e arriva l'avviso di ripresa. L'utente dice l'ora dei due avvisi, senza schermate degli avvisi (quello del controllo approfondito può contenere il token) |
| C12 | U | Cambia per un momento l'indirizzo del controllo `verifica-` in `https://foondaco.it/api/health`, che risponde 200 (la radice `https://foondaco.it/` risponde 404, prova del 19/12/2026); poi rimette quello giusto | Con 200 il controllo va «Down» e arriva l'avviso; con l'indirizzo giusto torna «Up» |
| C13 | U | Per i cinque controlli del server di test lascia solo gli avvisi per email (toglie l'app del telefono e Telegram) | I cinque controlli sono «Up» e hanno come contatto solo l'email |

## D. Produzione, fase chiusura, dopo l'unione

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| D1 | U, poi C | Prima del rilascio `v*`, l'utente scrive il DSN vero in `SENTRY_DSN` di `app.env` e di `worker.env` di produzione. Poi Claude esegue `check-sentry-dsn.sh` su `prod` | Tre righe «sì». Uscita 0 |
| D2 | C, poi U | Claude toglie il fermo dei rilasci e rilancia il rilascio di `main` sul server di test; poi l'utente crea il rilascio `v*` | Il server di test riporta la versione di `main` con il tag `tested-`. Dopo il `v*`, `https://app.foondaco.com/api/health` riporta la nuova versione |
| D3 | C | Installa e avvia il timer `host-metrics` in produzione | Entro 10 minuti il registro mostra «Registrato: disco N%, memoria M%.» |
| D4 | C | `check-health-deep.sh` su `prod` | Senza token 401, con l'header 200, con `k` 200; uscita 0. Qui contano anche `mirror` e `restore_test` |
| D5 | C, poi U | `check-health-deep.sh --prova-sentry` su `prod`; poi l'utente apre Sentry | Quarta chiamata: 500. In Sentry «Prova di Sentry (app…)» con `[filtrato]` e ambiente `prod` |
| D6 | U | UptimeRobot: i cinque controlli di OPS-011 con `foondaco.com` (gli stessi di C9, con il token di produzione e il `<casuale>` di produzione), avviso dopo 1 minuto sul telefono (app di UptimeRobot o Telegram) | I cinque controlli sono «Up» |
| D7 | C | `curl` di `https://verifica-<casuale>.foondaco.com/` | `404` e certificato valido (jolly `*.foondaco.com`) |
| D8 | C | Sul server di test, dopo il rilascio di `main`: `check-health-deep.sh` e il registro di `host-metrics.service` | 401, 200, 200; il timer continua a registrare |
