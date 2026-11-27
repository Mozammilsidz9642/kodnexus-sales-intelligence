import type { Role } from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';
import { app, createApp } from '../src/index.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const otherWorkspaceId = '00000000-0000-4000-8000-000000000003';
const findingsPath = '/api/v1/research/findings/validate';
const quotaPath = '/api/v1/research/quota-check';

const findings = {
  opportunityScore: 100,
  serviceFitScore: 71.5,
  confidenceScore: 55,
  contactQualityScore: 0,
  evidence: [
    {
      classification: 'unverified',
      claim: 'The page lists support services.',
      source: 'Services page',
      verificationStatus: 'unverified',
    },
  ],
  mxValid: true,
  mailboxConfirmed: false,
};

const quotaCheck = {
  primaryProvider: 'gemini',
  allowFallback: true,
  remaining: { gemini: 1, groq: 1 },
};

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

describe('research authorization', () => {
  it.each([
    { path: findingsPath, payload: findings },
    { path: quotaPath, payload: quotaCheck },
  ])('rejects Viewers and unverified requests at $path', async ({ path, payload }) => {
    expect((await as('Viewer').request(path, post(payload))).status).toBe(403);
    expect((await app.request(path, post(payload))).status).toBe(403);
    expect((await as('Researcher').request(path, post(payload, otherWorkspaceId))).status).toBe(403);
  });
});

describe('research findings validation', () => {
  it('accepts all four scores and leaves a valid MX result unconfirmed', async () => {
    const response = await as('Researcher').request(findingsPath, post(findings));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ...findings, mailboxConfirmation: null } });
  });

  it('rejects scores above 100', async () => {
    const response = await as('Admin').request(findingsPath, post({ ...findings, opportunityScore: 101 }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('rejects a confirmed mailbox assertion based only on an MX result', async () => {
    const response = await as('Researcher').request(findingsPath, post({ ...findings, mailboxConfirmed: true }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_MAILBOX_CONFIRMATION' } });
  });

  it('accepts separately sourced mailbox confirmation', async () => {
    const payload = {
      ...findings,
      mailboxConfirmed: true,
      mailboxConfirmation: {
        method: 'recipient_confirmation',
        source: 'Recipient response reference',
        confirmedAt: '2026-11-28T10:00:00Z',
      },
    };
    const response = await as('Researcher').request(findingsPath, post(payload));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: payload });
  });
});

describe('research quota checks', () => {
  it.each([
    { primaryProvider: 'gemini', remaining: { gemini: 1, groq: 2 }, provider: 'gemini', decision: 'primary' },
    { primaryProvider: 'gemini', remaining: { gemini: 0, groq: 2 }, provider: 'groq', decision: 'fallback' },
    { primaryProvider: 'groq', remaining: { gemini: 1, groq: 0 }, provider: 'gemini', decision: 'fallback' },
  ])('selects $provider for the $decision decision', async ({ primaryProvider, remaining, provider, decision }) => {
    const response = await as('Researcher').request(quotaPath, post({ ...quotaCheck, primaryProvider, remaining }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { decision, provider, shouldPauseJob: false } });
  });

  it.each([
    { allowFallback: true, remaining: { gemini: 0, groq: 0 } },
    { allowFallback: false, remaining: { gemini: 0, groq: 2 } },
  ])('pauses when no permitted provider has quota (%j)', async (override) => {
    const response = await as('Admin').request(quotaPath, post({ ...quotaCheck, ...override }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { decision: 'pause', provider: null, shouldPauseJob: true },
    });
  });

  it.each([
    { primaryProvider: 'other' },
    { allowFallback: 'true' },
    { remaining: { gemini: -1, groq: 2 } },
    { remaining: { gemini: 0.5, groq: 0 } },
    { remaining: { gemini: 1 } },
  ])('rejects invalid quota payload fields %j', async (override) => {
    const response = await as('Admin').request(quotaPath, post({ ...quotaCheck, ...override }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });
});
