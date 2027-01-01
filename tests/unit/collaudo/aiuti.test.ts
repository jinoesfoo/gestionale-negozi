// COL-T01: gli aiuti puri del collaudo (tests/e2e/collaudo/support/): origini di produzione, lettura di .env.collaudo,
// scelta di una prova con -g, nomi del giro, indirizzi `+etichetta`, link e parti di testo delle email.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { platform } from '../../../src/config/platform';
import {
  COLLAUDO_VARIABLES,
  collaudoOrigins,
  hasGrepArgument,
  loadEnvFile,
  requireCollaudoVariable,
} from '../../e2e/collaudo/support/configurazione';
import {
  SHOP_KEYS,
  newGiro,
  newPassword,
  plusAddress,
  shopName,
  shopSlug,
  unreachableGmail,
} from '../../e2e/collaudo/support/indirizzi';
import { linkIn, normalizeSubject, textPartId } from '../../e2e/collaudo/support/posta';

// Vitest scrive BASE_URL='/' (la base di Vite) nell'ambiente: qui «senza BASE_URL» vuol dire vuota.
vi.stubEnv('BASE_URL', '');

/** NEG-001, come in src/server/admin/create-shop.ts. */
const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

describe('COL-T01: origini del collaudo', () => {
  it('COL-T01: senza BASE_URL il collaudo va in produzione, dal dominio di src/config/platform.ts', () => {
    const origins = collaudoOrigins(undefined);
    expect(origins.domain).toBe(platform.domain);
    expect(origins.app).toBe(`https://app.${platform.domain}`);
    expect(origins.admin).toBe(`https://admin.${platform.domain}`);
    expect(origins.product).toBe(`https://${platform.domain}`);
    expect(origins.shop('col1a2b3c-a')).toBe(`https://col1a2b3c-a.${platform.domain}`);
  });

  it('COL-T01: BASE_URL sostituisce il gestionale e da lì si ricavano le altre origini', () => {
    const origins = collaudoOrigins('https://app.esempio.it');
    expect(origins).toMatchObject({
      domain: 'esempio.it',
      app: 'https://app.esempio.it',
      admin: 'https://admin.esempio.it',
      product: 'https://esempio.it',
    });
  });

  it('COL-T01: BASE_URL che non è https://app.<dominio> si rifiuta', () => {
    for (const bad of ['http://app.esempio.it', 'https://esempio.it', 'https://app.esempio.it/n', 'non un indirizzo']) {
      expect(() => collaudoOrigins(bad), bad).toThrow(/BASE_URL/);
    }
  });
});

describe('COL-T01: .env.collaudo e -g', () => {
  it('COL-T01: loadEnvFile copia solo le variabili nominate, senza sostituire quelle già presenti, e ignora un file che manca', () => {
    const dir = mkdtempSync(join(tmpdir(), 'collaudo-env-'));
    const file = join(dir, '.env.collaudo');
    writeFileSync(file, 'COLLAUDO_IMAP_HOST=imap.esempio.it\nCOLLAUDO_IMAP_USER=prova@esempio.it\nALTRO=1\n');
    const target: Record<string, string | undefined> = { COLLAUDO_IMAP_USER: 'già@esempio.it' };
    loadEnvFile(file, COLLAUDO_VARIABLES, target);
    expect(target).toEqual({ COLLAUDO_IMAP_HOST: 'imap.esempio.it', COLLAUDO_IMAP_USER: 'già@esempio.it' });
    loadEnvFile(join(dir, 'manca'), COLLAUDO_VARIABLES, target);
    expect(Object.keys(target)).toHaveLength(2);
  });

  it('COL-T01: una variabile che manca dice di creare .env.collaudo, senza valori', () => {
    expect(() => requireCollaudoVariable('COLLAUDO_IMAP_PASSWORD', {})).toThrow(/\.env\.collaudo\.example/);
    expect(requireCollaudoVariable('COLLAUDO_IMAP_HOST', { COLLAUDO_IMAP_HOST: ' imap.esempio.it ' })).toBe(
      'imap.esempio.it',
    );
  });

  it('COL-T01: hasGrepArgument riconosce -g e --grep in tutte le forme, e nient’altro', () => {
    expect(hasGrepArgument(['node', 'playwright', 'test', '-c', 'playwright.config.collaudo.ts'])).toBe(false);
    expect(hasGrepArgument(['test', '-g', 'C08 @passo 1'])).toBe(true);
    expect(hasGrepArgument(['test', '--grep', 'C26'])).toBe(true);
    expect(hasGrepArgument(['test', '--grep=C26'])).toBe(true);
    expect(hasGrepArgument(['test', '-gC26'])).toBe(true);
    expect(hasGrepArgument(['test', '--grep-invert', 'x'])).toBe(false);
  });
});

