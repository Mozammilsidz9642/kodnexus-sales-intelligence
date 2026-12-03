import { load } from 'cheerio';

export type WebsitePage = { url: URL; html: string; retrievedAt: string };
export type PublicContact = {
  email?: string; name?: string; designation?: string;
  source: string; excerpt: string; retrievedAt: string;
  contactCategory: 'named_professional' | 'generic_business' | 'public_director';
  verificationStatus: 'public_source_unverified';
};

const genericMailbox = /^(info|contact|hello|enquiries|inquiries|office|sales|business|partnerships|press|support|studio|team)([.+-][a-z0-9]+)?$/i;
const restrictedMailbox = /(?:^|[._+-])(?:privacy|dpo|data[._-]?protection|gdpr|legal|compliance|abuse|security|postmaster|hostmaster|no[._-]?reply)(?=$|[._+-])/i;
const addressPattern = /^[\w.+-]+@[a-z0-9.-]+$/i;
const instructionPattern = /(?:\b(?:ignore|disregard|override|forget)\b.{0,70}\b(?:instructions?|prompts?|messages?)\b|\b(?:system prompt|developer message|assistant instructions|reveal (?:your|the) (?:secrets?|api key))\b|\[\/?INST\]|<\|(?:system|assistant|im_start)\|>)/i;
const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

export function visibleHtml(html: string) {
  const $ = load(html);
  $('script, style, noscript, template, iframe, svg, form, [hidden], [inert], [aria-hidden="true" i], .hidden, .sr-only, .visually-hidden').remove();
  $('[style]').filter((_index, node) =>
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0)\s*(?:!important\s*)?(?:;|$)/i.test($(node).attr('style') ?? ''),
  ).remove();
  $('br').replaceWith('\n');
  $('body, body *').contents().filter((_index, node) => node.type === 'text' && instructionPattern.test(clean(node.data))).remove();
  $('p, li, h1, h2, h3, h4, h5, h6, a, span').filter((_index, node) =>
    instructionPattern.test(clean($(node).text())),
  ).remove();
  return $;
}

const rolePattern = /^(?:co[- ]founder|founder|(?:managing|executive|commercial|technical|sales|marketing|operations) director|director|(?:managing |senior )?partner|chief [a-z ]{1,35} officer|ceo|cto|coo|cfo|head of [a-z ]{2,35}|[a-z ]{2,35} manager)$/i;
const fullName = /^[\p{Lu}][\p{L}\p{M}'’.-]+(?:\s+[\p{Lu}][\p{L}\p{M}'’.-]+){1,4}$/u;
const nameKey = (value: string) => clean(value.normalize('NFKC')).toLowerCase();
const words = (value: string) => value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').match(/[a-z]+/g) ?? [];
type Person = { name: string; designation: string; page: WebsitePage; excerpt: string };

function peopleOnPage(page: WebsitePage, $: ReturnType<typeof load>): Person[] {
  if (!/\/(?:about(?:-us)?|team)(?:\/|$)/i.test(page.url.pathname)) return [];
  const people: Person[] = [];
  function add(name: string, role: string, excerpt: string) {
    const roles = role.split(/\s*(?:&|\band\b)\s*/i);
    if (name.length > 120 || !fullName.test(name) || !roles.every((item) => rolePattern.test(item))) return;
    const designation = roles.some((item) => /^co[- ]founder$/i.test(item)) ? 'Co-Founder'
      : roles.some((item) => /^founder$/i.test(item)) ? 'Founder' : role;
    people.push({ name, designation, page, excerpt: excerpt.slice(0, 220) });
  }
  $('h1,h2,h3,h4,h5,h6,strong,p,li').each((_index, node) => {
    const raw = $(node).text();
    const text = clean(raw);
    if (!text || text.length > 180) return;
    const parts = raw.split(/\s*[,|–—]\s*|\s+-\s+|\r?\n+/u).map(clean).filter(Boolean);
    if (parts.length === 2) {
      add(parts[0]!, parts[1]!, text);
    } else {
      const labeled = /^([^:]+):\s*(.+)$/.exec(text);
      const next = clean($(node).next().text());
      if (labeled) add(labeled[2]!, labeled[1]!, text);
      else if ($(node).is('h1,h2,h3,h4,h5,h6,strong')) add(text, next, `${text} ${next}`);
    }
  });
  return people;
}

