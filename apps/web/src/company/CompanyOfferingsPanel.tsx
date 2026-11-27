import { useState, type FormEvent } from 'react';
import { Catalog, fieldList, fieldText } from './CompanyFields.js';
import type { CompanyChange, Offering } from './model.js';

export function CompanyOfferingsPanel({
  offerings,
  editable,
  onChange,
}: {
  offerings: Offering[];
  editable: boolean;
  onChange: (change: CompanyChange) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = offerings.find(({ id }) => id === selectedId);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable) return;
    const form = new FormData(event.currentTarget);
    const id = selected?.id ?? crypto.randomUUID();
    onChange({
      type: 'saveOffering',
      id,
      fields: {
        name: fieldText(form, 'name'),
        category: fieldText(form, 'category'),
        description: fieldText(form, 'description'),
        targetIndustries: fieldList(form, 'targetIndustries'),
        isActive: selected?.isActive ?? true,
      },
    });
    setSelectedId(id);
  }

  return (
    <div className="company-manager">
      <Catalog
        title="Offerings"
        itemLabel="offering"
        items={offerings}
        selectedId={selected?.id}
        onSelect={setSelectedId}
        editable={editable}
        caption={({ category, isActive }) => `${category} · ${isActive ? 'Active' : 'Inactive'}`}
        actions={({ id, isActive, name }) => (
          <button
            type="button"
            className="button button-quiet"
            aria-label={`${isActive ? 'Deactivate' : 'Activate'} ${name}`}
            disabled={!editable}
            onClick={() => onChange({ type: 'toggleOffering', id })}
          >
            {isActive ? 'Deactivate' : 'Activate'}
          </button>
        )}
      />
      <section className="panel company-editor">
        <div className="panel-heading"><h2>{selected ? 'Edit offering' : 'Add offering'}</h2></div>
        <form key={selected?.id ?? 'new'} aria-label="Offering editor" onSubmit={save}>
          <fieldset className="company-fields" disabled={!editable}>
            <label>Name<input name="name" defaultValue={selected?.name} required /></label>
            <label>Category<input name="category" defaultValue={selected?.category} required /></label>
            <div className="company-field company-wide">
              <label htmlFor="offering-description">Description</label>
              <textarea id="offering-description" name="description" rows={3} defaultValue={selected?.description} required />
            </div>
            <label className="company-wide">
              Target industries<input name="targetIndustries" defaultValue={selected?.targetIndustries.join(', ')} placeholder="Manufacturing, Logistics" />
            </label>
            <div className="company-form-actions company-wide">
              <button type="submit" className="button button-primary" disabled={!editable}>Save offering</button>
            </div>
          </fieldset>
        </form>
      </section>
    </div>
  );
}
