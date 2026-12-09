import { describe, expect, it, vi } from 'vitest';
import { enqueueBillingSync } from '@/server/billing/sync-queue';
import { QUEUES } from '@/server/jobs/queues';

// Accodamento di billing.sync (05 §Endpoint e §Lavoro `billing.sync`, BIL-006; BIL-T02, nota del piano
// «Accodamento»): enqueueBillingSync(boss, customerId) invia { customerId } alla coda billing.sync con
// singletonKey = customerId, così pg-boss tiene attiva una sola sincronizzazione per cliente (politica singleton della
// coda) senza scartare gli invii; restituisce l'id del lavoro, o null se pg-boss non l'ha creato (il webhook allora
// risponde 500). BIL-T05 lo estende con `force` (nota «Codice» del piano di BIL-T05): enqueueBillingSync(boss, customerId,
// { force: true }) invia { customerId, force: true }, con la stessa singletonKey (05 passo 0: un lavoro forzato ricalcola
// lo stato dalla sola rilettura di Stripe anche senza eventi); senza l'opzione, o con force falso, i dati restano
// { customerId }. Mai upsert(), singletonSeconds o un id fisso (esito [VERIFICA] 6).
// Correzioni 4 e 5 della revisione di BIL-T05 (05 passi 6 e 8): ogni invio porta retryLimit 0, per lavoro (la coda
// esiste già sui server con il predefinito di pg-boss, 2 ripetizioni subito), così i nuovi tentativi li fa solo
// billing.events.retry; il nuovo tentativo di annullamento di un negozio closed si accoda con
// { force: true, cancelAttempt, startAfterSeconds }: cancelAttempt va nei dati, startAfter (secondi) nelle opzioni.

function fakeBoss(id: string | null = 'id-del-lavoro') {
  return {
    send: vi.fn<(name: string, data: object, options: object) => Promise<string | null>>(async () => id),
  };
}

describe('enqueueBillingSync', () => {
  it('BIL-006: accoda billing.sync con { customerId }, singletonKey uguale al cliente e retryLimit 0, e restituisce l’id del lavoro', async () => {
    const boss = fakeBoss();
    expect(await enqueueBillingSync(boss, 'cus_prova')).toBe('id-del-lavoro');
    expect(boss.send).toHaveBeenCalledExactlyOnceWith(
      'billing.sync',
      { customerId: 'cus_prova' },
      { singletonKey: 'cus_prova', retryLimit: 0 },
    );
  });

  it('BIL-006: se pg-boss non crea il lavoro restituisce null', async () => {
    expect(await enqueueBillingSync(fakeBoss(null), 'cus_prova')).toBeNull();
  });

  it('BIL-006: un errore dell’invio esce dalla funzione', async () => {
    const boss = fakeBoss();
    boss.send.mockRejectedValueOnce(new Error('coda non raggiungibile'));
    await expect(enqueueBillingSync(boss, 'cus_prova')).rejects.toThrow('coda non raggiungibile');
  });

  it('BIL-006: con { force: true } accoda { customerId, force: true } con la stessa singletonKey', async () => {
    const boss = fakeBoss();
    expect(await enqueueBillingSync(boss, 'cus_prova', { force: true })).toBe('id-del-lavoro');
    expect(boss.send).toHaveBeenCalledExactlyOnceWith(
      'billing.sync',
      { customerId: 'cus_prova', force: true },
      { singletonKey: 'cus_prova', retryLimit: 0 },
    );
  });

  it('BIL-006: con { force: false } i dati restano { customerId }', async () => {
    const boss = fakeBoss();
    await enqueueBillingSync(boss, 'cus_prova', { force: false });
    expect(boss.send).toHaveBeenCalledExactlyOnceWith(
      'billing.sync',
      { customerId: 'cus_prova' },
      { singletonKey: 'cus_prova', retryLimit: 0 },
    );
  });

  it('BIL-008: il nuovo tentativo di annullamento accoda { customerId, force: true, cancelAttempt } con startAfter in secondi e retryLimit 0', async () => {
    const boss = fakeBoss();
    await enqueueBillingSync(boss, 'cus_prova', { force: true, cancelAttempt: 2, startAfterSeconds: 900 });
    expect(boss.send).toHaveBeenCalledExactlyOnceWith(
      'billing.sync',
      { customerId: 'cus_prova', force: true, cancelAttempt: 2 },
      { singletonKey: 'cus_prova', retryLimit: 0, startAfter: 900 },
    );
  });

  it('BIL-006: la coda billing.sync è nell’elenco di ensureQueues con la politica singleton', () => {
    expect(QUEUES.find((queue) => queue.name === 'billing.sync')?.policy).toBe('singleton');
  });
});
