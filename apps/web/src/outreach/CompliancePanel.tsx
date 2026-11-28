import {
  createEmailSnapshotHash,
  evaluatePreSendCompliance,
  type PreSendBlockReason,
  type PreSendComplianceResult,
  type WorkspaceSettings,
} from '@kodnexus/shared';
import { ShieldCheck, ShieldX } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { FieldSelect } from '../company/CompanyFields.js';
import { previewDrafts } from './fixtures.js';
import type { OutreachPreview } from './model.js';

const reasonLabels: Record<PreSendBlockReason, string> = {
  invalid_compliance_input: 'The compliance inputs could not be validated.',
  emergency_kill_switch: 'The workspace emergency kill switch is active.',
  legal_eligibility_unknown: 'Legal eligibility is unknown.',
  legal_eligibility_ineligible: 'The recipient is legally ineligible.',
  lead_opted_out: 'The recipient has opted out.',
  lead_do_not_contact: 'The lead is marked Do Not Contact.',
  lead_archived: 'The lead is archived.',
  recipient_suppressed: 'The recipient address or domain is suppressed.',
  stage_a_not_approved: 'Stage A Lead Approval is missing.',
  stage_b_not_approved: 'Stage B Email Content Approval is missing.',
  approved_snapshot_missing: 'The approved email snapshot is missing.',
  approved_snapshot_mismatch: 'The draft changed after approval. Re-approval is required.',
  snapshot_unavailable: 'The current email snapshot could not be verified.',
  daily_send_cap_reached: 'The workspace daily send cap is reached.',
  duplicate_send: 'This preview message was already marked sent.',
};

type CheckContext = Pick<OutreachPreview, 'suppressionEntries' | 'optedOutRecipients'>;
type CheckResult = {
  request: object;
  result: PreSendComplianceResult;
};

export function CompliancePanel({
  settings,
  suppressionEntries,
  optedOutRecipients,
}: CheckContext & { settings: WorkspaceSettings }) {
  const [fixtureId, setFixtureId] = useState(previewDrafts[0].id);
  const [completed, setCompleted] = useState<CheckResult>();
  const fixture = previewDrafts.find(({ id }) => id === fixtureId) ?? previewDrafts[0];
  const { dailySendCap, emergencyKillSwitch } = settings;
  const request = useMemo(() => ({
    ...fixture.flags,
    optedOut: fixture.flags.optedOut ||
      optedOutRecipients.includes(fixture.draft.recipientEmail.toLowerCase()),
    dailySendCap,
    emergencyKillSwitch,
    sentTodayCount: fixture.alreadySent ? 1 : 0,
    alreadySent: fixture.alreadySent,
    suppressionEntries,
  }), [fixture, dailySendCap, emergencyKillSwitch, suppressionEntries, optedOutRecipients]);
  const result = completed?.request === request ? completed.result : null;

  useEffect(() => {
    let active = true;
    async function check() {
      const approvedSnapshotHash = fixture.approvedSnapshot
        ? await createEmailSnapshotHash(fixture.approvedSnapshot)
        : null;
      return evaluatePreSendCompliance({ ...request, draft: { ...fixture.draft, approvedSnapshotHash } });
    }
    void check().then(
      (outcome) => { if (active) setCompleted({ request, result: outcome }); },
      () => {
        if (active) {
          setCompleted({ request, result: { canSend: false, blockReasons: ['snapshot_unavailable'] } });
        }
      },
    );
    return () => { active = false; };
  }, [fixture, request]);

  return (
    <section className="panel outreach-compliance" aria-label="Pre-send compliance">
      <div className="panel-heading">
        <div className="company-panel-title">
          <span className="stat-icon"><ShieldCheck size={20} aria-hidden="true" /></span>
          <div><h2>Pre-send compliance</h2><p>Draft, approvals, and workspace limits</p></div>
        </div>
      </div>
      <label className="outreach-fixture-select">
        Preview draft
        <FieldSelect
          aria-label="Preview draft"
          value={fixtureId}
          onChange={(event) => setFixtureId(event.target.value)}
        >
          {previewDrafts.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
        </FieldSelect>
      </label>
      <dl className="setting-list outreach-draft-details">
        <div><dt>Sender</dt><dd>{fixture.draft.senderEmail}</dd></div>
        <div><dt>Recipient</dt><dd>{fixture.draft.recipientEmail}</dd></div>
        <div><dt>Subject</dt><dd>{fixture.draft.subject}</dd></div>
        <div><dt>Legal eligibility</dt><dd className="outreach-status">{fixture.flags.legalEligibility}</dd></div>
        <div><dt>Daily send cap</dt><dd>{request.sentTodayCount} / {dailySendCap}</dd></div>
        <div><dt>Emergency kill switch</dt><dd>{emergencyKillSwitch ? 'On' : 'Off'}</dd></div>
      </dl>
      <details className="outreach-preview-body">
        <summary>Preview message</summary>
        <p>{fixture.draft.body}</p>
      </details>
      <div className="outreach-check" data-can-send={result?.canSend}>
        <div className="outreach-check-heading">
          {result?.canSend === false ? <ShieldX size={19} aria-hidden="true" /> : <ShieldCheck size={19} aria-hidden="true" />}
          <output aria-label="canSend">{result ? `canSend: ${result.canSend}` : 'Checking compliance…'}</output>
        </div>
        {result?.blockReasons.length ? (
          <ul aria-label="blockReasons">
            {result.blockReasons.map((reason) => (
              <li key={reason}><span>{reasonLabels[reason]}</span><code>{reason}</code></li>
            ))}
          </ul>
        ) : result && <p>No compliance blocks for this preview.</p>}
      </div>
    </section>
  );
}
