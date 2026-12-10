# OPS-T01b — Lista di controllo: registrazione dei backup, copia specchio e prova di ripristino mensile

Questa lista resta ferma dopo la fase test; gli esiti si scrivono in `docs/verifiche/ops-t01b-esito.md`. Le parti automatiche sono:
- i test unitari di `tests/unit/cli/` (`ops-record-backup`, `ops-record-restore-test`, `ops-row-counts`) e di `tests/unit/infra/` (`backup-mirror-sh`, `check-mirror-sync-sh`, `check-mirror-record-sh`, `backup-mirror-timer`), con `pnpm test`;
- il test d'integrazione `tests/integration/app/ops-cli.test.ts`, con `test:int` nella gabbia;
- gli script `infra/scripts/check-mirror-sync.sh` e `infra/scripts/check-mirror-record.sh`, sul server di test.

I comandi esatti delle righe stanno in `infra/README.md`, nelle sottosezioni OPS-T01b di «PostgreSQL e backup» e di «File di ambiente dei server». I comandi si possono correggere durante la fase codice; i controlli e gli esiti attesi no. La prova di ripristino mensile ha la sua lista, `docs/verifiche/ripristino-mensile.md`: la sua prima esecuzione è la riga F8.

Chi esegue:
- **C** = Claude: in locale; sui server con `ssh test` e `ssh prod`, come `deploy`. Ogni comando verso `prod` lo conferma l'utente.
- **U** = utente, dal suo terminale e dalle console: i file di `/srv/app/env/` (`test-admin` o `prod-admin`, poi `sudo -iu deploy`), l'installazione di `rclone` (serve root), la riga di `authorized_keys` della produzione, il terminale delle chiavi e i pannelli di GitHub. L'utente detta a Claude l'esito: una risposta o una schermata per riga, mai un «ok» per più righe.

Chiavi, password e token non passano mai in chat, nelle schermate, in git né nei file del progetto. Le chiavi pubbliche e le impronte (`SHA256:…`) non sono segrete. Gli script dello specchio rispondono con «riuscito» e «fallito» o con righe senza valori.

Valori (non segreti; `infra/README.md`, «Accessi e server», «Chiavi degli host» e «Archivi S3 (OPS-T03)»):

| Cosa | Valore |
|---|---|
| Server di test | `145.14.158.72` |
| Produzione | `91.108.122.251`, chiave dell'host `SHA256:i1i1PW6cBBzVEO8cn2KQNSlvCmDCssCr+RFZiMyBpcE` |
| Origine dello specchio | `foondaco-backup`, `fsn1.your-objectstorage.com`, regione `fsn1`; chiave di sola lettura `specchio-lettura` (progetto `lettura-backup-prod`) |
| Specchio | `foondaco-specchio`, `nbg1.your-objectstorage.com`, regione `nbg1`; chiave di scrittura `specchio-scrittura` (progetto `specchio`) |
| Versione di `rclone` | 1.76.0, pacchetto `.deb` ufficiale di rclone.org |

Se un esito non è quello atteso ci si ferma: Claude annota nell'esito cosa ha visto, e il passo successivo si decide con l'utente.

