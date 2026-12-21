#!/usr/bin/env bash
# deploy.sh: il rilascio di una versione dell'app su un server (specs/01-fondamenta.md, §CI/CD e FON-T08, note del
# piano: «deploy.sh», «Blocco», «Flussi di rilascio», D8 e «Nomi fissati in fase test»; FON-006, FON-007, 00 §4.2).
# Sui server è /srv/app/deploy.sh, una copia di questo file installata con `install -m 755`, come /srv/app/dc (D3). La
# lanciano le chiavi di rilascio della CI, con `restrict,command="/srv/app/deploy.sh"` in authorized_keys, e a mano
# Claude, con la chiave di yoo:
#
#   ssh deploy@<server> <sha>            la CI: lo SHA arriva in SSH_ORIGINAL_COMMAND, che se c'è vale sempre
#   ssh test /srv/app/deploy.sh <sha>    a mano: senza SSH_ORIGINAL_COMMAND lo SHA è il primo e unico argomento
#
# I passi, nell'ordine:
# 1. Lo SHA: 40 cifre esadecimali minuscole, altrimenti uscita 2 senza nessun comando. Poi /srv/app/deploy-env, letto
#    come lo legge dc (test oppure prod, al più con un ritorno a capo finale), altrimenti uscita 1 con una riga che ne
#    nomina il percorso intero, senza registro né blocco.
# 2. Il registro (sotto). Poi il blocco /srv/app/dc.lock, lo stesso di dc e di backup.sh, aperto sul descrittore 9 e
#    preso con flock -w, al più 30 minuti, scrivendo «aspetto il blocco» ogni minuto; allo scadere uscita 75. Chi tiene
#    il blocco esporta DC_LOCKED=1: con il descrittore 9 aperto, dc non lo aspetta di nuovo. Subito dopo, la riga
#    «<sha7>: blocco preso», che deve arrivare al client.
# 3. Gli avanzi di un rilascio interrotto si rimettono a posto, senza Compose (restore_files).
# 4. docker login ghcr.io, con il token di sola lettura di /srv/app/env/ghcr-token sullo standard input; docker pull di
#    app:<sha> e, in produzione, di app:tested-<sha>, che deve avere lo stesso id (la CI crea tested- solo dopo la
#    salute sul server di test); estrazione di /opt/infra dell'immagine in /srv/app/infra.nuova (create, cp, rm),
#    controllata: i tre file compose, gli esempi di env.example/ e versions.env, con una sola riga CADDY_TAG= e una
#    sola POSTGRES_TAG=, ciascuna con un tag Docker senza apici, spazi né CR.
# 5. I cinque file di /srv/app/env/ (app, worker, migrate, postgres e caddy; backup-mirror.env no): ogni nome che gli
#    esempi dell'immagine chiedono (tranne le righe «# facoltativa», APP_VERSION, STRIPE_LIVE_SECRET_KEY e
#    ROLES_ALLOW_CREATEDB), e la forma di ogni riga, con la grammatica di check-env-app.sh: vuota, commento (# come
#    primo carattere), NOME="" # facoltativa per un nome che nell'esempio ha proprio quella riga, oppure NOME=valore
#    con il valore fatto solo di [A-Za-z0-9._~:/?@+=,-]. Un problema dà uscita 3, con il file e il nome o il numero
#    di riga.
# 6. .env.nuovo, con APP_TAG, CADDY_TAG e POSTGRES_TAG; la riga «<sha7>: scambio di infra/ e .env», che deve arrivare
#    al client; poi lo scambio, il punto di non ritorno: ln .env .env.prec, mv -T infra infra.prec,
#    mv -T infra.nuova infra, mv -T .env.nuovo .env. Fino alla riuscita, .env.prec è il segno di un rilascio non
#    concluso.
# 7. Con /srv/app/dc e DC_LOCKED=1: pull, run --rm -T migrate, up -d --remove-orphans; la salute, chiesta dall'host
#    attraverso Caddy (curl --resolve <dominio>:443:127.0.0.1 https://<dominio>/api/health, con il dominio di
#    deploy-env): codice 200, versione uguale allo SHA e database ok, al più 36 tentativi con sleep 5 fra l'uno e
#    l'altro; il worker, letto prima e dopo 30 secondi: stesso container, stesso avvio e stessi riavvii. Un errore porta
#    al ripristino: infra/ e .env di prima, con la regola del punto 3, poi up -d --remove-orphans.
#    Ogni up è con --remove-orphans: il ripristino spegne anche un servizio che c'era solo nella versione nuova, e un
#    rilascio che rinomina o toglie un servizio spegne quello vecchio. L'unico servizio con un profilo, migrate, gira
#    solo con run --rm, prima dell'up: quando l'up parte non ha container.
# 8. Alla riuscita toglie .env.prec, poi infra.prec, poi le immagini vecchie dell'app (D8): restano <sha>, tested-<sha>
#    e la precedente (il vecchio APP_TAG, anche bootstrap) con il suo tested-; quelle senza tag (<none>) si saltano.
#    Una pulizia che non riesce non cambia il codice d'uscita.
#
# Codici d'uscita: 0 riuscito; 1 errore, con il server com'era (dopo lo scambio: infra/ e .env di prima, poi up -d
# --remove-orphans);
# 2 SHA non valido; 3 file di ambiente (un nome che manca, una riga fuori dalla forma); 4 ripristino fallito; 75 blocco
# occupato. Mai 255, che si confonde con gli errori di ssh.
#
# Righe per il client: cominciano tutte con «deploy.sh: », passano da say, che non fallisce mai, e vanno anche nel
# registro; l'ultima, in ogni esecuzione con il registro, è «deploy.sh: fine, codice <n>». L'uscita dei comandi non
# arriva mai al client: va solo nel registro. La connessione può cadere in ogni momento: HUP e PIPE si ignorano, e se
# una delle due righe controllate («blocco preso» e quella dello scambio) non si scrive, deploy.sh esce con 1 senza
# modifiche; dopo lo scambio arriva in fondo, ripristino compreso.
#
# Registro: /srv/app/log/ (700), un file 600 per rilascio, deploy-<AAAAMMGGTHHMMSSZ>-<sha7>-<pid>.log (ora UTC), al più
# 20 file. Contiene le righe di deploy.sh e l'uscita dei comandi, passate dal filtro (sed -E, come in «Filtro del token»
# di infra/README.md), che sostituisce con «[riga nascosta dal filtro]» ogni riga con cfut_, cfat_, CF_API_TOKEN,
# «appears invalid», sk_live_, sk_test_, rk_live_, rk_test_, whsec_, xkeysib-, ghp_, github_pat_ o con le credenziali
# di un indirizzo postgres:// o postgresql://.
#
# Tempi: ogni chiamata a docker, anche attraverso dc, e ogni tentativo della salute gira sotto timeout, chiamato per
# nome, con -k 10, così finisce anche un comando che non si ferma con TERM; un tempo scaduto è un errore come gli
# altri. Limiti in secondi: login 60; pull dell'app 900 e, in produzione, pull di tested- e confronto degli id 60;
# create, cp e rm 60; dc pull 900, migrate 1200, up -d 300, anche nel ripristino; ogni ps e inspect del worker 60;
# ogni comando della pulizia 60; ogni tentativo della salute 10.
#
# Segreti (00 §4.2): i file di ambiente si leggono solo con read, e i loro valori restano nelle variabili della shell,
# mai negli argomenti, nell'ambiente o nell'uscita di un comando; il token arriva a docker login solo sullo standard
# input; niente source, «.», eval né traccia della shell. Mai docker inspect senza -f, Compose config senza
# --no-env-resolution né i log di Compose. Comandi esterni: flock, timeout, mv, ln, rm, sed, sleep, curl e docker, e
# per il registro mkdir, chmod e date.
#
# Variabili per i test (tests/unit/infra/deploy-sh.test.ts; sui server valgono i predefiniti): DC_ROOT (/srv/app),
# ENV_DIR ($DC_ROOT/env), DEPLOY_LOCK_WAIT (1800 secondi), DEPLOY_LOCK_NOTICE (60), DEPLOY_STEP_TIMEOUT (vuota; se c'è,
# ogni limite diventa quel valore, salute compresa) e DEPLOY_HEALTH_ATTEMPTS (36).
set -u -o pipefail
trap '' HUP PIPE
# Il registro, .env.nuovo e il blocco nascono leggibili solo da deploy (file 600, cartelle 700).
umask 077
# Confronti byte per byte: [a-z], [0-9] e l'ordine dei nomi dei registri valgono solo per i caratteri ASCII.
export LC_ALL=C
# Una variabile dell'ambiente con lo stesso nome di una variabile della shell le porterebbe, anche se locale, il suo
# attributo di esportazione, e con esso un valore dei file di ambiente nell'ambiente dei comandi (come in
# check-env-app.sh): i nomi che tengono le righe dei file si tolgono prima di usarli.
unset -v content env_line env_name env_probe env_rest line

