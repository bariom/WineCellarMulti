# WineCellarMulti

New multi-user foundation for Wine Cellar.

The main Vinaris app has a separate Android TWA pilot for signed APK distribution
from the website. See [Android setup and release](docs/ANDROID_APP.md) for generation,
signing, domain association and device validation. It is independent of Vinaris Monitor.

## Goals

- real users, not global roles only
- households/workspaces with memberships
- strict data isolation by `household_id`
- backend-first architecture for multi-tenant correctness

## Stack

- Frontend: React + Vite + TypeScript
- Backend: FastAPI
- Database: PostgreSQL
- ORM/Migrations: SQLAlchemy + Alembic

## Initial scope

- email/password session foundation
- one active household per session
- CRUD for wines scoped by household
- Admin-only beta for guided bottle photography with backend BiRefNet segmentation, an on-device fallback, and standardized transparent list/detail images
- membership roles: `owner`, `admin`, `member`, `viewer`

## Layout

- `frontend/` web app
- `backend/` API and data layer
- `shared/` shared contracts and notes
- `docs/` architecture and roadmap

## Notes

This repository is intentionally separate from the existing `WineCellar` project.

## Countries and regions in two languages

Country and region are free text, kept as written by the catalog, an admin, a cellar
or the AI ("Toscana" or "Tuscany", "Italia" or "Italy"). The interface shows them in
the reader's language through `frontend/src/domain/places.ts`:

- countries are recognised in Italian, English, French, German, Spanish and Portuguese
  and named by the browser (`Intl.DisplayNames`), so every country is covered;
- wine regions whose Italian and English names differ (Toscana/Tuscany,
  Borgogna/Burgundy, Valle del Rodano/Rhône Valley, Vallese/Valais…) come from a short
  curated list; the others (Bordeaux, Champagne, Rioja…) are the same everywhere;
- an unknown name is shown as written; appellations and localities are never translated;
- grouping and favourites use one key per place, so "Toscana" and "Tuscany" count as one
  region, and the cellar search finds a place by its name in either language.

Nothing is translated in the database. To add a region with different names, add it to
`REGIONS` in `places.ts` and to `e2e/places.spec.ts`.

## Purchase lots

Receipt/invoice originals uploaded from this version are privately archived per
household after successful analysis, including drafts. A single document is linked
to all wines in its confirmed purchase. Open **Stock and purchases → Invoices and
receipts** in wine detail to open, download or delete the original. **Archived
documents** in the purchase import dialog also lists drafts and documents whose
wines have all been deleted. Deleting a document removes only the file; purchase
data, stock lots and duplicate-import protection remain. Deleting the last linked
wine offers an explicit choice to remove the original or keep it in the archive.
Older imports have no stored originals; uploading their original again can archive
it without repeating AI analysis or adding stock again.

Deploy migration `0119_purchase_documents` with `alembic upgrade head`. Configure
`PURCHASE_DOCUMENT_STORAGE_DIR` (default `data/purchase-documents`); Docker mounts
`PURCHASE_DOCUMENT_BACKUP_PATH` (default `./backend/data/purchase-documents`) at
`/data/purchase-documents`. Keep this private directory persistent. Server backups
include it with checksums; restore `purchase-documents/` alongside the database.
JSON exports do not contain original attachment files. Deleting a live document
does not remove copies already held in retained server backups or downloaded by users.
Targeted backend checks: `pytest tests/test_purchase_imports.py tests/test_purchase_documents.py`.

