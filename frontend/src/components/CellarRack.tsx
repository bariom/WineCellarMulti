import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { api } from "../services/api";
import type { CellarLocation, Locale, RackSlot, StorageAllocation, Wine } from "../types";
import { otherExitLabel } from "../domain/stockExits";
import type { OtherExitType } from "../domain/stockExits";
import { wineTone } from "./panelSupport";

// Exits offered from the rack; a co-owner withdrawal needs the full form in the wine detail.
const RACK_EXIT_TYPES: OtherExitType[] = ["complimentary", "breakage", "defective", "returned", "adjustment_out"];
const DOUBLE_TAP_MS = 400;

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

/** One string per shelf, top to bottom: "1" a slot, "0" a gap. Without a shape the rack is a full rectangle. */
export function rackLines(location: CellarLocation): string[] {
  return location.rack_shape?.split("/") ?? Array.from({ length: location.rack_rows || 0 }, () => "1".repeat(location.rack_columns || 0));
}

const slotCount = (line: string) => line.split("1").length - 1;
const longest = (lines: string[]) => Math.max(...lines.map((line) => line.length));

export type RackDirection = "row" | "column";

/** Shelves are centred: on each one from the start down, the slot at most half a place aside. */
function columnBelow(lines: string[], start: RackSlotKey): RackSlotKey[] {
  // Twice the distance from the rack's left edge, so half places stay whole numbers.
  const offset = (line: string, column: number) => 2 * column - line.length;
  const target = offset(lines[start.row - 1], start.column);
  return lines.slice(start.row - 1).flatMap((line, index) => {
    const aside = (column: number) => Math.abs(offset(line, column) - target);
    const near = Array.from(line, (_, place) => place + 1).filter((column) => line[column - 1] === "1" && aside(column) <= 1).sort((a, b) => aside(a) - aside(b) || a - b);
    return near.length ? [{ row: start.row + index, column: near[0], front: false }] : [];
  });
}

/** Mirrors the API: the start slot, then the next free slots along its row or down its column. */
export function planSlots(location: CellarLocation, slots: RackSlot[], start: RackSlotKey, count: number, direction: RackDirection): RackSlotKey[] {
  const lines = rackLines(location);
  const shelf = start.front ? "1".repeat(location.rack_front_slots || 0) : lines[start.row - 1];
  const line = direction === "row"
    ? Array.from(shelf, (_, index) => ({ row: start.row, column: index + 1, front: start.front })).filter((key) => key.column >= start.column && shelf[key.column - 1] === "1")
    : start.front ? lines.slice(start.row - 1).map((_, index) => ({ row: start.row + index, column: start.column, front: true })) : columnBelow(lines, start);
  return line.filter((key) => !slots.some((item) => item.slot_row === key.row && item.slot_column === key.column && item.slot_front === key.front)).slice(0, count);
}

