import { DISCOVERY_COUNTRIES } from '@kodnexus/shared';
import { useState } from 'react';

export function CountryPicker({
  countries,
  excludeIndia,
  onCountriesChange,
}: {
  countries: string[];
  excludeIndia: boolean;
  onCountriesChange: (countries: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const selected = new Set(countries);
  const visible = DISCOVERY_COUNTRIES.filter((country) =>
    country.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const count = countries.length - (excludeIndia && selected.has('India') ? 1 : 0);

  return (
    <div className="company-wide discovery-country-picker">
      <label>
        Search countries
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="discovery-country-tools">
        <span>{count} selected</span>
        <button
          type="button"
          className="button button-quiet"
          onClick={() => onCountriesChange(DISCOVERY_COUNTRIES.filter((country) => !excludeIndia || country !== 'India'))}
        >
          Select worldwide
        </button>
        <button type="button" className="button button-quiet" onClick={() => onCountriesChange([])}>
          Clear
        </button>
      </div>
      <div className="discovery-country-options" role="group" aria-label="Countries">
        {visible.length === 0 && <p>No countries match your search.</p>}
        {visible.map((country) => {
          const blocked = excludeIndia && country === 'India';
          return (
            <label className="company-check" key={country}>
              <input
                type="checkbox"
                checked={!blocked && selected.has(country)}
                disabled={blocked}
                onChange={(event) =>
                  onCountriesChange(event.target.checked
                    ? [...selected, country]
                    : countries.filter((value) => value !== country))
                }
              />
              {country}
            </label>
          );
        })}
      </div>
    </div>
  );
}
