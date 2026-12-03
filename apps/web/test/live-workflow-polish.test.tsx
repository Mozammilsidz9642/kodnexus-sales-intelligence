import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LiveWorkspaceView } from '../src/components/LiveWorkspaceView.js';
import type { WorkspaceSession } from '../src/components/AuthWorkspaceGate.js';
import type { View } from '../src/WorkspaceShell.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const founder: WorkspaceSession = {
  workspaceId: 'workspace-fixture', actorId: 'actor-fixture', actorRole: 'Founder', accessToken: 'token-fixture',
};
const lead = { id: 'lead', company_name: 'Fixture Company', pipeline_stage: 'Qualified' };
const draft = { id: 'draft', lead_id: lead.id, contact_id: 'contact', sender_email: 'writer@example.test',
  recipient_email: 'review@example.test', subject: 'A short hello', body: 'Hi,\n\nBest,\nKodnexus', status: 'draft', content_hash: 'snapshot' };
const stageA = { id: 'approval', entity_id: lead.id, stage: 'lead_approval', decision: 'approved', invalidated_at: null };
const schedules = ['completed', 'idle', 'deferred', 'failed'].map((last_outcome, index) => ({
  worker_kind: ['discovery', 'research', 'draft', 'delivery'][index],
  enabled: true, interval_seconds: 300, next_run_at: '2026-12-04T00:00:00.000Z', last_outcome,
}));
const fixtures: Record<string, object> = {
  discovery: { campaigns: [{ id: 'campaign', status: 'Active' }], leads: [lead] },
  research: { research: [{ id: 'finding-1', lead_id: lead.id }, { id: 'finding-2', lead_id: lead.id }] },
  outreach: { leads: [lead], drafts: [draft, { id: 'sent', status: 'sent' }], replies: [{ id: 'reply' }], approvals: [stageA],
    contacts: [{ id: 'contact', lead_id: lead.id, email: draft.recipient_email, source_ref: 'fixture' }],
    recipientReviews: [{ contact_id: 'contact', email: draft.recipient_email, source_ref: 'fixture', basis: 'consent' }],
    compliance: [{ id: draft.id, block_reason: null, suppressed: false }] },
  crm: { leads: [lead], drafts: [draft], approvals: [stageA] },
  foundation: { members: [{ id: 'member', email: 'user@example.test', fullName: 'Test Teammate', role: 'Researcher', status: 'active' }] },
  'worker-schedules': { schedules },
};

const request = vi.fn();
const confirm = vi.fn();
const navigate = vi.fn();
const openReview = vi.fn();
let container: HTMLDivElement;
let root: Root;

async function render(view: View, actorRole = founder.actorRole) {
  await act(async () => root.render(<LiveWorkspaceView key={view} view={view} session={{ ...founder, actorRole }}
    workspaceName="Workspace Fixture" onNavigate={navigate} onReview={openReview} />));
}

function button(label: string) {
  return [...container.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!;
}

beforeEach(() => {
  vi.clearAllMocks();
  request.mockImplementation(async (path: string) => Response.json({ data: fixtures[path.split('/')[3]!] ?? {} }));
  confirm.mockReturnValue(false);
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('confirm', confirm);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('shows API-derived workflow counts and worker badge tones, and opens the selected step', async () => {
  await render('Overview');
  const steps = [...container.querySelectorAll('.workflow-step')];
  expect(steps.map((step) => step.querySelector('p strong')?.textContent)).toEqual(['1', '1', '1', '1', '1 / 1']);
  expect([...container.querySelectorAll<HTMLElement>('.worker-badge')].map(({ dataset }) => dataset.tone))
    .toEqual(['success', 'neutral', 'warning', 'danger']);
  steps[2]!.querySelector('button')!.click();
  expect(navigate).toHaveBeenCalledWith('Research');
});

it('opens the filtered review queue from the Action Center', async () => {
  await render('Overview');
  expect(container.textContent).toContain('Local scheduler Offline');
  act(() => button('Drafts Awaiting Stage B').click());
  expect(openReview).toHaveBeenCalledWith('Drafts Awaiting Stage B');
});

it('submits Stage B with the reviewed hash and hides the editor for Viewers', async () => {
  confirm.mockReturnValue(true);
  request.mockImplementation(async (path: string) => {
    if (path.endsWith('/workflow-review')) return Response.json({ data: [{ id: draft.id, ok: true }] });
    return Response.json({ data: fixtures[path.split('/')[3]!] ?? {} });
  });
  await render('Email Review');
  expect(container.textContent).toContain(draft.recipient_email);
  await act(async () => button('Approve Stage B & Queue').click());
  expect(request).toHaveBeenCalledWith('/api/v1/crm/workflow-review', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ action: 'approve_and_queue', items: [{ id: draft.id, snapshotHash: draft.content_hash }] }),
  }));
  await render('Email Review', 'Viewer');
  expect(button('Approve Stage B & Queue')).toBeUndefined();
  expect(container.querySelector('textarea[name="body"]')).toBeNull();
});

