// jobs:send <coda> (07 ADM-013 e §jobs:send; 05 §Lavori periodici; ADM-T03, note (8) del piano e (f) e (m) della fase
// test). Sostituisce il segnaposto di FON-T06: cambia solo questo file, mai l'elenco di src/cli.ts. Accoda a mano un
// lavoro, senza dati, in una coda pianificata (per esempio nel collaudo, senza aspettare l'orario), con le opzioni
// d'invio della sua pianificazione (manualSendOptions di src/server/jobs/schedules.ts: retryLimit 0 dove c'è). Sono
// ammesse solo le code di JOB_SCHEDULES tranne shops.purge, la cui cancellazione non si lancia a mano: le code non
// pianificate vogliono dati (billing.sync, email.send, invoicing.sdi, exports.build). Da OPS-T08 anche exports.cleanup
// e audit.redactIps, pianificate insieme ai loro gestori.
// L'istanza è quella dell'app (createAppBoss: niente manutenzione né pianificazione) sulla connessione
// DATABASE_JOBS_URL (app_jobs), facoltativa nello schema del CLI: start(), send() e stop(), anche dopo un errore.
// Codici d'uscita: 0 accodato (coda e id del lavoro sullo standard output); 2 uso sbagliato (un solo argomento) o coda
// non ammessa, prima di aprire connessioni; 1 DATABASE_JOBS_URL mancante, oppure avvio o accodamento non riuscito. I
// messaggi degli errori di pg-boss non si stampano mai: possono contenere l'indirizzo del database (00 §4.2).
import { createAppBoss } from '@/server/jobs/boss';
import { JOB_SCHEDULES, manualSendOptions } from '@/server/jobs/schedules';
import type { CliCommand, CliCommandContext } from '../run';

const NAME = 'jobs:send';
const USAGE = `Uso: ${NAME} <coda>`;
const USAGE_EXIT_CODE = 2;
const FAILURE_EXIT_CODE = 1;
/** Perché i messaggi di pg-boss non compaiono nell'uscita. */
const NO_MESSAGE = "il messaggio dell'errore non si stampa: può contenere l'indirizzo del database";

export const command: CliCommand = {
  description: '<coda> — accoda a mano un lavoro senza dati in una coda pianificata, tranne shops.purge (ADM-013).',
  run,
};

/** Le code che si possono accodare a mano, nell'ordine delle pianificazioni. */
function manualQueues(): string[] {
  return JOB_SCHEDULES.map(({ queue }) => queue).filter((queue) => manualSendOptions(queue) !== null);
}

async function run({ args, env, io }: CliCommandContext): Promise<number> {
  const [queue] = args;
  if (args.length !== 1 || queue === undefined) {
    io.err(USAGE);
    return USAGE_EXIT_CODE;
  }
  const options = manualSendOptions(queue);
  if (options === null) {
    io.err(
      `Coda non ammessa. ${NAME} accoda a mano solo le code pianificate, tranne shops.purge: ` +
        `${manualQueues().join(', ')}.`,
    );
    io.err(USAGE);
    return USAGE_EXIT_CODE;
  }

  const url = env.DATABASE_JOBS_URL;
  if (url === undefined || url === '') {
    io.err(`Comando ${NAME} rifiutato: manca DATABASE_JOBS_URL, la connessione alla coda dei lavori (app_jobs).`);
    return FAILURE_EXIT_CODE;
  }

  let boss: ReturnType<typeof createAppBoss>;
  try {
    boss = createAppBoss(url);
  } catch {
    io.err(`Istanza della coda dei lavori non creata (${NO_MESSAGE}).`);
    return FAILURE_EXIT_CODE;
  }
  // Un errore emesso da pg-boss non fa cadere il processo; si scrive che c'è stato, senza il messaggio.
  boss.on('error', () => {
    io.err(`Errore della coda dei lavori (${NO_MESSAGE}).`);
  });
  try {
    try {
      await boss.start();
    } catch {
      io.err(`Avvio della coda dei lavori non riuscito: nessun lavoro accodato (${NO_MESSAGE}).`);
      return FAILURE_EXIT_CODE;
    }
    let id: string | null;
    try {
      id = await boss.send(queue, null, options);
    } catch {
      io.err(`Accodamento nella coda ${queue} non riuscito (${NO_MESSAGE}).`);
      return FAILURE_EXIT_CODE;
    }
    if (id === null) {
      io.err(`Accodamento nella coda ${queue} non riuscito: pg-boss non ha restituito l'id del lavoro.`);
      return FAILURE_EXIT_CODE;
    }
    io.out(`Lavoro accodato nella coda ${queue}: ${id}`);
    return 0;
  } finally {
    // L'istanza serve solo ad accodare: niente da aspettare, si chiude subito anche dopo un errore.
    await boss.stop({ graceful: false }).catch(() => undefined);
  }
}
