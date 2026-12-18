// La sessione dell'amministratore nel browser per gli e2e del pannello (07 §Area e accesso, ADM-001; ADM-T01, nota (8)
// del piano; ADM-T03). La stessa via di tests/e2e/admin.spec.ts, che resta con i suoi aiuti locali: gli e2e non fanno
// cerimonie WebAuthn (in sviluppo l'rpID è app.localhost, che Chromium rifiuta su admin.localhost), quindi la sessione
// nasce dal login con email e password fatto dalla pagina con fetch('/api/auth/sign-in/email') sull'host admin, senza
// «ricordami», e il proprietario la rende passkey con passkeyId di una passkey scritta da lui, creata adesso, dopo la
// nomina (riga di platform_admins con created_at di un'ora fa). Riceve il Pool del proprietario come argomento
// (tests/e2e/support/owner-pool.ts); utenti, nomina e passkey si cancellano con deleteTestUsers (chiavi esterne in
// cascata), il contesto lo chiude chi lo ha aperto.
import { randomBytes, randomUUID } from 'node:crypto';
import { type BrowserContext, expect, type Page } from '@playwright/test';
import type { Pool } from 'pg';
import type { TestUser } from '../../fixtures/auth';
import { sessionTokenFromCookieValue } from '../../fixtures/shops';

/** L'origine del pannello negli e2e (PUBLIC_BASE_DOMAIN=localhost). */
export const ADMIN_ORIGIN = 'http://admin.localhost:3000';

const SESSION_COOKIE = '__Host-ba.session_token';
const NOMINATED_SECONDS_AGO = 3600;

/** Nomina l'utente amministratore della piattaforma, con la nomina di un'ora fa. */
export async function nominatePlatformAdmin(owner: Pool, userId: string): Promise<void> {
  await owner.query(
    `INSERT INTO public.platform_admins (user_id, active, created_at)
     VALUES ($1, true, now() - make_interval(secs => $2::double precision))`,
    [userId, NOMINATED_SECONDS_AGO],
  );
}

/** Una passkey dell'utente scritta dal proprietario, creata adesso (dopo la nomina); il suo id. */
export async function insertAdminPasskey(owner: Pool, userId: string): Promise<string> {
  const id = randomUUID();
  await owner.query(
    `INSERT INTO public."passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType",
                                   "backedUp", "transports", "createdAt")
     VALUES ($1, 'Passkey del pannello', $2, $3, $4, 0, 'singleDevice', false, 'internal', now())`,
    [id, randomBytes(65).toString('base64'), userId, randomBytes(16).toString('base64url')],
  );
  return id;
}

/**
 * Il login con email e password sull'host del pannello, senza «ricordami», fatto dalla pagina con fetch: la pagina resta
 * sull'host admin, con il cookie della sessione nel contesto.
 */
export async function signInOnAdmin(context: BrowserContext, user: TestUser): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${ADMIN_ORIGIN}/accedi`);
  const status = await page.evaluate(
    async ({ email, password }) => {
      const response = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, rememberMe: false }),
      });
      return response.status;
    },
    { email: user.email, password: user.password },
  );
  expect(status, 'login con la password sull’host del pannello').toBe(200);
  return page;
}

/** Rende la sessione del contesto una sessione passkey di adesso, con la passkey data, scritta dal proprietario. */
export async function makePasskeySession(owner: Pool, context: BrowserContext, passkeyId: string): Promise<void> {
  const cookie = (await context.cookies(ADMIN_ORIGIN)).find((entry) => entry.name === SESSION_COOKIE);
  expect(cookie, 'cookie di sessione del pannello').toBeDefined();
  const result = await owner.query(
    `UPDATE public."session" SET "kind" = 'passkey', "passkeyId" = $2, "authenticatedAt" = now() WHERE "token" = $1`,
    [sessionTokenFromCookieValue(cookie!.value), passkeyId],
  );
  expect(result.rowCount, 'sessione resa passkey').toBe(1);
}

/**
 * L'utente diventa amministratore nominato un'ora fa, entra sul pannello nel contesto dato e la sua sessione diventa
 * passkey: la pagina, sull'host admin.
 */
export async function openAdminSession(owner: Pool, context: BrowserContext, user: TestUser): Promise<Page> {
  await nominatePlatformAdmin(owner, user.id);
  const passkeyId = await insertAdminPasskey(owner, user.id);
  const page = await signInOnAdmin(context, user);
  await makePasskeySession(owner, context, passkeyId);
  return page;
}
