import { describe, expect, it, vi } from 'vitest';
import { enqueueBillingSync } from '@/server/billing/sync-queue';
import { QUEUES } from '@/server/jobs/queues';

// Accodamento di billing.sync (05 §Endpoint e §Lavoro `billing.sync`, BIL-006; BIL-T02, nota del piano
// «Accodamento»): enqueueBillingSync(boss, customerId) invia { customerId } alla coda billing.sync con
// singletonKey = customerId, così pg-boss tiene attiva una sola sincronizzazione per cliente (politica singleton della
// coda) senza scartare gli invii; restituisce l'id del lavoro, o null se pg-boss non l'ha creato (il webhook allora
// risponde 500). BIL-T05 e BIL-T06 lo estendono con `force`.

function fakeBoss(id: string | null = 'id-del-lavoro') {
  return {
    send: vi.fn<(name: string, data: object, options: object) => Promise<string | null>>(async () => id),
  };
}

describe('enqueueBillingSync', () => {
  it('BIL-006: accoda billing.sync con { customerId } e singletonKey uguale al cliente, e restituisce l’id del lavoro', async () => {
    const boss = fakeBoss();
    expect(await enqueueBillingSync(boss, 'cus_prova')).toBe('id-del-lavoro');
    expect(boss.send).toHaveBeenCalledExactlyOnceWith(
      'billing.sync',
      { customerId: 'cus_prova' },
      { singletonKey: 'cus_prova' },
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

  it('BIL-006: la coda billing.sync è nell’elenco di ensureQueues con la politica singleton', () => {
    expect(QUEUES.find((queue) => queue.name === 'billing.sync')?.policy).toBe('singleton');
  });
});
