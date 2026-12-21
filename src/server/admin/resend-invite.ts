// Il reinvio dell'invito al titolare dal dettaglio di un negozio nel pannello (07 §Letture e scritture e ADM-010; nota
// (9) del piano di ADM-T01; ADM-T03, note (11) del piano e (b), (c) della fase test, 17/12/2026). In withShop({ shopId,
// userId: adminId, actor: 'admin' }): il negozio (SHOP_NOT_FOUND), nessun titolare attivo (OWNER_ACTIVE) e un invito con
// ruolo owner, anche scaduto (NO_OWNER_INVITE); poi un invito nuovo allo stesso indirizzo dell'invito owner più recente
// con insertInvitation (comune con la creazione del negozio e con invites/create), che fa scadere quello ancora valido
// e scrive member_invited con IP e user agent. Dopo il commit l'email invitation, con il link solo nei segreti cifrati,
// come createShopWithOwnerInvite: un'email non accodata lascia l'invito (emailQueued false) e va nel log senza
// l'indirizzo (00 §4.2).
import { withoutAddress } from '@/lib/errors';
import { loginHosts } from '@/server/auth/host-endpoints';
import { insertInvitation, invitationTokenHash, newInvitationToken } from '@/server/auth/invites';
import { ROLE_LABELS } from '@/server/auth/permissions';
import { adminShopRowTx, isLowercaseUuid, ownerInviteStateTx } from '@/server/db/admin-writes';
import { withShop } from '@/server/db/context';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';

export type ResendInviteCode = 'SHOP_NOT_FOUND' | 'OWNER_ACTIVE' | 'NO_OWNER_INVITE';

export type ResendInviteResult = { ok: true; emailQueued: boolean } | { ok: false; code: ResendInviteCode };

type Invited = { ok: true; shopName: string; email: string } | { ok: false; code: ResendInviteCode };

/** Un invito nuovo al titolare che non l'ha ancora accettato, e la sua email. */
export async function resendOwnerInvite(
  adminId: string,
  shopId: string,
  meta: { ip: string | null; userAgent: string | null },
): Promise<ResendInviteResult> {
  if (!isLowercaseUuid(shopId)) return { ok: false, code: 'SHOP_NOT_FOUND' };
  const token = newInvitationToken();
  const invited = await withShop({ shopId, userId: adminId, actor: 'admin' }, async (tx): Promise<Invited> => {
    const shop = await adminShopRowTx(tx, shopId);
    if (shop === null) return { ok: false, code: 'SHOP_NOT_FOUND' };
    const owners = await ownerInviteStateTx(tx, shopId);
    if (owners.activeOwners > 0) return { ok: false, code: 'OWNER_ACTIVE' };
    const email = owners.lastOwnerInviteEmail;
    if (email === null) return { ok: false, code: 'NO_OWNER_INVITE' };
    await insertInvitation(
      tx,
      { shopId, email, role: 'owner', tokenHash: invitationTokenHash(token), invitedBy: adminId, actorType: 'admin' },
      meta,
    );
    return { ok: true, shopName: shop.name, email };
  });
  if (!invited.ok) return invited;

  const hosts = loginHosts(process.env.PUBLIC_BASE_DOMAIN ?? 'localhost');
  try {
    await enqueueEmail(await getAppBoss(), {
      to: invited.email,
      template: 'invitation',
      data: { shopName: invited.shopName, roleLabel: ROLE_LABELS.owner },
      secrets: { link: `${hosts.protocol}://${hosts.app}/invito/${token}` },
    });
  } catch (error) {
    console.error(
      `Invito del titolare reinviato, ma l'email non è stata accodata (${withoutAddress(error, invited.email)}).`,
    );
    return { ok: true, emailQueued: false };
  }
  return { ok: true, emailQueued: true };
}
