import { randomBytes, randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { nominateAdmin } from '../../fixtures/admin';
import { createTestUser, deleteTestUsers } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  archivedInvoicesOf,
  filesSavedAtOf,
  insertSdiInvoice,
  lastDocumentNumber,
  romeToday,
  sdiInvoiceById,
  type SdiRow,
  testDocumentNumber,
} from '../../fixtures/sdi-invoices';
import { setFiscalData } from '../../fixtures/shop-billing';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// Le tabelle della fattura elettronica sul database vero (05 BIL-016, §Tabelle; 00 R-DATI-4 e R-DATI-9; 02 §Funzioni di
// piattaforma, righe di sdi_invoices_pending_status, sdi_invoices_stale, admin_list_archived_invoices e
// sdi_document_number_next; note del piano di BIL-T11, decisioni 2 e 3). Le tabelle e le funzioni nascono con la
// migrazione di BIL-T11 in fase codice: finché mancano, le prove falliscono (42P01, 42883).
// - sdi_invoices, solo in aggiunta: il trigger append_only_guard rifiuta, anche al proprietario, ogni cambio di
//   shop_id, stripe_invoice_id, kind, refund_id, amount_cents, bollo_cents, document_number, document_date,
//   stripe_invoice_number e lines, e un provider_id già scritto; lascia scrivere provider_id la prima volta, status,
//   issued_at, error e created_at (che i test retrodatano, 00 §5); rifiuta sempre il DELETE, e append_only_guard_truncate
//   il TRUNCATE. Vincoli: kind e status negli elenchi di §Tabelle, refund_id presente se e solo se kind = credit_note,
//   un solo documento non rejected per fattura (kind invoice) e per rimborso (credit_note), un solo numero non rejected
//   per anno (decisione 2); una riga rejected lascia posto alla riemissione con lo stesso numero (decisione 6).
// - Permessi (R-DATI-4, §Tabelle): app_user SELECT nel suo negozio; app_worker SELECT, INSERT e UPDATE delle sole colonne
//   provider_id, status, issued_at, error; nessun DELETE. issued_invoices_archive e sdi_document_counters: nessun
//   permesso ai ruoli di runtime; l'archivio è solo in aggiunta anche per il proprietario.
// - sdi_document_number_next(anno) (W): numeri consecutivi nella transazione di chi chiama; un annullamento restituisce
//   il numero; anno nullo o fuori da 2000–2999 → 22023; app_user → 42501. Le prove usano l'anno 2099, in transazioni
//   annullate, per non consumare i numeri veri.
// - sdi_invoices_pending_status() (W): le righe sent e quelle queued create da più di 15 minuti, di tutti i negozi,
//   tranne i negozi is_test con purge_requested_at; le fixture accepted di NEG-T05 non ci sono mai.
// - sdi_invoices_stale(giorni) (U, W): le righe error o rejected più vecchie dei giorni dati (created_at), saltando le
//   rejected di un documento che ha una riga non rejected; esclusi i negozi is_test con purge_requested_at.
// - admin_list_archived_invoices(ricerca, limite, scarto) (U): le righe dell'archivio a un amministratore, con la ricerca
//   per P.IVA; a chi non è amministratore → 42501. L'archivio si riempie solo con purge_shop di un negozio non is_test,
//   e le sue righe non si cancellano più (R-DATI-9): questo file ne lascia due a ogni esecuzione, con una P.IVA casuale.
// - Piano rivisto di BIL-T11 (R4 e R5, migrazione 0039): files_saved_at si scrive una sola volta, da nullo a un valore
//   (anche il proprietario non lo cambia né lo azzera dopo); app_worker lo aggiorna con il permesso per colonna, app_user
//   no; sdi_invoices_without_files(giorni) (W) restituisce (id, shop_id, provider_id, kind, document_number,
//   document_date) delle righe sent e accepted senza files_saved_at dei negozi non is_test, emesse (issued_at) da più dei
//   giorni dati (0: tutte), mai le queued, error, rejected, quelle con i file né quelle dei negozi is_test; giorni nulli
//   o negativi → 22023; app_user → 42501.
// Il database è condiviso con gli altri file: le funzioni che leggono tutti i negozi si guardano solo sulle righe di
// questo file. I negozi con righe si cancellano con purge_shop (tests/fixtures/shops.ts, decisione 14).

