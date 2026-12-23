from __future__ import annotations

import uuid
from collections import defaultdict

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import CellarBin, CellarLocation, Wine, WineStorageAllocation, WineStorageMovement
from app.schemas.storage import StorageAllocationResponse


def normalized_storage_name(value: str) -> str:
    return " ".join(value.strip().split()).casefold()


def clean_storage_name(value: str) -> str:
    return " ".join(value.strip().split())


def validate_storage_destination(
    db: Session,
    household_id: uuid.UUID,
    location_id: uuid.UUID | None,
    bin_id: uuid.UUID | None,
) -> tuple[CellarLocation | None, CellarBin | None]:
    if bin_id is not None and location_id is None:
        raise HTTPException(status_code=422, detail="A bin requires a location")
    location = db.get(CellarLocation, location_id) if location_id else None
    if location_id and (location is None or location.household_id != household_id):
        raise HTTPException(status_code=404, detail="Location not found")
    cellar_bin = db.get(CellarBin, bin_id) if bin_id else None
    if bin_id and (cellar_bin is None or cellar_bin.location_id != location_id):
        raise HTTPException(status_code=404, detail="Bin not found in this location")
    return location, cellar_bin


# (row, column, front) inside a location's rack; None means "anywhere in the location".
Slot = tuple[int, int, bool]


def allocation_slot(allocation: WineStorageAllocation) -> Slot | None:
    if allocation.slot_row is None or allocation.slot_column is None:
        return None
    return (allocation.slot_row, allocation.slot_column, bool(allocation.slot_front))


def rack_lines(rows: int | None, columns: int | None, shape: str | None) -> list[str]:
    """One string per shelf, "1" a slot and "0" a gap; a rack without a shape is a rectangle."""
    return shape.split("/") if shape else ["1" * (columns or 0)] * (rows or 0)


def location_lines(location: CellarLocation) -> list[str]:
    return rack_lines(location.rack_rows, location.rack_columns, location.rack_shape)


def has_slot(lines: list[str], front_slots: int, slot: Slot) -> bool:
    row, column, front = slot
    if not (1 <= row <= len(lines) and column >= 1):
        return False
    return column <= front_slots if front else lines[row - 1][column - 1 : column] == "1"


def _column_below(lines: list[str], row: int, column: int) -> list[tuple[int, int]]:
    """Shelves are centred: on each one from here down, the slot at most half a place aside."""
    # Twice the distance from the rack's left edge, so half places stay whole numbers.
    width = max(len(line) for line in lines)
    target = width - len(lines[row - 1]) + 2 * column
    found: list[tuple[int, int]] = []
    for next_row in range(row, len(lines) + 1):
        line = lines[next_row - 1]
        near = [
            (abs(width - len(line) + 2 * place - target), place)
            for place in range(1, len(line) + 1)
            if line[place - 1] == "1" and abs(width - len(line) + 2 * place - target) <= 1
        ]
        if near:
            found.append((next_row, min(near)[1]))
    return found


def validate_slot(db: Session, location: CellarLocation | None, slot: Slot) -> None:
    row, column, front = slot
    if location is None or not location.rack_rows or not location.rack_columns:
        raise HTTPException(status_code=422, detail="This location has no rack layout")
    if not has_slot(location_lines(location), location.rack_front_slots or 0, slot):
        raise HTTPException(status_code=422, detail="This slot is outside the rack")
    taken = db.scalar(
        select(WineStorageAllocation.id).where(
            WineStorageAllocation.location_id == location.id,
            WineStorageAllocation.slot_row == row,
            WineStorageAllocation.slot_column == column,
            WineStorageAllocation.slot_front == front,
        )
    )
    if taken is not None:
        raise HTTPException(status_code=409, detail="This slot is already taken")


