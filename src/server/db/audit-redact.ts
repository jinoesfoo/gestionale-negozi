// La query del lavoro audit.redactIps (08 OPS-023; 02 audit_redact_old_ips; note del piano di OPS-T08, decisione 8).
// Il lavoro la chiama con il pool del processo, cioè app_worker, l'unico ruolo che può eseguire audit_redact_old_ips
// (W): la funzione è SECURITY DEFINER, tocca le righe di audit_log di tutti i negozi e della piattaforma senza contesto
// e azzera solo ip, mai user_agent, confrontando con now() del database (00 §5). Un'istruzione a sé, senza una
// transazione propria. Gli errori escono come DbError, senza valori e con il codice SQLSTATE (00 §4.2): un numero di
// giorni sotto 90 è rifiutato con 22023.
import { getPool } from './client';
import { toDbError } from './errors';

/** audit_redact_old_ips(days): azzera l'IP delle righe del registro più vecchie dei giorni dati; restituisce quante. */
export async function redactOldAuditIps(days: number): Promise<number> {
  try {
    const result = await getPool().query<{ redacted: number }>(
      'SELECT public.audit_redact_old_ips($1::int) AS redacted',
      [days],
    );
    return result.rows[0]?.redacted ?? 0;
  } catch (error) {
    throw toDbError(error);
  }
}
