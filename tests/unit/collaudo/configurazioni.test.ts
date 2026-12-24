// COL-T01 (09, introduzione): la configurazione del collaudo va in produzione, senza webServer, con tracce, video e
// screenshot spenti, una prova alla volta e senza le prove «@passo» nel giro intero; la configurazione normale esclude
// il collaudo; .env.collaudo e playwright/.auth/ restano fuori da git, e l'esempio nomina le tre variabili, vuote.
// Il file .env.collaudo vero non si legge: node:fs risponde che non c'è.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { platform } from '../../../src/config/platform';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const hidden = (path: unknown) => String(path).endsWith('.env.collaudo');
  return {
    ...actual,
    existsSync: (path: Parameters<typeof actual.existsSync>[0]) => (hidden(path) ? false : actual.existsSync(path)),
  };
});

// Vitest scrive BASE_URL='/' (la base di Vite) nell'ambiente: la configurazione la vede vuota, come nella gabbia.
vi.stubEnv('BASE_URL', '');

describe('COL-T01: playwright.config.collaudo.ts', () => {
  it('COL-T01: prove di tests/e2e/collaudo contro https://app.<dominio>, senza webServer, una alla volta, senza ripetizioni', async () => {
    const config = (await import('../../../playwright.config.collaudo')).default;
    expect(config.testDir).toBe('tests/e2e/collaudo');
    expect(config.use?.baseURL).toBe(`https://app.${platform.domain}`);
    expect(config.webServer).toBeUndefined();
    expect(config.workers).toBe(1);
    expect(config.fullyParallel).toBe(false);
    expect(config.retries).toBe(0);
    expect(config.forbidOnly).toBe(true);
  });

  it('COL-T01: tracce, video e screenshot spenti (salverebbero i cookie delle sessioni di produzione)', async () => {
    const config = (await import('../../../playwright.config.collaudo')).default;
    expect(config.use).toMatchObject({ trace: 'off', video: 'off', screenshot: 'off' });
    expect(config.projects, 'nessun progetto che cambi le opzioni').toBeUndefined();
  });

  it('COL-T01: senza -g il giro esclude le prove «@passo»', async () => {
    const config = (await import('../../../playwright.config.collaudo')).default;
    expect(config.grepInvert).toBeInstanceOf(RegExp);
    expect((config.grepInvert as RegExp).test('C08 @passo 1 BIL-014: …')).toBe(true);
    expect((config.grepInvert as RegExp).test('C01 ADM-003 ACC-020: …')).toBe(false);
  });
});

describe('COL-T01: le altre configurazioni', () => {
  it('COL-T01: playwright.config.ts esclude il collaudo, così pnpm test:e2e non tocca mai la produzione', () => {
    const source = readFileSync('playwright.config.ts', 'utf8');
    expect(source).toMatch(/testIgnore:\s*\[\s*'\*\*\/collaudo\/\*\*'\s*\]/);
  });

  it('COL-T01: .env.collaudo e playwright/.auth/ sono ignorati da git', () => {
    const ignored = readFileSync('.gitignore', 'utf8').split('\n');
    expect(ignored).toContain('.env*');
    expect(ignored).toContain('!.env*.example');
    expect(ignored).toContain('playwright/.auth/');
  });

  it('COL-T01: .env.collaudo.example nomina le tre variabili della casella di prova, vuote', () => {
    const lines = readFileSync('.env.collaudo.example', 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('#'));
    expect(lines).toEqual(['COLLAUDO_IMAP_HOST=', 'COLLAUDO_IMAP_USER=', 'COLLAUDO_IMAP_PASSWORD=']);
  });

  it('COL-T01: imapflow è una dipendenza di sviluppo con la versione esatta', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.imapflow).toBeUndefined();
    expect(pkg.devDependencies?.imapflow).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
