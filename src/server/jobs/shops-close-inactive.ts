// Il lavoro `shops.closeInactiveTrials`, ogni giorno alle 8:00 di Roma (07 ADM-013; 05 §Lavori periodici; 02
// shops_close_inactive_trials; ADM-T03, note (6) e (7) del piano e (d) ed (e) della fase test). Legge
// trialInactiveDaysBeforeClose e closedRetentionDays da platform_config_get() e chiama
// shops_close_inactive_trials(trialInactiveDaysBeforeClose), che avvisa i negozi in prova inattivi da 7 giorni meno del
// limite e chiude quelli inattivi oltre il limite con l'avviso di almeno 7 giorni prima, scrivendo da sé le righe di
// registro e restituendo (negozio, azione). Per ogni riga legge nome, sottodominio e titolari attivi del negozio e
// accoda a ciascun titolare:
// - warn: l'email shop-inactivity-warning { shopName, closeOn, shopUrl }, con closeOn il giorno di Roma di questo giro
//   più 7 giorni (AAAA-MM-GG);
// - closed: l'email shop-closed-inactive { shopName, keepUntil, shopUrl }, con keepUntil il giorno di Roma della
//   chiusura (questo giro) più closedRetentionDays;
// e shopUrl il link alla pagina del negozio sull'host dell'app (<app>/n/<sottodominio>). L'avviso e la chiusura li ha
// già fatti la funzione: un'email non accodata non li annulla (l'avviso resta prenotato e non riparte, come le prove
// di MOD-T02; il negozio si chiude comunque dopo 7 giorni e si può riaprire dal pannello). Un negozio non riuscito non
// ferma gli altri: il lavoro li completa, scrive nel log solo azione e codice dell'errore (mai indirizzi, nomi, id o
// messaggi, 00 §4.2) e alla fine fallisce con un errore che dice solo quanti negozi non sono riusciti; la
// pianificazione è senza nuovi tentativi (retryLimit 0), perché un secondo tentativo non ritroverebbe gli avvisi già
// prenotati e finirebbe bene, nascondendo il fallimento. L'esito in pgboss.job ha solo i conteggi. Usa il pool del
// processo: nel worker app_worker. Gestore e pianificazione li registra registry.ts.
import { loginHosts } from '@/server/auth/host-endpoints';
import { shopOwnerContacts } from '@/server/db/shop-owners';
import { closeInactiveTrials, type InactiveTrialRow, inactiveTrialsConfig } from '@/server/db/shops-close-inactive';
import { enqueueEmail, type JobSender } from '@/server/email/enqueue';

/** La coda del lavoro (05 §Lavori periodici; la crea ensureQueues). */
export const SHOPS_CLOSE_INACTIVE_QUEUE = 'shops.closeInactiveTrials';
/** Ogni giorno alle 8:00, nel fuso delle pianificazioni (Europe/Rome). */
export const SHOPS_CLOSE_INACTIVE_CRON = '0 8 * * *';
/** I giorni fra l'avviso di inattività e la chiusura (05 §Lavori periodici, ADM-013). */
export const INACTIVITY_WARNING_DAYS = 7;

export interface ShopsCloseInactiveDeps {
  /** L'istanza pg-boss con cui accodare le email. */
  boss: JobSender;
  /** Il dominio dei link; senza, PUBLIC_BASE_DOMAIN del worker. */
  publicBaseDomain?: string;
}

/** L'esito del lavoro in pgboss.job: solo conteggi, nessun dato. */
export interface ShopsCloseInactiveResult {
  /** I negozi avvisati, con le email a tutti i titolari attivi accodate. */
  warned: number;
  /** I negozi chiusi, con le email a tutti i titolari attivi accodate. */
  closed: number;
  /** I negozi non riusciti: con almeno uno il lavoro termina con errore, quindi nell'esito è sempre 0. */
  failed: number;
}

/** Un codice che si può scrivere nel log: lettere, cifre, «_», «.» e «-», da 1 a 64 caratteri (come shops-purge.ts). */
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Il codice di un errore: la proprietà `code` se rispetta SAFE_CODE, altrimenti il nome se lo rispetta, altrimenti
 * unknown; mai il messaggio, che può contenere un indirizzo.
 */
