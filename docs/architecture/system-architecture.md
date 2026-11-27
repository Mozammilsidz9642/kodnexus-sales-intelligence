# Kodnexus AI Sales Intelligence — System Architecture (Phase 0)

## 1. Monorepo & Component Responsibilities
- `apps/web`: React + Vite + TypeScript frontend (Light/Dark theme, collapsible sidebar, RBAC-aware UI, Upgrade 2 workflow reference).
- `apps/api`: Hono + TypeScript API layer (Cloudflare Workers compatible for lightweight auth/CRUD/validation; never runs long scraping or heavy AI batches inline).
- `apps/worker`: Independent Node.js worker for discovery, website research, enrichment, scoring, quota-aware provider execution, and queue processing (starts in Phase 3; designed for GitHub Actions batch runs and later VPS/cloud worker portability).
- `packages/shared`: Shared TypeScript types, Zod validation schemas, role/stage constants, and workflow rule definitions.
- `supabase/migrations` & `supabase/tests`: Phase-wise PostgreSQL migrations and RLS/database verification tests.

## 2. Core Operating Principles
- **Internal-First:** Built initially for Kodnexus internal BD and client acquisition; zero-spend is a target, not a guaranteed cost.
- **Automatic Discovery Primary:** Automatic discovery is mandatory; manual lead entry and CSV imports are secondary.
- **Two-Stage Human Approval:** Stage A (Lead Approval) precedes outreach prep; Stage B (Email Content Approval) precedes sending. Editing critical approved email fields invalidates approval.
- **Honest Verification & Compliance:** DNS/MX validity never proves individual mailbox existence; missing contact info stays in CRM as `Contact Pending`; unknown legal eligibility or suppressed/opted-out contacts block sending.

## 3. Security & Reliability Baseline
- Server-side secrets only; workspace isolation via Supabase Auth + RBAC + RLS.
- SSRF protection on outbound website fetches, prompt-injection defenses on untrusted web/reply text, and Zod validation on inputs and AI responses.
- Idempotent, resumable jobs with atomic locking, retry/backoff, and pause/resume when providers exhaust quotas.