**Aggiungi vino / Add wine → Aggiungi un acquisto da ricevuta o fattura / Add a
purchase from receipt or invoice** opens bulk purchase import. Photograph a receipt
or upload JPG/PNG/WebP/PDF (10 MB, at most 10 PDF pages and 60 wine rows).
AI proposes supplier, document reference, date, currency, wines, vintages, formats,
bottle quantities and prices. Review/edit every field, compare document totals,
and explicitly choose an existing cellar record where a match is proposed.
Bottle format is separate from the wine name. Explicit volumes such as `750ml`,
`75 cl` and `0.75 L` are removed from names during preview and confirmation;
if the extracted format is missing, a single explicit volume supplies it in ml.
This also applies when reopening an existing draft. Numbers belonging to wine
names (such as `Bin 389` or `1000 Stories`) are preserved.
The purchase extraction prompt also separates clearly identified origin suffixes
from commercial wine names (for example `Le C des Carmes Haut-Brion, Pessac-Léognan`),
retaining the place in review warnings. Preview additionally cleans such suffixes
when an approved central-catalog name or alias and its appellation, region or
country agree unambiguously, before producer recovery and cellar matching. This
also works for previously analyzed drafts without another AI request. Full catalog
names containing commas, conflicting producers and unsupported or ambiguous places
are preserved; private cellar data is not used as evidence for this cleanup.
During review, matching wine name and producer can propose up to ten available
photos from the shared reference library. Selection is optional. Photo lookup also
accepts approved catalog name aliases and
unambiguous producer variants differing only in accents or French articles (for
example, Chateau des/Les Carmes Haut-Brion). Distinctive producer words must match;
inactive or ambiguous catalog entries cannot expand an exact photo lookup. The
same matching rules apply during invoice review, confirmation and wine editing.
Photos from every vintage are eligible; the original wine identity is preserved.
Check the vintage and bottle format before choosing. Editing the identity, vintage, format or target
cellar record clears the choice. Existing cellar photos are preserved. A selected
photo is copied when confirming the purchase, including purchases awaiting delivery.
If it is no longer available, the purchase is still saved with a warning. The wine
detail view remains available for adding a photo later; private cellar photos are
not searched by the purchase suggestion endpoint.
Opening a wine detail without a photo checks the Vinaris photo library again,
including after an earlier empty or failed lookup. The user can choose **Use photo**
or **Not now**; declining hides the offer for that opening. Existing photos are
preserved, and photo lookup is skipped offline and while editing the wine.
Photos and PDFs preview beside the review on desktop (expandable on phones).
Image previews support 100–300% zoom in 25% steps, with a Fit button and internal
scrolling for long receipts. Choosing another image resets zoom to 100%.
PDFs render locally with page navigation and an original-document link; no external
PDF viewer is required. The PDF renderer loads only when a PDF is reviewed.
Its worker is bundled as JavaScript (`.js`) so the preview also works on servers
that do not define a JavaScript MIME type for `.mjs` files. Deploy a fresh frontend
build to apply this fix. For the production-asset regression check, run the PDF
tests against `vite preview` with `PLAYWRIGHT_BASE_URL` set to its local URL.
Analysis is included for active subscriptions using the application's AI provider,
without consuming personal AI credit or a personal provider key. App administrators
also have included analysis without a subscription or AI Pack. Free-tier users
need a funded AI Pack: the request reserves credit, deducts actual billable usage
and refunds unused credit or a failed provider request. Label-recognition permission
is independent of this feature. Cellar owners, admins and members can confirm and
receive purchases, even when their AI credit is exhausted.
Text-based PDFs send a single extraction of their text to the configured AI provider;
scanned or mixed PDFs retain native visual analysis. Payment slips, repeated totals
and VAT already included in prices must not become additional purchase items.
Photos are sent to the configured AI provider. Originals are not archived;
only the document hash, extracted/reviewed data and import result are retained.

Confirmation saves all rows atomically. Received purchases create stock lots.
New wines also contribute their reviewed name, producer and bottle format to the
central wine registry through the same path as manual entry. Existing catalog
entries are reused; new entries await administrator approval. On confirmation,
new and existing wines inherit missing producer, grapes and technical origin data
from an unambiguous approved catalog name/alias and producer match, without another
AI request. Reviewed purchase fields and existing wine values are preserved.
Depleted records of the same wine and vintage in the active cellar can also supply
missing technical fields when their values agree. Saving wines and catalog recovery
complete empty central-catalog fields, including approved entries, without replacing
existing values; only technical metadata is shared. Prices, supplier
and document references stay private. Analysis alone does not create catalog
entries; wines without enough identity data follow the manual-entry skip rule.
Pending purchases leave physical stock unchanged. New wines appear in the cellar
right away with status **Ordinato / Ordered** and the ordered bottle count, like a
manual order (they count towards the free-plan label limit), and the purchase is listed
under **In attesa di consegna / Awaiting delivery** in the same dialog. Record full
delivery there when the bottles arrive: the wine becomes Delivered and the bottles
enter stock once, with their own lot. A purchase for a wine already in the cellar
leaves that wine untouched until delivery. When the invoice gives no bottle format,
the row defaults to 750ml. Existing wine prices are preserved; each new lot keeps its own
cost and supplier. Repeated confirmation/delivery requests are idempotent. Exact
file hashes and matching supplier/reference/date prevent repeat imports within
the active household; altered documents without a reference still need human review.

Deploy backend migration `0117_purchase_imports` with `alembic upgrade head` before
using this feature. Targeted checks: `pytest tests/test_purchase_imports.py` from
`backend/`, and `npm run test:e2e:purchase-import` from `frontend/`. AI responses are
mocked in regression tests; evaluate extraction quality against real anonymized
receipts before a broad release. Partial deliveries, original-document archival
and supplier-specific learning remain subsequent roadmap work.

For an existing wine, open **Giacenza e acquisti / Stock and purchases** in either
the detail view or the wine editor, then **Registra nuovo acquisto / Record new
purchase**. Each purchase keeps its own quantity, date, supplier and unit price;
the list includes depleted lots and shows the average cost of remaining stock.
This works in both personal and restaurant modes. Confirming a purchase saves it
immediately and increases stock. Other editor changes remain unsaved until
**Salva modifiche / Save changes**; saving them preserves the updated quantity.

## Tablet display

On a detected tablet, choose **Richiedi modalità desktop / Request desktop mode**
from **Menu**, or use **Settings → Profile → Tablet display**. The choice is
saved on that device. To return to tablet mode, use the same setting.

## Recording a tasting

