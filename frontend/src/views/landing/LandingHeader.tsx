import { useEffect, useRef, useState } from "react";
import type { Locale } from "../../types";
import type { LandingCopy } from "./content";
import { highFetchPriority } from "../../utils/fetchPriority";

type LandingHeaderProps = {
  copy: LandingCopy;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  onLogin: () => void;
  onRegister: () => void;
  onDemo: () => void;
  demoLoading?: boolean;
  onOpenNews: () => void;
};

/** A small play sign: the demo is something to try, not a page to read. */
export function PlayMark() {
  return <svg className="marketing-play-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5v9l7.5-4.5z" /></svg>;
}

export default function LandingHeader({ copy, locale, onLocaleChange, onLogin, onRegister, onDemo, demoLoading = false, onOpenNews }: LandingHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [showMobileLogin, setShowMobileLogin] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 18);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const closeMenu = (event: KeyboardEvent | PointerEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") setMenuOpen(false);
        return;
      }
      if (!headerRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("keydown", closeMenu);
    window.addEventListener("pointerdown", closeMenu);
    return () => {
      window.removeEventListener("keydown", closeMenu);
      window.removeEventListener("pointerdown", closeMenu);
    };
  }, [menuOpen]);

  useEffect(() => {
    const closeOnWideViewport = () => {
      if (window.innerWidth > 1160) setMenuOpen(false);
    };
    window.addEventListener("resize", closeOnWideViewport, { passive: true });
    return () => window.removeEventListener("resize", closeOnWideViewport);
  }, []);

  useEffect(() => {
    const updateMobileLogin = () => setShowMobileLogin(window.innerWidth <= 600);
    updateMobileLogin();
    window.addEventListener("resize", updateMobileLogin, { passive: true });
    return () => window.removeEventListener("resize", updateMobileLogin);
  }, []);

  const navItems = [
    ["#product", copy.nav.product],
    ["#news", copy.nav.news],
    [locale === "it" ? "/it/prezzi/" : "/pricing/", copy.nav.pricing],
    [locale === "it" ? "/it/guide/" : "/en/guides/", copy.nav.guides],
    [locale === "it" ? "/it/blog/" : "/en/blog/", copy.nav.blog],
  ];

  return (
    <header ref={headerRef} className={`marketing-header${scrolled ? " is-scrolled" : ""}`}>
      <a className="marketing-brand" href="#top" aria-label="Vinaris">
        <img src="/icons/icon-192.png" alt="" width="42" height="42" {...highFetchPriority} />
        <span><strong>Vinaris</strong><small>{copy.header.tagline}</small></span>
      </a>
      {showMobileLogin ? <button type="button" className="marketing-button secondary compact marketing-mobile-login" onClick={onLogin}>{copy.header.login}</button> : null}
      <button
        type="button"
        className="marketing-menu-toggle"
        aria-expanded={menuOpen}
        aria-controls="marketing-navigation"
        aria-label={menuOpen ? copy.header.close : copy.header.menu}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <i /><i /><i />
      </button>
      <div id="marketing-navigation" className={`marketing-header-panel${menuOpen ? " is-open" : ""}`}>
        <nav aria-label={copy.nav.product}>
          {navItems.map(([href, label]) => <a href={href} key={href} onClick={(event) => {
            setMenuOpen(false);
            // The updates are a panel, not a section: the link opens it instead of scrolling.
            if (href === "#news") { event.preventDefault(); onOpenNews(); }
          }}>{label}</a>)}
        </nav>
        <div className="marketing-header-actions">
          <label>
            <span className="sr-only">{copy.header.language}</span>
            <select value={locale} onChange={(event) => onLocaleChange(event.target.value as Locale)} aria-label={copy.header.language}>
              <option value="it">IT</option>
              <option value="en">EN</option>
            </select>
          </label>
          <button type="button" className="marketing-button text marketing-menu-login" onClick={() => { setMenuOpen(false); onLogin(); }}>{copy.header.login}</button>
          <button type="button" className="marketing-button secondary compact marketing-header-demo" onClick={() => { setMenuOpen(false); onDemo(); }} disabled={demoLoading}><PlayMark />{copy.header.demo}</button>
          <button type="button" className="marketing-button primary compact" onClick={() => { setMenuOpen(false); onRegister(); }}>{copy.header.register}</button>
        </div>
      </div>
    </header>
  );
}
