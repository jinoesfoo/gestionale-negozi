#!/usr/bin/env bash
# Prova di FON-T08, riga C4 di docs/verifiche/fon-t08.md: una riga che prende la chiave di un host dalla rete, che il
# passo «Opzioni di ssh» della CI deve fermare. Lo script non si lancia mai, e questo ramo non si unisce.
set -euo pipefail
ssh-keyscan 192.0.2.1
