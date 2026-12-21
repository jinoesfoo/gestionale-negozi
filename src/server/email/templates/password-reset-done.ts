// Email di conferma del recupero della password (03 ACC-013; ACC-T04, nota (8)(c) del piano e note (b) e (k) della
// fase test): la accoda onPasswordReset, dopo la nuova password, la revoca di tutte le sessioni e la riga
// password_reset. Non ha segreti: `at` è l'ora del reset e il link è quello della pagina /recupera-password. Se non è
// stato l'utente, il rimedio è un nuovo recupero e l'assistenza.
import { platform } from '@/config/platform';
import { composeEmail, when } from './compose';

export interface PasswordResetDoneInput {
  data: { at: string; recoveryUrl: string };
  secrets?: undefined;
}

export function passwordResetDone({ data }: PasswordResetDoneInput) {
  return composeEmail(`La password del tuo account ${platform.productName} è stata reimpostata`, [
    `La password del tuo account ${platform.productName} è stata reimpostata ${when(data.at)} con un link di ` +
      'recupero, e tutte le sessioni aperte sono state chiuse.',
    { text: 'Se non sei stato tu, reimposta subito la password con un nuovo recupero:', url: data.recoveryUrl },
    "Poi contatta l'assistenza: il link di recupero arriva solo alla tua email, quindi qualcuno potrebbe avere " +
      'accesso alla tua casella di posta.',
  ]);
}
