// La pagina dei membri del negozio, /n/<slug>/membri (03 ACC-010 e ACC-011; ACC-T05, nota (8)(a) del piano): titolare
// e responsabile (members.view) vedono l'elenco; i comandi di cambio di ruolo e di disattivazione compaiono solo con
// members.manage e solo sui membri attivi. Le azioni si legano qui allo slug con bind. Il modulo di invito arriva in
// ACC-T06.
import { requireShopAccess } from '@/server/auth/access';
import { membersPageState } from '@/server/auth/members';
import { ROLE_LABELS, SHOP_ROLES, isShopRole } from '@/server/auth/permissions';
import { changeMemberRole, deactivateMember } from './actions';
import { MembersList, type MemberItem } from './members-list';

export default async function MembersPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { action: 'members.view' });
  const state = await membersPageState(ctx);
  const members: MemberItem[] = state.members.map((member) => ({
    membershipId: member.membershipId,
    name: member.name,
    email: member.email,
    role: member.role,
    roleLabel: isShopRole(member.role) ? ROLE_LABELS[member.role] : 'Operatore',
    active: member.active,
  }));
  return (
    <main>
      <h1>Membri</h1>
      <MembersList
        members={members}
        canManage={state.canManage}
        roles={SHOP_ROLES.map((role) => ({ value: role, label: ROLE_LABELS[role] }))}
        changeRole={changeMemberRole.bind(null, ctx.shop.subdomain)}
        deactivate={deactivateMember.bind(null, ctx.shop.subdomain)}
      />
    </main>
  );
}
