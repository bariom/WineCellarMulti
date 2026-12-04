// Generates the static, crawlable public pages: the cellar guides (IT/EN), the
// guide indexes, the blog (IT/EN, with RSS), the about pages, the 404 page and
// sitemap.xml. Guide text lives in scripts/seo-guides/<id>.mjs, blog posts in
// content/blog/<locale>/<slug>.md (docs/BLOG.md). Run `npm run generate:seo-guides`
// after editing any of them, then commit the generated files.
//
// Sitemap lastmod values are honest: the last commit that touched each page's
// source, or today when that source has uncommitted changes.
import { execFileSync } from "node:child_process";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import drinkNext from "./seo-guides/drink-next.mjs";
import drinkingWindows from "./seo-guides/drinking-windows.mjs";
import cellarOrganisation from "./seo-guides/cellar-organisation.mjs";
import spreadsheetVsApp from "./seo-guides/spreadsheet-vs-app.mjs";
import cellartrackerAlternative from "./seo-guides/cellartracker-alternative.mjs";
import spreadsheetImport from "./seo-guides/spreadsheet-import.mjs";
// The features and about pages reuse the landing copy so the two never drift apart.
import { landingStory } from "../src/views/landing/story.ts";
import { landingCopy } from "../src/views/landing/content.ts";
import { loadPosts } from "./blog/posts.mjs";

const publicRoot = new URL("../public/", import.meta.url);
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const siteUrl = "https://vinaris.app";
const contactEmail = "info@vinaris.app";
const author = { "@type": "Person", name: "Omar Bariffi", url: "https://www.linkedin.com/in/omarbariffi/" };
const organization = {
  "@type": "Organization",
  "@id": `${siteUrl}/#organization`,
  name: "Vinaris",
  url: `${siteUrl}/`,
  logo: { "@type": "ImageObject", url: `${siteUrl}/icons/icon-512.png` },
  email: contactEmail,
};
// The guides first went live on this date (git: "Add consent mode and SEO guides").
const guidesPublished = "2026-09-02";

const guides = [drinkNext, drinkingWindows, cellarOrganisation, spreadsheetVsApp, spreadsheetImport, cellartrackerAlternative];

function today() {
  return new Date().toISOString().slice(0, 10);
}

function lastModified(paths) {
  try {
    const dirty = execFileSync("git", ["status", "--porcelain", "--", ...paths], { cwd: repoRoot, encoding: "utf8" }).trim();
    if (dirty) return today();
    const date = execFileSync("git", ["log", "-1", "--format=%cs", "--", ...paths], { cwd: repoRoot, encoding: "utf8" }).trim();
    return date || today();
  } catch {
    return today();
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character]);
}

function withFinalNewline(value) {
  return value.endsWith("\n") ? value : `${value}\n`;
}

// Rendered titles must be 30-60 characters. Add the brand only when it fits.
function pageTitle(title) {
  const branded = `${title} | Vinaris`;
  if (branded.length <= 60) return branded;
  if (title.length >= 30 && title.length <= 60) return title;
  throw new Error(`Title outside 30-60 characters: "${title}" (${title.length})`);
}

function checkDescription(description, where) {
  if (description.length < 110 || description.length > 160) {
    throw new Error(`Meta description for ${where} is ${description.length} characters; keep it within 110-160.`);
  }
  return description;
}

const guidesPath = (locale) => (locale === "it" ? "/it/guide/" : "/en/guides/");
const pricingPath = (locale) => (locale === "it" ? "/it/prezzi/" : "/pricing/");
const aboutPath = (locale) => (locale === "it" ? "/it/chi-siamo/" : "/about/");
const featuresPath = (locale) => (locale === "it" ? "/it/funzioni/" : "/features/");
const blogPath = (locale) => (locale === "it" ? "/it/blog/" : "/en/blog/");
const postPath = (post) => `${blogPath(post.locale)}${post.slug}/`;
const feedPath = (locale) => `${blogPath(locale)}feed.xml`;

function pathFor(locale, guide) {
  return `${guidesPath(locale)}${guide[locale].slug}/`;
}

const chrome = {
  it: { tagline: "Cantina digitale per collezionisti", guides: "Guide", blog: "Blog", pricing: "Prezzi", features: "Funzioni", about: "Chi siamo", contact: "Contatti", privacy: "Privacy", terms: "Condizioni", cta: "Crea la tua cantina", ogLocale: "it_IT" },
  en: { tagline: "Digital cellar for collectors", guides: "Guides", blog: "Blog", pricing: "Pricing", features: "Features", about: "About", contact: "Contact", privacy: "Privacy", terms: "Terms", cta: "Build your cellar", ogLocale: "en_GB" },
};

// HeyCatch analytics for the static pages (no build step): the exact SDK version,
// unbatched because every navigation is a full page load, and nothing captured
// until the visitor accepted analytics cookies in the app's banner.
const heycatchScript = '<script type="module">import{analytics}from"https://esm.sh/@heycatch/sdk@0.8.5";let consent=null;try{consent=JSON.parse(localStorage.getItem("vinaris.cookie-consent")||"null")}catch{}const allowed=consent?.analytics===true;analytics.init({projectKey:"hck_pk_ReYnCnP_IDBPiL4ph4SBuNBMEk6Drc9y",install:{framework:"web",agent:"claude-code"},requestBatching:false,optOutCapturingByDefault:!allowed});if(allowed)analytics.optInCapturing();</script>';

