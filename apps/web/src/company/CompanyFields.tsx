import { ChevronDown, Plus } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

export function fieldText(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

export function fieldList(form: FormData, name: string, separator = /[,\n]/): string[] {
  return fieldText(form, name)
    .split(separator)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function fieldNumber(form: FormData, name: string): number {
  const value = fieldText(form, name);
  return value === '' ? Number.NaN : Number(value);
}

export function FieldSelect(props: ComponentProps<'select'>) {
  return (
    <span className="select-wrap">
      <select {...props} />
      <ChevronDown size={15} aria-hidden="true" />
    </span>
  );
}

export function Catalog<T extends { id: string; name: string }>({
  title,
  itemLabel,
  items,
  selectedId,
  onSelect,
  editable,
  caption,
  actions,
}: {
  title: string;
  itemLabel: string;
  items: T[];
  selectedId: string | undefined;
  onSelect: (id: string | undefined) => void;
  editable: boolean;
  caption: (item: T) => string;
  actions?: (item: T) => ReactNode;
}) {
  return (
    <section className="panel company-catalog" aria-label={title}>
      <div className="panel-heading">
        <h2>{title}</h2>
        <button
          type="button"
          className="button button-quiet"
          disabled={!editable || !selectedId}
          onClick={() => onSelect(undefined)}
        >
          <Plus size={15} aria-hidden="true" /> New {itemLabel}
        </button>
      </div>
      {items.length === 0 ? (
        <p className="panel-message">No {title.toLowerCase()} yet.</p>
      ) : (
        <ul className="company-records">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="company-record"
                aria-current={item.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(item.id)}
              >
                <strong>{item.name}</strong>
                <span>{caption(item)}</span>
              </button>
              {actions?.(item)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
