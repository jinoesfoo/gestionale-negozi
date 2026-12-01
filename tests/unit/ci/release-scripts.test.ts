import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Gli script dei flussi di rilascio in .github/scripts/ (01 FON-T08, note del piano, «Flussi di rilascio», e il
// contratto D della fase test):
// - release-images.sh, job `immagini` di deploy-test.yml: regola dei tag di Caddy e PostgreSQL (tag mancante: si
//   costruisce; presente con i file o la riga del tag cambiati: errore; presente senza cambiamenti: niente), immagine
//   dell'app `app:<sha>`, push nell'ordine caddy, postgres, app con il tag riletto subito prima e il digest confrontato
//   subito dopo; sugli avvii a mano di un ramo i tag `<T>-<sha7>`, versions.env riscritto nella sola copia del job e la
//   guardia di drizzle/ (R-DATI-7); per un'immagine Caddy o PostgreSQL costruita (D16, correzione della fase test del
//   30/11/2026), prima del suo push, il riepilogo del job (GITHUB_STEP_SUMMARY) con l'id dell'immagine e le versioni: la
//   riga del modulo di Caddy e, per PostgreSQL, i pacchetti letti con `dpkg-query -W pgbackrest jq ca-certificates`;
// - mark-tested.sh (tested-<sha> solo su main), verify-prod.sh (job `verifica` di deploy-prod.yml), main-tip.sh (il
//   rilascio di un'unione si ferma se lo SHA non è più la punta di main), ssh-deploy.sh (chiave e known_hosts in
//   RUNNER_TEMP, opzioni di ssh fisse, annotazioni; 00 §4.2 per la chiave) e wait-health.sh (attesa di /api/health).
// Girano con bash, come nei flussi, con programmi finti primi nel PATH: un docker con stato (un registro di tag con
// digest, le immagini costruite, run, push e imagetools), gh, ssh, curl e sleep, che registrano ogni chiamata e
// rispondono con i file del caso nella cartella dello stato. release-images.sh gira dentro repository git ermetici in
// cartelle temporanee (git init -b main, identità e configurazione dall'ambiente, HOME temporanea, origin/main scritto
// con update-ref). Niente rete, niente Docker, niente ssh, niente registro veri.

const REPO = new URL('../../../', import.meta.url);
const scriptPath = (name: string): string => fileURLToPath(new URL(`.github/scripts/${name}`, REPO));
const RELEASE_IMAGES = scriptPath('release-images.sh');
const MARK_TESTED = scriptPath('mark-tested.sh');
const VERIFY_PROD = scriptPath('verify-prod.sh');
const MAIN_TIP = scriptPath('main-tip.sh');
const SSH_DEPLOY = scriptPath('ssh-deploy.sh');
const WAIT_HEALTH = scriptPath('wait-health.sh');

/** Il primo dei percorsi che esiste. */
function firstExisting(...paths: string[]): string {
  const found = paths.find((path) => existsSync(path));
  if (found === undefined) throw new Error(`Nessuno di questi percorsi esiste: ${paths.join(', ')}`);
  return found;
}

const BASH = firstExisting('/usr/bin/bash', '/bin/bash');

/** Il tempo massimo di un'esecuzione di uno script. */
const SPAWN_TIMEOUT_MS = 20_000;
/** Il tempo massimo di un comando git che prepara un repository. */
const GIT_TIMEOUT_MS = 10_000;
/**
 * Le opzioni del describe esterno, che i describe interni e le loro prove ereditano: sotto carico il limite predefinito
 * di Vitest (5 s) non basta a un caso che prepara un repository git e lancia uno script.
 */
const SUITE_OPTIONS = { timeout: 30_000 };

/**
 * La riga che `docker buildx imagetools inspect <ref>` scrive sugli errori, con il codice 1, quando il tag non esiste
 * (contratto di FON-T08, D). Confermata da [VERIFICA] 7 (riga T4 di docs/verifiche/fon-t08.md, esito nelle note del
 * piano di 01 FON-T08): se un giorno il testo vero cambia si cambia solo questa costante, che usa anche il docker finto.
 */
const NOT_FOUND = { before: 'ERROR: ', after: ': not found' } as const;
const notFound = (ref: string): string => `${NOT_FOUND.before}${ref}${NOT_FOUND.after}`;

/**
 * L'uscita di `docker buildx imagetools inspect <ref>` su un tag che c'è, come la riga T4 di [VERIFICA] 7 (esito nelle
 * note del piano di 01 FON-T08): Name, MediaType e Digest dell'indice in prima colonna, poi il blocco `Manifests:`
 * rientrato, con il manifesto linux/amd64 e quello di attestazione (unknown/unknown), che portano altri digest, anche in
 * una riga `digest:` minuscola. Gli script leggono solo la prima riga `Digest:` in prima colonna. Il docker finto scrive
 * le stesse righe (lo controlla il primo controllo dei finti).
 */
function inspectOutput(ref: string, digest: string): string {
  const platform = sha256(`piattaforma ${digest}`);
  const attestation = sha256(`attestazione ${digest}`);
  return [
    `Name:      ${ref}`,
    'MediaType: application/vnd.oci.image.index.v1+json',
    `Digest:    sha256:${digest}`,
    '           ',
    'Manifests: ',
    `  Name:        ${ref}@sha256:${platform}`,
    '  MediaType:   application/vnd.oci.image.manifest.v1+json',
    '  Platform:    linux/amd64',
    '               ',
    `  Name:        ${ref}@sha256:${attestation}`,
    '  MediaType:   application/vnd.oci.image.manifest.v1+json',
    '  Platform:    unknown/unknown',
    '  Annotations: ',
    `    vnd.docker.reference.digest: sha256:${platform}`,
    '    vnd.docker.reference.type:   attestation-manifest',
    '',
  ].join('\n');
}

/** Altre risposte di imagetools inspect che terminano con 1: errori del registro, non tag mancanti. */
const REGISTRY_ERRORS = [
  {
    label: 'credenziali rifiutate',
    text: 'ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token?scope=repository%3Ajinoesfoo%2Fgestionale-negozi-app%3Apull&service=ghcr.io: 401 Unauthorized',
  },
  {
    label: 'registro irraggiungibile',
    text: 'ERROR: failed to do request: Head "https://ghcr.io/v2/jinoesfoo/gestionale-negozi-app/manifests/prova": dial tcp: lookup ghcr.io on 127.0.0.53:53: no such host',
  },
];
/** L'errore del registro che il docker finto dà quando un tag elencato in guasto-dopo-costruzione si rilegge. */
const LATE_REGISTRY_ERROR =
  'ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token: 503 Service Unavailable';

const PREFIX = 'ghcr.io/jinoesfoo/gestionale-negozi';
const OTHER_PREFIX = 'registro.example/prova/negozi';
const MAIN_REF = 'refs/heads/main';
const BRANCH = 'prova-ramo';
const BRANCH_REF = `refs/heads/${BRANCH}`;
const ZEROS = '0'.repeat(40);
const REPOSITORY = 'jinoesfoo/gestionale-negozi';
const TAG_CADDY = '2.11.9-2';
const TAG_POSTGRES = '18.7-1';
/** La riga che ogni esecuzione trova già in GITHUB_OUTPUT, scritta da un passo precedente: deve restare. */
const PREVIOUS_OUTPUT = 'passo_precedente=1';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** Uno SHA di commit inventato: 40 cifre esadecimali minuscole. */
const fakeSha = (label: string): string => sha256(`commit ${label}`).slice(0, 40);
/** Il digest che il docker finto dà a un'immagine costruita (impronta di «costruita <ref>»). */
const builtDigest = (ref: string): string => sha256(`costruita ${ref}`);
/** Il digest di un tag già pubblicato prima del caso. */
const presentDigest = (label: string): string => sha256(`presente ${label}`);

const appRef = (sha: string, prefix = PREFIX): string => `${prefix}-app:${sha}`;
const testedRef = (sha: string, prefix = PREFIX): string => `${prefix}-app:tested-${sha}`;
const caddyRef = (tag: string, prefix = PREFIX): string => `${prefix}-caddy:${tag}`;
const postgresRef = (tag: string, prefix = PREFIX): string => `${prefix}-postgres:${tag}`;

/** L'uscita di `caddy list-modules --versions --skip-standard` con il modulo di Cloudflare a `version` (null: assente). */
function modulesOutput(version: string | null): string {
  if (version === null) return '\n  Standard modules: 107\n';
  return `\n  Standard modules: 107\ndns.providers.cloudflare ${version}\n\n  Non-standard modules: 1\n`;
}

/** I pacchetti dell'immagine PostgreSQL non fissati nel Dockerfile, con la versione: [nome, versione]. */
type Packages = ReadonlyArray<readonly [string, string]>;

/** Le versioni della tabella di infra/README.md («PostgreSQL e backup»), quelle della revisione 18.7-1. */
const PACKAGES: Packages = [
  ['ca-certificates', '20250419+deb13u1'],
  ['jq', '1.7.1-6+deb13u4'],
  ['pgbackrest', '2.60.1-1.pgdg13+1'],
];

/** L'uscita di `dpkg-query -W` con il formato predefinito: una riga «<pacchetto>\t<versione>» per pacchetto. */
const packagesOutput = (packages: Packages = PACKAGES): string =>
  packages.map(([name, version]) => `${name}\t${version}\n`).join('');

/**
 * Il controllo dell'immagine PostgreSQL costruita (D16, 01, note del piano di FON-T08; il passo 2 di «Costruzione e
 * pubblicazione a mano» di infra/README.md): le versioni dei pacchetti, con un run --rm.
 */
const packagesRun = (ref: string): string[] => [
  'run',
  '--rm',
  ref,
  'dpkg-query',
  '-W',
  'pgbackrest',
  'jq',
  'ca-certificates',
];

// --- Cartelle del caso ------------------------------------------------------------------------------------------------

let root: string;
let binDir: string;
/** Lo stato dei programmi finti: registro delle chiamate, registro dei tag, risposte del caso. */
let stateDir: string;
let repoDir: string;
let homeDir: string;
let workDir: string;
let tmpDir: string;
let runnerTemp: string;
let outputFile: string;
/** Il riepilogo del job, GITHUB_STEP_SUMMARY di release-images.sh. */
let summaryFile: string;

// --- Programmi finti --------------------------------------------------------------------------------------------------

/** Una parola per sh, tra apici singoli. */
const sh = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** Le righe che aggiungono la chiamata al registro comune: nome e argomenti chiusi da \x1f, chiamata chiusa da \x1e. */
const recordCall = (name: string): string => `{
  printf '%s\\037' ${sh(name)}
  for a in "$@"; do printf '%s\\037' "$a"; done
  printf '\\036'
} >>"$s/chiamate"`;

/**
 * Il docker finto. Lo stato sta in file di righe «<ref> <digest>» (vale l'ultima riga di un ref): registro (i tag
 * pubblicati), locali (le immagini costruite), pubblicate (le immagini locali spinte, per .RepoDigests). Risponde a:
 * - `buildx imagetools inspect <ref>`, senza altre opzioni: le righe di inspectOutput (indice con il blocco Manifests)
 *   con 0 se il tag c'è, la riga di NOT_FOUND con 1 se non c'è; con registro-guasto ogni lettura fallisce con quel
 *   testo; un ref elencato in guasto-dopo-costruzione fallisce con LATE_REGISTRY_ERROR dopo la sua costruzione;
 * - `buildx imagetools create --prefer-index=false -t <dst> <src>`: copia il digest di src (con copia-diversa ne scrive
 *   un altro);
 * - `build -t <ref> infra/caddy|infra/postgres` e `build --build-arg APP_VERSION=<sha> -t <ref> .`: registra la
 *   cartella, per l'app una copia di infra/versions.env in quel momento; fallisce per i ref di costruzione-fallita;
 *   un ref di compare-alla-costruzione compare nel registro (pubblicato da altri) quando lo si costruisce;
 * - `run --rm <immagine> caddy list-modules --versions --skip-standard` (stampa il file moduli), `run --rm <immagine>
 *   dpkg-query -W pgbackrest jq ca-certificates` (stampa il file pacchetti; con pacchetti-fallito esce con 1, come
 *   dpkg-query quando un pacchetto manca), tutti e due su un'immagine costruita, e un `run --rm` su un'immagine
 *   costruita con `validate` fra gli argomenti (fallisce con convalida-fallita);
 * - `push <ref>`: prima di tutto copia in riepilogo-al-push-<n> (n: il numero del push tentato) il file di
 *   GITHUB_STEP_SUMMARY di quel momento (vuoto senza la variabile); poi, per un'immagine costruita, la riga «<tag>:
 *   digest: sha256:<d> size: 1234», il registro aggiornato (per i ref di push-digest-diverso con un altro digest), e
 *   fallisce per i ref di push-fallito;
 * - `image inspect -f|--format <modello> <ref>` con .RepoDigests (forme json, index, range e semplice) o .Id.
 * Ogni altra chiamata finisce in violazioni, e il caso fallisce.
 */
function fakeDocker(): string {
  return `#!/bin/sh
s=${sh(stateDir)}
${recordCall('docker')}
fuori() {
  printf '%s\\n' "docker $*" >>"$s/violazioni"
  echo 'docker finto: chiamata fuori dal contratto' >&2
  exit 99
}
valore() {
  v_trovato=''
  if [ -f "$1" ]; then
    while read -r v_chiave v_valore; do
      if [ "$v_chiave" = "$2" ]; then v_trovato=$v_valore; fi
    done <"$1"
  fi
  [ -n "$v_trovato" ] || return 1
  printf '%s\\n' "$v_trovato"
}
elencato() {
  [ -f "$1" ] || return 1
  while IFS= read -r e_riga; do
    if [ "$e_riga" = "$2" ]; then return 0; fi
  done <"$1"
  return 1
}
impronta() {
  set -- $(printf '%s' "$1" | sha256sum)
  printf '%s\\n' "$1"
}
non_trovato() {
  printf '%s%s%s\\n' ${sh(NOT_FOUND.before)} "$1" ${sh(NOT_FOUND.after)} >&2
  exit 1
}
case "$1" in
buildx)
  if [ "$2" = imagetools ] && [ "$3" = inspect ]; then
    [ "$#" -eq 4 ] || fuori "$@"
    if [ -f "$s/registro-guasto" ]; then cat "$s/registro-guasto" >&2; exit 1; fi
    if elencato "$s/guasto-dopo-costruzione" "$4" && valore "$s/locali" "$4" >/dev/null; then
      printf '%s\\n' ${sh(LATE_REGISTRY_ERROR)} >&2
      exit 1
    fi
    if digest=$(valore "$s/registro" "$4"); then
      piattaforma=$(impronta "piattaforma $digest")
      attestazione=$(impronta "attestazione $digest")
      printf 'Name:      %s\\n' "$4"
      printf 'MediaType: application/vnd.oci.image.index.v1+json\\n'
      printf 'Digest:    sha256:%s\\n' "$digest"
      printf '           \\n'
      printf 'Manifests: \\n'
      printf '  Name:        %s@sha256:%s\\n' "$4" "$piattaforma"
      printf '  MediaType:   application/vnd.oci.image.manifest.v1+json\\n'
      printf '  Platform:    linux/amd64\\n'
      printf '               \\n'
      printf '  Name:        %s@sha256:%s\\n' "$4" "$attestazione"
      printf '  MediaType:   application/vnd.oci.image.manifest.v1+json\\n'
      printf '  Platform:    unknown/unknown\\n'
      printf '  Annotations: \\n'
      printf '    vnd.docker.reference.digest: sha256:%s\\n' "$piattaforma"
      printf '    vnd.docker.reference.type:   attestation-manifest\\n'
      exit 0
    fi
    non_trovato "$4"
  fi
  if [ "$2" = imagetools ] && [ "$3" = create ]; then
    { [ "$#" -eq 7 ] && [ "$4" = --prefer-index=false ] && [ "$5" = -t ]; } || fuori "$@"
    if [ -f "$s/registro-guasto" ]; then cat "$s/registro-guasto" >&2; exit 1; fi
    digest=$(valore "$s/registro" "$7") || non_trovato "$7"
    if [ -f "$s/copia-diversa" ]; then digest=$(impronta "copia diversa $6"); fi
    printf '%s %s\\n' "$6" "$digest" >>"$s/registro"
    exit 0
  fi
  fuori "$@"
  ;;
build)
  if [ "$#" -eq 4 ] && [ "$2" = -t ] && { [ "$4" = infra/caddy ] || [ "$4" = infra/postgres ]; }; then
    ref=$3
  elif [ "$#" -eq 6 ] && [ "$2" = --build-arg ] && [ "$4" = -t ] && [ "$6" = . ]; then
    ref=$5
    if [ -f infra/versions.env ]; then
      cat infra/versions.env >"$s/versions-costruzione-app"
    else
      echo ASSENTE >"$s/versions-costruzione-app"
    fi
  else
    fuori "$@"
  fi
  pwd -P >>"$s/cartelle-costruzione"
  if elencato "$s/costruzione-fallita" "$ref"; then
    echo 'ERROR: failed to build: failed to solve: process "/bin/sh -c exit 1" did not complete successfully: exit code: 1' >&2
    exit 1
  fi
  printf '%s %s\\n' "$ref" "$(impronta "costruita $ref")" >>"$s/locali"
  if digest=$(valore "$s/compare-alla-costruzione" "$ref"); then printf '%s %s\\n' "$ref" "$digest" >>"$s/registro"; fi
  exit 0
  ;;
run)
  [ "$2" = --rm ] || fuori "$@"
  if [ "$#" -eq 7 ] && [ "$4" = caddy ] && [ "$5" = list-modules ] && [ "$6" = --versions ] && [ "$7" = --skip-standard ]; then
    valore "$s/locali" "$3" >/dev/null || fuori "$@"
    cat "$s/moduli"
    exit 0
  fi
  if [ "$#" -eq 8 ] && [ "$4" = dpkg-query ] && [ "$5" = -W ] && [ "$6" = pgbackrest ] && [ "$7" = jq ] && [ "$8" = ca-certificates ]; then
    valore "$s/locali" "$3" >/dev/null || fuori "$@"
    if [ -f "$s/pacchetti-fallito" ]; then
      echo 'dpkg-query: no packages found matching ca-certificates' >&2
      exit 1
    fi
    cat "$s/pacchetti"
    exit 0
  fi
  convalida=''
  immagine=''
  for a in "$@"; do
    if [ "$a" = validate ]; then convalida=si; fi
    if valore "$s/locali" "$a" >/dev/null; then immagine=$a; fi
  done
  { [ -n "$convalida" ] && [ -n "$immagine" ]; } || fuori "$@"
  printf '%s\\n' "$immagine" >>"$s/convalide"
  if [ -f "$s/convalida-fallita" ]; then
    echo 'Error: adapting config using caddyfile: ambiguous site definition: prova' >&2
    exit 1
  fi
  echo 'Valid configuration'
  exit 0
  ;;
push)
  [ "$#" -eq 2 ] || fuori "$@"
  n=1
  while [ -f "$s/riepilogo-al-push-$n" ]; do n=$((n + 1)); done
  if [ -n "\${GITHUB_STEP_SUMMARY:-}" ] && [ -f "$GITHUB_STEP_SUMMARY" ]; then
    cat "$GITHUB_STEP_SUMMARY" >"$s/riepilogo-al-push-$n"
  else
    : >"$s/riepilogo-al-push-$n"
  fi
  if ! digest=$(valore "$s/locali" "$2"); then
    echo "An image does not exist locally with the tag: $2" >&2
    exit 1
  fi
  if elencato "$s/push-fallito" "$2"; then
    echo 'denied: permission_denied: write_package' >&2
    exit 1
  fi
  echo "The push refers to repository [\${2%:*}]"
  echo '5f70bf18a086: Pushed'
  nel_registro=$digest
  if elencato "$s/push-digest-diverso" "$2"; then nel_registro=$(impronta "diverso $2"); fi
  printf '%s %s\\n' "$2" "$nel_registro" >>"$s/registro"
  printf '%s %s\\n' "$2" "$digest" >>"$s/pubblicate"
  printf '%s: digest: sha256:%s size: 1234\\n' "\${2##*:}" "$digest"
  exit 0
  ;;
image)
  [ "$2" = inspect ] || fuori "$@"
  if [ "$#" -eq 5 ] && { [ "$3" = -f ] || [ "$3" = --format ]; }; then
    modello=$4
    ref=$5
  elif [ "$#" -eq 4 ] && [ "\${3#--format=}" != "$3" ]; then
    modello=\${3#--format=}
    ref=$4
  else
    fuori "$@"
  fi
  if ! valore "$s/locali" "$ref" >/dev/null; then
    echo "Error response from daemon: No such image: $ref" >&2
    exit 1
  fi
  voce=''
  if digest=$(valore "$s/pubblicate" "$ref"); then voce="\${ref%:*}@sha256:$digest"; fi
  case "$modello" in
  *RepoDigests*)
    case "$modello" in
    *json*) if [ -n "$voce" ]; then printf '["%s"]\\n' "$voce"; else echo '[]'; fi ;;
    *index*)
      if [ -z "$voce" ]; then
        echo 'template: :1:2: executing "" at <index .RepoDigests 0>: error calling index: index out of range: 0' >&2
        exit 1
      fi
      printf '%s\\n' "$voce"
      ;;
    *range*) if [ -n "$voce" ]; then printf '%s\\n' "$voce"; fi ;;
    *) printf '[%s]\\n' "$voce" ;;
    esac
    ;;
  *.Id*) printf 'sha256:%s\\n' "$(impronta "id $ref")" ;;
  *) fuori "$@" ;;
  esac
  exit 0
  ;;
esac
fuori "$@"
`;
}

/** Il gh finto: risponde a `api repos/…/compare/…` e a `api repos/…/commits/main` con i file gh-<nome>.* del caso. */
function fakeGh(): string {
  return `#!/bin/sh
s=${sh(stateDir)}
${recordCall('gh')}
percorso=''
for a in "$@"; do
  case "$a" in
  repos/*) percorso=$a ;;
  esac
done
case "$percorso" in
*/compare/*) nome=compare ;;
*/commits/main) nome=commits ;;
*)
  printf '%s\\n' "gh $*" >>"$s/violazioni"
  echo 'gh finto: chiamata fuori dal contratto' >&2
  exit 99
  ;;
esac
if [ -f "$s/gh-$nome.uscita" ]; then cat "$s/gh-$nome.uscita"; fi
if [ -f "$s/gh-$nome.errori" ]; then cat "$s/gh-$nome.errori" >&2; fi
if [ -f "$s/gh-$nome.codice" ]; then exit "$(cat "$s/gh-$nome.codice")"; fi
exit 0
`;
}

/**
 * Il ssh finto: registra gli argomenti, copia nello stato il contenuto e i permessi (stat -c %a) del file di -i e di
 * quello di UserKnownHostsFile=… al momento della chiamata, poi scrive ssh.uscita e ssh.errori ed esce con ssh.codice.
 */
function fakeSsh(): string {
  return `#!/bin/sh
s=${sh(stateDir)}
${recordCall('ssh')}
chiave=''
noti=''
prima=''
for a in "$@"; do
  if [ "$prima" = -i ]; then chiave=$a; fi
  case "$a" in
  UserKnownHostsFile=*) noti=\${a#UserKnownHostsFile=} ;;
  esac
  prima=$a
done
copia() {
  if [ -n "$1" ] && [ -f "$1" ]; then
    cat "$1" >"$s/ssh-$2"
    stat -c '%a' "$1" >"$s/ssh-$2.modo"
  else
    echo assente >"$s/ssh-$2.modo"
  fi
}
copia "$chiave" chiave
copia "$noti" known_hosts
if [ -f "$s/ssh.uscita" ]; then cat "$s/ssh.uscita"; fi
if [ -f "$s/ssh.errori" ]; then cat "$s/ssh.errori" >&2; fi
if [ -f "$s/ssh.codice" ]; then exit "$(cat "$s/ssh.codice")"; fi
exit 0
`;
}

/**
 * Il curl finto: al tentativo n risponde con i file curl-<n>.* del caso, oltre l'ultimo con curl-dopo.*: il corpo nel
 * file di -o (solo se esce con 0, come curl quando la connessione fallisce), il codice HTTP per -w '%{http_code}', il
 * codice di uscita.
 */
function fakeCurl(): string {
  return `#!/bin/sh
s=${sh(stateDir)}
${recordCall('curl')}
n=1
if [ -f "$s/curl.conta" ]; then n=$(($(cat "$s/curl.conta") + 1)); fi
echo "$n" >"$s/curl.conta"
r="$s/curl-$n"
if [ ! -f "$r.http" ]; then r="$s/curl-dopo"; fi
corpo=''
modello=''
prima=''
for a in "$@"; do
  if [ "$prima" = -o ]; then corpo=$a; fi
  if [ "$prima" = -w ]; then modello=$a; fi
  prima=$a
done
codice=0
if [ -f "$r.uscita" ]; then codice=$(cat "$r.uscita"); fi
if [ "$codice" = 0 ] && [ -n "$corpo" ]; then cat "$r.corpo" >"$corpo"; fi
if [ "$modello" = '%{http_code}' ]; then printf '%s' "$(cat "$r.http")"; fi
exit "$codice"
`;
}

/** Il sleep finto: registra la durata chiesta e non aspetta. */
function fakeSleep(): string {
  return `#!/bin/sh
s=${sh(stateDir)}
${recordCall('sleep')}
exit 0
`;
}

function writeExecutable(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fon-t08-release-scripts-'));
  binDir = join(root, 'bin');
  stateDir = join(root, 'stato');
  repoDir = join(root, 'repo');
  homeDir = join(root, 'home');
  workDir = join(root, 'lavoro');
  tmpDir = join(root, 'tmp');
  runnerTemp = join(root, 'runner-temp');
  outputFile = join(root, 'github-output');
  summaryFile = join(root, 'riepilogo-del-job');
  for (const dir of [binDir, stateDir, homeDir, workDir, tmpDir, runnerTemp]) mkdirSync(dir);
  writeExecutable(join(binDir, 'docker'), fakeDocker());
  writeExecutable(join(binDir, 'gh'), fakeGh());
  writeExecutable(join(binDir, 'ssh'), fakeSsh());
  writeExecutable(join(binDir, 'curl'), fakeCurl());
  writeExecutable(join(binDir, 'sleep'), fakeSleep());
  answer('moduli', modulesOutput('v0.2.4'));
  answer('pacchetti', packagesOutput());
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

// --- Stato dei programmi finti ----------------------------------------------------------------------------------------

/** Scrive un file di risposta del caso nella cartella dello stato. */
function answer(name: string, text: string): void {
  writeFileSync(join(stateDir, name), text);
}

/** Un file di risposta con un riferimento per riga (push-fallito, costruzione-fallita, …). */
const answerList = (name: string, refs: string[]): void => answer(name, refs.map((ref) => `${ref}\n`).join(''));

/** Un file dello stato, se c'è. */
function readState(name: string): string | undefined {
  const path = join(stateDir, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

/** Le righe non vuote di un file; nessuna se il file non c'è. */
function readLines(path: string): string[] {
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
    : [];
}

/** Le chiamate ai programmi finti, nell'ordine: [programma, ...argomenti]. */
function readCalls(): string[][] {
  const text = readState('chiamate') ?? '';
  return text
    .split('\x1e')
    .slice(0, -1)
    .map((call) => call.split('\x1f').slice(0, -1));
}

const violations = (): string[] => readLines(join(stateDir, 'violazioni'));

/** Gli argomenti delle chiamate a un programma. */
const argsOf = (calls: string[][], program: string): string[][] =>
  calls.filter((call) => call[0] === program).map((call) => call.slice(1));

/** Il registro dei tag pubblicati prima del caso: ref → digest. */
function writeRegistry(entries: Record<string, string>): void {
  answer(
    'registro',
    Object.entries(entries)
      .map(([ref, digest]) => `${ref} ${digest}\n`)
      .join(''),
  );
}

/** Il registro dei tag dopo l'esecuzione (vale l'ultima riga di un ref). */
function readRegistry(): Map<string, string> {
  const registry = new Map<string, string>();
  for (const line of readLines(join(stateDir, 'registro'))) {
    const [ref, digest] = line.split(' ');
    if (ref !== undefined && digest !== undefined) registry.set(ref, digest);
  }
  return registry;
}

/** I tag di Caddy e PostgreSQL di versions.env già pubblicati, più quelli dati. */
function presentImages(extra: Record<string, string> = {}): Record<string, string> {
  return {
    [caddyRef(TAG_CADDY)]: presentDigest('caddy'),
    [postgresRef(TAG_POSTGRES)]: presentDigest('postgres'),
    ...extra,
  };
}

const isInspect = (call: string[] | undefined, ref?: string): boolean =>
  call !== undefined &&
  call[0] === 'buildx' &&
  call[1] === 'imagetools' &&
  call[2] === 'inspect' &&
  (ref === undefined || call[3] === ref);
const isCreate = (call: string[]): boolean => call[0] === 'buildx' && call[1] === 'imagetools' && call[2] === 'create';

/** I file normali sotto una cartella, a qualunque livello. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((path) => join(dir, path))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true);
}

// --- Esecuzione -------------------------------------------------------------------------------------------------------

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Uscita ed errori insieme, per i messaggi delle prove. */
  output: string;
  /** Le righe non vuote dell'uscita, poi quelle degli errori. */
  lines: string[];
  calls: string[][];
  docker: string[][];
  gh: string[][];
}

/**
 * Lancia `bash <script> <args>` con la umask 022 (così la umask dello script si vede nei permessi dei file), i
 * programmi finti primi nel PATH e solo le variabili date; undefined toglie una variabile. Ogni caso controlla che
 * nessun programma finto abbia ricevuto una chiamata fuori dal contratto.
 */
function runScript(path: string, args: string[], vars: Record<string, string | undefined>, cwd: string): Run {
  const all: Record<string, string | undefined> = {
    PATH: `${binDir}:/usr/bin:/bin`,
    HOME: homeDir,
    TMPDIR: tmpDir,
    ...vars,
  };
  const env = Object.fromEntries(
    Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const result = spawnSync(BASH, ['-c', 'umask 022; exec "$0" "$@"', BASH, path, ...args], {
    cwd,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (result.error) {
    throw new Error(`${result.error.message}; uscita fin qui: ${JSON.stringify(result.stdout)}`, {
      cause: result.error,
    });
  }
  expect(violations(), 'chiamate fuori dal contratto dei programmi finti').toEqual([]);
  const calls = readCalls();
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: `${result.stdout}${result.stderr}`,
    lines: [...result.stdout.split('\n'), ...result.stderr.split('\n')].filter((line) => line !== ''),
    calls,
    docker: argsOf(calls, 'docker'),
    gh: argsOf(calls, 'gh'),
  };
}

/** Lancia direttamente un programma finto (i controlli dei finti), con PATH e le sole variabili date. */
function runFake(name: string, args: string[], vars: Record<string, string> = {}) {
  const env: Record<string, string> = { PATH: '/usr/bin:/bin', ...vars };
  const result = spawnSync(join(binDir, name), args, {
    cwd: workDir,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return result;
}

// --- Repository git ermetici ------------------------------------------------------------------------------------------

/** I cambiamenti di un commit: il testo nuovo di ogni file, null per toglierlo. */
type Changes = Record<string, string | null>;

const GIT_VARS = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Prova FON-T08',
  GIT_AUTHOR_EMAIL: 'prova@example.com',
  GIT_COMMITTER_NAME: 'Prova FON-T08',
  GIT_COMMITTER_EMAIL: 'prova@example.com',
};

/** Il giornale delle migrazioni di drizzle-kit, ridotto ai tag. */
function journal(tags: string[]): string {
  const entries = tags.map((tag, idx) => ({ idx, tag }));
  return `${JSON.stringify({ version: '7', dialect: 'postgresql', entries }, null, 2)}\n`;
}

interface VersionsText {
  caddy?: string;
  postgres?: string;
  header?: string;
  caddyComment?: string;
  postgresComment?: string;
}

/** infra/versions.env della copia di prova: commenti e le due righe dei tag. */
function versionsEnv(text: VersionsText = {}): string {
  return [
    text.header ?? '# Tag delle immagini costruite da infra/ (copia di prova di FON-T08): una riga NOME=valore.',
    text.caddyComment ?? '# CADDY_TAG è la versione di Caddy, un trattino e il numero di revisione.',
    `CADDY_TAG=${text.caddy ?? TAG_CADDY}`,
    text.postgresComment ?? '# POSTGRES_TAG è la versione di PostgreSQL, un trattino e il numero di revisione.',
    `POSTGRES_TAG=${text.postgres ?? TAG_POSTGRES}`,
    '',
  ].join('\n');
}

/** Il primo commit di ogni repository di prova. */
const BASE_FILES = {
  'infra/versions.env': versionsEnv(),
  'infra/caddy/Caddyfile': '{\n\temail {$ACME_EMAIL}\n}\n\n*.{$BASE_DOMAIN} {\n\treverse_proxy app:3000\n}\n',
  'infra/caddy/Dockerfile':
    'FROM caddy:2.11.9-builder AS builder\nRUN xcaddy build --with github.com/caddy-dns/cloudflare@v0.2.4\n\nFROM caddy:2.11.9\nCOPY --from=builder /usr/bin/caddy /usr/bin/caddy\nCOPY Caddyfile /etc/caddy/Caddyfile\n',
  'infra/postgres/Dockerfile': 'FROM postgres:18.7-trixie\nCOPY postgresql.conf /etc/postgresql/postgresql.conf\n',
  'infra/postgres/postgresql.conf': 'archive_mode = on\n',
  'infra/postgres/init/01-roles.sh': '#!/bin/sh\necho ruoli di prova\n',
  'infra/compose.dev.yml': 'services:\n  postgres:\n    image: postgres:18.7\n',
  'infra/README.md': '# Infrastruttura (copia di prova)\n',
  'infra/scripts/dc': '#!/bin/sh\nexec docker compose "$@"\n',
  '.github/workflows/ci.yml': 'name: ci\non: pull_request\n',
  'drizzle/0000_init.sql': 'CREATE TABLE prova (id integer);\n',
  'drizzle/meta/_journal.json': journal(['0000_init']),
  'src/app.ts': "export const versione = 'base';\n",
  Dockerfile: 'FROM node:24-trixie-slim\nCOPY . /app\n',
} satisfies Record<string, string>;

const APP_CHANGE: Changes = { 'src/app.ts': "export const versione = 'nuova';\n" };
const CADDYFILE_CHANGED = `${BASE_FILES['infra/caddy/Caddyfile']}# una riga nuova del Caddyfile\n`;
const CADDY_DOCKERFILE_CHANGED = `${BASE_FILES['infra/caddy/Dockerfile']}LABEL prova=1\n`;
const POSTGRES_DOCKERFILE_CHANGED = `${BASE_FILES['infra/postgres/Dockerfile']}RUN true\n`;
const POSTGRESQL_CONF_CHANGED = `${BASE_FILES['infra/postgres/postgresql.conf']}wal_level = replica\n`;
const ROLES_CHANGED = `${BASE_FILES['infra/postgres/init/01-roles.sh']}echo un ruolo in più\n`;
const NEW_MIGRATION: Changes = {
  'drizzle/0001_altra.sql': 'CREATE TABLE altra (id integer);\n',
  'drizzle/meta/_journal.json': journal(['0000_init', '0001_altra']),
};

/** I cambiamenti dell'unione di FON-T08: nessun file di Caddy o PostgreSQL, un commento di versions.env. */
const FON_T08_MERGE: Changes = {
  'infra/README.md': `${BASE_FILES['infra/README.md']}\n## Rilasci automatici (FON-T08)\n`,
  'infra/scripts/dc': '#!/bin/sh\n# con il blocco\nexec docker compose "$@"\n',
  'infra/scripts/deploy.sh': '#!/usr/bin/env bash\necho rilascio\n',
  'infra/scripts/check-ssh-options.sh': '#!/usr/bin/env bash\necho controllo\n',
  'infra/compose.dev.yml': `name: app-dev\n${BASE_FILES['infra/compose.dev.yml']}`,
  'infra/versions.env': versionsEnv({
    postgresComment:
      '# POSTGRES_TAG: la revisione cresce a ogni modifica di infra/postgres/, tranne infra/postgres/init/.',
  }),
  '.github/workflows/ci.yml': 'name: ci\non: pull_request\njobs: {}\n',
  '.github/workflows/deploy-test.yml': 'name: deploy-test\n',
  '.github/workflows/deploy-prod.yml': 'name: deploy-prod\n',
  '.github/scripts/release-images.sh': '#!/usr/bin/env bash\n',
  'tests/unit/ci/workflows.test.ts': '// prova\n',
};

function gitRaw(...args: string[]): string {
  const env: Record<string, string> = { PATH: '/usr/bin:/bin', HOME: homeDir, ...GIT_VARS };
  const result = spawnSync('git', args, {
    cwd: repoDir,
    // I tipi di Next.js vogliono NODE_ENV in ProcessEnv: qui l'ambiente ha solo le variabili date.
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

const git = (...args: string[]): string => gitRaw(...args).trim();

function writeTree(changes: Changes): void {
  for (const [path, text] of Object.entries(changes)) {
    const full = join(repoDir, path);
    if (text === null) {
      rmSync(full);
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
}

/** Un commit con i cambiamenti dati; restituisce il suo SHA. */
function commit(message: string, changes: Changes): string {
  writeTree(changes);
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}

/** Il repository con il commit di base su main; restituisce il suo SHA. */
function initRepo(): string {
  mkdirSync(repoDir);
  git('init', '-q', '-b', 'main');
  return commit('base', BASE_FILES);
}

const setOriginMain = (sha: string): void => {
  git('update-ref', 'refs/remotes/origin/main', sha);
};

/** HEAD e indice della copia: release-images.sh non li tocca mai. */
const gitSnapshot = () => ({ head: git('rev-parse', 'HEAD'), index: gitRaw('ls-files', '-s') });

/** Un'unione su main: la base, poi il commit dell'unione, con HEAD e origin/main sull'unione. */
function mainMerge(changes: Changes): { base: string; sha: string } {
  const base = initRepo();
  const sha = commit('unione su main', changes);
  setOriginMain(sha);
  return { base, sha };
}

/**
 * Il ramo BRANCH nato dalla base di main, con un commit; mainAfter: un commit di main dopo la partenza del ramo
 * (origin/main lo segue); mergeMain: il ramo unisce poi main. HEAD resta sul ramo.
 */
function branchCommit(changes: Changes, options: { mainAfter?: Changes; mergeMain?: boolean } = {}) {
  const base = initRepo();
  git('switch', '-q', '-c', BRANCH);
  let sha = commit('lavoro del ramo', changes);
  git('switch', '-q', 'main');
  const mainTip = options.mainAfter === undefined ? base : commit('main va avanti', options.mainAfter);
  setOriginMain(mainTip);
  git('switch', '-q', BRANCH);
  if (options.mergeMain === true) {
    git('merge', '-q', '--no-ff', '--no-edit', 'main');
    sha = git('rev-parse', 'HEAD');
  }
  return { base, mainTip, sha };
}

// --- release-images.sh: esecuzione e controlli comuni -----------------------------------------------------------------

interface ReleaseVars {
  SHA: string;
  REF: string;
  EVENT_BEFORE?: string;
  IMAGE_PREFIX?: string;
}

interface ReleaseRun extends Run {
  builds: string[][];
  /** I ref di ogni push tentato, nell'ordine. */
  pushes: string[];
  runs: string[][];
  /** infra/versions.env della copia al momento della costruzione dell'app. */
  versionsAtAppBuild: string | undefined;
  /** La cartella (fisica) di ogni costruzione. */
  buildDirs: string[];
  /** Le righe aggiunte a GITHUB_OUTPUT. */
  outputs: string[];
  registry: Map<string, string>;
  /** Il riepilogo del job (GITHUB_STEP_SUMMARY) alla fine. */
  summary: string;
  /** Il riepilogo del job al momento di ogni push tentato, nell'ordine di pushes (lo copia il docker finto). */
  summaryAtPush: string[];
}

/**
 * Le regole che valgono in ogni esecuzione di release-images.sh: mai imagetools create, mai un tag tested-, mai
 * --force; costruzioni e controlli (di Caddy e di PostgreSQL) prima del primo push; ogni push subito dopo una nuova
 * lettura del suo tag e,
 * se lo script riesce, seguito da una lettura del digest pubblicato prima del push successivo; ogni costruzione dalla
 * radice del repository.
 */
function expectReleaseRules(run: ReleaseRun): void {
  const { docker } = run;
  expect(docker.filter(isCreate), 'release-images.sh non usa mai imagetools create').toEqual([]);
  expect(
    docker.flat().filter((arg) => arg.includes('tested-')),
    'release-images.sh non nomina mai un tag tested-',
  ).toEqual([]);
  expect(
    docker.flat().filter((arg) => arg === '--force'),
    'mai --force',
  ).toEqual([]);
  const pushIndexes = docker.flatMap((call, index) => (call[0] === 'push' ? [index] : []));
  const firstPush = pushIndexes[0] ?? docker.length;
  docker.forEach((call, index) => {
    if (call[0] === 'build' || call[0] === 'run') {
      expect(index, `docker ${call.join(' ')} dopo il primo push`).toBeLessThan(firstPush);
    }
  });
  pushIndexes.forEach((index, n) => {
    const ref = docker[index]?.[1] ?? '';
    expect(isInspect(docker[index - 1], ref), `il tag ${ref} si rilegge subito prima del suo push`).toBe(true);
    if (run.status === 0) {
      const next = pushIndexes[n + 1] ?? docker.length;
      expect(
        docker.slice(index + 1, next).some((call) => isInspect(call, ref)),
        `dopo il push di ${ref} il digest pubblicato si rilegge con imagetools inspect`,
      ).toBe(true);
    }
  });
  for (const dir of run.buildDirs)
    expect(dir, 'le costruzioni partono dalla radice del repository').toBe(realpathSync(repoDir));
}

/**
 * Lancia release-images.sh nel repository di prova, con GITHUB_OUTPUT che ha già una riga e GITHUB_STEP_SUMMARY vuoto,
 * come all'inizio di un passo.
 */
function runRelease(vars: ReleaseVars): ReleaseRun {
  writeFileSync(outputFile, `${PREVIOUS_OUTPUT}\n`);
  writeFileSync(summaryFile, '');
  const before = gitSnapshot();
  const run = runScript(
    RELEASE_IMAGES,
    [],
    { ...GIT_VARS, GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile, EVENT_BEFORE: '', ...vars },
    repoDir,
  );
  expect(gitSnapshot(), 'HEAD e indice della copia del job restano quelli dello SHA').toEqual(before);
  const outputs = readLines(outputFile);
  expect(outputs[0], 'GITHUB_OUTPUT si allunga, non si riscrive').toBe(PREVIOUS_OUTPUT);
  const pushes = run.docker.filter((call) => call[0] === 'push').map((call) => call[1] ?? '');
  const release: ReleaseRun = {
    ...run,
    builds: run.docker.filter((call) => call[0] === 'build'),
    pushes,
    runs: run.docker.filter((call) => call[0] === 'run'),
    versionsAtAppBuild: readState('versions-costruzione-app'),
    buildDirs: readLines(join(stateDir, 'cartelle-costruzione')),
    outputs: outputs.slice(1),
    registry: readRegistry(),
    summary: readFileSync(summaryFile, 'utf8'),
    summaryAtPush: pushes.map((_, index) => readState(`riepilogo-al-push-${index + 1}`) ?? ''),
  };
  expectReleaseRules(release);
  return release;
}

interface ExpectedBuilds {
  caddy?: string;
  postgres?: string;
  app?: string;
  prefix?: string;
}

/** Le costruzioni sono esattamente queste, ognuna una sola volta e nella forma del contratto. */
function expectBuilds(run: ReleaseRun, expected: ExpectedBuilds): void {
  const prefix = expected.prefix ?? PREFIX;
  const wanted: string[][] = [];
  if (expected.caddy !== undefined) wanted.push(['build', '-t', caddyRef(expected.caddy, prefix), 'infra/caddy']);
  if (expected.postgres !== undefined) {
    wanted.push(['build', '-t', postgresRef(expected.postgres, prefix), 'infra/postgres']);
  }
  if (expected.app !== undefined) {
    wanted.push(['build', '--build-arg', `APP_VERSION=${expected.app}`, '-t', appRef(expected.app, prefix), '.']);
  }
  const sorted = (calls: string[][]) => calls.map((call) => call.join(' ')).sort();
  expect(sorted(run.builds)).toEqual(sorted(wanted));
}

/** Le tre uscite aggiunte a GITHUB_OUTPUT, in qualunque ordine, e nient'altro. */
function expectOutputs(run: ReleaseRun, tags: { app: string; caddy: string; postgres: string }): void {
  expect([...run.outputs].sort()).toEqual(
    [`app_tag=${tags.app}`, `caddy_tag=${tags.caddy}`, `postgres_tag=${tags.postgres}`].sort(),
  );
}

/** I due controlli dell'immagine Caddy costruita: list-modules, poi caddy validate con un run --rm. */
function expectCaddyChecks(run: ReleaseRun, ref: string): void {
  expect(run.runs[0]).toEqual(['run', '--rm', ref, 'caddy', 'list-modules', '--versions', '--skip-standard']);
  expect(run.runs).toHaveLength(2);
  const validate = run.runs[1] ?? [];
  expect(validate.slice(0, 2)).toEqual(['run', '--rm']);
  expect(validate).toContain(ref);
  expect(validate).toContain('validate');
}

/**
 * Caddy e PostgreSQL costruite: per Caddy list-modules e poi caddy validate, per PostgreSQL dpkg-query (D16), in
 * qualunque ordine fra le due immagini, e nessun altro run.
 */
function expectBothChecks(run: ReleaseRun, caddy: string, postgres: string): void {
  const forCaddy = run.runs.filter((call) => call.includes(caddy));
  expect(forCaddy[0]).toEqual(['run', '--rm', caddy, 'caddy', 'list-modules', '--versions', '--skip-standard']);
  expect(forCaddy).toHaveLength(2);
  expect(forCaddy[1]).toContain('validate');
  expect(run.runs.filter((call) => call.includes(postgres))).toEqual([packagesRun(postgres)]);
  expect(run.runs).toHaveLength(3);
}

/** L'id che il docker finto dà a un'immagine costruita (`image inspect -f '{{.Id}}'`). */
const imageIdOf = (ref: string): string => `sha256:${sha256(`id ${ref}`)}`;

/** Il riepilogo del job al momento del push di ref (vuoto se ref non si è spinto). */
const summaryAtPushOf = (run: ReleaseRun, ref: string): string => run.summaryAtPush[run.pushes.indexOf(ref)] ?? '';

/** Vero se una riga del testo contiene tutte le parti date. */
const hasLineWith = (text: string, ...parts: string[]): boolean =>
  text.split('\n').some((line) => parts.every((part) => line.includes(part)));

/** Un errore di release-images.sh: codice 1 e nessun push. */
function expectFailureWithoutPush(run: ReleaseRun): void {
  expect(run.status, run.output).toBe(1);
  expect(run.pushes).toEqual([]);
}

/** Un'unione su main che alza le revisioni di Caddy (2.11.9-3) e di PostgreSQL (18.7-2), con i loro file. */
const bothNewTags = () =>
  mainMerge({
    'infra/caddy/Caddyfile': CADDYFILE_CHANGED,
    'infra/postgres/postgresql.conf': POSTGRESQL_CONF_CHANGED,
    'infra/versions.env': versionsEnv({ caddy: '2.11.9-3', postgres: '18.7-2' }),
    ...APP_CHANGE,
  });

/** Un'unione su main che alza la revisione di Caddy (2.11.9-3), con il Caddyfile cambiato. */
const newCaddyTag = () =>
  mainMerge({
    'infra/caddy/Caddyfile': CADDYFILE_CHANGED,
    'infra/versions.env': versionsEnv({ caddy: '2.11.9-3' }),
    ...APP_CHANGE,
  });

// --- ssh-deploy.sh ----------------------------------------------------------------------------------------------------

const TEST_HOST = '145.14.158.72';
const PROD_HOST = '91.108.122.251';
const DEPLOY_SHA = fakeSha('rilascio');
/** Una chiave privata finta, senza ritorno a capo finale: le righe con VALOREPROVA sono il segreto. */
const DEPLOY_KEY = [
  '-----BEGIN OPENSSH PRIVATE KEY-----',
  'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABVALOREPROVA+chiave/privata=',
  'VALOREPROVA2seconda+riga/della=chiave00000000000000000000000000000000',
  '-----END OPENSSH PRIVATE KEY-----',
].join('\n');
const KNOWN_HOSTS = [
  `${TEST_HOST} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIProvaChiaveDelServerDiTest`,
  `${PROD_HOST} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIProvaChiaveDelServerDiProduzione`,
].join('\n');

/** Gli argomenti esatti di ssh, nell'ordine del contratto. */
const sshArgs = (host: string, sha: string): string[] => [
  '-i',
  join(runnerTemp, 'deploy_key'),
  '-o',
  `UserKnownHostsFile=${join(runnerTemp, 'known_hosts')}`,
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'BatchMode=yes',
  '-o',
  'IdentitiesOnly=yes',
  '-o',
  'ServerAliveInterval=30',
  '-o',
  'ServerAliveCountMax=6',
  '-o',
  'ConnectTimeout=30',
  `deploy@${host}`,
  sha,
];

/** Le righe che deploy.sh, sul server, manda al client: arrivano all'uscita standard del job. */
const deployOutput = (code: number): string =>
  `deploy.sh: ${DEPLOY_SHA.slice(0, 7)}: blocco preso\ndeploy.sh: fine, codice ${code}\n`;

interface SshRun extends Run {
  ssh: string[][];
  /** Contenuto e permessi dei due file al momento della chiamata a ssh. */
  key: { text: string | undefined; mode: string | undefined };
  knownHosts: { text: string | undefined; mode: string | undefined };
}

/**
 * Lancia ssh-deploy.sh con la chiave, known_hosts e lo SHA di prova (vars li cambia o li toglie) e con le risposte di
 * ssh. In ogni caso (00 §4.2): nessuna riga segreta della chiave negli argomenti di ssh, nell'uscita o negli errori, e
 * nessuna copia nei file rimasti in RUNNER_TEMP, TMPDIR, HOME o nella cartella corrente; deploy_key tolto alla fine.
 */
function runSshDeploy(
  args: string[],
  vars: Record<string, string | undefined> = {},
  answers: { code?: number; stdout?: string; stderr?: string } = {},
): SshRun {
  answer('ssh.codice', String(answers.code ?? 0));
  if (answers.stdout !== undefined) answer('ssh.uscita', answers.stdout);
  if (answers.stderr !== undefined) answer('ssh.errori', answers.stderr);
  const all: Record<string, string | undefined> = {
    RUNNER_TEMP: runnerTemp,
    DEPLOY_KEY,
    KNOWN_HOSTS,
    SHA: DEPLOY_SHA,
    GITHUB_ACTIONS: 'true',
    ...vars,
  };
  const run = runScript(SSH_DEPLOY, args, all, workDir);
  const ssh = argsOf(run.calls, 'ssh');
  const secrets = (all.DEPLOY_KEY ?? '').split('\n').filter((line) => line.includes('VALOREPROVA'));
  for (const secret of secrets) {
    expect(
      ssh.flat().some((arg) => arg.includes(secret)),
      '00§4.2: la chiave negli argomenti di ssh',
    ).toBe(false);
    expect(run.output.includes(secret), '00§4.2: la chiave nell’uscita o negli errori').toBe(false);
    for (const file of [runnerTemp, tmpDir, homeDir, workDir].flatMap(filesUnder)) {
      expect(readFileSync(file, 'utf8').includes(secret), `00§4.2: una copia della chiave resta in ${file}`).toBe(
        false,
      );
    }
  }
  expect(existsSync(join(runnerTemp, 'deploy_key')), 'il file della chiave si toglie alla fine').toBe(false);
  return {
    ...run,
    ssh,
    key: { text: readState('ssh-chiave'), mode: readState('ssh-chiave.modo')?.trim() },
    knownHosts: { text: readState('ssh-known_hosts'), mode: readState('ssh-known_hosts.modo')?.trim() },
  };
}

// --- wait-health.sh ---------------------------------------------------------------------------------------------------

const HEALTH_URL = 'https://foondaco.it/api/health';
const PROD_HEALTH_URL = 'https://foondaco.com/api/health';
const HEALTH_SHA = fakeSha('salute');
const OLD_SHA = fakeSha('versione di prima');

/** Il corpo di /api/health come lo scrive src/server/health.ts (JSON compatto). */
const healthBody = (version: string, db: 'ok' | 'error' = 'ok', placeholders = false): string =>
  JSON.stringify({ status: db, version, db, placeholders });

/** Una risposta del curl finto: codice HTTP stampato da -w, corpo, codice di uscita di curl. */
interface Attempt {
  http: string;
  body?: string;
  exit?: number;
}

const GOOD: Attempt = { http: '200', body: healthBody(HEALTH_SHA) };

/** Le risposte di curl, una per tentativo, e quella di ogni tentativo dopo. */
function healthAnswers(attempts: Attempt[], after: Attempt): void {
  const write = (name: string, attempt: Attempt) => {
    answer(`${name}.http`, attempt.http);
    answer(`${name}.corpo`, attempt.body ?? '');
    answer(`${name}.uscita`, String(attempt.exit ?? 0));
  };
  attempts.forEach((attempt, index) => write(`curl-${index + 1}`, attempt));
  write('curl-dopo', after);
}

/** Ogni chiamata a curl ha -s, -o <file>, -w '%{http_code}', --max-time 10 e l'indirizzo, e mai -k. */
function expectCurlOptions(call: string[], url: string): void {
  const valueOf = (option: string) => {
    const index = call.indexOf(option);
    return index < 0 ? undefined : call[index + 1];
  };
  expect(call).toContain('-s');
  expect(valueOf('-o')).toBeDefined();
  expect(valueOf('-w')).toBe('%{http_code}');
  expect(valueOf('--max-time')).toBe('10');
  expect(call).toContain(url);
  expect(call.filter((arg) => arg === '-k' || arg === '--insecure')).toEqual([]);
}

interface HealthRun extends Run {
  /** I programmi finti chiamati, nell'ordine (curl e sleep). */
  sequence: string[];
  curls: string[][];
  sleeps: string[][];
}

function runWaitHealth(url: string, vars: Record<string, string | undefined> = {}): HealthRun {
  const run = runScript(WAIT_HEALTH, [url], { RUNNER_TEMP: runnerTemp, SHA: HEALTH_SHA, ...vars }, workDir);
  const curls = argsOf(run.calls, 'curl');
  for (const call of curls) expectCurlOptions(call, url);
  return { ...run, sequence: run.calls.map((call) => call[0] ?? ''), curls, sleeps: argsOf(run.calls, 'sleep') };
}

const errorLines = (run: Run): string[] => run.lines.filter((line) => line.startsWith('::error::'));
const noticeLines = (run: Run): string[] => run.lines.filter((line) => line.startsWith('::notice::'));

// --- Prove ------------------------------------------------------------------------------------------------------------

describe('script dei flussi di rilascio (.github/scripts, FON-T08)', SUITE_OPTIONS, () => {
  describe('programmi finti', () => {
    it('FON-006: (docker finto) imagetools inspect risponde come il contratto: tag presente, tag mancante con la riga di [VERIFICA] 7, errore del registro', () => {
      writeRegistry({ [caddyRef(TAG_CADDY)]: presentDigest('caddy') });
      const present = runFake('docker', ['buildx', 'imagetools', 'inspect', caddyRef(TAG_CADDY)]);
      expect(present.status).toBe(0);
      expect(present.stdout).toBe(inspectOutput(caddyRef(TAG_CADDY), presentDigest('caddy')));
      // Come l'uscita vera di un indice: una sola riga Digest: in prima colonna, ma altri tre digest più in basso.
      const lines = present.stdout.split('\n');
      expect(lines.filter((line) => line.startsWith('Digest:'))).toEqual([
        `Digest:    sha256:${presentDigest('caddy')}`,
      ]);
      expect(present.stdout.match(/sha256:[0-9a-f]{64}/g)).toHaveLength(4);
      expect(lines.filter((line) => /digest:/i.test(line))).toHaveLength(2);
      const missing = runFake('docker', ['buildx', 'imagetools', 'inspect', caddyRef('2.11.9-9')]);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toBe(`${notFound(caddyRef('2.11.9-9'))}\n`);
      for (const { text } of REGISTRY_ERRORS) {
        expect(text).not.toContain(NOT_FOUND.after);
        answer('registro-guasto', `${text}\n`);
        const broken = runFake('docker', ['buildx', 'imagetools', 'inspect', caddyRef(TAG_CADDY)]);
        expect(broken.status).toBe(1);
        expect(broken.stderr).toBe(`${text}\n`);
      }
      expect(violations()).toEqual([]);
    });

    it('FON-006: (docker finto) build, push e image inspect con .RepoDigests danno lo stesso digest, che imagetools inspect rilegge dopo il push; con push-digest-diverso il registro ne ha un altro', () => {
      mkdirSync(join(workDir, 'infra'));
      writeFileSync(join(workDir, 'infra', 'versions.env'), versionsEnv());
      const caddy = caddyRef('2.11.9-3');
      const postgres = postgresRef('18.7-2');
      const digest = builtDigest(caddy);
      answerList('push-digest-diverso', [postgres]);
      expect(runFake('docker', ['build', '-t', caddy, 'infra/caddy']).status).toBe(0);
      expect(runFake('docker', ['build', '-t', postgres, 'infra/postgres']).status).toBe(0);
      expect(runFake('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', caddy]).stdout).toBe('[]\n');
      const pushed = runFake('docker', ['push', caddy]);
      expect(pushed.status).toBe(0);
      expect(pushed.stdout.split('\n')).toContain(`2.11.9-3: digest: sha256:${digest} size: 1234`);
      const repoDigest = `${PREFIX}-caddy@sha256:${digest}`;
      expect(runFake('docker', ['image', 'inspect', '-f', '{{index .RepoDigests 0}}', caddy]).stdout).toBe(
        `${repoDigest}\n`,
      );
      expect(runFake('docker', ['image', 'inspect', '--format={{json .RepoDigests}}', caddy]).stdout).toBe(
        `["${repoDigest}"]\n`,
      );
      expect(runFake('docker', ['buildx', 'imagetools', 'inspect', caddy]).stdout).toContain(
        `Digest:    sha256:${digest}\n`,
      );
      expect(runFake('docker', ['push', postgres]).stdout).toContain(`sha256:${builtDigest(postgres)}`);
      expect(readRegistry().get(postgres)).not.toBe(builtDigest(postgres));
      expect(violations()).toEqual([]);
    });

    it('FON-007: (docker finto) imagetools create --prefer-index=false copia il digest del tag di origine', () => {
      const sha = fakeSha('copia');
      writeRegistry({ [appRef(sha)]: presentDigest('app') });
      const result = runFake('docker', [
        'buildx',
        'imagetools',
        'create',
        '--prefer-index=false',
        '-t',
        testedRef(sha),
        appRef(sha),
      ]);
      expect(result.status).toBe(0);
      expect(readRegistry().get(testedRef(sha))).toBe(presentDigest('app'));
      expect(violations()).toEqual([]);
    });

    it('FON-006: (docker finto) dpkg-query -W pgbackrest jq ca-certificates su un’immagine costruita stampa le versioni del caso, e con pacchetti-fallito esce con 1; ogni push copia il riepilogo del job di quel momento', () => {
      const postgres = postgresRef('18.7-2');
      expect(runFake('docker', ['build', '-t', postgres, 'infra/postgres']).status).toBe(0);
      const listed = runFake('docker', packagesRun(postgres));
      expect([listed.status, listed.stdout]).toEqual([0, packagesOutput()]);
      writeFileSync(summaryFile, '- prima riga\n');
      expect(runFake('docker', ['push', postgres], { GITHUB_STEP_SUMMARY: summaryFile }).status).toBe(0);
      writeFileSync(summaryFile, '- prima riga\n- seconda riga\n');
      expect(runFake('docker', ['push', postgres], { GITHUB_STEP_SUMMARY: summaryFile }).status).toBe(0);
      expect(runFake('docker', ['push', postgres]).status).toBe(0);
      expect([1, 2, 3].map((n) => readState(`riepilogo-al-push-${n}`))).toEqual([
        '- prima riga\n',
        '- prima riga\n- seconda riga\n',
        '',
      ]);
      answer('pacchetti-fallito', '');
      const failed = runFake('docker', packagesRun(postgres));
      expect([failed.status, failed.stdout]).toEqual([1, '']);
      expect(failed.stderr).toBe('dpkg-query: no packages found matching ca-certificates\n');
      expect(violations()).toEqual([]);
    });

    it('FON-006: (ssh, curl e sleep finti) ssh registra argomenti, contenuto e permessi dei file al momento della chiamata; curl scrive il corpo nel file di -o e il codice per -w, tentativo per tentativo; sleep registra e non aspetta', () => {
      const keyFile = join(runnerTemp, 'deploy_key');
      const knownFile = join(runnerTemp, 'known_hosts');
      writeFileSync(keyFile, 'chiave\n');
      chmodSync(keyFile, 0o600);
      writeFileSync(knownFile, 'host\n');
      chmodSync(knownFile, 0o644);
      answer('ssh.codice', '75');
      const args = ['-i', keyFile, '-o', `UserKnownHostsFile=${knownFile}`, `deploy@${TEST_HOST}`, DEPLOY_SHA];
      expect(runFake('ssh', args).status).toBe(75);
      expect(argsOf(readCalls(), 'ssh')).toEqual([args]);
      expect(readState('ssh-chiave')).toBe('chiave\n');
      expect(readState('ssh-chiave.modo')).toBe('600\n');
      expect(readState('ssh-known_hosts.modo')).toBe('644\n');
      healthAnswers([{ http: '503', body: 'primo' }], { http: '200', body: 'dopo' });
      const body = join(workDir, 'corpo');
      const curlArgs = ['-s', '-o', body, '-w', '%{http_code}', '--max-time', '10', HEALTH_URL];
      expect(runFake('curl', curlArgs).stdout).toBe('503');
      expect(readFileSync(body, 'utf8')).toBe('primo');
      expect(runFake('curl', curlArgs).stdout).toBe('200');
      expect(readFileSync(body, 'utf8')).toBe('dopo');
      expect(runFake('sleep', ['5']).status).toBe(0);
      expect(readCalls().map((call) => call[0])).toEqual(['ssh', 'curl', 'curl', 'sleep']);
      expect(argsOf(readCalls(), 'sleep')).toEqual([['5']]);
      expect(violations()).toEqual([]);
    });
  });

  describe('release-images.sh: unione su main', () => {
    it('FON-006: un’unione che cambia solo l’app, con i tag di Caddy e PostgreSQL pubblicati: costruisce app:<sha> con APP_VERSION=<sha> e versions.env com’è, la pubblica e scrive le tre uscite', () => {
      const { base, sha } = mainMerge(APP_CHANGE);
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.runs).toEqual([]);
      expect(run.pushes).toEqual([appRef(sha)]);
      expect(run.registry.get(appRef(sha))).toBe(builtDigest(appRef(sha)));
      expect(run.versionsAtAppBuild).toBe(versionsEnv());
      expectOutputs(run, { app: sha, caddy: TAG_CADDY, postgres: TAG_POSTGRES });
    });

    it.each([
      { label: 'Caddy', image: 'caddy' as const },
      { label: 'PostgreSQL', image: 'postgres' as const },
    ])(
      'FON-006: un’unione che cambia solo l’app, con il tag di $label di versions.env che manca su GHCR: lo costruisce e lo pubblica prima dell’app (tag mancante: si costruisce, anche senza file cambiati)',
      ({ image }) => {
        const { base, sha } = mainMerge(APP_CHANGE);
        const missing = image === 'caddy' ? caddyRef(TAG_CADDY) : postgresRef(TAG_POSTGRES);
        const registry = presentImages();
        delete registry[missing];
        writeRegistry(registry);
        const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
        expect(run.status, run.output).toBe(0);
        expectBuilds(run, image === 'caddy' ? { caddy: TAG_CADDY, app: sha } : { postgres: TAG_POSTGRES, app: sha });
        if (image === 'caddy') expectCaddyChecks(run, missing);
        else expect(run.runs).toEqual([packagesRun(missing)]);
        expect(run.pushes).toEqual([missing, appRef(sha)]);
        expect(run.registry.get(missing)).toBe(builtDigest(missing));
        expect(run.versionsAtAppBuild).toBe(versionsEnv());
        expectOutputs(run, { app: sha, caddy: TAG_CADDY, postgres: TAG_POSTGRES });
      },
    );

    it('FON-006: l’unione di FON-T08 (README, infra/scripts/, compose.dev.yml, .github/ e un commento di versions.env) costruisce e pubblica solo l’app', () => {
      const { base, sha } = mainMerge(FON_T08_MERGE);
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.pushes).toEqual([appRef(sha)]);
      expectOutputs(run, { app: sha, caddy: TAG_CADDY, postgres: TAG_POSTGRES });
    });

    it('FON-006: Caddy con il tag nuovo 2.11.9-3 che manca: la costruisce, la controlla con list-modules e validate e la pubblica prima dell’app; PostgreSQL, con la riga dell’altra immagine cambiata in versions.env, non si tocca', () => {
      const { base, sha } = newCaddyTag();
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { caddy: '2.11.9-3', app: sha });
      expectCaddyChecks(run, caddyRef('2.11.9-3'));
      expect(run.pushes).toEqual([caddyRef('2.11.9-3'), appRef(sha)]);
      expect(run.registry.get(caddyRef('2.11.9-3'))).toBe(builtDigest(caddyRef('2.11.9-3')));
      expect(run.versionsAtAppBuild).toBe(versionsEnv({ caddy: '2.11.9-3' }));
      expectOutputs(run, { app: sha, caddy: '2.11.9-3', postgres: TAG_POSTGRES });
    });

    it('FON-006: PostgreSQL con il tag nuovo 18.7-2 che manca: la costruisce, ne legge i pacchetti con dpkg-query (D16) e la pubblica prima dell’app; Caddy, con la riga dell’altra immagine cambiata in versions.env, non si tocca e non si controlla', () => {
      const { base, sha } = mainMerge({
        'infra/postgres/postgresql.conf': POSTGRESQL_CONF_CHANGED,
        'infra/versions.env': versionsEnv({ postgres: '18.7-2' }),
        ...APP_CHANGE,
      });
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { postgres: '18.7-2', app: sha });
      expect(run.runs).toEqual([packagesRun(postgresRef('18.7-2'))]);
      expect(run.pushes).toEqual([postgresRef('18.7-2'), appRef(sha)]);
      expectOutputs(run, { app: sha, caddy: TAG_CADDY, postgres: '18.7-2' });
    });

    it('FON-006: Caddy e PostgreSQL con i tag nuovi: push nell’ordine caddy, postgres, app, ognuno riletto prima e confrontato dopo; nel registro i digest costruiti', () => {
      const { base, sha } = bothNewTags();
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { caddy: '2.11.9-3', postgres: '18.7-2', app: sha });
      expectBothChecks(run, caddyRef('2.11.9-3'), postgresRef('18.7-2'));
      expect(run.pushes).toEqual([caddyRef('2.11.9-3'), postgresRef('18.7-2'), appRef(sha)]);
      for (const ref of run.pushes) expect(run.registry.get(ref)).toBe(builtDigest(ref));
      expectOutputs(run, { app: sha, caddy: '2.11.9-3', postgres: '18.7-2' });
    });

    it.each<{ label: string; changes: Changes; extra?: Record<string, string> }>([
      { label: 'il Caddyfile', changes: { 'infra/caddy/Caddyfile': CADDYFILE_CHANGED } },
      { label: 'il Dockerfile di Caddy', changes: { 'infra/caddy/Dockerfile': CADDY_DOCKERFILE_CHANGED } },
      { label: 'un file nuovo di infra/caddy/', changes: { 'infra/caddy/intestazioni.caddy': 'header -Server\n' } },
      {
        label: 'la riga CADDY_TAG (di nuovo 2.11.9-1, che c’è)',
        changes: { 'infra/versions.env': versionsEnv({ caddy: '2.11.9-1' }) },
        extra: { [caddyRef('2.11.9-1')]: presentDigest('caddy 2.11.9-1') },
      },
    ])(
      'FON-006: un’unione che cambia $label con il tag di Caddy già pubblicato: errore (si alza la revisione), nessun push, nemmeno dell’app',
      ({ changes, extra }) => {
        const { base, sha } = mainMerge({ ...changes, ...APP_CHANGE });
        writeRegistry(presentImages(extra));
        const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
        expectFailureWithoutPush(run);
        expect(run.registry.has(appRef(sha))).toBe(false);
      },
    );

    it.each<{ label: string; changes: Changes; extra?: Record<string, string> }>([
      { label: 'il Dockerfile di PostgreSQL', changes: { 'infra/postgres/Dockerfile': POSTGRES_DOCKERFILE_CHANGED } },
      { label: 'postgresql.conf', changes: { 'infra/postgres/postgresql.conf': POSTGRESQL_CONF_CHANGED } },
      { label: 'un file nuovo di infra/postgres/', changes: { 'infra/postgres/pgbackrest.conf': '[global]\n' } },
      { label: 'infra/postgres/init.sql, che non sta in init/', changes: { 'infra/postgres/init.sql': 'SELECT 1;\n' } },
      {
        label: 'la riga POSTGRES_TAG (di nuovo 18.6-3, che c’è)',
        changes: { 'infra/versions.env': versionsEnv({ postgres: '18.6-3' }) },
        extra: { [postgresRef('18.6-3')]: presentDigest('postgres 18.6-3') },
      },
    ])(
      'FON-006: un’unione che cambia $label con il tag di PostgreSQL già pubblicato: errore, nessun push, nemmeno dell’app',
      ({ changes, extra }) => {
        const { base, sha } = mainMerge({ ...changes, ...APP_CHANGE });
        writeRegistry(presentImages(extra));
        const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
        expectFailureWithoutPush(run);
      },
    );

    it('FON-006: Caddy da costruire e PostgreSQL già pubblicata con i file cambiati: tutte le decisioni vengono prima dei push, quindi nessun push, nemmeno di Caddy', () => {
      const { base, sha } = mainMerge({
        'infra/caddy/Caddyfile': CADDYFILE_CHANGED,
        'infra/postgres/Dockerfile': POSTGRES_DOCKERFILE_CHANGED,
        'infra/versions.env': versionsEnv({ caddy: '2.11.9-3' }),
        ...APP_CHANGE,
      });
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expectFailureWithoutPush(run);
      expect(run.registry.has(caddyRef('2.11.9-3'))).toBe(false);
    });

    it('FON-006: i cambiamenti sotto infra/postgres/init/ non contano per PostgreSQL: costruisce solo l’app', () => {
      const { base, sha } = mainMerge({
        'infra/postgres/init/01-roles.sh': ROLES_CHANGED,
        'infra/postgres/init/02-altro.sh': '#!/bin/sh\necho altro\n',
        ...APP_CHANGE,
      });
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.pushes).toEqual([appRef(sha)]);
    });

    it.each<{ label: string; versions: string }>([
      {
        label: 'i commenti di versions.env',
        versions: versionsEnv({
          header: '# Tag delle immagini (commento riscritto).',
          caddyComment: '# CADDY_TAG: commento riscritto.',
          postgresComment: '# POSTGRES_TAG: commento riscritto.',
        }),
      },
      {
        label: 'un commento che cita CADDY_TAG=2.11.9-1 e POSTGRES_TAG=18.6-3',
        versions: versionsEnv({ caddyComment: '# Prima di DOM-T02: CADDY_TAG=2.11.9-1 e POSTGRES_TAG=18.6-3.' }),
      },
    ])('FON-006: un’unione che cambia $label non cambia Caddy né PostgreSQL: costruisce solo l’app', ({ versions }) => {
      const { base, sha } = mainMerge({ 'infra/versions.env': versions, ...APP_CHANGE });
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.pushes).toEqual([appRef(sha)]);
      expect(run.versionsAtAppBuild).toBe(versions);
      expectOutputs(run, { app: sha, caddy: TAG_CADDY, postgres: TAG_POSTGRES });
    });

    /** Una spinta di due commit su main: prima Caddy 2.11.9-3 (già pubblicata), poi l'app. */
    function pushOfTwoCommits() {
      const base = initRepo();
      const caddyCommit = commit('Caddy 2.11.9-3', {
        'infra/caddy/Caddyfile': CADDYFILE_CHANGED,
        'infra/versions.env': versionsEnv({ caddy: '2.11.9-3' }),
      });
      const sha = commit('app', APP_CHANGE);
      setOriginMain(sha);
      writeRegistry(presentImages({ [caddyRef('2.11.9-3')]: presentDigest('caddy 2.11.9-3') }));
      return { base, caddyCommit, sha };
    }

    it.each<{ label: string; before: (commits: { caddyCommit: string }) => string }>([
      { label: 'vuoto (avvio a mano di main)', before: () => '' },
      { label: 'di 40 zeri', before: () => ZEROS },
      { label: 'che non è un commit del repository', before: () => fakeSha('fuori dal repository') },
      { label: 'uguale a SHA^', before: ({ caddyCommit }) => caddyCommit },
    ])(
      'FON-006: con EVENT_BEFORE $label la base è SHA^: Caddy, cambiata e pubblicata nel commit prima, non conta; solo l’app',
      ({ before }) => {
        const commits = pushOfTwoCommits();
        const run = runRelease({ SHA: commits.sha, REF: MAIN_REF, EVENT_BEFORE: before(commits) });
        expect(run.status, run.output).toBe(0);
        expectBuilds(run, { app: commits.sha });
        expect(run.pushes).toEqual([appRef(commits.sha)]);
        expectOutputs(run, { app: commits.sha, caddy: '2.11.9-3', postgres: TAG_POSTGRES });
      },
    );

    it('FON-006: con EVENT_BEFORE uguale al commit di prima della spinta conta tutto ciò che la spinta porta: Caddy cambiata con il tag già pubblicato è un errore, nessun push', () => {
      const { base, sha } = pushOfTwoCommits();
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expectFailureWithoutPush(run);
    });

    it('FON-006: su main una migrazione nuova non ferma nulla: la guardia di drizzle/ vale solo per i rami', () => {
      const { base, sha } = mainMerge({ ...NEW_MIGRATION, ...APP_CHANGE });
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.pushes).toEqual([appRef(sha)]);
    });

    it.each<{ label: string; sha: (commits: { base: string; sha: string }) => string }>([
      { label: 'del commit di prima, che non è HEAD', sha: ({ base }) => base },
      { label: '«prova»', sha: () => 'prova' },
      { label: 'con le prime 39 cifre di HEAD', sha: ({ sha }) => sha.slice(0, 39) },
    ])('FON-006: SHA $label: errore, nessuna costruzione né push', ({ sha }) => {
      const commits = mainMerge(APP_CHANGE);
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha(commits), REF: MAIN_REF, EVENT_BEFORE: commits.base });
      expectFailureWithoutPush(run);
      expect(run.builds).toEqual([]);
    });

    it('FON-006: con IMAGE_PREFIX costruisce e pubblica <prefix>-caddy, <prefix>-postgres e <prefix>-app, senza mai nominare ghcr.io', () => {
      const { base, sha } = bothNewTags();
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base, IMAGE_PREFIX: OTHER_PREFIX });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { caddy: '2.11.9-3', postgres: '18.7-2', app: sha, prefix: OTHER_PREFIX });
      expectBothChecks(run, caddyRef('2.11.9-3', OTHER_PREFIX), postgresRef('18.7-2', OTHER_PREFIX));
      expect(run.pushes).toEqual([
        caddyRef('2.11.9-3', OTHER_PREFIX),
        postgresRef('18.7-2', OTHER_PREFIX),
        appRef(sha, OTHER_PREFIX),
      ]);
      expect(run.docker.flat().filter((arg) => arg.includes('ghcr.io'))).toEqual([]);
    });

    it('FON-006: app:<sha> già pubblicata (avvio a mano dopo un’unione col fermo): nessuna costruzione né push, anche con Caddy cambiata e pubblicata; tag controllati e uscite scritte', () => {
      const { base, sha } = newCaddyTag();
      writeRegistry(
        presentImages({
          [caddyRef('2.11.9-3')]: presentDigest('caddy 2.11.9-3'),
          [appRef(sha)]: presentDigest('app'),
        }),
      );
      // Un avvio a mano: EVENT_BEFORE vuoto, la base è SHA^ e Caddy risulta cambiata.
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: '' });
      expect(base).not.toBe(sha);
      expect(run.status, run.output).toBe(0);
      expect(run.builds).toEqual([]);
      expect(run.runs).toEqual([]);
      expect(run.pushes).toEqual([]);
      expect(run.registry.get(appRef(sha))).toBe(presentDigest('app'));
      expectOutputs(run, { app: sha, caddy: '2.11.9-3', postgres: TAG_POSTGRES });
    });

    it.each([
      { label: 'Caddy 2.11.9-3', versions: versionsEnv({ caddy: '2.11.9-3' }) },
      { label: 'PostgreSQL 18.7-2', versions: versionsEnv({ postgres: '18.7-2' }) },
    ])(
      'FON-006: app:<sha> già pubblicata ma $label del suo versions.env manca: errore, nessuna costruzione né push',
      ({ versions }) => {
        const { base, sha } = mainMerge({ 'infra/versions.env': versions, ...APP_CHANGE });
        writeRegistry(presentImages({ [appRef(sha)]: presentDigest('app') }));
        const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
        expectFailureWithoutPush(run);
        expect(run.builds).toEqual([]);
      },
    );
  });

  describe('release-images.sh: avvio a mano di un ramo', () => {
    it.each<{ label: string; changes: Changes }>([
      { label: 'aggiunge una migrazione', changes: NEW_MIGRATION },
      {
        label: 'cambia una migrazione esistente',
        changes: { 'drizzle/0000_init.sql': 'CREATE TABLE prova (id bigint);\n' },
      },
      {
        label: 'cambia solo il giornale di drizzle',
        changes: { 'drizzle/meta/_journal.json': journal(['0000_iniziale']) },
      },
      { label: 'toglie una migrazione', changes: { 'drizzle/0000_init.sql': null } },
    ])(
      'R-DATI-7: un ramo che $label è rifiutato prima di tutto: uscita 1, un messaggio che nomina drizzle, nessuna chiamata a docker',
      ({ changes }) => {
        const { sha } = branchCommit({ ...changes, ...APP_CHANGE });
        writeRegistry(presentImages());
        const run = runRelease({ SHA: sha, REF: BRANCH_REF });
        expect(run.status, run.output).toBe(1);
        expect(run.output).toContain('drizzle');
        expect(run.docker).toEqual([]);
      },
    );

    it('R-DATI-7: la guardia di drizzle/ vale anche quando app:<sha> è già pubblicata', () => {
      const { sha } = branchCommit({ ...NEW_MIGRATION, ...APP_CHANGE });
      writeRegistry(presentImages({ [appRef(sha)]: presentDigest('app') }));
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(1);
      expect(run.output).toContain('drizzle');
      expect(run.docker).toEqual([]);
    });

    it('R-DATI-7: un ramo a cui mancano solo le migrazioni più recenti di main passa: costruisce e pubblica l’app', () => {
      const { sha } = branchCommit(APP_CHANGE, { mainAfter: NEW_MIGRATION });
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.pushes).toEqual([appRef(sha)]);
    });

    it('R-DATI-7: un ramo che ha unito main, con la sua migrazione nuova, passa', () => {
      const { sha } = branchCommit(APP_CHANGE, { mainAfter: NEW_MIGRATION, mergeMain: true });
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.pushes).toEqual([appRef(sha)]);
    });

    it('FON-006: Caddy diversa da origin/main: costruisce <prefix>-caddy:2.11.9-2-<sha7>, la controlla, e prima di costruire l’app riscrive solo la riga CADDY_TAG nella copia di lavoro; HEAD e indice intatti', () => {
      const { sha } = branchCommit({ 'infra/caddy/Caddyfile': CADDYFILE_CHANGED, ...APP_CHANGE });
      const target = `${TAG_CADDY}-${sha.slice(0, 7)}`;
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { caddy: target, app: sha });
      expectCaddyChecks(run, caddyRef(target));
      expect(run.pushes).toEqual([caddyRef(target), appRef(sha)]);
      expect(run.versionsAtAppBuild).toBe(versionsEnv({ caddy: target }));
      expectOutputs(run, { app: sha, caddy: target, postgres: TAG_POSTGRES });
    });

    it('FON-006: Caddy diversa da origin/main con 2.11.9-2-<sha7> già pubblicata: la riusa senza costruirla né pubblicarla, e versions.env si riscrive lo stesso', () => {
      const { sha } = branchCommit({ 'infra/caddy/Caddyfile': CADDYFILE_CHANGED, ...APP_CHANGE });
      const target = `${TAG_CADDY}-${sha.slice(0, 7)}`;
      writeRegistry(presentImages({ [caddyRef(target)]: presentDigest('caddy del ramo') }));
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.runs).toEqual([]);
      expect(run.pushes).toEqual([appRef(sha)]);
      expect(run.registry.get(caddyRef(target))).toBe(presentDigest('caddy del ramo'));
      expect(run.versionsAtAppBuild).toBe(versionsEnv({ caddy: target }));
      expectOutputs(run, { app: sha, caddy: target, postgres: TAG_POSTGRES });
    });

    it('FON-006: PostgreSQL diversa da origin/main: costruisce <prefix>-postgres:18.7-1-<sha7>, ne legge i pacchetti con dpkg-query (D16) e riscrive solo la riga POSTGRES_TAG', () => {
      const { sha } = branchCommit({ 'infra/postgres/postgresql.conf': POSTGRESQL_CONF_CHANGED, ...APP_CHANGE });
      const target = `${TAG_POSTGRES}-${sha.slice(0, 7)}`;
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { postgres: target, app: sha });
      expect(run.runs).toEqual([packagesRun(postgresRef(target))]);
      expect(run.pushes).toEqual([postgresRef(target), appRef(sha)]);
      expect(run.versionsAtAppBuild).toBe(versionsEnv({ postgres: target }));
      expectOutputs(run, { app: sha, caddy: TAG_CADDY, postgres: target });
    });

    it('FON-006: Caddy e PostgreSQL diverse da origin/main: tutte e due le righe riscritte, push caddy, postgres, app', () => {
      const { sha } = branchCommit({
        'infra/caddy/Dockerfile': CADDY_DOCKERFILE_CHANGED,
        'infra/postgres/Dockerfile': POSTGRES_DOCKERFILE_CHANGED,
        ...APP_CHANGE,
      });
      const sha7 = sha.slice(0, 7);
      const caddy = `${TAG_CADDY}-${sha7}`;
      const postgres = `${TAG_POSTGRES}-${sha7}`;
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { caddy, postgres, app: sha });
      expectBothChecks(run, caddyRef(caddy), postgresRef(postgres));
      expect(run.pushes).toEqual([caddyRef(caddy), postgresRef(postgres), appRef(sha)]);
      expect(run.versionsAtAppBuild).toBe(versionsEnv({ caddy, postgres }));
      expectOutputs(run, { app: sha, caddy, postgres });
    });

    it('FON-006: un ramo che cambia solo la riga CADDY_TAG (2.11.9-3) differisce da origin/main: costruisce 2.11.9-3-<sha7>', () => {
      const { sha } = branchCommit({ 'infra/versions.env': versionsEnv({ caddy: '2.11.9-3' }), ...APP_CHANGE });
      const target = `2.11.9-3-${sha.slice(0, 7)}`;
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { caddy: target, app: sha });
      expect(run.pushes).toEqual([caddyRef(target), appRef(sha)]);
      expect(run.versionsAtAppBuild).toBe(versionsEnv({ caddy: target }));
      expectOutputs(run, { app: sha, caddy: target, postgres: TAG_POSTGRES });
    });

    it('FON-006: un ramo rimasto indietro su Caddy (main l’ha cambiata dopo la partenza) differisce da origin/main, perché il confronto è a due punti: costruisce 2.11.9-2-<sha7> dai file del ramo', () => {
      const { sha } = branchCommit(APP_CHANGE, {
        mainAfter: {
          'infra/caddy/Caddyfile': CADDYFILE_CHANGED,
          'infra/versions.env': versionsEnv({ caddy: '2.11.9-3' }),
        },
      });
      const target = `${TAG_CADDY}-${sha.slice(0, 7)}`;
      writeRegistry(presentImages({ [caddyRef('2.11.9-3')]: presentDigest('caddy 2.11.9-3') }));
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { caddy: target, app: sha });
      expect(run.pushes).toEqual([caddyRef(target), appRef(sha)]);
      expectOutputs(run, { app: sha, caddy: target, postgres: TAG_POSTGRES });
    });

    it('FON-006: un ramo che cambia solo infra/postgres/init/ non differisce per PostgreSQL: resta 18.7-1, solo l’app', () => {
      const { sha } = branchCommit({ 'infra/postgres/init/01-roles.sh': ROLES_CHANGED, ...APP_CHANGE });
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.versionsAtAppBuild).toBe(versionsEnv());
      expectOutputs(run, { app: sha, caddy: TAG_CADDY, postgres: TAG_POSTGRES });
    });

    it('FON-006: un ramo con Caddy e PostgreSQL uguali a origin/main usa i tag di versions.env senza costruirli, e versions.env resta com’è', () => {
      const { sha } = branchCommit(APP_CHANGE);
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { app: sha });
      expect(run.runs).toEqual([]);
      expect(run.pushes).toEqual([appRef(sha)]);
      expect(run.versionsAtAppBuild).toBe(versionsEnv());
      expectOutputs(run, { app: sha, caddy: TAG_CADDY, postgres: TAG_POSTGRES });
    });

    it.each([
      { label: 'Caddy', missing: caddyRef(TAG_CADDY) },
      { label: 'PostgreSQL', missing: postgresRef(TAG_POSTGRES) },
    ])(
      'FON-006: un ramo con le immagini uguali a origin/main, ma il tag di $label di versions.env non c’è: errore, nessuna costruzione dell’app né push',
      ({ missing }) => {
        const { sha } = branchCommit(APP_CHANGE);
        const registry = presentImages();
        delete registry[missing];
        writeRegistry(registry);
        const run = runRelease({ SHA: sha, REF: BRANCH_REF });
        expectFailureWithoutPush(run);
        expect(run.builds.filter((call) => call.includes(appRef(sha)))).toEqual([]);
      },
    );

    it('FON-006: in un ramo EVENT_BEFORE non conta (spinta su prova-flusso): la base è origin/main, e Caddy cambiata in un commit precedente del ramo differisce', () => {
      const base = initRepo();
      setOriginMain(base);
      git('switch', '-q', '-c', BRANCH);
      const caddyCommit = commit('Caddyfile del ramo', { 'infra/caddy/Caddyfile': CADDYFILE_CHANGED });
      const sha = commit('app del ramo', APP_CHANGE);
      const target = `${TAG_CADDY}-${sha.slice(0, 7)}`;
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: BRANCH_REF, EVENT_BEFORE: caddyCommit });
      expect(run.status, run.output).toBe(0);
      expectBuilds(run, { caddy: target, app: sha });
      expect(run.pushes).toEqual([caddyRef(target), appRef(sha)]);
    });

    it('FON-006: in un ramo con app:<sha> già pubblicata e 2.11.9-2-<sha7> presente: nessuna costruzione né push, uscite con il tag del ramo', () => {
      const { sha } = branchCommit({ 'infra/caddy/Caddyfile': CADDYFILE_CHANGED, ...APP_CHANGE });
      const target = `${TAG_CADDY}-${sha.slice(0, 7)}`;
      writeRegistry(
        presentImages({ [appRef(sha)]: presentDigest('app'), [caddyRef(target)]: presentDigest('caddy del ramo') }),
      );
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expect(run.status, run.output).toBe(0);
      expect(run.builds).toEqual([]);
      expect(run.pushes).toEqual([]);
      expectOutputs(run, { app: sha, caddy: target, postgres: TAG_POSTGRES });
    });

    it('FON-006: in un ramo con app:<sha> già pubblicata e 2.11.9-2-<sha7> mancante: errore, nessuna costruzione né push', () => {
      const { sha } = branchCommit({ 'infra/caddy/Caddyfile': CADDYFILE_CHANGED, ...APP_CHANGE });
      writeRegistry(presentImages({ [appRef(sha)]: presentDigest('app') }));
      const run = runRelease({ SHA: sha, REF: BRANCH_REF });
      expectFailureWithoutPush(run);
      expect(run.builds).toEqual([]);
    });
  });

  describe('release-images.sh: registro e push', () => {
    it.each(REGISTRY_ERRORS)(
      'FON-006: un errore del registro diverso da «not found» ($label): uscita 1, nessuna costruzione né push',
      ({ text }) => {
        const { base, sha } = bothNewTags();
        writeRegistry(presentImages());
        answer('registro-guasto', `${text}\n`);
        const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
        expectFailureWithoutPush(run);
        expect(run.builds).toEqual([]);
        expect(run.docker.filter((call) => !isInspect(call))).toEqual([]);
      },
    );

    it('FON-006: PostgreSQL pubblicata da altri fra il primo controllo e il push: errore; Caddy, pubblicata prima, resta; né PostgreSQL né l’app si pubblicano', () => {
      const { base, sha } = bothNewTags();
      writeRegistry(presentImages());
      answer('compare-alla-costruzione', `${postgresRef('18.7-2')} ${presentDigest('postgres altrui')}\n`);
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(1);
      expect(run.pushes).toEqual([caddyRef('2.11.9-3')]);
      expect(run.registry.get(postgresRef('18.7-2'))).toBe(presentDigest('postgres altrui'));
      expect(run.registry.has(appRef(sha))).toBe(false);
    });

    it('FON-006: app:<sha> pubblicata da altri fra il primo controllo e il push: errore, nessun push', () => {
      const { base, sha } = mainMerge(APP_CHANGE);
      writeRegistry(presentImages());
      answer('compare-alla-costruzione', `${appRef(sha)} ${presentDigest('app altrui')}\n`);
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expectFailureWithoutPush(run);
      expect(run.registry.get(appRef(sha))).toBe(presentDigest('app altrui'));
    });

    it('FON-006: un errore del registro alla rilettura prima del push di PostgreSQL: errore, né PostgreSQL né l’app si pubblicano', () => {
      const { base, sha } = bothNewTags();
      writeRegistry(presentImages());
      answerList('guasto-dopo-costruzione', [postgresRef('18.7-2')]);
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(1);
      expect(run.pushes).toEqual([caddyRef('2.11.9-3')]);
    });

    it('FON-006: il digest pubblicato di Caddy diverso da quello costruito: errore, PostgreSQL e app non si pubblicano', () => {
      const { base, sha } = bothNewTags();
      writeRegistry(presentImages());
      answerList('push-digest-diverso', [caddyRef('2.11.9-3')]);
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(1);
      expect(run.pushes).toEqual([caddyRef('2.11.9-3')]);
    });

    it('FON-006: il digest pubblicato dell’app diverso da quello costruito: errore', () => {
      const { base, sha } = mainMerge(APP_CHANGE);
      writeRegistry(presentImages());
      answerList('push-digest-diverso', [appRef(sha)]);
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(1);
      expect(run.pushes).toEqual([appRef(sha)]);
    });

    it('FON-006: il push di PostgreSQL rifiutato: errore, l’app non si pubblica', () => {
      const { base, sha } = bothNewTags();
      writeRegistry(presentImages());
      answerList('push-fallito', [postgresRef('18.7-2')]);
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(1);
      expect(run.pushes).toEqual([caddyRef('2.11.9-3'), postgresRef('18.7-2')]);
      expect(run.registry.has(appRef(sha))).toBe(false);
    });

    it.each<{ label: string; ref: (sha: string) => string }>([
      { label: 'dell’app', ref: (sha) => appRef(sha) },
      { label: 'di PostgreSQL', ref: () => postgresRef('18.7-2') },
    ])(
      'FON-006: la costruzione $label fallita: errore, nessun push, nemmeno di Caddy (si costruisce tutto prima di pubblicare)',
      ({ ref }) => {
        const { base, sha } = bothNewTags();
        writeRegistry(presentImages());
        answerList('costruzione-fallita', [ref(sha)]);
        const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
        expectFailureWithoutPush(run);
      },
    );
  });

  describe('release-images.sh: controlli dell’immagine Caddy', () => {
    it.each(['v0.2.4', 'v0.2.5', 'v0.2.10', 'v0.3.0', 'v1.0.0'])(
      'FON-006: list-modules con dns.providers.cloudflare %s: va bene, Caddy si pubblica',
      (version) => {
        const { base, sha } = newCaddyTag();
        writeRegistry(presentImages());
        answer('moduli', modulesOutput(version));
        const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
        expect(run.status, run.output).toBe(0);
        expect(run.pushes).toEqual([caddyRef('2.11.9-3'), appRef(sha)]);
      },
    );

    it.each([
      { label: 'v0.2.3', modules: modulesOutput('v0.2.3') },
      { label: 'v0.1.10', modules: modulesOutput('v0.1.10') },
      { label: 'v0.0.9', modules: modulesOutput('v0.0.9') },
      { label: 'senza dns.providers.cloudflare', modules: modulesOutput(null) },
    ])('FON-006: list-modules $label: errore, nessun push', ({ modules }) => {
      const { base, sha } = newCaddyTag();
      writeRegistry(presentImages());
      answer('moduli', modules);
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expectFailureWithoutPush(run);
    });

    it('FON-006: caddy validate che fallisce: errore, nessun push', () => {
      const { base, sha } = newCaddyTag();
      writeRegistry(presentImages());
      answer('convalida-fallita', '');
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expectFailureWithoutPush(run);
      expect(readLines(join(stateDir, 'convalide'))).toEqual([caddyRef('2.11.9-3')]);
    });

    it('FON-006: la riga del modulo di list-modules arriva in un’annotazione ::notice (note del piano, «Regole comuni»)', () => {
      const { base, sha } = newCaddyTag();
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      expect(
        run.lines.some((line) => line.startsWith('::notice') && line.includes('dns.providers.cloudflare v0.2.4')),
        run.output,
      ).toBe(true);
    });
  });

  // D16 (01, note del piano di FON-T08): per un'immagine Caddy o PostgreSQL nuova il job scrive nel riepilogo, prima del
  // push, l'id dell'immagine costruita e le versioni: così le versioni dei pacchetti di PostgreSQL, non fissate nel
  // Dockerfile, restano scritte per ogni immagine pubblicata, anche se dopo il suo push un altro passo fallisce
  // (correzione della fase test, 30/11/2026: prima le prove non permettevano il run di dpkg-query).
  describe('release-images.sh: riepilogo del job e pacchetti di PostgreSQL (D16)', () => {
    /** Versioni diverse da quelle predefinite del docker finto: nel riepilogo vanno quelle lette dall'immagine. */
    const OTHER_PACKAGES: Packages = [
      ['ca-certificates', '20250419+deb13u2'],
      ['jq', '1.7.1-6+deb13u5'],
      ['pgbackrest', '2.61.0-1.pgdg13+1'],
    ];

    it('FON-006: PostgreSQL costruita: prima del suo push il riepilogo del job ha l’id dell’immagine e, per ogni pacchetto di dpkg-query, una riga con il nome e la versione letta; dopo il push anche il digest pubblicato', () => {
      const { base, sha } = mainMerge({
        'infra/postgres/postgresql.conf': POSTGRESQL_CONF_CHANGED,
        'infra/versions.env': versionsEnv({ postgres: '18.7-2' }),
        ...APP_CHANGE,
      });
      writeRegistry(presentImages());
      answer('pacchetti', packagesOutput(OTHER_PACKAGES));
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      const ref = postgresRef('18.7-2');
      expect(run.runs).toEqual([packagesRun(ref)]);
      const atPush = summaryAtPushOf(run, ref);
      expect(atPush, `l’id di ${ref} nel riepilogo prima del suo push`).toContain(imageIdOf(ref));
      for (const [name, version] of OTHER_PACKAGES) {
        expect(hasLineWith(atPush, name, version), `${name} ${version} nel riepilogo prima del push\n${atPush}`).toBe(
          true,
        );
      }
      expect(run.summary, 'il digest pubblicato di PostgreSQL nel riepilogo').toContain(`sha256:${builtDigest(ref)}`);
    });

    it('FON-006: Caddy e PostgreSQL costruite: prima del push di ciascuna il riepilogo ha il suo id e le sue versioni (la riga del modulo di list-modules, i pacchetti di dpkg-query); alla fine i due digest pubblicati', () => {
      const { base, sha } = bothNewTags();
      writeRegistry(presentImages());
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.status, run.output).toBe(0);
      const caddy = caddyRef('2.11.9-3');
      const postgres = postgresRef('18.7-2');
      expectBothChecks(run, caddy, postgres);
      const caddyAtPush = summaryAtPushOf(run, caddy);
      expect(caddyAtPush, `l’id di ${caddy} prima del suo push`).toContain(imageIdOf(caddy));
      expect(hasLineWith(caddyAtPush, 'dns.providers.cloudflare', 'v0.2.4'), caddyAtPush).toBe(true);
      const postgresAtPush = summaryAtPushOf(run, postgres);
      expect(postgresAtPush, `l’id di ${postgres} prima del suo push`).toContain(imageIdOf(postgres));
      for (const [name, version] of PACKAGES) {
        expect(hasLineWith(postgresAtPush, name, version), `${name} ${version}\n${postgresAtPush}`).toBe(true);
      }
      for (const ref of [caddy, postgres]) expect(run.summary).toContain(`sha256:${builtDigest(ref)}`);
    });

    it('FON-006: dpkg-query che fallisce sull’immagine PostgreSQL costruita: errore, nessun push, nemmeno di Caddy (tutti i controlli vengono prima dei push)', () => {
      const { base, sha } = bothNewTags();
      writeRegistry(presentImages());
      answer('pacchetti-fallito', '');
      const run = runRelease({ SHA: sha, REF: MAIN_REF, EVENT_BEFORE: base });
      expect(run.runs.filter((call) => call.includes('dpkg-query'))).toEqual([packagesRun(postgresRef('18.7-2'))]);
      expectFailureWithoutPush(run);
    });
  });

  describe('mark-tested.sh', () => {
    const sha = fakeSha('provata');
    const digest = presentDigest('app provata');
    const createArgs = (prefix = PREFIX) => [
      'buildx',
      'imagetools',
      'create',
      '--prefer-index=false',
      '-t',
      testedRef(sha, prefix),
      appRef(sha, prefix),
    ];

    /** Lancia mark-tested.sh: legge il registro e crea solo tested-<sha>, mai costruzioni, run o push. */
    function runMarkTested(vars: Record<string, string | undefined>) {
      const run = runScript(MARK_TESTED, [], vars, workDir);
      expect(run.docker.filter((call) => !isInspect(call) && !isCreate(call))).toEqual([]);
      return { ...run, registry: readRegistry() };
    }

    it.each<{ label: string; ref: string | undefined }>([
      { label: 'di un ramo', ref: 'refs/heads/prova-flusso' },
      { label: 'di un tag v*', ref: 'refs/tags/v1.0.0' },
      { label: 'di un ramo che comincia con main', ref: 'refs/heads/main-vecchio' },
      { label: 'vuoto', ref: '' },
      { label: 'assente', ref: undefined },
    ])('FON-007: con REF $label termina con 1 senza nessuna chiamata a docker', ({ ref }) => {
      writeRegistry({ [appRef(sha)]: digest });
      const run = runMarkTested({ SHA: sha, REF: ref });
      expect(run.status, run.output).toBe(1);
      expect(run.docker).toEqual([]);
      expect(run.registry.has(testedRef(sha))).toBe(false);
    });

    it('FON-007: tested-<sha> mancante: imagetools create --prefer-index=false -t <prefix>-app:tested-<sha> <prefix>-app:<sha>, poi rilegge i due tag; digest uguali: uscita 0', () => {
      writeRegistry({ [appRef(sha)]: digest });
      const run = runMarkTested({ SHA: sha, REF: MAIN_REF });
      expect(run.status, run.output).toBe(0);
      expect(run.docker.filter(isCreate)).toEqual([createArgs()]);
      const after = run.docker.slice(run.docker.findIndex(isCreate) + 1);
      expect(after.some((call) => isInspect(call, testedRef(sha)))).toBe(true);
      expect(after.some((call) => isInspect(call, appRef(sha)))).toBe(true);
      expect(run.registry.get(testedRef(sha))).toBe(digest);
    });

    it('FON-007: tested-<sha> già presente con il digest di <sha>: niente da fare, uscita 0 senza create', () => {
      writeRegistry({ [appRef(sha)]: digest, [testedRef(sha)]: digest });
      const run = runMarkTested({ SHA: sha, REF: MAIN_REF });
      expect(run.status, run.output).toBe(0);
      expect(run.docker.filter(isCreate)).toEqual([]);
    });

    it('FON-007: tested-<sha> già presente con un altro digest: uscita 1, nessun create, il tag resta com’era', () => {
      writeRegistry({ [appRef(sha)]: digest, [testedRef(sha)]: presentDigest('altra app') });
      const run = runMarkTested({ SHA: sha, REF: MAIN_REF });
      expect(run.status, run.output).toBe(1);
      expect(run.docker.filter(isCreate)).toEqual([]);
      expect(run.registry.get(testedRef(sha))).toBe(presentDigest('altra app'));
    });

    it('FON-007: dopo create, tested-<sha> con un digest diverso da <sha>: uscita 1', () => {
      writeRegistry({ [appRef(sha)]: digest });
      answer('copia-diversa', '');
      const run = runMarkTested({ SHA: sha, REF: MAIN_REF });
      expect(run.status, run.output).toBe(1);
      expect(run.docker.filter(isCreate)).toEqual([createArgs()]);
    });

    it.each(REGISTRY_ERRORS)('FON-007: un errore del registro ($label): uscita 1, nessun create', ({ text }) => {
      writeRegistry({ [appRef(sha)]: digest });
      answer('registro-guasto', `${text}\n`);
      const run = runMarkTested({ SHA: sha, REF: MAIN_REF });
      expect(run.status, run.output).toBe(1);
      expect(run.docker.filter(isCreate)).toEqual([]);
    });

    it('FON-007: <prefix>-app:<sha> che non c’è: uscita 1, nessun tested-', () => {
      writeRegistry({});
      const run = runMarkTested({ SHA: sha, REF: MAIN_REF });
      expect(run.status, run.output).toBe(1);
      expect(run.registry.has(testedRef(sha))).toBe(false);
    });

    it('FON-007: con IMAGE_PREFIX usa le immagini di quel prefisso', () => {
      writeRegistry({ [appRef(sha, OTHER_PREFIX)]: digest });
      const run = runMarkTested({ SHA: sha, REF: MAIN_REF, IMAGE_PREFIX: OTHER_PREFIX });
      expect(run.status, run.output).toBe(0);
      expect(run.docker.filter(isCreate)).toEqual([createArgs(OTHER_PREFIX)]);
      expect(run.registry.get(testedRef(sha, OTHER_PREFIX))).toBe(digest);
    });
  });

  describe('verify-prod.sh', () => {
    const sha = fakeSha('da rilasciare');
    const digest = presentDigest('app da rilasciare');
    const compareArgs = (commit: string) => ['api', `repos/${REPOSITORY}/compare/${commit}...main`, '--jq', '.status'];

    /** Lancia verify-prod.sh con la risposta di compare: legge soltanto, mai create, costruzioni o push. */
    function runVerifyProd(vars: Record<string, string | undefined>, compare: { out?: string; code?: number } = {}) {
      answer('gh-compare.uscita', compare.out ?? 'ahead\n');
      answer('gh-compare.codice', String(compare.code ?? 0));
      if ((compare.code ?? 0) !== 0) answer('gh-compare.errori', 'HTTP 404: Not Found (https://api.github.com/)\n');
      const run = runScript(VERIFY_PROD, [], { GITHUB_REPOSITORY: REPOSITORY, ...vars }, workDir);
      expect(
        run.docker.filter((call) => !isInspect(call)),
        'verify-prod.sh legge soltanto il registro',
      ).toEqual([]);
      return run;
    }

    it.each(['identical', 'ahead'])(
      'FON-007: commit su main (compare risponde %s) e tested-<sha> con il digest di <sha>: uscita 0',
      (status) => {
        writeRegistry({ [appRef(sha)]: digest, [testedRef(sha)]: digest });
        const run = runVerifyProd({ SHA: sha }, { out: `${status}\n` });
        expect(run.status, run.output).toBe(0);
        expect(run.gh).toEqual([compareArgs(sha)]);
        expect(new Set(run.docker.map((call) => call[3]))).toEqual(new Set([appRef(sha), testedRef(sha)]));
      },
    );

    it.each(['behind', 'diverged', ''])(
      'FON-007: compare risponde %j: il commit non è su main, uscita 1 senza leggere il registro',
      (status) => {
        writeRegistry({ [appRef(sha)]: digest, [testedRef(sha)]: digest });
        const run = runVerifyProd({ SHA: sha }, { out: `${status}\n` });
        expect(run.status, run.output).toBe(1);
        expect(run.gh).toEqual([compareArgs(sha)]);
        expect(run.docker).toEqual([]);
      },
    );

    it('FON-007: gh che fallisce: uscita 1 senza leggere il registro', () => {
      writeRegistry({ [appRef(sha)]: digest, [testedRef(sha)]: digest });
      const run = runVerifyProd({ SHA: sha }, { out: '', code: 1 });
      expect(run.status, run.output).toBe(1);
      expect(run.docker).toEqual([]);
    });

    it.each([
      { label: 'tested-<sha> che non c’è', registry: () => ({ [appRef(sha)]: digest }) },
      {
        label: 'tested-<sha> con un digest diverso da <sha>',
        registry: () => ({ [appRef(sha)]: digest, [testedRef(sha)]: presentDigest('altra app') }),
      },
      { label: '<sha> che non c’è', registry: () => ({ [testedRef(sha)]: digest }) },
    ])('FON-007: $label: uscita 1', ({ registry }) => {
      writeRegistry(registry());
      const run = runVerifyProd({ SHA: sha });
      expect(run.status, run.output).toBe(1);
    });

    it.each(REGISTRY_ERRORS)('FON-007: un errore del registro ($label): uscita 1', ({ text }) => {
      writeRegistry({ [appRef(sha)]: digest, [testedRef(sha)]: digest });
      answer('registro-guasto', `${text}\n`);
      const run = runVerifyProd({ SHA: sha });
      expect(run.status, run.output).toBe(1);
    });

    it.each<{ label: string; value: string | undefined }>([
      { label: 'assente', value: undefined },
      { label: 'vuoto', value: '' },
      { label: '«prova»', value: 'prova' },
      { label: 'di 39 cifre', value: sha.slice(0, 39) },
      { label: 'di 41 cifre', value: `${sha}0` },
      { label: 'con una lettera non esadecimale', value: `${sha.slice(0, 39)}g` },
      { label: 'con uno spazio in fondo', value: `${sha} ` },
      { label: '«v1.0.0»', value: 'v1.0.0' },
    ])('FON-007: SHA $label: uscita 1, senza chiamare gh né docker', ({ value }) => {
      writeRegistry({ [appRef(sha)]: digest, [testedRef(sha)]: digest });
      const run = runVerifyProd({ SHA: value });
      expect(run.status, run.output).toBe(1);
      expect(run.gh).toEqual([]);
      expect(run.docker).toEqual([]);
    });

    it('FON-007: con IMAGE_PREFIX confronta i tag di quel prefisso', () => {
      writeRegistry({ [appRef(sha, OTHER_PREFIX)]: digest, [testedRef(sha, OTHER_PREFIX)]: digest });
      const run = runVerifyProd({ SHA: sha, IMAGE_PREFIX: OTHER_PREFIX });
      expect(run.status, run.output).toBe(0);
      expect(new Set(run.docker.map((call) => call[3]))).toEqual(
        new Set([appRef(sha, OTHER_PREFIX), testedRef(sha, OTHER_PREFIX)]),
      );
    });
  });

  describe('main-tip.sh', () => {
    const sha = fakeSha('unione');
    const commitsArgs = ['api', `repos/${REPOSITORY}/commits/main`, '--jq', '.sha'];

    function runMainTip(answers: { out: string; code?: number }) {
      answer('gh-commits.uscita', answers.out);
      answer('gh-commits.codice', String(answers.code ?? 0));
      if ((answers.code ?? 0) !== 0) answer('gh-commits.errori', 'error connecting to api.github.com\n');
      writeFileSync(outputFile, `${PREVIOUS_OUTPUT}\n`);
      const run = runScript(
        MAIN_TIP,
        [],
        { SHA: sha, GITHUB_REPOSITORY: REPOSITORY, GITHUB_OUTPUT: outputFile },
        workDir,
      );
      expect(run.docker).toEqual([]);
      const outputs = readLines(outputFile);
      expect(outputs[0], 'GITHUB_OUTPUT si allunga, non si riscrive').toBe(PREVIOUS_OUTPUT);
      return { ...run, outputs: outputs.slice(1) };
    }

    it('FON-006: lo SHA è ancora la punta di main: tip=true in GITHUB_OUTPUT, uscita 0', () => {
      const run = runMainTip({ out: `${sha}\n` });
      expect(run.status, run.output).toBe(0);
      expect(run.gh).toEqual([commitsArgs]);
      expect(run.outputs).toEqual(['tip=true']);
    });

    it('FON-006: main è andato avanti: tip=false e una riga ::notice::, uscita 0', () => {
      const run = runMainTip({ out: `${fakeSha('unione dopo')}\n` });
      expect(run.status, run.output).toBe(0);
      expect(run.gh).toEqual([commitsArgs]);
      expect(run.outputs).toEqual(['tip=false']);
      expect(noticeLines(run)).not.toEqual([]);
    });

    it('FON-006: gh che fallisce: uscita 1, e tip=true non si scrive', () => {
      const run = runMainTip({ out: '', code: 1 });
      expect(run.status, run.output).toBe(1);
      expect(run.outputs).not.toContain('tip=true');
    });
  });

  describe('ssh-deploy.sh', () => {
    it.each([
      { label: 'il server di test', host: TEST_HOST },
      { label: 'la produzione', host: PROD_HOST },
    ])(
      'FON-006, FON-007: verso $label ($host) lancia esattamente ssh -i … deploy@$host <sha> con le opzioni nell’ordine del contratto; l’uscita di ssh passa; codice 0 con una riga ::notice:: che lo dice',
      ({ host }) => {
        const run = runSshDeploy([host], {}, { stdout: deployOutput(0) });
        expect(run.status, run.output).toBe(0);
        expect(run.ssh).toEqual([sshArgs(host, DEPLOY_SHA)]);
        expect(run.stdout.split('\n')).toEqual(expect.arrayContaining(deployOutput(0).trimEnd().split('\n')));
        expect(
          noticeLines(run).some((line) => /\b0\b/.test(line)),
          run.output,
        ).toBe(true);
        expect(errorLines(run)).toEqual([]);
      },
    );

    it('FON-006, FON-007: chiave e known_hosts stanno in RUNNER_TEMP con permessi 600 al momento di ssh (umask 077), con il ritorno a capo finale aggiunto', () => {
      const run = runSshDeploy([TEST_HOST]);
      expect(run.status, run.output).toBe(0);
      expect(run.key).toEqual({ text: `${DEPLOY_KEY}\n`, mode: '600' });
      expect(run.knownHosts).toEqual({ text: `${KNOWN_HOSTS}\n`, mode: '600' });
    });

    it.each([
      { label: 'che finiscono già con un ritorno a capo', key: `${DEPLOY_KEY}\n`, known: `${KNOWN_HOSTS}\n` },
      {
        label: 'con %, \\ e sequenze di printf nel testo',
        key: `${DEPLOY_KEY}\nVALOREPROVA%s%d%%\\n\\t\\riga`,
        known: `${KNOWN_HOSTS}\n# commento con %s e \\n`,
      },
    ])(
      'FON-006, FON-007: con chiave e known_hosts $label i file hanno esattamente il testo delle variabili',
      ({ key, known }) => {
        const run = runSshDeploy([TEST_HOST], { DEPLOY_KEY: key, KNOWN_HOSTS: known });
        expect(run.status, run.output).toBe(0);
        expect(run.key.text).toBe(key.endsWith('\n') ? key : `${key}\n`);
        expect(run.knownHosts.text).toBe(known.endsWith('\n') ? known : `${known}\n`);
      },
    );

    it.each([1, 2, 3, 4, 75])(
      'FON-006, FON-007: ssh che termina con %i: stesso codice, «::error::ssh terminato con codice %i», l’uscita di ssh passa e la chiave si toglie',
      (code) => {
        const run = runSshDeploy([TEST_HOST], {}, { code, stdout: deployOutput(code), stderr: 'deploy.sh: errore\n' });
        expect(run.status, run.output).toBe(code);
        expect(run.lines).toContain(`::error::ssh terminato con codice ${code}`);
        expect(run.stdout.split('\n')).toContain(`deploy.sh: fine, codice ${code}`);
      },
    );

    it('FON-006, FON-007: ssh che termina con 255 (chiave dell’host sconosciuta): codice 255, «::error::ssh terminato con codice 255» e un’altra ::error:: con l’ultima riga degli errori di ssh', () => {
      const run = runSshDeploy(
        [TEST_HOST],
        {},
        {
          code: 255,
          stderr: `No ED25519 host key is known for ${TEST_HOST} and you have requested strict checking.\nHost key verification failed.\n`,
        },
      );
      expect(run.status, run.output).toBe(255);
      expect(run.lines).toContain('::error::ssh terminato con codice 255');
      expect(
        errorLines(run).some((line) => line.includes('Host key verification failed.')),
        run.output,
      ).toBe(true);
    });

    it('00§4.2: la chiave non compare mai negli argomenti di ssh, nell’uscita o negli errori, e non ne resta copia, anche quando ssh fallisce con 255', () => {
      const run = runSshDeploy([TEST_HOST], {}, { code: 255, stderr: 'Connection closed by 145.14.158.72 port 22\n' });
      expect(run.status, run.output).toBe(255);
      expect(run.ssh).toHaveLength(1);
    });

    it.each<{ name: 'DEPLOY_KEY' | 'KNOWN_HOSTS'; value: string | undefined; label: string }>([
      { name: 'DEPLOY_KEY', value: '', label: 'vuota' },
      { name: 'DEPLOY_KEY', value: undefined, label: 'assente (come vuota)' },
      { name: 'KNOWN_HOSTS', value: '', label: 'vuota' },
      { name: 'KNOWN_HOSTS', value: undefined, label: 'assente (come vuota)' },
    ])(
      '00§4.2: $name $label: uscita 1 prima di ssh, il messaggio nomina la variabile e nessun valore; né la chiave né known_hosts scritti',
      ({ name, value }) => {
        const run = runSshDeploy([TEST_HOST], { [name]: value });
        expect(run.status, run.output).toBe(1);
        expect(run.output).toContain(name);
        expect(run.ssh).toEqual([]);
        expect(existsSync(join(runnerTemp, 'known_hosts'))).toBe(false);
      },
    );

    it.each<{ label: string; args: string[] }>([
      { label: 'senza argomento', args: [] },
      { label: 'vuoto', args: [''] },
      { label: '«test» (un nome della configurazione ssh)', args: ['test'] },
      { label: 'un nome di dominio', args: ['foondaco.it'] },
      { label: 'tre numeri', args: ['145.14.158'] },
      { label: 'cinque numeri', args: ['145.14.158.72.1'] },
      { label: 'con l’utente', args: [`deploy@${TEST_HOST}`] },
      { label: 'un’opzione di ssh', args: ['-oProxyCommand=sh'] },
      { label: 'con un comando in coda', args: [`${TEST_HOST};id`] },
      { label: 'con uno spazio davanti', args: [` ${TEST_HOST}`] },
      { label: 'con un ritorno a capo in fondo', args: [`${TEST_HOST}\n`] },
    ])('FON-006, FON-007: host $label: uscita 1, nessuna chiamata a ssh', ({ args }) => {
      const run = runSshDeploy(args);
      expect(run.status, run.output).toBe(1);
      expect(run.ssh).toEqual([]);
    });

    it.each<{ label: string; value: string | undefined }>([
      { label: 'assente', value: undefined },
      { label: 'vuoto', value: '' },
      { label: '«prova»', value: 'prova' },
      { label: 'di 39 cifre', value: DEPLOY_SHA.slice(0, 39) },
      { label: 'di 41 cifre', value: `${DEPLOY_SHA}0` },
      { label: 'con una lettera non esadecimale', value: `${DEPLOY_SHA.slice(0, 39)}z` },
      { label: 'con uno spazio in fondo', value: `${DEPLOY_SHA} ` },
      { label: 'con una seconda parola', value: `${DEPLOY_SHA} prova` },
    ])('FON-006, FON-007: SHA $label: uscita 1, nessuna chiamata a ssh', ({ value }) => {
      const run = runSshDeploy([TEST_HOST], { SHA: value });
      expect(run.status, run.output).toBe(1);
      expect(run.ssh).toEqual([]);
    });
  });

  describe('wait-health.sh', () => {
    it.each([HEALTH_URL, PROD_HEALTH_URL])(
      'FON-006, FON-007: 200 con la versione e il database ok al primo tentativo su %s: uscita 0, un solo curl e nessuna attesa',
      (url) => {
        healthAnswers([], GOOD);
        const run = runWaitHealth(url);
        expect(run.status, run.output).toBe(0);
        expect(run.sequence).toEqual(['curl']);
        expect(errorLines(run)).toEqual([]);
      },
    );

    it('FON-006, FON-007: riesce al quarto tentativo, dopo un 503, una versione vecchia e una connessione rifiutata: fra i tentativi sleep HEALTH_INTERVAL', () => {
      healthAnswers(
        [
          { http: '503', body: healthBody(HEALTH_SHA, 'error') },
          { http: '200', body: healthBody(OLD_SHA) },
          { http: '000', exit: 7 },
        ],
        GOOD,
      );
      const run = runWaitHealth(HEALTH_URL, { HEALTH_ATTEMPTS: '10', HEALTH_INTERVAL: '2' });
      expect(run.status, run.output).toBe(0);
      expect(run.sequence).toEqual(['curl', 'sleep', 'curl', 'sleep', 'curl', 'sleep', 'curl']);
      expect(run.sleeps).toEqual([['2'], ['2'], ['2']]);
    });

    it('FON-006, FON-007: con placeholders true la risposta va bene lo stesso (contano 200, versione e database)', () => {
      healthAnswers([], { http: '200', body: healthBody(HEALTH_SHA, 'ok', true) });
      const run = runWaitHealth(HEALTH_URL);
      expect(run.status, run.output).toBe(0);
    });

    it.each<{ label: string; attempt: Attempt }>([
      { label: '503 con il database in errore', attempt: { http: '503', body: healthBody(HEALTH_SHA, 'error') } },
      { label: '200 con la versione di prima', attempt: { http: '200', body: healthBody(OLD_SHA) } },
      { label: '200 con "db":"error"', attempt: { http: '200', body: healthBody(HEALTH_SHA, 'error') } },
      {
        label: '503 con la versione e il database giusti nel corpo',
        attempt: { http: '503', body: healthBody(HEALTH_SHA) },
      },
      {
        label: '200 con una versione più lunga dello SHA',
        attempt: { http: '200', body: healthBody(`${HEALTH_SHA}0`) },
      },
      {
        label: '200 con le prime 7 cifre dello SHA',
        attempt: { http: '200', body: healthBody(HEALTH_SHA.slice(0, 7)) },
      },
      { label: '502 senza corpo JSON', attempt: { http: '502', body: '' } },
      { label: 'connessione rifiutata (curl esce con 7, 000)', attempt: { http: '000', exit: 7 } },
      { label: 'tempo scaduto (curl esce con 28, 000)', attempt: { http: '000', exit: 28 } },
    ])(
      'FON-006, FON-007: sempre $label: dopo HEALTH_ATTEMPTS tentativi una riga ::error:: e uscita 1, con sleep HEALTH_INTERVAL fra un tentativo e l’altro',
      ({ attempt }) => {
        healthAnswers([], attempt);
        const run = runWaitHealth(HEALTH_URL, { HEALTH_ATTEMPTS: '3', HEALTH_INTERVAL: '2' });
        expect(run.status, run.output).toBe(1);
        expect(errorLines(run)).not.toEqual([]);
        expect(run.sequence).toEqual(['curl', 'sleep', 'curl', 'sleep', 'curl']);
        expect(run.sleeps).toEqual([['2'], ['2']]);
      },
    );

    it('FON-006, FON-007: senza HEALTH_ATTEMPTS e HEALTH_INTERVAL: 60 tentativi con sleep 5 fra l’uno e l’altro, poi ::error:: e uscita 1', () => {
      healthAnswers([], { http: '503', body: healthBody(HEALTH_SHA, 'error') });
      const run = runWaitHealth(HEALTH_URL);
      expect(run.status, run.output).toBe(1);
      expect(errorLines(run)).not.toEqual([]);
      expect(run.curls).toHaveLength(60);
      expect(run.sleeps).toEqual(Array.from({ length: 59 }, () => ['5']));
    });
  });
});
