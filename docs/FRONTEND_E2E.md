# Frontend E2E checks

Personal wine stars use 0.5-point steps on the existing 0–6 scale (0 clears the
rating). Tapping a star sets a whole point; holding it (about 450 ms) sets the
half point below it, and arrow keys step by half a point. Touch screens show the
hold hint as text under the stars (pointer devices get it as a tooltip); a
finger-hold test uses real touch events. Tasting scores use the same 0.5 steps;
their selectors list every half point, and a Wine Detail check records 4.5/6. These stars are assigned explicitly by the user: recording, editing
or undoing a tasting does not replace them with the tasting score or its average.
`npm run test:e2e:wine-detail` covers half-point selection, reset, rendering and
control geometry at 360, 390, 430 and 1440 px.

Wine Detail checks also verify that quick actions appear immediately after wine
identity, before stock metrics and the drinking window, and are visible without
scrolling at 360/390/430 px and desktop. Restaurant mode covers sale and glass actions.

`npm run test:e2e:purchase-import` also runs document consultation/deletion checks
from wine detail and the purchase archive, preserving wine data and explicitly
keeping or removing an original after its last linked wine is deleted. Documents
use deterministic private-API fixtures; responsive checks cover 360/390/430 px and desktop.

Data import: `npm run test:e2e:data-import` checks the CellarTracker CSV and Vinaris
JSON source cards in Italian and English, preview before confirmation, switching
sources, duplicate-mode guidance and both import endpoints. Responsive checks
cover 360, 390, 430 and 1440 px; the reviewed source cards have a 390 px baseline.

Wishlist: `npm run test:e2e:wishlist` checks the guided save/offer/planning choices,
deferred AI generation, purchase quantities, tasting without stock changes,
read-only access, vintage entry, taste scanning and the wine profile (grape
blend editing, origin, AI notes and sensory signature). Responsive checks cover
360, 390, 430 and 1440 px. `wishlist-overview-compact.png` protects the reviewed
390 px overview; fixed navigation is hidden only for this section capture.

The frontend uses Playwright with Chromium. The extracted application suites use safe,
deterministic browser fixtures and do not require real credentials, tokens,
production data, or a backend process.

From `frontend/`:

```powershell
npm ci
npx playwright install chromium
npm run test:e2e:wine-detail
```

Install dependencies/browsers only when needed, not after every source change.
On this Windows workstation add `C:\Program Files\nodejs` to PATH if necessary
(older setups may use `C:\ERI\node`). Use `npm.cmd` / `npx.cmd` if PowerShell
blocks the `.ps1` launchers.

Suites run with reduced motion. Playwright 1.62 ignores the top-level
`reducedMotion` option for new pages, so `playwright.config.ts` also sets it in
`contextOptions`; check `matchMedia("(prefers-reduced-motion: reduce)")` if
animations reappear after a Playwright upgrade. Native date and month inputs
render in the operating system's display language, so screenshots mask them
rather than compare their text.

`PLAYWRIGHT_BASE_URL` can point to an already running Vite frontend. Without
it, Playwright starts `npm run dev` automatically. The normal Vite API proxy
remains available for future suites that use a test backend. The default port
is 5173; set `PLAYWRIGHT_PORT` to choose another local server port. An explicit
`PLAYWRIGHT_BASE_URL` takes precedence and requires you to manage that server.

## Feature commands

Pairing entry: `npx playwright test e2e/pairing-entry.spec.ts` checks that a
selected wine from the cellar row or wine detail opens dish pairing directly,
including after restaurant mode was used. Home/restaurant selection remains
available when asking for a wine recommendation. Coverage includes request
context and overflow at 360/390/430 px and desktop.

Operations: `npx playwright test e2e/operations.spec.ts` checks the complete
administrator screen: overview, catalog approval/search, sensory profiles,
vineyard tools, Wine Pulse, AI costs/pricing and Monitor devices. The areas keep
form drafts while switching and do not submit writes on navigation. Coverage
includes 360/390/430 px and desktop, navigation geometry, overflow and a reviewed
390 px overview baseline. Ordinary sensory workflow tests remain in
`e2e/sensory-profiles.spec.ts` and the documentary review suites.

Wine Pulse uses the full application width, with a desktop story index and a
two-column article grid. Search and the unread filter apply to loaded stories;
the topic and current/archive controls query the server. Read marks last for the
current visit to Wine Pulse. Its feature suite covers Italian/English layouts at
360, 390, 430, 1440 and 1920 px, reading filters, source links, retry and pagination
cancellation when the topic changes.

The former `wine-detail.spec.ts` monolith is split without dropping coverage.
Shared deterministic data and helpers live in `e2e/fixtures/app.ts`.
`subscription-navigation.spec.ts` checks the prominent AI Pack notice in light,
dark and private-cellar themes, responsive action geometry, seven-day dismissal,
and direct navigation to billing. Reviewed notice baselines cover 390 px in
light/dark themes and desktop in the private-cellar theme.

