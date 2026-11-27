import { createEmailSnapshotHash, type Role } from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';
import { app, createApp } from '../src/index.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const otherWorkspaceId = '00000000-0000-4000-8000-000000000003';
const assignPath = '/api/v1/crm/assign-lead';
const approvalPath = '/api/v1/crm/approvals/evaluate';

const leadContext = {
  expertiseTags: ['Research'],
  industryTags: ['Manufacturing'],
  serviceTags: ['Integration'],
};

const candidate = {
  id: '00000000-0000-4000-8000-000000000011',
  role: 'Researcher',
  status: 'active',
  availabilityStatus: 'available',
  activeLeadCount: 2,
  maxActiveLeads: 5,
  ...leadContext,
};

const email = {
  senderEmail: 'sender@example.com',
  recipientEmail: 'recipient@example.com',
  subject: 'Sample subject',
  body: 'Sample reviewed text.',
  scheduledFor: '2026-11-29T10:00:00Z',
};

const approval = { leadApproved: true, archived: false, doNotContact: false, emailApproved: false };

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

describe('CRM authorization', () => {
  it.each([
    { path: assignPath, payload: { candidates: [candidate], leadContext } },
    { path: approvalPath, payload: approval },
  ])('requires verified write access at $path', async ({ path, payload }) => {
    expect((await as('Viewer').request(path, post(payload))).status).toBe(403);
    expect((await app.request(path, post(payload))).status).toBe(403);
    expect((await as('Admin').request(path, post(payload, otherWorkspaceId))).status).toBe(403);
  });
});

describe('lead assignment', () => {
  it('filters ineligible candidates, then ranks tag matches and workload', async () => {
    const candidates = [
      { ...candidate, id: '00000000-0000-4000-8000-000000000012', availabilityStatus: 'unavailable', activeLeadCount: 0 },
      { ...candidate, id: '00000000-0000-4000-8000-000000000013', activeLeadCount: 5 },
      { ...candidate, id: '00000000-0000-4000-8000-000000000014', role: 'Viewer', activeLeadCount: 0 },
      { ...candidate, id: '00000000-0000-4000-8000-000000000015', activeLeadCount: 3 },
      { ...candidate, id: '00000000-0000-4000-8000-000000000016', activeLeadCount: 0, serviceTags: [] },
      candidate,
    ];
    const response = await as('Business Developer').request(assignPath, post({ candidates, leadContext }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { assignee: candidate } });
  });

  it('returns null when no candidates qualify', async () => {
    const response = await as('Researcher').request(
      assignPath,
      post({ candidates: [{ ...candidate, status: 'inactive' }], leadContext }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { assignee: null } });
  });

  it('rejects invalid workload or lead context', async () => {
    const api = as('Admin');
    expect((await api.request(assignPath, post({
      candidates: [{ ...candidate, activeLeadCount: -1 }],
      leadContext,
    }))).status).toBe(400);
    expect((await api.request(assignPath, post({
      candidates: [candidate],
      leadContext: { industryTags: [12] },
    }))).status).toBe(400);
  });
});

describe('two-stage approval evaluation', () => {
  it('permits outreach preparation after Stage A before a draft exists', async () => {
    const response = await as('Business Developer').request(approvalPath, post(approval));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { canPrepareOutreach: true, canApproveEmail: false, isEmailApproved: false, currentHash: null },
    });
  });

  it.each([
    { flags: { leadApproved: false }, reason: 'lead_approval_required' },
    { flags: { archived: true }, reason: 'lead_ineligible' },
    { flags: { doNotContact: true }, reason: 'lead_ineligible' },
  ])('blocks Stage B because of $reason', async ({ flags, reason }) => {
    const approvedSnapshotHash = await createEmailSnapshotHash(email);
    const response = await as('Admin').request(approvalPath, post({
      ...approval, ...flags, ...email, emailApproved: true, approvedSnapshotHash,
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { canPrepareOutreach: false, canApproveEmail: false, isEmailApproved: false, invalidatedReason: reason },
    });
  });

  it('accepts Stage A and Stage B when the server-computed snapshot matches', async () => {
    const approvedSnapshotHash = await createEmailSnapshotHash(email);
    const response = await as('Admin').request(approvalPath, post({
      ...approval, ...email, emailApproved: true, approvedSnapshotHash,
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        isLeadApproved: true,
        canPrepareOutreach: true,
        canApproveEmail: true,
        isEmailApproved: true,
        invalidatedReason: null,
        currentHash: approvedSnapshotHash,
      },
    });
  });

  it.each([{ body: 'Edited text.' }, { scheduledFor: null }])(
    'invalidates Stage B when a critical field changes (%j)',
    async (change) => {
      const approvedSnapshotHash = await createEmailSnapshotHash(email);
      const response = await as('Admin').request(approvalPath, post({
        ...approval, ...email, ...change, emailApproved: true, approvedSnapshotHash,
      }));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toMatchObject({
        data: { isLeadApproved: true, isEmailApproved: false, invalidatedReason: 'email_snapshot_changed' },
      });
      expect(body.data.currentHash).not.toBe(approvedSnapshotHash);
    },
  );

  it('rejects incomplete email snapshots and invalid approval hashes', async () => {
    const api = as('Admin');
    expect((await api.request(approvalPath, post({ ...approval, subject: 'Partial draft' }))).status).toBe(400);
    expect((await api.request(approvalPath, post({
      ...approval, ...email, emailApproved: true, approvedSnapshotHash: 'invalid',
    }))).status).toBe(400);
  });
});
