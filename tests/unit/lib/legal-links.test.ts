// I collegamenti alle tre pagine pubbliche dei documenti legali (08 OPS-047; OPS-T11, piano rivisto, «Nomi dei
// file»): legalLinks(PUBLIC_BASE_DOMAIN) in src/lib/legal-links.ts dà gli indirizzi assoluti del sito del prodotto,
// usati dalle pagine dell'invito (su app) e di /n/<slug>/condizioni (sul gestionale): con `localhost` quelli http con la
// porta 3000, come loginHosts di src/server/auth/host-endpoints.ts; altrimenti https sul dominio, minuscolo. In fase
// test il modulo manca: il file fallisce al caricamento.
import { describe, expect, it } from 'vitest';
import { legalLinks } from '@/lib/legal-links';

describe('legalLinks', () => {
  it('OPS-047: con localhost gli indirizzi http://localhost:3000 delle tre pagine', () => {
    expect(legalLinks('localhost')).toEqual({
      terms: 'http://localhost:3000/condizioni',
      privacy: 'http://localhost:3000/privacy',
      subprocessors: 'http://localhost:3000/sub-responsabili',
    });
  });

  it.each(['foondaco.com', 'foondaco.it', 'Foondaco.IT'])(
    'OPS-047: con il dominio %s gli indirizzi https del sito del prodotto',
    (domain) => {
      const base = `https://${domain.toLowerCase()}`;
      expect(legalLinks(domain)).toEqual({
        terms: `${base}/condizioni`,
        privacy: `${base}/privacy`,
        subprocessors: `${base}/sub-responsabili`,
      });
    },
  );
});