root="${DC_ROOT:-/srv/app}"
env_dir="${ENV_DIR:-$root/env}"
DC="$root/dc"
deploy_env_file="$root/deploy-env"
lock_file="$root/dc.lock"
log_dir="$root/log"
APP_REPO='ghcr.io/jinoesfoo/gestionale-negozi-app'
LOG_KEEP=20
ENV_FILES=(app.env worker.env migrate.env postgres.env caddy.env)
# I nomi degli esempi che non si chiedono mai ai file dei server (01 §Variabili d'ambiente, FON-T08).
NEVER_ASKED=' APP_VERSION STRIPE_LIVE_SECRET_KEY ROLES_ALLOW_CREATEDB '
OPTIONAL_MARK='"" # facoltativa'
SHA_RE='^[0-9a-f]{40}$'
STAMP_RE='^[0-9]{8}T[0-9]{6}Z$'
NUMBER_RE='^(0|[1-9][0-9]{0,8})$'
CONTAINER_ID_RE='^[0-9a-f]{12,64}$'
IMAGE_ID_RE='^sha256:[0-9a-f]{64}$'
HTTP_CODE_RE='^[0-9]{3}$'
NAME_LINE_RE='^([A-Z][A-Z0-9_]*)=(.*)$'
VALUE_RE='^[A-Za-z0-9._~:/?@+=,-]+$'
TAG_RE='^[A-Za-z0-9_][A-Za-z0-9_.-]*$'
# Il filtro del registro: ogni riga con uno di questi modelli diventa il segnaposto.
FILTER_RE='cfut_|cfat_|CF_API_TOKEN|appears invalid'
FILTER_RE+='|sk_live_|sk_test_|rk_live_|rk_test_|whsec_|xkeysib-|ghp_|github_pat_'
FILTER_RE+='|postgres(ql)?://[^[:space:]:@/]+:[^[:space:]@/]*@'
FILTER="s#.*($FILTER_RE).*#[riga nascosta dal filtro]#"

