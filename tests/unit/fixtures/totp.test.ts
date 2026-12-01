import { describe, expect, it } from 'vitest';
import { base32Decode, secretFromTotpUri, totpCode, wrongTotpCode } from '../../fixtures/totp';
import { RFC6238_SECRET_BASE32, RFC6238_VECTORS } from '../../fixtures/totp-vectors';

// Il calcolo dei codici TOTP usato dai test di ACC-T03 (tests/fixtures/totp.ts): prima di fidarsi dei test
// d'integrazione sul secondo fattore, il calcolo riproduce i vettori di RFC 6238.

describe('codici TOTP dei test', () => {
  it.each(RFC6238_VECTORS)(
    'ACC-008: al secondo $seconds il codice è $code (RFC 6238, appendice B)',
    ({ seconds, code }) => {
      expect(totpCode(RFC6238_SECRET_BASE32, seconds * 1000)).toBe(code);
    },
  );

  it('ACC-008: il segreto base32 si decodifica nei byte ASCII del vettore', () => {
    expect(base32Decode(RFC6238_SECRET_BASE32).toString('ascii')).toBe('12345678901234567890');
    expect(base32Decode(RFC6238_SECRET_BASE32.toLowerCase()).toString('ascii')).toBe('12345678901234567890');
  });

  it('ACC-008: il segreto si legge dal link otpauth:// e il codice sbagliato non vale in nessuna finestra vicina', () => {
    const uri = `otpauth://totp/Prova:utente%40prove.invalid?secret=${RFC6238_SECRET_BASE32}&issuer=Prova`;
    expect(secretFromTotpUri(uri)).toBe(RFC6238_SECRET_BASE32);
    const at = 1234567890 * 1000;
    const wrong = wrongTotpCode(RFC6238_SECRET_BASE32, at);
    for (const step of [-1, 0, 1]) expect(totpCode(RFC6238_SECRET_BASE32, at + step * 30_000)).not.toBe(wrong);
  });
});
