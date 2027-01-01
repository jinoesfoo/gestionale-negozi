// COL-T01, C19 (08 OPS-045): forma dello script k6 tests/load/c19.js (credenziali da /srv/app/env/load-test.env, un
// accesso solo in setup(), soglia p95 sotto 500 ms sulle pagine del gestionale, nessun valore stampato) e il suo calcolo
// del codice TOTP, confrontato con quello dei test (tests/fixtures/totp.ts).
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { totpCode } from '../../fixtures/totp';

const SCRIPT = readFileSync('tests/load/c19.js', 'utf8');

/** Le funzioni TOTP dello script, fra i due segni, eseguite in un contesto vuoto. */
function scriptTotp(): (secret: string, now: number) => string {
  const start = SCRIPT.indexOf('// --- TOTP');
  const end = SCRIPT.indexOf('// --- fine TOTP ---');
  expect(start, 'il segno di inizio del TOTP').toBeGreaterThanOrEqual(0);
  expect(end, 'il segno di fine del TOTP').toBeGreaterThan(start);
  return runInNewContext(`${SCRIPT.slice(start, end)}\ntotp;`) as (secret: string, now: number) => string;
}

describe('COL-T01: script k6 di C19', () => {
  it('OPS-045: legge le credenziali dal file del server, entra una volta sola in setup() e misura le pagine del gestionale', () => {
    expect(SCRIPT).toContain("const CREDENTIALS_FILE = '/srv/app/env/load-test.env';");
    expect(SCRIPT).toContain('open(CREDENTIALS_FILE)');
    for (const name of ['LOAD_TEST_EMAIL', 'LOAD_TEST_PASSWORD', 'LOAD_TEST_TOTP_SECRET', 'LOAD_TEST_SHOP']) {
      expect(SCRIPT).toContain(`required('${name}')`);
    }
    expect(SCRIPT).toMatch(/export function setup\(\)/);
    expect(SCRIPT.match(/\/api\/auth\/sign-in\/email/g), 'un solo accesso con la password').toHaveLength(1);
    expect(SCRIPT.match(/\/api\/auth\/two-factor\/verify-totp/g), 'un solo codice TOTP').toHaveLength(1);
    expect(SCRIPT).toContain("'http_req_duration{kind:page}': ['p(95)<500']");
    expect(SCRIPT).toContain("const BASE = 'https://app.foondaco.it';");
  });

  it('OPS-045: nessuna stampa: niente console né valori delle credenziali nei messaggi', () => {
    expect(SCRIPT).not.toMatch(/console\./);
    for (const match of SCRIPT.matchAll(/fail\(`([^`]*)`\)/g)) {
      expect(match[1], 'i messaggi di fail nominano, non mostrano').not.toMatch(/\$\{(credentials|data|cookie|jar)/);
    }
  });

  it('OPS-045: il codice TOTP dello script coincide con quello dei test', () => {
    const totp = scriptTotp();
    const secrets = ['JBSWY3DPEHPK3PXP', 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U'];
    const times = [0, 59_000, 1_111_111_109_000, Date.UTC(2026, 11, 24, 9, 30, 15)];
    for (const secret of secrets) {
      for (const at of times) expect(totp(secret, at), `${secret} @ ${at}`).toBe(totpCode(secret, at));
    }
  });
});
