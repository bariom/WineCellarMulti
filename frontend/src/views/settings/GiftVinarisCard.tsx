import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../../services/api";
import type { GiftList, Locale, RedeemCode } from "../../types";
import { downloadVoucher, giftMonths, shareVoucher, useVoucherPng } from "../gift";

type Feedback = { setNotice: (notice: string) => void; setError: (error: string) => void };

function VoucherZoom({ url, it, onClose }: { url: string; it: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current!.showModal(); }, []);
  return createPortal(
    <dialog ref={dialog} className="gift-vinaris-zoom" aria-label={it ? "Buono regalo ingrandito" : "Enlarged gift voucher"} onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <img src={url} alt={it ? "Buono regalo Vinaris" : "Vinaris gift voucher"} width={1492} height={1054} />
      <button type="button" className="secondary" onClick={() => dialog.current?.close()}>{it ? "Chiudi" : "Close"}</button>
    </dialog>,
    document.body,
  );
}

/** One bought voucher: a small preview that opens large, with share and download. */
export function GiftVoucherItem({ gift, it, setNotice, setError }: { gift: RedeemCode; it: boolean } & Feedback) {
  const voucherUrl = `/api/v1/billing/gifts/${gift.id}/voucher.svg`;
  const [zoomed, setZoomed] = useState(false);
  const png = useVoucherPng(gift.is_active ? voucherUrl : null);

  async function share() {
    try {
      if ((await shareVoucher(gift, png, it)) === "copied") setNotice(it ? "Link del regalo copiato." : "Gift link copied.");
    } catch {
      setError(it ? "Impossibile condividere il regalo." : "Unable to share the gift.");
    }
  }

  return (
    <article className="gift-vinaris-item">
      <button type="button" className="gift-vinaris-thumb" aria-haspopup="dialog" aria-label={it ? `Ingrandisci il buono ${gift.code || gift.code_prefix}` : `Enlarge voucher ${gift.code || gift.code_prefix}`} onClick={() => setZoomed(true)}>
        <img src={voucherUrl} alt={it ? "Buono regalo Vinaris" : "Vinaris gift voucher"} width={1492} height={1054} loading="lazy" />
      </button>
      <div>
        <strong>{it ? `${giftMonths(gift)} mesi di Vinaris` : `${giftMonths(gift)} months of Vinaris`}</strong>
        <code>{gift.code || gift.code_prefix}</code>
        <span className={gift.is_active ? "gift-vinaris-status" : "gift-vinaris-status used"}>
          {gift.is_active ? (it ? "Da usare" : "Not used yet") : (it ? "Già riscattato" : "Redeemed")}
        </span>
      </div>
      {gift.is_active && gift.code ? (
        <div className="inline-actions">
          <button type="button" className="secondary compact" onClick={() => void share()}>{it ? "Condividi" : "Share"}</button>
          <button type="button" className="secondary compact" disabled={!png} onClick={() => png && downloadVoucher(png)}>{it ? "Scarica" : "Download"}</button>
        </div>
      ) : null}
      {zoomed ? <VoucherZoom url={voucherUrl} it={it} onClose={() => setZoomed(false)} /> : null}
    </article>
  );
}

/** Settings → Profile: open "Regala Vinaris" and hand out the vouchers bought while signed in. */
export function GiftVinarisCard({ locale, onGive, setNotice, setError }: { locale: Locale; onGive: () => void } & Feedback) {
  const it = locale === "it";
  const [giftList, setGiftList] = useState<GiftList | null>(null);

  useEffect(() => {
    api<GiftList>("/api/v1/billing/gifts").then(setGiftList).catch(() => setGiftList(null));
  }, []);

  const bought = giftList?.gifts.length ?? 0;
  const unused = giftList?.gifts.filter((gift) => gift.is_active).length ?? 0;
  const aiCredit = Number(giftList?.ai_credit_usd ?? 2).toFixed(0);

  return (
    <details className="settings-card cellar-settings-section gift-vinaris-card">
      <summary>
        <span>{it ? "Buono regalo" : "Gift voucher"}</span>
        <strong>{it ? "Regala Vinaris" : "Give Vinaris"}</strong>
        <small>
          {bought
            ? (it ? `${bought} ${bought === 1 ? "buono acquistato" : "buoni acquistati"}, ${unused} da usare` : `${bought} ${bought === 1 ? "voucher" : "vouchers"} bought, ${unused} not used yet`)
            : (it ? "Regala mesi di accesso con un QR" : "Give months of access with a QR")}
        </small>
      </summary>
      <div className="cellar-settings-section-body">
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
          {giftList.gifts.map((gift) => <GiftVoucherItem key={gift.id} gift={gift} it={it} setNotice={setNotice} setError={setError} />)}
        </div>
      ) : null}
      </div>
    </details>
  );
}
