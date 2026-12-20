// Le opzioni di Sentry per Node.js, comuni al server dell'app (@sentry/nextjs) e al worker (@sentry/node) (08 OPS-012 e
// §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry»). Alle opzioni comuni aggiungono:
// - includeServerName: false (il nome del container non serve);
// - beforeSendSpan con il filtro degli span, nel formato statico (withStaticSpan: con traceLifecycle 'static');
// - le integrazioni predefinite senza Console: Next.js scrive gli errori di drizzle con console.error, e le briciole
//   console riporterebbero query e parametri;
// - enableRuntimeChannelInjection: false (revisione di OPS-T04, 19/12/2026): niente riscrittura delle librerie al
//   caricamento (pg, postgres, cron…, @sentry/server-runtime-injection), che serve solo alle tracce, spente.
// sentryRuntimeConfig (src/lib/sentry-config.ts) legge DSN, ambiente e versione.
import { withStaticSpan, type getClient, type NodeOptions } from '@sentry/node';
import type { SentryRuntimeConfig } from './sentry-options';
import { commonSentryOptions } from './sentry-options';
import { scrubDsc, scrubSpan } from './sentry-scrub';

export { sentryRuntimeConfig } from './sentry-config';

/**
 * Le opzioni di Node. `dropped`: altre integrazioni predefinite da togliere oltre a Console (il worker toglie
 * OnUnhandledRejection e Dedupe, src/lib/sentry-worker.ts).
 */
export function nodeSentryOptions(config: SentryRuntimeConfig, dropped: readonly string[] = []): NodeOptions {
  const droppedNames = new Set(['Console', ...dropped]);
  return {
    ...commonSentryOptions(config),
    includeServerName: false,
    enableRuntimeChannelInjection: false,
    beforeSendSpan: withStaticSpan(scrubSpan),
    integrations: (defaults) => defaults.filter((integration) => !droppedNames.has(integration.name)),
  };
}

/** Pulisce il nome della transazione nel contesto della traccia, che va nell'header trace di ogni busta. */
export function registerDscScrubber(client: ReturnType<typeof getClient>): void {
  client?.on('createDsc', scrubDsc);
}
