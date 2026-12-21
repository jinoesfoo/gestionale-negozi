// admin:reset-2fa (03 ACC-014, r. 79-80, §Comando `admin:reset-2fa`, r. 182-183; ACC-T04b, nota (8) del piano, e
// note (e) e (h) di ACC-T04 nella sua riga; OPS-020). Sostituisce il segnaposto di FON-T06: cambia solo questo file,
// mai l'elenco di src/cli.ts. Due forme:
// - `admin:reset-2fa <email> --reason "<motivo>"` (anche `--reason=<motivo>`): blocca l'account (riga
//   account-reset-lock:<id> di verification, valida 2 minuti), aspetta 10 secondi che finiscano le richieste già
//   partite, calcola l'hash di una password casuale di 32 byte (mai stampata né salvata) e, in una transazione del
//   proprietario, toglie TOTP, codici di recupero e passkey, rende inutilizzabile la password, cancella sessioni e righe
//   di verification dell'utente e scrive two_factor_reset con il motivo; il blocco resta 2 minuti dopo il commit, come
//   quarantena. Poi stampa un riassunto per l'operatore e il testo dell'email da mandare all'utente: non accoda email
//   (area 01). Le query stanno in src/server/db/two-factor-reset.ts.
// - `admin:reset-2fa <email> --lookup`: stampa il numero di recupero intero (per la richiamata) o «nessun numero», se
//   l'account ha una password e se è di un amministratore della piattaforma; nessuna scrittura.
// Codici d'uscita: 0 riuscito; 2 uso sbagliato, prima di aprire connessioni; 1 email sconosciuta, reimpostazione non
// riuscita (blocco cancellato, «rilancia») o errore (runCli); 3 utente senza password che non è amministratore della
// piattaforma, prima di ogni modifica (64 resta ai segnaposto e 75 al blocco di /srv/app/dc). Nessun messaggio contiene
// l'email, l'id, il motivo o l'hash, tranne il numero intero stampato da --lookup (00 §4.2). Il modulo non apre
// connessioni né legge l'ambiente all'importazione: il costruttore riceve l'attesa del passo (ii) e la funzione di hash,
// che i test sostituiscono.
import { randomBytes } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { platform } from '@/config/platform';
import { loginHosts } from '@/server/auth/host-endpoints';
import { createOwnerConnection, type OwnerConnection } from '@/server/db/owner-client';
import {
  deleteAccountResetLock,
  findResetAccount,
  resetTwoFactor,
  type ResetAccount,
  type TwoFactorResetAbort,
  type TwoFactorResetResult,
  writeAccountResetLock,
} from '@/server/db/two-factor-reset';
import type { CliCommand, CliCommandContext, CliIo } from '../run';

const NAME = 'admin:reset-2fa';
const DESCRIPTION =
  '<email> --reason "<motivo>" | <email> --lookup — azzera il secondo fattore di un utente dopo la verifica ' +
  "d'identità; --lookup mostra numero di recupero, password e ruolo (ACC-014).";
const USAGE = `Uso: ${NAME} <email> --reason "<motivo di almeno 20 caratteri>"   oppure   ${NAME} <email> --lookup`;

const FAILURE_EXIT_CODE = 1;
const USAGE_EXIT_CODE = 2;
/** Utente senza password che non è amministratore della piattaforma: dopo non avrebbe più modo di entrare. */
const NO_WAY_IN_EXIT_CODE = 3;

/** Il motivo riporta data e modo della verifica d'identità: almeno 20 caratteri, senza spazi intorno. */
const MIN_REASON_LENGTH = 20;
/** I byte casuali della password che rende inutilizzabile quella vecchia. */
const RANDOM_PASSWORD_BYTES = 32;

export type AdminReset2faArgs =
  | { kind: 'reset'; email: string; reason: string }
  | { kind: 'lookup'; email: string }
  | { kind: 'usage'; message: string };

const usage = (message: string): AdminReset2faArgs => ({ kind: 'usage', message });

/**
 * Gli argomenti dopo il nome del comando. L'email si cerca senza spazi intorno e in minuscolo, come la salva Better
 * Auth; il motivo senza spazi intorno. Sono usi sbagliati l'email mancante o ripetuta (anche un motivo scritto senza
 * virgolette), un'opzione sconosciuta, --lookup insieme a --reason e il motivo mancante o più corto di 20 caratteri.
 */
