// I parametri dell'indirizzo degli elenchi del pannello (07 ADM-004, ADM-014; ADM-T03, nota (12) del piano e (h) della
// fase test, 17/12/2026), letti dalle pagine negozi/, fatture/ e fatture-archiviate/ e dalle azioni di fatture/:
// - pagina: 50 righe per pagina; vale solo un intero da 1 scritto in cifre (altrimenti 1); le letture chiedono 51 righe
//   da (pagina − 1) × 50, per sapere se esiste una pagina dopo;
// - q: il testo cercato senza spazi ai lati ('' se manca);
// - stato: uno dei cinque stati delle fatture elettroniche, altrimenti nessun filtro;
// - esito: il codice del messaggio dell'esito di un'azione, letto da adminNotice.
import type { SdiStatus } from '@/server/db/sdi-invoices';

export type SearchParams = Record<string, string | string[] | undefined>;

export const PAGE_SIZE = 50;

/** L'offset più alto che le funzioni del database accettano (int): oltre, la pagina non vale. */
const MAX_OFFSET = 2_147_483_647;

export const SDI_STATUSES = ['queued', 'sent', 'accepted', 'rejected', 'error'] as const satisfies readonly SdiStatus[];

/** Il valore di un parametro scritto una volta sola; ripetuto o mancante vale undefined. */
export function textParam(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Il testo cercato, senza spazi ai lati; '' se manca. */
export function searchParam(value: string | string[] | undefined): string {
  return (textParam(value) ?? '').trim();
}

/** La pagina corrente, da 1: solo cifre, intero da 1 e con un offset che il database accetta; altrimenti 1. */
export function pageParam(value: string | string[] | undefined): number {
  const text = textParam(value);
  if (text === undefined || !/^\d+$/.test(text)) return 1;
  const page = Number(text);
  if (!Number.isSafeInteger(page) || page < 1 || (page - 1) * PAGE_SIZE > MAX_OFFSET) return 1;
  return page;
}

/** Limite e offset della lettura di una pagina: una riga in più, per sapere se esiste una pagina dopo. */
export function pageWindow(page: number): { limit: number; offset: number } {
  return { limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE };
}

/** Le righe da mostrare (al più 50) e se esiste una pagina dopo. */
export function pageRows<T>(rows: readonly T[]): { rows: T[]; hasNext: boolean } {
  return { rows: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE };
}

/** Lo stato delle fatture del filtro, se è uno dei cinque scritto esatto; altrimenti null (tutti gli stati). */
export function sdiStatusParam(value: string | string[] | undefined): SdiStatus | null {
  const text = textParam(value);
  return SDI_STATUSES.find((status) => status === text) ?? null;
}
