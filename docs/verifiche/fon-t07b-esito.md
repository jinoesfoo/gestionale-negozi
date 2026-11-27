# FON-T07b — Esito della lista di controllo

Lista: `docs/verifiche/fon-t07b.md`. Eseguita dal 26/11/2026. Gli esiti dei passi dell'utente sono scritti sotto sua dettatura.

## A. Fase test

| # | Esito |
|---|---|
| A1 | Come atteso (26/11/2026, fase test). `pnpm lint` verde, ESLint e Prettier, dopo che l'utente ha tolto dal suo terminale la cartella `.vitest/`: un rapporto JSON di Vitest lasciato nella radice da un autore della fase test, che Prettier segnalava. In fase test l'hook non lascia a Claude toglierla. |
| A2 | Come atteso (26/11/2026, fase test). `pnpm typecheck`: solo i due errori TS2307 di `tests/unit/server/ops/echo-headers.test.ts`, «Cannot find module '@/app/api/health/echo-headers/route'» e «Cannot find module '@/server/ops/echo-headers'». |
| A3 | Come atteso (26/11/2026, fase test). `pnpm test`: 47 file, 1851 test, 1850 passati. Fallivano solo:<br>- il file `tests/unit/server/ops/echo-headers.test.ts`, all'import: «Cannot find package '@/app/api/health/echo-headers/route'»;<br>- il test `06§Caddy` della riga `ENV KEEP_ALIVE_TIMEOUT=125000` in `tests/unit/infra/dockerfile.test.ts`: «expected [] to deeply equal [ '125000' ]».<br>Passavano i test di `check-env-app` e di `check-brevo-api`, e tutti i test che c'erano prima. |
| A4 | Come atteso (26/11/2026): `bash -n` su `infra/scripts/check-env-app.sh` e su `infra/scripts/check-brevo-api.sh`, nessuna uscita, codice 0. |
| A5 | Come atteso (26/11/2026): in `infra/env.example/migrate.env`, letto con Read, una riga `DATABASE_JOBS_URL` (riga 18) e una riga `ISOLATION_APP_DATABASE_URL` (riga 20). |
| A6 | Come atteso (26/11/2026): l'esito del [VERIFICA] di `check-brevo-api.sh` è nelle note del piano di FON-T07b (01), con la richiesta, gli esiti, le alternative scartate, le fonti, l'ipotesi sull'ordine dei controlli di Brevo e la prova di controllo E12. |

## B. Fase codice, in locale: l'immagine `bootstrap`

| # | Esito |
|---|---|
| B1 | Riuscito (26/11/2026): `pnpm lint` e `pnpm typecheck` verdi; `pnpm test` 47 file, 1864 test su 1864. |
| B2 | Commit S `32effe7886f3f7f932b306f2b775a76b15d386ea` (26/11/2026), sul ramo `fon-t07b`. |
| B3 | Riuscito (26/11/2026): dopo B2 `git status --short` mostra solo, con `??`, i file che la sandbox monta nella radice. |
| B4 | Riuscito (26/11/2026): `docker manifest inspect ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap` → `manifest unknown`, codice 1. |
| B5 | Riuscito (26/11/2026): `docker build --build-arg APP_VERSION=32effe7886f3f7f932b306f2b775a76b15d386ea -t ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap .`, codice 0. Nell'elenco delle route di `next build`: `ƒ /api/health`, `ƒ /api/health/echo-headers` e `ƒ /api/webhooks/email`, tutte dinamiche. Indice dell'immagine `sha256:e806dd51885cac6afdb7faa72ecbade47c8b26f1075dbe26272c0949664ac294`. |
| B6 | Riuscito (26/11/2026): label `org.opencontainers.image.source` = `https://github.com/jinoesfoo/gestionale-negozi`; nell'ambiente `NODE_ENV=production`, `KEEP_ALIVE_TIMEOUT=125000` e `APP_VERSION=32effe7886f3f7f932b306f2b775a76b15d386ea`. |
| B7 | Riuscito (26/11/2026): `docker push`, digest `sha256:e806dd51885cac6afdb7faa72ecbade47c8b26f1075dbe26272c0949664ac294`, annotato nella tabella delle pubblicazioni del README. Due strati sono arrivati dal pacchetto di PostgreSQL e uno da quello di Caddy («Mounted from …»). |

