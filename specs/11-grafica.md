# 11 — Grafica del gestionale e dell'accesso

Obiettivo: dare all'accesso e al gestionale l'aspetto approvato dall'utente il 01/01/2027, comodo prima di tutto sul tablet, con un menu sempre a portata di mano. È la prima area dopo la fase 0.

**Che cosa non cambia.** Indirizzi, permessi, regole del server e dati restano quelli di oggi: nessuna migrazione, nessuna variabile d'ambiente, nessuna dipendenza di produzione nuova. C'è una sola dipendenza di sviluppo nuova, `axe-core`, per i controlli automatici di accessibilità (GRA-005).

**Dove vale.** Nelle «due aree» di `app.{{DOMINIO}}`:
- l'**accesso**, `src/app/x-app/`: login, inviti, recupero della password, attivazione, scelta del negozio, sicurezza;
- il **gestionale**, `src/app/x-gestione/[slug]/`.

Le pagine dei moduli non esistono ancora e nessun compito di quest'area le scrive: quando nasceranno seguiranno questo documento (00 §7).

**Dove non vale.** Pannello dell'amministratore, sito del prodotto e pagine legali, siti dei negozi, email, il 404 della radice (`src/app/not-found.tsx` risponde su ogni host e resta senza stile), l'accesso dei commessi con il PIN (`10-rinviato.md` §1), l'app installabile, il tema scuro.

**La proposta approvata** sta in `docs/grafica/` (il suo `README.md` spiega i file): pagine di prova, foglio di stile, carattere, icone e immagini. Da lì vengono misure, testi e stati. Dove una pagina della proposta e questo documento dicono cose diverse, vale questo documento.

**L'inventario** del codice di oggi sta in `docs/grafica/inventario/`: le pagine, i fatti tecnici provati e i test, riga per riga. Il piano di ogni compito parte da lì.

## Decisioni dell'utente (01/01/2027)

1. **Marchio e colori.** Logo «V1, blocchi + scintilla», versione «a · Originale»; cobalto per i comandi principali, blu scuro per testi e menu, un colore per ogni modulo; carattere Space Grotesk.
2. **Chi e dove.** Il gestionale lo usano titolare, commessi e commercialista, soprattutto sul tablet. I commessi entreranno con il modulo cassa; il menu ha già lo spazio per le voci dei moduli.
3. **Tono.** Si dà del tu, con parole semplici e amichevoli.
4. **Pagine approvate.** Accesso, pagina iniziale del negozio e membri, come in `docs/grafica/`. Le altre pagine prendono lo stesso stile.
5. **Le pagine del negozio stanno nel menu**, e restano anche sulla pagina iniziale. Cambia la decisione del 7/12/2026 «il menu mostra solo i moduli» (04, MOD-T03, nota (12)).
6. **«Disattiva» chiede conferma.** Cambia la nota (8)(a) di ACC-T05 (03).

## Requisiti

«Ogni pagina» vuol dire, in un compito, le pagine che quel compito veste (§Compiti); alla fine di GRA-T06 vuol dire tutte le pagine delle due aree. «Comando» vuol dire pulsante, collegamento, campo, scelta o spunta. Di una spunta, e di una scelta a pallino (come quelle del piano in Abbonamento), si misura l'etichetta che la contiene, perché si tocca tutta.

### Fondamenta

**GRA-001 — Un posto solo per colori e misure.** Il sistema DEVE prendere colori, misure e angoli delle due aree da `src/ui/tokens.css`, con i valori di §Colori e §Testi e misure.
- Accettazione (unità): le variabili del file hanno i valori delle tabelle; in `src/ui/`, `src/app/x-app/`, `src/app/x-gestione/` e `src/modules/` nessun altro file contiene un colore scritto a mano né un attributo `style`. Eccezioni: i disegni dentro `url("data:…")`, `currentColor`, `transparent`, i colori di sistema nelle regole `forced-colors` e l'icona della scheda, che è un'immagine e non può leggere le variabili: per l'icona il test controlla che i suoi colori siano fra quelli di `tokens.css`.

**GRA-002 — Carattere.** Il sistema DEVE scrivere le due aree in Space Grotesk, servito dall'app stessa. Se il carattere non arriva, la pagina DEVE restare leggibile con quello di sistema.
- Accettazione: (e2e) su ogni pagina il carattere caricato è Space Grotesk; il browser non chiede niente ad altri host (a parte Sentry, dove è configurato); nessuna violazione della Content-Security-Policy; con la richiesta del carattere annullata la pagina resta leggibile, con il carattere di sistema, e non scorre di lato. (Unità) La regola `@font-face` ha `font-display: swap`; le licenze del carattere e delle icone stanno accanto ai loro file.

**GRA-003 — Le altre aree non cambiano.** Pannello, sito del prodotto, siti dei negozi e 404 della radice NON DEVONO ricevere i fogli di stile delle due aree.
- Accettazione (e2e): le risposte di `admin.{{DOMINIO}}/accedi`, `{{DOMINIO}}/condizioni` (la radice del sito del prodotto è un 404), `<slug>.{{DOMINIO}}/` e di un indirizzo inesistente su `app` non contengono fogli di stile, mentre nella stessa prova la risposta di `app.{{DOMINIO}}/accedi` (da GRA-T02 anche quella di una pagina del negozio) li contiene.

**GRA-004 — Schermi.** Ogni pagina DEVE essere comoda su schermi larghi da 320 a 1920 pixel, con il tablet come caso principale.
- Accettazione (e2e, su §Schermi di prova): la pagina non scorre in orizzontale e nessun testo è tagliato o coperto, tranne quello scritto o scelto in un campo più stretto e le voci di un menu che scorre (GRA-013); ogni comando è alto e largo almeno 48 pixel, tranne i collegamenti dentro una frase; i testi sono di almeno 15 pixel, e sul tablet di almeno 18 (le voci del menu di almeno 16); i campi sono di almeno 16 pixel, perché sotto questa misura Safari ingrandisce la pagina quando si tocca un campo.
- Le stesse prove passano con il testo del browser a 24 pixel invece di 16 su tutti gli schermi, e con lo zoom al 200% (finestra dimezzata) su quelli Tablet e Computer: lì valgono le misure del telefono, quindi i testi sono di almeno 15 pixel.

**GRA-005 — Accessibilità.** Ogni pagina DEVE rispettare le WCAG 2.2, livello AA.
- Accettazione: (unità) i contrasti di §Contrasti, calcolati dalle variabili, sono almeno 4,5 per i testi e 3 per i segni; (e2e) `axe-core` non trova violazioni delle regole WCAG A e AA in nessuno stato della pagina (normale, errore, attesa, riquadri e menu aperti); (e2e) con la sola tastiera si raggiunge ogni comando, nell'ordine in cui si legge e con il fuoco sempre visibile; nel gestionale il primo è «Vai al contenuto», che salta il menu; (e2e) con «riduci movimento» niente si muove; con i colori forzati voce aperta, spunta e scelta restano riconoscibili.

**GRA-006 — Pulsanti e attesa.** QUANDO l'utente preme un comando che aspetta il server, il sistema DEVE mostrarlo subito su quel pulsante e NON DEVE mandare una seconda richiesta.
- (a) In attesa il pulsante premuto tiene il suo colore, mostra un segno che gira e ha `aria-busy="true"`. Gli altri dello stesso riquadro diventano grigi e non rispondono, anche se stanno in moduli diversi o fuori da un modulo: nei membri tutti i comandi di quella persona, in Abbonamento e in «Sicurezza» quelli della stessa sezione. Ai lettori di schermo il segno non dice niente: un elemento fuori dal pulsante con `aria-live="polite"`, vuoto il resto del tempo, dice «Attendi…» (WCAG 4.1.3). Non `role="status"`: un test di Esporta i dati lo vieta quando non c'è un esito.
- (b) Finché la pagina non è pronta restano disattivati, ma con l'aspetto di sempre, i pulsanti che senza JavaScript non farebbero niente: quelli di ACC-015, «Menu», «Esci», i comandi di Membri e di Abbonamento, il portale dei pagamenti. La pagina non deve sembrare guasta mentre si carica. Restano attivi da subito i moduli in cui un tocco non va perso: i filtri del registro, «Richiedi l'esportazione» (08), «Salva i dati fiscali» e «Accetta le condizioni». Lì due tocchi prima che la pagina sia pronta possono mandare due richieste (provato), e si accetta: la seconda ripete la prima e non fa danni. Anche «Modifica» si apre da subito (GRA-031).
- (c) Un comando che in quel momento non si può usare è grigio, e accanto c'è scritto il perché.
- (d) Il fuoco non si perde: dopo la risposta sta sul messaggio, sul campo da correggere o sul pulsante premuto. Se l'azione porta a un'altra pagina, il fuoco va sul messaggio con cui quella si apre (GRA-009); se non c'è nessun messaggio, la regola non vale.
- Accettazione: (e2e) a pagina pronta e con la risposta trattenuta, due tocchi veloci mandano una sola richiesta, il segno si vede e l'elemento `aria-live` dice «Attendi…»; finita l'attesa `document.activeElement` non è `<body>`, con la sola eccezione di (d); con i soli file `.js` trattenuti i pulsanti hanno gli stessi colori di quando la pagina è pronta; un comando che non si può usare è grigio e ha il perché accanto. (Unità) HTML iniziale: `disabled` sui pulsanti del primo gruppo di (b) e su nessuno del secondo; nessun `aria-busy`.

