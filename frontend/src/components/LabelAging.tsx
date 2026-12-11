import { useEffect, useState } from "react";
import { api } from "../services/api";
import type { LabelAging, LabelAgingResult, Locale, Wine } from "../types";
import "./LabelAging.css";

export type MaturityVerdict = "" | "young" | "right" | "limit" | "past";
export type MaturityCheckValue = { verdict: MaturityVerdict; thisVintage: boolean; saveLabel: boolean };
export const emptyMaturityCheck = (): MaturityCheckValue => ({ verdict: "", thisVintage: true, saveLabel: true });

export function vintageYear(wine: Wine): number | null {
  const year = Number(String(wine.vintage || "").trim());
  return Number.isInteger(year) && year >= 1800 && year <= 2200 ? year : null;
}

/** "At its limit" ends the window the year it was drunk; "past it" the year before. */
export function maturityProposal(wine: Wine, consumedAt: string, verdict: MaturityVerdict): LabelAging | null {
  const vintage = vintageYear(wine);
  if (vintage === null || (verdict !== "limit" && verdict !== "past")) return null;
  const drunk = Number((consumedAt || new Date().toISOString()).slice(0, 4));
  const end = Math.max(1, drunk - vintage - (verdict === "past" ? 1 : 0));
  return { peak_years: Math.max(1, end - 1), end_years: end };
}

export function saveLabelAging(wineId: string, aging: LabelAging, saveLabel: boolean) {
  return api<LabelAgingResult>(`/api/v1/wines/${wineId}/label-aging`, {
    method: "PUT",
    body: JSON.stringify({ ...aging, save_label: saveLabel }),
  });
}

function agingSummary(aging: LabelAging, locale: Locale) {
  return locale === "it"
    ? `Picco entro ${aging.peak_years} ${aging.peak_years === 1 ? "anno" : "anni"} · beva entro ${aging.end_years}`
    : `Peak within ${aging.peak_years} ${aging.peak_years === 1 ? "year" : "years"} · drink within ${aging.end_years}`;
}

export function MaturityCheck({ wine, consumedAt, value, onChange, disabled, locale }: {
  wine: Wine;
  consumedAt: string;
  value: MaturityCheckValue;
  onChange: (value: MaturityCheckValue) => void;
  disabled: boolean;
  locale: Locale;
}) {
  const it = locale === "it";
  const options: Array<[MaturityVerdict, string, string]> = it
    ? [["young", "Giovane", "chiuso"], ["right", "Al punto", "perfetto"], ["limit", "Al limite", "in calo"], ["past", "Passato", "stanco"]]
    : [["young", "Young", "closed"], ["right", "Just right", "perfect"], ["limit", "At its limit", "fading"], ["past", "Past it", "tired"]];
  const proposal = maturityProposal(wine, consumedAt, value.verdict);
  const drunkYears = proposal ? (value.verdict === "past" ? proposal.end_years + 1 : proposal.end_years) : 0;
  return (
    <fieldset className="maturity-check">
      <legend>{it ? "Com'era?" : "How was it?"}</legend>
      <p>{it ? "Facoltativo: aiuta a capire quando aprire le prossime." : "Optional: helps decide when to open the next ones."}</p>
      <div className="maturity-check-options" role="radiogroup" aria-label={it ? "Com'era?" : "How was it?"}>
        {options.map(([verdict, label, hint]) => (
          <button
            key={verdict}
            type="button"
            role="radio"
            aria-checked={value.verdict === verdict}
            className={value.verdict === verdict ? "selected" : ""}
            disabled={disabled}
            onClick={() => onChange({ ...value, verdict: value.verdict === verdict ? "" : verdict })}
          >
            {label}<small>{hint}</small>
          </button>
        ))}
      </div>
      {proposal ? (
        <div className="maturity-check-proposal">
          <p>{it
            ? `${value.verdict === "past" ? "Era già passato" : "Era al limite"} a ${drunkYears} ${drunkYears === 1 ? "anno" : "anni"} dalla vendemmia. Vuoi aggiornare la cantina?`
            : `It was ${value.verdict === "past" ? "past it" : "at its limit"} ${drunkYears} ${drunkYears === 1 ? "year" : "years"} after the vintage. Update the cellar?`}</p>
          <label>
            <input type="checkbox" checked={value.thisVintage || value.saveLabel} disabled={disabled || value.saveLabel} onChange={(event) => onChange({ ...value, thisVintage: event.target.checked })} />
            <span><b>{it ? `Anticipa la finestra del ${wine.vintage}` : `Bring forward the ${wine.vintage} window`}</b>
              <small>{it ? `Fine nel ${vintageYear(wine)! + proposal.end_years}` : `Ends in ${vintageYear(wine)! + proposal.end_years}`}{wine.drink_to ? (it ? ` (prima: ${wine.drink_to})` : ` (was ${wine.drink_to})`) : ""}</small></span>
          </label>
          <label>
            <input type="checkbox" checked={value.saveLabel} disabled={disabled} onChange={(event) => onChange({ ...value, saveLabel: event.target.checked })} />
            <span><b>{it ? `Ricorda la durata tipica di ${wine.name}` : `Remember how long ${wine.name} lasts`}</b>
              <small>{agingSummary(proposal, locale)}{it ? " anni dalla vendemmia. Vale anche per le annate future." : " years after the vintage. Applies to future vintages too."}</small></span>
          </label>
        </div>
      ) : null}
    </fieldset>
  );
}

