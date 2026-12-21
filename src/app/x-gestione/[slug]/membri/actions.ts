'use server';
// Le azioni server della pagina dei membri (03 ACC-010 e ACC-011; ACC-T05, note (8)(b)-(e) del piano), legate allo
// slug con bind dalla pagina e usate con useActionState. Ciascuna chiama per prima requireShopAccess con
// members.manage (lo slug arriva dal client: il controllo rilegge tutto e ogni scrittura passa dal contesto
// restituito, sotto RLS), poi legge l'input, poi il servizio di src/server/auth/members.ts. Dopo il commit: un rifiuto
// d'accesso del servizio (chi agisce declassato o disattivato nel frattempo) scrive la riga access_denied e passa da
// throwDenial (forbidden()); gli esiti attesi tornano con il messaggio; un successo sulla propria membership rimanda a
// /n (disattivazione) o a /n/<slug> (cambio di ruolo); ogni altro successo rende di nuovo la pagina con refresh().
import { refresh } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { recordAccessDenied, requireShopAccess, type ShopAccessCtx, throwDenial } from '@/server/auth/access';
import {
  deactivateMembership,
  type MemberActionState,
  type MemberChangeResult,
  memberActionMeta,
  memberFailure,
  parseMemberInput,
  updateMemberRole,
} from '@/server/auth/members';

/** L'esito del servizio tradotto per la pagina (nota (8)(d) del piano). */
async function finish(
  ctx: ShopAccessCtx,
  requestHeaders: Headers,
  result: MemberChangeResult,
  selfTarget: string,
): Promise<MemberActionState> {
  if (!result.ok && result.code === 'access_denied') {
    await recordAccessDenied(ctx, requestHeaders, {
      objectType: 'permission',
      objectId: 'members.manage',
      role: result.role,
    });
    throwDenial('access_denied', ctx.shop.subdomain);
  }
  if (!result.ok) return result;
  if (result.self) redirect(selfTarget);
  refresh();
  return { ok: true };
}

/** Il cambio di ruolo di un membro (modulo con membershipId e role). */
export async function changeMemberRole(
  slug: string,
  _state: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const ctx = await requireShopAccess(slug, { action: 'members.manage' });
  const input = parseMemberInput(formData);
  if (!input.ok) return input;
  if (input.role === null) return memberFailure('INVALID_INPUT');
  const requestHeaders = await headers();
  const result = await updateMemberRole(
    ctx,
    { membershipId: input.membershipId, role: input.role },
    memberActionMeta(requestHeaders),
  );
  return finish(ctx, requestHeaders, result, `/n/${ctx.shop.subdomain}`);
}

/** La disattivazione di un membro (modulo con membershipId). */
export async function deactivateMember(
  slug: string,
  _state: MemberActionState,
  formData: FormData,
): Promise<MemberActionState> {
  const ctx = await requireShopAccess(slug, { action: 'members.manage' });
  const input = parseMemberInput(formData);
  if (!input.ok) return input;
  const requestHeaders = await headers();
  const result = await deactivateMembership(
    ctx,
    { membershipId: input.membershipId },
    memberActionMeta(requestHeaders),
  );
  return finish(ctx, requestHeaders, result, '/n');
}
