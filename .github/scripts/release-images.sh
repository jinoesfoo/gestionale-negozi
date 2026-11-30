#!/usr/bin/env bash
# release-images.sh: le immagini di un rilascio sul server di test, nel job `immagini` di
# .github/workflows/deploy-test.yml (specs/01-fondamenta.md, §CI/CD e FON-T08, note del piano: «Come si legge il
# testo», «Flussi di rilascio» e «Nomi fissati in fase test»; FON-006, R-DATI-7).
#
# Uso, nella copia del job (checkout con tutta la storia, HEAD uguale allo SHA), dopo l'accesso a GHCR:
#   bash .github/scripts/release-images.sh
# Ambiente: SHA (github.sha), REF (github.ref), EVENT_BEFORE (github.event.before, vuoto nell'avvio a mano);
# IMAGE_PREFIX, predefinito ghcr.io/jinoesfoo/gestionale-negozi (un altro valore serve solo ai test); GITHUB_OUTPUT e,
# se c'è, GITHUB_STEP_SUMMARY. Le immagini sono <prefisso>-caddy:<CADDY_TAG> e <prefisso>-postgres:<POSTGRES_TAG>,
# con i tag di infra/versions.env, e <prefisso>-app:<SHA>.
#
# Nell'ordine:
# 1. SHA è di 40 cifre esadecimali minuscole ed è HEAD della copia.
# 2. Su un ramo (REF diverso da refs/heads/main: avvio a mano di un ramo, spinta di prova-flusso), R-DATI-7: se lo SHA
#    aggiunge, cambia o toglie file sotto drizzle/ rispetto alla base comune con origin/main, errore prima di ogni
#    comando docker; uno SHA a cui mancano solo le migrazioni più recenti di main passa.
# 3. Il tag di Caddy e quello di PostgreSQL, ciascuno per conto suo. Contano i file dell'immagine (infra/caddy/;
#    infra/postgres/ tranne infra/postgres/init/, che sui server è montata) e la sola riga del suo tag in
#    infra/versions.env, non i commenti né la riga dell'altra immagine.
#    - Su main si confrontano la base e lo SHA. La base è EVENT_BEFORE se è un commit del repository, altrimenti SHA^
#      (avvio a mano; i 40 zeri di un ramo nuovo). Tag mancante su GHCR: si costruisce; tag presente con i file o la
#      riga cambiati: errore (si alza la revisione); tag presente senza cambiamenti: niente.
#    - Su un ramo si confrontano la punta di origin/main e lo SHA, a due punti (EVENT_BEFORE non conta). Un'immagine
#      diversa prende il tag <tag>-<sha7>, che si costruisce se manca e si riusa se c'è, e la sua riga di
#      infra/versions.env si riscrive nella sola copia di lavoro, prima della costruzione dell'app; un'immagine uguale
#      usa il tag di versions.env, che deve esserci.
# 4. Se <prefisso>-app:<SHA> è già su GHCR (per esempio nell'avvio a mano di main dopo un'unione fatta con il fermo)
#    non si costruisce né si pubblica nulla, e la regola del punto 3 sui file cambiati non vale: i tag di Caddy e di
#    PostgreSQL del rilascio devono esserci, altrimenti errore.
# 5. Tutte le decisioni vengono prima delle costruzioni, e tutte le costruzioni e i controlli prima dei push. Si
#    costruisce sul runner, senza cache, dalla radice del repository: Caddy, con i suoi controlli (`caddy list-modules
#    --versions --skip-standard` mostra dns.providers.cloudflare alla v0.2.4 o successiva, e la riga va in
#    un'annotazione ::notice::; `caddy validate` riesce con valori finti e senza rete), PostgreSQL, con le versioni dei
#    pacchetti che il Dockerfile non fissa (`dpkg-query -W pgbackrest jq ca-certificates` riesce e dà, per ognuno, una
#    sola riga con la versione; D16), poi l'app con --build-arg APP_VERSION=<SHA>.
# 6. Push nell'ordine Caddy, PostgreSQL, app, un'immagine alla volta: subito prima del push il tag si rilegge (se
#    intanto c'è, errore e nessun push); dopo, il digest pubblicato si confronta con quello della riga «digest:» del
#    push.
# Un tag si legge con `docker buildx imagetools inspect <riferimento>` ([VERIFICA] 7): codice 0, il digest della prima
# riga Digest: in prima colonna; codice 1 con la riga «ERROR: <riferimento>: not found», tag mancante; ogni altra
# risposta è un errore del registro. Mai tag tested-, mai --force, mai imagetools create; HEAD e indice della copia
# non cambiano.
#
# Uscite: in fondo a GITHUB_OUTPUT le righe app_tag=, caddy_tag= e postgres_tag= con i tag del rilascio. Con
# GITHUB_STEP_SUMMARY, prima dei push, la riga del modulo di Caddy, una riga con nome e versione per ogni pacchetto di
# PostgreSQL e l'id di ogni immagine costruita, poi il digest di ogni immagine pubblicata (D16).
# Codici: 0 riuscito; 1 ogni errore, con una riga ::error::. Il test è tests/unit/ci/release-scripts.test.ts.
set -euo pipefail

