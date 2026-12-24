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
| P1 | Come atteso (24/12/2026): con `ssh prod-admin` `hostname` risponde `srv1874119`, con `ssh test-admin` risponde `srv2155002`. |
| P2 | Come atteso (24/12/2026): l'utente conferma le quattro cose. Account Gmail nuovo solo per il collaudo, salvato nel gestore di password; verifica in due passaggi attiva; password per le app creata e salvata nel gestore, senza spazi; `.env.collaudo` scritto con i tre valori. Scostamento nel percorso: la pagina delle password per le app diceva «L'impostazione che stai cercando non è disponibile per il tuo account», perché la passkey e il numero di telefono erano stati aggiunti ma la verifica in due passaggi era ancora disattivata; dopo averla attivata la pagina ha funzionato. L'accesso IMAP di Gmail non è stato controllato a parte: lo conferma la prima prova del giro che legge la casella. Correzione dopo i primi due tentativi di G1 (24/12/2026), che si sono fermati prima di creare negozi con «La casella di prova non risponde o rifiuta l'accesso»: le impostazioni di Gmail mostrano l'IMAP sempre attivo, senza interruttore; una prova di accesso dell'utente con `curl` (stampa solo il rifiuto del server e il codice) ha dato `[AUTHENTICATIONFAILED] Invalid credentials`, codice 67; l'utente ha creato una seconda password per le app nell'account del collaudo (la prima cancellata), la prova con i valori presi dal gestore di password ha dato codice 0, e dopo averli incollati nel file anche la prova con i valori del file ha dato codice 0. Il file è escluso da git (`git status --ignored`); Claude non l'ha letto. |
| P3 | Come atteso (24/12/2026). L'utente, con `ssh prod` (`hostname` `srv1874119`), ha scritto la riga `AUTH_RATE_LIMIT_TEST_ALLOW_IP` con il blocco del README: file nuovo `deploy 600`, conteggio 24, «app.env: fatto». L'indirizzo non è passato dalla chat. Claude: `ssh prod /srv/app/dc up -d --force-recreate app` (app ricreata e partita), poi `/api/health` alle 15:10: 200, `status` ok, `db` ok, versione `f4efce5` (il rilascio `v0.7.0`). L'indirizzo scritto è un IPv6 (ha risposto il primo comando). |
| P4 | Come atteso (24/12/2026). Rapporti DMARC arrivati: due, entrambi di Google (`foondaco.com` del 12/12, `foondaco.it` del 22/12), letti da Claude negli allegati salvati dall'utente: 5 email in tutto, tutte da Brevo (`77.32.148.x`), tutte con DKIM `brevo1` del dominio giusto e quindi DMARC superato; SPF non allineato, normale con Brevo; nessun altro mittente. Prima del cambio, con DNS su HTTPS: `v=DMARC1; p=none; rua=mailto:dmarc@foondaco.com` su tutti e due i nomi. L'utente ha cambiato i due TXT nel pannello di Cloudflare (ultimo salvataggio alle 15:29). Alle 15:30 Claude legge un solo record per nome, `v=DMARC1; p=quarantine; rua=mailto:dmarc@foondaco.com`, su `_dmarc.foondaco.com` e su `_dmarc.foondaco.it`. Date annotate nella nota di DOM-012 (`specs/06-domini-https.md`). Scostamento: meno di due settimane di rapporti, ammesso da DOM-012 durante COL-T01 purché puliti. |
| P5 | Come atteso (24/12/2026): l'utente ha salvato la sessione del pannello con `playwright open --save-storage`, entrando con la chiavetta, e ha chiuso la finestra senza «Esci»; `ls -l playwright/.auth/` mostra `admin.json` con `-rw-------`. Claude non legge il file; la cartella è in `.gitignore`. |

## G. Il giro automatico

Giro `tqk51u` (24/12/2026).

