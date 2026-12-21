// Plugin invites (03 §Plugin `invites`, ACC-020, ACC-021, ACC-022, ACC-010, ACC-011, ACC-002, ACC-003; 08 OPS-048,
// OPS-020; 00 §4.3; ACC-T06, punti (4) e (8) del piano e note (a), (c), (e) della fase test). Due endpoint, solo su app
// (l'elenco per host di sessionPolicy li fa rispondere 404 su admin); registrato dopo pwnedCheck, senza hook.
// - POST /invites/create { slug, email, role }: prima istruzione resolveShopAccess con members.manage (rifiuto tradotto
//   da denialApiError, senza l'opzione dei negozi chiusi); poi il corpo (ruolo, poi email: INVALID_ROLE,
//   INVALID_EMAIL); con il ruolo owner l'accesso forte recente di ACC-011 (checkOwnerChange, isPlatformAdmin letto
//   fuori da ogni transazione). In una withShop: il blocco dei titolari attivi e chi invita riletto dopo il blocco
//   (senza members.manage → 403 ACCESS_DENIED con la riga access_denied, ACC-011); l'email di un membro attivo → 409
//   ALREADY_MEMBER (ACC-022); gli inviti pendenti della stessa email nel negozio scadono (un solo link valido, piano
//   (8)(b)); la riga di invitations con il solo hash del token e la riga member_invited. Dopo il commit l'email
//   `invitation` con il link nei segreti; se non si accoda, 500 INVITE_EMAIL_NOT_QUEUED senza l'errore originale, la
//   causa nel log senza l'indirizzo, e la riga resta (piano (8)(d)).
// - POST /invites/accept { token, name?, password?, terms? }, nell'ordine di 03 r. 171-177: invito non valido → 410
//   INVITATION_INVALID; sessione di un'altra email → 409 WRONG_ACCOUNT; utente esistente senza la sua sessione → 401
//   LOGIN_REQUIRED; titolare senza la versione corrente e tutte le clausole → 400 TERMS_REQUIRED; per l'utente nuovo
//   nome e lunghezza della password; poi la riserva atomica (409 INVITATION_IN_PROGRESS). Dopo la riserva, in un try:
//   la password cifrata (pwnedCheck), l'utente nuovo con l'id salvato per pwnedCheck, l'account credential (se fallisce
//   l'utente si cancella), poi una withShop con il blocco dei titolari attivi (ACC-011), l'invito riletto sotto blocco
//   (410 se intanto è scaduto o accettato), la membership (409 ALREADY_MEMBER, riattivazione, inserimento), per il
//   titolare la riga di terms_acceptances, accepted_at e le righe member_joined e terms_accepted, per l'utente nuovo la
//   riga di piattaforma user_created (OPS-020; ripianificazione (R1) di ACC-T06). Se qualcosa fallisce dopo la
//   riserva, claimed_at torna NULL e l'utente creato da questa richiesta si cancella. L'utente nuovo entra con
//   una sessione password senza «ricordami» (sessionPolicy scrive fromInvite); quello esistente tiene la sua. Se la
//   sessione dell'utente nuovo non nasce, l'invito resta accettato e la risposta rimanda al login.
// access.ts si importa quando serve (import() dentro l'endpoint, chiamato come modulo.nome(…) per la regola (e) di
// tests/architecture/access-boundary.test.ts): importa auth.ts, che importa le opzioni e quindi questo file.
import { createHash, randomBytes } from 'node:crypto';
import type { BetterAuthPlugin, User } from 'better-auth';
import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { platform } from '@/config/platform';
import { checkTermsAcceptance } from '@/config/terms';
import { withoutAddress } from '@/lib/errors';
import { audit } from '@/server/audit';
import { isPlatformAdmin } from '@/server/db/auth-counters';
import { type Tx, withShop } from '@/server/db/context';
import { claimInvitation, type InvitationClaim, lookupInvitation } from '@/server/db/invitations';
import { auditUserTx, validIp } from '@/server/db/platform-audit';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';
import { checkOwnerChange } from './factor-rules';
import { loginHosts } from './host-endpoints';
import { can, isShopRole, ROLE_LABELS, type ShopRole } from './permissions';
import type { PwnedCheckState } from './pwned-check';
import { requestMeta } from './request-meta';

// --- Parti pure ---

/** Il token del link: 32 byte casuali in base64url (43 caratteri). Non si salva mai (00 §4.3). */
export function newInvitationToken(): string {
  return randomBytes(32).toString('base64url');
}

