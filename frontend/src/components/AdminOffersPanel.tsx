import { useEffect, useState } from "react";
import { api } from "../services/api";
import type { Locale } from "../types";
import { ButtonBusyContent } from "./AppUi";
import { formatDisplayDate } from "./panelSupport";
import { offerMoney, vatChoice, vatFromChoice, vatLabel } from "./WishlistOffers";
import AdminOfferEditor from "./AdminOfferEditor";
import AdminOffersAiProgress, { completionRunning, sensoryRunning } from "./AdminOffersAiProgress";
import type { CompletionJob, SensoryProgress } from "./AdminOffersAiProgress";
import "./AdminOffersPanel.css";

type Row = {
  key: string;
  name: string;
  producer: string;
  vintage: string;
  format: string;
  type: string;
  region: string;
  appellation: string;
  country: string;
  price: string;
  currency: string;
  url: string;
  valid_until: string;
  /** VAT in the price: "yes", "no", or "" when the list does not say. */
  vat: string;
};

type Extraction = {
  merchant_name: string;
  rows: Array<Omit<Row, "key" | "price" | "valid_until" | "vat"> & { price: string | null; valid_until: string | null; vat_included?: boolean | null }>;
  warnings: string[];
};

type PublishedOffer = {
  id: string;
  name: string;
  producer: string;
  vintage: string;
  format: string;
  price: string;
  currency: string;
  merchant_name: string;
  url?: string;
  valid_until: string;
  vat_included?: boolean | null;
  special?: boolean;
  source: "community" | "curated";
  sold_out: boolean;
  market_country: string;
};

type Enrichment = {
  wines: number;
  in_catalog: number;
  missing_grapes_or_country: number;
  missing_sensory_profile: number;
  completion_running: boolean;
  completion?: CompletionJob | null;
  sensory?: SensoryProgress | null;
};

type DraftRow = Extraction["rows"][number];

type InboxMessage = {
  id: string;
  sender: string;
  subject: string;
  received_at: string | null;
  status: "processing" | "ignored" | "review" | "empty" | "failed" | "published" | "dismissed";
  merchant_name: string;
  market_country: string;
  sender_verified: boolean;
  drafts: DraftRow[];
  warnings: string[];
  error: string;
  created_at: string;
};

type Sender = { id: string; sender: string; merchant_name: string; market_country: string };

type Inbox = { configured: boolean; folder: string; messages: InboxMessage[]; senders: Sender[] };

const MARKETS = ["CH", "IT", "FR", "DE", "AT"];

const STATUS_LABELS: Record<InboxMessage["status"], [string, string]> = {
  processing: ["In lettura", "Being read"],
  ignored: ["Mittente non ammesso", "Sender not allowed"],
  review: ["Da rivedere", "To review"],
  empty: ["Nessun vino trovato", "No wine found"],
  failed: ["Lettura non riuscita", "Could not be read"],
  published: ["Pubblicata", "Published"],
  dismissed: ["Scartata", "Dismissed"],
};

const senderDomain = (address: string) => (address.includes("@") ? `@${address.split("@").pop()}` : address);

function isoInDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const rowReady = (row: Row) => Boolean(row.name.trim() && row.producer.trim() && row.vintage.trim() && Number(row.price) > 0 && /^[A-Z]{3}$/.test(row.currency) && row.valid_until);

