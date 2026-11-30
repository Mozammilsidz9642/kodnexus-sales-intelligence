import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LiveResearch } from '../src/components/pipeline/LivePipelineViews.js';

it('shows persisted AI research and queues a refresh for the selected lead', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const data = { leads: [{ id: 'lead', company_name: 'Fixture Ltd', country: 'United Kingdom' }], research: [
    { id: 'research', lead_id: 'lead', summary: 'Registry context', opportunity_score: 70, confidence_score: 50,
      provider: 'gemini', model: 'fixture-model', pain_points: ['Manual reporting'], recommended_angle: 'Explore reporting',
      raw_evidence_json: { coverage: 'registry_only', citedIds: ['registry-1'],
        sources: [{ id: 'registry-1', url: 'https://registry.fixture.test', excerpt: 'Registration context' }] } },
  ] };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data }))
    .mockResolvedValueOnce(Response.json({ data: { id: 'job', status: 'queued' } }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ data: { ...data, jobs: [{ id: 'job', lead_id: 'lead', status: 'queued' }] } }));
  vi.stubGlobal('fetch', fetcher);
  try {
    await act(async () => root.render(<LiveResearch
      session={{ workspaceId: 'scope', actorId: 'actor', actorRole: 'Founder', accessToken: 'token' }} onAddLead={() => {}} />));
    expect(mount.textContent).toContain('Opportunity 70/100');
    expect(mount.textContent).toContain('Manual reporting');
    expect(mount.textContent).toContain('Explore reporting');
    expect(mount.textContent).toContain('fixture-model');
    expect(mount.querySelector('a')?.getAttribute('href')).toBe('https://registry.fixture.test');
    const form = mount.querySelector<HTMLFormElement>('[aria-label="AI research"] form')!;
    form.querySelector<HTMLSelectElement>('[name="leadId"]')!.value = 'lead';
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(fetcher).toHaveBeenCalledWith('/api/v1/research/jobs', expect.objectContaining({ method: 'POST', body: '{"leadId":"lead"}' }));
    expect(mount.textContent).toContain('Fixture Ltd · queued');
  } finally {
    act(() => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});
