# Prova del fermo dei rilasci (FON-T08)

File di prova delle righe C7 e R6 di `docs/verifiche/fon-t08.md`. La pull request che lo aggiunge si unisce con il fermo
dei rilasci attivo (`TEST_DEPLOY_HOLD` a `1`): il rilascio sul server di test di quell'unione deve essere saltato, e il
suo commit non deve ricevere il tag `tested-`. Poi yoo toglie il fermo e rilancia `main` (R7).

Il file non serve ad altro: lo può togliere un compito successivo.