it('explains restricted live controls for a Researcher', async () => {
  await render('Overview', 'Researcher');
  expect(button('Save schedule')).toBeUndefined();
  expect(container.textContent).toContain('Only Founders and Admins can change worker schedules');
  await render('Team & Audit', 'Researcher');
  expect(button('Invite member').matches(':disabled')).toBe(true);
  expect(container.querySelectorAll('.role-guide dt')).toHaveLength(5);
  await render('CRM', 'Researcher');
  expect(button('Approve Stage B').disabled).toBe(true);
  expect(container.textContent).toContain('Only Founders and Admins can grant Stage A or Stage B approval');
  await render('Outreach & Sales', 'Researcher');
  const suppression = container.querySelector('[aria-label="Suppression entries"]');
  expect(suppression?.textContent).toContain('Only Founders, Admins, and Business Developers');
  expect(suppression?.querySelector('form')).toBeNull();
});

it('requires confirmation before changing schedule state, deactivating a member, or approving an exact draft', async () => {
  await render('Overview');
  const schedule = container.querySelector('form')!;
  schedule.querySelector<HTMLInputElement>('[name="enabled"]')!.checked = false;
  act(() => { schedule.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Pause'));
  expect(request).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'PATCH' }));

  await render('Team & Audit');
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Deactivate Test Teammate"]')!.click());
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Deactivate Test Teammate'));
  expect(request).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'PATCH' }));

  await render('CRM');
  act(() => button('Approve Stage B').click());
  expect(request).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'POST' }));
  confirm.mockReturnValue(true);
  await act(async () => button('Approve Stage B').click());
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('review@example.test'));
  expect(request).toHaveBeenCalledWith('/api/v1/crm/approvals', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ stage: 'email_approval', leadId: lead.id, draftId: draft.id, snapshotHash: draft.content_hash }),
  }));
});

it('uses a full-width email editor and requires saving changes before Stage B review', async () => {
  await render('Outreach & Sales');
  const section = container.querySelector('[aria-label="Email drafts and queue"]')!;
  const select = section.querySelector<HTMLSelectElement>('.live-pipeline-picker select')!;
  act(() => {
    select.value = draft.id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const editor = section.querySelector('.email-draft-editor')!;
  const body = editor.querySelector<HTMLTextAreaElement>('textarea[name="body"]')!;
  expect(editor.querySelector<HTMLInputElement>('input[name="subject"]')?.value).toBe(draft.subject);
  expect(body.value).toBe(draft.body);
  expect(body.rows).toBe(10);
  expect(button('Approve Stage B').disabled).toBe(false);

  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(body, 'Updated approved-content candidate');
    body.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(button('Approve Stage B').disabled).toBe(true);
  expect(section.textContent).toContain('Save your draft changes before approving');
  await act(async () => { editor.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(request).toHaveBeenCalledWith('/api/v1/outreach/drafts/draft', expect.objectContaining({
    method: 'PATCH', body: expect.stringContaining('Updated approved-content candidate'),
  }));
});
