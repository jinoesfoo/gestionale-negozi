// Modelli delle email, in italiano (01 FON-T10): ogni modello dà oggetto, testo semplice e HTML. Le aree aggiungono i
// loro modelli qui, con il tipo dei dati che ricevono; i segreti (link con token) arrivano a parte, già aperti dal
// lavoro `email.send` (00 §4.3). ACC-T03 aggiunge il link di conferma del primo fattore e gli avvisi delle modifiche ai
// metodi di accesso (03 ACC-008).
import { emailSuppressed, type EmailSuppressedInput } from './email-suppressed';
import {
  backupCodesRegenerated,
  type BackupCodesRegeneratedInput,
  factorAdded,
  type FactorChangeInput,
  factorRemoved,
} from './factor-changes';
import { factorEnrollConfirm, type FactorEnrollConfirmInput } from './factor-enroll-confirm';
import { prova, type ProvaInput } from './prova';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

/** I dati (e i segreti) di ciascun modello. */
export interface TemplateInputs {
  'backup-codes-regenerated': BackupCodesRegeneratedInput;
  'email-suppressed': EmailSuppressedInput;
  'factor-added': FactorChangeInput;
  'factor-enroll-confirm': FactorEnrollConfirmInput;
  'factor-removed': FactorChangeInput;
  prova: ProvaInput;
}

export type TemplateName = keyof TemplateInputs;

const TEMPLATES: { [K in TemplateName]: (input: TemplateInputs[K]) => RenderedEmail } = {
  'backup-codes-regenerated': backupCodesRegenerated,
  'email-suppressed': emailSuppressed,
  'factor-added': factorAdded,
  'factor-enroll-confirm': factorEnrollConfirm,
  'factor-removed': factorRemoved,
  prova,
};

export const TEMPLATE_NAMES: readonly TemplateName[] = Object.keys(TEMPLATES) as TemplateName[];

export function isTemplateName(name: unknown): name is TemplateName {
  return typeof name === 'string' && Object.hasOwn(TEMPLATES, name);
}

/** Compone l'email del modello; un modello sconosciuto è un errore. */
export function renderEmail<T extends TemplateName>(template: T, input: TemplateInputs[T]): RenderedEmail {
  if (!isTemplateName(template)) throw new Error(`Modello email sconosciuto: ${String(template)}.`);
  const render = TEMPLATES[template] as (input: TemplateInputs[T]) => RenderedEmail;
  return render(input);
}
