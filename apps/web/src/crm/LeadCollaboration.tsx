import { History, StickyNote, Tags, X } from 'lucide-react';
import type { FormEvent } from 'react';
import type { PreviewLead } from './model.js';

export function LeadCollaboration({
  lead,
  editable,
  onNote,
  onAddTag,
  onRemoveTag,
}: {
  lead: PreviewLead;
  editable: boolean;
  onNote: (body: string) => void;
  onAddTag: (label: string) => void;
  onRemoveTag: (label: string) => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>, field: string, save: (value: string) => void) {
    event.preventDefault();
    if (!editable) return;
    const form = event.currentTarget;
    const value = String(new FormData(form).get(field) ?? '').trim();
    if (!value) return;
    save(value);
    form.reset();
  }

  return (
    <div className="crm-collaboration">
      <section className="panel" aria-label="Lead notes">
        <div className="panel-heading"><h2><StickyNote size={17} aria-hidden="true" /> Notes</h2></div>
        <form aria-label="Add lead note" onSubmit={(event) => submit(event, 'body', onNote)}>
          <fieldset className="company-fields" disabled={!editable}>
            <div className="company-field company-wide">
              <label htmlFor="crm-note">Lead note</label>
              <textarea id="crm-note" name="body" rows={2} required />
            </div>
            <button className="button button-quiet" type="submit" disabled={!editable}>Add note</button>
          </fieldset>
        </form>
        {lead.notes.length > 0 ? (
          <ul className="activity-list crm-note-list">
            {lead.notes.map((note, index) => (
              <li key={lead.notes.length - index}><div><strong>{note.body}</strong><small>{note.actor}</small></div></li>
            ))}
          </ul>
        ) : <p className="panel-message">No notes yet.</p>}
      </section>
      <section className="panel" aria-label="Lead tags">
        <div className="panel-heading"><h2><Tags size={17} aria-hidden="true" /> Tags</h2></div>
        <form aria-label="Add lead tag" onSubmit={(event) => submit(event, 'label', onAddTag)}>
          <fieldset className="company-fields" disabled={!editable}>
            <label className="company-wide">Custom tag<input name="label" required /></label>
            <button className="button button-quiet" type="submit" disabled={!editable}>Add tag</button>
          </fieldset>
        </form>
        {lead.tags.length > 0 ? (
          <ul className="crm-tags">
            {lead.tags.map((tag) => (
              <li key={tag}>
                {tag}
                <button
                  type="button"
                  aria-label={`Remove tag ${tag}`}
                  disabled={!editable}
                  onClick={() => onRemoveTag(tag)}
                ><X size={14} aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        ) : <p className="panel-message">No tags yet.</p>}
      </section>
    </div>
  );
}

export function LeadActivity({ events }: { events: PreviewLead['activity'] }) {
  return (
    <section className="panel" aria-label="Lead activity">
      <div className="panel-heading"><h2>Lead activity</h2></div>
      {events.length ? (
        <ul className="activity-list">
          {events.map((event, index) => (
            <li key={events.length - index}>
              <span className="activity-icon"><History size={17} aria-hidden="true" /></span>
              <div><strong>{event.description}</strong><small>{event.actor} · {new Date(event.createdAt).toLocaleString()}</small></div>
            </li>
          ))}
        </ul>
      ) : <p className="panel-message">No activity for this lead yet.</p>}
    </section>
  );
}