# Le attese e i limiti; sui server valgono i predefiniti.
lock_wait="${DEPLOY_LOCK_WAIT:-1800}"
lock_notice="${DEPLOY_LOCK_NOTICE:-60}"
health_attempts="${DEPLOY_HEALTH_ATTEMPTS:-36}"
step_timeout="${DEPLOY_STEP_TIMEOUT:-}"
if ! [[ $lock_wait =~ $NUMBER_RE ]]; then
  lock_wait=1800
fi
if ! [[ $lock_notice =~ $NUMBER_RE ]] || [ "$lock_notice" -eq 0 ]; then
  lock_notice=60
fi
if ! [[ $health_attempts =~ $NUMBER_RE ]] || [ "$health_attempts" -eq 0 ]; then
  health_attempts=36
fi
if ! [[ $step_timeout =~ $NUMBER_RE ]] || [ "$step_timeout" -eq 0 ]; then
  step_timeout=''
fi

log=''
client_ok=1
sha=''
sha7=''
environment=''
domain=''
caddy_tag=''
postgres_tag=''
previous_tag=''
env_problems=0
worker_id=''
worker_info=''

# --- Righe, registro e comandi ---

# Lo standard input, attraverso il filtro, in fondo al registro. Non fallisce mai: se sed non riesce a scrivere (disco
# pieno, registro tolto), il resto dell'ingresso si legge e si scarta, così con pipefail il codice di un passo resta
# quello del comando, e un comando riuscito non diventa un errore.
to_log() {
  local discarded
  sed -E "$FILTER" 2>/dev/null >>"$log" || while IFS= read -r discarded; do :; done
  return 0
}

# Una riga di deploy.sh: nel registro attraverso il filtro (quando il registro c'è) e al client senza filtro. Non
# fallisce mai: se il client non legge più, client_ok vale 0 e lo script va avanti.
say() {
  if [ -n "$log" ]; then
    printf 'deploy.sh: %s\n' "$*" 2>/dev/null | to_log
  fi
  client_ok=1
  printf 'deploy.sh: %s\n' "$*" 2>/dev/null || client_ok=0
  return 0
}

# L'ultima riga, nel registro e al client, poi l'uscita con il codice $1.
finish() {
  say "fine, codice $1"
  exit "$1"
}

# timed <secondi> <comando…>: il comando sotto timeout, chiamato per nome; con DEPLOY_STEP_TIMEOUT ogni limite diventa
# quel valore.
timed() {
  local seconds="$1"
  shift
  if [ -n "$step_timeout" ]; then
    seconds="$step_timeout"
  fi
  timeout -k 10 "$seconds" "$@"
}

# run_step <secondi> <comando…>: il comando sotto timeout, con lo standard input da /dev/null, e la sua uscita e i suoi
# errori nel registro, attraverso il filtro. Con pipefail il codice resta quello del comando (124 se il tempo scade).
run_step() {
  timed "$@" </dev/null 2>&1 | to_log
}

# output_of <secondi> <comando…>: come run_step, ma l'uscita standard del comando va a chi chiama, per $(…); nel
# registro vanno solo i suoi errori.
output_of() {
  { timed "$@" </dev/null 2>&1 1>&3 3>&- | to_log 3>&-; } 3>&1
}

