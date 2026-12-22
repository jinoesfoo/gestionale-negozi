// Vero quando la pagina ha il suo JavaScript (03 ACC-015; ACC-T08, note del piano, punto 1): falso nel rendering del
// server e durante l'idratazione, vero dal rendering successivo. I moduli che si inviano solo con il JavaScript tengono
// disattivati i pulsanti delle azioni finché è falso: un invio prima dell'idratazione partirebbe come un invio HTML
// normale, e con GET metterebbe i campi (email, password) nell'indirizzo.
import { useSyncExternalStore } from 'react';

/** Nessun cambiamento da ascoltare: il valore cambia solo fra server (e idratazione) e client. */
const subscribe = () => () => undefined;

export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
