// Tabelle di Better Auth (03 §Better Auth e §Tabelle; ACC-T01), generate con `auth generate` dalla configurazione vera
// (src/server/auth/cli-config.ts, adattatore con camelCase: true): nomi fisici singolari e in camelCase, che il SQL
// scritto a mano cita tra virgolette (00 §6). Il generatore scrive le date come timestamp senza fuso orario: qui sono
// tutte timestamptz (withTimezone: true), come vuole 03 per i campi della sessione, così i confronti con now() nel SQL
// non dipendono dal fuso del processo. I campi aggiuntivi di session vengono dal plugin sessionPolicy. Queste tabelle
// non hanno shop_id né RLS; permessi nella migrazione scritta a mano (03 §Tabelle). Se si rigenera, si rifà la stessa
// correzione delle date.
// ACC-T03: user.twoFactorEnabled e le tabelle twoFactor e passkey dei plugin, più tre correzioni a mano: la colonna del
// progetto pending_since di twoFactor (timestamptz NOT NULL DEFAULT now(), sconosciuta a Better Auth, aggiornata dal
// trigger two_factor_pending_since della migrazione scritta a mano: i 15 minuti della pulizia delle righe non verificate
// si contano da lì, ACC-008), l'indice unico su passkey.credentialID (WebAuthn Level 3 §7.1: un credentialID già
// registrato va rifiutato; 03, nota (2) del piano di ACC-T03) e l'indice unico su twoFactor.userId (/two-factor/enable
// cerca la riga e la crea se manca, senza transazione: due richieste simultanee ne creerebbero due; 03, nota (u) della
// sesta revisione di ACC-T03), ciascuno al posto dell'indice semplice generato.
// ACC-T04b: user.recoveryPhone, il numero di telefono di recupero (03 r. 105; campo aggiuntivo di src/server/auth/options.ts
// con input: false e returned: false), scritto a mano qui invece di rilanciare `auth generate`, che toglierebbe le
// correzioni elencate sopra (nota (2) del piano di ACC-T04b).
import { relations } from 'drizzle-orm';
import { pgTable, text, bigint, timestamp, boolean, integer, index, uniqueIndex } from 'drizzle-orm/pg-core';

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('emailVerified').default(false).notNull(),
  image: text('image'),
  createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updatedAt', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
  twoFactorEnabled: boolean('twoFactorEnabled').default(false),
  recoveryPhone: text('recoveryPhone'),
});

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text('ipAddress'),
    userAgent: text('userAgent'),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    originHost: text('originHost').notNull(),
    rememberMe: boolean('rememberMe').notNull(),
    authenticatedAt: timestamp('authenticatedAt', { withTimezone: true }).notNull(),
    lastActivityAt: timestamp('lastActivityAt', { withTimezone: true }).defaultNow().notNull(),
    passkeyId: text('passkeyId'),
    fromInvite: boolean('fromInvite'),
    factorEnrollUntil: timestamp('factorEnrollUntil', { withTimezone: true }),
  },
  (table) => [index('session_userId_idx').on(table.userId)],
);

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('accountId').notNull(),
    providerId: text('providerId').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('accessToken'),
    refreshToken: text('refreshToken'),
    idToken: text('idToken'),
    accessTokenExpiresAt: timestamp('accessTokenExpiresAt', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index('account_userId_idx').on(table.userId)],
);

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updatedAt', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
);

export const twoFactor = pgTable(
  'twoFactor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backupCodes').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: boolean('verified').default(true),
    failedVerificationCount: integer('failedVerificationCount').default(0),
    lockedUntil: timestamp('lockedUntil', { withTimezone: true }),
    pendingSince: timestamp('pending_since', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('twoFactor_secret_idx').on(table.secret), uniqueIndex('twoFactor_userId_unique').on(table.userId)],
);

export const passkey = pgTable(
  'passkey',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    publicKey: text('publicKey').notNull(),
    userId: text('userId')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    credentialID: text('credentialID').notNull(),
    counter: integer('counter').notNull(),
    deviceType: text('deviceType').notNull(),
    backedUp: boolean('backedUp').notNull(),
    transports: text('transports'),
    createdAt: timestamp('createdAt', { withTimezone: true }),
    aaguid: text('aaguid'),
  },
  (table) => [
    index('passkey_userId_idx').on(table.userId),
    uniqueIndex('passkey_credentialID_unique').on(table.credentialID),
  ],
);

export const rateLimit = pgTable('rateLimit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('lastRequest', { mode: 'number' }).notNull(),
});

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  twoFactors: many(twoFactor),
  passkeys: many(passkey),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const twoFactorRelations = relations(twoFactor, ({ one }) => ({
  user: one(user, {
    fields: [twoFactor.userId],
    references: [user.id],
  }),
}));

export const passkeyRelations = relations(passkey, ({ one }) => ({
  user: one(user, {
    fields: [passkey.userId],
    references: [user.id],
  }),
}));
