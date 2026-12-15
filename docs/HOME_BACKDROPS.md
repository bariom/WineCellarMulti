Home photographic backgrounds
============================

Generated with the built-in image generation tool in September and [October 2026](HEADER_IMAGES_2026_10.md). Six more scenes were generated on December 15, 2026, bringing the rotation to 16. Original PNGs are preserved in the Codex generated-images directory. Production assets are JPEG quality 85, approximately 250 KB each. Only the selected photograph is requested.

A random scene is saved in sessionStorage under `vinaris.home-backdrop.v1`. In-app navigation and theme changes preserve it. A full reload (including Ctrl+F5) randomly selects one of the other scenes, excluding the previous image. Logout clears it. A new tab session chooses again. If storage is unavailable, the choice persists in memory until reload, but consecutive repeats cannot be excluded across reloads. Failed images fall back to the existing cellar photograph, then to the forest-green surface.

The decorative image layer is independent of theme background rules. Desktop uses a compact photographic masthead and transparent navigation over the page surface; dashboard choices retain their shared position below navigation.

Inner pages draw the session's scene in a much shallower masthead (`CellarRefined.css`, `center 42%`). Scenes whose landmark sits lower set their own vertical focus in `COMPACT_POSITION` (`CellarHomeBackdrop.tsx`); the backdrop session test saves `scene-compact.png` for each scene to review it.

Header colors are centralized in `frontend/src/components/CellarHeaderTheme.css` for all 18 resolved themes (System resolves to Light or Dark). Inner pages use a dark surface matched to the palette; Home retains the photograph with a matching translucent tint. Ivory text and notification icons remain unchanged. Theme changes do not choose another photograph. Failed photographs now fall back to the theme's header surface. The scoped palette does not recolor cards, Riserva artwork or restaurant headers.

Targeted regression coverage: `npx playwright test -g "header palettes|compact section header|Home backdrop themes"`. This checks both header compositions, text contrast, notification layering and responsive layouts; inspect generated screenshots before accepting visual baselines.

Validation: 107 existing Home checks passed initially; five page-baseline differences were visually reviewed and intentionally accepted. All five affected tests then passed without snapshot-update mode, alongside 17 backdrop checks (22 final checks passed). Six themes were rendered on mobile and desktop; responsive coverage includes 360, 390, 430 and desktop widths through 1920 px. Production build and final local build passed. No backend changes or backend test runs.

Prompt set
----------

## vineyard

Asset: `frontend/public/images/home-vineyard-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic photographic background for Vinaris premium wine-cellar application header. Create one landscape photograph, 3:1 wide composition, of terraced European vineyards at late afternoon, layered vine rows crossing gentle hills with a small warm limestone winery on the far right. Realistic botanical and stone textures, soft atmospheric depth, restrained forest green, sage and warm copper sunlight, luxurious quiet editorial photography, natural not oversaturated. Left 45 percent subdued darker greenery with low visual detail to support white interface text, recognizable landscape and winery concentrated in the right half and middle horizontal band so a shallow banner crop retains the subject. The right half must remain luminous and clearly legible, not uniformly dark. No people, no labels, no text, no logos, no typography, no frame, no UI. This is a background photograph, not a screenshot.

## barrels

Asset: `frontend/public/images/home-barrels-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic photographic hero background for Vinaris, a premium private wine-cellar application. One wide landscape photograph, 3:1 panoramic composition: intimate historic European barrel cellar, warm limestone vaults, oak barrels in disciplined rows receding to a small softly lit arch on the right, wood grain, naturally worn stone. Quiet luxury editorial architectural photography, soft warm side lighting, forest green shadows, sage and warm bronze highlights, restrained contrast, realistic materials. Left 45 percent quiet deep shaded stone for white interface text; most identifiable architecture and barrels in the right half and central horizontal band, readable in a very shallow website crop. Keep the right half sufficiently illuminated to see architectural texture, not black. No people, no labels, no readable text, no signage, no logos, no watermark, no UI or frame. Not a screenshot.

## tasting

Asset: `frontend/public/images/home-tasting-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic editorial background photograph for Vinaris premium private cellar app. One photograph, wide 3:1 landscape composition. A quiet wine tasting room overlooking soft vineyard hills, a single elegant crystal stemmed glass holding a little red wine and a plain unlabelled dark wine bottle on a worn limestone ledge on the right, warm late-afternoon light through an old stone window. Sophisticated realistic still life with natural glass reflections, stone pores, subtle atmospheric landscape. Muted forest-green shadows, warm ivory stone, copper sunlight. Left 45 percent softly shaded uncluttered stone with low contrast for white interface copy; wine glass and bottle and window concentrated in right half in the central horizontal band so recognizable in a shallow banner crop. The image must remain clearly photographic and illuminated, not a nearly black texture. No people, no text, no labels, no logos, no watermark, no graphic overlays, no UI, no frame.

## langhe

Asset: `frontend/public/images/home-langhe-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic photographic background for Vinaris premium wine-cellar application header. Create one landscape photograph, 3:1 wide composition, of the Langhe hills in Piedmont at early morning: layered ridges of autumn vineyards emerging from low valley fog, a small hilltop village with a medieval brick castle tower on the crest at the right, distant Alps faintly visible. Realistic vine rows, soft atmospheric depth, restrained forest green and sage shadows, warm copper and muted gold light on the ridges, luxurious quiet editorial photography, natural not oversaturated. Left 45 percent subdued darker hillside and fog with low visual detail to support white interface text; village, tower and sunlit ridges concentrated in the right half and middle horizontal band so a shallow banner crop retains the subject. The right half must remain luminous and clearly legible, not uniformly dark. No people, no labels, no text, no logos, no typography, no frame, no UI. This is a background photograph, not a screenshot. Critical crop constraint: place the entire castle tower, village and ridgeline against fog at x=70–78%, y=50% from the top, entirely between 39% and 61% of image height. The upper third on the right should be generous atmospheric sky. The left 45% must remain dark including the sky. Keep the scene small and distant. No watermark.

