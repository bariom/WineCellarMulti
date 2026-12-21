import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { api } from "../services/api";
import type { CellarLocation, Locale, RackSlot, StorageAllocation, Wine } from "../types";
import { wineTone } from "./panelSupport";

export type RackSlotKey = { row: number; column: number; front: boolean };

export function slotLabel(slot: RackSlotKey, locale: Locale) {
  const it = locale === "it";
  return slot.front
    ? `${it ? "Fila" : "Row"} ${slot.row} · ${it ? "davanti" : "front"} ${slot.column}`
    : `${it ? "Fila" : "Row"} ${slot.row} · ${it ? "posto" : "slot"} ${slot.column}`;
}

/** "2016" → "'16"; vintages without a four-digit year (NV, empty) get no mark. */
export function shortVintage(vintage: string | null | undefined) {
  const match = /^\s*\d{2}(\d{2})\s*$/.exec(vintage || "");
  return match ? `'${match[1]}` : "";
}

/** Draws a location's rack; with onSelect, free slots can be picked, otherwise placed bottles can be inspected. */
export function CellarRack({ location, locale, onSelect, selected, refreshKey, onEmptySlot, highlightWineId, onMoved }: {
  location: CellarLocation; locale: Locale; refreshKey?: unknown;
  onSelect?: (slot: RackSlotKey) => void; selected?: RackSlotKey | null;
  /** Inspect mode only: an empty slot becomes tappable, to fill it. */
  onEmptySlot?: (slot: RackSlotKey) => void;
  /** Lights this wine's bottles and dims the others. */
  highlightWineId?: string;
  /** Inspect mode only: tap a bottle, then an empty slot, to move it there. Called after the move. */
  onMoved?: () => Promise<void> | void;
}) {
  const it = locale === "it";
  const rows = location.rack_rows || 0;
  const columns = location.rack_columns || 0;
  const front = location.rack_front_slots || 0;
  const [slots, setSlots] = useState<RackSlot[]>([]);
  const [inspected, setInspected] = useState<RackSlot | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    void api<RackSlot[]>(`/api/v1/storage/locations/${location.id}/slots`).then(setSlots).catch(() => setSlots([]));
  }, [location.id, refreshKey, version]);
  // With onMoved, the inspected bottle is also the one picked up to move.
  const picked = onMoved && !onSelect ? inspected : null;
  async function moveTo(bottle: RackSlot, slot: RackSlotKey) {
    setMoving(true); setMoveError("");
    try {
      await api("/api/v1/storage/relocations", { method: "POST", body: JSON.stringify({ wine_id: bottle.wine_id, source_allocation_id: bottle.allocation_id, quantity: 1, location_id: location.id, slot_row: slot.row, slot_column: slot.column, slot_front: slot.front }) });
      setInspected(null); setVersion((current) => current + 1);
      await onMoved?.();
    } catch (nextError) {
      setMoveError(nextError instanceof Error ? nextError.message : (it ? "Spostamento non riuscito" : "Unable to move the bottle"));
    } finally { setMoving(false); }
  }
  if (!rows || !columns) return null;
  const at = (row: number, column: number, isFront: boolean) => slots.find((item) => item.slot_row === row && item.slot_column === column && item.slot_front === isFront);
  const renderSlot = (row: number, column: number, isFront: boolean) => {
    const bottle = at(row, column, isFront);
    const key = { row, column, front: isFront };
    const isSelected = Boolean(selected && selected.row === row && selected.column === column && selected.front === isFront)
      || Boolean(picked && bottle && picked.allocation_id === bottle.allocation_id);
    const isHighlighted = Boolean(highlightWineId && bottle?.wine_id === highlightWineId);
    const label = `${slotLabel(key, locale)}${bottle ? ` · ${[bottle.wine_name, bottle.vintage].filter(Boolean).join(" ")}` : ` · ${it ? "libero" : "free"}`}${isHighlighted ? ` · ${it ? "questo vino" : "this wine"}` : ""}`;
    const style = isFront ? { left: `${((column - 0.5) / front) * 100}%` } as CSSProperties : undefined;
    const interactive = !moving && (onSelect ? !bottle : Boolean(bottle || onEmptySlot || picked));
    return <button
      key={`${row}-${column}-${isFront ? "f" : "b"}`}
      type="button"
      className={`cellar-rack-slot${isFront ? " is-front" : ""}${bottle ? ` is-${wineTone(bottle.wine_type)}` : " is-empty"}${isSelected ? " is-selected" : ""}${isHighlighted ? " is-highlighted" : ""}${!bottle && picked ? " is-target" : ""}`}
      style={style}
      aria-label={label}
      title={label}
      aria-pressed={onSelect || (onMoved && bottle) ? isSelected : undefined}
      disabled={!interactive}
      onClick={() => {
        if (onSelect) onSelect(key);
        else if (bottle) { setMoveError(""); setInspected(inspected?.allocation_id === bottle.allocation_id ? null : bottle); }
        else if (picked) void moveTo(picked, key);
        else { setInspected(null); onEmptySlot?.(key); }
      }}
    >{bottle && shortVintage(bottle.vintage) ? <span className="cellar-rack-vintage" aria-hidden="true">{shortVintage(bottle.vintage)}</span> : null}</button>;
  };
  return <div className="cellar-rack-wrap">
    <div className={`cellar-rack${highlightWineId ? " has-highlight" : ""}${picked ? " is-picking" : ""}`} style={{ "--rack-columns": columns } as CSSProperties}>
      {/* The tapped bottle's name replaces the title, so it stays next to the rack on a phone. */}
      <div className={`cellar-rack-head${inspected ? " is-inspecting" : ""}`} aria-live="polite">
        {inspected ? <>
          <span className="cellar-rack-head-title"><strong>{[inspected.wine_name, inspected.vintage].filter(Boolean).join(" ")}</strong>{inspected.producer ? <span>{inspected.producer}</span> : null}</span>
          <small>{slotLabel({ row: inspected.slot_row, column: inspected.slot_column, front: inspected.slot_front }, locale)}</small>
        </> : <><strong>{location.name}</strong><small>{slots.length} / {rows * (columns + front)} {it ? "posti" : "slots"}</small></>}
      </div>
      {Array.from({ length: rows }, (_, index) => index + 1).map((row) => <div className={`cellar-rack-row${front ? " has-front" : ""}`} key={row}>
        <span className="cellar-rack-row-number" aria-hidden="true">{row}</span>
        <div className="cellar-rack-back">{Array.from({ length: columns }, (_, index) => renderSlot(row, index + 1, false))}</div>
        {front ? <div className="cellar-rack-front">{Array.from({ length: front }, (_, index) => renderSlot(row, index + 1, true))}</div> : null}
      </div>)}
    </div>
    {picked ? <p className="cellar-rack-caption"><span className="cellar-rack-move-hint">{moving ? (it ? "Sposto…" : "Moving…") : (it ? "Tocca uno slot vuoto per spostarla." : "Tap an empty slot to move it.")}</span>{" "}<button type="button" className="secondary compact" disabled={moving} onClick={() => setInspected(null)}>{it ? "Annulla" : "Cancel"}</button></p> : null}
    {moveError ? <p className="form-error" role="alert">{moveError}</p> : null}
    {front ? <p className="consume-help">{it ? "Le bottiglie davanti sono più grandi e coprono in parte quelle dietro." : "Front bottles are larger and partly cover the ones behind."}</p> : null}
    <ul className="cellar-rack-legend" aria-label={it ? "Legenda" : "Legend"}>
      {(["red", "white", "rose", "sparkling"] as const).map((tone) => <li key={tone}><span className={`cellar-rack-dot is-${tone}`} />{({ red: it ? "Rosso" : "Red", white: it ? "Bianco" : "White", rose: "Rosé", sparkling: it ? "Bollicine" : "Sparkling" })[tone]}</li>)}
    </ul>
  </div>;
}

