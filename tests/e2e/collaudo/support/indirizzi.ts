// Nomi del giro del collaudo (COL-T01, note del piano): l'identificativo del giro, gli slug dei negozi, gli indirizzi
// `+etichetta` della casella di prova, le password generate e l'indirizzo Gmail che non può esistere (C27).
import { randomBytes } from 'node:crypto';

/** I negozi di un giro: A per le prove automatiche, B per il test clock (C08, C09), D per l'inattività (C26), E per la contestazione (C28). */
export const SHOP_KEYS = ['a', 'b', 'd', 'e'] as const;

export type ShopKey = (typeof SHOP_KEYS)[number];

/** Identificativo del giro: 6 caratteri minuscoli in base 36, dai secondi trascorsi (sempre diverso da un giro all'altro). */
export function newGiro(now: number = Date.now()): string {
  return Math.floor(now / 1000)
    .toString(36)
    .slice(-6)
    .padStart(6, '0');
}

/** Lo slug di un negozio del giro: `col<giro>-<chiave>`, dentro le regole di NEG-001. */
export function shopSlug(giro: string, key: ShopKey): string {
  if (!/^[a-z0-9]{6}$/.test(giro)) throw new Error('Identificativo del giro non valido: servono 6 caratteri [a-z0-9].');
  return `col${giro}-${key}`;
}

/** Il nome visibile di un negozio del giro. */
export function shopName(giro: string, key: ShopKey): string {
  return `Collaudo ${giro} ${key.toUpperCase()}`;
}

/**
 * La variante `+etichetta` della casella di prova: `utente@dominio` e `col1a2b3c-titolare-a` danno
 * `utente+col1a2b3c-titolare-a@dominio`. La casella non deve avere già un `+`.
 */
export function plusAddress(mailbox: string, label: string): string {
  const at = mailbox.lastIndexOf('@');
  if (at <= 0 || at === mailbox.length - 1) throw new Error('La casella di prova non è un indirizzo email.');
  const local = mailbox.slice(0, at);
  if (local.includes('+')) throw new Error('La casella di prova ha già un «+»: usa l’indirizzo senza etichetta.');
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(label)) throw new Error('Etichetta non valida: servono [a-z0-9-].');
  return `${local}+${label}@${mailbox.slice(at + 1)}`.toLowerCase();
}

/** Una password nuova per un account di prova: lunga, casuale, mai stampata. */
export function newPassword(): string {
  return `collaudo-${randomBytes(18).toString('base64url')}`;
}

/**
 * Un indirizzo Gmail che non può esistere (C27): Gmail ammette nomi utente di 6–30 caratteri, questo ne ha 32, quindi il
 * server di Gmail rifiuta il messaggio in modo definitivo.
 */
export function unreachableGmail(): string {
  return `collaudo${randomBytes(12).toString('hex')}@gmail.com`;
}
