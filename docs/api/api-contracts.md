# Kodnexus AI Sales Intelligence — REST API Contracts

`apps/api` exposes a versioned Hono + TypeScript REST API. Use `/api/v1` as the base path. Except for health and the top-level workspace routes, the paths below are relative to `/api/v1/workspaces/{workspaceId}`. The phase labels specify when each contract becomes available.

## Request and response conventions

- Protected routes require `Authorization: Bearer <Supabase access token>`. Resolve active membership and check the action server-side. Derive actor, role, and workspace from the verified session and route. Apply database RLS and verify that related IDs belong to the same workspace.
- Accept `application/json` for requests with bodies. Validate path parameters, query strings, and bodies using shared Zod schemas. Write IDs as strings and timestamps as ISO 8601 UTC strings. Calendar dates without a time use `YYYY-MM-DD`.
- Use `200` for reads and completed updates, `201` for resource creation, and `202` for accepted background commands. Return JSON for all outcomes. A single result uses `{"data": {...}}`. Lists use `{"data": [...], "page": {"nextCursor": null}}`, with an opaque cursor when another page exists. Accept bounded `limit` and `cursor` parameters on list routes.
- Respond to errors with `{"error": {"code": "VALIDATION_ERROR", "message": "Request validation failed", "requestId": "req_…", "details": []}}`. `details` is optional and contains safe field-level information. Use `400` for invalid input, `401` for an invalid or missing session, `403` for insufficient permission within a visible workspace, `404` for missing or inaccessible workspace resources, `409` for state conflicts, `429` for API rate limits, and `500` for unexpected failures. Keep machine-readable codes stable and exclude internal exception details.
- Require an `Idempotency-Key` for commands that start or retry background work or schedule dispatch. Scope the key to the workspace and command. Replays with the same input return the existing result. Reusing the key with different input returns `409`.

## Phase 1 — Health, workspaces, team, and audit

| Method and path | Contract |
| --- | --- |
| `GET /api/v1/health` | Public liveness response with a minimal status and no runtime or dependency details. |
| `GET /api/v1/workspaces` | List the caller's active workspaces. |
| `POST /api/v1/workspaces` | Provision a workspace through the authorized onboarding flow and assign its initial Founder atomically. |
| `GET /api/v1/workspaces/{workspaceId}`, `PATCH /api/v1/workspaces/{workspaceId}` | Read workspace details or update settings allowed by the caller's role. |
| `GET /me`, `GET /roles` | Return the caller's membership and permissions, or list the workspace role definitions. |
| `GET /members`, `POST /members`, `GET /members/{memberId}`, `PATCH /members/{memberId}` | List, invite, read, or update members and membership status under team permissions. |
| `PUT /members/{memberId}/role` | Change a role subject to Founder assignment and last-active-Founder safeguards. |
| `GET /audit-logs` | Page through audit events with action, entity, and date filters. Require Founder or Admin access. |

## Phase 2 — Company intelligence

| Method and path | Contract |
| --- | --- |
| `GET /company-profile`, `PUT /company-profile`, `POST /company-profile/approval` | Read or save the workspace profile and record authorized profile approval. |
| `GET /offerings`, `POST /offerings`, `GET /offerings/{offeringId}`, `PATCH /offerings/{offeringId}` | List, create, read, and update service offerings and their active state. |
| `GET /icps`, `POST /icps`, `GET /icps/{icpId}`, `PATCH /icps/{icpId}` | Manage ideal customer profiles, filters, and scoring thresholds. |
| `GET /campaigns`, `POST /campaigns`, `GET /campaigns/{campaignId}`, `PATCH /campaigns/{campaignId}` | Manage campaign configuration and state. Validate linked offerings and ICPs in the same workspace. |

## Phase 3 — Discovery and leads

