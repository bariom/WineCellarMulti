import { lazy, Suspense, useEffect, useRef, type Dispatch, type FormEvent, type ReactNode, type SetStateAction } from "react";
import { aiBudgetFillRatio, formatAiBudget, formatDisplayDate } from "../../components/panelSupport";
import { translate, type TranslationKey } from "../../i18n";
import { ThemePicker } from "../../components/ThemePicker";
import { AmbassadorCard } from "./AmbassadorCard";
import { GiftVinarisCard } from "./GiftVinarisCard";
import { api } from "../../services/api";
import { openCookieConsentSettings } from "../../services/cookieConsent";
import type { BillingStatus, Locale, Passkey, PaymentPlan, PrimaryDashboardFocus, RedeemCode, Session, ThemePreference } from "../../types";

const MarketPreferences = lazy(() => import("../../components/MarketPreferences"));

type ProfileSettingsTabProps = {
  locale: Locale;
  session: Session | null;
  setSession: Dispatch<SetStateAction<Session | null>>;
  saving: boolean;
  offlineMode: boolean;
  setNotice: (notice: string) => void;
  setError: (error: string) => void;
  changeLocale: (nextLocale: Locale) => Promise<void>;
  themePreference: ThemePreference;
  changeTheme: (nextTheme: ThemePreference) => Promise<void>;
  tabletDevice: boolean;
  tabletDesktopMode: boolean;
  chooseTabletLayout: (desktop: boolean) => void;
  primaryDashboardFocus: PrimaryDashboardFocus;
  changePrimaryDashboardFocus: (nextFocus: PrimaryDashboardFocus) => Promise<void>;
  setOnboardingMode: (mode: string) => void;
  dailyWineBudgetDraft: string;
  setDailyWineBudgetDraft: (value: string) => void;
  saveDailyWineBudget: () => Promise<void>;
  /** Scroll to the subscription and focus it once, then report it done. */
  subscriptionFocusPending: boolean;
  onSubscriptionFocused: () => void;
  billingStatus: BillingStatus | null;
  showAiBudgetPanel: boolean;
  startCheckout: (plan: PaymentPlan) => void;
  openGiftPage: () => void;
  startBillingPortal: () => void;
  trialRedeemCodes: RedeemCode[];
  standardRedeemCodes: RedeemCode[];
  renderRedeemCodeRow: (code: RedeemCode, highlighted?: boolean) => ReactNode;
  redeemInput: string;
  setRedeemInput: (code: string) => void;
  redeemCode: (event: FormEvent) => void;
  freeTierLabelCount: number;
  freeTierLabelLimit: number;
  freeTierAtLabelLimit: boolean;
  passkeys: Passkey[];
  passkeyName: string;
  setPasskeyName: (name: string) => void;
  passkeyHelpOpen: boolean;
  setPasskeyHelpOpen: Dispatch<SetStateAction<boolean>>;
  registerPasskey: () => void;
  deletePasskey: (passkey: Passkey) => void;
  accountDeletionEmail: string;
  setAccountDeletionEmail: (email: string) => void;
  accountDeletionPassword: string;
  setAccountDeletionPassword: (password: string) => void;
  deleteOwnAccount: () => void;
};

