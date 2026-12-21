#!/usr/bin/env bash
# main-tip.sh: nel job `rilascio-test` di .github/workflows/deploy-test.yml, il rilascio di un'unione su main si ferma
# se il suo SHA non è più la punta di main, perché una costruzione più lenta rimetterebbe in servizio codice vecchio
# (specs/01-fondamenta.md, FON-T08, note del piano, «Come si legge il testo», ordine dei rilasci; FON-006).
#
# Uso, solo sui rilasci di refs/heads/main: bash .github/scripts/main-tip.sh
# Ambiente: SHA (github.sha), GITHUB_REPOSITORY, GITHUB_OUTPUT, GH_TOKEN per gh.
#
# Legge la punta di main con `gh api repos/<repository>/commits/main --jq .sha` e aggiunge in fondo a GITHUB_OUTPUT
# tip=true se è lo SHA; altrimenti tip=false e una riga ::notice:: (ssh, salute e tested- si saltano: li fa il
# rilascio della punta). Se gh fallisce, o risponde con altro che uno SHA, non scrive tip.
# Codici: 0 tip scritto; 1 ogni errore, con una riga ::error::. Il test è tests/unit/ci/release-scripts.test.ts.
set -euo pipefail

SHA_RE='^[0-9a-f]{40}$'
REPOSITORY_RE='^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'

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
  annotate error "main-tip.sh: $1"
  exit 1
}

if ! [[ ${SHA:-} =~ $SHA_RE ]]; then
  fail 'SHA deve essere di 40 cifre esadecimali minuscole'
fi
if ! [[ ${GITHUB_REPOSITORY:-} =~ $REPOSITORY_RE ]]; then
  fail 'GITHUB_REPOSITORY deve essere <proprietario>/<repository>'
fi
if [ -z "${GITHUB_OUTPUT:-}" ]; then
  fail 'manca GITHUB_OUTPUT'
fi

code=0
tip="$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)" || code=$?
if [ "$code" -ne 0 ]; then
  fail "gh api repos/$GITHUB_REPOSITORY/commits/main terminato con codice $code"
fi
if ! [[ $tip =~ $SHA_RE ]]; then
  fail 'gh api non ha risposto con lo SHA della punta di main'
fi

if [ "$tip" = "$SHA" ]; then
  printf 'tip=true\n' >>"$GITHUB_OUTPUT" || fail 'non riesco a scrivere in GITHUB_OUTPUT'
  printf 'main-tip.sh: %s è ancora la punta di main: il rilascio prosegue\n' "${SHA:0:7}"
else
  printf 'tip=false\n' >>"$GITHUB_OUTPUT" || fail 'non riesco a scrivere in GITHUB_OUTPUT'
  message="main-tip.sh: la punta di main è ${tip:0:7}, non più ${SHA:0:7}: niente rilascio né tested- per"
  annotate notice "$message ${SHA:0:7}, li fa il rilascio della punta"
fi
