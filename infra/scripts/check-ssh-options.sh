#!/usr/bin/env bash
# check-ssh-options.sh: nessuna opzione di ssh che salti il controllo della chiave dell'host, nei file di .github/ e di
# infra/scripts/ (specs/01-fondamenta.md, §CI/CD e FON-T08, note del piano; FON-006, FON-007).
#
# I flussi di rilascio controllano la chiave dell'host a ogni connessione: il segreto KNOWN_HOSTS va in un file, e ogni
# ssh usa -o UserKnownHostsFile=<quel file> -o StrictHostKeyChecking=yes. Lo script legge ogni file normale sotto
# <radice>/.github/ e <radice>/infra/scripts/, sottocartelle comprese, tranne sé stesso
# (<radice>/infra/scripts/check-ssh-options.sh), e cerca, senza distinguere le maiuscole dalle minuscole:
# - StrictHostKeyChecking seguito da = (con spazi facoltativi) o da spazi, le due forme di ssh_config(5), poi da un
#   valore che spegne il controllo: [n]o, [o]ff, [f]alse oppure [a]ccept-new;
# - ssh-[k]eyscan, in qualunque punto: le chiavi degli host si leggono sulla console del server, mai dalla rete;
# - UserKnownHostsFile seguito da = o da spazi e da /dev/[n]ull.
# Prima di = (o degli spazi) e prima del valore può stare un apice, anche preceduto da una barra rovesciata (\" dentro
# una stringa fra virgolette doppie, in YAML o nella shell), oppure l'apice raddoppiato di una stringa YAML fra apici
# singoli (''): tolte le virgolette, ssh riceve la stessa opzione. Le forme spezzate in altro modo (per esempio con le
# virgolette dentro la parola, o una riga continuata con la barra rovesciata) non si vedono: il controllo ferma gli
# errori di scrittura, non chi lo vuole aggirare.
# Nei modelli qui sotto, come nelle forme scritte qui sopra, una lettera sta fra parentesi quadre (stric[t]…,
# ssh-[k]eyscan): il modello trova la parola, ma il suo testo non la contiene, così né lo script né un file che lo cita
# fanno scattare il controllo. Dopo il valore viene la fine della riga o un carattere che non continua la parola: «non»
# in una frase non è il valore [n]o.
# Si saltano i file che non sono normali (collegamenti simbolici, FIFO, dispositivi: nella sandbox di Claude Code alcuni
# percorsi protetti, come .github/CODEOWNERS, sono dispositivi a caratteri) e i file binari (con un byte nullo).
#
# Uso: bash infra/scripts/check-ssh-options.sh [radice]
#   radice: la cartella del repository da controllare; predefinita, quella due livelli sopra lo script.
# ci.yml lo lancia per primo, subito dopo il checkout. Il test è tests/unit/infra/check-ssh-options.test.ts.
#
# Uscita, sullo standard output: una riga per ogni forma trovata, «<percorso dalla radice>:<riga>: <forma>», con la sola
# forma, mai la riga intera, e con GITHUB_ACTIONS=true anche l'annotazione
# «::error file=<percorso>,line=<riga>::<forma>»; alla fine una riga «ERRORE: …», oppure «OK: …» se non c'è nulla.
# Codici: 0 nessuna forma vietata; 1 forme vietate trovate, o un file normale che non si legge; 2 uso sbagliato (più di
# un argomento, radice che non è una cartella) o cartelle che non si possono leggere per intero.
set -euo pipefail
# Confronti byte per byte: maiuscole e minuscole sono solo le lettere ASCII.
export LC_ALL=C

usage() {
  echo 'uso: bash infra/scripts/check-ssh-options.sh [radice]' >&2
  exit 2
}

if [ "$#" -gt 1 ]; then
  usage
fi
if [ "$#" -eq 1 ]; then
  if [ ! -d "$1" ]; then
    echo "ERRORE: la radice $1 non è una cartella" >&2
    usage
  fi
  ROOT="$(cd "$1" && pwd)"
else
  ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fi
# Lo script stesso, come percorso dalla radice: non si controlla.
SELF='infra/scripts/check-ssh-options.sh'

