import { confirmDialog, promptDialog } from "../utils/appDialog";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";

import { api } from "../services/api";
import { CellarRack, RackDirectionPicker, RackFiller, RackLayoutForm, slotLabel, slotsShortMessage } from "./CellarRack";
import type { RackDirection, RackSlotKey } from "./CellarRack";
import type { CellarLocation, Locale, StorageAllocation, Wine, WineStrategyAllocation, WineStrategyPurpose } from "../types";

const STRATEGY_PURPOSES: WineStrategyPurpose[] = ["drink", "maturation", "investment", "special_occasion", "undecided"];

function strategyPurposeLabel(purpose: WineStrategyPurpose, locale: Locale) {
  return ({
    drink: locale === "it" ? "Bere" : "Drink",
    maturation: locale === "it" ? "Maturazione" : "Maturation",
    investment: locale === "it" ? "Investimento" : "Investment",
    special_occasion: locale === "it" ? "Occasione speciale" : "Special occasion",
    undecided: locale === "it" ? "Da decidere" : "Undecided",
  })[purpose];
}

function positionLabel(allocation: StorageAllocation, locale: Locale) {
  if (!allocation.location_id) return locale === "it" ? "Da collocare" : "Unassigned";
  const place = allocation.bin_name ? `${allocation.location_name} · ${allocation.bin_name}` : allocation.location_name;
  return allocation.slot_row && allocation.slot_column ? `${place} · ${slotLabel({ row: allocation.slot_row, column: allocation.slot_column, front: Boolean(allocation.slot_front) }, locale)}` : place;
}

/** Where a recommended wine's bottles are, with a button that opens its storage (and rack) in the wine detail. */
export function WinePlace({ allocations, locale, onShow, showLabel }: { allocations?: StorageAllocation[]; locale: Locale; onShow?: () => void; showLabel?: string }) {
  const placed = (allocations || []).filter((item) => item.location_id && item.quantity > 0);
  if (!placed.length) return null;
  const it = locale === "it";
  const shown = placed.slice(0, 2).map((item) => positionLabel(item, locale));
  return <div className="wine-place">
    <span><span aria-hidden="true">📍 </span>{shown.join(" · ")}{placed.length > 2 ? (it ? ` e altre ${placed.length - 2}` : ` and ${placed.length - 2} more`) : ""}</span>
    {onShow ? <button type="button" className="secondary compact" onClick={onShow}>{showLabel || (it ? "Mostrami dove si trova" : "Show me where it is")}</button> : null}
  </div>;
}