# fs <comando…>: un comando sui file di DC_ROOT (ln, mv, rm) o il blocco (flock), con l'uscita e gli errori nel
# registro.
fs() {
  "$@" </dev/null 2>&1 | to_log
}

# --- Avanzi, errori e ripristino ---

# Toglie infra.nuova e .env.nuovo, se ci sono.
remove_new() {
  if [ -e "$root/infra.nuova" ] || [ -L "$root/infra.nuova" ]; then
    fs rm -rf -- "$root/infra.nuova" || return 1
  fi
  if [ -e "$root/.env.nuovo" ] || [ -L "$root/.env.nuovo" ]; then
    fs rm -f -- "$root/.env.nuovo" || return 1
  fi
  return 0
}

# Rimette a posto gli avanzi di un rilascio non concluso, all'avvio (dopo il blocco, prima di ogni comando docker) e nel
# ripristino, così infra/ e .env sono sempre della stessa versione:
# - con .env.prec (rilascio non concluso): se c'è infra.prec, toglie la infra/ che trova, anche a metà, e rimette
#   infra.prec al suo posto; poi rimette .env.prec al posto di .env, ma se sono ancora lo stesso file (lo scambio
#   di .env non c'è stato) toglie soltanto .env.prec, mai con mv: con due nomi dello stesso file mv (GNU coreutils
#   9.7 sui server, B1) esce con 1, «are the same file»;
# - senza .env.prec, con infra.prec: se manca infra/ la rimette al suo posto, altrimenti la toglie (avanzo di un
#   rilascio riuscito);
# - in ogni caso toglie infra.nuova e .env.nuovo rimasti.
# Restituisce 1 al primo passo che non riesce.
restore_files() {
  if [ -e "$root/.env.prec" ]; then
    say "$sha7: rilascio non concluso (.env.prec): rimetto infra/ e .env di prima"
    if [ -e "$root/infra.prec" ]; then
      if [ -e "$root/infra" ] || [ -L "$root/infra" ]; then
        fs rm -rf -- "$root/infra" || return 1
      fi
      fs mv -T -- "$root/infra.prec" "$root/infra" || return 1
    fi
    if [ "$root/.env.prec" -ef "$root/.env" ]; then
      fs rm -f -- "$root/.env.prec" || return 1
    else
      fs mv -T -- "$root/.env.prec" "$root/.env" || return 1
    fi
  elif [ -e "$root/infra.prec" ]; then
    if [ -e "$root/infra" ]; then
      say "$sha7: tolgo infra.prec, avanzo di un rilascio riuscito"
      fs rm -rf -- "$root/infra.prec" || return 1
    else
      say "$sha7: infra/ mancante: rimetto infra.prec al suo posto"
      fs mv -T -- "$root/infra.prec" "$root/infra" || return 1
    fi
  fi
  remove_new
}

# abort <codice> <messaggio>: un errore prima dello scambio. Toglie infra.nuova e .env.nuovo e termina con il codice
# (1 o 3); infra/ e .env non sono cambiati.
abort() {
  local code="$1"
  say "$sha7: $2"
  if ! remove_new; then
    say "$sha7: avviso: infra.nuova o .env.nuovo non tolti; li toglie il prossimo rilascio"
  fi
  finish "$code"
}

# rollback <messaggio>: un errore dopo lo scambio. Rimette infra/ e .env di prima con la regola del recupero
# (infra.prec per prima, .env.prec per ultimo), poi up -d --remove-orphans con quelli, che spegne anche un servizio
# che c'era solo nella versione nuova; termina con 1, oppure con 4 se non riesce.
rollback() {
  local code=0
  say "$sha7: $1: ripristino di infra/ e .env di prima"
  if ! restore_files; then
    say "$sha7: ripristino fallito: infra/ e .env non rimessi a posto, si controllano a mano"
    finish 4
  fi
  say "$sha7: docker compose up -d --remove-orphans con infra/ e .env di prima"
  run_step 300 "$DC" up -d --remove-orphans || code=$?
  if [ "$code" -ne 0 ]; then
    say "$sha7: ripristino fallito: up -d --remove-orphans con infra/ e .env di prima non riuscito (codice $code)"
    finish 4
  fi
  say "$sha7: ripristino riuscito, il server è com'era"
  finish 1
}

