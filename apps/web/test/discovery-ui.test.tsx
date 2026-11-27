import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../src/App.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let container: HTMLDivElement;
let root: Root;

function get<T extends HTMLElement>(selector: string): T {
  const element = container.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

function click(selector: string) {
  act(() => get<HTMLButtonElement>(selector).click());
}

function button(region: string, text: string): HTMLButtonElement {
  const result = Array.from(get(region).querySelectorAll('button')).find(
    (control) => control.textContent?.trim() === text,
  );
  if (!result) throw new Error(`Missing button: ${text}`);
  return result;
}

function country(name: string): HTMLInputElement {
  const label = Array.from(get('[role="group"][aria-label="Countries"]').querySelectorAll('label'))
    .find((item) => item.textContent?.trim() === name);
  const input = label?.querySelector('input');
  if (!input) throw new Error(`Missing country: ${name}`);
  return input;
}

function fillAndSubmit(editor: string, fields: Record<string, string>) {
  const form = get<HTMLFormElement>(`form[aria-label="${editor}"]`);
  for (const [name, value] of Object.entries(fields)) {
    const element = form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${name}"]`);
    if (!element) throw new Error(`Missing form field: ${name}`);
    element.value = value;
  }
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
}

function createCampaign() {
  click('button[aria-label="Company & Campaigns"]');
  const sections = 'nav[aria-label="Company and campaign sections"]';
  act(() => button(sections, 'Offerings').click());
  fillAndSubmit('Offering editor', { name: 'Test offering', category: 'Test', description: 'Test only' });
  act(() => button(sections, 'ICPs').click());
  fillAndSubmit('ICP editor', { name: 'Test ICP', countries: 'Germany' });
  act(() => button(sections, 'Campaigns').click());
  const icpId = get<HTMLSelectElement>('[name="icpId"]').options[1]?.value;
  const offeringId = get<HTMLSelectElement>('[name="offeringId"]').options[1]?.value;
  if (!icpId || !offeringId) throw new Error('Test ICP or offering was not created');
  fillAndSubmit('Campaign editor', { name: 'Test campaign', icpId, offeringId, dailyTarget: '8' });
  click('button[aria-label="Lead Discovery"]');
}

const controls = '[aria-label="Discovery job controls"]';
const source = 'input[aria-label="Companies House"]';

beforeEach(() => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<App />));
  click('button[aria-label="Lead Discovery"]');
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete document.documentElement.dataset.theme;
});

describe('Lead Discovery preview', () => {
  it('opens Lead Discovery and excludes India by default until a writer explicitly changes it', () => {
    expect(get('h1').textContent).toBe('Lead Discovery');
    expect(get('button[aria-label="Lead Discovery"]').getAttribute('aria-current')).toBe('page');
    expect(country('India').disabled).toBe(true);
    expect(container.textContent).toContain('Contact Pending');
    click('.discovery-filters > label.company-check input');
    expect(country('India').disabled).toBe(false);
    act(() => country('India').click());
    expect(country('India').checked).toBe(true);
  });

  it('blocks a mismatched source, then queues and controls a preview once coverage matches', () => {
    createCampaign();
    expect(country('Germany').checked).toBe(true);
    expect(button(controls, 'Start').disabled).toBe(true);
    expect(get('.discovery-eligibility').textContent).toContain('Enable at least one discovery source');
    click(source);
    expect(get('.discovery-eligibility').textContent).toContain(
      'No usable discovery source matches the selected countries',
    );
    expect(button(controls, 'Start').disabled).toBe(true);

    act(() => country('United Kingdom').click());
    expect(get('.discovery-eligibility').textContent).toContain('1 of 2 selected countries');
    act(() => button(controls, 'Start').click());
    expect(get('.discovery-job-status').textContent).toBe('queued');
    act(() => button(controls, 'Pause').click());
    expect(get('.discovery-job-status').textContent).toBe('paused');
    act(() => button(controls, 'Resume').click());
    act(() => button(controls, 'Simulate failure').click());
    act(() => button(controls, 'Retry').click());
    act(() => button(controls, 'Cancel').click());
    expect(get('.discovery-job-status').textContent).toBe('cancelled');
    expect(get('[aria-label="Discovery activity"]').textContent).toContain('Preview retry queued');
  });

  it('keeps filters, source toggles, and job controls read-only for Viewers', () => {
    createCampaign();
    click(source);
    act(() => country('United Kingdom').click());
    const role = get<HTMLSelectElement>('select[aria-label="Preview role"]');
    act(() => {
      role.value = 'Viewer';
      role.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(get('.discovery-filters').matches(':disabled')).toBe(true);
    expect(get(source).matches(':disabled')).toBe(true);
    expect(country('United Kingdom').matches(':disabled')).toBe(true);
    expect(button(controls, 'Start').disabled).toBe(true);
    act(() => button(controls, 'Start').click());
    expect(get('.discovery-job-status').textContent).toBe('Not started');
    expect(container.textContent).toContain('Read-only');
  });
});