**GRA-007 — Dita e mouse.** Ogni comando DEVE reagire visibilmente quando lo si preme. Gli effetti al passaggio del mouse DEVONO esserci solo dove c'è un puntatore vero: con le dita resterebbero accesi dopo il tocco.
- Accettazione (unità, sul testo dei fogli): ogni regola `:hover` sta dentro `@media (hover: hover)`; pulsanti, collegamenti, voci del menu e caselle hanno una regola `:active` (campi, scelte e spunte rispondono già con il fuoco o con il segno).

**GRA-008 — Scheda del browser e nome del negozio.** Ogni pagina DEVE avere un titolo «<Pagina> · {{PRODOTTO}}», con l'iniziale maiuscola, e l'icona del marchio. Quello della pagina iniziale è «Panoramica · {{PRODOTTO}}». Nel titolo il nome del negozio non c'è: sotto `x-gestione` sono ammessi solo `metadata` scritti nel codice (test di architettura di NEG-007). Il nome DEVE stare nella pagina, sopra l'`<h1>`, come in `membri.html`: in ogni pagina del negozio dopo un accesso riuscito, tranne la iniziale, dove è l'`<h1>` stesso.
- «Accesso non consentito» e «Pagina non trovata» non mostrano mai il nome del negozio, e nella scheda tengono il titolo della pagina chiesta: Next non usa il `metadata` di `forbidden.tsx` e `not-found.tsx` (misurato), quindi lì non si scrive.
- Accettazione: (e2e) il titolo di ogni pagina, tranne quelle due; l'icona dichiarata nella pagina si carica e, se è un file, risponde 200 sull'host `app`. (Integrazione) Il nome del negozio c'è nelle pagine vestite e manca in quelle due.

**GRA-009 — Messaggi.** Il messaggio che segue un'azione DEVE comparire nella parte visibile dello schermo, dire che cosa è successo e che cosa fare, ed essere annunciato ai lettori di schermo. I toni sono tre, riconoscibili anche senza colori grazie all'icona: riuscito, informazione, errore. L'icona dell'informazione, che la proposta non ha, è `info` di Lucide.
- Un messaggio che arriva con un caricamento intero (`?modifica=…`, `?checkout=…`, `?esito=…`, `?da=…`) è già nella pagina quando si apre, e un lettore di schermo non lo annuncia da solo: prende il fuoco all'apertura (GRA-006 (d)).
- Se un comando del negozio riceve 404 `NOT_FOUND`, la pagina si ricarica per intero invece di mostrare «Negozio non trovato.»: a chi non ha più la sessione il server apre `/accedi`.
- Accettazione (e2e): ogni messaggio che una pagina mostra dopo un'azione sta dentro lo schermo senza scorrere e ha `role="alert"` o `role="status"`; per quelli che arrivano con un caricamento intero il fuoco è sul messaggio. L'azione si fa due volte, con la finestra già da tablet e già da telefono.

### Menu del gestionale

