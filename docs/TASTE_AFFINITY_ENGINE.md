# Taste affinity engine

How Vinaris estimates whether a user will like a wine, how the estimate is
checked, and how to switch or roll back the estimator.

## Promotion criteria

Written before any comparison was run; an estimator replaces the active one only
when all of them hold on real data.

1. **Leak check.** On synthetic users whose ratings are unrelated to the wines'
   profiles, every estimator ranks at chance: mean ranking AUC within 0.50 ± 0.05.
2. **Enough evidence.** At least 5 users, each with at least 8 tested wines
   including 2 liked and 2 disliked. Fewer: no promotion, whatever the numbers.
3. **Ranking.** Macro-averaged over users (one user, one vote), the candidate's
   ranking AUC exceeds the active estimator's by at least 0.03, and the 90%
   bootstrap interval of the difference stays above −0.02.
4. **No user left behind.** The candidate is worse than the active estimator by
   more than 0.05 AUC for at most a quarter of the users.
5. **Error.** For an estimator that predicts stars, its mean absolute error is
   not above the one of "always the user's usual rating" on the same wines.
6. **Coverage.** The candidate predicts at least as many tested wines.
7. **Invariants.** The regression tests on isolation, original data, repeated
   rebuilds, zero ratings and leakage pass.

Synthetic data proves properties of the software (1 and 7). It does not prove
that predictions for real users improved: only 2 to 6 on real ratings do.

## How it works

Code: `backend/app/services/taste_profiles.py`. Nothing below calls an AI model;
the affinity is computed at read time from data that is never rewritten by a read.

1. **Signals** (per user, per household): cellar tastings (`wine_tasting_entries`),
   star ratings (`user_wine_ratings`, half weight), outside tastings
   (`external_wine_tastings`) and what the user states they look for
   (`user_taste_declarations`). Zero stars means "not rated". A tasting without an
   author belongs to nobody until a member claims it.
2. **Wine profile**: nine traits on a 0..1 scale per shared identity (name, producer,
   vintage) in `wine_sensory_profiles`, with source, confidence and validation. A wine
   without one falls back to the typical profile of its appellation, grapes, type and
   region (`infer_sensory_profile`), which is marked as not wine-specific.
3. **Taste profile** (`rebuild_user_taste_profile`, stored in `user_taste_profiles`,
   previous values kept in `user_taste_profile_revisions`): V2 is active, V4 is stored
   next to it in shadow. A rebuild that changes nothing adds no revision.
4. **Affinity**, one of two estimators:
   - *taste profile*: closeness of the wine to the preferred value of each trait
     (`_closeness`, one formula for cellar, wishlist and validation); stated levels
     outrank inferred ones everywhere; the user's own verdict on the wine weighs 75%.
   - *similar wines*: the stars the user would likely give, from their ratings of the
     most alike wines (`_similar_wines_match`). One wine is one opinion, however many
     times it was drunk. It starts from the stated taste, or else the usual rating,
     and says so when no rated wine is alike (`basis`, low confidence).
   - *track record* (wishlist, "Will I like it?", offers; on top of either estimator):
     the user's verdicts on any vintage of the same wine (same producer; names compared
     without the producer, appellation words and numbers, one may add a word:
     `same_wine_name`) and on other wines of the producer, with or without a sensory
     profile (`_track_record_match`). Two or more disappointing wines of the producer and
     no pleasing one cap the estimate at 3 stars. Each vintage or wine is one opinion; n
     opinions take n/(n+1) of the estimate for the same wine and n/(n+3) for the producer
     ("Cantina Rubio" and "Rubio" are one producer). Basis `same_wine` or `same_producer`,
     with `related_wines`. A verdict on this very vintage (`own_rating`) is left alone.
5. **Answer**: `score` 0..1 (hearts = score × 6, to the half heart), `confidence`
   (an evidence heuristic, not a probability), `basis`, and for star-based scores
   `expected_rating` and `similar_wines`. Traits in tune or in conflict are returned
   only when the taste profile produced the score.

