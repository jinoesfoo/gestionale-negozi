// Le righe della console per i test che controllano il log (00 §4.2: nessun dato personale, token o password nei log).
// La console resta muta mentre si registra, e ogni chiamata dei suoi metodi si legge come la scrive Node, con
// util.format dei suoi argomenti: un Error passato da solo si legge come lo mostra util.inspect, con le sue proprietà
// (per esempio il codice SQLSTATE di un DbError) e la sua cause. Gli spy si ripristinano alla fine della chiamata, solo
// se sono ancora al loro posto: il finally tardivo di un test scaduto a richiesta aperta non tocca quelli del test
// successivo. I file che li usano attorno a una richiesta (in tests/integration/app/ session-hooks.test.ts,
// factor-change-email.test.ts, factor-enroll.test.ts e pwned-check.test.ts) li ripristinano anche in afterEach
// (vi.restoreAllMocks); con chiamate sincrone, come in tests/unit/server/auth/options.test.ts, basta il finally.
import { format } from 'node:util';
import { vi } from 'vitest';

export const CONSOLE_METHODS = ['error', 'warn', 'log', 'info', 'debug'] as const;
export type ConsoleMethod = (typeof CONSOLE_METHODS)[number];

export interface Logged {
  /** Le righe di ciascun metodo della console. */
  byMethod: Record<ConsoleMethod, string[]>;
  /** Le righe di console.error. */
  errors: string[];
  /** Tutte le righe, di ogni metodo. */
  all: string[];
}

/** Esegue `run` con la console muta e restituisce il suo risultato e le righe scritte nel frattempo. */
export async function captureConsole<T>(run: () => T | Promise<T>): Promise<{ result: T; logged: Logged }> {
  const spies = CONSOLE_METHODS.map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
  try {
    const result = await run();
    const lines = spies.map((spy) =>
      spy.mock.calls.map((args: unknown[]) => (args.length === 0 ? '' : format(args[0], ...args.slice(1)))),
    );
    const byMethod = Object.fromEntries(CONSOLE_METHODS.map((method, index) => [method, lines[index]!])) as Record<
      ConsoleMethod,
      string[]
    >;
    return { result, logged: { byMethod, errors: byMethod.error, all: lines.flat() } };
  } finally {
    // Dopo un test scaduto l'afterEach li ha già ripristinati, e il test successivo può averne messi di suoi.
    CONSOLE_METHODS.forEach((method, index) => {
      if (Object.is(console[method], spies[index])) spies[index]!.mockRestore();
    });
  }
}

/** La risposta della richiesta e le righe della console scritte nel frattempo. */
export async function withConsole(request: () => Promise<Response>): Promise<{ response: Response; logged: Logged }> {
  const { result, logged } = await captureConsole(request);
  return { response: result, logged };
}
