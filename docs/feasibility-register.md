# External Service & Infrastructure Feasibility Register

Status values: `Pending Verification` | `Conditionally Approved` | `Approved` | `Not Suitable`

| Service / Area | Target Phase | Status | Unverified Items / Notes |
| --- | --- | --- | --- |
| Supabase (PostgreSQL + Auth + RLS) | Phase 1 | Conditionally Approved | Verify free-tier Auth email limits, inactivity pause, connection pooling, and backup strategy |
| Cloudflare Pages & Workers | Phase 1 / Phase 7 | Conditionally Approved | Verify free-tier request/CPU limits, build limits, and keep heavy jobs out of Workers |
| Gemini API | Phase 2 / Phase 4 | Conditionally Approved | Verify account-specific free-tier RPM/TPM/RPD quotas, rate limits, and data policy |
| Groq API | Phase 2 / Phase 4 | Conditionally Approved | Verify account-specific free-tier RPM/TPM/RPD quotas and JSON reliability |
| OpenStreetMap & Overpass API | Phase 3 | Conditionally Approved | Verify fair-use/rate limits, ODbL attribution, and bounding-box throttling |
| Geofabrik | Phase 3 | Conditionally Approved | Verify extract bandwidth fair-use, ODbL terms, and worker disk/memory footprint |
| Companies House API | Phase 3 | Conditionally Approved | Verify rate limits, attribution rules, and UK-only geo restriction |
| SEC EDGAR | Phase 3 | Conditionally Approved | Verify custom User-Agent header rule and 10 req/sec cap |
| Hunter API | Phase 4 | Conditionally Approved | Verify free credit limits and unconfirmed mailbox handling |
| Web Search Provider | Phase 3 | Pending Verification | Select permitted free/low-cost search API and verify ToS/rate limits |
| Gmail API / Authorized SMTP | Phase 6 | Pending Verification | Verify OAuth scopes, sending limits, reply monitoring, and 2027 quota/policy updates |
| GitHub Actions (Scheduled Worker) | Phase 3 / Phase 7 | Pending Verification | Verify AUP, private/public compute minutes, cron delays, and VPS migration path |
| Jurisdiction Outreach Compliance | Phase 6 | Pending Verification | Review country-specific outreach rules; keep unreviewed jurisdictions blocked by default |
