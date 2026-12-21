#!/usr/bin/env bash
# backup-mirror.sh: la copia specchio notturna dei backup di produzione, sul server di test (specs/08-operativita.md,
# OPS-008 e OPS-003, §pgBackRest «Copia specchio»; OPS-T01b, note del piano, «backup-mirror.sh»). La lancia il timer
# backup-mirror dell'utente deploy (infra/systemd/backup-mirror.timer, alle 5:30 Europe/Rome, dopo il backup):
#
#   bash /srv/app/infra/scripts/backup-mirror.sh
#
# I passi, nell'ordine:
# 1. Nessun argomento, altrimenti uscita 2.
# 2. Il blocco di /srv/app/dc, come backup.sh (01, FON-T08, note del piano, «Blocco»): dc.lock in DC_ROOT (predefinita
#    /srv/app) sul descrittore 9, atteso con flock al più BACKUP_MIRROR_LOCK_WAIT secondi (predefiniti 1200, 20 minuti),
#    tenuto fino alla fine, con DC_LOCKED=1 esportata. Così un rilascio non sostituisce gli script mentre la copia
#    gira. Se il blocco non si prende, uscita 1.
# 3. backup-mirror.env e la versione di rclone (mirror-env.sh). Con un errore uscita 1, senza copia e senza
#    registrazione: un giorno senza copia lo segnala /api/health/deep in produzione (OPS-010).
# 4. La copia, sotto `timeout 3h`:
#      rclone sync mirrorsrc:<MIRROR_SRC_BUCKET> mirrordst:<MIRROR_DST_BUCKET> --checksum --stats-one-line \
#        --use-json-log --stats-log-level NOTICE
#    Lo specchio è versionato: una cancellazione nell'origine diventa un delete marker, e la versione precedente resta
#    fino alla scadenza del ciclo di vita (45 giorni). Le due opzioni in più fanno uscire le statistiche come righe
#    JSON al livello normale: dall'ultima si leggono bytes e transfers (byte e oggetti copiati), senza jq. L'uscita di
#    rclone passa nel journal del timer (e in un file temporaneo, solo per leggerne le statistiche).
# 5. La registrazione in produzione, in ops_backup_runs (kind mirror), con mirror_ssh: la voce di authorized_keys della
#    produzione forza ops:record-backup --kind mirror --args-from-env SSH_ORIGINAL_COMMAND, che accetta solo numeri.
#      -- --ok true --duration-s <n> --bytes <n> --objects <n>   copia riuscita e statistiche lette
#      -- --ok false --duration-s <n>                            copia fallita o statistiche illeggibili
#    Il codice 64 (il segnaposto di FON-T06, in produzione fino al rilascio v* di OPS-T01b) dà un avviso e la
#    registrazione si salta; ogni altro codice diverso da 0, compreso il 255 di una chiave dell'host che non
#    corrisponde a backup-mirror.known_hosts, è un errore. L'uscita del comando remoto passa nel journal.
# Le chiavi S3 non escono mai: stanno solo nell'ambiente di rclone (mirror-env.sh), e rclone dalla 1.75.1 le toglie
# anche dal proprio log.
#
# Uscita: 0 copia riuscita e registrata (o registrazione saltata con 64); 1 negli altri casi; 2 per un argomento.
set -u -o pipefail

if [ "$#" -ne 0 ]; then
  echo 'backup-mirror.sh: uso: backup-mirror.sh (senza argomenti)' >&2
  exit 2
fi

lock_file="${DC_ROOT:-/srv/app}/dc.lock"
if ! exec 9>>"$lock_file"; then
  echo "backup-mirror.sh: errore: non riesco ad aprire il blocco $lock_file" >&2
  exit 1
