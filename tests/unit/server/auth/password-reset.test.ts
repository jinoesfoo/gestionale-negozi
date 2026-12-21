import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashResetIdentifier, RESET_STORED_PREFIX } from '@/server/auth/password-reset';

// La forma salvata dei link di recupero della password (03 ACC-013, §Better Auth, `verification.storeIdentifier`;
// 00 §4.3; ACC-T04, nota (8)(a) del piano e nota (a) della fase test). Better Auth 1.7.29 scrive il link in verification
// con l'identificatore `reset-password:<token>` e lo cerca e lo consuma per identificatore; con storeIdentifier salva e
// cerca al suo posto il risultato della funzione `hash` del progetto, hashResetIdentifier (asincrona: il tipo vuole
// Promise<string>): `reset-password-sha256:` seguito dallo SHA-256 in base64url, senza padding, dell'identificatore
// intero. La forma salvata non comincia mai con `reset-password:`, perché ricerca e consumo riprovano anche con
// l'identificatore in chiaro e una riga salvata con quel prefisso varrebbe come token; non contiene il token; il
// prefisso resta leggibile, perché onPasswordReset cancella per prefisso gli altri link dell'utente. Il valore atteso si
// calcola qui con node:crypto, come oracolo indipendente dal codice (nota (f) della fase test).

/** Un token casuale come quello del link di Better Auth (24 caratteri). */
const newToken = () => randomBytes(18).toString('base64url');

/** La forma salvata attesa dell'identificatore: la formula della specifica. */
const expectedStored = (identifier: string) =>
  `reset-password-sha256:${createHash('sha256').update(identifier).digest('base64url')}`;

describe('forma salvata dei link di recupero (hashResetIdentifier)', () => {
  it('ACC-013: RESET_STORED_PREFIX è reset-password-sha256:', () => {
    expect(RESET_STORED_PREFIX).toBe('reset-password-sha256:');
  });

  it('ACC-013 00§4.3: hashResetIdentifier restituisce una promessa di reset-password-sha256: seguito dallo SHA-256 in base64url, senza padding, dell’identificatore intero reset-password:<token>', async () => {
    const token = newToken();
    const identifier = `reset-password:${token}`;
    const pending = hashResetIdentifier(identifier);
    expect(pending, 'la funzione hash di storeIdentifier è asincrona').toBeInstanceOf(Promise);
    const stored = await pending;
    expect(stored).toBe(expectedStored(identifier));
    expect(stored, '43 caratteri base64url, senza padding').toMatch(/^reset-password-sha256:[A-Za-z0-9_-]{43}$/);
    expect(stored, 'l’hash è dell’identificatore intero, non del solo token').not.toBe(expectedStored(token));
  });

  it('ACC-013 00§4.3: la forma salvata comincia sempre con il prefisso salvato, mai con reset-password:, e non contiene il token', async () => {
    for (const token of Array.from({ length: 50 }, newToken)) {
      const stored = await hashResetIdentifier(`reset-password:${token}`);
      expect(stored.startsWith('reset-password-sha256:'), stored).toBe(true);
      expect(stored.startsWith('reset-password:'), stored).toBe(false);
      expect(stored, 'il token non compare').not.toContain(token);
    }
    // Anche con i token scelti da chi manda la richiesta: /reset-password cerca reset-password:<token> con qualunque
    // token del corpo, e la forma salvata segue sempre la stessa formula.
    for (const token of ['', 'reset-password:', 'reset-password-sha256:', 'a'.repeat(1000)]) {
      const identifier = `reset-password:${token}`;
      const stored = await hashResetIdentifier(identifier);
      expect(stored, `token ${JSON.stringify(token)}`).toBe(expectedStored(identifier));
      expect(stored.startsWith('reset-password:'), stored).toBe(false);
    }
  });

  it('ACC-013: hashResetIdentifier è deterministica, così ricerca e consumo trovano la riga scritta, e token diversi danno valori diversi', async () => {
    const identifier = `reset-password:${newToken()}`;
    const first = await hashResetIdentifier(identifier);
    expect(await hashResetIdentifier(identifier)).toBe(first);
    expect(await hashResetIdentifier(identifier)).toBe(first);

    const values = await Promise.all(
      Array.from({ length: 20 }, () => hashResetIdentifier(`reset-password:${newToken()}`)),
    );
    expect(new Set(values).size, 'venti token, venti valori').toBe(20);
    expect(values).not.toContain(first);
  });
});