**GRA-010 — Tre forme, un solo menu.** Il menu DEVE avere la forma di §Forme del menu: colonna, fascia, oppure barra con il pulsante «Menu».
- Accettazione (e2e): su ogni schermo di prova la forma è quella della tabella; in colonna e in fascia le voci sono già nella pagina, senza aprire niente (se l'altezza non basta per tutte vale GRA-013). (Integrazione) Ogni voce compare una volta sola nell'HTML del server.

**GRA-011 — Voci.** QUANDO l'accesso al negozio riesce, il menu DEVE mostrare, in quest'ordine: «Panoramica»; le voci dei moduli (04 MOD-003); le pagine del negozio che il ruolo può vedere (§Voci); in fondo «I tuoi negozi», solo a chi ha almeno un altro negozio, «Sicurezza» ed «Esci».
- Accettazione: (unità) la funzione delle voci, per ogni ruolo e con moduli di prova; (integrazione) il layout per titolare, responsabile e contabile, con uno e con due negozi; menu e caselle della pagina iniziale nascono dallo stesso elenco. (e2e) Il titolare che si toglie il ruolo vede subito il menu del ruolo nuovo; chi accetta le condizioni vede subito le voci.

**GRA-012 — Senza accesso, niente del negozio.** QUANDO l'accesso è rifiutato, il menu NON DEVE contenere niente del negozio: né voci, né nome, né slug. A chi ha una sessione restano «I tuoi negozi» (se ne ha un altro), «Sicurezza» ed «Esci»; a chi non ce l'ha resta solo il marchio. Il layout arriva al browser anche con le risposte 404, 403 e 307.
- Accettazione (integrazione): il layout per chi non è membro, per chi non ha una sessione, per un titolare entrato con la sola password (ACC-003), per un negozio chiuso e per uno con le condizioni da accettare.

**GRA-013 — Voce aperta.** La voce della pagina aperta DEVE essere segnata, una sola alla volta. Se le voci non stanno tutte nello schermo, il menu DEVE farlo capire con un segno, non solo sfumando l'ultima.
- Accettazione (e2e): aprendo ogni pagina, `aria-current="page"` sta su quella voce e su nessun'altra, anche dopo un clic nel menu; il segno c'è solo quando una voce non si vede intera, e sparisce arrivati in fondo. Con il menu approvato succede al titolare a 962×601, 844×390 e 590×410 e, con «I tuoi negozi», anche a 944×656 e 375×553; sugli altri schermi di prova le voci ci stanno tutte.

**GRA-014 — Menu del telefono.** Nella forma a barra il pulsante «Menu» DEVE aprire l'elenco in una finestra di dialogo. Si chiude con «Chiudi», con Esc, quando si apre una pagina o si tocca la voce di quella già aperta e, dove il menu non copre tutto lo schermo (il telefono girato), toccando fuori. Chiusa la finestra, il fuoco torna su «Menu»: lo rimette il codice, perché in Safari un pulsante toccato non prende il fuoco. Per i lettori di schermo la finestra si chiama «Menu del negozio».
- Se con la finestra aperta lo schermo passa alla colonna o alla fascia, per esempio girando un tablet piccolo (601×962 è barra, 962×601 è colonna), la finestra DEVE chiudersi da sola: altrimenti `showModal()` tiene bloccata la pagina anche quando la finestra non si vede più (provato in Chromium e in WebKit).
- Accettazione (e2e): i quattro modi di chiudere, «toccando fuori» a 844×390; il tocco sulla voce della pagina già aperta; con il menu aperto a 601×962, portando lo schermo a 962×601 la finestra si chiude e un tocco su una voce apre la pagina; il nome della finestra, che `axe-core` non controlla; `aria-expanded` segue lo stato; finché la finestra è aperta la pagina sotto non scorre e non si raggiunge con la tastiera.

**GRA-015 — «Esci» e fine della sessione.** QUANDO l'utente preme «Esci», il sistema DEVE chiudere la sessione sul server e poi aprire `/accedi` con un caricamento intero. Se la sessione era già scaduta, vale come riuscito. Se la chiusura non riesce, DEVE restare sulla pagina e dirlo.
- Se la sessione finisce senza «Esci» (chiusa da un altro dispositivo, password recuperata, scaduta) e ad `/accedi` si arriva con il router, la pagina DEVE ricaricarsi subito per intero.
- Una pagina delle due aree che torna dalla memoria del browser, con «Indietro», DEVE ricaricarsi.
- Le altre schede dello stesso browser aperte sul gestionale, su `/n` o su `/sicurezza` DOVREBBERO andare anche loro ad `/accedi`, con un caricamento intero.
- Motivo: le pagine già viste restano in memoria finché il documento non si ricarica, e il router non lo ricarica. In due app di prova con la stessa versione di Next (01/01/2027) «Indietro» mostrava i dati del negozio senza chiedere niente al server, sia dopo l'uscita sia dopo una sessione finita a pagina aperta; con il caricamento intero non succedeva più. Su un tablet del banco non deve succedere.
- Accettazione (e2e): dal menu, da «Sicurezza» e dall'attivazione, dopo «Esci» la riga della sessione non c'è più e «Indietro», anche due volte, non mostra dati del negozio; con la sessione fatta scadere (orari della riga spostati indietro, ACC-007; non la riga cancellata, che riesce comunque) «Esci» porta ad `/accedi`; con la riga della sessione cancellata a pagina aperta, un tocco su una voce porta ad `/accedi` e «Indietro», anche due volte, non mostra dati del negozio; un evento `pageshow` con `persisted: true` fa ricaricare la pagina; con due schede dello stesso browser sul negozio, «Esci» nella prima porta anche la seconda ad `/accedi`; con la rete interrotta compare «Uscita non riuscita: controlla la connessione e riprova.» e la sessione vale ancora.

### Pagina iniziale del negozio

**GRA-020 — Caselle.** La pagina iniziale DEVE mostrare il nome del negozio, il ruolo di chi è entrato e una casella per ogni pagina che il ruolo può vedere: icona, nome e una riga che la spiega, nell'ordine del menu. Tutta la casella si tocca, ma il nome del collegamento resta il solo nome della pagina.
- Accettazione: (integrazione) caselle e testi di §Voci per i tre ruoli; (e2e) un tocco in un angolo della casella apre la pagina; con sei caselle (titolare) e con due (responsabile e contabile) ogni riga è piena fino al bordo destro.

**GRA-021 — Avviso sul pagamento.** L'avviso di BIL-010 e BIL-011 DEVE stare sopra il titolo in tutte le pagine che lo mostrano, con l'aspetto di un errore. Testi, collegamento e ruoli non cambiano.
- Accettazione (e2e): pagamento non riuscito e negozio sospeso, per il titolare e per un altro ruolo.

### Membri

**GRA-030 — Elenco.** Ogni persona DEVE avere nome, email, ruolo e stato. Chi guarda si riconosce dal «(tu)» accanto al nome; chi è disattivato si riconosce anche senza colori.
- Accettazione: (integrazione) «(tu)» su una sola riga, quella di chi è entrato; (e2e) nomi ed email lunghi vanno a capo senza allargare la pagina.

**GRA-031 — «Modifica».** Chi può gestire i membri DEVE trovare accanto a ogni membro attivo «Modifica», che apre i comandi di quella persona (un `<details>`, come nella proposta). All'ingresso sono tutti chiusi; aprirne uno non chiude gli altri e non sposta né il pulsante premuto né le persone che stanno sopra. Da aperto il pulsante dice «Chiudi». I lettori di schermo leggono sempre, insieme al pulsante, il nome della persona.
- Accettazione (e2e): due tocchi ravvicinati su «Modifica» di una persona, con un'altra già aperta, non inviano niente; da chiuso e da aperto il pulsante ha il nome della persona nel nome o nella descrizione accessibile.

**GRA-032 — Conferma di «Disattiva».** QUANDO il titolare preme «Disattiva», il sistema DEVE chiedere conferma nello stesso riquadro, e NON DEVE disattivare nessuno finché non preme «Sì, disattiva».
- Testo: «**Disattivi Marco Conti?** Non potrà più entrare. Per tornare servirà un nuovo invito.», con «Sì, disattiva» e «Annulla». Sulla propria riga: «**Vuoi toglierti da questo negozio?** Non potrai più entrare. Per tornare servirà un nuovo invito.», con gli stessi due pulsanti. «Disattiva» da sola non invia niente, nemmeno prima che la pagina sia pronta.
- «Annulla» sta dove stava «Disattiva»: la conferma è alta quanto il riquadro che sostituisce, spiegazione del ruolo compresa. Le altezze di `.conferma` in `stile.css` sono di prima della spiegazione e vanno rifatte.
- All'apertura il fuoco va su «Annulla», che come «Sì, disattiva» ha la domanda in `aria-describedby`. Nel primo mezzo secondo «Sì, disattiva» ha l'attributo `disabled` ma l'aspetto di sempre (eccezione a GRA-006 (c)).
- Accettazione (e2e): due tocchi veloci nello stesso punto lasciano la persona attiva e non scrivono righe `member_deactivated`; su ogni schermo di prova il centro di «Disattiva» cade dentro «Annulla», e le persone sotto non si spostano; premuto «Disattiva» con la tastiera il fuoco è su «Annulla», e due `Invio` di seguito lasciano la persona attiva; «Annulla» riporta ai comandi, con il fuoco su «Disattiva»; con l'orologio di Playwright fermo (`page.clock`) «Sì, disattiva» è ancora disattivato a 499 millisecondi, a 500 funziona e disattiva la persona.

**GRA-033 — Cambio di ruolo.** «Cambia ruolo» DEVE accendersi solo quando il ruolo scelto è diverso da quello attuale. Sotto la scelta c'è la spiegazione del ruolo (§Testi), che comincia con «Ruolo attuale.» finché non si sceglie altro. Se il cambio tocca un titolare, prima di inviare si legge già: «Per cambiare un titolare serve un accesso con la passkey o con l’app di autenticazione fatto da meno di 5 minuti. Se è passato più tempo, esci e rientra.» (ACC-011), con i minuti presi da `platform.factors.recentAuthMinutes`.
- Dopo la risposta la scelta, la spiegazione e «Cambia ruolo» DEVONO parlare dello stesso ruolo: dopo un errore quello che si era scelto; dopo un cambio riuscito quello nuovo, con «Ruolo attuale.» e il pulsante spento. Non viene da sé: finita l'azione di un `<form action>` React azzera il modulo, e la scelta torna alla prima voce («Titolare») o al ruolo di prima, che un secondo tocco invierebbe. Basta `onReset={(event) => event.preventDefault()}` su quel modulo (provato con React 19.3.1 e con quello di Next 16.4.6).
- Accettazione: (e2e) i due stati del pulsante; la spiegazione segue la scelta; dopo un errore e dopo un cambio riuscito la scelta mostra il ruolo di cui parla la spiegazione; scegliendo uno dopo l'altro i tre ruoli, «Cambia ruolo» e «Disattiva» restano fermi (lo spazio dei testi è già riservato, oppure i testi stanno sotto i comandi: lo fissa il disegno del piano); il testo sull'accesso recente compare scegliendo «Titolare» e sulla riga di un titolare. (Integrazione) Un membro con un ruolo fuori dai tre ha «Scegli il ruolo» come prima opzione.

**GRA-034 — Esiti.** Un'azione riuscita su un altro membro DEVE dirlo sopra l'elenco («Marco Conti ora è Contabile.», «Hai disattivato Marco Conti.»), con il fuoco sul messaggio. Un errore DEVE comparire nella riga di quella persona, sotto il riquadro dei comandi e fuori da esso, così si legge anche a riquadro chiuso.
- Accettazione (e2e): i due messaggi riusciti e un errore (`RECENT_STRONG_AUTH_REQUIRED`), con il fuoco e il `role`.

**GRA-035 — Invito.** Il modulo DEVE dire che cosa succede prima e dopo l'invio. Prima: «Riceverà un’email con il link per entrare. Vale anche per chi è disattivato.», e la spiegazione del ruolo scelto; con «Titolare» anche l'avviso di GRA-033, che qui comincia con «Per invitare un titolare…» (ACC-011). Dopo: «Invito inviato a <email>.» e «Comparirà nell’elenco quando avrà accettato. Il link vale 7 giorni.», con i giorni presi da `platform.invitationDays`.
- Accettazione (e2e): i testi prima e dopo; l'avviso compare scegliendo «Titolare» e sparisce cambiando ruolo; dopo l'invio, anche con «Titolare», il modulo è vuoto e il ruolo torna «Contabile», con la sua spiegazione e senza l'avviso; un errore non cancella l'email scritta.

**GRA-036 — Chi non può, e l'unico titolare.** Chi può solo guardare DEVE leggere «Solo il titolare può invitare persone e cambiare i ruoli.» e non vedere comandi. Sulla riga dell'unico titolare attivo, al posto dei comandi, il riquadro DEVE dire «Il negozio deve avere almeno un titolare attivo: nomina prima un altro titolare.» Il controllo del server di ACC-011 resta.
- Accettazione (e2e): la pagina del responsabile; il riquadro con un titolare e con due.

### Accesso

**GRA-040 — Pagina di accesso.** La pagina DEVE mostrare, nell'ordine: email, password, «Ricordami» e «Password dimenticata?», «Entra», «Entra con la passkey» con la sua spiegazione, e che cosa fare se non si ha ancora un accesso. Sul tablet in orizzontale, con la tastiera aperta, i due campi DEVONO restare visibili (con un messaggio sopra, dove l'altezza non basta, almeno «Email»); «Entra» DOVREBBE, dove l'altezza basta e sopra non c'è un messaggio: per inviare vale anche `Invio`.
- Accettazione (e2e): testi e ordine; con il tocco acceso e contando una tastiera di 390 pixel, a 1180×820 il bordo basso di «Entra» sta entro 430 pixel e, con un messaggio d'errore, ci stanno i due campi; a 1024×768 i due campi stanno entro 378, anche con «Email o password non corrette.», e con un messaggio di due o tre righe ci sta almeno «Email»; `Invio` nel campo della password equivale a «Entra».
- [VERIFICA] L'altezza vera della tastiera, perché 390 è una stima: nel piano di GRA-T01 l'utente manda una schermata del suo tablet in orizzontale su `/accedi`, con la tastiera aperta.