function errorCode(error: unknown): string {
  const { code, name } = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    name?: unknown;
  };
  for (const candidate of [code, name]) {
    if (typeof candidate === 'string' && SAFE_CODE.test(candidate)) return candidate;
  }
  return 'unknown';
}

/** Il giorno di calendario nel fuso di Roma, come anno-mese-giorno (la forma di en-CA). */
const ROME_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Rome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Il giorno di Roma dell'istante più `days` giorni di calendario, come AAAA-MM-GG. */
function romeDayAfter(at: Date, days: number): string {
  const [year, month, day] = ROME_DAY.format(at).split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + days)).toISOString().slice(0, 10);
}

/** Un giro del lavoro: avvisi e chiusure, con le email ai titolari; fallisce alla fine se un negozio non è riuscito. */
export async function runShopsCloseInactive(deps: ShopsCloseInactiveDeps): Promise<ShopsCloseInactiveResult> {
  const hosts = loginHosts(deps.publicBaseDomain ?? process.env.PUBLIC_BASE_DOMAIN ?? 'localhost');

  let retentionDays: number;
  let rows: InactiveTrialRow[];
  try {
    const config = await inactiveTrialsConfig();
    retentionDays = config.retentionDays;
    rows = await closeInactiveTrials(config.inactiveDays);
  } catch (error) {
    // Gli errori del database escono come DbError, senza valori (00 §4.2).
    console.error(
      `Lavoro ${SHOPS_CLOSE_INACTIVE_QUEUE}: negozi in prova inattivi non trattati (codice ${errorCode(error)}).`,
    );
    throw error;
  }

  // Avviso e chiusura sono di adesso: la funzione li ha appena scritti con now().
  const now = new Date();
  const closeOn = romeDayAfter(now, INACTIVITY_WARNING_DAYS);
  const keepUntil = romeDayAfter(now, retentionDays);

  /** Accoda le email ai titolari attivi del negozio; vero se sono partite tutte. */
  async function notifyOwners(row: InactiveTrialRow): Promise<boolean> {
    if (row.action !== 'warn' && row.action !== 'closed') {
      console.error(`Lavoro ${SHOPS_CLOSE_INACTIVE_QUEUE}: un negozio con un'azione sconosciuta.`);
      return false;
    }
    const step = row.action === 'warn' ? 'avviso' : 'chiusura';
    let shop;
    try {
      shop = await shopOwnerContacts(row.shopId);
    } catch (error) {
      console.error(
        `Lavoro ${SHOPS_CLOSE_INACTIVE_QUEUE}: titolari di un negozio non letti (${step}, codice ${errorCode(error)}).`,
      );
      return false;
    }
    const shopUrl = `${hosts.protocol}://${hosts.app}/n/${shop.subdomain}`;
    let ok = true;
    for (const to of shop.ownerEmails) {
      try {
        if (row.action === 'warn') {
          await enqueueEmail(deps.boss, {
            to,
            template: 'shop-inactivity-warning',
            data: { shopName: shop.name, closeOn, shopUrl },
          });
        } else {
          await enqueueEmail(deps.boss, {
            to,
            template: 'shop-closed-inactive',
            data: { shopName: shop.name, keepUntil, shopUrl },
          });
        }
      } catch (error) {
        // Gli altri titolari ricevono comunque la loro email.
        ok = false;
        console.error(
          `Lavoro ${SHOPS_CLOSE_INACTIVE_QUEUE}: email a un titolare non accodata (${step}, codice ${errorCode(error)}).`,
        );
      }
    }
    return ok;
  }

  let warned = 0;
  let closed = 0;
  let failed = 0;
  for (const row of rows) {
    if (!(await notifyOwners(row))) failed += 1;
    else if (row.action === 'warn') warned += 1;
    else closed += 1;
  }

  if (failed > 0) {
    const shopsText = failed === 1 ? '1 negozio non riuscito' : `${failed} negozi non riusciti`;
    throw new Error(`Lavoro ${SHOPS_CLOSE_INACTIVE_QUEUE}: ${shopsText} (email ai titolari non accodate).`);
  }
  return { warned, closed, failed };
}

/** Un giro del lavoro con le dipendenze del processo del worker. */
export async function shopsCloseInactiveJob(deps: { boss: JobSender }): Promise<ShopsCloseInactiveResult> {
  return runShopsCloseInactive({ boss: deps.boss });
}
