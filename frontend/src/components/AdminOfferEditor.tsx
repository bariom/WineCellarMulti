import { useState } from "react";
import { api } from "../services/api";
import { vatChoice, vatFromChoice } from "./WishlistOffers";

export type EditableOffer = {
  id: string;
  price: string;
  currency: string;
  market_country: string;
  merchant_name: string;
  url?: string;
  valid_until: string;
  vat_included?: boolean | null;
  special?: boolean;
  source: "community" | "curated";
};

/** Correct an offer already on the market. The wine stays the same: another wine is another offer. */
export default function AdminOfferEditor({ offer, markets, it, onSaved, onCancel }: {
  offer: EditableOffer;
  markets: string[];
  it: boolean;
  onSaved: () => Promise<void> | void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState({
    price: String(Number(offer.price)),
    currency: offer.currency,
    market_country: offer.market_country,
    merchant_name: offer.merchant_name,
    url: offer.url || "",
    valid_until: offer.valid_until,
    vat: vatChoice(offer.vat_included) as string,
    special: Boolean(offer.special),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (field: keyof typeof draft, value: string | boolean) => setDraft((current) => ({ ...current, [field]: value }));
  const ready = Number(draft.price) > 0 && /^[A-Z]{3}$/.test(draft.currency) && draft.merchant_name.trim() && draft.valid_until;
  const marketOptions = markets.includes(draft.market_country) || !draft.market_country ? markets : [draft.market_country, ...markets];

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api(`/api/v1/admin/wine-offers/${offer.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          price: Number(draft.price),
          currency: draft.currency,
          market_country: draft.market_country,
          merchant_name: draft.merchant_name.trim(),
          url: draft.url.trim(),
          valid_until: draft.valid_until,
          vat_included: vatFromChoice(draft.vat),
          ...(offer.source === "curated" ? { special: draft.special } : {}),
        }),
      });
      await onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : it ? "Modifica non riuscita" : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="admin-offer-editor" onSubmit={save} aria-label={it ? "Modifica offerta" : "Edit offer"}>
      <div className="admin-offer-editor-fields">
        <label>
          <span>{it ? "Prezzo" : "Price"}</span>
          <input type="number" inputMode="decimal" min="0.01" step="0.01" required value={draft.price} onChange={(event) => set("price", event.target.value)} />
        </label>
        <label>
          <span>{it ? "Valuta" : "Currency"}</span>
          <input maxLength={3} required value={draft.currency} onChange={(event) => set("currency", event.target.value.toUpperCase())} />
        </label>
        <label>
          <span>{it ? "IVA" : "VAT"}</span>
          <select value={draft.vat} onChange={(event) => set("vat", event.target.value)}>
            <option value="">{it ? "Non indicata" : "Not stated"}</option>
            <option value="yes">{it ? "Inclusa" : "Included"}</option>
            <option value="no">{it ? "Esclusa" : "Excluded"}</option>
          </select>
        </label>
        <label>
          <span>{it ? "Mercato" : "Market"}</span>
          <select value={draft.market_country} onChange={(event) => set("market_country", event.target.value)}>
            {marketOptions.map((code) => <option key={code} value={code}>{code}</option>)}
          </select>
        </label>
        <label className="field-wide">
          <span>{it ? "Enoteca" : "Merchant"}</span>
          <input required maxLength={160} value={draft.merchant_name} onChange={(event) => set("merchant_name", event.target.value)} />
        </label>
        <label>
          <span>{it ? "Fino al" : "Until"}</span>
          <input type="date" required value={draft.valid_until} onChange={(event) => set("valid_until", event.target.value)} />
        </label>
        <label className="field-wide">
          <span>Link</span>
          <input type="url" inputMode="url" maxLength={500} placeholder="https://" value={draft.url} onChange={(event) => set("url", event.target.value)} />
        </label>
      </div>
      {offer.source === "curated" ? (
        <label className="admin-offers-special">
          <input type="checkbox" checked={draft.special} onChange={(event) => set("special", event.target.checked)} />
          <span>
            <strong>{it ? "Offerta speciale Vinaris" : "Vinaris special offer"}</strong>
            <small>{it ? "Enoteca e link nascosti: gli utenti scrivono a info@vinaris.app." : "Merchant and link hidden: users write to info@vinaris.app."}</small>
          </span>
        </label>
      ) : null}
      {error ? <p className="admin-offers-error" role="alert">{error}</p> : null}
      <div className="admin-offer-editor-actions">
        <button type="button" className="secondary compact" disabled={saving} onClick={onCancel}>{it ? "Annulla" : "Cancel"}</button>
        <button type="submit" className="compact" disabled={saving || !ready}>{saving ? (it ? "Salvataggio…" : "Saving…") : (it ? "Salva modifiche" : "Save changes")}</button>
      </div>
    </form>
  );
}
