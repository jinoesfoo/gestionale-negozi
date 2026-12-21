#!/usr/bin/env bash
# check-ci-s3.sh: aspetta che il bucket dell'emulatore S3 abbia il versioning attivo, nel passo «Emulatore S3» di
# .github/workflows/ci.yml (specs/01-fondamenta.md, §CI/CD e FON-T08, note del piano; FON-005: i test di integrazione
# usano il bucket versionato di infra/compose.dev.yml, servizi s3 e s3-init, con le credenziali di .env.test).
#
# Legge dal file dato, senza eseguirlo (niente source), le righe NOME=valore di S3_ENDPOINT, S3_REGION, S3_BUCKET,
# S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY (con più righe per lo stesso nome vale l'ultima), poi chiede il versioning del
# bucket (GetBucketVersioning) con
#   curl -sS --max-time 5 --aws-sigv4 aws:amz:<regione>:s3 --user <chiave>:<segreto> <endpoint>/<bucket>?versioning
# finché la risposta contiene <Status>Enabled</Status>: al più S3_WAIT_ATTEMPTS tentativi (predefinito 30), con
# `sleep 2` fra un tentativo e l'altro. Non stampa mai le credenziali né la risposta, che può citare la chiave: solo il
# bucket, il numero del tentativo e il codice di curl; i messaggi d'errore di curl arrivano così come sono.
#
# Uso: bash infra/scripts/check-ci-s3.sh <file>   (in CI: bash infra/scripts/check-ci-s3.sh .env.test)
# Codici: 0 versioning attivo, con una riga «OK: …» che nomina il bucket; 1 un file o una variabile che manca (il
# messaggio li nomina), oppure il versioning non attivo dopo l'ultimo tentativo; 2 uso sbagliato (argomenti,
# S3_WAIT_ATTEMPTS che non è un intero positivo). Il test è tests/unit/ci/check-ci-scripts.test.ts.
set -euo pipefail

usage() {
  echo 'uso: bash infra/scripts/check-ci-s3.sh <file>' >&2
  exit 2
}

fail() {
  echo "ERRORE: $*" >&2
  exit 1
}

if [ "$#" -ne 1 ]; then
  usage
fi
FILE="$1"
ATTEMPTS="${S3_WAIT_ATTEMPTS:-30}"
if ! [[ $ATTEMPTS =~ ^[1-9][0-9]{0,3}$ ]]; then
  echo 'ERRORE: S3_WAIT_ATTEMPTS deve essere un intero positivo' >&2
  usage
fi
if [ ! -f "$FILE" ] || ! { : <"$FILE"; } 2>/dev/null; then
  fail "manca il file $FILE, o non si legge"
fi

# Il valore dell'ultima riga NOME=… del file, senza eseguirlo; vuoto se il nome non ha righe. $1 il nome.
value_of() {
  local line value=''
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line == "$1="* ]]; then
      value="${line#"$1="}"
    fi
  done <"$FILE"
  printf '%s' "$value"
}

endpoint="$(value_of S3_ENDPOINT)"
region="$(value_of S3_REGION)"
bucket="$(value_of S3_BUCKET)"
key="$(value_of S3_ACCESS_KEY_ID)"
secret="$(value_of S3_SECRET_ACCESS_KEY)"
missing=0
for name in S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
  if [ -z "$(value_of "$name")" ]; then
    echo "ERRORE: $FILE: manca $name, o è vuota" >&2
    missing=$((missing + 1))
  fi
done
if [ "$missing" -gt 0 ]; then
  exit 1
fi

url="$endpoint/$bucket?versioning"
attempt=1
while :; do
  code=0
  answer="$(curl -sS --max-time 5 --aws-sigv4 "aws:amz:$region:s3" --user "$key:$secret" "$url")" || code=$?
  if [[ $answer == *'<Status>Enabled</Status>'* ]]; then
    echo "OK: il bucket $bucket ha il versioning attivo (tentativo $attempt di $ATTEMPTS)."
    exit 0
  fi
  if [ "$code" -ne 0 ]; then
    echo "Tentativo $attempt di $ATTEMPTS: curl terminato con codice $code."
  else
    echo "Tentativo $attempt di $ATTEMPTS: il versioning del bucket $bucket non è ancora attivo."
  fi
  if [ "$attempt" -ge "$ATTEMPTS" ]; then
    break
  fi
  attempt=$((attempt + 1))
  sleep 2
done
fail "il versioning del bucket $bucket non è attivo dopo $ATTEMPTS tentativi"
