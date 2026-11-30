import { discoveryCountryName } from '@kodnexus/shared';
import { PipelineForm, rowsFor, type PipelineRow, type Option, type Rows, type Save } from './PipelineForm.js';

const coverageLabels: Record<string, string> = {
  website_and_registry: 'Website and registry', website_only: 'Website only',
  registry_only: 'Registry only · limited confidence',
};

function EvidencePanel({ row }: { row: PipelineRow }) {
  const raw = row.raw_evidence_json;
  if (!raw || typeof raw !== 'object' || !('sources' in raw) || !Array.isArray(raw.sources)) return null;
  const citedIds = 'citedIds' in raw && Array.isArray(raw.citedIds) ? raw.citedIds : [];
  return <details>
    <summary>Source evidence</summary>
    {'coverage' in raw && <p>{coverageLabels[String(raw.coverage)] ?? ''}</p>}
    <ul>{raw.sources.map((source: unknown) => {
      if (!source || typeof source !== 'object' || !('url' in source) || typeof source.url !== 'string' ||
        !/^https?:\/\//i.test(source.url) || !('id' in source) || typeof source.id !== 'string') return null;
      return <li key={source.id}>
        <a href={source.url} target="_blank" rel="noreferrer">{source.url}</a>
        {citedIds.includes(source.id) && <span> · Cited by model</span>}
        {'excerpt' in source && typeof source.excerpt === 'string' && <p>{source.excerpt}</p>}
      </li>;
    })}</ul>
  </details>;
}

export function LiveAiResearch({ data, leads, write, save, reload }: {
  data: Rows; leads: Option[]; write: boolean; save: Save; reload: () => void;
}) {
  const labels = new Map(leads.map(({ value, label }) => [value, label]));
  const candidates = rowsFor(data, 'leads').filter((lead) => typeof lead.country === 'string' &&
    discoveryCountryName(lead.country) === 'United Kingdom' && !lead.archived && !lead.opted_out &&
    !['Archived', 'Do Not Contact'].includes(String(lead.pipeline_stage)));
  const options = candidates.map(({ id }) => ({ value: id, label: labels.get(id) ?? id }));
  const jobs = rowsFor(data, 'jobs');
  const results = rowsFor(data, 'research');
  return <section className="panel live-pipeline-panel" aria-label="AI research">
    <div className="panel-heading"><h2>AI research</h2><button type="button" className="button button-quiet" onClick={reload}>Refresh results</button></div>
    {write && <PipelineForm fields={[{ name: 'leadId', label: 'Lead for AI research', options, required: true }]}
      disabled={!options.length} action="Queue research"
      onSave={(values) => save('POST', 'jobs', values)} />}
    {jobs.length > 0 && <ul className="live-pipeline-list" aria-label="Research jobs">{jobs.map((job) => <li key={job.id}>
      <span>{labels.get(String(job.lead_id)) ?? 'Lead'} · {String(job.status)}</span>
      {typeof job.error_code === 'string' && <span>{job.error_code.replaceAll('_', ' ')}</span>}
    </li>)}</ul>}
    {results.length === 0 && <p className="panel-message">No saved AI research yet.</p>}
    {results.map((row) => <article key={row.id}>
      <h3>{labels.get(String(row.lead_id)) ?? 'Lead'}</h3>
      <p>Opportunity {String(row.opportunity_score)}/100 · Confidence {String(row.confidence_score)}/100</p>
      <p>{String(row.provider)} · {String(row.model)}</p>
      <p>{String(row.summary)}</p>
      <dl>{Object.entries({ pain_points: 'Potential pain points', tech_stack_signals: 'Tech stack signals',
        buying_triggers: 'Potential buying triggers', target_personas: 'Target roles' }).map(([key, label]) => {
        const values = row[key];
        return Array.isArray(values) && values.length > 0 ? <div key={key}><dt>{label}</dt><dd>{values.join(' · ')}</dd></div> : null;
      })}
      <dt>Recommended angle</dt><dd>{String(row.recommended_angle)}</dd></dl>
      <EvidencePanel row={row} />
    </article>)}
  </section>;
}
