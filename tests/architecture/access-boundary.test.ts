import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { MODULES } from '@/modules/registry';

// 02 NEG-007 e 03 r. 162 (§requireShopAccess): ogni pagina, route e azione server sotto src/app/x-gestione/[slug]/
// chiama requireShopAccess da sé, perché in Next.js il layout non è un confine di sicurezza (ACC-T05, note (9) e
// (10)(a), (e) del piano, nella riga del compito in specs/03-accesso-ruoli.md); lo stesso vale per requireAdmin sotto
// src/app/x-admin/ (07 §Area e accesso, ADM-001 e ADM-002; ADM-T01, nota (10) del piano). Il rilevatore è una funzione
// pura sul percorso e sul testo di un file, scritta qui con l'API del compilatore TypeScript come
// context-params.test.ts e session-state.test.ts, e fallisce su ogni forma che non riconosce. La configurazione
// (CONFIG) è quella che le estensioni riusano: un elenco di confini, ciascuno con la cartella scansionata, la chiamata
// di controllo e il suo modulo, la forma delle chiamate (`shop` per requireShopAccess, `admin` per requireAdmin), i
// wrapper ammessi (vuoti; MOD-T03 moduleRoute e moduleAction nel confine del gestionale) e i file esenti dalle regole
// (b) e (c) (nel pannello la pagina di login e quella di registrazione della passkey); poi le opzioni di
// requireShopAccess con i file e le cartelle in cui possono comparire (allowClosed; OPS-T11 allowTermsPending), e le
// opzioni con un valore di testo scelto da un elenco chiuso (OPS-T08: loginNext, '/esporta' o '/registro', che
// aggiunge la pagina al next del login; 03, nota (2) di ACC-T05, e note del piano di OPS-T08, decisione 11), ammesse
// solo come letterale di stringa di quell'elenco, ovunque. Le regole (a), (e), (f) e (g) restano del gestionale. Ogni
// violazione porta la lettera della regola:
// (a) nessun file in src/app/x-gestione/ fuori da [slug]/ (qualunque file: anche un'immagine può diventare un indirizzo);
// (b) i punti d'ingresso (export predefinito di page.*, metodi HTTP di route.*, ogni export di valore di un modulo con
//     'use server' nel prologo, ogni funzione o metodo con 'use server' nel prologo del corpo) sono funzioni scritte nel
//     file: dichiarazione, const con una freccia o una function expression, export default f o export { f as GET }
//     locali; non lo sono identificatori importati, chiamate (wrapper non elencati), export … from, export *, let,
//     classi. Gli altri export di page.* e route.* sono solo le opzioni di segmento (SEGMENT_OPTIONS); gli export di
//     soli tipi sono ammessi ovunque. Un punto d'ingresso non si riassegna nel file;
// (c) nel corpo di ogni punto d'ingresso, fra le istruzioni di primo livello, `await requireShopAccess(…);` oppure
//     `const <x> = await requireShopAccess(…);`, con l'await direttamente sulla chiamata. Prima (il prologo delle
//     direttive non conta) solo, in pagine e route, `const` con inizializzatore `await <p>` o `await <p>.params`, dove
//     <p> è un parametro o un nome destrutturato da un parametro, e a sinistra un identificatore o un oggetto di soli
//     nomi e rinomine; nelle azioni nulla. Primo argomento: un parametro, un nome destrutturato da un parametro o di
//     quelle const; secondo, se c'è: un oggetto letterale con sole proprietà `action: '<letterale>'` e
//     `<opzione>: true`; terzo, solo nelle route.*, il primo parametro del metodo. Nelle route.* la chiamata ha tre
//     argomenti, sta in una const ed è seguita subito da `if (<x> instanceof Response) return <x>;` (anche con le
//     graffe); in pagine e azioni ha uno o due argomenti. Parametri senza valori predefiniti con chiamate o await né
//     chiavi calcolate. `import { requireShopAccess } from '@/server/auth/access'`, senza alias, solo di valore e senza
//     ridichiarazioni nel file. Nel pannello (forma `admin`) la chiamata è `requireAdmin()` senza argomenti in pagine
//     e azioni, e `const <x> = await requireAdmin(<primo parametro>);` seguita subito dal controllo instanceof Response
//     nelle route.*, con `import { requireAdmin } from '@/server/auth/admin-access'` alle stesse condizioni; prima
//     della chiamata valgono le stesse istruzioni ammesse;
// (d) nessun 'use server' (di file, di funzione o di metodo, in qualsiasi posizione del prologo) in src/ fuori dalle
//     cartelle scansionate (le due dei confini);
// (e) allowClosed, come testo (commenti compresi), solo in src/server/auth/access.ts e nelle tre cartelle (prefissi
//     interi); in src/app/ resolveShopAccess con al più due argomenti; in tutto src/ fuori da access.ts le opzioni di
//     requireShopAccess (secondo argomento) e di resolveShopAccess (terzo) hanno la forma letterale di (c), e perché
//     ogni chiamata si veda i due nomi compaiono solo importati senza alias da '@/server/auth/access', come funzione
//     chiamata (anche `modulo.nome(…)`) o in un `typeof`, mai come valore, export o letterale;
// (f) nessun loading.* in src/app/ né in src/app/x-gestione/ o sotto; sotto src/app/x-gestione/ nessun default.*,
//     nessun file di metadati (icon, apple-icon, opengraph-image e twitter-image anche con una cifra finale, sitemap,
//     robots, manifest), nessun export generateMetadata, generateViewport o generateStaticParams e nessun export *;
// (g) nessun Suspense, come testo (commenti compresi), in src/app/layout.*, src/app/template.* e nei layout.* e
//     template.* sotto src/app/x-gestione/; questi ultimi non importano né chiamano requireShopAccess e throwDenial
//     (@/server/auth/access) né redirect, permanentRedirect, notFound, forbidden e unauthorized (next/navigation),
//     alias compresi, e non li caricano con import() o require.
// In fase test di ADM-T01 i casi del rilevatore e la scansione dell'albero di oggi sono verdi (il rilevatore sta in
// questo file e al caricamento non manca nessun modulo); è rosso solo il controllo positivo del pannello, finché la fase
// codice non scrive src/app/x-admin/(pannello)/page.tsx, negozi/nuovo/page.tsx e negozi/nuovo/actions.ts.
// MOD-T03 (04 MOD-003; piano di MOD-T03, nota (8)) aggiunge al confine del gestionale i wrapper dei moduli
// moduleRoute, moduleAction e modulePage: un wrapper vale al posto di una funzione scritta nel file solo se è importato
// per nome, senza alias, solo di valore e senza ridichiarazioni, da '@/modules/access'; se è quello del tipo del punto
// d'ingresso (moduleRoute nelle route.*, modulePage nelle page.*, moduleAction nei moduli 'use server'); se ha due
// argomenti: un letterale di stringa con un codice del registro dei moduli (src/modules/registry.ts) e una funzione
// scritta lì. Altrimenti è una violazione (c). E la regola nuova:
// (h) un file del gestionale che importa da src/modules/<code>/ (import, export … from o import() con
//     '@/modules/<code>' o un percorso relativo che arriva in src/modules/<code>/, per un codice del registro), oppure
//     che sta in src/app/x-gestione/[slug]/<code>/ per un codice del registro diverso da `fatture` (la cartella
//     fatture/ è della pagina di piattaforma /n/<slug>/fatture, 04 §Manifest; le sottopagine del modulo importano da
//     src/modules/fatture/ e le prende la prima condizione), ha tutti i punti d'ingresso definiti con un wrapper e
//     nessuna funzione con 'use server' nel corpo.
// In fase test di MOD-T03 il file è verde: il rilevatore sta qui, il registro esiste e nessun modulo ha pagine.

const root = join(import.meta.dirname, '..', '..');
const SOURCE_FILES = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const ACCESS_FILE = 'src/server/auth/access.ts';
const ACCESS_MODULE = '@/server/auth/access';
const SHOP_ROOT = 'src/app/x-gestione/';
const SHOP_FOLDER = 'src/app/x-gestione/[slug]/';

const ADMIN_FOLDER = 'src/app/x-admin/';
const ADMIN_ACCESS_MODULE = '@/server/auth/admin-access';

/** Un confine: una cartella in cui ogni punto d'ingresso chiama da sé il suo controllo. */
interface Boundary {
  /** La cartella scansionata (prefisso intero, con la barra finale): solo nelle cartelle dei confini c'è 'use server'. */
  readonly folder: string;
  /** La chiamata di controllo, importata per nome dal suo modulo, senza alias. */
  readonly guard: { readonly name: string; readonly module: string };
  /**
   * La forma delle chiamate: `shop` (requireShopAccess(slug, opzioni?) in pagine e azioni, con la richiesta come terzo
   * argomento nelle route.*) oppure `admin` (requireAdmin() in pagine e azioni, requireAdmin(request) nelle route.*).
   */
  readonly calls: 'shop' | 'admin';
  /** Wrapper ammessi al posto di una funzione scritta nel file (nel gestionale quelli dei moduli, MOD-T03). */
  readonly wrappers: readonly string[];
  /** File esenti dalle regole (b) e (c). */
  readonly exemptFiles: readonly string[];
  /**
   * I moduli (MOD-T03): il modulo da cui si importano i wrapper, i codici del registro e le cartelle di [slug]/ con il
   * nome di un modulo che sono della piattaforma (regola (h)). Senza, un wrapper non vale.
   */
  readonly modules?: {
    readonly wrapperModule: string;
    readonly codes: readonly string[];
    readonly platformFolders: readonly string[];
  };
}

/** La configurazione del rilevatore: i compiti futuri estendono questa, non le regole. */
interface BoundaryConfig {
  readonly boundaries: readonly Boundary[];
  /** Opzioni di requireShopAccess (sempre il letterale true) e file o cartelle (prefissi interi) in cui possono comparire. */
  readonly options: Readonly<Record<string, readonly string[]>>;
  /** Opzioni di requireShopAccess con un valore di testo: i soli letterali di stringa ammessi (OPS-T08, loginNext). */
  readonly literalOptions: Readonly<Record<string, readonly string[]>>;
}

/** La chiamata di controllo del gestionale, anche per la regola (e). */
const SHOP_GUARD = { name: 'requireShopAccess', module: ACCESS_MODULE } as const;

/** I codici dei moduli del registro (MOD-001), per i wrapper e per la regola (h). */
const MODULE_CODES: readonly string[] = MODULES.map((entry) => entry.code);
/** Il modulo dei wrapper dei moduli (MOD-T03). */
const MODULE_ACCESS_MODULE = '@/modules/access';
/** Il tipo di punto d'ingresso di ciascun wrapper dei moduli. */
const WRAPPER_KINDS: Readonly<Record<string, EntryKind>> = {
  moduleRoute: 'route',
  moduleAction: 'action',
  modulePage: 'page',
};

const SHOP_BOUNDARY: Boundary = {
  folder: SHOP_FOLDER,
  guard: SHOP_GUARD,
  calls: 'shop',
  wrappers: ['moduleRoute', 'moduleAction', 'modulePage'],
  exemptFiles: [],
  modules: { wrapperModule: MODULE_ACCESS_MODULE, codes: MODULE_CODES, platformFolders: ['fatture'] },
};

const ADMIN_BOUNDARY: Boundary = {
  folder: ADMIN_FOLDER,
  guard: { name: 'requireAdmin', module: ADMIN_ACCESS_MODULE },
  calls: 'admin',
  wrappers: [],
  // 07 §Area e accesso: le uniche eccezioni sono la pagina di login del pannello e /registra-passkey/*.
  exemptFiles: [`${ADMIN_FOLDER}accedi/page.tsx`, `${ADMIN_FOLDER}registra-passkey/[token]/page.tsx`],
};

const CONFIG: BoundaryConfig = {
  boundaries: [SHOP_BOUNDARY, ADMIN_BOUNDARY],
  options: {
    allowClosed: [ACCESS_FILE, `${SHOP_FOLDER}esporta/`, `${SHOP_FOLDER}api/exports/`, `${SHOP_FOLDER}chiuso/`],
    // 08 OPS-048 (OPS-T11, piano rivisto): la pagina delle condizioni e la sua azione, e il portale di Stripe (05 BIL-003).
    allowTermsPending: [ACCESS_FILE, `${SHOP_FOLDER}condizioni/`, `${SHOP_FOLDER}api/billing/portal/`],
  },
  literalOptions: {
    loginNext: ['/esporta', '/registro'],
  },
};

/** La configurazione con il confine del gestionale cambiato (wrapper, esenzioni, moduli). */
function withShopBoundary(change: Partial<Pick<Boundary, 'wrappers' | 'exemptFiles' | 'modules'>>): BoundaryConfig {
  return {
    ...CONFIG,
    boundaries: CONFIG.boundaries.map((boundary) =>
      boundary === SHOP_BOUNDARY ? { ...boundary, ...change } : boundary,
    ),
  };
}

/** Il confine della cartella del file, se c'è. */
function boundaryOf(file: string, config: BoundaryConfig): Boundary | undefined {
  return config.boundaries.find((boundary) => file.startsWith(boundary.folder));
}

/** L'altra funzione del nucleo che riceve le opzioni, come terzo argomento. */
const RESOLVE = 'resolveShopAccess';
const HTTP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const SEGMENT_OPTIONS = new Set([
  'dynamic',
  'dynamicParams',
  'revalidate',
  'fetchCache',
  'runtime',
  'preferredRegion',
  'maxDuration',
  'metadata',
]);
const FORBIDDEN_EXPORTS = new Set(['generateMetadata', 'generateViewport', 'generateStaticParams']);
const METADATA_FILE = /^(?:(?:icon|apple-icon|opengraph-image|twitter-image)\d?|sitemap|robots|manifest)\./;
/** Le uscite che un layout o un template del gestionale non importa né chiama, per modulo. */
const LAYOUT_EXITS: Readonly<Record<string, readonly string[]>> = {
  [ACCESS_MODULE]: ['requireShopAccess', 'throwDenial'],
  'next/navigation': ['redirect', 'permanentRedirect', 'notFound', 'forbidden', 'unauthorized'],
};
const LAYOUT_EXIT_NAMES = new Set(Object.values(LAYOUT_EXITS).flat());

