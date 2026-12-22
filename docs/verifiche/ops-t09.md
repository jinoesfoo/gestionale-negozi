# OPS-T09 — Lista di controllo: intestazioni di sicurezza, cookie, controllo delle dipendenze e aggiornamenti automatici

Questa lista resta ferma dopo la fase test; gli esiti si scrivono in `docs/verifiche/ops-t09-esito.md`. Le parti automatiche sono:
- i test unitari, con `pnpm test`:
  - `tests/unit/server/ops/security-headers.test.ts` (la CSP e le altre intestazioni, OPS-040);
  - `tests/unit/proxy.test.ts`, il gruppo «OPS-040, intestazioni di sicurezza» e il `matcher` senza l'eccezione di `/favicon.ico`;
  - `tests/unit/ci/workflows.test.ts`, il passo «Vulnerabilità delle dipendenze» di `ci.yml` (OPS-042);
  - `tests/unit/ci/dependabot.test.ts`, la forma di `.github/dependabot.yml` (OPS-042);
- gli end-to-end, con `test:e2e` nella gabbia:
  - `tests/e2e/security-headers.spec.ts` (OPS-040: intestazioni, nonce degli script, nessuna violazione nel browser);
  - `tests/e2e/cookies.spec.ts` (OPS-041: ogni `Set-Cookie` dei login e delle uscite).

I comandi esatti delle righe si possono correggere durante la fase codice; i controlli e gli esiti attesi no. Le scelte dietro ogni riga stanno nelle note del piano di OPS-T09, in `specs/08-operativita.md`.

Chi esegue:
- **C** = Claude: in locale, e con `curl` verso gli indirizzi pubblici dei due server. Nessun comando sui server.
- **U** = utente: dai siti di GitHub (avvio a mano del rilascio, approvazione, impostazioni, rilascio `v*`) e dal browser.

  L'utente detta a Claude l'esito: una risposta o una schermata per riga, mai un «ok» per più righe.

Il DSN di Sentry non passa mai in chat, nelle schermate, in git né nei file del progetto: quando un controllo lo confronta con la CSP, Claude stampa solo «sì» o «no».

Valori (non segreti):

| Cosa | Valore |
|---|---|
| Server di test | dominio `foondaco.it` |
| Produzione | dominio `foondaco.com` |
| Pagine controllate | `https://app.<dominio>/accedi`, `https://admin.<dominio>/accedi`, `https://<dominio>/`, `https://app.<dominio>/pagina-che-non-esiste-ops-t09` e `https://app.<dominio>/favicon.ico` aperto come pagina (`Accept: text/html`, `Sec-Fetch-Dest: document`) |
| Origini di Stripe in `form-action` | `https://checkout.stripe.com https://billing.stripe.com https://invoice.stripe.com` |

Se un esito non è quello atteso ci si ferma: Claude annota nell'esito cosa ha visto, e il passo successivo si decide con l'utente.

