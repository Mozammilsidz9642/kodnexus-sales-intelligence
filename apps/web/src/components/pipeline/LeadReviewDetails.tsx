import { useId, useState } from 'react';
import { choices, PipelineForm, type PipelineRow } from './PipelineForm.js';
import { EvidenceLinks } from './WorkflowReviewActions.js';

const categories: Record<string, string> = {
  named_professional: 'Named professional', generic_business: 'Generic business', public_director: 'Public director',
};
const claimLabels: Record<string, string> = {
  summary: 'Finding', pain_point: 'Pain point to investigate', tech_stack: 'Technology signal',
  buying_trigger: 'Possible buying trigger', opportunity: 'Opportunity to test',
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record).filter((item) => item !== undefined) : [];
}

function label(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function sourceLink(value: unknown, httpsOnly = false) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const url = new URL(value);
    return !url.username && !url.password && (url.protocol === 'https:' || (!httpsOnly && url.protocol === 'http:')) ? url.href : undefined;
  } catch { return undefined; }
}

export function SafeSource({ url, children }: { url: unknown; children?: string }) {
  const href = sourceLink(url);
  return href ? <a href={href} target="_blank" rel="noreferrer">{children ?? href}</a> : null;
}

export function LeadScores({ research }: { research?: PipelineRow }) {
  return <dl className="lead-review-scores">{(['Service Fit', 'Opportunity', 'Confidence'] as const).map((title) => {
    const value = research?.[`${title.toLowerCase().replace(' ', '_')}_score`];
    return <div key={title}><dt>{title}</dt><dd>{typeof value === 'number' && Number.isFinite(value) ? `${value}/100` : '—'}</dd></div>;
  })}</dl>;
}

export function LeadResearchEvidence({ research }: { research?: PipelineRow }) {
  const grounding = record(research?.grounding);
  const claims = records(grounding?.claims);
  const sources = new Map(records(research?.evidence_sources).map((source) => [source.id, source.url]));
  const missing = Array.isArray(grounding?.missingEvidence) ? grounding.missingEvidence.filter((note): note is string => typeof note === 'string') : [];
  return <section className="lead-review-block" aria-label="Evidence-grounded AI research summary">
      <h3>Evidence-Grounded AI Research</h3>
      <p>{label(research?.summary) || 'No saved AI research.'}</p>
      {label(research?.recommended_angle) && <p>{label(research?.recommended_angle)}</p>}
      {claims.length > 0 && <ul className="lead-evidence-list">{claims.map((claim, index) => {
        const evidenceId = label(claim.evidenceId);
        const url = sources.get(evidenceId);
        return <li key={`${evidenceId}:${index}`}>
          <strong>{claimLabels[label(claim.kind)] ?? 'Evidence'}</strong>
          <p>{label(claim.quote)}</p>
          {sourceLink(url) ? <SafeSource url={url}>{`Source ${evidenceId}`}</SafeSource> : <small>Source link unavailable</small>}
        </li>;
      })}</ul>}
      {Array.isArray(research?.source_urls) && research.source_urls.length > 0 && <details>
        <summary>All research sources</summary><EvidenceLinks urls={research.source_urls.map((url) => sourceLink(url))} />
      </details>}
      <h4>Missing Evidence</h4>
      {missing.length ? <ul className="lead-evidence-list">{missing.map((note, index) => <li key={index}>{note}</li>)}</ul> :
        <p>No missing-evidence notes saved.</p>}
  </section>;
}

export function RegistryDirectors({ research }: { research?: PipelineRow }) {
  const directors = records(research?.officer_provenance).flatMap((source) =>
    records(record(source.metadata_json)?.officers)
      .filter((officer) => officer.officer_role === 'director' && !officer.resigned_on && label(officer.name))
      .map((officer) => ({ name: label(officer.name), source: source.source_url })),
  );
  if (!directors.length) return null;
  return <ul className="lead-evidence-list">{directors.map(({ name, source }, index) => <li key={index}>
    <strong>{name}</strong>
    <p><span className="worker-badge">Registry Director (Companies House)</span></p>
    <SafeSource url={source}>Companies House officer register</SafeSource>
  </li>)}</ul>;
}

type RecordReview = (fields: Record<string, unknown>) => Promise<boolean>;