interface Scan {
  /** Le violazioni, ciascuna come `<file>: (<regola>) …`. */
  violations: string[];
  /** I punti d'ingresso trovati e corretti, come `<file>#<nome dell'export o della funzione>`. */
  entries: string[];
}

type EntryKind = 'page' | 'route' | 'action';
/** Il valore di un punto d'ingresso: una funzione scritta nel file, un wrapper ammesso o il motivo del rifiuto. */
type Resolved = { fn: ts.FunctionLikeDeclaration } | { wrapper: string; call: ts.CallExpression } | { problem: string };
type ExportItem = { name: string; typeOnly: true } | { name: string; typeOnly: false; local?: string; value: Resolved };
type Binding =
  | { kind: 'function'; fn: ts.FunctionDeclaration }
  | { kind: 'const'; init: ts.Expression | undefined }
  | { kind: 'import' }
  | { kind: 'other' };
interface Entry {
  label: string;
  kind: EntryKind;
  value: Resolved;
  local?: string;
}
interface EntryContext {
  file: string;
  sourceFile: ts.SourceFile;
  config: BoundaryConfig;
  /** Il confine della cartella del file. */
  boundary: Boundary;
  /** Il problema dell'import della chiamata di controllo, se c'è. */
  guardProblem: string | undefined;
  responseRedeclared: boolean;
  assigned: Set<string>;
}

const isUnder = (file: string, places: readonly string[]) =>
  places.some((place) => (place.endsWith('/') ? file.startsWith(place) : file === place));
const baseName = (file: string) => file.slice(file.lastIndexOf('/') + 1);
const folderOf = (file: string) => file.slice(0, file.lastIndexOf('/') + 1);
/** Il file speciale di Next con uno di quei nomi, con qualsiasi estensione (`loading.*`). */
const isNamed = (file: string, ...names: string[]) => names.some((name) => baseName(file).startsWith(`${name}.`));

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (file.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.(?:js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => {
    walk(child, visit);
  });
}

/** Le direttive del prologo: le prime istruzioni fatte solo di un letterale di stringa (testo decodificato). */
function directives(statements: readonly ts.Statement[]): string[] {
  const found: string[] = [];
  for (const statement of statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    found.push(statement.expression.text);
  }
  return found;
}

function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

function hasUseServer(fn: ts.FunctionLikeDeclaration): boolean {
  return fn.body !== undefined && ts.isBlock(fn.body) && directives(fn.body.statements).includes('use server');
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);
}

function isConstList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
}

function isIdentifierNamed(node: ts.Node | undefined, name: string): boolean {
  return node !== undefined && ts.isIdentifier(node) && node.text === name;
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const elements: readonly ts.ArrayBindingElement[] = name.elements;
  return elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : bindingNames(element.name)));
}

function moduleName(declaration: ts.ImportDeclaration | ts.ExportDeclaration): string | undefined {
  const specifier = declaration.moduleSpecifier;
  return specifier !== undefined && ts.isStringLiteral(specifier) ? specifier.text : undefined;
}

function functionLabel(sourceFile: ts.SourceFile, fn: ts.FunctionLikeDeclaration): string {
  const own =
    fn.name !== undefined &&
    (ts.isIdentifier(fn.name) || ts.isStringLiteral(fn.name) || ts.isPrivateIdentifier(fn.name))
      ? fn.name.text
      : undefined;
  const parent = fn.parent;
  const fromParent =
    (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && ts.isIdentifier(parent.name)
      ? parent.name.text
      : undefined;
  const line = sourceFile.getLineAndCharacterOfPosition(fn.getStart(sourceFile)).line + 1;
  return own ?? fromParent ?? `funzione alla riga ${line}`;
}

/** Vero se l'identificatore è il nome dichiarato da una dichiarazione di valore (variabile, parametro, import…). */
function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportEqualsDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isModuleDeclaration(parent)) &&
    parent.name === node
  );
}

function declarationsOf(sourceFile: ts.SourceFile, name: string): ts.Identifier[] {
  const found: ts.Identifier[] = [];
  walk(sourceFile, (node) => {
    if (ts.isIdentifier(node) && node.text === name && isDeclarationName(node)) found.push(node);
  });
  return found;
}

/** I nomi a cui un'assegnazione scrive (anche per destrutturazione). */
function assignmentTargets(target: ts.Expression, names: Set<string>): void {
  if (ts.isIdentifier(target)) names.add(target.text);
  else if (ts.isParenthesizedExpression(target)) assignmentTargets(target.expression, names);
  else if (ts.isArrayLiteralExpression(target)) {
    for (const element of target.elements) {
      assignmentTargets(ts.isSpreadElement(element) ? element.expression : element, names);
    }
  } else if (ts.isObjectLiteralExpression(target)) {
    for (const property of target.properties) {
      if (ts.isShorthandPropertyAssignment(property)) names.add(property.name.text);
      else if (ts.isPropertyAssignment(property)) assignmentTargets(property.initializer, names);
      else if (ts.isSpreadAssignment(property)) assignmentTargets(property.expression, names);
    }
  } else if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    assignmentTargets(target.left, names);
  }
}

function assignedNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  walk(sourceFile, (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      assignmentTargets(node.left, names);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      assignmentTargets(node.operand, names);
    } else if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    ) {
      assignmentTargets(node.initializer, names);
    }
  });
  return names;
}

/** Le dichiarazioni di primo livello del file, per risolvere `export default f` ed `export { f as GET }`. */
function topLevelBindings(sourceFile: ts.SourceFile): Map<string, Binding> {
  const bindings = new Map<string, Binding>();
  // Due dichiarazioni con lo stesso nome (overload compresi) non sono una forma riconosciuta.
  const bind = (name: string, binding: Binding) => bindings.set(name, bindings.has(name) ? { kind: 'other' } : binding);
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      bind(statement.name.text, statement.body !== undefined ? { kind: 'function', fn: statement } : { kind: 'other' });
    } else if (ts.isVariableStatement(statement)) {
      const isConst = isConstList(statement.declarationList);
      for (const declaration of statement.declarationList.declarations) {
        if (isConst && ts.isIdentifier(declaration.name)) {
          bind(declaration.name.text, { kind: 'const', init: declaration.initializer });
        } else {
          for (const name of bindingNames(declaration.name)) bind(name, { kind: 'other' });
        }
      }
    } else if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name !== undefined) bind(clause.name.text, { kind: 'import' });
      const named = clause?.namedBindings;
      if (named !== undefined && ts.isNamespaceImport(named)) bind(named.name.text, { kind: 'import' });
      else if (named !== undefined) for (const element of named.elements) bind(element.name.text, { kind: 'import' });
    } else if (ts.isImportEqualsDeclaration(statement)) {
      bind(statement.name.text, { kind: 'import' });
    } else if (
      (ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) &&
      statement.name !== undefined &&
      ts.isIdentifier(statement.name)
    ) {
      bind(statement.name.text, { kind: 'other' });
    }
  }
  return bindings;
}

function resolveExpression(expression: ts.Expression, wrappers: readonly string[]): Resolved {
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return { fn: expression };
  if (ts.isCallExpression(expression)) {
    if (ts.isIdentifier(expression.expression) && wrappers.includes(expression.expression.text)) {
      return { wrapper: expression.expression.text, call: expression };
    }
    return { problem: 'è il risultato di una chiamata, e non di un wrapper ammesso' };
  }
  return { problem: 'non è una funzione scritta nel file' };
}

function resolveLocal(name: string, bindings: Map<string, Binding>, wrappers: readonly string[]): Resolved {
  const binding = bindings.get(name);
  if (binding === undefined) return { problem: `${name} non è dichiarato nel file` };
  if (binding.kind === 'import') return { problem: `${name} è importato da un altro modulo` };
  if (binding.kind === 'function') return { fn: binding.fn };
  if (binding.kind === 'const' && binding.init !== undefined) return resolveExpression(binding.init, wrappers);
  return { problem: `${name} non è una funzione dichiarata con function o con const` };
}

function declaredName(statement: ts.Statement): string {
  if (
    (ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement)) &&
    statement.name !== undefined &&
    ts.isIdentifier(statement.name)
  ) {
    return statement.name.text;
  }
  return '?';
}

/** Gli export del file, con il valore risolto per quelli di valore. */
function listExports(
  sourceFile: ts.SourceFile,
  bindings: Map<string, Binding>,
  wrappers: readonly string[],
): ExportItem[] {
  const items: ExportItem[] = [];
  const reexport: Resolved = { problem: 'export … from o export *: non è una funzione scritta nel file' };
  for (const statement of sourceFile.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (statement.moduleSpecifier !== undefined) {
        const names =
          clause !== undefined && ts.isNamedExports(clause) ? clause.elements.map((e) => e.name.text) : ['*'];
        for (const name of names) items.push({ name, typeOnly: false, value: reexport });
      } else if (clause !== undefined && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          const name = element.name.text;
          if (statement.isTypeOnly || element.isTypeOnly) {
            items.push({ name, typeOnly: true });
          } else {
            const local = (element.propertyName ?? element.name).text;
            items.push({ name, typeOnly: false, local, value: resolveLocal(local, bindings, wrappers) });
          }
        }
      } else {
        items.push({ name: '*', typeOnly: false, value: { problem: 'forma di export non riconosciuta' } });
      }
    } else if (ts.isExportAssignment(statement)) {
      const expression = statement.expression;
      if (statement.isExportEquals) {
        items.push({ name: 'default', typeOnly: false, value: { problem: 'export = non è una forma riconosciuta' } });
      } else if (ts.isIdentifier(expression)) {
        const local = expression.text;
        items.push({ name: 'default', typeOnly: false, local, value: resolveLocal(local, bindings, wrappers) });
      } else {
        items.push({ name: 'default', typeOnly: false, value: resolveExpression(expression, wrappers) });
      }
    } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
      if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
        items.push({ name: isDefault ? 'default' : statement.name.text, typeOnly: true });
      } else if (ts.isFunctionDeclaration(statement)) {
        const local = statement.name?.text;
        const value: Resolved =
          statement.body !== undefined ? { fn: statement } : { problem: 'dichiarazione senza corpo (overload)' };
        items.push({ name: isDefault || local === undefined ? 'default' : local, typeOnly: false, local, value });
      } else if (ts.isVariableStatement(statement)) {
        const isConst = isConstList(statement.declarationList);
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) {
            for (const name of bindingNames(declaration.name)) {
              items.push({ name, typeOnly: false, value: { problem: 'export con destrutturazione' } });
            }
            continue;
          }
          const name = declaration.name.text;
          const value: Resolved = !isConst
            ? { problem: 'dichiarato con let o var' }
            : declaration.initializer === undefined
              ? { problem: 'dichiarato senza valore' }
              : resolveExpression(declaration.initializer, wrappers);
          items.push({ name, typeOnly: false, local: name, value });
        }
      } else {
        // Classi, enum, namespace, import = esportati: valori che non sono funzioni scritte nel file.
        const name = isDefault ? 'default' : declaredName(statement);
        items.push({ name, typeOnly: false, value: { problem: 'non è una funzione' } });
      }
    }
  }
  return items;
}

/** I problemi di un oggetto di opzioni: solo `action: '<letterale>'` e `<opzione della configurazione>: true`. */
function optionsProblems(node: ts.Expression, config: BoundaryConfig): string[] {
  if (!ts.isObjectLiteralExpression(node)) return ['le opzioni non sono un oggetto letterale'];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) {
      problems.push('opzione in una forma non ammessa (spread, chiave calcolata o tra apici, abbreviata, metodo)');
      continue;
    }
    const key = property.name.text;
    if (seen.has(key)) problems.push(`opzione ${key} ripetuta`);
    seen.add(key);
    if (key === 'action') {
      if (!ts.isStringLiteral(property.initializer)) problems.push('action non è un letterale di stringa');
    } else if (Object.hasOwn(config.options, key)) {
      if (property.initializer.kind !== ts.SyntaxKind.TrueKeyword) problems.push(`${key} non è il letterale true`);
    } else if (Object.hasOwn(config.literalOptions, key)) {
      const allowed = config.literalOptions[key] ?? [];
      if (!ts.isStringLiteral(property.initializer) || !allowed.includes(property.initializer.text)) {
        problems.push(`${key} non è uno dei letterali ammessi (${allowed.join(', ')})`);
      }
    } else {
      problems.push(`opzione sconosciuta: ${key}`);
    }
  }
  return problems;
}

/** Vero se un parametro esegue codice prima del corpo (valori predefiniti con chiamate o await) o ha chiavi calcolate. */
function parameterRunsCode(parameter: ts.ParameterDeclaration): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isYieldExpression(node) ||
      ts.isComputedPropertyName(node)
    ) {
      found = true;
    }
  };
  walk(parameter.name, visit);
  if (parameter.initializer !== undefined) walk(parameter.initializer, visit);
  return found;
}

