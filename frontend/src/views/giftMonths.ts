import type { RedeemCode } from "../types";

export const giftMonths = (gift: RedeemCode) => Math.round(gift.duration_days / 30.4);

export function giftLink(code: string) {
  return `${window.location.origin}/?gift=${encodeURIComponent(code)}`;
}
