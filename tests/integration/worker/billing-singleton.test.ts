import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppBoss } from '@/server/jobs/boss';
import { BILLING_SYNC_QUEUE, enqueueBillingSync } from '@/server/billing/sync-queue';
import { QUEUES } from '@/server/jobs/queues';
import { closeRolePools, testDatabaseUrl } from '../../fixtures/db';

// La politica singleton di billing.sync alla prova (05 §Lavoro `billing.sync`, riga 120; BIL-006; esito [VERIFICA] 6 e
// decisione 5 del piano di BIL-T05; docs/verifiche-anticipate/bil-t05.md, punto 4). Con pg-boss 12.38.2 vera, su una
// coda di prova creata con le stesse opzioni di billing.sync dell'elenco di ensureQueues: due send() con la stessa
// singletonKey danno due id (nessun invio scartato); fetch() ne prende uno solo; il secondo diventa prelevabile solo
// dopo il completamento del primo; un'altra chiave non aspetta. La coda di prova, e non billing.sync, perché sul database
// condiviso fetch() prenderebbe i lavori billing.sync accodati dai test del webhook (int-app). Questa prova riguarda il
// comportamento della libreria con le opzioni del progetto: può passare già prima del codice del compito.
// Correzioni 4 e 5 della revisione di BIL-T05 (05 passi 6 e 8): enqueueBillingSync invia con retryLimit 0 per lavoro, che
// prevale sul predefinito della coda (2 ripetizioni subito), e con startAfterSeconds rimanda l'inizio del lavoro. Qui
// sulla coda vera billing.sync, che esiste già con le opzioni di ensureQueues: si legge il lavoro per id e lo si
// cancella subito, senza fetch().

const QUEUE = `test.bilt05-singleton.${randomUUID()}`;
let boss: PgBoss;

beforeAll(async () => {
  boss = createAppBoss(testDatabaseUrl('jobs'));
  boss.on('error', () => undefined);
  await boss.start();
  const options = QUEUES.find((queue) => queue.name === 'billing.sync');
  expect(options?.policy).toBe('singleton');
  await boss.createQueue(QUEUE, { policy: options!.policy });
});

afterAll(async () => {
  await boss.deleteQueue(QUEUE).catch(() => undefined);
  await boss.stop({ graceful: false });
  await closeRolePools();
});

describe('coda singleton di billing.sync (BIL-006)', () => {
  it('BIL-006: due invii con la stessa singletonKey danno due id; fetch ne prende uno solo; il secondo si preleva solo dopo il completamento del primo; un’altra chiave non aspetta', async () => {
    const first = await boss.send(QUEUE, { customerId: 'cus_a' }, { singletonKey: 'cus_a' });
    const second = await boss.send(QUEUE, { customerId: 'cus_a', force: true }, { singletonKey: 'cus_a' });
    expect(first).toEqual(expect.any(String));
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(first);

    const taken = await boss.fetch(QUEUE);
    expect(taken).toHaveLength(1);
    const active = taken[0]!;
    // Con il lavoro di cus_a attivo, il secondo resta in coda.
    expect(await boss.fetch(QUEUE)).toEqual([]);

    const other = await boss.send(QUEUE, { customerId: 'cus_b' }, { singletonKey: 'cus_b' });
    const otherTaken = await boss.fetch(QUEUE);
    expect(otherTaken.map((job) => job.id)).toEqual([other]);

    await boss.complete(QUEUE, active.id);
    const next = await boss.fetch(QUEUE);
    expect(next.map((job) => job.id)).toEqual([active.id === first ? second : first]);
    expect(next[0]?.data).toEqual(active.id === first ? { customerId: 'cus_a', force: true } : { customerId: 'cus_a' });
  });

  it('BIL-006: un lavoro accodato con enqueueBillingSync sulla coda vera ha retry_limit 0 (la coda ha il predefinito 2); con startAfterSeconds parte dopo, con i dati del nuovo tentativo di annullamento', async () => {
    const key = `cus_bilt05_retry_${randomUUID()}`;
    const plain = await enqueueBillingSync(boss, key);
    const delayed = await enqueueBillingSync(boss, key, { force: true, cancelAttempt: 2, startAfterSeconds: 900 });
    try {
      const plainJob = await boss.getJobById<object>(BILLING_SYNC_QUEUE, plain!);
      expect(plainJob).toMatchObject({ data: { customerId: key }, singletonKey: key, retryLimit: 0 });
      const delayedJob = await boss.getJobById<object>(BILLING_SYNC_QUEUE, delayed!);
      expect(delayedJob).toMatchObject({
        data: { customerId: key, force: true, cancelAttempt: 2 },
        singletonKey: key,
        retryLimit: 0,
      });
      const wait = delayedJob!.startAfter.getTime() - Date.now();
      expect(wait).toBeGreaterThan(800 * 1000);
      expect(wait).toBeLessThanOrEqual(900 * 1000);
    } finally {
      await boss.deleteJob(
        BILLING_SYNC_QUEUE,
        [plain, delayed].filter((id): id is string => id !== null),
      );
    }
  });
});