| Scope | Command from `frontend/` |
| --- | --- |
| Receipt/invoice purchase review, IT/EN, 360/390/430 px and desktop, existing-wine matching, editable prices/quantities, total reconciliation, retry, pending delivery and duplicate prevention | `npm run test:e2e:purchase-import` |
| Settings > Data complete backup: ZIP download, custom JSON export kept in its disclosure, ZIP preview with labelled counts, non-empty cellar guidance (no automatic emptying), restore result, 409/413 messages, private-cellar theme, 360/390/430/1440 px without overflow (screenshots for review only, no baseline) | `npm run test:e2e:full-backup` |
| Archived wines, missing wine color and tasting distinction | `npm run test:e2e:history-archive` |
| Tablet desktop-layout preference, iPad emulation without touch points, persistence, phone exclusion, Windows touch laptop header alignment at 1366/1920 px and visible insights menu at 800–1024 px | `npm run test:e2e:tablet-layout` |
| Foldable phones and upright tablets (700–1099 px): wine detail docked beside the list at the measured Galaxy Z Fold inner size 752×782, switching wine with one tap, and the same wine kept open when the phone is closed to 360×802 and reopened | `npm run test:e2e:foldable` |
| First minutes of a newcomer: welcome instead of zero-filled dashboards on an empty cellar (IT/EN, 390/1440), import and add entry points, empty cellar list wording, cookie banner in the page language and sign-up form kept above it | `npm run test:e2e:first-run` |
| Open a saved wine directly from tasting history | `npm run test:e2e:tasting-wine-detail` |
| Installed PWA manifest orientation and smartphone landscape navigation | `npm run test:e2e:pwa-landscape` |
| Wine Pulse desktop width, IT/EN reading tools, responsive layout, pagination and errors | `npm run test:e2e:wine-pulse` |
| Public landing, registration, consent, email-confirmation entry and demo (IT/EN, mobile/desktop) | `npx playwright test e2e/landing.spec.ts` |
| Static pricing pages (/pricing/, /it/prezzi/): prices, billing toggle, comparison table, 360-1440px layout; the /?signup=1 sign-up link | `npx playwright test e2e/pricing-page.spec.ts` |
| Static SEO pages (guides incl. the CellarTracker comparison, guide indexes, about, features, pricing): title 30-60 chars, description 110-160, one H1, social card, question headings, 800+ words, BlogPosting author/date/image, footer contact, sitemap lastmod; regenerate with `npm run generate:seo-guides` | `npx playwright test e2e/seo-pages.spec.ts` |
| Mobile checks at 375x812 for the homepage (IT/EN) and the static pricing pages: hero legibility, CTA above the fold, 44px tap targets, stacked plan cards, 16px form inputs, no sound autoplay | `npx playwright test e2e/mobile-375.spec.ts` |
| Wine Detail, sensory signature, detail geometry and baseline | `npm run test:e2e:wine-detail` |
| Admin shared catalog metadata editing and global catalog recovery | `npx playwright test e2e/admin-catalog-metadata.spec.ts` |
| Admin catalog total, duplicate entries and their merge (IT/EN, 360/390/430/1440 px) | `npx playwright test e2e/admin-catalog-duplicates.spec.ts` |
| AI analysis animation, IT/EN, mobile/desktop/landscape geometry, reduced motion, batch progress and error dismissal | `npx playwright test e2e/ai-generation.spec.ts` |
| Collector composition, summaries, insights and scrolling | `npm run test:e2e:collector` |
| Personal dashboard widgets, editor, memories album and drill-downs | `npm run test:e2e:personal-dashboard` |
| Shared navigation, compact headers, Home photographs and direct subscription/AI Pack navigation | `npm run test:e2e:app-navigation` |
| Memory book, photo GPS and tasting photo regressions | `npm run test:e2e:moments` |
| Home Moments entry, direct recording/browsing, read-only access and responsive layout | `npx playwright test e2e/home-moments.spec.ts` |
| Recording tastings and tasting history | `npm run test:e2e:record-tasting` |
| Reference-market settings, saved valuation provenance and foreign-source warnings | `npm run test:e2e:valuation-market` |
| Personal setup, deferral, saved preferences and responsive wizard | `npm run test:e2e:onboarding` |
| Intelligence plans, feedback and goals | `npm run test:e2e:intelligence` |
| Notifications and administrator announcements | `npm run test:e2e:notifications` |
| Other Home editions, themes and contextual indicators | `npm run test:e2e:home-dashboard` |
| Cellar editors, merchants and management flows | `npm run test:e2e:cellar-management` |
| Add-wine chooser (quick from photo / detailed form) and bottle-photo review, 360/390/430 px and desktop | `npm run test:e2e:bottle-photo-import` |
| In-app “Novità” panel for signed-in users: shown once per new update, reopened from the menu, each update opens its feature | `npm run test:e2e:app-news` |
| Taste-profile layout within the application | `npm run test:e2e:taste-profile-layout` |
| All suites extracted from the former monolith | `npm run test:e2e:app` |
| Every E2E spec, including existing independent feature suites | `npm run test:e2e` |