export function WineLocationPicker({ locale, locationId, binId, disabled, onChange, formId, autoSelectDefault = true, onSelectionLabel, onLocation }: {
  locale: Locale; locationId: string; binId: string; disabled?: boolean; formId?: string;
  onChange: (locationId: string, binId: string) => void;
  /** Off when choosing a destination, where the default may be the current place. */
  autoSelectDefault?: boolean;
  onSelectionLabel?: (label: string) => void;
  onLocation?: (location: CellarLocation | undefined) => void;
}) {
  const [locations, setLocations] = useState<CellarLocation[]>([]);
  const [locationText, setLocationText] = useState("");
  const [binText, setBinText] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const datalistId = useId().replace(/:/g, "");
  const normaliseName = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  useEffect(() => {
    void api<CellarLocation[]>("/api/v1/storage/locations").then((items) => {
      setLocations(items);
      if (!locationId && autoSelectDefault) {
        const defaultLocation = items.find((item) => item.is_default);
        if (defaultLocation) onChange(defaultLocation.id, "");
      }
    }).catch(() => setLocations([]));
  }, []);
  const location = locations.find((item) => item.id === locationId);
  const bins = location?.bins || [];
  useEffect(() => { setLocationText(location?.name || ""); }, [location?.name]);
  const bin = bins.find((item) => item.id === binId);
  useEffect(() => { setBinText(bin?.name || ""); }, [bin?.name]);
  useEffect(() => { onSelectionLabel?.([location?.name, bin?.name].filter(Boolean).join(" · ")); }, [location?.name, bin?.name]);
  useEffect(() => { onLocation?.(location); }, [location]);
  const matchingLocation = locations.find((item) => normaliseName(item.name) === normaliseName(locationText));
  const matchingBin = bins.find((item) => normaliseName(item.name) === normaliseName(binText));
  const canCreateLocation = Boolean(locationText.trim() && !matchingLocation && !disabled);
  const canCreateBin = Boolean(locationId && binText.trim() && !matchingBin && !disabled);
  async function createLocation() {
    if (!canCreateLocation || creating) return;
    setCreating(true); setError("");
    try {
      const created = await api<CellarLocation>("/api/v1/storage/locations", {
        method: "POST",
        body: JSON.stringify({ name: locationText.trim(), is_default: locations.length === 0 }),
      });
      setLocations((current) => [...current, created]);
      setLocationText(created.name); setBinText(""); onChange(created.id, "");
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : (locale === "it" ? "Impossibile creare la location" : "Unable to create location"));
    } finally { setCreating(false); }
  }
  async function createBin() {
    if (!canCreateBin || creating) return;
    setCreating(true); setError("");
    try {
      const created = await api<CellarLocation["bins"][number]>(`/api/v1/storage/locations/${locationId}/bins`, {
        method: "POST", body: JSON.stringify({ name: binText.trim() }),
      });
      setLocations((current) => current.map((item) => item.id === locationId ? { ...item, bins: [...item.bins, created] } : item));
      setBinText(created.name); onChange(locationId, created.id);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : (locale === "it" ? "Impossibile creare la posizione" : "Unable to create bin"));
    } finally { setCreating(false); }
  }
  return <div className="form-row storage-picker">
    <label><span>Location</span><div className="storage-create-field"><input form={formId} list={`${datalistId}-locations`} value={locationText} disabled={disabled} placeholder={locale === "it" ? "Cerca o scrivi una location" : "Search or enter a location"} onChange={(event) => { const value = event.target.value; const match = locations.find((item) => normaliseName(item.name) === normaliseName(value)); setLocationText(value); setBinText(""); onChange(match?.id || "", ""); }} /><datalist id={`${datalistId}-locations`}>{locations.map((item) => <option key={item.id} value={item.name} />)}</datalist>{canCreateLocation ? <button type="button" className="secondary compact" disabled={creating} onClick={() => void createLocation()}>{locale === "it" ? "Crea" : "Create"}</button> : null}</div></label>
    <label><span>{locale === "it" ? "Posizione" : "Bin"}</span><div className="storage-create-field"><input form={formId} list={`${datalistId}-bins`} value={binText} disabled={disabled || !locationId} placeholder={locationId ? (locale === "it" ? "Cerca o scrivi una posizione" : "Search or enter a bin") : (locale === "it" ? "Scegli prima una location" : "Choose a location first")} onChange={(event) => { const value = event.target.value; const match = bins.find((item) => normaliseName(item.name) === normaliseName(value)); setBinText(value); onChange(locationId, match?.id || ""); }} /><datalist id={`${datalistId}-bins`}>{bins.map((item) => <option key={item.id} value={item.name} />)}</datalist>{canCreateBin ? <button type="button" className="secondary compact" disabled={creating} onClick={() => void createBin()}>{locale === "it" ? "Crea" : "Create"}</button> : null}</div></label>
    {error ? <p className="form-error storage-picker-error" role="alert">{error}</p> : null}
  </div>;
}