def planned_slots(
    db: Session, location: CellarLocation | None, start: Slot, quantity: int, direction: str
) -> list[Slot]:
    """The start slot, then the next free slots along its row or down its column."""
    validate_slot(db, location, start)
    assert location is not None and location.rack_rows
    row, column, front = start
    taken = {
        (item.slot_row, item.slot_column)
        for item in db.scalars(
            select(WineStorageAllocation).where(
                WineStorageAllocation.location_id == location.id,
                WineStorageAllocation.slot_row.is_not(None),
                WineStorageAllocation.slot_front == front,
            )
        )
    }
    lines = location_lines(location)
    if direction == "row":
        front_slots = location.rack_front_slots or 0
        width = front_slots if front else len(lines[row - 1])
        line = [
            (row, next_column)
            for next_column in range(column, width + 1)
            if has_slot(lines, front_slots, (row, next_column, front))
        ]
    elif front:
        line = [(next_row, column) for next_row in range(row, len(lines) + 1)]
    else:
        line = _column_below(lines, row, column)
    free = [(r, c, front) for r, c in line if (r, c) not in taken][:quantity]
    if len(free) < quantity:
        where = "row" if direction == "row" else "column"
        raise HTTPException(
            status_code=409, detail=f"Only {len(free)} free slots from here along this {where}"
        )
    return free


def _matching_allocation(
    db: Session,
    wine_id: uuid.UUID,
    location_id: uuid.UUID | None,
    bin_id: uuid.UUID | None,
) -> WineStorageAllocation | None:
    return db.scalar(
        select(WineStorageAllocation)
        .where(
            WineStorageAllocation.wine_id == wine_id,
            WineStorageAllocation.location_id.is_(None)
            if location_id is None
            else WineStorageAllocation.location_id == location_id,
            WineStorageAllocation.bin_id.is_(None)
            if bin_id is None
            else WineStorageAllocation.bin_id == bin_id,
            WineStorageAllocation.slot_row.is_(None),
        )
        .with_for_update()
    )


def add_to_storage(
    db: Session,
    wine: Wine,
    quantity: int,
    *,
    location_id: uuid.UUID | None = None,
    bin_id: uuid.UUID | None = None,
    slot: Slot | None = None,
) -> WineStorageAllocation:
    if quantity <= 0:
        raise ValueError("Storage quantity must be positive")
    location, _ = validate_storage_destination(db, wine.household_id, location_id, bin_id)
    if slot is not None:
        if quantity != 1 or bin_id is not None:
            raise HTTPException(status_code=422, detail="A slot holds one bottle")
        validate_slot(db, location, slot)
        allocation = WineStorageAllocation(
            household_id=wine.household_id,
            wine_id=wine.id,
            location_id=location_id,
            quantity=1,
            slot_row=slot[0],
            slot_column=slot[1],
            slot_front=slot[2],
        )
        db.add(allocation)
        db.flush()
        return allocation
    allocation = _matching_allocation(db, wine.id, location_id, bin_id)
    if allocation is None:
        allocation = WineStorageAllocation(
            household_id=wine.household_id,
            wine_id=wine.id,
            location_id=location_id,
            bin_id=bin_id,
            quantity=quantity,
        )
        db.add(allocation)
        db.flush()
    else:
        allocation.quantity += quantity
    return allocation


def remove_from_storage(
    db: Session,
    wine: Wine,
    quantity: int,
    *,
    allocation_id: uuid.UUID | None = None,
) -> list[tuple[WineStorageAllocation, int]]:
    if quantity <= 0:
        raise ValueError("Storage quantity must be positive")
    query = (
        select(WineStorageAllocation)
        .where(
            WineStorageAllocation.wine_id == wine.id,
            WineStorageAllocation.household_id == wine.household_id,
        )
        # Unplaced bottles go first, bottles sitting in a rack slot last.
        .order_by(
            WineStorageAllocation.location_id.is_not(None),
            WineStorageAllocation.slot_row.is_not(None),
            WineStorageAllocation.created_at,
        )
        .with_for_update()
    )
    if allocation_id is not None:
        query = query.where(WineStorageAllocation.id == allocation_id)
    allocations = list(db.scalars(query))
    if sum(item.quantity for item in allocations) < quantity:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Not enough bottles in the selected storage position",
        )
    remaining = quantity
    removed: list[tuple[WineStorageAllocation, int]] = []
    for allocation in allocations:
        used = min(remaining, allocation.quantity)
        if not used:
            continue
        allocation.quantity -= used
        removed.append((allocation, used))
        remaining -= used
        if allocation.quantity == 0:
            db.delete(allocation)
        if remaining == 0:
            break
    return removed