The purchase PDF preview supports 100–300% zoom in 25% steps and a Fit button.
The enlarged document scrolls inside the preview, including with keyboard arrows;
zoom is preserved when changing pages. The purchase-import PDF checks cover zoom
limits, reset, page navigation, touch-target geometry and page overflow at
360/390/430 px, plus desktop. Run `npm run test:e2e:purchase-import -- -g "PDF"`
for these focused checks.

Image receipts use the same zoom range and controls, preserving image proportions
and scrolling within the preview. Run
`npm run test:e2e:purchase-import -- -g "image preview zoom"` for Italian/English
checks of a tall receipt at 360/390/430 px and desktop, zoom limits, keyboard
scrolling, Fit, and reset when another image is uploaded. Review the generated
`purchase-image-zoom-*.png` screenshots before accepting layout changes.

Purchase review uses a compact heading/upload area and equal-width document/data
columns on desktop. The receipt review tests check column alignment and the
workspace's vertical position at 1024/1200/1440 px, plus mobile overflow at
360/390/430 px. The reviewed compact baseline remains at 390 px.
On desktop, document and data columns scroll independently inside the modal;
PDF zoom, pagination and the original-document link remain visible. PDF geometry
checks cover 1440×900, 1200×700 and 1024×600, including zoom and data scrolling.
The PDF filename and zoom share one compact desktop toolbar (32 px controls);
mobile controls retain 44 px touch targets and wrap when needed.

The My Taste portrait in `taste-profile-layout.spec.ts` covers its wine-colored
hero, sensory signature, readable metrics and geometry at 360/390/430 px,
tablet and desktop. The signature represents personal preferences on the existing
0–100 scale; missing dimensions are omitted, while a numeric zero remains valid.
The compact hero baseline is reviewed at 390 px before acceptance. The single
portrait must fill its container rather than inherit the narrower dashboard
carousel-card width. Geometry checks cover light/private-cellar themes at
360/390/430 px, tablet and desktop, including internal horizontal overflow.

Taste origins use decorative landscape illustrations and a highlighted discovery
card with the suggested wine's existing bottle thumbnail (falling back to its
detail photo, then the shared wine-glass illustration). The glass uses the cellar
wine-type palette, with a neutral tone for unknown types; rendering checks cover
red, white, rose, sparkling, sweet and Italian type names. `taste-origins.spec.ts` covers the
real dashboard in light/private-cellar themes, Italian/English, missing or failed
images, geometry at 360/390/430 px and desktop, and a reviewed compact discovery
baseline. Origin ranking, stock counts and suggestion selection stay unchanged.

Other existing specs (for example `taste-profile.spec.ts`, sensory profiles,
buying advice and wishlist flows) remain independently selectable through
`npx playwright test e2e/<feature>.spec.ts`. The taste-profile layout suite does
not replace the separate taste-profile functional suite.

Purchase lots in both the wine editor and read-only detail have dedicated checks:
`npx playwright test e2e/wine-purchase-lots.spec.ts`. They cover personal and
restaurant modes, separate purchase prices, failed requests, Enter submission,
stock preservation when saving the wine, independent form validation, and mobile
geometry at 360/390/430 px plus desktop. The compact lot list has a reviewed
visual baseline.

Tasting memory photos have dedicated checks in
`npx playwright test e2e/tasting-memory-photo.spec.ts`: camera/gallery selection,
compression, invalid image handling, removal, History editing, and geometry at
360/390/430 px plus desktop. They also check portrait/landscape proportions,
the photo viewer, keyboard dismissal and restored focus. The compact photo input
and framed memories in light/private-cellar themes have deterministic visual
baselines, reviewed before acceptance. Photo GPS is read from EXIF (both byte
orders, LONG or IFD pointer, 1-2 byte hemisphere refs, unused 0/0 rationals) and,
failing that, from XMP; `e2e/fixtures/gps/` holds one small file per layout plus
southern/western, no-GPS, 0,0 and Android-redacted controls. Android blanks the
GPS block (empty refs, 0/0 values) of photos handed to browsers, even through
the file chooser: the input recognises it, says the phone removed the location
and offers "Indica il luogo" (address search or a tap on the map). The chosen
place is written as EXIF GPS into the compressed upload, so the server stores it
like a photo location. The redacted-photo test covers search, map tap, Enter not
submitting the form, removal, and geometry at 360/390/430 px and desktop.

