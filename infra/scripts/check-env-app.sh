#!/usr/bin/env bash
# check-env-app.sh: controllo dei file di ambiente di app, worker e migrate su un server (specs/01-fondamenta.md,
# FON-T07b, note del piano, «infra/scripts/check-env-app.sh» e «File di ambiente dei server»; FON-002, FON-003,
# 01 §Variabili d'ambiente).
#
# Claude lo lancia dopo che l'utente ha scritto app.env, worker.env e migrate.env in /srv/app/env/:
#   ssh test bash /srv/app/infra/scripts/check-env-app.sh
# (in produzione solo dopo la conferma dell'utente). Legge da sé i tre file, e di postgres.env e caddy.env solo le righe
# che servono. Non li esegue mai (niente source, ".", eval o export) e non stampa mai un valore. Alla fine prova
# migrate.env con lo schema del CLI, in un container usa e getta senza dipendenze:
#   "$DC" run --rm --no-deps -T migrate node dist/cli.js fon-t07b-comando-inesistente
# che termina con 2 (comando sconosciuto) solo dopo che lo schema ha accettato l'ambiente, e con 1 se lo rifiuta
# (src/cli/run.ts), scrivendo sugli errori la riga «Comando fon-t07b-comando-inesistente rifiutato. <motivo>». Le sue
# righe non si stampano mai: l'uscita si butta, e gli errori restano in una variabile che serve solo a cercarvi quella
# riga.
#
# Ingressi, con i valori predefiniti dei server (CHECK_ENV_ROOT e CHECK_ENV_DIR servono al test unitario,
# tests/unit/infra/check-env-app.test.ts, che le punta a una cartella temporanea, e DC a un dc finto):
# - CHECK_ENV_ROOT (/srv/app): deploy-env (una sola riga, test oppure prod, letta come la legge dc) e gli esempi
#   infra/env.example/{app,worker,migrate}.env, copiati sui server con infra/;
# - CHECK_ENV_DIR ("$CHECK_ENV_ROOT/env"): app.env, worker.env, migrate.env, postgres.env e caddy.env;
# - DC (/srv/app/dc): l'involucro di Compose.
#
# Controlli, nell'ordine:
# - deploy-env: test (dominio foondaco.it, bucket dei file foondaco-file-test) oppure prod (foondaco.com,
#   foondaco-file), senza byte nulli. Altrimenti una sola riga e uscita 1, senza altri controlli.
# - postgres.env e caddy.env: dei nomi che servono (le quattro password dei ruoli, endpoint, regione, bucket e chiave
#   dei backup; BASE_DOMAIN) le righe che Compose leggerebbe con quel nome (OTHER_NAME_RE, con i suoi limiti); le altre
#   righe non si guardano. Ogni nome vuole una riga sola, nella forma esatta NOME=valore con il valore fatto di
#   [A-Za-z0-9._~:/?@+=,-], come negli altri tre file; le password sono di 64 caratteri esadecimali minuscoli. Un file
#   che manca o non si legge, e un nome che manca (anche NOME= senza valore), ripetuto (Compose prenderebbe l'ultima
#   riga) o scritto in un'altra forma (export, spazi, apici, commenti in coda, CR, NOME: valore) si segnalano, e i
#   controlli che ne dipendono si saltano.
# - app.env, worker.env, migrate.env, uno dopo l'altro:
#   1. file normale (non un collegamento), del proprietario che lancia lo script (id -un: sui server deploy), permessi
#      600; altrimenti una riga e il resto del file non si legge;
#   2. nessun byte nullo, che bash salterebbe e Compose no; altrimenti una riga e il contenuto non si controlla;
#   3. riga per riga: vuota, commento (# come primo carattere), NOME="" # facoltativa per un nome che nell'esempio ha
#      proprio quella riga, oppure NOME=valore con il valore fatto solo di [A-Za-z0-9._~:/?@+=,-]: così bash e Compose
#      leggono gli stessi valori. Ogni altra riga (spazi, apici, $, \, ritorni a capo CR, tabulazioni, export, commenti
#      in coda) è "formato non ammesso", con il numero della riga; un NOME= senza valore è "vuota"; un nome ripetuto è
#      "ripetuta" (vale l'ultima riga, come in Compose); un nome che non è nell'esempio lo si dice;
#   4. poi ogni nome dell'esempio, nell'ordine dell'esempio: "manca", oppure i controlli del suo valore, fermi al primo
#      che fallisce: niente CAMBIA; segnaposto (placeholder…) solo in STRIPE_WEBHOOK_SECRET, SENTRY_DSN, SDI_PROVIDER,
#      SDI_API_KEY e SDI_API_URL; NODE_ENV=production; APP_ENV uguale a deploy-env; PUBLIC_BASE_DOMAIN uguale al dominio
#      del server e a BASE_DOMAIN di caddy.env; gli indirizzi del database postgres://<ruolo>:<password di
#      postgres.env>@postgres:5432/app (app_user per DATABASE_URL dell'app e per ISOLATION_APP_DATABASE_URL, app_worker
#      per DATABASE_URL del worker, app_jobs per DATABASE_JOBS_URL, app_owner per DATABASE_OWNER_URL); JOB_PAYLOAD_KEY e
#      SHOP_SECRETS_KEY di 32 byte in base64 e chiavi diverse fra loro; BETTER_AUTH_SECRET di almeno 32 caratteri;
#      EMAIL_WEBHOOK_TOKEN di 64 caratteri esadecimali; STRIPE_SECRET_KEY sk_test_; STRIPE_WEBHOOK_SECRET whsec_;
#      S3_ENDPOINT https:// seguito dall'endpoint dei backup, S3_REGION uguale alla loro regione, S3_BUCKET il bucket dei
#      file del server e diverso da quello dei backup, S3_ACCESS_KEY_ID diversa dalla chiave dei backup;
#      EMAIL_PROVIDER=brevo; EMAIL_FROM noreply@ e il dominio del server; ADMIN_ALERT_EMAIL nella forma di un indirizzo.
#      Le variabili di SHARED_NAMES hanno lo stesso valore in tutti i file che le hanno: ognuna si confronta con il
#      primo valore che ha superato i suoi controlli.
# - Infine, se migrate.env ha superato il punto 1, la prova del CLI: con il codice 2 è riuscita; con il codice 1 e la
#   riga del rifiuto (CLI_REJECTED) all'inizio di una riga degli errori, lo schema rifiuta migrate.env; con ogni altro
#   esito, docker compose o il CLI sono terminati con quel codice.
# Le regole valgono anche dopo l'avvio iniziale: una facoltativa compilata o un segnaposto sostituito non le fanno
# fallire.
#
# Uscita, solo sullo standard output, righe fisse: una per problema, "fallito: <file> <NOME>: <motivo>",
# "fallito: <file>: <motivo>" o "fallito: <file> riga <n>: <motivo>" (il numero della riga, mai la riga); un motivo non
# contiene mai un valore. Poi "riuscito: …" (codice 0) oppure "fallito: <n> problemi" (codice 1). Interrotto: 130.
#
# I valori li maneggiano solo i comandi interni della shell: mai come argomento di un comando esterno (stat e id
# ricevono solo percorsi e argomenti fissi, "$DC" solo argomenti fissi), mai in un file, mai sull'uscita, mai
# nell'ambiente di un processo figlio. Le variabili che li tengono sono tutte in minuscolo.

