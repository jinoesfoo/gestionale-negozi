import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { auditRedactIpsJob } from '@/server/jobs/audit-redact-ips';
import { captureConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { createTestShop, deleteTestShops, type TestShop } from '../../fixtures/shops';

// Il lavoro `audit.redactIps` (08 OPS-023; note del piano di OPS-T08, decisione 8; contratto della fase test):
// auditRedactIpsJob() di src/server/jobs/audit-redact-ips.ts chiama audit_redact_old_ips(90) con il pool del processo
// (app_worker, DATABASE_URL del worker) e restituisce { redacted }, il numero di righe aggiornate; nel log scrive solo
// quel numero, mai indirizzi o browser. La funzione mette a NULL l'ip delle righe di audit_log (di negozio e di
// piattaforma) con created_at più vecchio di 90 giorni rispetto a now() del database, e non tocca user_agent né le righe
// più recenti. Le righe si scrivono con il proprietario e created_at retrodatato di 91 e di 89 giorni (00 §5). Il
// lavoro è globale: tocca anche le righe vecchie degli altri file e dello sviluppo, quindi il numero si controlla come
// «almeno uno» e le righe per id. Gli indirizzi sono della rete di documentazione (RFC 5737). Il modulo e la funzione
// nascono in fase codice: finché mancano, le prove falliscono.

const owner = () => rolePool('owner');
const RUN = randomBytes(4).toString('hex');
const ACTION = `prova_ops_t08_ip_${RUN}`;
const ACTOR = `prova-ops-t08-ip-${RUN}`;
const shops: TestShop[] = [];

interface AuditIpRow {
  id: string;
  ip: string | null;
  user_agent: string | null;
}

/** Una riga di audit_log del negozio (o di piattaforma, con shopId null) con ip, browser e created_at retrodatato. */
async function auditRow(shopId: string | null, ip: string, userAgent: string, daysAgo: number): Promise<AuditIpRow> {
  const result = await owner().query<AuditIpRow>(
    `INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, ip, user_agent, created_at)
     VALUES ($1::uuid, 'user', $2, $3, 'prova', $4::inet, $5, now() - make_interval(days => $6::int))
     RETURNING id::text AS id, host(ip) AS ip, user_agent`,
    [shopId, ACTOR, ACTION, ip, userAgent, daysAgo],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Riga di audit_log non inserita.');
  return row;
}

async function auditRowById(id: string): Promise<AuditIpRow | undefined> {
  const result = await owner().query<AuditIpRow>(
    'SELECT id::text AS id, host(ip) AS ip, user_agent FROM public.audit_log WHERE id = $1::uuid',
    [id],
  );
  return result.rows[0];
}

afterAll(async () => {
  try {
    await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND action = $1', [ACTION]);
    await deleteTestShops(
      owner(),
      shops.map((shop) => shop.id),
    );
  } finally {
    await closeDb();
    await closeRolePools();
  }
});

describe('lavoro audit.redactIps (OPS-023)', () => {
  it('OPS-023: dopo il lavoro la riga di 91 giorni (di negozio e di piattaforma) ha l’ip NULL e lo user_agent intatto, quella di 89 giorni ha ancora l’ip; il lavoro restituisce il numero di righe aggiornate (almeno 2) e nel log scrive solo il numero, senza indirizzi né browser', async () => {
    const shop = await createTestShop(owner(), 'ip-vecchi');
    shops.push(shop);
    const old = await auditRow(shop.id, '203.0.113.91', `Browser di prova 91 ${RUN}`, 91);
    const recent = await auditRow(shop.id, '198.51.100.89', `Browser di prova 89 ${RUN}`, 89);
    const platform = await auditRow(null, '192.0.2.91', `Browser di piattaforma 91 ${RUN}`, 91);
    expect(old.ip).toBe('203.0.113.91');

    const { result, logged } = await captureConsole(() => auditRedactIpsJob());

    expect(typeof result.redacted).toBe('number');
    expect(Number.isInteger(result.redacted)).toBe(true);
    expect(result.redacted, 'almeno le due righe di 91 giorni di questo file').toBeGreaterThanOrEqual(2);
    expect(await auditRowById(old.id)).toEqual({ ...old, ip: null });
    expect(await auditRowById(platform.id)).toEqual({ ...platform, ip: null });
    expect(await auditRowById(recent.id), 'la riga di 89 giorni resta com’è').toEqual(recent);

    const text = logged.all.join('\n');
    expect(
      logged.all.some((line) => line.includes(String(result.redacted))),
      'una riga del log con il numero',
    ).toBe(true);
    for (const secret of [
      '203.0.113.91',
      '198.51.100.89',
      '192.0.2.91',
      'Browser di prova',
      'Browser di piattaforma',
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});