Use **Registra bevuta / Record a tasting** in the desktop sidebar or the mobile
**Menu**, next to History. Choose a bottle from
the cellar (deducts one bottle, with a storage location choice when needed), or
**Un altro vino / Another wine** to save a tasting without adding inventory or a
wishlist item. Search existing wines and wishlist lists, enter a name manually,
or photograph the label when label recognition is enabled for your account.
Review recognized details before saving. Date defaults to today; ratings, notes,
occasion, pairing and companions are optional.
**Com'era in bocca? / How did it taste?** offers four optional sliders: body,
acidity, tannin and sweetness, each on five steps (for example *Molto leggero* to
*Molto pieno*). A slider never touched records nothing; one already set can be
cleared with ×. Tannin is not asked for white and sparkling wines. The same
sliders appear when a tasting is recorded from Wine Detail or a wishlist wine and
when it is edited from History or Wine Detail; History shows the recorded traits
under the tasting. They are stored with the tasting (`perceived`, migration
`0140_tasting_perceived`) and sent as `tasting_perceived`, e.g.
`{"body": 4, "sweetness": 1}`; an edit that omits the field keeps them. They are
the first first-hand data to compare with the estimated sensory profiles; for now
they do not change the taste profile or the matches.
In **History → Consumed bottles**, use **Scheda vino / Wine details** on a tasting
to open its saved wine record without leaving History. The action appears only
when that wine record is available in the current cellar.

**Foto ricordo / Memory photo** optionally attaches one image to a tasting:
take a photo or choose one from the gallery, preview it, and remove it before
saving. It also works from Wine Detail and wishlist tastings. History and Wine
Detail pair the framed memory with its date and note; select the photo to open
a larger view with the wine name. Escape or Close returns focus to the photo.
The frame and controls follow the active theme. Editing allows replacement or removal. Photos retain
their aspect ratio and are saved as metadata-free JPEGs, at most 1280 pixels on
the longest side and 200 KB. No original file is retained. The browser accepts
JPEG, PNG and WebP images up to 25 MB and compresses them before upload; the
backend independently validates and recompresses the result.

Deploy migration `0112_tasting_memory_photos` with `alembic upgrade head` before
starting the updated backend. The compact image is stored in the database in
the same transaction as the tasting, included in PostgreSQL backups, and removed
with the tasting. Image bytes are deferred from normal queries and fetched through
an authenticated household-scoped endpoint. External tasting memories additionally
require the tasting's author. JSON/Excel cellar exports do not include image bytes.
Polaroid tables request a 480-pixel JPEG thumbnail via `?size=thumbnail`; the
detail and enlarged viewer retain the stored photo. Thumbnails also work for
existing memories and require no migration. Photo responses use private ETag
revalidation: permissions are checked before returning 304, and changing or
removing a photo invalidates the cached content. Deploy backend and frontend
together for the thumbnail optimization.

External tastings appear in History and can be edited there. Use the origin filter
to show all tastings, cellar bottles, or external wines. After saving an external
wine, **Add to wishlist** opens a prefilled wishlist form; purchasing intent remains
an explicit choice. Recording requires write access and an online connection.

Targeted regression checks:

```powershell
cd backend
.venv/Scripts/python.exe -m pytest tests/test_auth_and_wines.py -k "standalone_tasting or wishlist_tasting or tasting_archive"
.venv/Scripts/python.exe -m pytest tests/test_tasting_memory_photos.py
cd ../frontend
npm run test:e2e:record-tasting
npx playwright test e2e/tasting-memory-photo.spec.ts
npm run build
```

## Wishlist offers and opportunities

When users see a wishlist wine for sale, they can report the offer: price,
merchant, link and validity date. The offer is shared anonymously with Vinaris
users of the same market country, unless the reporter keeps it private.
Wishlist wines whose best price is under the maximum price get an
**Occasione** badge with the reasons, based on price, taste and what the cellar
already holds. They can be sorted by **Migliori occasioni**.

The **Offerte** section lists every current offer of the user's market, with
the affinity of each wine to the user's taste. App admins publish merchants'
offers for any wine from *Impostazioni → Offerte*. The AI reads the pasted list
and new wines join and enrich the shared catalog. See
[docs/WISHLIST_OFFERS.md](docs/WISHLIST_OFFERS.md).

