# Inventario: le pagine del negozio

Che cosa c'è oggi nelle pagine del gestionale che la proposta non disegna: contenuti, stati, messaggi e vincoli dei test.

Scritto il 01/01/2027 leggendo il codice di `main` (`fea6ea5`), per scrivere `specs/11-grafica.md`. È una fotografia di quel giorno: i numeri di riga cambiano con il primo compito, quindi il piano di ogni compito li ricontrolla. Dove dice cose diverse dalla specifica, vale la specifica.

## `/n/<slug>/abbonamento`

File: `src/app/x-gestione/[slug]/abbonamento/page.tsx`, `src/app/x-gestione/[slug]/abbonamento/billing-controls.tsx`, `src/app/x-gestione/[slug]/billing-notice.tsx`, `src/config/plans.ts`, `src/server/billing/http.ts`

**A che cosa serve.** Vedere stato, piano e listino. La prima volta scegliere piano e moduli. Dopo: cambiare piano, aggiungere o togliere moduli, aprire il portale di Stripe.

**Chi la vede.** Solo il titolare (page.tsx 47; permissions.ts 29). Responsabile e contabile ricevono 403. I comandi chiedono billing.manage, oggi lo stesso ruolo (page.tsx 106).

**Com'è fatta.**

1. Avviso di pagamento, se serve (page.tsx 66).  
2. h1 «Abbonamento» (67).  
3. Messaggio dalla query, se c'è (68-74).  
4. Paragrafi «etichetta: valore» (75-87): «Stato: attivo»; «Piano attuale: Bottega»; «Prossimo rinnovo: 21/01/2027» oppure «Annullamento programmato: termina il 21/01/2027»; «Moduli attivi: Cassa, Sospesi, WhatsApp». In prova c'è solo lo stato.  
5. section aria-label «Listino» (89-104): h2 «Listino»; elenco di 4 voci: «Bottega: 49,00 € al mese, con Cassa, Sospesi», «Professionale: 79,00 € al mese, con Cassa, Sospesi, Magazzino AI, Report», «WhatsApp (modulo aggiuntivo): 15,00 € al mese», «Sito (modulo aggiuntivo): 19,00 € al mese»; p «Prezzi IVA esclusa, se dovuta.».  
6a. SENZA abbonamento (billing-controls.tsx 89-137): section aria-label «Scegli l'abbonamento»; h2 «Scegli il piano»; fieldset con legend «Piano» e due radio name=plan, «Bottega — 49,00 € al mese» (già scelto) e «Professionale — 79,00 € al mese»; fieldset con legend «Moduli aggiuntivi» e due caselle name=modules, «WhatsApp — 15,00 € al mese» e «Sito — 19,00 € al mese»; pulsante «Abbonati»; sotto, l'errore.  
6b. CON abbonamento (139-181): section aria-label «Gestisci l'abbonamento», senza titolo visibile; etichetta «Nuovo piano», select («Professionale — 79,00 € al mese») e pulsante «Cambia piano» nello stesso div; ul aria-label «Moduli aggiuntivi» con una voce per modulo, «WhatsApp — 15,00 € al mese» e il pulsante «Togli WhatsApp» o «Aggiungi WhatsApp»; un p con il pulsante «Metodo di pagamento e ricevute» e la frase «Dal portale di Stripe puoi anche annullare l’abbonamento a fine periodo.»; in fondo l'errore.

**Stati e messaggi.**

STATI del negozio (page.tsx 17-24): in prova, attivo, pagamento in elaborazione, pagamento non riuscito, sospeso, chiuso (mai visto: rimanda a /chiuso).  
MESSAGGI role=status: «Pagamento inviato: l’abbonamento si attiva appena Stripe conferma il pagamento.»; «Pagamento annullato: puoi riprovare quando vuoi.»; «Modifica inviata a Stripe: piano e moduli si aggiornano qui appena arriva la conferma.».  
ATTESA: tutti i pulsanti si disattivano insieme, senza nessun testo; restano così fino al cambio di pagina (billing-controls.tsx 61-79).  
ERRORI role=alert, da http.ts 25-53: «Richiesta non valida: ricarica la pagina e riprova.»; «Un titolare del negozio deve prima accettare le condizioni del servizio nella versione attuale.»; «Il negozio ha già un abbonamento: per cambiarlo usa i comandi della pagina Abbonamento.»; «Il listino non è disponibile: riprova più tardi o scrivi all'assistenza.»; «I pagamenti non sono disponibili: riprova più tardi o scrivi all'assistenza.»; «La gestione dei pagamenti non è disponibile: riprova più tardi o scrivi all'assistenza.»; «Il negozio non ha ancora un abbonamento: abbonati prima.»; «Il negozio non ha un abbonamento in corso: abbonati prima.»; «Il negozio ha già questo piano: una modifica appena inviata compare qui appena Stripe la conferma.»; «Il modulo è già nell'abbonamento: una modifica…» (uguale); «Il modulo non è nell'abbonamento: una modifica…» (uguale); «Stripe non ha risposto come atteso: riprova tra qualche minuto.».  
Ripiego: «Operazione non riuscita: riprova tra qualche minuto.» (43).  
Dall'accesso rifiutato (access.ts 158-180): «Negozio non trovato.» (anche con la sessione scaduta), «Il tuo ruolo non permette questa operazione.», «Per entrare come titolare serve l'accesso con la passkey o con l'app di autenticazione.», «Prima di continuare un titolare del negozio deve accettare le condizioni del servizio in vigore.», «Il negozio è chiuso: resta disponibile solo l'esportazione dei dati.».  
Dati fiscali mancanti: nessun messaggio qui, porta a /impostazioni?da=abbonamento (70-73).

**Stili che servono:** avviso di pagamento; messaggio in tre toni: riuscita, informazione, errore; righe «etichetta: valore»; titolo di sezione; elenco in un riquadro; gruppo di scelte (fieldset e legend); radio; spunta; campo con select; riga con testo e pulsante; pulsante principale e secondario, con attesa; testo d'aiuto.

**Vincoli.**

