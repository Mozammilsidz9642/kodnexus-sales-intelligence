import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import type { IncomingHttpHeaders, RequestOptions } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { collectResearchEvidence } from '../src/web-researcher.js';

const request = vi.hoisted(() => vi.fn());
vi.mock('node:https', () => ({ request }));

const subject = {
  companyName: 'Fixture Limited', websiteUrl: 'https://fixture.com', registry: [{ external_id: '00000123' }],
};
const resolve = async () => [{ address: '93.184.216.34', family: 4 }];
type Reply = { status: number; headers?: IncomingHttpHeaders; body?: Buffer };
const identity = '<footer>Company No. 00000123</footer>';

function serve(reply: (url: URL) => Reply) {
  request.mockImplementation((url: URL, options: RequestOptions, receive: (response: PassThrough) => void) => {
    const client = new EventEmitter();
    return Object.assign(client, { end: () => queueMicrotask(() => {
      if (options.signal?.aborted) {
        client.emit('error', options.signal.reason);
        return;
      }
      const result = reply(url);
      const response = Object.assign(new PassThrough(), { statusCode: result.status, headers: result.headers ?? {} });
      receive(response);
      if (!response.destroyed) response.end(result.body);
    }) });
  });
}

afterEach(() => {
  request.mockReset();
  vi.restoreAllMocks();
});

it('requests HTML with an honest crawler identity and verifies bounded gzip XHTML', async () => {
  serve((url) => url.pathname === '/' ? { status: 200, headers: {
    'content-type': 'application/xhtml+xml; charset=utf-8', 'content-encoding': 'gzip',
  }, body: gzipSync(identity) } : { status: 404 });
  const report = await collectResearchEvidence(subject, { resolve });
  expect(report.verifiedWebsite).toBe('https://fixture.com');
  const options = request.mock.calls[0]?.[1] as RequestOptions;
  expect(options).toMatchObject({ method: 'GET', agent: false, family: 4, headers: {
    Accept: 'text/html, application/xhtml+xml;q=0.9', 'Accept-Language': 'en-GB,en;q=0.8',
    'Accept-Encoding': 'gzip, identity', 'User-Agent': 'KodnexusResearch/1.0',
  } });
  const callback = vi.fn();
  options.lookup?.('fixture.com', { all: true }, callback);
  expect(callback).toHaveBeenCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);
  expect(report.fetchIssues?.http_not_found).toBe(7);
});

it.each([[403, 'http_forbidden'], [405, 'http_method_not_allowed']] as const)(
  'tries the public landing page after homepage HTTP %i', async (status, issue) => {
    serve((url) => url.pathname === '/' ? { status } : url.pathname === '/legal'
      ? { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(identity) } : { status: 404 });
    const report = await collectResearchEvidence(subject, { resolve, landingPaths: ['/legal'] });
    expect(report).toMatchObject({ verifiedWebsite: 'https://fixture.com', fetchIssues: { [issue]: 1 } });
    expect(request.mock.calls.slice(0, 2).map(([url]) => url.pathname)).toEqual(['/', '/legal']);
    if (status === 403) expect(request).toHaveBeenCalledTimes(2);
  },
);

it.each([[401, 'http_unauthorized'], [429, 'http_rate_limited'], [503, 'http_server_error']] as const)(
  'records HTTP %i without issuing more requests to that origin', async (status, issue) => {
    serve(() => ({ status, headers: { 'retry-after': '60' } }));
    await expect(collectResearchEvidence(subject, { resolve, landingPaths: ['/legal'] }))
      .resolves.toMatchObject({ websiteCheck: 'fetch_failed', fetchIssues: { [issue]: 1 } });
    expect(request).toHaveBeenCalledOnce();
  },
);

it('distinguishes missing pages from unusable bodies and enforces the decompressed size limit', async () => {
  serve(() => ({ status: 404 }));
  await expect(collectResearchEvidence(subject, { resolve })).resolves.toMatchObject({
    websiteCheck: 'no_candidates', fetchIssues: { http_not_found: 6 },
  });
  serve((url) => url.pathname === '/' ? { status: 200, headers: {
    'content-type': 'text/html', 'content-encoding': 'gzip',
  }, body: gzipSync(identity + ' '.repeat(256_000)) } : { status: 404 });
  const report = await collectResearchEvidence(subject, { resolve });
  expect(report).toMatchObject({ websiteCheck: 'fetch_failed', fetchIssues: { byte_budget: 1 } });
  expect(report.verifiedWebsite).toBeUndefined();
});

it('bounds individual attempts so a homepage timeout leaves time for the landing page', async () => {
  const nativeTimeout = AbortSignal.timeout;
  let firstAttempt = true;
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    if (ms === 4_000 && firstAttempt) {
      firstAttempt = false;
      return AbortSignal.abort(new DOMException('fixture', 'TimeoutError'));
    }
    return nativeTimeout(ms);
  });
  serve((url) => url.pathname === '/legal' ? { status: 200, headers: { 'content-type': 'text/html' },
    body: Buffer.from(identity) } : { status: 404 });
  await expect(collectResearchEvidence(subject, { resolve, landingPaths: ['/legal'] })).resolves.toMatchObject({
    verifiedWebsite: 'https://fixture.com', fetchIssues: { timeout: 1 },
  });
  expect(timeout).toHaveBeenCalledWith(10_000);
  expect(timeout).toHaveBeenCalledWith(4_000);
});
