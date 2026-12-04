import { AI_PROVIDERS, PIPELINE_STAGES, QUOTA_WINDOWS, canManageTeam, canWrite, type Role } from '@kodnexus/shared';
import { useState, type ReactNode } from 'react';
import type { WorkspaceSession } from '../AuthWorkspaceGate.js';
import { useLiveData } from '../live-workspace-data.js';
import { LiveAiResearch } from './LiveAiResearch.js';
import { hasDraftWork, LiveDraftWorkbench } from './LiveDraftWorkbench.js';
import { LiveDeliveryInbox } from './LiveDeliveryInbox.js';
import { choices, labelFor, PipelineCollection, PipelineForm, rowChoices, rowsFor,
  type Field, type Option, type PipelineRow, type Rows, type Save } from './PipelineForm.js';

type ViewProps = { session: WorkspaceSession };
const salesRole = (role: Role) => canManageTeam(role) || role === 'Business Developer';
const required = (name: string, label: string, type?: Field['type']): Field => ({ name, label, type, required: true });
const link = (name: string, label: string, options: Option[], required = true, locked = false): Field => ({ name, label, options, required, locked });
const enumeration = (name: string, label: string, values: readonly string[], initial?: string, locked = false): Field =>
  ({ name, label, options: choices(values), required: true, initial, locked });

function eligibleLead(lead: PipelineRow) {
  return !lead.archived && !lead.opted_out && !['Archived', 'Do Not Contact'].includes(String(lead.pipeline_stage));
}

function approvedLead(lead: PipelineRow, approvals: PipelineRow[]) {
  const stageA = approvals.filter((row) => row.entity_id === lead.id && row.stage === 'lead_approval')
    .sort((a, b) => Date.parse(String(b.decided_at)) - Date.parse(String(a.decided_at)) || b.id.localeCompare(a.id))[0];
  return eligibleLead(lead) && stageA?.decision === 'approved' && stageA.invalidated_at === null;
}

function PipelinePage({ title, description, state, children }: {
  title: string; description: string; state: ReturnType<typeof useLiveData<Rows>>; children: (data: Rows) => ReactNode;
}) {
  return <>
    <div className="page-heading"><h1>{title}</h1><p>{description}</p></div>
    {state.data ? <fieldset disabled={state.busy} className="live-pipeline-content">{children(state.data)}</fieldset>
      : !state.error && <p role="status">Loading workspace data…</p>}
    {state.busy && <p role="status">Saving workspace data…</p>}
    {state.error && <div className="live-pipeline-error" role="alert">{state.error}{!state.data && (
      <button className="button button-quiet" type="button" onClick={state.reload}>Retry</button>
    )}</div>}
  </>;
}

function hasActiveDiscoveryJobs(data: Rows) {
  return rowsFor(data, 'jobs').some((job) => job.status === 'running' ||
    ((job.status === 'queued' || (job.status === 'paused' && Boolean(job.next_attempt_at))) && !job.is_paused_manually));
}