export function parseAdminReset2faArgs(args: readonly string[]): AdminReset2faArgs {
  const positional: string[] = [];
  let lookup = false;
  let reason: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--lookup') {
      if (lookup) return usage('--lookup è scritto due volte.');
      lookup = true;
    } else if (arg === '--reason' || arg.startsWith('--reason=')) {
      if (reason !== undefined) return usage('--reason è scritto due volte: il motivo va fra virgolette, una volta.');
      if (arg === '--reason') {
        const value = args[index + 1];
        if (value === undefined || value.startsWith('--')) return usage('Manca il motivo dopo --reason.');
        reason = value;
        index += 1;
      } else {
        reason = arg.slice('--reason='.length);
      }
    } else if (arg.startsWith('-')) {
      return usage(`Opzione sconosciuta: ${arg.split('=')[0]}.`);
    } else {
      positional.push(arg);
    }
  }

  if (lookup && reason !== undefined) {
    return usage('--lookup e --reason non vanno insieme: prima --lookup, poi --reason.');
  }
  if (positional.length > 1) {
    return usage('Troppi argomenti: una sola email, e il motivo fra virgolette dopo --reason.');
  }
  const email = positional[0]?.trim().toLowerCase() ?? '';
  if (email === '') return usage("Manca l'email dell'utente.");
  if (lookup) return { kind: 'lookup', email };
  if (reason === undefined) return usage('Manca il motivo: --reason "<motivo>", oppure --lookup.');
  const trimmed = reason.trim();
  if ([...trimmed].length < MIN_REASON_LENGTH) {
    return usage(
      `Il motivo deve avere almeno ${MIN_REASON_LENGTH} caratteri: data e modo della verifica d'identità, per ` +
        'esempio "Richiamata al numero di recupero il 04/12/2026 alle 10:30".',
    );
  }
  return { kind: 'reset', email, reason: trimmed };
}

export interface AdminReset2faDependencies {
  /** L'attesa del passo (ii), dopo il commit del blocco; per difetto platform.twoFactorReset.drainSeconds secondi. */
  wait?: () => Promise<void>;
  /** L'hash della password casuale; per difetto hashPassword di better-auth/crypto, quello di Better Auth. */
  hash?: (password: string) => Promise<string>;
}

/** L'attesa predefinita del passo (ii): drainSeconds secondi, perché le richieste già partite finiscano. */
function drain(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, platform.twoFactorReset.drainSeconds * 1000);
  });
}

/** Il comando, con l'attesa e la funzione di hash date (i test le sostituiscono) o quelle predefinite. */
export function createAdminReset2faCommand(dependencies: AdminReset2faDependencies = {}): CliCommand {
  const wait = dependencies.wait ?? drain;
  const hash = dependencies.hash ?? hashPassword;
  return { description: DESCRIPTION, run: (context) => run(context, { wait, hash }) };
}

export const command: CliCommand = createAdminReset2faCommand();

async function run(
  { args, env, io }: CliCommandContext,
  dependencies: Required<AdminReset2faDependencies>,
): Promise<number> {
  const parsed = parseAdminReset2faArgs(args);
  if (parsed.kind === 'usage') {
    io.err(parsed.message);
    io.err(USAGE);
    return USAGE_EXIT_CODE;
  }

  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    const account = await findResetAccount(owner.db, parsed.email);
    if (account === null) {
      io.err('Nessun utente con questa email.');
      return FAILURE_EXIT_CODE;
    }
    if (parsed.kind === 'lookup') {
      printLookup(io, account);
      return 0;
    }
    if (!account.hasPassword && !account.isPlatformAdmin) {
      io.err(
        "L'account non ha una password e non è di un amministratore della piattaforma: dopo la reimpostazione " +
          "l'utente non avrebbe più nessun modo di entrare. Nessuna modifica: il caso si decide a parte.",
      );
      return NO_WAY_IN_EXIT_CODE;
    }
    const appUrl = appBaseUrl(env.PUBLIC_BASE_DOMAIN);
    return await reset(owner.db, account, parsed.reason, appUrl, io, dependencies);
  } finally {
    // La chiusura non cambia l'esito: dopo una reimpostazione riuscita un errore qui farebbe rilanciare il comando.
    await owner.close().catch(() => undefined);
  }
}

