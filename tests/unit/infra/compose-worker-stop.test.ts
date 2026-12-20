import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Il tempo di arresto del worker in infra/compose.yml (revisione di OPS-T04, 19/12/2026). All'arresto il worker ferma
// pg-boss aspettando i lavori in corso fino a 8 secondi (WORKER_STOP_TIMEOUT_MS di src/worker.ts), poi svuota le code
// di Sentry con close(2000), che aspetta fino a 2 secondi l'elaborazione degli eventi e poi fino a 2 secondi l'invio:
// circa 4 secondi al più (08 OPS-012, src/lib/sentry-worker.ts; seconda revisione, 20/12/2026). Il resto dell'arresto
// di pg-boss non ha un limite suo: i secondi in più bastano solo con un database che risponde. Con i 10 secondi
// predefiniti di Docker non resta margine: un evento di Sentry ancora in coda si perderebbe con il SIGKILL. Il servizio
// worker ha quindi un suo stop_grace_period, letto qui come testo (come in compose-file.test.ts), di almeno 15 secondi.

const COMPOSE = fileURLToPath(new URL('../../../infra/compose.yml', import.meta.url));

/** Le righe del servizio `worker`: da `  worker:` alla riga dopo che non è indentata di più. */
function workerServiceLines(): string[] {
  const lines = readFileSync(COMPOSE, 'utf8').split('\n');
  const start = lines.indexOf('  worker:');
  if (start < 0) return [];
  const end = lines.findIndex((line, index) => index > start && line.trim() !== '' && !line.startsWith('    '));
  return lines.slice(start + 1, end < 0 ? lines.length : end);
}

describe('infra/compose.yml, arresto del worker', () => {
  it('OPS-012: il servizio worker ha uno stop_grace_period di almeno 15 secondi (8 di pg-boss, fino a 4 di Sentry e margine)', () => {
    const lines = workerServiceLines();
    expect(lines.length).toBeGreaterThan(0);
    // Il valore in secondi, anche fra apici e con un commento in fondo (forme valide per Compose).
    const setting = lines
      .map((line) => /^ {4}stop_grace_period: (['"]?)(\d+)s\1(\s+#.*)?$/.exec(line))
      .find((match) => match !== null);
    expect(setting).toBeDefined();
    expect(Number(setting?.[2])).toBeGreaterThanOrEqual(15);
  });
});