App admins see how many wines the central catalog holds in *Impostazioni → Operatività →
Catalogo vini*. **Schede doppie / Duplicate entries** lists the entries that look like
one wine: the same name under a producer written in two ways ("Cadenazzi", "Azienda
Cadenazzi"), an almost identical name, or a vintage written in the name ("Sassi Grossi
2020"; the year moves to the vintage of the wines that lack it). Entries of different types or without a
producer are not proposed. The admin chooses which entry to keep. The merge deletes the
other one and gives the kept name and producer to its wines, wishlists and tastings in
every cellar, and it cannot be undone. Quantities, notes and history are untouched; a
cellar that held both spellings keeps two positions. Shared facts, sensory profiles,
offers, bottle photos and label aging rules follow the kept wine. A wine saved or
imported later with the deleted spelling takes the kept name, so it finds the same data
and a repeated import does not double the position. *Non è un doppione / Not a duplicate*
hides a pair of different wines from every later search; *Annulla / Undo* brings it back
right after the choice.

## Run Locally

Generate local secrets first. This creates the root `.env` used by Docker and `backend/.env` used by Alembic/Uvicorn:

```bash
chmod +x setup-env.sh
./setup-env.sh
```

Start Postgres:

```powershell
docker compose up -d
```

To run the full development stack with Docker:

```bash
docker compose --profile container-app up --build
```

This explicitly starts PostgreSQL, runs backend migrations, exposes the API on `:8000`, and exposes the frontend on `:5173`.
Without the `container-app` profile Docker Compose starts only PostgreSQL; this is the production-safe default because production runs the API through systemd.
The first AI bottle-photo request downloads the approximately 214 MB
`birefnet-general-lite` model into the persistent `wine-photo-model-data` volume.
Set `WINE_PHOTO_AI_ENABLED=false` to use only the on-device fallback. When enabled, each
server-side segmentation runs in a disposable worker so ONNX Runtime memory is released after
the capture session. The browser starts warming the model while the camera is open, and the
worker exits after 75 idle seconds. `WINE_PHOTO_AI_TIMEOUT_SECONDS` defaults to 90.
The isolated worker skips unused PyMatting JIT compilation and caps ONNX CPU threads
at `WINE_PHOTO_AI_THREADS` (default 4, further limited by CPU count/affinity).
An existing `OMP_NUM_THREADS` override takes precedence; set `WINE_PHOTO_AI_THREADS=0`
to restore ONNX automatic threading. For CPU-quota-limited containers, explicitly
set the cap to the allocated CPU budget. The model, inference resolution and mask
refinement are unchanged. The idle exit still releases the model's memory.

The segmentation sessions run without ONNX Runtime's CPU memory arena
(`WINE_PHOTO_AI_CPU_MEM_ARENA=false`, the default). The arena never returns memory
and grows again on the next run: measured on a 1016x1525 bottle frame, the worker
held 12.6 GB after two cutouts. Without it the same cutouts peak at 6.7 GB, fall
back to about 0.5 GB between cutouts, take the same time and produce pixel-identical
images.
Cutouts are serialized in one worker, so that peak is the whole cost.

To measure on the actual server, run sequentially from `backend/` (never run these
memory-intensive benchmarks concurrently):

```bash
python -m scripts.benchmark_bottle_photo --threads 0 --runs 3
python -m scripts.benchmark_bottle_photo --threads 4 --runs 3
python -m scripts.benchmark_bottle_photo --threads 4 --runs 3 --catalog
```

The benchmark uses a synthetic bottle by default; pass `--image /path/to/capture.jpg`
for a real capture. It runs locally without uploading or saving images, reports
startup/inference/refinement timings, the process's memory after each step and its
sampled peak (`peak_rss_mb`), and a pixel checksum, and may download the model on
first use. `--catalog` measures the cutout of a bottle framed from a catalog photo;
prefix a run with `WINE_PHOTO_AI_CPU_MEM_ARENA=true` to compare with the arena. `--jit` restores the former PyMatting startup for comparison.
Exclude model download time from comparisons and compare repeated warm runs.
Synthetic output equality is a regression check, not a real-photo quality evaluation.
Application logs include `bottle_photo_ai` timings and the configured thread count
(`0` means ONNX automatic) without image content.
These timings use Uvicorn's INFO logger so they are visible with the standard
service configuration. After restarting the updated backend and processing a photo:

```bash
sudo journalctl -u winecellarmulti-backend.service --since "15 minutes ago" --no-pager | grep "bottle_photo_ai"
```

Run the backend:

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev,photo-ai]"
alembic upgrade head
chmod +x dev.sh
./dev.sh
```

Run the frontend in a second terminal:

```bash
cd frontend
npm install
npm run dev
```

On Windows, to test the local frontend against the production API (without Docker), run:

```powershell
.\scripts\start-frontend-production-data.cmd
```

Then open `http://localhost:5173`. This uses production authentication and data, so avoid destructive tests.

Or run backend and frontend together from the repository root:

```bash
chmod +x dev.sh
./dev.sh
```

## Code quality

The frontend build checks both entry-asset budgets and a 500 kB minified limit for
every JavaScript chunk, including lazy-loaded features. Cellar panels have a separate
cacheable chunk; tasting, live scanning, the cellar assistant and Wine Pulse load
when their UI is rendered. Keep shared dependencies outside manual chunk groups so
they do not pull feature code into the initial entry.

To validate the production chunk graph, serve `npm run preview` and run targeted
Playwright tests with `PLAYWRIGHT_BASE_URL=http://127.0.0.1:4173`.

Frontend E2E guardrails and scope-aware test selection are documented in
[`docs/FRONTEND_E2E.md`](docs/FRONTEND_E2E.md). The focused Wine Detail command
is `npm run test:e2e:wine-detail` from `frontend/`.
Tests are split by feature: select only the affected suites (for example
`test:e2e:personal-dashboard` or `test:e2e:record-tasting`). One runner uses two
workers by default; pass `-- --workers=1` when needed. `test:e2e:app` runs the
former monolithic suite across its feature files; `test:e2e` runs all E2E tests.
The E2E guide also documents safe coordination of independent test agents.

