import { canManageTeam, type WorkerKind } from '@kodnexus/shared';
import { useEffect, useState, type FormEvent } from 'react';
import type { WorkspaceSession } from './AuthWorkspaceGate.js';
import { useLiveData } from './live-workspace-data.js';

type Schedule = {
  worker_kind: WorkerKind; enabled: boolean; interval_seconds: number; next_run_at: string;
  last_started_at: string | null; last_finished_at: string | null; last_outcome: string | null;
  last_failure_at: string | null; last_failure_code: string | null; lease_until: string | null; consecutive_failures: number;
  scheduler_seen_at?: string | null;
};
const pollHeartbeat = () => true;
const titles: Record<WorkerKind, string> = {
  discovery: 'Lead discovery', research: 'AI research', draft: 'Email drafting', delivery: 'Delivery recovery',
};
const workerOrder: WorkerKind[] = ['discovery', 'research', 'draft', 'delivery'];
const failures: Record<string, string> = {
  worker_failed: 'Worker failed', configuration_missing: 'Provider configuration missing',
  delivery_needs_review: 'Delivery requires review', lease_expired: 'Worker lease expired',
};
const date = (value: string | null) => value ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : '—';

const outcomes: Record<string, { label: string; tone: string }> = {
  completed: { label: 'Completed', tone: 'success' },
  reconciled: { label: 'Reconciled', tone: 'success' },
  idle: { label: 'Idle', tone: 'neutral' },
  waiting: { label: 'Waiting for first run', tone: 'neutral' },
  deferred: { label: 'Deferred', tone: 'warning' },
  paused: { label: 'Paused', tone: 'warning' },
  failed: { label: 'Failed', tone: 'danger' },
  disabled: { label: 'Disabled', tone: 'neutral' },
  recovery: { label: 'Awaiting crash recovery', tone: 'warning' },
  interrupted: { label: 'Interrupted', tone: 'danger' },
  running: { label: 'Running', tone: 'neutral' },
};

export function LiveWorkerStatus({ session }: { session: WorkspaceSession }) {
  const { data, error, busy, reload, save } = useLiveData<{ schedules: Schedule[] }>(
    session, 'worker-schedules', pollHeartbeat, 30_000, Infinity,
  );
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  const manager = canManageTeam(session.actorRole);
  const schedules = data && [...data.schedules].sort((a, b) => workerOrder.indexOf(a.worker_kind) - workerOrder.indexOf(b.worker_kind));
  const lastSeen = schedules?.find((worker) => worker.worker_kind === 'discovery')?.scheduler_seen_at;
  const online = Boolean(lastSeen && Date.parse(lastSeen) > now - 90_000);
  function saveSchedule(event: FormEvent<HTMLFormElement>, worker: Schedule) {
    event.preventDefault();
    if (!manager || busy) return;
    const values = new FormData(event.currentTarget);
    const enabled = values.has('enabled');
    if (enabled !== worker.enabled && !window.confirm(
      enabled ? `Enable the ${titles[worker.worker_kind]} schedule? The scheduler can start eligible work.`
        : `Pause the ${titles[worker.worker_kind]} schedule? Future scheduled runs will stop.`,
    )) return;
    void save('PATCH', worker.worker_kind, { intervalSeconds: Math.round(Number(values.get('minutes')) * 60), enabled });
  }
  return <div className="worker-status-body">
    <div className="workflow-heading">
      <p>Automatic live email sending is disabled.</p>
      <button type="button" className="button button-quiet" onClick={reload} disabled={busy}>Refresh worker status</button>
    </div>
    {data && <p>Local scheduler <strong>{online ? 'Online' : 'Offline'}</strong> · Last seen {date(lastSeen ?? null)}.
      {' '}Queued work can resume when the scheduler is online.</p>}
    {!manager && <p className="access-notice">Only Founders and Admins can change worker schedules.</p>}
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p role="status">Loading worker schedules…</p>}
    {schedules?.length === 0 && <p className="panel-message">No worker schedules are available.</p>}
    <ul className="worker-status-grid">{schedules?.map((worker) => {
      const delayed = worker.last_outcome === 'running' && worker.lease_until && Date.parse(worker.lease_until) <= Date.now();
      const outcome = !worker.enabled ? 'disabled' : delayed ? 'recovery' : worker.last_outcome ?? 'waiting';
      const status = outcomes[outcome] ?? { label: outcome, tone: 'neutral' };
      return <li className="worker-status-card" key={worker.worker_kind}>
        <div className="worker-card-heading">
          <h3>{titles[worker.worker_kind]}</h3>
          <span className="worker-badge" data-tone={status.tone}>{status.label}</span>
        </div>
        <p className="worker-interval">Every {worker.interval_seconds / 60} minutes</p>
        <dl>
          <div><dt>Last started</dt><dd>{date(worker.last_started_at)}</dd></div>
          <div><dt>Last finished</dt><dd>{date(worker.last_finished_at)}</dd></div>
          <div><dt>Next scheduled</dt><dd>{worker.enabled ? date(worker.next_run_at) : '—'}</dd></div>
          {worker.last_failure_code && <div className="worker-failure"><dt>Last failure</dt>
            <dd>{failures[worker.last_failure_code] ?? worker.last_failure_code} · {date(worker.last_failure_at)}</dd></div>}
        </dl>
        {manager && <form key={`${worker.interval_seconds}-${worker.enabled}`} onSubmit={(event) => saveSchedule(event, worker)}>
          <fieldset className="company-fields worker-schedule-fields" disabled={busy} aria-label={titles[worker.worker_kind] + ' schedule'}>
            <label>Interval (minutes)<input name="minutes" type="number" min={5} max={1440} step={1 / 60}
              defaultValue={worker.interval_seconds / 60} required /></label>
            <label><input name="enabled" type="checkbox" defaultChecked={worker.enabled} /> Enabled</label>
            <button className="button button-quiet" type="submit">Save schedule</button>
          </fieldset>
        </form>}
      </li>;
    })}</ul>
  </div>;
}
