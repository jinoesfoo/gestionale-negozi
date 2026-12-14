import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStorage, type StorageConfig, storageConfigFromEnv } from '@/server/storage/s3';

// Il client dell'archivio dei file (05 BIL-T09, note del piano: decisione 11 e «Controlli sul pacchetto installato»,
// e note della fase codice, «archivio»; 01 §Variabili d'ambiente per le cinque variabili S3_* e per il formato di
// S3_ENDPOINT, che ammette una «/» finale).
// - storageConfigFromEnv copia S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY nei campi
//   della configurazione e non legge nient'altro dell'ambiente che riceve (process.env del worker, CliEnv dei comandi);
//   se una delle cinque manca (tolta dall'ambiente, o undefined) o è vuota lancia l'Error «Manca <NOME>.», che nomina
//   la variabile senza valori.
// - createStorage costruisce un S3Client con endpoint, regione e credenziali della configurazione e i checksum
//   WHEN_REQUIRED in richiesta e in risposta, senza rete e senza prendere impostazioni dall'ambiente; restituisce anche
//   il bucket. Lo stile degli indirizzi: path (http://127.0.0.1:9000/app-dev/<chiave>) quando l'host dell'endpoint è
//   un indirizzo IP o localhost, come l'emulatore di compose.dev.yml e della CI (per un IP l'SDK lo sceglie da sé, per
//   localhost sceglierebbe app-dev.localhost); host (https://<bucket>.<endpoint>/<chiave>) per un nome, come Hetzner.
//   Un S3_ENDPOINT che non è un indirizzo dà l'Error «S3_ENDPOINT non è un indirizzo valido.», senza il valore (il
//   TypeError di URL lo riporterebbe nella proprietà input, con il code ERR_INVALID_URL) e senza causa: il valore non
//   c'è né nelle proprietà dell'errore né nel testo che ne scriverebbe un log (util.inspect, cause comprese).
// - Con WHEN_REQUIRED PutObject e GetObject non portano checksum, mentre DeleteObjects porta sempre il suo (CRC32):
//   per questo deleteAllVersions ripiega su DeleteObject se un fornitore rifiuta la richiesta (decisione 11).
// - Tempi massimi del gestore HTTP di Node che l'SDK crea dalle opzioni di requestHandler: connessione 10 s, cioè
//   risoluzione del nome e TCP (la stretta di mano TLS di un endpoint https, che viene dopo, la limita il tempo della
//   richiesta); richiesta 60 s, con un TimeoutError allo scadere (throwOnRequestTimeout: senza, allo scadere l'SDK
//   scriverebbe solo un avviso nel log; il tempo di inattività fermerebbe comunque un archivio che tace, dopo circa
//   63 s, ma non uno che manda le intestazioni a pezzi senza finirle, perché ogni byte lo rimette a zero); inattività
//   del collegamento 60 s (socketTimeout). Il tempo della richiesta il gestore lo toglie all'arrivo delle intestazioni
//   della risposta (@smithy/node-http-handler 4.14.2): per il corpo, come l'XML di ListObjectVersions, vale solo il
//   tempo di inattività. Il gestore carica la sua configurazione alla prima handle: la prova dei valori la chiama con
//   un segnale già interrotto, che la ferma prima della rete, e poi la legge con httpHandlerConfigs. Due prove usano
//   un archivio locale che manda le intestazioni e poi si ferma. Un controllo dell'SDK installato, con tempi di
//   300 ms: il corpo lo interrompe solo il tempo di inattività; sotto i 6 s il gestore lo arma subito, alla
//   connessione. Con valori da 6 s in su lo arma 3 s dopo l'inizio della richiesta (o alla connessione, se arriva
//   dopo), e l'arrivo delle intestazioni non lo annulla: l'altra prova lo controlla con il client di createStorage e i
//   suoi 60 s, leggendo il tempo di inattività del collegamento (socket.timeout) all'arrivo delle intestazioni, 2,5 s
//   dopo l'invio della richiesta e 3,5 s dopo le intestazioni (aspettare lo scadere, circa 63 s, sarebbe troppo per una
//   prova unitaria).
// - Tre tentativi scritti nel client (maxAttempts: 3): con AWS_MAX_ATTEMPTS=1 la richiesta dichiara «attempt=1; max=3»
//   (intestazione amz-sdk-request) e un errore transitorio (ECONNREFUSED, dato da un middleware dopo la firma) si tenta
//   tre volte, con le attese vere dell'SDK fra un tentativo e l'altro (al più 50 + 100 ms).
// - defaultsMode 'legacy' scritto nel client: con un AWS_DEFAULTS_MODE non valido la richiesta arriva lo stesso alla
//   firma e il defaultsMode del client resta legacy. Senza, il defaultsMode del client leggerebbe la variabile (e
//   ~/.aws/config) quando l'SDK lo chiede: con requestHandler dato come oggetto, alla prima richiesta, per il valore
//   predefinito di retryMode se il client non lo scrive; un valore non valido farebbe fallire ogni richiesta. Il
//   controllo della prova è un client senza defaultsMode, fermato prima della rete come le altre richieste.
// - Senza prendere dall'ambiente nemmeno le altre opzioni che l'SDK prenderebbe dalle variabili AWS_* (client-s3
//   3.1189.0, dist-es/runtimeConfig.js): con AWS_USE_FIPS_ENDPOINT, AWS_USE_DUALSTACK_ENDPOINT, AWS_RETRY_MODE,
//   AWS_S3_DISABLE_EXPRESS_SESSION_AUTH, AWS_S3_USE_ARN_REGION, AWS_AUTH_SCHEME_PREFERENCE,
//   AWS_SIGV4A_SIGNING_REGION_SET e AWS_SDK_UA_APP_ID a valori non predefiniti, il client resta sui valori scritti in
//   createStorage: FIPS e dual-stack spenti (accesi, con un endpoint personalizzato ogni richiesta fallirebbe), retry
//   standard, disableS3ExpressSessionAuth false, nessuna preferenza fra gli schemi di firma, nessun insieme di regioni
//   SigV4a, nessun app id nello user agent, tutti valori predefiniti dell'SDK; e useArnRegion false, che non lo è
//   (l'SDK lascia undefined, che le regole degli endpoint trattano come true), ma conta solo per un bucket indicato con
//   un ARN, non per un nome come i nostri. Le opzioni si leggono da client.config, chiamando i provider dell'SDK, senza
//   richieste.
// - Né la correzione dell'orologio, che l'SDK legge fuori da runtimeConfig.js (@aws-sdk/core 3.981.4,
//   clock-skew-defaults.js): con AWS_DISABLE_CLOCK_SKEW_CORRECTION=true il client resta a disableClockSkewCorrection
//   false, il valore predefinito. Con la correzione spenta, un orologio a più di 15 minuti da quello di S3 farebbe
//   rifiutare ogni richiesta (RequestTimeTooSkewed) senza nuovi tentativi; accesa, il client prende la data del server
//   dal rifiuto e ritenta firmando con quella. Il provider dell'SDK per questa opzione è uno per processo e tiene il
//   primo valore letto: la prova glielo fa rileggere (forceRefresh) e alla fine lo rimette sul valore dell'ambiente
//   senza la variabile.
// Le prove non vanno in rete, tranne le due sui tempi massimi durante la risposta, che usano un archivio locale su
// 127.0.0.1: nelle altre le richieste si fermano prima della rete, di norma con un middleware in coda al passo
// finalizeRequest, dopo la firma, che registra la richiesta HTTP e la ferma con un errore sentinella. Le S3_* e AWS_*
// di process.env valgono altro: l'SDK leggerebbe le AWS_* per regione, credenziali, endpoint e checksum non indicati
// nella configurazione (e IMDS è spento, così una configurazione senza credenziali fallisce subito), quindi una prova
// passa solo con i valori della configurazione. Le variabili AWS_* che una sola prova cambia (AWS_MAX_ATTEMPTS,
// AWS_DEFAULTS_MODE e quelle delle altre opzioni) si impostano nella prova, non in DECOY_ENV: lì farebbero fallire i
// controlli con i valori predefiniti dell'SDK.

