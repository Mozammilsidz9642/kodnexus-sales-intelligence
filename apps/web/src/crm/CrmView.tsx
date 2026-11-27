import { PIPELINE_STAGES, canWrite, pipelineStageSchema, type PipelineStage, type Role } from '@kodnexus/shared';
import { Columns3, UserRoundCheck } from 'lucide-react';
import { useState } from 'react';
import { FieldSelect } from '../company/CompanyFields.js';
import { ApprovalPanel } from './ApprovalPanel.js';
import { LeadActivity, LeadCollaboration } from './LeadCollaboration.js';
import { canSetStage, type CrmChange, type CrmPreview } from './model.js';

export function CrmView({
  crm,
  role,
  onChange,
}: {
  crm: CrmPreview;
  role: Role;
  onChange: (change: CrmChange) => void;
}) {
  const [filter, setFilter] = useState<PipelineStage | ''>('');
  const [selectedId, setSelectedId] = useState(crm.leads[0]?.id);
  const visible = filter ? crm.leads.filter(({ stage }) => stage === filter) : crm.leads;
  const lead = visible.find(({ id }) => id === selectedId) ?? visible[0];
  const editable = canWrite(role);
  const assignee = crm.members.find(({ id }) => id === lead?.assigneeId);

  return (
    <>
      <div className="page-heading">
        <h1>CRM &amp; Approvals</h1>
        <p>Manage lead stages, collaboration, and two-stage approval.</p>
      </div>
      <p className="crm-preview-note">Synthetic preview data. Changes stay in this browser session.</p>
      {!editable && <p className="access-notice company-access">Read-only for your selected role.</p>}
      <div className="crm-layout">
        <section className="panel" aria-label="Lead pipeline">
          <div className="panel-heading"><h2><Columns3 size={18} aria-hidden="true" /> Lead pipeline</h2></div>
          <label className="crm-filter">
            Filter by stage
            <FieldSelect
              aria-label="Filter by stage"
              value={filter}
              onChange={(event) => {
                const stage = pipelineStageSchema.safeParse(event.target.value);
                setFilter(stage.success ? stage.data : '');
              }}
            >
              <option value="">All stages</option>
              {PIPELINE_STAGES.map((stage) => <option key={stage}>{stage}</option>)}
            </FieldSelect>
          </label>
          {visible.length ? (
            <ul className="company-records">
              {visible.map((item) => (
                <li key={item.id}>
                  <button
                    className="company-record"
                    type="button"
                    aria-current={item.id === lead?.id ? 'true' : undefined}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <strong>{item.name}</strong>
                    <span>{item.stage}{!item.confirmedEmail && item.stage !== 'Contact Pending' ? ' · Contact Pending' : ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="panel-message">No preview leads at this stage.</p>}
        </section>
        {lead && (
          <div className="crm-lead-detail" key={`${lead.id}:${role}`}>
            <section className="panel" aria-label="Selected lead">
              <div className="panel-heading">
                <div>
                  <h2>{lead.name}</h2>
                  <p>{lead.confirmedEmail ? 'Fixture contact confirmed' : 'Contact Pending'}</p>
                </div>
              </div>
              <div className="crm-lead-controls">
                <label>
                  Pipeline stage
                  <FieldSelect
                    aria-label="Pipeline stage"
                    value={lead.stage}
                    disabled={!editable}
                    onChange={(event) => {
                      const stage = pipelineStageSchema.safeParse(event.target.value);
                      if (editable && stage.success) onChange({ type: 'stage', leadId: lead.id, stage: stage.data });
                    }}
                  >
                    {PIPELINE_STAGES.map((stage) => <option key={stage} disabled={!canSetStage(lead, stage)}>{stage}</option>)}
                  </FieldSelect>
                </label>
                <div className="crm-assignment">
                  <div><strong>Assignee</strong><p>{assignee?.name ?? 'Unassigned'}</p></div>
                  <button
                    type="button"
                    className="button button-quiet"
                    disabled={!editable}
                    onClick={() => onChange({ type: 'assign', leadId: lead.id })}
                  >
                    <UserRoundCheck size={16} aria-hidden="true" /> Smart assign
                  </button>
                </div>
              </div>
            </section>
            <ApprovalPanel lead={lead} role={role} editable={editable} onChange={onChange} />
            <LeadCollaboration
              lead={lead}
              editable={editable}
              onNote={(body) => onChange({ type: 'note', leadId: lead.id, body })}
              onAddTag={(label) => onChange({ type: 'addTag', leadId: lead.id, label })}
              onRemoveTag={(label) => onChange({ type: 'removeTag', leadId: lead.id, label })}
            />
            <LeadActivity events={lead.activity} />
          </div>
        )}
      </div>
    </>
  );
}
