// Le parti comuni delle viste del pannello (07 ADM-004, ADM-005, ADM-006, ADM-012, ADM-014; ADM-T03, nota (12) del
// piano e (h) della fase test, 17/12/2026): date gg/mm/aaaa nel fuso Europe/Rome, importi in euro it-IT, le etichette
// italiane degli stati, dei tipi di documento, dei piani e dei moduli, il messaggio dell'esito di un'azione
// (role="status" se riuscita, role="alert" se no) e i collegamenti alle pagine vicine di un elenco. Gli stati del
// negozio sono scritti in minuscolo: stanno in mezzo a una riga di dati («in prova», «chiuso»).
import Link from 'next/link';
import { plans } from '@/config/plans';
import { MODULES } from '@/modules/registry';
import type { adminNotice } from '@/server/admin/notices';

/** Il messaggio dell'esito di un'azione, come lo dà adminNotice, oppure null. */
export type PanelNotice = ReturnType<typeof adminNotice>;

/** Un'azione server del pannello, come la ricevono le viste. */
export type PanelAction = (formData: FormData) => Promise<void>;

const NONE = '—';

const DAY = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const EURO = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });

/** Il giorno di Roma di un istante, gg/mm/aaaa; «—» senza data. */
export function formatDay(date: Date | null): string {
  if (date === null) return NONE;
  const parts = Object.fromEntries(DAY.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.day}/${parts.month}/${parts.year}`;
}

/** Un giorno AAAA-MM-GG (la data di un documento, già il giorno di Roma) come gg/mm/aaaa, senza conversioni di fuso. */
export function formatDocumentDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match === null ? day : `${match[3]}/${match[2]}/${match[1]}`;
}

/** Un importo in centesimi, in euro it-IT. */
export function formatEuro(cents: number): string {
  return EURO.format(cents / 100);
}

function labelOf(labels: Readonly<Record<string, string>>, value: string): string {
  return Object.hasOwn(labels, value) ? labels[value]! : value;
}

const SHOP_STATUS_LABELS: Readonly<Record<string, string>> = {
  trial: 'in prova',
  active: 'attivo',
  payment_processing: 'pagamento in corso',
  payment_failed: 'pagamento non riuscito',
  suspended: 'sospeso',
  closed: 'chiuso',
};

const SDI_STATUS_LABELS: Readonly<Record<string, string>> = {
  queued: 'In coda',
  sent: 'Inviata',
  accepted: 'Consegnata',
  rejected: 'Scartata',
  error: 'Errore',
};

const KIND_LABELS: Readonly<Record<string, string>> = { invoice: 'Fattura', credit_note: 'Nota di credito' };

/** Lo stato di un negozio in italiano. */
export function shopStatusLabel(status: string): string {
  return labelOf(SHOP_STATUS_LABELS, status);
}

/** Lo stato di una fattura elettronica in italiano. */
export function sdiStatusLabel(status: string): string {
  return labelOf(SDI_STATUS_LABELS, status);
}

/** Il tipo di documento in italiano: «Fattura» o «Nota di credito». */
export function kindLabel(kind: string): string {
  return labelOf(KIND_LABELS, kind);
}

/** Il nome di un piano del listino (src/config/plans.ts); il codice se non c'è più, «—» senza piano. */
export function planName(code: string | null): string {
  if (code === null) return NONE;
  return plans.find((plan) => plan.code === code)?.name ?? code;
}

/** Il nome di un modulo del registro (src/modules/registry.ts); il codice se non c'è più. */
export function moduleName(code: string): string {
  return MODULES.find((module) => module.code === code)?.name ?? code;
}

/** Il messaggio dell'esito di un'azione: role="status" se riuscita, role="alert" se no; niente senza esito. */
export function NoticeMessage({ notice }: { notice: PanelNotice }) {
  if (notice === null) return null;
  return <p role={notice.kind === 'ok' ? 'status' : 'alert'}>{notice.text}</p>;
}

/**
 * I collegamenti alle pagine vicine di un elenco, con i parametri da tenere (q o stato): «Pagina precedente» da pagina 2
 * in poi (la prima senza il parametro pagina), «Pagina successiva» solo se ce n'è una.
 */
export function Pager({
  path,
  keep,
  page,
  hasNext,
}: {
  path: string;
  keep: Readonly<Record<string, string>>;
  page: number;
  hasNext: boolean;
}) {
  if (page <= 1 && !hasNext) return null;
  const href = (target: number) => {
    const query = new URLSearchParams(Object.entries(keep).filter(([, value]) => value !== ''));
    if (target > 1) query.set('pagina', String(target));
    const search = query.toString();
    return search === '' ? path : `${path}?${search}`;
  };
  return (
    <nav aria-label="Pagine">
      {page > 1 ? <Link href={href(page - 1)}>Pagina precedente</Link> : null}{' '}
      {hasNext ? <Link href={href(page + 1)}>Pagina successiva</Link> : null}
    </nav>
  );
}
