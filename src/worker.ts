// Worker (01 §Servizi Docker Compose, FON-002; scheletro di FON-T10). Resta corto: avvio, code, registrazione dei
// lavori, arresto; i lavori stanno in src/server/jobs/ (un file per lavoro e registry.ts). Sui server
// `node dist/worker.js`; in sviluppo `pnpm worker` (con .env.worker).
//
// 1. valida l'ambiente del worker come prima istruzione (senza una variabile, o con DATABASE_OWNER_URL anche vuota,
//    scrive il nome ed esce con 1, senza collegarsi a nulla);
// 2. registra i gestori di SIGTERM e SIGINT prima di avviare pg-boss: nel container Node è il processo 1 e ignora i
//    segnali senza gestore (nota (20) di FON-T06); un segnale arrivato durante l'avvio ferma pg-boss appena avviato;
// 3. si collega alla coda come app_jobs (DATABASE_JOBS_URL, schema pgboss), crea e controlla le code con
//    ensureQueues() (una coda esistente con un'altra politica: esce con 1) e registra i gestori dei lavori;
// 4. all'arresto ferma pg-boss aspettando i lavori in corso, entro i 20 secondi di stop_grace_period del worker in
//    infra/compose.yml, ed esce con 0.
// Sentry (08 OPS-012; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», Worker): parte dopo la validazione e
// prima di pg-boss, solo con un SENTRY_DSN vero; riceve gli errori di pg-boss passando da un limite (capturePgBossError,
// revisione di OPS-T04 del 19/12/2026); il segnale SIGUSR2 gli manda l'errore di prova senza fermare il worker;
// all'arresto, dopo pg-boss e prima dell'uscita, si svuotano le sue code.
import { EnvError, parseWorkerEnv, type WorkerEnv } from '@/config/env';
import { isEntryPoint } from '@/lib/entry-point';
import { errorMessage } from '@/lib/errors';
import {
  capturePgBossError,
  captureWorkerError,
  closeWorkerSentry,
  initWorkerSentry,
  sendWorkerTestError,
} from '@/lib/sentry-worker';
import { isEmailSuppressed } from '@/server/db/email-suppressions';
import { createEmailSender } from '@/server/email/provider';
import { createWorkerBoss } from '@/server/jobs/boss';
import { QueueConfigError, ensureQueues } from '@/server/jobs/queues';
import { registerJobs } from '@/server/jobs/registry';

/**
 * Attesa massima dei lavori in corso all'arresto. Poi Sentry svuota le code fino a 2 secondi: tutto dentro i 20
 * secondi di stop_grace_period del worker (infra/compose.yml), dopo cui Docker uccide il processo.
 */
export const WORKER_STOP_TIMEOUT_MS = 8000;

/** Il worker avviato. */
export interface RunningWorker {
  /** Ferma pg-boss, aspettando i lavori in corso fino a WORKER_STOP_TIMEOUT_MS. */
  stop: () => Promise<void>;
}

/** Il processo, per main(): i segnali e l'uscita (nei test un processo finto). */
export interface WorkerProcess {
  on(signal: 'SIGTERM' | 'SIGINT' | 'SIGUSR2', listener: (signal: NodeJS.Signals) => void): unknown;
  exit(code: number): void;
}

type Env = Record<string, string | undefined>;
type Exit = (code: number) => void;

/** Valida l'ambiente; se non va, scrive i nomi delle variabili (mai i valori) e chiede l'uscita con 1. */
function validate(env: Env, exit: Exit): WorkerEnv | undefined {
  try {
    return parseWorkerEnv(env);
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    console.error(`Avvio del worker rifiutato. ${error.message}`);
    exit(1);
    return undefined;
  }
}

/**
 * Avvia pg-boss, crea e controlla le code, registra i lavori. `shouldStop` vero (un segnale arrivato durante l'avvio)
 * ferma la sequenza dopo l'avvio di pg-boss: chi chiama ferma il worker restituito. Un errore chiede l'uscita con 1.
 */
