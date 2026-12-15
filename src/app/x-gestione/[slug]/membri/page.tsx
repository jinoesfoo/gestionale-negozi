// La pagina dei membri del negozio, /n/<slug>/membri (03 ACC-010 e ACC-011; ACC-T05, nota (8)(a) del piano): titolare
// e responsabile (members.view) vedono l'elenco; i comandi di cambio di ruolo e di disattivazione compaiono solo con
// members.manage e solo sui membri attivi. Le azioni si legano qui allo slug con bind. Da ACC-T06 (punto (5)(b) del
// piano), solo con members.manage, la sezione «Invita un membro» con il modulo di invite-form.tsx. Da BIL-T07, in cima, il
// banner di fatturazione (05 BIL-010, BIL-011).
import { requireShopAccess } from '@/server/auth/access';
import { membersPageState } from '@/server/auth/members';
import { can, ROLE_LABELS, SHOP_ROLES, isShopRole } from '@/server/auth/permissions';
import { billingNoticeFor } from '@/server/billing/shop-pages';
import { BillingNoticeBanner } from '../billing-notice';
import { changeMemberRole, deactivateMember } from './actions';
import { InviteForm } from './invite-form';
import { MembersList, type MemberItem } from './members-list';

export default async function MembersPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { action: 'members.view' });
  const state = await membersPageState(ctx);
  const notice = await billingNoticeFor(ctx);
  const members: MemberItem[] = state.members.map((member) => ({
    membershipId: member.membershipId,
    name: member.name,
    email: member.email,
    role: member.role,
    roleLabel: isShopRole(member.role) ? ROLE_LABELS[member.role] : 'Operatore',
    active: member.active,
  }));
  const roles = SHOP_ROLES.map((role) => ({ value: role, label: ROLE_LABELS[role] }));
  return (
    <main>
      <BillingNoticeBanner notice={notice} slug={ctx.shop.subdomain} canViewBilling={can(ctx.role, 'billing.view')} />
      <h1>Membri</h1>
      <MembersList
        members={members}
        canManage={state.canManage}
        roles={roles}
        changeRole={changeMemberRole.bind(null, ctx.shop.subdomain)}
        deactivate={deactivateMember.bind(null, ctx.shop.subdomain)}
      />
      {state.canManage ? (
        <section aria-labelledby="invita">
          <h2 id="invita">Invita un membro</h2>
          <InviteForm slug={ctx.shop.subdomain} roles={roles} />
        </section>
      ) : null}
    </main>
  );
}
