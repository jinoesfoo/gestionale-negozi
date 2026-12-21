// Sentry nel server dell'app (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», App).
// initServerSentry la chiama register() di src/instrumentation.ts dopo startApp(), che ha già validato l'ambiente:
// avvia @sentry/nextjs con le opzioni di Node solo se SENTRY_DSN non è un segnaposto, una volta sola.
// browserSentryMeta sta in src/lib/sentry-config.ts, senza l'SDK, perché la usa il layout radice.
import { getClient, init } from '@sentry/nextjs';
import { sentryRuntimeConfig } from './sentry-config';
import { nodeSentryOptions, registerDscScrubber } from './sentry-node';

export { browserSentryMeta, type SentryMeta } from './sentry-config';

type Env = Record<string, string | undefined>;

let started = false;

export function initServerSentry(env: Env): boolean {
  const config = sentryRuntimeConfig(env);
  if (config === null) return false;
  if (started) return true;
  init(nodeSentryOptions(config));
  registerDscScrubber(getClient());
  started = true;
  return true;
}
