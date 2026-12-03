# Kodnexus AI Sales Intelligence

## Workflow automation v2

1. In **Company & Campaigns**, save the business profile, offering and ICP. Set the minimum qualification score and discovery target, link the records to a campaign, and activate it.
2. Start the local scheduler after applying migration `0016`. It runs discovery, research and drafting within the existing schedules and quotas. **Overview → Worker status** reports a recent heartbeat and its timestamp. An offline scheduler leaves jobs in Supabase.
3. From **Overview → Action Center**, open **Lead Review**. Review research, source links and contact evidence. A Founder or Admin gives Stage A approval and records recipient clearance. Configure `OUTREACH_FROM_EMAIL` on the API to queue the first AI draft when both decisions are present.
4. In **Email Review**, check the exact recipient, sender, content and source evidence. Save any changes, then use **Approve Stage B & Queue**. The queue holds an approved dispatch request. Scheduled delivery only reconciles prior attempts.

```sh
npm run start:worker -- --dry-run
npm run start:worker -- --live --workspace WORKSPACE_UUID
```

The Companies House pilot covers the UK and retains India exclusion. The researcher checks supplied website URLs and can find candidates for leads without a known site. It verifies a site's identity using a published company number or the registered legal name plus corroborating office or director evidence. After identity checks, the worker records published business mailboxes and named professional contacts with page-level provenance. Registry-only leads remain **Contact Pending** when no usable contact is available. A published address does not confirm mailbox ownership or establish lawful basis. The worker records evidence and a manager records the legal decision. [ICO B2B marketing guidance](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/)

