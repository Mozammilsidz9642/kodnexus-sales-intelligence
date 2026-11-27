# Kodnexus AI Sales Intelligence — Security Blueprint

This blueprint defines the controls each phase must implement and verify as it introduces new data, permissions, or external integrations. See the [system architecture](../architecture/system-architecture.md) and [database ERD](../architecture/database-erd.md) for component and migration boundaries.

## Workspace isolation

Supabase Auth establishes the user identity. For every workspace request, the API verifies the session, resolves the user's active membership from the database, and checks the action against the member's role. PostgreSQL row-level security (RLS) independently enforces workspace access on reads and writes. Child rows inherit workspace ownership through their parent, and related records must belong to the same workspace. Revoked or inactive memberships lose access even while an authentication token is still valid.

| Role | Baseline permissions within its workspace |
| --- | --- |
| `Founder` | Manage workspace settings, team membership and Founder assignments, review audit history, and approve leads and email content. |
| `Admin` | Manage non-Founder memberships and operational settings, review audit history, and approve leads and email content. |
| `Business Developer` | Manage campaigns and CRM records, prepare outreach after Stage A, submit approval requests, and schedule or cancel approved outreach. |
| `Researcher` | Operate discovery and research jobs, maintain lead evidence and contacts, and contribute research notes. |
| `Viewer` | Read workspace business records permitted for this role. |

Keep at least one active Founder. Guard Founder assignments, removals, and status changes in the database so concurrent changes cannot remove the last active Founder. Apply permission checks in the API and database. The frontend uses permissions to present the available actions. Use scoped identities for background jobs where possible. Any privileged worker operation must verify the workspace and record relationships explicitly.

## Two-stage human approval

1. **Stage A — Lead Approval.** An authorized human approves the lead before anyone can prepare outreach for it, including draft generation by a worker. Store the decision, reviewer, timestamp, and reviewed snapshot. A revoked or invalidated decision blocks subsequent outreach actions.
2. **Stage B — Email Content Approval.** An authorized human approves the exact message and delivery details before it can be scheduled or sent. Bind approval to a snapshot hash that includes the lead and contact, sender, recipient, subject, and body. Changing any critical approved field invalidates Stage B in the same update and makes queued work ineligible until it is approved again. The sender verifies the current snapshot against the approved hash.

Apply both gates to manual, scheduled, and retried work. Audit approval decisions and invalidations. AI-assisted workflows can prepare eligible drafts and supporting evidence for human review.

## Pre-send compliance

Immediately before dispatch, the worker reloads authoritative state and requires all of the following:

- Both approvals are current for the lead and exact message.
- The destination has an explicit eligible legal status under a reviewed jurisdiction policy. Missing, unknown, or ineligible status blocks dispatch.
- The lead has no opt-out, and the normalized recipient address and domain match no active suppression entry. Handle opt-outs promptly and recheck already queued messages.
- The workspace emergency kill switch is off. Unavailable guard state blocks dispatch.
- Capacity remains under the workspace daily send cap. Reserve capacity atomically using a consistent workspace send-day boundary so concurrent workers cannot exceed the cap.
- A durable send key identifies the intended dispatch. Claim it atomically and retain dispatch state across restarts and retries. If provider acceptance is uncertain, reconcile the outcome before any resend.

Record the outcome and a stable block reason in the audit trail. Messages blocked by the kill switch or a compliance decision must pass the same checks before any later attempt.

## Secrets, untrusted input, and audit history

- Keep service-role credentials, OAuth credentials, and provider keys in server-side secret stores. Limit them to the processes that need them. Keep secrets out of frontend bundles, URLs, logs, and audit metadata.
- Apply SSRF protections to outbound website fetches. Limit schemes to HTTP and HTTPS. Resolve and validate destinations, block private, loopback, link-local, reserved, and cloud metadata destinations, and enforce the check at connection time and on each redirect. Bound redirect count, response size, and request time.
- Treat fetched pages and incoming replies as untrusted data. Keep this content separate from model instructions and restrict model access to tools and credentials. Validate model output before use. Model output cannot authorize role changes, approval transitions, or sending.
- Use shared Zod schemas to validate API parameters, bodies, worker job payloads, provider responses, and AI outputs at their boundaries. Enforce authorization and state transitions separately in the owning service.
- Record workspace, actor and role or service identity, action, entity, timestamp, outcome, and request or job correlation ID. Audit membership and role changes, protected settings, approvals, suppression and opt-outs, and dispatch decisions. Restrict audit reads to authorized roles and audit writes to trusted append-only paths. Minimize sensitive metadata.

## Continuous verification

Run automated security and RLS checks on relevant changes and rerun them on a schedule across phases. Add tests with the phase that introduces each table, endpoint, role action, or worker path. Cover cross-workspace reads and writes, inactive users, role escalation, last-Founder protection, approval invalidation, dispatch guards, concurrent sends, and untrusted-input handling as each control becomes applicable. Use synthetic workspaces and credentials. Require passing phase-relevant checks before accepting the task or promoting the phase.
