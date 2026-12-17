import { useState } from "react";
import type { Locale } from "../../types";
import "./GiftSeason.css";

/** The Christmas gift push runs from 1 December to Epiphany, then hides itself. */
export function isGiftSeason(now = new Date()) {
  return now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);
}

function GiftBox({ className = "gift-season-art" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 220 220" aria-hidden="true">
      <defs>
        <linearGradient id="gift-season-box" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8e2a3c" />
          <stop offset="1" stopColor="#4d1320" />
        </linearGradient>
        <linearGradient id="gift-season-ribbon" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f0d98f" />
          <stop offset="1" stopColor="#b8964c" />
        </linearGradient>
      </defs>
      <g fill="#e2c886">
        <circle cx="30" cy="40" r="2.5" opacity=".8" />
        <circle cx="192" cy="30" r="3" opacity=".9" />
        <circle cx="200" cy="120" r="2" opacity=".6" />
        <circle cx="18" cy="150" r="2" opacity=".5" />
        <path d="M172 62l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" opacity=".9" />
        <path d="M44 92l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" opacity=".7" />
      </g>
      <rect x="44" y="104" width="132" height="96" rx="8" fill="url(#gift-season-box)" />
      <rect x="36" y="84" width="148" height="30" rx="7" fill="#9b3045" />
      <rect x="99" y="84" width="22" height="116" fill="url(#gift-season-ribbon)" />
      <path d="M110 84c-14-30-52-34-52-12 0 14 28 16 52 12z" fill="none" stroke="url(#gift-season-ribbon)" strokeWidth="9" strokeLinejoin="round" />
      <path d="M110 84c14-30 52-34 52-12 0 14-28 16-52 12z" fill="none" stroke="url(#gift-season-ribbon)" strokeWidth="9" strokeLinejoin="round" />
      <circle cx="110" cy="84" r="9" fill="#f0d98f" />
      <path d="M58 150c10-6 18-6 28 0" stroke="#e2c886" strokeWidth="2" fill="none" opacity=".35" />
    </svg>
  );
}

export function GiftSeasonSection({ locale, fromPrice, onGift }: { locale: Locale; fromPrice: string; onGift: () => void }) {
  const it = locale === "it";
  return (
    <section id="regala" className="marketing-section gift-season" aria-labelledby="gift-season-title">
      <div className="gift-season-card">
        <div className="gift-season-copy">
          <p className="gift-season-kicker">{it ? "Regali di Natale" : "Christmas gifts"}</p>
          <h2 id="gift-season-title">{it ? "Quest'anno, regala Vinaris." : "This year, give Vinaris."}</h2>
          <p>
            {it
              ? "Per chi ama il vino: la cantina in tasca, le finestre di beva e il sommelier AI, con 2 USD di credito AI inclusi."
              : "For the wine lover: their cellar in their pocket, drinking windows and the AI sommelier, with 2 USD of AI credit included."}
          </p>
          <ul>
            <li>{it ? `Da ${fromPrice} per 2 mesi` : `From ${fromPrice} for 2 months`}</li>
            <li>{it ? "Codice e QR subito, anche via email" : "Code and QR right away, also by e-mail"}</li>
            <li>{it ? "Non serve un account per regalarlo" : "No account needed to give it"}</li>
          </ul>
          <button type="button" className="gift-season-cta" onClick={onGift}>
            {it ? "Regala Vinaris" : "Give Vinaris"}<span aria-hidden="true"> →</span>
          </button>
        </div>
        <GiftBox />
      </div>
    </section>
  );
}

/** Floating "Regala Vinaris!" bubble, bottom-right, visible while the landing scrolls. */
export function GiftBubble({ locale, onGift }: { locale: Locale; onGift: () => void }) {
  return (
    <button type="button" className="gift-bubble" onClick={onGift}>
      <GiftBox className="gift-bubble-art" />
      <span>{locale === "it" ? "Regala Vinaris!" : "Give Vinaris!"}</span>
    </button>
  );
}

const APP_BUBBLE_HIDDEN_KEY = "vinaris.gift-bubble-hidden";

/** The same bubble inside the app, bottom-left (bottom-right holds back-to-top and the AI report chip); hidden for the month on dismiss. */
export function AppGiftBubble({ locale, onGift }: { locale: Locale; onGift: () => void }) {
  const month = new Date().toISOString().slice(0, 7);
  const [hidden, setHidden] = useState(() => localStorage.getItem(APP_BUBBLE_HIDDEN_KEY) === month);
  if (hidden) return null;
  return (
    <div className="app-gift-bubble">
      <GiftBubble locale={locale} onGift={onGift} />
      <button
        type="button"
        className="app-gift-bubble-hide"
        aria-label={locale === "it" ? "Nascondi Regala Vinaris" : "Hide Give Vinaris"}
        onClick={() => { localStorage.setItem(APP_BUBBLE_HIDDEN_KEY, month); setHidden(true); }}
      >×</button>
    </div>
  );
}
