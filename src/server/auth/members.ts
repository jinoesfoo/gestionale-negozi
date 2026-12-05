// La pagina dei membri /n/<slug>/membri e le sue azioni (03 ACC-010 e ACC-011; 02 NEG-007; 08 OPS-020; ACC-T05, nota
// (8) del piano). Le azioni server (src/app/x-gestione/[slug]/membri/actions.ts) chiamano per prima requireShopAccess
// con members.manage, poi parseMemberInput, poi updateMemberRole o deactivateMembership, che lavorano in una sola
// withShop, ogni query sul suo tx, in quest'ordine:
// (i) il blocco dei titolari attivi del negozio, sempre per primo e in ordine di id (la regola di ogni transazione che
//     cambia ruolo o stato di una membership, ACC-T06 compreso);
// (ii) chi agisce deve essere ancora, dopo il blocco, un membro attivo con members.manage, altrimenti
//     { ok: false, code: 'access_denied', role } senza scritture (role null se la membership non è più attiva): la riga
//     access_denied la scrive l'azione, dopo il commit, prima di forbidden();
// (iii) la membership indicata, bloccata, dello stesso negozio (MEMBER_NOT_FOUND se manca, o se è disattivata e si
//     chiede un cambio di ruolo);
// (iv) una modifica che non cambia nulla riesce senza scritture;
// (v) una modifica che tocca il ruolo di titolare vuole l'accesso forte recente (checkOwnerChange);
// (vi) LAST_OWNER se toglierebbe l'ultimo titolare attivo;
// (vii) l'aggiornamento e la riga di registro nella stessa transazione;
// (viii) da ACC-T06, se la modifica toglie il ruolo di titolare, gli inviti pendenti di quell'utente nel negozio scadono,
//      con la riga invitations_revoked (03 ACC-011).
import { sql } from 'drizzle-orm';
import { audit } from '@/server/audit';
import { isPlatformAdmin } from '@/server/db/auth-counters';
import { withShop } from '@/server/db/context';
import { type AccessAuditMeta, accessAuditMeta, type ShopAccessCtx } from './access';
import { checkOwnerChange } from './factor-rules';
import { can, isShopRole, type ShopRole } from './permissions';

/** I codici degli esiti attesi delle azioni, che la pagina mostra con il loro messaggio. */
export type MemberFailureCode = 'INVALID_INPUT' | 'MEMBER_NOT_FOUND' | 'RECENT_STRONG_AUTH_REQUIRED' | 'LAST_OWNER';

export interface MemberFailure {
  ok: false;
  code: MemberFailureCode;
  message: string;
}

const MESSAGES: Readonly<Record<MemberFailureCode, string>> = {
  INVALID_INPUT: 'Dati non validi: ricarica la pagina e riprova.',
  MEMBER_NOT_FOUND: 'Membro non trovato: ricarica la pagina.',
  RECENT_STRONG_AUTH_REQUIRED: "Per cambiare un titolare esci e rientra con la passkey o con l'app di autenticazione.",
  LAST_OWNER: 'Il negozio deve avere almeno un titolare attivo: nomina prima un altro titolare.',
};

/** L'esito atteso con il suo messaggio italiano. */
export function memberFailure(code: MemberFailureCode): MemberFailure {
  return { ok: false, code, message: MESSAGES[code] };
}

/** Lo stato di useActionState delle due azioni: nessun esito, un successo o un esito atteso con il messaggio. */
export type MemberActionState = null | { ok: true } | MemberFailure;

// --- Input del client ---

/** Un UUID in minuscolo, come gli id letti dal database. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type MemberInput = { ok: true; membershipId: string; role: ShopRole | null } | MemberFailure;

/**
 * L'input di changeMemberRole e deactivateMember: React decodifica gli argomenti di un'azione da ciò che manda il
 * client, quindi l'argomento deve essere davvero un FormData; membershipId è un UUID in minuscolo, role, se c'è, una
 * stringa fra owner, manager e accountant (assente → null). Gli altri campi si ignorano.
 */
export function parseMemberInput(formData: unknown): MemberInput {
  if (!(formData instanceof FormData)) return memberFailure('INVALID_INPUT');
  const membershipId = formData.get('membershipId');
  if (typeof membershipId !== 'string' || !UUID.test(membershipId)) return memberFailure('INVALID_INPUT');
  const role = formData.get('role');
  if (role === null) return { ok: true, membershipId, role: null };
  if (!isShopRole(role)) return memberFailure('INVALID_INPUT');
  return { ok: true, membershipId, role };
}

/** IP, user-agent e i due sec-fetch-* della richiesta dell'azione, per le righe di registro. */
export type MemberActionMeta = AccessAuditMeta;

/** I dati della richiesta per le righe di registro delle azioni (un file di src/app/ non importa auth-counters.ts). */
export function memberActionMeta(headers: Headers): MemberActionMeta {
  return accessAuditMeta(headers);
}

// --- Pagina ---

export type MemberRow = {
  membershipId: string;
  name: string;
  email: string;
  /** Il ruolo com'è scritto (anche operator, inserito direttamente). */
  role: string;
  active: boolean;
};

export interface MembersPageState {
  members: MemberRow[];
  /** members.manage: i comandi di cambio di ruolo e di disattivazione. */
  canManage: boolean;
}

/** L'elenco dei membri del negozio, prima gli attivi e poi per nome ed email, in una withShop in sola lettura. */
export async function membersPageState(ctx: ShopAccessCtx): Promise<MembersPageState> {
  const members = await withShop({ ...ctx, readOnly: true }, async (tx) => {
    const result = await tx.execute<MemberRow>(
      sql`SELECT m.id::text AS "membershipId", u."name" AS "name", u."email" AS "email", m.role AS "role",
                 m.active AS "active"
            FROM public.memberships AS m
            JOIN public."user" AS u ON u."id" = m.user_id
           WHERE m.shop_id = ${ctx.shopId}::uuid
           ORDER BY m.active DESC, u."name", u."email", m.id`,
    );
    return result.rows;
  });
  return { members, canManage: can(ctx.role, 'members.manage') };
}

