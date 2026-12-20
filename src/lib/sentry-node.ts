// Le opzioni di Sentry per Node.js, comuni al server dell'app (@sentry/nextjs) e al worker (@sentry/node) (08 OPS-012 e
// §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry»). Alle opzioni comuni aggiungono:
// - includeServerName: false (il nome del container non serve);
// - beforeSendSpan con il filtro degli span, nel formato statico (withStaticSpan: con traceLifecycle 'static');
// - le integrazioni predefinite senza Console: Next.js scrive gli errori di drizzle con console.error, e le briciole
//   console riporterebbero query e parametri;
// - enableRuntimeChannelInjection: false (revisione di OPS-T04, 19/12/2026): niente riscrittura delle librerie al
//   caricamento (pg, postgres, cron…, @sentry/server-runtime-injection), che serve solo alle tracce, spente;
// - stackParser: frameLinesStackParser (seconda revisione di OPS-T04, 20/12/2026), qui sotto.
// sentryRuntimeConfig (src/lib/sentry-config.ts) legge DSN, ambiente e versione.
import { defaultStackParser, withStaticSpan, type getClient, type NodeOptions, type StackFrame } from '@sentry/node';
import type { SentryRuntimeConfig } from './sentry-options';
import { commonSentryOptions } from './sentry-options';
import { scrubDsc, scrubSpan } from './sentry-scrub';

export { sentryRuntimeConfig } from './sentry-config';

/** Una riga di un frame di V8: rientrata, con «at » all'inizio («    at handler (/app/…:10:5)»). */
const FRAME_LINE = /^\s+at /;

/**
 * Il lettore dello stack: quello predefinito di @sentry/node, sulle sole righe dei frame di V8. Il predefinito salta
 * solo la prima riga di error.stack e prende per frame ogni riga che contiene «at » in un punto qualsiasi: le righe
 * dopo la prima di un messaggio su più righe, come la riga «params: …» di un DrizzleQueryError, diventavano frame, con
 * il loro testo nel filename, nel module e nella function (seconda revisione di OPS-T04, 20/12/2026). Stessi argomenti
 * del predefinito: le prime `skipFirstLines` righe si saltano, i primi `framesToPop` frame si tolgono.
 */
export function frameLinesStackParser(stack: string, skipFirstLines = 0, framesToPop = 0): StackFrame[] {
  const frameLines = stack
    .split('\n')
    .slice(skipFirstLines)
    .filter((line) => FRAME_LINE.test(line));
  return defaultStackParser(frameLines.join('\n'), 0, framesToPop);
}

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
    stackParser: frameLinesStackParser,
    beforeSendSpan: withStaticSpan(scrubSpan),
    integrations: (defaults) => defaults.filter((integration) => !droppedNames.has(integration.name)),
  };
}

/** Pulisce il nome della transazione nel contesto della traccia, che va nell'header trace di ogni busta. */
export function registerDscScrubber(client: ReturnType<typeof getClient>): void {
  client?.on('createDsc', scrubDsc);
}