/** La chiamata di controllo, se l'istruzione è `await <guard>(…);` o `const <x> = await <guard>(…);`. */
function guardCallOf(
  statement: ts.Statement | undefined,
  name: string,
): { call: ts.CallExpression; variable?: string } | undefined {
  const awaited = (expression: ts.Expression | undefined) =>
    expression !== undefined &&
    ts.isAwaitExpression(expression) &&
    ts.isCallExpression(expression.expression) &&
    isIdentifierNamed(expression.expression.expression, name)
      ? expression.expression
      : undefined;
  if (statement === undefined) return undefined;
  if (ts.isExpressionStatement(statement)) {
    const call = awaited(statement.expression);
    return call === undefined ? undefined : { call };
  }
  if (
    ts.isVariableStatement(statement) &&
    isConstList(statement.declarationList) &&
    statement.declarationList.declarations.length === 1
  ) {
    const declaration = statement.declarationList.declarations[0]!;
    const call = awaited(declaration.initializer);
    if (call !== undefined && ts.isIdentifier(declaration.name)) return { call, variable: declaration.name.text };
  }
  return undefined;
}

/**
 * I nomi legati da `const <nome o { a, b: c }> = await <p>` o `= await <p>.params`, con <p> fra i parametri;
 * undefined se l'istruzione non ha questa forma.
 */
function paramsDeclarationNames(statement: ts.Statement, params: ReadonlySet<string>): string[] | undefined {
  if (!ts.isVariableStatement(statement) || !isConstList(statement.declarationList)) return undefined;
  const names: string[] = [];
  for (const declaration of statement.declarationList.declarations) {
    const init = declaration.initializer;
    if (init === undefined || !ts.isAwaitExpression(init)) return undefined;
    const target = init.expression;
    const fromParameter = ts.isIdentifier(target)
      ? params.has(target.text)
      : ts.isPropertyAccessExpression(target) &&
        target.questionDotToken === undefined &&
        ts.isIdentifier(target.expression) &&
        params.has(target.expression.text) &&
        target.name.text === 'params';
    if (!fromParameter) return undefined;
    if (ts.isIdentifier(declaration.name)) {
      names.push(declaration.name.text);
    } else if (ts.isObjectBindingPattern(declaration.name)) {
      for (const element of declaration.name.elements) {
        const plain =
          element.dotDotDotToken === undefined &&
          element.initializer === undefined &&
          ts.isIdentifier(element.name) &&
          (element.propertyName === undefined || ts.isIdentifier(element.propertyName));
        if (!plain || !ts.isIdentifier(element.name)) return undefined;
        names.push(element.name.text);
      }
    } else {
      return undefined;
    }
  }
  return names;
}

/** Vero se l'istruzione è `if (<x> instanceof Response) return <x>;`, anche con le graffe, senza else. */
function isResponseCheck(statement: ts.Statement | undefined, variable: string): boolean {
  if (statement === undefined || !ts.isIfStatement(statement) || statement.elseStatement !== undefined) return false;
  const condition = statement.expression;
  if (
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword ||
    !isIdentifierNamed(condition.left, variable) ||
    !isIdentifierNamed(condition.right, 'Response')
  ) {
    return false;
  }
  const then = statement.thenStatement;
  const returned = ts.isBlock(then) ? (then.statements.length === 1 ? then.statements[0] : undefined) : then;
  return (
    returned !== undefined &&
    ts.isReturnStatement(returned) &&
    returned.expression !== undefined &&
    isIdentifierNamed(returned.expression, variable)
  );
}

/** Il problema dell'import della chiamata di controllo: uno solo, per nome, senza alias, di valore e mai ridichiarato. */
function guardImportProblem(sourceFile: ts.SourceFile, guard: Boundary['guard']): string | undefined {
  const imports = sourceFile.statements
    .filter(ts.isImportDeclaration)
    .filter(
      (statement) => moduleName(statement) === guard.module && statement.importClause?.phaseModifier === undefined,
    )
    .flatMap((statement) => {
      const named = statement.importClause?.namedBindings;
      return named !== undefined && ts.isNamedImports(named)
        ? named.elements.filter((e) => e.name.text === guard.name && e.propertyName === undefined && !e.isTypeOnly)
        : [];
    });
  if (imports.length !== 1) return `${guard.name} non è importata con import { ${guard.name} } from '${guard.module}'`;
  if (declarationsOf(sourceFile, guard.name).length !== 1) return `${guard.name} è dichiarata di nuovo nel file`;
  return undefined;
}

/** Le regole (c) sul corpo di un punto d'ingresso scritto nel file. */
function bodyProblems(context: EntryContext, label: string, kind: EntryKind, fn: ts.FunctionLikeDeclaration): string[] {
  const problems: string[] = [];
  const guard = context.boundary.guard.name;
  const fail = (why: string) => problems.push(`${context.file}: (c) ${label}: ${why}`);
  if (fn.body === undefined || !ts.isBlock(fn.body)) {
    fail('il corpo non è un blocco di istruzioni');
    return problems;
  }
  if (context.guardProblem !== undefined) fail(context.guardProblem);
  const params = new Set<string>();
  for (const parameter of fn.parameters) {
    for (const name of bindingNames(parameter.name)) params.add(name);
    if (parameterRunsCode(parameter)) {
      fail('un parametro ha un valore predefinito con una chiamata o un await, o una chiave calcolata');
    }
  }
  const statements = fn.body.statements;
  const start = directives(statements).length;
  const guardIndex = statements.findIndex((statement, index) => index >= start && guardCallOf(statement, guard));
  if (guardIndex === -1) {
    fail(`manca await ${guard}(…) fra le istruzioni di primo livello del corpo`);
    return problems;
  }
  const names = new Set(params);
  for (const statement of statements.slice(start, guardIndex)) {
    const bound = kind === 'action' ? undefined : paramsDeclarationNames(statement, params);
    if (bound === undefined) {
      fail(`prima di ${guard} c'è un'istruzione non ammessa`);
    } else {
      for (const name of bound) names.add(name);
    }
  }
  const { call, variable } = guardCallOf(statements[guardIndex], guard)!;
  const args = call.arguments;
  if (call.questionDotToken !== undefined || call.typeArguments !== undefined) {
    fail(`${guard} chiamata con ?. o con argomenti di tipo`);
  }
  if (args.some((arg) => ts.isSpreadElement(arg))) fail(`${guard} con argomenti con lo spread`);
  let request: ts.Expression | undefined;
  if (context.boundary.calls === 'admin') {
    // requireAdmin() in pagine e azioni; requireAdmin(request) nelle route.*, con il primo parametro del metodo.
    if (kind === 'route' ? args.length !== 1 : args.length !== 0) {
      fail(
        `${guard} ha ${args.length} argomenti: uno (la richiesta) nelle route.*, nessuno nelle pagine e nelle azioni`,
      );
    }
    request = kind === 'route' ? args[0] : undefined;
  } else {
    if (kind === 'route' ? args.length !== 3 : args.length < 1 || args.length > 2) {
      fail(`${guard} ha ${args.length} argomenti: tre nelle route.*, uno o due nelle pagine e nelle azioni`);
    }
    const [first, options, third] = args;
    if (first === undefined || !ts.isIdentifier(first) || !names.has(first.text)) {
      fail('il primo argomento non è un parametro, un nome destrutturato da un parametro o una const di await params');
    }
    if (options !== undefined) for (const problem of optionsProblems(options, context.config)) fail(problem);
    request = third;
  }
  if (kind === 'route') {
    const firstParameter = fn.parameters[0];
    if (
      request === undefined ||
      firstParameter === undefined ||
      !ts.isIdentifier(firstParameter.name) ||
      !isIdentifierNamed(request, firstParameter.name.text)
    ) {
      fail(
        context.boundary.calls === 'admin'
          ? 'l’argomento non è il primo parametro del metodo'
          : 'il terzo argomento non è il primo parametro del metodo',
      );
    }
    if (variable === undefined) fail(`nelle route.* il risultato di ${guard} va in una const`);
    else if (!isResponseCheck(statements[guardIndex + 1], variable)) {
      fail(`dopo ${guard} manca subito if (${variable} instanceof Response) return ${variable};`);
    }
    if (context.responseRedeclared) fail('Response è dichiarato nel file');
  }
  return problems;
}

function entryProblems(context: EntryContext, entry: Entry): string[] {
  const { value } = entry;
  if ('problem' in value) return [`${context.file}: (b) ${entry.label}: ${value.problem}`];
  if (entry.local !== undefined && context.assigned.has(entry.local)) {
    return [`${context.file}: (b) ${entry.label}: ${entry.local} viene riassegnato nel file`];
  }
  if ('wrapper' in value) return wrapperProblems(context, entry, value);
  return bodyProblems(context, entry.label, hasUseServer(value.fn) ? 'action' : entry.kind, value.fn);
}

/**
 * Le regole (c) su un punto d'ingresso definito con un wrapper dei moduli (MOD-T03): l'import per nome, senza alias, dal
 * modulo dei wrapper; il wrapper del tipo del punto d'ingresso; due argomenti, un codice del registro come letterale di
 * stringa e una funzione scritta lì.
 */
function wrapperProblems(
  context: EntryContext,
  entry: Entry,
  value: { wrapper: string; call: ts.CallExpression },
): string[] {
  const problems: string[] = [];
  const fail = (why: string) => problems.push(`${context.file}: (c) ${entry.label}: ${why}`);
  const modules = context.boundary.modules;
  if (modules === undefined) {
    fail(`${value.wrapper}: la configurazione non indica il modulo dei wrapper`);
    return problems;
  }
  const importProblem = guardImportProblem(context.sourceFile, { name: value.wrapper, module: modules.wrapperModule });
  if (importProblem !== undefined) fail(importProblem);
  const kind = WRAPPER_KINDS[value.wrapper];
  if (kind !== undefined && kind !== entry.kind) {
    fail(`${value.wrapper} non è il wrapper di un punto d'ingresso di tipo ${entry.kind}`);
  }
  const args = value.call.arguments;
  if (args.length !== 2) fail(`${value.wrapper} vuole due argomenti: il codice del modulo e la funzione`);
  const [code, handler] = args;
  if (code === undefined || !ts.isStringLiteral(code)) {
    fail(`il primo argomento di ${value.wrapper} non è un letterale di stringa`);
  } else if (!modules.codes.includes(code.text)) {
    fail(`${code.text} non è un modulo del registro`);
  }
  if (handler === undefined || !(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) {
    fail(`il secondo argomento di ${value.wrapper} non è una funzione scritta lì`);
  }
  return problems;
}

/** Gli indirizzi da cui il file importa: import, export … from, import() con un letterale. */
function importedSpecifiers(sourceFile: ts.SourceFile): string[] {
  const found: string[] = [];
  walk(sourceFile, (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      if (ts.isStringLiteral(node.moduleSpecifier)) found.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [first] = node.arguments;
      if (first !== undefined && ts.isStringLiteralLike(first)) found.push(first.text);
    }
  });
  return found;
}

/** Il codice del modulo in cui arriva l'indirizzo importato dal file, se è un modulo del registro. */
function importedModuleCode(file: string, specifier: string, codes: readonly string[]): string | undefined {
  let path: string | undefined;
  if (specifier.startsWith('@/')) path = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith('./') || specifier.startsWith('../')) path = posix.join(folderOf(file), specifier);
  if (path === undefined || !path.startsWith('src/modules/')) return undefined;
  const code = path.slice('src/modules/'.length).split('/')[0];
  return code !== undefined && codes.includes(code) ? code : undefined;
}

/** Perché il file è un file di un modulo (regola (h)), oppure undefined. */
function moduleFileReason(file: string, sourceFile: ts.SourceFile, boundary: Boundary): string | undefined {
  const modules = boundary.modules;
  if (modules === undefined) return undefined;
  const rest = file.slice(boundary.folder.length);
  const folder = rest.includes('/') ? rest.slice(0, rest.indexOf('/')) : undefined;
  if (folder !== undefined && modules.codes.includes(folder) && !modules.platformFolders.includes(folder)) {
    return `sta nella cartella del modulo ${folder}`;
  }
  for (const specifier of importedSpecifiers(sourceFile)) {
    const code = importedModuleCode(file, specifier, modules.codes);
    if (code !== undefined) return `importa dal modulo ${code} (${specifier})`;
  }
  return undefined;
}

/** Le regole (b) e (c): i punti d'ingresso di un file di una cartella scansionata. */
function entryPoints(
  file: string,
  sourceFile: ts.SourceFile,
  config: BoundaryConfig,
  boundary: Boundary,
  exportItems: ExportItem[],
  fileUsesServer: boolean,
  serverFunctions: ts.FunctionLikeDeclaration[],
): Scan {
  const violations: string[] = [];
  const entries: string[] = [];
  const kind = isNamed(file, 'page') ? 'page' : isNamed(file, 'route') ? 'route' : undefined;
  const found: Entry[] = [];
  if (kind !== undefined && fileUsesServer) violations.push(`${file}: (b) 'use server' nel prologo di un ${kind}.*`);
  if (kind === 'page' && !exportItems.some((item) => item.name === 'default')) {
    violations.push(`${file}: (b) page.* senza export predefinito`);
  }
  for (const item of exportItems) {
    if (item.typeOnly) continue;
    const isEntry =
      kind === 'page' ? item.name === 'default' : kind === 'route' ? HTTP_METHODS.has(item.name) : fileUsesServer;
    if (isEntry) {
      found.push({ label: item.name, kind: kind ?? 'action', value: item.value, local: item.local });
    } else if (kind !== undefined && !SEGMENT_OPTIONS.has(item.name)) {
      violations.push(`${file}: (b) export ${item.name} non ammesso in un ${kind}.*`);
    }
  }
  const seen = new Set(found.flatMap((entry) => ('fn' in entry.value ? [entry.value.fn] : [])));
  for (const fn of serverFunctions) {
    if (!seen.has(fn)) found.push({ label: functionLabel(sourceFile, fn), kind: 'action', value: { fn } });
  }
  const context: EntryContext = {
    file,
    sourceFile,
    config,
    boundary,
    guardProblem: guardImportProblem(sourceFile, boundary.guard),
    responseRedeclared: declarationsOf(sourceFile, 'Response').length > 0,
    assigned: assignedNames(sourceFile),
  };
  const moduleFile = moduleFileReason(file, sourceFile, boundary);
  for (const entry of found) {
    const problems = entryProblems(context, entry);
    if (moduleFile !== undefined && 'fn' in entry.value) {
      problems.push(`${file}: (h) ${entry.label}: il file ${moduleFile}, ma il punto d'ingresso non usa un wrapper`);
    }
    if (problems.length === 0) entries.push(`${file}#${entry.label}`);
    violations.push(...problems);
  }
  if (moduleFile !== undefined) {
    for (const fn of serverFunctions) {
      const label = functionLabel(sourceFile, fn);
      const message = `${file}: (h) ${label}: il file ${moduleFile}, ma ha una funzione con 'use server' nel corpo`;
      if (!violations.includes(message)) violations.push(message);
    }
  }
  return { violations, entries };
}

