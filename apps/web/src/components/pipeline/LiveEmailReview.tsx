import { canManageTeam } from '@kodnexus/shared';
import { useState } from 'react';
import type { WorkspaceSession } from '../AuthWorkspaceGate.js';
import { useLiveData } from '../live-workspace-data.js';
import { hasDraftWork } from './LiveDraftWorkbench.js';
import { PipelineForm, rowsFor, type PipelineRow, type Rows } from './PipelineForm.js';
import { EvidenceLinks, useReviewDecision } from './WorkflowReviewActions.js';
import { awaitingStageB } from './review-queues.js';

type Snapshot = { id: string; snapshotHash: string };
type DraftAction = 'approve_and_queue' | 'reject_draft' | 'regenerate_draft';

function DraftDetails({ draft, data, edit, review, manager, editable, busy, selected, onSelect, onDirty }: {
  draft: PipelineRow; data: Rows; edit: (fields: Record<string, unknown>) => Promise<boolean>;
  review: (action: DraftAction, snapshots: Snapshot[]) => void; manager: boolean; busy: boolean;
  editable: boolean; selected: boolean; onSelect: (snapshot: Snapshot) => void; onDirty: () => void;
}) {
  const [dirty, setDirty] = useState(false);
  const lead = rowsFor(data, 'leads').find(({ id }) => id === draft.lead_id);
  const check = rowsFor(data, 'compliance').find(({ id }) => id === draft.id);
  const hash = typeof draft.content_hash === 'string' ? draft.content_hash : '';
  const snapshot = { id: draft.id, snapshotHash: hash };
  const currentReview = draft.status === 'draft' && Boolean(hash) && !dirty;
  const cleared = check?.block_reason === null && check.suppressed === false;
  const reviewable = manager && currentReview && awaitingStageB(draft, data);
  const queuedOrImmutable = !['draft', 'approved', 'queued', 'blocked', 'failed'].includes(String(draft.status));
  const contacts = rowsFor(data, 'contacts').filter((contact) => contact.lead_id === draft.lead_id && contact.email &&
    rowsFor(data, 'recipientReviews').some((item) => item.contact_id === contact.id && item.basis !== 'blocked' &&
      item.source_ref === contact.source_ref && item.email === String(contact.email).toLowerCase().trim()));

  return <details>
    <summary>{String(draft.subject)} · {String(draft.status)} · {String(lead?.company_name ?? 'Lead')}</summary>
    <div className="email-review-grid">
      <div>
        <h3>Message</h3>
        <p>From {String(draft.sender_email)} · To {String(draft.recipient_email)}</p>
        <p className="review-email-body">{String(draft.body)}</p>
        {editable && !queuedOrImmutable && contacts.length > 0 && <PipelineForm row={draft} disabled={busy}
          className="email-draft-editor" action="Save draft changes" fields={[
            { name: 'contactId', label: 'Recipient', required: true, options: contacts.map((contact) =>
              ({ value: contact.id, label: String(contact.email) })) },
            { name: 'senderEmail', label: 'Sender email', type: 'email', required: true },
            { name: 'subject', label: 'Subject', required: true, wide: true },
            { name: 'body', label: 'Message body', type: 'textarea', required: true, rows: 8 },
            { name: 'scheduledFor', label: 'Scheduled for', type: 'datetime-local' },
          ]} onEdit={() => { setDirty(true); onDirty(); }}
          onSave={async (fields) => {
            const contact = contacts.find(({ id }) => id === fields.contactId);
            if (!contact) return false;
            const saved = await edit({ ...fields, leadId: draft.lead_id, recipientEmail: contact.email });
            if (saved) setDirty(false);
            return saved;
          }} />}
      </div>
      <div>
        <h3>Evidence and compliance</h3>
        <p>Stage A {lead?.lead_approved ? 'approved' : 'required'} · Stage B {draft.email_approved ? 'approved' : 'required'}</p>
        <p>Legal eligibility {String(lead?.legal_eligibility ?? 'Unknown')} · Suppression {
          check?.suppressed === true ? 'matched' : check?.suppressed === false ? 'clear' : 'unavailable'}</p>
        {typeof check?.block_reason === 'string' && <p>Blocked · {check.block_reason.replaceAll('_', ' ')}</p>}
        {!awaitingStageB(draft, data) && draft.status === 'draft' && <p>Rejected. Edit or regenerate before approving.</p>}
        <h4>Recipient evidence</h4><EvidenceLinks urls={[draft.recipient_source_ref]} />
        <h4>Personalization sources</h4><EvidenceLinks urls={draft.personalization_citations} />
        {dirty && <p role="status">Save the edited draft and review the new snapshot before approving.</p>}
        {reviewable && <label><input type="checkbox" checked={selected} disabled={busy}
          onChange={() => onSelect(snapshot)} /> Select reviewed draft</label>}
        <div className="workflow-heading">
          {reviewable && <>
            <button type="button" className="button button-primary" disabled={busy || !cleared}
              onClick={() => review('approve_and_queue', [snapshot])}>Approve Stage B &amp; Queue</button>
            <button type="button" className="button button-quiet" disabled={busy}
              onClick={() => review('reject_draft', [snapshot])}>Reject draft</button>
          </>}
          {manager && currentReview && <button type="button" className="button button-quiet" disabled={busy || !cleared}
            onClick={() => review('regenerate_draft', [snapshot])}>Regenerate with AI</button>}
        </div>
      </div>
    </div>
  </details>;
}