export function WineStorageSection({ wine, canWrite, locale, onChanged, focusRequestId = null, rackEnabled = false }: {
  wine: Wine; canWrite: boolean; locale: Locale; onChanged: () => Promise<void> | void; focusRequestId?: number | null;
  /** Visual rack is a subscriber feature. */
  rackEnabled?: boolean;
}) {
  const [allocations, setAllocations] = useState<StorageAllocation[]>(wine.storage_allocations || []);
  const [sourceId, setSourceId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [binId, setBinId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [movingId, setMovingId] = useState<string | null>(null);
  const [destinationLabel, setDestinationLabel] = useState("");
  const [destination, setDestination] = useState<CellarLocation | undefined>();
  const [slot, setSlot] = useState<RackSlotKey | null>(null);
  const [direction, setDirection] = useState<RackDirection>("row");
  const [slotsThatFit, setSlotsThatFit] = useState(1);
  const [rackLocations, setRackLocations] = useState<CellarLocation[]>([]);
  // Locations where this wine has bottles in a slot: drawn below, with those bottles lit.
  const slottedLocationIds = rackEnabled ? [...new Set(allocations.filter((item) => item.slot_row && item.location_id).map((item) => item.location_id as string))] : [];
  const slottedKey = slottedLocationIds.join(",");
  useEffect(() => {
    if (!slottedKey) return;
    void api<CellarLocation[]>("/api/v1/storage/locations").then(setRackLocations).catch(() => setRackLocations([]));
  }, [slottedKey]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const sectionRef = useRef<HTMLDetailsElement>(null);
  const rackFocusPending = useRef(false);
  const selectedSource = allocations.find((item) => item.id === sourceId);
  async function load() {
    const nextAllocations = await api<StorageAllocation[]>(`/api/v1/storage/allocations?wine_id=${wine.id}`);
    setAllocations(nextAllocations);
    setSourceId((current) => nextAllocations.some((item) => item.id === current) ? current : (nextAllocations[0]?.id || ""));
  }
  useEffect(() => { void load().catch(() => setAllocations(wine.storage_allocations || [])); }, [wine.id, wine.quantity]);
  useEffect(() => {
    if (focusRequestId === null) return;
    // The section sits in the closed "Stock and purchases" group: open it first.
    const group = sectionRef.current?.parentElement?.closest("details");
    if (group) group.open = true;
    rackFocusPending.current = true;
    const frame = window.requestAnimationFrame(() => {
      const rack = sectionRef.current?.querySelector(".wine-storage-rack");
      if (rack) rackFocusPending.current = false;
      (rack || sectionRef.current)?.scrollIntoView({ behavior: "smooth", block: rack ? "center" : "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusRequestId]);
  // The rack is drawn once the locations arrive: then it is what the user asked to see.
  useEffect(() => {
    if (!rackFocusPending.current) return;
    const rack = sectionRef.current?.querySelector(".wine-storage-rack");
    if (!rack) return;
    rackFocusPending.current = false;
    rack.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [rackLocations]);
  async function relocate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!sourceId || loading || !hasDestination || sameAsSource) return; setLoading(true); setError("");
    try {
      const next = await api<StorageAllocation[]>("/api/v1/storage/relocations", { method: "POST", body: JSON.stringify({ wine_id: wine.id, source_allocation_id: sourceId, quantity: moveCount, location_id: locationId || null, bin_id: binId || null, slot_row: slot?.row ?? null, slot_column: slot?.column ?? null, slot_front: Boolean(slot?.front), slot_direction: slot && moveCount > 1 ? direction : null }) });
      setAllocations(next); setMovingId(null); setQuantity("1"); setLocationId(""); setBinId(""); setSlot(null); await onChanged();
    } catch (nextError) { setError(nextError instanceof Error ? nextError.message : (it ? "Spostamento non riuscito" : "Unable to move bottles")); } finally { setLoading(false); }
  }
  const it = locale === "it";
  const maxCount = selectedSource?.quantity || 1;
  const moveCount = Math.min(Math.max(Number(quantity) || 1, 1), maxCount);
  // A slot holds one bottle: the others follow along the row or down the column, if enough slots are free.
  const slotsShort = Boolean(slot && moveCount > 1 && slotsThatFit < moveCount);
  const sourceSlot = selectedSource?.slot_row && selectedSource.slot_column ? `${selectedSource.slot_row}-${selectedSource.slot_column}-${Boolean(selectedSource.slot_front)}` : "";
  const targetSlot = slot ? `${slot.row}-${slot.column}-${slot.front}` : "";
  const hasDestination = Boolean(locationId);
  const sameAsSource = Boolean(selectedSource && selectedSource.location_id === (locationId || null) && (selectedSource.bin_id || null) === (binId || null) && sourceSlot === targetSlot);
  const bottleWord = (count: number) => it ? (count === 1 ? "bottiglia" : "bottiglie") : (count === 1 ? "bottle" : "bottles");
  function startMove(allocation: StorageAllocation) {
    setSourceId(allocation.id); setMovingId(allocation.id); setQuantity("1"); setLocationId(""); setBinId(""); setSlot(null); setError("");
  }
  const total = allocations.reduce((sum, item) => sum + item.quantity, 0);
  return <details className="detail-section wine-storage-section" open ref={sectionRef}>
    <summary><span>{it ? "Collocazione" : "Storage"}</span><small>{allocations.length === 1 ? (it ? "1 posizione" : "1 location") : `${allocations.length} ${it ? "posizioni" : "locations"}`} · {total} {it ? "bott." : "btl."}</small></summary>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    <ul className="storage-allocation-list">
      {allocations.length ? allocations.map((allocation) => {
        const moving = movingId === allocation.id;
        return <li key={allocation.id} className={`storage-allocation${moving ? " is-moving" : ""}`}>
          <div className="storage-allocation-head">
            <span className="storage-allocation-place">{positionLabel(allocation, locale)}</span>
            <strong>{allocation.quantity} {it ? "bott." : "btl."}</strong>
            {canWrite && !moving ? <button type="button" className="secondary compact" onClick={() => startMove(allocation)}>{it ? "Sposta" : "Move"}</button> : null}
          </div>
          {moving ? <form className="storage-relocation-form" onSubmit={relocate}>
            <div className="storage-move-count">
              <span>{it ? "Quante bottiglie" : "How many bottles"}</span>
              <div className="storage-stepper" role="group" aria-label={it ? "Bottiglie da spostare" : "Bottles to move"}>
                <button type="button" className="secondary" aria-label={it ? "Una in meno" : "One fewer"} disabled={moveCount <= 1} onClick={() => setQuantity(String(moveCount - 1))}>−</button>
                <input type="number" min="1" max={maxCount} value={quantity} aria-label={it ? "Bottiglie da spostare" : "Bottles to move"} onChange={(event) => setQuantity(event.target.value)} required />
                <button type="button" className="secondary" aria-label={it ? "Una in più" : "One more"} disabled={moveCount >= maxCount} onClick={() => setQuantity(String(moveCount + 1))}>+</button>
              </div>
              <small>{it ? `di ${maxCount}` : `of ${maxCount}`}</small>
            </div>
            <fieldset className="storage-move-destination">
              <legend>{it ? "Verso" : "To"}</legend>
              <WineLocationPicker locale={locale} locationId={locationId} binId={binId} autoSelectDefault={false} onSelectionLabel={setDestinationLabel} onLocation={setDestination} onChange={(nextLocationId, nextBinId) => { setLocationId(nextLocationId); setBinId(nextBinId); setSlot(null); }} />
            </fieldset>
            {rackEnabled && destination?.rack_rows && !binId ? <fieldset className="storage-move-slot">
              <legend>{it ? "Scegli lo slot (facoltativo)" : "Pick a slot (optional)"}</legend>
              {slot && moveCount > 1 ? <RackDirectionPicker count={moveCount} direction={direction} locale={locale} onChange={setDirection} /> : null}
              <CellarRack location={destination} locale={locale} selected={slot} fill={{ count: moveCount, direction, onPlan: setSlotsThatFit }} onSelect={(next) => setSlot((current) => current && current.row === next.row && current.column === next.column && current.front === next.front ? null : next)} />
              {slotsShort ? <p className="form-error" role="alert">{slotsShortMessage(slotsThatFit, direction, locale)}</p> : null}
            </fieldset> : null}
            {sameAsSource ? <p className="consume-help">{it ? "Scegli una posizione diversa da quella attuale." : "Choose a different place from the current one."}</p> : null}
            <div className="form-actions">
              <button type="button" className="secondary" disabled={loading} onClick={() => setMovingId(null)}>{it ? "Annulla" : "Cancel"}</button>
              <button type="submit" disabled={loading || !hasDestination || sameAsSource || slotsShort}>
                {loading ? (it ? "Sposto…" : "Moving…") : `${it ? "Sposta" : "Move"} ${moveCount} ${bottleWord(moveCount)}${hasDestination && destinationLabel && !sameAsSource ? ` ${it ? "in" : "to"} ${destinationLabel}${slot ? ` · ${moveCount > 1 ? (it ? "da " : "from ") : ""}${slotLabel(slot, locale)}` : ""}` : ""}`}
              </button>
            </div>
          </form> : null}
        </li>;
      }) : <li className="empty-state">{it ? "Nessuna bottiglia in giacenza." : "No bottles in stock."}</li>}
    </ul>
    {rackLocations.filter((location) => slottedLocationIds.includes(location.id) && location.rack_rows).map((location) => <div className="wine-storage-rack" key={location.id}>
      <p className="consume-help">{it ? "Dove si trova nel rack" : "Where it sits in the rack"}{canWrite ? (it ? " · tocca una bottiglia e poi uno slot vuoto per spostarla; toccala due volte per toglierla." : " · tap a bottle, then an empty slot, to move it; double-tap it to take it out.") : ""}</p>
      <CellarRack location={location} locale={locale} highlightWineId={wine.id} refreshKey={allocations.map((item) => item.id).join(",")} onMoved={canWrite ? async () => { await load(); await onChanged(); } : undefined} />
    </div>)}
  </details>;
}

export function WineStrategySection({ wine, locale, canWrite, onChanged, onAllocatedChange, embedded = false }: {
  wine: Wine;
  locale: Locale;
  canWrite: boolean;
  onChanged: () => Promise<void> | void;
  onAllocatedChange?: (allocated: number) => void;
  embedded?: boolean;
}) {
  const [allocations, setAllocations] = useState<WineStrategyAllocation[]>([]);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const quantities = STRATEGY_PURPOSES.reduce<Record<WineStrategyPurpose, number>>((result, purpose) => {
    result[purpose] = allocations.filter((item) => item.purpose === purpose).reduce((total, item) => total + item.quantity, 0);
    return result;
  }, { drink: 0, maturation: 0, investment: 0, special_occasion: 0, undecided: 0 });
  const [draftQuantities, setDraftQuantities] = useState<Record<WineStrategyPurpose, number>>(quantities);
  const allocated = Object.values(quantities).reduce((total, quantity) => total + quantity, 0);
  const draftAllocated = Object.values(draftQuantities).reduce((total, quantity) => total + quantity, 0);
  async function load() {
    const next = await api<WineStrategyAllocation[]>(`/api/v1/intelligence/wines/${wine.id}/allocations`);
    setAllocations(next);
    onAllocatedChange?.(next.reduce((total, allocation) => total + allocation.quantity, 0));
  }
  useEffect(() => {
    setEditing(false);
    setError("");
    // Loaded with the wine, not on opening: the summary counter must be right while closed.
    void load().catch(() => setAllocations([]));
  }, [wine.id]);
  function beginEdit() {
    setDraftQuantities(quantities);
    setError("");
    setEditing(true);
  }
  async function save() {
    if (draftAllocated > wine.quantity) {
      setError(locale === "it" ? "Le quantit\u00e0 non possono superare le bottiglie disponibili." : "Quantities cannot exceed the available bottles.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const remaining = { ...draftQuantities };
      const retainedAllocations = allocations.flatMap((allocation) => {
        const quantity = Math.min(allocation.quantity, remaining[allocation.purpose]);
        remaining[allocation.purpose] -= quantity;
        return quantity ? [{
          purpose: allocation.purpose,
          quantity,
          stock_lot_id: allocation.stock_lot_id,
          horizon_year: allocation.horizon_year,
          note: allocation.note,
        }] : [];
      });
      const next = await api<WineStrategyAllocation[]>(`/api/v1/intelligence/wines/${wine.id}/allocations`, {
        method: "PUT",
        body: JSON.stringify({
          allocations: [
            ...retainedAllocations,
            ...STRATEGY_PURPOSES
              .filter((purpose) => remaining[purpose] > 0)
              .map((purpose) => ({ purpose, quantity: remaining[purpose] })),
          ],
        }),
      });
      setAllocations(next);
      onAllocatedChange?.(next.reduce((total, allocation) => total + allocation.quantity, 0));
      setEditing(false);
      await onChanged();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : (locale === "it" ? "Impossibile aggiornare l'obiettivo." : "Unable to update the cellar purpose."));
    } finally {
      setSaving(false);
    }
  }
  return <details className={`detail-section wine-strategy-section${embedded ? " wine-strategy-section--embedded" : ""}`} data-wine-detail-section="04" tabIndex={-1} open={embedded || undefined}>
    {!embedded ? <summary className="wine-detail-structured-summary">
      <div><span>04</span><strong>{locale === "it" ? "Obiettivo in cantina" : "Cellar purpose"}</strong></div>
      <small>{allocated} / {wine.quantity}</small>
    </summary> : null}
    {editing ? <div className="wine-strategy-editor">
      <p className="consume-help">{locale === "it" ? "Distribuisci le bottiglie tra gli obiettivi. Puoi lasciare alcune bottiglie senza obiettivo." : "Distribute bottles across purposes. You can leave bottles without a purpose."}</p>
      <div className="detail-grid consume-grid">{STRATEGY_PURPOSES.map((purpose) => <label key={purpose}><span>{strategyPurposeLabel(purpose, locale)}</span><input type="number" min="0" max={wine.quantity} value={draftQuantities[purpose]} disabled={saving} onChange={(event) => setDraftQuantities((current) => ({ ...current, [purpose]: Math.max(0, Number(event.target.value) || 0) }))} /></label>)}</div>
      <p className="consume-help">{locale === "it" ? `${draftAllocated} di ${wine.quantity} bottiglie allocate.` : `${draftAllocated} of ${wine.quantity} bottles allocated.`}</p>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="form-actions"><button type="button" className="secondary" disabled={saving} onClick={() => { setEditing(false); setError(""); }}>{locale === "it" ? "Annulla" : "Cancel"}</button><button type="button" disabled={saving} onClick={() => void save()}>{saving ? (locale === "it" ? "Salvo…" : "Saving…") : (locale === "it" ? "Salva obiettivo" : "Save purpose")}</button></div>
    </div> : <>
      <p className="consume-help">{allocated ? (locale === "it" ? "Distribuzione strategica delle bottiglie definita in Intelligence." : "Strategic bottle allocation defined in Intelligence.") : (locale === "it" ? "Nessun obiettivo ancora assegnato a queste bottiglie." : "No purpose has been assigned to these bottles yet.")}</p>
      <div className="storage-allocation-list">{STRATEGY_PURPOSES.filter((purpose) => quantities[purpose]).map((purpose) => <div className="detail-field" key={purpose}><span>{strategyPurposeLabel(purpose, locale)}</span><strong>{quantities[purpose]} {locale === "it" ? "bott." : "btl."}</strong></div>)}</div>
      {canWrite ? <div className="form-actions"><button type="button" className="secondary" onClick={beginEdit}>{locale === "it" ? "Modifica obiettivo" : "Edit purpose"}</button></div> : null}
    </>}
  </details>;
}

export function CellarStorageManager({ locale, canWrite, rackEnabled = false, onStockChanged }: { locale: Locale; canWrite: boolean; rackEnabled?: boolean; onStockChanged?: () => Promise<void> | void }) {
  const [locations, setLocations] = useState<CellarLocation[]>([]);
  const [locationName, setLocationName] = useState("");
  const [binNames, setBinNames] = useState<Record<string, string>>({});
  const [rackEditId, setRackEditId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const total = useMemo(() => locations.reduce((sum, item) => sum + item.bottle_count, 0), [locations]);
  const load = async () => setLocations(await api<CellarLocation[]>("/api/v1/storage/locations"));
  useEffect(() => { void load(); }, []);
  const reportError = (nextError: unknown) => setError(nextError instanceof Error ? nextError.message : (locale === "it" ? "Operazione non riuscita" : "Operation failed"));
  async function createLocation(event: FormEvent<HTMLFormElement>) { event.preventDefault(); if (!locationName.trim()) return; setLoading(true); setError(""); try { await api("/api/v1/storage/locations", { method: "POST", body: JSON.stringify({ name: locationName.trim(), is_default: locations.length === 0 }) }); setLocationName(""); await load(); } catch (nextError) { reportError(nextError); } finally { setLoading(false); } }
  async function createBin(locationId: string) { const name = (binNames[locationId] || "").trim(); if (!name) return; setLoading(true); setError(""); try { await api(`/api/v1/storage/locations/${locationId}/bins`, { method: "POST", body: JSON.stringify({ name }) }); setBinNames((current) => ({ ...current, [locationId]: "" })); await load(); } catch (nextError) { reportError(nextError); } finally { setLoading(false); } }
  async function rename(kind: "locations" | "bins", id: string, currentName: string) { const name = (await promptDialog(locale === "it" ? "Nuovo nome" : "New name", currentName))?.trim(); if (!name || name === currentName) return; try { setError(""); await api(`/api/v1/storage/${kind}/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }); await load(); } catch (nextError) { reportError(nextError); } }
  async function remove(kind: "locations" | "bins", id: string) { if (!await confirmDialog(locale === "it" ? "Eliminare questa posizione vuota?" : "Delete this empty position?", { tone: "danger", confirm: locale === "it" ? "Elimina" : "Delete" })) return; try { setError(""); await api(`/api/v1/storage/${kind}/${id}`, { method: "DELETE" }); await load(); } catch (nextError) { reportError(nextError); } }
  async function saveRack(id: string, layout: { rack_rows: number | null; rack_columns: number | null; rack_front_slots: number; rack_shape: string | null }) { try { setError(""); await api(`/api/v1/storage/locations/${id}`, { method: "PATCH", body: JSON.stringify(layout) }); setRackEditId(null); await load(); } catch (nextError) { reportError(nextError); } }
  async function makeDefault(id: string) { try { setError(""); await api(`/api/v1/storage/locations/${id}`, { method: "PATCH", body: JSON.stringify({ is_default: true }) }); await load(); } catch (nextError) { reportError(nextError); } }
  return <section className="settings-card settings-card-wide storage-manager">
    <div className="settings-card-heading"><div><span>{locale === "it" ? "Organizzazione" : "Organisation"}</span><h3>{locale === "it" ? "Location e posizioni" : "Location & Bin"}</h3></div><strong>{total} {locale === "it" ? "bottiglie collocate" : "bottles placed"}</strong></div>
    <p className="settings-card-intro">{locale === "it" ? "La location è il luogo fisico; la posizione identifica ripiano, fila, colonna o cassa al suo interno." : "A location is the physical place; a bin identifies a shelf, row, column or case inside it."}</p>
    {!rackEnabled ? <p className="consume-help">{locale === "it" ? "Con l'abbonamento puoi disegnare il tuo frigo o rack e scegliere lo slot di ogni bottiglia." : "With a subscription you can draw your fridge or rack and pick each bottle's slot."}</p> : null}
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    {canWrite ? <form className="inline-row-form" onSubmit={createLocation}><input value={locationName} maxLength={80} onChange={(event) => setLocationName(event.target.value)} placeholder={locale === "it" ? "Es. Frigo vini" : "E.g. Wine fridge"} /><button type="submit" disabled={loading || !locationName.trim()}>{locale === "it" ? "Crea location" : "Create location"}</button></form> : null}
    <div className="storage-location-list">{locations.map((location) => <details key={location.id} open><summary><strong>{location.name}</strong><span>{location.bottle_count} {locale === "it" ? "bott." : "btl."}{location.is_default ? ` · ${locale === "it" ? "predefinita" : "default"}` : ""}</span></summary>
      <div className="storage-admin-actions">{canWrite ? <>{!location.is_default ? <button type="button" className="secondary compact" onClick={() => void makeDefault(location.id)}>{locale === "it" ? "Predefinita" : "Make default"}</button> : null}{rackEnabled || location.rack_rows ? <button type="button" className="secondary compact" aria-expanded={rackEditId === location.id} onClick={() => setRackEditId(rackEditId === location.id ? null : location.id)}>{location.rack_rows ? (locale === "it" ? "Modifica rack" : "Edit rack") : (locale === "it" ? "Disegna rack" : "Draw rack")}</button> : null}<button type="button" className="secondary compact" onClick={() => void rename("locations", location.id, location.name)}>{locale === "it" ? "Rinomina" : "Rename"}</button><button type="button" className="danger compact" disabled={location.bottle_count > 0} onClick={() => void remove("locations", location.id)}>{locale === "it" ? "Elimina" : "Delete"}</button></> : null}</div>
      {rackEditId === location.id ? <RackLayoutForm location={location} locale={locale} onCancel={() => setRackEditId(null)} onSave={(layout) => saveRack(location.id, layout)} /> : null}
      {rackEnabled && location.rack_rows ? <RackFiller key={`${location.rack_rows}-${location.rack_columns}-${location.rack_front_slots}-${location.rack_shape}`} location={location} locale={locale} canWrite={canWrite} onChanged={async () => { await load(); await onStockChanged?.(); }} /> : null}
      {location.bins.map((bin) => <div className="tag-admin-row" key={bin.id}><span>{bin.name}</span><small>{bin.bottle_count} {locale === "it" ? "bott." : "btl."}</small>{canWrite ? <><button type="button" className="secondary compact" onClick={() => void rename("bins", bin.id, bin.name)}>{locale === "it" ? "Rinomina" : "Rename"}</button><button type="button" className="danger compact" disabled={bin.bottle_count > 0} onClick={() => void remove("bins", bin.id)}>{locale === "it" ? "Elimina" : "Delete"}</button></> : null}</div>)}
      {canWrite ? <div className="inline-row-form"><input value={binNames[location.id] || ""} maxLength={80} onChange={(event) => setBinNames((current) => ({ ...current, [location.id]: event.target.value }))} placeholder={locale === "it" ? "Es. Ripiano 03" : "E.g. Shelf 03"} /><button type="button" disabled={loading || !(binNames[location.id] || "").trim()} onClick={() => void createBin(location.id)}>{locale === "it" ? "Aggiungi posizione" : "Add bin"}</button></div> : null}</details>)}
      {!locations.length ? <p className="empty-state">{locale === "it" ? "Crea la prima location per iniziare a collocare le bottiglie." : "Create your first location to start placing bottles."}</p> : null}</div>
  </section>;
}