# Tiene gli ultimi LOG_KEEP registri deploy-*.log, compreso quello di questa esecuzione: i più vecchi per nome si
# tolgono; gli altri file della cartella restano.
remove_old_logs() {
  local file excess
  local -a older=()
  for file in "$log_dir"/deploy-*.log; do
    if [ "$file" != "$log" ] && [ -f "$file" ]; then
      older+=("$file")
    fi
  done
  excess=$((${#older[@]} - LOG_KEEP + 1))
  if [ "$excess" -gt 0 ] && ! fs rm -f -- "${older[@]:0:excess}"; then
    say "$sha7: avviso: registri vecchi non tolti"
  fi
}

# --- Controlli dell'immagine e dei file di ambiente ---

# versions.env dell'immagine ($1): una sola riga CADDY_TAG= e una sola POSTGRES_TAG=, con un tag Docker ciascuna; i
# valori vanno in caddy_tag e postgres_tag. Le altre righe (commenti) non contano.
read_versions() {
  local line caddy_lines=0 postgres_lines=0
  if ! [ -r "$1" ] || IFS= read -r -d '' line <"$1"; then
    say "$sha7: infra/versions.env dell'immagine non si legge o contiene un byte nullo"
    return 1
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      CADDY_TAG=*)
        caddy_lines=$((caddy_lines + 1))
        caddy_tag="${line#CADDY_TAG=}"
        ;;
      POSTGRES_TAG=*)
        postgres_lines=$((postgres_lines + 1))
        postgres_tag="${line#POSTGRES_TAG=}"
        ;;
    esac
  done <"$1"
  if [ "$caddy_lines" -ne 1 ] || [ "$postgres_lines" -ne 1 ] || ! [[ $caddy_tag =~ $TAG_RE ]] ||
    ! [[ $postgres_tag =~ $TAG_RE ]]; then
    say "$sha7: infra/versions.env dell'immagine deve avere una sola riga CADDY_TAG= e una sola POSTGRES_TAG=," \
      "ciascuna con un tag Docker senza apici, spazi né CR"
    return 1
  fi
  return 0
}

# infra.nuova completa: i tre file compose, versions.env e i cinque esempi di env.example/.
check_new_infra() {
  local new="$root/infra.nuova" file
  for file in compose.yml compose.test.yml compose.prod.yml versions.env; do
    if ! [ -f "$new/$file" ]; then
      say "$sha7: l'immagine non ha infra/$file"
      return 1
    fi
  done
  for file in "${ENV_FILES[@]}"; do
    if ! [ -f "$new/env.example/$file" ] || ! [ -r "$new/env.example/$file" ]; then
      say "$sha7: l'immagine non ha infra/env.example/$file"
      return 1
    fi
  done
  read_versions "$new/versions.env"
}

# Un problema dei file di ambiente: una riga con il file e il nome o il numero di riga, mai un valore.
problem() {
  say "$sha7: $1"
  env_problems=$((env_problems + 1))
}

# check_env_file <file>: il file del server contro l'esempio dell'immagine. I nomi chiesti sono quelli delle righe
# NOME= dell'esempio senza «# facoltativa», tranne NEVER_ASKED; le righe del server si leggono con la grammatica di
# check-env-app.sh. Un nome che l'esempio non ha più, con un valore ammesso, va bene.
check_env_file() {
  local file="$1" path="$env_dir/$1" example="$root/infra.nuova/env.example/$1" n=0
  local env_line env_name env_rest env_probe
  local -a required=()
  local -A optional=() listed=() present=()

  while IFS= read -r env_line || [ -n "$env_line" ]; do
    if [[ $env_line =~ $NAME_LINE_RE ]]; then
      env_name="${BASH_REMATCH[1]}"
      if [ "${BASH_REMATCH[2]}" = "$OPTIONAL_MARK" ]; then
        optional[$env_name]=1
      fi
      if [[ $env_line != *'# facoltativa'* && $NEVER_ASKED != *" $env_name "* && -z ${listed[$env_name]-} ]]; then
        listed[$env_name]=1
        required+=("$env_name")
      fi
    fi
  done <"$example"

  if ! [ -f "$path" ] || ! [ -r "$path" ]; then
    problem "$file: manca o non si legge"
    return
  fi
  # Un byte nullo: read lo salterebbe, Compose no. read -d '' legge fino al primo byte nullo, o alla fine del file, e
  # riesce solo se ne trova uno; quello che legge si butta subito.
  if IFS= read -r -d '' env_probe <"$path"; then
    env_probe=''
    problem "$file: contiene un byte nullo"
    return
  fi
  env_probe=''
  while IFS= read -r env_line || [ -n "$env_line" ]; do
    n=$((n + 1))
    if [ -z "$env_line" ] || [ "${env_line:0:1}" = '#' ]; then
      continue
    fi
    if ! [[ $env_line =~ $NAME_LINE_RE ]]; then
      problem "$file riga $n: formato non ammesso"
      continue
    fi
    env_name="${BASH_REMATCH[1]}"
    env_rest="${BASH_REMATCH[2]}"
    present[$env_name]=1
    if [ -n "${optional[$env_name]-}" ] && [ "$env_rest" = "$OPTIONAL_MARK" ]; then
      continue
    fi
    if [ -z "$env_rest" ] && [ -n "${optional[$env_name]-}" ]; then
      problem "$file riga $n ($env_name): vuota; senza valore si scrive $env_name=$OPTIONAL_MARK"
    elif [ -z "$env_rest" ]; then
      problem "$file riga $n ($env_name): vuota"
    elif ! [[ $env_rest =~ $VALUE_RE ]]; then
      problem "$file riga $n ($env_name): formato non ammesso"
    fi
  done <"$path"
  env_line=''
  env_rest=''
  for env_name in "${required[@]}"; do
    if [ -z "${present[$env_name]-}" ]; then
      problem "$file: manca $env_name"
    fi
  done
}

# --- Salute, worker e pulizia ---

# La salute, chiesta dall'host attraverso Caddy: ogni tentativo sotto timeout 10, al più health_attempts tentativi con
# sleep 5 fra l'uno e l'altro, nessuno prima del primo. Riesce con il codice HTTP 200, la versione uguale allo SHA e il
# database ok (il JSON compatto di /api/health).
check_health() {
  local attempt=1 status code text body url="https://$domain/api/health" resolve="$domain:443:127.0.0.1"
  say "$sha7: salute di $url attraverso Caddy, al più $health_attempts tentativi"
  while :; do
    status=0
    text="$(output_of 10 curl -sS -w '\n%{http_code}' --resolve "$resolve" "$url")" || status=$?
    code="${text##*$'\n'}"
    body="${text%$'\n'*}"
    if ! [[ $code =~ $HTTP_CODE_RE ]]; then
      code='-'
    fi
    if [ "$status" -eq 0 ] && [ "$code" = 200 ] && [[ $body == *"\"version\":\"$sha\""* ]] &&
      [[ $body == *'"db":"ok"'* ]]; then
      say "$sha7: salute: versione $sha7 e database ok (tentativo $attempt)"
      return 0
    fi
    say "$sha7: salute: tentativo $attempt di $health_attempts non riuscito (curl $status, HTTP $code)"
    if [ "$attempt" -ge "$health_attempts" ]; then
      return 1
    fi
    sleep 5 </dev/null >/dev/null 2>&1
    attempt=$((attempt + 1))
  done
}

# Il container del worker in esecuzione: l'id in worker_id, avvio e riavvii in worker_info. 1 se non c'è o non si
# legge.
read_worker() {
  worker_id="$(output_of 60 "$DC" ps --status running -q worker)" || return 1
  if ! [[ $worker_id =~ $CONTAINER_ID_RE ]]; then
    return 1
  fi
  worker_info="$(output_of 60 docker container inspect -f '{{.State.StartedAt}} {{.RestartCount}}' "$worker_id")" ||
    return 1
  [ -n "$worker_info" ]
}

# Il worker è in esecuzione da almeno 30 secondi senza riavvii: ps e inspect, sleep 30, di nuovo ps e inspect, con lo
# stesso container, lo stesso avvio e lo stesso numero di riavvii.
check_worker() {
  local first_id first_info
  say "$sha7: worker: stesso container, stesso avvio e nessun riavvio in 30 secondi"
  read_worker || return 1
  first_id="$worker_id"
  first_info="$worker_info"
  sleep 30 </dev/null >/dev/null 2>&1
  read_worker || return 1
  [ "$worker_id" = "$first_id" ] && [ "$worker_info" = "$first_info" ]
}

# D8: dopo un rilascio riuscito, mai dopo un ripristino, toglie le immagini dell'app tranne <sha>, tested-<sha>, la
# precedente (previous_tag, anche bootstrap) e il suo tested-; salta quelle senza tag (<none>); mai con -f. Un errore
# non cambia il codice d'uscita.
remove_old_images() {
  local list ref tag
  say "$sha7: pulizia delle immagini vecchie dell'app"
  if ! list="$(output_of 60 docker image ls --format '{{.Repository}}:{{.Tag}}' "$APP_REPO")"; then
    say "$sha7: avviso: elenco delle immagini non riuscito, pulizia saltata"
    return 0
  fi
  while IFS= read -r ref; do
    tag="${ref##*:}"
    if [ "${ref%:*}" != "$APP_REPO" ] || [ "$tag" = '<none>' ] || [ "$tag" = "$sha" ] ||
      [ "$tag" = "tested-$sha" ]; then
      continue
    fi
    if [ -n "$previous_tag" ] && { [ "$tag" = "$previous_tag" ] || [ "$tag" = "tested-$previous_tag" ]; }; then
      continue
    fi
    if run_step 60 docker image rm "$ref"; then
      say "$sha7: tolta $ref"
    else
      say "$sha7: avviso: $ref non tolta"
    fi
  done <<<"$list"
  return 0
}

# --- 1. Lo SHA e deploy-env ---

if [ -n "${SSH_ORIGINAL_COMMAND+x}" ]; then
  sha="$SSH_ORIGINAL_COMMAND"
elif [ "$#" -eq 1 ]; then
  sha="$1"
fi
if ! [[ $sha =~ $SHA_RE ]]; then
  say 'SHA non valido: serve uno SHA di 40 cifre esadecimali minuscole (SSH_ORIGINAL_COMMAND o un solo argomento)'
  exit 2
fi
sha7="${sha:0:7}"
image="$APP_REPO:$sha"
tested_image="$APP_REPO:tested-$sha"

# deploy-env, letto per intero come lo legge dc: read -d '' legge fino al primo byte nullo, o alla fine del file, e
# riesce solo se trova un byte nullo: allora deploy-env non vale.
content=''
if [ -f "$deploy_env_file" ] && [ -r "$deploy_env_file" ]; then
  if IFS= read -r -d '' content 2>/dev/null <"$deploy_env_file"; then
    content=''
  fi
fi
case "$content" in
  test | test$'\n') environment=test domain=foondaco.it ;;
  prod | prod$'\n') environment=prod domain=foondaco.com ;;
  *)
    say "$deploy_env_file deve esserci e contenere una sola riga, test oppure prod"
    exit 1
    ;;
