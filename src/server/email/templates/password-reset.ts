// Email del link di recupero della password (03 ACC-013; ACC-T04, nota (8)(b) del piano e nota (b) della fase test): la
// accoda sendResetPassword, al più una ogni 2 minuti per account. Il link (`/recupera-password/<token>`) contiene il
// token ed è un segreto del lavoro (00 §4.3): arriva in `secrets`, già aperto dal lavoro email.send. La validità del
// link è platform.passwordResetLinkMinutes, la stessa di resetPasswordTokenExpiresIn in options.ts.
import { platform } from '@/config/platform';
import { composeEmail } from './compose';

export interface PasswordResetInput {
  data: Record<string, never>;
  secrets: { link: string };
}

export function passwordReset({ secrets }: PasswordResetInput) {
  return composeEmail(`Reimposta la password del tuo account ${platform.productName}`, [
    `Hai chiesto di reimpostare la password del tuo account ${platform.productName}. Per sceglierne una nuova apri il ` +
      `link qui sotto: vale ${platform.passwordResetLinkMinutes} minuti e si usa una volta sola.`,
    { url: secrets.link },
    'Quando imposti la nuova password si chiudono tutte le sessioni aperte del tuo account, su ogni dispositivo.',
    'Se non sei stato tu, ignora questa email: la password resta quella di prima.',
  ]);
}