const owner = () => rolePool('owner');
const worker = () => rolePool('worker');
const RUN = randomBytes(4).toString('hex');
const shops: TestShop[] = [];
const userIds: string[] = [];
let counter = 0;

afterAll(async () => {
  // La riga di piattaforma shop_purged del negozio cancellato da admin_list_archived_invoices.
  await owner().query(
    "DELETE FROM public.audit_log WHERE shop_id IS NULL AND action = 'shop_purged' AND object_id = ANY($1::text[])",
    [shops.map((shop) => shop.id)],
  );
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await deleteTestUsers(owner(), userIds);
  await closeRolePools();
});

async function newShop(): Promise<TestShop> {
  counter += 1;
  const shop = await createTestShop(owner(), `sdi-${counter}`);
  shops.push(shop);
  return shop;
}

/** L'esito di un'istruzione che deve fallire: il codice di PostgreSQL, o null se è riuscita. */
async function failureCode(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'senza-codice';
  }
}

/** Esegue fn in una transazione del ruolo dato, con il contesto dato, e la annulla sempre. */
async function rolledBack<T>(
  role: 'owner' | 'app' | 'worker',
  context: { shopId?: string; userId?: string },
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await rolePool(role).connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.shop_id', $2, true)", [
      context.userId ?? '',
      context.shopId ?? '',
    ]);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Il codice di un'istruzione eseguita in un savepoint annullato (la transazione resta usabile). */
async function inSavepoint(client: PoolClient, text: string, values: unknown[] = []): Promise<string | null> {
  await client.query('SAVEPOINT prova');
  try {
    await client.query(text, values);
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'senza-codice';
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT prova');
  }
}

describe('sdi_invoices: solo in aggiunta, anche per il proprietario (R-DATI-9, BIL-016)', () => {
  const PROTECTED: readonly [column: string, value: string][] = [
    ['shop_id', "'00000000-0000-0000-0000-000000000000'::uuid"],
    ['stripe_invoice_id', "'in_cambiato'"],
    ['kind', "'credit_note'"],
    ['refund_id', "'re_cambiato'"],
    ['amount_cents', '1'],
    ['bollo_cents', '200'],
    ['document_number', "'99999'"],
    ['document_date', "'2000-01-01'::date"],
    ['stripe_invoice_number', "'CAMBIATO-1'"],
    ['lines', `'[{"description":"x","amountCents":1}]'::jsonb`],
  ];

  it.each(PROTECTED)(
    'R-DATI-9 BIL-016: un UPDATE di %s è rifiutato dal trigger anche per il proprietario, e la riga non cambia',
    async (column, value) => {
      const shop = await newShop();
      const row = await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_${column}` });
      const code = await failureCode(() =>
        owner().query(`UPDATE public.sdi_invoices SET ${column} = ${value} WHERE id = $1::uuid`, [row.id]),
      );
      expect(code).not.toBeNull();
      expect(await sdiInvoiceById(owner(), row.id)).toEqual(row);
    },
  );

  it('R-DATI-9 BIL-016: provider_id si scrive una volta sola: da nullo a un valore riesce, un secondo valore è rifiutato anche per il proprietario', async () => {
    const shop = await newShop();
    const row = await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_prov` });
    await owner().query("UPDATE public.sdi_invoices SET provider_id = 'fake-1' WHERE id = $1::uuid", [row.id]);
    const code = await failureCode(() =>
      owner().query("UPDATE public.sdi_invoices SET provider_id = 'fake-2' WHERE id = $1::uuid", [row.id]),
    );
    expect(code).not.toBeNull();
    expect((await sdiInvoiceById(owner(), row.id))?.providerId).toBe('fake-1');
  });

  it('R-DATI-9 BIL-016: status, issued_at, error e created_at si aggiornano (stato tecnico e date dei test)', async () => {
    const shop = await newShop();
    const row = await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_stato` });
    await owner().query(
      `UPDATE public.sdi_invoices
          SET status = 'error', error = 'http_503', issued_at = now(), created_at = now() - interval '1 day'
        WHERE id = $1::uuid`,
      [row.id],
    );
    expect(await sdiInvoiceById(owner(), row.id)).toMatchObject({ status: 'error', error: 'http_503' });
  });

  it('R-DATI-9 BIL-016: DELETE e TRUNCATE di sdi_invoices sono rifiutati anche per il proprietario', async () => {
    const shop = await newShop();
    const row = await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_del` });
    expect(
      await failureCode(() => owner().query('DELETE FROM public.sdi_invoices WHERE id = $1::uuid', [row.id])),
    ).not.toBeNull();
    const truncate = await rolledBack('owner', {}, (client) => inSavepoint(client, 'TRUNCATE public.sdi_invoices'));
    expect(truncate).not.toBeNull();
    expect(await sdiInvoiceById(owner(), row.id)).toEqual(row);
  });

  it('R-DATI-9 BIL-016: i trigger append_only_guard e append_only_guard_truncate esistono su sdi_invoices e su issued_invoices_archive, attivi', async () => {
    const result = await owner().query<{ table: string; name: string; enabled: string }>(
      `SELECT c.relname AS "table", t.tgname AS name, t.tgenabled AS enabled
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relname IN ('sdi_invoices', 'issued_invoices_archive') AND NOT t.tgisinternal
        ORDER BY 1, 2`,
    );
    expect(result.rows).toEqual([
      { table: 'issued_invoices_archive', name: 'append_only_guard', enabled: 'O' },
      { table: 'issued_invoices_archive', name: 'append_only_guard_truncate', enabled: 'O' },
      { table: 'sdi_invoices', name: 'append_only_guard', enabled: 'O' },
      { table: 'sdi_invoices', name: 'append_only_guard_truncate', enabled: 'O' },
    ]);
  });
});