esac
content=''

# --- 2. Registro e blocco ---

stamp="$(date -u +%Y%m%dT%H%M%SZ 2>/dev/null)"
log_file="$log_dir/deploy-$stamp-$sha7-$$.log"
if ! [[ $stamp =~ $STAMP_RE ]] ||
  ! { mkdir -p "$log_dir" && chmod 700 "$log_dir" && : >>"$log_file"; } 2>/dev/null; then
  say "$sha7: non riesco a creare il registro in $log_dir"
  exit 1
fi
log="$log_file"
say "$sha7: rilascio di $sha sul server di $environment, registro $log"
remove_old_logs

if ! { exec 9>>"$lock_file"; } 2>/dev/null; then
  say "$sha7: non riesco ad aprire il blocco $lock_file"
  finish 1
fi
if ! fs flock -n 9; then
  locked=0
  waited=0
  while [ "$waited" -lt "$lock_wait" ]; do
    say "$sha7: aspetto il blocco $lock_file, preso da un altro comando (da $waited s, al più $lock_wait s)"
    wait_step=$((lock_wait - waited))
    if [ "$wait_step" -gt "$lock_notice" ]; then
      wait_step="$lock_notice"
    fi
    if fs flock -w "$wait_step" 9; then
      locked=1
      break
    fi
    waited=$((waited + wait_step))
  done
  if [ "$locked" -ne 1 ]; then
    say "$sha7: il blocco $lock_file è ancora preso dopo $lock_wait s: niente rilascio"
    finish 75
  fi
