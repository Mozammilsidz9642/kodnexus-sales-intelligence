import type { Role } from '@kodnexus/shared';
import { describe, expect, it } from 'vitest';
import { app, createApp } from '../src/index.js';

const path = '/api/v1/discovery/validate-run';
const workspaceId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const campaignId = '00000000-0000-4000-8000-000000000003';
const companiesHouse = {
  providerKey: 'companies_house',
  name: 'Companies House',
  geoScope: ['GB'],
  isEnabled: true,
};
const run = {
  campaignId,
  discoveryMode: 'Automatic',
  countries: ['United Kingdom', 'India'],
  sources: [companiesHouse],
};

function as(role: Role) {
  return createApp({ resolveActor: () => ({ actorId, workspaceId, role }) });
}

function post(payload: object): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workspace-id': workspaceId },
    body: JSON.stringify(payload),
  };
}

describe('discovery run validation', () => {
  it('rejects Viewers and unverified requests', async () => {
    expect((await as('Viewer').request(path, post(run))).status).toBe(403);
    expect((await app.request(path, post(run))).status).toBe(403);
  });

  it.each([
    { fields: { sources: [] }, code: 'NO_ENABLED_SOURCES' },
    { fields: { sources: [{ ...companiesHouse, isEnabled: false }] }, code: 'NO_ENABLED_SOURCES' },
    { fields: { countries: ['Germany'] }, code: 'NO_MATCHING_SOURCES' },
    { fields: { countries: ['IN'] }, code: 'NO_COUNTRIES' },
    { fields: { countries: ['Atlantis'] }, code: 'VALIDATION_ERROR' },
    { fields: { sources: [{ ...companiesHouse, quotaUsed: -1 }] }, code: 'VALIDATION_ERROR' },
    { fields: { campaignId: 'invalid' }, code: 'VALIDATION_ERROR' },
  ])('rejects $code', async ({ fields, code }) => {
    const response = await as('Researcher').request(path, post({ ...run, ...fields }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code } });
  });

  it('accepts a verified writer when a source covers an effective country', async () => {
    const response = await as('Researcher').request(path, post(run));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        eligible: true,
        excludeIndia: true,
        effectiveCountries: ['United Kingdom'],
        usableSources: [{ providerKey: 'companies_house', countries: ['United Kingdom'] }],
      },
    });
  });
});
