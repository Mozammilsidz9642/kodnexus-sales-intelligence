import { canManageTeam, type WorkerKind } from '@kodnexus/shared';
import type { FormEvent } from 'react';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';
import { useLiveData } from './live-workspace-data.js';

type Schedule = {
  worker_kind: WorkerKind; enabled: boolean; interval_seconds: number; next_run_at: string;
  last_started_at: string | null; last_finished_at: string | null; last_outcome: string | null;
  last_failure_at: string | null; last_failure_code: string | null; lease_until: string | null; consecutive_failures: number;
};
const titles: Record<WorkerKind, string> = {
  discovery: 'Lead discovery', research: 'AI research', draft: 'Email drafting', delivery: 'Delivery recovery',
};
const failures: Record<string, string> = {
  worker_failed: 'Worker failed', configuration_missing: 'Provider configuration missing',
  delivery_needs_review: 'Delivery requires review', lease_expired: 'Worker lease expired',
};
const date = (value: string | null) => value ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : '—';

export function LiveWorkerStatus({ session }: { session: WorkspaceSession }) {
  const { data, error, busy, reload, save } = useLiveData<{ schedules: Schedule[] }>(session, 'worker-schedules');
  const manager = canManageTeam(session.actorRole);
  function saveSchedule(event: FormEvent<HTMLFormElement>, worker: WorkerKind) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void save('PATCH', worker, { intervalSeconds: Math.round(Number(values.get('minutes')) * 60), enabled: values.has('enabled') });
  }
  return <>
    <p>Automatic live email sending is disabled.</p>
    <button type="button" className="button button-quiet" onClick={reload} disabled={busy}>Refresh worker status</button>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p role="status">Loading worker schedules…</p>}
    <ul className="live-pipeline-list">{data?.schedules.map((worker) => {
      const delayed = worker.last_outcome === 'running' && worker.lease_until && Date.parse(worker.lease_until) <= Date.now();
      const status = !worker.enabled ? 'Disabled' : delayed ? 'Awaiting crash recovery' : worker.last_outcome ?? 'Waiting for first run';
      return <li key={worker.worker_kind}><div>
        <strong>{titles[worker.worker_kind]}</strong>
        <p>{status} · Every {worker.interval_seconds / 60} minutes</p>
        <p>Last started {date(worker.last_started_at)} · Last finished {date(worker.last_finished_at)}</p>
        <p>Next scheduled {worker.enabled ? date(worker.next_run_at) : '—'}</p>
        {worker.last_failure_code && <p>Last failure {failures[worker.last_failure_code] ?? worker.last_failure_code} · {date(worker.last_failure_at)}</p>}
        {manager && <form key={`${worker.interval_seconds}-${worker.enabled}`} onSubmit={(event) => saveSchedule(event, worker.worker_kind)}>
          <fieldset className="company-fields" disabled={busy} aria-label={titles[worker.worker_kind] + ' schedule'}>
            <label>Interval (minutes)<input name="minutes" type="number" min={5} max={1440} step={1 / 60}
              defaultValue={worker.interval_seconds / 60} required /></label>
            <label><input name="enabled" type="checkbox" defaultChecked={worker.enabled} /> Enabled</label>
            <button className="button button-quiet" type="submit">Save schedule</button>
          </fieldset>
        </form>}
      </div></li>;
    })}</ul>
  </>;
}
