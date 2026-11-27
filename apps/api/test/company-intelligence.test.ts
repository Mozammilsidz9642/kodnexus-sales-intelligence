import type { Role } from '@kodnexus/shared';
import { describe, expect, it, vi } from 'vitest';
import { app, createApp } from '../src/index.js';
import { extractPageSummaryFromHtml, validatePublicTargetUrl } from '../src/lib/safe-url.js';
import type { ResolveActor } from '../src/middleware/role-context.js';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const actorId = '00000000-0000-4000-8000-000000000002';
const analyze = '/api/v1/company-profile/analyze';
const websiteUrl = 'https://example.com/';

const offering = { name: 'Implementation', category: 'Engineering', description: 'Connects systems' };
const icp = { name: 'Manufacturers', minOpportunityScore: 70, minConfidenceScore: 60 };
const campaign = {
  name: 'Manufacturing',
  icpId: '00000000-0000-4000-8000-000000000003',
  offeringId: '00000000-0000-4000-8000-000000000004',
  discoveryMode: 'Automatic',
  dailyTarget: 8,
};

const sample = `
  <html><head>
    <title>Example &amp; Co</title>
    <meta name="Description" content="  Implementation   and support ">
    <base href="https://elsewhere.com/">
  </head><body>
    <h1>Services</h1><h2>Integration</h2>
    <p>We connect <strong>existing systems</strong>.</p>
    <a href="/services">Our services</a>
    <a href="/services">Duplicate link</a>
    <a href="javascript:void(0)">Script link</a>
    <a href="http://127.0.0.1/">Local link</a>
    <script>document.title = 'untrusted script'</script>
    <p hidden>Hidden content</p>
  </body></html>
`;

function actorAs(role: Role): ResolveActor {
  return () => ({ workspaceId, actorId, role });
}

function post(body: object, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-workspace-id': workspaceId, ...headers },
    body: JSON.stringify(body),
  };
}

describe('company profile analysis', () => {
  it.each([
    'http://127.0.0.1',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost',
    'http://10.0.0.5',
  ])('blocks %s before requesting preview HTML', async (websiteUrl) => {
    const getPreviewHtml = vi.fn(() => sample);
    const api = createApp({ resolveActor: actorAs('Admin'), getPreviewHtml });
    const response = await api.request(analyze, post({ websiteUrl }));
    expect(response.status).toBe(400);
    expect(getPreviewHtml).not.toHaveBeenCalled();
  });

  it('accepts a verified writer with a public HTTPS URL without network access', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      const api = createApp({ resolveActor: actorAs('Researcher') });
      const response = await api.request(analyze, post({ websiteUrl }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { websiteUrl, fetched: false, signals: null } });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it('extracts signals from explicitly supplied preview HTML', async () => {
    const getPreviewHtml = vi.fn(() => sample);
    const api = createApp({ resolveActor: actorAs('Admin'), getPreviewHtml });
    const response = await api.request(analyze, post({ websiteUrl }));
    expect(response.status).toBe(200);
    expect(getPreviewHtml).toHaveBeenCalledWith(websiteUrl);
    expect(await response.json()).toEqual({
      data: { websiteUrl, fetched: false, signals: extractPageSummaryFromHtml(sample, websiteUrl) },
    });
  });

  it('rejects an unverified caller claiming to be Founder', async () => {
    const response = await app.request(
      analyze,
      post({ websiteUrl }, { 'x-actor-role': 'Founder', 'x-actor-id': actorId }),
    );
    expect(response.status).toBe(403);
  });
});

describe('URL and HTML helpers', () => {
  it.each([
    'ftp://example.com',
    'https://user:pass@example.com',
    'https://user@public.example.com',
    'https://service.localhost.',
    'https://service.local',
    'https://service.internal',
    'https://service.example',
    'https://service.invalid',
    'https://service.test',
    'http://127.1',
    'http://172.31.0.1',
    'http://192.168.0.1',
    'http://100.127.0.1',
    'http://224.0.0.1',
    'http://0.0.0.0',
    'http://[::]',
    'http://[::1]',
    'http://[::ffff:127.0.0.1]',
    'http://[fd00::1]',
    'http://[fe80::1]',
    'http://[ff02::1]',
  ])('rejects %s', (url) => {
    expect(validatePublicTargetUrl(url)).toBeNull();
  });

  it.each([websiteUrl, 'http://8.8.8.8/', 'https://[2606:4700:4700::1111]/'])(
    'accepts the public target %s',
    (url) => expect(validatePublicTargetUrl(url)?.href).toBe(url),
  );

  it('extracts bounded plain-text signals and filters non-public links', () => {
    expect(extractPageSummaryFromHtml(sample, websiteUrl)).toEqual({
      title: 'Example & Co',
      metaDescription: 'Implementation and support',
      headings: ['Services', 'Integration'],
      links: [{ url: 'https://example.com/services', text: 'Our services' }],
      snippets: ['We connect existing systems.'],
    });
    expect(extractPageSummaryFromHtml(`<p>${'a'.repeat(1_000)}</p>`).snippets[0]).toHaveLength(280);
  });
});

describe('company intelligence setup payloads', () => {
  it.each([
    { path: analyze, body: { websiteUrl } },
    { path: '/api/v1/company-offerings', body: offering },
    { path: '/api/v1/icp-profiles', body: icp },
    { path: '/api/v1/campaigns', body: campaign },
  ])('denies a verified Viewer at $path', async ({ path, body }) => {
    const api = createApp({ resolveActor: actorAs('Viewer') });
    expect((await api.request(path, post(body))).status).toBe(403);
  });

  it('validates offerings for Founders and Admins', async () => {
    const path = '/api/v1/company-offerings';
    const api = createApp({ resolveActor: actorAs('Admin') });
    const response = await api.request(path, post(offering));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { ...offering, isActive: true } });
    expect((await api.request(path, post({ ...offering, name: '' }))).status).toBe(400);
    const businessDeveloper = createApp({ resolveActor: actorAs('Business Developer') });
    expect((await businessDeveloper.request(path, post(offering))).status).toBe(403);
  });

  it('validates ICP scores and preserves the explicit India exclusion override', async () => {
    const path = '/api/v1/icp-profiles';
    const api = createApp({ resolveActor: actorAs('Business Developer') });
    const response = await api.request(path, post(icp));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { excludeIndia: true } });
    const override = await api.request(path, post({ ...icp, excludeIndia: false }));
    expect(await override.json()).toMatchObject({ data: { excludeIndia: false } });
    expect((await api.request(path, post({ ...icp, minConfidenceScore: 101 }))).status).toBe(400);
  });

  it('defaults campaigns to Draft and rejects invalid targets', async () => {
    const path = '/api/v1/campaigns';
    const api = createApp({ resolveActor: actorAs('Business Developer') });
    const response = await api.request(path, post(campaign));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ...campaign, status: 'Draft' } });
    expect((await api.request(path, post({ ...campaign, dailyTarget: -1 }))).status).toBe(400);
  });
});
