"""Invariants of the personal-affinity engine: coherence, evidence, isolation, data safety."""

import math
import random
import uuid
from datetime import date

import pytest
from sqlalchemy import select

from app.api.routes import ai as ai_routes
from app.models import (
    ExternalWineTasting,
    Household,
    User,
    UserTasteDeclaration,
    UserTasteProfile,
    UserTasteProfileRevision,
    UserWineRating,
    WineSensoryProfile,
    WineTastingEntry,
)
from app.services import taste_profiles as engine
from scripts.evaluate_taste_engines import rated_wines, summarise, synthetic_user
from tests.test_taste_profiles import (  # noqa: F401  (setup_function resets the database)
    CRISP,
    RICH,
    Session,
    _candidate,
    _rated_cellar,
    _rated_wine,
    add_tasting,
    make_wine,
    setup_function,
)

STATED = {"body": 5, "acidity": 2, "tannin": 5, "sweetness": 1, "wood": 4}


def _home(db, email: str = "engine@example.test"):
    household = Household(name="Home")
    user = User(email=email, display_name="U", password_hash="x")
    db.add_all([household, user])
    db.flush()
    return household, user


def test_cellar_and_wishlist_honour_stated_taste_alike() -> None:
    db = Session()
    household, user = _home(db)
    engine.save_taste_declaration(db, user_id=user.id, answers=STATED)
    wine = make_wine(db, household, name="Stated")
    item = _candidate(db, household, user, "Stated twin", RICH)
    db.add(
        WineSensoryProfile(
            identity_id=wine.shared_identity_id,
            dimensions=RICH,
            confidence=0.65,
            source="ai",
            generation_status="available",
        )
    )
    db.commit()

    cellar = engine.calculate_taste_match(db, user.id, wine)
    wishlist = engine.calculate_wishlist_taste_match(db, user.id, item)

    # Nothing rated yet: what the user stated is the whole evidence, on every screen.
    assert cellar["score"] is not None
    assert (cellar["score"], cellar["confidence"]) == (wishlist["score"], wishlist["confidence"])
    assert cellar["basis"] == wishlist["basis"] == "taste_profile"


@pytest.mark.parametrize("mode", ["split", "similar", "v2"])
def test_engine_switch_changes_the_estimator_and_never_the_data(monkeypatch, mode) -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=6, rich_rating=2)
    wine = make_wine(db, household, name="Unrated crisp", wine_type="White")
    db.add(
        WineSensoryProfile(
            identity_id=wine.shared_identity_id,
            dimensions=CRISP,
            confidence=0.65,
            source="ai",
            validated=True,
            generation_status="available",
        )
    )
    item = _candidate(db, household, user, "Wished crisp", CRISP)
    db.commit()

    def snapshot() -> list:
        rows = []
        for model in (
            WineTastingEntry,
            UserWineRating,
            ExternalWineTasting,
            UserTasteDeclaration,
            WineSensoryProfile,
            UserTasteProfile,
            UserTasteProfileRevision,
        ):
            for row in db.scalars(select(model).order_by(model.id)):
                rows.append(
                    (
                        model.__name__,
                        {c.name: getattr(row, c.name) for c in model.__table__.columns},
                    )
                )
        return rows

    before = snapshot()

    def no_ai(*_args, **_kwargs):
        raise AssertionError("an affinity read must never call the AI")

    monkeypatch.setattr(ai_routes, "create_ai_response", no_ai)
    monkeypatch.setattr(engine.settings, "taste_affinity_engine", mode)

    cellar = engine.calculate_taste_match(db, user.id, wine)
    batch = engine.calculate_taste_matches(db, user.id, [wine])[wine.id]
    wishlist = engine.calculate_wishlist_taste_match(db, user.id, item)
    engine.validate_taste_profile_algorithms(db, household_id=household.id, user_id=user.id)
    db.commit()

    assert cellar == batch
    assert cellar["basis"] == ("similar_wines" if mode == "similar" else "taste_profile")
    assert wishlist["basis"] == ("taste_profile" if mode == "v2" else "similar_wines")
    if mode == "similar":
        # One wine, one answer: the cellar and the wishlist agree.
        assert cellar["score"] == wishlist["score"]
        assert cellar["expected_rating"] > 4.5 and cellar["similar_wines"] == 3
        # The traits of the taste profile did not produce this score: they are not shown.
        assert cellar["matching_traits"] == cellar["conflicting_traits"] == []
    assert snapshot() == before