- \<h1>Abbonamento\</h1> esatto, senza attributi (tests/integration/app/billing-pages.test.ts 223).
- «Stato: in prova», «Stato: attivo» e «Piano attuale: Bottega» sono testo continuo nell'HTML (230, 247-248): niente dl, strong o span fra etichetta e valore.
- Il collaudo legge il testo mostrato e vuole «Stato: attivo» preciso (tests/e2e/collaudo/support/abbonamento.ts 92-107): niente text-transform. Lo stesso per «Moduli attivi: » (110-117).
- Con un abbonamento la parola «Abbonati» non può comparire (billing-pages 250); senza, non può comparire «Metodo di pagamento e ricevute» (232).
- Radio e caselle sono cercate per ruolo e usate con .check() (billing-checkout.spec.ts 123-125; abbonamento.ts 72, 83): gli input veri devono restare visibili. Provato con il disegno della proposta: funziona.
- «Aggiungi WhatsApp» è un nome esatto (collaudo/05-abbonamento.spec.ts 51).
- Nessun \<form onSubmit> nuovo (tests/unit/app/forms.test.ts 110-113).
- busy è solo vero o falso (billing-controls.tsx 54): non dice quale pulsante è stato premuto. Lo stile d'attesa della proposta vuole aria-busy sul pulsante premuto: serve una modifica al codice.
- Con la classe .campo sul div delle righe 142-154 «Cambia piano» diventa largo quanto la pagina (visto): serve un contenitore solo per etichetta e select.
- «Metodo di pagamento e ricevute» e la sua frase stanno nello stesso p (173-178) e la frase gira attorno al pulsante (visto): vanno separate. Nessun test lo vieta.
- I pulsanti non sono disattivati prima del JavaScript; suppongo che un clic troppo presto vada perso.

## `/n/<slug>/fatture`

File: `src/app/x-gestione/[slug]/fatture/page.tsx`, `src/app/x-gestione/[slug]/billing-notice.tsx`, `src/server/invoicing/shop-invoices.ts`

**A che cosa serve.** Elencare e scaricare le fatture e le note di credito che il negozio riceve dalla piattaforma.

**Chi la vede.** Titolare e contabile (page.tsx 28; permissions.ts 30). Il responsabile riceve 403.

**Com'è fatta.**

1. Avviso di pagamento, se serve (page.tsx 35).  
2. h1 «Fatture» (36).  
3. «Nessuna fattura» (38), oppure una tabella di 7 COLONNE (40-67):  
- Numero: «12»
- Data: «20/12/2026»
- Tipo: «Fattura» o «Nota di credito»
- Importo: «81,00 €» (oltre mille: «1220,00 €», senza punto)
- Stato: «Inviata» o «Consegnata»
- Sorgente: sempre «Abbonamento foondaco»
- Documento: collegamento «Scarica» verso /n/\<slug>/api/invoices/\<id>/download
L'ordine è dalla più recente. Non ci sono filtri, totali, pagine, limite di righe, né un titolo della tabella.

**Stati e messaggi.**

VUOTO: «Nessuna fattura».  
ERRORI del download: il browser mostra JSON grezzo su una pagina bianca (shop-invoices.ts 29-38, 50-53, 63-66): «Documento non trovato.», «Il documento non è più disponibile: chiedi una copia all’assistenza.», «L’archivio dei documenti non risponde: riprova più tardi.», «Il fornitore della fattura elettronica non risponde: riprova più tardi.». Con la sessione scaduta: «Negozio non trovato.» (access.ts 158-163).  
Nessuna attesa e nessuna conferma.

**Stili che servono:** avviso di pagamento; tabella larga che diventa righe su tablet e telefono; stato vuoto; collegamento d'azione; etichetta di stato (facoltativa).

**Vincoli.**

- \<h1>Fatture\</h1> esatto, senza attributi (tests/integration/app/invoices-page.test.ts 235, 275, 304).
- L'avviso di pagamento sta prima dell'h1 (302-304).
- Ordine dei collegamenti dalla fattura più recente (240).
- Tutti i testi delle colonne devono restare nell'HTML, compreso «Abbonamento foondaco» (241-251): la colonna Sorgente si può spostare, non togliere.
- Nessun test fissa il testo di «Scarica» in questa pagina: si può aggiungere testo nascosto («Scarica la fattura 12»), perché oggi il nome è uguale in ogni riga.
- Le celle possono ricevere attributi e classi: nessun test cerca \<td> nell'HTML.

## `/n/<slug>/impostazioni (anche con ?da=abbonamento)`

File: `src/app/x-gestione/[slug]/impostazioni/page.tsx`, `src/app/x-gestione/[slug]/impostazioni/fiscal-form.tsx`, `src/app/x-gestione/[slug]/impostazioni/actions.ts`, `src/server/billing/fiscal-data.ts`

**A che cosa serve.** Scrivere i dati fiscali del negozio, che servono prima del primo abbonamento e per la fattura elettronica.

**Chi la vede.** Titolare e responsabile, tutti e due con il salvataggio (page.tsx 22 e 51; permissions.ts 27 e 34). Il contabile riceve 403.

**Com'è fatta.**

1. Avviso di pagamento, se serve (page.tsx 41).  
2. h1 «Impostazioni» (42).  
3. Solo con ?da=abbonamento, role=status «Completa i dati fiscali del negozio per attivare l’abbonamento.» (43-45).  
4. h2 «Dati fiscali» (46).  
5. p «Servono per la fattura elettronica dell’abbonamento: P.IVA o codice fiscale, codice SDI o PEC.» (47).  
6. form aria-label «Dati fiscali» (fiscal-form.tsx 59-88) con 9 CAMPI di testo, ognuno in un p con etichetta e campo (21-31): Ragione sociale (legalName), Partita IVA (vatNumber), Codice fiscale (taxCode), Codice destinatario SDI (sdiCode), PEC (pec), Via e numero civico (street), Città (city), CAP (zip), Provincia (province).  
7. Pulsante «Salva i dati fiscali» (80-82).  
8. Sotto il pulsante, l'esito (84-87).

**Stati e messaggi.**

RIUSCITA, role=status: «Dati fiscali salvati.».  
ERRORE generale, role=alert: «Alcuni dati non sono validi: correggi i campi indicati.».  
ERRORI sotto il campo (fiscal-data.ts 65-76): «La partita IVA ha 11 cifre.», «Il codice fiscale ha 16 caratteri fra lettere e cifre, oppure 11 cifre.», «Il codice SDI ha 7 caratteri fra lettere e cifre.», «L'indirizzo PEC non è valido.».  
Dopo un errore i campi tengono ciò che è stato scritto (fiscal-form.tsx 49-54).  
ATTESA: il pulsante si disattiva, senza testo (80).  
SOLA LETTURA: prevista (readOnly, senza pulsante) ma oggi nessun ruolo ci arriva.

