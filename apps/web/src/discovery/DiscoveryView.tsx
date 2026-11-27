import {
  DISCOVERY_MODES,
  canWrite,
  dataSourceConfigSchema,
  discoveryCountryName,
  evaluateDiscoveryEligibility,
  resolveDiscoveryExcludeIndia,
  type DataSourceConfig,
  type DiscoveryRun,
  type Role,
} from '@kodnexus/shared';
import { Database, ScanSearch } from 'lucide-react';
import { useState } from 'react';
import { FieldSelect } from '../company/CompanyFields.js';
import type { IdealCustomer, SavedCampaign } from '../company/model.js';
import { CountryPicker } from './CountryPicker.js';
import { DiscoveryJobPanel } from './DiscoveryJobPanel.js';
import { isActivePreview, type PreviewAction, type PreviewJobs } from './preview.js';

export const initialDiscoverySources = [
  { providerKey: 'companies_house', name: 'Companies House', geoScope: ['United Kingdom'] },
  { providerKey: 'sec_edgar', name: 'SEC EDGAR', geoScope: ['United States'] },
  { providerKey: 'openstreetmap_overpass', name: 'OpenStreetMap / Overpass', geoScope: ['Worldwide'] },
].map((source) => dataSourceConfigSchema.parse(source));

const filterFields = [
  ['industries', 'Industries'],
  ['subIndustries', 'Sub-industries'],
  ['keywords', 'Keywords'],
  ['signals', 'Signals'],
] as const;

type Props = {
  campaigns: SavedCampaign[];
  icps: IdealCustomer[];
  excludeIndiaDefault: boolean;
  role: Role;
  sources: DataSourceConfig[];
  onToggleSource: (providerKey: string) => void;
  jobs: PreviewJobs;
  dispatch: (action: PreviewAction) => void;
  onManageCampaigns: () => void;
};

export function DiscoveryView(props: Props) {
  const [campaignId, setCampaignId] = useState(props.campaigns[0]?.id ?? '');
  const campaign = props.campaigns.find(({ id }) => id === campaignId);
  const icp = props.icps.find(({ id }) => id === campaign?.icpId);

  return (
    <>
      <div className="page-heading">
        <h1>Lead Discovery</h1>
        <p>Check geographic coverage and queue a local discovery preview.</p>
      </div>
      <DiscoveryPlan key={campaignId} {...props} campaign={campaign} icp={icp}
        campaignId={campaignId} onCampaignChange={setCampaignId} />
    </>
  );
}

