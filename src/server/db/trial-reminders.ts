// La prenotazione dei promemoria delle prove (04 MOD-008; 02 trials_ending; MOD-T02, nota (4) del piano): la chiama il
// lavoro modules.trialReminders con il pool del processo, cioè app_worker, l'unico ruolo che può eseguire la funzione.
// La funzione prenota da sé le righe (trial_reminder_sent_at = now()) e le restituisce: ogni prova arriva una sola
// volta. Gli errori escono come DbError, senza valori (00 §4.2).
import { getPool } from './client';
import { toDbError } from './errors';

/** Una prova prenotata da trials_ending: negozio, codice del modulo e fine della prova. */
export interface EndingTrial {
  shopId: string;
  moduleCode: string;
  endsAt: Date;
}

/** trials_ending(days): prenota e restituisce le prove che finiscono entro `days` giorni. */
export async function reserveEndingTrials(days: number): Promise<EndingTrial[]> {
  try {
    const result = await getPool().query<{ shop_id: string; module_code: string; ends_at: Date }>(
      'SELECT shop_id::text AS shop_id, module_code, ends_at FROM public.trials_ending($1)',
      [days],
    );
    return result.rows.map((row) => ({ shopId: row.shop_id, moduleCode: row.module_code, endsAt: row.ends_at }));
  } catch (error) {
    throw toDbError(error);
  }
}
