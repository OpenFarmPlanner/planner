"""Limits, constants and shared data structures for planting-plan imports (#2497)."""

from __future__ import annotations

from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import date
from decimal import Decimal
from typing import Any, Literal

from farm.models import CropGrowingMethod, PlantingPlan
from farm.services.area_containment import decimal_column_max

ItemStatus = Literal['create', 'duplicate', 'skipped', 'error']
IssueSeverity = Literal['error', 'warning', 'info']

# Not a size limit: the largest value the column stores. The bed's capacity check bounds a plan.
AREA_USAGE_COLUMN_MAX = decimal_column_max(PlantingPlan._meta.get_field('area_usage_sqm'))
# The smallest stored area, as the planting-plan serializer refuses below it (#1252).
MIN_AREA_USAGE_SQM = Decimal('0.01')
MAX_IMPORT_PLANS = 5000
MAX_NAME_LENGTH = 200
MAX_TEXT_LENGTH = 10_000
MIN_SEASON_YEAR = 1900
MAX_SEASON_YEAR = 2200

CULTIVATION_TYPES = frozenset({'direct_sowing', 'pre_cultivation', 'purchased_transplant'})
PLANNING_TYPES = frozenset({'single_cycle', 'perennial'})


@dataclass(frozen=True)
class ImportIssue:
    """One actionable error, warning or informational finding on an imported row."""

    code: str
    severity: IssueSeverity
    field: str | None = None
    detail: str = ''
    params: dict[str, Any] = dataclass_field(default_factory=dict)

    @classmethod
    def area_below_minimum(cls, field: str) -> ImportIssue:
        """An area that rounds below the smallest stored one, coded as the serializer's refusal."""
        return cls(
            code='min_value', severity='error', field=field,
            detail=f'Ensure this value is greater than or equal to {MIN_AREA_USAGE_SQM}.',
            params={'limit': str(MIN_AREA_USAGE_SQM)},
        )

    def as_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            'code': self.code,
            'severity': self.severity,
            'detail': self.detail,
        }
        if self.field is not None:
            payload['field'] = self.field
        if self.params:
            payload['params'] = self.params
        return payload


@dataclass(frozen=True)
class ReferenceOption:
    """One selectable target crop or bed in the target project."""

    id: int
    label: str
    extra: dict[str, Any] = dataclass_field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {'id': self.id, 'label': self.label, **self.extra}


@dataclass
class UnresolvedReference:
    """An unknown or ambiguous crop/bed reference shared across one or more rows."""

    kind: Literal['unknown', 'ambiguous']
    entity_type: Literal['crop', 'bed']
    source_key: str
    source_label: str
    row_indices: list[int] = dataclass_field(default_factory=list)
    candidates: list[ReferenceOption] = dataclass_field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            'kind': self.kind,
            'entity_type': self.entity_type,
            'source_key': self.source_key,
            'source_label': self.source_label,
            'row_count': len(self.row_indices),
            'row_indices': list(self.row_indices),
            'candidates': [opt.as_dict() for opt in self.candidates],
        }


@dataclass(frozen=True)
class ResolvedSeasonInfo:
    """Target season metadata (either existing in DB or to be created on confirmation)."""

    key: str
    label: str
    start_date: date
    end_date: date
    season_id: int | None
    exists: bool
    is_past: bool

    def as_dict(self) -> dict[str, Any]:
        return {
            'key': self.key,
            'label': self.label,
            'season_id': self.season_id,
            'start_date': self.start_date.isoformat(),
            'end_date': self.end_date.isoformat(),
            'exists': self.exists,
            'is_past': self.is_past,
        }


@dataclass
class ParsedPlanRow:
    """Normalized representation of one incoming planting-plan row before matching."""

    index: int
    season: str
    location: str
    parcel: str
    bed: str
    bed_id: int | None
    crop: str
    variety: str
    crop_id: int | None
    cultivation_type: str
    planned_planting_date: date | None
    planned_harvest_start: date | None
    planned_harvest_end: date | None
    area_usage_sqm: Decimal | None
    bed_share: Decimal | None
    actual_planting_date: date | None
    actual_sowing_date: date | None
    actual_transplanting_date: date | None
    actual_harvest_start: date | None
    actual_harvest_end: date | None
    notes: str
    source_sheet: str | None = None
    source_row: int | None = None
    # Blank uses the crop's default planning type (#2395).
    planning_type: str = ''
    # Name of one of the crop's growing methods; blank for none (#2912).
    growing_method: str = ''
    errors: list[ImportIssue] = dataclass_field(default_factory=list)