def test_rebuilding_twice_adds_no_revision_and_keeps_every_signal() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=6, rich_rating=2)
    db.commit()
    tastings = db.scalars(select(WineTastingEntry.rating).order_by(WineTastingEntry.id)).all()
    revisions = len(db.scalars(select(UserTasteProfileRevision)).all())

    for _ in range(2):
        engine.rebuild_user_taste_profile(db, household_id=household.id, user_id=user.id)
        db.commit()

    assert len(db.scalars(select(UserTasteProfileRevision)).all()) == revisions
    assert (
        db.scalars(select(WineTastingEntry.rating).order_by(WineTastingEntry.id)).all() == tastings
    )


def test_a_wine_drunk_many_times_counts_as_one_wine() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=6, rich_rating=6)
    once = _candidate(db, household, user, "Near the odd one", {**RICH, "acidity": 0.9})
    odd = make_wine(db, household, name="Odd one")
    db.add(
        WineSensoryProfile(
            identity_id=odd.shared_identity_id,
            dimensions={**RICH, "acidity": 0.9},
            confidence=0.7,
            generation_status="available",
        )
    )
    add_tasting(db, user, household, odd, 1)
    db.commit()
    single = engine.calculate_wishlist_taste_match(db, user.id, once)

    for _ in range(9):
        add_tasting(db, user, household, odd, 1)
    db.add(UserWineRating(user_id=user.id, household_id=household.id, wine_id=odd.id, rating=1))
    db.commit()
    repeated = engine.calculate_wishlist_taste_match(db, user.id, once)

    # Ten tastings and a star rating of one wine are one opinion, not eleven wines.
    assert repeated["score"] == single["score"]
    assert repeated["confidence"] == single["confidence"]
    assert len(engine.rated_experiences(db, household_id=household.id, user_id=user.id)) == 17
    assert (
        len(
            engine.wine_experiences(
                engine.rated_experiences(db, household_id=household.id, user_id=user.id)
            )
        )
        == 7
    )


def test_own_verdict_outweighs_similar_wines_and_is_not_its_own_neighbour() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=6, rich_rating=6)
    disliked = make_wine(db, household, name="Disliked crisp", wine_type="White")
    db.add(
        WineSensoryProfile(
            identity_id=disliked.shared_identity_id,
            dimensions=CRISP,
            confidence=0.7,
            generation_status="available",
        )
    )
    add_tasting(db, user, household, disliked, 1)
    twin = _candidate(db, household, user, "Disliked crisp", CRISP)
    twin.producer, twin.vintage = disliked.producer, disliked.vintage
    db.commit()

    match = engine.calculate_wishlist_taste_match(db, user.id, twin)

    # 75% their own one star, 25% the six stars of the wines like it.
    assert match["basis"] == "own_rating"
    assert match["expected_rating"] == pytest.approx(0.75 * 1 + 0.25 * 6, abs=0.4)


def test_no_alike_wine_means_a_cautious_guess_not_a_confident_one() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=6, rich_rating=6)
    alien = _candidate(
        db,
        household,
        user,
        "Nothing like it",
        {"body": 0.1, "acidity": 0.1, "tannin": 0.1, "sweetness": 0.95, "fruit": 0.1, "wood": 0.1},
    )

    match = engine.calculate_wishlist_taste_match(db, user.id, alien)

    assert match["basis"] == "usual_rating" and match["similar_wines"] == 0
    assert match["confidence"] < 0.15  # Consumers treat this as "unknown".


def test_stated_taste_is_the_starting_point_once_wines_are_rated() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=4, rich_rating=4)
    far = {
        "body": 0.95,
        "acidity": 0.05,
        "tannin": 0.95,
        "sweetness": 0.5,
        "fruit": 0.1,
        "wood": 0.6,
    }
    item = _candidate(db, household, user, "Stated match", far)
    without = engine.calculate_wishlist_taste_match(db, user.id, item)

    engine.save_taste_declaration(db, user_id=user.id, answers=STATED)
    db.commit()
    stated = engine.calculate_wishlist_taste_match(db, user.id, item)

    assert without["basis"] == "usual_rating"
    assert stated["basis"] == "stated_taste"
    assert stated["score"] > without["score"] and stated["confidence"] > without["confidence"]


def test_values_that_are_not_numbers_are_not_verdicts() -> None:
    assert engine.rating_weight(math.nan) == 0
    assert engine.rating_weight(math.inf) == 0
    assert engine.tasting_preference_weight(math.nan, "") == 0
    assert engine.validated_dimensions({"body": math.nan, "acidity": "high", "fruit": 0.5}) == {
        "fruit": 0.5
    }