Collector dashboard checks: run `npm run test:e2e:collector` from `frontend/`.
All private-cellar dashboard editions share the collector's editorial navigation,
typography and surfaces. Check the seven other editions at 360, 390, 430 and 1440 px
with `npm run test:e2e:home-dashboard -- --grep "editorial dashboard|shows contextual KPIs"`.
The collection atlas exposes Origins, Maturity and Value as selectable visual scenes,
outside the operational details disclosure. It appears in the mobile Collection tab
and directly on desktop. Only the active scene is mounted; the origins map retains
its viewport-based deferred loading.

The collector edition uses an editorial serif hierarchy, quiet navigation, paper-toned
surfaces and open metric rows. The maturity instrument separates the drinking window
from its ideal period and marks the current year; incomplete windows remain explicit.
Mobile Wines presents highlights and recent arrivals; drink-now recommendations live
only in the dedicated Priorities tab. Mobile highlights place the bottle beside its identity and selection metric,
with the drinking window below. Geometry checks keep the first card above the bottom
navigation at the supported phone sizes. Editorial layout checks also cover 1024, 1280 and 1920 px, alongside the existing
360, 390, 430 and 1440 px checks. Review rendered images before updating visual baselines.
Bottle photography leads the dashboard: key positions, ready-to-drink wines and recent
arrivals are visible before the KPIs, with larger photos on mobile and desktop.
Recent arrivals form one horizontal photo gallery below the two main cards; on narrow
screens the gallery scrolls independently without horizontal page overflow.
Mobile has three dedicated views: Wines, Priorities and Collection. Only homogeneous
photo galleries scroll horizontally, with stable row heights and no autoplay.
Mobile highlights show their selection reason and a key figure. Tapping a highlight
opens an accessible bottom sheet with supporting values and, when dates are available,
a per-bottle value chart. The sheet links to the full wine detail. Growth comparisons
use purchase price (excluding gift prices below 1) or the first valid same-currency
valuation; zero or negative changes are not labelled as growth highlights.
Indicators and expandable selections use normal flow, without adaptive carousel heights.
Desktop retains its grid layout. Its ready-to-drink selection shows two photographed
wines per page, with manual previous/next controls and a compact single-wine layout.
The overview counts the whole active cellar (including shared ownership), separates
physical availability from other stock, and shows bottle and wine counts together.
Valuation coverage is weighted by bottles; totals use current values with purchase
prices as a fallback and keep currencies separate. Drinking-window priorities use
physically available stock and calendar years, not exact expiry dates. Details and
wine selections expand inline; the extended collection analysis is collapsed by default.
The collector tests cover KPI calculations, navigation, empty data, responsive geometry
and a reviewed 390 px visual baseline. Update that baseline only after visual review:
`npm run test:e2e:collector -- -g "collector responsive layout 390" --update-snapshots`.
The highlight sheet also has a reviewed 390 px baseline; update it with
`npm run test:e2e:collector -- -g "collector highlight insight 390" --update-snapshots`.

Install the backend development dependencies and activate its virtual environment:

```bash
cd backend
python -m pip install -e ".[dev]"
source .venv/bin/activate
cd ..
```

On Windows PowerShell, use `.venv\Scripts\Activate.ps1` in place of
`source .venv/bin/activate`.

Then install the Git hooks from the repository root:

```bash
pre-commit install
```

The hooks validate staged application Python files with Ruff (lint and format)
and Pyright. Run the same checks manually with:

```bash
ruff check app
ruff format --check app
pyright app
pytest
```

Update backend and frontend from the repository root:

```bash
./update.sh
```

The update script is diff-aware: it installs backend dependencies only when `backend/pyproject.toml` changes, applies Alembic only for migration changes, reinstalls frontend dependencies only when `package.json` or `package-lock.json` changes, and rebuilds the frontend only when frontend source/build inputs change (or the required local build directories are missing). It restarts the backend only when backend runtime code, dependencies, or migrations changed. Use `./update.sh --force` to rebuild the frontend and restart the backend regardless of detected changes. PostgreSQL must already be running.

Start or recover the production stack after a reboot/outage:

```bash
chmod +x start.sh
./start.sh
```

First-time service installation on the Linux server:

```bash
./start.sh --install-services --build
```

Production environment values:

```env
APP_ENV=production
APP_DEBUG=false
SESSION_COOKIE_SECURE=true
FREE_TIER_LABEL_LIMIT=15
# false: disponibile soltanto agli amministratori dell'app; true: disponibile agli utenti
RESTAURANT_MODE_ENABLED=false
CORS_ORIGINS=https://vinaris.app,https://www.vinaris.app,http://localhost:5173,http://127.0.0.1:5173
```

Open `http://<server-ip>:5173`.

## Android PWA

WineCellarMulti can be installed from Android Chrome when served over HTTPS.
The frontend includes a web app manifest and service worker.
The installed app supports portrait and landscape orientation, following the
phone's auto-rotate setting. An existing installation may need to receive an
updated web app manifest before this change takes effect.

Production preview uses port `4174` to avoid conflicting with the old WineCellar app that already uses `4173`:

```bash
cd frontend
npm run build
```

In production nginx serves `frontend/dist` directly with compression and
long-lived caching for hashed assets. `vite preview` remains available only
for local verification of a production build.

