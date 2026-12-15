"""Compare the personal-affinity estimators on wines kept out of the training.

Read-only: it runs SELECTs, writes nothing, calls no AI, and prints aggregates only
(no names, ratings or ids). Promotion criteria: docs/TASTE_AFFINITY_ENGINE.md.

Run from backend:
    python -m scripts.evaluate_taste_engines                 # the configured database
    python -m scripts.evaluate_taste_engines --temporal      # earlier wines predict later ones
    python -m scripts.evaluate_taste_engines --synthetic     # software properties, no database
"""

import argparse
import json
import random
import uuid
from collections import Counter
from datetime import date, timedelta
from uuid import UUID

from app.services.taste_profiles import (
    SENSORY_DIMENSIONS,
    RatedExperience,
    evaluate_taste_engines,
    wine_experiences,
)

ESTIMATORS = {
    "v2": "v2_ranking_auc",
    "v4": "candidate_ranking_auc",
    "similar": "neighbour_ranking_auc",
}


def synthetic_user(rng: random.Random, *, taste: bool, wines: int = 24) -> list[RatedExperience]:
    """A made-up user: with taste, stars follow the distance from an ideal wine (which
    favours level-based estimators by construction); without, stars are unrelated to the
    wine, so any estimator that ranks them above chance is leaking the answer."""
    ideal = {key: rng.random() for key in SENSORY_DIMENSIONS}
    rated: list[RatedExperience] = []
    for index in range(wines):
        dimensions = {key: round(rng.random(), 2) for key in SENSORY_DIMENSIONS}
        gap = sum(abs(dimensions[key] - ideal[key]) for key in ideal) / len(ideal)
        stars = (
            max(1.0, min(6.0, round(6.5 - 12 * gap + rng.gauss(0, 0.7))))
            if taste
            else float(rng.choice([1, 2, 5, 6]))
        )
        identity = uuid.UUID(int=rng.getrandbits(128))
        # Three tastings of each wine: the repetition a leaky validation feeds on.
        for repeat in range(3):
            when = date(2024, 1, 1) + timedelta(days=index * 7 + repeat)
            rated.append(((stars, "", 1.0, 0.0, 0.7), dimensions, identity, when))
    return rated


def database_users() -> tuple[list[list[RatedExperience]], set[UUID]]:
    """Every member's rated wines, and which of those wines have a profile of their own."""
    from sqlalchemy import select

    from app.db.session import SessionLocal
    from app.models import Membership, WineSensoryProfile
    from app.services.taste_profiles import rated_experiences

    with SessionLocal() as db:
        pairs = db.execute(select(Membership.household_id, Membership.user_id)).all()
        users = [
            rated_experiences(db, household_id=household_id, user_id=user_id)
            for household_id, user_id in pairs
        ]
        identities = {item[2] for rated in users for item in rated}
        rows = db.execute(
            select(
                WineSensoryProfile.identity_id,
                WineSensoryProfile.source,
                WineSensoryProfile.validated,
                WineSensoryProfile.provenance,
            ).where(WineSensoryProfile.identity_id.in_(identities))
        ).all()
    # The same rule as "Will I like it?": AI, cited sources or an admin describe this wine.
    specific = {row[0] for row in rows if row[1] == "ai" or row[2] or row[3]}
    return users, specific


def rated_wines(users: list[list[RatedExperience]], specific: set[UUID] | None) -> dict:
    """What the estimators learn from: whose profile describes the wine, and the stars given.

    A wine counts once per user, with the average of its tastings and ratings.
    """
    wines = [wine for rated in users for wine in wine_experiences(rated)]
    stars = Counter(min(6, max(1, int(wine[0] + 0.5))) for wine in wines)
    report: dict[str, object] = {
        "wines": len(wines),
        "stars": {str(star): stars[star] for star in range(1, 7)},
        "liked_above_3": sum(wine[0] > 3 for wine in wines),
        "neutral_3": sum(wine[0] == 3 for wine in wines),
        "disliked_below_3": sum(wine[0] < 3 for wine in wines),
    }
    if specific is not None:
        report["own_profile"] = sum(wine[4] in specific for wine in wines)
        report["typical_profile"] = sum(wine[4] not in specific for wine in wines)
    return report


def summarise(users: list[list[RatedExperience]], *, temporal: bool, seed: int) -> dict:
    results = [evaluate_taste_engines(rated, temporal=temporal) for rated in users]
    ready = [result for result in results if result["status"] == "ready"]
    summary: dict[str, object] = {
        "method": "temporal" if temporal else "leave_one_wine_out",
        "users_with_rated_wines": sum(bool(rated) for rated in users),
        "users_with_enough_wines": len(ready),
        "tested_wines": sum(int(result["tested_experiences"]) for result in ready),
    }
    if not ready:
        return summary

    def mean(values: list[float]) -> float:
        return round(sum(values) / len(values), 4)

    # Every user counts once, however many wines they rated.
    for name, key in ESTIMATORS.items():
        summary[f"{name}_auc"] = mean([float(result[key]) for result in ready])
    summary["similar_star_error"] = mean([float(r["neighbour_star_error"]) for r in ready])
    summary["usual_rating_star_error"] = mean([float(r["usual_rating_star_error"]) for r in ready])
    rng = random.Random(seed)
    for name in ("v4", "similar"):
        differences = [
            float(result[ESTIMATORS[name]]) - float(result["v2_ranking_auc"]) for result in ready
        ]
        resampled = sorted(
            sum(rng.choices(differences, k=len(differences))) / len(differences)
            for _ in range(2000)
        )
        summary[f"{name}_minus_v2_auc"] = mean(differences)
        summary[f"{name}_minus_v2_auc_90_interval"] = [
            round(resampled[100], 4),
            round(resampled[1899], 4),
        ]
        summary[f"{name}_users_worse_by_0.05"] = round(
            sum(difference < -0.05 for difference in differences) / len(differences), 4
        )
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare the personal-affinity estimators.")
    parser.add_argument("--synthetic", action="store_true")
    parser.add_argument("--temporal", action="store_true")
    parser.add_argument("--users", type=int, default=40)
    parser.add_argument("--seed", type=int, default=7)
    args = parser.parse_args()
    if not args.synthetic:
        users, specific = database_users()
        report = {
            **summarise(users, temporal=args.temporal, seed=args.seed),
            "rated_wines": rated_wines(users, specific),
        }
    else:
        rng = random.Random(args.seed)
        report = {
            scenario: summarise(
                [synthetic_user(rng, taste=taste) for _ in range(args.users)],
                temporal=args.temporal,
                seed=args.seed,
            )
            for scenario, taste in (("ratings_follow_taste", True), ("ratings_unrelated", False))
        }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
