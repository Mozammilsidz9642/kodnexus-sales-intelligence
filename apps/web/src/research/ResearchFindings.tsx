import type { DnsMxCheck, ResearchFinding, ResearchScores } from '@kodnexus/shared';
import { BadgeCheck, FileText, Gauge, MailCheck, ShieldCheck, Target, Waypoints } from 'lucide-react';
import { providerLabels } from './quota-preview.js';

const scoreCards = [
  { key: 'opportunityScore', label: 'Opportunity', icon: Target, tone: 'blue' },
  { key: 'serviceFitScore', label: 'Service Fit', icon: Waypoints, tone: 'violet' },
  { key: 'confidenceScore', label: 'Confidence', icon: Gauge, tone: 'green' },
  { key: 'contactQualityScore', label: 'Contact Quality', icon: MailCheck, tone: 'amber' },
] as const;

const evidenceLabels = {
  confirmed_fact: 'Confirmed Fact',
  ai_inference: 'AI Inference',
  unverified: 'Unverified',
  missing: 'Missing',
} as const;

export function ResearchScoreCards({ scores }: { scores: ResearchScores }) {
  return (
    <div className="research-scores" role="group" aria-label="Research scores">
      {scoreCards.map(({ key, label, icon: Icon, tone }) => (
        <section className="panel research-score" data-tone={tone} key={key}>
          <div className="research-score-label">
            <span className="stat-icon" data-tone={tone}><Icon size={18} aria-hidden="true" /></span>
            <h2>{label}</h2>
          </div>
          <p><strong>{scores[key]}</strong><span> / 100</span></p>
          <meter aria-label={label} min={0} max={100} value={scores[key]} />
        </section>
      ))}
    </div>
  );
}

export function ResearchEvidencePanel({ finding }: { finding: ResearchFinding }) {
  return (
    <section className="panel" aria-label="Research evidence">
      <div className="panel-heading">
        <div className="company-panel-title">
          <span className="stat-icon"><FileText size={20} aria-hidden="true" /></span>
          <div><h2>Evidence</h2><p>{providerLabels[finding.providerUsed]} fixture output</p></div>
        </div>
      </div>
      <p className="research-summary">{finding.businessSummary}</p>
      <ul className="research-evidence-list">
        {finding.evidence.map(({ classification, claim, source }) => (
          <li key={`${classification}:${source}:${claim}`}>
            <span className="research-evidence-badge" data-classification={classification}>
              {evidenceLabels[classification]}
            </span>
            <strong>{claim}</strong>
            <small>Source: {source}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ContactVerificationPanel({ verification }: { verification: DnsMxCheck }) {
  return (
    <section className="panel" aria-label="Contact verification">
      <div className="panel-heading">
        <div className="company-panel-title">
          <span className="stat-icon" data-tone="green"><ShieldCheck size={20} aria-hidden="true" /></span>
          <h2>Contact verification</h2>
        </div>
      </div>
      <dl className="setting-list verification-results">
        <div><dt>MX Valid</dt><dd>{verification.mxValid ? 'Yes' : 'No'}</dd></div>
        <div>
          <dt>Mailbox Confirmed</dt>
          <dd data-confirmed={verification.mailboxConfirmed}>
            {verification.mailboxConfirmed ? 'Yes' : 'Mailbox Unconfirmed'}
          </dd>
        </div>
      </dl>
      {verification.mailboxConfirmation ? (
        <p className="research-contact-note">
          <BadgeCheck size={16} aria-hidden="true" /> {verification.mailboxConfirmation.source}
        </p>
      ) : (
        <p className="research-contact-note">A valid MX result alone cannot confirm a mailbox.</p>
      )}
    </section>
  );
}