function head({ locale, title, description, path, alternatePath, ogType, image, structuredData, feed, article }) {
  const otherLocale = locale === "it" ? "en" : "it";
  const fullTitle = pageTitle(title);
  const imageUrl = `${siteUrl}${image}`;
  // A page without an equivalent in the other language names no alternate for it.
  const alternate = alternatePath ? `<link rel="alternate" hreflang="${otherLocale}" href="${siteUrl}${alternatePath}">` : "";
  const rss = feed ? `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(feed.title)}" href="${siteUrl}${feed.path}">` : "";
  const articleMeta = article ? `<meta property="article:published_time" content="${article.published}"><meta property="article:modified_time" content="${article.modified}"><meta property="article:author" content="${author.url}">` : "";
  return `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="index,follow"><title>${escapeHtml(fullTitle)}</title><meta name="description" content="${escapeHtml(checkDescription(description, path))}"><link rel="canonical" href="${siteUrl}${path}"><link rel="alternate" hreflang="${locale}" href="${siteUrl}${path}">${alternate}<link rel="alternate" hreflang="x-default" href="${siteUrl}/">${rss}${articleMeta}<meta property="og:type" content="${ogType}"><meta property="og:site_name" content="Vinaris"><meta property="og:locale" content="${chrome[locale].ogLocale}"><meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(description)}"><meta property="og:url" content="${siteUrl}${path}"><meta property="og:image" content="${imageUrl}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${escapeHtml(title)}"><meta name="twitter:description" content="${escapeHtml(description)}"><meta name="twitter:image" content="${imageUrl}"><link rel="icon" href="/icons/icon-192.png" type="image/png"><link rel="stylesheet" href="/guides.css">${heycatchScript}${structuredData ? `<script type="application/ld+json">${JSON.stringify(structuredData)}</script>` : ""}</head>`;
}

function header(locale, alternatePath) {
  const copy = chrome[locale];
  const otherLocale = locale === "it" ? "en" : "it";
  const blog = blogPosts[locale].length ? `<a href="${blogPath(locale)}">${copy.blog}</a>` : "";
  return `<header><a class="brand" href="/?lang=${locale}">Vinaris <span>· ${copy.tagline}</span></a><nav><a href="${guidesPath(locale)}">${copy.guides}</a>${blog}<a href="${pricingPath(locale)}">${copy.pricing}</a><a href="${alternatePath}" lang="${otherLocale}">${otherLocale.toUpperCase()}</a><a class="header-cta" href="/?signup=1&amp;lang=${locale}">${copy.cta}</a></nav></header>`;
}

function footer(locale) {
  const copy = chrome[locale];
  const blog = blogPosts[locale].length ? `<a href="${blogPath(locale)}">${copy.blog}</a>` : "";
  return `<footer><a href="${featuresPath(locale)}">${copy.features}</a><a href="${guidesPath(locale)}">${copy.guides}</a>${blog}<a href="${pricingPath(locale)}">${copy.pricing}</a><a href="${aboutPath(locale)}">${copy.about}</a><a href="mailto:${contactEmail}">${copy.contact}</a><a href="/privacy?lang=${locale}">${copy.privacy}</a><a href="/terms?lang=${locale}">${copy.terms}</a><span>© ${new Date().getFullYear()} Vinaris · Omar Bariffi</span></footer>`;
}