PREFIX="${IMAGE_PREFIX:-ghcr.io/jinoesfoo/gestionale-negozi}"
MAIN_REF='refs/heads/main'
SHA_RE='^[0-9a-f]{40}$'
# Un tag Docker, nella forma che deploy.sh vuole per le righe di versions.env.
TAG_RE='^[A-Za-z0-9_][A-Za-z0-9_.-]*$'
DIGEST_RE='^Digest:[[:space:]]+(sha256:[0-9a-f]{64})[[:space:]]*$'
# La riga «<tag>: digest: sha256:… size: …» con cui finisce docker push.
PUSH_DIGEST_RE=': digest: (sha256:[0-9a-f]{64}) size: [0-9]+'
MODULE_LINE_RE='^[[:space:]]*dns\.providers\.cloudflare([[:space:]]|$)'
MODULE_VERSION_RE='^dns\.providers\.cloudflare[[:space:]]+v([0-9]+)\.([0-9]+)\.([0-9]+)'
# I pacchetti dell'immagine PostgreSQL che il Dockerfile non fissa (infra/README.md, «PostgreSQL e backup»).
POSTGRES_PACKAGES=(pgbackrest jq ca-certificates)
# Una riga di `dpkg-query -W` nel formato predefinito: il nome (con l'architettura, se dpkg la aggiunge), una
# tabulazione e la versione Debian, non vuota (un pacchetto noto ma non installato ha la versione vuota).
PACKAGE_LINE_RE=$'^([a-z0-9][a-z0-9+.-]*)(:[a-z0-9-]+)?\t([0-9][A-Za-z0-9.+~:-]*)$'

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
  annotate error "release-images.sh: $1"
  exit 1
}

say() {
  printf 'release-images.sh: %s\n' "$1"
}

# Una riga del riepilogo del job, se il job ne ha uno.
summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$1" >>"$GITHUB_STEP_SUMMARY" || fail 'non riesco a scrivere in GITHUB_STEP_SUMMARY'
  fi
}

# Legge il tag $1 sul registro: found=yes e digest=sha256:…, oppure found=no se il registro risponde «not found».
# Ogni altra risposta è un errore.
read_tag() {
  local ref="$1" out line first='' code=0
  found=''
  digest=''
  out="$(docker buildx imagetools inspect "$ref" 2>&1)" || code=$?
  if [ "$code" -eq 0 ]; then
    while IFS= read -r line; do
      if [[ $line == Digest:* ]]; then
        first="$line"
        break
      fi
    done <<<"$out"
    if ! [[ $first =~ $DIGEST_RE ]]; then
      fail "imagetools inspect $ref: manca la riga Digest: con un digest sha256"
    fi
    found=yes
    digest="${BASH_REMATCH[1]}"
    return 0
  fi
  if [ "$code" -eq 1 ]; then
    while IFS= read -r line; do
      if [ "${line%$'\r'}" = "ERROR: $ref: not found" ]; then
        found=no
        return 0
      fi
    done <<<"$out"
  fi
  fail "imagetools inspect $ref terminato con codice $code: $out"
}

# Il tag della riga $1= di infra/versions.env della copia di lavoro, in tag: una sola riga, NOME=<tag Docker>.
read_version_tag() {
  local name="$1" line count=0
  tag=''
  if [ ! -f infra/versions.env ]; then
    fail 'manca infra/versions.env'
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line == "$name="* ]]; then
      count=$((count + 1))
      tag="${line#"$name="}"
    fi
  done <infra/versions.env
  if [ "$count" -ne 1 ]; then
    fail "infra/versions.env deve avere una sola riga $name= (ne ha $count)"
  fi
  if ! [[ $tag =~ $TAG_RE ]]; then
    fail "infra/versions.env: la riga $name= non ha un tag Docker valido"
  fi
}

