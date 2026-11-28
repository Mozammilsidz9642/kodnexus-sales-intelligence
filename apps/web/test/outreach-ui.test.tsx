import { webcrypto } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App.js';

let container: HTMLDivElement;
let root: Root;

function get<T extends HTMLElement>(selector: string): T {
  const element = container.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

function button(label: string): HTMLButtonElement {
  const element = Array.from(container.querySelectorAll('button')).find(
    (item) => item.getAttribute('aria-label') === label || item.textContent?.trim() === label,
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}

function click(label: string) {
  act(() => button(label).click());
}

function select(label: string, value: string) {
  act(() => {
    const control = get<HTMLSelectElement>(`select[aria-label="${label}"]`);
    control.value = value;
    control.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function submit(label: string, fields: Record<string, string>) {
  const form = get<HTMLFormElement>(`form[aria-label="${label}"]`);
  for (const [name, value] of Object.entries(fields)) {
    const input = form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
    if (!input) throw new Error(`Missing input: ${name}`);
    input.value = value;
  }
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
}

async function showsBlock(reason: string) {
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(get('output[aria-label="canSend"]').textContent).toBe('canSend: false');
    expect(get('[aria-label="blockReasons"]').textContent).toContain(reason);
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<App />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
});

describe('Outreach & Sales preview', () => {
  it('opens the view, labels fixtures, and shows missing and invalidated approval blocks', async () => {
    click('Outreach & Sales');
    expect(get('h1').textContent).toBe('Outreach & Sales');
    expect(button('Outreach & Sales').getAttribute('aria-current')).toBe('page');
    expect(container.textContent).toContain('Synthetic preview fixtures');
    await showsBlock('legal_eligibility_unknown');
    expect(get('[aria-label="blockReasons"]').textContent).toContain('stage_a_not_approved');
    expect(get('[aria-label="blockReasons"]').textContent).toContain('stage_b_not_approved');

    select('Preview draft', 'stale');
    await showsBlock('approved_snapshot_mismatch');
    select('Preview draft', 'duplicate');
    await showsBlock('duplicate_send');
  });

  it('adds and removes a manual suppression and updates the live check', async () => {
    click('Outreach & Sales');
    submit('Add suppression', { emailOrDomain: 'EXAMPLE.COM', reason: 'Fixture policy' });
    await showsBlock('recipient_suppressed');
    expect(get('[aria-label="Suppression list"]').textContent).toContain('example.com');
    click('Remove suppression for example.com');
    await showsBlock('legal_eligibility_unknown');
    expect(get('[aria-label="blockReasons"]').textContent).not.toContain('recipient_suppressed');
  });

  it('suppresses an Unsubscribe reply, preserves its opt-out, and audits the decision', async () => {
    click('Outreach & Sales');
    select('Reply classification', 'Unsubscribe');
    expect(get('[aria-label="Suppression list"]').textContent).toContain('reply@example.com');
    await showsBlock('recipient_suppressed');
    click('Remove suppression for reply@example.com');
    await showsBlock('lead_opted_out');
    expect(get('[aria-label="blockReasons"]').textContent).not.toContain('recipient_suppressed');
    click('Audit Log');
    expect(get('.activity-list').textContent).toContain('Unsubscribe and recorded suppression');
  });

  it('creates follow-up tasks and meetings and saves deal lifecycle and financial figures', async () => {
    click('Outreach & Sales');
    click('Follow-ups & meetings');
    submit('Create follow-up task', { title: 'Fixture check-in', dueDate: '2026-11-30' });
    submit('Create preview meeting', { title: 'Fixture handoff', scheduledAt: '2026-11-30T10:00' });
    expect(get('[aria-label="Preview follow-up tasks"]').textContent).toContain('Fixture check-in');
    expect(get('[aria-label="Preview meetings"]').textContent).toContain('Fixture handoff');

    click('Deals');
    submit('Update preview deal', {
      proposalStatus: 'accepted', negotiationStatus: 'agreed', outcome: 'won',
      collectedRevenue: '250', deliveryExpenses: '100',
    });
    expect(get('[aria-label="Preview deal"] .setting-list').textContent).toMatch(/won/i);
    expect(get('[aria-label="Preview deal"] .setting-list').textContent).toContain('150');
    click('Audit Log');
    const audit = get('.activity-list').textContent;
    expect(audit).toContain('Created follow-up task');
    expect(audit).toContain('Created preview meeting');
    expect(audit).toContain('Updated preview deal pipeline and financials');
  });

  it('keeps Viewer mutations disabled across replies, suppression, tasks, meetings, and deals', async () => {
    click('Outreach & Sales');
    submit('Add suppression', { emailOrDomain: 'blocked.example.com', reason: 'Fixture policy' });
    select('Preview role', 'Viewer');
    await showsBlock('legal_eligibility_unknown');
    expect(get('select[aria-label="Reply classification"]').matches(':disabled')).toBe(true);
    expect(button('Add suppression').disabled).toBe(true);
    expect(button('Remove suppression for blocked.example.com').disabled).toBe(true);
    select('Reply classification', 'Unsubscribe');
    expect(get('[aria-label="Suppression list"]').textContent).not.toContain('reply@example.com');
    click('Follow-ups & meetings');
    expect(button('Create task').disabled).toBe(true);
    expect(button('Create meeting').disabled).toBe(true);
    click('Deals');
    expect(button('Save deal').disabled).toBe(true);
    submit('Update preview deal', { outcome: 'won', collectedRevenue: '500' });
    expect(get('[aria-label="Preview deal"] .setting-list').textContent).toMatch(/open/i);
  });
});
