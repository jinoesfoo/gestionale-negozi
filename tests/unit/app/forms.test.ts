import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// ACC-015 (03; ACC-T08, note del piano, punti 2 e 4): nessun modulo delle pagine mette i suoi campi nell'indirizzo,
// nemmeno se parte prima che la pagina abbia il suo JavaScript. Il controllo legge i sorgenti .tsx di src/app e, per
// ogni tag di apertura <form …> (letto fino al «>» che lo chiude, saltando quelli dentro le graffe e le stringhe, come
// in onSubmit={() => …}):
// - il tag ha method="get" (i filtri), method="post" oppure action={…} (un'azione server, che React rende con
//   method="POST" e che funziona anche prima dell'idratazione). Un indirizzo scritto come testo (action="/x" o
//   action={`/x`}) non conta come azione: senza method il modulo è GET (terza revisione di ACC-T08). Un indirizzo in
//   una variabile (action={path}) non si distingue da un'azione server leggendo il sorgente: i moduli di oggi con un
//   indirizzo in una variabile hanno comunque method;
// - un <form onSubmit> senza action ha method="post" (se un invio partisse lo stesso, i campi vanno nel corpo);
// - i file con un <form onSubmit> senza action sono esattamente i sette componenti dei moduli che si inviano solo con
//   il JavaScript, e ognuno usa useHydrated() di src/lib/use-hydrated.ts per tenere disattivati i pulsanti delle
//   azioni finché la pagina non è idratata. Un modulo nuovo di questo tipo si aggiunge qui, con lo stesso trattamento.

const ROOT = join(__dirname, '..', '..', '..');
const APP_DIR = join(ROOT, 'src', 'app');

/** I sette componenti con un <form onSubmit> senza action (note del piano di ACC-T08, punto 2). */
const JS_ONLY_FORM_FILES = [
  'src/app/x-app/_components/factor-flows.tsx',
  'src/app/x-app/accedi/login-form.tsx',
  'src/app/x-app/invito/[token]/invitation-actions.tsx',
  'src/app/x-app/recupera-password/[token]/reset-password-form.tsx',
  'src/app/x-app/recupera-password/request-reset-form.tsx',
  'src/app/x-app/sicurezza/security-panel.tsx',
  'src/app/x-gestione/[slug]/membri/invite-form.tsx',
];

/** Tutti i file .tsx sotto la cartella, con il percorso relativo alla radice del progetto. */
function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith('.tsx') ? [relative(ROOT, path).split('\\').join('/')] : [];
  });
}

/**
 * I tag di apertura <form …> del sorgente: dal «<form» al «>» che chiude il tag, saltando i «>» dentro le graffe
 * (espressioni JSX, anche annidate) e dentro le stringhe.
 */
function formOpenTags(source: string): string[] {
  const tags: string[] = [];
  const start = /<form(?=[\s>])/g;
  for (let match = start.exec(source); match !== null; match = start.exec(source)) {
    let depth = 0;
    let quote: string | null = null;
    let end = -1;
    for (let i = match.index + 5; i < source.length; i += 1) {
      const char = source[i]!;
      if (quote !== null) {
        if (char === '\\') i += 1;
        else if (char === quote) quote = null;
      } else if (char === '"' || char === "'" || char === '`') {
        quote = char;
      } else if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
      } else if (char === '>' && depth === 0) {
        end = i;
        break;
      }
    }
    if (end === -1) throw new Error(`Tag <form> non chiuso alla posizione ${match.index}.`);
    tags.push(source.slice(match.index, end + 1));
  }
  return tags;
}

