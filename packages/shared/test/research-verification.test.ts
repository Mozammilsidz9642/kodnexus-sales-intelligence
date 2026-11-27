import {
  aiProviderQuotaSchema,
  aiProviderSchema,
  createDnsMxCheck,
  dnsMxCheckSchema,
  quotaWindowSchema,
  researchEvidenceSchema,
  researchFindingSchema,
} from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';

const evidence = [
  { classification: 'confirmed_fact', claim: 'Support is offered', source: 'Services page', verificationStatus: 'verified' },
  { classification: 'ai_inference', claim: 'Reporting may need attention', source: 'Product overview', verificationStatus: 'unverified' },
  { classification: 'unverified', claim: 'Expansion was reported', source: 'Third-party directory', verificationStatus: 'unverified' },
  { classification: 'missing', claim: 'Direct contact email unavailable', source: 'Contact page', verificationStatus: 'missing' },
];

const finding = {
  leadId: '00000000-0000-4000-8000-000000000001',
  providerUsed: 'gemini',
  businessSummary: 'Provides implementation and support services.',
  detectedGaps: ['Public documentation is limited'],
  recommendedServiceId: '00000000-0000-4000-8000-000000000002',
  opportunityScore: 100,
  serviceFitScore: 81.5,
  confidenceScore: 62,
  contactQualityScore: 0,
  evidence,
};

describe('research findings', () => {
  it('preserves all four independent scores and their evidence', () => {
    expect(researchFindingSchema.parse(finding)).toEqual(finding);
  });

  it.each([
    { opportunityScore: -1 },
    { serviceFitScore: 101 },
    { confidenceScore: Number.NaN },
    { contactQualityScore: '50' },
  ])('rejects an invalid score %j', (override) => {
    expect(researchFindingSchema.safeParse({ ...finding, ...override }).success).toBe(false);
  });

  it.each(evidence)('preserves the $classification evidence classification', (item) => {
    expect(researchEvidenceSchema.parse(item)).toEqual(item);
  });

  it('requires a source even for missing evidence and keeps inference unverified', () => {
    expect(researchEvidenceSchema.safeParse({ ...evidence[3], source: '' }).success).toBe(false);
    expect(
      researchEvidenceSchema.safeParse({ ...evidence[1], verificationStatus: 'verified' }).success,
    ).toBe(false);
  });
});

describe('AI provider quotas', () => {
  it('recognizes the provider and window values', () => {
    expect(aiProviderSchema.options).toEqual(['gemini', 'groq']);
    expect(quotaWindowSchema.options).toEqual(['minute', 'day', 'month']);
  });

  it('accepts measured usage and supports unknown provider limits and reset times', () => {
    const usage = {
      provider: 'groq',
      windowType: 'minute',
      requestsUsed: 20,
      requestsLimit: 20,
      tokensUsed: 1234,
      resetsAt: '2026-11-28T12:01:00+05:30',
    };
    expect(aiProviderQuotaSchema.parse(usage)).toEqual(usage);
    expect(aiProviderQuotaSchema.parse({ provider: 'gemini', windowType: 'month' })).toEqual({
      provider: 'gemini',
      windowType: 'month',
      requestsUsed: 0,
      requestsLimit: null,
      tokensUsed: 0,
      resetsAt: null,
    });
  });

  it.each([
    { provider: 'unknown' },
    { windowType: 'week' },
    { requestsUsed: -1 },
    { requestsLimit: 2.5 },
    { tokensUsed: Number.MAX_SAFE_INTEGER + 1 },
    { resetsAt: 'tomorrow' },
  ])('rejects invalid quota data %j', (override) => {
    expect(aiProviderQuotaSchema.safeParse({ provider: 'gemini', windowType: 'day', ...override }).success)
      .toBe(false);
  });
});

describe('DNS and mailbox verification', () => {
  const confirmation = {
    method: 'recipient_confirmation',
    source: 'Confirmation response reference',
    confirmedAt: '2026-11-28T12:00:00Z',
  } as const;

  it('leaves the mailbox unconfirmed after a valid MX check', () => {
    const check = { mxValid: true, mailboxConfirmed: false, mailboxConfirmation: null };
    expect(createDnsMxCheck(true)).toEqual(check);
    expect(dnsMxCheckSchema.parse({ mxValid: true })).toEqual(check);
    expect(dnsMxCheckSchema.safeParse({ mxValid: true, mailboxConfirmed: true }).success).toBe(false);
  });

  it('accepts separately sourced confirmation independently of the MX result', () => {
    expect(createDnsMxCheck(false, confirmation)).toEqual({
      mxValid: false,
      mailboxConfirmed: true,
      mailboxConfirmation: confirmation,
    });
    expect(dnsMxCheckSchema.safeParse({
      mxValid: true,
      mailboxConfirmed: true,
      mailboxConfirmation: { ...confirmation, method: 'dns_mx' },
    }).success).toBe(false);
  });
});