set +x +v
set -u -o pipefail
umask 077
# Solo le righe fisse qui sotto arrivano a chi lancia lo script: i messaggi della shell (un file che manca, un comando
# che non parte) si buttano.
exec 2>/dev/null
# Confronti byte per byte: [A-Z], [a-z] e [0-9] valgono solo per le lettere e le cifre ASCII.
export LC_ALL=C
trap 'exit 130' INT TERM

# Una variabile dell'ambiente con lo stesso nome di una variabile interna porterebbe alla copia dello script il suo
# attributo di esportazione, anche a una variabile locale, e con esso un valore nell'ambiente di stat, id e "$DC": i
# nomi interni si tolgono prima di usarli.
unset -v attributes content domain domain_part environment errors exact example file file_bucket in_example job line \
  me mode n name names needed optional other owner password path prefix_a prefix_b present probe problems reference \
  reference_file repeated rest role seen status value value_of

CHECK_ENV_ROOT="${CHECK_ENV_ROOT:-/srv/app}"
CHECK_ENV_DIR="${CHECK_ENV_DIR:-$CHECK_ENV_ROOT/env}"
DC="${DC:-/srv/app/dc}"

LINE_RE='^([A-Z][A-Z0-9_]*)=(.*)$'
VALUE_RE='^[A-Za-z0-9._~:/?@+=,-]+$'
HEX64_RE='^[0-9a-f]{64}$'
KEY32_RE='^[A-Za-z0-9+/]{43}=$'
STAT_RE='^([0-7]+) (.+)$'
# Una riga di postgres.env o caddy.env che Compose leggerebbe come la variabile del gruppo 2: davanti al nome spazi, e
# export seguito da spazi; dopo il nome spazi e poi =, : (la forma YAML) oppure la fine della riga (il nome da solo, che
# Compose prende dal proprio ambiente). Per spazio vale ogni byte che non è un carattere ASCII visibile, quindi anche
# gli spazi Unicode che Compose salta: così si segnala anche qualche riga che Compose leggerebbe con un altro nome o
# rifiuterebbe. Si guardano solo le istruzioni all'inizio di una riga, e di quelle che Compose legge con il nome nessuna
# sfugge. Restano fuori un'istruzione dopo un apice di chiusura sulla stessa riga (A="x" NOME=valore) e le righe dentro
# un valore fra apici su più righe, che qui si leggono come righe a sé: forme che la procedura di scrittura dei file
# non produce.
OTHER_NAME_RE='^[^!-~]*(export[^!-~]+)?([A-Z][A-Z0-9_]*)[^!-~]*([=:]|$)'
OPTIONAL_MARK='"" # facoltativa'
BASE64_ALPHABET='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
# I segnaposto dell'avvio iniziale ammessi sui server (01 §Variabili d'ambiente, FON-T07b).
PLACEHOLDER_NAMES=' STRIPE_WEBHOOK_SECRET SENTRY_DSN SDI_PROVIDER SDI_API_KEY SDI_API_URL '
# Le variabili con lo stesso valore in tutti i file che le hanno.
SHARED_NAMES=' JOB_PAYLOAD_KEY SHOP_SECRETS_KEY STRIPE_SECRET_KEY S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID '
SHARED_NAMES+='S3_SECRET_ACCESS_KEY ADMIN_ALERT_EMAIL '
# L'inizio fisso della riga che il CLI scrive sugli errori quando lo schema rifiuta l'ambiente (src/cli/run.ts:
# «Comando <nome> rifiutato. <motivo>»).
CLI_REJECTED='Comando fon-t07b-comando-inesistente rifiutato.'

