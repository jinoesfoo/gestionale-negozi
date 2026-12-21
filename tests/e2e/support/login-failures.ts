// Le righe di login_failures per gli e2e di joo (03 ACC-004; ACC-T04, nota (5) del piano e note della fase test).
// email_hash si calcola con la formula della specifica, come oracolo indipendente dal codice: l'HMAC-SHA-256
// esadecimale dell'email in minuscolo, con chiave il digest binario (32 byte) dell'HMAC-SHA-256 dell'etichetta
// `login-failures` con BETTER_AUTH_SECRET di .env.test, lo stesso segreto del server degli e2e (playwright.config.ts).
// Le righe si leggono e si cancellano con il proprietario (support/owner-pool.ts). Come support/jobs-pool.ts legge
// .env.test in un oggetto di questo modulo, mai in process.env. Gli errori nominano file e variabili, mai i valori.
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { ownerPool } from './owner-pool';

const root = join(import.meta.dirname, '..', '..', '..');

function betterAuthSecret(): string {
  const file = join(root, '.env.test');
  if (!existsSync(file)) {
    throw new Error('Manca .env.test: crealo copiando .env.test.example (AVVIO.md, «Fuori da GitHub»).');
  }
  const value = parseEnv(readFileSync(file, 'utf8')).BETTER_AUTH_SECRET;
  if (value === undefined || value === '') {
    throw new Error('Manca BETTER_AUTH_SECRET in .env.test: confrontalo con .env.test.example.');
  }
  return value;
}

/** email_hash di login_failures per l'email data. */
export function emailHashOf(email: string): string {
  const key = createHmac('sha256', betterAuthSecret()).update('login-failures').digest();
  return createHmac('sha256', key).update(email.toLowerCase()).digest('hex');
}

/** Il numero di righe di login_failures dell'email. */
export async function loginFailuresCount(email: string): Promise<number> {
  const result = await ownerPool().query<{ n: number }>(
    'SELECT count(*)::int AS n FROM public.login_failures WHERE email_hash = $1',
    [emailHashOf(email)],
  );
  return result.rows[0]?.n ?? 0;
}

/** Cancella le righe di login_failures delle email date (per l'afterAll dei file che fanno login). */
export async function deleteLoginFailures(emails: readonly string[]): Promise<void> {
  if (emails.length === 0) return;
  await ownerPool().query('DELETE FROM public.login_failures WHERE email_hash = ANY($1::text[])', [
    emails.map(emailHashOf),
  ]);
}
