# mirror-env.sh: le funzioni comuni degli script della copia specchio sul server di test (specs/08-operativita.md,
# OPS-008, §pgBackRest «Copia specchio»; OPS-T01b, note del piano, «Lettura di backup-mirror.env»). Non si esegue: lo
# caricano con `source` backup-mirror.sh, check-mirror-sync.sh e check-mirror-record.sh, dopo il controllo dei propri
# argomenti.
#
# - mirror_env_load legge MIRROR_ENV_DIR/backup-mirror.env (MIRROR_ENV_DIR predefinita /srv/app/env; la cambiano solo i
#   test) riga per riga, senza eseguirlo (niente source, ".", eval o export), con la grammatica di check-env-app.sh:
#   righe vuote, commenti (# come primo carattere) e righe NOME=valore con il valore fatto solo di
#   [A-Za-z0-9._~:/?@+=,-]. Il file è un file normale con permessi 600. Vuole i dodici nomi di MIRROR_ENV_NAMES, una
#   volta sola ciascuno, non vuoti e senza CAMBIA; un nome sconosciuto, un nome ripetuto o una riga in un'altra forma
#   (export, spazi, apici, commenti in coda, CR, byte nulli) sono errori. Gli errori vanno sullo standard error, uno
#   per riga, con il nome della variabile o il numero della riga: mai un valore. I valori restano nell'array mirror_env,
#   che non si esporta.
# - mirror_rclone_version vuole rclone 1.75.1 o successivo (08, OPS-008, «Versione di rclone e regioni»), letto dalla
#   prima riga di `rclone version`.
# - mirror_rclone <comando> [argomenti] esegue il comando in una sottoshell con i due remoti di rclone definiti dalle
#   variabili esportate RCLONE_CONFIG_MIRRORSRC_* (l'origine, il bucket dei backup di produzione, chiave di sola
#   lettura) e RCLONE_CONFIG_MIRRORDST_* (lo specchio): così le chiavi stanno solo nell'ambiente di rclone, mai sulla
#   riga di comando (sull'host leggibile da tutti gli utenti) né nell'ambiente di ssh.
# - mirror_ssh [argomenti remoti] chiama la produzione con la chiave dedicata e la chiave dell'host fissata in
#   MIRROR_ENV_DIR/backup-mirror.known_hosts, con `--` subito dopo la destinazione: OpenSSH leggerebbe come opzioni
#   proprie gli argomenti remoti che iniziano con `-`. Sul server di produzione la voce di authorized_keys forza
#   ops:record-backup --kind mirror --args-from-env SSH_ORIGINAL_COMMAND.

# Una variabile dell'ambiente con il nome di una variabile interna porterebbe con sé l'attributo di esportazione, e con
# esso un valore nell'ambiente dei programmi lanciati: i nomi interni si tolgono prima di usarli.
unset -v mirror_env mirror_line mirror_name mirror_value mirror_number mirror_problems mirror_seen mirror_mode \
  mirror_dir mirror_file mirror_ignored

MIRROR_ENV_NAMES=(
  MIRROR_SRC_ENDPOINT MIRROR_SRC_BUCKET MIRROR_SRC_REGION MIRROR_SRC_ACCESS_KEY_ID MIRROR_SRC_SECRET_ACCESS_KEY
  MIRROR_DST_ENDPOINT MIRROR_DST_BUCKET MIRROR_DST_REGION MIRROR_DST_ACCESS_KEY_ID MIRROR_DST_SECRET_ACCESS_KEY
  MIRROR_RECORD_SSH_HOST MIRROR_RECORD_SSH_KEY
)
MIRROR_ENV_DIR="${MIRROR_ENV_DIR:-/srv/app/env}"
MIRROR_KNOWN_HOSTS="$MIRROR_ENV_DIR/backup-mirror.known_hosts"
# La versione minima di rclone: corregge le chiavi delle variabili RCLONE_CONFIG_* nel log di debug e i caricamenti in
# più parti troncati (08, OPS-008).
MIRROR_RCLONE_MIN='1.75.1'
# Il nome dello script che ha caricato questo file, all'inizio di ogni messaggio.
MIRROR_SCRIPT="${0##*/}"
MIRROR_LINE_RE='^([A-Z][A-Z0-9_]*)=(.*)$'
MIRROR_VALUE_RE='^[A-Za-z0-9._~:/?@+=,-]+$'
# La prima riga di `rclone version` del pacchetto ufficiale: «rclone v1.76.0», eventualmente seguita da -DEV o -beta.
MIRROR_VERSION_RE='^rclone v([0-9]{1,6})\.([0-9]{1,6})\.([0-9]{1,6})([^0-9]|$)'
declare -gA mirror_env=()

