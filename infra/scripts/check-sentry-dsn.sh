#!/usr/bin/env bash
# check-sentry-dsn.sh: controllo di SENTRY_DSN nei file di ambiente di un server, senza mai mostrarne il valore
# (specs/08-operativita.md, OPS-012, «regione UE»; OPS-T04, note del piano, «Controllo del DSN»). Gira sul server come
# deploy, dopo che l'utente ha scritto il DSN vero in app.env e worker.env; Claude lo lancia dalla postazione:
#
#   ssh test bash /srv/app/infra/scripts/check-sentry-dsn.sh
#
# (in produzione solo dopo la conferma dell'utente). Legge da sé, con i soli comandi interni della shell, la riga
# SENTRY_DSN= di app.env e di worker.env (CHECK_ENV_DIR, predefinita /srv/app/env, come check-env-app.sh): ogni file ne
# deve avere una sola, altrimenti per quel file il valore manca. Stampa sempre tre righe, e mai un valore:
#   stesso valore in app.env e worker.env: sì|no
#   valore vero, non un segnaposto: sì|no          (in tutti e due: non vuoto, non placeholder…, senza CAMBIA)
#   ingestione UE (o<numero>.ingest.de.sentry.io): sì|no
#                                                   (in tutti e due: https://<chiave>@o<numero>.ingest.de.sentry.io/<id>,
#                                                   la chiave pubblica fatta di lettere e cifre, l'id del progetto numerico)
# Uscita: 0 con tre «sì»; 1 altrimenti (anche con un file che manca); 2 con un argomento; 130 interrotto.
set +x +v
set -u -o pipefail
umask 077
# Confronti byte per byte: [A-Za-z0-9] valgono solo per le lettere e le cifre ASCII.
export LC_ALL=C
trap 'exit 130' INT TERM

if [ "$#" -ne 0 ]; then
  echo 'check-sentry-dsn.sh: uso: check-sentry-dsn.sh (senza argomenti)' >&2
  exit 2
fi

# Da qui in poi arrivano a chi lancia lo script solo le tre righe fisse: i messaggi della shell si buttano.
exec 2>/dev/null

env_dir="${CHECK_ENV_DIR:-/srv/app/env}"

# read_dsn <file>: il valore della sola riga SENTRY_DSN= del file in `value`, e `found`=1; found=0 se il file manca,
# non si legge, o ha zero righe SENTRY_DSN= o più di una.
read_dsn() {
  local file=$1 line count=0
  value=''
  found=0
  [ -f "$file" ] && [ -r "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      SENTRY_DSN=*)
        value=${line#SENTRY_DSN=}
        count=$((count + 1))
        ;;
    esac
  done <"$file"
  if [ "$count" -eq 1 ]; then
    found=1
  else
    value=''
  fi
}

read_dsn "$env_dir/app.env"
app_value=$value
app_found=$found
read_dsn "$env_dir/worker.env"
worker_value=$value
worker_found=$found
value=''

# real <valore>: vero se il valore non è vuoto, non è un segnaposto e non ha CAMBIA.
real() {
  [ -n "$1" ] && [[ $1 != placeholder* ]] && [[ $1 != *CAMBIA* ]]
}

eu_re='^https://[A-Za-z0-9]+@o[0-9]+\.ingest\.de\.sentry\.io/[0-9]+$'

same=no
if [ "$app_found" -eq 1 ] && [ "$worker_found" -eq 1 ] && [ "$app_value" = "$worker_value" ]; then
  same=sì
fi
not_placeholder=no
if [ "$app_found" -eq 1 ] && [ "$worker_found" -eq 1 ] && real "$app_value" && real "$worker_value"; then
  not_placeholder=sì
fi
eu=no
if [ "$app_found" -eq 1 ] && [ "$worker_found" -eq 1 ] && [[ $app_value =~ $eu_re ]] && [[ $worker_value =~ $eu_re ]]; then
  eu=sì
fi
app_value=''
worker_value=''

echo "stesso valore in app.env e worker.env: $same"
echo "valore vero, non un segnaposto: $not_placeholder"
echo "ingestione UE (o<numero>.ingest.de.sentry.io): $eu"
if [ "$same" = sì ] && [ "$not_placeholder" = sì ] && [ "$eu" = sì ]; then
  exit 0
fi
exit 1
