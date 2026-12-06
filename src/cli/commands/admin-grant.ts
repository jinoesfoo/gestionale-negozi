// admin:grant <email> (07 §Area e accesso, ADM-011, ADM-001; ADM-T01, nota (3) del piano). Sostituisce il segnaposto
// di FON-T06: cambia solo questo file, mai l'elenco di src/cli.ts. In una transazione del proprietario: l'utente con
// quell'email (creato senza password se manca), la nomina in platform_admins (nuova, riattivata con una data di nomina
// nuova, o già attiva e lasciata com'è), le sue passkey e tutte le sue sessioni cancellate, i suoi link non usati
// annullati e un link nuovo di registrazione della passkey del pannello, valido 30 minuti, e la riga di piattaforma
// admin_granted. Poi stampa il riassunto e il link, che è una credenziale: lo manda l'operatore, dalla casella
// dell'amministratore (nessuna email accodata). Le query stanno in src/server/db/admin-grants.ts.
// Codici d'uscita: 0 riuscito; 2 uso sbagliato, prima di aprire connessioni; 1 errore (runCli). Nessun messaggio
// contiene l'id dell'utente o l'hash del token. Il modulo non apre connessioni né legge l'ambiente all'importazione.
import { loginHosts } from '@/server/auth/host-endpoints';
import { ADMIN_ENROLLMENT_LINK_MINUTES, type AdminNomination, grantPlatformAdmin } from '@/server/db/admin-grants';
import { createOwnerConnection } from '@/server/db/owner-client';
import type { CliCommand, CliCommandContext } from '../run';

const NAME = 'admin:grant';
const USAGE = `Uso: ${NAME} <email>`;
const USAGE_EXIT_CODE = 2;

/** Una sola @, qualcosa prima, un dominio con un punto dopo, nessuno spazio. */
const EMAIL_FORM = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AdminEmailArgs<K extends string> = { kind: K; email: string } | { kind: 'usage'; message: string };

/**
 * Gli argomenti di `<comando> <email>`, comuni ad admin:grant e admin:revoke: l'email senza spazi intorno e in
 * minuscolo, come la salva Better Auth. Sono usi sbagliati l'email mancante, ripetuta o non valida e ogni opzione
 * (qualunque argomento che comincia con «-»).
 */
export function parseAdminEmailArgs<K extends string>(kind: K, args: readonly string[]): AdminEmailArgs<K> {
  const option = args.find((arg) => arg.startsWith('-'));
  if (option !== undefined) {
    return { kind: 'usage', message: `Opzione sconosciuta: ${option.split('=')[0]}. Il comando vuole solo l'email.` };
  }
  if (args.length > 1) return { kind: 'usage', message: 'Troppi argomenti: una sola email.' };
  const email = args[0]?.trim().toLowerCase() ?? '';
  if (email === '') return { kind: 'usage', message: "Manca l'email dell'utente." };
  if (!EMAIL_FORM.test(email)) return { kind: 'usage', message: "L'email non è valida." };
  return { kind, email };
}

export function parseAdminGrantArgs(args: readonly string[]): AdminEmailArgs<'grant'> {
  return parseAdminEmailArgs('grant', args);
}

export const command: CliCommand = {
  description:
    "<email> — nomina l'amministratore della piattaforma (creandolo se manca), cancella passkey e sessioni e stampa " +
    'il link di registrazione della passkey del pannello (ADM-011).',
  run,
};

const NOMINATIONS: Record<AdminNomination, string> = {
  new: 'nuova',
  reactivated: 'riattivata (la data di nomina riparte da adesso: le passkey di prima non valgono per il pannello)',
  active: 'già attiva (data di nomina invariata)',
};

async function run({ args, env, io }: CliCommandContext): Promise<number> {
  const parsed = parseAdminGrantArgs(args);
  if (parsed.kind === 'usage') {
    io.err(parsed.message);
    io.err(USAGE);
    return USAGE_EXIT_CODE;
  }

  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    const result = await grantPlatformAdmin(owner.db, parsed.email);
    const hosts = loginHosts(env.PUBLIC_BASE_DOMAIN);
    io.out('Amministratore della piattaforma nominato.');
    io.out(`Utente: ${result.userCreated ? 'creato ora, senza password' : 'già presente'}`);
    io.out(`Nomina: ${NOMINATIONS[result.nomination]}`);
    io.out(`Passkey cancellate: ${result.passkeysDeleted}`);
    io.out(`Sessioni chiuse: ${result.sessionsRevoked}`);
    io.out('');
    io.out(
      `Link di registrazione della passkey del pannello, valido ${ADMIN_ENROLLMENT_LINK_MINUTES} minuti e usabile una ` +
        'volta sola. È una credenziale: mandalo tu, dalla casella dell’amministratore, solo a questa persona (nessuna ' +
        'email è stata accodata). Un nuovo admin:grant lo annulla.',
    );
    io.out(`${hosts.protocol}://${hosts.admin}/registra-passkey/${result.token}`);
    return 0;
  } finally {
    await owner.close().catch(() => undefined);
  }
}
