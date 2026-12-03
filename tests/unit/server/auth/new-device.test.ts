import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { describeDevice, deviceHash, isDeviceId, KNOWN_DEVICE_COOKIE, newDeviceId } from '@/server/auth/new-device';

// Browser nuovi al login (03 ACC-005, §Plugin `sessionPolicy`; ACC-T04, nota (9) del piano e note della fase test (a) e
// (f)): src/server/auth/new-device.ts esporta il nome del cookie, l'identificativo casuale del browser (32 byte in
// base64url senza padding, 43 caratteri: un valore con un'altra forma vale come assente), il suo hash per known_logins
// (lo SHA-256 esadecimale della stringa, 00 §1) e il dispositivo approssimativo dell'email, ricavato con ua-parser-js
// 1.0.41 dai soli browser.name e os.name: «<browser> su <sistema>», con uno solo dei due quello, senza nessuno dei due
// «dispositivo sconosciuto». Le formule si confrontano con un oracolo calcolato qui, come fanno gli aiuti dei test
// d'integrazione (deviceHashOf di tests/fixtures/auth-flows.ts). I nomi restituiti da ua-parser-js 1.0.41 per gli
// user-agent di questa tabella sono stati controllati sulla versione installata.

const ID_FORM = /^[A-Za-z0-9_-]{43}$/;
const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex');

/** 32 byte noti in base64url: contiene anche `-` e `_`. */
const KNOWN_ID = Buffer.alloc(32, 0xfb).toString('base64url');
/** 32 byte a zero in base64url: 43 volte `A`. */
const ZERO_ID = Buffer.alloc(32).toString('base64url');

describe('identificativo del browser (__Host-known)', () => {
  it('ACC-005: il cookie del browser riconosciuto si chiama __Host-known', () => {
    expect(KNOWN_DEVICE_COOKIE).toBe('__Host-known');
  });

  it('ACC-005: newDeviceId dà 32 byte casuali in base64url senza padding, 43 caratteri, diversi a ogni chiamata', () => {
    const ids = Array.from({ length: 100 }, () => newDeviceId());
    for (const id of ids) {
      expect(id).toMatch(ID_FORM);
      const bytes = Buffer.from(id, 'base64url');
      expect(bytes, id).toHaveLength(32);
      expect(bytes.toString('base64url'), 'la stessa stringa ricodificata').toBe(id);
    }
    expect(new Set(ids).size, 'nessun identificativo ripetuto').toBe(ids.length);
  });

  it('ACC-005: isDeviceId accetta gli identificativi di newDeviceId e ogni stringa di 43 caratteri base64url', () => {
    for (const id of [newDeviceId(), newDeviceId(), randomBytes(32).toString('base64url'), KNOWN_ID, ZERO_ID]) {
      expect(isDeviceId(id), id).toBe(true);
    }
  });

  const base = KNOWN_ID;
  it.each([
    ['la stringa vuota', ''],
    ['42 caratteri', base.slice(1)],
    ['44 caratteri base64url, con un carattere in più alla fine', `${base}A`],
    ['44 caratteri base64url, con un carattere in più all’inizio', `A${base}`],
    ['il padding `=` dopo i 43 caratteri', `${base}=`],
    ['un `=` al posto dell’ultimo carattere', `${base.slice(0, 42)}=`],
    ['la forma base64 standard di 32 byte, con `+`, `/` e padding', Buffer.alloc(32, 0xfb).toString('base64')],
    ['un `+` (base64 standard)', `${base.slice(0, 42)}+`],
    ['un `/` (base64 standard)', `${base.slice(0, 42)}/`],
    ['un punto, come in un cookie firmato', `${base.slice(0, 42)}.`],
    ['uno spazio', `${base.slice(0, 42)} `],
    ['uno spazio iniziale', ` ${base.slice(1)}`],
    ['un carattere codificato per URL', `${base.slice(0, 40)}%2F`],
    ['un carattere non ASCII', `${base.slice(0, 42)}é`],
    ['un a capo finale', `${base}\n`],
  ])('ACC-005: isDeviceId rifiuta %s (un valore con un’altra forma vale come assente)', (_label, value) => {
    expect(isDeviceId(value)).toBe(false);
  });

  it('ACC-005 00§1: deviceHash è lo SHA-256 esadecimale della stringa dell’identificativo, il device_hash di known_logins', () => {
    for (const id of [newDeviceId(), randomBytes(32).toString('base64url'), KNOWN_ID]) {
      expect(deviceHash(id), id).toBe(sha256Hex(id));
      expect(deviceHash(id)).toMatch(/^[0-9a-f]{64}$/);
    }
    // Vettori fissi, calcolati una volta con lo SHA-256 della stringa (non dei 32 byte decodificati).
    expect(deviceHash(ZERO_ID)).toBe('0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a');
    expect(deviceHash(KNOWN_ID)).toBe('d11835ca7edbd11d612c89ccda97f8054dde4f78485ff5b589336e8bd9e35315');
  });
});

describe('dispositivo approssimativo dallo user-agent', () => {
  const CHROME_WINDOWS =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  const SAFARI_IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 ' +
    'Mobile/15E148 Safari/604.1';

  it.each([
    ['Chrome su Windows', CHROME_WINDOWS, 'Chrome su Windows'],
    ['Firefox su Linux', FIREFOX_LINUX, 'Firefox su Linux'],
    ['Safari su iPhone', SAFARI_IPHONE, 'Mobile Safari su iOS'],
  ])('ACC-005: lo user-agent di %s dà «<browser> su <sistema>», senza versioni', (_label, userAgent, expected) => {
    expect(describeDevice(userAgent)).toBe(expected);
  });

  it.each([
    ['solo il sistema', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Windows'],
    ['solo il browser', 'Firefox/133.0', 'Firefox'],
  ])('ACC-005: con %s riconosciuto la descrizione è quello solo', (_label, userAgent, expected) => {
    expect(describeDevice(userAgent)).toBe(expected);
  });

  it.each([
    ['uno user-agent senza browser né sistema riconoscibili', 'non-un-browser'],
    ['lo user-agent vuoto', ''],
    ['lo user-agent assente (undefined)', undefined],
    ['lo user-agent assente (null)', null],
  ])('ACC-005: con %s la descrizione è «dispositivo sconosciuto»', (_label, userAgent) => {
    expect(describeDevice(userAgent)).toBe('dispositivo sconosciuto');
  });
});
