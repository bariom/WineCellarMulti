"""Navigation badges: new offers and Wine Pulse articles since the user's last visit."""

from datetime import UTC, datetime, timedelta

import test_auth_and_wines as harness
from test_wine_offers import _offer, _user

from app.models import WineNewsArticle, WineNewsSource


def setup_function():
    harness.setup_function()


def teardown_function():
    harness.teardown_function()


def _article(db, key: str, *, published_hours_ago: float = 1, status: str = "published"):
    published = datetime.now(UTC) - timedelta(hours=published_hours_ago)
    db.add(
        WineNewsArticle(
            source_id="journal",
            canonical_url=f"https://journal.example/{key}",
            original_title=key,
            source_language="en",
            source_published_at=published,
            discovered_at=published,
            content_fingerprint=key,
            status=status,
        )
    )


def test_offers_from_other_households_count_until_the_offers_page_is_seen():
    reporter, reporter_item = _user("reporter@example.com")
    viewer, viewer_item = _user("viewer@example.com")
    elsewhere, _ = _user("elsewhere@example.com", market="IT")

    assert viewer.get("/api/v1/updates").json()["offers"] == 0
    assert _offer(reporter, reporter_item).status_code == 201
    # Same wine reported twice is still one wine with a new offer.
    assert _offer(viewer, viewer_item, merchant_name="Cave du Lac", price=49).status_code == 201

    assert viewer.get("/api/v1/updates").json()["offers"] == 1
    # The reporter's own offer is not news to its household; another market sees nothing.
    assert reporter.get("/api/v1/updates").json()["offers"] == 1
    assert elsewhere.get("/api/v1/updates").json()["offers"] == 0

    assert viewer.post("/api/v1/updates/seen", json={"section": "offers"}).status_code == 204
    assert viewer.get("/api/v1/updates").json()["offers"] == 0
    assert reporter.get("/api/v1/updates").json()["offers"] == 1

    assert viewer.post("/api/v1/updates/seen", json={"section": "cellar"}).status_code == 422


def test_articles_of_the_current_edition_count_until_wine_pulse_is_seen():
    client, _ = _user("reader@example.com")
    with harness.TestingSessionLocal() as db:
        db.add(
            WineNewsSource(
                id="journal",
                name="Journal",
                feed_url="https://journal.example/feed",
                website_url="https://journal.example",
                language="en",
                enabled=True,
            )
        )
        _article(db, "fresh")
        _article(db, "old-edition", published_hours_ago=100)
        _article(db, "rejected", status="rejected")
        db.commit()

    # Before a first visit, the current edition is new.
    assert client.get("/api/v1/updates").json() == {"offers": 0, "news": 1}
    assert client.post("/api/v1/updates/seen", json={"section": "news"}).status_code == 204
    assert client.get("/api/v1/updates").json()["news"] == 0

    with harness.TestingSessionLocal() as db:
        _article(db, "later", published_hours_ago=0)
        db.commit()
    assert client.get("/api/v1/updates").json()["news"] == 1
