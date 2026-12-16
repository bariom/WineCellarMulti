import { useEffect, useState } from "react";
import { api } from "../services/api";
import type { Locale } from "../types";
import { formatDisplayDate } from "./panelSupport";

type GiftStats = {
  issued: number;
  redeemed: number;
  open: number;
  months_issued: number;
  months_redeemed: number;
  revenue: Array<{ currency: string; amount_total: number }>;
  recent: Array<{
    id: string; code_prefix: string; months: number; created_at: string; redeemed_at: string | null;
    buyer_email: string | null; amount_total: number | null; currency: string | null;
  }>;
};

const money = (cents: number, currency: string) => `${currency} ${(cents / 100).toFixed(2)}`;

/** Admin → Users: how many "Regala Vinaris" vouchers were sold and how many were used. */
export function AdminGiftStats({ locale }: { locale: Locale }) {
  const it = locale === "it";
  const [stats, setStats] = useState<GiftStats | null>(null);
  const [error, setError] = useState("");

  const load = () => {
    setError("");
    api<GiftStats>("/api/v1/billing/gift-stats").then(setStats).catch((nextError) => setError(nextError instanceof Error ? nextError.message : "Unable to load gift vouchers"));
  };
  useEffect(load, []);

  return (
    <section className="settings-card settings-card-wide settings-admin-card" aria-labelledby="admin-gift-stats-title">
      <details className="collapsible-panel settings-admin-panel">
        <summary className="settings-admin-summary">
          <span>{it ? "Buoni regalo" : "Gift vouchers"}</span>
          {stats ? (
            <span className="settings-admin-summary-meta">
              <span className="status-pill configured">{it ? "Emessi" : "Issued"} {stats.issued}</span>
              <span className="status-pill">{it ? "Usati" : "Used"} {stats.redeemed}</span>
            </span>
          ) : null}
        </summary>
        <div className="settings-card-heading">
          <div>
            <span>Regala Vinaris</span>
            <h3 id="admin-gift-stats-title">{it ? "Buoni regalo" : "Gift vouchers"}</h3>
          </div>
          <button type="button" className="secondary compact" onClick={load}>{it ? "Aggiorna" : "Refresh"}</button>
        </div>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        {stats ? (
          <>
            <dl className="admin-gift-stats-grid">
              <div><dt>{it ? "Emessi" : "Issued"}</dt><dd>{stats.issued}</dd></div>
              <div><dt>{it ? "Usati" : "Used"}</dt><dd>{stats.redeemed}</dd></div>
              <div><dt>{it ? "Da usare" : "Not used yet"}</dt><dd>{stats.open}</dd></div>
              <div><dt>{it ? "Mesi venduti / usati" : "Months sold / used"}</dt><dd>{stats.months_issued} / {stats.months_redeemed}</dd></div>
              <div><dt>{it ? "Incasso" : "Revenue"}</dt><dd>{stats.revenue.length ? stats.revenue.map((entry) => money(entry.amount_total, entry.currency)).join(" · ") : "—"}</dd></div>
            </dl>
            {stats.recent.length ? (
              <ul className="admin-gift-stats-list">
                {stats.recent.map((gift) => (
                  <li key={gift.id}>
                    <div>
                      <strong>{gift.months} {it ? "mesi" : "months"} · {gift.amount_total != null && gift.currency ? money(gift.amount_total, gift.currency) : "—"}</strong>
                      <small>{formatDisplayDate(gift.created_at)} · {gift.buyer_email || (it ? "acquisto senza account" : "bought without an account")} · {gift.code_prefix}…</small>
                    </div>
                    <span className={gift.redeemed_at ? "status-pill" : "status-pill configured"}>
                      {gift.redeemed_at ? `${it ? "Usato il" : "Used"} ${formatDisplayDate(gift.redeemed_at)}` : (it ? "Da usare" : "Not used yet")}
                    </span>
                  </li>
                ))}
              </ul>
            ) : <p className="empty-state">{it ? "Nessun buono regalo venduto finora." : "No gift vouchers sold yet."}</p>}
          </>
        ) : null}
      </details>
    </section>
  );
}
