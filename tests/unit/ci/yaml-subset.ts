// Il lettore YAML dei test della CI (sottoinsieme), spostato qui da tests/unit/ci/workflows.test.ts in OPS-T09 perché
// lo usa anche tests/unit/ci/dependabot.test.ts. È lo stesso lettore, senza librerie (decisione D6 del piano di
// FON-T08): legge solo il sottoinsieme che i file di .github/ usano (blocchi di chiavi e sequenze per rientro, valori
// semplici o fra apici, blocchi `|`, `|-`, `>` e `>-`, commenti, raccolte in linea di una riga come [main] e
// { contents: read }) e rifiuta tutto il resto con un errore che nomina file e riga, così una forma nuova fa fallire il
// test invece di essere letta male. Non è un file di test: Vitest raccoglie solo i *.test.ts.

export type YamlNode = YamlScalar | YamlSeq | YamlMap | null;

export interface YamlScalar {
  kind: 'scalar';
  text: string;
  /** Il commento in fondo alla stessa riga, senza «#»: la versione dei `uses:`. */
  comment: string | null;
  line: number;
}

export interface YamlSeq {
  kind: 'seq';
  items: YamlNode[];
  line: number;
}

export interface YamlEntry {
  key: string;
  value: YamlNode;
  line: number;
}

export interface YamlMap {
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

export function parseYaml(source: string, name: string): YamlNode {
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

export function asMap(node: YamlNode | undefined, where: string): YamlMap {
  if (node === undefined || node === null || node.kind !== 'map') {
    throw new Error(`${where}: atteso un blocco di chiavi, trovato ${describeNode(node)}`);
  }
  return node;
}

export function asSeq(node: YamlNode | undefined, where: string): YamlSeq {
  if (node === undefined || node === null || node.kind !== 'seq') {
    throw new Error(`${where}: attesa una sequenza, trovato ${describeNode(node)}`);
  }
  return node;
}

export function asText(node: YamlNode | undefined, where: string): string {
  if (node === undefined || node === null || node.kind !== 'scalar') {
    throw new Error(`${where}: atteso un valore, trovato ${describeNode(node)}`);
  }
  return node.text;
}

export function scalarText(node: YamlNode | undefined): string | undefined {
  return node !== undefined && node !== null && node.kind === 'scalar' ? node.text : undefined;
}

/** Il valore di una chiave: undefined se la chiave manca, null se è vuota. */
export function field(map: YamlMap, key: string): YamlNode | undefined {
  return map.entries.find((entry) => entry.key === key)?.value;
}

export function keysOf(map: YamlMap): string[] {
  return map.entries.map((entry) => entry.key);
}

export function optionalText(map: YamlMap, key: string, where: string): string | undefined {
  const node = field(map, key);
  return node === undefined ? undefined : asText(node, `${where}.${key}`);
}

/** Un blocco di chiavi con soli valori semplici (env, environment, with), come oggetto. */
export function textMap(node: YamlNode | undefined, where: string): Record<string, string> {
  if (node === undefined) return {};
  return Object.fromEntries(asMap(node, where).entries.map((e) => [e.key, asText(e.value, `${where}.${e.key}`)]));
}

export type Plain = string | null | Plain[] | { [key: string]: Plain };

/** Il nodo come valori JavaScript semplici, per i confronti (l'ordine delle chiavi non conta). */
export function toPlain(node: YamlNode | undefined): Plain | undefined {
  if (node === undefined || node === null) return node === null ? null : undefined;
  if (node.kind === 'scalar') return node.text;
  if (node.kind === 'seq') return node.items.map((item) => toPlain(item) ?? null);
  return Object.fromEntries(node.entries.map((entry) => [entry.key, toPlain(entry.value) ?? null]));
}
