// Lo stato di un modulo per un negozio (04 MOD-002, MOD-005, MOD-006 e §Funzioni; MOD-T03, nota (2) del piano):
// funzioni pure sulle righe di shop_modules di un solo modulo, con `now` passato da chi chiama (00 §5). Un modulo è
// attivo se una riga è in corso (starts_at ≤ now e ends_at nullo o > now) e il negozio non è `closed`; è scrivibile se è
// attivo e il negozio non è `suspended`, oppure lo è e il codice è in platform.suspendedWritableModules. L'origine
// della riga non cambia l'esito. hadModule dice se il modulo è stato attivo almeno una volta: serve al menu e ai dati in
// sola lettura di un modulo scaduto (MOD-005). La lettura delle righe sta in access.tsx.
import { platform } from '@/config/platform';

/** Una riga di shop_modules, con i soli campi che decidono lo stato. */
export interface ModuleRow {
  moduleCode: string;
  source: string;
  startsAt: Date;
  endsAt: Date | null;
}

/** Lo stato di un modulo per il negozio: attivo, scrivibile, attivo almeno una volta. */
export interface ModuleState {
  active: boolean;
  writable: boolean;
  hadModule: boolean;
}

/** I moduli che restano scrivibili con il negozio sospeso (MOD-006). */
const SUSPENDED_WRITABLE: readonly string[] = platform.suspendedWritableModules;

function started(row: ModuleRow, now: Date): boolean {
  return row.startsAt.getTime() <= now.getTime();
}

function inProgress(row: ModuleRow, now: Date): boolean {
  return started(row, now) && (row.endsAt === null || row.endsAt.getTime() > now.getTime());
}

/** MOD-002 e MOD-006: attivo e scrivibile, dalle righe di un solo modulo e dallo stato del negozio. */
export function isModuleActive(
  rows: readonly ModuleRow[],
  shopStatus: string,
  now: Date,
): { active: boolean; writable: boolean } {
  const current = shopStatus === 'closed' ? undefined : rows.find((row) => inProgress(row, now));
  if (current === undefined) return { active: false, writable: false };
  const writable = shopStatus !== 'suspended' || SUSPENDED_WRITABLE.includes(current.moduleCode);
  return { active: true, writable };
}

/** MOD-005: vero se il modulo è stato attivo almeno una volta (una riga cominciata). */
export function hadModule(rows: readonly ModuleRow[], now: Date): boolean {
  return rows.some((row) => started(row, now));
}

/** Lo stato completo di un modulo: isModuleActive più hadModule. */
export function moduleStateOf(rows: readonly ModuleRow[], shopStatus: string, now: Date): ModuleState {
  return { ...isModuleActive(rows, shopStatus, now), hadModule: hadModule(rows, now) };
}
