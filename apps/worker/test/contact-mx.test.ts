import { expect, it, vi } from 'vitest';
import { checkWebsiteMailDomain } from '../src/contact-mx.js';

it('reports MX availability on the verified domain independently of mailbox existence', async () => {
  const resolver = { resolveMx: vi.fn().mockResolvedValue([{ exchange: 'mx.fixtures.co.uk.', priority: 10 }]), cancel: vi.fn() };
  await expect(checkWebsiteMailDomain('https://www.fixtures.co.uk', { resolver })).resolves.toEqual({
    domain: 'fixtures.co.uk', checkedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    mxStatus: 'available', mailboxExistenceVerified: false,
  });
  expect(resolver.resolveMx).toHaveBeenCalledExactlyOnceWith('fixtures.co.uk');
  expect(resolver.cancel).not.toHaveBeenCalled();
});

it.each([
  { records: [] }, { records: [{ exchange: '.', priority: 0 }] },
  { records: [{ exchange: '.', priority: 0 }, { exchange: 'mail.fixture.com', priority: 1 }] },
  { records: [{ exchange: '', priority: 0 }] }, { records: [{ exchange: '123.45.67.89', priority: 0 }] },
  { records: [{ exchange: 'mail.fixture.com', priority: -1 }] },
])('rejects empty, null, or invalid MX responses %#', async ({ records }) => {
  const resolver = { resolveMx: vi.fn().mockResolvedValue(records), cancel: vi.fn() };
  await expect(checkWebsiteMailDomain('https://fixture.com', { resolver })).resolves
    .toMatchObject({ mxStatus: 'unavailable', mailboxExistenceVerified: false });
});

it.each([['ENOTFOUND', 'unavailable'], ['ENODATA', 'unavailable'], ['ESERVFAIL', 'unverified'], ['ETIMEOUT', 'unverified']])(
  'classifies DNS %s as %s', async (code, mxStatus) => {
    const resolver = { resolveMx: vi.fn().mockRejectedValue(Object.assign(new Error('DNS error'), { code })), cancel: vi.fn() };
    await expect(checkWebsiteMailDomain('https://fixture.com', { resolver })).resolves
      .toMatchObject({ mxStatus, mailboxExistenceVerified: false });
  },
);

it('bounds a stalled MX request and cancels the resolver', async () => {
  const resolver = { resolveMx: vi.fn().mockImplementation(() => new Promise(() => {})), cancel: vi.fn() };
  await expect(checkWebsiteMailDomain('https://fixture.com', { resolver, timeoutMs: 10 })).resolves
    .toMatchObject({ mxStatus: 'unverified', mailboxExistenceVerified: false });
  expect(resolver.cancel).toHaveBeenCalledOnce();
});

it.each([undefined, 'http://fixture.com', 'https://127.0.0.1', 'https://u:p@fixture.com'])(
  'skips DNS when there is no verified public HTTPS domain (%s)', async (website) => {
    const resolver = { resolveMx: vi.fn(), cancel: vi.fn() };
    await expect(checkWebsiteMailDomain(website, { resolver })).resolves.toEqual({
      mxStatus: 'unverified', domain: null, checkedAt: null, mailboxExistenceVerified: false,
    });
    expect(resolver.resolveMx).not.toHaveBeenCalled();
  },
);
