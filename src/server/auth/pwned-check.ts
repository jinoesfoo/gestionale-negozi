// Plugin del progetto pwnedCheck (03 ACC-002 e §Better Auth, «Plugin»; ACC-T03), al posto di haveIBeenPwned(), che
// non ha timeout né fallback. Riavvolge ctx.password.hash sui percorsi che impostano una password (/sign-up/email,
// /change-password, /reset-password, /invites/accept): chiama il controllo delle password trapelate
// (isPasswordCompromised di better-auth/plugins) con un timeout di 3 secondi.
// - Password trapelata → 400 PASSWORD_COMPROMISED, con un messaggio che chiede un'altra password; non si cifra.
// - Servizio in errore o in ritardo → la password si accetta (valgono comunque le regole di lunghezza) e l'hook annota
//   soltanto ctx.context.pwnedCheckSkipped = true.
// La riga pwned_check_skipped la scrive un hooks.after sullo stesso percorso, solo se l'endpoint è riuscito
// (/change-password cifra la nuova password prima di verificare quella attuale). L'utente: su /change-password dalla
// sessione; su /reset-password dalla riga di verification del token (il suo valore è l'id dell'utente), letta prima
// dell'endpoint con findVerificationValue, che applica lo stesso storeIdentifier della scrittura, perché l'endpoint
// consuma la riga; su invites/accept dall'id dell'utente appena creato che il plugin invites salva su
// ctx.context.pwnedCheckUserId (ACC-T06).
import { tryGetCurrentAuthEndpointContext } from '@better-auth/core/context';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { isPasswordCompromised } from 'better-auth/plugins';
import { platform } from '@/config/platform';
import { auditUser } from '@/server/db/platform-audit';
import { requestMeta } from './request-meta';

/** I percorsi in cui si imposta una password. */
export const PWNED_CHECK_PATHS: readonly string[] = [
  '/sign-up/email',
  '/change-password',
  '/reset-password',
  '/invites/accept',
];

export interface PwnedCheckOptions {
  /** Il controllo: per default isPasswordCompromised di better-auth/plugins. */
  isCompromised?: (password: string) => Promise<boolean>;
  /** Il timeout in millisecondi (platform.pwnedCheckTimeoutMs). */
  timeoutMs?: number;
}

/** Lo stato che il plugin annota su ctx.context. */
export interface PwnedCheckState {
  pwnedCheckSkipped?: boolean;
  /** L'utente della riga pwned_check_skipped, quando non viene dalla sessione. */
  pwnedCheckUserId?: string;
}

const COMPROMISED_MESSAGE =
  "Questa password compare negli elenchi di password trapelate in rete: scegli un'altra password.";

type Outcome = 'compromised' | 'clean' | 'skipped';

/** Il controllo con il timeout: un errore o un ritardo danno 'skipped'. */
async function checkWithTimeout(
  check: (password: string) => Promise<boolean>,
  password: string,
  timeoutMs: number,
): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve('skipped'), timeoutMs);
  });
  const checked = Promise.resolve()
    .then(() => check(password))
    .then(
      (compromised): Outcome => (compromised ? 'compromised' : 'clean'),
      (): Outcome => 'skipped',
    );
  try {
    return await Promise.race([checked, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

interface PasswordContext {
  hash: (password: string) => Promise<string>;
}

export function pwnedCheck(options: PwnedCheckOptions = {}) {
  const check = options.isCompromised ?? isPasswordCompromised;
  const timeoutMs = options.timeoutMs ?? platform.pwnedCheckTimeoutMs;
  return {
    id: 'pwned-check',
    init(ctx: { password: PasswordContext }) {
      const original = ctx.password.hash;
      return {
        context: {
          password: {
            ...ctx.password,
            async hash(password: string) {
              const endpoint = tryGetCurrentAuthEndpointContext();
              if (endpoint?.path === undefined || !PWNED_CHECK_PATHS.includes(endpoint.path)) {
                return original(password);
              }
              const outcome = await checkWithTimeout(check, password, timeoutMs);
              if (outcome === 'compromised') {
                throw new APIError('BAD_REQUEST', { code: 'PASSWORD_COMPROMISED', message: COMPROMISED_MESSAGE });
              }
              if (outcome === 'skipped') (endpoint.context as PwnedCheckState).pwnedCheckSkipped = true;
              return original(password);
            },
          },
        },
      };
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === '/reset-password',
          handler: createAuthMiddleware(async (ctx) => {
            const body = ctx.body as { token?: unknown } | undefined;
            const token = typeof body?.token === 'string' ? body.token : ctx.query?.token;
            if (typeof token !== 'string' || token === '') return;
            const row = await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`);
            // findVerificationValue restituisce anche le righe scadute: la scadenza si controlla qui.
            if (row === null || row === undefined || new Date(row.expiresAt).getTime() <= Date.now()) return;
            (ctx.context as unknown as PwnedCheckState).pwnedCheckUserId = row.value;
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => PWNED_CHECK_PATHS.includes(ctx.path ?? ''),
          handler: createAuthMiddleware(async (ctx) => {
            const state = ctx.context as unknown as PwnedCheckState;
            if (state.pwnedCheckSkipped !== true || isAPIError(ctx.context.returned)) return;
            const userId =
              state.pwnedCheckUserId ?? ctx.context.session?.user.id ?? ctx.context.newSession?.user.id ?? null;
            if (userId === null) return;
            await auditUser({
              userId,
              action: 'pwned_check_skipped',
              objectType: 'user',
              objectId: userId,
              ...requestMeta(ctx),
            });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
