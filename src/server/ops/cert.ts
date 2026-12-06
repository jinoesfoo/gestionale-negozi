// Il lettore della scadenza dei certificati serviti da Caddy (07 ADM-009 e §Letture, 08 OPS-010; ADM-T07, nota (4) del
// piano). Apre una connessione TLS a caddy:443 (la rete interna del compose, condivisa con app) con l'SNI indicato e
// restituisce la data di scadenza del certificato presentato; si chiama con SNI {{DOMINIO}} per il certificato della
// radice e con SNI app.{{DOMINIO}} per il jolly *.{{DOMINIO}}. Lo usano la pagina Sistema e /api/health/deep (OPS-T04).
// La connessione non verifica il certificato (rejectUnauthorized: false): il nome `caddy` non è nel certificato, e un
// certificato scaduto o non valido deve dare comunque la sua data, che è proprio ciò che si controlla. Non si mandano
// dati: letta la scadenza, la connessione si chiude. Una connessione fallita, un tempo scaduto o un certificato
// mancante danno un errore, mai una data; in quei casi la connessione TCP si interrompe con un reset, così non resta
// mezza aperta su un server che non risponde come dovrebbe (per esempio uno che non parla TLS e non legge).
import { connect as connectTcp } from 'node:net';
import { connect as connectTls } from 'node:tls';

export interface CertificateExpiryOptions {
  /** Il server a cui collegarsi; predefinito `caddy`. */
  readonly host?: string;
  /** La porta; predefinita 443. */
  readonly port?: number;
  /** Il tempo massimo dell'intera lettura (nome, connessione, saluto TLS), in millisecondi; predefinito 5000. */
  readonly timeoutMs?: number;
}

type Outcome = { readonly expiresAt: Date } | { readonly error: Error };

/** La data di scadenza del certificato che il server presenta per l'SNI `sni`. */
export function certificateExpiry(sni: string, options: CertificateExpiryOptions = {}): Promise<Date> {
  const { host = 'caddy', port = 443, timeoutMs = 5_000 } = options;
  const where = `${host}:${port} con SNI ${sni}`;
  const failed = (reason: string, cause?: unknown) =>
    new Error(`Certificato non letto da ${where}: ${reason}`, cause === undefined ? undefined : { cause });

  return new Promise<Date>((resolve, reject) => {
    let settled = false;
    const tcp = connectTcp({ host, port });
    const tls = connectTls({ socket: tcp, servername: sni, rejectUnauthorized: false });

    /** Interrompe la connessione: reset se è aperta, altrimenti la chiude e basta (ancora in collegamento). */
    const abort = () => {
      try {
        if (!tcp.connecting && !tcp.destroyed) tcp.resetAndDestroy();
        else tcp.destroy();
      } catch {
        tcp.destroy();
      }
      tls.destroy();
    };

    const finish = (outcome: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if ('expiresAt' in outcome) {
        tls.destroy();
        tcp.destroy();
        resolve(outcome.expiresAt);
      } else {
        abort();
        reject(outcome.error);
      }
    };

    const timer = setTimeout(() => finish({ error: failed(`tempo scaduto (${timeoutMs} ms).`) }), timeoutMs);

    tls.once('secureConnect', () => {
      // Senza certificato getPeerCertificate() restituisce un oggetto vuoto.
      const validTo: string | undefined = tls.getPeerCertificate().valid_to;
      const expiresAt = validTo === undefined ? undefined : new Date(validTo);
      if (expiresAt === undefined || Number.isNaN(expiresAt.getTime())) {
        finish({ error: failed('nessuna data di scadenza.') });
      } else {
        finish({ expiresAt });
      }
    });
    // Ascoltatori permanenti: un errore che arriva dopo la fine (per esempio dal reset) non deve restare senza
    // ascoltatore, che farebbe cadere il processo.
    for (const socket of [tcp, tls]) {
      socket.on('error', (error: Error) => finish({ error: failed(error.message, error) }));
      socket.on('close', () => finish({ error: failed('connessione chiusa.') }));
    }
  });
}
