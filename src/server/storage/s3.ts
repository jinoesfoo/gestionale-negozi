// Il client dell'archivio dei file (S3) della piattaforma (05 BIL-013 e BIL-T09, note del piano: decisione 11,
// «Controlli sul pacchetto installato» e «Scelte fissate dai test»; 01 §Variabili d'ambiente per le cinque variabili
// S3_* e per S3_ENDPOINT, solo protocollo, host e porta, con una «/» finale ammessa). In sviluppo e in CI l'endpoint è
// l'emulatore di infra/compose.dev.yml (un indirizzo IP, bucket versionato app-dev), sui server il fornitore (Hetzner,
// come pgBackRest). Lo stile degli indirizzi: path (<endpoint>/<bucket>/<chiave>) quando l'host dell'endpoint è un
// indirizzo IP o localhost, perché l'SDK 3.1189.0 lo sceglie da sé solo per gli indirizzi IP e con localhost
// chiamerebbe <bucket>.localhost; host (<bucket>.<host dell'endpoint>/<chiave>) per i nomi dei fornitori. Checksum
// solo dove l'API li richiede (WHEN_REQUIRED in richiesta e in risposta): DeleteObjects porta comunque il suo CRC32, e
// per questo deleteAllVersions ripiega su DeleteObject (delete-all-versions.ts). createStorage non va in rete e non
// prende impostazioni dall'ambiente: endpoint, regione e credenziali vengono dalla configurazione; i checksum
// WHEN_REQUIRED (il predefinito dell'SDK è WHEN_SUPPORTED) e ogni altra impostazione che l'SDK prenderebbe dalle
// variabili AWS_* o da ~/.aws/config sono scritti nel client. I tentativi sono quelli predefiniti dell'SDK (3, con
// attese brevi, retry standard): un endpoint che rifiuta la connessione (ECONNREFUSED, un errore transitorio per
// l'SDK) fallisce in meno di un secondo; uno che non risponde, o che manda le intestazioni della risposta e poi si
// ferma, si abbandona dopo i tempi massimi qui sotto (l'SDK di suo non ne ha), così il lavoro shops.purge e il comando
// admin:purge-test-shops non restano appesi a un archivio che smette di rispondere, nemmeno a metà di una risposta.
// putObject è arrivata con BIL-T11 (objects.ts); getDownloadUrl, la scrittura in streaming e l'elenco dei file di un
// negozio con OPS-T08 (08 §Esportazione: download-url.ts, upload-stream.ts, shop-files.ts). Le chiavi non vanno mai
// nei log né nei messaggi d'errore: né la configurazione né il client si stampano.
import { isIP } from 'node:net';
import { S3Client } from '@aws-sdk/client-s3';

/** La configurazione dell'archivio, dalle variabili S3_*. */
export interface StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * L'archivio come lo usano le funzioni di questa cartella: il client e il bucket. Per elencare, scrivere, leggere e
 * cancellare basta `send`, e i test passano un client finto con il solo `send`; il caricamento in streaming (Upload di
 * @aws-sdk/lib-storage) e i link firmati (getSignedUrl) vogliono il client intero dell'SDK, che createStorage dà sempre
 * (OPS-T08, «Punti da controllare» della fase test): upload-stream.ts e download-url.ts lo riconoscono con
 * sdkClient di shop-object.ts, dopo il controllo della chiave.
 */
export interface Storage {
  client: Pick<S3Client, 'send'> | S3Client;
  bucket: string;
}

/** Le cinque variabili dell'archivio (01 §Variabili d'ambiente). */
type StorageVariable = 'S3_ENDPOINT' | 'S3_REGION' | 'S3_BUCKET' | 'S3_ACCESS_KEY_ID' | 'S3_SECRET_ACCESS_KEY';

/**
 * L'ambiente da cui si legge la configurazione: process.env del worker (che controlla le variabili all'avvio) o
 * CliEnv dei comandi, con tutte le loro altre variabili (la firma con indice serve a process.env, che non ha
 * proprietà con nome). Se ne leggono solo le cinque variabili S3_*.
 */
export interface StorageEnv {
  readonly [name: string]: unknown;
  readonly S3_ENDPOINT?: string | undefined;
  readonly S3_REGION?: string | undefined;
  readonly S3_BUCKET?: string | undefined;
  readonly S3_ACCESS_KEY_ID?: string | undefined;
  readonly S3_SECRET_ACCESS_KEY?: string | undefined;
}

/** Il valore della variabile; se manca o è vuota l'errore la nomina, senza valori. */
function variable(env: StorageEnv, name: StorageVariable): string {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`Manca ${name}.`);
  return value;
}

/** La configurazione dell'archivio dalle cinque variabili S3_*; dell'ambiente non legge nient'altro. */
export function storageConfigFromEnv(env: StorageEnv): StorageConfig {
  return {
    endpoint: variable(env, 'S3_ENDPOINT'),
    region: variable(env, 'S3_REGION'),
    bucket: variable(env, 'S3_BUCKET'),
    accessKeyId: variable(env, 'S3_ACCESS_KEY_ID'),
    secretAccessKey: variable(env, 'S3_SECRET_ACCESS_KEY'),
  };
}

/**
 * Il tempo massimo per stabilire la connessione TCP con l'archivio, risoluzione del nome compresa: il gestore HTTP lo
 * toglie all'evento 'connect' del collegamento. Per un endpoint https la stretta di mano TLS, che viene dopo, non è
 * compresa: la limita il tempo della richiesta. Con un collegamento riusato (keep-alive) non conta.
 */
