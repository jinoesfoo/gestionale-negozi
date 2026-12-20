import { beforeEach, describe, expect, it, vi } from 'vitest';

// next.config.ts e Sentry (08 OPS-012; OPS-T04, note del piano del 17/12/2026, «Esito delle verifiche su Sentry» e
// «Scelte su Sentry», withSentryConfig). La configurazione si avvolge in withSentryConfig di Sentry, che
// conserva le chiavi di `experimental` (authInterrupts resta: lo controlla anche next-config.test.ts sul sorgente),
// con: silent, telemetry: false (senza, la build manda un segnale a sentry.io), mappe dei sorgenti né caricate né
// marcate, nessun rilascio creato né iniettato (la versione arriva da APP_VERSION all'avvio), nessun elenco delle route
// nel pacchetto del browser, nessun tunnel e nessuna credenziale di Sentry (org, project, authToken).

const mocks = vi.hoisted(() => ({
  withSentryConfig: vi.fn((config: unknown, options: unknown) => ({ wrapped: config, options })),
}));
// In Sentry 11 withSentryConfig si esporta solo da @sentry/nextjs/config (note della fase codice del 18/12/2026).
vi.mock('@sentry/nextjs/config', () => ({ withSentryConfig: mocks.withSentryConfig }));

describe('next.config.ts con withSentryConfig', () => {
  // Vitest 5 azzera le chiamate dei mock prima di ogni test (clearMocks), e un modulo già importato non si rivaluta:
  // ogni test reimporta next.config.ts da capo.
  beforeEach(() => {
    vi.resetModules();
  });

  it('OPS-012: avvolge la configurazione, senza togliere output, agentRules ed experimental.authInterrupts', async () => {
    const exported = (await import('../../../next.config')).default as unknown;
    expect(mocks.withSentryConfig).toHaveBeenCalledTimes(1);
    const [config] = mocks.withSentryConfig.mock.calls[0] ?? [];
    expect(config).toMatchObject({ output: 'standalone', agentRules: false, experimental: { authInterrupts: true } });
    expect(exported).toBe(mocks.withSentryConfig.mock.results[0]?.value);
  });

  it('OPS-012: opzioni di build senza telemetria, mappe, rilasci, elenco delle route, tunnel né credenziali', async () => {
    await import('../../../next.config');
    const [, options] = (mocks.withSentryConfig.mock.calls[0] ?? []) as [unknown, Record<string, unknown>];
    expect(options).toMatchObject({
      silent: true,
      telemetry: false,
      sourcemaps: { upload: false, injectDebugIds: false },
      release: { create: false, inject: false },
      routeManifestInjection: false,
    });
    for (const key of ['tunnelRoute', 'org', 'project', 'authToken']) {
      expect(options, key).not.toHaveProperty(key);
    }
  });

  // Note della fase codice del 18/12/2026 e rilettura anticipata del 19/12/2026 (B6): senza queste due impostazioni,
  // in `next dev` le pagine si ricaricavano da sole subito dopo l'apertura (B3 di docs/verifiche/ops-t04-esito.md).
  it('OPS-012: nessuna riscrittura delle librerie del server durante la compilazione (buildTimeInstrumentation: false)', async () => {
    await import('../../../next.config');
    const [, options] = (mocks.withSentryConfig.mock.calls[0] ?? []) as [unknown, Record<string, unknown>];
    expect(options.buildTimeInstrumentation).toBe(false);
  });

  it('OPS-012: toglie experimental.clientTraceMetadata, che withSentryConfig aggiunge, e tiene authInterrupts', async () => {
    // Come la funzione vera: restituisce la configurazione con clientTraceMetadata in experimental.
    mocks.withSentryConfig.mockImplementationOnce((config: unknown) => {
      const base = config as { experimental?: Record<string, unknown> };
      const wrapped = {
        ...base,
        experimental: { ...base.experimental, clientTraceMetadata: ['baggage', 'sentry-trace'] },
      };
      // Il tipo del mock è quello degli altri test ({ wrapped, options }): qui serve la forma della funzione vera.
      return wrapped as unknown as { wrapped: unknown; options: unknown };
    });
    const exported = (await import('../../../next.config')).default as { experimental?: Record<string, unknown> };
    expect(exported.experimental).toEqual({ authInterrupts: true });
  });
});
