import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../src/App.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let container: HTMLDivElement;
let root: Root;

function element<T extends HTMLElement>(selector: string): T {
  const result = container.querySelector<T>(selector);
  if (!result) throw new Error(`Missing element: ${selector}`);
  return result;
}

function click(label: string) {
  act(() => element<HTMLButtonElement>(`button[aria-label="${label}"]`).click());
}

function select(label: string): HTMLSelectElement {
  return element<HTMLSelectElement>(`select[aria-label="${label}"]`);
}

function choose(label: string, value: string) {
  act(() => {
    const control = select(label);
    control.value = value;
    control.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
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
});

describe('Phase 1 workspace', () => {
  it('switches themes and reloads the saved preference', () => {
    expect(document.documentElement.dataset.theme).toBe('light');
    click('Switch to dark theme');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('kodnexus_web_theme')).toBe('dark');

    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<App />));
    expect(document.documentElement.dataset.theme).toBe('dark');

    click('Switch to light theme');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('kodnexus_web_theme')).toBe('light');
  });

  it('collapses and expands the sidebar while preserving navigation', () => {
    click('Collapse sidebar');
    expect(element('.workspace-shell').dataset.collapsed).toBe('true');
    expect(element('[aria-label="Expand sidebar"]').getAttribute('aria-expanded')).toBe('false');
    click('Team & RBAC');
    expect(element('h1').textContent).toBe('Team & RBAC');
    click('Expand sidebar');
    expect(element('.workspace-shell').dataset.collapsed).toBe('false');
  });

  it('offers all five roles and rejects Founder promotion by an Admin', () => {
    expect(Array.from(select('Preview role').options, (option) => option.value)).toEqual([
      'Founder',
      'Admin',
      'Business Developer',
      'Researcher',
      'Viewer',
    ]);
    choose('Preview role', 'Admin');
    click('Team & RBAC');
    const memberRole = select('Role for Casey Patel');
    expect(memberRole.querySelector<HTMLOptionElement>('option:first-child')?.disabled).toBe(true);

    choose('Role for Casey Patel', 'Founder');
    expect(memberRole.value).toBe('Researcher');
    expect(element('[role="alert"]').textContent).toMatch(/restricted/);
  });

  it('blocks removal, deactivation, and demotion of the last active Founder', () => {
    click('Team & RBAC');
    expect(element<HTMLButtonElement>('[aria-label="Remove Alex Morgan"]').disabled).toBe(true);
    expect(element<HTMLButtonElement>('[aria-label="Deactivate Alex Morgan"]').disabled).toBe(true);
    expect(select('Role for Alex Morgan').disabled).toBe(true);
    click('Remove Alex Morgan');
    expect(container.textContent).toContain('Last active Founder');
    expect(select('Role for Alex Morgan').value).toBe('Founder');
  });

  it('rejects duplicate member emails regardless of case', () => {
    click('Team & RBAC');
    const form = element<HTMLFormElement>('form');
    element<HTMLInputElement>('[name="fullName"]').value = 'Duplicate member';
    element<HTMLInputElement>('[name="email"]').value = 'ALEX@EXAMPLE.COM';
    act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(element('[role="alert"]').textContent).toMatch(/email already exists/);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(3);
  });

  it('keeps workspace settings read-only for a Viewer', () => {
    choose('Preview role', 'Viewer');
    click('Admin Panel');
    expect(element('fieldset').matches(':disabled')).toBe(true);
    expect(element('input[type="number"]').matches(':disabled')).toBe(true);
    expect(element('button[type="submit"]').matches(':disabled')).toBe(true);
    expect(container.textContent).toContain('Read-only');
  });
});