See `docs/PWA_DEPLOYMENT.md` for the nginx configuration.

To start WineCellarMulti automatically after a server reboot, install the systemd services documented in `docs/SYSTEMD_DEPLOYMENT.md`.

## Reset Local PostgreSQL

If the local PostgreSQL password is no longer known, regenerate local secrets and recreate the development database volume:

```bash
./setup-env.sh --force
docker compose down
docker volume rm winecellarmulti_postgres-data
docker compose up -d postgres
./update.sh
```

This deletes the local development database. Do not run it if you need to preserve existing data.

## AI Features

AI generation runs only from the backend.

AI wine valuations (including full enrichment and wishlist price searches) use the
user's **Reference market** under Settings → Profile. The country is independent
of language and wine currency. Select Switzerland, Italy, Germany, United States,
or another supported market to prioritize local retail listings. Without a country,
new searches are international and send no fixed Swiss location to web search.
The valuation source view shows the saved market and flags foreign or unspecified
source countries; foreign listings do not prove local availability or import costs.
Existing valuations keep their original provenance. Changing the preference affects
future searches; refresh an existing estimate to obtain prices for the new market.
Shared valuation results are cached by country as well as wine, format, language,
and currency. Legacy estimates with no market provenance are not reused as
international estimates. Apply migration `0110_valuation_market` before starting
the updated backend (`cd backend` then `alembic upgrade head`).

New and existing users who have not completed personal setup see a two-step
onboarding after sign-in and any required legal acceptance. It covers language,
reference market, the initial private-cellar dashboard, and an optional daily wine
budget explicitly expressed in CHF. Restaurant mode keeps its own dashboard.
Users can choose international search explicitly or defer setup with **Later**;
deferral lasts for the current app session. Settings → Profile offers **Complete
setup** or **Review setup**. Preferences and completion are saved atomically per
user and persist across devices. Demo and offline sessions bypass this flow.
Migration `0111_user_onboarding` leaves existing users pending setup without
changing their current preferences. Run `alembic upgrade head` before deploying.

Two modes are now supported:

- personal OpenAI key per user
- Vinaris-managed AI Pack purchased via Stripe, using the application OpenAI key server-side

To enable the app-managed AI Pack, configure `OPENAI_API_KEY` in `backend/.env`, then restart the backend. This key is never exposed to end users.

The recommended deployment configuration enables GPT-6 routing: GPT-6 Luna handles
focused, high-volume work and GPT-6.1 Sol handles balanced and advanced analysis.
GPT-6 Astra is available as an explicit quality-first choice, while GPT-5.5 remains
the controlled rollback target. See [docs/OPENAI_MODELS.md](docs/OPENAI_MODELS.md)
for routing, fallback and rollback instructions.

Legacy per-feature model overrides remain accepted for backward compatibility:

```bash
OPENAI_AI_NOTES_MODEL=gpt-5.4-mini
OPENAI_DRINK_WINDOW_MODEL=gpt-5.4
OPENAI_VALUE_MODEL=gpt-5.4-mini
OPENAI_GRAPE_MODEL=gpt-5.4-nano
OPENAI_WISHLIST_MODEL=gpt-5.4
OPENAI_PAIRING_MODEL=gpt-5.4
```

Current AI actions: wine notes, drinking window, value estimate, grape composition, wishlist strategy, food pairing, and source-backed buying advice. App administrators can also research a verified vineyard, estate, or appellation location for each distinct wine; these application-funded results include their evidence precision and are displayed on a map in the wine detail. Buying advice supports drink-now, cellaring, and food-pairing goals, plus today/tomorrow/flexible delivery deadlines and a buyer location. Urgent searches favor local pickup; flexible searches can include online retailers.

Bottle recognition uses Luna. The same client-side capture is retained for the
product photo while an in-memory, EXIF-corrected JPEG copy and optional label
crop are sent by the backend for recognition. No temporary image is persisted
before the wine is saved.

```env
WINE_RECOGNITION_MAX_INPUT_BYTES=16000000
WINE_RECOGNITION_MAX_DIMENSION=1600
WINE_RECOGNITION_JPEG_QUALITY=88
WINE_RECOGNITION_TIMEOUT_SECONDS=45
```

Luna uses the configured economy model. `OPENAI_ENABLE_GPT56` retains its legacy
name but now enables the GPT-6 model set; keep it `true` for `gpt-6-luna`.

Users can choose the AI source in the application settings:

- `Automatic`: prefer personal key, otherwise use Vinaris AI Pack
- `My OpenAI key`
- `Vinaris AI Pack`

## Stripe Payments

Stripe Checkout creates a user-specific redeem code after payment. Configure these values in `backend/.env`, run `alembic upgrade head`, then restart the backend:

