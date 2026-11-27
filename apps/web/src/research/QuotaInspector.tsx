import { AI_PROVIDERS, aiProviderSchema } from '@kodnexus/shared';
import { CirclePause, Cpu, CheckCircle2 } from 'lucide-react';
import type { FormEvent } from 'react';
import { FieldSelect, fieldNumber } from '../company/CompanyFields.js';
import { getQuotaDecision, providerLabels, type QuotaChange, type QuotaPreview } from './quota-preview.js';

export function QuotaInspector({
  quota,
  editable,
  onChange,
}: {
  quota: QuotaPreview;
  editable: boolean;
  onChange: (change: QuotaChange) => void;
}) {
  const decision = getQuotaDecision(quota);
  const paused = decision.type === 'pause';
  const StatusIcon = paused ? CirclePause : CheckCircle2;
  const status = decision.type === 'pause'
    ? 'Job must pause'
    : `${providerLabels[decision.provider]} selected as ${decision.type}`;

  function applyCounts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const fields = new FormData(event.currentTarget);
    onChange({
      type: 'counts',
      remaining: { gemini: fieldNumber(fields, 'gemini'), groq: fieldNumber(fields, 'groq') },
    });
  }

  return (
    <section className="panel" aria-label="Provider Quota & Fallback Inspector">
      <div className="panel-heading">
        <div className="company-panel-title">
          <span className="stat-icon" data-tone="violet"><Cpu size={20} aria-hidden="true" /></span>
          <div><h2>Provider Quota &amp; Fallback</h2><p>Simulated request counts</p></div>
        </div>
      </div>
      {!editable && <p className="access-notice">Read-only for your selected role.</p>}
      <form aria-label="Preview quota settings" onSubmit={applyCounts}>
        <fieldset className="company-fields research-quota-fields" disabled={!editable}>
          <label>
            Primary provider
            <FieldSelect
              aria-label="Primary provider"
              value={quota.primaryProvider}
              onChange={(event) => {
                if (!editable) return;
                const provider = aiProviderSchema.safeParse(event.target.value);
                if (provider.success) onChange({ type: 'primary', provider: provider.data });
              }}
            >
              {AI_PROVIDERS.map((provider) => <option key={provider} value={provider}>{providerLabels[provider]}</option>)}
            </FieldSelect>
          </label>
          <label className="company-check research-fallback">
            <input
              type="checkbox"
              checked={quota.allowFallback}
              onChange={(event) => {
                if (editable) onChange({ type: 'fallback', allowFallback: event.target.checked });
              }}
            />
            Allow Fallback
          </label>
          {AI_PROVIDERS.map((provider) => (
            <label key={provider}>
              {providerLabels[provider]} remaining requests
              <input
                type="number"
                name={provider}
                defaultValue={quota.remaining[provider]}
                min={0}
                max={Number.MAX_SAFE_INTEGER}
                step={1}
                required
              />
            </label>
          ))}
          <div className="company-form-actions company-wide">
            <button type="submit" className="button button-primary" disabled={!editable}>Apply counts</button>
          </div>
        </fieldset>
      </form>
      <div className="research-quota-outcome" data-paused={paused} role="status">
        <StatusIcon size={19} aria-hidden="true" />
        <div>
          <strong>{status}</strong>
          <p>{paused ? 'No permitted provider has remaining quota.' : 'The selected provider has remaining quota.'}</p>
        </div>
      </div>
    </section>
  );
}