**Stili che servono:** avviso di pagamento; messaggio in tre toni; titolo di sezione; testo d'aiuto; campo con etichetta; errore sotto il campo; modulo su due colonne; pulsante principale con attesa.

**Vincoli.**

- \<h1>Impostazioni\</h1> esatto, senza attributi (billing-pages.test.ts 290).
- name e value di ogni campo nell'HTML (291-298).
- Gli input NON hanno type (fiscal-form.tsx 66-74): un selettore input[type=text] non li prende.
- I test cercano i campi per etichetta, anche per una parte del nome (billing-checkout.spec.ts 159-165; abbonamento.ts 79): non aggiungere altre etichette o aria-label con le stesse parole.
- «Completa i dati fiscali» deve comparire una volta sola (billing-checkout.spec.ts 157; abbonamento.ts 78).
- «Dati fiscali salvati.» resta in un role=status (billing-checkout.spec.ts 167).
- Il form usa action={…}: tenerlo così (forms.test.ts 103).
- L'errore del campo è uno span con id «…-errore», già legato con aria-describedby e aria-invalid (72-75): basta lo stile.
- Nessun campo è segnato come obbligatorio, ma il testo dice «P.IVA o codice fiscale, codice SDI o PEC».

## `/n/<slug>/registro`

File: `src/app/x-gestione/[slug]/registro/page.tsx`, `src/app/x-gestione/[slug]/registro/shop-audit-view.tsx`, `src/server/db/audit-read.ts`

**A che cosa serve.** Vedere chi ha fatto che cosa nel negozio, e quando. 50 righe per pagina, dalla più recente (audit-read.ts 17).

**Chi la vede.** Solo il titolare (page.tsx 49; permissions.ts 31). Responsabile e contabile ricevono 403.

**Com'è fatta.**

1. Avviso di pagamento, se serve (page.tsx 57).  
2. h1 «Registro» (shop-audit-view.tsx 137).  
3. FILTRI, form GET (138-165), etichette e campi tutti sullo stesso livello, senza contenitori: «Utente», select (Tutti; un membro per voce «Lucia Ferri (lucia@example.com)»; Sistema; Amministratore; più un codice sconosciuto, se è nel filtro); «Azione», select (Tutte; i codici, per esempio member_invited); «Dal», data; «Al», data; pulsante «Filtra».  
4. «Nessuna riga» (167), oppure una tabella di 6 COLONNE (169-194):  
- Data e ora: «01/01/2027 10:42:07»
- Chi: «Lucia Ferri (lucia@example.com)», «Sistema», «Amministratore» oppure un codice
- Azione: un codice, per esempio shop_fiscal_data_updated
- Oggetto: tipo e codice insieme, per esempio «shop 0198f3c2-7d4e-…» (uuid di 36 caratteri), oppure «—»
- IP: «203.0.113.24», vuoto se manca
- Dati: details con summary «Dettagli»; dentro «Prima:» e «Dopo:», ognuno con un pre di JSON (53-73). Vuoto se non ci sono dati.
5. nav aria-label «Pagine» con «Pagina precedente» e «Pagina successiva» (102-105).  
Mancano: un comando per togliere i filtri, il numero di pagina, il totale, le etichette italiane delle azioni.

**Stati e messaggi.**

VUOTO: «Nessuna riga», anche quando sono i filtri a non trovare nulla.  
Filtri non validi: ignorati senza dirlo (page.tsx 17-39).  
Nessun errore, nessuna attesa, nessuna conferma. Funziona senza JavaScript.

**Stili che servono:** avviso di pagamento; filtri (2 select, 2 date, pulsante); campo con etichetta; tabella larga che diventa righe; dettagli apribili; blocco di JSON che va a capo; paginazione; stato vuoto; pulsante secondario.

**Vincoli.**

- \<h1>Registro\</h1> esatto, senza attributi (tests/integration/app/shop-audit-page.test.ts 290, 478).
- Il modulo dei filtri è GET e ha solo i campi utente, azione, da, a; le date restano type=date (tests/unit/app/x-gestione/registro/shop-audit-view.test.ts 163-174). Contenitori e classi dentro il modulo sono ammessi.
- Le select restano native (tests/e2e/exports.spec.ts 234-247).
- I \<details> sono contati: solo nelle righe con dati (shop-audit-view.test.ts 251-265). Quindi i filtri NON possono stare in un \<details>.
- Una sola \<tr> per riga, con i dettagli dentro la stessa \<tr> (shop-audit-page 318-325; tests/fixtures/admin-views.ts 161-165): niente doppia versione tabella più schede.
- «export \<codice>» e «gg/mm/aaaa HH:MM:SS» sono testo continuo (shop-audit-page 297, 320).
- Il codice dell'azione deve restare nella riga (exports.spec.ts 604-622): un'etichetta italiana si può aggiungere, non sostituire.
- Il JSON resta testo semplice, senza span colorati (255-259).
- Fuori dai dettagli niente «null» o «undefined» (325-332).
- I collegamenti con pagina=N sono contati (280-323): niente elenco di numeri di pagina. Un «Togli i filtri» verso l'indirizzo senza query è ammesso.

## `/n/<slug>/esporta (anche con ?esito=richiesta o ?esito=in-corso)`

File: `src/app/x-gestione/[slug]/esporta/page.tsx`, `src/app/x-gestione/[slug]/esporta/exports-view.tsx`, `src/app/x-gestione/[slug]/api/exports/route.ts`, `src/app/x-gestione/[slug]/api/exports/[id]/download/route.ts`

**A che cosa serve.** Chiedere un file ZIP con tutti i dati del negozio e scaricarlo. È l'unica parte che resta aperta in un negozio chiuso.

**Chi la vede.** Titolare e contabile, anche su un negozio chiuso (page.tsx 30; permissions.ts 35). Il responsabile riceve 403.

**Com'è fatta.**

