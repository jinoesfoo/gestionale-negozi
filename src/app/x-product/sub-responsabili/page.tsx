// La pagina pubblica dei sub-responsabili del trattamento sul sito del prodotto, /sub-responsabili (08 OPS-043 e
// OPS-047; OPS-T11, note del piano): per ognuno società, servizio, sede, trasferimento fuori dall'Unione europea con la
// base giuridica e data di aggiunta, da src/config/subprocessors.ts. Pagina statica. L'accordo sul trattamento dei dati
// (allegato alle condizioni, punto A.4) prevede l'avviso preventivo ai negozi prima di un sub-responsabile nuovo.
import { SUBPROCESSORS } from '@/config/subprocessors';

/** AAAA-MM-GG → GG/MM/AAAA. */
function italianDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

export default function SubprocessorsPublicPage() {
  return (
    <main>
      <h1>Sub-responsabili del trattamento</h1>
      <p>
        I fornitori che trattano dati personali per conto della piattaforma e dei negozi. Prima di aggiungerne o
        sostituirne uno, i titolari dei negozi ricevono un avviso, come prevede l&apos;accordo sul trattamento dei dati
        allegato alle <a href="/condizioni">condizioni del servizio</a>.
      </p>
      {SUBPROCESSORS.map((entry) => (
        <section key={entry.id}>
          <h2>{entry.name}</h2>
          <ul>
            <li>Servizio: {entry.service}</li>
            <li>
              Sede: {entry.location}, {entry.country}
            </li>
            <li>
              Trasferimento fuori dall&apos;Unione europea:{' '}
              {entry.transfer === null ? 'nessuno' : `${entry.transfer.country}, ${entry.transfer.basis}`}
            </li>
            <li>Aggiunto il: {italianDate(entry.addedOn)}</li>
          </ul>
        </section>
      ))}
    </main>
  );
}
