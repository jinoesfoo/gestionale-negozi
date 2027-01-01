# Inventario: le pagine dell'accesso

Che cosa c'è oggi nelle pagine di accesso: contenuti, stati, messaggi, difetti trovati e vincoli dei test.

Scritto il 01/01/2027 leggendo il codice di `main` (`fea6ea5`), per scrivere `specs/11-grafica.md`. È una fotografia di quel giorno: i numeri di riga cambiano con il primo compito, quindi il piano di ogni compito li ricontrolla. Dove dice cose diverse dalla specifica, vale la specifica.

## `app.<dominio>/accedi (anche con ?next=<percorso>)`

File: `src/app/x-app/accedi/page.tsx (7-15)`, `src/app/x-app/accedi/login-form.tsx (13-119)`, `src/lib/auth-client.ts (23-58 e 79-122: testi; 140-153: ordine)`, `src/lib/use-hydrated.ts (10-16)`, `src/lib/next-path.ts (6-11)`, `src/server/auth/two-factor-failures.ts (65-74)`, `src/server/auth/login-failures.ts (19-39)`, `src/config/platform.ts (71-81, 89-98)`

**A che cosa serve.** Entrare con email e password oppure con la passkey. Chi ha l'app di autenticazione scrive poi il codice, o un codice di recupero. Dopo si va su next (solo percorsi dello stesso host) oppure su /n.

**Chi la vede.** Chiunque, anche chi ha già una sessione aperta: page.tsx 7-15 non la controlla e mostra di nuovo il modulo. Qui arrivano tutti i rimandi di chi non è entrato.

**Com'è fatta.**

Cornice: \<main> con h1 «Accedi», uguale in tutti i passi (page.tsx 10-13). Oggi nessun logo e nessun altro testo.  

PASSO 1, EMAIL E PASSWORD (login-form.tsx 93-118), un solo \<form method=post>, in quest'ordine:  
1. etichetta «Email» che racchiude il campo: name=email, type=email, autocomplete=username webauthn, obbligatorio (95-98)  
2. etichetta «Password» che racchiude il campo: type=password, autocomplete=current-password, obbligatorio (99-102)  
3. paragrafo con il collegamento «Password dimenticata?» verso /recupera-password (103-105)  
4. etichetta con la casella e «Ricordami», già spuntata; la casella non ha name (106-109)  
5. pulsante «Entra», submit (110-112)  
6. pulsante «Entra con la passkey», type=button (113-115)  
7. errore \<p role=alert> in fondo, solo se c'è (71, 116)  

PASSO 2, CODICE DELL'APP (73-91), al posto del passo 1:  
1. etichetta «Codice dell'app di autenticazione» (apostrofo dritto): name=code, autocomplete=one-time-code, inputmode=numeric, obbligatorio; senza type, maxlength, autocapitalize (76-79)  
2. pulsante «Verifica», submit (80-82)  
3. pulsante «Usa un codice di recupero», type=button (83-87)  
4. errore in fondo (88)  

PASSO 3, CODICE DI RECUPERO: stesso modulo, etichetta «Codice di recupero», inputmode=text. Resta solo «Verifica».  

PASSKEY: non è un passo della pagina. Il tocco apre la finestra del browser o del sistema.  

PROPOSTA APPROVATA (docs/grafica/accedi.html 11-31, accedi-errore, accedi-passkey, accedi-attesa). Cambia: errore sopra i campi; «Ricordami» prima di «Password dimenticata?», sulla stessa riga (oggi è il contrario); icona nel pulsante della passkey. Testi nuovi: «Il tuo negozio, più semplice.» (motto); «Con impronta, volto o PIN, se l’hai attivata.» (sotto la passkey, con aria-describedby); «Non hai ancora un accesso? Cerca l’email di invito, o chiedila al titolare del negozio.» (fuori dalla scheda). I passi 2 e 3 NON sono disegnati.

**Stati e messaggi.**

SEQUENZA  
- Passo 1, «Entra»: errore, si resta qui; account con l'app, passo 2 (43); altrimenti la pagina nuova si apre con un caricamento completo (21, 44).
- Passo 1, «Entra con la passkey»: parte solo al tocco (48-56) e salta i passi 2 e 3. «Ricordami» vale anche qui (51).
- Passo 2, «Verifica»: pagina nuova. «Usa un codice di recupero»: passo 3, senza nessuna richiesta (84).
- Passo 3, «Verifica»: pagina nuova.

ATTESA  
- «Entra», «Entra con la passkey» e «Verifica» si spengono e l'errore vecchio sparisce (24-25, 80, 110, 113). Nessun testo. «Usa un codice di recupero» non si spegne mai (84).
- Dopo 5 password sbagliate in 15 minuti il server aspetta 2, 4, 8, 16, 30 secondi prima di rispondere (platform.ts 77-81, login-failures.ts 19-23). Si vedono solo i pulsanti spenti.
- Accesso riuscito: nessun messaggio. Provato: «Entra» torna attivo dopo circa 12 ms, mentre la pagina nuova sta ancora caricando (riga 29, finally).

DOVE VA IL FUOCO OGGI (provato; il codice non lo sposta mai e nessun test lo controlla)  
- Apertura: nessun campo.
- Errore dopo un tocco su «Entra» o sulla passkey: si perde; il Tab seguente va su «Entra con la passkey».
- Errore dopo Invio nel campo Password: resta nel campo.
- Apertura del passo 2: si perde, con il tocco e con Invio da Password. Con Invio da Email resta sul campo, che è diventato quello del codice.
- Codice sbagliato: si perde con il tocco, resta con Invio.
- Passaggio al passo 3: si perde.

CHE COSA RESTA NEI CAMPI (provato)  
- Password sbagliata: restano email, password e «Ricordami».
- Apertura del passo 2: DIFETTO DI OGGI. Il campo del codice contiene l'email appena scritta, perché React riusa lo stesso campo (i due moduli hanno la stessa forma, 73-118). Scrivendo 123456 dopo un tocco nel campo viene «lucia@example.com». I test non lo vedono: usano fill(), che prima svuota.
- Codice sbagliato: il codice resta.
- Passaggio al passo 3: restano nel campo il codice sbagliato e, sotto, il messaggio vecchio.

COME SI TORNA INDIETRO  
- Non si può. Da 2 a 1 e da 3 a 2 si torna solo ricaricando. I passi non stanno nella cronologia: «Indietro» esce da /accedi (provato).
- Due messaggi dicono «rientra con email e password» e uno «Puoi entrare subito con la passkey», nei passi dove quei comandi non ci sono.

