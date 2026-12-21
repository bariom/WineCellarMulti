from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator


class CellarBinCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    sort_order: int = Field(default=0, ge=0, le=10000)


class CellarBinUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=300)
    sort_order: int | None = Field(default=None, ge=0, le=10000)


class CellarBinResponse(BaseModel):
    id: UUID
    location_id: UUID
    name: str
    description: str = ""
    sort_order: int = 0
    bottle_count: int = 0


class CellarLocationCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    is_default: bool = False
    sort_order: int = Field(default=0, ge=0, le=10000)
    rack_rows: int | None = Field(default=None, ge=1, le=30)
    rack_columns: int | None = Field(default=None, ge=1, le=30)
    rack_front_slots: int = Field(default=0, ge=0, le=30)

    @model_validator(mode="after")
    def rack_needs_both_sides(self) -> "CellarLocationCreate":
        if (self.rack_rows is None) != (self.rack_columns is None):
            raise ValueError("A rack needs both rows and columns")
        return self


class CellarLocationUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=300)
    is_default: bool | None = None
    sort_order: int | None = Field(default=None, ge=0, le=10000)
    # Send rows and columns together; both null removes the rack drawing.
    rack_rows: int | None = Field(default=None, ge=1, le=30)
    rack_columns: int | None = Field(default=None, ge=1, le=30)
    rack_front_slots: int | None = Field(default=None, ge=0, le=30)

    @model_validator(mode="after")
    def rack_needs_both_sides(self) -> "CellarLocationUpdate":
        if ("rack_rows" in self.model_fields_set) != ("rack_columns" in self.model_fields_set) or (
            self.rack_rows is None
        ) != (self.rack_columns is None):
            raise ValueError("A rack needs both rows and columns")
        return self


class CellarLocationResponse(BaseModel):
    id: UUID
    name: str
    description: str = ""
    is_default: bool = False
    sort_order: int = 0
    bottle_count: int = 0
    rack_rows: int | None = None
    rack_columns: int | None = None
    rack_front_slots: int = 0
    bins: list[CellarBinResponse] = Field(default_factory=list)


class RackSlotResponse(BaseModel):
    allocation_id: UUID
    wine_id: UUID
    wine_name: str
    producer: str = ""
    vintage: str = ""
    wine_type: str = ""
    slot_row: int
    slot_column: int
    slot_front: bool = False


class StorageAllocationInput(BaseModel):
    location_id: UUID | None = None
    bin_id: UUID | None = None
    quantity: int = Field(ge=1, le=10000)

    @model_validator(mode="after")
    def bin_requires_location(self) -> "StorageAllocationInput":
        if self.bin_id is not None and self.location_id is None:
            raise ValueError("A bin requires a location")
        return self


class StorageAllocationResponse(BaseModel):
    id: UUID
    wine_id: UUID
    location_id: UUID | None = None
    location_name: str = ""
    bin_id: UUID | None = None
    bin_name: str = ""
    quantity: int
    slot_row: int | None = None
    slot_column: int | None = None
    slot_front: bool = False


class StorageRelocationCreate(BaseModel):
    wine_id: UUID
    source_allocation_id: UUID
    quantity: int = Field(ge=1, le=10000)
    location_id: UUID | None = None
    bin_id: UUID | None = None
    slot_row: int | None = Field(default=None, ge=1, le=30)
    slot_column: int | None = Field(default=None, ge=1, le=30)
    slot_front: bool = False
    # Several bottles: the first in the slot, the rest in the next free slots of its row or column.
    slot_direction: Literal["row", "column"] | None = None
    note: str = Field(default="", max_length=1000)

    @model_validator(mode="after")
    def bin_requires_location(self) -> "StorageRelocationCreate":
        if self.bin_id is not None and self.location_id is None:
            raise ValueError("A bin requires a location")
        if (self.slot_row is None) != (self.slot_column is None):
            raise ValueError("A slot needs both row and column")
        if self.slot_row is not None and (self.location_id is None or self.bin_id is not None):
            raise ValueError("A slot belongs to a location, not to a bin")
        if self.slot_row is not None and self.quantity != 1 and self.slot_direction is None:
            raise ValueError("A slot holds one bottle: choose a row or column for the others")
        if self.slot_row is not None and self.quantity > 30:
            raise ValueError("A row or column holds at most 30 bottles")
        return self


class StorageMovementResponse(BaseModel):
    id: UUID
    wine_id: UUID
    movement_type: str
    quantity: int
    from_location_name: str = ""
    from_bin_name: str = ""
    to_location_name: str = ""
    to_bin_name: str = ""
    note: str = ""
    created_at: datetime