/** Settings → Profile: language and look, market preferences, subscription, passkeys and the account itself. */
export default function ProfileSettingsTab({
  locale,
  session,
  setSession,
  saving,
  offlineMode,
  setNotice,
  setError,
  changeLocale,
  themePreference,
  changeTheme,
  tabletDevice,
  tabletDesktopMode,
  chooseTabletLayout,
  primaryDashboardFocus,
  changePrimaryDashboardFocus,
  setOnboardingMode,
  dailyWineBudgetDraft,
  setDailyWineBudgetDraft,
  saveDailyWineBudget,
  subscriptionFocusPending,
  onSubscriptionFocused,
  billingStatus,
  showAiBudgetPanel,
  startCheckout,
  openGiftPage,
  startBillingPortal,
  trialRedeemCodes,
  standardRedeemCodes,
  renderRedeemCodeRow,
  redeemInput,
  setRedeemInput,
  redeemCode,
  freeTierLabelCount,
  freeTierLabelLimit,
  freeTierAtLabelLimit,
  passkeys,
  passkeyName,
  setPasskeyName,
  passkeyHelpOpen,
  setPasskeyHelpOpen,
  registerPasskey,
  deletePasskey,
  accountDeletionEmail,
  setAccountDeletionEmail,
  accountDeletionPassword,
  setAccountDeletionPassword,
  deleteOwnAccount,
}: ProfileSettingsTabProps) {
  const t = (key: TranslationKey) => translate(locale, key);
  const subscriptionSectionRef = useRef<HTMLElement>(null);
  // Stops the post-scroll realignment; kept outside the focus effect so that
  // consuming the focus request does not cancel it.
  const stopSettlingRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopSettlingRef.current?.(), []);
  useEffect(() => {
    if (!subscriptionFocusPending) return;
    const frame = window.requestAnimationFrame(() => {
      const section = subscriptionSectionRef.current;
      section?.scrollIntoView({ behavior: "instant", block: "start" });
      section?.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true });
      onSubscriptionFocused();
      if (!section || typeof ResizeObserver === "undefined") return;
      stopSettlingRef.current?.();
      // Panels above may still be loading: keep the section aligned while the
      // page settles, until the user scrolls or one second has passed.
      const settle = new ResizeObserver(() => section.scrollIntoView({ behavior: "instant", block: "start" }));
      const stop = () => {
        settle.disconnect();
        window.clearTimeout(timer);
        window.removeEventListener("wheel", stop);
        window.removeEventListener("touchstart", stop);
        window.removeEventListener("keydown", stop);
        if (stopSettlingRef.current === stop) stopSettlingRef.current = null;
      };
      const timer = window.setTimeout(stop, 1000);
      settle.observe(document.body);
      window.addEventListener("wheel", stop, { passive: true });
      window.addEventListener("touchstart", stop, { passive: true });
      window.addEventListener("keydown", stop);
      stopSettlingRef.current = stop;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [subscriptionFocusPending, onSubscriptionFocused]);
  const it = locale === "it";
  return (
    <div className="settings-profile">
      <div className="settings-profile-column">
      <section className="settings-card settings-card-compact">
        <div className="settings-card-heading">
          <div>
            <span>{t("profileSection")}</span>
            <h3>{it ? "Il tuo account" : "Your account"}</h3>
          </div>
        </div>
        {session?.user_email ? <p className="settings-account-identity">
          {session.user_display_name ? <strong>{session.user_display_name}</strong> : null}
          <span>{session.user_email}</span>
        </p> : null}
        <div className="inline-form">
          {session?.authenticated && !session.is_demo && !offlineMode ? <label className="news-email-setting">
            <input
              type="checkbox"
              checked={!session.news_email_opt_out}
              disabled={saving}
              onChange={async (event) => {
                const wanted = event.currentTarget.checked;
                // Optimistic: the box follows the click at once and reverts if saving fails.
                setSession((current) => current ? { ...current, news_email_opt_out: !wanted } : current);
                try {
                  const next = await api<Session>("/api/v1/auth/preferences", { method: "PATCH", body: JSON.stringify({ news_email_opt_out: !wanted }) });
                  setSession(next);
                  setNotice(locale === "it"
                    ? (wanted ? "Riceverai le novità di Vinaris via email." : "Non riceverai più le novità di Vinaris via email.")
                    : (wanted ? "You will receive Vinaris news by e-mail." : "You will no longer receive Vinaris news by e-mail."));
                } catch (cause) {
                  setSession((current) => current ? { ...current, news_email_opt_out: wanted } : current);
                  setError(cause instanceof Error ? cause.message : "Unable to save");
                }
              }}
            />
            <span>
              <strong>{locale === "it" ? "Ricevi le novità di Vinaris via email" : "Receive Vinaris news by e-mail"}</strong>
              <small>{locale === "it" ? "Poche email sulle nuove funzioni. Puoi disattivarle quando vuoi, anche dal link in fondo a ogni email." : "A few e-mails about new features. Turn them off at any time, also from the link at the bottom of each e-mail."}</small>
            </span>
          </label> : null}
        </div>
      </section>
      <section className="settings-card settings-card-compact">
        <div className="settings-card-heading">
          <div>
            <span>{it ? "Aspetto" : "Appearance"}</span>
            <h3>{it ? "Lingua e tema" : "Language and theme"}</h3>
          </div>
        </div>
        <div className="inline-form">
          <label>
            <span>{t("language")}</span>
            <select value={locale} onChange={(event) => void changeLocale(event.target.value as Locale)}>
              <option value="en">English</option>
              <option value="it">Italiano</option>
            </select>
          </label>
          <ThemePicker value={themePreference} locale={locale} onChange={(theme) => void changeTheme(theme)} />
          {tabletDevice ? <label className="tablet-layout-setting">
            <span>{locale === "it" ? "Visualizzazione su tablet" : "Tablet display"}</span>
            <select value={tabletDesktopMode ? "desktop" : "tablet"} onChange={(event) => chooseTabletLayout(event.target.value === "desktop")}>
              <option value="tablet">{locale === "it" ? "Modalità tablet" : "Tablet mode"}</option>
              <option value="desktop">{locale === "it" ? "Modalità desktop" : "Desktop mode"}</option>
            </select>
            <small>{locale === "it" ? "Usa l’interfaccia desktop su questo tablet. Puoi tornare qui per ripristinare la modalità tablet." : "Use the desktop interface on this tablet. Return here to switch back to tablet mode."}</small>
          </label> : null}
        </div>
      </section>
      <section className="settings-card settings-card-compact">
        <div className="settings-card-heading">
          <div>
            <span>{it ? "Home e consigli" : "Home and advice"}</span>
            <h3>{it ? "Come Vinaris lavora per te" : "How Vinaris works for you"}</h3>
          </div>
        </div>
        <div className="inline-form">
          <label className="dashboard-focus-setting">
            <span>{it ? "Vista di apertura" : "Opening view"}</span>
            <select
              value={primaryDashboardFocus}
              onChange={(event) =>
                void changePrimaryDashboardFocus(
                  event.target.value as PrimaryDashboardFocus,
                )}
            >
              <option value="collector">{t("collectorFocus")}</option>
              <option value="daily">{t("dailyFocus")}</option>
              <option value="balanced">{t("balancedFocus")}</option>
              <option value="personal">{locale === "it" ? "La mia dashboard" : "My dashboard"}</option>
            </select>
            <small>{it ? "La vista della Home che trovi quando apri Vinaris. Puoi passare alle altre in ogni momento dai pulsanti in Home." : "The Home view you find when you open Vinaris. Switch to the others at any time from the buttons on Home."}</small>
          </label>
          {session ? <Suspense fallback={null}><MarketPreferences session={session} locale={locale} disabled={saving || offlineMode} onSave={setSession} onNotice={setNotice} onError={setError} onSetup={() => setOnboardingMode("open")} budget={{ value: dailyWineBudgetDraft, onChange: setDailyWineBudgetDraft, saving, onSave: saveDailyWineBudget }} /></Suspense> : null}
        </div>
      </section>
      </div>
      <div className="settings-profile-column">
      <section ref={subscriptionSectionRef} className="settings-card settings-card-compact settings-subscription-card" aria-labelledby="subscription-settings-title">
        <div className="settings-card-heading">
          <div>
            <span>{t("billing")}</span>
            <h3 id="subscription-settings-title" tabIndex={-1}>{locale === "it" ? "Abbonamento e AI Pack" : "Subscription and AI Pack"}</h3>
          </div>
          {billingStatus?.valid_until ? <strong>{formatDisplayDate(billingStatus.valid_until)}</strong> : null}
        </div>
        {session?.is_ambassador ? <AmbassadorCard until={session.ambassador_until || ""} credit={billingStatus?.ambassador_ai_credit_balance_usd || 0} locale={locale} /> : null}
        {billingStatus?.has_active_entitlement && !session?.is_ambassador ? (
          <p className="settings-status-active">{billingStatus.valid_until ? `${t("membershipValidity")}: ${it ? "fino al" : "until"} ${formatDisplayDate(billingStatus.valid_until)}` : (it ? "Abbonamento attivo" : "Subscription active")}</p>
        ) : billingStatus?.has_active_entitlement ? null : freeTierAtLabelLimit ? (
          <aside className="free-tier-limit-notice" role="status">
            <strong>{locale === "it" ? "Hai raggiunto il limite del piano gratuito" : "You reached the free-plan limit"}</strong>
            <span>{locale === "it" ? `Hai ${freeTierLabelCount} di ${freeTierLabelLimit} etichette attive. Acquista un abbonamento per aggiungerne altre.` : `You have ${freeTierLabelCount} of ${freeTierLabelLimit} active labels. Purchase a subscription to add more.`}</span>
          </aside>
        ) : session?.is_free_tier ? (
          <p className="empty-state">
            {locale === "it"
              ? `Piano gratuito: ${freeTierLabelCount} di ${freeTierLabelLimit} etichette attive. Le funzioni Premium, inclusi Ricordi e Polaroid, richiedono un abbonamento. Nel piano gratuito le funzioni AI richiedono un AI Pack.`
              : `Free tier: ${freeTierLabelCount} of ${freeTierLabelLimit} active labels. Premium features, including Memories and Polaroids, require a subscription. AI features on the free plan require an AI Pack.`}
          </p>
        ) : null}
          {showAiBudgetPanel ? (
            <div className="ai-budget-panel">
              <div className="ai-budget-head">
                <strong>{it ? "Credito AI disponibile" : "AI credit available"}</strong>
                <span>$ {formatAiBudget(billingStatus?.ai_credit_balance_usd || 0)}</span>
              </div>
              <div className="ai-budget-bar" aria-hidden="true">
                <div
                  className="ai-budget-fill"
                  style={{ width: `${aiBudgetFillRatio(billingStatus?.ai_credit_balance_usd || 0, billingStatus?.ai_credit_pack_size_usd || 0) * 100}%` }}
                />
              </div>
              <small>{it ? "Si consuma quando usi le funzioni AI: riconoscimento etichette, sommelier, ricerche." : "Used up as you use AI features: label recognition, sommelier, research."}</small>
            </div>
          ) : null}
        <div className="inline-form settings-subscription-actions">
          <button type="button" className="secondary" onClick={() => startCheckout("monthly")} disabled={saving}>
            {t("buyMonthly")}
          </button>
          <button type="button" className="secondary" onClick={() => startCheckout("annual")} disabled={saving}>
            {t("buyAnnual")}
          </button>
          {billingStatus?.can_purchase_ai_credits ? (
            <button type="button" className="secondary" onClick={() => startCheckout("ai_credits")} disabled={saving}>
              {t("buyAiCredits")}
            </button>
          ) : null}
          <button type="button" className="secondary" onClick={() => startBillingPortal()} disabled={saving}>
            {t("manageSubscription")}
          </button>
          <small>{it ? "“Gestisci abbonamento” apre la pagina sicura dei pagamenti: metodo di pagamento, ricevute, disdetta." : "“Manage subscription” opens the secure payments page: payment method, receipts, cancellation."}</small>
        </div>
        {trialRedeemCodes.length ? (
          <div className="trial-redeem-list">
            {trialRedeemCodes.map((code) => renderRedeemCodeRow(code, true))}
          </div>
        ) : null}
        <form className="inline-form" onSubmit={redeemCode}>
          <label>
            <span>{it ? "Hai un codice regalo o promozionale?" : "Have a gift or promo code?"}</span>
            <input value={redeemInput} onChange={(event) => setRedeemInput(event.target.value)} placeholder="WCM-XXXX-XXXX-XXXX-XXXX" />
          </label>
          <button type="submit" disabled={saving || !redeemInput.trim()}>
            {it ? "Usa il codice" : "Use the code"}
          </button>
        </form>
        {standardRedeemCodes.length ? (
          <div className="member-list">
            {standardRedeemCodes.map((code) => renderRedeemCodeRow(code))}
          </div>
        ) : null}
      </section>
      {offlineMode ? null : (
        <GiftVinarisCard locale={locale} onGive={openGiftPage} setNotice={setNotice} setError={setError} />
      )}
      <section className="settings-card settings-card-compact">
        <div className="settings-card-heading">
          <div>
            <span>{it ? "Sicurezza" : "Security"}</span>
            <h3>{it ? "Accesso senza password" : "Sign in without a password"}</h3>
          </div>
          <button
            type="button"
            className="help-icon-button"
            aria-expanded={passkeyHelpOpen}
            aria-controls="passkey-help-panel"
            aria-label={t("passkeyHelpLabel")}
            onClick={() => setPasskeyHelpOpen((current) => !current)}
          >
            ?
          </button>
        </div>
        {passkeyHelpOpen ? (
          <div className="settings-help-panel" id="passkey-help-panel">
            <strong>{t("passkeyHelpTitle")}</strong>
            <p>{t("passkeyHelpBody")}</p>
            <strong>{t("passkeyHelpPrerequisitesTitle")}</strong>
            <ul>
              <li>{t("passkeyHelpPrerequisiteAccount")}</li>
              <li>{t("passkeyHelpPrerequisiteBrowser")}</li>
              <li>{t("passkeyHelpPrerequisiteDevice")}</li>
              <li>{t("passkeyHelpPrerequisiteSync")}</li>
            </ul>
          </div>
        ) : null}
        <p className="settings-card-intro">{it ? "Con una passkey entri in Vinaris con l’impronta, il volto o il PIN di questo dispositivo, senza digitare la password." : "With a passkey you sign in to Vinaris with this device’s fingerprint, face or PIN, without typing your password."}</p>
        <div className="inline-form">
          <label>
            <span>{it ? "Nome del dispositivo (es. iPhone di Anna)" : "Device name (e.g. Anna’s iPhone)"}</span>
            <input value={passkeyName} onChange={(event) => setPasskeyName(event.target.value)} />
          </label>
          <button type="button" disabled={saving} onClick={() => registerPasskey()}>
            {it ? "Crea passkey" : "Create passkey"}
          </button>
        </div>
        {passkeys.length ? (
          <div className="passkey-list">
            {passkeys.map((passkey) => (
              <div className="passkey-row" key={passkey.id}>
                <div>
                  <strong>{passkey.name}</strong>
                  <span>{formatDisplayDate(passkey.created_at)}</span>
                </div>
                <button type="button" className="danger compact" disabled={saving} onClick={() => deletePasskey(passkey)}>
                  {t("delete")}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="empty-state">{it ? "Nessuna passkey: per ora accedi con email e password." : "No passkey yet: for now you sign in with e-mail and password."}</p>
        )}
      </section>
      <section className="settings-card settings-card-compact">
        <div className="settings-card-heading">
          <div>
            <span>{locale === "it" ? "Privacy" : "Privacy"}</span>
            <h3>{locale === "it" ? "Preferenze cookie" : "Cookie preferences"}</h3>
          </div>
        </div>
        <p className="settings-card-intro">
          {locale === "it"
            ? "Modifica il consenso per Google Ads e la misurazione delle conversioni."
            : "Change your consent for Google Ads and conversion measurement."}
        </p>
        <div className="form-actions">
          <button type="button" className="secondary" onClick={openCookieConsentSettings}>
            {locale === "it" ? "Gestisci preferenze cookie" : "Manage cookie preferences"}
          </button>
        </div>
      </section>
      </div>
      <section className="settings-card settings-card-wide account-danger-zone">
        <div className="settings-card-heading">
          <div>
            <span>{t("dangerZone")}</span>
            <h3>{t("deleteAccount")}</h3>
          </div>
        </div>
        <p>{t("deleteAccountHelp")}</p>
        <div className="account-deletion-preserved">
          <strong>{t("deleteAccountPreservedTitle")}</strong>
          <span>{t("deleteAccountPreservedHelp")}</span>
        </div>
        <div className="inline-form account-deletion-form">
          <label>
            <span>{t("confirmEmail")}: {session?.user_email}</span>
            <input
              type="email"
              autoComplete="off"
              value={accountDeletionEmail}
              onChange={(event) => setAccountDeletionEmail(event.target.value)}
            />
          </label>
          <label>
            <span>{t("currentPassword")}</span>
            <input
              type="password"
              autoComplete="current-password"
              value={accountDeletionPassword}
              onChange={(event) => setAccountDeletionPassword(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="danger"
            disabled={
              saving
              || !accountDeletionPassword
              || accountDeletionEmail.trim().toLowerCase()
                !== (session?.user_email || "").toLowerCase()
            }
            onClick={() => void deleteOwnAccount()}
          >
            {t("deleteAccountPermanently")}
          </button>
        </div>
      </section>
    </div>
  );
}