describe('sdi_invoices: vincoli e indici unici (BIL-016; decisioni 2 e 6)', () => {
  it('BIL-016: kind e status fuori dagli elenchi, una nota di credito senza refund_id e una fattura con refund_id sono rifiutati (23514)', async () => {
    const shop = await newShop();
    await rolledBack('owner', {}, async (client) => {
      const base = { shopId: shop.id, stripeInvoiceId: `in_${RUN}_chk` };
      const attempt = async (input: Parameters<typeof insertSdiInvoice>[1]) => {
        await client.query('SAVEPOINT riga');
        try {
          await insertSdiInvoice(client, input);
          return null;
        } catch (error) {
          return (error as { code?: string }).code ?? 'senza-codice';
        } finally {
          await client.query('ROLLBACK TO SAVEPOINT riga');
        }
      };
      expect(await attempt({ ...base, kind: 'ricevuta' as never })).toBe('23514');
      expect(await attempt({ ...base, status: 'pending' as never })).toBe('23514');
      expect(await attempt({ ...base, kind: 'credit_note', refundId: null })).toBe('23514');
      expect(await attempt({ ...base, kind: 'invoice', refundId: `re_${RUN}` })).toBe('23514');
    });
  });

  it('BIL-016: un solo documento non rejected per fattura Stripe; dopo il rifiuto la riemissione ha una riga nuova, anche con lo stesso numero e la stessa data', async () => {
    const shop = await newShop();
    const invoiceId = `in_${RUN}_uniq`;
    const number = testDocumentNumber();
    const first = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: invoiceId,
      documentNumber: number,
    });
    expect(await failureCode(() => insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: invoiceId }))).toBe(
      '23505',
    );
    await owner().query("UPDATE public.sdi_invoices SET status = 'rejected' WHERE id = $1::uuid", [first.id]);
    const again = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: invoiceId,
      documentNumber: number,
      documentDate: first.documentDate,
    });
    expect(again.id).not.toBe(first.id);
  });

  it('BIL-016: una sola nota di credito non rejected per rimborso (l’indice che toglie i duplicati dei rimborsi)', async () => {
    const shop = await newShop();
    const refundId = `re_${RUN}_uniq`;
    await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_r`, kind: 'credit_note', refundId });
    expect(
      await failureCode(() =>
        insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_r`, kind: 'credit_note', refundId }),
      ),
    ).toBe('23505');
  });

  it('BIL-016: un numero di documento vale una volta per anno fra le righe non rejected, anche fra negozi e fra fatture e note di credito (decisione 2)', async () => {
    const one = await newShop();
    const two = await newShop();
    const number = testDocumentNumber();
    await insertSdiInvoice(owner(), { shopId: one.id, stripeInvoiceId: `in_${RUN}_n1`, documentNumber: number });
    expect(
      await failureCode(() =>
        insertSdiInvoice(owner(), {
          shopId: two.id,
          stripeInvoiceId: `in_${RUN}_n2`,
          kind: 'credit_note',
          refundId: `re_${RUN}_n2`,
          documentNumber: number,
        }),
      ),
    ).toBe('23505');
    // Lo stesso numero in un altro anno è ammesso.
    await insertSdiInvoice(owner(), {
      shopId: two.id,
      stripeInvoiceId: `in_${RUN}_n3`,
      documentNumber: number,
      documentDate: '2025-06-30',
    });
  });
});

