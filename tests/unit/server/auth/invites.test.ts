// Le parti pure del plugin `invites` (src/server/auth/invites.ts; 03 ACC-020, riga di ACC-T06, piano (4) e
// (7)(a)): il token dell'invito (randomBytes(32) in base64url, 43 caratteri) e il suo hash SHA-256 esadecimale, l'unico
// che si salva (00 §4.3); l'email dell'invito senza spazi ai lati e in minuscolo, nel formato di zod; il controllo del
// corpo di invites/create, che prima guarda il ruolo (fuori da SHOP_ROLES → INVALID_ROLE) e poi l'email (INVALID_EMAIL).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkInviteInput, invitationTokenHash, newInvitationToken, normalizeInviteEmail } from '@/server/auth/invites';

describe('token dell’invito', () => {
  it('ACC-020 00§4.3: il token è di 32 byte casuali in base64url (43 caratteri), ogni volta diverso', () => {
    const tokens = Array.from({ length: 100 }, () => newInvitationToken());
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    }
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it('ACC-020 00§4.3: si salva solo l’hash SHA-256 esadecimale del token, che non contiene il token', () => {
    const token = newInvitationToken();
    const hash = invitationTokenHash(token);
    expect(hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(invitationTokenHash(token)).toBe(hash);
    expect(invitationTokenHash(newInvitationToken())).not.toBe(hash);
  });
});

describe('normalizeInviteEmail', () => {
  it('ACC-020: toglie gli spazi ai lati e scrive l’email in minuscolo', () => {
    expect(normalizeInviteEmail('  Mario.Rossi@Example.COM \n')).toBe('mario.rossi@example.com');
    expect(normalizeInviteEmail('anna@negozio.it')).toBe('anna@negozio.it');
  });

  it.each([
    ['vuota', ''],
    ['di soli spazi', '   '],
    ['senza chiocciola', 'mario.rossi.example.com'],
    ['senza dominio', 'mario@'],
    ['senza nome', '@example.com'],
    ['con uno spazio in mezzo', 'mario rossi@example.com'],
    ['con due chiocciole', 'mario@rossi@example.com'],
    ['un numero', 42],
    ['null', null],
    ['assente', undefined],
    ['un oggetto', { email: 'mario@example.com' }],
  ])('ACC-020: un’email %s non è valida (null)', (_label, value) => {
    expect(normalizeInviteEmail(value)).toBeNull();
  });
});

describe('checkInviteInput', () => {
  it.each(['owner', 'manager', 'accountant'] as const)(
    'ACC-020: con il ruolo %s e un’email valida restituisce il ruolo e l’email normalizzata',
    (role) => {
      expect(checkInviteInput({ email: ' Anna@Negozio.IT ', role })).toEqual({
        ok: true,
        email: 'anna@negozio.it',
        role,
      });
    },
  );

  it.each([
    ['admin', 'admin'],
    ['operator', 'operator'],
    ['Owner con la maiuscola', 'Owner'],
    ['vuoto', ''],
    ['assente', undefined],
    ['un numero', 1],
    ['un array', ['owner']],
  ])('ACC-020: un ruolo %s è rifiutato con INVALID_ROLE, anche se l’email è valida', (_label, role) => {
    expect(checkInviteInput({ email: 'anna@negozio.it', role })).toEqual({ ok: false, code: 'INVALID_ROLE' });
  });

  it('ACC-020: con un ruolo valido un’email non valida è rifiutata con INVALID_EMAIL', () => {
    expect(checkInviteInput({ email: 'non-una-email', role: 'manager' })).toEqual({ ok: false, code: 'INVALID_EMAIL' });
    expect(checkInviteInput({ email: undefined, role: 'owner' })).toEqual({ ok: false, code: 'INVALID_EMAIL' });
  });

  it('ACC-020: con il ruolo e l’email non validi il primo errore è il ruolo', () => {
    expect(checkInviteInput({ email: 'non-una-email', role: 'admin' })).toEqual({ ok: false, code: 'INVALID_ROLE' });
  });
});
