// La casella di posta di prova del collaudo (09, introduzione; COL-T01, note del piano): le prove leggono le email vere
// via IMAP, con imapflow e le tre variabili di .env.collaudo. La ricerca guarda la posta in arrivo e la cartella della
// posta indesiderata (attributo \Junk), solo i messaggi arrivati dopo un «segno» (l'UIDNEXT di ogni cartella, preso
// prima del passo che manda l'email: niente confronti fra orologi), filtra per destinatario e oggetto e legge la parte
// di solo testo, dove ogni link chiude il suo paragrafo (src/server/email/templates/compose.ts). Niente si stampa:
// né la casella, né la password, né il testo delle email, che contiene i link con i token.
import { ImapFlow, type MessageStructureObject } from 'imapflow';
import { requireCollaudoVariable } from './configurazione';

/** UIDNEXT di ogni cartella guardata, al momento del segno. */
export interface MailboxMark {
  readonly uidNext: Readonly<Record<string, number>>;
}

export interface ReceivedEmail {
  readonly mailbox: string;
  readonly uid: number;
  readonly subject: string;
  readonly to: readonly string[];
  readonly text: string;
}

export interface EmailQuery {
  /** Il destinatario, una variante `+etichetta` della casella. */
  readonly to: string;
  /** L'oggetto esatto. */
  readonly subject: string;
  /** Il segno preso prima del passo che manda l'email. */
  readonly after: MailboxMark;
}

const POLL_MS = 5_000;
const DEFAULT_WAIT_MS = 180_000;
const INBOX = 'INBOX';

/** L'indirizzo della casella di prova, da .env.collaudo. */
export function mailboxAddress(): string {
  return requireCollaudoVariable('COLLAUDO_IMAP_USER');
}

function client(): ImapFlow {
  return new ImapFlow({
    host: requireCollaudoVariable('COLLAUDO_IMAP_HOST'),
    port: 993,
    secure: true,
    auth: {
      user: requireCollaudoVariable('COLLAUDO_IMAP_USER'),
      pass: requireCollaudoVariable('COLLAUDO_IMAP_PASSWORD'),
    },
    logger: false,
  });
}

async function withClient<T>(work: (imap: ImapFlow) => Promise<T>): Promise<T> {
  const imap = client();
  try {
    await imap.connect();
  } catch {
    // Il messaggio di imapflow può contenere la risposta del server: si dice solo cosa controllare.
    throw new Error(
      'La casella di prova non risponde o rifiuta l’accesso: controlla server, utente e password per le app in ' +
        '.env.collaudo e che IMAP sia attivo (docs/verifiche/col-t01.md, P2).',
    );
  }
  try {
    return await work(imap);
  } finally {
    await imap.logout().catch(() => undefined);
  }
}

/** Le cartelle guardate: la posta in arrivo e, se c'è, quella con l'attributo \Junk. */
async function watchedMailboxes(imap: ImapFlow): Promise<string[]> {
  const junk = (await imap.list()).find((mailbox) => mailbox.specialUse === '\\Junk');
  return junk === undefined ? [INBOX] : [INBOX, junk.path];
}

/** Il segno della casella: da qui in poi `waitForEmail` e `emailsSince` vedono solo i messaggi nuovi. */
export async function markMailboxes(): Promise<MailboxMark> {
  return withClient(async (imap) => {
    const uidNext: Record<string, number> = {};
    for (const path of await watchedMailboxes(imap)) {
      const status = await imap.status(path, { uidNext: true });
      if (status === false || status.uidNext === undefined) {
        throw new Error(`La cartella ${path} della casella di prova non dà UIDNEXT.`);
      }
      uidNext[path] = status.uidNext;
    }
    return { uidNext };
  });
}

/**
 * La parte di solo testo del messaggio, dalla struttura del corpo: la prima foglia `text/plain` che non è un allegato.
 * Un messaggio di una sola parte `text/plain` ha la parte `1`.
 */
