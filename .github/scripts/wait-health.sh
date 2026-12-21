#!/usr/bin/env bash
# wait-health.sh: dopo il rilascio, aspetta dal runner che /api/health del server risponda con la versione nuova, nei
# job di rilascio di .github/workflows/deploy-test.yml e deploy-prod.yml (specs/01-fondamenta.md, §CI/CD e FON-T08,
# note del piano, «Flussi di rilascio» e «Nomi fissati in fase test»; FON-006, FON-007).
#
# Uso: bash .github/scripts/wait-health.sh https://<dominio>/api/health
# Ambiente: SHA (la versione attesa, 40 cifre esadecimali minuscole); HEALTH_ATTEMPTS (predefinito 60) e
# HEALTH_INTERVAL (predefinito 5, in secondi), diversi solo nei test; RUNNER_TEMP, dove va il file della risposta.
#
# Ogni tentativo è `curl -s -o <file> -w '%{http_code}' --max-time 10 <indirizzo>`, senza -k, e riesce con HTTP 200
# e un corpo JSON con "version" uguale allo SHA, tutto, e "db":"ok" (placeholders non conta). Fra un tentativo e
# l'altro `sleep HEALTH_INTERVAL`, nessuno prima del primo: con i predefiniti, al più circa 15 minuti. Scrive una riga
# per ogni tentativo fallito, con il codice HTTP o quello di curl, mai il corpo della risposta.
# Codici: 0 riuscito; 1 nessuna risposta giusta dopo HEALTH_ATTEMPTS tentativi, oppure uso sbagliato, con una riga
# ::error::. Il test è tests/unit/ci/release-scripts.test.ts.
set -euo pipefail

SHA_RE='^[0-9a-f]{40}$'
URL_RE='^https://[^[:space:]]+$'
ATTEMPTS_RE='^[1-9][0-9]{0,4}$'
INTERVAL_RE='^[0-9]{1,4}$'
DB_RE='"db"[[:space:]]*:[[:space:]]*"ok"'

# Un'annotazione di GitHub Actions sull'uscita standard: $1 il tipo (error o notice), $2 il messaggio, con %, CR e LF
# codificati come vuole GitHub.
annotate() {
  local text="$2"
  text="${text//"%"/%25}"
  text="${text//$'\r'/%0D}"
  text="${text//$'\n'/%0A}"
  printf '::%s::%s\n' "$1" "$text"
}

fail() {
  annotate error "wait-health.sh: $1"
  exit 1
}

if [ "$#" -ne 1 ] || ! [[ $1 =~ $URL_RE ]]; then
  fail 'uso: bash .github/scripts/wait-health.sh https://<dominio>/api/health'
fi
url="$1"
if ! [[ ${SHA:-} =~ $SHA_RE ]]; then
  fail 'SHA deve essere di 40 cifre esadecimali minuscole'
fi
attempts="${HEALTH_ATTEMPTS:-60}"
interval="${HEALTH_INTERVAL:-5}"
if ! [[ $attempts =~ $ATTEMPTS_RE ]]; then
  fail 'HEALTH_ATTEMPTS deve essere un intero positivo'
fi
if ! [[ $interval =~ $INTERVAL_RE ]]; then
  fail 'HEALTH_INTERVAL deve essere un intero, in secondi'
fi
# La versione intera, fra virgolette: né le prime cifre né una versione più lunga.
version_re="\"version\"[[:space:]]*:[[:space:]]*\"$SHA\""

body_file="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/salute.XXXXXX")" || fail 'mktemp non riuscito'
trap 'rm -f -- "$body_file"' EXIT
trap 'exit 130' INT TERM

n=1
while :; do
  : >"$body_file"
  code=0
  http="$(curl -s -o "$body_file" -w '%{http_code}' --max-time 10 "$url")" || code=$?
  if [ "$code" -ne 0 ]; then
    reason="curl terminato con codice $code"
  elif [ "$http" != 200 ]; then
    reason="HTTP $http"
  else
    body="$(<"$body_file")"
    if [[ $body =~ $version_re && $body =~ $DB_RE ]]; then
      printf 'wait-health.sh: %s risponde con la versione %s e il database ok (tentativo %s di %s)\n' \
        "$url" "${SHA:0:7}" "$n" "$attempts"
      exit 0
    fi
    reason="HTTP 200, ma senza la versione ${SHA:0:7} o senza il database ok"
  fi
  printf 'wait-health.sh: tentativo %s di %s: %s\n' "$n" "$attempts" "$reason"
  if [ "$n" -ge "$attempts" ]; then
    break
  fi
  n=$((n + 1))
  sleep "$interval"
done
fail "$url non risponde con la versione $SHA e il database ok dopo $attempts tentativi (l'ultimo: $reason)"
