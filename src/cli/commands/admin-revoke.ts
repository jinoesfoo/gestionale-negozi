// admin:revoke <email> (07 §Area e accesso, ADM-001; ADM-T01, nota (3) del piano). Sostituisce il segnaposto di
// FON-T06: cambia solo questo file, mai l'elenco di src/cli.ts. In una transazione del proprietario, solo con una
// nomina attiva: platform_admins.active = false (la riga e la sua data restano), tutte le sessioni dell'utente chiuse,
// i suoi link non usati annullati e la riga di piattaforma admin_revoked; stampa quante sessioni ha chiuso. Senza una
// nomina attiva (email sconosciuta, utente non amministratore o già revocato) esce con 3 senza scrivere nulla. Le query
// stanno in src/server/db/admin-grants.ts.
// Codici d'uscita: 0 riuscito; 2 uso sbagliato, prima di aprire connessioni; 3 nessuna nomina attiva; 1 errore
// (runCli). Nessun messaggio contiene l'email o l'id dell'utente.
import { revokePlatformAdmin } from '@/server/db/admin-grants';
import { createOwnerConnection } from '@/server/db/owner-client';
import type { CliCommand, CliCommandContext } from '../run';
import { type AdminEmailArgs, parseAdminEmailArgs } from './admin-grant';

const NAME = 'admin:revoke';
const USAGE = `Uso: ${NAME} <email>`;
const USAGE_EXIT_CODE = 2;
/** Nessuna nomina attiva da togliere. */
const NOT_ADMIN_EXIT_CODE = 3;

export function parseAdminRevokeArgs(args: readonly string[]): AdminEmailArgs<'revoke'> {
  return parseAdminEmailArgs('revoke', args);
}

export const command: CliCommand = {
  description:
    "<email> — toglie il ruolo di amministratore della piattaforma e chiude le sessioni dell'utente (ADM-001).",
  run,
};

async function run({ args, env, io }: CliCommandContext): Promise<number> {
  const parsed = parseAdminRevokeArgs(args);
  if (parsed.kind === 'usage') {
    io.err(parsed.message);
    io.err(USAGE);
    return USAGE_EXIT_CODE;
  }

  const owner = createOwnerConnection(env.DATABASE_OWNER_URL);
  try {
    const result = await revokePlatformAdmin(owner.db, parsed.email);
    if (!result.revoked) {
      io.err(
        'Nessuna nomina attiva per questa email (utente sconosciuto, non amministratore o già revocato): nessuna ' +
          'modifica.',
      );
      return NOT_ADMIN_EXIT_CODE;
    }
    io.out('Ruolo di amministratore della piattaforma tolto.');
    io.out(`Sessioni chiuse: ${result.sessionsRevoked}`);
    return 0;
  } finally {
    await owner.close().catch(() => undefined);
  }
}
