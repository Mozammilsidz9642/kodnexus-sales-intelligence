import { Clock3, ListChecks, Play } from 'lucide-react';
import {
  canApplyPreviewCommand,
  previewCommands,
  type PreviewCommand,
  type PreviewJob,
} from './preview.js';

const commands = ['pause', 'resume', 'cancel', 'retry'] as const;

export function DiscoveryJobPanel({
  job,
  readOnly,
  canStart,
  onStart,
  onCommand,
}: {
  job: PreviewJob | undefined;
  readOnly: boolean;
  canStart: boolean;
  onStart: () => void;
  onCommand: (command: PreviewCommand) => void;
}) {
  return (
    <>
      <section className="panel" aria-label="Discovery job controls">
        <div className="panel-heading">
          <div className="company-panel-title">
            <span className="stat-icon"><Clock3 size={19} aria-hidden="true" /></span>
            <div><h2>Discovery job</h2><p>{job ? job.run.discoveryMode + ' preview' : 'Local preview'}</p></div>
          </div>
          <span className="company-chip discovery-job-status" role="status">{job?.status ?? 'Not started'}</span>
        </div>
        <div className="discovery-job-actions">
          <button type="button" className="button button-primary" disabled={!canStart} onClick={onStart}>
            <Play size={15} aria-hidden="true" /> Start
          </button>
          {commands.map((command) => (
            <button
              key={command}
              type="button"
              className="button button-quiet"
              disabled={readOnly || !canApplyPreviewCommand(job, command)}
              onClick={() => onCommand(command)}
            >
              {previewCommands[command].label}
            </button>
          ))}
          {!readOnly && canApplyPreviewCommand(job, 'fail') && (
            <button type="button" className="button button-quiet" onClick={() => onCommand('fail')}>
              {previewCommands.fail.label}
            </button>
          )}
        </div>
        <p className="panel-message discovery-job-note">Preview runs stay local and do not retrieve company records.</p>
      </section>
      <section className="panel" aria-label="Discovery activity">
        <div className="panel-heading"><h2>Job activity</h2></div>
        {job ? (
          <ul className="activity-list">
            {job.activity.map((event, index) => (
              <li key={job.activity.length - index}>
                <span className="activity-icon"><ListChecks size={17} aria-hidden="true" /></span>
                <strong>{event}</strong>
              </li>
            ))}
          </ul>
        ) : <p className="panel-message">No jobs for the selected campaign.</p>}
      </section>
      <p className="discovery-contact-note">
        <strong>Contact Pending</strong> keeps companies without a known email in the pipeline.
      </p>
    </>
  );
}
