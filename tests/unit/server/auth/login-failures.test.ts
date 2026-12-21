import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { platform } from '@/config/platform';
import { loginDelaySeconds, loginFailureEmailHash } from '@/server/auth/login-failures';

// Ritardo per email dei login con password (03 ACC-004, «per email», e §Better Auth, «Il ritardo per email di
// ACC-004»; ACC-T04, nota (5) del piano e note della fase test (a), (d) ed (e)). Con n righe di login_failures
// dell'email negli ultimi 15 minuti, il tentativo con password che segue attende loginDelaySeconds(n): 0 secondi sotto
// la soglia di 5 fallimenti, altrimenti min(2^(n−4), 30), cioè il sesto tentativo 2 secondi, il settimo 4, l'ottavo 8,
// il nono 16 e dal decimo 30, con i valori di platform.loginFailures. email_hash è l'HMAC-SHA-256 esadecimale dell'email
// in minuscolo con una chiave derivata dal segreto di Better Auth: il digest binario (32 byte) dell'HMAC-SHA-256
// dell'etichetta `login-failures` con il segreto, così l'hash non si confonde con le firme dei cookie, che Better Auth
// calcola con lo stesso segreto. L'oracolo qui sotto calcola la formula della specifica con node:crypto, senza il codice
// del progetto (nota (f) della fase test). La funzione dell'hash si attende con await: la specifica non dice se è
// sincrona, e il test vale in entrambi i casi.

const SECRET = 'segreto-di-prova-di-better-auth-0123456789';
const OTHER_SECRET = 'altro-segreto-di-prova-di-better-auth-9876';

/** email_hash con le formule della specifica (03, nota (5) del piano di ACC-T04 e nota (e) della fase test). */
function oracle(email: string, secret: string): string {
  const key = createHmac('sha256', secret).update('login-failures').digest();
  return createHmac('sha256', key).update(email.toLowerCase()).digest('hex');
}

describe('loginDelaySeconds', () => {
  it.each([
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 0],
    [4, 0],
    [5, 2],
    [6, 4],
    [7, 8],
    [8, 16],
    [9, 30],
    [10, 30],
    [50, 30],
  ])(
    'ACC-004: con %i fallimenti negli ultimi 15 minuti il tentativo seguente attende %i secondi',
    (failures, seconds) => {
      expect(loginDelaySeconds(failures)).toBe(seconds);
    },
  );

  it('ACC-004: il ritardo non diminuisce mai al crescere dei fallimenti e non supera mai 30 secondi, nemmeno con migliaia di fallimenti', () => {
    let previous = 0;
    for (const failures of [...Array.from({ length: 101 }, (_, index) => index), 1_000, 5_000]) {
      const seconds = loginDelaySeconds(failures);
      expect(seconds, `${failures} fallimenti`).toBeGreaterThanOrEqual(previous);
      expect(seconds, `${failures} fallimenti`).toBeLessThanOrEqual(30);
      previous = seconds;
    }
    expect(previous).toBe(30);
  });
});

describe('valori di platform.ts', () => {
  it('ACC-004: platform.loginFailures vale { delayAfter: 5, windowMinutes: 15, maxDelaySeconds: 30 }', () => {
    expect(platform).toHaveProperty('loginFailures', { delayAfter: 5, windowMinutes: 15, maxDelaySeconds: 30 });
  });

  it('ACC-013: platform.passwordReset vale { minIntervalSeconds: 120 } (al più un link di recupero ogni 2 minuti)', () => {
    expect(platform).toHaveProperty('passwordReset', { minIntervalSeconds: 120 });
  });
});

describe('loginFailureEmailHash', () => {
  it('ACC-004: è l’HMAC-SHA-256 esadecimale dell’email in minuscolo con la chiave derivata dal segreto (HMAC-SHA-256 di login-failures), 64 caratteri esadecimali', async () => {
    for (const email of ['mario.rossi@esempio.it', 'Mario.Rossi+Prova@Esempio.IT', 'prova-x@prove.invalid']) {
      const hash = await loginFailureEmailHash(email, SECRET);
      expect(hash, email).toBe(oracle(email, SECRET));
      expect(hash, email).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('ACC-004: non distingue le maiuscole dell’email: lo stesso indirizzo scritto in modi diversi ha lo stesso hash', async () => {
    const lower = await loginFailureEmailHash('mario.rossi@esempio.it', SECRET);
    for (const email of ['MARIO.ROSSI@ESEMPIO.IT', 'Mario.Rossi@Esempio.It', 'mario.ROSSI@esempio.IT']) {
      expect(await loginFailureEmailHash(email, SECRET), email).toBe(lower);
    }
  });

  it('ACC-004: cambia con il segreto e con l’email, e non è uno SHA-256 dell’email né un HMAC con il segreto senza la chiave derivata', async () => {
    const email = 'mario.rossi@esempio.it';
    const hash = await loginFailureEmailHash(email, SECRET);
    expect(await loginFailureEmailHash(email, OTHER_SECRET), 'con un altro segreto').not.toBe(hash);
    expect(await loginFailureEmailHash('maria.rossi@esempio.it', SECRET), 'con un’altra email').not.toBe(hash);
    expect(hash, 'SHA-256 semplice').not.toBe(createHash('sha256').update(email).digest('hex'));
    expect(hash, 'HMAC con il segreto').not.toBe(createHmac('sha256', SECRET).update(email).digest('hex'));
  });
});