/** Vero se l'identificatore è usato in una forma che la regola (e) riconosce. */
function isRecognizedReference(node: ts.Identifier, module: string): boolean {
  const parent = node.parent;
  if (ts.isImportSpecifier(parent)) {
    const declaration = parent.parent.parent.parent;
    return (
      parent.name === node &&
      parent.propertyName === undefined &&
      ts.isImportDeclaration(declaration) &&
      moduleName(declaration) === module
    );
  }
  if (ts.isCallExpression(parent)) return parent.expression === node;
  if (ts.isPropertyAccessExpression(parent)) {
    return parent.name === node && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
  }
  let outer: ts.Node = parent;
  while (ts.isQualifiedName(outer)) outer = outer.parent;
  return ts.isTypeQueryNode(outer);
}

/** La regola (e) sulle chiamate di requireShopAccess e resolveShopAccess (fuori da access.ts). */
function accessCallViolations(file: string, sourceFile: ts.SourceFile, config: BoundaryConfig): string[] {
  const found: string[] = [];
  const names = new Set([SHOP_GUARD.name, RESOLVE]);
  walk(sourceFile, (node) => {
    if (ts.isStringLiteralLike(node) && names.has(node.text)) {
      found.push(`${file}: (e) il nome ${node.text} in un letterale`);
    }
    if (ts.isIdentifier(node) && names.has(node.text) && !isRecognizedReference(node, SHOP_GUARD.module)) {
      found.push(`${file}: (e) ${node.text} in una forma non riconosciuta (alias, valore, export, altro modulo)`);
    }
    if (!ts.isCallExpression(node)) return;
    const callee = ts.isIdentifier(node.expression)
      ? node.expression.text
      : ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : undefined;
    if (callee === undefined || !names.has(callee)) return;
    if (node.arguments.some((arg) => ts.isSpreadElement(arg))) found.push(`${file}: (e) ${callee} con lo spread`);
    const options = node.arguments[callee === RESOLVE ? 2 : 1];
    if (options !== undefined) {
      for (const problem of optionsProblems(options, config)) found.push(`${file}: (e) ${callee}: ${problem}`);
    }
    if (callee === RESOLVE && file.startsWith('src/app/') && node.arguments.length > 2) {
      found.push(`${file}: (e) ${RESOLVE} con più di due argomenti in src/app/`);
    }
  });
  return found;
}

/** La regola (g) sulle uscite in un layout.* o template.* sotto src/app/x-gestione/. */
function layoutViolations(file: string, sourceFile: ts.SourceFile): string[] {
  const found: string[] = [];
  const exitsOf = (module: string | undefined) =>
    module !== undefined && Object.hasOwn(LAYOUT_EXITS, module) ? LAYOUT_EXITS[module] : undefined;
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const exits = exitsOf(moduleName(statement));
      if (exits === undefined) continue;
      const clause = statement.importClause;
      const named = clause?.namedBindings;
      if (clause?.name !== undefined || (named !== undefined && ts.isNamespaceImport(named))) {
        found.push(`${file}: (g) import predefinito o di tutto il modulo ${moduleName(statement)}`);
      } else if (named !== undefined) {
        for (const element of named.elements) {
          const imported = (element.propertyName ?? element.name).text;
          if (exits.includes(imported)) found.push(`${file}: (g) importa ${imported}`);
        }
      }
    } else if (ts.isExportDeclaration(statement)) {
      const exits = exitsOf(moduleName(statement));
      if (exits === undefined) continue;
      const clause = statement.exportClause;
      if (clause === undefined || !ts.isNamedExports(clause)) {
        found.push(`${file}: (g) export * da ${moduleName(statement)}`);
      } else {
        for (const element of clause.elements) {
          const imported = (element.propertyName ?? element.name).text;
          if (exits.includes(imported)) found.push(`${file}: (g) esporta ${imported}`);
        }
      }
    }
  }
  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    const name = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : undefined;
    if (name !== undefined && LAYOUT_EXIT_NAMES.has(name)) found.push(`${file}: (g) chiama ${name}`);
    if (callee.kind === ts.SyntaxKind.ImportKeyword || isIdentifierNamed(callee, 'require')) {
      const [argument] = node.arguments;
      if (argument === undefined || !ts.isStringLiteralLike(argument) || exitsOf(argument.text) !== undefined) {
        found.push(`${file}: (g) import dinamico che il rilevatore non riconosce`);
      }
    }
  });
  return found;
}

/** Le regole sul percorso, per ogni file di src/: (a) e i file di (f). */
function pathViolations(file: string): string[] {
  const found: string[] = [];
  const inShopRoot = file.startsWith(SHOP_ROOT);
  if (inShopRoot && !file.startsWith(SHOP_FOLDER)) found.push(`${file}: (a) file in ${SHOP_ROOT} fuori da [slug]/`);
  if (isNamed(file, 'loading') && (folderOf(file) === 'src/app/' || inShopRoot)) {
    found.push(`${file}: (f) loading.* sopra le pagine del gestionale`);
  }
  if (inShopRoot && isNamed(file, 'default')) found.push(`${file}: (f) default.* sotto ${SHOP_ROOT}`);
  if (inShopRoot && METADATA_FILE.test(baseName(file))) found.push(`${file}: (f) file di metadati sotto ${SHOP_ROOT}`);
  return found;
}

/** Le regole sul testo, commenti compresi, per ogni file di src/: le opzioni di (e) e Suspense di (g). */
function textViolations(file: string, text: string, config: BoundaryConfig): string[] {
  const found: string[] = [];
  for (const [option, places] of Object.entries(config.options)) {
    if (text.includes(option) && !isUnder(file, places)) {
      found.push(`${file}: (e) ${option} fuori dai file e dalle cartelle ammessi`);
    }
  }
  const ancestorLayout =
    isNamed(file, 'layout', 'template') && (folderOf(file) === 'src/app/' || file.startsWith(SHOP_ROOT));
  if (ancestorLayout && text.includes('Suspense')) {
    found.push(`${file}: (g) Suspense in un layout o template sopra le pagine del gestionale`);
  }
  return found;
}

/** Il rilevatore: funzione pura sul percorso (dalla radice, con le barre in avanti) e sul testo di un file di src/. */
function scanFile(file: string, text: string, config: BoundaryConfig = CONFIG): Scan {
  const violations = [...pathViolations(file), ...textViolations(file, text, config)];
  const entries: string[] = [];
  const boundary = boundaryOf(file, config);
  const inScanned = boundary !== undefined;
  const checked = boundary !== undefined && !boundary.exemptFiles.includes(file);
  if (!SOURCE_FILES.test(file)) {
    if (checked && isNamed(file, 'page', 'route')) {
      violations.push(`${file}: (b) punto d'ingresso con un'estensione che il rilevatore non legge`);
    }
    return { violations, entries };
  }
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const fileUsesServer = directives(sourceFile.statements).includes('use server');
  const serverFunctions: ts.FunctionLikeDeclaration[] = [];
  walk(sourceFile, (node) => {
    if (isFunctionLike(node) && hasUseServer(node)) serverFunctions.push(node);
  });
  if (!inScanned) {
    const where = config.boundaries.map((scanned) => scanned.folder).join(', ');
    if (fileUsesServer) violations.push(`${file}: (d) 'use server' nel prologo del file fuori da ${where}`);
    for (const fn of serverFunctions) {
      violations.push(`${file}: (d) 'use server' in ${functionLabel(sourceFile, fn)} fuori da ${where}`);
    }
  }
  if (file !== ACCESS_FILE) violations.push(...accessCallViolations(file, sourceFile, config));
  const exportItems = listExports(sourceFile, topLevelBindings(sourceFile), boundary?.wrappers ?? []);
  if (file.startsWith(SHOP_ROOT)) {
    for (const item of exportItems) {
      if (item.typeOnly) continue;
      if (FORBIDDEN_EXPORTS.has(item.name)) violations.push(`${file}: (f) export ${item.name} sotto ${SHOP_ROOT}`);
      if (item.name === '*') violations.push(`${file}: (f) export * sotto ${SHOP_ROOT}`);
    }
    if (isNamed(file, 'layout', 'template')) violations.push(...layoutViolations(file, sourceFile));
  }
  if (checked) {
    const result = entryPoints(file, sourceFile, config, boundary, exportItems, fileUsesServer, serverFunctions);
    violations.push(...result.violations);
    entries.push(...result.entries);
  }
  return { violations, entries };
}

/** Tutti i file di src/ (anche quelli che non sono sorgenti: un file di metadati può essere un'immagine). */
function srcFiles(): string[] {
  const srcRoot = join(root, 'src');
  return readdirSync(srcRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `src/${relative(srcRoot, join(entry.parentPath, entry.name)).split(sep).join('/')}`)
    .sort();
}

// Sorgenti finti: una pagina, una route e un modulo di azioni corretti, da cui i casi rifiutati cambiano una parte.
const PAGE = `${SHOP_FOLDER}membri/page.tsx`;
const ROUTE = `${SHOP_FOLDER}api/prova/route.ts`;
const ACTIONS = `${SHOP_FOLDER}membri/actions.ts`;
const IMPORT = "import { requireShopAccess } from '@/server/auth/access';\n";
const PAGE_PARAMS = '{ params }: { params: Promise<{ slug: string }> }';
const ROUTE_PARAMS = 'request: Request, { params }: { params: Promise<{ slug: string }> }';
const ACTION_PARAMS = 'slug: string, state: unknown, formData: FormData';
const PAGE_BODY =
  "const { slug } = await params;\nconst ctx = await requireShopAccess(slug, { action: 'members.view' });\nreturn ctx.role;";
const ROUTE_BODY =
  "const { slug } = await params;\nconst access = await requireShopAccess(slug, { action: 'data.export' }, request);\n" +
  'if (access instanceof Response) return access;\nreturn Response.json({ role: access.role });';
const ACTION_BODY =
  "const ctx = await requireShopAccess(slug, { action: 'members.manage' });\nreturn { ok: ctx.role === 'owner' };";

const page = (body: string, signature = PAGE_PARAMS, imports = IMPORT) =>
  `${imports}export default async function Page(${signature}) {\n${body}\n}\n`;
const route = (body: string, signature = ROUTE_PARAMS, imports = IMPORT) =>
  `${imports}export async function GET(${signature}) {\n${body}\n}\n`;
const action = (body: string, signature = ACTION_PARAMS) =>
  `'use server';\n${IMPORT}export async function save(${signature}) {\n${body}\n}\n`;
const layout = (imports: string, body = 'return children;') =>
  `${imports}export default async function ShopLayout({ children }: { children: React.ReactNode }) {\n${body}\n}\n`;

/** Un sorgente rifiutato: il file, il testo e la lettera della regola che deve scattare. */
type Rejected = [file: string, source: string, rule: string];

function expectRejected(cases: readonly Rejected[], config: BoundaryConfig = CONFIG): void {
  for (const [file, source, rule] of cases) {
    const { violations } = scanFile(file, source, config);
    expect(violations, `${file}\n${source}`).toEqual(
      expect.arrayContaining([expect.stringContaining(`${file}: (${rule}) `)]),
    );
  }
}

function expectAccepted(cases: readonly [file: string, source: string][], config: BoundaryConfig = CONFIG): void {
  for (const [file, source] of cases) {
    expect(scanFile(file, source, config).violations, `${file}\n${source}`).toEqual([]);
  }
}

