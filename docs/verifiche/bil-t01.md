# BIL-T01 — Lista di controllo: listino e prodotti Stripe

Questa lista si scrive in fase test e poi resta ferma, come un test; gli esiti si scrivono in `docs/verifiche/bil-t01-esito.md`. Le parti automatiche sono:

- `tests/unit/config/plans.test.ts`: il listino di `src/config/plans.ts` (BIL-001, BIL-017);
- `tests/unit/server/billing/stripe-client.test.ts`: il client con la versione API fissata (BIL-001);
- `tests/unit/server/billing/seed.test.ts`: `seedStripe` contro un client Stripe finto (BIL-001, BIL-003);
- `tests/unit/cli/stripe-seed.test.ts`: il comando `stripe:seed [--live]` (BIL-001);
- `tests/unit/fixtures/stripe.test.ts`: le chiavi con cui girano i test Stripe (BIL-001);
- `tests/integration/app/stripe-seed.test.ts`: `seedStripe` contro la sandbox Stripe della postazione, con `describeStripe` (BIL-001, BIL-003); in CI, con il segnaposto, si salta.

Il resto si fa a mano, nella sandbox sviluppo-yoo e nelle sandbox dei due server, con le righe qui sotto. I passi esatti per l'utente stanno nelle sottosezioni «BIL-T01» di `infra/README.md` («File di ambiente dei server» e «Dashboard Stripe»), che si scrivono in fase codice.

Chi esegue:

- **C** = Claude: i test nella gabbia (`bash .claude/hooks/gabbia.sh test:int`), il CLI nella gabbia (`bash .claude/hooks/gabbia.sh cli stripe:seed`), e sui server `ssh test` e `ssh prod`, come `deploy`; ogni comando verso `prod` lo conferma l'utente.
- **U** = utente: il Dashboard delle sandbox Stripe, i file di ambiente locali (`.env.migrate`, `.env.app`) e quelli dei server (`/srv/app/env/app.env`, con il suo utente amministrativo e poi `sudo -iu deploy`), il rilascio `v*`.

Regole:

- Le chiavi Stripe non passano mai in chat, nelle schermate, in git né nei file del progetto: le scrive l'utente nei file di ambiente. L'id della configurazione del portale (`bpc_…`) non è un segreto.
- Una schermata o una risposta per riga, mai un «ok» per più righe.
- Sui server non si lavora all'ora dei backup (le 3:30 di Roma).

## A. Fase codice, nella sandbox sviluppo-yoo

| Riga | Chi | Azione | Esito atteso | Si legge da |
|---|---|---|---|---|
| A1 | C | Primo giro dei test Stripe: `bash .claude/hooks/gabbia.sh test:int`, con la chiave `sk_test_` di sviluppo-yoo in `.env.test` | I test di `tests/integration/app/stripe-seed.test.ts` girano, non saltati. È anche la prova del prefisso: Stripe accetta gli id `prod_test_bil001_piano` e `prod_test_bil001_modulo`. Se Stripe rifiuta un id che comincia con `prod_`, ci si ferma: l'utente scrive `TORNA AL PIANO` | uscita dei test |
| A2 | U, poi C | La versione API predefinita della sandbox sviluppo-yoo, letta nel Dashboard (passi in `infra/README.md`, «Dashboard Stripe», BIL-T01) | `2026-11-18.endive`, la versione fissata nel client (05, riga 122); se è diversa, l'utente la cambia nella sandbox e rifà la schermata | schermata |
| A3 | U, poi C | L'utente controlla che `.env.migrate` di yoo abbia in `STRIPE_SECRET_KEY` la chiave `sk_test_` di sviluppo-yoo; poi Claude lancia due volte `bash .claude/hooks/gabbia.sh cli stripe:seed` | Primo giro: prodotti `prod_bottega`, `prod_professionale`, `prod_whatsapp` e `prod_sito` con il loro prezzo, la configurazione del portale (creata o, se l'ha creata A1, aggiornata) e la riga `STRIPE_PORTAL_CONFIGURATION_ID=bpc_…`; codice 0. Secondo giro: nessun prodotto né prezzo creato o archiviato, la stessa configurazione; codice 0. L'utente scrive l'id in `STRIPE_PORTAL_CONFIGURATION_ID` di `.env.app` | uscita del CLI |
| A4 | U, poi C | Le impostazioni del Dashboard di 05 §Impostazioni nella sandbox sviluppo-yoo, con i passi di `infra/README.md`; le scelte che la specifica non fissa si decidono prima con l'utente | Ogni impostazione come scritta nel README, con una schermata per impostazione; i nomi delle voci del README sono quelli delle schermate | schermate |

## R. Dopo l'unione, prima di `CHIUSO`

| Riga | Chi | Azione | Esito atteso | Si legge da |
|---|---|---|---|---|
| R1 | C | Server di test, con `main` rilasciato (in `/api/health` lo SHA dell'unione di BIL-T01): `ssh test /srv/app/dc run --rm migrate node dist/cli.js stripe:seed`, due volte | Come A3, nella sandbox del server di test: il listino vero e la riga `STRIPE_PORTAL_CONFIGURATION_ID=bpc_…` al primo giro, niente di nuovo al secondo, con lo stesso id; codice 0 | `ssh` |
| R2 | U | Server di test: l'id di R1 in `STRIPE_PORTAL_CONFIGURATION_ID` di `/srv/app/env/app.env`, con la procedura di `infra/README.md` («File di ambiente dei server», BIL-T01) | La riga `STRIPE_PORTAL_CONFIGURATION_ID=bpc_…` al posto di quella facoltativa vuota; il controllo della forma del README non stampa nessuna riga prima di `fine del controllo` | uscita del controllo, dettata dall'utente |
| R3 | U, poi C | Server di test: versione API predefinita e impostazioni del Dashboard della sua sandbox, come A2 e A4 | Come A2 e A4 | schermate |
| R4 | U | Il rilascio `v*` con BIL-T01, quando `main` ha `tested-` (`infra/README.md`, «Rilasci automatici (FON-T08)») | Produzione allo SHA indicato da Claude | schermate, API |
| R5 | C | Produzione: come R1, con `ssh prod`, ogni comando confermato dall'utente | Come R1, nella sandbox della produzione | `ssh` |
| R6 | U | Produzione: come R2, in `/srv/app/env/app.env` della produzione | Come R2 | uscita del controllo, dettata dall'utente |
| R7 | U, poi C | Produzione: come R3, nella sandbox della produzione | Come A2 e A4 | schermate |

Le sandbox dei server non hanno ancora gli endpoint dei webhook: li registra l'utente dopo l'unione di BIL-T02 (`docs/due-postazioni.md`, «Stripe»).
