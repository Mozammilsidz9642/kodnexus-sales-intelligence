import { load } from 'cheerio/slim';

const nonPublicSuffixes = new Set(['localhost', 'local', 'internal', 'example', 'invalid', 'test']);
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const maxUrlLength = 4_096;
const maxHtmlLength = 256 * 1024;

function isPublicIpv4(hostname: string): boolean {
  const [first = 0, second = 0, third = 0] = hostname.split('.').map(Number);

  if (first === 0 || first === 10 || first === 127 || first >= 224) return false;
  if (first === 100 && second >= 64 && second <= 127) return false;
  if (first === 169 && second === 254) return false;
  if (first === 172 && second >= 16 && second <= 31) return false;
  if (first === 192 && (second === 168 || (second === 0 && (third === 0 || third === 2)))) {
    return false;
  }
  if (first === 192 && second === 88 && third === 99) return false;
  if (first === 198 && (second === 18 || second === 19 || (second === 51 && third === 100))) {
    return false;
  }
  return !(first === 203 && second === 0 && third === 113);
}

function isPublicIpv6(hostname: string): boolean {
  const [first = '', second = ''] = hostname.slice(1, -1).split(':');
  const prefix = Number.parseInt(first, 16);
  const next = Number.parseInt(second || '0', 16);

  // Require ordinary global unicast. This excludes mapped IPv4, local and multicast space.
  if (!(prefix >= 0x2000 && prefix <= 0x3fff)) return false;
  if (prefix === 0x2001 && (next <= 0x01ff || next === 0x0db8)) return false;
  if (prefix === 0x2002) return false;
  return !(prefix === 0x3fff && next <= 0x0fff);
}

/** Checks URL syntax and literal hosts only. This helper performs no DNS or HTTP requests. */
export function validatePublicTargetUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;

  const source = value.trim();
  if (source.length > maxUrlLength || /[\s\\\u0000-\u001f\u007f]/u.test(source)) return null;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(source)?.[1];
  if (!authority || authority.includes('@')) return null;

  // WHATWG parsing canonicalizes numeric IPv4 and compressed IPv6 before the range checks.
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;

  const hostname = url.hostname.replace(/\.$/, '');
  if (hostname.startsWith('[')) return isPublicIpv6(hostname) ? url : null;
  if (/^\d+(?:\.\d+){3}$/.test(hostname)) return isPublicIpv4(hostname) ? url : null;

  const labels = hostname.split('.');
  if (
    hostname.length > 253 ||
    labels.length < 2 ||
    nonPublicSuffixes.has(labels.at(-1) ?? '') ||
    !labels.every((label) => dnsLabel.test(label))
  ) {
    return null;
  }

  return url;
}

export type PageSummary = {
  title: string | null;
  metaDescription: string | null;
  headings: string[];
  links: { url: string; text: string }[];
  snippets: string[];
};

function compactText(text: string | undefined, limit: number): string {
  return (text ?? '').replace(/\s+/gu, ' ').trim().slice(0, limit);
}

function limitedTexts(texts: string[], limit: number): string[] {
  return [...new Set(texts.filter(Boolean))].slice(0, limit);
}

/** Parses supplied HTML as data and emits bounded text and URLs. It never loads the page or its links. */
export function extractPageSummaryFromHtml(html: string, pageUrl?: URL | string): PageSummary {
  const $ = load(html.slice(0, maxHtmlLength));
  $('script, style, template, noscript, iframe, svg, [hidden], [aria-hidden="true"]').remove();

  const base = validatePublicTargetUrl(pageUrl instanceof URL ? pageUrl.href : pageUrl);
  const links: PageSummary['links'] = [];
  const seen = new Set<string>();
  for (const anchor of $('a[href]').toArray()) {
    const href = $(anchor).attr('href')?.trim();
    if (!href || href.startsWith('#') || href.length > maxUrlLength) continue;

    // Use the supplied page URL for relative links and ignore document-provided base tags.
    let candidate = href;
    if (base && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      try {
        candidate = new URL(href, base).href;
      } catch {
        continue;
      }
    }

    const url = validatePublicTargetUrl(candidate);
    if (!url || seen.has(url.href)) continue;
    seen.add(url.href);
    links.push({ url: url.href, text: compactText($(anchor).text(), 120) });
    if (links.length === 16) break;
  }

  const headings = $('h1, h2, h3, h4, h5, h6')
    .map((_, node) => compactText($(node).text(), 160))
    .get();
  const snippets = $('p, li').map((_, node) => compactText($(node).text(), 280)).get();
  const bodyText = compactText($('main').first().text() || $('body').first().text(), 280);

  return {
    title: compactText($('title').first().text(), 200) || null,
    metaDescription: compactText($('meta[name="description" i]').first().attr('content'), 320) || null,
    headings: limitedTexts(headings, 12),
    links,
    snippets: limitedTexts(snippets.some(Boolean) ? snippets : [bodyText], 8),
  };
}