`e2e/moments.spec.ts` also checks catalog bottle photos beside the wine identity
at 360/390/430 px and desktop, missing or unavailable photos, and navigation
between memories with and without a bottle photo. The reviewed compact layout
has its own `moments-bottle-compact.png` baseline.
Memories (album, map, Polaroids and dashboard widgets) require an active subscription
or app administrator access. Free accounts, including those with an AI Pack, see
a subscription notice instead. `e2e/memories-premium.spec.ts` checks all entry
points, absence of premium data requests while locked, admin/subscriber access,
subscription navigation and responsive geometry. Normal tasting history remains
available, and photos are preserved if a subscription expires. The backend applies
the same requirement to the photo-only archive used by these views.
Reviewed 390 px notice baselines cover the light and private-cellar themes in
`memories-premium.spec.ts-snapshots/`.
`polaroids-widget.spec.ts` also verifies that the table requests thumbnails,
preserves the photo version, and downloads the full photo only when details open,
on mobile and desktop. Backend thumbnail, cache revalidation, photo replacement
and authorization coverage lives in `tests/test_memory_thumbnails.py`.
The Moments invitation is available near the top of the Drink well today dashboard.
Its entry opens the memory book directly or the existing recording dialog, with
the recording action hidden for read-only members and the entry hidden offline.
`e2e/home-moments.spec.ts` covers Italian/English, 360/390/430 px and desktop,
dialog focus restoration and the reviewed `home-moments-compact.png` baseline.
The personal dashboard also offers a separate Polaroids widget alongside My
memories. It displays twenty draggable snapshots per page on a fixed-height
table with the cellar oak texture. Opening a tasting and closing its detail preserves the widget page
and photo positions. `e2e/polaroids-widget.spec.ts` checks selection, saved
width, paging, IT/EN, errors, empty albums and responsive geometry; its reviewed
compact table baseline is `polaroids-widget-compact.png`. Both entry and widget
checks are included in `npm run test:e2e:moments`.
The book search uses the existing archive `q` filter and preserves photo-only
paging. Tests cover searching by wine and companions, resetting the page when
changing the search, navigating filtered results, empty results, clearing the
search, and arrow-key editing inside the search field.
The month picker combines with text search and sends inclusive `from_date` and
`to_date` bounds to the archive. Changing or clearing the month applies immediately
in both photos and map, resets paging and preserves the submitted text search.
Browsers without a native month picker accept localized month names, such as
`ottobre` or `ottobre 2025`. A month without a year uses the current year, which
appears in the field when leaving it. Invalid or incomplete periods are validated
locally and never sent as malformed archive dates. Tests cover this text fallback
in photos and map, calendar boundaries, and mobile/desktop geometry.
Tests cover month-end boundaries, leap February,
paging reset, empty periods, clearing both filters, and compact layout geometry.
The compact header and search are also tested with a portrait memory photo,
bottle photo, notes and map control at 360/390/430 px and desktop. With the map
collapsed and short notes, the dialog and its navigation must fit vertically,
including while search results are active. A reviewed portrait baseline covers
the compact presentation.
Clicking a book memory photo opens the shared enlarged photo viewer. Tests
cover mobile/desktop geometry, keyboard opening, closing with Escape or the
close button, focus restoration, and preserving the current memory and search.
The memory world map groups nearby photo coordinates at the current zoom and
opens a thumbnail strip for the selected area. Selecting a thumbnail opens its
original archive position while retaining text/month filters. Tests cover loading
all archive pages (203 memories), missing/invalid coordinates, zoom separation,
keyboard activation, retries, and map/preview geometry at 360/390/430 px and
desktop. Map tests intercept tiles using a saved OpenStreetMap world tile;
production retains OpenStreetMap attribution and loads live tiles. Memories
without photo coordinates remain available in the photo book.
The reviewed `moments-map-compact.png` baseline covers the map with selected
area previews at 390 x 844.
The memory book uses the active theme for its paper, text, borders and gingham edge,
italic serif headings, printed-photo borders and quiet underlined search fields.
Notes read like personal annotations and map previews share the photo-print style.
It includes compact search and view controls, framed bottle photos, and a contained enlargement hint. Geometry
checks keep the hint within the photo and the month picker clear of the map
toggle. The four compact baselines are reviewed together with desktop rendering.

My Taste geography ranks up to three origins by positive personal-rating evidence,
separately from physical cellar availability. Complete preferences and the map are
collapsed by default. Discovery suggestions match appreciated grapes to stocked
wines outside the listed leading regions; they do not predict a rating. Run
`npx playwright test e2e/taste-origins.spec.ts e2e/taste-profile.spec.ts e2e/taste-profile-layout.spec.ts`
for the functional and responsive checks.

Preferred grapes are visible outside the collapsed preferences, as ranked
horizontal bars. Regions, appellations, producers and countries use the same
chart inside the details. Values show relative accumulated evidence with the
leading item set to 100; they are not percentages or average ratings. Frequency
and blends affect the ranking. The layout suite checks raw weights above 1,
ties, empty data, label/value geometry at 360/390/430/1440 pixels, and the reviewed
`preferred-grapes-compact.png` baseline at 390 x 844.

Forward a narrower selection or inspect it before execution:

```powershell
npm run test:e2e:personal-dashboard -- --grep "matching insight" --list
npm run test:e2e:personal-dashboard -- --grep "matching insight"
```

## Parallel execution and agent coordination

Prefer one runner: tests are fully parallel and use four workers locally and
two in CI (`PLAYWRIGHT_WORKERS` overrides both). Pass `-- --workers=1` to an npm
feature command for a resource-constrained machine or serial diagnosis.
Increasing process/agent counts without regard to CPU and memory can make tests
slower or unstable: on the development laptop six workers turned into timeouts.

