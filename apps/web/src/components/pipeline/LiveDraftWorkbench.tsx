import {
  choices, labelFor, PipelineCollection, PipelineForm, rowsFor, type Field, type PipelineRow, type Rows, type Save,
} from './PipelineForm.js';

const required = (name: string, label: string, type?: Field['type']): Field => ({ name, label, type, required: true });
const reasons: Record<string, string> = {
  kill_switch: 'Emergency kill switch is active',
  campaign_inactive: 'Campaign or offering is inactive',
  india_excluded: 'India is excluded for this campaign',
  stage_a_required: 'Stage A approval required',
  legal_ineligible: 'Legal eligibility required',
  recipient_review_required: 'Current recipient review required',
  suppressed: 'Recipient or domain is suppressed',
  research_required: 'Saved AI research required',
};

export const hasDraftWork = (data: Rows) => rowsFor(data, 'draftJobs').some(({ status }) => status === 'queued' || status === 'running') ||
  rowsFor(data, 'drafts').some(({ status }) => status === 'queued' || status === 'sending');

export function LiveDraftWorkbench({ data, approved, sales, manager, save, refresh }: {
  data: Rows; approved: PipelineRow[]; sales: boolean; manager: boolean; save: Save; refresh: () => void;
}) {
  const leads = rowsFor(data, 'leads');
  const contacts = rowsFor(data, 'contacts').filter((contact) => Boolean(contact.email && contact.source_ref));
  const reviews = rowsFor(data, 'recipientReviews');
  const permitted = contacts.filter((contact) => approved.some(({ id }) => id === contact.lead_id) &&
    reviews.some((review) => review.contact_id === contact.id && review.basis !== 'blocked' &&
      review.email === String(contact.email).trim().toLowerCase() && review.source_ref === contact.source_ref));
  const option = (contact: PipelineRow) => ({ value: contact.id, label: `${String(contact.email)} · ${
    String(leads.find(({ id }) => id === contact.lead_id)?.company_name ?? 'Lead')}` });
  const contactField = { ...required('contactId', 'Reviewed recipient'), options: permitted.map(option) };
  const saveDraft: Save = async (method, path, values) => {
    if (!values || typeof values !== 'object' || !('contactId' in values)) return false;
    const contact = permitted.find(({ id }) => id === values.contactId);
    return contact ? save(method, path, { ...values, leadId: contact.lead_id, recipientEmail: contact.email }) : false;
  };

  return <>
    <section className="panel live-pipeline-panel" aria-label="AI outreach drafts">
      <div className="panel-heading"><h2>AI outreach drafts</h2><button type="button" className="button button-quiet" onClick={refresh}>Refresh drafts</button></div>
      {sales && <PipelineForm fields={[contactField, required('senderEmail', 'Draft sender email', 'email')]}
        disabled={!permitted.length} action="Queue AI draft" onSave={(values) => save('POST', 'draft-jobs', values)} />}
      {sales && !permitted.length && <p>Approve Stage A in CRM and record a recipient review to queue a draft.</p>}
      <ul className="live-pipeline-list">{rowsFor(data, 'draftJobs').map((job) => <li key={job.id}>
        {String(leads.find(({ id }) => id === job.lead_id)?.company_name ?? 'Lead')} · {String(job.status)}
        {typeof job.error_code === 'string' && <span> · {reasons[job.error_code] ?? job.error_code.replaceAll('_', ' ')}</span>}
      </li>)}</ul>
    </section>
    {manager && <section className="panel live-pipeline-panel" aria-label="Recipient compliance review">
      <div className="panel-heading"><h2>Recipient compliance review</h2></div>
      <PipelineForm fields={[
        { ...required('contactId', 'Contact with source evidence'), options: contacts.map(option) },
        { ...required('subscriber', 'Subscriber type'), options: choices(['corporate', 'individual', 'unknown']), initial: 'unknown' },
        { ...required('legalBasis', 'Lawful basis'), options: [
          { value: 'blocked', label: 'Block recipient' }, { value: 'consent', label: 'Documented consent' },
          { value: 'legitimate_interests', label: 'Documented legitimate interests' },
        ], initial: 'blocked' },
        required('evidence', 'Recipient provenance and lawful basis evidence', 'textarea'),
      ]} disabled={!contacts.length} action="Record recipient review" onSave={(values) => save('POST', 'recipient-reviews', values)} />
    </section>}
    <PipelineCollection title="Email drafts and queue" path="drafts" records={rowsFor(data, 'drafts')}
      recordLabel={(row) => labelFor(row, 'subject')} write={sales && permitted.length > 0}
      editorClassName="email-draft-editor" editAction="Save draft changes"
      restriction={!manager ? 'Only Founders and Admins can grant Stage B approval.' : undefined}
      save={saveDraft} canEditRecord={(row) => approved.some(({ id }) => id === row.lead_id) &&
        ['draft', 'approved', 'queued', 'blocked', 'failed'].includes(String(row.status))}
      fields={[
        contactField, required('senderEmail', 'Sender email', 'email'),
        { ...required('subject', 'Subject'), wide: true, hint: 'Make it specific to the recipient and keep it short.' },
        { ...required('body', 'Message body', 'textarea'), rows: 10,
          hint: 'Use short paragraphs, one clear question, and a Kodnexus sign-off. Check that each claim is supported by the source evidence.' },
        { name: 'scheduledFor', label: 'Scheduled for', type: 'datetime-local' },
      ]}>
      {(draft, hasUnsavedEdits) => {
        const lead = leads.find(({ id }) => id === draft.lead_id);
        const stageA = approved.some(({ id }) => id === draft.lead_id);
        const stageB = rowsFor(data, 'approvals').find((approval) => approval.draft_id === draft.id && approval.stage === 'email_approval');
        const approvedB = draft.email_approved === true && stageB?.decision === 'approved' && !stageB.invalidated_at &&
          stageB.snapshot_hash === draft.content_hash;
        const check = rowsFor(data, 'compliance').find(({ id }) => id === draft.id);
        const cleared = check?.block_reason === null && check.suppressed === false;
        return <>
          <p>{String(draft.status)} · Stage A {stageA ? 'approved' : 'required'} · Stage B {approvedB ? 'approved' : 'required'}</p>
          <p>Legal eligibility {String(lead?.legal_eligibility ?? 'Unknown')} · Suppression {check?.suppressed === true
            ? 'matched' : check?.suppressed === false ? 'clear' : 'unavailable'}</p>
          {typeof check?.block_reason === 'string' && <p>{reasons[check.block_reason] ?? check.block_reason}</p>}
          <p>To {String(draft.recipient_email)} · Source {String(draft.recipient_source_ref ?? 'Review required')}</p>
          <p className="field-hint">Saving a change to approved content or recipient details requires a new Stage B review.</p>
          {hasUnsavedEdits && <p role="status" className="access-notice">Save your draft changes before approving or queueing this message.</p>}
          {typeof draft.generation_provider === 'string' && <>
            <p>{draft.generation_provider} · {String(draft.generation_model)}</p>
            <p>Follow-up angle for review · {String(draft.follow_up_angle)}</p>
            {Array.isArray(draft.personalization_citations) && <ul>{draft.personalization_citations.map((url: unknown) =>
              typeof url === 'string' && /^https?:\/\//i.test(url) && <li key={url}><a href={url} rel="noreferrer" target="_blank">{url}</a></li>)}</ul>}
          </>}
          {manager && draft.status === 'draft' && <button type="button" className="button button-primary"
            disabled={hasUnsavedEdits || !cleared || !stageA || !draft.content_hash}
            onClick={() => {
              if (!hasUnsavedEdits && cleared && stageA && draft.content_hash &&
                window.confirm(`Approve this exact draft for ${String(draft.recipient_email)}? Stage B allows queueing after compliance checks.`)) {
                void save('POST', 'approvals', { stage: 'email_approval', leadId: draft.lead_id, draftId: draft.id,
                  snapshotHash: draft.content_hash });
              }
            }}>Approve Stage B</button>}
          {sales && (draft.status === 'approved' || draft.status === 'queued') && <button type="button" className="button button-quiet"
            disabled={draft.status !== 'queued' && (hasUnsavedEdits || !cleared || !stageA || !approvedB)}
            onClick={() => { void save('POST', `drafts/${draft.id}/${draft.status === 'queued' ? 'cancel' : 'queue'}`); }}>
            {draft.status === 'queued' ? 'Cancel queue request' : 'Queue approved draft'}
          </button>}
        </>;
      }}
    </PipelineCollection>
  </>;
}