## C. Pacchetto su GitHub

| # | Esito |
|---|---|
| C1 | Riuscito (26/11/2026, schermata dell'utente): la pagina di `gestionale-negozi-app`, tag `bootstrap`, dice **Private**. |
| C2 | Riuscito (26/11/2026, stessa schermata): il pacchetto è collegato a `gestionale-negozi`. La pagina sta sotto il repository, nei dettagli c'è `gestionale-negozi` e compare «Add a Readme to the linked repository». |
| C3 | Riuscito (26/11/2026, schermata dell'utente): in «Manage Actions access» c'è `gestionale-negozi` con il ruolo **Write**. |

## D. Prima dei server

| # | Server di test | Produzione |
|---|---|---|
| D1 | Fatto (26/11/2026, l'utente risponde «sì»): nota `app.env e worker.env · test` con le cinque righe intere | Fatto (26/11/2026, l'utente risponde «fatto»): nota `app.env e worker.env · prod` con le cinque righe, da un'esecuzione del comando diversa da quella del server di test, anche nella copia sigillata |
| D2 | Riuscito (27/11/2026). Le due sandbox dei server non esistevano ancora: l'utente le ha create nell'account Stripe `foondaco`, `server-test` e `server-prod`, senza copiare le impostazioni dell'account reale (schermata del menu «Switch sandbox» con le due sandbox), e ha salvato le chiavi nelle voci `Stripe · server-test · sk_test` e `Stripe · server-prod · sk_test`. Con `read -rs` e `curl -K -`: `acct_1UgLV7PSPPQPeftn`, lo stesso id che il Dashboard mostra per la sandbox `server-test` | Riuscito (27/11/2026): `acct_1UgLVXAEUZRXDGkz`, lo stesso id che il Dashboard mostra per la sandbox `server-prod` |
| D3 | I due id sono diversi fra loro, e diversi da quello dell'account reale: ogni server ha la sua sandbox | (vedi a sinistra) |
| D4 | Fatto (26/11/2026). Schermata della creazione: accesso «Restricted», «Transactional email» al livello All, le altre risorse a None, scadenza «1 year (Nov 26, 2027)». Schermata dell'elenco: `server-test`, «Restricted · 1 scope», Active, scade il 26/11/2027. L'utente conferma che la chiave è nella voce `Brevo · API · server-test`. Livello delle email transazionali: All | Fatto (26/11/2026). Schermata dell'elenco: `server-prod`, «Restricted · 1 scope», Active, scade il 26/11/2027, creata con le stesse scelte di `server-test`. L'utente conferma che la chiave è nella voce `Brevo · API · server-prod` (27/11/2026). Livello delle email transazionali: All |
| D5 | Riuscito (27/11/2026, schermata dell'utente della pagina «Security» → «Authorised IPs»). Il blocco degli IP non autorizzati è attivo per le chiavi API («API keys · Activated»; per le chiavi SMTP è spento, e il worker non le usa). Autorizzati, con il metodo «Manual» e la data del 27/11/2026: `91.108.122.251` e `2a02:4780:c:f90c::1` (Hostinger). Gli indirizzi del server di test non ci sono. C'è anche un terzo indirizzo, che non è di un server: quello di joo, autorizzato in FON-T10, che qui non si scrive | (stessa pagina, vedi a sinistra) |
| D6 | Fatto (27/11/2026, schermate dell'utente della configurazione `gestionale-base` della VPS `srv2155002`). Il pannello offre come protocolli UDP, TCP, ICMP, ICMPv6 e GRE. **Trovata una regola in più rispetto a FON-T07a** (esito F1 del 14/11/2026): «Accept · TCP · Any · Any», che accettava ogni porta TCP. La data di ultimo aggiornamento della configurazione era il 14/11/2026. L'utente l'ha tolta. Dopo «Sincronizza», le regole in ingresso: Accept TCP 22, Accept TCP 80, Accept TCP 443, Accept ICMPv6 (porta e fonte Any), poi Drop Any, la regola fissa di Hostinger, sempre in fondo («per impostazione predefinita il firewall ignora tutto il traffico in entrata»). ICMP in IPv4 resta scartato | Fatto (27/11/2026, schermata dell'utente della VPS `srv1874119`): la configurazione `gestionale-base` è condivisa fra le due VPS e ha le stesse cinque regole, senza «Accept · TCP · Any» |
| D7 | Riuscito (27/11/2026, dalla produzione, dopo la sincronizzazione delle due VPS): `ping -4 -c 3 -W 2 145.14.158.72` → `3 packets transmitted, 0 received, 100% packet loss`: il firewall di Hostinger è acceso | Riuscito (27/11/2026, dal server di test): `ping -4 -c 3 -W 2 91.108.122.251` → `100% packet loss` |
| D8 | Riuscito (27/11/2026): `ping -6 -c 3 -W 2 2a02:4780:d:8458::1` → `3 received, 0% packet loss`: la regola ICMPv6 lascia passare ICMPv6 | Riuscito (27/11/2026): `ping -6 -c 3 -W 2 2a02:4780:c:f90c::1` → `3 received, 0% packet loss` |
| D9 | Riuscito (27/11/2026): `nc -z -v -w 5` sulla porta 22 → `succeeded!` con `145.14.158.72` e con `2a02:4780:d:8458::1` | Riuscito (27/11/2026): `succeeded!` con `91.108.122.251` e con `2a02:4780:c:f90c::1` |

## E. Avvio su ciascun server

| # | Server di test | Produzione |
|---|---|---|
| E1 | Riuscito (27/11/2026). Esportazione di S con `git archive 32effe7886f3f7f932b306f2b775a76b15d386ea infra`, estratta in una cartella nuova dello scratchpad (`infra-32effe7`). Anteprima prima della copia: cambiano il README e i permessi di quattro file (`pgbackrest-init`, `pgbackrest-summary`, `backup.sh`, `check-pgbackrest-repo.sh`: le copie di OPS-T01a venivano dalla cartella di lavoro), arrivano `check-env-app.sh` e `check-brevo-api.sh`, nessun file da togliere. Dopo `rsync -rlpt --delete`, il controllo `rsync -rlpcn --delete --itemize-changes` non stampa nulla | da annotare |
| E2 | Riuscito (27/11/2026): `systemctl --user stop backup-full.timer backup-diff.timer`, poi `is-active` → `inactive` due volte (codice 3) | da annotare |
| E3 | Riuscito (27/11/2026): `docker pull` dell'immagine `bootstrap`, `Digest: sha256:e806dd51885cac6afdb7faa72ecbade47c8b26f1075dbe26272c0949664ac294`, lo stesso di B7 | da annotare |
| E4 | Riuscito (27/11/2026): `docker pull` di `gestionale-negozi-caddy:2.11.9-2`, `Digest: sha256:49f16de0dda82b10c3a9af19c0efa50e16053b6a20a018f3c81b68c820e46ec7` («Image is up to date») | da annotare |
| E5 | Riuscito (27/11/2026): `docker run --rm … caddy list-modules --versions --skip-standard` → `dns.providers.cloudflare v0.2.4`, `Non-standard modules: 1` | da annotare |
| E6 | Riuscito (27/11/2026): delle righe finte, `riga normale` esce uguale e le altre quattro escono come `[riga nascosta dal filtro del token]`; il secondo comando risponde `esito-diverso-da-zero` | da annotare |
| E7 | Riuscito (27/11/2026, dalla produzione). Radice: `subject=CN=foondaco.it`, `issuer=C=US, O=Let's Encrypt, CN=YE1`, dal 24/11/2026 14:53:37 al 22/02/2027 14:53:36 GMT, impronta `D2:26:D9:46:DE:C7:12:9D:F0:93:55:FC:75:3C:B2:EF:80:85:61:48:94:C1:9A:BD:51:CF:3D:55:5C:82:20:EF`. Jolly (`app.foondaco.it`): `subject=CN=*.foondaco.it`, `issuer=C=US, O=Let's Encrypt, CN=YE2`, dal 24/11/2026 14:53:36 al 22/02/2027 14:53:35 GMT, impronta `DB:38:21:61:8A:50:9C:13:8F:98:7B:50:DB:F5:0E:DA:E6:97:AF:17:12:30:09:66:98:76:3F:0D:A2:4C:52:C7`. Nessun «STAGING» | da annotare |
| E8 | Fatto (27/11/2026). Primo tentativo: 22 righe invece di 20. Con due controlli che mostrano solo i nomi (`grep -oE '^[A-Z][A-Z0-9_]*=' … \| sort \| uniq -c`, e il conteggio delle righe che non cominciano con un nome) e la forma delle righe (lettere, cifre, `+` e `/` sostituiti da `x`): mancavano le cinque righe di D1, e c'erano 7 righe di soli valori (tre di 64 caratteri, quattro di 44 con `=` in fondo). L'utente aveva incollato i soli valori, non le righe intere. Il file non è stato messo al suo posto. Secondo tentativo con un comando che scrive il nome e accetta sia la riga intera sia il solo valore (`read -rs V && printf 'NOME=%s\n' "${V#NOME=}"`): `deploy 600`, 20 righe, i venti nomi una volta ciascuno, nessuna riga senza nome; poi `mv`. In E11 la riga di `S3_SECRET_ACCESS_KEY` è stata riscritta (vedi E11) | da annotare |
| E9 | Fatto (27/11/2026), con lo stesso comando per le righe di D1: `deploy 600`, 21 righe, i ventuno nomi una volta ciascuno, nessuna riga senza nome; poi `mv` | da annotare |
| E10 | Fatto (27/11/2026): `deploy 600`, 14 righe, i quattordici nomi una volta ciascuno, nessuna riga senza nome; poi `mv`. `ls -l /srv/app/env/`: `app.env`, `worker.env` e `migrate.env` non più vuoti, nessuna copia `.nuovo` | da annotare |
| E11 | Riuscito (27/11/2026) al terzo giro. I primi due: `fallito: worker.env S3_SECRET_ACCESS_KEY: diversa da app.env`, `fallito: migrate.env S3_SECRET_ACCESS_KEY: diversa da app.env`, `fallito: 2 problemi`, anche dopo aver riscritto la riga di `app.env`. La Secret key sta in una nota del gestore di password, e il doppio clic la tagliava in punti diversi. L'utente ha riscritto la riga nei tre file con la riga intera della nota, presa con un triplo clic, e un comando che toglie l'etichetta (`printf 'S3_SECRET_ACCESS_KEY=%s\n' "${V#*: }"`): lunghezza del valore 40 nei tre file (`awk … length($0) - 21`). Poi: `riuscito: app.env, worker.env e migrate.env controllati; migrate.env supera lo schema del CLI`, codice 0, nessun valore nell'uscita | da annotare |
| E12 | Riuscito (27/11/2026), prova di controllo del [VERIFICA]: con gli indirizzi del server di test non autorizzati, `fallito: Brevo rifiuta l'IP di questo server (401): aggiungere l'IPv4 e l'IPv6 del server in «Security» → «Authorised IPs»`, codice 1. L'ipotesi del [VERIFICA] regge: Brevo controlla l'IP prima del corpo della richiesta. E siccome in FON-T10 il 403 del permesso è arrivato prima del 401 dell'IP, la chiave ha anche il permesso di inviare | — (solo sul server di test) |
| E13 | Fatto (27/11/2026, schermata dell'utente): in «Authorised IPs» ci sono i quattro indirizzi dei server: `91.108.122.251` e `2a02:4780:c:f90c::1` (Manual, 10:46), `145.14.158.72` («Automatic», 11:52, subito dopo E12) e `2a02:4780:d:8458::1` (Manual, 11:53). Il blocco degli IP non autorizzati resta attivo per le chiavi API. Nell'elenco c'è anche l'indirizzo di joo, che qui non si scrive | — (solo sul server di test) |
| E14 | Riuscito (27/11/2026): `riuscito: Brevo accetta la chiave di worker.env da questo server (IP autorizzato, permesso delle email transazionali)`, codice 0 | da annotare |
| E15 | — (solo in produzione) | da annotare |
| E16 | Riuscito (27/11/2026): l'utente risponde «coincide», senza schermata: la destinazione di `dmarc@foondaco.com` in Email Routing è la casella di `ADMIN_ALERT_EMAIL` dei tre file | da annotare |
| E17 | Fatto (27/11/2026): l'utente risponde «fatto», copia sigillata aggiornata | da annotare |
| E18 | Riuscito (27/11/2026): `/srv/app/dc up -d --wait postgres` attraverso il filtro, `Container app-postgres-1 Healthy`, codice 0 | da annotare |
| E19 | Riuscito (27/11/2026), con conteggi in più al posto della lettura del log. Primi conteggi: `PostgreSQL init process complete` 1, righe nascoste dal filtro 0, righe con `ERROR` o `FATAL` 9 (diverso da 0). Le righe di errore di pgBackRest hanno la forma `ERROR: [codice]: …`, senza la parola `archive-push`, quindi Claude le ha classificate con altri conteggi, sempre sul server e senza leggerle. Righe `ERROR: [n]` 12 (il log cresceva a ogni tentativo), righe `archive command failed` 12, righe di errore di altra forma 0. Sono solo errori dell'archiviazione dei WAL prima della stanza, il caso che la riga ammette: l'utente non ha dovuto leggere il log | da annotare |
| E20 | Riuscito (27/11/2026): quattro righe, `app_jobs`, `app_owner`, `app_user`, `app_worker`; `rolbypassrls` `t` solo per `app_owner`; `rolsuper` e `rolcreatedb` `f` per tutti | da annotare |
| E21 | Riuscito (27/11/2026): `Migrazioni applicate.`, codice 0 | da annotare |
| E22 | Riuscito (27/11/2026): `select count(*) from drizzle.__drizzle_migrations` → 9; nel commit S `drizzle/meta/_journal.json` ha 9 voci | da annotare |
| E23 | Riuscito (27/11/2026), codice 0: `pgbackrest-init: info: stanza 1`, `pgbackrest-init: stanza-create` (`stanza-create command end: completed successfully`), `pgbackrest-init: check` (`WAL segment 000000010000000000000002 successfully archived …`, `check command end: completed successfully`), `pgbackrest-init: file indicatore scritto`. `<redacted>` al posto di `repo1-cipher-pass`, `repo1-s3-key` e `repo1-s3-key-secret`; bucket `foondaco-backup-test` | da annotare |
| E24 | Riuscito (27/11/2026): `/var/lib/postgresql/.pgbackrest-stanza-ok`, 76 byte, di `postgres` | da annotare |
| E25 | Riuscito (27/11/2026): `archived_count` 2, `last_archived_wal` `000000010000000000000002`, `failed_count` 12 = **N0** (i tentativi falliti prima della stanza) | da annotare |
| E26 | Riuscito (27/11/2026): `/srv/app/dc up -d app worker` attraverso il filtro, codice 0. Compose ha creato ed eseguito `app-pgbackrest-init-1` (`Exited`), poi ha avviato `app-app-1` e `app-worker-1` | da annotare |
| E27 | Riuscito (27/11/2026): log di `pgbackrest-init` → solo `pgbackrest-init: file indicatore presente: nessuna chiamata al bucket` | da annotare |
| E28 | Riuscito (27/11/2026): prima lettura `app` e `worker` «Up 12 seconds»; dopo `ssh test sleep 40`, «Up About a minute». Mai «Restarting». `postgres` «Up (healthy)», `caddy` ancora `2.11.9-1` | da annotare |
| E29 | Riuscito (27/11/2026): una sola riga, `Worker avviato (versione 32effe7886f3f7f932b306f2b775a76b15d386ea).`, nessun errore | da annotare |
| E30 | Riuscito (27/11/2026), dall'interno del container `app`: `200`, corpo `{"status":"ok","version":"32effe7886f3f7f932b306f2b775a76b15d386ea","db":"ok","placeholders":true}` | da annotare |
| E31 | Riuscito (27/11/2026), stessa risposta: intestazione `keep-alive` `timeout=125` | da annotare |
| E32 | Riuscito (27/11/2026): `sha256sum /srv/app/.env` → `8a2d6107735a3ace05a65c19438bffb9185ece5c0cd93050562a853237c38889` | da annotare |
| E33 | Riuscito (27/11/2026): `/srv/app/.env` riscritto con `CADDY_TAG=2.11.9-2`, `APP_TAG=bootstrap`, `POSTGRES_TAG=18.7-1`; `sha256sum` → `19fe598dd1bc970635755ab5a22db42ab741991ee041a4be4e548dfe6fd63dd1`; `stat` → `deploy 664 regular file` | da annotare |
| E34 | Riuscito (27/11/2026): `/srv/app/dc up -d` attraverso il filtro, codice 0, nessuna riga nascosta. `app-caddy-1 Recreate`; `app`, `worker` e `postgres` `Running`; `pgbackrest-init` ripartito e finito (`Exited`) | da annotare |
| E35 | Riuscito (27/11/2026): `caddy` con `ghcr.io/jinoesfoo/gestionale-negozi-caddy:2.11.9-2`, «Up 9 seconds»; `app` e `worker` «Up 2 minutes», `postgres` «Up 4 minutes (healthy)»: non ricreati | da annotare |
| E36 | Riuscito (27/11/2026): nel log del container ricreato nessuna voce «obtaining certificate» né «certificate obtained successfully»; `"server running","name":"srv0","protocols":["h1","h2"]`; solo gli avvisi attesi «HTTP/2 skipped because it requires TLS» e «HTTP/3 skipped because it requires TLS» della porta 80; nessuna voce `"level":"error"`, nessuna riga nascosta dal filtro. Gestione automatica dei certificati per `*.foondaco.it` e `foondaco.it` | da annotare |

## F. Prove dall'altro server

Per il server di test, dalla produzione: i comandi di una stessa riga, o di righe vicine, sono raggruppati in un solo comando remoto, così l'utente conferma quattro comandi invece di venti. Sono solo letture verso il server di test.

| # | Server di test | Produzione |
|---|---|---|
| F1 | Riuscito (27/11/2026): radice `D2:26:D9:46:DE:C7:12:9D:F0:93:55:FC:75:3C:B2:EF:80:85:61:48:94:C1:9A:BD:51:CF:3D:55:5C:82:20:EF`, jolly `DB:38:21:61:8A:50:9C:13:8F:98:7B:50:DB:F5:0E:DA:E6:97:AF:17:12:30:09:66:98:76:3F:0D:A2:4C:52:C7`, con le stesse date di E7: nessun certificato nuovo | da annotare |
| F2 | Riuscito (27/11/2026): `-4` → `{"status":"ok","version":"32effe7886f3f7f932b306f2b775a76b15d386ea","db":"ok","placeholders":true}`, `200` | da annotare |
| F3 | Riuscito (27/11/2026): `-6` → stesso corpo, `200` | da annotare |
| F4 | Riuscito (27/11/2026): `HTTP/2 200` con `-4` e con `-6`; intestazioni `cache-control`, `content-type`, `date`, `strict-transport-security`, `vary`, `via: 1.1 Caddy`; nessuna `alt-svc` | da annotare |
| F5 | Riuscito (27/11/2026): `strict-transport-security: max-age=31536000; includeSubDomains`, senza `preload`, su `foondaco.it`, `app.foondaco.it` e `prova-fon-t07b.foondaco.it` | da annotare |
| F6 | Riuscito (27/11/2026): `HTTP/1.1 308 Permanent Redirect`, `Location: https://foondaco.it/`, con `-4` e con `-6` | da annotare |
| F7 | Riuscito (27/11/2026): `GET /api/webhooks/email` → `403` sulla radice e su `www`, con `-4` e con `-6` (risponde Caddy) | da annotare |
| F8 | Riuscito (27/11/2026): `GET /api/webhooks/email` su `app.foondaco.it` → `405`, con `-4` e con `-6` (risponde l'app: fino a NEG-T04 sui sottodomini protegge solo il token) | da annotare |
| F9 | Riuscito (27/11/2026): nelle tre richieste le righe `>` mostrano gli header mandati (nella terza due righe `x-forwarded-for`, `203.0.113.7` e `198.51.100.9`); risposte `HTTP/2 200` con `cache-control: no-store` | — (solo sul server di test) |
| F10 | Riuscito (27/11/2026): `-4` → `{"x-middleware-subrequest":null,"x-shop-id":null,"x-nonce":null,…}` | — |
| F11 | Riuscito (27/11/2026): `"x-forwarded-for":"91.108.122.251"` nella prima e nella terza richiesta | — |
| F12 | Riuscito (27/11/2026): `-6` → i tre header interni `null` | — |
| F13 | Riuscito (27/11/2026): `"x-forwarded-for":"2a02:4780:c:f90c::1"` | — |
| F14 | Riuscito (27/11/2026): nel log di `app`, `91.108.122.251` 0 volte e `2a02:4780:c:f90c::1` 0 volte | — |
| F15 | — (solo in produzione) | da annotare |

## G. Backup, OPS-001, `pgbackrest-init` e timer

| # | Server di test | Produzione |
|---|---|---|
| G1 | Riuscito (27/11/2026): `systemctl --user start backup@full.service` termina con 0 alla fine del backup | da annotare |
| G2 | Riuscito (27/11/2026): nel journal la sola corsa di G1, dalle 11:03:54 alle 11:07:16 UTC, con `backup.sh: avviso: ops:record-backup non ancora disponibile (codice 64): registrazione saltata` e `backup.sh: backup full riuscito (20261127-110355F): 4265536 byte nel repository, 201 s`. pgBackRest: `full backup size = 31.6MB, file total = 1363`, `backup command end: completed successfully`, `expire command end: completed successfully`. Nessun `ChecksumError`; `<redacted>` al posto delle chiavi e della password di cifratura | da annotare |
| G3 | Riuscito (27/11/2026): `stanza 0`, `backup 20261127-110355F full 4265536` | da annotare |
| G4 | Riuscito (27/11/2026): `riuscito: bucket raggiungibile, stanza con backup (codice 0)` | da annotare |
| G5 | Riuscito (27/11/2026), OPS-001, database `postgres`: `CREATE TABLE`, `INSERT 0 1` | — (solo sul server di test) |
| G6 | Riuscito (27/11/2026): W = `00000001000000000000000B`, alle 11:07:50 UTC | — |
| G7 | Riuscito (27/11/2026), dopo `ssh test sleep 70`: `last_archived_wal` `00000001000000000000000B`, `last_archived_time` 11:08:13 UTC, 23 secondi dopo l'inserimento | — |
| G8 | Riuscito (27/11/2026): `pgbackrest info` → `status: ok`, `wal archive min/max (18): 000000010000000000000001/00000001000000000000000C`: W è nell'archivio. Backup `20261127-110355F`, `database size: 31.6MB`, `backup set size: 4.1MB` | — |
| G9 | Riuscito (27/11/2026): `failed_count` 12 = N0 | — |
| G10 | Riuscito (27/11/2026): `DROP TABLE` | — |
| G11 | Riuscito (27/11/2026): `pgbackrest-init: file indicatore presente: nessuna chiamata al bucket`, codice 0, in pochi secondi (prima solo le righe di Compose sul container di `postgres` e su quello usa e getta) | — |
| G12 | Riuscito (27/11/2026): file indicatore tolto; `ls -l` → `No such file or directory` | — |
| G13 | Riuscito (27/11/2026), codice 0: `pgbackrest-init: info: stanza 0`, `pgbackrest-init: check` (`WAL segment 00000001000000000000000D successfully archived …`, `check command end: completed successfully`), `pgbackrest-init: file indicatore scritto`; nessuna riga `stanza-create` | — |
| G14 | Riuscito (27/11/2026): il file indicatore c'è di nuovo (76 byte, 11:09) | — |
| G15 | Riuscito (27/11/2026): `enable --now` dei due timer; `is-enabled` → `enabled` due volte; `is-active` → `active` due volte | da annotare |
| G16 | Riuscito (27/11/2026): prossimo differenziale sabato 28/11/2026 alle 02:30 UTC, prossimo completo domenica 29/11/2026 alle 02:30 UTC (le 3:30 di Roma). L'ultima corsa del differenziale, alle 02:30 UTC del 27/11, è di prima di E2, con PostgreSQL ancora fermo | da annotare |
