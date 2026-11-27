# Kodnexus AI Sales Intelligence — Development Roadmap

Build the internal Kodnexus business development workflow incrementally. **Upgrade 2 is locked as the UI/UX and workflow reference.** Zero spend is the operating target. Provider quotas, infrastructure limits, and operational needs may introduce costs. Automatic lead discovery is mandatory, with manual entry and CSV imports as secondary paths.

| Phase | Scope and acceptance focus |
| --- | --- |
| **0 — Planning, Architecture & Setup** | Establish the monorepo, architecture, target ERD, API contracts, security blueprint, roadmap, and feasibility register. Plan phased migrations, the persistent worker foundation beginning in Phase 3, and continuous automated testing and security checks. |
| **1 — Core Foundation** | Establish the web and API foundations, Supabase Auth, workspace and team management, RBAC, RLS, and audit logging. Verify isolation, role restrictions, and Founder safeguards with separate workspaces. |
| **2 — Company Intelligence** | Add the company profile, offerings, ideal customer profiles (ICPs), and campaign configuration. Verify the company profile review workflow and that campaigns reference valid offerings and ICPs in the same workspace. |
| **3 — Automatic Lead Discovery** | Introduce approved discovery sources, lead capture and deduplication, and `apps/worker`. Build persistent jobs with atomic claims, checkpoints, pause/resume, stop, retry, and quota-aware execution. Verify automatic discovery end to end and recovery after interruption. |
| **4 — AI Research & Verification** | Add website research, evidence capture, explainable scoring, contact verification, and provider quota tracking. Verify score provenance and contact states. DNS/MX validity is one signal, and missing contact information stays `Contact Pending`. |
| **5 — Advanced CRM & Approvals** | Add pipeline management, assignments, notes, tags, and activity history. Establish the two-stage human approval workflow and snapshot-based invalidation. Verify Stage A blocks outreach preparation and changed critical email fields require fresh Stage B approval once drafts are introduced. |
| **6 — Email Outreach & Sales** | Add draft and queue management, authorized sending, reply handling, follow-up tasks, meetings, and deals. Verify current approvals, legal eligibility, suppression and opt-outs, daily caps, the emergency kill switch, and duplicate-send prevention before live sending. |
| **7 — Advanced Cloud Automation** | Add or expand scheduled worker runs, monitoring, quota-aware scheduling, and operational recovery. Verify scheduled execution and retry behavior. Evaluate moving GitHub Actions batch runs to a VPS or cloud worker as workload or service limits warrant. |
| **8 — Production Testing & Deployment** | Run full workflow, security, migration, recovery, and deployment verification. Validate environment configuration, backups and restores, and monitoring before the internal production rollout. |
| **9 — Revenue-Funded Expansion** | Evaluate paid capacity, provider upgrades, and potential SaaS expansion using realized revenue, operating evidence, and demand. Validate tenancy, cost, and operating requirements before expanding access. |

## Task-by-task verification

1. State the task's acceptance criteria and dependencies before starting. Use the [feasibility register](../feasibility-register.md) to record evidence on relevant provider terms, quotas, infrastructure limits, and jurisdiction rules before depending on an integration.
2. Keep changes within the current phase. Add only the database migrations and policies needed for the feature, with matching verification in `supabase/tests` where applicable. Verify both a fresh setup and an upgrade from the previous phase when schema changes are introduced.
3. Exercise each task through its normal entry point. Check the expected workflow and applicable permission, validation, failure, retry, and concurrency paths. Verify UI and workflow work against Upgrade 2.
4. Run the relevant automated checks on changes and continue scheduled security and RLS checks across phases. Record the task's verification evidence and resolve failing acceptance criteria before closing it.
5. Close a phase after its tasks and integration checks pass. Record any deferred work with its target phase and dependency.

See the [system architecture](../architecture/system-architecture.md), [database ERD](../architecture/database-erd.md), [security blueprint](../security/security-blueprint.md), and [API contracts](../api/api-contracts.md).