/** L'hash SHA-256 esadecimale del token: l'unica forma che si salva e si cerca. */
export function invitationTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const EMAIL = z.email();

/** L'email senza spazi ai lati e in minuscolo, se è una stringa nel formato di zod; altrimenti null. */
export function normalizeInviteEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return EMAIL.safeParse(email).success ? email : null;
}

export type InviteInputCheck =
  { ok: true; email: string; role: ShopRole } | { ok: false; code: 'INVALID_ROLE' | 'INVALID_EMAIL' };

/** Il corpo di invites/create: prima il ruolo (fra SHOP_ROLES), poi l'email. */
export function checkInviteInput(input: { email: unknown; role: unknown }): InviteInputCheck {
  if (!isShopRole(input.role)) return { ok: false, code: 'INVALID_ROLE' };
  const email = normalizeInviteEmail(input.email);
  if (email === null) return { ok: false, code: 'INVALID_EMAIL' };
  return { ok: true, email, role: input.role };
}

// --- Errori ---

const MESSAGES = {
  INVALID_ROLE: 'Il ruolo scelto non è valido: scegli Titolare, Responsabile o Contabile.',
  INVALID_EMAIL: "L'indirizzo email non è valido: controllalo e riprova.",
  ALREADY_MEMBER: 'Questa persona è già un membro attivo del negozio.',
  INVITE_EMAIL_NOT_QUEUED: "Non siamo riusciti a mandare l'email d'invito: riprova tra poco.",
  INVITATION_INVALID: 'Invito non più valido: è già stato usato, è scaduto oppure è stato annullato.',
  WRONG_ACCOUNT: "Sei entrato con un altro account: esci e riapri il link dell'invito.",
  LOGIN_REQUIRED: "Hai già un account con questa email: entra e poi riapri il link dell'invito.",
  TERMS_REQUIRED: 'Per accettare l’invito da titolare devi accettare le condizioni e ciascuna clausola.',
  INVALID_NAME: 'Scrivi il tuo nome (al massimo 100 caratteri).',
  INVITATION_IN_PROGRESS: "L'invito è già in fase di accettazione: riprova fra qualche minuto.",
  PASSWORD_TOO_SHORT: 'La password è troppo corta.',
  PASSWORD_TOO_LONG: 'La password è troppo lunga.',
} as const;

type InviteErrorCode = keyof typeof MESSAGES;

type ErrorStatus = 'BAD_REQUEST' | 'UNAUTHORIZED' | 'CONFLICT' | 'GONE' | 'INTERNAL_SERVER_ERROR' | 'FORBIDDEN';

function inviteError(status: ErrorStatus, code: InviteErrorCode): APIError {
  return new APIError(status, { code, message: MESSAGES[code] });
}

const invitationInvalid = () => inviteError('GONE', 'INVITATION_INVALID');

/** Il nome dell'utente nuovo: da 1 a 100 caratteri dopo aver tolto gli spazi ai lati. */
const NAME_MAX_LENGTH = 100;

// --- invites/create ---

/**
 * L'esito della transazione di invites/create: access_denied se chi invita, riletto dopo il blocco dei titolari, non ha
 * più members.manage (role null per una membership non più attiva).
 */
type CreateOutcome =
  { ok: true } | { ok: false; code: 'ALREADY_MEMBER' } | { ok: false; code: 'access_denied'; role: string | null };

const DAY_SECONDS = 86_400;

