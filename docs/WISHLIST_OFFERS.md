# Wishlist offers and opportunities

A user who sees a wishlist wine for sale reports the offer: price, merchant,
optional link and a validity date, which defaults to 14 days and can be at most
180. The offer is linked to the wine's catalog identity (producer, name and
vintage, normalized; the same `SharedWineIdentity` used for shared wine facts),
so it reaches every user who has that wine in a wishlist.

## Filling the form from pasted text

Users who can use AI see a box in the offer form for pasting a merchant's
newsletter, web page or message. **Compila con AI** calls
`POST /api/v1/wishlist/{item_id}/offers/extract`. The call uses the economy
model, task `structured_extraction`, normal credits or the user's own key, and
the prompt `wishlist.offer_extraction` v1. The call fills the price per bottle,
currency, merchant, link and end date. **Nothing is saved:** the user checks
the form and saves it. The AI output is untrusted
(`services/wine_offer_extraction.py`):

- prices outside 0–1,000,000 are dropped;
- a currency that is not a three-letter ISO code is dropped;
- links are kept only if they appear in the pasted text;
- a past end date is dropped with a warning, and a date too far ahead is capped
  at 180 days;
- `same_wine` (`yes`, `no` or `unsure`) warns when the text seems to describe a
  different wine, vintage or format.

## Who sees an offer

- **Shared (default).** Visible to every household whose user has the same
  market country (`users.market_country`) as the reporter. The response never
  includes the reporting household or user (`offer_payload`). They are stored
  only so the reporter can remove the offer and so abuse can be moderated.
- **Private** ("Condividi" unchecked). Visible only to the reporting household.
- Offers match only the same bottle format, e.g. 75 cl or magnum.
- An offer disappears from current offers when it passes `valid_until`, or when
  any user who can see it marks it sold out. Only the reporting household can
  delete it.
- A user without a market country sees only shared offers that have no market.
- The demo is read-only (`enforce_demo_read_only`). As a second guard, an offer
  from a demo household is always stored as private.

`shared_wine_offers` is the one table where data entered by one household
reaches others. Any query on it must go through `visibility_filter(context)`.

## Opportunity signal

`GET /api/v1/wishlist/opportunities?wishlist_list_id=…` returns, for each
wishlist wine with a current price, a deterministic score out of 100. It uses no
AI and no credits.

| Part | Points | Basis |
|---|---|---|
| Price | 0–50 | Best price against the wishlist maximum price, otherwise against the AI market estimate in the same currency |
| Taste | 0–30 | `calculate_wishlist_taste_match`; neutral 15 when unknown |
| Cellar | 0–20 | Bottles of the same wine already owned; a region not yet in the cellar |

The best price is the cheapest of the visible offers in the wishlist currency
and the wine's own `offer_price`.

A wine is an **opportunity** when all three conditions hold:

- the price is at or under the reference;
- the taste does not clash;
- the total score is at least 60.

Reasons come back as codes, and the UI words them in Italian and English:

- `below_target`
- `above_target`
- `below_market`
- `above_market`
- `taste_match`
- `taste_conflict`
- `already_owned`
- `new_region`

## Offers section and curated offers

**Offerte**, a top-level view next to Wishlist and in the mobile menu, lists the
current shared offers of the user's market: curated and community offers, one
card per wine and format, cheapest offer first. Each card shows:

- the affinity to the user's taste, from `calculate_wishlist_taste_match` on the
  wine's catalog data;
- whether the wine is already in the wishlist or the cellar;
- an **Aggiungi alla wishlist** button. The best offer price becomes the
  wishlist maximum price, and the user can edit it.

The cards can be sorted by affinity, price or end date, filtered by type and
searched. Endpoint: `GET /api/v1/wine-offers/market`.

**Curated offers.** App admins publish them from *Impostazioni → Offerte*. They
can cover any wine, including wines in no cellar or wishlist:

1. Paste a merchant's newsletter or price list. **Leggi con AI** calls
   `POST /admin/wine-offers/extract`, which is app-funded and uses the prompt
   `admin.offer_list_extraction` v1. It returns one row per wine. Links are kept
   only if they appear in the text; impossible prices are dropped; rows without
   a name are dropped.
2. Review the rows; rows missing producer, vintage, price, currency or date are
   not published. Choose the market (CH by default) and publish with
   `POST /admin/wine-offers`. Offers with `source = curated` have no household
   and are labeled *Selezione Vinaris*. Publishing the same merchant's list
   again updates its current offers.
3. Each published wine gets a catalog identity, and a shared catalog entry that
   the publishing admin's review approves (`source = curated_offer`).
4. **Catalog enrichment** (`GET /admin/wine-offers/enrichment`) counts the wines
   on offer that lack grapes, country or a sensory profile.
   - *1. Completa uve e origine* runs the existing catalog completion batch,
     limited to these wines. It does web research with sources, within a budget.
   - *2. Calcola profili sensoriali* runs a sensory batch on their catalog
     identities, so that every user's affinity can be estimated.
5. **Moderation:** the admin list shows every active shared offer, curated or
   community, and can delete any of them.

**Newsletters by mail.** Merchant newsletters forwarded to `offerte@vinaris.app`
are read twice a day into drafts under *Posta offerte*, for the admin to review and
publish the same way. Only allowed merchants reach the AI. Setup and rules:
[OFFER_MAIL.md](OFFER_MAIL.md).

Market prices come from the offers themselves. No AI market estimate is made
for wines on offer.

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/wishlist/{item_id}/offers` | current offers, cheapest first |
| POST | `/api/v1/wishlist/{item_id}/offers` | the same household reporting the same merchant again updates its offer |
| POST | `/api/v1/wine-offers/{offer_id}/sold-out` | any viewer of the offer |
| DELETE | `/api/v1/wine-offers/{offer_id}` | reporting household only |
| GET | `/api/v1/wine-offers/market` | current offers of the viewer's market, with taste affinity |
| POST | `/api/v1/admin/wine-offers/extract` | app admin: read a merchant list for review |
| POST | `/api/v1/admin/wine-offers` | app admin: publish curated offers |
| GET / DELETE | `/api/v1/admin/wine-offers[/{id}]` | app admin: moderation |
| GET / POST | `/api/v1/admin/wine-offers/enrichment[/catalog\|/sensory]` | app admin: catalog enrichment |
| GET / POST / DELETE | `/api/v1/admin/wine-offers/inbox[/check\|/{id}/dismiss\|/senders]` | app admin: newsletters read from the mailbox, allowed merchants |

## Checks

```powershell
cd backend
.venv/Scripts/python.exe -m pytest tests/test_wine_offers.py
cd ../frontend
npx playwright test e2e/wishlist-offers.spec.ts e2e/market-offers.spec.ts
```
