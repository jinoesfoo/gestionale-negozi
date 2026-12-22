// La vista del registro del negozio, /n/<slug>/registro (08 OPS-022, §Registro; note del piano di OPS-T08, decisione
// 12, e nota della fase test, «Pagine»), senza dati propri: rows sono le righe del registro già tagliate a 50 dalla
// pagina, members i membri del negozio e actions le azioni presenti nel suo registro (per i filtri), filters i filtri
// correnti, page la pagina (da 1) e hasNext se esiste una pagina dopo. Il banner di fatturazione lo mette la pagina.
// Il filtro è un modulo GET sulla stessa pagina (utente, azione, da, a); una riga di tabella per riga del registro, con
// data e ora di Roma (secondi compresi), chi, l'azione con il suo codice (le etichette italiane sono fuori dal
// compito), l'oggetto e l'IP; before e after, se ci sono, come JSON in un <details>. I collegamenti alle pagine vicine
// conservano i filtri e portano sempre il numero della pagina.
import Link from 'next/link';
import {
  AUDIT_USER_ADMIN,
  AUDIT_USER_SYSTEM,
  type AuditFilters,
  type AuditMember,
  type ShopAuditRow,
} from '@/server/db/audit-read';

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

/** Chi ha agito: il sistema, un amministratore, il membro con nome ed email, oppure l'id dell'utente che non c'è più. */
function actorOf(row: ShopAuditRow): string {
  if (row.actorType === 'system') return 'Sistema';
  if (row.actorType === 'admin') return 'Amministratore';
  if (row.actorName !== null && row.actorEmail !== null) return `${row.actorName} (${row.actorEmail})`;
  return row.actorEmail ?? row.actorName ?? row.actorUserId ?? NONE;
}

/** L'oggetto dell'azione: object_type e object_id. */
function objectOf(row: ShopAuditRow): string {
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

/** I collegamenti alle pagine vicine, con i filtri correnti e il numero della pagina. */
function PageLinks({
  path,
  filters,
  page,
  hasNext,
}: {
  path: string;
  filters: AuditFilters;
  page: number;
  hasNext: boolean;
}) {
  if (page <= 1 && !hasNext) return null;
  const href = (target: number) => {
    const query = new URLSearchParams();
    for (const [name, value] of [
      ['utente', filters.user],
      ['azione', filters.action],
      ['da', filters.from],
      ['a', filters.to],
    ] as const) {
      if (value !== null && value !== '') query.set(name, value);
    }
    query.set('pagina', String(target));
    return `${path}?${query.toString()}`;
  };
  return (
    <nav aria-label="Pagine">
      {page > 1 ? <Link href={href(page - 1)}>Pagina precedente</Link> : null}{' '}
      {hasNext ? <Link href={href(page + 1)}>Pagina successiva</Link> : null}
    </nav>
  );
}

export function ShopAuditView({
  slug,
  rows,
  members,
  actions,
  filters,
  page,
  hasNext,
}: {
  slug: string;
  rows: readonly ShopAuditRow[];
  members: readonly AuditMember[];
  actions: readonly string[];
  filters: AuditFilters;
  page: number;
  hasNext: boolean;
}) {
  const path = `/n/${slug}/registro`;
  const knownUser =
    filters.user === null ||
    filters.user === AUDIT_USER_SYSTEM ||
    filters.user === AUDIT_USER_ADMIN ||
    members.some((member) => member.userId === filters.user);
  // Un filtro che non è fra le scelte (un utente che non è più membro, un'azione che non c'è più) resta visibile.
  const actionChoices =
    filters.action === null || actions.includes(filters.action) ? actions : [...actions, filters.action];
  return (
    <>
      <h1>Registro</h1>
      <form method="get" action={path}>
        <label htmlFor="registro-utente">Utente</label>{' '}
        <select id="registro-utente" name="utente" defaultValue={filters.user ?? ''}>
          <option value="">Tutti</option>
          {members.map((member) => (
            <option key={member.userId} value={member.userId}>
              {`${member.name} (${member.email})`}
            </option>
          ))}
          {knownUser ? null : <option value={filters.user ?? ''}>{filters.user}</option>}
          <option value={AUDIT_USER_SYSTEM}>Sistema</option>
          <option value={AUDIT_USER_ADMIN}>Amministratore</option>
        </select>{' '}
        <label htmlFor="registro-azione">Azione</label>{' '}
        <select id="registro-azione" name="azione" defaultValue={filters.action ?? ''}>
          <option value="">Tutte</option>
          {actionChoices.map((action) => (
            <option key={action} value={action}>
              {action}
            </option>
          ))}
        </select>{' '}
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
                <td>
                  <ChangeDetails before={row.before} after={row.after} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <PageLinks path={path} filters={filters} page={page} hasNext={hasNext} />
    </>
  );
}