function sectionHtml(section) {
  const paragraphs = section.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("");
  const list = section.list?.length ? `<ul>${section.list.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "";
  const table = section.table
    ? `<div class="compare-wrap"><table class="compare"><caption>${escapeHtml(section.table.caption)}</caption><thead><tr>${section.table.columns.map((column) => `<th scope="col">${escapeHtml(column)}</th>`).join("")}</tr></thead><tbody>${section.table.rows.map(([label, ...cells]) => `<tr><th scope="row">${escapeHtml(label)}</th>${cells.map((cell, index) => `<td data-label="${escapeHtml(section.table.columns[index + 1])}">${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>${section.table.note ? `<p class="table-note">${escapeHtml(section.table.note)}</p>` : ""}`
    : "";
  return `<section><h2>${escapeHtml(section.heading)}</h2>${paragraphs}${table}${list}</section>`;
}

function guidePage(locale, guide) {
  const content = guide[locale];
  const otherLocale = locale === "it" ? "en" : "it";
  const currentPath = pathFor(locale, guide);
  const alternatePath = pathFor(otherLocale, guide);
  const image = `/og/guide-${content.slug}.jpg`;
  const copy = locale === "it"
    ? { eyebrow: "Guida per la cantina", byline: "Di", published: "Pubblicata il", updated: "aggiornata il", ctaTitle: "Trasforma la cantina in decisioni più semplici.", ctaBody: "Organizza bottiglie, posizioni, finestre di beva e memoria degustativa in un unico spazio privato.", disclaimer: "Le indicazioni sulla maturità sono supporto gestionale: conservazione e condizioni della singola bottiglia restano determinanti.", more: "Altre guide", all: "Tutte le guide" }
    : { eyebrow: "Cellar guide", byline: "By", published: "Published", updated: "updated", ctaTitle: "Turn your cellar into simpler decisions.", ctaBody: "Organise bottles, locations, drinking windows, and tasting memory in one private place.", disclaimer: "Maturity guidance supports cellar management: storage and the condition of each bottle remain decisive.", more: "More guides", all: "All guides" };
  const dateModified = guide.dateModified;
  const published = guide.published ?? guidesPublished;
  const formatDate = (value) => new Intl.DateTimeFormat(locale === "it" ? "it-CH" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
  const related = guides.filter((item) => item.id !== guide.id).map((item) => `<a href="${pathFor(locale, item)}">${escapeHtml(item[locale].title)}</a>`).join("");
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: content.title,
    description: content.description,
    image: [`${siteUrl}${image}`],
    datePublished: published,
    dateModified,
    author,
    publisher: organization,
    inLanguage: locale,
    mainEntityOfPage: `${siteUrl}${currentPath}`,
  };
  const faq = content.faq?.length
    ? `<section class="faq"><h2>${locale === "it" ? "Domande frequenti" : "Frequently asked questions"}</h2>${content.faq.map(({ question, answer }) => `<details><summary>${escapeHtml(question)}</summary><p>${escapeHtml(answer)}</p></details>`).join("")}</section>`
    : "";
  const graph = content.faq?.length
    ? { "@context": "https://schema.org", "@graph": [{ ...structuredData, "@context": undefined }, { "@type": "FAQPage", mainEntity: content.faq.map(({ question, answer }) => ({ "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text: answer } })) }] }
    : structuredData;
  return `<!doctype html>
<html lang="${locale}">${head({ locale, title: content.title, description: content.description, path: currentPath, alternatePath, ogType: "article", image, structuredData: graph })}
<body>${header(locale, alternatePath)}<main><nav class="crumb" aria-label="Breadcrumb"><a href="/?lang=${locale}">Vinaris</a><span>/</span><a href="${guidesPath(locale)}">${chrome[locale].guides}</a></nav><article><p class="eyebrow">${copy.eyebrow}</p><h1>${escapeHtml(content.title)}</h1><p class="byline">${copy.byline} <a href="${aboutPath(locale)}">Omar Bariffi</a> · ${copy.published} <time datetime="${published}">${formatDate(published)}</time>${dateModified !== published ? `, ${copy.updated} <time datetime="${dateModified}">${formatDate(dateModified)}</time>` : ""}</p><p class="lead">${escapeHtml(content.lead)}</p>${content.sections.map(sectionHtml).join("")}${faq}<aside class="disclaimer">${content.disclaimer ?? copy.disclaimer}</aside></article><section class="cta"><p class="eyebrow">Vinaris</p><h2>${copy.ctaTitle}</h2><p>${copy.ctaBody}</p><a href="/?signup=1&amp;lang=${locale}">${chrome[locale].cta}</a></section><section class="related"><p class="eyebrow">${copy.more}</p><div>${related}</div><p class="related-all"><a href="${guidesPath(locale)}">${copy.all} →</a></p></section></main>${footer(locale)}</body></html>`;
}

function guideIndex(locale) {
  const copy = locale === "it"
    ? { title: "Guide per organizzare e vivere meglio la cantina", h1: "Guide per organizzare e vivere meglio la cantina", description: "Guide pratiche per collezionisti: quale bottiglia aprire oggi, finestre di beva, organizzare la cantina, Excel o app e come importare il tuo foglio.", eyebrow: "Guide Vinaris", lead: "Strumenti pratici per trasformare bottiglie, annate e memoria degustativa in decisioni più semplici.", read: "Leggi la guida" }
    : { title: "Wine cellar guides for collectors", h1: "Guides for organising and enjoying your wine cellar", description: "Practical guides for collectors: which bottle to open today, drinking windows, organising a cellar, spreadsheet or app, and importing your spreadsheet.", eyebrow: "Vinaris guides", lead: "Practical tools for turning bottles, vintages, and tasting memory into simpler decisions.", read: "Read the guide" };
  const categories = locale === "it"
    ? { "drink-next": "Bere bene oggi", "drinking-windows": "Finestre di beva", "cellar-organisation": "Gestione della cantina", "spreadsheet-vs-app": "Scegli il tuo sistema", "spreadsheet-import": "Dal foglio alla cantina", "cellartracker-alternative": "Cambiare app" }
    : { "drink-next": "Drink well today", "drinking-windows": "Drinking windows", "cellar-organisation": "Cellar management", "spreadsheet-vs-app": "Choose your system", "spreadsheet-import": "From sheet to cellar", "cellartracker-alternative": "Switching apps" };
  const cards = guides.map((guide) => `<article><p class="eyebrow">${categories[guide.id]}</p><h2>${escapeHtml(guide[locale].title)}</h2><p>${escapeHtml(guide[locale].description)}</p><a href="${pathFor(locale, guide)}">${copy.read} <span aria-hidden="true">→</span></a></article>`).join("");
  const otherLocale = locale === "it" ? "en" : "it";
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: copy.title,
    description: copy.description,
    inLanguage: locale,
    url: `${siteUrl}${guidesPath(locale)}`,
    publisher: organization,
    hasPart: guides.map((guide) => ({ "@type": "BlogPosting", headline: guide[locale].title, url: `${siteUrl}${pathFor(locale, guide)}` })),
  };
  return `<!doctype html><html lang="${locale}">${head({ locale, title: copy.title, description: copy.description, path: guidesPath(locale), alternatePath: guidesPath(otherLocale), ogType: "website", image: `/og/guides-${locale}.jpg`, structuredData })}<body>${header(locale, guidesPath(otherLocale))}<main><section class="guide-index-hero"><p class="eyebrow">${copy.eyebrow}</p><h1>${copy.h1}</h1><p class="lead">${copy.lead}</p></section><section class="guide-grid">${cards}</section></main>${footer(locale)}</body></html>`;
}

function aboutPage(locale) {
  const otherLocale = locale === "it" ? "en" : "it";
  const copy = locale === "it"
    ? {
        title: "Chi siamo: chi costruisce Vinaris e dove",
        description: "Chi costruisce Vinaris, la cantina digitale per collezionisti di vino: Omar Bariffi, collezionista in Ticino. Dove siamo e come scriverci.",
        eyebrow: "Chi siamo",
        h1: "Chi costruisce Vinaris",
        lead: "Vinaris è una cantina digitale privata per collezionisti di vino, costruita in Ticino, in Svizzera, da Omar Bariffi.",
        sections: [
          { heading: "Chi c’è dietro Vinaris?", paragraphs: ["Vinaris è costruito da Omar Bariffi, collezionista di vino in Ticino e fondatore di Vinaris. Il lavoro sull’app è iniziato nel 2026."] },
          { heading: "Dove ha sede Vinaris?", paragraphs: ["Vinaris ha sede in Ticino, in Svizzera. I prezzi sono in franchi svizzeri e l’app è disponibile in italiano e in inglese."] },
          { heading: "Cosa fa Vinaris?", paragraphs: ["Vinaris tiene in ordine la cantina che possiedi: cosa hai e dove si trova, quando aprire ogni bottiglia e quanto vale oggi."], list: ["Bottiglie, posizioni, quantità e prezzo d’acquisto", "Finestre di beva per ogni bottiglia, divise in fasi", "Stime di valore dai prezzi delle enoteche, con le fonti linkate", "Un sommelier AI che suggerisce cosa aprire dalla tua cantina", "Gratis fino a 15 etichette attive; Riserva a CHF 6 al mese"] },
          { heading: "Come posso contattare Vinaris?", paragraphs: ["Scrivi a info@vinaris.app. Se hai già un account, puoi usare anche il modulo di contatto dentro l’app."] },
        ],
        write: "Scrivi a info@vinaris.app",
        profile: "Omar Bariffi su LinkedIn",
      }
    : {
        title: "About Vinaris: who builds it and where",
        description: "Who builds Vinaris, the digital wine cellar for collectors: Omar Bariffi, a wine collector in Ticino, Switzerland. Where we are and how to write to us.",
        eyebrow: "About",
        h1: "Who builds Vinaris",
        lead: "Vinaris is a private digital wine cellar for collectors, built in Ticino, Switzerland, by Omar Bariffi.",
        sections: [
          { heading: "Who is behind Vinaris?", paragraphs: ["Vinaris is built by Omar Bariffi, a wine collector in Ticino and the founder of Vinaris. Work on the app started in 2026."] },
          { heading: "Where is Vinaris based?", paragraphs: ["Vinaris is based in Ticino, Switzerland. Prices are in Swiss francs and the app is available in Italian and English."] },
          { heading: "What does Vinaris do?", paragraphs: ["Vinaris keeps track of the cellar you own: what you have and where it is, when to open each bottle and what it is worth today."], list: ["Bottles, storage locations, quantities and purchase price", "A drinking window for every bottle, split into stages", "Value estimates from wine-shop prices, with the sources linked", "An AI sommelier that suggests what to open from your own cellar", "Free up to 15 active labels; Reserve at CHF 6 a month"] },
          { heading: "How can I contact Vinaris?", paragraphs: ["Write to info@vinaris.app. If you already have an account, you can also use the contact form inside the app."] },
        ],
        write: "Write to info@vinaris.app",
        profile: "Omar Bariffi on LinkedIn",
      };
  const landing = landingCopy[locale];
  const valueFaq = landing.conversion.faq.find((item) => item.question.includes(locale === "it" ? "stime di valore" : "value estimates"));
  if (!valueFaq) throw new Error("Value-estimate FAQ not found in the landing copy");
  copy.sections.splice(1, 0, {
    heading: locale === "it" ? "Perché esiste Vinaris?" : "Why does Vinaris exist?",
    paragraphs: [`«${landing.origin.body}» (Omar Bariffi)`],
  });
  copy.sections.splice(4, 0, {
    heading: locale === "it" ? "Da dove vengono le stime di valore?" : "Where do the value estimates come from?",
    paragraphs: [valueFaq.answer],
  });
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    name: copy.title,
    url: `${siteUrl}${aboutPath(locale)}`,
    inLanguage: locale,
    mainEntity: {
      ...organization,
      founder: author,
      address: { "@type": "PostalAddress", addressRegion: "Ticino", addressCountry: "CH" },
      contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: contactEmail, availableLanguage: ["it", "en"] },
    },
  };
  return `<!doctype html><html lang="${locale}">${head({ locale, title: copy.title, description: copy.description, path: aboutPath(locale), alternatePath: aboutPath(otherLocale), ogType: "website", image: `/og/about-${locale}.jpg`, structuredData })}<body>${header(locale, aboutPath(otherLocale))}<main><article><p class="eyebrow">${copy.eyebrow}</p><h1>${copy.h1}</h1><p class="lead">${copy.lead}</p>${copy.sections.map(sectionHtml).join("")}<p class="about-actions"><a class="header-cta" href="mailto:${contactEmail}">${copy.write}</a><a href="${author.url}" rel="me noopener" target="_blank">${copy.profile}</a></p></article></main>${footer(locale)}</body></html>`;
}

function featuresPage(locale) {
  const otherLocale = locale === "it" ? "en" : "it";
  const story = landingStory[locale];
  const copy = locale === "it"
    ? { title: "Funzioni di Vinaris, la app per la cantina", description: "Funzioni di Vinaris: inventario, posizioni, finestre di beva, valore con fonti, sommelier AI, ricordi, import da Excel e CellarTracker. Gratis per 15 etichette.", eyebrow: "Funzioni", h1: "Cosa fa Vinaris per la tua cantina", essentials: "Le basi", beyond: "Oltre l’inventario", more: "E inoltre", plans: "Alcune funzioni, come i ricordi fotografici e la scelta allo scaffale, richiedono Riserva (CHF 6 al mese o CHF 60 all’anno). Le funzioni AI usano un AI Pack prepagato.", cta: "Vedi i prezzi" }
    : { title: "Vinaris features: the wine cellar app in detail", description: "Vinaris features: inventory, locations, drinking windows, value with sources, AI sommelier, memories, Excel and CellarTracker import. Free up to 15 labels.", eyebrow: "Features", h1: "What Vinaris does for your cellar", essentials: "The essentials", beyond: "Beyond inventory", more: "And more", plans: "Some features, such as photo memories and the shelf scan, need Reserve (CHF 6 a month or CHF 60 a year). AI features use a prepaid AI Pack.", cta: "See pricing" };
  const pillars = story.pillars.items.map((item) => `<section><h2>${escapeHtml(item.title)}</h2><p>${escapeHtml(item.body)}</p></section>`).join("");
  const essentials = `<section><h2>${copy.essentials}</h2><p>${escapeHtml(story.essentials.body)}</p><ul>${story.essentials.items.map((item) => `<li><strong>${escapeHtml(item.title)}.</strong> ${escapeHtml(item.body)}</li>`).join("")}</ul></section>`;
  const beyond = story.beyond.features.map((feature) => `<section><p class="eyebrow">${escapeHtml(feature.tag)}</p><h2>${escapeHtml(feature.title)}</h2><p>${escapeHtml(feature.body)}</p><ul>${feature.points.map((point) => `<li>${escapeHtml(point)}</li>`).join("")}</ul></section>`).join("");
  const more = `<section><h2>${copy.more}</h2><ul>${story.beyond.more.map((item) => `<li><strong>${escapeHtml(item.title)}.</strong> ${escapeHtml(item.body)}</li>`).join("")}</ul></section>`;
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: copy.title,
    description: copy.description,
    url: `${siteUrl}${featuresPath(locale)}`,
    inLanguage: locale,
    publisher: organization,
    about: { "@type": "SoftwareApplication", name: "Vinaris", applicationCategory: "LifestyleApplication", operatingSystem: "Web", url: `${siteUrl}/` },
  };
  return `<!doctype html><html lang="${locale}">${head({ locale, title: copy.title, description: copy.description, path: featuresPath(locale), alternatePath: featuresPath(otherLocale), ogType: "website", image: `/og/features-${locale}.jpg`, structuredData })}<body>${header(locale, featuresPath(otherLocale))}<main><article><p class="eyebrow">${copy.eyebrow}</p><h1>${copy.h1}</h1><p class="lead">${escapeHtml(story.hero.lead)}</p>${pillars}${essentials}<h2 class="features-divider">${copy.beyond}</h2>${beyond}${more}<aside class="disclaimer">${copy.plans} <a href="${pricingPath(locale)}">${copy.cta} →</a></aside></article></main>${footer(locale)}</body></html>`;
}

const blogCopy = {
  it: {
    eyebrow: "Il blog di Vinaris",
    indexTitle: "Il blog di Vinaris: vino, cantina e collezione",
    indexH1: "Storie e appunti dalla cantina",
    indexDescription: "Il blog di Vinaris: appunti di un collezionista su vino, annate, cantina e bottiglie da aprire, scritti in Ticino da Omar Bariffi. Nuovi articoli ogni mese.",
    indexLead: "Annate, bottiglie aperte, viaggi in cantina e quello che si impara collezionando: appunti scritti da chi il vino lo vive, non da un catalogo.",
    read: "Leggi l'articolo",
    byline: "Di",
    published: "Pubblicato il",
    updated: "aggiornato il",
    minutes: (count) => `${count} min di lettura`,
    ctaTitle: "Tieni la tua cantina come un collezionista.",
    ctaBody: "Bottiglie, posizioni, finestre di beva, valore e ricordi delle degustazioni in un unico spazio privato. Gratis fino a 15 etichette.",
    more: "Altri articoli",
    all: "Tutti gli articoli",
    feed: "Feed RSS del blog di Vinaris",
    rss: "Segui con RSS",
  },
  en: {
    eyebrow: "The Vinaris blog",
    indexTitle: "The Vinaris blog: wine, cellars and collecting",
    indexH1: "Stories and notes from the cellar",
    indexDescription: "The Vinaris blog: a collector's notes on wine, vintages, cellars and which bottles to open, written in Ticino by Omar Bariffi. New articles every month.",
    indexLead: "Vintages, opened bottles, cellar visits and what collecting teaches you: notes from someone who lives with wine, not from a catalogue.",
    read: "Read the article",
    byline: "By",
    published: "Published",
    updated: "updated",
    minutes: (count) => `${count} min read`,
    ctaTitle: "Keep your cellar like a collector.",
    ctaBody: "Bottles, locations, drinking windows, value and tasting memories in one private place. Free up to 15 labels.",
    more: "More articles",
    all: "All articles",
    feed: "Vinaris blog RSS feed",
    rss: "Follow with RSS",
  },
};

const formatDay = (locale, value) => new Intl.DateTimeFormat(locale === "it" ? "it-CH" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
const postImage = (post) => post.image || `/og/blog-${post.slug}.jpg`;
const translationOf = (post) => (post.translation ? blogPosts[post.locale === "it" ? "en" : "it"].find((item) => item.slug === post.translation) : null);

function blogIndex(locale) {
  const copy = blogCopy[locale];
  const otherLocale = locale === "it" ? "en" : "it";
  const cards = blogPosts[locale].map((post) => `<article><p class="eyebrow">${escapeHtml(post.category || formatDay(locale, post.date))}</p><h2>${escapeHtml(post.title)}</h2><p>${escapeHtml(post.description)}</p><p class="post-meta"><time datetime="${post.date}">${formatDay(locale, post.date)}</time> · ${copy.minutes(post.minutes)}</p><a href="${postPath(post)}">${copy.read} <span aria-hidden="true">→</span></a></article>`).join("");
  const alternatePath = blogPosts[otherLocale].length ? blogPath(otherLocale) : null;
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "Blog",
    name: copy.indexTitle,
    description: copy.indexDescription,
    inLanguage: locale,
    url: `${siteUrl}${blogPath(locale)}`,
    publisher: organization,
    blogPost: blogPosts[locale].map((post) => ({ "@type": "BlogPosting", headline: post.title, url: `${siteUrl}${postPath(post)}`, datePublished: post.date })),
  };
  return `<!doctype html><html lang="${locale}">${head({ locale, title: copy.indexTitle, description: copy.indexDescription, path: blogPath(locale), alternatePath, ogType: "website", image: `/og/blog-${locale}.jpg`, structuredData, feed: { title: copy.feed, path: feedPath(locale) } })}<body>${header(locale, alternatePath || `/?lang=${otherLocale}`)}<main><section class="guide-index-hero"><p class="eyebrow">${copy.eyebrow}</p><h1>${copy.indexH1}</h1><p class="lead">${copy.indexLead}</p><p class="blog-rss"><a href="${feedPath(locale)}">${copy.rss}</a></p></section><section class="guide-grid blog-grid">${cards}</section></main>${footer(locale)}</body></html>`;
}

function blogPostPage(post) {
  const { locale } = post;
  const copy = blogCopy[locale];
  const otherLocale = locale === "it" ? "en" : "it";
  const pair = translationOf(post);
  const alternatePath = pair ? postPath(pair) : null;
  const image = postImage(post);
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    image: [`${siteUrl}${image}`],
    datePublished: post.date,
    dateModified: post.updated,
    author,
    publisher: organization,
    inLanguage: locale,
    mainEntityOfPage: `${siteUrl}${postPath(post)}`,
    isPartOf: { "@type": "Blog", name: copy.indexTitle, url: `${siteUrl}${blogPath(locale)}` },
  };
  const related = blogPosts[locale].filter((item) => item.slug !== post.slug).slice(0, 3).map((item) => `<a href="${postPath(item)}">${escapeHtml(item.title)}</a>`).join("");
  const relatedSection = related ? `<section class="related"><p class="eyebrow">${copy.more}</p><div>${related}</div><p class="related-all"><a href="${blogPath(locale)}">${copy.all} →</a></p></section>` : `<section class="related"><p class="related-all"><a href="${blogPath(locale)}">${copy.all} →</a></p></section>`;
  const updated = post.updated !== post.date ? `, ${copy.updated} <time datetime="${post.updated}">${formatDay(locale, post.updated)}</time>` : "";
  return `<!doctype html>
<html lang="${locale}">${head({ locale, title: post.title, description: post.description, path: postPath(post), alternatePath, ogType: "article", image, structuredData, feed: { title: copy.feed, path: feedPath(locale) }, article: { published: post.date, modified: post.updated } })}
<body>${header(locale, alternatePath || (blogPosts[otherLocale].length ? blogPath(otherLocale) : `/?lang=${otherLocale}`))}<main><nav class="crumb" aria-label="Breadcrumb"><a href="/?lang=${locale}">Vinaris</a><span>/</span><a href="${blogPath(locale)}">${chrome[locale].blog}</a></nav><article class="blog-post"><p class="eyebrow">${escapeHtml(post.category || copy.eyebrow)}</p><h1>${escapeHtml(post.title)}</h1><p class="byline">${copy.byline} <a href="${aboutPath(locale)}">Omar Bariffi</a> · ${copy.published} <time datetime="${post.date}">${formatDay(locale, post.date)}</time>${updated} · ${copy.minutes(post.minutes)}</p><p class="lead">${escapeHtml(post.description)}</p>${post.html}</article><section class="cta"><p class="eyebrow">Vinaris</p><h2>${copy.ctaTitle}</h2><p>${copy.ctaBody}</p><a href="/?signup=1&amp;lang=${locale}">${chrome[locale].cta}</a></section>${relatedSection}</main>${footer(locale)}</body></html>`;
}

function blogFeed(locale) {
  const copy = blogCopy[locale];
  const items = blogPosts[locale].slice(0, 30).map((post) => `    <item>\n      <title>${escapeHtml(post.title)}</title>\n      <link>${siteUrl}${postPath(post)}</link>\n      <guid isPermaLink="true">${siteUrl}${postPath(post)}</guid>\n      <pubDate>${new Date(`${post.date}T08:00:00Z`).toUTCString()}</pubDate>\n      <description>${escapeHtml(post.description)}</description>\n    </item>`).join("\n");
  const latest = blogPosts[locale][0]?.updated || today();
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n    <title>${escapeHtml(copy.indexTitle)}</title>\n    <link>${siteUrl}${blogPath(locale)}</link>\n    <atom:link href="${siteUrl}${feedPath(locale)}" rel="self" type="application/rss+xml"/>\n    <description>${escapeHtml(copy.indexDescription)}</description>\n    <language>${locale === "it" ? "it-CH" : "en-GB"}</language>\n    <lastBuildDate>${new Date(`${latest}T08:00:00Z`).toUTCString()}</lastBuildDate>\n${items}\n  </channel>\n</rss>\n`;
}

function notFoundPage() {
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex"><title>Pagina non trovata | Vinaris</title><link rel="icon" href="/icons/icon-192.png" type="image/png"><link rel="stylesheet" href="/guides.css">${heycatchScript}</head><body><header><a class="brand" href="/">Vinaris <span>· ${chrome.it.tagline}</span></a></header><main><article class="not-found"><p class="eyebrow">404</p><h1>Pagina non trovata</h1><p class="lead">Questo indirizzo non esiste. <span lang="en">This page does not exist.</span></p><ul><li><a href="/">Vinaris</a></li><li><a href="/it/guide/">Guide</a> · <a href="/en/guides/" lang="en">Guides</a></li>${blogPosts.it.length || blogPosts.en.length ? `<li>${blogPosts.it.length ? '<a href="/it/blog/">Blog</a>' : ""}${blogPosts.it.length && blogPosts.en.length ? " · " : ""}${blogPosts.en.length ? '<a href="/en/blog/" lang="en">Blog (EN)</a>' : ""}</li>` : ""}<li><a href="/it/prezzi/">Prezzi</a> · <a href="/pricing/" lang="en">Pricing</a></li><li><a href="mailto:${contactEmail}">${contactEmail}</a></li></ul></article></main></body></html>`;
}

const css = `:root{color:#171713;background:#f7f4ec;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 92% 0,rgba(173,131,57,.14),transparent 25rem),#f7f4ec}header,main,footer{width:min(1120px,calc(100% - 40px));margin:auto}header{display:flex;align-items:center;justify-content:space-between;gap:24px;min-height:84px;border-bottom:1px solid #d5c9aa}.brand{color:#171713;font-family:Georgia,"Times New Roman",serif;font-size:1.35rem;font-weight:700;text-decoration:none}.brand span{color:#586159;font-family:Inter,ui-sans-serif,system-ui;font-size:.62rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase}nav{display:flex;align-items:center;gap:18px}nav a,footer a{color:#4e574f;font-size:.82rem;font-weight:750;text-decoration:none}.header-cta,.cta a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 16px;border-radius:999px;color:#fffaf1;background:#661d35;box-shadow:0 8px 20px rgba(102,29,53,.18);font-weight:850;text-decoration:none}.crumb{display:flex;gap:9px;margin:42px 0 20px;color:#586159}.crumb a{color:#586159;font-size:.8rem;text-decoration:none}.crumb span{color:#ad8339}article>h1,.guide-index-hero h1{max-width:14ch;margin:0;color:#280f18;font-family:Georgia,"Times New Roman",serif;font-size:clamp(2.65rem,6vw,5.4rem);font-weight:500;letter-spacing:-.055em;line-height:.96;text-wrap:balance}.eyebrow{margin:0 0 14px;color:#ad8339;font-size:.72rem;font-weight:900;letter-spacing:.14em;text-transform:uppercase}.byline{margin:22px 0 0;color:#586159;font-size:.85rem}.byline a{color:#661d35;font-weight:750}.lead{max-width:680px;margin:26px 0 56px;color:#475148;font-size:clamp(1.1rem,2vw,1.35rem);line-height:1.65}article>section{max-width:720px;margin:0 0 42px}article>section h2,.cta h2,.guide-grid h2{margin:0 0 12px;color:#280f18;font-family:Georgia,"Times New Roman",serif;font-size:clamp(1.75rem,3vw,2.35rem);font-weight:500;letter-spacing:-.035em;line-height:1.05}article>section p,.cta p,.guide-grid p{margin:0;color:#4e574f;font-size:1.05rem;line-height:1.75}article>section p+p{margin-top:14px}article>section ul,.not-found ul{margin:16px 0 0;padding-left:1.2em;color:#4e574f;font-size:1.02rem;line-height:1.7}article>section li+li{margin-top:6px}.compare-wrap{margin:22px 0 0;overflow-x:auto}.compare{width:100%;border-collapse:collapse;font-size:.95rem;line-height:1.5}.compare caption{padding:0 0 10px;color:#586159;font-size:.8rem;font-weight:750;text-align:left}.compare th,.compare td{padding:12px 14px;border-bottom:1px solid #d5c9aa;color:#4e574f;text-align:left;vertical-align:top}.compare thead th{color:#280f18;font-size:.78rem;font-weight:900;letter-spacing:.06em;text-transform:uppercase}.compare tbody th{color:#280f18;font-weight:800}.table-note{margin-top:10px!important;font-size:.85rem!important;color:#586159!important}.faq{max-width:720px;margin:0 0 42px}.faq h2{margin:0 0 16px;color:#280f18;font-family:Georgia,"Times New Roman",serif;font-size:clamp(1.75rem,3vw,2.35rem);font-weight:500;letter-spacing:-.035em}.faq details{border-top:1px solid #d5c9aa}.faq details:last-child{border-bottom:1px solid #d5c9aa}.faq summary{min-height:48px;padding:14px 0;color:#280f18;font-weight:800;cursor:pointer}.faq details p{margin:0 0 16px;color:#4e574f;line-height:1.7}.disclaimer{max-width:720px;margin:58px 0;padding:18px 20px;border-left:3px solid #ad8339;background:#eee8dc;color:#4e574f;font-size:.9rem;line-height:1.6}.cta{margin:72px 0 38px;padding:clamp(28px,6vw,58px);border-radius:26px;background:#280f18;color:#fffaf1}.cta h2{max-width:13ch;color:#fffaf1}.cta p{max-width:610px;margin:16px 0 24px;color:#e6dfd2}.cta a{background:#f5e7c6;color:#421021;box-shadow:none}.related{margin:0 0 78px}.related>div{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.related a{min-height:94px;padding:16px;border:1px solid #d5c9aa;border-radius:14px;color:#315f4c;font-family:Georgia,"Times New Roman",serif;font-size:1.05rem;line-height:1.2;text-decoration:none}.related .related-all{margin:16px 0 0}.related .related-all a{min-height:0;padding:0;border:0;color:#661d35;font-family:inherit;font-size:.86rem;font-weight:850}.guide-index-hero{padding:82px 0 58px}.guide-index-hero h1{max-width:12ch}.guide-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin-bottom:78px}.guide-grid article{display:flex;flex-direction:column;align-items:flex-start;min-height:285px;padding:28px;border:1px solid #d5c9aa;border-radius:20px;background:rgba(255,255,255,.45)}.guide-grid article h2{font-size:clamp(1.7rem,3vw,2.25rem)}.guide-grid article a{margin-top:auto;padding-top:24px;color:#661d35;font-size:.86rem;font-weight:850;text-decoration:none}main>article:not(.not-found){padding-top:42px}.features-divider{max-width:720px;margin:72px 0 34px;padding-top:28px;border-top:1px solid #d5c9aa;color:#280f18;font-family:Georgia,"Times New Roman",serif;font-size:clamp(2rem,4vw,3rem);font-weight:500;letter-spacing:-.04em}.disclaimer a{color:#661d35;font-weight:750}.about-actions{display:flex;flex-wrap:wrap;align-items:center;gap:18px;margin:8px 0 78px}.about-actions a:not(.header-cta){color:#661d35;font-weight:750}.not-found{padding:72px 0}.not-found a{color:#661d35;font-weight:750}article>section :is(ul,ol,blockquote,figure)+p{margin-top:14px}article>section h3{margin:26px 0 8px;color:#280f18;font-family:Georgia,"Times New Roman",serif;font-size:1.35rem;font-weight:500;letter-spacing:-.02em}article>section a{color:#661d35;font-weight:750}article>section ol{margin:16px 0 0;padding-left:1.3em;color:#4e574f;font-size:1.02rem;line-height:1.7}article>section blockquote{margin:24px 0;padding:4px 0 4px 22px;border-left:3px solid #ad8339}article>section blockquote p{color:#280f18;font-family:Georgia,"Times New Roman",serif;font-size:1.3rem;font-style:italic;line-height:1.5}article>section figure{margin:28px 0}article>section figure img{display:block;width:100%;height:auto;border-radius:16px}article>section figcaption{margin-top:8px;color:#586159;font-size:.85rem}.blog-post .byline{display:flex;flex-wrap:wrap;gap:0 4px}.post-meta{margin-top:14px!important;color:#586159!important;font-size:.82rem!important}.blog-grid article p.eyebrow{margin:0 0 12px;color:#ad8339;font-size:.72rem;font-weight:900;letter-spacing:.14em;line-height:1.4}.blog-rss{margin:-30px 0 0}.blog-rss a{color:#661d35;font-size:.85rem;font-weight:800}footer{display:flex;flex-wrap:wrap;gap:12px 18px;align-items:center;min-height:90px;padding:18px 0;border-top:1px solid #d5c9aa}footer span{margin-left:auto;color:#586159;font-size:.75rem}@media(max-width:700px){header,main,footer{width:min(100% - 28px,1120px)}header{align-items:flex-start;flex-direction:column;padding:18px 0}header nav{width:100%;justify-content:space-between;gap:10px}.brand span{display:block;margin-top:4px}.related>div,.guide-grid{grid-template-columns:1fr}.guide-index-hero{padding:52px 0 38px}.guide-grid article{min-height:0}.lead{margin-bottom:42px}footer a{min-height:44px;display:inline-flex;align-items:center}footer span{width:100%;margin-left:0}.compare thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}.compare,.compare tbody,.compare tr,.compare th,.compare td{display:block;width:100%}.compare tr{padding:12px 0;border-bottom:1px solid #d5c9aa}.compare th,.compare td{padding:4px 0;border:0}.compare td::before{content:attr(data-label) ": ";color:#280f18;font-weight:800}}`;

for (const guide of guides) {
  guide.dateModified = lastModified([`frontend/scripts/seo-guides/${guide.id}.mjs`]);
}

const { posts: blogPosts, skipped: unpublishedPosts } = await loadPosts(new URL("../content/blog/", import.meta.url), { today: today() });
const publishedPosts = [...blogPosts.it, ...blogPosts.en];
// A published post must not point at an image that is not there.
for (const post of publishedPosts) {
  const images = [...post.html.matchAll(/<img src="([^"]+)"/g)].map((match) => match[1]);
  if (post.image) images.push(post.image);
  for (const image of images) {
    try {
      await access(new URL(image.slice(1), publicRoot));
    } catch {
      throw new Error(`${post.source}: the image ${image} is not in frontend/public${image.slice(0, image.lastIndexOf("/") + 1)}`);
    }
  }
}

const sitemapUrls = [
  { path: "/", priority: "1.0", changefreq: "weekly", lastmod: lastModified(["frontend/index.html", "frontend/src/views/PublicLanding.tsx", "frontend/src/views/landing"]) },
  ...["en", "it"].map((locale) => ({ path: pricingPath(locale), priority: "0.9", changefreq: "monthly", lastmod: lastModified(["scripts/generate_pricing_pages.py", "frontend/src/views/landing/proof.json"]) })),
  ...["en", "it"].map((locale) => ({ path: aboutPath(locale), priority: "0.6", changefreq: "yearly", lastmod: lastModified(["frontend/scripts/generate-seo-guides.mjs", "frontend/src/views/landing/content.ts"]) })),
  ...["en", "it"].map((locale) => ({ path: featuresPath(locale), priority: "0.8", changefreq: "monthly", lastmod: lastModified(["frontend/scripts/generate-seo-guides.mjs", "frontend/src/views/landing/story.ts"]) })),
  ...["it", "en"].map((locale) => ({ path: guidesPath(locale), priority: "0.8", changefreq: "weekly", lastmod: guides.map((guide) => guide.dateModified).sort().at(-1) })),
  ...guides.flatMap((guide) => ["it", "en"].map((locale) => ({ path: pathFor(locale, guide), priority: "0.7", changefreq: "monthly", lastmod: guide.dateModified }))),
  ...["it", "en"].filter((locale) => blogPosts[locale].length).map((locale) => ({ path: blogPath(locale), priority: "0.7", changefreq: "weekly", lastmod: blogPosts[locale][0].updated })),
  ...publishedPosts.map((post) => ({ path: postPath(post), priority: "0.6", changefreq: "yearly", lastmod: post.updated })),
];

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapUrls.map(({ path, priority, changefreq, lastmod }) => `  <url>\n    <loc>${siteUrl}${path}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`).join("\n")}\n</urlset>\n`;

await rm(new URL("it/guide/", publicRoot), { recursive: true, force: true });
await rm(new URL("en/guides/", publicRoot), { recursive: true, force: true });
// The blog is rebuilt from its posts: a deleted or unpublished post leaves no page behind.
await rm(new URL("it/blog/", publicRoot), { recursive: true, force: true });
await rm(new URL("en/blog/", publicRoot), { recursive: true, force: true });
for (const directory of ["it/guide/", "en/guides/", "about/", "it/chi-siamo/", "features/", "it/funzioni/"]) await mkdir(new URL(directory, publicRoot), { recursive: true });
await writeFile(new URL("guides.css", publicRoot), withFinalNewline(css), "utf8");
await writeFile(new URL("sitemap.xml", publicRoot), sitemap, "utf8");
await writeFile(new URL("404.html", publicRoot), withFinalNewline(notFoundPage()), "utf8");
for (const locale of ["it", "en"]) {
  await writeFile(new URL(`${guidesPath(locale).slice(1)}index.html`, publicRoot), withFinalNewline(guideIndex(locale)), "utf8");
  await writeFile(new URL(`${aboutPath(locale).slice(1)}index.html`, publicRoot), withFinalNewline(aboutPage(locale)), "utf8");
  await writeFile(new URL(`${featuresPath(locale).slice(1)}index.html`, publicRoot), withFinalNewline(featuresPage(locale)), "utf8");
}

for (const guide of guides) {
  for (const locale of ["it", "en"]) {
    const directory = new URL(pathFor(locale, guide).slice(1), publicRoot);
    await mkdir(directory, { recursive: true });
    await writeFile(new URL("index.html", directory), withFinalNewline(guidePage(locale, guide)), "utf8");
  }
}

for (const locale of ["it", "en"]) {
  if (!blogPosts[locale].length) continue;
  const directory = new URL(blogPath(locale).slice(1), publicRoot);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL("index.html", directory), withFinalNewline(blogIndex(locale)), "utf8");
  await writeFile(new URL("feed.xml", directory), blogFeed(locale), "utf8");
  for (const post of blogPosts[locale]) {
    const postDirectory = new URL(postPath(post).slice(1), publicRoot);
    await mkdir(postDirectory, { recursive: true });
    await writeFile(new URL("index.html", postDirectory), withFinalNewline(blogPostPage(post)), "utf8");
  }
}

const blogPages = publishedPosts.length + ["it", "en"].filter((locale) => blogPosts[locale].length).length;
console.log(`Generated ${guides.length * 2 + 7 + blogPages} public pages and sitemap.xml in ${fileURLToPath(publicRoot)}`);
for (const post of unpublishedPosts) {
  console.log(`Not published: ${post.source} (${post.draft ? "draft: true" : `dated ${post.date}`})`);
}
