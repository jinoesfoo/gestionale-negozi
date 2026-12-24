// COL-T01: la sezione «COL-T01» di «Strumenti sull'host» in infra/README.md (09 C19; COL-T01, note del piano): k6 nella
// versione fissata, dal pacchetto .deb ufficiale con la sua impronta SHA-256 e `apt-mark hold`, sul modello di rclone;
// la riga temporanea AUTH_RATE_LIMIT_TEST_ALLOW_IP di app.env di produzione, che si toglie nel passaggio alle chiavi reali.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const README = readFileSync('infra/README.md', 'utf8');

/** Il testo della sottosezione «### COL-T01» di «## Strumenti sull'host», fino al titolo successivo di livello 2 o 3. */
function colT01Section(): string {
  const host = README.indexOf("## Strumenti sull'host");
  expect(host, "la sezione «Strumenti sull'host»").toBeGreaterThanOrEqual(0);
  const start = README.indexOf('### COL-T01', host);
  expect(start, 'la sottosezione «COL-T01»').toBeGreaterThan(host);
  const rest = README.slice(start + '### COL-T01'.length);
  const next = rest.search(/^#{2,3} /m);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('COL-T01: README, sezione «COL-T01»', () => {
  it('COL-T01: niente più segnaposto «Da scrivere in COL-T01»', () => {
    expect(colT01Section()).not.toContain('_Da scrivere in COL-T01:_');
  });

  it('COL-T01: k6 2.4.0 dal pacchetto .deb ufficiale di GitHub, con impronta SHA-256, controllo e blocco degli aggiornamenti', () => {
    const section = colT01Section();
    expect(section).toContain('https://github.com/grafana/k6/releases/download/v2.4.0/k6-v2.4.0-linux-amd64.deb');
    expect(section).toMatch(/\b[0-9a-f]{64}\b/);
    expect(section).toContain('sha256sum');
    expect(section).toContain('sudo apt-mark hold k6');
    expect(section).toMatch(/k6 version/);
  });

  it('COL-T01: la riga AUTH_RATE_LIMIT_TEST_ALLOW_IP di app.env di produzione, come leggere l’indirizzo e quando si toglie', () => {
    const section = colT01Section();
    expect(section).toContain('AUTH_RATE_LIMIT_TEST_ALLOW_IP');
    expect(section).toMatch(/chiavi (Stripe )?reali/);
    expect(section).toContain('check-env-app.sh');
  });
});
