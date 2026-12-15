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
from datetime import date, timedelta

from app.services.taste_profiles import (
    SENSORY_DIMENSIONS,
    RatedExperience,
    evaluate_taste_engines,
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


def database_users() -> list[list[RatedExperience]]:
    from sqlalchemy import select

    from app.db.session import SessionLocal
    from app.models import Membership
    from app.services.taste_profiles import rated_experiences

    with SessionLocal() as db:
        pairs = db.execute(select(Membership.household_id, Membership.user_id)).all()
        return [
            rated_experiences(db, household_id=household_id, user_id=user_id)
            for household_id, user_id in pairs
        ]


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
        report = summarise(database_users(), temporal=args.temporal, seed=args.seed)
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