async function createInvitationRow(
  ctx: { shopId: string; userId: string; actor: 'user' },
  invite: { email: string; role: ShopRole; tokenHash: string },
  meta: { ip: string | null; userAgent: string | null },
): Promise<CreateOutcome> {
  return withShop(ctx, async (tx): Promise<CreateOutcome> => {
    // ACC-011: i titolari attivi, bloccati per primi e in ordine di id, come ogni transazione che cambia i membri
    // (members.ts, regola (i)); poi chi invita, riletto dopo il blocco: un titolare declassato o disattivato mentre la
    // richiesta aspettava non scrive l'invito, che la revoca degli inviti (members.ts, regola (viii)) non vedrebbe
    // (revisione di ACC-T06, punto medio 1).
    await tx.execute(
      sql`SELECT id FROM public.memberships
           WHERE shop_id = ${ctx.shopId}::uuid AND role = 'owner' AND active
           ORDER BY id FOR UPDATE`,
    );
    const actor = await tx.execute<{ role: string; active: boolean }>(
      sql`SELECT role, active FROM public.memberships
           WHERE shop_id = ${ctx.shopId}::uuid AND user_id = ${ctx.userId}`,
    );
    const actorRow = actor.rows[0];
    const actorRole = actorRow?.active === true ? actorRow.role : null;
    if (actorRole === null || !isShopRole(actorRole) || !can(actorRole, 'members.manage')) {
      return { ok: false, code: 'access_denied', role: actorRole };
    }
    // ACC-022: l'email di un membro attivo del negozio (anche chi invita).
    const member = await tx.execute(
      sql`SELECT 1 FROM public.memberships AS m
            JOIN public."user" AS u ON u."id" = m.user_id
           WHERE m.shop_id = ${ctx.shopId}::uuid AND m.active AND lower(u."email") = ${invite.email}
           LIMIT 1`,
    );
    if (member.rows.length > 0) return { ok: false, code: 'ALREADY_MEMBER' };
    await insertInvitation(tx, { ...invite, shopId: ctx.shopId, invitedBy: ctx.userId, actorType: ctx.actor }, meta);
    return { ok: true };
  });
}

/** L'invito da scrivere con insertInvitation: solo l'hash del token, mai il token (00 §4.3). */
export interface InvitationInsert {
  shopId: string;
  email: string;
  role: ShopRole;
  tokenHash: string;
  /** L'utente che invita: un membro (invites/create) o l'amministratore che crea il negozio (ADM-T01). */
  invitedBy: string;
  /** L'actor_type della riga member_invited: il ctx.actor della transazione. */
  actorType: 'user' | 'admin';
}

/**
 * La riga di invitations e la riga member_invited, nella transazione di withShop o di withNewShop ricevuta: comune a
 * invites/create e alla creazione del negozio dal pannello (07, nota (9) del piano di ADM-T01). Un solo link valido
 * per email e negozio (piano (8)(b) di ACC-T06): i precedenti non accettati scadono adesso, e after.replaced li conta.
 * Restituisce l'id dell'invito.
 */
