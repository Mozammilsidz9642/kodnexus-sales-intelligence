import type { MxRecord } from 'node:dns';
import { Resolver } from 'node:dns/promises';
import { publicSite } from './web-researcher.js';

export type DomainMailCheck = {
  domain: string | null;
  checkedAt: string | null;
  mxStatus: 'available' | 'unavailable' | 'unverified';
  mailboxExistenceVerified: false;
};

const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export async function checkWebsiteMailDomain(verifiedWebsite: string | undefined, options: {
  resolver?: Pick<Resolver, 'resolveMx' | 'cancel'>;
  timeoutMs?: number;
} = {}): Promise<DomainMailCheck> {
  const result: DomainMailCheck = { domain: null, checkedAt: null, mxStatus: 'unverified', mailboxExistenceVerified: false };
  if (!verifiedWebsite) return result;
  try {
    const domain = publicSite(verifiedWebsite).hostname.replace(/^www\./, '').replace(/\.$/, '');
    if (!hostname.test(domain)) return result;
    result.domain = domain;
  } catch { return result; }

  const resolver = options.resolver ?? new Resolver({ timeout: 1_500, tries: 1 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => { resolve(null); resolver.cancel(); }, options.timeoutMs ?? 2_000);
    });
    const records = await Promise.race([resolver.resolveMx(result.domain), deadline]);
    if (records) {
      const nullMx = records.some(({ exchange }) => exchange === '.' || exchange === '');
      const validMx = ({ exchange, priority }: MxRecord) => Number.isInteger(priority) && priority >= 0 && priority <= 65_535 &&
        hostname.test(exchange.replace(/\.$/, '')) && /[a-z]/i.test(exchange);
      result.mxStatus = !nullMx && records.some(validMx) ? 'available' : 'unavailable';
    }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOTFOUND' || error.code === 'ENODATA')) {
      result.mxStatus = 'unavailable';
    }
  } finally {
    clearTimeout(timer);
    result.checkedAt = new Date().toISOString();
  }
  return result;
}
