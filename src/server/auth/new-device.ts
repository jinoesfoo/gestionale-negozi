// Email per i browser nuovi al login (03 ACC-005, §Plugin `sessionPolicy`, §Registro delle azioni a livello di
// utente; ACC-T04, nota (9) del piano e note della fase test (a), (i), (j) e (k)).
// - Un browser è «visto» se manda il cookie __Host-known, non firmato: il valore è un identificativo casuale di 32 byte
//   in base64url senza padding (43 caratteri), e conta solo se la coppia (utente, hash) è in known_logins; un valore
//   con un'altra forma vale come assente. device_hash è lo SHA-256 esadecimale della stringa (00 §1, token casuale).
// - L'hook dopo i login che finiscono con una sessione definitiva (i percorsi sono elencati in session-policy.ts, perché
//   in 1.7.29 newSession lo scrive ogni setSessionCookie, anche fuori dai login) scrive in un'unica istruzione la coppia
//   e, solo se è nuova, new_device_login, poi riemette il cookie per altri 400 giorni (il massimo che better-call
//   accetta) e, per una coppia nuova, accoda l'email new-device-login, che se non si accoda lascia solo il log. Se
//   l'istruzione fallisce l'errore risale (500 a sessione già creata, senza il cookie): il login successivo rifà il
//   controllo.
// - Il dispositivo dell'email è approssimativo: «<browser> su <sistema>» da ua-parser-js 1.0.41 (licenza MIT; le 2.x
//   sono AGPL-3.0), con i soli nomi di browser e sistema, mai lo user-agent grezzo.
import { createHash, randomBytes } from 'node:crypto';
import type { GenericEndpointContext } from 'better-auth';
import UAParser from 'ua-parser-js';
import { withoutAddress } from '@/lib/errors';
import { recordKnownLogin } from '@/server/db/auth-counters';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';
import { requestMeta } from './request-meta';

/** Il cookie del browser riconosciuto: per host (prefisso __Host-), non firmato. */
export const KNOWN_DEVICE_COOKIE = '__Host-known';

/** 400 giorni dall'ultimo login: better-call rifiuta un Max-Age più lungo. */
const KNOWN_DEVICE_MAX_AGE_SECONDS = 34_560_000;

/** 32 byte in base64url senza padding. */
const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;

/** Un identificativo nuovo: 32 byte casuali in base64url senza padding. */
export function newDeviceId(): string {
  return randomBytes(32).toString('base64url');
}

/** Vero se il valore ha la forma di un identificativo (43 caratteri base64url). */
export function isDeviceId(value: string): boolean {
  return DEVICE_ID.test(value);
}

/** device_hash di known_logins: lo SHA-256 esadecimale della stringa dell'identificativo. */
export function deviceHash(id: string): string {
  return createHash('sha256').update(id).digest('hex');
}

/** Il dispositivo approssimativo dello user-agent: «<browser> su <sistema>», uno dei due, o «dispositivo sconosciuto». */
export function describeDevice(userAgent: string | null | undefined): string {
  if (userAgent === null || userAgent === undefined || userAgent.trim() === '') return 'dispositivo sconosciuto';
  const parser = new UAParser(userAgent);
  const browser = parser.getBrowser().name?.trim();
  const system = parser.getOS().name?.trim();
  if (browser && system) return `${browser} su ${system}`;
  return browser || system || 'dispositivo sconosciuto';
}

/**
 * Dopo un login riuscito con una sessione definitiva: il cookie del browser (lo stesso identificativo se il browser ne
 * manda uno ben formato, altrimenti uno nuovo), la coppia in known_logins con new_device_login e, per una coppia nuova,
 * l'email al titolare dell'account.
 */
export async function recordLoginDevice(
  ctx: GenericEndpointContext,
  user: { id: string; email: string },
  securityUrl: string,
): Promise<void> {
  const sent = ctx.getCookie(KNOWN_DEVICE_COOKIE);
  const id = typeof sent === 'string' && isDeviceId(sent) ? sent : newDeviceId();
  const at = new Date().toISOString();
  const meta = requestMeta(ctx);
  const isNew = await recordKnownLogin({
    userId: user.id,
    deviceHash: deviceHash(id),
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  ctx.setCookie(KNOWN_DEVICE_COOKIE, id, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: KNOWN_DEVICE_MAX_AGE_SECONDS,
  });
  if (!isNew) return;
  try {
    await enqueueEmail(await getAppBoss(), {
      to: user.email,
      template: 'new-device-login',
      data: { at, device: describeDevice(meta.userAgent), securityUrl },
    });
  } catch (error) {
    console.error(
      `Login da un browser nuovo registrato, ma l'email new-device-login non è stata accodata ` +
        `(${withoutAddress(error, user.email)}).`,
    );
  }
}
