// Link di conferma per il primo secondo fattore (03 ACC-008, §Plugin `sessionPolicy`, «Link di conferma per il primo
// fattore»; ACC-T03): lo chiede dalla pagina di attivazione un utente senza secondi fattori, con la sola password. Il
// link contiene il token ed è un segreto del lavoro (00 §4.3): arriva in `secrets`, già aperto dal lavoro email.send.
import { platform } from '@/config/platform';
import { escapeHtml, htmlDocument, paragraph } from './layout';

export interface FactorEnrollConfirmInput {
  data: Record<string, never>;
  secrets: { link: string };
}

export function factorEnrollConfirm({ secrets }: FactorEnrollConfirmInput) {
  const subject = `Conferma l'attivazione dell'accesso sicuro su ${platform.productName}`;
  const minutes = platform.factors.enrollLinkMinutes;
  const intro =
    'Hai chiesto di attivare un secondo metodo di accesso (passkey o app di autenticazione). Per continuare, apri ' +
    `il link qui sotto nello stesso browser e premi «Conferma». Il link vale ${minutes} minuti e si usa una volta sola.`;
  const warning = 'Se non sei stato tu, ignora questa email e cambia la password del tuo account.';
  return {
    subject,
    text: [intro, secrets.link, warning].join('\n\n'),
    html: htmlDocument(
      subject,
      [
        paragraph(intro),
        `<p><a href="${escapeHtml(secrets.link)}">${escapeHtml(secrets.link)}</a></p>`,
        paragraph(warning),
      ].join('\n'),
    ),
  };
}
