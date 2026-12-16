import { useEffect, useState } from "react";
import type { RedeemCode } from "../types";

export const giftMonths = (gift: RedeemCode) => Math.round(gift.duration_days / 30.4);

export function giftLink(code: string) {
  return `${window.location.origin}/?gift=${encodeURIComponent(code)}`;
}

/** The voucher as a PNG, so it can be sent in a chat or saved like a photo. */
export async function voucherPng(voucherUrl: string): Promise<Blob> {
  const svg = await (await fetch(voucherUrl, { credentials: "include" })).blob();
  const url = URL.createObjectURL(svg);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth || 1492;
    canvas.height = image.naturalHeight || 1054;
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function downloadVoucher(png: Blob) {
  const url = URL.createObjectURL(png);
  const link = Object.assign(document.createElement("a"), { href: url, download: "buono-regalo-vinaris.png" });
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Share the voucher image (or, where files cannot be shared, the gift link); "copied" when it fell back to the clipboard.
 * The PNG is made beforehand: Safari only shares straight from the tap, with no wait in between.
 */
export async function shareVoucher(gift: RedeemCode, png: Blob | null, it: boolean): Promise<"shared" | "copied" | "cancelled"> {
  const text = it
    ? `Ti regalo Vinaris per ${giftMonths(gift)} mesi! Inquadra il QR o apri il link per attivarlo: ${giftLink(gift.code || "")}`
    : `A Vinaris gift for you, ${giftMonths(gift)} months! Scan the QR or open the link to activate it: ${giftLink(gift.code || "")}`;
  try {
    if (navigator.share) {
      const file = png ? new File([png], "buono-regalo-vinaris.png", { type: "image/png" }) : null;
      await navigator.share(file && navigator.canShare?.({ files: [file] }) ? { files: [file], text } : { title: "Vinaris", text });
      return "shared";
    }
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    throw error;
  }
}

/** Renders the voucher PNG once the voucher is on screen; null until ready or if it fails. */
export function useVoucherPng(voucherUrl: string | null) {
  const [png, setPng] = useState<Blob | null>(null);
  useEffect(() => {
    setPng(null);
    if (!voucherUrl) return;
    let cancelled = false;
    voucherPng(voucherUrl).then((blob) => !cancelled && setPng(blob)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [voucherUrl]);
  return png;
}
