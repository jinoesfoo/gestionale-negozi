#!/usr/bin/env bash
# check-ci-test-int.sh: i test di integrazione in CI, nel passo «Test di integrazione» di .github/workflows/ci.yml, con
# il numero dei test saltati in un'annotazione (specs/01-fondamenta.md, §CI/CD e FON-T08, note del piano; FON-005;
# R-DATI-7: fra questi test c'è quello di separazione dei negozi, e un test rosso rende rosso il passo).
#
# Dalla radice del repository (la cartella due livelli sopra lo script) esegue
#   NO_COLOR=1 pnpm test:int --reporter=verbose --reporter=github-actions
# con l'uscita (standard output ed errori) sullo standard output e, insieme, in un file temporaneo (mktemp, tolto alla
# fine). Il secondo reporter serve: un reporter scritto sulla riga di comando sostituisce quelli predefiniti, fra cui,
# sotto GitHub Actions, github-actions (Vitest 5.1.0), che scrive l'annotazione ::error di ogni test rosso; senza, il
# nome del test rosso starebbe solo nel registro del job. Dall'ultima riga di riepilogo di Vitest (5.1.0, senza
# colori con NO_COLOR), per esempio
#         Tests  2 failed | 118 passed | 3 skipped (123)
# («K failed | » solo con test falliti, « | M skipped» solo con test saltati), prende M, 0 se la voce manca, e scrive
#   ::notice title=Test di integrazione::<M> test saltati
# Senza una riga di riepilogo (Vitest non è arrivato in fondo) scrive invece una riga «::warning::…».
#
# Uso: bash infra/scripts/check-ci-test-int.sh
# Codice: quello di pnpm. Il test è tests/unit/ci/check-ci-scripts.test.ts.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# La riga «Tests» del riepilogo, non quella «Test Files»: le voci di Vitest separate da « | », poi il totale fra
# parentesi.
ITEM='[0-9]+ (failed|passed|expected fail|skipped|todo)'
SUMMARY_RE="^[[:space:]]*Tests[[:space:]]+${ITEM}( \\| ${ITEM})* \\([0-9]+\\)[[:space:]]*\$"
SKIPPED_RE='(^|[^0-9])([0-9]+) skipped'

OUTPUT="$(mktemp)"
trap 'rm -f -- "$OUTPUT"' EXIT
trap 'exit 130' INT TERM

cd "$ROOT"
set +e
NO_COLOR=1 pnpm test:int --reporter=verbose --reporter=github-actions 2>&1 | tee "$OUTPUT"
statuses=("${PIPESTATUS[@]}")
set -e
status="${statuses[0]}"

summary=''
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  if [[ $line =~ $SUMMARY_RE ]]; then
    summary="$line"
  fi
done <"$OUTPUT"

if [ -n "$summary" ]; then
  skipped=0
  if [[ $summary =~ $SKIPPED_RE ]]; then
    skipped="${BASH_REMATCH[2]}"
  fi
  echo "::notice title=Test di integrazione::$skipped test saltati"
else
  echo '::warning::Test di integrazione: nessuna riga di riepilogo di Vitest, test saltati non contati'
fi
exit "$status"
