import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// 03 ACC-010 (decisione dell'utente del 4/12/2026) e ACC-T05, note (1)(a) e (7)(e) del piano: il 403 di pagine e azioni
// server è forbidden() di Next.js, che senza experimental.authInterrupts lancia l'errore «experimental» (una risposta
// 500). next.config.ts deve quindi avere, in un punto qualunque del file, una proprietà `experimental` il cui valore è
// un oggetto letterale con `authInterrupts: true`. Il rilevatore legge il file con il compilatore TypeScript, così i
// commenti e le stringhe non contano e il controllo regge anche l'involucro withSentryConfig(…) di OPS-T04, che
// avvolgerà la configurazione in una chiamata. Accanto, i casi del rilevatore su sorgenti finti. In fase test
// next.config.ts non ha ancora l'opzione: il test sul file vero fallisce sull'asserzione, quelli del rilevatore passano.

const root = join(import.meta.dirname, '..', '..', '..');
const NEXT_CONFIG = 'next.config.ts';

/** Il nome di una proprietà scritto come identificatore o come stringa (`experimental` o `'experimental'`). */
function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return null;
}

/** L'espressione senza parentesi, `as …` e `satisfies …` attorno. */
function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

/** Vero se l'oggetto ha la proprietà `authInterrupts: true`, scritta come letterale. */
function enablesAuthInterrupts(object: ts.ObjectLiteralExpression): boolean {
  return object.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      propertyName(property.name) === 'authInterrupts' &&
      unwrap(property.initializer).kind === ts.SyntaxKind.TrueKeyword,
  );
}

/** Il rilevatore: vero se il sorgente ha `experimental: { …, authInterrupts: true, … }` in un punto qualunque. */
function hasAuthInterrupts(source: string): boolean {
  const sourceFile = ts.createSourceFile(NEXT_CONFIG, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAssignment(node) && propertyName(node.name) === 'experimental') {
      const value = unwrap(node.initializer);
      if (ts.isObjectLiteralExpression(value) && enablesAuthInterrupts(value)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

describe('rilevatore di experimental.authInterrupts', () => {
  it('ACC-010: il rilevatore trova authInterrupts: true dentro experimental, anche in un involucro come withSentryConfig', () => {
    const found = [
      [
        "import type { NextConfig } from 'next';",
        'const nextConfig: NextConfig = {',
        "  output: 'standalone',",
        '  experimental: { authInterrupts: true },',
        '};',
        'export default nextConfig;',
      ].join('\n'),
      [
        "import { withSentryConfig } from '@sentry/nextjs';",
        'export default withSentryConfig(',
        "  { output: 'standalone', agentRules: false, experimental: { typedRoutes: true, authInterrupts: true } },",
        "  { org: 'prova', silent: true },",
        ');',
      ].join('\n'),
      [
        "import { withSentryConfig } from '@sentry/nextjs';",
        'const nextConfig = { experimental: { authInterrupts: true } } satisfies NextConfig;',
        'export default withSentryConfig(nextConfig, {});',
      ].join('\n'),
      "const nextConfig = { 'experimental': { 'authInterrupts': true } };\nexport default nextConfig;",
    ];
    for (const source of found) expect(hasAuthInterrupts(source), source).toBe(true);
  });

  it('ACC-010: il rilevatore non trova authInterrupts falso, assente, fuori da experimental, non letterale o solo nel testo', () => {
    const notFound = [
      "const nextConfig = { output: 'standalone', experimental: { authInterrupts: false } };",
      "const nextConfig = { output: 'standalone' };\nexport default nextConfig;",
      'const nextConfig = { experimental: {} };',
      'const nextConfig = { experimental: { typedRoutes: true } };',
      "const nextConfig = { experimental: { authInterrupts: 'true' } };",
      'const nextConfig = { experimental: { authInterrupts: 1 } };',
      'const enabled = true;\nconst nextConfig = { experimental: { authInterrupts: enabled } };',
      'const nextConfig = { authInterrupts: true };',
      'const nextConfig = { experimental: { other: { authInterrupts: true } } };',
      "// experimental: { authInterrupts: true }\nconst nextConfig = { output: 'standalone' };",
      "/* experimental: { authInterrupts: true } */\nconst nextConfig = { output: 'standalone' };",
      'const text = "experimental: { authInterrupts: true }";',
      'export default withSentryConfig({ experimental: { authInterrupts: false } }, {});',
    ];
    for (const source of notFound) expect(hasAuthInterrupts(source), source).toBe(false);
  });
});

describe('next.config.ts', () => {
  it('ACC-010: next.config.ts abilita experimental.authInterrupts', () => {
    expect(hasAuthInterrupts(readFileSync(join(root, NEXT_CONFIG), 'utf8'))).toBe(true);
  });
});
