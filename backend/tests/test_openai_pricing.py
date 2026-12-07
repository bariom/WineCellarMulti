import pytest

from app.services.openai_pricing import official_standard_pricing


def pricing_document(*rows: str) -> bytes:
    lines = ["### Standard pricing data", "", *rows, "### Batch pricing data", ""]
    return "\n".join(lines).encode()


OLD_TABLE = pricing_document(
    "| Model | input | cached input | cache writes | output |",
    "| gpt-6.1-sol | $2.00 | $0.10 | $2.50 | $10.00 |",
    "| gpt-6-luna | $0.10 | $0.01 | $0.125 | $0.50 |",
    "| gpt-6-astra | $10.00 | $1.00 | $12.50 | $50.00 |",
)

# December 2026: output moved before cached input, and long-context columns were added.
CURRENT_TABLE = pricing_document(
    "| Model | Short context input | Short context output | Short context cached input"
    " | Short context 30m write | Short context 12h write | Long context input"
    " | Long context output | Long context cached input | Long context 30m write"
    " | Long context 12h write |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    "| gpt-6-astra | $10.00 | $50.00 | $1.00 | $12.50 | $25.00"
    " | $20.00 | $75.00 | $2.00 | $25.00 | $50.00 |",
    "| gpt-6.1-sol | $2.00 | $10.00 | $0.10 | $2.50 | $5.00"
    " | $4.00 | $15.00 | $0.20 | $5.00 | $10.00 |",
    "| gpt-6-luna | $0.10 | $0.50 | $0.01 | $0.125 | $0.25"
    " | $0.20 | $0.75 | $0.02 | $0.25 | $0.50 |",
)


class FakeResponse:
    def __init__(self, document: bytes):
        self.document = document

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self) -> bytes:
        return self.document


@pytest.mark.parametrize(
    "document", [OLD_TABLE, CURRENT_TABLE], ids=["old-columns", "current-columns"]
)
def test_official_standard_pricing_reads_short_context_rates(monkeypatch, document):
    monkeypatch.setattr(
        "app.services.openai_pricing.urllib.request.urlopen",
        lambda *_args, **_kwargs: FakeResponse(document),
    )

    pricing = official_standard_pricing(["gpt-6-luna", "gpt-6.1-sol", "gpt-6-astra"])

    assert pricing["gpt-6-luna"] == {"input": "0.10", "cached_input": "0.01", "output": "0.50"}
    assert pricing["gpt-6.1-sol"] == {"input": "2.00", "cached_input": "0.10", "output": "10.00"}
    assert pricing["gpt-6-astra"] == {"input": "10.00", "cached_input": "1.00", "output": "50.00"}
