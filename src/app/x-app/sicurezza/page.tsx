// La pagina /sicurezza su app (03 ACC-006, ACC-003 e ACC-008; r. 18, r. 34 e r. 122; ACC-T04b, note (5) e (6) del
// piano e nota (c) della fase test): sessioni attive, metodi di accesso e numero di recupero. Si apre con ogni sessione
// valida di app, anche password: ACC-003 limita il gestionale (/n/...), non questa pagina, dove le email di ACC-004 e
// ACC-005 mandano a chiudere le sessioni. Senza sessione rimanda al login, che poi torna qui.
// Al componente client arriva solo lo stato costruito campo per campo da securityPageState (nota (6) del piano): niente
// token, niente numero intero, niente chiave pubblica né credentialID, né nell'HTML né nel carico RSC.
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { securityPageState } from '@/server/auth/account';
import { SecurityPanel } from './security-panel';

export default async function SicurezzaPage() {
  const state = await securityPageState(await headers());
  if (state === null) redirect(`/accedi?next=${encodeURIComponent('/sicurezza')}`);
  return (
    <main>
      <h1>Sicurezza dell&apos;account</h1>
      <SecurityPanel state={state} />
    </main>
  );
}
