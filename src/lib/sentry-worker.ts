// Sentry nel worker (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», Worker, e
// correzioni della revisione del 19/12/2026). @sentry/node con le opzioni del worker (workerSentryOptions), avviato da
// src/worker.ts dopo la validazione dell'ambiente, solo se SENTRY_DSN non è un segnaposto.
// - captureWorkerError manda gli errori che fermano il worker; sendWorkerTestError l'errore di prova (segnale SIGUSR2);
//   closeWorkerSentry svuota le code allo spegnimento con close(2000): l'SDK aspetta fino a 2 secondi l'elaborazione
//   degli eventi e poi fino a 2 secondi l'invio, quindi circa 4 secondi al più (seconda revisione, 20/12/2026).
// - capturePgBossError manda gli errori di pg-boss con un limite: con il database fermo ogni coda ne emette uno ogni
//   2 secondi, e senza limite la quota di Sentry finirebbe in poche ore. Lo stesso errore (il messaggio senza il
//   suffisso « (Queue: …, Worker: …)» che pg-boss aggiunge) va a Sentry al più una volta ogni 10 minuti, con il numero
//   di quelli saltati (extra.similarErrorsSkipped). pg-boss 12.38.2 emette lo stesso errore in quattro forme (Error
//   veri e copie semplici { ...error, message, stack }): a Sentry arriva sempre un Error PgBossError con il messaggio
//   senza suffisso e lo stack ricevuto; degli altri campi passano solo coda e codice, come tag (detail di PostgreSQL
//   può contenere valori). Dello stack Sentry tiene solo i frame («at …»), non la prima riga con il suffisso.
// - handleWorkerUnhandledRejection: una promessa rifiutata senza gestione va nel registro e a Sentry come errore fatale
//   non gestito, poi si svuotano le code e il worker esce con 1, come fa Node 24 senza Sentry. Lo registra
//   initWorkerSentry al posto dell'integrazione OnUnhandledRejection dell'SDK, che in modalità warn la scriverebbe
//   soltanto, lasciando acceso il worker, e ignorerebbe gli AbortError.
// - workerSentryOptions: le opzioni di Node (src/lib/sentry-node.ts) senza OnUnhandledRejection e senza Dedupe, che
//   scarterebbe senza limite di tempo l'invio dopo 10 minuti, uguale al precedente.
// Senza Sentry avviato le funzioni d'invio non mandano nulla (l'SDK senza client non fa niente).
import { captureException, close, getClient, init, type NodeOptions } from '@sentry/node';
import { nodeSentryOptions, registerDscScrubber, sentryRuntimeConfig } from './sentry-node';
import type { SentryRuntimeConfig } from './sentry-options';
import { sentryTestError } from './sentry-test-error';

type Env = Record<string, string | undefined>;

const CLOSE_TIMEOUT_MS = 2000;

/** Lo stesso errore di pg-boss va a Sentry al più una volta in questo intervallo. */
export const PG_BOSS_ERROR_INTERVAL_MS = 10 * 60 * 1000;

/** Messaggi diversi ricordati dal limite: oltre, la memoria si svuota (pg-boss ne emette pochi, sempre uguali). */
const PG_BOSS_ERROR_KEYS_MAX = 100;

/** Il suffisso che pg-boss aggiunge al messaggio di un errore del ciclo di un worker (worker.js r. 84-89). */
const PG_BOSS_SUFFIX = / \(Queue: [^()]*, Worker: [^()]*\)$/;

const NO_MESSAGE = 'errore di pg-boss senza messaggio';

/** Tag di Sentry: al più 200 caratteri; coda e codice veri sono molto più corti. */
const TAG_MAX_LENGTH = 200;

let started = false;

/** Le opzioni di @sentry/node nel worker: quelle di Node senza OnUnhandledRejection e Dedupe. */
export function workerSentryOptions(config: SentryRuntimeConfig): NodeOptions {
  return nodeSentryOptions(config, ['OnUnhandledRejection', 'Dedupe']);
}