/** App admins publish a merchant's offers for any wine, enrich the catalog and moderate offers. */
export default function AdminOffersPanel({ locale }: { locale: Locale }) {
  const it = locale === "it";
  const [market, setMarket] = useState("CH");
  const [merchant, setMerchant] = useState("");
  const [special, setSpecial] = useState(false);
  const [editing, setEditing] = useState("");
  const [validUntil, setValidUntil] = useState(isoInDays(7));
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [published, setPublished] = useState<PublishedOffer[]>([]);
  const [enrichment, setEnrichment] = useState<Enrichment | null>(null);
  const [budget, setBudget] = useState("5");
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [reviewing, setReviewing] = useState<InboxMessage | null>(null);
  const [senderDraft, setSenderDraft] = useState({ sender: "", merchant_name: "", market_country: "CH" });

  async function reload() {
    const [offers, status, mail] = await Promise.all([
      api<PublishedOffer[]>("/api/v1/admin/wine-offers").catch(() => []),
      api<Enrichment>("/api/v1/admin/wine-offers/enrichment").catch(() => null),
      api<Inbox>("/api/v1/admin/wine-offers/inbox").catch(() => null),
    ]);
    setPublished(Array.isArray(offers) ? offers : []);
    setEnrichment(status && typeof status === "object" && "wines" in status ? status : null);
    setInbox(mail && typeof mail === "object" && "messages" in mail ? mail : null);
  }

  useEffect(() => { void reload(); }, []);

  // While an AI step runs, follow it live; when it ends, refresh the counts and the offers.
  const aiRunning = Boolean(enrichment && (completionRunning(enrichment.completion) || sensoryRunning(enrichment.sensory)));
  useEffect(() => {
    if (!aiRunning) return;
    let active = true;
    const timer = window.setInterval(() => {
      void api<Enrichment>("/api/v1/admin/wine-offers/enrichment").then((next) => {
        if (!active || !next || typeof next !== "object" || !("wines" in next)) return;
        setEnrichment(next);
        if (!completionRunning(next.completion) && !sensoryRunning(next.sensory)) void reload();
      }).catch(() => undefined);
    }, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [aiRunning]);

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : it ? "Operazione non riuscita" : "Something went wrong");
    } finally {
      setBusy("");
    }
  }

  const toRows = (drafts: DraftRow[]) => drafts.map(({ vat_included, ...row }, index) => ({
    ...row,
    vat: vatChoice(vat_included),
    key: `${Date.now()}-${index}`,
    price: row.price ? String(Number(row.price)) : "",
    currency: row.currency || "CHF",
    valid_until: row.valid_until || validUntil,
  }));

  const read = () => run("read", async () => {
    const result = await api<Extraction>("/api/v1/admin/wine-offers/extract", { method: "POST", body: JSON.stringify({ text, locale }) });
    setReviewing(null);
    if (result.merchant_name && !merchant.trim()) setMerchant(result.merchant_name);
    setRows(toRows(result.rows));
    setWarnings(result.warnings);
    if (!result.rows.length) setMessage(it ? "Nessun vino trovato nel testo." : "No wine found in the text.");
  });

  function review(mail: InboxMessage) {
    setReviewing(mail);
    setMarket(mail.market_country || "CH");
    setMerchant(mail.merchant_name);
    setRows(toRows(mail.drafts));
    setWarnings(mail.warnings);
    setMessage("");
    setError("");
    window.requestAnimationFrame(() => document.getElementById("admin-offers-review")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  const checkMail = () => run("check", async () => {
    await api("/api/v1/admin/wine-offers/inbox/check", { method: "POST" });
    setMessage(it ? "Controllo della casella avviato: le newsletter appaiono qui tra qualche minuto." : "Mailbox check started: newsletters appear here in a few minutes.");
  });

  const dismiss = (mail: InboxMessage) => run(`dismiss-${mail.id}`, async () => {
    await api(`/api/v1/admin/wine-offers/inbox/${mail.id}/dismiss`, { method: "POST" });
    if (reviewing?.id === mail.id) {
      setReviewing(null);
      setRows([]);
      setWarnings([]);
    }
    await reload();
  });

  const allowSender = () => run("sender", async () => {
    await api("/api/v1/admin/wine-offers/inbox/senders", { method: "POST", body: JSON.stringify({ ...senderDraft, sender: senderDraft.sender.trim(), merchant_name: senderDraft.merchant_name.trim() }) });
    setSenderDraft({ sender: "", merchant_name: "", market_country: senderDraft.market_country });
    setMessage(it ? "Enoteca ammessa. Per rileggere una newsletter già archiviata, riportala nella cartella in Outlook." : "Merchant allowed. To read a newsletter filed away before, move it back to the folder in Outlook.");
    await reload();
  });

  const publish = () => run("publish", async () => {
    const ready = rows.filter(rowReady);
    const result = await api<{ published: number }>("/api/v1/admin/wine-offers", {
      method: "POST",
      body: JSON.stringify({
        market_country: market,
        merchant_name: merchant.trim(),
        rows: ready.map(({ key: _key, price, vat, ...row }) => ({ ...row, price: Number(price), vat_included: vatFromChoice(vat) })),
        inbox_message_id: reviewing?.id,
        special,
      }),
    });
    setReviewing(null);
    setSpecial(false);
    setRows((current) => current.filter((row) => !rowReady(row)));
    setText("");
    setWarnings([]);
    setMessage(it ? `${result.published} offerte pubblicate.` : `${result.published} offers published.`);
    await reload();
  });

  const update = (key: string, field: keyof Row, value: string) => setRows((current) => current.map((row) => row.key === key ? { ...row, [field]: value } : row));
  const readyCount = rows.filter(rowReady).length;
  const toReview = inbox?.messages.filter((mail) => mail.status === "review") ?? [];
  const others = inbox?.messages.filter((mail) => mail.status !== "review") ?? [];
  const mailDate = (mail: InboxMessage) => formatDisplayDate((mail.received_at || mail.created_at).slice(0, 10));
  const subjectOf = (mail: InboxMessage) => mail.subject || (it ? "(senza oggetto)" : "(no subject)");

  return (
    <section className="admin-offers" aria-labelledby="admin-offers-title">
      <header>
        <p className="eyebrow">{it ? "Offerte sul mercato" : "Market offers"}</p>
        <h2 id="admin-offers-title">{it ? "Pubblica le offerte di un'enoteca" : "Publish a merchant's offers"}</h2>
        <p>{it ? "Incolla una newsletter o un listino: l'AI elenca vini e prezzi, tu controlli e pubblichi. I vini nuovi entrano nel catalogo condiviso." : "Paste a newsletter or price list: the AI lists wines and prices, you check and publish. New wines join the shared catalog."}</p>
      </header>

      {inbox ? (
        <section className="admin-offers-inbox" aria-labelledby="admin-offers-inbox-title">
          <div className="admin-offers-inbox-head">
            <div>
              <h3 id="admin-offers-inbox-title">{it ? "Posta offerte" : "Offer mail"}</h3>
              <p>{inbox.configured
                ? (it ? `Le newsletter delle enoteche ammesse, archiviate nella cartella «${inbox.folder}», vengono lette due volte al giorno. Tu rivedi e pubblichi.` : `Newsletters from allowed merchants, filed in the "${inbox.folder}" folder, are read twice a day. You review and publish.`)
                : (it ? "Casella non ancora collegata sul server: vedi docs/OFFER_MAIL.md." : "Mailbox not yet connected on the server: see docs/OFFER_MAIL.md.")}</p>
            </div>
            <button type="button" className="secondary compact" disabled={Boolean(busy) || !inbox.configured} onClick={() => void checkMail()}>
              <ButtonBusyContent busy={busy === "check"} idleLabel={it ? "Controlla ora" : "Check now"} busyLabel={it ? "Controllo…" : "Checking…"} />
            </button>
          </div>

          {toReview.length ? (
            <ul className="admin-offers-mail-list">
              {toReview.map((mail) => (
                <li key={mail.id} className={reviewing?.id === mail.id ? "is-current" : ""}>
                  <div>
                    <strong>{subjectOf(mail)}</strong>
                    <small>{[mail.merchant_name, mailDate(mail), it ? `${mail.drafts.length} vini` : `${mail.drafts.length} wines`].join(" · ")}</small>
                    <small className={mail.sender_verified ? "is-verified" : "is-unverified"}>
                      {mail.sender_verified ? (it ? `Mittente verificato · ${mail.sender}` : `Verified sender · ${mail.sender}`) : (it ? `Mittente non verificato · ${mail.sender}` : `Unverified sender · ${mail.sender}`)}
                    </small>
                  </div>
                  <div className="admin-offers-mail-actions">
                    <button type="button" className="compact" disabled={Boolean(busy)} onClick={() => review(mail)}>{it ? "Rivedi" : "Review"}</button>
                    <button type="button" className="secondary compact" disabled={Boolean(busy)} onClick={() => void dismiss(mail)}>{it ? "Scarta" : "Dismiss"}</button>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="admin-offers-mail-empty">{it ? "Nessuna newsletter da rivedere." : "No newsletter to review."}</p>}

          {others.length ? (
            <details className="admin-offers-mail-more">
              <summary>{it ? `Altri messaggi (${others.length})` : `Other messages (${others.length})`}</summary>
              <ul className="admin-offers-mail-list is-compact">
                {others.map((mail) => (
                  <li key={mail.id}>
                    <div>
                      <strong>{subjectOf(mail)}</strong>
                      <small>{[mail.sender, mailDate(mail), STATUS_LABELS[mail.status]?.[it ? 0 : 1] ?? mail.status, mail.error].filter(Boolean).join(" · ")}</small>
                    </div>
                    {mail.status === "ignored" ? (
                      <button type="button" className="secondary compact" onClick={() => setSenderDraft({ ...senderDraft, sender: senderDomain(mail.sender) })}>{it ? "Ammetti mittente" : "Allow sender"}</button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <details className="admin-offers-senders" open={!inbox.senders.length || Boolean(senderDraft.sender)}>
            <summary>{it ? `Enoteche ammesse (${inbox.senders.length})` : `Allowed merchants (${inbox.senders.length})`}</summary>
            <p>{it ? "Solo la posta di questi mittenti viene letta dall'AI; il resto viene archiviato senza leggerlo." : "Only mail from these senders is read by the AI; the rest is filed away unread."}</p>
            {inbox.senders.length ? (
              <ul className="admin-offers-mail-list is-compact">
                {inbox.senders.map((sender) => (
                  <li key={sender.id}>
                    <div>
                      <strong>{sender.merchant_name}</strong>
                      <small>{`${sender.sender} · ${sender.market_country}`}</small>
                    </div>
                    <button type="button" className="danger compact" disabled={Boolean(busy)} onClick={() => void run(`sender-${sender.id}`, async () => {
                      await api(`/api/v1/admin/wine-offers/inbox/senders/${sender.id}`, { method: "DELETE" });
                      await reload();
                    })}>{it ? "Rimuovi" : "Remove"}</button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="admin-offers-sender-form">
              <label>
                <span>{it ? "Indirizzo o @dominio" : "Address or @domain"}</span>
                <input value={senderDraft.sender} maxLength={254} placeholder="@enoteca.ch" onChange={(event) => setSenderDraft({ ...senderDraft, sender: event.target.value })} />
              </label>
              <label>
                <span>{it ? "Nome enoteca" : "Merchant name"}</span>
                <input value={senderDraft.merchant_name} maxLength={160} onChange={(event) => setSenderDraft({ ...senderDraft, merchant_name: event.target.value })} />
              </label>
              <label>
                <span>{it ? "Mercato dell'enoteca" : "Merchant's market"}</span>
                <select value={senderDraft.market_country} onChange={(event) => setSenderDraft({ ...senderDraft, market_country: event.target.value })}>
                  {MARKETS.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </label>
              <button type="button" className="secondary compact" disabled={Boolean(busy) || senderDraft.sender.trim().length < 3 || !senderDraft.merchant_name.trim()} onClick={() => void allowSender()}>{it ? "Ammetti" : "Allow"}</button>
            </div>
          </details>
        </section>
      ) : null}

      <div className="admin-offers-source">
        <label>
          <span>{it ? "Mercato" : "Market"}</span>
          <select value={market} onChange={(event) => setMarket(event.target.value)}>
            {MARKETS.map((code) => <option key={code} value={code}>{code}</option>)}
          </select>
        </label>
        <label>
          <span>{it ? "Enoteca" : "Merchant"}</span>
          <input value={merchant} maxLength={160} onChange={(event) => setMerchant(event.target.value)} />
        </label>
        <label>
          <span>{it ? "Validità predefinita" : "Default end date"}</span>
          <input type="date" value={validUntil} onChange={(event) => setValidUntil(event.target.value)} />
        </label>
        <label className="admin-offers-text">
          <span>{it ? "Testo dell'offerta" : "Offer text"}</span>
          <textarea rows={7} maxLength={8000} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        <button type="button" className="secondary" disabled={Boolean(busy) || text.trim().length < 10} onClick={() => void read()}>
          <ButtonBusyContent busy={busy === "read"} idleLabel={it ? "Leggi con AI" : "Read with AI"} busyLabel={it ? "Lettura in corso…" : "Reading…"} ai />
        </button>
      </div>

      {warnings.length ? <ul className="admin-offers-warnings">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}

      {rows.length ? (
        <div className="admin-offers-review" id="admin-offers-review">
          <h3>{it ? `Da controllare: ${rows.length} vini` : `To check: ${rows.length} wines`}</h3>
          {reviewing ? <p className="admin-offers-review-source">{it ? `Dalla newsletter «${subjectOf(reviewing)}» · ${reviewing.sender}` : `From the newsletter "${subjectOf(reviewing)}" · ${reviewing.sender}`}</p> : null}
          <ol>
            {rows.map((row) => (
              <li key={row.key} className={rowReady(row) ? "" : "is-incomplete"}>
                <div className="admin-offers-row-fields">
                  {([
                    ["producer", it ? "Produttore" : "Producer"],
                    ["name", it ? "Vino" : "Wine"],
                    ["vintage", it ? "Annata" : "Vintage"],
                    ["format", it ? "Formato" : "Format"],
                    ["type", it ? "Tipologia" : "Type"],
                    ["region", it ? "Regione" : "Region"],
                    ["appellation", it ? "Denominazione" : "Appellation"],
                    ["country", it ? "Paese" : "Country"],
                    ["price", it ? "Prezzo" : "Price"],
                    ["currency", it ? "Valuta" : "Currency"],
                    ["valid_until", it ? "Fino al" : "Until"],
                    ["url", "Link"],
                  ] as Array<[keyof Row, string]>).map(([field, label]) => (
                    <label key={field} className={`field-${field}`}>
                      <span>{label}</span>
                      <input
                        type={field === "price" ? "number" : field === "valid_until" ? "date" : "text"}
                        step={field === "price" ? "0.01" : undefined}
                        value={row[field]}
                        onChange={(event) => update(row.key, field, field === "currency" ? event.target.value.toUpperCase() : event.target.value)}
                      />
                    </label>
                  ))}
                  <label className="field-vat">
                    <span>{it ? "IVA" : "VAT"}</span>
                    <select value={row.vat} onChange={(event) => update(row.key, "vat", event.target.value)}>
                      <option value="">{it ? "Non indicata" : "Not stated"}</option>
                      <option value="yes">{it ? "Inclusa" : "Included"}</option>
                      <option value="no">{it ? "Esclusa" : "Excluded"}</option>
                    </select>
                  </label>
                </div>
                <div className="admin-offers-row-foot">
                  {!rowReady(row) ? <small>{it ? "Mancano produttore, annata, prezzo, valuta o data." : "Producer, vintage, price, currency or date missing."}</small> : <small>{[offerMoney(row.price, row.currency, locale), vatLabel(vatFromChoice(row.vat), locale)].filter(Boolean).join(" · ")}</small>}
                  <button type="button" className="secondary compact" onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}>{it ? "Escludi" : "Leave out"}</button>
                </div>
              </li>
            ))}
          </ol>
          <label className="admin-offers-special">
            <input type="checkbox" checked={special} onChange={(event) => setSpecial(event.target.checked)} />
            <span>
              <strong>{it ? "Offerta speciale Vinaris" : "Vinaris special offer"}</strong>
              <small>{it ? "Enoteca e link restano nascosti: gli utenti vedono «Contattaci per usufruire di questa offerta» e scrivono a info@vinaris.app." : "Merchant and link stay hidden: users see \"Contact us to take up this offer\" and write to info@vinaris.app."}</small>
            </span>
          </label>
          <button type="button" disabled={Boolean(busy) || !readyCount || !merchant.trim()} onClick={() => void publish()}>
            {busy === "publish" ? (it ? "Pubblicazione…" : "Publishing…") : special
              ? (it ? `Pubblica ${readyCount} offerte speciali in ${market}` : `Publish ${readyCount} special offers in ${market}`)
              : (it ? `Pubblica ${readyCount} offerte in ${market}` : `Publish ${readyCount} offers in ${market}`)}
          </button>
        </div>
      ) : null}

      {message ? <p className="admin-offers-message" role="status">{message}</p> : null}
      {error ? <p className="admin-offers-error" role="alert">{error}</p> : null}

      <div className="admin-offers-enrichment">
        <h3>{it ? "Catalogo dei vini in offerta" : "Catalog of the wines on offer"}</h3>
        {enrichment ? (
          <>
            <dl>
              <div><dt>{it ? "Vini in offerta" : "Wines on offer"}</dt><dd>{enrichment.wines}</dd></div>
              <div><dt>{it ? "Nel catalogo" : "In the catalog"}</dt><dd>{enrichment.in_catalog}</dd></div>
              <div><dt>{it ? "Senza uve o paese" : "Without grapes or country"}</dt><dd>{enrichment.missing_grapes_or_country}</dd></div>
              <div><dt>{it ? "Senza profilo sensoriale" : "Without sensory profile"}</dt><dd>{enrichment.missing_sensory_profile}</dd></div>
            </dl>
            <p>{it ? "Prima completa uve e origine (ricerca web con fonti), poi calcola i profili: l'affinità di ogni utente si basa su di essi." : "First complete grapes and origin (web research with sources), then estimate profiles: everyone's affinity relies on them."}</p>
            <div className="admin-offers-enrichment-actions">
              <label>
                <span>{it ? "Budget (USD)" : "Budget (USD)"}</span>
                <input type="number" min="1" max="100" step="1" value={budget} onChange={(event) => setBudget(event.target.value)} />
              </label>
              <button type="button" className="secondary compact" disabled={Boolean(busy) || enrichment.completion_running || !enrichment.missing_grapes_or_country} onClick={() => void run("catalog", async () => {
                await api("/api/v1/admin/wine-offers/enrichment/catalog", { method: "POST", body: JSON.stringify({ limit: 200, budget_usd: Number(budget) || 5, retry_not_found: false }) });
                setMessage(it ? "Ricerca di uve e origine avviata." : "Grapes and origin research started.");
                await reload();
              })}>
                {enrichment.completion_running ? (it ? "Ricerca in corso…" : "Research running…") : (it ? "1. Completa uve e origine" : "1. Complete grapes and origin")}
              </button>
              <button type="button" className="secondary compact" disabled={Boolean(busy) || sensoryRunning(enrichment.sensory) || !enrichment.missing_sensory_profile} onClick={() => void run("sensory", async () => {
                const result = await api<{ total: number }>("/api/v1/admin/wine-offers/enrichment/sensory", { method: "POST" });
                setMessage(it ? `Calcolo avviato per ${result.total} profili sensoriali.` : `Started estimating ${result.total} sensory profiles.`);
                await reload();
              })}>
                {it ? "2. Calcola profili sensoriali" : "2. Estimate sensory profiles"}
              </button>
              <button type="button" className="secondary compact" disabled={Boolean(busy)} onClick={() => void reload()}>{it ? "Aggiorna" : "Refresh"}</button>
            </div>
            <AdminOffersAiProgress
              completion={enrichment.completion}
              sensory={enrichment.sensory}
              it={it}
              busy={Boolean(busy)}
              onStopCompletion={() => void run("stop", async () => {
                await api("/api/v1/catalog-completion/cancel", { method: "POST" });
                await reload();
              })}
            />
          </>
        ) : <p>{it ? "Stato non disponibile." : "Status unavailable."}</p>}
      </div>

      <div className="admin-offers-published">
        <h3>{it ? `Offerte attive (${published.length})` : `Active offers (${published.length})`}</h3>
        {published.length ? (
          <ul>
            {published.map((offer) => (
              <li key={offer.id}>
                <div>
                  <strong>{[offer.producer, offer.name, offer.vintage].filter(Boolean).join(" · ")}</strong>
                  <small>{[offer.merchant_name, offer.market_country, it ? `fino al ${formatDisplayDate(offer.valid_until)}` : `until ${formatDisplayDate(offer.valid_until)}`, offer.special ? (it ? "Offerta speciale" : "Special offer") : offer.source === "curated" ? (it ? "Selezione Vinaris" : "Vinaris selection") : (it ? "Community" : "Community")].join(" · ")}</small>
                </div>
                <span>{offerMoney(offer.price, offer.currency, locale)}{vatLabel(offer.vat_included, locale) ? <small className="offer-vat" data-included={String(offer.vat_included)}>{vatLabel(offer.vat_included, locale)}</small> : null}</span>
                <div className="admin-offers-published-actions">
                  <button type="button" className="secondary compact" disabled={Boolean(busy)} aria-expanded={editing === offer.id} onClick={() => setEditing(editing === offer.id ? "" : offer.id)}>{it ? "Modifica" : "Edit"}</button>
                  <button type="button" className="danger compact" disabled={Boolean(busy)} onClick={() => void run(`delete-${offer.id}`, async () => {
                    await api(`/api/v1/admin/wine-offers/${offer.id}`, { method: "DELETE" });
                    await reload();
                  })}>{it ? "Elimina" : "Delete"}</button>
                </div>
                {editing === offer.id ? (
                  <AdminOfferEditor
                    offer={offer}
                    markets={MARKETS}
                    it={it}
                    onCancel={() => setEditing("")}
                    onSaved={async () => {
                      setEditing("");
                      setMessage(it ? "Offerta aggiornata." : "Offer updated.");
                      await reload();
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p>{it ? "Nessuna offerta attiva." : "No active offers."}</p>}
      </div>
    </section>
  );
}