export async function insertInvitation(
  tx: Tx,
  invite: InvitationInsert,
  meta: { ip: string | null; userAgent: string | null },
): Promise<string> {
  const replaced = await tx.execute(
    sql`UPDATE public.invitations SET expires_at = now()
         WHERE shop_id = ${invite.shopId}::uuid AND email = ${invite.email}
           AND accepted_at IS NULL AND expires_at > now()`,
  );
  const inserted = await tx.execute<{ id: string }>(
    sql`INSERT INTO public.invitations (shop_id, email, role, token_hash, invited_by, expires_at)
        VALUES (${invite.shopId}::uuid, ${invite.email}, ${invite.role}, ${invite.tokenHash}, ${invite.invitedBy},
                now() + make_interval(secs => ${platform.invitationDays * DAY_SECONDS}::double precision))
        RETURNING id::text AS id`,
  );
  const id = inserted.rows[0]?.id;
  if (id === undefined) throw new Error("L'invito non è stato scritto.");
  await audit(tx, {
    actorType: invite.actorType,
    action: 'member_invited',
    objectType: 'invitation',
    objectId: id,
    after: { email: invite.email, role: invite.role, replaced: replaced.rowCount ?? 0 },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return id;
}

// --- invites/accept ---

/** L'utente che accetta: quello della sessione, oppure uno nuovo con nome e password. */
type Acceptor = { kind: 'existing'; userId: string } | { kind: 'new'; name: string; password: string };

/** Lo stato su ctx.context che invites/accept condivide con l'hook dopo di pwnedCheck. */
type AcceptState = PwnedCheckState;

/**
 * La membership dopo il blocco dei titolari; l'invito riletto sotto blocco; le righe del registro. newUser: l'utente è
 * nato da questa richiesta, e ha anche la riga di piattaforma user_created.
 */
async function joinShop(
  claim: InvitationClaim,
  userId: string,
  newUser: boolean,
  terms: { version: string; clauses: string[] } | null,
  meta: { ip: string | null; userAgent: string | null },
): Promise<void> {
  await withShop({ shopId: claim.shopId, userId, actor: 'user' }, async (tx) => {
    // ACC-011: i titolari attivi, bloccati per primi e in ordine di id.
    await tx.execute(
      sql`SELECT id FROM public.memberships
           WHERE shop_id = ${claim.shopId}::uuid AND role = 'owner' AND active
           ORDER BY id FOR UPDATE`,
    );
    // L'invito riletto sotto blocco: la revoca di ACC-011 o un nuovo invito alla stessa email possono averlo fatto
    // scadere dopo la riserva. La scadenza si confronta con l'ora di questa istruzione, presa dopo il blocco dei
    // titolari, non con now(), l'inizio della transazione: chi lo fa scadere scrive expires_at = now() della sua
    // transazione, che può essere cominciata dopo questa (revisione di ACC-T06, seconda lettura, punto basso).
    const invitation = await tx.execute<{ role: string }>(
      sql`SELECT role FROM public.invitations
           WHERE id = ${claim.invitationId}::uuid AND accepted_at IS NULL AND expires_at > statement_timestamp()
           FOR UPDATE`,
    );
    const role = invitation.rows[0]?.role;
    if (role === undefined || !isShopRole(role)) throw invitationInvalid();
    const existing = await tx.execute<{ id: string; active: boolean }>(
      sql`SELECT id::text AS id, active FROM public.memberships
           WHERE shop_id = ${claim.shopId}::uuid AND user_id = ${userId}
           FOR UPDATE`,
    );
    const current = existing.rows[0];
    if (current?.active === true) throw inviteError('CONFLICT', 'ALREADY_MEMBER');
    let membershipId: string;
    if (current === undefined) {
      const inserted = await tx.execute<{ id: string }>(
        sql`INSERT INTO public.memberships (shop_id, user_id, role, active)
            VALUES (${claim.shopId}::uuid, ${userId}, ${role}, true)
            RETURNING id::text AS id`,
      );
      const id = inserted.rows[0]?.id;
      if (id === undefined) throw new Error('invites/accept: la membership non è stata scritta.');
      membershipId = id;
    } else {
      await tx.execute(
        sql`UPDATE public.memberships SET active = true, role = ${role}
             WHERE id = ${current.id}::uuid AND shop_id = ${claim.shopId}::uuid`,
      );
      membershipId = current.id;
    }
    if (role === 'owner') {
      if (terms === null) throw new Error('invites/accept: mancano le condizioni accettate del titolare.');
      // OPS-048: id e accepted_at dai DEFAULT (lo stesso now() della membership e di accepted_at).
      await tx.execute(
        sql`INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses, ip)
            VALUES (${claim.shopId}::uuid, ${userId}, ${terms.version}, ${JSON.stringify(terms.clauses)}::jsonb,
                    ${meta.ip}::inet)`,
      );
    }
    await tx.execute(
      sql`UPDATE public.invitations SET accepted_at = now()
           WHERE id = ${claim.invitationId}::uuid AND shop_id = ${claim.shopId}::uuid`,
    );
    await audit(tx, {
      actorType: 'user',
      action: 'member_joined',
      objectType: 'membership',
      objectId: membershipId,
      after: { role, reactivated: current !== undefined, invitationId: claim.invitationId },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    if (role === 'owner' && terms !== null) {
      await audit(tx, {
        actorType: 'user',
        action: 'terms_accepted',
        objectType: 'terms',
        objectId: terms.version,
        after: { version: terms.version, clauses: terms.clauses },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    }
    // OPS-020, creazione dell'utente: nella stessa transazione, così un'accettazione non riuscita, che cancella
    // l'utente, non lascia la riga.
    if (newUser) {
      await auditUserTx(tx, {
        userId,
        action: 'user_created',
        objectType: 'user',
        objectId: userId,
        after: { via: 'invite', invitationId: claim.invitationId },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    }
  });
}

/** Dopo un'accettazione non riuscita la riserva si toglie (03 r. 176), solo se l'invito non è stato accettato. */
async function releaseClaim(claim: InvitationClaim): Promise<void> {
  await withShop({ shopId: claim.shopId, userId: null, actor: 'system' }, async (tx) => {
    await tx.execute(
      sql`UPDATE public.invitations SET claimed_at = NULL
           WHERE id = ${claim.invitationId}::uuid AND shop_id = ${claim.shopId}::uuid AND accepted_at IS NULL`,
    );
  });
}

// --- Il plugin ---

/** Gli endpoint invites/*, per il dominio dato (il link dell'email punta a app). */
export function invites(options: { publicBaseDomain?: string } = {}) {
  const hosts = loginHosts(options.publicBaseDomain ?? process.env.PUBLIC_BASE_DOMAIN ?? 'localhost');
  const linkBase = `${hosts.protocol}://${hosts.app}/invito/`;

  const create = createAuthEndpoint(
    '/invites/create',
    {
      method: 'POST',
      // Stringhe qualunque: ruolo ed email li controlla il plugin, con i suoi codici (nota (a) della fase test).
      body: z.object({ slug: z.string(), email: z.string(), role: z.string() }),
    },
    async (ctx) => {
      const shopAccess = await import('./access');
      const headers = ctx.headers ?? new Headers();
      const access = await shopAccess.resolveShopAccess(headers, ctx.body.slug, { action: 'members.manage' });
      if (!access.ok) throw shopAccess.denialApiError(access.denial);
      const input = checkInviteInput({ email: ctx.body.email, role: ctx.body.role });
      if (!input.ok) throw inviteError('BAD_REQUEST', input.code);
      if (input.role === 'owner') {
        const admin = await isPlatformAdmin(access.ctx.userId);
        const decision = checkOwnerChange({ session: access.ctx.session, isPlatformAdmin: admin, now: new Date() });
        if (!decision.allowed) {
          throw new APIError('FORBIDDEN', {
            code: 'RECENT_STRONG_AUTH_REQUIRED',
            message: "Per invitare un titolare esci e rientra con la passkey o con l'app di autenticazione.",
          });
        }
      }
      const token = newInvitationToken();
      const meta = requestMeta(ctx);
      const outcome = await createInvitationRow(
        { shopId: access.ctx.shopId, userId: access.ctx.userId, actor: 'user' },
        { email: input.email, role: input.role, tokenHash: invitationTokenHash(token) },
        { ip: validIp(meta.ip), userAgent: meta.userAgent },
      );
      if (!outcome.ok && outcome.code === 'access_denied') {
        // Come le azioni della pagina dei membri: la riga access_denied dopo la transazione, con il ruolo letto sotto
        // blocco.
        await shopAccess.recordAccessDenied(access.ctx, headers, {
          objectType: 'permission',
          objectId: 'members.manage',
          role: outcome.role,
        });
        throw shopAccess.denialApiError('access_denied');
      }
      if (!outcome.ok) throw inviteError('CONFLICT', outcome.code);
      try {
        await enqueueEmail(await getAppBoss(), {
          to: input.email,
          template: 'invitation',
          data: { shopName: access.ctx.shop.name, roleLabel: ROLE_LABELS[input.role] },
          secrets: { link: `${linkBase}${token}` },
        });
      } catch (error) {
        // L'errore originale non risale: un errore di PostgreSQL sull'inserimento del lavoro può riportare i valori
        // della riga, con l'indirizzo in chiaro (00 §4.2). La riga dell'invito resta: il prossimo invito alla stessa
        // email la fa scadere (piano (8)(d)).
        console.error(`Email d'invito non accodata (${withoutAddress(error, input.email)}).`);
        throw inviteError('INTERNAL_SERVER_ERROR', 'INVITE_EMAIL_NOT_QUEUED');
      }
      return ctx.json({ status: true });
    },
  );

  const accept = createAuthEndpoint(
    '/invites/accept',
    {
      method: 'POST',
      body: z.object({
        token: z.string(),
        name: z.string().optional(),
        password: z.string().optional(),
        terms: z.unknown().optional(),
      }),
    },
    async (ctx) => {
      // 1. L'invito valido, cercato per hash.
      const tokenHash = invitationTokenHash(ctx.body.token);
      const invitation = await lookupInvitation(tokenHash);
      if (invitation === null) throw invitationInvalid();
      // 2. La sessione del browser (host, originHost e durata li ha già controllati l'hook di sessionPolicy).
      const current = await getSessionFromCtx(ctx);
      if (current !== null && current.user.email.toLowerCase() !== invitation.email) {
        throw inviteError('CONFLICT', 'WRONG_ACCOUNT');
      }
      let acceptor: Acceptor;
      if (current !== null) {
        acceptor = { kind: 'existing', userId: current.user.id };
      } else {
        const found = await ctx.context.internalAdapter.findUserByEmail(invitation.email);
        if (found !== null) throw inviteError('UNAUTHORIZED', 'LOGIN_REQUIRED');
        acceptor = { kind: 'new', name: (ctx.body.name ?? '').trim(), password: ctx.body.password ?? '' };
      }
      // 3. Le condizioni del titolare (OPS-048).
      let terms: { version: string; clauses: string[] } | null = null;
      if (invitation.role === 'owner') {
        const checked = checkTermsAcceptance(ctx.body.terms);
        if (!checked.ok) throw inviteError('BAD_REQUEST', 'TERMS_REQUIRED');
        terms = { version: checked.version, clauses: checked.clauses };
      }
      // Nome e lunghezza della password dell'utente nuovo, prima della riserva e senza effetti.
      if (acceptor.kind === 'new') {
        if (acceptor.name === '' || acceptor.name.length > NAME_MAX_LENGTH) {
          throw inviteError('BAD_REQUEST', 'INVALID_NAME');
        }
        const { minPasswordLength, maxPasswordLength } = ctx.context.password.config;
        if (acceptor.password.length < minPasswordLength) throw inviteError('BAD_REQUEST', 'PASSWORD_TOO_SHORT');
        if (acceptor.password.length > maxPasswordLength) throw inviteError('BAD_REQUEST', 'PASSWORD_TOO_LONG');
      }
      // 4. La riserva atomica.
      const claim = await claimInvitation(tokenHash);
      if (claim === null) throw inviteError('CONFLICT', 'INVITATION_IN_PROGRESS');
      const meta = requestMeta(ctx);
      const auditMeta = { ip: validIp(meta.ip), userAgent: meta.userAgent };
      let createdUser: User | null = null;
      try {
        // 5. L'utente nuovo: password cifrata (pwnedCheck la controlla), utente, account credential.
        let userId: string;
        if (acceptor.kind === 'new') {
          const hash = await ctx.context.password.hash(acceptor.password);
          const user = await ctx.context.internalAdapter.createUser(
            { email: claim.email, name: acceptor.name, emailVerified: true },
            { method: 'invite' },
          );
          createdUser = user;
          (ctx.context as unknown as AcceptState).pwnedCheckUserId = user.id;
          await ctx.context.internalAdapter.linkAccount({
            userId: user.id,
            providerId: 'credential',
            accountId: user.id,
            password: hash,
          });
          userId = user.id;
        } else {
          userId = acceptor.userId;
        }
        // 6. La membership, sotto il blocco dei titolari.
        await joinShop(claim, userId, acceptor.kind === 'new', terms, auditMeta);
      } catch (error) {
        await undoAccept(ctx.context.internalAdapter, claim, createdUser);
        throw error;
      }
      // 7. L'utente nuovo entra con la password appena scelta, senza «ricordami». Il passo 6 è già salvato: se la
      // sessione non nasce, un 500 farebbe sembrare l'invito non accettato mentre il link non vale più; la risposta
      // rimanda invece al login, con la password appena scelta (revisione di ACC-T06, punto basso 1).
      const shopPath = `/n/${claim.subdomain}`;
      if (createdUser !== null) {
        try {
          const session = await ctx.context.internalAdapter.createSession(createdUser.id, true);
          await setSessionCookie(ctx, { session, user: createdUser }, true);
        } catch (error) {
          console.error(
            `Invito accettato, ma la sessione dell'utente nuovo non è nata (${withoutAddress(error, claim.email)}).`,
          );
          return ctx.json({ status: true, redirect: `/accedi?next=${encodeURIComponent(shopPath)}` });
        }
      }
      return ctx.json({ status: true, redirect: shopPath });
    },
  );

  return {
    id: 'invites',
    endpoints: { invitesCreate: create, invitesAccept: accept },
  } satisfies BetterAuthPlugin;
}

/**
 * Dopo un errore che segue la riserva: l'utente creato da questa richiesta si cancella (così un nuovo tentativo non
 * trova un utente senza la sua password o senza membership, che finirebbe nel 401 LOGIN_REQUIRED), poi la riserva si
 * toglie. Un errore della pulizia va nel log e l'errore originale risale.
 */
async function undoAccept(
  adapter: { deleteUser(userId: string): Promise<void> },
  claim: InvitationClaim,
  createdUser: User | null,
): Promise<void> {
  // Nel log il solo messaggio, senza l'indirizzo: il dettaglio di un errore di PostgreSQL può riportare i valori della
  // riga (00 §4.2).
  if (createdUser !== null) {
    await adapter.deleteUser(createdUser.id).catch((error: unknown) => {
      console.error(
        `Invito: l'utente creato da un'accettazione non riuscita non è stato cancellato (${withoutAddress(error, claim.email)}).`,
      );
    });
  }
  await releaseClaim(claim).catch((error: unknown) => {
    console.error(
      `Invito: la riserva di un'accettazione non riuscita non è stata tolta (${withoutAddress(error, claim.email)}).`,
    );
  });
}
