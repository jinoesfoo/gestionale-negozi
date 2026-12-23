// L'informativa privacy per gli utenti della piattaforma, pubblicata su /privacy del sito del prodotto (08 OPS-047;
// OPS-T11, note del piano e piano rivisto). Il file non ha import, come src/config/terms.ts. Il testo è il modello di
// docs/legale/informativa-privacy.md, ancora da far rivedere a un legale prima del lancio (OPS-047, [VERIFICA]): il
// blocco pubblicato del modello deve restare uguale a questo testo (tests/unit/config/privacy.test.ts). Il titolare del
// trattamento (nome e partita IVA) lo mostra la pagina, da platform.invoicing.issuer.

/** Una sezione del testo: titolo e paragrafi. */
export interface PrivacySection {
  readonly title: string;
  readonly paragraphs: readonly string[];
}

export interface PrivacyNotice {
  /** La data del testo, AAAA-MM-GG. */
  readonly version: string;
  readonly title: string;
  readonly sections: readonly PrivacySection[];
}

export const PRIVACY: PrivacyNotice = {
  version: '2026-12-23',
  title: 'Informativa sul trattamento dei dati personali',
  sections: [
    {
      title: '1. Chi tratta i dati e di chi',
      paragraphs: [
        'Questa informativa riguarda le persone che usano la piattaforma: i titolari, i responsabili e i contabili dei negozi, e chi si registra per aprire un negozio. Il titolare del trattamento è il fornitore indicato in questa pagina.',
        'I dati che i negozi inseriscono nel gestionale sui propri clienti, fornitori e lavoratori sono trattati dal fornitore per conto di ciascun negozio, come responsabile del trattamento: per quei dati il titolare è il negozio, e l’informativa la dà il negozio.',
      ],
    },
    {
      title: '2. Quali dati trattiamo',
      paragraphs: [
        'Dati dell’account: nome, indirizzo email, password conservata solo come impronta cifrata, chiavi pubbliche delle passkey, segreto dell’app di autenticazione e, se l’utente lo inserisce, un numero di telefono di recupero.',
        'Dati di uso e di sicurezza: le sessioni di accesso con indirizzo IP e tipo di browser, i tentativi di accesso non riusciti, le azioni registrate nel registro del negozio e nel registro della piattaforma.',
        'Dati di fatturazione del negozio: denominazione, partita IVA, codice fiscale, indirizzo, codice destinatario o PEC, piano e moduli acquistati, pagamenti, fatture emesse. I dati della carta li tratta Stripe: il fornitore non li vede.',
      ],
    },
    {
      title: '3. Perché li trattiamo e su quale base',
      paragraphs: [
        'Per erogare il servizio previsto dal contratto con il negozio: creare e proteggere l’account, far entrare gli utenti con il ruolo giusto, inviare le email del servizio (inviti, avvisi di sicurezza, avvisi di pagamento).',
        'Per obblighi di legge: emettere e conservare le fatture, rispondere alle richieste delle autorità.',
        'Per il legittimo interesse del fornitore alla sicurezza del servizio: il registro delle azioni, il blocco dei tentativi di accesso ripetuti, il controllo che una password non compaia fra quelle già divulgate (senza inviare la password), la raccolta degli errori dell’applicazione senza dati personali.',
        'Il numero di telefono di recupero serve solo per la verifica dell’identità quando l’utente chiede all’assistenza il recupero dell’accesso: non si usa per altri scopi.',
      ],
    },
    {
      title: '4. Per quanto tempo',
      paragraphs: [
        'I dati dell’account restano finché l’utente appartiene ad almeno un negozio. Gli indirizzi IP nel registro si cancellano dopo 90 giorni.',
        'Quando un negozio viene chiuso, i suoi dati restano scaricabili per 30 giorni e poi si cancellano, insieme agli utenti che non appartengono ad altri negozi. I dati cancellati restano nei backup cifrati fino alla loro scadenza, al massimo circa 38 giorni, e nella copia specchio dei backup fino a circa 46 giorni dopo la scadenza del backup, in tutto fino a circa 84 giorni dalla cancellazione.',
        'Le fatture che il fornitore ha emesso al negozio restano, come copia di riscontro, per 10 anni dopo la cancellazione del negozio, per gli obblighi fiscali del fornitore.',
      ],
    },
    {
      title: '5. A chi li comunichiamo',
      paragraphs: [
        'I dati sono trattati da fornitori che lavorano per noi come sub-responsabili (hosting, archivio dei backup, invio delle email, pagamenti, raccolta degli errori, fatturazione elettronica), elencati con la sede e il servizio nella pagina /sub-responsabili.',
        'Alcuni di loro (Stripe, Sentry, GitHub) sono società degli Stati Uniti: il trasferimento si basa sul Data Privacy Framework UE-USA e sulle clausole contrattuali tipo della Commissione europea. Gli altri trattano i dati nell’Unione europea.',
        'I dati non si vendono e non si usano per pubblicità.',
      ],
    },
    {
      title: '6. Cookie',
      paragraphs: [
        'La piattaforma usa solo i cookie tecnici necessari per l’accesso e per la sicurezza della sessione, senza cookie di profilazione o di statistica di terze parti.',
      ],
    },
    {
      title: '7. I tuoi diritti',
      paragraphs: [
        'Puoi chiedere l’accesso ai tuoi dati, la rettifica, la cancellazione, la limitazione, la portabilità e opporti ai trattamenti basati sul legittimo interesse, scrivendo all’assistenza indicata sul sito del prodotto. Molti dati li puoi vedere e cambiare da solo nella pagina Sicurezza del gestionale.',
        'Se ritieni che il trattamento non rispetti la legge, puoi proporre reclamo al Garante per la protezione dei dati personali (www.garanteprivacy.it).',
      ],
    },
  ],
};