export function LeadContact({ contact, verifiedWebsite, manager, busy, onSave }: {
  contact: PipelineRow; verifiedWebsite?: string; manager: boolean; busy: boolean; onSave: RecordReview;
}) {
  const evidenceId = useId();
  const [assessment, setAssessment] = useState('');
  const provenance = record(contact.public_source_evidence);
  const category = label(provenance?.contactCategory);
  const source = sourceLink(contact.source_ref);
  const provenanceSource = sourceLink(provenance?.source);
  const officialOrigin = verifiedWebsite && new URL(verifiedWebsite).origin;
  const websiteEvidence = Boolean(provenanceSource && source === provenanceSource && new URL(provenanceSource).origin === officialOrigin);
  const email = label(contact.email);
  const designation = label(contact.designation);
  const founderTitle = /\b(?:co[- ]founder|founder)\b/i.exec(designation)?.[0].toLowerCase().replace(' ', '-');
  const publishedTitle = /\b(?:co[- ]founder|founder)\b/i.exec(label(provenance?.excerpt))?.[0].toLowerCase().replace(' ', '-');
  const publishedName = label(contact.full_name).toLowerCase();
  const titleFromPage = !founderTitle || (websiteEvidence && founderTitle === publishedTitle &&
    Boolean(publishedName) && label(provenance?.excerpt).toLowerCase().includes(publishedName));
  const role = titleFromPage && designation ? designation : category === 'public_director' ? 'Director' : '';
  const compliance = contact.recipientCompliance === 'Cleared by reviewer' ? 'Cleared'
    : contact.recipientCompliance === 'Blocked' ? 'Blocked' : 'Requires eligibility assessment';
  const mx = contact.mxStatus === 'available' ? 'MX available' : contact.mxStatus === 'unavailable' ? 'MX unavailable' : 'MX unverified';
  const retrieved = label(provenance?.retrievedAt);
  const hasDate = retrieved && Number.isFinite(Date.parse(retrieved));
  const officialDomain = verifiedWebsite && new URL(verifiedWebsite).hostname.replace(/^www\./i, '');
  const fastClearance = websiteEvidence && email.split('@').at(-1)?.toLowerCase() === officialDomain && compliance === 'Requires eligibility assessment' &&
    ['named_professional', 'generic_business'].includes(category);
  const canReview = manager && email && source && compliance !== 'Cleared';
  const submit = (fields: Record<string, unknown>) => onSave({ ...fields, contactId: contact.id });

  return <article className="lead-contact">
    <h4>{label(contact.full_name) || email || 'Contact'}</h4>
    {label(contact.full_name) && email && <p>{email}</p>}
    {role && <p>{role}</p>}
    <div className="lead-review-badges">
      {categories[category] && <span className="worker-badge">{categories[category]}</span>}
      <span className="worker-badge" data-tone={mx === 'MX unavailable' ? 'warning' : 'neutral'}>{mx}</span>
      {email && <span className="worker-badge" data-tone={compliance === 'Cleared' ? 'success' : compliance === 'Blocked' ? 'danger' : 'warning'}>{compliance}</span>}
    </div>
    <small>{contact.mailbox_confirmed === true ? 'Mailbox independently confirmed in CRM.' :
      'Individual mailbox existence is not independently verified.'}</small>
    {source && <p><SafeSource url={source} /></p>}
    {label(provenance?.excerpt) && <blockquote>{label(provenance?.excerpt)}</blockquote>}
    {hasDate && <small>Retrieved <time dateTime={retrieved}>{new Date(retrieved).toLocaleString()}</time></small>}
    {canReview && fastClearance && <form className="lead-clearance" onSubmit={(event) => {
      event.preventDefault();
      if (!assessment.trim() || busy) return;
      void submit({ subscriber: 'corporate', legalBasis: 'legitimate_interests', evidence: assessment.trim() });
    }}>
      <label htmlFor={evidenceId}>Assessment evidence</label>
      <textarea id={evidenceId} value={assessment} required maxLength={1500} rows={2} disabled={busy}
        onChange={(event) => setAssessment(event.target.value)} />
      <small>Confirm the recipient is corporate and document your legitimate-interests assessment before clearing.</small>
      <button type="submit" className="button button-quiet" disabled={busy || !assessment.trim()}>Clear corporate recipient</button>
    </form>}
    {canReview && <details>
      <summary>Other recipient decisions</summary>
      <PipelineForm fields={[
        { name: 'subscriber', label: 'Subscriber type', options: choices(['corporate', 'individual', 'unknown']), initial: 'unknown', required: true },
        { name: 'legalBasis', label: 'Documented lawful basis', options: [
          { value: 'blocked', label: 'Block recipient' }, { value: 'consent', label: 'Documented consent' },
          { value: 'legitimate_interests', label: 'Documented legitimate interests' },
        ], initial: 'blocked', required: true },
        { name: 'evidence', label: 'Evidence for this decision', type: 'textarea', required: true },
      ]} disabled={busy} action="Record recipient review" onSave={submit} />
    </details>}
  </article>;
}
