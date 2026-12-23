// Condizioni del servizio che il titolare accetta (08 OPS-047 e OPS-048; 03 ACC-021; ACC-T06, punto (3) del piano;
// OPS-T11, note del piano). Il file non ha import: lo legge anche tests/fixtures/shops.ts con un percorso relativo
// (piano (7)(d) di ACC-T06). Il testo è il modello di docs/legale/condizioni-del-servizio.md, ancora da far rivedere a un
// legale prima del lancio (OPS-047, [VERIFICA]): il blocco pubblicato del modello deve restare uguale a questo testo
// (tests/unit/config/terms-final.test.ts). Il fornitore (nome e partita IVA) non sta nel testo: lo mostrano le pagine,
// da platform.invoicing.issuer. Una versione nuova (la data del testo) chiede di nuovo l'accettazione a ogni negozio:
// finché un titolare non accetta, il gestionale porta alla pagina /n/<slug>/condizioni (OPS-048).

/** Una clausola da accettare una per una (artt. 1341-1342 c.c.): id stabile, salvato in terms_acceptances.clauses. */
export interface TermsClause {
  readonly id: string;
  readonly text: string;
}

/** Una sezione del testo: titolo e paragrafi. */
export interface TermsSection {
  readonly title: string;
  readonly paragraphs: readonly string[];
}

export interface Terms {
  /** La versione corrente, la data del testo AAAA-MM-GG: si salva in terms_acceptances.version. */
  readonly version: string;
  readonly title: string;
  /** Il testo a sezioni; l'accordo sul trattamento dei dati è l'allegato, dalla sezione «Allegato» in poi. */
  readonly sections: readonly TermsSection[];
  /** Tutto il testo delle sezioni, un paragrafo per blocco separato da una riga vuota. */
  readonly text: string;
  /** Il titolo dell'elenco delle clausole da approvare una per una. */
  readonly clausesTitle: string;
  readonly clauses: readonly TermsClause[];
}