mirror_error() {
  printf '%s: errore: %s\n' "$MIRROR_SCRIPT" "$1" >&2
}

# Legge backup-mirror.env in mirror_env; 0 se il file è valido, 1 con gli errori sullo standard error.
mirror_env_load() {
  local LC_ALL=C
  local mirror_file="$MIRROR_ENV_DIR/backup-mirror.env" mirror_line mirror_name mirror_value mirror_mode
  local mirror_number=0 mirror_problems=0 mirror_ignored
  local -A mirror_seen=()
  mirror_env=()

  if [ -L "$mirror_file" ] || [ ! -f "$mirror_file" ] || [ ! -r "$mirror_file" ]; then
    mirror_error "$mirror_file manca, non è un file normale o non è leggibile"
    return 1
  fi
  if ! mirror_mode=$(stat -c '%a' -- "$mirror_file"); then
    mirror_error "non riesco a leggere i permessi di $mirror_file"
    return 1
  fi
  if [ "$mirror_mode" != 600 ]; then
    mirror_error "$mirror_file ha permessi $mirror_mode: servono permessi 600 (chmod 600)"
    return 1
  fi
  # read -d '' si ferma al primo byte nullo, oppure arriva in fondo al file e fallisce: un byte nullo, che read
  # salterebbe senza dirlo, è un errore.
  if IFS= read -r -d '' mirror_ignored <"$mirror_file"; then
    mirror_error "$mirror_file contiene un byte nullo"
    return 1
  fi

  while IFS= read -r mirror_line || [ -n "$mirror_line" ]; do
    mirror_number=$((mirror_number + 1))
    case $mirror_line in
      '' | '#'*) continue ;;
    esac
    if ! [[ $mirror_line =~ $MIRROR_LINE_RE ]]; then
      mirror_error "backup-mirror.env riga $mirror_number: formato non ammesso (NOME=valore, senza export, spazi, apici o commenti in coda)"
      mirror_problems=$((mirror_problems + 1))
      continue
    fi
    mirror_name=${BASH_REMATCH[1]}
    mirror_value=${BASH_REMATCH[2]}
    if [[ " ${MIRROR_ENV_NAMES[*]} " != *" $mirror_name "* ]]; then
      # Il nome si scrive solo se ha la forma dei nomi del file: una chiave incollata per errore come nome non esce.
      if [[ $mirror_name == MIRROR_* ]]; then
        mirror_error "backup-mirror.env riga $mirror_number: $mirror_name non è un nome di backup-mirror.env"
      else
        mirror_error "backup-mirror.env riga $mirror_number: nome sconosciuto"
      fi
      mirror_problems=$((mirror_problems + 1))
      continue
    fi
    if [ -n "${mirror_seen[$mirror_name]-}" ]; then
      mirror_error "$mirror_name ripetuta (righe ${mirror_seen[$mirror_name]} e $mirror_number): scrivila una volta sola"
      mirror_problems=$((mirror_problems + 1))
      continue
    fi
    mirror_seen[$mirror_name]=$mirror_number
    if [ -z "$mirror_value" ]; then
      mirror_error "$mirror_name vuota (riga $mirror_number)"
      mirror_problems=$((mirror_problems + 1))
    elif ! [[ $mirror_value =~ $MIRROR_VALUE_RE ]]; then
      mirror_error "$mirror_name (riga $mirror_number): formato non ammesso (solo lettere, cifre e ._~:/?@+=,-; niente spazi, apici, \$ o commenti in coda)"
      mirror_problems=$((mirror_problems + 1))
    elif [[ $mirror_value == *CAMBIA* ]]; then
      mirror_error "$mirror_name (riga $mirror_number) contiene ancora il segnaposto CAMBIA"
      mirror_problems=$((mirror_problems + 1))
    else
      mirror_env[$mirror_name]=$mirror_value
    fi
  done <"$mirror_file"

  for mirror_name in "${MIRROR_ENV_NAMES[@]}"; do
    if [ -z "${mirror_seen[$mirror_name]-}" ]; then
      mirror_error "$mirror_name manca in backup-mirror.env"
      mirror_problems=$((mirror_problems + 1))
    fi
  done
  if [ "$mirror_problems" -ne 0 ]; then
    mirror_env=()
    return 1
  fi
  return 0
}