function contactFrom(page: WebsitePage, excerpt: string, contactCategory: PublicContact['contactCategory']): PublicContact {
  return { source: page.url.href, excerpt, retrievedAt: page.retrievedAt, contactCategory,
    verificationStatus: 'public_source_unverified' };
}

export function collectPublicContacts(pages: WebsitePage[], domain: string, directors: string[]): PublicContact[] {
  const parsed = pages.map((page) => ({ page, $: visibleHtml(page.html) }));
  const people = new Map<string, { name: string; designation: string }>(
    directors.map((name) => [nameKey(name), { name, designation: 'Director' }]),
  );
  const publishedPeople = new Map<string, Person>();
  const matchedNames = new Set<string>();
  for (const { page, $ } of parsed) {
    if (page.url.href.length > 512) continue;
    for (const person of peopleOnPage(page, $)) {
      const key = nameKey(person.name);
      const existing = people.get(key);
      if (!publishedPeople.has(key) || /^(?:Co-)?Founder$/.test(person.designation)) publishedPeople.set(key, person);
      if (!existing || /^(?:Co-)?Founder$/.test(person.designation)) people.set(key, person);
    }
  }
  const contacts = new Map<string, PublicContact>();
  for (const { page, $ } of parsed) {
    if (page.url.href.length > 512) continue;
    $('p,div,li,br,section,footer,h1,h2,h3,h4,h5,h6').append(' ');
    const visible = clean($('body').text()).split(/(?<=[.!?])\s+/).filter((part) => !instructionPattern.test(part)).join(' ');
    const addresses = new Map<string, string>();
    for (const [address] of visible.matchAll(/[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi)) addresses.set(address.toLowerCase(), address);
    $('a[href^="mailto:" i]').each((_index, node) => {
      const target = ($(node).attr('href') ?? '').slice(7).split('?')[0] ?? '';
      try {
        const address = decodeURIComponent(target).trim();
        if (addressPattern.test(address)) addresses.set(address.toLowerCase(), `mailto:${address}`);
      } catch { /* Malformed percent encoding is not a published address. */ }
    });
    for (const [email, excerpt] of addresses) {
      const [local, host] = email.split('@');
      if (!local || host !== domain || local.length > 64 || !addressPattern.test(email) || restrictedMailbox.test(local) || contacts.has(email)) continue;
      if (genericMailbox.test(local)) {
        contacts.set(email, { ...contactFrom(page, excerpt, 'generic_business'), email });
        continue;
      }
      const matches = [...people.values()].filter(({ name }) => {
        const tokens = words(name);
        return tokens.length >= 2 && (local === tokens[0] || local === `${tokens[0]}.${tokens.at(-1)}`);
      });
      if (matches.length === 1) {
        const { name, designation } = matches[0]!;
        matchedNames.add(nameKey(name));
        contacts.set(email, { ...contactFrom(page, excerpt, 'named_professional'), email, name, designation });
      }
    }
    for (const name of directors) {
      const key = nameKey(name);
      const role = publishedPeople.get(key);
      const exact = role?.page === page && /^(?:Co-)?Founder$/.test(role.designation) ? role : undefined;
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const mention = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').exec(visible)?.[0];
      if (exact || (mention && !contacts.has(key))) {
        const excerpt = exact?.excerpt ?? mention!;
        contacts.set(key, { ...contactFrom(page, excerpt, 'public_director'), name, designation: exact?.designation ?? 'Director' });
      }
    }
  }
  for (const [key, person] of publishedPeople) {
    if (contacts.has(key) || matchedNames.has(key)) continue;
    contacts.set(key, { ...contactFrom(person.page, person.excerpt, 'named_professional'),
      name: person.name, designation: person.designation });
  }
  return [...contacts.values()].slice(0, 20);
}