export function LiveDiscovery({ session, onManageCampaigns }: ViewProps & { onManageCampaigns: () => void }) {
  const state = useLiveData<Rows>(session, 'discovery', hasActiveDiscoveryJobs);
  const operator = canWrite(session.actorRole);
  return <PipelinePage title="Lead Discovery" description="Manage sources and queue discovery using saved campaign filters." state={state}>
    {(data) => {
      const campaigns = rowsFor(data, 'campaigns');
      const eligible = campaigns.filter((row) => row.status === 'Active' && !row.is_paused_manually);
      const jobs = rowsFor(data, 'jobs');
      return <div className="live-pipeline-grid">
        <section className="panel live-pipeline-panel" aria-label="Discovery jobs">
          <div className="panel-heading"><h2>Discovery jobs</h2><button type="button" className="button button-quiet" onClick={state.reload}>Refresh</button></div>
          <p>Jobs use the campaign’s saved ICP, active offering, and enabled sources.</p>
          {!eligible.length && <button className="button button-quiet" type="button" onClick={onManageCampaigns}>Manage campaigns</button>}
          <PipelineForm fields={[link('campaignId', 'Active campaign', rowChoices(eligible.map((row) =>
            row.discovery_strategy === 'web_first' ? { ...row, name: String(row.name) + ' · Web-First' } : row), 'name'))]}
            disabled={!operator || !eligible.length} action="Queue discovery job"
            onSave={(values) => state.save('POST', 'jobs', values)} />
          {jobs.length === 0 ? <p className="panel-message">No discovery jobs yet.</p> : <ul className="live-pipeline-list">
            {jobs.map((job) => <li key={job.id}><div><strong>{String(campaigns.find((row) => row.id === job.campaign_id)?.name ?? 'Discovery job')}</strong>
              {job.strategy === 'web_first' && <p>Web-First (UK Web + Registry Verification)</p>}
              <p>{String(job.status)} · {String(job.progress_pct)}%{job.is_paused_manually ? ' · Pause requested' : ''}</p>
              {typeof job.current_stage === 'string' && job.current_stage !== job.status && <p>{job.current_stage.replaceAll('_', ' ')}</p>}</div>
              {typeof job.error_message === 'string' && <p>{job.error_message}</p>}
              {operator && ['queued', 'running', 'paused'].includes(String(job.status)) && <button type="button" className="button button-quiet" onClick={() => {
                void state.save('PATCH', `jobs/${job.id}`, { isPausedManually: !job.is_paused_manually });
              }}>{job.is_paused_manually ? 'Clear pause request' : 'Request pause'}</button>}
            </li>)}
          </ul>}
        </section>
        <PipelineCollection title="Discovery sources" path="sources" records={rowsFor(data, 'sources')} recordLabel={(row) => labelFor(row, 'name')}
          write={canManageTeam(session.actorRole)} save={state.save} fields={[
            { ...required('providerKey', 'Provider key'), locked: true }, required('name', 'Source name'), required('geoScope', 'Geographic coverage (comma separated)', 'list'),
            { name: 'isEnabled', label: 'Enabled', type: 'checkbox' }, { name: 'quotaLimit', label: 'Quota limit', type: 'number' },
          ]}>
          {(source) => <p>Requests used {String(source.quota_used)} · {source.is_enabled ? 'Enabled' : 'Disabled'}</p>}
        </PipelineCollection>
        <PipelineCollection title="Leads" path="leads" records={rowsFor(data, 'leads')} recordLabel={(row) => labelFor(row, 'company_name')}
          write={operator} save={state.save} fields={[
            required('companyName', 'Company name'), { name: 'websiteUrl', label: 'Website URL', type: 'url' },
            { name: 'normalizedDomain', label: 'Domain for deduplication' }, { name: 'country', label: 'Country' },
            { name: 'industry', label: 'Industry' }, link('campaignId', 'Campaign', rowChoices(campaigns, 'name'), false),
          ]} />
      </div>;
    }}
  </PipelinePage>;
}

const hasPendingResearch = (data: Rows) => rowsFor(data, 'jobs').some(({ status }) => status === 'queued' || status === 'running');

