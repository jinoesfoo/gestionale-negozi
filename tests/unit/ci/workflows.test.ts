import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// I flussi di GitHub Actions (01 §CI/CD e note del piano di FON-T08): ci.yml, i controlli di ogni pull request (FON-005,
// con il job clone-pulito di FON-001), e i due flussi di rilascio, deploy-test.yml (FON-006) e deploy-prod.yml
// (FON-007). Si leggono come testo con un lettore YAML scritto qui, senza librerie (decisione D6 del piano): legge solo
// il sottoinsieme che questi file usano (blocchi di chiavi e sequenze per rientro, valori semplici o fra apici, blocchi
// `|`, `|-`, `>` e `>-`, commenti, raccolte in linea di una riga come [main] e { contents: read }) e rifiuta tutto il
// resto con un errore che nomina file e riga, così una forma nuova fa fallire il test invece di essere letta male.
// Le condizioni `if:` e i nomi calcolati (gruppo di concorrenza, ambiente) si valutano con un piccolo interprete delle
// espressioni `${{ }}`, con le regole di GitHub (confronti di testo senza maiuscole, `&&` e `||` che restituiscono un
// operando, `success()` implicito in un `if:` senza funzioni di stato): si prova che cosa gira e che cosa si salta,
// non solo come è scritto. Anche l'interprete rifiuta ciò che non conosce (`<`, `fromJSON`, contesti non previsti).
// Gli indirizzi dei server vengono dalla tabella di «Accessi e server (FON-T07a)» in infra/README.md.
// deploy-test.yml, deploy-prod.yml, gli script di .github/scripts/ e `name: app-dev` in infra/compose.dev.yml arrivano
// con la fase codice di FON-T08; gli script infra/scripts/check-*.sh lanciati da ci.yml sono della fase test.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Le opzioni del describe esterno: come negli altri test di infra, il limite predefinito di Vitest (5 s) è corto. */
const SUITE_OPTIONS = { timeout: 30_000 };

const WORKFLOWS_DIR = '.github/workflows';
const RELEASE_SCRIPTS_DIR = '.github/scripts';
const TEST_DOMAIN = 'foondaco.it';
const PROD_DOMAIN = 'foondaco.com';
/** Uno SHA qualsiasi per le prove delle condizioni. */
const SOME_SHA = '0123456789abcdef0123456789abcdef01234567';

/** Le opzioni del servizio PostgreSQL di ci.yml: il controllo di salute del Dockerfile (note del piano di FON-T08). */
const POSTGRES_HEALTH_OPTIONS =
  '--health-cmd "pg_isready -q -t 5 -h 127.0.0.1 -U postgres -d app" --health-interval 5s --health-timeout 10s --health-retries 24';
/** Gli script che ci.yml lancia con bash (per gli hook gli infra/scripts/check-*.sh sono test). */
const CI_SCRIPTS = [
  'infra/scripts/check-ssh-options.sh',
  'infra/scripts/check-actionlint.sh',
  'infra/check-ports.sh',
  'infra/scripts/check-roles-no-createdb.sh',
  'infra/scripts/check-ci-s3.sh',
  'infra/scripts/check-ci-roles.sh',
  'infra/scripts/check-ci-test-int.sh',
  'infra/scripts/check-fresh-clone.sh',
];
const CI_SCRIPT_PATH = /^infra\/(check-ports\.sh|scripts\/check-[a-z0-9-]+\.sh)$/;
/** Gli script dei flussi di rilascio: in .github/scripts/, con nomi che non cominciano con check-. */
const RELEASE_SCRIPTS = [
  'release-images.sh',
  'mark-tested.sh',
  'verify-prod.sh',
  'main-tip.sh',
  'ssh-deploy.sh',
  'wait-health.sh',
];
const RELEASE_SCRIPT_PATH = /^\.github\/scripts\/(?!check-)[a-z0-9-]+\.sh$/;
const ENV_FILE_COPIES = [
  'cp .env.test.example .env.test',
  'cp .env.test.owner.example .env.test.owner',
  'cp .env.migrate.example .env.migrate',
];
const S3_UP = 'docker compose -f infra/compose.dev.yml up -d s3 s3-init';
const S3_WAIT = 'docker compose -f infra/compose.dev.yml wait s3-init';
const S3_CHECK = /^bash infra\/scripts\/check-ci-s3\.sh \.env\.test(\.example)?$/;
const PINNED_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/;
const VERSION_COMMENT = /^v\d+(\.\d+)*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
/** Un riferimento a un segreto o al token del flusso. */
const SECRET_REFERENCE = /\bsecrets\s*[.[]|\bgithub\s*\.\s*token\b/i;
/** Un comando ssh (o affine) scritto direttamente in un run: nei rilasci passa solo da ssh-deploy.sh. */
const DIRECT_SSH = /(^|[\s;&|(])(ssh|scp|sftp|ssh-keyscan)(\s|$)/;

// --- File del repository -----------------------------------------------------------------------------------------------

function repoPath(relative: string): string {
  return join(ROOT, relative);
}

function readRepoFile(relative: string): string {
  if (!existsSync(repoPath(relative))) throw new Error(`manca ${relative}`);
  return readFileSync(repoPath(relative), 'utf8');
}

/** Un file normale del repository (non una cartella né un file speciale). */
function isRegularFile(relative: string): boolean {
  return statSync(repoPath(relative), { throwIfNoEntry: false })?.isFile() === true;
}

// --- Lettore YAML (sottoinsieme) ---------------------------------------------------------------------------------------

type YamlNode = YamlScalar | YamlSeq | YamlMap | null;

interface YamlScalar {
  kind: 'scalar';
  text: string;
  /** Il commento in fondo alla stessa riga, senza «#»: la versione dei `uses:`. */
  comment: string | null;
  line: number;
}

interface YamlSeq {
  kind: 'seq';
  items: YamlNode[];
  line: number;
}

interface YamlEntry {
  key: string;
  value: YamlNode;
  line: number;
}

interface YamlMap {
  kind: 'map';
  entries: YamlEntry[];
  line: number;
}

/**
 * Una riga di struttura: una voce di sequenza (key null) o una chiave, con la sua colonna e il valore scritto sulla
 * stessa riga (undefined: nessuno, quindi un blocco più rientrato sotto oppure un valore vuoto). `- chiave: valore`
 * dà due righe di struttura: la voce, e la chiave alla sua colonna.
 */
interface StructLine {
  col: number;
  line: number;
  key: string | null;
  value: YamlNode | undefined;
}

const PLAIN_KEY = /^([A-Za-z0-9_][A-Za-z0-9_./-]*):(?= |$)/;
const SINGLE_QUOTED_KEY = /^'((?:[^']|'')*)':(?= |$)/;
const DOUBLE_QUOTED_KEY = /^"([^"\\]*)":(?= |$)/;
const DOUBLE_QUOTE_ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', n: '\n', t: '\t' };

/** `chiave:` all'inizio del testo, seguita da uno spazio o dalla fine: la chiave e il resto della riga. */
function splitKey(text: string): { key: string; rest: string } | null {
  const plain = PLAIN_KEY.exec(text);
  if (plain) return { key: plain[1] ?? '', rest: text.slice(plain[0].length) };
  const single = SINGLE_QUOTED_KEY.exec(text);
  if (single) return { key: (single[1] ?? '').replaceAll("''", "'"), rest: text.slice(single[0].length) };
  const double = DOUBLE_QUOTED_KEY.exec(text);
  if (double) return { key: double[1] ?? '', rest: text.slice(double[0].length) };
  return null;
}

