import { createElement, type FormEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { type TotpSetup, TotpSetupSteps } from '@/app/x-app/_components/factor-flows';
import { LoginForm } from '@/app/x-app/accedi/login-form';
import { ActivationPanel, RequestLinkButton, SignOutButton } from '@/app/x-app/attiva-accesso/activation-panel';
import { InvitationActions } from '@/app/x-app/invito/[token]/invitation-actions';
import { ResetPasswordForm } from '@/app/x-app/recupera-password/[token]/reset-password-form';
import { RequestResetForm } from '@/app/x-app/recupera-password/request-reset-form';
import { ConfirmButton } from '@/app/x-app/sicurezza/conferma/[token]/confirm-button';
import { SecurityPanel } from '@/app/x-app/sicurezza/security-panel';
import { InviteForm } from '@/app/x-gestione/[slug]/membri/invite-form';
import { useHydrated } from '@/lib/use-hydrated';
import type { SecurityPageState } from '@/server/auth/account';
import { attributes, openTags, textOf } from '../../../fixtures/admin-views';

// ACC-015 (03; ACC-T08, note del piano, punti 1, 2 e 4): i componenti dei moduli che si inviano solo con il JavaScript,
// resi sul server (renderToStaticMarkup, dove useHydrated() è falso come durante l'idratazione), hanno ogni <form> con
// method="post" e tutti i pulsanti disattivati: prima che la pagina abbia il suo JavaScript non parte nulla, né con un
// clic né con Invio da un campo (l'HTML non fa l'invio implicito se il pulsante predefinito è disattivato).
// Revisione e piano rivisto (22/12/2026), punti 1 e 2: anche il pannello «Sicurezza» e i pulsanti del pannello di
// attivazione, che non stanno in un <form>, restano disattivati fino all'idratazione, perché un clic prima vada perso
// invece di partire a metà. Si rendono con useRouter finto: il rendering del server non chiama mai il router.

vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRouter: () => ({
    push: () => undefined,
    replace: () => undefined,
    refresh: () => undefined,
    back: () => undefined,
    forward: () => undefined,
    prefetch: () => undefined,
  }),
}));

const TOKEN = 'token-di-prova-0123456789';
const TOTP_URI = 'otpauth://totp/Prova:utente%40prove.invalid?secret=JBSWY3DPEHPK3PXP&issuer=Prova';

/** Un TotpSetup finto al passo dato: i gestori non si chiamano mai nel rendering del server. */
function setupAt(step: 'password' | 'code'): TotpSetup {
  const ignore = (event: FormEvent<HTMLFormElement>) => event.preventDefault();
  return {
    step,
    totpURI: step === 'code' ? TOTP_URI : null,
    backupCodes: [],
    start: () => undefined,
    finish: () => undefined,
    onPassword: ignore,
    onCode: ignore,
  };
}

const CASES: ReadonlyArray<readonly [string, () => string, readonly string[]]> = [
  [
    'LoginForm (accesso)',
    () => renderToStaticMarkup(createElement(LoginForm, { next: '/n' })),
    ['Entra', 'Entra con la passkey'],
  ],
  [
    'RequestResetForm (richiesta del link di recupero)',
    () => renderToStaticMarkup(createElement(RequestResetForm, { linkMinutes: 30, intervalMinutes: 5 })),
    ['Invia il link'],
  ],
  [
    'ResetPasswordForm (nuova password dal link)',
    () => renderToStaticMarkup(createElement(ResetPasswordForm, { token: TOKEN })),
    ['Imposta la password'],
  ],
  [
    'InvitationActions senza account (nome e password)',
    () =>
      renderToStaticMarkup(
        createElement(InvitationActions, {
          token: TOKEN,
          needsTerms: false,
          session: { kind: 'none' },
          accountExists: false,
        }),
      ),
    ["Crea l'account e accetta"],
  ],
  [
    'InvitationActions senza account, con le condizioni',
    () =>
      renderToStaticMarkup(
        createElement(InvitationActions, {
          token: TOKEN,
          needsTerms: true,
          session: { kind: 'none' },
          accountExists: false,
        }),
      ),
    ["Crea l'account e accetta"],
  ],
  [
    'InvitationActions con la sessione dell’utente invitato, con le condizioni',
    () =>
      renderToStaticMarkup(
        createElement(InvitationActions, {
          token: TOKEN,
          needsTerms: true,
          session: { kind: 'same' },
          accountExists: true,
        }),
      ),
    ["Accetta l'invito"],
  ],
  [
    'InviteForm (invito di un membro)',
    () =>
      renderToStaticMarkup(
        createElement(InviteForm, {
          slug: 'ferramenta-rossi',
          roles: [
            { value: 'manager', label: 'Responsabile' },
            { value: 'accountant', label: 'Contabile' },
          ],
        }),
      ),
    ["Invia l'invito"],
  ],
  [
    'TotpSetupSteps, passo della password',
    () => renderToStaticMarkup(createElement(TotpSetupSteps, { setup: setupAt('password'), busy: false })),
    ['Mostra la chiave'],
  ],
  [
    'TotpSetupSteps, passo del codice',
    () => renderToStaticMarkup(createElement(TotpSetupSteps, { setup: setupAt('code'), busy: false })),
    ['Verifica'],
  ],
];