/** Una chiave di un negozio (id uuidv7, come quelli di shops). */
const KEY = 'shops/019b2f4a-8c3d-7e1f-a2b3-c4d5e6f7a8b9/fiscale/2026/doc.txt';

const DEV: StorageConfig = {
  endpoint: 'http://127.0.0.1:9000',
  region: 'eu-central-1',
  bucket: 'app-dev',
  accessKeyId: 'chiave-sviluppo-prova',
  secretAccessKey: 'segreto-sviluppo-prova',
};

const PROVIDER: StorageConfig = {
  endpoint: 'https://fsn1.your-objectstorage.com',
  region: 'fsn1',
  bucket: 'foondaco-file-test',
  accessKeyId: 'chiave-fornitore-prova',
  secretAccessKey: 'segreto-fornitore-prova',
};

/** Valori dell'ambiente diversi da quelli delle configurazioni: non devono mai arrivare nelle richieste. */
const DECOY_ENV: Record<string, string> = {
  S3_ENDPOINT: 'http://10.255.0.1:1',
  S3_REGION: 'ap-south-1',
  S3_BUCKET: 'secchio-ambiente',
  S3_ACCESS_KEY_ID: 'chiave-s3-ambiente',
  S3_SECRET_ACCESS_KEY: 'segreto-s3-ambiente',
  AWS_ACCESS_KEY_ID: 'chiave-aws-ambiente',
  AWS_SECRET_ACCESS_KEY: 'segreto-aws-ambiente',
  AWS_REGION: 'us-west-2',
  AWS_ENDPOINT_URL: 'http://10.255.0.2:2',
  AWS_REQUEST_CHECKSUM_CALCULATION: 'WHEN_SUPPORTED',
  AWS_RESPONSE_CHECKSUM_VALIDATION: 'WHEN_SUPPORTED',
  AWS_EC2_METADATA_DISABLED: 'true',
};

/**
 * Valori non predefiniti delle variabili AWS_* da cui l'SDK prenderebbe le opzioni che la configurazione del client
 * non scrive (client-s3 3.1189.0, dist-es/runtimeConfig.js), per la prova «senza prendere impostazioni dall'ambiente».
 * AWS_DISABLE_CLOCK_SKEW_CORRECTION, che l'SDK legge fuori da runtimeConfig.js, ha una prova sua.
 */
const SDK_OPTIONS_ENV: Record<string, string> = {
  AWS_USE_FIPS_ENDPOINT: 'true',
  AWS_USE_DUALSTACK_ENDPOINT: 'true',
  AWS_RETRY_MODE: 'adaptive',
  AWS_S3_DISABLE_EXPRESS_SESSION_AUTH: 'true',
  AWS_S3_USE_ARN_REGION: 'true',
  AWS_AUTH_SCHEME_PREFERENCE: 'sigv4a',
  AWS_SIGV4A_SIGNING_REGION_SET: 'eu-west-1,us-east-1',
  AWS_SDK_UA_APP_ID: 'app-dall-ambiente',
};

/** Le cinque variabili dell'archivio, nell'ordine in cui le legge storageConfigFromEnv. */
const STORAGE_VARIABLES = [
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
] as const;

