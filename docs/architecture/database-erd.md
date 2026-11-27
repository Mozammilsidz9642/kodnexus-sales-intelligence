# Kodnexus AI Sales Intelligence — Complete Database ERD Blueprint

Note: This document defines the full target ERD. Actual SQL migrations are applied phase-by-phase (e.g., Phase 1 implements core workspace/auth/team/audit tables; Phase 3 implements discovery/leads/jobs tables).

## 1. Entities & Phase Mapping

### Phase 1 — Core Foundation
- `workspaces` (`id`, `name`, `slug`, `exclude_india_default`, `daily_send_cap`, `emergency_kill_switch`, `created_at`)
- `workspace_members` (`id`, `workspace_id`, `user_id`, `email`, `full_name`, `title`, `role`, `status`, `created_at`)
  - Roles: `Founder`, `Admin`, `Business Developer`, `Researcher`, `Viewer`
  - Enforces at least one `Founder` and prevents unauthorized `Founder` promotion.
- `audit_logs` (`id`, `workspace_id`, `actor_user_id`, `actor_role`, `action`, `entity_type`, `entity_id`, `metadata_json`, `created_at`)

### Phase 2 — Company Intelligence & Campaigns
- `company_profiles` (`id`, `workspace_id`, `website_url`, `summary`, `target_markets`, `approved_by`, `approved_at`, `updated_at`)
- `company_offerings` (`id`, `company_profile_id`, `name`, `category`, `description`, `target_industries`, `is_active`)
- `icp_profiles` (`id`, `workspace_id`, `name`, `filters_json`, `min_opportunity_score`, `min_confidence_score`, `created_at`)
- `campaigns` (`id`, `workspace_id`, `icp_id`, `name`, `offering_id`, `discovery_mode`, `daily_target`, `status`, `is_paused_manually`, `created_at`)

### Phase 3 — Automatic Lead Discovery & Persistent Jobs
- `data_sources` (`id`, `workspace_id`, `provider_key`, `name`, `geo_scope`, `is_enabled`, `quota_used`, `quota_limit`, `updated_at`)
- `discovery_jobs` (`id`, `workspace_id`, `campaign_id`, `trigger_type`, `status`, `current_stage`, `progress_pct`, `config_snapshot_json`, `checkpoint_json`, `error_message`, `started_at`, `updated_at`)
- `leads` (`id`, `workspace_id`, `campaign_id`, `company_name`, `website_url`, `normalized_domain`, `country`, `region_state`, `city`, `industry`, `sub_industry`, `company_size`, `company_type`, `pipeline_stage`, `priority`, `assigned_to_member_id`, `lead_approved`, `lead_approved_by`, `lead_approved_at`, `legal_eligibility`, `opted_out`, `archived`, `created_at`, `updated_at`)
- `lead_contacts` (`id`, `lead_id`, `full_name`, `designation`, `email`, `contact_type`, `mx_valid`, `mailbox_confirmed`, `verification_status`, `source_ref`, `created_at`)

### Phase 4 — AI Research & Verification Evidence
- `company_research_findings` (`id`, `lead_id`, `provider_used`, `business_summary`, `detected_gaps_json`, `recommended_service_id`, `opportunity_score`, `service_fit_score`, `confidence_score`, `contact_quality_score`, `evidence_json`, `created_at`)
- `ai_provider_quotas` (`id`, `workspace_id`, `provider`, `window_type`, `requests_used`, `requests_limit`, `tokens_used`, `resets_at`, `updated_at`)

### Phase 5 — CRM Collaboration & Two-Stage Approvals
- `lead_notes` (`id`, `lead_id`, `author_member_id`, `body`, `created_at`)
- `lead_tags` (`id`, `lead_id`, `tag_label`)
- `lead_activity_events` (`id`, `lead_id`, `actor_member_id`, `event_type`, `description`, `created_at`)
- `approval_records` (`id`, `workspace_id`, `entity_type`, `entity_id`, `stage`, `decision`, `snapshot_hash`, `decided_by_member_id`, `decided_at`, `invalidated_at`)

### Phase 6 — Outreach, Replies, Follow-Ups, Meetings & Deals
- `suppression_entries` (`id`, `workspace_id`, `email_or_domain`, `reason`, `source`, `created_at`)
- `email_drafts_and_queue` (`id`, `workspace_id`, `lead_id`, `contact_id`, `sender_email`, `recipient_email`, `subject`, `body`, `content_hash`, `email_approved`, `email_approved_by`, `status`, `scheduled_for`, `sent_at`, `error_detail`, `created_at`)
- `email_replies` (`id`, `workspace_id`, `lead_id`, `outreach_id`, `classification`, `body_excerpt`, `assigned_to_member_id`, `handled`, `received_at`)
- `follow_up_tasks` (`id`, `workspace_id`, `lead_id`, `title`, `due_date`, `assigned_to_member_id`, `status`, `created_at`)
- `meetings` (`id`, `workspace_id`, `lead_id`, `title`, `scheduled_at`, `timezone`, `meeting_url`, `assigned_to_member_id`, `status`, `notes`, `created_at`)
- `deals` (`id`, `workspace_id`, `lead_id`, `client_name`, `project_title`, `estimated_value`, `currency`, `proposal_status`, `negotiation_status`, `outcome`, `collected_revenue`, `delivery_expenses`, `created_at`)

## 2. Key Relationships
- `workspaces (1) -> (N) workspace_members, campaigns, leads, discovery_jobs, deals, audit_logs`
- `campaigns (1) -> (N) leads, discovery_jobs`
- `leads (1) -> (N) lead_contacts, company_research_findings, lead_notes, lead_tags, lead_activity_events, email_drafts_and_queue, email_replies, follow_up_tasks, meetings, deals`
