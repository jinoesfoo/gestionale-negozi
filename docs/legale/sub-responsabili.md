# Sub-responsabili del trattamento (modello)

Questo è un **modello** da far rivedere a un legale prima del lancio (08 OPS-043 e OPS-047, [VERIFICA: revisione del legale]). L'elenco fra i due commenti qui sotto è quello pubblicato su `/sub-responsabili` del sito del prodotto: viene da `src/config/subprocessors.ts` e deve restare uguale (lo controlla `tests/unit/config/subprocessors.test.ts`).

Restano fuori dall'elenco Cloudflare (gestisce solo i DNS, senza proxy: il traffico dei negozi non passa da lì), UptimeRobot e Telegram (controllano indirizzi pubblici e portano gli avvisi, senza dati personali dei negozi).

<!-- inizio del testo pubblicato -->

## Hostinger International Ltd

- Servizio: Server virtuali (VPS) su cui girano la piattaforma e il database, nel centro dati di Vilnius (Lituania)
- Sede: Larnaca, Cipro
- Trasferimento fuori dall'Unione europea: nessuno
- Aggiunto il: 23/12/2026

## Hetzner Online GmbH

- Servizio: Archivio dei backup cifrati e dei file dei negozi, nel centro dati di Falkenstein (Germania)
- Sede: Gunzenhausen, Germania
- Trasferimento fuori dall'Unione europea: nessuno
- Aggiunto il: 23/12/2026

## Hetzner Online GmbH

- Servizio: Copia specchio dei backup cifrati, nel centro dati di Norimberga (Germania)
- Sede: Gunzenhausen, Germania
- Trasferimento fuori dall'Unione europea: nessuno
- Aggiunto il: 23/12/2026

## Brevo SAS

- Servizio: Invio delle email del servizio (inviti, avvisi di sicurezza e di pagamento)
- Sede: Parigi, Francia
- Trasferimento fuori dall'Unione europea: nessuno
- Aggiunto il: 23/12/2026

## Stripe, LLC

- Servizio: Pagamento degli abbonamenti e portale dei pagamenti (dati della carta, email e dati di fatturazione)
- Sede: South San Francisco, Stati Uniti
- Trasferimento fuori dall'Unione europea: Stati Uniti, Data Privacy Framework UE-USA e clausole contrattuali tipo della Commissione europea (decisione 2021/914)
- Aggiunto il: 23/12/2026

## Functional Software, Inc. (Sentry)

- Servizio: Raccolta degli errori dell’applicazione, senza dati personali, con gli eventi conservati nell’Unione europea (Francoforte)
- Sede: San Francisco, Stati Uniti
- Trasferimento fuori dall'Unione europea: Stati Uniti, Data Privacy Framework UE-USA e clausole contrattuali tipo della Commissione europea (decisione 2021/914)
- Aggiunto il: 23/12/2026

## GitHub, Inc.

- Servizio: Codice sorgente e immagini della piattaforma, con nessun dato dei negozi
- Sede: San Francisco, Stati Uniti
- Trasferimento fuori dall'Unione europea: Stati Uniti, Data Privacy Framework UE-USA e clausole contrattuali tipo della Commissione europea (decisione 2021/914)
- Aggiunto il: 23/12/2026

## Openapi SpA

- Servizio: Invio e ricezione delle fatture elettroniche tramite il Sistema di Interscambio (SDI)
- Sede: Roma, Italia
- Trasferimento fuori dall'Unione europea: nessuno
- Aggiunto il: 23/12/2026

<!-- fine del testo pubblicato -->

## Trasferimenti fuori dall'Unione europea

Tre sub-responsabili sono società degli Stati Uniti: Stripe (pagamenti), Sentry (errori dell'applicazione; gli eventi stanno nella regione UE di Francoforte, ma account, chiavi e impostazioni negli Stati Uniti) e GitHub (solo codice sorgente e immagini, nessun dato dei negozi). La base del trasferimento è il Data Privacy Framework UE-USA, con le clausole contrattuali tipo della Commissione europea (decisione 2021/914) dei loro accordi sul trattamento dei dati.

## Come si aggiunge o si cambia un sub-responsabile

1. Si scrive la voce nuova in `src/config/subprocessors.ts` e nel blocco qui sopra, con la data di aggiunta.
2. Prima che il cambio abbia effetto, i titolari di tutti i negozi ricevono un avviso per email, almeno 30 giorni prima, come prevede l'allegato alle condizioni (punto A.4): possono opporsi e, se non si trova una soluzione, recedere senza penali.
3. La pagina pubblica si aggiorna con il rilascio.

La prima pubblicazione dell'elenco (23/12/2026) è prima del lancio: non ci sono negozi da avvisare, e la data di aggiunta è la stessa per tutti.

## Da controllare (esiti dei [VERIFICA] di OPS-T11, 23/12/2026)

- **Hostinger**: la società contraente per i clienti UE è Hostinger International Ltd (Larnaca, Cipro). Il centro dati della VPS di produzione `srv1874119` è a Vilnius, in Lituania (letto dall'utente nel pannello il 23/12/2026, lista di controllo di OPS-T11, B7). Una VPS ricostruita (`infra/RIPRISTINO.md`) va nello stesso centro dati; se cambia, cambia anche questa pagina.
- **Brevo**: la società è Brevo SAS (già Sendinblue SAS), con sede a Parigi, Francia, come dice la sua «Legal Notice» (https://www.brevo.com/legal/notice/, letta dall'utente il 23/12/2026, B7). Il luogo dei dati non è su quella pagina: va letto nell'accordo sul trattamento dei dati di Brevo prima del lancio. I «Hosts» della stessa pagina, negli Stati Uniti, sono quelli del sito di Brevo, non dei dati dei clienti.
- **Stripe**: l'accordo sul trattamento dei dati nomina Stripe, LLC; la società contraente europea va confermata con il legale.
- **Openapi**: il luogo dei dati (Google Cloud in Belgio) viene da una sintesi del suo documento GDPR, da confermare.
