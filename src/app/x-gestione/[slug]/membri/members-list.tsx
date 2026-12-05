'use client';
// L'elenco dei membri con i comandi (ACC-T05, nota (8)(a) del piano): un <li> per membro con nome, email, ruolo e
// stato; per chi gestisce, sui membri attivi, la scelta «Nuovo ruolo» con «Cambia ruolo» e il pulsante «Disattiva»,
// senza conferma. Il messaggio di un esito d'errore sta nello stesso <li>, con role="status". I dati arrivano già
// pronti dalla pagina, le azioni già legate allo slug.
import { useActionState, useId, useState } from 'react';
import type { MemberActionState } from '@/server/auth/members';

export interface MemberItem {
  membershipId: string;
  name: string;
  email: string;
  role: string;
  roleLabel: string;
  active: boolean;
}

type BoundAction = (state: MemberActionState, formData: FormData) => Promise<MemberActionState>;

interface MembersListProps {
  members: MemberItem[];
  canManage: boolean;
  roles: { value: string; label: string }[];
  changeRole: BoundAction;
  deactivate: BoundAction;
}

export function MembersList({ members, canManage, roles, changeRole, deactivate }: MembersListProps) {
  return (
    <ul aria-label="Membri del negozio">
      {members.map((member) => (
        <MemberEntry
          key={member.membershipId}
          member={member}
          canManage={canManage}
          roles={roles}
          changeRole={changeRole}
          deactivate={deactivate}
        />
      ))}
    </ul>
  );
}

interface MemberEntryProps extends Omit<MembersListProps, 'members'> {
  member: MemberItem;
}

function MemberEntry({ member, canManage, roles, changeRole, deactivate }: MemberEntryProps) {
  const [roleState, roleAction, rolePending] = useActionState(changeRole, null);
  const [deactivateState, deactivateAction, deactivatePending] = useActionState(deactivate, null);
  const [last, setLast] = useState<'role' | 'deactivate' | null>(null);
  const selectId = useId();
  const state = last === 'role' ? roleState : last === 'deactivate' ? deactivateState : null;
  const message = state !== null && !state.ok ? state.message : null;
  const pending = rolePending || deactivatePending;
  return (
    <li>
      <span>{member.name}</span> · <span>{member.email}</span> · <span>{member.roleLabel}</span> ·{' '}
      <span>{member.active ? 'attivo' : 'disattivato'}</span>
      {canManage && member.active ? (
        <>
          <form action={roleAction} onSubmit={() => setLast('role')}>
            <input type="hidden" name="membershipId" value={member.membershipId} />
            <label htmlFor={selectId}>Nuovo ruolo</label>{' '}
            <select id={selectId} name="role" defaultValue={member.role}>
              {roles.map((role) => (
                <option key={role.value} value={role.value}>
                  {role.label}
                </option>
              ))}
            </select>{' '}
            <button type="submit" disabled={pending}>
              Cambia ruolo
            </button>
          </form>
          <form action={deactivateAction} onSubmit={() => setLast('deactivate')}>
            <input type="hidden" name="membershipId" value={member.membershipId} />
            <button type="submit" disabled={pending}>
              Disattiva
            </button>
          </form>
        </>
      ) : null}
      {message === null ? null : <p role="status">{message}</p>}
    </li>
  );
}
