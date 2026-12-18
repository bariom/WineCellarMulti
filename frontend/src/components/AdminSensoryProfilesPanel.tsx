import { confirmDialog } from "../utils/appDialog";
import { useEffect, useState } from "react";
import type { SensoryAdminScope, Locale, SensoryRefinementRun, SensoryProfileBaseline, WineSensoryBatchPreview, WineSensoryBatchRun, WineSensoryProfile, WineSensoryProfileSummary } from "../types";
import { ApiError, api } from "../services/api";
import SensoryReferencesPanel from "./SensoryReferencesPanel";
import SensoryWineReview from "./SensoryWineReview";

const dimensions = ["body", "acidity", "tannin", "sweetness", "aromatic_intensity", "fruit", "wood", "spice", "minerality"];
const emptyBaseline: Omit<SensoryProfileBaseline, "id"> = { entity_type: "grape", entity_key: "", dimensions: {}, confidence: 0.5, is_active: true };
type BatchResult = { processed: number; resolved: number; ai_generated: number; skipped: number; failed: number };
type ApprovalResult = { approved: number };
type MetadataEnrichmentResult = WineSensoryProfile & { metadata_updated: string[]; estimated_cost_usd: string };

export function AdminSensoryProfilesPanel({ locale }: { locale: Locale }) {
  const italian = locale === "it";
  const words: Record<string, string> = italian ? { profiles: "Con profilo", missing: "Senza profilo", metadata: "Da metadati", validated: "Validati manualmente", low_confidence: "Bassa confidenza", body: "Corpo", acidity: "Acidità", tannin: "Tannini", sweetness: "Dolcezza", aromatic_intensity: "Intensità aromatica", fruit: "Frutto", wood: "Legno", spice: "Spezie", minerality: "Mineralità", grape: "Uva", appellation: "Denominazione", region: "Regione", wine_type: "Tipologia", hybrid: "Ibrido", manual: "Manuale" } : {};
  const label = (key: string) => words[key] || key.replace(/_/g, " ");
  const [scope, setScope] = useState<SensoryAdminScope>("cellar");
  const [advanced, setAdvanced] = useState(false);
  const [summary, setSummary] = useState<WineSensoryProfileSummary | null>(null);
  const [profiles, setProfiles] = useState<WineSensoryProfile[]>([]);
  const [baselines, setBaselines] = useState<SensoryProfileBaseline[]>([]);
  const [editing, setEditing] = useState<WineSensoryProfile | null>(null);
  const [baselineDraft, setBaselineDraft] = useState<Omit<SensoryProfileBaseline, "id">>(emptyBaseline);
  const [editingBaseline, setEditingBaseline] = useState<SensoryProfileBaseline | null>(null);
  const [preview, setPreview] = useState<WineSensoryBatchPreview | null>(null);
  const [batchResult, setBatchResult] = useState<BatchResult | null>(null);
  const [batchRunId, setBatchRunId] = useState<string | null>(() => localStorage.getItem("sensory-batch-id"));
  const [batchRun, setBatchRun] = useState<WineSensoryBatchRun | null>(null);
  const [batchConnectionLost, setBatchConnectionLost] = useState(false);
  const [approvalResult, setApprovalResult] = useState<ApprovalResult | null>(null);
  const [batchError, setBatchError] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [filter, setFilter] = useState({ search: "", source: "", validated: "", low_confidence: false, missing: false, wine_type: "", region: "", appellation: "", grape: "", producer: "" });
  const [busy, setBusy] = useState(false);
  const [rowFeedback, setRowFeedback] = useState<{ id: string; message: string; error: boolean } | null>(null);

  const [refinementId, setRefinementId] = useState<string | null>(() => localStorage.getItem("sensory-refinement-id"));
  const [refinementMessage, setRefinementMessage] = useState("");
  function clearRefinement() { localStorage.removeItem("sensory-refinement-id"); setRefinementId(null); setRefinementMessage(""); }

  const [offset, setOffset] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);

  async function load(nextOffset = offset, activeFilter = filter, activeScope = scope) {
    setLoading(true);
    try {
    const query = new URLSearchParams({ scope: activeScope, limit: "31", offset: String(nextOffset) });
    for (const [key, value] of Object.entries(activeFilter)) if (typeof value === "string" ? value.trim() : value) query.set(key, String(value).trim());
    const [nextSummary, nextProfiles, nextBaselines] = await Promise.all([api<WineSensoryProfileSummary>(`/api/v1/taste-profile/admin/summary?scope=${activeScope}`), api<WineSensoryProfile[]>(`/api/v1/taste-profile/admin/profiles?${query}`), api<SensoryProfileBaseline[]>("/api/v1/taste-profile/admin/baselines")]);
    setSummary(nextSummary); setProfiles(nextProfiles.slice(0, 30)); setHasNext(nextProfiles.length > 30); setOffset(nextOffset); setBaselines(nextBaselines);
    } catch (error) { setBatchError(errorMessage(error, italian ? "Impossibile caricare i profili." : "Unable to load profiles.")); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(0); }, [scope]);
  useEffect(() => {
    if (!batchRunId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    setBusy(true);
    async function poll() {
      try {
        const run = await api<WineSensoryBatchRun>(`/api/v1/taste-profile/admin/batches/${batchRunId}`);
        if (cancelled) return;
        setBatchConnectionLost(false); setBatchRun(run); setScope(run.scope);
        if (run.status === "queued" || run.status === "running") {
          timer = setTimeout(() => void poll(), 2000);
          return;
        }
        localStorage.removeItem("sensory-batch-id"); setBatchRunId(null); setBusy(false);
        setBatchResult(run);
        if (run.status === "failed") setBatchError(run.issue === "session_expired"
          ? (italian ? "Sessione non più autorizzata. Accedi di nuovo; i profili già creati sono salvati." : "Session no longer authorized. Sign in again; profiles already created are saved.")
          : (italian ? "Generazione interrotta. I profili già creati sono salvati. Controlla l’anteprima prima di riprovare." : "Generation interrupted. Profiles already created are saved. Check the preview before retrying."));
        await load(0, filter, run.scope);
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          localStorage.removeItem("sensory-batch-id"); setBatchRunId(null); setBusy(false); setBatchRun(null);
          setBatchError(errorMessage(error, italian ? "Generazione non recuperabile." : "Unable to retrieve generation."));
        } else {
          setBatchConnectionLost(true);
          timer = setTimeout(() => void poll(), 5000);
        }
      }
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [batchRunId, italian]);
  useEffect(() => {
    if (!refinementId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    setBusy(true);
    async function poll() {
      try {
        const run = await api<SensoryRefinementRun>(`/api/v1/taste-profile/admin/refinements/${refinementId}`);
        if (cancelled) return;
        if (run.status === "queued" || run.status === "running") {
          setRefinementMessage(italian ? `Analisi Astra in corso per ${run.name}. Puoi aggiornare la pagina: la ricerca continua.` : `Astra research is running for ${run.name}. You can refresh the page: research continues.`);
          timer = setTimeout(() => void poll(), 2000);
          return;
        }
        setBusy(false); setRefinementMessage("");
        if (run.status === "completed" && run.proposal) {
          setEditing({ ...run.proposal, name: run.name, producer: run.producer, vintage: run.vintage });
          setRowFeedback({ id: run.identity_id, message: `${italian ? "Approfondimento completato. Stime da verificare" : "Research completed. Estimates need review"} - ${run.proposal.model || "AI"} - $${run.proposal.estimated_cost_usd || "0"}`, error: false });
        } else {
          const messages: Record<string, string> = italian ? {
            no_usable_evidence: "Nessun riscontro utilizzabile trovato. Il profilo resta invariato.",
            profile_changed: "Il vino o il profilo sono cambiati durante la ricerca. Ripeti l'analisi.",
            interrupted: "La ricerca si e interrotta. Puoi avviarne una nuova.",
            session_expired: "La sessione non e piu autorizzata. Accedi di nuovo.",
            insufficient_credits: "Crediti insufficienti per completare l'analisi.",
          } : {};
          clearRefinement();
          setBatchError(messages[run.issue] || (italian ? "Analisi non completata. Il profilo resta invariato." : "Research failed. The profile is unchanged."));
        }
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          clearRefinement(); setBusy(false);
          setBatchError(errorMessage(error, italian ? "Analisi non recuperabile." : "Unable to retrieve research."));
        } else {
          setRefinementMessage(italian ? "Connessione interrotta: riconnessione all'analisi in corso, senza avviare una nuova ricerca." : "Connection interrupted: reconnecting to the current research without starting another search.");
          timer = setTimeout(() => void poll(), 5000);
        }
      }
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [refinementId, italian]);
  const editDimension = <T extends { dimensions: Record<string, number | null> }>(dimension: string, value: string, target: T): T => ({ ...target, dimensions: { ...target.dimensions, [dimension]: value === "" ? null : Number(value) } });
  const errorMessage = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;

  async function previewBatch() {
    setPreviewLoading(true); setBatchError(""); setBatchResult(null);
    try { setPreview(await api<WineSensoryBatchPreview>(`/api/v1/taste-profile/admin/batch-preview?scope=${scope}`, { method: "POST" })); }
    catch (error) { setPreview(null); setBatchError(errorMessage(error, italian ? "Impossibile calcolare l’anteprima." : "Unable to calculate the preview.")); }
    finally { setPreviewLoading(false); }
  }
  async function enrich() {
    setBusy(true); setBatchError(""); setPreview(null); setBatchResult(null); setBatchRun(null); setBatchConnectionLost(false);
    try {
      const run = await api<WineSensoryBatchRun>("/api/v1/taste-profile/admin/batches", { method: "POST", body: JSON.stringify({ limit: 50, allow_ai: true, scope }) });
      localStorage.setItem("sensory-batch-id", run.id); setBatchRun(run); setBatchRunId(run.id);
    } catch (error) { setBusy(false); setBatchError(errorMessage(error, italian ? "Impossibile avviare la generazione. Controlla l’anteprima prima di riprovare." : "Unable to start generation. Check the preview before retrying.")); }
  }
  async function approvePendingProfiles() {
    if (!await confirmDialog(italian ? "Vuoi approvare tutti i profili disponibili ancora da validare?" : "Approve every available profile that is still awaiting validation?")) return;
    setBusy(true); setBatchError(""); setBatchResult(null); setApprovalResult(null);
    try {
      setApprovalResult(await api<ApprovalResult>("/api/v1/taste-profile/admin/profiles/approve-pending", { method: "POST" }));
      await load();
    } catch (error) {
      setBatchError(errorMessage(error, italian ? "Impossibile approvare i profili." : "Unable to approve the profiles."));
    } finally { setBusy(false); }
  }
  async function saveProfile() {
    if (!editing) return;
    setBusy(true); setBatchError("");
    try {
      await api(`/api/v1/taste-profile/admin/profiles/${editing.identity_id}`, { method: "PUT", body: JSON.stringify({ dimensions: editing.dimensions, validated: editing.validated, expected_baseline_revision: editing.is_proposal ? editing.baseline_revision : undefined }) });
      setEditing(null); clearRefinement(); await load();
    } catch (error) { setBatchError(errorMessage(error, italian ? "Impossibile salvare il profilo." : "Unable to save profile.")); }
    finally { setBusy(false); }
  }
  async function regenerate(profile: WineSensoryProfile, advanced = false) {
    if (advanced) {
      setBusy(true); setBatchError(""); setEditing(null);
      setRefinementMessage(italian ? "Avvio dell'analisi Astra..." : "Starting Astra research...");
      try {
        const run = await api<SensoryRefinementRun>(`/api/v1/taste-profile/admin/profiles/${profile.identity_id}/refinements`, { method: "POST" });
        localStorage.setItem("sensory-refinement-id", run.id); setRefinementId(run.id);
      } catch (error) {
        setBusy(false); setRefinementMessage("");
        setBatchError(errorMessage(error, italian ? "Impossibile avviare l'analisi." : "Unable to start research."));
      }
      return;
    }
    setBusy(true); setBatchError(""); setBatchResult(null);
    setRowFeedback({ id: profile.identity_id, message: italian ? "Generazione assistita da AI in corso…" : "AI-assisted generation in progress…", error: false });
    try {
      const result = await api<WineSensoryProfile>(`/api/v1/taste-profile/admin/profiles/${profile.identity_id}/regenerate?allow_ai=true`, { method: "POST" });
      if (result.generation_status !== "available") throw new Error(italian ? "Nessun profilo generato. Riprova con AI." : "No profile generated. Retry with AI.");
      setRowFeedback({ id: profile.identity_id, message: italian ? "Profilo generato." : "Profile generated.", error: false });
      await load();
    } catch (error) {
      const insufficient = error instanceof ApiError && error.status === 422 && error.message.includes("No sensory profile can be inferred");
      setRowFeedback({ id: profile.identity_id, message: insufficient
        ? (italian ? "Dati insufficienti per stimare questo profilo. Completa tipologia, vitigni o denominazione e riprova." : "Insufficient data to estimate this profile. Add wine type, grapes or appellation and retry.")
        : errorMessage(error, italian ? "Impossibile generare il profilo con AI." : "Unable to generate the profile with AI."), error: !insufficient });
    } finally { setBusy(false); }
  }
  async function completeMetadata(profile: WineSensoryProfile) {
    setBusy(true); setBatchError(""); setBatchResult(null);
    setRowFeedback({ id: profile.identity_id, message: italian ? "Ricerca dei dati verificati in corso…" : "Searching verified wine data…", error: false });
    try {
      const result = await api<MetadataEnrichmentResult>(`/api/v1/taste-profile/admin/profiles/${profile.identity_id}/complete-metadata`, { method: "POST" });
      const fieldLabels: Record<string, string> = italian
        ? { type: "tipologia", region: "regione", appellation: "denominazione", grapes: "vitigni" }
        : { type: "type", region: "region", appellation: "appellation", grapes: "grapes" };
      const fields = result.metadata_updated.map((field) => fieldLabels[field] || field).join(", ");
      setRowFeedback({ id: profile.identity_id, message: `${italian ? "Dati completati" : "Data completed"}: ${fields}. ${italian ? "Profilo da validare." : "Profile requires validation."} ${italian ? "Costo AI" : "AI cost"}: $${result.estimated_cost_usd}`, error: false });
      await load();
    } catch (error) {
      setRowFeedback({ id: profile.identity_id, message: errorMessage(error, italian ? "Impossibile completare i dati con AI." : "Unable to complete data with AI."), error: true });
    } finally { setBusy(false); }
  }
  async function saveBaseline() { const baseline = editingBaseline || baselineDraft; if (!baseline.entity_key.trim()) return; setBusy(true); try { await api(editingBaseline ? `/api/v1/taste-profile/admin/baselines/${editingBaseline.id}` : "/api/v1/taste-profile/admin/baselines", { method: editingBaseline ? "PUT" : "POST", body: JSON.stringify(baseline) }); setEditingBaseline(null); setBaselineDraft(emptyBaseline); await load(); } finally { setBusy(false); } }
  async function removeBaseline(baseline: SensoryProfileBaseline) { setBusy(true); try { await api(`/api/v1/taste-profile/admin/baselines/${baseline.id}`, { method: "DELETE" }); await load(); } finally { setBusy(false); } }

  const editor = editingBaseline || baselineDraft;
  const unresolved = batchResult ? Math.max(0, batchResult.processed - batchResult.resolved - batchResult.skipped - batchResult.failed) : 0;
  const metric: Array<[string, number]> = summary ? [["profiles", summary.wines_with_profile], ["missing", summary.wines_without_profile], ["metadata", summary.inferred_from_metadata], ["AI", summary.generated_by_ai], ["validated", summary.manually_validated], ["low_confidence", summary.low_confidence]] : [];
  return <section className="settings-card settings-card-wide admin-sensory-profiles">
    <div className="settings-card-heading"><div><span>{italian ? "Gestione dei profili" : "Profile management"}</span><h3>{italian ? "Profili sensoriali dei vini" : "Wine Sensory Profiles"}</h3></div></div>
    <label className="admin-sensory-scope"><span>{italian ? "Su quali vini vuoi lavorare?" : "Which wines do you want to work on?"}</span><select value={scope} disabled={busy || loading || previewLoading} onChange={(event) => { setScope(event.target.value as SensoryAdminScope); setPreview(null); setBatchResult(null); setApprovalResult(null); setEditing(null); setRowFeedback(null); setBatchError(""); setSummary(null); setProfiles([]); setOffset(0); setFilter({ search: "", source: "", validated: "", low_confidence: false, missing: false, wine_type: "", region: "", appellation: "", grape: "", producer: "" }); }}>
      <option value="cellar">{italian ? "Cantina attiva" : "Active cellar"}</option>
      <option value="references">{italian ? "Riferimenti importati" : "Imported references"}</option>
      <option value="catalog">{italian ? "Catalogo condiviso completo" : "Entire shared catalog"}</option>
    </select></label>
    <section className="sensory-guided" aria-label={italian ? "Da dove iniziare" : "Where to start"}>
      <h4>{italian ? "Genera i profili mancanti in un unico passaggio" : "Generate missing profiles in one batch"}</h4>
      <p>{italian ? "Usa la procedura semiautomatica: controlla l’anteprima e avvia la generazione. Non devi aprire ogni vino o importare dossier." : "Use the semiautomatic workflow: check the preview and start generation. There is no need to open each wine or import dossiers."}</p>
      <p>{italian ? "I profili esistenti restano invariati. I nuovi valori sono stime: la revisione del singolo vino è facoltativa." : "Existing profiles stay unchanged. New values are estimates; reviewing individual wines is optional."}</p>
    </section>
    <div className="detail-grid admin-sensory-summary">{metric.slice(0, 2).map(([key, value]) => <div className="detail-field" key={key}><span>{label(key)}</span><strong>{value ?? 0}</strong></div>)}</div>
    <p>{scope === "cellar" ? (italian ? "Conteggi e generazione riguardano solo i vini della cantina attiva, compresi quelli archiviati. I riferimenti non presenti in questa cantina sono esclusi." : "Counts and generation cover only wines in the active cellar, including archived wines. References absent from this cellar are excluded.") : scope === "references" ? (italian ? "Conteggi e generazione riguardano solo le identità con un dossier importato. Crearne il profilo è facoltativo; alcuni vini possono essere anche nella tua cantina." : "Counts and generation cover only identities with an imported dossier. Creating their profiles is optional; some may also be in your cellar.") : (italian ? "Stai lavorando su tutte le identità del catalogo condiviso, inclusi i riferimenti importati e i vini di altre cantine." : "You are working on every shared catalog identity, including imported references and wines from other cellars.")}</p>
    <p>{italian ? "Ogni vino ha un unico profilo condiviso: una modifica può essere visibile anche nelle altre cantine che lo utilizzano." : "Each wine has one shared profile: a change may also be visible in other cellars that use it."}</p>

    <section className="admin-sensory-batch" aria-labelledby="sensory-batch-title"><div><span>{italian ? "Generazione assistita" : "Assisted generation"}</span><h4 id="sensory-batch-title">{italian ? "1. Controlla i mancanti" : "1. Check missing profiles"}</h4><p id="sensory-batch-help">{italian ? "L’anteprima non modifica nulla: indica quali vini possono ricevere un profilo dai metadati già presenti." : "The preview changes nothing: it shows which wines can receive a profile from their current metadata."}</p></div><button type="button" className="secondary compact" disabled={busy || previewLoading} aria-describedby="sensory-batch-help" onClick={() => void previewBatch()}>{previewLoading ? (italian ? "Calcolo in corso…" : "Calculating…") : italian ? "Mostra anteprima" : "Show preview"}</button><button type="button" disabled={busy || previewLoading || !preview?.missing} onClick={() => void enrich()}>{busy ? (italian ? "Generazione in corso…" : "Generating…") : italian ? "Genera mancanti con AI" : "Generate missing with AI"}</button></section>
    <p>{italian ? "2. Dopo l’anteprima, genera fino a 50 profili per volta. L’AI può completare i metadati mancanti e consumare crediti; non avvia ricerche sensoriali approfondite. La generazione riguarda i mancanti nell’ambito scelto; i filtri della lista non la limitano." : "2. After previewing, generate up to 50 profiles per run. AI may complete missing metadata and use credits; it does not start in-depth sensory research. Generation covers missing profiles in the selected scope; list filters do not limit it."}</p>
    {batchRunId ? <div className="admin-sensory-feedback admin-sensory-feedback-preview" role="status" aria-live="polite">
      <strong>{italian ? "Generazione in corso" : "Generation in progress"}</strong>
      <p>{batchRun ? <>{batchRun.processed} / {batchRun.total} {italian ? "vini esaminati" : "wines reviewed"} · {batchRun.resolved} {italian ? "profili creati" : "profiles created"}</> : (italian ? "Recupero avanzamento..." : "Retrieving progress...")}</p>
      <p>{batchConnectionLost ? (italian ? "Connessione interrotta: recupero avanzamento senza avviare una nuova generazione." : "Connection interrupted: retrieving progress without starting generation again.") : (italian ? "Puoi aggiornare la pagina: la generazione continua e ogni profilo viene salvato appena pronto." : "You can refresh the page: generation continues and each profile is saved when ready.")}</p>
    </div> : null}
    {preview ? <div className="admin-sensory-feedback admin-sensory-feedback-preview" role="status" aria-live="polite"><strong>{italian ? "Esito dell’anteprima" : "Preview result"}</strong><div className="admin-sensory-feedback-values"><span><b>{preview.missing}</b>{italian ? " senza profilo" : " without a profile"}</span><span><b>{preview.deterministic}</b>{italian ? " generabili ora" : " can be generated now"}</span><span><b>{preview.requires_ai}</b>{italian ? " richiedono AI" : " require AI"}</span></div>{[true, false].map((ready) => { const wines = (preview.wines ?? []).filter((wine) => wine.deterministic === ready); return wines.length ? <details key={String(ready)} className="admin-sensory-preview-wines" open={ready}><summary>{ready ? (italian ? "Generabili ora" : "Can be generated now") : (italian ? "Richiedono AI" : "Require AI")} ({wines.length})</summary><ul>{wines.map((wine, index) => <li key={index}><strong>{wine.name}</strong>{[wine.producer, wine.vintage].filter(Boolean).length ? ` · ${[wine.producer, wine.vintage].filter(Boolean).join(" · ")}` : ""}</li>)}</ul></details> : null; })}<p>{preview.missing ? (italian ? "Genera mancanti con AI completa i metadati quando necessario, poi calcola il profilo." : "Generate missing with AI completes metadata when needed, then calculates the profile.") : (italian ? "Non ci sono profili mancanti da generare." : "There are no missing profiles to generate.")}</p></div> : null}
    {batchResult ? <div className="admin-sensory-feedback admin-sensory-feedback-success" role="status" aria-live="polite"><strong>{batchRun?.status === "failed" ? (italian ? "Generazione interrotta" : "Generation interrupted") : (italian ? "Generazione completata" : "Generation completed")}</strong><div className="admin-sensory-feedback-values"><span><b>{batchResult.processed}</b>{italian ? " esaminati" : " reviewed"}</span><span><b>{batchResult.resolved}</b>{italian ? " profili creati" : " profiles created"}</span><span><b>{batchResult.skipped}</b>{italian ? " saltati" : " skipped"}</span>{batchResult.failed > 0 ? <span><b>{batchResult.failed}</b>{italian ? " con errore" : " failed"}</span> : null}{unresolved > 0 ? <span><b>{unresolved}</b>{italian ? " senza dati sufficienti" : " with insufficient data"}</span> : null}</div>{unresolved > 0 ? <p>{italian ? "Alcuni vini restano senza profilo: l’AI non dispone di dati sufficienti. Completa tipologia, vitigni o denominazione prima di riprovare. I profili generati sono stati salvati." : "Some wines still have no profile: AI has insufficient data. Add wine type, grapes or appellation before retrying. Generated profiles have been saved."}</p> : null}<p>{batchResult.processed === 50 ? (italian ? "Ogni esecuzione elabora al massimo 50 vini. Se restano profili mancanti, ripeti l’azione." : "Each run processes up to 50 wines. Repeat the action if profiles are still missing.") : (italian ? "I contatori in alto sono stati aggiornati." : "The counters above have been updated.")}</p></div> : null}
    {approvalResult ? <div className="admin-sensory-feedback admin-sensory-feedback-success" role="status" aria-live="polite"><strong>{italian ? "Approvazione completata" : "Approval completed"}</strong><p>{approvalResult.approved ? (italian ? `${approvalResult.approved} profili approvati.` : `${approvalResult.approved} profiles approved.`) : (italian ? "Non ci sono profili da approvare." : "There are no profiles to approve.")}</p></div> : null}
    {refinementMessage ? <p role="status" aria-live="polite">{refinementMessage}</p> : null}
    {batchError ? <div className="admin-sensory-feedback admin-sensory-feedback-error" role="alert">{batchError}</div> : null}
    <label className="admin-sensory-toggle"><input type="checkbox" checked={advanced} onChange={(event) => { setAdvanced(event.target.checked); if (!event.target.checked) { const resetFilter = { ...filter, source: "", validated: "", low_confidence: false, missing: false, wine_type: "", region: "", appellation: "", grape: "", producer: "" }; setFilter(resetFilter); void load(0, resetFilter); } }} /><span>{italian ? "Mostra strumenti avanzati" : "Show advanced tools"}</span></label>
    <div className="inline-form admin-sensory-filters"><label><span>{italian ? "Cerca vino, produttore o annata" : "Search wine, producer or vintage"}</span><input type="search" value={filter.search} onChange={(event) => setFilter({ ...filter, search: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void load(0); } }} /></label>{advanced ? <><label><span>{italian ? "Fonte" : "Source"}</span><select value={filter.source} onChange={(event) => setFilter({ ...filter, source: event.target.value })}><option value="">{italian ? "Tutte" : "All"}</option><option value="metadata">{italian ? "Metadati" : "Metadata"}</option><option value="hybrid">{label("hybrid")}</option><option value="ai">AI</option><option value="manual">{label("manual")}</option></select></label><label><span>{italian ? "Validazione" : "Validation"}</span><select value={filter.validated} onChange={(event) => setFilter({ ...filter, validated: event.target.value })}><option value="">{italian ? "Tutte" : "All"}</option><option value="true">{italian ? "Validati" : "Validated"}</option><option value="false">{italian ? "Non validati" : "Unvalidated"}</option></select></label><label className="admin-sensory-toggle"><input type="checkbox" checked={filter.low_confidence} onChange={(event) => setFilter({ ...filter, low_confidence: event.target.checked })} /><span>{italian ? "Bassa confidenza" : "Low confidence"}</span></label><label className="admin-sensory-toggle"><input type="checkbox" checked={filter.missing} onChange={(event) => setFilter({ ...filter, missing: event.target.checked })} /><span>{italian ? "Senza profilo" : "Missing profile"}</span></label>{([['wine_type', italian ? 'Tipologia' : 'Type'], ['region', italian ? 'Regione' : 'Region'], ['appellation', italian ? 'Denominazione' : 'Appellation'], ['grape', italian ? 'Uva' : 'Grape'], ['producer', italian ? 'Produttore' : 'Producer']] as const).map(([key, name]) => <label key={key}><span>{name}</span><input value={filter[key]} onChange={(event) => setFilter({ ...filter, [key]: event.target.value })} /></label>)}</> : null}<button type="button" className="secondary compact" disabled={loading} onClick={() => void load(0)}>{italian ? "Applica filtri" : "Apply filters"}</button></div>
    <details className="settings-help-panel admin-sensory-profile-list"><summary>{italian ? "Profili vino" : "Wine profiles"} ({profiles.length})</summary><div className="member-list">{profiles.map((profile) => <div className="member-row" key={profile.identity_id}><div><strong>{[profile.producer, profile.name, profile.vintage].filter(Boolean).join(" · ")}</strong><span>{profile.source === "metadata" && italian ? "metadati" : label(profile.source)} · {Math.round(profile.confidence * 100)}% · {profile.validated ? (italian ? "validato" : "validated") : (italian ? "da validare" : "unvalidated")}</span></div><div className="member-actions"><button type="button" className="secondary compact" disabled={busy} onClick={() => setEditing({ ...profile, dimensions: { ...profile.dimensions } })}>{italian ? "Modifica" : "Edit"}</button>{advanced ? <><button type="button" className="secondary compact" disabled={busy} title={italian ? "Cerca dati verificati mancanti e ricalcola il profilo; il risultato torna da validare." : "Find missing verified data and recalculate the profile; the result requires validation."} onClick={() => void completeMetadata(profile)}>{italian ? "Completa dati con AI" : "Complete data with AI"}</button><button type="button" className="secondary compact" disabled={busy || profile.validated} title={italian ? "Completa i metadati mancanti con AI e genera il profilo" : "Complete missing metadata with AI and generate the profile"} onClick={() => void regenerate(profile)}>{italian ? "Genera profilo con AI" : "Generate profile with AI"}</button>{summary?.research_enabled ? <button type="button" className="secondary compact" disabled={busy} onClick={() => void regenerate(profile, true)}>{italian ? "Approfondisci con Astra" : "Research with Astra"}</button> : null}</> : null}{rowFeedback?.id === profile.identity_id ? <p role={rowFeedback.error ? "alert" : "status"}>{rowFeedback.message}</p> : null}</div>{advanced ? <SensoryWineReview identityId={profile.identity_id} locale={locale} onChanged={() => void load()} /> : null}</div>)}</div>
    <div className="member-actions" aria-label={italian ? "Pagine dei profili" : "Profile pages"}><button type="button" className="secondary compact" disabled={loading || busy || offset === 0} onClick={() => void load(Math.max(0, offset - 30))}>{italian ? "Precedenti" : "Previous"}</button><span>{italian ? "Pagina" : "Page"} {Math.floor(offset / 30) + 1}</span><button type="button" className="secondary compact" disabled={loading || busy || !hasNext} onClick={() => void load(offset + 30)}>{italian ? "Successivi" : "Next"}</button></div>{profiles.length === 0 ? <p className="empty-state">{italian ? "Nessun profilo corrisponde ai filtri selezionati." : "No profiles match the selected filters."}</p> : null}</details>
    {editing ? <div className="settings-help-panel"><strong>{editing.name}</strong>{editing.is_proposal ? <p role="status">{italian ? "Proposta di analisi: il profilo attuale resta invariato. Applica solo dopo aver esaminato il confronto e le fonti; i valori applicati saranno una revisione manuale." : "Research proposal: the current profile is unchanged. Apply only after reviewing the comparison and sources; applied values become a manual revision."}</p> : null}{Object.entries(editing.provenance ?? {}).filter(([, item]) => item.calculation_method === "contextual_research_v1").map(([key, item]) => <details key={key}><summary>{label(key)} · {italian ? "Stima da ricerca" : "Research estimate"}: {editing.is_proposal ? `${editing.baseline_dimensions?.[key]?.toFixed(2) ?? "-"} -> ` : ""}{item.value?.toFixed(2)} ({item.lower?.toFixed(2)}–{item.upper?.toFixed(2)})</summary><p>{italian ? "Intervallo interpretativo, non una misura di accuratezza." : "Interpretative range, not an accuracy measurement."}</p><p>{item.rationale}</p>{item.evidence?.map((proof, index) => <div key={index}><blockquote>{proof.excerpt}</blockquote><a href={proof.source_url} target="_blank" rel="noopener noreferrer">{proof.publisher} ↗</a></div>)}</details>)}<div className="detail-grid">{dimensions.map((dimension) => <label key={dimension}><span>{label(dimension)}</span><input type="number" min="0" max="1" step="0.05" value={editing.dimensions[dimension] ?? ""} onChange={(event) => setEditing(editDimension(dimension, event.target.value, editing))} /></label>)}</div><label className="admin-sensory-toggle"><input type="checkbox" checked={editing.validated} onChange={(event) => setEditing({ ...editing, validated: event.target.checked })} /><span>{italian ? "Validato" : "Validated"}</span></label><div className="form-actions"><button type="button" disabled={busy} onClick={() => void saveProfile()}>{editing.is_proposal ? (italian ? "Applica proposta" : "Apply proposal") : (italian ? "Salva" : "Save")}</button><button type="button" className="secondary" onClick={() => { setEditing(null); clearRefinement(); }}>{editing.is_proposal ? (italian ? "Scarta proposta" : "Discard proposal") : (italian ? "Annulla" : "Cancel")}</button></div></div> : null}
    {advanced ? <section aria-label={italian ? "Strumenti avanzati" : "Advanced tools"}>
    <p>{italian ? "Strumenti facoltativi per approfondire un vino o modificare le regole di generazione. Non servono per la procedura ordinaria." : "Optional tools to investigate a wine or edit generation rules. They are not needed for the standard workflow."}</p>
    <details><summary>{italian ? "Biblioteca dei riferimenti — importazione facoltativa" : "Reference library — optional import"}</summary><SensoryReferencesPanel locale={locale} /></details>
    <p>{summary?.research_enabled ? (italian ? "Ricerca sensoriale sperimentale attiva tramite configurazione." : "Experimental sensory research enabled through configuration.") : (italian ? "Le nuove ricerche sensoriali a pagamento sono sospese." : "New paid sensory research is suspended.")}</p>
    <details><summary>{italian ? "Approvazione dell’intero catalogo" : "Entire catalog approval"}</summary><p>{italian ? "Si applica all’intero catalogo, indipendentemente dall’ambito scelto. Registra una tua approvazione; non verifica l’accuratezza dei valori. Non è necessaria per usare i profili." : "Records your approval; it does not verify numerical accuracy. It is not required to use profiles."}</p><button type="button" className="secondary compact" disabled={busy} onClick={() => void approvePendingProfiles()}>{italian ? "Approva tutti da validare" : "Approve all pending"}</button></details>
    <details className="settings-help-panel"><summary>{italian ? "Baseline sensoriali" : "Sensory baselines"}</summary><div className="inline-form admin-sensory-baseline-form"><label><span>{italian ? "Tipo baseline" : "Baseline type"}</span><select value={editor.entity_type} onChange={(event) => editingBaseline ? setEditingBaseline({ ...editingBaseline, entity_type: event.target.value }) : setBaselineDraft({ ...baselineDraft, entity_type: event.target.value })}><option value="grape">{label("grape")}</option><option value="appellation">{label("appellation")}</option><option value="region">{label("region")}</option><option value="wine_type">{label("wine_type")}</option></select></label><label><span>{italian ? "Chiave" : "Key"}</span><input value={editor.entity_key} onChange={(event) => editingBaseline ? setEditingBaseline({ ...editingBaseline, entity_key: event.target.value }) : setBaselineDraft({ ...baselineDraft, entity_key: event.target.value })} /></label><label><span>{italian ? "Confidenza" : "Confidence"}</span><input type="number" min="0" max="1" step="0.05" value={editor.confidence} onChange={(event) => editingBaseline ? setEditingBaseline({ ...editingBaseline, confidence: Number(event.target.value) }) : setBaselineDraft({ ...baselineDraft, confidence: Number(event.target.value) })} /></label><button type="button" disabled={busy} onClick={() => void saveBaseline()}>{editingBaseline ? (italian ? "Salva baseline" : "Save baseline") : (italian ? "Aggiungi baseline" : "Add baseline")}</button></div><div className="detail-grid">{dimensions.map((dimension) => <label key={dimension}><span>{label(dimension)}</span><input type="number" min="0" max="1" step="0.05" value={editor.dimensions[dimension] ?? ""} onChange={(event) => editingBaseline ? setEditingBaseline(editDimension(dimension, event.target.value, editingBaseline)) : setBaselineDraft(editDimension(dimension, event.target.value, baselineDraft))} /></label>)}</div><div className="member-list">{baselines.map((baseline) => <div className="member-row" key={baseline.id}><div><strong>{label(baseline.entity_type)}: {baseline.entity_key}</strong><span>{Math.round(baseline.confidence * 100)}%</span></div><div className="member-actions"><button type="button" className="secondary compact" onClick={() => setEditingBaseline({ ...baseline, dimensions: { ...baseline.dimensions } })}>{italian ? "Modifica" : "Edit"}</button><button type="button" className="danger compact" disabled={busy} onClick={() => void removeBaseline(baseline)}>{italian ? "Elimina" : "Delete"}</button></div></div>)}</div></details>
    </section> : null}
  </section>;
}

export default AdminSensoryProfilesPanel;