describe('COL-T01: nomi del giro', () => {
  it('COL-T01: il giro ha 6 caratteri e gli slug dei negozi A, B, D ed E rispettano NEG-001', () => {
    const giro = newGiro(Date.UTC(2026, 11, 24, 12, 0, 0));
    expect(giro).toMatch(/^[a-z0-9]{6}$/);
    expect(newGiro(Date.UTC(2026, 11, 24, 12, 0, 1))).not.toBe(giro);
    expect(SHOP_KEYS).toEqual(['a', 'b', 'd', 'e']);
    for (const key of SHOP_KEYS) {
      expect(shopSlug(giro, key)).toMatch(SUBDOMAIN);
      expect(shopSlug(giro, key)).toBe(`col${giro}-${key}`);
      expect(platform.reservedSubdomains).not.toContain(shopSlug(giro, key));
    }
    expect(shopName(giro, 'a')).toBe(`Collaudo ${giro} A`);
    expect(() => shopSlug('NO', 'a')).toThrow();
  });

  it('COL-T01: plusAddress aggiunge l’etichetta alla casella di prova', () => {
    expect(plusAddress('Prova.Collaudo@gmail.com', 'col1a2b3c-titolare-a')).toBe(
      'prova.collaudo+col1a2b3c-titolare-a@gmail.com',
    );
    expect(() => plusAddress('prova+x@gmail.com', 'col1a2b3c-titolare-a')).toThrow(/«\+»/);
    expect(() => plusAddress('non-un-indirizzo', 'col1a2b3c-titolare-a')).toThrow();
    expect(() => plusAddress('prova@gmail.com', 'Etichetta Sbagliata')).toThrow();
  });

  it('COL-T01: le password generate sono lunghe e diverse; l’indirizzo di C27 non può esistere su Gmail', () => {
    const first = newPassword();
    expect(first.length).toBeGreaterThanOrEqual(20);
    expect(newPassword()).not.toBe(first);
    const unreachable = unreachableGmail();
    expect(unreachable).toMatch(/^[a-z0-9]+@gmail\.com$/);
    expect(unreachable.split('@')[0]!.length, 'Gmail ammette al più 30 caratteri').toBeGreaterThan(30);
  });
});

describe('COL-T01: email della casella di prova', () => {
  const text = [
    'Sei stato invitato a entrare nel negozio «Collaudo» su foondaco con il ruolo di Titolare.',
    'Per accettare apri il link qui sotto: vale 7 giorni e si usa una volta sola.',
    'https://app.foondaco.com/invito/AbC_123-xyz',
    'Pagina del negozio: https://app.foondaco.com/n/col1a2b3c-a',
  ].join('\n\n');

  it('COL-T01: linkIn prende il link che comincia con il prefisso, a fine paragrafo', () => {
    expect(linkIn(text, 'https://app.foondaco.com/invito/')).toBe('https://app.foondaco.com/invito/AbC_123-xyz');
    expect(linkIn(`${text}\n\nhttps://app.foondaco.com/invito/AbC_123-xyz`, 'https://app.foondaco.com/invito/')).toBe(
      'https://app.foondaco.com/invito/AbC_123-xyz',
    );
  });

  it('COL-T01: senza il link, l’errore elenca solo gli host, mai i link con i token', () => {
    const tracked = 'Apri: https://r.mail-tracker.example/c/SEGRETO123';
    expect(() => linkIn(tracked, 'https://app.foondaco.com/invito/')).toThrow(/r\.mail-tracker\.example/);
    expect(() => linkIn(tracked, 'https://app.foondaco.com/invito/')).not.toThrow(/SEGRETO123/);
    expect(() =>
      linkIn('https://app.foondaco.com/invito/a https://app.foondaco.com/invito/b', 'https://app.foondaco.com/invito/'),
    ).toThrow(/2 link diversi/);
  });

  it('COL-T01: textPartId trova la parte di solo testo, anche dentro multipart/mixed, e salta gli allegati', () => {
    expect(textPartId({ type: 'text/plain' })).toBe('1');
    expect(textPartId({ type: 'text/html' })).toBeUndefined();
    expect(
      textPartId({
        type: 'multipart/alternative',
        childNodes: [
          { part: '1', type: 'text/plain' },
          { part: '2', type: 'text/html' },
        ],
      }),
    ).toBe('1');
    expect(
      textPartId({
        type: 'multipart/mixed',
        childNodes: [
          { part: '1', type: 'text/plain', disposition: 'attachment' },
          {
            part: '2',
            type: 'multipart/alternative',
            childNodes: [
              { part: '2.1', type: 'TEXT/PLAIN' },
              { part: '2.2', type: 'text/html' },
            ],
          },
        ],
      }),
    ).toBe('2.1');
  });

  it('COL-T01: normalizeSubject uniforma gli spazi', () => {
    expect(normalizeSubject('  Invito a  Collaudo\n su foondaco ')).toBe('Invito a Collaudo su foondaco');
  });
});
