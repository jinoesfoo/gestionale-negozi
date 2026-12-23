// Gli indirizzi delle tre pagine pubbliche dei documenti legali sul sito del prodotto (08 OPS-047; OPS-T11, piano
// rivisto, «Nomi dei file»): le collegano la pagina dell'invito (su app) e /n/<slug>/condizioni (sul gestionale), che
// stanno su un altro host, quindi servono indirizzi assoluti. Con `localhost` quelli http con la porta 3000, come
// loginHosts di src/server/auth/host-endpoints.ts; altrimenti https sul dominio, in minuscolo.

const LOCAL_PORT = 3000;

export interface LegalLinks {
  terms: string;
  privacy: string;
  subprocessors: string;
}

/** Gli indirizzi di /condizioni, /privacy e /sub-responsabili per il dominio pubblico (PUBLIC_BASE_DOMAIN). */
export function legalLinks(publicBaseDomain: string): LegalLinks {
  const domain = publicBaseDomain.toLowerCase();
  const base = domain === 'localhost' ? `http://localhost:${LOCAL_PORT}` : `https://${domain}`;
  return {
    terms: `${base}/condizioni`,
    privacy: `${base}/privacy`,
    subprocessors: `${base}/sub-responsabili`,
  };
}

/** Gli indirizzi per PUBLIC_BASE_DOMAIN, letto quando serve (le pagine dell'invito e delle condizioni). */
export function currentLegalLinks(): LegalLinks {
  const domain = process.env.PUBLIC_BASE_DOMAIN;
  if (domain === undefined || domain === '') throw new Error('Manca PUBLIC_BASE_DOMAIN.');
  return legalLinks(domain);
}
