# Worker Portability

`apps/worker` runs bounded batches on Node.js. The batch scheduler takes campaigns and a processor as inputs. The job engine and provider logic use injected storage and provider adapters. The lightweight API is designed for Cloudflare Workers and handles validation and workspace operations. The Node.js worker owns long-running discovery and research, with the host supplying process scheduling, configuration, and logging.

## GitHub Actions dry run

The [Worker Batch workflow](../../.github/workflows/scheduled-batch.yml) can be dispatched manually in `dry-run` mode. Its CLI runs an empty batch and prints a JSON summary without Supabase credentials, provider credentials, or live provider requests. Run the same check locally from the repository root after installing dependencies.

```sh
npm --workspace=@kodnexus/worker run run:batch -- --dry-run
```

Keep cron disabled until live credentials, Supabase persistence, and GitHub Actions compute minutes, runtime limits, and acceptable-use policy have been verified and recorded in the [feasibility register](../feasibility-register.md). The current CLI is a dry-run smoke check. Live execution requires a persistent store adapter and verified provider clients.

## Durable claims, checkpoints, and quota pauses

The [Phase 3 migration](../../supabase/migrations/0003_phase3_discovery_and_jobs.sql) defines `discovery_jobs` with workspace and campaign scope, `status`, `current_stage`, `progress_pct`, `checkpoint_json`, `config_snapshot_json`, and `is_paused_manually`. The current job engine supplies a transaction interface and an in-memory implementation. A live Supabase/PostgreSQL adapter must implement the transaction contract and persist lease and revision metadata.

- Claim work atomically within its workspace and campaign. Recheck that the campaign is active and that neither the campaign nor the job has been manually paused. Persist lease ownership and expiry so overlapping runners cannot both claim the same work.
- Commit the stage, progress, and checkpoint together while verifying lease ownership. Make writes idempotent so a restarted process can repeat work after the last committed checkpoint. Resume from the stored configuration snapshot and recover interrupted jobs only after their leases expire.
- When a provider reports `shouldPauseJob: true`, persist the current job as paused with its checkpoint intact and leave unstarted jobs available for a later batch. Resume quota-paused work when quota is available and the manual pause guard allows it. Use bounded backoff for transient failures and persist terminal failures once attempts are exhausted.

## Configuration and host migration

Use the server-side names in [`.env.example`](../../.env.example), including `APP_ENV`, `SUPABASE_URL`, and the API keys for providers verified for use. Supply `SUPABASE_SERVICE_ROLE_KEY` only if the live adapter requires it, and keep its operations workspace-scoped because the service role bypasses RLS. Inject credentials from the host's secret store and keep values out of logs and checkpoints. Use the same environment variable names on GitHub Actions and on the replacement host.

When backlog, job duration, or compute limits outgrow Actions batches, deploy the same Node.js worker and persistent adapters on a VPS or cloud worker. Stop dispatching from Actions and let any active runs finish or their leases expire. Start the replacement host against the same Supabase database and verify that it resumes persisted checkpoints, respects quota and manual pauses, and emits the same batch summary counters.
