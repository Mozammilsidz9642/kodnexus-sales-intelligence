import {
  campaignSchema,
  companyOfferingSchema,
  companyProfileSchema,
  icpProfileSchema,
} from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';

const reviewerId = '00000000-0000-4000-8000-000000000001';
const company = {
  websiteUrl: 'https://example.com',
  summary: 'Builds and maintains operational software.',
  targetMarkets: ['United Kingdom'],
  capabilities: ['System integration'],
  opportunities: ['Reporting automation'],
};

const offering = {
  name: 'Integration services',
  category: 'Engineering',
  description: 'Connects operational systems.',
  targetIndustries: ['Manufacturing'],
};

const icp = {
  name: 'Mid-market manufacturers',
  countries: ['United Kingdom'],
  industries: ['Manufacturing'],
  subIndustries: ['Industrial machinery'],
  companySize: '51–200',
  companyType: 'Private',
  designations: ['Operations Director'],
  keywords: ['integration'],
  signals: ['New facility'],
  minOpportunityScore: 75,
  minConfidenceScore: 70.5,
};

const campaign = {
  name: 'UK manufacturing',
  icpId: '00000000-0000-4000-8000-000000000002',
  offeringId: '00000000-0000-4000-8000-000000000003',
  discoveryMode: 'Automatic',
  dailyTarget: 10,
};

describe('company intelligence profiles', () => {
  it('parses website findings and defaults approval metadata to null', () => {
    expect(companyProfileSchema.parse(company)).toEqual({
      ...company,
      approvedBy: null,
      approvedAt: null,
    });
  });

  it('accepts a matched approval pair and rejects partial approval metadata', () => {
    const approved = { ...company, approvedBy: reviewerId, approvedAt: '2026-11-28T09:00:00Z' };
    expect(companyProfileSchema.parse(approved)).toEqual(approved);
    expect(companyProfileSchema.safeParse({ ...company, approvedBy: reviewerId }).success).toBe(
      false,
    );
    expect(
      companyProfileSchema.safeParse({ ...company, approvedAt: approved.approvedAt }).success,
    ).toBe(false);
  });

  it.each(['example.com', 'ftp://example.com'])('rejects a non-HTTP(S) website %s', (websiteUrl) => {
    expect(companyProfileSchema.safeParse({ ...company, websiteUrl }).success).toBe(false);
  });

  it('parses an offering and preserves an explicit inactive state', () => {
    expect(companyOfferingSchema.parse(offering)).toEqual({ ...offering, isActive: true });
    expect(companyOfferingSchema.parse({ ...offering, isActive: false }).isActive).toBe(false);
    expect(companyOfferingSchema.safeParse({ ...offering, name: ' ' }).success).toBe(false);
  });
});

describe('ideal customer profiles', () => {
  it('defaults India exclusion to true and accepts an explicit override', () => {
    expect(icpProfileSchema.parse(icp)).toEqual({ ...icp, excludeIndia: true });
    expect(icpProfileSchema.parse({ ...icp, excludeIndia: false }).excludeIndia).toBe(false);
  });

  it('allows optional filters to be omitted and accepts the score boundaries', () => {
    const parsed = icpProfileSchema.parse({
      name: 'Broad targeting',
      minOpportunityScore: 0,
      minConfidenceScore: 100,
    });
    expect(parsed).toMatchObject({ countries: [], signals: [], excludeIndia: true });
  });

  it.each([
    { minOpportunityScore: -1 },
    { minOpportunityScore: 100.01 },
    { minConfidenceScore: -0.01 },
    { minConfidenceScore: 101 },
    { minConfidenceScore: '75' },
  ])('rejects an invalid score %j', (override) => {
    expect(icpProfileSchema.safeParse({ ...icp, ...override }).success).toBe(false);
  });
});

describe('campaign setup', () => {
  it.each(['Automatic', 'Manual', 'Hybrid'])('accepts %s discovery', (discoveryMode) => {
    expect(campaignSchema.parse({ ...campaign, discoveryMode })).toEqual({
      ...campaign,
      discoveryMode,
      status: 'Draft',
    });
  });

  it.each([-1, 0, 0.5, 2_147_483_648])('rejects invalid daily target %s', (dailyTarget) => {
    expect(campaignSchema.safeParse({ ...campaign, dailyTarget }).success).toBe(false);
  });

  it('rejects invalid IDs, discovery modes, and statuses', () => {
    expect(campaignSchema.safeParse({ ...campaign, icpId: 'invalid' }).success).toBe(false);
    expect(campaignSchema.safeParse({ ...campaign, discoveryMode: 'Enabled' }).success).toBe(false);
    expect(campaignSchema.safeParse({ ...campaign, status: 'Unknown' }).success).toBe(false);
    expect(campaignSchema.parse({ ...campaign, status: 'Active' }).status).toBe('Active');
  });
});
