import { useState, type FormEvent, type ReactNode } from 'react';

export type PipelineRow = Record<string, unknown> & { id: string };
export type Option = { value: string; label: string };
export type Field = {
  name: string; label: string; type?: 'text' | 'textarea' | 'email' | 'url' | 'number' | 'date' | 'datetime-local' | 'checkbox' | 'list' | 'json';
  required?: boolean; options?: readonly Option[]; initial?: string | boolean | number; locked?: boolean; column?: string;
  wide?: boolean; hint?: string; rows?: number;
};
export type Rows = Record<string, PipelineRow[]>;
export type Save = (method: string, path: string, body?: unknown) => Promise<boolean>;

export const choices = (values: readonly string[]): Option[] => values.map((value) => ({ value, label: value }));
export const rowsFor = (data: Rows, key: string) => data[key] ?? [];
export const labelFor = (row: PipelineRow, key: string) => String(row[key] ?? row.id);
export const rowChoices = (rows: PipelineRow[], key: string) => rows.map((row) => ({ value: row.id, label: labelFor(row, key) }));

function initialValue(field: Field, row?: PipelineRow) {
  const column = field.column ?? field.name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  const value = row?.[column] ?? field.initial;
  if (field.type === 'json') return JSON.stringify(value ?? [], null, 2);
  if (field.type === 'list' && Array.isArray(value)) return value.join(', ');
  if (field.type === 'datetime-local' && typeof value === 'string') {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 23);
  }
  return String(value ?? '');
}

export function PipelineForm({ fields, row, disabled, action, onSave, className, onEdit }: {
  fields: Field[]; row?: PipelineRow; disabled?: boolean; action: string;
  onSave: (values: Record<string, unknown>) => Promise<boolean>;
  className?: string;
  onEdit?: () => void;
}) {
  const [error, setError] = useState('');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const payload: Record<string, unknown> = {};
    setError('');
    for (const field of fields) {
      const raw = String(values.get(field.name) ?? '');
      try {
        switch (field.type) {
          case 'checkbox': payload[field.name] = values.has(field.name); break;
          case 'number': payload[field.name] = raw ? Number(raw) : null; break;
          case 'list': payload[field.name] = raw.split(',').map((piece) => piece.trim()).filter(Boolean); break;
          case 'json': payload[field.name] = JSON.parse(raw || '[]') as unknown; break;
          case 'datetime-local': payload[field.name] = raw ? new Date(raw).toISOString() : null; break;
          default: payload[field.name] = raw || null;
        }
      } catch {
        setError(`Check the value for ${field.label}.`);
        return;
      }
    }
    if (await onSave(payload) && !row) form.reset();
  }

  return <form onSubmit={save} onChange={onEdit} className={className}>
    <fieldset className="company-fields" disabled={disabled}>
      {fields.map((field) => {
        const common = { name: field.name, required: field.required, defaultValue: initialValue(field, row) };
        const locked = field.locked && Boolean(row);
        return <label className={field.wide || field.type === 'textarea' || field.type === 'json' ? 'company-wide' : undefined} key={field.name}>
          {field.label}
          {field.options ? <select {...common}>{!locked && <option value="">Select {field.label.toLowerCase()}</option>}
            {locked && common.defaultValue && !field.options.some((option) => option.value === common.defaultValue) && (
              <option value={common.defaultValue}>Current linked record</option>
            )}
            {field.options.filter((option) => !locked || option.value === common.defaultValue).map((option) =>
              <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            : field.type === 'checkbox' ? <input type="checkbox" name={field.name} defaultChecked={common.defaultValue === 'true'} />
            : field.type === 'textarea' || field.type === 'json' ? <textarea {...common} rows={field.rows ?? (field.type === 'json' ? 4 : 3)} />
            : <input {...common} type={field.type === 'list' ? 'text' : (field.type ?? 'text')} readOnly={locked}
              step={field.type === 'number' ? 'any' : field.type === 'datetime-local' ? '.001' : undefined} />}
          {field.hint && <small className="field-hint">{field.hint}</small>}
        </label>;
      })}
      <div className="company-wide">
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="button button-primary">{action}</button>
      </div>
    </fieldset>
  </form>;
}

export function PipelineCollection({ title, records, recordLabel, fields, write, path, save, children, allowEdit = true, canEditRecord, restriction, editorClassName, editAction }: {
  title: string; records: PipelineRow[]; recordLabel: (row: PipelineRow) => string;
  fields: Field[]; write: boolean; path: string; save: Save; children?: (row: PipelineRow, hasUnsavedEdits: boolean) => ReactNode;
  allowEdit?: boolean; canEditRecord?: (row: PipelineRow) => boolean; restriction?: string;
  editorClassName?: string; editAction?: string;
}) {
  const [selected, setSelected] = useState('');
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false);
  const row = records.find((record) => record.id === selected);

  return <section className="panel live-pipeline-panel" aria-label={title}>
    <div className="panel-heading"><h2>{title}</h2></div>
    {restriction && <p className="access-notice">{restriction}</p>}
    {records.length > 0 ? <label className="live-pipeline-picker">Saved {title.toLowerCase()}
      <select value={row?.id ?? ''} onChange={(event) => {
        setSelected(event.target.value);
        setHasUnsavedEdits(false);
      }}>
        <option value="">{write ? 'Create new' : 'Select a record'}</option>
        {records.map((record) => <option key={record.id} value={record.id}>{recordLabel(record)}</option>)}
      </select>
    </label> : <p className="panel-message">No {title.toLowerCase()} yet.</p>}
    {row && children?.(row, hasUnsavedEdits)}
    {(write || row) && (!row || allowEdit) && <PipelineForm key={row?.id ?? 'new'} fields={fields} row={row} className={editorClassName}
      onEdit={editorClassName ? () => setHasUnsavedEdits(true) : undefined}
      disabled={!write || (row && canEditRecord ? !canEditRecord(row) : false)} action={row ? editAction ?? 'Save changes' : 'Add record'}
      onSave={async (values) => {
        const saved = await save(row ? 'PATCH' : 'POST', row ? `${path}/${row.id}` : path, values);
        if (saved) setHasUnsavedEdits(false);
        return saved;
      }} />}
  </section>;
}
