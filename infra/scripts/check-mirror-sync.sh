#!/usr/bin/env bash
# check-mirror-sync.sh: il controllo mensile dello specchio dei backup, sul server di test (specs/08-operativita.md,
# OPS-008, §pgBackRest «Copia specchio» e «Prova di ripristino mensile»; OPS-T01b, note del piano,
# «check-mirror-sync.sh»). Lo lancia Claude dalla postazione:
#
#   ssh test bash /srv/app/infra/scripts/check-mirror-sync.sh
#
# Legge backup-mirror.env e controlla la versione di rclone come backup-mirror.sh (mirror-env.sh), poi confronta
# l'origine con lo specchio:
#
#   rclone check mirrorsrc:<MIRROR_SRC_BUCKET> mirrordst:<MIRROR_DST_BUCKET> --one-way
#
# --one-way: conta solo che ogni oggetto dell'origine sia nello specchio, uguale; quello che lo specchio ha in più
# (versioni precedenti, oggetti non ancora scaduti) non è un errore. L'uscita di rclone si butta: nomi degli oggetti e
# differenze non servono qui, e se il controllo fallisce si guarda a mano. Sullo standard output una sola riga,
# «riuscito» o «fallito». Sugli errori si nominano al più le variabili del file di ambiente, mai un valore.
# Non prende il blocco di /srv/app/dc: legge soltanto, e un rilascio in corso non lo disturba.
#
# Uscita: 0 riuscito; 1 fallito (anche per un errore del file di ambiente o della versione di rclone); 2 per un
# argomento.
set -u -o pipefail

if [ "$#" -ne 0 ]; then
  echo 'check-mirror-sync.sh: uso: check-mirror-sync.sh (senza argomenti)' >&2
  exit 2
fi

failed() {
  echo fallito
  exit 1
}

# shellcheck source=infra/scripts/mirror-env.sh
if ! source "$(dirname -- "${BASH_SOURCE[0]}")/mirror-env.sh"; then
  echo 'check-mirror-sync.sh: errore: non riesco a caricare mirror-env.sh' >&2
  failed
fi
if ! mirror_env_load || ! mirror_rclone_version; then
  failed
fi

code=0
mirror_rclone rclone check "mirrorsrc:${mirror_env[MIRROR_SRC_BUCKET]}" "mirrordst:${mirror_env[MIRROR_DST_BUCKET]}" \
  --one-way </dev/null >/dev/null 2>&1 || code=$?
if [ "$code" -ne 0 ]; then
  echo "check-mirror-sync.sh: rclone check terminato con codice $code" >&2
  failed
fi
echo riuscito
