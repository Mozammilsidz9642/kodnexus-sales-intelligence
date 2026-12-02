import { canManageTeam, type Role } from '@kodnexus/shared';
import { Building2, Layers3, LockKeyhole, Megaphone, Target } from 'lucide-react';
import { useState } from 'react';
import { CompanyOfferingsPanel } from './CompanyOfferingsPanel.js';
import { CompanyProfilePanel } from './CompanyProfilePanel.js';
import { CampaignPanel, IdealCustomerPanel } from './TargetingPanels.js';
import { canPlanCampaigns, type CompanyChange, type CompanyState } from './model.js';

const sections = [
  { name: 'Company profile', icon: Building2 },
  { name: 'Offerings', icon: Layers3 },
  { name: 'ICPs', icon: Target },
  { name: 'Campaigns', icon: Megaphone },
] as const;

export function CompanyCampaignsView({
  company,
  role,
  live = false,
  onChange,
  onSectionChange,
}: {
  company: CompanyState;
  role: Role;
  live?: boolean;
  onChange: (change: CompanyChange) => void;
  onSectionChange: () => void;
}) {
  const [section, setSection] = useState<(typeof sections)[number]['name']>('Company profile');
  const plansCampaign = section === 'ICPs' || section === 'Campaigns';
  const editable = plansCampaign ? canPlanCampaigns(role) : canManageTeam(role);
  const editors = plansCampaign ? 'Founders, Admins, and Business Developers' : 'Founders and Admins';

  return (
    <>
      <div className="page-heading">
        <h1>Company &amp; Campaigns</h1>
        <p>Define what you offer, who you want to reach, and how to organize campaigns.</p>
      </div>
      <nav className="company-sections" aria-label="Company and campaign sections">
        {sections.map(({ name, icon: Icon }) => (
          <button
            type="button"
            key={name}
            aria-current={section === name ? 'page' : undefined}
            onClick={() => {
              setSection(name);
              onSectionChange();
            }}
          >
            <Icon size={17} aria-hidden="true" /> {name}
          </button>
        ))}
      </nav>
      {!editable && (
        <p className="access-notice company-access">
          <LockKeyhole size={16} aria-hidden="true" /> {live ? `Only ${editors} can edit this section.` : 'Read-only for your selected role.'}
        </p>
      )}
      {section === 'Company profile' && (
        <CompanyProfilePanel key={role} profile={company.profile} editable={editable} onChange={onChange} />
      )}
      {section === 'Offerings' && (
        <CompanyOfferingsPanel key={role} offerings={company.offerings} editable={editable} onChange={onChange} />
      )}
      {section === 'ICPs' && (
        <IdealCustomerPanel key={role} icps={company.icps} editable={editable} onChange={onChange} />
      )}
      {section === 'Campaigns' && (
        <CampaignPanel key={role} {...company} editable={editable} onChange={onChange} />
      )}
    </>
  );
}