function DiscoveryPlan({
  campaigns,
  campaign,
  campaignId,
  onCampaignChange,
  icp,
  excludeIndiaDefault,
  role,
  sources,
  onToggleSource,
  jobs,
  dispatch,
  onManageCampaigns,
}: Omit<Props, 'icps'> & {
  campaign: SavedCampaign | undefined;
  campaignId: string;
  onCampaignChange: (campaignId: string) => void;
  icp: IdealCustomer | undefined;
}) {
  const editable = canWrite(role);
  const [excludeIndia, setExcludeIndia] = useState(() =>
    resolveDiscoveryExcludeIndia({ excludeIndiaDefault }, icp),
  );
  const [countries, setCountries] = useState(() => [
    ...new Set(icp?.countries.map(discoveryCountryName).filter((name): name is string => Boolean(name))),
  ]);
  const [discoveryMode, setDiscoveryMode] = useState<DiscoveryRun['discoveryMode']>(
    campaign?.discoveryMode ?? 'Automatic',
  );
  const [filters, setFilters] = useState({
    industries: icp?.industries.join(', ') ?? '',
    subIndustries: icp?.subIndustries.join(', ') ?? '',
    keywords: icp?.keywords.join(', ') ?? '',
    signals: icp?.signals.join(', ') ?? '',
  });

  const eligibility = evaluateDiscoveryEligibility({ countries, excludeIndiaDefault, excludeIndia, sources });
  const covered = eligibility.eligible
    ? new Set(eligibility.usableSources.flatMap((source) => source.countries)).size
    : 0;
  const job = jobs[campaignId];
  const canStart = editable && Boolean(campaign) && eligibility.eligible && !isActivePreview(job);

  function start() {
    if (!campaign || !canStart) return;
    const split = (value: string) => value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
    dispatch({
      type: 'start',
      role,
      run: {
        campaignId: campaign.id,
        countries,
        discoveryMode,
        excludeIndiaDefault,
        excludeIndia,
        sources,
        industries: split(filters.industries),
        subIndustries: split(filters.subIndustries),
        keywords: split(filters.keywords),
        signals: split(filters.signals),
      },
    });
  }

  return (
    <>
      {!editable && <p className="access-notice company-access">Read-only for your selected role.</p>}
      <div className="discovery-layout">
        <div className="discovery-column">
          <section className="panel" aria-label="Discovery setup">
            <div className="panel-heading">
              <div className="company-panel-title">
                <span className="stat-icon"><ScanSearch size={20} aria-hidden="true" /></span>
                <div><h2>Run configuration</h2><p>Campaign, geography, and company filters</p></div>
              </div>
            </div>
            <div className="company-fields discovery-campaign">
              <label>
                Campaign
                <FieldSelect value={campaignId} onChange={(event) => onCampaignChange(event.target.value)}>
                  <option value="">Choose a campaign</option>
                  {campaigns.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </FieldSelect>
              </label>
              {campaigns.length === 0 && (
                <button type="button" className="button button-quiet" onClick={onManageCampaigns}>
                  Manage campaigns
                </button>
              )}
            </div>
            <fieldset className="company-fields discovery-filters" disabled={!editable}>
              <label>
                Discovery mode
                <FieldSelect
                  value={discoveryMode}
                  onChange={(event) => {
                    const mode = DISCOVERY_MODES.find((option) => option === event.target.value);
                    if (mode) setDiscoveryMode(mode);
                  }}
                >
                  {DISCOVERY_MODES.map((mode) => <option key={mode}>{mode}</option>)}
                </FieldSelect>
              </label>
              <label className="company-check">
                <input type="checkbox" checked={excludeIndia} onChange={(event) => setExcludeIndia(event.target.checked)} />
                Exclude India
              </label>
              <CountryPicker countries={countries} excludeIndia={excludeIndia} onCountriesChange={setCountries} />
              {filterFields.map(([field, label]) => (
                <label key={field}>
                  {label}
                  <input value={filters[field]} onChange={(event) =>
                    setFilters({ ...filters, [field]: event.target.value })
                  } />
                </label>
              ))}
            </fieldset>
          </section>
          <section className="panel" aria-label="Discovery sources">
            <div className="panel-heading">
              <div className="company-panel-title">
                <span className="stat-icon"><Database size={20} aria-hidden="true" /></span>
                <div><h2>Discovery sources</h2><p>Preview coverage by provider</p></div>
              </div>
            </div>
            <fieldset className="discovery-source-list" disabled={!editable}>
              {sources.map(({ providerKey, name, geoScope, isEnabled }) => (
                <label key={providerKey}>
                  <span><strong>{name}</strong><small>{geoScope.join(', ')}</small></span>
                  <input type="checkbox" aria-label={name} checked={isEnabled} onChange={() => onToggleSource(providerKey)} />
                </label>
              ))}
            </fieldset>
            <p className="discovery-eligibility" data-eligible={eligibility.eligible} role="status">
              {eligibility.eligible
                ? (!campaign
                    ? 'Select a campaign to start a preview.'
                    : `Coverage available for ${covered} of ${eligibility.effectiveCountries.length} selected countries.`)
                : eligibility.message}
            </p>
          </section>
        </div>
        <div className="discovery-column">
          <DiscoveryJobPanel
            job={job}
            readOnly={!editable}
            canStart={canStart}
            onStart={start}
            onCommand={(type) => {
              if (campaign && editable) dispatch({ type, role, campaignId: campaign.id });
            }}
          />
        </div>
      </div>
    </>
  );
}