problems=0
# value_of["<file>/<NOME>"]: il valore dell'ultima riga NOME=valore accettata (vuoto se l'ultima riga del nome non ne ha
# uno valido); present["<file>/<NOME>"]: il nome compare in una riga; other["postgres.env/<NOME>"] e
# other["caddy.env/BASE_DOMAIN"]: i valori accettati degli altri due file; reference[<NOME>] e
# reference_file[<NOME>]: il valore con cui si confrontano le variabili di SHARED_NAMES e il file da cui viene.
declare -A value_of=() present=() other=() reference=() reference_file=()

fail() {
  printf 'fallito: %s\n' "$1"
  problems=$((problems + 1))
}

# postgres.env e caddy.env: $1 il file, poi i nomi che servono. Il valore di un nome va in other solo se il nome ha una
# riga sola, nella forma esatta NOME=valore, con un valore ammesso; altrimenti other non lo ha, e i controlli che ne
# dipendono si saltano.
read_other() {
  local file="$1" line name
  # needed: i nomi che servono; seen: quante righe Compose leggerebbe con il nome; exact: il resto della riga NOME=…,
  # se il nome ne ha una.
  local -A needed=() seen=() exact=()
  shift
  if ! [ -f "$CHECK_ENV_DIR/$file" ] || ! [ -r "$CHECK_ENV_DIR/$file" ]; then
    fail "$file: manca o non è leggibile"
    return
  fi
  for name in "$@"; do
    needed[$name]=1
  done
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line =~ $OTHER_NAME_RE ]] && [ -n "${needed[${BASH_REMATCH[2]}]-}" ]; then
      name="${BASH_REMATCH[2]}"
      seen[$name]=$((${seen[$name]-0} + 1))
      if [[ $line == "$name="* ]]; then
        exact[$name]="${line#*=}"
      fi
    fi
  done <"$CHECK_ENV_DIR/$file"
  for name in "$@"; do
    if [ "${seen[$name]-0}" -gt 1 ]; then
      fail "$file $name: ripetuta"
    elif [ -n "${seen[$name]-}" ] && [ -z "${exact[$name]+esatta}" ]; then
      fail "$file $name: formato non ammesso"
    elif [ -z "${exact[$name]-}" ]; then
      fail "$file $name: manca"
    elif ! [[ ${exact[$name]} =~ $VALUE_RE ]]; then
      fail "$file $name: formato non ammesso"
    else
      other[$file/$name]="${exact[$name]}"
      if [[ $name == *_PASSWORD && ! ${exact[$name]} =~ $HEX64_RE ]]; then
        fail "$file $name: non è di 64 caratteri esadecimali"
      fi
    fi
  done
}