export function RackLayoutForm({ location, locale, onSave, onCancel }: {
  location: CellarLocation; locale: Locale;
  onSave: (layout: { rack_rows: number | null; rack_columns: number | null; rack_front_slots: number }) => Promise<void>;
  onCancel: () => void;
}) {
  const it = locale === "it";
  const [rows, setRows] = useState(String(location.rack_rows || 6));
  const [columns, setColumns] = useState(String(location.rack_columns || 6));
  const [front, setFront] = useState(String(location.rack_front_slots || 0));
  const [saving, setSaving] = useState(false);
  const clamp = (value: string, min: number) => Math.min(30, Math.max(min, Math.round(Number(value) || 0)));
  async function save(layout: Parameters<typeof onSave>[0]) { setSaving(true); try { await onSave(layout); } finally { setSaving(false); } }
  return <form className="cellar-rack-form" onSubmit={(event) => { event.preventDefault(); void save({ rack_rows: clamp(rows, 1), rack_columns: clamp(columns, 1), rack_front_slots: clamp(front, 0) }); }}>
    <label><span>{it ? "Ripiani" : "Shelves"}</span><input type="number" min="1" max="30" value={rows} onChange={(event) => setRows(event.target.value)} required /></label>
    <label><span>{it ? "Bottiglie per ripiano" : "Bottles per shelf"}</span><input type="number" min="1" max="30" value={columns} onChange={(event) => setColumns(event.target.value)} required /></label>
    <label><span>{it ? "Extra davanti" : "Extra in front"}</span><input type="number" min="0" max="30" value={front} onChange={(event) => setFront(event.target.value)} /></label>
    <p className="consume-help">{it ? "Extra davanti: bottiglie che entrano davanti a quelle già nel ripiano (es. 6 + 2 = 8 per ripiano)." : "Extra in front: bottles that fit in front of those already on the shelf (e.g. 6 + 2 = 8 per shelf)."}</p>
    <div className="form-actions">
      {location.rack_rows ? <button type="button" className="danger compact" disabled={saving} onClick={() => void save({ rack_rows: null, rack_columns: null, rack_front_slots: 0 })}>{it ? "Rimuovi rack" : "Remove rack"}</button> : null}
      <button type="button" className="secondary" disabled={saving} onClick={onCancel}>{it ? "Annulla" : "Cancel"}</button>
      <button type="submit" disabled={saving}>{saving ? (it ? "Salvo…" : "Saving…") : (it ? "Salva rack" : "Save rack")}</button>
    </div>
  </form>;
}

