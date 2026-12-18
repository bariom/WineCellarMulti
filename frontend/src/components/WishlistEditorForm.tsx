import type { FormEvent, ReactNode, Ref } from "react";
import { WishlistVintageField } from "./AppUi";
import { grapesSvgIcon } from "./panelSupport";
import { canonicalWineTypes, normalizeWineType } from "../domain/wineTypes";
import { displayValue } from "../i18n";
import type { TranslationKey } from "../i18n";
import type { Locale, WishlistDraft, WishlistList } from "../types";

const canonicalWishlistPriorities = ["High", "Medium", "Low"] as const;
const canonicalWishlistPurposes = ["Drink", "Cellar", "Invest", "Gift", "Compare"] as const;
const canonicalWishlistStatuses = ["Evaluate", "Monitor", "Buy", "GoodPrice", "Skipped"] as const;

function selectOptionsWithCurrent(currentValue: string, canonicalOptions: readonly string[]) {
  const trimmedCurrentValue = currentValue.trim();
  return trimmedCurrentValue && !canonicalOptions.includes(trimmedCurrentValue)
    ? [trimmedCurrentValue, ...canonicalOptions]
    : [...canonicalOptions];
}

function wishlistPrioritySelectOptions(currentPriority: string) {
  return selectOptionsWithCurrent(currentPriority, canonicalWishlistPriorities);
}

function wishlistPurposeSelectOptions(currentPurpose: string) {
  return selectOptionsWithCurrent(currentPurpose, canonicalWishlistPurposes);
}

function wishlistStatusSelectOptions(currentStatus: string) {
  return selectOptionsWithCurrent(currentStatus, canonicalWishlistStatuses);
}

export function wineTypeSelectOptions(currentType: string) {
  const normalizedCurrentType = normalizeWineType(currentType);
  return normalizedCurrentType && !canonicalWineTypes.includes(normalizedCurrentType as (typeof canonicalWineTypes)[number])
    ? [normalizedCurrentType, ...canonicalWineTypes]
    : [...canonicalWineTypes];
}

/** The wishlist add/edit form. Label recognition and catalog suggestions share App state
 * with the wine form, so App renders them and passes them in. */