export function LiveResearch({ session, onAddLead }: ViewProps & { onAddLead: () => void }) {
  const state = useLiveData<Rows>(session, 'research', hasPendingResearch);
  return <PipelinePage title="Research" description="Review company evidence, contact provenance, and provider usage." state={state}>
    {(data) => {
      const leads = rowChoices(rowsFor(data, 'leads'), 'company_name');
      const write = canWrite(session.actorRole);
      const leadLabels = new Map(leads.map(({ value, label }) => [value, label]));
      return <div className="live-pipeline-grid">
        {!leads.length && <button type="button" className="button button-quiet" onClick={onAddLead}>Go to Lead Discovery</button>}
        <LiveAiResearch data={data} leads={leads} write={write} save={state.save} reload={state.reload} />
        <PipelineCollection title="Research findings" path="findings" records={rowsFor(data, 'findings')}
          recordLabel={(row) => `${leadLabels.get(String(row.lead_id)) ?? 'Lead'} · ${labelFor(row, 'provider_used')}`}
          write={write && leads.length > 0} save={state.save} fields={[
            link('leadId', 'Lead', leads, true, true), enumeration('providerUsed', 'Research provider', AI_PROVIDERS, 'gemini'),
            required('businessSummary', 'Business summary', 'textarea'),
            { ...required('opportunityScore', 'Opportunity score', 'number'), initial: 0 },
            { ...required('serviceFitScore', 'Service fit score', 'number'), initial: 0 },
            { ...required('confidenceScore', 'Confidence score', 'number'), initial: 0 },
            { ...required('contactQualityScore', 'Contact quality score', 'number'), initial: 0 },
            { name: 'detectedGaps', label: 'Detected gaps (comma separated)', type: 'list', column: 'detected_gaps_json' },
            { name: 'evidence', label: 'Structured evidence (JSON)', type: 'json', column: 'evidence_json' },
          ]} />
        <PipelineCollection title="Provider quotas" path="quotas" records={rowsFor(data, 'quotas')}
          recordLabel={(row) => `${labelFor(row, 'provider')} · ${labelFor(row, 'window_type')}`}
          write={canManageTeam(session.actorRole)} save={state.save} fields={[
            enumeration('provider', 'Provider', AI_PROVIDERS, 'gemini', true), enumeration('windowType', 'Quota window', QUOTA_WINDOWS, 'day', true),
            { name: 'requestsLimit', label: 'Request limit', type: 'number' },
            { name: 'tokensLimit', label: 'Token limit', type: 'number' },
          ]}>
          {(row) => <p>Requests used {String(row.requests_used)} · Tokens used {String(row.tokens_used)}</p>}
        </PipelineCollection>
        <PipelineCollection title="Lead contacts" path="contacts" records={rowsFor(data, 'contacts')}
          recordLabel={(row) => String(row.full_name ?? row.email ?? 'Contact pending')} write={write && leads.length > 0} save={state.save} fields={[
            link('leadId', 'Lead', leads, true, true), { name: 'fullName', label: 'Contact name' }, { name: 'designation', label: 'Designation' },
            { name: 'email', label: 'Contact email', type: 'email', locked: true }, { name: 'sourceRef', label: 'Source reference' },
          ]}>
          {(row) => <p>{String(row.verification_status)} · MX {row.mx_valid === true ? 'valid' : 'unverified'} · Mailbox {row.mailbox_confirmed === true ? 'confirmed' : 'unconfirmed'}</p>}
        </PipelineCollection>
      </div>;
    }}
  </PipelinePage>;
}

