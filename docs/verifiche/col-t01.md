# COL-T01 — Lista di controllo: collaudo della fase 0 in produzione

Questa lista resta ferma dopo la fase test; gli esiti si scrivono in `docs/verifiche/col-t01-esito.md` e, alla fine, nella colonna «Esito» della tabella di `specs/09-collaudo.md`. Le parti automatiche sono:
- i test unitari degli aiuti e delle configurazioni, con `pnpm test`:
  - `tests/unit/collaudo/aiuti.test.ts` (origini dei siti, file delle variabili, riconoscimento di `-g`, giro e slug, indirizzi `+etichetta`, password, indirizzo inesistente di C27, link nelle email, parte di solo testo, oggetti);
  - `tests/unit/collaudo/configurazioni.test.ts` (la configurazione del collaudo, il `testIgnore` di quella normale, `.gitignore`, `.env.collaudo.example`, `imapflow` come dipendenza di sviluppo esatta);
  - `tests/unit/collaudo/k6-c19.test.ts` (lo script di carico, con il calcolo del TOTP confrontato con `tests/fixtures/totp.ts`);
  - `tests/unit/collaudo/readme-col-t01.test.ts` (la sezione «COL-T01» di `infra/README.md`);
- le prove del collaudo, in `tests/e2e/collaudo/`, con `playwright.config.collaudo.ts`. Girano **in produzione**, solo in fase codice e dopo i preparativi (sezione P), nella gabbia e solo nelle forme della tabella dei valori. Senza `-g` la configurazione esclude le prove `@passo`: il giro (sezione G) le salta, e la sezione S le lancia una alla volta.

I comandi esatti delle righe si possono correggere durante la fase codice; i controlli e gli esiti attesi no. Le scelte dietro ogni riga stanno nelle note del piano di COL-T01, in `specs/09-collaudo.md`.

