// Modelli delle email, in italiano (01 FON-T10): ogni modello dà oggetto, testo semplice e HTML. Le aree aggiungono i
// loro modelli qui, con il tipo dei dati che ricevono; i segreti (link con token) arrivano a parte, già aperti dal
// lavoro `email.send` (00 §4.3). ACC-T03 aggiunge il link di conferma del primo fattore e gli avvisi delle modifiche ai
// metodi di accesso (03 ACC-008). ACC-T04 aggiunge l'email del login da un browser nuovo (03 ACC-005), quella dei
// tentativi falliti sul secondo fattore (ACC-004), il link di recupero della password e la conferma del recupero
// (ACC-013). ACC-T04b aggiunge l'avviso del numero di telefono di recupero cambiato (ACC-006). ACC-T06 aggiunge l'invito
// di un membro nel negozio (ACC-020). MOD-T02 aggiunge il promemoria della prova che sta per finire (04 MOD-008).
// BIL-T05 aggiunge l'avviso di fatturazione ad ADMIN_ALERT_EMAIL (05 BIL-018, §Lavoro `billing.sync`). BIL-T07 aggiunge le
// quattro email ai titolari sullo stato dei pagamenti (05 BIL-010, BIL-011, BIL-014). BIL-T09 aggiunge l'avviso della
// cancellazione del negozio ai titolari e gli avvisi della cancellazione dei negozi ad ADMIN_ALERT_EMAIL (05 BIL-013).
// ADM-T03 aggiunge le quattro email ai titolari sulla chiusura e la riapertura del negozio dal pannello e sulla chiusura
// dei negozi in prova inattivi (07 ADM-012 e ADM-013). OPS-T08 aggiunge le due email del lavoro exports.build a chi ha
// chiesto l'esportazione dei dati del negozio, pronta o non riuscita (08 OPS-030).
import { billingAlert, type BillingAlertInput } from './billing-alert';
import {
  paymentFailed,
  type PaymentFailedInput,
  paymentFailedReminder,
  paymentRestored,
  type ShopBillingInput,
  shopSuspended,
} from './billing-owner';
import { emailSuppressed, type EmailSuppressedInput } from './email-suppressed';
import { exportFailed, type ExportFailedInput } from './export-failed';
import { exportReady, type ExportReadyInput } from './export-ready';
import {
  backupCodesRegenerated,
  type BackupCodesRegeneratedInput,
  factorAdded,
  type FactorChangeInput,
  factorRemoved,
} from './factor-changes';
import { factorEnrollConfirm, type FactorEnrollConfirmInput } from './factor-enroll-confirm';
import { invitation, type InvitationInput } from './invitation';
import { invoicingAlert, type InvoicingAlertInput } from './invoicing-alert';
import { newDeviceLogin, type NewDeviceLoginInput } from './new-device-login';
import { passwordReset, type PasswordResetInput } from './password-reset';
import { passwordResetDone, type PasswordResetDoneInput } from './password-reset-done';
import { prova, type ProvaInput } from './prova';
import { recoveryPhoneChanged, type RecoveryPhoneChangedInput } from './recovery-phone-changed';
import { shopClosed, type ShopClosedInput } from './shop-closed';
import { shopClosedInactive } from './shop-closed-inactive';
import { shopInactivityWarning, type ShopInactivityWarningInput } from './shop-inactivity-warning';
import { shopPurgeAlert, type ShopPurgeAlertInput } from './shop-purge-alert';
import { shopPurgeNotice, type ShopPurgeNoticeInput } from './shop-purge-notice';
import { shopReopened, type ShopReopenedInput } from './shop-reopened';
import { trialEnding, type TrialEndingInput } from './trial-ending';
import { twoFactorFailures, type TwoFactorFailuresInput } from './two-factor-failures';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

/** I dati (e i segreti) di ciascun modello. */
export interface TemplateInputs {
  'backup-codes-regenerated': BackupCodesRegeneratedInput;
  'billing-alert': BillingAlertInput;
  'email-suppressed': EmailSuppressedInput;
  'export-failed': ExportFailedInput;
  'export-ready': ExportReadyInput;
  'factor-added': FactorChangeInput;
  'factor-enroll-confirm': FactorEnrollConfirmInput;
  'factor-removed': FactorChangeInput;
  invitation: InvitationInput;
  'invoicing-alert': InvoicingAlertInput;
  'new-device-login': NewDeviceLoginInput;
  'password-reset': PasswordResetInput;
  'password-reset-done': PasswordResetDoneInput;
  'payment-failed': PaymentFailedInput;
  'payment-failed-reminder': PaymentFailedInput;
  'payment-restored': ShopBillingInput;
  prova: ProvaInput;
  'recovery-phone-changed': RecoveryPhoneChangedInput;
  'shop-closed': ShopClosedInput;
  'shop-closed-inactive': ShopClosedInput;
  'shop-inactivity-warning': ShopInactivityWarningInput;
  'shop-purge-alert': ShopPurgeAlertInput;
  'shop-purge-notice': ShopPurgeNoticeInput;
  'shop-reopened': ShopReopenedInput;
  'shop-suspended': ShopBillingInput;
  'trial-ending': TrialEndingInput;
  'two-factor-failures': TwoFactorFailuresInput;
}

export type TemplateName = keyof TemplateInputs;

const TEMPLATES: { [K in TemplateName]: (input: TemplateInputs[K]) => RenderedEmail } = {
  'backup-codes-regenerated': backupCodesRegenerated,
  'billing-alert': billingAlert,
  'email-suppressed': emailSuppressed,
  'export-failed': exportFailed,
  'export-ready': exportReady,
  'factor-added': factorAdded,
  'factor-enroll-confirm': factorEnrollConfirm,
  'factor-removed': factorRemoved,
  invitation,
  'invoicing-alert': invoicingAlert,
  'new-device-login': newDeviceLogin,
  'password-reset': passwordReset,
  'password-reset-done': passwordResetDone,
  'payment-failed': paymentFailed,
  'payment-failed-reminder': paymentFailedReminder,
  'payment-restored': paymentRestored,
  prova,
  'recovery-phone-changed': recoveryPhoneChanged,
  'shop-closed': shopClosed,
  'shop-closed-inactive': shopClosedInactive,
  'shop-inactivity-warning': shopInactivityWarning,
  'shop-purge-alert': shopPurgeAlert,
  'shop-purge-notice': shopPurgeNotice,
  'shop-reopened': shopReopened,
  'shop-suspended': shopSuspended,
  'trial-ending': trialEnding,
  'two-factor-failures': twoFactorFailures,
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