# 0 se `rclone version` dice 1.75.1 o successiva; altrimenti 1, con l'errore.
mirror_rclone_version() {
  local LC_ALL=C out code=0 major minor patch
  out=$(rclone version </dev/null 2>/dev/null) || code=$?
  if [ "$code" -ne 0 ]; then
    mirror_error "rclone version terminato con codice $code: serve rclone $MIRROR_RCLONE_MIN o successivo"
    return 1
  fi
  if ! [[ ${out%%$'\n'*} =~ $MIRROR_VERSION_RE ]]; then
    mirror_error "versione di rclone non riconosciuta: serve rclone $MIRROR_RCLONE_MIN o successivo"
    return 1
  fi
  major=$((10#${BASH_REMATCH[1]}))
  minor=$((10#${BASH_REMATCH[2]}))
  patch=$((10#${BASH_REMATCH[3]}))
  # Un numero solo, con sei cifre per parte: 1.75.1 è 1000075000001.
  if [ $(((major * 1000000 + minor) * 1000000 + patch)) -ge 1000075000001 ]; then
    return 0
  fi
  mirror_error "rclone $major.$minor.$patch è più vecchio della $MIRROR_RCLONE_MIN: installa la versione di infra/README.md"
  return 1
}

# Esegue "$@" con i due remoti di rclone nell'ambiente (in una sottoshell: le variabili non restano nello script).
mirror_rclone() (
  export RCLONE_CONFIG_MIRRORSRC_TYPE=s3
  export RCLONE_CONFIG_MIRRORSRC_PROVIDER=Hetzner
  export RCLONE_CONFIG_MIRRORSRC_ACCESS_KEY_ID="${mirror_env[MIRROR_SRC_ACCESS_KEY_ID]}"
  export RCLONE_CONFIG_MIRRORSRC_SECRET_ACCESS_KEY="${mirror_env[MIRROR_SRC_SECRET_ACCESS_KEY]}"
  export RCLONE_CONFIG_MIRRORSRC_REGION="${mirror_env[MIRROR_SRC_REGION]}"
  export RCLONE_CONFIG_MIRRORSRC_ENDPOINT="${mirror_env[MIRROR_SRC_ENDPOINT]}"
  export RCLONE_CONFIG_MIRRORDST_TYPE=s3
  export RCLONE_CONFIG_MIRRORDST_PROVIDER=Hetzner
  export RCLONE_CONFIG_MIRRORDST_ACCESS_KEY_ID="${mirror_env[MIRROR_DST_ACCESS_KEY_ID]}"
  export RCLONE_CONFIG_MIRRORDST_SECRET_ACCESS_KEY="${mirror_env[MIRROR_DST_SECRET_ACCESS_KEY]}"
  export RCLONE_CONFIG_MIRRORDST_REGION="${mirror_env[MIRROR_DST_REGION]}"
  export RCLONE_CONFIG_MIRRORDST_ENDPOINT="${mirror_env[MIRROR_DST_ENDPOINT]}"
  # Lo specchio esiste già, con versioning e conservazione: rclone non prova a crearlo.
  export RCLONE_CONFIG_MIRRORDST_NO_CHECK_BUCKET=true
  exec "$@"
)

# ssh verso la produzione, con gli argomenti remoti dopo `--`. Chi chiama decide che cosa fare delle uscite.
mirror_ssh() {
  ssh -i "${mirror_env[MIRROR_RECORD_SSH_KEY]}" \
    -o "UserKnownHostsFile=$MIRROR_KNOWN_HOSTS" \
    -o StrictHostKeyChecking=yes \
    -o IdentitiesOnly=yes \
    -o BatchMode=yes \
    -o ConnectTimeout=30 \
    "deploy@${mirror_env[MIRROR_RECORD_SSH_HOST]}" -- "$@" </dev/null
}
