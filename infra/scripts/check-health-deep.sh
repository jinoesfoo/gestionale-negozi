#!/usr/bin/env bash
# check-health-deep.sh: prova di /api/health/deep su un server, senza mai mostrare HEALTH_TOKEN (specs/08-operativita.md,
# OPS-010; OPS-T04, note del piano, «/api/health/deep», «infra/scripts/check-health-deep.sh»). Gira sul server come
# deploy; Claude lo lancia dalla postazione:
#
#   ssh test bash /srv/app/infra/scripts/check-health-deep.sh
#   ssh test bash /srv/app/infra/scripts/check-health-deep.sh --prova-sentry
#
# (in produzione solo dopo la conferma dell'utente). Legge da sé, con i soli comandi interni della shell, le righe
# HEALTH_TOKEN= e PUBLIC_BASE_DOMAIN= di app.env (CHECK_ENV_DIR, predefinita /srv/app/env, come check-env-app.sh), poi
# chiama https://app.<PUBLIC_BASE_DOMAIN>/api/health/deep con curl tre volte:
#   1. senza token: atteso 401;
#   2. con l'header x-health-token, che curl legge dallo standard input (-H @-): atteso 200;
#   3. con il parametro k, in una configurazione di curl letta dallo standard input (-K -, riga url = "…?k=…", con il
#      token codificato per l'URL): atteso 200.
# Con --prova-sentry fa una quarta chiamata, con l'header come la seconda, a …/api/health/deep?sentry=prova, che lancia
# apposta un errore di prova perché arrivi a Sentry (OPS-012; anche per C15): atteso 500.
# Il token non compare mai negli argomenti di curl (che sul server chiunque legge con ps), nel suo ambiente, sull'uscita
# o in un file: passa solo per lo standard input, scritto con printf, che è un comando interno.
#
# Uscita, solo sullo standard output: una riga per chiamata, «<chiamata>: <codice HTTP>», con l'elenco dei controlli
# falliti per un 503 («(controlli falliti: backup, disk)», letto dal campo failing della risposta; mai il resto della
# risposta), oppure «nessuna risposta (curl <n>)»; poi «riuscito» (codice 0) se i codici sono quelli attesi, altrimenti
# «fallito» (codice 1). Un problema di app.env è una sola riga «fallito: …», senza chiamate (codice 1). Un argomento
# diverso da --prova-sentry: l'uso sugli errori e il codice 2. Interrotto: 130.
set +x +v
set -u -o pipefail
umask 077
# Confronti byte per byte, e la codifica per l'URL un byte alla volta.
export LC_ALL=C
trap 'exit 130' INT TERM

prova_sentry=0
if [ "$#" -eq 1 ] && [ "$1" = --prova-sentry ]; then
  prova_sentry=1
elif [ "$#" -ne 0 ]; then
  echo 'check-health-deep.sh: uso: check-health-deep.sh [--prova-sentry]' >&2
  exit 2
fi

# Da qui in poi arrivano a chi lancia lo script solo le righe fisse qui sotto: i messaggi della shell e gli errori di
# curl si buttano.
exec 2>/dev/null

env_dir="${CHECK_ENV_DIR:-/srv/app/env}"
app_env="$env_dir/app.env"

# I valori li maneggiano solo i comandi interni della shell, in variabili non esportate.
token=''
token_lines=0
domain=''
domain_lines=0
if [ ! -f "$app_env" ] || [ ! -r "$app_env" ]; then
  echo 'fallito: app.env manca o non si legge'
  exit 1
fi
while IFS= read -r line || [ -n "$line" ]; do
  case $line in
    HEALTH_TOKEN=*)
      token=${line#HEALTH_TOKEN=}
      token_lines=$((token_lines + 1))
      ;;
    PUBLIC_BASE_DOMAIN=*)
      domain=${line#PUBLIC_BASE_DOMAIN=}
      domain_lines=$((domain_lines + 1))
      ;;
  esac
done <"$app_env"

token_re='^[A-Za-z0-9._~:/?@+=,-]+$'
domain_re='^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'
if [ "$token_lines" -ne 1 ] || ! [[ $token =~ $token_re ]] || [[ $token == *CAMBIA* ]] || [[ $token == placeholder* ]]; then
  echo 'fallito: app.env HEALTH_TOKEN: manca, è ripetuta, è un segnaposto o non è nel formato ammesso'
  exit 1
fi
if [ "$domain_lines" -ne 1 ] || ! [[ $domain =~ $domain_re ]]; then
  echo 'fallito: app.env PUBLIC_BASE_DOMAIN: manca, è ripetuta o non è un nome di dominio'
  exit 1
fi

url="https://app.$domain/api/health/deep"

# Il token codificato per l'URL: restano solo le lettere, le cifre e . _ ~ -, il resto diventa %XX.
encoded=''
for ((i = 0; i < ${#token}; i++)); do
  c=${token:i:1}
  case $c in
    [A-Za-z0-9._~-]) encoded+=$c ;;
    *)
      printf -v hex '%%%02X' "'$c"
      encoded+=$hex
      ;;
  esac
done

CURL_OPTIONS=(--silent --proto =https --max-time 30 --write-out '\n%{http_code}')
ok=1

# call <etichetta> <modo> <codice atteso>: una chiamata, la sua riga, e ok=0 se il codice non è quello atteso.
call() {
  local label=$1 mode=$2 expected=$3 answer='' code=0 status body failing list item re
  case $mode in
    none) answer=$(curl "${CURL_OPTIONS[@]}" "$url" </dev/null) || code=$? ;;
    header) answer=$(printf 'x-health-token: %s\n' "$token" | curl "${CURL_OPTIONS[@]}" -H @- "$url") || code=$? ;;
    param) answer=$(printf 'url = "%s?k=%s"\n' "$url" "$encoded" | curl "${CURL_OPTIONS[@]}" -K -) || code=$? ;;
    sentry)
      answer=$(printf 'x-health-token: %s\n' "$token" | curl "${CURL_OPTIONS[@]}" -H @- "$url?sentry=prova") || code=$?
      ;;
  esac
  if [ "$code" -ne 0 ]; then
    echo "$label: nessuna risposta (curl $code)"
    ok=0
    return
  fi
  status=${answer##*$'\n'}
  body=${answer%$'\n'*}
  if ! [[ $status =~ ^[0-9]{3}$ ]]; then
    echo "$label: risposta non riconosciuta"
    ok=0
    return
  fi
  if [ "$status" = 503 ]; then
    list='elenco non leggibile'
    re='"failing":\[([^]]*)\]'
    if [[ $body =~ $re ]]; then
      failing=${BASH_REMATCH[1]}
      list=''
      IFS=',' read -r -a items <<<"$failing"
      for item in "${items[@]}"; do
        item=${item//[[:space:]]/}
        item=${item#\"}
        item=${item%\"}
        if ! [[ $item =~ ^[a-z_]+$ ]]; then
          list='elenco non leggibile'
          break
        fi
        list+="${list:+, }$item"
      done
      [ -n "$list" ] || list='elenco non leggibile'
    fi
    echo "$label: $status (controlli falliti: $list)"
  else
    echo "$label: $status"
  fi
  [ "$status" = "$expected" ] || ok=0
}

call 'senza token' none 401
call "con l'header x-health-token" header 200
call 'con il parametro k' param 200
if [ "$prova_sentry" -eq 1 ]; then
  call 'prova di Sentry (?sentry=prova)' sentry 500
fi

if [ "$ok" -eq 1 ]; then
  echo riuscito
  exit 0
fi
echo fallito
exit 1