# Le righe $2= di infra/versions.env nel commit $1, in tag_lines (vuota se il file non c'è).
read_tag_lines() {
  local text line
  tag_lines=''
  if ! git cat-file -e "$1:infra/versions.env" 2>/dev/null; then
    return 0
  fi
  text="$(git show "$1:infra/versions.env")" || fail "git show $1:infra/versions.env non riuscito"
  while IFS= read -r line; do
    if [[ $line == "$2="* ]]; then
      tag_lines+="$line"$'\n'
    fi
  done <<<"$text"
}

# Vero se fra i commit $1 e $2 sono cambiati i file dell'immagine $3 (caddy o postgres) o la riga del suo tag.
image_changed() {
  local from="$1" to="$2" image="$3" files path before
  files="$(git diff --name-only --no-renames "$from" "$to" -- "infra/$image/")" ||
    fail "git diff di infra/$image/ non riuscito"
  while IFS= read -r path; do
    if [ -z "$path" ] || [[ $image == postgres && $path == infra/postgres/init/* ]]; then
      continue
    fi
    return 0
  done <<<"$files"
  read_tag_lines "$from" "${image^^}_TAG"
  before="$tag_lines"
  read_tag_lines "$to" "${image^^}_TAG"
  [ "$before" != "$tag_lines" ]
}

# Riscrive nella copia di lavoro la riga $1= di infra/versions.env con il tag $2; le altre righe restano com'erano.
rewrite_version_tag() {
  local line text=''
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line == "$1="* ]]; then
      line="$1=$2"
    fi
    text+="$line"$'\n'
  done <infra/versions.env
  printf '%s' "$text" >infra/versions.env || fail 'non riesco a riscrivere infra/versions.env'
}

# I controlli dell'immagine Caddy costruita $1 (06 §Caddy; infra/README.md, «Costruzione e pubblicazione a mano»):
# il modulo DNS di Cloudflare alla v0.2.4 o successiva, poi la configurazione valida con valori finti, senza rete.
check_caddy() {
  local ref="$1" modules line module='' major minor patch token code=0
  modules="$(docker run --rm "$ref" caddy list-modules --versions --skip-standard)" || code=$?
  if [ "$code" -ne 0 ]; then
    fail "caddy list-modules su $ref terminato con codice $code"
  fi
  while IFS= read -r line; do
    if [[ $line =~ $MODULE_LINE_RE ]]; then
      module="${line#"${line%%[![:space:]]*}"}"
      module="${module%"${module##*[![:space:]]}"}"
      break
    fi
  done <<<"$modules"
  if [ -z "$module" ]; then
    fail "$ref: caddy list-modules non mostra dns.providers.cloudflare"
  fi
  annotate notice "Caddy ${ref##*:}: $module"
  summary "- Caddy \`${ref##*:}\`: \`$module\`"
  if ! [[ $module =~ $MODULE_VERSION_RE ]]; then
    fail "$ref: versione di dns.providers.cloudflare non leggibile: $module"
  fi
  major=$((10#${BASH_REMATCH[1]}))
  minor=$((10#${BASH_REMATCH[2]}))
  patch=$((10#${BASH_REMATCH[3]}))
  if ((major == 0 && (minor < 2 || (minor == 2 && patch < 4)))); then
    fail "$ref: dns.providers.cloudflare deve essere alla v0.2.4 o successiva (06 §Caddy): $module"
  fi
  # Il token finto ha la forma che il modulo accetta (cfut_ e 40 lettere x, come nella prova a mano del README): si
  # compone qui, così il testo dello script non ha la forma di un token, che la protezione dei segreti di GitHub
  # potrebbe fermare.
  printf -v token '%40s' ''
  token="cfut_${token// /x}"
  docker run --rm --network none -e BASE_DOMAIN=prova.invalid -e ACME_EMAIL=prova@prova.invalid \
    -e "CF_API_TOKEN=$token" "$ref" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile ||
    fail "$ref: caddy validate non riuscito"
}

# Il controllo dell'immagine PostgreSQL costruita $1 (D16; infra/README.md, «Costruzione e pubblicazione a mano», passo
# 2): le versioni dei pacchetti che il Dockerfile non fissa, lette con dpkg-query, una riga per pacchetto nel riepilogo
# del job. Un dpkg-query che fallisce (un pacchetto che manca: codice 1), o un pacchetto senza una sola riga con la
# versione, è un errore.
check_postgres() {
  local ref="$1" out line package version count code=0
  out="$(docker run --rm "$ref" dpkg-query -W "${POSTGRES_PACKAGES[@]}")" || code=$?
  if [ "$code" -ne 0 ]; then
    fail "dpkg-query -W ${POSTGRES_PACKAGES[*]} su $ref terminato con codice $code"
  fi
  for package in "${POSTGRES_PACKAGES[@]}"; do
    count=0
    version=''
    while IFS= read -r line; do
      if [[ $line =~ $PACKAGE_LINE_RE ]] && [ "${BASH_REMATCH[1]}" = "$package" ]; then
        count=$((count + 1))
        version="${BASH_REMATCH[3]}"
      fi
    done <<<"$out"
    if [ "$count" -ne 1 ]; then
      fail "$ref: dpkg-query non dà una sola riga con la versione di $package (ne dà $count)"
    fi
    say "PostgreSQL ${ref##*:}: $package $version"
    summary "- PostgreSQL \`${ref##*:}\`: \`$package $version\`"
  done
}

# Il push di $1: il tag si rilegge subito prima (deve mancare), poi il digest pubblicato si confronta con quello del
# push.
publish() {
  local ref="$1" out line pushed='' code=0
  read_tag "$ref"
  if [ "$found" = yes ]; then
    fail "$ref è comparsa su GHCR dopo il primo controllo (digest $digest): nessun push"
  fi
  out="$(docker push "$ref" 2>&1)" || code=$?
  printf '%s\n' "$out"
  if [ "$code" -ne 0 ]; then
    fail "docker push $ref terminato con codice $code"
  fi
  while IFS= read -r line; do
    if [[ $line =~ $PUSH_DIGEST_RE ]]; then
      pushed="${BASH_REMATCH[1]}"
    fi
  done <<<"$out"
  if [ -z "$pushed" ]; then
    fail "docker push $ref: manca la riga con il digest"
  fi
  read_tag "$ref"
  if [ "$found" != yes ]; then
    fail "$ref non c'è su GHCR dopo il push"
  fi
  if [ "$digest" != "$pushed" ]; then
    fail "$ref: il digest pubblicato ($digest) è diverso da quello del push ($pushed)"
  fi
  say "pubblicata $ref, digest $digest"
  summary "- pubblicata \`$ref\`: \`$digest\`"
}

write_outputs() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf 'app_tag=%s\ncaddy_tag=%s\npostgres_tag=%s\n' "$SHA" "${target[caddy]}" "${target[postgres]}" \
      >>"$GITHUB_OUTPUT" || fail 'non riesco a scrivere in GITHUB_OUTPUT'
  fi
  say "tag del rilascio: app $SHA, caddy ${target[caddy]}, postgres ${target[postgres]}"
}

# 1. Lo SHA e la copia.
if ! [[ ${SHA:-} =~ $SHA_RE ]]; then
  fail 'SHA deve essere di 40 cifre esadecimali minuscole'
fi
if [ -z "${REF:-}" ]; then
  fail 'manca REF (github.ref)'
fi
top="$(git rev-parse --show-toplevel)" || fail 'la cartella corrente non è in un repository git'
cd "$top"
head_sha="$(git rev-parse --verify --quiet 'HEAD^{commit}')" || fail 'HEAD della copia non è un commit'
if [ "$head_sha" != "$SHA" ]; then
  fail "SHA $SHA non è HEAD della copia ($head_sha)"
fi
sha7="${SHA:0:7}"

# 2. Il confronto, e su un ramo la guardia di drizzle/.
if [ "$REF" = "$MAIN_REF" ]; then
  on_main=yes
  before="${EVENT_BEFORE:-}"
  if [[ $before =~ $SHA_RE ]] && git rev-parse --verify --quiet "$before^{commit}" >/dev/null; then
    from="$before"
  else
    from="$(git rev-parse --verify --quiet "$SHA^")" || fail "$sha7 non ha un commit precedente"
  fi
  say "main: confronto fra ${from:0:7} e $sha7"
else
  on_main=no
  from="$(git rev-parse --verify --quiet 'refs/remotes/origin/main^{commit}')" ||
    fail 'manca origin/main nella copia (serve il checkout con tutta la storia)'
  merge_base="$(git merge-base "$from" "$SHA")" || fail "nessuna base comune fra origin/main e $sha7"
  drizzle="$(git diff --name-only --no-renames "$merge_base" "$SHA" -- drizzle/)" ||
    fail 'git diff di drizzle/ non riuscito'
  if [ -n "$drizzle" ]; then
    message="R-DATI-7: $sha7 aggiunge, cambia o toglie file sotto drizzle/ rispetto a origin/main, e le migrazioni"
    message+=" arrivano sui server solo da main:"$'\n'"$drizzle"
    fail "$message"
  fi
  say "ramo $REF: confronto fra origin/main (${from:0:7}) e $sha7"
fi

# 3. I tag del rilascio.
declare -A target=() changed=() build=()
for image in caddy postgres; do
  read_version_tag "${image^^}_TAG"
  if image_changed "$from" "$SHA" "$image"; then
    changed[$image]=yes
  else
    changed[$image]=no
  fi
  if [ "$on_main" = no ] && [ "${changed[$image]}" = yes ]; then
    target[$image]="$tag-$sha7"
  else
    target[$image]="$tag"
  fi
done
target[app]="$SHA"

# 4. L'app già pubblicata.
read_tag "$PREFIX-app:$SHA"
if [ "$found" = yes ]; then
  say "$PREFIX-app:$SHA è già su GHCR ($digest): nessuna costruzione né push"
  for image in caddy postgres; do
    read_tag "$PREFIX-$image:${target[$image]}"
    if [ "$found" != yes ]; then
      fail "$PREFIX-$image:${target[$image]}, il tag di $image di questo rilascio, non c'è su GHCR"
    fi
  done
  write_outputs
  exit 0
fi

# 5. Le decisioni, poi le costruzioni.
for image in caddy postgres; do
  ref="$PREFIX-$image:${target[$image]}"
  read_tag "$ref"
  build[$image]=no
  if [ "$found" = no ]; then
    if [ "$on_main" = no ] && [ "${changed[$image]}" = no ]; then
      fail "$ref non c'è su GHCR: il ramo non cambia $image, quindi il tag di infra/versions.env deve esserci"
    fi
    build[$image]=yes
    say "$image: $ref manca su GHCR: la costruisco"
  elif [ "$on_main" = yes ] && [ "${changed[$image]}" = yes ]; then
    message="$ref è già su GHCR, ma i file di $image o la riga del suo tag sono cambiati: serve una revisione nuova"
    fail "$message in infra/versions.env"
  else
    say "$image: $ref è già su GHCR: la uso così com'è"
  fi
done
build[app]=yes

if [ "$on_main" = no ]; then
  for image in caddy postgres; do
    if [ "${changed[$image]}" = yes ]; then
      rewrite_version_tag "${image^^}_TAG" "${target[$image]}"
      say "$image diversa da origin/main: nella copia di lavoro ${image^^}_TAG=${target[$image]}"
    fi
  done
fi

summary "### Immagini di $sha7"
if [ "${build[caddy]}" = yes ]; then
  docker build -t "$PREFIX-caddy:${target[caddy]}" infra/caddy || fail 'costruzione di Caddy non riuscita'
  check_caddy "$PREFIX-caddy:${target[caddy]}"
fi
if [ "${build[postgres]}" = yes ]; then
  docker build -t "$PREFIX-postgres:${target[postgres]}" infra/postgres ||
    fail 'costruzione di PostgreSQL non riuscita'
  check_postgres "$PREFIX-postgres:${target[postgres]}"
fi
docker build --build-arg "APP_VERSION=$SHA" -t "$PREFIX-app:$SHA" . || fail "costruzione dell'app non riuscita"
for image in caddy postgres app; do
  if [ "${build[$image]}" = yes ]; then
    ref="$PREFIX-$image:${target[$image]}"
    id="$(docker image inspect -f '{{.Id}}' "$ref")" || fail "docker image inspect di $ref non riuscito"
    say "costruita $ref, id $id"
    summary "- costruita \`$ref\`, id \`$id\`"
  fi
done

# 6. I push, nell'ordine.
for image in caddy postgres app; do
  if [ "${build[$image]}" = yes ]; then
    publish "$PREFIX-$image:${target[$image]}"
  fi
done
write_outputs
