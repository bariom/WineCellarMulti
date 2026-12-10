import { formatAiBudget, formatDisplayDate } from "../../components/panelSupport";
import type { Locale } from "../../types";
import "./AmbassadorCard.css";

const DAY_MS = 86_400_000;

/** What an Ambassador has, until when, and what stays once the affiliation ends. */
export function AmbassadorCard({ until, credit, locale }: { until: string; credit: string | number; locale: Locale }) {
  const it = locale === "it";
  const days = until ? Math.max(Math.ceil((new Date(until).getTime() - Date.now()) / DAY_MS), 0) : null;
  const included = it
    ? ["Assistente e Sommelier AI", "Riconoscimento etichette", "Foto dei vini e ricordi", "Modalità ristorante"]
    : ["AI assistant and sommelier", "Label recognition", "Wine photos and memories", "Restaurant mode"];
  return (
    <div className="ambassador-card" role="status">
      <header>
        <span className="ambassador-card-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" /></svg>
        </span>
        <div>
          <strong>Vinaris Ambassador</strong>
          <span>{it ? "Affiliazione attiva" : "Active affiliation"}</span>
        </div>
      </header>
      <dl>
        <div className={days !== null && days <= 14 ? "is-soon" : ""}>
          <dt>{it ? "Valida fino al" : "Valid until"}</dt>
          <dd>{formatDisplayDate(until)}</dd>
          {days !== null ? <small>{days === 0 ? (it ? "Scade oggi" : "Ends today") : it ? `Tra ${days} ${days === 1 ? "giorno" : "giorni"}` : `In ${days} ${days === 1 ? "day" : "days"}`}</small> : null}
        </div>
        <div>
          <dt>{it ? "Credito AI omaggio" : "Promotional AI credit"}</dt>
          <dd>{formatAiBudget(credit)} USD</dd>
          <small>{it ? "Si usa prima di quello acquistato" : "Used before purchased credit"}</small>
        </div>
      </dl>
      <ul aria-label={it ? "Incluso" : "Included"}>
        {included.map((item) => (
          <li key={item}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            {item}
          </li>
        ))}
      </ul>
      <p>
        {it
          ? "Il credito omaggio scade con l’affiliazione. Restano la tua cantina, il credito acquistato e l’eventuale abbonamento."
          : "Promotional credit expires with the affiliation. Your cellar, purchased credit and any subscription stay."}
      </p>
    </div>
  );
}