Chi esegue:
- **C** = Claude: in locale; nella gabbia, per le prove del collaudo; con `curl` verso gli indirizzi pubblici; sui server con `ssh test` e `ssh prod` (per `prod` Claude Code chiede conferma all'utente a ogni comando). Claude non legge mai `.env.collaudo`, `playwright/.auth/` né i file di `/srv/app/env/`.
- **U** = utente: nel suo terminale, anche con `ssh prod-admin` e `ssh test-admin`; dal browser; nei pannelli di Stripe (sandbox), Cloudflare, Sentry e UptimeRobot e nelle console dei fornitori delle VPS; nella casella di prova e nella propria.

  L'utente detta a Claude l'esito: una risposta o una schermata per riga, mai un «ok» per più righe. Password, segreti TOTP, link di invito o di recupero, il contenuto di `.env.collaudo` e gli indirizzi completi della casella di prova non passano dalla chat. Le prove stampano solo il giro, gli slug e gli id dei negozi, e l'indirizzo inventato di C27.

Valori (non segreti):

| Cosa | Valore |
|---|---|
| Produzione | dominio `foondaco.com`; IPv4 `91.108.122.251`; IPv6 `2a02:4780:c:f90c::1` |
| Server di test (solo C19) | dominio `foondaco.it` |
| Rilascio collaudato | `v0.7.0`, commit `f4efce5`. Se un altro rilascio arriva in produzione durante il collaudo, l'esito di ogni prova dice su quale rilascio è stata fatta |
| Un file del giro | `bash .claude/hooks/gabbia.sh test:e2e -c playwright.config.collaudo.ts tests/e2e/collaudo/<file>` |
| Una prova sola | `bash .claude/hooks/gabbia.sh test:e2e -c playwright.config.collaudo.ts -g "<inizio del titolo>"`, per esempio `-g "C08 @passo 1"` |
| Stato del giro | `playwright/.auth/collaudo.json` (account, segreti TOTP e negozi del giro; permessi 600) |
| Sessione del pannello | `playwright/.auth/admin.json` |
| Negozi del giro | `col<giro>-a`, `col<giro>-b`, `col<giro>-d`, `col<giro>-e`, con il nome «Collaudo <giro> A» e così via. A: le prove automatiche, C25 e C27. B: C08 e C09. D: C26. E: C28 |
| Indirizzi | varianti della casella di prova: `+col<giro>-titolare-a` (e `-b`, `-d`, `-e`), `+col<giro>-responsabile`, `+col<giro>-contabile`, `+col<giro>-titolare2` |
| Carte e IBAN di prova di Stripe | `4242 4242 4242 4242` (riesce); `4000 0000 0000 0341` (si collega al cliente, gli addebiti falliscono); `4000 0000 0000 0259` (contestazione per frode); IBAN `DE65370400440002222227` (addebito SEPA che fallisce per fondi insufficienti, l'unico motivo che i tentativi SEPA ripetono) |
| `psql` in produzione | `ssh prod "/srv/app/dc exec -T -u postgres postgres psql -d app -c \"<istruzione>\""`. È il superuser: ogni `UPDATE` si scrive con `WHERE id = '<id>'` |
| k6 | versione `2.4.0`, script `tests/load/c19.js` |

Se un esito non è quello atteso ci si ferma: Claude annota nell'esito cosa ha visto, e il passo successivo si decide con l'utente. Una prova fallita per una causa esterna (un'email in ritardo, la rete) si può rilanciare da sola con `-g`, se le sue condizioni di partenza ci sono ancora; altrimenti si rifà il giro da `01-negozi.spec.ts`, che crea negozi nuovi con un giro nuovo (la pulizia li cancella tutti).

## A. Fase test

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| A1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test` | Lint e typecheck verdi, comprese le prove del collaudo e i tipi di `imapflow`. In `pnpm test` falliscono solo quattro test di `tests/unit/collaudo/`, per quello che si scrive in fase codice: i tre di `readme-col-t01.test.ts` (nel README c'è ancora il segnaposto di COL-T01) e quello di `configurazioni.test.ts` su `.env.collaudo.example` (il file non c'è: l'hook lo lascia scrivere solo in fase codice). Tutti gli altri test passano |
| A2 | C | Le prove del collaudo non si lanciano in questa fase (`CLAUDE.md`, sezione 1). Con la configurazione normale: `bash .claude/hooks/gabbia.sh test:e2e` | Verdi gli stessi end-to-end di `main`, senza nessuna prova di `tests/e2e/collaudo/` (il `testIgnore`) |

## B. Fase codice, in locale

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| B1 | C | La sezione «COL-T01» di `infra/README.md`: k6 2.4.0 dal pacchetto `.deb` ufficiale, con lo SHA-256 del file delle somme della release, `sha256sum` e `apt-mark hold`; `AUTH_RATE_LIMIT_TEST_ALLOW_IP` in `app.env` di produzione per la durata del collaudo, con la nota su `check-env-app.sh`. Poi `.env.collaudo.example`, con i tre nomi `COLLAUDO_IMAP_*` vuoti | Scritti. `pnpm lint`, `pnpm typecheck` e `pnpm test` verdi, compresi i quattro test di A1 |
| B2 | C | `bash .claude/hooks/gabbia.sh test:e2e`, con la configurazione normale | Verde, come in A2 |

## P. Preparativi, prima del giro

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| P1 | U | `ssh prod-admin` e `ssh test-admin`, e in ciascuno `hostname` | `srv1874119` e `srv2155002`. Le due utenze amministrative servono a C25 (produzione) e all'installazione di k6 (server di test) |
| P2 | U | La casella di prova: un account Gmail nuovo, solo per il collaudo, con la verifica in due passaggi e una password per le app, con IMAP attivo. Poi, nella cartella del progetto, `.env.collaudo` copiato da `.env.collaudo.example`, con i tre valori scritti nell'editor: `imap.gmail.com`, l'indirizzo e la password per le app. La password va anche nel gestore di password | L'utente conferma le quattro cose: account creato, verifica in due passaggi, password per le app, file con i tre valori. Claude non legge il file: se manca un valore, la prima prova del giro si ferma con un messaggio che nomina solo il file |
| P3 | U, poi C | L'indirizzo con cui il computer dell'utente raggiunge la produzione: `curl -6 -s https://api64.ipify.org`; se non risponde, `curl -4 -s https://api.ipify.org`. Con un IPv6 vale quello: i domini di produzione hanno il record AAAA, e il browser lo preferisce. L'utente scrive `AUTH_RATE_LIMIT_TEST_ALLOW_IP=<indirizzo>` in `app.env` di produzione con la procedura del README (file nuovo, conteggio, `mv`). Poi Claude: `ssh prod /srv/app/dc up -d --force-recreate app` e `curl -s https://app.foondaco.com/api/health` | `app.env` passa da 23 a 24 righe, con proprietario `deploy` e permessi 600. Dopo la ricreazione l'app risponde 200, con la versione del rilascio collaudato. Se l'app non riparte, l'utente toglie la riga e Claude la ricrea di nuovo; poi si decide con l'utente |
| P4 | U, poi C | DMARC (DOM-012). L'utente guarda i rapporti DMARC arrivati a `dmarc@foondaco.com`: nessun invio che non passa da mittenti sconosciuti. Poi nel pannello di Cloudflare cambia `p=none` in `p=quarantine` nel TXT di `_dmarc.foondaco.com` e in quello di `_dmarc.foondaco.it`, senza toccare il resto. Claude legge i due record con una richiesta DNS su HTTPS (`https://cloudflare-dns.com/dns-query`, tipo TXT) | I due record hanno `p=quarantine` e lo stesso `rua` di prima. Claude annota le due date nella nota di DOM-012 di `specs/06-domini-https.md` e nell'esito |
| P5 | U | La sessione del pannello. Dal terminale di yoo, nella cartella del progetto: `pnpm exec playwright open --save-storage=playwright/.auth/admin.json https://admin.foondaco.com/accedi`. Entra con la chiavetta (PIN e tocco), aspetta il menu e chiude la finestra **senza** cliccare «Esci», che annullerebbe la sessione salvata. Poi `chmod 600 playwright/.auth/admin.json` | Il file esiste con permessi 600 (`ls -l playwright/.auth/`). Se più avanti una prova dice che la sessione del pannello è scaduta, si ripete P5 |
| P6 | U | Sul server di test, con `ssh test-admin`: k6 con la procedura della sezione «COL-T01» del README; poi `k6 version` e `apt-mark showhold` | `k6 v2.4.0`; `apt-mark showhold` elenca `k6` |
| P7 | U | Sul server di test, dal pannello `https://admin.foondaco.it`: un negozio con «Negozio di prova» spuntato, per il carico. Il titolare accetta l'invito con una password nuova, accetta le condizioni e attiva il TOTP, copiando la «Chiave segreta» dopo «Mostra la chiave». Poi l'utente scrive `/srv/app/env/load-test.env` (proprietario `deploy`, permessi 600) con le quattro righe `LOAD_TEST_EMAIL`, `LOAD_TEST_PASSWORD`, `LOAD_TEST_TOTP_SECRET` e `LOAD_TEST_SHOP` (lo slug del negozio) | Il titolare entra nel suo negozio sul server di test. Il file ha 4 righe, con `deploy` e 600. Claude non lo legge: lo legge lo script di C19, che non stampa i valori |
| P8 | U | Prima di C08: in `migrate.env` di produzione la riga facoltativa `STRIPE_TEST_CLOCK_SETUP="" # facoltativa` diventa `STRIPE_TEST_CLOCK_SETUP=true`, con la procedura del README | Il numero di righe non cambia; `deploy` e 600. Il comando di C08 legge il file a ogni esecuzione: nessun servizio da ricreare |

## G. Il giro automatico

Dopo P1–P5, senza rilasci in corso in produzione. Un file alla volta, nell'ordine.

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| G1 | C | `tests/e2e/collaudo/01-negozi.spec.ts` | Passano C01 e C10. L'uscita stampa il giro e, per A, B, D ed E, lo slug e l'id |
| G2 | C | `tests/e2e/collaudo/02-titolari.spec.ts` | Passano C02 (per A, B, D ed E) e C29 |
| G3 | C | `tests/e2e/collaudo/03-membri.spec.ts` | Passano C03, C20 e C24 |
| G4 | C | `tests/e2e/collaudo/04-dati.spec.ts` | Passano C16, C18 e C22 |
| G5 | C | `tests/e2e/collaudo/05-abbonamento.spec.ts` | Passano C06 e C07 |
| G6 | U | Nel Dashboard di Stripe (sandbox): l'abbonamento del cliente del negozio A | Attivo, con il piano Bottega e la voce del modulo WhatsApp (C07, «nell'abbonamento Stripe») |
| G7 | C | `psql`: `select slug, status from shops where slug like 'col<giro>-%' order by slug` | A `active`; B, D ed E `trial` |
| G8 | U | La mattina dopo G5, l'avviso delle 8:00 nella posta dell'amministratore | Nomina la fattura del negozio A in errore: il sandbox SDI rifiuta l'emissione per la partita IVA di soli zeri della piattaforma. È atteso fino alla partita IVA vera (decisione 1 del piano). Se l'avviso non arriva, si annota e Claude guarda lo stato in `sdi_invoices` con `psql` |

## S. Le prove semi-automatiche

Ogni prova `@passo` si lancia nella forma «Una prova sola» della tabella dei valori, dopo il passo dell'utente che la precede.

**C08, sul negozio B (dopo P8).**

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| S1 | C | `ssh prod /srv/app/dc run --rm -T migrate node dist/cli.js billing:test-clock-customer <id di B>` | Esce con 0: il cliente Stripe di B è legato a un test clock all'ora attuale |
| S2 | C | `-g "C08 @passo 1"` | Passa: il titolare di B si abbona con la carta 4242, e il negozio è attivo |
| S3 | U | Nel Dashboard della sandbox, sul cliente di B (Billing → Test clocks → il suo orologio): la carta `4000 0000 0000 0341` come metodo di pagamento predefinito dell'abbonamento e del cliente. Poi l'orologio avanza oltre la fine del periodo | La fattura del rinnovo non è pagata: il tentativo di addebito è fallito |
| S4 | C | `-g "C08 @passo 2"`, poi `psql`: `select status from shops where id = '<id di B>'` | La prova passa: email «Pagamento non riuscito per <nome di B>», banner e stato «pagamento non riuscito». `payment_failed` |
| S5 | U | L'orologio avanza di altre tre settimane, anche in più passi, oltre i tentativi di Stripe | L'abbonamento è `unpaid` nel Dashboard |
| S6 | C | `-g "C08 @passo 3"`, poi `psql` come in S4 | La prova passa: email «<nome di B> è sospeso», banner della sospensione e stato «sospeso». `suspended`, arrivato da Stripe (riga 3 della tabella degli stati), non dalla fine della tolleranza |
| S7 | U | La carta 4242 come metodo predefinito, poi «Paga» sull'ultima fattura aperta | La fattura è pagata e l'abbonamento torna `active` |
| S8 | C | `-g "C08 @passo 4"`, poi `psql` come in S4 | La prova passa: email «Pagamento ricevuto: <nome di B> è attivo», nessun banner. `active`. Il secondo avviso di BIL-010 (2 giorni prima della sospensione) dipende dall'orologio del server e in produzione non arriva: si annota |

**C09, sullo stesso negozio B, dopo C08.**

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| S9 | U | Prima, se B non è attivo: la carta 4242 come metodo predefinito del cliente e dell'abbonamento, poi «Charge customer» sulla fattura aperta. Poi l'IBAN `DE65370400440002222227` collegato al cliente di B dalla Shell del Workbench del Dashboard (il «+» dei metodi di pagamento non offre l'addebito SEPA), con `stripe setup_intents create -d customer=<cliente di B> -d "payment_method_data[type]=sepa_debit" -d "payment_method_data[sepa_debit][iban]=DE65370400440002222227" -d "payment_method_data[billing_details][name]=Collaudo B" -d "payment_method_data[billing_details][email]=collaudo-b@example.com" -d "mandate_data[customer_acceptance][type]=offline" -d "automatic_payment_methods[enabled]=true" -d "automatic_payment_methods[allow_redirects]=never" -d usage=off_session -d confirm=true`; il conto SEPA come metodo predefinito del cliente e dell'abbonamento. Poi l'orologio avanza al giorno dopo il rinnovo successivo | B è attivo prima del conto SEPA; il comando risponde `status` `succeeded`. Il pagamento del rinnovo resta in elaborazione e poi fallisce; l'abbonamento è `Past due` (Stripe ritenterà), non `Unpaid` |
| S10 | C | `-g "C09 @passo"`, poi `psql` come in S4 | La prova passa: stato «pagamento non riuscito» con il banner. `payment_failed` (riga 5 della tabella degli stati) |

**C25, sul titolare del negozio A, dopo il giro.**

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| S11 | U | Da `ssh prod-admin`, dopo `cd /`, la procedura «admin:reset-2fa» del README sull'indirizzo `+col<giro>-titolare-a` della casella di prova: prima `--lookup`, poi `--reason` con un motivo di almeno 20 caratteri, per esempio `"Collaudo COL-T01 del GG/MM/AAAA, titolare di prova"`. L'email del passo 5 della procedura non si manda: la prova di C25 fa da titolare | `--lookup` stampa `nessun numero`, `password: sì` e `amministratore della piattaforma: no`. La reimpostazione esce con 0 e stampa l'ora di fine della quarantena |
| S12 | C | Finita la quarantena di 2 minuti: `-g "C25 @passo"` | Passa: la vecchia password risponde «Email o password non corrette.»; poi il recupero della password, il rientro sulla pagina di attivazione, la conferma del link per email, il nuovo TOTP e l'ingresso nel negozio |

**C26, sul negozio D.** Da S14 alla fine di S17 nessuno apre il gestionale del negozio D: ogni pagina riporterebbe la sua ultima attività a oggi.

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| S13 | C | `-g "C26 @passo 1"`, con la sessione del pannello | Passa: chiusura con un motivo e riapertura dal pannello; il titolare di D riceve «Il negozio <nome> è stato chiuso» e «… è di nuovo aperto» |
| S14 | C | `psql`: `update shops set created_at = now() - interval '53 days', last_activity_at = now() - interval '53 days', reopened_at = null where id = '<id di D>'`; poi `ssh prod /srv/app/dc run --rm -T migrate node dist/cli.js jobs:send shops.closeInactiveTrials` | `UPDATE 1`; il comando esce con 0 |
| S15 | C | Dopo un minuto: `-g "C26 @passo 2"`, poi `psql`: `select status, trial_inactivity_warned_at from shops where id = '<id di D>'` | La prova passa: email «… sarà chiuso per inattività», con il link (che la prova non apre). `trial`, con `trial_inactivity_warned_at` di oggi |
| S16 | C | `psql`: sullo stesso `id`, `created_at` e `last_activity_at` a 61 giorni fa e `trial_inactivity_warned_at` a 8 giorni fa; poi di nuovo `jobs:send shops.closeInactiveTrials` | `UPDATE 1`; il comando esce con 0 |
| S17 | C | Dopo un minuto: `-g "C26 @passo 3"`, poi `psql` come in S15 | La prova passa: email «… è stato chiuso per inattività» e «Riapri il negozio» nel pannello. `closed` |

**C27 e C28.**

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| S18 | C | `-g "C27 @passo"` | Passa; l'uscita stampa l'indirizzo Gmail inventato |
| S19 | C | Dopo qualche minuto: `psql`: `select count(*) from email_suppressions where email = '<indirizzo di S18>'` | `1`: il rifiuto definitivo è arrivato da Brevo al webhook |
| S20 | U | La posta dell'amministratore | L'email «Indirizzo escluso dagli invii: <indirizzo di S18>» |
| S21 | C | `-g "C28 @passo"` | Passa: il titolare di E paga con la carta della contestazione, e il negozio passa a «pagamento non riuscito» con il banner (entro 10 minuti) |
| S22 | U, poi C | La posta dell'amministratore e il Dashboard della sandbox; poi Claude: `psql` come in S4, sul negozio E | L'email «Stripe: nuova contestazione di un pagamento»; nel Dashboard la contestazione sul pagamento di E; `payment_failed`. Il rimborso e la nota di credito di C28 si fanno dopo la partita IVA (decisione 1 del piano) |

## R. Le prove manuali

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| R1 | C | C12: `ssh prod /srv/app/dc run --rm -T migrate node dist/isolation-check.js` | Esce con 0 e dice che il controllo è riuscito. Non stampa un comando `admin:purge-test-shops`, quindi i negozi che ha creato sono già rimossi; quelli del giro restano |
| R2 | U | C13: dal terminale di yoo, `nmap -Pn -p 1-65535 -T4 --reason 91.108.122.251` | Aperte solo 22, 80 e 443 (`syn-ack`); tutte le altre non aperte |
| R3 | U | C13: `nmap -6 -Pn -p 1-65535 -T4 --reason 2a02:4780:c:f90c::1` | Come R2. La 43 `closed` invece che filtrata, già vista in FON-T07b, non è una porta aperta |
| R4 | C | C13: dal server di test, `ssh test curl -sI -4 https://app.foondaco.com/api/health` e lo stesso con `-6`; lo stesso per `https://foondaco.com/`, `https://admin.foondaco.com/accedi` e il sito di un negozio del giro. Poi `ssh prod /srv/app/dc config --no-env-resolution` e `ssh prod /srv/app/dc ps` | `HTTP/2` in tutti i casi, senza un'intestazione `alt-svc`. Porte pubblicate solo da `caddy`: 80 e 443 in TCP; nessuna 443 in UDP |
| R5 | U e C | C14: la prova di ripristino mensile di `docs/verifiche/ripristino-mensile.md`, non prima del 31/12/2026, con gli esiti in `docs/verifiche/ripristino-mensile-AAAA-MM.md` | Riuscite tutte le righe da M1 a M18: conteggi coincidenti, specchio completo, la riga `restore_test` nella pagina Sistema. M14 trova il testimone del ciclo di vita intatto (OPS-005); Claude lo annota in `specs/08-operativita.md` |
| R6 | C, poi U | C15: `ssh prod bash /srv/app/infra/scripts/check-health-deep.sh --prova-sentry` | Lo script stampa «senza token: 401», i due 200, il 500 dell'errore di prova e «riuscito». In Sentry, progetto dell'app, ambiente `prod`: «SentryTestError: Prova di Sentry …» con `[filtrato]` al posto dei dati, e la release del rilascio in produzione |
| R7 | C, poi U | C15: `ssh prod /srv/app/dc stop app`; quando l'utente ha visto gli avvisi, `ssh prod /srv/app/dc start app`. In tutto 2–3 minuti, senza prove in corso | I controlli di produzione di UptimeRobot vanno giù, e l'avviso arriva per email e su Telegram. Dopo la ripartenza tornano su, con l'avviso di ripresa; `https://app.foondaco.com/api/health` risponde 200 |
| R8 | C | C19, dopo P6 e P7, senza rilasci in corso sul server di test né pull request in unione: `scp tests/load/c19.js test:/home/deploy/c19.js`, poi `ssh test "k6 run --quiet --no-color --summary-trend-stats 'avg,med,p(90),p(95),p(99),max' /home/deploy/c19.js"` (20 utenti, la salita dello script). Se il p95 delle pagine non è sotto 500 ms, lo stesso comando con `--vus N --duration 3m` prima del percorso dello script, con N = 15, poi 10, poi 5, fermandosi al primo livello che passa (correzione dopo `TORNA AI TEST`, 26/12/2026: 09, «C19, il numero di utenti che reggono») | Almeno un livello passa: p95 delle pagine sotto 500 ms (OPS-045) e controlli riusciti oltre il 99%; nei lanci con `--vus N` il riepilogo ha `vus_max` uguale a N. Per ogni lancio si annotano gli utenti virtuali, le richieste, il p95, il p99 e i controlli; il numero che reggono è il livello più alto che passa, annotato come minimo (1 CPU condivisa con k6, nessuna pausa fra le pagine). Se non passa nemmeno con 5, non è come atteso. L'uscita non contiene email, password né segreti. Se nel frattempo arriva un rilascio, la misura si ripete |
| R9 | U e C | C23: la ricostruzione di `infra/RIPRISTINO.md`, sezione «Prova sulla VPS usa e getta», su una VPS usa e getta nuova, con l'ora di inizio e quella di fine | Riuscita nella forma di prova (DNS invariato, Let's Encrypt di prova, archiviazione dei WAL spenta, worker fermo, chiavi S3 di sola lettura), in meno di 4 ore. Alla fine la VPS è distrutta e le sue chiavi cancellate. Si annota la data della prossima prova, fra 6 mesi |

## Z. Pulizia

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| Z1 | U | Dopo l'ultima prova che usa la sessione del pannello (S17): `pnpm exec playwright open --load-storage=playwright/.auth/admin.json https://admin.foondaco.com`, «Esci», poi `rm playwright/.auth/admin.json` | Il pannello torna su `/accedi`; il file non c'è più |
| Z2 | C | `ssh prod /srv/app/dc run --rm -T migrate node dist/cli.js admin:purge-test-shops` | Esce con 0: i negozi di prova sono cancellati. Se esce con 3, per un negozio saltato per Stripe (per esempio B, dopo la scadenza del test clock): `billing:reset-customer <id>` e di nuovo il comando |
| Z3 | C | `psql`: `select count(*) from shops where is_test` | `0` |
| Z4 | U, poi C | Sul server di test: l'utente cancella `/srv/app/env/load-test.env`. Claude cancella `/home/deploy/c19.js` con `ssh test rm`, legge l'id del negozio del carico dal suo slug con `psql` e lo cancella con `admin:purge-test-shops --ids <id>` | Il file e lo script non ci sono più; il comando esce con 0 |
| Z5 | U | Sul computer di yoo: cancella `playwright/.auth/collaudo.json` e `.env.collaudo`, e revoca la password per le app della casella di prova | I due file non ci sono più; la password per le app non c'è più nell'account |
| Z6 | C | Annota nell'esito quello che resta fino al passaggio alle chiavi reali (pulizia di 09): `AUTH_RATE_LIMIT_TEST_ALLOW_IP` in `app.env` e `STRIPE_TEST_CLOCK_SETUP=true` in `migrate.env` di produzione, e gli account di prova dei titolari, senza negozi (nessun comando cancella un utente) | Annotato |
| Z7 | C | La colonna «Esito» della tabella di `specs/09-collaudo.md` | Ogni riga ha il suo esito con la data, oppure il rinvio: C21 rinviata, le parti di C06 e C28 dopo la partita IVA |