| # | Esito |
|---|---|
| G1 | Come atteso (24/12/2026, terzo tentativo; i primi due, giri `tqk26b` e `tqk4lh`, si sono fermati al collegamento con la casella, prima di creare negozi: vedi P2). Passano C01 (30,6 s) e C10 (0,5 s). Negozi: A `coltqk51u-a` `01a2a8d3-f22d-7671-90ba-ab75dc2809d1`; B `coltqk51u-b` `01a2a8d3-fd40-75c9-8e1e-2fc7b96143ab`; D `coltqk51u-d` `01a2a8d4-059f-7b70-a00e-d4e49c609001`; E `coltqk51u-e` `01a2a8d4-0e10-774a-9025-f2b75793e062`. |
| G2 | Come atteso (24/12/2026): passano C02 per A (7,7 s), C02 per B, D ed E (14,4 s) e C29 (3,3 min); 3 su 3 in 3,7 min. |
| G3 | Primo giro (24/12/2026): passano C03 (35,5 s) e C20 (24,0 s); C24 si ferma dopo il primo uso del link, riuscito (`/reset-password` 200, password del contabile cambiata e salvata nello stato del giro). Riaprendo lo stesso link la pagina mostra di nuovo il modulo «Scegli una nuova password», mentre la prova si aspettava subito «non più valido». È la prova a essere sbagliata: l'app controlla il token solo quando si invia la nuova password (400 `INVALID_TOKEN`, poi il messaggio «non più valido»), come vuole ACC-013 («il link usato due volte fallisce la seconda») e come prova già `tests/e2e/password-reset.spec.ts`. Correzione della prova con `TORNA AI TEST`. Dopo la correzione (commit `a5535c6`) rilanciata solo C24, con `-g "C24"`, sullo stesso giro: passa (15,6 s). Come atteso, con la prova corretta: G3 completo, 3 su 3. |
| G4 | Primo giro (24/12/2026): passa C16 (22,0 s). C18 passa su gestionale (`/accedi`), pannello (`/accedi`) e sito del negozio A (`/`), poi si ferma sul sito del prodotto: la prova chiede la radice `https://{{DOMINIO}}/`, che risponde 404, perché in fase 0 il sito del prodotto ha solo le pagine di OPS-T11 (`/condizioni`, `/privacy`, `/sub-responsabili`) e la pagina iniziale non esiste ancora. C22 non è partita (file in serie). `https://{{DOMINIO}}/condizioni` risponde 200 con tutte le intestazioni che C18 controlla (letto con `curl -D -`). È la prova a essere sbagliata: correzione con `TORNA AI TEST`, il sito del prodotto si prova su `/condizioni`. Dopo la correzione (commit `c73a780`) rilanciate solo C18 e C22, con `-g "C18|C22"`, sullo stesso giro: passano C18 (2,1 s) e C22 (3,4 s). Come atteso, con la prova corretta: G4 completo, 3 su 3. |
| G5 | Come atteso (24/12/2026): passano C06 (17,0 s) e C07 (10,3 s); 2 su 2 in 27,9 s. |
| G6 | Come atteso (24/12/2026, controllo dell'utente nel Dashboard di Stripe, sandbox della produzione): l'abbonamento `sub_1UqGdGAEUZRXDGkzsxSh5kMn` del negozio A (letto in `subscriptions` con `ssh prod`), trovato con la ricerca, è `Active`, ha le voci Bottega e WhatsApp e il cliente `cus_Vs0eWOcweJ3IfP`. |
| G7 | Come atteso (24/12/2026): `coltqk51u-a` `active`; `coltqk51u-b`, `coltqk51u-d` e `coltqk51u-e` `trial`. Deviazione dal comando della lista: la colonna dello slug in `shops` si chiama `subdomain`, non `slug` (la query della lista risponde `column "slug" does not exist`). Eseguita, con `ssh prod`, la stessa query con `subdomain` al posto di `slug`: `select subdomain, status from shops where subdomain like 'coltqk51u-%' order by subdomain`. L'esito atteso non cambia. |

## S. Le prove semi-automatiche

| # | Esito |
|---|---|

## R. Le prove manuali

| # | Esito |
|---|---|

## Z. Pulizia

| # | Esito |
|---|---|