# Una chiave di 32 byte in base64 che ha superato i controlli comuni (niente CAMBIA, nessun segnaposto).
is_key() {
  [[ $1 =~ $KEY32_RE && $1 != *CAMBIA* && $1 != placeholder* ]]
}

# Due chiavi base64 di 32 byte sono la stessa chiave se hanno uguali i primi 42 caratteri e i 4 bit alti del 43°: la
# decodifica ignora i 2 bassi, quindi testi diversi possono dare gli stessi byte (come distinctKeys di
# src/config/env.ts, che confronta i byte).
same_key() {
  local prefix_a="${BASE64_ALPHABET%%"${1:42:1}"*}" prefix_b="${BASE64_ALPHABET%%"${2:42:1}"*}"
  [ "${1:0:42}" = "${2:0:42}" ] && [ $((${#prefix_a} >> 2)) -eq $((${#prefix_b} >> 2)) ]
}

# La forma di un indirizzo email: una sola @, qualcosa prima, e dopo un punto che non è né il primo né l'ultimo
# carattere.
is_address() {
  local domain_part="${1#*@}"
  [[ $1 == ?*@* && $domain_part != *@* && $domain_part == *.* && $domain_part != .* && $domain_part != *. ]]
}

# Un indirizzo del database: $1 file, $2 nome, $3 valore, $4 ruolo, $5 nome della sua password in postgres.env. Senza
# la password (postgres.env manca, non la ha o non la ha in una riga sola valida, già segnalato) il controllo si salta.
check_url() {
  local file="$1" name="$2" value="$3" role="$4" password="${other[postgres.env/$5]-}"
  if [ -n "$password" ] && [ "$value" != "postgres://$role:$password@postgres:5432/app" ]; then
    fail "$file $name: non è l'indirizzo di $role con la password di postgres.env"
    return 1
  fi
  return 0
}

# Le regole proprie di una variabile: $1 file, $2 nome, $3 valore; 1 dopo aver stampato il problema.
check_rules() {
  local file="$1" name="$2" value="$3" job
  case "$file/$name" in
    */NODE_ENV)
      if [ "$value" != production ]; then
        fail "$file $name: non è production"
        return 1
      fi
      ;;
    */APP_ENV)
      if [ "$value" != "$environment" ]; then
        fail "$file $name: non è $environment (deploy-env)"
        return 1
      fi
      ;;
    */PUBLIC_BASE_DOMAIN)
      if [ "$value" != "$domain" ]; then
        fail "$file $name: non è $domain"
        return 1
      fi
      if [ -n "${other[caddy.env/BASE_DOMAIN]-}" ] && [ "$value" != "${other[caddy.env/BASE_DOMAIN]}" ]; then
        fail "$file $name: diversa da BASE_DOMAIN di caddy.env"
        return 1
      fi
      ;;
    app.env/DATABASE_URL | migrate.env/ISOLATION_APP_DATABASE_URL)
      check_url "$file" "$name" "$value" app_user APP_USER_PASSWORD || return 1
      ;;
    worker.env/DATABASE_URL)
      check_url "$file" "$name" "$value" app_worker APP_WORKER_PASSWORD || return 1
      ;;
    */DATABASE_JOBS_URL)
      check_url "$file" "$name" "$value" app_jobs APP_JOBS_PASSWORD || return 1
      ;;
    migrate.env/DATABASE_OWNER_URL)
      check_url "$file" "$name" "$value" app_owner APP_OWNER_PASSWORD || return 1
      ;;
    */BETTER_AUTH_SECRET)
      if [ "${#value}" -lt 32 ]; then
        fail "$file $name: ha meno di 32 caratteri"
        return 1
      fi
      ;;
    */JOB_PAYLOAD_KEY | */SHOP_SECRETS_KEY)
      if ! [[ $value =~ $KEY32_RE ]]; then
        fail "$file $name: non è una chiave di 32 byte in base64"
        return 1
      fi
      job="${value_of[$file/JOB_PAYLOAD_KEY]-}"
      if [ "$name" = SHOP_SECRETS_KEY ] && is_key "$job" && same_key "$job" "$value"; then
        fail "$file $name: stessa chiave di JOB_PAYLOAD_KEY"
        return 1
      fi
      ;;
    */EMAIL_WEBHOOK_TOKEN)
      if ! [[ $value =~ $HEX64_RE ]]; then
        fail "$file $name: non è di 64 caratteri esadecimali"
        return 1
      fi
      ;;
    */STRIPE_SECRET_KEY)
      if [[ $value != sk_test_* ]]; then
        fail "$file $name: non inizia con sk_test_"
        return 1
      fi
      ;;
    */STRIPE_WEBHOOK_SECRET)
      if [[ $value != whsec_* ]]; then
        fail "$file $name: non inizia con whsec_ e non è un segnaposto"
        return 1
      fi
      ;;
    */S3_ENDPOINT)
      if [ -n "${other[postgres.env/PGBACKREST_REPO1_S3_ENDPOINT]-}" ] &&
        [ "$value" != "https://${other[postgres.env/PGBACKREST_REPO1_S3_ENDPOINT]}" ]; then
        fail "$file $name: non è https:// seguito da PGBACKREST_REPO1_S3_ENDPOINT di postgres.env"
        return 1
      fi
      ;;
    */S3_REGION)
      if [ -n "${other[postgres.env/PGBACKREST_REPO1_S3_REGION]-}" ] &&
        [ "$value" != "${other[postgres.env/PGBACKREST_REPO1_S3_REGION]}" ]; then
        fail "$file $name: diversa da PGBACKREST_REPO1_S3_REGION di postgres.env"
        return 1
      fi
      ;;
    */S3_BUCKET)
      if [ "$value" != "$file_bucket" ]; then
        fail "$file $name: non è $file_bucket"
        return 1
      fi
      if [ "$value" = "${other[postgres.env/PGBACKREST_REPO1_S3_BUCKET]-}" ]; then
        fail "$file $name: uguale a PGBACKREST_REPO1_S3_BUCKET di postgres.env"
        return 1
      fi
      ;;
    */S3_ACCESS_KEY_ID)
      if [ "$value" = "${other[postgres.env/PGBACKREST_REPO1_S3_KEY]-}" ]; then
        fail "$file $name: uguale a PGBACKREST_REPO1_S3_KEY di postgres.env"
        return 1
      fi
      ;;
    */EMAIL_PROVIDER)
      if [ "$value" != brevo ]; then
        fail "$file $name: non è brevo"
        return 1
      fi
      ;;
    */EMAIL_FROM)
      if [ "$value" != "noreply@$domain" ]; then
        fail "$file $name: non è noreply@$domain"
        return 1
      fi
      ;;
    */ADMIN_ALERT_EMAIL)
      if ! is_address "$value"; then
        fail "$file $name: non è un indirizzo email"
        return 1
      fi
      ;;
  esac
  return 0
}

