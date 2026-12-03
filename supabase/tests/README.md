# Supabase Tests

From the repository root, use Node.js 22 or newer and npm 10 or newer.

```sh
npm ci
npm run test:db
```

Each run starts a fresh in-memory PostgreSQL database with PGlite and installs a minimal Supabase Auth shim. It applies migrations `0001` through `0011`, loads synthetic legacy fixtures, then applies `0012` through `0015`. The fixture placement exercises the upgrade path before the stricter outreach guards. The suite runs locally without Docker, a Supabase project, or database credentials. The database is discarded when the suite finishes. [PGlite API reference](https://pglite.dev/docs/api)

The tests check authenticated read isolation, cross-workspace writes and foreign keys, duplicate lead domains and dispatch keys, and the India exclusion, campaign status, and legal eligibility defaults. They also cover onboarding, audits, approval invalidation, queue guards, delivery limits, suppression, scheduler recovery, and access revocation with an existing identity. Worker tests exercise claims, lease fencing, manual pauses, pacing, quota recovery, and idempotent imports. Node's test runner reports each check and exits with a nonzero status on failure.

The Auth shim supplies test roles and user identity for database assertions. Hosted OTP delivery and live grants still need the [Supabase Free readiness checks](../../docs/deployment/database-migrations.md).

For an independent two-session lock test, install `embedded-postgres` in a temporary directory and pass its module path to the test. It starts a disposable PostgreSQL cluster and verifies `SKIP LOCKED` while the winning transaction still holds the row.

```sh
npm install --prefix <temp-dir> embedded-postgres@17.12.0-beta.19
node supabase/tests/discovery-contention.test.mjs <temp-dir>/node_modules/embedded-postgres/dist/index.js
```
