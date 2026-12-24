from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID

import pytest
from sqlalchemy import event, func, select
from test_catalog_sync import api as api  # noqa: F401
from test_sensory_agent import setup as setup  # noqa: F401

from app.core.wine_names import split_vintage
from app.models import (
    ExternalWineTasting,
    Household,
    LabelAgingProfile,
    SharedWineFact,
    SharedWineIdentity,
    SharedWineOffer,
    Wine,
    WineCatalogAlias,
    WineCatalogDistinctPair,
    WineCatalogEntry,
    WinePhotoLibraryEntry,
    WineRecognitionLog,
    WineSensoryProfile,
    WineTastingEntry,
    WishlistItem,
    WishlistList,
)
from app.services.catalog_duplicates import merge_entries
from app.services.catalog_sync import (
    follow_merge,
    follow_merge_data,
    matching_catalog_entries,
    merged_name,
    propose_wine_catalog_entry,
)
from app.services.shared_wine_data import resolve_shared_identity

DUPLICATES = "/wines/catalog/duplicates"


def add_entry(db, producer, name="Vino 1", *, active=True, **fields):
    entry = WineCatalogEntry(name=name, producer=producer, is_active=active, **fields)
    db.add(entry)
    db.flush()
    db.add(
        WineCatalogAlias(
            catalog_entry_id=entry.id,
            alias=f"{producer} {name}",
            normalized_alias=f"{producer} {name}".lower(),
            source="user_saved",
        )
    )
    db.commit()
    return entry


def add_wine(db, household, producer, name="Vino 1", vintage="2020", **fields):
    wine = Wine(household_id=household.id, name=name, producer=producer, vintage=vintage, **fields)
    db.add(wine)
    db.flush()
    resolve_shared_identity(db, wine, create=True)
    db.commit()
    return wine


def found(client):
    return {
        frozenset(f"{entry['producer']}|{entry['name']}" for entry in pair["entries"])
        for pair in client.get(DUPLICATES).json()["pairs"]
    }


def merge(client, keep, duplicate):
    return client.post(f"/wines/catalog/{keep.id}/merge", json={"duplicate_id": str(duplicate.id)})


def test_summary_counts_the_whole_catalog(api):
    client, db, *_ = api
    add_entry(db, "Cadenazzi")
    add_entry(db, "Cadenazzi", "Vino 2")
    add_entry(db, "Cadenazzi", "Vino 3", active=False)
    summary = client.get("/wines/catalog/summary").json()
    assert summary == {"total": 3, "approved": 2, "pending": 1}


@pytest.mark.parametrize(
    ("left", "right", "expected"),
    [
        (("Cadenazzi", "Vino 1"), ("Azienda Cadenazzi", "Vino 1"), True),
        (("Cantina Cadenazzi", "Vino 1"), ("Azienda Agricola Cadenazzi", "Vino-1"), True),
        (("Antinori", "Tignanello"), ("Marchesi Antinori", "Antinori Tignanello"), True),
        (("Bibi Graetz", "Testamatta"), ("Bibi Graetz", "Testamata"), True),
        (("Cadenazzi", "Vino 1"), ("Cadenazzi", "Vino 2"), False),
        (("Penfolds", "Bin 28 Kalimna Shiraz"), ("Penfolds", "Bin 128 Kalimna Shiraz"), False),
        (("Giacomo Conterno", "Barolo"), ("Aldo Conterno", "Barolo"), False),
        (("", "Barolo"), ("Aldo Conterno", "Barolo"), False),
        (("Petrus", "Petrus"), ("Petrus", "Château Petrus"), True),
        (("Château Latour", "Château Latour"), ("Latour", "Latour"), True),
        (("Latour", "Château Latour"), ("Latour Martillac", "Château Latour Martillac"), False),
        (("Azienda Agricola Fratelli Cadenazzi", "Vino 1"), ("F.lli Cadenazzi", "Vino 1"), True),
        (("Fanagoria", "Саперави Reserve"), ("Fanagoria", "Мерло Reserve"), False),
        (("Gialdi Vini", "Sassi Grossi"), ("Gialdi", "Sassi Grossi 2020"), True),
        (("Gialdi", "Sassi Grossi 2019"), ("Gialdi", "Sassi Grossi 2020"), True),
        (("Cantina Rossi", "Cuvée 1955"), ("Cantina Rossi", "Cuvée"), False),
        (("Фанагория", "Саперави"), ("Tenuta Фанагория", "Саперави"), True),
    ],
)
def test_pairs_are_the_same_wine_written_differently(api, left, right, expected):
    client, db, *_ = api
    add_entry(db, *left)
    add_entry(db, *right)
    assert bool(found(client)) is expected


