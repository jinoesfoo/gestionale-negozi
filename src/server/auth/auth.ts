// L'istanza di Better Auth (03 §Better Auth; ACC-T01). Nasce alla prima chiamata di getAuth(), non all'importazione:
// betterAuth() controlla subito il segreto, e `next build` gira senza variabili d'ambiente. Le variabili sono già
// validate all'avvio (src/instrumentation-node.ts); qui si leggono da process.env. È l'unico file che importa
// l'adattatore del database (src/server/db/auth-adapter.ts, 00 R-DATI-3). Subito dopo la creazione registra le rotte
// di auth.api per le regole del limitatore (rate-limit.ts, 03 ACC-004).
import { betterAuth } from 'better-auth';
import { createAuthAdapter } from '@/server/db/auth-adapter';
import { authOptions } from './options';
import { registerAuthRoutes } from './rate-limit';

function readVariable(name: 'BETTER_AUTH_SECRET' | 'PUBLIC_BASE_DOMAIN'): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`Manca ${name}.`);
  return value;
}

function createAuth() {
  const instance = betterAuth({
    ...authOptions({ publicBaseDomain: readVariable('PUBLIC_BASE_DOMAIN') }),
    secret: readVariable('BETTER_AUTH_SECRET'),
    database: createAuthAdapter(),
  });
  registerAuthRoutes(instance.api);
  return instance;
}

export type Auth = ReturnType<typeof createAuth>;

let auth: Auth | undefined;

/** L'istanza di Better Auth, creata alla prima chiamata. */
export function getAuth(): Auth {
  auth ??= createAuth();
  return auth;
}