export function LiveEmailReview({ session, awaitingOnly }: { session: WorkspaceSession; awaitingOnly: boolean }) {
  const { data, busy: saving, error, reload, save } = useLiveData<Rows>(session, 'outreach', hasDraftWork);
  const [onlyPending, setOnlyPending] = useState(awaitingOnly);
  const [selected, setSelected] = useState<Snapshot[]>([]);
  const manager = canManageTeam(session.actorRole);
  const editable = manager || session.actorRole === 'Business Developer';
  const refresh = () => { setSelected([]); reload(); };
  const { decide, busy, message } = useReviewDecision(session, refresh);
  const review = (action: DraftAction, snapshots: Snapshot[]) => void decide(action, snapshots, action === 'approve_and_queue'
    ? `Approve Stage B and queue ${snapshots.length} exact reviewed draft(s)?`
    : action === 'regenerate_draft' ? 'Reject this version and queue an AI replacement?' : `Reject ${snapshots.length} reviewed draft(s)?`);
  const drafts = rowsFor(data ?? {}, 'drafts').filter((draft) => !onlyPending || awaitingStageB(draft, data ?? {}));
  const selection = selected.filter(({ id, snapshotHash }) => drafts.some((draft) =>
    draft.id === id && draft.content_hash === snapshotHash && awaitingStageB(draft, data ?? {})));
  const editing = busy || saving;
  return <>
    <div className="page-heading"><h1>Email Review</h1></div>
    <section className="panel live-pipeline-panel">
      <div className="workflow-heading">
        <label>Draft review queue <select value={onlyPending ? 'pending' : 'all'} onChange={(event) => {
          setOnlyPending(event.target.value === 'pending'); setSelected([]);
        }}><option value="all">All drafts</option><option value="pending">Drafts Awaiting Stage B</option></select></label>
        <button type="button" className="button button-quiet" onClick={refresh} disabled={editing}>Refresh drafts</button>
      </div>
      {!manager && <p className="access-notice">Only Founders and Admins can make Stage B decisions.</p>}
      {manager && <div className="workflow-heading">
        <button type="button" className="button button-primary" disabled={editing || selection.length === 0}
          onClick={() => review('approve_and_queue', selection)}>Approve selected &amp; Queue</button>
        <button type="button" className="button button-quiet" disabled={editing || selection.length === 0}
          onClick={() => review('reject_draft', selection)}>Reject selected drafts</button>
      </div>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {!data ? (!error && <p role="status">Loading drafts…</p>) : drafts.length === 0 ?
        <p className="panel-message">No drafts in this queue.</p> : <ul className="live-pipeline-list">{drafts.map((draft) =>
          <li key={draft.id}><DraftDetails key={String(draft.content_hash)} draft={draft} data={data} manager={manager} busy={editing}
            editable={editable} edit={(fields) => editable ? save('PATCH', `drafts/${draft.id}`, fields) : Promise.resolve(false)}
            review={review} selected={selection.some(({ id }) => id === draft.id)}
            onDirty={() => setSelected((current) => current.filter(({ id }) => id !== draft.id))}
            onSelect={(snapshot) => setSelected((current) => current.some(({ id }) => id === snapshot.id)
              ? current.filter(({ id }) => id !== snapshot.id) : current.length < 25 ? [...current, snapshot] : current)} /></li>)}</ul>}
      <p>Queue requests are held for a separately authorized delivery worker. Automatic live sending is disabled.</p>
    </section>
  </>;
}
