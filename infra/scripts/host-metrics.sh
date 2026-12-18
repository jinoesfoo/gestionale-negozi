#!/usr/bin/env bash
# host-metrics.sh: one reading of the disk and memory use of the host, written to ops_host_metrics (specs/08-operativita.md,
# OPS-T04 line and plan notes, «Metriche dell'host»; OPS-010, the disk check of /api/health/deep, which reads the last
# row). The systemd user timer host-metrics of deploy runs it every 5 minutes on both servers (infra/systemd/):
#
#   bash /srv/app/infra/scripts/host-metrics.sh
#
# - disk: `df --output=pcent <path>` (default /var/lib/docker, where the database and the volumes live), the only value
#   line without spaces and without «%»;
# - memory: (MemTotal − MemAvailable) / MemTotal × 100 from the meminfo file (default /proc/meminfo), rounded to the
#   nearest integer;
# - a value that cannot be read, or outside 0–100, is an error («host-metrics.sh: errore: …», exit 1), with no call to
#   "$DC" and so with no row: a missing reading is reported by /api/health/deep after 60 minutes;
# - the lock of /srv/app/dc, as in backup.sh: it opens dc.lock in DC_ROOT (default /srv/app) on descriptor 9 and waits
#   for its lock with flock for at most HOST_METRICS_LOCK_WAIT seconds (default 240, less than the 5 minutes of the
#   timer). When the lock stays busy (a deploy, a backup) it writes a warning and ends with 0 without calling "$DC": the
#   reading is skipped and made again at the next round;
# - with the lock taken it exports DC_LOCKED=1 and calls once, with descriptor 9 open,
#     "$DC" run --rm --no-deps -T migrate node dist/cli.js ops:record-host-metrics <disk> <memory>
#   (DC default /srv/app/dc); --no-deps, because the reading needs only the database, which is already running.
# DC, DC_ROOT, HOST_METRICS_PATH, HOST_METRICS_MEMINFO and HOST_METRICS_LOCK_WAIT change only in the tests
# (tests/unit/infra/host-metrics-sh.test.ts); an empty value counts as missing.
#
# Exit status: 0 reading recorded, or skipped because the lock of dc stayed busy; 1 value not read, dc.lock not opened
# or record failed; 2 an argument was given.
set -u -o pipefail

DC="${DC:-/srv/app/dc}"
lock_file="${DC_ROOT:-/srv/app}/dc.lock"
disk_path="${HOST_METRICS_PATH:-/var/lib/docker}"
meminfo_file="${HOST_METRICS_MEMINFO:-/proc/meminfo}"
lock_wait="${HOST_METRICS_LOCK_WAIT:-240}"

if [ "$#" -ne 0 ]; then
  echo 'host-metrics.sh: uso: host-metrics.sh (senza argomenti)' >&2
  exit 2
fi

fail() {
  echo "host-metrics.sh: errore: $1" >&2
  exit 1
}

# --- Disk ---------------------------------------------------------------------------------------------------------------
code=0
df_out=$(df --output=pcent "$disk_path" </dev/null) || code=$?
if [ "$code" -ne 0 ]; then
  fail "df --output=pcent $disk_path terminato con codice $code"
fi
values=()
first=1
while IFS= read -r line; do
  if [ "$first" -eq 1 ]; then
    first=0
    continue
  fi
  values+=("${line//[[:space:]]/}")
done <<<"$df_out"
if [ "${#values[@]}" -ne 1 ]; then
  fail "df --output=pcent $disk_path: attesa una riga con il valore, trovate ${#values[@]}"
fi
pcent=${values[0]}
if ! [[ $pcent =~ ^([0-9]{1,3})%$ ]] || [ "$((10#${BASH_REMATCH[1]}))" -gt 100 ]; then
  fail "df --output=pcent $disk_path: valore non valido «$pcent»"
fi
disk=$((10#${BASH_REMATCH[1]}))

# --- Memory -------------------------------------------------------------------------------------------------------------
if ! meminfo=$(cat -- "$meminfo_file" 2>/dev/null); then
  fail "non riesco a leggere $meminfo_file"
fi
total=''
available=''
while read -r key value _; do
  case $key in
    MemTotal:) total=$value ;;
    MemAvailable:) available=$value ;;
  esac
done <<<"$meminfo"
# At most 15 digits: the arithmetic below stays within the 64 bits of bash.
if ! [[ $total =~ ^[0-9]{1,15}$ ]] || [ "$((10#$total))" -eq 0 ]; then
  fail "$meminfo_file: MemTotal mancante, nullo o non numerico"
fi
if ! [[ $available =~ ^[0-9]{1,15}$ ]]; then
  fail "$meminfo_file: MemAvailable mancante o non numerico"
fi
total=$((10#$total))
available=$((10#$available))
if [ "$available" -gt "$total" ]; then
  fail "$meminfo_file: MemAvailable più grande di MemTotal"
fi
# Rounded to the nearest integer: (used × 100 / total) + 0.5, in integers.
mem=$((((total - available) * 200 + total) / (2 * total)))

# --- Lock of dc ---------------------------------------------------------------------------------------------------------
if ! exec 9>>"$lock_file"; then
  fail "non riesco ad aprire il blocco $lock_file"
fi
if ! flock -n 9; then
  code=0
  flock -w "$lock_wait" 9 || code=$?
  if [ "$code" -eq 1 ]; then
    echo "host-metrics.sh: avviso: blocco $lock_file occupato da più di $lock_wait secondi (rilascio o backup in corso): rilevazione saltata" >&2
    exit 0
  elif [ "$code" -ne 0 ]; then
    fail "flock su $lock_file terminato con codice $code"
  fi
fi
export DC_LOCKED=1

# --- Record -------------------------------------------------------------------------------------------------------------
code=0
"$DC" run --rm --no-deps -T migrate node dist/cli.js ops:record-host-metrics "$disk" "$mem" </dev/null || code=$?
if [ "$code" -ne 0 ]; then
  fail "ops:record-host-metrics terminato con codice $code"
fi
