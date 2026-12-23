# Documenti legali (modelli)

Questa cartella raccoglie i **modelli** dei documenti legali della piattaforma (08 OPS-043 e OPS-047; OPS-T11). Sono bozze scritte durante lo sviluppo: **vanno fatte rivedere a un legale prima del lancio** [VERIFICA: revisione del legale, aperta per l'utente], e la nota sulla conservazione delle fatture va controllata con il commercialista [VERIFICA con il commercialista]. OPS-T11 non chiude questi due punti.

| File | Cosa contiene | Dove è pubblicato |
|---|---|---|
| `condizioni-del-servizio.md` | Condizioni del servizio con le clausole da approvare una per una (artt. 1341 e 1342 c.c.) e l'accordo sul trattamento dei dati (art. 28 GDPR) come allegato | `/condizioni` del sito del prodotto, pagina dell'invito, `/n/<slug>/condizioni`; testo in `src/config/terms.ts` |
| `informativa-privacy.md` | Informativa privacy per gli utenti della piattaforma | `/privacy` del sito del prodotto; testo in `src/config/privacy.ts` |
| `sub-responsabili.md` | Elenco dei sub-responsabili con i trasferimenti fuori dall'Unione europea e la procedura di avviso per i nuovi | `/sub-responsabili` del sito del prodotto; elenco in `src/config/subprocessors.ts` |
| `registro-dei-trattamenti.md` | Registro dei trattamenti (art. 30 GDPR) come titolare e come responsabile | non pubblicato: si tiene e si aggiorna |
| `informativa-lavoratori.md` | Informativa che il titolare di ogni negozio consegna ai propri lavoratori che usano il gestionale | non pubblicato: lo scarica e lo adatta il negozio |
| `conservazione-fatture.md` | Nota sulla conservazione delle fatture che la piattaforma emette ai negozi | non pubblicato |

## Testi pubblicati e modelli

Nei tre modelli pubblicati il testo fra i commenti `<!-- inizio del testo pubblicato -->` e `<!-- fine del testo pubblicato -->` è uguale a quello dei file di `src/config/` (lo controllano i test in `tests/unit/config/`). Per cambiarlo:

1. si cambiano insieme il modello e il file di `src/config/`;
2. per le condizioni e l'informativa, la versione diventa la data del testo nuovo (AAAA-MM-GG); con una versione nuova delle condizioni ogni negozio resta bloccato sulla pagina delle condizioni finché un titolare non le accetta (08 OPS-048);
3. per un sub-responsabile nuovo, prima l'avviso ai negozi (`sub-responsabili.md`).

Le parti fuori dal blocco (note per il legale, punti da controllare) non si pubblicano.

## Prima del lancio

- Revisione del legale di tutti i modelli, con i punti elencati in fondo a ciascuno.
- Dati veri del fornitore in `platform.invoicing.issuer` (oggi la partita IVA è un segnaposto) e versione nuova delle condizioni.
- Conservazione delle fatture emesse dalla piattaforma: controllo con il commercialista (`conservazione-fatture.md`).