describe('rilevatore: forme ammesse', () => {
  it('NEG-007: ammette una pagina con ({ params }) e const { slug } = await params, con props.params, una rinomina, le opzioni di segmento e i tipi', () => {
    const home = `${SHOP_FOLDER}page.tsx`;
    const closed = `${SHOP_FOLDER}chiuso/page.tsx`;
    const settings = `${SHOP_FOLDER}impostazioni/page.tsx`;
    const pages: [string, string][] = [
      [PAGE, page(PAGE_BODY)],
      [
        home,
        `${IMPORT}export const dynamic = 'force-dynamic';\nexport const metadata = { title: 'Negozio' };\n` +
          'export type Props = { params: Promise<{ slug: string }> };\n' +
          'export default async function ShopHome(props: Props) {\n' +
          '  const { slug: shopSlug } = await props.params;\n  const ctx = await requireShopAccess(shopSlug);\n' +
          '  return <h1>{ctx.shop.name}</h1>;\n}\n',
      ],
      [
        closed,
        `${IMPORT}const ClosedPage = async (${PAGE_PARAMS}) => {\n  const { slug } = await params;\n` +
          '  await requireShopAccess(slug, { allowClosed: true });\n  return <h1>Negozio chiuso</h1>;\n};\n' +
          'export default ClosedPage;\n',
      ],
      [
        settings,
        `'use strict';\n${IMPORT}const Settings = async function (props: { params: Promise<{ slug: string }> }) {\n` +
          '  const awaited = await props.params;\n  await requireShopAccess(awaited.slug);\n  return null;\n};\n' +
          'export { Settings as default };\n',
      ],
    ];
    for (const [file, source] of pages.slice(0, 3)) {
      expect(scanFile(file, source), source).toEqual({ violations: [], entries: [`${file}#default`] });
    }
    // export { … as default } si risolve nella function expression locale, che poi si controlla: qui la violazione è
    // di (c) (il primo argomento non è un nome legato da await params), non di (b).
    expect(scanFile(settings, pages[3]![1]).violations).toEqual([
      expect.stringContaining(`${settings}: (c) default: il primo argomento`),
    ]);
  });

  it('NEG-007 OPS-030 OPS-022: ammette loginNext con uno dei letterali ammessi, nelle pagine /esporta (con allowClosed) e /registro', () => {
    expectAccepted([
      [
        `${SHOP_FOLDER}esporta/page.tsx`,
        page(
          "const { slug } = await params;\nconst ctx = await requireShopAccess(slug, { action: 'data.export', allowClosed: true, loginNext: '/esporta' });\nreturn ctx.role;",
        ),
      ],
      [
        `${SHOP_FOLDER}registro/page.tsx`,
        page(
          "const { slug } = await params;\nconst ctx = await requireShopAccess(slug, { action: 'audit.view', loginNext: '/registro' });\nreturn ctx.role;",
        ),
      ],
    ]);
  });

  it('NEG-007 OPS-030: (c) rifiuta loginNext che non è uno dei letterali ammessi: un altro percorso, un template, una variabile, true, il percorso intero', () => {
    const moduleLevel = "const NEXT = '/esporta';\n";
    const values = ["'/altro'", '`/esporta`', 'NEXT', 'true', "'/n/negozio-a/esporta'", "'/Esporta'", "''"];
    expectRejected(
      values.map((value): Rejected => [
        `${SHOP_FOLDER}esporta/page.tsx`,
        `${moduleLevel}${page(`const { slug } = await params;\nawait requireShopAccess(slug, { action: 'data.export', loginNext: ${value} });\nreturn null;`)}`,
        'c',
      ]),
    );
  });

  it('NEG-007: ammette una route con (request, { params }), la const seguita subito dal controllo instanceof Response, anche con le graffe e con export { f as POST }', () => {
    const exportsRoute = `${SHOP_FOLDER}api/exports/route.ts`;
    const source =
      `${IMPORT}export const runtime = 'nodejs';\n` +
      'async function handler(request: Request, context: { params: Promise<{ slug: string }> }) {\n' +
      '  const { slug } = await context.params;\n' +
      "  const access = await requireShopAccess(slug, { action: 'data.export', allowClosed: true }, request);\n" +
      '  if (access instanceof Response) {\n    return access;\n  }\n  return Response.json({ role: access.role });\n}\n' +
      'export { handler as POST, handler as DELETE };\n';
    expect(scanFile(ROUTE, route(ROUTE_BODY))).toEqual({ violations: [], entries: [`${ROUTE}#GET`] });
    expect(scanFile(exportsRoute, source)).toEqual({
      violations: [],
      entries: [`${exportsRoute}#POST`, `${exportsRoute}#DELETE`],
    });
  });

  it("NEG-007: ammette un'azione con 'use server' nel prologo del file, anche dopo 'use strict' e con le virgolette doppie, e le funzioni e i metodi con 'use server' nel prologo del corpo", () => {
    const actions =
      `'use strict';\n"use server";\n${IMPORT}export type State = null | { ok: boolean };\n` +
      `export async function save(slug: string, state: State, formData: FormData) {\n${ACTION_BODY}\n}\n` +
      'export const remove = async function (slug: string) {\n  await requireShopAccess(slug);\n  return null;\n};\n' +
      "const archive = async (slug: string) => {\n  await requireShopAccess(slug, { action: 'settings.manage' });\n};\n" +
      'export { archive };\n';
    expect(scanFile(ACTIONS, actions)).toEqual({
      violations: [],
      entries: [`${ACTIONS}#save`, `${ACTIONS}#remove`, `${ACTIONS}#archive`],
    });

    const settings = `${SHOP_FOLDER}impostazioni/page.tsx`;
    const inline =
      `${IMPORT}const commands = {\n  async rename(slug: string) {\n    'use server';\n` +
      "    await requireShopAccess(slug, { action: 'settings.manage' });\n  },\n};\n" +
      'class Commands {\n  static async close(slug: string) {\n    "use strict";\n    "use server";\n' +
      '    await requireShopAccess(slug);\n  }\n}\n' +
      `export default async function Page(${PAGE_PARAMS}) {\n  const { slug } = await params;\n` +
      "  await requireShopAccess(slug);\n  async function publish(target: string) {\n    'use server';\n" +
      '    await requireShopAccess(target);\n  }\n  return [commands, Commands, publish].length;\n}\n';
    const scan = scanFile(settings, inline);
    expect(scan.violations).toEqual([]);
    expect(scan.entries).toEqual([
      `${settings}#default`,
      `${settings}#rename`,
      `${settings}#close`,
      `${settings}#publish`,
    ]);
  });

  it('NEG-007: ammette allowClosed in access.ts e nelle tre cartelle, resolveShopAccess(await headers(), slug) in un layout, le opzioni letterali fuori da src/app/ e Suspense o loading.* lontano dal gestionale', () => {
    expectAccepted([
      [
        ACCESS_FILE,
        'export async function resolveShopAccess(headers: Headers, slug: string, options: { allowClosed?: boolean } = {}) {\n' +
          '  return options.allowClosed === true ? slug : headers;\n}\n' +
          'export async function requireShopAccess(slug: string, options: object, request: Request) {\n' +
          '  return resolveShopAccess(request.headers, slug, options);\n}\n',
      ],
      [
        `${SHOP_FOLDER}esporta/page.tsx`,
        page('const { slug } = await params;\nawait requireShopAccess(slug, { allowClosed: true });\nreturn null;'),
      ],
      [
        `${SHOP_FOLDER}api/exports/[id]/route.ts`,
        route(ROUTE_BODY.replace("{ action: 'data.export' }", '{ allowClosed: true }')),
      ],
      [
        `${SHOP_FOLDER}layout.tsx`,
        "import Link from 'next/link';\nimport { headers } from 'next/headers';\n" +
          "import { resolveShopAccess } from '@/server/auth/access';\n" +
          'export default async function ShopLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {\n' +
          '  const { slug } = await params;\n  const access = await resolveShopAccess(await headers(), slug);\n' +
          '  return <>{access.ok ? <nav>{access.ctx.shop.name}</nav> : null}<Link href="/n">I tuoi negozi</Link>{children}</>;\n}\n',
      ],
      [
        'src/server/modules/route.ts',
        `${IMPORT}export function guard(slug: string, request: Request) {\n` +
          "  return requireShopAccess(slug, { action: 'billing.view' }, request);\n}\n" +
          'export type Guard = ReturnType<typeof requireShopAccess>;\n',
      ],
      ['src/app/x-app/loading.tsx', 'export default function Loading() {\n  return null;\n}\n'],
      [
        'src/app/x-app/layout.tsx',
        "import { Suspense } from 'react';\n" + layout('', 'return <Suspense>{children}</Suspense>;'),
      ],
      [
        `${SHOP_FOLDER}membri/members-panel.tsx`,
        "'use client';\nimport { Suspense } from 'react';\nexport function Panel() {\n  return <Suspense>…</Suspense>;\n}\n",
      ],
      [`${SHOP_FOLDER}membri/iconography.tsx`, 'export const iconography = 1;\n'],
      [`${SHOP_FOLDER}.gitkeep`, ''],
      ['src/server/frasi.ts', "console.log('prima');\n'use server';\nexport const phrase = 'use server';\n"],
    ]);
  });

  it('OPS-048 BIL-003: ammette allowTermsPending in access.ts, nella pagina e nell’azione delle condizioni (anche con terms.accept) e nella route del portale (con billing.manage)', () => {
    expectAccepted([
      [
        ACCESS_FILE,
        'export async function resolveShopAccess(headers: Headers, slug: string, options: { allowTermsPending?: boolean } = {}) {\n' +
          '  return options.allowTermsPending === true ? slug : headers;\n}\n',
      ],
      [
        `${SHOP_FOLDER}condizioni/page.tsx`,
        page(
          'const { slug } = await params;\nconst ctx = await requireShopAccess(slug, { allowTermsPending: true });\nreturn ctx.role;',
        ),
      ],
      [
        `${SHOP_FOLDER}condizioni/actions.ts`,
        action(
          "const ctx = await requireShopAccess(slug, { action: 'terms.accept', allowTermsPending: true });\nreturn { ok: ctx.role === 'owner' };",
        ),
      ],
      [
        `${SHOP_FOLDER}condizioni/terms-form.tsx`,
        "'use client';\n// La pagina chiama requireShopAccess con allowTermsPending.\nexport function TermsForm() {\n  return null;\n}\n",
      ],
      [
        `${SHOP_FOLDER}api/billing/portal/route.ts`,
        route(ROUTE_BODY.replace("{ action: 'data.export' }", "{ action: 'billing.manage', allowTermsPending: true }")),
      ],
    ]);
  });
});

