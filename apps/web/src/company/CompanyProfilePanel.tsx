import type { CompanyProfile } from '@kodnexus/shared';
import { Globe2, ShieldCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { fieldList, fieldText } from './CompanyFields.js';
import type { CompanyChange } from './model.js';

export function CompanyProfilePanel({
  profile,
  editable,
  onChange,
}: {
  profile: CompanyProfile | null;
  editable: boolean;
  onChange: (change: CompanyChange) => void;
}) {
  const [dirty, setDirty] = useState(false);
  useEffect(() => setDirty(false), [profile]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const form = new FormData(event.currentTarget);
    onChange({
      type: 'saveProfile',
      fields: {
        websiteUrl: fieldText(form, 'websiteUrl'),
        summary: fieldText(form, 'summary'),
        targetMarkets: fieldList(form, 'targetMarkets'),
        capabilities: fieldList(form, 'capabilities', /\n/),
        opportunities: fieldList(form, 'opportunities', /\n/),
      },
    });
  }

  return (
    <section className="panel company-editor" aria-label="Company profile">
      <div className="panel-heading">
        <div className="company-panel-title">
          <span className="stat-icon"><Globe2 size={20} aria-hidden="true" /></span>
          <div><h2>Company profile</h2><p>Website, markets, and research notes</p></div>
        </div>
        <span className="company-chip" data-approved={Boolean(profile?.approvedAt)}>
          {profile?.approvedAt ? 'Approved' : profile ? 'Awaiting approval' : 'Unsaved'}
        </span>
      </div>
      <form aria-label="Edit company profile" onSubmit={save} onChange={() => setDirty(true)}>
        <fieldset className="company-fields" disabled={!editable}>
          <label>
            Website URL
            <input type="url" name="websiteUrl" required defaultValue={profile?.websiteUrl} placeholder="https://company.com" />
          </label>
          <label>
            Target markets
            <input name="targetMarkets" defaultValue={profile?.targetMarkets.join(', ')} placeholder="United Kingdom, Germany" />
          </label>
          <div className="company-field company-wide">
            <label htmlFor="company-summary">Summary</label>
            <textarea id="company-summary" name="summary" rows={3} required defaultValue={profile?.summary} />
          </div>
          <div className="company-field">
            <label htmlFor="company-capabilities">Capabilities</label>
            <textarea id="company-capabilities" name="capabilities" rows={3} defaultValue={profile?.capabilities.join('\n')} placeholder="One capability per line" />
          </div>
          <div className="company-field">
            <label htmlFor="company-opportunities">Opportunities</label>
            <textarea id="company-opportunities" name="opportunities" rows={3} defaultValue={profile?.opportunities.join('\n')} placeholder="One opportunity per line" />
          </div>
          <div className="company-form-actions company-wide">
            <p>{dirty ? 'Save changes before approval.' : 'Approval applies to the saved profile.'}</p>
            <button
              type="button"
              className="button button-quiet"
              disabled={!editable || !profile || dirty || Boolean(profile.approvedAt)}
              onClick={() => onChange({ type: 'approveProfile', approvedAt: new Date().toISOString() })}
            >
              <ShieldCheck size={16} aria-hidden="true" /> Approve profile
            </button>
            <button type="submit" className="button button-primary" disabled={!editable}>Save profile</button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
