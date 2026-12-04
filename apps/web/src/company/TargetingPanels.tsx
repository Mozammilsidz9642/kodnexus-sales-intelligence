import { CAMPAIGN_STATUSES, DISCOVERY_MODES, DISCOVERY_STRATEGIES } from '@kodnexus/shared';
import { useState, type FormEvent } from 'react';
import { Catalog, FieldSelect, fieldList, fieldNumber, fieldText } from './CompanyFields.js';
import type { CompanyChange, IdealCustomer, Offering, SavedCampaign } from './model.js';

export function IdealCustomerPanel({
  icps,
  editable,
  onChange,
}: {
  icps: IdealCustomer[];
  editable: boolean;
  onChange: (change: CompanyChange) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = icps.find(({ id }) => id === selectedId);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const form = new FormData(event.currentTarget);
    const id = selected?.id ?? crypto.randomUUID();
    onChange({
      type: 'saveIcp',
      id,
      fields: {
        name: fieldText(form, 'name'),
        countries: fieldList(form, 'countries'),
        excludeIndia: form.has('excludeIndia'),
        industries: fieldList(form, 'industries'),
        subIndustries: fieldList(form, 'subIndustries'),
        companySize: fieldText(form, 'companySize') || undefined,
        companyType: fieldText(form, 'companyType') || undefined,
        designations: fieldList(form, 'designations'),
        keywords: fieldList(form, 'keywords'),
        signals: fieldList(form, 'signals'),
        minOpportunityScore: fieldNumber(form, 'minOpportunityScore'),
        minConfidenceScore: fieldNumber(form, 'minConfidenceScore'),
      },
    });
    setSelectedId(id);
  }

  return (
    <div className="company-manager">
      <Catalog
        title="ICPs"
        itemLabel="ICP"
        items={icps}
        selectedId={selected?.id}
        onSelect={setSelectedId}
        editable={editable}
        caption={({ excludeIndia }) => excludeIndia ? 'India excluded' : 'India exclusion off'}
      />
      <section className="panel company-editor">
        <div className="panel-heading"><h2>{selected ? 'Edit ideal customer profile' : 'New ideal customer profile'}</h2></div>
        <form key={selected?.id ?? 'new'} aria-label="ICP editor" onSubmit={save}>
          <fieldset className="company-fields" disabled={!editable}>
            <label>Name<input name="name" defaultValue={selected?.name} required /></label>
            <label>Countries<input name="countries" defaultValue={selected?.countries.join(', ')} placeholder="United Kingdom, Germany" /></label>
            <label>Industries<input name="industries" defaultValue={selected?.industries.join(', ')} /></label>
            <label>Designations<input name="designations" defaultValue={selected?.designations.join(', ')} /></label>
            <label className="company-wide">Keywords<input name="keywords" defaultValue={selected?.keywords.join(', ')} /></label>
            <label className="company-check company-wide">
              <input type="checkbox" name="excludeIndia" defaultChecked={selected?.excludeIndia ?? true} /> Exclude India
            </label>
            <label>
              Minimum opportunity score
              <input type="number" name="minOpportunityScore" min={0} max={100} step="any" required defaultValue={selected?.minOpportunityScore ?? 0} />
            </label>
            <label>
              Minimum confidence score
              <input type="number" name="minConfidenceScore" min={0} max={100} step="any" required defaultValue={selected?.minConfidenceScore ?? 0} />
            </label>
            <details className="company-more company-wide">
              <summary>More targeting filters</summary>
              <div className="company-fields">
                <label>Sub-industries<input name="subIndustries" defaultValue={selected?.subIndustries.join(', ')} /></label>
                <label>Company size<input name="companySize" defaultValue={selected?.companySize} /></label>
                <label>Company type<input name="companyType" defaultValue={selected?.companyType} /></label>
                <label>Signals<input name="signals" defaultValue={selected?.signals.join(', ')} /></label>
              </div>
            </details>
            <div className="company-form-actions company-wide">
              <button type="submit" className="button button-primary" disabled={!editable}>Save ICP</button>
            </div>
          </fieldset>
        </form>
      </section>
    </div>
  );
}