## douro

Asset: `frontend/public/images/home-douro-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic photographic background for Vinaris premium wine-cellar application header. Create one landscape photograph, 3:1 wide composition, of the Douro Valley in Portugal at golden hour: steep schist terraces of vineyards stepping down in curved contour lines to a wide bend of the river on the right, a small whitewashed quinta with a terracotta roof on the slope, calm water reflecting warm sky. Realistic dry-stone terrace walls and vine textures, soft atmospheric haze, restrained forest green, sage and warm copper sunlight, luxurious quiet editorial photography, natural not oversaturated. Left 45 percent subdued shaded terraced slope with low visual detail to support white interface text; river bend, quinta and sunlit terraces concentrated in the right half and middle horizontal band so a shallow banner crop retains the subject. The right half must remain luminous and clearly legible, not uniformly dark. No people, no boats with lettering, no labels, no text, no logos, no typography, no frame, no UI. This is a background photograph, not a screenshot.

## lavaux

Asset: `frontend/public/images/home-lavaux-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic photographic background for Vinaris premium wine-cellar application header. Create one landscape photograph, 3:1 wide composition, of the Lavaux vineyard terraces in Switzerland in late afternoon: steep terraced vineyards held by old stone walls descending to a large calm alpine lake on the right, a small stone winegrower's village with a church spire among the vines, snow-dusted Alps across the water in soft haze. Realistic stone wall and vine leaf textures, clear mountain light, restrained forest green, sage, cool lake blue-grey and warm copper sunlight on the walls, luxurious quiet editorial photography, natural not oversaturated. Left 45 percent subdued darker terraces in shade with low visual detail to support white interface text; lake, village and mountains concentrated in the right half and middle horizontal band so a shallow banner crop retains the subject. The right half must remain luminous and clearly legible, not uniformly dark. No people, no labels, no text, no logos, no typography, no frame, no UI. This is a background photograph, not a screenshot.

## etna

Asset: `frontend/public/images/home-etna-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic photographic background for Vinaris premium wine-cellar application header. Create one landscape photograph, 3:1 wide composition, of an old vineyard on the slopes of Mount Etna in Sicily at late afternoon: gnarled bush-trained vines on individual chestnut stakes growing in black volcanic soil, terraces of dark dry-stone lava walls, the broad volcano with a faint plume softened by haze in the distance on the right. Realistic lava stone, ash soil and old vine bark textures, soft atmospheric depth, restrained forest green foliage against charcoal earth, warm copper sunlight, luxurious quiet editorial photography, natural not oversaturated. Left 45 percent subdued dark lava wall and soil with low visual detail to support white interface text; vines, terraces and the volcano concentrated in the right half and middle horizontal band so a shallow banner crop retains the subject. The right half must remain luminous and clearly legible, not uniformly dark. No people, no labels, no text, no logos, no typography, no frame, no UI. This is a background photograph, not a screenshot. Critical crop constraint: place the entire volcano summit with its plume above a narrow band of sunlit vines at x=70–78%, y=50% from the top, entirely between 39% and 61% of image height. The upper third on the right should be generous atmospheric sky. The left 45% must remain dark including the sky. Keep the scene small and distant. No watermark.

## winter-vineyard

Asset: `frontend/public/images/home-winter-vineyard-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic photographic background for Vinaris premium wine-cellar application header. Create one landscape photograph, 3:1 wide composition, of a European vineyard in winter at blue hour just after sunrise: rows of bare pruned vines on wires under a thin layer of fresh snow, receding over a gentle hill toward a small stone winery with one warmly lit window on the far right, pale clear sky. Realistic frost on vine wood and wire, crisp snow texture, cool slate blue and deep forest green shadows, a restrained touch of warm copper light from the window and the low sun, luxurious quiet editorial photography, natural not oversaturated. Left 45 percent subdued darker blue-green shaded snow field with low visual detail to support white interface text, never bright white there; vine rows and winery concentrated in the right half and middle horizontal band so a shallow banner crop retains the subject. The right half must remain luminous and clearly legible, not uniformly dark. No people, no footprints forming shapes, no labels, no text, no logos, no typography, no frame, no UI. This is a background photograph, not a screenshot. Critical crop constraint: place the entire small winery with its lit window and snowy vine rows at x=70–78%, y=50% from the top, entirely between 39% and 61% of image height. The upper third on the right should be generous atmospheric sky. The left 45% must remain dark including the sky. Keep the scene small and distant. No watermark.

## amphorae

Asset: `frontend/public/images/home-amphorae-v1.jpg`

Use case: photorealistic-natural. Asset type: panoramic photographic hero background for Vinaris, a premium private wine-cellar application. One wide landscape photograph, 3:1 panoramic composition: a quiet stone cellar for amphora-aged wine, large terracotta clay vessels in a disciplined row, some buried to the shoulder in a gravel floor with round stone lids, receding toward a small softly lit arched doorway on the right, low raking daylight revealing clay texture. Quiet luxury editorial architectural photography, soft warm side lighting, forest green shadows, sage and warm terracotta and bronze highlights, restrained contrast, realistic handmade clay and worn stone. Left 45 percent quiet deep shaded stone wall for white interface text; most identifiable amphorae and the arch in the right half and central horizontal band, readable in a very shallow website crop. Keep the right half sufficiently illuminated to see clay and stone texture, not black. No people, no labels, no chalk markings, no readable text, no signage, no logos, no watermark, no UI or frame. Not a screenshot.