def test_white_and_red_of_one_name_are_two_wines_and_pairs_never_chain(api):
    client, db, *_ = api
    add_entry(db, "Cadenazzi", "Merlot", type="Red")
    add_entry(db, "Azienda Cadenazzi", "Merlot", type="White")
    for producer in ("Giacomo Conterno", "Aldo Conterno", "Conterno"):
        add_entry(db, producer, "Barolo")
    assert found(client) == {
        frozenset({"Conterno|Barolo", "Giacomo Conterno|Barolo"}),
        frozenset({"Conterno|Barolo", "Aldo Conterno|Barolo"}),
    }


def test_duplicates_count_cellar_wines_without_reading_private_data(api):
    client, db, context, _ = api
    add_entry(db, "Cadenazzi", active=False)
    add_entry(db, "Azienda Cadenazzi")
    add_wine(db, context.household, "Azienda Cadenazzi", notes="PRIVATE", price=77)
    add_wine(db, context.household, "azienda  cadenazzi", vintage="2021")
    statements = []

    def capture(_connection, _cursor, statement, _parameters, _context, _many):
        statements.append(statement.lower())

    event.listen(db.get_bind(), "before_cursor_execute", capture)
    response = client.get(DUPLICATES)
    event.remove(db.get_bind(), "before_cursor_execute", capture)
    assert "PRIVATE" not in response.text
    assert not any(
        "wines.notes" in sql or "household_id" in sql for sql in statements if "from wines" in sql
    )
    [pair] = response.json()["pairs"]
    # The approved entry the cellars use is the one proposed to keep.
    assert [(entry["producer"], entry["wines"]) for entry in pair["entries"]] == [
        ("Azienda Cadenazzi", 2),
        ("Cadenazzi", 0),
    ]
    assert pair["same_name"] is True