# I modelli, in minuscolo come le righe con cui si confrontano. Fra la parola e il valore: = con spazi facoltativi,
# oppure soli spazi; prima e dopo, un apice facoltativo, anche preceduto da una barra rovesciata, oppure due apici
# singoli; dopo il valore, la fine della riga o un carattere che non è una lettera, una cifra, _ o -. Il valore è il
# gruppo 4.
SEP='([[:space:]]*=[[:space:]]*|[[:space:]]+)'
QUOTE="(\\\\?[\"']|'')?"
END='([^[:alnum:]_-]|$)'
STRICT_RE="stric[t]hostkeychecking${QUOTE}${SEP}${QUOTE}(no|off|false|accept-new)${END}"
KEYSCAN_RE='ssh-[k]eyscan'
KNOWN_HOSTS_RE="userknownhost[s]file${QUOTE}${SEP}${QUOTE}(/dev/null)${END}"

findings=0
checked=0

# I caratteri speciali dei comandi di GitHub Actions: nel messaggio %, CR e LF; nei valori delle proprietà anche : e ,.
escape_data() {
  local text="$1"
  text="${text//"%"/%25}"
  text="${text//$'\r'/%0D}"
  text="${text//$'\n'/%0A}"
  printf '%s' "$text"
}

escape_property() {
  local text
  text="$(escape_data "$1")"
  text="${text//:/%3A}"
  text="${text//,/%2C}"
  printf '%s' "$text"
}

# Un problema: la riga sull'uscita e, sotto GitHub Actions, l'annotazione. $1 il percorso dalla radice, $2 il numero
# della riga (vuoto per un file che non si legge), $3 la forma trovata.
report() {
  local where="$1" property
  findings=$((findings + 1))
  property="file=$(escape_property "$1")"
  if [ -n "$2" ]; then
    where="$1:$2"
    property="$property,line=$2"
  fi
  printf '%s: %s\n' "$where" "$3"
  if [ "${GITHUB_ACTIONS:-}" = true ]; then
    printf '::error %s::%s\n' "$property" "$(escape_data "$3")"
  fi
}

# Vero se il file ha un byte nullo (un file binario): read -d '' si ferma al primo byte nullo, oppure arriva in fondo
# al file e fallisce.
has_nul() {
  local ignored
  IFS= read -r -d '' ignored <"$1"
}

# Le righe di un file, una per una, confrontate in minuscolo. $1 il percorso, $2 il percorso dalla radice.
scan_file() {
  local line lower number=0
  while IFS= read -r line || [ -n "$line" ]; do
    number=$((number + 1))
    lower="${line,,}"
    if [[ $lower =~ $STRICT_RE ]]; then
      report "$2" "$number" "StrictHostKeyChecking=${BASH_REMATCH[4]}"
    fi
    if [[ $lower =~ $KEYSCAN_RE ]]; then
      report "$2" "$number" "${BASH_REMATCH[0]}"
    fi
    if [[ $lower =~ $KNOWN_HOSTS_RE ]]; then
      report "$2" "$number" "UserKnownHostsFile=${BASH_REMATCH[4]}"
    fi
  done <"$1"
}

dirs=()
for dir in "$ROOT/.github" "$ROOT/infra/scripts"; do
  if [ -d "$dir" ]; then
    dirs+=("$dir")
  fi
done

paths=()
if [ "${#dirs[@]}" -gt 0 ]; then
  # Solo i file normali (-type f, senza seguire i collegamenti simbolici), in ordine di nome.
  mapfile -d '' -t paths < <(find "${dirs[@]}" -type f -print0 | sort -z)
  if ! wait "$!"; then
    echo "ERRORE: non riesco a leggere per intero .github/ e infra/scripts/ sotto $ROOT" >&2
    exit 2
  fi
fi

for path in "${paths[@]}"; do
  rel="${path#"$ROOT"/}"
  if [ "$rel" = "$SELF" ]; then
    continue
  fi
  # find può prendere il tipo dalla voce della cartella, senza stat: nella sandbox un percorso protetto lì risulta un
  # file normale, ma è un dispositivo a caratteri. -f guarda il file vero (stat) e salta tutto ciò che non è normale.
  if [ ! -f "$path" ]; then
    continue
  fi
  if ! { : <"$path"; } 2>/dev/null; then
    report "$rel" '' 'file non leggibile'
    continue
  fi
  if has_nul "$path"; then
    continue
  fi
  checked=$((checked + 1))
  scan_file "$path" "$rel"
done

if [ "$findings" -gt 0 ]; then
  echo "ERRORE: $findings problemi: la chiave dell'host si controlla sempre, con il file di KNOWN_HOSTS e StrictHostKeyChecking=yes (01 §CI/CD)."
  exit 1
fi
echo "OK: nessuna opzione di ssh vietata in .github/ e infra/scripts/ ($checked file letti)."
