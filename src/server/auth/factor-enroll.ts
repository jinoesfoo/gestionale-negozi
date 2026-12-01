// Link di conferma per il primo secondo fattore (03 ACC-008, §Plugin `sessionPolicy`, «Link di conferma per il primo
// fattore»; ACC-T03): due endpoint del plugin sessionPolicy, solo su app (l'elenco per host li fa rispondere 404 su
// admin).
// - POST /factor-enroll/request: sessione password di un utente senza secondi fattori (altrimenti 403). Se l'ultima
//   richiesta dell'utente è di meno di 1 minuto fa risponde allo stesso modo senza inviare nulla; altrimenti cancella
//   le righe factor-enroll:* dell'utente, crea un token di 32 byte, scrive in verification solo
//   `factor-enroll:<SHA-256 esadecimale del token>` (00 §4.3) con valore l'id dell'utente e scadenza 15 minuti, e accoda
//   l'email con il link /sicurezza/conferma/<token>, cifrato nel lavoro. Controllo del minuto, cancellazione e
//   scrittura stanno in un'unica transazione (startFactorEnrollRequest, auth-counters.ts), con l'orologio del database.
// - POST /factor-enroll/confirm { token }: sessione password dello stesso utente (un altro utente: 403 senza consumare
//   il token); consumo con una cancellazione condizionata (riga assente, scaduta o già usata: 410); factorEnrollUntil =
//   adesso + 10 minuti sulla sola sessione corrente; riga factor_enroll_confirmed.
import { createHash, randomBytes } from 'node:crypto';
import { APIError, createAuthEndpoint, sessionMiddleware } from 'better-auth/api';
import { z } from 'zod';
import { platform } from '@/config/platform';
import {
  consumeFactorEnrollRow,
  FACTOR_ENROLL_PREFIX,
  factorEnrollOwner,
  startFactorEnrollRequest,
  userFactors,
} from '@/server/db/auth-counters';
import { auditUser } from '@/server/db/platform-audit';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';
import { loginHosts } from './host-endpoints';
import { requestMeta } from './request-meta';

const MINUTE_MS = 60 * 1000;

/** L'identificatore della riga di verification: solo l'hash del token. */
export function factorEnrollIdentifier(token: string): string {
  return `${FACTOR_ENROLL_PREFIX}${createHash('sha256').update(token).digest('hex')}`;
}

/** Gli endpoint factor-enroll/*, per il dominio dato (il link punta a app). */
export function factorEnrollEndpoints(publicBaseDomain: string) {
  const hosts = loginHosts(publicBaseDomain);
  const linkBase = `${hosts.protocol}://${hosts.app}/sicurezza/conferma/`;

  const requestLink = createAuthEndpoint(
    '/factor-enroll/request',
    { method: 'POST', use: [sessionMiddleware] },
    async (ctx) => {
      const { session, user } = ctx.context.session;
      const kind = (session as { kind?: string }).kind;
      const factors = await userFactors(user.id);
      if (kind !== 'password' || factors.passkeys > 0 || factors.totpEnabled) {
        throw new APIError('FORBIDDEN', {
          code: 'FACTOR_ENROLL_NOT_NEEDED',
          message: 'Il link di conferma serve solo a chi entra con la password e non ha ancora un secondo fattore.',
        });
      }
      // Controllo del minuto, cancellazione e scrittura in un'unica transazione: due richieste simultanee non mandano
      // due link.
      const token = randomBytes(32).toString('base64url');
      const started = await startFactorEnrollRequest({
        userId: user.id,
        identifier: factorEnrollIdentifier(token),
        linkMinutes: platform.factors.enrollLinkMinutes,
        intervalSeconds: platform.factors.enrollRequestIntervalSeconds,
      });
      if (!started) return ctx.json({ status: true });
      await enqueueEmail(await getAppBoss(), {
        to: user.email,
        template: 'factor-enroll-confirm',
        data: {},
        secrets: { link: `${linkBase}${token}` },
      });
      return ctx.json({ status: true });
    },
  );

  const confirmLink = createAuthEndpoint(
    '/factor-enroll/confirm',
    { method: 'POST', body: z.object({ token: z.string().min(1) }), use: [sessionMiddleware] },
    async (ctx) => {
      const { session, user } = ctx.context.session;
      const kind = (session as { kind?: string }).kind;
      if (kind !== 'password') {
        throw new APIError('FORBIDDEN', {
          code: 'FACTOR_ENROLL_PASSWORD_SESSION_REQUIRED',
          message: 'Il link si conferma da una sessione aperta con la password.',
        });
      }
      const identifier = factorEnrollIdentifier(ctx.body.token);
      const owner = await factorEnrollOwner(identifier);
      const gone = () =>
        new APIError('GONE', { code: 'FACTOR_ENROLL_LINK_INVALID', message: 'Il link non è più valido.' });
      if (owner === null) throw gone();
      if (owner !== user.id) {
        throw new APIError('FORBIDDEN', {
          code: 'FACTOR_ENROLL_OTHER_USER',
          message: 'Il link appartiene a un altro account.',
        });
      }
      if (!(await consumeFactorEnrollRow(identifier, user.id))) throw gone();
      const until = new Date(Date.now() + platform.factors.enrollWindowMinutes * MINUTE_MS);
      await ctx.context.internalAdapter.updateSession(session.token, { factorEnrollUntil: until });
      await auditUser({
        userId: user.id,
        action: 'factor_enroll_confirmed',
        objectType: 'session',
        objectId: session.id,
        ...requestMeta(ctx),
      });
      return ctx.json({ status: true });
    },
  );

  return { factorEnrollRequest: requestLink, factorEnrollConfirm: confirmLink };
}