@pytest.mark.parametrize("autoflush", [True, False])
def test_merge_moves_cellars_history_and_shared_data_of_every_household(api, autoflush):
    client, db, context, _ = api
    db.autoflush = autoflush  # the application's sessions do not autoflush
    now = datetime.now(UTC)
    keep = add_entry(db, "Cadenazzi", active=False, region="Ticino")
    duplicate = add_entry(
        db, "Azienda Cadenazzi", region="Altro", country="Svizzera", description="Un merlot."
    )
    other = Household(name="Other cellar")
    db.add(other)
    db.commit()
    kept_2020 = add_wine(db, context.household, "Cadenazzi")
    old_2020 = add_wine(db, other, "Azienda Cadenazzi", quantity=6, notes="Mine")
    old_2021 = add_wine(db, context.household, "azienda cadenazzi", vintage="2021")
    unrelated = add_wine(db, other, "Azienda Cadenazzi", "Vino 2")
    kept_identity, old_identity = kept_2020.shared_identity_id, old_2020.shared_identity_id
    identity_2021 = old_2021.shared_identity_id
    wishlist = WishlistList(household_id=other.id)
    db.add(wishlist)
    db.flush()
    item = WishlistItem(
        household_id=other.id,
        wishlist_list_id=wishlist.id,
        name="Vino 1",
        producer="Azienda Cadenazzi",
    )
    history = WineTastingEntry(
        wine_id=old_2020.id, household_id=other.id, consumed_at=date.today(), note="Good"
    )
    outside = ExternalWineTasting(
        household_id=other.id,
        created_by_user_id=context.user.id,
        name="Vino 1",
        producer="Azienda Cadenazzi",
        vintage="2020",
        shared_identity_id=old_identity,
        consumed_at=date.today(),
    )
    photo = WinePhotoLibraryEntry(
        name="Vino 1",
        producer="Azienda Cadenazzi",
        normalized_name="vino 1",
        normalized_producer="azienda cadenazzi",
        photo_version="v1",
    )
    log = WineRecognitionLog(household_id=other.id, matched_catalog_entry_id=duplicate.id)
    offer = SharedWineOffer(
        identity_id=old_identity,
        price=Decimal("20"),
        currency="CHF",
        merchant_name="Shop",
        valid_until=date.today(),
    )
    db.add_all([item, history, outside, photo, log, offer])
    for identity_id, note, age in ((kept_identity, "old", 9), (old_identity, "new", 1)):
        db.add(
            SharedWineFact(
                identity_id=identity_id,
                feature="notes",
                locale="it",
                payload={"ai_notes": note},
                verified_at=now - timedelta(days=age),
            )
        )
    db.add(SharedWineFact(identity_id=old_identity, feature="scores", payload={"scores": [1]}))
    db.add(WineSensoryProfile(identity_id=kept_identity, generation_status="pending"))
    db.add(WineSensoryProfile(identity_id=old_identity, dimensions={"body": 0.7}))
    for household, producer, years, age in (
        (other, "cadenazzi", 5, 9),
        (other, "azienda cadenazzi", 8, 1),
        (context.household, "azienda cadenazzi", 6, 1),
    ):
        db.add(
            LabelAgingProfile(
                household_id=household.id,
                producer_key=producer,
                name_key="vino 1",
                peak_years=years,
                end_years=years,
                updated_at=now - timedelta(days=age),
            )
        )
    db.commit()

    response = merge(client, keep, duplicate)
    assert response.status_code == 200, response.text
    result = response.json()
    assert (result["wines"], result["wishlist"], result["tastings"]) == (2, 1, 1)
    # The kept entry stays as written, gains what it lacked and the approval.
    entry = result["entry"]
    assert (entry["producer"], entry["region"], entry["country"]) == (
        "Cadenazzi",
        "Ticino",
        "Svizzera",
    )
    assert entry["is_active"] is True
    db.expire_all()
    [stored] = db.scalars(select(WineCatalogEntry))
    assert stored.id == keep.id and stored.description == "Un merlot."

    for row in (old_2020, old_2021, item, outside, photo):
        assert (row.name, row.producer) == ("Vino 1", "Cadenazzi")
    assert photo.normalized_producer == "cadenazzi"
    assert unrelated.producer == "Azienda Cadenazzi" and unrelated.shared_identity_id
    # Stock, notes and tastings stay on the household's own wine.
    assert (old_2020.quantity, old_2020.notes, old_2020.household_id) == (6, "Mine", other.id)
    assert history.wine_id == old_2020.id
    assert log.matched_catalog_entry_id == keep.id

    assert old_2020.shared_identity_id == outside.shared_identity_id == kept_identity
    assert offer.identity_id == kept_identity
    assert db.get(SharedWineIdentity, old_identity) is None
    # A vintage only the duplicate had is the same identity under its new name.
    assert old_2021.shared_identity_id == identity_2021
    assert resolve_shared_identity(db, old_2021, create=False).id == identity_2021
    facts = {fact.feature: fact for fact in db.scalars(select(SharedWineFact))}
    assert len(facts) == db.scalar(select(func.count()).select_from(SharedWineFact)) == 2
    assert facts["notes"].payload == {"ai_notes": "new"}
    assert {fact.identity_id for fact in facts.values()} == {kept_identity}
    [profile] = db.scalars(select(WineSensoryProfile))
    assert profile.identity_id == kept_identity and profile.dimensions == {"body": 0.7}
    rules = {rule.household_id: rule for rule in db.scalars(select(LabelAgingProfile))}
    assert {rule.producer_key for rule in rules.values()} == {"cadenazzi"}
    assert (rules[other.id].peak_years, rules[context.household.id].peak_years) == (8, 6)
    assert found(client) == set()