Two projects share the run. `app` runs on a fresh production build served by
`vite preview` on `PLAYWRIGHT_PORT`+1 (`PLAYWRIGHT_PREVIEW_PORT` overrides it):
nothing compiles on demand, so pages load in a stable time. `components` holds
the specs that mount one component by importing `/src/…` and Vite's
pre-bundled modules; they need the development server on `PLAYWRIGHT_PORT`.
`e2e/global-setup.ts` opens the app there and transforms every source once
before the tests start, so the first component pages are not slowed by a cold
server. A new spec that imports `/src/…` in the browser belongs in
`componentSpecs` in `playwright.config.ts`.

Locally a failed test is retried once (twice in CI); a test that passes on its
retry is flaky and shows as `≈ … (al secondo tentativo)` in
`e2e-progress.log`. Do not edit `playwright.config.ts` or any spec while a run
is going: new workers reload them and fail with "Project not found".

Locally, run only the specs of the section that was touched. For shared shell,
Home or global-style changes add `npm run test:e2e:visual`: the tests that
compare screenshots, tagged `{ tag: "@visual" }`, on two workers (116 tests,
about 20 minutes at low priority; a timeout there is load, rerun it alone). CI ignores
the Windows baselines, so this is the only visual check; a new test that calls
`toHaveScreenshot` must carry the tag. The full suite (about 45 minutes on two
workers) is left to CI, which runs it in six shards on every push.

When parallel agents are requested, first assign disjoint features or checks.
Each agent reports its exact command, scope, server/port, output directory,
pass/fail counts and reproducible failures to the coordinator. Share findings
instead of repeating the same suite. Independent backend checks and a frontend
build may run alongside E2E only when relevant and resources permit; agents
must not edit the same files or rebuild a preview being tested.

If two E2E processes are genuinely needed, use one worker each and separate
servers and artifact directories. In separate PowerShell sessions:

```powershell
# Agent A, frontend/
$env:PLAYWRIGHT_PORT = "5181"   # its production build is served on 5182
npm.cmd run test:e2e:wine-detail -- --workers=1 --output=test-results/agent-wine
```

```powershell
# Agent B, frontend/
$env:PLAYWRIGHT_PORT = "5191"   # its production build is served on 5192
npm.cmd run test:e2e:personal-dashboard -- --workers=1 --output=test-results/agent-dashboard
```

Ensure `PLAYWRIGHT_BASE_URL` is unset for those independently managed servers.
Alternatively agree on one externally managed, read-only frontend server and
set the same `PLAYWRIGHT_BASE_URL` in both sessions; retain separate outputs.
Every concurrent process must use its own output directory: do not run another
process with the default parent `test-results/`, which can clear child outputs.
Only the coordinator owns shared-server lifecycle and any baseline acceptance.
Never update baselines concurrently. Keep temporary reports/traces under the
ignored `test-results/` directory, and do not suppress failures with retries.

## Wine Detail and visual baselines

The Wine Detail suite covers compact/mobile rendering at 360x800, 390x844,
and 430x932, a desktop smoke path, semantic Wine Detail content, the two quick
actions exactly once, visual hierarchy using bounding boxes, collapsed
secondary sections, and the explicit `document.documentElement` overflow
invariant. Maps and API data are fixture-backed so remote tiles and credentials
cannot make the test nondeterministic.

Reviewed baselines live beside their owning spec in
`e2e/<feature>.spec.ts-snapshots/`. The split moves accepted images without
regenerating or changing them. Wine Detail retains its original baseline folder;
existing independent suites retain their own baseline locations.
After functional/geometry checks and actual visual review, update only the
intended feature/test, for example:

```powershell
npm run test:e2e:wine-detail -- --grep "matches the compact visual baseline" --update-snapshots
```

Do not update snapshots as a way to hide an unexpected UI regression.

## Scope-aware test selection

Il widget «I miei ricordi» usa lo stesso formato degli altri riquadri e permette
di sfogliare le foto con precedente/successivo e contatore. Apre l’album Momenti
sul ricordo visualizzato, caricando una sola foto alla volta.
`npx playwright test e2e/memories-widget.spec.ts` verifica selezione e salvataggio,
apertura dell’album in IT/EN, geometria mobile/desktop, album vuoto, retry e foto
non disponibile e navigazione tra le pagine dell’archivio con `photos_only=true`.

La demo permette di personalizzare «La mia dashboard»: selezione, ordine,
larghezza dei widget e scelta come dashboard iniziale. Le modifiche restano
nel browser fino al ricaricamento e non vengono salvate sul conto demo condiviso.
Verifica mirata: `npm run test:e2e:personal-dashboard -- -g "demo can customize"`
(360, 390, 430 e 1440 px, navigazione, ripristino e assenza di scritture API).

Il widget personale «Una bottiglia per stasera» mostra un vino alla volta e,
con più candidati, un contatore e «Prossima proposta». La selezione scorre
ciclicamente i vini disponibili nella finestra di beva, mantenendo l'ordine
di priorità esistente; l'abbinamento riguarda sempre il vino visualizzato.
Verifica mirata: `npm run test:e2e:personal-dashboard -- -g "tonight widget"`.

