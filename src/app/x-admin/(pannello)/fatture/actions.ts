'use server';
// Le azioni server dell'elenco delle fatture elettroniche del pannello (07 ADM-014, ADM-010; ADM-T03, note (10), (12)
// del piano e (b), (g), (i) della fase test, 17/12/2026): «Ritenta» (righe error) e «Riemetti» (righe rejected non
// ancora riemesse). Ognuna ha per prima istruzione requireAdmin(), legge shopId e rowId (due UUID), chiama
// requestSdiInvoice, che rilegge la riga e ricontrolla lo stato prima di accodare (00 §4.5), e rimanda all'elenco con
// il parametro esito. Il filtro per stato e la pagina da cui è partita la richiesta si leggono dal Referer (la stessa
// origine lo manda intero) e si tengono solo se validi: il modulo manda solo shopId e rowId.
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { requestSdiInvoice } from '@/server/admin/sdi-requests';
import { requireAdmin } from '@/server/auth/admin-access';
import { accessAuditMeta } from '@/server/auth/access';
import { pageParam, sdiStatusParam } from '../list-params';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Il codice dell'esito (parametro esito) di ogni codice d'errore di requestSdiInvoice. */
const ERROR_NOTICES: Readonly<Record<string, string>> = {
  NOT_FOUND: 'fattura-non-trovata',
  WRONG_STATUS: 'stato-cambiato',
  ALREADY_REISSUED: 'gia-riemessa',
  QUEUE_UNAVAILABLE: 'coda-non-disponibile',
};

const OK_NOTICES = { retry: 'tentativo-accodato', reissue: 'riemissione-accodata' } as const;

/** L'indirizzo dell'elenco con l'esito, e con il filtro e la pagina del Referer se è l'elenco delle fatture. */
function invoicesTarget(referer: string | null, notice: string): string {
  const query = new URLSearchParams();
  if (referer !== null && URL.canParse(referer)) {
    const back = new URL(referer);
    if (back.pathname === '/fatture') {
      const status = sdiStatusParam(back.searchParams.get('stato') ?? undefined);
      const page = pageParam(back.searchParams.get('pagina') ?? undefined);
      if (status !== null) query.set('stato', status);
      if (page > 1) query.set('pagina', String(page));
    }
  }
  query.set('esito', notice);
  return `/fatture?${query.toString()}`;
}

/** Chiede di nuovo l'invio (retry) o la riemissione (reissue) della riga e torna all'elenco con l'esito. */
async function request(adminId: string, formData: FormData, mode: 'retry' | 'reissue'): Promise<never> {
  const requestHeaders = await headers();
  const referer = requestHeaders.get('referer');
  const shopId = formData.get('shopId');
  const rowId = formData.get('rowId');
  if (typeof shopId !== 'string' || !UUID.test(shopId) || typeof rowId !== 'string' || !UUID.test(rowId)) {
    redirect(invoicesTarget(referer, 'fattura-non-trovata'));
  }
  const meta = accessAuditMeta(requestHeaders);
  const result = await requestSdiInvoice(adminId, shopId, rowId, mode, { ip: meta.ip, userAgent: meta.userAgent });
  const notice = result.ok
    ? OK_NOTICES[mode]
    : Object.hasOwn(ERROR_NOTICES, result.code)
      ? ERROR_NOTICES[result.code]!
      : 'richiesta-non-valida';
  redirect(invoicesTarget(referer, notice));
}

/** «Ritenta»: accoda di nuovo l'invio di una riga in errore. */
export async function retryAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  await request(admin.userId, formData, 'retry');
}

/** «Riemetti»: accoda un documento nuovo al posto di una riga scartata. */
export async function reissueAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  await request(admin.userId, formData, 'reissue');
}
