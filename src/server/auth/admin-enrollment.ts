// Plugin admin-enrollment (07 §Area e accesso, ADM-011; 03 §Plugin `sessionPolicy`; ADM-T01, nota (5) del piano). Un
// endpoint, solo su admin (l'elenco per host di sessionPolicy lo fa rispondere 404 su app); registrato dopo invites,
// senza hook.
// POST /admin-enrollment/start { token }: la conferma del link di registrazione della passkey del pannello stampato da
// admin:grant. Un token che non ha la forma di 43 caratteri base64url → 410 ENROLLMENT_LINK_INVALID, senza query. Poi,
// in una sola transazione di app_user (claimAdminEnrollment), admin_enrollment_claim(sha256(token)), il blocco di
// admin:reset-2fa e platform_admin_since: link già usato, scaduto o inesistente, o utente non più amministratore →
// 410 con il link com'era; blocco valido → 409 ACCOUNT_RESET_IN_PROGRESS con il link non consumato; una lettura non
// riuscita ferma la richiesta. Infine la sessione `enrollment` (rememberMe falso, authenticatedAt adesso; originHost e
// gli altri campi li scrive l'hook di creazione di sessionPolicy) e il suo cookie, senza «ricordami»: la sessione serve
// solo alla registrazione della passkey e vale 30 minuti (ACC-007).
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { z } from 'zod';
import { adminEnrollmentHash } from '@/server/db/admin-grants';
import { claimAdminEnrollment } from '@/server/db/auth-counters';
import { accountResetInProgress } from './reset-lock';

/** Il token del link: 32 byte in base64url, cioè 43 caratteri. */
const TOKEN_FORM = /^[A-Za-z0-9_-]{43}$/;

const linkInvalid = () =>
  new APIError('GONE', {
    code: 'ENROLLMENT_LINK_INVALID',
    message: 'Link non più valido: è già stato usato o è scaduto. Chiedi un link nuovo.',
  });

export function adminEnrollment() {
  const start = createAuthEndpoint(
    '/admin-enrollment/start',
    {
      method: 'POST',
      // Qualunque valore: la forma del token la controlla l'endpoint, con il 410 (non il 400 della validazione).
      body: z.object({ token: z.unknown() }),
    },
    async (ctx) => {
      const token = ctx.body.token;
      if (typeof token !== 'string' || !TOKEN_FORM.test(token)) throw linkInvalid();
      const claim = await claimAdminEnrollment(adminEnrollmentHash(token));
      if (!claim.ok) throw claim.reason === 'reset_lock' ? accountResetInProgress() : linkInvalid();

      const adapter = ctx.context.internalAdapter;
      const user = await adapter.findUserById(claim.userId);
      if (user === null) throw linkInvalid();
      const session = await adapter.createSession(claim.userId, true, {
        kind: 'enrollment',
        rememberMe: false,
        authenticatedAt: new Date(),
      });
      await setSessionCookie(ctx, { session, user }, true);
      return ctx.json({ status: true });
    },
  );

  return {
    id: 'admin-enrollment',
    endpoints: { adminEnrollmentStart: start },
  } satisfies BetterAuthPlugin;
}
