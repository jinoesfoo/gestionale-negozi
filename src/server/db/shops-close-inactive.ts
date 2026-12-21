// Le chiamate al database del lavoro shops.closeInactiveTrials (07 ADM-013; 02 §Funzioni di piattaforma, riga di
// shops_close_inactive_trials; 05 §Lavori periodici; ADM-T03, nota (7) del piano): le chiama il lavoro con il pool del
// processo, cioè app_worker, l'unico ruolo che può eseguire la funzione. La funzione avvisa (trial_inactivity_warned_at
// = now(), riga shop_inactivity_warned) o chiude (closed_at = now(), riga shop_closed_inactive) da sé, nella sua
// transazione, e restituisce le righe trattate: ogni avviso e ogni chiusura arrivano una sola volta. I giorni li legge
// da platform_config_get() (W), come suspendedDaysBeforeClose in billing-sweep.ts. Gli errori escono come DbError, senza
// valori (00 §4.2).
import { getPool } from './client';
import { toDbError } from './errors';

/** Una riga di shops_close_inactive_trials: il negozio e che cosa gli è successo (warn o closed). */
export interface InactiveTrialRow {
  shopId: string;
  action: string;
}

/** I giorni che servono al lavoro, da platform_config. */
export interface InactiveTrialsConfig {
  /** trialInactiveDaysBeforeClose: i giorni di inattività prima della chiusura (l'avviso parte 7 giorni prima). */
  inactiveDays: number;
  /** closedRetentionDays: i giorni in cui un negozio chiuso si conserva e si può riaprire. */
  retentionDays: number;
}

/** Un numero intero di giorni, almeno 1, da una voce di platform_config; altrimenti un errore con il solo nome. */
function days(value: unknown, key: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new Error(`platform_config: ${key} mancante o non valido.`);
  return number;
}

/** trialInactiveDaysBeforeClose e closedRetentionDays da platform_config (platform_config_get, W). */
export async function inactiveTrialsConfig(): Promise<InactiveTrialsConfig> {
  try {
    const result = await getPool().query<{ key: string; value: unknown }>(
      `SELECT key, value FROM public.platform_config_get()
        WHERE key IN ('trialInactiveDaysBeforeClose', 'closedRetentionDays')`,
    );
    const value = (key: string) => result.rows.find((row) => row.key === key)?.value;
    return {
      inactiveDays: days(value('trialInactiveDaysBeforeClose'), 'trialInactiveDaysBeforeClose'),
      retentionDays: days(value('closedRetentionDays'), 'closedRetentionDays'),
    };
  } catch (error) {
    throw toDbError(error);
  }
}

/** shops_close_inactive_trials(p_days): avvisa e chiude i negozi in prova inattivi e restituisce le righe trattate. */
export async function closeInactiveTrials(inactiveDays: number): Promise<InactiveTrialRow[]> {
  try {
    const result = await getPool().query<{ shop_id: string; action: string }>(
      'SELECT shop_id::text AS shop_id, action::text AS action FROM public.shops_close_inactive_trials($1::int)',
      [inactiveDays],
    );
    return result.rows.map((row) => ({ shopId: row.shop_id, action: row.action }));
  } catch (error) {
    throw toDbError(error);
  }
}
