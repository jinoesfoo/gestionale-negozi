// Test di carico della prova C19 (08 OPS-045; 09 C19; COL-T01, note del piano), per k6 sull'host del server di test.
// Claude lo copia con `scp tests/load/c19.js test:/home/deploy/c19.js` e lo lancia con `ssh test k6 run /home/deploy/c19.js`.
// Le credenziali dell'utente di carico le scrive l'utente in /srv/app/env/load-test.env (permessi 600, proprietario
// deploy), una per riga: LOAD_TEST_EMAIL, LOAD_TEST_PASSWORD, LOAD_TEST_TOTP_SECRET (il segreto in base32) e
// LOAD_TEST_SHOP (lo slug del negozio di prova). Lo script entra una volta sola, in setup(): password, poi il codice
// TOTP calcolato qui dal segreto (in JavaScript, senza moduli di k6 per la crittografia); i VU riusano i cookie della
// sessione, così il limite di accessi per IP di ACC-004 non si tocca. Nessun valore del file si stampa mai.
import { check, fail } from 'k6';
import http from 'k6/http';

const BASE = 'https://app.foondaco.it';
const CREDENTIALS_FILE = '/srv/app/env/load-test.env';
const PAGES = ['', '/membri', '/impostazioni', '/esporta'];

export const options = {
  scenarios: {
    gestionale: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 20 },
        { duration: '3m', target: 20 },
        { duration: '1m', target: 0 },
      ],
    },
  },
  thresholds: {
    'http_req_duration{kind:page}': ['p(95)<500'],
    'checks{kind:page}': ['rate>0.99'],
  },
};

/** Le righe NOME=valore del file delle credenziali (solo nel contesto iniziale: open() non vale altrove). */
const lines = open(CREDENTIALS_FILE).split('\n');
const credentials = {};
for (const line of lines) {
  const match = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (match !== null) credentials[match[1]] = match[2];
}

function required(name) {
  const value = credentials[name];
  if (value === undefined || value === '') fail(`Manca ${name} in ${CREDENTIALS_FILE}.`);
  return value;
}

// --- TOTP (RFC 6238, SHA-1, 6 cifre, passi di 30 secondi) ---
function sha1(bytes) {
  const words = [];
  const length = bytes.length;
  const padded = bytes.slice();
  padded.push(0x80);
  while (padded.length % 64 !== 56) padded.push(0);
  const bits = length * 8;
  for (let shift = 56; shift >= 0; shift -= 8)
    padded.push(shift >= 32 ? Math.floor(bits / 2 ** shift) & 0xff : (bits >>> shift) & 0xff);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const at = offset + i * 4;
      words[i] = ((padded[at] << 24) | (padded[at + 1] << 16) | (padded[at + 2] << 8) | padded[at + 3]) >>> 0;
    }
    for (let i = 16; i < 80; i += 1) {
      const value = words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16];
      words[i] = ((value << 1) | (value >>> 31)) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f;
      let k;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + (f >>> 0) + e + k + words[i]) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const digest = [];
  for (const h of [h0, h1, h2, h3, h4]) digest.push((h >>> 24) & 0xff, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff);
  return digest;
}

function hmacSha1(key, message) {
  let block = key.length > 64 ? sha1(key) : key.slice();
  while (block.length < 64) block.push(0);
  const inner = sha1(block.map((byte) => byte ^ 0x36).concat(message));
  return sha1(block.map((byte) => byte ^ 0x5c).concat(inner));
}

function base32Decode(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = text.toUpperCase().replace(/[\s=]/g, '');
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error('Il segreto TOTP non è in base32.');
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return bytes;
}

function totp(secret, now) {
  let counter = Math.floor(now / 30000);
  const message = [];
  for (let i = 0; i < 8; i += 1) {
    message.unshift(counter % 256);
    counter = Math.floor(counter / 256);
  }
  const hash = hmacSha1(base32Decode(secret), message);
  const offset = hash[19] & 0x0f;
  const code =
    (((hash[offset] & 0x7f) << 24) | (hash[offset + 1] << 16) | (hash[offset + 2] << 8) | hash[offset + 3]) % 1000000;
  return String(code).padStart(6, '0');
}
// --- fine TOTP ---

const JSON_POST = { headers: { 'content-type': 'application/json', origin: BASE }, tags: { kind: 'login' } };

/** Un accesso solo: password, poi il codice TOTP; restituisce i cookie della sessione per i VU. */
export function setup() {
  const signIn = http.post(
    `${BASE}/api/auth/sign-in/email`,
    JSON.stringify({ email: required('LOAD_TEST_EMAIL'), password: required('LOAD_TEST_PASSWORD'), rememberMe: false }),
    JSON_POST,
  );
  if (signIn.status !== 200) fail(`Accesso con la password non riuscito: stato ${signIn.status}.`);
  const verify = http.post(
    `${BASE}/api/auth/two-factor/verify-totp`,
    JSON.stringify({ code: totp(required('LOAD_TEST_TOTP_SECRET'), Date.now()) }),
    JSON_POST,
  );
  if (verify.status !== 200) fail(`Codice TOTP non accettato: stato ${verify.status}.`);
  const jar = http.cookieJar().cookiesForURL(`${BASE}/`);
  const cookie = Object.keys(jar)
    .map((name) => `${name}=${jar[name][0]}`)
    .join('; ');
  if (!cookie.includes('session_token')) fail('Dopo il codice TOTP manca il cookie della sessione.');
  return { cookie, shop: required('LOAD_TEST_SHOP') };
}

export default function visitPages(data) {
  for (const path of PAGES) {
    const response = http.get(`${BASE}/n/${data.shop}${path}`, {
      headers: { cookie: data.cookie },
      tags: { kind: 'page', name: `/n/<negozio>${path}` },
    });
    check(
      response,
      {
        'pagina del gestionale (200, nessun ritorno ad /accedi)': (r) => r.status === 200 && !r.url.includes('/accedi'),
      },
      { kind: 'page' },
    );
  }
}