```env
STRIPE_SECRET_KEY=sk_live_or_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_MONTHLY_PRICE_ID=price_monthly_...
STRIPE_ANNUAL_PRICE_ID=price_annual_...
STRIPE_AI_CREDIT_PRICE_ID=price_ai_credits_...
STRIPE_AI_CREDIT_AMOUNT_USD=5.00
STRIPE_AI_CREDIT_LABEL=Vinaris AI Pack
AI_PACK_MARKUP_PERCENT=15
FREE_TIER_AI_PACK_MARKUP_PERCENT=100
SIGNUP_AI_CREDIT_USD=0.50
STRIPE_MONTHLY_ENTITLEMENT_DAYS=31
STRIPE_ANNUAL_ENTITLEMENT_DAYS=365
STRIPE_SUCCESS_URL=https://vinaris.app/?stripe_checkout=success
STRIPE_CANCEL_URL=https://vinaris.app/?stripe_checkout=cancelled
STRIPE_PORTAL_RETURN_URL=https://vinaris.app/?billing_portal=return
```

Create the two Stripe prices as recurring prices: one monthly and one annual. `STRIPE_PRICE_ID` is still accepted as a legacy fallback for annual access only. If you do not use an annual Stripe Price ID, configure a one-time annual amount instead:

```env
STRIPE_PAYMENT_AMOUNT_CENTS=4900
STRIPE_PAYMENT_CURRENCY=chf
STRIPE_PAYMENT_LABEL=Vinaris annual access
```

Create a Stripe webhook endpoint pointing to:

```text
https://vinaris.app/api/v1/billing/stripe/webhook
```

Enable these events:

```text
checkout.session.completed
invoice.paid
invoice.payment_failed
customer.subscription.updated
customer.subscription.deleted
```

`checkout.session.completed` is also used for one-time AI Pack purchases. When the AI Pack product is bought, the user receives a balance in USD-equivalent AI budget, and future AI requests consume that balance until it reaches zero.

`AI_PACK_MARKUP_PERCENT` adds the configurable spread used for subscribed users. `FREE_TIER_AI_PACK_MARKUP_PERCENT` is the separate, normally wider spread for free-tier AI Pack usage. Both can be changed immediately from **Settings → Operations → AI model price book**; persisted console values override the environment defaults. App admins continue to consume AI budget at the base estimated OpenAI cost. Free-tier accounts cannot use a personal OpenAI key and can use AI from their welcome credit or a positive AI Pack balance. `FREE_TIER_LABEL_LIMIT` controls the private-cellar cap of active distinct labels (15 by default); `SIGNUP_AI_CREDIT_USD=0.50` grants each new account 50 cents of welcome AI credit.

### Updating AI model prices

Token costs are not hard-coded operationally. The built-in price book is used by default, while `OPENAI_MODEL_PRICING_USD_PER_MILLION_TOKENS` can override an existing model or add a new one without changing application code. The value is a JSON object of USD prices per one million tokens:

```env
OPENAI_MODEL_PRICING_USD_PER_MILLION_TOKENS={"gpt-new":{"input":"1.25","cached_input":"0.125","output":"10"}}
```

All three fields are required and must be non-negative. Update the variable and restart the backend; an invalid price book makes AI requests fail safely instead of recording an unreliable cost.

An app administrator can instead maintain the same JSON from **Settings → Operations → AI model price book**. Console values are persisted in the database and take precedence immediately; the **Ask AI** button uses server-side web search to prepare a reviewable draft and never saves it automatically.

The webhook creates redeem codes, renewal notifications, and subscription status notifications. A browser redirect alone is not trusted. Enable Stripe Customer Portal in the Stripe dashboard so users can manage or cancel subscriptions from the app.

## Email Notifications

To enable email notifications for new pending users, approval/rejection outcomes, household invites, and Stripe redeem codes, configure either SMTP or Resend in `backend/.env`.

SMTP:

```env
EMAIL_PROVIDER=smtp
EMAIL_FROM_EMAIL=noreply@your-domain.tld
EMAIL_FROM_NAME=Vinaris
SMTP_HOST=smtp.your-provider.tld
SMTP_PORT=587
SMTP_USERNAME=your-smtp-user
SMTP_PASSWORD=your-smtp-password
SMTP_USE_TLS=true
SMTP_USE_SSL=false
```

Resend:

```env
EMAIL_PROVIDER=resend
EMAIL_FROM_EMAIL=noreply@your-verified-domain.tld
EMAIL_FROM_NAME=Vinaris
RESEND_API_KEY=re_xxxxxxxxx
```

Emails are sent best-effort. If email delivery is not configured or a delivery fails, the application flow still completes and the email is skipped. Email verification requires a working email provider. Admin alerts go to all approved, unblocked application admins.

Co-ownership agreements support both registered Vinaris users and external participants. Registered users receive an in-app notification and can optionally receive email; external participants receive a private response link by email. If delivery fails, the agreement creator can copy the participant-specific link from the wine detail. Each new agreement is versioned, snapshots the wine and ownership terms, and becomes final only after every participant accepts it.

## Privacy, terms, and complete backups

Privacy and terms are available before registration at `/privacy` and `/terms`.
Registration records separate, versioned acceptance of both documents. Existing
users must accept the current version before accessing business APIs. Configure
the public controller details described in
[docs/LEGAL_DOCUMENTS.md](docs/LEGAL_DOCUMENTS.md) before deployment.

