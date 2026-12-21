// ops:record-restore-test --ok|--failed --note <testo> (08 OPS-004; §pgBackRest, «Prova di ripristino mensile»;
// OPS-T01b, note del piano). Sostituisce il segnaposto di FON-T06: cambia solo questo file, mai l'elenco di src/cli.ts.
// Si lancia a mano alla fine della prova mensile (docs/verifiche/ripristino-mensile.md, passo M17). Scrive una riga
// restore_test di ops_backup_runs con il proprietario, con started_at = finished_at = now() e la nota (pulita, al più
// 2000 caratteri) in message; stampa «Registrato: restore_test riuscito.» o «… fallito.».
// Codici d'uscita: 0 riga scritta; 2 uso sbagliato, prima di aprire connessioni; 1 errore (runCli).
import { parseRecordRestoreTestArgs } from '@/server/ops/backup-runs';
import type { CliCommand, CliCommandContext } from '../run';
import { writeBackupRun } from './ops-record-backup';

const NAME = 'ops:record-restore-test';
const USAGE = `Uso: ${NAME} --ok|--failed --note <testo>`;
const USAGE_EXIT_CODE = 2;

export const command: CliCommand = {
  description: '--ok|--failed --note <testo> — registra la prova di ripristino mensile (OPS-004).',
  run,
};

async function run(context: CliCommandContext): Promise<number> {
  const parsed = parseRecordRestoreTestArgs(context.args);
  if (parsed.type === 'usage') {
    context.io.err(parsed.message);
    context.io.err(USAGE);
    return USAGE_EXIT_CODE;
  }
  return writeBackupRun(context, parsed.record);
}
