// Lo stato del giro del collaudo (COL-T01, note del piano): slug e id dei negozi, indirizzi, password generate, segreti
// TOTP, link d'invito e segni della casella di posta, in playwright/.auth/collaudo.json. La cartella è ignorata da git
// e né la sandbox né gli strumenti di Claude la leggono (docs/due-postazioni.md, «Protezione del metodo»): il file si
// scrive con permessi 600 e il suo contenuto non si stampa mai.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ShopKey } from './indirizzi';
import type { MailboxMark } from './posta';

/** Il file dello stato, dalla cartella del progetto. */
export const STATE_FILE = join('playwright', '.auth', 'collaudo.json');

/** La sessione salvata dell'amministratore (09, introduzione): la prepara l'utente dal suo terminale. */
export const ADMIN_STATE_FILE = join('playwright', '.auth', 'admin.json');

export interface Account {
  email: string;
  password: string;
  name: string;
  /** Il segreto TOTP in base32, per i titolari. */
  totpSecret?: string;
}

export interface ShopRecord {
  key: ShopKey;
  slug: string;
  name: string;
  id?: string;
  owner: Account;
  /** Il link d'invito del titolare, finché non è usato. */
  inviteLink?: string;
}

export type MemberKey = 'responsabile' | 'contabile' | 'titolare2';

export interface RunState {
  giro: string;
  startedAt: string;
  shops: Partial<Record<ShopKey, ShopRecord>>;
  members: Partial<Record<MemberKey, Account>>;
  /** I segni della casella presi prima dei passi dell'utente (prove `@passo`). */
  marks: Record<string, MailboxMark>;
  /** L'indirizzo che non esiste dell'invito di C27. */
  unreachableEmail?: string;
}

function statePath(root: string): string {
  return join(root, STATE_FILE);
}

/** Lo stato del giro corrente; un errore chiaro se non c'è ancora (le prove partono da C01). */
export function readState(root: string = process.cwd()): RunState {
  const path = statePath(root);
  if (!existsSync(path)) {
    throw new Error(`Manca ${STATE_FILE}: il giro del collaudo parte da C01 (01-negozi.spec.ts).`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as RunState;
}

/** Scrive lo stato con permessi 600, creando la cartella se manca. */
export function writeState(state: RunState, root: string = process.cwd()): void {
  const path = statePath(root);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

/** Legge, modifica e riscrive lo stato. */
export function updateState(change: (state: RunState) => void, root: string = process.cwd()): RunState {
  const state = readState(root);
  change(state);
  writeState(state, root);
  return state;
}

/** Il negozio del giro con la chiave data, o un errore che dice quale prova lo crea. */
export function shopOf(state: RunState, key: ShopKey): ShopRecord {
  const shop = state.shops[key];
  if (shop === undefined) throw new Error(`Il negozio ${key.toUpperCase()} non è nello stato del giro: lo crea C01.`);
  return shop;
}

/** L'id del negozio, che C01 legge dal pannello. */
export function shopIdOf(shop: ShopRecord): string {
  if (shop.id === undefined) throw new Error(`Il negozio ${shop.slug} non ha ancora l'id: lo legge C01 dal pannello.`);
  return shop.id;
}

/** Il segno della casella salvato da una prova precedente. */
export function markOf(state: RunState, name: string): MailboxMark {
  const mark = state.marks[name];
  if (mark === undefined) throw new Error(`Manca il segno «${name}» della casella: va prima la prova che lo salva.`);
  return mark;
}

/** Il membro del negozio A, o un errore che dice quale prova lo crea. */
export function memberOf(state: RunState, key: MemberKey): Account {
  const member = state.members[key];
  if (member === undefined) throw new Error(`Il membro «${key}» non è nello stato del giro: lo crea C03 o C20.`);
  return member;
}