Nightly backups now package PostgreSQL and the complete wine-photo store in one
checksummed bundle. Use `scripts/verify-backup.sh` for a disposable restore test
and follow [docs/BACKUP_AND_RESTORE.md](docs/BACKUP_AND_RESTORE.md) for recovery.

Wine Pulse provides a deliberately small Italian/English wine-news edition.
Collection and AI curation run independently from the web process; deployment,
source configuration and editorial safeguards are documented in
[docs/WINE_PULSE.md](docs/WINE_PULSE.md).

The public blog (`/it/blog/`, `/en/blog/`) is generated from Markdown posts in
`frontend/content/blog/` with the other static pages, RSS feeds and sitemap; how to
write, check and publish a post is in [docs/BLOG.md](docs/BLOG.md).

Restaurant cellars can record bottle sales and review revenue, bottle cost and
gross margin; see [docs/RESTAURANT_MODE.md](docs/RESTAURANT_MODE.md).

Find the Linux machine IP with:

```bash
hostname -I
```

## Current API

- `GET /health`
- `GET /api/v1/session`
- `POST /api/v1/auth/register`
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/logout`
- `POST /api/v1/auth/password-reset/request`
- `POST /api/v1/auth/password-reset/confirm`
- `GET /api/v1/co-ownership-agreements/wines/{wine_id}`
- `POST /api/v1/co-ownership-agreements/wines/{wine_id}`
- `GET /api/v1/co-ownership-agreements/public/{token}`
- `POST /api/v1/co-ownership-agreements/public/{token}/respond`
- `GET /api/v1/billing/status`
- `POST /api/v1/billing/checkout`
- `POST /api/v1/billing/redeem`
- `POST /api/v1/billing/stripe/webhook`
- `GET /api/v1/wines`
- `POST /api/v1/wines`
- `GET /api/v1/wines/{wine_id}`
- `PATCH /api/v1/wines/{wine_id}`
- `DELETE /api/v1/wines/{wine_id}`
- `GET /api/v1/wishlist`
- `GET /api/v1/wine-pulse`
- `POST /api/v1/wishlist`
- `PATCH /api/v1/wishlist/{item_id}`
- `DELETE /api/v1/wishlist/{item_id}`
- `POST /api/v1/imports/legacy-json`
- `POST /api/v1/ai/wines/{wine_id}/notes`
- `POST /api/v1/ai/wines/{wine_id}/all`
- `POST /api/v1/ai/wines/{wine_id}/drink-window`
- `POST /api/v1/ai/wines/{wine_id}/value`
- `POST /api/v1/ai/wines/{wine_id}/grapes`
- `POST /api/v1/ai/wishlist/{item_id}/strategy`
- `POST /api/v1/ai/pairing`
- `POST /api/v1/ai/buying-advice`

The current auth flow uses email/password registration, HTTP-only session cookies, and one active household per session. Legacy JSON import is scoped to the active household and requires an owner/admin role.

Settings > Theme offers the base appearance (System, Light, Dark) and five signature
themes shown as live previews: Collector Atelier, Pietra & Vigna (mineral white and
pine), Maison Champagne (warm ivory), Cave Privée (dark ink and champagne) and Private
Cellar. The choice persists per user.
Older themes were retired on 28 Oct 2026. Migration `0127_retire_themes` stores
existing choices as the closest signature theme; the API still accepts the old
values from cached clients and stores them the same way (`backend/app/core/themes.py`,
mirrored in `frontend/src/domain/themes.ts`).

### Vinaris Ambassador

Gli amministratori possono gestire un?affiliazione da **Impostazioni ? Utenti**, selezionando un utente approvato e aprendo **Vinaris Ambassador**. Impostare la data/ora di scadenza e il saldo AI omaggio desiderato in USD; il valore sostituisce il saldo promozionale residuo, non si somma a esso. L?affiliazione pu? essere aggiornata o revocata.

Un Ambassador ha accesso completo alle funzionalit? utente (inclusi ricordi fotografici, riconoscimento etichette, foto, assistente e modalit? ristorante), senza permessi amministrativi. Le chiamate AI consumano prima il credito promozionale, poi quello ordinario; rimane disponibile anche la configurazione di una chiave personale. Le impostazioni globali di disponibilit? dei servizi restano applicabili.

Alla scadenza o revoca, accesso e credito promozionale cessano automaticamente. Abbonamenti, permessi ordinari e credito acquistato restano validi secondo le rispettive condizioni. Una nuova affiliazione non riattiva il credito omaggio precedente. Nessuna cancellazione dei dati della cantina avviene alla scadenza.

Prima del rilascio eseguire `alembic upgrade head` da `backend/`: la migrazione `0118_ambassador` separa i saldi promozionali da quelli ordinari, mantenendo il credito esistente. Verifiche mirate: `pytest tests/test_ambassador.py` e, da `frontend/`, `npm run test:e2e:ambassador`.

Il riconoscimento di fatture e scontrini completa il produttore mancante usando corrispondenze esatte di nome o alias nel catalogo centrale approvato. Il dato viene proposto nella revisione, senza sovrascrivere il produttore letto nel documento. Nomi ambigui, schede non approvate e cantine private non vengono usati per dedurre il produttore.