function parseYaml(source: string, name: string): YamlNode {
  const err = (line: number, message: string): Error => new Error(`${name}:${line}: ${message}`);
  if (source.includes('\r')) {
    throw err(source.slice(0, source.indexOf('\r')).split('\n').length, 'ritorno carrello (CR): servono righe LF');
  }
  if (source.startsWith('\uFEFF')) throw err(1, 'BOM all’inizio del file');
  const raw = source.split('\n');
  const lines: StructLine[] = [];
  let next = 0;

  const readQuoted = (text: string, line: number): { value: string; rest: string } => {
    const quote = text.charAt(0);
    let value = '';
    for (let i = 1; i < text.length;) {
      const c = text.charAt(i);
      if (c === quote) {
        if (quote === "'" && text.charAt(i + 1) === "'") {
          value += "'";
          i += 2;
          continue;
        }
        return { value, rest: text.slice(i + 1) };
      }
      if (quote === '"' && c === '\\') {
        const escaped = DOUBLE_QUOTE_ESCAPES[text.charAt(i + 1)];
        if (escaped === undefined)
          throw err(line, `sequenza \\${text.charAt(i + 1)} fra virgolette: non letta dal test`);
        value += escaped;
        i += 2;
        continue;
      }
      value += c;
      i += 1;
    }
    throw err(line, 'apici non chiusi sulla stessa riga');
  };

  const trailingComment = (rest: string, line: number): string | null => {
    if (rest.trim() === '') return null;
    const match = /^ +#(.*)$/.exec(rest);
    if (match === null) throw err(line, `testo inatteso dopo il valore: ${rest.trim()}`);
    return (match[1] ?? '').trim();
  };

  const plainScalar = (text: string, line: number, inFlow: boolean): YamlScalar => {
    if (/^[&*!|>%@`'"[\]{},#]/.test(text)) {
      throw err(line, `valore che comincia con «${text.charAt(0)}»: non letto dal test (ancora, alias, tag, …)`);
    }
    if (/^[-?:]( |$)/.test(text)) throw err(line, `valore che comincia con «${text.charAt(0)} »: non letto dal test`);
    const hash = text.indexOf(' #');
    if (inFlow && hash !== -1) throw err(line, 'commento dentro una raccolta in linea');
    const value = (hash === -1 ? text : text.slice(0, hash)).trimEnd();
    if (/: |:$/.test(value)) throw err(line, `«: » in un valore senza apici: ${value}`);
    return { kind: 'scalar', text: value, comment: hash === -1 ? null : text.slice(hash + 2).trim(), line };
  };

  const flowCollection = (text: string, line: number): YamlSeq | YamlMap => {
    const close = text.startsWith('[') ? ']' : '}';
    const parts: string[] = [];
    let current = '';
    let end = -1;
    for (let i = 1; i < text.length && end === -1;) {
      const c = text.charAt(i);
      if (c === "'" || c === '"') {
        const length = text.length - i - readQuoted(text.slice(i), line).rest.length;
        current += text.slice(i, i + length);
        i += length;
      } else if (c === '[' || c === '{') {
        throw err(line, 'raccolta in linea dentro un’altra: non letta dal test');
      } else if (c === ']' || c === '}') {
        if (c !== close) throw err(line, `«${c}» non chiude la raccolta aperta con «${text.charAt(0)}»`);
        end = i;
      } else if (c === ',') {
        parts.push(current);
        current = '';
        i += 1;
      } else {
        current += c;
        i += 1;
      }
    }
    if (end === -1) throw err(line, 'raccolta in linea non chiusa sulla stessa riga');
    parts.push(current);
    trailingComment(text.slice(end + 1), line);
    const items = parts.length === 1 && (parts[0] ?? '').trim() === '' ? [] : parts.map((part) => part.trim());
    if (items.includes('')) throw err(line, 'voce vuota in una raccolta in linea');
    const scalar = (item: string): YamlScalar => {
      if (!item.startsWith("'") && !item.startsWith('"')) return plainScalar(item, line, true);
      const quoted = readQuoted(item, line);
      if (quoted.rest.trim() !== '') throw err(line, `testo dopo gli apici: ${quoted.rest.trim()}`);
      return { kind: 'scalar', text: quoted.value, comment: null, line };
    };
    if (close === ']') return { kind: 'seq', items: items.map(scalar), line };
    const map: YamlMap = { kind: 'map', entries: [], line };
    for (const item of items) {
      const split = splitKey(item);
      if (split === null || split.rest.trim() === '') throw err(line, `voce senza «chiave: valore»: ${item}`);
      if (map.entries.some((entry) => entry.key === split.key)) throw err(line, `chiave ripetuta: ${split.key}`);
      map.entries.push({ key: split.key, value: scalar(split.rest.trim()), line });
    }
    return map;
  };

  /** Un blocco `|` o `>`: le righe seguenti più rientrate di parentCol (la colonna della chiave o del trattino). */
  const blockScalar = (header: string, parentCol: number, line: number): YamlScalar => {
    const match = /^([|>])(-?)( +#.*)?$/.exec(header);
    if (match === null) throw err(line, `blocco «${header}»: il test legge solo |, |-, > e >-`);
    const body: string[] = [];
    let indent = -1;
    while (next < raw.length) {
      const text = raw[next] ?? '';
      if (text.trim() === '') {
        body.push('');
        next += 1;
        continue;
      }
      const spaces = text.length - text.replace(/^ +/, '').length;
      if (spaces <= parentCol) break;
      if (indent === -1) indent = spaces;
      if (spaces < indent) throw err(next + 1, 'riga del blocco meno rientrata della prima');
      body.push(text.slice(indent));
      next += 1;
    }
    if (indent === -1) throw err(line, 'blocco vuoto');
    while (body.at(-1) === '') body.pop();
    const ending = match[2] === '-' ? '' : '\n';
    if (match[1] === '|') return { kind: 'scalar', text: body.join('\n') + ending, comment: null, line };
    if (body.some((part) => part === '' || /^\s/.test(part))) {
      throw err(line, 'blocco > con righe vuote o più rientrate: non letto dal test');
    }
    return { kind: 'scalar', text: body.join(' ') + ending, comment: null, line };
  };

  /** Il valore scritto dopo `chiave:` o `- ` (undefined se la riga finisce lì, anche con un commento). */
  const inlineValue = (text: string, parentCol: number, line: number): YamlNode | undefined => {
    const value = text.trim();
    if (value === '' || value.startsWith('#')) return undefined;
    if (value.startsWith('|') || value.startsWith('>')) return blockScalar(value, parentCol, line);
    if (value.startsWith('[') || value.startsWith('{')) return flowCollection(value, line);
    if (value.startsWith("'") || value.startsWith('"')) {
      const quoted = readQuoted(value, line);
      return { kind: 'scalar', text: quoted.value, comment: trailingComment(quoted.rest, line), line };
    }
    return plainScalar(value, line, false);
  };

  while (next < raw.length) {
    const line = next + 1;
    const text = raw[next] ?? '';
    next += 1;
    if (text.includes('\t')) throw err(line, 'tabulazione fuori da un blocco | o >');
    const content = text.trimStart();
    if (content === '' || content.startsWith('#')) continue;
    const indent = text.length - content.length;
    if (indent === 0 && /^(---|\.\.\.)( |$)/.test(content)) throw err(line, 'separatore di documento');
    if (indent === 0 && content.startsWith('%')) throw err(line, 'direttiva');
    if (content === '-' || content.startsWith('- ')) {
      const item: StructLine = { col: indent, line, key: null, value: undefined };
      lines.push(item);
      const rest = content.slice(1).trimStart();
      if (rest === '' || rest.startsWith('#')) continue;
      if (rest === '-' || rest.startsWith('- ')) throw err(line, 'sequenza dentro una sequenza sulla stessa riga');
      const col = indent + content.length - rest.length;
      const split = splitKey(rest);
      if (split === null) item.value = inlineValue(rest, indent, line);
      else lines.push({ col, line, key: split.key, value: inlineValue(split.rest, col, line) });
      continue;
    }
    const split = splitKey(content);
    if (split === null) throw err(line, `riga che non è né una chiave né una voce di sequenza: ${content}`);
    lines.push({ col: indent, line, key: split.key, value: inlineValue(split.rest, indent, line) });
  }

  let position = 0;
  const childOf = (col: number, inline: YamlNode | undefined): YamlNode => {
    const following = lines[position];
    if (inline !== undefined) {
      if (following !== undefined && following.col > col) {
        throw err(following.line, 'rientro inatteso dopo un valore sulla stessa riga');
      }
      return inline;
    }
    return following !== undefined && following.col > col ? parseNode(following.col) : null;
  };
  const parseSeq = (col: number): YamlSeq => {
    const seq: YamlSeq = { kind: 'seq', items: [], line: lines[position]?.line ?? 0 };
    for (let item = lines[position]; item !== undefined && item.col >= col; item = lines[position]) {
      if (item.col > col) throw err(item.line, 'rientro inatteso');
      if (item.key !== null) throw err(item.line, 'chiave allo stesso rientro delle voci di una sequenza');
      position += 1;
      seq.items.push(childOf(col, item.value));
    }
    return seq;
  };
  const parseMap = (col: number): YamlMap => {
    const map: YamlMap = { kind: 'map', entries: [], line: lines[position]?.line ?? 0 };
    for (let entry = lines[position]; entry !== undefined && entry.col >= col; entry = lines[position]) {
      if (entry.col > col) throw err(entry.line, 'rientro inatteso');
      const key = entry.key;
      if (key === null) throw err(entry.line, 'voce di sequenza allo stesso rientro delle chiavi: va rientrata');
      if (map.entries.some((existing) => existing.key === key)) throw err(entry.line, `chiave ripetuta: ${key}`);
      position += 1;
      map.entries.push({ key, value: childOf(col, entry.value), line: entry.line });
    }
    return map;
  };
  const parseNode = (col: number): YamlSeq | YamlMap => (lines[position]?.key === null ? parseSeq(col) : parseMap(col));

  const first = lines[0];
  if (first === undefined) throw err(1, 'documento vuoto');
  if (first.col !== 0) throw err(first.line, 'la prima riga ha un rientro');
  const root = parseNode(0);
  const leftover = lines[position];
  if (leftover !== undefined) throw err(leftover.line, 'rientro che non corrisponde a nessun blocco aperto');
  return root;
}

// --- Accesso ai nodi ---------------------------------------------------------------------------------------------------

function describeNode(node: YamlNode | undefined): string {
  if (node === undefined) return 'niente';
  if (node === null) return 'un valore vuoto';
  if (node.kind === 'scalar') return `«${node.text}»`;
  return node.kind === 'seq' ? 'una sequenza' : 'un blocco di chiavi';
}

function asMap(node: YamlNode | undefined, where: string): YamlMap {
  if (node === undefined || node === null || node.kind !== 'map') {
    throw new Error(`${where}: atteso un blocco di chiavi, trovato ${describeNode(node)}`);
  }
  return node;
}

function asSeq(node: YamlNode | undefined, where: string): YamlSeq {
  if (node === undefined || node === null || node.kind !== 'seq') {
    throw new Error(`${where}: attesa una sequenza, trovato ${describeNode(node)}`);
  }
  return node;
}

function asText(node: YamlNode | undefined, where: string): string {
  if (node === undefined || node === null || node.kind !== 'scalar') {
    throw new Error(`${where}: atteso un valore, trovato ${describeNode(node)}`);
  }
  return node.text;
}

function scalarText(node: YamlNode | undefined): string | undefined {
  return node !== undefined && node !== null && node.kind === 'scalar' ? node.text : undefined;
}

/** Il valore di una chiave: undefined se la chiave manca, null se è vuota. */
function field(map: YamlMap, key: string): YamlNode | undefined {
  return map.entries.find((entry) => entry.key === key)?.value;
}

function keysOf(map: YamlMap): string[] {
  return map.entries.map((entry) => entry.key);
}

function optionalText(map: YamlMap, key: string, where: string): string | undefined {
  const node = field(map, key);
  return node === undefined ? undefined : asText(node, `${where}.${key}`);
}

/** Un blocco di chiavi con soli valori semplici (env, environment, with), come oggetto. */
function textMap(node: YamlNode | undefined, where: string): Record<string, string> {
  if (node === undefined) return {};
  return Object.fromEntries(asMap(node, where).entries.map((e) => [e.key, asText(e.value, `${where}.${e.key}`)]));
}

type Plain = string | null | Plain[] | { [key: string]: Plain };

/** Il nodo come valori JavaScript semplici, per i confronti (l'ordine delle chiavi non conta). */
function toPlain(node: YamlNode | undefined): Plain | undefined {
  if (node === undefined || node === null) return node === null ? null : undefined;
  if (node.kind === 'scalar') return node.text;
  if (node.kind === 'seq') return node.items.map((item) => toPlain(item) ?? null);
  return Object.fromEntries(node.entries.map((entry) => [entry.key, toPlain(entry.value) ?? null]));
}

interface Visit {
  path: (string | number)[];
  key?: string;
  scalar?: YamlScalar;
}

/** Ogni chiave e ogni valore del documento, con il percorso. */
function visitAll(node: YamlNode, path: (string | number)[] = [], out: Visit[] = []): Visit[] {
  if (node === null) return out;
  if (node.kind === 'scalar') out.push({ path, scalar: node });
  else if (node.kind === 'seq') node.items.forEach((item, index) => visitAll(item, [...path, index], out));
  else {
    for (const entry of node.entries) {
      out.push({ path: [...path, entry.key], key: entry.key });
      visitAll(entry.value, [...path, entry.key], out);
    }
  }
  return out;
}

const pathText = (path: (string | number)[]): string => path.join('.');

/** Le chiavi con quel nome, a ogni livello, con il percorso e il valore. */
function entriesNamed(map: YamlMap, key: string): { path: string; value: YamlNode }[] {
  const found: { path: string; value: YamlNode }[] = [];
  const walk = (node: YamlNode, path: (string | number)[]): void => {
    if (node === null || node.kind === 'scalar') return;
    if (node.kind === 'seq') node.items.forEach((item, index) => walk(item, [...path, index]));
    else {
      for (const entry of node.entries) {
        if (entry.key === key) found.push({ path: pathText([...path, entry.key]), value: entry.value });
        walk(entry.value, [...path, entry.key]);
      }
    }
  };
  walk(map, []);
  return found;
}

// --- Flussi --------------------------------------------------------------------------------------------------------------

interface Workflow {
  path: string;
  text: string;
  doc: YamlMap;
}

function parseYamlMap(source: string, name: string): YamlMap {
  return asMap(parseYaml(source, name), name);
}

function readWorkflow(file: string): Workflow {
  const path = `${WORKFLOWS_DIR}/${file}`;
  const text = readRepoFile(path);
  return { path, text, doc: parseYamlMap(text, path) };
}

function jobsOf(workflow: Workflow): YamlMap {
  return asMap(field(workflow.doc, 'jobs'), `${workflow.path}: jobs`);
}

function jobOf(workflow: Workflow, name: string): YamlMap {
  return asMap(field(jobsOf(workflow), name), `${workflow.path}: jobs.${name}`);
}

function stepsOf(workflow: Workflow, job: string): YamlMap[] {
  const where = `${workflow.path}: jobs.${job}.steps`;
  return asSeq(field(jobOf(workflow, job), 'steps'), where).items.map((step, index) =>
    asMap(step, `${where}.${index}`),
  );
}

/** I passi di tutti i job che ne hanno. */
function allSteps(workflow: Workflow): YamlMap[] {
  return keysOf(jobsOf(workflow)).flatMap((job) =>
    field(jobOf(workflow, job), 'steps') === undefined ? [] : stepsOf(workflow, job),
  );
}

function stepAt(steps: YamlMap[], index: number): YamlMap {
  const step = steps[index];
  if (step === undefined) throw new Error(`nessun passo ${index}`);
  return step;
}

/** Le righe di comando di un run, senza righe vuote né commenti. */
function runLines(step: YamlMap): string[] {
  return (scalarText(field(step, 'run')) ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** L'azione di un passo `uses:`, senza la versione (`actions/checkout`). */
function actionOf(step: YamlMap): string | undefined {
  return scalarText(field(step, 'uses'))?.split('@')[0];
}

/** Le azioni usate dal flusso, una volta ciascuna. */
function actionsOf(workflow: Workflow): string[] {
  return [
    ...new Set(entriesNamed(workflow.doc, 'uses').map(({ value }) => (scalarText(value) ?? '').split('@')[0] ?? '')),
  ].sort();
}

/** Ciò che segue `bash` in un run: lo script lanciato (un'opzione come -x resta e non passa i controlli). */
function bashScripts(step: YamlMap): string[] {
  return [...(scalarText(field(step, 'run')) ?? '').matchAll(/(?:^|[\s;&|(])bash\s+([^\s;&|)]+)/g)].map(
    (match) => match[1] ?? '',
  );
}

function stepIndex(steps: YamlMap[], description: string, matches: (step: YamlMap) => boolean): number {
  const found = steps.flatMap((step, index) => (matches(step) ? [index] : []));
  expect(found, `un solo passo: ${description}`).toHaveLength(1);
  return found[0] ?? -1;
}

const runsExactly =
  (command: string) =>
  (step: YamlMap): boolean => {
    const lines = runLines(step);
    return lines.length === 1 && lines[0] === command;
  };

/** `${{ … }}` con gli spazi interni ridotti a uno, per confrontare i valori di env. */
function normalizeExpression(text: string): string {
  return text.trim().replace(/\$\{\{([\s\S]*?)\}\}/g, (_match, inner: string) => {
    return `\${{ ${inner.trim().replace(/\s+/g, ' ')} }}`;
  });
}

function envOf(map: YamlMap, where: string): Record<string, string> {
  return textMap(field(map, 'env'), `${where}.env`);
}

/** L'env di un passo con le espressioni normalizzate. */
function envExpressions(step: YamlMap, where: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(envOf(step, where)).map(([key, value]) => [key, normalizeExpression(value)]),
  );
}

/** Gli eventi di `on:`, nelle tre forme (testo, sequenza, blocco), con la loro configurazione (null se manca). */
function eventsOf(workflow: Workflow): Map<string, YamlNode> {
  const on = field(workflow.doc, 'on');
  if (on === undefined || on === null) throw new Error(`${workflow.path}: manca on`);
  if (on.kind === 'scalar') return new Map([[on.text, null]]);
  if (on.kind === 'seq') return new Map(on.items.map((item) => [asText(item, `${workflow.path}: on`), null]));
  return new Map(on.entries.map((entry) => [entry.key, entry.value]));
}

function needsOf(job: YamlMap, where: string): string[] {
  const node = field(job, 'needs');
  if (node === undefined) return [];
  const text = scalarText(node);
  if (text !== undefined) return [text];
  return asSeq(node, `${where}.needs`).items.map((item) => asText(item, `${where}.needs`));
}

/** Il nome dell'ambiente di un job (`environment: x` oppure `environment: { name: x }`), ancora da calcolare. */
function environmentOf(job: YamlMap, where: string): string | undefined {
  const node = field(job, 'environment');
  if (node === undefined) return undefined;
  if (node !== null && node.kind === 'map') return asText(field(node, 'name'), `${where}.environment.name`);
  return asText(node, `${where}.environment`);
}

/** L'accesso a GHCR: un `docker login ghcr.io` nel run. */
function isGhcrLogin(step: YamlMap): boolean {
  return runLines(step).some((line) => /\bdocker login\b/.test(line) && line.includes('ghcr.io'));
}

/** 00 §4.2: il token arriva da env: e passa sullo standard input, mai negli argomenti. */
function expectGhcrLogin(step: YamlMap, where: string): void {
  const logins = runLines(step).filter((line) => /\bdocker login\b/.test(line));
  expect(logins, `${where}: un solo docker login`).toHaveLength(1);
  const login = logins[0] ?? '';
  expect(login, `${where}: docker login verso ghcr.io`).toMatch(/\bdocker login ghcr\.io\b/);
  expect(login, `${where}: il token sullo standard input`).toMatch(/ --password-stdin\b/);
  expect(login, `${where}: mai la password negli argomenti`).not.toMatch(/ (-p|--password)( |=|$)/);
  const tokens = Object.values(envExpressions(step, where)).filter(
    (value) => value === '${{ secrets.GITHUB_TOKEN }}' || value === '${{ github.token }}',
  );
  expect(tokens, `${where}: il GITHUB_TOKEN arriva da env:`).toHaveLength(1);
}

/** I nomi dei segreti usati dal flusso. */
function secretNames(workflow: Workflow): string[] {
  const names = new Set<string>();
  for (const { scalar } of visitAll(workflow.doc)) {
    for (const match of (scalar?.text ?? '').matchAll(
      /\bsecrets(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*'([^']+)'\s*\])/gi,
    )) {
      names.add(match[1] ?? match[2] ?? '');
    }
  }
  return [...names].sort();
}

/** Tutti i valori del documento (non i commenti). */
function scalarTexts(workflow: Workflow): string[] {
  return visitAll(workflow.doc).flatMap(({ scalar }) => (scalar === undefined ? [] : [scalar.text]));
}

/** I punti in cui compare ROLES_ALLOW_CREATEDB, come chiave o dentro un valore. */
function rolesAllowCreatedbPaths(workflow: Workflow): string[] {
  return visitAll(workflow.doc)
    .filter((visit) => (visit.key ?? visit.scalar?.text ?? '').includes('ROLES_ALLOW_CREATEDB'))
    .map((visit) => pathText(visit.path));
}

// --- Espressioni ${{ }} e simulazione dei passi -----------------------------------------------------------------------

type ExprValue = string | number | boolean | null | { readonly [key: string]: ExprValue };

type Expr =
  | { type: 'literal'; value: ExprValue }
  | { type: 'context'; name: string }
  | { type: 'member'; object: Expr; property: Expr }
  | { type: 'not'; operand: Expr }
  | { type: 'binary'; operator: '==' | '!=' | '&&' | '||'; left: Expr; right: Expr }
  | { type: 'call'; name: string; args: Expr[] };

interface ExprToken {
  kind: 'string' | 'number' | 'name' | 'operator';
  text: string;
}

const STATUS_FUNCTIONS = ['success', 'failure', 'cancelled', 'always'];
const OTHER_FUNCTIONS = ['contains', 'startswith', 'endswith', 'format'];

function tokenizeExpression(source: string): ExprToken[] {
  const tokens: ExprToken[] = [];
  for (let i = 0; i < source.length;) {
    const rest = source.slice(i);
    const space = /^\s+/.exec(rest);
    if (space) {
      i += space[0].length;
      continue;
    }
    if (rest.startsWith("'")) {
      let text = '';
      let j = 1;
      for (;;) {
        if (j >= rest.length) throw new Error(`stringa non chiusa nell’espressione «${source}»`);
        if (rest.charAt(j) === "'" && rest.charAt(j + 1) === "'") {
          text += "'";
          j += 2;
        } else if (rest.charAt(j) === "'") break;
        else {
          text += rest.charAt(j);
          j += 1;
        }
      }
      tokens.push({ kind: 'string', text });
      i += j + 1;
      continue;
    }
    const match =
      /^(==|!=|&&|\|\||[!().,[\]])/.exec(rest) ?? /^-?\d+(\.\d+)?(?![\w.])/.exec(rest) ?? /^[A-Za-z_][\w-]*/.exec(rest);
    if (match === null) {
      throw new Error(
        `«${rest.charAt(0)}» nell’espressione «${source}»: il test legge solo ==, !=, &&, ||, !, ( ) e .`,
      );
    }
    const text = match[0];
    const kind = /^[A-Za-z_]/.test(text) ? 'name' : /^-?\d/.test(text) ? 'number' : 'operator';
    tokens.push({ kind, text });
    i += text.length;
  }
  return tokens;
}

function parseExpression(source: string): Expr {
  const tokens = tokenizeExpression(source);
  let k = 0;
  const fail = (message: string): Error => new Error(`${message} nell’espressione «${source}»`);
  const operatorAt = (text: string): boolean => tokens[k]?.kind === 'operator' && tokens[k]?.text === text;
  const take = (text: string): void => {
    if (!operatorAt(text)) throw fail(`atteso «${text}»`);
    k += 1;
  };
  const parsePrimary = (): Expr => {
    const token = tokens[k];
    if (token === undefined) throw fail('fine inattesa');
    k += 1;
    if (token.kind === 'string') return { type: 'literal', value: token.text };
    if (token.kind === 'number') return { type: 'literal', value: Number(token.text) };
    if (token.kind === 'operator') {
      if (token.text !== '(') throw fail(`«${token.text}» inatteso`);
      const inner = parseOr();
      take(')');
      return inner;
    }
    const name = token.text.toLowerCase();
    if (name === 'true' || name === 'false') return { type: 'literal', value: name === 'true' };
    if (name === 'null') return { type: 'literal', value: null };
    if (!operatorAt('(')) return { type: 'context', name };
    if (!STATUS_FUNCTIONS.includes(name) && !OTHER_FUNCTIONS.includes(name)) {
      throw fail(`funzione ${token.text} non letta dal test`);
    }
    k += 1;
    const args: Expr[] = [];
    if (!operatorAt(')')) {
      args.push(parseOr());
      while (operatorAt(',')) {
        k += 1;
        args.push(parseOr());
      }
    }
    take(')');
    return { type: 'call', name, args };
  };
  const parsePostfix = (): Expr => {
    let expr = parsePrimary();
    for (;;) {
      if (operatorAt('.')) {
        k += 1;
        const token = tokens[k];
        if (token?.kind !== 'name') throw fail('atteso un nome dopo «.»');
        k += 1;
        expr = { type: 'member', object: expr, property: { type: 'literal', value: token.text } };
      } else if (operatorAt('[')) {
        k += 1;
        const property = parseOr();
        take(']');
        expr = { type: 'member', object: expr, property };
      } else return expr;
    }
  };
  const parseUnary = (): Expr => {
    if (!operatorAt('!')) return parsePostfix();
    k += 1;
    return { type: 'not', operand: parseUnary() };
  };
  const parseEquality = (): Expr => {
    let left = parseUnary();
    while (operatorAt('==') || operatorAt('!=')) {
      const operator = operatorAt('==') ? '==' : '!=';
      k += 1;
      left = { type: 'binary', operator, left, right: parseUnary() };
    }
    return left;
  };
  const parseAnd = (): Expr => {
    let left = parseEquality();
    while (operatorAt('&&')) {
      k += 1;
      left = { type: 'binary', operator: '&&', left, right: parseEquality() };
    }
    return left;
  };
  function parseOr(): Expr {
    let left = parseAnd();
    while (operatorAt('||')) {
      k += 1;
      left = { type: 'binary', operator: '||', left, right: parseAnd() };
    }
    return left;
  }
  const expr = parseOr();
  if (k !== tokens.length) throw fail(`«${tokens[k]?.text ?? ''}» inatteso`);
  return expr;
}

interface ExprScope {
  contexts: Record<string, ExprValue>;
  /** Lo stato del job per success(), failure() e cancelled(): solo negli if. */
  status?: { success: boolean; failure: boolean; cancelled: boolean };
}

function truthy(value: ExprValue): boolean {
  if (value === null) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  if (typeof value === 'string') return value !== '';
  return true;
}

function toNumber(value: ExprValue): number {
  if (value === null) return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return 0;
    return /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  }
  return Number.NaN;
}

/** `==` di GitHub: testi senza maiuscole; tipi diversi convertiti in numeri. */
function looseEquals(left: ExprValue, right: ExprValue): boolean {
  if (typeof left === 'string' && typeof right === 'string') return left.toLowerCase() === right.toLowerCase();
  if (left === null && right === null) return true;
  const isObject = (value: ExprValue): boolean => value !== null && typeof value === 'object';
  if (isObject(left) || isObject(right)) return left === right;
  if (typeof left === typeof right) return left === right;
  return toNumber(left) === toNumber(right);
}

function toText(value: ExprValue): string {
  if (value === null) return '';
  if (typeof value === 'object') throw new Error('un oggetto dove serve un testo');
  return String(value);
}

function evaluate(expr: Expr, scope: ExprScope): ExprValue {
  switch (expr.type) {
    case 'literal':
      return expr.value;
    case 'context': {
      const value = scope.contexts[expr.name];
      if (value === undefined) throw new Error(`contesto ${expr.name} non previsto dalla prova`);
      return value;
    }
    case 'member': {
      const object = evaluate(expr.object, scope);
      const property = toText(evaluate(expr.property, scope)).toLowerCase();
      if (object === null || typeof object !== 'object') return null;
      const key = Object.keys(object).find((candidate) => candidate.toLowerCase() === property);
      return key === undefined ? null : (object[key] ?? null);
    }
    case 'not':
      return !truthy(evaluate(expr.operand, scope));
    case 'binary': {
      const left = evaluate(expr.left, scope);
      if (expr.operator === '&&') return truthy(left) ? evaluate(expr.right, scope) : left;
      if (expr.operator === '||') return truthy(left) ? left : evaluate(expr.right, scope);
      const equal = looseEquals(left, evaluate(expr.right, scope));
      return expr.operator === '==' ? equal : !equal;
    }
    case 'call': {
      const args = expr.args.map((arg) => evaluate(arg, scope));
      if (STATUS_FUNCTIONS.includes(expr.name)) {
        if (scope.status === undefined) throw new Error(`${expr.name}() fuori da un if`);
        if (args.length !== 0) throw new Error(`${expr.name}() senza argomenti`);
        if (expr.name === 'always') return true;
        if (expr.name === 'success') return scope.status.success;
        return expr.name === 'failure' ? scope.status.failure : scope.status.cancelled;
      }
      if (expr.name === 'format') {
        const [format, ...values] = args;
        return toText(format ?? null).replace(/\{\{|\}\}|\{(\d+)\}/g, (all: string, index?: string) => {
          if (index === undefined) return all.charAt(0);
          const value = values[Number(index)];
          if (value === undefined) throw new Error(`format() senza l’argomento ${index}`);
          return toText(value);
        });
      }
      if (args.length !== 2) throw new Error(`${expr.name}() vuole due argomenti`);
      const [text, part] = args.map((arg) => toText(arg).toLowerCase());
      if (expr.name === 'contains') return (text ?? '').includes(part ?? '');
      if (expr.name === 'startswith') return (text ?? '').startsWith(part ?? '');
      return (text ?? '').endsWith(part ?? '');
    }
  }
}

function usesStatusFunction(expr: Expr): boolean {
  switch (expr.type) {
    case 'call':
      return STATUS_FUNCTIONS.includes(expr.name) || expr.args.some(usesStatusFunction);
    case 'member':
      return usesStatusFunction(expr.object) || usesStatusFunction(expr.property);
    case 'not':
      return usesStatusFunction(expr.operand);
    case 'binary':
      return usesStatusFunction(expr.left) || usesStatusFunction(expr.right);
    default:
      return false;
  }
}

const SUCCESS_CALL: Expr = { type: 'call', name: 'success', args: [] };

/** La condizione di un if come la legge GitHub: `${{ }}` facoltativo, success() implicito senza funzioni di stato. */
function conditionOf(text: string | undefined): Expr {
  if (text === undefined) return SUCCESS_CALL;
  const trimmed = text.trim();
  const source = trimmed.startsWith('${{') && trimmed.endsWith('}}') ? trimmed.slice(3, -2) : trimmed;
  if (source.includes('${{') || source.includes('}}')) throw new Error(`if con \${{ }} solo in parte: ${text}`);
  const expr = parseExpression(source);
  return usesStatusFunction(expr) ? expr : { type: 'binary', operator: '&&', left: SUCCESS_CALL, right: expr };
}

/** Un valore con `${{ … }}` dentro (gruppo di concorrenza, ambiente), calcolato. */
function interpolate(text: string, contexts: Record<string, ExprValue>): string {
  let result = '';
  let rest = text;
  for (let start = rest.indexOf('${{'); start !== -1; start = rest.indexOf('${{')) {
    result += rest.slice(0, start);
    let end = -1;
    let inString = false;
    for (let i = start + 3; i < rest.length && end === -1; i += 1) {
      if (rest.charAt(i) === "'") inString = !inString;
      else if (!inString && rest.startsWith('}}', i)) end = i;
    }
    if (end === -1) throw new Error(`\${{ senza }} in «${text}»`);
    result += toText(evaluate(parseExpression(rest.slice(start + 3, end)), { contexts }));
    rest = rest.slice(end + 2);
  }
  return result + rest;
}

type Outcome = 'success' | 'failure' | 'skipped';

interface Scenario {
  github?: Record<string, ExprValue>;
  vars?: Record<string, ExprValue>;
  /** Gli indici dei passi che falliscono quando girano. */
  fail?: number[];
  /** Il giro viene annullato dopo questo passo. */
  cancelAfter?: number;
  /** Le uscite dei passi che riescono, per id. */
  outputs?: Record<string, Record<string, string>>;
}

/** Quali passi girano e come finiscono, con le condizioni `if:` valutate come su GitHub. */
function simulateSteps(steps: YamlMap[], scenario: Scenario = {}): Outcome[] {
  const outcomes: Outcome[] = [];
  const stepsContext: Record<string, ExprValue> = {};
  steps.forEach((step, index) => {
    const failed = outcomes.includes('failure');
    const cancelled = scenario.cancelAfter !== undefined && index > scenario.cancelAfter;
    const condition = conditionOf(optionalText(step, 'if', `passo ${index}`));
    const runs = truthy(
      evaluate(condition, {
        contexts: { github: scenario.github ?? {}, vars: scenario.vars ?? {}, steps: stepsContext },
        status: { success: !failed && !cancelled, failure: failed && !cancelled, cancelled },
      }),
    );
    const outcome: Outcome = !runs ? 'skipped' : (scenario.fail ?? []).includes(index) ? 'failure' : 'success';
    outcomes.push(outcome);
    const id = optionalText(step, 'id', `passo ${index}`);
    if (id !== undefined) {
      const outputs = outcome === 'success' ? (scenario.outputs?.[id] ?? {}) : {};
      stepsContext[id] = { outcome, conclusion: outcome, outputs };
    }
  });
  return outcomes;
}

/** Se un job parte, dati i risultati dei job di needs: con il suo if, o con success() se non ne ha. */
function jobRuns(
  job: YamlMap,
  where: string,
  needs: Record<string, Outcome>,
  contexts: { github: Record<string, ExprValue>; vars: Record<string, ExprValue> },
): boolean {
  const results = needsOf(job, where).map((name) => {
    const result = needs[name];
    if (result === undefined) throw new Error(`${where}: la prova non dà il risultato di ${name}`);
    return [name, result] as const;
  });
  const condition = conditionOf(optionalText(job, 'if', where));
  return truthy(
    evaluate(condition, {
      contexts: { ...contexts, needs: Object.fromEntries(results.map(([name, result]) => [name, { result }])) },
      status: {
        success: results.every(([, result]) => result === 'success'),
        failure: results.some(([, result]) => result === 'failure'),
        cancelled: false,
      },
    }),
  );
}

/** Gli esiti dei passi scelti, per nome: per messaggi di errore leggibili. */
function named<K extends string>(outcomes: Outcome[], at: Record<K, number>): Record<K, Outcome | undefined> {
  return Object.fromEntries(Object.entries<number>(at).map(([name, index]) => [name, outcomes[index]])) as Record<
    K,
    Outcome | undefined
  >;
}

// --- infra/README.md e infra/postgres/Dockerfile ------------------------------------------------------------------------

/**
 * Gli indirizzi dei due server, dalla tabella della sezione «Accessi e server (FON-T07a)» con le colonne «Server di
 * test» e «Server di produzione», riga «Indirizzo».
 */
function serverAddresses(): { test: string; prod: string } {
  const lines = readRepoFile('infra/README.md').split('\n');
  const start = lines.indexOf('## Accessi e server (FON-T07a)');
  expect(start, 'sezione «## Accessi e server (FON-T07a)» in infra/README.md').toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  const cells = (row: string): string[] =>
    row
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
  const tables: string[][] = [];
  let open = false;
  for (const line of lines.slice(start + 1, end === -1 ? undefined : end)) {
    if (line.startsWith('|') && open) tables.at(-1)?.push(line);
    else if (line.startsWith('|')) tables.push([line]);
    open = line.startsWith('|');
  }
  const servers = tables.filter((table) => {
    const columns = cells(table[0] ?? '');
    return columns.includes('Server di test') && columns.includes('Server di produzione');
  });
  expect(servers, 'una tabella con le colonne «Server di test» e «Server di produzione»').toHaveLength(1);
  const table = servers[0] ?? [];
  const header = cells(table[0] ?? '');
  const rows = table
    .slice(2)
    .map(cells)
    .filter((row) => row[0] === 'Indirizzo');
  expect(rows, 'una riga «Indirizzo» nella tabella').toHaveLength(1);
  const pick = (column: string): string => {
    const index = header.indexOf(column);
    expect(index, `colonna «${column}»`).toBeGreaterThan(0);
    return (rows[0]?.[index] ?? '').replace(/^`|`$/g, '');
  };
  return { test: pick('Server di test'), prod: pick('Server di produzione') };
}

/** L'immagine del FROM di infra/postgres/Dockerfile (una sola fase). */
function postgresFrom(): string {
  const froms = readRepoFile('infra/postgres/Dockerfile')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^FROM\s/i.test(line));
  expect(froms, 'un solo FROM in infra/postgres/Dockerfile').toHaveLength(1);
  const match = /^FROM\s+(\S+)$/i.exec(froms[0] ?? '');
  expect(match, froms[0]).not.toBeNull();
  return match?.[1] ?? '';
}

// --- ci.yml: i passi del job controlli ------------------------------------------------------------------------------

type CiStep =
  | 'sshOptions'
  | 'install'
  | 'lint'
  | 'typecheck'
  | 'unit'
  | 'ports'
  | 'noCreatedb'
  | 'actionlint'
  | 'envFiles'
  | 's3'
  | 'roles'
  | 'migrate'
  | 'integration';

/** I passi di controlli, ciascuno cercato per il suo comando (o per il nome, «Installazione»). */
function controlliSteps(): { steps: YamlMap[]; at: Record<CiStep, number> } {
  const steps = stepsOf(readWorkflow('ci.yml'), 'controlli');
  const one = (description: string, matches: (step: YamlMap) => boolean): number =>
    stepIndex(steps, `jobs.controlli: ${description}`, matches);
  const at: Record<CiStep, number> = {
    sshOptions: one('check-ssh-options.sh', runsExactly('bash infra/scripts/check-ssh-options.sh')),
    install: one('«Installazione»', (step) => scalarText(field(step, 'name')) === 'Installazione'),
    lint: one('pnpm lint', runsExactly('pnpm lint')),
    typecheck: one('pnpm typecheck', runsExactly('pnpm typecheck')),
    unit: one('pnpm test', runsExactly('pnpm test')),
    ports: one('infra/check-ports.sh', runsExactly('bash infra/check-ports.sh')),
    noCreatedb: one('check-roles-no-createdb.sh', runsExactly('bash infra/scripts/check-roles-no-createdb.sh')),
    actionlint: one('check-actionlint.sh', runsExactly('bash infra/scripts/check-actionlint.sh')),
    envFiles: one('le copie dei file di ambiente', (step) => ENV_FILE_COPIES.some((c) => runLines(step).includes(c))),
    s3: one('l’emulatore S3', (step) => runLines(step).includes(S3_UP)),
    roles: one('check-ci-roles.sh', runsExactly('bash infra/scripts/check-ci-roles.sh')),
    migrate: one('pnpm db:migrate', runsExactly('pnpm db:migrate')),
    integration: one('check-ci-test-int.sh', runsExactly('bash infra/scripts/check-ci-test-int.sh')),
  };
  return { steps, at };
}

/** I passi che non hanno bisogno di nessun altro passo dopo l'installazione: non si saltano a vicenda. */
const INDEPENDENT_STEPS: { step: CiStep; label: string }[] = [
  { step: 'lint', label: 'Lint' },
  { step: 'typecheck', label: 'Typecheck' },
  { step: 'unit', label: 'Test unitari' },
  { step: 'ports', label: 'infra/check-ports.sh' },
  { step: 'noCreatedb', label: 'check-roles-no-createdb.sh' },
  { step: 'actionlint', label: 'actionlint' },
];
const INDEPENDENT = INDEPENDENT_STEPS.map(({ step }) => step);

/** I passi da cui altri dipendono: chi deve saltare quando falliscono, e chi deve girare lo stesso. */
const DEPENDENCY_STEPS: { step: CiStep; label: string; skipped: CiStep[]; running: CiStep[] }[] = [
  { step: 'envFiles', label: 'dei file di ambiente', skipped: ['migrate', 'integration'], running: INDEPENDENT },
  { step: 's3', label: 'dell’emulatore S3', skipped: ['integration'], running: [...INDEPENDENT, 'roles', 'migrate'] },
  { step: 'roles', label: 'dei ruoli', skipped: ['migrate', 'integration'], running: [...INDEPENDENT, 's3'] },
  { step: 'migrate', label: 'delle migrazioni', skipped: ['integration'], running: [...INDEPENDENT, 's3', 'roles'] },
];

// --- deploy-test.yml: i passi del job rilascio-test ---------------------------------------------------------------------

const ON_MAIN = { ref: 'refs/heads/main', event_name: 'push', sha: SOME_SHA, run_id: '1001' };
const ON_BRANCH = { ref: 'refs/heads/prova-flusso', event_name: 'workflow_dispatch', sha: SOME_SHA, run_id: '1002' };
const ON_TAG = { ref: 'refs/tags/v1.0.0', event_name: 'push', sha: SOME_SHA, run_id: '1003' };

type ReleaseTestStep = 'checkout' | 'tip' | 'ssh' | 'health' | 'login' | 'mark';

function releaseTestSteps(workflow: Workflow): { steps: YamlMap[]; at: Record<ReleaseTestStep, number> } {
  const steps = stepsOf(workflow, 'rilascio-test');
  const { test } = serverAddresses();
  const one = (description: string, matches: (step: YamlMap) => boolean): number =>
    stepIndex(steps, `jobs.rilascio-test: ${description}`, matches);
  const at: Record<ReleaseTestStep, number> = {
    checkout: one('actions/checkout', (step) => actionOf(step) === 'actions/checkout'),
    tip: one('main-tip.sh', runsExactly('bash .github/scripts/main-tip.sh')),
    ssh: one(`ssh-deploy.sh ${test}`, runsExactly(`bash .github/scripts/ssh-deploy.sh ${test}`)),
    health: one('wait-health.sh', runsExactly(`bash .github/scripts/wait-health.sh https://${TEST_DOMAIN}/api/health`)),
    login: one('accesso a GHCR', isGhcrLogin),
    mark: one('mark-tested.sh', runsExactly('bash .github/scripts/mark-tested.sh')),
  };
  return { steps, at };
}

// --- Elenco dei flussi -------------------------------------------------------------------------------------------------

const KNOWN_WORKFLOWS = ['ci.yml', 'deploy-test.yml', 'deploy-prod.yml'];
/** I tre flussi, più ogni altro file che sta in .github/workflows/: le regole comuni valgono per tutti. */
const WORKFLOW_FILES = [
  ...new Set([
    ...KNOWN_WORKFLOWS,
    ...(existsSync(repoPath(WORKFLOWS_DIR)) ? readdirSync(repoPath(WORKFLOWS_DIR)) : []).filter((file) =>
      /\.ya?ml$/.test(file),
    ),
  ]),
];
const REQUIREMENT_OF_WORKFLOW: Record<string, string> = {
  'ci.yml': 'FON-005',
  'deploy-test.yml': 'FON-006',
  'deploy-prod.yml': 'FON-007',
};

// --- Test --------------------------------------------------------------------------------------------------------------

describe('flussi di GitHub Actions (.github/workflows/)', SUITE_OPTIONS, () => {
  describe('lettore YAML e interprete delle espressioni del test', () => {
    it('FON-005: il lettore YAML legge il sottoinsieme dei flussi (blocchi, sequenze, apici, |, >-, raccolte in linea, commenti)', () => {
      const sample = [
        '# commento',
        'on:',
        '  push:',
        "    branches: [main, 'v*'] # fine riga",
        'permissions: { contents: read, packages: write }',
        'jobs:',
        '  uno:',
        '    steps:',
        '      - uses: o/r@0123456789abcdef0123456789abcdef01234567 # v1.2.3',
        '        with:',
        "          x: 'a # b'",
        '          y: "c\\"d"',
        '      - run: |',
        '          echo "${HOME}" # resta nel testo',
        '',
        '          echo due',
        "        if: ${{ !cancelled() && steps.a-b.outcome == 'success' }}",
        '      - options: >-',
        '          --uno "a b"',
        '          --due',
        '      -',
        'vuoto:',
        '',
      ].join('\n');
      const doc = parseYamlMap(sample, 'prova.yml');
      expect(toPlain(doc)).toEqual({
        on: { push: { branches: ['main', 'v*'] } },
        permissions: { contents: 'read', packages: 'write' },
        jobs: {
          uno: {
            steps: [
              { uses: 'o/r@0123456789abcdef0123456789abcdef01234567', with: { x: 'a # b', y: 'c"d' } },
              {
                run: 'echo "${HOME}" # resta nel testo\n\necho due\n',
                if: "${{ !cancelled() && steps.a-b.outcome == 'success' }}",
              },
              { options: '--uno "a b" --due' },
              null,
            ],
          },
        },
        vuoto: null,
      });
      expect(
        entriesNamed(doc, 'uses').map(({ value }) => value !== null && value.kind === 'scalar' && value.comment),
      ).toEqual(['v1.2.3']);
    });

    it.each<[string, string]>([
      ['un’ancora', 'a: &x 1'],
      ['un alias', 'a: *x'],
      ['un tag', 'a: !!str 1'],
      ['un separatore di documento', '---\na: 1'],
      ['una sequenza allo stesso rientro della sua chiave', 'a:\n- b'],
      ['un rientro dopo un valore sulla stessa riga', 'a: b\n  c: d'],
      ['una chiave ripetuta', 'a: 1\na: 2'],
      ['una raccolta in linea dentro un’altra', 'a: [b, [c]]'],
      ['una raccolta in linea su più righe', 'a: [b,\n  c]'],
      ['apici non chiusi', "a: 'b"],
      ['«: » in un valore senza apici', 'a: b: c'],
      ['un valore senza apici su più righe', 'a:\n  b\n  c'],
      ['un blocco |+', 'a: |+\n  x'],
      ['una tabulazione', 'a:\n\tb: 1'],
      ['un rientro che non corrisponde a nessun blocco', 'a:\n    b: 1\n  c: 2'],
      ['una chiave complessa', '? a\n: b'],
      ['un ritorno carrello', 'a: 1\r\n'],
      ['un documento che non è un blocco di chiavi', '- a'],
    ])('FON-005: il lettore YAML del test rifiuta %s', (_label, text) => {
      expect(() => parseYamlMap(text, 'prova.yml')).toThrow(/prova\.yml/);
    });

    it('FON-005: le espressioni seguono GitHub: testi senza maiuscole, && e || che restituiscono un operando, success() implicito negli if', () => {
      const contexts = { github: { ref: 'refs/heads/main', run_id: '7' }, vars: {} };
      expect(interpolate("${{ github.ref == 'REFS/heads/main' && 'test' || 'test-rami' }}", contexts)).toBe('test');
      expect(
        interpolate("g-${{ vars.X == '1' && format('fermo-{0}', github.run_id) || 'deploy-test' }}", contexts),
      ).toBe('g-deploy-test');
      expect(interpolate("${{ format('fermo-{0}', github.run_id) }}", contexts)).toBe('fermo-7');
      expect(() => parseExpression('a < b')).toThrow();
      expect(() => parseExpression("fromJSON('x')")).toThrow();
      expect(() => interpolate('${{ secrets.X }}', contexts)).toThrow();
      const steps = asSeq(
        field(
          parseYamlMap(
            [
              's:',
              '  - run: a',
              "  - if: github.ref == 'refs/heads/main'",
              '    run: b',
              '  - if: ${{ !cancelled() }}',
              '    run: c',
            ].join('\n'),
            'prova.yml',
          ),
          's',
        ),
        's',
      ).items.map((step) => asMap(step, 's'));
      expect(simulateSteps(steps, { github: contexts.github, fail: [0] })).toEqual(['failure', 'skipped', 'success']);
      expect(simulateSteps(steps, { github: contexts.github, cancelAfter: 0 })).toEqual([
        'success',
        'skipped',
        'skipped',
      ]);
    });

    it('FON-006: con l’interprete del test, le espressioni scritte nelle note del piano (fermo, ambiente, gruppo) danno i valori attesi', () => {
      const hold = parseYamlMap("if: ${{ github.event_name != 'push' || vars.TEST_DEPLOY_HOLD != '1' }}", 'prova.yml');
      const environment = "${{ github.ref == 'refs/heads/main' && 'test' || 'test-rami' }}";
      const group =
        "${{ github.event_name == 'push' && vars.TEST_DEPLOY_HOLD == '1' && format('fermo-{0}', github.run_id) || 'deploy-test' }}";
      const github = (eventName: string, ref = 'refs/heads/main') => ({ ...ON_MAIN, event_name: eventName, ref });
      const holdOn = { TEST_DEPLOY_HOLD: '1' };
      expect(jobRuns(hold, 'prova', {}, { github: github('push'), vars: holdOn })).toBe(false);
      expect(jobRuns(hold, 'prova', {}, { github: github('push'), vars: {} })).toBe(true);
      expect(jobRuns(hold, 'prova', {}, { github: github('workflow_dispatch'), vars: holdOn })).toBe(true);
      expect(interpolate(environment, { github: github('push'), vars: {} })).toBe('test');
      expect(interpolate(environment, { github: github('push', 'refs/heads/prova-flusso'), vars: {} })).toBe(
        'test-rami',
      );
      expect(interpolate(group, { github: github('push'), vars: holdOn })).toBe(`fermo-${ON_MAIN.run_id}`);
      expect(interpolate(group, { github: github('push'), vars: { TEST_DEPLOY_HOLD: '0' } })).toBe('deploy-test');
      expect(interpolate(group, { github: github('workflow_dispatch'), vars: holdOn })).toBe('deploy-test');
    });
  });

  for (const file of WORKFLOW_FILES) {
    const id = REQUIREMENT_OF_WORKFLOW[file] ?? 'FON-005';
    describe(`regole comuni di ${WORKFLOWS_DIR}/${file}`, () => {
      it(`${id}: ogni uses è fissato allo SHA completo (40 cifre esadecimali), con la versione in un commento «# v…»`, () => {
        const workflow = readWorkflow(file);
        for (const { path, value } of entriesNamed(workflow.doc, 'uses')) {
          expect(scalarText(value), path).toMatch(PINNED_ACTION);
          const comment = value !== null && value.kind === 'scalar' ? value.comment : null;
          expect(comment ?? '', `${path}: «# v<versione>» in fondo alla riga`).toMatch(VERSION_COMMENT);
        }
      });

      it(`${id}: actions/checkout sempre con persist-credentials: false`, () => {
        const workflow = readWorkflow(file);
        const checkouts = allSteps(workflow).filter((step) => actionOf(step) === 'actions/checkout');
        for (const step of checkouts) {
          expect(textMap(field(step, 'with'), 'with')['persist-credentials'], 'persist-credentials').toBe('false');
        }
      });

      it(`${id}: in ogni job il checkout viene prima del primo script del repository`, () => {
        const workflow = readWorkflow(file);
        for (const job of keysOf(jobsOf(workflow))) {
          if (field(jobOf(workflow, job), 'steps') === undefined) continue;
          const steps = stepsOf(workflow, job);
          const firstScript = steps.findIndex((step) => bashScripts(step).length > 0);
          if (firstScript === -1) continue;
          const checkout = steps.findIndex((step) => actionOf(step) === 'actions/checkout');
          expect(checkout, `jobs.${job}: un checkout`).toBeGreaterThanOrEqual(0);
          expect(checkout, `jobs.${job}: il checkout prima del passo ${firstScript}`).toBeLessThan(firstScript);
        }
      });

      it('00§4.2: nessun ${{ dentro run:, e segreti e token (secrets.*, github.token) solo come valori di env:', () => {
        const workflow = readWorkflow(file);
        const inRun = entriesNamed(workflow.doc, 'run').filter(({ value }) =>
          (scalarText(value) ?? '').includes('${{'),
        );
        expect(inRun.map(({ path }) => path)).toEqual([]);
        const misplaced = visitAll(workflow.doc).filter(
          ({ path, scalar }) => scalar !== undefined && SECRET_REFERENCE.test(scalar.text) && path.at(-2) !== 'env',
        );
        expect(misplaced.map(({ path }) => pathText(path))).toEqual([]);
      });

      it(`${id}: nessun evento pull_request_target né workflow_run`, () => {
        const events = [...eventsOf(readWorkflow(file)).keys()];
        expect(events.filter((event) => event === 'pull_request_target' || event === 'workflow_run')).toEqual([]);
      });

      it(`${id}: nessun continue-on-error: un passo o un job rosso rende rosso il flusso`, () => {
        expect(entriesNamed(readWorkflow(file).doc, 'continue-on-error').map(({ path }) => path)).toEqual([]);
      });

      if (file !== 'ci.yml') {
        it('FON-003: nessun ROLES_ALLOW_CREATEDB: lo imposta solo il passo dei ruoli di ci.yml', () => {
          expect(rolesAllowCreatedbPaths(readWorkflow(file))).toEqual([]);
        });
      }
    });
  }

  describe('ci.yml: i controlli delle pull request', () => {
    it('FON-005: parte solo sulle pull request, senza filtri, con permissions contents: read', () => {
      const workflow = readWorkflow('ci.yml');
      const events = eventsOf(workflow);
      expect([...events.keys()]).toEqual(['pull_request']);
      expect(events.get('pull_request'), 'pull_request senza filtri di rami, percorsi o tipi').toBeNull();
      expect(toPlain(field(workflow.doc, 'permissions'))).toEqual({ contents: 'read' });
    });

    it('FON-005: i job sono controlli e clone-pulito, senza if, needs, strategy, continue-on-error né name: la regola li chiede per nome', () => {
      const workflow = readWorkflow('ci.yml');
      expect(keysOf(jobsOf(workflow)).sort()).toEqual(['clone-pulito', 'controlli']);
      for (const name of ['controlli', 'clone-pulito']) {
        const job = jobOf(workflow, name);
        for (const key of ['if', 'needs', 'strategy', 'continue-on-error', 'name']) {
          expect(field(job, key), `jobs.${name}.${key}`).toBeUndefined();
        }
      }
      expect(optionalText(jobOf(workflow, 'controlli'), 'timeout-minutes', 'controlli')).toBe('35');
    });

    it('FON-005: il servizio postgres ha l’immagine del FROM di infra/postgres/Dockerfile (PostgreSQL 18), POSTGRES_DB app, la porta 5432 solo su 127.0.0.1 e il controllo di salute con pg_isready', () => {
      const services = asMap(field(jobOf(readWorkflow('ci.yml'), 'controlli'), 'services'), 'jobs.controlli.services');
      const postgres = asMap(field(services, 'postgres'), 'services.postgres');
      expect(postgresFrom()).toMatch(/^postgres:18\.\d+-/);
      expect(asText(field(postgres, 'image'), 'services.postgres.image')).toBe(postgresFrom());
      expect(envOf(postgres, 'services.postgres').POSTGRES_DB).toBe('app');
      expect(toPlain(field(postgres, 'ports'))).toEqual(['127.0.0.1:5432:5432']);
      expect(asText(field(postgres, 'options'), 'services.postgres.options')).toBe(POSTGRES_HEALTH_OPTIONS);
    });

    it('FON-005: i primi passi di controlli sono il checkout, check-ssh-options.sh senza if, pnpm, Node e «Installazione» con id install', () => {
      const { steps, at } = controlliSteps();
      expect(actionOf(stepAt(steps, 0))).toBe('actions/checkout');
      expect(at.sshOptions, 'check-ssh-options.sh subito dopo il checkout').toBe(1);
      expect(field(stepAt(steps, 1), 'if'), 'check-ssh-options.sh senza if').toBeUndefined();
      expect(actionOf(stepAt(steps, 2))).toBe('pnpm/action-setup');
      expect(actionOf(stepAt(steps, 3))).toBe('actions/setup-node');
      expect(at.install).toBe(4);
      expect(optionalText(stepAt(steps, 4), 'id', 'Installazione')).toBe('install');
      expect(runLines(stepAt(steps, 4))).toEqual(['pnpm install --frozen-lockfile']);
    });

    it('FON-005: dopo l’installazione ogni passo ha un if con !cancelled()', () => {
      const { steps, at } = controlliSteps();
      const later = steps.slice(at.install + 1);
      expect(later.length).toBeGreaterThan(0);
      later.forEach((step, offset) => {
        const label = scalarText(field(step, 'name')) ?? runLines(step)[0] ?? `passo ${at.install + 1 + offset}`;
        expect(optionalText(step, 'if', label) ?? '', label).toContain('!cancelled()');
      });
    });

    it('FON-005: controlli lancia lint, typecheck, test unitari, check-ports, check-roles-no-createdb, actionlint, i file di ambiente, l’emulatore S3, i ruoli, le migrazioni e i test di integrazione, ognuno dopo quelli che gli servono', () => {
      const { steps, at } = controlliSteps();
      for (const [name, index] of Object.entries(at)) {
        if (name !== 'sshOptions' && name !== 'install') expect(index, name).toBeGreaterThan(at.install);
      }
      expect([...runLines(stepAt(steps, at.envFiles))].sort()).toEqual([...ENV_FILE_COPIES].sort());
      const s3 = runLines(stepAt(steps, at.s3));
      const up = s3.indexOf(S3_UP);
      const wait = s3.indexOf(S3_WAIT);
      const check = s3.findIndex((line) => S3_CHECK.test(line));
      expect(up, S3_UP).toBeGreaterThanOrEqual(0);
      expect(wait, `${S3_WAIT}, dopo up`).toBeGreaterThan(up);
      expect(check, 'check-ci-s3.sh, dopo wait').toBeGreaterThan(wait);
      expect(at.envFiles, 'i file di ambiente prima dell’emulatore S3').toBeLessThan(at.s3);
      expect(at.envFiles, 'i file di ambiente prima delle migrazioni').toBeLessThan(at.migrate);
      expect(at.roles, 'i ruoli prima delle migrazioni').toBeLessThan(at.migrate);
      expect(at.migrate, 'le migrazioni prima dei test di integrazione').toBeLessThan(at.integration);
      expect(at.s3, 'l’emulatore S3 prima dei test di integrazione').toBeLessThan(at.integration);
    });

    it('FON-005: con tutti i passi riusciti girano tutti', () => {
      const { steps } = controlliSteps();
      expect(simulateSteps(steps)).toEqual(steps.map(() => 'success'));
    });

    it('FON-005: se check-ssh-options.sh fallisce, tutti i passi successivi si saltano', () => {
      const { steps, at } = controlliSteps();
      const outcomes = simulateSteps(steps, { fail: [at.sshOptions] });
      expect(outcomes.slice(at.sshOptions + 1)).toEqual(steps.slice(at.sshOptions + 1).map(() => 'skipped'));
    });

    it('FON-005: se l’installazione fallisce, si saltano lint, typecheck, test unitari, migrazioni e test di integrazione', () => {
      const { steps, at } = controlliSteps();
      const outcomes = named(simulateSteps(steps, { fail: [at.install] }), at);
      expect(outcomes).toMatchObject({
        lint: 'skipped',
        typecheck: 'skipped',
        unit: 'skipped',
        migrate: 'skipped',
        integration: 'skipped',
      });
    });

    it.each(INDEPENDENT_STEPS)('FON-005: se fallisce «$label», tutti gli altri passi girano lo stesso', ({ step }) => {
      const { steps, at } = controlliSteps();
      const outcomes = simulateSteps(steps, { fail: [at[step]] });
      expect(outcomes).toEqual(steps.map((_, index) => (index === at[step] ? 'failure' : 'success')));
    });

    it.each(DEPENDENCY_STEPS)(
      'FON-005: se fallisce il passo $label, si saltano solo i passi che ne hanno bisogno',
      ({ step, skipped, running }) => {
        const { steps, at } = controlliSteps();
        const outcomes = simulateSteps(steps, { fail: [at[step]] });
        for (const name of skipped) expect(outcomes[at[name]], `${name} si salta`).toBe('skipped');
        for (const name of running) expect(outcomes[at[name]], `${name} gira`).toBe('success');
      },
    );

    it('FON-005: annullato il giro dopo l’installazione, i passi successivi si saltano (nessun always())', () => {
      const { steps, at } = controlliSteps();
      const outcomes = simulateSteps(steps, { cancelAfter: at.install });
      expect(outcomes.slice(at.install + 1)).toEqual(steps.slice(at.install + 1).map(() => 'skipped'));
    });

    it('FON-005: ogni script lanciato con bash è infra/check-ports.sh o un infra/scripts/check-*.sh che esiste nel repository', () => {
      const scripts = allSteps(readWorkflow('ci.yml')).flatMap(bashScripts);
      expect(scripts).toEqual(expect.arrayContaining(CI_SCRIPTS));
      for (const script of scripts) {
        expect(script).toMatch(CI_SCRIPT_PATH);
        expect(isRegularFile(script), `${script} nel repository`).toBe(true);
      }
    });

    it('R-DATI-7: il job controlli, che la regola chiede per nome, lancia dopo le migrazioni i test di integrazione (pnpm test:int, con il test di separazione)', () => {
      const { at } = controlliSteps();
      expect(at.migrate).toBeLessThan(at.integration);
      expect(readRepoFile('infra/scripts/check-ci-test-int.sh')).toMatch(/\bpnpm\s+(run\s+)?test:int\b/);
      const packageJson = JSON.parse(readRepoFile('package.json')) as { scripts?: Record<string, string> };
      expect(packageJson.scripts?.['test:int'] ?? '').toContain('--project int-app');
    });

    it('FON-003: «Ruoli del database» lancia check-ci-roles.sh con ROLES_ALLOW_CREATEDB=1 e le variabili PG* del servizio postgres', () => {
      const workflow = readWorkflow('ci.yml');
      const { steps, at } = controlliSteps();
      const roles = stepAt(steps, at.roles);
      expect(scalarText(field(roles, 'name'))).toBe('Ruoli del database');
      const services = asMap(field(jobOf(workflow, 'controlli'), 'services'), 'services');
      const service = envOf(asMap(field(services, 'postgres'), 'services.postgres'), 'services.postgres');
      expect(service.POSTGRES_PASSWORD, 'POSTGRES_PASSWORD del servizio').toBeDefined();
      expect(envOf(roles, 'Ruoli del database')).toEqual({
        PGHOST: '127.0.0.1',
        PGPORT: '5432',
        PGUSER: service.POSTGRES_USER ?? 'postgres',
        PGPASSWORD: service.POSTGRES_PASSWORD,
        PGDATABASE: service.POSTGRES_DB,
        ROLES_ALLOW_CREATEDB: '1',
      });
      // La password del superutente è quella di sviluppo di infra/compose.dev.yml, come dice il commento di ci.yml.
      const compose = parseYamlMap(readRepoFile('infra/compose.dev.yml'), 'infra/compose.dev.yml');
      const devPostgres = asMap(field(asMap(field(compose, 'services'), 'services'), 'postgres'), 'services.postgres');
      expect(service.POSTGRES_PASSWORD).toBe(
        textMap(field(devPostgres, 'environment'), 'environment').POSTGRES_PASSWORD,
      );
    });

    it('FON-003: ROLES_ALLOW_CREATEDB compare solo nell’env di «Ruoli del database»: check-roles-no-createdb.sh e gli altri passi girano senza', () => {
      const { at } = controlliSteps();
      expect(rolesAllowCreatedbPaths(readWorkflow('ci.yml'))).toEqual([
        `jobs.controlli.steps.${at.roles}.env.ROLES_ALLOW_CREATEDB`,
      ]);
    });

    it('FON-001: clone-pulito è un job a parte, senza servizi, con 30 minuti: checkout con tutta la storia, pnpm e Node, poi check-fresh-clone.sh', () => {
      const workflow = readWorkflow('ci.yml');
      const job = jobOf(workflow, 'clone-pulito');
      expect(field(job, 'services'), 'nessun servizio: la porta 5432 serve a compose.dev.yml').toBeUndefined();
      expect(optionalText(job, 'timeout-minutes', 'clone-pulito')).toBe('30');
      const steps = stepsOf(workflow, 'clone-pulito');
      expect(actionOf(stepAt(steps, 0))).toBe('actions/checkout');
      expect(textMap(field(stepAt(steps, 0), 'with'), 'with')['fetch-depth']).toBe('0');
      const fresh = stepIndex(steps, 'check-fresh-clone.sh', runsExactly('bash infra/scripts/check-fresh-clone.sh'));
      const pnpm = steps.findIndex((step) => actionOf(step) === 'pnpm/action-setup');
      const node = steps.findIndex((step) => actionOf(step) === 'actions/setup-node');
      expect(pnpm, 'pnpm/action-setup prima di check-fresh-clone.sh').toBeGreaterThan(0);
      expect(pnpm).toBeLessThan(fresh);
      expect(node, 'actions/setup-node prima di check-fresh-clone.sh').toBeGreaterThan(0);
      expect(node).toBeLessThan(fresh);
    });
  });

  describe('deploy-test.yml: il rilascio sul server di test', () => {
    const FILE = 'deploy-test.yml';

    it('FON-006: parte solo con un push su main e con l’avvio a mano (workflow_dispatch senza input)', () => {
      const events = eventsOf(readWorkflow(FILE));
      expect([...events.keys()].sort()).toEqual(['push', 'workflow_dispatch']);
      expect(toPlain(events.get('push')), 'push solo su main').toEqual({ branches: ['main'] });
      const dispatch = events.get('workflow_dispatch') ?? null;
      expect(dispatch === null || (dispatch.kind === 'map' && dispatch.entries.length === 0), 'senza input').toBe(true);
    });

    it('FON-006: permissions contents: read e packages: write per tutto il flusso, nessun permesso o gruppo di flusso diverso; job immagini e rilascio-test', () => {
      const workflow = readWorkflow(FILE);
      expect(toPlain(field(workflow.doc, 'permissions'))).toEqual({ contents: 'read', packages: 'write' });
      expect(field(workflow.doc, 'concurrency'), 'nessun gruppo per tutto il flusso').toBeUndefined();
      expect(keysOf(jobsOf(workflow)).sort()).toEqual(['immagini', 'rilascio-test']);
      for (const job of ['immagini', 'rilascio-test']) {
        expect(field(jobOf(workflow, job), 'permissions'), `jobs.${job}.permissions`).toBeUndefined();
      }
    });

    it('FON-006: l’unica azione è actions/checkout', () => {
      expect(actionsOf(readWorkflow(FILE))).toEqual(['actions/checkout']);
    });

    it('FON-006: immagini, senza ambiente né gruppo: checkout con tutta la storia, accesso a GHCR con il token da env e --password-stdin, poi release-images.sh con SHA, REF ed EVENT_BEFORE', () => {
      const workflow = readWorkflow(FILE);
      const job = jobOf(workflow, 'immagini');
      expect(field(job, 'environment'), 'immagini senza ambiente').toBeUndefined();
      expect(field(job, 'concurrency'), 'immagini fuori dai gruppi').toBeUndefined();
      const steps = stepsOf(workflow, 'immagini');
      const checkout = stepIndex(steps, 'actions/checkout', (step) => actionOf(step) === 'actions/checkout');
      expect(textMap(field(stepAt(steps, checkout), 'with'), 'with')['fetch-depth']).toBe('0');
      const login = stepIndex(steps, 'accesso a GHCR', isGhcrLogin);
      expectGhcrLogin(stepAt(steps, login), 'jobs.immagini');
      const release = stepIndex(steps, 'release-images.sh', runsExactly('bash .github/scripts/release-images.sh'));
      expect(envExpressions(stepAt(steps, release), 'release-images.sh')).toMatchObject({
        SHA: '${{ github.sha }}',
        REF: '${{ github.ref }}',
        EVENT_BEFORE: '${{ github.event.before }}',
      });
      expect(checkout).toBeLessThan(login);
      expect(login).toBeLessThan(release);
    });

    it('R-DATI-7: si rilascia solo da un push su main o dall’avvio a mano, e release-images.sh riceve REF ed EVENT_BEFORE per rifiutare un ramo che cambia drizzle/; se immagini fallisce, nessun rilascio', () => {
      const workflow = readWorkflow(FILE);
      expect(toPlain(eventsOf(workflow).get('push'))).toEqual({ branches: ['main'] });
      const steps = stepsOf(workflow, 'immagini');
      const release = stepIndex(steps, 'release-images.sh', runsExactly('bash .github/scripts/release-images.sh'));
      expect(Object.keys(envOf(stepAt(steps, release), 'release-images.sh'))).toEqual(
        expect.arrayContaining(['REF', 'EVENT_BEFORE']),
      );
      const job = jobOf(workflow, 'rilascio-test');
      expect(needsOf(job, 'rilascio-test')).toEqual(['immagini']);
      expect(jobRuns(job, 'rilascio-test', { immagini: 'failure' }, { github: ON_BRANCH, vars: {} })).toBe(false);
      expect(jobRuns(job, 'rilascio-test', { immagini: 'failure' }, { github: ON_MAIN, vars: {} })).toBe(false);
    });

    it('FON-006: rilascio-test dipende da immagini, ha 120 minuti e l’ambiente test su main, test-rami sugli altri rami', () => {
      const job = jobOf(readWorkflow(FILE), 'rilascio-test');
      expect(needsOf(job, 'rilascio-test')).toEqual(['immagini']);
      // 30 minuti di attesa del blocco più circa 80 di deploy.sh nel caso peggiore (01, note di FON-T08, «deploy.sh»).
      expect(optionalText(job, 'timeout-minutes', 'rilascio-test')).toBe('120');
      const environment = environmentOf(job, 'rilascio-test') ?? '';
      expect(interpolate(environment, { github: ON_MAIN, vars: {} })).toBe('test');
      expect(interpolate(environment, { github: { ...ON_MAIN, event_name: 'workflow_dispatch' }, vars: {} })).toBe(
        'test',
      );
      expect(interpolate(environment, { github: ON_BRANCH, vars: {} })).toBe('test-rami');
      expect(interpolate(environment, { github: { ...ON_BRANCH, event_name: 'push' }, vars: {} })).toBe('test-rami');
    });

    it('FON-006: il fermo: su un push con TEST_DEPLOY_HOLD=1 rilascio-test si salta; con 0, senza la variabile o con l’avvio a mano parte; se immagini fallisce non parte', () => {
      const job = jobOf(readWorkflow(FILE), 'rilascio-test');
      const runs = (eventName: string, hold: string | undefined, images: Outcome = 'success'): boolean =>
        jobRuns(
          job,
          'rilascio-test',
          { immagini: images },
          { github: { ...ON_MAIN, event_name: eventName }, vars: hold === undefined ? {} : { TEST_DEPLOY_HOLD: hold } },
        );
      expect(runs('push', '1'), 'push con il fermo').toBe(false);
      expect(runs('push', '0'), 'push senza il fermo').toBe(true);
      expect(runs('push', undefined), 'push senza la variabile').toBe(true);
      expect(runs('workflow_dispatch', '1'), 'avvio a mano con il fermo').toBe(true);
      expect(runs('push', '0', 'failure'), 'immagini fallito').toBe(false);
    });

    it('FON-006: il gruppo di rilascio-test è deploy-test quando il job può partire, un nome diverso per ogni esecuzione con il fermo attivo, e cancel-in-progress: false', () => {
      const job = jobOf(readWorkflow(FILE), 'rilascio-test');
      const concurrency = asMap(field(job, 'concurrency'), 'jobs.rilascio-test.concurrency');
      expect(keysOf(concurrency).sort()).toEqual(['cancel-in-progress', 'group']);
      expect(textMap(concurrency, 'concurrency')['cancel-in-progress']).toBe('false');
      const group = asText(field(concurrency, 'group'), 'concurrency.group');
      const groupFor = (eventName: string, hold: string | undefined, runId: string): string =>
        interpolate(group, {
          github: { ...ON_MAIN, event_name: eventName, run_id: runId },
          vars: hold === undefined ? {} : { TEST_DEPLOY_HOLD: hold },
        });
      expect(groupFor('push', '0', '1')).toBe('deploy-test');
      expect(groupFor('push', undefined, '1')).toBe('deploy-test');
      expect(groupFor('workflow_dispatch', '1', '1')).toBe('deploy-test');
      expect(groupFor('workflow_dispatch', undefined, '1')).toBe('deploy-test');
      const held = [groupFor('push', '1', '5001'), groupFor('push', '1', '5002')];
      expect(held, 'con il fermo, mai il gruppo deploy-test').not.toContain('deploy-test');
      expect(held[0], 'un gruppo diverso per ogni esecuzione').not.toBe(held[1]);
    });

    it('FON-006: rilascio-test: checkout, main-tip.sh (id punta), ssh-deploy.sh verso l’indirizzo di test del README con DEPLOY_KEY_TEST, KNOWN_HOSTS e SHA da env, wait-health.sh su foondaco.it, accesso a GHCR e mark-tested.sh, in quest’ordine', () => {
      const { steps, at } = releaseTestSteps(readWorkflow(FILE));
      const order: ReleaseTestStep[] = ['checkout', 'tip', 'ssh', 'health', 'login', 'mark'];
      expect(order.map((step) => at[step])).toEqual(order.map((step) => at[step]).sort((a, b) => a - b));
      expect(optionalText(stepAt(steps, at.tip), 'id', 'main-tip.sh')).toBe('punta');
      expect(envExpressions(stepAt(steps, at.tip), 'main-tip.sh')).toMatchObject({ SHA: '${{ github.sha }}' });
      expect(envExpressions(stepAt(steps, at.ssh), 'ssh-deploy.sh')).toEqual({
        DEPLOY_KEY: '${{ secrets.DEPLOY_KEY_TEST }}',
        KNOWN_HOSTS: '${{ secrets.KNOWN_HOSTS }}',
        SHA: '${{ github.sha }}',
      });
      expect(envExpressions(stepAt(steps, at.health), 'wait-health.sh')).toMatchObject({ SHA: '${{ github.sha }}' });
      expectGhcrLogin(stepAt(steps, at.login), 'jobs.rilascio-test');
      expect(envExpressions(stepAt(steps, at.mark), 'mark-tested.sh')).toMatchObject({
        SHA: '${{ github.sha }}',
        REF: '${{ github.ref }}',
      });
    });

    it("FON-006: ssh, salute e mark-tested.sh hanno un if con steps.punta.outputs.tip == 'true'", () => {
      const { steps, at } = releaseTestSteps(readWorkflow(FILE));
      for (const step of ['ssh', 'health', 'mark'] as const) {
        const condition = (optionalText(stepAt(steps, at[step]), 'if', step) ?? '').replace(/\s+/g, ' ');
        expect(condition, step).toContain("steps.punta.outputs.tip == 'true'");
      }
    });

    it('FON-006: su main, con lo SHA ancora in punta, girano tutti; se la punta è cambiata, niente ssh, salute né tested-', () => {
      const { steps, at } = releaseTestSteps(readWorkflow(FILE));
      const tip = simulateSteps(steps, { github: ON_MAIN, vars: {}, outputs: { punta: { tip: 'true' } } });
      expect(named(tip, at)).toEqual({
        checkout: 'success',
        tip: 'success',
        ssh: 'success',
        health: 'success',
        login: 'success',
        mark: 'success',
      });
      const moved = simulateSteps(steps, { github: ON_MAIN, vars: {}, outputs: { punta: { tip: 'false' } } });
      expect(named(moved, at)).toMatchObject({ tip: 'success', ssh: 'skipped', health: 'skipped', mark: 'skipped' });
    });

    it('FON-006: su un altro ramo (avvio a mano) main-tip.sh non gira, ssh e salute sì, accesso a GHCR e mark-tested.sh no', () => {
      const { steps, at } = releaseTestSteps(readWorkflow(FILE));
      expect(named(simulateSteps(steps, { github: ON_BRANCH, vars: {} }), at)).toEqual({
        checkout: 'success',
        tip: 'skipped',
        ssh: 'success',
        health: 'success',
        login: 'skipped',
        mark: 'skipped',
      });
    });

    it('FON-006: se main-tip.sh, ssh o la salute falliscono, mark-tested.sh non gira (nessun tested-); dopo ssh fallito nemmeno la salute', () => {
      const { steps, at } = releaseTestSteps(readWorkflow(FILE));
      for (const failing of ['tip', 'ssh', 'health'] as const) {
        const outcomes = named(
          simulateSteps(steps, { github: ON_MAIN, vars: {}, outputs: { punta: { tip: 'true' } }, fail: [at[failing]] }),
          at,
        );
        expect(outcomes[failing], failing).toBe('failure');
        expect(outcomes.mark, `fallito ${failing}: mark-tested.sh`).toBe('skipped');
        if (failing !== 'health') expect(outcomes.health, `fallito ${failing}: salute`).toBe('skipped');
      }
    });

    it('FON-006: i segreti sono solo DEPLOY_KEY_TEST e KNOWN_HOSTS (più il GITHUB_TOKEN); nessun ssh diretto, nessun indirizzo o dominio della produzione', () => {
      const workflow = readWorkflow(FILE);
      const { prod } = serverAddresses();
      const secrets = secretNames(workflow);
      expect(secrets).toEqual(expect.arrayContaining(['DEPLOY_KEY_TEST', 'KNOWN_HOSTS']));
      for (const name of secrets) expect(['DEPLOY_KEY_TEST', 'KNOWN_HOSTS', 'GITHUB_TOKEN'], name).toContain(name);
      expect(scalarTexts(workflow).filter((text) => text.includes(prod) || text.includes(PROD_DOMAIN))).toEqual([]);
      expect(
        allSteps(workflow)
          .flatMap(runLines)
          .filter((line) => DIRECT_SSH.test(line)),
      ).toEqual([]);
    });

    it('FON-006: ogni script lanciato con bash è un .github/scripts/*.sh che esiste e non comincia con check-', () => {
      const scripts = allSteps(readWorkflow(FILE)).flatMap(bashScripts);
      expect(scripts).toEqual(
        expect.arrayContaining(
          ['release-images.sh', 'main-tip.sh', 'ssh-deploy.sh', 'wait-health.sh', 'mark-tested.sh'].map(
            (script) => `${RELEASE_SCRIPTS_DIR}/${script}`,
          ),
        ),
      );
      for (const script of scripts) {
        expect(script).toMatch(RELEASE_SCRIPT_PATH);
        expect(isRegularFile(script), `${script} nel repository`).toBe(true);
      }
    });
  });

  describe('deploy-prod.yml: il rilascio in produzione', () => {
    const FILE = 'deploy-prod.yml';

    it('FON-007: parte solo con il push di un tag v*, senza workflow_dispatch', () => {
      const events = eventsOf(readWorkflow(FILE));
      expect([...events.keys()]).toEqual(['push']);
      expect(toPlain(events.get('push'))).toEqual({ tags: ['v*'] });
    });

    it('FON-007: permissions contents: read e packages: read per tutto il flusso, nessun permesso o gruppo di flusso diverso; job verifica e rilascio-produzione; l’unica azione è actions/checkout', () => {
      const workflow = readWorkflow(FILE);
      expect(toPlain(field(workflow.doc, 'permissions'))).toEqual({ contents: 'read', packages: 'read' });
      expect(field(workflow.doc, 'concurrency'), 'nessun gruppo per tutto il flusso').toBeUndefined();
      expect(keysOf(jobsOf(workflow)).sort()).toEqual(['rilascio-produzione', 'verifica']);
      for (const job of ['verifica', 'rilascio-produzione']) {
        expect(field(jobOf(workflow, job), 'permissions'), `jobs.${job}.permissions`).toBeUndefined();
      }
      expect(actionsOf(workflow)).toEqual(['actions/checkout']);
    });

    it('FON-007: verifica, senza ambiente né gruppo: accesso a GHCR e poi verify-prod.sh con lo SHA del tag', () => {
      const workflow = readWorkflow(FILE);
      const job = jobOf(workflow, 'verifica');
      expect(field(job, 'environment'), 'verifica senza ambiente').toBeUndefined();
      expect(field(job, 'concurrency'), 'verifica fuori dai gruppi').toBeUndefined();
      const steps = stepsOf(workflow, 'verifica');
      const login = stepIndex(steps, 'accesso a GHCR', isGhcrLogin);
      expectGhcrLogin(stepAt(steps, login), 'jobs.verifica');
      const verify = stepIndex(steps, 'verify-prod.sh', runsExactly('bash .github/scripts/verify-prod.sh'));
      expect(login).toBeLessThan(verify);
      expect(envExpressions(stepAt(steps, verify), 'verify-prod.sh')).toMatchObject({ SHA: '${{ github.sha }}' });
    });

    it('FON-007: rilascio-produzione dipende da verifica e si salta se fallisce; ambiente production, gruppo deploy-prod con cancel-in-progress: false, 120 minuti', () => {
      const job = jobOf(readWorkflow(FILE), 'rilascio-produzione');
      expect(needsOf(job, 'rilascio-produzione')).toEqual(['verifica']);
      expect(environmentOf(job, 'rilascio-produzione')).toBe('production');
      expect(toPlain(field(job, 'concurrency'))).toEqual({ group: 'deploy-prod', 'cancel-in-progress': 'false' });
      expect(optionalText(job, 'timeout-minutes', 'rilascio-produzione')).toBe('120');
      expect(jobRuns(job, 'rilascio-produzione', { verifica: 'success' }, { github: ON_TAG, vars: {} })).toBe(true);
      expect(jobRuns(job, 'rilascio-produzione', { verifica: 'failure' }, { github: ON_TAG, vars: {} })).toBe(false);
    });

    it('FON-007: rilascio-produzione lancia ssh-deploy.sh verso l’indirizzo di produzione del README con DEPLOY_KEY_PROD, KNOWN_HOSTS e SHA da env, poi wait-health.sh su foondaco.com; se ssh fallisce, la salute non gira', () => {
      const workflow = readWorkflow(FILE);
      const { prod } = serverAddresses();
      const steps = stepsOf(workflow, 'rilascio-produzione');
      const ssh = stepIndex(steps, `ssh-deploy.sh ${prod}`, runsExactly(`bash .github/scripts/ssh-deploy.sh ${prod}`));
      const health = stepIndex(
        steps,
        'wait-health.sh',
        runsExactly(`bash .github/scripts/wait-health.sh https://${PROD_DOMAIN}/api/health`),
      );
      expect(ssh).toBeLessThan(health);
      expect(envExpressions(stepAt(steps, ssh), 'ssh-deploy.sh')).toEqual({
        DEPLOY_KEY: '${{ secrets.DEPLOY_KEY_PROD }}',
        KNOWN_HOSTS: '${{ secrets.KNOWN_HOSTS }}',
        SHA: '${{ github.sha }}',
      });
      expect(envExpressions(stepAt(steps, health), 'wait-health.sh')).toMatchObject({ SHA: '${{ github.sha }}' });
      const ok = simulateSteps(steps, { github: ON_TAG, vars: {} });
      expect([ok[ssh], ok[health]]).toEqual(['success', 'success']);
      expect(simulateSteps(steps, { github: ON_TAG, vars: {}, fail: [ssh] })[health]).toBe('skipped');
    });

    it('FON-007: non costruisce e non pubblica nulla: nel file nessun docker build, buildx build, docker push né imagetools create', () => {
      const { text } = readWorkflow(FILE);
      for (const forbidden of ['docker build', 'buildx build', 'docker push', 'imagetools create']) {
        expect(text, forbidden).not.toContain(forbidden);
      }
    });

    it('FON-007: i segreti sono solo DEPLOY_KEY_PROD e KNOWN_HOSTS (più il GITHUB_TOKEN); nessun ssh diretto, nessun indirizzo o dominio del server di test', () => {
      const workflow = readWorkflow(FILE);
      const { test } = serverAddresses();
      const secrets = secretNames(workflow);
      expect(secrets).toEqual(expect.arrayContaining(['DEPLOY_KEY_PROD', 'KNOWN_HOSTS']));
      for (const name of secrets) expect(['DEPLOY_KEY_PROD', 'KNOWN_HOSTS', 'GITHUB_TOKEN'], name).toContain(name);
      expect(scalarTexts(workflow).filter((text) => text.includes(test) || text.includes(TEST_DOMAIN))).toEqual([]);
      expect(
        allSteps(workflow)
          .flatMap(runLines)
          .filter((line) => DIRECT_SSH.test(line)),
      ).toEqual([]);
    });

    it('FON-007: ogni script lanciato con bash è un .github/scripts/*.sh che esiste e non comincia con check-', () => {
      const scripts = allSteps(readWorkflow(FILE)).flatMap(bashScripts);
      expect(scripts).toEqual(
        expect.arrayContaining(
          ['verify-prod.sh', 'ssh-deploy.sh', 'wait-health.sh'].map((script) => `${RELEASE_SCRIPTS_DIR}/${script}`),
        ),
      );
      for (const script of scripts) {
        expect(script).toMatch(RELEASE_SCRIPT_PATH);
        expect(isRegularFile(script), `${script} nel repository`).toBe(true);
      }
    });
  });

  describe('.github/scripts/, infra/README.md e infra/compose.dev.yml', () => {
    it('FON-006: .github/scripts/ ha gli script dei flussi di rilascio, e nessun file comincia con check- (per gli hook sarebbe un test)', () => {
      const dir = repoPath(RELEASE_SCRIPTS_DIR);
      expect(existsSync(dir), `manca ${RELEASE_SCRIPTS_DIR}/`).toBe(true);
      const files = readdirSync(dir, { recursive: true }).map((entry) => basename(String(entry)));
      expect(files).toEqual(expect.arrayContaining(RELEASE_SCRIPTS));
      expect(files.filter((file) => file.startsWith('check-'))).toEqual([]);
    });

    it('FON-006: la tabella di «Accessi e server (FON-T07a)» in infra/README.md dà un indirizzo IPv4 diverso per ciascun server', () => {
      const { test, prod } = serverAddresses();
      expect(test).toMatch(IPV4);
      expect(prod).toMatch(IPV4);
      expect(test).not.toBe(prod);
    });

    it('FON-006: infra/compose.dev.yml fissa il nome del progetto: la prima chiave è name: app-dev', () => {
      const compose = parseYamlMap(readRepoFile('infra/compose.dev.yml'), 'infra/compose.dev.yml');
      expect(compose.entries[0]?.key, 'la prima chiave').toBe('name');
      expect(asText(compose.entries[0]?.value, 'name')).toBe('app-dev');
    });
  });
});
