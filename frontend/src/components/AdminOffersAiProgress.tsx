/** Live feedback on the two AI steps that complete the wines on offer: web research of grapes
 *  and origin, then the sensory profiles. The panel polls while either is running. */

export type CompletionResult = { name: string; producer: string; outcome: "completed" | "not_found" | "failed" };

export type CompletionJob = {
  status: "running" | "done";
  stop_reason: "" | "finished" | "budget" | "cancelled" | "failed";
  total: number;
  done: number;
  completed: number;
  not_found: number;
  failed: number;
  cost_usd: string | number;
  budget_usd: string | number;
  error: string;
  current: string[];
  recent: CompletionResult[];
};

export type SensoryProgress = {
  status: "queued" | "running" | "completed" | "failed";
  issue: string;
  total: number;
  processed: number;
  resolved: number;
  skipped: number;
  failed: number;
  current: string;
  recent: Array<{ name: string; producer: string; profiled: boolean }>;
};

export const completionRunning = (job?: CompletionJob | null) => job?.status === "running";
export const sensoryRunning = (run?: SensoryProgress | null) => run?.status === "queued" || run?.status === "running";

const usd = (value: string | number) => `$${Number(value || 0).toFixed(2)}`;
const wineLabel = (item: { name: string; producer: string }) => [item.producer, item.name].filter(Boolean).join(" ");

function Meter({ value, total, label }: { value: number; total: number; label: string }) {
  const pct = total ? Math.min(100, Math.round((value / total) * 100)) : 0;
  return (
    <div className="admin-ai-meter" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={value}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

export default function AdminOffersAiProgress({ completion, sensory, it, busy, onStopCompletion }: {
  completion?: CompletionJob | null;
  sensory?: SensoryProgress | null;
  it: boolean;
  busy: boolean;
  onStopCompletion: () => void;
}) {
  if (!completion && !sensory) return null;
  const research = completionRunning(completion);
  const profiling = sensoryRunning(sensory);
  const stopLabel = completion ? ({
    "": "",
    finished: it ? "Completata" : "Finished",
    budget: it ? "Fermata al budget" : "Stopped at the budget",
    cancelled: it ? "Interrotta" : "Stopped",
    failed: it ? "Interrotta per errori" : "Stopped after errors",
  })[completion.stop_reason] : "";

  return (
    <div className="admin-ai-progress" aria-live="polite">
      {completion ? (
        <section className="admin-ai-step" data-running={research} aria-label={it ? "Ricerca di uve e origine" : "Grapes and origin research"}>
          <header>
            <span className="admin-ai-dot" aria-hidden="true" />
            <strong>{it ? "1. Uve e origine" : "1. Grapes and origin"}</strong>
            <small>{research ? (it ? "In corso" : "Running") : stopLabel}</small>
          </header>
          <Meter value={completion.done} total={completion.total} label={it ? "Avanzamento della ricerca" : "Research progress"} />
          <p className="admin-ai-counts">
            {it
              ? `${completion.done} di ${completion.total} · ${completion.completed} completati · ${completion.not_found} senza esito${completion.failed ? ` · ${completion.failed} non riusciti` : ""} · ${usd(completion.cost_usd)} su ${usd(completion.budget_usd)}`
              : `${completion.done} of ${completion.total} · ${completion.completed} completed · ${completion.not_found} not found${completion.failed ? ` · ${completion.failed} failed` : ""} · ${usd(completion.cost_usd)} of ${usd(completion.budget_usd)}`}
          </p>
          {research && completion.current.length ? (
            <p className="admin-ai-now"><span>{it ? "Sta cercando" : "Researching"}</span> {completion.current.join(" · ")}</p>
          ) : null}
          {completion.recent.length ? (
            <ul className="admin-ai-feed">
              {completion.recent.map((item, index) => (
                <li key={`${wineLabel(item)}-${index}`} data-outcome={item.outcome}>
                  <b aria-hidden="true">{item.outcome === "completed" ? "✓" : item.outcome === "failed" ? "✕" : "–"}</b>
                  <span>{wineLabel(item)}</span>
                  <small>{item.outcome === "completed" ? (it ? "completato" : "completed") : item.outcome === "failed" ? (it ? "non riuscito" : "failed") : (it ? "nessuna fonte" : "no source")}</small>
                </li>
              ))}
            </ul>
          ) : null}
          {completion.error ? <p className="admin-ai-error" role="alert">{completion.error}</p> : null}
          {research ? (
            <button type="button" className="secondary compact" disabled={busy} onClick={onStopCompletion}>{it ? "Interrompi" : "Stop"}</button>
          ) : null}
        </section>
      ) : null}
      {sensory ? (
        <section className="admin-ai-step" data-running={profiling} aria-label={it ? "Calcolo dei profili sensoriali" : "Sensory profile estimation"}>
          <header>
            <span className="admin-ai-dot" aria-hidden="true" />
            <strong>{it ? "2. Profili sensoriali" : "2. Sensory profiles"}</strong>
            <small>{profiling
              ? (sensory.status === "queued" ? (it ? "In coda" : "Queued") : (it ? "In corso" : "Running"))
              : sensory.status === "failed" ? (it ? "Interrotto" : "Stopped") : (it ? "Completato" : "Finished")}</small>
          </header>
          <Meter value={sensory.processed} total={sensory.total} label={it ? "Avanzamento dei profili" : "Profile progress"} />
          <p className="admin-ai-counts">
            {it
              ? `${sensory.processed} di ${sensory.total} · ${sensory.resolved} profili pronti${sensory.skipped ? ` · ${sensory.skipped} già presenti` : ""}${sensory.failed ? ` · ${sensory.failed} non riusciti` : ""}`
              : `${sensory.processed} of ${sensory.total} · ${sensory.resolved} profiles ready${sensory.skipped ? ` · ${sensory.skipped} already there` : ""}${sensory.failed ? ` · ${sensory.failed} failed` : ""}`}
          </p>
          {profiling && sensory.current ? (
            <p className="admin-ai-now"><span>{it ? "Sta stimando" : "Estimating"}</span> {sensory.current}</p>
          ) : null}
          {sensory.recent.length ? (
            <ul className="admin-ai-feed">
              {sensory.recent.map((item, index) => (
                <li key={`${wineLabel(item)}-${index}`} data-outcome={item.profiled ? "completed" : "not_found"}>
                  <b aria-hidden="true">{item.profiled ? "✓" : "–"}</b>
                  <span>{wineLabel(item)}</span>
                  <small>{item.profiled ? (it ? "profilo pronto" : "profile ready") : (it ? "senza profilo" : "no profile")}</small>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