/** --lookup: il numero intero o «nessun numero», poi la password, poi il ruolo, in quest'ordine. */
function printLookup(io: CliIo, account: ResetAccount): void {
  const yesNo = (value: boolean) => (value ? 'sì' : 'no');
  io.out(`numero di recupero: ${account.recoveryPhone ?? 'nessun numero'}`);
  io.out(`password: ${yesNo(account.hasPassword)}`);
  io.out(`amministratore della piattaforma: ${yesNo(account.isPlatformAdmin)}`);
  io.out('');
  if (!account.hasPassword && !account.isPlatformAdmin) {
    io.out(
      'Senza password e senza il ruolo di amministratore la reimpostazione non si fa (il comando esce con 3): il ' +
        'caso si decide a parte.',
    );
  } else if (account.recoveryPhone === null) {
    io.out("Verifica d'identità: di persona o in videochiamata, con un documento d'identità mostrato.");
  } else {
    io.out("Verifica d'identità: richiama questo numero, mai quello indicato nella richiesta.");
  }
}

type Database = OwnerConnection['db'];

/** I tre passi della reimpostazione (nota (8) del piano); restituisce il codice d'uscita. */
async function reset(
  db: Database,
  account: ResetAccount,
  reason: string,
  appUrl: string,
  io: CliIo,
  { wait, hash }: Required<AdminReset2faDependencies>,
): Promise<number> {
  const { lockMinutes, drainSeconds } = platform.twoFactorReset;

  // (i) Il blocco, committato prima dell'attesa.
  let lockId: string;
  try {
    lockId = await writeAccountResetLock(db, account.id, lockMinutes);
  } catch (error) {
    io.err(`Il blocco dell'account non è stato scritto (${errorText(error)}): nessuna modifica. Rilancia il comando.`);
    return FAILURE_EXIT_CODE;
  }
  io.out(`Account bloccato: aspetto ${drainSeconds} secondi che finiscano le richieste già partite.`);

  let outcome: TwoFactorResetResult;
  try {
    // (ii) L'attesa, poi l'hash della password casuale, fuori dalle transazioni: la password non resta da nessuna parte.
    await wait();
    const passwordHash = await hash(randomBytes(RANDOM_PASSWORD_BYTES).toString('base64url'));
    // (iii) La reimpostazione, che rinnova il blocco come quarantena.
    outcome = await resetTwoFactor(db, { userId: account.id, lockId, passwordHash, reason, lockMinutes });
  } catch (error) {
    return abandon(db, lockId, errorText(error), io);
  }
  if (!outcome.done) return abandon(db, lockId, ABORT_CAUSES[outcome.abort], io);

  printSummary(io, {
    isPlatformAdmin: account.isPlatformAdmin,
    passwordReplaced: outcome.passwordReplaced,
    quarantineEndsAt: outcome.quarantineEndsAt,
    appUrl,
  });
  return 0;
}

const ABORT_CAUSES: Record<TwoFactorResetAbort, string> = {
  'lock-lost': "il blocco dell'account è scaduto o è stato tolto durante l'attesa",
  'lock-expiring': "il blocco dell'account sarebbe scaduto prima della fine della reimpostazione",
  'user-missing': "l'utente non c'è più",
};

/**
 * Un'uscita con 1 dopo il passo (i): cancella la riga del blocco scritta dal comando (se anche questo non riesce,
 * scade da sola) e dice di rilanciare il comando, senza email, id, motivo né hash.
 */
async function abandon(db: Database, lockId: string, cause: string, io: CliIo): Promise<number> {
  let lockRemoved = true;
  try {
    await deleteAccountResetLock(db, lockId);
  } catch {
    lockRemoved = false;
  }
  io.err(`Reimpostazione non riuscita e annullata: ${cause}.`);
  io.err(
    lockRemoved
      ? "Il blocco dell'account è stato tolto."
      : `Il blocco dell'account non si è potuto togliere: scade da solo entro ${platform.twoFactorReset.lockMinutes} minuti.`,
  );
  io.err('Rilancia il comando.');
  return FAILURE_EXIT_CODE;
}

/** Il messaggio di un errore, senza il punto finale. Gli errori del database arrivano già senza valori (toDbError). */
function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.trim().replace(/\.$/, '') || 'errore senza messaggio';
}

/** L'indirizzo di app, con loginHosts da PUBLIC_BASE_DOMAIN (con localhost, http e la porta 3000). */
function appBaseUrl(publicBaseDomain: string): string {
  const hosts = loginHosts(publicBaseDomain);
  return `${hosts.protocol}://${hosts.app}`;
}