**GRA-041 — Errori di accesso.** Un errore DEVE comparire sopra i campi, in italiano qualunque sia la causa, senza cancellare quello che è scritto. Email e password prendono il bordo rosso solo se sono sbagliate loro, non per una passkey annullata o un guasto. Campi vuoti e indirizzi senza chiocciola li ferma il browser con il suo avviso, come oggi.
- Accettazione (e2e): password sbagliata; un indirizzo che il browser accetta e il server no (`mario@negozio`, oggi «Invalid email»), con «L'indirizzo email non è valido: controllalo e riprova.» e il bordo rosso solo su «Email» (si traduce in `login-form.tsx`, perché un test fissa com'è `auth-client.ts`); passkey annullata; server che non risponde. Dentro `main` c'è un solo `role="alert"` ogni volta, nessun testo è in inglese, i campi sono ancora pieni e nei primi due casi il fuoco è su «Email».

**GRA-042 — Passo del codice.** Per chi ha l'app di autenticazione, il passo del codice DEVE aprirsi con il campo vuoto e il fuoco dentro, senza l'errore di prima, e avere un comando per tornare a email e password. Vale anche passando al codice di recupero e tornando indietro.
- Accettazione (e2e): i passi avanti e indietro; il campo non contiene mai l'email (oggi si apre con l'email già scritta: difetto trovato il 01/01/2027).

**GRA-043 — Attesa dell'accesso.** Dopo «Entra» l'attesa DEVE durare finché compare la pagina nuova: il pulsante non torna attivo fra la risposta e il cambio di pagina. Vale anche per «Entra con la passkey» e per «Verifica». Se la risposta tarda più di 5 secondi (ACC-004 rallenta apposta chi ha sbagliato più volte) la pagina DOVREBBE dire «Ci vuole più del solito: aspetta ancora un momento.», con lo stesso elemento `aria-live` di GRA-006, che in quel caso si vede. Con la passkey quel testo non compare: lì si aspetta la persona, non il server.
- Accettazione (e2e): con la risposta e la pagina successiva trattenute, «Entra» resta in attesa; oltre i 5 secondi compare il testo.

**GRA-044 — Nessun vicolo cieco.** Ogni pagina dell'accesso DEVE avere un'uscita visibile: il ritorno ad «Accedi», al gestionale, oppure «Esci». «Sicurezza» ha in alto «Torna al gestionale»; la scelta del negozio ha «Sicurezza» ed «Esci».
- Accettazione (e2e): recupero della password, invito non più valido, attivazione (in ognuno dei suoi stati), conferma con link scaduto, scelta del negozio e sicurezza hanno almeno un comando che porta fuori, e quel comando funziona.

### Le altre pagine