MESSAGGI DEL PASSO 1 (visti a schermo con risposte finte, tranne i «letti»)  
- «Email o password non corrette.»: dati sbagliati (24) e ogni errore senza un codice noto (riserva, 42).
- «Invalid email», IN INGLESE: indirizzo che il browser accetta e Better Auth no (provato con mario@negozio, mario.@example.com, mario..rossi@example.com, mario@negozio.i). INVALID_EMAIL sta fra i codici del progetto (auth-client.ts 110), quindi passa il testo del server.
- «La password è troppo lunga: deve avere al massimo 128 caratteri.»
- «Troppi tentativi: riprova fra qualche minuto.»: 429, 10 tentativi in 15 minuti per indirizzo di rete (platform.ts 72).
- «Il servizio non risponde: controlla la connessione e riprova tra poco.»: stato da 500 in su, oppure rete assente.
- «Su questo account è in corso il ripristino dei metodi di accesso: riprova fra qualche minuto.» (letto, reset-lock.ts 13-14)
- «Non è stato possibile leggere la sessione: riprova tra poco.»; «La sessione appartiene a un altro indirizzo.»; «Questa sessione serve solo a registrare la passkey.»; «La sessione è scaduta: entra di nuovo.»; «Operazione non disponibile.» (letti, rari)
- Campi vuoti o email senza chiocciola: avviso del browser, nella sua lingua; la pagina non scrive niente (non c'è noValidate).

MESSAGGI DELLA PASSKEY  
- «Accesso con la passkey non riuscito.»: anche quando l'utente chiude la finestra o scade il tempo (provato).
- «Accesso con la passkey annullato.»: solo se il browser non ha le passkey o rifiuta l'operazione (provato).
- «Accesso con la passkey non riuscito: il dispositivo deve chiedere impronta, volto o PIN.»
- «Passkey non riconosciuta: entra con email e password.»
- «Il tempo per completare la passkey è scaduto: riprova.»
- «Operazione annullata.»
- gli stessi di servizio, rete e troppi tentativi.

MESSAGGI DEL PASSO 2  
- «Codice non valido: controlla che l'ora del telefono sia giusta e riprova.»
- «Il tempo per inserire il codice è scaduto: rientra con email e password.»
- «Troppi tentativi: rientra con email e password.»
- «Troppi codici sbagliati: aspetta N secondi e riprova.» («1 secondo»; al massimo 60)
- «Troppi codici sbagliati: l’accesso con il codice è bloccato per un massimo di 24 ore. Puoi entrare subito con la passkey, se ne hai una.»
- «Codice non valido.» (riserva, 66)
- servizio, rete e troppi tentativi come nel passo 1.

MESSAGGI DEL PASSO 3  
- «Codice di recupero non valido o già usato.»; gli altri come nel passo 2.

**Stili che servono:** cornice di accesso: fascia o colonna scura con logo e motto, scheda bianca (.accesso, .accesso-marca, .accesso-modulo); campo con etichetta sopra (.campo); riga con casella «Ricordami» e collegamento (.accesso-riga, .spunta, .collegamento); pulsante principale e pulsante con il bordo, con icona; pulsante non ancora pronto (stesso aspetto) e pulsante in attesa (aria-busy); avviso di errore sopra i campi (.avviso-errore); bordo rosso dei campi solo per «Email o password non corrette.»; testo d'aiuto sotto un pulsante (.aiuto); riga fuori dalla scheda (.accesso-invito), da nascondere nei passi 2 e 3; passi 2 e 3, da disegnare: un campo, «Verifica» principale, «Usa un codice di recupero» con il bordo, comando per tornare indietro (nuovo).

**Vincoli.**

1. «Entra», «Entra con la passkey» e «Verifica» nascono disabled finché il JavaScript non è pronto (ACC-015). Lo controllano tests/unit/app/x-app/forms-before-hydration.test.ts 54-59 e 155-161 e tests/e2e/forms-before-hydration.spec.ts 59-104.  
2. L'HTML iniziale ammette ESATTAMENTE DUE pulsanti, con questi testi e in quest'ordine: «Entra», «Entra con la passkey». Quindi niente «Mostra password». Il comando per tornare indietro può stare nei passi 2 e 3, che il test non disegna. L'icona nel pulsante va bene, senza \<title> dentro l'svg.  
3. Il form resta method=post con onSubmit, e il file chiama useHydrated. L'elenco dei file con un \<form onSubmit> è chiuso, sette file (tests/unit/app/forms.test.ts 23-31, 110-119): un componente «Modulo» condiviso in un altro file lo rompe.  
4. I test importano i componenti per percorso: non spostare i file in cartelle fra parentesi.  
5. I test cercano «Email», «Password» e «Ricordami» anche in modo non esatto (auth-factors.spec.ts 158-160, collaudo/support/accesso.ts 41-43): nessun'altra etichetta o aria-label della pagina può contenere quelle parole. Altri li cercano esatti: il testo d'aiuto non va dentro l'etichetta; con aria-describedby va bene.  
6. Un solo role=alert dentro \<main>, e solo quando c'è un errore. Il suo testo deve essere esattamente il messaggio (auth-factors.spec.ts 665, 682, 692); uno vuoto viene registrato lo stesso (122-133). Un'icona aria-hidden dentro va bene (provato).  
7. Il testo dell'errore compare una volta sola in tutta la pagina (security-headers.spec.ts 170).  
8. Nei passi 2 e 3 i test cercano l'etichetta /codice dell.app di autenticazione/ e il pulsante «Verifica» esatto (accesso.ts 46-49).  
9. Nomi esatti: «Entra» (il pulsante della passkey contiene la stessa parola) e il collegamento «Password dimenticata?» (password-reset.spec.ts 115).  
10. La riga «Non hai ancora un accesso?» e l'h1 stanno fuori dal form: per cambiarli con il passo, lo stato del passo deve uscire da LoginForm, oppure quelle righe devono entrarci.  
11. Per spegnere l'attesa solo a pagina cambiata, busy deve restare acceso dopo un accesso riuscito: oggi non è così.

## `app.<dominio>/recupera-password`

File: `src/app/x-app/recupera-password/page.tsx (8-19)`, `src/app/x-app/recupera-password/request-reset-form.tsx (15-63)`

**A che cosa serve.** Chiedere per email il link per scegliere una password nuova.

**Chi la vede.** Chiunque. Ci si arriva da «Password dimenticata?» e da un link scaduto.

**Com'è fatta.**

1. h1 «Recupera la password» (page.tsx 11)  
2. paragrafo «Scrivi l'email del tuo account: ti mandiamo un link per scegliere una nuova password.» (12)  
3. form: etichetta «Email» che racchiude il campo, type=email, autocomplete=username, obbligatorio (request-reset-form.tsx 46-49)  
4. pulsante «Invia il link», submit (50-52)  
5. esito in fondo al form (53-60)  
Nessun collegamento per tornare ad /accedi.

**Stati e messaggi.**

ATTESA: «Invia il link» spento, nessun testo.  
RIUSCITA, \<p role=status>: «Se l'indirizzo corrisponde a un account, ti abbiamo mandato un link per scegliere una nuova password: vale 30 minuti. Se non lo trovi, controlla anche nella posta indesiderata (spam). Un altro link si può chiedere dopo 2 minuti.» È uguale anche se l'account non esiste. L'email resta nel campo e il pulsante torna attivo; una seconda richiesta entro 2 minuti mostra lo stesso testo ma non manda niente (commento, 5-7).  
ERRORI, \<p role=alert>:  
- «Non è stato possibile chiedere il link: controlla l'indirizzo email e riprova.» (riserva, 30; provato anche con mario@negozio)
- «Troppi tentativi: riprova fra qualche minuto.» (5 in 15 minuti, platform.ts 74)
- «Il servizio non risponde: controlla la connessione e riprova tra poco.»
- «Su questo account è in corso il ripristino dei metodi di accesso: riprova fra qualche minuto.» (letto)
FUOCO: dopo un tocco si perde, sia con l'errore sia con la riuscita (provato). L'email resta sempre.

**Stili che servono:** cornice di accesso; campo; pulsante principale; avviso di esito (role=status), lungo: sul telefono sta su molte righe; avviso di errore; collegamento per tornare ad /accedi (nuovo, da decidere).

**Vincoli.**

1. Un solo pulsante nell'HTML iniziale, «Invia il link», disabled (forms-before-hydration.test.ts 60-64; e2e 81-95).  
2. Etichetta «Email» esatta, unica nella pagina.  
3. Il messaggio di riuscita sta in \<main> e contiene spam o posta indesiderata, e «2 minuti» (password-reset.spec.ts 80-83).  
4. method=post; il file resta fra i sette dei moduli.

## `app.<dominio>/recupera-password/<token>`

File: `src/app/x-app/recupera-password/[token]/page.tsx (6-14)`, `src/app/x-app/recupera-password/[token]/reset-password-form.tsx (15-75)`

**A che cosa serve.** Scegliere la password nuova dal link ricevuto per email.

**Chi la vede.** Chiunque apra il link. Il token non si controlla all'apertura: un link scaduto mostra lo stesso il modulo.

**Com'è fatta.**

h1 «Scegli una nuova password», sempre uguale (page.tsx 10).  
STATO MODULO (63-74): etichetta «Nuova password» che racchiude il campo (type=password, autocomplete=new-password, obbligatorio; niente minlength, di proposito); pulsante «Imposta la password», submit; errore in fondo.  
STATO FATTO (43-50): solo un paragrafo role=status con il collegamento «Entra con la nuova password» verso /accedi.  
STATO LINK NON VALIDO (52-61): paragrafo role=alert, poi paragrafo con il collegamento «Chiedi un nuovo link» verso /recupera-password.

**Stati e messaggi.**

ATTESA: pulsante spento, nessun testo.  
RIUSCITA: «La password è cambiata e tutte le sessioni aperte sono state chiuse. Entra con la nuova password»  
LINK NON VALIDO: «Il link non è più valido: è già stato usato oppure è scaduto. Chiedine uno nuovo.»  
ERRORI CHE LASCIANO IL MODULO (quello che è scritto resta):  
- «La password è troppo corta: deve avere almeno 10 caratteri.»
- «La password è troppo lunga: deve avere al massimo 128 caratteri.»
- «Questa password compare negli elenchi di password trapelate in rete: scegli un'altra password.» (pwned-check.ts 55-56)
- «Su questo account è in corso il ripristino dei metodi di accesso: riprova fra qualche minuto.» (letto)
- «Il servizio non risponde: controlla la connessione e riprova tra poco.»; «Troppi tentativi: riprova fra qualche minuto.»
- «Non è stato possibile impostare la password: chiedi un nuovo link.» (riserva, 28)
La regola dei 10 caratteri non è scritta prima dell'errore.  
FUOCO: si perde dopo un errore con il tocco. Negli stati fatto e non valido il modulo sparisce e il fuoco si perde (provato).

**Stili che servono:** cornice di accesso; campo con testo d'aiuto sotto (regola dei 10 caratteri: nuovo, da decidere); pulsante principale; avviso di esito con un collegamento dentro; avviso di errore seguito da un collegamento.

**Vincoli.**

1. Un solo pulsante nell'HTML iniziale, «Imposta la password», disabled (forms-before-hydration.test.ts 65-69).  
2. Etichetta «Nuova password» esatta (password-reset.spec.ts 99): il testo d'aiuto va fuori dall'etichetta.  
3. Niente minlength: il messaggio italiano deve poter comparire (commento 3-6; spec 170-186).  
4. Dentro \<main> il primo collegamento che finisce con /accedi deve essere quello del messaggio, e il primo che finisce con /recupera-password quello del link scaduto (password-reset.spec.ts 124, 156, 164). Un collegamento fisso ad /accedi messo prima falserebbe la prova.  
5. Il testo dell'errore contiene «10 caratteri» (186) e «non è più valido» (163).

## `app.<dominio>/invito/<token>`

File: `src/app/x-app/invito/[token]/page.tsx (13-50)`, `src/app/x-app/invito/[token]/invitation-actions.tsx (27-168)`, `src/lib/legal-documents.tsx (20-63)`, `src/config/terms.ts`, `src/server/auth/invites.ts (83-96: messaggi)`

**A che cosa serve.** Accettare l'invito in un negozio: con un account nuovo, con quello che si ha già, e per un titolare approvando le condizioni.

**Chi la vede.** Chiunque apra il link dell'email.

**Com'è fatta.**

INVITO NON VALIDO (page.tsx 16-25): h1 «Invito non più valido»; paragrafo «Il link è già stato usato, è scaduto oppure non esiste: chiedi a chi ti ha invitato di mandarne uno nuovo.» Nessun collegamento.  

INVITO VALIDO (26-48):  
1. h1 «Invito a {negozio}»  
2. paragrafo «Sei invitato nel negozio {negozio} con il ruolo {ruolo}, all'indirizzo {email}.», con i tre valori in \<strong>  
3. solo per un titolare, \<section aria-labelledby=condizioni>: h2 «Condizioni del servizio»; «Versione delle condizioni: 2026-12-23»; «Fornitore: {nome}, partita IVA {numero}, {indirizzo}.»; \<nav aria-label=Documenti legali> con tre collegamenti: «Condizioni del servizio, con l'accordo sul trattamento dei dati», «Informativa sul trattamento dei dati personali», «Sub-responsabili del trattamento»; 18 sezioni con h3 e paragrafi (10 punti, l'allegato, da A.1 ad A.7), circa 40 paragrafi  
4. le azioni, in fondo (invitation-actions.tsx 31-59):  
   a) stessa email già entrata: modulo con «Accetta l'invito»  
   b) un altro utente già entrato: la sessione si chiude da sola, poi si continua come c) o d)  
   c) account che esiste, senza sessione: «Hai già un account: entra per accettare. Entra» (collegamento verso /accedi?next=/invito/\<token>)  
   d) nessun account: etichetta «Nome» e campo di testo (autocomplete=name), etichetta «Password» e campo (autocomplete=new-password), obbligatori; qui etichetta e campo sono vicini, con for e id (145-148)  
   e) per un titolare, in a) e d): \<fieldset> con \<legend> «Clausole da approvare una per una» e quattro caselle name=clause, non obbligatorie, con il testo della clausola come etichetta:  
      «Approvo il punto 6, sulla limitazione della responsabilità del fornitore.»  
      «Approvo il punto 7, sulla sospensione e sulla chiusura del negozio, e il punto 9, sul blocco del gestionale fino all’accettazione delle condizioni nuove.»  
      «Approvo il punto 8, sulla durata, sul rinnovo automatico e sul recesso, senza rimborsi per il periodo in corso.»  
      «Approvo il punto 10, sul foro di Roma competente in via esclusiva.»  
   f) pulsante «Crea l'account e accetta» oppure «Accetta l'invito», submit  
   g) errore in fondo  