def test_a_merged_spelling_is_not_filed_again(api):
    client, db, context, _ = api
    keep = add_entry(db, "Cadenazzi", region="Ticino")
    middle = add_entry(db, "Azienda Cadenazzi")
    first = add_entry(db, "Cantina Cadenazzi")
    assert merge(client, middle, first).status_code == 200
    assert merge(client, keep, middle).status_code == 200
    for producer in ("Azienda Cadenazzi", "Cantina Cadenazzi"):
        wine = Wine(
            household_id=context.household.id, name="Vino 1", producer=producer, region="Ticino"
        )
        db.add(wine)
        db.flush()
        assert propose_wine_catalog_entry(db, wine).id == keep.id
        # Only that wine: the producer's other wines are still new.
        assert matching_catalog_entries(db, "Vino 2", producer, approved_only=False) == []
    assert db.scalar(select(func.count()).select_from(WineCatalogEntry)) == 1


def test_merge_of_two_spellings_with_the_same_normalized_name(api):
    client, db, context, _ = api
    keep = add_entry(db, "Cadenazzi", "Vino 1")
    duplicate = add_entry(db, "Cadenazzi", "Cadenazzi Vino-1")
    kept = add_wine(db, context.household, "Cadenazzi")
    moved = add_wine(db, context.household, "Cadenazzi", "Cadenazzi Vino-1")
    assert merge(client, keep, duplicate).json()["wines"] == 1
    db.expire_all()
    assert moved.name == "Vino 1" and moved.shared_identity_id == kept.shared_identity_id
    identities = select(SharedWineIdentity).where(
        SharedWineIdentity.normalized_producer == "cadenazzi"
    )
    assert len(db.scalars(identities).all()) == 1


def test_merge_is_refused_when_it_cannot_be_safe(api):
    client, db, context, _ = api
    keep = add_entry(db, "Cadenazzi")
    nameless = add_entry(db, "")
    bare = add_wine(db, context.household, "")
    assert merge(client, keep, nameless).status_code == 409
    assert merge(client, nameless, keep).status_code == 409
    assert merge(client, keep, keep).status_code == 404
    assert bare.producer == ""
    context.user.is_app_admin = False
    db.commit()
    assert merge(client, keep, nameless).status_code == 403
    assert client.get(DUPLICATES).status_code == 403
    assert client.get("/wines/catalog/summary").status_code == 403


def test_a_pair_marked_as_two_wines_is_not_proposed_until_undone(api):
    client, db, context, _ = api
    one, other = add_entry(db, "Cadenazzi"), add_entry(db, "Azienda Cadenazzi")
    # Either order is the same pair, and repeating the choice is harmless.
    for left, right in ((one, other), (other, one)):
        assert client.put(f"/wines/catalog/{left.id}/distinct/{right.id}").status_code == 204
        assert client.get(DUPLICATES).json() == {"total": 0, "pairs": []}
    for _ in range(2):
        assert client.delete(f"/wines/catalog/{other.id}/distinct/{one.id}").status_code == 204
        assert client.get(DUPLICATES).json()["total"] == 1
    assert client.put(f"/wines/catalog/{one.id}/distinct/{one.id}").status_code == 404
    assert client.put(f"/wines/catalog/{one.id}/distinct/{context.user.id}").status_code == 404
    context.user.is_app_admin = False
    db.commit()
    assert client.put(f"/wines/catalog/{one.id}/distinct/{other.id}").status_code == 403
    assert client.delete(f"/wines/catalog/{one.id}/distinct/{other.id}").status_code == 403