**GRA-050 — Mai una pagina rotta a metà strada.** Le pagine che un compito non ha ancora vestito DEVONO restare leggibili e usabili con lo stile di base: margini, titoli, campi, pulsanti, tabelle ed elenchi senza classi.
- Accettazione (e2e): dopo ogni compito, tutte le pagine delle aree che hanno già il foglio (l'accesso da GRA-T01, anche il gestionale da GRA-T02) hanno almeno 16 pixel di margine attorno al testo, e pulsanti, campi e scelte alti almeno 44 pixel; una tabella larga scorre da sola, dentro il suo riquadro, e non fa scorrere la pagina.

**GRA-051 — Tabelle che si leggono sul tablet.** Fatture, registro ed esportazioni DEVONO leggersi senza scorrere in orizzontale: dove le colonne non ci stanno, ogni riga diventa una scheda con le sue voci. Restano tabelle per i lettori di schermo.
- Accettazione (e2e, su §Schermi di prova): nessuno scorrimento orizzontale, nemmeno nel riquadro; `getByRole('table')`, `row` e `cell` trovano gli stessi dati di prima.
- I ruoli `table`, `rowgroup`, `row`, `columnheader` e `cell` si scrivono sempre nel codice delle tabelle che diventano schede, e così `role="list"` sugli elenchi senza pallini, come nella proposta: Safari può toglierli a VoiceOver, e le prove in Chromium non se ne accorgono. La prova con VoiceOver la fa l'utente in GRA-T05 con un iPad o un iPhone; se non ne ha, si annota «non provato».

**GRA-052 — Pagina d'errore in italiano.** QUANDO una pagina si rompe, il sistema DEVE mostrare un messaggio in italiano con «Riprova», e mandare l'errore a Sentry (08, OPS-012). Oggi compare la pagina di Next, in inglese (contro 00 §7).
- Accettazione: (unità) l'HTML dei componenti d'errore non contiene il testo tecnico, `captureException` riceve l'errore e l'`onClick` di «Riprova» chiama la funzione di Next (in Vitest effetti e clic non partono: il test sostituisce `useEffect` con una funzione che esegue subito, e prende l'`onClick` dall'elemento); (e2e) una pagina che si rompe mostra il messaggio, e nel gestionale resta il menu.
- [VERIFICA] Come far rompere una pagina nella prova senza codice di prova in produzione lo sceglie il piano.

## Progetto

### File

```
src/ui/
├─ ui.css            il solo foglio che i due layout importano: raccoglie gli altri con @import
├─ tokens.css        variabili di colori, misure e angoli
├─ …                 un foglio per argomento: carattere, base, pulsanti, campi, messaggi, menu, accesso, membri
├─ fonts/            i due file di Space Grotesk e OFL.txt, da docs/grafica/carattere/
├─ icons.tsx         le icone usate, SVG in linea, con la licenza di Lucide accanto
├─ brand.tsx         simbolo, nome, nome con la maiuscola
└─ …                 pulsante, campo, messaggio, «Esci»
src/app/x-app/layout.tsx       nuovo
src/modules/navigation.ts      nuovo: l'elenco delle voci, usato dal menu e dalla pagina iniziale
```

- **Un solo foglio per le due aree.** Next non toglie i fogli quando si passa da un'area all'altra con un collegamento: si sommano, e a parità di peso vince l'ultimo arrivato (provato il 01/01/2027). Con un foglio solo l'ordine non conta. Il layout radice non importa niente, così le altre aree restano come sono (GRA-003).
- **Classi, su un `<div>` contenitore** dentro il layout: un layout interno non può scrivere classi su `<body>`. Nomi in inglese, normali (niente CSS Modules: i nomi cambierebbero nei test).
- **Stile di base con peso zero** (`:where(…)`), valido solo dentro i contenitori delle due aree: le classi dei componenti lo superano sempre.
- **Carattere** con `@font-face` e `url()` relativo nel foglio: Next lo pubblica sotto `/_next/static/media/`, che passa su ogni host senza il proxy, e la politica di sicurezza lo ammette. Non `next/font` (in Vitest è un file vuoto, e i layout non si disegnerebbero), non `public/` (su `app` il proxy la riscrive: 404), non `data:` (bloccato).
- **Icona della scheda:** `metadata.icons` con un'immagine importata nel codice [VERIFICA]; se non va, lo stesso SVG come `data:`, ammesso da `img-src`. I file `icon.*` sotto `x-gestione` li vieta il test di architettura.
- **Nome del prodotto:** `platform.productName` è «foondaco», minuscolo come nel logo. Nelle frasi e nei titoli serve «Foondaco»: lo ricava `brand.tsx`, in un punto solo.
- **Nomi dei componenti** in inglese e testi in italiano, come nel resto del codice. Il passaggio dai nomi della proposta è nella tabella dei colori.

### Colori

| Variabile | Nella proposta | Valore | Uso |
|---|---|---|---|
| `--color-ink` | inchiostro | `#0E1B3D` | testi, fondo del menu |
| `--color-brand` | cobalto | `#2F5BFF` | comando principale, voce aperta, collegamenti, anello del fuoco |
| `--color-brand-dark` | cobalto-scuro | `#2148D8` | comando principale sotto il mouse |
| `--color-brand-tint` | cobalto-tinta | `#E6EBFF` | casella sotto il mouse, messaggio d'informazione |
| `--color-page` | nebbia | `#F6F7FB` | fondo della pagina |
| `--color-surface` | bianco | `#FFFFFF` | schede, campi, testo sui fondi scuri |
| `--color-muted` | grigio | `#555B70` | testi secondari |
| `--color-line` | linea | `#DCE0EC` | divisori, pulsante premuto |
| `--color-border` | bordo | `#7F879F` | bordo di campi e pulsanti |
| `--color-danger` | errore | `#B42318` | errori, «Disattiva» |
| `--color-danger-dark` | errore-scuro | `#8E1B12` | «Sì, disattiva» sotto il mouse |
| `--color-danger-tint` | errore-tinta | `#FEF3F2` | fondo degli errori |
| `--color-success` | riuscito | `#0A6B4A` | messaggio riuscito |
| `--color-success-tint` | riuscito-tinta | `#E9F7F1` | fondo del messaggio riuscito |
| `--color-on-dark` | su-scuro | `#C9D0E6` | voci del menu |
| `--color-line-dark` | linea-scuro | `#34405F` | divisori del menu, voce premuta |
| `--color-hover-dark` | velo-scuro | `#1B294E` | voce del menu sotto il mouse |
| `--color-veil` | — | `rgb(14 27 61 / 50%)` | velo dietro il menu del telefono |

I colori dei moduli non entrano nel codice finché un modulo non ha pagine. Decisi: Cassa `#C93D24`, Magazzino `#B45309`, Sito `#0E7490`. Non si usano mai per dire uno stato (riuscito, errore). Il giallo del marchio, previsto per le novità, oggi non serve a nessuna pagina.

### Contrasti

Il test di GRA-005 calcola queste coppie dalle variabili.
- **Testi, almeno 4,5:** ink su page, surface, line e brand-tint; muted su page, surface, line e brand-tint; brand su page e surface; surface su brand, brand-dark, ink, hover-dark, line-dark, danger e danger-dark; on-dark su ink; danger su surface e danger-tint; success su success-tint.
- **Segni, almeno 3:** border su page e surface; brand su page, surface, brand-tint e ink (la voce aperta); surface su ink (il fuoco sul menu).

I divisori (`line` su `surface`, `line-dark` su `ink`) sono solo decorativi: niente si capisce soltanto da loro. Il cobalto come testo su `brand-tint` fa 4,36 e non basta: in un messaggio d'informazione i collegamenti sono `ink`.

### Testi e misure

Valori in pixel con il testo del browser a 16; nel codice sono in `rem`, e le soglie in `em`, così chi ingrandisce il testo ingrandisce tutto.

| | Telefono e computer | Tablet |
|---|---|---|
| Testo / riga | 16 / 24 | 18 / 26 |
| Testo piccolo / riga | 15 / 22 | 18 / 26 |
| Nome di una persona | 18 / 26 | 20 / 28 |
| Nome di una casella | 20 / 28 | 24 / 30 |
| Titolo `h1` | 32 / 40 (telefono 28 / 36) | 36 / 44 |
| Titolo `h2` | 20 / 28 | 24 / 32 |
| Voce del menu | 16 | 17, in fascia 16 |
| Altezza di campi e pulsanti | 52 | 56 |
| Altezza minima degli altri comandi | 48 | 48 |

Vale la colonna «Tablet» da 640 a 1279 pixel di larghezza con almeno 560 di altezza, e oltre i 1279 se si usano le dita (`pointer: coarse`). Angoli di 12 pixel, schede di 16. Il fuoco è un anello di 3 pixel, cobalto sul chiaro e bianco sullo scuro. Il contenuto si ferma a 1240 pixel di larghezza. Le altre misure stanno in `docs/grafica/stile.css`.

### Forme del menu

| Forma | Quando (larghezza × altezza) | Com'è |
|---|---|---|
| Colonna | da 1024; oppure da 900, in orizzontale e alto almeno 560 | 264 pixel a sinistra, icona e nome |
| Fascia | da 640 a 899 e alto almeno 560; oppure da 900 a 1023 in verticale | 136 pixel a sinistra, nome sotto l'icona |
| Barra | sotto 640; oppure sotto 1024 e più basso di 560 | 64 pixel in alto, ferma, con il pulsante «Menu» |

- Le tre forme sono CSS sullo stesso `<nav>` del server. Nella barra il `<nav>` è nascosto, e «Menu» disegna le stesse voci dentro un `<dialog>` aperto con `showModal()`. Il layout non si rimonta quando si cambia pagina: la finestra va chiusa al cambio di segmento, al tocco sulla voce della pagina già aperta (lì il segmento non cambia) e, con `matchMedia`, quando la forma non è più la barra.
- La barra copre ciò che prende il fuoco: serve `scroll-padding-top`. «Vai al contenuto» porta al contenitore della pagina nel layout, con `tabindex="-1"`: così vale anche per 403 e 404, e le pagine non cambiano.
- Voce aperta: `useSelectedLayoutSegment()`, che è `null` sulla Panoramica. Non `usePathname()`: con la riscrittura del proxy dà un errore di idratazione (provato). Niente `useRouter()` nel menu e in «Esci»: fuori da Next lancia un errore, e il test di integrazione del layout non si disegnerebbe.
- Le pagine di accesso con un solo modulo hanno la stessa cornice: pannello scuro a sinistra, largo come la colonna, oppure striscia scura in alto. La mettono le pagine, non il layout di `x-app`. Il motto, «Il tuo negozio, più semplice.», si vede solo nella forma a colonna. `/n` e `/sicurezza`, compresa `/sicurezza/conferma/<token>`, non hanno il pannello: hanno in alto una barra chiara con il marchio e le uscite (§«Esci»), che si disegna nel piano di GRA-T02.

### Voci

| Voce | Indirizzo dopo `/n/<slug>` | Permesso | Icona | Testo della casella |
|---|---|---|---|---|
| Panoramica | — | — | `house` | — |
| Membri | `/membri` | `members.view` | `users` | Chi può entrare e con quale ruolo. |
| Abbonamento | `/abbonamento` | `billing.view` | `credit-card` | Il tuo piano, i moduli e come paghi. |
| Fatture | `/fatture` | `invoices.view` | `file-text` | Le fatture che ricevi da Foondaco. |
| Impostazioni | `/impostazioni` | `settings.view` | `settings` | I dati fiscali del negozio. |
| Registro | `/registro` | `audit.view` | `history` | Chi ha fatto che cosa, e quando. |
| Esporta i dati | `/esporta` | `data.export` | `download` | Chiedi una copia dei dati del negozio. |

In fondo: «I tuoi negozi» (`/n`, `arrow-left-right`), «Sicurezza» (`/sicurezza`, `shield-check`), «Esci» (comando, `log-out`). Con i permessi di 03 ACC-010 il titolare vede tutte e sei le pagine, il responsabile Membri e Impostazioni, il contabile Fatture ed Esporta i dati.

- **Da dove vengono.** L'elenco sta in `src/modules/navigation.ts`; `shopMenu` e `loadShopMenu` di `src/modules/menu.ts` restano e danno le voci dei moduli. Il layout chiama una sola funzione nuova di `src/server/auth/access.ts`: da una lettura, in comune con la pagina grazie a `cache()` di React, dà l'esito di `resolveShopAccess` senza opzioni e quanti altri negozi ha chi è entrato. `loadShopMenu` riceve quell'esito invece di rileggerlo. Due chiamate separate no: in Vitest `cache()` non ricorda niente, e il test vedrebbe due letture. Il layout non rimanda, non lancia e non usa `Suspense`.
- **Quanti negozi.** Si contano sulle righe che `resolveShopAccess` legge già, con la stessa regola di `/n` (solo i ruoli di `isShopRole`), anche quando l'accesso è rifiutato. Le risposte di `resolveShopAccess` e `requireShopAccess` non cambiano: altri test le confrontano per intero.
- **Costo.** Layout e pagina leggono tutti e due l'accesso: senza una lettura in comune un caricamento intero farebbe 26 istruzioni SQL invece di 13 (contate nel codice), e il server regge 10 utenti simultanei sotto i 500 ms (09, C19). `cache()` va dentro `access.ts`: fuori di lì il test di architettura la rifiuta. Mai una memoria legata agli header: dopo un'azione con `refresh()` darebbe il ruolo vecchio (provato). Con un clic nel menu il layout non si riesegue.
- **Menu aggiornato.** `refresh()` prima di `redirect()` in `membri/actions.ts` e `condizioni/actions.ts`, così il menu cambia nella stessa risposta (provato in un'app di prova; corregge il punto 7 di `docs/verifiche-anticipate/mod-t03.md`, che al solo `redirect` affidava l'aggiornamento). Se intanto un'altra persona cambia il ruolo di chi guarda, lo disattiva o chiude il negozio, oppure escono condizioni nuove da accettare, il menu resta quello di prima fino al caricamento intero successivo: le pagine rispondono già nel modo giusto.
- **Precaricamento.** Si lascia quello di `<Link>`: in produzione sono 14 richieste leggere che eseguono solo il proxy (misurato).

### «Esci»

- **Il pulsante.** Un solo componente in `src/ui/`, sul modello di quello del pannello (`src/app/x-admin/(pannello)/sign-out-button.tsx`): aspetta la risposta, mostra l'errore, poi `window.location.assign('/accedi')`. Con quattro differenze: è disattivato finché la pagina non è pronta (`useHydrated()`); un 401 `SESSION_EXPIRED` vale come riuscito; ogni altro errore mostra il testo di GRA-015, non quello di `errorMessage`; dopo la riuscita resta in attesa finché la pagina cambia. `activation-panel.tsx` lo esporta di nuovo con il nome `SignOutButton`, così `/attiva-accesso` e `/sicurezza` lo usano senza toccare `security-panel.tsx`, che ADM-T08 sta cambiando.
- **Le altre schede.** Riuscita l'uscita, lo stesso componente avvisa le altre schede con un `BroadcastChannel` e poi apre `/accedi`; chi riceve l'avviso fa `window.location.assign('/accedi')` (provato in Chromium e in WebKit, dove una chiave scritta in `localStorage` non basta). Il messaggio `better-auth.message` della libreria qui non arriva: Better Auth 1.7.32 lo scrive solo dalle pagine che osservano la sessione (`useSession`), e nel progetto non lo fa nessuna (provato con `src/lib/auth-client.ts`). Non si comincia a osservarla per questo: chiamerebbe `/get-session` all'apertura e a ogni ritorno sulla scheda, e quelle richieste contano come attività (ACC-007).
- **La sessione finita.** Nell'app di prova basta un componente in `/accedi` che confronta il percorso con cui è nato il documento (`performance.getEntriesByType('navigation')`) con quello di adesso: se sono diversi ci si è arrivati con il router, e la pagina si ricarica, una volta sola. Funziona perché dopo l'accesso si entra sempre con un caricamento intero (`login-form.tsx`). Il piano di GRA-T02 può scegliere un'altra strada.
- **La memoria del browser.** Un piccolo componente nei due layout ascolta `pageshow` con `persisted` e ricarica (in `x-app` da GRA-T01). Serve anche in `/accedi`, che altrimenti tornerebbe con i pulsanti ancora in attesa (GRA-043). Playwright tiene spenta quella memoria, quindi l'e2e manda alla pagina un evento finto. La prova vera la fa l'utente in GRA-T02.
- **Le uscite fuori dal menu del negozio** stanno in due layout nuovi: `src/app/x-app/sicurezza/layout.tsx` (marchio e «Torna al gestionale», verso `/n`; niente secondo «Esci», perché `/sicurezza` ha il suo; avvolge anche `/sicurezza/conferma/<token>`, che sta nella stessa cartella e come uscita ha «Torna al gestionale») e `src/app/x-app/n/layout.tsx` (marchio, «Sicurezza» ed «Esci»). Nascono in GRA-T02, perché da lì «Sicurezza» è nel menu e serve una via per tornare. Il marchio non è un collegamento.
- **`/attiva-accesso`** non prende barre: ha «Esci» solo nello stato «esci e rientra», dove un test ne vuole uno solo. Negli altri stati senza uscita (amministratore senza passkey, conferma dall'email, attivazione) lo aggiunge GRA-T06, nella pagina e non dentro `ActivationPanel` o `RequestLinkButton`, di cui un test confronta i pulsanti.

### Testi

- Si dà del tu, con frasi brevi e verbi chiari: «Entra», «Invia l'invito». Un errore dice che cosa è successo e che cosa fare (00 §7). Nessuna parola tecnica né codice.
- I testi che esistono già non cambiano, se un requisito non lo dice: molti test li confrontano carattere per carattere, compresi gli apostrofi. I testi nuovi usano l'apostrofo tipografico (’).
- I nomi fra menu e pagine sono gli stessi, tranne «Sicurezza» («Sicurezza dell'account») ed «Esporta i dati» («Esportazione dei dati»), che restano così.
- Spiegazioni dei ruoli, nell'invito e nel cambio di ruolo:
  - Titolare: «Può fare tutto: persone, abbonamento, fatture e dati del negozio.»
  - Responsabile: «Vede i membri e modifica i dati fiscali, ma non vede abbonamento e fatture.»
  - Contabile: «Per il commercialista: vede le fatture e scarica i dati, senza modificare nulla.»

### Quando ci saranno i moduli

Non si costruisce in quest'area, ma il menu è disegnato per questo (`docs/grafica/negozio-moduli.html`). Con il primo modulo che ha una voce di menu, le sei pagine del negozio passano sotto una sola voce, «Gestione», che apre una pagina con le stesse caselle; ogni modulo ha la sua icona in un quadratino del suo colore. «Registro» diventa «Registro attività», per non confondersi con il registro di cassa. Prima di allora l'utente sceglie i colori dei moduli che mancano (Sospesi, Report, WhatsApp e gli altri).

### Schermi di prova

Larghezza × altezza, in pixel.
- **Tablet:** 1180×820, 820×1180, 1180×746, 820×1106, 1024×768, 744×1133, 1366×1024, 1024×1366, 912×1368, 962×601, 944×656.
- **Computer:** 1440×900, 1366×768, 1280×720, 1920×1080.
- **Telefono:** 390×844, 360×740, 375×553, 320×640, 844×390, 590×410.

### Prove

- **Le misure, non le immagini.** I test misurano posizioni, dimensioni e colori nella pagina vera. Niente confronto di immagini: i caratteri si disegnano in modo diverso da un computer all'altro.
- **Una prova per pagina, non una per schermo:** la pagina si apre una volta e si ridimensiona la finestra; altrimenti la serie end-to-end durerebbe troppo. Fanno eccezione i messaggi (GRA-009): dove finiscono dipende da quanto era scesa la pagina, quindi l'azione si ripete per ogni misura provata.
- **Con le dita, non con il mouse.** Sugli schermi da tablet e da telefono la prova accende il tocco, su quelli da computer lo spegne, con il comando `Emulation.setTouchEmulationEnabled` di Chromium: `pointer` e `hover` cambiano senza riaprire la pagina (provato). Altrimenti GRA-004 e GRA-040 misurerebbero i tablet come se avessero il mouse. Serve una sola sessione CDP per pagina, aperta una volta e tenuta: se l'aiuto ne apre una nuova a ogni chiamata, il tocco spento si riaccende al caricamento successivo; se la chiude, il tocco si perde (provato).
- **Gli e2e girano in Chromium con `next dev`**, che aggiunge a ogni pagina un suo pulsante (`nextjs-portal`, in basso a sinistra, sopra «Esci»): nelle prove di misura e di tastiera gli aiuti comuni lo nascondono con una regola CSS messa a ogni caricamento (`page.addInitScript`, che la aggiunge a `document.adoptedStyleSheets`). Toglierlo, o aggiungere la regola una volta sola, vale solo fino al caricamento intero successivo (provato). Gli avvisi si cercano dentro `main`, perché anche l'annunciatore di Next ha `role="alert"`.
- In Vitest si controllano HTML, classi e testo dei fogli, non l'aspetto. `axe-core` si esegue con `page.evaluate` [VERIFICA] che la politica di sicurezza lo ammetta. Il testo a 24 pixel si ottiene con il comando `Page.setFontSizes` di Chromium.
- **Prima il disegno, poi il codice.** Le pagine e gli stati che la proposta non contiene si disegnano nella fase piano del compito che li scrive: pagine di prova in `docs/grafica/` e immagini all'utente. `APPROVO` del piano approva anche quelle.
- **Prova dell'utente.** Ogni compito ne ha una, sul tablet vero, con la tastiera aperta nei campi e con il tablet girato. La lista sta in `docs/verifiche/gra-tNN.md`, scritta in fase test. Si fa dopo l'unione, sul server di test con il rilascio di `main`: niente immagine del ramo e niente fermo dei rilasci. L'esito, con modello del tablet e browser, va in `docs/verifiche/gra-tNN-esito.md`, e `CHIUSO` lo aspetta. Se qualcosa non va: `TORNA AL CODICE`.
- I test che cambiano, e quelli che il codice nuovo non deve rompere, sono elencati in §Test di oggi.

### Rilasci

Ogni unione arriva sul server di test, come sempre. In produzione conviene andare dopo GRA-T05, quando tutto il gestionale ha lo stesso aspetto; le correzioni di sicurezza non aspettano.

### Test di oggi

`docs/grafica/inventario/test.md` elenca 64 gruppi di controlli che riguardano queste pagine: 41 restano come sono, 13 dipendono da come si scrive il codice, 10 cambiano di sicuro. Con le scelte di questo documento cambiano questi:

| Compito | File | Che cosa cambia |
|---|---|---|
| GRA-T02 | `tests/integration/app/module-access.test.ts` 599-629 (yoo) | Il layout ha le voci per ruolo e legge l'accesso, una volta sola; chi non è membro non vede niente del negozio |
| GRA-T02 | `tests/e2e/shop-access.spec.ts` 323-326, `tests/e2e/exports.spec.ts` 594-600 e 627-630 (joo) | I collegamenti con lo stesso nome sono due, nel menu e nelle caselle: si cercano dentro `main`, e a parte nel menu |
| GRA-T02 | `tests/integration/app/shop-members.test.ts` 704 (joo) | `refresh()` si chiama anche prima del rimando |
| GRA-T03 | `tests/e2e/shop-access.spec.ts` 38-49, 336-338, 364-401 (joo) | I comandi si aprono con «Modifica», «Disattiva» chiede conferma, sulla riga dell'unico titolare c'è la spiegazione al posto dei comandi (il rifiuto del server lo prova già `shop-members.test.ts`) |
| GRA-T03 | `tests/integration/app/shop-members.test.ts` 424-446 (joo) | Un campo in più per «(tu)», vero su una riga diversa per il titolare e per il responsabile |

Un test che non è in tabella non si cambia senza dirlo nel piano. Le regole che si dimenticano più facilmente:
- il nome di un pulsante è il suo testo; le icone hanno `aria-hidden`; nell'accesso, in «Sicurezza» e nell'invito niente testo nascosto dentro i pulsanti, e niente «Mostra password»;
- dentro i collegamenti di caselle, «Scarica», «Attiva il modulo» ed «Esporta i dati» c'è solo il testo: icona e spiegazione stanno fuori;
- un solo `<main>` per pagina, scritto nella pagina; `<h1>` senza attributi dove il test lo confronta alla lettera (lo stile viene dal contenitore); nessun `role="alert"` vuoto e permanente;
- nessun nuovo `<form onSubmit>`, e nessun componente che nasconde il tag `<form>`;
- sotto `x-gestione` niente `page.css`, `page.module.css`, `loading.*`, `default.*`, `icon.*`; la parola `Suspense` non si scrive nel layout nemmeno in un commento;
- le tabelle restano tabelle, con una `<tr>` per riga e senza una seconda copia per il telefono; l'email nel registro sta in un pezzo solo.

Le prove del collaudo (`tests/e2e/collaudo/`) girano in produzione e non in CI: quando una pagina cambia si aggiornano nello stesso compito, e si controllano con lint e typecheck.

### Punti aperti

- Colori dei moduli che mancano: prima del primo modulo con una voce di menu.
- In «Sicurezza» oggi niente chiede conferma, per scelta (03, ACC-T04b): né «Rimuovi», né «Chiudi tutte le altre sessioni», né il numero di telefono. Si decide nel piano di GRA-T06.
- La regola dei 10 caratteri della password si legge solo dopo averla sbagliata: se scriverla prima si decide nel piano di GRA-T06.
- L'invito del titolare mostra il testo intero delle condizioni (OPS-048): sul telefono è lungo più di otto schermi. Si decide nel piano di GRA-T06 come presentarlo, senza nasconderlo.
- «Ricordami» vale 30 giorni (12 ore senza) e oggi nasce accesa: se dirlo accanto alla spunta, senza spingere «Entra» oltre il limite di GRA-040 (una riga in più lo porta da 416 a 450 pixel), e se lasciarla accesa su un tablet usato da più persone. Si decide nel piano di GRA-T01.
- In Abbonamento «Cambia piano», «Aggiungi…» e «Togli…» cambiano quanto si paga al primo tocco: se chiedere conferma, come per «Disattiva», si decide nel piano di GRA-T04.
- La pagina delle condizioni è lunga più di nove schermi sul telefono, e il modulo per accettare sta in fondo. Si decide nel piano di GRA-T04 come arrivarci prima.
- Il registro mostra le azioni come codici in inglese (08, OPS-022), e un download rifiutato, o «Richiedi l'esportazione» con la sessione finita, mostra un testo tecnico su una pagina bianca. Si decide nel piano di GRA-T05 se e come cambiarli.
- Il 404 di un indirizzo inesistente resta senza stile, perché risponde su tutti gli host.

## Compiti

Prima di `INIZIA GRA-T01` devono essere su `main`, con la stessa pull request che pubblica questo documento, le sei righe di `.claude/hooks/corsie.txt` (GRA-T06 aspetta ADM-T08) e l'eccezione di `docs/due-postazioni.md` per i file di joo elencati qui sotto: li scrive l'utente.

Tutti di yoo, uno alla volta e in quest'ordine. La pull request di ogni compito elenca i file di joo che tocca. Nessun compito ha migrazioni o variabili d'ambiente. In ogni compito «le fondamenta» vuol dire GRA-001…009 sulle pagine che quel compito veste.

Se nel piano GRA-T02 o GRA-T06 risulta troppo grande per un giro, si divide lì, come ACC-T04 (le righe nuove di `corsie.txt` le scrive l'utente): in GRA-T02 prima «Esci» con i layout di `/n` e di `/sicurezza`, poi il menu e la pagina iniziale; in GRA-T06 prima le pagine che non aspettano ADM-T08, poi «Sicurezza».

- [ ] **GRA-T01** Fondamenta e pagina di accesso.
  - **Fa:** `src/ui/` con variabili, carattere, icone, marchio, stile di base, pulsanti, campi, messaggi e cornice dell'accesso; `src/app/x-app/layout.tsx` con il foglio, i titoli, l'icona della scheda e il componente di GRA-015 per la memoria del browser; `/accedi` con il passo della password e quello del codice. Le altre pagine dell'accesso ricevono lo stile di base. Aggiunge `axe-core` alle dipendenze di sviluppo e, in `tests/e2e/support/`, gli aiuti comuni per le prove su più schermi.
  - **Test:** le fondamenta su `/accedi`; GRA-003; GRA-040, GRA-041, GRA-042, GRA-043; di GRA-015 la pagina che torna dalla memoria del browser; GRA-050 sulle altre pagine di `x-app`.
  - **File di joo:** `src/app/x-app/accedi/` (`page.tsx`, `login-form.tsx`).
  - **Nel piano:** i disegni del passo del codice e del messaggio d'informazione, che la proposta non ha; la schermata del tablet con la tastiera aperta (GRA-040); le scelte su «Ricordami» (§Punti aperti); gli esiti dei [VERIFICA] su icona della scheda e `axe-core`.
  - **Prova dell'utente:** accesso con password sbagliata e giusta, con la passkey e con il codice; tastiera aperta in orizzontale e in verticale; un'occhiata alle altre pagine dell'accesso, che devono essere leggibili.
- [ ] **GRA-T02** Menu, «Esci» e pagina iniziale del negozio.
  - **Fa:** il layout del gestionale con il foglio, il menu nelle tre forme e «Vai al contenuto»; `src/modules/navigation.ts`; il numero dei negozi e la lettura unica dell'accesso in `access.ts`; il componente «Esci», usato anche da `/sicurezza` e `/attiva-accesso`; le caselle e l'avviso sul pagamento; `refresh()` nelle due azioni; i layout di `/n` e di `/sicurezza`. Le pagine del negozio non ancora vestite ricevono lo stile di base.
  - **Nel piano:** i disegni del segno che il menu continua (in colonna, in fascia e nella finestra del telefono), di «Esci» in attesa e con l'errore nelle tre forme, del menu di chi non può entrare e delle barre di `/n` e `/sicurezza`.
  - **Test:** le fondamenta su pagina iniziale e menu; GRA-003; GRA-010, GRA-011, GRA-012, GRA-013, GRA-014, GRA-015; GRA-020, GRA-021; GRA-044 per `/n` e `/sicurezza`; GRA-050 sulle pagine del negozio. Di GRA-011, in più (integrazione): layout e pagina insieme non fanno più istruzioni SQL della pagina da sola; in `/condizioni` quattro in più sono ammesse, perché l'accettazione la legge anche il layout. In Vitest `cache()` di React non ricorda niente, quindi il test la sostituisce con una funzione che ricorda finché dura la richiesta [VERIFICA]; se non si può, le istruzioni si contano nell'app avviata in locale e l'esito va in `docs/verifiche/gra-t02-esito.md`.
  - **File di joo:** `src/app/x-gestione/[slug]/` (`layout.tsx`, `page.tsx`, `billing-notice.tsx`, `membri/actions.ts`, `condizioni/actions.ts`), `src/app/x-app/attiva-accesso/activation-panel.tsx`, `src/app/x-app/accedi/page.tsx` (la sessione finita, GRA-015), `src/modules/menu.ts`, `src/server/auth/access.ts`; i test della tabella in §Test di oggi.
  - **Prova dell'utente:** il menu sul tablet, girandolo, e sul telefono; «Esci» e poi «Indietro» due volte, che non deve mostrare niente del negozio, sul tablet e, se ne ha uno, su un iPhone o un iPad (altrimenti per Safari si annota «non provato»); «Sicurezza» e ritorno.
- [ ] **GRA-T03** Membri.
  - **Fa:** l'elenco con «Modifica», la conferma di «Disattiva», il cambio di ruolo con le spiegazioni, gli esiti, l'invito, la pagina di chi può solo guardare.
  - **Nel piano:** i disegni del riquadro dei comandi con la spiegazione del ruolo, «Cambia ruolo» spento e il testo sull'accesso recente (rifacendo i conti perché «Annulla» cada ancora dove sta «Disattiva»), della conferma sulla propria riga, del riquadro dell'unico titolare e dei messaggi riusciti sopra l'elenco.
  - **Test:** le fondamenta sulla pagina; GRA-030, GRA-031, GRA-032, GRA-033, GRA-034, GRA-035, GRA-036.
  - **File di joo:** `src/app/x-gestione/[slug]/membri/`, `src/server/auth/members.ts` (il campo per «(tu)»); i test della tabella in §Test di oggi.
  - **Prova dell'utente:** cambiare un ruolo e disattivare una persona di prova, anche con due tocchi veloci; invitare un indirizzo proprio.
- [ ] **GRA-T04** Abbonamento, Impostazioni, Condizioni, Negozio chiuso, «Accesso non consentito» e «Pagina non trovata» del negozio, e l'avviso «modulo non attivo», che oggi nessuna pagina mostra.
  - **Nel piano:** i disegni di queste pagine con tutti gli stati, su tablet, telefono e computer; come arrivare al modulo in fondo alle condizioni; se chiedere conferma prima di cambiare l'abbonamento (§Punti aperti).
  - **Test:** le fondamenta sulle sei pagine, compresi i messaggi dentro lo schermo (GRA-009: oggi in Abbonamento e Impostazioni l'errore può restare fuori) e l'attesa sul pulsante premuto (GRA-006); con la sessione finita «Abbonati» porta ad `/accedi` (GRA-009).
  - **File di joo:** `src/app/x-gestione/[slug]/` (`abbonamento/`, `impostazioni/`, `condizioni/`, `chiuso/`, `forbidden.tsx`, `not-found.tsx`), `src/modules/module-inactive.tsx` e, solo se serve, `src/lib/legal-documents.tsx`, che disegna anche le pagine legali pubbliche: quelle non cambiano aspetto.
  - **Prova dell'utente:** le pagine con il negozio di prova, abbonato e non abbonato.
- [ ] **GRA-T05** Fatture, Registro, Esporta i dati.
  - **Nel piano:** i disegni delle tre pagine, piene e vuote; i codici del registro e il download rifiutato (§Punti aperti); come si torna a «Negozio chiuso» dall'esportazione di un negozio chiuso.
  - **Test:** le fondamenta sulle tre pagine; GRA-051.
  - **File di joo:** `src/app/x-gestione/[slug]/` (`fatture/`, `registro/`, `esporta/`) e, se il piano cambia il download rifiutato, anche `api/exports/`, `api/invoices/` e `src/server/invoicing/shop-invoices.ts`.
  - **Prova dell'utente:** il registro con molte righe sul tablet in verticale; una tabella con VoiceOver su un iPad o un iPhone, se ne ha uno (GRA-051).
- [ ] **GRA-T06** Le altre pagine dell'accesso e la pagina d'errore: scelta del negozio, sicurezza, recupero della password, invito, attivazione, conferma. Aspetta ADM-T08 (joo), che cambia «Sicurezza».
  - **Fa**, oltre all'aspetto: «Esci» negli stati di `/attiva-accesso` che oggi non hanno un'uscita (§«Esci»); l'avviso alle altre schede anche quando la pagina dell'invito chiude da sola la sessione di un altro utente (`invitation-actions.tsx`, GRA-015).
  - **Nel piano:** i disegni; le scelte di §Punti aperti che lo nominano; se gli errori del layout hanno bisogno anche di `global-error.tsx`. Sotto `x-gestione` il test di architettura ammette `error.tsx` (`access-boundary.test.ts` 1025-1035).
  - **Test:** le fondamenta su tutte le pagine dell'accesso; GRA-044; GRA-052. Alla fine nessuna pagina delle due aree resta con il solo stile di base.
  - **File di joo:** `src/app/x-app/` (`n/`, `sicurezza/`, `recupera-password/`, `invito/`, `attiva-accesso/`, `_components/`) e, solo se serve, `src/lib/legal-documents.tsx`, con la stessa cautela di GRA-T04.
  - **Prova dell'utente:** un invito nuovo dall'inizio alla fine, sul tablet; il recupero della password; una passkey aggiunta e tolta in «Sicurezza».
