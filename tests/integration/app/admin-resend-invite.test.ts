import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { type CreateShopInput, createShopWithOwnerInvite } from '@/server/admin/create-shop';
import { resendOwnerInvite } from '@/server/admin/resend-invite';
import { closeDb } from '@/server/db/client';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { nominateAdmin } from '../../fixtures/admin';
import { insertTestInvitation, invitationsOf } from '../../fixtures/admin-panel';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { deleteQueuedEmails, queuedEmails } from '../../fixtures/auth-flows';
import { captureConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { addShopOwner, createTestShop, deleteTestShops, shopAudit } from '../../fixtures/shops';

// Il reinvio dell'invito al titolare dal dettaglio del negozio (07 §Letture e scritture e ADM-010; nota (9) del piano
// di ADM-T01; note del piano di ADM-T03 (11) e della fase test (b) e (c), 17/12/2026): resendOwnerInvite(adminId,
// shopId, meta) di src/server/admin/resend-invite.ts, con meta { ip, userAgent } della richiesta. Se il negozio non ha
// un titolare attivo e ha un invito con ruolo owner (anche già scaduto: è il caso del titolare che non ha aperto il
// link in tempo), in withShop({ shopId, userId: adminId, actor: 'admin' }) crea con insertInvitation un invito nuovo
// allo stesso indirizzo (quello dell'invito owner più recente), che fa scadere il precedente ancora valido e scrive
// member_invited (actor_type 'admin', l'amministratore che reinvia, IP e user agent, after { email, role: 'owner',
// replaced }); dopo il commit l'email invitation, con { shopName, roleLabel: 'Titolare' } nei dati e il link nuovo solo
// nei segreti cifrati. Esiti: { ok: true, emailQueued } oppure { ok: false, code } con OWNER_ACTIVE (il negozio ha un
// titolare attivo), NO_OWNER_INVITE (nessun invito owner) e SHOP_NOT_FOUND, senza inviti né email. Se l'email non si
// accoda l'invito resta ed emailQueued è false. I negozi nascono con createShopWithOwnerInvite (ADM-T01), che accoda
// già la prima email d'invito. In fase test il modulo src/server/admin/resend-invite.ts non esiste: il file fallisce al
// caricamento.

const owner = () => rolePool('owner');
const users: TestUser[] = [];
const shopIds: string[] = [];
const ownerEmails: string[] = [];

const META = {
  ip: '198.51.100.42',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
};
const RESEND_META = {
  ip: '203.0.113.9',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
};
const INVITATION_SECONDS = 7 * 86_400;
const EXPIRY_TOLERANCE_SECONDS = 60;
const LINK = /^http:\/\/app\.localhost:3000\/invito\/([A-Za-z0-9_-]{43})$/;

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await deleteTestShops(owner(), shopIds);
  await deleteQueuedEmails(ownerEmails);
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newAdmin(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  users.push(user);
  await nominateAdmin(owner(), user.id);
  return user;
}

/** Un negozio creato dal pannello con l'invito del titolare (e la prima email d'invito). */
async function invitedShop(admin: TestUser, label: string): Promise<{ shopId: string; input: CreateShopInput }> {
  const suffix = randomBytes(4).toString('hex');
  const input: CreateShopInput = {
    name: `Bottega ${label}`,
    subdomain: `adm-t03-${label}-${suffix}`,
    ownerEmail: `titolare-${label}-${suffix}@prove.invalid`,
    legalName: null,
    vatNumber: null,
    taxCode: null,
    sdiCode: null,
    pec: null,
    address: null,
    isTest: false,
  };
  ownerEmails.push(input.ownerEmail);
  const created = await createShopWithOwnerInvite(admin.id, input, META);
  if (!created.ok) throw new Error('Il negozio di prova non è stato creato.');
  shopIds.push(created.shopId);
  return { shopId: created.shopId, input };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('resendOwnerInvite (ADM-010)', () => {
  it('ADM-010 ADM-003: senza titolare attivo il reinvio crea un invito nuovo allo stesso indirizzo, fa scadere il precedente, scrive member_invited con actor_type admin e l’amministratore che reinvia, e accoda l’email invitation con il link nuovo', async () => {
    const creator = await newAdmin('reinvio-crea');
    const admin = await newAdmin('reinvio');
    const { shopId, input } = await invitedShop(creator, 'reinvio');
    const [first] = await invitationsOf(owner(), shopId);

    expect(await resendOwnerInvite(admin.id, shopId, RESEND_META)).toEqual({ ok: true, emailQueued: true });
    const invitations = await invitationsOf(owner(), shopId);
    expect(invitations).toHaveLength(2);
    expect(invitations[0]!.id).toBe(first!.id);
    expect(invitations[0]!.expires_in, 'il link precedente è scaduto').toBeLessThanOrEqual(0);
    const fresh = invitations[1]!;
    expect(fresh).toMatchObject({ email: input.ownerEmail, role: 'owner', invited_by: admin.id, accepted_at: null });
    expect(fresh.token_hash).not.toBe(first!.token_hash);
    expect(fresh.expires_in).toBeGreaterThan(INVITATION_SECONDS - EXPIRY_TOLERANCE_SECONDS);
    expect(fresh.expires_in).toBeLessThanOrEqual(INVITATION_SECONDS);

    const invited = await shopAudit(owner(), shopId, ['member_invited']);
    expect(invited).toHaveLength(2);
    expect(invited[1]).toEqual({
      action: 'member_invited',
      actor_type: 'admin',
      actor_user_id: admin.id,
      object_type: 'invitation',
      object_id: fresh.id,
      before: null,
      after: { email: input.ownerEmail, role: 'owner', replaced: 1 },
      ip: RESEND_META.ip,
      user_agent: RESEND_META.userAgent,
    });

    const emails = await queuedEmails(input.ownerEmail, 'invitation');
    expect(emails, 'la prima email della creazione e quella del reinvio').toHaveLength(2);
    const resent = emails[1]!;
    expect(resent.data).toEqual({ shopName: input.name, roleLabel: 'Titolare' });
    expect(resent.secrets).toEqual({ link: expect.stringMatching(LINK) });
    const token = LINK.exec(resent.secrets!.link as string)![1]!;
    expect(sha256(token)).toBe(fresh.token_hash);
    expect(JSON.stringify(invited), 'il token non è nel registro').not.toContain(token);
  });

  it('ADM-010: con l’invito owner già scaduto il reinvio crea comunque un invito nuovo (replaced 0)', async () => {
    const admin = await newAdmin('reinvio-scad');
    const { shopId, input } = await invitedShop(admin, 'scaduto');
    await owner().query(
      "UPDATE public.invitations SET expires_at = now() - interval '1 day' WHERE shop_id = $1::uuid",
      [shopId],
    );

    expect(await resendOwnerInvite(admin.id, shopId, RESEND_META)).toEqual({ ok: true, emailQueued: true });
    const invitations = await invitationsOf(owner(), shopId);
    expect(invitations).toHaveLength(2);
    expect(invitations[1]).toMatchObject({ email: input.ownerEmail, role: 'owner' });
    expect(invitations[1]!.expires_in).toBeGreaterThan(INVITATION_SECONDS - EXPIRY_TOLERANCE_SECONDS);
    expect((await shopAudit(owner(), shopId, ['member_invited']))[1]).toMatchObject({
      actor_type: 'admin',
      after: { email: input.ownerEmail, role: 'owner', replaced: 0 },
    });
    expect(await queuedEmails(input.ownerEmail, 'invitation')).toHaveLength(2);
  });

  it('ADM-010: con un titolare attivo → OWNER_ACTIVE, senza inviti nuovi né email', async () => {
    const admin = await newAdmin('reinvio-tit');
    const { shopId, input } = await invitedShop(admin, 'titolare');
    const titolare = await createTestUser(owner(), 'reinvio-titolare');
    users.push(titolare);
    await addShopOwner(owner(), shopId, titolare.id);

    expect(await resendOwnerInvite(admin.id, shopId, RESEND_META)).toEqual({ ok: false, code: 'OWNER_ACTIVE' });
    expect(await invitationsOf(owner(), shopId)).toHaveLength(1);
    expect(await shopAudit(owner(), shopId, ['member_invited'])).toHaveLength(1);
    expect(await queuedEmails(input.ownerEmail, 'invitation')).toHaveLength(1);
  });

  it('ADM-010: un negozio senza inviti owner (nessun invito, o solo un invito manager) → NO_OWNER_INVITE; un negozio sconosciuto → SHOP_NOT_FOUND', async () => {
    const admin = await newAdmin('reinvio-no');
    const plain = await createTestShop(owner(), 'adm3i-vuoto');
    shopIds.push(plain.id);
    expect(await resendOwnerInvite(admin.id, plain.id, RESEND_META)).toEqual({ ok: false, code: 'NO_OWNER_INVITE' });
    expect(await invitationsOf(owner(), plain.id)).toEqual([]);

    const managerOnly = await createTestShop(owner(), 'adm3i-gest');
    shopIds.push(managerOnly.id);
    const managerEmail = `gestore-${randomBytes(4).toString('hex')}@prove.invalid`;
    ownerEmails.push(managerEmail);
    await insertTestInvitation(owner(), managerOnly.id, { email: managerEmail, role: 'manager', invitedBy: admin.id });
    expect(await resendOwnerInvite(admin.id, managerOnly.id, RESEND_META)).toEqual({
      ok: false,
      code: 'NO_OWNER_INVITE',
    });
    expect(await invitationsOf(owner(), managerOnly.id)).toHaveLength(1);
    expect(await queuedEmails(managerEmail)).toEqual([]);
    expect(await shopAudit(owner(), managerOnly.id, ['member_invited'])).toEqual([]);

    expect(await resendOwnerInvite(admin.id, randomUUID(), RESEND_META)).toEqual({
      ok: false,
      code: 'SHOP_NOT_FOUND',
    });
  });

  it('ADM-010 00§4.2: se l’email non si accoda l’invito nuovo resta, emailQueued è false e il log non ha l’indirizzo', async () => {
    const admin = await newAdmin('reinvio-coda');
    const { shopId, input } = await invitedShop(admin, 'coda');
    vi.spyOn(await getAppBoss(), 'send').mockRejectedValueOnce(
      new Error(`coda dei lavori non raggiungibile (destinatario ${input.ownerEmail})`),
    );

    const { result, logged } = await captureConsole(() => resendOwnerInvite(admin.id, shopId, RESEND_META));
    expect(result).toEqual({ ok: true, emailQueued: false });
    vi.restoreAllMocks();
    expect(await invitationsOf(owner(), shopId)).toHaveLength(2);
    expect(await shopAudit(owner(), shopId, ['member_invited'])).toHaveLength(2);
    expect(await queuedEmails(input.ownerEmail, 'invitation'), 'solo la prima email').toHaveLength(1);
    expect(logged.all.join('\n').toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(input.ownerEmail);
  });
});
