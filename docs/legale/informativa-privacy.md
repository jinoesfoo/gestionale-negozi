# Informativa privacy per gli utenti della piattaforma (modello)

Questo è un **modello** da far rivedere a un legale prima del lancio (08 OPS-047, [VERIFICA: revisione del legale]). Il testo fra i due commenti qui sotto è quello pubblicato su `/privacy` del sito del prodotto: viene da `src/config/privacy.ts` e deve restare uguale (lo controlla `tests/unit/config/privacy.test.ts`). Il titolare del trattamento (nome, partita IVA, sede) lo mostra la pagina, da `platform.invoicing.issuer`.

L'informativa riguarda le persone che usano la piattaforma (titolari, responsabili e contabili dei negozi). Per i dati che i negozi inseriscono sui propri clienti, fornitori e lavoratori l'informativa la dà il negozio, titolare di quei dati; per i lavoratori c'è il modello `informativa-lavoratori.md`.

<!-- inizio del testo pubblicato -->

# Informativa sul trattamento dei dati personali

Versione 2026-12-23

## 1. Chi tratta i dati e di chi

Questa informativa riguarda le persone che usano la piattaforma: i titolari, i responsabili e i contabili dei negozi, e chi si registra per aprire un negozio. Il titolare del trattamento è il fornitore indicato in questa pagina.

I dati che i negozi inseriscono nel gestionale sui propri clienti, fornitori e lavoratori sono trattati dal fornitore per conto di ciascun negozio, come responsabile del trattamento: per quei dati il titolare è il negozio, e l’informativa la dà il negozio.

## 2. Quali dati trattiamo

Dati dell’account: nome, indirizzo email, password conservata solo come impronta cifrata, chiavi pubbliche delle passkey, segreto dell’app di autenticazione e, se l’utente lo inserisce, un numero di telefono di recupero.

Dati di uso e di sicurezza: le sessioni di accesso con indirizzo IP e tipo di browser, i tentativi di accesso non riusciti, le azioni registrate nel registro del negozio e nel registro della piattaforma.

Dati di fatturazione del negozio: denominazione, partita IVA, codice fiscale, indirizzo, codice destinatario o PEC, piano e moduli acquistati, pagamenti, fatture emesse. I dati della carta li tratta Stripe: il fornitore non li vede.

## 3. Perché li trattiamo e su quale base

Per erogare il servizio previsto dal contratto con il negozio: creare e proteggere l’account, far entrare gli utenti con il ruolo giusto, inviare le email del servizio (inviti, avvisi di sicurezza, avvisi di pagamento).

Per obblighi di legge: emettere e conservare le fatture, rispondere alle richieste delle autorità.

Per il legittimo interesse del fornitore alla sicurezza del servizio: il registro delle azioni, il blocco dei tentativi di accesso ripetuti, il controllo che una password non compaia fra quelle già divulgate (senza inviare la password), la raccolta degli errori dell’applicazione senza dati personali.

Il numero di telefono di recupero serve solo per la verifica dell’identità quando l’utente chiede all’assistenza il recupero dell’accesso: non si usa per altri scopi.

## 4. Per quanto tempo

I dati dell’account restano finché l’utente appartiene ad almeno un negozio. Gli indirizzi IP nel registro si cancellano dopo 90 giorni.

Quando un negozio viene chiuso, i suoi dati restano scaricabili per 30 giorni e poi si cancellano, insieme agli utenti che non appartengono ad altri negozi. I dati cancellati restano nei backup cifrati fino alla loro scadenza, al massimo circa 38 giorni, e nella copia specchio dei backup fino a circa 46 giorni dopo la scadenza del backup, in tutto fino a circa 84 giorni dalla cancellazione.

Le fatture che il fornitore ha emesso al negozio restano, come copia di riscontro, per 10 anni dopo la cancellazione del negozio, per gli obblighi fiscali del fornitore.

## 5. A chi li comunichiamo

I dati sono trattati da fornitori che lavorano per noi come sub-responsabili (hosting, archivio dei backup, invio delle email, pagamenti, raccolta degli errori, fatturazione elettronica), elencati con la sede e il servizio nella pagina /sub-responsabili.

Alcuni di loro (Stripe, Sentry, GitHub) sono società degli Stati Uniti: il trasferimento si basa sul Data Privacy Framework UE-USA e sulle clausole contrattuali tipo della Commissione europea. Gli altri trattano i dati nell’Unione europea.

I dati non si vendono e non si usano per pubblicità.

## 6. Cookie

La piattaforma usa solo i cookie tecnici necessari per l’accesso e per la sicurezza della sessione, senza cookie di profilazione o di statistica di terze parti.

## 7. I tuoi diritti

Puoi chiedere l’accesso ai tuoi dati, la rettifica, la cancellazione, la limitazione, la portabilità e opporti ai trattamenti basati sul legittimo interesse, scrivendo all’assistenza indicata sul sito del prodotto. Molti dati li puoi vedere e cambiare da solo nella pagina Sicurezza del gestionale.

Se ritieni che il trattamento non rispetti la legge, puoi proporre reclamo al Garante per la protezione dei dati personali (www.garanteprivacy.it).

<!-- fine del testo pubblicato -->

## Punti da far controllare al legale

- **Basi giuridiche** del punto 3: contratto, obblighi di legge, legittimo interesse per la sicurezza (registro delle azioni, blocco dei tentativi, controllo delle password divulgate con il metodo a k-anonimato, che non invia la password). Da confermare.
- **Numero di telefono di recupero** (03 ACC-014): facoltativo, usato solo per la richiamata di verifica dell'identità quando l'utente chiede all'assistenza di recuperare l'accesso.
- **Tempi di conservazione** (punto 4): IP del registro cancellati dopo 90 giorni (08 OPS-023); 30 giorni di esportazione dopo la chiusura; backup cifrati fino a circa 38 giorni e copia specchio fino a circa 46 giorni dopo la scadenza del backup, in tutto fino a circa 84 giorni dalla cancellazione (05 BIL-013); copia di riscontro delle fatture emesse in `issued_invoices_archive` per 10 anni dopo la cancellazione del negozio.
- **Trasferimenti negli Stati Uniti** (Stripe, Sentry, GitHub): Data Privacy Framework e clausole contrattuali tipo. Dettagli in `sub-responsabili.md`.
- **Cookie** (punto 6): solo cookie tecnici di sessione e di sicurezza, senza banner. Da confermare.
- **Recapito per i diritti**: l'indirizzo dell'assistenza del sito del prodotto (`platform.supportEmail`).