def test_the_kept_entry_inherits_the_pairs_marked_as_two_wines(api):
    client, db, *_ = api
    keep = add_entry(db, "Cadenazzi")
    duplicate = add_entry(db, "Azienda Cadenazzi")
    other = add_entry(db, "Marco Cadenazzi")
    for entry in (keep, other):
        assert client.put(f"/wines/catalog/{duplicate.id}/distinct/{entry.id}").status_code == 204
    assert client.get(DUPLICATES).json()["total"] == 1
    assert merge(client, keep, duplicate).status_code == 200
    assert client.get(DUPLICATES).json()["total"] == 0
    pairs = db.execute(
        select(WineCatalogDistinctPair.first_id, WineCatalogDistinctPair.second_id)
    ).tuples()
    assert [set(pair) for pair in pairs] == [{keep.id, other.id}]


@pytest.mark.parametrize(
    ("name", "vintage", "expected"),
    [
        ("Sassi Grossi 2020", "", ("Sassi Grossi", "2020")),
        ("Sassi Grossi (2020)", "2020", ("Sassi Grossi", "2020")),
        ("Sassi Grossi, 2020", "", ("Sassi Grossi", "2020")),
        ("Riserva 1955", "2020", ("Riserva 1955", "2020")),
        ("Cuvée 1955", "", ("Cuvée 1955", "")),
        ("Cuvée 1880", "", ("Cuvée 1880", "")),
        ("Bin 2099", "", ("Bin 2099", "")),
        ("Bin 28", "", ("Bin 28", "")),
        ("2020", "", ("2020", "")),
    ],
)
def test_only_a_plausible_vintage_leaves_the_name(name, vintage, expected):
    assert split_vintage(name, vintage) == expected


def test_the_vintage_in_a_name_is_kept_when_its_entry_is_merged(api):
    client, db, context, _ = api
    dated = add_entry(db, "Gialdi", "Sassi Grossi 2020")
    add_wine(db, context.household, "Gialdi", "Sassi Grossi 2020", vintage="")
    keep = add_entry(db, "Gialdi", "Sassi Grossi", active=False)
    [pair] = client.get(DUPLICATES).json()["pairs"]
    # The entry without the year is the one to keep, though the other has the wines.
    assert (pair["entries"][0]["name"], pair["same_name"]) == ("Sassi Grossi", False)
    other = add_wine(db, context.household, "Gialdi", "Sassi Grossi 2020", vintage="2019")
    assert merge(client, keep, dated).json()["wines"] == 2
    db.expire_all()
    assert {(wine.name, wine.vintage) for wine in db.scalars(select(Wine))} == {
        ("Sassi Grossi", "2020"),
        ("Sassi Grossi", "2019"),
    }
    assert other.vintage == "2019"
    # Written again the old way, by hand or by an import, the year is not lost either.
    data = {"name": "Sassi Grossi 2020", "producer": "Gialdi", "vintage": ""}
    wine = Wine(household_id=context.household.id, **data)
    follow_merge(db, wine)
    follow_merge_data(db, data)
    assert (wine.name, wine.vintage) == (data["name"], data["vintage"]) == ("Sassi Grossi", "2020")


def test_a_wine_saved_with_its_year_in_the_name_joins_the_undated_entry(api):
    client, db, context, _ = api

    def propose(name, vintage=""):
        wine = Wine(
            household_id=context.household.id, name=name, producer="Gialdi", vintage=vintage
        )
        db.add(wine)
        db.flush()
        return propose_wine_catalog_entry(db, wine)

    entry = propose("Sassi Grossi 2020")
    db.commit()
    assert entry.name == "Sassi Grossi"
    assert propose("Sassi Grossi 2021", "2021").id == entry.id
    assert propose("Sassi Grossi").id == entry.id
    db.commit()
    # The cellar keeps its own wording and still finds the entry.
    for name in ("Sassi Grossi 2020", "Sassi Grossi 2021"):
        assert matching_catalog_entries(db, name, "Gialdi", approved_only=False) == [entry]
    assert propose("Riserva 1955", "2020").name == "Riserva 1955"


