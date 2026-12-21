#!/usr/bin/env bash
# check-mirror-record.sh: la prova del comando forzato di produzione con la chiave dedicata della copia specchio
# (specs/08-operativita.md, OPS-008; OPS-T01b, testo del compito e note del piano, «check-mirror-record.sh»). Lo lancia
# Claude dalla postazione, dopo il rilascio v* di OPS-T01b:
#
#   ssh test bash /srv/app/infra/scripts/check-mirror-record.sh
#
# Legge backup-mirror.env come backup-mirror.sh (mirror-env.sh) e chiama la produzione con mirror_ssh, le stesse
# opzioni di ssh della copia notturna. La voce di authorized_keys della produzione forza
# ops:record-backup --kind mirror --args-from-env SSH_ORIGINAL_COMMAND: le parole dopo `--` arrivano lì. Nell'ordine:
#   --kind full --ok true          rifiutata (2): il tipo lo decide solo il comando forzato
#   --ok true --message prova      rifiutata (2): niente testo libero dalla chiave dedicata
#   --ok true --sconosciuta 1      rifiutata (2): niente opzioni sconosciute
#   --ok true --bytes abc          rifiutata (2): solo numeri
#   --ok true --duration-s 0 --bytes 0 --objects 0
#                                  accettata (0): scrive una riga mirror riuscita in ops_backup_runs
# L'ultima chiamata valida tiene fuori il 64 del segnaposto di FON-T06: un comando che rifiuta tutto non passa.
# Si ferma al primo codice diverso da quello atteso. L'uscita del comando remoto si butta; sullo standard output una
# sola riga, «riuscito» o «fallito». Sugli errori si nominano al più le variabili del file di ambiente, mai un valore.
# Non usa rclone e non prende il blocco di /srv/app/dc.
#
# Uscita: 0 riuscito; 1 fallito (anche per un errore del file di ambiente); 2 per un argomento.
set -u -o pipefail

if [ "$#" -ne 0 ]; then
  echo 'check-mirror-record.sh: uso: check-mirror-record.sh (senza argomenti)' >&2
  exit 2
fi

failed() {
  echo fallito
  exit 1
}

# shellcheck source=infra/scripts/mirror-env.sh
if ! source "$(dirname -- "${BASH_SOURCE[0]}")/mirror-env.sh"; then
  echo 'check-mirror-record.sh: errore: non riesco a caricare mirror-env.sh' >&2
  failed
fi
if ! mirror_env_load; then
  failed
fi

# Ogni voce: le parole del comando remoto, poi «|» e il codice atteso.
calls=(
  '--kind full --ok true|2'
  '--ok true --message prova|2'
  '--ok true --sconosciuta 1|2'
  '--ok true --bytes abc|2'
  '--ok true --duration-s 0 --bytes 0 --objects 0|0'
)
for call in "${calls[@]}"; do
  remote=${call%|*}
  expected=${call##*|}
  read -r -a words <<<"$remote"
  code=0
  mirror_ssh "${words[@]}" >/dev/null 2>&1 || code=$?
  if [ "$code" -ne "$expected" ]; then
    echo "check-mirror-record.sh: «$remote» terminato con codice $code, atteso $expected" >&2
    failed
  fi
done
echo riuscito