export function WishlistEditorForm({ draft, setDraft, lists, editing, intent, canGenerate, canWrite, saving, onSubmit, onCancel, onNameChange, nameInputRef, recognition, catalogHelp, t, locale }: {
  draft: WishlistDraft;
  setDraft: (draft: WishlistDraft) => void;
  lists: WishlistList[];
  editing: boolean;
  intent: "save" | "offer";
  canGenerate: boolean;
  canWrite: boolean;
  saving: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  onNameChange: (name: string) => void;
  nameInputRef: Ref<HTMLInputElement>;
  recognition: ReactNode;
  catalogHelp: ReactNode;
  t: (key: TranslationKey) => string;
  locale: Locale;
}) {
  return (
    <form className={`wine-form wishlist-editor-form${editing ? "" : " is-new-entry"}`} onSubmit={onSubmit}>
      <h2>{editing ? t("editWishlist") : intent === "offer" ? (locale === "it" ? "Valuta un’offerta" : "Evaluate an offer") : t("addWishlist")}</h2>
      {!editing ? <p className="wishlist-editor-help">{intent === "offer"
        ? (canGenerate
          ? (locale === "it" ? "Inserisci il vino, l’annata e il prezzo offerto. Al salvataggio l’AI confronta subito l’offerta con il mercato." : "Enter the wine, vintage and offer price. When you save, AI compares the offer with the market right away.")
          : (locale === "it" ? "Inserisci il vino, l’annata e il prezzo offerto. Per il confronto automatico con il mercato servono crediti AI o una chiave OpenAI." : "Enter the wine, vintage and offer price. Automatic market comparison needs AI credits or an OpenAI key."))
        : (locale === "it" ? "Salva un vino da ricordare o provare, anche senza un’offerta. Potrai registrare un assaggio, valutarne l’acquisto o aggiungerlo alla cantina in seguito." : "Save a wine to remember or try, even without an offer. You can record a tasting, evaluate a purchase or add it to your cellar later.")}</p> : null}
      <div className="form-actions wishlist-editor-actions">
        <button type="submit" disabled={saving || !canWrite}>{saving ? t("saving") : editing ? t("saveChanges") : t("createWishlist")}</button>
        <button type="button" className="secondary" onClick={onCancel}>
          {t("cancel")}
        </button>
      </div>
      {recognition}
      <label>
        <span>{t("wishlistList")}</span>
        <select value={draft.wishlist_list_id} onChange={(event) => setDraft({ ...draft, wishlist_list_id: event.target.value })} required disabled={!canWrite}>
          {lists.map((wishlistList) => (
            <option key={wishlistList.id} value={wishlistList.id}>{wishlistList.name}</option>
          ))}
        </select>
      </label>
      <label>
        <span>{t("name")}</span>
        <input ref={nameInputRef} value={draft.name} onChange={(event) => onNameChange(event.target.value)} required disabled={!canWrite} autoComplete="off" />
      </label>
      {catalogHelp}
      <label>
        <span>{t("producer")}</span>
        <input value={draft.producer} onChange={(event) => setDraft({ ...draft, producer: event.target.value })} disabled={!canWrite} />
      </label>
      <div className="form-row wishlist-offer-row">
        <WishlistVintageField value={draft.vintage} onChange={vintage => setDraft({ ...draft, vintage })} disabled={!canWrite} locale={locale} label={t("vintage")} help={t("vintageHelp")} />
        <div className="wishlist-offer-price-fields">
          <label>
            <span>{locale === "it" ? "Prezzo" : "Price"}</span>
            <input type="number" min="0" step="0.01" value={draft.offer_price} onChange={(event) => setDraft({ ...draft, offer_price: event.target.value })} disabled={!canWrite} />
          </label>
          <label>
            <span>{t("currency")}</span>
            <input list="wishlist-currency-options" value={draft.currency} maxLength={3} onChange={(event) => setDraft({ ...draft, currency: event.target.value.toUpperCase() })} disabled={!canWrite} autoComplete="off" />
            <datalist id="wishlist-currency-options">
              {["CHF", "EUR", "USD", "GBP"].map((currency) => <option key={currency} value={currency}>{currency}</option>)}
            </datalist>
          </label>
        </div>
      </div>
      <div className="form-row">
        <label>
          <span>{locale === "it" ? "Prezzo massimo" : "Maximum price"}</span>
          <input type="number" min="0" step="0.01" value={draft.target_price} onChange={(event) => setDraft({ ...draft, target_price: event.target.value })} disabled={!canWrite} />
        </label>
        <label>
          <span>{locale === "it" ? "Capitale da investire" : "Investment budget"}</span>
          <input type="number" min="0" step="0.01" value={draft.investment_amount} onChange={(event) => setDraft({ ...draft, investment_amount: event.target.value })} disabled={!canWrite} />
          <small className="form-hint">{locale === "it" ? "Budget totale previsto per questa voce. Facoltativo." : "Total budget planned for this item. Optional."}</small>
        </label>
      </div>
      <div className="form-row">
        <label>
          <span>{t("format")}</span>
          <input value={draft.format} onChange={(event) => setDraft({ ...draft, format: event.target.value })} disabled={!canWrite} />
        </label>
        <label>
          <span>{t("type")}</span>
          <select value={draft.type} onChange={(event) => setDraft({ ...draft, type: event.target.value })} disabled={!canWrite}>
            <option value="">-</option>
            {wineTypeSelectOptions(draft.type).map((type) => (
              <option key={type} value={type}>
                {displayValue(type, locale, "type")}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="form-row">
        <label>
          <span>{t("region")}</span>
          <input value={draft.region} onChange={(event) => setDraft({ ...draft, region: event.target.value })} disabled={!canWrite} />
        </label>
        <label>
          <span>{t("appellation")}</span>
          <input value={draft.appellation} onChange={(event) => setDraft({ ...draft, appellation: event.target.value })} disabled={!canWrite} />
        </label>
      </div>
      <div className="form-row">
        <label>
          <span>{locale === "it" ? "Paese" : "Country"}</span>
          <input value={draft.country} maxLength={120} onChange={(event) => setDraft({ ...draft, country: event.target.value })} disabled={!canWrite} />
        </label>
        <label>
          <span>{locale === "it" ? "Zona vitivinicola" : "Wine-growing area"}</span>
          <input value={draft.wine_zone} maxLength={120} onChange={(event) => setDraft({ ...draft, wine_zone: event.target.value })} disabled={!canWrite} />
        </label>
      </div>
      <div className="ownership-editor wishlist-grapes-editor">
        <div className="section-heading">
          <h3><i className="dashboard-section-icon" aria-hidden="true">{grapesSvgIcon()}</i>{t("grapes")}</h3>
          <button
            type="button"
            className="secondary compact"
            aria-label={locale === "it" ? "Aggiungi vitigno" : "Add grape"}
            disabled={!canWrite || draft.grapes.length >= 12}
            onClick={() => setDraft({ ...draft, grapes: [...draft.grapes, { name: "", percentage_from: "", percentage_to: "" }] })}
          >
            +
          </button>
        </div>
        {draft.grapes.length ? draft.grapes.map((grape, index) => (
          <div className="grape-edit-row" key={index}>
            <input
              value={grape.name}
              maxLength={120}
              onChange={(event) => setDraft({
                ...draft,
                grapes: draft.grapes.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item),
              })}
              placeholder={t("grapeName")}
              aria-label={t("grapeName")}
              disabled={!canWrite}
            />
            <input
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={grape.percentage_from}
              onChange={(event) => setDraft({
                ...draft,
                grapes: draft.grapes.map((item, itemIndex) => itemIndex === index ? { ...item, percentage_from: event.target.value } : item),
              })}
              placeholder={t("fromPercent")}
              aria-label={t("fromPercent")}
              disabled={!canWrite}
            />
            <input
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={grape.percentage_to}
              onChange={(event) => setDraft({
                ...draft,
                grapes: draft.grapes.map((item, itemIndex) => itemIndex === index ? { ...item, percentage_to: event.target.value } : item),
              })}
              placeholder={t("toPercent")}
              aria-label={t("toPercent")}
              disabled={!canWrite}
            />
            <button
              type="button"
              className="danger compact"
              disabled={!canWrite}
              onClick={() => setDraft({ ...draft, grapes: draft.grapes.filter((_, itemIndex) => itemIndex !== index) })}
            >
              {t("delete")}
            </button>
          </div>
        )) : (
          <p className="empty-state">{locale === "it" ? "Uvaggio non ancora indicato. Aggiungilo a mano, usa “Cerca dati con AI” oppure, dopo il salvataggio, “Uve” nella scheda." : "Blend not set yet. Add it by hand, use “Search wine data with AI” or, once saved, “Grapes” on the wine card."}</p>
        )}
      </div>
      <div className="form-row wishlist-merchant-row">
        <label>
          <span>{t("merchant")}</span>
          <input value={draft.merchant} onChange={(event) => setDraft({ ...draft, merchant: event.target.value })} disabled={!canWrite} />
        </label>
      </div>
      <div className="form-row">
        <label>
          <span>{t("priority")}</span>
          <select value={draft.priority} onChange={(event) => setDraft({ ...draft, priority: event.target.value })} disabled={!canWrite}>
            {wishlistPrioritySelectOptions(draft.priority).map((priority) => (
              <option key={priority} value={priority}>
                {displayValue(priority, locale, "priority")}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t("purpose")}</span>
          <select value={draft.purpose} onChange={(event) => setDraft({ ...draft, purpose: event.target.value })} disabled={!canWrite}>
            {wishlistPurposeSelectOptions(draft.purpose).map((purpose) => (
              <option key={purpose} value={purpose}>
                {displayValue(purpose, locale, "purpose")}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        <span>{t("status")}</span>
        <select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })} disabled={!canWrite}>
          {wishlistStatusSelectOptions(draft.status).map((status) => (
            <option key={status} value={status}>
              {displayValue(status, locale, "status")}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>{t("notes")}</span>
        <textarea value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} rows={3} disabled={!canWrite} />
      </label>
      <label>
        <span>{t("aiContextNote")}</span>
        <textarea value={draft.ai_context_note} onChange={(event) => setDraft({ ...draft, ai_context_note: event.target.value })} rows={3} disabled={!canWrite} />
        <small>{t("aiContextNoteHelp")}</small>
      </label>
    </form>
  );
}