Le condizioni si mostrano anche quando in fondo c'è solo «Entra» (page.tsx 33): dopo l'accesso la pagina lunga si ripete.

**Stati e messaggi.**

CHIUSURA DELLA SESSIONE DI UN ALTRO: «Chiusura della sessione in corso…», paragrafo senza role (33). Poi, role=status: «Sei entrato come {email}: per accettare l'invito la sessione è stata chiusa.» (48). Se non riesce, role=alert con «Non è stato possibile chiudere la sessione: riprova.» o il messaggio del servizio, e il pulsante «Riprova» (34-43).  
ATTESA: pulsante spento, nessun testo. Dopo la riuscita resta spento fino alla pagina del negozio (123-124), senza messaggio.  
ERRORI, role=alert in fondo:  
- «Invito non più valido: è già stato usato, è scaduto oppure è stato annullato.»
- «Sei entrato con un altro account: esci e riapri il link dell'invito.»
- «Hai già un account con questa email: entra e poi riapri il link dell'invito.»
- «Per accettare l’invito da titolare devi accettare le condizioni e ciascuna clausola.»
- «Scrivi il tuo nome (al massimo 100 caratteri).»
- «L'invito è già in fase di accettazione: riprova fra qualche minuto.»
- «Questa persona è già un membro attivo del negozio.»
- «La password è troppo corta: deve avere almeno 10 caratteri.»; «La password è troppo lunga: deve avere al massimo 128 caratteri.»; «Questa password compare negli elenchi di password trapelate in rete: scegli un'altra password.»
- servizio, rete e troppi tentativi
- «Non è stato possibile accettare l'invito: riprova.» (riserva, 119)
DOPO UN ERRORE restano nome, password e caselle; il fuoco si perde (provato). Il messaggio non dice quale clausola manca.

**Stili che servono:** cornice di accesso; per il titolare una colonna larga abbastanza per leggere; testo lungo: h2, h3, paragrafi, elenco di collegamenti; campo, anche con etichetta e campo vicini; gruppo di caselle (fieldset e legend); casella con testo lungo, allineata in alto; pulsante principale; avviso neutro (chiusura in corso, sessione chiusa) e avviso di errore; pagina di solo messaggio per l'invito non valido.

