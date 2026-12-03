import { canManageTeam } from '@kodnexus/shared';
import { useState } from 'react';
import type { WorkspaceSession } from '../AuthWorkspaceGate.js';
import { useLiveData } from '../live-workspace-data.js';
import { choices, PipelineForm, rowsFor, type Rows } from './PipelineForm.js';
import { EvidenceLinks, toggleSelected, useReviewDecision } from './WorkflowReviewActions.js';
import { leadQueue, leadQueues, type LeadQueue } from './review-queues.js';

export function LiveLeadReview({ session, initialQueue, onCompliance }: {
  session: WorkspaceSession; initialQueue?: LeadQueue; onCompliance: () => void;
}) {
  const research = useLiveData<Rows>(session, 'research');
  const outreach = useLiveData<Rows>(session, 'outreach');
  const [queue, setQueue] = useState<LeadQueue>(initialQueue ?? 'Ready for Stage A');
  const [selected, setSelected] = useState<string[]>([]);
  const manager = canManageTeam(session.actorRole);
  const refresh = () => { research.reload(); outreach.reload(); setSelected([]); };
  const { decide, busy, message } = useReviewDecision(session, refresh);
  const findings = rowsFor(research.data ?? {}, 'research');
  const approvals = rowsFor(outreach.data ?? {}, 'approvals');
  const contacts = rowsFor(research.data ?? {}, 'contacts');
  const reviews = rowsFor(outreach.data ?? {}, 'recipientReviews');
  const leads = rowsFor(research.data ?? {}, 'leads').filter((lead) =>
    leadQueue(lead, findings.find((item) => item.lead_id === lead.id), approvals) === queue);
  const reviewable = ({ id, lead_approved, archived, opted_out, pipeline_stage }: (typeof leads)[number]) =>
    manager && !lead_approved && !archived && !opted_out && !['Archived', 'Do Not Contact'].includes(String(pipeline_stage)) &&
      findings.some((item) => item.lead_id === id) &&
      approvals.find((item) => item.entity_id === id && item.stage === 'lead_approval')?.decision !== 'rejected';
  const canApprove = queue !== 'Disqualified';
  const review = (action: 'approve_lead' | 'reject_lead', ids: string[]) => void decide(
    action, ids.map((id) => ({ id })), action === 'approve_lead'
      ? `Approve Stage A for ${ids.length} reviewed lead(s)? Cleared recipients can enter the drafting queue.`
      : `Reject ${ids.length} lead(s) at Stage A?`,
  );

  return <>
    <div className="page-heading"><h1>Lead Review</h1></div>
    <section className="panel live-pipeline-panel">
      <div className="workflow-heading">
        <label>Lead review queue <select value={queue} onChange={(event) => {
          setQueue(leadQueues.find((value) => value === event.target.value) ?? leadQueues[0]); setSelected([]);
        }}>{leadQueues.map((name) => <option key={name}>{name}</option>)}</select></label>
        <button type="button" className="button button-quiet" onClick={refresh}>Refresh leads</button>
      </div>
      {!manager && <p className="access-notice">Only Founders and Admins can make Stage A decisions.</p>}
      {manager && <div className="workflow-heading">
        <button type="button" className="button button-primary" disabled={busy || !canApprove || !selected.length}
          onClick={() => review('approve_lead', selected)}>Approve selected at Stage A</button>
        <button type="button" className="button button-quiet" disabled={busy || !selected.length}
          onClick={() => review('reject_lead', selected)}>Reject selected</button>
      </div>}
      {message && <p role="status">{message}</p>}
      {(research.error || outreach.error) && <p role="alert">Could not load the review queue. Refresh leads to try again.</p>}
      {!research.data || !outreach.data ? (!research.error && !outreach.error && <p role="status">Loading leads…</p>) :
        leads.length === 0 ? <p className="panel-message">No leads in this queue.</p> :
        <ul className="live-pipeline-list">{leads.map((lead) => {
          const finding = findings.find((item) => item.lead_id === lead.id);
          const leadContacts = contacts.filter((contact) => contact.lead_id === lead.id);
          return <li key={lead.id}>
            {reviewable(lead) && <label><input type="checkbox" checked={selected.includes(lead.id)}
              onChange={() => setSelected((current) => toggleSelected(current, lead.id))} /> Select {String(lead.company_name)}</label>}
            <details>
              <summary>{String(lead.company_name)} · {String(lead.country ?? 'Country unknown')} · {String(lead.pipeline_stage)}</summary>
              <p>Industry {String(lead.industry ?? 'Unknown')} · Legal eligibility {String(lead.legal_eligibility ?? 'Unknown')}
                {' '}· Stage A {lead.lead_approved ? 'approved' : 'required'}</p>
              <h3>{finding?.verified_website_url ? 'Verified company website' : 'Website candidate'}</h3>
              <EvidenceLinks urls={[finding?.verified_website_url ?? lead.website_url]} />
              <h3>Research</h3><p>{String(finding?.summary ?? 'No saved AI research.')}</p>
              <p>Opportunity {String(finding?.opportunity_score ?? '—')} · Service Fit {String(finding?.service_fit_score ?? '—')} ·
                {' '}Confidence {String(finding?.confidence_score ?? '—')}</p>
              <p>{String(finding?.recommended_angle ?? '')}</p>
              <h3>Research sources</h3><EvidenceLinks urls={finding?.source_urls} />
              <h3>Contacts and compliance</h3>
              {!leadContacts.length && <p>Contact Pending</p>}
              {leadContacts.map((contact) => {
                const clearance = reviews.find((item) => item.contact_id === contact.id && item.source_ref === contact.source_ref &&
                  item.email === String(contact.email ?? '').trim().toLowerCase());
                return <div key={contact.id}>
                  <p>{String(contact.full_name ?? contact.email ?? 'Contact')} · {String(contact.designation ?? contact.verification_status ?? 'Unknown')}
                    {' '}· {contact.mailbox_confirmed ? 'Mailbox confirmed' : 'Mailbox unconfirmed'}
                    {' '}· {clearance ? `${String(clearance.subscriber_type)} / ${String(clearance.basis)}` : 'Human compliance review required'}</p>
                  <EvidenceLinks urls={[contact.source_ref]} />
                  {manager && Boolean(contact.email && contact.source_ref) && (!clearance || clearance.basis === 'blocked') && <details>
                    <summary>Review this recipient</summary>
                    <PipelineForm fields={[
                      { name: 'subscriber', label: 'Subscriber type', options: choices(['corporate', 'individual', 'unknown']), initial: 'unknown', required: true },
                      { name: 'legalBasis', label: 'Documented lawful basis', options: [
                        { value: 'blocked', label: 'Block recipient' }, { value: 'consent', label: 'Documented consent' },
                        { value: 'legitimate_interests', label: 'Documented legitimate interests' },
                      ], initial: 'blocked', required: true },
                      { name: 'evidence', label: 'Evidence for this decision', type: 'textarea', required: true },
                    ]} disabled={busy || outreach.busy} action="Record recipient review" onSave={async (fields) => {
                      const saved = await outreach.save('POST', 'recipient-reviews', { ...fields, contactId: contact.id });
                      if (saved) research.reload();
                      return saved;
                    }} />
                  </details>}
                </div>;
              })}
              {manager && leadContacts.some((contact) => contact.email) && <button type="button" className="button button-quiet"
                onClick={onCompliance}>Open recipient compliance review</button>}
              {reviewable(lead) && <div>
                {canApprove && <button type="button" className="button button-primary" disabled={busy}
                  onClick={() => review('approve_lead', [lead.id])}>Approve Stage A</button>}
                <button type="button" className="button button-quiet" disabled={busy}
                  onClick={() => review('reject_lead', [lead.id])}>Reject Stage A</button>
              </div>}
            </details>
          </li>;
        })}</ul>}
    </section>
  </>;
}
