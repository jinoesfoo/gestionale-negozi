// Schema Drizzle del database (tabelle di public), un file per tabella; drizzle-kit (drizzle.config.ts) genera le
// migrazioni da qui. RLS, policy, permessi e funzioni stanno nelle migrazioni scritte a mano (00 §6).
export * from './admin-enrollment-tokens';
export * from './audit-log';
export * from './auth';
export * from './email-suppressions';
export * from './exports';
export * from './invitations';
export * from './known-logins';
export * from './login-failures';
export * from './memberships';
export * from './modules';
export * from './ops';
export * from './platform-admins';
export * from './platform-config';
export * from './sdi-invoices';
export * from './shop-modules';
export * from './shop-secrets';
export * from './shops';
export * from './stripe-events';
export * from './subscriptions';
export * from './terms-acceptances';
export * from './two-factor-failures';
