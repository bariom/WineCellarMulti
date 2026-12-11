"""A label's typical aging, set from experience, applied to every vintage of it."""

from fastapi.testclient import TestClient
from test_auth_and_wines import register
from test_auth_and_wines import setup_function as setup_function  # noqa: F401
from test_auth_and_wines import teardown_function as teardown_function  # noqa: F401

from app.main import app


def create_wine(client: TestClient, vintage: str, **extra) -> dict:
    payload = {
        "name": "Selvarossa",
        "producer": "Cantine Due Palme",
        "vintage": vintage,
        "quantity": 2,
        "status": "Delivered",
        **extra,
    }
    created = client.post("/api/v1/wines", json=payload)
    assert created.status_code == 201, created.text
    return created.json()


def window(wine: dict) -> tuple:
    return (wine["drink_from"], wine["drink_peak_from"], wine["drink_peak_to"], wine["drink_to"])


def test_label_rule_updates_every_vintage_and_new_ones():
    client = TestClient(app)
    assert register(client).status_code == 201
    old_window = {
        "drink_from": 2024,
        "drink_peak_from": 2025,
        "drink_peak_to": 2028,
        "drink_to": 2029,
    }
    first = create_wine(client, "2021", **old_window)
    second = create_wine(client, "2022", **{k: v + 1 for k, v in old_window.items()})
    other = create_wine(client, "2021", name="Patriglione", **old_window)
    assert client.get(f"/api/v1/wines/{first['id']}/label-aging").json() is None

    saved = client.put(
        f"/api/v1/wines/{first['id']}/label-aging", json={"peak_years": 4, "end_years": 5}
    )
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["label_aging"] == {"peak_years": 4, "end_years": 5}
    updated = {wine["id"]: window(wine) for wine in body["wines"]}
    assert updated == {
        first["id"]: (2024, 2025, 2025, 2026),
        second["id"]: (2025, 2026, 2026, 2027),
    }
    assert window(client.get(f"/api/v1/wines/{other['id']}").json()) == window(other)
    # The rule matches the label however it is spelled, and fills a new vintage's window.
    third = create_wine(client, "2023", name="SELVAROSSA", producer="cantine due palme")
    assert window(third) == (2024, 2024, 2027, 2028)
    assert client.get(f"/api/v1/wines/{third['id']}/label-aging").json() == {
        "peak_years": 4,
        "end_years": 5,
    }

    assert client.delete(f"/api/v1/wines/{first['id']}/label-aging").status_code == 204
    assert client.get(f"/api/v1/wines/{third['id']}/label-aging").json() is None
    # Removing the rule leaves the windows as they are.
    assert window(client.get(f"/api/v1/wines/{second['id']}").json()) == (2025, 2026, 2026, 2027)


def test_one_vintage_only_saves_no_rule():
    client = TestClient(app)
    assert register(client).status_code == 201
    first = create_wine(client, "2021")
    second = create_wine(client, "2022")
    saved = client.put(
        f"/api/v1/wines/{first['id']}/label-aging",
        json={"peak_years": 4, "end_years": 5, "save_label": False},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["label_aging"] is None
    assert [window(wine) for wine in saved.json()["wines"]] == [(2022, 2022, 2025, 2026)]
    assert window(client.get(f"/api/v1/wines/{second['id']}").json()) == (None,) * 4
    assert client.get(f"/api/v1/wines/{second['id']}/label-aging").json() is None


def test_invalid_requests_are_refused():
    client = TestClient(app)
    assert register(client).status_code == 201
    wine = create_wine(client, "2021")
    url = f"/api/v1/wines/{wine['id']}/label-aging"
    assert client.put(url, json={"peak_years": 6, "end_years": 5}).status_code == 422
    assert client.put(url, json={"peak_years": 0, "end_years": 5}).status_code == 422
    nv = create_wine(client, "NV")
    nv_url = f"/api/v1/wines/{nv['id']}/label-aging"
    assert client.put(nv_url, json={"peak_years": 2, "end_years": 3}).status_code == 422
