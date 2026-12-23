// I documenti di procedura di OPS-T11, letti come testo (08 OPS-009, OPS-044, OPS-046; note del piano e piano rivisto
// di OPS-T11; note di OPS-T01b del 12 e 14/12/2026 e di OPS-T08 sul rilascio tornato indietro):
// - infra/INCIDENTI.md: chi avvisare, come valutare, modelli di notifica ai negozi entro 24 ore e al Garante entro 72
//   ore; la prova di ripristino mensile (dati reali sulla VPS usa e getta per alcune ore, VPS distrutta subito dopo M10);
//   il rilascio tornato indietro per lock_timeout (55P03), scritto anche in «Rilascio in produzione» del README;
// - infra/RIPRISTINO.md: la ricostruzione da zero (preparazione come FON-T07a, DNS, Caddy, pgBackRest --type=default,
//   file di ambiente dalla copia fuori linea, lo SHA dell'ultimo rilascio v*, /api/health/deep, IPv6 statico, tempo
//   misurato, ogni 6 mesi con C23 e obiettivo sotto le 4 ore) e la sezione della prova sulla VPS usa e getta (curl
//   --resolve, ambiente di prova di Let's Encrypt, credenziali S3 di sola lettura, WAL spenti, pgbackrest-init che esce
//   subito, nessun worker, il file compose di prova, i record TXT temporanei, eseguita dall'utente);
// - infra/README.md, «Rotazione dei segreti», sottosezione OPS-T11: ogni segreto di OPS-009, l'ultimo passo
//   «aggiorna la copia fuori linea» e la data dell'ultimo aggiornamento; il token GHCR in uso con la scadenza;
// - docs/verifiche/ripristino-mensile.md, M11 con -o ServerAliveInterval=30.
// In fase test INCIDENTI.md e RIPRISTINO.md mancano e la sottosezione del README è il segnaposto: i test falliscono
// alla lettura o sulle asserzioni.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const compact = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Il testo della sezione con il titolo dato (riga intera, con i #), fino al titolo successivo di livello uguale o più alto. */
function section(markdown: string, heading: string): string {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) throw new Error(`manca la sezione «${heading}»`);
  const level = /^#+/.exec(heading)?.[0].length ?? 0;
  const end = lines.findIndex(
    (line, index) => index > start && /^#+ /.test(line) && (/^#+/.exec(line)?.[0].length ?? 0) <= level,
  );
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

