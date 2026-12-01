#!/usr/bin/env bash
# mark-tested.sh: aggiunge il tag tested-<SHA> all'immagine dell'app provata sul server di test, ultimo passo del job
# `rilascio-test` di .github/workflows/deploy-test.yml (specs/01-fondamenta.md, §CI/CD e FON-T08, note del piano,
# «Flussi di rilascio»; FON-006, FON-007): deploy-prod.yml rilascia in produzione solo uno SHA che ha tested-.
#
# Uso, dopo l'accesso a GHCR e solo dopo un rilascio riuscito, con la salute controllata dal runner:
#   bash .github/scripts/mark-tested.sh
# Ambiente: SHA (40 cifre esadecimali minuscole), REF (github.ref), IMAGE_PREFIX (predefinito
# ghcr.io/jinoesfoo/gestionale-negozi; un altro valore serve solo ai test).
#
# Con REF diverso da refs/heads/main esce con 1 senza nessun comando docker: tested- nasce solo dai rilasci di main.
# Poi legge <prefisso>-app:<SHA>, che deve esserci, e <prefisso>-app:tested-<SHA>, con `docker buildx imagetools
# inspect` ([VERIFICA] 7: il digest della prima riga Digest: in prima colonna; «ERROR: <riferimento>: not found» è un
# tag mancante, ogni altra risposta un errore del registro):
# - tested- presente con il digest di <SHA>: niente da fare;
# - tested- presente con un altro digest: errore, e il tag resta com'è;
# - tested- mancante: `docker buildx imagetools create --prefer-index=false -t <tested> <app>`, che fa una copia
#   esatta, poi rilegge i due tag: i due digest devono essere uguali fra loro e a quello letto prima.
# Codici: 0 tested-<SHA> c'è, con il digest di <SHA>; 1 ogni errore, con una riga ::error::.
# Il test è tests/unit/ci/release-scripts.test.ts.
set -euo pipefail

PREFIX="${IMAGE_PREFIX:-ghcr.io/jinoesfoo/gestionale-negozi}"
SHA_RE='^[0-9a-f]{40}$'
DIGEST_RE='^Digest:[[:space:]]+(sha256:[0-9a-f]{64})[[:space:]]*$'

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
  annotate error "mark-tested.sh: $1"
  exit 1
}

say() {
  printf 'mark-tested.sh: %s\n' "$1"
}

# Legge il tag $1 sul registro: found=yes e digest=sha256:…, oppure found=no se il registro risponde «not found».
# Ogni altra risposta è un errore.
read_tag() {
  local ref="$1" out line first='' code=0
  found=''
  digest=''
  out="$(docker buildx imagetools inspect "$ref" 2>&1)" || code=$?
  if [ "$code" -eq 0 ]; then
    while IFS= read -r line; do
      if [[ $line == Digest:* ]]; then
        first="$line"
        break
      fi
    done <<<"$out"
    if ! [[ $first =~ $DIGEST_RE ]]; then
      fail "imagetools inspect $ref: manca la riga Digest: con un digest sha256"
    fi
    found=yes
    digest="${BASH_REMATCH[1]}"
    return 0
  fi
  if [ "$code" -eq 1 ]; then
    while IFS= read -r line; do
      if [ "${line%$'\r'}" = "ERROR: $ref: not found" ]; then
        found=no
        return 0
      fi
    done <<<"$out"
  fi
  fail "imagetools inspect $ref terminato con codice $code: $out"
}

if [ "${REF:-}" != refs/heads/main ]; then
  fail "tested- si aggiunge solo nei rilasci di refs/heads/main, non con REF «${REF:-}»"
fi
if ! [[ ${SHA:-} =~ $SHA_RE ]]; then
  fail 'SHA deve essere di 40 cifre esadecimali minuscole'
fi
app="$PREFIX-app:$SHA"
tested="$PREFIX-app:tested-$SHA"

read_tag "$app"
if [ "$found" != yes ]; then
  fail "$app non c'è su GHCR"
fi
app_digest="$digest"

read_tag "$tested"
if [ "$found" = yes ]; then
  if [ "$digest" = "$app_digest" ]; then
    say "$tested c'è già, con il digest di $app ($digest): niente da fare"
    exit 0
  fi
  fail "$tested c'è già, ma con il digest $digest invece di $app_digest: il tag resta com'è"
fi

docker buildx imagetools create --prefer-index=false -t "$tested" "$app" ||
  fail "imagetools create di $tested non riuscito"
read_tag "$tested"
if [ "$found" != yes ]; then
  fail "$tested non c'è su GHCR dopo imagetools create"
fi
tested_digest="$digest"
read_tag "$app"
if [ "$found" != yes ]; then
  fail "$app non c'è più su GHCR"
fi
if [ "$tested_digest" != "$digest" ] || [ "$digest" != "$app_digest" ]; then
  fail "$tested ha il digest $tested_digest, $app ha $digest (prima $app_digest): devono essere uguali"
fi
say "creato $tested, con il digest di $app ($tested_digest)"
