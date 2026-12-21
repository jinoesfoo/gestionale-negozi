// L'esito dell'azione «Crea negozio» per il modulo (ADM-T01, nota (9) del piano): fuori da actions.ts, che con
// 'use server' esporta solo azioni. Negli esiti con un errore c'è anche quello che l'amministratore aveva scritto
// (values): React azzera il modulo a ogni invio, e la pagina lo rimette nei campi come valori predefiniti (dalla
// revisione di ADM-T01).
import type { CreateShopField } from '@/server/admin/create-shop';

/** I campi del modulo, nell'ordine della pagina: quelli dei dati del negozio e i quattro dell'indirizzo. */
export const CREATE_SHOP_FORM_FIELDS = [
  'name',
  'subdomain',
  'ownerEmail',
  'legalName',
  'vatNumber',
  'taxCode',
  'sdiCode',
  'pec',
  'street',
  'city',
  'zip',
  'province',
  'isTest',
] as const satisfies readonly (CreateShopField | 'street' | 'city' | 'zip' | 'province')[];

export type CreateShopFormField = (typeof CREATE_SHOP_FORM_FIELDS)[number];

/** I valori inviati, solo dei campi del modulo (la casella «Negozio di prova» vale 'on' se segnata). */
export type CreateShopValues = Partial<Record<CreateShopFormField, string>>;

export type CreateShopState =
  | { status: 'idle' }
  | { status: 'invalid'; errors: Partial<Record<CreateShopField, string>>; values: CreateShopValues }
  | { status: 'subdomain_taken'; values: CreateShopValues }
  | { status: 'created'; subdomain: string; emailQueued: boolean };

/** I valori dei campi del modulo fra quelli inviati: le altre voci del FormData non tornano alla pagina. */
export function createShopValues(raw: Readonly<Record<string, unknown>>): CreateShopValues {
  const values: CreateShopValues = {};
  for (const field of CREATE_SHOP_FORM_FIELDS) {
    const value = raw[field];
    if (typeof value === 'string') values[field] = value;
  }
  return values;
}
