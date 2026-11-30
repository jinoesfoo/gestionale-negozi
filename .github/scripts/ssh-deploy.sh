#!/usr/bin/env bash
# ssh-deploy.sh: lancia /srv/app/deploy.sh su un server, nei job di rilascio di .github/workflows/deploy-test.yml e
# deploy-prod.yml (specs/01-fondamenta.md, §CI/CD e FON-T08, note del piano, «Flussi di rilascio»; FON-006, FON-007,
# 00 §4.2).
#
# Uso: bash .github/scripts/ssh-deploy.sh <indirizzo IPv4 del server>
# Ambiente: DEPLOY_KEY (la chiave privata di rilascio di quel server, da un segreto d'ambiente), KNOWN_HOSTS (le righe
# known_hosts dei server, dal segreto KNOWN_HOSTS), SHA (40 cifre esadecimali minuscole), RUNNER_TEMP.
#
# Prima controlla l'argomento (un solo indirizzo IPv4, senza utente né altro) e le variabili (DEPLOY_KEY e
# KNOWN_HOSTS non vuote; un errore le nomina, mai con il valore), senza scrivere nulla. Poi, con umask 077 e printf,
# comando interno della shell (un valore non finisce mai negli argomenti di un comando), scrive la chiave in
# $RUNNER_TEMP/deploy_key e KNOWN_HOSTS in $RUNNER_TEMP/known_hosts, due file nuovi con permessi 600, aggiungendo il
# ritorno a capo finale se manca, e lancia
#   ssh -i $RUNNER_TEMP/deploy_key -o UserKnownHostsFile=$RUNNER_TEMP/known_hosts -o StrictHostKeyChecking=yes
#     -o BatchMode=yes -o IdentitiesOnly=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=6 -o ConnectTimeout=30
#     deploy@<indirizzo> <SHA>
# La chiave dell'host si controlla sempre contro il file di KNOWN_HOSTS: una chiave che non c'è ferma la connessione
# prima di deploy.sh. Sul server la chiave di rilascio può lanciare solo deploy.sh, che riceve lo SHA in
# SSH_ORIGINAL_COMMAND. L'uscita standard di ssh (le righe «deploy.sh: …») passa così com'è; i suoi errori arrivano
# alla fine, sugli errori. Poi l'annotazione del codice di ssh: «::notice::ssh terminato con codice 0», oppure
# «::error::ssh terminato con codice <n>» e, con 255 (un errore di ssh, non di deploy.sh), un'altra riga ::error:: con
# l'ultima riga degli errori di ssh. Alla fine i file scritti in RUNNER_TEMP si tolgono, anche dopo un errore.
#
# Codici: quello di ssh (da deploy.sh: 0 riuscito, 1 errore con il server com'era, 2 SHA non valido, 3 file di
# ambiente, 4 ripristino fallito, 75 blocco occupato; 255 errore di ssh); 1 argomento o variabili non validi, senza
# ssh. Il test è tests/unit/ci/release-scripts.test.ts.
set -euo pipefail
umask 077

SHA_RE='^[0-9a-f]{40}$'
OCTET='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
IPV4_RE="^$OCTET(\\.$OCTET){3}\$"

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
  annotate error "ssh-deploy.sh: $1"
  exit 1
}

# Scrive il testo $2 nel file nuovo $1, con il ritorno a capo finale se manca.
write_file() {
  if [[ $2 == *$'\n' ]]; then
    printf '%s' "$2" >"$1"
  else
    printf '%s\n' "$2" >"$1"
  fi
}

if [ "$#" -ne 1 ]; then
  fail 'uso: bash .github/scripts/ssh-deploy.sh <indirizzo IPv4 del server>'
fi
host="$1"
if ! [[ $host =~ $IPV4_RE ]]; then
  fail "l'argomento deve essere l'indirizzo IPv4 del server, senza utente né altro"
fi
if ! [[ ${SHA:-} =~ $SHA_RE ]]; then
  fail 'SHA deve essere di 40 cifre esadecimali minuscole'
fi
if [ -z "${DEPLOY_KEY:-}" ]; then
  fail 'DEPLOY_KEY è vuota o manca'
fi
if [ -z "${KNOWN_HOSTS:-}" ]; then
  fail 'KNOWN_HOSTS è vuota o manca'
fi
if [ -z "${RUNNER_TEMP:-}" ] || [ ! -d "$RUNNER_TEMP" ]; then
  fail 'RUNNER_TEMP deve essere una cartella'
fi

key_file="$RUNNER_TEMP/deploy_key"
known_hosts_file="$RUNNER_TEMP/known_hosts"
errors_file=''
cleanup() {
  rm -f -- "$key_file" "$known_hosts_file" ${errors_file:+"$errors_file"}
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# File nuovi, così la umask dà loro i permessi 600.
rm -f -- "$key_file" "$known_hosts_file"
write_file "$key_file" "$DEPLOY_KEY" || fail 'non riesco a scrivere il file della chiave in RUNNER_TEMP'
write_file "$known_hosts_file" "$KNOWN_HOSTS" || fail 'non riesco a scrivere known_hosts in RUNNER_TEMP'
errors_file="$(mktemp "$RUNNER_TEMP/ssh-errori.XXXXXX")" || fail 'mktemp non riuscito in RUNNER_TEMP'

code=0
ssh -i "$key_file" -o "UserKnownHostsFile=$known_hosts_file" -o StrictHostKeyChecking=yes -o BatchMode=yes \
  -o IdentitiesOnly=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=6 -o ConnectTimeout=30 \
  "deploy@$host" "$SHA" </dev/null 2>"$errors_file" || code=$?

last=''
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  if [ -n "$line" ]; then
    last="$line"
  fi
done <"$errors_file"
cat -- "$errors_file" >&2

if [ "$code" -eq 0 ]; then
  annotate notice 'ssh terminato con codice 0'
else
  annotate error "ssh terminato con codice $code"
  if [ "$code" -eq 255 ] && [ -n "$last" ]; then
    annotate error "ultima riga degli errori di ssh: $last"
  fi
fi
exit "$code"
