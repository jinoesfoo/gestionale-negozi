# Grafica del gestionale: la proposta approvata

Le pagine di questa cartella sono la proposta che l'utente ha approvato il 01/01/2027. Le regole stanno in `specs/11-grafica.md`; qui ci sono le misure esatte, i testi e l'aspetto di ogni stato. Dove la specifica e una pagina dicono cose diverse vale la specifica, che contiene le correzioni decise dopo l'approvazione.

Sono pagine statiche di prova: non entrano nell'app né nell'immagine dei server. Si aprono con un doppio clic, in qualunque browser, senza server e senza rete. Negozio, nomi ed email sono inventati (`example.com`).

## Le pagine

| File | Che cosa mostra |
|---|---|
| `accedi.html` | Accesso |
| `accedi-errore.html` | Email o password sbagliate: messaggio, campi con il bordo rosso, quello che è scritto resta |
| `accedi-passkey.html` | Passkey non riuscita: lo stesso messaggio, senza bordi rossi |
| `accedi-attesa.html` | Dopo il tocco su «Entra», mentre il server risponde |
| `negozio.html` | Pagina iniziale del negozio, titolare |
| `negozio-responsabile.html`, `negozio-contabile.html` | La stessa pagina per gli altri due ruoli. Il contabile ha più negozi: nel menu c'è «I tuoi negozi» |
| `negozio-piu-negozi.html` | Titolare con più di un negozio |
| `negozio-pagamento.html` | L'avviso del pagamento non riuscito |
| `negozio-nome-lungo.html` | Nome del negozio su più righe |
| `negozio-moduli.html` | Il menu quando ci saranno i moduli: le sei pagine del negozio passano sotto «Gestione» |
| `negozio-sei-moduli.html` | Lo stesso con sei moduli, per controllare lo spazio: i colori di Sospesi, Report e WhatsApp **non** sono decisi |
| `membri.html` | Membri, con i comandi di una persona aperti (quando si entra sono tutti chiusi: `membri-chiusi.html`) |
| `membri-conferma.html` | La conferma di «Disattiva» |
| `membri-messaggi.html` | Un errore su una persona e un invito riuscito |
| `membri-lettura.html` | Chi non può modificare i membri (responsabile) |
| `membri-nomi-lunghi.html` | Nomi ed email lunghi, lettere fuori dall'alfabeto italiano |

Per vedere il menu del telefono restringi la finestra sotto 640 pixel e premi «Menu».

Nelle pagine l'attributo `data-nuovo` segna i testi che nell'app non c'erano ancora il giorno dell'approvazione. I comandi sono finti: «Modifica» e «Menu» si aprono, il resto non fa niente.

## Gli altri file

| File | Che cos'è |
|---|---|
| `stile.css` | Colori, misure e forme: è la fonte dei valori per il codice. Le misure sono in `rem` ed `em`, quindi seguono la dimensione del testo scelta nel browser (provate fino al 150%) |
| `carattere.css` | Solo per queste pagine: il carattere scritto dentro al foglio, così si vede anche aprendo il file dal disco |
| `carattere/` | I due file di Space Grotesk da copiare nell'app, con la loro licenza (`OFL.txt`) |
| `icone.svg` | Le icone, da Lucide, con la licenza in `LICENZA-icone.txt` |
| `immagini/` | Le sette immagini mandate all'utente, su tablet, telefono e computer |
| `inventario/` | Com'era il codice il giorno dell'approvazione: che cosa mostra ogni pagina, i fatti tecnici provati, i test che cambiano, e due fogli di stile di prova per le pagine non ancora disegnate |

Il carattere è la versione di Google Fonts (v22, parti `latin` e `latin-ext`), scaricata il 01/01/2027 da `fonts.gstatic.com`. Le icone vengono da Lucide, con il tratto da 2 pixel su una griglia di 24.

Il logo è la versione «V1, blocchi + scintilla», «a · Originale», scelta dall'utente il 01/01/2027: il disegno è nelle pagine (`.marchio`), con il simbolo bianco sul blu scuro. Sul chiaro i due colori si scambiano.