# I controlli del valore di una variabile dell'esempio: $1 file, $2 nome. Si ferma al primo che fallisce; un valore che
# li supera tutti diventa il riferimento della sua variabile, se è in SHARED_NAMES e non ne ha ancora uno.
check_value() {
  local file="$1" name="$2" value="${value_of[$1/$2]}"
  if [[ $value == *CAMBIA* ]]; then
    fail "$file $name: contiene CAMBIA"
    return
  fi
  if [[ $value == placeholder* ]]; then
    if [[ $PLACEHOLDER_NAMES != *" $name "* ]]; then
      fail "$file $name: segnaposto non ammesso"
    fi
    return
  fi
  check_rules "$file" "$name" "$value" || return
  if [[ $SHARED_NAMES == *" $name "* ]]; then
    if [ -z "${reference[$name]-}" ]; then
      reference[$name]="$value"
      reference_file[$name]="$file"
    elif [ "$value" != "${reference[$name]}" ]; then
      fail "$file $name: diversa da ${reference_file[$name]}"
    fi
  fi
}

# Uno dei tre file: $1 il nome. Restituisce 1 solo se il file non supera il primo controllo (file normale, proprietario,
# permessi).
check_env_file() {
  local file="$1" path="$CHECK_ENV_DIR/$1" example="$CHECK_ENV_ROOT/infra/env.example/$1"
  local attributes mode owner line n name rest probe
  local -a names=()
  local -A in_example=() optional=() repeated=()

  if [ -L "$path" ] || ! [ -f "$path" ]; then
    fail "$file: manca o non è un file normale"
    return 1
  fi
  attributes="$(stat -c '%a %U' -- "$path")"
  if ! [[ $attributes =~ $STAT_RE ]]; then
    fail "$file: manca o non è un file normale"
    return 1
  fi
  mode="${BASH_REMATCH[1]}"
  owner="${BASH_REMATCH[2]}"
  if [ "$owner" != "$me" ]; then
    fail "$file: proprietario $owner, atteso $me"
    return 1
  fi
  if [ "$mode" != 600 ]; then
    fail "$file: permessi $mode, attesi 600"
    return 1
  fi

  # Un byte nullo: il read delle righe lo salterebbe, Compose no, e i due leggerebbero valori diversi. read -d '' legge
  # fino al primo byte nullo, o alla fine del file, e finisce con 0 solo se ne trova uno; quello che legge non serve, e
  # si butta subito.
  if IFS= read -r -d '' probe <"$path"; then
    probe=''
    fail "$file: contiene un byte nullo"
    return 0
  fi
  probe=''

  # I nomi dell'esempio, nel suo ordine, e quelli che vi hanno la riga facoltativa.
  if ! [ -f "$example" ] || ! [ -r "$example" ]; then
    fail "infra/env.example/$file: manca o non è leggibile"
    return 0
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line =~ $LINE_RE ]]; then
      name="${BASH_REMATCH[1]}"
      if [ -z "${in_example[$name]-}" ]; then
        in_example[$name]=1
        names+=("$name")
      fi
      if [ "${BASH_REMATCH[2]}" = "$OPTIONAL_MARK" ]; then
        optional[$name]=1
      fi
    fi
  done <"$example"

  # Riga per riga: prima il nome (ripetuto, fuori dall'esempio), poi il valore (vuoto, formato).
  n=0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    if [ -z "$line" ] || [ "${line:0:1}" = '#' ]; then
      continue
    fi
    if ! [[ $line =~ $LINE_RE ]]; then
      fail "$file riga $n: formato non ammesso"
      continue
    fi
    name="${BASH_REMATCH[1]}"
    rest="${BASH_REMATCH[2]}"
    if [ -n "${present[$file/$name]-}" ]; then
      if [ -z "${repeated[$name]-}" ]; then
        repeated[$name]=1
        fail "$file $name: ripetuta"
      fi
    else
      present[$file/$name]=1
      if [ -z "${in_example[$name]-}" ]; then
        fail "$file $name: non è nell'esempio"
      fi
    fi
    value_of[$file/$name]=''
    if [ -n "${optional[$name]-}" ] && [ "$rest" = "$OPTIONAL_MARK" ]; then
      continue
    fi
    if [ -z "$rest" ]; then
      if [ -n "${optional[$name]-}" ]; then
        fail "$file $name: vuota (si scrive $name=$OPTIONAL_MARK)"
      else
        fail "$file $name: vuota"
      fi
    elif [[ $rest =~ $VALUE_RE ]]; then
      value_of[$file/$name]="$rest"
    else
      fail "$file riga $n: formato non ammesso"
    fi
  done <"$path"

  # Nome per nome, nell'ordine dell'esempio.
  for name in "${names[@]}"; do
    if [ -z "${present[$file/$name]-}" ]; then
      fail "$file $name: manca"
    elif [ -n "${value_of[$file/$name]}" ]; then
      check_value "$file" "$name"
    fi
  done
  return 0
}

