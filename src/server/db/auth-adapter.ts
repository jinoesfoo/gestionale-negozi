// L'adattatore di Better Auth sul database dell'app (03 §Better Auth; ACC-T01; 00 R-DATI-3: si importa solo da
// src/server/auth/auth.ts). Un'unica funzione, usata a runtime e da `auth generate` (src/server/auth/cli-config.ts):
// con camelCase: true i nomi fisici di tabelle e colonne sono quelli di Better Auth, singolari e in camelCase, come li
// cita il SQL scritto a mano. Senza `transaction: true` (decisione del piano di ACC-T01): i passi di un endpoint sono
// istruzioni separate. Il database si apre al primo uso (getDb).
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { getDb } from './client';

export function createAuthAdapter() {
  return drizzleAdapter(getDb(), { provider: 'pg', camelCase: true });
}