// --- Modifiche ---

export type MemberChangeResult =
  { ok: true; self: boolean } | { ok: false; code: 'access_denied'; role: string | null } | MemberFailure;

type MemberChange =
  { kind: 'role'; membershipId: string; role: ShopRole } | { kind: 'deactivate'; membershipId: string };

type LockedMembership = {
  id: string;
  user_id: string;
  role: string;
  active: boolean;
};

async function changeMembership(
  ctx: ShopAccessCtx,
  change: MemberChange,
  meta: MemberActionMeta,
): Promise<MemberChangeResult> {
  const admin = await isPlatformAdmin(ctx.userId);
  return withShop(ctx, async (tx): Promise<MemberChangeResult> => {
    // (i) I titolari attivi, bloccati per primi e in ordine di id.
    const owners = await tx.execute<{ id: string }>(
      sql`SELECT id::text AS id, user_id FROM public.memberships
           WHERE shop_id = ${ctx.shopId}::uuid AND role = 'owner' AND active
           ORDER BY id FOR UPDATE`,
    );
    // (ii) Chi agisce, letto dopo il blocco.
    const actor = await tx.execute<{ role: string; active: boolean }>(
      sql`SELECT role, active FROM public.memberships
           WHERE shop_id = ${ctx.shopId}::uuid AND user_id = ${ctx.userId}`,
    );
    const actorRow = actor.rows[0];
    const actorRole = actorRow?.active === true ? actorRow.role : null;
    if (actorRole === null || !isShopRole(actorRole) || !can(actorRole, 'members.manage')) {
      return { ok: false, code: 'access_denied', role: actorRole };
    }
    // (iii) La membership indicata, dello stesso negozio.
    const targets = await tx.execute<LockedMembership>(
      sql`SELECT id::text AS id, user_id, role, active FROM public.memberships
           WHERE id = ${change.membershipId}::uuid AND shop_id = ${ctx.shopId}::uuid
           FOR UPDATE`,
    );
    const target = targets.rows[0];
    if (target === undefined || (change.kind === 'role' && !target.active)) return memberFailure('MEMBER_NOT_FOUND');
    const self = target.user_id === ctx.userId;
    // (iv) Nessun cambiamento.
    if (change.kind === 'role' ? target.role === change.role : !target.active) return { ok: true, self };
    // (v) Il ruolo di titolare.
    const removesOwner = target.role === 'owner' && (change.kind === 'deactivate' || change.role !== 'owner');
    const touchesOwner = removesOwner || (change.kind === 'role' && change.role === 'owner');
    if (touchesOwner && !checkOwnerChange({ session: ctx.session, isPlatformAdmin: admin, now: new Date() }).allowed) {
      return memberFailure('RECENT_STRONG_AUTH_REQUIRED');
    }
    // (vi) L'ultimo titolare attivo.
    if (removesOwner && !owners.rows.some((row) => row.id !== target.id)) return memberFailure('LAST_OWNER');
    // (vii) La modifica e la sua riga di registro.
    const where = sql`id = ${target.id}::uuid AND shop_id = ${ctx.shopId}::uuid`;
    if (change.kind === 'role') {
      await tx.execute(sql`UPDATE public.memberships SET role = ${change.role} WHERE ${where}`);
      await audit(tx, {
        actorType: 'user',
        action: 'member_role_changed',
        objectType: 'membership',
        objectId: target.id,
        before: { role: target.role },
        after: { role: change.role },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    } else {
      await tx.execute(sql`UPDATE public.memberships SET active = false WHERE ${where}`);
      await audit(tx, {
        actorType: 'user',
        action: 'member_deactivated',
        objectType: 'membership',
        objectId: target.id,
        before: { active: true },
        after: { active: false },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    }
    // (viii) Chi perde il ruolo di titolare perde anche i suoi inviti pendenti nel negozio, di qualsiasi ruolo (piano di
    // ACC-T06, punto (6) e nota (f) della fase test): scadono adesso, con una riga che ne porta il numero.
    if (removesOwner) {
      const revoked = await tx.execute(
        sql`UPDATE public.invitations SET expires_at = now()
             WHERE shop_id = ${ctx.shopId}::uuid AND invited_by = ${target.user_id}
               AND accepted_at IS NULL AND expires_at > now()`,
      );
      const count = revoked.rowCount ?? 0;
      if (count > 0) {
        await audit(tx, {
          actorType: 'user',
          action: 'invitations_revoked',
          objectType: 'membership',
          objectId: target.id,
          after: { revoked: count },
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
      }
    }
    return { ok: true, self };
  });
}

/** Il cambio di ruolo di un membro attivo del negozio (ACC-010, ACC-011). */
export async function updateMemberRole(
  ctx: ShopAccessCtx,
  input: { membershipId: string; role: ShopRole },
  meta: MemberActionMeta,
): Promise<MemberChangeResult> {
  return changeMembership(ctx, { kind: 'role', membershipId: input.membershipId, role: input.role }, meta);
}

/** La disattivazione di un membro del negozio (ACC-010, ACC-011). */
export async function deactivateMembership(
  ctx: ShopAccessCtx,
  input: { membershipId: string },
  meta: MemberActionMeta,
): Promise<MemberChangeResult> {
  return changeMembership(ctx, { kind: 'deactivate', membershipId: input.membershipId }, meta);
}