`AGENTS.md` is the authoritative Codex guide. Codex must inspect `git diff`
and classify changes before selecting checks. Frontend-only changes use the
smallest relevant frontend test, `npm run test:e2e:wine-detail` when applicable,
and `npm run build`; they do not require the full backend pytest suite. Backend
or cross-stack changes add their targeted backend/contract checks, and the full
repository suite is reserved for changes whose scope justifies it.

Shared fixture/configuration changes can justify `test:e2e:app` or the complete
frontend suite; an isolated Wine Detail change does not. A changed feature must
still pass its relevant geometry, responsive and visual checks plus the build.

## Indicatori di scorrimento delle dashboard

Le gallerie mobili del collezionista e `DashboardCarousel` condividono
`HorizontalScroll`: frecce con contatore, suggerimento iniziale e rilevamento
dello spazio effettivamente scorrevole. I controlli scompaiono quando tutto il
contenuto entra nel contenitore; il suggerimento scompare dopo l'interazione.
Il componente osserva ridimensionamenti e cambiamenti dei figli e rispetta
la preferenza di movimento ridotto.

Verifica mirata: `npm run test:e2e:collector -- -g "scroll cues|collector responsive layout|collector empty"`.
I test coprono touch nativo, tastiera, estremi del carosello, assenza di overflow
della pagina e viewport 360, 390, 430 e 1440 px.

## Sintesi della collezione

La panoramica collezionista mostra bottiglie, vini e valori separati per valuta,
barre di disponibilità e maturità e solo le attenzioni non vuote. Le categorie
di maturità sono esclusive e riguardano le bottiglie presenti; finestre mancanti
o invertite restano nella categoria senza finestra. Il report testuale dei dettagli
è sostituito da «Come sta cambiando la tua cantina»: valutazioni (ricostruite sulle
quantità attuali, non rendimento), movimenti registrati negli ultimi 12 mesi e
istogramma delle bottiglie per fine finestra. Gli anni sono selezionabili.
Il servizio movimenti restituisce al massimo 500 righe: al raggiungimento del
limite la vista segnala dati parziali. Saldi iniziali e rettifiche in entrata non
sono acquisti; le vendite sono al netto degli annullamenti. Storici assenti o
non caricati non producono andamenti fittizi. L’orizzonte indica l’ultimo anno
incluso nella finestra stimata; dall’anno successivo è superata. I richiami per
valori e finestre mancanti restano nella dashboard di completezza dei dati.

`npm run test:e2e:collector` verifica conteggi, aperture dei vini, stati vuoti,
geometria e assenza di overflow a 360, 390, 430 e 1440 px. La baseline
`collector-glance-compact.png` protegge la sintesi a 390 px; nella sola cattura
della sezione si nascondono le barre fisse globali per evitare che coprano il
contenuto durante lo screenshot dell'intero elemento.
`collector-evolution-compact.png` protegge i grafici popolati con dati deterministici.
I tooltip delle valutazioni restano entro il grafico, con data, etichetta e valore
leggibili anche sui punti iniziali e finali. Verifica mirata:
`npm run test:e2e:collector -- -g "collector evolution uses recorded data"`
(360, 390, 430 e 1440 px, mouse e tastiera).
I test attendono la comparsa del grafico nel viewport prima della cattura,
rispettando l'animazione di ingresso esistente.

## Home mobile editoriale

Il focus collezionista usa `CellarHomeHero` / `CellarHomeStats`, `FeaturedWineCard`
e `RiservaBanner` fino a 900 px. La testata seleziona una fotografia locale per
sessione; `premium-cellar-empty.jpg` resta il fallback. Tutti i focus della Home privata condividono testata,
ricerca, selettore cantina circolare, card e navigazione mobile. Ogni focus conserva
i propri indicatori, grafici e azioni; la dashboard personale resta modificabile.
Le viste ristorante non cambiano. La scelta della dashboard resta in alto,
subito sotto la testata in tutti i focus, prima del riepilogo del Collezionista e
prima delle gallerie; le schede Vini / Priorità / Collezione restano dopo le gallerie.

Il riepilogo usa le giacenze correnti, separa le valute e dichiara la copertura
dei valori (valutazione corrente, oppure prezzo di acquisto disponibile).
I pronti da bere riusano l'intera selezione esistente, prima del limite del carosello;
da monitorare indica i vini presenti con finestra valida in chiusura nell'anno
corrente o già superata. Non rappresenta una previsione di rendimento.
Le spiegazioni della card riusano quelle dell'approfondimento esistente.
Il banner apre il profilo con gli abbonamenti, senza avviare acquisti, e non viene
mostrato agli utenti con entitlement attivo, amministratori, demo o in offline.

