// I moduli in prova o in omaggio dal dettaglio di un negozio nel pannello (07 ADM-005 e ADM-010; 04 MOD-005, MOD-006,
// MOD-007, MOD-009; ADM-T03, note (2), (3) del piano e (b), (c), (j) della fase test, 17/12/2026).
// - checkModuleGrantInput(campi, now), funzione pura: i campi del modulo «Dai in prova» o «Regala» (module, source,
//   endsOn). La prova dura sempre platform.moduleTrialDays giorni da adesso; l'omaggio non scade, oppure vale fino alla
//   fine del giorno endsOn (AAAA-MM-GG) a Roma, cioè fino alla mezzanotte di Roma del giorno dopo, qualunque sia il fuso
//   del processo.
// - grantModule e revokeModule: in withShop({ shopId, userId: adminId, actor: 'admin' }) leggono prima il negozio
//   (SHOP_NOT_FOUND, SHOP_CLOSED, correzione (j)), poi chiamano admin_grant_module o admin_revoke_module, che scrivono da
//   sé la riga e il registro (module_granted, module_revoked). Gli errori delle funzioni diventano codici: 23505
//   dell'indice shop_modules_one_trial → TRIAL_USED, 23P01 → MODULE_ACTIVE, 55000 → SHOP_CLOSED, P0002 → SHOP_NOT_FOUND
//   per la concessione e NOTHING_TO_REVOKE per la revoca (il negozio c'è: l'ha appena letto).
import { platform } from '@/config/platform';
import { MODULES } from '@/modules/registry';
import { adminGrantModuleTx, adminRevokeModuleTx, adminShopRowTx, isLowercaseUuid } from '@/server/db/admin-writes';
import { withShop } from '@/server/db/context';
import { DbError, dbErrorCode } from '@/server/db/errors';

export type ModuleGrantSource = 'trial' | 'gift';

/** I dati controllati di una prova o di un omaggio. */
export interface ModuleGrantInput {
  module: string;
  source: ModuleGrantSource;
  /** La fine: now + moduleTrialDays per la prova; null (senza scadenza) o la mezzanotte di Roma per l'omaggio. */
  endsAt: Date | null;
}

export type ModuleGrantCheck =
  { ok: true; input: ModuleGrantInput } | { ok: false; error: 'module' | 'source' | 'endsOn' };

export type GrantModuleResult =
  { ok: true } | { ok: false; code: 'SHOP_NOT_FOUND' | 'SHOP_CLOSED' | 'MODULE_ACTIVE' | 'TRIAL_USED' };

export type RevokeModuleResult =
  { ok: true } | { ok: false; code: 'SHOP_NOT_FOUND' | 'SHOP_CLOSED' | 'NOTHING_TO_REVOKE' };