# Errors that only say a reference still needs a target; the preview can resolve them.
ASSIGNMENT_ISSUE_CODES = frozenset({
    'unknown_crop', 'ambiguous_crop', 'unknown_bed', 'ambiguous_bed',
})


@dataclass
class ResolvedPlanRow:
    """One planting-plan row after reference matching, validation and planning checks."""

    parsed: ParsedPlanRow
    status: ItemStatus
    season_info: ResolvedSeasonInfo | None = None
    crop_id: int | None = None
    crop_label: str = ''
    bed_id: int | None = None
    bed_label: str = ''
    effective_cultivation_type: str = ''
    effective_planning_type: str = ''
    growing_method: CropGrowingMethod | None = None
    resolved_area_sqm: Decimal | None = None
    is_history: bool = False
    effective_start_date: date | None = None
    effective_harvest_start: date | None = None
    effective_harvest_end: date | None = None
    # An actual-only row established before its season, placed by the first-season rule.
    starts_before_season: bool = False
    errors: list[ImportIssue] = dataclass_field(default_factory=list)
    warnings: list[ImportIssue] = dataclass_field(default_factory=list)

    @property
    def assignment_open(self) -> bool:
        """An ``error`` row whose only problem is a crop or bed still to be assigned."""
        return (
            self.status == 'error'
            and bool(self.errors)
            and all(issue.code in ASSIGNMENT_ISSUE_CODES for issue in self.errors)
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            'index': self.parsed.index,
            'status': self.status,
            'assignment_open': self.assignment_open,
            'source_sheet': self.parsed.source_sheet,
            'source_row': self.parsed.source_row,
            'season': self.season_info.label if self.season_info else (self.parsed.season or None),
            'season_key': self.season_info.key if self.season_info else None,
            'crop_id': self.crop_id,
            'crop': self.crop_label or self.parsed.crop or None,
            'variety': self.parsed.variety or None,
            'bed_id': self.bed_id,
            'bed': self.bed_label or self.parsed.bed or None,
            'cultivation_type': self.effective_cultivation_type or None,
            'planning_type': self.effective_planning_type or None,
            'growing_method': self.growing_method.name if self.growing_method else None,
            'area_usage_sqm': (
                float(self.resolved_area_sqm) if self.resolved_area_sqm is not None else None
            ),
            'planting_date': (
                self.effective_start_date.isoformat() if self.effective_start_date else None
            ),
            'is_history': self.is_history,
            'errors': [issue.as_dict() for issue in self.errors],
            'warnings': [issue.as_dict() for issue in self.warnings],
        }


class PlantingPlanImportBlockedError(Exception):
    """Raised when an import cannot be applied (e.g. nothing valid to import)."""

    def __init__(self, preview_payload: dict[str, Any], code: str = 'planting_plan_import_empty'):
        super().__init__('Planting plan import cannot be applied.')
        self.preview_payload = preview_payload
        self.code = code


class PlantingPlanImportSeasonsUnconfirmedError(Exception):
    """Raised when missing seasons required by valid rows were not explicitly confirmed."""

    def __init__(self, preview_payload: dict[str, Any], missing_keys: list[str]) -> None:
        super().__init__('Missing seasons must be confirmed before importing.')
        self.preview_payload = preview_payload
        self.missing_keys = missing_keys


class PlantingPlanImportCapacityError(Exception):
    """A created plan does not fit its bed by the planting-plan save rule; nothing is saved."""

    def __init__(self, row_index: int, bed_label: str, capacity: dict[str, Any]) -> None:
        super().__init__('A planting plan exceeds the free area of its bed.')
        self.row_index = row_index
        self.bed_label = bed_label
        self.capacity = capacity
