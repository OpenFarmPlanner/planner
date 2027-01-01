"""Recorded facts and stable confirmation evidence for checked crop layouts."""

from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from hashlib import sha256
from typing import Any

from django.core import signing
from django.core.serializers.json import DjangoJSONEncoder

from farm.models import PlantingPlan
from farm.models.crop_losses import CropLossType, CropLossUnit
from farm.services.actual_harvest import unscoped_harvest_actuals
from farm.services.plant_count import (
    compute_plan_plant_count,
    effective_in_row_spacing_m,
    effective_row_spacing_m,
    planned_row_metres,
)
from farm.services.plant_layouts import LAYOUT_ROWS
from farm.services.seasonal_harvest import recorded_occurrence_dates

_FACT_SAMPLE = {'events': 6, 'harvests': 3, 'losses': 3}
_SALT = 'farm.crop-layout-confirmation.v1'
_PLANTING_EVENTS = (
    ('propagation', 'actual_propagation_start_date'),
    ('sowing', 'actual_sowing_date'),
    ('transplanting', 'actual_transplanting_date'),
)


def _digest(value: object) -> str:
    encoder = DjangoJSONEncoder(sort_keys=True, separators=(',', ':'))
    return sha256(encoder.encode(value).encode()).hexdigest()


def layout_allocation_snapshot(plan: PlantingPlan) -> dict[str, Any]:
    return {
        'area_sqm': plan.area_usage_sqm,
        'row_count': plan.row_count,
        'row_metres': planned_row_metres(plan),
        'plants': compute_plan_plant_count(plan).count,
    }


def _allocation_values(plan: PlantingPlan) -> dict[str, Decimal | None]:
    rows = plan.row_count or (plan.layout or {}).get('kind') == LAYOUT_ROWS
    return {
        'row_length_m': plan.row_length_m,
        'in_row_spacing_m': effective_in_row_spacing_m(plan) if rows else None,
        'row_spacing_m': effective_row_spacing_m(plan) if rows else None,
    }


def _recorded_events(plan: PlantingPlan) -> list[dict[str, Any]]:
    events = [
        {'kind': kind, 'date': day, 'year': None}
        for kind, field in _PLANTING_EVENTS
        if (day := getattr(plan, field)) is not None
    ]
    harvests = {None: unscoped_harvest_actuals(plan), **recorded_occurrence_dates(
        plan.harvest_occurrence_actuals,
    )}
    events.extend({
        'kind': kind, 'date': day, 'year': year,
    } for year, actual in harvests.items() for kind, day in (
        ('harvest_start', actual.start_date), ('harvest_end', actual.end_date),
    ) if day is not None)
    return sorted(events, key=lambda event: (event['date'], event['kind'], event['year'] or 0))


def _harvest_records(plan: PlantingPlan) -> list[dict[str, Any]]:
    return [{
        'id': pk, 'date': day, 'quantity': amount, 'unit': unit, 'area_sqm': area,
        'record_id': record_id,
    } for pk, day, amount, unit, area, record_id in plan.harvest_allocations.filter(
        project_id=plan.project_id, harvest__project_id=plan.project_id,
    ).order_by('-harvest__date', '-pk').values_list(
        'pk', 'harvest__date', 'quantity', 'harvest__unit', 'harvested_area_sqm', 'harvest_id',
    )]


def _loss_records(plan: PlantingPlan) -> list[dict[str, Any]]:
    return list(plan.crop_losses.filter(project_id=plan.project_id).order_by('-date', '-pk').values(
        'id', 'date', 'loss_type', 'cause', 'extent_value', 'extent_unit',
    ))


