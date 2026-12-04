import { canManageTeam, recipientReviewSchema } from '@kodnexus/shared';
import { useRef, useState } from 'react';
import type { WorkspaceSession } from '../AuthWorkspaceGate.js';
import { requestWorkspace, useLiveData } from '../live-workspace-data.js';
import { LeadContact, LeadResearchEvidence, LeadScores, RegistryDirectors, SafeSource, sourceLink } from './LeadReviewDetails.js';
import { rowsFor, type PipelineRow, type Rows } from './PipelineForm.js';
import { toggleSelected, useReviewDecision } from './WorkflowReviewActions.js';
import { leadQueue, leadQueues, type LeadQueue } from './review-queues.js';

const disqualified = 'Below Threshold / Disqualified';
const closedStages = ['Archived', 'Do Not Contact', 'Lost', 'Not Interested'];

function sicCodes(rows: PipelineRow[]) {
  return [...new Set(rows.flatMap((row) => row.provider_key === 'companies_house' && Array.isArray(row.sic_codes)
    ? row.sic_codes.filter((code): code is string => typeof code === 'string' && /^\d{5}$/.test(code)) : []))];
}

export function LiveLeadReview({ session, initialQueue }: { session: WorkspaceSession; initialQueue?: LeadQueue }) {
  const crm = useLiveData<Rows>(session, 'crm');
  const [queue, setQueue] = useState<LeadQueue>(initialQueue ?? 'Ready for Stage A');
  const [selected, setSelected] = useState<string[]>([]);
  const [assessment, setAssessment] = useState<{ text: string; failed: boolean }>();
  const [clearing, setClearing] = useState(false);
  const clearanceInFlight = useRef(false);
  const manager = canManageTeam(session.actorRole);
  const refresh = () => { crm.reload(); setSelected([]); };
  const { decide, busy, message } = useReviewDecision(session, refresh);
  const acting = busy || clearing;
  const data = crm.data ?? {};
  const findings = new Map(rowsFor(data, 'research').map((item) => [item.lead_id, item]));
  const approvals = rowsFor(data, 'approvals');
  const contacts = rowsFor(data, 'contacts');
  const registry = rowsFor(data, 'registrySources');
  const leads = rowsFor(data, 'leads').map((lead) => {
    const finding = findings.get(lead.id);
    const category = leadQueue(lead, finding, approvals, contacts);
    const stageA = approvals.find((item) => item.entity_id === lead.id && item.stage === 'lead_approval');
    const active = !lead.archived && !lead.opted_out && !closedStages.includes(String(lead.pipeline_stage));
    const reviewable = Boolean(manager && active && finding && !lead.lead_approved &&
      (stageA?.decision !== 'rejected' || stageA.invalidated_at));
    return { lead, finding, category, active, reviewable, approvable: reviewable && category !== disqualified };
  });
  const visible = leads.filter(({ category }) => queue === 'All Leads' || category === queue);
  const selection = visible.filter(({ lead, reviewable }) => reviewable && selected.includes(lead.id));
  const ready = visible.filter(({ category, approvable }) => category === 'Ready for Stage A' && approvable).slice(0, 25);
  const review = (action: 'approve_lead' | 'reject_lead', ids: string[]) => {
    if (!manager || clearanceInFlight.current) return;
    setAssessment(undefined);
    void decide(action, ids.map((id) => ({ id })), action === 'approve_lead'
      ? `Approve Stage A for ${ids.length} reviewed lead(s)? Cleared recipients can enter the drafting queue.`
      : `Reject ${ids.length} lead(s) at Stage A?`);
  };

  async function recordAssessment(fields: Record<string, unknown>) {
    if (!manager || busy || clearanceInFlight.current) return false;
    const input = recipientReviewSchema.safeParse(fields);
    if (!input.success) {
      setAssessment({ text: 'Check the recipient details and provide up to 1,500 characters of assessment evidence.', failed: true });
      return false;
    }
    clearanceInFlight.current = true;
    setClearing(true);
    setAssessment(undefined);
    try {
      const result = await requestWorkspace<{ draftQueued?: boolean }>(session, 'outreach/recipient-reviews', {
        method: 'POST', body: JSON.stringify(input.data),
      });
      setAssessment({ text: result.draftQueued ? 'Recipient decision saved. AI draft queued.' : 'Recipient decision saved.', failed: false });
      crm.reload();
      return true;
    } catch (error) {
      setAssessment({ text: error instanceof Error ? error.message : 'Could not save the recipient decision.', failed: true });
      return false;
    } finally {
      clearanceInFlight.current = false;
      setClearing(false);
    }
  }

  return <>
    <div className="page-heading"><h1>Lead Review</h1></div>
    <section className="panel live-pipeline-panel">
      <div className="workflow-heading">
        <label>Lead review queue <select value={queue} disabled={acting} onChange={(event) => {
          setQueue(leadQueues.find((value) => value === event.target.value) ?? leadQueues[0]);
          setSelected([]);
        }}>{leadQueues.map((name) => <option value={name} key={name}>{name} ({name === 'All Leads' ? leads.length :
          leads.filter(({ category }) => category === name).length})</option>)}</select></label>
        <button type="button" className="button button-quiet" disabled={acting} onClick={refresh}>Refresh leads</button>
      </div>
      {!manager && <p className="access-notice">Only Founders and Admins can assess recipients or make Stage A decisions.</p>}
      {manager && <div className="lead-review-actions">
        <button type="button" className="button button-quiet" disabled={acting || !ready.length}
          onClick={() => setSelected(ready.map(({ lead }) => lead.id))}>Select ready leads</button>
        <button type="button" className="button button-primary"
          disabled={acting || !selection.length || selection.some(({ approvable }) => !approvable)}
          onClick={() => review('approve_lead', selection.map(({ lead }) => lead.id))}>Approve selected at Stage A</button>
        <button type="button" className="button button-quiet" disabled={acting || !selection.length}
          onClick={() => review('reject_lead', selection.map(({ lead }) => lead.id))}>Reject selected</button>
        <span>{selection.length} selected</span>
      </div>}
      {message && <p role="status">{message}</p>}
      {assessment && <p role={assessment.failed ? 'alert' : 'status'}>{assessment.text}</p>}
      {crm.error && <p role="alert">{crm.error}</p>}
      {!crm.data ? (!crm.error && <p role="status">Loading leads…</p>) :
        visible.length ? <div className="lead-review-list">{visible.map(({ lead, finding, category, active, reviewable, approvable }) => {
          const registryRecords = registry.filter((item) => item.lead_id === lead.id);
          const sic = sicCodes(registryRecords);
          const leadContacts = contacts.filter((contact) => contact.lead_id === lead.id);
          const website = sourceLink(finding?.verified_website_url, true);
          const company = String(lead.company_name);
          const location = [lead.city, lead.region_state, lead.country].filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));
          return <article key={lead.id} className="lead-review-card" aria-label={company}>
            <div className="lead-review-card-header">
              <div>
                <h2>{company}</h2>
                <p>{[...new Set(location)].join(', ') || 'Location unknown'}</p>
                <p>{String(lead.industry ?? 'Industry unknown')}{sic.length ? ` · SIC ${sic.join(', ')}` : ''}</p>
              </div>
              <LeadScores research={finding} />
            </div>
            <div className="lead-review-badges">
              <span className="worker-badge" data-tone={category === disqualified ? 'danger' : category === 'Ready for Stage A' ? 'success' : 'neutral'}>{category}</span>
              <span className="worker-badge" data-tone={website ? 'success' : 'neutral'}>{website ? 'Identity matched' : 'No verified website'}</span>
              {website && <SafeSource url={website}>{`Official website · ${new URL(website).hostname}`}</SafeSource>}
              {lead.lead_approved === true && <span className="worker-badge">Stage A approved</span>}
            </div>
            <details className="lead-review-detail">
              <summary>Review {company}</summary>
              <div className="lead-review-detail-grid">
                <div>
                  <LeadResearchEvidence research={finding} />
                  {registryRecords.some((source) => sourceLink(source.source_url)) && <section className="lead-review-block">
                    <h3>Company registration</h3>
                    {registryRecords.map((source) => <p key={source.id}><SafeSource url={source.source_url}>
                      {String(source.external_id ?? 'Registration source')}</SafeSource></p>)}
                  </section>}
                </div>
                <section className="lead-review-block" aria-label="Decision-makers and contacts">
                  <h3>Decision-Makers &amp; Contacts</h3>
                  <p>Lead legal eligibility {String(lead.legal_eligibility ?? 'Unknown')}</p>
                  <RegistryDirectors research={finding} />
                  {!leadContacts.length && <p>No website-sourced contacts saved.</p>}
                  {leadContacts.map((contact) => <LeadContact key={contact.id} contact={contact} verifiedWebsite={website}
                    manager={manager && active && category !== disqualified} busy={acting} onSave={recordAssessment} />)}
                </section>
              </div>
            </details>
            {reviewable && <div className="lead-review-actions">
              <label><input type="checkbox" checked={selected.includes(lead.id)} disabled={acting}
                onChange={() => setSelected((current) => toggleSelected(current, lead.id))} /> Select {company}</label>
              {approvable && <button type="button" className="button button-primary" disabled={acting}
                onClick={() => review('approve_lead', [lead.id])}>Approve Stage A</button>}
              <button type="button" className="button button-quiet" disabled={acting}
                onClick={() => review('reject_lead', [lead.id])}>Reject Stage A</button>
            </div>}
          </article>;
        })}</div> : <p className="panel-message">No leads in this queue.</p>}
    </section>
  </>;
}
