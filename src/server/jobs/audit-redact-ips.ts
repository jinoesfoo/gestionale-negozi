// Il lavoro `audit.redactIps`, ogni giorno alle 4:20 di Roma (08 OPS-023; 05 §Lavori periodici; note del piano di
// OPS-T08, decisione 8): chiama audit_redact_old_ips(90), che azzera l'IP delle righe del registro (di negozio e di
// piattaforma) più vecchie di 90 giorni, e scrive nel log solo il numero di righe aggiornate, mai indirizzi o browser.
// È una scrittura di servizio esente dal registro (OPS-020, src/config/audit-exempt.ts). Usa il pool del processo: nel
// worker app_worker. La pianificazione ha i tentativi della coda: ripetere il lavoro è innocuo. Gestore e
// pianificazione li registra registry.ts.
import { redactOldAuditIps } from '@/server/db/audit-redact';

/** La coda del lavoro (05 §Lavori periodici; la crea ensureQueues). */
export const AUDIT_REDACT_IPS_QUEUE = 'audit.redactIps';
/** Ogni giorno alle 4:20, nel fuso delle pianificazioni (Europe/Rome). */
export const AUDIT_REDACT_IPS_CRON = '20 4 * * *';

/** Gli IP del registro restano 90 giorni (OPS-023): il minimo che audit_redact_old_ips accetta. */
export const AUDIT_IP_RETENTION_DAYS = 90;

/** L'esito del lavoro in pgboss.job: solo il numero di righe aggiornate. */
export interface AuditRedactIpsResult {
  redacted: number;
}

/** Azzera gli IP vecchi del registro; un errore fa fallire il lavoro, che pg-boss ripete. */
export async function auditRedactIpsJob(): Promise<AuditRedactIpsResult> {
  // Gli errori del database escono come DbError, senza valori (00 §4.2): pg-boss li salva così come sono.
  const redacted = await redactOldAuditIps(AUDIT_IP_RETENTION_DAYS);
  console.info(`Lavoro ${AUDIT_REDACT_IPS_QUEUE}: IP azzerato in ${redacted} righe del registro.`);
  return { redacted };
}
