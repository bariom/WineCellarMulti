"""The value of a household's cellar over time, and why it moved.

Each day's value is the bottles held that day times their value that day, on the user's
current share. A change between two days is split in two parts that add up exactly:

- price: the bottles held the day before, revalued (an AI valuation, a manual value);
- flow: bottles that came in or went out (purchases, drinking, sales, breakage), at the
  day's value.

Quantities are rebuilt from the stock ledger: today's quantity minus what moved after a
date. Before its first valuation a wine is worth its purchase price.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, time
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Wine, WineStockMovement
from app.models.wine import WineValueHistory

ZERO = Decimal("0")
# How a wine's first bottles enter the ledger, dated with the order or creation date.
FIRST_STOCK = {"opening_balance", "initial_purchase"}
# One year of daily points is plenty for the chart, and keeps the response small.
MAX_POINTS = 365


@dataclass
class PortfolioPoint:
    recorded_at: datetime
    value: Decimal
    price_change: Decimal
    flow_change: Decimal

    def as_dict(self) -> dict:
        return {
            "recorded_at": self.recorded_at,
            "value": self.value,
            "price_change": self.price_change,
            "flow_change": self.flow_change,
        }


def portfolio_points(
    db: Session,
    wines: dict[UUID, Wine],
    shares: dict[UUID, Decimal],
    *,
    currency: str | None,
    now: datetime | None = None,
) -> list[dict]:
    """Daily points of the portfolio value with the price and flow part of each change.

    shares: the fraction (0..1) of each wine that counts for the viewer.
    """
    if not wines:
        return []
    now = now or datetime.now(UTC)
    today = now.date()
    records = db.scalars(
        select(WineValueHistory)
        .where(WineValueHistory.wine_id.in_(wines))
        .order_by(WineValueHistory.recorded_at.asc(), WineValueHistory.id.asc())
    ).all()
    movements = db.scalars(
        select(WineStockMovement).where(
            WineStockMovement.wine_id.in_(wines), WineStockMovement.occurred_on <= today
        )
    ).all()

    # Valuations by day: the last one of a day counts (AI batches write many).
    valued: dict[date, dict[UUID, tuple[datetime, Decimal]]] = defaultdict(dict)
    first_valued: dict[UUID, date] = {}
    for row in records:
        if currency is not None and row.currency != currency:
            continue
        day = row.recorded_at.date()
        valued[day][row.wine_id] = (row.recorded_at, Decimal(row.value))
        first_valued.setdefault(row.wine_id, day)

    # First stock is dated with the order or creation date: bottles valued before it
    # were evidently already in the cellar.
    moved: dict[date, dict[UUID, int]] = defaultdict(lambda: defaultdict(int))
    moved_total: dict[UUID, int] = defaultdict(int)
    for movement in movements:
        day = movement.occurred_on
        if movement.movement_type in FIRST_STOCK and movement.wine_id in first_valued:
            day = min(day, first_valued[movement.wine_id])
        moved[day][movement.wine_id] += movement.quantity_delta
        moved_total[movement.wine_id] += movement.quantity_delta

    quantity = {
        wine_id: max(wine.quantity, 0) - moved_total[wine_id] for wine_id, wine in wines.items()
    }
    price: dict[UUID, Decimal | None] = {
        wine_id: (Decimal(str(wine.price)) if wine.price and wine.price > 0 else None)
        for wine_id, wine in wines.items()
    }

    def held(wine_id: UUID) -> Decimal:
        return Decimal(max(quantity[wine_id], 0)) * shares[wine_id]

    def worth(wine_id: UUID) -> Decimal:
        return price[wine_id] or ZERO

    value = sum((held(wine_id) * worth(wine_id) for wine_id in wines), ZERO)
    points: list[PortfolioPoint] = []
    for day in sorted(set(valued) | set(moved)):
        day_price = day_flow = ZERO
        day_values = valued.get(day, {})
        stamp = (
            max(recorded_at for recorded_at, _ in day_values.values())
            if day_values
            else datetime.combine(day, time(12), tzinfo=UTC)
        )
        for wine_id, (_recorded_at, new_price) in day_values.items():
            day_price += held(wine_id) * (new_price - worth(wine_id))
            price[wine_id] = new_price
        for wine_id, delta in moved.get(day, {}).items():
            before = held(wine_id)
            quantity[wine_id] += delta
            day_flow += (held(wine_id) - before) * worth(wine_id)
        value += day_price + day_flow
        points.append(PortfolioPoint(stamp, value, day_price, day_flow))

    # Today: the values shown everywhere else (a current value may lack its history row).
    current = sum(
        (
            Decimal(max(wine.quantity, 0))
            * shares[wine_id]
            * Decimal(str(wine.current_value or wine.price or 0))
            for wine_id, wine in wines.items()
        ),
        ZERO,
    )
    if points and points[-1].recorded_at.date() == today:
        points[-1].price_change += current - points[-1].value
        points[-1].value = current
    elif not points or points[-1].value != current:
        points.append(PortfolioPoint(now, current, current - value, ZERO))
    if points:
        # The first point is where the line starts: nothing before it to compare with.
        points[0].price_change = points[0].flow_change = ZERO
    trimmed = points[-MAX_POINTS:]
    if len(points) > MAX_POINTS:
        trimmed[0].price_change = trimmed[0].flow_change = ZERO
    return [point.as_dict() for point in trimmed]
