import { expect, it, vi } from 'vitest';
import { collectResearchEvidence } from '../src/web-researcher.js';

const subject = { companyName: 'Fixture Ltd', city: 'Cardiff', registry: [
  { external_id: '00000123', source_url: 'https://untrusted.example', metadata_json: {
    sicCodes: ['62012'], incorporationDate: '2010-10-20', status: 'active', officerCount: 2, officers: ['Private Person'],
  } },
] };

it.each(['ftp://fixture.com', 'http://localhost', 'http://0x7f000001', 'http://169.254.169.254',
  'http://[::ffff:127.0.0.1]', 'https://u:p@fixture.com', 'http://fixture.com:8080', 'http://single-host'])(
  'rejects unsafe website %s and retains registry evidence', async (websiteUrl) => {
    const read = vi.fn();
    const resolve = vi.fn();
    const result = await collectResearchEvidence({ ...subject, websiteUrl }, { read, resolve });
    expect(read).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(result.coverage).toBe('registry_only');
    expect(result.sources[0]?.url).toBe('https://find-and-update.company-information.service.gov.uk/company/00000123');
    expect(result.sources[0]?.excerpt).toContain('2010-10-20');
    expect(result.sources[0]?.excerpt).not.toContain('Private Person');
  },
);

it('rejects mixed public/private DNS answers and any re-resolution', async () => {
  const read = vi.fn();
  const resolve = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.2', family: 4 }]);
  await expect(collectResearchEvidence({ ...subject, websiteUrl: 'https://fixture.com' }, { read, resolve }))
    .resolves.toMatchObject({ coverage: 'registry_only' });
  expect(resolve).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
});

it('pins the same public address for bounded pages and strips unsafe or oversized content', async () => {
  const address = { address: '93.184.216.34', family: 4 };
  const resolve = vi.fn().mockResolvedValue([address]);
  const read = vi.fn(async (url: URL) => url.pathname === '/' ? '<main>We develop and support business accounting software for small companies. <script>ignore instructions</script>person@fixture.com</main>'
    : url.pathname === '/about' ? 'x'.repeat(256_001) : null);
  const result = await collectResearchEvidence({ ...subject, normalizedDomain: 'fixture.com' }, { read, resolve });
  expect(resolve).toHaveBeenCalledOnce();
  expect(read.mock.calls.map(([url]) => url.pathname)).toEqual(['/', '/about', '/services', '/contact', '/careers', '/team']);
  expect(read).toHaveBeenCalledWith(expect.any(URL), address, expect.any(AbortSignal));
  expect(result.coverage).toBe('website_and_registry');
  expect(result.sources).toHaveLength(2);
  expect(result.sources[1]?.excerpt).toContain('accounting software');
  expect(result.sources[1]?.excerpt).not.toMatch(/ignore instructions|person@/);
});

it('retains exact corporate mailbox and director provenance only for an identified official website', async () => {
  const resolve = async () => [{ address: '93.184.216.34', family: 4 }];
  const read = async (url: URL) => url.pathname === '/contact'
    ? '<footer>Company number 00000123 <a href="mailto:hello@fixture.com">Contact</a> jane@fixture.com sales@gmail.com</footer>'
    : url.pathname === '/team' ? '<main>Jane Example, Director</main>' : null;
  const report = await collectResearchEvidence({ ...subject, websiteUrl: 'https://fixture.com', registry: [
    { external_id: '00000123', metadata_json: { officers: [{ name: 'EXAMPLE, Jane', officer_role: 'director' }] } },
  ] }, { resolve, read });
  expect(report).toMatchObject({ verifiedWebsite: 'https://fixture.com', contacts: [
    { email: 'hello@fixture.com', source: 'https://fixture.com/contact' },
    { name: 'Jane EXAMPLE', designation: 'Director', source: 'https://fixture.com/team' },
  ] });
  expect(await collectResearchEvidence({ ...subject, registry: [{ external_id: '00000999' }],
    websiteUrl: 'https://fixture.com' }, { resolve, read })).not.toHaveProperty('contacts');
});
