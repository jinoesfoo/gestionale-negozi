// Autenticatore WebAuthn virtuale di Chromium per gli e2e di ACC-T03 (03 ACC-008; tests/e2e/auth-factors.spec.ts),
// con il protocollo DevTools (dominio WebAuthn): un autenticatore della piattaforma (transport internal) con chiavi
// residenti e verifica dell'utente, che risponde da sé alla presenza dell'utente. Un'asserzione senza il flag UV deve
// essere rifiutata dal server; Chromium 159 la produce così (verificato il 1/12/2026): alla registrazione con un
// autenticatore senza verifica dell'utente (hasUserVerification falso: uno che la supporta ma ha isUserVerified falso
// rifiuta da sé la creazione), all'accesso con un autenticatore che ha registrato la credenziale verificando l'utente
// e poi smette (setUserVerified(false)); in entrambi i casi con le opzioni del server cambiate in
// userVerification: 'discouraged'.
import type { CDPSession, Page } from '@playwright/test';

export interface VirtualAuthenticator {
  client: CDPSession;
  authenticatorId: string;
  /** Cambia l'esito della verifica dell'utente per le cerimonie successive. */
  setUserVerified(isUserVerified: boolean): Promise<void>;
  /** Le credenziali registrate nell'autenticatore. */
  credentialCount(): Promise<number>;
}

/** Aggiunge alla pagina un autenticatore virtuale. */
export async function addVirtualAuthenticator(
  page: Page,
  options: { isUserVerified?: boolean; hasUserVerification?: boolean } = {},
): Promise<VirtualAuthenticator> {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: options.hasUserVerification ?? true,
      isUserVerified: options.isUserVerified ?? options.hasUserVerification ?? true,
      automaticPresenceSimulation: true,
    },
  });
  return {
    client,
    authenticatorId,
    async setUserVerified(isUserVerified: boolean) {
      await client.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified });
    },
    async credentialCount() {
      const { credentials } = await client.send('WebAuthn.getCredentials', { authenticatorId });
      return credentials.length;
    },
  };
}
