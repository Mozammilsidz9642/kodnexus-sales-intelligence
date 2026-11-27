import {
  dataSourceConfigSchema,
  discoveredLeadSchema,
  discoveryJobSchema,
  leadContactSchema,
  resolveDiscoveryExcludeIndia,
} from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';

const source = { providerKey: 'companies-house', name: 'Companies House', geoScope: ['GB'] };
const job = { campaignId: '00000000-0000-4000-8000-000000000001', triggerType: 'manual' };

describe('discovery sources', () => {
  it('normalizes provider keys and defaults sources to disabled with zero usage', () => {
    expect(dataSourceConfigSchema.parse({ ...source, providerKey: ' Companies-House ' })).toEqual({
      ...source,
      isEnabled: false,
      quotaUsed: 0,
      quotaLimit: null,
    });
  });

  it('accepts an enabled source with an explicit quota', () => {
    const configured = { ...source, isEnabled: true, quotaUsed: 3, quotaLimit: 10 };
    expect(dataSourceConfigSchema.parse(configured)).toEqual(configured);
  });

  it.each([
    { quotaUsed: -1 },
    { quotaUsed: 1.5 },
    { quotaLimit: -1 },
    { quotaLimit: 2_147_483_648 },
    { quotaUsed: 11, quotaLimit: 10 },
  ])('rejects invalid quota values %j', (override) => {
    expect(dataSourceConfigSchema.safeParse({ ...source, ...override }).success).toBe(false);
  });
});

describe('persistent discovery jobs', () => {
  it('defaults the initial job state and freezes the default India exclusion in its snapshot', () => {
    expect(discoveryJobSchema.parse(job)).toEqual({
      ...job,
      status: 'queued',
      currentStage: 'queued',
      progressPct: 0,
      configSnapshot: { excludeIndiaDefault: true },
      checkpoint: {},
      isPausedManually: false,
    });
    expect(discoveryJobSchema.parse({ ...job, configSnapshot: { countries: ['GB'] } }).configSnapshot)
      .toEqual({ countries: ['GB'], excludeIndiaDefault: true });
  });

  it('persists a manually paused job with resumable checkpoint data and an explicit override', () => {
    const paused = {
      ...job,
      triggerType: 'retry',
      status: 'paused',
      currentStage: 'collecting',
      progressPct: 42.5,
      configSnapshot: { excludeIndiaDefault: false, sourceKeys: ['companies-house'] },
      checkpoint: { provider: { page: 3, cursor: 'next' }, completed: ['validation'] },
      isPausedManually: true,
    };
    expect(discoveryJobSchema.parse(paused)).toEqual(paused);
  });

  it('resolves explicit campaign overrides before workspace overrides and the true default', () => {
    expect(resolveDiscoveryExcludeIndia()).toBe(true);
    expect(resolveDiscoveryExcludeIndia({}, {})).toBe(true);
    expect(resolveDiscoveryExcludeIndia({ excludeIndiaDefault: false }, {})).toBe(false);
    expect(resolveDiscoveryExcludeIndia({ excludeIndiaDefault: true }, { excludeIndia: false })).toBe(
      false,
    );
    expect(resolveDiscoveryExcludeIndia({ excludeIndiaDefault: false }, { excludeIndia: true })).toBe(
      true,
    );
  });

  it.each([-1, 100.1, '50'])('rejects invalid progress %s', (progressPct) => {
    expect(discoveryJobSchema.safeParse({ ...job, progressPct }).success).toBe(false);
  });

  it('rejects unknown status and non-object or non-JSON checkpoint values', () => {
    expect(discoveryJobSchema.safeParse({ ...job, status: 'pending' }).success).toBe(false);
    expect(discoveryJobSchema.safeParse({ ...job, checkpoint: ['cursor'] }).success).toBe(false);
    expect(discoveryJobSchema.safeParse({ ...job, checkpoint: { retry: undefined } }).success).toBe(
      false,
    );
  });
});

describe('discovered leads and contacts', () => {
  it('defaults a company-only lead without requiring a contact or an email', () => {
    expect(discoveredLeadSchema.parse({ companyName: 'Aster Works' })).toEqual({
      companyName: 'Aster Works',
      pipelineStage: 'Newly Discovered',
      legalEligibility: 'Unknown',
      archived: false,
      contacts: [],
    });
  });

  it('accepts Contact Pending with a normalized domain and no contact rows', () => {
    const lead = discoveredLeadSchema.parse({
      companyName: 'Aster Works',
      websiteUrl: 'https://www.aster.example',
      normalizedDomain: ' WWW.ASTER.EXAMPLE. ',
      country: 'GB',
      pipelineStage: 'Contact Pending',
    });
    expect(lead).toMatchObject({
      normalizedDomain: 'aster.example',
      pipelineStage: 'Contact Pending',
      legalEligibility: 'Unknown',
      contacts: [],
    });
  });

  it('accepts a real contact record without an email and keeps mailbox confirmation false', () => {
    const contact = leadContactSchema.parse({ designation: 'Operations', email: null });
    expect(contact).toEqual({
      designation: 'Operations',
      email: null,
      mailboxConfirmed: false,
      verificationStatus: 'Contact Pending',
    });
    expect(leadContactSchema.parse({ designation: 'Operations' }).email).toBeUndefined();
    expect(leadContactSchema.safeParse({ mailboxConfirmed: true }).success).toBe(false);
    expect(leadContactSchema.safeParse({ email: 'invalid' }).success).toBe(false);
  });
});