# deploy-env, letto per intero come lo legge dc: test o prod, al più con un ritorno a capo finale. read -d '' legge fino
# al primo byte nullo, o alla fine del file, e finisce con 0 solo se trova un byte nullo: allora deploy-env non vale.
content=''
if IFS= read -r -d '' content <"$CHECK_ENV_ROOT/deploy-env"; then
  content=''
fi
case "$content" in
  test | test$'\n')
    environment=test domain=foondaco.it file_bucket=foondaco-file-test
    ;;
  prod | prod$'\n')
    environment=prod domain=foondaco.com file_bucket=foondaco-file
    ;;
  *)
    echo 'fallito: deploy-env: deve contenere una sola riga, test oppure prod'
    exit 1
    ;;
esac

me="$(id -un)"

read_other postgres.env APP_OWNER_PASSWORD APP_USER_PASSWORD APP_WORKER_PASSWORD APP_JOBS_PASSWORD \
  PGBACKREST_REPO1_S3_ENDPOINT PGBACKREST_REPO1_S3_REGION PGBACKREST_REPO1_S3_BUCKET PGBACKREST_REPO1_S3_KEY
read_other caddy.env BASE_DOMAIN
check_env_file app.env
check_env_file worker.env
if check_env_file migrate.env; then
  # Lo standard input da /dev/null: il container non legge nulla, e niente della sessione ssh viene consumato. Le righe
  # di Compose e del CLI possono contenere dettagli dell'ambiente: l'uscita si butta, e gli errori restano nella
  # variabile errors, mai stampata, solo per cercarvi la riga del rifiuto dello schema.
  errors="$("$DC" run --rm --no-deps -T migrate node dist/cli.js fon-t07b-comando-inesistente \
    2>&1 >/dev/null </dev/null)"
  status=$?
  case "$status" in
    2) ;;
    1)
      if [[ $'\n'$errors == *$'\n'"$CLI_REJECTED"* ]]; then
        fail 'migrate.env: il CLI la rifiuta (codice 1: ambiente non valido)'
      else
        fail 'migrate.env: docker compose o il CLI terminato con codice 1'
      fi
      ;;
    *) fail "migrate.env: docker compose o il CLI terminato con codice $status" ;;
  esac
  errors=''
fi

if [ "$problems" -eq 0 ]; then
  echo 'riuscito: app.env, worker.env e migrate.env controllati; migrate.env supera lo schema del CLI'
  exit 0
fi
if [ "$problems" -eq 1 ]; then
  echo 'fallito: 1 problema'
else
  echo "fallito: $problems problemi"
fi
exit 1
