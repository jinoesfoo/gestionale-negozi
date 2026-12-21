// In Sentry 11 withSentryConfig sta solo in @sentry/nextjs/config: l'ingresso principale per Node non la esporta più.
import { withSentryConfig } from '@sentry/nextjs/config';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Immagine Docker con il solo server necessario (FON-T06).
  output: 'standalone',
  // `next dev` non scrive AGENTS.md: istruzioni per gli agenti che nessun hook controlla (FON-T01).
  agentRules: false,
  experimental: {
    // forbidden() per il 403 di pagine e azioni server del gestionale (03 ACC-010; ACC-T05, nota (7)(e) del piano).
    authInterrupts: true,
  },
};

// Sentry (08 OPS-012; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», withSentryConfig): nessun segnale a
// sentry.io durante la build (telemetry), mappe dei sorgenti né caricate né marcate, nessun rilascio creato né
// iniettato (la versione arriva da APP_VERSION all'avvio), nessun elenco delle route nel pacchetto del browser,
// nessun tunnel e nessuna credenziale di Sentry.
const config = withSentryConfig(nextConfig, {
  silent: true,
  telemetry: false,
  sourcemaps: { upload: false, injectDebugIds: false },
  release: { create: false, inject: false },
  routeManifestInjection: false,
  // Niente riscrittura delle librerie del server durante la compilazione (pg, pg-pool e altre): serve solo alle
  // tracce, che sono spente.
  buildTimeInstrumentation: false,
});

// withSentryConfig aggiunge experimental.clientTraceMetadata (i meta baggage, sentry-trace, sentry-cache-origin e
// sentry-render-start in ogni pagina), che servono solo alle tracce del caricamento delle pagine: le tracce sono
// spente, e in `next dev` con quei meta le pagine si ricaricavano da sole subito dopo l'apertura.
delete config.experimental?.clientTraceMetadata;

export default config;
