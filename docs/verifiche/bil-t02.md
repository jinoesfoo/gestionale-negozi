# BIL-T02 — Lista di controllo: sandbox di joo, contestazioni ed endpoint dei webhook

Questa lista si scrive in fase test e poi resta ferma, come un test; gli esiti si scrivono in `docs/verifiche/bil-t02-esito.md`. Le parti automatiche sono:

- `tests/unit/server/billing/webhook.test.ts`: la logica della route, firma e registrazione (BIL-005, BIL-006);
- `tests/unit/server/billing/sync-queue.test.ts`: l'accodamento di `billing.sync` (BIL-006);
- `tests/unit/server/db/isolation/allowlist.test.ts`: le voci di `subscriptions` e `stripe_events` nell'elenco consentito (NEG-012);
- `tests/integration/app/billing-tables.test.ts`: le due tabelle e le due colonne di `shops`, con permessi e separazione (BIL-002, BIL-006);
- `tests/integration/app/billing-functions.test.ts`: le quattro funzioni di piattaforma (BIL-002, BIL-006, NEG-006);
- `tests/integration/app/stripe-webhook.test.ts`: la route vera, con eventi firmati da `STRIPE_WEBHOOK_SECRET` di `.env.test` (BIL-005, BIL-006);
- `tests/integration/app/platform-functions.test.ts` e `privileges.test.ts`, aggiornati (NEG-006, NEG-012);
- il test di separazione automatico (`tests/integration/app/isolation.test.ts`), che trova `subscriptions` da sé.

Il resto si fa a mano, nel Dashboard delle sandbox Stripe e sui due server, con le righe qui sotto. I passi esatti per l'utente stanno nelle sottosezioni «BIL-T02» di `infra/README.md` («File di ambiente dei server» e «Dashboard Stripe»), che si scrivono in fase codice; per la sandbox nuova vale la sottosezione «BIL-T01» di «Dashboard Stripe».

Chi esegue:

- **C** = Claude: i test e il CLI nella gabbia (`bash .claude/hooks/gabbia.sh test:int`, `bash .claude/hooks/gabbia.sh cli stripe:seed`), e l'annotazione degli esiti. joo non raggiunge i server: lì agisce solo l'utente.
- **U** = utente: il Dashboard delle sandbox Stripe, i file di ambiente locali di joo (`.env.test`, `.env.migrate`, `.env.app`) e quelli dei server (`/srv/app/env/app.env`, con il suo utente amministrativo), il riavvio di `app` sui server, il rilascio `v*`.

Regole:

- Le chiavi Stripe e i segreti dei webhook (`whsec_…`) non passano mai in chat, nelle schermate, in git né nei file del progetto: li scrive l'utente nei file di ambiente e nel gestore di password. Gli id `acct_…`, `bpc_…` e `we_…` non sono segreti.
- Una schermata o una risposta per riga, mai un «ok» per più righe.
- Sui server non si lavora all'ora dei backup (le 3:30 di Roma).

## A. Fase codice, prima di `APPROVO`

| Riga | Chi | Azione | Esito atteso | Si legge da |
|---|---|---|---|---|
| A1 | U, poi C | La sandbox `sviluppo-joo`, creata con i passi 1–3 di «Dashboard Stripe», BIL-T01, punto 1 | La finestra prima di «Create sandbox» ha il nome `sviluppo-joo`, «Copy live account to sandbox» spento e la versione API `2026-11-18.endive`; l'id `acct_…` della sandbox è diverso da quelli di `sviluppo-yoo`, `server-test` e `server-prod` | schermate |
| A2 | U | La chiave `sk_test_` di `sviluppo-joo` in `STRIPE_SECRET_KEY` di `.env.test` e di `.env.migrate` di joo (passo 4 dello stesso punto) | L'utente dice che le due righe sono scritte; la chiave non compare in chat | risposta dell'utente |
| A3 | U, poi C | Le nove righe di «Dashboard Stripe», BIL-T01, punto 2, nella sandbox `sviluppo-joo` | Ogni riga come scritta nel README, con una schermata per riga | schermate |
| A4 | C | `bash .claude/hooks/gabbia.sh test:int`, con la chiave di A2 | I test di `tests/integration/app/stripe-seed.test.ts` girano, non saltati, e passano; passano anche tutti gli altri | uscita dei test |
| A5 | C, poi U | `bash .claude/hooks/gabbia.sh cli stripe:seed`, due volte; poi l'utente scrive l'id stampato in `STRIPE_PORTAL_CONFIGURATION_ID` di `.env.app` di joo | Come A3 di `docs/verifiche/bil-t01-esito.md`, nella sandbox `sviluppo-joo`: il listino e la riga `STRIPE_PORTAL_CONFIGURATION_ID=bpc_…` al primo giro, nessun prodotto né prezzo creato o archiviato al secondo, con lo stesso id; codice 0 | uscita del CLI, risposta dell'utente |
| A6 | U, poi C | Prevenzione e appelli delle contestazioni (Settings › Payments › scheda «Disputes») nella sandbox `sviluppo-joo` | Spenti tutti e due, salvati; i nomi delle voci sono quelli che il README (BIL-T02) riporta dalla schermata | schermata |
| A7 | U, poi C | Come A6, nelle sandbox `sviluppo-yoo`, `server-test` e `server-prod` | Come A6, una schermata per sandbox | schermate |
| A8 | U, poi C | Nella sandbox `sviluppo-joo`, la finestra di creazione di una destinazione dei webhook, percorsa fino all'ultimo passo **senza salvarla**: tipo di destinazione, versione API e formato del contenuto, scelta degli eventi, URL | Una schermata per passo. La versione API `2026-11-18.endive` si può scegliere, il formato «Snapshot» c'è, e ognuno degli eventi di 05 §Endpoint (diciassette, compreso `charge.dispute.updated`) si trova con il suo nome; i nomi del README (BIL-T02) sono quelli delle schermate. Nessuna destinazione creata | schermate |

