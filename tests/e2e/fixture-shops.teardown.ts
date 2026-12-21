import { test } from '@playwright/test';
import { closeFixtureShops, deleteFixtureShops } from './support/fixture-shops';

// Progetto `fixture-shops-cleanup` di playwright.config.ts (02 NEG-T04, nota (7) del piano): alla fine
// dell'esecuzione cancella i negozi negozio-a e negozio-b creati dal progetto `fixture-shops`.

test.afterAll(async () => {
  await closeFixtureShops();
});

test('02§Instradamento: cancella i negozi negozio-a e negozio-b delle prove end-to-end', async () => {
  await deleteFixtureShops();
});
