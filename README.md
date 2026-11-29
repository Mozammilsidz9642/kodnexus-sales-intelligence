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
