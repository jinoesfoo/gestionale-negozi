# Incidenti e violazioni dei dati

Procedura in caso di violazione dei dati personali (08 OPS-044; OPS-T11). Una violazione è un incidente di sicurezza che porta, anche per errore, alla distruzione, alla perdita, alla modifica, alla divulgazione o all'accesso non autorizzato di dati personali (art. 4, punto 12, GDPR). Per i dati dei negozi la piattaforma è **responsabile del trattamento**: avvisa i negozi, che sono titolari e decidono la notifica al Garante e agli interessati (allegato alle condizioni, punto A.5). Per i dati degli utenti della piattaforma e della fatturazione la piattaforma è **titolare**: notifica lei al Garante. I modelli legali sono in `docs/legale/` e vanno rivisti da un legale prima del lancio.

## Chi avvisare

1. **Subito, chi se ne accorge** (l'utente, l'amministratore della piattaforma, Claude in una sessione di lavoro) avvisa l'utente, che decide. Non si cancellano registri, container o file: servono a ricostruire che cosa è successo.
2. **Il legale**, se la violazione riguarda dati personali e non è chiaramente senza rischio.
3. **I titolari dei negozi coinvolti**, entro 24 ore (sezione «Notifica ai negozi»).
4. **Il Garante per la protezione dei dati personali**, entro 72 ore, per i dati di cui la piattaforma è titolare (sezione «Notifica al Garante»).
5. **I fornitori coinvolti** (Hostinger, Hetzner, Brevo, Stripe, Sentry, GitHub, Openapi, Cloudflare), se l'incidente parte da loro o passa da loro: con il loro modulo di sicurezza o di assistenza.

Recapiti: l'assistenza del sito del prodotto (`platform.supportEmail`); i titolari dei negozi dal pannello di amministrazione (pagina del negozio, membri con ruolo titolare); il Garante dalla procedura telematica del suo sito (www.garanteprivacy.it, «Notifica di una violazione dei dati personali»).

## Come valutare

Si annotano, man mano, in un documento fuori dal repository (le note possono contenere dati personali):

- **Quando**: ora in cui è successo, se si sa, e ora in cui ce ne si è accorti. I tempi delle notifiche partono da quando ce ne si è accorti.
- **Che cosa**: quali dati (account, dati dei negozi, fatturazione, backup, segreti), di quali negozi, quanti interessati, se i dati erano cifrati (i backup e la copia specchio sono cifrati; un segreto esposto va ruotato subito, «Rotazione dei segreti» di `infra/README.md`).
- **Come**: la causa, dai registri della piattaforma e del negozio, dai journal dei server e dai controlli di UptimeRobot e Sentry.
- **Rischio per le persone**: basso (dati cifrati con la chiave al sicuro, dati già pubblici), da notificare (dati leggibili finiti a terzi, account usati da altri), alto (dati di pagamento, credenziali, grandi numeri): con rischio alto si avvisano anche gli interessati.
- **Rimedi**: che cosa si è fatto per fermarla (chiave ruotata, accesso chiuso, server isolato) e che cosa si farà.

Ogni violazione, anche senza notifica, si annota nel registro delle violazioni (art. 33, paragrafo 5, GDPR), con la valutazione e le decisioni.

### Casi già noti

- **La prova di ripristino mensile** (`docs/verifiche/ripristino-mensile.md`, OPS-004) porta i dati reali dei negozi su una VPS usa e getta per alcune ore: la prima prova, l'11/12/2026, ha tenuto la VPS circa un giorno, notte compresa (nota di OPS-T01b). La VPS va distrutta subito dopo M10: i passi da M11 a M15 non la usano (M15 si fa dal terminale delle chiavi), e M16 controlla che non ci sia più e cancella la chiave temporanea. Se una VPS della prova non è stata distrutta, oppure la sua password o la chiave di sola lettura del bucket sono finite fuori dal gestore di password, è un incidente: si distrugge la VPS, si revoca la chiave, si valuta come sopra.
- **Un rilascio tornato indietro per `lock_timeout`** (codice PostgreSQL 55P03): se durante un'esportazione lunga una migrazione non ottiene un blocco entro 15 secondi, `migrate` esce con 1 e `deploy.sh` torna alla versione di prima con i container ancora accesi (nota di OPS-T08). Non è una violazione dei dati: il rilascio si rilancia a esportazione finita («Rilascio in produzione» di `infra/README.md`).
- **Un segreto mostrato in chat o in una schermata**: si ruota subito, anche se è solo una parte (come la Access key di `specchio-lettura` il 12/12/2026), e si annota.

## Notifica ai negozi

Entro 24 ore da quando ce ne si è accorti, per email a tutti i titolari dei negozi coinvolti (allegato alle condizioni, punto A.5). Se mancano informazioni, si manda quello che si sa e si completa dopo.

Modello:

> Oggetto: Violazione dei dati del negozio [nome del negozio]
>
> Gentile titolare,
>
> ti informiamo che il [data e ora] abbiamo rilevato un incidente di sicurezza che riguarda i dati del tuo negozio [nome] sulla piattaforma.
>
> Che cosa è successo: [descrizione breve].
> Quali dati: [categorie di dati e di interessati, numero approssimativo].
> Conseguenze probabili: [valutazione del rischio].
> Che cosa abbiamo fatto: [rimedi già presi] e che cosa faremo: [rimedi previsti].
>
> Come titolare del trattamento dei dati del negozio, valuta tu se notificare la violazione al Garante entro 72 ore da quando ne sei venuto a conoscenza, e se avvisare gli interessati. Ti aiutiamo con le informazioni che servono: rispondi a questa email o scrivi a [indirizzo dell'assistenza].
>
> [Nome del fornitore]

## Notifica al Garante

Per i dati di cui la piattaforma è titolare (utenti della piattaforma, fatturazione), entro 72 ore da quando ce ne si è accorti, se la violazione presenta un rischio per i diritti e le libertà delle persone. Si usa la procedura telematica del Garante. Oltre le 72 ore si notifica lo stesso, spiegando il ritardo.

Contenuto (art. 33, paragrafo 3, GDPR):

- natura della violazione, categorie e numero approssimativo di interessati e di registrazioni;
- nome e recapiti del titolare (il fornitore, `platform.invoicing.issuer`) e del punto di contatto;
- conseguenze probabili;
- misure adottate o proposte per porvi rimedio e attenuarne gli effetti.

Se il rischio è alto si avvisano anche gli interessati, con un linguaggio semplice: che cosa è successo, che cosa rischiano, che cosa possono fare (per esempio cambiare la password), come contattarci.

## Dopo l'incidente

- Si annota l'esito nel registro delle violazioni e, se è cambiato qualcosa (fornitori, procedure, tempi), nel registro dei trattamenti (`docs/legale/registro-dei-trattamenti.md`).
- Se la causa è nel codice o in una procedura, si apre un compito per correggerla.
