// Pagina del link di recupero della password su app (03 ACC-013 e ACC-002; ACC-T04, nota (8)(e) del piano e note (h) e
// (l) della fase test): mostra sempre il modulo della nuova password, senza controllare il token al caricamento; un
// link non più valido si scopre dal 400 INVALID_TOKEN di /reset-password.
import { ResetPasswordForm } from './reset-password-form';

export default async function NuovaPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main>
      <h1>Scegli una nuova password</h1>
      <ResetPasswordForm token={token} />
    </main>
  );
}
