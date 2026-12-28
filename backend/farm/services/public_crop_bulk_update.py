"""Preview and apply bulk pull updates for selected project crops from the public library."""

from __future__ import annotations

import copy
import json
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from hashlib import sha256
from typing import Any
from uuid import UUID

from django.core.exceptions import ValidationError as ModelValidationError
from django.core.signing import BadSignature, Signer
from django.db import transaction
from django.utils.crypto import constant_time_compare
from rest_framework.exceptions import ValidationError as ApiValidationError

from config.languages import DEFAULT_LANGUAGE_CODE
from crops.plant_health_values import plant_health_identities
from crops.specific_properties import crop_specific_property_errors
from farm.germination import (
    REQUIREMENT_LEGACY_VALUES,
    germination_errors,
    requirement_from_legacy,
)
from farm.history.import_operations import execute_import_request
from farm.history.records import (
    _serialize_instance,
    current_revision_batch,
    revision_actor,
)
from farm.models import (
    Crop,
    CropLibraryUsageDay,
    Project,
    PublicCrop,
    PublicCropRevision,
)
from farm.services.crop_companions import (
    _RELATION_INDEX_ATTR,
    CompanionRelationIndex,
    attach_relation_index,
    entry_companions_for,
    is_kultur,
    kultur_relations,
)
from farm.services.crop_display import format_public_crop_label, resolve_crop_display_name
from farm.services.crop_inheritance import (
    GeneralCropIdentityConflict,
    GeneralCropIndex,
    build_general_crop_index,
    build_inherited_crop_values,
    get_general_crop,
    is_unset_crop_value,
    is_variety_crop,
)
from farm.services.crop_library_usage import record_crop_library_outcome
from farm.services.public_crop_values import (
    LEGACY_SEED_RATE_FIELDS as _LEGACY_SEED_RATE_FIELDS,
)
from farm.services.public_crop_values import (
    comparable_copy_fields as _comparable_copy_fields,
)
from farm.services.public_crop_values import (
    json_safe as _json_safe,
)
from farm.services.public_crop_values import (
    same_public_field_value as _same_public_field_value,
)
from farm.services.public_crop_values import (
    same_snapshot_value as _same_snapshot_value,
)
from farm.services.public_crop_values import (
    skip_legacy_seed_rate_fields as _skip_legacy_seed_rate_fields,
)
from farm.services.public_crops import (
    COMPANIONS_FIELD,
    VARIETY_ONLY_COPY_FIELDS,
    LibraryPinnedFieldsError,
    _add_companion_values,
    _companion_key,
    _compared_public_update_fields,
    _compares_companions,
    _copy_fields,
    _library_copied_fields,
    _pull_public_crop_fields,
    _record_library_crop_revision,
    _resolved_comparison_fields,
    _set_project_library_value,
    _validate_crop_identity_pull,
    effective_library_pinned_fields,
    get_library_pinned_fields,
    is_species_level_entry,
    library_pin_blocked_reason,
    library_pinnable_fields,
    library_pull_blocked_reason,
    public_crop_field_changes,
    unpublished_reason_for_status,
    validate_library_pinned_fields,
    variety_fields_left_to_general_entry,
)

MAX_BULK_LIBRARY_UPDATE_CROPS = 500
_TOKEN_SALT = 'farm.bulk-library-update.v1'
BULK_LIBRARY_UPDATE_SOURCE = 'public_library_bulk_update'

CLASSIFICATION_SAFE_UPDATE = 'safe_update'
CLASSIFICATION_SAFE_FILL = 'safe_fill'
CLASSIFICATION_PROTECTED_PIN = 'protected_pin'
CLASSIFICATION_CONFLICT = 'conflict'
# Internal only: a value the copy holds that the library never had. It is no
# incoming change, never listed and never pulled, so a library pull cannot
# clear it.
_CLASSIFICATION_LOCAL_ONLY = 'local_only'

CONFLICT_REASON_BOTH_CHANGED = 'both_changed'
CONFLICT_REASON_LOCAL_MODIFIED = 'local_modified'
CONFLICT_REASON_LOCALLY_CLEARED = 'locally_cleared'
CONFLICT_REASON_LIBRARY_REMOVED = 'library_removed'
CONFLICT_REASON_MISSING_BASELINE = 'missing_baseline'

STRATEGY_KEEP_LOCAL = 'keep_local'
STRATEGY_TAKE_LIBRARY = 'take_library'
STRATEGY_INDIVIDUAL = 'individual'
CONFLICT_STRATEGIES = (STRATEGY_KEEP_LOCAL, STRATEGY_TAKE_LIBRARY, STRATEGY_INDIVIDUAL)

DECISION_TAKE_LIBRARY = 'take_library'
DECISION_KEEP_LOCAL = 'keep_local'
DECISION_KEEP_LOCAL_AND_PIN = 'keep_local_and_pin'
GROUP_DECISIONS = (DECISION_TAKE_LIBRARY, DECISION_KEEP_LOCAL, DECISION_KEEP_LOCAL_AND_PIN)

LOGICAL_FIELD_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ('cultivation', ('cultivation_types', 'cultivation_type')),
    (
        'germination_temperature_optimal',
        ('germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c'),
    ),
    ('germination_days', ('germination_days_min', 'germination_days_max')),
    ('stratification_days', ('stratification_days_min', 'stratification_days_max')),
    (
        'stratification_temperature',
        ('stratification_temperature_min_c', 'stratification_temperature_max_c'),
    ),
    ('sowing_depth', ('sowing_depth_m', 'sowing_depth_max_m')),
    ('seed_rate', ('seed_rate_value', 'seed_rate_unit', 'seed_rate_by_cultivation')),
    ('seeding_requirement', ('seeding_requirement', 'seeding_requirement_type')),
)

_FIELD_TO_GROUP: dict[str, str] = {
    field: group_name
    for group_name, fields in LOGICAL_FIELD_GROUPS
    for field in fields
}


