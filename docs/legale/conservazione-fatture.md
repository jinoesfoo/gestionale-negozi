# Conservazione delle fatture emesse dalla piattaforma (nota, modello)

Questa nota è un **modello** da far rivedere a un legale prima del lancio, e in particolare da controllare con il commercialista (08 OPS-047). Riguarda le fatture e le note di credito che la **piattaforma emette ai negozi** per l'abbonamento: la piattaforma ne è l'emittente e ha l'obbligo di conservarle per 10 anni. Le fatture che i negozi emettono ai propri clienti sono un'altra cosa: la loro conservazione resta a carico dei negozi (condizioni del servizio, punto 4).

## Come si conservano oggi

1. **Conservazione a norma presso il fornitore SDI.** Le fatture elettroniche passano dal Sistema di Interscambio (SDI) tramite il fornitore Openapi. Il fornitore SDI offre la conservazione a norma (conservazione sostitutiva) dei documenti inviati; in alternativa c'è il servizio gratuito di conservazione dell'Agenzia delle Entrate, da attivare nell'area riservata «Fatture e Corrispettivi». [VERIFICA con il commercialista: quale dei due usare, se il servizio del fornitore SDI è attivo con il piano scelto e se basta per l'obbligo di conservazione dell'emittente.]
2. **Copia nell'archivio dei file.** La piattaforma salva una copia di ogni documento emesso, PDF e XML, nell'archivio dei file, nella cartella `platform/invoices/` (05, decisione R4 di BIL-T11): il fornitore SDI tiene i documenti scaricabili via API solo per 3 mesi. Questa copia è una copia di lavoro, non la conservazione a norma.
3. **Copia di riscontro dopo la cancellazione del negozio.** Quando un negozio viene cancellato (05 BIL-013), `purge_shop` copia prima le fatture e le note di credito che la piattaforma gli ha emesso nella tabella `issued_invoices_archive`, dove restano 10 anni per l'obbligo della piattaforma come emittente; il resto dei dati del negozio si cancella. L'informativa privacy lo dice (punto 4).

## Da decidere con il commercialista

- Il sistema di conservazione a norma (fornitore SDI oppure Agenzia delle Entrate) e chi lo attiva.
- Se la copia di riscontro in `issued_invoices_archive` (dati della fattura, senza il file) basta per i riscontri, o se serve tenere anche i file di `platform/invoices/` per 10 anni.
- Il regime fiscale dell'emittente (oggi `RF19`, forfettario, in `platform.invoicing.issuer`) e la dicitura sulle fatture.