const DAY_MS = 86_400_000;
/** I moduli che il pannello può dare: quelli del registro con sellable (fiscale escluso). */
const SELLABLE: ReadonlySet<string> = new Set(MODULES.filter((entry) => entry.sellable).map((entry) => entry.code));
/** L'indice unico che ammette una sola prova per modulo e negozio (drizzle/0026_shop_modules.sql). */
const ONE_TRIAL_INDEX = 'shop_modules_one_trial';
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Ora e data di un istante a Roma, in cifre (hourCycle h23: la mezzanotte è 00, mai 24). */
const ROME_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Rome',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** La differenza fra l'ora di Roma e UTC nell'istante dato, in millisecondi. */
function romeOffsetMs(instant: number): number {
  const parts: Record<string, number> = {};
  for (const part of ROME_CLOCK.formatToParts(new Date(instant))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  const wall = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  return wall - (instant - (((instant % 1000) + 1000) % 1000));
}

/** La mezzanotte di Roma che chiude il giorno `AAAA-MM-GG` (l'inizio del giorno dopo); null se il giorno non esiste. */
function endOfRomeDay(value: string): Date | null {
  const match = DAY.exec(value);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  // Il giorno dopo alle 00:00 come ora di parete, poi lo scarto di Roma in quell'istante: alla mezzanotte non c'è mai
  // un cambio d'ora (in Italia avviene alle 2 e alle 3), quindi una correzione basta.
  const wall = Date.UTC(year, month - 1, day + 1);
  let instant = wall - romeOffsetMs(wall);
  instant = wall - romeOffsetMs(instant);
  return new Date(instant);
}

/** I campi del modulo «Dai in prova» o «Regala», come arrivano dal FormData. */
export function checkModuleGrantInput(raw: Record<string, unknown>, now: Date): ModuleGrantCheck {
  const code = raw.module;
  if (typeof code !== 'string' || !SELLABLE.has(code)) return { ok: false, error: 'module' };
  const source = raw.source;
  if (source !== 'trial' && source !== 'gift') return { ok: false, error: 'source' };
  if (source === 'trial') {
    return {
      ok: true,
      input: { module: code, source, endsAt: new Date(now.getTime() + platform.moduleTrialDays * DAY_MS) },
    };
  }
  const endsOn = raw.endsOn;
  // Un campo assente (FormData.get dà null) o vuoto: l'omaggio non scade.
  if (endsOn === undefined || endsOn === null || endsOn === '') {
    return { ok: true, input: { module: code, source, endsAt: null } };
  }
  if (typeof endsOn !== 'string') return { ok: false, error: 'endsOn' };
  const endsAt = endOfRomeDay(endsOn);
  if (endsAt === null || endsAt.getTime() <= now.getTime()) return { ok: false, error: 'endsOn' };
  return { ok: true, input: { module: code, source, endsAt } };
}

const SHOP_NOT_FOUND = { ok: false, code: 'SHOP_NOT_FOUND' } as const;
const SHOP_CLOSED = { ok: false, code: 'SHOP_CLOSED' } as const;

/** Il codice SQLSTATE dell'errore di una funzione admin_*, con il vincolo per le violazioni di unicità. */
function sqlFailure(error: unknown): { code: string; constraint: string | undefined } | null {
  const code = dbErrorCode(error);
  if (code === undefined) return null;
  return { code, constraint: error instanceof DbError ? error.constraint : undefined };
}

/** Una prova o un omaggio del modulo, con i dati già controllati da checkModuleGrantInput. */
export async function grantModule(
  adminId: string,
  shopId: string,
  input: ModuleGrantInput,
): Promise<GrantModuleResult> {
  if (!isLowercaseUuid(shopId)) return SHOP_NOT_FOUND;
  try {
    return await withShop({ shopId, userId: adminId, actor: 'admin' }, async (tx): Promise<GrantModuleResult> => {
      const shop = await adminShopRowTx(tx, shopId);
      if (shop === null) return SHOP_NOT_FOUND;
      if (shop.status === 'closed') return SHOP_CLOSED;
      await adminGrantModuleTx(tx, shopId, input);
      return { ok: true };
    });
  } catch (error) {
    const failure = sqlFailure(error);
    if (failure?.code === '23505' && (failure.constraint === undefined || failure.constraint === ONE_TRIAL_INDEX)) {
      return { ok: false, code: 'TRIAL_USED' };
    }
    if (failure?.code === '23P01') return { ok: false, code: 'MODULE_ACTIVE' };
    if (failure?.code === '55000') return SHOP_CLOSED;
    if (failure?.code === 'P0002') return SHOP_NOT_FOUND;
    throw error;
  }
}

/** Toglie il modulo: fine adesso delle sue prove e dei suoi omaggi attivi (le righe plan e purchase restano). */
export async function revokeModule(adminId: string, shopId: string, moduleCode: string): Promise<RevokeModuleResult> {
  if (!isLowercaseUuid(shopId)) return SHOP_NOT_FOUND;
  try {
    return await withShop({ shopId, userId: adminId, actor: 'admin' }, async (tx): Promise<RevokeModuleResult> => {
      if ((await adminShopRowTx(tx, shopId)) === null) return SHOP_NOT_FOUND;
      await adminRevokeModuleTx(tx, shopId, moduleCode);
      return { ok: true };
    });
  } catch (error) {
    const failure = sqlFailure(error);
    if (failure?.code === 'P0002') return { ok: false, code: 'NOTHING_TO_REVOKE' };
    if (failure?.code === '55000') return SHOP_CLOSED;
    throw error;
  }
}