## A. Fase test

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| A1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test`, con i test nuovi | Lint verde. Typecheck rosso solo perché mancano `@/server/ops/backup-runs` e `readRowCounts` di `ops-row-counts.ts`. In `pnpm test` falliscono solo i test nuovi, per il motivo giusto: il modulo che manca, i comandi ancora segnaposto (codice 64), gli script e le unità che non esistono. Passa il test dello strumento `systemd-analyze` e tutti i test che c'erano prima |
| A2 | C | `bash .claude/hooks/gabbia.sh test:int` | Falliscono solo i test di `ops-cli.test.ts` (il segnaposto risponde 64, `readRowCounts` non c'è); gli altri passano |

## B. Fase codice, in locale

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| B1 | C | `pnpm lint`, `pnpm typecheck` e `pnpm test` | Tutti verdi, compresi i test di OPS-T01b |
| B2 | C | `bash .claude/hooks/gabbia.sh test:int` | Verde, compreso `ops-cli.test.ts` |
| B3 | C | Commit del lavoro sul ramo `ops-t01b` | SHA annotato |

## C. Preparazione dei server (U; si può fare prima della fine del codice, con la procedura del README)

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| C1 | U | Sul server di test, come `test-admin`: scarica `rclone` 1.76.0 (`.deb` e `SHA256SUMS` del rilascio), controlla l'impronta e lo installa; poi, come `deploy`, `rclone version` | `sha256sum --check` risponde `OK` per il `.deb`. La prima riga di `rclone version` è `rclone v1.76.0`. Schermata |
| C2 | U | Sul server di test, come `deploy`: la coppia di chiavi dedicata (ed25519, senza passphrase) nel percorso che sarà `MIRROR_RECORD_SSH_KEY`, poi `ssh-keygen -lf` della chiave pubblica | Chiave privata con permessi `600` e proprietario `deploy`. L'utente manda a Claude l'impronta e la chiave pubblica (non sono segrete) |
| C3 | U | Sul server di test, come `deploy`: `backup-mirror.known_hosts` con la riga della produzione di «Chiavi degli host», poi `ssh-keygen -lF 91.108.122.251 -f <file>` | Permessi `600`, proprietario `deploy`. L'impronta stampata è quella della produzione nella tabella dei valori |
| C4 | U | Sul server di test, come `deploy`: `backup-mirror.env` con le dodici variabili (`infra/README.md`, «File di ambiente dei server», OPS-T01b), scritto in una copia e messo al suo posto con `mv` | Permessi `600`, proprietario `deploy`. `MIRROR_RECORD_SSH_HOST=91.108.122.251` e `MIRROR_RECORD_SSH_KEY` è il percorso di C2. L'utente risponde «fatto» |
| C5 | U | Copia fuori linea (OPS-009) | Aggiornata con `backup-mirror.env` e la chiave privata di C2. L'utente risponde «fatto» |
| C6 | U | In produzione, come `deploy`: la riga in `~/.ssh/authorized_keys` con `restrict,from="145.14.158.72",command="/srv/app/dc run --rm -T -e SSH_ORIGINAL_COMMAND migrate node dist/cli.js ops:record-backup --kind mirror --args-from-env SSH_ORIGINAL_COMMAND"` e la chiave pubblica di C2; poi `grep -c` del comando forzato e `ssh-keygen -lf ~/.ssh/authorized_keys` | Una sola riga con il comando forzato; fra le impronte c'è quella di C2. Le altre righe del file sono quelle di prima |

## D. Server di test con l'immagine del ramo (fermo dei rilasci)

Se in D1 BIL-T02 non è chiuso, le righe da D2 a D12 si fanno dopo l'unione, con l'immagine di `main`, prima delle righe di E, e l'esito lo dice.

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| D1 | U | Su joo, `/stato` | Nessun compito di joo in chiusura in attesa di un rilascio `v*` (BIL-T02 chiuso). L'utente lo scrive a Claude |
| D2 | C | Nessun rilascio in corso (`gh run list`), poi `TEST_DEPLOY_HOLD=1` | `gh variable get TEST_DEPLOY_HOLD` risponde `1` |
| D3 | C | Ramo allineato a `main`, commit e spinta del ramo, avvio a mano del rilascio sul server di test con lo SHA del ramo | Il rilascio termina verde. `/api/health` del server di test riporta lo SHA del ramo |
| D4 | C | File sul server di test | In `/srv/app/infra/scripts/` ci sono `backup-mirror.sh`, `check-mirror-sync.sh`, `check-mirror-record.sh` e `mirror-env.sh`, identici a quelli del ramo; in `/srv/app/infra/systemd/` `backup-mirror.service` e `backup-mirror.timer` |
| D5 | C | Timer installato come `deploy`: copia dei due file in `~/.config/systemd/user/`, `daemon-reload`, avvio di `backup-mirror.timer` | I due file sono identici a quelli di `infra/systemd/`. `systemctl --user is-enabled backup-mirror.timer` risponde `enabled`; `list-timers` mostra la prossima scadenza alle 5:30 di Roma. `Linger=yes` per `deploy` |
| D6 | C | `ssh test bash /srv/app/infra/scripts/check-mirror-sync.sh`, prima della prima copia | `fallito`: lo specchio non ha ancora i file dell'origine (se risponde `riuscito`, lo specchio era già allineato: Claude lo annota e va avanti) |
| D7 | C | Prima copia a mano: `systemctl --user start backup-mirror.service`, poi il journal del servizio | Il servizio termina riuscito. Nel journal: le statistiche finali di `rclone` (oggetti copiati più di 0) e l'avviso del codice 64, perché in produzione risponde ancora il segnaposto: vuol dire che chiave, `known_hosts` e `from=` hanno funzionato. Nessuna chiave S3 nel journal |
| D8 | C | Dopo il ritorno al piano dell'11/12/2026 (`--min-age 26h`, specifica 08, note di OPS-T01b): commit e spinta del ramo con lo script corretto e avvio a mano del rilascio sul server di test, come D3; poi `sha256sum /srv/app/infra/scripts/check-mirror-sync.sh` sul server; poi `ssh test 'time bash /srv/app/infra/scripts/check-mirror-sync.sh'` | Il rilascio termina verde e `/api/health` riporta lo SHA del ramo; l'impronta dello script è quella del file del ramo. Lo script stampa `riuscito`: ogni oggetto dell'origine più vecchio di 26 ore c'è nello specchio, uguale. La durata data da `time` si annota (una HEAD per oggetto). Il primo giro di D8, senza `--min-age`, ha risposto `fallito` e resta nell'esito |
| D9 | U, C | L'utente sostituisce `backup-mirror.known_hosts` con un file vuoto (copia e `mv`); Claude avvia il servizio e legge il journal | Il servizio termina fallito. Nel journal c'è l'errore di `ssh` sulla chiave dell'host e la riga `backup-mirror.sh: errore:` con il codice 255; la copia stessa è riuscita |
| D10 | U, C | L'utente mette in `backup-mirror.known_hosts` la riga `91.108.122.251` con la chiave dell'host del **server di test** (una chiave diversa); Claude avvia il servizio e legge il journal | Come D9: errore della chiave dell'host, codice 255, servizio fallito |
| D11 | U, C | L'utente rimette il file giusto (C3); Claude avvia il servizio e legge il journal | Come D7: riuscito, con l'avviso del codice 64 |
| D12 | C | La mattina dopo, il journal di `backup-mirror.service` dalla mezzanotte | Un'esecuzione partita dal timer alle 5:30 di Roma, riuscita, con l'avviso del codice 64 |

## E. Backup notturni (OPS-002, OPS-003)

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| E1 | C | `pgbackrest info` sul server di test e in produzione | Su ciascun server: il backup completo iniziale di FON-T07b e almeno un differenziale dei timer di OPS-T01a (OPS-002) |
| E2 | C | Server di test, dopo la prima notte con il comando vero (immagine del ramo in D3, oppure di `main` dopo l'unione): l'ultima riga `full` o `diff` di `ops_backup_runs` e il journal di `backup@full` o `backup@diff` della stessa notte | La riga c'è, della notte, con `ok` vero, durata e dimensione maggiori di 0, e coincide con il journal: tipo, dimensione e nessun avviso del codice 64 (OPS-003) |

## F. Dopo l'unione

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| F1 | C | Fermo tolto (se D2 l'ha attivato) e rilascio di `main` rilanciato con l'avvio a mano | `gh variable get TEST_DEPLOY_HOLD` non risponde `1`; lo SHA di `main` ha il tag `tested-` |
| F2 | U | Rilascio `v*` e approvazione del rilascio in produzione | `/api/health` della produzione riporta il nuovo rilascio |
| F3 | C | In produzione, il numero di righe `mirror` di `ops_backup_runs`; poi `ssh test bash /srv/app/infra/scripts/check-mirror-record.sh`; poi di nuovo il numero e l'ultima riga `mirror` | Lo script stampa `riuscito`. Le righe `mirror` sono una in più, e l'ultima ha `ok` vero, `size_bytes` 0, messaggio `oggetti: 0` e durata 0: i quattro rifiuti non hanno scritto niente |
| F4 | U, C | Dal computer dell'utente, con una seconda coppia di chiavi temporanea aggiunta in `authorized_keys` della produzione con gli stessi `from=` e `command=`: `ssh` verso `deploy@91.108.122.251` con quella sola chiave (`IdentitiesOnly=yes`, nessun agente) e `-- --ok true`. Poi l'utente toglie la riga e cancella la coppia temporanea; Claude conta le righe `mirror` prima e dopo | Il collegamento è rifiutato (`Permission denied (publickey)`), perché l'IP non è quello del server di test. Le righe `mirror` non cambiano. Dopo, in `authorized_keys` resta solo la riga di C6 per lo specchio |
| F5 | U, C | Delete marker: l'utente scrive un oggetto di prova `prova-specchio/oggetto-AAAAMMGG.txt` nell'origine, fuori da `/pgbackrest` (terminale delle chiavi, chiave `pgbackrest-prod`); Claude avvia la copia; l'utente legge le versioni dell'oggetto nello specchio (chiave `specchio-scrittura`) | Il servizio termina riuscito e scrive una riga `mirror` in produzione (nessun avviso del codice 64). Nello specchio l'oggetto ha una versione, corrente |
| F6 | U, C | L'utente cancella l'oggetto nell'origine; Claude avvia la copia; l'utente legge di nuovo le versioni e la versione precedente con il suo `VersionId`, poi il ciclo di vita dello specchio | La versione corrente è un delete marker; la versione di F5 c'è ancora e si legge con `--version-id=<id>`, con il testo scritto in F5. Il ciclo di vita dello specchio toglie versioni precedenti e delete marker dopo 45 giorni (OPS-008) |
| F7 | C | La mattina dopo F2: l'ultima riga `mirror` della produzione e il journal di `backup-mirror.service` delle 5:30 sul server di test | La riga è della notte, con `ok` vero. `size_bytes` e il numero di `oggetti: <n>` sono uguali a `bytes` e `transfers` dell'ultima riga di statistiche del journal; la durata è di pochi secondi al più diversa da `elapsedTime` (OPS-008, OPS-003) |
| F8 | U, C | Prima prova di ripristino mensile: tutta `docs/verifiche/ripristino-mensile.md` | Ogni passo come atteso (M14 si salta se la prova è prima del 31/12/2026). In produzione le righe `restore_test` e `mirror_check` riuscite (OPS-004, OPS-008). L'esito di M7 è annotato nella specifica 08 |
| F9 | C | In produzione, dopo la prima notte con il rilascio `v*`: l'ultima riga `full` o `diff` di `ops_backup_runs` | La riga della notte, con `ok` vero, durata e dimensione maggiori di 0 (OPS-003) |
| F10 | C | Stato finale | `TEST_DEPLOY_HOLD` non attivo; `backup-mirror.timer` attivo solo sul server di test; nessuna chiave temporanea di F4 o di M1 rimasta |
