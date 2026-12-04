import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceSession } from '../src/components/AuthWorkspaceGate.js';
import { LiveLeadReview } from '../src/components/pipeline/LiveLeadReview.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

// Legal names and company numbers are from Companies House. Everything else,
// including scenario outcomes, people, sites, and addresses, is simulated.
const companies = [
  ['TESCO PLC', '00445790', 'Welwyn Garden City', 'ready'],
  ['NEXT PLC', '04412362', 'Leicester', 'ready'],
  ['GREGGS PLC', '00502851', 'Newcastle Upon Tyne', 'assess'],
  ['RIGHTMOVE PLC', '06426485', 'Milton Keynes', 'assess'],
  ['BT GROUP PLC', '04190816', 'London', 'review'],
  ['NATIONAL GRID PLC', '04031152', 'London', 'director-only'],
  ['UNILEVER PLC', '00041424', 'Wirral', 'no-website'],
  ['ASTRAZENECA PLC', '02723534', 'Cambridge', 'below'],
  ['BAE SYSTEMS PLC', '01470151', 'London', 'below'],
  ['ROLLS-ROYCE PLC', '01003142', 'London', 'below'],
] as const;

const session: WorkspaceSession = {
  workspaceId: '00000000-0000-4000-8000-000000000001',
  actorId: '00000000-0000-4000-8000-000000000002', actorRole: 'Founder', accessToken: 'fixture-token',
};
const id = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
let container: HTMLDivElement;
let root: Root;
const confirm = vi.fn(() => true);
const requests = vi.fn();
const assessed = new Set<string>();
const approved = new Set<string>();
const drafts = new Set<string>();
const rejected = new Set<string>();

