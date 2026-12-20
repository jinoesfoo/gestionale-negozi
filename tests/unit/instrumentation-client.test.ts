import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SENTRY_DATA_COLLECTION } from '@/lib/sentry-options';

// src/instrumentation-client.ts (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry»,
// Browser): Next.js lo esegue nel browser prima del codice dell'app. Legge i meta del layout radice e, se ci sono,
// avvia @sentry/nextjs con le opzioni del browser; senza meta non avvia nulla (sviluppo, e2e, DSN segnaposto). Se il
// documento è ancora in caricamento e i meta non ci sono ancora, aspetta DOMContentLoaded e riprova una volta.
// Esporta onRouterTransitionStart (captureRouterTransitionStart), che Sentry chiede per non avvisare in build; senza
// tracce non fa nulla.

const sdk = vi.hoisted(() => ({ init: vi.fn(), captureRouterTransitionStart: vi.fn() }));
vi.mock('@sentry/nextjs', () => ({ init: sdk.init, captureRouterTransitionStart: sdk.captureRouterTransitionStart }));

const DSN = 'https://chiavepubblica@o123.ingest.de.sentry.io/456';
const ALL = { 'sentry-dsn': DSN, 'sentry-environment': 'test', 'sentry-release': 'v1.2.3' };

/** Un documento finto: meta modificabili, stato di caricamento e ascoltatori di DOMContentLoaded. */
function fakeDocument(readyState: DocumentReadyState, metas: Record<string, string>) {
  const listeners: Array<() => void> = [];
  const doc = {
    readyState,
    metas,
    querySelector(selector: string) {
      const name = /name=["']?([\w-]+)["']?/.exec(selector)?.[1];
      if (name === undefined || !(name in doc.metas)) return null;
      const content = doc.metas[name] ?? '';
      return { content, getAttribute: (attribute: string) => (attribute === 'content' ? content : null) };
    },
    addEventListener(type: string, listener: () => void) {
      if (type === 'DOMContentLoaded') listeners.push(listener);
    },
  };
  return { doc, listeners };
}

beforeEach(() => {
  vi.resetModules();
  sdk.init.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('src/instrumentation-client.ts', () => {
  it('OPS-012: con i meta del layout avvia Sentry nel browser con DSN, ambiente, versione e dati spenti', async () => {
    const { doc } = fakeDocument('interactive', ALL);
    vi.stubGlobal('document', doc);
    await import('@/instrumentation-client');
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init.mock.calls[0]?.[0]).toMatchObject({
      dsn: DSN,
      environment: 'test',
      release: 'v1.2.3',
      dataCollection: SENTRY_DATA_COLLECTION,
      tracePropagationTargets: [],
    });
  });

  it('OPS-012: a documento caricato e senza meta non avvia Sentry', async () => {
    const { doc, listeners } = fakeDocument('complete', {});
    vi.stubGlobal('document', doc);
    await import('@/instrumentation-client');
    expect(sdk.init).not.toHaveBeenCalled();
    expect(listeners).toHaveLength(0);
  });

  it('OPS-012: con il documento in caricamento e i meta non ancora letti, aspetta DOMContentLoaded e poi avvia Sentry', async () => {
    const { doc, listeners } = fakeDocument('loading', {});
    vi.stubGlobal('document', doc);
    await import('@/instrumentation-client');
    expect(sdk.init).not.toHaveBeenCalled();
    expect(listeners).toHaveLength(1);

    doc.metas = ALL;
    doc.readyState = 'interactive';
    listeners[0]?.();
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init.mock.calls[0]?.[0]).toMatchObject({ dsn: DSN });
  });

  it('OPS-012: esporta onRouterTransitionStart di Sentry', async () => {
    vi.stubGlobal('document', fakeDocument('complete', {}).doc);
    const clientModule = await import('@/instrumentation-client');
    expect(clientModule.onRouterTransitionStart).toBe(sdk.captureRouterTransitionStart);
  });
});
