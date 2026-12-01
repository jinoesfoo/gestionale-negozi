#!/usr/bin/env bash
# check-actionlint.sh: controlla i flussi di .github/workflows/ con actionlint, a versione fissata, nel passo
# «actionlint» di .github/workflows/ci.yml (specs/01-fondamenta.md, FON-T08, note del piano; FON-005, FON-006, FON-007).
#
# Scarica l'archivio di actionlint 1.7.12 per linux/amd64 dalla pagina dei rilasci di GitHub in una cartella temporanea
# (mktemp -d, tolta alla fine), ne controlla lo SHA-256 con `sha256sum -c` prima di estrarlo (un archivio diverso da
# quello atteso non si apre) ed esegue il programma dalla radice del repository (la cartella due livelli sopra lo
# script), dove trova da sé .github/workflows/. Per cambiare versione si cambiano insieme URL e SHA256, presi dalla
# pagina del rilascio (file dei checksum), con un rilascio pubblicato da almeno due settimane ([VERIFICA] 15 di
# FON-T08).
#
# Uso: bash infra/scripts/check-actionlint.sh
# Codici: quello di actionlint (0 nessun problema); 1 se lo scaricamento, il controllo dello SHA-256 o l'estrazione
# falliscono. Il test, solo sul testo, è tests/unit/ci/check-ci-scripts.test.ts.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
URL='https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz'
SHA256='8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8'
ARCHIVE='actionlint.tar.gz'

WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT

curl -fsSL --retry 3 -o "$WORK/$ARCHIVE" "$URL"
if ! (cd "$WORK" && printf '%s  %s\n' "$SHA256" "$ARCHIVE" | sha256sum -c -); then
  echo "ERRORE: lo SHA-256 dell'archivio di actionlint non è quello atteso: l'archivio non si apre" >&2
  exit 1
fi
tar -xzf "$WORK/$ARCHIVE" -C "$WORK"

cd "$ROOT"
status=0
"$WORK/actionlint" || status=$?
exit "$status"
