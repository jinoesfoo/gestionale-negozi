// L'elenco dei sub-responsabili in src/config/subprocessors.ts, da cui nasce la pagina pubblica /sub-responsabili
// (08 OPS-043 e OPS-047; OPS-T11, note del piano ed esiti dei [VERIFICA]): per ognuno id, nome (la società), servizio,
// sede, paese, trasferimento fuori dall'Unione europea (null, oppure paese e base giuridica) e data di aggiunta
// AAAA-MM-GG, la stessa per tutti (prima pubblicazione dell'elenco). I fornitori, nell'ordine: VPS (Hostinger), archivio
// S3 (Hetzner, Falkenstein), archivio specchio (Hetzner, Norimberga), email (Brevo), Stripe, Sentry, GitHub, fornitore
// SDI (Openapi). Trasferimenti negli Stati Uniti solo per Stripe, Sentry e GitHub, con il Data Privacy Framework e le
// clausole contrattuali tipo; Sentry con i dati degli eventi in UE; GitHub solo codice e immagini, senza dati dei
// negozi. Restano fuori Cloudflare, UptimeRobot e Telegram. Il blocco pubblicato di docs/legale/sub-responsabili.md è
// uguale all'elenco. In fase test il modulo manca: il file fallisce al caricamento.
import { describe, expect, it } from 'vitest';
import { SUBPROCESSORS } from '@/config/subprocessors';
import { isIsoDate, publishedBlock, repoFile, subprocessorsMarkdown } from './legal-text';

const byId = (id: string) => {
  const entry = SUBPROCESSORS.find((item) => item.id === id);
  if (entry === undefined) throw new Error(`manca ${id}`);
  return entry;
};

describe('SUBPROCESSORS', () => {
  it('OPS-043: elenca, nell’ordine, VPS, archivio S3, archivio specchio, email, Stripe, Sentry, GitHub e fornitore SDI', () => {
    expect(SUBPROCESSORS.map((entry) => entry.id)).toEqual([
      'hostinger',
      'hetzner-archivio',
      'hetzner-specchio',
      'brevo',
      'stripe',
      'sentry',
      'github',
      'openapi',
    ]);
    expect(byId('hostinger').name).toMatch(/Hostinger/);
    expect(byId('hetzner-archivio').name).toMatch(/Hetzner/);
    expect(byId('hetzner-specchio').name).toMatch(/Hetzner/);
    expect(byId('brevo').name).toMatch(/Brevo|Sendinblue/);
    expect(byId('stripe').name).toMatch(/Stripe/);
    expect(byId('sentry').name).toMatch(/Functional Software|Sentry/);
    expect(byId('github').name).toMatch(/GitHub/);
    expect(byId('openapi').name).toMatch(/Openapi/i);
  });

  it('OPS-043: ogni voce ha nome, servizio, sede e paese non vuoti e la stessa data di aggiunta AAAA-MM-GG', () => {
    for (const entry of SUBPROCESSORS) {
      for (const field of ['name', 'service', 'location', 'country'] as const) {
        expect(entry[field].trim(), `${entry.id}.${field}`).not.toBe('');
      }
      expect(isIsoDate(entry.addedOn), `${entry.id}.addedOn`).toBe(true);
    }
    expect(new Set(SUBPROCESSORS.map((entry) => entry.addedOn)).size).toBe(1);
  });

  it('OPS-043 OPS-047: trasferimenti fuori dall’Unione europea solo per Stripe, Sentry e GitHub, negli Stati Uniti, con il Data Privacy Framework e le clausole contrattuali tipo', () => {
    const withTransfer = SUBPROCESSORS.filter((entry) => entry.transfer !== null).map((entry) => entry.id);
    expect(withTransfer).toEqual(['stripe', 'sentry', 'github']);
    for (const id of withTransfer) {
      const transfer = byId(id).transfer!;
      expect(transfer.country, id).toBe('Stati Uniti');
      expect(transfer.basis, id).toMatch(/Data Privacy Framework/);
      expect(transfer.basis, id).toMatch(/clausole contrattuali tipo/i);
    }
  });

  it('OPS-043: l’archivio sta a Falkenstein e lo specchio a Norimberga; Sentry tiene gli eventi in UE; GitHub ha solo codice e immagini, senza dati dei negozi', () => {
    expect(byId('hetzner-archivio').service).toMatch(/Falkenstein/);
    expect(byId('hetzner-specchio').service).toMatch(/Norimberga/);
    expect(byId('sentry').service).toMatch(/Unione europea|UE|Francoforte/);
    expect(byId('github').service).toMatch(/codice/i);
    expect(byId('github').service).toMatch(/nessun dato dei negozi/i);
  });

  it('OPS-043: non elenca Cloudflare, UptimeRobot e Telegram', () => {
    const names = SUBPROCESSORS.map((entry) => `${entry.id} ${entry.name}`).join(' ');
    expect(names).not.toMatch(/Cloudflare|UptimeRobot|Telegram/i);
  });

  it('OPS-047: il blocco pubblicato di docs/legale/sub-responsabili.md è uguale all’elenco', () => {
    expect(publishedBlock(repoFile('docs/legale/sub-responsabili.md'))).toBe(subprocessorsMarkdown(SUBPROCESSORS));
  });
});
