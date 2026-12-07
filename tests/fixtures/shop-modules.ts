// Righe di shop_modules e stato del negozio per i test di MOD-T03 (04 MOD-002…MOD-006; piano di MOD-T03, nota (9)).
// Come tests/fixtures/shops.ts riceve il Pool del proprietario, non importa vitest, tests/fixtures/db.ts né moduli di
// src/ e non legge process.env. Le righe le scrive il proprietario, perché app_user e app_worker hanno solo SELECT su
// shop_modules (MOD-009); il tempo si sposta scrivendo starts_at ed ends_at relativi a now() del database (00 §5).
// Le prove (`trial`) devono finire oltre 3 giorni: trials_ending, chiamata in parallelo da un altro file di test,
// prenota le prove di tutti i negozi del database condiviso (nota della revisione di MOD-T02). Le righe seguono in
// cascata la cancellazione del negozio (deleteTestShops). SQL esplicito con nomi qualificati; messaggi italiani.
import type { Pool } from 'pg';

/** Le origini che i test scrivono: le righe plan e purchase vogliono una voce di Stripe (shop_modules_stripe_item_check). */
export type TestModuleSource = 'gift' | 'trial';

export interface TestModuleGrant {
  source?: TestModuleSource;
  /** Secondi fra l'inizio e adesso: positivo nel passato, negativo nel futuro. Predefinito: un'ora fa. */
  startedSecondsAgo?: number;
  /** Secondi fra adesso e la fine: positivo nel futuro, negativo nel passato; null senza fine. Predefinito: null. */
  endsInSeconds?: number | null;
}

const THREE_DAYS_SECONDS = 3 * 24 * 60 * 60;
const HOUR_SECONDS = 60 * 60;

/**
 * Una riga di shop_modules del negozio per il modulo, scritta dal proprietario con created_by `test:mod-t03`; restituisce
 * l'id. Una prova (`trial`) deve avere una fine oltre 3 giorni.
 */
export async function grantTestModule(
  owner: Pool,
  shopId: string,
  moduleCode: string,
  grant: TestModuleGrant = {},
): Promise<string> {
  const source = grant.source ?? 'gift';
  const startedSecondsAgo = grant.startedSecondsAgo ?? HOUR_SECONDS;
  const endsInSeconds = grant.endsInSeconds ?? null;
  if (source === 'trial' && (endsInSeconds === null || endsInSeconds <= THREE_DAYS_SECONDS)) {
    throw new Error('Una prova di test deve finire oltre 3 giorni (trials_ending la prenoterebbe).');
  }
  const result = await owner.query<{ id: string }>(
    `INSERT INTO public.shop_modules (shop_id, module_code, source, starts_at, ends_at, created_by)
     VALUES ($1::uuid, $2, $3,
             now() - make_interval(secs => $4::double precision),
             CASE WHEN $5::double precision IS NULL THEN NULL
                  ELSE now() + make_interval(secs => $5::double precision) END,
             'test:mod-t03')
     RETURNING id::text AS id`,
    [shopId, moduleCode, source, startedSecondsAgo, endsInSeconds],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('La riga di shop_modules di prova non è stata scritta.');
  return id;
}

/** Il numero di righe di shop_modules del negozio per il modulo (MOD-005: le righe non si cancellano). */
export async function moduleRowCount(owner: Pool, shopId: string, moduleCode: string): Promise<number> {
  const result = await owner.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM public.shop_modules WHERE shop_id = $1::uuid AND module_code = $2',
    [shopId, moduleCode],
  );
  return result.rows[0]?.count ?? 0;
}

/**
 * Lo stato del negozio fra quelli che non chiudono (`closed` ha i suoi campi: setShopStatus di tests/fixtures/shops.ts),
 * con status_changed_at all'ora attuale.
 */
export async function setOpenShopStatus(
  owner: Pool,
  shopId: string,
  status: 'trial' | 'active' | 'payment_processing' | 'payment_failed' | 'suspended',
): Promise<void> {
  const result = await owner.query(
    'UPDATE public.shops SET status = $2, closed_at = NULL, status_changed_at = now() WHERE id = $1::uuid',
    [shopId, status],
  );
  if (result.rowCount !== 1) throw new Error('Negozio di prova non trovato: lo stato non è cambiato.');
}
