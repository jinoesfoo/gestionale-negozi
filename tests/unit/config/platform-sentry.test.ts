import { describe, expect, it } from 'vitest';
import { platform } from '@/config/platform';

// Il collegamento a Sentry della pagina Sistema del pannello (07 ADM-009: la voce «Errori recenti» c'è solo se
// sentryProjectUrl è valorizzato). Il valore lo scrive OPS-T04 (docs/due-postazioni.md, «Eccezioni pianificate»; problema
// della revisione del 19/12/2026): la pagina del progetto javascript-nextjs dell'organizzazione foondaco, che l'utente ha
// aperto il 19/12/2026. È l'indirizzo del pannello di Sentry, non il DSN.

describe('platform.sentryProjectUrl', () => {
  it('ADM-009 OPS-012: porta alla pagina del progetto in Sentry, non al DSN', () => {
    expect(platform.sentryProjectUrl).toBe('https://foondaco.sentry.io/projects/javascript-nextjs/');
    expect(platform.sentryProjectUrl).not.toContain('ingest');
  });
});