const CONNECTION_TIMEOUT_MS = 10_000;
/**
 * Il tempo massimo di una richiesta fino all'arrivo delle intestazioni della risposta, quando il gestore HTTP lo toglie
 * (@smithy/node-http-handler 4.14.2): un DeleteObjects da 1000 versioni sta largamente dentro. Allo scadere la
 * richiesta fallisce con TimeoutError (throwOnRequestTimeout), che l'SDK ritenta come le altre.
 */
const REQUEST_TIMEOUT_MS = 60_000;
/**
 * Il tempo massimo di inattività del collegamento, che il gestore HTTP toglie solo alla fine della risposta: vale anche
 * mentre arriva il corpo, come l'XML di ListObjectVersions, che il tempo della richiesta non copre. Con valori da 6 s
 * in su il gestore (4.14.2) lo arma 3 s dopo l'inizio della richiesta, o alla connessione se arriva dopo, e l'arrivo
 * delle intestazioni non lo annulla: con 60 s un corpo che si ferma subito dopo le intestazioni si interrompe dopo
 * circa 63 s. Allo scadere la lettura fallisce con TimeoutError, che l'SDK ritenta come le altre.
 */
const SOCKET_TIMEOUT_MS = 60_000;

/** Vero se l'host dell'endpoint è un indirizzo IP (v4 o v6) o localhost: lì si usa lo stile path. */
function needsPathStyle(endpoint: string): boolean {
  let hostname: string;
  try {
    ({ hostname } = new URL(endpoint));
  } catch {
    // L'errore di URL riporta l'indirizzo ricevuto (`input`): qui solo il nome della variabile.
    throw new Error('S3_ENDPOINT non è un indirizzo valido.');
  }
  const host = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  return host === 'localhost' || isIP(host) !== 0;
}

/**
 * Il client dell'SDK per l'archivio della configurazione, e il suo bucket. Senza rete e senza prendere impostazioni
 * dall'ambiente: ogni impostazione che l'SDK prenderebbe dalle variabili AWS_* o da ~/.aws/config quando la
 * configurazione non la scrive è scritta qui. Sono quelle di client-s3 3.1189.0 (dist-es/runtimeConfig.js), che
 * l'SDK leggerebbe quando le usa, per lo più alla prima richiesta; la correzione dell'orologio, che @aws-sdk/core
 * 3.981.4 legge alla prima firma (clock-skew-defaults.js); e l'endpoint, che senza un endpoint scritto @smithy/core
 * 3.42.0 prenderebbe da AWS_ENDPOINT_URL_S3, AWS_ENDPOINT_URL o endpoint_url di ~/.aws/config
 * (getEndpointFromConfig.js). Oltre a endpoint, regione e credenziali della configurazione e ai checksum WHEN_REQUIRED,
 * diversi dal predefinito dell'SDK (WHEN_SUPPORTED), hanno il valore predefinito dell'SDK, tranne useArnRegion: false,
 * dove l'SDK lascerebbe undefined, che le regole degli endpoint trattano come true; conta solo per un bucket indicato
 * con un ARN, non per un nome come i nostri. Anche `defaultsMode`, che con `retryMode` e `requestHandler` scritti
 * l'SDK non chiede più: chi lo chiedesse leggerebbe AWS_DEFAULTS_MODE e ~/.aws/config (e con `auto` interrogherebbe il
 * servizio dei metadati). Un `undefined` scritto non basta, perché l'SDK lo tratta come un'opzione mancante: le due
 * opzioni senza un valore predefinito sono funzioni che restituiscono `undefined`. Dall'ambiente l'SDK legge ancora
 * solo variabili che non sono impostazioni del client: l'avviso sulla versione di Node, lo user agent
 * (AWS_EXECUTION_ENV) e il rilevamento delle chiamate ricorsive in Lambda, anche attraverso @aws/lambda-invoke-store.
 * Le opzioni di `requestHandler` danno i tempi massimi al gestore HTTP di Node che l'SDK crea da sé.
 */
export function createStorage(config: StorageConfig): { client: S3Client; bucket: string } {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    forcePathStyle: needsPathStyle(config.endpoint),
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    defaultsMode: 'legacy',
    // I tre tentativi predefiniti, scritti per esteso: senza, l'SDK leggerebbe AWS_MAX_ATTEMPTS alla prima richiesta.
    maxAttempts: 3,
    retryMode: 'standard',
    // FIPS e dual-stack spenti: accesi dall'ambiente, con un endpoint personalizzato ogni richiesta fallirebbe.
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
    disableS3ExpressSessionAuth: false,
    // Per l'SDK sarebbe undefined, trattato come true: conta solo per un bucket indicato con un ARN.
    useArnRegion: false,
    // Nessuna preferenza fra gli schemi di firma e nessun insieme di regioni SigV4a: si firma con SigV4.
    authSchemePreference: [],
    sigv4aSigningRegionSet: async () => undefined,
    // Nessun app id nello user agent.
    userAgentAppId: async () => undefined,
    // La correzione dell'orologio accesa: spenta (da AWS_DISABLE_CLOCK_SKEW_CORRECTION, letta alla prima firma), con un
    // orologio a più di 15 minuti da quello di S3 ogni richiesta fallirebbe con RequestTimeTooSkewed, senza nuovi
    // tentativi; accesa, l'SDK prende la data del server dal rifiuto e ritenta.
    disableClockSkewCorrection: false,
    requestHandler: {
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      requestTimeout: REQUEST_TIMEOUT_MS,
      throwOnRequestTimeout: true,
      socketTimeout: SOCKET_TIMEOUT_MS,
    },
  });
  return { client, bucket: config.bucket };
}
