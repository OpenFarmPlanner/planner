"""Narrower planting-plan updates for API tokens and MCP connections (#2695).

A token changes only the bed, dates, cultivation type, growing method, area and
notes of a planned plan, and only from the version it last read (``expected_updated_at``).
Plans whose quantity or history is defined elsewhere (recorded work,
individual plants, a drawn layout) are left to the app, and every refusal names
the next step. A layout in a bed can move to another bed with its plan (#3505).
The bed's free area is always enforced; crop rotation and timing findings come
back in the response and never block.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from rest_framework import serializers, status
from rest_framework.response import Response

from config.responses import api_error_response
from farm.common.serializer_fields import MeasurementField
from farm.measurements import AREA_PLACES
from farm.models import PlantingPlan
from farm.planning.crop_layout_consequences import area_reduction_blocker, has_recorded_work
from farm.services.actual_harvest import HARVEST_DATE_FIELDS
from farm.services.bed_capacity import (
    PlannedBedCapacityConflict,
    SuccessionRule,
    planned_area_shortage,
)
from farm.services.planting_plan_import.credential_rules import ROTATION_ACCEPTANCE_FIELDS

PLANTING_PLAN_UPDATE_SOURCE = 'planting_plan_update'
VERSION_FIELD = 'expected_updated_at'
CREDENTIAL_UPDATE_FIELDS = frozenset({
    'bed',
    'planting_date',
    'planned_harvest_start_date',
    'planned_harvest_end_date',
    'cultivation_type',
    'growing_method',
    'area_usage_sqm',
    'notes',
})
# Every field but the notes changes when and where the plan claims bed area.
ALLOCATION_FIELDS = CREDENTIAL_UPDATE_FIELDS - {'notes'}
_ACTUAL_DATE_FIELDS = frozenset({*PlantingPlan.ACTUAL_DATE_FIELDS, *HARVEST_DATE_FIELDS})
_IN_APP_REASONS = {
    'recorded_work': (
        'This plan has recorded work (actual dates, harvests or losses), so it is changed in '
        'the app, where those records are kept consistent. Ask the user to change it there.'
    ),
    'individual': (
        'This plan places individual plants, so it is changed in the app (Graphic). Ask the '
        'user to change it there.'
    ),
    'layout': (
        'This plan has a drawn layout, so only its bed can be changed here, and only if the '
        'layout moves along. Ask the user to change it in the app (Graphic).'
    ),
}


class PlantingPlanCredentialUpdateSerializer(serializers.Serializer):
    """The fields an API token or MCP connection may change on a planned plan (#2695)."""

    expected_updated_at = serializers.DateTimeField(
        help_text=(
            'The updated_at of the plan as last read (get_planting_plan or list_planting_plans). '
            'If the plan changed since, nothing is saved and the response (409 '
            'planting_plan_changed) carries its current state.'
        ),
    )
    bed = serializers.IntegerField(
        min_value=1, required=False,
        help_text=(
            'Move the plan to this bed of the project (bed id; suggest_beds lists them). A '
            'crop layout moves along if it fits at the same position and is free there.'
        ),
    )
    planting_date = serializers.DateField(
        required=False, help_text='New planned planting date in the bed, inside its season.',
    )
    planned_harvest_start_date = serializers.DateField(
        required=False, allow_null=True,
        help_text='Explicit planned harvest start; null restores the calculated date.',
    )
    planned_harvest_end_date = serializers.DateField(
        required=False, allow_null=True,
        help_text='Explicit planned harvest end; null restores the calculated date.',
    )
    cultivation_type = serializers.ChoiceField(
        choices=PlantingPlan.CULTIVATION_TYPE_CHOICES, required=False,
        help_text=(
            'How the plan is grown: direct sowing, own propagation or bought-in plants. A '
            'growing method of another cultivation type is cleared, unless growing_method is '
            'sent with it.'
        ),
    )
    growing_method = serializers.IntegerField(
        min_value=1, required=False, allow_null=True,
        help_text=(
            "One of the crop's growing methods (an id from effective_growing_methods of "
            "get_crop), or null for none (#2912). The plan takes the method's cultivation type "
            'and recalculates its calculated harvest dates.'
        ),
    )
    area_usage_sqm = MeasurementField(
        max_digits=18, decimal_places=AREA_PLACES, metric_places=2,
        min_value=Decimal('0.01'), required=False,
        help_text='Area of the plan in m²; it must fit the free area of the bed.',
    )
    notes = serializers.CharField(required=False, allow_blank=True, help_text='Plan notes.')

    # The body is always validated whole, also for PATCH: drf-spectacular marks a
    # PATCH body partial, which would hide that expected_updated_at is required.
    @property
    def partial(self) -> bool:
        return False

    @partial.setter
    def partial(self, value: bool) -> None:
        pass

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if not attrs.keys() & CREDENTIAL_UPDATE_FIELDS:
            raise serializers.ValidationError({
                'non_field_errors': [
                    'Send at least one field to change: '
                    f'{", ".join(sorted(CREDENTIAL_UPDATE_FIELDS))}.'
                ],
            })
        return attrs


def refused_fields_response(data: Any) -> Response | None:
    """Refuse every key outside the token allowlist instead of ignoring it."""
    if not isinstance(data, dict):
        return api_error_response(
            code='invalid_planting_plan_update',
            detail='Send a JSON object with expected_updated_at and the fields to change.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    keys = set(data) - {VERSION_FIELD}
    accepted = sorted(keys & ROTATION_ACCEPTANCE_FIELDS)
    if accepted:
        return api_error_response(
            code='rotation_conflict_accepted_not_allowed',
            detail=(
                'Accepting a crop rotation conflict is decided in the app. Remove '
                f'{", ".join(accepted)}; rotation findings are returned with the plan and do '
                'not block the change.'
            ),
            status_code=status.HTTP_400_BAD_REQUEST,
            fields=accepted,
        )
    actual = sorted(key for key in keys if key in _ACTUAL_DATE_FIELDS or key.startswith('actual_'))
    if actual:
        return api_error_response(
            code='actual_dates_not_allowed',
            detail=(
                f'Actual dates ({", ".join(actual)}) are recorded in the app. Remove them and '
                'send planned dates only.'
            ),
            status_code=status.HTTP_400_BAD_REQUEST,
            fields=actual,
        )
    unknown = sorted(keys - CREDENTIAL_UPDATE_FIELDS)
    if unknown:
        return api_error_response(
            code='field_not_allowed',
            detail=(
                f'{", ".join(unknown)} cannot be changed with an API token or MCP connection. '
                'Remove them and ask the user to change them in the app; fields you can change '
                f'here are {", ".join(sorted(CREDENTIAL_UPDATE_FIELDS))}.'
            ),
            status_code=status.HTTP_400_BAD_REQUEST,
            fields=unknown,
        )
    return None


def _moves_layout_to_another_bed(plan: PlantingPlan, changes: dict[str, Any]) -> bool:
    """The one change a bed layout can take by token: its bed, with the layout (#3505)."""
    return (
        not plan.direct_area
        and changes.keys() <= {VERSION_FIELD, 'bed', 'notes'}
        and changes.get('bed', plan.bed_id) != plan.bed_id
    )


def plan_refusal_response(plan: PlantingPlan, changes: dict[str, Any]) -> Response | None:
    """Refuse plans whose state is decided in the app, and areas that follow explicit rows."""
    blocker = 'layout' if plan.direct_area else area_reduction_blocker(plan)
    if blocker == 'layout' and _moves_layout_to_another_bed(plan, changes):
        blocker = 'recorded_work' if has_recorded_work(plan) else None
    if blocker in _IN_APP_REASONS:
        return api_error_response(
            code='planting_plan_changed_in_app_only',
            detail=_IN_APP_REASONS[blocker],
            status_code=status.HTTP_409_CONFLICT,
            reason=blocker,
        )
    if blocker == 'rows' and 'area_usage_sqm' in changes and (
        changes['area_usage_sqm'] != plan.area_usage_sqm
    ):
        return api_error_response(
            code='area_follows_rows',
            detail=(
                "This plan's area follows its explicit rows. Remove area_usage_sqm, or ask the "
                'user to change the rows in the app.'
            ),
            status_code=status.HTTP_409_CONFLICT,
        )
    return None


def placement_move_refusal_response(refusal: dict[str, Any]) -> Response:
    """A token moves a plan only together with its layout; removing it is decided in the app."""
    return api_error_response(
        code='planting_plan_changed_in_app_only',
        detail=(
            f'{refusal["detail"]} Nothing was saved. Choose another bed (suggest_beds lists '
            'them), or ask the user to move the plan in the app.'
        ),
        status_code=status.HTTP_409_CONFLICT,
        reason='layout',
        placement_code=str(refusal['code']),
    )


def stale_plan_response(current: dict[str, Any]) -> Response:
    """The plan changed after the caller read it: nothing was saved."""
    return api_error_response(
        code='planting_plan_changed',
        detail=(
            'The plan changed after you read it, so nothing was saved. Compare your change with '
            '`current`, then send it again with current.updated_at as expected_updated_at.'
        ),
        status_code=status.HTTP_409_CONFLICT,
        current=current,
    )


def capacity_conflict_response(exc: PlannedBedCapacityConflict) -> Response:
    """Bed capacity blocks a token update; the message names the next step."""
    if exc.detail.get('code') != 'bed_capacity_exceeded':
        return api_error_response(
            code=str(exc.detail.get('code')), detail=str(exc.detail.get('detail')),
            status_code=status.HTTP_409_CONFLICT, capacity=exc.capacity,
        )
    return api_error_response(
        code='bed_capacity_exceeded',
        detail=(
            'The plan does not fit the free area of the bed in its period, so nothing was '
            'saved. Check the free area with suggest_beds (exclude_plan_id = this plan) and '
            'reduce the area, or choose another bed or date.'
        ),
        status_code=status.HTTP_409_CONFLICT,
        capacity=exc.capacity,
    )


def ensure_saved_plan_fits(plan_id: int) -> None:
    """Check the stored plan with the planting-plan save rule before the commit.

    The serializer checks the proposed values; repeating the rule on the saved
    row (with its derived harvest dates) keeps a token update from ever leaving
    a bed over its free area.
    """
    plan = PlantingPlan.objects.select_related('bed', 'crop', 'project').get(pk=plan_id)
    if plan.bed is None or plan.planting_date is None or not plan.area_usage_sqm:
        return
    shortage = planned_area_shortage(plan, plan.bed, SuccessionRule.for_project(plan.project))
    if shortage is not None:
        raise PlannedBedCapacityConflict('bed_capacity_exceeded', {
            'bed_area_sqm': float(shortage.bed_area_sqm or 0),
            'used_area_sqm': float(shortage.used_area_sqm),
            'requested_area_sqm': float(plan.area_usage_sqm),
        })