function CrmLead({ data, lead, role, busy, save, onDrafts }: {
  data: Rows; lead: PipelineRow; role: Role; busy: boolean; save: Save; onDrafts: () => void;
}) {
  const write = canWrite(role) && !busy;
  const approver = canManageTeam(role);
  const notes = rowsFor(data, 'notes').filter((row) => row.lead_id === lead.id);
  const tags = rowsFor(data, 'tags').filter((row) => row.lead_id === lead.id);
  const activity = rowsFor(data, 'activities').filter((row) => row.lead_id === lead.id);
  const isApproved = approvedLead(lead, rowsFor(data, 'approvals'));
  const drafts = rowsFor(data, 'drafts').filter((row) => row.lead_id === lead.id);
  const teammates = rowsFor(data, 'members').filter((row) => row.status === 'active' && row.role !== 'Viewer');
  const members = teammates.map((row) => ({ value: row.id, label: String(row.full_name ?? row.email ?? row.id) }));
  if (lead.assigned_to_member_id && !members.some((member) => member.value === lead.assigned_to_member_id)) {
    members.push({ value: String(lead.assigned_to_member_id), label: 'Current assignee' });
  }
  return <div className="live-pipeline-grid">
    <section className="panel live-pipeline-panel"><div className="panel-heading"><h2>Pipeline details</h2></div>
      <PipelineForm fields={[enumeration('pipelineStage', 'Pipeline stage', PIPELINE_STAGES),
        link('assignedToMemberId', 'Assignee', members, false)]} row={lead} disabled={!write} action="Save pipeline details"
        onSave={(values) => save('PATCH', `leads/${lead.id}`, values)} />
    </section>
    <section className="panel live-pipeline-panel"><div className="panel-heading"><h2>Lead notes and tags</h2></div>
      <p>{tags.map((row) => String(row.tag_label)).join(' · ') || 'No tags yet.'}</p>
      <PipelineForm fields={[required('body', 'Note', 'textarea')]} disabled={!write} action="Add note" onSave={(values) => save('POST', 'notes', { ...values, leadId: lead.id })} />
      <PipelineForm fields={[required('tagLabel', 'Tag')]} disabled={!salesRole(role) || busy} action="Add tag" onSave={(values) => save('POST', 'tags', { ...values, leadId: lead.id })} />
      <ul className="live-pipeline-list">{notes.map((row) => <li key={row.id}>{String(row.body)}</li>)}</ul>
    </section>
    <section className="panel live-pipeline-panel"><div className="panel-heading"><h2>Two-stage approvals</h2></div>
      {!approver && <p className="access-notice">Only Founders and Admins can grant Stage A or Stage B approval.</p>}
      {rowsFor(data, 'research').filter((row) => row.lead_id === lead.id).map((row) => <div key={row.id}>
        <p>{String(row.summary)}</p>
        <p>Opportunity {String(row.opportunity_score)}/100 · Confidence {String(row.confidence_score)}/100</p>
      </div>)}
      <p>{isApproved ? 'Stage A approved' : 'Stage A review required before drafting.'}</p>
      <button type="button" className="button button-primary" disabled={!approver || busy || isApproved || !eligibleLead(lead)}
        onClick={() => {
          if (approver && !busy && !isApproved && eligibleLead(lead) &&
            window.confirm(`Approve Stage A for ${String(lead.company_name)}? This allows outreach drafting once recipient requirements are met.`)) {
            void save('POST', 'approvals', { stage: 'lead_approval', leadId: lead.id });
          }
        }}>Approve Stage A</button>
      {isApproved && <button type="button" className="button button-quiet" onClick={onDrafts}>Open outreach drafts</button>}
      {drafts.map((draft) => <section className="live-pipeline-review" key={draft.id}>
        <h3>{String(draft.subject)}</h3><p>From {String(draft.sender_email)} to {String(draft.recipient_email)}</p>
        <p>{String(draft.scheduled_for ?? 'Unscheduled')}</p><p className="live-draft-body">{String(draft.body)}</p>
        <button className="button button-primary" type="button" disabled={!approver || busy || !isApproved || draft.status !== 'draft' || !draft.content_hash}
          onClick={() => {
            if (approver && !busy && isApproved && draft.status === 'draft' && draft.content_hash &&
              window.confirm(`Approve this exact draft for ${String(draft.recipient_email)}? Stage B allows queueing after compliance checks.`)) {
              void save('POST', 'approvals', { stage: 'email_approval', leadId: lead.id, draftId: draft.id, snapshotHash: draft.content_hash });
            }
          }}>
          {draft.email_approved ? 'Stage B approved' : 'Approve Stage B'}
        </button>
      </section>)}
    </section>
    <section className="panel live-pipeline-panel"><div className="panel-heading"><h2>Activity history</h2></div>
      {activity.length ? <ul className="live-pipeline-list">{activity.map((row) => <li key={row.id}>{String(row.description)}</li>)}</ul>
        : <p className="panel-message">No activity recorded for this lead.</p>}
    </section>
  </div>;
}

export function LiveCrm({ session, onAddLead, onDrafts }: ViewProps & { onAddLead: () => void; onDrafts: () => void }) {
  const state = useLiveData<Rows>(session, 'crm');
  const [selected, setSelected] = useState('');
  return <PipelinePage title="CRM" description="Manage pipeline stages, assignments, notes, and approvals." state={state}>
    {(data) => {
      const leads = rowsFor(data, 'leads');
      const lead = leads.find(({ id }) => id === selected) ?? leads[0];
      return lead ? <>
        <label className="live-pipeline-picker">Lead<select value={lead.id} onChange={(event) => setSelected(event.target.value)}>
          {leads.map((row) => <option key={row.id} value={row.id}>{labelFor(row, 'company_name')}</option>)}
        </select></label>
        <CrmLead key={lead.id} data={data} lead={lead} role={session.actorRole} busy={state.busy} save={state.save} onDrafts={onDrafts} />
      </> : <section className="panel live-pipeline-panel"><p>No leads in this workspace.</p>
        <button type="button" className="button button-quiet" onClick={onAddLead}>Go to Lead Discovery</button></section>;
    }}
  </PipelinePage>;
}

