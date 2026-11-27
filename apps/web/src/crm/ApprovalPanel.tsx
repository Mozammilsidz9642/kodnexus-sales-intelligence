import { canManageTeam, createEmailSnapshotHash, type Role } from '@kodnexus/shared';
import { FilePenLine, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  approvalStateForLead,
  isLeadEligible,
  validateDraft,
  type CrmChange,
  type PreviewDraft,
  type PreviewLead,
} from './model.js';

export function ApprovalPanel({
  lead,
  role,
  editable,
  onChange,
}: {
  lead: PreviewLead;
  role: Role;
  editable: boolean;
  onChange: (change: CrmChange) => void;
}) {
  const draft = lead.draft;
  const [hashed, setHashed] = useState<{ draft: PreviewDraft; hash: string | null }>();
  const state = approvalStateForLead(lead);
  const canReview = canManageTeam(role);
  const hash = hashed?.draft === draft ? hashed.hash : null;
  const hashReady = !!hash;
  const eligible = isLeadEligible(lead);

  useEffect(() => {
    if (!draft) return;
    const snapshot = validateDraft(draft);
    if (!snapshot) return;
    let active = true;
    void createEmailSnapshotHash(snapshot).then(
      (nextHash) => { if (active) setHashed({ draft, hash: nextHash }); },
      () => { if (active) setHashed({ draft, hash: null }); },
    );
    return () => { active = false; };
  }, [draft]);

  function edit(field: keyof PreviewDraft, value: string) {
    if (editable && state.canPrepareOutreach) onChange({ type: 'editDraft', leadId: lead.id, field, value });
  }

  return (
    <section className="panel" aria-label="Two-stage approvals">
      <div className="panel-heading"><h2>Two-stage approvals</h2></div>
      <div className="crm-approval-steps">
        <div className="crm-approval-step">
          <div>
            <h3><ShieldCheck size={17} aria-hidden="true" /> Stage A · Lead Approval</h3>
            <p role="status">{state.isLeadApproved ? 'Lead approved' : eligible ? 'Approval required before drafting' : 'Lead is ineligible for approval'}</p>
          </div>
          <button
            type="button"
            className="button button-quiet"
            disabled={!canReview || !eligible || state.isLeadApproved}
            onClick={() => onChange({ type: 'approveLead', leadId: lead.id })}
          >
            Approve lead
          </button>
        </div>
        <div className="crm-approval-step">
          <div>
            <h3><FilePenLine size={17} aria-hidden="true" /> Stage B · Email Content Approval</h3>
            <p role="status">{state.isEmailApproved ? 'Email content approved' : state.canPrepareOutreach ? 'Review the current draft' : 'Waiting for Lead Approval'}</p>
          </div>
          {draft ? (
            <button
              type="button"
              className="button button-primary"
              disabled={!canReview || !state.canPrepareOutreach || !hashReady || state.isEmailApproved}
              onClick={() => {
                if (hash) onChange({ type: 'approveEmail', leadId: lead.id, draft, hash });
              }}
            >
              Approve email content
            </button>
          ) : (
            <button
              type="button"
              className="button button-quiet"
              disabled={!editable || !state.canPrepareOutreach}
              onClick={() => onChange({ type: 'createDraft', leadId: lead.id })}
            >
              Create preview draft
            </button>
          )}
        </div>
      </div>
      {lead.emailApproval?.invalidatedAt && (
        <p className="crm-reapproval" role="status">Email approval invalidated. Re-approval required.</p>
      )}
      {draft && (
        <fieldset className="company-fields crm-draft" disabled={!editable || !state.canPrepareOutreach}>
          <legend className="sr-only">Preview email draft</legend>
          <label>Sender email<input name="senderEmail" type="email" value={draft.senderEmail} onChange={(event) => edit('senderEmail', event.target.value)} /></label>
          <label>Recipient email<input name="recipientEmail" type="email" value={draft.recipientEmail} onChange={(event) => edit('recipientEmail', event.target.value)} /></label>
          <label>Subject<input name="subject" value={draft.subject} onChange={(event) => edit('subject', event.target.value)} /></label>
          <label>Scheduled for<input name="scheduledFor" type="datetime-local" value={draft.scheduledFor} onChange={(event) => edit('scheduledFor', event.target.value)} /></label>
          <div className="company-field company-wide">
            <label htmlFor="crm-draft-body">Body</label>
            <textarea id="crm-draft-body" name="body" rows={3} value={draft.body} onChange={(event) => edit('body', event.target.value)} />
          </div>
          <p className="company-wide crm-draft-note">
            {hashed?.draft === draft && hashed.hash === null
              ? 'The draft fingerprint could not be calculated in this browser.'
              : 'Draft and schedule are local preview values.'}
          </p>
        </fieldset>
      )}
    </section>
  );
}