export function textPartId(structure: MessageStructureObject): string | undefined {
  const isAttachment = (node: MessageStructureObject) => node.disposition?.toLowerCase() === 'attachment';
  if (structure.childNodes === undefined || structure.childNodes.length === 0) {
    return structure.type.toLowerCase() === 'text/plain' && !isAttachment(structure)
      ? (structure.part ?? '1')
      : undefined;
  }
  for (const child of structure.childNodes) {
    const found = textPartId(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** L'oggetto confrontabile: spazi uniformi, senza spazi agli estremi. */
export function normalizeSubject(subject: string): string {
  return subject.replace(/\s+/g, ' ').trim();
}

/**
 * Il link del testo che comincia con `prefix`: uno solo (lo stesso link ripetuto conta una volta). Se manca, l'errore
 * elenca solo gli host dei link trovati, mai i link, che portano i token: un host diverso dal gestionale vuol dire che il
 * fornitore delle email riscrive i link per contare i clic.
 */
export function linkIn(text: string, prefix: string): string {
  const links = [...new Set(text.match(/https?:\/\/[^\s<>"]+/g) ?? [])];
  const matching = links.filter((link) => link.startsWith(prefix));
  if (matching.length === 1) return matching[0]!;
  if (matching.length > 1)
    throw new Error(`Nell'email ci sono ${matching.length} link diversi che cominciano con ${prefix}.`);
  const hosts = [...new Set(links.map((link) => new URL(link).host))].join(', ') || 'nessuno';
  throw new Error(`Nell'email manca il link che comincia con ${prefix}; host dei link trovati: ${hosts}.`);
}

async function readText(imap: ImapFlow, uid: number, structure: MessageStructureObject | undefined): Promise<string> {
  const part = structure === undefined ? undefined : textPartId(structure);
  if (part === undefined) return '';
  const download = await imap.download(String(uid), part, { uid: true });
  if (download.content === undefined) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of download.content) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/** I messaggi per `to` con l'oggetto dato arrivati dopo il segno, in tutte le cartelle guardate. */
export async function emailsSince(query: EmailQuery): Promise<ReceivedEmail[]> {
  const to = query.to.toLowerCase();
  const subject = normalizeSubject(query.subject);
  return withClient(async (imap) => {
    const found: ReceivedEmail[] = [];
    for (const path of await watchedMailboxes(imap)) {
      const from = query.after.uidNext[path] ?? 1;
      const lock = await imap.getMailboxLock(path);
      try {
        const uids = ((await imap.search({ uid: `${from}:*` }, { uid: true })) || []).filter((uid) => uid >= from);
        if (uids.length === 0) continue;
        const messages = await imap.fetchAll(
          uids.join(','),
          { uid: true, envelope: true, bodyStructure: true },
          { uid: true },
        );
        for (const message of messages) {
          const recipients = (message.envelope?.to ?? []).map((address) => (address.address ?? '').toLowerCase());
          if (!recipients.includes(to)) continue;
          if (normalizeSubject(message.envelope?.subject ?? '') !== subject) continue;
          found.push({
            mailbox: path,
            uid: message.uid,
            subject,
            to: recipients,
            text: await readText(imap, message.uid, message.bodyStructure),
          });
        }
      } finally {
        lock.release();
      }
    }
    return found;
  });
}

/** Aspetta il primo messaggio per `to` con l'oggetto dato arrivato dopo il segno (di norma pochi secondi). */
export async function waitForEmail(query: EmailQuery, timeoutMs: number = DEFAULT_WAIT_MS): Promise<ReceivedEmail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [first] = await emailsSince(query);
    if (first !== undefined) return first;
    if (Date.now() > deadline) {
      throw new Error(
        `Dopo ${Math.round(timeoutMs / 1000)} secondi non è arrivata l'email «${normalizeSubject(query.subject)}» ` +
          '(posta in arrivo e posta indesiderata della casella di prova).',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