| Method and path | Contract |
| --- | --- |
| `GET /discovery-sources`, `POST /discovery-sources`, `PATCH /discovery-sources/{sourceId}` | List, configure, enable, or disable authorized sources. Return quota summaries and omit credentials. |
| `GET /discovery-jobs`, `GET /discovery-jobs/{jobId}` | Return persisted job state, stage, progress, and a safe failure reason when applicable. |
| `POST /discovery-jobs` | Start a campaign discovery job with a persisted configuration snapshot and return `202`. |
| `POST /discovery-jobs/{jobId}/pause`, `POST /discovery-jobs/{jobId}/resume`, `POST /discovery-jobs/{jobId}/stop`, `POST /discovery-jobs/{jobId}/retry` | Persist a command and return `202`. Pause active work at a safe checkpoint, resume paused work, stop queued or active work, or retry a recoverable failed job. Invalid transitions return `409`. |
| `GET /leads`, `GET /leads/{leadId}`, `POST /leads`, `PATCH /leads/{leadId}` | List and read leads, support secondary manual entry, and update permitted lead fields. Dedicated routes govern stages and approvals. |
| `GET /leads/{leadId}/contacts`, `POST /leads/{leadId}/contacts`, `PATCH /leads/{leadId}/contacts/{contactId}` | Read or maintain contact information and provenance under workspace permissions. |

## Phase 4 — Research, scoring, and provider quotas

| Method and path | Contract |
| --- | --- |
| `POST /leads/{leadId}/research-jobs`, `GET /research-jobs/{jobId}` | Queue research and scoring or read its persisted status. Job creation returns `202`. |
| `GET /leads/{leadId}/research-findings`, `GET /leads/{leadId}/scores` | Return evidence-backed findings and score dimensions tied to their source findings. |
| `GET /provider-quotas` | Return authorized provider usage and limits by window, including reset time where available. |

## Phases 5–6 — CRM, approvals, and sales

| Phase | Method and path | Contract |
| --- | --- | --- |
| 5 | `GET /pipeline`, `PATCH /leads/{leadId}/pipeline`, `GET /leads/{leadId}/activity` | Read the CRM pipeline, validate stage and assignment changes, and page through lead activity. |
| 5 | `GET /leads/{leadId}/notes`, `POST /leads/{leadId}/notes` | Read or add collaborative notes with author attribution. |
| 5 | `GET /leads/{leadId}/tags`, `PUT /leads/{leadId}/tags` | Read or replace the lead's tag collection. |
| 5 | `GET /leads/{leadId}/approvals`, `POST /leads/{leadId}/approvals` | Read Stage A history or record an authorized human decision against the reviewed lead snapshot. |
| 6 | `GET /email-drafts`, `POST /email-drafts`, `GET /email-drafts/{draftId}`, `PATCH /email-drafts/{draftId}` | Manage drafts. Require valid Stage A for outreach preparation and invalidate Stage B on critical edits. |
| 6 | `GET /email-drafts/{draftId}/approvals`, `POST /email-drafts/{draftId}/approvals` | Apply the Phase 5 approval model to Stage B. Record the human decision against the exact reviewed draft version. Return `409` for stale versions. |
| 6 | `GET /email-queue`, `GET /email-queue/{itemId}`, `POST /email-queue`, `POST /email-queue/{itemId}/cancel` | Inspect queue entries, request dispatch for an approved draft, or cancel an eligible entry. Accepted dispatch requests return `202`. The worker rechecks every pre-send guard at dispatch. |
| 6 | `GET /email-replies`, `GET /email-replies/{replyId}`, `PATCH /email-replies/{replyId}` | Read replies and manage handling or assignment. |
| 6 | `GET /tasks`, `POST /tasks`, `PATCH /tasks/{taskId}` | Manage lead follow-up tasks, due dates, assignees, and status. |
| 6 | `GET /meetings`, `POST /meetings`, `PATCH /meetings/{meetingId}` | Manage lead meetings, times, timezones, and outcomes. |
| 6 | `GET /deals`, `POST /deals`, `PATCH /deals/{dealId}` | Manage lead deals, commercial status, and financial outcomes with appropriate permissions. |

## API and worker boundary

Keep the Cloudflare Workers-compatible API limited to request validation, authorization, bounded reads and writes, and durable job submission. Discovery runs, website fetching and analysis, AI batches, scoring, enrichment, and queued dispatch run in `apps/worker`. An accepted job response includes a persisted identifier and status URL so clients can poll. Workers maintain state and checkpoints independently of the original request.

See the [security blueprint](../security/security-blueprint.md) for role boundaries, approval invalidation, and dispatch guards, and the [database ERD](../architecture/database-erd.md) for phase-specific persistence.