export function initWorkerSentry(env: Env): boolean {
  const config = sentryRuntimeConfig(env);
  if (config === null) return false;
  if (started) return true;
  init(workerSentryOptions(config));
  registerDscScrubber(getClient());
  process.on('unhandledRejection', (reason) => {
    void handleWorkerUnhandledRejection(reason);
  });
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

/**
 * Una promessa rifiutata senza gestione: riga nel registro (senza il motivo, che può non essere un Error), errore
 * fatale non gestito a Sentry, code svuotate, uscita con 1. Un problema di Sentry non impedisce l'uscita.
 */
export async function handleWorkerUnhandledRejection(reason: unknown): Promise<void> {
  try {
    console.error('Worker: promessa rifiutata senza gestione, arresto (dettagli in Sentry).');
    captureException(reason, {
      captureContext: { level: 'fatal' },
      mechanism: { handled: false, type: 'auto.node.onunhandledrejection' },
    });
    await close(CLOSE_TIMEOUT_MS);
  } catch {
    // L'uscita qui sotto avviene comunque.
  } finally {
    process.exit(1);
  }
}

/** L'errore di pg-boss come arriva a Sentry: messaggio senza suffisso e stack ricevuto, nessun altro campo. */
class PgBossError extends Error {
  constructor(message: string, stack: string | undefined) {
    super(message);
    this.name = 'PgBossError';
    if (stack !== undefined) this.stack = stack;
  }
}

interface PgBossErrorFields {
  readonly message: string;
  readonly stack?: string;
  readonly queue?: string;
  readonly code?: string;
}

/** Un campo di un oggetto qualsiasi, senza lanciare (un getter che lancia vale come assente). */
function field(value: object, name: string): unknown {
  try {
    return (value as Record<string, unknown>)[name];
  } catch {
    return undefined;
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function tag(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' && value.length <= TAG_MAX_LENGTH ? value : undefined;
}

/** I campi utili di quello che emette pg-boss (Error vero, copia semplice o altro), senza lanciare. */
function readPgBossError(error: unknown): PgBossErrorFields {
  if (typeof error === 'string') return { message: error.replace(PG_BOSS_SUFFIX, '') };
  if (typeof error !== 'object' || error === null) return { message: NO_MESSAGE };
  const message = text(field(error, 'message'));
  return {
    message: message === undefined ? NO_MESSAGE : message.replace(PG_BOSS_SUFFIX, ''),
    stack: text(field(error, 'stack')),
    queue: tag(field(error, 'queue')),
    code: tag(field(error, 'code')),
  };
}

/**
 * Il limite degli errori di pg-boss: restituisce la funzione per boss.on('error'). `now` dà il tempo in millisecondi
 * da un orologio monotono (nei test un orologio finto): il calcolo usa solo differenze, e l'ora di sistema può saltare
 * avanti o indietro (terza revisione di OPS-T04, 20/12/2026). La finestra di 10 minuti ricomincia a ogni invio, con il
 * conto dei saltati a zero.
 */
export function createPgBossErrorReporter(now: () => number = () => performance.now()): (error: unknown) => void {
  const seen = new Map<string, { sentAt: number; skipped: number }>();
  return (error) => {
    const { message, stack, queue, code } = readPgBossError(error);
    const at = now();
    const previous = seen.get(message);
    if (previous !== undefined && at - previous.sentAt < PG_BOSS_ERROR_INTERVAL_MS) {
      previous.skipped += 1;
      return;
    }
    if (previous === undefined && seen.size >= PG_BOSS_ERROR_KEYS_MAX) seen.clear();
    seen.set(message, { sentAt: at, skipped: 0 });
    captureException(new PgBossError(message, stack), {
      tags: { ...(queue === undefined ? {} : { queue }), ...(code === undefined ? {} : { code }) },
      extra: { similarErrorsSkipped: previous?.skipped ?? 0 },
    });
  };
}

/** Il limite che usa il worker (src/worker.ts, boss.on('error')). */
export const capturePgBossError = createPgBossErrorReporter();
