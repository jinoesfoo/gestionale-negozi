// La configurazione di Sentry letta dall'ambiente (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026).
// Senza import dell'SDK: la usa anche il layout radice per i meta del browser, che così non porta Sentry in ogni
// pagina. sentryRuntimeConfig: senza DSN, o con il segnaposto dell'avvio iniziale, Sentry non parte (sviluppo, CI,
// primo avvio dei server). browserSentryMeta: i meta sentry-dsn, sentry-environment e sentry-release, letti all'ora
// della richiesta: il pacchetto del browser non contiene nessun DSN, e un'unica immagine serve test e prod.
import { appVersion, isPlaceholder } from '@/config/env';
import type { SentryRuntimeConfig } from './sentry-options';

type Env = Record<string, string | undefined>;

export function sentryRuntimeConfig(env: Env): SentryRuntimeConfig | null {
  const dsn = env.SENTRY_DSN;
  if (dsn === undefined || dsn === '' || isPlaceholder(dsn)) return null;
  return { dsn, environment: env.APP_ENV ?? 'dev', release: appVersion(env) };
}

export interface SentryMeta {
  name: 'sentry-dsn' | 'sentry-environment' | 'sentry-release';
  content: string;
}

export function browserSentryMeta(env: Env): SentryMeta[] {
  const config = sentryRuntimeConfig(env);
  if (config === null) return [];
  return [
    { name: 'sentry-dsn', content: config.dsn },
    { name: 'sentry-environment', content: config.environment },
    { name: 'sentry-release', content: config.release },
  ];
}
