import { test } from '@playwright/test';
import { closeFixtureShops, createFixtureShops } from './support/fixture-shops';

// Progetto `fixture-shops` di playwright.config.ts (02 NEG-T04, nota (7) del piano): crea una volta per esecuzione i
// negozi negozio-a e negozio-b, prima delle prove che ne dipendono; li cancella il progetto `fixture-shops-cleanup`.

test.afterAll(async () => {
  await closeFixtureShops();
});

test('02§Instradamento: crea i negozi negozio-a e negozio-b delle prove end-to-end', async () => {
  await createFixtureShops();
});
