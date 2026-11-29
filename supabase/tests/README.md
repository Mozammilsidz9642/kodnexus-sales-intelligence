# Supabase Tests

From the repository root, use Node.js 22 or newer and npm 10 or newer.

```sh
npm ci
npm run test:db
```

Each run starts a fresh in-memory PostgreSQL database with PGlite, installs a minimal Supabase Auth shim, and applies migrations `0001` through `0010` in order. The suite uses synthetic fixtures and runs locally without Docker, a Supabase project, or database credentials. The database is discarded when the suite finishes. [PGlite API reference](https://pglite.dev/docs/api)

The tests check authenticated read isolation, cross-workspace writes and foreign keys, duplicate lead domains and dispatch keys, and the India exclusion, campaign status, and legal eligibility defaults. They also check provisioning, live mutation audits, discovery validation, draft approval invalidation, and queue guards. Worker coverage includes exclusive claims, expired-lease recovery and stale-token fencing, manual pauses, shared credential pacing, retry exhaustion, provenance isolation, and idempotent imports. Node's test runner reports each check and exits with a nonzero status on failure.

For an independent two-session lock test, install `embedded-postgres` in a temporary directory and pass its module path to the test. It starts a disposable PostgreSQL cluster and verifies `SKIP LOCKED` while the winning transaction still holds the row.

```sh
npm install --prefix <temp-dir> embedded-postgres@17.12.0-beta.19
node supabase/tests/discovery-contention.test.mjs <temp-dir>/node_modules/embedded-postgres/dist/index.js
```