/** I titoli di sezione del documento. */
const headings = (markdown: string) =>
  markdown
    .split('\n')
    .filter((line) => /^#{1,4} /.test(line))
    .join('\n');

describe('infra/INCIDENTI.md (OPS-044)', () => {
  const text = () => read('infra/INCIDENTI.md');

  it('OPS-044: ha le sezioni chi avvisare, come valutare e i modelli di notifica ai negozi e al Garante', () => {
    const titles = headings(text());
    expect(titles).toMatch(/chi avvisare/i);
    expect(titles).toMatch(/come valutare/i);
    expect(titles).toMatch(/notifica ai negozi/i);
    expect(titles).toMatch(/notifica al Garante/i);
  });

  it('OPS-044: i negozi si avvisano entro 24 ore e il Garante entro 72 ore', () => {
    const all = compact(text());
    expect(all).toMatch(/24 ore/);
    expect(all).toMatch(/72 ore/);
    expect(all).toMatch(/Garante/);
    expect(
      compact(
        section(
          text(),
          headings(text())
            .split('\n')
            .find((line) => /notifica ai negozi/i.test(line))!,
        ),
      ),
    ).toMatch(/24 ore/);
    expect(
      compact(
        section(
          text(),
          headings(text())
            .split('\n')
            .find((line) => /notifica al Garante/i.test(line))!,
        ),
      ),
    ).toMatch(/72 ore/);
  });

  it('OPS-044 OPS-004: descrive la prova di ripristino mensile con i dati reali sulla VPS usa e getta per alcune ore e la VPS distrutta subito dopo M10', () => {
    const all = compact(text());
    expect(all).toMatch(/prova di ripristino/i);
    expect(all).toMatch(/alcune ore/i);
    expect(all).toMatch(/M10/);
    expect(all).toMatch(/distrutt/i);
    expect(all).not.toMatch(/pochi minuti/i);
  });

  it('OPS-044 OPS-031: il rilascio tornato indietro per lock_timeout (55P03) si rilancia a esportazione finita, anche in «Rilascio in produzione» del README', () => {
    const all = compact(text());
    expect(all).toMatch(/lock_timeout/);
    expect(all).toMatch(/55P03/);
    expect(all).toMatch(/esportazion/i);
    const release = compact(section(read('infra/README.md'), '### Rilascio in produzione (utente, con Claude)'));
    expect(release).toMatch(/55P03/);
    expect(release).toMatch(/lock_timeout/);
  });
});

describe('infra/RIPRISTINO.md (OPS-046)', () => {
  const text = () => read('infra/RIPRISTINO.md');

  it('OPS-046: la ricostruzione da zero ha la preparazione come FON-T07a, il DNS, Caddy, il ripristino con pgBackRest --type=default, i file di ambiente dalla copia fuori linea e la verifica con /api/health/deep', () => {
    const all = compact(text());
    expect(all).toMatch(/FON-T07a/);
    expect(all).toMatch(/DNS/);
    expect(all).toMatch(/Caddy/);
    expect(all).toMatch(/pgbackrest|pgBackRest/);
    expect(all).toContain('--type=default');
    expect(all).toMatch(/copia fuori linea/i);
    expect(all).toContain('/api/health/deep');
  });

  it('OPS-046: si rilascia lo SHA dell’ultimo rilascio v* (la versione in produzione), non l’ultimo tested-*', () => {
    const all = compact(text());
    expect(all).toMatch(/ultimo rilascio `?v\*`?/i);
    expect(all).not.toMatch(/(rilascia|rilasciare|si rilascia)[^.]{0,40}ultimo (tag )?`?tested-/i);
  });

  it('OPS-046 DOM-T02: prima del primo avvio di Caddy si controlla che la rotta IPv6 predefinita e l’indirizzo IPv6 globale siano statici', () => {
    const all = compact(text());
    expect(all).toMatch(/IPv6/);
    expect(all).toMatch(/static/i);
  });

  it('OPS-046: il tempo si misura a ogni prova; la prova si ripete ogni 6 mesi (C23) con obiettivo sotto le 4 ore', () => {
    const all = compact(text());
    expect(all).toMatch(/tempo misurato/i);
    expect(all).toMatch(/6 mesi/);
    expect(all).toMatch(/C23/);
    expect(all).toMatch(/4 ore/);
  });

  it('OPS-046: la sezione della prova sulla VPS usa e getta: curl --resolve, ambiente di prova di Let’s Encrypt, credenziali S3 di sola lettura, WAL spenti, pgbackrest-init che esce subito, nessun worker, il file compose di prova, i record TXT temporanei, eseguita dall’utente', () => {
    const titles = headings(text()).split('\n');
    const testHeading = titles.find((line) => /prova/i.test(line) && /usa e getta/i.test(line));
    expect(testHeading, 'una sezione della prova sulla VPS usa e getta').toBeDefined();
    const test = compact(section(text(), testHeading!));
    expect(test).toContain('curl --resolve');
    expect(test).toMatch(/ambiente di prova di Let.s Encrypt/i);
    expect(test).toMatch(/sola lettura/i);
    expect(test).toMatch(/WAL/);
    expect(test).toContain('archive_mode=off');
    expect(test).toContain('pgbackrest-init');
    expect(test).toMatch(/worker/i);
    expect(test).toContain('infra/compose.prova-ripristino.yml');
    expect(test).toMatch(/TXT/);
    expect(test).toMatch(/Fuori da GitHub/);
  });
});

describe('infra/README.md, «Rotazione dei segreti» (OPS-009)', () => {
  const rotation = () => section(read('infra/README.md'), '## Rotazione dei segreti');
  const own = () => section(rotation(), '### OPS-T11');

  it('OPS-009: la sottosezione OPS-T11 non è più il segnaposto', () => {
    expect(read('infra/README.md')).not.toContain('_Da scrivere in OPS-T11');
    expect(compact(own()).length).toBeGreaterThan(1500);
  });

  it('OPS-009: la procedura copre ogni segreto dell’elenco di OPS-009', () => {
    const text = compact(own());
    for (const secret of [
      '/srv/app/env/',
      'PGBACKREST_REPO1_CIPHER_PASS',
      'Cloudflare',
      'Stripe',
      'S3',
      'JOB_PAYLOAD_KEY',
      'SHOP_SECRETS_KEY',
      'SSH',
      'GHCR',
      'STRIPE_PORTAL_CONFIGURATION_ID',
    ]) {
      expect(text, secret).toContain(secret);
    }
  });

  it('OPS-009: con le proposte di OPS-T01b: la chiave nuova si prova prima di metterla nel file e prima di cancellare la vecchia, grep -v per cambiare una sola riga', () => {
    const text = compact(own());
    expect(text).toContain('grep -v');
    expect(text).toMatch(/prima di cancellare (la|quella) vecchia|prima di revocare (la|quella) vecchia/i);
  });

  it('OPS-009: l’ultimo passo numerato è «aggiorna la copia fuori linea», e la data dell’ultimo aggiornamento è annotata', () => {
    const steps = own()
      .split('\n')
      .filter((line) => /^\d+\. /.test(line));
    expect(steps.length).toBeGreaterThan(2);
    expect(steps.at(-1)).toMatch(/aggiorna la copia fuori linea/i);
    expect(own()).toMatch(/Ultimo aggiornamento della copia fuori linea: \d{2}\/\d{2}\/\d{4}/);
  });

  it('OPS-009: «Accesso a GHCR dai server» annota il token in uso e la sua scadenza, e la rotazione prova il token nuovo prima di sostituire il file', () => {
    const ghcr = section(read('infra/README.md'), '## Accesso a GHCR dai server (FON-T07a)');
    expect(ghcr).toContain('ghcr-server-20261211');
    expect(ghcr).toContain('10/12/2027');
    const rotate = compact(section(ghcr, '### Rotazione del token'));
    expect(rotate).toMatch(/prima di sostituire/i);
    expect(rotate).toMatch(/aggiorna la copia fuori linea/i);
  });
});

describe('docs/verifiche/ripristino-mensile.md (OPS-004, nota di OPS-T01b del 14/12/2026)', () => {
  it('OPS-004: M11 lancia check-mirror-sync.sh con -o ServerAliveInterval=30', () => {
    const m11 = read('docs/verifiche/ripristino-mensile.md')
      .split('\n')
      .find((line) => line.startsWith('| M11 |'));
    expect(m11).toContain('-o ServerAliveInterval=30 test bash /srv/app/infra/scripts/check-mirror-sync.sh');
  });
});
