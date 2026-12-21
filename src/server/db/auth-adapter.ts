// L'adattatore di Better Auth sul database dell'app (03 §Better Auth; ACC-T01; 00 R-DATI-3: si importa solo da
// src/server/auth/auth.ts). Un'unica funzione, usata a runtime e da `auth generate` (src/server/auth/cli-config.ts):
// con camelCase: true i nomi fisici di tabelle e colonne sono quelli di Better Auth, singolari e in camelCase, come li
// cita il SQL scritto a mano. Senza `transaction: true` (decisione del piano di ACC-T01): i passi di un endpoint sono
// istruzioni separate. Il database si apre al primo uso (getDb).
// Errori senza valori (00 §4.2; 03, riga di ACC-T03, nota (l) della quinta revisione): il DrizzleQueryError di
// drizzle-orm mette nel messaggio i parametri della query (per esempio il token della sessione), e Better Auth lo scrive
// nel log così com'è. withoutDbValues sostituisce i metodi dell'adattatore sullo stesso oggetto, perché il controllo
// dello schema di Better Auth è legato all'oggetto (registerSchemaCheck, una WeakMap): ogni metodo che è una funzione,
// tranne createSchema, rilancia toDbError(error); transaction rilancia allo stesso modo e passa alla callback
// l'adattatore con i metodi sostituiti, senza sostituirli di nuovo su un oggetto che li ha già (senza transaction: true
// la callback riceve a ogni transazione proprio l'oggetto restituito). I duplicati si riconoscono ancora:
// isUniqueViolation di Better Auth legge il codice al primo livello, che DbError conserva.
import type { DBAdapter } from '@better-auth/core/db/adapter';
import type { BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { getDb } from './client';
import { toDbError } from './errors';

/** La factory dell'adattatore: Better Auth la chiama con le sue opzioni. */
type AdapterFactory = (options: BetterAuthOptions) => DBAdapter<BetterAuthOptions>;

type AnyFunction = (...args: unknown[]) => unknown;
type TransactionCallback = (trx: object) => unknown;

/** Gli adattatori che hanno già i metodi sostituiti. */
const withoutValues = new WeakSet<object>();

/** Il metodo che rilancia gli errori del database senza valori. */
function rethrowingDbErrors(adapter: object, method: AnyFunction): AnyFunction {
  return async (...args) => {
    try {
      return await Reflect.apply(method, adapter, args);
    } catch (error) {
      throw toDbError(error);
    }
  };
}

/** transaction che rilancia gli errori del database senza valori e passa alla callback l'adattatore già trattato. */
function rethrowingTransaction(adapter: object, transaction: AnyFunction): AnyFunction {
  return async (...args) => {
    const [callback, ...rest] = args as [TransactionCallback, ...unknown[]];
    const wrappedCallback = (trx: object) => callback(replaceMethods(trx));
    try {
      return await Reflect.apply(transaction, adapter, [wrappedCallback, ...rest]);
    } catch (error) {
      throw toDbError(error);
    }
  };
}

/** Sostituisce sullo stesso oggetto i metodi dell'adattatore, una volta sola, e restituisce l'oggetto. */
function replaceMethods<T extends object>(adapter: T): T {
  if (withoutValues.has(adapter)) return adapter;
  const target = adapter as Record<string, unknown>;
  for (const [key, value] of Object.entries(target)) {
    if (typeof value !== 'function' || key === 'createSchema') continue;
    const method = value as AnyFunction;
    target[key] = key === 'transaction' ? rethrowingTransaction(adapter, method) : rethrowingDbErrors(adapter, method);
  }
  withoutValues.add(adapter);
  return adapter;
}

/** La factory dell'adattatore che crea l'adattatore con `factory` e ne sostituisce i metodi sullo stesso oggetto. */
export function withoutDbValues(factory: AdapterFactory): AdapterFactory {
  return (options) => replaceMethods(factory(options));
}

export function createAuthAdapter() {
  return withoutDbValues(drizzleAdapter(getDb(), { provider: 'pg', camelCase: true }));
}