fi
lock_wait="${BACKUP_MIRROR_LOCK_WAIT:-1200}"
if ! flock -n 9; then
  # Occupato: lo si dice nel journal, così una copia in attesa non sembra bloccata.
  echo "backup-mirror.sh: aspetto il blocco $lock_file (rilascio in corso), al più $lock_wait secondi" >&2
  if ! flock -w "$lock_wait" 9; then
    echo "backup-mirror.sh: errore: blocco $lock_file occupato da più di $lock_wait secondi: copia non eseguita" >&2
    exit 1
  fi
  echo 'backup-mirror.sh: blocco preso' >&2
fi
export DC_LOCKED=1

# shellcheck source=infra/scripts/mirror-env.sh
if ! source "$(dirname -- "${BASH_SOURCE[0]}")/mirror-env.sh"; then
  echo 'backup-mirror.sh: errore: non riesco a caricare mirror-env.sh' >&2
  exit 1
fi
if ! mirror_env_load || ! mirror_rclone_version; then
  echo 'backup-mirror.sh: errore: copia non eseguita' >&2
  exit 1
fi

if ! log_file=$(mktemp); then
  echo 'backup-mirror.sh: errore: non riesco a creare il file temporaneo del log di rclone' >&2
  exit 1
fi
trap 'rm -f -- "$log_file"' EXIT

start=$SECONDS
# Lo standard error di rclone (il log JSON) va nel journal e nel file temporaneo; lo standard output nel journal.
exec 3>&1
mirror_rclone timeout 3h rclone sync "mirrorsrc:${mirror_env[MIRROR_SRC_BUCKET]}" \
  "mirrordst:${mirror_env[MIRROR_DST_BUCKET]}" --checksum --stats-one-line --use-json-log --stats-log-level NOTICE \
  </dev/null 2>&1 1>&3 3>&- | tee -- "$log_file" >&2
codes=("${PIPESTATUS[@]}")
exec 3>&-
sync_code=${codes[0]}
tee_code=${codes[1]:-1}
duration=$((SECONDS - start))

# bytes e transfers dall'ultima riga delle statistiche: le chiavi dell'oggetto "stats", fuori dalla lista
# "transferring" dei trasferimenti in corso, che ha anche lei dei "bytes".
bytes=''
objects=''
read_stats() {
  local line stats
  line=$(grep -F '"stats":{' -- "$log_file" | tail -n 1) || return 1
  stats=${line#*'"stats":{'}
  stats=$(printf '%s\n' "$stats" | sed -E 's/"transferring":\[[^]]*\]//') || return 1
  [[ $stats =~ (^|,)\"bytes\":([0-9]+)[,}] ]] || return 1
  bytes=${BASH_REMATCH[2]}
  [[ $stats =~ (^|,)\"transfers\":([0-9]+)[,}] ]] || return 1
  objects=${BASH_REMATCH[2]}
}

copied=0
if [ "$sync_code" -eq 124 ]; then
  echo "backup-mirror.sh: errore: rclone sync interrotto dopo 3 ore (codice 124)" >&2
elif [ "$sync_code" -ne 0 ]; then
  echo "backup-mirror.sh: errore: rclone sync terminato con codice $sync_code" >&2
elif [ "$tee_code" -ne 0 ] || ! read_stats; then
  echo 'backup-mirror.sh: errore: copia riuscita, ma statistiche di rclone non lette (bytes e transfers)' >&2
else
  copied=1
fi

if [ "$copied" -eq 1 ]; then
  remote=(--ok true --duration-s "$duration" --bytes "$bytes" --objects "$objects")
else
  remote=(--ok false --duration-s "$duration")
fi
record_code=0
mirror_ssh "${remote[@]}" || record_code=$?
record_failed=0
case $record_code in
  0) ;;
  64) echo 'backup-mirror.sh: avviso: ops:record-backup non ancora disponibile in produzione (codice 64): registrazione saltata' ;;
  *)
    echo "backup-mirror.sh: errore: registrazione in produzione non riuscita: ssh terminato con codice $record_code" >&2
    record_failed=1
    ;;
esac

if [ "$copied" -ne 1 ]; then
  exit 1
fi
echo "backup-mirror.sh: copia riuscita: $objects oggetti, $bytes byte copiati, $duration s"
exit "$record_failed"
