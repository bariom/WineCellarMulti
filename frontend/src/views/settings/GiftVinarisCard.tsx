import { useEffect, useState } from "react";
import { api } from "../../services/api";
import type { GiftList, Locale, RedeemCode } from "../../types";
import { giftLink, giftMonths } from "../giftMonths";

/** Settings → Profile: open "Regala Vinaris" and hand out the vouchers bought while signed in. */
export function GiftVinarisCard({ locale, onGive, setNotice, setError }: {
  locale: Locale;
  onGive: () => void;
  setNotice: (notice: string) => void;
  setError: (error: string) => void;
}) {
  const it = locale === "it";
  const [giftList, setGiftList] = useState<GiftList | null>(null);

  useEffect(() => {
    api<GiftList>("/api/v1/billing/gifts").then(setGiftList).catch(() => setGiftList(null));
  }, []);

  const aiCredit = Number(giftList?.ai_credit_usd ?? 2).toFixed(0);

  async function shareGift(gift: RedeemCode) {
    const link = giftLink(gift.code || "");
    const text = it
      ? `Ti regalo Vinaris per ${giftMonths(gift)} mesi! Apri il link per attivarlo: ${link}`
      : `A Vinaris gift for you, ${giftMonths(gift)} months! Open the link to activate it: ${link}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: "Vinaris", text });
        return;
      }
      await navigator.clipboard.writeText(text);
      setNotice(it ? "Link del regalo copiato." : "Gift link copied.");
    } catch (nextError) {
      if (nextError instanceof DOMException && nextError.name === "AbortError") return;
      setError(it ? "Impossibile condividere il regalo." : "Unable to share the gift.");
    }
  }

  return (
    <section className="settings-card settings-card-compact gift-vinaris-card" aria-labelledby="gift-vinaris-title">
      <div className="settings-card-heading">
        <div>
          <span>{it ? "Buono regalo" : "Gift voucher"}</span>
          <h3 id="gift-vinaris-title">{it ? "Regala Vinaris" : "Give Vinaris"}</h3>
        </div>
      </div>
      <p className="gift-vinaris-note">
        {it
          ? `Un buono con QR da stampare o inviare: chi lo usa ottiene i mesi di accesso più ${aiCredit} USD di credito AI; se non ha un account, il QR lo porta alla registrazione.`
          : `A voucher with a QR to print or send: whoever uses it gets the months of access plus ${aiCredit} USD of AI credit; without an account, the QR takes them to sign-up.`}
      </p>
      <div className="inline-form">
        <button type="button" onClick={onGive}>{it ? "Regala Vinaris" : "Give Vinaris"}</button>
      </div>
      {giftList?.gifts.length ? (
        <div className="gift-vinaris-list">
          {giftList.gifts.map((gift) => (
            <article key={gift.id} className="gift-vinaris-item">
              <img src={`/api/v1/billing/gifts/${gift.id}/qr.svg`} alt={it ? "QR del buono regalo" : "Gift voucher QR"} width={132} height={132} />
              <div>
                <strong>{it ? `${giftMonths(gift)} mesi di Vinaris` : `${giftMonths(gift)} months of Vinaris`}</strong>
                <code>{gift.code || gift.code_prefix}</code>
                <span className={gift.is_active ? "gift-vinaris-status" : "gift-vinaris-status used"}>
                  {gift.is_active ? (it ? "Da usare" : "Not used yet") : (it ? "Già riscattato" : "Redeemed")}
                </span>
                {gift.is_active && gift.code ? (
                  <button type="button" className="secondary compact" onClick={() => void shareGift(gift)}>
                    {it ? "Condividi" : "Share"}
                  </button>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}
