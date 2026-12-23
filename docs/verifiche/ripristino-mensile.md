# Prova di ripristino mensile (OPS-004, con OPS-008, OPS-009 e OPS-005)

Ogni mese si ripristina l'ultimo backup di produzione su una VPS usa e getta, si confrontano i conteggi con la produzione e si distrugge la VPS (specifica 08, OPS-004 e §pgBackRest, «Prova di ripristino mensile»). Nella stessa giornata si controllano lo specchio dei backup (OPS-008), la copia fuori linea dei segreti (OPS-009) e, dal 31/12/2026, il testimone del ciclo di vita dei file (OPS-005).

La prima esecuzione è la prova di OPS-004 del compito OPS-T01b: il suo esito sta in `docs/verifiche/ops-t01b-esito.md`. Gli esiti delle prove successive si scrivono in `docs/verifiche/ripristino-mensile-AAAA-MM.md`, un file per mese, con una riga per passo. Questa lista è ferma dalla fase test di OPS-T01b: i comandi esatti stanno in `infra/README.md`, «PostgreSQL e backup», sottosezione «Prova di ripristino mensile (OPS-T01b)», e si possono correggere lì; i passi e gli esiti attesi di questa lista li cambia solo un compito.

Chi esegue:
- **U** = utente, dal suo terminale e dalle console dei fornitori: tutto ciò che riguarda la VPS usa e getta (Claude raggiunge solo `test` e `prod`), le chiavi della prova e il terminale delle chiavi. L'utente detta a Claude l'esito di ogni passo: una risposta o una schermata per passo, mai un «ok» per più passi.
- **C** = Claude: i comandi `ops:*` in produzione (`ssh prod`, ognuno confermato dall'utente) e i controlli dal server di test (`ssh test`).

Chiavi, password, token e `repo1-cipher-pass` non passano mai in chat, nelle schermate, in git né nei file del progetto. Sulla VPS i segreti stanno solo in memoria e in un file in `tmpfs`, che sparisce con la VPS. La VPS tratta per poco tempo dati personali reali: la procedura vale come trattamento (`infra/INCIDENTI.md` e registro dei trattamenti, quando ci sono; la prima prova, in OPS-T01b, viene prima di OPS-T11 e prima che ci siano negozi reali).

Se un esito non è quello atteso ci si ferma: Claude annota cosa ha visto, e il passo successivo si decide con l'utente. Fa eccezione il passo M14 (testimone), che ha un esito suo e non ferma la prova.

## Valori (non segreti)

| Cosa | Valore |
|---|---|
| Bucket dei backup di produzione | `foondaco-backup`, `fsn1.your-objectstorage.com`, regione `fsn1`, percorso `/pgbackrest`, stanza `main` |
| Chiave di sola lettura della prova | creata ogni volta nel progetto `lettura-backup-prod` con il nome `prova-ripristino-AAAAMMGG` (`infra/README.md`, «Archivi S3 (OPS-T03)») |
| Immagine PostgreSQL | `ghcr.io/jinoesfoo/gestionale-negozi-postgres:<POSTGRES_TAG della produzione>`: Claude legge il tag in `/srv/app/.env` della produzione |
| Le cinque tabelle | `shops`, `user`, `memberships`, `subscriptions`, `audit_log` |

## Passi

| # | Chi | Passo | Esito atteso |
|---|---|---|---|
| M1 | U | Nella console di Hetzner, progetto `lettura-backup-prod`, crea la chiave S3 `prova-ripristino-AAAAMMGG` e la salva nel gestore di password | La chiave compare nell'elenco del progetto. Nessun valore in chat |
| M2 | C | Legge in produzione `POSTGRES_TAG` di `/srv/app/.env` e l'ultimo backup con `pgbackrest info` (etichetta e ora di fine) | Il tag e l'etichetta del backup più recente, completo o differenziale, finito nelle ultime 26 ore. Claude li scrive nell'esito: sono il «backup usato» |
| M3 | U | Crea la VPS usa e getta in un data center dell'UE, installa Docker, crea l'utente `deploy` con il token GHCR di **sola lettura** ed esegue `docker login ghcr.io` come `deploy` | `Login Succeeded`. La VPS non ha file di ambiente dei server e nessuna variabile `PGBACKREST_*` |
| M4 | U | Scarica l'immagine del tag di M2 e prepara `pg1-path` sul volume vuoto (`mkdir`, `chown postgres:postgres`, `chmod 700` di `/var/lib/postgresql/18/docker`) | Il comando termina senza errori; la cartella esiste, vuota, con proprietario `postgres` e permessi `700` |
| M5 | U | Scrive a mano `pgbackrest.conf` in una cartella `tmpfs`, con la chiave di M1 e `repo1-cipher-pass` presa dal gestore di password | Il file esiste solo nella cartella `tmpfs` (`findmnt` la mostra come `tmpfs`). Nessun valore in chat |
| M6 | U | Ripristino: `pgbackrest restore --type=default --archive-mode=off` con l'entrypoint sostituito e `--config` sul file di M5 | Termina con `restore command end: completed successfully` |
| M7 | U | Legge la riga `restore_command` di `postgresql.auto.conf` nel volume ripristinato e la manda a Claude (contiene solo percorsi, non chiavi) | La riga contiene `--config=` con il percorso del file di M5. Se non lo contiene, si imposta a mano in `postgresql.auto.conf` (comando nel README) prima di M8, e Claude lo annota nella specifica 08 ([VERIFICA] sul `restore_command`; basta la prima volta) |
| M8 | U | Avvia PostgreSQL con l'entrypoint normale sullo stesso volume, con la cartella `tmpfs` montata, e aspetta la fine del recupero | `select pg_is_in_recovery()` risponde `f`; nel log c'è la fine del recupero (`archive recovery complete` e la promozione) |
| M9 | C | In produzione, lo stesso giorno: `node dist/cli.js ops:row-counts` (con `/srv/app/dc run --rm -T migrate`) | Esce con 0 e stampa l'ora e i cinque conteggi. Claude li scrive nell'esito |
| M10 | U | Sulla VPS, con `psql`: i cinque conteggi e la data dell'ultima riga di `audit_log` (`max(created_at)`) | Ogni conteggio è uguale a quello di M9, oppure diverso solo per righe create in produzione dopo il punto ripristinato (il backup di M2 più i WAL archiviati fino a M6). Claude scrive nell'esito i conteggi e la data dell'ultima riga di `audit_log` della VPS, che non è successiva a M6 |
| M11 | C | Dal server di test: `ssh -o ServerAliveInterval=30 test bash /srv/app/infra/scripts/check-mirror-sync.sh` (circa 5 minuti senza stampare niente: l'opzione tiene viva la connessione, nota di OPS-T01b del 14/12/2026) | Stampa `riuscito`: ogni file del bucket dei backup più vecchio di 26 ore c'è nello specchio, uguale (OPS-008; i file più recenti la copia notturna non li ha ancora portati, e li controlla il mese dopo). Con `fallito`, prima di M12 Claude guarda nel journal del server di test (`journalctl --user -t backup-mirror`) se l'ultima copia notturna è riuscita |
| M12 | C | In produzione: `ops:record-backup --kind mirror_check --ok --message "<data e esito di M11>"` (oppure `--failed`, se M11 ha stampato `fallito`) | Stampa `Registrato: mirror_check riuscito.` (o `fallito`) ed esce con 0 |
| M13 | U | Controlla che la copia fuori linea dei segreti sia aggiornata (OPS-009): la data della copia è successiva all'ultimo cambio di un segreto | Sì. Se no, prima di chiudere la prova si aggiorna la copia |
| M14 | U | Dal 31/12/2026: verifica del testimone del ciclo di vita dei file, con il blocco «Verifica» del passo 14 di `infra/README.md`, «Archivi S3 (OPS-T03)», in un terminale delle chiavi (08, OPS-005, «Testimone del ciclo di vita»). Prima di quella data il passo si salta, e si scrive «saltato: prima del 31/12/2026» | L'«Atteso» della specifica 08, OPS-005, «La verifica». Questo passo ha un esito suo: non entra nell'esito di M17 e non ferma la prova. Claude annota nella specifica 08 la prima verifica riuscita e ogni verifica non come attesa o non conclusiva |
| M15 | U | Con la chiave di M1, prova a scrivere un oggetto nel bucket dei backup di produzione (dalla VPS o dal terminale delle chiavi) | La scrittura è rifiutata (`AccessDenied`): la prova non può scrivere nell'archivio dei backup |
| M16 | U | Distrugge la VPS con il suo volume, poi cancella la chiave `prova-ripristino-AAAAMMGG` nella console di Hetzner e la toglie dal gestore di password | La console del fornitore non mostra più la VPS né il volume; la chiave non compare più nel progetto `lettura-backup-prod` |
| M17 | C | In produzione: `ops:record-restore-test --ok --note "<data, backup usato (M2), conteggi (M9 e M10), durata da M3 a M16, chi>"`, oppure `--failed` se un passo da M2 a M16 (tranne M14) non è come atteso | Stampa `Registrato: restore_test riuscito.` (o `fallito`) ed esce con 0 |
| M18 | U | Nel pannello di amministrazione di produzione, pagina Sistema (ADM-009) | La prova di ripristino e la verifica dello specchio di oggi compaiono con il loro esito |
