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

function button(name: string): HTMLButtonElement {
  const result = Array.from(container.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === name || element.getAttribute('aria-label') === name,
  );
  if (!result) throw new Error(`Missing button: ${name}`);
  return result;
}

function click(name: string) {
  act(() => button(name).click());
}

function select(label: string, value: string) {
  act(() => {
    const input = get<HTMLSelectElement>(`select[aria-label="${label}"]`);
    input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function submit(formLabel: string, value: string) {
  const form = get<HTMLFormElement>(`form[aria-label="${formLabel}"]`);
  const input = form.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (!input) throw new Error(`Missing form input: ${formLabel}`);
  input.value = value;
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
}

function edit(selector: string, value: string) {
  const element = get<HTMLInputElement | HTMLTextAreaElement>(selector);
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
  if (!setter) throw new Error(`Missing value setter: ${selector}`);
  act(() => {
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function approvePreviewEmail() {
  click('Approve lead');
  click('Create preview draft');
  edit('.crm-draft input[name="subject"]', 'Fixture subject');
  edit('#crm-draft-body', 'Fixture draft body');
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(button('Approve email content').disabled).toBe(false);
  });
  click('Approve email content');
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<App />));
  click('CRM & Approvals');
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
});

describe('CRM & Approvals preview', () => {
  it('opens CRM, labels fixtures, and preserves Contact Pending when filtering and editing', () => {
    expect(get('h1').textContent).toBe('CRM & Approvals');
    expect(button('CRM & Approvals').getAttribute('aria-current')).toBe('page');
    expect(get('.crm-preview-note').textContent).toContain('Synthetic preview data');
    expect(get<HTMLSelectElement>('select[aria-label="Filter by stage"]').options).toHaveLength(20);
    expect(get<HTMLSelectElement>('select[aria-label="Pipeline stage"]').options).toHaveLength(19);

    select('Filter by stage', 'Contact Pending');
    expect(container.querySelectorAll('[aria-label="Lead pipeline"] .company-record')).toHaveLength(1);
    expect(get('[aria-label="Selected lead"]').textContent).toContain('Contact Pending');
    select('Filter by stage', '');
    select('Pipeline stage', 'Researched');
    expect(get<HTMLSelectElement>('select[aria-label="Pipeline stage"]').value).toBe('Researched');
    expect(get('[aria-label="Lead activity"]').textContent).toContain('to Researched');
  });

  it('adds notes and custom tags and records lead activity', () => {
    submit('Add lead note', 'Reviewed the fixture workflow.');
    submit('Add lead tag', 'Integration');
    expect(get('[aria-label="Lead notes"]').textContent).toContain('Reviewed the fixture workflow.');
    expect(get('.crm-tags').textContent).toContain('Integration');
    expect(get('[aria-label="Lead activity"]').textContent).toContain('Added tag “Integration”');
    click('Remove tag Integration');
    expect(get('[aria-label="Lead tags"]').textContent).toContain('No tags yet.');
  });

  it('uses the eligible best match for smart assignment and records it in the Audit Log', () => {
    click('Smart assign');
    expect(get('.crm-assignment').textContent).toContain('Preview Analyst');
    expect(get('[aria-label="Lead activity"]').textContent).toContain('to Preview Analyst');
    click('Audit Log');
    expect(get('.activity-list').textContent).toContain('Assigned Fixture A · Service operations to Preview Analyst');
  });

  it('requires Stage A and invalidates Stage B immediately when the approved draft changes', async () => {
    expect(button('Create preview draft').disabled).toBe(true);
    expect(get('[aria-label="Two-stage approvals"]').textContent).toContain('Waiting for Lead Approval');
    await approvePreviewEmail();
    expect(get('[aria-label="Two-stage approvals"]').textContent).toContain('Email content approved');
    select('Pipeline stage', 'Email Approved');
    edit('#crm-draft-body', 'Edited fixture draft body');
    expect(get('.crm-reapproval').textContent).toContain('Re-approval required');
    expect(get<HTMLSelectElement>('select[aria-label="Pipeline stage"]').value).toBe('Outreach Drafted');
    edit('#crm-draft-body', 'Fixture draft body');
    expect(get('.crm-reapproval').textContent).toContain('Re-approval required');
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(button('Approve email content').disabled).toBe(false);
    });
    click('Approve email content');
    expect(container.querySelector('.crm-reapproval')).toBeNull();
  });

  it.each(['Archived', 'Do Not Contact'])('blocks both approval stages for %s leads', (stage) => {
    select('Pipeline stage', stage);
    expect(button('Approve lead').disabled).toBe(true);
    expect(button('Create preview draft').disabled).toBe(true);
    expect(get('[aria-label="Two-stage approvals"]').textContent).toContain('ineligible');
  });

  it('keeps Viewer CRM mutations disabled while allowing browsing', () => {
    submit('Add lead tag', 'Existing');
    click('Approve lead');
    click('Create preview draft');
    select('Preview role', 'Viewer');
    expect(get<HTMLSelectElement>('select[aria-label="Pipeline stage"]').disabled).toBe(true);
    expect(get('.crm-draft input[name="subject"]').matches(':disabled')).toBe(true);
    for (const name of ['Smart assign', 'Approve lead', 'Approve email content', 'Add note', 'Add tag', 'Remove tag Existing']) {
      expect(button(name).disabled).toBe(true);
    }
    submit('Add lead note', 'Blocked note');
    expect(get('[aria-label="Lead notes"]').textContent).not.toContain('Blocked note');
    select('Filter by stage', 'Contact Pending');
    expect(get('[aria-label="Selected lead"]').textContent).toContain('Contact Pending');
    expect(button('Create preview draft').disabled).toBe(true);
  });
});
