// Sentry nel worker (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», Worker).
// @sentry/node con le opzioni di Node, avviato da src/worker.ts dopo la validazione dell'ambiente, solo se SENTRY_DSN
// non è un segnaposto. captureWorkerError manda gli errori di pg-boss; sendWorkerTestError l'errore di prova (segnale
// SIGUSR2); closeWorkerSentry svuota le code allo spegnimento, aspettando al più 2 secondi (dentro i 10 di
// `docker stop`). Senza Sentry avviato, le tre funzioni non fanno nulla.
import { captureException, close, getClient, init } from '@sentry/node';
import { nodeSentryOptions, registerDscScrubber, sentryRuntimeConfig } from './sentry-node';
import { sentryTestError } from './sentry-test-error';

type Env = Record<string, string | undefined>;

const CLOSE_TIMEOUT_MS = 2000;

let started = false;

export function initWorkerSentry(env: Env): boolean {
  const config = sentryRuntimeConfig(env);
  if (config === null) return false;
  if (started) return true;
  init(nodeSentryOptions(config));
  registerDscScrubber(getClient());
  started = true;
  return true;
}

export function captureWorkerError(error: unknown): void {
  captureException(error);
}

export function sendWorkerTestError(): void {
  captureException(sentryTestError('worker'));
}

export async function closeWorkerSentry(): Promise<void> {
  await close(CLOSE_TIMEOUT_MS);
}