**Vincoli.**

1. Un solo pulsante nell'HTML iniziale, disabled: «Crea l'account e accetta» oppure «Accetta l'invito» (forms-before-hydration.test.ts 70-107). Un «Vai al modulo» deve essere un collegamento, non un pulsante.  
2. Tutto il testo delle condizioni deve essere visibile dentro \<main>: il test lo legge come si vede (invites.spec.ts 428-434). Un \<details> chiuso lo rompe; un riquadro che scorre va bene (provato).  
3. In \<main> esattamente quattro caselle, ciascuna con il nome uguale alla clausola (436-439): niente «Approvo tutto».  
4. Etichette «Nome» e «Password» esatte (443-446; collaudo/support/accesso.ts 88-103).  
5. Il primo collegamento di \<main> che contiene /accedi è quello del passo c) (560-577): un logo con un collegamento va fuori da \<main>.  
6. h1 «Invito non più valido» esatto, senza campi e senza pulsanti (602-612).  
7. L'avviso «Sei entrato come …» resta visibile accanto al modulo (530).  
8. Il testo legale non si tocca: è uguale al modello di docs/legale (terms.ts 1-7).

## `app.<dominio>/attiva-accesso (anche con ?next=<percorso>)`

File: `src/app/x-app/attiva-accesso/page.tsx (12-56)`, `src/app/x-app/attiva-accesso/activation-panel.tsx (14-128)`, `src/app/x-app/_components/factor-flows.tsx (106-164)`, `src/server/auth/activation.ts (20-65)`

**A che cosa serve.** Attivare il primo metodo di accesso sicuro: la passkey oppure l'app di autenticazione.

**Chi la vede.** Chi è entrato con la sola password. Un titolare ci viene mandato da /n. Senza sessione si va ad /accedi (page.tsx 20-23).

**Com'è fatta.**

h1 «Proteggi il tuo accesso» (26), poi uno solo di questi stati:  
1. GIÀ PROTETTO (27-31): «Il tuo accesso è già protetto. Continua» (collegamento a next)  
2. ESCI E RIENTRA (32-37): «Hai già un metodo di accesso sicuro: esci e rientra con la passkey o con l'app di autenticazione.», pulsante «Esci»  
3. AMMINISTRATORE SENZA METODI (38-43): «Il primo metodo di accesso di un amministratore della piattaforma si attiva con un link di registrazione della passkey: chiedine uno nuovo all'assistenza.», nessun comando  
4. CONFERMA DALL'EMAIL (44-52): «Prima di attivare il primo metodo di accesso, conferma dalla tua email: ti mandiamo un link da aprire in questo browser.», pulsante «Invia il link»  
5. ATTIVAZIONE (activation-panel.tsx 63-77), \<section> senza nome:  
   - «Entra con l'impronta o il volto: la passkey resta sul tuo dispositivo e sostituisce i codici.»
   - pulsante «Attiva la passkey»
   - pulsante «Usa un'app di autenticazione», solo finché il flusso dell'app è chiuso
   - i passi dell'app (vedi la voce del componente); la frase e «Attiva la passkey» restano sopra durante password e chiave
   - errore in fondo
   - con i codici di recupero a schermo sparisce tutto il resto (55-61)
Non c'è «Annulla»: chi apre il flusso dell'app torna indietro solo ricaricando.

**Stati e messaggi.**

«Invia il link»: role=status «Ti abbiamo mandato il link: aprilo in questo browser entro 15 minuti.» Errori role=alert: «Non siamo riusciti a mandare il link: riprova fra un minuto.» (riserva, 112); «Il link di conferma serve solo a chi entra con la password e non ha ancora un secondo fattore.»; servizio, rete, troppi tentativi.  
PASSKEY:  
- «Registrazione della passkey non riuscita.»: anche quando si chiude la finestra (provato)
- «Registrazione della passkey annullata.»: in pratica non compare
- «Questa passkey è già registrata.»
- «Registrazione della passkey non riuscita: il dispositivo deve chiedere impronta, volto o PIN.»
- «Questo browser non è riuscito a registrare la passkey: aggiornalo o prova con un altro browser, oppure usa un'app di autenticazione.»
- «Il tempo per completare la passkey è scaduto: riprova.»; «Operazione annullata.»
APP: «Attivazione dell'app di autenticazione non riuscita.»; «Password non corretta.»; «L'app di autenticazione è già attiva su questo account.»; «Codice non valido: controlla che l'ora del telefono sia giusta e riprova.»  
SESSIONE: «La sessione non è più valida: entra di nuovo.»; «Per cambiare i metodi di accesso serve un accesso con la passkey o con l'app di autenticazione di meno di 5 minuti.» (session-policy.ts 922).  
Se scade la conferma dell'email non c'è un errore: la pagina passa allo stato 4 (36-39).  
RIUSCITA: nessun messaggio, si va a next.  
FUOCO: si perde a ogni cambio di passo (provato). Qui il campo del codice si apre vuoto.  
«Esci» senza rete porta ad /accedi senza dire niente, e la sessione può restare aperta (88-91; provato).

**Stili che servono:** cornice di accesso; pulsante principale e pulsante con il bordo; durante i passi dell'app il principale è quello del passo; campo; avviso di esito e avviso di errore; pagina di solo messaggio per gli stati 1, 2 e 3; codice a larghezza fissa per la chiave e per i codici.

**Vincoli.**

1. Nell'HTML iniziale esattamente due pulsanti disabled, in quest'ordine: «Attiva la passkey», «Usa un'app di autenticazione» (forms-before-hydration.test.ts 233-237). Negli stati 2 e 4 uno solo: «Esci» o «Invia il link» (240-245).  
2. Stato 2: il test preme getByRole(button, «Esci») su tutta la pagina, non esatto (auth-factors.spec.ts 420). Una barra in alto con «Esci» qui lo rompe.  
3. La passkey viene prima dell'app, e il test legge il testo come si vede: niente maiuscole con text-transform (auth-factors.spec.ts 239-243).  
4. Un solo testo nella pagina con «entra con l'impronta o il volto» e un solo «esci e rientra» (244, 417).  
5. «Invia il link»: role=alert dentro \<main> con il testo esatto (714, 724).  
6. Gli elementi con role=alert non devono restare montati vuoti (122-133).

## `Componente, non una pagina: i passi dell'app di autenticazione (in /attiva-accesso e in /sicurezza)`

File: `src/app/x-app/_components/factor-flows.tsx (54-93 stato, 106-164 schermate)`

**A che cosa serve.** Attivare l'app di autenticazione: password, chiave e codice, codici di recupero.

**Chi la vede.** Chi sceglie «Usa un'app di autenticazione» o «Attiva l'app di autenticazione».

**Com'è fatta.**