describe('sdi_invoices e tabelle collegate: permessi dei ruoli di runtime (R-DATI-4, NEG-012, BIL-016)', () => {
  it('NEG-012 BIL-016: app_user legge le righe del suo negozio e non quelle di un altro; non inserisce, non aggiorna e non cancella (42501)', async () => {
    const mine = await newShop();
    const other = await newShop();
    const row = await insertSdiInvoice(owner(), { shopId: mine.id, stripeInvoiceId: `in_${RUN}_u1`, status: 'sent' });
    await insertSdiInvoice(owner(), { shopId: other.id, stripeInvoiceId: `in_${RUN}_u2`, status: 'sent' });
    await rolledBack('app', { shopId: mine.id }, async (client) => {
      const seen = await client.query<{ id: string }>('SELECT id::text AS id FROM public.sdi_invoices');
      expect(seen.rows.map((item) => item.id)).toEqual([row.id]);
      expect(
        await inSavepoint(
          client,
          `INSERT INTO public.sdi_invoices (shop_id, stripe_invoice_id, kind, status, amount_cents, bollo_cents,
             document_number, document_date, lines)
           VALUES ($1::uuid, 'in_x', 'invoice', 'queued', 100, 0, $2, current_date, '[]'::jsonb)`,
          [mine.id, testDocumentNumber()],
        ),
      ).toBe('42501');
      expect(await inSavepoint(client, "UPDATE public.sdi_invoices SET status = 'accepted'")).toBe('42501');
      expect(await inSavepoint(client, 'DELETE FROM public.sdi_invoices')).toBe('42501');
    });
  });

  it('NEG-012 BIL-016: app_worker inserisce (importo e bollo compresi) e aggiorna provider_id, status, issued_at ed error; non aggiorna amount_cents né cancella (42501)', async () => {
    const shop = await newShop();
    await rolledBack('worker', { shopId: shop.id }, async (client) => {
      const inserted = await insertSdiInvoice(client, {
        shopId: shop.id,
        stripeInvoiceId: `in_${RUN}_w1`,
        amountCents: 8000,
        bolloCents: 200,
      });
      expect(
        await inSavepoint(
          client,
          `UPDATE public.sdi_invoices SET provider_id = 'fake-1', status = 'sent', issued_at = now(), error = NULL
            WHERE id = $1::uuid`,
          [inserted.id],
        ),
      ).toBeNull();
      expect(
        await inSavepoint(client, 'UPDATE public.sdi_invoices SET amount_cents = 1 WHERE id = $1::uuid', [inserted.id]),
      ).toBe('42501');
      expect(await inSavepoint(client, 'DELETE FROM public.sdi_invoices WHERE id = $1::uuid', [inserted.id])).toBe(
        '42501',
      );
    });
  });

  it.each(['app', 'worker'] as const)(
    'NEG-012 BIL-016: %s non legge né scrive issued_invoices_archive e sdi_document_counters (42501)',
    async (role) => {
      await rolledBack(role, {}, async (client) => {
        expect(await inSavepoint(client, 'SELECT count(*) FROM public.issued_invoices_archive')).toBe('42501');
        expect(await inSavepoint(client, 'SELECT count(*) FROM public.sdi_document_counters')).toBe('42501');
        expect(
          await inSavepoint(client, 'INSERT INTO public.sdi_document_counters (year, last_number) VALUES (2098, 1)'),
        ).toBe('42501');
      });
    },
  );

  it('R-DATI-9 BIL-016: issued_invoices_archive è solo in aggiunta anche per il proprietario: UPDATE, DELETE e TRUNCATE rifiutati (in una transazione annullata)', async () => {
    await rolledBack('owner', {}, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO public.issued_invoices_archive
           (id, source_shop_id, shop_legal_name, shop_vat_number, shop_tax_code, stripe_invoice_id, kind, refund_id,
            provider_id, status, amount_cents, bollo_cents, document_number, document_date, issued_at)
         VALUES (uuidv7(), uuidv7(), 'Negozio cancellato', '01234567890', NULL, 'in_archivio', 'invoice', NULL,
                 'fake-1', 'accepted', 4900, 0, $1, current_date, now())
         RETURNING id::text AS id`,
        [testDocumentNumber()],
      );
      const id = inserted.rows[0]?.id;
      expect(
        await inSavepoint(client, 'UPDATE public.issued_invoices_archive SET amount_cents = 1 WHERE id = $1::uuid', [
          id,
        ]),
      ).not.toBeNull();
      expect(
        await inSavepoint(client, 'DELETE FROM public.issued_invoices_archive WHERE id = $1::uuid', [id]),
      ).not.toBeNull();
      expect(await inSavepoint(client, 'TRUNCATE public.issued_invoices_archive')).not.toBeNull();
    });
  });
});

describe('sdi_document_number_next (BIL-016; decisione 2)', () => {
  it('BIL-016: app_worker riceve numeri consecutivi dell’anno nella sua transazione, e l’annullamento li restituisce', async () => {
    const before = await lastDocumentNumber(owner(), 2099);
    const numbers = await rolledBack('worker', {}, async (client) => {
      const first = await client.query<{ n: number }>('SELECT public.sdi_document_number_next(2099) AS n');
      const second = await client.query<{ n: number }>('SELECT public.sdi_document_number_next(2099) AS n');
      return [first.rows[0]?.n, second.rows[0]?.n];
    });
    expect(numbers[1]).toBe((numbers[0] ?? 0) + 1);
    expect(numbers[0]).toBe((before ?? 0) + 1);
    expect(await lastDocumentNumber(owner(), 2099)).toBe(before);
  });

  it.each([null, 1999, 3000])('BIL-016 00§4.2: un anno %s è rifiutato con 22023', async (year) => {
    const code = await rolledBack('worker', {}, (client) =>
      inSavepoint(client, 'SELECT public.sdi_document_number_next($1::int)', [year]),
    );
    expect(code).toBe('22023');
  });

  it('NEG-006 BIL-016: app_user non può eseguire sdi_document_number_next né sdi_invoices_pending_status (42501)', async () => {
    await rolledBack('app', {}, async (client) => {
      expect(await inSavepoint(client, 'SELECT public.sdi_document_number_next(2099)')).toBe('42501');
      expect(await inSavepoint(client, 'SELECT * FROM public.sdi_invoices_pending_status()')).toBe('42501');
    });
  });
});

describe('sdi_invoices_pending_status e sdi_invoices_stale (BIL-016)', () => {
  interface Prepared {
    rows: Record<string, SdiRow>;
    testShop: TestShop;
  }

  /** Righe di un negozio normale in ogni stato, e le stesse di un negozio is_test con purge_requested_at. */
  async function prepare(tag: string): Promise<Prepared> {
    const shop = await newShop();
    const testShop = await newShop();
    await owner().query('UPDATE public.shops SET is_test = true, purge_requested_at = now() WHERE id = $1::uuid', [
      testShop.id,
    ]);
    const make = (shopId: string, name: string, input: Partial<Parameters<typeof insertSdiInvoice>[1]>) =>
      insertSdiInvoice(owner(), { shopId, stripeInvoiceId: `in_${RUN}_${tag}_${name}`, ...input });
    const rows: Record<string, SdiRow> = {
      sent: await make(shop.id, 'sent', { status: 'sent', providerId: `fake-${tag}-s` }),
      queuedOld: await make(shop.id, 'qold', { createdMinutesAgo: 16 }),
      queuedNew: await make(shop.id, 'qnew', { createdMinutesAgo: 14 }),
      accepted: await make(shop.id, 'acc', {
        status: 'accepted',
        providerId: `fake-${tag}-a`,
        createdMinutesAgo: 3000,
      }),
      errorOld: await make(shop.id, 'eold', { status: 'error', error: 'http_503', createdMinutesAgo: 1500 }),
      errorNew: await make(shop.id, 'enew', { status: 'error', error: 'http_503', createdMinutesAgo: 60 }),
      rejectedOnly: await make(shop.id, 'ronly', { status: 'rejected', createdMinutesAgo: 1500 }),
      rejectedReissued: await make(shop.id, 'rre', { status: 'rejected', createdMinutesAgo: 1500 }),
      creditRejectedReissued: await make(shop.id, 'crre', {
        kind: 'credit_note',
        refundId: `re_${RUN}_${tag}_crre`,
        status: 'rejected',
        createdMinutesAgo: 1500,
      }),
      testSent: await make(testShop.id, 'tsent', { status: 'sent', providerId: `fake-${tag}-t` }),
      testErrorOld: await make(testShop.id, 'terr', { status: 'error', createdMinutesAgo: 1500 }),
    };
    // Le riemissioni: una fattura e una nota di credito con lo stesso refund_id, con una riga non rejected.
    rows.reissue = await make(shop.id, 'rre', { status: 'sent', providerId: `fake-${tag}-r` });
    rows.creditReissue = await make(shop.id, 'crre', {
      kind: 'credit_note',
      refundId: `re_${RUN}_${tag}_crre`,
      status: 'queued',
    });
    return { rows, testShop };
  }

  it('BIL-016: sdi_invoices_pending_status restituisce le righe sent e le queued create da più di 15 minuti, non le altre né quelle del negozio is_test con purge_requested_at', async () => {
    const { rows } = await prepare('pend');
    const result = await rolledBack('worker', {}, (client) =>
      client.query<{ id: string; status: string; kind: string; stripe_invoice_id: string }>(
        'SELECT id::text AS id, status, kind, stripe_invoice_id FROM public.sdi_invoices_pending_status()',
      ),
    );
    const mine = new Set(Object.values(rows).map((row) => row.id));
    const returned = result.rows
      .filter((row) => mine.has(row.id))
      .map((row) => row.id)
      .sort();
    expect(returned).toEqual([rows.sent!.id, rows.queuedOld!.id, rows.reissue!.id].sort());
    const sample = result.rows.find((row) => row.id === rows.queuedOld!.id);
    expect(sample).toMatchObject({
      status: 'queued',
      kind: 'invoice',
      stripe_invoice_id: rows.queuedOld!.stripeInvoiceId,
    });
  });

  it.each(['app', 'worker'] as const)(
    'BIL-016: sdi_invoices_stale(1), da %s, restituisce le error e le rejected più vecchie di un giorno, saltando quelle riemesse (fattura e nota di credito) e quelle del negozio is_test con purge_requested_at',
    async (role) => {
      const { rows } = await prepare(`stale${role}`);
      const result = await rolledBack(role, {}, (client) =>
        client.query<{ id: string }>('SELECT id::text AS id FROM public.sdi_invoices_stale(1)'),
      );
      const mine = new Set(Object.values(rows).map((row) => row.id));
      const returned = result.rows
        .filter((row) => mine.has(row.id))
        .map((row) => row.id)
        .sort();
      expect(returned).toEqual([rows.errorOld!.id, rows.rejectedOnly!.id].sort());
    },
  );

  it('BIL-016: le righe delle fixture di NEG-T05 (accepted, di negozi is_test) non compaiono in nessuna delle due funzioni', async () => {
    const fixtures = await owner().query<{ id: string }>(
      `SELECT i.id::text AS id FROM public.sdi_invoices i JOIN public.shops s ON s.id = i.shop_id
        WHERE s.subdomain IN ('negozio-a', 'negozio-b')`,
    );
    const ids = new Set(fixtures.rows.map((row) => row.id));
    const found = await rolledBack('worker', {}, async (client) => {
      const pending = await client.query<{ id: string }>(
        'SELECT id::text AS id FROM public.sdi_invoices_pending_status()',
      );
      const stale = await client.query<{ id: string }>('SELECT id::text AS id FROM public.sdi_invoices_stale(0)');
      return [...pending.rows, ...stale.rows].filter((row) => ids.has(row.id));
    });
    expect(found).toEqual([]);
  });
});

describe('admin_list_archived_invoices (BIL-016, BIL-013; 02, area 07)', () => {
  it('BIL-013 BIL-016: dopo purge_shop di un negozio non is_test, un amministratore trova le sue fatture archiviate cercando la P.IVA; chi non è amministratore riceve 42501', async () => {
    const vat = String(randomInt(10_000_000_000, 99_999_999_999));
    const shop = await newShop();
    await setFiscalData(owner(), shop.id, {
      legal_name: `Negozio archiviato ${RUN}`,
      vat_number: vat,
      tax_code: null,
      sdi_code: 'ABC1234',
      pec: null,
      address: { street: 'Via Roma 1', city: 'Torino', zip: '10121', province: 'TO', country: 'IT' },
    });
    const sent = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_arch1`,
      status: 'sent',
      providerId: `fake-${RUN}-1`,
    });
    const accepted = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_arch2`,
      status: 'accepted',
      providerId: `fake-${RUN}-2`,
    });
    await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_arch3` });
    await owner().query(
      "UPDATE public.shops SET status = 'closed', closed_at = now() - interval '40 days' WHERE id = $1::uuid",
      [shop.id],
    );
    await worker().query('SELECT public.purge_shop($1::uuid)', [shop.id]);
    expect((await archivedInvoicesOf(owner(), shop.id)).map((row) => row.id).sort()).toEqual(
      [sent.id, accepted.id].sort(),
    );

    const admin = await createTestUser(owner(), `arch-adm-${RUN}`);
    const other = await createTestUser(owner(), `arch-usr-${RUN}`);
    userIds.push(admin.id, other.id);
    await nominateAdmin(owner(), admin.id);
    const found = await rolledBack('app', { userId: admin.id }, (client) =>
      client.query<{ id: string; source_shop_id: string; shop_vat_number: string; status: string }>(
        'SELECT id::text AS id, source_shop_id::text AS source_shop_id, shop_vat_number, status FROM public.admin_list_archived_invoices($1, 10, 0)',
        [vat],
      ),
    );
    expect(found.rows.map((row) => row.id).sort()).toEqual([sent.id, accepted.id].sort());
    expect(found.rows.every((row) => row.source_shop_id === shop.id && row.shop_vat_number === vat)).toBe(true);
    const refused = await rolledBack('app', { userId: other.id }, (client) =>
      inSavepoint(client, 'SELECT * FROM public.admin_list_archived_invoices($1, 10, 0)', [vat]),
    );
    expect(refused).toBe('42501');
    const anonymous = await rolledBack('app', {}, (client) =>
      inSavepoint(client, 'SELECT * FROM public.admin_list_archived_invoices($1, 10, 0)', [vat]),
    );
    expect(anonymous).toBe('42501');
    // Il giorno del documento è quello dell'inserimento delle righe (decisione 2), copiato nell'archivio.
    expect((await archivedInvoicesOf(owner(), shop.id)).every((row) => row.documentDate === romeToday())).toBe(true);
  });
});