`npm run test:e2e:collector -- -g "collector premium"` verifica
360, 390, 412, 430, 480 e 768 px: geometria, foto prominenti, ordine delle sezioni,
controlli da 44 px, metriche reali, più valute, dati assenti, inglese, permessi,
ricerca e abbonamenti. `npm run test:e2e:collector` include temi, navigazione,
insight, fallback fotografici e desktop fino a 1920 px. Le baseline Home a 390 px
sono `collector-compact.png` (Riserva attiva) e `collector-riserva-home-compact.png`
(piano gratuito). Prima di aggiornarle verificare anche gli screenshot dei test
e l'assenza di overflow. Le catture delle sole sezioni di analisi nascondono
temporaneamente i controlli globali; i test Home verificano la navigazione reale.

"La bottiglia del giorno" mostra fino a 8 vini, uno per motivo: valore (incremento,
quota, posizione), maturità (finestra in chiusura, inizio del picco, finestra
superata) e gusto personale (stelle ≥ 4/6, miglior degustazione ≥ 4/6, vino amato
non aperto da oltre un anno, dal `tasting_summary` della lista vini).
`npx playwright test e2e/collector-quadrante.spec.ts` verifica motivi, limite di 8,
grafico coerente con il motivo e assenza di overflow.

`npx playwright test e2e/home-dashboard.spec.ts e2e/personal-dashboard.spec.ts -g "editorial dashboard|personal dashboard"`
verifica le altre viste a 360, 390, 430 e 1440 px, separazione delle etichette e dei
valori, ordine dei contenuti, assenza di overflow e personalizzazione dei widget.
La baseline `balanced-home-compact.png` protegge lo stile condiviso a 390 px.

## Home desktop editoriale

Il progetto e i breakpoint sono descritti in `DESKTOP_HOME_DESIGN.md`.
`npx playwright test e2e/collector.spec.ts e2e/app-navigation.spec.ts -g "desktop cellar|collector editorial instrument|collector responsive photos"`
verifica la nuova composizione tra 1024 e 1920 px: sintesi nel primo viewport,
navigazione orizzontale, grande fotografia, valori e maturità affiancati, griglia
arrivi, selezione da bere, Riserva, temi e immagini 1x/2x con fallback.
Le baseline mobile devono continuare a passare senza aggiornamenti automatici.

## Fotografie della testata

Le sezioni private interne usano `CellarCompactHeader.css`: stessa identita
tipografica della Home, badge rame, ricerca discreta e comandi circolari, senza
hero fotografico. Sidebar, contenuti e intestazione ristorante restano invariati.
`npm run test:e2e:app-navigation -- -g "compact section header"`
verifica geometria a 360, 390, 430, 1024 e 1440 px, sei temi desktop,
selettore cantina, ricerca, notifiche e passaggio a Wishlist/Impostazioni.
Le baseline `compact-section-header-390.png` e `compact-section-header-1440.png`
proteggono la sola testata dopo verifica visiva.

`npm run test:e2e:app-navigation -- -g "Home backdrop"` verifica i cinque
temi a 390 e 1440 px, il caricamento di tutte le scene in rotazione, la scelta casuale e la
persistenza durante la navigazione, cambio immagine con reload normale e senza
cache (Ctrl+F5), reset al logout e fallback per storage
o immagini non disponibili. La fixture generale fissa la scena vigneto per
rendere deterministiche le baseline; i test della scelta casuale non la fissano.
Asset e prompt di generazione sono documentati in `HOME_BACKDROPS.md`.

## Moments and photo location

In History > Tastings, **Moments ? Browse memories** opens a paginated memory book
with photos from both cellar and personal external tastings, newest first. The book
includes tasting dates, wine identities, occasions, notes and companions. Arrow
buttons and keyboard arrows turn pages; Escape closes the book and restores focus.
The book covers all visible photos, independently of History's current page/filters.

