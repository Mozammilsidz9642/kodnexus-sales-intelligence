import { dealSchema, type Deal, type FollowUpTask, type Meeting } from '@kodnexus/shared';
import { BriefcaseBusiness, CalendarDays, ListTodo } from 'lucide-react';
import type { FormEvent } from 'react';
import { FieldSelect, fieldNumber, fieldText } from '../company/CompanyFields.js';
import { fixtureLeadId } from './fixtures.js';
import type { OutreachChange } from './model.js';

type Controls = { editable: boolean; onChange: (change: OutreachChange) => void };

export function FollowUpsAndMeetings({
  tasks,
  meetings,
  editable,
  onChange,
}: Controls & { tasks: FollowUpTask[]; meetings: Meeting[] }) {
  function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const fields = new FormData(event.currentTarget);
    onChange({
      type: 'createTask', leadId: fixtureLeadId,
      title: fieldText(fields, 'title'), dueDate: fieldText(fields, 'dueDate'),
    });
    event.currentTarget.reset();
  }

  function createMeeting(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const fields = new FormData(event.currentTarget);
    const scheduled = new Date(fieldText(fields, 'scheduledAt'));
    onChange({
      type: 'createMeeting', leadId: fixtureLeadId, title: fieldText(fields, 'title'),
      scheduledAt: Number.isFinite(scheduled.getTime()) ? scheduled.toISOString() : '',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    event.currentTarget.reset();
  }

  return (
    <>
      <section className="panel" aria-label="Preview follow-up tasks">
        <div className="panel-heading"><h2><ListTodo size={18} aria-hidden="true" /> Follow-up tasks</h2></div>
        <form aria-label="Create follow-up task" onSubmit={createTask}>
          <fieldset className="company-fields outreach-form" disabled={!editable}>
            <label>Task title<input name="title" required /></label>
            <label>Due date<input name="dueDate" type="date" required /></label>
            <div className="company-form-actions company-wide">
              <button type="submit" className="button button-primary" disabled={!editable}>Create task</button>
            </div>
          </fieldset>
        </form>
        <ul className="activity-list">
          {tasks.map(({ title, dueDate, status }, index) => (
            <li key={index}><div><strong>{title}</strong><small>{dueDate} · {status}</small></div></li>
          ))}
        </ul>
      </section>
      <section className="panel" aria-label="Preview meetings">
        <div className="panel-heading"><h2><CalendarDays size={18} aria-hidden="true" /> Meetings</h2></div>
        <form aria-label="Create preview meeting" onSubmit={createMeeting}>
          <fieldset className="company-fields outreach-form" disabled={!editable}>
            <label>Meeting title<input name="title" required /></label>
            <label>Local date and time<input name="scheduledAt" type="datetime-local" required /></label>
            <div className="company-form-actions company-wide">
              <button type="submit" className="button button-primary" disabled={!editable}>Create meeting</button>
            </div>
          </fieldset>
        </form>
        <ul className="activity-list">
          {meetings.map(({ title, scheduledAt, timezone, status }, index) => (
            <li key={index}>
              <div><strong>{title}</strong><small>{new Date(scheduledAt).toLocaleString(undefined, { timeZone: timezone })} · {timezone} · {status}</small></div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

const dealStatusFields = [
  { name: 'proposalStatus', label: 'Proposal status', options: dealSchema.shape.proposalStatus.removeDefault().options },
  { name: 'negotiationStatus', label: 'Negotiation status', options: dealSchema.shape.negotiationStatus.removeDefault().options },
  { name: 'outcome', label: 'Outcome', options: dealSchema.shape.outcome.removeDefault().options },
] as const;

export function DealPanel({ deal, editable, onChange }: Controls & { deal: Deal }) {
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const fields = new FormData(event.currentTarget);
    onChange({
      type: 'updateDeal',
      fields: {
        proposalStatus: fieldText(fields, 'proposalStatus'),
        negotiationStatus: fieldText(fields, 'negotiationStatus'),
        outcome: fieldText(fields, 'outcome'),
        estimatedValue: fieldText(fields, 'estimatedValue') ? fieldNumber(fields, 'estimatedValue') : null,
        collectedRevenue: fieldNumber(fields, 'collectedRevenue'),
        deliveryExpenses: fieldNumber(fields, 'deliveryExpenses'),
      },
    });
  }

  const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: deal.currency });

  return (
    <section className="panel" aria-label="Preview deal">
      <div className="panel-heading">
        <div>
          <h2><BriefcaseBusiness size={18} aria-hidden="true" /> {deal.projectTitle}</h2>
          <p>{deal.clientName} · {deal.currency}</p>
        </div>
      </div>
      <dl className="setting-list outreach-deal-totals">
        <div><dt>Saved outcome</dt><dd className="outreach-status">{deal.outcome}</dd></div>
        <div><dt>Collected revenue</dt><dd>{currency.format(deal.collectedRevenue)}</dd></div>
        <div><dt>Delivery expenses</dt><dd>{currency.format(deal.deliveryExpenses)}</dd></div>
        <div><dt>Net revenue</dt><dd>{currency.format(deal.collectedRevenue - deal.deliveryExpenses)}</dd></div>
      </dl>
      <form aria-label="Update preview deal" onSubmit={save}>
        <fieldset className="company-fields outreach-form" disabled={!editable}>
          {dealStatusFields.map(({ name, label, options }) => (
            <label key={name}>
              {label}
              <FieldSelect aria-label={label} name={name} defaultValue={deal[name]}>
                {options.map((value) => (
                  <option key={value} value={value}>{value[0]?.toUpperCase()}{value.slice(1).replaceAll('_', ' ')}</option>
                ))}
              </FieldSelect>
            </label>
          ))}
          <label>Estimated value<input name="estimatedValue" type="number" min={0} step="any" defaultValue={deal.estimatedValue ?? ''} /></label>
          <label>Collected revenue<input name="collectedRevenue" type="number" min={0} step="any" required defaultValue={deal.collectedRevenue} /></label>
          <label>Delivery expenses<input name="deliveryExpenses" type="number" min={0} step="any" required defaultValue={deal.deliveryExpenses} /></label>
          <div className="company-form-actions company-wide">
            <button type="submit" className="button button-primary" disabled={!editable}>Save deal</button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