describe('files_saved_at e sdi_invoices_without_files (BIL-016, piano rivisto R4 e R5)', () => {
  it('R-DATI-9 BIL-016: files_saved_at si scrive una volta sola: da nullo a un valore riesce, un secondo valore o il ritorno a nullo sono rifiutati anche per il proprietario', async () => {
    const shop = await newShop();
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_files`,
      status: 'accepted',
      providerId: `fake-${RUN}-files`,
    });
    await owner().query("UPDATE public.sdi_invoices SET files_saved_at = '2026-12-16T10:00:00Z' WHERE id = $1::uuid", [
      row.id,
    ]);
    for (const value of ["'2026-12-17T10:00:00Z'", 'NULL']) {
      const code = await failureCode(() =>
        owner().query(`UPDATE public.sdi_invoices SET files_saved_at = ${value} WHERE id = $1::uuid`, [row.id]),
      );
      expect(code, value).not.toBeNull();
    }
    expect(await filesSavedAtOf(owner(), row.id)).toEqual(new Date('2026-12-16T10:00:00Z'));
  });

  it('NEG-012 BIL-016: app_worker aggiorna files_saved_at nel contesto del negozio; app_user no (42501)', async () => {
    const shop = await newShop();
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_files_w`,
      status: 'accepted',
      providerId: `fake-${RUN}-files-w`,
    });
    await rolledBack('worker', { shopId: shop.id }, async (client) => {
      expect(
        await inSavepoint(client, 'UPDATE public.sdi_invoices SET files_saved_at = now() WHERE id = $1::uuid', [
          row.id,
        ]),
      ).toBeNull();
    });
    await rolledBack('app', { shopId: shop.id }, async (client) => {
      expect(
        await inSavepoint(client, 'UPDATE public.sdi_invoices SET files_saved_at = now() WHERE id = $1::uuid', [
          row.id,
        ]),
      ).toBe('42501');
    });
  });

  it('BIL-016: sdi_invoices_without_files(0) restituisce le sent e le accepted senza file dei negozi non is_test, con i dati del salvataggio; (1) solo quelle emesse da più di un giorno', async () => {
    const shop = await newShop();
    const testShop = await newShop();
    await owner().query('UPDATE public.shops SET is_test = true WHERE id = $1::uuid', [testShop.id]);
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const oldSent = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_wf1`,
      status: 'sent',
      providerId: `fake-${RUN}-wf1`,
      issuedAt: twoDaysAgo,
    });
    const recentAccepted = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${RUN}_wf2`,
      kind: 'credit_note',
      refundId: `re_${RUN}_wf2`,
      status: 'accepted',
      providerId: `fake-${RUN}-wf2`,
      issuedAt: new Date(),
    });
    const excluded = [
      await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_wf3` }),
      await insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_${RUN}_wf4`, status: 'error' }),
      await insertSdiInvoice(owner(), {
        shopId: shop.id,
        stripeInvoiceId: `in_${RUN}_wf5`,
        status: 'rejected',
        providerId: `fake-${RUN}-wf5`,
        issuedAt: twoDaysAgo,
      }),
      await insertSdiInvoice(owner(), {
        shopId: shop.id,
        stripeInvoiceId: `in_${RUN}_wf6`,
        status: 'accepted',
        providerId: `fake-${RUN}-wf6`,
        issuedAt: twoDaysAgo,
        filesSavedAt: new Date(),
      }),
      await insertSdiInvoice(owner(), {
        shopId: testShop.id,
        stripeInvoiceId: `in_${RUN}_wf7`,
        status: 'accepted',
        providerId: `fake-${RUN}-wf7`,
        issuedAt: twoDaysAgo,
      }),
    ];
    const mine = new Set([oldSent.id, recentAccepted.id, ...excluded.map((row) => row.id)]);
    const read = async (days: number) =>
      rolledBack('worker', {}, async (client) => {
        const result = await client.query<{
          id: string;
          shop_id: string;
          provider_id: string;
          kind: string;
          document_number: string;
          document_date: string;
        }>(
          `SELECT id::text AS id, shop_id::text AS shop_id, provider_id, kind, document_number,
                  document_date::text AS document_date
             FROM public.sdi_invoices_without_files($1::int)`,
          [days],
        );
        return result.rows.filter((row) => mine.has(row.id));
      });
    const all = await read(0);
    expect(all.map((row) => row.id).sort()).toEqual([oldSent.id, recentAccepted.id].sort());
    expect(all.find((row) => row.id === recentAccepted.id)).toEqual({
      id: recentAccepted.id,
      shop_id: shop.id,
      provider_id: `fake-${RUN}-wf2`,
      kind: 'credit_note',
      document_number: recentAccepted.documentNumber,
      document_date: recentAccepted.documentDate,
    });
    expect((await read(1)).map((row) => row.id)).toEqual([oldSent.id]);
  });

  it('NEG-006 BIL-016: sdi_invoices_without_files rifiuta giorni nulli o negativi (22023) ed è negata ad app_user (42501)', async () => {
    await rolledBack('worker', {}, async (client) => {
      expect(await inSavepoint(client, 'SELECT * FROM public.sdi_invoices_without_files(NULL)')).toBe('22023');
      expect(await inSavepoint(client, 'SELECT * FROM public.sdi_invoices_without_files(-1)')).toBe('22023');
    });
    await rolledBack('app', {}, async (client) => {
      expect(await inSavepoint(client, 'SELECT * FROM public.sdi_invoices_without_files(0)')).toBe('42501');
    });
  });
});
