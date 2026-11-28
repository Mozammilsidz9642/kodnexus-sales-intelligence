import {
  createEmailSnapshotHash,
  REPLY_CLASSIFICATIONS,
  type PreSendComplianceInput,
  type Role,
} from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';
import { app, createApp } from '../src/index.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const leadId = '00000000-0000-4000-8000-000000000003';
const otherWorkspaceId = '00000000-0000-4000-8000-000000000004';
const preSendPath = '/api/v1/outreach/pre-send-check';
const replyPath = '/api/v1/outreach/replies/classify';
const dealPath = '/api/v1/sales/deals/validate';

const email = {
  senderEmail: 'sender@example.com',
  recipientEmail: 'Contact@Sales.Example.com',
  subject: 'Preview subject',
  body: 'Preview content.',
  scheduledFor: '2026-11-29T10:00:00Z',
};

const deal = {
  leadId,
  clientName: 'Fixture client',
  projectTitle: 'Fixture project',
  currency: 'gbp',
  proposalStatus: 'accepted',
  negotiationStatus: 'agreed',
  outcome: 'won',
  collectedRevenue: 125.5,
  deliveryExpenses: 50,
};

async function approvedInput(): Promise<PreSendComplianceInput> {
  return {
    draft: {
      ...email,
      stageAApproved: true,
      stageBApproved: true,
      approvedSnapshotHash: await createEmailSnapshotHash(email),
      status: 'queued',
    },
    legalEligibility: 'eligible',
    optedOut: false,
    doNotContact: false,
    archived: false,
    emergencyKillSwitch: false,
    dailySendCap: 10,
    sentTodayCount: 9,
    alreadySent: false,
    suppressionEntries: [],
  };
}

function as(role: Role) {
  return createApp({ resolveActor: () => ({ workspaceId, actorId, role }) });
}

function post(payload: object, selectedWorkspaceId = workspaceId): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workspace-id': selectedWorkspaceId },
    body: JSON.stringify(payload),
  };
}

describe('outreach and sales authorization', () => {
  it.each([preSendPath, replyPath, dealPath])('requires verified write access at %s', async (path) => {
    expect((await as('Viewer').request(path, post({}))).status).toBe(403);
    expect((await app.request(path, post({}))).status).toBe(403);
    expect((await as('Admin').request(path, post({}, otherWorkspaceId))).status).toBe(403);
  });
});

describe('pre-send compliance', () => {
  it('returns canSend when every guard passes', async () => {
    const response = await as('Business Developer').request(preSendPath, post(await approvedInput()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ canSend: true, blockReasons: [] });
  });

  it.each([
    { flags: { legalEligibility: undefined }, reason: 'legal_eligibility_unknown' },
    { flags: { legalEligibility: 'unknown' }, reason: 'legal_eligibility_unknown' },
    { flags: { legalEligibility: 'ineligible' }, reason: 'legal_eligibility_ineligible' },
    { flags: { optedOut: true }, reason: 'lead_opted_out' },
    { flags: { doNotContact: true }, reason: 'lead_do_not_contact' },
    { flags: { archived: true }, reason: 'lead_archived' },
    { flags: { sentTodayCount: 10 }, reason: 'daily_send_cap_reached' },
    { flags: { emergencyKillSwitch: true }, reason: 'emergency_kill_switch' },
    { flags: { alreadySent: true }, reason: 'duplicate_send' },
  ])('blocks independently for $reason', async ({ flags, reason }) => {
    const payload = { ...await approvedInput(), ...flags };
    const response = await as('Admin').request(preSendPath, post(payload));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ canSend: false, blockReasons: [reason] });
  });

  it.each([' CONTACT@SALES.EXAMPLE.COM ', 'example.com'])(
    'blocks a suppressed address or domain (%s)',
    async (emailOrDomain) => {
      const response = await as('Business Developer').request(preSendPath, post({
        ...await approvedInput(),
        suppressionEntries: [{ emailOrDomain, reason: 'Opt-out', source: 'Fixture policy' }],
      }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ canSend: false, blockReasons: ['recipient_suppressed'] });
    },
  );

  it.each([
    { fields: { stageAApproved: false }, reason: 'stage_a_not_approved' },
    { fields: { stageBApproved: false }, reason: 'stage_b_not_approved' },
    { fields: { approvedSnapshotHash: null }, reason: 'approved_snapshot_missing' },
    { fields: { body: 'Edited after approval.' }, reason: 'approved_snapshot_mismatch' },
  ])('blocks an incomplete or stale approval ($reason)', async ({ fields, reason }) => {
    const input = await approvedInput();
    const response = await as('Admin').request(preSendPath, post({
      ...input, draft: { ...input.draft, ...fields },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ canSend: false, blockReasons: [reason] });
  });

  it('fails closed with 400 for malformed compliance inputs', async () => {
    const response = await as('Admin').request(
      preSendPath,
      post({ ...await approvedInput(), sentTodayCount: -1 }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ canSend: false, blockReasons: ['invalid_compliance_input'] });
  });
});

describe('reply classification and deal validation', () => {
  it.each(REPLY_CLASSIFICATIONS)('validates %s and only flags Unsubscribe for suppression', async (classification) => {
    const response = await as('Business Developer').request(replyPath, post({ classification }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { classification, automaticSuppressionRequired: classification === 'Unsubscribe' },
    });
  });

  it('rejects an unsupported reply classification', async () => {
    const response = await as('Admin').request(replyPath, post({ classification: 'Unknown' }));
    expect(response.status).toBe(400);
  });

  it('validates deal lifecycle and normalizes currency', async () => {
    const response = await as('Business Developer').request(dealPath, post(deal));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ...deal, estimatedValue: null, currency: 'GBP' } });
  });

  it.each([{ proposalStatus: 'unknown' }, { collectedRevenue: -1 }, { deliveryExpenses: -1 }])(
    'rejects invalid deal lifecycle or revenue fields (%j)',
    async (override) => {
      const response = await as('Admin').request(dealPath, post({ ...deal, ...override }));
      expect(response.status).toBe(400);
    },
  );
});