def test_signals_never_cross_users_or_households() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=6, rich_rating=2)
    other_household, stranger = _home(db, "stranger@example.test")
    housemate = User(email="housemate@example.test", display_name="M", password_hash="x")
    db.add(housemate)
    db.flush()
    _rated_wine(db, housemate, household, "Housemate wine", CRISP, 1)
    _rated_wine(db, stranger, other_household, "Stranger wine", CRISP, 1)
    db.commit()

    def identities(household_id, user_id) -> set[uuid.UUID]:
        rated = engine.rated_experiences(db, household_id=household_id, user_id=user_id)
        return {identity for _, _, identity, _ in rated}

    mine = identities(household.id, user.id)
    assert len(mine) == 6
    assert len(identities(household.id, housemate.id)) == 1
    assert identities(other_household.id, user.id) == set()
    assert not mine & identities(household.id, housemate.id)
    item = _candidate(db, household, user, "Wished crisp", CRISP)
    # The housemate's and the stranger's one star on crisp wines leave this user's six.
    assert engine.calculate_wishlist_taste_match(db, user.id, item)["expected_rating"] > 4.5


def test_validation_cannot_learn_a_wine_from_its_other_tastings() -> None:
    users = [synthetic_user(random.Random(seed), taste=False) for seed in range(30)]

    report = summarise(users, temporal=False, seed=1)

    # Stars unrelated to the wine: an estimator above chance would be reading the answer
    # from the two other tastings of the held-out wine.
    for name in ("v2", "v4", "similar"):
        assert report[f"{name}_auc"] < 0.55


def test_validation_holds_out_whole_wines_for_every_estimator() -> None:
    identity_a, identity_b = uuid.uuid4(), uuid.uuid4()
    day = date(2026, 1, 1)
    rated = [
        ((6.0, "", 1.0, 0.0, 0.7), dict(CRISP), identity_a, day),
        ((6.0, "", 1.0, 0.0, 0.7), dict(CRISP), identity_a, day),
        ((1.0, "", 1.0, 0.0, 0.7), dict(RICH), identity_b, day),
    ]

    result = engine.evaluate_taste_engines(rated)

    # Two wines, not three experiences: each is tested once.
    assert result["method"] == "leave_one_wine_out" and result["tested_experiences"] <= 2
    assert result["status"] == "insufficient" and result["winner"] == "insufficient"


def test_evaluation_counts_each_wine_once_with_its_profile_kind() -> None:
    own, typical = uuid.uuid4(), uuid.uuid4()
    day = date(2026, 1, 1)
    rated = [
        ((6.0, "", 1.0, 0.0, 0.7), dict(CRISP), own, day),
        ((5.0, "", 1.0, 0.0, 0.7), dict(CRISP), own, day),
        ((2.0, "", 1.0, 0.0, 0.7), dict(RICH), typical, day),
    ]

    report = rated_wines([rated], {own})

    assert report["wines"] == 2
    assert report["stars"] == {"1": 0, "2": 1, "3": 0, "4": 0, "5": 0, "6": 1}
    assert (report["liked_above_3"], report["neutral_3"], report["disliked_below_3"]) == (1, 0, 1)
    assert (report["own_profile"], report["typical_profile"]) == (1, 1)


def _label(db, household, *, name: str, producer: str, vintage: str):
    wine = make_wine(db, household, name=name)
    wine.producer, wine.vintage = producer, vintage
    db.flush()
    return wine


def test_bad_vintages_of_the_same_wine_pull_a_new_vintage_down() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=4, rich_rating=4)
    for vintage in ("2018", "2019"):
        # No sensory profile: the track record must not depend on one.
        wine = _label(
            db, household, name="Merlot Riserva", producer="Cantina Rubio", vintage=vintage
        )
        db.add(
            WineTastingEntry(
                wine_id=wine.id,
                household_id=household.id,
                created_by_user_id=user.id,
                consumed_at=date(2026, 1, 1),
                rating=2,
                enjoyment="negative",
            )
        )
    item = _candidate(db, household, user, "Merlot Riserva", RICH)
    before = engine.calculate_wishlist_taste_match(db, user.id, item)
    item.producer = "Rubio"
    item.vintage = "2021"
    db.commit()

    match = engine.calculate_wishlist_taste_match(db, user.id, item)

    assert before["basis"] != "same_wine"
    assert match["basis"] == "same_wine" and match["related_wines"] == 2
    # Two vintages out of two went badly: two thirds of the estimate is their 1.5 stars.
    assert match["expected_rating"] < 3
    assert match["score"] * 6 <= 3