1. Avviso di pagamento, se serve (page.tsx 39).  
2. h1 «Esportazione dei dati» (exports-view.tsx 87). Nel menu la voce è «Esporta i dati».  
3. p «L'esportazione è un file ZIP con tutti i dati del negozio: i dati del negozio, i membri, ogni tabella in formato CSV e JSON e i file caricati. Resta scaricabile per 7 giorni dalla richiesta.» (88-92).  
4. Solo su un negozio chiuso, p «Il negozio è chiuso: i suoi dati, e con loro le esportazioni, saranno cancellati il 31/01/2027 alle 3:00. Scarica l'esportazione prima di allora.» (93-98).  
5. Esito della richiesta, se c'è (99).  
6. Se un'esportazione è in corso, p «Un'esportazione è in preparazione: riceverai un'email quando è pronta.» (101); altrimenti un form POST con il solo pulsante «Richiedi l'esportazione» (103-105).  
7. «Nessuna esportazione» (108), oppure una tabella di 5 COLONNE (110-135), al massimo 50 righe:  
- Richiesta il: «01/01/2027 11:42»
- Stato: In coda, In preparazione, Pronta, Non riuscita, Scaduta
- Dimensione: «1,2 MB», «meno di 0,1 MB» oppure «—»
- Scadenza: «07/01/2027 19:36» oppure «—»
- File: collegamento «Scarica» oppure «—»

**Stati e messaggi.**

VUOTO: «Nessuna esportazione».  
CONFERMA, role=status: «Esportazione richiesta: riceverai un'email quando è pronta.».  
INFORMAZIONE, role=status: «C'è già un'esportazione in preparazione.».  
IN CORSO: «Un'esportazione è in preparazione: riceverai un'email quando è pronta.». Subito dopo la richiesta le due frasi quasi uguali stanno una sotto l'altra.  
La pagina non si aggiorna da sola.  
ERRORI: JSON grezzo su una pagina bianca: «Esportazione non trovata o scaduta.» (download/route.ts 24). Anche il pulsante della richiesta, se l'accesso è rifiutato, mostra JSON (route.ts 69-73): per esempio «Negozio non trovato.» con la sessione scaduta.

**Stili che servono:** avviso di pagamento; messaggio in tre toni; pulsante principale; tabella che diventa righe; stato vuoto; collegamento d'azione; etichetta di stato (facoltativa); riquadro di avvertimento per il negozio chiuso.

**Vincoli.**

- \<h1>Esportazione dei dati\</h1> esatto, senza attributi (tests/integration/app/exports.test.ts 886, 911, 986).
- Dopo role="status" il testo comincia subito: nessuna icona o altro elemento prima (972-974).
- Senza esito nessun role="status" nella pagina, nemmeno vuoto (976-977).
- Il modulo non ha campi, è uno solo e ha un solo pulsante (tests/unit/app/x-gestione/esporta/exports-view.test.ts 127-140).
- Con un'esportazione in corso NESSUN \<button> nella vista (153).
- «saranno cancellati il …» sta in un p senza altri elementi prima della frase (255): niente icona o strong dentro il paragrafo, prima del testo.
- «Scarica» è un nome esatto, solo testo (175; exports.spec.ts 416).
- Una sola \<tr> per esportazione: «Pronta» e «In coda» sono contate (exports.spec.ts 341, 409-416; collaudo/support/esportazione.ts 10-12).
- «Nessuna esportazione» compare una volta sola (exports.spec.ts 324).
- Funziona senza JavaScript: tenere il form POST.

## `/n/<slug>/condizioni`

File: `src/app/x-gestione/[slug]/condizioni/page.tsx`, `src/app/x-gestione/[slug]/condizioni/terms-form.tsx`, `src/app/x-gestione/[slug]/condizioni/portal-button.tsx`, `src/app/x-gestione/[slug]/condizioni/actions.ts`, `src/lib/legal-documents.tsx`, `src/config/terms.ts`

**A che cosa serve.** Far leggere e accettare le condizioni del servizio. Finché un titolare non accetta la versione in vigore, ogni pagina del negozio porta qui.

**Chi la vede.** Titolare, responsabile e contabile (page.tsx 23). Solo il titolare vede il modulo (39, 58). Senza avviso di pagamento. Il menu non ha le voci del negozio (menu.ts 55-56).

**Com'è fatta.**

A. TITOLARE, da accettare (page.tsx 40-76):  
1. h1 «Condizioni del servizio».  
2. p «Versione 2026-12-23».  
3. p «Fornitore: {nome}, partita IVA {numero}, {indirizzo}.».  
4. p «Per continuare a usare il gestionale di {negozio} un titolare deve accettare la versione in vigore delle condizioni del servizio: leggile e approva le clausole in fondo alla pagina.».  
5. nav aria-label «Documenti legali» con 3 collegamenti a un altro sito, nella stessa scheda: «Condizioni del servizio, con l'accordo sul trattamento dei dati», «Informativa sul trattamento dei dati personali», «Sub-responsabili del trattamento».  
6. TESTO LUNGO: 18 sezioni con h2 e 40 paragrafi in tutto (da «1. Oggetto e parti» ad «A.7 Fine del contratto: restituzione e cancellazione»). «Allegato: accordo sul trattamento dei dati (art. 28 GDPR)» è un h2 come gli altri.  
7. form aria-label «Accettazione delle condizioni» (terms-form.tsx 19-35): fieldset con legend «Clausole da approvare specificamente (artt. 1341 e 1342 del codice civile): il titolare le approva una per una» e 4 caselle name=clause (terms.ts 174-191): «Approvo il punto 6, sulla limitazione della responsabilità del fornitore.»; «Approvo il punto 7, sulla sospensione e sulla chiusura del negozio, e il punto 9, sul blocco del gestionale fino all’accettazione delle condizioni nuove.»; «Approvo il punto 8, sulla durata, sul rinnovo automatico e sul recesso, senza rimborsi per il periodo in corso.»; «Approvo il punto 10, sul foro di Roma competente in via esclusiva.». Pulsante «Accetta le condizioni».  
8. Solo se il negozio ha già pagato: h2 «Pagamenti», p «Se non vuoi accettare le condizioni nuove, dal portale dei pagamenti puoi disdire l'abbonamento, che finisce alla fine del mese già pagato, cambiare la carta e scaricare le ricevute.», pulsante «Disdici o gestisci il pagamento» (65-74).  
B. RESPONSABILE E CONTABILE: come A, ma al posto del punto 4 c'è role=status «Chiedi al titolare di accettare le nuove condizioni: fino ad allora il gestionale di {negozio} resta bloccato.»; niente punti 7 e 8.  
C. GIÀ ACCETTATE (27-38): h1, p «Le condizioni del servizio in vigore sono già state accettate (versione 2026-12-23).» con il collegamento «Vai al gestionale di {negozio}», e i 3 collegamenti.