## R. Dopo l'unione, prima di `CHIUSO`

Prima il server di test, con il rilascio di `main`; poi la produzione, con il rilascio `v*`. Le righe R2–R6 si fanno sul server di test, le righe R8–R12 uguali in produzione.

| Riga | Chi | Azione | Esito atteso | Si legge da |
|---|---|---|---|---|
| R1 | U, poi C | Server di test: `/api/health` del dominio di test, dopo il rilascio automatico di `main` | Lo SHA dell'unione di BIL-T02, indicato da Claude | risposta della pagina, dettata dall'utente |
| R2 | U | Sandbox `server-test`: la destinazione dei webhook, con la procedura di `infra/README.md` («Dashboard Stripe», BIL-T02): URL `https://<dominio di test>/api/webhooks/stripe`, versione API `2026-11-18.endive`, formato «Snapshot», i diciassette eventi di 05 §Endpoint | La destinazione esiste, attiva, con quell'URL, quella versione e diciassette eventi | schermata della pagina della destinazione, senza il segreto |
| R3 | U | L'evento di prova della procedura del README, mandato **prima** di scrivere il segreto (il server ha ancora il segnaposto) | La consegna riceve 400: la firma si controlla sul server | schermata della consegna |
| R4 | U | Il segreto della destinazione (`whsec_…`) in `STRIPE_WEBHOOK_SECRET` di `/srv/app/env/app.env`, al posto del segnaposto, con la procedura del README («File di ambiente dei server», BIL-T02), e il riavvio di `app` con `sudo -u deploy /srv/app/dc up -d --force-recreate app` | Il controllo della forma del README non stampa nessuna riga prima di `fine del controllo`; dopo il riavvio `/api/health` risponde come in R1 | uscita del controllo e risposta della pagina, dettate dall'utente |
| R5 | U | Di nuovo l'evento di prova, dopo R4 | La consegna riceve 200 | schermata della consegna |
| R6 | U | La pagina della destinazione, qualche minuto dopo R5 | Nessuna consegna fallita dopo R4; la destinazione resta attiva | schermata |
| R7 | U | Il rilascio `v*` con BIL-T02, quando `main` ha il tag `tested-` (`infra/README.md`, «Rilasci automatici (FON-T08)») | Produzione allo SHA indicato da Claude | schermate |
| R8 | U, poi C | Produzione: come R1, sul dominio della produzione | Come R1 | risposta della pagina, dettata dall'utente |
| R9 | U | Sandbox `server-prod`: come R2, con l'URL `https://<dominio>/api/webhooks/stripe` della produzione | Come R2 | schermata |
| R10 | U | Produzione: come R3 | Come R3 | schermata |
| R11 | U | Produzione: come R4, in `/srv/app/env/app.env` della produzione | Come R4 | uscita del controllo e risposta della pagina, dettate dall'utente |
| R12 | U | Produzione: come R5 e R6 | Come R5 e R6 | schermate |

Le sandbox di sviluppo (`sviluppo-yoo`, `sviluppo-joo`) non hanno endpoint dei webhook: i test consegnano gli eventi da sé (01 §CI/CD).
