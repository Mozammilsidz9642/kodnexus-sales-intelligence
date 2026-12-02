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
const draft = { id: 'draft', lead_id: lead.id, recipient_email: 'review@example.test', status: 'draft', content_hash: 'snapshot' };
const schedules = ['completed', 'idle', 'deferred', 'failed'].map((last_outcome, index) => ({
  worker_kind: ['discovery', 'research', 'draft', 'delivery'][index],
  enabled: true, interval_seconds: 300, next_run_at: '2026-12-04T00:00:00.000Z', last_outcome,
}));
const fixtures: Record<string, object> = {
  discovery: { campaigns: [{ id: 'campaign', status: 'Active' }], leads: [lead] },
  research: { research: [{ id: 'finding-1', lead_id: lead.id }, { id: 'finding-2', lead_id: lead.id }] },
  outreach: { leads: [lead], drafts: [draft, { id: 'sent', status: 'sent' }], replies: [{ id: 'reply' }] },
  crm: { leads: [lead], drafts: [draft], approvals: [{
    id: 'approval', entity_id: lead.id, stage: 'lead_approval', decision: 'approved', invalidated_at: null,
  }] },
  foundation: { members: [{ id: 'member', email: 'user@example.test', fullName: 'Test Teammate', role: 'Researcher', status: 'active' }] },
  'worker-schedules': { schedules },
};

const request = vi.fn();
const confirm = vi.fn();
const navigate = vi.fn();
let container: HTMLDivElement;
let root: Root;

async function render(view: View, actorRole = founder.actorRole) {
  await act(async () => root.render(<LiveWorkspaceView key={view} view={view} session={{ ...founder, actorRole }}
    workspaceName="Workspace Fixture" onNavigate={navigate} />));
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
