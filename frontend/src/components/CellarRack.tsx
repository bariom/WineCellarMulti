import { useEffect, useState } from "react";
import type { CSSProperties } from "react";

import { api } from "../services/api";
import type { CellarLocation, Locale, RackSlot } from "../types";
import { wineTone } from "./panelSupport";

export type RackSlotKey = { row: number; column: number; front: boolean };

export function slotLabel(slot: RackSlotKey, locale: Locale) {
  const it = locale === "it";
  return slot.front
    ? `${it ? "Fila" : "Row"} ${slot.row} · ${it ? "davanti" : "front"} ${slot.column}`
    : `${it ? "Fila" : "Row"} ${slot.row} · ${it ? "posto" : "slot"} ${slot.column}`;
}

/** Draws a location's rack; with onSelect, free slots can be picked, otherwise placed bottles can be inspected. */
export function CellarRack({ location, locale, onSelect, selected, refreshKey }: {
  location: CellarLocation; locale: Locale; refreshKey?: unknown;
  onSelect?: (slot: RackSlotKey) => void; selected?: RackSlotKey | null;
}) {
  const it = locale === "it";
  const rows = location.rack_rows || 0;
  const columns = location.rack_columns || 0;
  const front = location.rack_front_slots || 0;
  const [slots, setSlots] = useState<RackSlot[]>([]);
  const [inspected, setInspected] = useState<RackSlot | null>(null);
  useEffect(() => {
    void api<RackSlot[]>(`/api/v1/storage/locations/${location.id}/slots`).then(setSlots).catch(() => setSlots([]));
  }, [location.id, refreshKey]);
  if (!rows || !columns) return null;
  const at = (row: number, column: number, isFront: boolean) => slots.find((item) => item.slot_row === row && item.slot_column === column && item.slot_front === isFront);
  const renderSlot = (row: number, column: number, isFront: boolean) => {
    const bottle = at(row, column, isFront);
    const key = { row, column, front: isFront };
    const isSelected = Boolean(selected && selected.row === row && selected.column === column && selected.front === isFront);
    const label = `${slotLabel(key, locale)}${bottle ? ` · ${[bottle.wine_name, bottle.vintage].filter(Boolean).join(" ")}` : ` · ${it ? "libero" : "free"}`}`;
    const style = isFront ? { left: `${((column - 0.5) / front) * 100}%` } as CSSProperties : undefined;
    const interactive = onSelect ? !bottle : Boolean(bottle);
    return <button
      key={`${row}-${column}-${isFront ? "f" : "b"}`}
      type="button"
      className={`cellar-rack-slot${isFront ? " is-front" : ""}${bottle ? ` is-${wineTone(bottle.wine_type)}` : " is-empty"}${isSelected ? " is-selected" : ""}`}
      style={style}
      aria-label={label}
      title={label}
      aria-pressed={onSelect ? isSelected : undefined}
      disabled={!interactive}
      onClick={() => (onSelect ? onSelect(key) : setInspected(bottle || null))}
    />;
  };
  return <div className="cellar-rack-wrap">
    <div className="cellar-rack" style={{ "--rack-columns": columns } as CSSProperties}>
      {Array.from({ length: rows }, (_, index) => index + 1).map((row) => <div className={`cellar-rack-row${front ? " has-front" : ""}`} key={row}>
        <span className="cellar-rack-row-number" aria-hidden="true">{row}</span>
        <div className="cellar-rack-back">{Array.from({ length: columns }, (_, index) => renderSlot(row, index + 1, false))}</div>
        {front ? <div className="cellar-rack-front">{Array.from({ length: front }, (_, index) => renderSlot(row, index + 1, true))}</div> : null}
      </div>)}
    </div>
    {inspected ? <p className="cellar-rack-caption" role="status"><strong>{[inspected.wine_name, inspected.vintage].filter(Boolean).join(" ")}</strong>{inspected.producer ? ` · ${inspected.producer}` : ""} · {slotLabel({ row: inspected.slot_row, column: inspected.slot_column, front: inspected.slot_front }, locale)}</p> : null}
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