/** Bottles that can go into a slot: not in a slot yet. This location first, then unassigned, then elsewhere. */
function placeableSource(wine: Wine, locationId: string): StorageAllocation | undefined {
  const rank = (item: StorageAllocation) => (item.location_id === locationId ? 0 : item.location_id ? 2 : 1);
  return (wine.storage_allocations || []).filter((item) => !item.slot_row && item.quantity > 0).sort((a, b) => rank(a) - rank(b))[0];
}

/** The rack in settings: tap an empty slot, pick a wine, and one of its bottles moves there. */
export function RackFiller({ location, locale, canWrite, onChanged }: {
  location: CellarLocation; locale: Locale; canWrite: boolean; onChanged: () => Promise<void> | void;
}) {
  const it = locale === "it";
  const [slot, setSlot] = useState<RackSlotKey | null>(null);
  const [wines, setWines] = useState<Wine[] | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const fillerRef = useRef<HTMLElement>(null);
  // On a phone the picker opens below the rack, out of sight.
  useEffect(() => { if (slot) fillerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [slot]);
  function open(next: RackSlotKey) {
    setSlot(next); setError(""); setQuery("");
    if (!wines) void api<Wine[]>("/api/v1/wines").then(setWines).catch(() => setWines([]));
  }
  const needle = query.trim().toLocaleLowerCase();
  const candidates = (wines || [])
    .map((wine) => ({ wine, source: placeableSource(wine, location.id) }))
    .filter(({ wine, source }) => source && (!needle || `${wine.name} ${wine.producer} ${wine.vintage}`.toLocaleLowerCase().includes(needle)));
  async function place(wine: Wine, source: StorageAllocation) {
    if (!slot || saving) return;
    setSaving(true); setError("");
    try {
      await api("/api/v1/storage/relocations", { method: "POST", body: JSON.stringify({ wine_id: wine.id, source_allocation_id: source.id, quantity: 1, location_id: location.id, slot_row: slot.row, slot_column: slot.column, slot_front: slot.front }) });
      // Reloaded on the next open: the moved bottle changed the wine's places.
      setSlot(null); setWines(null); setVersion((current) => current + 1);
      await onChanged();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : (it ? "Impossibile collocare la bottiglia" : "Unable to place the bottle"));
    } finally { setSaving(false); }
  }
  const fromLabel = (source: StorageAllocation) => !source.location_id ? (it ? "da collocare" : "unassigned") : source.location_id === location.id ? (it ? "già qui, senza slot" : "already here, no slot") : `${it ? "da" : "from"} ${[source.location_name, source.bin_name].filter(Boolean).join(" · ")}`;
  return <>
    <CellarRack location={location} locale={locale} refreshKey={`${location.bottle_count}-${version}`} selected={slot} onEmptySlot={canWrite ? open : undefined} onMoved={canWrite ? onChanged : undefined} />
    {canWrite && !slot ? <p className="consume-help">{it ? "Tocca uno slot vuoto per metterci una bottiglia, o una bottiglia per spostarla." : "Tap an empty slot to put a bottle in it, or a bottle to move it."}</p> : null}
    {slot ? <section ref={fillerRef} className="cellar-rack-filler" aria-label={it ? "Scegli il vino per lo slot" : "Choose the wine for the slot"}>
      <strong>{slotLabel(slot, locale)}: {it ? "quale vino?" : "which wine?"}</strong>
      <input type="search" value={query} placeholder={it ? "Cerca per nome, produttore o annata" : "Search by name, producer or vintage"} aria-label={it ? "Cerca vino" : "Search wine"} onChange={(event) => setQuery(event.target.value)} />
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {wines === null ? <p className="consume-help">{it ? "Carico i vini…" : "Loading wines…"}</p> : candidates.length ? <ul className="cellar-rack-filler-list">
        {candidates.slice(0, 30).map(({ wine, source }) => <li key={wine.id}><button type="button" className="secondary" disabled={saving} onClick={() => source && void place(wine, source)}>
          <span><strong>{[wine.name, wine.vintage].filter(Boolean).join(" ")}</strong>{wine.producer ? <small>{wine.producer}</small> : null}</span>
          <small>{source ? fromLabel(source) : ""}</small>
        </button></li>)}
      </ul> : <p className="consume-help">{it ? "Nessuna bottiglia senza slot da collocare." : "No bottles without a slot to place."}</p>}
      <div className="form-actions"><button type="button" className="secondary" disabled={saving} onClick={() => setSlot(null)}>{it ? "Annulla" : "Cancel"}</button></div>
    </section> : null}
  </>;
}