def sync_storage_to_wine_quantity(db: Session, wine: Wine) -> None:
    allocations = list(
        db.scalars(
            select(WineStorageAllocation)
            .where(WineStorageAllocation.wine_id == wine.id)
            .with_for_update()
        )
    )
    allocated = sum(item.quantity for item in allocations)
    if allocated < wine.quantity:
        add_to_storage(db, wine, wine.quantity - allocated)
    elif allocated > wine.quantity:
        remove_from_storage(db, wine, allocated - wine.quantity)


def allocation_responses_by_wine(
    db: Session, wine_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[StorageAllocationResponse]]:
    result: dict[uuid.UUID, list[StorageAllocationResponse]] = defaultdict(list)
    if not wine_ids:
        return result
    rows = db.execute(
        select(WineStorageAllocation, CellarLocation.name, CellarBin.name)
        .outerjoin(CellarLocation, CellarLocation.id == WineStorageAllocation.location_id)
        .outerjoin(CellarBin, CellarBin.id == WineStorageAllocation.bin_id)
        .where(WineStorageAllocation.wine_id.in_(wine_ids))
        .order_by(
            CellarLocation.sort_order,
            CellarLocation.name,
            CellarBin.sort_order,
            CellarBin.name,
            WineStorageAllocation.slot_row,
            WineStorageAllocation.slot_front,
            WineStorageAllocation.slot_column,
        )
    ).all()
    for allocation, location_name, bin_name in rows:
        result[allocation.wine_id].append(
            StorageAllocationResponse(
                id=allocation.id,
                wine_id=allocation.wine_id,
                location_id=allocation.location_id,
                location_name=location_name or "",
                bin_id=allocation.bin_id,
                bin_name=bin_name or "",
                quantity=allocation.quantity,
                slot_row=allocation.slot_row,
                slot_column=allocation.slot_column,
                slot_front=bool(allocation.slot_front),
            )
        )
    return result


def relocate_storage(
    db: Session,
    wine: Wine,
    *,
    source_allocation_id: uuid.UUID,
    quantity: int,
    location_id: uuid.UUID | None,
    bin_id: uuid.UUID | None,
    user_id: uuid.UUID | None,
    note: str = "",
    slot: Slot | None = None,
    slot_direction: str | None = None,
) -> None:
    location, _ = validate_storage_destination(db, wine.household_id, location_id, bin_id)
    source = db.scalar(
        select(WineStorageAllocation)
        .where(
            WineStorageAllocation.id == source_allocation_id,
            WineStorageAllocation.wine_id == wine.id,
            WineStorageAllocation.household_id == wine.household_id,
        )
        .with_for_update()
    )
    if source is None:
        raise HTTPException(status_code=404, detail="Storage allocation not found")
    if (
        source.location_id == location_id
        and source.bin_id == bin_id
        and allocation_slot(source) == slot
    ):
        raise HTTPException(status_code=409, detail="Choose a different storage position")
    if quantity > source.quantity:
        raise HTTPException(status_code=409, detail="Not enough bottles in the source position")
    from_location_id, from_bin_id = source.location_id, source.bin_id
    slots = (
        planned_slots(db, location, slot, quantity, slot_direction or "row")
        if slot is not None and quantity > 1
        else None
    )
    remove_from_storage(db, wine, quantity, allocation_id=source.id)
    if slots:
        for next_slot in slots:
            add_to_storage(db, wine, 1, location_id=location_id, slot=next_slot)
    else:
        add_to_storage(db, wine, quantity, location_id=location_id, bin_id=bin_id, slot=slot)
    db.add(
        WineStorageMovement(
            household_id=wine.household_id,
            wine_id=wine.id,
            created_by_user_id=user_id,
            movement_type="relocation",
            quantity=quantity,
            from_location_id=from_location_id,
            from_bin_id=from_bin_id,
            to_location_id=location_id,
            to_bin_id=bin_id,
            note=note.strip(),
        )
    )
