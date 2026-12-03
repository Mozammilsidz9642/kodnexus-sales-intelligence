import { useRef, useState } from 'react';
import type { WorkspaceSession } from '../AuthWorkspaceGate.js';
import { requestWorkspace } from '../live-workspace-data.js';

type ReviewAction = 'approve_lead' | 'reject_lead' | 'approve_and_queue' | 'reject_draft' | 'regenerate_draft';
type ReviewItem = { id: string; snapshotHash?: string };

export function useReviewDecision(session: WorkspaceSession, refresh: () => void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef(false);
  async function decide(action: ReviewAction, items: ReviewItem[], prompt: string) {
    if (pending.current || items.length === 0 || !window.confirm(prompt)) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const results = await requestWorkspace<{ ok: boolean; draftQueued?: boolean; detail?: { draftQueued?: boolean } }[]>(
        session, 'crm/workflow-review', { method: 'POST', body: JSON.stringify({ action, items }) },
      );
      const saved = results.filter(({ ok }) => ok).length;
      const drafts = results.filter(({ detail }) => detail?.draftQueued).length;
      const skipped = results.length - saved;
      setMessage(`${saved} of ${results.length} decisions saved.${action === 'approve_lead' ? ` ${drafts} AI drafts queued.` : ''}${
        skipped ? ' Some items changed or did not pass the current eligibility, approval, or queue checks. Review them again.' : ''}`);
      refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save review decisions.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { decide, busy, message };
}

export function EvidenceLinks({ urls }: { urls: unknown }) {
  const links = Array.isArray(urls) ? [...new Set(urls.filter((url): url is string =>
    typeof url === 'string' && /^https?:\/\//i.test(url)))] : [];
  return links.length ? <ul>{links.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{url}</a></li>)}</ul>
    : <p>No saved links.</p>;
}

export function toggleSelected(current: string[], id: string) {
  if (current.includes(id)) return current.filter((selected) => selected !== id);
  return current.length < 25 ? [...current, id] : current;
}