function crmPayload() {
  return {
    leads: companies.map(([name, , city, outcome], index) => {
      const leadId = id(index);
      const pending = outcome === 'director-only' || outcome === 'no-website';
      const qualified = outcome === 'ready' || outcome === 'assess';
      return { id: leadId, company_name: name, city, country: 'United Kingdom', industry: 'Benchmark industry',
        pipeline_stage: pending ? 'Contact Pending' : 'Researched', lead_approved: approved.has(leadId),
        reviewStatus: outcome === 'below' ? 'Below Threshold' : pending ? 'Contact Pending'
          : qualified && assessed.has(id(index + 100)) ? 'Qualified' : 'Needs Review' };
    }),
    research: companies.flatMap(([, number, , outcome], index) => {
      const website = `https://company-${number}.test`;
      const hasWebsite = outcome !== 'no-website';
      const source = hasWebsite ? `${website}/about` : `https://find-and-update.company-information.service.gov.uk/company/${number}`;
      return [{
        id: id(index + 300), lead_id: id(index), verified_website_url: hasWebsite ? website : null,
        summary: 'Simulated business research for this benchmark.',
        qualification_status: outcome === 'below' ? 'below_threshold' : ['ready', 'assess'].includes(outcome) ? 'qualified' : 'needs_review',
        service_fit_score: outcome === 'below' ? 21 : 84, opportunity_score: 77, confidence_score: 81,
        grounding: { claims: [{ kind: 'summary', evidenceId: 'source-1', quote: 'Fixture business evidence.' }],
          missingEvidence: ['Mailbox existence was not independently verified.'] },
        evidence_sources: [{ id: 'source-1', url: source }],
        officer_provenance: outcome === 'director-only' || outcome === 'no-website' ? [{ external_id: number,
          source_url: `https://find-and-update.company-information.service.gov.uk/company/${number}/officers`,
          metadata_json: { officers: [{ name: 'Fixture Director', officer_role: 'director' }] } }] : [],
      }];
    }),
    registrySources: companies.map(([, number], index) => ({ id: id(index + 200), lead_id: id(index),
      provider_key: 'companies_house', external_id: number, sic_codes: ['62012'],
      source_url: `https://find-and-update.company-information.service.gov.uk/company/${number}` })),
    contacts: companies.flatMap(([, number, , outcome], index) => {
      if (outcome === 'no-website' || outcome === 'below') return [];
      const website = `https://company-${number}.test`;
      const source = `${website}/team`;
      const director = outcome === 'director-only';
      const named = index % 2 === 0;
      const contactId = id(index + 100);
      return [{
        id: contactId, lead_id: id(index), full_name: director ? 'Fixture Director' : named ? 'Fixture Professional' : null,
        email: director ? null : `${named ? 'fixture' : 'hello'}@company-${number}.test`,
        designation: index === 2 ? 'Co-Founder' : director ? 'Director' : null, source_ref: source,
        mailbox_confirmed: false, mxStatus: director ? 'unverified' : outcome === 'review' ? 'unavailable' : 'available',
        recipientCompliance: director ? null : assessed.has(contactId) ? 'Cleared by reviewer' : 'Requires eligibility assessment',
        public_source_evidence: { source, excerpt: index === 2 ? 'Fixture Professional, Co-Founder' : 'Simulated public contact evidence.',
          retrievedAt: '2026-12-04T06:00:00.000Z',
          contactCategory: director ? 'public_director' : named ? 'named_professional' : 'generic_business' },
      }];
    }),
    approvals: [...approved, ...rejected].map((leadId) => ({ id: leadId, entity_id: leadId, stage: 'lead_approval',
      decision: approved.has(leadId) ? 'approved' : 'rejected' })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  assessed.clear();
  assessed.add(id(100));
  assessed.add(id(101));
  approved.clear();
  drafts.clear();
  rejected.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  requests.mockImplementation(async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get('x-workspace-id')).toBe(session.workspaceId);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture-token');
    if (url === '/api/v1/crm') return Response.json({ data: crmPayload() });
    const input = JSON.parse(String(init.body));
    if (url === '/api/v1/outreach/recipient-reviews') {
      expect(input).toMatchObject({ subscriber: 'corporate', legalBasis: 'legitimate_interests', evidence: expect.stringMatching(/Simulated assessment/) });
      assessed.add(input.contactId);
      return Response.json({ data: { id: input.contactId, draftQueued: false } }, { status: 201 });
    }
    if (url === '/api/v1/crm/workflow-review') {
      return Response.json({ data: input.items.map(({ id: leadId }: { id: string }) => {
        if (input.action === 'reject_lead') {
          rejected.add(leadId);
          return { id: leadId, ok: true };
        }
        const index = companies.findIndex((_, index) => id(index) === leadId);
        if (index < 0 || index > 3 || !assessed.has(id(index + 100))) return { id: leadId, ok: false };
        approved.add(leadId);
        drafts.add(leadId);
        return { id: leadId, ok: true, detail: { draftQueued: true } };
      }) });
    }
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal('fetch', requests);
  vi.stubGlobal('confirm', confirm);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function button(text: string, scope: ParentNode = container) {
  const result = [...scope.querySelectorAll('button')].find((element) => element.textContent === text);
  if (!result) throw new Error(`Button missing: ${text}`);
  return result;
}

async function switchQueue(value: string) {
  await act(async () => {
    const select = container.querySelector('select')!;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function clearContact(company: string, count: () => void) {
  const card = container.querySelector(`article[aria-label="${company}"]`)!;
  await act(async () => { count(); card.querySelector('summary')!.click(); });
  const textarea = card.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    count();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Simulated assessment with supporting evidence.');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { count(); button('Clear corporate recipient', card).click(); });
}

it('classifies ten Companies House identities and completes the four-lead approval workflow in ten actions', async () => {
  await act(async () => root.render(<LiveLeadReview session={session} initialQueue="All Leads" />));
  expect([...container.querySelectorAll('article.lead-review-card')].map((card) => card.getAttribute('aria-label')))
    .toEqual(companies.map(([name]) => name));
  const expected = [
    ['Ready for Stage A', ['TESCO PLC', 'NEXT PLC']],
    ['Contact Pending', ['NATIONAL GRID PLC', 'UNILEVER PLC']],
    ['Needs Review', ['GREGGS PLC', 'RIGHTMOVE PLC', 'BT GROUP PLC']],
    ['Below Threshold / Disqualified', ['ASTRAZENECA PLC', 'BAE SYSTEMS PLC', 'ROLLS-ROYCE PLC']],
  ] as const;
  for (const [queue, names] of expected) {
    await switchQueue(queue);
    expect([...container.querySelectorAll('article.lead-review-card')].map((card) => card.getAttribute('aria-label'))).toEqual(names);
  }
  await switchQueue('Needs Review');
  const greggs = container.querySelector('[aria-label="GREGGS PLC"]')!;
  expect(greggs.textContent).toMatch(/Service Fit84\/100/);
  expect(greggs.textContent).toContain('MX available');
  expect(greggs.textContent).toContain('Individual mailbox existence is not independently verified.');
  expect(greggs.textContent).toContain('Requires eligibility assessment');
  expect(greggs.textContent).toContain('Co-Founder');
  expect(greggs.querySelector('a[href="https://company-00502851.test/about"]')).not.toBeNull();
  expect(greggs.querySelector('time')?.dateTime).toBe('2026-12-04T06:00:00.000Z');
  expect(greggs.textContent).toContain('Missing Evidence');

  let actions = 0;
  const count = () => { actions++; };
  await clearContact('GREGGS PLC', count);
  await clearContact('RIGHTMOVE PLC', count);
  count(); await switchQueue('Ready for Stage A');
  await act(async () => { count(); button('Select ready leads').click(); });
  expect(container.textContent).toContain('4 selected');
  await act(async () => { count(); button('Approve selected at Stage A').click(); });
  expect(actions + confirm.mock.calls.length).toBe(10);
  expect(container.textContent).toContain('4 of 4 decisions saved. 4 AI drafts queued.');
  expect([...drafts]).toEqual([id(0), id(1), id(2), id(3)]);
  const writes = requests.mock.calls.filter(([, options]) => options.method === 'POST').map(([url]) => url);
  expect(writes).toEqual(['/api/v1/outreach/recipient-reviews', '/api/v1/outreach/recipient-reviews', '/api/v1/crm/workflow-review']);
});

it('shows director evidence without inventing founder status and keeps Viewer controls read-only', async () => {
  await act(async () => root.render(<LiveLeadReview session={{ ...session, actorRole: 'Viewer' }} initialQueue="All Leads" />));
  const director = container.querySelector('[aria-label="NATIONAL GRID PLC"]')!;
  expect(director.querySelector('[aria-label="Decision-makers and contacts"]')?.textContent)
    .toContain('Fixture DirectorRegistry Director (Companies House)');
  expect(director.textContent).toContain('Public director');
  expect(director.textContent).toContain('MX unverified');
  expect(director.textContent).not.toContain('Co-Founder');
  const registryOnly = [...container.querySelectorAll('article.lead-review-card')]
    .find((card) => card.textContent?.includes('No verified website'))!;
  expect(registryOnly.textContent).toContain('Contact Pending');
  expect(registryOnly.querySelector('[aria-label="Decision-makers and contacts"]')?.textContent)
    .toContain('Registry Director (Companies House)');
  expect(registryOnly.textContent).not.toContain('Clear corporate recipient');
  expect(container.textContent).toContain('MX unavailable');
  expect(container.querySelector('textarea')).toBeNull();
  expect([...container.querySelectorAll('button')].some((element) => /Approve Stage A|Reject Stage A|Clear corporate/.test(element.textContent ?? ''))).toBe(false);
  expect(requests.mock.calls.map(([url]) => url)).toEqual(['/api/v1/crm']);
});

it('keeps individual Stage A approval and allows rejecting a below-threshold lead without queueing it', async () => {
  await act(async () => root.render(<LiveLeadReview session={session} />));
  const first = container.querySelector('[aria-label="TESCO PLC"]')!;
  await act(async () => button('Approve Stage A', first).click());
  expect([...drafts]).toEqual([id(0)]);
  await switchQueue('Below Threshold / Disqualified');
  const below = container.querySelector('[aria-label="ASTRAZENECA PLC"]')!;
  expect([...below.querySelectorAll('button')].some((element) => element.textContent === 'Approve Stage A')).toBe(false);
  await act(async () => button('Reject Stage A', below).click());
  expect([...rejected]).toEqual([id(7)]);
  expect([...drafts]).toEqual([id(0)]);
});