def _incompatible_record(
    losses: list[dict[str, Any]], harvests: list[dict[str, Any]], allocation: dict[str, Any],
) -> dict[str, Any] | None:
    limits = {
        CropLossUnit.PLANTS: allocation['plants'],
        CropLossUnit.SQUARE_METRES: allocation['area_sqm'],
    }
    for loss in losses:
        unit = loss['extent_unit']
        limit = limits.get(unit)
        amount = loss['extent_value']
        if (loss['loss_type'] == CropLossType.PARTIAL
                and limit is not None and amount is not None and amount > limit):
            return {'kind': 'loss', 'id': loss['id'], 'date': loss['date'],
                    'unit': unit, 'recorded': amount, 'proposed': limit}
    for harvest in harvests:
        limit = allocation['area_sqm']
        amount = harvest['area_sqm']
        if limit is not None and amount is not None and amount > limit:
            return {'kind': 'harvest', 'id': harvest['record_id'], 'date': harvest['date'],
                    'unit': CropLossUnit.SQUARE_METRES, 'recorded': amount, 'proposed': limit}
    return None


@dataclass(frozen=True)
class CropLayoutConsequences:
    detail: dict[str, Any]
    proof: dict[str, Any]
    conflict: dict[str, Any] | None

    @property
    def has_recorded_work(self) -> bool:
        return self.detail['recorded_work'] is not None

    def accepts(self, token: dict[str, Any] | None) -> bool:
        return token == self.proof

    def same_proposal(self, token: dict[str, Any] | None, expected: datetime) -> bool:
        """Only refresh a stale draft when the signed non-execution basis still matches."""
        if token is None or token.get('version') != expected.astimezone(UTC).isoformat():
            return False
        return all(token.get(key) == self.proof[key] for key in ('basis', 'proposal'))

    def preview(self) -> dict[str, Any]:
        return {**self.detail, 'confirmation_token': signing.dumps(self.proof, salt=_SALT)}


def read_layout_confirmation(value: str | None) -> dict[str, Any] | None:
    if not value:
        return None
    try:
        payload = signing.loads(value, salt=_SALT, max_age=24 * 60 * 60)
    except signing.BadSignature:
        return None
    return payload if isinstance(payload, dict) else None


def assess_crop_layout(
    before: PlantingPlan, proposed: PlantingPlan, old: dict[str, Any], new: dict[str, Any],
) -> CropLayoutConsequences:
    """Compare only relevant allocation estimates and actual evidence from this plan."""
    old_values = {**old, **_allocation_values(before)}
    new_values = {**new, **_allocation_values(proposed)}
    meaningful = old_values != new_values
    events = _recorded_events(before) if meaningful else []
    harvests = _harvest_records(before) if meaningful else []
    losses = _loss_records(before) if meaningful else []
    work = {
        label: {'count': len(records), 'items': records[:_FACT_SAMPLE[label]]}
        for label, records in (('events', events), ('harvests', harvests), ('losses', losses))
    } if events or harvests or losses else None
    excluded = {
        *PlantingPlan.ACTUAL_DATE_FIELDS, 'harvest_occurrence_actuals', 'updated_at', 'updated_by',
    }
    basis = {
        field.attname: getattr(before, field.attname)
        for field in before._meta.concrete_fields if field.name not in excluded
    }
    proof = {
        'version': before.updated_at.astimezone(UTC).isoformat(),
        'basis': _digest([basis, old_values]),
        'proposal': _digest([
            proposed.layout, proposed.in_row_spacing_m, proposed.row_spacing_m, new_values,
        ]),
        'work': _digest([events, harvests, losses]),
    }
    return CropLayoutConsequences(
        detail={'before_details': old_values, 'after_details': new_values, 'recorded_work': work},
        proof=proof, conflict=_incompatible_record(losses, harvests, new),
    )


def area_reduction_blocker(plan: PlantingPlan) -> str | None:
    """Why a capacity conflict must not shrink this plan's area automatically (#1519).

    Explicit rows, a placed layout and individual plants define the quantity
    themselves, and recorded work keeps the plan's history; each has its own
    checked editor. ``None`` for an ordinary area allocation without records.
    """
    if plan.is_individual:
        return 'individual'
    if plan.layout:
        return 'layout'
    if plan.row_count:
        return 'rows'
    if has_recorded_work(plan):
        return 'recorded_work'
    return None


def has_recorded_work(plan: PlantingPlan) -> bool:
    return bool(_recorded_events(plan) or _harvest_records(plan) or _loss_records(plan))