## A. Fase test

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| A1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test`, con i test nuovi | Lint verde. Typecheck rosso solo perché manca il modulo `@/server/ops/security-headers`. In `pnpm test` falliscono solo i test nuovi o cambiati, per il motivo giusto: il modulo che manca, il proxy senza le intestazioni, il `matcher` che salta ancora `/favicon.ico`, `.github/dependabot.yml` che non c'è. Passano i test del passo di `pnpm audit` (il passo di `ci.yml` è della fase test) e tutti i test che c'erano prima |
| A2 | C | `bash .claude/hooks/gabbia.sh test:e2e` | Falliscono solo le prove di `security-headers.spec.ts` che cercano la CSP (non c'è ancora). Le prove di `cookies.spec.ts` passano già (i cookie sono già fatti come chiede OPS-041), e passano tutti gli altri e2e |
| A3 | C | [VERIFICA] di `pnpm audit`, su una copia temporanea di `package.json`, `pnpm-lock.yaml` e `pnpm-workspace.yaml` fuori dal progetto: `pnpm audit --audit-level high` con le dipendenze di sviluppo, poi di nuovo dopo aver aggiunto in `pnpm-workspace.yaml` della copia `audit.ignore` con le tre segnalazioni di `cross-spawn` (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f) | La prima volta uscita 1 (una critica e due alte); la seconda uscita 0, con le tre segnalazioni contate come ignorate. Così l'eccezione documentata nel README funziona con pnpm 12.18.0 |

## B. Fase codice, in locale

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| B1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test` | Tutti verdi, compresi i test di OPS-T09 |
| B2 | C | `bash .claude/hooks/gabbia.sh test:e2e` | Verde, compresi `security-headers.spec.ts` e `cookies.spec.ts`: con la CSP le pagine e i login funzionano come prima |
| B3 | C | `pnpm audit --prod --audit-level high`, il comando del passo di `ci.yml` | Uscita 0 |
| B4 | C | `infra/README.md`, le correzioni pianificate (nota di OPS-T04 nella riga di OPS-T09): sottosezioni FON-T07b e BIL-T01 dei file di ambiente, data della copia fuori linea di produzione nella sottosezione OPS-T04, riga «Limiti» di FON-T08 sulle attestazioni firmate; la sottosezione nuova OPS-T09 (l'eccezione di `pnpm audit` e gli aggiornamenti di Dependabot) | Nei blocchi del punto 4 di FON-T07b nessuna riga con un segnaposto per `SENTRY_DSN`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PORTAL_CONFIGURATION_ID` e `SDI_*`: le procedure rimettono i valori veri. I conteggi dicono 23 righe per `app.env` e 21 per `worker.env`. La data della copia fuori linea di produzione è il 21/12/2026. La riga di FON-T08 non dice più che le attestazioni arrivano con OPS-T09 |

## C. Server di test, fase codice, con l'immagine del ramo

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| C1 | U, poi C, poi U | L'utente controlla con `/stato` su joo che non ci sia un compito in chiusura in attesa di un `v*`. Poi Claude attiva il fermo dei rilasci (`TEST_DEPLOY_HOLD=1`) e avvia a mano `deploy-test.yml` sul ramo `ops-t09`; l'utente approva l'ambiente `test-rami` | `https://foondaco.it/api/health` riporta la versione del ramo |
| C2 | C | `curl` delle pagine controllate con il dominio `foondaco.it` (tabella dei valori) | Per ogni pagina: risposta HTML con `Content-Security-Policy` uguale alla CSP della specifica (08 §Intestazioni di sicurezza), con un nonce di 16 byte che è lo stesso di ogni `<script>` della pagina e **senza** `'unsafe-eval'`; `img-src` con l'host dell'archivio; `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`; resta `Strict-Transport-Security` di Caddy. Due richieste della stessa pagina hanno nonce diversi |
| C3 | C | Sulla pagina `https://app.foondaco.it/accedi`: l'origine in `connect-src` confrontata con quella del meta `sentry-dsn` della stessa pagina, senza stampare il DSN | «sì»: sono uguali, ed è un host `*.ingest.de.sentry.io` |
| C4 | U | Nel browser (Chrome o Edge), sul server di test: <ol><li>entra nel pannello `https://admin.foondaco.it` con la passkey e apre le pagine del menu;</li><li>su `https://app.foondaco.it/accedi` scrive un'email inventata e una password qualsiasi e clicca «Entra»;</li><li>in ogni pagina apre la console degli strumenti per sviluppatori (F12, scheda «Console»).</li></ol> | Le pagine del pannello si aprono e i pulsanti rispondono come prima; su app compare «Email o password non corrette.». Nella console nessun messaggio rosso con «Content Security Policy» o «Refused to» |
| C5 | U | La prova di Sentry nel browser di OPS-T04 (C8 della sua lista): su `https://app.foondaco.it/accedi`, nella console, `setTimeout(() => { throw new Error('Prova browser OPS-T09 mario.rossi@example.com 123456') })`; poi apre Sentry | In Sentry compare l'errore del browser, ambiente `test`, con `[filtrato]` al posto dell'email e del numero: la CSP lascia passare l'invio a Sentry |
| C6 | U | Sul sito di GitHub, nel repository: Settings → «Advanced Security» (o «Code security») | «Dependency graph», «Dependabot alerts» e «Dependabot security updates» attivi |

## D. Chiusura e produzione, dopo l'unione

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| D1 | C | Nella CI della pull request, il job `controlli` | Il passo «Vulnerabilità delle dipendenze» è verde |
| D2 | C, poi U | Dopo l'unione, Claude toglie il fermo dei rilasci e rilancia il rilascio di `main` sul server di test; l'utente approva se serve | Il server di test riporta la versione di `main` con il tag `tested-` |
| D3 | U | Sul sito di GitHub: Insights → «Dependency graph» → «Dependabot»; per `npm` e per `github-actions` guarda l'ultima scansione; se non è partita da sé, «Check for updates» | Le due scansioni sono riuscite («Last checked …», senza errori). Non si aspetta la prima pull request di Dependabot, che arriva solo quando c'è qualcosa da aggiornare |
| D4 | U, poi C | L'utente crea il rilascio `v*`; poi Claude ripete C2 e C3 con il dominio `foondaco.com` | `https://app.foondaco.com/api/health` riporta la nuova versione; le intestazioni come in C2 e il confronto di C3 «sì» |
| D5 | U | C4 in produzione: il pannello `https://admin.foondaco.com` con la passkey, e `https://app.foondaco.com/accedi` con un'email inventata | Come in C4 |
