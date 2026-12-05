// Le condizioni del servizio in src/config/terms.ts (08 OPS-048; 03 ACC-021; ACC-T06, piano (3) e (7)(a)): il file non
// ha import (lo legge anche tests/fixtures/shops.ts con un percorso relativo, piano (7)(d)) e dà versione, titolo, testo
// e clausole da accettare una per una. checkTermsAcceptance controlla il campo `terms` di invites/accept: la versione
// corrente e tutte le clausole, senza clausole sconosciute né valori che non sono stringhe; restituisce le clausole
// nell'ordine di TERMS, quello che si salva in terms_acceptances.clauses.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkTermsAcceptance, TERMS } from '@/config/terms';

const ALL_IDS = TERMS.clauses.map((clause) => clause.id);

describe('TERMS', () => {
  it('OPS-048: ha versione, titolo e testo non vuoti e almeno una clausola, con id unici e testo non vuoto', () => {
    expect(TERMS.version.trim()).not.toBe('');
    expect(TERMS.title.trim()).not.toBe('');
    expect(TERMS.text.trim()).not.toBe('');
    expect(TERMS.clauses.length).toBeGreaterThan(0);
    expect(new Set(ALL_IDS).size).toBe(ALL_IDS.length);
    for (const clause of TERMS.clauses) {
      expect(clause.id).toMatch(/^[a-z0-9-]+$/);
      expect(clause.text.trim()).not.toBe('');
    }
  });

  it('OPS-048: src/config/terms.ts non ha import, così lo carica anche l’aiuto dei test con un percorso relativo', () => {
    const source = readFileSync(new URL('../../../src/config/terms.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\(/);
  });
});

describe('checkTermsAcceptance', () => {
  it('OPS-048 ACC-021: la versione corrente con tutte le clausole è accettata, con le clausole nell’ordine di TERMS', () => {
    const reversed = [...ALL_IDS].reverse();
    expect(checkTermsAcceptance({ version: TERMS.version, clauses: reversed })).toEqual({
      ok: true,
      version: TERMS.version,
      clauses: ALL_IDS,
    });
  });

  it('OPS-048: un id ripetuto non conta due volte e non cambia l’esito', () => {
    expect(checkTermsAcceptance({ version: TERMS.version, clauses: [...ALL_IDS, ...ALL_IDS] })).toEqual({
      ok: true,
      version: TERMS.version,
      clauses: ALL_IDS,
    });
  });

  it.each([
    ['nessun valore', undefined],
    ['null', null],
    ['una stringa', 'accetto'],
    ['un array', [TERMS.version]],
    ['senza versione', { clauses: ALL_IDS }],
    ['con una versione diversa', { version: `${TERMS.version}-vecchia`, clauses: ALL_IDS }],
    ['con la versione non stringa', { version: 1, clauses: ALL_IDS }],
    ['senza clausole', { version: TERMS.version }],
    ['con le clausole non in un array', { version: TERMS.version, clauses: ALL_IDS.join(',') }],
    ['con una clausola mancante', { version: TERMS.version, clauses: ALL_IDS.slice(1) }],
    ['con una clausola sconosciuta', { version: TERMS.version, clauses: [...ALL_IDS, 'clausola-inventata'] }],
    ['con una clausola non stringa', { version: TERMS.version, clauses: [...ALL_IDS, 7] }],
  ])('OPS-048 ACC-021: %s il campo terms è rifiutato', (_label, input) => {
    expect(checkTermsAcceptance(input)).toEqual({ ok: false });
  });
});
