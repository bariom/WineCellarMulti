import { useEffect, useState } from "react";
import { api } from "../services/api";
import type { Locale, RedeemCode } from "../types";
import { downloadVoucher, giftMonths, shareVoucher, useVoucherPng } from "./gift";

const GIFT_MONTH_OPTIONS = [2, 3, 6, 12];
const POLL_ATTEMPTS = 30;

type GiftOffer = { gift_month_price_cents: number; gift_year_price_cents: number; gift_currency: string; gift_ai_credit_usd: string };
type GiftCheckoutStatus = { ready: boolean; gift: RedeemCode | null };

/**
 * "Regala Vinaris", open to anyone, signed in or not: pick a length and pay on
 * Stripe; on return (checkoutSessionId) show the voucher with its QR.
 */
export default function GiftPurchasePage({ locale, checkoutSessionId, onClose }: {
  locale: Locale;
  checkoutSessionId: string;
  onClose: () => void;
}) {
  const it = locale === "it";
  const [offer, setOffer] = useState<GiftOffer>({ gift_month_price_cents: 600, gift_year_price_cents: 6000, gift_currency: "CHF", gift_ai_credit_usd: "2.00" });
  const [months, setMonths] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [voucher, setVoucher] = useState<RedeemCode | null>(null);
  const [waitingTimedOut, setWaitingTimedOut] = useState(false);
  const [copied, setCopied] = useState(false);
  const voucherUrl = `/api/v1/billing/gift-checkout/${encodeURIComponent(checkoutSessionId)}/voucher.svg`;
  const png = useVoucherPng(voucher?.is_active ? voucherUrl : null);

  useEffect(() => {
    api<GiftOffer>("/api/v1/public-config").then((config) => config.gift_month_price_cents && setOffer({ ...config, gift_year_price_cents: config.gift_year_price_cents || 12 * config.gift_month_price_cents })).catch(() => undefined);
  }, []);

  // Stripe's webhook may land a moment after the buyer is back: poll until the voucher exists.
  useEffect(() => {
    if (!checkoutSessionId) return;
    let cancelled = false;
    let timer = 0;
    const poll = async (attempt: number) => {
      try {
        const status = await api<GiftCheckoutStatus>(`/api/v1/billing/gift-checkout/${encodeURIComponent(checkoutSessionId)}`);
        if (cancelled) return;
        if (status.ready && status.gift) return setVoucher(status.gift);
      } catch (nextError) {
        if (!cancelled) setError(nextError instanceof Error ? nextError.message : "Gift not found");
        return;
      }
      if (attempt + 1 >= POLL_ATTEMPTS) return setWaitingTimedOut(true);
      timer = window.setTimeout(() => void poll(attempt + 1), 2000);
    };
    void poll(0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [checkoutSessionId]);

  // Same rule as the backend: whole years at the annual price, the rest per month.
  const priceCents = (count: number) => Math.floor(count / 12) * offer.gift_year_price_cents + (count % 12) * offer.gift_month_price_cents;
  const formatCents = (cents: number) => `${offer.gift_currency} ${(cents / 100).toFixed(2)}`;
  const price = (count: number) => formatCents(priceCents(count));
  const saving = (count: number) => count * offer.gift_month_price_cents - priceCents(count);
  const aiCredit = Number(offer.gift_ai_credit_usd || 2).toFixed(0);

  async function buy() {
    setBusy(true);
    setError("");
    try {
      const checkout = await api<{ checkout_url: string }>("/api/v1/billing/gift-checkout", { method: "POST", body: JSON.stringify({ gift_months: months }) });
      window.location.assign(checkout.checkout_url);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Unable to start checkout");
      setBusy(false);
    }
  }

  async function share(gift: RedeemCode) {
    try {
      if ((await shareVoucher(gift, png, it)) === "copied") setCopied(true);
    } catch {
      setError(it ? "Impossibile condividere il regalo." : "Unable to share the gift.");
    }
  }

  return (
    <div className="gift-page" role="dialog" aria-modal="true" aria-labelledby="gift-page-title">
      <div className="gift-page-card">
        <button type="button" className="gift-page-close" onClick={onClose} aria-label={it ? "Chiudi" : "Close"}>×</button>
        <p className="gift-page-kicker">{it ? "Buono regalo" : "Gift voucher"}</p>
        <h1 id="gift-page-title">{it ? "Regala Vinaris" : "Give Vinaris"}</h1>

        {!checkoutSessionId ? (
          <>
            <p className="gift-page-lead">
              {it
                ? "Un regalo per chi ama il vino: la sua cantina, gli abbinamenti e il sommelier AI. Non serve un account per regalarlo."
                : "A gift for wine lovers: their own cellar, pairings and the AI sommelier. No account needed to give it."}
            </p>
            <section className="gift-page-steps" aria-labelledby="gift-page-steps-title">
              <h2 id="gift-page-steps-title">{it ? "Come funziona" : "How it works"}</h2>
              <ol>
                <li>{it ? "Scegli la durata e paghi." : "Pick a length and pay."}</li>
                <li>{it ? "Ricevi subito un buono regalo con codice QR, qui e via email, da stampare o inviare." : "You instantly get a gift voucher with a QR code, here and by e-mail, to print or send."}</li>
                <li>{it
                  ? `Chi lo riceve inquadra il QR, crea il suo account (o accede) e il regalo si attiva da solo: i mesi di Vinaris più ${aiCredit} USD di credito AI.`
                  : `The recipient scans the QR, creates an account (or signs in) and the gift activates by itself: the Vinaris months plus ${aiCredit} USD of AI credit.`}</li>
              </ol>
            </section>
            <fieldset className="gift-page-options">
              <legend>{it ? "Durata del regalo" : "Gift length"}</legend>
              {GIFT_MONTH_OPTIONS.map((option) => (
                <label key={option} className={option === months ? "selected" : ""}>
                  <input type="radio" name="gift-months" value={option} checked={option === months} onChange={() => setMonths(option)} />
                  <strong>{it ? `${option} mesi` : `${option} months`}</strong>
                  <span>{price(option)}</span>
                  {saving(option) > 0 ? <small>{it ? `Risparmi ${formatCents(saving(option))}` : `You save ${formatCents(saving(option))}`}</small> : null}
                </label>
              ))}
            </fieldset>
            <button type="button" className="gift-page-primary" onClick={() => void buy()} disabled={busy}>
              {it ? `Regala per ${price(months)}` : `Give for ${price(months)}`}
            </button>
            <p className="gift-page-small">
              {it
                ? "Pagamento sicuro con Stripe. Il buono non scade e vale una sola volta."
                : "Secure payment with Stripe. The voucher does not expire and works once."}
            </p>
          </>
        ) : voucher ? (
          <div className="gift-page-voucher">
            <p className="gift-page-lead">
              {it ? `Grazie! Ecco il tuo buono da ${giftMonths(voucher)} mesi. Te l'abbiamo inviato anche via email.` : `Thank you! Here is your ${giftMonths(voucher)}-month voucher. We also sent it by e-mail.`}
            </p>
            <img src={voucherUrl} alt={it ? "Buono regalo Vinaris" : "Vinaris gift voucher"} width={1492} height={1054} />
            <p className="gift-page-small">
              {voucher.is_active
                ? (it ? "Chi inquadra il QR si registra (o accede) e il regalo si attiva da solo." : "Whoever scans the QR signs up (or in) and the gift activates by itself.")
                : (it ? "Questo buono è già stato riscattato." : "This voucher has already been redeemed.")}
            </p>
            {voucher.is_active ? (
              <div className="gift-page-actions">
                <button type="button" className="gift-page-primary" onClick={() => void share(voucher)}>{it ? "Condividi" : "Share"}</button>
                <button type="button" className="gift-page-secondary" disabled={!png} onClick={() => png && downloadVoucher(png)}>{it ? "Scarica" : "Download"}</button>
                <button type="button" className="gift-page-secondary" onClick={() => window.print()}>{it ? "Stampa" : "Print"}</button>
              </div>
            ) : null}
            {copied ? <p className="gift-page-small" role="status">{it ? "Link del regalo copiato." : "Gift link copied."}</p> : null}
          </div>
        ) : error ? null : (
          <p className="gift-page-lead" role="status">
            {waitingTimedOut
              ? (it ? "Il pagamento è in elaborazione. Riceverai il buono via email appena è pronto." : "Your payment is being processed. You'll get the voucher by e-mail as soon as it's ready.")
              : (it ? "Pagamento ricevuto, stiamo preparando il tuo buono…" : "Payment received, preparing your voucher…")}
          </p>
        )}
        {error ? <p className="gift-page-error" role="alert">{error}</p> : null}
      </div>
    </div>
  );
}
