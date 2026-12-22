// Il giorno della cancellazione di un negozio chiuso, come lo calcola shops_to_purge (05 BIL-013; 02 shops_to_purge;
// 08, piano rivisto di OPS-T08 dopo la prima revisione, R2), per l'esportazione: l'email «esportazione pronta»
// (exportNotice) e la pagina /n/<slug>/esporta (shopPurgeAtTx) dicono fino a quando il file si può scaricare. Sta in un
// file a sé, senza connessioni, perché lo importano sia le letture dell'esportazione sia il lavoro shops.purge
// (PURGE_NOTICE_DAYS), che nelle sue prove finge tutto src/server/db/shop-purge.ts.
import { type SQL, sql } from 'drizzle-orm';

/** L'avviso a titolari e amministratore parte 3 giorni prima della cancellazione (BIL-013). */
export const PURGE_NOTICE_DAYS = 3;

/**
 * Il primo momento in cui il negozio della riga `s` di public.shops può essere cancellato: le 3:00 di Roma, l'ora del
 * giro di shops.purge, del giorno di shops_to_purge, cioè il più tardo fra il giorno di chiusura + closedRetentionDays
 * + 1 e il giorno dell'avviso (oggi, se non è ancora partito) + PURGE_NOTICE_DAYS, in giorni di calendario di Roma. È
 * un timestamptz, NULL per un negozio non chiuso, di prova (lo cancella admin:purge-test-shops) o senza closed_at.
 * closedRetentionDays si legge con platform_config_get (U, W), così il frammento si usa dentro withShop sia nell'app
 * sia nel worker. La cancellazione può slittare ancora (un'esportazione in corso, un errore), mai anticipare: la data è
 * il limite da dire a chi scarica. Se quel giorno alle 3:00 è già passato (la cancellazione è stata rinviata), vale il
 * giorno del prossimo giro, oggi prima delle 3:00 di Roma e domani dopo (seconda revisione di OPS-T08, punto 1): la
 * data non è mai nel passato.
 */
export function purgeStartSql(): SQL {
  return sql`CASE WHEN s.status = 'closed' AND NOT s.is_test AND s.closed_at IS NOT NULL THEN
    ((GREATEST((s.closed_at AT TIME ZONE 'Europe/Rome')::date
                 + (SELECT (c.value #>> '{}')::int FROM public.platform_config_get() AS c
                     WHERE c.key = 'closedRetentionDays') + 1,
               (coalesce(s.purge_notice_sent_at, now()) AT TIME ZONE 'Europe/Rome')::date
                 + ${PURGE_NOTICE_DAYS}::int,
               CASE WHEN now() < (((now() AT TIME ZONE 'Europe/Rome')::date::timestamp + interval '3 hours')
                                   AT TIME ZONE 'Europe/Rome')
                    THEN (now() AT TIME ZONE 'Europe/Rome')::date
                    ELSE (now() AT TIME ZONE 'Europe/Rome')::date + 1 END)::timestamp
      + interval '3 hours') AT TIME ZONE 'Europe/Rome') END`;
}
