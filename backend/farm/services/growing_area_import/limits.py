"""Limits, constants and shared data structures for growing-area imports."""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal

from farm.models.structure import (
    CULTIVATION_ENVIRONMENT_CHOICES,
    IRRIGATION_CHOICES,
    LIGHT_CONDITION_CHOICES,
    SOIL_MOISTURE_CHOICES,
    SOIL_TYPE_CHOICES,
    Location,
)
from farm.structure.serializers import MAX_LOCATION_DIMENSION_M

AreaType = Literal['location', 'field', 'bed']
ItemStatus = Literal['create', 'skip', 'conflict', 'error']

AREA_TYPES: tuple[AreaType, ...] = ('location', 'field', 'bed')
MAX_IMPORT_AREAS = 2000
MAX_NAME_LENGTH = 200
MAX_TEXT_LENGTH = 10_000
MAX_SOURCE_ID_LENGTH = 128
MAX_DIMENSION_M = MAX_LOCATION_DIMENSION_M

LIGHT_VALUES = frozenset(code for code, _ in LIGHT_CONDITION_CHOICES)
MOISTURE_VALUES = frozenset(code for code, _ in SOIL_MOISTURE_CHOICES)
IRRIGATION_VALUES = frozenset(code for code, _ in IRRIGATION_CHOICES)
SOIL_TYPE_VALUES = frozenset(code for code, _ in SOIL_TYPE_CHOICES)
CULTIVATION_ENV_VALUES = frozenset(code for code, _ in CULTIVATION_ENVIRONMENT_CHOICES)
EXPOSURE_VALUES = frozenset(code for code, _ in Location.EXPOSURE_CHOICES)

ENUM_FIELDS: dict[str, frozenset[str]] = {
    'light_condition': LIGHT_VALUES,
    'soil_moisture': MOISTURE_VALUES,
    'irrigation': IRRIGATION_VALUES,
    'soil_type': SOIL_TYPE_VALUES,
    'cultivation_environment': CULTIVATION_ENV_VALUES,
    'exposure': EXPOSURE_VALUES,
}

LOCATION_ONLY_FIELDS = frozenset({'address', 'description', 'latitude', 'longitude', 'exposure'})
FIELD_ONLY_FIELDS = frozenset({'cultivation_environment'})
BED_ONLY_FIELDS = frozenset({'runs_across_parcel'})
SHARED_TEXT_FIELDS = ('soil_description', 'wind_exposure', 'water_supply', 'notes')
SITE_ENUM_FIELDS = ('light_condition', 'soil_moisture', 'irrigation', 'soil_type')


@dataclass(frozen=True)
class ImportIssue:
    """One actionable validation error or field conflict on an imported entry."""

    code: str
    field: str | None = None
    detail: str = ''
    current: Any = None
    incoming: Any = None

    def as_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {'code': self.code, 'detail': self.detail}
        if self.field is not None:
            payload['field'] = self.field
        if self.current is not None or self.incoming is not None:
            payload['current'] = self.current
            payload['incoming'] = self.incoming
        return payload


@dataclass(frozen=True)
class LayoutSpec:
    """Optional schematic placement supplied for an area."""

    x: float
    y: float
    runs_across_parcel: bool = False


@dataclass
class ParsedArea:
    """Normalized representation of one input record before hierarchy resolution."""

    index: int
    area_type: AreaType | None
    name: str
    source_id: str | None
    parent_id: str | None
    location_name: str | None
    field_name: str | None
    length_m: float | None
    width_m: float | None
    area_sqm: Decimal | None
    light_condition: str | None
    soil_moisture: str | None
    irrigation: str | None
    soil_type: str | None
    cultivation_environment: str | None
    exposure: str | None
    address: str
    description: str
    latitude: float | None
    longitude: float | None
    soil_description: str
    wind_exposure: str
    water_supply: str
    notes: str
    layout: LayoutSpec | None
    present_fields: frozenset[str]
    source_sheet: str | None = None
    source_row: int | None = None
    errors: list[ImportIssue] = field(default_factory=list)


@dataclass
class ResolvedArea:
    """One entry after parent resolution, target matching and conflict checks."""

    parsed: ParsedArea
    status: ItemStatus
    parent_file_index: int | None = None
    parent_target_id: int | None = None
    matched_target_id: int | None = None
    resolved_location_name: str | None = None
    resolved_field_name: str | None = None
    conflicts: list[ImportIssue] = field(default_factory=list)
    errors: list[ImportIssue] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        area_type = self.parsed.area_type
        return {
            'index': self.parsed.index,
            'type': area_type,
            'name': self.parsed.name,
            'location': self.resolved_location_name or self.parsed.location_name,
            'field': self.resolved_field_name or self.parsed.field_name,
            'bed': self.parsed.name if area_type == 'bed' else None,
            'status': self.status,
            'matched_id': self.matched_target_id,
            'source_sheet': self.parsed.source_sheet,
            'source_row': self.parsed.source_row,
            'conflicts': [issue.as_dict() for issue in self.conflicts],
            'errors': [issue.as_dict() for issue in self.errors],
        }


class GrowingAreaImportBlockedError(Exception):
    """Raised when apply cannot proceed because preview has conflicts or errors."""

    def __init__(self, preview_payload: dict[str, Any]) -> None:
        super().__init__('Growing area import has conflicts or validation errors.')
        self.preview_payload = preview_payload