export function CampaignPanel({
  campaigns,
  icps,
  offerings,
  editable,
  onChange,
}: {
  campaigns: SavedCampaign[];
  icps: IdealCustomer[];
  offerings: Offering[];
  editable: boolean;
  onChange: (change: CompanyChange) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = campaigns.find(({ id }) => id === selectedId);
  const canSave = editable && icps.length > 0 && offerings.length > 0;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    const form = new FormData(event.currentTarget);
    const id = selected?.id ?? crypto.randomUUID();
    const discoveryMode = DISCOVERY_MODES.find((mode) => mode === fieldText(form, 'discoveryMode'));
    const discoveryStrategy = DISCOVERY_STRATEGIES.find((strategy) => strategy === fieldText(form, 'discoveryStrategy'));
    const status = CAMPAIGN_STATUSES.find((value) => value === fieldText(form, 'status'));
    if (!discoveryMode || !status) return;
    onChange({
      type: 'saveCampaign',
      id,
      fields: {
        name: fieldText(form, 'name'),
        icpId: fieldText(form, 'icpId'),
        offeringId: fieldText(form, 'offeringId'),
        discoveryMode,
        discoveryStrategy,
        webFirstLocality: fieldText(form, 'webFirstLocality') || null,
        status,
        dailyTarget: fieldNumber(form, 'dailyTarget'),
      },
    });
    setSelectedId(id);
  }

  return (
    <div className="company-manager">
      <Catalog
        title="Campaigns"
        itemLabel="campaign"
        items={campaigns}
        selectedId={selected?.id}
        onSelect={setSelectedId}
        editable={editable}
        caption={({ status, discoveryMode }) => `${status} · ${discoveryMode}`}
      />
      <section className="panel company-editor">
        <div className="panel-heading"><h2>{selected ? 'Edit campaign' : 'New campaign'}</h2></div>
        {editable && !canSave && <p className="panel-message company-prerequisite">Save an offering and an ICP before creating a campaign.</p>}
        <form key={selected?.id ?? 'new'} aria-label="Campaign editor" onSubmit={save}>
          <fieldset className="company-fields" disabled={!editable}>
            <label className="company-wide">Name<input name="name" defaultValue={selected?.name} required /></label>
            <label>
              Ideal customer profile
              <FieldSelect name="icpId" defaultValue={selected?.icpId ?? ''} required>
                <option value="" disabled>Choose an ICP</option>
                {icps.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </FieldSelect>
            </label>
            <label>
              Offering
              <FieldSelect name="offeringId" defaultValue={selected?.offeringId ?? ''} required>
                <option value="" disabled>Choose an offering</option>
                {offerings.map(({ id, name, isActive }) => <option key={id} value={id}>{name}{isActive ? '' : ' (inactive)'}</option>)}
              </FieldSelect>
            </label>
            <label>
              Discovery mode
              <FieldSelect name="discoveryMode" defaultValue={selected?.discoveryMode ?? 'Automatic'}>
                {DISCOVERY_MODES.map((mode) => <option key={mode}>{mode}</option>)}
              </FieldSelect>
            </label>
            <label>
              Daily target
              <input type="number" name="dailyTarget" min={1} max={2_147_483_647} step={1} required defaultValue={selected?.dailyTarget} />
            </label>
            <label>
              Discovery strategy
              <FieldSelect name="discoveryStrategy" defaultValue={selected?.discoveryStrategy ?? 'registry_first'}>
                <option value="registry_first">Registry-First (Companies House)</option>
                <option value="web_first">Web-First (UK Web + Registry Verification)</option>
              </FieldSelect>
            </label>
            <label>
              UK locality for Web-First (optional)
              <input name="webFirstLocality" maxLength={80} defaultValue={selected?.webFirstLocality ?? ''} />
            </label>
            <label>
              Status
              <FieldSelect name="status" defaultValue={selected?.status ?? 'Draft'}>
                {CAMPAIGN_STATUSES.map((status) => <option key={status}>{status}</option>)}
              </FieldSelect>
            </label>
            <div className="company-form-actions company-wide">
              <button type="submit" className="button button-primary" disabled={!canSave}>Save campaign</button>
            </div>
          </fieldset>
        </form>
      </section>
    </div>
  );
}
