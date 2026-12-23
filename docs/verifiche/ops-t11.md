# OPS-T11 — Lista di controllo: condizioni da accettare, documenti legali, incidenti, ricostruzione e rotazione dei segreti

Questa lista resta ferma dopo la fase test; gli esiti si scrivono in `docs/verifiche/ops-t11-esito.md`. Le parti automatiche sono:
- i test unitari, con `pnpm test`:
  - `tests/unit/server/auth/access-terms.test.ts` (il rifiuto `terms_required` e l'opzione `allowTermsPending`, OPS-048);
  - `tests/architecture/access-boundary.test.ts` (`allowTermsPending` solo in `access.ts`, in `condizioni/` e nella route del portale);
  - `tests/unit/config/terms-final.test.ts`, `privacy.test.ts` e `subprocessors.test.ts` (i testi pubblicati, uguali ai modelli di `docs/legale/`, OPS-043 e OPS-047);
  - `tests/unit/docs/legal-docs.test.ts` (i modelli di `docs/legale/`, OPS-047);
  - `tests/unit/lib/legal-links.test.ts` e `tests/unit/app/x-product/legal-pages.test.ts` (le tre pagine pubbliche e i loro collegamenti);
  - `tests/unit/infra/ops-documents.test.ts` (`infra/INCIDENTI.md`, `infra/RIPRISTINO.md`, la rotazione dei segreti nel README e M11 della prova mensile; OPS-009, OPS-044, OPS-046);
  - `tests/unit/infra/compose-restore-test.test.ts` e `tests/unit/infra/caddy.test.ts` (il file compose della prova di ricostruzione, l'`import` del Caddyfile e `CADDY_TAG`, OPS-046);
- i test di integrazione, con `test:int` nella gabbia: `tests/integration/app/terms-access.test.ts` (OPS-048: il blocco, lo sblocco, la pagina e l'azione di accettazione) e le prove di joo aggiornate con un titolare che ha accettato (`shop-access`, `exports`, `invoices-page`, `shop-audit-page`, `billing-checkout`);
- gli end-to-end, con `test:e2e` nella gabbia: `tests/e2e/terms.spec.ts` e `tests/e2e/shop-access.spec.ts` aggiornato.

I comandi esatti delle righe si possono correggere durante la fase codice; i controlli e gli esiti attesi no. Le scelte dietro ogni riga stanno nelle note del piano di OPS-T11, in `specs/08-operativita.md`.

Chi esegue:
- **C** = Claude: in locale, e con `curl` verso gli indirizzi pubblici dei due server. Nessun comando sui server.
- **U** = utente: nel suo terminale, dal browser e dai siti di GitHub (rilascio `v*`).

  L'utente detta a Claude l'esito: una risposta o una schermata per riga, mai un «ok» per più righe.

Valori (non segreti):

| Cosa | Valore |
|---|---|
| Server di test | dominio `foondaco.it` |
| Produzione | dominio `foondaco.com` |
| Pagine pubbliche | `https://<dominio>/condizioni`, `https://<dominio>/privacy`, `https://<dominio>/sub-responsabili` |
| Titoli delle pagine pubbliche | `TERMS.title` di `src/config/terms.ts`, `PRIVACY.title` di `src/config/privacy.ts`, «Sub-responsabili del trattamento» |
| Revisione dell'immagine Caddy | `CADDY_TAG=2.11.9-3` |

Se un esito non è quello atteso ci si ferma: Claude annota nell'esito cosa ha visto, e il passo successivo si decide con l'utente.

## A. Fase test

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| A1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test`, con i test nuovi e cambiati | Lint verde. Typecheck rosso solo per quello che manca: i moduli `@/config/privacy`, `@/config/subprocessors`, `@/lib/legal-links`, le pagine di `src/app/x-product/` e di `condizioni/`, il campo `sections` e `clausesTitle` di `TERMS`, l'opzione `allowTermsPending`, il rifiuto `terms_required`. In `pnpm test` falliscono solo i test nuovi o cambiati di OPS-T11, per il motivo giusto (modulo o file che manca, segnaposto nel README, `CADDY_TAG` ancora `2.11.9-2`, l'`import` che manca nel Caddyfile, il controllo positivo dell'architettura); tutti gli altri passano, salvo il test lento di joo sull'esportazione (OPS-032, `tests/unit/server/exports/format.test.ts`), che con il computer carico può superare i 5 secondi e da solo passa |
| A2 | C | `bash .claude/hooks/gabbia.sh test:int` | Fallisce solo `terms-access.test.ts`, al caricamento (la pagina e l'azione delle condizioni non ci sono). Le prove di joo aggiornate passano già (il titolare in più non cambia niente finché il controllo non c'è), e passano tutti gli altri test di integrazione |
| A3 | C | `bash .claude/hooks/gabbia.sh test:e2e` | Falliscono solo quattro prove di `terms.spec.ts`, per quello che manca: il titolare non è portato su `/condizioni`, il responsabile nemmeno, la pagina dell'invito non ha `TERMS.sections`, la prova delle pagine pubbliche non trova `src/config/privacy.ts`. La prova del negozio `closed` passa già (il controllo delle condizioni non c'è ancora, e non deve toccare i negozi `closed`). `shop-access.spec.ts` aggiornato passa, e passano tutti gli altri e2e |

## B. Fase codice, in locale

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| B1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test` | Tutti verdi, compresi i test di OPS-T11 |
| B2 | C | `bash .claude/hooks/gabbia.sh test:int`, poi, da solo, `bash .claude/hooks/gabbia.sh test:e2e` | Verdi tutti e due, compresi `terms-access.test.ts`, `terms.spec.ts` e le prove di joo aggiornate |
| B3 | U | Nel terminale, dalla cartella del progetto, il file compose della prova di ricostruzione unito a quelli di produzione, con tag finti: `CADDY_TAG=prova APP_TAG=prova POSTGRES_TAG=prova docker compose -p app --project-directory . -f infra/compose.yml -f infra/compose.prod.yml -f infra/compose.prova-ripristino.yml config --no-env-resolution` | Esce con 0. Nella configurazione stampata: nessun servizio `worker`; `pgbackrest-init` con `command` `true`; `postgres` con `archive_mode=off` nel `command`; `caddy` con il volume `./infra/ripristino` montato su `/etc/caddy/prova` in sola lettura; `app` come in produzione. L'utente detta le cinque risposte, una per punto |
| B4 | U | Nel terminale, dalla cartella del progetto: `docker build -t prova-caddy-ops-t11 infra/caddy`; poi `docker run --rm --network none -e BASE_DOMAIN=foondaco.it -e ACME_EMAIL=prova@example.com -e CF_API_TOKEN=finto prova-caddy-ops-t11 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`; poi lo stesso `docker run` con in più `-v ./infra/ripristino:/etc/caddy/prova:ro` | La costruzione riesce. Le due convalide stampano `Valid configuration` ed escono con 0: senza la cartella (come in produzione) l'`import` vuoto non è un errore, e con la cartella della prova la configurazione con `acme_ca` di prova è valida. I valori sono finti: nessun token vero |
| B5 | U | Legge le condizioni del servizio su `http://localhost:3000/condizioni` (con `pnpm dev`, oppure nel file `docs/legale/condizioni-del-servizio.md`): il fornitore (nome, partita IVA segnaposto `00000000000`, indirizzo), il foro proposto (Roma) e le quattro clausole da approvare una per una | L'utente conferma che il fornitore è lui con i dati del progetto e che il foro proposto va bene come modello. La revisione del legale e la conservazione con il commercialista restano [VERIFICA] aperti di OPS-047, per l'utente, prima del lancio |
| B6 | U | La data dell'ultimo aggiornamento della copia fuori linea (gestore di password e copia sigillata), da scrivere in «Rotazione dei segreti» del README | L'utente detta la data (GG/MM/AAAA); Claude la scrive nella riga «Ultimo aggiornamento della copia fuori linea» |
| B7 | U | Dal pannello di Hostinger: il luogo (data center) della VPS di produzione `srv1874119`; dal sito di Brevo (Impostazioni → accordo sul trattamento dei dati, o la pagina legale di Brevo): società, sede e luogo dei dati | L'utente detta i valori; Claude li confronta con `src/config/subprocessors.ts` e con `docs/legale/sub-responsabili.md` e li annota negli esiti dei [VERIFICA] di OPS-T11 in `specs/08-operativita.md`. Se sono diversi da quelli scritti, si correggono i due file (i test controllano che restino uguali) |

## D. Chiusura e produzione, dopo l'unione

Nessun fermo dei rilasci: l'unione arriva da sola sul server di test, con l'immagine Caddy nuova.

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| D1 | C | Dopo l'unione, il rilascio di `main` sul server di test: `https://app.foondaco.it/api/health` e il tag `tested-` di `main` | Il server di test riporta la versione di `main`, con il tag `tested-` |
| D2 | C | `curl` delle tre pagine pubbliche con il dominio `foondaco.it` | Per ognuna 200, HTML con il suo titolo (tabella dei valori); certificato valido (non di prova) per `foondaco.it` |
| D3 | U | Nel browser, sul server di test, come titolare di un negozio di prova (con la passkey): apre `https://app.foondaco.it/n/<slug>` | Arriva su `/n/<slug>/condizioni`, con il testo, il fornitore e i tre collegamenti, che aprono le pagine pubbliche di `foondaco.it`. Spunta le quattro caselle, clicca «Accetta le condizioni» e torna alla pagina iniziale del negozio; le altre pagine del gestionale si aprono |
| D4 | U | Se sul server di test c'è un responsabile o un contabile di un negozio che non ha ancora accettato le condizioni nuove: entra e apre `https://app.foondaco.it/n/<slug>` | Arriva su `/n/<slug>/condizioni` e legge «Chiedi al titolare di accettare le nuove condizioni», senza caselle. Se non c'è nessun account così, si annota «non applicabile»: lo provano gli end-to-end |
| D5 | U, poi C | L'utente crea il rilascio `v*`; poi Claude ripete D2 con il dominio `foondaco.com` | La versione nuova in produzione; le tre pagine pubbliche di `foondaco.com` rispondono 200 con il loro titolo, con un certificato valido (non di prova) |