export function LabelAgingRow({ wine, canWrite, locale, onWinesChanged }: {
  wine: Wine;
  canWrite: boolean;
  locale: Locale;
  onWinesChanged: () => Promise<void> | void;
}) {
  const it = locale === "it";
  const [aging, setAging] = useState<LabelAging | null>(null);
  const [draft, setDraft] = useState<LabelAging | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const vintage = vintageYear(wine);

  useEffect(() => {
    let active = true;
    setAging(null);
    setDraft(null);
    setError("");
    api<LabelAging | null>(`/api/v1/wines/${wine.id}/label-aging`)
      .then((result) => { if (active) setAging(result); })
      .catch(() => undefined);
    return () => { active = false; };
    // Wines of the same label share the rule: reload when another vintage changes it.
  }, [wine.id, wine.drink_to]);

  if (vintage === null || (!aging && !canWrite)) return null;

  async function run(action: () => Promise<LabelAging | null>) {
    setBusy(true);
    setError("");
    try {
      setAging(await action());
      setDraft(null);
      await onWinesChanged();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  const start = (aging?.peak_years ?? 0) || Math.max(1, (wine.drink_peak_to ?? vintage + 5) - vintage);
  const stepper = (key: keyof LabelAging, label: string) => {
    if (!draft) return null;
    const set = (next: number) => {
      const value = Math.max(1, Math.min(next, 100));
      setDraft(key === "peak_years"
        ? { peak_years: value, end_years: Math.max(draft.end_years, value) }
        : { end_years: value, peak_years: Math.min(draft.peak_years, value) });
    };
    return (
      <div className="label-aging-stepper">
        <span>{label}<small>{it ? "anni dalla vendemmia" : "years after the vintage"}</small></span>
        <div>
          <button type="button" className="secondary compact" aria-label={it ? `${label}: meno` : `${label}: less`} disabled={busy} onClick={() => set(draft[key] - 1)}>−</button>
          <strong aria-live="polite">{draft[key]}</strong>
          <button type="button" className="secondary compact" aria-label={it ? `${label}: più` : `${label}: more`} disabled={busy} onClick={() => set(draft[key] + 1)}>+</button>
        </div>
      </div>
    );
  };

  return (
    <div className="label-aging">
      <div className="label-aging-head">
        <div>
          <span className="label-aging-kicker">{it ? "Durata tipica dell'etichetta" : "Typical life of this label"}</span>
          <strong>{aging ? agingSummary(aging, locale) : (it ? "Non impostata" : "Not set")}</strong>
        </div>
        {canWrite && !draft ? (
          <button type="button" className="secondary compact" disabled={busy} onClick={() => setDraft(aging ?? { peak_years: start, end_years: Math.max(start, (wine.drink_to ?? vintage + start) - vintage) })}>
            {aging ? (it ? "Modifica" : "Edit") : (it ? "Imposta" : "Set")}
          </button>
        ) : null}
      </div>
      <p>{it
        ? "Anni dalla vendemmia. Vale per tutte le annate di questa etichetta nella tua cantina, anche quelle future. Le stime AI non la cambiano."
        : "Years after the vintage. Applies to every vintage of this label in your cellar, future ones too. AI estimates do not change it."}</p>
      {draft ? (
        <div className="label-aging-editor">
          {stepper("peak_years", it ? "Picco fino a" : "Peak until")}
          {stepper("end_years", it ? "Da bere entro" : "Drink within")}
          <div className="label-aging-actions">
            <button type="button" disabled={busy} onClick={() => run(async () => (await saveLabelAging(wine.id, draft, true)).label_aging)}>
              {busy ? (it ? "Salvataggio…" : "Saving…") : (it ? "Salva" : "Save")}
            </button>
            {aging ? (
              <button type="button" className="secondary compact" disabled={busy} onClick={() => run(async () => { await api(`/api/v1/wines/${wine.id}/label-aging`, { method: "DELETE" }); return null; })}>
                {it ? "Rimuovi" : "Remove"}
              </button>
            ) : null}
            <button type="button" className="secondary compact" disabled={busy} onClick={() => setDraft(null)}>{it ? "Annulla" : "Cancel"}</button>
          </div>
        </div>
      ) : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
    </div>
  );
}