**Stati e messaggi.**

ERRORE del modulo, role=alert sotto il pulsante: «Per accettare le condizioni approva una per una tutte le clausole elencate.» (actions.ts 16).  
ERRORE del portale, role=alert: un messaggio di http.ts (vedi Abbonamento) oppure «Operazione non riuscita: riprova tra qualche minuto.» (portal-button.tsx 9).  
ATTESA: il pulsante premuto si disattiva, senza testo.  
RIUSCITA: nessun messaggio, torna a /n/\<slug>.  
Le caselle dopo un errore: suppongo che si svuotino, perché React azzera il modulo a ogni invio (lo dice il commento di fiscal-form.tsx 6) e qui nessuno le rimette.

**Stili che servono:** testo lungo con larghezza massima; titolo di sezione; collegamento d'azione che va a capo; collegamento dentro una frase; gruppo di scelte (fieldset e legend); spunta con testo lungo; messaggio in tre toni; pulsante principale e secondario, con attesa.

**Vincoli.**

- L'h1 può avere attributi, non altri elementi dentro (tests/integration/app/terms-access.test.ts 404).
- Il nome della casella è il testo esatto della clausola (tests/e2e/terms.spec.ts 163-166): niente «(obbligatorio)» o altro testo nell'etichetta.
- L'input tiene type, name e value in quest'ordine (terms-access 411-413). Le caselle sono 4 (terms.spec.ts 163).
- «Accetta le condizioni» è un nome esatto (terms.spec.ts 167).
- Per responsabile e contabile non devono comparire «Accetta le condizioni», «Disdici o gestisci il pagamento» né caselle (terms-access 429-446).
- Le sezioni e i collegamenti vengono da componenti condivisi con la pagina dell'invito e i documenti pubblici (legal-documents.tsx 1-5): lo stile va messo dal contenitore della pagina.
- I paragrafi sono solo testo, senza collegamenti dentro (legal-documents.tsx 3-4).
- Nell'HTML il testo della clausola è attaccato alla casella, senza spazio (terms-form.tsx 25-26): la distanza la dà lo stile.

## `/n/<slug>/chiuso`

File: `src/app/x-gestione/[slug]/chiuso/page.tsx`

**A che cosa serve.** Dire che il negozio è chiuso. Ogni altra pagina di un negozio chiuso porta qui, tranne l'esportazione.

**Chi la vede.** Titolare, responsabile e contabile di un negozio chiuso (page.tsx 13). Su un negozio aperto rimanda alla pagina iniziale (14). Senza avviso di pagamento e con il menu senza voci del negozio.

**Com'è fatta.**

1. h1 «Negozio chiuso» (17).  
2. p «Il negozio {nome} è chiuso: il gestionale non è più disponibile. Per qualsiasi domanda scrivi all'assistenza: » con il collegamento mailto «assistenza@foondaco.com» (18-21).  
3. Solo per titolare e contabile, p «Puoi ancora scaricare tutti i dati del negozio: » con il collegamento «Esporta i dati» (22-27).

**Stati e messaggi.**

Due varianti: con e senza «Esporta i dati» (il responsabile non lo vede). Nessun messaggio, errore o attesa. La pagina non dice fino a quando i dati restano: lo dice solo /esporta.

**Stili che servono:** collegamento dentro una frase, oppure come pulsante su una riga sua; paragrafo.

**Vincoli.**

- Titolo «Negozio chiuso» e collegamento con il nome esatto «assistenza@foondaco.com» (tests/e2e/shop-access.spec.ts 466-488).
- «Esporta i dati» deve essere UNO solo nella pagina (483-486; exports.spec.ts 318-320) e assente per il responsabile (exports.spec.ts 492-493): quindi sul negozio chiuso il menu non può avere quella voce.

## `In cima a ogni pagina di un modulo, /n/<slug>/<modulo> (oggi nessun modulo ha pagine)`

File: `src/modules/module-inactive.tsx`, `src/modules/access.tsx`

**A che cosa serve.** Dire che il modulo non è attivo. Sotto resta la pagina del modulo, in sola lettura.

**Chi la vede.** I ruoli ammessi dal modulo (access.tsx 243-281); gli altri ricevono 403. In fase 0 non si vede mai: nessun modulo ha ancora una pagina. Non è una pagina di src/app/x-gestione: è un riquadro.

**Com'è fatta.**

section legata al suo titolo (module-inactive.tsx 20-33):  
1. h2 con il nome, per esempio «Magazzino AI».  
2. p con la descrizione, per esempio «Carico della merce dalle fatture dei fornitori» (senza punto finale).  
3. p «Il modulo non è attivo in questo negozio.».  
4. Titolare: collegamento «Attiva il modulo» verso /n/\<slug>/abbonamento. Altri ruoli: p «Per attivarlo rivolgiti al titolare del negozio.».  
5. Solo se il modulo è stato attivo in passato: p «I dati restano consultabili qui sotto in sola lettura.».  
Poi il contenuto del modulo. Ordine: avviso di pagamento, riquadro, contenuto (access.tsx 273-279).

**Stati e messaggi.**

Quattro varianti: titolare o altro ruolo; mai attivo o già attivo in passato.  
Una scrittura rifiutata dice (access.tsx 125-131): «Il modulo non è attivo in questo negozio: i dati si possono solo consultare. Il titolare del negozio può attivarlo dalla pagina Abbonamento.» oppure «Il negozio è sospeso per un pagamento non riuscito: in questo modulo i dati si possono solo consultare. Il titolare del negozio può regolare il pagamento dalla pagina Abbonamento.».