const SECTIONS: readonly TermsSection[] = [
  {
    title: '1. Oggetto e parti',
    paragraphs: [
      'Queste condizioni regolano l’uso della piattaforma: il gestionale, i moduli e il sito del negozio, offerti in abbonamento dal fornitore indicato in questa pagina al negozio che si registra (il cliente).',
      'Il servizio è riservato a imprese e professionisti: chi accetta le condizioni dichiara di farlo per la propria attività e di avere il potere di impegnare il negozio. Le norme sui contratti dei consumatori non si applicano.',
      'Le condizioni si accettano con la registrazione o con la pagina delle condizioni del gestionale, dal titolare del negozio. L’allegato sul trattamento dei dati fa parte delle condizioni.',
    ],
  },
  {
    title: '2. Account, ruoli e sicurezza',
    paragraphs: [
      'Il titolare invita gli altri utenti del negozio e ne sceglie il ruolo (titolare, responsabile, contabile). Il cliente risponde di quello che fanno i suoi utenti nel gestionale.',
      'Ogni utente custodisce le proprie credenziali e il proprio fattore di accesso (passkey, app di autenticazione, telefono di recupero) e avvisa subito il fornitore se sospetta un accesso non autorizzato.',
      'Il gestionale tiene un registro delle azioni degli utenti del negozio, consultabile dal titolare, per la sicurezza e per la ricostruzione degli eventi.',
    ],
  },
  {
    title: '3. Prezzi, pagamento e fatture',
    paragraphs: [
      'I prezzi dei piani e dei moduli sono quelli pubblicati sul sito del prodotto al momento dell’acquisto, mensili e IVA esclusa, se dovuta. Il pagamento è anticipato, con addebito automatico ogni mese tramite Stripe, fino al recesso.',
      'Il fornitore emette le fatture elettroniche tramite il Sistema di Interscambio con i dati fiscali che il cliente inserisce nel gestionale; il cliente li tiene aggiornati e ne risponde.',
      'Se un pagamento non va a buon fine, il gestionale lo segnala a tutti gli utenti e il fornitore avvisa il titolare per email: il cliente ha 7 giorni di tolleranza per pagare, poi il servizio è sospeso come descritto al punto 7.',
      'Un cambio di prezzo vale dal rinnovo successivo e il fornitore lo comunica per email almeno 30 giorni prima; il cliente può recedere prima che entri in vigore.',
    ],
  },
  {
    title: '4. Dati del negozio, esportazione e conservazione',
    paragraphs: [
      'I dati che il cliente inserisce nel gestionale (articoli, clienti, movimenti, documenti) restano del cliente. Il fornitore li tratta solo per erogare il servizio, come responsabile del trattamento, secondo l’allegato.',
      'Il titolare e il contabile possono scaricare in ogni momento l’esportazione completa dei dati del negozio dal gestionale, in formati aperti.',
      'La conservazione dei documenti fiscali e contabili del negozio, per dieci anni come chiede la legge, resta a carico del cliente, che la fa con l’esportazione o con i propri strumenti: la piattaforma non è un sistema di conservazione a norma.',
    ],
  },
  {
    title: '5. Disponibilità del servizio e backup',
    paragraphs: [
      'Il fornitore fa il possibile per tenere il servizio disponibile senza interruzioni, ma non garantisce un livello di disponibilità minimo. Gli interventi di manutenzione programmata si fanno, se possibile, fuori dall’orario di apertura dei negozi.',
      'Il fornitore fa ogni giorno un backup cifrato dei dati, conservato in un archivio separato nell’Unione europea, e ne prova il ripristino ogni mese.',
    ],
  },
  {
    title: '6. Responsabilità',
    paragraphs: [
      'Il fornitore risponde dei danni causati da dolo o colpa grave. Per gli altri casi la responsabilità del fornitore è limitata ai danni diretti e, in totale, a quanto il cliente ha pagato nei 12 mesi precedenti l’evento; sono esclusi il mancato guadagno, la perdita di avviamento e i danni indiretti.',
      'Il fornitore non risponde delle interruzioni dovute a cause fuori dal suo controllo, come guasti dei fornitori di rete o di energia, né dei dati inseriti in modo errato dagli utenti del negozio.',
    ],
  },
  {
    title: '7. Sospensione e chiusura del negozio',
    paragraphs: [
      'Finiti i 7 giorni di tolleranza senza pagamento, il negozio è sospeso: gli utenti possono consultare i dati ma non modificarli, salvo i moduli che il piano indica come sempre disponibili. Dopo 60 giorni di sospensione il fornitore annulla l’abbonamento e chiude il negozio.',
      'Il fornitore può sospendere o chiudere il negozio anche in caso di uso illecito del servizio o di grave violazione di queste condizioni, con un avviso al titolare quando la situazione lo permette.',
      'Un negozio in prova senza abbonamento, inattivo per 60 giorni, viene chiuso; il fornitore avvisa i titolari 7 giorni prima.',
      'Dopo la chiusura, per 30 giorni titolari e contabili possono solo scaricare l’esportazione dei dati; il fornitore li avvisa 3 giorni prima della cancellazione. Alla scadenza i dati del negozio sono cancellati come descritto nell’allegato.',
    ],
  },
  {
    title: '8. Durata e recesso',
    paragraphs: [
      'L’abbonamento dura un mese e si rinnova da solo. Il cliente può recedere in ogni momento annullando l’abbonamento dal portale dei pagamenti del gestionale: il recesso ha effetto alla fine del mese già pagato, senza rimborsi per il periodo in corso.',
      'Il fornitore può recedere con un preavviso di almeno 30 giorni, comunicato per email ai titolari, senza addebiti per il periodo successivo.',
    ],
  },
  {
    title: '9. Modifiche alle condizioni',
    paragraphs: [
      'Il fornitore può modificare queste condizioni pubblicando una versione nuova, con la sua data. La versione nuova vale per il negozio dopo che un titolare l’ha accettata dalla pagina delle condizioni del gestionale; fino ad allora il gestionale resta bloccato, salvo il portale dei pagamenti, da cui il cliente può sempre recedere.',
      'Se non accetta la versione nuova, il cliente può recedere come al punto 8 e chiedere all’assistenza l’esportazione dei suoi dati.',
    ],
  },
  {
    title: '10. Legge applicabile, foro e comunicazioni',
    paragraphs: [
      'Il contratto è regolato dalla legge italiana. Per ogni controversia è competente in via esclusiva il foro di Roma.',
      'Le comunicazioni al cliente si fanno per email all’indirizzo dei titolari; quelle al fornitore all’indirizzo dell’assistenza indicato sul sito del prodotto.',
    ],
  },
  {
    title: 'Allegato: accordo sul trattamento dei dati (art. 28 GDPR)',
    paragraphs: [
      'Questo allegato, ai sensi dell’art. 28 del Regolamento (UE) 2016/679 (GDPR), regola il trattamento dei dati personali che il fornitore svolge per conto del cliente. Il cliente è titolare del trattamento dei dati del negozio; il fornitore ne è responsabile.',
    ],
  },
  {
    title: 'A.1 Oggetto, durata e categorie di dati',
    paragraphs: [
      'Il fornitore tratta i dati personali che il cliente e i suoi utenti inseriscono nel gestionale (dati dei clienti del negozio, dei suoi fornitori e dei suoi lavoratori, e le azioni degli utenti nel registro), solo per erogare il servizio e per la durata del contratto, più i tempi di cancellazione indicati al punto A.7.',
      'Il fornitore non usa i dati del negozio per finalità proprie e non li cede a terzi, salvo i sub-responsabili del punto A.4 e gli obblighi di legge.',
    ],
  },
  {
    title: 'A.2 Istruzioni e riservatezza',
    paragraphs: [
      'Il fornitore tratta i dati solo secondo le istruzioni documentate del cliente, che sono queste condizioni e le scelte fatte nel gestionale, e lo avvisa se ritiene che un’istruzione violi la legge.',
      'Chi tratta i dati per conto del fornitore è vincolato alla riservatezza.',
    ],
  },
  {
    title: 'A.3 Misure di sicurezza',
    paragraphs: [
      'Il fornitore adotta misure tecniche e organizzative adeguate: separazione dei dati di ogni negozio nel database, cifratura delle connessioni e dei backup, accesso degli amministratori con passkey, registro delle azioni, backup giornalieri con prova di ripristino mensile, aggiornamenti di sicurezza.',
    ],
  },
  {
    title: 'A.4 Sub-responsabili',
    paragraphs: [
      'Il cliente autorizza il fornitore a servirsi dei sub-responsabili elencati nella pagina pubblica /sub-responsabili del sito del prodotto, con la sede, il servizio e l’eventuale trasferimento fuori dall’Unione europea con la sua base giuridica. Il fornitore impone a ciascuno obblighi di protezione dei dati equivalenti a questo allegato.',
      'Il fornitore dà avviso ai titolari, per email, almeno 30 giorni prima di aggiungere o sostituire un sub-responsabile. Il cliente può opporsi per motivi legati alla protezione dei dati; se non si trova una soluzione, può recedere senza penali prima che il cambio abbia effetto.',
    ],
  },
  {
    title: 'A.5 Violazioni dei dati',
    paragraphs: [
      'Il fornitore avvisa il cliente senza ingiustificato ritardo, e comunque entro 24 ore da quando ne ha conoscenza, di ogni violazione dei dati del negozio, con le informazioni disponibili per valutarla e per l’eventuale notifica al Garante, e lo aiuta nelle comunicazioni agli interessati.',
    ],
  },
  {
    title: 'A.6 Assistenza al cliente e verifiche',
    paragraphs: [
      'Il fornitore aiuta il cliente a rispondere alle richieste degli interessati (accesso, rettifica, cancellazione, portabilità), anzitutto con le funzioni del gestionale e con l’esportazione dei dati, e nelle valutazioni d’impatto quando servono.',
      'Il fornitore mette a disposizione del cliente le informazioni necessarie a dimostrare il rispetto di questo allegato e consente verifiche ragionevoli, concordate con un preavviso di almeno 30 giorni.',
    ],
  },
  {
    title: 'A.7 Fine del contratto: restituzione e cancellazione',
    paragraphs: [
      'Alla fine del contratto la restituzione dei dati avviene con l’esportazione, disponibile per 30 giorni dopo la chiusura del negozio. Poi il fornitore procede alla cancellazione dei dati del negozio dal database e dall’archivio dei file.',
      'I dati cancellati restano nei backup cifrati fino alla loro scadenza, al massimo circa 38 giorni, e nella copia specchio dei backup fino a circa 46 giorni dopo la scadenza del backup, in tutto fino a circa 84 giorni dalla cancellazione, senza essere usati. Fanno eccezione le fatture che il fornitore ha emesso al cliente, che il fornitore conserva 10 anni per i propri obblighi fiscali.',
    ],
  },
];

