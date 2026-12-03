// Avvisi delle modifiche ai metodi di accesso (03 ACC-008; ACC-T03): un metodo aggiunto (passkey registrata o TOTP
// attivato), un metodo rimosso, i codici di recupero rigenerati. Data e ora nel fuso di Roma, e il link alla pagina
// Sicurezza, che richiede il login.
import { platform } from '@/config/platform';
import { escapeHtml, htmlDocument, paragraph } from './layout';

export type FactorMethod = 'passkey' | 'totp';

export interface FactorChangeInput {
  data: { method: FactorMethod; at: string; securityUrl: string };
  secrets?: undefined;
}

export interface BackupCodesRegeneratedInput {
  data: { at: string; securityUrl: string };
  secrets?: undefined;
}

const METHOD_NAMES: Record<FactorMethod, string> = {
  passkey: 'una passkey (impronta, volto o PIN del dispositivo)',
  totp: "l'app di autenticazione (codici a 6 cifre)",
};

const DATE = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const TIME = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });

/** «il 30/11/2026 alle 13:00», nel fuso di Roma. */
function when(at: string): string {
  const date = new Date(at);
  return `il ${DATE.format(date)} alle ${TIME.format(date)}`;
}

function render(subject: string, lines: string[], securityUrl: string) {
  const check = 'Se non sei stato tu, apri la pagina Sicurezza e chiudi le sessioni che non riconosci:';
  return {
    subject,
    text: [...lines, `${check} ${securityUrl}`].join('\n\n'),
    html: htmlDocument(
      subject,
      [
        ...lines.map(paragraph),
        `<p>${escapeHtml(check)} <a href="${escapeHtml(securityUrl)}">${escapeHtml(securityUrl)}</a></p>`,
      ].join('\n'),
    ),
  };
}

export function factorAdded({ data }: FactorChangeInput) {
  return render(
    `Un metodo di accesso è stato aggiunto al tuo account ${platform.productName}`,
    [`Un metodo di accesso è stato aggiunto ${when(data.at)}: ${METHOD_NAMES[data.method]}.`],
    data.securityUrl,
  );
}

export function factorRemoved({ data }: FactorChangeInput) {
  return render(
    `Un metodo di accesso è stato rimosso dal tuo account ${platform.productName}`,
    [`Un metodo di accesso è stato rimosso ${when(data.at)}: ${METHOD_NAMES[data.method]}.`],
    data.securityUrl,
  );
}

export function backupCodesRegenerated({ data }: BackupCodesRegeneratedInput) {
  return render(
    `I codici di recupero sono stati rigenerati sul tuo account ${platform.productName}`,
    [`I codici di recupero sono stati rigenerati ${when(data.at)}: quelli di prima non valgono più.`],
    data.securityUrl,
  );
}
