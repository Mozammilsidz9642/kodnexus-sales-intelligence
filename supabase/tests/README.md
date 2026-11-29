# Supabase Tests

From the repository root, use Node.js 22 or newer and npm 10 or newer.

```sh
npm ci
npm run test:db
```

Each run starts a fresh in-memory PostgreSQL database with PGlite, installs a minimal Supabase Auth shim, and applies migrations `0001` through `0009` in order. The suite uses synthetic fixtures and runs locally without Docker, a Supabase project, or database credentials. The database is discarded when the suite finishes. [PGlite API reference](https://pglite.dev/docs/api)

The tests check authenticated read isolation across all 23 application tables, cross-workspace writes, workspace-scoped foreign keys, duplicate lead domains and dispatch keys, and the India exclusion, campaign status, and legal eligibility defaults. They also check service-only provisioning, rollback if Founder insertion fails, live mutation audits, discovery job validation, and draft approval invalidation and queue guards. Node's test runner reports each check and exits with a nonzero status on failure.
