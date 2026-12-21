# FON-T07b — Lista di controllo: primo avvio completo sui due server

Questa lista resta ferma dopo la fase test; gli esiti si scrivono in `docs/verifiche/fon-t07b-esito.md`. Le parti automatiche sono i test unitari, che girano con `pnpm test`, senza Docker né rete:
- `tests/unit/server/ops/echo-headers.test.ts`: l'endpoint di prova `GET /api/health/echo-headers` (02§Instradamento, 06§Caddy, 06§DNS);
- `tests/unit/infra/dockerfile.test.ts`: la riga `ENV KEEP_ALIVE_TIMEOUT=125000` nella fase finale del `Dockerfile` (06§Caddy);
- `tests/unit/infra/check-env-app.test.ts` e `tests/unit/infra/check-brevo-api.test.ts`: i due script di controllo nuovi, `infra/scripts/check-env-app.sh` e `infra/scripts/check-brevo-api.sh`, provati con file finti creati durante la prova.

Il resto si fa a mano, su yoo e sui due server, con le righe qui sotto. I comandi esatti stanno in `infra/README.md`, nelle tre parti di FON-T07b: la sottosezione FON-T07b di «Caddy e certificati», la sottosezione FON-T07b di «File di ambiente dei server» e la sezione «Primo avvio completo (FON-T07b)». I comandi si possono correggere durante la fase codice; i controlli e gli esiti attesi no.

Fino a FON-T07b sui due server gira solo Caddy, con la revisione di avvio `2.11.9-1`; PostgreSQL è fermo e i timer dei backup sono attivi (DOM-T02, OPS-T01a).

Chi esegue:
- **C** = Claude: Docker in locale su yoo, un comando per riga; sui server con `ssh test` e `ssh prod`, come `deploy`. Ogni comando verso `prod` lo conferma l'utente, uno alla volta, anche quando serve a provare il server di test.
- **U** = utente: dal suo terminale (per i file di `/srv/app/env/` con `test-admin` o `prod-admin`, poi `sudo -iu deploy`) e dai pannelli di GitHub, Stripe, Brevo, Cloudflare e Hostinger. L'utente detta a Claude l'esito: una risposta o una schermata per riga, mai un «ok» per più righe.

Quando una riga vale per ciascun server, nell'esito ha una colonna per il server di test e una per la produzione.

Ordine: A e B; poi C (solo alla prima pubblicazione) e D; poi E, F e G per intero sul server di test; poi E, F e G per intero in produzione, con H subito dopo E36; infine I e J.

**Regole per ogni riga.**
- Token, chiavi e password non passano mai in chat, nelle schermate, in git né nei file del progetto. Sui server i controlli dei file di ambiente rispondono con numeri o con «riuscito» e «fallito», mai con i valori; le altre righe mostrano solo valori che non sono segreti (impronte, nomi di ruoli e di segmenti, indirizzi IP dei server).
- **Filtro del token** (`infra/README.md`, «Caddy e certificati», DOM-T02, «Filtro del token»). Su ciascun server, dal passo 2 al passo 8 (righe da E3 a E36), Claude lancia ogni comando `/srv/app/dc` (`up`, `run`, `exec`, `logs`, `ps`) attraverso il filtro, anche quando il comando sta dentro uno script di controllo: allora passa dal filtro l'uscita dello script. Il filtro gira sul server, dopo `2>&1`, e il comando comincia con `set -o pipefail;`. Se una riga esce sostituita dal filtro ci si ferma: vale «Token esposto» (`infra/README.md`, «DNS ed email», punto 2). Dopo E36 su quel server il filtro non serve più.
- Un'attesa è un comando a parte (per esempio `ssh test sleep 40`), mai dentro un altro comando.
- Non si lavora sui server all'ora dei timer dei backup (le 3:30 di Roma) né durante la manutenzione di Object Storage di Hetzner del 02/12/2026, dalle 12 alle 24 ora italiana (`infra/README.md`, «Archivi S3 (OPS-T03)»).
- Se un esito non è quello atteso ci si ferma: Claude annota nell'esito cosa ha visto, e il passo successivo si decide con l'utente.

Valori (non segreti; `infra/README.md`, «Accessi e server», «DNS ed email (DOM-T01)», «Archivi S3 (OPS-T03)» e «Caddy e certificati»):

| Server | Indirizzo IPv4 | Indirizzo IPv6 | Dominio | Prove «dall'altro server» lanciate da |
|---|---|---|---|---|
| test | `145.14.158.72` | `2a02:4780:d:8458::1` | `foondaco.it` | `prod` |
| produzione | `91.108.122.251` | `2a02:4780:c:f90c::1` | `foondaco.com` | `test` |

| Server | `APP_ENV` | Bucket dei file (`S3_BUCKET`) | Chiave S3 dei file (voce del gestore di password) | Mittente (`EMAIL_FROM`) | Sandbox Stripe | Certificati in uso (validità) |
|---|---|---|---|---|---|---|
| test | `test` | `foondaco-file-test` | `Hetzner S3 · file-test · file-test` | `noreply@foondaco.it` | quella del server di test | dal 24/11/2026 al 22/02/2027 |
| produzione | `prod` | `foondaco-file` | `Hetzner S3 · file-prod · file-prod` | `noreply@foondaco.com` | quella di produzione | dal 25/11/2026 al 23/02/2027 |

`check-env-app.sh` accetta per ciascun server solo i valori della tabella: il suo `APP_ENV`, il suo dominio in `PUBLIC_BASE_DOMAIN`, il suo bucket dei file ed `EMAIL_FROM` esattamente `noreply@` seguito dal suo dominio.

Endpoint e regione dei file: `https://fsn1.your-objectstorage.com`, `fsn1`. Immagini già pubblicate: `ghcr.io/jinoesfoo/gestionale-negozi-caddy:2.11.9-2`, con il digest `sha256:49f16de0dda82b10c3a9af19c0efa50e16053b6a20a018f3c81b68c820e46ec7`, e `ghcr.io/jinoesfoo/gestionale-negozi-postgres:18.7-1`, già scaricata sui due server (OPS-T01a). Nelle righe, `<dominio>` è `foondaco.it` per il server di test e `foondaco.com` per la produzione.