interface SummaryInput {
  isPlatformAdmin: boolean;
  passwordReplaced: boolean;
  /** Il primo minuto dopo la fine della quarantena, `HH:MM` nel fuso di Roma. */
  quarantineEndsAt: string;
  appUrl: string;
}

/**
 * Il riassunto per l'operatore e il testo dell'email (03 r. 183, nota (8) del piano): variante (a) per chi ha una
 * password e non è amministratore della piattaforma (recupero della password, poi la conferma del link del primo
 * fattore; admin:grant non si nomina mai), variante (b) per un amministratore della piattaforma (il link di
 * registrazione della passkey del pannello con admin:grant dopo la quarantena e, solo con una password, il recupero
 * per app). Nessun dato dell'utente: l'email la conosce l'operatore.
 */
function printSummary(io: CliIo, input: SummaryInput): void {
  const { isPlatformAdmin, passwordReplaced, quarantineEndsAt, appUrl } = input;
  const recoveryUrl = `${appUrl}/recupera-password`;
  const product = platform.productName;
  const lines: string[] = [
    'Reimpostazione del secondo fattore riuscita.',
    '- Cancellati TOTP (app di autenticazione), codici di recupero e passkey: la verifica in due passaggi è disattivata.',
    passwordReplaced
      ? '- Password resa inutilizzabile: sostituita con una password casuale che nessuno conosce.'
      : "- L'account non ha una password: non ne è stata creata nessuna.",
    "- Chiuse tutte le sessioni dell'utente; tolti i link di recupero e di conferma ancora validi.",
    '- Registro della piattaforma: two_factor_reset, con il motivo.',
    `- Quarantena: fino alle ${quarantineEndsAt} (ora di Roma) l'utente non può entrare né usare un link di recupero.`,
  ];
  if (isPlatformAdmin) {
    lines.push(
      `- Amministratore della piattaforma: dalle ${quarantineEndsAt} lancia admin:grant con la stessa email, per il ` +
        'link di registrazione della passkey del pannello (durante la quarantena la registrazione risponde 409).',
    );
  }
  lines.push(
    '',
    "Nessuna email è stata accodata: manda tu all'utente, dalla casella dell'amministratore, il testo qui sotto.",
    '',
    "----- Testo dell'email -----",
    `Oggetto: ${product}, metodi di accesso reimpostati`,
    '',
    'Ciao,',
    '',
  );

  if (isPlatformAdmin) {
    lines.push(
      `come concordato con te, abbiamo reimpostato i metodi di accesso del tuo account ${product}: abbiamo tolto le ` +
        'passkey e la verifica in due passaggi' +
        (passwordReplaced ? ', disattivato la password che usavi' : '') +
        ' e chiuso tutte le sessioni aperte.',
      '',
      'Fra qualche minuto riceverai il link per registrare una nuova passkey del pannello di amministrazione: ' +
        'aprilo, registra la passkey e poi entra nel pannello con quella.',
    );
    if (passwordReplaced) {
      lines.push(
        `Per entrare in ${appUrl}, sempre fra qualche minuto, scegli una password nuova con «Password dimenticata?» ` +
          `su ${recoveryUrl}.`,
      );
    }
  } else {
    lines.push(
      `come concordato con te, abbiamo reimpostato i metodi di accesso del tuo account ${product}: abbiamo tolto la ` +
        'verifica in due passaggi (app di autenticazione, codici di recupero e passkey), disattivato la password che ' +
        'usavi e chiuso tutte le sessioni aperte.',
      '',
      'Per entrare di nuovo, fra qualche minuto:',
      `1. apri ${recoveryUrl} («Password dimenticata?»), scrivi l'email del tuo account e scegli una password nuova ` +
        'con il link che ti arriva;',
      '2. entra con la password nuova;',
      "3. attiva un nuovo secondo fattore, una passkey o l'app di autenticazione: prima ti chiederemo di confermare " +
        'il link che ti mandiamo per email.',
    );
  }
  lines.push(
    '',
    'Se provi prima, la pagina ti dirà che è in corso il ripristino dei metodi di accesso: riprova poco dopo.',
    '',
    "Se non hai chiesto tu questa reimpostazione, contatta subito l'assistenza rispondendo a questa email.",
    '',
    `Il team di ${product}`,
    '----- Fine del testo -----',
  );
  for (const line of lines) io.out(line);
}
