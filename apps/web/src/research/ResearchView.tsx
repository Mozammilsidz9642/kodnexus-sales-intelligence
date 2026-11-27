import { canWrite, type Role } from '@kodnexus/shared';
import { FlaskConical } from 'lucide-react';
import { useState } from 'react';
import { FieldSelect } from '../company/CompanyFields.js';
import { researchFixtures } from './fixtures.js';
import { QuotaInspector } from './QuotaInspector.js';
import { ContactVerificationPanel, ResearchEvidencePanel, ResearchScoreCards } from './ResearchFindings.js';
import type { QuotaChange, QuotaPreview } from './quota-preview.js';

export function ResearchView({
  role,
  quota,
  onQuotaChange,
}: {
  role: Role;
  quota: QuotaPreview;
  onQuotaChange: (change: QuotaChange) => void;
}) {
  const [fixtureId, setFixtureId] = useState(researchFixtures[0].finding.leadId);
  const fixture = researchFixtures.find(({ finding }) => finding.leadId === fixtureId) ?? researchFixtures[0];

  return (
    <>
      <div className="page-heading">
        <h1>Research &amp; Evidence</h1>
        <p>Review score dimensions, evidence, and contact verification.</p>
      </div>
      <section className="panel research-fixture">
        <div className="company-panel-title">
          <span className="stat-icon"><FlaskConical size={20} aria-hidden="true" /></span>
          <div><h2>Preview fixtures</h2><p>Synthetic lead records for demonstration.</p></div>
        </div>
        <label>
          Preview lead
          <FieldSelect aria-label="Preview lead" value={fixtureId} onChange={(event) => setFixtureId(event.target.value)}>
            {researchFixtures.map(({ title, finding }) => (
              <option key={finding.leadId} value={finding.leadId}>{title}</option>
            ))}
          </FieldSelect>
        </label>
      </section>
      <ResearchScoreCards scores={fixture.finding} />
      <div className="research-detail">
        <ResearchEvidencePanel finding={fixture.finding} />
        <div className="research-detail-stack">
          <ContactVerificationPanel verification={fixture.verification} />
          <QuotaInspector key={role} quota={quota} editable={canWrite(role)} onChange={onQuotaChange} />
        </div>
      </div>
    </>
  );
}
