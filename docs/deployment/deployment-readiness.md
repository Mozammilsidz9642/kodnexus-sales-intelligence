# Deployment Readiness

## Free-tier target

Deploy the static `apps/web` build to Cloudflare Pages and the Hono `apps/api` to a Render Free web service for internal development and testing. Run the separate Node.js `apps/worker` locally. Let Render sleep normally and keep automatic live email dispatch disabled. Pages charges static and Functions traffic according to their respective allowances. [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) · [Render Free limits](https://render.com/docs/free)

Use Supabase PostgreSQL for workspace data and job checkpoints, Supabase Auth for identity, and RLS for workspace isolation. Check the existing project's migration history before applying any pending SQL. Use two internal Auth test users to verify workspace isolation. Configure the Pages Site URL and both OTP-capable email templates before sending test invitations. [Database readiness and migration steps](database-migrations.md) · [Supabase pricing](https://supabase.com/pricing) · [Hosted Auth checklist](hosted-auth.md)

Use the [Plan 1 deployment smoke test](plan-1-smoke-test.md) for the final commit review and hosted verification, including OTP, role enforcement, revocation, Render wake-up, and the local scheduler.

## Cloudflare Pages setup

Connect the repository to a Pages project. Use the repository root so Pages discovers the root [Functions directory](../../functions/api/v1), and keep the build output under `apps/web`.

| Pages setting | Value |
| --- | --- |
| Production branch | `main` |
| Framework preset | None |
| Root directory | Repository root (leave blank) |
| Build command | `npm ci --include=dev --no-audit --no-fund && npm --workspace=@kodnexus/web run build` |
| Build output directory | `apps/web/dist` |
| Functions compatibility date | `2024-11-11` or later for uncached API subrequests |

In **Workers & Pages → your Pages project → Settings → Variables and Secrets**, set these variables in Production and in any Preview environment where you want live access. Save and redeploy after changing values. [Build settings](https://developers.cloudflare.com/pages/configuration/build-configuration/) · [Pages environment bindings](https://developers.cloudflare.com/pages/functions/bindings/#environment-variables) · [Cache compatibility flag](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#enable-cache-no-store-http-standard-api)

| Variable | Value |
| --- | --- |
| `NODE_VERSION` | `24.18.0` |
| `SKIP_DEPENDENCY_INSTALL` | `1` so the build command runs the lockfile install |
| `VITE_SUPABASE_URL` | Public project URL for the same Supabase project as the Render API |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Public Supabase publishable key. Use `VITE_SUPABASE_ANON_KEY` instead if using the legacy anon key |
| `RENDER_API_ORIGIN` | The Render web service HTTPS origin, for example `https://your-api.onrender.com`. Use the base origin without `/api/v1`, another path, query parameters, or credentials |

`RENDER_API_ORIGIN` is a Pages Function binding. Browser API requests stay on the Pages origin. The function forwards API methods, query strings, raw request bodies, bearer tokens, workspace headers, and webhook signature headers to the configured destination. API responses are uncached. Vite copies [`_routes.json`](../../apps/web/public/_routes.json) to the build output and Pages uses it to invoke functions only for `/api/v1` and `/api/v1/*`. [Pages routing](https://developers.cloudflare.com/pages/functions/routing/#create-a-_routesjson-file)

Use same-origin requests through Pages for browser access. The Render API leaves cross-origin browser CORS disabled. The proxy forwards only the headers needed by the API and keeps response metadata such as `WWW-Authenticate` and `Retry-After`. It drops upstream CORS, cookie, and CDN cache overrides. Render still verifies Supabase identity and workspace access and validates webhook signatures. [Proxy implementation](../../functions/api/v1/%5B%5Bpath%5D%5D.ts) · [API role checks](../../apps/api/src/middleware/role-context.ts)

## Render Free API

In Render, choose **New → Web Service**, connect this repository, and use the Free instance for development and testing. [Render web services](https://render.com/docs/web-services) · [Render Free limits](https://render.com/docs/free)

| Render setting | Value |
| --- | --- |
| Branch | `main` |
| Language or runtime | Node |
| Instance type | Free |
| Root directory | Repository root (leave blank) |
| Build command | `npm ci --include=dev --no-audit --no-fund && npm --workspace=@kodnexus/api run typecheck` |
| Start command | `npm --workspace=@kodnexus/api start` |
| Health Check Path | `/health` under Advanced |

The build includes dev dependencies because the API runs TypeScript with `tsx`. The start script binds to `0.0.0.0` and reads Render’s injected `PORT`, with `10000` as the fallback. Local `npm --workspace=@kodnexus/api run dev` uses `127.0.0.1:3001` for Vite. Built-in Render health checks use the process-only `/health` endpoint. Free services sleep after 15 minutes without inbound traffic and can take about a minute to wake on a normal request. Do not add pings or schedules to keep the service awake. [API listener](../../apps/api/src/server.ts) · [API health routes](../../apps/api/src/routes/health.ts) · [Render port binding](https://render.com/docs/web-services#port-binding) · [Render health checks](https://render.com/docs/health-checks)

In the Render service dashboard, open **Environment** and set:

| Variable | Value or purpose |
| --- | --- |
| `NODE_VERSION` | `24.18.0` |
| `SUPABASE_URL` | Supabase project URL for the test workspace |
| `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY` | Public client key from that project. Set one |
| `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY` | Privileged key from that project, needed for workspace creation and invite activation. Set one and keep it server-side |
| `RESEND_WEBHOOK_SECRET` | Optional signing secret for the native Resend inbound webhook during approved testing |
| `OUTREACH_WEBHOOK_SECRET` | Optional signing secret for the generic inbound relay webhook during approved testing |

Set Supabase Auth SMTP in the Supabase dashboard for OTP email delivery. The API does not require the worker’s Companies House, Gemini, Groq, Resend send key, or SMTP credentials. Keep those with the authorized local worker as applicable. Keep all privileged keys and webhook secrets out of Cloudflare Pages build variables and browser code.

After deploying Render, open `/health` once. Then set `RENDER_API_ORIGIN` in Pages to the Render HTTPS origin and verify `/api/v1/health` on the Pages domain. Its `supabaseConfigured` flag should be true when server credentials are present, and an unauthenticated request to `/api/v1/workspaces` should return 401. [Render Node version](https://render.com/docs/node-version) · [Team invitation setup](../../README.md#team-invitations-by-email)

## Secure environment placement

Treat every `VITE_*` value as public. The browser reads only the Supabase URL and public client key. Set one of the public key aliases because the legacy anon alias takes precedence if both are populated. A legacy JWT for the browser must have role `anon`. Supabase secret keys and legacy `service_role` keys bypass RLS and belong in a trusted server environment. [Vite environment variables](https://vite.dev/guide/env-and-mode.html) · [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)

| Where | Set or configure | Who can read it |
| --- | --- | --- |
| Cloudflare Pages build | `VITE_SUPABASE_URL` and one of `VITE_SUPABASE_PUBLISHABLE_KEY` or `VITE_SUPABASE_ANON_KEY`. Use public values from the same Supabase project as Render | Anyone who downloads the browser bundle |
| Cloudflare Pages Function | `RENDER_API_ORIGIN` set to the Render HTTPS base origin under **Settings → Variables and Secrets**. Configure each applicable Production or Preview environment separately | The proxy reads this binding at runtime. It is a URL, so it needs no embedded credentials |
| Render Free API | `SUPABASE_URL`, one public key (`SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY`), and one privileged key (`SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`). Add `RESEND_WEBHOOK_SECRET` or `OUTREACH_WEBHOOK_SECRET` only for approved inbound webhook testing | Render server process. Normal authenticated queries use the caller’s session with RLS |
| Local worker and scheduler | `SUPABASE_URL` and one privileged Supabase key. Add `COMPANIES_HOUSE_API_KEY` for discovery and `GEMINI_API_KEY` and/or `GROQ_API_KEY` for research and drafting. `GEMINI_RESEARCH_MODEL` and `GROQ_RESEARCH_MODEL` are optional. Pass the target workspace UUID with `--workspace` on live runs | Local worker process, through its environment or the ignored root `.env` loaded by live runs |
| Local manual delivery | `OUTREACH_EMAIL_PROVIDER`, `OUTREACH_FROM_EMAIL`, `OUTREACH_REPLY_TO_EMAIL`, and either `RESEND_API_KEY` or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS` for explicitly authorized testing | Local delivery worker. The scheduler only reconciles delivery status, and automatic live sending stays disabled |
| Supabase Free project dashboard | In Auth, enable email and confirmations, allow new signups for first-time invitees, set **Site URL** to the test Pages URL, and use the OTP **Magic Link** template. Configure custom SMTP host, port, username, password, and sender there if inviting outside the Supabase project team | Supabase Auth sends invitation codes. Its SMTP settings stay in Supabase |

Keep actual credentials out of the repository, static output, build logs, and browser bundles. Only the listed public values belong under `VITE_*`, including in local Vite mode-specific files. Use the tracked [`.env.example`](../../.env.example) as a reference and copy only the variables assigned to each environment in the table. The root `.env` and mode-specific env files stay Git-ignored. [Cloudflare bindings](https://developers.cloudflare.com/pages/functions/bindings/#environment-variables) · [Supabase SMTP](https://supabase.com/docs/guides/auth/auth-smtp) · [OTP template setup](../../README.md#team-invitations-by-email)

Launch the local scheduler in dry-run mode with `npm --workspace=@kodnexus/worker run run:scheduler -- --dry-run`. That path takes no workspace UUID and needs no credentials. For approved live work, use the [Plan 1 local worker runbook](local-workers.md). A workspace UUID scopes the run and does not grant access by itself.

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