describe('rilevatore: forme rifiutate', () => {
  it('NEG-007: (a) rifiuta ogni file in src/app/x-gestione/ fuori da [slug]/', () => {
    expectRejected([
      [`${SHOP_ROOT}page.tsx`, page(PAGE_BODY), 'a'],
      [`${SHOP_ROOT}altro/page.tsx`, page(PAGE_BODY), 'a'],
      [`${SHOP_ROOT}[negozio]/page.tsx`, page(PAGE_BODY), 'a'],
      [`${SHOP_ROOT}[slug]-vecchio/route.ts`, route(ROUTE_BODY), 'a'],
      [`${SHOP_ROOT}helpers.ts`, 'export const x = 1;\n', 'a'],
      [`${SHOP_ROOT}logo.png`, '', 'a'],
    ]);
  });

  it("NEG-007: (b) rifiuta punti d'ingresso che non sono funzioni scritte nel file e gli export non ammessi di page.*, route.* e dei moduli 'use server'", () => {
    expectRejected([
      [PAGE, `${IMPORT}export async function Page() {\n  return null;\n}\n`, 'b'],
      [PAGE, "import Page from './altra-pagina';\nexport default Page;\n", 'b'],
      [PAGE, "import { Page } from './altra-pagina';\nexport { Page as default };\n", 'b'],
      [PAGE, "export { default } from './altra-pagina';\n", 'b'],
      [PAGE, `export * from './altra-pagina';\n${page(PAGE_BODY)}`, 'b'],
      [
        PAGE,
        `${IMPORT}import { withShop } from './involucro';\nexport default withShop(async function Page(${PAGE_PARAMS}) {\n${PAGE_BODY}\n});\n`,
        'b',
      ],
      [PAGE, `${IMPORT}export default class Page {}\n`, 'b'],
      [PAGE, `${IMPORT}let Page = async (${PAGE_PARAMS}) => {\n${PAGE_BODY}\n};\nexport default Page;\n`, 'b'],
      [PAGE, `${page(PAGE_BODY)}export const helper = 1;\n`, 'b'],
      [PAGE, `${page(PAGE_BODY)}export { helper as revalidateNow } from './altro';\n`, 'b'],
      [PAGE, `'use server';\n${page(PAGE_BODY)}`, 'b'],
      [`${SHOP_FOLDER}membri/page.mdx`, '# Membri', 'b'],
      [ROUTE, `${route(ROUTE_BODY)}export default GET;\n`, 'b'],
      [ROUTE, `${route(ROUTE_BODY)}export async function helper() {}\n`, 'b'],
      [ROUTE, "import { GET } from './altra-route';\nexport { GET };\n", 'b'],
      [ROUTE, "export { GET } from './altra-route';\n", 'b'],
      [ROUTE, "import { handler } from './gestore';\nexport const GET = handler;\n", 'b'],
      [
        ROUTE,
        `${IMPORT}import { withRoute } from './involucro';\nexport const POST = withRoute(async (request: Request) => Response.json({}));\n`,
        'b',
      ],
      [ROUTE, `${IMPORT}export let GET = async (${ROUTE_PARAMS}) => {\n${ROUTE_BODY}\n};\n`, 'b'],
      [ROUTE, `${route(ROUTE_BODY)}GET = async () => Response.json({});\n`, 'b'],
      [ACTIONS, `${action(ACTION_BODY)}export const LIMIT = 10;\n`, 'b'],
      [ACTIONS, "'use server';\nexport { save } from './altre-azioni';\n", 'b'],
      [ACTIONS, "'use server';\nexport * from './altre-azioni';\n", 'b'],
      [ACTIONS, "'use server';\nimport { save } from './altre-azioni';\nexport { save };\n", 'b'],
      [
        ACTIONS,
        `'use server';\n${IMPORT}import { wrap } from './involucro';\nexport const save = wrap(async (slug: string) => {\n  await requireShopAccess(slug);\n});\n`,
        'b',
      ],
    ]);
  });

  it('NEG-007 MOD-003: (b) (c) wrapper ed esenzioni valgono solo se sono nella configurazione (nel gestionale i tre wrapper dei moduli di MOD-T03, nessuna esenzione)', () => {
    const wrapped =
      "import { moduleRoute } from '@/modules/access';\nexport const GET = moduleRoute('magazzino', async (request: Request) => Response.json({}));\n";
    expect(scanFile(ROUTE, wrapped)).toEqual({ violations: [], entries: [`${ROUTE}#GET`] });
    expectRejected([[ROUTE, wrapped, 'b']], withShopBoundary({ wrappers: [] }));
    expectRejected([[ROUTE, wrapped, 'c']], withShopBoundary({ modules: undefined }));
    const unlisted = wrapped.replaceAll('moduleRoute', 'catalogRoute');
    expectRejected([[ROUTE, unlisted, 'b']]);
    expect(scanFile(ROUTE, unlisted, withShopBoundary({ wrappers: ['catalogRoute'] }))).toEqual({
      violations: [],
      entries: [`${ROUTE}#GET`],
    });

    const unguarded = 'export default async function Page() {\n  return null;\n}\n';
    expectRejected([[PAGE, unguarded, 'c']]);
    expect(scanFile(PAGE, unguarded, withShopBoundary({ exemptFiles: [PAGE] }))).toEqual({
      violations: [],
      entries: [],
    });
  });

  it("NEG-007: (c) rifiuta la chiamata mancante, fuori dal primo livello del corpo, senza await diretto o preceduta da un'istruzione non ammessa", () => {
    const bodies = [
      'const { slug } = await params;\nreturn slug;',
      'const { slug } = await params;\ntry {\n  await requireShopAccess(slug);\n} catch {\n  return null;\n}',
      'const { slug } = await params;\ntry {\n  console.log(slug);\n} finally {\n  await requireShopAccess(slug);\n}',
      'const { slug } = await params;\nif (slug) await requireShopAccess(slug);',
      'const { slug } = await params;\nfor (const item of [slug]) await requireShopAccess(item);',
      'const { slug } = await params;\n{\n  await requireShopAccess(slug);\n}',
      'const { slug } = await params;\nconst role = (await requireShopAccess(slug)).role;\nreturn role;',
      'const { slug } = await params;\nconst ctx = requireShopAccess(slug);\nreturn ctx;',
      'const { slug } = await params;\nawait (requireShopAccess(slug));',
      'const { slug } = await params;\nawait Promise.all([requireShopAccess(slug)]);',
      'const { slug } = await params;\nconst { role } = await requireShopAccess(slug);\nreturn role;',
      'const { slug } = await params;\nlet ctx = await requireShopAccess(slug);\nreturn ctx;',
      'const { slug } = await params;\nawait requireShopAccess?.(slug);',
      'const { slug } = await params;\nconsole.log(slug);\nawait requireShopAccess(slug);',
      "const { slug } = await params;\nconst data = await fetch('https://example.com');\nawait requireShopAccess(slug);\nreturn data;",
      'let { slug } = await params;\nawait requireShopAccess(slug);',
      "const { slug = 'negozio-a' } = await params;\nawait requireShopAccess(slug);",
      'const { ...rest } = await params;\nawait requireShopAccess(rest);',
      'const { slug: { length } } = await params;\nawait requireShopAccess(length);',
      "const { 'slug': shopSlug } = await params;\nawait requireShopAccess(shopSlug);",
      'const { slug } = await readParams(params);\nawait requireShopAccess(slug);',
      'const { slug } = await other.params;\nawait requireShopAccess(slug);',
      'const awaited = await params;\nconst { slug } = await awaited;\nawait requireShopAccess(slug);',
      'label: await requireShopAccess(slug);',
    ];
    expectRejected(bodies.map((body): Rejected => [PAGE, page(body), 'c']));
    expectRejected([
      [
        ROUTE,
        `${IMPORT}const handler = async (request: Request) => Response.json({ request });\nexport { handler as GET };\n`,
        'c',
      ],
      // Un'azione esportata da un modulo 'use server' senza nessuna chiamata.
      [ACTIONS, action('return { ok: true };'), 'c'],
      [ACTIONS, action('const value = slug.trim();\nawait requireShopAccess(value);'), 'c'],
      [ACTIONS, action('const data = await formData;\nawait requireShopAccess(slug);\nreturn data;'), 'c'],
      [
        `${SHOP_FOLDER}impostazioni/actions.ts`,
        "export const commands = {\n  async rename(slug: string) {\n    'use server';\n    return slug;\n  },\n};\n",
        'c',
      ],
      [
        `${SHOP_FOLDER}impostazioni/actions.ts`,
        "export class Commands {\n  static async close(slug: string) {\n    'use server';\n    return slug;\n  }\n}\n",
        'c',
      ],
      // Un'azione dentro la pagina che usa lo slug della pagina (catturato, quindi rimandato dal client) invece di un
      // proprio parametro.
      [
        PAGE,
        page(
          PAGE_BODY.replace(
            'return ctx.role;',
            "async function save(formData: FormData) {\n'use server';\nawait requireShopAccess(slug);\nreturn formData;\n}\nreturn [ctx, save];",
          ),
        ),
        'c',
      ],
    ]);
  });

  it('NEG-007: (c) rifiuta argomenti e opzioni in forme non ammesse', () => {
    const moduleLevel = "const SLUG = 'negozio-a';\nconst OPTIONS = { action: 'members.view' } as const;\n";
    const calls = [
      "await requireShopAccess('negozio-a');",
      'await requireShopAccess(SLUG);',
      'await requireShopAccess(params.slug);',
      'await requireShopAccess(slug, OPTIONS);',
      'await requireShopAccess(slug, { ...OPTIONS });',
      "await requireShopAccess(slug, { ['action']: 'members.view' });",
      "await requireShopAccess(slug, { 'action': 'members.view' });",
      'await requireShopAccess(slug, { action });',
      "await requireShopAccess(slug, { action() { return 'members.view'; } });",
      'await requireShopAccess(slug, { action: OPTIONS.action });',
      'await requireShopAccess(slug, { action: `members.view` });',
      "await requireShopAccess(slug, { action: 'members.view' } as const);",
      'await requireShopAccess(slug, { allowClosed: false });',
      'await requireShopAccess(slug, { allowClosed: Boolean(slug) });',
      'await requireShopAccess(slug, { allowTermsPending: false });',
      'await requireShopAccess(slug, { allowUnpaid: true });',
      "await requireShopAccess(slug, { action: 'members.view', action: 'members.manage' });",
      'await requireShopAccess(slug, {}, request);',
      'await requireShopAccess();',
      'await requireShopAccess(...[slug]);',
      'await requireShopAccess<string>(slug);',
    ];
    expectRejected(
      calls.map((call): Rejected => [
        PAGE,
        `${moduleLevel}${page(`const { slug } = await params;\n${call}\nreturn null;`)}`,
        'c',
      ]),
    );
    expectRejected([[ACTIONS, action('await requireShopAccess(slug, {}, formData);'), 'c']]);
  });

  it('NEG-007: (c) nelle route.* pretende tre argomenti, il primo parametro come terzo, la const e subito if (… instanceof Response) return …', () => {
    const variants = [
      ROUTE_BODY.replace(', request);', ');'),
      ROUTE_BODY.replace(', request);', ", new Request('http://app.localhost:3000'));"),
      ROUTE_BODY.replace('const access = await', 'await').replace(/if \(access[^\n]*\n/, ''),
      ROUTE_BODY.replace('if (access instanceof Response) return access;\n', ''),
      ROUTE_BODY.replace('if (access', 'console.log(access);\nif (access'),
      ROUTE_BODY.replace('if (access instanceof', 'if (other instanceof'),
      ROUTE_BODY.replace('return access;', 'return Response.json({});'),
      ROUTE_BODY.replace('return access;', 'return access;\nelse console.log(access);'),
      ROUTE_BODY.replace('return access;', '{\n  console.log(access);\n  return access;\n}'),
      ROUTE_BODY.replace(
        'if (access instanceof Response) return access;',
        'if (!(access instanceof Response)) return Response.json({});',
      ),
    ];
    expectRejected(variants.map((body): Rejected => [ROUTE, route(body), 'c']));
    expectRejected([
      [
        ROUTE,
        route(
          ROUTE_BODY.replace(', request);', ', context);'),
          'request: Request, context: { params: Promise<{ slug: string }> }',
        ).replace('await params', 'await context.params'),
        'c',
      ],
      [ROUTE, route(ROUTE_BODY.replace(', request);', ', headers);'), `{ headers }: Request, ${PAGE_PARAMS}`), 'c'],
      [ROUTE, route(ROUTE_BODY, ROUTE_PARAMS, `${IMPORT}import { Response } from 'undici';\n`), 'c'],
    ]);
  });

  it('NEG-007: (c) rifiuta import con alias, da un altro modulo, solo di tipo o mancante, ridichiarazioni e parametri con chiamate, await o chiavi calcolate', () => {
    expectRejected([
      [
        PAGE,
        page(
          PAGE_BODY,
          PAGE_PARAMS,
          "import { requireShopAccess as check } from '@/server/auth/access';\nconst requireShopAccess = check;\n",
        ),
        'c',
      ],
      [PAGE, page(PAGE_BODY, PAGE_PARAMS, "import { requireShopAccess } from '@/server/auth/altro';\n"), 'c'],
      [PAGE, page(PAGE_BODY, PAGE_PARAMS, "import type { requireShopAccess } from '@/server/auth/access';\n"), 'c'],
      [PAGE, page(PAGE_BODY, PAGE_PARAMS, "import { type requireShopAccess } from '@/server/auth/access';\n"), 'c'],
      [PAGE, page(PAGE_BODY, PAGE_PARAMS, ''), 'c'],
      [PAGE, `${page(PAGE_BODY)}function helper(requireShopAccess: unknown) {\n  return requireShopAccess;\n}\n`, 'c'],
      [PAGE, page(PAGE_BODY, '{ params = load() }: { params: Promise<{ slug: string }> }'), 'c'],
      [PAGE, page(PAGE_BODY, `${PAGE_PARAMS} = load()`), 'c'],
      [PAGE, page(PAGE_BODY, '{ [key]: params }: Record<string, Promise<{ slug: string }>>'), 'c'],
      [ACTIONS, action(ACTION_BODY, 'slug: string = defaultSlug(), formData?: FormData'), 'c'],
    ]);
  });

  it('NEG-007: (c) (g) una chiamata solo nel layout non vale per la pagina, e il layout non la contiene', () => {
    const shopLayout = `${SHOP_FOLDER}layout.tsx`;
    const guardedLayout =
      `${IMPORT}export default async function ShopLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {\n` +
      '  const { slug } = await params;\n  await requireShopAccess(slug);\n  return children;\n}\n';
    expectRejected([
      [shopLayout, guardedLayout, 'g'],
      [PAGE, 'export default async function Page() {\n  return null;\n}\n', 'c'],
    ]);
  });

  it("NEG-007: (d) rifiuta 'use server' di file, di funzione o di metodo fuori da src/app/x-gestione/[slug]/", () => {
    expectRejected([
      ['src/server/auth/members.ts', "'use server';\nexport async function save() {}\n", 'd'],
      ['src/app/x-app/azioni.ts', '"use strict";\n"use server";\nexport async function save() {}\n', 'd'],
      [
        'src/app/x-app/n/page.tsx',
        "export default async function Page() {\n  async function save() {\n    'use server';\n  }\n  return save;\n}\n",
        'd',
      ],
      ['src/app/x-app/n/azione.ts', "const save = async () => {\n  'use server';\n};\nexport default save;\n", 'd'],
      [
        'src/lib/comandi.ts',
        'export const commands = {\n  async save() {\n    \'use strict\';\n    "use server";\n  },\n};\n',
        'd',
      ],
      ['src/server/comandi.ts', "export class Commands {\n  static async save() {\n    'use server';\n  }\n}\n", 'd'],
      [`${SHOP_ROOT}azioni.ts`, "'use server';\nexport async function save() {}\n", 'd'],
    ]);
  });

  it('NEG-007: (e) rifiuta allowClosed fuori dai file ammessi (commenti compresi), resolveShopAccess con tre argomenti in src/app/ e opzioni o riferimenti non riconosciuti in src/', () => {
    const closedPage = page(
      'const { slug } = await params;\nawait requireShopAccess(slug, { allowClosed: true });\nreturn null;',
    );
    expectRejected([
      [PAGE, `${page(PAGE_BODY)}// allowClosed: true\n`, 'e'],
      [`${SHOP_FOLDER}page.tsx`, closedPage, 'e'],
      [`${SHOP_FOLDER}chiusura/page.tsx`, closedPage, 'e'],
      [`${SHOP_FOLDER}chiuso-vecchio/page.tsx`, closedPage, 'e'],
      [`${SHOP_FOLDER}esportazioni/page.tsx`, closedPage, 'e'],
      [
        `${SHOP_FOLDER}api/export/route.ts`,
        route(ROUTE_BODY.replace("{ action: 'data.export' }", '{ allowClosed: true }')),
        'e',
      ],
      ['src/server/auth/shop-selector.ts', "export const note = 'senza allowClosed';\n", 'e'],
      ['src/server/auth/access-helpers.ts', '/* allowClosed */\nexport {};\n', 'e'],
      [
        'src/app/x-app/n/page.tsx',
        "import { resolveShopAccess } from '@/server/auth/access';\nexport default async function Page() {\n  return resolveShopAccess(new Headers(), 'negozio-a', {});\n}\n",
        'e',
      ],
      [
        `${SHOP_FOLDER}layout.tsx`,
        layout(
          "import { headers } from 'next/headers';\nimport { resolveShopAccess } from '@/server/auth/access';\n",
          "await resolveShopAccess(await headers(), 'negozio-a', { action: 'members.view' });\nreturn children;",
        ),
        'e',
      ],
      [
        'src/server/modules/route.ts',
        `${IMPORT}export function guard(slug: string, request: Request, options: object) {\n  return requireShopAccess(slug, options, request);\n}\n`,
        'e',
      ],
      [
        'src/server/modules/route.ts',
        `${IMPORT}export function guard(slug: string, request: Request, options: object) {\n  return requireShopAccess(slug, { ...options }, request);\n}\n`,
        'e',
      ],
      [
        'src/server/modules/menu.ts',
        "import { resolveShopAccess } from '@/server/auth/access';\nexport function menu(headers: Headers, slug: string, action: 'members.view') {\n  return resolveShopAccess(headers, slug, { action });\n}\n",
        'e',
      ],
      [
        'src/server/modules/route.ts',
        "import { requireShopAccess as check } from '@/server/auth/access';\nexport const guard = (slug: string) => check(slug, {}, new Request('http://x'));\n",
        'e',
      ],
      ['src/server/modules/route.ts', `${IMPORT}export const guard = requireShopAccess;\n`, 'e'],
      ['src/server/modules/index.ts', "export { requireShopAccess } from '@/server/auth/access';\n", 'e'],
      [
        'src/server/modules/route.ts',
        "import * as access from '@/server/auth/access';\nexport const guard = (slug: string) => access['requireShopAccess'](slug, {});\n",
        'e',
      ],
      [
        'src/server/modules/route.ts',
        "import * as access from '@/server/auth/access';\nexport const guard = (slug: string, options: object) => access.requireShopAccess(slug, options);\n",
        'e',
      ],
      [
        'src/server/modules/route.ts',
        "import { requireShopAccess } from './altro';\nexport const guard = (slug: string) => requireShopAccess(slug);\n",
        'e',
      ],
    ]);
  });

  it('OPS-048: (e) rifiuta allowTermsPending fuori da access.ts, dalla cartella delle condizioni e dalla route del portale (commenti compresi)', () => {
    const pendingPage = page(
      'const { slug } = await params;\nawait requireShopAccess(slug, { allowTermsPending: true });\nreturn null;',
    );
    const pendingRoute = route(
      ROUTE_BODY.replace("{ action: 'data.export' }", "{ action: 'billing.manage', allowTermsPending: true }"),
    );
    expectRejected([
      [`${SHOP_FOLDER}page.tsx`, pendingPage, 'e'],
      [`${SHOP_FOLDER}abbonamento/page.tsx`, pendingPage, 'e'],
      [`${SHOP_FOLDER}esporta/page.tsx`, pendingPage, 'e'],
      [`${SHOP_FOLDER}chiuso/page.tsx`, pendingPage, 'e'],
      [`${SHOP_FOLDER}condizioni-vecchie/page.tsx`, pendingPage, 'e'],
      [`${SHOP_FOLDER}api/billing/checkout/route.ts`, pendingRoute, 'e'],
      [`${SHOP_FOLDER}api/billing/portale/route.ts`, pendingRoute, 'e'],
      [`${SHOP_FOLDER}api/billing/portal-vecchio/route.ts`, pendingRoute, 'e'],
      [PAGE, `${page(PAGE_BODY)}// allowTermsPending: true\n`, 'e'],
      ['src/server/billing/portal.ts', '/* allowTermsPending */\nexport {};\n', 'e'],
    ]);
  });

  it('NEG-007: (f) rifiuta loading.* sopra le pagine del gestionale e, sotto x-gestione, default.*, file di metadati, generateMetadata, generateViewport, generateStaticParams ed export *', () => {
    const loading = 'export default function Loading() {\n  return null;\n}\n';
    const metadataFiles = [
      'icon.png',
      'icon1.png',
      'apple-icon.tsx',
      'opengraph-image.jpg',
      'opengraph-image2.tsx',
      'opengraph-image.alt.txt',
      'twitter-image.png',
      'sitemap.ts',
      'sitemap.xml',
      'robots.txt',
      'manifest.json',
      'manifest.webmanifest',
    ];
    expectRejected([
      ['src/app/loading.tsx', loading, 'f'],
      [`${SHOP_ROOT}loading.tsx`, loading, 'f'],
      [`${SHOP_FOLDER}loading.tsx`, loading, 'f'],
      [`${SHOP_FOLDER}membri/loading.js`, loading, 'f'],
      [`${SHOP_FOLDER}default.tsx`, loading, 'f'],
      [`${SHOP_FOLDER}@menu/default.tsx`, loading, 'f'],
      ...metadataFiles.map((name): Rejected => [`${SHOP_FOLDER}membri/${name}`, '', 'f']),
      [`${SHOP_FOLDER}icon.svg`, '', 'f'],
      [PAGE, `${page(PAGE_BODY)}export async function generateMetadata() {\n  return {};\n}\n`, 'f'],
      [`${SHOP_FOLDER}layout.tsx`, `${layout('')}export const generateViewport = () => ({});\n`, 'f'],
      [
        `${SHOP_FOLDER}membri/layout.tsx`,
        `${layout('')}function list() {\n  return [];\n}\nexport { list as generateStaticParams };\n`,
        'f',
      ],
      [`${SHOP_FOLDER}layout.tsx`, `export * from './metadati';\n${layout('')}`, 'f'],
    ]);
  });

  it('NEG-007: (g) rifiuta Suspense negli antenati delle pagine e i layout o template di x-gestione che importano o chiamano i controlli o le uscite di next/navigation', () => {
    const shopLayout = `${SHOP_FOLDER}layout.tsx`;
    expectRejected([
      [
        'src/app/layout.tsx',
        `import { Suspense } from 'react';\n${layout('', 'return <Suspense>{children}</Suspense>;')}`,
        'g',
      ],
      ['src/app/template.tsx', layout('', 'return <React.Suspense>{children}</React.Suspense>;'), 'g'],
      [shopLayout, `// niente Suspense qui\n${layout('')}`, 'g'],
      [
        `${SHOP_FOLDER}membri/template.tsx`,
        `import { Suspense as Wait } from 'react';\n${layout('', 'return <Wait>{children}</Wait>;')}`,
        'g',
      ],
      [shopLayout, layout(IMPORT), 'g'],
      [shopLayout, layout("import { throwDenial } from '@/server/auth/access';\n"), 'g'],
      [shopLayout, layout("import { redirect } from 'next/navigation';\n"), 'g'],
      [
        shopLayout,
        layout("import { notFound as missing } from 'next/navigation';\n", 'missing();\nreturn children;'),
        'g',
      ],
      [shopLayout, layout("import { permanentRedirect } from 'next/navigation';\n"), 'g'],
      [`${SHOP_FOLDER}membri/layout.tsx`, layout("import { forbidden, unauthorized } from 'next/navigation';\n"), 'g'],
      [
        shopLayout,
        layout("import * as navigation from 'next/navigation';\n", "navigation.redirect('/n');\nreturn children;"),
        'g',
      ],
      [shopLayout, layout('', "redirect('/n');\nreturn children;"), 'g'],
      [
        shopLayout,
        layout('', "const navigation = await import('next/navigation');\nreturn [navigation, children];"),
        'g',
      ],
      [shopLayout, layout('', 'const module = await import(name);\nreturn [module, children];'), 'g'],
    ]);
  });
});

// Sorgenti finti del pannello (ADM-T01, nota (10) del piano): pagina, route e modulo di azioni corretti.
const ADMIN_PAGE = `${ADMIN_FOLDER}(pannello)/negozi/nuovo/page.tsx`;
const ADMIN_ROUTE = `${ADMIN_FOLDER}api/prova/route.ts`;
const ADMIN_ACTIONS = `${ADMIN_FOLDER}(pannello)/negozi/nuovo/actions.ts`;
const ADMIN_LOGIN = `${ADMIN_FOLDER}accedi/page.tsx`;
const ADMIN_ENROLL = `${ADMIN_FOLDER}registra-passkey/[token]/page.tsx`;
const ADMIN_IMPORT = "import { requireAdmin } from '@/server/auth/admin-access';\n";
const adminPage = (body: string, signature = '', imports = ADMIN_IMPORT) =>
  `${imports}export default async function Page(${signature}) {\n${body}\n}\n`;
const adminRoute = (body: string, signature = 'request: Request', imports = ADMIN_IMPORT) =>
  `${imports}export async function POST(${signature}) {\n${body}\n}\n`;
const adminActions = (body: string, signature = 'state: unknown, formData: FormData', imports = ADMIN_IMPORT) =>
  `'use server';\n${imports}export async function createShop(${signature}) {\n${body}\n}\n`;
const ADMIN_PAGE_BODY = 'const admin = await requireAdmin();\nreturn admin.userId;';
const ADMIN_ROUTE_BODY =
  'const access = await requireAdmin(request);\nif (access instanceof Response) return access;\nreturn Response.json({ userId: access.userId });';
const ADMIN_ACTION_BODY = 'const admin = await requireAdmin();\nreturn { ok: admin.userId.length > 0 };';
const UNGUARDED_PAGE = 'export default async function Page() {\n  return null;\n}\n';

// Sorgenti finti dei moduli (MOD-T03): una route, una pagina e un modulo di azioni di magazzino con i wrapper.
const MOD_ROUTE = `${SHOP_FOLDER}magazzino/api/carichi/route.ts`;
const MOD_PAGE = `${SHOP_FOLDER}magazzino/page.tsx`;
const MOD_ACTIONS = `${SHOP_FOLDER}magazzino/actions.ts`;
const wrapImport = (names: string) => `import { ${names} } from '@/modules/access';\n`;
const MOD_ROUTE_SOURCE = `${wrapImport('moduleRoute')}export const GET = moduleRoute('magazzino', async (request: Request) => Response.json({ url: request.url }));\n`;
const MOD_PAGE_SOURCE = `${wrapImport('modulePage')}export default modulePage('magazzino', async ({ ctx }) => ctx.role);\n`;
const MOD_ACTIONS_SOURCE = `'use server';\n${wrapImport('moduleAction')}export const save = moduleAction('magazzino', async (ctx, formData: FormData) => ({ ok: formData.has(ctx.role) }));\n`;

describe('rilevatore: wrapper dei moduli e file dei moduli (MOD-003)', () => {
  it('MOD-003: ammette route, pagine e azioni dei moduli definite con il wrapper del loro tipo, importato da @/modules/access, con un codice del registro e una funzione scritta lì', () => {
    const routes =
      `${MOD_ROUTE_SOURCE}const save = moduleRoute('magazzino', async function (request: Request) {\n` +
      "  return new Response(request.body);\n});\nexport { save as POST };\nexport const dynamic = 'force-dynamic';\n";
    expect(scanFile(MOD_ROUTE, routes)).toEqual({ violations: [], entries: [`${MOD_ROUTE}#GET`, `${MOD_ROUTE}#POST`] });
    expect(scanFile(MOD_PAGE, MOD_PAGE_SOURCE)).toEqual({ violations: [], entries: [`${MOD_PAGE}#default`] });
    const actions = `${MOD_ACTIONS_SOURCE}export const remove = moduleAction('report', async () => null);\n`;
    expect(scanFile(MOD_ACTIONS, actions)).toEqual({
      violations: [],
      entries: [`${MOD_ACTIONS}#save`, `${MOD_ACTIONS}#remove`],
    });
    const withData = `import type { ModuleState } from '@/modules/state';\nimport { righe } from '@/modules/magazzino/dati';\n${wrapImport('modulePage')}export default modulePage('magazzino', async ({ module }: { module: ModuleState }) => (module.active ? righe : null));\n`;
    expectAccepted([
      [`${SHOP_FOLDER}magazzino/carichi/page.tsx`, withData],
      [
        `${SHOP_FOLDER}api/carichi/route.ts`,
        `import { leggi } from '../../../../../modules/magazzino/dati';\n${MOD_ROUTE_SOURCE.replace('request.url', 'leggi()')}`,
      ],
    ]);
  });

  it('MOD-003: le pagine della piattaforma che leggono il registro e la pagina /n/<slug>/fatture chiamano requireShopAccess direttamente', () => {
    const registry = "import { MODULES } from '@/modules/registry';\n";
    expectAccepted([
      [
        `${SHOP_FOLDER}abbonamento/page.tsx`,
        page(
          `${PAGE_BODY.replace('return ctx.role;', 'return MODULES.length + ctx.role;')}`,
          PAGE_PARAMS,
          IMPORT + registry,
        ),
      ],
      [`${SHOP_FOLDER}fatture/page.tsx`, page(PAGE_BODY.replace('members.view', 'invoices.view'))],
      [
        `${SHOP_FOLDER}moduli/page.tsx`,
        page(PAGE_BODY, PAGE_PARAMS, `${IMPORT}import { hasModule } from '@/modules/access';\n`),
      ],
    ]);
  });

  it('MOD-003: (c) rifiuta un wrapper importato da un altro modulo, con alias, solo di tipo, non importato o dichiarato di nuovo', () => {
    const body = "export const GET = moduleRoute('magazzino', async () => new Response(null));\n";
    expectRejected([
      [MOD_ROUTE, `import { moduleRoute } from '@/server/modules/route';\n${body}`, 'c'],
      [MOD_ROUTE, `import { moduleRoute as wrap } from '@/modules/access';\n${body}`, 'c'],
      [MOD_ROUTE, `import type { moduleRoute } from '@/modules/access';\n${body}`, 'c'],
      [MOD_ROUTE, `import { type moduleRoute } from '@/modules/access';\n${body}`, 'c'],
      [MOD_ROUTE, body, 'c'],
      [MOD_ROUTE, `const moduleRoute = (code: string, fn: unknown) => fn;\n${body}`, 'c'],
      [MOD_ROUTE, `${wrapImport('moduleRoute')}function moduleRoute() {}\n${body}`, 'c'],
    ]);
  });

  it("MOD-003: (c) rifiuta il wrapper di un altro tipo di punto d'ingresso", () => {
    expectRejected([
      [MOD_ROUTE, `${wrapImport('modulePage')}export const GET = modulePage('magazzino', async () => null);\n`, 'c'],
      [
        MOD_ROUTE,
        `${wrapImport('moduleAction')}export const POST = moduleAction('magazzino', async () => null);\n`,
        'c',
      ],
      [
        MOD_PAGE,
        `${wrapImport('moduleRoute')}export default moduleRoute('magazzino', async () => new Response(null));\n`,
        'c',
      ],
      [MOD_PAGE, `${wrapImport('moduleAction')}export default moduleAction('magazzino', async () => null);\n`, 'c'],
      [
        MOD_ACTIONS,
        `'use server';\n${wrapImport('moduleRoute')}export const save = moduleRoute('magazzino', async () => new Response(null));\n`,
        'c',
      ],
      [
        MOD_ACTIONS,
        `'use server';\n${wrapImport('modulePage')}export const save = modulePage('magazzino', async () => null);\n`,
        'c',
      ],
    ]);
  });

  it('MOD-003: (c) rifiuta un codice che non è un letterale del registro, argomenti in più o in meno e una funzione non scritta lì', () => {
    const wrap = (args: string) => `${wrapImport('moduleRoute')}export const GET = moduleRoute(${args});\n`;
    const handler = 'async () => new Response(null)';
    expectRejected([
      [MOD_ROUTE, `const CODE = 'magazzino';\n${wrap(`CODE, ${handler}`)}`, 'c'],
      [MOD_ROUTE, wrap(`\`magazzino\`, ${handler}`), 'c'],
      [MOD_ROUTE, wrap(`'catalogo', ${handler}`), 'c'],
      [MOD_ROUTE, wrap(`'Magazzino', ${handler}`), 'c'],
      [MOD_ROUTE, wrap("'magazzino'"), 'c'],
      [MOD_ROUTE, wrap(`'magazzino', ${handler}, {}`), 'c'],
      [MOD_ROUTE, `const handler = ${handler};\n${wrap("'magazzino', handler")}`, 'c'],
      [MOD_ROUTE, `import { handler } from './handler';\n${wrap("'magazzino', handler")}`, 'c'],
    ]);
  });

  it('MOD-003: (h) rifiuta nei file dei moduli i punti d’ingresso che chiamano requireShopAccess direttamente', () => {
    expectRejected([
      [MOD_PAGE, page(PAGE_BODY), 'h'],
      [MOD_ROUTE, route(ROUTE_BODY), 'h'],
      [MOD_ACTIONS, action(ACTION_BODY), 'h'],
      [`${SHOP_FOLDER}cassa/api/vendite/route.ts`, route(ROUTE_BODY), 'h'],
      [`${SHOP_FOLDER}operatori_extra/page.tsx`, page(PAGE_BODY), 'h'],
      [
        `${SHOP_FOLDER}api/carichi/route.ts`,
        route(ROUTE_BODY, ROUTE_PARAMS, `${IMPORT}import { leggi } from '@/modules/magazzino/dati';\n`),
        'h',
      ],
      [
        `${SHOP_FOLDER}api/carichi/route.ts`,
        route(ROUTE_BODY, ROUTE_PARAMS, `${IMPORT}import '@/modules/magazzino';\n`),
        'h',
      ],
      [
        `${SHOP_FOLDER}prova/page.tsx`,
        page(PAGE_BODY, PAGE_PARAMS, `${IMPORT}import { righe } from '../../../../modules/magazzino/dati';\n`),
        'h',
      ],
      [
        `${SHOP_FOLDER}prova/page.tsx`,
        page(PAGE_BODY, PAGE_PARAMS, `${IMPORT}export type { Riga } from '@/modules/magazzino/dati';\n`),
        'h',
      ],
      [
        `${SHOP_FOLDER}prova/page.tsx`,
        page(
          PAGE_BODY.replace(
            'return ctx.role;',
            "const dati = await import('@/modules/magazzino/dati');\nreturn [ctx.role, dati];",
          ),
        ),
        'h',
      ],
      [
        `${SHOP_FOLDER}fatture/acquisti/page.tsx`,
        page(PAGE_BODY, PAGE_PARAMS, `${IMPORT}import { elenco } from '@/modules/fatture/elenco';\n`),
        'h',
      ],
    ]);
  });

  it("MOD-003: (h) rifiuta nei file dei moduli le funzioni con 'use server' nel corpo, anche dentro un wrapper", () => {
    const inline =
      `${wrapImport('modulePage')}export default modulePage('magazzino', async () => {\n` +
      "  async function save() {\n    'use server';\n    return null;\n  }\n  return save.name;\n});\n";
    expectRejected([
      [MOD_PAGE, inline, 'h'],
      [`${SHOP_FOLDER}prova/page.tsx`, `import { righe } from '@/modules/magazzino/dati';\n${inline}`, 'h'],
    ]);
  });
});

describe('rilevatore: confine del pannello (src/app/x-admin/)', () => {
  it('ADM-001 ADM-002: ammette requireAdmin() senza argomenti in pagine e azioni (anche dopo await params) e requireAdmin(request) seguita dal controllo instanceof Response nelle route', () => {
    expect(scanFile(ADMIN_PAGE, adminPage(ADMIN_PAGE_BODY))).toEqual({
      violations: [],
      entries: [`${ADMIN_PAGE}#default`],
    });
    expect(scanFile(ADMIN_ROUTE, adminRoute(ADMIN_ROUTE_BODY))).toEqual({
      violations: [],
      entries: [`${ADMIN_ROUTE}#POST`],
    });
    expect(scanFile(ADMIN_ACTIONS, adminActions(ADMIN_ACTION_BODY))).toEqual({
      violations: [],
      entries: [`${ADMIN_ACTIONS}#createShop`],
    });
    expectAccepted([
      [`${ADMIN_FOLDER}(pannello)/page.tsx`, adminPage('await requireAdmin();\nreturn null;')],
      [
        `${ADMIN_FOLDER}(pannello)/negozi/[id]/page.tsx`,
        adminPage(
          'const { id } = await params;\nconst admin = await requireAdmin();\nreturn [id, admin.userId];',
          '{ params }: { params: Promise<{ id: string }> }',
        ),
      ],
      [
        ADMIN_ROUTE,
        adminRoute(
          'const access = await requireAdmin(request);\nif (access instanceof Response) {\n  return access;\n}\nreturn Response.json({});',
        ),
      ],
      [
        `${ADMIN_FOLDER}(pannello)/negozi/nuovo/modulo.tsx`,
        `${ADMIN_IMPORT}export function Modulo() {\n  async function save() {\n    'use server';\n    await requireAdmin();\n  }\n  return save;\n}\n`,
      ],
    ]);
  });

  it('ADM-001 ADM-002: la pagina di login e quella di registrazione della passkey sono esenti; nessun altro file lo è', () => {
    expect(scanFile(ADMIN_LOGIN, UNGUARDED_PAGE)).toEqual({ violations: [], entries: [] });
    expect(scanFile(ADMIN_ENROLL, UNGUARDED_PAGE)).toEqual({ violations: [], entries: [] });
    expectRejected([
      [`${ADMIN_FOLDER}accedi/altro/page.tsx`, UNGUARDED_PAGE, 'c'],
      [`${ADMIN_FOLDER}registra-passkey/page.tsx`, UNGUARDED_PAGE, 'c'],
      [`${ADMIN_FOLDER}registra-passkey/[token]/conferma/page.tsx`, UNGUARDED_PAGE, 'c'],
      [`${ADMIN_FOLDER}page.tsx`, UNGUARDED_PAGE, 'c'],
      [`${ADMIN_FOLDER}(pannello)/page.tsx`, UNGUARDED_PAGE, 'c'],
    ]);
  });

  it('ADM-001 ADM-002: (b) (c) rifiuta il controllo mancante, con argomenti sbagliati, fuori dal primo livello, preceduto da altre istruzioni, senza il controllo instanceof Response o importato male', () => {
    expectRejected([
      [ADMIN_PAGE, adminPage('return null;'), 'c'],
      [ADMIN_PAGE, adminPage('if (Math.random() > 1) {\n  await requireAdmin();\n}\nreturn null;'), 'c'],
      [ADMIN_PAGE, adminPage('requireAdmin();\nreturn null;'), 'c'],
      [ADMIN_PAGE, adminPage('const admin = await requireAdmin(props);\nreturn admin;', 'props: unknown'), 'c'],
      [ADMIN_PAGE, adminPage("console.log('prima');\nawait requireAdmin();\nreturn null;"), 'c'],
      [ADMIN_ACTIONS, adminActions('const admin = await requireAdmin(formData);\nreturn admin;'), 'c'],
      [ADMIN_ACTIONS, adminActions("const name = formData.get('name');\nawait requireAdmin();\nreturn name;"), 'c'],
      [
        ADMIN_ROUTE,
        adminRoute(
          'const access = await requireAdmin();\nif (access instanceof Response) return access;\nreturn access;',
        ),
        'c',
      ],
      [ADMIN_ROUTE, adminRoute('await requireAdmin(request);\nreturn Response.json({});'), 'c'],
      [ADMIN_ROUTE, adminRoute('const access = await requireAdmin(request);\nreturn Response.json({ access });'), 'c'],
      [
        ADMIN_ROUTE,
        adminRoute(
          'const access = await requireAdmin(other);\nif (access instanceof Response) return access;\nreturn access;',
          'request: Request, other: Request',
        ),
        'c',
      ],
      [ADMIN_PAGE, adminPage(ADMIN_PAGE_BODY, '', "import { requireAdmin } from '@/server/auth/access';\n"), 'c'],
      [
        ADMIN_PAGE,
        adminPage(
          'const admin = await guard();\nreturn admin;',
          '',
          "import { requireAdmin as guard } from '@/server/auth/admin-access';\n",
        ),
        'c',
      ],
      [
        ADMIN_PAGE,
        adminPage(ADMIN_PAGE_BODY, '', "import type { requireAdmin } from '@/server/auth/admin-access';\n"),
        'c',
      ],
      [
        ADMIN_PAGE,
        adminPage(
          'const ctx = await requireShopAccess(slug);\nreturn ctx;',
          'slug: string',
          "import { requireShopAccess } from '@/server/auth/access';\n",
        ),
        'c',
      ],
      [ADMIN_PAGE, `${ADMIN_IMPORT}export { default } from './altra-pagina';\n`, 'b'],
      [ADMIN_ACTIONS, `'use server';\n${ADMIN_IMPORT}export { createShop } from './azioni-vere';\n`, 'b'],
    ]);
  });

  it('NEG-007 ADM-002: requireAdmin non vale nel gestionale, e requireShopAccess non vale nel pannello', () => {
    expectRejected([[PAGE, `${ADMIN_IMPORT}export default async function Page() {\n${ADMIN_PAGE_BODY}\n}\n`, 'c']]);
    expectRejected([[ADMIN_PAGE, page(PAGE_BODY), 'c']]);
  });

  it("ADM-001: (d) 'use server' è ammesso sotto src/app/x-admin/, non in una cartella con lo stesso inizio", () => {
    expect(scanFile(ADMIN_ACTIONS, adminActions(ADMIN_ACTION_BODY)).violations).toEqual([]);
    expectRejected([[`src/app/x-admin-altro/azioni.ts`, "'use server';\nexport async function save() {}\n", 'd']]);
  });
});

describe('sorgenti di src/', () => {
  it('NEG-007: nei file di src/ non c’è nessuna violazione delle regole (a)-(g)', () => {
    const files = srcFiles();
    expect(files.length).toBeGreaterThan(0);
    const violations = files.flatMap((file) => scanFile(file, readFileSync(join(root, file), 'utf8')).violations);
    expect(violations).toEqual([]);
  });

  it('NEG-007 ACC-010: fra i punti d’ingresso trovati e corretti ci sono le pagine e le azioni dei membri di ACC-T05 (controllo positivo)', () => {
    const entries = srcFiles().flatMap((file) => scanFile(file, readFileSync(join(root, file), 'utf8')).entries);
    expect(entries).toEqual(
      expect.arrayContaining([
        `${SHOP_FOLDER}page.tsx#default`,
        `${SHOP_FOLDER}membri/page.tsx#default`,
        `${SHOP_FOLDER}chiuso/page.tsx#default`,
        `${SHOP_FOLDER}membri/actions.ts#changeMemberRole`,
        `${SHOP_FOLDER}membri/actions.ts#deactivateMember`,
      ]),
    );
  });

  it('ADM-001 ADM-002 ADM-003: fra i punti d’ingresso trovati e corretti ci sono la pagina iniziale del pannello, la pagina e l’azione «Nuovo negozio» (controllo positivo)', () => {
    const entries = srcFiles().flatMap((file) => scanFile(file, readFileSync(join(root, file), 'utf8')).entries);
    expect(entries).toEqual(
      expect.arrayContaining([
        `${ADMIN_FOLDER}(pannello)/page.tsx#default`,
        `${ADMIN_FOLDER}(pannello)/negozi/nuovo/page.tsx#default`,
        `${ADMIN_FOLDER}(pannello)/negozi/nuovo/actions.ts#createShop`,
      ]),
    );
  });

  it('ADM-009: fra i punti d’ingresso trovati e corretti c’è la pagina Sistema del pannello (controllo positivo, ADM-T07)', () => {
    const entries = srcFiles().flatMap((file) => scanFile(file, readFileSync(join(root, file), 'utf8')).entries);
    expect(entries).toContain(`${ADMIN_FOLDER}(pannello)/sistema/page.tsx#default`);
  });

  it('OPS-048 BIL-003: fra i punti d’ingresso trovati e corretti ci sono la pagina e l’azione delle condizioni e la route del portale, che passano allowTermsPending (controllo positivo, OPS-T11)', () => {
    const entries = srcFiles().flatMap((file) => scanFile(file, readFileSync(join(root, file), 'utf8')).entries);
    expect(entries).toEqual(
      expect.arrayContaining([
        `${SHOP_FOLDER}condizioni/page.tsx#default`,
        `${SHOP_FOLDER}condizioni/actions.ts#acceptTerms`,
        `${SHOP_FOLDER}api/billing/portal/route.ts#POST`,
      ]),
    );
    for (const file of [
      `${SHOP_FOLDER}condizioni/page.tsx`,
      `${SHOP_FOLDER}condizioni/actions.ts`,
      `${SHOP_FOLDER}api/billing/portal/route.ts`,
    ]) {
      expect(readFileSync(join(root, file), 'utf8'), file).toMatch(/allowTermsPending: true/);
    }
  });
});
