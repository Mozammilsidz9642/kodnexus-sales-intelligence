import {
  REPLY_CLASSIFICATIONS,
  replyClassificationSchema,
  type SuppressionEntry,
} from '@kodnexus/shared';
import { MailOpen, ShieldBan, Trash2 } from 'lucide-react';
import type { FormEvent } from 'react';
import { FieldSelect, fieldText } from '../company/CompanyFields.js';
import type { OutreachChange, PreviewReply } from './model.js';

export function RepliesAndSuppression({
  replies,
  suppressionEntries,
  editable,
  onChange,
}: {
  replies: PreviewReply[];
  suppressionEntries: SuppressionEntry[];
  editable: boolean;
  onChange: (change: OutreachChange) => void;
}) {
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    onChange({
      type: 'addSuppression',
      emailOrDomain: fieldText(fields, 'emailOrDomain'),
      reason: fieldText(fields, 'reason'),
    });
    form.reset();
  }

  return (
    <>
      <section className="panel" aria-label="Preview replies">
        <div className="panel-heading"><h2><MailOpen size={18} aria-hidden="true" /> Preview replies</h2></div>
        <ul className="outreach-reply-list">
          {replies.map(({ id, senderEmail, bodyExcerpt, classification }) => (
            <li key={id}>
              <strong>{senderEmail}</strong>
              <p>{bodyExcerpt}</p>
              <label>
                Reply classification
                <FieldSelect
                  aria-label="Reply classification"
                  value={classification}
                  disabled={!editable}
                  onChange={(event) => {
                    const parsed = replyClassificationSchema.safeParse(event.target.value);
                    if (editable && parsed.success) onChange({ type: 'classifyReply', id, classification: parsed.data });
                  }}
                >
                  {REPLY_CLASSIFICATIONS.map((option) => <option key={option}>{option}</option>)}
                </FieldSelect>
              </label>
            </li>
          ))}
        </ul>
      </section>
      <section className="panel" aria-label="Suppression list">
        <div className="panel-heading"><h2><ShieldBan size={18} aria-hidden="true" /> Suppression list</h2></div>
        <form aria-label="Add suppression" onSubmit={add}>
          <fieldset className="company-fields outreach-form" disabled={!editable}>
            <label>Email or domain<input name="emailOrDomain" placeholder="example.com" required /></label>
            <label>Reason<input name="reason" required /></label>
            <div className="company-form-actions company-wide">
              <button type="submit" className="button button-primary" disabled={!editable}>Add suppression</button>
            </div>
          </fieldset>
        </form>
        {suppressionEntries.length ? (
          <ul className="activity-list outreach-suppressions">
            {suppressionEntries.map(({ emailOrDomain, reason, source }) => (
              <li key={emailOrDomain}>
                <div><strong>{emailOrDomain}</strong><small>{reason} · {source}</small></div>
                <button
                  type="button"
                  className="icon-button danger-button"
                  aria-label={`Remove suppression for ${emailOrDomain}`}
                  disabled={!editable}
                  onClick={() => onChange({ type: 'removeSuppression', emailOrDomain })}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="panel-message">No preview suppressions.</p>}
      </section>
    </>
  );
}