async function launch(parsed: WorkerEnv, exit: Exit, shouldStop: () => boolean): Promise<RunningWorker | undefined> {
  const boss = createWorkerBoss(parsed.DATABASE_JOBS_URL);
  // Senza ascoltatore, un errore di pg-boss (per esempio il database riavviato) farebbe cadere il processo. pg-boss
  // emette Error veri e copie semplici ({ ...error, message, stack }): a Sentry vanno dal limite di capturePgBossError.
  boss.on('error', (error: unknown) => {
    console.error(`Errore della coda dei lavori: ${bossErrorMessage(error)}`);
    capturePgBossError(error);
  });
  const worker: RunningWorker = {
    stop: async () => {
      await boss.stop({ graceful: true, timeout: WORKER_STOP_TIMEOUT_MS });
    },
  };

  try {
    await boss.start();
  } catch (error) {
    console.error(`Avvio del worker non riuscito: la coda dei lavori non risponde (${errorMessage(error)}).`);
    await reportFatal(error);
    exit(1);
    return undefined;
  }
  if (shouldStop()) return worker;

  try {
    await ensureQueues(boss);
  } catch (error) {
    const detail = error instanceof QueueConfigError ? error.message : `code non pronte (${errorMessage(error)})`;
    console.error(`Avvio del worker rifiutato. ${detail}`);
    await boss.stop({ graceful: false }).catch(() => undefined);
    await reportFatal(error);
    exit(1);
    return undefined;
  }
  if (shouldStop()) return worker;

  await registerJobs(boss, { sender: createEmailSender(parsed), isSuppressed: isEmailSuppressed });
  console.log(`Worker avviato (versione ${parsed.APP_VERSION}).`);
  return worker;
}

/** Il messaggio di quello che emette pg-boss, per il registro: un Error o una sua copia semplice; mai un'eccezione. */
function bossErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (typeof error !== 'object' || error === null) return 'errore senza messaggio';
  try {
    const { message } = error as { message?: unknown };
    return typeof message === 'string' ? message : 'errore senza messaggio';
  } catch {
    return 'errore senza messaggio';
  }
}

/**
 * Un errore che ferma il worker va anche a Sentry (OPS-012), e le sue code si svuotano prima dell'uscita: senza,
 * un worker che riparte in ciclo per un errore all'avvio non lascerebbe traccia (rilettura anticipata di OPS-T04, M1).
 * Senza Sentry avviato le due chiamate non fanno niente.
 */
async function reportFatal(error: unknown): Promise<void> {
  captureWorkerError(error);
  await closeWorkerSentry().catch(() => undefined);
}

/** Valida l'ambiente e avvia il worker; un errore scrive il motivo ed esce con 1 (process.exit). */
export async function startWorker(env: Env): Promise<RunningWorker> {
  const exit: Exit = (code) => process.exit(code);
  const parsed = validate(env, exit);
  if (parsed === undefined) return process.exit(1);
  const worker = await launch(parsed, exit, () => false);
  if (worker === undefined) return process.exit(1);
  return worker;
}

/** Il programma del worker: validazione, gestori dei segnali, avvio; un segnale ferma pg-boss ed esce con 0. */
export async function main(env: Env, proc: WorkerProcess = process): Promise<void> {
  const exit: Exit = (code) => proc.exit(code);
  const parsed = validate(env, exit);
  if (parsed === undefined) return;
  initWorkerSentry(env);

  const current: { worker?: RunningWorker } = {};
  let started = false;
  let stopping = false;
  const shutdown = async () => {
    let code = 0;
    try {
      await current.worker?.stop();
    } catch (error) {
      console.error(`Arresto del worker non riuscito: ${errorMessage(error)}`);
      code = 1;
    }
    await closeWorkerSentry().catch(() => undefined);
    exit(code);
  };
  const onSignal = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`Worker: ricevuto ${signal}, arresto.`);
    // Durante l'avvio l'arresto lo fa la sequenza qui sotto, appena pg-boss è avviato.
    if (started) void shutdown();
  };
  proc.on('SIGTERM', onSignal);
  proc.on('SIGINT', onSignal);
  proc.on('SIGUSR2', () => sendWorkerTestError());

  current.worker = await launch(parsed, exit, () => stopping);
  started = true;
  if (current.worker === undefined) return;
  if (stopping) await shutdown();
}

if (isEntryPoint(import.meta.url, 'worker')) {
  main(process.env).catch(async (error: unknown) => {
    console.error(`Avvio del worker non riuscito: ${errorMessage(error)}`);
    await reportFatal(error);
    process.exit(1);
  });
}
