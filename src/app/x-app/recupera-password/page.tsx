// Pagina della richiesta del recupero della password su app (03 ACC-013; ACC-T04, nota (8)(e) del piano e note (h) e
// (l) della fase test), raggiunta dal link «Password dimenticata?» di /accedi: l'email dell'account e «Invia il link».
// La risposta è la stessa che l'account esista o no, quindi la pagina dice sempre di controllare la posta. La validità
// del link e l'intervallo fra due link vengono da src/config/platform.ts, letti qui sul server.
import { platform } from '@/config/platform';
import { RequestResetForm } from './request-reset-form';

export default function RecuperaPasswordPage() {
  return (
    <main>
      <h1>Recupera la password</h1>
      <p>Scrivi l&apos;email del tuo account: ti mandiamo un link per scegliere una nuova password.</p>
      <RequestResetForm
        linkMinutes={platform.passwordResetLinkMinutes}
        intervalMinutes={Math.ceil(platform.passwordReset.minIntervalSeconds / 60)}
      />
    </main>
  );
}
