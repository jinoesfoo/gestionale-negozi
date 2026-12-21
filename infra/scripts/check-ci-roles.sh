#!/usr/bin/env bash
# check-ci-roles.sh: i ruoli del database della CI, nel passo «Ruoli del database» di .github/workflows/ci.yml
# (specs/01-fondamenta.md, §CI/CD e FON-T08, note del piano; FON-003).
#
# Il job dei test copia .env.test.example in .env.test e .env.test.owner.example in .env.test.owner: i test di
# integrazione si collegano con gli indirizzi di quei file, quindi infra/postgres/init/01-roles.sh crea i ruoli con le
# password degli esempi. Lo script legge, senza eseguire i file (niente source), le righe NOME=valore di
# - .env.test.owner.example: TEST_DATABASE_OWNER_URL, con il ruolo app_owner;
# - .env.test.example: TEST_DATABASE_APP_URL (app_user), TEST_DATABASE_WORKER_URL (app_worker) e
#   TEST_DATABASE_JOBS_URL (app_jobs);
# ognuna nella forma postgres://<ruolo>:<password>@<host>:<porta>/<database>, con il ruolo atteso (con più righe per lo
# stesso nome vale l'ultima). Poi, dalla radice del repository, esegue
#   bash infra/postgres/init/01-roles.sh
# con APP_OWNER_PASSWORD, APP_USER_PASSWORD, APP_WORKER_PASSWORD e APP_JOBS_PASSWORD presi dagli indirizzi e
# ROLES_TEMPLATE=infra/postgres/roles.sql.tpl. Le variabili PG* (il servizio PostgreSQL del job) e ROLES_ALLOW_CREATEDB
# arrivano a 01-roles.sh dall'ambiente del passo, così come sono: lo script non le imposta e non le cambia.
#
# Uso: bash infra/scripts/check-ci-roles.sh   (la radice è la cartella due livelli sopra lo script)
# Codici: 0 ruoli creati; 1 un file che manca, una variabile che manca o è vuota, un indirizzo in un'altra forma o con un
# altro ruolo (un messaggio per ogni problema, con il file e la variabile, mai la password; 01-roles.sh non parte);
# se 01-roles.sh fallisce, il suo codice. Il test è tests/unit/ci/check-ci-scripts.test.ts.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
URL_RE='^postgres://([^:@/]+):([^@/]+)@([^:@/]+):([0-9]+)/([^/?#]+)$'
OWNER_FILE='.env.test.owner.example'
TEST_FILE='.env.test.example'

problems=0
# password[<ruolo>]: la password letta dall'indirizzo del ruolo.
declare -A password=()

problem() {
  echo "ERRORE: $*" >&2
  problems=$((problems + 1))
}

# Il valore dell'ultima riga NOME=… di un file, senza eseguirlo; vuoto se il nome non ha righe. $1 il file, $2 il nome.
value_of() {
  local line value=''
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line == "$2="* ]]; then
      value="${line#"$2="}"
    fi
  done <"$1"
  printf '%s' "$value"
}

# $1 il file (dalla radice), $2 la variabile, $3 il ruolo atteso. I messaggi non citano mai il valore.
read_url() {
  local url
  url="$(value_of "$ROOT/$1" "$2")"
  if [ -z "$url" ]; then
    problem "$1: manca $2, o è vuota"
  elif ! [[ $url =~ $URL_RE ]]; then
    problem "$1: $2 non ha la forma postgres://<ruolo>:<password>@<host>:<porta>/<database>"
  elif [ "${BASH_REMATCH[1]}" != "$3" ]; then
    problem "$1: $2 deve usare il ruolo $3"
  else
    password[$3]="${BASH_REMATCH[2]}"
  fi
}

readable() {
  [ -f "$ROOT/$1" ] && { : <"$ROOT/$1"; } 2>/dev/null
}

if readable "$OWNER_FILE"; then
  read_url "$OWNER_FILE" TEST_DATABASE_OWNER_URL app_owner
else
  problem "manca il file $OWNER_FILE, o non si legge"
fi
if readable "$TEST_FILE"; then
  read_url "$TEST_FILE" TEST_DATABASE_APP_URL app_user
  read_url "$TEST_FILE" TEST_DATABASE_WORKER_URL app_worker
  read_url "$TEST_FILE" TEST_DATABASE_JOBS_URL app_jobs
else
  problem "manca il file $TEST_FILE, o non si legge"
fi
if [ "$problems" -gt 0 ]; then
  echo "ERRORE: ruoli non creati ($problems problemi negli esempi dei test)." >&2
  exit 1
fi

cd "$ROOT"
echo "Ruoli del database con le password di $OWNER_FILE e $TEST_FILE (infra/postgres/init/01-roles.sh)…"
status=0
APP_OWNER_PASSWORD="${password[app_owner]}" \
  APP_USER_PASSWORD="${password[app_user]}" \
  APP_WORKER_PASSWORD="${password[app_worker]}" \
  APP_JOBS_PASSWORD="${password[app_jobs]}" \
  ROLES_TEMPLATE=infra/postgres/roles.sql.tpl \
  bash infra/postgres/init/01-roles.sh || status=$?
if [ "$status" -ne 0 ]; then
  echo "ERRORE: infra/postgres/init/01-roles.sh terminato con codice $status" >&2
  exit "$status"
fi
echo "OK: ruoli app_owner, app_user, app_worker e app_jobs creati con le password degli esempi dei test."