export const TERMS: Terms = {
  version: '2026-12-23',
  title: 'Condizioni del servizio',
  sections: SECTIONS,
  text: SECTIONS.map((section) => [section.title, ...section.paragraphs].join('\n\n')).join('\n\n'),
  clausesTitle:
    'Clausole da approvare specificamente (artt. 1341 e 1342 del codice civile): il titolare le approva una per una',
  clauses: [
    {
      id: 'limitazione-responsabilita',
      text: 'Approvo il punto 6, sulla limitazione della responsabilità del fornitore.',
    },
    {
      id: 'sospensione-chiusura',
      text: 'Approvo il punto 7, sulla sospensione e sulla chiusura del negozio, e il punto 9, sul blocco del gestionale fino all’accettazione delle condizioni nuove.',
    },
    {
      id: 'recesso',
      text: 'Approvo il punto 8, sulla durata, sul rinnovo automatico e sul recesso, senza rimborsi per il periodo in corso.',
    },
    {
      id: 'foro-competente',
      text: 'Approvo il punto 10, sul foro di Roma competente in via esclusiva.',
    },
  ],
};

/** L'esito del controllo delle clausole accettate (invito e pagina delle condizioni). */
export type TermsAcceptanceCheck = { ok: true; version: string; clauses: string[] } | { ok: false };

/**
 * Controlla il campo `terms` di invites/accept (OPS-048, ACC-021) e le caselle della pagina delle condizioni: un oggetto
 * con la versione corrente e un array con tutte le clausole di TERMS, senza clausole sconosciute né valori che non sono
 * stringhe (un id ripetuto non conta). Restituisce le clausole nell'ordine di TERMS, quello che si salva in
 * terms_acceptances.clauses.
 */
export function checkTermsAcceptance(value: unknown): TermsAcceptanceCheck {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false };
  const { version, clauses } = value as { version?: unknown; clauses?: unknown };
  if (version !== TERMS.version || !Array.isArray(clauses)) return { ok: false };
  const known = TERMS.clauses.map((clause) => clause.id);
  const given = new Set<string>();
  for (const clause of clauses as unknown[]) {
    if (typeof clause !== 'string' || !known.includes(clause)) return { ok: false };
    given.add(clause);
  }
  if (known.some((id) => !given.has(id))) return { ok: false };
  return { ok: true, version: TERMS.version, clauses: known };
}
