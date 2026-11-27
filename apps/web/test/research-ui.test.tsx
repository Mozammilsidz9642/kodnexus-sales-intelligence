import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../src/App.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const formSelector = 'form[aria-label="Preview quota settings"]';
let container: HTMLDivElement;
let root: Root;

function get<T extends HTMLElement>(selector: string): T {
  const element = container.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

function click(selector: string) {
  act(() => get(selector).click());
}

function select(selector: string, value: string) {
  act(() => {
    const element = get<HTMLSelectElement>(selector);
    element.value = value;
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function applyCounts(gemini: number, groq: number) {
  get<HTMLInputElement>(`${formSelector} [name="gemini"]`).value = String(gemini);
  get<HTMLInputElement>(`${formSelector} [name="groq"]`).value = String(groq);
  act(() => {
    get<HTMLFormElement>(formSelector).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<App />));
  click('button[aria-label="Research & Evidence"]');
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete document.documentElement.dataset.theme;
});

describe('Research & Evidence preview', () => {
  it('shows a labeled fixture with four separate scores and sourced classification badges', () => {
    expect(get('h1').textContent).toBe('Research & Evidence');
    expect(get('button[aria-label="Research & Evidence"]').getAttribute('aria-current')).toBe('page');
    expect(get('.research-fixture').textContent).toContain('Synthetic lead records');
    const scores = Array.from(container.querySelectorAll('meter'), (meter) => [
      meter.getAttribute('aria-label'), meter.value, meter.min, meter.max,
    ]);
    expect(scores).toEqual([
      ['Opportunity', 82, 0, 100],
      ['Service Fit', 74, 0, 100],
      ['Confidence', 67, 0, 100],
      ['Contact Quality', 35, 0, 100],
    ]);
    expect(Array.from(container.querySelectorAll('.research-evidence-badge'), (badge) => badge.textContent))
      .toEqual(['Confirmed Fact', 'AI Inference', 'Unverified', 'Missing']);
    expect(Array.from(container.querySelectorAll('.research-evidence-list small'), (source) => source.textContent))
      .toEqual([
        'Source: Fixture service brief',
        'Source: Fixture workflow notes',
        'Source: Fixture survey excerpt',
        'Source: Fixture contact record',
      ]);
  });

  it('separates a valid MX result from confirmed or unconfirmed mailbox status', () => {
    const verification = '[aria-label="Contact verification"]';
    expect(Array.from(get(verification).querySelectorAll('dt, dd'), (item) => item.textContent))
      .toEqual(['MX Valid', 'Yes', 'Mailbox Confirmed', 'Mailbox Unconfirmed']);
    const fixture = get<HTMLSelectElement>('select[aria-label="Preview lead"]');
    const secondFixture = fixture.options[1]?.value;
    if (!secondFixture) throw new Error('Missing second preview fixture');
    select('select[aria-label="Preview lead"]', secondFixture);
    expect(Array.from(get(verification).querySelectorAll('dd'), (item) => item.textContent)).toEqual(['Yes', 'Yes']);
    expect(get(verification).textContent).toContain('Fixture recipient response');
  });

  it('reflects changed quotas, fallback, and pause decisions and records authorized edits', () => {
    select('select[aria-label="Preview role"]', 'Researcher');
    const decision = '.research-quota-outcome';
    expect(get(decision).textContent).toContain('Gemini selected as primary');
    expect(get<HTMLInputElement>(`${formSelector} [name="gemini"]`).value).toBe('3');
    expect(get<HTMLInputElement>(`${formSelector} [name="groq"]`).value).toBe('2');
    applyCounts(0, 2);
    expect(get(decision).textContent).toContain('Job must pause');
    click(`${formSelector} input[type="checkbox"]`);
    expect(get(decision).textContent).toContain('Groq selected as fallback');
    select('select[aria-label="Primary provider"]', 'groq');
    expect(get(decision).textContent).toContain('Groq selected as primary');
    applyCounts(0, 0);
    expect(get(decision).textContent).toContain('Job must pause');

    select('select[aria-label="Preview role"]', 'Founder');
    click('button[aria-label="Audit Log"]');
    const activity = get('.activity-list').textContent;
    expect(activity).toContain('Research preview fallback enabled');
    expect(activity).toContain('Research preview primary provider set to Groq');
    expect(activity).toContain('Research preview quota set to Gemini 0, Groq 0');
    expect(activity).toContain('Researcher');
  });

  it('keeps the inspector readable and blocks Viewer quota and provider changes', () => {
    select('select[aria-label="Preview role"]', 'Viewer');
    expect(get('select[aria-label="Primary provider"]').matches(':disabled')).toBe(true);
    expect(get(`${formSelector} input[type="checkbox"]`).matches(':disabled')).toBe(true);
    expect(get(`${formSelector} [name="gemini"]`).matches(':disabled')).toBe(true);
    expect(get(`${formSelector} button[type="submit"]`).matches(':disabled')).toBe(true);
    applyCounts(0, 0);
    expect(get('.research-quota-outcome').textContent).toContain('Gemini selected as primary');
    expect(container.textContent).toContain('Read-only for your selected role');

    select('select[aria-label="Preview role"]', 'Founder');
    expect(get<HTMLInputElement>(`${formSelector} [name="gemini"]`).value).toBe('3');
    click('button[aria-label="Audit Log"]');
    expect(get('.activity-list').querySelectorAll('li')).toHaveLength(1);
  });
});