describe('moduli delle credenziali resi sul server, prima dell’idratazione (ACC-015)', () => {
  it('ACC-015: useHydrated() è falso nel rendering del server', () => {
    function Probe() {
      return createElement('output', null, String(useHydrated()));
    }
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<output>false</output>');
  });

  it.each(CASES)('ACC-015: %s: ogni <form> ha method="post"', (_label, render) => {
    const forms = openTags(render(), 'form');
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(attributes(form).method, form).toBe('post');
  });

  it.each(CASES)('ACC-015: %s: i pulsanti delle azioni ci sono e sono tutti disattivati', (_label, render, labels) => {
    expectAllDisabled(render(), labels);
  });
});

/** I pulsanti dell'HTML hanno esattamente le etichette date, in ordine, e sono tutti disattivati. */
function expectAllDisabled(html: string, labels: readonly string[]) {
  const buttons = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(([button]) => button);
  expect(buttons.map((button) => textOf(button))).toEqual(labels);
  for (const button of buttons) {
    expect(attributes(openTags(button, 'button')[0]!), button).toHaveProperty('disabled');
  }
}

/**
 * Lo stato della pagina «Sicurezza» in cui ogni pulsante è permesso e visibile: due sessioni (quella corrente, con
 * «Esci», e un'altra), una passkey, il numero di recupero, tutti i `buttons` permessi; il TOTP attivo o spento a scelta
 * («Rimuovi» del TOTP oppure «Attiva l'app di autenticazione»).
 */
function securityState(totpEnabled: boolean): SecurityPageState {
  const allowed = { allowed: true } as const;
  return {
    sessions: [
      {
        id: 'sessione-corrente',
        current: true,
        device: 'Firefox su Linux',
        place: 'app',
        startedAt: '2026-12-20T09:00:00.000Z',
        lastActivityAt: '2026-12-22T09:00:00.000Z',
        ip: '192.0.2.10',
      },
      {
        id: 'sessione-altra',
        current: false,
        device: 'Safari su iPhone',
        place: 'app',
        startedAt: '2026-12-18T09:00:00.000Z',
        lastActivityAt: '2026-12-21T09:00:00.000Z',
        ip: null,
      },
    ],
    passkeys: [{ id: 'passkey-1', name: 'Portatile', createdAt: '2026-12-01T09:00:00.000Z' }],
    totpEnabled,
    phone: '+•••••••4567',
    isPlatformAdmin: false,
    needsFirstFactor: false,
    buttons: {
      addPasskey: allowed,
      addTotp: allowed,
      removePasskey: allowed,
      removeTotp: allowed,
      changePhone: allowed,
    },
  };
}

const OUTSIDE_FORM_CASES: ReadonlyArray<readonly [string, () => string, readonly string[]]> = [
  [
    'SecurityPanel con il TOTP attivo (pagina «Sicurezza»)',
    () => renderToStaticMarkup(createElement(SecurityPanel, { state: securityState(true) })),
    [
      'Esci',
      'Chiudi',
      'Chiudi tutte le altre sessioni',
      'Rimuovi',
      'Rimuovi',
      'Aggiungi una passkey',
      'Modifica',
      'Rimuovi il numero',
    ],
  ],
  [
    'SecurityPanel con il TOTP spento (pagina «Sicurezza»)',
    () => renderToStaticMarkup(createElement(SecurityPanel, { state: securityState(false) })),
    [
      'Esci',
      'Chiudi',
      'Chiudi tutte le altre sessioni',
      'Rimuovi',
      'Aggiungi una passkey',
      "Attiva l'app di autenticazione",
      'Modifica',
      'Rimuovi il numero',
    ],
  ],
  [
    'ActivationPanel (pagina di attivazione dell’accesso)',
    () => renderToStaticMarkup(createElement(ActivationPanel, { next: '/n' })),
    ['Attiva la passkey', "Usa un'app di autenticazione"],
  ],
  ['SignOutButton («Esci»)', () => renderToStaticMarkup(createElement(SignOutButton)), ['Esci']],
  [
    'RequestLinkButton («Invia il link» della conferma via email)',
    () => renderToStaticMarkup(createElement(RequestLinkButton)),
    ['Invia il link'],
  ],
  [
    'ConfirmButton («Conferma» del link di conferma; seconda revisione, punto 1)',
    () => renderToStaticMarkup(createElement(ConfirmButton, { token: TOKEN })),
    ['Conferma'],
  ],
];

describe('pulsanti fuori da un modulo nelle pagine delle credenziali, prima dell’idratazione (ACC-015)', () => {
  it.each(OUTSIDE_FORM_CASES)('ACC-015: %s: i pulsanti ci sono e sono tutti disattivati', (_label, render, labels) => {
    expectAllDisabled(render(), labels);
  });
});