/** Draws a location's rack; with onSelect, free slots can be picked, otherwise placed bottles can be inspected. */
export function CellarRack({ location, locale, onSelect, selected, refreshKey, onEmptySlot, highlightWineId, onMoved, fill }: {
  location: CellarLocation; locale: Locale; refreshKey?: unknown;
  onSelect?: (slot: RackSlotKey) => void; selected?: RackSlotKey | null;
  /** Inspect mode only: an empty slot becomes tappable, to fill it. */
  onEmptySlot?: (slot: RackSlotKey) => void;
  /** Lights this wine's bottles and dims the others. */
  highlightWineId?: string;
  /** Inspect mode only: tap a bottle, then an empty slot, to move it; double-tap it to take it out. Called after either. */
  onMoved?: () => Promise<void> | void;
  /** Pick mode: several bottles from the selected slot, along its row or down its column; reports how many fit. */
  fill?: { count: number; direction: RackDirection; onPlan: (fits: number) => void };
}) {
  const it = locale === "it";
  const lines = rackLines(location);
  const columns = location.rack_columns || 0;
  const front = location.rack_front_slots || 0;
  const [slots, setSlots] = useState<RackSlot[]>([]);
  const [inspected, setInspected] = useState<RackSlot | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState("");
  const [version, setVersion] = useState(0);
  const [exitFor, setExitFor] = useState<RackSlot | null>(null);
  const [exitStep, setExitStep] = useState<"menu" | "other">("menu");
  const [done, setDone] = useState("");
  const lastTap = useRef<{ id: string; at: number } | null>(null);
  useEffect(() => {
    void api<RackSlot[]>(`/api/v1/storage/locations/${location.id}/slots`).then(setSlots).catch(() => setSlots([]));
  }, [location.id, refreshKey, version]);
  // With onMoved, the inspected bottle is also the one picked up to move.
  const picked = onMoved && !onSelect && !exitFor ? inspected : null;
  function openExit(bottle: RackSlot) { setInspected(bottle); setExitFor(bottle); setExitStep("menu"); setMoveError(""); setDone(""); }
  function closeExit() { setExitFor(null); setInspected(null); }
  async function takeOut(kind: "drunk" | "unslot" | OtherExitType) {
    if (!exitFor) return;
    const bottle = exitFor;
    const name = [bottle.wine_name, bottle.vintage].filter(Boolean).join(" ");
    const today = new Date().toISOString().slice(0, 10);
    setMoving(true); setMoveError("");
    try {
      if (kind === "drunk") {
        await api(`/api/v1/wines/${bottle.wine_id}/consume`, { method: "POST", body: JSON.stringify({ quantity: 1, consumed_at: today, storage_allocation_id: bottle.allocation_id }) });
        setDone(it ? `${name} registrata come bevuta: voto e note si aggiungono dal Diario.` : `${name} recorded as drunk: add the rating and notes from the Diary.`);
      } else if (kind === "unslot") {
        await api("/api/v1/storage/relocations", { method: "POST", body: JSON.stringify({ wine_id: bottle.wine_id, source_allocation_id: bottle.allocation_id, quantity: 1, location_id: location.id }) });
        setDone(it ? `${name} tolta dal rack: resta in ${location.name}, senza slot.` : `${name} taken out of the rack: it stays in ${location.name}, without a slot.`);
      } else {
        await api("/api/v1/inventory/movements", { method: "POST", body: JSON.stringify({ wine_id: bottle.wine_id, movement_type: kind, quantity: 1, occurred_on: today, storage_allocation_id: bottle.allocation_id }) });
        setDone(it ? `${name} registrata come «${otherExitLabel(kind, locale).toLowerCase()}».` : `${name} recorded as “${otherExitLabel(kind, locale).toLowerCase()}”.`);
      }
      closeExit(); setVersion((current) => current + 1);
      await onMoved?.();
    } catch (nextError) {
      setMoveError(nextError instanceof Error ? nextError.message : (it ? "Non è stato possibile togliere la bottiglia." : "The bottle could not be taken out."));
    } finally { setMoving(false); }
  }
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
  const plan = selected && fill && fill.count > 1 ? planSlots(location, slots, selected, fill.count, fill.direction) : selected ? [selected] : [];
  const planKey = plan.map((key) => `${key.row}-${key.column}-${key.front}`).join(",");
  useEffect(() => { fill?.onPlan(plan.length); }, [planKey]);
  if (!lines.length || !columns) return null;
  const at = (row: number, column: number, isFront: boolean) => slots.find((item) => item.slot_row === row && item.slot_column === column && item.slot_front === isFront);
  // A free-form shelf is only as wide as its slots, and centred like the drawing in the form.
  const renderRow = (line: string, index: number) => {
    const row = index + 1;
    const first = line.indexOf("1");
    const places = location.rack_shape ? line.slice(first, line.lastIndexOf("1") + 1) : line;
    const style = location.rack_shape ? { "--rack-columns": places.length, "--rack-start": (columns - line.length) / 2 + first } as CSSProperties : undefined;
    return <div className={`cellar-rack-row${front ? " has-front" : ""}`} style={style} key={row}>
      <span className="cellar-rack-row-number" aria-hidden="true">{row}</span>
      <div className="cellar-rack-back">{Array.from(places, (place, offset) => place === "1" ? renderSlot(row, first + offset + 1, false) : <span key={`gap-${offset}`} />)}</div>
      {front ? <div className="cellar-rack-front">{Array.from({ length: front }, (_, offset) => renderSlot(row, offset + 1, true))}</div> : null}
    </div>;
  };
  const renderSlot = (row: number, column: number, isFront: boolean) => {
    const bottle = at(row, column, isFront);
    const key = { row, column, front: isFront };
    const isSelected = plan.some((item) => item.row === row && item.column === column && item.front === isFront)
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
        else if (bottle) {
          const now = Date.now();
          const second = Boolean(onMoved && lastTap.current?.id === bottle.allocation_id && now - lastTap.current.at < DOUBLE_TAP_MS);
          lastTap.current = second ? null : { id: bottle.allocation_id, at: now };
          if (second) { openExit(bottle); return; }
          setMoveError(""); setDone(""); setExitFor(null);
          setInspected(inspected?.allocation_id === bottle.allocation_id ? null : bottle);
        }
        else if (picked) void moveTo(picked, key);
        else { setInspected(null); onEmptySlot?.(key); }
      }}
    >{bottle && shortVintage(bottle.vintage) ? <span className="cellar-rack-vintage" aria-hidden="true">{shortVintage(bottle.vintage)}</span> : null}</button>;
  };
  return <div className="cellar-rack-wrap">
    <div className={`cellar-rack${location.rack_shape ? " is-shaped" : ""}${highlightWineId ? " has-highlight" : ""}${picked ? " is-picking" : ""}`} style={{ "--rack-columns": columns, "--rack-width": columns, "--rack-front": front } as CSSProperties}>
      {/* The tapped bottle's name replaces the title, so it stays next to the rack on a phone. */}
      <div className={`cellar-rack-head${inspected ? " is-inspecting" : ""}${exitFor ? " is-exiting" : ""}`} aria-live="polite">
        {inspected ? <>
          <span className="cellar-rack-head-title"><strong>{[inspected.wine_name, inspected.vintage].filter(Boolean).join(" ")}</strong>{inspected.producer ? <span>{inspected.producer}</span> : null}</span>
          <small>{slotLabel({ row: inspected.slot_row, column: inspected.slot_column, front: inspected.slot_front }, locale)}</small>
          {exitFor ? <div className="cellar-rack-exit" role="group" aria-label={it ? "Cosa è successo a questa bottiglia" : "What happened to this bottle"}>
            {exitStep === "menu" ? <>
              <button type="button" disabled={moving} onClick={() => void takeOut("drunk")}>{it ? "Bevuta" : "Drunk"}</button>
              <button type="button" className="secondary" disabled={moving} onClick={() => setExitStep("other")}>{it ? "Altra uscita" : "Other exit"}</button>
              <button type="button" className="secondary" disabled={moving} onClick={() => void takeOut("unslot")}>{it ? "Togli solo dal rack" : "Only out of the rack"}</button>
            </> : RACK_EXIT_TYPES.map((type) => <button key={type} type="button" className="secondary" disabled={moving} onClick={() => void takeOut(type)}>{otherExitLabel(type, locale)}</button>)}
            <button type="button" className="secondary" disabled={moving} onClick={() => exitStep === "other" ? setExitStep("menu") : closeExit()}>{exitStep === "other" ? (it ? "Indietro" : "Back") : (it ? "Annulla" : "Cancel")}</button>
          </div> : null}
        </> : <><strong>{location.name}</strong><small>{slots.length} / {lines.reduce((total, line) => total + slotCount(line) + front, 0)} {it ? "posti" : "slots"}</small></>}
      </div>
      {lines.map(renderRow)}
    </div>
    {picked ? <p className="cellar-rack-caption"><span className="cellar-rack-move-hint">{moving ? (it ? "Sposto…" : "Moving…") : (it ? "Tocca uno slot vuoto per spostarla." : "Tap an empty slot to move it.")}</span>{" "}<button type="button" className="secondary compact" disabled={moving} onClick={() => openExit(picked)}>{it ? "Togli…" : "Take out…"}</button>{" "}<button type="button" className="secondary compact" disabled={moving} onClick={() => setInspected(null)}>{it ? "Annulla" : "Cancel"}</button></p> : null}
    {done ? <p className="cellar-rack-caption" role="status">{done}</p> : null}
    {moveError ? <p className="form-error" role="alert">{moveError}</p> : null}
    {front ? <p className="consume-help">{it ? "Le bottiglie davanti sono più grandi e coprono in parte quelle dietro." : "Front bottles are larger and partly cover the ones behind."}</p> : null}
    <ul className="cellar-rack-legend" aria-label={it ? "Legenda" : "Legend"}>
      {(["red", "white", "rose", "sparkling", ...(slots.some((slot) => ["sweet", "other"].includes(wineTone(slot.wine_type))) ? ["sweet"] : [])] as const).map((tone) => <li key={tone}><span className={`cellar-rack-dot is-${tone}`} />{({ red: it ? "Rosso" : "Red", white: it ? "Bianco" : "White", rose: "Rosé", sparkling: it ? "Bollicine" : "Sparkling", sweet: it ? "Dolce e altri" : "Sweet and other" })[tone]}</li>)}
    </ul>
  </div>;
}

