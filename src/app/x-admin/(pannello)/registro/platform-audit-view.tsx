// La vista del registro di piattaforma del pannello, /registro (08 OPS-022, §Registro; 07 §Letture; note del piano di
// OPS-T08, decisione 13, e nota della fase test, «Pagine»), senza dati propri: rows sono le righe di
// admin_platform_audit (shop_id NULL) già tagliate a 50 dalla pagina, filters i filtri correnti, page la pagina (da 1)
// e hasNext se esiste una pagina dopo. Il filtro è un modulo GET sulla stessa pagina con l'azione e l'utente (id o
// email) come testo e i giorni da e a; una riga di tabella per riga, con data e ora di Roma (secondi compresi), chi
// (l'email; l'id se l'utente non esiste più; «Sistema»; «Amministratore» senza email), l'azione con il suo codice,
// l'oggetto, l'IP e il browser; before e after, se ci sono, come JSON in un <details>.
import type { AuditFilters, PlatformAuditRow } from '@/server/db/audit-read';
import { Pager } from '../panel-ui';

const NONE = '—';

const DATE_TIME = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Un istante come gg/mm/aaaa HH:MM:SS nel fuso di Roma. */
function formatDateTime(date: Date): string {
  const parts = Object.fromEntries(DATE_TIME.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Chi ha agito: il sistema, l'email dell'utente (o dell'amministratore), l'id se l'utente non esiste più. */
function actorOf(row: PlatformAuditRow): string {
  if (row.actorType === 'system') return 'Sistema';
  if (row.actorType === 'admin') {
    if (row.actorEmail !== null) return `${row.actorEmail} (amministratore)`;
    return row.actorUserId === null ? 'Amministratore' : `Amministratore (${row.actorUserId})`;
  }
  return row.actorEmail ?? row.actorUserId ?? NONE;
}

/** L'oggetto dell'azione: object_type e object_id. */
function objectOf(row: PlatformAuditRow): string {
  const parts = [row.objectType, row.objectId].filter((part): part is string => part !== null && part !== '');
  return parts.length === 0 ? NONE : parts.join(' ');
}

const present = (value: unknown) => value !== null && value !== undefined;

/** before e after come JSON (il testo lo sostituisce React: un marcatore resta testo); niente se mancano tutti e due. */
function ChangeDetails({ before, after }: { before: unknown; after: unknown }) {
  if (!present(before) && !present(after)) return null;
  return (
    <details>
      <summary>Dettagli</summary>
      {present(before) ? (
        <>
          <p>Prima:</p>
          <pre>{JSON.stringify(before, null, 2)}</pre>
        </>
      ) : null}
      {present(after) ? (
        <>
          <p>Dopo:</p>
          <pre>{JSON.stringify(after, null, 2)}</pre>
        </>
      ) : null}
    </details>
  );
}

export function PlatformAuditView({
  rows,
  filters,
  page,
  hasNext,
}: {
  rows: readonly PlatformAuditRow[];
  filters: AuditFilters;
  page: number;
  hasNext: boolean;
}) {
  return (
    <main>
      <h1>Registro</h1>
      <form method="get" action="/registro" role="search">
        <label htmlFor="registro-azione">Azione</label>{' '}
        <input id="registro-azione" type="text" name="azione" defaultValue={filters.action ?? ''} />{' '}
        <label htmlFor="registro-utente">Utente (id o email)</label>{' '}
        <input id="registro-utente" type="text" name="utente" defaultValue={filters.user ?? ''} />{' '}
        <label htmlFor="registro-da">Dal</label>{' '}
        <input id="registro-da" type="date" name="da" defaultValue={filters.from ?? ''} />{' '}
        <label htmlFor="registro-a">Al</label>{' '}
        <input id="registro-a" type="date" name="a" defaultValue={filters.to ?? ''} />{' '}
        <button type="submit">Filtra</button>
      </form>
      {rows.length === 0 ? (
        <p>Nessuna riga</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Data e ora</th>
              <th scope="col">Chi</th>
              <th scope="col">Azione</th>
              <th scope="col">Oggetto</th>
              <th scope="col">IP</th>
              <th scope="col">Browser</th>
              <th scope="col">Dati</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{formatDateTime(row.createdAt)}</td>
                <td>{actorOf(row)}</td>
                <td>{row.action}</td>
                <td>{objectOf(row)}</td>
                <td>{row.ip ?? ''}</td>
                <td>{row.userAgent ?? ''}</td>
                <td>
                  <ChangeDetails before={row.before} after={row.after} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pager
        path="/registro"
        keep={{ azione: filters.action ?? '', utente: filters.user ?? '', da: filters.from ?? '', a: filters.to ?? '' }}
        page={page}
        hasNext={hasNext}
      />
    </main>
  );
}
