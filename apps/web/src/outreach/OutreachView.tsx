import { canWrite, type Role, type WorkspaceSettings } from '@kodnexus/shared';
import { BriefcaseBusiness, CalendarDays, Mail } from 'lucide-react';
import { useState } from 'react';
import { CompliancePanel } from './CompliancePanel.js';
import { RepliesAndSuppression } from './RepliesAndSuppression.js';
import { DealPanel, FollowUpsAndMeetings } from './SalesPanels.js';
import type { OutreachChange, OutreachPreview } from './model.js';

const sections = [
  { name: 'Replies & suppression', icon: Mail },
  { name: 'Follow-ups & meetings', icon: CalendarDays },
  { name: 'Deals', icon: BriefcaseBusiness },
] as const;

export function OutreachView({
  role,
  settings,
  outreach,
  onChange,
}: {
  role: Role;
  settings: WorkspaceSettings;
  outreach: OutreachPreview;
  onChange: (change: OutreachChange) => void;
}) {
  const [section, setSection] = useState<(typeof sections)[number]['name']>('Replies & suppression');
  const editable = canWrite(role);
  const { replies, suppressionEntries, optedOutRecipients, tasks, meetings, deal } = outreach;

  return (
    <>
      <div className="page-heading">
        <h1>Outreach &amp; Sales</h1>
        <p>Check outreach guardrails and manage replies, follow-ups, and deals.</p>
      </div>
      <p className="crm-preview-note">Synthetic preview fixtures. Changes stay here and no email is sent.</p>
      {!editable && <p className="access-notice company-access">Read-only for your selected role.</p>}
      <div className="outreach-layout">
        <CompliancePanel settings={settings} suppressionEntries={suppressionEntries} optedOutRecipients={optedOutRecipients} />
        <div className="outreach-column">
          <nav className="company-sections outreach-sections" aria-label="Outreach and sales sections">
            {sections.map(({ name, icon: Icon }) => (
              <button type="button" key={name} aria-current={section === name ? 'page' : undefined} onClick={() => setSection(name)}>
                <Icon size={17} aria-hidden="true" /> {name}
              </button>
            ))}
          </nav>
          {section === 'Replies & suppression' && (
            <RepliesAndSuppression key={role} replies={replies} suppressionEntries={suppressionEntries} editable={editable} onChange={onChange} />
          )}
          {section === 'Follow-ups & meetings' && (
            <FollowUpsAndMeetings key={role} tasks={tasks} meetings={meetings} editable={editable} onChange={onChange} />
          )}
          {section === 'Deals' && <DealPanel key={role} deal={deal} editable={editable} onChange={onChange} />}
        </div>
      </div>
    </>
  );
}