beforeEach(() => {
  for (const [name, value] of Object.entries(DECOY_ENV)) vi.stubEnv(name, value);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** La richiesta HTTP firmata, come la riceverebbe il gestore HTTP (HttpRequest di Smithy). */
interface SignedRequest {
  protocol: string;
  hostname: string;
  port?: number;
  path: string;
  headers: Record<string, string>;
}

const STOP = new Error('Richiesta fermata prima della rete (prova BIL-T09).');

/** La richiesta che `send` farebbe con il client, registrata dopo la firma e fermata prima della rete. */
async function requestOf(client: S3Client, send: (client: S3Client) => Promise<unknown>): Promise<SignedRequest> {
  let seen: SignedRequest | undefined;
  client.middlewareStack.add(
    () => (args) => {
      seen = args.request as SignedRequest;
      return Promise.reject(STOP);
    },
    { step: 'finalizeRequest', priority: 'low', name: 'bilT09StopBeforeNetwork' },
  );
  try {
    await expect(send(client)).rejects.toBe(STOP);
  } finally {
    client.destroy();
  }
  if (seen === undefined) throw new Error('Nessuna richiesta registrata.');
  return seen;
}

const putObject = (bucket: string) => (client: S3Client) =>
  client.send(new PutObjectCommand({ Bucket: bucket, Key: KEY, Body: 'contenuto di prova' }));
const getObject = (bucket: string) => (client: S3Client) =>
  client.send(new GetObjectCommand({ Bucket: bucket, Key: KEY }));
const deleteObjects = (bucket: string) => (client: S3Client) =>
  client.send(
    new DeleteObjectsCommand({
      Bucket: bucket,
      Delete: { Objects: [{ Key: KEY, VersionId: 'versione-1' }], Quiet: true },
    }),
  );

/** I nomi delle intestazioni di checksum (x-amz-checksum-<algoritmo>, x-amz-checksum-mode). */
const checksumHeaders = (request: SignedRequest) =>
  Object.keys(request.headers).filter((name) => name.toLowerCase().startsWith('x-amz-checksum-'));

const headerOf = (request: SignedRequest, name: string) =>
  Object.entries(request.headers).find(([key]) => key.toLowerCase() === name)?.[1];

/** Un client con i valori predefiniti dell'SDK per i checksum, per il controllo delle prove sui checksum. */
const sdkDefaultsClient = () =>
  new S3Client({
    endpoint: DEV.endpoint,
    region: DEV.region,
    credentials: { accessKeyId: DEV.accessKeyId, secretAccessKey: DEV.secretAccessKey },
  });

/** Un'opzione di client.config: un valore, o un provider dell'SDK (una funzione) che si chiama e si attende. */
const resolvedOption = async (option: unknown): Promise<unknown> =>
  typeof option === 'function' ? await (option as () => unknown)() : option;

/** Le opzioni del client che l'SDK prenderebbe dalle variabili di SDK_OPTIONS_ENV, risolte, senza richieste. */
const sdkEnvOptionsOf = async (client: S3Client) => ({
  useFipsEndpoint: await resolvedOption(client.config.useFipsEndpoint),
  useDualstackEndpoint: await resolvedOption(client.config.useDualstackEndpoint),
  retryMode: await resolvedOption(client.config.retryMode),
  disableS3ExpressSessionAuth: await resolvedOption(client.config.disableS3ExpressSessionAuth),
  useArnRegion: await resolvedOption(client.config.useArnRegion),
  authSchemePreference: await resolvedOption(client.config.authSchemePreference),
  sigv4aSigningRegionSet: await resolvedOption(client.config.sigv4aSigningRegionSet),
  userAgentAppId: await resolvedOption(client.config.userAgentAppId),
});

/**
 * disableClockSkewCorrection del client, riletta dall'ambiente. Se il client non la scrive, il provider è quello
 * predefinito dell'SDK, uno per processo (@aws-sdk/core 3.981.4, clock-skew-defaults.js), che tiene il primo valore
 * letto: un'altra prova del file, firmando una richiesta, l'ha già letto con l'ambiente di allora. forceRefresh glielo
 * fa rileggere, come la prima firma di un processo avviato con la variabile; un valore scritto nel client resta quello.
 */
const clockSkewOptionOf = (client: S3Client): Promise<boolean> =>
  (client.config.disableClockSkewCorrection as (options?: { forceRefresh?: boolean }) => Promise<boolean>)({
    forceRefresh: true,
  });

/** Lo scarto della prova sulla correzione dell'orologio: la data del server un'ora avanti, oltre i 15 minuti di S3. */
const SKEW_MS = 60 * 60 * 1000;

/** La data di firma di una richiesta (x-amz-date, AAAAMMGGTHHMMSSZ), in millisecondi. */
const signingTimeOf = (request: SignedRequest): number => {
  const signed = Date.parse(
    (headerOf(request, 'x-amz-date') ?? '').replace(
      /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
      '$1-$2-$3T$4:$5:$6Z',
    ),
  );
  if (Number.isNaN(signed)) throw new Error('Richiesta senza una data di firma.');
  return signed;
};

/**
 * Una GetObject il cui primo tentativo, dopo la firma, riceve il rifiuto di S3 per l'orologio spostato
 * (RequestTimeTooSkewed, 403, con l'intestazione Date del server SKEW_MS avanti); i tentativi dopo si fermano prima
 * della rete con l'errore sentinella. Restituisce l'esito della richiesta e la data di firma di ogni tentativo.
 */
async function skewedAttemptsOf(client: S3Client): Promise<{ outcome: unknown; signedAt: number[] }> {
  const signedAt: number[] = [];
  const skewed = Object.assign(
    new Error('The difference between the request time and the current time is too large.'),
    {
      name: 'RequestTimeTooSkewed',
      $metadata: { httpStatusCode: 403 },
      // La risposta come la vede la firma (HttpResponse di Smithy): lo stato e le intestazioni.
      $response: { statusCode: 403, headers: { date: new Date(Date.now() + SKEW_MS).toUTCString() } },
    },
  );
  client.middlewareStack.add(
    () => (args) => {
      signedAt.push(signingTimeOf(args.request as SignedRequest));
      return Promise.reject(signedAt.length === 1 ? skewed : STOP);
    },
    { step: 'finalizeRequest', priority: 'low', name: 'bilT09SkewedClock' },
  );
  let outcome: unknown;
  try {
    await getObject(DEV.bucket)(client);
  } catch (error) {
    outcome = error;
  }
  return { outcome, signedAt };
}

/**
 * Un archivio locale, su 127.0.0.1, che a ogni richiesta manda le intestazioni di una risposta 200 e l'inizio di un
 * corpo XML, poi si ferma senza chiudere. headersSent si risolve quando la prima risposta ha mandato quei byte.
 */
async function stallingStorage(): Promise<{ endpoint: string; headersSent: Promise<void>; close(): Promise<void> }> {
  let sent: () => void = () => undefined;
  const headersSent = new Promise<void>((resolve) => {
    sent = resolve;
  });
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/xml' });
    response.write('<?xml version="1.0" encoding="UTF-8"?>\n<ListVersionsResult>', () => sent());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    headersSent,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Un S3Client verso l'archivio locale, con un solo tentativo e le opzioni di requestHandler date. */
const stallingClient = (endpoint: string, requestHandler: S3ClientConfig['requestHandler']) =>
  new S3Client({
    endpoint,
    region: DEV.region,
    credentials: { accessKeyId: DEV.accessKeyId, secretAccessKey: DEV.secretAccessKey },
    forcePathStyle: true,
    maxAttempts: 1,
    requestHandler,
  });

/** Il collegamento di una risposta e il suo tempo di inattività (socket.timeout) all'arrivo delle intestazioni. */
interface ResponseHeaders {
  socket: Socket;
  timeoutAtHeaders: number | undefined;
}

/**
 * Una ListObjectVersions verso l'archivio locale che si ferma, interrotta dal segnale dato. Un middleware in coda al
 * passo deserialize, il più vicino al gestore HTTP, riceve la risposta appena il gestore la restituisce, cioè
 * all'arrivo delle intestazioni, prima che l'SDK ne legga il corpo: headersReceived dà il collegamento della risposta
 * e il suo tempo di inattività in quel momento, e fallisce se la richiesta finisce prima. outcome dice come è finita
 * la richiesta, senza mai rifiutare. Il middleware deve stare dopo throw200ExceptionsMiddleware, che di una risposta
 * 2xx raccoglie tutto il corpo, fino alla fine, prima di restituirla: più all'esterno, con il corpo fermo, non
 * riceverebbe mai la risposta.
 */
function stalledListing(
  client: S3Client,
  abortSignal: AbortSignal,
): { headersReceived: Promise<ResponseHeaders>; outcome: Promise<string> } {
  let received: (headers: ResponseHeaders) => void = () => undefined;
  let failed: (error: Error) => void = () => undefined;
  const headersReceived = new Promise<ResponseHeaders>((resolve, reject) => {
    received = resolve;
    failed = reject;
  });
  client.middlewareStack.add(
    (next) => async (args) => {
      const result = await next(args);
      const { socket } = (result.response as { body: IncomingMessage }).body;
      received({ socket, timeoutAtHeaders: socket.timeout });
      return result;
    },
    { step: 'deserialize', priority: 'low', name: 'bilT09ResponseHeaders' },
  );
  const outcome = client
    .send(new ListObjectVersionsCommand({ Bucket: DEV.bucket, Prefix: 'shops/' }), { abortSignal })
    .then(
      () => 'risolta',
      (error: unknown) => `rifiutata (${(error as Error).name})`,
    );
  // Dopo le intestazioni non cambia niente: una promessa già risolta resta com'è.
  void outcome.then((how) => failed(new Error(`Richiesta ${how} prima dell'arrivo delle intestazioni.`)));
  return { headersReceived, outcome };
}

describe('storageConfigFromEnv (BIL-013)', () => {
  it('BIL-013: copia le cinque variabili S3_* nei campi della configurazione dell’archivio', () => {
    expect(
      storageConfigFromEnv({
        S3_ENDPOINT: 'http://127.0.0.1:9000',
        S3_REGION: 'eu-central-1',
        S3_BUCKET: 'app-dev',
        S3_ACCESS_KEY_ID: 'chiave-sviluppo-prova',
        S3_SECRET_ACCESS_KEY: 'segreto-sviluppo-prova',
      }),
    ).toEqual(DEV);
  });

  it('BIL-013: dell’ambiente che riceve legge solo le cinque variabili S3_*, nessun’altra', () => {
    const env = {
      S3_ENDPOINT: PROVIDER.endpoint,
      S3_REGION: PROVIDER.region,
      S3_BUCKET: PROVIDER.bucket,
      S3_ACCESS_KEY_ID: PROVIDER.accessKeyId,
      S3_SECRET_ACCESS_KEY: PROVIDER.secretAccessKey,
      DATABASE_OWNER_URL: 'postgres://proprietario:password-prova@127.0.0.1:5432/app',
      STRIPE_SECRET_KEY: 'sk_test_' + 'VALORE-PROVA-BILT09',
      AWS_SECRET_ACCESS_KEY: 'segreto-aws-prova',
    };
    const read = new Set<string>();
    const watched = new Proxy(env, {
      get(target, name, receiver) {
        if (typeof name === 'string') read.add(name);
        return Reflect.get(target, name, receiver) as unknown;
      },
    });
    expect(storageConfigFromEnv(watched)).toEqual(PROVIDER);
    expect([...read].sort()).toEqual(
      ['S3_ACCESS_KEY_ID', 'S3_BUCKET', 'S3_ENDPOINT', 'S3_REGION', 'S3_SECRET_ACCESS_KEY'].sort(),
    );
  });

  it.each(
    STORAGE_VARIABLES.flatMap((name) => [
      { name, label: 'manca', present: false, value: undefined, message: `Manca ${name}.` },
      { name, label: 'vale undefined', present: true, value: undefined, message: `Manca ${name}.` },
      { name, label: 'è vuota', present: true, value: '', message: `Manca ${name}.` },
    ]),
  )(
    'BIL-013: se $name $label, storageConfigFromEnv lancia «$message», senza valori',
    ({ name, present, value, message }) => {
      // L'ambiente completo, con la variabile tolta (come in process.env), undefined (StorageEnv lo ammette) o vuota.
      const env: Record<string, string | undefined> = {
        S3_ENDPOINT: PROVIDER.endpoint,
        S3_REGION: PROVIDER.region,
        S3_BUCKET: PROVIDER.bucket,
        S3_ACCESS_KEY_ID: PROVIDER.accessKeyId,
        S3_SECRET_ACCESS_KEY: PROVIDER.secretAccessKey,
      };
      if (present) env[name] = value;
      else delete env[name];
      expect(Object.hasOwn(env, name)).toBe(present);
      let error: unknown;
      try {
        storageConfigFromEnv(env);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      const thrown = (error as Error).message;
      expect(thrown).toBe(message);
      // Nessun valore dell'ambiente nel messaggio.
      for (const configured of Object.values(PROVIDER)) expect(thrown).not.toContain(configured);
    },
  );
});

describe('createStorage (BIL-013)', () => {
  it.each([
    { endpoint: 'http://127.0.0.1:9000', hostname: '127.0.0.1' },
    { endpoint: 'http://127.0.0.1:9000/', hostname: '127.0.0.1' },
    { endpoint: 'http://localhost:9000', hostname: 'localhost' },
    { endpoint: 'http://localhost:9000/', hostname: 'localhost' },
  ])(
    'BIL-013: con l’endpoint $endpoint le richieste vanno a $hostname:9000 in stile path (/app-dev/<chiave>), qualunque sia S3_ENDPOINT dell’ambiente',
    async ({ endpoint, hostname }) => {
      const storage = createStorage({ ...DEV, endpoint });
      expect(storage.bucket).toBe('app-dev');
      const request = await requestOf(storage.client, putObject(storage.bucket));
      expect({
        protocol: request.protocol,
        hostname: request.hostname,
        port: request.port,
        path: request.path,
      }).toEqual({ protocol: 'http:', hostname, port: 9000, path: `/app-dev/${KEY}` });
    },
  );

  it.each(['https://fsn1.your-objectstorage.com', 'https://fsn1.your-objectstorage.com/'])(
    'BIL-013: con l’endpoint del fornitore %s le richieste usano lo stile host (foondaco-file-test.fsn1.your-objectstorage.com/<chiave>)',
    async (endpoint) => {
      const storage = createStorage({ ...PROVIDER, endpoint });
      expect(storage.bucket).toBe('foondaco-file-test');
      const request = await requestOf(storage.client, putObject(storage.bucket));
      expect({ protocol: request.protocol, hostname: request.hostname, path: request.path }).toEqual({
        protocol: 'https:',
        hostname: 'foondaco-file-test.fsn1.your-objectstorage.com',
        path: `/${KEY}`,
      });
      expect(request.path.startsWith('/foondaco-file-test')).toBe(false);
    },
  );

  it.each([
    { name: 'emulatore', config: DEV },
    { name: 'fornitore', config: PROVIDER },
  ])(
    'BIL-013: ($name) il client è un S3Client che firma con la chiave e la regione della configurazione, non con quelle dell’ambiente',
    async ({ config }) => {
      const storage = createStorage(config);
      expect(storage.client).toBeInstanceOf(S3Client);
      const request = await requestOf(storage.client, putObject(storage.bucket));
      const authorization = headerOf(request, 'authorization') ?? '';
      expect(authorization).toContain(`Credential=${config.accessKeyId}/`);
      expect(authorization).toContain(`/${config.region}/s3/aws4_request,`);
      expect(authorization).not.toContain('ambiente');
    },
  );

  it('BIL-013: requestChecksumCalculation WHEN_REQUIRED: PutObject senza intestazioni x-amz-checksum-*, DeleteObjects sempre con la sua (l’SDK la calcola anche con WHEN_REQUIRED)', async () => {
    const put = createStorage(DEV);
    const putRequest = await requestOf(put.client, putObject(put.bucket));
    expect(checksumHeaders(putRequest)).toEqual([]);
    expect(headerOf(putRequest, 'x-amz-trailer')).toBeUndefined();

    const remove = createStorage(DEV);
    expect(checksumHeaders(await requestOf(remove.client, deleteObjects(remove.bucket)))).not.toEqual([]);

    // Controllo della prova: con i valori predefiniti dell'SDK (WHEN_SUPPORTED, anche dall'ambiente) la stessa
    // PutObject porta il checksum, e la cattura lo vede.
    expect(checksumHeaders(await requestOf(sdkDefaultsClient(), putObject(DEV.bucket)))).not.toEqual([]);
  });

  it('BIL-013: responseChecksumValidation WHEN_REQUIRED: GetObject non chiede la verifica dei checksum (niente x-amz-checksum-mode)', async () => {
    const get = createStorage(DEV);
    expect(checksumHeaders(await requestOf(get.client, getObject(get.bucket)))).toEqual([]);

    // Controllo della prova: con i valori predefiniti dell'SDK la stessa GetObject chiede x-amz-checksum-mode.
    expect(checksumHeaders(await requestOf(sdkDefaultsClient(), getObject(DEV.bucket)))).toContain(
      'x-amz-checksum-mode',
    );
  });

  it('BIL-013: un S3_ENDPOINT che non è un indirizzo dà l’Error «S3_ENDPOINT non è un indirizzo valido.», senza il valore (né input e code del TypeError di URL, né il TypeError come causa)', () => {
    const endpoint = 'VALORE-PROVA-ENDPOINT senza protocollo';
    let error: unknown;
    try {
      // L'errore arriva prima di new S3Client: non c'è un client da chiudere.
      createStorage({ ...DEV, endpoint });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    const { name, message, input, code, cause } = error as Error & { input?: unknown; code?: unknown; cause?: unknown };
    // Nemmeno come causa: il TypeError di URL porterebbe il valore nella sua proprietà input.
    expect({ name, message, input, code, cause }).toEqual({
      name: 'Error',
      message: 'S3_ENDPOINT non è un indirizzo valido.',
      input: undefined,
      code: undefined,
      cause: undefined,
    });
    // Nemmeno nelle altre proprietà proprie dell'errore (stack compreso), né nel testo che ne scriverebbe un log
    // (util.inspect, che mostra anche le cause).
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('VALORE-PROVA-ENDPOINT');
    expect(inspect(error, { depth: null })).not.toContain('VALORE-PROVA-ENDPOINT');
  });

  it('BIL-013: il gestore HTTP del client ha i tempi massimi: connessione 10 s, richiesta 60 s con un errore allo scadere (throwOnRequestTimeout), inattività del collegamento 60 s (socketTimeout), che vale anche mentre arriva il corpo della risposta', async () => {
    const storage = createStorage(DEV);
    // Il gestore HTTP di Node che l'SDK crea dalle opzioni di requestHandler (NodeHttpHandler di Smithy).
    const handler = storage.client.config.requestHandler as unknown as {
      handle(request: object, options: { abortSignal: AbortSignal }): Promise<unknown>;
      httpHandlerConfigs(): Record<string, unknown>;
    };
    try {
      // handle carica la configurazione e, con il segnale già interrotto, si ferma prima della rete (con https: non
      // crea nemmeno l'agente http).
      await expect(
        handler.handle(
          { protocol: 'https:', hostname: '127.0.0.1', port: 9000, method: 'GET', path: '/', headers: {} },
          { abortSignal: AbortSignal.abort() },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(handler.httpHandlerConfigs()).toMatchObject({
        connectionTimeout: 10_000,
        requestTimeout: 60_000,
        throwOnRequestTimeout: true,
        // Il tempo della richiesta il gestore lo toglie all'arrivo delle intestazioni: per il corpo vale solo questo.
        socketTimeout: 60_000,
      });
    } finally {
      storage.client.destroy();
    }
  });

  it('BIL-013: con l’SDK installato una risposta che manda le intestazioni e poi si ferma la interrompe solo il tempo di inattività (socketTimeout), non quello della richiesta (requestTimeout), che il gestore toglie all’arrivo delle intestazioni', async () => {
    const storage = await stallingStorage();
    // I tempi di createStorage ridotti a 300 ms, con un solo tentativo: solo quello della richiesta, oppure anche
    // quello di inattività. Sotto i 6 s il gestore arma il tempo di inattività subito, alla connessione: il ramo che lo
    // rimanda di 3 s, quello dei 60 s di createStorage, lo controlla la prova che segue.
    const requestOnly = stallingClient(storage.endpoint, { requestTimeout: 300, throwOnRequestTimeout: true });
    const withSocketTimeout = stallingClient(storage.endpoint, {
      requestTimeout: 300,
      throwOnRequestTimeout: true,
      socketTimeout: 300,
    });
    const listVersions = (client: S3Client) =>
      client.send(new ListObjectVersionsCommand({ Bucket: DEV.bucket, Prefix: 'shops/' }));
    try {
      // Solo il tempo della richiesta: le intestazioni arrivano, poi la lettura del corpo (l'XML che l'SDK legge
      // prima di restituire l'elenco) resta appesa ben oltre i 300 ms.
      const outcome = listVersions(requestOnly).then(
        () => 'risolta',
        (error: unknown) => `rifiutata (${(error as Error).name})`,
      );
      expect(await Promise.race([storage.headersSent.then(() => 'intestazioni mandate'), outcome])).toBe(
        'intestazioni mandate',
      );
      expect(await Promise.race([outcome, sleep(1_500, 'appesa')])).toBe('appesa');

      // Con il tempo di inattività la stessa lettura finisce con il suo TimeoutError.
      await expect(listVersions(withSocketTimeout)).rejects.toMatchObject({
        name: 'TimeoutError',
        message: expect.stringContaining('of inactivity'),
      });
    } finally {
      requestOnly.destroy();
      withSocketTimeout.destroy();
      await storage.close();
    }
  }, 15_000);

  it('BIL-013: con i 60 s di createStorage il gestore arma il tempo di inattività del collegamento 3 s dopo l’inizio della richiesta, anche se le intestazioni della risposta sono già arrivate, e lo tiene mentre il corpo è fermo (senza socketTimeout il collegamento resta senza)', async () => {
    const storage = await stallingStorage();
    const { client } = createStorage({ ...DEV, endpoint: storage.endpoint });
    // Controllo della prova: un client con gli altri due tempi di createStorage, senza socketTimeout.
    const withoutSocketTimeout = stallingClient(storage.endpoint, {
      connectionTimeout: 10_000,
      requestTimeout: 60_000,
      throwOnRequestTimeout: true,
    });
    // Le attese della prova stanno una prima e una dopo quella del gestore, che comincia con la richiesta. Node
    // esegue le attese scadute a gruppi della stessa durata, prima il gruppo la cui prima attesa scade prima, e fra
    // un'attesa e l'altra il codice che aspettava la precedente. Le sole attese di 3 s sono quelle dei gestori, che
    // cominciano con le richieste: questa, di 2,5 s, comincia prima della richiesta e scade prima; quella di 3,5 s,
    // all'arrivo delle intestazioni, comincia dopo e scade dopo. L'ordine regge anche con il ciclo degli eventi
    // bloccato.
    const beforeDeferral = sleep(2_500);
    // Il segnale ferma le due richieste alla fine: con il segnale interrotto l'SDK non ritenta (i tre tentativi di
    // createStorage tornerebbero sull'archivio che si ferma).
    const controller = new AbortController();
    const listing = stalledListing(client, controller.signal);
    const control = stalledListing(withoutSocketTimeout, controller.signal);
    try {
      const [headers, controlHeaders] = await Promise.all([listing.headersReceived, control.headersReceived]);
      // Questa comincia all'arrivo delle intestazioni, dopo quella del gestore, ed è più lunga: scade dopo.
      const afterDeferral = sleep(3_500);
      // All'arrivo delle intestazioni, quando il gestore toglie il tempo della richiesta, quello di inattività non è
      // ancora armato: con 60 s il gestore lo rimanda di 3 s dall'inizio della richiesta.
      expect(headers.timeoutAtHeaders).toBeUndefined();
      // 2,5 s dopo l'invio della richiesta, non ancora.
      await beforeDeferral;
      expect(headers.socket.timeout).toBeUndefined();
      // 3,5 s dopo le intestazioni il tempo di inattività è armato sul collegamento, con il corpo ancora fermo e la
      // richiesta in corso: allo scadere, circa 63 s dall'inizio, la lettura fallirebbe.
      await afterDeferral;
      expect({ timeout: headers.socket.timeout, destroyed: headers.socket.destroyed }).toEqual({
        timeout: 60_000,
        destroyed: false,
      });
      expect(await Promise.race([listing.outcome, sleep(0, 'in corso')])).toBe('in corso');
      // Controllo: senza socketTimeout niente arma il tempo di inattività del collegamento.
      expect([controlHeaders.timeoutAtHeaders, controlHeaders.socket.timeout]).toEqual([undefined, undefined]);
    } finally {
      controller.abort();
      await Promise.all([listing.outcome, control.outcome]);
      client.destroy();
      withoutSocketTimeout.destroy();
      await storage.close();
    }
  }, 15_000);

  it('BIL-013: tre tentativi scritti nel client, non AWS_MAX_ATTEMPTS: con AWS_MAX_ATTEMPTS=1 la richiesta dichiara «attempt=1; max=3» e un errore transitorio (ECONNREFUSED) si tenta tre volte', async () => {
    vi.stubEnv('AWS_MAX_ATTEMPTS', '1');
    const declared = createStorage(DEV);
    expect(headerOf(await requestOf(declared.client, getObject(declared.bucket)), 'amz-sdk-request')).toBe(
      'attempt=1; max=3',
    );

    // Controllo della prova: con i valori predefiniti dell'SDK la stessa richiesta prende il massimo dall'ambiente.
    expect(headerOf(await requestOf(sdkDefaultsClient(), getObject(DEV.bucket)), 'amz-sdk-request')).toBe(
      'attempt=1; max=1',
    );

    // Un archivio che rifiuta la connessione: ogni tentativo, dopo la firma, fallisce con ECONNREFUSED, un errore
    // transitorio per l'SDK, che aspetta davvero fra un tentativo e l'altro (al più 50 + 100 ms).
    const refusing = createStorage(DEV);
    let attempts = 0;
    const refused = Object.assign(new Error('Connessione rifiutata (prova BIL-T09).'), { code: 'ECONNREFUSED' });
    refusing.client.middlewareStack.add(
      () => () => {
        attempts += 1;
        return Promise.reject(refused);
      },
      { step: 'finalizeRequest', priority: 'low', name: 'bilT09RefusedConnection' },
    );
    try {
      await expect(getObject(refusing.bucket)(refusing.client)).rejects.toBe(refused);
    } finally {
      refusing.client.destroy();
    }
    expect(attempts).toBe(3);
  });

  it('BIL-013: defaultsMode legacy scritto nel client, non AWS_DEFAULTS_MODE: con un valore non valido nell’ambiente il defaultsMode del client resta legacy e la richiesta arriva lo stesso alla firma', async () => {
    vi.stubEnv('AWS_DEFAULTS_MODE', 'modo-non-valido');
    // Senza AWS_RETRY_MODE e senza file di AWS (i due file non esistono), un client che non scrive retryMode chiede il
    // defaultsMode alla prima richiesta, per il valore predefinito di retryMode: un retry_mode nell'ambiente o in
    // ~/.aws/config lo salterebbe (anche nel controllo qui sotto).
    vi.stubEnv('AWS_RETRY_MODE', undefined);
    vi.stubEnv('AWS_CONFIG_FILE', join(tmpdir(), 'bilt09-config-aws-assente'));
    vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', join(tmpdir(), 'bilt09-credenziali-aws-assenti'));
    const storage = createStorage(DEV);
    const request = await requestOf(storage.client, getObject(storage.bucket));
    expect(request.path).toBe(`/app-dev/${KEY}`);
    // Il defaultsMode del client, chiesto direttamente: vale anche quando nessun'altra opzione del client lo chiede
    // (la richiesta qui sopra lo chiede solo finché il client non scrive retryMode).
    await expect(resolvedOption(storage.client.config.defaultsMode)).resolves.toBe('legacy');

    // Controllo della prova: un client senza defaultsMode, con requestHandler dato come oggetto come in createStorage
    // (così il gestore HTTP non chiede il defaultsMode già alla creazione), legge la variabile quando gli si chiede il
    // defaultsMode e alla prima richiesta, e fallisce. Se non fallisse, la richiesta si fermerebbe prima della rete.
    const withoutDefaultsMode = new S3Client({
      endpoint: DEV.endpoint,
      region: DEV.region,
      credentials: { accessKeyId: DEV.accessKeyId, secretAccessKey: DEV.secretAccessKey },
      requestHandler: { connectionTimeout: 10_000 },
    });
    withoutDefaultsMode.middlewareStack.add(() => () => Promise.reject(STOP), {
      step: 'finalizeRequest',
      priority: 'low',
      name: 'bilT09StopBeforeNetwork',
    });
    try {
      await expect(resolvedOption(withoutDefaultsMode.config.defaultsMode)).rejects.toThrow('defaultsMode');
      await expect(getObject(DEV.bucket)(withoutDefaultsMode)).rejects.toThrow('defaultsMode');
    } finally {
      withoutDefaultsMode.destroy();
    }
  });

  it('BIL-013: createStorage senza prendere impostazioni dall’ambiente (05 BIL-T09, «archivio»): con AWS_USE_FIPS_ENDPOINT, AWS_USE_DUALSTACK_ENDPOINT, AWS_RETRY_MODE, AWS_S3_DISABLE_EXPRESS_SESSION_AUTH, AWS_S3_USE_ARN_REGION, AWS_AUTH_SCHEME_PREFERENCE, AWS_SIGV4A_SIGNING_REGION_SET e AWS_SDK_UA_APP_ID il client resta sui valori scritti in createStorage', async () => {
    for (const [name, value] of Object.entries(SDK_OPTIONS_ENV)) vi.stubEnv(name, value);
    const storage = createStorage(DEV);
    try {
      expect(await sdkEnvOptionsOf(storage.client)).toEqual({
        useFipsEndpoint: false,
        useDualstackEndpoint: false,
        retryMode: 'standard',
        disableS3ExpressSessionAuth: false,
        useArnRegion: false,
        authSchemePreference: [],
        sigv4aSigningRegionSet: undefined,
        userAgentAppId: undefined,
      });
    } finally {
      storage.client.destroy();
    }

    // Controllo della prova: un client con i valori predefiniti dell'SDK prende dall'ambiente tutte e otto le opzioni.
    const defaults = sdkDefaultsClient();
    try {
      expect(await sdkEnvOptionsOf(defaults)).toEqual({
        useFipsEndpoint: true,
        useDualstackEndpoint: true,
        retryMode: 'adaptive',
        disableS3ExpressSessionAuth: true,
        useArnRegion: true,
        authSchemePreference: ['sigv4a'],
        sigv4aSigningRegionSet: ['eu-west-1', 'us-east-1'],
        userAgentAppId: 'app-dall-ambiente',
      });
    } finally {
      defaults.destroy();
    }
  });

  it('BIL-013: correzione dell’orologio scritta nel client, non AWS_DISABLE_CLOCK_SKEW_CORRECTION (che l’SDK legge fuori da runtimeConfig.js): con la variabile a true il client resta a false e, dopo il rifiuto di S3 per l’orologio spostato di un’ora, ritenta firmando con la data del server', async () => {
    vi.stubEnv('AWS_DISABLE_CLOCK_SKEW_CORRECTION', 'true');
    const storage = createStorage(DEV);
    const defaults = sdkDefaultsClient();
    try {
      expect(await clockSkewOptionOf(storage.client)).toBe(false);
      // Il rifiuto corregge l'orologio del client e si ritenta: il secondo tentativo, firmato con la data del server
      // (un'ora dopo il primo, a meno di un minuto), arriva all'errore sentinella.
      const corrected = await skewedAttemptsOf(storage.client);
      expect(corrected.outcome).toBe(STOP);
      expect(corrected.signedAt).toHaveLength(2);
      const [first = Number.NaN, second = Number.NaN] = corrected.signedAt;
      expect(Math.abs(second - first - SKEW_MS)).toBeLessThan(60_000);

      // Controllo della prova: un client con i valori predefiniti dell'SDK prende la variabile, non corregge l'orologio
      // e non ritenta: il rifiuto arriva al chiamante dopo un solo tentativo.
      expect(await clockSkewOptionOf(defaults)).toBe(true);
      const uncorrected = await skewedAttemptsOf(defaults);
      expect(uncorrected.outcome).toMatchObject({ name: 'RequestTimeTooSkewed' });
      expect(uncorrected.signedAt).toHaveLength(1);
    } finally {
      storage.client.destroy();
      // Il provider condiviso torna al valore dell'ambiente senza la variabile: le prove che seguono firmano con la
      // correzione dell'orologio, come prima di questa.
      vi.stubEnv('AWS_DISABLE_CLOCK_SKEW_CORRECTION', undefined);
      await clockSkewOptionOf(defaults);
      defaults.destroy();
    }
  });
});