**Stili che servono:** riquadro informativo; titolo di sezione; testo d'aiuto; collegamento d'azione (o collegamento con l'aspetto di pulsante).

**Vincoli.**

- Riquadro e avviso di pagamento stanno FUORI dal \<main> della pagina del modulo (access.tsx 273-279): margini e larghezza vanno su un contenitore nel layout.
- «Attiva il modulo» è solo testo dentro il collegamento: niente icona o span (tests/integration/app/module-access.test.ts 491). Classi e attributi sono ammessi.
- Testi esatti (83-86). Il riquadro viene prima del contenuto (495).
- Per il responsabile nessun «/abbonamento» in quello che la pagina restituisce (506).
- Il suo h2 viene prima dell'h1 della pagina del modulo.

## `Avviso di pagamento: in cima a iniziale, membri, abbonamento, fatture, impostazioni, registro, esporta e pagine dei moduli`

File: `src/app/x-gestione/[slug]/billing-notice.tsx`, `src/server/billing/notice.ts`

**A che cosa serve.** Dire che un pagamento non è riuscito o che il negozio è sospeso, e dove rimediare.

**Chi la vede.** Tutti i ruoli, solo negli stati payment_failed e suspended (notice.ts 124-130). Non c'è su chiuso, condizioni, 403 e 404.

**Com'è fatta.**

section aria-label «Avviso sul pagamento» (billing-notice.tsx 41-52):  
1. p con il messaggio.  
2. Titolare: collegamento «Regola il pagamento dalla pagina Abbonamento». Altri ruoli: p «Per regolare il pagamento rivolgiti al titolare del negozio.».  
È già disegnato in (prova non conservata) (.avviso .avviso-errore .avviso-pagina).

**Stati e messaggi.**

«Il pagamento dell’abbonamento non è riuscito: il negozio sarà sospeso il 08/01/2027 (tra 7 giorni).», con «tra 1 giorno» e «oggi» (20-24).  
«Il negozio è sospeso per un pagamento non riuscito: resta usabile solo il modulo Cassa, gli altri moduli sono in sola lettura.» (40; notice.ts 166-174).  
Sulla pagina Abbonamento il collegamento porta alla pagina dove si è già.

**Stili che servono:** riquadro di errore con collegamento alto 48px (c'è già: stile.css 192-199).

**Vincoli.**

- Nessuna \<section> dentro l'avviso (tests/integration/app/billing-notice.test.ts 154).
- «sarà sospeso il gg/mm/aaaa» è testo continuo (174).
- Resta una regione con quel nome (collaudo/support/abbonamento.ts 120-122). Non è role=alert.
- Sta prima dell'h1.
- Per responsabile e contabile nessun «/abbonamento» dentro l'avviso (186).

## `403: qualunque pagina del negozio aperta con il ruolo sbagliato`

File: `src/app/x-gestione/[slug]/forbidden.tsx`

**A che cosa serve.** Dire che il ruolo non permette di aprire la pagina.

**Chi la vede.** Un membro del negozio senza il permesso: per esempio il contabile sul Registro.

**Com'è fatta.**

1. h1 «Accesso non consentito».  
2. p «Il tuo ruolo in questo negozio non permette di aprire questa pagina.».  
3. Collegamento «Torna ai tuoi negozi» verso /n (forbidden.tsx 6-12).

**Stati e messaggi.**

Un solo stato. Il contenuto lo disegna il browser dopo il JavaScript (shop-access.spec.ts 35-37): prima si vede solo il menu. Con un solo negozio il collegamento porta alla pagina iniziale del negozio, perché /n rimanda lì (x-app/n/page.tsx 20).

**Stili che servono:** paragrafo; collegamento d'azione.

**Vincoli.**

- Titolo esatto «Accesso non consentito» (shop-access.spec.ts 293; exports.spec.ts 497, 634).
- Il componente non riceve dati: non può mostrare il nome del negozio o il ruolo senza altro codice.
- Nessun test fissa «Torna ai tuoi negozi» né la frase: si possono cambiare.

## `404 del negozio: negozio che non esiste o di cui non si è membri. Un indirizzo inventato sotto /n/<slug>/ va invece al 404 della radice`

File: `src/app/x-gestione/[slug]/not-found.tsx`, `src/app/not-found.tsx`

**A che cosa serve.** Dire che la pagina non c'è, senza rivelare se il negozio esiste.

**Chi la vede.** Chiunque abbia fatto l'accesso e non sia membro di quel negozio. Il 404 della radice lo vede chiunque, su ogni host.

**Com'è fatta.**

404 DEL NEGOZIO (not-found.tsx 7-12):  
1. h1 «Pagina non trovata».  
2. p «Il negozio o la pagina che cerchi non esiste, oppure non fai parte di questo negozio.».  
3. Collegamento «Torna ai tuoi negozi» verso /n.  
404 DELLA RADICE (src/app/not-found.tsx 5-8): h1 «Pagina non trovata», p «L'indirizzo che hai aperto non esiste.», nessun collegamento e nessun menu.

**Stati e messaggi.**

Un solo stato ciascuno, disegnato dal browser dopo il JavaScript.  
Chi non ha nessun negozio, da «Torna ai tuoi negozi» arriva a «Nessun negozio» (x-app/n/page.tsx 21-31).

**Stili che servono:** paragrafo; collegamento d'azione; per la radice: una pagina senza menu, leggibile anche senza lo stile del gestionale.

**Vincoli.**

- Titolo esatto «Pagina non trovata» (shop-access.spec.ts 513).
- Né nella risposta né nella pagina può comparire il nome del negozio (509-514); nel menu nessuna voce del negozio (module-access.test.ts 614-622).
- Il 404 della radice non ha collegamenti (shop-access.spec.ts 518-526) e sta nel layout radice, comune al pannello e ai siti dei negozi.
- Che /n/\<slug>/\<inventato> arrivi alla radice lo dice la documentazione di Next installata (node_modules/next/dist/docs, not-found.md 137); non l'ho provato con l'app avviata.

## Stili di base che servono

- Conteggio su 9 pagine: Abbonamento, Fatture, Impostazioni, Registro, Esporta, Condizioni, Chiuso, 403, 404. I due riquadri (avviso di pagamento, modulo non attivo) sono contati a parte. «C'è» vuol dire che la classe esiste già in (prova non conservata)
- Contenitore di pagina e margini fra i blocchi: 9 su 9, più il modulo. .pagina c'è (137). Mancano i margini: la riga 79 azzera h1, h2, p e ul, e i testi si attaccano (visto).
- Titolo h1: 9 su 9. C'è (82; .testata 138-139). Lo stile deve venire dal contenitore, perché su 5 pagine l'h1 non può avere attributi. Una riga con il nome del negozio si può mettere sopra, ma non su 403 e 404.
- Paragrafo e testo d'aiuto: 9 su 9, più i due riquadri. C'è (.aiuto 141).
- Collegamento d'azione: 7 pagine (Fatture, Registro, Esporta, Condizioni, Chiuso, 403, 404), più i due riquadri. C'è (.collegamento 219), ma non va a capo: da correggere. Manca la forma per un collegamento dentro una frase (Chiuso, Condizioni).
- Avviso di pagamento: 5 pagine (Abbonamento, Fatture, Impostazioni, Registro, Esporta), più le pagine dei moduli e le due già disegnate. C'è (192-199).
- Pulsante principale, secondario e in attesa: 5 pagine (Abbonamento, Impostazioni, Registro, Esporta, Condizioni). C'è (144-174).
- Riquadro di messaggio: 4 pagine (Abbonamento, Impostazioni, Esporta, Condizioni). Ci sono errore e riuscita (196-197). Manca il tono informativo.
- Tabella che diventa righe: 3 pagine (Fatture 7 colonne, Registro 6, Esporta 5). Manca.
- Stato vuoto: 3 pagine (le stesse). Manca: oggi è un paragrafo nudo.
- Campo con etichetta, per testo, scelta e data: 3 pagine (Abbonamento 1 select, Impostazioni 9 testi, Registro 2 select e 2 date). C'è (176-190).
- Titolo di sezione h2: 3 pagine (Abbonamento, Impostazioni, Condizioni), più il modulo. C'è (83).
- Etichetta di stato, facoltativa: 3 pagine (Abbonamento, Fatture, Esporta). Manca. In Abbonamento non può avere un elemento suo, per i test.
- Modulo su più colonne: 2 pagine (Impostazioni, filtri del Registro). Manca in forma generale.
- Gruppo di scelte, fieldset e legend: 2 pagine (Abbonamento, Condizioni). Manca: oggi si vede il bordo del browser.
- Spunta con testo lungo: 2 pagine (Abbonamento, Condizioni). .spunta c'è (210-218), ma è fatta per «Ricordami», su una riga sola. Manca il radio tondo (solo Abbonamento).
- Elenco in un riquadro: 2 pagine (Abbonamento per listino e moduli, Condizioni per i documenti). .scheda c'è (140), manca l'elenco.
- Riga con testo a sinistra e comando a destra: 1 pagina (moduli in Abbonamento), più le righe delle tabelle su tablet e telefono. Manca come componente comune; lo schema è quello di .membro.
- Righe «etichetta: valore»: 1 pagina (Abbonamento). Restano paragrafi: i test non ammettono altro.
- Errore sotto il campo: 1 pagina (Impostazioni). C'è solo il bordo rosso (190), manca il testo.
- Dettagli apribili con JSON: 1 pagina (Registro). Manca.
- Paginazione: 1 pagina (Registro). Basta .pulsante.
- Testo lungo: 1 pagina (Condizioni). Manca la larghezza massima. Gli stessi componenti servono la pagina dell'invito e i documenti pubblici.
- dl: nessuna pagina lo usa.
- Prova di sufficienza: questi componenti, scritti in base.css, messi sull'HTML vero di 23 varianti e guardati su 10 schermi da 1440 a 320px (230 prove). Nessuna pagina scorre di lato, nessun comando è più basso di 44px, axe non trova difetti WCAG A e AA. Sulle tabelle serve in più la forma a righe (vedi rischi).

## Rischi

- SPAZIO UTILE con il menu della proposta (misurato): computer 1440 → 1104px; 1280 → 944; iPad da 12,9 pollici orizzontale → 1038; tablet 1180 → 852; iPad 1024 orizzontale → 696; tablet verticale 820 → 628; iPad mini 744 → 552; telefono 390 → 358; 360 → 328; 320 → 288. Sul tablet il testo è a 18px: le tabelle sono più larghe proprio dove c'è meno posto.
- REGISTRO, 6 colonne: su una riga chiede 2027px con il testo a 16px e 2259px a 18px, compresi 14px di margine per lato. Non ci sta su nessuno schermo, nemmeno sul computer. Testi a 16 e 18px: data e ora 153 e 177px; chi 250-356 e 282-400; azione fino a 208 e 236; oggetto con uuid 367-423 e 417-480, con una sessione di Stripe 774 e 862; IP 95 e 108, IPv6 304 e 347; «Dettagli» 60 e 67.
- REGISTRO con il solo stile della proposta: la pagina scorre di lato di 414px sul computer da 1440, 862 sul tablet, 1089 in verticale, 1180 sul telefono. Senza le righe con IPv6 e con la sessione di Stripe: 0 su computer e tablet orizzontale, 216 in verticale, 398 sul telefono. I 355px di rev-codice sono vicini a questo caso con dati corti. La riga con la sessione di Stripe nasce ogni volta che qualcuno preme «Abbonati» e si apre il pagamento (src/server/billing/checkout.ts 135-139).
- REGISTRO, andare a capo non basta: sul tablet orizzontale la colonna «Chi» resta larga circa 50px e le righe sono alte 181-337px, in media 220 (circa 11.000px per 50 righe). In verticale la media è 382px. È illeggibile (visto).
- FATTURE, 7 colonne: con i margini 899px a 16px e 1005px a 18px. Ci sta sul computer e sull'iPad da 12,9 orizzontale. Non ci sta sul tablet orizzontale (almeno 915px in 852), in verticale (915 in 628), sul telefono (819 in 358).
- ESPORTA, 5 colonne: con i margini 667px a 16px e 738px a 18px. Ci sta su computer e tablet 1180. Non ci sta a 1024 (696), in verticale (628), su iPad mini (552), sul telefono (358).
- Un riquadro che scorre di lato non basta sul tablet verticale: «Scarica» resta fuori dalla vista (3 su 3 in Fatture, 1 su 1 in Esporta) e niente dice che si può scorrere. È l'unico comando della riga.
- RIMEDIO PROVATO (righe.css): solo CSS, la riga della tabella su più linee come .membro, comando a destra e dettagli sotto a tutta larghezza. Su 8 schermi da 1440 a 320px: niente scorrimento, niente sovrapposizioni, niente difetti di axe. Righe del Registro in media 117px sul tablet orizzontale, 162 in verticale, 169 sul telefono. Soglie sulla larghezza del contenuto: righe sotto 1040px; Registro su una colonna sotto 700px, perché un IPv6 a 18px è largo 347px. Le ricerche dei test per riga (getByRole row) funzionano ancora, provate su Esporta a 1280 e 390px.
- LIMITI DEL RIMEDIO: provato solo in Chromium, dove la tabella resta una tabella per i lettori di schermo. Safari non è provato, ed è il browser dell'iPad. Le celle vuote nascoste spariscono da ciò che legge un lettore di schermo (45 celle invece di 48): meglio lasciarle. Sul computer le due forme del Registro si equivalgono (righe di 97 e 99px).
- COLLEGAMENTI LUNGHI: .collegamento ha white-space: nowrap (stile.css 219). «Condizioni del servizio, con l'accordo sul trattamento dei dati» è largo 467px: sul telefono la pagina scorre di 91px, a 320px di 160. Senza nowrap è a posto (provato).
- COLLEGAMENTO DENTRO UNA FRASE (Chiuso): alto 48px allarga le righe del paragrafo (visto). Lo stesso vale per Condizioni già accettate, che ha la stessa struttura.
- ERRORI FUORI DALLO SCHERMO: in Impostazioni sul telefono il primo campo sbagliato è a 392px e il messaggio a 1342px, con 844px di schermo. In Abbonamento l'errore è 320px sotto «Cambia piano» sul tablet e 390 sul telefono. Nel codice nessuno sposta il fuoco.
- CONDIZIONI È LUNGHISSIMA: con lo stile di prova 5334px sul tablet, 6270 in verticale, 7944 sul telefono (oltre 9 schermate). Il modulo comincia a 4726, 5584 e 7160px. Le righe hanno 129 caratteri sul computer e 97 sul tablet: serve una larghezza massima. Sarebbe utile un collegamento alle clausole in cima.
- COMANDI BASSI: con il solo stile della proposta pulsanti, campi, scelte, «Dettagli» e collegamenti su una riga sono alti 19-26px. Lo stile di base deve coprire button, a, input, select e summary.
- TRE SIGNIFICATI PER role=status: riuscita («Dati fiscali salvati.»), informazione («Pagamento annullato…», «C'è già…») e richiesta o blocco («Completa i dati fiscali…», «Chiedi al titolare…»). Il colore non si può legare al ruolo: serve una classe.
- ATTESA: nessuna di queste pagine usa aria-busy. Con la regola della proposta (stile.css 166-173) il pulsante premuto non cambierebbe aspetto: va aggiunto nel codice. In Abbonamento serve anche sapere quale pulsante è stato premuto.
- «DETTAGLI»: con display flex il summary perde il triangolino e non sembra più un comando (visto). Serve un segno proprio, come in Membri.
- MENU SENZA VOCI su negozio chiuso e su condizioni da accettare. Da Esporta di un negozio chiuso non c'è nessun collegamento per tornare a «Negozio chiuso».
- ERRORI COME TESTO GREZZO: i download e la richiesta di esportazione, se rifiutati, mostrano JSON su una pagina bianca. In src/app non c'è nessun error.tsx né global-error.tsx.
- CAMPI DATA: il formato lo decide il browser (nelle mie immagini è americano perché il browser di prova è in inglese). Suppongo che su iPad e iPhone un campo data vuoto appaia senza nessuna scritta: da provare su un dispositivo vero.
- FIELDSET: temevo che la legend lunga di Condizioni allargasse la pagina sul telefono. Misurato: non succede.

## Note

- PAGINE TROVATE con find in src/app/x-gestione/[slug]: page.tsx (iniziale) e membri, già disegnate; abbonamento, fatture, impostazioni, registro, esporta, condizioni, chiuso, forbidden.tsx, not-found.tsx. Nessun'altra pagina. Il resto sono layout.tsx, billing-notice.tsx, le azioni server e le route sotto api/. «Modulo non attivo» non sta lì: è src/modules/module-inactive.tsx.
- CITAZIONI: i nomi brevi si riferiscono ai file dell'elenco «file» di ogni pagina; i test stanno in tests.
- COME HO PROVATO: ho disegnato i componenti veri del progetto fuori dal progetto, con dati finti al posto di accesso e database, e li ho messi nel menu della proposta. Testi e struttura qui sopra vengono da quell'HTML e dal codice. Gli errori di Impostazioni e Abbonamento li ho aggiunti io all'HTML seguendo il codice, perché nascono solo nel browser.
- NON PROVATO: l'app vera avviata, Safari, Firefox, dispositivi veri.
- LE MISURE DA SOLE NON BASTANO: la prima versione delle righe risultava «a posto», ma nelle immagini «Dettagli» copriva la data. Ho corretto e aggiunto un controllo delle sovrapposizioni, che ha trovato un altro caso a 320px. Conviene metterlo anche nelle prove vere.
- TESTI LIBERI: nei test non ho trovato «Dettagli», «Pagina precedente», «Pagina successiva», «Nuovo piano», «Cambia piano», «Scegli il piano», «Torna ai tuoi negozi», né lo «Scarica» di Fatture. Si possono cambiare senza toccare i test.
- APOSTROFI: le pagine mescolano quello dritto (') e quello tipografico (’), e i test li cercano così. Non uniformarli senza cambiare i test.
- TITOLO DELLA SCHEDA: nessuna pagina di src/app esporta metadata, quindi il browser non ha un titolo da mostrare. Sotto x-gestione è vietato generateMetadata (tests/architecture/access-boundary.test.ts); un metadata fisso è ammesso, secondo rev-codice n9.
- FUORI DALLA GRAFICA, visti leggendo: con la sessione scaduta comandi e download dicono «Negozio non trovato.» (src/server/auth/access.ts 158-163); in Abbonamento una risposta 200 senza indirizzo lascerebbe i pulsanti disattivati per sempre (billing-controls.tsx 66-68, 81-83); il Registro mostra codici in inglese, scelta già scritta nel commento di shop-audit-view.tsx 7.