**S** è il commit del ramo `fon-t07b` da cui si costruisce l'immagine `ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap` (B2), scritto per intero, 40 caratteri. È l'`APP_VERSION` dell'immagine, quindi la `version` di `/api/health` e la versione scritta nella riga «Worker avviato», ed è il commit da cui si copia `infra/` sui server, attraverso un'esportazione di S (E1). Dopo lo «Squash and merge» S non sta su `main`: la tabella delle pubblicazioni del README tiene la corrispondenza fra data, commit e digest.

Il tag `bootstrap` si può ripubblicare solo dentro FON-T07b, prima dell'unione; dopo l'unione mai più, perché da FON-T08 i tag sono i commit. A ogni ripubblicazione S diventa il commit nuovo: si rifanno le righe da B1 a B7 (B4 escluso: il tag c'è già) e, su ogni server già avviato:
- E1, con un'esportazione nuova del commit nuovo, in una cartella nuova: la copia e il controllo con `rsync` partono sempre dall'esportazione, mai dalla cartella di lavoro, dove dopo B7 il README è già cambiato;
- E3;
- E11 ed E14, solo se il commit nuovo cambia `infra/scripts/check-env-app.sh`, `infra/scripts/check-brevo-api.sh`, `infra/env.example/` o `src/config/env.ts` (E12 ed E13 no: la prova di controllo si fa una volta sola);
- E21 ed E22, solo se il commit nuovo porta migrazioni nuove;
- E26, che ricrea `app` e `worker` con l'immagine nuova, e le righe da E28 a E31.

Dove Caddy è già ripartito (E36) si rifanno anche F2 e F3; sul server di test le righe da F9 a F14, in produzione F15.

## A. Fase test

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| A1 | C | `pnpm lint` | Verde (ESLint e Prettier) |
| A2 | C | `pnpm typecheck` | Nessun errore, tranne quelli di modulo mancante («Cannot find module») per i file che scrive la fase codice: `src/server/ops/echo-headers.ts` e `src/app/api/health/echo-headers/route.ts` |
| A3 | C | `pnpm test`, con i test nuovi | Falliscono solo i test che aspettano la fase codice, e per il motivo giusto: in `tests/unit/server/ops/echo-headers.test.ts` il modulo che manca; in `tests/unit/infra/dockerfile.test.ts` il test `06§Caddy` della riga `ENV KEEP_ALIVE_TIMEOUT=125000`, che il `Dockerfile` non ha ancora. Passano i test di `check-env-app` e di `check-brevo-api` (i due script si scrivono in fase test, insieme ai loro test) e tutti i test che c'erano prima |
| A4 | C | `bash -n` su `infra/scripts/check-env-app.sh` e su `infra/scripts/check-brevo-api.sh` | Nessuna uscita, codice 0 per tutti e due |
| A5 | C | `infra/env.example/migrate.env`, letto con Read (i comandi della shell non possono nominare i file `*.env`) | Ci sono le righe di `DATABASE_JOBS_URL` e di `ISOLATION_APP_DATABASE_URL`, una ciascuna: è la parte della prova dei nomi che riguarda l'esempio |
| A6 | C | Esito del [VERIFICA] di `check-brevo-api.sh` sulla documentazione di Brevo, nelle note del piano di FON-T07b (01) | La nota dice quale richiesta fa lo script (`POST https://api.brevo.com/v3/smtp/email` con il corpo `{}`), perché non invia email e come le risposte di Brevo distinguono chiave accettata (400 `missing_parameter`), IP non autorizzato (401 con l'IP nel messaggio), chiave non valida (ogni altro 401) e permesso mancante (403 `permission_denied`), con le fonti e la data della lettura. Dice anche l'ipotesi che Brevo non documenta, cioè che chiave, IP e permesso si controllano prima del corpo, e come la si prova: una volta, sul server di test, con la prova di controllo E12, prima che i suoi indirizzi siano autorizzati. Se lì lo script dice «riuscito», lo script non vale e ci si ferma |

## B. Fase codice, in locale: l'immagine `bootstrap` (C)

| # | Controllo | Esito atteso |
|---|---|---|
| B1 | `pnpm lint`, `pnpm typecheck` e `pnpm test` | Tutti verdi, compresi i test nuovi di FON-T07b |
| B2 | Commit sul ramo `fon-t07b` del codice, dei controlli e delle parti del README che servono all'utente (pacchetto, segreti, chiavi, file di ambiente, webhook, `nmap`) | Commit S annotato per intero (40 caratteri) |
| B3 | `git status --short`, subito dopo B2 | Nessun file del repository modificato o nuovo. Nella sandbox possono comparire solo, con `??`, i file che la sandbox stessa monta nella radice (`.bashrc`, `.mcp.json`, `CLAUDE.local.md` e simili): nel repository non ci sono, fuori dalla sandbox non esistono e `.dockerignore` li esclude comunque |
| B4 | Solo alla prima pubblicazione: `docker manifest inspect ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap` | Fallisce senza mostrare un manifest (`manifest unknown`): il tag non esiste ancora |
| B5 | `docker build --build-arg APP_VERSION=S -t ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap .`, dalla cartella del progetto ferma a S | Riuscita, senza errori |
| B6 | `docker image inspect --format '{{json .Config.Labels}} {{json .Config.Env}}' ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap` | Label `org.opencontainers.image.source` uguale a `https://github.com/jinoesfoo/gestionale-negozi`. Nell'ambiente `APP_VERSION=S`, `KEEP_ALIVE_TIMEOUT=125000` e `NODE_ENV=production` |
| B7 | `docker push ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap` | Riuscito. Il digest dell'ultima riga è annotato, con la data e S, nella tabella delle pubblicazioni del README («Primo avvio completo (FON-T07b)») |

## C. Pacchetto su GitHub (U, account `jinoesfoo`; una schermata per riga; solo alla prima pubblicazione)

| # | Controllo | Esito atteso |
|---|---|---|
| C1 | Pagina del pacchetto `gestionale-negozi-app` | **Private** |
| C2 | Collegamento al repository (con «Connect Repository», se compare) | Collegato a `gestionale-negozi` |
| C3 | «Package settings» → «Manage Actions access» | `gestionale-negozi` con il ruolo **Write**, cambiato a mano da **Read**, il ruolo che GitHub mette da sé |

## D. Prima dei server (U, tranne D7–D9)

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| D1 | U | Per ciascun server, i segreti nuovi, stampati da un solo comando nel terminale di yoo, già come righe `NOME=valore` | Una nota del gestore di password per quel server, con cinque righe: `BETTER_AUTH_SECRET`, `EMAIL_WEBHOOK_TOKEN` e `HEALTH_TOKEN` di 64 caratteri esadecimali (`openssl rand -hex 32`), `JOB_PAYLOAD_KEY` e `SHOP_SECRETS_KEY` di 44 caratteri in base64, con `=` in fondo (`openssl rand -base64 32`). Le stesse righe nella copia sigillata, poi lo schermo pulito con `clear`. L'utente risponde «fatto» |
| D2 | U | Per ciascun server, la chiave `sk_test_` della sua sandbox Stripe, provata dal terminale dell'utente con `read -rs` e `curl -K -`: la chiave passa dallo standard input, mai dalla riga di comando | `/v1/account` risponde con l'`id` (`acct_…`) della sandbox di quel server, lo stesso che il Dashboard di Stripe mostra per quella sandbox. L'utente detta l'id, che non è un segreto, e nient'altro della risposta |
| D3 | U | I due id di D2 | Diversi: ogni server ha la sua sandbox |
| D4 | U | Per ciascun server, una chiave API di Brevo con il permesso delle email transazionali a un livello che permette l'invio, non solo «Read» (secondo i riassunti del centro assistenza i livelli sono None, Read, Read/write e All; valgono i nomi che mostra il pannello) | Creata, una per server, e salvata nel gestore di password e nella copia sigillata prima di chiudere la pagina. L'utente risponde «fatto» e detta il nome del livello scelto per le email transazionali, che non è un segreto; nessuna schermata della chiave |
| D5 | U | Brevo, «Security» → «Authorised IPs»: l'utente aggiunge solo i due indirizzi della produzione (una schermata, che mostra anche se il blocco degli IP sconosciuti è attivo, quando il pannello lo mostra) | Ci sono `91.108.122.251` e `2a02:4780:c:f90c::1`. Fino a E13 non ci sono gli indirizzi del server di test, `145.14.158.72` e `2a02:4780:d:8458::1` (se c'erano già, l'utente li ha tolti): si aggiungono in E13, dopo la prova di controllo di `check-brevo-api.sh` (E12), e da lì restano. Il blocco degli IP sconosciuti è attivo, come in FON-T10 |
| D6 | U | Firewall di Hostinger di ciascuna VPS: una regola che accetta ICMPv6, prima di quella che scarta tutto, se il pannello la offre (una schermata per VPS) | Regole in ingresso, nell'ordine: TCP 22, TCP 80, TCP 443, ICMPv6, poi tutto il resto rifiutato. ICMP in IPv4 resta rifiutato. Se il pannello non offre ICMPv6 lo si annota: il rischio della MTU resta, e il README lo dice (J8) |
| D7 | C | Per ciascun server, dall'altro server, almeno 5 minuti dopo D6: `ping -4` | Nessuna risposta: il firewall di Hostinger è acceso |
| D8 | C | Per ciascun server, dall'altro server: `ping -6` | Risponde, se D6 ha aggiunto la regola ICMPv6; senza la regola, nessuna risposta |
| D9 | C | Per ciascun server, dall'altro server: `nc -z -v -w 5 <indirizzo> 22`, in IPv4 e in IPv6 | La connessione riesce in tutti e due i casi |

## E. Avvio su ciascun server, dal passo 1 al passo 8: prima il server di test, poi la produzione

Le righe seguono i passi di «Ordine sui server» (01, note del piano di FON-T07b). Da E3 a E36 vale il filtro del token. Le righe con «Solo il server di test» o «Solo la produzione» si fanno solo su quel server.

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| E1 | C | Passo 1. Copia in `/srv/app/infra/` della cartella `infra/` del commit S, presa da un'esportazione di S fuori dal progetto (`git archive S infra`, estratta in una cartella nuova e vuota dello scratchpad di Claude), mai dalla cartella di lavoro: dopo B7 il README del ramo è già cambiato (tabella delle pubblicazioni). Copia con `rsync -rlpt --delete` dall'esportazione, poi il controllo `rsync -rlpcn --delete --itemize-changes` con la stessa esportazione | Il controllo non stampa nulla: sul server c'è `infra/` di S, file per file |
| E2 | C | Passo 1. Timer dei backup fermati (`systemctl --user stop backup-full.timer backup-diff.timer`), poi `systemctl --user is-active backup-full.timer backup-diff.timer` | `inactive` due volte. Restano fermi fino a G15, dopo il primo backup completo, perché `/srv/app/dc` non ha ancora il blocco di FON-T08 |
| E3 | C | Passo 2. `docker pull ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap` | Riuscito, con il digest di B7 |
| E4 | C | Passo 2. `docker pull ghcr.io/jinoesfoo/gestionale-negozi-caddy:2.11.9-2` | Riuscito, con il digest `sha256:49f16de0dda82b10c3a9af19c0efa50e16053b6a20a018f3c81b68c820e46ec7` |
| E5 | C | Passo 2. Il modulo di Caddy nell'immagine, sul server: `caddy list-modules --versions --skip-standard` | Un solo modulo non standard: `dns.providers.cloudflare v0.2.4` |
| E6 | C | Passo 2. Il filtro del token, provato sul server con righe finte | Le righe che contengono `cfut_`, `cfat_`, `CF_API_TOKEN` o «appears invalid» escono sostituite dal segnaposto, le altre escono uguali. Con `set -o pipefail;` un comando che fallisce dà un esito diverso da 0 anche passando dal filtro |
| E7 | C | Passo 2. Dall'altro server, i due certificati serviti oggi: la radice (`<dominio>`) e il jolly (chiesto con `app.<dominio>`), con impronta SHA-256, emittente e date | Due impronte, annotate. Emittente Let's Encrypt, senza «STAGING». Validità come nella tabella dei valori |
| E8 | U | Passo 3. `app.env`, scritto con la procedura del README in una copia `.nuovo`: le righe di D1, già nella forma `NOME=valore`, incollate intere con `read -rs L`; gli altri segreti (le password del database, dalla nota `postgres.env` di quel server, le chiavi S3 e la chiave di Stripe) con `read -rs` e un `printf` che scrive la riga intera, per gli indirizzi del database con le parti fisse attorno alla password; poi `mv` al posto del file vuoto | L'utente risponde «fatto». Nessun valore in chat né in una schermata |
| E9 | U | Passo 3. `worker.env`, allo stesso modo, con le sole righe di D1 che il suo esempio nomina, `JOB_PAYLOAD_KEY` e `SHOP_SECRETS_KEY`, e in più la chiave di Brevo di D4 in `EMAIL_API_KEY`, anche lei con `read -rs` e un `printf` della riga intera | L'utente risponde «fatto» |
| E10 | U | Passo 3. `migrate.env`, allo stesso modo, senza nessuna riga di D1 | L'utente risponde «fatto» |
| E11 | C | Passo 3. `bash /srv/app/infra/scripts/check-env-app.sh` | La riga finale `riuscito: app.env, worker.env e migrate.env controllati; migrate.env supera lo schema del CLI`, codice 0, nessun valore nell'uscita. Lo script prova anche i nomi del compito, `DATABASE_JOBS_URL` e `ISOLATION_APP_DATABASE_URL` in `migrate.env`; delle chiavi S3 dei file prova solo la forma, perché nessun codice le usa fino a BIL-T09. Le altre uscite, codice 1: una riga per problema, nella forma `fallito: <file> <NOME>: …`, `fallito: <file>: …` o `fallito: <file> riga <n>: …`, oppure una delle due righe della prova del CLI, `fallito: migrate.env: il CLI la rifiuta (codice 1: ambiente non valido)` e `fallito: migrate.env: docker compose o il CLI terminato con codice <n>`; in fondo `fallito: <n> problemi` (`fallito: 1 problema` se è uno solo). Allora l'utente corregge il file come dice il README per quella riga (una copia `.nuovo`, poi `mv`), e Claude rilancia lo script. Fanno eccezione, e lì ci si ferma: `fallito: deploy-env: …`, che esce da sola, senza il conteggio; `fallito: infra/env.example/…`, che dipende dalla copia di E1 e non da un file dell'utente; le righe su `postgres.env` e `caddy.env`, file di OPS-T01a e di DOM-T02, che si correggono con la procedura del loro compito, decisa con l'utente; una riga del CLI che resta anche con i file corretti |
| E12 | C | Passo 3. Solo il server di test, prova di controllo del [VERIFICA] (A6): `bash /srv/app/infra/scripts/check-brevo-api.sh`, mentre gli indirizzi del server di test non sono ancora in «Authorised IPs» (D5) | Esattamente la riga `fallito: Brevo rifiuta l'IP di questo server (401): aggiungere l'IPv4 e l'IPv6 del server in «Security» → «Authorised IPs»`, codice 1. Brevo può scrivere al titolare dell'account per l'IP sconosciuto: l'utente non lo autorizza da quell'email, perché gli indirizzi si aggiungono dal pannello in E13. Se lo script stampa `riuscito: …`, prima l'utente manda una schermata nuova di «Authorised IPs»: se il blocco degli IP sconosciuti è attivo e gli indirizzi del server di test non ci sono, lo script non vale (l'ipotesi del [VERIFICA] è falsa) e ci si ferma; altrimenti si rimette D5 com'era e si rilancia questa riga. Con un'altra riga `fallito` si fa come dice E14 per quella riga, poi si rilancia questa. Se `fallito: Brevo non riconosce la chiave …` resta anche dopo che l'utente ha ricopiato la chiave una volta, ci si ferma: qui l'IP non è autorizzato apposta, e quel 401 potrebbe essere il rifiuto dell'IP con parole diverse |
| E13 | U | Passo 3. Solo il server di test, dopo E12: in Brevo, «Security» → «Authorised IPs», l'utente aggiunge l'IPv4 e l'IPv6 del server di test, `145.14.158.72` e `2a02:4780:d:8458::1` (una schermata) | Ci sono i quattro indirizzi dei due server: `145.14.158.72`, `2a02:4780:d:8458::1`, `91.108.122.251`, `2a02:4780:c:f90c::1` |
| E14 | C | Passo 3. `bash /srv/app/infra/scripts/check-brevo-api.sh`: sul server di test dopo E13, in produzione subito dopo E11 | La riga `riuscito: Brevo accetta la chiave di worker.env da questo server (IP autorizzato, permesso delle email transazionali)`, codice 0: Brevo accetta la chiave di `worker.env` dall'IPv4 del server, e nessuna email parte. Le altre righe, codice 1, e chi agisce: con `fallito: Brevo non riconosce la chiave EMAIL_API_KEY di worker.env (401): …` l'utente ricopia la chiave in `worker.env` (E9) oppure ne crea una nuova (D4); con `fallito: Brevo rifiuta l'IP di questo server (401): …` l'utente controlla in «Authorised IPs» che ci siano i due indirizzi di quel server (quelli del server di test aggiunti in E13, quelli della produzione in D5), e non toglie quelli dell'altro server; con `fallito: la chiave EMAIL_API_KEY di worker.env non può inviare (403): …` l'utente rifà D4, con il livello che permette l'invio, e scrive la chiave nuova in `worker.env`; con `fallito: EMAIL_API_KEY manca in worker.env o è un segnaposto: …` l'utente corregge `worker.env` (E9). Dopo una correzione di `worker.env` Claude rilancia E11 e poi questa riga. Con `fallito: Brevo non raggiungibile dal container del worker (…)`, `fallito: risposta inattesa di Brevo, codice <NNN>`, `fallito: risposta non riconosciuta` o `fallito: docker compose terminato con codice <n>` ci si ferma |
| E15 | U | Passo 3. Solo la produzione, dal terminale dell'utente con l'utente amministrativo (`ssh -t prod-admin sudo -iu deploy`): `grep -c '^EMAIL_WEBHOOK_TOKEN=.*<ultime quattro cifre>$' /srv/app/env/app.env`, con al posto di `<ultime quattro cifre>` quelle di `EMAIL_WEBHOOK_TOKEN` della produzione nel gestore di password, come per `CF_API_TOKEN` dopo un «Roll» (`infra/README.md`, «File di ambiente dei server», DOM-T02) | `1`: il token del gestore di password, quello che l'utente scriverà nel webhook di Brevo (H), è quello del server. L'utente detta solo il numero, mai le cifre |
| E16 | U | Passo 3. Cloudflare, Email Routing di `foondaco.com`: la destinazione di `dmarc@foondaco.com` | È la casella di `ADMIN_ALERT_EMAIL` scritta nei tre file: l'utente risponde «coincide». Altrimenti si segue `infra/README.md`, «DNS ed email», punto 4: destinazione nuova, verificata, `dmarc@foondaco.com` spostato lì, poi la prova del punto 8.2 |
| E17 | U | Passo 3. Copia fuori linea (OPS-009) | Aggiornata con i valori nuovi dei tre file di quel server. L'utente risponde «fatto» |
| E18 | C | Passo 4. `/srv/app/dc up -d --wait postgres` | Esito 0; `postgres` in salute |
| E19 | C | Passo 4, subito dopo E18. Log di `postgres`, mai letto da Claude: solo conteggi fatti sul server, dopo il filtro (`grep -c` sull'uscita di `/srv/app/dc logs postgres`), delle righe con `PostgreSQL init process complete`, delle righe con `ERROR` o `FATAL` e di quelle sostituite dal filtro | `1`, `0` e `0`. Il log non si legge per intero: se `01-roles.sh` fallisce, può contenere un'istruzione `CREATE ROLE` fallita con la sua password. Solo se un conteggio è diverso l'utente legge il log dal suo terminale, come `deploy`, e dice a Claude di che errori si tratta, senza valori. Se sono solo errori dell'archiviazione dei WAL (righe di pgBackRest `archive-push` e `archive command failed`), possibili prima di E23 perché la stanza non c'è ancora, o righe `FATAL:  the database system is starting up` del controllo di salute nei primi istanti, si va avanti; con ogni altro errore ci si ferma. Se `01-roles.sh` è fallito, con l'utente si rifà il volume `app_pgdata`, che non contiene ancora dati né stanza, e si riparte da E18 |
| E20 | C | Passo 4. I ruoli, con una query senza stringhe: `select rolname, rolsuper, rolbypassrls, rolcreatedb from pg_roles where oid >= 16384 order by 1` | Quattro righe: `app_jobs`, `app_owner`, `app_user`, `app_worker`. `rolbypassrls` vero solo per `app_owner`; `rolsuper` e `rolcreatedb` falsi per tutti |
| E21 | C | Passo 5. `/srv/app/dc run --rm -T migrate` | `Migrazioni applicate.`, codice 0 |
| E22 | C | Passo 5. Le righe di `drizzle.__drizzle_migrations` (`select count(*)`) | Tante quante le voci di `drizzle/meta/_journal.json` nel commit S: 9 alla data del piano, da ricontare se prima di S il ramo si è allineato a `main` con migrazioni nuove |
| E23 | C | Passo 6. `/srv/app/dc run --rm -T pgbackrest-init` | Codice 0. Le righe dei passi, nell'ordine: `pgbackrest-init: info: stanza 1`, `pgbackrest-init: stanza-create`, `pgbackrest-init: check`, `pgbackrest-init: file indicatore scritto`. In mezzo quelle di pgBackRest, con la fine riuscita di `stanza-create` e di `check`, e `<redacted>` al posto di chiave, segreto e `repo1-cipher-pass` |
| E24 | C | Passo 6. Il file indicatore `/var/lib/postgresql/.pgbackrest-stanza-ok` | C'è, sul volume `app_pgdata` |
| E25 | C | Passo 6. `pg_stat_archiver`: `archived_count`, `last_archived_wal`, `failed_count` | `archived_count` almeno 1 e `last_archived_wal` non vuoto. `failed_count` annotato: è il valore **N0** che OPS-001 confronta (G9). Può essere più di 0, per i tentativi falliti prima della stanza |
| E26 | C | Passo 7. `/srv/app/dc up -d app worker`, senza `--wait` | Esito 0. Compose esegue prima `pgbackrest-init`, poi avvia `app` e `worker` |
| E27 | C | Passo 7. Log di `pgbackrest-init`, subito dopo E26 | Solo la riga `pgbackrest-init: file indicatore presente: nessuna chiamata al bucket`. In produzione è la seconda esecuzione di `pgbackrest-init` che il compito chiede (introduzione di G) |
| E28 | C | Passo 7. Due letture di `/srv/app/dc ps`, separate da un'attesa di 40 secondi | In tutte e due `app` e `worker` sono «Up», mai «Restarting». Nella seconda la durata di «Up» è di almeno 40 secondi e non è minore di quella della prima: `dc ps` arrotonda le durate, quindi non si chiede una differenza esatta di 40 secondi. Nessun riavvio |
| E29 | C | Passo 7. Log di `worker` | Una sola riga `Worker avviato (versione S).` (due vorrebbero dire che il worker è ripartito), e nessun errore |
| E30 | C | Passo 7. `/api/health` chiesto dall'interno, nel container `app` | 200; `status` e `db` uguali a `ok`, `version` uguale a S, `placeholders` vero |
| E31 | C | Passo 7. L'intestazione `keep-alive` della stessa risposta, chiesta con una connessione persistente (per esempio con `fetch` di Node nel container `app`) | `timeout=125`: Node chiude una connessione inattiva dopo 125 secondi, cioè dopo Caddy (06§Caddy) |
| E32 | C | Passo 8. `sha256sum /srv/app/.env`, prima della modifica | `8a2d6107735a3ace05a65c19438bffb9185ece5c0cd93050562a853237c38889`: le tre righe di OPS-T01a, `CADDY_TAG=2.11.9-1`, `APP_TAG=bootstrap`, `POSTGRES_TAG=18.7-1` |
| E33 | C | Passo 8. `/srv/app/.env` riscritto con `CADDY_TAG=2.11.9-2`, poi `sha256sum` e `stat -c "%U %a %F"` | `19fe598dd1bc970635755ab5a22db42ab741991ee041a4be4e548dfe6fd63dd1`, l'impronta di `CADDY_TAG=2.11.9-2`, `APP_TAG=bootstrap`, `POSTGRES_TAG=18.7-1` calcolata su yoo; `deploy 664 regular file` |
| E34 | C | Passo 8. `/srv/app/dc up -d` | Esito 0, nessuna riga nascosta dal filtro. Compose ricrea solo `caddy`; `pgbackrest-init` può ripartire e finire subito, con il file indicatore |
| E35 | C | Passo 8. `/srv/app/dc ps` | `caddy` con l'immagine `ghcr.io/jinoesfoo/gestionale-negozi-caddy:2.11.9-2`, «Up». `postgres`, `app` e `worker` «Up» da prima di E34: non ricreati |
| E36 | C | Passo 8. Log di `caddy`, dalla ricreazione | Nessun rilascio di certificati (nessuna voce «obtaining certificate» né «certificate obtained successfully»): Caddy usa quelli del volume `app_caddy_data`. Per `srv0` la voce «server running» con `"protocols":["h1","h2"]`. Nessuna riga nascosta dal filtro e nessun errore. Da qui, su questo server, il filtro non serve più |

## F. Prove dall'altro server (passo 9)

Per il server di test si lanciano da `prod`, per la produzione da `test`.

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| F1 | C | I due certificati, come in E7 | Le stesse impronte e le stesse date di E7: nessun certificato nuovo |
| F2 | C | `https://<dominio>/api/health` con `-4` | 200; `status` e `db` uguali a `ok`, `version` uguale a S, `placeholders` vero |
| F3 | C | Lo stesso con `-6` | Come F2 |
| F4 | C | Intestazioni di `/api/health` in HTTP/2 (`curl -sI --http2`), con `-4` e con `-6` | `HTTP/2 200` in tutti e due i casi, senza un'intestazione `alt-svc` |
| F5 | C | Intestazioni della radice, di `app.<dominio>` e di un nome inventato del jolly | `strict-transport-security: max-age=31536000; includeSubDomains`, senza `preload` |
| F6 | C | HTTP sulla porta 80 (`curl -sI -4` e `curl -sI -6` su `http://<dominio>/`) | 308 in tutti e due i casi, verso lo stesso indirizzo in `https://` |
| F7 | C | `GET /api/webhooks/email` sulla radice e su `www`, con `-4` e con `-6` | 403 in tutti e quattro i casi: risponde Caddy (l'app risponderebbe 405) |
| F8 | C | `GET /api/webhooks/email` su `app.<dominio>`, con `-4` e con `-6` | 405 in tutti e due i casi: risponde l'app. È lo stato fino a NEG-T04: sui sottodomini il matcher degli IP non c'è, e protegge solo il token |
| F9 | C | Solo il server di test, controllo positivo: `GET https://foondaco.it/api/health/echo-headers` con `curl -sv`, una volta con `-4` e `x-forwarded-for: 203.0.113.7`, una volta con `-6` e `x-forwarded-for: 2001:db8::7`, sempre con `x-middleware-subrequest`, `x-shop-id` e `x-nonce` dai valori riconoscibili (per esempio `prova-fon-t07b-1`, `-2`, `-3`); poi una terza richiesta con `-4` e due righe `x-forwarded-for`, `203.0.113.7` e `198.51.100.9`. Il comando remoto fra apici singoli, ogni header fra doppi apici | In tutte e tre le richieste, fra le righe mandate (quelle che cominciano con `>`) ci sono gli header con i loro valori, nella terza le due righe `x-forwarded-for`. Le risposte sono 200, con `cache-control: no-store` |
| F10 | C | Solo il server di test. La risposta con `-4` di F9: `x-middleware-subrequest`, `x-shop-id`, `x-nonce` | Tutti e tre `null`: i valori mandati dal client non arrivano all'app |
| F11 | C | Solo il server di test. La stessa risposta, e quella della terza richiesta di F9: `x-forwarded-for` | In tutte e due `91.108.122.251`, l'indirizzo vero della produzione, e nessuno degli indirizzi falsi mandati, neanche con due righe |
| F12 | C | Solo il server di test. La risposta con `-6` di F9: i tre header interni | Tutti e tre `null` |
| F13 | C | Solo il server di test. La stessa risposta: `x-forwarded-for` | `2a02:4780:c:f90c::1`, l'indirizzo IPv6 vero della produzione, non quello falso mandato |
| F14 | C | Solo il server di test. Log di `app` dopo F9: le righe con `91.108.122.251` e quelle con `2a02:4780:c:f90c::1` (conteggi) | `0` e `0`: l'endpoint non scrive gli indirizzi nei log (00§4.2) |
| F15 | C | Solo la produzione: `GET https://foondaco.com/api/health/echo-headers` | 404: in produzione l'endpoint non esiste |

## G. Backup, OPS-001, `pgbackrest-init` e timer (passo 9)

OPS-001 e le prove di `pgbackrest-init` da G11 a G14 si fanno solo sul server di test. In produzione la seconda esecuzione di `pgbackrest-init` è quella di E26 (E27), e il file indicatore non si toglie: si aggiungerebbe una dipendenza dal bucket.

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| G1 | C | Primo backup completo: `systemctl --user start backup@full.service`, che prova anche il servizio | Il comando termina con 0, alla fine del backup |
| G2 | C | Journal del servizio (`journalctl --user -u backup@full.service`) | Le righe `backup.sh: avviso: ops:record-backup non ancora disponibile (codice 64): registrazione saltata` e `backup.sh: backup full riuscito (<etichetta>): <byte> byte nel repository, <secondi> s`. Nessun `ChecksumError` |
| G3 | C | `pgbackrest-summary` nel container `postgres` | `stanza 0` e una riga `backup <etichetta> full <byte>`, con l'etichetta di G2 |
| G4 | C | `bash /srv/app/infra/scripts/check-pgbackrest-repo.sh` | `riuscito: bucket raggiungibile, stanza con backup (codice 0)` |
| G5 | C | Solo il server di test, OPS-001. Nel database `postgres`, mai in `app`, con un `-c` separato per ogni comando: creazione di una tabella di prova, poi un inserimento | `CREATE TABLE` e `INSERT 0 1` |
| G6 | C | Solo il server di test. Dopo il commit dell'inserimento: `select pg_walfile_name(pg_current_wal_insert_lsn())` | Il nome del segmento **W** (24 caratteri esadecimali), annotato con l'ora |
| G7 | C | Solo il server di test. Entro 2 minuti dall'inserimento: `pg_stat_archiver.last_archived_wal` | W, o un segmento successivo: W è archiviato |
| G8 | C | Solo il server di test. `pgbackrest info` nel container `postgres`, dopo G7 | W sta fra il minimo e il massimo dell'archivio (riga `wal archive min/max`) |
| G9 | C | Solo il server di test. `pg_stat_archiver.failed_count` | Uguale a N0 (E25): nessuna archiviazione fallita dopo `pgbackrest-init` |
| G10 | C | Solo il server di test. La tabella di prova tolta | `DROP TABLE` |
| G11 | C | Solo il server di test. `/srv/app/dc run --rm -T pgbackrest-init`, con il file indicatore presente | Solo la riga `pgbackrest-init: file indicatore presente: nessuna chiamata al bucket`; codice 0, in pochi secondi |
| G12 | C | Solo il server di test. Il file indicatore `/var/lib/postgresql/.pgbackrest-stanza-ok` tolto, nel container `postgres` | Il file non c'è più |
| G13 | C | Solo il server di test. Di nuovo `/srv/app/dc run --rm -T pgbackrest-init` | Codice 0. Le righe dei passi: `pgbackrest-init: info: stanza 0` (il backup completo di G1 c'è), `pgbackrest-init: check` con la fine riuscita di `check`, `pgbackrest-init: file indicatore scritto`. Nessuna riga `pgbackrest-init: stanza-create`: la stanza c'è già |
| G14 | C | Solo il server di test. Il file indicatore | C'è di nuovo |
| G15 | C | Timer di nuovo attivi: `systemctl --user enable --now backup-full.timer backup-diff.timer`, poi `systemctl --user is-enabled` e `is-active` sui due timer | `enabled` due volte e `active` due volte |
| G16 | C | `systemctl --user list-timers backup-full.timer backup-diff.timer` | Il prossimo completo è la prossima domenica alle 3:30 di Roma, il prossimo differenziale la prossima notte dal lunedì al sabato, alla stessa ora |

## H. Webhook dei rimbalzi di Brevo (U, solo produzione, subito dopo E36 in produzione)

Decisione dell'utente del 26/11/2026: un solo webhook, quello della produzione (01, note del piano di FON-T07b). In Brevo i webhook transazionali valgono per tutto l'account: con un secondo webhook il server di test riceverebbe gli indirizzi dei clienti della produzione.

| # | Controllo | Esito atteso |
|---|---|---|
| H1 | Prima di registrare il webhook, lo stesso conteggio di E15, dal terminale dell'utente con l'utente amministrativo: le ultime quattro cifre di `EMAIL_WEBHOOK_TOKEN` della produzione nel gestore di password, in fondo alla riga di `/srv/app/env/app.env` | `1`: il token che l'utente scrive in H2 è quello del server. L'utente detta solo il numero |
| H2 | Webhook nuovo in Brevo, di tipo transazionale, con l'indirizzo `https://foondaco.com/api/webhooks/email?k=<EMAIL_WEBHOOK_TOKEN>`, scritto dall'utente con il token della produzione preso dal gestore di password | Salvato. L'utente detta il tipo; nessuna schermata che mostri l'indirizzo |
| H3 | Gli eventi del webhook | Solo `hard_bounce`, `spam` e `blocked` (FON-T10, nota (1)); nel pannello i nomi possono essere scritti in modo diverso |
| H4 | Le ultime cifre del token nell'indirizzo salvato in Brevo | Coincidono con quelle di `EMAIL_WEBHOOK_TOKEN` della produzione nel gestore di password: l'utente risponde «coincidono», senza dettarle |
| H5 | L'elenco dei webhook transazionali dell'account | Uno solo, quello di H2: nessun webhook verso `foondaco.it` |

## I. FON-008: porte aperte (dopo D7–D9, e dopo E, F e G su tutti e due i server)

| # | Chi | Controllo | Esito atteso |
|---|---|---|---|
| I1 | U | Dal terminale di yoo: `nmap -Pn -p 1-65535 -T4 --reason 145.14.158.72` | Aperte solo 22, 80 e 443 (`syn-ack`); tutte le altre filtrate (`no-response`) |
| I2 | U | Lo stesso su `91.108.122.251` | Come I1 |
| I3 | U | yoo ha IPv6? Per esempio `curl -6 -s -o /dev/null -w '%{http_code}\n' https://foondaco.it/api/health` | Annotato: sì (risponde `200`) oppure no (errore di connessione) |
| I4 | U | `nmap -6 -Pn -p 1-65535 -T4 --reason 2a02:4780:d:8458::1`: da yoo se I3 dice sì, altrimenti dalla produzione, con `nmap` installato dall'utente amministrativo | Come I1 |
| I5 | U | Lo stesso su `2a02:4780:c:f90c::1`: da yoo se I3 dice sì, altrimenti dal server di test, allo stesso modo | Come I1 |
| I6 | C | Solo se I4 o I5 sono partiti da un server: `command -v nmap` su quel server, dopo che l'utente lo ha tolto | Nessuna uscita: `nmap` non c'è più |
| I7 | C | Su ciascun server: `ss -ltnu`. UDP si prova solo così, sul server: contro un firewall che scarta, `nmap` direbbe `open\|filtered` | Su indirizzi diversi da loopback ascoltano solo 22, 80 e 443 in TCP, in IPv4 e in IPv6; nessun ascolto UDP fuori da loopback. Gli ascolti solo su loopback si elencano nell'esito |
| I8 | C | Su ciascun server: `/srv/app/dc ps` | Porte pubblicate solo da `caddy`: 80 e 443 in TCP, su `0.0.0.0` e su `[::]`. Le porte senza indirizzo dell'host (per esempio `3000/tcp` di `app` e di `worker`, `5432/tcp` di `postgres`, `443/udp` e `2019/tcp` di `caddy`) le dichiarano le immagini, e non sono pubblicate |

## J. Chiusura (C)

| # | Controllo | Esito atteso |
|---|---|---|
| J1 | `infra/README.md`, «Caddy e certificati», sottosezione FON-T07b | Ci sono: il passaggio alla `2.11.9-2` su ciascun server, con la data (controllo del modulo, filtro del token fino a E36, impronte di `/srv/app/.env` prima e dopo, certificati invariati); il keep-alive fra Caddy e l'app (`KEEP_ALIVE_TIMEOUT=125000`, il perché e la prova E31) |
| J2 | `infra/README.md`, «File di ambiente dei server», sottosezione FON-T07b | Ci sono: la procedura dei tre file (il comando unico dei segreti, con il motivo per cui `EMAIL_WEBHOOK_TOKEN` è esadecimale; la prova della chiave `sk_test_` con `read -rs` e `curl -K -`, con i due id delle sandbox; le chiavi di Brevo, con un livello delle email transazionali che permette l'invio, e gli «Authorised IPs», prima i due indirizzi della produzione e quelli del server di test solo dopo la prova di controllo; la scrittura con `.nuovo`, le righe di D1 con `read -rs L`, gli altri segreti con `read -rs` e un `printf` della riga intera, poi `mv`; le password del database dalle note di `postgres.env`); `check-env-app.sh` e `check-brevo-api.sh`, con le loro righe `riuscito` e `fallito` e che cosa fare in ogni caso, e la prova di controllo di `check-brevo-api.sh` sul server di test (E12); il conteggio delle ultime quattro cifre di `EMAIL_WEBHOOK_TOKEN` in produzione (E15); il controllo di `ADMIN_ALERT_EMAIL` con Email Routing; le date della copia fuori linea dei due server |
| J3 | `infra/README.md`, «Primo avvio completo (FON-T07b)» | Ci sono: la costruzione e la pubblicazione dell'immagine `bootstrap`, con la tabella delle pubblicazioni (data, commit di 40 caratteri, digest) e la regola delle ripubblicazioni; i passi del pacchetto; i passi da 1 a 9 sui server, con la copia di `infra/` da un'esportazione di S (mai dalla cartella di lavoro), il filtro del token, le attese come comandi a parte e il log di `postgres` solo contato; che cosa fare se `01-roles.sh` fallisce; le prove dall'altro server; il primo backup completo, OPS-001 e le prove di `pgbackrest-init`; i timer; il webhook dei rimbalzi, solo in produzione, con il conteggio del token prima della registrazione (H1), con la decisione del 26/11/2026 e le sue conseguenze (i rimbalzi e le segnalazioni di spam delle email del server di test arrivano alla produzione: l'indirizzo entra nel suo elenco di soppressione e l'amministratore ne riceve l'avviso; il server di test non registra rimbalzi); FON-008, con `nmap` e le prove sul server |
| J4 | La frase di «DNS ed email», punto 4, su `ADMIN_ALERT_EMAIL` («Oggi la variabile non esiste ancora sui server», riga 390 alla data del piano) | Dice che la variabile c'è sui server da FON-T07b e che la destinazione di Email Routing coincide (E16) |
| J5 | Le colonne «Dove gira» delle tabelle di Caddy e di PostgreSQL, e la riga di OPS-T01a sullo stato dei server | Dicono lo stato dopo FON-T07b: `2.11.9-2` e `18.7-1` in servizio sui due server, `2.11.9-1` non più in uso, PostgreSQL avviato |
| J6 | La riga di OPS-T04 su `HEALTH_TOKEN` | `HEALTH_TOKEN` si scrive già in FON-T07b; a OPS-T04 resta `SENTRY_DSN` |
| J7 | «Intervalli dei webhook di Brevo»: tre frasi (righe 675, 679 e 681 alla data di questa lista) | Riga 675, «il controllo è del 24/11/2026»: la data diventa il 26/11/2026, con l'esito, intervalli invariati, gli stessi del Caddyfile (l'utente, nel browser, con la schermata della sezione «Webhook IP ranges»). Riga 679, «Si ripete prima di FON-T07b, che registra il webhook su Brevo, e a ogni nuova revisione dell'immagine»: il controllo si ripete a ogni nuova revisione dell'immagine di Caddy, e quello prima di FON-T07b è stato fatto il 26/11/2026. Riga 681, «Se gli intervalli sono cambiati, serve un compito con una revisione nuova dell'immagine, che cambia:»: diventa «Se gli intervalli sono cambiati serve una revisione nuova dell'immagine: al controllo di FON-T07b l'avrebbe fatta FON-T07b (`specs/README.md`, FON-T10); dopo, un compito aperto apposta. La revisione cambia:», seguita dall'elenco che c'è già (il Caddyfile, la costante `BREVO_WEBHOOK_RANGES`, 06 §Caddy) |
| J8 | Le righe del firewall: la tabella di «Firewall di Hostinger (FON-T07a)» e le voci «IPv6 e ICMP» e «Rischio per le connessioni IPv6» della sottosezione DOM-T02 | Con la regola di D6: la tabella ha la riga ICMPv6 prima di quella che scarta tutto, e le voci dicono che ICMPv6 passa e ICMP in IPv4 no, con il rischio della MTU che resta per IPv4. Senza la regola: il rischio annotato come ancora aperto |
| J9 | `infra/caddy/` e `infra/versions.env` del ramo, dopo l'allineamento a `main` | Uguali a `main`: il Caddyfile non cambia, e `CADDY_TAG=2.11.9-2` |
| J10 | `pnpm lint`, `pnpm typecheck` e `pnpm test`, dopo l'allineamento a `main` | Tutti verdi |
| J11 | Stato finale di ciascun server | `caddy` con la `2.11.9-2`; `postgres`, `app` e `worker` in esecuzione, `app` e `worker` con l'immagine `bootstrap` dell'ultima pubblicazione (il suo S nella `version` di `/api/health`); il file indicatore presente; i due timer attivi; `/srv/app/.env` con l'impronta di E33 |

## Test del compito (01, FON-T07b)

- **FON-008 con `nmap`, lanciato dall'utente, esito annotato:** D7–D9, I1–I8.
- **`DATABASE_JOBS_URL` e `ISOLATION_APP_DATABASE_URL` in `migrate.env` dei due server e in `infra/env.example/migrate.env`, solo i nomi:** A5, E11.
- **OPS-001 sul server di test (`pgbackrest check` e WAL archiviati):** E23, E25, G5–G10.
- **Primo backup completo, con un backup `full` in `pgbackrest info` su tutti e due i server:** G1–G4.
- **Prova delegata da DOM-T02, gli header interni mandati dal client non arrivano all'app, e in produzione l'endpoint risponde 404:** F9, F10, F12, F15. Con `x-forwarded-for` (06§DNS): F11, F13. Nessun log degli indirizzi (00§4.2): F14.
- **`pgbackrest-init` due volte:** E23, E24 ed E27 su tutti e due i server; G11–G14 sul server di test.
- **Caddy con il `reverse_proxy`, senza certificati nuovi (06§Caddy, nota di DOM-T02):** E4–E7, E32–E36, F1.
- **Keep-alive fra Caddy e l'app (06§Caddy):** A3, B6, E31.
