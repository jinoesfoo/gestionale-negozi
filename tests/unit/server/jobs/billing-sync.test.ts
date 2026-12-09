import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { billingSyncJob } from '@/server/jobs/billing-sync';

// Il gestore del lavoro billing.sync (05 §Lavoro `billing.sync`, passo 6; correzione 5 della revisione di BIL-T05):
// billingSyncJob(data, { boss }) passa a runBillingSync il client Stripe e l'indirizzo degli avvisi del processo, il
// cliente, force e, solo se è un intero fra 1 e 3, cancelAttempt (il numero del nuovo tentativo di annullare
// l'abbonamento di un negozio closed); un valore diverso nei dati del lavoro non passa. Senza cliente il lavoro fallisce
// senza chiamare la sincronizzazione. Un errore di Stripe esce dal gestore ripulito (05 passo 8; correzione 12 della
// seconda revisione): pg-boss salva l'errore del lavoro fallito con tutti i suoi campi, e quello di Stripe porta la
// risposta, le intestazioni, l'id della richiesta e un messaggio con gli id; gli altri errori escono identici.

const mocks = vi.hoisted(() => ({
  runBillingSync: vi.fn<(deps: unknown, job: unknown) => Promise<{ outcome: string }>>(async () => ({
    outcome: 'no_events',
  })),
  stripe: { finto: true },
}));

vi.mock('@/server/billing/sync', () => ({ runBillingSync: mocks.runBillingSync }));
vi.mock('@/server/jobs/billing-env', () => ({
  workerStripe: () => mocks.stripe,
  adminAlertEmail: () => 'avvisi@example.com',
}));

const boss = { send: vi.fn(async () => 'id') };

beforeEach(() => {
  mocks.runBillingSync.mockClear();
});

describe('billingSyncJob', () => {
  it('BIL-008: passa a runBillingSync client, accodamento, indirizzo degli avvisi, cliente, force e cancelAttempt fra 1 e 3', async () => {
    for (const cancelAttempt of [1, 2, 3]) {
      mocks.runBillingSync.mockClear();
      await billingSyncJob({ customerId: 'cus_prova', force: true, cancelAttempt }, { boss });
      expect(mocks.runBillingSync).toHaveBeenCalledExactlyOnceWith(
        { stripe: mocks.stripe, boss, adminAlertEmail: 'avvisi@example.com' },
        { customerId: 'cus_prova', force: true, cancelAttempt },
      );
    }
  });

  it('BIL-008: senza cancelAttempt, o con un valore che non è un intero fra 1 e 3, la sincronizzazione non lo riceve', async () => {
    await billingSyncJob({ customerId: 'cus_prova' }, { boss });
    expect(mocks.runBillingSync.mock.calls[0]?.[1]).toEqual({ customerId: 'cus_prova', force: false });
    for (const cancelAttempt of [0, 4, 1.5, '2', null]) {
      mocks.runBillingSync.mockClear();
      await billingSyncJob(
        { customerId: 'cus_prova', force: true, cancelAttempt } as unknown as Parameters<typeof billingSyncJob>[0],
        { boss },
      );
      const job = mocks.runBillingSync.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(job, String(cancelAttempt)).toEqual({ customerId: 'cus_prova', force: true });
      expect(job.cancelAttempt, String(cancelAttempt)).toBeUndefined();
    }
  });

  it('BIL-006: un lavoro senza cliente fallisce senza chiamare la sincronizzazione', async () => {
    await expect(billingSyncJob({ customerId: '' } as Parameters<typeof billingSyncJob>[0], { boss })).rejects.toThrow(
      /senza cliente/,
    );
    expect(mocks.runBillingSync).not.toHaveBeenCalled();
  });
});

/** L'errore con cui il gestore fallisce. */
async function rejection(): Promise<unknown> {
  return billingSyncJob({ customerId: 'cus_prova' }, { boss }).then(
    () => {
      throw new Error('Il gestore doveva fallire.');
    },
    (reason: unknown) => reason,
  );
}

/** Nessun campo proprio dell'errore (messaggio, pila, causa e gli altri) contiene il testo. */
function expectNoTrace(error: unknown, text: string): void {
  for (const name of Object.getOwnPropertyNames(error)) {
    expect(String((error as Record<string, unknown>)[name]), name).not.toContain(text);
  }
}

describe('billingSyncJob: errori di Stripe ripuliti (correzione 12 della seconda revisione)', () => {
  it('BIL-006: un errore di Stripe esce come errore nuovo con il solo tipo e il codice, senza risposta, intestazioni, id della richiesta né messaggio di Stripe', async () => {
    const original = new Stripe.errors.StripeInvalidRequestError({
      type: 'invalid_request_error',
      code: 'resource_missing',
      message: 'No such customer: cus_SEGRETO123',
      requestId: 'req_SEGRETO456',
      statusCode: 404,
      headers: { 'request-id': 'req_SEGRETO456' },
      request_log_url: 'https://dashboard.stripe.com/test/logs/req_SEGRETO456',
    });
    mocks.runBillingSync.mockRejectedValueOnce(original);
    const error = await rejection();
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBe(original);
    expect((error as Error).message).toBe(
      'billing.sync: errore di Stripe (StripeInvalidRequestError, resource_missing)',
    );
    for (const field of ['raw', 'headers', 'requestId', 'statusCode', 'cause']) {
      expect(Object.hasOwn(error as object, field), field).toBe(false);
    }
    expectNoTrace(error, 'SEGRETO');
  });

  it('BIL-006: senza codice, o con un codice fatto di caratteri fuori elenco, il messaggio porta solo il tipo', async () => {
    mocks.runBillingSync.mockRejectedValueOnce(
      new Stripe.errors.StripeConnectionError({ message: 'Connessione non riuscita verso api.stripe.com.' }),
    );
    expect(((await rejection()) as Error).message).toBe('billing.sync: errore di Stripe (StripeConnectionError)');

    mocks.runBillingSync.mockRejectedValueOnce(
      new Stripe.errors.StripeAPIError({ code: 'codice strano: cus_SEGRETO789', message: 'Errore interno.' }),
    );
    const error = await rejection();
    expect((error as Error).message).toBe('billing.sync: errore di Stripe (StripeAPIError)');
    expectNoTrace(error, 'SEGRETO');
  });

  it('BIL-006: un errore che non è di Stripe esce identico, lo stesso oggetto', async () => {
    const plain = new Error('errore forzato al passo 7');
    const database = Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
    const other = Object.assign(new Error('Voce dell’abbonamento sconosciuta.'), { type: 'UnknownItem' });
    for (const original of [plain, database, other]) {
      mocks.runBillingSync.mockRejectedValueOnce(original);
      expect(await rejection(), original.message).toBe(original);
    }
  });
});