Apply migrations through `0020_pipeline_orchestration_polish.sql` to the approved test database before running the updated API and worker. To enable search, set `TAVILY_API_KEY` in the local worker environment using the Tavily Researcher plan with paid overages disabled. The database reserves at most 900 basic searches per UTC month across workspaces. With no key, the worker can test bounded HTTPS domain candidates. A domain is saved only after public HTML confirms the registered company identity. Keep live delivery disabled during smoke tests. [Local worker runbook](docs/deployment/local-workers.md) · [Tavily credits](https://docs.tavily.com/documentation/api-credits)

Research records domain mail capability as `available`, `unavailable`, or `unverified`. The MX check leaves individual mailbox confirmation and recipient review to their existing processes. AI providers receive selected registry fields, allowlisted business signals from verified pages, and contact-availability flags. The worker validates each citation against that exact input and saves missing-evidence notes with the research.

New Companies House records make the idle research schedule due. Stage A and recipient clearance can queue a draft, and the new draft job makes the idle drafting schedule due. Disabled schedules and active backoffs still apply. Research that lacks usable evidence closes into a review queue and the worker continues with the next lead.

Internal AI-assisted business development, automatic lead discovery, company research, contact enrichment, CRM, and personalized outreach platform for **Kodnexus**.

- **Prototype Reference:** Upgrade 2 is locked as the UI/UX and workflow reference.
- **Operating Model:** Internal-first, zero-budget target (not guaranteed), incremental phase-by-phase build (Phases 0–9).
- **Primary Core:** Automatic lead discovery remains mandatory; manual entry and CSV imports are secondary.

## Run workspace onboarding locally

Use the root `.env` and the names in [`.env.example`](.env.example). For a live Supabase backend, follow the [database setup guide](docs/deployment/database-migrations.md) to verify migrations `0001`–`0015`. After `npm ci`, launch the API and web app in separate terminals.

```sh
npm --workspace=@kodnexus/api run dev
npm --workspace=@kodnexus/web run dev
```

Open the URL printed by Vite. Its development proxy forwards `/api/v1` to the local API. For the hosted equivalent, see the [Cloudflare Pages and Render Free deployment settings](docs/deployment/deployment-readiness.md#cloudflare-pages-setup). With no browser Supabase configuration the app opens in local preview. A configured app also offers **Continue in Local Preview** on the sign-in screen.

In the signed-in workspace, discovery uses the saved ICP, active offering, and enabled sources for an active campaign. Review Stage A in CRM before creating an outreach draft, then review Stage B against the saved draft before queuing it. These screens persist job and queue requests in Supabase. Message delivery requires a separate worker integration.

### Team invitations by email

Apply [migration 0015](supabase/migrations/0015_team_invitation_otp.sql) after `0014`. Follow the [hosted Auth checklist](docs/deployment/hosted-auth.md) for the Pages Site URL, OTP settings, **Magic Link** and **Confirm signup** templates, and Supabase Auth SMTP for external invitees.

In **Team & Audit**, invite a test teammate and check that the member stays **Invited** until they enter the code. Use **Resend code** if the provider rejects or expires the first code. Then deactivate or remove the teammate and confirm that their existing session loses access to this workspace and that the action appears in the Audit Log. Access to other workspaces follows their own memberships.

If the invitation stays **Invited** and Team & Audit reports an email error, follow the reason shown before resending. The app asks Supabase Auth to send the code. Changing the outreach worker's `RESEND_API_KEY` or SMTP environment variables has no effect on Auth email. If Supabase reports a generic failure, check the project's Auth Logs for the `/otp` request around the invite time. After email arrives, the teammate can open the link or choose **Sign in with an email code** and use the invited email address.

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

## Run the AI outreach drafting pilot

Apply [migration 0012](supabase/migrations/0012_outreach_drafting_guardrails.sql) after `0011`. Use the research worker's Supabase and AI credentials and configure daily or monthly provider limits in **Research → Provider quotas**. Research and drafting share those budgets.

1. In **Research**, confirm the lead has saved AI research and add the real recipient to **Lead contacts** with a traceable **Source reference**. The lead needs an active, unpaused campaign and an active offering.
2. In **CRM**, review the lead's fit and select **Approve Stage A** as Founder or Admin.
3. In **Outreach & Sales → Recipient compliance review**, record the subscriber type, lawful basis and supporting evidence. Classify sole traders and applicable partnerships as individual subscribers. This pilot requires documented consent for individuals and blocks unknown subscriber types. Corporate recipients still require a documented review. [ICO business-to-business marketing guidance](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/)
4. Under **AI outreach drafts**, select the reviewed contact, enter the workspace's authorized sender email, and select **Queue AI draft**.

```powershell
npm --workspace=@kodnexus/worker run run:draft -- --live --workspace WORKSPACE_UUID --limit 3 --provider auto
```

5. Select **Refresh drafts**, then open the saved draft in **Email drafts and queue**. Review the source citation, recipient and email, edit as needed, then select **Approve Stage B** as Founder or Admin. Editing any critical field requires a fresh Stage B decision.
6. Select **Queue approved draft** to verify dispatch eligibility. Check the queued status and use **Cancel queue request** to remove it from the queue. The drafting worker generates drafts only. The delivery pilot is a separate command.

The CLI defaults to dry-run without `--live`. Auto selects Gemini first and can fall back to Groq, with a separate quota reservation before each call. The model selects a style and saved citation. Controlled templates render the actual email. Follow-up angles are notes for human review.

## Verify outbound delivery and inbound suppression

Apply [migration 0013](supabase/migrations/0013_email_delivery_and_suppression.sql) after `0012`. The delivery worker uses the existing Supabase server credentials. Set `OUTREACH_FROM_EMAIL` to the exact authorized sender address on your draft. Set `OUTREACH_REPLY_TO_EMAIL` to a monitored reply and opt-out mailbox, or leave it unset to use the sender mailbox. Choose `OUTREACH_EMAIL_PROVIDER=resend` with `RESEND_API_KEY`, or `OUTREACH_EMAIL_PROVIDER=smtp` with `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS`. SMTP requires TLS and verifies the account before claiming a draft. Verify the provider's account limits and sender authorization. [Resend sending reference](https://resend.com/docs/api-reference/emails/send-email) · [Nodemailer SMTP](https://nodemailer.com/smtp.html)

```powershell
npm --workspace=@kodnexus/worker run run:send -- --dry-run
npm --workspace=@kodnexus/worker run run:send -- --live --workspace WORKSPACE_UUID --limit 3
```

For a live test, use a controlled workspace or confirm the queue contains only authorized test recipients. In **Outreach & Sales**, open a reviewed draft, confirm both approvals and clear compliance, then choose **Queue approved draft**. Run the live command with the actual workspace UUID. Under **Delivery and replies**, confirm the provider message ID, sent timestamp, and delivery status. CRM uses **Contacted**. Choose the tracked delivery, select **Interested reply** to verify follow-up creation, then choose **Hard bounce** or **Unsubscribe** to verify recipient suppression and queued-draft cancellation. These controls change actual workspace records. Use separate test contacts if you want to exercise each suppression outcome.

The worker appends an opt-out footer and a mailto unsubscribe header. Inbound complaints and unsubscribe events set **Do Not Contact** and cancel automated follow-up tasks. Hard bounces suppress the address and move an eligible lead back to **Contact Pending**. An explicit unsubscribe request on the first line of a reply is also recognized. Automatic suppressions cannot be removed by the ordinary suppression delete action. [ICO business-to-business guidance](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/)

Enable native Resend delivery, permanent bounce, and complaint events at `POST /api/v1/outreach/webhooks/resend`. Set the API-only `RESEND_WEBHOOK_SECRET` to the signing secret. The endpoint also accepts a Resend-formatted `whsec_` value in `OUTREACH_WEBHOOK_SECRET` when the dedicated variable is unset. For inbox or SMTP relays, send normalized events to `POST /api/v1/outreach/webhooks/relay`, with a separate API-only `OUTREACH_WEBHOOK_SECRET` of at least 32 characters. Correlate inbound mail to a tracked provider message ID and sign the exact raw JSON body. Send Unix seconds in `x-outreach-timestamp` and `sha256=<hex HMAC-SHA256>` of `timestamp.rawBody` using that secret in `x-outreach-signature`. Payload fields are `eventId`, `provider`, `providerMessageId`, `recipient`, `kind` and optional `excerpt`. Accepted kinds include `reply`, `interested`, `hard_bounce`, `complaint`, `unsubscribe` and `delivered`. The relay must provide the original outbound recipient and a stable event ID. Native inbound mailbox replies require that relay or manual recording. [Resend signature verification](https://resend.com/docs/webhooks/verify-webhooks-requests)

A delivery reserves daily capacity before the provider call. Check the provider for rows marked **unknown** or **accepted review** before taking any further action. Those attempts are excluded from automatic retries. Resend requests carry the draft's stable idempotency key. Automatic live sending remains disabled. [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)

## Run the worker scheduler

Use the [Plan 1 local worker runbook](docs/deployment/local-workers.md) for the environment settings, single-task commands, and delivery safeguards.

Apply [migration 0014](supabase/migrations/0014_worker_scheduler.sql) after `0013`. On the live **Overview → Worker status** panel, expand **Show schedules** to view last start, last finish, next due time, and the last failure. Founders and Admins can set an interval of 5–1,440 minutes and enable or disable each schedule. Defaults are five minutes for discovery and research and ten minutes for drafting and delivery recovery.

```powershell
npm --workspace=@kodnexus/worker run run:scheduler -- --dry-run
npm --workspace=@kodnexus/worker run run:scheduler -- --live --workspace WORKSPACE_UUID --once
npm --workspace=@kodnexus/worker run run:scheduler -- --live --workspace WORKSPACE_UUID
```

Omitting `--live` uses dry run. In live mode, `--once` runs one due-work pass. Continuous mode waits 30 seconds between passes. Both use the existing Supabase and provider credentials. The individual worker commands share the scheduler's workspace and task leases. Keep the scheduler local for Plan 1.

Discovery drains queued work and can seed a UK Companies House job for an eligible active campaign at most once per UTC day. Research picks up eligible leads and existing research requests. Drafting processes human-queued requests that already pass Stage A and recipient checks. Scheduled delivery only reconciles abandoned attempts. Actual sending remains a separate, explicit manual command. Worker and job state survives process restarts, and consecutive scheduler failures back off exponentially. Provider job cooldowns and quota resets stay in the existing database-backed queues.

Resend starts are paced across workspaces sharing this project. A definitive HTTP 429 waits for the provider's retry window and can requeue the same idempotent draft within a bounded retry budget. Timeouts or ambiguous SMTP/HTTP outcomes remain for manual reconciliation. Confirm provider account caps and keep local limits within the approved allowance before hosting this scheduler. [Resend rate-limit headers](https://resend.com/changelog/api-rate-limit)
