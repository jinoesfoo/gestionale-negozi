# infra — procedure dei server

Procedure manuali dei server e delle aree che ne hanno bisogno. Ogni compito scrive **solo nella sua sezione** (o sottosezione, intitolata con il suo ID): `docs/due-postazioni.md`, «Regole di struttura». Le sezioni ancora vuote dicono quale compito le scrive.

Convenzioni:

- I server si raggiungono con i nomi SSH `test` e `prod` (utente `deploy`, chiave di yoo) e, per l'utente, con `test-admin` e `prod-admin` (utente amministrativo, chiave personale). Vedi «Accessi».
- I file di `/srv/app/env/` li scrive e li controlla **solo l'utente**: contengono segreti. Claude non li legge e non li nomina nei comandi.
- Ogni segreto creato o cambiato va anche nella copia fuori linea (gestore di password e copia sigillata, OPS-009).

## Indice

1. [Accessi e server (FON-T07a)](#accessi-e-server-fon-t07a)
2. [Preparazione di base di un server (FON-T07a)](#preparazione-di-base-di-un-server-fon-t07a)
3. [Firewall di Hostinger (FON-T07a)](#firewall-di-hostinger-fon-t07a)
4. [Accesso a GHCR dai server (FON-T07a)](#accesso-a-ghcr-dai-server-fon-t07a)
5. [DNS ed email (DOM-T01)](#dns-ed-email-dom-t01)
6. [Caddy e certificati (DOM-T02, FON-T07b)](#caddy-e-certificati)
7. [Archivi S3 (OPS-T03)](#archivi-s3-ops-t03)
8. [PostgreSQL e backup (OPS-T01a, OPS-T01b)](#postgresql-e-backup)
9. [File di ambiente dei server](#file-di-ambiente-dei-server)
10. [Primo avvio completo (FON-T07b)](#primo-avvio-completo-fon-t07b)
11. [Rilasci automatici (FON-T08)](#rilasci-automatici-fon-t08)
12. [Rotazione dei segreti (NEG-T09, OPS-T11)](#rotazione-dei-segreti)
13. [Amministratori e secondo fattore (ACC-T04, ADM-T01)](#amministratori-e-secondo-fattore)
14. [Dashboard Stripe, compresa la fattura di recupero (BIL-T01, BIL-T02, BIL-T11)](#dashboard-stripe)
15. [Monitoraggio (OPS-T04)](#monitoraggio-ops-t04)
16. [Strumenti sull'host (OPS-T01b, COL-T01)](#strumenti-sullhost)
17. [Dipendenze e intestazioni di sicurezza (OPS-T09)](#dipendenze-e-intestazioni-di-sicurezza-ops-t09)

---

## Accessi e server (FON-T07a)

| | Server di test | Server di produzione |
|---|---|---|
| Nome SSH (Claude, utente `deploy`) | `test` | `prod` |
| Nome SSH (utente, amministrativo) | `test-admin` | `prod-admin` |
| Indirizzo | `145.14.158.72` | `91.108.122.251` |
| Nome dell'host | `srv2155002` | `srv1874119` |
| Sistema | Ubuntu 26.04.1 LTS (`resolute`), x86_64 | Ubuntu 26.04.1 LTS (`resolute`), x86_64 |

### Utenti

| Utente | Chi lo usa | `sudo` | Chiavi in `authorized_keys` |
|---|---|---|---|
| `deploy` | Claude (da yoo) e la CI (rilasci) | no; gruppo `docker` | chiave di yoo `gestionale-yoo` (senza opzioni); chiave di rilascio **di quel server** con `restrict,command="/srv/app/deploy.sh"` (da FON-T08; prima `command="/srv/app/deploy.sh",no-port-forwarding,no-agent-forwarding,no-pty`) |
| `admin-personale` | solo l'utente, per i pacchetti dell'host e la manutenzione | sì, con password (nessun `NOPASSWD`) | chiave personale dell'utente `admin-personale` |
| `root` | nessuno via SSH (`PermitRootLogin no`); resta la console di Hostinger | — | — |

Attenzione: il gruppo `docker` equivale a root sull'host. Per questo la chiave di rilascio può solo lanciare `/srv/app/deploy.sh`, che FON-T08 installa su ciascun server: qualunque comando chieda chi si collega con quella chiave, il server lancia `deploy.sh` e gli passa il comando chiesto in `SSH_ORIGINAL_COMMAND`, che `deploy.sh` accetta solo se è uno SHA di 40 cifre. `restrict` toglie tutto il resto: inoltro di porte, dell'agente e di X11, terminale e `~/.ssh/rc` («Rilasci automatici (FON-T08)», «La chiave di rilascio in `authorized_keys`»).

Impronte delle chiavi pubbliche installate (tutte ed25519):

| Chiave | Impronta |
|---|---|
| `gestionale-yoo` (Claude) | `SHA256:LqA3iEr06I1eAhVgKFcnW7KGhj2sDSdxtyTmuDE6a6E` |
| `admin-personale` (utente) | `SHA256:GWB6d6s++EecImdCTXjEm0Gu7sxTyofZPLjVE2vRBy4` |
| `rilascio-test` (CI, solo server di test) | `SHA256:rWZX8xe4IV4pMga3IXI4j91b1Vjs2g9SsWMhIM1HMDU` |
| `rilascio-prod` (CI, solo produzione) | `SHA256:Pgocu2W+HqArc+yBlTSV+OadZEY/6xiAaHLGwOLWjjo` |

La sudoers di Hostinger (`/etc/sudoers.d/90-cloud-init-users`) contiene `root ALL=(ALL) NOPASSWD:ALL`: vale solo per `root`, che non entra via SSH.

### Chiavi degli host

Righe `known_hosts` (chiave ed25519), lette sui server via SSH il 13/11/2026. Il 14/11/2026 l'utente ha letto le impronte nella console di Hostinger (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`, canale indipendente da SSH): coincidono con queste e con quelle accettate al primo collegamento. Le due righe, così come sono, formano il segreto del repository `KNOWN_HOSTS`, con cui i flussi di rilascio controllano la chiave dell'host a ogni connessione («Rilasci automatici (FON-T08)», «Segreti di GitHub»); la riga della produzione serve anche a `backup-mirror.known_hosts` (OPS-T01b).

```text
145.14.158.72 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHPLKFEkKDRbStBCqrlJL35pjr5UcEHJczkvA91qxqT9
91.108.122.251 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKjfOtQsGJERxtXqy8zra/KKPHWs/c8EFi+NTHyUDzWo
```

| Server | Impronta ed25519 |
|---|---|
| test | `SHA256:QRERssGOclqZRqIWABgktHu/zmbfXS+R+fjkhGHKko4` |
| prod | `SHA256:i1i1PW6cBBzVEO8cn2KQNSlvCmDCssCr+RFZiMyBpcE` |

Se un server viene ricreato, le chiavi dell'host cambiano: si rileggono, si confrontano con la console e si aggiornano qui, in `KNOWN_HOSTS` (lo riscrive l'utente: «Rilasci automatici (FON-T08)», «Segreti di GitHub») e in `backup-mirror.known_hosts`. Finché `KNOWN_HOSTS` ha la chiave vecchia, ogni rilascio verso quel server si ferma alla connessione, con «Host key verification failed.» e il codice 255 di `ssh`, senza lanciare `deploy.sh`.

### Configurazione SSH dell'utente su yoo (`~/.ssh/config`)

```text
Host test
  HostName 145.14.158.72
  User deploy
  IdentityFile ~/.ssh/gestionale-yoo
  IdentitiesOnly yes
Host prod
  HostName 91.108.122.251
  User deploy
  IdentityFile ~/.ssh/gestionale-yoo
  IdentitiesOnly yes
Host test-admin
  HostName 145.14.158.72
  User admin-personale
  IdentityFile ~/.ssh/admin-personale
  IdentitiesOnly yes
Host prod-admin
  HostName 91.108.122.251
  User admin-personale
  IdentityFile ~/.ssh/admin-personale
  IdentitiesOnly yes
```

Controllo rapido che i nomi puntino al server giusto: `ssh test-admin hostname` risponde `srv2155002`, `ssh prod-admin hostname` risponde `srv1874119`.

Per lavorare come `deploy` dal proprio utente (per esempio per i file di `/srv/app/env/`): `ssh -t test-admin sudo -iu deploy`, poi controllare con `hostname` e `whoami` prima di qualsiasi comando.

---

## Preparazione di base di un server (FON-T07a)

Procedura eseguita il 13/11/2026 su entrambi i server; si ripete uguale per un server nuovo (anche nella ricostruzione da zero, `infra/RIPRISTINO.md`). L'esito dei controlli è in `docs/verifiche/fon-t07a-esito.md`; la lista di controllo in `docs/verifiche/fon-t07a.md`.

L'ordine è obbligatorio: prima tutto ciò che si fa da root, poi la password di `sudo`, per ultima la chiusura di SSH.

### Prerequisiti (utente)

- La VPS su Hostinger, con l'accesso SSH di `root` con la chiave di yoo (`ssh-copy-id -i ~/.ssh/gestionale-yoo.pub <nome>`, oppure dal pannello: VPS → Chiavi SSH), confermando l'impronta dell'host con la console.
- Le chiavi pubbliche in `~/chiavi-pubbliche/` (solo i file `.pub`): `gestionale-yoo`, `admin-personale`, `rilascio-test`, `rilascio-prod`. Le coppie si creano con `ssh-keygen -t ed25519` (senza passphrase, `-N ''`, per `gestionale-yoo` e le due di rilascio; con passphrase per `admin-personale`).
- Nei blocchi `test` e `prod` di `~/.ssh/config`, temporaneamente, `User root`.

### Passi da root (Claude, con `ssh test` / `ssh prod`)

1. Aggiornamento: `apt-get update && apt-get -y upgrade` (con `DEBIAN_FRONTEND=noninteractive` e `--force-confold`); se esiste `/var/run/reboot-required`, `systemctl reboot`.
2. Utenti:
   ```bash
   adduser --disabled-password --comment "" deploy
   adduser --disabled-password --comment "" admin-personale
   usermod -aG sudo admin-personale
   install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
   install -d -m 700 -o admin-personale -g admin-personale /home/admin-personale/.ssh
   ```
3. `authorized_keys`: preparati su yoo (per `deploy`: la riga della chiave di yoo, poi la riga `restrict,command="/srv/app/deploy.sh" <chiave di rilascio di quel server>`; per `admin-personale`: la chiave personale), copiati con `scp <file> test:/home/deploy/.ssh/authorized_keys` e `scp <file> test:/home/admin-personale/.ssh/authorized_keys`, poi `chown` al proprietario e `chmod 600`. Controllo: `ssh-keygen -lf <file>` mostra le impronte della tabella in «Accessi». Il 13/11/2026 la riga della chiave di rilascio si è scritta nella forma di allora, `command="/srv/app/deploy.sh",no-port-forwarding,no-agent-forwarding,no-pty <chiave>`; FON-T08 la cambia sui due server («Rilasci automatici (FON-T08)», «La chiave di rilascio in `authorized_keys`»).
4. ufw:
   ```bash
   ufw default deny incoming
   ufw default allow outgoing
   ufw allow 22/tcp
   ufw allow 80/tcp
   ufw allow 443/tcp
   ufw --force enable
   ```
   Solo TCP: HTTP/3 è disattivato (00 §1), quindi niente 443/udp. Docker non passa da ufw: le porte dei container le limita la configurazione Compose (FON-008).
5. Docker dal repository ufficiale (documentazione «Install Docker Engine on Ubuntu», metodo apt; il repository ha la distribuzione `resolute`, verificato il 13/11/2026):
   ```bash
   apt-get install -y ca-certificates curl
   install -m 0755 -d /etc/apt/keyrings
   curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   chmod a+r /etc/apt/keyrings/docker.asc
   ```
   Impronta attesa della chiave (`gpg --show-keys --with-fingerprint /etc/apt/keyrings/docker.asc`): `9DC8 5822 9FC7 DD38 854A  E2D8 8D81 803C 0EBF CD88`. Poi `/etc/apt/sources.list.d/docker.sources`:
   ```text
   Types: deb
   URIs: https://download.docker.com/linux/ubuntu
   Suites: resolute
   Components: stable
   Architectures: amd64
   Signed-By: /etc/apt/keyrings/docker.asc
   ```
   e `apt-get update && apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin`. Versioni installate il 13/11/2026: Docker Engine 29.9.3, Docker Compose v5.7.1 (≥ 2.24, richiesto da DOM-T02). Gli aggiornamenti di Docker arrivano con `apt upgrade`, che fa l'utente.
6. Il resto:
   ```bash
   usermod -aG docker deploy
   loginctl enable-linger deploy
   install -d -m 755 -o deploy -g deploy /srv/app
   apt-get install -y unattended-upgrades
   ```
   e `/etc/apt/apt.conf.d/20auto-upgrades` con:
   ```text
   APT::Periodic::Update-Package-Lists "1";
   APT::Periodic::Unattended-Upgrade "1";
   ```
   `loginctl enable-linger` fa partire i timer systemd di `deploy` (backup, OPS-T01a) anche senza una sessione aperta.
7. Chiave dell'host: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` e `cat` dello stesso file; riga e impronta vanno in «Chiavi degli host», l'utente le confronta con la console.

### Password di `sudo` e prove (utente)

```bash
ssh -t test sudo passwd admin-personale          # la password la sceglie l'utente; nel gestore di password
ssh -t test-admin 'sudo -v && echo sudo-ok'      # entra con la chiave personale, sudo chiede la password
ssh -i ~/.ssh/gestionale-yoo -o IdentitiesOnly=yes deploy@<indirizzo> 'echo deploy-ok'
```

Se una delle due prove fallisce, **non** si chiude SSH: dopo resterebbe solo la console di Hostinger.

### Chiusura di SSH (Claude, ultimo comando da root)

`/etc/ssh/sshd_config.d/00-hardening.conf` (il prefisso `00-` lo fa leggere prima di `50-cloud-init.conf`, che su Ubuntu contiene `PasswordAuthentication yes`: per sshd vale il primo valore letto):

```text
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
```

poi `sshd -t && sshd -T | grep -Ei '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) ' && systemctl reload ssh`.

Subito dopo l'utente rimette `User deploy` nei blocchi `test` e `prod` di `~/.ssh/config`, e Claude controlla `ssh test id` (utente `deploy`, gruppo `docker`, senza `sudo`) e `ssh test docker run --rm hello-world`.

### Prove dopo la chiusura (utente)

```bash
ssh -t test-admin 'sudo sshd -T | grep -Ei "^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) "'
ssh -i ~/.ssh/gestionale-yoo -o IdentitiesOnly=yes root@<indirizzo> true                       # Permission denied
ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password,keyboard-interactive deploy@<indirizzo>   # Permission denied (publickey)
ssh -i ~/.ssh/rilascio-test -o IdentitiesOnly=yes deploy@<indirizzo del test> echo ciao        # nessuna shell: risponde il comando forzato, da FON-T08 «deploy.sh: SHA non valido …» con codice 2
ssh -i ~/.ssh/rilascio-test -o IdentitiesOnly=yes deploy@<indirizzo di prod> true              # Permission denied (chiave dell'altro server)
ssh -t test-admin 'sudo ufw status verbose'
```

### Manutenzione dell'host (utente)

I pacchetti dell'host (`apt upgrade`, riavvii, e più avanti `rclone` e `k6`) li installa e aggiorna solo l'utente, con `ssh -t test-admin` e `sudo`: `deploy` non ha `sudo`. Gli aggiornamenti di sicurezza arrivano da soli con `unattended-upgrades`; quando compare `/var/run/reboot-required`, l'utente sceglie il momento del riavvio (sul server di test senza rilasci in corso; in produzione fuori dagli orari di lavoro dei negozi).

---

## Firewall di Hostinger (FON-T07a)

Secondo livello oltre a ufw (01 §Server). Lo imposta l'utente nel pannello di Hostinger: VPS → Sicurezza → Firewall. Le due VPS usano la stessa configurazione, `gestionale-base`: dopo una modifica si sincronizzano tutte e due con «Sincronizza» (FON-T07b, righe D6 e D7).

Regole in ingresso, nell'ordine:

| # | Azione | Protocollo | Porta | Origine |
|---|---|---|---|---|
| 1 | Accetta | TCP | 22 | qualsiasi |
| 2 | Accetta | TCP | 80 | qualsiasi |
| 3 | Accetta | TCP | 443 | qualsiasi |
| 4 | Accetta | ICMPv6 | qualsiasi | qualsiasi |
| 5 | Rifiuta | qualsiasi | qualsiasi | qualsiasi |

Niente UDP (HTTP/3 è disattivato). La prova delle porte dall'esterno (`nmap`, FON-T07b e collaudo C13) non distingue questo firewall da ufw: per questo l'utente legge le regole nel pannello e le detta a Claude, che le annota in `docs/verifiche/fon-t07a-esito.md`. A ogni modifica nel pannello si aggiorna questa tabella.

Il 27/11/2026, in FON-T07b, l'utente ha aggiunto la regola 4, per la scoperta della MTU del percorso in IPv6 («Caddy e certificati», DOM-T02, «Firewall di Hostinger», «Rischio per le connessioni IPv6»). Lo stesso giorno ha tolto una regola «Accept · TCP · Any · Any», che accettava ogni porta TCP e non era fra le regole lette il 14/11/2026 (`docs/verifiche/fon-t07a-esito.md`, riga F1). Le regole dopo la modifica sono in `docs/verifiche/fon-t07b-esito.md`, riga D6. La regola 5 è quella fissa di Hostinger, sempre in fondo.

---

## Accesso a GHCR dai server (FON-T07a)

Le immagini del progetto (`caddy`, `postgres`, `app`) sono pacchetti privati di `ghcr.io/jinoesfoo/`. I server le scaricano come `deploy` con un token **classic** di sola lettura (`read:packages`), dell'account `jinoesfoo`, diverso da quello `write:packages` che l'utente usa su yoo per le pubblicazioni a mano. I token *fine-grained* non funzionano con GHCR.

Il token sta in `/srv/app/env/ghcr-token` (600, `deploy`), nella cartella `/srv/app/env` (700, `deploy`), e lo scrive solo l'utente. `deploy.sh` (FON-T08) ripete il login a ogni rilascio leggendo quel file.

**Token in uso** (nota di OPS-T01b, 11/12/2026): `ghcr-server-20261211`, classic, solo `read:packages`, sui due server dall'11/12/2026. GitHub mostra «Expires on Sat, Dec 11 2027», ma la scadenza vera è il 10/12/2027 alle 23:00 UTC: **va ruotato entro il 10/12/2027**, altrimenti i rilasci di tutti e due i server si fermano. La data della copia fuori linea è quella di «Rotazione dei segreti», «Ultimo aggiornamento della copia fuori linea».

### Procedura (utente, su ciascun server)

1. Su GitHub, con l'account `jinoesfoo`: Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic), nome `ghcr-server`, solo `read:packages`. Il token (inizia con `ghp_`) va nel gestore di password.
2. `ssh -t test-admin sudo -iu deploy`, poi, **un comando alla volta**:
   ```bash
   hostname                      # srv2155002 per il test, srv1874119 per la produzione
   whoami                        # deploy
   install -d -m 700 /srv/app/env
   umask 077
   read -rs T && printf '%s\n' "$T" > /srv/app/env/ghcr-token && unset T
   ```
   Dopo il `read` il terminale aspetta: si incolla il token (non si vede) e si preme Invio. Non incollare più righe insieme: il `read` prenderebbe come token la riga seguente.
   ```bash
   chmod 600 /srv/app/env/ghcr-token
   docker login ghcr.io -u jinoesfoo --password-stdin < /srv/app/env/ghcr-token     # Login Succeeded
   stat -c '%U %a %n' /srv/app/env /srv/app/env/ghcr-token                          # deploy 700 / deploy 600
   exit
   ```
3. Lo stesso con `prod-admin`.

L'avviso «credentials are stored unencrypted in /home/deploy/.docker/config.json» è atteso: il token è di sola lettura e il file è leggibile solo da `deploy`.

### Rotazione del token

Si segue «Rotazione dei segreti» (OPS-T11): il token nuovo si prova prima di sostituire `/srv/app/env/ghcr-token`, perché un valore sbagliato nel file fermerebbe i rilasci di quel server finché non lo si corregge.

1. Su GitHub, come al punto 1, un token nuovo con la data nel nome (per esempio `ghcr-server-20271115`), solo `read:packages`, con una scadenza di un anno. Va subito nel gestore di password, con la scadenza; la voce del token vecchio resta fino al punto 5.
2. Su ciascun server, prima il test: `ssh -t test-admin sudo -iu deploy`, poi `hostname` e `whoami`, e un comando alla volta:
   ```bash
   umask 077
   set +o history
   install -m 600 /dev/null /srv/app/env/ghcr-token.nuovo
   read -rsp 'Token nuovo (non si vede): ' T && >/srv/app/env/ghcr-token.nuovo printf '%s\n' "$T"; unset T; echo
   grep -cE '^ghp_[A-Za-z0-9]{30,60}$' /srv/app/env/ghcr-token.nuovo                    # 1
   install -d -m 700 /srv/app/env/ghcr-prova
   docker --config /srv/app/env/ghcr-prova login ghcr.io -u jinoesfoo --password-stdin < /srv/app/env/ghcr-token.nuovo     # Login Succeeded
   docker --config /srv/app/env/ghcr-prova pull ghcr.io/jinoesfoo/gestionale-negozi-postgres:<POSTGRES_TAG di infra/versions.env>
   rm -r /srv/app/env/ghcr-prova
   ```
   Il `docker login` e il `pull` usano una cartella di configurazione a parte, `ghcr-prova`: il login in uso non cambia. Il `pull` deve finire senza `denied` né `unauthorized`. Se un controllo non torna, si cancella `ghcr-token.nuovo` e il file in uso resta com'era.
3. Solo dopo la prova, sullo stesso server:
   ```bash
   mv /srv/app/env/ghcr-token.nuovo /srv/app/env/ghcr-token
   docker login ghcr.io -u jinoesfoo --password-stdin < /srv/app/env/ghcr-token     # Login Succeeded
   stat -c '%U %a %y %n' /srv/app/env/ghcr-token                                   # deploy 600, l'ora di adesso
   exit
   ```
   Poi lo stesso in produzione, con `prod-admin`.
4. Controllo: sul server di test l'avvio a mano del rilascio di `main` («Avvio a mano e approvazione dei rami»), oppure `ssh test docker pull ghcr.io/jinoesfoo/gestionale-negozi-postgres:<POSTGRES_TAG>`; in produzione il prossimo rilascio.
5. Solo dopo, il token vecchio si revoca su GitHub (Settings → Developer settings → Personal access tokens → Tokens (classic) → il token → Delete), si aggiorna qui sopra «Token in uso» con il nome e la scadenza nuovi, e si aggiorna la copia fuori linea (gestore di password e copia sigillata, «Rotazione dei segreti», passo 8).

### Prova con un'immagine di prova

In FON-T07a, quando non esisteva ancora un'immagine del progetto, Claude ha pubblicato da yoo `ghcr.io/jinoesfoo/gestionale-negozi-prova:1` (`busybox:1.37.0` con la label `org.opencontainers.image.source=https://github.com/jinoesfoo/gestionale-negozi`), privata, e i due server l'hanno scaricata ed eseguita come `deploy`. Poi l'utente l'ha cancellata («Package settings» → «Delete this package») e Claude l'ha tolta dai server con `docker image rm`.

### Collegamento dei pacchetti al repository (prime pubblicazioni a mano)

Prova di FON-T07a (13–14/11/2026): pubblicando da yoo con `docker push` e il token dell'utente, i pacchetti **non** nascono collegati al repository anche con la label `org.opencontainers.image.source` nel Dockerfile, sia con la costruzione predefinita (indice con attestazione) sia con `--provenance=false --sbom=false` (manifest singolo), sia in un pacchetto nuovo sia in uno esistente (dettagli in `docs/verifiche/fon-t07a-esito.md`). La label resta comunque nei Dockerfile: non costa nulla e serve alle pubblicazioni della CI.

Dopo ogni prima pubblicazione a mano (Caddy in DOM-T02, PostgreSQL in OPS-T01a, app in FON-T07b) l'utente, con l'account `jinoesfoo`:

1. apre la pagina del pacchetto (`https://github.com/jinoesfoo?tab=packages`) e controlla che sia **Private**;
2. se compare «Link this package to a repository», preme **Connect Repository** e sceglie `gestionale-negozi` (provato: funziona);
3. in «Package settings» → «Manage Actions access» aggiunge `gestionale-negozi` con il ruolo **Write**, che serve ai flussi di FON-T08 per pubblicare (`AVVIO.md` §8 passo 7).

---

## DNS ed email (DOM-T01)

Specifica: 06 DOM-008, DOM-012, §DNS. Lista di controllo: `docs/verifiche/dom-t01.md`; esiti: `docs/verifiche/dom-t01-esito.md`.

| | Produzione | Test |
|---|---|---|
| Zona Cloudflare | `foondaco.com` (`{{DOMINIO}}`) | `foondaco.it` (`{{DOMINIO_TEST}}`) |
| Registrar | Hostinger | Hostinger |
| IPv4 del server | `91.108.122.251` | `145.14.158.72` |
| IPv6 del server | `2a02:4780:c:f90c::1` | `2a02:4780:d:8458::1` |

Tutto si fa nei pannelli di Hostinger (hPanel, https://hpanel.hostinger.com, solo per i nameserver), di Cloudflare (https://dash.cloudflare.com) e di Brevo (https://app.brevo.com), con l'account dell'utente. Claude non ha accesso ai pannelli: controlla i record con `ssh test dig @1.1.1.1 …`. Ogni record è **«DNS only»** (nuvola grigia): con il proxy di Cloudflare il TLS non lo farebbe più Caddy (DOM-008). TTL: «Auto».

### 1. Zone attive (utente)

1. Su Cloudflare: «Add a domain» (o «Onboard a domain») → il dominio → importazione automatica dei record («Quick scan») → piano **Free**. Cloudflare mostra i **due nameserver** della zona (pagina «Overview»).
2. Su Hostinger: hPanel → Domini → Portafoglio domini → il dominio → Gestisci → DNS / Nameserver. La pagina «Seleziona i nameserver» parte da «Utilizza i nameserver Hostinger»: si preme **«Cambia i nameserver»**, si scelgono i nameserver personalizzati, si scrivono i due di Cloudflare (Nameserver 1 e 2; gli altri vuoti) e si salva. Se c'è DNSSEC attivo su Hostinger, prima si spegne.
3. Controllo della delega direttamente nel registro, che non ha copie vecchie: `ssh test dig +noall +authority NS foondaco.com @a.gtld-servers.net` e `ssh test dig +noall +authority NS foondaco.it @a.dns.it` devono rispondere con i due nomi `*.ns.cloudflare.com`. Finché rispondono `*.dns-parking.com`, il cambio su Hostinger non è salvato o non è ancora arrivato al registro.
4. Su Cloudflare la zona diventa «Active» quando Cloudflare ricontrolla i nameserver: lo fa da sé, ma per farlo subito si preme «Check nameservers now» nella pagina «Overview» della zona. Email Routing (punto 4) si attiva solo su una zona «Active».

Le impostazioni proposte da Cloudflare (SSL, HTTPS automatico, «Quick Start Guide») non si toccano: con «DNS only» non hanno effetto.

### 2. Token API, uno per zona (utente)

Servono a Caddy per il certificato jolly con la sfida DNS (06 §Caddy; vanno in `CF_API_TOKEN` di `/srv/app/env/caddy.env` in DOM-T02, ciascuno sul suo server). Per ciascuna zona:

1. «My Profile» (icona in alto a destra) → «API Tokens» → «Create Token».
2. «Token name»: `caddy-foondaco-com` (produzione) o `caddy-foondaco-it` (test).
3. «Policies» → «Start from scratch» → **«Start with a Zone policy»**. Zona: solo `foondaco.com` (o `foondaco.it`), mai «All zones». Permessi: **Zone Read** e **DNS Edit**, nient'altro. Il modello «Edit zone DNS» non basta: ha solo il permesso DNS, e al modulo DNS di Caddy serve anche Zone Read per trovare la zona.
4. «Token expiration»: «No expiration». «Client IP address filtering»: vuoto.
5. «Continue to summary»: il riepilogo mostra solo la zona del token, con Zone Read e DNS Edit. Poi «Create Token».
6. Il valore del token, una stringa lunga che inizia con `cfut_`, si vede **una volta sola**. Prima di chiudere la pagina lo si copia con il pulsante di copia e lo si incolla in una voce nuova del gestore di password, con il nome del token. Si salva la voce e la si riapre per controllare che il valore ci sia. Poi il valore va nella copia sigillata (OPS-009). La password dell'account Cloudflare non basta: il valore non si può più rivedere, né nel pannello né con l'API. Non si scrive in chat, in git né in file del progetto. Il comando `curl` di prova che Cloudflare mostra contiene il token scritto per intero: non si lancia (la prova senza token nella riga è al punto 2 della rotazione).

Nella versione precedente del pannello lo stesso si fa con «Custom token» → «Get started»: «Permissions» `Zone` · `Zone` · `Read` e `Zone` · `DNS` · `Edit`; «Zone Resources» `Include` · `Specific zone` · la zona.

**Controllo di un token.** «API Tokens» → clic sul nome del token: si apre «Token Summary». Nella scheda «Summary», «Permission policies» mostra una sola voce, la zona del token, con «Zone: Read» e «DNS: Edit»; «IP Address Filtering» dice «All IP addresses allowed» e «Expiration» «No expiration». Si esce con «Back», senza toccare altro (pannello del 17/11/2026).

**Valore perso.** Se il valore di un token non è nel gestore di password, non si recupera: lo si rigenera. «API Tokens» → menu «⋯» della riga del token → «Roll» → «Confirm». Il token resta lo stesso (nome, permessi, zona), il valore vecchio non vale più e quello nuovo si vede una volta sola: si salva come al punto 6, poi si aggiornano «Token in uso» e «Rotazioni» (sotto). Se il token è già in `caddy.env`, invece del «Roll» si fa una rotazione (sotto), così Caddy non resta con un valore che non vale più. Un token esposto, invece, si rigenera subito (sotto).

**Token esposto.** Se il valore di un token è finito dove non deve (in un log, in chat, in un file del progetto, nell'output di un comando), si fa subito «Roll», anche se il token è già in `caddy.env`: il valore vecchio non vale più (documentazione di Cloudflare, `developers.cloudflare.com/fundamentals/api/how-to/roll-token/`, letta il 17/11/2026). Poi, in quest'ordine:
- il valore nuovo si salva come al punto 6, ma al posto di quello vecchio: nella stessa voce del gestore di password e nella copia sigillata (OPS-009);
- si prova il valore nuovo, come al punto 2 della rotazione;
- se il valore era finito nell'output di un errore di Caddy o di Compose, si toglie la causa («Punti lasciati ai compiti successivi», «Formato dei token e modulo di Caddy»), altrimenti anche il valore nuovo finisce nello stesso posto;
- se il token è in `caddy.env`, si fanno i punti 3 e 4 della rotazione, con i loro controlli;
- si aggiornano «Token in uso» e «Rotazioni».

Nel frattempo Caddy, se è in funzione, non può emettere né rinnovare i certificati di quella zona, ma continua a usare quelli che ha.

**Altri token.** Sull'account restano solo i token che servono. L'assistente AI del pannello («Ask AI», nella documentazione Agent Lee, prima «Cloudflare Agent») crea un token utente «Cloudflare Agent Token - <data>», con permessi ampi, quando gli si concede l'accesso (documentazione di Cloudflare, «Agent Lee» → «Manage access», letta il 17/11/2026). Se l'assistente non serve, quel token si cancella dall'elenco («⋯» → «Delete»). Se ricompare, si spegne l'assistente: «Configurations» → «Preferences» → «Cloudflare Agent». Alla richiesta di accesso di «Ask AI» non si risponde di sì, se l'assistente non serve.

Token in uso: `caddy-foondaco-com` e `caddy-foondaco-it`, creati il 17/11/2026 (DOM-T01). Copia fuori linea (OPS-009): nel gestore di password e nella copia sigillata, ultimo aggiornamento 25/11/2026 (valore nuovo di `caddy-foondaco-com`; quello di `caddy-foondaco-it` è del 17/11/2026).

**Rotazione di un token** (utente). Caddy usa il token solo quando emette o rinnova un certificato: intanto serve quello già salvato nel volume `app_caddy_data`. Per questo «il certificato si vede ancora» non prova che il token nuovo funzioni.

1. Si crea un token nuovo come ai punti 1–6, con un nome che porta la data (per esempio `caddy-foondaco-com-2027-05`).
2. Prova del token nuovo dal proprio terminale, senza scriverlo nella riga del comando (resterebbe nella cronologia). Un comando alla volta:
   ```bash
   read -rs T
   curl -s -H "Authorization: Bearer $T" https://api.cloudflare.com/client/v4/user/tokens/verify
   curl -s -H "Authorization: Bearer $T" "https://api.cloudflare.com/client/v4/zones?name=foondaco.com"
   curl -s -H "Authorization: Bearer $T" "https://api.cloudflare.com/client/v4/zones?name=foondaco.it"
   unset T
   ```
   Dopo il `read` si incolla il token (non si vede) e si preme Invio. La prima risposta deve dire `"status":"active"`. Delle altre due, solo quella della zona del token deve trovare la zona (`"count":1`). Quella dell'altra zona non deve trovarla: risponde senza zone (`"count":0`) oppure con un errore di permesso (`"success":false`). Le risposte non contengono il token.
3. Si scrive il token nuovo in `CF_API_TOKEN` di `/srv/app/env/caddy.env` del server di quella zona, con la procedura dei file di ambiente (copia del file e `mv`, «File di ambiente dei server»): una sola riga `CF_API_TOKEN=cfut_…`, senza apici né spazi. Controlli, che non stampano il valore:
   - `grep -c '^[^#]*CF_API_TOKEN' /srv/app/env/caddy.env` risponde `1`: c'è una sola riga del token, senza contare i commenti;
   - `grep -cE '^CF_API_TOKEN=cfut_[A-Za-z0-9_-]{32,256}$' /srv/app/env/caddy.env` risponde `1`: la riga ha la forma che il modulo di Caddy accetta.
4. Si ricrea il container di Caddy, perché rilegga il file: come `deploy`, `/srv/app/dc up -d --force-recreate caddy`. Un `restart` non basta: Compose rilegge `env_file` solo quando ricrea il container. Controllo: il comando finisce senza errori. Dopo una ventina di secondi, `/srv/app/dc ps caddy` mostra:
   - nella colonna «CREATED», un container di pochi secondi o di un minuto fa, non di ore o di giorni;
   - nella colonna «STATUS», «Up» da almeno 20 secondi, non «Restarting».

   Se il container non è stato ricreato, Caddy usa ancora il valore vecchio: non si passa al punto 5. Se un errore mostra il valore del token, non lo si copia in chat: vale «Token esposto».
5. Solo dopo, si cancella il token vecchio («API Tokens» → il token → «Delete»).
6. Ultimo passo: si aggiorna la copia fuori linea (gestore di password e copia sigillata, OPS-009), togliendo il token vecchio. Poi si aggiornano qui «Token in uso» (sopra: nome del token e data dell'ultimo aggiornamento della copia) e «Rotazioni» (sotto: una riga con la data).

Rotazioni, compresi i «Roll» di «Valore perso» e «Token esposto»:
- 17/11/2026: «Roll» di `caddy-foondaco-com` e `caddy-foondaco-it` (DOM-T01, «Valore perso»: il primo valore non era stato salvato).
- 25/11/2026: «Roll» di `caddy-foondaco-com` (DOM-T02, «Valore perso»: il valore salvato il 17/11/2026 non valeva, e Cloudflare l'ha rifiutato al primo avvio di Caddy in produzione; esito di DOM-T02, riga E4).

### 3. Record dei server (utente), su ciascuna zona

«DNS» → «Records» → «Add record», nuvola grigia («DNS only»):

| Tipo | Nome | Valore in `foondaco.com` | Valore in `foondaco.it` |
|---|---|---|---|
| A | `@` | `91.108.122.251` | `145.14.158.72` |
| A | `*` | `91.108.122.251` | `145.14.158.72` |
| A | `app` | `91.108.122.251` | `145.14.158.72` |
| A | `admin` | `91.108.122.251` | `145.14.158.72` |
| AAAA | `@` | `2a02:4780:c:f90c::1` | `2a02:4780:d:8458::1` |
| AAAA | `*` | `2a02:4780:c:f90c::1` | `2a02:4780:d:8458::1` |
| AAAA | `app` | `2a02:4780:c:f90c::1` | `2a02:4780:d:8458::1` |
| AAAA | `admin` | `2a02:4780:c:f90c::1` | `2a02:4780:d:8458::1` |

Se Cloudflare, creando la zona, ha importato altri record `A`, `AAAA` o `CNAME` su `@`, `*`, `www`, `app` o `admin` (per esempio quelli del parcheggio di Hostinger), si cancellano. `www` non ha un record proprio: lo copre il jolly. Nelle due zone, il 16–17/11/2026, Cloudflare aveva importato `A @ 2.57.91.91` (parcheggio di Hostinger) e `CNAME www → @` (in `foondaco.it` «Proxied»): cancellati. Ogni record importato «Proxied» che resta (in `foondaco.it` i DKIM di Brevo) va messo «DNS only».

### 4. Email Routing per `dmarc@foondaco.com` (utente, solo zona `foondaco.com`)

I rapporti DMARC di entrambe le zone arrivano a `dmarc@foondaco.com`, inoltrati all'indirizzo di `ADMIN_ALERT_EMAIL` (06 DOM-012, nota di DOM-T01).

1. Menu a sinistra dell'account: «Compute» → «Email Service» → «Email Routing» → **«Onboard Domain»** → zona `foondaco.com` → «Continue». Se compare «This zone is not active», prima si attiva la zona (punto 1.4).
2. «Verify DNS records»: Cloudflare mostra i record che aggiunge, cioè tre `MX` sulla radice (`route1`, `route2`, `route3.mx.cloudflare.net`, con priorità scelte da Cloudflare), un TXT DKIM `cf2024-1._domainkey` per l'inoltro e un TXT SPF `v=spf1 include:_spf.mx.cloudflare.net ~all` sulla radice → **«Activate»**.
3. Nella pagina di Email Routing di `foondaco.com`: «Create address» → «Custom address» `dmarc`, «Action» «Send to an email», «Destination» l'indirizzo di `ADMIN_ALERT_EMAIL` → salva.
4. Cloudflare manda un'email di verifica a quell'indirizzo: si apre il link («Verify email address»).
5. Controllo: Email Routing di `foondaco.com` attivo, la destinazione «Verified» (in «Destination addresses»), l'indirizzo `dmarc@foondaco.com` attivo verso quella destinazione.

Nella versione precedente del pannello lo stesso si fa dalla zona: «Email» → «Email Routing» → «Get started», poi «Add records and enable».

La destinazione deve restare la casella di `ADMIN_ALERT_EMAIL` (06 DOM-012). La variabile c'è sui server da FON-T07b, in `app.env`, `worker.env` e `migrate.env`, e la destinazione di Email Routing coincide: l'utente l'ha confermato il 27/11/2026 per tutti e due i server (esito di FON-T07b, riga E16). A ogni cambio della variabile l'utente controlla di nuovo che la destinazione coincida. Se non coincide, aggiunge la nuova destinazione, la verifica, ci sposta `dmarc@foondaco.com` e rifà la prova del punto 8.2.

### 5. Record di Brevo (utente), su ciascuna zona

Su Brevo: account → «Senders, Domains & Dedicated IPs» → scheda «Domains» → il dominio → «Authenticate» → configurazione manuale («Authenticate the domain yourself»; **non** l'autenticazione automatica con Cloudflare). I valori li dà Brevo per ciascun dominio e si copiano così come sono:

| Tipo | Nome | Valore |
|---|---|---|
| TXT | `@` | il codice di verifica di Brevo (`brevo-code:…`) |
| CNAME (nuvola grigia) | `brevo1._domainkey` | il valore del pannello di Brevo |
| CNAME (nuvola grigia) | `brevo2._domainkey` | il valore del pannello di Brevo |

I valori pubblicati sono in «Valori letti», più sotto. Il DMARC proposto da Brevo (`rua=mailto:rua@dmarc.brevo.com`) **non** si usa: vale quello del punto 7. Brevo non chiede né SPF né MX per autenticare un dominio (punto 6).

### 6. SPF: un solo record per radice (utente)

Un nome può avere un solo record SPF: due record `v=spf1` sullo stesso nome fanno fallire SPF.

| Zona | Record TXT su `@` |
|---|---|
| `foondaco.com` | `v=spf1 include:spf.brevo.com include:_spf.mx.cloudflare.net ~all` — si **modifica** il record creato da Email Routing al punto 4, non se ne aggiunge un secondo |
| `foondaco.it` | `v=spf1 include:spf.brevo.com ~all` |

Da dove viene `include:spf.brevo.com`. Il pannello di Brevo non chiede nessun SPF. L'articolo di Brevo «Authenticate your domain with Brevo (Brevo code, DKIM, DMARC)» (help.brevo.com, articolo 12163873383186, aggiornato il 14/11/2026, letto il 17/11/2026) dice che SPF e MX servono solo con un IP dedicato. Con gli IP condivisi, infatti, il mittente della busta (return-path) è un dominio di Brevo: l'SPF che conta è quello di Brevo, e il DMARC passa grazie al DKIM allineato. L'`include` sta lo stesso nel record perché DOM-012 chiede un SPF «che include il fornitore».

Il valore viene dall'articolo di Brevo «Merge multiple SPF records» (articolo 4414335084434, aggiornato il 19/10/2026), dove l'SPF di Brevo è `v=spf1 include:spf.brevo.com mx ~all`. Il meccanismo `mx` non si copia:
- gli MX di `foondaco.com` sono i server di Cloudflare che ricevono per Email Routing, e non inviano posta come `foondaco.com`;
- `foondaco.it` non ha MX.

Se Brevo cambia il nome del suo `include`, nel pannello o nella documentazione, vale quello nuovo. Controllo: `ssh test dig @1.1.1.1 +short TXT spf.brevo.com` risponde con un record `v=spf1`.

Il record SPF creato da Email Routing si trova in «DNS» → «Records» filtrando i TXT (o cercando `spf1`). Se risulta bloccato da Email Routing (lucchetto), si sblocca dalle impostazioni di Email Routing della zona prima di modificarlo. Controllo: `ssh test dig @1.1.1.1 +short TXT foondaco.com` mostra un solo record che inizia con `v=spf1`.

### 7. DMARC (utente)

| Zona | Tipo | Nome | Valore |
|---|---|---|---|
| `foondaco.com` | TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@foondaco.com` |
| `foondaco.it` | TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@foondaco.com` |
| `foondaco.com` | TXT | `foondaco.it._report._dmarc` | `v=DMARC1` |

L'ultimo record autorizza `foondaco.com` a ricevere i rapporti di `foondaco.it` (RFC 7489 §7.1): senza, i ricevitori non mandano i rapporti della zona di test. Un solo record `_dmarc` per zona: se Cloudflare o Brevo ne hanno già creato uno, si modifica quello.

Per `_dmarc.foondaco.com`, `p=none` diventa `p=quarantine` dopo almeno due settimane di rapporti puliti, al più tardi durante COL-T01 (06 DOM-012). Lo fa l'utente modificando il record, e COL-T01 ne annota la data. La stessa regola vale per `_dmarc.foondaco.it`: 06 §DNS vuole sulla zona di test i record di DOM-012, e i suoi rapporti arrivano anch'essi a `dmarc@foondaco.com`. La lista di COL-T01 controlla tutti e due i record (nota di DOM-T01 in 06, sotto DOM-012).

### 8. Autenticazione su Brevo e prova dell'inoltro (utente)

1. Su Brevo, per ciascun dominio, «Authenticate this email domain» (o «Verify»): entrambi devono risultare autenticati.
2. Dalla propria casella si manda un'email a `dmarc@foondaco.com`: deve arrivare nella casella di `ADMIN_ALERT_EMAIL`.

Chi fa il resto:
- i mittenti su Brevo («Senders, Domains & Dedicated IPs» → «Senders»), uno su `foondaco.com` e uno su `foondaco.it`, li crea l'utente (`AVVIO.md`, «Fuori da GitHub»);
- `EMAIL_FROM` nei `worker.env` dei server lo scrive l'utente in FON-T07b, con l'indirizzo del mittente di quel server;
- la prova di invio con `spf=pass`, `dkim=pass` e `dmarc=pass` è di FON-T10 (joo).

### Valori letti

Record pubblicati, letti da Claude con `ssh test dig @1.1.1.1 …` il 17/11/2026 (esiti in `docs/verifiche/dom-t01-esito.md`). Sono tutti valori pubblici.

Nameserver delle due zone: `jay.ns.cloudflare.com`, `princess.ns.cloudflare.com` (delega vista nel registro `.com` il 16/11/2026 e nel registro `.it` il 17/11/2026; nessun record DS rimasto da Hostinger).

**`foondaco.com`**

| Tipo | Nome | Valore |
|---|---|---|
| A / AAAA | `@`, `*`, `app`, `admin` | `91.108.122.251` / `2a02:4780:c:f90c::1` |
| MX | `@` | `31 route1.mx.cloudflare.net`, `34 route3.mx.cloudflare.net`, `88 route2.mx.cloudflare.net` (Email Routing) |
| TXT | `@` | `v=spf1 include:spf.brevo.com include:_spf.mx.cloudflare.net ~all` |
| TXT | `@` | `brevo-code:deb6e878db29b6ed66e2bd2fc5d772c9` |
| TXT | `cf2024-1._domainkey` | `v=DKIM1; h=sha256; k=rsa; p=…` (chiave di Email Routing, creata da Cloudflare) |
| CNAME | `brevo1._domainkey` | `b1.foondaco-com.dkim.brevo.com` |
| CNAME | `brevo2._domainkey` | `b2.foondaco-com.dkim.brevo.com` |
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@foondaco.com` |
| TXT | `foondaco.it._report._dmarc` | `v=DMARC1` |

**`foondaco.it`**

| Tipo | Nome | Valore |
|---|---|---|
| A / AAAA | `@`, `*`, `app`, `admin` | `145.14.158.72` / `2a02:4780:d:8458::1` |
| TXT | `@` | `v=spf1 include:spf.brevo.com ~all` |
| TXT | `@` | `brevo-code:deb6e878db29b6ed66e2bd2fc5d772c9` |
| CNAME | `brevo1._domainkey` | `b1.foondaco-it.dkim.brevo.com` |
| CNAME | `brevo2._domainkey` | `b2.foondaco-it.dkim.brevo.com` |
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@foondaco.com` |

Il codice di verifica di Brevo è lo stesso per i due domini: Brevo mostra entrambi «Authenticated» (17/11/2026), quindi lo accetta per tutti e due. I valori di `foondaco.it` l'utente li ha letti nel pannello di Brevo il 16/11/2026. Quelli di `foondaco.com` li ha copiati dal pannello nei record, e Claude li ha letti dal DNS. `foondaco.it` non ha record MX: non riceve posta, e i suoi rapporti DMARC vanno a `dmarc@foondaco.com`.

Nota: i record DKIM `CNAME` vanno «DNS only». Con il proxy (nuvola arancione) Cloudflare risponde con i propri indirizzi invece del `CNAME`, e il DKIM non si verifica.

### Punti lasciati ai compiti successivi

- **Intervalli IP dei webhook di Brevo** (06 §Caddy, [VERIFICA] del matcher `@email_webhook_foreign`). Non sono di DOM-T01: li controlla e li annota, con la data, DOM-T02, che scrive il Caddyfile. È una decisione del piano di DOM-T01, annotata anche in 06 accanto al [VERIFICA].
- **IPv6.** I due server hanno IPv6, quindi le zone hanno anche i record `AAAA`, come chiede 06 §DNS: i client IPv6 arriveranno ai server in IPv6. Da controllare in DOM-T02, prima che i server servano traffico vero:
  - HTTPS funziona anche in IPv6 (`curl -6` da fuori);
  - quale IP del client arriva a Caddy e all'app. Con una rete Compose solo IPv4, Docker inoltra le connessioni IPv6 con il suo proxy, e Caddy vedrebbe l'indirizzo del gateway invece di quello del client, da verificare sulla versione installata (Docker 29.9.3). Ne dipendono i limiti per IP (03 ACC-004) e il matcher `remote_ip` del webhook di Brevo;
  - se il firewall di Hostinger (FON-T07a) applica le stesse regole anche a IPv6.
  
  Se l'IP vero dei client IPv6 non arriva, DOM-T02 sceglie fra una rete Compose con IPv6 e la rimozione dei record `AAAA`. Il punto è annotato anche in 06 §DNS.
- **Formato dei token e modulo di Caddy.** I token di DOM-T01 hanno il formato nuovo di Cloudflare, che inizia con `cfut_` ed è più lungo di 50 caratteri. Il codice di `caddy-dns/cloudflare`, letto su GitHub il 17/11/2026, dice:
  - il modulo accetta questo formato dalla v0.2.4 (commit «Handle new CF tokens format (#123)», 23/03/2026), che è anche l'ultima versione;
  - fino alla v0.2.3 accetta solo token da 35 a 50 caratteri.

  Il `Dockerfile` di 06 §Caddy non fissa la versione del modulo, quindi `xcaddy` prende l'ultima. Conviene che DOM-T02 la fissi, non più vecchia della v0.2.4 (`--with github.com/caddy-dns/cloudflare@v0.2.4`): così un'immagine nuova non cambia il modulo da sola.

  Almeno due tipi di errore stampano il token per intero:
  - quello del modulo, «API token '…' appears invalid», che ferma Caddy e finisce nel log del container. Viene da un modulo più vecchio della v0.2.4 o da un valore con caratteri in più o in meno (per esempio troncato, o con un apice solo alla fine). La proposta di nasconderlo (PR #132 di `caddy-dns/cloudflare`) al 17/11/2026 non è unita;
  - quelli di Compose per una riga malformata in `caddy.env`, per esempio «unterminated quoted value …» (un apice aperto e non chiuso) o «unexpected character … in variable name …» (un apice prima del nome). Fermano `/srv/app/dc` prima di Caddy, e la riga del token compare nell'output del comando, anche in quello di `deploy.sh`, quindi nel log del rilascio. Gli apici chiusi e gli spazi attorno al valore, invece, Compose li toglie da sé.

  In quei casi il token è esposto: vale «Token esposto», nella sezione 2. Ne vengono due regole, per DOM-T02 e per ogni avvio di Caddy con un token nuovo o con un'immagine nuova, rotazione compresa:
  - prima dell'avvio si controllano la versione del modulo, a ogni immagine nuova, e la forma del valore in `caddy.env`, a ogni token nuovo. La versione si vede per esempio con `caddy list-modules --versions --skip-standard`, che elenca i moduli aggiunti con la loro versione. La forma la controlla l'utente con i comandi del punto 3 della rotazione, che non stampano il valore;
  - finché Caddy non è partito senza errori, Claude non mostra in chat senza filtro i log di Caddy, l'output dei comandi `/srv/app/dc` che leggono `caddy.env` (`up`, `create`, `run`) e i log dei rilasci falliti. Il filtro sostituisce con un segnaposto le righe che contengono `cfut_` o «appears invalid», e per i comandi sul server gira sul server, dopo `2>&1` (Caddy scrive su stderr). Così il segno dell'errore resta visibile, il token no.

  Il punto è annotato anche in 06 §Caddy.

## Caddy e certificati

### DOM-T02

L'immagine `ghcr.io/jinoesfoo/gestionale-negozi-caddy` si costruisce da `infra/caddy/` (06 §Caddy). Contiene:
- Caddy 2.11.9;
- il modulo DNS `github.com/caddy-dns/cloudflare` v0.2.4, la prima versione che accetta i token di Cloudflare nel formato nuovo (`cfut_`);
- il Caddyfile, copiato dentro l'immagine.

La lista di controllo è `docs/verifiche/dom-t02.md`, gli esiti sono in `docs/verifiche/dom-t02-esito.md`.

#### Revisioni e `infra/versions.env`

Il tag è la versione di Caddy, un trattino e il numero di revisione (06 §Compiti, note (1) e (2) del piano di DOM-T02):
- la revisione cresce a ogni modifica di un file di `infra/caddy/`, anche solo di un commento, e riparte da 1 con una nuova versione di Caddy;
- un tag pubblicato non si ripubblica mai: prima di ogni pubblicazione si controlla che il tag non esista (passo 6 qui sotto; da FON-T08 lo fa la CI, che rilegge il tag subito prima del push);
- `infra/versions.env` ha una riga `NOME=valore` per immagine, senza apici né spazi. Su `main` `CADDY_TAG` è sempre la revisione con il `reverse_proxy`, mai quella di avvio, altrimenti FON-T07b e i rilasci di FON-T08 rimetterebbero in servizio la risposta fissa.

| Tag | Caddyfile | Commit | Digest | Pubblicata | Dove gira |
|---|---|---|---|---|---|
| `2.11.9-1` | di avvio: `respond "In arrivo - {remote_host}" 200` al posto di `reverse_proxy app:3000`, unica riga diversa | `082e5fc` | `sha256:58ad41dca747143904e76c5b1372273ad89443917904d3859f8097103550bc5a` | 24/11/2026 | non più in uso dal 27/11/2026: server di test e produzione fino a FON-T07b |
| `2.11.9-2` | quello del repository, con `reverse_proxy app:3000` | `0aa6289` | `sha256:49f16de0dda82b10c3a9af19c0efa50e16053b6a20a018f3c81b68c820e46ec7` | 25/11/2026 | server di test e produzione, dal 27/11/2026 (FON-T07b) |

Da FON-T08 una revisione nuova va in servizio da sola, con i rilasci: sul server di test con l'unione che la porta, in produzione con il primo `v*` che la contiene («Aggiornare Caddy o il modulo», «Messa in servizio», qui sotto). Nella colonna «Dove gira» vanno quelle due date; quale revisione gira adesso lo dice `ssh test /srv/app/dc ps caddy`, nella colonna «IMAGE» (in produzione `ssh prod`). Sul server di test, dopo l'avvio a mano di un ramo che cambia Caddy, può girare per un po' una revisione di prova, `<tag>-<sha7>`, che in tabella non va. Digest e data della pubblicazione sono nel riepilogo del job `immagini`: se nascono dopo l'unione, li annota l'esito del compito, e qui li porta il compito di yoo che viene dopo.

La revisione di avvio esiste solo in un commit del ramo `dom-t02`, con il Caddyfile di avvio e `CADDY_TAG=2.11.9-1`. Il commit successivo ha rimesso la riga del `reverse_proxy` e `CADDY_TAG=2.11.9-2`. La risposta di avvio mostra a chi chiama il proprio indirizzo, come lo vede Caddy: così si prova che arriva l'indirizzo vero del client, in IPv4 e in IPv6 (06 §DNS).

#### Costruzione e pubblicazione a mano (Claude, su yoo)

Da FON-T08 l'immagine la pubblica la CI, all'unione: a mano si fanno solo i passi da 1 a 5, come prova in fase codice di un'immagine costruita su yoo, e mai i passi 6–8 («Aggiornare Caddy o il modulo», «Messa in servizio», qui sotto).

Dalla cartella del progetto, con `infra/caddy/` uguale al commit da annotare (`git status --short infra/caddy` non stampa nulla). Docker gira fuori dalla sandbox: un comando per riga. `IMG` sta per `ghcr.io/jinoesfoo/gestionale-negozi-caddy:<tag>`, scritto per intero nei comandi.

1. Costruzione: `docker build -t IMG infra/caddy`.
2. Versioni:
   - `docker run --rm IMG caddy version` comincia con `v2.11.9`;
   - `docker run --rm IMG caddy list-modules --versions --skip-standard` elenca un solo modulo non standard, `dns.providers.cloudflare v0.2.4`.
3. Caddyfile nell'immagine: l'impronta di `docker run --rm --entrypoint sha256sum IMG /etc/caddy/Caddyfile` è uguale a quella di `git show <commit>:infra/caddy/Caddyfile | sha256sum`. Poi:
   - confronto byte per byte con il file del ramo: `docker run --rm --network none -v ./infra/caddy/Caddyfile:/ramo/Caddyfile:ro --entrypoint cmp IMG /etc/caddy/Caddyfile /ramo/Caddyfile` non stampa nulla;
   - dalla seconda revisione in poi, la differenza dalla revisione precedente: `docker run --rm --network none -v ./infra/caddy/Caddyfile:/ramo/Caddyfile:ro --entrypoint diff ghcr.io/jinoesfoo/gestionale-negozi-caddy:<tag precedente> /etc/caddy/Caddyfile /ramo/Caddyfile` stampa solo le righe cambiate, ed esce con 1. Fra `2.11.9-1` e `2.11.9-2` la riga è una sola, la 36: `respond "In arrivo - {remote_host}" 200` → `reverse_proxy app:3000` (esito, riga F5).
4. Configurazione, senza rete e con valori finti: `docker run --rm --network none -e BASE_DOMAIN=prova.invalid -e ACME_EMAIL=prova@prova.invalid -e CF_API_TOKEN=cfut_<40 x> IMG caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile` risponde «Valid configuration».
   - `<40 x>` sono quaranta lettere `x`.
   - Il token finto deve avere la forma che il modulo accetta: `cfut_` o `cfat_`, poi da 32 a 256 caratteri fra lettere, cifre, `_` e `-`. Con un valore di un'altra forma il modulo si ferma con «appears invalid» e stampa il valore.
   - Questo comando lo lancia l'utente nel suo terminale: contiene un token finto della forma `cfut_…`, e Claude Code lo fa girare nella sandbox, dove Docker non si raggiunge (prova del 24/11/2026). I valori sono finti: l'uscita si può incollare in chat.
5. Prova del filtro dei registri: `docker run --rm --network none -v ./tests/infra/caddy-log:/prova:ro IMG sh /prova/prova.sh` finisce con `Prove: 16, come attese: 16, diverse: 0`.
6. Il tag non esiste ancora: `docker manifest inspect IMG` deve fallire, senza mostrare un manifest. Se un manifest c'è, non si pubblica: si usa una revisione nuova.
7. Pubblicazione: `docker push IMG`. Il digest dell'ultima riga va nella tabella qui sopra. Se GHCR rifiuta per l'accesso («unauthorized», «denied»), l'utente rifà su yoo `docker login ghcr.io -u jinoesfoo` con il suo token `write:packages`.
8. Dopo la prima pubblicazione del pacchetto, l'utente fa i tre passi di «Collegamento dei pacchetti al repository» (sezione «Accesso a GHCR dai server»), con una schermata per passo.

#### Filtro del token

Vale finché Caddy non è partito senza errori su un server, dopo un'immagine nuova o un token nuovo (06 §Caddy, nota (4) del piano di DOM-T02). In quel periodo Claude legge l'uscita di ogni comando `/srv/app/dc` (tranne `config --no-env-resolution`) e i log di Caddy solo attraverso il filtro. Il filtro gira sul server, dopo `2>&1`, e il comando comincia con `set -o pipefail;`, così l'esito resta quello di `dc` e non quello del filtro:

```bash
ssh test 'set -o pipefail; /srv/app/dc up -d caddy 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
```

Il filtro sostituisce ogni riga che contiene `cfut_`, `cfat_`, `CF_API_TOKEN` o «appears invalid». Così il segno dell'errore resta visibile, e il token no.

Una riga sostituita vuol dire che un errore (del modulo DNS o di Compose) ha scritto il token. Allora ci si ferma: vale «Token esposto» (sezione «DNS ed email», punto 2), e la causa si toglie prima di riprovare.

Prova del filtro sul server, con righe finte (la prima riga esce uguale, le altre quattro sostituite):

```bash
ssh test 'set -o pipefail; printf "%s\n" "riga normale" "x cfut_finto" "x cfat_finto" "CF_API_TOKEN=finto" "token appears invalid" | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
ssh test 'set -o pipefail; false | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/" && echo esito-zero || echo esito-diverso-da-zero'
```

Il secondo comando deve rispondere `esito-diverso-da-zero`.

#### Preparazione di un server (Claude, come `deploy`)

Prima il server di test, poi la produzione: lì si scrive `prod` al posto di `test`, e ogni comando verso `prod` lo conferma l'utente. Fino al primo avvio si usano solo comandi che non caricano il progetto.

1. Controlli:
   - `ssh test docker ps -a` e `ssh test docker volume ls`: nessun container Caddy, nessun volume `app_caddy_data` né `app_caddy_config`;
   - `ssh test ss -ltnu`: nessun ascolto sulle porte 80 e 443 TCP né sulla 443 UDP;
   - `ssh test rsync --version`: `rsync` c'è (altrimenti al passo 3 si usa `scp -r`);
   - rotta e indirizzo IPv6 statici: vedi «IPv6» qui sotto.
2. `ssh test docker pull ghcr.io/jinoesfoo/gestionale-negozi-caddy:2.11.9-1`: il digest è quello della tabella.
3. Copia di `infra/` del commit corrente, con `git status --short --ignored infra` vuoto:
   - copia: `rsync -rlpt --delete infra/ test:/srv/app/infra/`;
   - controllo: `rsync -rlpcn --delete --itemize-changes infra/ test:/srv/app/infra/` non stampa nulla;
   - rete `edge` con IPv6 nella copia: `ssh test grep -c enable_ipv6 /srv/app/infra/compose.yml` risponde `1`.

   Il commit si annota nell'esito.
4. `/srv/app/.env`: `ssh test 'printf "CADDY_TAG=2.11.9-1\nAPP_TAG=bootstrap\nPOSTGRES_TAG=bootstrap\n" > /srv/app/.env'`, poi `ssh test cat /srv/app/.env`.
   - Se il controllo automatico di Claude Code ferma la lettura, perché il file si chiama `.env` (è successo il 24/11/2026), si controlla per impronta: `ssh test sha256sum /srv/app/.env` deve dare `35bf9ab9919ab65b0bcfcaca716b26375a60bf251db82acf2eaed672d7496d4e`, la stessa di `printf "CADDY_TAG=2.11.9-1\nAPP_TAG=bootstrap\nPOSTGRES_TAG=bootstrap\n" | sha256sum` su yoo.
   - Proprietario: `ssh test 'stat -c "%U %a %F" /srv/app/.env'` risponde `deploy 664 regular file`.
   - I tre tag servono a Compose per caricare il progetto, anche per un solo servizio (FON-002).
   - `POSTGRES_TAG` l'ha aggiornato OPS-T01a (`18.7-1`), `CADDY_TAG` FON-T07b (`2.11.9-2`, 27/11/2026). `APP_TAG=bootstrap` è rimasto fino al primo rilascio di FON-T08 su quel server: è il tag dell'immagine dell'app pubblicata da FON-T07b.
   - Da FON-T08 il file lo scrive solo `deploy.sh`, a ogni rilascio, in modo atomico: un file nuovo, `.env.nuovo`, poi `mv`. Ha tre righe, `APP_TAG=<sha>`, `CADDY_TAG=…` e `POSTGRES_TAG=…`, in quest'ordine, con i tag del `versions.env` dell'immagine, e permessi 600: `stat` risponde `deploy 600 regular file`. Le impronte e i permessi 664 scritti qui, in OPS-T01a e in FON-T07b valgono quindi solo per i file scritti a mano, prima del primo rilascio di quel server («Rilasci automatici (FON-T08)», «`deploy.sh`»).
   - A mano il file si scrive solo su un server che non ha ancora avuto un rilascio: `deploy.sh` lo vuole trovare, insieme a `infra/` («Rilasci automatici (FON-T08)», «Un server nuovo»).
   - Il file contiene solo tag, non segreti.
5. `/srv/app/deploy-env`: `ssh test 'printf "test\n" > /srv/app/deploy-env'` (in produzione `prod`). Da qui `/srv/app/dc` sceglie `compose.test.yml` o `compose.prod.yml`, e `deploy.sh` non lo tocca mai.
   - Controllo: `ssh test cat /srv/app/deploy-env`, oppure per impronta, come al passo 4: `ssh test sha256sum /srv/app/deploy-env` dà `f2ca1bb6c7e907d06dafe4687e579fce76b37e4e93b7605022da52e6ccc26fd2` per `test` e `49d5c577f2810d67653c0031933534b8ce82dffe4676bd0222af797d379fc9fd` per `prod` (`printf "test\n" | sha256sum` su yoo).
6. `/srv/app/dc`: `ssh test install -m 755 /srv/app/infra/scripts/dc /srv/app/dc`. Controlli:
   - `ssh test cmp /srv/app/infra/scripts/dc /srv/app/dc` non stampa nulla;
   - `ssh test 'stat -c "%U %a %F" /srv/app/dc'` risponde `deploy 755 regular file`. Il formato va fra virgolette dentro gli apici: senza, la shell del server lo divide in tre parole.

   È una copia, non un collegamento: resta usabile anche se `/srv/app/infra` si rompe. FON-T08 cambia lo script (il blocco) e lo reinstalla su ciascun server insieme a `/srv/app/deploy.sh`, dai file di yoo, con `scp` e `install -m 755` («Rilasci automatici (FON-T08)», «Installare `dc` e `deploy.sh`»). Dopo il primo rilascio `/srv/app/infra/scripts/dc` è quello del commit rilasciato, che sul server di test può essere di un ramo: per questo da lì `dc` non si reinstalla più. Su un server nuovo, prima del primo rilascio, questo passo resta com'è.
7. L'utente scrive i file di ambiente: «File di ambiente dei server», sottosezione DOM-T02.
8. Prova del filtro sul server (sopra).

#### Avvio e controlli sul server (Claude)

- Avvio, attraverso il filtro: `ssh test 'set -o pipefail; /srv/app/dc up -d caddy 2>&1 | sed -E "…"'`, con l'espressione di sed del filtro scritta per intero.
  - Si avvia solo il servizio `caddy`, sempre con Compose e mai con un `docker run`.
  - Così lo stato ACME vive dal primo giorno nel volume `app_caddy_data`, che FON-T07b riusa. Let's Encrypt limita i certificati uguali a 5 ogni 7 giorni.
- Stato, attraverso il filtro: `ssh test 'set -o pipefail; /srv/app/dc ps 2>&1 | sed -E "…"'`. Poi `ssh test docker ps -a` e `ssh test docker volume ls`.
- Log, attraverso il filtro: `ssh test 'set -o pipefail; /srv/app/dc logs --no-color caddy 2>&1 | sed -E "…"'`. Attesi:
  - «certificate obtained successfully» per la radice e per il jolly, dall'emittente `acme-v02.api.letsencrypt.org`;
  - per `srv0`, la voce «server running» con `"protocols":["h1","h2"]`;
  - nessuna voce «enabling HTTP/3 listener».

  Il server dei reindirizzamenti della porta 80 (`remaining_auto_https_redirects`) elenca i protocolli predefiniti. Senza TLS però non li avvia, e lo dice con gli avvisi «HTTP/2 skipped because it requires TLS» e «HTTP/3 skipped because it requires TLS».
- Dopo una partenza senza errori, i certificati nel volume: `ssh test /srv/app/dc exec caddy ls /data/caddy/certificates/acme-v02.api.letsencrypt.org-directory`. Ci sono la radice e il jolly (`wildcard_.` davanti al dominio).
- Se l'emissione fallisce, non si ricrea il container in ciclo e non si cancella il volume. Caddy riprova da solo e, dopo un errore, prova con l'ambiente di prova di Let's Encrypt, che non consuma i limiti. Si legge la causa nel log (attraverso il filtro), la si toglie, poi si fa un solo `/srv/app/dc up -d --force-recreate caddy` (attraverso il filtro).
- Configurazione e porte:
  - `ssh test /srv/app/dc config --no-env-resolution`: il servizio `caddy` pubblica 80 e 443 solo in TCP;
  - `ssh test ss -lnu`: nessun ascolto UDP sulla 443.

#### Prove dall'altro server (Claude)

Il server di test si prova da `prod`, la produzione da `test`. Qui sotto c'è l'esempio per il server di test: per la produzione si scambiano i nomi e si usano `foondaco.com` e `91.108.122.251`.

- Certificati, per la radice, `www`, `app`, `admin` e un nome inventato del jolly (`prova-dom-t02`): `ssh prod 'openssl s_client -connect 145.14.158.72:443 -servername app.foondaco.it </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -ext subjectAltName -dates'`.
  - Atteso: per la radice il certificato di `foondaco.it`, per gli altri `*.foondaco.it`.
  - Emittente Let's Encrypt, senza «STAGING», e valido oggi.
- HTTP/2 senza `Alt-Svc`: `ssh prod curl -sI --http2 -4 https://foondaco.it/api/health`, e lo stesso con `-6`. Atteso `HTTP/2 200`, nessuna intestazione `alt-svc`.
- HSTS: nelle intestazioni della radice, di `app.` e di `prova-dom-t02.`, `strict-transport-security: max-age=31536000; includeSubDomains`.
- Porta 80: `ssh prod curl -sI -4 http://foondaco.it/`, e lo stesso con `-6`. Atteso `308` in tutti e due i casi, con `Location: https://foondaco.it/`.
- Indirizzo del client: `ssh prod curl -s -4 https://foondaco.it/`, e lo stesso con `-6`. Atteso `In arrivo - <indirizzo di prod>` (in IPv4 e in IPv6).
- Webhook email da un indirizzo che non è di Brevo: `ssh prod 'curl -s -o /dev/null -w "%{http_code}\n" -4 https://foondaco.it/api/webhooks/email'`.
  - Lo stesso con `www.foondaco.it` e con `-6`.
  - Atteso `403` in tutti e quattro i casi.
- Nome fuori dai certificati: `ssh prod curl -sv --resolve esempio.invalid:443:145.14.158.72 https://esempio.invalid/`. Atteso: un errore TLS, nessuna risposta HTTP.
- Rete e host dopo l'avvio, sul server provato:
  - `ssh test docker network inspect app_edge` ha `EnableIPv6` vero e una sottorete `fd…/64`;
  - `ssh test docker network inspect app_internal` ha `EnableIPv6` falso;
  - `ssh test sysctl net.ipv6.conf.all.forwarding` risponde `1`;
  - `ssh test ip -6 route show default` e `ssh test ip -6 addr show scope global` sono uguali a prima dell'avvio.

#### IPv6

Decisione del piano di DOM-T02 (06 §DNS): la rete `edge` di `infra/compose.yml` ha `enable_ipv6: true`, la rete `internal` resta solo IPv4, e i record `AAAA` restano.
- Con una rete solo IPv4, Docker 29 inoltra le connessioni IPv6 con `docker-proxy`. Caddy vedrebbe allora l'indirizzo del gateway, uguale per tutti i client IPv6: ne dipendono i limiti per IP (03 ACC-004) e il matcher `remote_ip` del webhook.
- Con IPv6 sulla rete, Docker fa solo NAT di destinazione e l'indirizzo vero arriva a Caddy. All'app arriva in `x-forwarded-for`, che Caddy scrive da sé, ignorando quello mandato dal client, finché nel Caddyfile non c'è `trusted_proxies`.
- La sottorete (ULA, /64) la assegna Docker. `/etc/docker/daemon.json` non cambia.

Precondizione sull'host: creando la rete Docker accende l'inoltro IPv6, e con l'inoltro acceso il kernel ignora gli annunci dei router. Per questo la rotta IPv6 predefinita e l'indirizzo del server devono essere statici. Controllo dell'utente, prima del primo avvio di Caddy su un server e in ogni ricostruzione (08 OPS-046):
- `ssh test-admin ip -6 route show default` contiene `proto static`;
- `ssh test-admin ip -6 addr show scope global` mostra l'indirizzo con `valid_lft forever` e senza `dynamic`.

Fatto il 24/11/2026 su entrambi i server, con esito positivo. Se non fosse così, prima dell'avvio l'utente rende statici indirizzo e rotta nella configurazione di netplan.

Brevo non pubblica indirizzi IPv6 per i webhook: una sua chiamata in IPv6 riceverebbe 403.

#### Firewall di Hostinger

Le regole sono quelle di «Firewall di Hostinger (FON-T07a)». Controllo di DOM-T02, riga A2 dell'esito:
- **Attivazione.** Il gruppo di regole (`gestionale-base`) si accende su ciascuna VPS con l'interruttore accanto al suo nome, nella pagina «Sicurezza» → «Firewall» della VPS. Non basta che il gruppo esista e compaia nella pagina. Il 24/11/2026 l'interruttore era spento su tutte e due le VPS. L'ha acceso l'utente il 24/11/2026, prima sul server di test e poi in produzione. Il pannello avverte che l'attivazione può richiedere fino a 5 minuti.
- **Prova che è acceso**, dall'altro server: `nc -z -v -w 5 <indirizzo> 22` risponde, in IPv4 e in IPv6, e `ping -4` non risponde. Al controllo di DOM-T02 non rispondeva nemmeno `ping -6`; dal 27/11/2026 risponde, per la regola ICMPv6 (FON-T07b, riga D8). Con l'interruttore spento risponde anche `ping -4`.
- **Porte senza ascolto.** Su questi server una porta consentita, ma senza niente in ascolto, non rifiuta la connessione: va in timeout, come una porta bloccata. Succedeva alle porte 80 e 443 prima dell'avvio di Caddy, anche con il firewall di Hostinger spento e con ufw che le consente (esito, riga A2). Quindi un timeout sulle porte 80 e 443 non dice se le blocca un firewall o se Caddy non è in ascolto: prima si controlla Caddy, con `/srv/app/dc ps`.
- **IPv6 e ICMP.** Le regole valgono anche per IPv6. ICMPv6 in ingresso passa: lo accetta la quarta regola, aggiunta il 27/11/2026 (FON-T07b, riga D6). ICMP in IPv4 in ingresso non passa: nessuna regola lo accetta, e la quinta scarta tutto il resto. Passano invece le risposte al traffico che parte dal server: ping, DNS, HTTPS verso Let's Encrypt, Cloudflare e GHCR.
- **Rischio per le connessioni IPv6.** In IPv6 i router non spezzano i pacchetti troppo grandi per un tratto del percorso. Li scartano, e al server mandano un messaggio ICMPv6 «Packet Too Big», da cui il server impara la misura giusta: è la scoperta della MTU del percorso (PMTUD).
  - Se il firewall scarta questi messaggi, con un client che ha un tratto di rete più stretto di 1500 byte (un tunnel, una VPN, alcune linee) la connessione si apre, ma i pacchetti grandi non arrivano: per esempio il certificato TLS o una pagina. Il client resta in attesa.
  - In IPv6, dal 27/11/2026, la quarta regola accetta ICMPv6 da qualsiasi origine, quindi anche «Packet Too Big». È il rimedio della nota della revisione di DOM-T02 (06 §DNS), deciso dall'utente il 26/11/2026 («Primo avvio completo (FON-T07b)», «Prima dei server», punto 2). Il passaggio di «Packet Too Big» non si prova direttamente: `ping -6`, che risponde (FON-T07b, riga D8), prova che la regola è attiva.
  - In IPv4 il rischio resta: lo stesso ruolo lo hanno i messaggi ICMP «Fragmentation Needed», e nessuna regola accetta ICMP in IPv4. Così `ping -4` resta la prova che il firewall è acceso (FON-T07b, riga D7).
  - Se qualcuno segnala pagine che si bloccano solo da certe reti, si controlla prima questo.

#### Intervalli dei webhook di Brevo

`not remote_ip 1.179.112.0/20 172.246.240.0/20` nel Caddyfile: solo IPv4.

La fonte è l'articolo del centro assistenza di Brevo «Brevo IP ranges: List of publicly exposed services» (help.brevo.com, articolo 15127404548498), sezione «Webhook IP ranges». Il contenuto risulta modificato il 9/9/2026; il controllo è del 26/11/2026, fatto dall'utente nel browser, con la schermata della sezione «Webhook IP ranges»: intervalli invariati, gli stessi del Caddyfile. Vale per i webhook di marketing, transazionali e delle automazioni.

Non si usa la pagina per sviluppatori «Secure webhook calls»: rimanda per errore all'articolo 208848409, che elenca gli indirizzi da cui Brevo invia le email.

Come ripetere il controllo: si apre l'articolo e si confrontano gli intervalli della sezione «Webhook IP ranges» con la riga `not remote_ip` del Caddyfile. Si ripete a ogni nuova revisione dell'immagine di Caddy; quello prima di FON-T07b, che registra il webhook su Brevo, è stato fatto il 26/11/2026.

Se gli intervalli sono cambiati serve una revisione nuova dell'immagine: al controllo di FON-T07b l'avrebbe fatta FON-T07b (`specs/README.md`, FON-T10); dopo, un compito aperto apposta. La revisione cambia:
- il Caddyfile;
- la costante `BREVO_WEBHOOK_RANGES` di `tests/unit/infra/caddy.test.ts`;
- 06 §Caddy.

La data del controllo si aggiorna qui.

#### Aggiornare Caddy o il modulo

- **Versione nuova di Caddy.** Si cambiano le due righe `FROM` di `infra/caddy/Dockerfile`, con lo stesso numero, e `CADDY_TAG` diventa `<versione>-1`. Poi si seguono le note della versione e si costruisce, si controlla e si pubblica come sopra (da FON-T08 la pubblicazione la fa la CI: «Messa in servizio», qui sotto).
- **Versione nuova del modulo.** Si cambia la riga di xcaddy, mai sotto la v0.2.4, e la revisione cresce di 1. Prima si controlla, nel codice del modulo, che la forma dei token accettata comprenda ancora quella dei token in `caddy.env` (sezione «DNS ed email», punto 2, rotazione, passo 3).
- **Messa in servizio.** Fino a FON-T08 la costruzione e la pubblicazione si fanno a mano, come sopra. Da FON-T08 le fa la CI, all'unione su `main`, e non sovrascrive mai un tag esistente (job `immagini` di `deploy-test.yml`: «Rilasci automatici (FON-T08)», «I due flussi»):
  - se il tag di `CADDY_TAG` manca su GHCR, la CI costruisce l'immagine, controlla che `caddy list-modules --versions --skip-standard` mostri `dns.providers.cloudflare` alla v0.2.4 o successiva (la riga va in un'annotazione e nel riepilogo del job) e che `caddy validate` riesca con valori finti, poi la pubblica; se il tag c'è già e i file di `infra/caddy/` o la riga di `CADDY_TAG` sono cambiati, il job fallisce, e si alza la revisione;
  - per questo da FON-T08 i passi 6–8 di «Costruzione e pubblicazione a mano» non si fanno più: un tag pubblicato a mano prima dell'unione la farebbe fallire. I passi 1–5 restano la prova in fase codice di un'immagine costruita su yoo (D16, 01, note del piano di FON-T08);
  - `deploy.sh` mette in servizio la revisione con il rilascio che la porta: sul server di test all'unione, in produzione con il primo `v*` che la contiene. Per provarla sul server di test prima dell'unione si usa l'avvio a mano del ramo, che costruisce e pubblica l'immagine con il tag `<tag>-<sha7>`, mai con quello di `versions.env`;
  - a ogni immagine nuova su un server valgono ancora le regole di 06 §Caddy: la versione del modulo la controlla la CI prima del push; l'uscita dei comandi del rilascio passa dal filtro del registro di `deploy.sh`, che nasconde anche le righe del token; il log di Caddy e l'uscita dei comandi `/srv/app/dc` che Claude lancia a mano passano dal filtro del token finché Caddy non riparte senza errori («Filtro del token», sopra).

#### Punti lasciati da DOM-T01

La sezione «DNS ed email (DOM-T01)», «Punti lasciati ai compiti successivi», aveva lasciato a DOM-T02 tre punti. Esito di ciascuno:
- **Intervalli IP dei webhook di Brevo:** controllati e scritti nel Caddyfile («Intervalli dei webhook di Brevo», qui sopra).
- **IPv6:** rete `edge` con IPv6 («IPv6», qui sopra). Le prove in IPv6 e quelle sull'indirizzo del client sono in `docs/verifiche/dom-t02-esito.md`. Il firewall di Hostinger copre anche IPv6. Al controllo di DOM-T02 ICMP e ICMPv6 in ingresso non passavano (esito, riga A2); dal 27/11/2026 passa ICMPv6, non ICMP in IPv4 (FON-T07b, riga D6; «Firewall di Hostinger», qui sopra).
- **Formato dei token e modulo di Caddy:** il modulo è fissato alla v0.2.4 nel Dockerfile, e lo controlla `tests/unit/infra/caddy.test.ts`. La forma del valore in `caddy.env` la controlla l'utente («File di ambiente dei server», DOM-T02), il token passa dal filtro qui sopra.

### FON-T07b

FON-T07b mette in servizio su ciascun server la revisione `2.11.9-2`, quella con `reverse_proxy app:3000`, già pubblicata da DOM-T02 (tabella di «Revisioni e `infra/versions.env`», qui sopra). Il Caddyfile non cambia: gli intervalli di Brevo, ricontrollati il 26/11/2026, sono gli stessi («Intervalli dei webhook di Brevo», qui sopra), quindi non serve una revisione nuova, e `CADDY_TAG` di `infra/versions.env` resta `2.11.9-2`. Sul server cambia solo `CADDY_TAG` in `/srv/app/.env`, da `2.11.9-1` a `2.11.9-2`: `APP_TAG=bootstrap` e `POSTGRES_TAG=18.7-1` ci sono già (DOM-T02, OPS-T01a). La lista di controllo è `docs/verifiche/fon-t07b.md`, le cui righe (E4, E32, …) sono le sigle usate qui; gli esiti vanno in `docs/verifiche/fon-t07b-esito.md`.

Caddy cambia per ultimo, al passo 8 di «Primo avvio completo (FON-T07b)», quando `app` e `worker` sono già in esecuzione: fino ad allora risponde la revisione di avvio. Per il server è un'immagine nuova, quindi valgono le regole di 06 §Caddy («Aggiornare Caddy o il modulo», qui sopra):
- prima del passaggio si controlla la versione del modulo DNS nell'immagine (E5);
- dal passo 2 al passo 8 (righe da E3 a E36) ogni comando `/srv/app/dc` passa dal filtro del token («Filtro del token», qui sopra), anche quando sta dentro uno script di controllo: allora passa dal filtro l'uscita dello script. Dopo E36, su quel server, il filtro non serve più.

I certificati restano quelli del volume `app_caddy_data`: il container ricreato con l'immagine nuova li ritrova, e Caddy non ne chiede di nuovi. Lo provano le impronte lette dall'altro server prima (E7) e dopo (F1), e il log di Caddy (E36).

#### Passaggio alla `2.11.9-2` (Claude, come `deploy`)

Prima il server di test, poi la produzione: lì si scrive `prod` al posto di `test`, e le prove dall'altro server partono da `test`. Ogni comando verso `prod` lo conferma l'utente, uno alla volta, anche quando prova il server di test. Nei comandi `/srv/app/dc` il filtro del token è scritto per intero, come in «Filtro del token», qui sopra: si lanciano così come sono.

Al passo 2 di «Primo avvio completo (FON-T07b)»:

1. Immagine (E4): `ssh test docker pull ghcr.io/jinoesfoo/gestionale-negozi-caddy:2.11.9-2`. Riuscito, con il digest della tabella, `sha256:49f16de0dda82b10c3a9af19c0efa50e16053b6a20a018f3c81b68c820e46ec7`.
2. Modulo (E5): `ssh test docker run --rm ghcr.io/jinoesfoo/gestionale-negozi-caddy:2.11.9-2 caddy list-modules --versions --skip-standard` elenca un solo modulo non standard, `dns.providers.cloudflare v0.2.4`. Il comando nomina l'immagine con il suo tag, senza Compose: `/srv/app/dc` prenderebbe ancora la `2.11.9-1` di `/srv/app/.env`. Non legge `caddy.env`, quindi non può stampare il token.
3. Filtro (E6): i due comandi di prova di «Filtro del token», qui sopra (in produzione con `prod`). Del primo la riga normale esce uguale e le altre quattro escono sostituite; il secondo risponde `esito-diverso-da-zero`: con `set -o pipefail;` un comando che fallisce dà un esito diverso da 0 anche passando dal filtro.
4. Certificati serviti oggi (E7), dall'altro server: la radice e il jolly, chiesto con `app.`. Per il server di test:
   ```bash
   ssh prod 'openssl s_client -connect 145.14.158.72:443 -servername foondaco.it </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256 -subject -issuer -dates'
   ssh prod 'openssl s_client -connect 145.14.158.72:443 -servername app.foondaco.it </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256 -subject -issuer -dates'
   ```
   Per la produzione gli stessi da `test`, con `91.108.122.251`, `foondaco.com` e `app.foondaco.com`. Attesi:
   - il primo con `subject=CN=foondaco.it`, il secondo con `subject=CN=*.foondaco.it` (in produzione `foondaco.com`);
   - due impronte (`sha256 Fingerprint=…`), da annotare nell'esito;
   - emittente Let's Encrypt, senza «STAGING»;
   - validità (`notBefore` e `notAfter`, in ora di Greenwich): sul server di test dal 24/11/2026 al 22/02/2027, in produzione dal 25/11/2026 al 23/02/2027.

Al passo 8, dopo E31:

5. Impronta prima (E32): `ssh test sha256sum /srv/app/.env` dà `8a2d6107735a3ace05a65c19438bffb9185ece5c0cd93050562a853237c38889`, l'impronta delle tre righe di OPS-T01a: `CADDY_TAG=2.11.9-1`, `APP_TAG=bootstrap`, `POSTGRES_TAG=18.7-1`. Con un'altra impronta ci si ferma: il file non è quello da cui il passaggio parte.
6. Il file riscritto (E33): tutte e tre le righe, con la sola `CADDY_TAG` cambiata; poi l'impronta e il proprietario.
   ```bash
   ssh test 'printf "CADDY_TAG=2.11.9-2\nAPP_TAG=bootstrap\nPOSTGRES_TAG=18.7-1\n" > /srv/app/.env'
   ssh test sha256sum /srv/app/.env
   ssh test 'stat -c "%U %a %F" /srv/app/.env'
   ```
   L'impronta è `19fe598dd1bc970635755ab5a22db42ab741991ee041a4be4e548dfe6fd63dd1`, la stessa di `printf "CADDY_TAG=2.11.9-2\nAPP_TAG=bootstrap\nPOSTGRES_TAG=18.7-1\n" | sha256sum` su yoo. `stat` risponde `deploy 664 regular file`: il `>` riscrive il contenuto e lascia proprietario e permessi. Il file contiene solo i tag delle immagini; da FON-T08 lo riscrive `deploy.sh` a ogni rilascio.
7. Avvio (E34): `ssh test 'set -o pipefail; /srv/app/dc up -d 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. Esito 0, nessuna riga nascosta dal filtro. Compose ricrea solo `caddy`; `pgbackrest-init` può ripartire e finire subito, con il file indicatore.
8. Stato (E35): `ssh test 'set -o pipefail; /srv/app/dc ps 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. `caddy` con l'immagine `ghcr.io/jinoesfoo/gestionale-negozi-caddy:2.11.9-2`, «Up»; `postgres`, `app` e `worker` «Up» da prima di E34, cioè non ricreati.
9. Log di Caddy (E36): `ssh test 'set -o pipefail; /srv/app/dc logs --no-color caddy 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. È il log del container ricreato in E34, che parte dalla ricreazione: il container vecchio non c'è più. Attesi:
   - nessun rilascio di certificati, cioè nessuna voce «obtaining certificate» né «certificate obtained successfully»: Caddy usa quelli del volume `app_caddy_data`;
   - per `srv0`, la voce «server running» con `"protocols":["h1","h2"]`;
   - nessuna riga nascosta dal filtro e nessun errore (nessuna voce con `"level":"error"`). Gli avvisi «HTTP/2 skipped because it requires TLS» e «HTTP/3 skipped because it requires TLS», del server dei reindirizzamenti della porta 80, sono attesi («Avvio e controlli sul server», qui sopra).

   Da qui, su questo server, il filtro non serve più.

Al passo 9:

10. Certificati invariati (F1): i due comandi del punto 4. Le stesse impronte e le stesse date di E7: nessun certificato nuovo.

Se un esito non è quello atteso ci si ferma, e il passo successivo si decide con l'utente. Per tornare alla revisione di avvio bastano `/srv/app/.env` riscritto con `CADDY_TAG=2.11.9-1` (l'impronta di E32) e un `up -d` attraverso il filtro: il volume dei certificati resta lo stesso.

Passaggio alla `2.11.9-2` su ciascun server, con la data:

| Server | Passaggio (E33–E36) | Certificati invariati (F1) |
|---|---|---|
| test | 27/11/2026 | 27/11/2026 |
| produzione | 27/11/2026 | 27/11/2026 |

#### Keep-alive fra Caddy e l'app

Caddy tiene aperte le connessioni inattive verso l'app per 2 minuti: è il `keepalive` predefinito del trasporto http di `reverse_proxy`, che il Caddyfile non cambia. Node, da solo, le chiude dopo 5 secondi. Se Caddy riusa una connessione proprio mentre Node la chiude, una richiesta che Go non ripete da sé, come il POST di un webhook, riceve un 502.

Il rimedio l'ha deciso l'utente il 26/11/2026, dentro FON-T07b (01, note del piano, «Keep-alive fra Caddy e l'app»): `ENV KEEP_ALIVE_TIMEOUT=125000` nella fase finale del `Dockerfile` dell'app. Node tiene una connessione inattiva per 125 secondi, più dei 120 di Caddy: così chiude sempre prima Caddy, e il Caddyfile non cambia. La riga la vincola il test `06§Caddy` di `tests/unit/infra/dockerfile.test.ts`.

[VERIFICA] del 26/11/2026, su Next 16.4.6 e Node 24.22.3, le versioni dell'immagine:
- il `server.js` di Next in modalità standalone legge `KEEP_ALIVE_TIMEOUT` e lo passa a `server.keepAliveTimeout`;
- una connessione rimasta inattiva per 95 secondi, oltre `headersTimeout` (60 s), risponde ancora alla richiesta successiva: `headersTimeout` non va toccato.

Prove:
- B6: nell'ambiente dell'immagine c'è `KEEP_ALIVE_TIMEOUT=125000` («Primo avvio completo (FON-T07b)», «Immagine dell'app `bootstrap`»);
- E31: la risposta di `/api/health`, chiesta dall'interno del container `app` con `fetch` di Node, che tiene la connessione aperta, ha l'intestazione `keep-alive` con `timeout=125`: Node chiude una connessione inattiva dopo 125 secondi, cioè dopo Caddy. È la stessa richiesta di E30, con il comando del passo 7 di «Primo avvio completo (FON-T07b)». Con `timeout=5` l'immagine non ha la variabile: ci si ferma.

## Archivi S3 (OPS-T03)

Specifica: 08 OPS-004 (la parte delle chiavi), OPS-005, OPS-007, OPS-008, OPS-009 e il compito OPS-T03. Lista di controllo: `docs/verifiche/ops-t03.md`, le cui righe (A1–K5) sono le sigle usate qui. Esiti: `docs/verifiche/ops-t03-esito.md`.

Fornitore: **Hetzner Object Storage**, console https://console.hetzner.com. Una coppia di chiavi Hetzner vale per tutti i bucket del suo progetto. Per questo ogni unità ha un progetto suo, e le chiavi di sola lettura stanno in un progetto senza bucket (08 OPS-007). La sola lettura la dà la policy del bucket dei backup di produzione (08, [VERIFICA] di OPS-T03).

Serve un account Hetzner dell'utente (`AVVIO.md`, «Fuori da GitHub»): si crea su https://accounts.hetzner.com/login → «Register Now», con la valuta EUR, e si protegge con l'autenticazione a due fattori («Settings» → «Two-factor authentication»), con numero cliente e recovery key nel gestore di password. Object Storage ha un prezzo base per account, non per progetto: 6,49 € al mese più IVA (0,0104 € l'ora, fino a quel tetto), con 1 TB di spazio e 1 TB di traffico in uscita compresi, per tutti i bucket insieme. Oltre, lo spazio costa 0,0087 € l'ora per TB e il traffico in uscita 1 € per TB, IVA esclusa; caricamenti, traffico interno e richieste non si pagano. Si paga ogni ora in cui esiste almeno un bucket, anche vuoto: progetti e chiavi da soli non costano. I cinque bucket pagano quindi un solo prezzo base (pagina di Hetzner «Object Storage», letta il 19/11/2026; il 18/11 la documentazione dava ancora i 4,99 € del lancio).

| Progetto | id (B3) | Bucket | Luogo | Impostazioni | Chiave → dove va |
|---|---|---|---|---|---|
| `file-prod` | 16852034 | `foondaco-file` | Falkenstein, `fsn1` | versioning; versioni precedenti tenute 30 giorni | `file-prod` → `S3_ACCESS_KEY_ID` e `S3_SECRET_ACCESS_KEY` della produzione (FON-T07b) |
| `backup-prod` | 16852084 | `foondaco-backup` | Falkenstein, `fsn1` | niente versioning né ciclo di vita; policy di sola lettura per le chiavi di `lettura-backup-prod` | `pgbackrest-prod` → `PGBACKREST_REPO1_S3_KEY` e `PGBACKREST_REPO1_S3_KEY_SECRET` di `postgres.env` della produzione (OPS-T01a) |
| `file-test` | 16852085 | `foondaco-file-test` | Falkenstein, `fsn1` | come `file-prod` | `file-test` → `S3_ACCESS_KEY_ID` e `S3_SECRET_ACCESS_KEY` del server di test (FON-T07b) |
| `backup-test` | 16852086 | `foondaco-backup-test` | Falkenstein, `fsn1` | niente versioning né ciclo di vita | `pgbackrest-test` → `PGBACKREST_REPO1_S3_KEY` e `PGBACKREST_REPO1_S3_KEY_SECRET` di `postgres.env` del server di test (OPS-T01a) |
| `specchio` | 16852088 | `foondaco-specchio` | **Norimberga (nella console «Nuremberg»), `nbg1`**, non Helsinki: specifica 08, OPS-T03, «Luogo dello specchio» | Object Lock con conservazione predefinita COMPLIANCE di 45 giorni; versioni precedenti e delete marker tolti dopo 45 giorni | `specchio-scrittura` → `MIRROR_DST_ACCESS_KEY_ID` e `MIRROR_DST_SECRET_ACCESS_KEY` di `backup-mirror.env` del server di test (OPS-T01b) |
| `lettura-backup-prod` | 16852089 | nessuno | — | — | `specchio-lettura` → `MIRROR_SRC_ACCESS_KEY_ID` e `MIRROR_SRC_SECRET_ACCESS_KEY` di `backup-mirror.env` del server di test (OPS-T01b); le chiavi temporanee `prova-ripristino-AAAAMMGG` della prova mensile (OPS-004), cancellate a fine prova (nel terminale delle chiavi si chiamano `prova-ripristino`) |

Indirizzi e regioni, che non sono segreti: `https://fsn1.your-objectstorage.com` con la regione `fsn1`, `https://nbg1.your-objectstorage.com` con la regione `nbg1`.

**Regole.**

- Le chiavi le crea l'utente nella console. Stanno solo nel gestore di password e nella copia sigillata (OPS-009): mai in chat, in git, in un file o in una schermata, nemmeno la sola Access key.
- Il client S3 è **AWS CLI v2, versione 2.39.4** (passo 1). Prende le chiavi solo dal suo ambiente, dove gliele mette, per ogni singolo comando, il terminale delle chiavi (passo 4). Non si usano mai:
  - `aws configure` in nessuna forma (nemmeno `aws configure agent-toolkit`, che l'installatore suggerisce) e `aws login`: scrivono in `~/.aws`;
  - `aws update`: installa l'ultima versione, non quella fissata;
  - l'opzione `--debug`: scrive nei messaggi la Access key.
- **Il correttivo del client** (specifica 08, OPS-T03, «Difetto del client S3»; lista di controllo, regola del correttivo). Il client 2.39.4 ha un difetto aperto, aws/aws-cli#10161, non corretto fino alla 2.42.1 (letto il 21/11/2026). Quando una risposta di errore ha il testo vuoto, si ferma con `aws: [ERROR]: argument of type 'NoneType' is not a container or iterable` (codice di uscita 255) e non mostra il codice. Hetzner risponde così agli `AccessDenied` provati (richieste senza chiave e con la chiave, 21/11/2026) e alle impostazioni assenti (`NoSuchLifecycleConfiguration`, `ObjectLockConfigurationNotFoundError`).
  - **Cosa fa.** Un piccolo modulo Python per il client (un «plugin»), scritto dal blocco del passo 4 e da `check-bucket-isolation.sh`, mette un testo vuoto al posto di quello mancante, prima del controllo che si ferma. Così il client mostra il codice. Non legge né cambia altro: né le richieste, né le chiavi, né il resto delle risposte.
  - **Dove sta.** Il modulo sta nella cartella temporanea del terminale, in sola lettura, con accanto un file di configurazione del client che contiene solo il suo nome e la sua cartella, nessuna chiave. Le righe del correttivo, fra i segni `# >>> aws-cli-empty-message` e `# <<< aws-cli-empty-message`, sono uguali byte per byte nel blocco e nello script. Le confronta la prova A5, che prova anche il correttivo con il client vero.
  - **I controlli.** Prima di qualsiasi chiave, il blocco controlla senza rete che il client carichi il correttivo e sia il 2.39.4, e scrive «correttivo del client: attivo (aws-cli/2.39.4 …)». Prima di ogni comando ricontrolla i due file: se sono cambiati, il comando non parte.
  - **Quando si toglie.** Quando una versione nuova del client corregge il difetto (aws/aws-cli#10161 chiuso, correzione nel registro delle modifiche). Con la 2.39.4 installata A5 non lo può segnalare: lo conferma A5 con la versione nuova installata, perché senza correttivo il client non si ferma più. Allora, con un compito nuovo, si fissa la versione nuova al passo 1 e si toglie il correttivo.
- Valgono le regole scritte in alto nella lista di controllo: dei 15 minuti, della policy, del terminale delle chiavi, degli appunti, della lettura e del correttivo.
- I 15 minuti valgono anche per le riletture: prima, Hetzner può rispondere con la configurazione vecchia (FAQ di Hetzner «Buckets and objects», letta il 18/11/2026).
- Nella console non si usano mai «Reset visibility/policy» (menu «⋯» del bucket nell'elenco) né «Reset Bucket visibility» (menu «Actions» nella pagina del bucket): potrebbero sostituire la policy. Le chiavi si creano solo da «Security» → «S3 credentials». Anche «Generate credentials» del menu «⋯» di un bucket crea una chiave del progetto, che ne avrebbe così due.
- Stato del servizio: https://status.hetzner.com.
  - Il 18/11/2026 Object Storage risultava «partially degraded» a Helsinki (scritture lente o fallite, dal 13/11) e a Falkenstein (dal 14/11), tutti e due in «Monitoring».
  - Dal 18/11/2026 alle 14:32 UTC: «Object Storage HEL: Creation of new buckets temporarily unavailable»: dal 19/11/2026 alle 10:00 ora italiana a Helsinki non si creano bucket nuovi, per un ampliamento di circa tre settimane (pagina letta il 20/11/2026). Per questo lo specchio si crea a Norimberga, dove il 20/11/2026 non c'erano avvisi aperti di Object Storage (solo la manutenzione del 02/12, qui sotto); prima di crearlo si guarda di nuovo la pagina.
  - Il 02/12/2026, dalle 12 alle 24 ora italiana, c'è una manutenzione di Object Storage con brevi interruzioni: in quella finestra non si fanno i passi da D a J.
  - Un errore di rete o del fornitore non è un esito (lista di controllo, I, voce «Rete o fornitore»).
- Se la console è in tedesco: «Sicherheit» → «S3-Zugangsdaten» → «Zugangsdaten generieren»; «Bucket erstellen»; «Schutz aktivieren»; «Sichtbarkeit/Richtlinie zurücksetzen» (da non usare).

### 1. Client S3 (A2; A3 la fa Claude)

AWS CLI v2 **2.39.4**, del 04/11/2026: la più recente uscita entro il 04/11/2026, cioè con almeno due settimane alla data del piano. Si installa dall'archivio ufficiale con la versione nel nome, dopo averne verificato la firma. Claude ha verificato il 18/11/2026 archivio e firma: la firma è buona, fatta con la chiave qui sotto, e l'archivio ha lo SHA-256 `5153610ddd5dff13d43b2965c92d58f16e9f3f54164eea76d3abb29f38787597`.

In una finestra qualsiasi dell'applicazione «Terminal» (Terminale), sempre la stessa: qui non servono chiavi. Si incolla un blocco alla volta e si preme Invio.

**1.** Una cartella nuova e i due file:

```bash
D=$(mktemp -d) && cd "$D"
curl -fsSLO https://awscli.amazonaws.com/awscli-exe-linux-x86_64-2.39.4.zip
curl -fsSLO https://awscli.amazonaws.com/awscli-exe-linux-x86_64-2.39.4.zip.sig
```

**2.** La chiave pubblica con cui AWS firma il client, copiata dalla pagina di AWS «Installing or updating to the latest version of the AWS CLI». È la stessa che sta nello script ufficiale `install.sh` della versione 2.39.4 (lette e confrontate il 18/11/2026). Impronta `FB5D B77F D5C1 18B8 0511 ADA8 A631 0ACC 4672 475C`, scadenza 01/07/2027. Il comando la copia da questo README, dove è scritta qui sotto, nel file `aws-cli-team.asc`, così non si incolla a mano:

```bash
sed -n '/^-----BEGIN PGP PUBLIC KEY BLOCK-----$/,/^-----END PGP PUBLIC KEY BLOCK-----$/p' ~/gestionale-negozi/infra/README.md > aws-cli-team.asc
```

La chiave che il comando copia (è l'unica di questo README):

```text
-----BEGIN PGP PUBLIC KEY BLOCK-----

mQINBF2Cr7UBEADJZHcgusOJl7ENSyumXh85z0TRV0xJorM2B/JL0kHOyigQluUG
ZMLhENaG0bYatdrKP+3H91lvK050pXwnO/R7fB/FSTouki4ciIx5OuLlnJZIxSzx
PqGl0mkxImLNbGWoi6Lto0LYxqHN2iQtzlwTVmq9733zd3XfcXrZ3+LblHAgEt5G
TfNxEKJ8soPLyWmwDH6HWCnjZ/aIQRBTIQ05uVeEoYxSh6wOai7ss/KveoSNBbYz
gbdzoqI2Y8cgH2nbfgp3DSasaLZEdCSsIsK1u05CinE7k2qZ7KgKAUIcT/cR/grk
C6VwsnDU0OUCideXcQ8WeHutqvgZH1JgKDbznoIzeQHJD238GEu+eKhRHcz8/jeG
94zkcgJOz3KbZGYMiTh277Fvj9zzvZsbMBCedV1BTg3TqgvdX4bdkhf5cH+7NtWO
lrFj6UwAsGukBTAOxC0l/dnSmZhJ7Z1KmEWilro/gOrjtOxqRQutlIqG22TaqoPG
fYVN+en3Zwbt97kcgZDwqbuykNt64oZWc4XKCa3mprEGC3IbJTBFqglXmZ7l9ywG
EEUJYOlb2XrSuPWml39beWdKM8kzr1OjnlOm6+lpTRCBfo0wa9F8YZRhHPAkwKkX
XDeOGpWRj4ohOx0d2GWkyV5xyN14p2tQOCdOODmz80yUTgRpPVQUtOEhXQARAQAB
tCFBV1MgQ0xJIFRlYW0gPGF3cy1jbGlAYW1hem9uLmNvbT6JAlQEEwEIAD4CGwMF
CwkIBwIGFQoJCAsCBBYCAwECHgECF4AWIQT7Xbd/1cEYuAURraimMQrMRnJHXAUC
akV0ygUJDqP4lQAKCRCmMQrMRnJHXFHjD/9eyZLYcKuQOlLvtqSDtUBiEZf6ZZjM
i3ygYH8rJNtuToUH+HvSpe819urJCquXhDrlK6N+aqW0hCLtNABJG/vsafIgvIYJ
hSGgpgtNnQyMV1jViRWqPjbouw8OkYKBThUfT1i2Y+wn58ifs6ODBCmTexWtXspA
Si+Gt49xDOW0APmbOPnI+a4HJW6tVEo6MWS0WjzpiBayR3d1A4pt4YrPfSdDgpLo
h2SLQqlRqvvVZJaWBjhkErNFpfsBA06sDcPEOb0G8LBUbR4WOcdvhe5LubJbZuxC
AG9kNPCVeQP1ixwjgjXKysaxeQ6rv0VzIQgRp6tLVLWhy6AKDNvLjFSsmXZ1Wl08
Y/RlOHXlzLuQMRE6sR1wOdRxc9TsrNWTGiBK65cvSWOy03JeBkQQ8pesqltiyxI9
U21kkgiXtTSKNGfKK8pO27D81YANhRqPK7iTp6kuFiY2WtOg90KTMNlIT+Ff85Y2
b1rHj6Z0SrCkJujhWk3IBPic/wJgz01LEc/OAdUPlby90RJZcIBhSlWhT7mXnXIO
c0HWlNQrns2s3CTyYwZSiSlYe9ApeLwhjDo8NhbFuCAy61l6O5UsR4AfZxx/rGKv
2wFb1/RN/P4gNe6vmxZAPjR0AQcwD3tc2McimOLr/22kmPz8IH3I0X7WoSFr0Biz
E91G7bb0hOb/cA==
=knv7
-----END PGP PUBLIC KEY BLOCK-----
```

**3.** La verifica della firma e, solo se è buona, l'installazione e la versione:

```bash
gpg --homedir ./gnupg-vuota --dearmor < aws-cli-team.asc > aws-cli-team.gpg
gpgv --keyring ./aws-cli-team.gpg awscli-exe-linux-x86_64-2.39.4.zip.sig awscli-exe-linux-x86_64-2.39.4.zip && unzip -qo awscli-exe-linux-x86_64-2.39.4.zip && sudo ./aws/install && aws --version
```

La cartella `./gnupg-vuota` non esiste e non viene creata: serve solo a non toccare il portachiavi personale. `sudo` chiede la password dell'utente del computer. L'uscita, da incollare a Claude (A2), è questa:

```
gpgv: Signature made Wed 04 Nov 2026 09:17:39 PM CET
gpgv:                using RSA key FB5DB77FD5C118B80511ADA8A6310ACC4672475C
gpgv: Good signature from "AWS CLI Team <aws-cli@amazon.com>"
You can now run: /usr/local/bin/aws --version
Tip: run 'aws configure agent-toolkit' to set up AWS skills and the AWS MCP server for your AI coding agent(s).
aws-cli/2.39.4 Python/3.14.8 Linux/7.0.0-43-generic exe/x86_64.ubuntu.26
```

- Contano «Good signature» e l'impronta nella riga «using RSA key». La data di «Signature made» cambia forma con la lingua del computer.
- Il suggerimento «Tip» non si segue.
- In `aws --version` conta `aws-cli/2.39.4`: il resto dipende dal sistema.
- Con «BAD signature» o «Can't check signature» non si va avanti: il `&&` ferma l'installazione, e lo si dice a Claude.
- Se il blocco si ferma a `sudo` (password sbagliata, o Ctrl+C), nella stessa cartella si lancia solo `sudo ./aws/install && aws --version`. Se risponde «Found preexisting AWS CLI installation», un client c'è già: si lancia `aws --version` e si manda a Claude quello che stampa.

**4.** Pulizia:

```bash
cd ~ && rm -rf "$D"
```

A3 (Claude): `~/.aws/credentials` e `~/.aws/config` non esistono (controllo della sola esistenza). Il client può creare `~/.aws/cli/cache/session.db`, un numero di sessione senza chiavi. Il terminale delle chiavi lo spegne (`AWS_CLI_SESSION_ID_DISABLED=true`); lo script di I2, che toglie tutte le variabili `AWS_*`, no: per questo I2 lo lancia con una cartella di casa nuova e vuota, dove il file finisce al posto di `~/.aws`.

**Cambio di versione.** Si ripetono gli stessi passi con il numero nuovo; al posto di `sudo ./aws/install` si usa `sudo ./aws/install --bin-dir /usr/local/bin --install-dir /usr/local/aws-cli --update`. Dopo il 01/07/2027 la chiave pubblica si riprende dalla pagina di AWS, che pubblica la stessa chiave con la scadenza prolungata: l'impronta non cambia. Non si prende da un keyserver: `keyserver.ubuntu.com` ne ha una copia scaduta.

### 2. Progetti e chiavi (B1–B4) (utente)

**1. Progetti (A1, B1).** Prima di tutto (A1): https://console.hetzner.com/projects, con il proprio account Hetzner (se non c'è ancora, lo si crea come scritto in alto), e una schermata dell'elenco dei progetti. Poi «New project» (con l'elenco vuoto è il pulsante rosso al centro della pagina) → il nome → il pulsante di conferma (nella console precedente era «Add project»). I sei progetti, con questi nomi: `file-prod`, `backup-prod`, `file-test`, `backup-test`, `specchio`, `lettura-backup-prod`. Poi una schermata dell'elenco dei progetti.

Per entrare in un progetto: https://console.hetzner.com/projects → clic sul nome del progetto. Il progetto aperto si vede nella barra in alto e nell'indirizzo (`/projects/<id>/…`, con l'id della tabella in alto). Prima di ogni «Generate credentials» e di ogni «Create Bucket» si guardano tutti e due: il 19/11/2026 le sei chiavi sono state create tutte in `lettura-backup-prod`.

**2. Una chiave per progetto (B2, B4)**, con il nome della tabella: `file-prod`, `pgbackrest-prod`, `file-test`, `pgbackrest-test`, `specchio-scrittura`, `specchio-lettura`.

1. Nel progetto: menu a sinistra «Security» → scheda «S3 credentials» → «Generate credentials».
2. «Description»: il nome della chiave → «Generate credentials».
3. La finestra «Credentials generated» mostra «ACCESS KEY» e, dopo «Click to show», «SECRET KEY». La Secret key si vede **una volta sola**. Prima di chiudere la finestra:
   - nel gestore di password, una voce nuova `Hetzner S3 · <progetto> · <chiave>` con due campi, «Access key» e «Secret key», copiati dalla finestra;
   - si salva la voce, la si riapre e si controlla che ci siano i due valori (B4).

   Niente schermate di questa finestra.
4. Si chiude la finestra.

Secondo una fonte non di Hetzner, una chiave nuova può metterci qualche istante a funzionare: nel frattempo risponde come una chiave sbagliata (`InvalidAccessKeyId`).

Finite le sei chiavi, negli appunti resta l'ultima Secret key copiata. Prima di scrivere a Claude si copia una parola qualsiasi, per esempio il nome di un progetto, e prima di ogni invio si guarda la casella di Claude (regola degli appunti).

Poi, per ciascuna delle sei voci, una risposta scritta a Claude (B4), per esempio «voce `Hetzner S3 · backup-prod · pgbackrest-prod`: Access key e Secret key ci sono». Mai un «ok» per più voci insieme, e niente schermate delle voci: mostrano la Access key. La copia sigillata (OPS-009) si aggiorna alla fine, al passo 13 (K1), quando le chiavi non cambiano più.

**3. Controllo (B2).** Per ogni progetto, una risposta scritta a Claude con il nome della sua unica chiave (colonna «Description»). Il nome si scrive a mano: una riga copiata dalla tabella contiene anche la Access key. Niente schermate di questa pagina: la colonna «Access Key» mostra la chiave per intero.

Una chiave creata nel progetto sbagliato non si sposta. Nel progetto dove si trova: menu «⋯» alla fine della sua riga → «Delete» → conferma. Poi si cancella la sua voce nel gestore di password, e la chiave si rifà nel progetto giusto (punto 2), con una voce nuova. Dopo, B4 per le voci nuove e B2 per tutti i progetti.

**4. Id dei progetti (B3).** L'id è il numero subito dopo `/projects/` nell'indirizzo di una pagina del progetto (`https://console.hetzner.com/projects/<id>/…`). Nella pagina di un bucket c'è anche un secondo numero, dopo `/buckets/`: non è quello. I sei id vanno a Claude, perché non sono segreti: come testo, ciascuno con il nome del suo progetto, copiato dalla barra dell'indirizzo. Niente schermate per gli id: la pagina «Security» → «S3 credentials», dove si è appena stati, mostra le Access key. Claude scrive gli id nella tabella in alto, in `READ_PROJECT_ID` (passo 4) e nella policy di D5.

### 3. Bucket (C1–C5) (utente)

In ciascuno dei cinque progetti delle unità, non in `lettura-backup-prod` (si entra nel progetto e si guarda che sia quello giusto, come al passo 2):

1. Menu a sinistra «STORAGE» → «Object Storage» → «Create Bucket». Se «Object Storage» non si vede, un clic su «STORAGE» apre il gruppo.
2. «Location»: «Falkenstein» per i quattro bucket di file e backup, «Nuremberg» (Norimberga) solo per `foondaco-specchio`. Si guarda ogni volta: il 19/11/2026 la finestra di `foondaco-file-test` era compilata con «Nuremberg», che per quel bucket era sbagliato.
3. «Name/URL»: il nome del bucket. La parte grigia dopo il nome deve dire `.fsn1.your-objectstorage.com` (Falkenstein) per i quattro bucket di file e backup, `.nbg1.your-objectstorage.com` (Nuremberg) per lo specchio.
4. «Object Lock»: «Disabled», tranne per `foondaco-specchio`, dove si sceglie «Enabled». Dopo la creazione non si cambia più.
5. «Visibility»: «Private».
6. Prima del pulsante, una schermata della finestra compilata: è la schermata di C3 e, per lo specchio, anche di C4.
7. «Create & Buy now». La fattura di Object Storage parte dal primo bucket. Per lo specchio si annota l'ora (C4): da lì partono i 15 minuti.

Se un nome è già preso (i nomi sono unici fra tutti i clienti di Hetzner), ci si ferma e lo si dice a Claude, che sceglie con l'utente un nome nuovo e aggiorna il README.

Controlli:

- **C1.** In ogni progetto, «Object Storage» mostra un solo bucket, con il suo nome e il luogo (colonna «Location»: Falkenstein, oppure Nuremberg per lo specchio). Una schermata per progetto.
- **C2.** In `lettura-backup-prod`, «Object Storage» non mostra bucket («You don't have any Buckets yet»). L'elenco comprende tutti i luoghi. Una schermata.
- **C3.** La schermata della finestra di creazione, con «Private». Se la pagina del bucket mostra la visibilità, anche una schermata di quella. Le prove vere sono E8 (nessuna policy sugli altri bucket) e le richieste senza chiave di I2.
- **C5**, solo dopo che C1 è giusto. Un bucket nel progetto sbagliato, nel luogo sbagliato o con Object Lock sbagliato non si sposta e non si rinomina: si cancella finché è vuoto e senza protezione (menu «⋯» alla fine della sua riga → «Delete» → conferma), e si rifà. Con lo stesso proprietario il nome si può riusare subito; per gli altri clienti resta bloccato 14 giorni (FAQ di Hetzner «Buckets & objects», letta il 19/11/2026). Poi, nell'elenco di «Object Storage»: menu «⋯» alla fine della riga del bucket → «Enable protection». Accanto al bucket compare un lucchetto. Una schermata per bucket.

### 4. Terminale delle chiavi (A4) (utente)

Un terminale delle chiavi è sempre una finestra nuova dell'applicazione «Terminal» (Terminale), aperta apposta e mai usata per altro: dal menu delle applicazioni, oppure con Ctrl+Maiusc+N da una finestra del Terminale già aperta. Se ne apre una all'inizio di D, una per I2, e una nuova quando la precedente è stata chiusa; negli altri passi si continua in quella aperta, come dicono i passi.

- Non si usa il terminale di VS Code, e da questa finestra non si avvia Claude Code. La lista di controllo dice che ne erediterebbe le chiavi: con il blocco qui sotto non sono più esportate, ma la regola resta, perché questa finestra serve solo alle chiavi.
- Qui si lanciano solo i comandi di questa sezione.
- Si incolla con il tasto destro → «Paste» (Incolla) o con Ctrl+Maiusc+V; si copia con il tasto destro → «Copy» (Copia) o con Ctrl+Maiusc+C (regole del terminale e degli appunti).
- Ogni blocco si incolla tutto insieme, poi si preme Invio.

Il primo comando è tutto il blocco qui sotto, incollato in una volta sola, poi Invio. Se il Terminale chiede conferma per incollare più righe, si conferma. Se va tutto bene, il blocco stampa tre righe, da incollare a Claude (A4):

```
cronologia: spenta
terminale: ptyxis-agent (shell 12345, 18/11/2026 16:10:00)
correttivo del client: attivo (aws-cli/2.39.4 Python/3.14.8 Linux/7.0.0-43-generic exe/x86_64.ubuntu.26)
```

`ptyxis-agent` è il Terminale di Ubuntu 26.04 (Ptyxis).
- Se compare «cronologia: ACCESA», o la scritta che parla di VS Code, si chiude la finestra e se ne apre una nuova.
- Se compare «ATTENZIONE: il client aws non è in /usr/local/bin», non si va avanti e lo si dice a Claude (passo 1): senza quel file nessun comando verso Hetzner parte. Un eventuale suggerimento del Terminale per installare il client (con `snap` o `apt`) non si segue: installerebbe un client diverso da quello controllato al passo 1.
- Se al posto della riga «correttivo del client: attivo …» compare «ATTENZIONE: correttivo del client non attivo», non si caricano chiavi: si chiude la finestra e lo si dice a Claude (regola del correttivo), incollandogli tutte le righe stampate dal blocco. Possono essere più di tre: la riga «risposta del client: …», quando c'è, è la prima, sopra «cronologia: …». In quel terminale `load_key` non chiede chiavi, e nessun comando verso Hetzner parte.
- Se dopo l'incolla il Terminale mostra una riga che comincia con `> ` e non stampa le righe attese, il blocco è arrivato a metà: Ctrl+C, si chiude la finestra e se ne apre una nuova.

Per la lettura (D0), ecco cosa fa il blocco.

- Spegne la cronologia della shell e il suo file (nessun comando resta salvato) e il passaggio automatico ai programmi delle variabili nuove (`allexport`). Toglie tutti gli alias dei file di avvio del terminale (`unalias -a`), un'eventuale funzione `aws` o `cd`, e la funzione di Ubuntu che, per un comando non trovato, lancia un altro programma (`command_not_found_handle`): così al posto di `aws`, e di `cd` nel controllo del correttivo, non parte nient'altro.
- Toglie le variabili `AWS_*` ereditate (le due delle chiavi anche per nome, nel caso un file di avvio del terminale le avesse solo dichiarate) e prepara il client:
  - nessun file di credenziali (`/dev/null`); come file di configurazione, all'inizio nessuno (`/dev/null`), poi, dalla riga `if aws_cli_plugin_write && export AWS_CONFIG_FILE=…` in poi, solo quello del correttivo, senza chiavi;
  - nessun pager, uscite in JSON, nessun numero di sessione;
  - checksum solo dove l'operazione li richiede;
  - quattro tentativi per ogni richiesta.
- Scrive le tabelle dei cinque bucket (nome, luogo, chiave proprietaria) e l'id di `lettura-backup-prod`.
- Scrive il correttivo del client (regole, «Il correttivo del client»): le righe fra `# >>> aws-cli-empty-message` e `# <<< aws-cli-empty-message`, uguali a quelle di `check-bucket-isolation.sh`.
  - Il testo fra `<<'AWS_CLI_PLUGIN'` e `AWS_CLI_PLUGIN` è il modulo Python. `_empty_message` mette `''` al posto di un testo d'errore mancante (`None`). `awscli_initialize` la fa eseguire al client prima del suo controllo che si ferma (`register_first`), e scrive «foondaco_empty_message: loaded» solo quando la variabile `FOONDACO_AWS_CLI_PLUGIN_CHECK` vale 1, cioè nel controllo all'avvio.
  - `aws_cli_plugin_write` scrive il modulo nella sottocartella `aws-cli-plugin` di `$WORK` e, accanto a lei, il file di configurazione `$WORK/aws-config` (tre righe: `[plugins]`, la cartella del modulo, il suo nome). Rifiuta un percorso non assoluto o con «:», e lascia in sola lettura la sottocartella e i due file.
  - `aws_cli_plugin_intact` controlla che la configurazione in uso sia la sua, che nella cartella ci sia solo il modulo, e che il modulo e la configurazione siano ancora quelli scritti.
  - `aws_cli_plugin_check` chiede al client, senza chiavi e senza rete (`aws --version`), se carica il correttivo e se è il 2.39.4. Risponde con la versione, oppure scrive «risposta del client: …».
  - Poi il blocco esporta la configurazione del correttivo (`AWS_CONFIG_FILE`), e solo se il controllo riesce segna il client come pronto (`CLIENT_READY`). Senza, `load_key` non chiede chiavi e `_aws` non lancia il client.
- Definisce le funzioni:

| Funzione | Cosa fa | Righe |
|---|---|---|
| `load_key <nome>` | Chiede Access key e Secret key della voce `<nome>` del gestore di password, senza mostrarle (`read -rs`). Richiede le parti vuote o con spazi, e la Secret key se arriva di nuovo la Access key. Rifiuta, e allora la chiave resta non caricata: una parte uguale a una parte di un'altra chiave già caricata (appunti rimasti); una Secret key non più lunga della Access key (parti scambiate). Se prima della domanda era già arrivato del testo, incollato troppo presto, lo scarta, lo dice e si ferma: così non diventa una chiave. Caricata di nuovo, una chiave prende i valori nuovi. Tiene le chiavi nella memoria di questo terminale | tutte |
| `use_key <nome>` | Mette la chiave `<nome>` in `AWS_ACCESS_KEY_ID` e `AWS_SECRET_ACCESS_KEY` per i comandi che seguono, senza esportarla: la riceve solo il client `aws`, da `_aws`. Nella lista di controllo «esportare» una chiave e «chiave esportata» vogliono dire metterla in uso con `use_key` e la chiave in uso; l'`export` è il passaggio della chiave al solo comando `aws`. Se `<nome>` non è caricata, non resta in uso nessuna chiave, e i comandi che seguono non usano nessuna chiave (in F e J2 la domanda di `compare_key` arriva lo stesso) | tutte |
| `s3 fsn1\|nbg1 <operazione> …` | Un comando `aws s3api` verso Falkenstein o Norimberga, con la chiave in uso. Se nella risposta del client comparisse l'Access key di una chiave caricata, la mostra come nome tra parentesi quadre (`[file-prod]`); i messaggi di errore il client li scrive direttamente sullo schermo, e non passano da questa sostituzione. Alla fine scrive luogo, nome della chiave, data, ora e codice di uscita (0 = riuscito). Il client lo lancia `_aws`, che prima ricontrolla il correttivo: se non è attivo o è cambiato, scrive «correttivo del client alterato o non attivo: comando non mandato» e risponde con il codice 3, senza lanciare il client | D–J |
| `show_config <unità>` | Versioning, ciclo di vita, Object Lock e policy del bucket dell'unità, con la sua chiave | E |
| `show_policy <unità>` | La policy del bucket. Ogni Access key che conosce la mostra solo come nome tra parentesi quadre (`[specchio-lettura]`); ogni altro valore dopo `p<id>:`, e ogni sequenza di 16 o più maiuscole e cifre, come `[chiave sconosciuta]` | E7, F, J, 12 |
| `put_policy_keys <nome>…` | Manda la policy di `foondaco-backup` nella forma per chiave, con le Access key delle chiavi `<nome>` caricate. Prima prova ogni chiave chiedendo l'elenco dei suoi bucket a `fsn1` e a `nbg1`: se la chiave non funziona (`InvalidAccessKeyId`, `SignatureDoesNotMatch`) o ha dei bucket, non manda niente. Poi mostra la policy con i nomi al posto delle chiavi e la manda: arriva al client da `/dev/stdin`, mai dalla riga di comando. Un messaggio di errore lo stampa con i nomi al posto delle Access key. Se il correttivo non è attivo (`_not_fixed`: codice 3, o la riga `argument of type 'NoneType'`), non manda niente | F, J2, J6, 12 |
| `check_bucket_list` | I nomi dei bucket del progetto della chiave in uso, chiesti a `fsn1` e a `nbg1`. Se ce n'è almeno uno lo dice e risponde con un errore: nel blocco di F, F1 e F2 non partono. Lo stesso se il correttivo non è attivo | F |
| `compare_key <nome>` | Chiede sempre di nuovo l'Access key della voce `<nome>`, senza mostrarla, e dice solo se è «uguale» o «diversa» da quella in uso. Se `<nome>` non è la chiave in uso (per esempio perché `load_key` ha rifiutato le due parti) dice «confronto non fatto». Con «diversa» o «confronto non fatto» risponde con un errore: nel blocco di F, F1 e F2 non partono; in quello di J2, lista e scrittura. Una risposta vuota, o la Secret key della chiave in uso (appunti rimasti), la richiede. Come `load_key`, scarta il testo arrivato prima della domanda | F, J2 |
| `test_ops005 file-prod\|file-test` | G1–G5: scrive due versioni di `prova-ops-005.txt`, le elenca, legge la prima, la recupera, poi cancella tutte le versioni | G |
| `test_lock` | H1–H5 sullo specchio, con il `VersionId` letto in H1, che stampa a ogni passo. Si ferma se H2 non è come atteso, e se H3 o H4 riescono davvero (il blocco non funziona). In H4 manda la data solo se è nel futuro e precedente a quella di H2. Risponde senza errore solo se arriva in fondo | H1–H5 |
| `test_h6` | H6: una scrittura senza `Content-MD5` né checksum, la lettura della sua conservazione, poi un delete marker | H6 |
| `watch_revocation` | J4, con la chiave `prova-ripristino` in uso: la lista di J2 subito e poi a 5, 10, … 60 minuti dall'inizio, finché due prove di fila sono rifiutate con `InvalidAccessKeyId`. Gli errori del client, della rete o del fornitore non contano; un altro codice si stampa e interrompe la serie. Le prove perse perché il computer era sospeso, o perché una chiamata è durata più di 5 minuti, non si recuperano: lo dice con «prove saltate». Se il correttivo non è attivo, si ferma: la serie non vale (regola del correttivo) | J4 |
| `clean_leftovers <unità>` | Cancella gli oggetti rimasti sotto `check-bucket-isolation/` dopo un'interruzione di I2 | I |

Le chiavi non finiscono mai sullo schermo, in un file o fra gli argomenti di un comando, e non sono esportate: le riceve solo il client `aws`, come variabili d'ambiente di quel solo comando. Nella riga di `_aws` compaiono solo i nomi delle due variabili: i valori vanno nell'ambiente del client, non fra i suoi argomenti. Mentre il client fa la sua chiamata (di solito meno di un secondo; se la rete non risponde, anche qualche minuto, finché il client smette di riprovare), le chiavi sono nel suo ambiente: è il minimo, perché il client le deve avere. Per il client la cartella di casa è la cartella temporanea (`HOME=$WORK`), dove non c'è una cartella `.aws`: non legge alias, modelli o impostazioni da `~/.aws`. I programmi li cerca solo in `/usr/local/bin` (`PATH=/usr/local/bin`), dove l'ha installato il passo 1: così non lancia `lsb_release` e `uname`, che altrimenti lancerebbe a ogni chiamata passando loro le chiavi, e nessun programma della cartella di casa può prendere il posto di `aws`. Lo script di I2 passa anche lui le chiavi solo al suo client; quel client però cerca i programmi anche in `/usr/bin` e `/bin` (riga 1401), e a ogni chiamata lancia `lsb_release` (che lancia `getopt`, `cut` e `tr`) e `uname` di `/usr/bin`, passando loro le chiavi per pochi millesimi di secondo: sono programmi di sistema, che si cambiano solo con la password di amministratore. Dentro il client gira anche il correttivo (regole, «Il correttivo del client»), che non legge le chiavi né le scrive. Sta in una cartella che può cambiare solo l'utente, in sola lettura, e si ricontrolla prima di ogni comando. Un programma che gira con l'utente potrebbe comunque già leggere le chiavi dal client mentre lavora, quindi il correttivo non apre una strada nuova. Gli altri programmi del blocco (`python3`, `date`, `sleep`, `sed`, `env`, `mkdir`, `chmod`…) non ricevono le chiavi; il controllo all'avvio lancia il client con `env`, quando non c'è ancora nessuna chiave. `python3` legge solo le uscite del client, che non contengono chiavi. I file che il blocco scrive, tutti in una cartella temporanea (`$WORK`), sono il correttivo con la sua configurazione, all'avvio, e quelli di prova.

```bash
# Terminale delle chiavi (infra/README.md, «Archivi S3 (OPS-T03)»): primo comando, incollato tutto insieme.
set +o history; set +o allexport; unset HISTFILE; unalias -a; unset -f aws cd command_not_found_handle
for v in $(compgen -e); do case $v in AWS_*) unset "$v" ;; esac; done; unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_PAGER= \
  AWS_DEFAULT_OUTPUT=json AWS_CLI_AUTO_PROMPT=off AWS_EC2_METADATA_DISABLED=true \
  AWS_RETRY_MODE=standard AWS_MAX_ATTEMPTS=4 AWS_CLI_SESSION_ID_DISABLED=true \
  AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
READ_PROJECT_ID=16852089   # id del progetto lettura-backup-prod (B3)
declare -A BUCKET=([file-prod]=foondaco-file [backup-prod]=foondaco-backup [file-test]=foondaco-file-test [backup-test]=foondaco-backup-test [specchio]=foondaco-specchio)
declare -A PLACE=([file-prod]=fsn1 [backup-prod]=fsn1 [file-test]=fsn1 [backup-test]=fsn1 [specchio]=nbg1)
declare -A OWNER_KEY=([file-prod]=file-prod [backup-prod]=pgbackrest-prod [file-test]=file-test [backup-test]=pgbackrest-test [specchio]=specchio-scrittura)
declare -A KEY_ID=() KEY_SECRET=()
KEY_IN_USE= OUT= WORK=$(mktemp -d)
AWS_CLI_BASE=$WORK   # il correttivo del client (regole, «Il correttivo del client»): righe uguali a quelle di check-bucket-isolation.sh
# >>> aws-cli-empty-message (aws/aws-cli#10161; infra/README.md, «Archivi S3 (OPS-T03)»)
IFS= read -r -d '' AWS_CLI_PLUGIN_TEXT <<'AWS_CLI_PLUGIN'
"""AWS CLI v2 plugin written by infra/README.md ("Archivi S3 (OPS-T03)") and check-bucket-isolation.sh.

An S3 error response with an empty <Message> is parsed as None, and the CLI's own check in
awscli/customizations/s3errormsg.py then stops with a TypeError (exit status 255) instead of
showing the error code (aws/aws-cli#10161). Hetzner answers AccessDenied and missing settings
that way. Here the None becomes "" before that check runs. Nothing else is read or changed.
"""
import os
import sys


def _empty_message(parsed, **kwargs):
    error = parsed.get('Error') if isinstance(parsed, dict) else None
    if isinstance(error, dict) and 'Message' in error and error['Message'] is None:
        error['Message'] = ''


def awscli_initialize(event_hooks):
    event_hooks.register_first('after-call.s3', _empty_message)
    if os.environ.get('FOONDACO_AWS_CLI_PLUGIN_CHECK') == '1':
        sys.stderr.write('foondaco_empty_message: loaded\n')
AWS_CLI_PLUGIN
AWS_CLI_PLUGIN_DIR=$AWS_CLI_BASE/aws-cli-plugin
AWS_CLI_CONFIG=$AWS_CLI_BASE/aws-config
AWS_CLI_CONFIG_TEXT="[plugins]
cli_legacy_plugin_path = $AWS_CLI_PLUGIN_DIR
foondaco_empty_message = foondaco_empty_message"
aws_cli_plugin_write() {
  case $AWS_CLI_BASE in /*) ;; *) return 1 ;; esac
  case $AWS_CLI_BASE in *:* | *$'\n'*) return 1 ;; esac
  mkdir -m 700 -- "$AWS_CLI_PLUGIN_DIR" &&
    printf '%s' "$AWS_CLI_PLUGIN_TEXT" >"$AWS_CLI_PLUGIN_DIR/foondaco_empty_message.py" &&
    printf '%s\n' "$AWS_CLI_CONFIG_TEXT" >"$AWS_CLI_CONFIG" &&
    chmod 400 -- "$AWS_CLI_PLUGIN_DIR/foondaco_empty_message.py" "$AWS_CLI_CONFIG" &&
    chmod 500 -- "$AWS_CLI_PLUGIN_DIR"
}
aws_cli_plugin_intact() {
  local entries
  [ "${AWS_CONFIG_FILE-}" = "$AWS_CLI_CONFIG" ] || return 1
  entries=$(cd -- "$AWS_CLI_PLUGIN_DIR" 2>/dev/null && shopt -s nullglob dotglob && printf '%s\n' *) || return 1
  [ "$entries" = foondaco_empty_message.py ] &&
    [ "$(<"$AWS_CLI_PLUGIN_DIR/foondaco_empty_message.py")" = "$(printf '%s' "$AWS_CLI_PLUGIN_TEXT")" ] &&
    [ "$(<"$AWS_CLI_CONFIG")" = "$AWS_CLI_CONFIG_TEXT" ]
}
aws_cli_plugin_check() {
  local out
  aws_cli_plugin_intact || return 1
  if out=$(FOONDACO_AWS_CLI_PLUGIN_CHECK=1 "$@" --version 2>&1 </dev/null); then
    case $out in
      $'foondaco_empty_message: loaded\naws-cli/2.39.4 '*) printf '%s\n' "${out#*$'\n'}"; return 0 ;;
    esac
  fi
  out=${out//[[:cntrl:]]/ }
  printf 'risposta del client: %s\n' "${out:0:300}" >&2
  return 1
}
# <<< aws-cli-empty-message
CLIENT_READY= CLIENT_VERSION=
if aws_cli_plugin_write && export AWS_CONFIG_FILE=$AWS_CLI_CONFIG &&
  CLIENT_VERSION=$(aws_cli_plugin_check env HOME="$WORK" PATH=/usr/local/bin aws); then CLIENT_READY=1; fi

_now() { date '+%d/%m/%Y %H:%M:%S'; }
_aws() { local place=$1; shift
  if [ -z "$CLIENT_READY" ] || ! aws_cli_plugin_intact; then
    echo 'correttivo del client alterato o non attivo: comando non mandato (lista di controllo, regola del correttivo)' >&2; return 3
  fi
  HOME=$WORK PATH=/usr/local/bin AWS_ACCESS_KEY_ID=$AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$AWS_SECRET_ACCESS_KEY aws --endpoint-url "https://$place.your-objectstorage.com" --region "$place" s3api "$@"; }
_not_fixed() { [ "$1" = 3 ] || [[ $2 == *"argument of type 'NoneType'"* ]]; }   # correttivo non attivo (regola del correttivo)
_code() { printf '%s\n' "$1" | sed -n 's/.*An error occurred (\([A-Za-z0-9]*\)).*/\1/p' | head -n 1; }
_reason() { local c; c=$(_code "$1"); if [ -n "$c" ]; then printf '%s\n' "$c"; else printf '%s\n' "$1" | grep -v '^[[:space:]]*$' | tail -n 1; fi; }
_json() { printf '%s' "$OUT" | python3 -I -c 'import json, sys
d = json.loads(sys.stdin.read() or "{}")
for k in sys.argv[1:]:
    d = d.get(k) if isinstance(d, dict) else None
print("" if d is None else d)' "$@"; }
_versions_of() { printf '%s' "$OUT" | python3 -I -c 'import json, sys
d = json.loads(sys.stdin.read() or "{}")
for kind, label in (("Versions", "versione"), ("DeleteMarkers", "delete-marker")):
    for v in d.get(kind) or []:
        if v.get("Key") == sys.argv[1]:
            print(label, v.get("VersionId"), "più-recente" if v.get("IsLatest") else "-")' "$1"; }
_retention() { python3 -I -c 'import datetime as dt, sys
mode, until, t0 = sys.argv[1], sys.argv[2], int(sys.argv[3])
u = dt.datetime.fromisoformat(until.replace("Z", "+00:00")).astimezone(dt.timezone.utc)
want = dt.datetime.fromtimestamp(t0, dt.timezone.utc) + dt.timedelta(days=45)
ok = mode == "COMPLIANCE" and abs(u - want) <= dt.timedelta(days=1)
print(f"modo {mode}, scadenza {u:%Y-%m-%d %H:%M} UTC; attesa circa {want:%Y-%m-%d %H:%M} UTC (scrittura + 45 giorni):", "va bene" if ok else "NON va bene")
sys.exit(0 if ok else 1)' "$@"; }
_day_before() { python3 -I -c 'import datetime as dt, sys
u = dt.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00")).astimezone(dt.timezone.utc)
d = (u - dt.timedelta(days=1)).date()
start = dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc)
if not dt.datetime.now(dt.timezone.utc) < start < u:
    sys.exit(1)
print(d.isoformat())' "$1"; }
_early_input() { # testo arrivato prima di una domanda (incollato troppo presto): lo scarta, così non diventa una chiave
  local junk seen=
  [ -t 0 ] || return 1
  while IFS= read -rs -t 0.05 -n 4096 junk; do [ -z "$junk" ] || seen=1; done
  [ -z "$junk" ] || seen=1
  [ -n "$seen" ] || return 1
  echo "ATTENZIONE: prima della domanda era già arrivato del testo, comparso sullo schermo: l'ho scartato e mi fermo."
  echo "Se era una parte di chiave, quella chiave è esposta (passo 12). Altrimenti si rilancia il blocco quando è tornato il prompt."
}

s3() { # s3 fsn1|nbg1 <operazione> [opzioni]: un comando del client con la chiave in uso
  local place=${1:-} rc text name
  case $place in fsn1|nbg1) ;; *) echo 'Uso: s3 fsn1|nbg1 <operazione> [opzioni]'; return 2 ;; esac
  [ -n "$KEY_IN_USE" ] || { echo 'Nessuna chiave in uso: prima use_key <nome>'; return 2; }
  shift
  OUT=$(_aws "$place" "$@"); rc=$?
  [ -z "$OUT" ] || { text=$OUT; for name in "${!KEY_ID[@]}"; do text=${text//"${KEY_ID[$name]}"/"[$name]"}; done; printf '%s\n' "$text"; }
  echo "[$place · chiave «$KEY_IN_USE» · $(_now)] codice di uscita: $rc"
  [ "$rc" != 3 ] || echo 'correttivo del client non attivo: questo passo non vale, mi fermo (regola del correttivo)'
  return "$rc"
}

load_key() { # load_key <nome>: chiede Access key e Secret key della voce <nome>, senza mostrarle
  local name=${1:-} part value id= secret= other was_in_use=
  [[ $name =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "Nome «$name» non valido: solo lettere minuscole, cifre e trattini, per esempio load_key file-prod. Nessuna chiave è stata chiesta: non incollarla ora."; return 2; }
  [ -n "$CLIENT_READY" ] || { echo "Correttivo del client non attivo: nessuna chiave è stata chiesta, non incollarla. Chiudi questo terminale e dillo a Claude (regola del correttivo)."; return 2; }
  [ "$KEY_IN_USE" != "$name" ] || { was_in_use=1; unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; KEY_IN_USE=; }
  unset "KEY_ID[$name]" "KEY_SECRET[$name]"   # i valori di prima spariscono: restano solo quelli nuovi, se superano i controlli
  _early_input && return 1
  for part in 'Access key' 'Secret key'; do
    while :; do
      IFS= read -rs -p "$part di «$name» (incolla e premi Invio; non compare): " value ||
        { printf '\nInterrotto: «%s» non è caricata. Finito il blocco, lo si rilancia.\n' "$name"; return 1; }
      printf '\n'
      value=${value//$'\r'/}; value=${value#"${value%%[![:space:]]*}"}; value=${value%"${value##*[![:space:]]}"}
      if [ -z "$value" ]; then echo '  vuota: incollala di nuovo'
      elif [[ $value == *[[:space:]]* ]]; then echo '  contiene spazi: ricopiala dal gestore di password'
      elif [ "$part" = 'Secret key' ] && [ "$value" = "$id" ]; then echo '  è di nuovo la Access key: copia la Secret key dalla voce e incollala'
      else break; fi
    done
    if [ "$part" = 'Access key' ]; then id=$value; else secret=$value; fi
    echo '  ricevuta'
  done
  for other in "${!KEY_ID[@]}"; do
    if [ "${KEY_ID[$other]}" = "$id" ] || [ "${KEY_SECRET[$other]}" = "$id" ] || [ "${KEY_ID[$other]}" = "$secret" ] || [ "${KEY_SECRET[$other]}" = "$secret" ]; then
      echo "Una parte è uguale a una parte di «$other», già caricata (negli appunti c'era ancora quella chiave, oppure a «$other» sono andate per sbaglio le parti di questa voce): «$name» non è caricata. Alle domande che seguono si risponde con la voce che ciascuna nomina; finito il blocco, lo si rilancia copiando ogni campo dalla voce di «$name». Se torna, lo si dice a Claude (senza la chiave)."; return 1
    fi
  done
  if [ "${#secret}" -le "${#id}" ]; then
    echo "Le due parti sembrano scambiate (la Secret key è la più lunga): «$name» non è caricata. Alle domande che seguono si risponde con la voce che ciascuna nomina; finito il blocco, lo si rilancia, e per «$name» si incolla prima il campo «Access key». Se torna con i campi giusti, lo si dice a Claude (senza la chiave)."; return 1
  fi
  KEY_ID[$name]=$id KEY_SECRET[$name]=$secret
  if [ -n "$was_in_use" ]; then use_key "$name"; else echo "Chiave «$name» pronta in questo terminale; per usarla: use_key $name"; fi
}

use_key() { # use_key <nome>: la chiave <nome> diventa quella dei comandi che seguono
  local name=${1:-}
  if [ -z "$name" ] || [ -z "${KEY_ID[$name]:-}" ]; then
    unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; KEY_IN_USE=
    echo "La chiave «$name» non è caricata in questo terminale: prima load_key $name. Ora nessuna chiave è in uso."; return 1
  fi
  AWS_ACCESS_KEY_ID="${KEY_ID[$name]}" AWS_SECRET_ACCESS_KEY="${KEY_SECRET[$name]}"   # non esportate: le riceve solo aws, da _aws
  KEY_IN_USE=$name
  echo "In uso la chiave «$name»."
}

compare_key() { # F, J2: compare_key <nome>: chiede sempre l'Access key della voce <nome>; «uguale» solo se <nome> è la chiave in uso e coincide
  local name=${1:-} value
  _early_input && return 1
  while :; do
    IFS= read -rs -p "Access key della voce di «$name» nel gestore di password (incolla e premi Invio; non compare): " value ||
      { printf '\nInterrotto\n'; return 1; }
    printf '\n'
    value=${value//$'\r'/}; value=${value#"${value%%[![:space:]]*}"}; value=${value%"${value##*[![:space:]]}"}
    if [ -z "$value" ]; then echo '  vuota: incollala di nuovo'
    elif [ -n "$name" ] && [ "$KEY_IN_USE" = "$name" ] && [ "$value" = "$AWS_SECRET_ACCESS_KEY" ]; then echo '  questa è la Secret key: copia la Access key dalla voce e incollala'
    else break; fi
  done
  if [ -z "$name" ] || [ "$KEY_IN_USE" != "$name" ]; then
    echo "confronto non fatto: «$name» non è la chiave in uso. Non incollare altro: si rilancia il blocco quando è tornato il prompt."; return 2
  fi
  if [ "$value" = "$AWS_ACCESS_KEY_ID" ]; then echo "confronto con la chiave in uso («$KEY_IN_USE»): uguale"
  else echo "confronto con la chiave in uso («$KEY_IN_USE»): diversa"; return 1; fi
}

check_bucket_list() { # F: solo i nomi dei bucket del progetto della chiave in uso, a fsn1 e a nbg1; se ce n'è uno risponde 1
  local place out rc found=
  [ -n "$KEY_IN_USE" ] || { echo "Nessuna chiave in uso: l'elenco dei bucket non è stato chiesto."; return 2; }
  for place in fsn1 nbg1; do
    out=$(_aws "$place" list-buckets --query 'Buckets[].Name' --output text 2>&1); rc=$?
    if _not_fixed "$rc" "$out"; then echo "$place: correttivo del client non attivo: mi fermo (regola del correttivo)"; return 2
    elif [ "$rc" -ne 0 ]; then
      echo "$place: non riuscito (codice di uscita $rc): $(_reason "$out")"
    elif [ -z "$out" ] || [ "$out" = None ]; then echo "$place: nessun bucket"
    else echo "$place: $(printf '%s' "$out" | tr -s '[:space:]' ' ')"; found=1; fi
  done
  echo "[chiave «$KEY_IN_USE» · $(_now)]"
  [ -z "$found" ] || { echo "La chiave in uso («$KEY_IN_USE») ha dei bucket: non è una chiave di lettura-backup-prod."; return 1; }
}

show_policy() { # E7, E8: la policy del bucket di <unità>; ogni Access key compare solo come nome tra parentesi quadre
  local unit=${1:-} text rc name masked
  [ -n "$unit" ] && [ -n "${BUCKET[$unit]:-}" ] || { echo 'Uso: show_policy file-prod|backup-prod|file-test|backup-test|specchio'; return 2; }
  [ "$KEY_IN_USE" = "${OWNER_KEY[$unit]}" ] || { echo "Serve la chiave ${OWNER_KEY[$unit]}: use_key ${OWNER_KEY[$unit]}"; return 2; }
  text=$(_aws "${PLACE[$unit]}" get-bucket-policy --bucket "${BUCKET[$unit]}" --query Policy --output text); rc=$?
  if [ "$rc" -eq 0 ]; then
    for name in "${!KEY_ID[@]}"; do text=${text//"${KEY_ID[$name]}"/"[$name]"}; done
    masked=$(printf '%s\n' "$text" | sed -E 's#(p[0-9]+:)([^["][^"]*)#\1[chiave sconosciuta]#g; s#[A-Z0-9]{16,}#[chiave sconosciuta]#g')
    printf '%s\n' "$masked" | python3 -I -m json.tool 2>/dev/null || printf '%s\n' "$masked"
  fi
  echo "[${PLACE[$unit]} · chiave «$KEY_IN_USE» · $(_now)] codice di uscita: $rc"
  return "$rc"
}

_policy_text() { printf '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":%s},"Action":["s3:ListBucket","s3:GetObject"],"Resource":["arn:aws:s3:::foondaco-backup","arn:aws:s3:::foondaco-backup/*"]}]}' "$1"; }
put_policy_keys() { # F, J2, J6: la policy di foondaco-backup nella forma per chiave, per le chiavi <nome> di lettura-backup-prod
  local name place out rc err list= shown= sep=
  [[ $READ_PROJECT_ID =~ ^[0-9]+$ ]] || { echo "Manca l'id di lettura-backup-prod in READ_PROJECT_ID (B3)"; return 2; }
  [ "$KEY_IN_USE" = pgbackrest-prod ] || { echo 'Serve la chiave pgbackrest-prod: use_key pgbackrest-prod'; return 2; }
  [ "$#" -ge 1 ] || { echo 'Uso: put_policy_keys specchio-lettura [prova-ripristino]'; return 2; }
  for name in "$@"; do
    [ -n "$name" ] && [ -n "${KEY_ID[$name]:-}" ] || { echo "La chiave «$name» non è caricata in questo terminale. Policy non mandata: finito il blocco, lo si rilancia copiando le due parti dalla voce di «$name»."; return 1; }
    for place in fsn1 nbg1; do # la chiave funziona e non ha bucket? Le chiavi vanno al client solo come variabili d'ambiente
      out=$(AWS_ACCESS_KEY_ID=${KEY_ID[$name]}; AWS_SECRET_ACCESS_KEY=${KEY_SECRET[$name]}; _aws "$place" list-buckets --query 'Buckets[].Name' --output text 2>&1); rc=$?
      if [ "$rc" -eq 0 ]; then
        [ -z "$out" ] || [ "$out" = None ] || { echo "Prova di «$name» a $place: ha dei bucket, quindi non è una chiave di lettura-backup-prod. Policy non mandata: finito il blocco, lo si rilancia copiando le due parti dalla voce di «$name»."; return 1; }
      elif _not_fixed "$rc" "$out"; then
        echo "Prova di «$name» a $place: correttivo del client non attivo. Policy non mandata (regola del correttivo)."; return 1
      else
        case $(_code "$out") in
          InvalidAccessKeyId|SignatureDoesNotMatch) echo "Prova di «$name» a $place: $(_code "$out"), la chiave non funziona. Policy non mandata: finito il blocco, lo si rilancia copiando le due parti dalla voce di «$name» (una chiave appena creata può metterci qualche minuto)."; return 1 ;;
          *) echo "Prova di «$name» a $place: non riuscita ($(_reason "$out")); vado avanti" ;;
        esac
      fi
    done
    list+="$sep\"arn:aws:iam:::user/p$READ_PROJECT_ID:${KEY_ID[$name]}\""
    shown+="$sep\"arn:aws:iam:::user/p$READ_PROJECT_ID:[$name]\""
    sep=,
  done
  [ "$#" -eq 1 ] || { list="[$list]"; shown="[$shown]"; }
  echo 'Policy che mando, con il nome delle chiavi al posto delle Access key:'
  _policy_text "$shown" | python3 -I -m json.tool
  err=$(_aws fsn1 put-bucket-policy --bucket foondaco-backup --policy file:///dev/stdin 2>&1 >/dev/null < <(_policy_text "$list")); rc=$?
  for name in "$@"; do err=${err//"${KEY_ID[$name]}"/"[$name]"}; done
  [ -z "$err" ] || printf '%s\n' "$err"
  echo "[fsn1 · chiave «$KEY_IN_USE» · $(_now)] codice di uscita: $rc"
  return "$rc"
}

show_config() { # E1–E8: versioning, ciclo di vita, Object Lock e policy del bucket di <unità>, con la sua chiave
  local unit=${1:-} b place
  [ -n "$unit" ] && [ -n "${BUCKET[$unit]:-}" ] || { echo 'Uso: show_config file-prod|backup-prod|file-test|backup-test|specchio'; return 2; }
  use_key "${OWNER_KEY[$unit]}" || return 1
  b=${BUCKET[$unit]} place=${PLACE[$unit]}
  echo "== E1: versioning di $b"; s3 "$place" get-bucket-versioning --bucket "$b"
  echo "== E2-E4: ciclo di vita di $b"; s3 "$place" get-bucket-lifecycle-configuration --bucket "$b"
  echo "== E5-E6: Object Lock di $b"; s3 "$place" get-object-lock-configuration --bucket "$b"
  echo "== E7-E8: policy di $b"; show_policy "$unit"
}

test_ops005() { # G1–G5: sovrascrittura e recupero di un file (test_ops005 file-prod, poi test_ops005 file-test)
  local unit=${1:-} b place k=prova-ops-005.txt v1 v2 id
  case $unit in file-prod|file-test) ;; *) echo 'Uso: test_ops005 file-prod oppure test_ops005 file-test'; return 2 ;; esac
  use_key "$unit" || return 1
  b=${BUCKET[$unit]} place=${PLACE[$unit]}
  s3 "$place" list-object-versions --bucket "$b" --prefix "$k" >/dev/null || return 1
  for id in $(_versions_of "$k" | cut -d ' ' -f 2); do
    echo "Prima di G1: tolgo la versione $id rimasta da una prova interrotta"
    s3 "$place" delete-object --bucket "$b" --key "$k" --version-id="$id"
  done
  printf 'versione 1\n' > "$WORK/v1.txt"; printf 'versione 2\n' > "$WORK/v2.txt"
  echo "== G1: due scritture di $k in $b"
  s3 "$place" put-object --bucket "$b" --key "$k" --body "$WORK/v1.txt" || return 1
  v1=$(_json VersionId)
  s3 "$place" put-object --bucket "$b" --key "$k" --body "$WORK/v2.txt" || return 1
  v2=$(_json VersionId)
  echo "G1: VersionId della prima scrittura «$v1», della seconda «$v2»"
  [ -n "$v1" ] && [ -n "$v2" ] && [ "$v1" != "$v2" ] || { echo 'G1: non ci sono due VersionId diversi: mi fermo (il versioning è attivo? E1)'; return 1; }
  echo "== G2: versioni di $k"
  s3 "$place" list-object-versions --bucket "$b" --prefix "$k" || return 1
  echo "G2: versioni $(_versions_of "$k" | grep -c '^versione '); la più recente è la seconda scrittura: $(_versions_of "$k" | grep -q "^versione $v2 più-recente" && echo sì || echo no)"
  echo "== G3: lettura della prima versione"
  s3 "$place" get-object --bucket "$b" --key "$k" --version-id="$v1" "$WORK/letto.txt" || return 1
  echo "G3: il file letto contiene «$(cat "$WORK/letto.txt")»"
  echo "== G4: recupero della prima versione, poi lettura senza --version-id"
  s3 "$place" copy-object --bucket "$b" --key "$k" --copy-source "$b/$k?versionId=$v1" || return 1
  s3 "$place" get-object --bucket "$b" --key "$k" "$WORK/letto.txt" || return 1
  echo "G4: il file letto contiene «$(cat "$WORK/letto.txt")»"
  s3 "$place" list-object-versions --bucket "$b" --prefix "$k" || return 1
  echo "G4: versioni $(_versions_of "$k" | grep -c '^versione ')"
  echo "== G5: pulizia, una versione alla volta"
  for id in $(_versions_of "$k" | cut -d ' ' -f 2); do
    s3 "$place" delete-object --bucket "$b" --key "$k" --version-id="$id"
  done
  s3 "$place" list-object-versions --bucket "$b" --prefix "$k" || return 1
  echo "G5: versioni e delete marker rimasti: $(_versions_of "$k" | wc -l)"
}

test_lock() { # H1–H5: le versioni bloccate dello specchio, con la chiave specchio-scrittura; risponde 0 solo se arriva in fondo
  local b=foondaco-specchio k=prova-blocco.txt md5 t0 vh1 until1 h4 verdict rc
  use_key specchio-scrittura || return 1
  printf 'prova del blocco, %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$WORK/blocco.txt"
  md5=$(openssl dgst -md5 -binary "$WORK/blocco.txt" | openssl base64 -A)
  echo "== H1: scrittura di $k con Content-MD5 $md5"
  t0=$(date +%s)
  s3 nbg1 put-object --bucket "$b" --key "$k" --body "$WORK/blocco.txt" --content-md5 "$md5" || return 1
  vh1=$(_json VersionId)
  [ -n "$vh1" ] || { echo 'H1: la risposta non ha un VersionId: mi fermo'; return 1; }
  echo "H1: VersionId «$vh1»"
  echo "== H2: conservazione della versione $vh1"
  s3 nbg1 get-object-retention --bucket "$b" --key "$k" --version-id="$vh1" || { echo 'H2: lettura non riuscita: mi fermo prima di H3'; return 1; }
  until1=$(_json Retention RetainUntilDate)
  verdict=$(_retention "$(_json Retention Mode)" "$until1" "$t0"); rc=$?
  echo "H2: $verdict"
  [ "$rc" -eq 0 ] || { echo 'H2: mi fermo prima di H3; si ripete E5'; return 1; }
  echo "== H3: cancellazione definitiva della versione $vh1 (attesa: AccessDenied)"
  s3 nbg1 delete-object --bucket "$b" --key "$k" --version-id="$vh1"
  s3 nbg1 list-object-versions --bucket "$b" --prefix "$k" || { echo 'H3: lista non riuscita: mi fermo'; return 1; }
  if _versions_of "$k" | grep -q "^versione $vh1 "; then echo "H3: la versione $vh1 c'è ancora: sì"
  else echo "H3: la versione $vh1 c'è ancora: no: il blocco non funziona, mi fermo"; return 1; fi
  echo "== H4: conservazione accorciata della versione $vh1 (attesa: AccessDenied)"
  h4=$(_day_before "$until1") || { echo "H4: il giorno prima di $until1 non è nel futuro o non è precedente: non lo mando"; return 1; }
  echo "H4: data di H2 $until1; data mandata $h4 (${h4}T00:00:00Z)"
  s3 nbg1 put-object-retention --bucket "$b" --key "$k" --version-id="$vh1" --retention "Mode=COMPLIANCE,RetainUntilDate=${h4}T00:00:00Z"
  s3 nbg1 get-object-retention --bucket "$b" --key "$k" --version-id="$vh1" || { echo 'H4: rilettura non riuscita: mi fermo'; return 1; }
  if [ "$(_json Retention RetainUntilDate)" = "$until1" ]; then echo "H4: la data della versione $vh1 è ancora quella di H2: sì"
  else echo "H4: la data della versione $vh1 è ancora quella di H2: no: il blocco non funziona, mi fermo"; return 1; fi
  echo "== H5: cancellazione senza --version-id, poi lettura della versione $vh1"
  s3 nbg1 delete-object --bucket "$b" --key "$k"
  s3 nbg1 list-object-versions --bucket "$b" --prefix "$k"
  echo "H5: la versione più recente è un delete marker: $(_versions_of "$k" | grep -q '^delete-marker .* più-recente' && echo sì || echo no)"
  s3 nbg1 get-object --bucket "$b" --key "$k" --version-id="$vh1" "$WORK/letto.txt" &&
    echo "H5: la versione $vh1 si legge ancora e contiene «$(cat "$WORK/letto.txt")»"
}

test_h6() { # H6, solo informativo (OPS-T01b): scrittura nello specchio senza Content-MD5 e senza checksum
  local b=foondaco-specchio k=prova-senza-md5.txt t0 vid
  use_key specchio-scrittura || return 1
  printf 'prova senza Content-MD5, %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$WORK/senza-md5.txt"
  echo "== H6: scrittura di $k senza Content-MD5 né checksum (AWS_REQUEST_CHECKSUM_CALCULATION=$AWS_REQUEST_CHECKSUM_CALCULATION)"
  t0=$(date +%s)
  s3 nbg1 put-object --bucket "$b" --key "$k" --body "$WORK/senza-md5.txt" || { echo 'H6: scrittura rifiutata (codice qui sopra)'; return 0; }
  vid=$(_json VersionId)
  if s3 nbg1 get-object-retention --bucket "$b" --key "$k" --version-id="$vid"; then
    echo "H6: accettata; $(_retention "$(_json Retention Mode)" "$(_json Retention RetainUntilDate)" "$t0")"
  else
    echo 'H6: accettata, ma la lettura della conservazione non è riuscita (codice qui sopra)'
  fi
  echo 'H6: ora la nascondo con un delete marker, come in H5'
  s3 nbg1 delete-object --bucket "$b" --key "$k"
}

watch_revocation() { # J4: con la chiave prova-ripristino, la lista di J2 subito e poi ogni 5 minuti, finché è rifiutata due volte di fila con InvalidAccessKeyId; al massimo 60 minuti
  local start n=0 now t out rc code refusals=0 last_ok= first_refusal=
  [ "$KEY_IN_USE" = prova-ripristino ] || { echo "J4 si fa con la chiave temporanea: use_key prova-ripristino (ora in uso: «${KEY_IN_USE:-nessuna}»)"; return 2; }
  start=$(date +%s)
  echo "J4: chiave «$KEY_IN_USE»; una prova subito e poi ogni 5 minuti, al massimo per 60 minuti. Per fermarla prima: Ctrl+C"
  while :; do
    now=$(date +%s)
    if [ "$now" -gt $((start + 300 * n + 60)) ]; then # in ritardo di più di un minuto: le prove perse non si recuperano
      n=$(( (now - start + 299) / 300 ))
      echo "$(date '+%H:%M:%S') prove saltate: il computer era sospeso, o una chiamata è durata più di 5 minuti"
      [ "$n" -le 12 ] || { echo 'J4: passati 60 minuti'; break; }
      while [ "$(date +%s)" -lt $((start + 300 * n)) ]; do sleep 5; done
      continue
    fi
    t=$(date '+%H:%M:%S')
    out=$(_aws fsn1 list-objects-v2 --bucket foondaco-backup --max-items 5 2>&1 >/dev/null); rc=$?
    code=$(_code "$out")
    if _not_fixed "$rc" "$out"; then echo "$t correttivo del client non attivo: la serie non vale, mi fermo (regola del correttivo)"; return 2
    elif [ "$rc" -eq 0 ]; then echo "$t lista riuscita"; last_ok=$t refusals=0 first_refusal=
    elif [ "$code" = InvalidAccessKeyId ]; then
      refusals=$((refusals + 1)); [ "$refusals" -gt 1 ] || first_refusal=$t
      echo "$t lista rifiutata: $code"
    elif [ -n "$code" ] && ! [[ $code =~ ^(SlowDown|InternalError|ServiceUnavailable|RequestTimeout|RequestTimeTooSkewed|Throttling|TooManyRequests|429|5[0-9][0-9])$ ]]; then
      refusals=0 first_refusal=
      echo "$t lista rifiutata con un altro codice: $code (non è la revoca attesa)"
    else echo "$t errore del client, della rete o del fornitore, non conta: $(_reason "$out")"; fi
    [ "$refusals" -lt 2 ] || break
    n=$((n + 1))
    [ "$n" -le 12 ] || { echo 'J4: passati 60 minuti'; break; }
    while [ "$(date +%s)" -lt $((start + 300 * n)) ]; do sleep 5; done
  done
  if [ "$refusals" -ge 2 ]; then
    echo "J4: ultima lista riuscita alle ${last_ok:-(nessuna)}; prima delle due rifiutate di fila con InvalidAccessKeyId alle $first_refusal"
  else
    echo "J4: ultima lista riuscita alle ${last_ok:-(nessuna)}; due rifiuti di fila con InvalidAccessKeyId: nessuno"
  fi
}

clean_leftovers() { # avanzi di I2: cancella gli oggetti rimasti sotto check-bucket-isolation/ nel bucket di <unità>
  local unit=${1:-} b place key n=0 keys=()
  [ -n "$unit" ] && [ -n "${BUCKET[$unit]:-}" ] || { echo 'Uso: clean_leftovers file-prod|backup-prod|file-test|backup-test|specchio'; return 2; }
  use_key "${OWNER_KEY[$unit]}" || return 1
  b=${BUCKET[$unit]} place=${PLACE[$unit]}
  s3 "$place" list-objects-v2 --bucket "$b" --prefix check-bucket-isolation/ >/dev/null || return 1
  mapfile -t keys < <(printf '%s' "$OUT" | python3 -I -c 'import json, sys
for o in json.loads(sys.stdin.read() or "{}").get("Contents") or []:
    print(o["Key"])')
  for key in "${keys[@]}"; do
    case $key in check-bucket-isolation/?*) ;; *) continue ;; esac
    s3 "$place" delete-object --bucket "$b" --key "$key" >/dev/null && n=$((n + 1))
  done
  echo "$b: cancellati $n oggetti sotto check-bucket-isolation/ (nei bucket con le versioni restano nascosti da un delete marker)"
}

[ -x /usr/local/bin/aws ] || echo 'ATTENZIONE: il client aws non è in /usr/local/bin (README, passo 1)'
if [[ -o history ]]; then echo 'cronologia: ACCESA: chiudi questo terminale e aprine uno nuovo'; else echo 'cronologia: spenta'; fi
if [ "${TERM_PROGRAM:-}" = vscode ] || compgen -e | grep -q '^VSCODE_'; then
  echo "terminale: $(ps -o comm= -p "$PPID"), ma è il terminale di VS Code o ne viene: chiudilo e apri il Terminale di Ubuntu"
else
  echo "terminale: $(ps -o comm= -p "$PPID") (shell $$, $(_now))"
fi
if [ -n "$CLIENT_READY" ]; then echo "correttivo del client: attivo ($CLIENT_VERSION)"
else echo 'ATTENZIONE: correttivo del client non attivo: non caricare chiavi qui; chiudi questo terminale e dillo a Claude (regola del correttivo)'; fi
```

**Uso delle chiavi.**

- `load_key file-prod`. Il terminale chiede «Access key di «file-prod» (incolla e premi Invio; non compare)»: si apre la voce nel gestore di password, si copia l'Access key, la si incolla e si preme Invio. Non compare nulla, poi «ricevuta». Lo stesso per la Secret key.
- Una parte di chiave si incolla solo quando la sua domanda è già sullo schermo, e un blocco solo quando il terminale ha finito il precedente (è tornata la riga che finisce con `$`). Una chiave incollata altrove (prima della domanda, fuori da queste domande, o dentro un comando) compare sullo schermo ed è esposta: passo 12.
- `use_key file-prod`, poi i comandi.
- Ogni blocco carica con `load_key` le chiavi che usa, tranne D1–D5, che usano quelle del primo blocco di D, J4, che usa quella di J2, nello stesso terminale, e I2, dove le chiavi le chiede lo script. Se una chiave è già caricata in quella finestra, il suo `load_key` la chiede di nuovo: la si incolla di nuovo dalla stessa voce.
- Se `load_key` rifiuta le due parti (per esempio «sembrano scambiate» o «uguale a una parte di …»), o se a una sua domanda si è premuto Ctrl+C, quella chiave non è caricata. Le domande che seguono nel blocco arrivano lo stesso, compresa quella di `compare_key` in F e J2: si risponde a ciascuna con la voce che nomina (con Invio da solo la domanda torna), e finito il blocco lo si rilancia.
- Se un comando risponde `InvalidAccessKeyId` o `SignatureDoesNotMatch`, la chiave è incollata male: `load_key <nome>` di nuovo, ricopiando le due parti dalla voce, poi si ripete il comando o il blocco. Una chiave appena creata può non funzionare ancora: si riprova dopo qualche minuto. In J4, invece, `InvalidAccessKeyId` è l'esito atteso.
- Alla fine si chiude la finestra (`exit`): le chiavi spariscono con lei. Ogni chiusura si dice a Claude (K3).

**Come si leggono le uscite.**

- Un comando riuscito senza niente da dire stampa solo la riga finale, con «codice di uscita: 0». Succede per le modifiche di D e per il versioning di un bucket mai versionato.
- Un errore stampa una riga vuota, poi `aws: [ERROR]: An error occurred (<codice>) when calling the <operazione> operation: <testo>`, con il codice di uscita 254. Conta il codice tra parentesi. Dopo i due punti spesso non c'è niente: Hetzner non manda il testo, e il correttivo fa vedere il codice lo stesso.
- Il codice `(None)` vuol dire che il fornitore non ha mandato nemmeno il codice: non è un esito, lo si dice a Claude.
- Un errore di rete non ha il codice tra parentesi, per esempio `Could not connect to the endpoint URL`.
- Non sono errori di rete, e nemmeno esiti, la riga `aws: [ERROR]: argument of type 'NoneType' is not a container or iterable` (codice di uscita 255), la riga «correttivo del client alterato o non attivo: comando non mandato» (codice di uscita 3) e ogni riga che dice «correttivo del client non attivo» (di `s3`, `load_key`, `check_bucket_list`, `put_policy_keys` e `watch_revocation`): il correttivo non è attivo, e il riepilogo di quel passo non vale. Ci si ferma e lo si dice a Claude (regola del correttivo).
- Un comando scritto male non arriva al fornitore: il client risponde `aws: error: …` (per esempio `expected one argument`), con il codice di uscita 252. Non è un esito: lo si dice a Claude.

### 5. Configurazione (D0–D5) (utente)

**D0.** Prima di caricare la prima chiave, l'utente legge in questa sezione il blocco del passo 4 e i comandi dei passi 5–12, compreso il blocco di variabili di I2, e lo dice a Claude. Un comando cambiato dopo D0 si rilegge prima di lanciarlo (regola della lettura).

D3 e D4 si fanno almeno 15 minuti dopo la creazione dello specchio (C4): prima, la rilettura di D3 potrebbe dare la configurazione vecchia. In un terminale delle chiavi nuovo, dopo il blocco del passo 4:

```bash
load_key file-prod
load_key file-test
load_key specchio-scrittura
load_key pgbackrest-prod
```

**D1.** Versioning dei due bucket dei file:

```bash
use_key file-prod
s3 fsn1 put-bucket-versioning --bucket foondaco-file --versioning-configuration Status=Enabled
use_key file-test
s3 fsn1 put-bucket-versioning --bucket foondaco-file-test --versioning-configuration Status=Enabled
```

**D2.** Ciclo di vita dei due bucket dei file:

```bash
use_key file-prod
s3 fsn1 put-bucket-lifecycle-configuration --bucket foondaco-file --lifecycle-configuration '{"Rules":[{"ID":"versioni-precedenti","Status":"Enabled","Prefix":"","NoncurrentVersionExpiration":{"NoncurrentDays":30},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":7}},{"ID":"delete-marker-scaduti","Status":"Enabled","Prefix":"","Expiration":{"ExpiredObjectDeleteMarker":true}}]}'
use_key file-test
s3 fsn1 put-bucket-lifecycle-configuration --bucket foondaco-file-test --lifecycle-configuration '{"Rules":[{"ID":"versioni-precedenti","Status":"Enabled","Prefix":"","NoncurrentVersionExpiration":{"NoncurrentDays":30},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":7}},{"ID":"delete-marker-scaduti","Status":"Enabled","Prefix":"","Expiration":{"ExpiredObjectDeleteMarker":true}}]}'
```

**D3.** Conservazione predefinita dello specchio. Il comando dopo `use_key` prima rilegge la configurazione, per controllare C4: deve rispondere `"ObjectLockEnabled": "Enabled"` (la prima volta senza regola), e solo allora manda la modifica. Se il blocco si ripete dopo una modifica riuscita, la rilettura mostra già la regola e la modifica, uguale, parte di nuovo; dopo una modifica non riuscita la regola non c'è ancora. L'ora da annotare è quella dell'ultima modifica riuscita. Se risponde `ObjectLockConfigurationNotFoundError`, lo specchio è stato creato senza Object Lock: la modifica non parte, compare «D3: la modifica non è partita o non è riuscita», lo si dice a Claude e lo specchio si rifà (passo 3).

```bash
use_key specchio-scrittura
s3 nbg1 get-object-lock-configuration --bucket foondaco-specchio &&
  [ "$(_json ObjectLockConfiguration ObjectLockEnabled)" = Enabled ] &&
  s3 nbg1 put-object-lock-configuration --bucket foondaco-specchio --object-lock-configuration '{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"COMPLIANCE","Days":45}}}' ||
  echo 'D3: la modifica non è partita o non è riuscita: lo si dice a Claude'
```

**D4.** Ciclo di vita dello specchio, a 45 giorni:

```bash
use_key specchio-scrittura
s3 nbg1 put-bucket-lifecycle-configuration --bucket foondaco-specchio --lifecycle-configuration '{"Rules":[{"ID":"versioni-precedenti","Status":"Enabled","Prefix":"","NoncurrentVersionExpiration":{"NoncurrentDays":45},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":7}},{"ID":"delete-marker-scaduti","Status":"Enabled","Prefix":"","Expiration":{"ExpiredObjectDeleteMarker":true}}]}'
```

**D5.** Policy di `foondaco-backup`, nella forma per progetto: tutte le chiavi di `lettura-backup-prod` possono solo elencare e leggere.

```bash
use_key pgbackrest-prod
s3 fsn1 put-bucket-policy --bucket foondaco-backup --policy '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam:::user/p16852089"},"Action":["s3:ListBucket","s3:GetObject"],"Resource":["arn:aws:s3:::foondaco-backup","arn:aws:s3:::foondaco-backup/*"]}]}'
```

Ogni modifica stampa solo la riga finale, con «codice di uscita: 0». L'ora di quella riga è l'ora da annotare: l'uscita intera va a Claude. Con `InvalidAccessKeyId` o `SignatureDoesNotMatch` la chiave è incollata male: `load_key` di nuovo e si ripete quel passo («Uso delle chiavi»). Su `foondaco-backup-test` non si configura niente, e su `foondaco-backup` solo la policy. Se un comando di D risponde con un errore che parla di checksum, ci si ferma e lo si dice a Claude. Per queste modifiche il client manda sempre un checksum CRC64NVME, perché il protocollo lo richiede.

Le regole del ciclo di vita, nella forma della documentazione di Hetzner (`"Prefix": ""` vale per tutto il bucket):

- `versioni-precedenti`: una versione che non è più la corrente si cancella dopo 30 giorni (45 sullo specchio); un caricamento in più parti interrotto si cancella dopo 7 giorni.
- `delete-marker-scaduti`: un delete marker rimasto senza versioni si toglie.

Nessuna regola fa scadere le versioni correnti. Per le versioni precedenti Hetzner accetta solo `NoncurrentDays`.

### 6. Riletture (E1–E8) (utente)

Almeno 15 minuti dopo l'ultima ora di C4 e di D. Il blocco carica le cinque chiavi proprietarie: nel terminale di D, se è ancora aperto, chiede di nuovo anche quelle già caricate, e si incollano di nuovo. Nella forma per chiave (passo 7) serve anche `specchio-lettura`, che `show_policy` deve riconoscere: prima del blocco, `load_key specchio-lettura`.

```bash
load_key file-prod
load_key file-test
load_key specchio-scrittura
load_key pgbackrest-prod
load_key pgbackrest-test
show_config file-prod
show_config file-test
show_config specchio
show_config backup-prod
show_config backup-test
```

| Riga | `foondaco-file`, `foondaco-file-test` | `foondaco-specchio` | `foondaco-backup` | `foondaco-backup-test` |
|---|---|---|---|---|
| E1 versioning | `"Status": "Enabled"` (e `"MFADelete": "Disabled"`, normale su Hetzner) | `"Status": "Enabled"`: Object Lock lo accende da sé | nessuna uscita, solo la riga finale | nessuna uscita, solo la riga finale |
| E2–E4 ciclo di vita | le due regole di D2, con 30 giorni (elencate in ordine di nome) | le due regole di D4, con 45 giorni | `NoSuchLifecycleConfiguration` | `NoSuchLifecycleConfiguration` |
| E5–E6 Object Lock | `ObjectLockConfigurationNotFoundError` | `"ObjectLockEnabled": "Enabled"` e la regola `"Mode": "COMPLIANCE"`, `"Days": 45` | `ObjectLockConfigurationNotFoundError` | `ObjectLockConfigurationNotFoundError` |
| E7–E8 policy | `NoSuchBucketPolicy` | `NoSuchBucketPolicy` | il testo di D5, oppure quello della forma per chiave | `NoSuchBucketPolicy` |

E7: prima di incollare l'uscita, l'utente la guarda. Dopo `p<id>:` può esserci solo un nome tra parentesi quadre. Se c'è altro, non la incolla e lo dice a Claude a parole.

### 7. Prova della policy (F1–F2) (utente)

Subito dopo E, nello stesso terminale, con `specchio-lettura`. Il blocco controlla prima la chiave: `compare_key` chiede di nuovo l'Access key dalla voce `specchio-lettura` e dice «uguale» o «diversa»; `check_bucket_list` chiede i bucket del suo progetto, che non deve averne. F1 e F2 non partono se `compare_key` non dice «uguale», o se `check_bucket_list` trova un bucket o dice che il correttivo non è attivo. È anche il blocco di «F1–F2» della regola della policy, qui sotto, e di J2 e J6.

```bash
load_key specchio-lettura
use_key specchio-lettura
confronto=1; compare_key specchio-lettura && confronto=0
if check_bucket_list && [ "$confronto" -eq 0 ]; then
  s3 fsn1 list-objects-v2 --bucket foondaco-backup --max-items 5
  printf 'prova di sola lettura\n' > "$WORK/prova.txt"
  s3 fsn1 put-object --bucket foondaco-backup --key prova-sola-lettura.txt --body "$WORK/prova.txt"
else echo 'F1 e F2 non partono: il motivo è nelle righe qui sopra. Non incollare niente ora.'; fi
```

- Le domande sono sempre tre, tutte dalla voce `specchio-lettura`: Access key e Secret key per `load_key`, poi di nuovo l'Access key per `compare_key`. Dopo la terza le domande sono finite: alla riga che finisce con `$` non si incolla mai una parte di chiave, solo un blocco.
- `compare_key` deve dire «uguale», e `check_bucket_list` «fsn1: nessun bucket» e «nbg1: nessun bucket». Con «diversa», con «confronto non fatto» (le due parti rifiutate da `load_key`) o con un bucket nell'elenco, F1 e F2 non partono: si rilancia il blocco, copiando con attenzione dalla voce `specchio-lettura`.
- Una riga «non riuscito» di `check_bucket_list` non ferma F1 e F2, ma il controllo non è completo e quel giro non vale per F: si segue il punto degli errori qui sotto, poi si rilancia il blocco; se resta, lo si dice a Claude.
- **F1**, la lista: codice di uscita 0.
- **F2**, la scrittura: `AccessDenied`.
- L'uscita va a Claude per intero, dalla prima domanda di `load_key` in poi: il controllo della chiave si incolla insieme a F1 (lista di controllo, F).
- Un errore di chiave (`InvalidAccessKeyId`, `SignatureDoesNotMatch`) o di rete non è un esito: si rilancia il blocco, che chiede di nuovo la chiave, oppure si aspetta qualche minuto e si ripete.
- Se F2 è riuscita, il file di prova si cancella:

```bash
load_key pgbackrest-prod
use_key pgbackrest-prod
s3 fsn1 delete-object --bucket foondaco-backup --key prova-sola-lettura.txt
```

**Forma per chiave.** Si usa se F1 è rifiutata con `AccessDenied`, oppure se F2 riesce (lista di controllo, F); nella forma per progetto anche in J2, se la lista della chiave temporanea è rifiutata con `AccessDenied`, ma lì con il primo blocco di J2 (lista di controllo, J2). Dopo F:

```bash
load_key pgbackrest-prod
load_key specchio-lettura
use_key pgbackrest-prod
put_policy_keys specchio-lettura
```

`put_policy_keys` prima prova `specchio-lettura`: se è rifiutata (`InvalidAccessKeyId`, `SignatureDoesNotMatch`) o ha dei bucket, non manda niente e dice perché; con ogni altro errore, per esempio di rete o del fornitore, lo scrive («non riuscita (…); vado avanti») e manda lo stesso; se il correttivo non è attivo, non manda niente. Poi mostra la policy con i nomi al posto delle chiavi e la manda. Il testo che manda, con un segnaposto al posto della Access key (16852089 è l'id di `lettura-backup-prod`):

```json
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam:::user/p16852089:<Access key di specchio-lettura>"},"Action":["s3:ListBucket","s3:GetObject"],"Resource":["arn:aws:s3:::foondaco-backup","arn:aws:s3:::foondaco-backup/*"]}]}
```

Con due chiavi (J2) il principale diventa un elenco: `"AWS":["arn:aws:iam:::user/p16852089:<Access key di specchio-lettura>","arn:aws:iam:::user/p16852089:<Access key della chiave temporanea>"]`.

Poi la **regola della policy**, che vale anche in J2, in J6 e al passo 12:

1. si annota l'ora della riga finale di `put_policy_keys`, e la sua uscita va a Claude;
2. si aspettano 15 minuti;
3. E7, nello stesso terminale: `use_key pgbackrest-prod`, poi `show_policy backup-prod`, che deve mostrare solo le chiavi attese in quel momento, ciascuna come nome tra parentesi quadre (qui `[specchio-lettura]`). Se quel terminale è stato chiuso, in uno nuovo, dopo il blocco del passo 4, in quest'ordine: `load_key pgbackrest-prod`, `load_key specchio-lettura`, fra J2 e J3 anche `load_key prova-ripristino`, poi `use_key pgbackrest-prod` e `show_policy backup-prod`. Una chiave della policy che non è caricata compare come `[chiave sconosciuta]`: la si carica e si ripete `show_policy`, senza aspettare altri 15 minuti, perché la policy non è cambiata. Prima di incollare l'uscita la si guarda, come in E7 (passo 6);
4. F1–F2, con il blocco di F qui sopra.

In «Valori letti» si annota quale forma è in uso.

### 8. OPS-005: sovrascrittura e recupero (G1–G5) (utente)

```bash
load_key file-prod
load_key file-test
test_ops005 file-prod
test_ops005 file-test
```

Le due chiavi si caricano all'inizio, così nessuna domanda arriva mentre una prova è in corso. Ogni prova stampa le parti «== G1» … «== G5», con le risposte del client e una riga di riepilogo per passo. L'uscita intera va a Claude. Il risultato atteso:

| Riga | Riepilogo atteso |
|---|---|
| G1 | due `VersionId` diversi |
| G2 | «versioni 2; la più recente è la seconda scrittura: sì» |
| G3 | «il file letto contiene «versione 1»» |
| G4 | «il file letto contiene «versione 1»» e «versioni 3». Su Hetzner la risposta di `copy-object` può non avere un `VersionId`: le versioni le conta la lista |
| G5 | «versioni e delete marker rimasti: 0» |

Con un errore la prova si ferma. Rilanciandola, prima di G1 toglie le versioni di `prova-ops-005.txt` rimaste dalla prova interrotta. Su Hetzner la cancellazione di una versione che non esiste non dà errore: G5 si giudica dalla lista finale.

### 9. Specchio: versioni bloccate (H1–H6) (utente)

Dopo E5, con `specchio-scrittura`, nello stesso terminale:

```bash
load_key specchio-scrittura
test_lock && test_h6
```

`test_h6` parte solo se `test_lock` è arrivata in fondo (H5): se `test_lock` si ferma, H6 non si fa (lista di controllo, H). L'uscita intera va a Claude.

| Riga | Cosa fa | Atteso |
|---|---|---|
| H1 | Scrive `prova-blocco.txt` con il `Content-MD5` calcolato da `openssl` | Riuscita, con il `VersionId` stampato |
| H2 | Legge la conservazione di quella versione. Il client stampa la data in UTC, così: `2027-01-02T14:56:31.344846+00:00` | «modo COMPLIANCE, scadenza …; attesa circa …: va bene». Con «NON va bene», o se la lettura non riesce, la prova si ferma prima di H3 e si ripete E5 (lista di controllo, H) |
| H3 | Cancellazione definitiva con il `VersionId` | `AccessDenied` (il testo dopo il codice può essere «forbidden by object lock»), poi «la versione … c'è ancora: sì». Con «no» il blocco non funziona: la prova si ferma (lista di controllo, H) |
| H4 | Calcola il giorno prima della data di H2 (`AAAA-MM-GG`) e lo mostra accanto a quella. Manda `Mode=COMPLIANCE,RetainUntilDate=<giorno>T00:00:00Z` solo se il giorno è nel futuro e precedente alla data di H2. Una data più lontana allungherebbe il blocco per sempre: per questo la calcola e la controlla la funzione, non si scrive a mano | `AccessDenied`, poi «la data della versione … è ancora quella di H2: sì». Con «no» la prova si ferma |
| H5 | Cancellazione senza `--version-id` | «la versione più recente è un delete marker: sì», poi la versione di H1 si legge ancora |
| H6 | Solo informativo, per OPS-T01b, e solo dopo H5. Una scrittura senza `Content-MD5` né checksum, la lettura della sua conservazione, poi un delete marker | Uno dei tre esiti della lista di controllo: «accettata; modo COMPLIANCE … va bene»; «accettata, ma la lettura della conservazione non è riuscita», con `ObjectLockConfigurationNotFoundError` (cioè accettata senza conservazione); «scrittura rifiutata», con il codice |

Le versioni scritte nello specchio restano 45 giorni e nessuno può cancellarle: è lo scopo del blocco. Dopo, il ciclo di vita le toglie.

### 10. Isolamento delle unità (I1–I2) (utente)

**I1.** Lettura di `infra/scripts/check-bucket-isolation.sh` per intero, compreso il correttivo del client (le righe fra i segni `aws-cli-empty-message`, uguali a quelle del passo 4), prima di I2; poi lo si dice a Claude.

**I2.** In un terminale delle chiavi **nuovo**, dopo il blocco del passo 4 e **senza** `load_key`:

```bash
cd ~/gestionale-negozi && git branch --show-current
export FILE_PROD_BUCKET=foondaco-file FILE_PROD_ENDPOINT=https://fsn1.your-objectstorage.com FILE_PROD_REGION=fsn1 \
  BACKUP_PROD_BUCKET=foondaco-backup BACKUP_PROD_ENDPOINT=https://fsn1.your-objectstorage.com BACKUP_PROD_REGION=fsn1 \
  FILE_TEST_BUCKET=foondaco-file-test FILE_TEST_ENDPOINT=https://fsn1.your-objectstorage.com FILE_TEST_REGION=fsn1 \
  BACKUP_TEST_BUCKET=foondaco-backup-test BACKUP_TEST_ENDPOINT=https://fsn1.your-objectstorage.com BACKUP_TEST_REGION=fsn1 \
  MIRROR_DST_BUCKET=foondaco-specchio MIRROR_DST_ENDPOINT=https://nbg1.your-objectstorage.com MIRROR_DST_REGION=nbg1
if [[ $(git branch --show-current) = @(ops-t03|main) ]] && h=$(git rev-parse -q --verify HEAD:infra/scripts/check-bucket-isolation.sh) && [ "$h" = "$(git hash-object --no-filters infra/scripts/check-bucket-isolation.sh)" ]; then BASH_ENV= HOME=$(mktemp -d) PATH=/usr/local/bin:/usr/bin:/bin bash infra/scripts/check-bucket-isolation.sh; else echo "Script NON lanciato: il ramo non è ops-t03 né main, oppure infra/scripts/check-bucket-isolation.sh non è uguale, byte per byte, a quello dell'ultimo commit. Nessuna chiave è stata chiesta: non incollarne, e dillo a Claude."; false; fi
echo "codice di uscita: $?"
```

Il primo comando deve stampare `ops-t03` (dopo l'unione del compito, `main`). Lo script parte solo se il ramo è `ops-t03` o `main` (`@(ops-t03|main)` vuol dire «l'uno o l'altro») e se il file dello script è uguale, byte per byte, a quello salvato nell'ultimo commit: si confrontano due impronte, quella dello script nell'ultimo commit (`git rev-parse`) e quella del file nella cartella (`git hash-object`). Su `ops-t03` lo script è fermo dalla fase test, quindi è quello letto in I1; può cambiare solo tornando alla fase test (`TORNA AI TEST`, oppure `TORNA AL PIANO` e poi `APPROVO`), e allora lo si rilegge prima di lanciarlo. Su `main`, dopo l'unione, può averlo cambiato un compito successivo: prima di lanciarlo Claude controlla se è cambiato dopo I1 (`git log --oneline -- infra/scripts/check-bucket-isolation.sh`), e se sì lo si rilegge (regola della lettura). Se manca una delle due condizioni, il blocco scrive «Script NON lanciato…» e non chiede niente, e a Claude si incolla solo quella riga. Lo script parte senza file di avvio (`BASH_ENV=`), con una cartella di casa nuova e vuota (`HOME=$(mktemp -d)`) e con le sole cartelle di sistema (`PATH=/usr/local/bin:/usr/bin:/bin`): il suo client non legge e non scrive niente in `~/.aws`, e nessun programma delle cartelle della cartella di casa (come `~/.nvm/…/bin`) riceve le chiavi. Oltre al client, a ogni chiamata le ricevono solo `lsb_release` e `uname` di `/usr/bin` (e `getopt`, `cut` e `tr`, che `lsb_release` lancia), per pochi millesimi di secondo (riga 749); dentro il client gira anche il correttivo, che lo script scrive nella sua cartella temporanea, in sola lettura, e ricontrolla prima di ogni chiamata. Prima delle domande lo script controlla, senza chiavi e senza rete, che il client carichi il correttivo e sia il 2.39.4, e scrive «Correttivo del client: caricato (aws/aws-cli#10161)»; se non riesce, si ferma con una riga «risposta del client: …» (quando c'è) seguita da «ERRORE DI CONFIGURAZIONE: il correttivo del client non risulta caricato…», senza chiedere niente (regola del correttivo). Lo script chiede dodici parti, Access key e poi Secret key per ogni chiave, e dopo ognuna scrive «ricevuta»:

| Lo script chiede | Voce del gestore di password |
|---|---|
| «file di produzione» | `file-prod` |
| «backup di produzione» | `pgbackrest-prod` |
| «file di test» | `file-test` |
| «backup di test» | `pgbackrest-test` |
| «specchio» | `specchio-scrittura` |
| «sola lettura dello specchio» | `specchio-lettura` |

Poi lo script lavora da solo per qualche minuto. Atteso: ultima riga dello script `RIUSCITO: 148 controlli, nessuno fallito.`, poi la riga del blocco «codice di uscita: 0». L'utente incolla a Claude solo l'uscita dello script, dalla riga «check-bucket-isolation.sh: isolamento delle unità di archivio S3» alla sua ultima riga, quella subito prima di «codice di uscita: …»: «RIUSCITO …», oppure l'ultima delle righe «  - …» che seguono «FALLITO …», oppure la riga «Interrotto…», oppure la riga «ERRORE DI CONFIGURAZIONE…» o, se la seguono, la riga «Non incollare altre chiavi…». Se la riga «check-bucket-isolation.sh: …» non c'è, si incolla solo la riga «ERRORE DI CONFIGURAZIONE…». Prima la guarda (regola degli appunti): se contiene una riga che lo script non ha scritto, per esempio una chiave, non la incolla, lo dice a Claude a parole, e quella chiave è esposta (passo 12). Il numero di «codice di uscita» lo scrive a parole. Gli oggetti di prova cancellati restano nascosti da un delete marker nei bucket con le versioni. Il ciclo di vita li toglie dopo 30 giorni, o dopo 45 nello specchio, dove fino ad allora li tiene Object Lock.

**Avanzi.** Dopo un'interruzione, o se la pulizia dello script non è riuscita, in un terminale delle chiavi, tutto il blocco: prima carica le cinque chiavi, poi pulisce i cinque bucket (dove non c'è niente scrive «cancellati 0»).

```bash
load_key file-prod
load_key pgbackrest-prod
load_key file-test
load_key pgbackrest-test
load_key specchio-scrittura
clean_leftovers file-prod
clean_leftovers backup-prod
clean_leftovers file-test
clean_leftovers backup-test
clean_leftovers specchio
```

### 11. Chiave temporanea (J1–J6) (utente)

**J1.** Nella console, nel progetto `lettura-backup-prod` (si guarda che sia quello aperto, come al passo 2):

1. «Security» → «S3 credentials» → «Generate credentials», in alto a destra ora che c'è già una chiave;
2. «Description»: `prova-ripristino-AAAAMMGG`, con la data del giorno (per esempio `prova-ripristino-20261120`) → «Generate credentials»; quando compare la finestra «Credentials generated» si annota l'ora;
3. la voce `Hetzner S3 · lettura-backup-prod · prova-ripristino-AAAAMMGG`, con la stessa data, nel gestore di password, come al passo 2; poi si copia una parola qualsiasi, perché negli appunti resta una parte della chiave, e prima di inviare a Claude si guarda la casella (regola degli appunti).

Risposta a Claude: nell'elenco ci sono solo `specchio-lettura` e la chiave nuova.

Nel terminale delle chiavi questa chiave si chiama sempre `prova-ripristino`, senza data, così i comandi non cambiano da un mese all'altro. Alle domande «… di «prova-ripristino»» si copia dalla voce `… · prova-ripristino-AAAAMMGG` del giorno.

**J2, nella forma per chiave, prima di tutto.** La chiave nuova va aggiunta alla policy, in un terminale delle chiavi. Nella forma per progetto questo blocco serve solo se la lista di J2, qui sotto, è rifiutata con `AccessDenied` (lista di controllo, J2).

```bash
load_key pgbackrest-prod
load_key specchio-lettura
load_key prova-ripristino
use_key pgbackrest-prod
put_policy_keys specchio-lettura prova-ripristino
```

Una chiave appena creata può metterci qualche minuto a funzionare: se `put_policy_keys` dice che `prova-ripristino` non funziona, si aspetta qualche minuto e si rilancia il blocco. Poi la regola della policy (passo 7): ora annotata e uscita a Claude, 15 minuti, `show_policy backup-prod` che mostra `[specchio-lettura]` e `[prova-ripristino]`, F1–F2 con il blocco di F.

**J2, nelle due forme.** In un terminale delle chiavi che resta aperto fino a J4:

```bash
load_key prova-ripristino
use_key prova-ripristino
if compare_key prova-ripristino; then
  s3 fsn1 list-objects-v2 --bucket foondaco-backup --max-items 5
  printf 'prova di sola lettura\n' > "$WORK/prova.txt"
  s3 fsn1 put-object --bucket foondaco-backup --key prova-sola-lettura.txt --body "$WORK/prova.txt"
else echo 'Lista e scrittura non partono: il motivo è nelle righe qui sopra. Non incollare niente ora.'; fi
```

- Le domande sono sempre tre, tutte dalla voce `prova-ripristino-AAAAMMGG`: Access key e Secret key per `load_key`, poi di nuovo l'Access key per `compare_key`. Dopo la terza le domande sono finite: alla riga che finisce con `$` non si incolla mai una parte di chiave, solo un blocco.
- Atteso: «uguale», poi la lista riuscita, poi la scrittura rifiutata con `AccessDenied`. L'uscita intera va a Claude.
- Con «diversa» o «confronto non fatto», lista e scrittura non partono: si rilancia il blocco, copiando con attenzione dalla voce.
- Si annota il tempo da J1 alla prima lista riuscita.
- Un errore di chiave o di rete non è un esito: si rilancia il blocco, che chiede di nuovo la chiave, ogni 5 minuti, al massimo per 60 minuti da J1 (lista di controllo, J2).
- Lista rifiutata con `AccessDenied`: ci si ferma e lo si dice a Claude. Nella forma per progetto si passa alla forma per chiave con il primo blocco di J2 e la regola della policy, poi si rilancia questo blocco, entro 60 minuti da J1; nella forma per chiave si ricontrollano J1, E7 e i 15 minuti (lista di controllo, J2).
- Scrittura riuscita: il file di prova si cancella con `pgbackrest-prod`, come al passo 7; poi ci si ferma e lo si dice a Claude, prima di J3 (lista di controllo, J2).

**J3.** Nella console:

1. `lettura-backup-prod` → «Security» → «S3 credentials»;
2. nella riga la cui colonna «Description» dice `prova-ripristino-AAAAMMGG` (non `specchio-lettura`): menu «⋯» alla fine della riga → «Delete» → conferma;
3. si annota l'ora, subito dopo la conferma di «Delete»;
4. nell'elenco resta solo `specchio-lettura`: lo si dice a Claude a parole, con l'ora del punto 3. Niente schermate di questa pagina: come al passo 2, la colonna «Access Key» mostra per intero la chiave di `specchio-lettura`.

La documentazione di Hetzner non mostra questo menu. Se le voci sono diverse, le si scrive a Claude a parole, così come compaiono, senza schermate. J4 parte subito dopo la risposta del punto 4.

**J4.** Subito dopo J3, nel terminale di J2:

```bash
use_key prova-ripristino
watch_revocation
```

Stampa una riga per prova, subito e poi a 5, 10, … 60 minuti dall'inizio, e alla fine una riga di riepilogo; l'uscita intera va a Claude. Atteso: due rifiuti di fila con `InvalidAccessKeyId` entro 60 minuti dall'ora di J3. Le prove partono qualche minuto dopo J3: Claude ne confronta le ore con quella di J3.

- Le righe «non conta» (errori del client, della rete o del fornitore, per esempio `SlowDown`, `InternalError`, `ServiceUnavailable` o un numero 5xx) non interrompono la prova e non contano come rifiuti.
- Una riga «con un altro codice» interrompe la serie e si annota: se la chiave è sempre rifiutata così, si decide con `TORNA AI TEST`. Una riga «con un altro codice: None» invece non è un esito (il fornitore non ha mandato il codice): non porta a `TORNA AI TEST`, lo si dice a Claude.
- Se compare «correttivo del client non attivo: la serie non vale», ci si ferma e lo si dice a Claude: dopo J3 la serie non vale più, e J1–J4 si rifanno con una chiave temporanea nuova (regola del correttivo).
- Durante J4 il computer non si sospende. Se compare «prove saltate», alcune prove mancano: l'esito di J4 lo decide Claude.
- Se dopo 60 minuti la lista riesce ancora, nella forma per chiave si fa subito J6 e poi ci si ferma (lista di controllo, J4).

**J5.** Si cancella la voce della chiave temporanea nel gestore di password.

**J6, solo nella forma per chiave, dopo J4.** In un terminale delle chiavi:

```bash
load_key pgbackrest-prod
load_key specchio-lettura
use_key pgbackrest-prod
put_policy_keys specchio-lettura
```

Poi la regola della policy (passo 7): ora annotata e uscita a Claude, 15 minuti, `show_policy backup-prod` con solo `[specchio-lettura]`, F1–F2 con il blocco di F. Nella forma per progetto J6 non serve: lo si annota.

Per la prova mensile (OPS-004) la chiave temporanea si crea e si cancella nello stesso modo (J1, J3), con la data del giorno nella console e nel gestore di password; nel terminale si chiama sempre `prova-ripristino`. Nella forma per chiave, la policy cambia come in J2 e J6.

### 12. Chiave esposta o persa (utente)

**Chiave esposta**: comparsa sullo schermo, incollata in chat, oppure incollata fuori dalle domande senza eco (regola del terminale delle chiavi).

1. Si chiude subito quel terminale, senza incollarne l'uscita a Claude.
2. Nella console, nel progetto della chiave: «Security» → «S3 credentials» → menu «⋯» della riga → «Delete». Poi si crea una chiave nuova con lo stesso nome (passo 2). Una chiave temporanea esposta dopo J3 è già cancellata: non si rifà, e dei punti che seguono non serve nessuno. Lo si dice subito a Claude: se il terminale chiuso al punto 1 è quello di J2, Claude decide come finire J4, e annota l'esposizione per K3.
3. La voce del gestore di password prende i valori nuovi, al posto dei vecchi. Poi si copia una parola qualsiasi, perché negli appunti resta una parte della chiave, e prima di ogni invio a Claude si guarda la casella (regola degli appunti).
4. Se la policy è nella forma per chiave e nomina la chiave rifatta (`specchio-lettura`, oppure `prova-ripristino` fra J2 e J3), in un terminale delle chiavi nuovo si rimanda la policy con le chiavi che deve nominare in quel momento. Fra J2 e J3, finché la chiave temporanea esiste: il primo blocco di J2 (`put_policy_keys specchio-lettura prova-ripristino`). In ogni altro momento: il blocco della forma per chiave del passo 7 (`put_policy_keys specchio-lettura`), ma da J3 in poi solo a J4 finito, mai mentre gira (ne cambierebbe l'esito), e allora vale anche come J6. Poi la regola della policy (passo 7).
5. Se la chiave è già nel file di ambiente di un server (dopo OPS-T01a, FON-T07b od OPS-T01b), l'utente la aggiorna lì con la procedura dei file di ambiente.
6. Si ripetono le prove di quella chiave, e la data va in «Rotazioni delle chiavi», qui sotto.
7. Ultimo passo: si aggiorna la copia fuori linea (OPS-009), cioè la copia sigillata, con i valori nuovi al posto dei vecchi, e se ne annota la data in «Valori letti» (copia fuori linea) e in «Rotazioni delle chiavi». Prima del passo 13 le chiavi S3 non sono ancora nella copia sigillata: ce le mette il passo 13, con i valori di quel momento, e qui la data va solo in «Rotazioni delle chiavi».

**Valore perso**: la Secret key non è nel gestore di password. Non si recupera, perché la console la mostra una volta sola: si fanno i passi 2–7 qui sopra.

### 13. Chiusura (K1, K3) (utente)

1. Le sei chiavi (non la temporanea) vanno nella copia sigillata (OPS-009), con i valori che sono ora nel gestore di password. Se le si copia dal gestore di password, alla fine si copia una parola qualsiasi, perché negli appunti resta una parte di chiave, e prima di ogni invio a Claude si guarda la casella (regola degli appunti).
2. Per ciascuna delle sei voci, una risposta scritta a Claude: c'è nel gestore di password e nella copia sigillata. Niente schermate.
3. La data dell'aggiornamento della copia sigillata va a Claude, che la scrive in «Valori letti».
4. Tutti i terminali delle chiavi sono chiusi (`exit`), e ogni chiusura è stata detta a Claude (K3).

### 14. Testimone del ciclo di vita (G6–G9) (utente)

Specifica 08, OPS-005, «Testimone del ciclo di vita». Hetzner risponde alle scritture e alle letture nei bucket dei file con l'intestazione `Expiration`, che dà una scadenza anche alla versione corrente. Secondo il codice di Ceph, il sistema di Hetzner, è un difetto della sola intestazione, e il ciclo di vita toglie solo le versioni precedenti. Il testimone lo controlla dal vivo in `foondaco-file-test`, che ha le stesse regole di `foondaco-file`.

- **Scrittura** (G8, una volta sola, in OPS-T03): scrive due volte di seguito `testimone-ops-005.txt`. L'ultima versione è il **testimone**, che deve restare; la precedente è il **confronto**, che il ciclo di vita deve togliere. Se il file ha già una versione o un delete marker, non scrive niente. Dopo, nessuno lo riscrive né lo cancella: lo toglie solo il compito che cambierà il ciclo di vita o il fornitore dei bucket dei file.
- **Verifica** (prove mensili e COL-T01, non prima della data di verifica di «Valori letti»): mostra le versioni del testimone, lo legge e rilegge il ciclo di vita. Non scrive e non cancella niente. In G8 la si lancia anche subito dopo la Scrittura, solo quando lo chiede Claude, per il testo: non è la verifica.

Ogni blocco si lancia in un terminale delle chiavi, dopo il blocco del passo 4, e fa due domande: Access key e Secret key della voce `Hetzner S3 · file-test · file-test`. Altre non ne fa: dopo la seconda, alla riga che finisce con `$` non si incolla mai una parte di chiave.

- La Scrittura si lancia in un terminale delle chiavi nuovo.
- La Verifica, in un terminale delle chiavi nuovo, oppure in quello della prova mensile, ma solo prima di caricare la chiave temporanea o dopo `watch_revocation` (J4): dopo il blocco la chiave in uso è `file-test`. In G8, quando lo chiede Claude, nello stesso terminale della Scrittura.
- Il blocco si copia per intero, con l'a capo automatico di VS Code spento (Alt+Z), e si incolla tutto insieme, poi Invio.
- L'uscita intera va a Claude, dalla prima domanda in poi, con la regola degli appunti.

**Scrittura.**

```bash
# Testimone del ciclo di vita (infra/README.md, passo 14): scrittura (G8): scrive il testimone una volta sola; si rilancia solo come dice il suo messaggio.
load_key file-test
use_key file-test
if s3 fsn1 list-object-versions --bucket foondaco-file-test --prefix testimone-ops-005.txt; then
  if prima=$(_versions_of testimone-ops-005.txt) && [ -z "$prima" ]; then
    printf 'testimone del ciclo di vita (OPS-005), prima scrittura (confronto), %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$WORK/testimone-1.txt"
    if s3 fsn1 put-object --bucket foondaco-file-test --key testimone-ops-005.txt --body "$WORK/testimone-1.txt" &&
      printf 'testimone del ciclo di vita (OPS-005), scritto il %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$WORK/testimone.txt" &&
      s3 fsn1 put-object --bucket foondaco-file-test --key testimone-ops-005.txt --body "$WORK/testimone.txt"; then
      echo "testimone: il file scritto contiene «$(cat "$WORK/testimone.txt")»"
      s3 fsn1 list-object-versions --bucket foondaco-file-test --prefix testimone-ops-005.txt &&
        _versions_of testimone-ops-005.txt | sed 's/^/testimone: /'
    else
      echo "Scrittura del testimone interrotta (motivo qui sopra). Non rilanciare il blocco: lo si dice a Claude."
    fi
  else
    echo "Testimone NON scritto: c'è già, oppure la lista non si legge. Non rilanciare il blocco: lo si dice a Claude."
  fi
else
  echo "Testimone non scritto: la prima lista non è riuscita (motivo qui sopra). Con un errore di rete o del fornitore si rilancia il blocco; con RequestTimeTooSkewed si rimette prima l'ora del computer. Con un errore di chiave (InvalidAccessKeyId, SignatureDoesNotMatch, domande interrotte, parti rifiutate) o con AccessDenied (di solito la voce sbagliata del gestore di password) si ricopiano le due parti dalla voce di file-test e si rilancia il blocco; se l'errore torna, non si rilancia: lo si dice a Claude. Con «correttivo del client non attivo» vale la regola del correttivo."
fi
s3 fsn1 list-object-versions --bucket foondaco-file-test --prefix check-bucket-isolation/
```

| Uscita | Cosa si fa |
|---|---|
| La prima lista senza `Versions` né `DeleteMarkers`; due scritture con «codice di uscita: 0»; «testimone: il file scritto contiene «…»»; poi «testimone: versione … più-recente» (la seconda scrittura) e una o più righe «testimone: versione … -» (la prima; più di una se il client ha ripetuto una scrittura) | Riuscita: l'uscita intera va a Claude, che annota i valori (G9) |
| «Testimone non scritto: la prima lista non è riuscita» | Con un errore di rete o del fornitore si rilancia il blocco; con `RequestTimeTooSkewed` si rimette prima l'ora del computer. Con un errore di chiave (`InvalidAccessKeyId`, `SignatureDoesNotMatch`, domande interrotte o parti rifiutate da `load_key`) o con `AccessDenied` (di solito la voce sbagliata del gestore di password) le due parti si ricopiano dalla voce di `file-test` e si rilancia il blocco; se l'errore torna con la voce giusta, ci si ferma e lo si dice a Claude (G8). Con «correttivo del client non attivo» vale la regola del correttivo |
| «Testimone NON scritto: c'è già, oppure la lista non si legge» | Ci si ferma e lo si dice a Claude, senza rilanciare il blocco: Claude guarda la prima lista e decide come dice G8 |
| «Scrittura del testimone interrotta», oppure la lista finale non riuscita dopo «testimone: il file scritto contiene «…»» | Ci si ferma e lo si dice a Claude, senza rilanciare il blocco: Claude fa lanciare nello stesso terminale la sola lista del testimone (regola della lettura) e decide come dice G8 |

Le risposte delle scritture riportano l'intestazione `Expiration`, e la lista finale il `LastModified` di ogni versione: Claude li annota com'erano (G9). L'intestazione non decide l'esito. Le ultime righe, la lista degli avanzi di I2 sotto `check-bucket-isolation/`, sono solo informative. Il terminale della Scrittura si chiude (`exit`) quando lo dice Claude, perché può servire ancora (G8); se una chiave è comparsa sullo schermo, invece, si chiude subito, senza incollarne l'uscita a Claude (passo 12). La chiusura si dice a Claude (K3).

**Verifica.**

```bash
# Testimone del ciclo di vita (infra/README.md, passo 14): verifica, non prima della data di verifica di «Valori letti» (in G8 solo per il testo, quando lo chiede Claude).
load_key file-test
use_key file-test
if s3 fsn1 list-object-versions --bucket foondaco-file-test --prefix testimone-ops-005.txt; then
  if versioni=$(_versions_of testimone-ops-005.txt); then
    printf '%s\n' "${versioni:-nessuna versione e nessun delete marker}" | sed 's/^/testimone: /'
  else
    echo 'testimone: la lista non si legge'
  fi
fi
s3 fsn1 get-object --bucket foondaco-file-test --key testimone-ops-005.txt "$WORK/testimone-letto.txt" &&
  echo "testimone: il file letto contiene «$(head -c 300 "$WORK/testimone-letto.txt" | LC_ALL=C tr -cd '[:print:]')»"
s3 fsn1 get-bucket-lifecycle-configuration --bucket foondaco-file-test
s3 fsn1 list-object-versions --bucket foondaco-file-test --prefix check-bucket-isolation/
```

Atteso (specifica 08, OPS-005, «Testimone del ciclo di vita», «Atteso»): una sola riga «testimone: versione …» o «testimone: delete-marker …», cioè «testimone: versione <VersionId del testimone di «Valori letti»> più-recente», senza righe «testimone: versione … -» né «testimone: delete-marker …»; la riga «testimone: il file letto contiene «…»» con il testo del testimone; il ciclo di vita con le due regole di D2, `versioni-precedenti` e `delete-marker-scaduti`. Le ultime righe, la lista degli avanzi di I2 sotto `check-bucket-isolation/`, sono solo informative. L'intestazione `Expiration` della lettura porta una data già passata: è il difetto della sola intestazione, non un esito. Un errore di rete o del fornitore, o «testimone: la lista non si legge», non è un esito: si rilancia il blocco; con `RequestTimeTooSkewed` si rimette prima l'ora del computer. Con un errore di chiave (`InvalidAccessKeyId`, `SignatureDoesNotMatch`) o con `AccessDenied` (di solito la voce sbagliata del gestore di password) le due parti si ricopiano dalla voce di `file-test` e si rilancia il blocco; se l'errore resta con la voce giusta, non si rilancia più: la verifica non è conclusiva e lo si dice a Claude. L'esito lo decide Claude, con le regole della specifica, e lo annota lì.

### 15. Valori letti

- Id dei progetti (B3): nella tabella in alto.
- Client: AWS CLI 2.39.4, installato il 18/11/2026, con il correttivo dei messaggi d'errore vuoti dal 21/11/2026 (aws/aws-cli#10161; regole, «Il correttivo del client»). Chiave di firma di AWS `FB5D B77F D5C1 18B8 0511 ADA8 A631 0ACC 4672 475C`, con scadenza 01/07/2027.
- Bucket di Falkenstein creati il 19/11/2026 (C3, C5); `foondaco-file-test`, creato prima per sbaglio a Norimberga, è stato cancellato e rifatto a Falkenstein lo stesso giorno (C1, C3). Specchio creato il 20/11/2026 alle 20:23, cancellato per sbaglio il 21/11/2026 e rifatto lo stesso giorno verso le 14:07 (ora non annotata: alle 14:13 l'elenco diceva «6 minutes ago»), con Object Lock (C4).
- Forma della policy di `foondaco-backup` in uso: per progetto (`arn:aws:iam:::user/p16852089`), dal 21/11/2026: F1 riuscita e F2 rifiutata con `AccessDenied`; la forma per chiave non è servita. La confermano I2 (21/11/2026: `specchio-lettura` legge `foondaco-backup` e nient'altro) e J2 (22/11/2026: una chiave nuova di `lettura-backup-prod` legge `foondaco-backup` senza cambiare la policy, e non vi scrive).
- Tempo della revoca di una chiave cancellata: entro circa un minuto e mezzo (J4, 22/11/2026: `prova-ripristino-20261122` cancellata alle 11:47, rifiutata con `InvalidAccessKeyId` già alla prima prova, alle 11:48:31, e alla seconda, alle 11:53:33).
- Copia fuori linea delle sei chiavi (OPS-009): ultimo aggiornamento il 14/12/2026, dopo la rotazione di `specchio-lettura`; quel giorno le due parti della chiave nuova sulla copia sigillata sono uguali a quelle del gestore di password. L'aggiornamento di prima era del 21/11/2026, dopo la rotazione di `specchio-scrittura` (K1).
- Rotazioni delle chiavi: `specchio-scrittura`, 21/11/2026, per precauzione: alle sue domande nel blocco di E del primo terminale non si è caricata, e non si sa se una sua parte è comparsa sullo schermo (passo 12). La copia sigillata non c'era ancora (passo 13). `specchio-lettura`, 13/12/2026, perché la sua Access key è comparsa in una schermata in chat (OPS-T01b, M16); file del server di test e copia fuori linea il 14/12/2026.
- Testimone del ciclo di vita (passo 14), scritto il 23/11/2026 dal blocco «Scrittura», lanciato una volta (G8):
  - testo dell'ultima scrittura: «testimone del ciclo di vita (OPS-005), scritto il 2026-11-23T08:46:41Z»;
  - testimone, l'ultima scrittura: `VersionId` `-2PdjCGlXBvP7hXb46wsC7P9-SOyX0L`, `LastModified` 2026-11-23T08:46:42.997000+00:00 (UTC);
  - confronto, la prima scrittura: `VersionId` `34u7FYYXa6mP4zLbKmB5jOMBZiLSAnG`, `LastModified` 2026-11-23T08:46:40.960000+00:00 (UTC);
  - intestazione `Expiration` delle risposte delle due scritture, com'è: `expiry-date="Thu, 24 Dec 2026 00:00:00 GMT", rule-id="versioni-precedenti"`;
  - data di verifica: 31/12/2026 (ultima scrittura + 38 giorni); data limite: 07/01/2027 (+ 45 giorni).

## PostgreSQL e backup

### OPS-T01a

L'immagine `ghcr.io/jinoesfoo/gestionale-negozi-postgres` si costruisce da `infra/postgres/` (08 §pgBackRest e note del piano di OPS-T01a). Sopra `postgres:18.7-trixie` ha:
- i pacchetti `pgbackrest`, `jq` e `ca-certificates`, senza versioni fissate (note del piano, «Pacchetti»);
- `/etc/pgbackrest/pgbackrest.conf`, con le sole opzioni uguali su tutti i server (`infra/postgres/pgbackrest.conf`);
- gli script `pgbackrest-summary` e `pgbackrest-init` in `/usr/local/bin/`;
- `postgresql.conf` con l'archiviazione dei WAL (`archive_mode = on`, `archive_timeout = 60`).

Fuori dall'immagine stanno il servizio una tantum `pgbackrest-init` di `infra/compose.yml`, lo script `infra/scripts/backup.sh` e i timer di `infra/systemd/`. La lista di controllo è `docs/verifiche/ops-t01a.md`, gli esiti sono in `docs/verifiche/ops-t01a-esito.md`.

#### Revisioni e `infra/versions.env`

Il tag è la versione di PostgreSQL del `FROM`, un trattino e il numero di revisione, come per Caddy:
- la revisione cresce a ogni modifica di un file di `infra/postgres/` tranne `infra/postgres/init/`, che sui server è montata e non sta nell'immagine (01 §CI/CD), anche solo di un commento, e riparte da 1 con una nuova versione di PostgreSQL;
- un tag pubblicato non si ripubblica mai: prima di ogni pubblicazione si controlla che non esista (passo 6 qui sotto; da FON-T08 lo fa la CI, che rilegge il tag subito prima del push);
- `POSTGRES_TAG` di `infra/versions.env` è la revisione da usare.

| Tag | Commit | Digest | pgBackRest, jq, ca-certificates | Pubblicata | Dove gira |
|---|---|---|---|---|---|
| `18.7-1` | `b445a51` | `sha256:b35aa4526edd3a11082b814be8be31a129534d8687c8688d0f423fcd4cf7c908` | `2.60.1-1.pgdg13+1`, `1.7.1-6+deb13u4`, `20250419+deb13u1` | 26/11/2026 | server di test e produzione, dal 27/11/2026: PostgreSQL l'ha avviato FON-T07b |

Da FON-T08 una revisione nuova la costruisce e la pubblica la CI, all'unione su `main` (job `immagini` di `deploy-test.yml`), con la regola dei tag di «Rilasci automatici (FON-T08)», «I due flussi»: un tag pubblicato a mano prima dell'unione la farebbe fallire. Per una revisione nuova (D16, 01, note del piano di FON-T08):
- in fase codice il compito prova un'immagine costruita su yoo, con i passi 1–5 di «Costruzione e pubblicazione a mano» (qui sotto);
- il riepilogo del job `immagini` dà l'id dell'immagine costruita, una riga per ognuno dei tre pacchetti con la sua versione e il digest pubblicato: digest e versioni vanno in tabella, con la data. Le versioni le legge la CI sull'immagine costruita, prima del push, con il `dpkg-query` del passo 2; se il comando fallisce, o un pacchetto non ha la sua riga con la versione, il job si ferma prima di ogni push;
- dopo l'unione, e prima del `v*` che porta la revisione in produzione, sul server di test si fa il passo 4 sull'immagine pubblicata, la prova del certificato con chiavi finte (`ssh test` davanti al comando, con `IMG` scritto per intero).

Nella colonna «Dove gira» vanno la data del rilascio sul server di test (l'unione) e quella del primo `v*` che contiene la revisione; quale revisione gira adesso lo dice `ssh test /srv/app/dc ps postgres`, nella colonna «IMAGE» (in produzione `ssh prod`). I valori che nascono dopo l'unione li annota l'esito del compito, e qui li porta il compito di yoo che viene dopo.

Le versioni dei pacchetti non sono fissate nel Dockerfile: ogni costruzione prende quelle del giorno, e i server usano l'immagine pubblicata, fissata dal digest. Per questo, a ogni revisione nuova, le versioni si annotano nella tabella. Se pgBackRest è cambiato rispetto alla riga precedente:
- si leggono le note di rilascio fra le due versioni (`https://pgbackrest.org/release.html`);
- si annota nell'esito cosa cambia per il progetto;
- si rifà la prova con Docker prima di pubblicare.

#### Configurazione di pgBackRest

- **Opzioni comuni**, nell'immagine (`/etc/pgbackrest/pgbackrest.conf`):
  - in `[global]`: `repo1-type=s3`, `repo1-path=/pgbackrest`, `repo1-cipher-type=aes-256-cbc`, `repo1-retention-full-type=time`, `repo1-retention-full=30`, `start-fast=y`, `log-level-file=off`;
  - in `[main]`: `pg1-path=/var/lib/postgresql/18/docker`.
- **Valori di ciascun server**, in `postgres.env` (sottosezione OPS-T01a di «File di ambiente dei server»): endpoint, bucket, regione, chiave, segreto e `PGBACKREST_REPO1_CIPHER_PASS`. pgBackRest li legge da sé dall'ambiente del container, e l'ambiente vince sul file. L'immagine non ha variabili `PGBACKREST_*`.
- **Stile degli indirizzi**: quello predefinito di pgBackRest, con il bucket nel nome dell'host (`foondaco-backup-test.fsn1.your-objectstorage.com`), che con Hetzner funziona (prova con chiavi finte, esito C4). Se un giorno servisse lo stile `path`, basta la riga `PGBACKREST_REPO1_S3_URI_STYLE=path` in `postgres.env`, senza un'immagine nuova.
- **Log**: nel container pgBackRest non scrive file di log, che non ruoterebbero mai (FON-010). I suoi messaggi stanno nei log di Docker (`/srv/app/dc logs --no-color postgres` e `pgbackrest-init`) e, per i backup, nel journal del timer.
- **Ripristini con un file scritto a mano** (OPS-004, OPS-046):
  - il container del ripristino non ha `postgres.env` né altre variabili `PGBACKREST_*`, perché l'ambiente vincerebbe anche sul `--config`;
  - il file ripete `repo1-type=s3`, `repo1-path=/pgbackrest`, `repo1-cipher-type=aes-256-cbc`, endpoint, bucket e regione, e mette `pg1-path` nella sezione `[main]`.
- **Checksum delle pagine**, che PostgreSQL 18 attiva da sé:
  - dalla 2.60 `restore` si ferma su una pagina con checksum non valido (`--checksum-page-error=n` ne fa un avviso);
  - un `expire` lanciato a mano non toglie i backup se il più vecchio da conservare ha pagine non valide.

  Se in un'uscita o nel journal compare `ChecksumError`, ci si ferma e si decide con l'utente: vuol dire un disco o una copia danneggiati.

#### Costruzione e pubblicazione a mano (Claude, su yoo)

Da FON-T08 l'immagine la pubblica la CI, all'unione («Revisioni e `infra/versions.env`», qui sopra): a mano si fanno solo i passi da 1 a 5, su un'immagine costruita su yoo, come prova in fase codice, e mai i passi 6–8; dopo l'unione, sul server di test, il passo 4 sull'immagine pubblicata. Le versioni dei pacchetti dell'immagine pubblicata, quelle del passo 2, le dà il riepilogo del job `immagini`.

Dalla cartella del progetto, con `infra/postgres/` uguale al commit da annotare (`git status --short infra/postgres` non stampa nulla). `IMG` sta per `ghcr.io/jinoesfoo/gestionale-negozi-postgres:<tag>`, scritto per intero nei comandi.

Docker gira fuori dalla sandbox solo con un comando semplice per riga. Un `docker run` con `sh -c '…'`, con un volume `-v ./…` o con più comandi insieme, Claude Code lo fa girare nella sandbox, dove Docker non si raggiunge: risponde `permission denied while trying to connect to the docker API` (prove del 26/11/2026). Per questo i controlli qui sotto sono comandi separati, e la prova con Docker la lancia l'utente.

1. Costruzione: `docker build -t IMG infra/postgres`.
2. Versioni:
   - `docker run --rm IMG pgbackrest version`: `pgBackRest 2.60.1`, oppure una versione nuova (vedi sopra);
   - `docker run --rm IMG dpkg-query -W pgbackrest jq ca-certificates`: le tre versioni vanno nella tabella.
3. File nell'immagine:
   - `docker run --rm IMG sha256sum /etc/pgbackrest/pgbackrest.conf /usr/local/bin/pgbackrest-summary /usr/local/bin/pgbackrest-init`: le impronte sono uguali a quelle di `sha256sum infra/postgres/pgbackrest.conf infra/postgres/pgbackrest-summary infra/postgres/pgbackrest-init`;
   - `docker run --rm IMG ls -l /etc/pgbackrest /usr/local/bin/pgbackrest-summary /usr/local/bin/pgbackrest-init /etc/ssl/certs/ca-certificates.crt /etc/pgbackrest.conf`: i due script `-rwxr-xr-x`, il file dei certificati non vuoto, e per `/etc/pgbackrest.conf` «No such file or directory»;
   - `docker image inspect --format '{{json .Config.Env}}' IMG`: nessuna variabile `PGBACKREST_*`.
4. Certificato del bucket vero, con chiavi finte: `docker run --rm -u postgres -e PGBACKREST_REPO1_S3_ENDPOINT=fsn1.your-objectstorage.com -e PGBACKREST_REPO1_S3_BUCKET=foondaco-backup-test -e PGBACKREST_REPO1_S3_REGION=fsn1 -e PGBACKREST_REPO1_S3_KEY=CHIAVEFINTA -e PGBACKREST_REPO1_S3_KEY_SECRET=SEGRETOFINTO -e PGBACKREST_REPO1_CIPHER_PASS=PASSFINTA IMG pgbackrest --stanza=main info`.
   - Atteso: `[ProtocolError] HTTP request failed with 403 (Forbidden)`, con `InvalidAccessKeyId` nella risposta. La connessione TLS è verificata, ed è il bucket a rifiutare la chiave finta.
   - Un errore del certificato (`unable to verify certificate`) o della connessione vuol dire che l'immagine non raggiunge il bucket in modo sicuro: non si pubblica.
5. Prova con Docker, che l'utente lancia nel suo terminale: `PROVA_IMMAGINE=IMG bash tests/infra/pgbackrest/run.sh` finisce con `Prove: 14, come attese: 14, diverse: 0`.
6. Il tag non esiste ancora: `docker manifest inspect IMG` deve fallire con `manifest unknown`. Se un manifest c'è, non si pubblica: si usa una revisione nuova.
7. Pubblicazione: `docker push IMG`. Il digest dell'ultima riga va nella tabella. Se GHCR rifiuta per l'accesso («unauthorized», «denied»), l'utente rifà su yoo `docker login ghcr.io -u jinoesfoo` con il suo token `write:packages`.
8. Dopo la prima pubblicazione del pacchetto, l'utente fa i tre passi di «Collegamento dei pacchetti al repository» (sezione «Accesso a GHCR dai server»), con una schermata per passo.

#### Preparazione di un server (Claude, come `deploy`)

Prima il server di test, poi la produzione: lì si scrive `prod` al posto di `test`, e ogni comando verso `prod` lo conferma l'utente. La preparazione non avvia PostgreSQL: l'ha avviato FON-T07b il 27/11/2026, su tutti e due i server.

1. Copia di `infra/` del commit corrente, con `git status --short --ignored infra` vuoto:
   - copia: `rsync -rlpt --delete infra/ test:/srv/app/infra/`;
   - controllo: `rsync -rlpcn --delete --itemize-changes infra/ test:/srv/app/infra/` non stampa nulla.

   Il commit si annota nell'esito.
2. `/srv/app/.env`: `ssh test 'printf "CADDY_TAG=2.11.9-1\nAPP_TAG=bootstrap\nPOSTGRES_TAG=18.7-1\n" > /srv/app/.env'`.
   - Controllo per impronta: `ssh test sha256sum /srv/app/.env` dà `8a2d6107735a3ace05a65c19438bffb9185ece5c0cd93050562a853237c38889`, la stessa di `printf "CADDY_TAG=2.11.9-1\nAPP_TAG=bootstrap\nPOSTGRES_TAG=18.7-1\n" | sha256sum` su yoo.
   - Proprietario: `ssh test 'stat -c "%U %a %F" /srv/app/.env'` risponde `deploy 664 regular file`.
   - Caddy è rimasto sulla revisione di avvio fino al 27/11/2026: quel giorno FON-T07b ha cambiato solo `CADDY_TAG`, da `2.11.9-1` a `2.11.9-2`, su tutti e due i server. `APP_TAG=bootstrap` è rimasto fino al primo rilascio di FON-T08: è il tag dell'immagine dell'app pubblicata da FON-T07b.
   - Da FON-T08 il file lo riscrive `deploy.sh` a ogni rilascio, con i tag del `versions.env` dell'immagine e permessi 600 («Caddy e certificati», DOM-T02, «Preparazione di un server», passo 4), e `infra/` la sostituisce con quella del commit rilasciato: una revisione nuova arriva sui server con il rilascio che la porta, non con questo passo né con il passo 1, che restano per un server che non ha ancora avuto un rilascio.
3. `ssh test docker pull ghcr.io/jinoesfoo/gestionale-negozi-postgres:18.7-1`: il digest è quello della tabella.
4. L'utente scrive `postgres.env`: «File di ambiente dei server», sottosezione OPS-T01a.
5. Prova del bucket: `ssh test bash /srv/app/infra/scripts/check-pgbackrest-repo.sh`.
   - Lo script stampa una sola riga; per la configurazione, prima, anche i nomi delle variabili sbagliate. Mai valori: i messaggi di Compose e di pgBackRest, che ne potrebbero contenere, non li stampa.
   - Atteso prima di FON-T07b: `riuscito: bucket raggiungibile, stanza assente (codice 1)`. Vuol dire che variabili, certificato, chiave, regione e bucket vanno bene insieme.
   - `fallito: configurazione di pgBackRest non valida in postgres.env`, con le righe dei nomi: l'utente corregge quelle variabili.
   - `fallito: stanza con codice 99 [ProtocolError]`: il bucket ha rifiutato la richiesta; di solito chiave, segreto, bucket o regione sbagliati. L'utente ricontrolla il file con la voce del gestore di password.
   - Un altro tipo d'errore dopo il codice 99 (per esempio `[HostConnectError]`): rete o endpoint.
   - `fallito: pgbackrest-summary o docker compose terminato con codice <n>`: Compose non è riuscito a caricare il progetto, per esempio per una riga sbagliata in un file di ambiente. L'utente ricontrolla il file con i controlli della sua sottosezione.

   Lo script lancia `pgbackrest-init` con `run --rm --no-deps`: Compose crea già i volumi `app_pgdata` e `app_pgsocket`, e Docker li riempie subito dall'immagine (in `app_pgdata` solo la cartella vuota `18/docker`). La cartella dei dati resta vuota, quindi il primo avvio di FON-T07b inizializza il database come su un volume nuovo. Dopo la prova:
   - `ssh test docker ps -a`: nessun container di `postgres` né di `pgbackrest-init`;
   - `ssh test docker volume ls`: ci sono `app_pgdata` e `app_pgsocket`.
6. Timer, solo dopo il passo 5. Da lì Compose carica il progetto senza errori, quindi il journal non può contenere righe di un file di ambiente. Installazione per copia, nella cartella di `deploy` (i comandi via SSH partono dalla sua cartella home):
   ```bash
   ssh test install -d -m 755 .config/systemd/user
   ssh test install -m 644 /srv/app/infra/systemd/backup@.service /srv/app/infra/systemd/backup-full.timer /srv/app/infra/systemd/backup-diff.timer .config/systemd/user/
   ssh test systemctl --user daemon-reload
   ssh test systemctl --user enable --now backup-full.timer backup-diff.timer
   ```
   Controlli:
   - `ssh test cmp /srv/app/infra/systemd/backup@.service .config/systemd/user/backup@.service`, e lo stesso per i due timer: nessuna uscita;
   - `ssh test systemctl --user is-enabled backup-full.timer backup-diff.timer`: `enabled` due volte;
   - `ssh test systemctl --user list-timers backup-full.timer backup-diff.timer`: il prossimo completo è la prossima domenica alle 3:30 di Roma (2:30 UTC con l'ora solare, 1:30 UTC con l'ora legale), il prossimo differenziale la prossima notte dal lunedì al sabato, alla stessa ora;
   - `ssh test loginctl show-user deploy --property=Linger`: `Linger=yes` (FON-T07a), così i timer girano anche senza nessuno collegato.

   Un compito che cambia i file di `infra/systemd/` li reinstalla con gli stessi comandi: `deploy.sh` copia `infra/`, ma non tocca i timer.
7. Prova del servizio con PostgreSQL fermo:
   - `ssh test systemctl --user start backup@diff.service` termina con 0. Il servizio è `oneshot`: il comando aspetta la fine di `backup.sh`;
   - `ssh test journalctl --user -u backup@diff.service -n 5 --no-pager` ha la riga `backup.sh: il servizio postgres non è in esecuzione: backup saltato`;
   - `ssh test docker ps -a`: nessun container nuovo.

#### Se pgbackrest-init fallisce (FON-T07b e dopo)

`pgbackrest-init` scrive una riga per passo, che comincia con `pgbackrest-init: `. Le righe di pgBackRest stanno in mezzo, con `<redacted>` al posto di chiave, segreto e `repo1-cipher-pass`. Si leggono con `/srv/app/dc logs --no-color pgbackrest-init`. Finché `pgbackrest-init` non riesce, `app` e `worker` non partono.
- `pgbackrest-init: errore: stanza 99 [<Tipo>]`: come al passo 5 della preparazione.
- `stanza-create` o `check` dicono che nel bucket c'è la stanza di un altro database (per esempio `backup and archive info files exist but do not match the database`). Succede se il volume `pgdata` è stato ricreato da zero dopo che la stanza esisteva.
  - **In produzione** ci si ferma e si decide con l'utente: la stanza contiene i backup, e non si cancella mai per far partire l'app.
  - **Sul server di test** l'utente decide se i backup di test servono ancora. Se non servono, Claude legge la documentazione di `stanza-delete` della versione installata e scrive i comandi nell'esito prima di lanciarli.
- `check` con un tempo scaduto (`was not archived before the 300000ms timeout`): l'archiviazione non funziona. Nei log di `postgres` le righe `archive command failed` dicono perché.

#### Punti lasciati ai compiti successivi

- **FON-T07b**, fatto il 27/11/2026 («Primo avvio completo (FON-T07b)»): il primo avvio della configurazione completa, con `pgbackrest-init`, sui due server; il primo backup completo sui due server, lanciato con `systemctl --user start backup@full.service`, che esegue `backup.sh full` e prova anche il servizio dei timer; la prova OPS-001 e la prova del file indicatore con le righe di `pgbackrest-init` (01, FON-T07b, nota del piano di OPS-T01a), sul server di test. In produzione la seconda esecuzione di `pgbackrest-init` è stata quella di E26.
- **OPS-T01b**: il comando vero `ops:record-backup`. Fino ad allora `backup.sh` salta la registrazione con l'avviso del codice 64. Poi la prova di ripristino mensile, con il file scritto a mano e le avvertenze di «Configurazione di pgBackRest».
- **OPS-T04**: la notte del passaggio all'ora solare, fra il differenziale del sabato e il completo della domenica passano 25 ore, più la differenza di durata dei due backup: vicino alla soglia di 26 ore di OPS-010.
- **FON-T08**: `deploy.sh` copia `infra/` ma non reinstalla i timer. Un compito che cambia `infra/systemd/` li reinstalla (passo 6 della preparazione).

### OPS-T01b

La registrazione dei backup in `ops_backup_runs`, la copia specchio dei backup di produzione sul server di test e la prova di ripristino mensile (08 §pgBackRest, «Pianificazione», «Copia specchio» e «Prova di ripristino mensile»; OPS-003, OPS-004, OPS-008; note del piano di OPS-T01b). La lista di controllo è `docs/verifiche/ops-t01b.md`: le sigle C1, D5, F4, … sono le sue righe. Gli esiti sono in `docs/verifiche/ops-t01b-esito.md`. I file del server di test (`backup-mirror.env`, la chiave dedicata, `backup-mirror.known_hosts`) stanno in «File di ambiente dei server», OPS-T01b; l'installazione di `rclone` in «Strumenti sull'host», OPS-T01b.

#### I comandi `ops:*`

Tre comandi del CLI, con le credenziali del proprietario di `migrate.env`. Sui server si lanciano con `/srv/app/dc run --rm -T migrate node dist/cli.js <comando>`, in sviluppo con `pnpm cli <comando>`.

| Comando | Chi lo lancia | Che cosa fa |
|---|---|---|
| `ops:record-backup --kind full\|diff --ok\|--failed [--duration-s <n>] [--size-bytes <n>] [--message <testo>]` | `backup.sh`, ogni notte | scrive una riga `full` o `diff` |
| `ops:record-backup --kind mirror_check --ok\|--failed --message <testo>` | Claude, nella prova mensile (M12) | scrive una riga `mirror_check` |
| `ops:record-backup --kind mirror --args-from-env SSH_ORIGINAL_COMMAND` | solo il comando forzato della chiave dello specchio, in produzione | scrive una riga `mirror`; gli argomenti, solo numerici, li manda `backup-mirror.sh` nella variabile |
| `ops:record-restore-test --ok\|--failed --note <testo>` | Claude, alla fine della prova mensile (M17) | scrive una riga `restore_test`, con la nota nel messaggio |
| `ops:row-counts` | Claude, nella prova mensile (M9) | stampa l'ora e i conteggi di `shops`, `user`, `memberships`, `subscriptions` e `audit_log`, letti dalla stessa istantanea; non scrive niente |

- `finished_at` è l'ora della scrittura, `started_at` la stessa meno `--duration-s` (senza durata, le due ore coincidono).
- Il messaggio si pulisce (i caratteri di controllo diventano spazi) e oltre 500 caratteri si tronca con «…». La nota ha al più 2000 caratteri: una più lunga è rifiutata, e la si accorcia.
- Codici d'uscita: 0 riuscito, con la riga `Registrato: <kind> riuscito.` o `… fallito.`; 2 argomenti sbagliati, senza scrivere niente, con il motivo e la riga `Uso:`; 1 errore, per esempio il database non raggiungibile.
- Dal rilascio `v*` di OPS-T01b `backup.sh` registra ogni backup e non scrive più l'avviso del codice 64.

Lettura delle righe (Claude; in produzione `ssh prod`, ogni comando confermato dall'utente). La prima stampa le ultime righe, la seconda quante righe ci sono per tipo:

```bash
ssh test '/srv/app/dc exec -T -u postgres postgres psql -d app -c "select kind, ok, started_at, finished_at, finished_at - started_at as durata, size_bytes, message from public.ops_backup_runs order by finished_at desc limit 8"'
ssh test '/srv/app/dc exec -T -u postgres postgres psql -d app -c "select kind, count(*) from public.ops_backup_runs group by kind order by kind"'
```

#### La copia specchio (`backup-mirror`)

Ogni notte alle 5:30 di Roma il timer `backup-mirror` dell'utente `deploy`, **solo sul server di test**, lancia `infra/scripts/backup-mirror.sh`:

1. prende il blocco di `/srv/app/dc`, come `backup.sh`, aspettando al più 20 minuti: così un rilascio non sostituisce gli script mentre la copia gira;
2. legge `/srv/app/env/backup-mirror.env` senza eseguirlo, con `infra/scripts/mirror-env.sh`, e controlla che `rclone` sia la 1.75.1 o successiva;
3. copia con `rclone sync` il bucket dei backup di produzione (`foondaco-backup`, chiave di sola lettura `specchio-lettura`) sullo specchio (`foondaco-specchio`, chiave `specchio-scrittura`), al più per 3 ore. Lo specchio è versionato: una cancellazione nell'origine diventa un delete marker, e la versione precedente resta 45 giorni;
4. registra l'esito in produzione con la chiave dedicata: `ssh … deploy@91.108.122.251 -- --ok true --duration-s <n> --bytes <n> --objects <n>`, oppure `-- --ok false --duration-s <n>`.

Le chiavi S3 stanno solo nell'ambiente di `rclone`, mai sulla riga di comando né nel journal. Le statistiche di `rclone` e gli errori restano nel journal del server di test; in produzione arrivano solo i numeri.

| Riga del journal | Che cosa vuol dire |
|---|---|
| `backup-mirror.sh: copia riuscita: <n> oggetti, <n> byte copiati, <n> s` | copia riuscita e registrata |
| `backup-mirror.sh: avviso: ops:record-backup non ancora disponibile in produzione (codice 64): registrazione saltata` | in produzione risponde ancora il segnaposto di FON-T06 (prima del `v*` di OPS-T01b): chiave dedicata, `known_hosts` e `from=` hanno funzionato |
| `backup-mirror.sh: errore: registrazione in produzione non riuscita: ssh terminato con codice 255` | collegamento rifiutato: chiave dell'host diversa da `backup-mirror.known_hosts`, chiave dedicata non accettata, rete. La riga di `ssh` subito sopra dice quale |
| `… ssh terminato con codice 2` | la produzione ha rifiutato gli argomenti (non deve succedere): la riga `Uso:` sopra dice perché |
| `… ssh terminato con codice 75` | in produzione il blocco di `dc` è rimasto occupato (un rilascio lungo): la copia della notte dopo registra di nuovo |
| `backup-mirror.sh: errore: rclone sync terminato con codice <n>`, o `interrotto dopo 3 ore (codice 124)` | copia non riuscita, registrata come fallita: le righe JSON di `rclone` sopra dicono perché |
| `backup-mirror.sh: errore: copia riuscita, ma statistiche di rclone non lette` | copia riuscita ma registrata come fallita: va guardata la versione di `rclone` |
| `backup-mirror.sh: errore: …backup-mirror.env…`, oppure `…: serve rclone 1.75.1 o successivo` | nessuna copia e nessuna registrazione: si corregge il file («File di ambiente dei server», OPS-T01b) o `rclone` («Strumenti sull'host», OPS-T01b) |

Una copia che manca da più di 2 giorni la segnala `/api/health/deep` in produzione (OPS-010).

**Installazione del timer (D5, Claude).** Solo sul server di test, dopo i passi C1–C6 della lista e con `infra/` del commit rilasciato, come i timer dei backup (OPS-T01a, passo 6 della preparazione):

```bash
ssh test install -d -m 755 .config/systemd/user
ssh test install -m 644 /srv/app/infra/systemd/backup-mirror.service /srv/app/infra/systemd/backup-mirror.timer .config/systemd/user/
ssh test systemctl --user daemon-reload
ssh test systemctl --user enable --now backup-mirror.timer
```

Controlli:
- `ssh test cmp /srv/app/infra/systemd/backup-mirror.service .config/systemd/user/backup-mirror.service`, e lo stesso per il timer: nessuna uscita;
- `ssh test systemctl --user is-enabled backup-mirror.timer`: `enabled`;
- `ssh test systemctl --user list-timers backup-mirror.timer`: la prossima scadenza alle 5:30 di Roma (4:30 UTC con l'ora solare, 3:30 UTC con l'ora legale);
- `ssh test loginctl show-user deploy --property=Linger`: `Linger=yes`.

Un compito che cambia `backup-mirror.service` o `backup-mirror.timer` li reinstalla con gli stessi comandi: `deploy.sh` copia `infra/`, ma non tocca i timer. In produzione il timer non si installa mai.

**Copia a mano e journal (D7–D11, F5, F6, Claude).**

```bash
ssh test systemctl --user start backup-mirror.service
ssh test journalctl --user -u backup-mirror.service -n 80 --no-pager
ssh test systemctl --user status backup-mirror.service --no-pager
```

- Il servizio è `oneshot`: `start` aspetta la fine della copia, e termina con un errore («Job for backup-mirror.service failed») quando lo script esce con 1. La prima copia porta tutto il bucket e può durare qualche minuto.
- Le righe JSON di `rclone` hanno le statistiche: nell'ultima, `"bytes"` e `"transfers"` sono byte e oggetti copiati, cioè i numeri registrati in produzione.
- Le righe di `ssh` (per esempio l'errore della chiave dell'host, `Host key verification failed.`) di solito **non** compaiono con `-u backup-mirror.service`: `ssh` termina subito, e journald non fa in tempo ad attribuire le sue righe all'unità (le salva senza `_SYSTEMD_USER_UNIT`). Hanno però l'identificatore del servizio (`SyslogIdentifier=backup-mirror`), quindi si leggono con `-t`: `ssh test journalctl --user -t backup-mirror -n 80 --no-pager` (verificato in D9 di OPS-T01b, 10/12/2026). Con `-t` mancano invece le righe di systemd (avvio, fine, esito), che restano in `-u` e in `status`.
- Nel journal non deve comparire nessuna chiave: `ssh test 'journalctl --user -t backup-mirror -n 400 --no-pager -o cat | grep -ciE "secret|access_key"'` risponde `0` (con `-t`, per contare anche le righe di `ssh`).

**Controllo dello specchio (D6, D8, M11, Claude).** `ssh -o ServerAliveInterval=30 test bash /srv/app/infra/scripts/check-mirror-sync.sh` (circa 5 minuti senza stampare niente: l'opzione tiene viva la connessione, nota di OPS-T01b del 14/12/2026) stampa `riuscito` se ogni file del bucket dei backup più vecchio di 26 ore c'è nello specchio, con la stessa dimensione e lo stesso hash (`rclone check --one-way --min-age 26h`), altrimenti `fallito`. Le righe dello standard error, se ci sono, nominano una variabile di `backup-mirror.env`, la versione di `rclone` o il codice di `rclone check`, mai un valore.

- Perché 26 ore: la produzione archivia un WAL circa ogni minuto, e lo specchio si allinea solo alle 5:30 di Roma. I file arrivati dopo l'ultima copia mancano sempre, e senza il filtro il controllo risponderebbe `fallito` a qualunque ora (D8 di OPS-T01b, 10/12/2026). Fra due copie del timer passano al più 25 ore (notte del ritorno all'ora solare); l'ora in più è margine. I file più recenti li controlla la verifica del mese dopo.
- Il filtro legge la data di ogni oggetto con una richiesta HEAD, nell'origine e nello specchio: il controllo dura qualche minuto (4 minuti l'11/12/2026, con circa 24.000 oggetti per parte). La copia porta nello specchio la data dell'originale, quindi un oggetto e la sua copia sono dentro o fuori insieme.
- Con `fallito`, prima si guarda se l'ultima copia notturna è riuscita: `ssh test systemctl --user status backup-mirror.service --no-pager` e `ssh test journalctl --user -t backup-mirror -n 80 --no-pager`. Una copia fallita o saltata spiega il `fallito`: si rifà la copia a mano e poi il controllo. Il filtro non si allenta.

**Prova del comando forzato (F3, Claude, dopo il `v*`).** In produzione si contano le righe per tipo (comandi qui sopra, con `ssh prod`), poi:

```bash
ssh test bash /srv/app/infra/scripts/check-mirror-record.sh
```

- Lo script fa, con la chiave dedicata, quattro chiamate che la produzione deve rifiutare con il codice 2 (`--kind full --ok true`, `--ok true --message prova`, `--ok true --sconosciuta 1`, `--ok true --bytes abc`), poi una chiamata valida, `--ok true --duration-s 0 --bytes 0 --objects 0`, che scrive una riga `mirror` vera.
- Stampa `riuscito` o `fallito`; con `fallito`, lo standard error dice quale chiamata e con quale codice. Si ferma alla prima chiamata con un codice diverso da quello atteso.
- Dopo, le righe `mirror` sono una in più, e l'ultima ha `size_bytes` 0, messaggio `oggetti: 0` e durata 0.
- Prima del `v*` la produzione risponde 64 (il segnaposto) e lo script risponde `fallito`: non si lancia.

#### La chiave dedicata in produzione (C6, utente)

La chiave pubblica di C2 («File di ambiente dei server», OPS-T01b) entra in `authorized_keys` di `deploy` in produzione con il comando forzato. Con quella chiave, qualunque comando chieda chi si collega, la produzione esegue solo `ops:record-backup --kind mirror` e gli passa il comando chiesto nella variabile `SSH_ORIGINAL_COMMAND`, che il comando accetta solo se è fatto delle opzioni numeriche dello specchio. `restrict` toglie terminale, inoltri e `~/.ssh/rc`; `from=` accetta il collegamento solo dall'indirizzo del server di test. La riga:

```text
restrict,from="145.14.158.72",command="/srv/app/dc run --rm -T -e SSH_ORIGINAL_COMMAND migrate node dist/cli.js ops:record-backup --kind mirror --args-from-env SSH_ORIGINAL_COMMAND" <chiave pubblica>
```

1. `ssh -t prod-admin sudo -iu deploy`, poi, **un comando alla volta**:
   ```bash
   hostname                      # srv1874119
   whoami                        # deploy
   cp -p ~/.ssh/authorized_keys ~/.ssh/authorized_keys.prima-ops-t01b
   ```
2. Il comando che Claude ti scrive in chat, con la riga intera e la chiave pubblica di C2 al posto di `<chiave pubblica>` (una chiave pubblica non è segreta), della forma `printf '%s\n' '<la riga intera>' >> ~/.ssh/authorized_keys`: lo copi e lo incolli così com'è.
3. I controlli, poi l'uscita. Le risposte le detti a Claude, una per comando:
   ```bash
   grep -c 'ops:record-backup --kind mirror --args-from-env' ~/.ssh/authorized_keys    # 1
   ssh-keygen -lf ~/.ssh/authorized_keys                                               # una riga per chiave: c'è l'impronta di C2
   diff ~/.ssh/authorized_keys.prima-ops-t01b ~/.ssh/authorized_keys                   # una sola riga, che comincia con «> restrict,from=»
   stat -c '%U %a' ~/.ssh/authorized_keys                                              # deploy 600
   rm ~/.ssh/authorized_keys.prima-ops-t01b
   exit
   ```
   Se `diff` mostra altro, o un numero è diverso, prima del `rm` rimetti il file com'era con `cp -p ~/.ssh/authorized_keys.prima-ops-t01b ~/.ssh/authorized_keys` e lo dici a Claude.

Se la chiave dedicata cambia (server di test ricreato, chiave esposta), si rifanno C2 e questa sottosezione, e la riga vecchia si toglie come al punto 4 della prova del `from=`, qui sotto, con il commento della chiave vecchia.

#### La prova del `from=` (F4, utente, dopo il `v*`)

Una seconda coppia di chiavi, temporanea, sul tuo computer, con la stessa riga di `authorized_keys`: il collegamento parte dal tuo indirizzo, quindi la produzione lo deve rifiutare. Claude conta le righe `mirror` prima del punto 1 e dopo il punto 4.

1. Sul tuo computer, in una finestra nuova del Terminale, un comando alla volta:
   ```bash
   cd "$(mktemp -d)"
   ssh-keygen -t ed25519 -N '' -C prova-from-ops-t01b -f ./chiave-prova
   cat ./chiave-prova.pub                                 # la chiave pubblica temporanea: la mandi a Claude
   ```
   La finestra resta aperta in quella cartella fino al punto 5.
2. In produzione, come ai punti 1 e 2 della chiave dedicata, con il comando che Claude ti scrive per la chiave temporanea (stessa riga, commento `prova-from-ops-t01b`); poi `exit`.
3. Di nuovo sul tuo computer, nella finestra del punto 1:
   ```bash
   ssh -i ./chiave-prova -o IdentitiesOnly=yes -o IdentityAgent=none -o StrictHostKeyChecking=yes deploy@91.108.122.251 -- --ok true
   ```
   Atteso: `deploy@91.108.122.251: Permission denied (publickey).` La chiave dell'host di produzione il tuo computer la conosce già dai collegamenti con `prod-admin`: se `ssh` dice di non conoscerla, ti fermi e lo dici a Claude.
4. In produzione, come `deploy` (`ssh -t prod-admin sudo -iu deploy`), un comando alla volta:
   ```bash
   umask 077
   grep -v 'prova-from-ops-t01b' ~/.ssh/authorized_keys > ~/.ssh/authorized_keys.nuovo
   diff ~/.ssh/authorized_keys ~/.ssh/authorized_keys.nuovo        # una sola riga, «< restrict,from=… prova-from-ops-t01b»
   mv ~/.ssh/authorized_keys.nuovo ~/.ssh/authorized_keys
   grep -c 'ops:record-backup --kind mirror --args-from-env' ~/.ssh/authorized_keys    # 1: resta solo la riga di C6
   stat -c '%U %a' ~/.ssh/authorized_keys                          # deploy 600
   exit
   ```
5. Sul tuo computer, nella finestra del punto 1: `rm ./chiave-prova ./chiave-prova.pub`, poi `exit`.

#### Delete marker nello specchio (F5, F6, utente e Claude, dopo il `v*`)

In un terminale delle chiavi («Archivi S3 (OPS-T03)», passo 4), aperto da F5 alla fine di F6. Claude ti scrive i blocchi con la data di oggi al posto di `AAAAMMGG`. Le domande sono quelle di `load_key`: Access key e Secret key delle voci `Hetzner S3 · backup-prod · pgbackrest-prod` e `Hetzner S3 · specchio · specchio-scrittura`. L'uscita intera di ogni blocco va a Claude, con la regola degli appunti.

**F5, scrittura nell'origine**, fuori da `/pgbackrest`, dove pgBackRest non guarda:

```bash
load_key pgbackrest-prod
load_key specchio-scrittura
use_key pgbackrest-prod
printf 'prova della copia specchio (OPS-T01b, F5), %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$WORK/prova-specchio.txt"
s3 fsn1 put-object --bucket foondaco-backup --key prova-specchio/oggetto-AAAAMMGG.txt --body "$WORK/prova-specchio.txt" &&
  echo "prova: il file scritto contiene «$(cat "$WORK/prova-specchio.txt")»"
```

Poi Claude avvia la copia a mano e legge il journal: riuscita, senza l'avviso del codice 64. Poi, nello stesso terminale:

```bash
use_key specchio-scrittura
s3 nbg1 list-object-versions --bucket foondaco-specchio --prefix prova-specchio/
```

Atteso: una sola versione, con `"IsLatest": true`. Claude ne annota il `VersionId`.

**F6, cancellazione nell'origine:**

```bash
use_key pgbackrest-prod
s3 fsn1 delete-object --bucket foondaco-backup --key prova-specchio/oggetto-AAAAMMGG.txt
```

Poi Claude avvia di nuovo la copia. Poi, nello stesso terminale, con il `VersionId` di F5 che Claude scrive al posto di `<VersionId>`:

```bash
use_key specchio-scrittura
s3 nbg1 list-object-versions --bucket foondaco-specchio --prefix prova-specchio/
s3 nbg1 get-object --bucket foondaco-specchio --key prova-specchio/oggetto-AAAAMMGG.txt --version-id=<VersionId> "$WORK/prova-letta.txt" &&
  echo "prova: la versione letta contiene «$(head -c 300 "$WORK/prova-letta.txt" | LC_ALL=C tr -cd '[:print:]')»"
s3 nbg1 get-bucket-lifecycle-configuration --bucket foondaco-specchio
```

Atteso: un delete marker con `"IsLatest": true` e la versione di F5, non più corrente; la versione di F5 letta, con il testo scritto in F5; il ciclo di vita con le versioni precedenti e i delete marker tolti dopo 45 giorni. L'oggetto di prova resta nello specchio fino a quella scadenza (la conservazione COMPLIANCE non lo lascia cancellare prima) e non si tocca. Poi `exit`, e lo si dice a Claude.

#### Prova di ripristino mensile (OPS-T01b)

I comandi dei passi di `docs/verifiche/ripristino-mensile.md` (M1–M18). La lista dice chi fa che cosa e l'esito atteso; qui ci sono i comandi, che si possono correggere. L'esito di ogni prova va in `docs/verifiche/ripristino-mensile-AAAA-MM.md` (la prima: `docs/verifiche/ops-t01b-esito.md`, F8). `IMG` sta per `ghcr.io/jinoesfoo/gestionale-negozi-postgres:<tag di M2>`, scritto per intero nei comandi.

La VPS usa e getta tratta i dati reali dei negozi per alcune ore: si crea il giorno della prova, serve solo a questo, e si distrugge subito dopo M10, perché da M11 in poi nessun passo la usa (M15 si fa dal terminale delle chiavi); M16 controlla che non ci sia più. Se la prova si interrompe, la VPS si distrugge comunque lo stesso giorno (`infra/INCIDENTI.md`, «Casi già noti»).

1. **M1 (utente).** La chiave temporanea `prova-ripristino-AAAAMMGG`, come J1 di «Archivi S3 (OPS-T03)», passo 11. La policy di `foondaco-backup` è nella forma per progetto («Valori letti»): la chiave nuova legge il bucket senza cambiare la policy.
2. **M2 (Claude).** In produzione, con la conferma dell'utente:
   ```bash
   ssh prod grep '^POSTGRES_TAG=' /srv/app/.env
   ssh prod /srv/app/dc exec -T -u postgres postgres pgbackrest --stanza=main info
   ```
   Il tag e l'etichetta dell'ultimo backup (completo o differenziale, finito nelle ultime 26 ore) vanno nell'esito.
3. **M3 (utente).**
   - Nella console del fornitore, per esempio Hetzner Cloud: un server nuovo in un data center dell'UE (Falkenstein, Norimberga o Helsinki), con Ubuntu 26.04, almeno 2 GB di memoria, un disco più grande del database e la tua chiave SSH personale.
   - Prima di collegarti, leggi l'impronta della sua chiave dell'host nella console web del fornitore: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`.
   - Dal tuo Terminale, `ssh root@<indirizzo della VPS>`: accetti la chiave dell'host solo se l'impronta è la stessa.

   Sulla VPS, un comando alla volta:
   ```bash
   apt-get update && apt-get install -y docker.io
   useradd -m -s /bin/bash -G docker deploy
   env | grep -c '^PGBACKREST'                  # 0
   ls /srv/app/env                               # No such file or directory
   su - deploy
   read -rs T && printf '%s' "$T" | docker login ghcr.io -u jinoesfoo --password-stdin; unset T
   ```
   Dopo il `read -rs T` il terminale aspetta: incolli il token GHCR di **sola lettura** (quello dei server, «Accesso a GHCR dai server») e premi Invio. Atteso `Login Succeeded`.
4. **M4 (utente).** Ancora come `deploy`, poi di nuovo come `root` dopo `exit`:
   ```bash
   docker pull IMG
   exit
   docker volume create prova-pgdata
   docker run --rm -v prova-pgdata:/var/lib/postgresql --entrypoint sh IMG -c 'mkdir -p /var/lib/postgresql/18/docker && chown postgres:postgres /var/lib/postgresql/18/docker && chmod 700 /var/lib/postgresql/18/docker'
   docker run --rm -v prova-pgdata:/var/lib/postgresql --entrypoint ls IMG -la /var/lib/postgresql/18/docker
   ```
   L'ultimo comando mostra solo `.` e `..`, la prima con `drwx------` e proprietario `postgres`.
5. **M5 (utente), come `root`.** La cartella `tmpfs` e il file di configurazione. `/run` è già un `tmpfs`; cartella e file vanno all'utente `postgres` del container (uid 999). Un comando alla volta:
   ```bash
   umask 077
   mkdir /run/prova-pgbackrest
   findmnt -T /run/prova-pgbackrest -o TARGET,FSTYPE         # /run tmpfs
   printf '%s\n' '[global]' 'repo1-type=s3' 'repo1-path=/pgbackrest' 'repo1-cipher-type=aes-256-cbc' 'repo1-s3-endpoint=fsn1.your-objectstorage.com' 'repo1-s3-bucket=foondaco-backup' 'repo1-s3-region=fsn1' 'log-level-file=off' > /run/prova-pgbackrest/pgbackrest.conf
   ```
   Poi le tre righe segrete, una alla volta: dopo ogni `read -rs V` incolli il valore e premi Invio (non si vede). Prima Access key e Secret key della voce `Hetzner S3 · lettura-backup-prod · prova-ripristino-AAAAMMGG` di M1, poi `PGBACKREST_REPO1_CIPHER_PASS` della nota `postgres.env · prod`:
   ```bash
   read -rs V && printf 'repo1-s3-key=%s\n' "$V" >> /run/prova-pgbackrest/pgbackrest.conf; unset V
   read -rs V && printf 'repo1-s3-key-secret=%s\n' "$V" >> /run/prova-pgbackrest/pgbackrest.conf; unset V
   read -rs V && printf 'repo1-cipher-pass=%s\n' "$V" >> /run/prova-pgbackrest/pgbackrest.conf; unset V
   printf '%s\n' '' '[main]' 'pg1-path=/var/lib/postgresql/18/docker' >> /run/prova-pgbackrest/pgbackrest.conf
   chown -R 999:999 /run/prova-pgbackrest
   grep -c '=' /run/prova-pgbackrest/pgbackrest.conf          # 11
   stat -c '%u %a' /run/prova-pgbackrest/pgbackrest.conf      # 999 600
   ```
6. **M6 (utente), come `root`.** Il ripristino, con l'entrypoint sostituito:
   ```bash
   docker run --rm -u postgres --entrypoint pgbackrest -v prova-pgdata:/var/lib/postgresql -v /run/prova-pgbackrest:/etc/pgbackrest-prova:ro IMG --config=/etc/pgbackrest-prova/pgbackrest.conf --stanza=main --log-level-console=info restore --type=default --archive-mode=off
   ```
   L'ultima riga dice `restore command end: completed successfully`. Se compare `ChecksumError` ci si ferma («Configurazione di pgBackRest», OPS-T01a).
7. **M7 (utente), come `root`.**
   ```bash
   grep restore_command /var/lib/docker/volumes/prova-pgdata/_data/18/docker/postgresql.auto.conf
   ```
   La riga la mandi a Claude: contiene solo percorsi. Se non contiene `--config=/etc/pgbackrest-prova/pgbackrest.conf`, prima di M8 aggiungi la riga giusta in fondo al file (l'ultima vince):
   ```bash
   printf '%s\n' "restore_command = 'pgbackrest --config=/etc/pgbackrest-prova/pgbackrest.conf --stanza=main archive-get %f \"%p\"'" >> /var/lib/docker/volumes/prova-pgdata/_data/18/docker/postgresql.auto.conf
   ```
8. **M8 (utente), come `root`.** PostgreSQL con l'entrypoint normale, sullo stesso volume e con la stessa cartella:
   ```bash
   docker run -d --name prova-postgres -v prova-pgdata:/var/lib/postgresql -v /run/prova-pgbackrest:/etc/pgbackrest-prova:ro IMG
   docker logs prova-postgres 2>&1 | grep -E 'archive recovery complete|selected new timeline|ready to accept connections'
   docker exec -u postgres prova-postgres psql -d app -tAc 'select pg_is_in_recovery()'          # f
   ```
   Se le righe del log non ci sono ancora, si aspetta un minuto e si rilancia `docker logs …`.
9. **M9 (Claude).** In produzione, lo stesso giorno: `ssh prod /srv/app/dc run --rm -T migrate node dist/cli.js ops:row-counts`.
10. **M10 (utente), come `root` sulla VPS.**
    ```bash
    docker exec -u postgres prova-postgres psql -d app -c 'select (select count(*) from public.shops) as shops, (select count(*) from public."user") as "user", (select count(*) from public.memberships) as memberships, (select count(*) from public.subscriptions) as subscriptions, (select count(*) from public.audit_log) as audit_log, (select max(created_at) from public.audit_log) as ultima_riga_audit_log'
    ```
    Subito dopo M10, finiti i conteggi, l'utente distrugge la VPS con il suo disco nella console del fornitore.
11. **M11 (Claude).** `ssh -o ServerAliveInterval=30 test bash /srv/app/infra/scripts/check-mirror-sync.sh`. Lo script lavora circa 5 minuti senza stampare niente: l'opzione tiene viva la connessione (nota di OPS-T01b, 14/12/2026).
12. **M12 (Claude).** In produzione, con la data e l'esito di M11 nel messaggio, per esempio:
    ```bash
    ssh prod "/srv/app/dc run --rm -T migrate node dist/cli.js ops:record-backup --kind mirror_check --ok --message 'check-mirror-sync.sh del 15/12/2026: riuscito'"
    ```
    Con `fallito` in M11: `--failed` al posto di `--ok`, e `fallito` nel messaggio.
13. **M13 (utente).** La data dell'ultimo aggiornamento della copia fuori linea (gestore di password e copia sigillata) è successiva all'ultimo cambio di un segreto annotato in questo README. Se no, la si aggiorna prima di M16.
14. **M14 (utente), dal 31/12/2026.** Il blocco «Verifica» del passo 14 di «Archivi S3 (OPS-T03)», in un terminale delle chiavi. Prima di quella data il passo si salta.
15. **M15 (utente).** Dal terminale delle chiavi, perché la VPS non c'è più: il secondo blocco di J2 di «Archivi S3 (OPS-T03)», passo 11, con la chiave di M1: la lista riesce, la scrittura è rifiutata con `AccessDenied`.
16. **M16 (utente).** Nella console del fornitore si controlla che la VPS e il suo disco, distrutti dopo M10, non ci siano più (se ci sono ancora, si distruggono adesso e lo si annota nell'esito). Poi J3 e J5 di «Archivi S3 (OPS-T03)», passo 11: la chiave `prova-ripristino-AAAAMMGG` si cancella dalla console e dal gestore di password. Il token GHCR resta valido, perché è quello dei server: la sua copia sulla VPS se ne va con la VPS.
17. **M17 (Claude).** In produzione, per esempio:
    ```bash
    ssh prod "/srv/app/dc run --rm -T migrate node dist/cli.js ops:record-restore-test --ok --note 'Prova del 15/12/2026: backup 20261213-033001F; conteggi uguali (shops 3, user 5, memberships 6, subscriptions 3, audit_log 120); da M3 a M16 45 minuti; utente e Claude'"
    ```
    Con un passo da M2 a M16 (tranne M14) non come atteso: `--failed`. Nella nota niente apici singoli.
18. **M18 (utente).** Nel pannello di amministrazione di produzione, pagina Sistema: la prova di ripristino e la verifica dello specchio di oggi, con il loro esito.

## File di ambiente dei server

Tutti i file di `/srv/app/env/` li scrive l'utente, come `deploy` (`ssh -t <nome>-admin sudo -iu deploy`), con permessi 600, dagli esempi di `infra/env.example/`. Per cambiare un file mentre i rilasci sono attivi si modifica una copia e la si sostituisce con `mv` (`docs/due-postazioni.md`, «Variabili e valori dei server»). Ogni valore nuovo va nella copia fuori linea.

### DOM-T02

`caddy.env` e i quattro file vuoti, scritti dall'utente prima del primo avvio di Caddy su quel server (06, DOM-T02).

Ci sono anche `app.env`, `worker.env`, `migrate.env` e `postgres.env`, vuoti finché non li sostituiscono con i file veri FON-T07b (i primi tre) e OPS-T01a (`postgres.env`). Con Compose v5.7.1, la versione dei server, `up` e `run` controllano solo i file `env_file` dei servizi scelti: i file vuoti servono comunque con ogni versione di Compose e non costano nulla (06, DOM-T02, esito del [VERIFICA] su `env_file`). Non si usa `env_file` con `required: false`, perché un file mancante passerebbe in silenzio.

Prima di scrivere `caddy.env` si prova il token, dal proprio terminale, con il valore copiato dalla voce del gestore di password: è la prova del punto 2 della rotazione («DNS ed email», sezione 2). La prima risposta deve dire `"status":"active"`, e la zona del server deve risultare con `"count":1`. Il valore di `caddy-foondaco-com` salvato in DOM-T01 non valeva: lo si è scoperto solo al primo avvio di Caddy in produzione, quando Cloudflare l'ha rifiutato (esito di DOM-T02, riga E4). Per avere solo le righe che servono, senza i dati dell'account, si aggiunge a ogni `curl` `| grep -oE '"(success|status|count|code|message)":[^,}]*'`.

Nel pannello di Cloudflare del 25/11/2026 l'elenco dei token si apre dall'icona in alto a destra → «Settings» → «API credentials» → «API tokens» (indirizzo diretto: `https://dash.cloudflare.com/profile/api-tokens`). La voce «My Profile» dei passi di «DNS ed email», sezione 2, non c'è più. La colonna «Value» dell'elenco mostra l'inizio e le ultime quattro cifre del valore di ogni token.

Su ciascun server, prima il test e poi la produzione:

1. `ssh -t test-admin sudo -iu deploy` (in produzione `prod-admin`), poi, **un comando alla volta**:
   ```bash
   hostname                      # srv2155002 per il test, srv1874119 per la produzione
   whoami                        # deploy
   umask 077
   printf 'BASE_DOMAIN=foondaco.it\n' > /srv/app/env/caddy.env        # in produzione: foondaco.com
   read -r E && printf 'ACME_EMAIL=%s\n' "$E" >> /srv/app/env/caddy.env && unset E
   ```
   Dopo il `read -r E` il terminale aspetta. Si scrive l'indirizzo email per l'account di Let's Encrypt e si preme Invio. L'indirizzo non è un segreto, quindi si vede mentre lo si scrive.
   ```bash
   read -rs T && printf 'CF_API_TOKEN=%s\n' "$T" >> /srv/app/env/caddy.env && unset T
   ```
   Dopo il `read -rs T` si incolla il token di Cloudflare **della zona di quel server**, preso dal gestore di password:
   - `caddy-foondaco-it` per il test;
   - `caddy-foondaco-com` per la produzione.

   Il token non si vede; poi si preme Invio. Non incollare più righe insieme: il `read` prenderebbe come token la riga seguente.
   ```bash
   chmod 600 /srv/app/env/caddy.env
   test -e /srv/app/env/app.env || install -m 600 /dev/null /srv/app/env/app.env
   test -e /srv/app/env/worker.env || install -m 600 /dev/null /srv/app/env/worker.env
   test -e /srv/app/env/migrate.env || install -m 600 /dev/null /srv/app/env/migrate.env
   test -e /srv/app/env/postgres.env || install -m 600 /dev/null /srv/app/env/postgres.env
   ```
   `test -e … ||` crea un file vuoto solo se il file non c'è ancora: un file vero, scritto più avanti, non si cancella.
2. Controlli. Rispondono con numeri o con proprietario e permessi, e non stampano i valori. L'utente detta a Claude ogni risposta, una per comando:
   ```bash
   stat -c '%U %a %s %n' /srv/app/env/caddy.env /srv/app/env/app.env /srv/app/env/worker.env /srv/app/env/migrate.env /srv/app/env/postgres.env
   ```
   Atteso: `deploy 600` su tutte e cinque le righe, e dimensione `0` (il terzo numero) per i quattro file diversi da `caddy.env`.
   ```bash
   grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/caddy.env                         # 3: righe con un valore
   grep -c '^[^#]*CF_API_TOKEN' /srv/app/env/caddy.env                             # 1: una sola riga del token
   grep -cE '^CF_API_TOKEN=cfut_[A-Za-z0-9_-]{32,256}$' /srv/app/env/caddy.env     # 1: la forma che il modulo accetta
   grep -cx 'BASE_DOMAIN=foondaco.it' /srv/app/env/caddy.env                       # 1 (in produzione foondaco.com)
   grep -cE '^ACME_EMAIL=[^[:space:]@]+@[^[:space:]@]+$' /srv/app/env/caddy.env    # 1: un indirizzo email
   grep -c CAMBIA /srv/app/env/caddy.env                                           # 0
   exit
   ```
   Se un numero è diverso, si riscrive il file dal punto 1. Il primo `printf`, con `>`, lo ricomincia da capo.

   Dopo un «Roll» si controlla anche, prima di `exit`, che sul server ci sia il valore nuovo: `grep -c '^CF_API_TOKEN=cfut_.*<ultime quattro cifre>$' /srv/app/env/caddy.env` risponde `1`. Al posto di `<ultime quattro cifre>` si scrivono quelle che Cloudflare mostra per il token nella colonna «Value».
3. Copia fuori linea (OPS-009): i tre valori di `caddy.env` vanno nel gestore di password e nella copia sigillata. L'utente risponde «fatto», e Claude annota qui la data.

Copia fuori linea di `caddy.env`, nella voce del token nel gestore di password e nella copia sigillata, con l'appunto di `BASE_DOMAIN` e `ACME_EMAIL`:
- server di test: 24/11/2026;
- produzione: 24/11/2026; il 25/11/2026 il token nuovo, dopo il «Roll» (esito, riga E4).

### OPS-T01a

`postgres.env`, al posto del file vuoto di DOM-T02. L'utente lo scrive su ciascun server prima della prova del bucket (passo 5 della preparazione, «PostgreSQL e backup», OPS-T01a). Lo leggono `postgres` e `pgbackrest-init`. Ha tredici righe, nell'ordine dell'esempio `infra/env.example/postgres.env`:
- `POSTGRES_DB=app` e `POSTGRES_USER=postgres`, valori fissi;
- cinque password nuove:
  - `POSTGRES_PASSWORD`, il superutente;
  - le quattro `APP_*_PASSWORD`, dei ruoli dell'app (`01-roles.sh`).

  Servono solo alla creazione del volume, in FON-T07b, che riscrive le `APP_*_PASSWORD` negli indirizzi del database di `app.env`, `worker.env` e `migrate.env`.
- l'archivio dei backup:
  - `PGBACKREST_REPO1_S3_ENDPOINT=fsn1.your-objectstorage.com`, solo l'host, senza `https://`;
  - `PGBACKREST_REPO1_S3_BUCKET`: `foondaco-backup-test` sul server di test, `foondaco-backup` in produzione;
  - `PGBACKREST_REPO1_S3_REGION=fsn1`;
  - `PGBACKREST_REPO1_S3_KEY` e `PGBACKREST_REPO1_S3_KEY_SECRET`, cioè Access key e Secret key della voce `Hetzner S3 · backup-test · pgbackrest-test` sul server di test, `Hetzner S3 · backup-prod · pgbackrest-prod` in produzione;
- `PGBACKREST_REPO1_CIPHER_PASS`, la password di cifratura dei backup: nuova, una per server. **Senza questa password i backup di quel server non si leggono più**: prima di scriverla sul server deve stare nel gestore di password e nella copia sigillata (OPS-009).

Le sei password nuove sono di 64 caratteri, solo cifre e lettere da `a` a `f` (`openssl rand -hex 32`): non hanno simboli, quindi FON-T07b le può scrivere negli indirizzi del database così come sono, e i controlli del passo 3 ne riconoscono la forma senza stamparle.

Su ciascun server, prima il test e poi la produzione:

1. Valori nuovi, nel tuo terminale di yoo, non sul server. Un `openssl rand -hex 32` stampa un solo valore, e ne servono sei, uno per campo; questo comando li stampa tutti e sei, ciascuno con il nome del suo campo:
   ```bash
   for n in POSTGRES_PASSWORD APP_OWNER_PASSWORD APP_USER_PASSWORD APP_WORKER_PASSWORD APP_JOBS_PASSWORD PGBACKREST_REPO1_CIPHER_PASS; do printf '%s: %s\n' "$n" "$(openssl rand -hex 32)"; done
   ```
   Seleziona e copia le sei righe tutte insieme, e incollale nel testo di una voce nuova del gestore di password di tipo **nota** («Secure note», «Nota sicura» o «Note»), con il titolo `postgres.env · test` (in produzione `postgres.env · prod`). Salva la voce, poi aggiorna la copia sigillata con le stesse sei righe, e pulisci lo schermo con `clear`. Questi valori non vanno mai in chat né in una schermata.
2. `ssh -t test-admin sudo -iu deploy` (in produzione `prod-admin`), poi, **un comando alla volta**:
   ```bash
   hostname                      # srv2155002 per il test, srv1874119 per la produzione
   whoami                        # deploy
   umask 077
   printf 'POSTGRES_DB=app\nPOSTGRES_USER=postgres\n' > /srv/app/env/postgres.env.nuovo
   ```
   Poi le cinque password, una riga alla volta. Dopo ogni `read -rs V` il terminale aspetta: nella nota `postgres.env · test` (in produzione `postgres.env · prod`), sulla riga con lo stesso nome, un doppio clic sul valore (i 64 caratteri dopo `: `) lo seleziona tutto; lo si copia, lo si incolla nel terminale e si preme Invio. Il valore non si vede. Non incollare più righe insieme: il `read` prenderebbe come valore la riga seguente.
   ```bash
   read -rs V && printf 'POSTGRES_PASSWORD=%s\n' "$V" >> /srv/app/env/postgres.env.nuovo && unset V
   read -rs V && printf 'APP_OWNER_PASSWORD=%s\n' "$V" >> /srv/app/env/postgres.env.nuovo && unset V
   read -rs V && printf 'APP_USER_PASSWORD=%s\n' "$V" >> /srv/app/env/postgres.env.nuovo && unset V
   read -rs V && printf 'APP_WORKER_PASSWORD=%s\n' "$V" >> /srv/app/env/postgres.env.nuovo && unset V
   read -rs V && printf 'APP_JOBS_PASSWORD=%s\n' "$V" >> /srv/app/env/postgres.env.nuovo && unset V
   ```
   Poi l'archivio dei backup. Nella prima riga, in produzione, `foondaco-backup` al posto di `foondaco-backup-test`:
   ```bash
   printf 'PGBACKREST_REPO1_S3_ENDPOINT=fsn1.your-objectstorage.com\nPGBACKREST_REPO1_S3_BUCKET=foondaco-backup-test\nPGBACKREST_REPO1_S3_REGION=fsn1\n' >> /srv/app/env/postgres.env.nuovo
   ```
   Poi la chiave del bucket e la password di cifratura, come sopra:
   - Access key della voce `Hetzner S3 · backup-test · pgbackrest-test` (in produzione `… backup-prod · pgbackrest-prod`);
   - Secret key della stessa voce;
   - `PGBACKREST_REPO1_CIPHER_PASS` della nota `postgres.env · test` (in produzione `postgres.env · prod`), con il doppio clic come sopra.
   ```bash
   read -rs V && printf 'PGBACKREST_REPO1_S3_KEY=%s\n' "$V" >> /srv/app/env/postgres.env.nuovo && unset V
   read -rs V && printf 'PGBACKREST_REPO1_S3_KEY_SECRET=%s\n' "$V" >> /srv/app/env/postgres.env.nuovo && unset V
   read -rs V && printf 'PGBACKREST_REPO1_CIPHER_PASS=%s\n' "$V" >> /srv/app/env/postgres.env.nuovo && unset V
   ```
3. Controlli sul file nuovo. Rispondono con numeri o con proprietario e permessi, e non stampano i valori. L'utente detta a Claude ogni risposta, una per comando:
   ```bash
   stat -c '%U %a %n' /srv/app/env/postgres.env.nuovo                                          # deploy 600
   grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/postgres.env.nuovo                              # 13: righe con un valore
   grep -c CAMBIA /srv/app/env/postgres.env.nuovo                                              # 0
   grep -c '://' /srv/app/env/postgres.env.nuovo                                               # 0
   grep -cx 'POSTGRES_DB=app' /srv/app/env/postgres.env.nuovo                                  # 1
   grep -cx 'POSTGRES_USER=postgres' /srv/app/env/postgres.env.nuovo                           # 1
   grep -cx 'PGBACKREST_REPO1_S3_ENDPOINT=fsn1.your-objectstorage.com' /srv/app/env/postgres.env.nuovo   # 1
   grep -cx 'PGBACKREST_REPO1_S3_BUCKET=foondaco-backup-test' /srv/app/env/postgres.env.nuovo  # 1 (in produzione foondaco-backup)
   grep -cx 'PGBACKREST_REPO1_S3_REGION=fsn1' /srv/app/env/postgres.env.nuovo                  # 1
   grep -cE '^(POSTGRES|APP_OWNER|APP_USER|APP_WORKER|APP_JOBS)_PASSWORD=[0-9a-f]{64}$' /srv/app/env/postgres.env.nuovo   # 5
   grep -cE '^PGBACKREST_REPO1_CIPHER_PASS=[0-9a-f]{64}$' /srv/app/env/postgres.env.nuovo     # 1
   grep -cE '^PGBACKREST_REPO1_S3_KEY=[A-Z0-9]{16,}$' /srv/app/env/postgres.env.nuovo         # 1: la forma di una Access key
   grep -cE '^PGBACKREST_REPO1_S3_KEY_SECRET=[^[:space:]]{30,}$' /srv/app/env/postgres.env.nuovo   # 1
   cut -d= -f2- /srv/app/env/postgres.env.nuovo | sort | uniq -d | wc -l                         # 0: nessun valore ripetuto
   ```
   Se un numero è diverso, si riscrive il file dal `printf` con `>` del punto 2, che lo ricomincia da capo.
4. Il file vero, al posto di quello vuoto, poi il controllo:
   ```bash
   mv /srv/app/env/postgres.env.nuovo /srv/app/env/postgres.env
   stat -c '%U %a %s %n' /srv/app/env/postgres.env                # deploy 600, e una dimensione diversa da 0
   exit
   ```
5. Copia fuori linea (OPS-009): nel gestore di password e nella copia sigillata ci sono i sei valori nuovi, e in tutti e due un appunto su quale chiave S3 usa quel server. L'utente risponde «fatto», e Claude annota qui la data.

Copia fuori linea di `postgres.env`, nelle note `postgres.env · test` e `postgres.env · prod` del gestore di password e nella copia sigillata:
- server di test: 26/11/2026;
- produzione: 26/11/2026.

### FON-T07b

`app.env`, `worker.env` e `migrate.env`, al posto dei file vuoti di DOM-T02, dagli esempi di `infra/env.example/`. L'utente li scrive su ciascun server al passo 3 di «Primo avvio completo (FON-T07b)», dopo i preparativi dei punti 1–3 qui sotto (D1–D5), che si fanno prima di cominciare sui server. Le sigle (D1, E8, …) sono le righe di `docs/verifiche/fon-t07b.md`; gli esiti vanno in `docs/verifiche/fon-t07b-esito.md`.

Regole dei tre file:
- ogni file ha esattamente i nomi del suo esempio, una riga per nome, nella forma `NOME=valore`, senza apici, spazi o commenti in coda, tranne la facoltativa di `migrate.env` (sotto): 23 righe in `app.env` (20 prima di BIL-T11), 21 in `worker.env`, 14 in `migrate.env`. `migrate.env` ha anche `DATABASE_JOBS_URL` e `ISOLATION_APP_DATABASE_URL`, per `jobs:send` (C26) e `isolation-check` (C12). Lo controlla `check-env-app.sh` (punto 5);
- nessun valore con `CAMBIA`, e valori veri fin dal primo avvio, compresi `HEALTH_TOKEN` (OPS-T04 scrive solo `SENTRY_DSN`) e, in tutti e tre i file, la chiave `sk_test_` della sandbox Stripe di quel server;
- i segnaposto dell'avvio iniziale (01 §Variabili d'ambiente), che iniziano con `placeholder`, erano in `STRIPE_WEBHOOK_SECRET` (fino a BIL-T02), `SENTRY_DSN` (fino a OPS-T04), `SDI_PROVIDER`, `SDI_API_KEY` e `SDI_API_URL` (fino a BIL-T11). Dal 21/12/2026 restano solo `SDI_API_KEY` e `SDI_API_URL` del server di test, con `SDI_PROVIDER=fake`, fino alla partita IVA (sottosezione BIL-T11): i blocchi del punto 4 scrivono i valori veri (correzione di OPS-T09);
- la facoltativa ancora senza valore come nell'esempio, `NOME="" # facoltativa`: `STRIPE_TEST_CLOCK_SETUP` in `migrate.env`. `STRIPE_PORTAL_CONFIGURATION_ID` in `app.env` lo era fino a BIL-T01: ora ha l'id del portale di quel server;
- permessi 600 e proprietario `deploy`: si scrivono come `deploy`, con `umask 077`.

Valori di ciascun server, che non sono segreti:

| | Server di test | Produzione |
|---|---|---|
| `APP_ENV` | `test` | `prod` |
| `PUBLIC_BASE_DOMAIN` | `foondaco.it` | `foondaco.com` |
| `S3_BUCKET`, il bucket dei file | `foondaco-file-test` | `foondaco-file` |
| Chiave S3 dei file (voce del gestore di password) | `Hetzner S3 · file-test · file-test` | `Hetzner S3 · file-prod · file-prod` |
| `EMAIL_FROM` | `noreply@foondaco.it` | `noreply@foondaco.com` |
| Chiave `sk_test_` | della sandbox Stripe del server di test | della sandbox Stripe di produzione |
| Password del database (nota) | `postgres.env · test` | `postgres.env · prod` |
| Segreti nuovi (nota, punto 1) | `app.env e worker.env · test` | `app.env e worker.env · prod` |

Uguali sui due server: `NODE_ENV=production`, `S3_ENDPOINT=https://fsn1.your-objectstorage.com`, `S3_REGION=fsn1`, `EMAIL_PROVIDER=brevo`. `check-env-app.sh` accetta per ciascun server solo i suoi valori: il suo `APP_ENV`, il suo dominio in `PUBLIC_BASE_DOMAIN`, il suo bucket dei file ed `EMAIL_FROM` esattamente `noreply@` seguito dal suo dominio. `ADMIN_ALERT_EMAIL` è la casella degli avvisi dell'amministratore: la stessa nei tre file, e la destinazione di `dmarc@foondaco.com` in Email Routing (punto 8). Non è un segreto, ma non sta in questo README: l'utente la scrive sul server.

#### 1. Segreti nuovi (D1, utente, su yoo)

Cinque valori nuovi per server, mai uguali fra i due server:
- `BETTER_AUTH_SECRET`, `EMAIL_WEBHOOK_TOKEN` e `HEALTH_TOKEN`: 64 caratteri esadecimali (`openssl rand -hex 32`);
- `JOB_PAYLOAD_KEY` e `SHOP_SECRETS_KEY`: 32 byte in base64, cioè 44 caratteri con `=` in fondo (`openssl rand -base64 32`), come dice l'esempio.

`EMAIL_WEBHOOK_TOKEN` è esadecimale perché va nell'indirizzo del webhook di Brevo (`?k=…`, «Primo avvio completo (FON-T07b)», H): il gestore lo legge con `searchParams.get('k')`, che trasforma un `+` di base64 in uno spazio, e il token non coinciderebbe più.

Nel tuo terminale di yoo, non sul server, un solo comando stampa le cinque righe, già nella forma `NOME=valore`:

```bash
for n in BETTER_AUTH_SECRET EMAIL_WEBHOOK_TOKEN HEALTH_TOKEN; do printf '%s=%s\n' "$n" "$(openssl rand -hex 32)"; done; for n in JOB_PAYLOAD_KEY SHOP_SECRETS_KEY; do printf '%s=%s\n' "$n" "$(openssl rand -base64 32)"; done
```

Seleziona e copia le cinque righe tutte insieme, e incollale nel testo di una voce nuova del gestore di password di tipo **nota**, con il titolo `app.env e worker.env · test` (in produzione `app.env e worker.env · prod`). Salva la voce, riaprila e controlla che le righe siano cinque e intere. Poi aggiorna la copia sigillata con le stesse righe, e pulisci lo schermo con `clear`. Il comando si lancia una volta per server, perché ogni server ha i suoi valori. I valori non vanno mai in chat né in una schermata. Rispondi a Claude «fatto».

#### 2. Chiave di Stripe (D2, D3, utente, su yoo)

La chiave `sk_test_` della sandbox Stripe di quel server (`AVVIO.md` §7) si prova prima di scriverla sul server, dal tuo terminale di yoo. Passa a `curl` dallo standard input (`curl -K -`): non compare mai sulla riga di comando, né nella cronologia. Un comando alla volta:

```bash
read -rs K
printf 'user = "%s:"\n' "$K" | curl -s -K - https://api.stripe.com/v1/account | jq -r .id
unset K
```

Dopo il `read` incolla la chiave, copiata dalla sua voce del gestore di password con il pulsante di copia (non si vede), e premi Invio. Il secondo comando stampa solo l'`id` dell'account, `acct_…`: deve essere quello che il Dashboard di Stripe mostra per la sandbox di quel server. Dove lo mostra, dalla documentazione di Stripe e da confermare nel pannello (valgono i nomi che mostra): nella sandbox di quel server, scelta dal menu dell'account in alto a sinistra, le impostazioni (l'icona dell'ingranaggio) → «Business» → «Account details», con l'id sulla destra, alla voce «Account ID». Se non lo trovi, fermati e dillo a Claude, con una schermata solo del menu: la pagina dei dati dell'account può mostrare anche i tuoi dati. L'id non è un segreto: detta a Claude l'id, e nient'altro della risposta (D2). Con `null` la chiave non è valida o non è intera: la ricopi dalla voce e riprovi.

I due id, quello della sandbox del server di test e quello della sandbox di produzione, devono essere diversi (D3): ogni server ha la sua sandbox.

Id delle sandbox (D2, non sono segreti), dell'account Stripe `foondaco`, create dall'utente il 27/11/2026 senza copiare le impostazioni dell'account reale:
- server di test, sandbox `server-test`: `acct_1UgLV7PSPPQPeftn`;
- produzione, sandbox `server-prod`: `acct_1UgLVXAEUZRXDGkz`.

Le chiavi sono nelle voci `Stripe · server-test · sk_test` e `Stripe · server-prod · sk_test` del gestore di password. Le impostazioni del Dashboard delle due sandbox arrivano con BIL-T01, gli endpoint dei webhook con BIL-T02.

#### 3. Chiavi di Brevo e «Authorised IPs» (D4, D5, E13, utente)

Il worker invia con l'API di Brevo, con la chiave di `EMAIL_API_KEY` di `worker.env`. Da FON-T10 (01, nota (15)) servono una chiave per server con il permesso delle email transazionali, e gli indirizzi del server in «Security» → «Authorised IPs»: l'account blocca le chiamate dagli IP che non conosce.

1. **Una chiave per server (D4).** In Brevo, la pagina delle chiavi API. Il percorso, dalle guide di Brevo e da confermare nel pannello (valgono i nomi che mostra): «Settings» → «SMTP & API» → scheda «API Keys & MCP» (in versioni precedenti «API keys») → «Generate API key» (o «Generate a new API key»). Prima di creare la prima chiave manda a Claude una schermata della pagina, che non mostri chiavi: se il pannello è diverso, si trova la strada insieme. Poi una chiave nuova, con un nome che dice il server (per esempio `server-test` e `server-prod`): una chiave API, non una chiave SMTP (quelle della scheda SMTP, che cominciano con `xsmtpsib-`), con l'opzione MCP spenta, se il pannello la offre. Il permesso delle email transazionali deve avere un livello che permette l'invio, non solo «Read»: secondo i riassunti del centro assistenza i livelli sono None, Read, Read/write e All; valgono i nomi che mostra il pannello. La chiave si vede una volta sola: prima di chiudere la pagina la salvi in una voce nuova del gestore di password (per esempio `Brevo · API · server-test`), riapri la voce per controllare che il valore ci sia, poi la aggiungi alla copia sigillata. Rispondi a Claude «fatto» e detta il nome del livello scelto per le email transazionali, che non è un segreto. Nessuna schermata della chiave.
2. **Solo gli indirizzi della produzione (D5)**, prima di cominciare sui server. «Security» → «Authorised IPs»: aggiungi `91.108.122.251` e `2a02:4780:c:f90c::1`. Gli indirizzi del server di test, `145.14.158.72` e `2a02:4780:d:8458::1`, fino a E13 non ci devono essere: se ci sono già, toglili. Il blocco degli IP sconosciuti resta attivo, come in FON-T10. Una schermata della pagina, che mostri anche se il blocco è attivo, quando il pannello lo mostra. Nella schermata si devono vedere solo gli indirizzi dei server: se nell'elenco ce ne sono altri (per esempio quello del computer di joo, autorizzato in FON-T10), prima di mandarla coprili o lasciali fuori, perché sono dati personali. Così la prova di controllo di `check-brevo-api.sh` (E12, punto 6) si fa sul server di test mentre i suoi indirizzi non sono autorizzati.
3. **Gli indirizzi del server di test (E13)**, solo dopo la prova di controllo E12: aggiungi `145.14.158.72` e `2a02:4780:d:8458::1`. Una schermata, con gli altri indirizzi coperti come in D5: ci sono i quattro indirizzi dei due server, `145.14.158.72`, `2a02:4780:d:8458::1`, `91.108.122.251` e `2a02:4780:c:f90c::1`. Da lì restano.

Un IP si autorizza solo dal pannello, mai dall'email di Brevo: per un IP sconosciuto Brevo può scrivere al titolare dell'account, con un link per autorizzarlo. Durante E12 quell'email è attesa, e il link non si apre.

Com'è il pannello al 29/11/2026: «Settings» → «Security», scheda «Authorized IPs».
- In alto, «Blocking unauthorized IP addresses», con due righe, tutte e due «Activated», e così restano. Quella delle chiavi API lo è almeno da FON-T10. Quella delle chiavi SMTP lo è dal 29/11/2026, prima era «Deactivated», il valore predefinito di Brevo. Il progetto non usa SMTP, e il relè SMTP di Brevo accetta solo le chiavi SMTP, che l'account non ha. Con il blocco acceso, una chiave SMTP creata più avanti funzionerebbe solo dagli indirizzi autorizzati. Il blocco per SMTP non tocca le chiamate dell'app a `/v3/smtp/email`, che usano le chiavi API: dopo il cambio `check-brevo-api.sh` sul server di test ha stampato ancora `riuscito: …` (FON-T07b, E13).
- In basso, «IP addresses by status», con le schede «Authorized IP addresses» e «Unauthorized IP addresses». Un IP bloccato compare nella seconda, e secondo il centro assistenza di Brevo si può autorizzare anche da lì: è il pannello, quindi va bene.
- Nella prima scheda la colonna «Authorization method» dice «Manual» per un indirizzo scritto a mano e «Automatic» negli altri casi, che Brevo non spiega. «Automatic» non dice se l'IP è stato autorizzato dal pannello, dal link dell'email o da Brevo stesso (FON-T07b, E13). Secondo il centro assistenza di Brevo, un IP autorizzato in automatico vale per tutta la sua rete /24, 256 indirizzi (ricerca del 29/11/2026). Per questo l'indirizzo di un server non resta «Automatic»: si toglie con il cestino della sua riga, si riscrive a mano, e sul server `bash /srv/app/infra/scripts/check-brevo-api.sh` deve stampare `riuscito: …`. Il 29/11/2026 si è fatto per `145.14.158.72` (FON-T07b, E13).

Il worker raggiunge Brevo dall'IPv4 del server (la rete `internal` di Compose è solo IPv4); l'IPv6 sta nell'elenco perché è anch'esso un indirizzo del server (record `AAAA`).

Livello delle email transazionali delle due chiavi (D4, il nome che mostra il pannello): «All» per tutte e due, `server-test` e `server-prod`, create il 26/11/2026 con scadenza il 26/11/2027.

#### 4. I tre file (E8, E9, E10, utente, su ciascun server)

Come `deploy`: `ssh -t test-admin sudo -iu deploy` (in produzione `prod-admin`), poi, **un comando alla volta**, all'inizio di ogni sessione:

```bash
hostname                      # srv2155002 per il test, srv1874119 per la produzione
whoami                        # deploy
umask 077
set +o history                # da qui la shell non ricorda i comandi di questa sessione
unset HISTFILE                # e all'uscita non scrive la cronologia
```

Le ultime due righe, come nel terminale delle chiavi di OPS-T03, fanno sì che nulla di questa sessione resti nella cronologia del server (`/home/deploy/.bash_history`), che Claude, come `deploy`, potrebbe leggere: neanche una riga incollata per errore al posto di un comando.

Ogni file si scrive in una copia `.nuovo`, che poi prende il posto del file vuoto con `mv`: così nessun programma legge mai un file a metà (`docs/due-postazioni.md`, «Variabili e valori dei server»). Quattro modi di scrivere una riga:
- **righe senza segreti**: un `printf` con il valore scritto nel comando. Dove il valore cambia fra i server ci sono due righe, «solo sul server di test» e «solo in produzione»: si lancia solo quella del server su cui sei;
- **righe del punto 1**, dalla nota `app.env e worker.env · test` (in produzione `… · prod`): `read -rs V`, e un `printf` che scrive il nome e il valore incollato. Va bene incollare la riga intera `NOME=valore` (triplo clic sulla riga) oppure il solo valore: `${V#NOME=}` toglie il nome, se c'è. Sul server di test (27/11/2026) il primo comando voleva la riga intera, l'utente aveva incollato i soli valori, e nel file mancavano i nomi. Un valore base64, che finisce con `=`, si seleziona trascinando dal primo carattere all'ultimo `=`, oppure con la riga intera: il doppio clic si fermerebbe a `+`, `/` o `=`;
- **gli altri segreti**: `read -rs V`, e un `printf` che scrive la riga intera, con il nome e, negli indirizzi del database, le parti fisse attorno alla password. Le password vengono dalla nota `postgres.env · test` (in produzione `postgres.env · prod`), dalla riga che dice il commento, e le chiavi S3 dalla voce della chiave dei file. Per questi valori va bene la riga intera della nota, `Etichetta: valore` (triplo clic), perché `${V#*: }` toglie l'etichetta e i due punti, oppure il solo valore. Sul server di test (27/11/2026), con il doppio clic, la Secret key S3 risultava diversa nei tre file. Con la riga intera e `${V#*: }` è venuta uguale, di 40 caratteri. Le chiavi Stripe e Brevo vengono dalle loro voci, con il pulsante di copia del campo, e così il segreto `whsec_` dei webhook (voce della sandbox del server), il DSN di Sentry (voce «Sentry DSN») e, solo in produzione, il token di Openapi (voce «Openapi sandbox · server di produzione»); per questi tre va bene anche la riga intera `NOME=valore`, perché `${V#NOME=}` toglie il nome;
- **le righe uguali nei due file**: in `worker.env` le tre righe `SDI_` e `SENTRY_DSN` si copiano da `app.env` con `grep`, che non le mostra. Così ogni segreto si incolla una volta sola, e `app.env` si scrive per primo. Per riscrivere solo `worker.env`, `app.env` deve avere già le righe giuste: i controlli in fondo al blocco di `worker.env` guardano la forma del DSN e del token SDI copiati (con il segnaposto del server di test, che ha la stessa forma, passa), e Claude lancia poi `check-sentry-dsn.sh` (sottosezione OPS-T04). `check-env-app.sh` non confronta queste righe fra i due file.

Dopo ogni `read` il terminale aspetta: incolli (il valore non si vede) e premi Invio; se la riga incollata va a capo da sola, il `read` è già finito, e un Invio in più non fa nulla. Prima di copiare, guarda che nella nota sia selezionata una riga sola. Se ne incolli più di una, il `read` prende solo la prima, e le altre la shell le esegue come comandi: una riga `NOME=valore` passa in silenzio, altre danno un errore. Allora fermati, senza schermate: di' a Claude che hai incollato più righe, senza valori, e riscrivi la copia `.nuovo` dal primo `printf`, quello con `>`, che la ricomincia da capo. Con `set +o history` e `unset HISTFILE` quelle righe non restano nella cronologia. `ADMIN_ALERT_EMAIL` si scrive con `read -r E`, senza `-s`: l'indirizzo non è un segreto, quindi si vede mentre lo scrivi, come `ACME_EMAIL` in DOM-T02. Deve essere lo stesso nei tre file.

**`app.env` (E8).**

```bash
printf 'NODE_ENV=production\nAPP_ENV=test\nPUBLIC_BASE_DOMAIN=foondaco.it\n' > /srv/app/env/app.env.nuovo        # solo sul server di test
printf 'NODE_ENV=production\nAPP_ENV=prod\nPUBLIC_BASE_DOMAIN=foondaco.com\n' > /srv/app/env/app.env.nuovo       # solo in produzione
read -rs V && printf 'DATABASE_URL=postgres://app_user:%s@postgres:5432/app\n' "${V#*: }" >> /srv/app/env/app.env.nuovo && unset V        # APP_USER_PASSWORD
read -rs V && printf 'DATABASE_JOBS_URL=postgres://app_jobs:%s@postgres:5432/app\n' "${V#*: }" >> /srv/app/env/app.env.nuovo && unset V   # APP_JOBS_PASSWORD
read -rs V && printf 'BETTER_AUTH_SECRET=%s\n' "${V#BETTER_AUTH_SECRET=}" >> /srv/app/env/app.env.nuovo && unset V        # BETTER_AUTH_SECRET, dalla nota del punto 1
read -rs V && printf 'JOB_PAYLOAD_KEY=%s\n' "${V#JOB_PAYLOAD_KEY=}" >> /srv/app/env/app.env.nuovo && unset V        # JOB_PAYLOAD_KEY, dalla nota del punto 1
read -rs V && printf 'SHOP_SECRETS_KEY=%s\n' "${V#SHOP_SECRETS_KEY=}" >> /srv/app/env/app.env.nuovo && unset V        # SHOP_SECRETS_KEY, dalla nota del punto 1
read -rs V && printf 'STRIPE_SECRET_KEY=%s\n' "$V" >> /srv/app/env/app.env.nuovo && unset V          # la chiave sk_test_ della sandbox di questo server; in produzione fino alle chiavi reali (sotto il blocco)
read -rs V && printf 'STRIPE_WEBHOOK_SECRET=%s\n' "${V#STRIPE_WEBHOOK_SECRET=}" >> /srv/app/env/app.env.nuovo && unset V        # il segreto whsec_ dei webhook, dalla voce della sandbox di questo server (BIL-T02); in produzione fino alle chiavi reali
printf 'STRIPE_PORTAL_CONFIGURATION_ID=bpc_1UirtaPSPPQPeftnBV1sZbsQ\n' >> /srv/app/env/app.env.nuovo     # solo sul server di test (BIL-T01)
printf 'STRIPE_PORTAL_CONFIGURATION_ID=bpc_1UiscIAEUZRXDGkzek1WWPNE\n' >> /srv/app/env/app.env.nuovo     # solo in produzione (BIL-T01), fino alle chiavi reali
printf 'S3_ENDPOINT=https://fsn1.your-objectstorage.com\nS3_REGION=fsn1\nS3_BUCKET=foondaco-file-test\n' >> /srv/app/env/app.env.nuovo    # solo sul server di test
printf 'S3_ENDPOINT=https://fsn1.your-objectstorage.com\nS3_REGION=fsn1\nS3_BUCKET=foondaco-file\n' >> /srv/app/env/app.env.nuovo         # solo in produzione
read -rs V && printf 'S3_ACCESS_KEY_ID=%s\n' "${V#*: }" >> /srv/app/env/app.env.nuovo && unset V           # Access key della chiave S3 dei file
read -rs V && printf 'S3_SECRET_ACCESS_KEY=%s\n' "${V#*: }" >> /srv/app/env/app.env.nuovo && unset V       # Secret key della stessa voce
read -rs V && printf 'EMAIL_WEBHOOK_TOKEN=%s\n' "${V#EMAIL_WEBHOOK_TOKEN=}" >> /srv/app/env/app.env.nuovo && unset V        # EMAIL_WEBHOOK_TOKEN, dalla nota del punto 1
read -rs V && printf 'SENTRY_DSN=%s\n' "${V#SENTRY_DSN=}" >> /srv/app/env/app.env.nuovo && unset V        # il DSN di Sentry, dalla voce «Sentry DSN» (OPS-T04)
read -rs V && printf 'HEALTH_TOKEN=%s\n' "${V#HEALTH_TOKEN=}" >> /srv/app/env/app.env.nuovo && unset V        # HEALTH_TOKEN, dalla nota del punto 1
read -r E && printf 'ADMIN_ALERT_EMAIL=%s\n' "$E" >> /srv/app/env/app.env.nuovo && unset E
printf 'SDI_PROVIDER=fake\nSDI_API_KEY=placeholder-sdi-key\nSDI_API_URL=placeholder-sdi-url\n' >> /srv/app/env/app.env.nuovo     # solo sul server di test, fino alla partita IVA (BIL-T11)
printf 'SDI_PROVIDER=openapi\nSDI_API_URL=https://test.invoice.openapi.com\n' >> /srv/app/env/app.env.nuovo                     # solo in produzione (BIL-T11): il sandbox di Openapi, fino alle chiavi reali
read -rs V && printf 'SDI_API_KEY=%s\n' "${V#SDI_API_KEY=}" >> /srv/app/env/app.env.nuovo && unset V        # solo in produzione: il token di Openapi, dalla voce «Openapi sandbox · server di produzione», fino alle chiavi reali
stat -c '%U %a %n' /srv/app/env/app.env.nuovo                     # deploy 600
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo         # 23: una riga per nome dell'esempio
grep -oE '^[A-Z][A-Z0-9_]*=' /srv/app/env/app.env.nuovo | sort | uniq -c   # 23 nomi, ciascuno con 1 davanti: mostra solo i nomi
grep -cvE '^[A-Z][A-Z0-9_]*=' /srv/app/env/app.env.nuovo                   # 0: nessuna riga senza nome
grep -qxE 'STRIPE_WEBHOOK_SECRET=whsec_[A-Za-z0-9]+' /srv/app/env/app.env.nuovo || echo 'forma del segreto sbagliata'
grep -qxE 'SENTRY_DSN=https://[A-Za-z0-9]+@o[0-9]+\.ingest\.de\.sentry\.io/[0-9]+' /srv/app/env/app.env.nuovo || echo 'forma del DSN sbagliata'
grep -qxE 'SDI_API_KEY=[A-Za-z0-9._~-]{16,}' /srv/app/env/app.env.nuovo || echo 'forma del token sbagliata'   # su tutti e due i server: il segnaposto del server di test ha la stessa forma
test "$(grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo)" = 23 && grep -qxE 'STRIPE_WEBHOOK_SECRET=whsec_[A-Za-z0-9]+' /srv/app/env/app.env.nuovo && grep -qxE 'SENTRY_DSN=https://[A-Za-z0-9]+@o[0-9]+\.ingest\.de\.sentry\.io/[0-9]+' /srv/app/env/app.env.nuovo && grep -qxE 'SDI_API_KEY=[A-Za-z0-9._~-]{16,}' /srv/app/env/app.env.nuovo && mv /srv/app/env/app.env.nuovo /srv/app/env/app.env && echo 'app.env: fatto'     # il mv solo con il conteggio e le forme giuste (il segnaposto SDI del server di test passa la stessa forma)
```

**`worker.env` (E9)**: le sole righe del punto 1 che il suo esempio nomina, `JOB_PAYLOAD_KEY` e `SHOP_SECRETS_KEY`, e in più la chiave di Brevo del punto 3 in `EMAIL_API_KEY`.

```bash
printf 'NODE_ENV=production\nAPP_ENV=test\nPUBLIC_BASE_DOMAIN=foondaco.it\n' > /srv/app/env/worker.env.nuovo        # solo sul server di test
printf 'NODE_ENV=production\nAPP_ENV=prod\nPUBLIC_BASE_DOMAIN=foondaco.com\n' > /srv/app/env/worker.env.nuovo       # solo in produzione
read -rs V && printf 'DATABASE_URL=postgres://app_worker:%s@postgres:5432/app\n' "${V#*: }" >> /srv/app/env/worker.env.nuovo && unset V    # APP_WORKER_PASSWORD
read -rs V && printf 'DATABASE_JOBS_URL=postgres://app_jobs:%s@postgres:5432/app\n' "${V#*: }" >> /srv/app/env/worker.env.nuovo && unset V  # APP_JOBS_PASSWORD
read -rs V && printf 'JOB_PAYLOAD_KEY=%s\n' "${V#JOB_PAYLOAD_KEY=}" >> /srv/app/env/worker.env.nuovo && unset V        # JOB_PAYLOAD_KEY, dalla nota del punto 1
read -rs V && printf 'SHOP_SECRETS_KEY=%s\n' "${V#SHOP_SECRETS_KEY=}" >> /srv/app/env/worker.env.nuovo && unset V        # SHOP_SECRETS_KEY, dalla nota del punto 1
read -rs V && printf 'STRIPE_SECRET_KEY=%s\n' "$V" >> /srv/app/env/worker.env.nuovo && unset V          # la chiave sk_test_ della sandbox di questo server; in produzione fino alle chiavi reali
grep '^SDI_' /srv/app/env/app.env >> /srv/app/env/worker.env.nuovo     # le tre righe SDI_ di app.env, scritto prima (BIL-T11)
printf 'S3_ENDPOINT=https://fsn1.your-objectstorage.com\nS3_REGION=fsn1\nS3_BUCKET=foondaco-file-test\n' >> /srv/app/env/worker.env.nuovo    # solo sul server di test
printf 'S3_ENDPOINT=https://fsn1.your-objectstorage.com\nS3_REGION=fsn1\nS3_BUCKET=foondaco-file\n' >> /srv/app/env/worker.env.nuovo         # solo in produzione
read -rs V && printf 'S3_ACCESS_KEY_ID=%s\n' "${V#*: }" >> /srv/app/env/worker.env.nuovo && unset V           # Access key della chiave S3 dei file
read -rs V && printf 'S3_SECRET_ACCESS_KEY=%s\n' "${V#*: }" >> /srv/app/env/worker.env.nuovo && unset V       # Secret key della stessa voce
read -rs V && printf 'EMAIL_API_KEY=%s\n' "$V" >> /srv/app/env/worker.env.nuovo && unset V              # la chiave di Brevo di questo server (D4)
printf 'EMAIL_FROM=noreply@foondaco.it\nEMAIL_PROVIDER=brevo\n' >> /srv/app/env/worker.env.nuovo      # solo sul server di test
printf 'EMAIL_FROM=noreply@foondaco.com\nEMAIL_PROVIDER=brevo\n' >> /srv/app/env/worker.env.nuovo     # solo in produzione
grep '^SENTRY_DSN=' /srv/app/env/app.env >> /srv/app/env/worker.env.nuovo     # il DSN di app.env (OPS-T04)
read -r E && printf 'ADMIN_ALERT_EMAIL=%s\n' "$E" >> /srv/app/env/worker.env.nuovo && unset E
stat -c '%U %a %n' /srv/app/env/worker.env.nuovo                  # deploy 600
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/worker.env.nuovo      # 21: una riga per nome dell'esempio
grep -oE '^[A-Z][A-Z0-9_]*=' /srv/app/env/worker.env.nuovo | sort | uniq -c   # 21 nomi, ciascuno con 1 davanti: mostra solo i nomi
grep -cvE '^[A-Z][A-Z0-9_]*=' /srv/app/env/worker.env.nuovo                   # 0: nessuna riga senza nome
grep '^SDI_' /srv/app/env/worker.env.nuovo | cmp -s - <(grep '^SDI_' /srv/app/env/app.env) || echo 'righe SDI diverse nei due file'
grep '^SENTRY_DSN=' /srv/app/env/worker.env.nuovo | cmp -s - <(grep '^SENTRY_DSN=' /srv/app/env/app.env) || echo 'DSN diverso nei due file'
grep -qxE 'SENTRY_DSN=https://[A-Za-z0-9]+@o[0-9]+\.ingest\.de\.sentry\.io/[0-9]+' /srv/app/env/worker.env.nuovo || echo 'forma del DSN sbagliata'
grep -qxE 'SDI_API_KEY=[A-Za-z0-9._~-]{16,}' /srv/app/env/worker.env.nuovo || echo 'forma del token sbagliata'
test ! -e /srv/app/env/app.env.nuovo && test "$(grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/worker.env.nuovo)" = 21 && grep -qxE 'SENTRY_DSN=https://[A-Za-z0-9]+@o[0-9]+\.ingest\.de\.sentry\.io/[0-9]+' /srv/app/env/worker.env.nuovo && grep -qxE 'SDI_API_KEY=[A-Za-z0-9._~-]{16,}' /srv/app/env/worker.env.nuovo && grep '^SDI_' /srv/app/env/worker.env.nuovo | cmp -s - <(grep '^SDI_' /srv/app/env/app.env) && grep '^SENTRY_DSN=' /srv/app/env/worker.env.nuovo | cmp -s - <(grep '^SENTRY_DSN=' /srv/app/env/app.env) && mv /srv/app/env/worker.env.nuovo /srv/app/env/worker.env && echo 'worker.env: fatto'     # il mv solo con app.env già spostato, il conteggio, le forme e le righe uguali
```

**`migrate.env` (E10)**: nessuna riga del punto 1; è l'unico file con l'indirizzo del proprietario, `app_owner`.

```bash
printf 'NODE_ENV=production\nAPP_ENV=test\nPUBLIC_BASE_DOMAIN=foondaco.it\n' > /srv/app/env/migrate.env.nuovo        # solo sul server di test
printf 'NODE_ENV=production\nAPP_ENV=prod\nPUBLIC_BASE_DOMAIN=foondaco.com\n' > /srv/app/env/migrate.env.nuovo       # solo in produzione
read -rs V && printf 'DATABASE_OWNER_URL=postgres://app_owner:%s@postgres:5432/app\n' "${V#*: }" >> /srv/app/env/migrate.env.nuovo && unset V          # APP_OWNER_PASSWORD
read -rs V && printf 'DATABASE_JOBS_URL=postgres://app_jobs:%s@postgres:5432/app\n' "${V#*: }" >> /srv/app/env/migrate.env.nuovo && unset V           # APP_JOBS_PASSWORD
read -rs V && printf 'ISOLATION_APP_DATABASE_URL=postgres://app_user:%s@postgres:5432/app\n' "${V#*: }" >> /srv/app/env/migrate.env.nuovo && unset V  # APP_USER_PASSWORD
read -rs V && printf 'STRIPE_SECRET_KEY=%s\n' "$V" >> /srv/app/env/migrate.env.nuovo && unset V          # la chiave sk_test_ della sandbox di questo server
printf '%s\n' 'STRIPE_TEST_CLOCK_SETUP="" # facoltativa' >> /srv/app/env/migrate.env.nuovo
printf 'S3_ENDPOINT=https://fsn1.your-objectstorage.com\nS3_REGION=fsn1\nS3_BUCKET=foondaco-file-test\n' >> /srv/app/env/migrate.env.nuovo    # solo sul server di test
printf 'S3_ENDPOINT=https://fsn1.your-objectstorage.com\nS3_REGION=fsn1\nS3_BUCKET=foondaco-file\n' >> /srv/app/env/migrate.env.nuovo         # solo in produzione
read -rs V && printf 'S3_ACCESS_KEY_ID=%s\n' "${V#*: }" >> /srv/app/env/migrate.env.nuovo && unset V           # Access key della chiave S3 dei file
read -rs V && printf 'S3_SECRET_ACCESS_KEY=%s\n' "${V#*: }" >> /srv/app/env/migrate.env.nuovo && unset V       # Secret key della stessa voce
read -r E && printf 'ADMIN_ALERT_EMAIL=%s\n' "$E" >> /srv/app/env/migrate.env.nuovo && unset E
stat -c '%U %a %n' /srv/app/env/migrate.env.nuovo                 # deploy 600
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/migrate.env.nuovo     # 14: una riga per nome dell'esempio
grep -oE '^[A-Z][A-Z0-9_]*=' /srv/app/env/migrate.env.nuovo | sort | uniq -c   # 14 nomi, ciascuno con 1 davanti: mostra solo i nomi
grep -cvE '^[A-Z][A-Z0-9_]*=' /srv/app/env/migrate.env.nuovo                   # 0: nessuna riga senza nome
mv /srv/app/env/migrate.env.nuovo /srv/app/env/migrate.env
exit
```

L'utente detta a Claude le risposte dei quattro controlli, `stat`, il conteggio, l'elenco dei nomi (con quante volte compare ciascuno, mai un valore) e il conteggio delle righe senza nome, poi «fatto»: una risposta per file (E8, E9, E10). In `app.env` e in `worker.env` l'ultima riga del blocco sposta la copia al posto del file solo se il conteggio e le forme sono giusti, e allora scrive `app.env: fatto` o `worker.env: fatto`; quella di `worker.env` vuole anche `app.env` già spostato e le righe copiate uguali a quelle di `app.env`. Se un numero è diverso, o se compare una delle righe dei controlli della forma, in fondo ai due blocchi (`forma del segreto sbagliata`, `forma del DSN sbagliata`, `forma del token sbagliata`, `righe SDI diverse nei due file` o `DSN diverso nei due file`), la riga «fatto» non compare e il file vecchio resta com'era: la copia si riscrive dal primo `printf`, quello con `>`, che la ricomincia da capo. In `migrate.env`, che non ha controlli della forma, il `mv` si lancia solo dopo i controlli giusti. I controlli non stampano mai un valore, e senza errori non stampano niente (le righe della forma); le righe del `mv` stampano solo «fatto». I blocchi hanno il `mv` condizionato dal 22/12/2026 (revisione di OPS-T09), come quelli della sottosezione OPS-T04. Nessun valore in chat né in una schermata. Dopo `app.env` e `worker.env` Claude lancia anche `check-sentry-dsn.sh` (sottosezione OPS-T04, «Il controllo»). Sul server di test le righe `SDI_` sono quelle del fornitore finto fino alla partita IVA; dopo si scrivono come in produzione, con il token del server di test (sottosezione BIL-T11). I due blocchi sono stati corretti il 21/12/2026 (OPS-T09): prima scrivevano i segnaposto dell'avvio iniziale e la facoltativa del portale vuota.

**Al passaggio alle chiavi reali** (09, «Pulizia dopo il collaudo») in produzione cambiano cinque valori: `STRIPE_SECRET_KEY` in `app.env` e `worker.env` (la chiave `sk_live_`; in `migrate.env` resta per sempre la `sk_test_`), `STRIPE_WEBHOOK_SECRET` in `app.env` (il segreto `whsec_` dei webhook reali), `STRIPE_PORTAL_CONFIGURATION_ID` (l'id stampato da `stripe:seed --live`), `SDI_API_URL` (`https://invoice.openapi.com`) e `SDI_API_KEY` (il token di produzione di Openapi), queste due in `app.env` e in `worker.env`. Fino ad allora le righe «in produzione» dei blocchi qui sopra scrivono i valori del sandbox: chi fa il passaggio le aggiorna insieme ai file e alle voci del gestore di password, perché `check-env-app.sh` non distingue un valore del sandbox da uno reale.

#### 5. Controllo dei tre file: `check-env-app.sh` (E11, Claude)

Claude lo lancia attraverso il filtro del token, che al passo 3 vale ancora: lo script prova `migrate.env` con `/srv/app/dc run`, quindi passa dal filtro la sua uscita.

```bash
ssh test 'set -o pipefail; bash /srv/app/infra/scripts/check-env-app.sh 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
```

Lo script legge da sé `app.env`, `worker.env` e `migrate.env`, e di `postgres.env` e `caddy.env` solo le righe che servono; non li esegue e non stampa mai un valore. Controlla, fra l'altro, i nomi uguali a quelli dell'esempio (anche `DATABASE_JOBS_URL` e `ISOLATION_APP_DATABASE_URL` in `migrate.env`, la prova dei nomi del compito), i valori di quel server, gli indirizzi del database con il ruolo giusto e la password di `postgres.env`, la forma delle chiavi e i valori che devono essere uguali nei tre file; delle chiavi S3 dei file solo la forma, perché nessun codice le usa fino a BIL-T09. Alla fine prova `migrate.env` con lo schema del CLI, in un container usa e getta. Le regole sono nel commento in testa allo script e in 01, note del piano di FON-T07b.

Riuscito: la riga finale `riuscito: app.env, worker.env e migrate.env controllati; migrate.env supera lo schema del CLI`, codice 0, nessun valore nell'uscita.

Altrimenti codice 1, con una riga per problema, nella forma `fallito: <file> <NOME>: <motivo>`, `fallito: <file>: <motivo>` o `fallito: <file> riga <n>: <motivo>`, oppure una delle due righe della prova del CLI, `fallito: migrate.env: il CLI la rifiuta (codice 1: ambiente non valido)` e `fallito: migrate.env: docker compose o il CLI terminato con codice <n>`; in fondo `fallito: <n> problemi` (`fallito: 1 problema` se è uno solo). Le righe non contengono valori: Claude le riporta all'utente, che corregge il file come dice la tabella, come `deploy` e con `umask 077`, sempre in una copia `.nuovo` e poi con `mv`. Poi Claude rilancia lo script.

| Riga | Che cosa fa l'utente |
|---|---|
| `fallito: <file>: permessi <n>, attesi 600` | con `umask 077`, `cp /srv/app/env/<file> /srv/app/env/<file>.nuovo`, poi `stat -c '%U %a %n' /srv/app/env/<file>.nuovo` (`deploy 600`) e il `mv`: la copia nasce con i permessi 600, e il contenuto non cambia |
| `fallito: <file> <NOME>: …` (`manca`, `vuota`, `ripetuta`, `contiene CAMBIA`, `segnaposto non ammesso`, `non è …`, `ha meno di 32 caratteri`, `stessa chiave di JOB_PAYLOAD_KEY` e le altre) | riscrive la riga di quel nome («Una riga riscritta», qui sotto), con il valore della sua voce o della sua nota |
| `fallito: <file> <NOME>: diversa da <altro file>` | riscrive la riga di quel nome in tutti e due i file: quale dei due sia sbagliato, lo script non lo sa |
| `fallito: <file> S3_ACCESS_KEY_ID: uguale a PGBACKREST_REPO1_S3_KEY di postgres.env` | in quel file c'è la chiave dei backup: riscrive `S3_ACCESS_KEY_ID` e `S3_SECRET_ACCESS_KEY` con la chiave S3 dei file |
| `fallito: <file> <NOME>: non è nell'esempio` | toglie le righe di quel nome, senza riscriverle |
| `fallito: <file>: manca o non è un file normale`, `fallito: <file>: proprietario <utente>, atteso deploy`, `fallito: <file>: contiene un byte nullo`, `fallito: <file> riga <n>: formato non ammesso` | riscrive il file intero, con il suo blocco del punto 4. Una riga `riga <n>` non dice il nome, e quella riga non si guarda: potrebbe contenere un valore |
| `fallito: migrate.env: il CLI la rifiuta …` o `fallito: migrate.env: docker compose o il CLI terminato con codice <n>`, insieme ad altre righe di `migrate.env` | corregge prima le altre righe di `migrate.env` |

Con molti problemi nello stesso file l'utente può sempre riscrivere il file intero. Molte righe `manca` per lo stesso file vogliono dire, di solito, che il `mv` non c'è stato: l'utente, come `deploy`, guarda con `ls -l /srv/app/env/` se la copia `.nuovo` c'è ancora, e se c'è ne rifà i due controlli (`stat` e il conteggio delle righe) e il `mv`.

**Una riga riscritta.** Al posto di `NOME` il nome della riga di `fallito`, al posto di `app.env` il suo file:

```bash
umask 077
set +o history
unset HISTFILE
grep -v '^NOME=' /srv/app/env/app.env > /srv/app/env/app.env.nuovo
```

poi il comando di quella variabile, preso dal blocco del file al punto 4, che aggiunge la riga in fondo alla copia; poi:

```bash
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo         # 23 per app.env, 21 per worker.env, 14 per migrate.env
mv /srv/app/env/app.env.nuovo /srv/app/env/app.env
```

`grep -v` copia tutte le righe tranne quelle di quel nome, senza mostrarle. Per due nomi insieme: `grep -vE '^(S3_ACCESS_KEY_ID|S3_SECRET_ACCESS_KEY)='`. Una riga senza segreti si riscrive con un `printf` della sola riga e `>>`, per esempio `printf 'S3_BUCKET=foondaco-file-test\n' >> /srv/app/env/app.env.nuovo`: i `printf` del blocco che scrivono più righe ripeterebbero le altre, e quelli con `>` cancellerebbero la copia. Per alcune righe c'è una sottosezione apposta, con il controllo della forma, e si usa quella: `STRIPE_PORTAL_CONFIGURATION_ID` (BIL-T01), `STRIPE_WEBHOOK_SECRET` (BIL-T02, poi il riavvio di `app` che dice), le righe `SDI_` (BIL-T11) e `SENTRY_DSN` (OPS-T04); le ultime due scrivono insieme `app.env` e `worker.env`.

Fanno eccezione, e lì ci si ferma (Claude annota l'esito, e il passo successivo si decide con l'utente):
- `fallito: deploy-env: …`, che esce da sola, senza il conteggio: `/srv/app/deploy-env` non è quello di DOM-T02;
- `fallito: infra/env.example/…`: dipende dalla copia di `infra/` (E1), non da un file dell'utente;
- le righe su `postgres.env` e `caddy.env`, file di OPS-T01a e di DOM-T02, che si correggono con la procedura del loro compito, decisa con l'utente. Vale anche per una riga che confronta con quei file (`… di postgres.env`, `… di caddy.env`) e resta dopo che l'utente ha riscritto il valore di questa sezione: allora è sbagliato l'altro file;
- una riga del CLI che resta anche con i file corretti.

#### 6. Controllo della chiave di Brevo: `check-brevo-api.sh` (E12, E14, Claude)

```bash
ssh test 'set -o pipefail; bash /srv/app/infra/scripts/check-brevo-api.sh 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
```

Dal container del worker (`/srv/app/dc run --rm --no-deps -T worker node -e …`, per questo attraverso il filtro), cioè dall'IPv4 del server, lo script fa una sola richiesta all'API di Brevo con la chiave di `worker.env`: `POST https://api.brevo.com/v3/smtp/email` con il corpo `{}`. Senza destinatario, mittente, oggetto e contenuto nessuna email può partire. Stampa una sola riga, mai la chiave né la risposta di Brevo. Come le risposte di Brevo distinguono i casi, con le fonti: 01, note del piano di FON-T07b, [VERIFICA] di `check-brevo-api.sh`.

**Prova di controllo (E12), solo sul server di test, una volta**, dopo E11 e prima di E13, mentre gli indirizzi del server di test non sono in «Authorised IPs» (punto 3). Brevo non documenta che chiave, IP e permesso si controllino prima del corpo: se fosse il contrario, ogni risposta sarebbe 400 e lo script direbbe «riuscito» anche con l'IP non autorizzato. Atteso esattamente, con codice 1:

`fallito: Brevo rifiuta l'IP di questo server (401): aggiungere l'IPv4 e l'IPv6 del server in «Security» → «Authorised IPs»`

In FON-T10 il permesso mancante (403) è arrivato prima dell'IP sconosciuto (401): da un IP non autorizzato, questa riga prova anche che la chiave ha il permesso di inviare. Brevo può scrivere al titolare dell'account per l'IP sconosciuto: l'utente non lo autorizza da quell'email, perché gli indirizzi si aggiungono dal pannello, in E13.
- Con `riuscito: …`, prima l'utente manda una schermata nuova di «Authorised IPs», con gli indirizzi che non sono dei server coperti come in D5 (punto 3). Se il blocco degli IP sconosciuti è attivo e gli indirizzi del server di test non ci sono, lo script non vale (l'ipotesi del [VERIFICA] è falsa) e ci si ferma. Altrimenti si rimette D5 com'era e si rilancia E12.
- Con un'altra riga `fallito` si fa come dice E14 per quella riga (tabella qui sotto), poi si rilancia E12.
- Se `fallito: Brevo non riconosce la chiave …` resta anche dopo che l'utente ha ricopiato la chiave una volta, ci si ferma: qui l'IP non è autorizzato apposta, e quel 401 potrebbe essere il rifiuto dell'IP con parole diverse.

Poi l'utente aggiunge gli indirizzi del server di test (E13, punto 3).

**Controllo (E14)**: sul server di test dopo E13, in produzione subito dopo E11. Atteso, con codice 0:

`riuscito: Brevo accetta la chiave di worker.env da questo server (IP autorizzato, permesso delle email transazionali)`

Brevo accetta la chiave di `worker.env` dall'IPv4 del server, e nessuna email parte. Le altre righe, con codice 1:

| Riga | Chi agisce, e come |
|---|---|
| `fallito: Brevo non riconosce la chiave EMAIL_API_KEY di worker.env (401): ricopiarla intera, oppure crearne una nuova per questo server` | l'utente ricopia la chiave in `worker.env` (E9, con «Una riga riscritta» del punto 5), oppure ne crea una nuova (D4, punto 3) |
| `fallito: Brevo rifiuta l'IP di questo server (401): …` | l'utente controlla in «Authorised IPs» che ci siano i due indirizzi di quel server: quelli del server di test aggiunti in E13, quelli della produzione in D5. Non toglie quelli dell'altro server |
| `fallito: la chiave EMAIL_API_KEY di worker.env non può inviare (403): …` | l'utente rifà D4, con il livello che permette l'invio, e scrive la chiave nuova in `worker.env` |
| `fallito: EMAIL_API_KEY manca in worker.env o è un segnaposto: …` | l'utente corregge `worker.env` (E9) |
| `fallito: Brevo non raggiungibile dal container del worker (…)`, `fallito: risposta inattesa di Brevo, codice <NNN>`, `fallito: risposta non riconosciuta`, `fallito: docker compose terminato con codice <n>` | ci si ferma |

Dopo una correzione di `worker.env` Claude rilancia E11, poi E14.

#### 7. Il token del webhook, in produzione (E15, H1, utente)

Solo in produzione: il token che l'utente scriverà nel webhook di Brevo («Primo avvio completo (FON-T07b)», H2) deve essere quello del server. Lo si controlla senza stamparlo, come `CF_API_TOKEN` dopo un «Roll» (sottosezione DOM-T02, punto 2): dal tuo terminale, `ssh -t prod-admin sudo -iu deploy`, poi, un comando alla volta:

```bash
hostname                      # srv1874119
whoami                        # deploy
set +o history                # come al punto 4: le cifre non restano nella cronologia
unset HISTFILE
grep -c '^EMAIL_WEBHOOK_TOKEN=.*<ultime quattro cifre>$' /srv/app/env/app.env
exit
```

Al posto di `<ultime quattro cifre>` scrivi gli ultimi quattro caratteri di `EMAIL_WEBHOOK_TOKEN` della nota `app.env e worker.env · prod`. Atteso `1`: il token del gestore di password è quello del server. Detta a Claude solo il numero, mai le cifre. Con `0` ci si ferma, prima del webhook.

Si fa due volte: al passo 3 (E15) e subito prima di registrare il webhook (H1).

#### 8. `ADMIN_ALERT_EMAIL` ed Email Routing (E16, utente)

Su ciascun server, dopo i tre file. In Cloudflare, Email Routing della zona `foondaco.com` («DNS ed email», punto 4): la destinazione di `dmarc@foondaco.com` deve essere la casella di `ADMIN_ALERT_EMAIL` scritta nei tre file. Rispondi a Claude «coincide». Nessuna schermata: la pagina mostra la tua casella. Altrimenti si segue «DNS ed email», punto 4: si aggiunge la destinazione nuova, la si verifica, ci si sposta `dmarc@foondaco.com`, poi si rifà la prova del punto 8.2.

#### 9. Copia fuori linea (E17, utente)

Su ciascun server, per ultimo: nel gestore di password e nella copia sigillata (OPS-009) ci sono i valori nuovi dei tre file di quel server. Cioè la nota del punto 1 e la chiave di Brevo del punto 3, e in tutti e due un appunto su quali voci usano i tre file: la chiave `sk_test_` della sua sandbox, la chiave S3 dei file (`file-test` o `file-prod`), le password della nota `postgres.env · …` e l'indirizzo di `ADMIN_ALERT_EMAIL`. Rispondi a Claude «fatto», e Claude annota qui la data.

Copia fuori linea di `app.env`, `worker.env` e `migrate.env`, nelle note `app.env e worker.env · test` e `app.env e worker.env · prod`, nelle voci delle chiavi e nella copia sigillata:
- server di test: 27/11/2026; aggiornata il 19/12/2026 (OPS-T04): `HEALTH_TOKEN` nuovo, nella nota e nella copia sigillata, e l'appunto sul DSN di Sentry;
- produzione: 27/11/2026; aggiornata il 19/12/2026 (OPS-T04, per BIL-T11): l'appunto sul token Openapi di produzione nella nota, e il token con la sua scadenza nella copia sigillata; il 21/12/2026 (OPS-T04, D1): l'appunto sul DSN di Sentry nella nota.

### BIL-T01

`STRIPE_PORTAL_CONFIGURATION_ID` in `app.env`: l'id della configurazione del portale clienti, la riga `STRIPE_PORTAL_CONFIGURATION_ID=bpc_…` che stampa `stripe:seed` («Dashboard Stripe», BIL-T01, punto 3). Non è un segreto. Ogni ambiente ha il suo: il server di test, la produzione con le chiavi di test e, dopo `stripe:seed --live`, la produzione con le chiavi reali (09). Le sigle R1, R2, … sono le righe di `docs/verifiche/bil-t01.md`; gli esiti vanno in `docs/verifiche/bil-t01-esito.md`.

**La riga (R2 sul server di test, R6 in produzione, utente).** Come `deploy`: `ssh -t test-admin sudo -iu deploy` (in produzione `prod-admin`), poi, un comando alla volta, con al posto di `bpc_…` l'id che Claude ti scrive, quello della riga stampata da `stripe:seed` su quel server (R1 o R5):

```bash
hostname                      # srv2155002 per il test, srv1874119 per la produzione
whoami                        # deploy
umask 077
grep -v '^STRIPE_PORTAL_CONFIGURATION_ID=' /srv/app/env/app.env > /srv/app/env/app.env.nuovo
printf 'STRIPE_PORTAL_CONFIGURATION_ID=%s\n' 'bpc_…' >> /srv/app/env/app.env.nuovo
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo         # 23 (20 prima di BIL-T11): una riga per nome dell'esempio
mv /srv/app/env/app.env.nuovo /srv/app/env/app.env
```

`grep -v` copia tutte le righe tranne quella del portale (la facoltativa vuota, `STRIPE_PORTAL_CONFIGURATION_ID="" # facoltativa`, oppure l'id di prima), senza mostrarle; il `printf` aggiunge in fondo quella con l'id. Il valore non è un segreto: niente `read -s` e niente cronologia da spegnere. Se il conteggio non è 23 (20 prima di BIL-T11) non fare il `mv`: ricomincia dal `grep -v`, che riscrive la copia da capo.

**Il controllo della forma.** Subito dopo, nella stessa shell:

```bash
stat -c '%U %a' /srv/app/env/app.env | grep -vx 'deploy 600'
grep -c '^STRIPE_PORTAL_CONFIGURATION_ID=' /srv/app/env/app.env | grep -vx 1
grep '^STRIPE_PORTAL_CONFIGURATION_ID=' /srv/app/env/app.env | grep -vxE 'STRIPE_PORTAL_CONFIGURATION_ID=bpc_[A-Za-z0-9]+'
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env | grep -vx 23
echo 'fine del controllo'
exit
```

Atteso: nessuna riga prima di `fine del controllo`. Le altre righe di `app.env` non compaiono mai. Detta a Claude quello che compare prima di `fine del controllo`, oppure «nessuna riga»:

| Riga prima di `fine del controllo` | Che cosa vuol dire, e che cosa fai |
|---|---|
| proprietario e permessi diversi da `deploy 600` | la copia è nata senza `umask 077`: rifai i comandi della riga dall'inizio |
| un numero diverso da `1` | la riga manca (`0`) o è ripetuta: rifai i comandi della riga |
| la riga `STRIPE_PORTAL_CONFIGURATION_ID=…` | l'id non ha la forma `bpc_` seguito da lettere e cifre (apici, spazi, un pezzo mancante): rifai i comandi della riga, con l'id ricopiato dal messaggio di Claude |
| un numero diverso da `23` (`20` prima di BIL-T11) | il file ha perso o guadagnato righe: fermati e dillo a Claude |

`check-env-app.sh` accetta la facoltativa compilata («Una riga riscritta» non serve). Il valore lo legge solo il portale clienti, che arriva con BIL-T06: `app` lo riceve quando il suo container viene ricreato, cioè al primo rilascio con un'immagine nuova, e non serve riavviarla adesso.

Id delle configurazioni del portale (non sono segreti), uno per sandbox:
- `sviluppo-yoo` (in `.env.app` di yoo): `bpc_1Uih9hAr21duWj6262dO9Okf`, 03/12/2026;
- server di test, sandbox `server-test`: `bpc_1UirtaPSPPQPeftnBV1sZbsQ`, 04/12/2026 (R1, R2);
- produzione, sandbox `server-prod`: `bpc_1UiscIAEUZRXDGkzek1WWPNE`, 04/12/2026 (R5, R6).

Gli id dei due server stanno anche nel blocco di `app.env` di FON-T07b (punto 4), che li riscrive con il file intero (OPS-T09, 21/12/2026). Dopo `stripe:seed --live` l'id della produzione cambia: va cambiato qui e in quel blocco.

### BIL-T02

`STRIPE_WEBHOOK_SECRET` in `app.env`: il segreto di firma (`whsec_…`) della destinazione dei webhook che l'utente crea nella sandbox di quel server («Dashboard Stripe», BIL-T02). Prende il posto del segnaposto `placeholder-stripe-webhook` dell'avvio iniziale (E8). È un segreto: non passa in chat, nelle schermate né in git; si copia dal Dashboard nel gestore di password, nella voce della sandbox del server, e da lì nel file. Lo legge solo `app` (01 §Variabili d'ambiente), che va ricreata perché lo veda. Le sigle R1, R2, … sono le righe di `docs/verifiche/bil-t02.md`; gli esiti vanno in `docs/verifiche/bil-t02-esito.md`.

**La riga (R4 sul server di test, R11 in produzione, utente).** Come `deploy`: `ssh -t test-admin sudo -iu deploy` (in produzione `prod-admin`), poi, un comando alla volta:

```bash
hostname                      # srv2155002 per il test, srv1874119 per la produzione
whoami                        # deploy
umask 077
set +o history
unset HISTFILE
grep -v '^STRIPE_WEBHOOK_SECRET=' /srv/app/env/app.env > /srv/app/env/app.env.nuovo
read -rs V && printf 'STRIPE_WEBHOOK_SECRET=%s\n' "${V#STRIPE_WEBHOOK_SECRET=}" >> /srv/app/env/app.env.nuovo && unset V        # il segreto whsec_ della destinazione
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo         # 23 (20 prima di BIL-T11): una riga per nome dell'esempio
mv /srv/app/env/app.env.nuovo /srv/app/env/app.env
```

`grep -v` copia tutte le righe tranne quella del segnaposto, senza mostrarle. Dopo il `read -rs V` il terminale aspetta: incolli il segreto copiato dal gestore di password (non si vede) e premi Invio; va bene anche la riga intera `STRIPE_WEBHOOK_SECRET=whsec_…`, perché `${V#STRIPE_WEBHOOK_SECRET=}` toglie il nome. Se il conteggio non è 20 non fare il `mv`: ricomincia dal `grep -v`, che riscrive la copia da capo.

**Il controllo della forma.** Subito dopo, nella stessa shell. Nessun comando stampa il segreto: le righe sbagliate dicono solo che cosa non va.

```bash
stat -c '%U %a' /srv/app/env/app.env | grep -vx 'deploy 600'
grep -c '^STRIPE_WEBHOOK_SECRET=' /srv/app/env/app.env | grep -vx 1
grep -qxE 'STRIPE_WEBHOOK_SECRET=whsec_[A-Za-z0-9]+' /srv/app/env/app.env || echo 'forma del segreto sbagliata'
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env | grep -vx 23
echo 'fine del controllo'
exit
```

Atteso: nessuna riga prima di `fine del controllo`. Detta a Claude quello che compare prima di `fine del controllo`, oppure «nessuna riga»:

| Riga prima di `fine del controllo` | Che cosa vuol dire, e che cosa fai |
|---|---|
| proprietario e permessi diversi da `deploy 600` | la copia è nata senza `umask 077`: rifai i comandi della riga dall'inizio |
| un numero diverso da `1` | la riga manca (`0`) o è ripetuta: rifai i comandi della riga |
| `forma del segreto sbagliata` | il valore non è `whsec_` seguito da lettere e cifre (spazi, apici, un pezzo mancante, il segnaposto rimasto): rifai i comandi della riga, ricopiando il segreto dal gestore di password |
| un numero diverso da `23` (`20` prima di BIL-T11) | il file ha perso o guadagnato righe: fermati e dillo a Claude |

**Il riavvio di `app`.** La sessione aperta con `ssh -t test-admin sudo -iu deploy` l'`exit` del controllo la chiude del tutto («Connection to … closed.»): sei di nuovo sul tuo computer. Rientra con il tuo utente amministrativo, `ssh -t test-admin` (in produzione `ssh -t prod-admin`), e da lì, un comando alla volta; `cd /` serve perché dalla tua cartella personale `dc` si ferma con «stat .: permission denied», dato che `deploy` non legge quella cartella (prove di BIL-T02, R4 e R11; correzione di BIL-T06):

```bash
cd /
sudo -u deploy /srv/app/dc up -d --force-recreate app
sudo -u deploy /srv/app/dc ps app            # app «Up» da pochi secondi: il container è nuovo
exit
```

`dc` aspetta, fino a 600 secondi, se in quel momento c'è un rilascio o un backup. Dopo il riavvio `https://foondaco.it/api/health` (in produzione `https://foondaco.com/api/health`) risponde come prima, con lo stesso SHA. Poi l'evento di prova di «Dashboard Stripe», BIL-T02 (R5, R12).

Se un giorno il segreto va cambiato, si rifà questa sottosezione con il segreto nuovo: finché `app` non è ricreata, controlla le firme con il segreto vecchio.

### BIL-T11

Le variabili del fornitore SDI, Openapi (05 §Fattura elettronica; note del piano di BIL-T11, decisioni 1 e 16), in `app.env` e in `worker.env` di ciascun server, con gli stessi valori nei due file:

| Nome | Valore |
|---|---|
| `SDI_PROVIDER` | `openapi` |
| `SDI_API_URL` | `https://test.invoice.openapi.com`, il sandbox, su tutti e due i server fino al passaggio alle chiavi reali (09); poi, solo in produzione, `https://invoice.openapi.com` |
| `SDI_API_KEY` | il token di Openapi del sandbox (poi quello di produzione), creato nella console («Dashboard Stripe», BIL-T11). È un segreto: non passa in chat, nelle schermate né in git; si copia dal gestore di password |

Da BIL-T11 `app.env` ha 23 righe, le 20 di prima più le tre `SDI_`; `worker.env` resta a 21, perché le tre righe prendono il posto dei segnaposto `placeholder-sdi…` dell'avvio iniziale (E8).

**Fino alla partita IVA (gennaio 2027), il server di test usa il fornitore finto.** Openapi non accetta un'azienda con la partita IVA provvisoria di soli zeri di `src/config/platform.ts` (già registrata da un altro utente; `docs/verifiche/bil-t11-esito.md`), quindi i server non possono emettere nel sandbox prima della partita IVA vera. Scelta dell'utente del 17/12/2026: sul server di test (`APP_ENV=test`, dove `fake` è ammesso) le tre righe sono `SDI_PROVIDER=fake`, `SDI_API_KEY=placeholder-sdi-key` e `SDI_API_URL=placeholder-sdi-url`, senza token. Si scrivono con i comandi qui sotto, mettendo nel `printf` queste tre righe al posto delle due e saltando il `read -rs V`; nel controllo della forma `grep -qx 'SDI_PROVIDER=fake'` prende il posto delle tre righe su `SDI_PROVIDER`, `SDI_API_URL` e il token. In produzione (`APP_ENV=prod`, dove `fake` non è ammesso) le righe sono quelle della tabella, con il sandbox: prima del collaudo lì non arrivano pagamenti, e un'emissione fallita finirebbe in `error` e nell'avviso delle 8:00. A gennaio, con la partita IVA in `src/config/platform.ts` e la configurazione dell'azienda presso Openapi rifatta con quella («Dashboard Stripe», BIL-T11, punto 2), il server di test passa alle righe della tabella.

**Quando: prima dell'unione della pull request di BIL-T11, su tutti e due i server.** L'immagine di BIL-T11 vuole `SDI_PROVIDER` anche in `app.env`, per il download delle fatture: senza, il rilascio si ferma prima dello scambio (`deploy.sh`, punto 5, uscita 3) e resta la versione di prima. Con i segnaposto in `worker.env` il worker parte, ma ogni emissione fallisce con `not_configured`. L'immagine di prima ignora le righe in più, quindi scriverle prima non cambia nulla finché il rilascio non arriva.

**Le righe (utente).** Come `deploy`: `ssh -t test-admin sudo -iu deploy` (in produzione `prod-admin`), poi, un comando alla volta:

```bash
hostname                      # srv2155002 per il test, srv1874119 per la produzione
whoami                        # deploy
umask 077
set +o history
unset HISTFILE
grep -v '^SDI_' /srv/app/env/app.env > /srv/app/env/app.env.nuovo
printf 'SDI_PROVIDER=openapi\nSDI_API_URL=https://test.invoice.openapi.com\n' >> /srv/app/env/app.env.nuovo
read -rs V && printf 'SDI_API_KEY=%s\n' "${V#SDI_API_KEY=}" >> /srv/app/env/app.env.nuovo && unset V        # il token di Openapi
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo         # 23
mv /srv/app/env/app.env.nuovo /srv/app/env/app.env
grep -v '^SDI_' /srv/app/env/worker.env > /srv/app/env/worker.env.nuovo
grep '^SDI_' /srv/app/env/app.env >> /srv/app/env/worker.env.nuovo
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/worker.env.nuovo      # 21
mv /srv/app/env/worker.env.nuovo /srv/app/env/worker.env
```

`grep -v` copia tutte le righe tranne quelle `SDI_`, senza mostrarle; in `worker.env` le tre righe nuove si copiano da `app.env`, così il token si incolla una volta sola. Dopo il `read -rs V` il terminale aspetta: incolli il token (non si vede) e premi Invio; va bene anche la riga intera `SDI_API_KEY=…`. Se un conteggio non torna, non fare il `mv` che segue: cancella il file `.nuovo` con `rm` e rifai dall'inizio.

**Il controllo della forma.** Subito dopo, nella stessa shell. Nessun comando stampa il token.

```bash
stat -c '%U %a' /srv/app/env/app.env /srv/app/env/worker.env | grep -vx 'deploy 600'
grep -c '^SDI_' /srv/app/env/app.env | grep -vx 3
grep -c '^SDI_' /srv/app/env/worker.env | grep -vx 3
grep -qx 'SDI_PROVIDER=openapi' /srv/app/env/app.env || echo 'SDI_PROVIDER sbagliata'
grep -qx 'SDI_API_URL=https://test.invoice.openapi.com' /srv/app/env/app.env || echo 'SDI_API_URL sbagliata'
grep -qxE 'SDI_API_KEY=[A-Za-z0-9._~-]{16,}' /srv/app/env/app.env || echo 'forma del token sbagliata'
grep '^SDI_' /srv/app/env/app.env | cmp -s - <(grep '^SDI_' /srv/app/env/worker.env) || echo 'righe SDI diverse nei due file'
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env | grep -vx 23
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/worker.env | grep -vx 21
echo 'fine del controllo'
exit
```

Atteso: nessuna riga prima di `fine del controllo`. Detta a Claude quello che compare prima di `fine del controllo`, oppure «nessuna riga»:

| Riga prima di `fine del controllo` | Che cosa vuol dire, e che cosa fai |
|---|---|
| proprietario e permessi diversi da `deploy 600` | la copia è nata senza `umask 077`: rifai i comandi dall'inizio |
| un numero diverso da `3` | una riga `SDI_` manca o è ripetuta: rifai i comandi dall'inizio |
| `SDI_PROVIDER sbagliata` o `SDI_API_URL sbagliata` | un errore di battitura nel `printf`: rifai i comandi dall'inizio |
| `forma del token sbagliata` | il token non è fatto di almeno 16 lettere, cifre o `._~-` (spazi, apici, un pezzo mancante): rifai i comandi, ricopiando il token dal gestore di password. Se il token di Openapi ha davvero un'altra forma, dillo a Claude, che corregge questo controllo |
| `righe SDI diverse nei due file` | la copia in `worker.env` non è riuscita: rifai i comandi dall'inizio |
| un numero diverso da `23` o da `21` | un file ha perso o guadagnato righe: fermati e dillo a Claude |

Non serve riavviare nulla: il rilascio dopo l'unione ricrea `app` e `worker` con l'immagine nuova, che legge le righe. In produzione, al passaggio alle chiavi reali, si rifà questa sottosezione con `https://invoice.openapi.com` nel `printf` e nel controllo, e il token di produzione.

**Il rinnovo del token.** Un token di Openapi scade alla data scelta quando lo si crea (al più un anno). Prima della scadenza se ne crea uno nuovo con gli stessi permessi («Dashboard Stripe», BIL-T11, punto 3), si rifà questa sottosezione con il token nuovo e poi, dal tuo utente amministrativo (`ssh -t test-admin`, in produzione `prod-admin`), si ricreano i due container, perché l'immagine non cambia:

```bash
cd /
sudo -u deploy /srv/app/dc up -d --force-recreate app worker
sudo -u deploy /srv/app/dc ps app worker     # tutti e due «Up» da pochi secondi
exit
```

Solo dopo si revoca il token vecchio nella console. La data di scadenza si annota nel gestore di password, accanto al token.

### OPS-T01b

Tre file, **solo sul server di test**, per la copia specchio dei backup di produzione («PostgreSQL e backup», OPS-T01b): la chiave SSH dedicata, `backup-mirror.known_hosts` e `backup-mirror.env`. Li scrive l'utente come `deploy`, ai passi C2–C5 di `docs/verifiche/ops-t01b.md`, dopo l'installazione di `rclone` (C1, «Strumenti sull'host», OPS-T01b). In produzione non c'è nessuno di questi file: c'è solo la riga della chiave pubblica in `authorized_keys` (C6). `deploy.sh` non legge questi file; li legge solo `infra/scripts/mirror-env.sh`, con la grammatica di `check-env-app.sh`: per `backup-mirror.env`, righe `NOME=valore` senza spazi, apici o commenti in coda, permessi 600, i dodici nomi una volta sola, nessun altro nome.

`backup-mirror.env` ha dodici righe:

| Nome | Valore |
|---|---|
| `MIRROR_SRC_ENDPOINT` | `fsn1.your-objectstorage.com` |
| `MIRROR_SRC_BUCKET` | `foondaco-backup` |
| `MIRROR_SRC_REGION` | `fsn1` |
| `MIRROR_SRC_ACCESS_KEY_ID`, `MIRROR_SRC_SECRET_ACCESS_KEY` | Access key e Secret key della voce `Hetzner S3 · lettura-backup-prod · specchio-lettura` (sola lettura sul bucket dei backup di produzione) |
| `MIRROR_DST_ENDPOINT` | `nbg1.your-objectstorage.com` |
| `MIRROR_DST_BUCKET` | `foondaco-specchio` |
| `MIRROR_DST_REGION` | `nbg1` |
| `MIRROR_DST_ACCESS_KEY_ID`, `MIRROR_DST_SECRET_ACCESS_KEY` | Access key e Secret key della voce `Hetzner S3 · specchio · specchio-scrittura` (l'unica chiave di scrittura dello specchio) |
| `MIRROR_RECORD_SSH_HOST` | `91.108.122.251`, l'IPv4 della produzione: lo stesso nome della riga della produzione in «Chiavi degli host» |
| `MIRROR_RECORD_SSH_KEY` | `/srv/app/env/backup-mirror.key`, la chiave privata di C2 |

`ssh -t test-admin sudo -iu deploy`, poi, **un comando alla volta**, i passi qui sotto. Le risposte le detti a Claude, una per comando.

1. **Controllo e preparazione:**
   ```bash
   hostname                      # srv2155002: solo il server di test
   whoami                        # deploy
   umask 077
   set +o history
   ```
2. **C2, la chiave dedicata** (ed25519, senza passphrase: la usa il timer, senza nessuno davanti):
   ```bash
   ssh-keygen -t ed25519 -N '' -C backup-mirror-test -f /srv/app/env/backup-mirror.key
   stat -c '%U %a %n' /srv/app/env/backup-mirror.key        # deploy 600 /srv/app/env/backup-mirror.key
   ssh-keygen -lf /srv/app/env/backup-mirror.key.pub        # 256 SHA256:… backup-mirror-test (ED25519): l'impronta, a Claude
   cat /srv/app/env/backup-mirror.key.pub                   # una riga «ssh-ed25519 AAAA… backup-mirror-test»: a Claude, per C6
   ```
   La chiave pubblica e l'impronta non sono segrete; la chiave privata (`backup-mirror.key`, senza `.pub`) non si mostra mai. Se `ssh-keygen` chiede «Overwrite (y/n)?», la chiave c'è già: rispondi `n` e lo dici a Claude.
3. **C3, `backup-mirror.known_hosts`**, con la riga della produzione di «Chiavi degli host»:
   ```bash
   printf '%s\n' '91.108.122.251 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKjfOtQsGJERxtXqy8zra/KKPHWs/c8EFi+NTHyUDzWo' > /srv/app/env/backup-mirror.known_hosts.nuovo
   mv /srv/app/env/backup-mirror.known_hosts.nuovo /srv/app/env/backup-mirror.known_hosts
   stat -c '%U %a %n' /srv/app/env/backup-mirror.known_hosts                 # deploy 600 …
   ssh-keygen -lF 91.108.122.251 -f /srv/app/env/backup-mirror.known_hosts  # … ED25519 SHA256:i1i1PW6cBBzVEO8cn2KQNSlvCmDCssCr+RFZiMyBpcE
   ```
4. **C4, `backup-mirror.env`**, in una copia. Prima le righe senza segreti dell'origine:
   ```bash
   printf '%s\n' 'MIRROR_SRC_ENDPOINT=fsn1.your-objectstorage.com' 'MIRROR_SRC_BUCKET=foondaco-backup' 'MIRROR_SRC_REGION=fsn1' > /srv/app/env/backup-mirror.env.nuovo
   ```
   Poi le due parti della chiave `specchio-lettura`, una riga alla volta: dopo ogni `read -rs V` il terminale aspetta; incolli la parte dalla voce `Hetzner S3 · lettura-backup-prod · specchio-lettura` (prima la Access key, poi la Secret key) e premi Invio. Il valore non si vede. **Ogni `read` si incolla da solo**: se si incollano due righe insieme, `read` prende la seconda riga (il comando dopo) come valore, e la chiave non entra nel file (è successo nella prima esecuzione, 8/12/2026). Dopo ogni `read` un `grep -c` conferma la riga, senza stamparla: deve rispondere `1`.
   ```bash
   read -rs V && printf 'MIRROR_SRC_ACCESS_KEY_ID=%s\n' "$V" >> /srv/app/env/backup-mirror.env.nuovo; unset V
   grep -cE '^MIRROR_SRC_ACCESS_KEY_ID=[A-Z0-9]{16,}$' /srv/app/env/backup-mirror.env.nuovo                     # 1
   read -rs V && printf 'MIRROR_SRC_SECRET_ACCESS_KEY=%s\n' "$V" >> /srv/app/env/backup-mirror.env.nuovo; unset V
   grep -cE '^MIRROR_SRC_SECRET_ACCESS_KEY=[A-Za-z0-9._~:/?@+=,-]{30,}$' /srv/app/env/backup-mirror.env.nuovo   # 1
   printf '%s\n' 'MIRROR_DST_ENDPOINT=nbg1.your-objectstorage.com' 'MIRROR_DST_BUCKET=foondaco-specchio' 'MIRROR_DST_REGION=nbg1' >> /srv/app/env/backup-mirror.env.nuovo
   ```
   Poi la chiave `specchio-scrittura`, nello stesso modo, dalla voce `Hetzner S3 · specchio · specchio-scrittura`:
   ```bash
   read -rs V && printf 'MIRROR_DST_ACCESS_KEY_ID=%s\n' "$V" >> /srv/app/env/backup-mirror.env.nuovo; unset V
   grep -cE '^MIRROR_DST_ACCESS_KEY_ID=[A-Z0-9]{16,}$' /srv/app/env/backup-mirror.env.nuovo                     # 1
   read -rs V && printf 'MIRROR_DST_SECRET_ACCESS_KEY=%s\n' "$V" >> /srv/app/env/backup-mirror.env.nuovo; unset V
   grep -cE '^MIRROR_DST_SECRET_ACCESS_KEY=[A-Za-z0-9._~:/?@+=,-]{30,}$' /srv/app/env/backup-mirror.env.nuovo   # 1
   printf '%s\n' 'MIRROR_RECORD_SSH_HOST=91.108.122.251' 'MIRROR_RECORD_SSH_KEY=/srv/app/env/backup-mirror.key' >> /srv/app/env/backup-mirror.env.nuovo
   ```
   Se un `grep -c` risponde `0`, si ricomincia dal primo `printf` del passo 4.
5. **Controlli sulla copia.** Rispondono con numeri o con proprietario e permessi, e non stampano i valori:
   ```bash
   stat -c '%U %a %n' /srv/app/env/backup-mirror.env.nuovo                                        # deploy 600 …
   grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/backup-mirror.env.nuovo                            # 12
   grep -cE '^[A-Z][A-Z0-9_]*=[A-Za-z0-9._~:/?@+=,-]+$' /srv/app/env/backup-mirror.env.nuovo     # 12: tutte nella forma ammessa
   grep -c CAMBIA /srv/app/env/backup-mirror.env.nuovo                                            # 0
   grep -cE '^MIRROR_(SRC|DST)_ACCESS_KEY_ID=[A-Z0-9]{16,}$' /srv/app/env/backup-mirror.env.nuovo                # 2
   grep -cE '^MIRROR_(SRC|DST)_SECRET_ACCESS_KEY=[A-Za-z0-9._~:/?@+=,-]{30,}$' /srv/app/env/backup-mirror.env.nuovo   # 2
   cut -d= -f1 /srv/app/env/backup-mirror.env.nuovo | sort | uniq -d | wc -l                      # 0: nessun nome ripetuto
   cut -d= -f2- /srv/app/env/backup-mirror.env.nuovo | sort | uniq -d | wc -l                     # 0: nessun valore ripetuto
   ```
   Se un numero è diverso, si riscrive la copia dal primo `printf` del passo 4, che la ricomincia da capo (`>`).
6. **Il file vero**, poi l'uscita:
   ```bash
   mv /srv/app/env/backup-mirror.env.nuovo /srv/app/env/backup-mirror.env
   stat -c '%U %a %n' /srv/app/env/backup-mirror.env       # deploy 600 /srv/app/env/backup-mirror.env
   exit
   ```
   L'utente risponde a Claude «fatto» (C4). Il file lo controlla da sé `check-mirror-sync.sh` (D6): un errore nomina la variabile o la riga, mai un valore.
7. **C5, copia fuori linea (OPS-009).** Nel gestore di password e nella copia sigillata: una nota `backup-mirror · test` con quali voci usa il file (`specchio-lettura`, `specchio-scrittura`) e la chiave privata dedicata. La chiave privata si legge sul server con `cat /srv/app/env/backup-mirror.key`, solo per copiarla nella nota, poi `clear`; non va mai in chat né in una schermata. L'utente risponde «fatto», e Claude annota qui la data. Fatto il 9/12/2026.

Per cambiare una riga (per esempio dopo la rotazione di una chiave S3) si rifà il file intero dal passo 4, come copia e `mv`: il timer legge sempre un file intero. Se il server di test viene ricreato, si rifanno C1–C6.

### OPS-T04

`SENTRY_DSN` (08 OPS-012 e §Sentry; note del piano di OPS-T04): il DSN del progetto di Sentry («Monitoraggio (OPS-T04)», «Sentry»), in `app.env` e in `worker.env` di ciascun server, con lo stesso valore nei due file e sui due server (l'ambiente, `test` o `prod`, lo dà `APP_ENV`). Nell'avvio iniziale (FON-T07b, 27/11/2026) le due righe avevano il segnaposto `placeholder-sentry-dsn`, con cui Sentry non parte: il DSN vero ha preso il loro posto, e i conteggi sono rimasti 23 e 21. Dal 21/12/2026 i blocchi del punto 4 di FON-T07b scrivono subito il DSN vero (OPS-T09). È un segreto per le regole del progetto: non passa in chat, nelle schermate né in git; si copia dal gestore di password. `HEALTH_TOKEN` c'è già dal FON-T07b, con il valore vero (sottosezione FON-T07b, qui sopra).

**Quando.** Sul server di test prima del rilascio del ramo (C2 di `docs/verifiche/ops-t04.md`); in produzione dopo l'unione e prima del rilascio `v*` (D1). L'immagine di prima non avvia Sentry, ma controlla già la forma di `SENTRY_DSN` all'avvio (`src/config/env.ts`): con un valore sbagliato `app` e `worker` non ripartono alla prossima ricreazione. Al rilascio `v*`, un valore vuoto o con caratteri come `!`, `#` o `$` ferma `deploy.sh` prima dello scambio (passo 5), con il sito acceso; un valore fatto di caratteri ammessi, come l'indirizzo della pagina del progetto, ferma `app` e `worker` anche dopo il ripristino di `deploy.sh`, che rimette l'immagine di prima con gli stessi file di ambiente. Per questo il blocco qui sotto controlla la forma prima del `mv`. Quella di OPS-T04 lo legge all'avvio, quindi non serve riavviare nulla: il rilascio ricrea `app` e `worker` (terza revisione di OPS-T04, 20/12/2026).

**Le righe (utente).** Come `deploy`: `ssh -t test-admin sudo -iu deploy` (in produzione `prod-admin`), poi, un comando alla volta:

```bash
hostname                      # srv2155002 per il test, srv1874119 per la produzione
whoami                        # deploy
umask 077
set +o history
unset HISTFILE
grep -v '^SENTRY_DSN=' /srv/app/env/app.env > /srv/app/env/app.env.nuovo
read -rs V && >> /srv/app/env/app.env.nuovo printf 'SENTRY_DSN=%s\n' "${V#SENTRY_DSN=}" && unset V        # il DSN di Sentry
```

Dopo il `read -rs V` il terminale aspetta: incolli il DSN (non si vede) e premi Invio; va bene anche la riga intera `SENTRY_DSN=…`. Le righe fin qui si possono incollare insieme: il `read` è l'ultima. Poi, anche queste insieme (usate il 18/12/2026 sul server di test, prima del controllo della forma aggiunto nella terza revisione):

```bash
true                          # riga di sicurezza: se il terminale aspetta ancora il DSN, la prende al suo posto
grep -qxE 'SENTRY_DSN=https://[A-Za-z0-9]+@o[0-9]+\.ingest\.de\.sentry\.io/[0-9]+' /srv/app/env/app.env.nuovo || echo 'forma del DSN sbagliata'
test "$(grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo)" = 23 && grep -qxE 'SENTRY_DSN=https://[A-Za-z0-9]+@o[0-9]+\.ingest\.de\.sentry\.io/[0-9]+' /srv/app/env/app.env.nuovo && mv /srv/app/env/app.env.nuovo /srv/app/env/app.env && echo 'app.env: fatto'
grep -v '^SENTRY_DSN=' /srv/app/env/worker.env > /srv/app/env/worker.env.nuovo
grep '^SENTRY_DSN=' /srv/app/env/app.env >> /srv/app/env/worker.env.nuovo
test ! -e /srv/app/env/app.env.nuovo && test "$(grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/worker.env.nuovo)" = 21 && grep -qxE 'SENTRY_DSN=https://[A-Za-z0-9]+@o[0-9]+\.ingest\.de\.sentry\.io/[0-9]+' /srv/app/env/worker.env.nuovo && mv /srv/app/env/worker.env.nuovo /srv/app/env/worker.env && echo 'worker.env: fatto'
stat -c '%U %a' /srv/app/env/app.env /srv/app/env/worker.env | grep -vx 'deploy 600'
ls /srv/app/env/ | grep nuovo
echo 'fine'
```

La prima riga non fa niente: serve se il blocco arriva mentre il terminale aspetta ancora il DSN, per esempio dopo un DSN incollato senza Invio. Allora il `read` prende lei, la forma non torna e compare il messaggio del secondo comando. Il secondo comando controlla la forma del valore prima che il file vero cambi, con la stessa regola di `check-sentry-dsn.sh`: `https://`, la chiave, `@o<numero>.ingest.de.sentry.io/` e l'id del progetto. Così si fermano un Invio dato senza aver incollato, la password di `sudo` rimasta negli appunti e l'indirizzo della pagina del progetto al posto del DSN; il comando non stampa il valore. Il `mv` si fa solo se la forma e il conteggio sono giusti (23 per `app.env`, 21 per `worker.env`), e allora compare «fatto». In `worker.env` la riga si copia da `app.env`, così il DSN si incolla una volta sola; il `mv` di `worker.env` si fa solo dopo quello di `app.env` (`test ! -e …`).

Il blocco non ha `exit`: si resta come `deploy` finché non si è fatto il passo indicato qui sotto per l'esito che compare, e solo dopo si scrive `exit`.
- Atteso: «app.env: fatto», «worker.env: fatto», poi subito «fine». Allora `exit`.
- Con i due «fatto» e, prima di «fine», il nome di un altro file `.nuovo` (rimasto da un'altra procedura): il DSN è scritto. Si scrive `exit`, e il nome del file si dice a Claude, senza cancellarlo (verifica finale di OPS-T04, 20/12/2026).
- Con «forma del DSN sbagliata»: `rm -f /srv/app/env/app.env.nuovo /srv/app/env/worker.env.nuovo`, poi si rifà da `umask 077`, ricopiando il DSN dalla voce «Sentry DSN» del gestore di password.
- Senza un «fatto» e senza «forma del DSN sbagliata»: un conteggio non è quello atteso. Lo stesso `rm -f`, poi `exit`, e lo si dice a Claude, senza rifare il blocco.
- Con un permesso diverso da `deploy 600` dopo i due «fatto» (la copia è nata senza `umask 077`): `chmod 600 /srv/app/env/app.env /srv/app/env/worker.env`, e lo stesso `stat` non stampa più niente. Poi `exit`.

**Il controllo (Claude).** `ssh test bash /srv/app/infra/scripts/check-sentry-dsn.sh` (in produzione `prod`). Stampa tre righe «sì» o «no», mai il valore: lo stesso DSN nei due file, non un segnaposto, l'indirizzo d'ingestione nell'Unione europea (`….ingest.de.sentry.io`). Esce con 0 solo con tre «sì». Con un «no» si rifanno le righe qui sopra.

**Dopo una riscrittura dei file.** Fino al 21/12/2026 i blocchi del punto 4 di FON-T07b, che la tabella di `check-env-app.sh` indica per riscrivere un file intero, scrivevano il segnaposto `placeholder-sentry-dsn`, che `check-env-app.sh` e l'app accettano: Sentry si sarebbe spento senza avvisi (terza revisione di OPS-T04, 20/12/2026). OPS-T09 li ha corretti: ora scrivono il DSN vero, con lo stesso controllo della forma. Dopo una riscrittura di `app.env` o di `worker.env` Claude lancia comunque `check-sentry-dsn.sh`.

**Ultimo passo: la copia fuori linea (OPS-009, utente).** Il DSN sta nella voce «Sentry DSN» del gestore di password e nella copia sigillata («Sentry (C1)»). Nella nota `app.env e worker.env · <server>` di quel server c'è l'appunto «`SENTRY_DSN`: nella voce «Sentry DSN»». Rispondi a Claude una riga per server, e Claude annota qui la data. In produzione questo passo chiude D1.
- server di test: 19/12/2026 (appunto nella nota; DSN nella copia sigillata);
- produzione: 21/12/2026 (appunto nella nota `app.env e worker.env · prod`, D1; DSN nella copia sigillata dal 19/12/2026). Scritta da OPS-T09, perché in chiusura OPS-T04 non modificava il README.

## Primo avvio completo (FON-T07b)

Specifica: 01, FON-T07b, con le note del piano (le decisioni dell'utente del 26/11/2026). Lista di controllo: `docs/verifiche/fon-t07b.md`, le cui righe (A1–J11) sono le sigle usate qui. Esiti: `docs/verifiche/fon-t07b-esito.md`.

Il primo avvio della configurazione completa sui due server: la prima immagine dell'app (`bootstrap`), costruita e pubblicata a mano; PostgreSQL, con i ruoli, le migrazioni e la stanza di pgBackRest; `app` e `worker`; Caddy con il `reverse_proxy`; il primo backup completo; OPS-001; il webhook dei rimbalzi di Brevo; la prova delle porte (FON-008). `deploy.sh` arriva in FON-T08: ciò che farà lui, qui si fa a mano. Si parte da ciò che c'è già su ciascun server: Caddy con la revisione di avvio `2.11.9-1`, PostgreSQL fermo e i timer dei backup attivi (DOM-T02, OPS-T01a), `/srv/app/.env` con `APP_TAG=bootstrap`, `/srv/app/deploy-env`, `/srv/app/dc`, `postgres.env` e i file vuoti di `app`, `worker` e `migrate`.

**Ordine.** A e B; poi C (solo alla prima pubblicazione) e D; poi E, F e G per intero sul server di test; poi E, F e G per intero in produzione, con H subito dopo E36; infine I e J.

**Chi.**
- Claude: Docker in locale su yoo, un comando per riga; sui server con `ssh test` e `ssh prod`, come `deploy`. Ogni comando verso `prod` lo conferma l'utente, uno alla volta, anche quando serve a provare il server di test.
- L'utente: dal suo terminale (per i file di `/srv/app/env/` con `test-admin` o `prod-admin`, poi `sudo -iu deploy`) e dai pannelli di GitHub, Stripe, Brevo, Cloudflare e Hostinger. Detta a Claude l'esito: una risposta o una schermata per riga, mai un «ok» per più righe.

**Regole per ogni riga.**
- Token, chiavi e password non passano mai in chat, nelle schermate, in git né nei file del progetto. Sui server i controlli dei file di ambiente rispondono con numeri o con «riuscito» e «fallito», mai con i valori; le altre righe mostrano solo valori che non sono segreti (impronte, nomi di ruoli e di segmenti, indirizzi IP dei server).
- **Filtro del token.** Su ciascun server, dal passo 2 al passo 8 (righe da E3 a E36), Claude lancia ogni comando `/srv/app/dc` (`up`, `run`, `exec`, `logs`, `ps`) attraverso il filtro di «Caddy e certificati», DOM-T02, «Filtro del token», anche quando il comando sta dentro uno script di controllo: allora passa dal filtro l'uscita dello script. Il filtro gira sul server, dopo `2>&1`, e il comando comincia con `set -o pipefail;`. In ogni comando di questa sezione la sua espressione è scritta per intero, `sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"`: i comandi si lanciano così come sono. Se una riga esce sostituita ci si ferma: vale «Token esposto» («DNS ed email», punto 2). Dopo E36, su quel server, il filtro non serve più.
- Nel comando che gira sul server niente variabili né sostituzioni (`$NOME`, `${…}`, `$(…)`, apici inversi), nemmeno fra apici, e niente `cd -`: valori e cartelle si scrivono per intero. Un comando con una pipe o con `;` va tutto fra apici singoli, e dentro i suoi argomenti fra doppi apici.
- Un'attesa è un comando a parte (per esempio `ssh test sleep 40`), mai dentro un altro comando.
- Non si lavora sui server all'ora dei timer dei backup (le 3:30 di Roma) né durante la manutenzione di Object Storage di Hetzner del 02/12/2026, dalle 12 alle 24 ora italiana («Archivi S3 (OPS-T03)»).
- Se un esito non è quello atteso ci si ferma: Claude annota nell'esito cosa ha visto, e il passo successivo si decide con l'utente.

I comandi sono scritti per il server di test. In produzione si scrive `prod` al posto di `test` e si usano i valori della produzione; le prove «dall'altro server» del server di test partono da `prod`, quelle della produzione da `test`.

| Server | IPv4 | IPv6 | Dominio | Prove «dall'altro server» da |
|---|---|---|---|---|
| test | `145.14.158.72` | `2a02:4780:d:8458::1` | `foondaco.it` | `prod` |
| produzione | `91.108.122.251` | `2a02:4780:c:f90c::1` | `foondaco.com` | `test` |

**S** è il commit del ramo `fon-t07b` da cui si costruisce l'immagine `bootstrap` (B2), scritto per intero, 40 caratteri (`<S>` nei comandi). È l'`APP_VERSION` dell'immagine, quindi la `version` di `/api/health` e la versione della riga «Worker avviato», ed è il commit da cui si copia `infra/` sui server, attraverso un'esportazione di S (E1). Dopo lo «Squash and merge» S non sta su `main`: la tabella delle pubblicazioni, qui sotto, tiene la corrispondenza fra data, commit e digest.

### Immagine dell'app `bootstrap` (Claude, su yoo: B1–B7)

`ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap`, costruita con il `Dockerfile` della radice (FON-T06) dalla cartella del progetto ferma a S. Docker gira fuori dalla sandbox: un comando per riga, con S scritto per intero.

1. Controlli (B1): `pnpm lint`, `pnpm typecheck` e `pnpm test`, tutti verdi, compresi i test nuovi di FON-T07b.
2. Commit (B2) sul ramo `fon-t07b`, con il codice, i controlli e le parti di questo README che servono all'utente (pacchetto, segreti, chiavi, file di ambiente, webhook, `nmap`). S è quello che stampa `git rev-parse HEAD`: si annota per intero nell'esito.
3. Cartella pulita (B3): `git status --short`, subito dopo B2, non mostra file del repository modificati o nuovi. Nella sandbox possono comparire solo, con `??`, i file che la sandbox stessa monta nella radice (`.bashrc`, `.mcp.json`, `CLAUDE.local.md` e simili): nel repository non ci sono, fuori dalla sandbox non esistono e `.dockerignore` li esclude comunque.
4. Il tag non esiste ancora (B4, solo alla prima pubblicazione): `docker manifest inspect ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap` fallisce senza mostrare un manifest (`manifest unknown`).
5. Costruzione (B5): `docker build --build-arg APP_VERSION=<S> -t ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap .`. Riuscita, senza errori.
6. Label e ambiente (B6): `docker image inspect --format '{{json .Config.Labels}} {{json .Config.Env}}' ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap`. La label `org.opencontainers.image.source` è `https://github.com/jinoesfoo/gestionale-negozi`; nell'ambiente ci sono `APP_VERSION=<S>`, `KEEP_ALIVE_TIMEOUT=125000` e `NODE_ENV=production`.
7. Pubblicazione (B7): `docker push ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap`. Riuscita; il digest dell'ultima riga va nella tabella qui sotto, con la data e S. Se GHCR rifiuta per l'accesso («unauthorized», «denied»), l'utente rifà su yoo `docker login ghcr.io -u jinoesfoo` con il suo token `write:packages`.

Con la riga nuova della tabella, dopo B7, il README del ramo non è più quello di S: per questo `infra/` si copia sui server da un'esportazione di S (E1), mai dalla cartella di lavoro.

Pubblicazioni del tag `bootstrap`:

| Pubblicata | S (40 caratteri) | Digest |
|---|---|---|
| 26/11/2026 | `32effe7886f3f7f932b306f2b775a76b15d386ea` | `sha256:e806dd51885cac6afdb7faa72ecbade47c8b26f1075dbe26272c0949664ac294` |

**Ripubblicazioni.** Il tag `bootstrap` si può ripubblicare solo dentro FON-T07b, prima dell'unione; dopo l'unione mai più, perché da FON-T08 i tag sono i commit. A ogni ripubblicazione S diventa il commit nuovo, con una riga nuova nella tabella: si rifanno le righe da B1 a B7 (B4 escluso: il tag c'è già) e, su ogni server già avviato:
- E1, con un'esportazione nuova del commit nuovo, in una cartella nuova: la copia e il controllo con `rsync` partono sempre dall'esportazione, mai dalla cartella di lavoro, dove dopo B7 il README è già cambiato;
- E3;
- E11 ed E14, solo se il commit nuovo cambia `infra/scripts/check-env-app.sh`, `infra/scripts/check-brevo-api.sh`, `infra/env.example/` o `src/config/env.ts` (E12 ed E13 no: la prova di controllo si fa una volta sola);
- E21 ed E22, solo se il commit nuovo porta migrazioni nuove;
- E26, che ricrea `app` e `worker` con l'immagine nuova, e le righe da E28 a E31.

Dove Caddy è già ripartito (E36) si rifanno anche F2 e F3; sul server di test le righe da F9 a F14, in produzione F15. Dove E36 non c'è ancora stato vale ancora il filtro del token. Che cosa cambia fra i due commit lo dice, su yoo, `git diff --stat <S vecchio> <S nuovo> -- infra/scripts/check-env-app.sh infra/scripts/check-brevo-api.sh infra/env.example src/config/env.ts drizzle`.

### Pacchetto su GitHub (utente: C1–C3, solo alla prima pubblicazione)

Dopo B7, con l'account `jinoesfoo`, i tre passi di «Collegamento dei pacchetti al repository» (sezione «Accesso a GHCR dai server») per il pacchetto `gestionale-negozi-app`, con una schermata per riga:
- C1: la pagina del pacchetto dice **Private**;
- C2: il pacchetto è collegato a `gestionale-negozi` (con «Connect Repository», se compare);
- C3: in «Package settings» → «Manage Actions access» c'è `gestionale-negozi` con il ruolo **Write**. GitHub mette da sé **Read**: lo si cambia a mano.

### Prima dei server (D1–D9)

1. **Segreti, chiavi e indirizzi autorizzati (D1–D5, utente):** «File di ambiente dei server», FON-T07b, punti 1–3. In «Authorised IPs» di Brevo, fino a E13, dei due server solo gli indirizzi della produzione.
2. **ICMPv6 nel firewall di Hostinger (D6, utente).** Decisione dell'utente del 26/11/2026, per la scoperta della MTU del percorso in IPv6 («Caddy e certificati», DOM-T02, «Firewall di Hostinger», «Rischio per le connessioni IPv6»). Su ciascuna VPS: VPS → Sicurezza → Firewall → la configurazione della VPS → una regola che accetta ICMPv6 (Accetta, protocollo ICMPv6, origine qualsiasi), prima di quella che rifiuta tutto, se il pannello la offre. Le regole in ingresso diventano, nell'ordine: TCP 22, TCP 80, TCP 443, ICMPv6, poi tutto il resto rifiutato. ICMP in IPv4 resta rifiutato: `ping -4` resta la prova che il firewall è acceso. Una schermata per VPS. Se il pannello non offre ICMPv6 lo si annota: il rischio della MTU resta.
3. **Il firewall acceso (D7–D9, Claude)**, per ciascun server dall'altro, almeno 5 minuti dopo D6 (il pannello avverte che una modifica può richiedere fino a 5 minuti). Per il server di test, da `prod`:
   ```bash
   ssh prod ping -4 -c 3 -W 2 145.14.158.72
   ssh prod ping -6 -c 3 -W 2 2a02:4780:d:8458::1
   ssh prod nc -z -v -w 5 145.14.158.72 22
   ssh prod nc -z -v -w 5 2a02:4780:d:8458::1 22
   ```
   Per la produzione gli stessi da `test`, con `91.108.122.251` e `2a02:4780:c:f90c::1`. Attesi:
   - D7, `ping -4`: nessuna risposta (`100% packet loss`): il firewall di Hostinger è acceso;
   - D8, `ping -6`: risponde, se D6 ha aggiunto la regola ICMPv6; senza la regola, nessuna risposta;
   - D9, `nc`: la connessione riesce (`succeeded`), in IPv4 e in IPv6.

### Avvio su un server (passi 1–8: E1–E36)

Prima il server di test, poi la produzione, ciascuno per intero insieme a F e G (passo 9). I passi seguono «Ordine sui server» (01, note del piano di FON-T07b): Caddy cambia per ultimo. Le righe «solo il server di test» o «solo la produzione» si fanno solo su quel server.

#### Passo 1: `infra/` di S e timer fermi (E1, E2)

1. Esportazione di S, su yoo, fuori dal progetto. `ESP` sta per una cartella nuova e vuota dello scratchpad di Claude, scritta per intero nei comandi (per esempio con i primi 7 caratteri di S nel nome). `mkdir` senza `-p`: se la cartella esiste già, il comando fallisce e se ne sceglie un'altra.
   ```bash
   mkdir ESP
   git archive <S> infra | tar -x -C ESP
   ```
   In `ESP/infra/` c'è `infra/` di S, file per file, senza nulla della cartella di lavoro, dove dopo B7 il README è già cambiato.
2. Copia (E1), dall'esportazione, poi il controllo con la stessa esportazione:
   ```bash
   rsync -rlpt --delete ESP/infra/ test:/srv/app/infra/
   rsync -rlpcn --delete --itemize-changes ESP/infra/ test:/srv/app/infra/
   ```
   Il controllo non stampa nulla: sul server c'è `infra/` di S, file per file. La produzione usa la stessa esportazione, finché S non cambia.
3. Timer dei backup fermati (E2):
   ```bash
   ssh test systemctl --user stop backup-full.timer backup-diff.timer
   ssh test systemctl --user is-active backup-full.timer backup-diff.timer
   ```
   Il secondo risponde `inactive` due volte (e finisce con 3: è l'esito di `is-active` per un timer fermo). Restano fermi fino a G15, dopo il primo backup completo, perché `/srv/app/dc` non aveva ancora il blocco di FON-T08: un backup notturno partirebbe in mezzo ai comandi del primo avvio. Da FON-T08 `dc` e `backup.sh` hanno il blocco («Rilasci automatici (FON-T08)», «Il blocco»): un backup aspetta la fine di un comando `dc` che cambia i servizi, e viceversa. Il blocco però vale per un comando alla volta, non per tutta la sequenza: in un primo avvio fatto a mano, comando per comando (anche in una ricostruzione da zero), un backup potrebbe ancora partire fra due comandi, quindi i timer si fermano lo stesso, come qui. `stop` lascia i timer abilitati: se il server si riavvia prima di G15 ripartono, e si rifà E2.

#### Passo 2: immagini, modulo di Caddy, filtro e certificati (E3–E7)

Da qui fino a E36 vale il filtro del token.

1. Immagine dell'app (E3): `ssh test docker pull ghcr.io/jinoesfoo/gestionale-negozi-app:bootstrap`. Riuscito, con il digest di B7 (riga `Digest:`).
2. Caddy, con i comandi di «Caddy e certificati», FON-T07b, «Passaggio alla `2.11.9-2`»: l'immagine `2.11.9-2` con il suo digest (E4, punto 1), il modulo DNS nell'immagine (E5, punto 2), la prova del filtro sul server (E6, punto 3) e i due certificati serviti oggi, letti dall'altro server (E7, punto 4).

#### Passo 3: file di ambiente (E8–E17)

Con i comandi di «File di ambiente dei server», FON-T07b:
- sul server di test: `app.env`, `worker.env` e `migrate.env` scritti dall'utente (E8–E10, punto 4); `check-env-app.sh` (E11, punto 5); la prova di controllo di `check-brevo-api.sh` (E12, punto 6); gli indirizzi del server di test in Brevo (E13, punto 3); `check-brevo-api.sh` (E14, punto 6); `ADMIN_ALERT_EMAIL` ed Email Routing (E16, punto 8); la copia fuori linea (E17, punto 9);
- in produzione: E8–E10, E11, E14 subito dopo E11, il conteggio del token del webhook (E15, punto 7), E16 ed E17.

#### Passo 4: PostgreSQL (E18–E20)

1. Avvio (E18): `ssh test 'set -o pipefail; /srv/app/dc up -d --wait postgres 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. Esito 0; `postgres` in salute. Sul volume ancora vuoto l'immagine inizializza il database, e `01-roles.sh` crea i ruoli con le password di `postgres.env`. Può durare un paio di minuti.
2. Log di `postgres` (E19), subito dopo E18. Claude non lo legge mai: se `01-roles.sh` fallisce, il log può contenere un'istruzione `CREATE ROLE` fallita con la sua password. Solo tre conteggi, fatti sul server dopo il filtro:
   ```bash
   ssh test 'set -o pipefail; /srv/app/dc logs --no-color postgres 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/" | grep -c "PostgreSQL init process complete"'
   ssh test 'set -o pipefail; /srv/app/dc logs --no-color postgres 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/" | grep -cE "ERROR|FATAL"'
   ssh test 'set -o pipefail; /srv/app/dc logs --no-color postgres 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/" | grep -cF "[riga nascosta dal filtro del token]"'
   ```
   Attesi `1`, `0` e `0`. Con `0` il comando finisce con 1, perché `grep -c` senza righe finisce con 1: conta il numero stampato.

   Se il secondo conteggio è più di 0, Claude prima distingue le righe con altri conteggi, sempre sul server e senza leggerle. Le righe di errore di pgBackRest hanno la forma `ERROR: [055]: …`, con il codice fra parentesi quadre e senza la parola `archive-push`, mentre gli errori di PostgreSQL cominciano con `ERROR:` seguito da due spazi:
   ```bash
   ssh test 'set -o pipefail; /srv/app/dc logs --no-color postgres 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/" | grep -E "ERROR|FATAL" | grep -cE "ERROR: \[[0-9]+\]"'
   ssh test 'set -o pipefail; /srv/app/dc logs --no-color postgres 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/" | grep -cF "archive command failed"'
   ssh test 'set -o pipefail; /srv/app/dc logs --no-color postgres 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/" | grep -E "ERROR|FATAL" | grep -vE "ERROR: \[[0-9]+\]" | grep -c .'
   ```
   Se i primi due numeri coincidono e il terzo è `0`, le righe di errore sono tutte tentativi di archiviare i WAL prima della stanza: è il caso ammesso, e si va avanti senza che l'utente legga il log. Sul server di test (27/11/2026) i numeri erano `12`, `12` e `0`. Altrimenti l'utente legge le righe dal suo terminale, come `deploy` (`ssh -t test-admin sudo -iu deploy`, poi `/srv/app/dc logs --no-color postgres | grep -E "ERROR|FATAL"`), e dice a Claude di che errori si tratta, senza valori, senza copiare le righe e senza schermate:
   - se sono solo errori dell'archiviazione dei WAL (righe di pgBackRest `archive-push` e `archive command failed`), possibili prima di E23 perché la stanza non c'è ancora, o righe `FATAL:  the database system is starting up` del controllo di salute nei primi istanti, si va avanti;
   - se è fallito `01-roles.sh` (per esempio `01-roles.sh: manca APP_USER_PASSWORD`, o un errore di `psql` sul modello dei ruoli), oppure il primo conteggio è `0`: «Se `01-roles.sh` fallisce», qui sotto;
   - con ogni altro errore ci si ferma.
3. Ruoli (E20), con una query senza stringhe (un apice singolo non si può scrivere dentro il comando remoto fra apici singoli):
   ```bash
   ssh test 'set -o pipefail; /srv/app/dc exec -T -u postgres postgres psql -d app -c "select rolname, rolsuper, rolbypassrls, rolcreatedb from pg_roles where oid >= 16384 order by 1" 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
   ```
   Quattro righe: `app_jobs`, `app_owner`, `app_user`, `app_worker`. `rolbypassrls` vero (`t`) solo per `app_owner`; `rolsuper` e `rolcreatedb` falsi (`f`) per tutti.

#### Se `01-roles.sh` fallisce

Fino a E23 il volume `app_pgdata` non contiene dati né stanza: con l'utente lo si rifà da capo, e si riparte da E18.

1. L'utente toglie la causa, di solito in `postgres.env` (procedura di «File di ambiente dei server», OPS-T01a), e lo dice a Claude.
2. Claude, dopo il sì dell'utente, toglie il container di `postgres` e il volume, poi guarda l'elenco dei volumi:
   ```bash
   ssh test 'set -o pipefail; /srv/app/dc rm --stop --force postgres 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
   ssh test docker volume rm app_pgdata
   ssh test docker volume ls
   ```
   `app_pgdata` non c'è più; restano `app_pgsocket`, `app_caddy_data` e `app_caddy_config`.
3. Di nuovo da E18: il volume nuovo si inizializza da zero.

Non si usa `/srv/app/dc down`: fermerebbe anche Caddy, e con `-v` toglierebbe anche il volume dei certificati. Dopo E23 la stanza c'è, e un volume nuovo non le corrisponderebbe più: allora vale «Se pgbackrest-init fallisce (FON-T07b e dopo)» («PostgreSQL e backup», OPS-T01a), con il filtro e con il log di `postgres` solo contato, come dice E23, e in produzione si decide con l'utente.

#### Passo 5: migrazioni (E21, E22)

1. E21: `ssh test 'set -o pipefail; /srv/app/dc run --rm -T migrate 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. `Migrazioni applicate.`, codice 0.
2. E22: `ssh test 'set -o pipefail; /srv/app/dc exec -T -u postgres postgres psql -d app -tAc "select count(*) from drizzle.__drizzle_migrations" 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. Tante righe quante le voci di `drizzle/meta/_journal.json` nel commit S, che su yoo conta `git show <S>:drizzle/meta/_journal.json | grep -c '"idx"'`: 9 alla data del piano, da ricontare se prima di S il ramo si è allineato a `main` con migrazioni nuove.

#### Passo 6: `pgbackrest-init` (E23–E25)

1. E23: `ssh test 'set -o pipefail; /srv/app/dc run --rm -T pgbackrest-init 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. Codice 0. Le righe dei passi, nell'ordine: `pgbackrest-init: info: stanza 1`, `pgbackrest-init: stanza-create`, `pgbackrest-init: check`, `pgbackrest-init: file indicatore scritto`. In mezzo quelle di pgBackRest, con la fine riuscita di `stanza-create` e di `check` (`… command end: completed successfully`), e `<redacted>` al posto di chiave, segreto e `repo1-cipher-pass`. Le righe di Compose sullo stato dei container, se compaiono, non sono di `pgbackrest-init`. Se fallisce: «Se pgbackrest-init fallisce (FON-T07b e dopo)», OPS-T01a. Lì due regole di questo compito non sono scritte, e valgono ancora: fino a E36 i comandi `/srv/app/dc` passano dal filtro del token, scritto per intero come in questo passo; il log di `postgres` Claude non lo legge, ma conta sul server le righe che cerca (per esempio `archive command failed`), con un comando come quelli di E19, e le righe le legge l'utente.
2. E24: `ssh test 'set -o pipefail; /srv/app/dc exec -T -u postgres postgres ls -l /var/lib/postgresql/.pgbackrest-stanza-ok 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. Il file indicatore c'è, sul volume `app_pgdata`.
3. E25: `ssh test 'set -o pipefail; /srv/app/dc exec -T -u postgres postgres psql -d postgres -tAc "select archived_count, last_archived_wal, failed_count from pg_stat_archiver" 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. `archived_count` almeno 1 e `last_archived_wal` non vuoto. `failed_count` si annota: è il valore **N0** che OPS-001 confronta (G9). Può essere più di 0, per i tentativi falliti prima della stanza.

#### Passo 7: `app` e `worker` (E26–E31)

1. E26: `ssh test 'set -o pipefail; /srv/app/dc up -d app worker 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`, senza `--wait`. Esito 0. Compose esegue prima `pgbackrest-init`, poi avvia `app` e `worker`; Caddy resta quello di avvio.
2. E27, subito dopo: `ssh test 'set -o pipefail; /srv/app/dc logs --no-color pgbackrest-init 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. Solo la riga `pgbackrest-init: file indicatore presente: nessuna chiamata al bucket`. In produzione è la seconda esecuzione di `pgbackrest-init` che il compito chiede (G).
3. E28, due letture dello stato separate da un'attesa:
   ```bash
   ssh test 'set -o pipefail; /srv/app/dc ps 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
   ssh test sleep 40
   ssh test 'set -o pipefail; /srv/app/dc ps 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
   ```
   In tutte e due `app` e `worker` sono «Up», mai «Restarting». Nella seconda la durata di «Up» è di almeno 40 secondi e non è minore di quella della prima: `dc ps` arrotonda le durate, quindi non si chiede una differenza esatta di 40 secondi. Nessun riavvio.
4. E29: `ssh test 'set -o pipefail; /srv/app/dc logs --no-color worker 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'`. Una sola riga `Worker avviato (versione <S>).` (due vorrebbero dire che il worker è ripartito), e nessun errore.
5. E30 ed E31, con una sola richiesta a `/api/health`, dall'interno del container `app`, con `fetch` di Node, che tiene la connessione aperta:
   ```bash
   ssh test 'set -o pipefail; /srv/app/dc exec -T app node -e "fetch(\"http://127.0.0.1:3000/api/health\").then(async (r) => console.log(r.status, r.headers.get(\"keep-alive\"), await r.text()))" 2>&1 | sed -E "s/.*(cfut_|cfat_|CF_API_TOKEN|appears invalid).*/[riga nascosta dal filtro del token]/"'
   ```
   Il comando stampa una riga: il codice, l'intestazione `keep-alive` e il corpo.
   - E30: `200`; nel corpo `status` e `db` uguali a `ok`, `version` uguale a S, `placeholders` vero.
   - E31: `timeout=125`: Node chiude una connessione inattiva dopo 125 secondi, cioè dopo Caddy («Caddy e certificati», FON-T07b, «Keep-alive fra Caddy e l'app»).

#### Passo 8: Caddy con il `reverse_proxy` (E32–E36)

Con i comandi di «Caddy e certificati», FON-T07b, «Passaggio alla `2.11.9-2`»: l'impronta di `/srv/app/.env` prima (E32, punto 5), il file riscritto con `CADDY_TAG=2.11.9-2` e la sua impronta (E33, punto 6), `up -d` (E34, punto 7), lo stato (E35, punto 8) e il log di Caddy (E36, punto 9). Dopo E36, su questo server, il filtro non serve più. In produzione, subito dopo E36, il webhook dei rimbalzi (H, qui sotto).

### Prove dall'altro server (passo 9: F1–F15)

Per il server di test si lanciano da `prod`, per la produzione da `test`, con `foondaco.com` al posto di `foondaco.it`. Qui sotto i comandi per il server di test.

- F1: i due certificati, con i comandi di E7 («Caddy e certificati», FON-T07b, «Passaggio alla `2.11.9-2`», punto 10): le stesse impronte e le stesse date di E7, nessun certificato nuovo.
- F2 e F3: `/api/health`, in IPv4 e in IPv6:
  ```bash
  ssh prod 'curl -s -4 -w "\n%{http_code}\n" https://foondaco.it/api/health'
  ssh prod 'curl -s -6 -w "\n%{http_code}\n" https://foondaco.it/api/health'
  ```
  `200`; `status` e `db` uguali a `ok`, `version` uguale a S, `placeholders` vero.
- F4: `ssh prod curl -sI --http2 -4 https://foondaco.it/api/health`, e lo stesso con `-6`. `HTTP/2 200` in tutti e due i casi, senza un'intestazione `alt-svc`.
- F5: `ssh prod curl -sI -4 https://foondaco.it/api/health`, e lo stesso con `https://app.foondaco.it/api/health` e con `https://prova-fon-t07b.foondaco.it/api/health`, un nome inventato del jolly. In tutte e tre `strict-transport-security: max-age=31536000; includeSubDomains`, senza `preload`.
- F6: `ssh prod curl -sI -4 http://foondaco.it/`, e lo stesso con `-6`. `308` in tutti e due i casi, con `Location: https://foondaco.it/`.
- F7: `ssh prod 'curl -s -o /dev/null -w "%{http_code}\n" -4 https://foondaco.it/api/webhooks/email'`; lo stesso con `-6`, poi tutti e due con `https://www.foondaco.it/api/webhooks/email`. `403` in tutti e quattro i casi: risponde Caddy (l'app risponderebbe 405).
- F8: lo stesso su `https://app.foondaco.it/api/webhooks/email`, con `-4` e con `-6`. `405` in tutti e due i casi: risponde l'app. È lo stato fino a NEG-T04: sui sottodomini il matcher degli IP non c'è, e protegge solo il token.

**Solo il server di test (F9–F14)**, la prova delegata da DOM-T02, da `prod`: `GET https://foondaco.it/api/health/echo-headers`, l'endpoint che rispecchia `x-middleware-subrequest`, `x-shop-id`, `x-nonce` e `x-forwarded-for` e che esiste solo con `APP_ENV=test`. Il comando remoto sta fra apici singoli, ogni header fra doppi apici, con valori riconoscibili; la terza richiesta manda due righe `x-forwarded-for`:

```bash
ssh prod 'curl -sv -4 -H "x-forwarded-for: 203.0.113.7" -H "x-middleware-subrequest: prova-fon-t07b-1" -H "x-shop-id: prova-fon-t07b-2" -H "x-nonce: prova-fon-t07b-3" https://foondaco.it/api/health/echo-headers'
ssh prod 'curl -sv -6 -H "x-forwarded-for: 2001:db8::7" -H "x-middleware-subrequest: prova-fon-t07b-1" -H "x-shop-id: prova-fon-t07b-2" -H "x-nonce: prova-fon-t07b-3" https://foondaco.it/api/health/echo-headers'
ssh prod 'curl -sv -4 -H "x-forwarded-for: 203.0.113.7" -H "x-forwarded-for: 198.51.100.9" -H "x-middleware-subrequest: prova-fon-t07b-1" -H "x-shop-id: prova-fon-t07b-2" -H "x-nonce: prova-fon-t07b-3" https://foondaco.it/api/health/echo-headers'
```

- F9: in tutte e tre, fra le righe mandate (quelle che cominciano con `>`) ci sono gli header con i loro valori, nella terza le due righe `x-forwarded-for`. Le risposte sono 200, con `cache-control: no-store`.
- F10: nella risposta con `-4` (la prima), `x-middleware-subrequest`, `x-shop-id` e `x-nonce` sono tutti e tre `null`: i valori mandati dal client non arrivano all'app.
- F11: nella stessa risposta, e in quella della terza richiesta, `x-forwarded-for` è `91.108.122.251`, l'indirizzo vero della produzione: nessuno degli indirizzi falsi mandati, neanche con due righe.
- F12: nella risposta con `-6`, i tre header interni sono `null`.
- F13: nella stessa risposta `x-forwarded-for` è `2a02:4780:c:f90c::1`, l'indirizzo IPv6 vero della produzione, non quello falso mandato.
- F14: il log di `app`, dopo F9, non ha gli indirizzi (00 §4.2: l'endpoint non li scrive). Due conteggi, sul server di test:
  ```bash
  ssh test '/srv/app/dc logs --no-color app 2>&1 | grep -cF "91.108.122.251"'
  ssh test '/srv/app/dc logs --no-color app 2>&1 | grep -cF "2a02:4780:c:f90c::1"'
  ```
  `0` e `0`.

**Solo la produzione (F15)**, da `test`: `ssh test 'curl -s -o /dev/null -w "%{http_code}\n" -4 https://foondaco.com/api/health/echo-headers'` risponde `404`: in produzione l'endpoint non esiste.

### Backup, OPS-001, `pgbackrest-init` e timer (passo 9: G1–G16)

Dopo F, su ciascun server; E36 c'è già, quindi il filtro non serve più. OPS-001 e le prove di `pgbackrest-init` da G11 a G14 si fanno solo sul server di test. In produzione la seconda esecuzione di `pgbackrest-init` è quella di E26 (E27), e il file indicatore non si toglie: si aggiungerebbe una dipendenza dal bucket.

**Primo backup completo, su ciascun server (G1–G4).**

1. G1: `ssh test systemctl --user start backup@full.service`, che prova anche il servizio dei timer. Il servizio è `oneshot`: il comando aspetta la fine del backup e termina con 0.
2. G2: `ssh test journalctl --user -u backup@full.service --no-pager`. Il journal ha tutta la storia del servizio, e conta solo la corsa di G1, riconoscibile dall'ora delle righe: una corsa del timer di una domenica alle 3:30 prima di E2, quando PostgreSQL era ancora fermo, ha la riga `backup.sh: il servizio postgres non è in esecuzione: backup saltato`, e non è quella di G1. Nella corsa di G1 ci sono le righe `backup.sh: avviso: ops:record-backup non ancora disponibile (codice 64): registrazione saltata` (il comando vero arriva con OPS-T01b) e `backup.sh: backup full riuscito (<etichetta>): <byte> byte nel repository, <secondi> s`. Nessun `ChecksumError`: se c'è, ci si ferma («Configurazione di pgBackRest», OPS-T01a). Le righe di pgBackRest hanno `<redacted>` al posto delle chiavi e della password di cifratura.
3. G3: `ssh test /srv/app/dc exec -T -u postgres postgres pgbackrest-summary`: `stanza 0` e una riga `backup <etichetta> full <byte>`, con l'etichetta di G2.
4. G4: `ssh test bash /srv/app/infra/scripts/check-pgbackrest-repo.sh`: `riuscito: bucket raggiungibile, stanza con backup (codice 0)`.

**OPS-001, solo sul server di test (G5–G10).** Una tabella di prova nel database `postgres`, mai in `app`, con un `-c` separato per ogni comando: `psql` esegue ogni `-c` come una transazione a sé, quindi l'inserimento è confermato quando il comando finisce.

5. G5: `ssh test '/srv/app/dc exec -T -u postgres postgres psql -d postgres -c "create table prova_ops001 (n integer)" -c "insert into prova_ops001 values (1)"'`: `CREATE TABLE` e `INSERT 0 1`.
6. G6, subito dopo: `ssh test '/srv/app/dc exec -T -u postgres postgres psql -d postgres -tAc "select pg_walfile_name(pg_current_wal_insert_lsn()), now()"'`: il nome del segmento **W** (24 caratteri esadecimali) e l'ora, in UTC, da annotare.
7. G7, entro 2 minuti dall'inserimento: un'attesa, `ssh test sleep 70`, poi `ssh test '/srv/app/dc exec -T -u postgres postgres psql -d postgres -tAc "select last_archived_wal, last_archived_time from pg_stat_archiver"'`. `last_archived_wal` è W o un segmento successivo: W è archiviato (con `archive_timeout = 60`, dopo un'attività PostgreSQL chiude il segmento in corso entro 60 secondi, e pgBackRest lo archivia). Se non lo è ancora, un'altra attesa, `ssh test sleep 30`, e una seconda lettura; oltre i 2 minuti dall'inserimento ci si ferma.
8. G8: `ssh test /srv/app/dc exec -T -u postgres postgres pgbackrest --stanza=main info`: W sta fra il minimo e il massimo dell'archivio, nella riga `wal archive min/max`.
9. G9: `ssh test '/srv/app/dc exec -T -u postgres postgres psql -d postgres -tAc "select failed_count from pg_stat_archiver"'`: uguale a N0 (E25), cioè nessuna archiviazione fallita dopo `pgbackrest-init`.
10. G10: `ssh test '/srv/app/dc exec -T -u postgres postgres psql -d postgres -c "drop table prova_ops001"'`: `DROP TABLE`.

**`pgbackrest-init` due volte, solo sul server di test (G11–G14)**, come dice la nota del piano di OPS-T01a (01, FON-T07b):

11. G11, con il file indicatore presente: `ssh test /srv/app/dc run --rm -T pgbackrest-init`. Solo la riga `pgbackrest-init: file indicatore presente: nessuna chiamata al bucket`; codice 0, in pochi secondi. Le righe di Compose sullo stato dei container, se compaiono (per esempio quella del container di `postgres`, già in esecuzione), non sono di `pgbackrest-init`, come in E23.
12. G12, il file indicatore tolto: `ssh test /srv/app/dc exec -T -u postgres postgres rm /var/lib/postgresql/.pgbackrest-stanza-ok`, poi `ssh test /srv/app/dc exec -T -u postgres postgres ls -l /var/lib/postgresql/.pgbackrest-stanza-ok` risponde «No such file or directory».
13. G13: di nuovo `ssh test /srv/app/dc run --rm -T pgbackrest-init`. Codice 0. Le righe dei passi: `pgbackrest-init: info: stanza 0` (il backup completo di G1 c'è), `pgbackrest-init: check` con la fine riuscita di `check`, `pgbackrest-init: file indicatore scritto`. Nessuna riga `pgbackrest-init: stanza-create`: la stanza c'è già. Le righe di Compose sullo stato dei container, come in G11, non contano.
14. G14: `ssh test /srv/app/dc exec -T -u postgres postgres ls -l /var/lib/postgresql/.pgbackrest-stanza-ok`: il file c'è di nuovo.

**Timer, su ciascun server, per ultimi (G15, G16).**

15. G15:
    ```bash
    ssh test systemctl --user enable --now backup-full.timer backup-diff.timer
    ssh test systemctl --user is-enabled backup-full.timer backup-diff.timer
    ssh test systemctl --user is-active backup-full.timer backup-diff.timer
    ```
    `enabled` due volte e `active` due volte.
16. G16: `ssh test systemctl --user list-timers backup-full.timer backup-diff.timer`. Il prossimo completo è la prossima domenica alle 3:30 di Roma (2:30 UTC con l'ora solare, 1:30 UTC con l'ora legale), il prossimo differenziale la prossima notte dal lunedì al sabato, alla stessa ora.

### Webhook dei rimbalzi di Brevo (utente, solo produzione: H1–H5)

Decisione dell'utente del 26/11/2026 (01, note del piano di FON-T07b, opzione (a)): un solo webhook, quello della produzione. In Brevo i webhook transazionali valgono per tutto l'account e non si filtrano per dominio (il campo `domain` dell'API vale solo per i webhook «inbound»): con un secondo webhook il server di test riceverebbe gli indirizzi dei clienti veri della produzione. Scartate: (b) una correzione di joo, con l'ambiente scritto nelle email e un filtro nel gestore; (c) un secondo account Brevo per il dominio di test.

Conseguenze:
- FON-011 e il collaudo C27 valgono in produzione;
- i rimbalzi e le segnalazioni di spam delle email del server di test arrivano alla produzione: l'indirizzo entra nell'elenco di soppressione della produzione (`email_suppressions`), e l'amministratore ne riceve l'avviso, all'indirizzo di `ADMIN_ALERT_EMAIL` della produzione;
- il server di test non registra rimbalzi.

Si registra subito dopo E36 in produzione, quando Caddy passa le chiamate all'app: sulla radice e su `www` lascia passare solo gli intervalli dei webhook di Brevo («Caddy e certificati», DOM-T02, «Intervalli dei webhook di Brevo»), e il gestore controlla il token `?k=` (FON-T10). L'indirizzo del webhook contiene il token: lo scrive solo l'utente, nel pannello di Brevo, e non va in chat né in una schermata.

1. H1, prima di registrare il webhook: lo stesso conteggio di E15 («File di ambiente dei server», FON-T07b, punto 7). Atteso `1`: il token che scrivi in H2 è quello del server. Detta a Claude solo il numero.
2. H2: il webhook nuovo. I nomi sono quelli del pannello di Brevo del 27/11/2026: se il pannello è cambiato, ci si ferma e si trova la strada insieme. Il percorso: «Plugins & Integrations» → scheda «Webhooks» → «Outbound webhook» → pulsante «Add webhook»; nella finestra che si apre, il riquadro «Outbound webhook» («Send events from Brevo to an external tool») → «Add webhook». Il webhook si crea in tre pagine:
   - «Create outbound webhook»: in «Name» scrivi `Rimbalzi produzione`, poi «Continue».
   - «Endpoint» («Where do you want to send events?»). Con il campo «URL» ancora vuoto puoi mandare a Claude una schermata della pagina: è l'unica schermata ammessa da H2 a H5. «Authentication method» resta «No authentication»: l'app legge il token solo da `?k=`, non da un'intestazione. «+ Add object» non si usa. Il pannello non offre la scelta fra «Send one at a time» e «Send by batch», e non serve: il gestore accetta sia un evento sia un elenco. Nel campo «URL» va l'indirizzo `https://foondaco.com/api/webhooks/email?k=<EMAIL_WEBHOOK_TOKEN>`, cioè `https://foondaco.com/api/webhooks/email?k=` seguito da `EMAIL_WEBHOOK_TOKEN` della produzione, preso dalla nota `app.env e worker.env · prod`: i 64 caratteri dopo `EMAIL_WEBHOOK_TOKEN=`, che un doppio clic di solito seleziona tutti (sono solo cifre e lettere da `a` a `f`). Copia il prefisso, cioè l'indirizzo fino a `?k=` compreso, e incollalo nel campo; poi, nella nota, fai doppio clic sui 64 caratteri, copiali e incollali in fondo al campo. Prima di «Continue» controlla il campo da solo con i tasti freccia, senza dettarlo né fotografarlo: subito dopo `?k=` vengono le prime cifre del token, le stesse della nota, e non `EMAIL_WEBHOOK_TOKEN` né un altro `=`; in fondo ci sono le ultime cifre del token, e dopo nient'altro, nemmeno uno spazio (con il tasto freccia a destra il cursore si ferma subito dopo l'ultima cifra). Altrimenti correggi il campo. Con un indirizzo sbagliato l'app risponde 403 a ogni chiamata di Brevo, e H4, che guarda solo l'inizio e gli ultimi 8 caratteri, potrebbe non accorgersene. Poi chiudi la nota e copia una parola qualsiasi, che negli appunti prende il posto del token. Da qui fino a H5 nessuna schermata, e non si dettano mai l'indirizzo né una parte del token. Infine «Continue».
   - «Actions» («What events do you want to send?»): in «Event category» scegli «Transactional email»: il webhook è di tipo **transazionale**. Gli eventi e l'attivazione sono al punto 3.
3. H3, nella stessa pagina «Actions»: gli eventi e l'attivazione.
   - L'elenco «Events» ha un interruttore per riga, all'inizio tutti accesi. Lascia accesi solo «Hard Bounced» (`hard_bounce`), «Complaint» (`spam`) e «Blocked» (`blocked`), gli eventi di FON-T10, nota (1), e spegni tutti gli altri. Il 27/11/2026 gli altri erano «Clicked», due righe senza nome, «Soft Bounced», «Deferred», «First opening», «Opened», «Loaded by proxy», «Delivered», «Sent», «Invalid», «Unique opened», «Unsubscribed» ed «Error».
   - «Send test request», nel menu dei tre puntini di una riga, non si usa mai: in produzione un evento di prova metterebbe per sempre un indirizzo vero nell'elenco di soppressione, e all'amministratore arriverebbe un avviso vero.
   - Prima di attivare, detta a Claude i nomi rimasti accesi; poi «Activate webhook».
   - Dopo l'attivazione, nell'elenco «Outbound webhook», il riquadro nuovo mostra il nome, «Active» e una riga grigia che comincia con il tipo, «Transactional»: detta a Claude il tipo e «Active» (è l'esito di H2), e niente altro della riga grigia.
   - Poi apri il webhook con un clic sul suo nome: la pagina ha le schede «Monitoring», «Destination» ed «Events to sync». In «Events to sync» ricontrolla che siano accesi solo quei tre, e dillo a Claude.
   - Claude conta le righe dell'elenco di soppressione della produzione: `ssh prod '/srv/app/dc exec -T -u postgres postgres psql -d app -tAc "select count(*) from public.email_suppressions"'`. Atteso `0` alla prima registrazione (27/11/2026): all'attivazione Brevo non ha mandato eventi di prova.
4. H4: l'indirizzo salvato si vede nella pagina del webhook, nella scheda «Destination»: contiene il token, quindi nessuna schermata che lo mostri. Confronta da solo gli ultimi 8 caratteri con quelli di `EMAIL_WEBHOOK_TOKEN` nella nota, e controlla l'inizio come al punto 2: l'indirizzo fino a `?k=` compreso, seguito subito dalle prime cifre del token. Poi esci senza salvare. Rispondi a Claude «coincidono» per gli ultimi 8 caratteri e «sì» per l'inizio, senza dettarli.
5. H5: nell'elenco «Outbound webhook» c'è un solo riquadro, quello di H2, con l'indirizzo di H4: nessun webhook verso `foondaco.it`. Prima di H2, il 27/11/2026, l'elenco era vuoto. Detta a Claude quanti riquadri ci sono e il nome di ciascuno.

### FON-008: porte aperte (I1–I8)

Dopo D7–D9, e dopo E, F e G su tutti e due i server (01, FON-008; decisioni dell'utente del 26/11/2026). `nmap` lo lancia l'utente: dalla sandbox di Claude i server non si raggiungono.

1. I1 e I2 (utente), dal tuo terminale di yoo, con `nmap` installato come dice `AVVIO.md` («Fuori da GitHub»), un comando alla volta:
   ```bash
   nmap -Pn -p 1-65535 -T4 --reason -oX ~/i1.xml 145.14.158.72
   nmap -Pn -p 1-65535 -T4 --reason -oX ~/i2.xml 91.108.122.251
   ```
   Il 28/11/2026, da yoo, ognuno è durato da 34 a 67 minuti: una prova lunga non è un errore, non interromperla. Atteso, per tutti e due: aperte solo 22, 80 e 443 (`open`, con il motivo `syn-ack`); tutte le altre filtrate (`Not shown: 65532 filtered tcp ports (no-response)`). L'uscita contiene solo indirizzi e porte dei server: la puoi incollare a Claude. `-oX` salva la stessa prova in un file XML nella tua cartella personale, fuori dal progetto. Claude lo legge da sé: il file dice anche quali porte hanno ciascun motivo, l'uscita solo quante sono.

   Se l'uscita conta delle porte `net-unreach` (per esempio `2 filtered tcp ports (net-unreach)`), quelle porte non sono state provate: il tentativo si è fermato per un errore di rete, sul computer che prova o lungo il percorso, prima di arrivare al server. Si ripete la prova. Il 28/11/2026 è successo in I1 (2 porte) e in I5 (46322 porte); le seconde prove erano pulite.
2. I3 (utente): yoo ha IPv6? `curl -6 -s -o /dev/null -w '%{http_code}\n' https://foondaco.it/api/health` risponde `200` se sì; con un errore di connessione (`000`) no. Detta a Claude la risposta.
3. I4 e I5 (utente), sugli indirizzi IPv6, con lo stesso atteso di I1:
   - se I3 dice sì, da yoo:
     ```bash
     nmap -6 -Pn -p 1-65535 -T4 --reason -oX ~/i4.xml 2a02:4780:d:8458::1
     nmap -6 -Pn -p 1-65535 -T4 --reason -oX ~/i5.xml 2a02:4780:c:f90c::1
     ```
     Il 28/11/2026 ognuno è durato da 6 a 8 minuti.
   - se no, ciascun server dall'altro, con `nmap` installato dall'utente amministrativo e tolto subito dopo la prova (decisione dell'utente del 26/11/2026). Per il server di test, dalla produzione:
     ```bash
     ssh -t prod-admin sudo apt-get update
     ssh -t prod-admin sudo apt-get install -y --no-install-recommends nmap
     ssh prod-admin nmap -6 -Pn -p 1-65535 -T4 --reason 2a02:4780:d:8458::1
     ssh -t prod-admin sudo apt-get purge -y nmap
     ssh -t prod-admin sudo apt-get autoremove --purge
     ```
     L'ultimo comando elenca i pacchetti che toglie e chiede conferma: devono essere solo quelli arrivati con `nmap` (per esempio `nmap-common`); se ce ne sono altri, rispondi «n». Per la produzione gli stessi con `test-admin` e `2a02:4780:c:f90c::1`.

   **La 43 in IPv6.** Il 28/11/2026, da yoo, la 43 è risultata `closed` (`conn-refused`) sui due server, solo in IPv6: qualcosa rifiuta la connessione invece di lasciarla senza risposta. Non è aperta: sui server niente ascolta sulla 43 (I7), quindi FON-008 vale. Con ogni probabilità il rifiuto non viene dal server ma da un apparecchio davanti a lui (esito di FON-T07b, righe I4 e I5). Con una porta `closed`, chi ripete la prova (per esempio nel collaudo, C13) lancia da yoo, con la porta e l'indirizzo giusti:
   ```bash
   sudo nmap -6 -sS -Pn -p 22,43 --reason 2a02:4780:d:8458::1
   ```
   Con `sudo`, `nmap` fa la prova SYN, che mostra il `ttl` di ogni risposta. Il server dà ai suoi rifiuti lo stesso `ttl` iniziale delle sue risposte. Se il `ttl` della porta `closed` è diverso da quello della 22, con ogni probabilità rifiuta un altro apparecchio (il 28/11/2026 sul server di test `syn-ack ttl 50` sulla 22 e `reset ttl 51` sulla 43; il 29/11/2026 sulla produzione `ttl 48` e `ttl 49`). Se è uguale, può rifiutare il server: ci si ferma e si guardano sul server `ss -ltnu` (I7) e `/srv/app/dc ps` (I8). Una porta `open` diversa da 22, 80 e 443 ferma sempre la prova.
4. I6 (Claude), solo se I4 o I5 sono partiti da un server, dopo che l'utente ha tolto `nmap`: `ssh prod command -v nmap` (per la prova partita dalla produzione; `ssh test command -v nmap` per quella partita dal server di test) non stampa nulla: `nmap` non c'è più.
5. I7 (Claude), su ciascun server: `ssh test ss -ltnu`. UDP si prova solo così, sul server: contro un firewall che scarta, `nmap` direbbe `open|filtered`. Su indirizzi diversi da loopback ascoltano solo 22, 80 e 443 in TCP, in IPv4 e in IPv6; nessun ascolto UDP fuori da loopback. Gli ascolti solo su loopback si elencano nell'esito.
6. I8 (Claude), su ciascun server: `ssh test /srv/app/dc ps`. Porte pubblicate solo da `caddy`: 80 e 443 in TCP, su `0.0.0.0` e su `[::]`. Le porte senza indirizzo dell'host (per esempio `3000/tcp` di `app` e di `worker`, `5432/tcp` di `postgres`, `443/udp` e `2019/tcp` di `caddy`) le dichiarano le immagini, e non sono pubblicate.

## Rilasci automatici (FON-T08)

Specifica: 01 §CI/CD e FON-T08, con le note del piano (decisioni dell'utente del 30/11/2026). Lista di controllo: `docs/verifiche/fon-t08.md`, le cui righe (A1–A8, B0–B9, C1–C8, R1–R10) sono le sigle usate qui; esiti: `docs/verifiche/fon-t08-esito.md`. Le regole fra le due postazioni sono in `docs/due-postazioni.md`, «Il server di test condiviso».

In breve:
- ogni unione su `main` arriva da sola sul server di test, entro 15 minuti (FON-006): `deploy-test.yml` costruisce le immagini e le pubblica su GHCR, lancia `/srv/app/deploy.sh` con `ssh` e, se il server risponde con la versione nuova, dà all'immagine dell'app il tag `tested-<sha>`;
- in produzione arriva solo un tag `v*`, che crea l'utente dalla pagina Releases, e solo con la sua approvazione (FON-007): `deploy-prod.yml` non costruisce nulla, e rilascia lo SHA del tag solo se ha `tested-<sha>`;
- sul server un'operazione alla volta: `deploy.sh`, `backup.sh` e `/srv/app/dc` usano lo stesso blocco, `/srv/app/dc.lock`;
- il repository è pubblico, e i registri dei job li legge chiunque: per questo i flussi scrivono solo righe di passo e annotazioni, e l'uscita dei comandi resta sul server, filtrata, nel registro di `deploy.sh` (D1).

| Pezzo | Dove sta | Che cosa fa |
|---|---|---|
| `ci.yml`, job `controlli` e `clone-pulito` | `.github/workflows/` | i controlli di ogni pull request (FON-005); con la regola `controlli`, se sono rossi non unisce nessuno |
| `deploy-test.yml`, job `immagini` e `rilascio-test` | `.github/workflows/` | a ogni unione su `main` e con l'avvio a mano: immagini, rilascio sul server di test e, solo per `main`, `tested-<sha>` |
| `deploy-prod.yml`, job `verifica` e `rilascio-produzione` | `.github/workflows/` | a ogni tag `v*`: verifica, approvazione dell'utente, rilascio in produzione |
| `release-images.sh`, `main-tip.sh`, `ssh-deploy.sh`, `wait-health.sh`, `mark-tested.sh`, `verify-prod.sh` | `.github/scripts/` | i passi dei due flussi, con le regole nel commento in testa a ciascuno |
| `/srv/app/deploy.sh` | ciascun server, copia di `infra/scripts/deploy.sh` | il rilascio di uno SHA |
| `/srv/app/dc` | ciascun server, copia di `infra/scripts/dc` | `docker compose` sul progetto dei server, con il blocco |
| `/srv/app/dc.lock` | ciascun server | il blocco: un file vuoto, che non si cancella e non si sposta |
| `/srv/app/log/` | ciascun server | i registri di `deploy.sh` |

### I due flussi

**`deploy-test.yml`** parte a ogni push su `main`, cioè a ogni unione, e con l'avvio a mano. Permessi: `contents: read` e `packages: write`.

1. Job `immagini`, fuori dai gruppi di concorrenza: così ogni SHA unito ha la sua immagine. Lo script `release-images.sh`, nell'ordine:
   - su un ramo, cioè con l'avvio a mano di un ramo, controlla R-DATI-7: se lo SHA aggiunge, cambia o toglie file sotto `drizzle/` rispetto alla base comune con `origin/main`, si ferma prima di costruire; uno SHA a cui mancano solo le migrazioni più recenti di `main` passa;
   - sceglie i tag di Caddy e di PostgreSQL, ciascuna immagine per conto suo, da `infra/versions.env`. Su `main`: tag mancante su GHCR, l'immagine si costruisce; tag già pubblicato, con i file dell'immagine o la riga del suo tag cambiati, il job fallisce, e si alza la revisione; altrimenti niente. Contano `infra/caddy/`, `infra/postgres/` tranne `infra/postgres/init/` e la sola riga del tag, non i commenti di `versions.env` né la riga dell'altra immagine. Su un ramo un'immagine diversa da `main` prende il tag `<tag>-<sha7>`, scritto in `versions.env` solo nella copia del job: così `deploy.sh` lo trova nell'immagine dell'app;
   - se `app:<sha>` c'è già su GHCR (per esempio nell'avvio a mano di `main` dopo un'unione fatta con il fermo), non costruisce nulla, e controlla solo che i tag di Caddy e PostgreSQL del rilascio ci siano;
   - costruisce sul runner, senza cache: Caddy, con i controlli di 06 §Caddy (`caddy list-modules --versions --skip-standard` mostra `dns.providers.cloudflare` alla v0.2.4 o successiva, e la riga va in un'annotazione; `caddy validate` riesce con valori finti); PostgreSQL, con le versioni dei pacchetti che il Dockerfile non fissa (`dpkg-query -W pgbackrest jq ca-certificates` riesce e dà una riga con la versione per ogni pacchetto; D16); l'app, con `--build-arg APP_VERSION=<sha>`. Un controllo che fallisce ferma il job prima di ogni push;
   - pubblica Caddy, PostgreSQL e per ultima l'app, un'immagine alla volta: subito prima del push rilegge il tag (se intanto è comparso, errore e nessun push), e dopo confronta il digest pubblicato con quello del push.

   Nel riepilogo dell'esecuzione («Summary») ci sono, prima dei push, la riga del modulo di Caddy, una riga con nome e versione per ogni pacchetto di PostgreSQL e l'id di ogni immagine costruita; poi il digest di ogni immagine pubblicata. Così id e versioni di un'immagine pubblicata restano scritti anche se dopo il suo push un altro passo fallisce.
2. Job `rilascio-test`, solo se `immagini` è riuscito, con 120 minuti al massimo:
   - il fermo: con `TEST_DEPLOY_HOLD` a `1` il rilascio di un'unione si salta («Il fermo dei rilasci», sotto);
   - l'ambiente: `test` su `main`, senza approvazione; `test-rami` su ogni altro ramo, con l'approvazione dell'utente (D14);
   - il gruppo di concorrenza `deploy-test`: un rilascio alla volta, senza annullare quello in corso; un rilascio nuovo prende il posto di quello in attesa, che resta senza `tested-`;
   - su `main`, `main-tip.sh` ferma il rilascio, con un'annotazione, se lo SHA non è più la punta di `main`: una costruzione più lenta rimetterebbe in servizio codice vecchio. Rilascio e `tested-` li fa l'esecuzione della punta;
   - `ssh-deploy.sh` lancia `deploy.sh` sul server di test (`145.14.158.72`); poi `wait-health.sh` aspetta dal runner che `https://foondaco.it/api/health` risponda con la versione nuova e il database `ok`, al più circa 15 minuti;
   - solo su `main`, `mark-tested.sh` crea `app:tested-<sha>`, una copia esatta di `app:<sha>`, e ne confronta il digest.

**`deploy-prod.yml`** parte solo dal push di un tag `v*`; non si lancia a mano. Permessi: `contents: read` e `packages: read`. Non costruisce e non pubblica nulla.

1. Job `verifica`, senza ambiente: il commit del tag sta su `main`, e `tested-<sha>` c'è, con il digest di `app:<sha>` (`verify-prod.sh`). Se fallisce, il rilascio non parte e non chiede l'approvazione.
2. Job `rilascio-produzione`: ambiente `production`, con l'approvazione dell'utente; gruppo `deploy-prod`, un rilascio alla volta, senza annullare quello in corso; 120 minuti al massimo. `ssh-deploy.sh` verso la produzione (`91.108.122.251`), poi `wait-health.sh` su `https://foondaco.com/api/health`.

Regole comuni:
- gli indirizzi dei server sono scritti nei flussi, uguali a quelli di «Accessi e server (FON-T07a)»: lo controlla `tests/unit/ci/workflows.test.ts`. Ogni `ssh` controlla la chiave dell'host con il segreto `KNOWN_HOSTS` (`StrictHostKeyChecking=yes`, mai `ssh-keyscan`: lo controlla `infra/scripts/check-ssh-options.sh`, il primo passo di `ci.yml` dopo il checkout);
- il codice d'uscita di `ssh` è quello di `deploy.sh` («Codici d'uscita», sotto) e va in un'annotazione: «ssh terminato con codice 0», oppure «ssh terminato con codice <n>», e con 255 anche l'ultima riga d'errore di `ssh`. Un codice diverso da 0 fa fallire il job, e lo SHA resta senza `tested-`;
- i 120 minuti dei job di rilascio stanno sopra i 30 dell'attesa del blocco sul server più gli 80 circa di `deploy.sh` nel caso peggiore;
- i tre pacchetti di GHCR danno al repository l'accesso **Write** («Collegamento dei pacchetti al repository», in «Accesso a GHCR dai server»): senza, il job `immagini` non pubblica.

Claude segue i flussi con `gh run list --workflow deploy-test.yml` (o `deploy-prod.yml`) e `gh run view <id>`, che mostra job, passi e annotazioni. I registri dei job dalla sandbox non si leggono ([VERIFICA] 14): li vede l'utente, nella pagina dell'esecuzione.

### `deploy.sh`

`/srv/app/deploy.sh` è una copia di `infra/scripts/deploy.sh`, installata con `install -m 755`, come `/srv/app/dc` (D3): un collegamento al file che arriva con ogni rilascio lascerebbe cambiare a un ramo provato sul server di test lo script dei rilasci successivi. Il commento in testa allo script ne descrive ogni regola; qui c'è ciò che serve per usarlo.

Chi lo lancia:
- la CI, con `ssh deploy@<server> <sha>` e la chiave di rilascio di quel server, che può lanciare solo `deploy.sh`: lo SHA gli arriva in `SSH_ORIGINAL_COMMAND`;
- Claude, a mano, solo per le prove (B5, B6) o d'accordo con l'utente: `ssh -o ServerAliveInterval=30 test /srv/app/deploy.sh <sha>`, con la chiave di yoo, fuori dall'ora dei backup e con il tempo massimo del comando sopra la durata attesa. Senza `SSH_ORIGINAL_COMMAND` lo SHA è il primo e unico argomento. Se il comando scade dopo la riga dello scambio, `deploy.sh` arriva in fondo da sé, e l'esito si legge nel registro.

Che cosa fa, nell'ordine:
1. Controlla lo SHA, 40 cifre esadecimali minuscole, e `/srv/app/deploy-env` (`test` o `prod`), da cui prende il dominio. Fin qui niente registro né blocco.
2. Apre il suo registro, poi prende il blocco `/srv/app/dc.lock`, aspettando al più 30 minuti, con una riga «aspetto il blocco» al minuto. Subito dopo scrive `deploy.sh: <sha7>: blocco preso`.
3. Rimette a posto gli avanzi di un rilascio interrotto («Dopo un errore», sotto).
4. `docker login ghcr.io` con il token di `/srv/app/env/ghcr-token`, passato sullo standard input; `docker pull` di `app:<sha>`; in produzione anche di `app:tested-<sha>`, che deve essere la stessa immagine, con lo stesso id, altrimenti esce senza cambiare nulla. Poi estrae dall'immagine la cartella `infra/` del commit in `/srv/app/infra.nuova` e la controlla: i tre file compose, gli esempi di `env.example/` e `versions.env`, con una sola riga `CADDY_TAG=` e una sola `POSTGRES_TAG=`.
5. Controlla i cinque file di `/srv/app/env/` («File di ambiente», sotto).
6. Scrive `/srv/app/.env.nuovo`, poi la riga `deploy.sh: <sha7>: scambio di infra/ e .env`, e fa lo scambio, il punto di non ritorno: `infra/` e `.env` nuovi prendono il posto di quelli di prima, che restano in `infra.prec` e `.env.prec` fino alla riuscita. Il `.env` nuovo ha tre righe, `APP_TAG=<sha>`, `CADDY_TAG=…` e `POSTGRES_TAG=…`, in quest'ordine, con i tag del `versions.env` dell'immagine, e permessi 600.
7. Con `/srv/app/dc`: `pull`, `run --rm -T migrate`, `up -d --remove-orphans`. Poi la salute, chiesta dal server attraverso Caddy (`curl --resolve foondaco.it:443:127.0.0.1 https://foondaco.it/api/health`, in produzione con `foondaco.com`): codice 200, `version` uguale allo SHA e `db` uguale a `ok`, al più 36 tentativi a 5 secondi l'uno dall'altro. Infine il `worker`, letto due volte a 30 secondi di distanza: stesso container, stesso avvio, nessun riavvio. Un errore porta al ripristino: `infra/` e `.env` di prima, poi `up -d --remove-orphans`. Ogni `up` è con `--remove-orphans`: il ripristino spegne anche un servizio che c'era solo nella versione nuova, e un rilascio che rinomina o toglie un servizio spegne quello vecchio. L'unico servizio con un profilo, `migrate`, gira solo con `run --rm` prima dell'`up`, e quando l'`up` parte non ha container.
8. Alla riuscita toglie `.env.prec` e `infra.prec`, poi le immagini vecchie dell'app: restano quella in servizio e la precedente, con i loro `tested-`, e quelle senza tag (`<none>`). Dopo un ripristino non toglie nulla (D8). L'ultima riga è `deploy.sh: fine, codice 0`.

Ogni chiamata a docker, anche attraverso `dc`, e ogni tentativo della salute ha un tempo massimo: 1 minuto per `docker login` e per i comandi brevi, 15 per il `pull` dell'app e per `dc pull`, 20 per le migrazioni, 5 per `up -d`, 10 secondi per un tentativo della salute. Un tempo scaduto è un errore come gli altri.

Se la connessione cade o il job viene annullato, il server non resta a metà: `deploy.sh` non si ferma con la connessione. Prima dello scambio, se una delle due righe `blocco preso` e `scambio di infra/ e .env` non arriva più a chi l'ha lanciato, esce con 1 senza cambiare nulla; dopo lo scambio arriva in fondo, ripristino compreso, e l'esito si legge nel registro.

**Un server nuovo.** `deploy.sh` parte solo da un server già preparato, con `/srv/app/deploy-env`, `/srv/app/dc`, `/srv/app/env/ghcr-token`, i cinque file di ambiente, `/srv/app/.env` e `/srv/app/infra/`: senza uno di questi si ferma, con il codice 1, 3 o 4. Su un server nuovo, anche nella ricostruzione da zero (`infra/RIPRISTINO.md`), prima del primo rilascio si fanno i passi di FON-T07a, DOM-T02, OPS-T01a e FON-T07b che li scrivono, poi «Installare `dc` e `deploy.sh`» e «La chiave di rilascio in `authorized_keys`», sotto.

#### Codici d'uscita

| Codice | Che cosa vuol dire | Che cosa si fa |
|---|---|---|
| 0 | rilascio riuscito | niente |
| 1 | errore, con il server com'era: prima dello scambio nulla è cambiato; dopo lo scambio `deploy.sh` ha rimesso `infra/` e `.env` di prima e rifatto `up -d --remove-orphans` (riga `ripristino riuscito, il server è com'era`). Lo stesso codice, senza registro, con `deploy-env` sbagliato | Claude legge le righe di passo del registro e cerca la causa con l'utente; poi si rilancia |
| 2 | SHA non valido: nessun comando e nessun registro | dalla CI non succede: è la risposta attesa della prova della chiave con `prova` |
| 3 | file di ambiente: un nome che manca o una riga fuori dalla forma; `.env` e `infra/` intatti | l'utente corregge il file nominato («File di ambiente», sotto), poi si rilancia |
| 4 | ripristino fallito: `infra/` e `.env` non rimessi a posto, oppure `up -d --remove-orphans` con quelli di prima non riuscito | ci si ferma: Claude legge le righe di passo, `ssh test ls -A /srv/app` e `ssh test /srv/app/dc ps`, e il passo successivo si decide con l'utente |
| 75 | il blocco è ancora preso dopo 30 minuti, di solito da un backup; nulla è cambiato | si rilancia dopo il backup |
| 255 | non viene mai da `deploy.sh`: è un errore di `ssh`, e `deploy.sh` non è partito (per esempio «Host key verification failed.» o «Permission denied (publickey)») | si controllano `KNOWN_HOSTS`, la chiave di rilascio dell'ambiente e la sua riga in `authorized_keys` |

Come si rilancia: sul server di test con l'avvio a mano di `main`, `gh workflow run deploy-test.yml --ref main` («Avvio a mano e approvazione dei rami», sotto); in produzione dalla pagina dell'esecuzione di `deploy-prod`, con «Re-run jobs» → «Re-run failed jobs», che chiede di nuovo l'approvazione.

#### Registro

- Cartella `/srv/app/log/` (700, `deploy`), un file per rilascio: `deploy-<AAAAMMGGTHHMMSSZ>-<sha7>-<pid>.log` (600), con l'ora UTC nel nome. Si tengono gli ultimi 20: all'inizio di ogni rilascio `deploy.sh` toglie i più vecchi. Con lo SHA non valido o con `deploy-env` sbagliato il registro non nasce.
- Contiene le righe di `deploy.sh` e l'uscita dei comandi, mai `dc logs` né i valori dei file di ambiente, passate da un filtro come quello di «Filtro del token» (DOM-T02): ogni riga con `cfut_`, `cfat_`, `CF_API_TOKEN`, «appears invalid», `sk_live_`, `sk_test_`, `rk_live_`, `rk_test_`, `whsec_`, `xkeysib-`, `ghp_`, `github_pat_`, oppure con utente e password in un indirizzo `postgres://` o `postgresql://`, diventa `[riga nascosta dal filtro]`. Le righe di `deploy.sh` arrivano a GitHub senza filtro: non contengono mai valori.
- Claude legge solo le righe di passo, quelle che cominciano con `deploy.sh: `, con un `grep` fisso sul file scritto per intero; mai il file intero, perché il filtro riconosce solo le forme che conosce:
  ```bash
  ssh test ls /srv/app/log/
  ssh test 'grep -F "deploy.sh: " /srv/app/log/deploy-20261201T101500Z-1a2b3c4-12345.log'
  ssh test 'grep -cF "[riga nascosta dal filtro]" /srv/app/log/deploy-20261201T101500Z-1a2b3c4-12345.log'
  ```
  Il nome è un esempio: si scrive quello letto con `ls`, dove il registro più recente è l'ultimo. In produzione `prod`, con la conferma dell'utente.
- Il terzo comando conta le righe nascoste, e deve rispondere `0` (con `0` il comando finisce con 1, perché `grep -c` senza righe finisce con 1: conta il numero stampato). Una riga nascosta non si recupera: nel registro c'è solo il segnaposto. Con `-n` nel secondo comando e `grep -nF` al posto di `grep -cF` nel terzo si vede dopo quale passo sta. Una riga di `deploy.sh` che nomina `CF_API_TOKEN` (per esempio `caddy.env: manca CF_API_TOKEN`) nel registro è nascosta, ma l'utente la vede intera nella pagina del job, e va bene. Altrimenti un comando ha scritto una riga con un segreto: ci si ferma e si decide con l'utente; per il token di Cloudflare vale «Token esposto» («DNS ed email», punto 2).

#### File di ambiente

Prima di ogni comando di Compose, `deploy.sh` controlla i cinque file `app.env`, `worker.env`, `migrate.env`, `postgres.env` e `caddy.env` di `/srv/app/env/` contro gli esempi di `infra/env.example/` dell'immagine che sta per rilasciare; `backup-mirror.env` resta fuori. Legge i file da sé, senza eseguirli, e non scrive mai un valore.
- I nomi: ogni nome di una riga `NOME=` dell'esempio, tranne le righe con `# facoltativa` e tranne `APP_VERSION`, `STRIPE_LIVE_SECRET_KEY` e `ROLES_ALLOW_CREATEDB`, che sui server non stanno mai. Un nome in più, che l'esempio non ha, va bene. Perciò una variabile nuova si scrive sui server prima dell'unione che la porta negli esempi (01 §CI/CD): altrimenti il rilascio di quell'unione si ferma con il codice 3.
- La forma di ogni riga, la stessa di `check-env-app.sh`, per tutte le variabili, anche quelle future: una riga vuota; un commento, con `#` come primo carattere; `NOME="" # facoltativa`, solo per un nome che nell'esempio ha proprio quella riga; oppure `NOME=valore`, con il valore fatto solo di lettere e cifre ASCII e dei segni `. _ ~ : / ? @ + = , -`, quindi senza spazi, apici né `#`. Un valore giusto con un carattere fuori dall'elenco ferma i rilasci.
- Ogni problema è una riga, con il file e il nome o il numero di riga, mai un valore: per esempio `deploy.sh: <sha7>: app.env: manca <NOME>`, `… <file>: manca o non si legge`, `… <file> riga <n>: formato non ammesso`, `… <file> riga <n> (<NOME>): vuota`. Poi il numero dei problemi e il codice 3.
- L'utente corregge il file nominato con la procedura di «File di ambiente dei server» (una copia `.nuovo`, poi `mv`; per una sola riga «Una riga riscritta», nella sottosezione FON-T07b, punto 5), poi si rilancia il rilascio. Il fermo non serve.

Controllo della forma senza un rilascio (utente, in sola lettura), per esempio prima del primo `v*` (R9). Come `deploy`: `ssh -t prod-admin sudo -iu deploy` (per il server di test `test-admin`), poi `hostname` e `whoami`, poi:

```bash
cd /srv/app/env && { LC_ALL=C grep -nvE '^$|^#|^[A-Z][A-Z0-9_]*=[A-Za-z0-9._~:/?@+=,-]+$|^[A-Z][A-Z0-9_]*="" # facoltativa$' app.env worker.env migrate.env postgres.env caddy.env | cut -d: -f1,2; echo "fine del controllo"; }
exit
```

Stampa solo `<file>:<numero di riga>` delle righe fuori dalla forma, mai il loro contenuto, poi `fine del controllo`. Con una riga prima di `fine del controllo` l'utente corregge quella riga e rilancia il controllo. I nomi li controlla `deploy.sh`, al rilascio.

### Installare `dc` e `deploy.sh` (Claude, come `deploy`)

`/srv/app/dc` e `/srv/app/deploy.sh` non arrivano con i rilasci: `deploy.sh` mette sul server tutta `infra/` del commit, compresa `infra/scripts/`, ma gli script in uso restano le due copie installate qui. Si installano:
- in FON-T08: sul server di test in fase codice, dai file del ramo `fon-t08` (B2), e di nuovo se cambiano prima dell'unione (B9); in produzione dopo l'unione, dai file di `main`, prima del primo `v*` (R9);
- dopo, per ogni compito che cambia `infra/scripts/dc` o `infra/scripts/deploy.sh`: sul server di test i file del suo ramo, prima dell'unione, con il controllo delle impronte ripetuto subito prima dell'unione; in produzione i file di `main`, dopo l'unione e prima del `v*` che li porta. Se il compito si abbandona, sul server di test si rimettono quelli di `main`.

Prima il server di test, poi la produzione: lì si scrive `prod` al posto di `test`, e ogni comando verso `prod` lo conferma l'utente. Fuori dall'ora dei backup e senza rilasci in corso o in coda (`gh run list --workflow deploy-test.yml`, per la produzione `deploy-prod.yml`).

1. Su yoo, i due file del commit da installare, `<commit>` (l'ultimo commit del ramo, oppure `origin/main` dopo `git fetch origin`), in una cartella nuova e vuota dello scratchpad di Claude, `ESP`, scritta per intero nei comandi, come in «Primo avvio completo (FON-T07b)», passo 1:
   ```bash
   mkdir ESP
   git archive <commit> infra/scripts/dc infra/scripts/deploy.sh | tar -x -C ESP
   sha256sum ESP/infra/scripts/dc ESP/infra/scripts/deploy.sh
   ```
2. Copia con un nome provvisorio, installazione e pulizia:
   ```bash
   scp ESP/infra/scripts/dc test:/srv/app/dc.nuovo
   scp ESP/infra/scripts/deploy.sh test:/srv/app/deploy.sh.nuovo
   ssh test install -m 755 /srv/app/dc.nuovo /srv/app/dc
   ssh test install -m 755 /srv/app/deploy.sh.nuovo /srv/app/deploy.sh
   ssh test rm /srv/app/dc.nuovo /srv/app/deploy.sh.nuovo
   ```
3. Controlli:
   - `ssh test sha256sum /srv/app/dc /srv/app/deploy.sh`: le stesse impronte del passo 1;
   - `ssh test 'stat -c "%U %a %F" /srv/app/dc /srv/app/deploy.sh'`: `deploy 755 regular file`, due volte.

### La chiave di rilascio in `authorized_keys` (Claude, come `deploy`)

In `/home/deploy/.ssh/authorized_keys` di ciascun server, la chiave di rilascio di quel server (`rilascio-test` sul server di test, `rilascio-prod` in produzione) ha una riga che comincia così:

```text
restrict,command="/srv/app/deploy.sh" ssh-ed25519 AAAA…
```

Con `command=` il server lancia sempre `deploy.sh`, qualunque comando chieda chi si collega con quella chiave, e gli passa il comando chiesto in `SSH_ORIGINAL_COMMAND`: per la CI è lo SHA. `restrict` toglie tutto il resto: inoltro di porte, dell'agente e di X11, terminale, `~/.ssh/rc`. La chiave di yoo `gestionale-yoo` resta senza opzioni.

FON-T07a aveva scritto la riga nella forma `command="/srv/app/deploy.sh",no-port-forwarding,no-agent-forwarding,no-pty`. FON-T08 la cambia su ciascun server, dopo aver installato `deploy.sh` (B2 sul server di test, R9 in produzione):

1. Prima: `ssh test grep -c no-pty /home/deploy/.ssh/authorized_keys` risponde `1`.
2. La riga cambiata:
   ```bash
   ssh test 'sed -i "s#^command=\"/srv/app/deploy.sh\",no-port-forwarding,no-agent-forwarding,no-pty #restrict,command=\"/srv/app/deploy.sh\" #" /home/deploy/.ssh/authorized_keys'
   ```
3. Controlli:
   - `ssh test 'grep -c "^restrict,command=\"/srv/app/deploy.sh\" ssh-ed25519 " /home/deploy/.ssh/authorized_keys'` risponde `1`;
   - `ssh test 'grep -c "^ssh-ed25519 " /home/deploy/.ssh/authorized_keys'` risponde `1`: la chiave di yoo, senza opzioni;
   - `ssh test ssh-keygen -lf /home/deploy/.ssh/authorized_keys` mostra due impronte, quella di `gestionale-yoo` e quella della chiave di rilascio del server, uguali a quelle di «Accessi e server»;
   - `ssh test 'stat -c "%U %a" /home/deploy/.ssh/authorized_keys'` risponde `deploy 600`.

   Se un controllo non torna ci si ferma, senza altri tentativi: la chiave di yoo è l'accesso di Claude. L'utente, con `test-admin` (o `prod-admin`), può sempre rimettere il file com'era.
4. Prova della chiave (utente, B3 e R9), dal suo terminale su yoo, con la chiave privata di rilascio in `~/.ssh/` («Le chiavi private di rilascio su yoo», sotto):
   ```bash
   ssh -i ~/.ssh/rilascio-test -o IdentitiesOnly=yes deploy@145.14.158.72 prova; echo "codice: $?"
   ```
   In produzione `~/.ssh/rilascio-prod` e `91.108.122.251`. Atteso: nessuna shell, la riga `deploy.sh: SHA non valido: serve uno SHA di 40 cifre esadecimali minuscole (SSH_ORIGINAL_COMMAND o un solo argomento)`, poi `codice: 2`. Con «Permission denied (publickey)» la riga o la chiave non sono giuste. Claude controlla dopo con `ssh test ls -l /srv/app/log/` che non ci sia un registro nuovo: con uno SHA non valido `deploy.sh` non lo crea.

### Il blocco: `/srv/app/dc`, `backup.sh` e i timer

`/srv/app/dc` lancia `docker compose` sul progetto dei server, sempre con gli stessi argomenti («Caddy e certificati», DOM-T02, «Preparazione di un server», passo 6). Da FON-T08 ha il blocco, il file `/srv/app/dc.lock`, fuori da `infra/`: è lo stesso di `deploy.sh` e di `backup.sh`, così un rilascio aspetta la fine di un backup, e viceversa. `dc` prende il blocco secondo il suo primo argomento:

| Primo argomento di `dc` | Blocco |
|---|---|
| `up`, `down`, `pull`, `run`, `restart`, `stop`, `rm`, `create`, `start`, `kill`, `pause`, `unpause`, `scale` | sì |
| un'opzione, cioè un argomento che comincia con `-` | sì: `dc` non sa quale comando segue |
| `logs`, `ps`, `exec`, `config` e ogni altro comando | no |

- Le opzioni di Compose si scrivono dopo il comando: `/srv/app/dc logs -f app`, non `/srv/app/dc --ansi never logs app`, che prenderebbe il blocco.
- Un `logs -f` o una `psql` aperta con `dc exec` non prendono il blocco, e non fanno scadere un rilascio in attesa. Un comando che lo prende lo tiene finché gira: un `dc run --rm migrate node dist/cli.js …` lungo fa aspettare il rilascio o il backup che arriva intanto.
- Quando il blocco è preso da altri, `dc` lo dice (`dc: aspetto il blocco /srv/app/dc.lock (rilascio o backup in corso), al più 600 secondi.`) e aspetta al più 10 minuti. Se lo prende scrive `dc: blocco preso.` e va avanti; allo scadere esce con il codice 75 e la riga `dc: blocco /srv/app/dc.lock occupato da più di 600 secondi (rilascio o backup in corso).`, senza chiamare docker: si rilancia dopo. Se chi ha lanciato `dc` non c'è più (per esempio un `ssh` interrotto: il comando sul server continua ad aspettare), la riga `blocco preso` non si può scrivere e `dc` esce senza chiamare docker, invece di lanciare il comando più tardi senza nessuno a guardarlo. Come prima, `dc` controlla `/srv/app/deploy-env` prima di tutto, anche prima del blocco.
- `DC_LOCKED`. Chi tiene il blocco per una serie di comandi (`deploy.sh`, `backup.sh`; poi i timer di OPS-T01b e OPS-T04) apre `/srv/app/dc.lock` sul descrittore 9, prende il blocco con `flock` ed esporta `DC_LOCKED=1`. Con `DC_LOCKED=1`, `dc` non aspetta il blocco, che è del processo che l'ha lanciato: per i comandi che lo prendono controlla soltanto che il descrittore 9 sia aperto su `dc.lock` e tenga il blocco, altrimenti esce con 1 e la riga `dc: con DC_LOCKED=1 il descrittore 9 deve tenere il blocco di /srv/app/dc.lock, preso con flock.`, senza chiamare docker. A mano `DC_LOCKED` non si imposta mai.

Le attese (le variabili fra parentesi cambiano solo nei test: sui server valgono i predefiniti):

| Chi | Aspetta il blocco al più | Allo scadere |
|---|---|---|
| `/srv/app/dc`, per i comandi che lo prendono | 10 minuti (`DC_LOCK_WAIT`) | codice 75, senza chiamare docker |
| `deploy.sh` | 30 minuti (`DEPLOY_LOCK_WAIT`), con una riga al minuto | codice 75, senza cambiare nulla |
| `backup.sh`, dai timer dei backup | 20 minuti (`BACKUP_LOCK_WAIT`), con le righe `aspetto il blocco …` e poi `blocco preso` nel journal | codice 1, con la riga `backup.sh: errore: blocco /srv/app/dc.lock occupato da più di 1200 secondi: backup non eseguito`, e nessuna registrazione |

**Backup e timer.** I timer (le 3:30 di Roma, «PostgreSQL e backup», OPS-T01a) lanciano `/srv/app/infra/scripts/backup.sh`, che prende il blocco una volta sola, dopo il controllo dell'argomento, e lo tiene fino alla fine, compreso il backup sotto `timeout 330m`: 20 minuti d'attesa più 5 ore e 30 di backup stanno sotto le 6 ore del servizio (`TimeoutStartSec`). Ogni sua chiamata a `dc` ha `DC_LOCKED=1`.
- Un rilascio che arriva durante un backup aspetta. Se il backup non finisce entro 30 minuti, `deploy.sh` esce con 75, il job è rosso e lo SHA resta senza `tested-`: si rilancia dopo il backup. I 15 minuti di FON-006 valgono fuori dai backup (D4).
- Un backup che parte durante un rilascio aspetta. Se il rilascio non finisce entro 20 minuti, il backup di quella notte salta: lo dice il journal del servizio (`ssh test journalctl --user -u backup@diff.service -n 20 --no-pager`, la domenica `backup@full.service`), e il timer riprova la notte dopo. Per questo gli avvii a mano non si lanciano poco prima delle 3:30.
- Con il blocco i timer non si fermano più per i rilasci né per i comandi `dc`. In un primo avvio fatto a mano, comando per comando, sì, perché il blocco vale per un comando alla volta («Primo avvio completo (FON-T07b)», passo 1).
- `deploy.sh` sostituisce `infra/`, ma non reinstalla i timer: un compito che cambia `infra/systemd/` li reinstalla con il passo 6 di «Preparazione di un server» (OPS-T01a), dopo il rilascio che porta i file nuovi. `backup.sh` invece è quello di `infra/` del commit rilasciato: sul server di test, dopo l'avvio a mano di un ramo, quello del ramo.

### Regole e ambienti di GitHub (utente)

Le fa l'utente, nelle impostazioni del repository (Settings), con l'account `jinoesfoo`; Claude le rilegge con l'API. Valgono i nomi del pannello.

**Regole**, fatte in fase piano (A1 e A4, 30/11/2026):
- `controlli` (insieme di regole 28376749), sul ramo predefinito, senza eccezioni: «Require status checks to pass», con «Require branches to be up to date before merging» e il controllo `controlli` con la sorgente «GitHub Actions». Con un controllo rosso non unisce nessuno, nemmeno l'utente (D13);
- `rilasci` (insieme di regole 28377180), sui tag `refs/tags/v*`: «Restrict creations», «Restrict updates», «Restrict deletions» e «Block force pushes», con la sola eccezione «Repository admin» (D5).

Dopo l'unione di FON-T08 l'utente aggiunge `clone-pulito` ai controlli obbligatori (R2): Settings → Rules → Rulesets → `controlli` → in «Require status checks to pass», «Add checks» → `clone-pulito`, con la sorgente «GitHub Actions» → «Save changes». Una schermata a Claude, che rilegge con `gh api repos/jinoesfoo/gestionale-negozi/rulesets/28376749`. Un job nuovo di `ci.yml` si aggiunge allo stesso modo, dopo l'unione che lo porta (`docs/due-postazioni.md`, «Regole di struttura»).

In un'emergenza, per unire con un controllo rosso, l'utente spegne la regola per qualche minuto: Settings → Rules → Rulesets → `controlli` → «Enforcement status» «Disabled» → «Save changes»; subito dopo l'unione la rimette «Active».

**Ambienti** (A2 e A7): Settings → Environments → «New environment» → il nome → «Configure environment». Claude li rilegge con `gh api repos/jinoesfoo/gestionale-negozi/environments` e `gh api repos/jinoesfoo/gestionale-negozi/environments/<nome>/deployment-branch-policies`.

| Ambiente | «Deployment branches and tags» | «Required reviewers» | Segreti dell'ambiente | Chi lo usa |
|---|---|---|---|---|
| `test` | «Selected branches and tags», con la sola regola di tipo Branch `main` | nessuno | `DEPLOY_KEY_TEST` | il rilascio di un'unione e l'avvio a mano di `main` |
| `test-rami` | «No restriction» | l'utente | `DEPLOY_KEY_TEST`; `KNOWN_HOSTS_PROVA` solo durante R5 | l'avvio a mano di un ramo |
| `production` | «Selected branches and tags», con la sola regola di tipo Tag `v*` | l'utente, con «Prevent self-review» spento | `DEPLOY_KEY_PROD` | il rilascio di un tag `v*` |

- La regola di un ambiente si aggiunge con «Add deployment branch or tag rule» → «Ref type» Branch o Tag → «Name pattern» → «Add rule»; il revisore con «Required reviewers» → il nome dell'utente → «Save protection rules».
- «Prevent self-review» resta spento in `production`: il rilascio lo crea l'utente, che poi lo approva.
- Il job sceglie l'ambiente da `github.ref`: `test` per `refs/heads/main`, `test-rami` per ogni altro ramo (D14).

**Impostazioni di Actions** (A5, A6, A8): in Settings → Actions → General, «Require approval for all external contributors» e «Read repository contents and packages permissions» (i flussi dichiarano da sé i permessi che servono); in «Advanced Security», «Secret Protection» e «Push protection» attivi; facoltativa, «Require actions to be pinned to a full-length commit SHA».

### Segreti di GitHub (utente)

| Segreto | Dove | Valore |
|---|---|---|
| `KNOWN_HOSTS` | segreti del repository | le due righe di «Chiavi degli host» («Accessi e server (FON-T07a)»), così come sono |
| `DEPLOY_KEY_TEST` | segreti degli ambienti `test` e `test-rami` («Environment secrets») | la chiave privata `rilascio-test`, intera |
| `DEPLOY_KEY_PROD` | segreti dell'ambiente `production` | la chiave privata `rilascio-prod`, intera |
| `KNOWN_HOSTS_PROVA` | segreti dell'ambiente `test-rami`, solo per R5 | la sola riga della produzione di «Chiavi degli host»; si toglie dopo R5 |

Nessun segreto del repository contiene una chiave (D2, D14): fra i segreti del repository una chiave la userebbe, senza approvazione, il flusso di qualunque ramo. `KNOWN_HOSTS` contiene solo chiavi pubbliche, ma i flussi le prendono solo da lì, mai dalla rete.

Passi (A3), dopo che gli ambienti ci sono:
1. `KNOWN_HOSTS`: Settings → «Secrets and variables» → «Actions» → scheda «Secrets» → «New repository secret». In «Name» `KNOWN_HOSTS`; in «Secret» le due righe del blocco di «Chiavi degli host», copiate da questo README → «Add secret».
2. `DEPLOY_KEY_TEST`: Settings → «Environments» → `test` → «Environment secrets» → «Add environment secret». In «Name» `DEPLOY_KEY_TEST`; in «Value» la chiave privata `rilascio-test`, presa dal gestore di password, intera: dalla riga `-----BEGIN OPENSSH PRIVATE KEY-----` alla riga `-----END OPENSSH PRIVATE KEY-----`, comprese → «Add secret». Lo stesso in `test-rami`, con lo stesso nome e la stessa chiave.
3. `DEPLOY_KEY_PROD`: lo stesso in `production`, con la chiave `rilascio-prod`.
4. Poi si copia una parola qualsiasi, che negli appunti prende il posto della chiave. Nessuna schermata dei valori.
5. Claude controlla i nomi, perché i valori GitHub non li mostra più a nessuno: `gh secret list` mostra fra i segreti del repository solo `KNOWN_HOSTS`; `gh secret list --env test`, `gh secret list --env test-rami` e `gh secret list --env production` mostrano ciascuno la sua chiave.

Un segreto salvato non si rilegge: per cambiarlo lo si riscrive intero. Un segreto vuoto o mancante ferma `ssh-deploy.sh` prima di `ssh`, con l'annotazione «DEPLOY_KEY è vuota o manca» o «KNOWN_HOSTS è vuota o manca»; una chiave incollata a metà fa fallire `ssh` con il codice 255.

### Il fermo dei rilasci: `TEST_DEPLOY_HOLD`

`TEST_DEPLOY_HOLD` è una variabile del repository (Settings → «Secrets and variables» → «Actions» → scheda «Variables»), creata a `0` in FON-T08 (B8). Con `1` il fermo è attivo.
- È la condizione del job `rilascio-test`, e vale solo per i rilasci delle unioni: un'unione su `main` costruisce e pubblica le immagini, ma il rilascio sul server di test si salta, e lo SHA non riceve `tested-`. L'avvio a mano non la guarda.
- Con il fermo, il job saltato ha un gruppo di concorrenza tutto suo (`fermo-<numero dell'esecuzione>`): così non può annullare un avvio a mano in attesa nel gruppo `deploy-test`.
- Serve a un compito di yoo che prova sul server di test l'immagine del suo ramo: con il fermo, le unioni di joo non la sostituiscono (`docs/due-postazioni.md`, «Il server di test condiviso»). Lo attivano e lo tolgono soltanto i compiti di yoo, uno alla volta, e alla chiusura del compito è tolto. L'utente non lo usa per i file di ambiente: quelli si cambiano con una copia e `mv`.

Attivarlo (Claude, su yoo), dopo il sì dell'utente, quando nessun compito di joo è in chiusura in attesa di un `v*` e nessun rilascio è in corso o in coda (`gh run list --workflow deploy-test.yml`):

```bash
gh variable set TEST_DEPLOY_HOLD --body 1
gh variable list
```

Toglierlo e rilanciare `main` (Claude, su yoo), dopo l'unione del compito:

```bash
gh variable set TEST_DEPLOY_HOLD --body 0
gh workflow run deploy-test.yml --ref main
```

L'avvio a mano di `main` rimette sul server di test la punta di `main` e, se il rilascio riesce, le dà `tested-`, che le unioni fatte con il fermo non hanno avuto.

Se un compito chiuso o abbandonato l'ha lasciato attivo (`/stato`, `CHIUSO` e `ABBANDONA` lo segnalano), lo toglie l'utente, oppure Claude su yoo quando l'utente glielo chiede. Dal sito di GitHub (utente):
1. Settings → «Secrets and variables» → «Actions» → scheda «Variables» → la matita di `TEST_DEPLOY_HOLD` → valore `0` → «Update variable».
2. Actions → `deploy-test` → «Run workflow» → «Use workflow from» `main` → «Run workflow».

### Avvio a mano e approvazione dei rami

`deploy-test.yml` si lancia anche a mano, sullo SHA della punta del ramo scelto. GitHub lo lancia a mano solo se il flusso c'è anche su `main`, ma gira la versione del ramo scelto. Il fermo non vale per l'avvio a mano. Claude lo lancia da yoo con `gh workflow run`; l'utente dal sito, con Actions → `deploy-test` → «Run workflow» → «Use workflow from» il ramo → «Run workflow».
- **Su `main`**: `gh workflow run deploy-test.yml --ref main`. Ambiente `test`, senza approvazione; se il rilascio riesce, `tested-` sulla punta di `main`. Serve dopo un'unione fatta con il fermo, o per rifare un rilascio di `main` fallito (per esempio con il codice 3 o 75).
- **Su un ramo**: `gh workflow run deploy-test.yml --ref <ramo>`. Mette sul server di test l'immagine del ramo, e mai `tested-`. Le immagini Caddy e PostgreSQL che il ramo cambia rispetto a `main` si costruiscono con il tag `<tag>-<sha7>`; uno SHA che aggiunge, cambia o toglie migrazioni rispetto a `main` si rifiuta (R-DATI-7: le migrazioni arrivano sui server solo da `main`). Prima dell'avvio il ramo si allinea a `main` e si spinge: lo script confronta il ramo con la punta di `origin/main`, e un ramo rimasto indietro costruirebbe immagini con i file vecchi. Controllo: `git diff --stat origin/main origin/<ramo>` mostra solo i file del compito.
- **L'approvazione** (utente): il job `rilascio-test` di un ramo aspetta nell'ambiente `test-rami`. Nella pagina dell'esecuzione (Actions → `deploy-test` → l'esecuzione): «Review deployments» → si spunta `test-rami` → «Approve and deploy»; per non rilasciare, «Reject». Claude non può approvare.

Il server di test torna a `main` con la prossima unione, oppure con l'avvio a mano di `main`; con il fermo attivo, solo con l'avvio a mano.

### Rilascio in produzione (utente, con Claude)

I rilasci in produzione li decide e li crea l'utente. Un tag `v*` lo può creare solo lui: la regola `rilasci` lascia creare, cambiare e cancellare quei tag solo a «Repository admin», e un tag spinto da yoo, con l'account di Claude, non passa (D5). Ogni comando di Claude verso `prod` lo conferma l'utente.

**Prima del primo `v*` (R9)**, in quest'ordine:
1. Claude installa `dc` e `deploy.sh` di `main` e cambia la riga di `rilascio-prod` («Installare `dc` e `deploy.sh`» e «La chiave di rilascio in `authorized_keys`», sopra).
2. L'utente controlla la forma dei cinque file di ambiente della produzione («File di ambiente», sopra) e prova la chiave con `prova` («La chiave di rilascio in `authorized_keys`», punto 4).
3. L'utente fa lo snapshot della VPS (punto 2 qui sotto): il primo `v*` porta tutto ciò che è stato unito dopo `bootstrap`, comprese le migrazioni di joo (D9).

**A ogni rilascio:**
1. Claude indica all'utente le prime 7 cifre della punta di `main` e conferma che ha `tested-`: nella sua esecuzione di `deploy-test` il passo «Tag tested-» è riuscito, non saltato. Dice anche se il rilascio porta migrazioni nuove (`git diff --stat <ultimo tag v*> origin/main -- drizzle`).
   ```bash
   git fetch origin
   git rev-parse origin/main
   gh run list --workflow deploy-test.yml --commit <sha intero>
   gh run view <id>
   ```
2. Lo snapshot (utente): prima del primo `v*` (D9) e, come consiglia 01 §CI/CD, prima di ogni `v*` con migrazioni nuove. Nel pannello di Hostinger: VPS → la VPS di produzione (`srv1874119`) → «Snapshot e backup» → «Crea snapshot» (valgono i nomi del pannello). Lo snapshot contiene i segreti dei file di ambiente (00 §4, punto 3): resta su Hostinger e non si scarica, e nell'esito va solo la data.
3. Il rilascio (utente). Nella pagina del repository: «Releases» → «Draft a new release» → «Choose a tag» → un tag nuovo che comincia con `v` (per esempio `v0.1.0`) → «Create new tag: … on publish» → «Target» `main` → come titolo lo stesso nome → «Publish release». Poi, nella pagina del rilascio, le 7 cifre del commit accanto al tag devono essere quelle indicate da Claude: se non lo sono, al punto 5 non si approva, e lo si dice a Claude.
4. Claude segue `deploy-prod`: `gh run list --workflow deploy-prod.yml` e `gh run view <id>`. Che un tag creato dalla pagina Releases avvii il flusso non è documentato ([VERIFICA] 12): se il flusso non parte, ci si ferma. Se il job `verifica` fallisce (commit fuori da `main`, `tested-` mancante o con un altro digest), il rilascio non parte e non chiede l'approvazione.
5. L'approvazione (utente): nella pagina dell'esecuzione (Actions → `deploy-prod` → l'esecuzione) il job `rilascio-produzione` aspetta. «Review deployments» → si spunta `production` → «Approve and deploy». La prima volta, prima di approvare, una schermata del job in attesa (R10).
6. Claude controlla l'esito: l'annotazione «ssh terminato con codice 0»; il passo «Salute della produzione» riuscito; `ssh test 'curl -s -w "\n%{http_code}\n" https://foondaco.com/api/health'`, con `200`, `version` uguale allo SHA e `db` uguale a `ok`; le righe di passo del registro della produzione («Registro», sopra), fino a `deploy.sh: fine, codice 0`.
7. Quando il rilascio è confermato, l'utente cancella lo snapshot dal pannello di Hostinger.

Con un errore valgono i «Codici d'uscita»: il server resta com'era, e lo stesso rilascio si rilancia dalla pagina dell'esecuzione, «Re-run jobs» → «Re-run failed jobs», con una nuova approvazione.

**Un rilascio tornato indietro per `lock_timeout`** (nota di OPS-T08, 08 R1). Le migrazioni aspettano un blocco al massimo 15 secondi. Se un'esportazione lunga di un negozio tiene occupata una tabella che una migrazione deve cambiare, la transazione delle migrazioni si annulla con il codice PostgreSQL 55P03, `migrate` esce con 1 e `deploy.sh` torna alla versione di prima con il codice 1, con i container di prima ancora accesi: nel registro, prima della riga del ripristino, c'è l'errore di `migrate` con `55P03` o `lock_timeout`. Non è un incidente (`infra/INCIDENTI.md`, «Casi già noti») e non si cambia niente: si aspetta che le esportazioni in corso finiscano (di solito pochi minuti) e si rilancia lo stesso rilascio, come sopra. Se torna indietro di nuovo per lo stesso motivo, lo si rilancia in un'ora di poco traffico. Il `v*` si crea sempre sulla punta di `main`: un ritorno voluto a una versione vecchia rifarebbe `migrate` con il codice vecchio (`platform_config`, catalogo dei moduli), e FON-T08 non lo prevede (01, note del piano di FON-T08: lo deciderà un compito di OPS).

### Dopo un errore: che cosa resta sul server

Dopo un rilascio concluso, riuscito o no, in `/srv/app` non ci sono `infra.prec`, `infra.nuova`, `.env.prec` né `.env.nuovo` (`ssh test ls -A /srv/app`). Se invece un rilascio si interrompe a metà (un riavvio del server, un processo fermato; non una connessione caduta, che `deploy.sh` ignora), qualcuno di quei nomi resta, e il rilascio successivo li rimette a posto all'avvio, dopo il blocco e prima di ogni comando docker, con una di queste righe:
- `rilascio non concluso (.env.prec): rimetto infra/ e .env di prima`;
- `tolgo infra.prec, avanzo di un rilascio riuscito`;
- `infra/ mancante: rimetto infra.prec al suo posto`.

Così `infra/` e `.env` sono sempre della stessa versione. Il recupero tocca solo i file, senza Compose: i servizi li allinea poi il rilascio stesso, con il suo `up -d --remove-orphans` o con quello del suo ripristino. Se però quel rilascio esce prima dello scambio, con il codice 1 o 3, i container lasciati dal rilascio interrotto restano in servizio, anche se `infra/` e `.env` sono tornati quelli di prima, fino al primo rilascio che arriva allo scambio. Intanto `/srv/app/dc ps` può mostrare `app` e `worker` con un'immagine diversa dall'`APP_TAG` di `.env`: si toglie la causa dell'errore e si rilancia il rilascio.

**Immagini pubblicate a metà.** Se nel job `immagini`, dopo la spinta di Caddy o di PostgreSQL, fallisce un passo successivo (la spinta dell'app, un confronto di digest), il tag nuovo resta su GHCR e `app:<sha>` no. Rilanciare non serve: il giro successivo, anche con «Re-run failed jobs» o con l'avvio a mano di `main`, trova «tag già pubblicato con i file cambiati» ed esce con 1. Se ne esce con una pull request che alza la revisione in `infra/versions.env` (per esempio `CADDY_TAG` da `2.11.9-3` a `2.11.9-4`), con le regole di «Revisioni e `infra/versions.env`»; il tag rimasto a metà non va su nessun server, e l'utente lo può cancellare su GHCR.

### Le chiavi private di rilascio su yoo (utente)

`rilascio-test` e `rilascio-prod` servono a GitHub, come segreti degli ambienti, e su yoo solo alla prova della chiave (B3, R9). Stanno nel gestore di password e nella copia sigillata (OPS-009). Finite le prove di FON-T08 l'utente le può togliere da yoo, dopo aver controllato che le due voci del gestore di password abbiano la chiave intera, dalla prima all'ultima riga:

```bash
rm ~/.ssh/rilascio-test ~/.ssh/rilascio-prod
```

Le chiavi pubbliche (`.pub`) restano. Per rimettere su yoo una chiave privata, per esempio `rilascio-test`, dal tuo terminale, un comando alla volta:

```bash
umask 077
cat > ~/.ssh/rilascio-test
```

Dopo il secondo comando il terminale aspetta: incolla la chiave intera, copiata dal gestore di password, dalla riga `-----BEGIN OPENSSH PRIVATE KEY-----` alla riga `-----END OPENSSH PRIVATE KEY-----`; se il cursore non è all'inizio di una riga nuova premi Invio; poi Ctrl+D. Poi:

```bash
chmod 600 ~/.ssh/rilascio-test
ssh-keygen -y -f ~/.ssh/rilascio-test | ssh-keygen -lf -
clear
```

Il secondo comando ricava la chiave pubblica da quella privata e ne stampa l'impronta: deve essere quella di «Accessi e server», `SHA256:rWZX8xe4IV4pMga3IXI4j91b1Vjs2g9SsWMhIM1HMDU` (ED25519). Per `rilascio-prod` gli stessi comandi con `~/.ssh/rilascio-prod`, e l'impronta `SHA256:Pgocu2W+HqArc+yBlTSV+OadZEY/6xiAaHLGwOLWjjo`. Con un'altra impronta o con un errore si riscrive il file, dal `cat`. `clear` toglie la chiave dallo schermo. La chiave non va mai in chat né in una schermata.

### Limiti

- GHCR non ha tag immutabili: il flusso di un ramo, che ha `packages: write`, potrebbe riscrivere `app:<sha>` e `tested-<sha>`. La regola `rilasci` e l'approvazione decidono quale SHA va in produzione, non il contenuto della sua immagine; in produzione `deploy.sh` controlla almeno che `app:<sha>` e `app:tested-<sha>` siano la stessa immagine. Le attestazioni firmate (D15) sono rinviate a dopo la fase 0, prima di dare a un altro account il permesso di scrittura sul repository (`specs/10-rinviato.md` §8; piano di OPS-T09, 21/12/2026).
- Con la regola `controlli`, in un'emergenza nessuno unisce finché l'utente non la spegne («Regole e ambienti di GitHub», sopra).
- Docker Hub e i pacchetti Debian non fissati possono dare un rosso che non dipende dal codice: si rilancia.

## Rotazione dei segreti

### OPS-T11

Procedura generale di rotazione dei segreti (08 OPS-009). Si ruota un segreto quando è esposto (in chat, in una schermata, in un registro, su un computer perso), quando scade (il token GHCR entro il 10/12/2027, «Accesso a GHCR dai server») o quando lo decide l'utente. Un segreto esposto è anche un possibile incidente: prima si legge «Come valutare» di `infra/INCIDENTI.md`. La rotazione la esegue l'utente, perché i file di ambiente sono suoi; Claude legge solo gli esiti, che non contengono valori. Si lavora su un server alla volta, come `deploy` (`ssh -t <nome>-admin sudo -iu deploy`, poi `hostname` e `whoami`), e si passa al passo successivo solo se il controllo del passo dà l'esito atteso.

**Dove sta e come si ruota ciascun segreto** (l'elenco di OPS-009):

| Segreto | Dove sta | Procedura |
|---|---|---|
| Le righe dei file di `/srv/app/env/` (`caddy.env`, `postgres.env`, `app.env`, `worker.env`, `migrate.env`, `backup-mirror.env`, `ghcr-token`) | il file del servizio, su ciascun server | i passi qui sotto; la sezione del file in «File di ambiente dei server» dice forma e controlli di ogni riga |
| `PGBACKREST_REPO1_CIPHER_PASS` | `postgres.env` | **non si cambia sul posto**: i backup già scritti restano cifrati con quella password, e senza di lei non si leggono più. Se è esposta, le chiavi S3 della stanza la proteggono ancora: si ruotano subito quelle (riga S3) e si apre un compito per una stanza nuova con una password nuova; la vecchia resta nella copia fuori linea finché esistono backup cifrati con lei: circa 38 giorni nell'archivio, e nello specchio altri 46 giorni dopo la scadenza, in tutto circa 84 giorni dall'ultimo backup scritto con lei |
| Token Cloudflare | `CF_API_TOKEN` di `caddy.env` | «DNS ed email (DOM-T01)», sezione 2, «Rotazione di un token» |
| Chiavi Stripe | `STRIPE_SECRET_KEY` (`app.env`, `worker.env`, `migrate.env`) e `STRIPE_WEBHOOK_SECRET` (`app.env`) | nella dashboard di Stripe la chiave si rinnova con «Roll key», scegliendo per la vecchia una scadenza che lasci il tempo dei passi 4–6 (per esempio un'ora), e il segreto dei webhook con «Roll secret» della destinazione; poi i passi qui sotto |
| Chiavi S3 di tutte le unità | `postgres.env`, `backup-mirror.env` | «Archivi S3 (OPS-T03)», passo 12, «Chiave esposta o persa», con l'ordine di questa procedura: la chiave nuova si prova (F1–F2) e va nel file del server prima di cancellare la vecchia; dopo la cancellazione si rifanno i controlli del server. Le due chiavi hanno la stessa Description: alla nuova si dà un nome con la data |
| `JOB_PAYLOAD_KEY` | `app.env` e `worker.env`, lo stesso valore | i passi qui sotto, con i due file insieme. Cifra i token dei lavori `email.send` in coda: un lavoro scritto con la chiave vecchia non si legge più con la nuova. Prima del passo 4 la coda deve essere vuota: `/srv/app/dc exec -u postgres postgres psql -d app -tAc "SELECT count(*) FROM pgboss.job WHERE name = 'email.send' AND state IN ('created', 'retry', 'active')"` risponde `0` (il comando stampa solo un numero); altrimenti si aspetta qualche minuto e si riprova. Lo stesso controllo si ripete subito prima del passo 6, perché un invito o un recupero della password chiesto nel frattempo mette in coda un lavoro cifrato con la chiave vecchia. Dopo il passo 6, `… WHERE name = 'email.send' AND state = 'failed' AND completed_on > now() - interval '1 hour'` risponde `0`; se no, quelle email sono perse e chi le aspettava le chiede di nuovo (un invito si rifà dalla pagina dei membri) |
| `SHOP_SECRETS_KEY` | `app.env` e `worker.env`, lo stesso valore | «NEG-T09», qui sotto |
| Chiavi SSH di rilascio | la privata nei segreti degli ambienti di GitHub, la pubblica in `authorized_keys` di `deploy` | una coppia nuova; la pubblica si aggiunge in `authorized_keys` accanto alla vecchia, con la stessa forma `restrict,command=…` («La chiave di rilascio in `authorized_keys`»); la privata va nel segreto dell'ambiente («Segreti di GitHub») e si prova con un rilascio (sul server di test l'avvio a mano di `main`); solo dopo si toglie la riga della vecchia, prima di revocare la vecchia anche dal gestore di password |
| Token GHCR | `/srv/app/env/ghcr-token` | «Accesso a GHCR dai server», «Rotazione del token» |
| `STRIPE_PORTAL_CONFIGURATION_ID` | `app.env` | non è un segreto e non si ruota, ma serve alla ricostruzione: cambia solo con `stripe:seed --live` al passaggio alle chiavi reali (09 §Pulizia), e quel giorno il valore nuovo va nella copia fuori linea |

Gli altri valori dei file (le password del database, `BETTER_AUTH_SECRET`, `HEALTH_TOKEN`, `EMAIL_WEBHOOK_TOKEN`, la chiave di Brevo, il token di Openapi) seguono i passi qui sotto, con gli effetti propri di ciascuno: per esempio `BETTER_AUTH_SECRET` chiude tutte le sessioni, `HEALTH_TOKEN` va cambiato anche nel controllo approfondito di UptimeRobot (OPS-T04), e una password del database cambia anche il ruolo in PostgreSQL. Se uno di questi effetti non è scritto in questo README, prima si apre un compito.

**Regole per scrivere un segreto** (proposte di OPS-T01b, 14/12/2026):
- nella finestra del server e in quella del proprio computer, prima di tutto `umask 077` (controllo: `umask` risponde `0077`) e `set +o history`;
- il file nuovo si crea vuoto con `install -m 600 /dev/null`, e le righe che non cambiano si copiano con `grep -v`, senza mostrarle: dagli appunti passa solo il valore nuovo, mai le altre chiavi. Vale anche per `backup-mirror.env`, al posto del «si rifà il file intero» della sottosezione OPS-T01b;
- il valore si chiede con `read -rsp` e una domanda, e la redirezione sta in testa al comando che lo scrive (`>>file printf …`): una riga copiata a metà non stampa il segreto;
- subito dopo aver incollato un valore si copia negli appunti una parola qualsiasi, prima del comando seguente;
- i controlli di forma hanno anche una lunghezza massima, contro un valore incollato due volte;
- nessun valore in chat, nelle schermate, in git o nei file del progetto. Se un errore mostra un valore, quel valore è esposto e si ricomincia dal passo 1.

1. **Che cosa e perché.** Si sceglie il segreto e il server, e si scrive il motivo nella riga «Rotazioni» della sua sezione (per esempio «Rotazioni delle chiavi» di «Archivi S3», «Rotazioni» dei token Cloudflare), con la data. Per un segreto esposto, anche la nota di `infra/INCIDENTI.md`.
2. **Il valore nuovo.** Nel pannello del fornitore, oppure nel proprio terminale con il comando della sezione del file (per esempio `openssl rand -base64 32` per le chiavi di 32 byte). Va subito nel gestore di password, nella voce del server, con la data; si salva la voce e la si riapre, per vedere che il valore ci sia intero. La voce vecchia resta finché il passo 7 non è finito.
3. **La prova del valore nuovo**, prima di metterlo nel file, dove il fornitore lo permette: `tokens/verify` per Cloudflare, F1–F2 per le chiavi S3, `docker login` da una copia per GHCR; per gli altri, la prova della sezione del file, se c'è. Se la prova non riesce, il file non si tocca.
4. **Il file nuovo**, sul server, con le regole sopra. Per esempio, per la riga `NOME` di `app.env`, un comando alla volta:
   ```bash
   install -m 600 /dev/null /srv/app/env/app.env.nuovo
   >>/srv/app/env/app.env.nuovo grep -v '^NOME=' /srv/app/env/app.env
   read -rsp 'NOME nuovo (non si vede): ' V && >>/srv/app/env/app.env.nuovo printf 'NOME=%s\n' "$V"; unset V; echo
   ```
   Dopo il `read` si incolla il valore copiato dal gestore di password e si preme Invio. Se il servizio ha due file con lo stesso valore (`JOB_PAYLOAD_KEY`, `SHOP_SECRETS_KEY`, `STRIPE_SECRET_KEY`), si fanno tutti e due prima del passo 5.
5. **I controlli, poi il `mv`.** Sulla copia, con comandi che non stampano valori:
   - `grep -c '^[^#]*NOME' /srv/app/env/app.env.nuovo` risponde `1`;
   - `grep -cE '^NOME=<forma>$' /srv/app/env/app.env.nuovo` risponde `1`, con la forma della sezione del file e la lunghezza massima;
   - `cmp -s <(grep '^NOME=' /srv/app/env/app.env) <(grep '^NOME=' /srv/app/env/app.env.nuovo) && echo UGUALE || echo cambiata` risponde `cambiata`;
   - `cmp -s <(grep -v '^NOME=' /srv/app/env/app.env) <(grep -v '^NOME=' /srv/app/env/app.env.nuovo) && echo resto-uguale || echo RESTO-CAMBIATO` risponde `resto-uguale`.

   Poi `mv /srv/app/env/app.env.nuovo /srv/app/env/app.env` e `stat -c '%U %a %y %n' /srv/app/env/app.env`, che risponde `deploy 600`, l'ora di adesso e il nome del file.
6. **I servizi che leggono il file, ricreati**: `/srv/app/dc up -d --force-recreate <servizi>` (per `app.env` e `worker.env`: `app worker`; per `caddy.env`: `caddy`; per `postgres.env`: `postgres`). Un `restart` non basta: Compose rilegge `env_file` solo quando ricrea il container. Controlli: `/srv/app/dc ps` con i container appena creati e «Up», `https://app.<dominio>/api/health` con `db` `ok`, e `bash /srv/app/infra/scripts/check-health-deep.sh`.
   - **`postgres.env`** lo legge il container `postgres` acceso: `archive_command` (`pgbackrest archive-push`) gira lì dentro, e `backup.sh` lancia `pgbackrest` con `dc exec` nello stesso container. Quindi `/srv/app/dc up -d --force-recreate postgres`: il database si riavvia per qualche secondo, e `app` e `worker` riaprono le connessioni da soli. Si fa fuori dall'ora dei backup notturni (il blocco di `dc` aspetterebbe il backup). Controllo in più, prima del passo 7: `/srv/app/dc exec -T -u postgres postgres pgbackrest --stanza=main --log-level-console=info check` esce con 0 e finisce con `check command end: completed successfully`, cioè l'archiviazione dei WAL funziona con la chiave nuova. `pgbackrest-init` legge lo stesso file al prossimo avvio.
   - **`backup-mirror.env`** lo legge il timer della copia specchio a ogni giro: non c'è niente da ricreare, e il controllo è quello della sua sezione («Copia a mano e journal», OPS-T01b).
7. **Il valore vecchio, revocato.** Solo dopo il passo 6: la chiave nuova si prova e va nel file prima di cancellare la vecchia, così i servizi non restano mai senza una chiave valida. Con il valore nuovo che funziona si cancella o si revoca il vecchio presso il fornitore (token, chiave S3, chiave Stripe, riga di `authorized_keys`). Poi si rifanno i controlli del passo 6: finché esistono tutte e due, una voce rimasta con il valore vecchio non si nota.
8. **Aggiorna la copia fuori linea**: nel gestore di password il valore vecchio si toglie dalla voce; sulla copia sigillata il valore vecchio si barra con la data, il nuovo si scrive con la data, con i caratteri che si confondono (`0` e `O`, `1`, `l` e `I`) scritti in modo che si distinguano. Poi si aggiorna qui sotto la data, e nella sezione del segreto la riga delle rotazioni.

Ultimo aggiornamento della copia fuori linea: 19/12/2026 (DSN di Sentry e righe SDI dei due server, OPS-T04).

### NEG-T09

Rotazione di `SHOP_SECRETS_KEY` (02 §Segreti per negozio, nota (7) di NEG-T09). La chiave cifra la tabella `shop_secrets`. La hanno solo `app` e `worker`, che devono avere la stessa, e non sta né nel database né nei backup (00 R-DATI-10).

**Quando vale.** Solo finché nessun modulo scrive segreti reali. In fase 0 nessuna pagina e nessun lavoro scrive segreti, quindi ruotare la chiave vuol dire cambiarla e svuotare la tabella. Il compito che scrive il primo segreto reale scrive anche il comando `secrets:rotate-shop-key`, che ricifra le righe, e sostituisce questa sottosezione. La procedura non si esegue durante un rilascio né durante il controllo di separazione (C12), che scrive e cancella righe di prova. Ogni server ha la sua chiave: quella del server di test non si copia mai in produzione, e viceversa.

La procedura la esegue l'utente, perché i file di ambiente sono suoi. Si lavora su un server alla volta, come `deploy` (`ssh -t <nome>-admin sudo -iu deploy`, poi `hostname` e `whoami`, come in «Accessi e server»). Si passa al passo successivo solo se il controllo del passo dà l'esito atteso. Nessun comando sul server stampa la chiave: la mostra solo `openssl`, al passo 2, nel proprio terminale.

1. **Che cosa c'è nella tabella.**
   ```bash
   /srv/app/dc exec -u postgres postgres psql -d app -tAc "SELECT name, count(*) FROM public.shop_secrets GROUP BY name ORDER BY name"
   ```
   Il comando stampa solo nomi e numeri, che non sono segreti. Deve rispondere niente, oppure solo `fixture_isolation|<numero>`: sono le righe inerti lasciate da un `isolation-check` interrotto. Con un altro nome ci si ferma senza toccare chiave, file e tabella: c'è un segreto vero, e la rotazione si fa con `secrets:rotate-shop-key`, da scrivere prima.
2. **La chiave nuova**, nel proprio terminale e non sul server: `openssl rand -base64 32`. Va subito nel gestore di password, con il nome del server e la data, e mai in chat né in un file del progetto. Deve essere diversa dalla chiave dell'altro server e da `JOB_PAYLOAD_KEY`. Controllo: si salva la voce e la si riapre, per vedere che il valore ci sia intero (come al punto 6 dei token di DOM-T01).
3. **I file di ambiente**, con la procedura di «File di ambiente dei server» (copia e `mv`):
   ```bash
   cp -p /srv/app/env/app.env /srv/app/env/app.env.nuovo
   cp -p /srv/app/env/worker.env /srv/app/env/worker.env.nuovo
   ```
   In ciascuna copia si sostituisce la riga `SHOP_SECRETS_KEY=…` con la chiave nuova: una sola riga, senza apici né spazi, e nessun'altra modifica. Poi, sulle copie e prima del `mv`, quattro controlli per ciascuno dei due file, che non stampano valori. Per `app.env.nuovo`:
   - `grep -c '^[^#]*SHOP_SECRETS_KEY' /srv/app/env/app.env.nuovo` risponde `1`: c'è una sola riga della chiave, senza contare i commenti;
   - `grep -cE '^SHOP_SECRETS_KEY=[A-Za-z0-9+/]{43}=$' /srv/app/env/app.env.nuovo` risponde `1`: la riga ha la forma che app e worker accettano, 32 byte in base64;
   - `cmp -s <(grep '^SHOP_SECRETS_KEY=' /srv/app/env/app.env) <(grep '^SHOP_SECRETS_KEY=' /srv/app/env/app.env.nuovo) && echo UGUALE || echo cambiata` risponde `cambiata`. Una copia non modificata, o la chiave vecchia incollata di nuovo, risponde `UGUALE`;
   - `cmp -s <(grep -v '^SHOP_SECRETS_KEY=' /srv/app/env/app.env) <(grep -v '^SHOP_SECRETS_KEY=' /srv/app/env/app.env.nuovo) && echo resto-uguale || echo RESTO-CAMBIATO` risponde `resto-uguale`: tutte le altre righe, commenti compresi, sono come nel file in uso. Una riga tagliata o un carattere cambiato altrove fermerebbe app o worker al passo 4, oppure li farebbe partire con un valore sbagliato che il passo 4 non vede; risponde `RESTO-CAMBIATO` anche se la chiave vecchia è rimasta in un commento.

   Per `worker.env.nuovo`, gli stessi quattro controlli:
   - `grep -c '^[^#]*SHOP_SECRETS_KEY' /srv/app/env/worker.env.nuovo` risponde `1`;
   - `grep -cE '^SHOP_SECRETS_KEY=[A-Za-z0-9+/]{43}=$' /srv/app/env/worker.env.nuovo` risponde `1`;
   - `cmp -s <(grep '^SHOP_SECRETS_KEY=' /srv/app/env/worker.env) <(grep '^SHOP_SECRETS_KEY=' /srv/app/env/worker.env.nuovo) && echo UGUALE || echo cambiata` risponde `cambiata`;
   - `cmp -s <(grep -v '^SHOP_SECRETS_KEY=' /srv/app/env/worker.env) <(grep -v '^SHOP_SECRETS_KEY=' /srv/app/env/worker.env.nuovo) && echo resto-uguale || echo RESTO-CAMBIATO` risponde `resto-uguale`.

   Con un esito diverso si corregge la copia e si rifanno i suoi controlli. Poi si sostituiscono i file e si controlla che app e worker abbiano la stessa chiave:
   ```bash
   mv /srv/app/env/app.env.nuovo /srv/app/env/app.env
   mv /srv/app/env/worker.env.nuovo /srv/app/env/worker.env
   cmp -s <(grep '^SHOP_SECRETS_KEY=' /srv/app/env/app.env) <(grep '^SHOP_SECRETS_KEY=' /srv/app/env/worker.env) && echo uguali || echo DIVERSE
   ```
   L'ultimo comando risponde `uguali`. Con `DIVERSE`, app e worker usano ancora i file di prima, perché non sono stati ricreati: si rifà la copia del solo file la cui chiave non è quella salvata nel gestore di password, con i suoi quattro controlli, poi il `mv`, e si ripete il confronto. Si passa al passo 4 solo con `uguali`.
4. **App e worker ricreati**, perché rileggano i file: `/srv/app/dc up -d --force-recreate app worker`. Un `restart` non basta: Compose rilegge `env_file` solo quando ricrea il container. All'avvio app e worker controllano la forma della chiave e che sia diversa da `JOB_PAYLOAD_KEY`, e altrimenti non partono. Controllo, dopo una ventina di secondi: `/srv/app/dc ps app worker` mostra per tutti e due, nella colonna «CREATED», un container di pochi secondi o di un minuto fa, e nella colonna «STATUS» «Up» da almeno 20 secondi, non «Restarting». Se uno dei due non è «Up» ci si ferma prima del passo 5: `/srv/app/dc logs --tail 50 app` (o `worker`) dice quale variabile non va, senza il valore. La si corregge con una copia nuova del file e un `mv`: i valori stanno nel gestore di password e nella copia sigillata, compresa la chiave vecchia fino al passo 6, e le righe della tabella restano cifrate con la chiave vecchia finché non si fa il passo 5. Se la chiave non si tocca, prima del `mv` i suoi controlli rispondono `1`, `1` e `UGUALE`. Poi si rifà il passo 4.
5. **La tabella svuotata**, come superuser di PostgreSQL, che salta la RLS (la forma di 09 C26). Si cancellano solo le righe di prova, poi si contano tutte le righe:
   ```bash
   /srv/app/dc exec -u postgres postgres psql -d app -c "DELETE FROM public.shop_secrets WHERE name = 'fixture_isolation'"
   /srv/app/dc exec -u postgres postgres psql -d app -tAc 'SELECT count(*) FROM public.shop_secrets'
   ```
   Il secondo comando risponde `0`: la tabella è vuota. Le righe cifrate con la chiave vecchia non si decifrerebbero più, e dopo il passo 1 restano solo righe di prova; per questo la cancellazione non scrive nel registro. Con un numero diverso da `0`, fra il passo 1 e questo è comparso un segreto vero: non si cancella altro, ci si ferma e si rifà il passo 1 per vederne il nome. Il segreto è cifrato con la chiave vecchia o con la nuova a seconda di quando è stato scritto, e lo sistema `secrets:rotate-shop-key`, da scrivere prima.
6. **Ultimo passo: la copia fuori linea** (OPS-009). Nel gestore di password e nella copia sigillata, la chiave nuova di quel server prende il posto della vecchia, che si toglie: con la tabella vuota nessuna riga ne ha bisogno. Poi si aggiunge una riga a «Rotazioni» qui sotto, con la data della rotazione e dell'aggiornamento della copia fuori linea e il server. Backup, copia specchio e snapshot di prima della rotazione non richiedono passi finché vale questa procedura. Come trattare la chiave vecchia quando ci saranno segreti reali lo decide il compito che scrive `secrets:rotate-shop-key`.

Rotazioni di `SHOP_SECRETS_KEY` (data, server):
- nessuna.

## Amministratori e secondo fattore

### ADM-T01

Nomina e revoca degli amministratori della piattaforma, che entrano nel pannello `https://admin.<dominio>` solo con una passkey registrata dal link di nomina (07 §Area e accesso, ADM-001, ADM-011; nota (12) del piano di ADM-T01). I comandi li lancia l'utente, dal server con il suo utente amministrativo (`ssh prod-admin`, oppure `ssh test-admin` sul server di test), come `admin:reset-2fa` qui sotto: l'email e il link non passano dalla chat. Prima dei comandi `cd /`: dalla cartella personale dell'utente amministrativo `sudo -u deploy /srv/app/dc` si ferma con «stat .: permission denied», perché `deploy` non legge quella cartella (prove di BIL-T02, R4 e R11; correzione di BIL-T06). Durante un rilascio o un backup `/srv/app/dc run` aspetta il blocco al più 10 minuti, poi esce con il codice 75 senza lanciare il comando, che si rilancia più tardi.

**Nomina (o nuovo link di registrazione):**

```bash
cd /
sudo -u deploy /srv/app/dc run --rm migrate node dist/cli.js admin:grant <email>
```

In una sola transazione il comando:
- crea l'utente se manca, senza password (entra solo con la passkey);
- lo nomina: se era già amministratore la nomina resta com'è, se era stato revocato si riattiva con una data di nomina nuova (una passkey registrata prima non vale per il pannello);
- cancella tutte le sue passkey e chiude tutte le sue sessioni, su `app` e su `admin`;
- annulla il suo link non usato, se c'era, e ne crea uno nuovo, valido 30 minuti e usabile una volta sola;
- scrive `admin_granted` nel registro della piattaforma.

Stampa quante passkey ha cancellato e quante sessioni ha chiuso, e il link `https://admin.<dominio>/registra-passkey/<token>` su una riga sua. Codici d'uscita: `0` riuscito; `2` uso sbagliato (email mancante o non valida, un'opzione o un argomento in più), nulla è cambiato; `1` errore, si rilancia; `75` blocco di `dc` occupato.

Poi:
1. **Il link** si manda dalla casella dell'amministratore all'indirizzo della persona nominata, entro 30 minuti: è una credenziale, mai in chat né in un ticket. Non parte nessuna email automatica.
2. **La registrazione.** La persona apre il link: la pagina mostra solo il pulsante «Conferma e registra la passkey» (aprire il link non lo consuma). Alla conferma il link si consuma e il dispositivo chiede impronta, volto o PIN; a registrazione avvenuta la pagina dice «Passkey registrata» e rimanda a `https://admin.<dominio>/accedi`, dove si entra con «Entra con la passkey». Il pannello non accetta password né app di autenticazione.
3. **Link scaduto, già usato o registrazione non riuscita dopo la conferma:** si rilancia `admin:grant` con la stessa email, che annulla il link precedente e ne stampa uno nuovo (e cancella di nuovo le passkey). Una pagina che risponde «Su questo account è in corso il ripristino dei metodi di accesso» viene da un `admin:reset-2fa` di meno di 2 minuti prima: si riprova dopo, con lo stesso link.

**Revoca:**

```bash
cd /
sudo -u deploy /srv/app/dc run --rm migrate node dist/cli.js admin:revoke <email>
```

Toglie il ruolo (la riga resta, con `active = false`), chiude tutte le sessioni dell'utente, annulla il suo link non usato e scrive `admin_revoked` nel registro; stampa quante sessioni ha chiuso. Le passkey e l'account restano: l'utente, se è anche membro di un negozio, continua a entrare su `app`. Codici d'uscita: `0` riuscita; `3` nessuna nomina attiva per quell'email (utente sconosciuto, non amministratore o già revocato), nulla è cambiato; `2` uso sbagliato; `1` errore; `75` blocco di `dc` occupato. Una nuova nomina si fa con `admin:grant`, che riattiva la riga con una data di nomina nuova.

**Passkey persa:** `admin:reset-2fa` (sottosezione ACC-T04b qui sotto, compresa la verifica d'identità), poi, dopo la quarantena, `admin:grant` con la stessa email (passo 6 di quella procedura).

Nessuna prova automatica di questa procedura sui server: la esercita il collaudo (09).

### ACC-T04b

Reimpostazione del secondo fattore di un utente con `admin:reset-2fa` (03 ACC-014, §Comando `admin:reset-2fa`; nota (9) del piano di ACC-T04b). Il comando toglie TOTP, codici di recupero e passkey dell'utente, rende inutilizzabile la sua password (se ne ha una), chiude tutte le sue sessioni, cancella i suoi link di recupero e di conferma ancora validi e scrive `two_factor_reset` nel registro della piattaforma, con il motivo. Non manda né accoda email: stampa il testo da mandare.

**Quando vale.** Un utente ha perso il secondo fattore (il telefono con l'app di autenticazione, la chiave o il dispositivo della passkey, i codici di recupero) e chiede di rientrare. La reimpostazione si fa solo dopo una verifica d'identità, perché la richiesta in arrivo (email, messaggio o telefonata) può venire da chi tenta di prendersi l'account. Per un amministratore della piattaforma la procedura prosegue con `admin:grant` (passo 6).

La procedura la esegue l'utente, dal server con il suo utente amministrativo (`ssh prod-admin`, oppure `ssh test-admin` sul server di test), come gli altri comandi del CLI (`AVVIO.md`): il numero di recupero, il motivo e il testo dell'email sono dati personali e non passano dalla chat. Prima dei comandi `cd /`, come per ADM-T01 qui sopra (dalla cartella personale `dc` si ferma con «stat .: permission denied»). Ogni comando si lancia nella forma

```bash
cd /
sudo -u deploy /srv/app/dc run --rm migrate node dist/cli.js admin:reset-2fa <email> --lookup
```

con l'email dell'account. `/srv/app/dc run` prende il blocco condiviso con `deploy.sh` e `backup.sh` («Il blocco: `/srv/app/dc`, `backup.sh` e i timer»): durante un rilascio o un backup lo aspetta al più 10 minuti, poi esce con il codice 75 senza lanciare il comando, che si rilancia più tardi.

1. **Numero di recupero, password e ruolo**, con `--lookup` (il comando qui sopra), che non cambia nulla. Stampa, nell'ordine, il numero di recupero intero oppure `nessun numero`, poi `password: sì` o `password: no`, poi `amministratore della piattaforma: sì` o `amministratore della piattaforma: no`. Con `password: no` e `amministratore della piattaforma: no` ci si ferma: dopo la reimpostazione l'utente non avrebbe più nessun modo di entrare, il comando la rifiuterebbe con il codice 3 senza cambiare nulla, e il caso si decide a parte. Un'email sconosciuta risponde `Nessun utente con questa email.`, con il codice 1.
2. **La verifica d'identità.** Se c'è un numero, si richiama il numero stampato al passo 1, **mai** quello indicato nella richiesta. Senza numero, la verifica si fa solo di persona o in videochiamata, con un documento d'identità mostrato. Se la verifica non riesce, ci si ferma.
3. **Il motivo**, che va in `--reason` e nel registro: data e modo della verifica, almeno 20 caratteri, fra virgolette, senza il numero completo né i dati del documento. Per esempio `"Richiamata al numero di recupero il 04/12/2026 alle 10:30"` oppure `"Videochiamata con documento mostrato il 04/12/2026 alle 11:00"`.
4. **La reimpostazione:**
   ```bash
   sudo -u deploy /srv/app/dc run --rm migrate node dist/cli.js admin:reset-2fa <email> --reason "<motivo>"
   ```
   Il comando blocca l'account, aspetta 10 secondi che finiscano le richieste dell'utente già partite, quindi dura almeno 10 secondi (più l'eventuale attesa del blocco di `dc`), e poi fa la reimpostazione in una sola transazione. Dall'inizio del comando fino a 2 minuti dopo la sua fine (la quarantena: il riassunto stampato dice fino a che ora, nel fuso di Roma) l'utente non può entrare né usare un link di recupero: un login con credenziali valide e il link rispondono 409 `ACCOUNT_RESET_IN_PROGRESS`, la vecchia password 401. Per questo l'email del passo 5 si manda dopo il comando. Codici d'uscita:
   - `0`: riuscita; il comando stampa un riassunto e il testo dell'email;
   - `1`: reimpostazione non riuscita e annullata, con un messaggio che dice di rilanciare il comando (il blocco è stato tolto, oppure scade da solo entro 2 minuti), oppure un altro errore: si rilancia lo stesso comando;
   - `2`: uso sbagliato (motivo mancante o più corto di 20 caratteri, `--lookup` insieme a `--reason`, opzione sconosciuta, email mancante o un argomento in più, per esempio il motivo senza virgolette): nulla è cambiato, si corregge il comando;
   - `3`: utente senza password che non è amministratore della piattaforma (passo 1): nulla è cambiato;
   - `75`: il blocco di `dc` è rimasto occupato per 10 minuti: il comando non è partito, si rilancia più tardi.
5. **L'email all'utente.** Dopo il comando, dalla casella dell'amministratore all'indirizzo dell'account, si manda il testo stampato fra `----- Testo dell'email -----` e `----- Fine del testo -----`, con i link del server su cui gira il comando (`PUBLIC_BASE_DOMAIN`). Il comando stampa una di due varianti:
   - (a) a un utente con una password che non è amministratore della piattaforma: fra qualche minuto, «Password dimenticata?» su `https://app.<dominio>/recupera-password` per scegliere una password nuova, poi l'accesso e un nuovo secondo fattore, dopo la conferma del link che riceverà per email (ACC-008);
   - (b) a un amministratore della piattaforma: fra qualche minuto, il link di registrazione della passkey del pannello (passo 6) e, solo se ha una password, il recupero della password per `app` con «Password dimenticata?».

   In tutte e due, che potrà farlo fra qualche minuto (la quarantena) e che, se non ha chiesto lui la reimpostazione, deve contattare subito l'assistenza.
6. **Solo per un amministratore della piattaforma, dopo la quarantena** (dall'ora del riassunto): `sudo -u deploy /srv/app/dc run --rm migrate node dist/cli.js admin:grant <email>`, che stampa il link di registrazione della passkey del pannello (07 ADM-011; il comando e la sua procedura sono di ADM-T01, nella sottosezione qui sopra). Durante la quarantena `admin-enrollment/start` risponderebbe 409 `ACCOUNT_RESET_IN_PROGRESS` senza consumare il link (nota di ACC-T04b per ADM-T01 in 07). Il link è una credenziale: arriva all'amministratore dalla casella dell'amministratore, mai dalla chat.

Nessuna prova automatica di questa procedura: la esercita il collaudo (09, C25).

## Dashboard Stripe

### BIL-T01

Le impostazioni del Dashboard di 05 §Impostazioni da fare nel Dashboard Stripe, comprese le scelte dell'utente del 03/12/2026 scritte lì, e lo `stripe:seed` sui server. Le sandbox del progetto sono quattro, `sviluppo-yoo`, `sviluppo-joo`, `server-test` e `server-prod`, più la modalità reale al passaggio alle chiavi reali (09). Ogni sandbox ha impostazioni sue: Stripe non le copia da una sandbox all'altra, quindi la lista del punto 2 si fa in ciascuna. Nel Dashboard agisce l'utente; Claude annota l'esito, con una schermata per voce (`docs/verifiche/bil-t01-esito.md` per `sviluppo-yoo` e i due server). I nomi delle voci sono quelli del Dashboard in inglese, letti dalle schermate di `sviluppo-yoo` del 03/12/2026: se Stripe li cambia, valgono quelli che mostra, e si correggono qui.

#### 1. Una sandbox nuova (utente)

Per `sviluppo-joo`, prima di BIL-T02 (`docs/due-postazioni.md`, «Stripe»); le altre tre esistono già.
1. Nel menu in alto a sinistra, quello con il nome della sandbox: «Switch sandbox» › «Create sandbox».
2. «Name»: il nome della sandbox. «Copy live account to sandbox» **spento**: le quattro sandbox partono vuote, tutte uguali. «Show options» › «API version»: `2026-11-18.endive`, la versione fissata nel client (`src/server/billing/stripe-client.ts`). Una schermata della finestra prima di «Create sandbox».
3. Dentro la sandbox nuova, Settings › Business › «Account details»: l'id `acct_…` in alto a destra deve essere diverso da quelli delle altre sandbox (`sviluppo-yoo` `acct_1UigztAr21duWj62`; `server-test` e `server-prod` nella sottosezione FON-T07b di «File di ambiente dei server»).
4. La chiave `sk_test_` («API keys» nella pagina iniziale, pulsante di copia di «Secret key») va in `STRIPE_SECRET_KEY` di `.env.test` e di `.env.migrate` di quel computer, e nel gestore di password. Poi la lista del punto 2.

La scheda Settings › Business › «Business details» («Add business information») non si compila nelle sandbox: è l'attivazione dei pagamenti reali, con i dati dell'azienda.

#### 2. Le impostazioni, in ogni sandbox (utente)

In alto a sinistra deve esserci il nome della sandbox giusta. Le pagine con più sezioni hanno un pulsante «Save» per sezione: si preme prima di passare alla sezione successiva. «predefinito» vuol dire che una sandbox vuota ha già quel valore: si controlla, senza cambiarlo.

| # | Dove | Valore |
|---|---|---|
| 1 | Settings › Developers › scheda «Preferences» | «Default API version»: `2026-11-18.endive`; se è un'altra, «Change» |
| 2 | Settings › Payments › scheda «Payment methods» | accesi solo «Cards» e «SEPA Direct Debit». Una sandbox vuota ne accende sedici (fra cui Amazon Pay, Apple Pay, Klarna, Link e Pix) e lascia spento SEPA: «Enable» nella riga di SEPA Direct Debit; poi il riquadro «Enabled» in alto, e per ogni altro metodo «⋯» oppure il suo pannello › «Disable» (la domanda «Why did you disable…» si chiude senza rispondere). Alla fine il riquadro «Enabled» dice 2 |
| 3 | Settings › Billing › «Subscriptions and emails», sezione «Email notifications and customer management» | «Customer emails»: acceso solo «Send emails about expiring cards»; spenti «Send a reminder email 7 days before a trial ends», «Send emails about upcoming renewals», «Send emails when card payments fail» e «Send emails when bank debit payments fail». «Payment method updates»: «Link to a Stripe-hosted page» (predefinito). «Subscription management»: «Include a link for customers to manage their subscriptions» spento (predefinito). «Save» |
| 4 | stessa pagina, sezione «Manage payments that require confirmation» | «Enable 3D Secure» spento (predefinito). «Send a Stripe-hosted link for customers to confirm their payments when required» acceso, con i promemoria che Stripe propone all'accensione («Send reminders if payment confirmation isn't completed…», 3, 5 e 7 giorni). «Subscription status»: «15 days» e «mark the subscription as unpaid» (il predefinito è «cancel the subscription»). «Invoice status»: «15 days» e «leave the invoice as-is» (predefinito). «Save» |
| 5 | stessa pagina, sezione «Manage failed payments» | «Subscription is active when»: «its most recent invoice is settled» (predefinito). «When the first payment attempt for a renewal fails»: «leave the subscription past-due» (predefinito). «If all retries for a payment fail»: «mark the subscription as unpaid» (il predefinito è «cancel the subscription»). «Invoice status», «If all retries for a payment fail»: «leave the invoice past-due» (predefinito). «Save» |
| 6 | stessa sezione, «Card payments» › «Manage» | pannello «Manage subscription retries»: «Cards» acceso, «Smart Retries», «Retry up to 8 times within 2 weeks» (predefinito) |
| 7 | stessa sezione, «Local payment methods» › «Manage» | «SEPA Direct Debit», «Automatic retry», acceso (predefinito) |
| 8 | Settings › Business › scheda «Customer emails» | «Default language»: «Italiano». «Payments»: «Successful payments» acceso, «Refunds» spento. «Send SEPA debit initiation emails» resta acceso e bloccato da Stripe (gli avvisi di addebito SEPA sono obbligatori) |
| 9 | Settings › Billing › «Invoices», scheda «General» | «Invoice PDFs»: «Include PDF links and attachments on invoice emails and payment page» spento (la ricevuta senza il PDF della fattura Stripe, che si confonderebbe con la fattura elettronica). «Save». Nella stessa pagina, «Default payment methods» › «Active on invoices and subscriptions» mostra solo «Cards» e «SEPA Direct Debit»: è il controllo della riga 2 |

Si lasciano come li propone una sandbox vuota, perché la specifica non ne fissa il valore (05, scelte del 03/12/2026): in «Subscriptions and emails», «Manage free trial messaging» (spento), «Prevent failed payments» › «Upcoming renewal events» (7 giorni), «Manage disputed payments» › «If a dispute is opened»: «leave the subscription past-due» (da riguardare con BIL-T05, che tratta le contestazioni), «Manage subscription credit prorations», «Manage invoices sent to customers» (le fatture da pagare a mano, compresa quella di recupero), «Default billing mode»; in «Invoices», tutto tranne la riga 9. Prevenzione e appelli delle contestazioni (Settings › Payments › scheda «Disputes») li fissa BIL-T02, d'accordo con joo.

Fatto in `sviluppo-yoo` il 03/12/2026 (`docs/verifiche/bil-t01-esito.md`, A2 e A4). `server-test`: R3. `server-prod`: R7. `sviluppo-joo`: alla sua creazione, prima di BIL-T02; l'esito lo annota il compito di joo.

Nelle sandbox Stripe non scrive ai clienti: le scelte sulle email si vedono solo con le chiavi reali. «Support email» (in fondo a Settings › Business › «Customer emails») è l'indirizzo a cui arrivano le risposte dei clienti alle email di Stripe: oggi quello dell'account; al passaggio alle chiavi reali va messo l'indirizzo di assistenza della piattaforma (09).

La procedura «fattura di recupero a mano» (05 §Impostazioni; collaudo C21) qui non si scrive: la sua premessa, la fattura annullata dopo un addebito SEPA fallito, non trova conferma nella documentazione di Stripe di oggi, e va provata prima in una sandbox (`docs/verifiche-anticipate/bil-t01.md`, punto 5). Si scrive con il compito che fa la prova, da decidere con l'utente.

#### 3. `stripe:seed` sui server (R1, R5, Claude)

Con `main` rilasciato sul server (in `/api/health` lo SHA dell'unione di BIL-T01), Claude lancia due volte:

```bash
ssh test /srv/app/dc run --rm migrate node dist/cli.js stripe:seed
```

In produzione `ssh prod`, con il rilascio `v*` di BIL-T01, e ogni comando lo conferma l'utente. Il comando usa la chiave `sk_test_` di `migrate.env` di quel server: rifiuta una chiave che non comincia con `sk_test_` o che contiene `CAMBIA`, e non la stampa mai.

Riuscito, codice 0: la riga `stripe:seed: modalità test, 2 piani e 2 moduli acquistabili.`, i prodotti e i prezzi creati, aggiornati, archiviati e invariati, la configurazione del portale creata o aggiornata e, per ultima, `STRIPE_PORTAL_CONFIGURATION_ID=bpc_…`. Al primo giro i quattro prodotti `prod_bottega`, `prod_professionale`, `prod_whatsapp` e `prod_sito` con un prezzo ciascuno e la configurazione creata; al secondo nessun prodotto né prezzo creato o archiviato e la stessa configurazione, aggiornata. Poi l'utente scrive l'id in `app.env` («File di ambiente dei server», BIL-T01).

Altrimenti codice 1, con una riga sullo standard error:
- `stripe:seed: STRIPE_SECRET_KEY manca, è vuota, …`: la chiave di `migrate.env` non va; la corregge l'utente («File di ambiente dei server», FON-T07b, «Una riga riscritta»);
- `stripe:seed non riuscito: <tipo> code=… param=… requestId=…`: un errore di Stripe, senza il suo testo; l'utente cerca la richiesta con il suo `requestId` nel Workbench del Dashboard di quella sandbox, e insieme a Claude si decide come proseguire;
- `stripe:seed non riuscito: lookup_key su un prodotto diverso …` o `… più configurazioni del portale con metadata.seed = portal: …`: qualcuno ha cambiato prezzi o configurazioni nel Dashboard; ci si ferma e si decide con l'utente.

Lo script si può rilanciare quando si vuole: dopo un cambio di `src/config/plans.ts` crea i prezzi nuovi, sposta su di loro le `lookup_key` e archivia i vecchi; gli abbonamenti già fatti restano sui prezzi vecchi.

Un giro interrotto (rete, chiave revocata, errore di Stripe) dopo un cambio di importo può lasciare il prezzo vecchio attivo e senza `lookup_key`: la chiave è già passata al prezzo nuovo, e il giro dopo non lo vede più (05 BIL-T01, nota della revisione su «Prezzi»). Checkout e l'app scelgono il prezzo dalla chiave, quindi non lo usa nessuno; resta solo da archiviarlo, a mano. Nel Dashboard di quella sandbox: Product catalog → il prodotto del listino (`Bottega`, `Professionale`, `WhatsApp` o `Sito`) → nella tabella dei prezzi, la riga attiva con l'importo vecchio, che non ha la chiave `plan_<codice>_monthly` o `module_<codice>_monthly` → menu «…» → «Archive price». Se era il prezzo «Default» del prodotto, prima si mette «Default» sul prezzo nuovo (menu «…» della sua riga → «Set as default price»). Poi Claude rilancia il comando: nessun prezzo creato né archiviato.

#### 4. `stripe:seed --live`, al passaggio alle chiavi reali (utente)

Una volta, in produzione, quando si passa alle chiavi reali (09). La chiave `sk_live_` non sta in nessun file di ambiente: si passa per la sola esecuzione (01 §Variabili d'ambiente). Come `deploy` (`ssh -t prod-admin sudo -iu deploy`: una variabile letta prima di `sudo -i` non passerebbe), un comando alla volta:

```bash
hostname                      # srv1874119
whoami                        # deploy
( read -rsp 'Chiave sk_live_: ' STRIPE_LIVE_SECRET_KEY && echo && export STRIPE_LIVE_SECRET_KEY && /srv/app/dc run --rm -e STRIPE_LIVE_SECRET_KEY migrate node dist/cli.js stripe:seed --live )
/srv/app/dc ps -a             # nessun container migrate rimasto
exit
```

Alla domanda incolli la chiave, copiata dal gestore di password (non si vede), e premi Invio. Le parentesi aprono una sottoshell: la chiave sparisce con lei, anche se interrompi il comando. Regole:
- mai `-e STRIPE_LIVE_SECRET_KEY=valore`: il valore finirebbe nella cronologia e negli argomenti dei processi; mai la chiave in `migrate.env` o in un altro file;
- `dc` aspetta fino a 600 secondi se c'è un rilascio o un backup in corso, con la chiave già nell'ambiente: meglio lanciarlo fuori da quei momenti;
- finché il container gira, la chiave si legge con `docker inspect` (gruppo `docker` o root), come le altre variabili di `migrate.env`; il livello dei log del demone Docker resta quello predefinito, `info`.

L'uscita è quella del punto 3, con `modalità reale (live)`. L'id stampato va in `STRIPE_PORTAL_CONFIGURATION_ID` di `app.env` della produzione, insieme alle altre chiavi reali del passaggio (09). Nel Dashboard della modalità reale si rifà la lista del punto 2, che non si copia dalle sandbox.

### BIL-T02

Le contestazioni in tutte e quattro le sandbox, e l'endpoint dei webhook di 05 §Endpoint nelle sandbox dei due server. Nel Dashboard agisce l'utente; Claude annota l'esito (`docs/verifiche/bil-t02-esito.md`). I nomi delle voci sono quelli delle schermate del 07/12/2026: se Stripe li cambia, valgono quelli che mostra, e si correggono qui.

#### 1. Contestazioni: prevenzione e appelli spenti (utente, in ogni sandbox)

05 li vuole spenti, così gli stati `prevented`, `appeal_needs_response` e `appeal_under_review` non compaiono; BIL-T05 li tratta comunque come stati sconosciuti. Settings › Payments › scheda «Disputes», fino in fondo alla pagina:

| Voce | Valore |
|---|---|
| «Dispute prevention»: le schede «Dispute deflection» e «Dispute resolution» | non attive: ciascuna mostra il pulsante «Activate», che non si preme (predefinito) |
| gli appelli | nessuna sezione nella scheda. La documentazione di Stripe (`https://docs.stripe.com/disputes/arbitration`) la chiama «Appealing dispute decisions» › «Appeal responses»: si attiva a mano, a pagamento e solo per gli account che ne hanno diritto. Se un giorno compare, resta spenta: il suo «Enable» non si preme |
| «Manage your evidence response»: «Manual evidence response» e «Smart Disputes», tutte e due «Enable auto-respond» | accesi (predefinito). Non sono né prevenzione né appelli: mandano in automatico le prove delle contestazioni normali. La specifica non li fissa, e restano come li propone una sandbox vuota; da riguardare al passaggio alle chiavi reali (09), perché Stripe avvisa «Fees may apply based on the outcome» |

Controllato il 07/12/2026 in `sviluppo-joo`, `sviluppo-yoo`, `server-test` e `server-prod`, senza modifiche: una sandbox vuota ha già questi valori (A6 e A7). Nella modalità reale la scheda si ricontrolla al passaggio alle chiavi reali, insieme alla lista del punto 2 di BIL-T01.

#### 2. L'endpoint dei webhook, nelle sandbox dei server (utente, dopo l'unione)

Una destinazione per server: nella sandbox `server-test` con l'URL `https://foondaco.it/api/webhooks/stripe` (R2), nella sandbox `server-prod` con `https://foondaco.com/api/webhooks/stripe` (R9). Le sandbox di sviluppo non ne hanno: in locale e in CI i test firmano gli eventi con il segnaposto di `.env.test` (01 §CI/CD). I nomi qui sotto vengono dalle schermate della finestra percorsa senza salvarla in `sviluppo-joo` (A8).

1. In alto a sinistra la sandbox del server. Nella barra «Developers» in basso si apre il Workbench: scheda «Webhooks», pulsante «+ Add destination». Si apre la finestra «Create an event destination», con tre passi.
2. Passo «Select events»:
   - «Event destination scope»: «Your account» (predefinito);
   - «Payload style»: «Snapshot» (predefinito; cambiarlo toglie gli eventi già scelti);
   - «API version»: `2026-11-18.endive`, già proposta perché è la versione predefinita della sandbox (BIL-T01, punto 2, riga 1);
   - «Events»: nel campo «Find event by name or description…» si cerca e si spunta, uno per uno, ciascuno dei diciassette eventi di 05 §Endpoint: `checkout.session.completed`; `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`; `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`; `payment_intent.processing`, `payment_intent.payment_failed`; `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`; `charge.refunded`, `refund.updated`, `refund.failed`. Mai «Select all». Restano spenti quelli dal nome simile: `checkout.session.expired`, `customer.subscription.trial_will_end`, `invoice.payment_succeeded`, `payment_intent.succeeded`, `refund.created`, `charge.refund.updated`. Alla fine la scheda «Selected events» dice 17. «Continue».
3. Passo «Choose destination type»: «Webhook endpoint» (predefinito, accanto ad «Amazon EventBridge» e «Azure Event Grid»). «Continue».
4. Passo «Configure your destination»: il riepilogo deve dire «Events from: Your account», «Payload style: Snapshot», «API version: 2026-11-18.endive», «Listening to: 17 events». «Destination name»: il nome della sandbox, `server-test` o `server-prod`, al posto di quello proposto da Stripe. «Endpoint URL»: l'URL del server, scritto per intero. «Description»: vuota. Poi «Create destination». Un indirizzo che Stripe non accetta lo segnala sotto i pulsanti con «Invalid URL: …».
5. Si apre la pagina della destinazione: la schermata per R2 (R9) si fa qui, senza mostrare il segreto. Il segreto di firma (`whsec_…`) si legge in questa pagina: si copia nel gestore di password, nella voce della sandbox del server, e poi si scrive nel server con «File di ambiente dei server», BIL-T02 (R4, R11). Il nome esatto della voce del segreto si annota dalla schermata di R2.

**L'evento di prova (R3 e R5; in produzione R10 e R12).** Stripe non ha un pulsante che mandi un evento di prova a una destinazione: si fa nascere un evento vero nella sandbox del server, che Stripe consegna alle destinazioni iscritte a quel tipo. Nel Workbench della sandbox del server, scheda «Shell» (oppure la riga `foondaco/<sandbox> $` in fondo al Workbench):

```
stripe trigger charge.refunded
```

Atteso: `✔ Set up fixture for: payment_intent`, `✔ Set up fixture for: refund`, `✔ Trigger succeeded!`. Il comando crea nella sandbox un pagamento di prova con carta, senza cliente, e lo rimborsa. Nella scheda «Events» del Workbench compaiono `payment_intent.created`, `charge.succeeded`, `payment_intent.succeeded`, `refund.created`, `charge.refunded`, `refund.updated` e `charge.refund.updated` (prova in `sviluppo-joo`, A8). Fra questi, la destinazione è iscritta solo a `charge.refunded` e `refund.updated`: arrivano al server due consegne, tutte e due senza cliente (`"customer": null`), quindi il server le registra in `stripe_events` e non accoda `billing.sync` (BIL-006).

L'esito si legge nella pagina della destinazione (Workbench › «Webhooks» › la destinazione), scheda «Event deliveries»: ogni evento con «Delivered», «Pending» o «Failed»; cliccandolo, «Delivery attempts» mostra il codice HTTP di ogni tentativo. Sono i nomi della documentazione di Stripe (`https://docs.stripe.com/workbench/event-destinations`): quelli veri si annotano dalla schermata di R3.

- R3, prima di scrivere il segreto (il server ha ancora il segnaposto): le due consegne ricevono 400, perché la firma non torna.
- R5, dopo R4: di nuovo `stripe trigger charge.refunded`; le due consegne nuove ricevono 200.
- Le consegne fallite di R3 Stripe le può riprovare da sé: una riprova che arriva dopo R4 riceve 200, ed è giusto così. R6 controlla che dopo R4 non ci siano consegne fallite.

### BIL-T11

La fattura elettronica della piattaforma (05 BIL-016 e §Fattura elettronica; note del piano di BIL-T11). Nel Dashboard di Stripe non c'è niente di nuovo da impostare; il resto si fa nella console di Openapi, il fornitore SDI scelto il 15/12/2026, con l'API «Invoice» dal 16/12/2026 (l'API «SDI», provata per prima, è in via di dismissione: 05, piano rivisto di BIL-T11). Agisce l'utente, con il suo account; Claude annota gli esiti in `docs/verifiche/bil-t11-esito.md`. I nomi delle voci della console si annotano dalle schermate alla prima volta: se Openapi li cambia, valgono quelli che mostra, e si correggono qui.

#### 1. Stripe: gli eventi dei rimborsi (controllo, nelle sandbox dei server)

Le note di credito nascono da `charge.refunded`, `refund.updated` e `refund.failed`, già fra i 17 eventi della destinazione di BIL-T02 (punto 2). Nella sandbox di ciascun server: Workbench › «Webhooks» › la destinazione › il riepilogo dice «Listening to: 17 events», e nell'elenco ci sono i tre eventi. Se ne manca uno, si aggiunge alla destinazione con «Edit destination», senza toccare gli altri.

#### 2. Openapi: account, sandbox e azienda (utente, prima della prova manuale)

1. Account su `https://console.openapi.com`. Per un account con partita IVA la console la chiede: il 15/12/2026, prima della partita IVA della piattaforma (gennaio 2027), l'account è stato aperto come privato, che per il sandbox basta. Al passaggio alle chiavi reali l'account deve avere la partita IVA (da chiedere all'assistenza se un account privato si può trasformare o se ne serve uno nuovo).
2. Il sandbox: nella console (in italiano il 15/12/2026), «Preferenze» › «Sandbox», con il credito di prova, che lì si può anche cambiare: con l'API «SDI» il sandbox non lo controllava (con 0 € la prima prova manuale ha emesso lo stesso), quindi il caso del credito finito si vede solo in produzione. Le chiamate vanno a `https://test.invoice.openapi.com`; nessun documento del sandbox arriva allo SDI reale (risposta dell'assistenza del 16/12/2026, `docs/verifiche/bil-t11-esito.md`).
3. La configurazione dell'azienda (`POST /IT-configurations` dell'API «Invoice»), con `fiscal_id` uguale alla partita IVA di `invoicing.issuer.vatNumber` in `src/config/platform.ts`, il nome dell'emittente, un'email di servizio e `customer_invoice: true` (l'invio delle fatture; gli altri servizi spenti, e `legal_storage` su Invoice non c'è ancora). Openapi riconosce il cedente dall'`IdFiscaleIVA` della fattura: se il `fiscal_id` è un altro, ogni emissione risponde 403 («Permission denied for this fiscal_id» su Invoice; errore 389 «Missing configuration for fiscal Id» con l'API «SDI») e le righe restano in `error`. Openapi vuole `fiscal_id` ed email unici su tutta la sua piattaforma e non lascia cambiare l'email: si sceglie una casella che resti della piattaforma (non quella personale), e la si annota nel gestore di password. Nel sandbox, prima della partita IVA, la configurazione è a nome del codice fiscale dell'utente, e lo script della prova manuale mette il codice fiscale anche nell'`IdFiscaleIVA`. Claude prepara la chiamata; il token lo mette l'utente. **Fino alla partita IVA, per i server:** `src/config/platform.ts` ha partita IVA e codice fiscale provvisori (soli zeri). La configurazione con `fiscal_id` `00000000000` Openapi non la accetta: «This fiscal_id already exists» (422, errore 112, prova del 17/12/2026 con il passo `azienda-provvisoria` dello script), e un'emissione con i dati provvisori riceve 404. Fino alla partita IVA il server di test usa quindi il fornitore finto e la produzione non emette («File di ambiente dei server», BIL-T11), e la prova C06 del collaudo aspetta la partita IVA.

#### 3. Openapi: il token (utente)

Nella console, «Autenticazione»: in alto ci sono le due «API Key» dell'account (Prod e Sandbox), che non servono e non si copiano da nessuna parte. Sotto, «Lista Token Sandbox» › «+ Nuovo token» (al passaggio alle chiavi reali, «Lista Token Produzione» › «+ Nuovo token»). Nella finestra:

- il nome del token (per esempio `gestionale-sandbox`, `gestionale-produzione`);
- la scadenza, proposta a un mese: per i server la si porta a un anno al più, e la data si annota nel gestore di password;
- il solo servizio «Invoice», con tutte le sue voci (la freccia a destra le mostra): configurazione dell'azienda, invio, lettura e download delle fatture. Non «Fatturazione Elettronica SDI» (l'API in dismissione, usata per la prima prova) né «Legalinvoice», e non «Tutti gli scopes». I nomi delle voci si annotano qui alla prima creazione.

Il token compare nella lista: si copia con l'icona dei due fogli nel gestore di password, nella voce «Openapi sandbox» (poi «Openapi produzione»), e si scrive nei server con «File di ambiente dei server», BIL-T11; in locale, per la prova manuale, in un file di ambiente dell'utente fuori dal progetto (`docs/verifiche/bil-t11.md`, «Chi fa cosa»).

#### 4. Openapi in produzione (al passaggio alle chiavi reali, 09)

Credito nel portafoglio della console («Ricarica»): ogni documento costa (0,07 € il 24/11/2026); con il credito finito Openapi risponde 402 e il documento resta in errore, finché il credito non torna e un «ritenta» del pannello lo riemette. La configurazione dell'azienda del punto 2 si rifà in produzione, con la partita IVA vera, la stessa scritta in `src/config/platform.ts` al posto degli zeri provvisori.

**La numerazione delle fatture vere (09, passaggio alle chiavi reali).** Le emissioni del collaudo nel sandbox usano lo stesso contatore annuo (`sdi_document_counters`) delle fatture vere: senza un intervento, la prima fattura reale dell'anno avrebbe il numero «documenti del collaudo + 1», un buco all'inizio della serie fiscale. Al passaggio, da confermare con il commercialista e solo dopo la cancellazione dei negozi del collaudo (`admin:purge-test-shops`), Claude prepara e l'utente lancia sul server di produzione, con le credenziali del proprietario (`migrate`), due controlli e un aggiornamento: nessuna riga non `rejected` di `sdi_invoices` con `document_date` nell'anno in corso (altrimenti ci si ferma, perché l'indice unico sul numero per anno rifiuterebbe i numeri già usati); poi `last_number = 0` per la riga dell'anno in `sdi_document_counters`, e la sua rilettura. Se il passaggio cade in un anno diverso da quello del collaudo, il contatore dell'anno nuovo parte già da 1 e non serve nulla.

#### 5. Un documento da emettere a mano (avviso `document_not_composed`)

L'avviso `document_not_composed` (05, passo 6 di `billing.sync`, R14) dice che un pagamento o un rimborso non ha prodotto il suo documento, perché le righe della fattura Stripe non si compongono. Il documento si emette a mano, ma il numero non si sceglie a caso: deve venire dal contatore annuo, altrimenti il contatore potrebbe darlo più tardi a un altro documento dello stesso anno e la numerazione non sarebbe più univoca.

1. Claude prepara, e l'utente lancia sul server (con le credenziali del proprietario, `migrate`), una transazione che prenota il numero: `SELECT public.sdi_document_number_next(<anno di oggi>)`, confermata con il commit. Il numero stampato esce dal contatore e nessun altro documento lo avrà.
2. Il documento si emette con quel numero e la data di oggi, presso Openapi (con lo script della prova manuale adattato da Claude, o dalla console), con la fattura Stripe dell'avviso come riferimento nella causale.
3. Numero, data, fattura Stripe e id del documento presso Openapi si annotano nel gestore di password o nel registro delle operazioni, finché il pannello (ADM-T03) non avrà una funzione per farlo.

## Monitoraggio (OPS-T04)

Specifica: 08, OPS-010, OPS-011 e OPS-012, con le note del piano di OPS-T04. Lista di controllo: `docs/verifiche/ops-t04.md`, le cui righe (C1–C13 sul server di test, D1–D8 in produzione) sono le sigle usate qui. Esiti: `docs/verifiche/ops-t04-esito.md`. Il DSN di Sentry nei file di ambiente: «File di ambiente dei server», OPS-T04.

**Ordine.** Sul server di test, con l'immagine del ramo: C1, le righe di C2, C3 (fermo dei rilasci, spinta del ramo, rilascio del ramo), il controllo di C2, poi C4–C13. Il controllo di C2 viene dopo il rilascio perché `check-sentry-dsn.sh` arriva in `/srv/app/infra` con l'immagine del ramo; le righe invece vanno scritte prima, così l'app e il worker del ramo partono già con il DSN. In produzione, dopo l'unione: le righe di D1 prima del rilascio `v*`, D2 (via il fermo, rilascio di `main` sul server di test, poi `v*`), il controllo di D1 (lo script arriva con l'immagine del `v*`), poi D3–D8.

Valori (non segreti):

| Cosa | Server di test | Produzione |
|---|---|---|
| Dominio | `foondaco.it` | `foondaco.com` |
| `<casuale>` del controllo `verifica-` (scelto il 18/12/2026) | `zamyegihfitb`: `https://verifica-zamyegihfitb.foondaco.it/` | `dazjseuoyhcm`: `https://verifica-dazjseuoyhcm.foondaco.com/` |

### Sentry (C1, utente)

1. Account su `https://sentry.io`. **L'organizzazione si crea con i dati nell'Unione europea** («Data Storage Location»: European Union): la regione non si cambia più. Il nome dell'organizzazione sia neutro (senza dati personali): finisce negli indirizzi del sito di Sentry.
2. Un progetto, piattaforma **Next.js**, per app, worker e browser, sui due server: gli ambienti `test` e `prod` li distingue `APP_ENV`. L'avviso proposto alla creazione («Alert me on every new issue», per email) va bene.
3. Nelle impostazioni del progetto, «Security & Privacy»: «Prevent Storing of IP Addresses» acceso, «Data Scrubber» acceso, «Use Default Scrubbers» acceso. Sono una seconda difesa: i filtri veri stanno nel codice (`src/lib/sentry-scrub.ts`).
   Nella stessa pagina, «Advanced Data Scrubbing» › «Add Rule»: metodo «Remove», tipo «Anything», origine `$user.geo.**`, poi «Save». Sentry ricava città, regione e paese dall'indirizzo da cui arriva ogni evento, anche con «Prevent Storing of IP Addresses» acceso e anche se il browser chiede di non farlo (`infer_ip: "never"`): senza la regola, negli errori del browser resta il luogo di chi visita il sito (C8 del 18/12/2026). La regola vale solo per gli eventi che arrivano dopo.
4. Il DSN: impostazioni del progetto › «Client Keys (DSN)» › il DSN della chiave predefinita. Si copia nel gestore di password, nella voce «Sentry DSN», e nella copia sigillata (OPS-009); da lì nei file di ambiente («File di ambiente dei server», OPS-T04). La forma è `https://<chiave>@o<numero>.ingest.de.sentry.io/<numero>`: con `ingest.de` la regione è quella giusta. Voce «Sentry DSN» creata il 18/12/2026; nella copia sigillata dal 19/12/2026.

Detta a Claude una risposta per voce: la regione è l'Unione europea, il progetto esiste, le tre impostazioni sono accese, la regola `$user.geo.**` c'è. Le schermate non devono mostrare il DSN.

### Il timer `host-metrics` (C4, D3, Claude)

`infra/scripts/host-metrics.sh`, ogni 5 minuti: misura l'uso del disco di `/var/lib/docker` (`df`) e della memoria (`/proc/meminfo`, `MemAvailable`) e lo registra in `ops_host_metrics` con `ops:record-host-metrics`, attraverso `/srv/app/dc run --rm --no-deps -T migrate`, dentro il blocco dei backup (`DC_LOCKED=1`): se un backup tiene il blocco per più di 4 minuti, la misura si salta con un avviso. Il controllo `disk` di `/api/health/deep` fallisce se l'ultima misura ha più di 60 minuti o il disco è oltre l'80 %. **Limite noto:** un backup, o sul server di test la copia specchio delle 5:30 (`backup-mirror.sh`, che tiene il blocco per tutta la copia, fino a 3 ore), che tiene il blocco per più di circa 55 minuti fa saltare abbastanza misure da far fallire `disk`, anche con il disco in ordine: il controllo approfondito di UptimeRobot manda un avviso falso. Oggi le copie durano meno di un minuto (la prima copia completa 28 minuti, il 10/12/2026); da rivedere se backup o copie diventano così lunghi, per esempio con la misura fuori dal blocco. Come `deploy`, un comando alla volta (in produzione `prod` al posto di `test`):

```bash
ssh test install -m 644 /srv/app/infra/systemd/host-metrics.service /srv/app/infra/systemd/host-metrics.timer .config/systemd/user/
ssh test cmp /srv/app/infra/systemd/host-metrics.service .config/systemd/user/host-metrics.service
ssh test cmp /srv/app/infra/systemd/host-metrics.timer .config/systemd/user/host-metrics.timer
ssh test systemctl --user daemon-reload
ssh test systemctl --user enable --now host-metrics.timer
ssh test systemctl --user list-timers host-metrics.timer
ssh test df --output=target,pcent /var/lib/docker
ssh test free -m
ssh test journalctl --user -u host-metrics.service -n 5 --no-pager
```

- I due `cmp`: nessuna uscita.
- `list-timers` mostra `host-metrics.timer`, con la prossima esecuzione entro 5 minuti.
- `df` dice su quale file system sta `/var/lib/docker` (sui due server `/`, il disco della VPS) e la sua percentuale.
- Entro 10 minuti il registro ha la riga «Registrato: disco N%, memoria M%.», con N uguale alla percentuale di `df` e M vicino a `(total - available) / total` di `free`, arrotondato.

Un aggiornamento delle due unità si installa con gli stessi comandi.

### Il controllo approfondito (C5, C6, D4, D5, Claude)

`ssh test bash /srv/app/infra/scripts/check-health-deep.sh` (in produzione `prod`). Legge `HEALTH_TOKEN` e `PUBLIC_BASE_DOMAIN` da `app.env` e chiama `https://app.<dominio>/api/health/deep` tre volte: senza token (atteso 401), con l'header `x-health-token` (200) e con il parametro `k` (200). Stampa solo i codici, e con un 503 i nomi dei controlli falliti; il token non passa dalla riga di comando di `curl`. Esce con 0 solo con 401, 200 e 200.

Con `--prova-sentry` fa anche una quarta chiamata, con il token e `?sentry=prova`: l'app lancia l'errore di prova (atteso 500), che in Sentry arriva come «SentryTestError: Prova di Sentry (app, OPS-T04): [filtrato], codice [filtrato], /invito/[filtrato]». Con l'opzione esce con 0 solo con 401, 200, 200 e 500: un 200 alla quarta chiamata vuol dire che l'errore di prova non è partito.

In produzione (D4) la risposta è 200 solo se ci sono anche una prova di ripristino riuscita da meno di 40 giorni e una copia specchio riuscita da meno di 48 ore. La prima prova di ripristino è dell'11/12/2026: se D4 si fa dopo il 20/01/2027 circa, prima si fa la prova mensile («Prova di ripristino mensile», M1–M18).

La notte del passaggio all'ora solare (l'ultima domenica di ottobre) `backup` può fallire finché non finisce il backup completo, se il completo dura più di un'ora in più del differenziale del sabato: è un falso allarme noto (08, limiti noti di OPS-T04). Oggi i backup durano pochi minuti.

### Le prove di Sentry nel worker e nel browser (C7, C8)

- **Worker (Claude).** `ssh test /srv/app/dc kill -s SIGUSR2 worker`, poi `ssh test /srv/app/dc ps worker`: il worker resta acceso, con lo stesso container e senza riavvii. In Sentry arriva «SentryTestError: Prova di Sentry (worker, OPS-T04): …», con `[filtrato]`.
- **Errori di pg-boss nel worker.** Con il database fermo pg-boss segnala lo stesso errore ogni 2 secondi per coda. A Sentry ne arriva uno ogni 10 minuti, come «PgBossError: <messaggio>», con i tag `queue` e `code` quando ci sono; in «Additional Data», `similarErrorsSkipped` dice quanti errori uguali sono stati saltati dall'invio precedente. Nel registro del worker (`/srv/app/dc logs worker`) restano tutti.
- **Promessa rifiutata senza gestione nel worker.** Il worker scrive «Worker: promessa rifiutata senza gestione, arresto (dettagli in Sentry).», manda l'errore a Sentry come fatale ed esce con 1; Docker lo riavvia (`restart: unless-stopped`).
- **Browser (utente).** Apre `https://app.foondaco.it/accedi`, guarda il sorgente della pagina (Ctrl+U) e cerca `sentry-dsn`: risponde «sì» se c'è, senza copiarne il valore. Poi apre gli strumenti per sviluppatori (F12), scheda «Console», incolla la riga della lista di controllo (C8) e preme Invio. In Sentry arriva l'errore del browser, con `[filtrato]` al posto dell'email, del numero e del token.

### Il controllo esterno: UptimeRobot (C9–C13, D6, utente)

Piano **Solo** (10 controlli, ogni 60 secondi), scelto il 17/12/2026. Gli avvisi sul telefono arrivano con **Telegram** (scelta dell'utente del 19/12/2026: sul suo Android le notifiche dell'app di UptimeRobot non si attivano, e la richiesta all'assistenza è aperta). Telegram si collega una volta sola all'account: «Integrations & API» nel menu a sinistra › Telegram › il collegamento o il codice QR aperto sul telefono › «Avvia» nella chat del robot di UptimeRobot; nell'elenco delle integrazioni compare «Telegram integration #1». Se un giorno l'app funzionerà, si potrà aggiungere anche lei («Notifications & reports» › «Push notifications»). Per ciascun dominio cinque controlli di tipo «HTTP(s)», intervallo 60 secondi, regione Europa, avviso dopo 1 minuto (qui sotto, «Gli avvisi»):

| Nome del controllo | Indirizzo | Impostazioni in più |
|---|---|---|
| `<dominio> sito` | `https://<dominio>/api/health` | — |
| `<dominio> app` | `https://app.<dominio>/api/health` | — |
| `<dominio> admin` | `https://admin.<dominio>/api/health` | — |
| `<dominio> approfondito` | `https://app.<dominio>/api/health/deep?k=<HEALTH_TOKEN>` | il token si copia dalla nota del gestore di password, solo il valore (qui sotto); le schermate di questo controllo non devono mostrare l'indirizzo, e nemmeno quelle dell'elenco finché il controllo non ha il suo nome (qui sotto) |
| `<dominio> verifica` | `https://verifica-<casuale>.<dominio>/` | «Up HTTP Status Codes» solo `404`; controllo dei certificati («SSL errors» e scadenza) acceso |

Il controllo `verifica-` chiede un sottodominio che non è un negozio: l'app risponde 404 con il certificato jolly (`*.<dominio>`), e così prova Caddy, il certificato jolly e il proxy dell'app senza dipendere da un negozio. Un 200 vuol dire che il sottodominio è diventato un negozio, o che Caddy risponde da solo: il controllo va «Down».

**Il token per il controllo approfondito.** È `HEALTH_TOKEN` di quel server: si copia dalla nota `app.env e worker.env · test` (in produzione `app.env e worker.env · prod`) del gestore di password, dove sta dal FON-T07b (punto 1 di «File di ambiente dei server»), e si incolla nel campo dell'indirizzo di UptimeRobot, subito dopo `k=`. Così non si stampa sul server. Si copia **solo il valore**, senza `HEALTH_TOKEN=`: un doppio clic sul valore, che è esadecimale, seleziona lui solo. Con la riga intera l'indirizzo diventerebbe `…?k=HEALTH_TOKEN=…`: l'app risponderebbe 401 e il controllo resterebbe «Down».

**Se il token cambia** (per esempio perché è finito in una schermata, come il 19/12/2026 sul server di test: C9 di `docs/verifiche/ops-t04-esito.md`), si fa tutto nell'ordine qui sotto, con i passi 2, 3 e 4 uno dopo l'altro (seconda revisione di OPS-T04, 20/12/2026):

1. **Il token nuovo, su yoo (utente).** Nel tuo terminale di yoo, non sul server: `printf 'HEALTH_TOKEN=%s\n' "$(openssl rand -hex 32)"`. Copia la riga stampata; nella nota `app.env e worker.env · <server>` sostituisci la riga `HEALTH_TOKEN=…` con quella nuova, salva, riapri la nota e controlla che la riga sia una sola e intera. Poi `clear`. Se ci si ferma qui, la nota ha già il token nuovo e il server ancora quello di prima, con cui UptimeRobot resta «Up»: si riprende dal passo 2 appena si può (terza revisione).
2. **`app.env` e l'app ricreata (utente).** Come `deploy`: `ssh -t test-admin sudo -iu deploy` (in produzione `prod-admin`), poi, un comando alla volta:

   ```bash
   hostname                      # srv2155002 per il test, srv1874119 per la produzione
   whoami                        # deploy
   umask 077
   set +o history
   unset HISTFILE
   grep -v '^HEALTH_TOKEN=' /srv/app/env/app.env > /srv/app/env/app.env.nuovo
   read -rs V && >> /srv/app/env/app.env.nuovo printf 'HEALTH_TOKEN=%s\n' "${V#HEALTH_TOKEN=}" && unset V        # HEALTH_TOKEN, dalla nota
   ```

   Dopo il `read -rs V` il terminale aspetta: incolli la riga `HEALTH_TOKEN=…` della nota (non si vede) e premi Invio; va bene anche il solo valore. Poi, anche queste insieme:

   ```bash
   true                          # riga di sicurezza: se il terminale aspetta ancora il token, la prende al suo posto
   grep -qxE 'HEALTH_TOKEN=[0-9a-f]{64}' /srv/app/env/app.env.nuovo || echo 'forma del token sbagliata'
   test "$(grep '^HEALTH_TOKEN=' /srv/app/env/app.env.nuovo)" != "$(grep '^HEALTH_TOKEN=' /srv/app/env/app.env)" || echo 'token uguale a quello di prima'
   test "$(grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo)" = 23 && grep -qxE 'HEALTH_TOKEN=[0-9a-f]{64}' /srv/app/env/app.env.nuovo && test "$(grep '^HEALTH_TOKEN=' /srv/app/env/app.env.nuovo)" != "$(grep '^HEALTH_TOKEN=' /srv/app/env/app.env)" && mv /srv/app/env/app.env.nuovo /srv/app/env/app.env && echo 'app.env: fatto'
   stat -c '%U %a' /srv/app/env/app.env | grep -vx 'deploy 600'
   ls /srv/app/env/ | grep nuovo
   echo 'fine'
   ```

   Atteso: «app.env: fatto», poi subito «fine». La prima riga non fa niente: serve se il blocco arriva mentre il terminale aspetta ancora il token, per esempio dopo un valore incollato senza Invio; allora il `read` prende lei e compare «forma del token sbagliata» (terza revisione). Il secondo e il terzo comando controllano il valore prima che il file vero cambi: 64 caratteri esadecimali, come li stampa il passo 1, e diverso da quello di prima. Così si fermano un Invio dato senza aver incollato, la password di `sudo` rimasta negli appunti e una nota non salvata al passo 1; nessuno dei due stampa il token. Senza «fatto» il file vero non è cambiato e `app` **non** si ricrea: `rm -f /srv/app/env/app.env.nuovo`, poi si rifanno da `umask 077` i due blocchi, `read -rs V` compreso (con «token uguale a quello di prima», prima si ricontrolla la nota del passo 1). Se «token uguale a quello di prima» torna anche con la nota ricontrollata: `rm -f /srv/app/env/app.env.nuovo`, `exit`, e lo si dice a Claude, senza rifare i blocchi. Il controllo del passo 3 distingue i casi: un 401 anche con l'header e con `k` vuol dire che il file ha già il token nuovo, da un giro precedente arrivato a «fatto», e manca solo la ricreazione (si rientra come `deploy` e si lancia il solo blocco dell'`up`, qui sotto); un 200 vuol dire che l'app usa già il token del file, perché la nota non ha il token nuovo oppure perché il cambio era già finito, e si decide con Claude (verifica finale di OPS-T04). Se non compare né «fatto» né uno dei due messaggi, il conteggio delle righe non è 23: dopo `rm -f` si scrive `exit` e lo si dice a Claude, senza rifare i blocchi (terza revisione). Se dopo «fatto» compare un permesso diverso da `deploy 600`: `chmod 600 /srv/app/env/app.env`, e lo stesso `stat` non stampa più niente. Se dopo «fatto» compare il nome di un altro file `.nuovo` (rimasto da un'altra procedura): si va avanti con il blocco qui sotto, e il nome si dice a Claude al passo 3, senza cancellarlo. Con «fatto», l'app rilegge il file solo se il container si ricrea:

   ```bash
   /srv/app/dc up -d --force-recreate app
   exit
   ```

   Se è in corso un rilascio o un backup, `dc` scrive «dc: aspetto il blocco … (rilascio o backup in corso), al più 600 secondi.» e aspetta: non si interrompe, e `exit` si scrive solo quando il comando è finito. Se dopo l'attesa scrive «… occupato da più di 600 secondi …», questo comando non ha ricreato l'app: lo si rilancia subito (`dc` riprende ad aspettare), poi `exit` e il passo 3. Se nel frattempo è finito un rilascio, l'app ha già il token nuovo, e il passo 3 lo mostra.

3. **Il controllo (Claude).** `ssh test bash /srv/app/infra/scripts/check-health-deep.sh` (in produzione `prod`). Atteso: «senza token: 401», 200 con l'header e con il parametro `k`, poi «riuscito». Un 502 subito dopo la ricreazione vuol dire che l'app sta ancora partendo: si aspetta mezzo minuto e si rilancia. Un 503 al posto di un 200 prova comunque il token: l'app l'ha accettato e ha trovato un guasto vero, scritto fra parentesi, che si guarda a parte; un 401 con il token no. Un 401 anche con l'header e con `k` vuol dire che l'app ha ancora il token di prima, perché il container non si è ricreato: l'utente rientra come `deploy`, rifà `/srv/app/dc up -d --force-recreate app` ed `exit`, e Claude rilancia il controllo (terza revisione). Fuori da un compito Claude non usa `ssh`: lo stesso comando lo lancia l'utente nel suo terminale e detta a Claude le righe che stampa, che non contengono il token.
4. **UptimeRobot, subito dopo «riuscito» o un 503 (utente).** «…» › «Edit» sulla riga di `<dominio> approfondito`: nell'indirizzo si sostituisce quello che c'è dopo `k=` con il valore nuovo, copiato dalla nota come qui sopra, poi «Save changes». Nell'elenco il controllo deve chiamarsi ancora `<dominio> approfondito`: se al suo posto compare l'indirizzo, si rimette il nome («I nomi dei controlli», qui sotto) prima di qualunque schermata. Entro un paio di minuti il controllo torna «Up». Dal passo 2 fino a qui il controllo riceve 401 e va «Down», con un avviso (in produzione anche su Telegram): è atteso, e per questo i passi 2–4 si fanno di seguito; finché è «Down», un guasto vero non manda avvisi nuovi. Dopo un 503 al passo 3, invece, il controllo resta «Down» anche con il token nuovo, finché il guasto non è risolto: lo si dice a Claude con il motivo che mostra UptimeRobot (503, non 401), senza schermate. Dopo «riuscito», se dopo 3 minuti il controllo non è ancora «Up», ci si ferma e lo si dice a Claude, senza schermate: di solito nell'indirizzo c'è un valore diverso da quello della nota.
5. **Per ultima, la copia fuori linea (OPS-009, utente e Claude).** L'utente scrive la riga nuova nella copia sigillata e risponde «fatto», e Claude annota la data in «Copia fuori linea di `app.env`…». Se il token cambia fuori da un compito, la data la annota il primo compito di yoo che segue.

**I nomi dei controlli.** Il modulo «New monitor» non ha un campo per il nome: UptimeRobot chiama il controllo con il suo indirizzo, e così nell'elenco (e negli avvisi) quello approfondito mostra il token. Subito dopo «Create monitor», prima di qualunque schermata, si apre «…» › «Edit» sulla riga del controllo e si scrive il nome della tabella; lo stesso per gli altri. Sul server di test il 19/12/2026 una schermata dell'elenco ha mostrato il token in chat, e `HEALTH_TOKEN` si è dovuto cambiare (`docs/verifiche/ops-t04-esito.md`, C9).

**Gli avvisi.** Per ogni controllo («…» › «Edit» sulla sua riga, poi «Save changes» in fondo):
- «How will we notify you?»: «E-mail» acceso con «Delay notification» a 1 minuto (l'icona con le due frecce accanto a «No delay, no repeat»; dopo il salvataggio la riga dice «Wait 1 min, no repeat»); «SMS message» e «Voice call» spenti, perché consumano crediti; «Push» spento finché le notifiche dell'app non funzionano;
- scheda «Integrations & Team», in basso «Connect integrations»: «Telegram integration #1» spuntata, con lo stesso «Delay notification» a 1 minuto («Wait 1 min, no repeat»). Solo in produzione: dal server di test si toglie (C13);
- «Location to monitor from»: solo «Europe». «Advanced settings» › «HTTP method»: `GET`.

**Produzione (D6, utente).** I cinque controlli di `foondaco.com`, come nella tabella, con il nome dato subito («I nomi dei controlli») e gli avvisi come qui sopra, Telegram compreso. Poi si apre uno dei cinque, quello senza token (`foondaco.com verifica`), e si clicca «Test Notification» in alto a destra: su Telegram arriva un messaggio di prova. A Claude si detta una risposta per controllo, per esempio «`foondaco.com app`: Up, e-mail e Telegram con Wait 1 min», e l'ora del messaggio di prova. Niente schermate degli avvisi né di Telegram: quello del controllo approfondito può contenere il token.

**Server di test, dopo le prove (C13).** I cinque controlli di `foondaco.it` restano, ma con il solo avviso per email: gli spegnimenti del server di test non devono suonare sul telefono. L'integrazione di Telegram resta nell'account, per la produzione.

## Strumenti sull'host

### OPS-T01b

`rclone`, **solo sul server di test**, per la copia specchio dei backup («PostgreSQL e backup», OPS-T01b). La versione è la **1.76.0**, dal pacchetto `.deb` ufficiale di rclone.org: Ubuntu 26.04 ha la 1.60.1, e serve la 1.75.1 o successiva (08, OPS-008, «Versione di `rclone` e regioni»). Gli script dello specchio si fermano con una versione più vecchia. Impronta SHA-256 del pacchetto `rclone-v1.76.0-linux-amd64.deb`, letta l'8/12/2026 nel file `SHA256SUMS` del rilascio: `9db7ee9b725bce7cdd195b9183449a4c6fb93cad3e6578e70b87c0bc7f6062e9`.

**Installazione (C1, utente, con `admin-personale`).** `ssh test-admin`, poi, un comando alla volta:

```bash
hostname                                       # srv2155002
cd "$(mktemp -d)"
curl -fsSLO https://downloads.rclone.org/v1.76.0/rclone-v1.76.0-linux-amd64.deb
curl -fsSLO https://downloads.rclone.org/v1.76.0/SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS  # rclone-v1.76.0-linux-amd64.deb: OK
sha256sum rclone-v1.76.0-linux-amd64.deb       # 9db7ee9b…62e9, la stessa impronta di qui sopra
sudo dpkg -i rclone-v1.76.0-linux-amd64.deb
sudo apt-mark hold rclone
rclone version                                 # prima riga: rclone v1.76.0
rm rclone-v1.76.0-linux-amd64.deb SHA256SUMS
cd && exit
```

- `sha256sum --check` scrive anche un avviso sulle righe «improperly formatted»: sono le righe della firma PGP del file, e non contano. Conta solo la riga `rclone-v1.76.0-linux-amd64.deb: OK`. Se dice `FAILED`, o le due impronte sono diverse, non si installa: lo si dice a Claude.
- `sudo` chiede la password di `admin-personale`.
- `apt-mark hold` impedisce ad `apt` di sostituire il pacchetto con quello di Ubuntu.

Poi, come `deploy` (C1, ultima parte): `ssh -t test-admin sudo -iu deploy`, `rclone version` (prima riga `rclone v1.76.0`), `exit`. Schermata a Claude.

**Aggiornamento.** Una versione nuova la decide un compito di yoo: legge il registro delle modifiche di `rclone` dalla versione installata, cambia la versione e l'impronta qui, e l'utente rifà l'installazione con il pacchetto nuovo, togliendo prima il blocco con `sudo apt-mark unhold rclone`.

### COL-T01

Da COL-T01 (09, C19 e note del piano di COL-T01). Le sigle P3, P6, R8, … sono le righe di `docs/verifiche/col-t01.md`; gli esiti vanno in `docs/verifiche/col-t01-esito.md`.

**k6.** Si installa **solo sul server di test**, per il test di carico di C19 (08, OPS-045). La versione è la **2.4.0**, l'ultima stabile su GitHub (pubblicata il 12/11/2026), dal pacchetto `.deb` ufficiale della pagina delle release di `grafana/k6`. L'impronta SHA-256 di `k6-v2.4.0-linux-amd64.deb`, letta il 24/12/2026 nel file `k6-v2.4.0-checksums.txt` del rilascio, è `25f2817218a45f3d9182e3302b09fb0fc1c138811b1314b36549121f1c79b84f`.

**Installazione (P6, utente, con `admin-personale`).** `ssh test-admin`, poi, un comando alla volta:

```bash
hostname                                                  # srv2155002
cd "$(mktemp -d)"
curl -fsSLO https://github.com/grafana/k6/releases/download/v2.4.0/k6-v2.4.0-linux-amd64.deb
curl -fsSLO https://github.com/grafana/k6/releases/download/v2.4.0/k6-v2.4.0-checksums.txt
sha256sum --check --ignore-missing k6-v2.4.0-checksums.txt   # k6-v2.4.0-linux-amd64.deb: OK
sha256sum k6-v2.4.0-linux-amd64.deb                       # 25f28172…b84f, la stessa impronta di qui sopra
sudo dpkg -i k6-v2.4.0-linux-amd64.deb
sudo apt-mark hold k6
k6 version                                                # k6 v2.4.0 …
apt-mark showhold                                         # k6
rm k6-v2.4.0-linux-amd64.deb k6-v2.4.0-checksums.txt
cd && exit
```

- Conta solo la riga `k6-v2.4.0-linux-amd64.deb: OK`. Se dice `FAILED`, o le due impronte sono diverse, non si installa: lo si dice a Claude.
- `sudo` chiede la password di `admin-personale`.
- `apt-mark hold` impedisce ad `apt` di sostituire il pacchetto con uno di un'altra provenienza.

Poi Claude, come `deploy`: `ssh test k6 version` (`k6 v2.4.0`).

**Il test di carico (P7, R8).** Lo script è `tests/load/c19.js`. Legge da sé `/srv/app/env/load-test.env`, che scrive l'utente come `deploy` (`umask 077`, permessi 600) con quattro righe: `LOAD_TEST_EMAIL`, `LOAD_TEST_PASSWORD`, `LOAD_TEST_TOTP_SECRET` (la «Chiave segreta» mostrata all'attivazione del TOTP) e `LOAD_TEST_SHOP` (lo slug del negozio di prova del carico, creato dal pannello del server di test). Lo script entra una volta sola, in `setup()`, e non stampa mai i valori del file. Claude lo copia con `scp tests/load/c19.js test:/home/deploy/c19.js` e, senza rilasci in corso sul server di test, lo lancia con `ssh test "k6 run --quiet --no-color --summary-trend-stats 'avg,med,p(90),p(95),p(99),max' /home/deploy/c19.js"` (20 utenti, la salita dello script). Se il p95 delle pagine non è sotto 500 ms, rilancia lo stesso comando con `--vus N --duration 3m` prima del percorso dello script, con N = 15, poi 10, poi 5, fino al primo livello che passa: è il numero di utenti da annotare (OPS-045). `--quiet` toglie la barra di avanzamento, che allunga l'uscita fino a far tagliare il riepilogo; `--summary-trend-stats` aggiunge il p99, che k6 da sé non stampa. Alla fine (Z4) l'utente cancella `load-test.env` e Claude cancella lo script e il negozio del carico.

**Aggiornamento di k6.** Una versione nuova la decide un compito di yoo: cambia la versione e l'impronta qui, e l'utente rifà l'installazione con il pacchetto nuovo, togliendo prima il blocco con `sudo apt-mark unhold k6`.

**L'indirizzo esente dai limiti di accesso (P3).** Durante il collaudo le prove automatiche entrano molte volte dal computer dell'utente, e i limiti di accesso per IP (03, ACC-004) le fermerebbero. Per questo `app.env` di **produzione** ha una riga in più, `AUTH_RATE_LIMIT_TEST_ALLOW_IP`, finché Stripe è in modalità test: lo schema la accetta in produzione solo con la chiave Stripe di prova, e con le chiavi reali l'app non partirebbe. Si toglie nel passaggio alle chiavi reali (09, «Pulizia dopo il collaudo»).

La variabile ammette un solo indirizzo, e un IPv6 vale per il suo /64. L'indirizzo si legge dal terminale di yoo:

```bash
curl -6 -s https://api64.ipify.org; echo     # se risponde, vale questo: i domini di produzione hanno il record AAAA
curl -4 -s https://api.ipify.org; echo       # solo se il primo non risponde
```

Se l'indirizzo cambia a metà collaudo (un altro collegamento, un nuovo prefisso dal fornitore), le prove si fermano con troppe richieste: si riscrive la riga.

La riga la scrive l'utente con `ssh prod`, come `deploy`, un comando alla volta:

```bash
hostname                                                  # srv1874119
umask 077
set +o history
grep -v '^AUTH_RATE_LIMIT_TEST_ALLOW_IP=' /srv/app/env/app.env > /srv/app/env/app.env.nuovo
read -r IP && printf 'AUTH_RATE_LIMIT_TEST_ALLOW_IP=%s\n' "$IP" >> /srv/app/env/app.env.nuovo && unset IP   # incolla l'indirizzo, poi Invio
stat -c '%U %a %n' /srv/app/env/app.env.nuovo             # deploy 600
grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo # 24
[ "$(grep -cvE '^[[:space:]]*(#|$)' /srv/app/env/app.env.nuovo)" = 24 ] && mv /srv/app/env/app.env.nuovo /srv/app/env/app.env && echo 'app.env: fatto'
exit
```

Poi Claude ricrea solo l'app, che legge la variabile alla partenza: `ssh prod /srv/app/dc up -d --force-recreate app`, e controlla `https://app.foondaco.com/api/health`. Finché la riga c'è, `check-env-app.sh` sul server di produzione si ferma con «app.env AUTH_RATE_LIMIT_TEST_ALLOW_IP: non è nell'esempio»: è atteso. `deploy.sh` invece accetta il nome in più, quindi i rilasci non si fermano.

**Nel passaggio alle chiavi reali** la riga si toglie con lo stesso blocco, senza la riga di `read` e con il conteggio a 23 (anche nella condizione dell'ultima riga); poi Claude ricrea l'app.

## Dipendenze e intestazioni di sicurezza (OPS-T09)

### OPS-T09

Da OPS-T09 (08 OPS-040, OPS-041, OPS-042; note del piano di OPS-T09). Le sigle C1, D3, … sono le righe di `docs/verifiche/ops-t09.md`; gli esiti vanno in `docs/verifiche/ops-t09-esito.md`.

**Le intestazioni di sicurezza (OPS-040).** Le scrive l'app, non Caddy: `src/proxy.ts`, con i valori preparati da `src/server/ops/security-headers.ts`, su ogni pagina e risposta di Next.js che passa dal proxy (tutte tranne `/_next/static/…` e `/_next/image`). Restano senza le risposte che il proxy dà da sé, come in NEG-T04: i 403 e i 404 senza corpo, per esempio un sottodominio senza negozio, e il 302 di `/gestione`; e la pagina 500 di Next.js quando il proxy stesso va in errore (per esempio il database irraggiungibile su un sottodominio di negozio). Sono `Content-Security-Policy`, con un nonce nuovo a ogni richiesta, `X-Content-Type-Options`, `Referrer-Policy` e `Permissions-Policy`. `Strict-Transport-Security` resta di Caddy («Caddy e certificati»), e il Caddyfile non cambia.
- La CSP ammette, oltre al sito stesso: le immagini dell'archivio dei file (da `S3_ENDPOINT` e `S3_BUCKET`), l'invio degli errori del browser all'indirizzo d'ingestione di Sentry (da `SENTRY_DSN`, senza la chiave) e le pagine di Stripe (Checkout, portale clienti, fatture) come destinazione dei moduli.
- I valori vengono dall'ambiente di `app`, letto a ogni richiesta: un bucket o un DSN cambiati valgono dopo la ricreazione di `app`. Con il DSN segnaposto l'invio a Sentry non è ammesso, e non serve.
- Un servizio esterno nuovo nelle pagine (uno script, un'immagine, un carattere, una chiamata dal browser) va aggiunto al modulo, con un compito: altrimenti il browser lo blocca, e nella console compare un messaggio con «Content Security Policy» o «Refused to».
- Il controllo sui server lo fa Claude, con `curl` dal suo computer (C2, C3 e D4): le intestazioni non contengono segreti. L'indirizzo d'ingestione di Sentry lo confronta con quello della pagina senza stamparlo, e risponde «sì» o «no».

**I cookie (OPS-041).** Non cambiano: erano già `__Host-`, `Secure`, `HttpOnly` e `SameSite=Lax`. OPS-T09 aggiunge solo la prova end-to-end che legge ogni `Set-Cookie` dei login e delle uscite (`tests/e2e/cookies.spec.ts`). Un difetto trovato lì è una correzione di joo (`docs/due-postazioni.md`, OPS-T09).

**Il controllo delle dipendenze nella CI (OPS-042).** Nel job `controlli` di `.github/workflows/ci.yml`, subito dopo l'installazione, il passo «Vulnerabilità delle dipendenze» lancia `pnpm audit --prod --audit-level high`. È rosso se una dipendenza che va in produzione ha una vulnerabilità alta o critica conosciuta. Le dipendenze di sviluppo non contano: il 21/12/2026 tre segnalazioni di `cross-spawn`, che valgono solo su Windows, toccano solo quelle. Che cosa si fa quando è rosso lo dice `docs/due-postazioni.md`, «Pull request automatiche delle dipendenze»: prima l'aggiornamento di sicurezza, se esiste; altrimenti un'eccezione.

**Un'eccezione (utente, con Claude).** Sta in `pnpm-workspace.yaml`, sotto `audit.ignore`, mai nel comando di `ci.yml` né in `.npmrc`: pnpm 12 la legge solo da lì (esito del [VERIFICA] di OPS-T09, A3). Claude legge nel registro della CI l'id della vulnerabilità (`GHSA-…`) e il pacchetto, e scrive all'utente il testo da incollare, con la data e il motivo. L'utente:
1. Sul sito di GitHub apre il repository, poi il file `pnpm-workspace.yaml` sul ramo `main`, e clicca la matita («Edit this file»).
2. In fondo al file incolla il testo di Claude, che la prima volta ha questa forma:
   ```yaml
   # Eccezioni di pnpm audit (OPS-042; infra/README.md, «Dipendenze e intestazioni di sicurezza»).
   audit:
     ignore:
       # <data>: <pacchetto>, <motivo>; si toglie con l'aggiornamento che lo corregge
       - GHSA-xxxx-xxxx-xxxx
   ```
   Dalla seconda eccezione in poi si aggiungono solo le due righe del commento e dell'id, sotto `ignore:`, con gli stessi spazi.
3. Clicca «Commit changes…», sceglie «Create a new branch for this commit and start a pull request», con il nome che dice Claude (per esempio `audit-eccezione-2027-01-15`), poi «Propose changes» e «Create pull request».
4. Quando la CI è verde, la unisce con «Squash and merge», prima delle pull request dei compiti.

L'eccezione si toglie allo stesso modo, cancellando le sue due righe, quando arriva l'aggiornamento che corregge la vulnerabilità, oppure con il compito che aggiorna la dipendenza. Se è l'ultima, si cancella tutto il blocco, dal commento delle eccezioni di `pnpm audit` in giù: un `ignore:` rimasto vuoto non è stato provato.

**Gli aggiornamenti automatici (OPS-042).** `.github/dependabot.yml`: Dependabot controlla ogni lunedì alle 6 le dipendenze npm e le azioni di GitHub, e apre al più una pull request per ciascuno dei due, con tutti gli aggiornamenti raggruppati. Gli aggiornamenti di sicurezza arrivano in un gruppo a parte, con un limite loro. Restano fuori:
- le versioni maggiori, per tutte le dipendenze: cambiano il comportamento, quindi diventano compiti;
- anche le minori di alcuni pacchetti, che diventano compiti anche loro: `stripe` (ogni minore cambia la versione dell'API fissata, 05 §Stripe); `better-auth`, `@better-auth/core`, `@better-auth/passkey` e `auth` (la costituzione fissa Better Auth 1.7.x); `drizzle-orm` e `drizzle-kit` (ancora 0.x, dove una minore può rompere il codice e le migrazioni); `next` e `eslint-config-next` (la costituzione vuole le minori di Next.js controllate). Le loro versioni di correzione, quando cambia solo il terzo numero, arrivano con la pull request settimanale. Un pacchetto nuovo di queste famiglie, per esempio un plugin `@better-auth/…`, va aggiunto all'elenco: altrimenti il test di `tests/unit/ci/dependabot.test.ts` diventa rosso;
- le immagini Docker, che cambiano solo con un compito.

Le pull request di Dependabot si uniscono con le regole di `docs/due-postazioni.md`, «Pull request automatiche delle dipendenze». Dependabot legge la configurazione da `main`: la prima scansione parte dopo l'unione di OPS-T09 (D3). Se le esclusioni valgano anche per gli aggiornamenti di sicurezza la documentazione di GitHub non lo dice: se `pnpm audit` è rosso e l'aggiornamento di sicurezza non arriva, perché chiederebbe una versione esclusa, vale l'eccezione qui sopra, con un compito che aggiorna la dipendenza.

**Le impostazioni del repository (utente, C6).** Sul sito di GitHub, nel repository, Settings → «Advanced Security» (nelle versioni precedenti «Code security»): «Dependency graph», «Dependabot alerts» e «Dependabot security updates» devono essere attivi. Claude non le può leggere: risponde l'utente.

**La scansione (utente, D3).** Insights → «Dependency graph» → scheda «Dependabot»: per `npm` e per `github-actions` c'è l'ultima scansione («Last checked …»), senza errori. Se non è partita da sola, «Check for updates». Un errore lì (per esempio sul file `pnpm-lock.yaml` di pnpm 12) si dice a Claude, con una schermata della sola riga dell'errore.
