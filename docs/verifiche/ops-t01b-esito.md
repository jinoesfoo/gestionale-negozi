# OPS-T01b — Esito della lista di controllo

Lista: `docs/verifiche/ops-t01b.md`. Eseguita dall'8/12/2026. Gli esiti dei passi dell'utente sono scritti sotto sua dettatura (uscita del terminale incollata a Claude).

Ritorno ai test dell'8/12/2026, dalla fase codice. Due motivi:
- gli script `infra/scripts/check-mirror-sync.sh` e `infra/scripts/check-mirror-record.sh` per il metodo sono script di controllo, come i test, e si scrivono solo in fase test: nella fase test di prima erano stati scritti solo i loro test;
- in `tests/integration/app/ops-cli.test.ts` il confronto di `readRowCounts` trattava come `Date` l'ora letta con `tx.execute`, che la sessione node-postgres di drizzle 0.45 restituisce come testo: il test si fermava con `expected.at.getTime is not a function`. Ora converte il testo con `new Date(String(…))`.

La lista di controllo non cambia.

## A. Fase test

| # | Esito |
|---|---|
| A1 | Come atteso (8/12/2026, fase test). Lint verde; typecheck rosso per `Cannot find module '@/server/ops/backup-runs'` (TS2307). `pnpm test`: 86 test falliti e 3839 passati su 3925, solo nei file nuovi, per il modulo che manca, i comandi ancora segnaposto (64) e gli script e le unità che non esistono. Gli script `check-mirror-*` sono arrivati con il ritorno ai test qui sopra: dopo, sul codice già scritto, 87 test su 87 dei quattro file degli script dello specchio. |
| A2 | Come atteso (8/12/2026, fase test): 16 test falliti e 831 passati su 847, tutti in `ops-cli.test.ts`: «ops:record-backup: non ancora disponibile.» (64), `readRowCounts is not a function`, uscita vuota. |

## B. Fase codice, in locale

| # | Esito |
|---|---|
| B1 | Riuscito (8/12/2026, dopo il ritorno ai test). `pnpm lint` e `pnpm typecheck` verdi; `pnpm test` 106 file, 4121 test su 4121. `bash infra/scripts/check-ssh-options.sh`: «nessuna opzione di ssh vietata», 28 file letti. |
| B2 | Riuscito (8/12/2026): `bash .claude/hooks/gabbia.sh test:int` → 66 file, 847 test su 847, compreso `ops-cli.test.ts`. |
| B3 | Commit `85bfff5e04bd7928f63310c4b31234e63f82dfaa` (codice, script e README) e `90882ac66d7ecdbff9182e2a438aad22696514e0` (i due `check-mirror-*` e la correzione del test), 8/12/2026, sul ramo `ops-t01b`. `origin/main` fermo a `e7e7b8b` (BIL-T02). |

## C. Preparazione dei server

