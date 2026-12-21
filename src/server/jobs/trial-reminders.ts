// Il lavoro `modules.trialReminders` (04 MOD-008, MOD-005; 02 trials_ending; 05 §Lavori periodici; MOD-T02, note (4) e
// (5) del piano). Ogni giorno alle 9:00 di Roma prenota con trials_ending(3) le prove che finiscono entro 3 giorni; per
// ciascuna legge nome e sottodominio del negozio e le email dei titolari attivi, e accoda un'email `trial-ending` per
// titolare, con il nome del modulo dal registro (per un codice tolto dal registro, il codice) e il link alla pagina
// Abbonamento del negozio. La prenotazione precede l'accodamento: una prova il cui accodamento fallisce non riceve il
// promemoria al giro successivo (al più una volta, come vuole trials_ending). Un errore su una prova non ferma le
// altre: il lavoro le completa, scrive nel log il motivo senza valori e alla fine fallisce. L'esito in pgboss.job ha
// solo i conteggi. Usa il pool del processo: nel worker app_worker. Gestore e pianificazione li registra registry.ts.
import { errorMessage, withoutAddress } from '@/lib/errors';
import { MODULES } from '@/modules/registry';
import { loginHosts } from '@/server/auth/host-endpoints';
import { shopOwnerContacts } from '@/server/db/shop-owners';
import { reserveEndingTrials } from '@/server/db/trial-reminders';
import { enqueueEmail, type JobSender } from '@/server/email/enqueue';

/** La coda del lavoro (05 §Lavori periodici; la crea ensureQueues). */
export const TRIAL_REMINDERS_QUEUE = 'modules.trialReminders';
/** Ogni giorno alle 9:00, nel fuso delle pianificazioni (Europe/Rome). */
export const TRIAL_REMINDERS_CRON = '0 9 * * *';
/** Il promemoria parte quando mancano al più 3 giorni alla fine della prova (MOD-008). */
export const TRIAL_REMINDER_DAYS = 3;

export interface TrialRemindersDeps {
  /** L'istanza pg-boss con cui accodare le email. */
  boss: JobSender;
  /** Il dominio dei link; senza, PUBLIC_BASE_DOMAIN del worker. */
  publicBaseDomain?: string;
}

/** L'esito del lavoro: solo conteggi, nessun dato. */
export interface TrialRemindersResult {
  trials: number;
  emails: number;
}

/** Il nome del modulo dal registro; per un codice che non c'è più, il codice stesso. */
function moduleName(code: string): string {
  return MODULES.find((manifest) => manifest.code === code)?.name ?? code;
}

/** Prenota le prove che finiscono e accoda i promemoria ai titolari; fallisce alla fine se qualcosa non è riuscito. */
export async function sendTrialReminders(deps: TrialRemindersDeps): Promise<TrialRemindersResult> {
  const hosts = loginHosts(deps.publicBaseDomain ?? process.env.PUBLIC_BASE_DOMAIN ?? 'localhost');
  let trials;
  try {
    trials = await reserveEndingTrials(TRIAL_REMINDER_DAYS);
  } catch (error) {
    // Gli errori del database escono come DbError, senza valori (00 §4.2).
    console.error(`Lavoro ${TRIAL_REMINDERS_QUEUE} non riuscito: ${errorMessage(error)}`);
    throw error;
  }

  let emails = 0;
  let failures = 0;
  for (const trial of trials) {
    let contacts;
    try {
      contacts = await shopOwnerContacts(trial.shopId);
    } catch (error) {
      failures += 1;
      console.error(`Lavoro ${TRIAL_REMINDERS_QUEUE}: titolari di una prova non letti (${errorMessage(error)}).`);
      continue;
    }
    const data = {
      shopName: contacts.name,
      moduleName: moduleName(trial.moduleCode),
      endsAt: trial.endsAt.toISOString(),
      billingUrl: `${hosts.protocol}://${hosts.app}/n/${contacts.subdomain}/abbonamento`,
    };
    for (const to of contacts.ownerEmails) {
      try {
        await enqueueEmail(deps.boss, { to, template: 'trial-ending', data });
        emails += 1;
      } catch (error) {
        failures += 1;
        console.error(`Lavoro ${TRIAL_REMINDERS_QUEUE}: promemoria non accodato (${withoutAddress(error, to)}).`);
      }
    }
  }
  if (failures > 0) {
    throw new Error(`Lavoro ${TRIAL_REMINDERS_QUEUE}: ${failures} promemoria delle prove non accodati.`);
  }
  return { trials: trials.length, emails };
}