PASSO PASSWORD (110-121): etichetta «Password» (autocomplete=current-password), pulsante «Mostra la chiave».  
PASSO CHIAVE E CODICE (123-141): «Aggiungi questa chiave all'app di autenticazione: XXXX XXXX …», con la chiave in \<code aria-label=Chiave segreta> a gruppi di 4; collegamento «Apri nell'app di autenticazione» (otpauth://); etichetta «Codice» (numerico, one-time-code); pulsante «Verifica». Nessun codice QR, di proposito (9).  
PASSO CODICI DI RECUPERO (143-161): «L'app di autenticazione è attiva. Questi sono i tuoi codici di recupero: ognuno vale per un solo accesso, se non hai il telefono. Si vedono solo adesso: scrivili su carta o salvali fuori dal telefono.»; \<ul aria-label=Codici di recupero> con 10 voci \<li>\<code>; pulsante «Li ho salvati» (type=button, mai disabled).

**Stati e messaggi.**

Gli errori li mostra la pagina che lo usa (fail, 33). Codice sbagliato: si resta nel passo, con la stessa chiave e il codice scritto (provato).  
Nessuna conferma su «Li ho salvati»: dopo, i codici non si rivedono più.  
Chiave e codici vivono solo nella memoria della pagina (10-12): se si ricarica spariscono.

**Stili che servono:** campo e pulsante principale; chiave grande, a larghezza fissa, a gruppi di 4 con spazi veri; collegamento da 48px; elenco dei 10 codici a larghezza fissa, su due colonne se c'è spazio; avviso di riuscita che dice di salvare i codici adesso.

**Vincoli.**

1. La chiave, letta come si vede, deve restare a gruppi di 4 con uno spazio (auth-factors.spec.ts 441-442, accesso.ts 74-75). Blocchi separati senza spazio danno «ABCDEFGH» e rompono il test (provato).  
2. Esattamente 10 voci di elenco, ciascuna con il solo codice: niente numeri visibili né pulsante «Copia» dentro la voce (auth-factors.spec.ts 452-455).  
3. I test cercano «Codice» in modo non esatto: nessun'altra etichetta o aria-label con quella parola nello stesso passo.  
4. «Password» unica nella sezione (security-page.spec.ts 854).  
5. Un solo pulsante per passo nell'HTML del server: «Mostra la chiave» oppure «Verifica» (forms-before-hydration.test.ts 122-131). Un «Annulla» va messo nella pagina, come fa /sicurezza.  
6. È uno dei sette file dei moduli: resta dov'è.

## `app.<dominio>/sicurezza`

File: `src/app/x-app/sicurezza/page.tsx (12-21)`, `src/app/x-app/sicurezza/security-panel.tsx (152-506)`, `src/app/x-app/_components/factor-flows.tsx`, `src/app/x-app/attiva-accesso/activation-panel.tsx (80-96: «Esci»)`, `src/server/auth/account.ts (61-88: messaggi)`

**A che cosa serve.** Vedere e chiudere le proprie sessioni, aggiungere e togliere i metodi di accesso, salvare il numero di recupero.

**Chi la vede.** Ogni persona entrata su app, anche con la sola password. Senza sessione si va ad /accedi?next=/sicurezza (14). Serve a tutti i ruoli e anche agli amministratori della piattaforma.

**Com'è fatta.**

h1 «Sicurezza dell'account», poi tre \<section aria-labelledby> con h2.  

«SESSIONI ATTIVE» (184-224)  
- «I browser e i dispositivi da cui è aperto il tuo account. Se non ne riconosci uno, chiudi la sua sessione.»
- elenco, una voce per sessione, prima quella in uso: dispositivo in \<strong> e « (questa sessione)»; \<dl> «Dove» (app / pannello di amministrazione), «Inizio» (gg/mm/aaaa alle hh:mm), «Ultima attività», «Indirizzo IP» (o «non registrato»); pulsante «Esci» sulla propria, «Chiudi» sulle altre
- pulsante «Chiudi tutte le altre sessioni», oppure «Non ci sono altre sessioni aperte.»
- errore

«METODI DI ACCESSO» (330-423)  
- senza metodi: «Non hai ancora un metodo di accesso sicuro: la passkey, con l'impronta o il volto, oppure l'app di autenticazione. Attivane uno» (collegamento a /attiva-accesso?next=%2Fsicurezza)
- elenco: «Passkey «{nome}», creata il gg/mm/aaaa» (oppure «Passkey senza nome», «data di creazione non nota») con «Rimuovi»; «App di autenticazione, attiva» con «Rimuovi», che apre un modulo: etichetta «Password», «Rimuovi l'app di autenticazione», «Annulla»
- «L'app di autenticazione non è attiva.»
- pulsanti «Aggiungi una passkey» e «Attiva l'app di autenticazione»; il secondo apre i passi dell'app con «Annulla» (non nel passo dei codici)
- spiegazioni dei pulsanti spenti, con un id ciascuna
- errore

«NUMERO DI RECUPERO» (465-505)  
- «Se perdi tutti i metodi di accesso, l'assistenza ti richiama a questo numero per verificare che sei tu. Qui se ne vedono solo le ultime 4 cifre.»
- «Nessun numero salvato.» oppure «Numero: +•••••••4567»
- pulsanti «Modifica» e «Rimuovi il numero»; «Modifica» apre un modulo: etichetta «Nuovo numero, con il prefisso internazionale (+39 per l'Italia)» (type=tel, sempre vuoto), «Salva», «Annulla»
- spiegazione del pulsante spento, errore

Nessun collegamento per tornare al negozio.

**Stati e messaggi.**

CONFERME: nessuna. «Chiudi», «Chiudi tutte le altre sessioni», «Rimuovi» sulla passkey e «Rimuovi il numero» partono al primo tocco (commento 18; specs/03-accesso-ruoli.md 193).  
RIUSCITA: nessun messaggio, l'elenco si ricarica.  
ATTESA: si spengono i pulsanti della sezione.  
SPIEGAZIONI DEI PULSANTI SPENTI, metodi (238-257):  
- «Questo è l'ultimo metodo di accesso: aggiungine prima un altro.»
- «Per aggiungere o togliere un metodo di accesso serve un accesso con la passkey o con l'app di autenticazione di meno di 5 minuti: esci e rientra.»
- «Per attivare il primo metodo di accesso da questa sessione serve la conferma del link che ti mandiamo per email: chiedilo dalla pagina di attivazione.»
- amministratore: «Per aggiungere o togliere un metodo di accesso di un amministratore della piattaforma serve un accesso con la passkey di meno di 5 minuti: esci e rientra con la passkey.» e «Il primo metodo di accesso di un amministratore della piattaforma si attiva con un link di registrazione della passkey: chiedine uno all'assistenza.»
Numero (429-441): «Per cambiare il numero di recupero serve un accesso con la passkey o con l'app di autenticazione di meno di 5 minuti: esci e rientra.», oppure la stessa frase con «: attiva prima uno dei due metodi, poi esci e rientra.»; amministratore: «Per cambiare il numero di recupero di un amministratore della piattaforma serve un accesso con la passkey di meno di 5 minuti: esci e rientra con la passkey.»  
ERRORI, uno per sezione, in fondo, role=alert:  
- sessioni: «La sessione non è stata chiusa: riprova.», «Le altre sessioni non sono state chiuse: riprova.», «La sessione non esiste più: ricarica la pagina.»
- metodi: «Questa passkey era già stata rimossa.», «La passkey non è stata rimossa: riprova.», «L'app di autenticazione non è stata rimossa: riprova.», «Password non corretta.», e quelli di registrazione di /attiva-accesso
- numero: «Il numero deve iniziare con il prefisso internazionale, per esempio +39 333 123 4567.», «Hai appena cambiato il numero: riprova fra N secondi.», «Il numero non è stato salvato: riprova.», «Il numero non è stato rimosso: riprova.», «La richiesta non è valida: ricarica la pagina e riprova.»
- tutte: servizio e rete, «La sessione non è più valida: entra di nuovo.»
PROVATO: dopo «Chiudi» il pulsante torna attivo mentre si vede ancora l'elenco vecchio, e un secondo tocco manda un'altra richiesta. «Annulla» chiude il modulo ma lascia l'errore vecchio. Aprendo «Rimuovi» o «Modifica» il fuoco resta sul pulsante, non entra nel campo. Aprendo «Attiva l'app di autenticazione» il fuoco si perde. Con i codici di recupero a schermo gli altri pulsanti restano attivi.

**Stili che servono:** pagina con barra chiara in alto: logo, «Torna ai tuoi negozi» (nuova); scheda bianca con h2; elenco di voci con un comando (nuovo); dati nome e valore a griglia (nuovo); pulsante con il bordo e pulsante che toglie (.toglie); pulsante NON PERMESSO, grigio, con la spiegazione sotto (nuovo: oggi .pulsante:disabled cambia solo il cursore); modulo che si apre dentro una voce, con «Annulla»; avviso di errore per sezione; avviso di riuscita (da decidere).

**Vincoli.**

1. Pulsanti dell'HTML iniziale, tutti disabled, elenco e ordine esatti (forms-before-hydration.test.ts 207-232). App attiva: Esci, Chiudi, Chiudi tutte le altre sessioni, Rimuovi, Rimuovi, Aggiungi una passkey, Modifica, Rimuovi il numero. App spenta: Esci, Chiudi, Chiudi tutte le altre sessioni, Rimuovi, Aggiungi una passkey, Attiva l'app di autenticazione, Modifica, Rimuovi il numero. Un pulsante in più o un comando nascosto dietro «Modifica» richiede di cambiare il test.  
2. I test cercano i pulsanti per nome ESATTO dentro la sezione (security-page.spec.ts 411-423): niente testo nascosto con il nome del dispositivo dentro il pulsante; usare aria-describedby.  
3. Le sezioni sono regioni con il nome del loro h2: tenere aria-labelledby e gli id.  
4. Il numero delle voci di elenco è contato (645): niente \<li> annidati.  
5. Il test legge «app» come parola separata da «Dove» (669-675): \<dt> e \<dd> non possono diventare in linea; a griglia va bene (provato).  
6. «Esci» resta nella voce «questa sessione»: i test aspettano che si accenda e lo premono lì (426-434, 768; accesso.ts 54-64). Un secondo «Esci» nella barra qui non rompe i test, che cercano dentro la sezione.  
7. Con un metodo attivo, nessun collegamento a /attiva-accesso dentro \<main> (538-541).  
8. Un solo campo di testo in «Numero di recupero» (747) e una sola «Password» in «Metodi di accesso» (854).  
9. aria-describedby punta alle spiegazioni: gli id metodi-spiegazione-… e numero-spiegazione restano.  
10. È la sola pagina di x-app che ADM-T08 cambia (vedi note).

## `app.<dominio>/sicurezza/conferma/<token>`

File: `src/app/x-app/sicurezza/conferma/[token]/page.tsx (9-20)`, `src/app/x-app/sicurezza/conferma/[token]/confirm-button.tsx (10-35)`, `src/server/auth/factor-enroll.ts (100-122)`

**A che cosa serve.** Confermare, dal link dell'email, che si vuole attivare il primo metodo di accesso da questo browser.

**Chi la vede.** Chi ha chiesto il link da /attiva-accesso. Senza sessione si passa da /accedi e si torna qui (page.tsx 12).

**Com'è fatta.**

1. h1 «Conferma l'attivazione»  
2. paragrafo «Conferma che vuoi attivare un metodo di accesso sicuro da questo browser.»  
3. pulsante «Conferma» (type=button)  
4. errore sotto

**Stati e messaggi.**

RIUSCITA: nessun messaggio, si va a /attiva-accesso (25); il next di prima si perde e il pulsante resta spento.  
ERRORI, role=alert:  
- «Il link non è più valido.»
- «Il link appartiene a un altro account.»
- «Il link si conferma da una sessione aperta con la password.»
- «Il link non è più valido: chiedine uno nuovo dalla pagina di attivazione.» (riserva, 22): la pagina non ha un collegamento a quella di attivazione
- servizio, rete, «La sessione non è più valida: entra di nuovo.»
FUOCO: si perde dopo l'errore.

**Stili che servono:** barra chiara, dal layout di `sicurezza/`; pulsante principale; avviso di errore; collegamento alla pagina di attivazione dopo un errore (nuovo, da decidere).

**Vincoli.**

1. Un solo pulsante, «Conferma», disabled nell'HTML iniziale (forms-before-hydration.test.ts 246-250).  
2. La pagina non deve confermare da sola all'apertura: gli scanner dei link lo consumerebbero (page.tsx 1-3).

## `app.<dominio>/n (i tuoi negozi)`

File: `src/app/x-app/n/page.tsx (15-46)`, `src/server/auth/shop-selector.ts`, `src/server/auth/permissions.ts (50-54: etichette dei ruoli)`

**A che cosa serve.** Scegliere il negozio.

**Chi la vede.** Chi è entrato e ha più di un negozio, oppure nessuno. Con un solo negozio si va subito alla sua pagina (20). Senza sessione si va ad /accedi; un titolare con la sola password va a /attiva-accesso (18-19).

**Com'è fatta.**

CON PIÙ NEGOZI (33-45): h1 «I tuoi negozi»; \<ul aria-label=I tuoi negozi>, in ordine di nome; ogni voce è: collegamento con il nome, «({indirizzo breve})», trattino, ruolo («Titolare», «Responsabile», «Contabile»).  
SENZA NEGOZI (21-32): h1 «Nessun negozio»; «Il tuo account non è collegato a nessun negozio attivo.»; «Se pensi che sia un errore, scrivi all'assistenza: assistenza@foondaco.com» (collegamento mailto).  
Non ci sono né «Esci» né «Sicurezza».

**Stati e messaggi.**

Nessun errore e nessuna attesa nella pagina. I negozi chiusi stanno nell'elenco senza nessun segno (letto).  
Da un host sbagliato: 404 della radice (17).

**Stili che servono:** pagina con barra chiara: logo, «Sicurezza», «Esci» (nuova); elenco di voci da toccare per intero, con nome, indirizzo breve e ruolo; pagina di solo messaggio per «Nessun negozio».

**Vincoli.**

1. Il test disegna la pagina con renderToStaticMarkup e sostituisce solo next/headers (shop-selector.test.ts 13-16): niente componenti async, niente Suspense, niente useRouter dentro page.tsx. Con useRouter dà «invariant expected app router to be mounted» (provato). Quindi la barra con «Esci» va in un layout, non nella pagina.  
2. Il nome accessibile del collegamento è esattamente il nome del negozio (shop-access.spec.ts 236-240; shop-selector.test.ts 490-493): ruolo e indirizzo breve fuori dal collegamento. Per rendere toccabile tutta la voce si allarga l'area con ::after, come .destinazione.  
3. In ogni voce c'è solo l'etichetta del proprio ruolo, e l'indirizzo breve anche fuori da href (494-500).  
4. Niente \<li> annidati: il test li legge con un'espressione semplice.  
5. h1 esatti: «I tuoi negozi», «Nessun negozio».

## `404 della radice: ogni percorso sconosciuto di app.<dominio>, compresi / e /favicon.ico`

File: `src/app/not-found.tsx (3-10)`, `src/proxy.ts (183-186: / va in /x-app, che non ha una pagina)`

**A che cosa serve.** Dire che l'indirizzo non esiste.

**Chi la vede.** Chiunque, su TUTTI gli host: app, pannello, sito del prodotto e siti dei negozi.

**Com'è fatta.**

h1 «Pagina non trovata»; paragrafo «L'indirizzo che hai aperto non esiste.» Nessun collegamento.

**Stati e messaggi.**

Nessuno.  
Anche https://app.\<dominio>/ finisce qui: il logo deve puntare a /n o ad /accedi, mai a /.

**Stili che servono:** pagina di solo messaggio, neutra: vale anche per i siti dei negozi.

**Vincoli.**

1. Nessun collegamento in TUTTA la pagina (shop-access.spec.ts 522-525): né logo cliccabile né «Vai al contenuto».  
2. Sta fuori dal layout di x-app (provato con Next 16.4.6, webpack e Turbopack): se lo stile si importa solo in x-app/layout.tsx questa pagina resta senza stile. Importarlo in not-found.tsx lo carica solo sulle pagine 404 (provato).  
3. Nessuna violazione della CSP (security-headers.spec.ts 26-33, 148-162): niente carattere scritto dentro il foglio.  
4. Il layout radice resta con \<html lang=it> senza altri attributi (layout-sentry.test.ts 41).

## `403 del gestionale: app.<dominio>/n/<negozio>/<pagina non permessa al ruolo>`

File: `src/app/x-gestione/[slug]/forbidden.tsx (4-14)`, `src/app/x-gestione/[slug]/layout.tsx (22-34)`

**A che cosa serve.** Dire che il ruolo non permette la pagina.

**Chi la vede.** Un membro del negozio senza quel permesso, per esempio il contabile su Membri.

**Com'è fatta.**

Dentro il layout del gestionale (menu). h1 «Accesso non consentito»; «Il tuo ruolo in questo negozio non permette di aprire questa pagina.»; collegamento «Torna ai tuoi negozi» verso /n.

**Stati e messaggi.**

Nessuno. La disegna il browser quando il JavaScript è pronto.

**Stili che servono:** pagina di solo messaggio dentro la cornice con il menu; collegamento da 48px.

**Vincoli.**

1. h1 esatto (shop-access.spec.ts 293).  
2. Chi ha un solo negozio, da «Torna ai tuoi negozi» finisce nella pagina iniziale del suo negozio: va bene.  
3. Le voci del menu le decide loadShopMenu, secondo il ruolo.

## `404 del gestionale: app.<dominio>/n/<negozio inesistente o di altri>`

File: `src/app/x-gestione/[slug]/not-found.tsx (5-15)`, `src/app/x-gestione/[slug]/layout.tsx (22-34)`

**A che cosa serve.** Stessa risposta per un negozio che non esiste e per uno di cui non si fa parte.

**Chi la vede.** Chi è entrato e apre un indirizzo sbagliato.

**Com'è fatta.**

Dentro il layout del gestionale. h1 «Pagina non trovata»; «Il negozio o la pagina che cerchi non esiste, oppure non fai parte di questo negozio.»; collegamento «Torna ai tuoi negozi» verso /n.

**Stati e messaggi.**

Nessuno.

**Stili che servono:** pagina di solo messaggio dentro la cornice con il menu; collegamento da 48px.

**Vincoli.**

1. Il nome del negozio non deve comparire da nessuna parte, nemmeno nei dati della pagina (shop-access.spec.ts 509-515).  
2. Chi non è membro non vede nessuna voce del negozio nel menu, nemmeno «Panoramica» (rev-codice.txt, n5; tests/integration/app/module-access.test.ts 614-622).

## `403 e 404 del proxy, senza corpo`

File: `src/proxy.ts (54-56, 196, 201, 209, 222, 229)`

**A che cosa serve.** Fermare le richieste sbagliate prima di Next.

**Chi la vede.** Chi scrive a mano un indirizzo come /n/NEGOZIO-A, con le maiuscole (222), un percorso rotto (196) o un sottodominio riservato (229). Il 403 (201) è per le richieste da un altro sito.

**Com'è fatta.**

Nessun contenuto: il browser mostra una pagina bianca o la sua.

**Stati e messaggi.**

Nessuno.

**Stili che servono:** .

**Vincoli.**

Lo stile non ci arriva. Il file è di yoo. Un messaggio vorrebbe dire cambiare il proxy: fuori dalla grafica, secondo me.

## `Errore 500 di una pagina (qualunque indirizzo di app, per esempio con il database fermo)`

File: `node_modules/next/dist/client/components/builtin/global-error.js (20-90): nel progetto non c'è né error.tsx né global-error.tsx`

**A che cosa serve.** Quello che si vede quando una pagina va in errore sul server. Non era nell'elenco, ma vale su questo host.

**Chi la vede.** Chiunque. Le pagine che leggono la sessione sono /attiva-accesso, /sicurezza, la conferma, /n e /invito (suppongo che vadano in errore tutte allo stesso modo).

**Com'è fatta.**

Provato in una piccola app con lo stesso Next 16.4.6, è la pagina di Next IN INGLESE: «This page couldn’t load», «A server error occurred. Reload to try again.», pulsante «Reload», in fondo «ERROR 1748560639». Nessuna lingua dichiarata, nessun nostro stile.

**Stati e messaggi.**

Senza JavaScript la pagina è bianca (provato).

**Stili che servono:** pagina di solo messaggio, in italiano, con «Ricarica».

**Vincoli.**

1. specs/08-operativita.md 381: chi aggiunge error.tsx o global-error.tsx deve chiamarci captureException, altrimenti Sentry perde l'errore.  
2. Un global-error.tsx ha il suo \<html> e il suo \<body> e deve importare lo stile da sé.  
3. Oggi viola 00 §7 (interfaccia in italiano, righe 129-133). Da decidere se entra nella grafica o in un compito a parte.

## `/api/account/recovery-phone e /api/account/sessions/revoke (solo POST)`

File: `src/app/x-app/api/account/recovery-phone/route.ts`, `src/app/x-app/api/account/sessions/revoke/route.ts`, `src/server/auth/account.ts (61-88)`

**A che cosa serve.** Servono a /sicurezza: cambiare il numero, chiudere una sessione.

**Chi la vede.** Nessuno: rispondono JSON.

**Com'è fatta.**

Nessuna grafica.

**Stati e messaggi.**

I loro messaggi compaiono in /sicurezza e sono elencati lì.

**Stili che servono:** .

**Vincoli.**

Niente da fare per la grafica. Le altre due voci trovate con find sono .gitkeep e _components/.

## Stili di base che servono

- 1. Cornice, in due forme. (a) ACCESSO, c'è già (.accesso, .accesso-marca, .accesso-modulo): /accedi, /recupera-password, /recupera-password/\<token>, /invito, /attiva-accesso. (b) PAGINA CON BARRA CHIARA, nuova (logo, «Torna ai tuoi negozi», «Sicurezza», «Esci»): /n e /sicurezza, compresa la conferma, che prende il layout di sicurezza/.
- 2. Pulsante: con il bordo, principale, che toglie (.pulsante, .principale, .toglie, ci sono già). Gli servono quattro stati: normale; non ancora pronto (disabled, stesso aspetto); in attesa (aria-busy, c'è già); NON PERMESSO (nuovo: grigio, con la spiegazione sotto).
- 3. Campo: etichetta sopra, alto 52px sul telefono e 56px sul tablet, errore (.campo, c'è già). Manca lo spazio fra l'ultimo campo e il pulsante quando in mezzo non c'è .accesso-riga: ho provato 16px.
- 4. Avviso: errore (role=alert) e riuscita (role=status), ci sono già. Nuovo: avviso neutro per «Chiusura della sessione in corso…» e «Sei entrato come …».
- 5. Titoli e testi: h1, h2, paragrafo, aiuto (.aiuto). Nomi, email e indirizzi IP lunghi vanno a capo.
- 6. Collegamento da 48px (.collegamento, c'è già).
- 7. Pagina di solo messaggio (nuova): 404, 403, invito non valido, nessun negozio, accesso già protetto, errore 500.
- 8. Scheda bianca con h2 (.scheda, c'è già): le tre sezioni di /sicurezza.
- 9. Elenco di voci con un comando (nuovo): sessioni, metodi di accesso, negozi.
- 10. Codice a larghezza fissa (nuovo): chiave a gruppi di 4 e 10 codici di recupero. Con cifre e lettere che non si confondono (0/O, 1/l).
- 11. Casella con testo (.spunta, c'è già) e variante allineata in alto per le clausole lunghe (nuova).
- 12. Dati nome e valore, \<dl> a griglia (nuovo): sessioni.
- 13. Gruppo di campi, \<fieldset> e \<legend> senza il bordo del browser (nuovo): clausole dell'invito.
- 14. Testo legale lungo: h2, h3, paragrafi, elenco di collegamenti, larghezza di lettura (nuovo): invito del titolare. Serve anche alla pagina delle condizioni del gestionale.

## Rischi

- CODICE CON L'EMAIL DENTRO (provato, difetto di oggi). Al passo 2 di /accedi il campo del codice si apre con l'email già scritta. Sul telefono, con il tastierino dei numeri, è peggio. Correzione provata su una copia: una key diversa per ogni passo, fuoco sul campo, errore azzerato passando al codice di recupero. Il campo si apre vuoto e con il fuoco in tutti e tre i modi.
- NESSUN RITORNO (provato). Dal passo del codice si esce solo ricaricando, e i messaggi mandano a comandi che lì non ci sono.
- TASTIERA DELLO SCHERMO. Oggi l'errore sta in fondo in tutte le pagine, sotto i pulsanti: la tastiera lo copre. La proposta lo sposta sopra i campi solo in Accedi: la regola va estesa a tutti i moduli.
- ALTEZZE MISURATE sul tablet orizzontale 1180x820 (limite 430 con la tastiera). Accedi: «Entra» finisce a 416, a 482 con un errore. Passo del codice con il ritorno indietro: «Verifica» a 268, 360 con il codice sbagliato, 412 con il blocco di 24 ore. Passo della chiave in /attiva-accesso: «Verifica» a 486, SOPRA il limite (556 sul telefono 390x844).
- CAMBIO DI APP. Chiave e codici di recupero vivono solo nella memoria della pagina (factor-flows.tsx 10-12). Chi passa all'app di autenticazione sullo stesso telefono può ritrovare la pagina ricaricata (suppongo). Persa la chiave si ricomincia; persi i codici, l'app è già attiva e non si rivedono più. Anche il gesto «tira per ricaricare» è un rischio (suppongo): si riduce con overscroll-behavior.
- CODICI DI RECUPERO: maiuscole, minuscole e trattino contano (confronto esatto in better-auth, two-factor/backup-codes/index.mjs 41). Il campo non ha autocapitalize=none: sul telefono la prima lettera può diventare maiuscola (suppongo).
- INVITO DEL TITOLARE: 4187px sul tablet orizzontale (5 schermi), 7043px sul telefono (più di 8). Nome, password, clausole e pulsante stanno tutti in fondo. Un \<details> chiuso rompe il test; un riquadro che scorre o un collegamento «Vai al modulo» no.
- /SICUREZZA: le azioni che tolgono partono al primo tocco. Dopo «Chiudi» il pulsante si riaccende sull'elenco vecchio, poi l'elenco scorre sotto il dito: facile chiudere la sessione sbagliata (provato il doppio invio).
- «ESCI» SENZA RETE porta ad /accedi come se fosse riuscito (activation-panel.tsx 90, provato): su un tablet condiviso la sessione può restare aperta. Conta di più ora che «Esci» entra nel menu.
- PULSANTI SPENTI CHE SEMBRANO ATTIVI. Nel foglio approvato .pulsante:disabled cambia solo il cursore. Va bene per i pochi istanti prima del JavaScript, non per i comandi non permessi di /sicurezza: con il dito il cursore non si vede.
- ATTESA FINO A 30 SECONDI dopo 5 password sbagliate, senza testo. E dopo un accesso riuscito «Entra» si riaccende prima che la pagina cambi: il segno che gira sparirebbe troppo presto.
- FUOCO PERSO a ogni errore dato con il tocco e a ogni cambio di passo, in tutte le pagine (provato). Chi usa tastiera o lettore di schermo riparte dall'inizio.
- PAGINE SENZA USCITA: /recupera-password, invito non valido, amministratore in /attiva-accesso, conferma con link scaduto, /sicurezza, /n (né «Esci» né «Sicurezza»).
- TUTTE LE PAGINE CAMBIANO INSIEME. Importando il foglio nel layout, le pagine senza classi restano con campi e pulsanti alti 21-23px (misurato). Vanno vestite tutte nello stesso rilascio, oppure il foglio si importa pagina per pagina.
- 404 DELLA RADICE ED ERRORE 500 stanno fuori dal layout di x-app: senza un passo apposta restano senza stile, e il 500 è in inglese (provato).
- LARGHEZZA. A 360px, il minimo di 00 §7 (riga 132), non esce niente. A 320px esce solo un indirizzo IPv6 lungo in /sicurezza, di 40px; le tre etichette più lunghe vanno a capo.
- ZOOM SU iPHONE. I campi approvati hanno testo da 16px sul telefono e 18px sul tablet: sotto 16px iOS ingrandisce la pagina (suppongo). Da non ridurre.
- PRIMI MESSAGGI DA CORREGGERE: «Invalid email» in inglese; «Accesso con la passkey non riuscito.» a chi ha solo chiuso la finestra.

## Note

- METODO. «Provato» vuol dire: componenti veri del progetto in Chromium, con risposte finte di /api; per layout, 404 e 500 una piccola app con lo stesso Next 16.4.6. L'app vera non l'ho avviata. Safari, iPhone e Android non li ho provati.
- FILE TROVATI con find in src/app/x-app: 18 più .gitkeep, cioè 8 pagine, 7 componenti, 2 API e 1 file comune. Nessun layout, error, loading, forbidden o not-found in quella cartella.
- ADM-T08 (specs/07-pannello-admin.md 61-75, di joo, corsie.txt 36) di x-app tocca SOLO /sicurezza. In security-panel.tsx aggiunge la spiegazione PASSKEY_REQUIRED (HINT_ORDER, methodHint) e non propone «Attiva l'app di autenticazione» a chi non ha una password. Cambia anche src/server/auth/account.ts, tests/integration/app/security-page.test.ts e securityState in forms-before-hydration.test.ts, e aggiunge prove e2e. Il resto è sul pannello (x-admin). La riga 67 dice che il login di app resta fuori. Quindi la grafica di /sicurezza va dopo ADM-T08, le altre pagine non aspettano.
- DI CHI SONO I FILE. src/app/x-*, src/app/layout.tsx e ciò che non è in tabella sono di joo (docs/due-postazioni.md, «Proprietà dei file»). Se la grafica la scrive yoo serve un'eccezione pianificata; altrimenti i compiti vanno a joo.
- SPECIFICHE DA AGGIORNARE. specs/03-accesso-ruoli.md 194 dice che «Disattiva» non chiede conferma: contrasta con la decisione 5 dell'utente. La riga 193 fissa le etichette di /sicurezza e dice che lì nessuna azione chiede conferma: resta così, a meno che l'utente decida altro. docs/grafica/README.md rimanda già a specs/11-grafica.md, che oggi non esiste.
- DOVE METTERE CORNICE E STILE. Il foglio in un nuovo src/app/x-app/layout.tsx (ammesso da access-boundary.test.ts 1294-1297), più un import in src/app/not-found.tsx. Il layout non conosce la pagina: la cornice di accesso si mette nelle pagine, la barra con «Esci» in layout propri di n/ e sicurezza/ (quello di sicurezza/ vale anche per la conferma). Gruppi di cartelle no: i test importano per percorso.
- «INVALID EMAIL»: la correzione non può stare in MESSAGES di auth-client.ts. Il test tests/unit/lib/auth-client.test.ts 259 e 283-289 vuole che INVALID_EMAIL senza messaggio mostri il testo di riserva. Va tradotta in login-form.tsx, per esempio con il testo degli inviti: «L'indirizzo email non è valido: controllalo e riprova.»
- LA PAGINA DI ACCESSO APPROVATA non rompe nessun test, da quello che ho letto: ordine, errore sopra, icona e aria-describedby vanno bene.
- TITOLI DELLE SCHEDE: oggi nessuna pagina ha un titolo e nessun test li controlla. Un metadata fisso funziona («Accedi · Foondaco», provato). Nel gestionale è ammesso metadata ma non generateMetadata (access-boundary.test.ts 182-192).
- FUOCO: nessun test lo controlla oggi. autoFocus non è vietato dal lint (eslint-config-next non attiva quella regola).
- DA CHIEDERE ALL'UTENTE: 1) in /sicurezza, conferma per «Rimuovi», «Chiudi tutte le altre sessioni» e «Rimuovi il numero»? 2) messaggi di riuscita in /sicurezza? 3) collegamento «Torna all'accesso» nelle pagine del recupero? 4) la regola dei 10 caratteri scritta prima? 5) la pagina di errore 500 in italiano, adesso o in un compito a parte? 6) come presentare le condizioni lunghe nell'invito del titolare?