fi
export DC_LOCKED=1
say "$sha7: blocco preso"
if [ "$client_ok" -ne 1 ]; then
  say "$sha7: il client non legge più l'uscita: niente rilascio, il server resta com'era"
  finish 1
fi

# --- 3. Avanzi di un rilascio interrotto ---

if ! restore_files; then
  say "$sha7: avanzi di un rilascio interrotto non rimessi a posto: infra/ e .env si controllano a mano"
  finish 4
fi

# --- 4. Accesso, immagine e infra/ ---

if ! [ -x "$DC" ]; then
  abort 1 "manca $DC"
fi
token_file="$env_dir/ghcr-token"
if ! [ -f "$token_file" ] || ! [ -r "$token_file" ]; then
  abort 1 "manca $token_file, il token di sola lettura di GHCR, oppure non si legge"
fi
say "$sha7: docker login ghcr.io"
code=0
timed 60 docker login ghcr.io -u jinoesfoo --password-stdin 2>&1 <"$token_file" | to_log || code=$?
if [ "$code" -ne 0 ]; then
  abort 1 "docker login ghcr.io non riuscito (codice $code)"
fi

say "$sha7: docker pull $image"
code=0
run_step 900 docker pull "$image" || code=$?
if [ "$code" -ne 0 ]; then
  abort 1 "docker pull di $image non riuscito (codice $code)"
fi
if [ "$environment" = prod ]; then
  say "$sha7: docker pull $tested_image e confronto degli id"
  code=0
  run_step 60 docker pull "$tested_image" || code=$?
  if [ "$code" -ne 0 ]; then
    abort 1 "docker pull di $tested_image non riuscito (codice $code): niente prova sul server di test"
  fi
  code=0
  ids="$(output_of 60 docker image inspect -f '{{.Id}}' "$image" "$tested_image")" || code=$?
  first_id="${ids%%$'\n'*}"
  second_id="${ids#*$'\n'}"
  if [ "$code" -ne 0 ] || [[ $ids != *$'\n'* ]] || ! [[ $first_id =~ $IMAGE_ID_RE ]] ||
    [ "$first_id" != "$second_id" ]; then
    abort 1 "$tested_image non è la stessa immagine di $image (codice $code)"
  fi
