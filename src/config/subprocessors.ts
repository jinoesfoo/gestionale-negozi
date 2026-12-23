// I sub-responsabili del trattamento, pubblicati su /sub-responsabili del sito del prodotto (08 OPS-043 e OPS-047;
// OPS-T11, note del piano ed esiti dei [VERIFICA]). Il file non ha import. L'elenco è il modello di
// docs/legale/sub-responsabili.md (il blocco pubblicato deve restare uguale, tests/unit/config/subprocessors.test.ts),
// da far rivedere a un legale prima del lancio. Restano fuori Cloudflare (solo DNS, senza proxy: non vede i dati dei
// negozi), UptimeRobot e Telegram (solo indirizzi pubblici e avvisi, senza dati personali). Un sub-responsabile nuovo si
// aggiunge con la sua data e con l'avviso preventivo ai negozi dell'allegato alle condizioni (punto A.4).

/** Il trasferimento fuori dall'Unione europea: paese e base giuridica. */
export interface SubprocessorTransfer {
  readonly country: string;
  readonly basis: string;
}

export interface Subprocessor {
  readonly id: string;
  /** La società. */
  readonly name: string;
  readonly service: string;
  /** La sede della società. */
  readonly location: string;
  readonly country: string;
  /** null se i dati restano nell'Unione europea. */
  readonly transfer: SubprocessorTransfer | null;
  /** La data di aggiunta all'elenco, AAAA-MM-GG. */
  readonly addedOn: string;
}

const FIRST_PUBLICATION = '2026-12-23';

const US_TRANSFER: SubprocessorTransfer = {
  country: 'Stati Uniti',
  basis: 'Data Privacy Framework UE-USA e clausole contrattuali tipo della Commissione europea (decisione 2021/914)',
};

export const SUBPROCESSORS: readonly Subprocessor[] = [
  {
    id: 'hostinger',
    name: 'Hostinger International Ltd',
    service: 'Server virtuali (VPS) su cui girano la piattaforma e il database, nel centro dati di Vilnius (Lituania)',
    location: 'Larnaca',
    country: 'Cipro',
    transfer: null,
    addedOn: FIRST_PUBLICATION,
  },
  {
    id: 'hetzner-archivio',
    name: 'Hetzner Online GmbH',
    service: 'Archivio dei backup cifrati e dei file dei negozi, nel centro dati di Falkenstein (Germania)',
    location: 'Gunzenhausen',
    country: 'Germania',
    transfer: null,
    addedOn: FIRST_PUBLICATION,
  },
  {
    id: 'hetzner-specchio',
    name: 'Hetzner Online GmbH',
    service: 'Copia specchio dei backup cifrati, nel centro dati di Norimberga (Germania)',
    location: 'Gunzenhausen',
    country: 'Germania',
    transfer: null,
    addedOn: FIRST_PUBLICATION,
  },
  {
    id: 'brevo',
    name: 'Brevo SAS',
    service: 'Invio delle email del servizio (inviti, avvisi di sicurezza e di pagamento)',
    location: 'Parigi',
    country: 'Francia',
    transfer: null,
    addedOn: FIRST_PUBLICATION,
  },
  {
    id: 'stripe',
    name: 'Stripe, LLC',
    service: 'Pagamento degli abbonamenti e portale dei pagamenti (dati della carta, email e dati di fatturazione)',
    location: 'South San Francisco',
    country: 'Stati Uniti',
    transfer: US_TRANSFER,
    addedOn: FIRST_PUBLICATION,
  },
  {
    id: 'sentry',
    name: 'Functional Software, Inc. (Sentry)',
    service:
      'Raccolta degli errori dell’applicazione, senza dati personali, con gli eventi conservati nell’Unione europea (Francoforte)',
    location: 'San Francisco',
    country: 'Stati Uniti',
    transfer: US_TRANSFER,
    addedOn: FIRST_PUBLICATION,
  },
  {
    id: 'github',
    name: 'GitHub, Inc.',
    service: 'Codice sorgente e immagini della piattaforma, con nessun dato dei negozi',
    location: 'San Francisco',
    country: 'Stati Uniti',
    transfer: US_TRANSFER,
    addedOn: FIRST_PUBLICATION,
  },
  {
    id: 'openapi',
    name: 'Openapi SpA',
    service: 'Invio e ricezione delle fatture elettroniche tramite il Sistema di Interscambio (SDI)',
    location: 'Roma',
    country: 'Italia',
    transfer: null,
    addedOn: FIRST_PUBLICATION,
  },
];