def test_a_failed_merge_changes_nothing(api, monkeypatch):
    _, db, context, _ = api
    keep = add_entry(db, "Cadenazzi")
    duplicate = add_entry(db, "Azienda Cadenazzi")
    wine = add_wine(db, context.household, "Azienda Cadenazzi")

    def fail(*_args):
        raise RuntimeError("interrupted")

    monkeypatch.setattr("app.services.catalog_duplicates._move_label_aging", fail)
    with pytest.raises(RuntimeError):
        merge_entries(db, keep.id, duplicate.id, user_id=context.user.id)
    db.rollback()
    assert wine.producer == "Azienda Cadenazzi"
    assert db.scalar(select(func.count()).select_from(WineCatalogEntry)) == 2


def test_a_wine_saved_later_with_the_merged_spelling_takes_the_kept_name(api):
    client, db, context, _ = api
    keep = add_entry(db, "Cadenazzi", region="Ticino")
    kept = add_wine(db, context.household, "Cadenazzi")
    assert merge(client, keep, add_entry(db, "Azienda Cadenazzi")).status_code == 200
    body = {"name": "Vino 1", "producer": "azienda Cadenazzi", "vintage": "2020"}
    created = client.post("/wines", json=body).json()
    assert created["producer"] == "Cadenazzi"
    wine = db.get(Wine, UUID(created["id"]))
    assert wine.shared_identity_id == kept.shared_identity_id
    # A page left open before the merge sends the old name back.
    stale = client.patch(f"/wines/{created['id']}", json={"producer": "Azienda Cadenazzi"})
    assert stale.json()["producer"] == "Cadenazzi"
    db.expire_all()
    assert wine.shared_identity_id == kept.shared_identity_id
    # Importing the same file again finds the renamed position instead of doubling it.
    before = db.scalar(select(func.count()).select_from(Wine))
    result = client.post(
        "/imports/legacy-json?mode=skip_duplicates",
        json={"wines": [{**body, "producer": "Azienda Cadenazzi"}]},
    )
    assert result.status_code == 200, result.text
    assert result.json()["wines_skipped"] == 1
    assert db.scalar(select(func.count()).select_from(Wine)) == before


def test_merge_never_renames_a_wine_that_differs_only_in_another_alphabet(api):
    client, db, context, _ = api
    keep = add_entry(db, "Fanagoria Estate", "Саперави Reserve")
    duplicate = add_entry(db, "Fanagoria", "Саперави Reserve")
    moved = add_wine(db, context.household, "Fanagoria", "Саперави Reserve")
    other = add_wine(db, context.household, "Fanagoria", "Мерло Reserve")
    assert merge(client, keep, duplicate).json()["wines"] == 1
    db.expire_all()
    assert moved.producer == "Fanagoria Estate"
    assert (other.name, other.producer) == ("Мерло Reserve", "Fanagoria")


def test_the_kept_name_is_known_for_a_merged_spelling_of_the_same_producer(api):
    client, db, *_ = api
    keep = add_entry(db, "Bibi Graetz", "Testamatta")
    assert merge(client, keep, add_entry(db, "Bibi Graetz", "Testamata")).status_code == 200
    # What saving a photographed bottle relies on not to rename the entry back.
    assert merged_name(db, "TESTAMATA", " Bibi Graetz") == ("Testamatta", "Bibi Graetz")
    assert merged_name(db, "Testamatta", "Bibi Graetz") is None
