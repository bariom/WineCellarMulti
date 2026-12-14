import { useId, useState } from "react";
import type { Locale } from "../types";
import { SENSORY_LEVELS, SENSORY_TRAITS, sensoryLevelLabel, type SensoryFilter } from "../domain/sensoryFilter";
import "./CellarFilterControls.css";

type GrapeOption = { name: string; count: number };

/** Grapes as a typeahead: suggestions with how many wines carry them, the most present as quick chips. */
export function GrapeFilterPicker({ options, selected, onChange, locale }: {
  options: GrapeOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  locale: Locale;
}) {
  const it = locale === "it";
  const listId = useId();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const available = options.filter((option) => !selected.includes(option.name));
  const suggestions = needle ? available.filter((option) => option.name.toLocaleLowerCase().includes(needle)).slice(0, 8) : [];
  const popular = [...available].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 6);
  const add = (name: string) => {
    onChange([...selected, name]);
    setQuery("");
  };
  if (!options.length) return <span className="empty-state">{it ? "Nessuna uva registrata" : "No grapes recorded"}</span>;
  return (
    <div className="grape-filter-picker">
      {selected.length ? (
        <div className="grape-filter-selected">
          {selected.map((name) => (
            <button type="button" key={name} className="grape-filter-chip is-selected" onClick={() => onChange(selected.filter((item) => item !== name))} aria-label={it ? `Togli ${name}` : `Remove ${name}`}>
              {name}<i aria-hidden="true">×</i>
            </button>
          ))}
        </div>
      ) : null}
      <div className="grape-filter-search">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && suggestions.length) {
              event.preventDefault();
              add(suggestions[0].name);
            }
          }}
          placeholder={it ? "Cerca un'uva…" : "Search a grape…"}
          aria-label={it ? "Cerca un'uva" : "Search a grape"}
          aria-controls={listId}
          aria-expanded={suggestions.length > 0}
          role="combobox"
          autoComplete="off"
        />
        {suggestions.length ? (
          <ul className="grape-filter-suggestions" id={listId} role="listbox">
            {suggestions.map((option) => (
              <li key={option.name} role="option" aria-selected="false">
                <button type="button" onClick={() => add(option.name)}>
                  <span>{option.name}</span><small>{option.count} {option.count === 1 ? (it ? "vino" : "wine") : (it ? "vini" : "wines")}</small>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {!needle && popular.length ? (
        <div className="grape-filter-popular">
          <small>{it ? "Le più presenti in cantina · tocca per aggiungere" : "Most present in the cellar · tap to add"}</small>
          <div>
            {popular.map((option) => (
              <button type="button" key={option.name} className="grape-filter-chip" onClick={() => add(option.name)}>{option.name}</button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Low / medium / high for each sensory trait; tapping the chosen level again clears it. */
export function SensoryLevelFilter({ value, onChange, locale }: {
  value: SensoryFilter;
  onChange: (next: SensoryFilter) => void;
  locale: Locale;
}) {
  const it = locale === "it";
  return (
    <div className="sensory-level-filter">
      <p>{it ? "Basso fino a 3,5 · medio 3,5–6,5 · alto da 6,5 su 10. Tocca di nuovo per togliere." : "Low up to 3.5 · medium 3.5–6.5 · high from 6.5 out of 10. Tap again to clear."}</p>
      {SENSORY_TRAITS.map(([trait, italian, english]) => (
        <div className="sensory-level-row" key={trait} role="group" aria-label={it ? italian : english}>
          <span>{it ? italian : english}</span>
          <div className="sensory-level-seg">
            {SENSORY_LEVELS.map((level) => {
              const on = value[trait] === level;
              return (
                <button
                  type="button"
                  key={level}
                  className={on ? "is-on" : undefined}
                  aria-pressed={on}
                  onClick={() => {
                    const next = { ...value };
                    if (on) delete next[trait];
                    else next[trait] = level;
                    onChange(next);
                  }}
                >
                  {sensoryLevelLabel(level, locale)}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