Consumers: wine detail and cellar lists (`/taste-profile/wines/...`), wishlist and
"Will I like it?" (`calculate_wishlist_taste_match`), market offers and offer mail,
pairing and the assistant's taste context.

## Estimator switch

`TASTE_AFFINITY_ENGINE` (`backend/.env`, default `split`):

| Value | Cellar, wine detail | Wishlist, "Will I like it?", offers |
| --- | --- | --- |
| `split` | taste profile (V2) | similar wines |
| `similar` | similar wines | similar wines |
| `v2` | taste profile (V2) | taste profile (V2) |

It selects code at read time. No value writes, migrates or recomputes anything, so
activation and rollback are the same operation: change the value, restart the API.
Signals recorded while any value was active stay valid for every other value. There is
no schema change and no migration in this work. V4 stays in shadow.

## Evaluating

```bash
cd backend
python -m scripts.evaluate_taste_engines              # configured database, read-only
python -m scripts.evaluate_taste_engines --temporal   # earlier wines predict later ones
python -m scripts.evaluate_taste_engines --synthetic  # no database
```

It prints aggregates only. Every tasting and rating of a wine is held out together,
for every estimator, and all are scored on the same wines. Each user counts once.
The same comparison for one user is in Settings > taste profile > diagnostics.

## What was measured (2026-12-15)

No real ratings were available to this work, so criteria 2 to 6 are **not assessed**
and nothing is promoted. On synthetic users (40, seed 7):

| Users whose stars | Split | V2 | V4 | Similar wines |
| --- | --- | --- | --- | --- |
| follow an ideal wine | leave-one-wine-out | 0.65 | 0.83 | 0.75 |
| are unrelated to the wine | leave-one-wine-out | 0.48 | 0.47 | 0.41 |
| are unrelated to the wine | temporal | 0.50 | 0.51 | 0.49 |

- Before this work the per-user validation reported, on unrelated stars with three
  tastings per wine, 0.55 (V2), 0.59 (V4) and 0.35 (similar wines): V2 and V4 saw the
  other tastings of the held-out wine.
- Criterion 1 is met by V2 and V4 and by all three on the temporal split. Similar wines
  miss it under leave-one-out (0.41): leaving a wine out moves the average of the rest
  away from it, which pushes any average-like estimator below chance. It is a pessimistic
  bias, not a leak; read similar wines on the temporal split. The criterion was not
  changed after seeing this.
- The "follow an ideal wine" row favours level-based estimators by construction and says
  nothing about real users. Even there, similar wines were worse than V2 by more than
  0.05 for 32% of users (criterion 4 would fail) and barely beat the usual rating in
  stars (1.00 against 1.06).

## Known limits

- V2 preferences are an affinity index, not a level: a wine identical to ten six-star
  favourites scores about 3.5 hearts. This is why the unified `similar` engine exists,
  but there is no real-data evidence yet to make it the default.
- Similar wines answer for wishlist and "Will I like it?" since 4b7a767f without a
  real-data validation; `v2` restores the previous behaviour.
- The taste profile still counts each tasting of a wine separately (ten tastings of one
  wine weigh like ten wines). Changing it alters every stored profile and needs evidence.
- Confidence values are heuristics and were not calibrated against outcomes.

## Versions

- Taste profile: V2 active, V4 shadow (`TASTE_PROFILE_CALCULATION_VERSION`,
  `TASTE_PROFILE_SHADOW_VERSION`), unchanged here.
- Similar wines, first version (4b7a767f): one neighbour per tasting or rating.
- Similar wines, second version (this work): one neighbour per wine; the user's own
  wine is not its own neighbour and weighs 75%; stated taste is the starting point;
  `basis` names the evidence; taste-profile traits are no longer attached to it.
- Track record (2026-12-15): other vintages and the producer move the wishlist estimate,
  because a different vintage is a different identity and was judged only by its traits.
  Not part of the validation script yet.
- Validation: `leave_one_experience_out` until this work, `leave_one_wine_out` since.