class BulkLibraryUpdateConflict(Exception):
    """Raised when preview state changed, selection limits are hit, or input is invalid."""

    def __init__(
        self,
        code: str,
        detail: str,
        *,
        status_code: int = 409,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code
        self.extra = extra or {}


@dataclass(frozen=True)
class BulkFieldChange:
    field: str
    local_value: Any
    public_value: Any
    baseline_value: Any
    has_baseline: bool
    pinnable: bool
    pin_blocked_reason: str | None
    local_inherited: bool
    # Why a pull of this field keeps the project's value (``PULL_BLOCKED_*``, #1252).
    pull_blocked_reason: str | None = None


@dataclass(frozen=True)
class BulkFieldGroup:
    group: str
    fields: tuple[str, ...]
    classification: str
    conflict_reason: str | None
    has_incoming_library_change: bool
    pinnable: bool
    pin_blocked_reason: str | None
    local_inherited: bool
    changes: tuple[BulkFieldChange, ...]
    local_only_fields: tuple[str, ...] = ()

    @property
    def pull_fields(self) -> tuple[str, ...]:
        """The member fields a library pull of this group writes."""
        return tuple(field for field in self.fields if field not in self.local_only_fields)

    def to_dict(self) -> dict[str, Any]:
        return {
            'group': self.group,
            'fields': list(self.fields),
            'classification': self.classification,
            'conflict_reason': self.conflict_reason,
            'pinnable': self.pinnable,
            'pin_blocked_reason': self.pin_blocked_reason,
            'local_inherited': self.local_inherited,
            'changes': [
                {
                    'field': change.field,
                    'local_value': change.local_value,
                    'public_value': change.public_value,
                    'baseline_value': change.baseline_value if change.has_baseline else None,
                    'pinnable': change.pinnable,
                    'pin_blocked_reason': change.pin_blocked_reason,
                    'pull_blocked_reason': change.pull_blocked_reason,
                    'local_inherited': change.local_inherited,
                }
                for change in self.changes
            ],
        }


@dataclass(frozen=True)
class BulkCropPlanItem:
    crop_id: int
    crop: Crop | None
    public_crop: PublicCrop | None
    crop_name: str
    variety: str
    is_variety: bool
    parent_crop_id: int | None
    status: str
    unavailable_reason: str | None
    error_code: str | None
    public_crop_id: int | None
    public_crop_name: str | None
    local_version: int | None
    public_version: int | None
    has_trusted_baseline: bool
    inherits_from_parent_update: bool
    groups: tuple[BulkFieldGroup, ...]

    @property
    def safe_update_count(self) -> int:
        return sum(g.classification == CLASSIFICATION_SAFE_UPDATE for g in self.groups)

    @property
    def safe_fill_count(self) -> int:
        return sum(g.classification == CLASSIFICATION_SAFE_FILL for g in self.groups)

    @property
    def protected_pin_count(self) -> int:
        return sum(g.classification == CLASSIFICATION_PROTECTED_PIN for g in self.groups)

    @property
    def conflict_count(self) -> int:
        return sum(g.classification == CLASSIFICATION_CONFLICT for g in self.groups)

    def to_dict(self) -> dict[str, Any]:
        return {
            'crop_id': self.crop_id,
            'crop_name': self.crop_name,
            'variety': self.variety,
            'is_variety': self.is_variety,
            'parent_crop_id': self.parent_crop_id,
            'status': self.status,
            'unavailable_reason': self.unavailable_reason,
            'error_code': self.error_code,
            'public_crop_id': self.public_crop_id,
            'public_crop_name': self.public_crop_name,
            'local_version': self.local_version,
            'public_version': self.public_version,
            'has_trusted_baseline': self.has_trusted_baseline,
            'inherits_from_parent_update': self.inherits_from_parent_update,
            'safe_update_count': self.safe_update_count,
            'safe_fill_count': self.safe_fill_count,
            'protected_pin_count': self.protected_pin_count,
            'conflict_count': self.conflict_count,
            'groups': [group.to_dict() for group in self.groups],
        }


@dataclass(frozen=True)
class BulkLibraryUpdatePlan:
    preview_token: str
    items: tuple[BulkCropPlanItem, ...]
    general_index: GeneralCropIndex

    def summary(self) -> dict[str, int]:
        eligible = [item for item in self.items if item.status == 'eligible']
        return {
            'selected_count': len(self.items),
            'eligible_count': len(eligible),
            'up_to_date_count': sum(item.status == 'up_to_date' for item in self.items),
            'rejected_count': sum(item.status == 'rejected' for item in self.items),
            'unlinked_count': sum(item.status == 'unlinked' for item in self.items),
            'unavailable_count': sum(item.status == 'unavailable' for item in self.items),
            'error_count': sum(item.status == 'error' for item in self.items),
            'safe_update_count': sum(item.safe_update_count for item in eligible),
            'safe_fill_count': sum(item.safe_fill_count for item in eligible),
            'protected_pin_count': sum(item.protected_pin_count for item in eligible),
            'conflict_count': sum(item.conflict_count for item in eligible),
            'crops_with_conflicts_count': sum(item.conflict_count > 0 for item in eligible),
        }

    def to_preview_dict(self) -> dict[str, Any]:
        return {
            'preview_token': self.preview_token,
            'summary': self.summary(),
            'items': [item.to_dict() for item in self.items],
        }


def _deduplicate_ids(crop_ids: Sequence[int]) -> tuple[int, ...]:
    seen: set[int] = set()
    ordered: list[int] = []
    for crop_id in crop_ids:
        if crop_id not in seen:
            seen.add(crop_id)
            ordered.append(crop_id)
    if not ordered:
        raise BulkLibraryUpdateConflict(
            'bulk_library_update_empty_selection',
            'Select at least one crop to update.',
            status_code=400,
        )
    if len(ordered) > MAX_BULK_LIBRARY_UPDATE_CROPS:
        raise BulkLibraryUpdateConflict(
            'bulk_library_update_limit',
            f'Select at most {MAX_BULK_LIBRARY_UPDATE_CROPS} crops at once.',
            status_code=400,
        )
    return tuple(ordered)


def _group_name_for_field(field: str) -> str:
    return _FIELD_TO_GROUP.get(field, field)


def _is_empty_effective_value(field: str, value: Any) -> bool:
    if field == 'plant_health':
        return not plant_health_identities(value)
    if field == COMPANIONS_FIELD:
        return not value
    return is_unset_crop_value(value)


def _baseline_value_for_field(
    baseline: Mapping[str, Any] | None,
    field: str,
    crop: Crop,
) -> tuple[bool, Any]:
    """Return ``(has_trusted_baseline, value)`` for one field from a revision snapshot."""
    if baseline is None:
        return False, None
    if field in baseline:
        value = baseline[field]
        if field == COMPANIONS_FIELD:
            return True, entry_companions_for(crop, value)
        return True, value
    if field in REQUIREMENT_LEGACY_VALUES and 'germination_types' in baseline:
        legacy = baseline.get('germination_types') or []
        if isinstance(legacy, list):
            flags = [kind for kind in REQUIREMENT_LEGACY_VALUES[field].values() if kind in legacy]
            if len(flags) <= 1:
                return True, requirement_from_legacy(
                    legacy,
                    field,
                    override_missing=bool(legacy and crop.variety and crop.crop_species_id),
                )
    return False, None


def _same_as_baseline(field: str, value: Any, baseline_value: Any, crop: Crop) -> bool:
    if field == COMPANIONS_FIELD:
        return _companion_key(value) == _companion_key(baseline_value)
    return _same_snapshot_value(_json_safe(value), baseline_value, field=field)


def _normalize_baseline_snapshot(baseline: Mapping[str, Any] | None) -> dict[str, Any] | None:
    if baseline is None:
        return None
    normalized = dict(baseline)
    if normalized.get('seed_rate_value') is None and not normalized.get('seed_rate_by_cultivation'):
        if 'seed_rate_unit' in normalized:
            normalized['seed_rate_unit'] = None
    return normalized


def _skip_derived_germination_types(field: str, local_value: Any, public_value: Any) -> bool:
    if field != 'germination_types':
        return False
    return not any(
        sum(kind in (value or []) for kind in axis.values()) > 1
        for value in (local_value, public_value)
        for axis in REQUIREMENT_LEGACY_VALUES.values()
    )


def _eligible_compared_fields(
    crop: Crop,
    public_crop: PublicCrop,
    index: GeneralCropIndex,
    *,
    include_pinned: bool,
) -> list[str]:
    left_to_general = variety_fields_left_to_general_entry(crop, public_crop, index)
    fields = [
        field for field in _compared_public_update_fields(crop, include_pinned=include_pinned)
        if field not in left_to_general
    ]
    if is_species_level_entry(public_crop):
        fields = [
            field for field in fields
            if field != 'variety' and field not in VARIETY_ONLY_COPY_FIELDS
        ]
    if COMPANIONS_FIELD in fields and not _compares_companions(crop, public_crop):
        fields = [field for field in fields if field != COMPANIONS_FIELD]
    return fields


def _classify_library_empty(
    *, field: str, has_baseline: bool, baseline_value: Any
) -> tuple[str, str | None, bool]:
    """Classify a local value whose library counterpart is empty."""
    if not has_baseline:
        return CLASSIFICATION_CONFLICT, CONFLICT_REASON_MISSING_BASELINE, True
    if _is_empty_effective_value(field, baseline_value):
        # The library never had a value here: nothing was removed.
        return _CLASSIFICATION_LOCAL_ONLY, None, False
    return CLASSIFICATION_CONFLICT, CONFLICT_REASON_LIBRARY_REMOVED, True


def _classify_field_difference(
    *,
    field: str,
    local_value: Any,
    public_value: Any,
    has_baseline: bool,
    baseline_value: Any,
    crop: Crop,
) -> tuple[str, str | None, bool]:
    """Return ``(classification, conflict_reason, has_incoming_library_change)``."""
    local_empty = _is_empty_effective_value(field, local_value)
    remote_empty = _is_empty_effective_value(field, public_value)

    if remote_empty and not local_empty:
        return _classify_library_empty(
            field=field, has_baseline=has_baseline, baseline_value=baseline_value
        )

    if local_empty and not remote_empty:
        if has_baseline:
            if _is_empty_effective_value(field, baseline_value):
                return CLASSIFICATION_SAFE_FILL, None, True
            return CLASSIFICATION_CONFLICT, CONFLICT_REASON_LOCALLY_CLEARED, True
        if not crop.is_modified_from_source:
            return CLASSIFICATION_SAFE_FILL, None, True
        return CLASSIFICATION_CONFLICT, CONFLICT_REASON_MISSING_BASELINE, True

    if has_baseline:
        local_matches = _same_as_baseline(field, local_value, baseline_value, crop)
        remote_matches = _same_as_baseline(field, public_value, baseline_value, crop)
        if local_matches and not remote_matches:
            return CLASSIFICATION_SAFE_UPDATE, None, True
        if remote_matches:
            return CLASSIFICATION_CONFLICT, CONFLICT_REASON_LOCAL_MODIFIED, False
        return CLASSIFICATION_CONFLICT, CONFLICT_REASON_BOTH_CHANGED, True

    return CLASSIFICATION_CONFLICT, CONFLICT_REASON_MISSING_BASELINE, True


def _own_comparison_value(
    *,
    field: str,
    local_value: Any,
    inherited: Collection[str],
    has_baseline: bool,
    baseline_value: Any,
) -> Any:
    """The local value to classify: empty when it is only inherited and unchanged.

    A Sorte that stores no own value shows its Kultur's value. When the trusted
    baseline was empty as well, the Sorte did not change this field locally, so
    an incoming library value fills it instead of conflicting with the
    inherited one. Without a baseline, or after a local clearing, the resolved
    value keeps the existing conservative classification.
    """
    if (
        field in inherited
        and has_baseline
        and _is_empty_effective_value(field, baseline_value)
    ):
        return None
    return local_value


def _pick_conflict_reason(reasons: Sequence[str | None]) -> str:
    priority = (
        CONFLICT_REASON_MISSING_BASELINE,
        CONFLICT_REASON_LIBRARY_REMOVED,
        CONFLICT_REASON_LOCALLY_CLEARED,
        CONFLICT_REASON_BOTH_CHANGED,
        CONFLICT_REASON_LOCAL_MODIFIED,
    )
    present = {reason for reason in reasons if reason}
    for candidate in priority:
        if candidate in present:
            return candidate
    return CONFLICT_REASON_BOTH_CHANGED


def _group_compared_fields(
    all_fields: Sequence[str],
    local: Mapping[str, Any],
    remote: Mapping[str, Any],
    *,
    explicit_pins: Collection[str] = (),
) -> list[tuple[str, list[str]]]:
    grouped: list[tuple[str, list[str]]] = []
    seen: dict[str, list[str]] = {}
    skip_legacy_seed_rate = _skip_legacy_seed_rate_fields(local, remote)
    for field in all_fields:
        if _skip_derived_germination_types(field, local[field], remote[field]):
            continue
        if (
            skip_legacy_seed_rate
            and field in _LEGACY_SEED_RATE_FIELDS
            and field not in explicit_pins
        ):
            continue
        group_name = _group_name_for_field(field)
        if group_name not in seen:
            seen[group_name] = []
            grouped.append((group_name, seen[group_name]))
        seen[group_name].append(field)
    return grouped


def _pinned_group_library_moved(
    *,
    crop: Crop,
    member_fields: Sequence[str],
    remote: Mapping[str, Any],
    normalized_baseline: Mapping[str, Any] | None,
) -> bool:
    if normalized_baseline is None:
        return False
    for field in member_fields:
        has_b, b_val = _baseline_value_for_field(normalized_baseline, field, crop)
        if has_b and not _same_as_baseline(field, remote[field], b_val, crop):
            return True
    return False


def _evaluate_pinned_group(
    *,
    crop: Crop,
    group_name: str,
    member_fields: Sequence[str],
    differing_fields: Sequence[str],
    local: Mapping[str, Any],
    remote: Mapping[str, Any],
    normalized_baseline: Mapping[str, Any] | None,
    inherited: set[str],
) -> BulkFieldGroup | None:
    library_moved = _pinned_group_library_moved(
        crop=crop,
        member_fields=member_fields,
        remote=remote,
        normalized_baseline=normalized_baseline,
    )
    if not differing_fields and not library_moved:
        return None
    changes = tuple(
        _build_field_change(
            crop=crop,
            field=field,
            local_value=local[field],
            public_value=remote[field],
            baseline=normalized_baseline,
            inherited=inherited,
        )
        for field in member_fields
    )
    return BulkFieldGroup(
        group=group_name,
        fields=tuple(member_fields),
        classification=CLASSIFICATION_PROTECTED_PIN,
        conflict_reason=None,
        has_incoming_library_change=library_moved,
        pinnable=False,
        pin_blocked_reason=None,
        local_inherited=any(field in inherited for field in member_fields),
        changes=changes,
    )


def _evaluate_unpinned_group(
    *,
    crop: Crop,
    group_name: str,
    member_fields: Sequence[str],
    differing_fields: Sequence[str],
    local: Mapping[str, Any],
    remote: Mapping[str, Any],
    normalized_baseline: Mapping[str, Any] | None,
    inherited: set[str],
) -> tuple[BulkFieldGroup | None, bool]:
    """Classify one unpinned group; ``None`` when it differs only by local-only values."""
    own_local = dict(local)
    field_results: list[tuple[str, str | None, bool]] = []
    local_only_fields: list[str] = []
    for field in differing_fields:
        has_b, b_val = _baseline_value_for_field(normalized_baseline, field, crop)
        own_local[field] = _own_comparison_value(
            field=field,
            local_value=local[field],
            inherited=inherited,
            has_baseline=has_b,
            baseline_value=b_val,
        )
        result = _classify_field_difference(
            field=field,
            local_value=own_local[field],
            public_value=remote[field],
            has_baseline=has_b,
            baseline_value=b_val,
            crop=crop,
        )
        if result[0] == _CLASSIFICATION_LOCAL_ONLY:
            local_only_fields.append(field)
        else:
            field_results.append(result)

    if not field_results:
        return None, False

    classifications = [result[0] for result in field_results]
    reasons = [result[1] for result in field_results]
    group_incoming = any(result[2] for result in field_results)

    if CLASSIFICATION_CONFLICT in classifications:
        group_classification = CLASSIFICATION_CONFLICT
        conflict_reason: str | None = _pick_conflict_reason(reasons)
    elif all(
        _is_empty_effective_value(field, own_local[field])
        for field in member_fields
        if field not in local_only_fields
    ):
        group_classification = CLASSIFICATION_SAFE_FILL
        conflict_reason = None
    else:
        group_classification = CLASSIFICATION_SAFE_UPDATE
        conflict_reason = None

    changes = tuple(
        _build_field_change(
            crop=crop,
            field=field,
            local_value=local[field],
            public_value=remote[field],
            baseline=normalized_baseline,
            inherited=inherited,
        )
        for field in member_fields
    )
    group_pinnable = any(change.pinnable for change in changes)
    blocked_reasons = [
        change.pin_blocked_reason for change in changes if change.pin_blocked_reason
    ]
    group_pin_blocked = None if group_pinnable else (
        blocked_reasons[0] if blocked_reasons else None
    )

    return BulkFieldGroup(
        group=group_name,
        fields=tuple(member_fields),
        classification=group_classification,
        conflict_reason=conflict_reason,
        has_incoming_library_change=group_incoming,
        pinnable=group_pinnable,
        pin_blocked_reason=group_pin_blocked,
        local_inherited=any(field in inherited for field in member_fields),
        changes=changes,
        local_only_fields=tuple(local_only_fields),
    ), group_incoming


def _evaluate_crop_groups(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    baseline: Mapping[str, Any] | None,
    index: GeneralCropIndex,
) -> tuple[list[BulkFieldGroup], bool]:
    """Classify all differing logical field groups for one linked crop.

    Returns ``(groups, has_actionable_incoming_change)``.
    """
    normalized_baseline = _normalize_baseline_snapshot(baseline)
    local = _comparable_copy_fields(_resolved_comparison_fields(crop, index))
    remote = _comparable_copy_fields(_copy_fields(public_crop))
    all_fields = _eligible_compared_fields(crop, public_crop, index, include_pinned=True)
    if COMPANIONS_FIELD in all_fields:
        _add_companion_values(local, remote, crop, public_crop)

    pinned = effective_library_pinned_fields(crop)
    explicit_pins = get_library_pinned_fields(crop)
    inherited = set(build_inherited_crop_values(crop, index))
    groups: list[BulkFieldGroup] = []
    has_actionable_incoming = False

    for group_name, member_fields in _group_compared_fields(
        all_fields, local, remote, explicit_pins=explicit_pins,
    ):
        differing_fields = [
            field for field in member_fields
            if not _same_public_field_value(field, local[field], remote[field])
        ]
        if any(field in pinned for field in member_fields):
            pinned_group = _evaluate_pinned_group(
                crop=crop,
                group_name=group_name,
                member_fields=member_fields,
                differing_fields=differing_fields,
                local=local,
                remote=remote,
                normalized_baseline=normalized_baseline,
                inherited=inherited,
            )
            if pinned_group is not None:
                groups.append(pinned_group)
            continue
        if not differing_fields:
            continue
        group, incoming = _evaluate_unpinned_group(
            crop=crop,
            group_name=group_name,
            member_fields=member_fields,
            differing_fields=differing_fields,
            local=local,
            remote=remote,
            normalized_baseline=normalized_baseline,
            inherited=inherited,
        )
        if incoming:
            has_actionable_incoming = True
        if group is not None:
            groups.append(group)

    return groups, has_actionable_incoming


def _build_field_change(
    *,
    crop: Crop,
    field: str,
    local_value: Any,
    public_value: Any,
    baseline: Mapping[str, Any] | None,
    inherited: set[str],
) -> BulkFieldChange:
    has_baseline, baseline_value = _baseline_value_for_field(baseline, field, crop)
    pin_blocked = library_pin_blocked_reason(crop, field, local_value)
    return BulkFieldChange(
        field=field,
        local_value=_json_safe(local_value),
        public_value=_json_safe(public_value),
        baseline_value=_json_safe(baseline_value) if has_baseline else None,
        has_baseline=has_baseline,
        pinnable=pin_blocked is None,
        pin_blocked_reason=pin_blocked,
        local_inherited=field in inherited,
        pull_blocked_reason=library_pull_blocked_reason(crop, field, public_value),
    )


def _companion_fingerprint(crop: Crop) -> list[tuple[Any, ...]]:
    if not is_kultur(crop):
        return []
    items = []
    for relation in kultur_relations(crop):
        items.append((
            relation.pk,
            relation.crop_id,
            relation.companion_crop_id,
            relation.companion_species_id,
            relation.companion_family_id,
            relation.companion_text,
            relation.kind,
            relation.reason,
            relation.notes,
        ))
    items.sort()
    return items


def _build_preview_token(
    *,
    project_id: int,
    actor_id: int,
    crop_ids: tuple[int, ...],
    crops_by_id: Mapping[int, Crop],
    general_index: GeneralCropIndex,
) -> str:
    crop_state = []
    public_state_by_id: dict[int, tuple[Any, ...]] = {}
    unselected_parents: dict[int, str] = {}

    for crop_id in sorted(crop_ids):
        crop = crops_by_id.get(crop_id)
        if crop is None:
            crop_state.append((crop_id, None))
            continue
        crop_state.append((
            crop.pk,
            crop.updated_at.isoformat(),
            crop.source_public_crop_id,
            crop.source_public_version,
            crop.rejected_public_version,
            crop.is_modified_from_source,
            sorted(get_library_pinned_fields(crop)),
            _companion_fingerprint(crop),
        ))
        pub = crop.source_public_crop
        if pub is not None and pub.pk not in public_state_by_id:
            public_state_by_id[pub.pk] = (
                pub.pk,
                pub.version,
                pub.status,
                pub.crop_species.status if pub.crop_species_id else None,
            )
        parent = get_general_crop(crop, general_index)
        if parent is not None and parent.pk not in crops_by_id:
            unselected_parents[parent.pk] = parent.updated_at.isoformat()

    payload = [
        project_id,
        actor_id,
        list(crop_ids),
        crop_state,
        [public_state_by_id[pk] for pk in sorted(public_state_by_id)],
        [[pk, unselected_parents[pk]] for pk in sorted(unselected_parents)],
    ]
    digest = sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return Signer(salt=_TOKEN_SALT).sign(digest)


def _load_baselines(crops: Sequence[Crop]) -> dict[tuple[int, int], dict[str, Any]]:
    pairs = {
        (crop.source_public_crop_id, crop.source_public_version)
        for crop in crops
        if crop.source_public_crop_id is not None and crop.source_public_version is not None
    }
    if not pairs:
        return {}
    public_ids = {pair[0] for pair in pairs}
    versions = {pair[1] for pair in pairs}
    rows = PublicCropRevision.objects.filter(
        public_crop_id__in=public_ids,
        version__in=versions,
    ).values_list('public_crop_id', 'version', 'snapshot')
    return {
        (public_crop_id, version): snapshot
        for public_crop_id, version, snapshot in rows
        if (public_crop_id, version) in pairs and isinstance(snapshot, dict)
    }


def _simulate_parent_safe_updates(
    parent: Crop,
    public_crop: PublicCrop,
    groups: Sequence[BulkFieldGroup],
    simulated_index: GeneralCropIndex,
) -> None:
    if not parent.crop_species_id:
        return
    safe_fields = [
        field
        for group in groups
        if group.classification in (CLASSIFICATION_SAFE_UPDATE, CLASSIFICATION_SAFE_FILL)
        for field in group.pull_fields
        if field != COMPANIONS_FIELD
    ]
    if not safe_fields:
        return
    parent_copy = copy.copy(parent)
    remote = _copy_fields(public_crop)
    for field in safe_fields:
        _set_project_library_value(parent_copy, field, remote[field], index=simulated_index)
    simulated_index[parent.crop_species_id] = parent_copy


def _unavailable_reason(public_crop: PublicCrop) -> str | None:
    reason = unpublished_reason_for_status(public_crop.status)
    if reason is None and public_crop.status != PublicCrop.STATUS_PUBLISHED:
        reason = 'entry_unpublished'
    if (
        reason is None
        and public_crop.crop_species_id
        and public_crop.crop_species.is_pending
    ):
        reason = 'crop_species_pending'
    return reason


def _plan_item(
    *,
    crop: Crop,
    display_name: str,
    parent: Crop | None,
    status: str,
    public_crop: PublicCrop | None = None,
    public_crop_name: str | None = None,
    unavailable_reason: str | None = None,
    has_trusted_baseline: bool = False,
    inherits_from_parent_update: bool = False,
    groups: Sequence[BulkFieldGroup] = (),
) -> BulkCropPlanItem:
    return BulkCropPlanItem(
        crop_id=crop.pk,
        crop=crop,
        public_crop=public_crop,
        crop_name=display_name,
        variety=(crop.variety or '').strip(),
        is_variety=is_variety_crop(crop),
        parent_crop_id=parent.pk if parent else None,
        status=status,
        unavailable_reason=unavailable_reason,
        error_code=None,
        public_crop_id=public_crop.pk if public_crop is not None else None,
        public_crop_name=public_crop_name if public_crop is not None else None,
        local_version=crop.source_public_version if public_crop is not None else None,
        public_version=public_crop.version if public_crop is not None else None,
        has_trusted_baseline=has_trusted_baseline,
        inherits_from_parent_update=inherits_from_parent_update,
        groups=tuple(groups),
    )


def _evaluate_crop_plan_item(
    *,
    crop: Crop,
    display_name: str,
    public_crop_name: str | None,
    general_index: GeneralCropIndex,
    simulated_index: GeneralCropIndex,
    eligible_parent_species: set[int],
    baselines: Mapping[tuple[int, int], dict[str, Any]],
) -> BulkCropPlanItem:
    is_variety = is_variety_crop(crop)
    parent = get_general_crop(crop, general_index) if is_variety else None
    public_crop = crop.source_public_crop
    if public_crop is None:
        return _plan_item(crop=crop, display_name=display_name, parent=parent, status='unlinked')

    unavailable = _unavailable_reason(public_crop)
    if unavailable is not None:
        return _plan_item(
            crop=crop,
            display_name=display_name,
            parent=parent,
            status='unavailable',
            public_crop=public_crop,
            public_crop_name=public_crop_name,
            unavailable_reason=unavailable,
        )

    if crop.source_public_version == public_crop.version:
        return _plan_item(
            crop=crop,
            display_name=display_name,
            parent=parent,
            status='up_to_date',
            public_crop=public_crop,
            public_crop_name=public_crop_name,
            has_trusted_baseline=True,
        )

    baseline = (
        baselines.get((public_crop.pk, crop.source_public_version))
        if crop.source_public_version is not None
        else None
    )
    raw_changes = public_crop_field_changes(crop, public_crop, general_index)
    if crop.rejected_public_version == public_crop.version and raw_changes:
        return _plan_item(
            crop=crop,
            display_name=display_name,
            parent=parent,
            status='rejected',
            public_crop=public_crop,
            public_crop_name=public_crop_name,
            has_trusted_baseline=baseline is not None,
        )

    active_index = simulated_index if is_variety else general_index
    groups, has_actionable_incoming = _evaluate_crop_groups(
        crop=crop,
        public_crop=public_crop,
        baseline=baseline,
        index=active_index,
    )
    inherits_from_parent = bool(
        is_variety
        and crop.crop_species_id in eligible_parent_species
        and raw_changes
        and not has_actionable_incoming
        and not any(g.classification != CLASSIFICATION_PROTECTED_PIN for g in groups)
    )
    if not has_actionable_incoming and not inherits_from_parent:
        return _plan_item(
            crop=crop,
            display_name=display_name,
            parent=parent,
            status='up_to_date',
            public_crop=public_crop,
            public_crop_name=public_crop_name,
            has_trusted_baseline=baseline is not None,
        )

    if not is_variety and crop.crop_species_id:
        eligible_parent_species.add(crop.crop_species_id)
        _simulate_parent_safe_updates(crop, public_crop, groups, simulated_index)

    return _plan_item(
        crop=crop,
        display_name=display_name,
        parent=parent,
        status='eligible',
        public_crop=public_crop,
        public_crop_name=public_crop_name,
        has_trusted_baseline=baseline is not None,
        inherits_from_parent_update=inherits_from_parent,
        groups=groups,
    )


def _missing_plan_item(crop_id: int) -> BulkCropPlanItem:
    return BulkCropPlanItem(
        crop_id=crop_id,
        crop=None,
        public_crop=None,
        crop_name='',
        variety='',
        is_variety=False,
        parent_crop_id=None,
        status='error',
        unavailable_reason=None,
        error_code='crop_not_found',
        public_crop_id=None,
        public_crop_name=None,
        local_version=None,
        public_version=None,
        has_trusted_baseline=False,
        inherits_from_parent_update=False,
        groups=(),
    )


def _build_plan(
    *,
    project: Project,
    actor_id: int,
    crop_ids: tuple[int, ...],
    language_code: str,
    crops_by_id: dict[int, Crop],
) -> BulkLibraryUpdatePlan:
    crops = list(crops_by_id.values())
    general_index = build_general_crop_index(project.pk)
    relation_index = CompanionRelationIndex(project.pk)
    for crop in crops:
        attach_relation_index(crop, relation_index)

    baselines = _load_baselines(crops)
    names = {
        crop.pk: resolve_crop_display_name(crop, language_code, project.region)[0] or crop.name
        for crop in crops
    }
    public_names = {
        crop.pk: format_public_crop_label(crop.source_public_crop, language_code, project.region)
        or None
        for crop in crops
        if crop.source_public_crop_id
    }
    preview_token = _build_preview_token(
        project_id=project.pk,
        actor_id=actor_id,
        crop_ids=crop_ids,
        crops_by_id=crops_by_id,
        general_index=general_index,
    )

    # Evaluate general crops first so varieties in the same selection see
    # parent safe updates instead of double-counting or freezing inherited values.
    simulated_index: GeneralCropIndex = {
        species_id: copy.copy(general) for species_id, general in general_index.items()
    }
    eligible_parent_species: set[int] = set()
    general_crops = [crop for crop in crops if not is_variety_crop(crop)]
    variety_crops = [crop for crop in crops if is_variety_crop(crop)]
    items_by_id = {
        crop.pk: _evaluate_crop_plan_item(
            crop=crop,
            display_name=names.get(crop.pk, crop.name),
            public_crop_name=public_names.get(crop.pk),
            general_index=general_index,
            simulated_index=simulated_index,
            eligible_parent_species=eligible_parent_species,
            baselines=baselines,
        )
        for crop in [*general_crops, *variety_crops]
    }
    ordered_items = [
        items_by_id[crop_id] if crop_id in items_by_id else _missing_plan_item(crop_id)
        for crop_id in crop_ids
    ]
    return BulkLibraryUpdatePlan(
        preview_token=preview_token,
        items=tuple(ordered_items),
        general_index=general_index,
    )


def _fetch_selected_crops(project: Project, crop_ids: tuple[int, ...]) -> dict[int, Crop]:
    rows = (
        Crop.objects.filter(project=project, pk__in=crop_ids)
        .select_related(
            'crop_species',
            'crop_family',
            'source_public_crop',
            'source_public_crop__crop_species',
            'source_public_crop__crop_family',
        )
        .prefetch_related(
            'crop_species__translations',
            'source_public_crop__crop_species__translations',
        )
        .order_by('pk')
    )
    return {crop.pk: crop for crop in rows}


def preview_bulk_library_update(
    *,
    project: Project,
    actor_id: int,
    crop_ids: Sequence[int],
    language_code: str = DEFAULT_LANGUAGE_CODE,
) -> dict[str, Any]:
    """Read-only preview of bulk updates from linked public crop-library entries."""
    deduped_ids = _deduplicate_ids(crop_ids)
    crops_by_id = _fetch_selected_crops(project, deduped_ids)
    plan = _build_plan(
        project=project,
        actor_id=actor_id,
        crop_ids=deduped_ids,
        language_code=language_code,
        crops_by_id=crops_by_id,
    )
    return plan.to_preview_dict()


def _normalize_decisions(
    raw_decisions: Sequence[Mapping[str, Any]],
) -> dict[int, dict[str, str]]:
    normalized: dict[int, dict[str, str]] = {}
    for entry in raw_decisions:
        crop_id = entry['crop_id']
        if crop_id in normalized:
            raise BulkLibraryUpdateConflict(
                'bulk_library_update_invalid_decisions',
                'Each crop may appear only once in decisions.',
                status_code=400,
            )
        groups = entry.get('groups') or {}
        normalized[crop_id] = {str(group): str(choice) for group, choice in groups.items()}
    return normalized


def _validate_individual_decisions(
    plan: BulkLibraryUpdatePlan,
    decisions: Mapping[int, Mapping[str, str]],
) -> None:
    items_by_id = {item.crop_id: item for item in plan.items if item.status == 'eligible'}
    for crop_id, group_choices in decisions.items():
        item = items_by_id.get(crop_id)
        if item is None:
            raise BulkLibraryUpdateConflict(
                'bulk_library_update_invalid_decisions',
                'Decisions may only reference eligible crops in this preview.',
                status_code=400,
            )
        conflict_groups = {
            group.group: group
            for group in item.groups
            if group.classification == CLASSIFICATION_CONFLICT
        }
        for group_name, choice in group_choices.items():
            if choice not in GROUP_DECISIONS:
                raise BulkLibraryUpdateConflict(
                    'bulk_library_update_invalid_decisions',
                    'Unsupported conflict decision.',
                    status_code=400,
                )
            group = conflict_groups.get(group_name)
            if group is None:
                raise BulkLibraryUpdateConflict(
                    'bulk_library_update_invalid_decisions',
                    f'Group {group_name} is not a reviewable conflict on crop {crop_id}.',
                    status_code=400,
                )
            if choice == DECISION_KEEP_LOCAL_AND_PIN and not group.pinnable:
                code = (
                    'library_pin_field_empty'
                    if group.pin_blocked_reason == 'empty'
                    else 'library_pin_field_not_allowed'
                )
                raise BulkLibraryUpdateConflict(
                    code,
                    'This value cannot be pinned locally.',
                    status_code=400,
                    extra={'fields': list(group.fields), 'crop_id': crop_id},
                )


def _request_fingerprint(
    *,
    project_id: int,
    preview_token: str,
    conflict_strategy: str,
    decisions: Mapping[int, Mapping[str, str]],
) -> str:
    canonical_decisions = [
        [crop_id, sorted(group_choices.items())]
        for crop_id, group_choices in sorted(decisions.items())
    ]
    payload = [project_id, preview_token, conflict_strategy, canonical_decisions]
    return sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def _resolve_crop_group_actions(
    *,
    item: BulkCropPlanItem,
    conflict_strategy: str,
    decisions: Mapping[int, Mapping[str, str]],
) -> tuple[list[BulkFieldGroup], list[BulkFieldGroup], list[BulkFieldGroup], list[BulkFieldGroup]]:
    """Return ``(pull_groups, keep_local_groups, pin_groups, protected_pin_groups)``."""
    pull_groups: list[BulkFieldGroup] = []
    keep_local_groups: list[BulkFieldGroup] = []
    pin_groups: list[BulkFieldGroup] = []
    protected_pin_groups: list[BulkFieldGroup] = []
    crop_decisions = decisions.get(item.crop_id, {})

    for group in item.groups:
        if group.classification == CLASSIFICATION_PROTECTED_PIN:
            protected_pin_groups.append(group)
        elif group.classification in (CLASSIFICATION_SAFE_UPDATE, CLASSIFICATION_SAFE_FILL):
            pull_groups.append(group)
        elif group.classification == CLASSIFICATION_CONFLICT:
            if conflict_strategy == STRATEGY_TAKE_LIBRARY:
                pull_groups.append(group)
            elif conflict_strategy == STRATEGY_INDIVIDUAL:
                choice = crop_decisions.get(group.group, DECISION_KEEP_LOCAL)
                if choice == DECISION_TAKE_LIBRARY:
                    pull_groups.append(group)
                elif choice == DECISION_KEEP_LOCAL_AND_PIN:
                    pin_groups.append(group)
                else:
                    keep_local_groups.append(group)
            else:
                keep_local_groups.append(group)

    return pull_groups, keep_local_groups, pin_groups, protected_pin_groups


def _pinnable_fields_for_group(crop: Crop, group: BulkFieldGroup) -> list[str]:
    allowed = set(library_pinnable_fields(crop))
    return [
        change.field
        for change in group.changes
        if change.pinnable and change.field in allowed
    ]


def _detach_relation_index(crop: Crop) -> None:
    if hasattr(crop, _RELATION_INDEX_ATTR):
        delattr(crop, _RELATION_INDEX_ATTR)


def _write_single_crop_update(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    pull_fields: Sequence[str],
    previous_pins: set[str],
    next_pins: set[str],
    pins_changed: bool,
    should_advance_version: bool,
    general_index: GeneralCropIndex,
    user: Any,
) -> None:
    with transaction.atomic():
        before = _serialize_instance(crop)
        validate_library_pinned_fields(
            crop,
            sorted(next_pins),
            previous_fields=sorted(previous_pins),
            is_linked=True,
        )
        crop.library_pinned_fields = sorted(next_pins)
        if pull_fields:
            _validate_crop_identity_pull(crop, public_crop, pull_fields)
        pulled = (
            _pull_public_crop_fields(
                crop=crop,
                public_crop=public_crop,
                fields=pull_fields,
                index=general_index,
            )
            if pull_fields
            else []
        )
        if should_advance_version:
            crop.source_public_version = public_crop.version
            crop.rejected_public_version = None
        spec_errors = crop_specific_property_errors(crop)
        if spec_errors:
            raise ApiValidationError(spec_errors)
        germ_errors = germination_errors(crop)
        if germ_errors:
            raise ApiValidationError(germ_errors)

        if not (pulled or pins_changed or should_advance_version):
            return
        crop.save(record_history=False)
        is_modified = bool(public_crop_field_changes(crop, public_crop, general_index))
        Crop.objects.filter(pk=crop.pk).update(is_modified_from_source=is_modified)
        crop.is_modified_from_source = is_modified
        changed = _record_library_crop_revision(crop, before, force=True)
        applied_fields = _library_copied_fields(
            {field: True for field in pulled},
        ).intersection(changed)
        if user and (applied_fields or COMPANIONS_FIELD in pulled):
            record_crop_library_outcome(
                crop.project_id, CropLibraryUsageDay.Kind.LINKED_UPDATE,
            )


def _crop_outcome(
    item: BulkCropPlanItem,
    *,
    status: str,
    reason: str | None,
    applied_groups: Sequence[str] = (),
    kept_local_groups: Sequence[str] = (),
    pinned_groups: Sequence[str] = (),
    protected_pin_groups: Sequence[str] = (),
    remaining_conflict_count: int = 0,
    blocked_fields: Sequence[str] = (),
) -> dict[str, Any]:
    return {
        'crop_id': item.crop_id,
        'crop_name': item.crop_name,
        'variety': item.variety,
        'status': status,
        'reason': reason,
        'applied_groups': list(applied_groups),
        'kept_local_groups': list(kept_local_groups),
        'pinned_groups': list(pinned_groups),
        'protected_pin_groups': list(protected_pin_groups),
        'remaining_conflict_count': remaining_conflict_count,
        # Library values the crop ranges refuse; the crop kept its own (#1252).
        'blocked_fields': list(blocked_fields),
    }


def _apply_single_eligible_crop(
    *,
    item: BulkCropPlanItem,
    conflict_strategy: str,
    decisions: Mapping[int, Mapping[str, str]],
    general_index: GeneralCropIndex,
    user: Any,
) -> tuple[dict[str, Any], dict[str, int]]:
    assert item.crop is not None and item.public_crop is not None
    crop = item.crop
    public_crop = item.public_crop
    _detach_relation_index(crop)

    pull_groups, keep_local_groups, pin_groups, protected_pin_groups = _resolve_crop_group_actions(
        item=item,
        conflict_strategy=conflict_strategy,
        decisions=decisions,
    )
    pull_fields = [field for group in pull_groups for field in group.pull_fields]
    blocked_fields = [
        change.field
        for group in pull_groups
        for change in group.changes
        if change.pull_blocked_reason and change.field in group.pull_fields
    ]
    blocked_field_set = set(blocked_fields)
    effective_pull_fields = [field for field in pull_fields if field not in blocked_field_set]
    applied_pull_groups = [
        group
        for group in pull_groups
        if any(field not in blocked_field_set for field in group.pull_fields)
    ]
    new_pin_fields = [
        field
        for group in pin_groups
        for field in _pinnable_fields_for_group(crop, group)
    ]
    previous_pins = get_library_pinned_fields(crop)
    next_pins = previous_pins | set(new_pin_fields)
    pins_changed = next_pins != previous_pins
    should_advance_version = not any(
        group.has_incoming_library_change for group in keep_local_groups
    )

    counts = {
        'applied_safe_updates': sum(
            g.classification == CLASSIFICATION_SAFE_UPDATE for g in applied_pull_groups
        ),
        'applied_safe_fills': sum(
            g.classification == CLASSIFICATION_SAFE_FILL for g in applied_pull_groups
        ),
        'applied_conflict_library': sum(
            g.classification == CLASSIFICATION_CONFLICT for g in applied_pull_groups
        ),
        'kept_local_conflicts': len(keep_local_groups),
        'pinned_conflicts': len(pin_groups),
        'protected_pins': len(protected_pin_groups),
        'blocked_fields_count': len(blocked_fields),
    }
    kept_names = [group.group for group in keep_local_groups]
    protected_names = [group.group for group in protected_pin_groups]

    if not effective_pull_fields and not pins_changed and not should_advance_version:
        return _crop_outcome(
            item,
            status='skipped',
            reason='kept_local',
            kept_local_groups=kept_names,
            protected_pin_groups=protected_names,
            remaining_conflict_count=len(keep_local_groups),
            blocked_fields=blocked_fields,
        ), counts

    try:
        _write_single_crop_update(
            crop=crop,
            public_crop=public_crop,
            pull_fields=effective_pull_fields,
            previous_pins=previous_pins,
            next_pins=next_pins,
            pins_changed=pins_changed,
            should_advance_version=should_advance_version,
            general_index=general_index,
            user=user,
        )
    except GeneralCropIdentityConflict as exc:
        return _crop_outcome(
            item,
            status='conflict',
            reason=exc.default_code,
            kept_local_groups=kept_names,
            protected_pin_groups=protected_names,
            remaining_conflict_count=item.conflict_count,
        ), {key: 0 for key in counts}
    except (ApiValidationError, ModelValidationError, LibraryPinnedFieldsError) as exc:
        return _crop_outcome(
            item,
            status='failed',
            reason=getattr(exc, 'code', 'validation_error'),
            kept_local_groups=kept_names,
            protected_pin_groups=protected_names,
            remaining_conflict_count=item.conflict_count,
        ), {key: 0 for key in counts}

    if not item.is_variety and crop.crop_species_id:
        general_index[crop.crop_species_id] = crop

    return _crop_outcome(
        item,
        status='updated',
        reason=None,
        applied_groups=[group.group for group in applied_pull_groups],
        kept_local_groups=kept_names,
        pinned_groups=[group.group for group in pin_groups],
        protected_pin_groups=protected_names,
        remaining_conflict_count=len(keep_local_groups),
        blocked_fields=blocked_fields,
    ), counts


def _lock_crops_and_public_entries(project: Project, crop_ids: tuple[int, ...]) -> None:
    """Lock selected project crops and linked public entries in deterministic PK order."""
    locked_crop_ids = list(
        Crop.objects.select_for_update()
        .filter(project=project, pk__in=crop_ids)
        .order_by('pk')
        .values_list('pk', flat=True),
    )
    public_ids = sorted({
        pub_id
        for pub_id in Crop.objects.filter(project=project, pk__in=locked_crop_ids)
        .exclude(source_public_crop_id__isnull=True)
        .values_list('source_public_crop_id', flat=True)
    })
    if public_ids:
        list(
            PublicCrop.objects.select_for_update()
            .filter(pk__in=public_ids)
            .order_by('pk')
            .values_list('pk', flat=True),
        )


def _build_final_outcomes(
    plan: BulkLibraryUpdatePlan,
    outcomes_by_id: Mapping[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    outcomes: list[dict[str, Any]] = []
    for item in plan.items:
        if item.crop_id in outcomes_by_id:
            outcomes.append(outcomes_by_id[item.crop_id])
        elif item.status == 'error':
            outcomes.append(
                _crop_outcome(item, status='failed', reason=item.error_code or 'crop_not_found'),
            )
        else:
            outcomes.append(
                _crop_outcome(
                    item, status='skipped', reason=item.unavailable_reason or item.status,
                ),
            )
    return outcomes


def _execute_plan_updates(
    *,
    plan: BulkLibraryUpdatePlan,
    conflict_strategy: str,
    decisions: Mapping[int, Mapping[str, str]],
    user: Any,
) -> tuple[dict[int, dict[str, Any]], dict[str, int], list[dict[str, Any]]]:
    eligible_generals = [
        item for item in plan.items if item.status == 'eligible' and not item.is_variety
    ]
    eligible_varieties = [
        item for item in plan.items if item.status == 'eligible' and item.is_variety
    ]
    general_index = dict(plan.general_index)
    outcomes_by_id: dict[int, dict[str, Any]] = {}
    totals = {
        'applied_safe_updates': 0,
        'applied_safe_fills': 0,
        'applied_conflict_library': 0,
        'kept_local_conflicts': 0,
        'pinned_conflicts': 0,
        'protected_pins': 0,
        'blocked_fields_count': 0,
    }
    receipt_results: list[dict[str, Any]] = []
    for item in [*eligible_generals, *eligible_varieties]:
        outcome, item_counts = _apply_single_eligible_crop(
            item=item,
            conflict_strategy=conflict_strategy,
            decisions=decisions,
            general_index=general_index,
            user=user,
        )
        outcomes_by_id[item.crop_id] = outcome
        for key, value in item_counts.items():
            totals[key] += value
        if outcome['status'] == 'updated':
            receipt_results.append({'crop_id': item.crop_id, 'status': 'updated'})
    return outcomes_by_id, totals, receipt_results


def _validate_apply_inputs(
    *,
    crop_ids: Sequence[int],
    preview_token: str,
    conflict_strategy: str,
    decisions: Sequence[Mapping[str, Any]],
) -> tuple[tuple[int, ...], dict[int, dict[str, str]]]:
    deduped_ids = _deduplicate_ids(crop_ids)
    if conflict_strategy not in CONFLICT_STRATEGIES:
        raise BulkLibraryUpdateConflict(
            'bulk_library_update_invalid_strategy',
            'Choose a supported conflict strategy.',
            status_code=400,
        )
    try:
        Signer(salt=_TOKEN_SALT).unsign(preview_token)
    except BadSignature as exc:
        raise BulkLibraryUpdateConflict(
            'bulk_library_update_stale_preview',
            'The preview is no longer current. Review the updated changes before applying.',
            status_code=409,
        ) from exc
    normalized_decisions = _normalize_decisions(decisions)
    if conflict_strategy != STRATEGY_INDIVIDUAL and normalized_decisions:
        raise BulkLibraryUpdateConflict(
            'bulk_library_update_invalid_decisions',
            'Individual decisions require the individual conflict strategy.',
            status_code=400,
        )
    return deduped_ids, normalized_decisions


def apply_bulk_library_update(
    *,
    project: Project,
    user: Any,
    actor_label: str,
    crop_ids: Sequence[int],
    preview_token: str,
    request_id: UUID,
    conflict_strategy: str = STRATEGY_KEEP_LOCAL,
    decisions: Sequence[Mapping[str, Any]] = (),
    language_code: str = DEFAULT_LANGUAGE_CODE,
) -> dict[str, Any]:
    """Validate preview freshness and apply bulk library pulls in one grouped history batch."""
    deduped_ids, normalized_decisions = _validate_apply_inputs(
        crop_ids=crop_ids,
        preview_token=preview_token,
        conflict_strategy=conflict_strategy,
        decisions=decisions,
    )
    fingerprint = _request_fingerprint(
        project_id=project.pk,
        preview_token=preview_token,
        conflict_strategy=conflict_strategy,
        decisions=normalized_decisions,
    )

    def _run() -> dict[str, Any]:
        _lock_crops_and_public_entries(project, deduped_ids)
        crops_by_id = _fetch_selected_crops(project, deduped_ids)
        plan = _build_plan(
            project=project,
            actor_id=user.pk,
            crop_ids=deduped_ids,
            language_code=language_code,
            crops_by_id=crops_by_id,
        )
        if not constant_time_compare(plan.preview_token, preview_token):
            raise BulkLibraryUpdateConflict(
                'bulk_library_update_stale_preview',
                'Selected crops or library entries changed since the preview. '
                'Review the updated changes.',
                status_code=409,
                extra={'preview': plan.to_preview_dict()},
            )
        if conflict_strategy == STRATEGY_INDIVIDUAL:
            _validate_individual_decisions(plan, normalized_decisions)

        batch = current_revision_batch()
        if batch is not None:
            batch.context['source'] = BULK_LIBRARY_UPDATE_SOURCE

        outcomes_by_id, totals, receipt_results = _execute_plan_updates(
            plan=plan,
            conflict_strategy=conflict_strategy,
            decisions=normalized_decisions,
            user=user,
        )
        outcomes = _build_final_outcomes(plan, outcomes_by_id)
        updated_count = sum(outcome['status'] == 'updated' for outcome in outcomes)
        return {
            'batch_id': batch.pk if batch is not None and updated_count > 0 else None,
            'updated_count': updated_count,
            'skipped_count': sum(outcome['status'] == 'skipped' for outcome in outcomes),
            'conflict_count': sum(outcome['status'] == 'conflict' for outcome in outcomes),
            'failed_count': sum(outcome['status'] == 'failed' for outcome in outcomes),
            'results': receipt_results,
            'outcomes': outcomes,
            **totals,
        }

    with revision_actor(user):
        summary = execute_import_request(
            project,
            request_id=request_id,
            actor_id=user.pk,
            actor_label=actor_label,
            phase=None,
            request_fingerprint=fingerprint,
            run=_run,
        )

    return {key: value for key, value in summary.items() if key != 'results'}