/** action={…} con un'espressione che non è un testo: un'azione server (terza revisione di ACC-T08). */
const SERVER_ACTION = /\saction=\{(?!\s*[`'"])/;

/** Le violazioni di ACC-015 in un tag di apertura <form …>; vuoto se il tag va bene. */
function formTagProblems(tag: string): string[] {
  const method = /\smethod="(get|post)"/.exec(tag)?.[1] ?? null;
  const hasAction = SERVER_ACTION.test(tag);
  const hasOnSubmit = /\sonSubmit=\{/.test(tag);
  const problems: string[] = [];
  if (method === null && !hasAction) problems.push('senza method né action');
  if (hasOnSubmit && !hasAction && method !== 'post') problems.push('onSubmit senza action e senza method="post"');
  return problems;
}

const isJsOnlyForm = (tag: string) => /\sonSubmit=\{/.test(tag) && !SERVER_ACTION.test(tag);

describe('moduli delle pagine: method o action su ogni <form> (ACC-015)', () => {
  const files = tsxFiles(APP_DIR);
  const forms = files.flatMap((file) =>
    formOpenTags(readFileSync(join(ROOT, file), 'utf8')).map((tag) => ({ file, tag })),
  );

  it('ACC-015: il controllo trova i moduli di src/app (almeno quelli dei sette componenti e dei filtri)', () => {
    expect(forms.length).toBeGreaterThanOrEqual(15);
    expect(forms.some(({ tag }) => /\smethod="get"/.test(tag))).toBe(true);
    expect(forms.some(({ tag }) => /\saction=\{/.test(tag))).toBe(true);
  });

  it('ACC-015: ogni <form> di src/app ha method="get", method="post" o action={…}, e un <form onSubmit> senza action ha method="post"', () => {
    const problems = forms.flatMap(({ file, tag }) =>
      formTagProblems(tag).map((problem) => `${file}: ${problem}: ${tag.replace(/\s+/g, ' ')}`),
    );
    expect(problems).toEqual([]);
  });

  it('ACC-015: i file con un <form onSubmit> senza action sono esattamente i sette componenti dei moduli che si inviano solo con il JavaScript', () => {
    const withJsOnlyForm = [...new Set(forms.filter(({ tag }) => isJsOnlyForm(tag)).map(({ file }) => file))].sort();
    expect(withJsOnlyForm).toEqual([...JS_ONLY_FORM_FILES].sort());
  });

  it.each(JS_ONLY_FORM_FILES)('ACC-015: %s importa useHydrated da @/lib/use-hydrated e lo chiama', (file) => {
    const source = readFileSync(join(ROOT, file), 'utf8');
    expect(source).toMatch(/import\s*\{[^}]*\buseHydrated\b[^}]*\}\s*from\s*'@\/lib\/use-hydrated'/);
    expect(source).toMatch(/\buseHydrated\(\)/);
  });
});

describe('il controllo dei moduli su sorgenti costruiti (ACC-015)', () => {
  it('ACC-015: legge il tag intero anche con «>» dentro le graffe e le stringhe', () => {
    const source = `<div><form action={roleAction} onSubmit={() => setLast(a > b ? 'x>' : "y")}><input /></form>
      <form method="get" action="/registro" role="search"></form></div>`;
    expect(formOpenTags(source)).toEqual([
      `<form action={roleAction} onSubmit={() => setLast(a > b ? 'x>' : "y")}>`,
      '<form method="get" action="/registro" role="search">',
    ]);
    expect(formOpenTags('<formula /><form\n  onSubmit={go}\n>')).toEqual(['<form\n  onSubmit={go}\n>']);
  });

  it('ACC-015: segnala un <form onSubmit> senza method e un <form> senza method né action; accetta gli altri casi', () => {
    expect(formTagProblems('<form onSubmit={onSubmit}>')).toEqual([
      'senza method né action',
      'onSubmit senza action e senza method="post"',
    ]);
    expect(formTagProblems('<form onSubmit={onSubmit} method="get">')).toEqual([
      'onSubmit senza action e senza method="post"',
    ]);
    expect(formTagProblems('<form className="x">')).toEqual(['senza method né action']);
    expect(formTagProblems('<form method="post" onSubmit={onSubmit}>')).toEqual([]);
    expect(formTagProblems('<form action={formAction} onSubmit={() => setLast("role")}>')).toEqual([]);
    expect(formTagProblems('<form method="get" action="/negozi" role="search">')).toEqual([]);
    expect(formTagProblems('<form method="post" action={`/n/${slug}/api/exports`}>')).toEqual([]);
  });

  it('ACC-015: un indirizzo scritto come testo in action non vale come azione server (terza revisione di ACC-T08)', () => {
    // <form action="/x"> senza method è un modulo GET: inviato prima dell'idratazione metterebbe i campi
    // nell'indirizzo. Conta come azione solo action={…} con un'espressione che non è un testo.
    expect(formTagProblems('<form action="/accedi">')).toEqual(['senza method né action']);
    expect(formTagProblems('<form action={`/accedi`}>')).toEqual(['senza method né action']);
    expect(formTagProblems('<form action="/x" onSubmit={go}>')).toEqual([
      'senza method né action',
      'onSubmit senza action e senza method="post"',
    ]);
    expect(
      isJsOnlyForm('<form action="/x" onSubmit={go}>'),
      'resta nell’elenco dei moduli inviati dal JavaScript',
    ).toBe(true);
    expect(isJsOnlyForm('<form action={roleAction} onSubmit={go}>')).toBe(false);
    expect(formTagProblems('<form method="post" action={`/n/${slug}/api/exports`}>')).toEqual([]);
    expect(formTagProblems('<form method="get" action="/negozi" role="search">')).toEqual([]);
  });
});
