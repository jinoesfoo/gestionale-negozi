// Codici TOTP per i test (03 ACC-T03): RFC 6238 con HMAC-SHA1, 6 cifre e passo di 30 secondi, i valori del plugin
// twoFactor di Better Auth. Il segreto è quello del link otpauth:// restituito da /two-factor/enable, in base32 senza
// riempimento. Si calcola con il modulo crypto di Node, senza dipendenze.
import { createHmac } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PERIOD_SECONDS = 30;
const DIGITS = 6;

/** I byte di un testo base32 (maiuscole o minuscole, con o senza `=` finali). */
export function base32Decode(text: string): Buffer {
  const clean = text.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error('Carattere non base32 nel segreto TOTP.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Il segreto base32 di un link otpauth://totp/...?secret=... */
export function secretFromTotpUri(uri: string): string {
  const secret = new URL(uri).searchParams.get('secret');
  if (secret === null || secret === '') throw new Error('Il link otpauth:// non ha il parametro secret.');
  return secret;
}

/** Il codice TOTP del segreto base32 all'istante dato (millisecondi). */
export function totpCode(secretBase32: string, at: number = Date.now()): string {
  const counter = Math.floor(at / 1000 / PERIOD_SECONDS);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32Decode(secretBase32)).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/** Un codice sbagliato di sicuro: diverso da quelli delle finestre vicine a quella attuale. */
export function wrongTotpCode(secretBase32: string, at: number = Date.now()): string {
  const near = new Set([-1, 0, 1].map((step) => totpCode(secretBase32, at + step * PERIOD_SECONDS * 1000)));
  for (let candidate = 0; ; candidate += 1) {
    const code = String(candidate).padStart(DIGITS, '0');
    if (!near.has(code)) return code;
  }
}
