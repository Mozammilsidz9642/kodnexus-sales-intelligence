# Deployment Readiness

## Free-tier target

Deploy the static `apps/web` build to Cloudflare Pages and the lightweight Hono `apps/api` to Cloudflare Workers. Keep discovery, research, and other long-running batches in the separate Node.js `apps/worker`. Verify the target account’s Pages build allowance and Workers request, CPU, and subrequest limits against a staging run. Zero spend is a target and depends on the account, actual traffic, and provider usage. [Pages limits](https://developers.cloudflare.com/pages/platform/limits/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

Use Supabase PostgreSQL for workspace data and job checkpoints, Supabase Auth for identity, and RLS for workspace isolation. Verify Auth email limits and delivery, storage and egress headroom, connection pooling, inactivity pauses, and a tested backup and restore procedure. Apply migrations `0001`–`0006` in order to staging and verify workspace isolation with two real Auth test users. Wire the API’s trusted actor resolver to verified identity and active workspace membership before exposing live workspace routes. [Supabase pricing](https://supabase.com/pricing) · [Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits) · [Project pausing](https://supabase.com/docs/guides/platform/free-project-pausing)

## Environment variables

The current web build, API tests, embedded database tests, and worker dry run require no live credentials. The names below describe the intended live integration settings. Provider credentials are required only for the corresponding approved adapter. The frontend currently reads no deployment variables. If direct browser Auth is wired later, expose only the Supabase project URL and a publishable client key in browser configuration. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys) · [Environment template](../../.env.example)

| Variable | Component | Role |
| --- | --- | --- |
| `APP_ENV` | API and worker | Identifies the runtime environment, such as development or staging. |
| `INDIA_EXCLUDED_BY_DEFAULT` | API and worker | Supplies the default discovery geography rule. Workspace and campaign configuration determine any authorized override. |
| `SUPABASE_URL` | API and worker | Identifies the target Supabase project for Auth and data access. |
| `SUPABASE_ANON_KEY` | API and future browser Auth | Low-privilege project key under the repository’s existing name. Use user sessions for authenticated, RLS-scoped operations. Confirm the supported key type when wiring the client. |
| `SUPABASE_SERVICE_ROLE_KEY` | Worker or trusted API operation | Privileged database credential only for operations that require it. It bypasses RLS, so privileged queries must enforce workspace scope explicitly. |
| `GEMINI_API_KEY`, `GROQ_API_KEY` | Worker | Credentials for approved AI providers. |
| `COMPANIES_HOUSE_API_KEY`, `HUNTER_API_KEY` | Worker | Credentials for approved company discovery and contact enrichment adapters. |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | Trusted outreach worker | Identify the OAuth app and renew access for the explicitly authorized mailbox. Keep the client secret and refresh token server-side. |

Use separate staging and production settings. Store credentials in server-side secret stores and keep them out of Pages build variables, frontend bundles, logs, and checkpoints. OpenStreetMap/Overpass has no environment-variable contract in the current repo. Verify the selected service and its access requirements before wiring an adapter.

## Manual gates for live providers

Keep each provider disabled until an operator records the account, verified limits and terms, staging result, and approval in the [feasibility register](../feasibility-register.md). Exercise quota exhaustion and recovery with fixtures or provider test facilities before processing live workspace data.

| Provider | Verify before enabling |
| --- | --- |
| Gemini | Confirm model availability, account-specific request and token quotas, reset windows, billing configuration, and how the selected tier handles prompts and outputs. Confirm which data is approved for processing and verify structured output and quota pauses in staging. [Rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) · [Pricing and data handling](https://ai.google.dev/gemini-api/docs/pricing) |
| Groq | Confirm model and organization quotas, data retention settings, and structured output validation. Exercise fallback with both available and exhausted quota and verify that it runs only when allowed. [Rate limits](https://console.groq.com/docs/rate-limits) · [Data controls](https://console.groq.com/docs/your-data) |
| Companies House | Verify credential access, allowed reuse and attribution, request limits, and backoff. Confirm that discovery selects this source only for United Kingdom coverage. [Developer guidelines](https://developer.company-information.service.gov.uk/developer-guidelines) |
| OpenStreetMap / Overpass | Check ODbL attribution and reuse obligations and the selected service’s access policy. Test bounding-box limits, pacing, caching, and backoff within the operator’s permitted workload. [Attribution guidance](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines) · [Overpass public service guidance](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html) |
| Gmail OAuth | Verify the authorized mailbox, consent configuration, minimum sending and reply scopes, any required verification, token renewal and revocation, API quotas, and mailbox sending limits. In a controlled test mailbox, verify reply and unsubscribe handling and exercise both approvals, legal eligibility, suppression, the send cap, kill switch, and dispatch deduplication before authorizing live sends. [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Gmail API quotas](https://developers.google.com/workspace/gmail/api/guides/quotas) · [Outreach controls](../security/security-blueprint.md) |

## Manual gate for cron dispatch

Keep the [Worker Batch workflow](../../.github/workflows/scheduled-batch.yml) manual and dry-run-only until the live adapters and credentials are approved and staging demonstrates atomic job claims, durable checkpoints, restart recovery, and quota pauses. Run an authorized manual staging batch with the production-like time and work bounds, verify overlapping invocations cannot claim the same work, and confirm that manual campaign pauses survive scheduled triggers. Record GitHub Actions compute minutes, runtime limits, expected schedule delays, acceptable-use review, and the operator’s approval before enabling cron. [Actions limits](https://docs.github.com/en/actions/reference/limits) · [Schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) · [GitHub product terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features) · [Worker portability](../architecture/worker-portability.md)
