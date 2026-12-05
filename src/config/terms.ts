// Condizioni del servizio che il titolare accetta (08 OPS-048; 03 ACC-021; ACC-T06, punto (3) del piano). Il file non
// ha import: lo legge anche tests/fixtures/shops.ts con un percorso relativo (piano (7)(d)). TESTO SEGNAPOSTO: testo
// definitivo, versione e clausole vessatorie li scrive OPS-T11 (modelli in docs/legale/), con la riaccettazione delle
// versioni nuove.

/** Una clausola da accettare una per una (artt. 1341-1342 c.c.): id stabile, salvato in terms_acceptances.clauses. */
export interface TermsClause {
  readonly id: string;
  readonly text: string;
}

export interface Terms {
  /** La versione corrente: si salva in terms_acceptances.version. */
  readonly version: string;
  readonly title: string;
  readonly text: string;
  readonly clauses: readonly TermsClause[];
}

export const TERMS: Terms = {
  version: '2026-12-segnaposto',
  title: 'Condizioni del servizio (testo provvisorio)',
  text:
    'Questo è un testo provvisorio delle condizioni del servizio, in attesa del testo definitivo. Accettandolo il ' +
    'titolare dichiara di usare il servizio per la propria attività e di aver letto le clausole qui sotto, che approva ' +
    'una per una.',
  clauses: [
    {
      id: 'limitazione-responsabilita',
      text: 'Approvo la clausola sulla limitazione della responsabilità del fornitore (testo provvisorio).',
    },
    {
      id: 'recesso-sospensione',
      text: 'Approvo la clausola sul recesso e sulla sospensione del servizio (testo provvisorio).',
    },
    {
      id: 'foro-competente',
      text: 'Approvo la clausola sul foro competente (testo provvisorio).',
    },
  ],
};

/** L'esito del controllo del campo `terms` di invites/accept. */
export type TermsAcceptanceCheck = { ok: true; version: string; clauses: string[] } | { ok: false };

/**
 * Controlla il campo `terms` di invites/accept (OPS-048, ACC-021): un oggetto con la versione corrente e un array con
 * tutte le clausole di TERMS, senza clausole sconosciute né valori che non sono stringhe (un id ripetuto non conta).
 * Restituisce le clausole nell'ordine di TERMS, quello che si salva in terms_acceptances.clauses.
 */
export function checkTermsAcceptance(value: unknown): TermsAcceptanceCheck {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false };
  const { version, clauses } = value as { version?: unknown; clauses?: unknown };
  if (version !== TERMS.version || !Array.isArray(clauses)) return { ok: false };
  const known = TERMS.clauses.map((clause) => clause.id);
  const given = new Set<string>();
  for (const clause of clauses as unknown[]) {
    if (typeof clause !== 'string' || !known.includes(clause)) return { ok: false };
    given.add(clause);
  }
  if (known.some((id) => !given.has(id))) return { ok: false };
  return { ok: true, version: TERMS.version, clauses: known };
}
