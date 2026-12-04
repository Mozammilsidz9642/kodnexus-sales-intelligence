import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../src/App.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let container: HTMLDivElement;
let root: Root;

function find<T extends HTMLElement>(selector: string): T {
  const node = container.querySelector<T>(selector);
  if (!node) throw new Error(`Missing element: ${selector}`);
  return node;
}

function click(selector: string) {
  act(() => find<HTMLButtonElement>(selector).click());
}

function section(name: string) {
  const nav = find('nav[aria-label="Company and campaign sections"]');
  const button = Array.from(nav.querySelectorAll('button')).find((item) => item.textContent?.trim() === name);
  if (!button) throw new Error(`Missing company section: ${name}`);
  act(() => button.click());
}

function chooseRole(role: string) {
  const select = find<HTMLSelectElement>('select[aria-label="Preview role"]');
  act(() => {
    select.value = role;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function field<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
  editor: string,
  name: string,
): T {
  return find<T>(`form[aria-label="${editor}"] [name="${name}"]`);
}

function fill(editor: string, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) field(editor, name).value = value;
}

function submit(editor: string) {
  act(() => {
    find<HTMLFormElement>(`form[aria-label="${editor}"]`).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
}

function addOffering() {
  section('Offerings');
  fill('Offering editor', {
    name: 'Integration',
    category: 'Engineering',
    description: 'Connects existing systems',
  });
  submit('Offering editor');
}

function addIcp() {
  section('ICPs');
  fill('ICP editor', {
    name: 'Manufacturers',
    industries: 'Manufacturing',
    designations: 'Operations Director',
    keywords: 'Systems',
    minOpportunityScore: '70',
    minConfidenceScore: '65',
  });
  submit('ICP editor');
}

beforeEach(() => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<App />));
  click('nav button[aria-label="Company & Campaigns"]');
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete document.documentElement.dataset.theme;
});

describe('Company & Campaigns', () => {
  it('opens Company & Campaigns and keeps the existing workspace navigation', () => {
    expect(find('h1').textContent).toBe('Company & Campaigns');
    expect(find('nav button[aria-label="Company & Campaigns"]').getAttribute('aria-current')).toBe(
      'page',
    );
    const workspaceNav = find('nav[aria-label="Workspace navigation"]');
    expect(Array.from(workspaceNav.querySelectorAll('button'), (item) => item.getAttribute('aria-label'))).toEqual([
      'Overview',
      'Company & Campaigns',
      'Lead Discovery',
      'Research & Evidence',
      'CRM & Approvals',
      'Outreach & Sales',
      'Team & RBAC',
      'Admin Panel',
      'Audit Log',
    ]);
  });

  it('saves, approves, and invalidates approval after editing a company profile', () => {
    fill('Edit company profile', {
      websiteUrl: 'https://example.com',
      summary: 'Connects existing systems',
      targetMarkets: 'Germany, United Kingdom',
      capabilities: 'Integrations',
      opportunities: 'Operational reporting',
    });
    submit('Edit company profile');
    expect(find('.company-chip').textContent).toBe('Awaiting approval');
    click('form[aria-label="Edit company profile"] button[type="button"]');
    expect(find('.company-chip').textContent).toBe('Approved');

    fill('Edit company profile', { summary: 'Installs and maintains integrations' });
    submit('Edit company profile');
    expect(find('.company-chip').textContent).toBe('Awaiting approval');
    click('nav button[aria-label="Audit Log"]');
    expect(find('.activity-list').textContent).toContain('Approved company profile');
  });

  it('validates, creates, updates, and toggles offerings, then records each change', () => {
    section('Offerings');
    submit('Offering editor');
    expect(find('[role="alert"]').textContent).toMatch(/offering name/);
    addOffering();
    expect(find('.company-record').textContent).toContain('Integration');

    fill('Offering editor', { name: 'Managed integration' });
    submit('Offering editor');
    click('button[aria-label="Deactivate Managed integration"]');
    expect(find('.company-record').textContent).toContain('Inactive');

    click('nav button[aria-label="Audit Log"]');
    const activity = find('.activity-list').textContent;
    expect(activity).toContain('Created offering Integration');
    expect(activity).toContain('Updated offering Managed integration');
    expect(activity).toContain('Deactivated offering Managed integration');
  });

  it('creates and reselects an ICP with India exclusion enabled, then saves an override', () => {
    chooseRole('Business Developer');
    section('ICPs');
    expect(field<HTMLInputElement>('ICP editor', 'excludeIndia').checked).toBe(true);
    addIcp();
    expect(find('.company-record').textContent).toContain('India excluded');
    act(() => field<HTMLInputElement>('ICP editor', 'excludeIndia').click());
    submit('ICP editor');
    click('.company-record');
    expect(field<HTMLInputElement>('ICP editor', 'excludeIndia').checked).toBe(false);
    expect(find('.company-record').textContent).toContain('India exclusion off');
  });

  it('creates a linked Draft campaign and updates its discovery mode and status', () => {
    section('Campaigns');
    expect(find<HTMLButtonElement>('form[aria-label="Campaign editor"] button[type="submit"]').disabled).toBe(true);
    addOffering();
    addIcp();
    section('Campaigns');
    const icpId = field<HTMLSelectElement>('Campaign editor', 'icpId').options[1]?.value;
    const offeringId = field<HTMLSelectElement>('Campaign editor', 'offeringId').options[1]?.value;
    expect(icpId).toBeTruthy();
    expect(offeringId).toBeTruthy();
    expect(field<HTMLSelectElement>('Campaign editor', 'status').value).toBe('Draft');
    expect(field<HTMLSelectElement>('Campaign editor', 'discoveryStrategy').value).toBe('registry_first');

    fill('Campaign editor', { name: 'UK manufacturing', dailyTarget: '8', icpId: icpId!, offeringId: offeringId! });
    submit('Campaign editor');
    expect(find('.company-record').textContent).toContain('Draft');
    fill('Campaign editor', { discoveryMode: 'Hybrid', discoveryStrategy: 'web_first', webFirstLocality: 'Cardiff', status: 'Paused' });
    submit('Campaign editor');
    expect(find('.company-record').textContent).toContain('Paused · Hybrid');
    expect(container.querySelectorAll('.company-record')).toHaveLength(1);
    click('.company-record');
    expect(field<HTMLSelectElement>('Campaign editor', 'discoveryStrategy').value).toBe('web_first');
    expect(field<HTMLInputElement>('Campaign editor', 'webFirstLocality').value).toBe('Cardiff');
  });

  it('blocks Viewer mutations while allowing a saved record to be read', () => {
    addOffering();
    chooseRole('Viewer');
    click('.company-record');
    expect(field<HTMLInputElement>('Offering editor', 'name').value).toBe('Integration');
    expect(find<HTMLButtonElement>('button[aria-label="Deactivate Integration"]').disabled).toBe(true);

    for (const [name, editor] of [
      ['Offerings', 'Offering editor'],
      ['Company profile', 'Edit company profile'],
      ['ICPs', 'ICP editor'],
      ['Campaigns', 'Campaign editor'],
    ] as const) {
      section(name);
      expect(find(`form[aria-label="${editor}"] fieldset`).matches(':disabled')).toBe(true);
      submit(editor);
    }
    chooseRole('Founder');
    click('nav button[aria-label="Audit Log"]');
    expect(find('.activity-list').querySelectorAll('li')).toHaveLength(2);
  });
});