export function RackLayoutForm({ location, locale, onSave, onCancel }: {
  location: CellarLocation; locale: Locale;
  onSave: (layout: { rack_rows: number | null; rack_columns: number | null; rack_front_slots: number; rack_shape: string | null }) => Promise<void>;
  onCancel: () => void;
}) {
  const it = locale === "it";
  const [rows, setRows] = useState(String(location.rack_rows || 6));
  const [columns, setColumns] = useState(String(location.rack_columns || 6));
  const [front, setFront] = useState(String(location.rack_front_slots || 0));
  // The drawn shelves of a free-form rack; null until one is touched: the drawing then follows the numbers.
  const [drawn, setDrawn] = useState<string[] | null>(location.rack_shape?.split("/") ?? null);
  const [free, setFree] = useState(Boolean(location.rack_shape));
  const [saving, setSaving] = useState(false);
  const clamp = (value: string, min: number) => Math.min(30, Math.max(min, Math.round(Number(value) || 0)));
  // A shelf added at the bottom copies the last one.
  const lines = Array.from({ length: clamp(rows, 1) }, (_, index) => drawn?.[index] ?? drawn?.[drawn.length - 1] ?? "1".repeat(clamp(columns, 1)));
  // Shelves beyond a number still being typed stay in the drawing.
  const changeShelf = (index: number, line: string) => setDrawn([...lines.slice(0, index), line, ...lines.slice(index + 1), ...(drawn || []).slice(lines.length)]);
  const shelfLabel = (index: number) => `${it ? "Fila" : "Row"} ${index + 1}`;
  function chooseFree(next: boolean) {
    if (!next && drawn) setColumns(String(longest(lines)));
    setFree(next);
  }
  async function save(layout: Parameters<typeof onSave>[0]) { setSaving(true); try { await onSave(layout); } finally { setSaving(false); } }
  return <form className="cellar-rack-form" onSubmit={(event) => { event.preventDefault(); void save({ rack_rows: lines.length, rack_columns: free ? longest(lines) : clamp(columns, 1), rack_front_slots: clamp(front, 0), rack_shape: free ? lines.join("/") : null }); }}>
    <div className="storage-move-direction" role="radiogroup" aria-label={it ? "Forma del rack" : "Rack shape"}>
      <span>{it ? "Forma" : "Shape"}</span>
      {[false, true].map((value) => <label key={String(value)} className={free === value ? "is-active" : ""}><input type="radio" name={`rack-shape-${location.id}`} checked={free === value} onChange={() => chooseFree(value)} /><span>{value ? (it ? "Libera" : "Free-form") : (it ? "Rettangolare" : "Rectangular")}</span></label>)}
    </div>
    <label><span>{it ? "Ripiani" : "Shelves"}</span><input type="number" min="1" max="30" value={rows} onChange={(event) => setRows(event.target.value)} required /></label>
    {free ? null : <label><span>{it ? "Bottiglie per ripiano" : "Bottles per shelf"}</span><input type="number" min="1" max="30" value={columns} onChange={(event) => setColumns(event.target.value)} required /></label>}
    <label><span>{it ? "Extra davanti" : "Extra in front"}</span><input type="number" min="0" max="30" value={front} onChange={(event) => setFront(event.target.value)} /></label>
    <p className="consume-help">{it ? "Extra davanti: bottiglie che entrano davanti a quelle già nel ripiano (es. 6 + 2 = 8 per ripiano)." : "Extra in front: bottles that fit in front of those already on the shelf (e.g. 6 + 2 = 8 per shelf)."}</p>
    {free ? <div className="cellar-rack-shape">
      <div className="cellar-rack-shape-drawing" style={{ "--rack-width": longest(lines) } as CSSProperties} role="group" aria-label={it ? "Disegno del rack" : "Rack drawing"}>
        {lines.map((line, index) => <div key={index}>{Array.from(line, (place, offset) => {
          const isSlot = place === "1";
          return <button key={offset} type="button" aria-pressed={isSlot} aria-label={slotLabel({ row: index + 1, column: offset + 1, front: false }, locale)} disabled={isSlot && slotCount(line) === 1} onClick={() => changeShelf(index, `${line.slice(0, offset)}${isSlot ? "0" : "1"}${line.slice(offset + 1)}`)} />;
        })}</div>)}
      </div>
      <p className="consume-help">{it ? "Tocca un posto per toglierlo, ritoccalo per rimetterlo. I ripiani sono centrati: 5 bottiglie sopra 6 si sfalsano di mezzo posto." : "Tap a place to remove it, tap it again to put it back. Shelves are centred: 5 bottles above 6 are staggered by half a place."}</p>
      <ul className="cellar-rack-shape-shelves">{lines.map((line, index) => <li key={index}>
        <span>{shelfLabel(index)}</span>
        <div className="storage-stepper" role="group" aria-label={`${shelfLabel(index)}: ${it ? "bottiglie" : "bottles"}`}>
          <button type="button" className="secondary" aria-label={`${shelfLabel(index)}: ${it ? "una in meno" : "one fewer"}`} disabled={slotCount(line) <= 1} onClick={() => changeShelf(index, line.replace(/10*$/, ""))}>−</button>
          <output aria-live="polite">{slotCount(line)}</output>
          <button type="button" className="secondary" aria-label={`${shelfLabel(index)}: ${it ? "una in più" : "one more"}`} disabled={line.length >= 30} onClick={() => changeShelf(index, `${line}1`)}>+</button>
        </div>
      </li>)}</ul>
    </div> : null}
    <div className="form-actions">
      {location.rack_rows ? <button type="button" className="danger compact" disabled={saving} onClick={() => void save({ rack_rows: null, rack_columns: null, rack_front_slots: 0, rack_shape: null })}>{it ? "Rimuovi rack" : "Remove rack"}</button> : null}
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

export function slotsShortMessage(fits: number, direction: RackDirection, locale: Locale) {
  return locale === "it"
    ? `Da questo slot ${fits === 1 ? "c'è solo 1 posto libero" : `ci sono solo ${fits} posti liberi`} ${direction === "row" ? "nella fila" : "nella colonna"}: scegli un altro slot, l'altra direzione o meno bottiglie.`
    : `Only ${fits} free ${fits === 1 ? "slot" : "slots"} from here ${direction === "row" ? "along the row" : "down the column"}: pick another slot, the other direction or fewer bottles.`;
}

/** Pills to choose where the bottles after the first go: along the row or down the column. */
export function RackDirectionPicker({ count, direction, locale, onChange }: { count: number; direction: RackDirection; locale: Locale; onChange: (next: RackDirection) => void }) {
  const it = locale === "it";
  return <div className="storage-move-direction" role="radiogroup" aria-label={it ? "Dove mettere le altre bottiglie" : "Where the other bottles go"}>
    <span>{it ? `Le altre ${count - 1}` : `The other ${count - 1}`}</span>
    {(["row", "column"] as const).map((value) => <label key={value} className={direction === value ? "is-active" : ""}><input type="radio" name="slot-direction" checked={direction === value} onChange={() => onChange(value)} /><span>{value === "row" ? (it ? "In orizzontale" : "Across the row") : (it ? "In verticale" : "Down the column")}</span></label>)}
  </div>;
}

/** The rack in settings: tap an empty slot, pick a wine, and its bottles fill that slot and the free ones after it. */
export function RackFiller({ location, locale, canWrite, onChanged }: {
  location: CellarLocation; locale: Locale; canWrite: boolean; onChanged: () => Promise<void> | void;
}) {
  const it = locale === "it";
  const [slot, setSlot] = useState<RackSlotKey | null>(null);
  const [count, setCount] = useState(1);
  const [direction, setDirection] = useState<RackDirection>("row");
  const [fits, setFits] = useState(1);
  const [wines, setWines] = useState<Wine[] | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const fillerRef = useRef<HTMLElement>(null);
  // On a phone the picker opens below the rack, out of sight.
  useEffect(() => { if (slot) fillerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [slot]);
  function open(next: RackSlotKey) {
    setSlot(next); setError(""); setQuery(""); setCount(1);
    if (!wines) void api<Wine[]>("/api/v1/wines").then(setWines).catch(() => setWines([]));
  }
  const needle = query.trim().toLocaleLowerCase();
  const placeable = (wines || []).map((wine) => ({ wine, source: placeableSource(wine, location.id) }));
  // The API places at most 30 bottles in one go.
  const maxCount = Math.min(30, Math.max(1, ...placeable.map(({ source }) => source?.quantity || 0)));
  const short = count > 1 && fits < count;
  const candidates = placeable
    .filter(({ wine, source }) => source && source.quantity >= count && (!needle || `${wine.name} ${wine.producer} ${wine.vintage}`.toLocaleLowerCase().includes(needle)));
  async function place(wine: Wine, source: StorageAllocation) {
    if (!slot || saving || short) return;
    setSaving(true); setError("");
    try {
      await api("/api/v1/storage/relocations", { method: "POST", body: JSON.stringify({ wine_id: wine.id, source_allocation_id: source.id, quantity: count, location_id: location.id, slot_row: slot.row, slot_column: slot.column, slot_front: slot.front, slot_direction: count > 1 ? direction : null }) });
      // Reloaded on the next open: the moved bottle changed the wine's places.
      setSlot(null); setWines(null); setVersion((current) => current + 1);
      await onChanged();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : (it ? "Impossibile collocare la bottiglia" : "Unable to place the bottle"));
    } finally { setSaving(false); }
  }
  const fromLabel = (source: StorageAllocation) => !source.location_id ? (it ? "da collocare" : "unassigned") : source.location_id === location.id ? (it ? "già qui, senza slot" : "already here, no slot") : `${it ? "da" : "from"} ${[source.location_name, source.bin_name].filter(Boolean).join(" · ")}`;
  return <>
    <CellarRack location={location} locale={locale} refreshKey={`${location.bottle_count}-${version}`} selected={slot} fill={slot ? { count, direction, onPlan: setFits } : undefined} onEmptySlot={canWrite ? open : undefined} onMoved={canWrite ? onChanged : undefined} />
    {canWrite && !slot ? <p className="consume-help">{it ? "Tocca uno slot vuoto per metterci una bottiglia, o una bottiglia per spostarla; toccala due volte per toglierla." : "Tap an empty slot to put a bottle in it, or a bottle to move it; double-tap it to take it out."}</p> : null}
    {slot ? <section ref={fillerRef} className="cellar-rack-filler" aria-label={it ? "Scegli il vino per lo slot" : "Choose the wine for the slot"}>
      <strong>{slotLabel(slot, locale)}: {it ? "quale vino?" : "which wine?"}</strong>
      {maxCount > 1 ? <div className="storage-move-count">
        <span>{it ? "Quante bottiglie" : "How many bottles"}</span>
        <div className="storage-stepper" role="group" aria-label={it ? "Bottiglie da collocare" : "Bottles to place"}>
          <button type="button" className="secondary" aria-label={it ? "Una in meno" : "One fewer"} disabled={count <= 1} onClick={() => setCount(count - 1)}>−</button>
          <input type="number" min="1" max={maxCount} value={count} aria-label={it ? "Bottiglie da collocare" : "Bottles to place"} onChange={(event) => setCount(Math.min(Math.max(Number(event.target.value) || 1, 1), maxCount))} />
          <button type="button" className="secondary" aria-label={it ? "Una in più" : "One more"} disabled={count >= maxCount} onClick={() => setCount(count + 1)}>+</button>
        </div>
      </div> : null}
      {count > 1 ? <RackDirectionPicker count={count} direction={direction} locale={locale} onChange={setDirection} /> : null}
      {short ? <p className="form-error" role="alert">{slotsShortMessage(fits, direction, locale)}</p> : null}
      <input type="search" value={query} placeholder={it ? "Cerca per nome, produttore o annata" : "Search by name, producer or vintage"} aria-label={it ? "Cerca vino" : "Search wine"} onChange={(event) => setQuery(event.target.value)} />
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {wines === null ? <p className="consume-help">{it ? "Carico i vini…" : "Loading wines…"}</p> : candidates.length ? <ul className="cellar-rack-filler-list">
        {candidates.slice(0, 30).map(({ wine, source }) => <li key={wine.id}><button type="button" className="secondary" disabled={saving || short} onClick={() => source && void place(wine, source)}>
          <span><strong>{[wine.name, wine.vintage].filter(Boolean).join(" ")}</strong>{wine.producer ? <small>{wine.producer}</small> : null}</span>
          <small>{source ? `${fromLabel(source)} · ${source.quantity} ${it ? "bott." : "btl."}` : ""}</small>
        </button></li>)}
      </ul> : <p className="consume-help">{count > 1 ? (it ? `Nessun vino con ${count} bottiglie senza slot.` : `No wine with ${count} bottles without a slot.`) : (it ? "Nessuna bottiglia senza slot da collocare." : "No bottles without a slot to place.")}</p>}
      <div className="form-actions"><button type="button" className="secondary" disabled={saving} onClick={() => setSlot(null)}>{it ? "Annulla" : "Cancel"}</button></div>
    </section> : null}
  </>;
}