def test_other_wines_of_the_producer_count_less_than_other_vintages() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=5, rich_rating=5)
    other = _label(db, household, name="Bianco", producer="Rubio", vintage="2020")
    add_tasting(db, user, household, other, 1)
    item = _candidate(db, household, user, "Rosso", RICH)
    item.producer = "Rubio"
    db.commit()
    producer = engine.calculate_wishlist_taste_match(db, user.id, item)

    sibling = _label(db, household, name="Rosso", producer="Rubio", vintage="2019")
    add_tasting(db, user, household, sibling, 1)
    db.commit()
    vintage = engine.calculate_wishlist_taste_match(db, user.id, item)

    assert producer["basis"] == "same_producer" and producer["related_wines"] == 1
    assert vintage["basis"] == "same_wine"
    assert vintage["score"] < producer["score"]


def test_a_good_track_record_raises_and_the_own_vintage_still_decides() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=3, rich_rating=3)
    for vintage in ("2017", "2018", "2019"):
        add_tasting(
            db,
            user,
            household,
            _label(db, household, name="Rosso", producer="Rubio", vintage=vintage),
            6,
        )
    item = _candidate(db, household, user, "Rosso", RICH)
    item.producer = "Rubio"
    db.commit()

    match = engine.calculate_wishlist_taste_match(db, user.id, item)

    assert match["basis"] == "same_wine" and match["expected_rating"] > 5


def test_track_record_never_crosses_users() -> None:
    db = Session()
    household, user = _home(db)
    other = User(email="other@example.test", display_name="O", password_hash="x")
    db.add(other)
    db.flush()
    _rated_cellar(db, user, household, crisp_rating=4, rich_rating=4)
    add_tasting(
        db,
        other,
        household,
        _label(db, household, name="Rosso", producer="Rubio", vintage="2019"),
        1,
    )
    item = _candidate(db, household, user, "Rosso", RICH)
    item.producer = "Rubio"
    db.commit()

    match = engine.calculate_wishlist_taste_match(db, user.id, item)

    assert match["basis"] not in {"same_wine", "same_producer"}


def _disliked(db, household, user, *, name: str, producer: str, vintage: str) -> None:
    wine = _label(db, household, name=name, producer=producer, vintage=vintage)
    db.add(
        WineTastingEntry(
            wine_id=wine.id,
            household_id=household.id,
            created_by_user_id=user.id,
            consumed_at=date(2026, 1, 1),
            rating=2,
            enjoyment="negative",
        )
    )


@pytest.mark.parametrize(
    ("saved", "scanned"),
    [
        ("Merlot Riserva", "Merlot del Ticino Riserva DOC"),
        ("Rubio Merlot Riserva Ticino", "Merlot Riserva Selezione"),
        ("Merlot Riserva 2018", "Merlot Riserva"),
    ],
)
def test_the_same_wine_is_recognised_however_the_label_writes_it(saved, scanned) -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=4, rich_rating=4)
    _disliked(db, household, user, name=saved, producer="Cantina Rubio", vintage="2018")
    _disliked(db, household, user, name="Merlot Riserva", producer="Rubio", vintage="2019")
    item = _candidate(db, household, user, scanned, RICH)
    item.producer, item.vintage = "Rubio SA", "2021"
    db.commit()

    match = engine.calculate_wishlist_taste_match(db, user.id, item)

    assert match["basis"] == "same_wine" and match["related_wines"] == 2


def test_a_tasted_vintage_without_a_profile_still_counts() -> None:
    db = Session()
    household, user = _home(db)
    _rated_cellar(db, user, household, crisp_rating=4, rich_rating=4)
    _disliked(db, household, user, name="Merlot Riserva", producer="Rubio", vintage="2018")
    _disliked(db, household, user, name="Merlot Riserva", producer="Rubio", vintage="2021")
    item = _candidate(db, household, user, "Merlot Riserva", RICH)
    item.producer, item.vintage = "Rubio", "2021"
    db.commit()

    match = engine.calculate_wishlist_taste_match(db, user.id, item)

    assert match["basis"] == "same_wine" and match["related_wines"] == 2


def test_two_disappointing_wines_of_a_producer_cap_the_estimate_at_three_stars() -> None:
    db = Session()
    household, user = _home(db)
    # Everything else the user drank delighted them: the traits alone would say six stars.
    _rated_cellar(db, user, household, crisp_rating=6, rich_rating=6)
    _disliked(db, household, user, name="Bianco", producer="Rubio", vintage="2019")
    _disliked(db, household, user, name="Rosato", producer="Rubio", vintage="2020")
    item = _candidate(db, household, user, "Rosso", RICH)
    item.producer = "Rubio"
    db.commit()

    match = engine.calculate_wishlist_taste_match(db, user.id, item)

    assert match["basis"] == "same_producer"
    assert match["expected_rating"] <= 3 and match["score"] * 6 <= 3
