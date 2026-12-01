#!/usr/bin/env bash
# verify-prod.sh: il job `verifica` di .github/workflows/deploy-prod.yml, che viene prima del rilascio in produzione e
# della sua approvazione (specs/01-fondamenta.md, §CI/CD e FON-T08, note del piano, «Flussi di rilascio»; FON-007):
# così l'utente non approva un rilascio destinato a fallire.
#
# Uso, dopo l'accesso a GHCR in sola lettura: bash .github/scripts/verify-prod.sh
# Ambiente: SHA (il commit del tag v*), GITHUB_REPOSITORY, GH_TOKEN per gh, IMAGE_PREFIX (predefinito
# ghcr.io/jinoesfoo/gestionale-negozi; un altro valore serve solo ai test).
#
# Controlli, nell'ordine, ognuno solo se il precedente è riuscito:
# 1. SHA di 40 cifre esadecimali minuscole;
# 2. il commit sta su main: `gh api repos/<repository>/compare/<SHA>...main --jq .status` risponde identical o ahead
#    (con behind o diverged il commit non è su main);
# 3. <prefisso>-app:<SHA> e <prefisso>-app:tested-<SHA> ci sono, con lo stesso digest, letti con `docker buildx
#    imagetools inspect` ([VERIFICA] 7: il digest della prima riga Digest: in prima colonna; ogni altra risposta, tag
#    mancante compreso, è un errore). tested- lo aggiunge deploy-test.yml solo dopo il rilascio riuscito sul server di
#    test.
# Legge soltanto: non costruisce, non pubblica, non crea tag.
# Codici: 0 tutto in ordine; 1 ogni errore, con una riga ::error::. Il test è tests/unit/ci/release-scripts.test.ts.
set -euo pipefail

PREFIX="${IMAGE_PREFIX:-ghcr.io/jinoesfoo/gestionale-negozi}"
SHA_RE='^[0-9a-f]{40}$'
REPOSITORY_RE='^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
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
  annotate error "verify-prod.sh: $1"
  exit 1
}

say() {
  printf 'verify-prod.sh: %s\n' "$1"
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

if ! [[ ${SHA:-} =~ $SHA_RE ]]; then
  fail 'SHA deve essere di 40 cifre esadecimali minuscole'
fi
if ! [[ ${GITHUB_REPOSITORY:-} =~ $REPOSITORY_RE ]]; then
  fail 'GITHUB_REPOSITORY deve essere <proprietario>/<repository>'
fi

code=0
status="$(gh api "repos/$GITHUB_REPOSITORY/compare/$SHA...main" --jq .status)" || code=$?
if [ "$code" -ne 0 ]; then
  fail "gh api repos/$GITHUB_REPOSITORY/compare/$SHA...main terminato con codice $code"
fi
case "$status" in
  identical | ahead)
    say "il commit $SHA sta su main (compare: $status)"
    ;;
  *)
    fail "il commit $SHA non sta su main (compare risponde «$status»): niente rilascio in produzione"
    ;;
esac

app="$PREFIX-app:$SHA"
tested="$PREFIX-app:tested-$SHA"
read_tag "$app"
if [ "$found" != yes ]; then
  fail "$app non c'è su GHCR"
fi
app_digest="$digest"
read_tag "$tested"
if [ "$found" != yes ]; then
  fail "$tested non c'è su GHCR: lo SHA non è stato provato sul server di test"
fi
if [ "$digest" != "$app_digest" ]; then
  fail "$tested ha il digest $digest, diverso da quello di $app ($app_digest)"
fi
say "$tested c'è, con il digest di $app ($app_digest)"
