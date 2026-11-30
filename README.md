# Kodnexus AI Sales Intelligence

Internal AI-assisted business development, automatic lead discovery, company research, contact enrichment, CRM, and personalized outreach platform for **Kodnexus**.

- **Prototype Reference:** Upgrade 2 is locked as the UI/UX and workflow reference.
- **Operating Model:** Internal-first, zero-budget target (not guaranteed), incremental phase-by-phase build (Phases 0–9).
- **Primary Core:** Automatic lead discovery remains mandatory; manual entry and CSV imports are secondary.

## Run workspace onboarding locally

Use the root `.env` and the names in [`.env.example`](.env.example). Apply migrations `0001`–`0009` in order for live onboarding and pipeline persistence. After `npm ci`, launch the API and web app in separate terminals.

```sh
npm --workspace=@kodnexus/api run dev
npm --workspace=@kodnexus/web run dev
```

Open the URL printed by Vite. Its development proxy forwards `/api/v1` to the local API. A deployed web app needs equivalent same-origin routing to the API. With no browser Supabase configuration the app opens in local preview. A configured app also offers **Continue in Local Preview** on the sign-in screen.

In the signed-in workspace, discovery uses the saved ICP, active offering, and enabled sources for an active campaign. Review Stage A in CRM before creating an outreach draft, then review Stage B against the saved draft before queuing it. These screens persist job and queue requests in Supabase. Message delivery requires a separate worker integration.

## Run the UK-only Companies House pilot

Apply migration [0010](supabase/migrations/0010_discovery_worker_leases.sql). Configure `SUPABASE_URL`, a server-only `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`, and a worker-only `COMPANIES_HOUSE_API_KEY`. In the signed-in workspace, enable the `companies_house` source with United Kingdom coverage, use an active Automatic or Hybrid campaign linked to an active offering and a UK ICP, then queue a job from Lead Discovery.

```sh
npm --workspace=@kodnexus/worker run run:batch
npm --workspace=@kodnexus/worker run run:batch -- --live --workspace <workspace-uuid>
```

The first command is a dry run. The live command handles at most one job per run in the named workspace, with up to three 25-result pages and an import cap of the campaign target or 75, whichever is lower. It reserves source quota before requests and paces workspaces that share a credential. A subsequent live run can recover expired leases and continue from the last committed page once backoff expires. Scheduled dispatch stays disabled.

For this pilot, industry, sub-industry, and keyword filters accept five-digit SIC codes or a supported sector name such as Software, IT Consulting, Accounting, or Engineering. Filters in separate groups must match a common SIC code. Unsupported filters fail the job so the worker does not silently widen the search. Registry-only imports appear as **Contact Pending** with **Unknown** legal eligibility. [Companies House search reference](https://developer-specs.company-information.service.gov.uk/companies-house-public-data-api/reference/search/advanced-company-search)

## Run the UK AI research pilot

Apply [migration 0011](supabase/migrations/0011_ai_research_worker.sql) after `0010`. The worker requires `SUPABASE_URL` and either `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY`. Set `GEMINI_API_KEY`, `GROQ_API_KEY`, or both as worker-only credentials. Review provider data handling and account quotas before enabling live runs. In **Research → Provider quotas**, configure a daily or monthly request or token cap for each provider you want to use. If both limits are empty, that quota row does not authorize requests.

```sh
npm --workspace=@kodnexus/worker run run:research
npm --workspace=@kodnexus/worker run run:research -- --live --workspace WORKSPACE_UUID --limit 5 --provider auto
```

Replace `WORKSPACE_UUID` with the actual workspace UUID. Use `--limit 3` for a smaller batch. The live command processes eligible queued jobs first, then automatically claims previously unresearched UK Companies House leads in an early pipeline stage with a linked ICP and active offering. **Queue research** requests a fresh run for a specific lead. **Refresh results** reloads saved data. A worker invocation processes the queue.

Auto uses Gemini first and Groq as fallback when configured and within quota. Explicit `--provider gemini` or `--provider groq` disables fallback. The defaults are `gemini-3.5-flash-lite` and `llama-3.3-70b-versatile`. `GEMINI_RESEARCH_MODEL` and `GROQ_RESEARCH_MODEL` override them. The worker reserves a conservative token budget before each call, including calls that fail, and resets configured windows in UTC. The emergency kill switch blocks claims, provider reservations, and result commits. [Gemini models](https://aistudio.google.com/docs/models) · [Groq JSON mode](https://console.groq.com/docs/structured-outputs)

Registry-only runs use existing Companies House fields and cap confidence at 55. The collector visits up to five public pages on a single DNS-pinned origin and skips redirects. The worker stores source excerpts and labels potential pain points and buying triggers as hypotheses for review. Research leaves legal eligibility and approvals untouched.