export function LiveOutreach({ session, onAddLead }: ViewProps & { onAddLead: () => void }) {
  const state = useLiveData<Rows>(session, 'outreach', hasDraftWork);
  return <PipelinePage title="Outreach & Sales" description="Manage drafts, suppressions, and sales records for this workspace." state={state}>
    {(data) => {
      const leads = rowChoices(rowsFor(data, 'leads'), 'company_name');
      const approved = rowsFor(data, 'leads').filter((row) => approvedLead(row, rowsFor(data, 'approvals')));
      const write = salesRole(session.actorRole);
      const leadField = link('leadId', 'Lead', leads, true, true);
      const financial = (name: string, label: string): Field => ({ ...required(name, label, 'number'), initial: 0 });
      return <div className="live-pipeline-grid">
        {!leads.length && <button type="button" className="button button-quiet" onClick={onAddLead}>Go to Lead Discovery</button>}
        <LiveDraftWorkbench data={data} approved={approved} sales={write} manager={canManageTeam(session.actorRole)}
          save={state.save} refresh={state.reload} />
        <LiveDeliveryInbox data={data} sales={write} save={state.save} />
        <PipelineCollection title="Suppression entries" path="suppressions" records={rowsFor(data, 'suppressions')}
          recordLabel={(row) => labelFor(row, 'email_or_domain')} write={write} save={state.save} allowEdit={false}
          restriction={!write ? 'Only Founders, Admins, and Business Developers can change suppression entries.' : undefined} fields={[
            required('emailOrDomain', 'Email or domain'), required('reason', 'Suppression reason'), { ...required('source', 'Source'), initial: 'manual' },
          ]}>
          {(entry) => <><p>{String(entry.reason)} · {String(entry.source)}</p>{write && entry.source !== 'delivery_inbound' && (
            <button type="button" className="button button-quiet" onClick={() => { void state.save('DELETE', `suppressions/${entry.id}`); }}>Remove suppression</button>
          )}</>}
        </PipelineCollection>
        <PipelineCollection title="Follow-up tasks" path="tasks" records={rowsFor(data, 'tasks')} recordLabel={(row) => labelFor(row, 'title')}
          write={write && leads.length > 0} save={state.save} fields={[
            leadField, required('title', 'Task title'), required('dueDate', 'Due date', 'date'), enumeration('status', 'Task status', ['open', 'completed', 'cancelled'], 'open'),
          ]} />
        <PipelineCollection title="Meetings" path="meetings" records={rowsFor(data, 'meetings')} recordLabel={(row) => labelFor(row, 'title')}
          write={write && leads.length > 0} save={state.save} fields={[
            leadField, required('title', 'Meeting title'), required('scheduledAt', 'Meeting time', 'datetime-local'),
            { ...required('timezone', 'Timezone'), initial: Intl.DateTimeFormat().resolvedOptions().timeZone },
            { name: 'meetingUrl', label: 'Meeting URL', type: 'url' }, { name: 'notes', label: 'Meeting notes', type: 'textarea' },
            enumeration('status', 'Meeting status', ['scheduled', 'completed', 'cancelled'], 'scheduled'),
          ]} />
        <PipelineCollection title="Deals" path="deals" records={rowsFor(data, 'deals')} recordLabel={(row) => labelFor(row, 'project_title')}
          write={write && leads.length > 0} save={state.save} fields={[
            leadField, required('clientName', 'Client name'), required('projectTitle', 'Project title'),
            { name: 'estimatedValue', label: 'Estimated value', type: 'number' }, { ...required('currency', 'Currency'), initial: 'USD' },
            enumeration('proposalStatus', 'Proposal status', ['not_started', 'draft', 'sent', 'accepted', 'declined'], 'not_started'),
            enumeration('negotiationStatus', 'Negotiation status', ['not_started', 'in_progress', 'agreed', 'ended'], 'not_started'),
            enumeration('outcome', 'Deal outcome', ['open', 'won', 'lost'], 'open'), financial('collectedRevenue', 'Collected revenue'), financial('deliveryExpenses', 'Delivery expenses'),
          ]} />
      </div>;
    }}
  </PipelinePage>;
}
