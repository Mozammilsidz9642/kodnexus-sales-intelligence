# Plan 1 local worker runbook

Run `apps/worker` on the operator's machine. The worker connects directly to the selected Supabase project over HTTPS. Render Free serves the API and can sleep normally. Cloudflare Pages serves the web app and proxies browser API requests. The scheduler does not call either host or send health pings.

## Prepare the test workspace

1. Use Node.js 24 and run `npm ci --include=dev --no-audit --no-fund` from the repository root. The worker scripts use `tsx`.
2. [Verify Supabase migrations `0001`–`0015`](database-migrations.md). Migration `0014` creates the scheduler RPCs and seeds schedule rows for existing and new workspaces.
3. Pick the intended test workspace and copy its `workspace.id` from the signed-in app's `GET /api/v1/workspaces` response. In **Overview → Worker status → Show schedules**, a Founder or Admin can review and disable tasks before the first live scheduler pass. New schedule rows are enabled by default. Only enable live providers after confirming their terms, data handling, and free quota for the account. [Provider verification gates](deployment-readiness.md#manual-gates-for-live-providers)

The worker loads the ignored root `.env` only for a live run. The workspace selector is the `--workspace` argument. Use the same Supabase project as Render and Pages. Keep the worker credentials in the local shell or ignored `.env`. For Supabase Auth, Pages needs only the public Supabase URL and publishable or anon key. [Environment placement](deployment-readiness.md#secure-environment-placement)

| Task | Local server-side settings |
| --- | --- |
| Any live worker | `SUPABASE_URL` and one of `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY` |
| UK Companies House discovery | `COMPANIES_HOUSE_API_KEY` |
| AI research and drafting | `GEMINI_API_KEY`, `GROQ_API_KEY`, or both. Optional model overrides are `GEMINI_RESEARCH_MODEL` and `GROQ_RESEARCH_MODEL`. Configure workspace quotas before running either task |
| Scheduled delivery reconciliation | The common Supabase settings. Email transport credentials are unnecessary |
| Explicit manual delivery test | `OUTREACH_EMAIL_PROVIDER`, `OUTREACH_FROM_EMAIL`, and a monitored `OUTREACH_REPLY_TO_EMAIL` if it differs from the sender. Add `RESEND_API_KEY` for Resend, or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS` for SMTP |

## Run from the repository root

Dry-run needs no credentials or workspace. Omitting `--live` also selects dry-run.

```sh
npm --workspace=@kodnexus/worker run run:scheduler -- --dry-run
```

The scheduler prints `{"mode":"dry-run","scheduler":true,"liveDispatch":false,"claimed":0}`.

After checking the workspace UUID and enabled tasks, replace `WORKSPACE_UUID` with the actual test workspace UUID. Run one due-work pass first. Use continuous mode only while the local operator wants jobs processed.

```sh
npm --workspace=@kodnexus/worker run run:scheduler -- --live --workspace WORKSPACE_UUID --once
npm --workspace=@kodnexus/worker run run:scheduler -- --live --workspace WORKSPACE_UUID
```

`--once` checks each task once and respects its next run and enabled flag. A live pass can write to the selected workspace and call the configured discovery and AI providers. Continuous mode repeats the database checks after a 30-second pause between passes. Default schedules are five minutes for discovery and research and ten minutes for drafting and delivery reconciliation. Press **Ctrl+C** to stop scheduling further work. In-flight work may finish. Keep the [GitHub Worker Batch workflow](../../.github/workflows/scheduled-batch.yml) manually dispatched and dry-run-only.

To process tasks individually:

```sh
npm --workspace=@kodnexus/worker run run:batch -- --dry-run
npm --workspace=@kodnexus/worker run run:research -- --dry-run
npm --workspace=@kodnexus/worker run run:draft -- --dry-run
npm --workspace=@kodnexus/worker run run:send -- --dry-run

npm --workspace=@kodnexus/worker run run:batch -- --live --workspace WORKSPACE_UUID
npm --workspace=@kodnexus/worker run run:research -- --live --workspace WORKSPACE_UUID --limit 1 --provider auto
npm --workspace=@kodnexus/worker run run:draft -- --live --workspace WORKSPACE_UUID --limit 1 --provider auto
```

The manual discovery command processes an eligible job already in the queue. Scheduled discovery can also seed one eligible UK Companies House job per campaign per UTC day. Research can claim eligible UK leads, and drafting processes queued draft requests. Research and drafting accept `auto`, `gemini`, or `groq`, with a limit of 1–10. In auto mode, the worker checks Gemini first and uses Groq when configured and permitted by quota and error handling. Discovery and the scheduler reject the `--limit` and `--provider` options. [Worker CLI](../../apps/worker/src/cli.ts)

## Delivery safeguards and operator checks

- Scheduled drafting still requires human Stage A approval. Generated drafts need a separate human Stage B approval before queueing. Scheduled delivery calls `reconcile_scheduled_delivery` to flag expired dispatch attempts for review. It has no send path. Keep live cold outreach disabled and leave delivery in dry-run for routine Plan 1 testing. [Scheduler implementation](../../apps/worker/src/live-scheduler.ts)
- An explicitly approved manual test can send actual email. Use a test workspace whose eligible queue contains only authorized test inboxes. Stage A and Stage B, sender identity, suppression, legal eligibility, the kill switch, and send limits still apply. The CLI targets a workspace queue, so `--limit 1` limits the batch and does not select its recipient. With the approved transport configured, the manual test syntax is:

  ```sh
  npm --workspace=@kodnexus/worker run run:send -- --live --workspace WORKSPACE_UUID --limit 1 --provider resend
  ```

  Substitute `smtp` only for an approved SMTP test. Review any ambiguous receipt or `accepted_review` entry before further manual action. [Manual delivery checklist](../../README.md#verify-outbound-delivery-and-inbound-suppression)
- Scheduled and manual invocations share a workspace/task lease. Disabling a schedule stops the scheduled task. Manual runs can still be requested and are subject to database guards. If a one-pass run reports `database_unavailable` or `unavailable`, check the project URL, server key, workspace UUID, and migration catalog before retrying. Check the recorded outcome and next due time in **Worker status**.
