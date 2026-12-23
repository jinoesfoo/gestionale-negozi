# Registro dei trattamenti (modello)

Questo è un **modello** del registro delle attività di trattamento (art. 30 GDPR), da far rivedere a un legale prima del lancio (08 OPS-047, [VERIFICA: revisione del legale]) e da tenere aggiornato quando cambiano trattamenti, fornitori o tempi. Il fornitore della piattaforma tiene due parti: come titolare del trattamento (i dati degli utenti della piattaforma e la fatturazione ai negozi) e come responsabile del trattamento per conto di ogni negozio (i dati dei negozi). Nome e recapiti del fornitore sono quelli di `platform.invoicing.issuer` in `src/config/platform.ts`.

Ultimo aggiornamento: 23/12/2026 (OPS-T11).

## Parte 1: trattamenti come titolare

### 1.1 Account e accesso degli utenti della piattaforma

- **Finalità**: creare e proteggere gli account, far entrare gli utenti con il loro ruolo, inviare le email del servizio.
- **Base giuridica**: contratto con il negozio; legittimo interesse alla sicurezza.
- **Interessati**: titolari, responsabili e contabili dei negozi; amministratori della piattaforma.
- **Dati**: nome, email, impronta della password, chiavi pubbliche delle passkey, segreto dell'app di autenticazione, numero di telefono di recupero (facoltativo), sessioni con IP e tipo di browser, tentativi di accesso non riusciti.
- **Destinatari**: sub-responsabili di `sub-responsabili.md` (hosting, archivio dei backup, email, raccolta degli errori senza dati personali).
- **Trasferimenti fuori dall'UE**: Sentry (Stati Uniti, Data Privacy Framework e clausole contrattuali tipo), solo per gli errori dell'applicazione, ripuliti dai dati personali prima dell'invio.
- **Conservazione**: finché l'utente appartiene ad almeno un negozio; IP del registro cancellati dopo 90 giorni (08 OPS-023); dati cancellati nei backup cifrati fino a circa 38 giorni e nella copia specchio fino a circa 46 giorni dopo la scadenza del backup, in tutto fino a circa 84 giorni.

### 1.2 Fatturazione ai negozi

- **Finalità**: abbonamenti, pagamenti, emissione delle fatture elettroniche ai negozi.
- **Base giuridica**: contratto; obblighi di legge (fiscali).
- **Interessati**: titolari dei negozi; i negozi che sono ditte individuali.
- **Dati**: dati fiscali del negozio (denominazione, partita IVA, codice fiscale, indirizzo, codice destinatario o PEC), email del titolare, piano, pagamenti, fatture e note di credito.
- **Destinatari**: Stripe (pagamenti; Stati Uniti, Data Privacy Framework e clausole contrattuali tipo), Openapi (invio delle fatture allo SDI), Agenzia delle Entrate tramite lo SDI.
- **Conservazione**: fatture emesse per 10 anni, anche dopo la cancellazione del negozio: la copia di riscontro sta in `issued_invoices_archive` (05 BIL-013); vedi `conservazione-fatture.md`.

### 1.3 Sicurezza e registro della piattaforma

- **Finalità**: ricostruire le azioni degli amministratori e degli utenti, rilevare abusi.
- **Base giuridica**: legittimo interesse alla sicurezza; obbligo di sicurezza dell'art. 32 GDPR.
- **Dati**: righe del registro di piattaforma e del registro di ogni negozio (azione, utente, data, IP, tipo di browser).
- **Conservazione**: le righe restano con i dati a cui si riferiscono; IP cancellati dopo 90 giorni.

## Parte 2: trattamenti come responsabile (dati dei negozi)

- **Titolari**: ogni negozio cliente, per i propri dati.
- **Categorie di trattamento**: conservazione e gestione nel gestionale dei dati dei negozi (clienti, fornitori, lavoratori del negozio, movimenti, documenti), registro delle azioni degli utenti del negozio, esportazione dei dati, invio delle email del negozio, backup.
- **Istruzioni**: le condizioni del servizio con l'allegato art. 28 (`condizioni-del-servizio.md`) e le scelte del negozio nel gestionale.
- **Sub-responsabili**: quelli di `sub-responsabili.md`.
- **Misure di sicurezza**: separazione dei dati di ogni negozio nel database (Row Level Security), connessioni cifrate, backup cifrati in un archivio separato con copia specchio, accesso degli amministratori con passkey, registro delle azioni, aggiornamenti di sicurezza (08 OPS-042).
- **Conservazione**: per la durata del contratto; dopo la chiusura 30 giorni di esportazione, poi cancellazione; nei backup cifrati fino a circa 38 giorni e nella copia specchio fino a circa 46 giorni dopo la scadenza del backup, in tutto fino a circa 84 giorni dalla cancellazione.

### 2.1 Prova di ripristino mensile

Ogni mese il fornitore prova il ripristino dei backup su una VPS usa e getta (`docs/verifiche/ripristino-mensile.md`; procedura in `infra/RIPRISTINO.md`). Durante la prova di ripristino i dati reali dei negozi stanno sulla VPS di prova per **alcune ore** (la prova vera dura alcune ore, nota di OPS-T01b), con le stesse misure della produzione: VPS dello stesso fornitore, nell'UE, raggiungibile solo dal fornitore, senza invio di email, senza lavori pianificati e senza archiviazione dei WAL. La VPS viene distrutta subito dopo la fine della prova (passo M10). Se la VPS non viene distrutta, si segue `infra/INCIDENTI.md`.