| # | Esito |
|---|---|
| C1 | Riuscito (8/12/2026). Come `admin-personale` su `srv2155002`: `sha256sum --check --ignore-missing SHA256SUMS` → `rclone-v1.76.0-linux-amd64.deb: OK` (più l'avviso atteso «7 lines are improperly formatted», le righe della firma); `sha256sum` del pacchetto → `9db7ee9b725bce7cdd195b9183449a4c6fb93cad3e6578e70b87c0bc7f6062e9`, uguale al README. `dpkg -i` → `Setting up rclone (1.76.0)`; `apt-mark hold rclone` → `rclone set on hold.`; `rclone version` → `rclone v1.76.0`, go1.27.3. Come `deploy`: `rclone version` → `rclone v1.76.0`. |
| C2 | Riuscito (8/12/2026). Come `deploy` su `srv2155002`: `ssh-keygen -t ed25519 -N '' -C backup-mirror-test -f /srv/app/env/backup-mirror.key`, chiave nuova. `stat` → `deploy 600 /srv/app/env/backup-mirror.key`. Impronta: `256 SHA256:ptWRe2JzlwkWJ+35nodIN0TgTJA/vbeQq2uFBQjmQgs backup-mirror-test (ED25519)`. Chiave pubblica: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIO/GjOohrcy4fzylow/wE7tHI5aov74dCSc5uEka17lt backup-mirror-test`. |
| C3 | Riuscito (8/12/2026). `stat` → `deploy 600 /srv/app/env/backup-mirror.known_hosts`; `ssh-keygen -lF 91.108.122.251` → `# Host 91.108.122.251 found: line 1`, `91.108.122.251 ED25519 SHA256:i1i1PW6cBBzVEO8cn2KQNSlvCmDCssCr+RFZiMyBpcE`, l'impronta della produzione. |
| C4 | Riuscito al secondo tentativo (8/12/2026). Primo tentativo: i controlli della copia hanno risposto `deploy 600`, `10`, `8`, `0`, `0`, `0`, `0`, `0`. Mancavano le due righe delle Secret key e le due righe delle Access key non erano nella forma ammessa: i due `read` di ciascuna chiave incollati insieme, il primo ha preso come valore la riga del secondo comando. Nessuna chiave è comparsa in chat; la copia è stata riscritta da capo (`>`) e non è mai diventata il file vero. Correzione della procedura (`infra/README.md`, «File di ambiente dei server», OPS-T01b, passo 4): un `grep -c` dopo ogni `read`, e l'avvertenza di incollare ogni `read` da solo. Secondo tentativo: i quattro `grep -c` dopo i `read` → `1`, `1`, `1`, `1`; i controlli della copia → `deploy 600 /srv/app/env/backup-mirror.env.nuovo`, `12`, `12`, `0`, `2`, `2`, `0`, `0`. Dopo il `mv`, il 9/12/2026: `stat` → `deploy 600 /srv/app/env/backup-mirror.env`. |
| C5 | Fatto (9/12/2026, risposta dell'utente «C5 fatto»): nel gestore di password e nella copia sigillata la nota `backup-mirror · test`, con le voci usate dal file (`specchio-lettura`, `specchio-scrittura`) e la chiave privata dedicata di C2. |
| C6 | Riuscito (9/12/2026). Come `deploy` su `srv1874119`: copia `authorized_keys.prima-ops-t01b`, poi la riga con `printf … >>`. `grep -c 'ops:record-backup --kind mirror --args-from-env'` → `1`. Subito dopo la connessione si è interrotta (`Bad packet length 1112548015.`, `ssh_dispatch_run_fatal: … Connection corrupted`, un errore di rete); due comandi di sola lettura sono partiti sul computer dell'utente, senza effetti. Rientrato: `ssh-keygen -lf` → tre chiavi, le due `j@JINOES` di prima e `256 SHA256:ptWRe2JzlwkWJ+35nodIN0TgTJA/vbeQq2uFBQjmQgs backup-mirror-test (ED25519)`; `diff` → `2a3`, una sola riga `> restrict,from="145.14.158.72",command="/srv/app/dc run --rm -T -e SSH_ORIGINAL_COMMAND migrate node dist/cli.js ops:record-backup --kind mirror --args-from-env SSH_ORIGINAL_COMMAND" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIO/GjOohrcy4fzylow/wE7tHI5aov74dCSc5uEka17lt backup-mirror-test`; `stat` → `deploy 600`. Copia di sicurezza tolta. |

## D. Server di test con l'immagine del ramo

| # | Esito |
|---|---|
| D1 | 9/12/2026, risposta dell'utente: joo è in revisione su BIL-T05, quindi BIL-T02 è chiuso (joo non inizia BIL-T05 prima del suo `CHIUSO`) e nessun compito di joo è in chiusura. Prima di D2 Claude ha guardato i flussi: il rilascio automatico di `main` `e7e7b8b` (BIL-T02, flusso `deploy-test` 48017185225, 8/12/2026 08:11 UTC) è **fallito** al passo «Rilascio sul server di test»: `ssh: connect to host 145.14.158.72 port 22: Connection timed out`, codice 255, un solo tentativo, nessun rilancio. `/api/health` del server di test risponde `version` `397941d3ebf1d8cecc560c031b8a3c93405b2615` (MOD-T03). L'ultimo rilascio di produzione è `v0.2.0` (`a4b0f45`, BIL-T01). Fermo non ancora attivato: si decide con l'utente. Su richiesta dell'utente («rilancia», 9/12/2026) Claude ha rilanciato il job fallito (`gh run rerun 48017185225 --failed`): tentativo 2 riuscito, tutti i passi verdi, compresi «Salute del server di test» e «Tag tested-»; `/api/health` del server di test → `version` `e7e7b8bb72746e60fbc54a617ae20959217b1100`. Così `main` ha il tag `tested-` prima del fermo, e il rilascio `v*` di BIL-T02 resta possibile anche con il fermo attivo. Controllo della parte di BIL-T02 dopo l'unione, chiesto dall'utente (9/12/2026): nessun rilascio `v*` dopo `v0.2.0` (ultimo `deploy-prod` il 4/12/2026); `/api/health` della produzione → `version` `a4b0f45…` e `GET /api/webhooks/stripe` → 404 (la route non c'è); sul server di test `GET /api/webhooks/stripe` → 405 (la route c'è, solo POST), ma solo da questo rilancio. Il registro di joo su `main` si ferma a `BIL-T02 -> chiusura` (8/12/2026 08:57); nessun ramo `bil-t05` su GitHub. La parte dopo l'unione di BIL-T02 (webhook delle sandbox dei server, `v*`) quindi non risulta fatta: l'utente decide l'ordine prima di D2. Il 10/12/2026 l'utente scrive di averla fatta e chiede a Claude di controllare: `main` è a `6ce5349` (BIL-T05, #41), rilasciato sul server di test il 9/12 (`deploy-test` riuscito) e in produzione come `v0.3.0` (`deploy-prod` del 9/12/2026 20:45 UTC riuscito). `/api/health` dei due server → `version` `6ce53493b09b45392420d2df1f64366b5fc846e5`; `GET /api/webhooks/stripe` → 405 su tutti e due. `public.stripe_events`, per tipo: sul server di test 3 `charge.refunded` e 3 `refund.updated`, ricevuti fra il 9/12/2026 20:26 e 20:33 UTC; in produzione 2 e 2, fra il 10/12/2026 07:04 e 07:56 UTC: i webhook firmati arrivano su tutti e due i server. `placeholders` resta `true` su tutti e due (fra le variabili controllate c'è anche `SENTRY_DSN`, segnaposto fino a OPS-T04: non dice quale). `bil-t02-esito.md` su `main` ha ancora solo la sezione A; il registro di joo su `main` si ferma a `BIL-T05 -> chiusura` (9/12/2026 11:05). `TEST_DEPLOY_HOLD` → `0`. |

## E. Backup notturni

| # | Esito |
|---|---|
| E1 | Riuscito (9/12/2026). `ssh test /srv/app/dc exec -T -u postgres postgres pgbackrest --stanza=main info` → `status: ok`, `cipher: aes-256-cbc`; il completo iniziale di FON-T07b `20261127-110355F`, i completi settimanali `20261129-023040F` e `20261206-023040F`, e un differenziale ogni altra notte, l'ultimo `20261206-023040F_20261208-023042D` (2026-12-08 02:30:42+00, 5.3MB, nel repository 673.1KB). Lo stesso comando su `prod` → `status: ok`, `cipher: aes-256-cbc`; il completo iniziale `20261127-225403F`, i completi `20261129-023003F` e `20261206-023003F`, l'ultimo differenziale `20261206-023003F_20261208-023005D` (2026-12-08 02:30:05+00, 1.1MB, nel repository 105.6KB). |