Photo selection reads EXIF GPS from supported JPEG/PNG/WebP files before canvas
compression, forwards only GPS metadata, and saves validated coordinates separately
from the metadata-free served JPEG. **Show place on map** loads a map only on demand.
Photos without valid GPS still save normally. No device location is requested.
The uploader reports whether GPS was found in the received file. **Upload from
files** offers an unfiltered file chooser alongside camera/gallery; selected files
are still validated as JPEG/PNG/WebP before decoding. Android's photo picker can
redact location before the browser receives the image (see [MediaStore](https://developer.android.com/reference/android/provider/MediaStore)).
Selecting an original JPG from a file provider may preserve GPS; this depends on
the Android/browser/provider combination and should be checked on the device.
Browser regressions use a deterministic JPEG with independently written EXIF GPS
to verify compression and the submitted payload for cellar and external tastings,
plus missing GPS, invalid-file retry and responsive controls at 360/390/430 px.
Existing sanitized photos cannot recover discarded GPS; replacing them with the
original photo captures it. Apply Alembic revision `0113_memory_photo_location`
before using the new backend.

Run `npm run test:e2e:moments` for uploads, GPS, browsing, missing-location and
empty/error states, photo editing, responsive geometry and compact visual checks.

### Polaroid a schermo intero

L'album "I miei ricordi" mantiene foto e mappa e aggiunge "Polaroid": una vista a schermo intero con polaroid
trascinabili con mouse o touch, con doppio clic/doppio tocco per consultare la
degustazione. "Torna alle Polaroid" conserva le posizioni durante la consultazione;
le disposizioni sono temporanee e si ricreano cambiando filtri, pagina o vista.
Da tastiera le frecce spostano la polaroid selezionata e Invio/Spazio aprono il
dettaglio. Il tavolo carica 20 ricordi alla volta e rispetta ricerca e mese.
I colori dell'album, del tavolo e dei comandi mappa seguono il tema attivo.

Verifica mirata: `npx playwright test e2e/moments.spec.ts e2e/memories-widget.spec.ts`.
La suite copre trascinamento, doppio tocco, tastiera, ritorno alla disposizione,
paginazione, filtri, retry, temi e geometria a 360/390/430 px e desktop.

La vista Polaroid occupa il viewport su mobile e desktop. Lo sfondo usa la texture
fotografica locale `frontend/public/images/memory-cellar-oak-v1.webp`, in rovere
scuro con finitura opaca e venature naturali; non richiede immagini o servizi esterni. I test verificano anche
le dimensioni della vista rispetto al viewport.

La texture premium e stata generata con imagegen (tool integrato) e ottimizzata
in WebP. Il prompt completo e conservato in
`docs/memory-cellar-oak-v1.prompt.txt`. Il rendering usa
`cover` senza ripetizioni del motivo, su mobile e desktop.

In modalita Polaroid la testata e compatta: titolo e chiusura condividono la
prima riga, ricerca e periodo sono affiancati su desktop. I test riservano al
tavolo almeno il 75% dell'altezza desktop e il 65% mobile, senza scorrimento
verticale della vista non filtrata. Foto e dettaglio usano una testata compatta dedicata.

Il dettaglio e la vista foto condividono una testata compatta con titolo e
chiusura sulla stessa riga. Le anteprime riempiono la fascia fotografica con
`object-fit: cover`, anche per immagini verticali; il visualizzatore ingrandito
conserva la foto completa senza ritaglio.

Le didascalie delle Polaroid adattano il carattere allo spazio misurato dopo
il caricamento dei font e al cambio di larghezza. Il testo completo rimane
visibile senza line-clamp: per titoli eccezionalmente lunghi la cornice cresce
prima di scendere sotto 11 px. I test controllano titoli medi e lunghi, date
separate, ridimensionamento desktop/mobile e ritorno dal dettaglio.

### Ambassador

`npm run test:e2e:ambassador` verifica assegnazione, aggiornamento e revoca amministrativa, visibilit? della scadenza e credito omaggio per il membro, traduzioni IT/EN e geometria senza overflow a 360, 390, 430 e 1440 px. Gli screenshot di revisione sono artefatti temporanei del test.

Wine-list decorative images: `npx playwright test e2e/cellar-empty-image.spec.ts`. See [cellar image assets and generation prompts](CELLAR_IMAGES.md).

Landing: `npx playwright test e2e/landing.spec.ts` verifies the registration-first
hero, three-step introduction, compact news carousel, configurable free-plan
limit (including FAQ structured data), navigation and demo loading/error handling.
The three news slides cover purchase scanning, photo memories and the personal
dashboard. Checks exercise selection buttons, previous/next wrapping, keyboard
navigation, horizontal swipe, vertical-scroll preservation and each registration
action. Responsive geometry covers 360, 390, 430, 900, 1200 and 1440 px with no horizontal
overflow and bounded page/section heights. Signup checks cover IT/EN at 390 and
1440 px: optional cellar-name customisation, safe default name, required consents,
unchanged registration payload fields and the pending email-confirmation screen.
The reviewed `landing-it-compact.png` and `landing-en-compact.png` baselines protect
the full landing at 390 × 844. Review visual differences before explicitly updating
these baselines. No backend is required: session, public configuration and signup
responses are mocked; no real account or email is created.

External tasting metadata corrections are covered by `npx playwright test e2e/tasting-wine-detail.spec.ts`: Italian/mobile and English/desktop saves, retry after a failed save, blank-name validation, retained tasting fields, and 360/390/430 px geometry checks. `external-tasting-editor-compact.png` protects the visually reviewed 390 px editor; cellar tastings keep their existing editor.

`npx playwright test e2e/intelligence.spec.ts` checks that Intelligence matches the navigation's left edge and full width at 1440/1920 px, plus symmetric margins and content bounds/overflow at 360/390/430 px. The 1920 px case detects unwanted width caps or right alignment.

Saved Intelligence recommendations for wines missing from the current stock (or
with zero quantity) show a red cross and “No longer in your cellar”. Wine names
are reused from the already-loaded wine history when available; otherwise a
readable generic label replaces the ID. Opening, simulation, consumption,
valuation and allocation actions are disabled for unavailable wines. The feature
suite covers Italian/English, consumed/deleted/zero-stock wines, active wines,
mobile geometry and a reviewed 390 px unavailable-card visual baseline.
