// Il not-found della radice (ACC-T05, nota (7)(d) del piano): i percorsi inesistenti e le azioni server inviate senza
// JavaScript che rispondono con notFound() o forbidden() (03 ACC-010). Senza collegamenti: vale per ogni host.
export default function RootNotFound() {
  return (
    <main>
      <h1>Pagina non trovata</h1>
      <p>L&apos;indirizzo che hai aperto non esiste.</p>
    </main>
  );
}