fi

say "$sha7: estrazione di infra/ dall'immagine in $root/infra.nuova"
code=0
container="$(output_of 60 docker create "$image")" || code=$?
if [ "$code" -ne 0 ] || ! [[ $container =~ $CONTAINER_ID_RE ]]; then
  abort 1 "docker create di $image non riuscito (codice $code)"
fi
code=0
run_step 60 docker cp "$container:/opt/infra/." "$root/infra.nuova" || code=$?
rm_code=0
run_step 60 docker rm "$container" || rm_code=$?
if [ "$code" -ne 0 ]; then
  abort 1 "docker cp di /opt/infra non riuscito (codice $code)"
fi
if [ "$rm_code" -ne 0 ]; then
  abort 1 "docker rm del container dell'estrazione non riuscito (codice $rm_code)"
fi
if ! check_new_infra; then
  abort 1 "infra/ dell'immagine incompleta o non valida: niente rilascio"
fi

# --- 5. File di ambiente del server ---

say "$sha7: controllo dei file di ambiente in $env_dir"
for file in "${ENV_FILES[@]}"; do
  check_env_file "$file"
done
if [ "$env_problems" -eq 1 ]; then
  abort 3 "1 problema nei file di ambiente: si corregge (una copia .nuovo, poi mv) e si rilancia"
elif [ "$env_problems" -gt 1 ]; then
  abort 3 "$env_problems problemi nei file di ambiente: si correggono (una copia .nuovo, poi mv) e si rilancia"
fi

# --- 6. Scambio ---

# La versione in servizio, che la pulizia delle immagini tiene: APP_TAG del .env di prima.
if [ -f "$root/.env" ] && [ -r "$root/.env" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line == APP_TAG=* ]]; then
      previous_tag="${line#APP_TAG=}"
    fi
  done 2>/dev/null <"$root/.env"
fi
new_env="APP_TAG=$sha"$'\n'"CADDY_TAG=$caddy_tag"$'\n'"POSTGRES_TAG=$postgres_tag"$'\n'
if ! { printf '%s' "$new_env" >"$root/.env.nuovo"; } 2>/dev/null; then
  abort 1 "non riesco a scrivere $root/.env.nuovo"
fi

say "$sha7: scambio di infra/ e .env"
if [ "$client_ok" -ne 1 ]; then
  abort 1 "il client non legge più l'uscita: niente scambio, il server resta com'era"
fi
if ! fs ln -- "$root/.env" "$root/.env.prec"; then
  abort 1 "ln .env .env.prec non riuscito: niente scambio"
fi
if ! fs mv -T -- "$root/infra" "$root/infra.prec" || ! fs mv -T -- "$root/infra.nuova" "$root/infra" ||
  ! fs mv -T -- "$root/.env.nuovo" "$root/.env"; then
  rollback "scambio di infra/ e .env non riuscito"
fi

# --- 7. Servizi, salute e worker ---

say "$sha7: docker compose pull"
code=0
run_step 900 "$DC" pull || code=$?
if [ "$code" -ne 0 ]; then
  rollback "docker compose pull non riuscito (codice $code)"
fi
say "$sha7: migrazioni (docker compose run --rm -T migrate)"
code=0
run_step 1200 "$DC" run --rm -T migrate || code=$?
if [ "$code" -ne 0 ]; then
  rollback "migrazioni non riuscite (codice $code)"
fi
say "$sha7: docker compose up -d --remove-orphans"
code=0
run_step 300 "$DC" up -d --remove-orphans || code=$?
if [ "$code" -ne 0 ]; then
  rollback "docker compose up -d --remove-orphans non riuscito (codice $code)"
fi
if ! check_health; then
  rollback "salute non riuscita dopo $health_attempts tentativi"
fi
if ! check_worker; then
  rollback "il worker non è in esecuzione da 30 secondi senza riavvii"
fi

# --- 8. Riuscita e pulizia ---

# Prima .env.prec, il segno del rilascio non concluso, poi infra.prec: un'interruzione fra i due lascia infra.prec da
# sola, che il prossimo recupero toglie come avanzo di un rilascio riuscito.
if fs rm -f -- "$root/.env.prec"; then
  if ! fs rm -rf -- "$root/infra.prec"; then
    say "$sha7: avviso: infra.prec non tolta; la toglie il prossimo rilascio"
  fi
else
  say "$sha7: avviso: .env.prec non tolto; il prossimo rilascio lo tratta come un rilascio non concluso"
fi
remove_old_images
say "$sha7: rilascio riuscito"
finish 0
