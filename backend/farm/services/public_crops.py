from __future__ import annotations

import copy
import re

# Application bridge between project-owned crops and the public library.
# Transactions and domain policy stay here; model-free value comparison lives
# in public_crop_values so callers do not need this orchestration dependency.
from collections.abc import Collection, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import datetime
from typing import Any

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as ModelValidationError
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import APIException
from rest_framework.exceptions import ValidationError as ApiValidationError

from accounts.public_identity import get_public_user_label
from accounts.trust import contributor_trust_enabled
from config.languages import (
    SUPPORTED_LANGUAGE_CODES,
    explicit_ui_language,
    normalize_language_tag,
)
from crops.models import CropSpecies
from crops.permissions import (
    is_public_library_admin,
    is_public_library_moderator,
    public_library_moderator_users,
)
from crops.plant_families import coerce_plant_family_key
from crops.plant_health_values import (
    holds_only_own_names,
    merge_official_plant_health,
    official_plant_health,
    plant_health_identities,
    shareable_plant_health,
)
from crops.services import find_species_by_common_name
from crops.specific_properties import crop_specific_property_errors, specific_property_errors
from farm.companion_notes import companion_language_patch, merge_library_notes, notes_of
from farm.crop_light import normalize_crop_light
from farm.crop_number_ranges import crop_number_range_error, crop_number_range_errors
from farm.growth_durations import (
    GROWTH_DURATION_ALIAS,
    GROWTH_DURATION_FIELDS,
    apply_growth_duration_alias,
    offered_growth_durations,
    rename_growth_duration_alias,
)
from farm.history.records import (
    _diff_changed_fields,
    _entity_display_name,
    _serialize_instance,
    internal_project_versions,
    record_entity_revision,
    revision_actor,
)
from farm.models import (
    Crop,
    CropLibraryUsageDay,
    CropSpeciesChange,
    EntityRevision,
    Project,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
    PublicCropSpeciesRelinkRequest,
    PublicCropStatusEvent,
    PublicCropTranslation,
    format_crop_display_name,
)
from farm.models.crops import (
    PLANT_FAMILY_REFERENCE_FIELDS,
    crop_field_attname,
    crop_model_kwargs,
    get_crop_field_value,
    set_crop_field_value,
)

# The local Kultur/Sorte grouping is a farm-app concern this module deliberately
# does not re-implement: it only calls the service that owns it whenever
# publishing links a project crop to a crop species.
from farm.services.crop_companions import (
    apply_library_companions,
    entry_companions_for,
    is_kultur,
    kultur_relations,
    library_companion_view,
    library_companions,
    link_free_text_companions,
    replace_library_companions,
)
from farm.services.crop_inheritance import (
    CROP_INHERITABLE_FIELDS,
    CROP_SPECIES_INVARIANT_FIELDS,
    GENERAL_CROP_ROW_Q,
    GeneralCropIdentityConflict,
    GeneralCropIndex,
    build_inherited_crop_values,
    crop_group_rows_to_sync,
    crop_identity_write,
    ensure_general_crop_for_variety,
    find_general_crop,
    forces_species_invariant_inheritance,
    get_general_crop,
    inherits_from_general_crop,
    is_unset_crop_value,
    is_variety_crop,
    lock_crop_project,
    offered_growth_duration_types,
    resolve_crop_field,
    sync_crop_species_across_crop_group,
    validate_crop_identity,
)
from farm.services.crop_library_usage import record_crop_library_outcome
from farm.services.crop_plant_health import canonical_public_plant_health, publication_plant_health
from farm.services.crop_species_retirement import is_retired_species, retired_choice_allowed
from farm.services.planning_type import (
    initial_crop_planning_type,
    legacy_planning_type,
    published_recommendation,
    resolve_crop_planning_type,
)
from farm.services.public_crop_contribution_policy import (
    REASON_ENTRY_NOT_PUBLISHED,
    REASON_NEW_GENERAL_ENTRY,
    REASON_PROTECTED,
    REASON_SPECIES_PENDING,
    REASON_TRUSTED_CONTRIBUTOR,
    ROUTE_LIVE,
    ROUTE_REVIEW,
    TIER_TRUSTED,
    ContributionOutcome,
    ContributionPolicy,
    ContributionRouting,
    GroupRoute,
)
from farm.services.public_crop_name_suggestions import (
    NameSuggestion,
    TypeNameMatch,
    find_name_suggestions,
    find_type_name_match,
)
from farm.services.public_crop_sync_state import (
    GeneralDecisionNote,
    NotAcceptedValue,
    is_derived_germination_difference,
    is_library_update,
    not_accepted_values,
    readable_decision_notes,
    synced_snapshot,
)
from farm.services.public_crop_trade_names import (
    find_variety_identity_conflict,
    matched_trade_name,
    prune_trade_names_for_variety,
    variety_identity_query,
)
from farm.services.public_crop_values import LEGACY_SEED_RATE_FIELDS as _LEGACY_SEED_RATE_FIELDS
from farm.services.public_crop_values import comparable_copy_fields as _comparable_copy_fields
from farm.services.public_crop_values import json_safe as _json_safe
from farm.services.public_crop_values import same_public_field_map as _same_public_field_map
from farm.services.public_crop_values import same_public_field_value as _same_public_field_value
from farm.services.public_crop_values import same_snapshot_value as _same_snapshot_value
from farm.services.public_crop_values import (
    skip_legacy_seed_rate_fields as _skip_legacy_seed_rate_fields,
)

User = get_user_model()

_LIBRARY_MODERATION_LABEL = 'Crop library moderation'
_RESTORE_VERSION_KEY = '_restore_version'
_RESTORE_BASE_VERSION_KEY = '_restore_base_version'
NOTES_LANGUAGE_KEY = '_notes_language_code'

# Crop._SOURCE_DIVERGENCE_TRACKED_FIELDS names a plant-family reference by its
# attname; payloads built here key it by the field name.
_PAYLOAD_FIELD_BY_ATTNAME = {
    crop_field_attname(field): field for field in PLANT_FAMILY_REFERENCE_FIELDS
}

CROP_COPY_FIELDS = [
    'name',
    'variety',
    'seed_type',
    'notes',
    'botanical_name',
    'crop_family',
    'nutrient_demand',
    'cultivation_types',
    'cultivation_type',
    *GROWTH_DURATION_FIELDS.values(),
    'harvest_duration_days',
    'annual_harvest_window',
    'first_harvest_delay_years',
    'propagation_duration_days',
    'germination_temperature_optimal_min_c',
    'germination_temperature_optimal_max_c',
    'germination_temperature_min_c',
    'germination_days_min',
    'germination_days_max',
    'germination_temperature_requirement',
    'germination_light_requirement',
    'stratification_days_min',
    'stratification_days_max',
    'stratification_temperature_min_c',
    'stratification_temperature_max_c',
    'germination_types',
    'germination_pretreatment',
    'specific_properties',
    'pests_diseases',
    'plant_health',
    'light_requirement',
    'water_requirement',
    'life_cycle',
    'standing_time_years',
    'winter_hardiness',
    'harvest_method',
    'expected_yield',
    'average_harvest_piece_weight_g',
    'average_harvest_bunch_weight_g',
    'distance_within_row_m',
    'row_spacing_m',
    'sowing_depth_m',
    'sowing_depth_max_m',
    'seed_rate_value',
    'seed_rate_unit',
    'seed_rate_by_cultivation',
    'thousand_kernel_weight_g',
    'seeding_requirement',
    'seeding_requirement_type',
]

CULTIVATION_TYPE_FIELDS = ('cultivation_types', 'cultivation_type')

# A Kultur's neighbours (CropCompanion rows, not a Crop column), compared,
# pulled, pushed and pinned like a copy field against a species-level entry.
# See docs/crop-companions.md#crop-library.
COMPANIONS_FIELD = 'companions'

PUBLIC_CROP_EDITABLE_FIELDS = [
    'variety',
    'seed_type',
    'notes',
    'botanical_name',
    'crop_family',
    'nutrient_demand',
    'cultivation_types',
    'cultivation_type',
    *GROWTH_DURATION_FIELDS.values(),
    'harvest_duration_days',
    'annual_harvest_window',
    'first_harvest_delay_years',
    'propagation_duration_days',
    'germination_temperature_optimal_min_c',
    'germination_temperature_optimal_max_c',
    'germination_temperature_min_c',
    'germination_days_min',
    'germination_days_max',
    'germination_temperature_requirement',
    'germination_light_requirement',
    'stratification_days_min',
    'stratification_days_max',
    'stratification_temperature_min_c',
    'stratification_temperature_max_c',
    'germination_types',
    'germination_pretreatment',
    'specific_properties',
    'pests_diseases',
    'plant_health',
    'light_requirement',
    'water_requirement',
    'life_cycle',
    # Library only (#2395): never a copy field, so sync and pull leave the
    # farm's own default planning type alone.
    'recommended_planning_type',
    'standing_time_years',
    'winter_hardiness',
    'harvest_method',
    'expected_yield',
    'average_harvest_piece_weight_g',
    'average_harvest_bunch_weight_g',
    'distance_within_row_m',
    'row_spacing_m',
    'sowing_depth_m',
    'sowing_depth_max_m',
    'seed_rate_value',
    'seed_rate_unit',
    'seed_rate_by_cultivation',
    'thousand_kernel_weight_g',
    'seeding_requirement',
    'seeding_requirement_type',
    'seed_packages',
    'companions',
]

# Traits of one variety: a species-level entry never holds them, so they are
# neither published to, compared with, nor pulled from one.
VARIETY_ONLY_COPY_FIELDS = frozenset({'seed_type'})

# Kept as a module-level name for existing importers; the supported set
# itself now lives in config.languages so UI and content stay in sync.
PUBLIC_ORIGINAL_LANGUAGE_CODES = set(SUPPORTED_LANGUAGE_CODES)

PUBLIC_REQUIRED_DURATIONS = ('growth_duration_days',)


@dataclass(frozen=True)
class MissingRequiredField:
    field: str
    label_key: str


# Machine-readable reasons why `PublishingCheckResult.can_publish` is false.
# Every path that blocks publishing must add one of these, so a client never
# receives `can_publish: false` without being told why.
PUBLISH_BLOCKER_MISSING_CROP_SPECIES = 'missing_crop_species'
# A species was requested or is linked, but it is not a usable publish target
# (rejected by moderation, or the requested ID does not exist).
PUBLISH_BLOCKER_CROP_SPECIES_UNAVAILABLE = 'crop_species_unavailable'
PUBLISH_BLOCKER_SPECIES_GROUP_NOT_PUBLISHABLE = 'species_group_not_publishable'
PUBLISH_BLOCKER_MISSING_ORIGINAL_LANGUAGE = 'missing_original_language'
PUBLISH_BLOCKER_MISSING_REQUIRED_FIELDS = 'missing_required_fields'
PUBLISH_BLOCKER_DUPLICATES = 'duplicates'
PUBLISH_BLOCKER_SPECIFIC_PROPERTIES = 'invalid_specific_properties'
PUBLISH_BLOCKER_PARENT_SPECIES_MISMATCH = 'linked_parent_species_mismatch'
PUBLISH_BLOCKER_PARENT_ENTRY_UNAVAILABLE = 'linked_parent_entry_unavailable'
PUBLISH_BLOCKER_LINKED_PARENT_REQUIRES_VARIETY = 'linked_parent_variety_required'


@dataclass(frozen=True)
class PublishingCheckResult:
    crop_species: CropSpecies | None
    original_language_code: str
    available_language_codes: list[str]
    missing_required_fields: list[MissingRequiredField]
    duplicates: list[DuplicateCandidate]
    blocking_reasons: list[str]
    general_crop_notice: GeneralCropNotice | None = None
    variety_parent: VarietyPublicationParent | None = None
    # Neighbours of the crop's Kultur that cannot go into the library (free
    # text, or a neighbouring Kultur without a crop species).
    unpublishable_companion_count: int = 0
    unpublishable_plant_health_count: int = 0
    # Advisory only (#2421): never part of ``blocking_reasons``.
    name_suggestions: list[NameSuggestion] = dataclass_field(default_factory=list)
    type_name_match: TypeNameMatch | None = None
    # Canonical provenance group keys whose values this publication actually contributes (#2706).
    contributed_provenance_groups: list[str] = dataclass_field(default_factory=list)

    @property
    def can_publish(self) -> bool:
        return not self.blocking_reasons


@dataclass(frozen=True)
class VarietyPublicationParent:
    crop: Crop
    entry: PublicCrop | None


@dataclass(frozen=True)
class DuplicateCandidate:
    id: int
    name: str
    variety: str
    version: int
    published_at: Any
    created_by_label: str
    is_mine: bool
    # Set when the crop matched this entry through a trade name rather than
    # its original variety name: ``{'language_code': 'fr', 'name': 'Poire jaune'}``.
    matched_trade_name: dict[str, str] | None = None
    public_crop: PublicCrop | None = dataclass_field(default=None, repr=False, compare=False)


@dataclass(frozen=True)
class GeneralCropNotice:
    public_crop_id: int
    updated_at: Any
    is_stale: bool
    is_incomplete: bool


class DuplicatePublicCropError(Exception):
    """Raised when attempting to publish a crop that already exists publicly."""

    def __init__(self, *, duplicates: list[DuplicateCandidate], normalized_identity: dict[str, str]) -> None:
        super().__init__('A similar public crop already exists.')
        self.duplicates = duplicates
        self.normalized_identity = normalized_identity


class PublicCropPublishingValidationError(Exception):
    """Raised when the public-library quality gate rejects publication."""

    def __init__(self, *, check_result: PublishingCheckResult) -> None:
        super().__init__('Public crop publishing checks failed.')
        self.check_result = check_result


class PublicCropUpdateBlockedError(Exception):
    """Raised when a copy may not overwrite its public entry yet.

    Guards the case the diff dialog's "Ablehnen" makes reachable: a user who
    declined a public version must not be able to push their older local values
    over exactly that change from the publish/update flow.
    """

    def __init__(self, *, reason: str) -> None:
        super().__init__('Publishing this crop would overwrite an unreviewed public version.')
        self.reason = reason


class PublicCropLinkUnavailableError(Exception):
    """Raised when a crop's linked library entry is no longer published.

    The link is kept (withdrawal and removal are restorable), but neither a
    push into nor a pull from an unpublished entry is possible. ``reason`` is
    ``entry_withdrawn`` or ``entry_removed``.
    """

    code = 'public_crop_link_unavailable'

    def __init__(self, *, reason: str) -> None:
        super().__init__('The linked public entry is no longer published.')
        self.reason = reason


class PublicCropStatusTransitionError(Exception):
    """Raised when a public crop status transition is not allowed."""

    def __init__(self, message: str, *, code: str = 'invalid_status_transition') -> None:
        super().__init__(message)
        self.message = message
        self.code = code


class PublicCropPermissionError(Exception):
    """Raised when the user may not change a public crop status."""

    def __init__(self, message: str, *, code: str = 'permission_denied') -> None:
        super().__init__(message)
        self.message = message
        self.code = code


class PublicCropProtectedFieldError(PublicCropPermissionError):
    """Raised when a non-moderator tries to directly modify a protected field group (#2418)."""

    def __init__(self, protected_groups: list[str]) -> None:
        super().__init__(
            'Protected crop-library field groups cannot be modified directly; '
            'submit a proposal for moderator review instead.',
            code='public_crop_protected_field_requires_review',
        )
        self.protected_groups = list(protected_groups)


class PublicCropEditConflictError(Exception):
    """Raised when a public crop edit is based on a stale version."""

    def __init__(self, message: str, *, current_version: int) -> None:
        super().__init__(message)
        self.message = message
        self.current_version = current_version
        self.code = 'stale_public_crop_version'


class PublicCropIdentityConflictError(Exception):
    """Raised when renaming a public crop's variety would collide with another published entry.

    ``name`` (the crop) stays fixed after publication, but ``variety`` can be
    corrected to fix typos. Doing so must still respect the same
    crop+variety uniqueness invariant enforced at publish time, or two
    published entries could end up sharing one identity.
    """

    def __init__(self, *, conflicting_public_crop: PublicCrop) -> None:
        super().__init__('A published entry with this crop and variety already exists.')
        self.conflicting_public_crop = conflicting_public_crop
        self.code = 'public_crop_variety_conflict'


class PublicCropSpeciesRelinkError(Exception):
    """Raised when a "Kulturart korrigieren" relink is not applicable at all.

    Distinct from :class:`PublicCropIdentityConflictError`, which means the
    relink itself is well-formed but would collide with another entry: this
    one means the requested move makes no sense (same species, a rejected
    target, or an entry that is not published).
    """

    def __init__(self, message: str, *, code: str) -> None:
        super().__init__(message)
        self.message = message
        self.code = code


class UnsupportedPublicCropFieldsError(Exception):
    """Raised when an edit payload carries fields that are not publicly editable.

    A dedicated type rather than a bare ``ValueError`` so the view can answer
    with exactly the rejected field names instead of echoing the message of
    whatever ``ValueError`` happened to surface — including one raised deep
    inside a library, whose text is not ours to expose.
    """

    def __init__(self, fields: list[str]) -> None:
        super().__init__(f"Unsupported public crop fields: {', '.join(fields)}")
        self.fields = fields
        self.code = 'unsupported_public_crop_fields'

    @property
    def detail(self) -> str:
        """User-facing message, built only from the rejected field names."""
        return f"Unsupported public crop fields: {', '.join(self.fields)}"


class PublicCropRevisionNotFoundError(Exception):
    """Raised when a requested public crop version snapshot is missing."""

    def __init__(self, message: str = 'The requested public crop version was not found.') -> None:
        super().__init__(message)
        self.message = message
        self.code = 'public_crop_revision_not_found'


def is_species_level_entry(public_crop: PublicCrop) -> bool:
    """Whether ``public_crop`` describes the crop species rather than one variety."""
    return not (public_crop.variety or '').strip()


def _copy_fields(instance: Any) -> dict[str, Any]:
    payload = {field: get_crop_field_value(instance, field) for field in CROP_COPY_FIELDS}
    payload['plant_health'] = shareable_plant_health(payload['plant_health'])
    payload['specific_properties'] = copy.deepcopy(payload.get('specific_properties') or {})
    payload['cultivation_types'] = list(payload.get('cultivation_types') or [])
    payload['seed_rate_by_cultivation'] = payload.get('seed_rate_by_cultivation') or None
    return payload


def _resolved_copy_fields(
    crop: Crop,
    index: GeneralCropIndex | None = None,
) -> dict[str, Any]:
    """``_copy_fields`` with every inheritable field resolved to its effective value.

    A Sorte that leaves an inheritable field unset takes its general Kultur's
    value; comparisons and the published payload must use that resolved value,
    not the blank stored on the Sorte, so an inherited value never reads as a
    local change to contribute (or as a field the publish would clear).
    Species-invariant fields are excluded — callers that need them resolve
    those explicitly. ``distance``/``row_spacing``/``sowing_depth`` and the
    per-method seed rates use different field names here than
    ``CROP_INHERITABLE_FIELDS`` and are intentionally left untouched.
    """
    payload = _copy_fields(crop)
    for field in CROP_INHERITABLE_FIELDS:
        if field in payload and field not in CROP_SPECIES_INVARIANT_FIELDS:
            payload[field] = resolve_crop_field(crop, field, index)
    payload['plant_health'] = shareable_plant_health(payload['plant_health'])
    return payload


def _resolved_comparison_fields(
    crop: Crop,
    index: GeneralCropIndex | None = None,
    *,
    public_crop: PublicCrop | None = None,
) -> dict[str, Any]:
    """Compare effective UUIDs without mistaking an empty parent for an own override.

    A crop with only own pest names has no value to share. Against an entry
    (``public_crop``) without catalogue names there is nothing to take either,
    so both sides then read the same.
    """
    payload = _resolved_copy_fields(crop, index)
    own_selection = get_crop_field_value(crop, 'plant_health')
    if own_selection is None and not plant_health_identities(payload['plant_health']):
        payload['plant_health'] = None
    elif (
        public_crop is not None
        and holds_only_own_names(own_selection)
        and not plant_health_identities(public_crop.plant_health)
    ):
        payload['plant_health'] = official_plant_health(public_crop.plant_health)
    return payload


_PUBLIC_REQUIRED_VALUE_FIELDS = frozenset({
    'harvest_duration_days',
    'annual_harvest_window',
    'standing_time_years',
})


def _required_fields_the_general_entry_lacks(
    crop: Crop, crop_species: CropSpecies | None = None,
) -> set[str]:
    """Required fields an existing general library entry leaves unset.

    Without a general entry the publication creates one from the Kultur, which
    then supplies the values, so nothing has to stay on the variety.
    """
    species = crop_species or (crop.crop_species if crop.crop_species_id else None)
    if species is None:
        return set()
    general_entry = find_general_public_crop(species)
    if general_entry is None:
        return set()
    values = _copy_fields(general_entry)
    # The one required duration counts for the variety's own type, else the entry's.
    owner = crop if crop.cultivation_types or crop.cultivation_type else general_entry
    lacks_duration = values[GROWTH_DURATION_FIELDS[owner.default_growth_duration_type()]] is None
    return {
        field for field in _PUBLIC_REQUIRED_VALUE_FIELDS if is_unset_crop_value(values.get(field))
    } | ({GROWTH_DURATION_FIELDS[crop.default_growth_duration_type()]} if lacks_duration else set())


def variety_fields_left_to_general_entry(
    crop: Crop,
    public_crop: PublicCrop | None = None,
    index: GeneralCropIndex | None = None,
    *,
    crop_species: CropSpecies | None = None,
) -> set[str]:
    """Fields a Sorte only inherits; its entry leaves them to the general entry.

    The library resolves an unset field of a variety entry through its general
    entry, as a project resolves a Sorte through its Kultur. A value the Sorte
    takes from the *private* Kultur is therefore no variety-specific value:
    publishing it would freeze a project default into an override on the
    variety entry (#2417). Such a field is neither published nor compared;
    differences of the parent values show on the Kultur and its general entry.

    Without ``public_crop`` (a new publication) every inherited field counts,
    except a required value an existing general entry lacks, so the entry stays
    publishable. With one, only the fields the entry leaves unset: an explicit
    value of the entry is a real variety value the comparison keeps showing. A general
    entry, or a variety entry without a species, has nothing to inherit from.
    """
    if not inherits_from_general_crop(crop):
        return set()
    if public_crop is not None and (
        is_species_level_entry(public_crop) or not public_crop.crop_species_id
    ):
        return set()
    inherited = (
        set(build_inherited_crop_values(crop, index))
        - set(CROP_SPECIES_INVARIANT_FIELDS)
    ) & set(CROP_COPY_FIELDS)
    if public_crop is None:
        return inherited - _required_fields_the_general_entry_lacks(crop, crop_species)
    entry_values = _copy_fields(public_crop)
    return {field for field in inherited if is_unset_crop_value(entry_values.get(field))}


def fields_left_out_of_comparison(
    crop: Crop, public_crop: PublicCrop, index: GeneralCropIndex | None = None,
) -> set[str]:
    """What neither an update nor a sync compares between ``crop`` and ``public_crop``."""
    return (
        variety_fields_left_to_general_entry(crop, public_crop, index)
        | _growth_durations_left_out(crop, public_crop, index)
    )


def _growth_durations_left_out(
    crop: Crop, public_crop: PublicCrop, index: GeneralCropIndex | None = None,
) -> set[str]:
    """Growth durations whose difference would only repeat one of the cultivation types (#3500).

    While the types differ openly, the durations of both sides belong to that decision.
    Otherwise only the types both sides offer count. Where the types differ without
    being shown (pinned, or left to the general entry) and the two sides have no duration
    of the same type, there is nothing to compare either. A pinned duration stays listed,
    so that its pin can be released.
    """
    types_differ = [
        field for field in CULTIVATION_TYPE_FIELDS
        if not _same_public_field_value(
            field, resolve_crop_field(crop, field, index), getattr(public_crop, field),
        )
    ]
    pinned = effective_library_pinned_fields(crop)
    names_types = bool(public_crop.cultivation_types or public_crop.cultivation_type)
    crop_types = offered_growth_duration_types(crop, index)
    entry_types = offered_growth_durations(
        public_crop.cultivation_types, public_crop.cultivation_type,
    ) if names_types else set(GROWTH_DURATION_FIELDS)
    if names_types and not pinned.issuperset(types_differ):
        compared = crop_types | entry_types
    else:
        compared = crop_types & entry_types
        in_crop = {
            item for item in crop_types
            if resolve_crop_field(crop, GROWTH_DURATION_FIELDS[item], index) is not None
        }
        in_entry = {
            item for item in entry_types
            if getattr(public_crop, GROWTH_DURATION_FIELDS[item]) is not None
        }
        if types_differ and in_crop and in_entry and in_crop.isdisjoint(in_entry):
            compared = set()
    return {
        field for item, field in GROWTH_DURATION_FIELDS.items() if item not in compared
    } - pinned


def growth_durations_only_in_crop(crop: Crop, public_crop: PublicCrop) -> set[str]:
    """Growth durations of ``crop`` for a type whose duration the entry never had (#3500).

    Most entries know the duration of one type only. That is no value the library
    removed: an update leaves the project's own one alone, the sync offers to share it.
    """
    values = {field: getattr(public_crop, field) for field in GROWTH_DURATION_FIELDS.values()}
    if all(value is None for value in values.values()):
        return set()
    offered = offered_growth_durations(public_crop.cultivation_types, public_crop.cultivation_type)
    candidates = {
        field for item, field in GROWTH_DURATION_FIELDS.items()
        if item in offered and values[field] is None and getattr(crop, field) is not None
    }
    if not candidates:
        return set()
    baseline = synced_snapshot(crop) or {}
    return {field for field in candidates if baseline.get(field) is None}


def _without_duration_alias(fields: Sequence[str], public_crop: PublicCrop) -> list[str]:
    """``fields`` of a decision on ``public_crop``, for a client that knows one duration.

    Deprecated alias (#3500): remove with ``PublicCrop.growth_duration_days``.
    """
    if GROWTH_DURATION_ALIAS not in fields:
        return list(fields)
    return list(dict.fromkeys(rename_growth_duration_alias(
        list(fields), public_crop.default_growth_duration_type(),
    )))


def _with_edited_types(public_crop: PublicCrop, data: Mapping[str, Any]) -> PublicCrop:
    """An unsaved copy of ``public_crop`` that offers the cultivation types of ``data``."""
    edited = copy.copy(public_crop)
    for field in CULTIVATION_TYPE_FIELDS:
        setattr(edited, field, data.get(field, getattr(public_crop, field)))
    return edited


def expand_entry_growth_duration(
    public_crop: PublicCrop, data: Mapping[str, Any],
) -> dict[str, Any]:
    """Edit values of ``public_crop`` with the alias written to the type it counts for."""
    values = dict(data)
    if GROWTH_DURATION_ALIAS not in values:
        return values
    edited = _with_edited_types(public_crop, values)
    conflict = apply_growth_duration_alias(
        values, public_crop,
        types=edited.cultivation_types, default_type=edited.default_growth_duration_type(),
    )
    if conflict is not None:
        raise ApiValidationError({
            GROWTH_DURATION_ALIAS: f'{GROWTH_DURATION_ALIAS} conflicts with {conflict}.',
        })
    return values


# Compared fields that can never be kept locally: ``name`` and ``variety`` are
# the entry's identity, ``display_color`` is never compared in the first place.
_NEVER_PINNABLE_FIELDS = frozenset({'name', 'variety', 'display_color'})

LIBRARY_PINNABLE_FIELDS: tuple[str, ...] = (
    *(field for field in CROP_COPY_FIELDS if field not in _NEVER_PINNABLE_FIELDS),
    COMPANIONS_FIELD,
)


class LibraryPinnedFieldsError(Exception):
    """Raised when a write would pin fields that cannot be pinned on this crop."""

    MESSAGES = {
        'library_pin_requires_link': (
            'Only a crop linked to a library entry can keep fields locally.'
        ),
        'library_pin_field_not_allowed': 'These fields cannot be kept locally on this crop.',
        'library_pin_field_empty': 'A field without a value cannot be kept locally.',
        'library_unpin_field_not_pinned': 'These fields are not kept locally on this crop.',
        'library_pin_field_not_in_update': (
            'Only fields that differ in the pending library update can be kept locally here.'
        ),
    }

    def __init__(self, fields: Sequence[str], *, code: str) -> None:
        self.fields = sorted(fields)
        self.code = code
        self.message = self.MESSAGES[code]
        super().__init__(f"{self.message} ({', '.join(self.fields)})")


def get_library_pinned_fields(crop: Crop) -> set[str]:
    """The fields ``crop`` keeps locally, read defensively from the JSON column."""
    raw = getattr(crop, 'library_pinned_fields', None) or []
    if not isinstance(raw, list):
        return set()
    return {field for field in raw if isinstance(field, str)}


def effective_library_pinned_fields(
    crop: Crop, *, fields: Sequence[str] | None = None,
) -> set[str]:
    """Stored or proposed pins, including their deprecated compatibility projection."""
    from farm.germination import REQUIREMENT_LEGACY_VALUES

    pinned = get_library_pinned_fields(crop) if fields is None else set(fields)
    result = set(pinned)
    if 'germination_types' in pinned:
        result.update(REQUIREMENT_LEGACY_VALUES)
    elif pinned.intersection(REQUIREMENT_LEGACY_VALUES):
        result.add('germination_types')
    return result


def library_pinnable_fields(crop: Crop) -> list[str]:
    """The compared fields ``crop`` may keep locally, in ``CROP_COPY_FIELDS`` order.

    Every compared field except the entry's identity (``name``, ``variety``).
    Species-invariant fields describe the crop species, so a Sorte linked to
    its Kultur resolves them from there and never pins them; a general Kultur
    (and a free-text Sorte, which compares them) may.
    """
    return [
        field for field in LIBRARY_PINNABLE_FIELDS
        if not forces_species_invariant_inheritance(crop, field)
        and (field != COMPANIONS_FIELD or is_kultur(crop))
    ]


# Why a compared field cannot be kept locally, as the sync preview reports it.
PIN_BLOCKED_IDENTITY = 'identity'
PIN_BLOCKED_SPECIES_INVARIANT = 'species_invariant'
PIN_BLOCKED_EMPTY = 'empty'
PIN_BLOCKED_OWN_NAMES = 'own_names'
# Why a library value is not pulled into a project crop (#1252): the entry
# holds a number the crop ranges refuse, so the project keeps its own value.
PULL_BLOCKED_OUT_OF_RANGE = 'library_value_out_of_range'


def library_pin_blocked_reason(crop: Crop, field: str, local_value: Any) -> str | None:
    """Why ``crop`` cannot keep ``field`` (holding ``local_value``) locally, or ``None``.

    The single rule behind :func:`library_pinnable_fields` and
    :func:`validate_library_pinned_fields`, spelled out per field so the UI
    can explain a blocked "Nur lokal" without re-implementing it.
    """
    if field not in LIBRARY_PINNABLE_FIELDS:
        return PIN_BLOCKED_IDENTITY
    if forces_species_invariant_inheritance(crop, field):
        return PIN_BLOCKED_SPECIES_INVARIANT
    if field == 'plant_health' and not plant_health_identities(local_value):
        only_own_names = holds_only_own_names(get_crop_field_value(crop, field))
        return PIN_BLOCKED_OWN_NAMES if only_own_names else PIN_BLOCKED_EMPTY
    if is_unset_crop_value(local_value):
        return PIN_BLOCKED_EMPTY
    return None


def _has_effective_value(crop: Crop, field: str) -> bool:
    if field == COMPANIONS_FIELD:
        return is_kultur(crop) and bool(kultur_relations(crop))
    if field == 'plant_health':
        return bool(plant_health_identities(resolve_crop_field(crop, field)))
    if not is_unset_crop_value(get_crop_field_value(crop, field)):
        return True
    return not is_unset_crop_value(resolve_crop_field(crop, field))


def normalize_library_pinned_fields(crop: Crop) -> list[str]:
    """``crop``'s pins as they are stored: sorted, only while linked, only fields with a value.

    Run on every :meth:`Crop.save`, so a pin never outlives its preconditions
    silently: an unlink (or a restore without the link) clears the list, and
    clearing a pinned field releases its pin in the same, history-recorded
    save. A Sorte field that only inherits its value still has one.
    """
    if not crop.source_public_crop_id:
        return []
    pinnable = set(library_pinnable_fields(crop))
    return sorted(
        field for field in get_library_pinned_fields(crop)
        if field in pinnable and _has_effective_value(crop, field)
    )


def validate_library_pinned_fields(
    crop: Crop,
    fields: Sequence[str],
    *,
    previous_fields: Sequence[str] = (),
    is_linked: bool | None = None,
) -> None:
    """Reject pins that cannot hold on ``crop`` (its values as they will be saved).

    A previously pinned field whose value is being cleared is not an error:
    clearing releases the pin (see :func:`normalize_library_pinned_fields`).
    Only a field pinned *now* must have a value.
    """
    requested = set(fields)
    if not requested:
        return
    linked = bool(crop.source_public_crop_id) if is_linked is None else is_linked
    if not linked:
        raise LibraryPinnedFieldsError(requested, code='library_pin_requires_link')
    not_allowed = requested - set(library_pinnable_fields(crop))
    if not_allowed:
        raise LibraryPinnedFieldsError(not_allowed, code='library_pin_field_not_allowed')
    empty = {
        field for field in requested - set(previous_fields)
        if not _has_effective_value(crop, field)
    }
    if empty:
        raise LibraryPinnedFieldsError(empty, code='library_pin_field_empty')


def library_pinned_public_values(crop: Crop) -> dict[str, Any]:
    """The linked entry's current value of every pinned field, for passive display."""
    public_crop = crop.source_public_crop
    pinned = get_library_pinned_fields(crop)
    if public_crop is None or not pinned:
        return {}
    remote = _copy_fields(public_crop)
    if COMPANIONS_FIELD in pinned and _compares_companions(crop, public_crop):
        _add_companion_values({}, remote, crop, public_crop)
    return {field: _json_safe(remote[field]) for field in sorted(pinned) if field in remote}


def _compares_companions(crop: Crop, public_crop: PublicCrop) -> bool:
    """Neighbours are compared between a Kultur and a species-level entry only."""
    return is_kultur(crop) and not (public_crop.variety or '').strip()


def _linked_entry_companions(kultur: Crop) -> list[Any]:
    """The neighbours of the species-level entry ``kultur`` is linked to, if any."""
    entry = kultur.source_public_crop if kultur.source_public_crop_id else None
    if entry is None or (entry.variety or '').strip():
        return []
    return entry.companions or []


def _add_companion_values(
    local: dict[str, Any], remote: dict[str, Any], crop: Crop, public_crop: PublicCrop,
) -> None:
    """Put the neighbours into a comparison's ``local`` and ``remote`` values.

    Both sides in the canonical item form, the local one measured against the
    entry (see :func:`library_companion_view`), so plain equality compares them.
    """
    remote[COMPANIONS_FIELD] = entry_companions_for(crop, public_crop.companions)
    local[COMPANIONS_FIELD] = library_companion_view(crop, remote[COMPANIONS_FIELD]).items


def _companion_key(items: Any) -> list[tuple[Any, ...]]:
    """Neighbour items without the stored display names, for a comparison with a snapshot."""
    return [
        (item['species'], item['family'], item['kind'], item['reason'], tuple(sorted(notes_of(item).items())))
        for item in (items if isinstance(items, list) else [])
        if isinstance(item, dict) and {'species', 'family', 'kind', 'reason', 'note'} <= set(item)
    ]


def build_public_crop_snapshot(public_crop: PublicCrop) -> dict[str, Any]:
    snapshot = {
        field: _json_safe(get_crop_field_value(public_crop, field))
        for field in PUBLIC_CROP_EDITABLE_FIELDS
    }
    snapshot['name'] = public_crop.name
    snapshot['crop_species'] = public_crop.crop_species_id
    snapshot['original_language_code'] = public_crop.original_language_code
    return snapshot


def build_public_crop_changed_fields(
    *,
    previous_snapshot: dict[str, Any],
    current_snapshot: dict[str, Any],
) -> list[dict[str, Any]]:
    changes: list[dict[str, Any]] = []
    for field in sorted(current_snapshot):
        if field == 'translations' and field not in previous_snapshot:
            continue
        old_value = previous_snapshot.get(field)
        new_value = current_snapshot.get(field)
        if _same_public_field_value(field, old_value, new_value):
            continue
        changes.append({
            'field': field,
            'old_value': old_value,
            'new_value': new_value,
        })
    return changes


_revision_origin: ContextVar[tuple[bool, bool, str]] = ContextVar(
    'public_crop_revision_origin', default=(False, False, ''),
)
_revision_preparer: ContextVar[User | None] = ContextVar(
    'public_crop_revision_preparer', default=None,
)


@contextmanager
def public_crop_revision_origin(
    *, origin_api: bool, origin_declared_agent: bool, api_token_prefix: str = '',
) -> Iterator[None]:
    """Record the request's origin on every public-crop revision created inside the block.

    Views set it once per request (`ContributionOriginMixin`) so every
    service path that writes a revision carries the provenance without
    threading it through each call (#1650). ``api_token_prefix`` names the
    project API token behind it, so moderators can tell scripted edits apart
    (#2761).
    """
    token = _revision_origin.set((origin_api, origin_declared_agent, api_token_prefix))
    try:
        yield
    finally:
        _revision_origin.reset(token)


@contextmanager
def public_crop_revision_preparer(user: User | None) -> Iterator[None]:
    """Name who prepared the change on every revision created inside the block (#2931).

    A moderator confirms a change a token prepared; the revision's
    ``created_by`` is that moderator and ``prepared_by`` the token's owner.
    """
    token = _revision_preparer.set(user)
    try:
        yield
    finally:
        _revision_preparer.reset(token)


def create_public_crop_revision(
    *,
    public_crop: PublicCrop,
    user: User | None,
    action: str,
    previous_snapshot: dict[str, Any] | None = None,
    restored_from_version: int | None = None,
    species_change: CropSpeciesChange | None = None,
) -> PublicCropRevision:
    origin_api, origin_declared_agent, api_token_prefix = _revision_origin.get()
    current_snapshot = build_public_crop_snapshot(public_crop)
    current_snapshot['translations'] = public_crop.descriptions_by_language()
    changed_fields = build_public_crop_changed_fields(
        previous_snapshot=previous_snapshot or {},
        current_snapshot=current_snapshot,
    ) if previous_snapshot is not None else []
    provenance_snapshot = copy.deepcopy(
        public_crop.field_provenance if isinstance(public_crop.field_provenance, dict) else {},
    )
    return PublicCropRevision.objects.create(
        public_crop=public_crop,
        version=public_crop.version,
        action=action,
        snapshot=current_snapshot,
        field_provenance=provenance_snapshot,
        changed_fields=changed_fields,
        restored_from_version=restored_from_version,
        species_change=species_change,
        created_by=user,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        origin_api_token_prefix=api_token_prefix if origin_api else '',
        prepared_by=_revision_preparer.get(),
    )


def ensure_public_crop_revision(public_crop: PublicCrop) -> PublicCropRevision:
    revision = public_crop.revisions.filter(version=public_crop.version).first()
    if revision is not None:
        return revision
    # A backfilled baseline describes the entry's creation, not this request.
    with (
        public_crop_revision_origin(origin_api=False, origin_declared_agent=False),
        public_crop_revision_preparer(None),
    ):
        return create_public_crop_revision(
            public_crop=public_crop,
            user=public_crop.created_by,
            action=PublicCropRevision.ACTION_CREATED,
        )


def _validate_public_crop_edit_user(user: User | None) -> None:
    if not user or not user.is_authenticated:
        raise PublicCropPermissionError('Authentication is required to edit public crops.')


def _validate_base_version(public_crop: PublicCrop, base_version: int | None) -> None:
    if base_version is None:
        return
    if public_crop.version != base_version:
        raise PublicCropEditConflictError(
            'The public crop has changed since it was loaded.',
            current_version=public_crop.version,
        )


def find_public_crop_identity_conflict(
    public_crop: PublicCrop,
    *,
    variety: str,
    crop_species_id: int | None = None,
) -> PublicCrop | None:
    """Another published entry that a variety rename would collide with, if any.

    Mirrors the identity rule in :func:`detect_public_crop_duplicates`
    (species, or legacy name, plus a variety matched by its original name or
    any trade name) but starts from an existing ``PublicCrop`` being renamed
    rather than a project ``Crop`` being published, and excludes the entry
    itself. The entry's own trade names are checked too: they move with it, so
    they must not identify another entry of the target species either.

    ``crop_species_id`` asks the same question about a species the entry does
    not carry yet, which is what the "Kulturart korrigieren" relink needs:
    the identity a relink lands on is the *target* species plus this entry's
    variety. It defaults to the entry's own species.
    """
    target_species_id = (
        crop_species_id if crop_species_id is not None else public_crop.crop_species_id
    )
    own_trade_names = [trade_name.name for trade_name in public_crop.trade_names.all()]
    return find_variety_identity_conflict(
        public_crop,
        names=[variety, *own_trade_names],
        crop_species_id=target_species_id,
    )


def _validated_public_plant_health(value: Any, existing_value: Any) -> dict | None:
    try:
        return canonical_public_plant_health(value, existing_value=existing_value)
    except ModelValidationError as error:
        raise ApiValidationError({'plant_health': error.messages}) from error


def prepare_public_crop_edit_values(
    public_crop: PublicCrop, data: Mapping[str, Any],
) -> dict[str, Any]:
    """``data`` as a direct edit writes it onto ``public_crop``.

    Plant health is canonicalized and companion notes are merged into the
    entry's other languages, so a comparison with the entry's snapshot sees
    the values the write would store.
    """
    prepared = dict(data)
    if 'plant_health' in prepared:
        prepared['plant_health'] = _validated_public_plant_health(
            prepared['plant_health'], public_crop.plant_health,
        )
    if COMPANIONS_FIELD in prepared:
        prepared[COMPANIONS_FIELD] = merge_library_notes(
            prepared[COMPANIONS_FIELD], public_crop.companions, 'de',
        )
    return prepared


def _enforce_direct_edit_protection(
    *,
    locked: PublicCrop,
    changed_field_names: Sequence[str],
    provenance_updates: Mapping[str, Any] | None,
    user: User | None,
    species_entry: PublicCrop | None,
    may_write_protected: bool | None = None,
) -> None:
    from farm.services.public_crop_provenance import (
        can_write_protected_public_crop,
        protected_groups_touched,
        reviewed_or_protected_groups_touched,
    )

    # An explicit False (a moderator's direct-edit token, #2761) also keeps
    # reviewed and curated groups in the app; the browser path is unchanged.
    refuse_reviewed = may_write_protected is False
    if may_write_protected is None:
        may_write_protected = can_write_protected_public_crop(user)
    if provenance_updates and not may_write_protected:
        raise PublicCropPermissionError(
            'Moderator privileges are required to update provenance or protection.',
            code='moderator_required',
        )
    touched = reviewed_or_protected_groups_touched if refuse_reviewed else protected_groups_touched
    protected = touched(locked, changed_field_names, species_entry=species_entry)
    if protected and not may_write_protected:
        raise PublicCropProtectedFieldError(protected)


def _extract_translation_note_update(
    data: dict[str, Any],
    *,
    target_lang: str,
    original_lang: str,
    previous_translations: Mapping[str, str],
) -> tuple[str, str] | None:
    if 'notes' not in data or not target_lang or not original_lang or target_lang == original_lang:
        return None
    new_note_text = (data.pop('notes') or '').strip()
    current_note_text = (previous_translations.get(target_lang) or '').strip()
    if new_note_text == current_note_text:
        return None
    return (target_lang, new_note_text)


def update_public_crop_directly(
    *,
    public_crop: PublicCrop,
    user: User | None,
    data: dict[str, Any],
    base_version: int | None = None,
    allow_variety_rename: bool = False,
    provenance_updates: Mapping[str, dict[str, Any] | None] | None = None,
    proposal_author: User | None = None,
    proposed_provenance: Mapping[str, Any] | None = None,
    may_write_protected: bool | None = None,
    notes_language_code: str | None = None,
) -> PublicCrop:
    """Apply a wiki-style edit to a public entry as a new version.

    Renaming ``variety`` needs a library admin; ``allow_variety_rename`` lets
    the entry's own publisher do it too, which the full publish path has
    always allowed them. Changing any effectively protected field group
    (including inherited species protection) or updating curation provenance
    requires moderator/admin privileges (#2418); ``may_write_protected=False``
    refuses both even then and also refuses reviewed or curated groups (a
    moderator's direct-edit token, #2761).

    When ``notes_language_code`` names a supported language other than the
    entry's ``original_language_code``, ``data['notes']`` updates only that
    ``PublicCropTranslation`` row and leaves ``public_crop.notes`` and all
    other languages untouched (#3069).
    """
    from farm.services.public_crop_provenance import (
        apply_provenance_for_edit,
        can_write_protected_public_crop,
        find_published_species_entry,
        validate_moderator_provenance_updates,
    )

    _validate_public_crop_edit_user(user)
    data = expand_entry_growth_duration(public_crop, data)
    unknown_fields = sorted(set(data) - set(PUBLIC_CROP_EDITABLE_FIELDS))
    if unknown_fields:
        raise UnsupportedPublicCropFieldsError(unknown_fields)
    validated_prov_updates = (
        validate_moderator_provenance_updates(
            provenance_updates, _with_edited_types(public_crop, data),
        )
        if provenance_updates is not None else None
    )

    with transaction.atomic():
        locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        species_entry = find_published_species_entry(locked, lock=True)
        _validate_base_version(locked, base_version)
        ensure_public_crop_revision(locked)
        previous_snapshot = build_public_crop_snapshot(locked)
        previous_translations = locked.descriptions_by_language()
        previous_snapshot['translations'] = previous_translations
        edit_data = dict(data)
        original_lang = normalize_language_code(locked.original_language_code)
        target_notes_lang = normalize_language_code(notes_language_code) or original_lang
        translation_note_update = _extract_translation_note_update(
            edit_data,
            target_lang=target_notes_lang,
            original_lang=original_lang,
            previous_translations=previous_translations,
        )
        if (
            'variety' in edit_data
            and previous_snapshot.get('variety') != _json_safe(edit_data['variety'])
            and not allow_variety_rename
            and not is_public_library_admin(user)
        ):
            raise PublicCropPermissionError(
                'Administrator privileges are required to rename a public crop variety.',
                code='public_crop_identity_admin_required',
            )
        prepared = prepare_public_crop_edit_values(locked, edit_data)
        changed_field_names = []
        for field, value in prepared.items():
            if _same_public_field_value(field, previous_snapshot.get(field), _json_safe(value)):
                continue
            set_crop_field_value(locked, field, value)
            changed_field_names.append(field)

        # Include 'notes' in protection/provenance checks when a translation changes
        # so protected notes groups still require moderator review (#3069).
        checked_changed_names = (
            [*changed_field_names, 'notes']
            if translation_note_update is not None and 'notes' not in changed_field_names
            else changed_field_names
        )
        _enforce_direct_edit_protection(
            locked=locked,
            changed_field_names=checked_changed_names,
            provenance_updates=validated_prov_updates,
            user=user,
            species_entry=species_entry,
            may_write_protected=may_write_protected,
        )

        next_version = max(locked.version, 1) + 1
        next_snapshot = build_public_crop_snapshot(locked)
        next_provenance, prov_changed = apply_provenance_for_edit(
            locked.field_provenance,
            changed_fields=checked_changed_names,
            provenance_updates=validated_prov_updates,
            current_snapshot=next_snapshot,
            user=user,
            new_version=next_version,
            is_moderator=can_write_protected_public_crop(user),
            proposal_author=proposal_author,
            proposed_provenance=proposed_provenance,
        )
        if not changed_field_names and translation_note_update is None and not prov_changed:
            return locked

        if 'variety' in changed_field_names:
            conflict = find_public_crop_identity_conflict(locked, variety=locked.variety)
            if conflict is not None:
                raise PublicCropIdentityConflictError(conflicting_public_crop=conflict)

        if prov_changed:
            locked.field_provenance = next_provenance
            changed_field_names.append('field_provenance')

        _save_edited_public_crop(
            locked,
            changed_field_names,
            user=user,
            translation_note_update=translation_note_update,
        )
        create_public_crop_revision(
            public_crop=locked,
            user=user,
            action=PublicCropRevision.ACTION_UPDATED,
            previous_snapshot=previous_snapshot,
        )
        return locked


def _save_edited_public_crop(
    public_crop: PublicCrop,
    changed_field_names: list[str],
    *,
    user: User | None,
    translation_note_update: tuple[str, str] | None = None,
) -> None:
    """Persist a direct edit as the next version, with its dependent rows."""
    errors = crop_specific_property_errors(public_crop)
    if errors:
        raise ApiValidationError(errors)
    update_fields = [*changed_field_names, 'version', 'updated_at']
    if 'variety' in changed_field_names:
        update_fields.append('variety_normalized')
    public_crop.version = max(public_crop.version, 1) + 1
    public_crop.save(update_fields=update_fields)
    if 'variety' in changed_field_names:
        prune_trade_names_for_variety(public_crop, user=user)
    if 'notes' in changed_field_names:
        sync_original_language_translation(public_crop)
    if translation_note_update is not None:
        set_public_crop_note_translation(
            public_crop, translation_note_update[0], translation_note_update[1],
        )


def _lock_public_crop_for_version_restore(
    public_crop: PublicCrop, base_version: int | None,
) -> PublicCrop:
    locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    _validate_base_version(locked, base_version)
    if locked.status != PublicCrop.STATUS_PUBLISHED:
        raise PublicCropStatusTransitionError(
            'Only a published crop can receive a version restore.',
            code='public_crop_not_published',
        )
    return locked


def public_crop_revision_values(
    public_crop: PublicCrop, revision: PublicCropRevision,
) -> dict[str, Any]:
    """The editable values of ``revision`` in the form a restore writes them.

    Historical snapshots are read without being rewritten: germination
    requirements are upgraded, light and family references normalized and
    companion notes reduced to the entry's original language.
    """
    from farm.germination import upgrade_germination_snapshot

    snapshot = upgrade_germination_snapshot(revision.snapshot)
    snapshot['light_requirement'] = normalize_crop_light(snapshot.get('light_requirement'))
    if isinstance(snapshot.get('companions'), list):
        language = (
            snapshot.get('original_language_code') or public_crop.original_language_code or 'de'
        )
        snapshot['companions'] = [
            {**item, 'notes': notes_of(item, language)} if isinstance(item, dict) else item
            for item in snapshot['companions']
        ]
    if 'recommended_planning_type' not in snapshot:
        # Versions from before #2395 planned perennially through the life cycle.
        snapshot['recommended_planning_type'] = legacy_planning_type(snapshot.get('life_cycle'))
    values = {}
    for field in PUBLIC_CROP_EDITABLE_FIELDS:
        value = snapshot.get(field, {} if field == 'specific_properties' else None)
        if field in PLANT_FAMILY_REFERENCE_FIELDS:
            value = coerce_plant_family_key(value)
        if field in {
            'botanical_name', 'seed_type', 'pests_diseases',
            'water_requirement', 'life_cycle', 'winter_hardiness', 'annual_harvest_window',
            'recommended_planning_type',
        } and value is None:
            value = ''
        values[field] = value
    return values


def _public_crop_version_changes(
    public_crop: PublicCrop,
    version: int,
    previous_snapshot: dict[str, Any],
    actors: tuple[User | None, ...],
) -> tuple[dict[str, Any], PublicCropRevision]:
    revision = public_crop.revisions.filter(version=version).first()
    if revision is None:
        raise PublicCropRevisionNotFoundError()
    if (
        revision.snapshot.get('variety') != previous_snapshot.get('variety')
        and not all(is_public_library_admin(actor) for actor in actors)
    ):
        raise PublicCropPermissionError(
            'Administrator privileges are required to restore a public crop variety.',
            code='public_crop_identity_admin_required',
        )

    values = public_crop_revision_values(public_crop, revision)
    changes = {
        field: value for field, value in values.items()
        if not _same_public_field_value(field, previous_snapshot.get(field), value)
    }
    if 'variety' in changes:
        conflict = find_public_crop_identity_conflict(public_crop, variety=changes['variety'])
        if conflict is not None:
            raise PublicCropIdentityConflictError(conflicting_public_crop=conflict)
    return changes, revision


def _snapshot_translations(snapshot: Mapping[str, Any]) -> dict[str, str] | None:
    raw = snapshot.get('translations')
    if not isinstance(raw, Mapping):
        return None
    cleaned: dict[str, str] = {}
    for code, text in raw.items():
        lang = normalize_language_code(code if isinstance(code, str) else None)
        if not lang or not isinstance(text, str):
            continue
        stripped = text.strip()
        if stripped:
            cleaned[lang] = stripped
    return cleaned


def _changed_translation_languages_since(
    public_crop: PublicCrop, target_version: int,
) -> set[str]:
    """Languages whose translation row changed in any revision after ``target_version``."""
    changed: set[str] = set()
    for changed_fields in public_crop.revisions.filter(
        version__gt=target_version,
    ).values_list('changed_fields', flat=True):
        if not isinstance(changed_fields, list):
            continue
        for entry in changed_fields:
            if not isinstance(entry, Mapping) or entry.get('field') != 'translations':
                continue
            old_map = entry.get('old_value') if isinstance(entry.get('old_value'), Mapping) else {}
            new_map = entry.get('new_value') if isinstance(entry.get('new_value'), Mapping) else {}
            for lang in set(old_map) | set(new_map):
                normalized = normalize_language_code(lang if isinstance(lang, str) else None)
                if normalized and old_map.get(lang) != new_map.get(lang):
                    changed.add(normalized)
    return changed


def _restore_public_crop_translations(
    public_crop: PublicCrop, target_translations: Mapping[str, str],
) -> None:
    existing = {
        row.language_code: row
        for row in PublicCropTranslation.objects.filter(public_crop=public_crop)
    }
    for lang, row in existing.items():
        if lang not in target_translations:
            row.delete()
    for lang, text in target_translations.items():
        row = existing.get(lang)
        if row is None:
            PublicCropTranslation.objects.create(
                public_crop=public_crop,
                language_code=lang,
                description=text,
            )
        elif row.description != text:
            row.description = text
            row.save(update_fields=['description', 'updated_at'])


def _restored_translations_for_version(
    locked: PublicCrop,
    version: int,
    target_revision: PublicCropRevision,
    previous_translations: Mapping[str, str],
) -> tuple[dict[str, str] | None, bool]:
    target_translations = _snapshot_translations(target_revision.snapshot)
    if target_translations is None:
        return None, False
    changed_langs = _changed_translation_languages_since(locked, version)
    if not changed_langs:
        return None, False
    candidate = dict(previous_translations)
    for lang in changed_langs:
        if lang in target_translations:
            candidate[lang] = target_translations[lang]
        else:
            candidate.pop(lang, None)
    return candidate, candidate != previous_translations


@transaction.atomic
def restore_public_crop_version(
    *,
    public_crop: PublicCrop,
    user: User | None,
    version: int,
    base_version: int | None = None,
    proposal: PublicCropChangeProposal | None = None,
) -> PublicCrop:
    from farm.services.public_crop_provenance import (
        apply_provenance_for_revert,
        can_write_protected_public_crop,
        find_published_species_entry,
        is_group_protected_in_map,
        protected_groups_touched,
    )

    _validate_public_crop_edit_user(user)
    locked = _lock_public_crop_for_version_restore(public_crop, base_version)
    species_entry = find_published_species_entry(locked, lock=True)
    ensure_public_crop_revision(locked)
    previous_snapshot = build_public_crop_snapshot(locked)
    previous_translations = locked.descriptions_by_language()
    previous_snapshot['translations'] = previous_translations
    actors = (user, proposal.proposed_by) if proposal is not None else (user,)
    changes, target_revision = _public_crop_version_changes(
        locked, version, previous_snapshot, actors,
    )
    next_translations, translations_changed = _restored_translations_for_version(
        locked, version, target_revision, previous_translations,
    )
    if proposal is not None:
        # Both versions are fixed, so a request from before the entry had two growth
        # durations can differ in these only by its format (#3500).
        ignored = {
            _RESTORE_VERSION_KEY, _RESTORE_BASE_VERSION_KEY, *GROWTH_DURATION_FIELDS.values(),
        }
        reviewed_changes, current_changes = (
            {field: value for field, value in values.items() if field not in ignored}
            for values in (proposal.proposed_data, _json_safe(changes))
        )
        if not _same_public_field_map(current_changes, reviewed_changes):
            raise PublicCropEditConflictError(
                'The requested version no longer matches the proposal.',
                current_version=locked.version,
            )
    protected_check_fields = (
        [*changes, 'notes'] if translations_changed and 'notes' not in changes else changes
    )
    protected = protected_groups_touched(
        locked, protected_check_fields, species_entry=species_entry,
    )
    if protected and not can_write_protected_public_crop(user):
        raise PublicCropProtectedFieldError(protected)

    for field, value in changes.items():
        set_crop_field_value(locked, field, value)
    restored_snapshot = build_public_crop_snapshot(locked)
    next_provenance = apply_provenance_for_revert(
        locked.field_provenance,
        target_revision.field_provenance,
        changed_fields=protected_check_fields,
        restored_snapshot=restored_snapshot,
        target_has_recorded_provenance=bool(target_revision.field_provenance),
    )
    prov_changed = next_provenance != (locked.field_provenance or {})
    if prov_changed and not can_write_protected_public_crop(user):
        current_prov = locked.field_provenance or {}
        protected_changed = sorted(
            group_key for group_key in set(current_prov) | set(next_provenance)
            if current_prov.get(group_key) != next_provenance.get(group_key)
            and (
                is_group_protected_in_map(current_prov, group_key)
                or is_group_protected_in_map(next_provenance, group_key)
            )
        )
        if protected_changed:
            raise PublicCropProtectedFieldError(protected_changed)
    if not changes and not translations_changed and not prov_changed:
        return locked

    update_field_names = list(changes)
    if prov_changed:
        locked.field_provenance = next_provenance
        update_field_names.append('field_provenance')
    _save_edited_public_crop(locked, update_field_names, user=user)
    if translations_changed and next_translations is not None:
        _restore_public_crop_translations(locked, next_translations)
    create_public_crop_revision(
        public_crop=locked,
        user=user,
        action=PublicCropRevision.ACTION_RESTORED,
        previous_snapshot=previous_snapshot,
        restored_from_version=version,
    )
    return locked


@transaction.atomic
def queue_public_crop_version_restore(
    *,
    public_crop: PublicCrop,
    user: User,
    version: int,
    base_version: int | None,
    origin_api: bool,
    origin_declared_agent: bool,
    source_project: Project | None = None,
) -> PublicCrop | PublicCropChangeProposal:
    from farm.services.public_crop_proposal_dedupe import submit_restore_proposal

    _validate_public_crop_edit_user(user)
    locked = _lock_public_crop_for_version_restore(public_crop, base_version)
    if version == locked.version:
        return locked
    previous_snapshot = build_public_crop_snapshot(locked)
    changes, _target_revision = _public_crop_version_changes(
        locked, version, previous_snapshot, (user,),
    )
    if not changes:
        return locked

    candidate = copy.copy(locked)
    for field, value in changes.items():
        set_crop_field_value(candidate, field, value)
    if errors := crop_specific_property_errors(candidate):
        raise ApiValidationError(errors)
    result = submit_restore_proposal(
        public_crop=locked,
        user=user,
        changes=changes,
        restore_version=version,
        restore_base_version=locked.version,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        source_project=source_project,
    )
    return result.proposal if result.proposal is not None else locked


def public_crop_proposed_restore_version(proposal: PublicCropChangeProposal) -> int | None:
    # Client proposal serializers exclude private approval metadata.
    if proposal.kind != PublicCropChangeProposal.KIND_EDIT:
        return None
    return proposal.proposed_data.get(_RESTORE_VERSION_KEY)


def public_crop_restore_base_version(proposal: PublicCropChangeProposal) -> int | None:
    """The version a restore proposal was requested on, if it is one."""
    if public_crop_proposed_restore_version(proposal) is None:
        return None
    return proposal.proposed_data.get(_RESTORE_BASE_VERSION_KEY)


def approve_public_crop_version_restore(
    proposal: PublicCropChangeProposal, user: User,
) -> PublicCrop:
    if not is_public_library_moderator(user):
        raise PublicCropPermissionError(
            'Moderator privileges are required.', code='moderator_required',
        )
    return restore_public_crop_version(
        public_crop=proposal.public_crop,
        user=user,
        version=proposal.proposed_data[_RESTORE_VERSION_KEY],
        base_version=proposal.proposed_data[_RESTORE_BASE_VERSION_KEY],
        proposal=proposal,
    )


def _seed_packages_payload_from_crop(crop: Crop) -> list[dict[str, Any]]:
    return [
        {
            'size_value': float(package.size_value),
            'size_unit': package.size_unit,
            'evidence_text': package.evidence_text,
            'last_seen_at': package.last_seen_at.isoformat() if package.last_seen_at else None,
        }
        for package in crop.seed_packages.order_by('size_unit', 'size_value')
    ]


def normalize_identity_value(value: str | None) -> str:
    """Normalize values used for duplicate identity comparisons."""
    compacted = re.sub(r'\s+', ' ', (value or '').strip())
    return compacted.lower()


# Species-invariant public fields (see CROP_SPECIES_INVARIANT_FIELDS): they
# describe the crop species, so only the species-level (general) public entry
# carries them. rotation_break_years is not a PublicCrop field.
PUBLIC_SPECIES_INVARIANT_FIELDS = ('crop_family', 'nutrient_demand')


def build_public_crop_payload(
    crop: Crop,
    *,
    public_variety: str | None = None,
    source_crop: Crop | None = None,
    crop_species: CropSpecies | None = None,
    original_language_code: str | None = None,
    include_specific_properties: bool = True,
    companion_note_language: str | None = None,
    retained_public_crop: PublicCrop | None = None,
    explicit_fields: Collection[str] = (),
    include_recommendation: bool = False,
) -> dict[str, Any]:
    """The public-entry fields taken from ``crop``.

    ``include_recommendation`` (new entries only) seeds the library's
    recommended planning type from the crop's effective default planning type
    (#2395). Updates never send it: the recommendation is edited in the library
    and a later change of the farm's default does not rewrite it.

    ``source_crop`` overrides which project crop the entry records as its
    origin. It differs from ``crop`` only when a Sorte's publish creates the
    species-level entry alongside it: most values come from the Sorte, but the
    entry belongs to the project's general Kultur, which is the row that later
    updates it (see :func:`ensure_general_public_crop`).

    Whenever a ``crop_species`` is linked (passed explicitly or already on the
    origin crop), ``payload['name']`` is derived from that species' canonical
    name for ``original_language_code`` rather than copied from the private
    project crop's free-text name, so synonyms and local labels never diverge
    from the species identity.

    ``crop_family`` and ``nutrient_demand`` follow the same rule as the whole
    Sorte -> Kultur value model: a species-linked variety entry never carries
    them (the library UI resolves them from the species entry), and the
    species-level entry takes them from the project's general Kultur rather
    than from the Sorte being published.
    """
    # Inheritable fields are resolved to the Sorte's effective value; the public
    # entry must carry that, not the blank stored on the Sorte. Species-invariant
    # fields are resolved explicitly further down.
    payload = _resolved_copy_fields(crop)
    payload['plant_health'] = publication_plant_health(
        resolve_crop_field(crop, 'plant_health'),
        existing_value=retained_public_crop.plant_health if retained_public_crop else None,
    )[0]
    if not include_specific_properties:
        general = source_crop or get_general_crop(crop)
        payload['specific_properties'] = (
            copy.deepcopy(general.specific_properties)
            if general and (
                'specific_properties' not in effective_library_pinned_fields(general)
            ) else {}
        )
    if public_variety is not None:
        payload['variety'] = public_variety
    payload['seed_packages'] = _seed_packages_payload_from_crop(crop)
    origin_crop = source_crop or crop
    effective_species = crop_species or origin_crop.crop_species
    if effective_species is not None:
        payload['name'] = effective_species.canonical_name(original_language_code)
    elif source_crop is not None:
        payload['name'] = source_crop.name
    payload['source_project_crop'] = origin_crop
    payload['source_project'] = origin_crop.project
    payload['published_at'] = timezone.now()

    is_general_entry = not (payload['variety'] or '').strip()
    if is_general_entry:
        payload.update(dict.fromkeys(VARIETY_ONLY_COPY_FIELDS, ''))
        general_source = source_crop or get_general_crop(crop) or crop
        # Only the species-level entry carries neighbours, taken from the Kultur;
        # pinned ones stay local (an update keeps the entry's list).
        if COMPANIONS_FIELD not in get_library_pinned_fields(general_source):
            payload[COMPANIONS_FIELD], _skipped = library_companions(
                general_source, _linked_entry_companions(general_source),
            )
            payload[COMPANIONS_FIELD] = companion_language_patch(payload[COMPANIONS_FIELD], companion_note_language)
        for field in PUBLIC_SPECIES_INVARIANT_FIELDS:
            if field in get_library_pinned_fields(general_source):
                payload.pop(field, None)
            else:
                payload[field] = get_crop_field_value(general_source, field)
    # Locally pinned values are never shared: a create falls back to the
    # entry's default, an update keeps the entry's value.
    for field in _public_payload_left_out_fields(
        crop,
        is_general_entry=is_general_entry,
        effective_species=effective_species,
        explicit_fields=explicit_fields,
    ):
        payload.pop(field, None)
    payload.update(_new_entry_recommendation(
        crop, source_crop, effective_species,
        is_general_entry=is_general_entry, include=include_recommendation,
    ))
    return payload


def _public_payload_left_out_fields(
    crop: Crop,
    *,
    is_general_entry: bool,
    effective_species: CropSpecies | None,
    explicit_fields: Collection[str],
) -> set[str]:
    left_out = set(effective_library_pinned_fields(crop))
    # A duration kept for a type the crop no longer offers is not shown, so not shared.
    left_out |= {
        field for item, field in GROWTH_DURATION_FIELDS.items()
        if item not in offered_growth_duration_types(crop)
    } - set(explicit_fields)
    # A new entry then stays unset, an existing one keeps its value.
    if holds_only_own_names(resolve_crop_field(crop, 'plant_health')):
        left_out.add('plant_health')
    if is_general_entry:
        return left_out
    # A variety entry does not own the species-invariant fields when a species
    # is assigned, and values the Sorte only inherits from its private Kultur
    # stay with the general entry (#2417, #3387), unless the caller names them
    # explicitly (a sync push the user chose).
    if effective_species is not None:
        left_out |= set(PUBLIC_SPECIES_INVARIANT_FIELDS)
    if inherits_from_general_crop(crop):
        left_out |= (
            variety_fields_left_to_general_entry(crop, crop_species=effective_species)
            - set(explicit_fields)
        )
    return left_out


def _new_entry_recommendation(
    crop: Crop, source_crop: Crop | None, species: CropSpecies | None, *,
    is_general_entry: bool, include: bool,
) -> dict[str, str]:
    """A new entry's recommended planning type from the publishing crop (#2395).

    A general entry takes its Kultur's effective default; a variety entry keeps
    inheriting (blank) when its general entry already recommends the same.
    Empty unless ``include`` (updates never send it).
    """
    if not include:
        return {}
    if is_general_entry:
        source = source_crop or get_general_crop(crop) or crop
        return {'recommended_planning_type': published_recommendation(source, None)}
    general_entry = find_general_public_crop(species) if species is not None else None
    return {'recommended_planning_type': published_recommendation(crop, general_entry)}


# Identity and non-curatable fields never carry contributor source citations.
_NON_CONTRIBUTOR_PROVENANCE_GROUPS = frozenset({'variety', 'seed_packages'})


def _contributed_provenance_groups_from_payload(
    payload: Mapping[str, Any],
) -> list[str]:
    """Canonical provenance group keys carrying a populated value in ``payload``."""
    from farm.services.public_crop_provenance import field_group_key

    groups: list[str] = []
    seen: set[str] = set()
    for field in PUBLIC_CROP_EDITABLE_FIELDS:
        if field not in payload:
            continue
        if is_unset_crop_value(_json_safe(payload[field])):
            continue
        group_key = field_group_key(field)
        if group_key in _NON_CONTRIBUTOR_PROVENANCE_GROUPS or group_key in seen:
            continue
        seen.add(group_key)
        groups.append(group_key)
    return groups


def _preview_crop_for_species(
    crop: Crop,
    crop_species: CropSpecies | None,
    parent: Crop | None,
) -> Crop:
    """In-memory copy of ``crop`` reflecting its target ``crop_species`` and ``parent``."""
    if crop_species is None or crop.crop_species_id == crop_species.pk:
        return crop
    preview_crop = copy.copy(crop)
    preview_crop.crop_species = crop_species
    preview_crop._resolved_general_crop = parent
    return preview_crop


def _filter_provenance_to_groups(
    provenance: Mapping[str, Any] | None,
    allowed_groups: Collection[str],
) -> dict[str, Any]:
    if not provenance:
        return {}
    allowed = set(allowed_groups)
    return {group: meta for group, meta in provenance.items() if group in allowed}


def contributed_provenance_groups_for_publication(
    *,
    crop: Crop,
    crop_species: CropSpecies | None,
    original_language_code: str | None = None,
    publish_as_general: bool = False,
    parent: Crop | None = None,
    update_target: PublicCrop | None = None,
    companion_note_language: str | None = None,
    primary_payload: Mapping[str, Any] | None = None,
    pending_parent_id: int | None = None,
) -> list[str]:
    """Provenance groups whose values this publication actually contributes (#2706).

    Derived directly from :func:`build_public_crop_payload` so the UI and
    moderation queue follow the same inheritance, species-invariant, missing
    required-field, and local-pin rules as the stored entry.
    """
    public_variety = _resolve_public_variety(publish_as_general)
    effective_crop = _preview_crop_for_species(crop, crop_species, parent)
    payload = primary_payload if primary_payload is not None else build_public_crop_payload(
        effective_crop,
        public_variety=public_variety,
        crop_species=crop_species,
        original_language_code=original_language_code,
        companion_note_language=companion_note_language,
        retained_public_crop=update_target,
        include_recommendation=update_target is None,
    )
    groups = _contributed_provenance_groups_from_payload(payload)
    resolved_variety = public_variety if public_variety is not None else crop.variety
    is_general_entry = not (resolved_variety or '').strip()
    creates_general_entry = (
        not is_general_entry
        and update_target is None
        and pending_parent_id is None
        and crop_species is not None
        and find_general_public_crop(crop_species) is None
    )
    if creates_general_entry:
        general_source = parent or effective_crop
        general_payload = build_public_crop_payload(
            general_source,
            public_variety='',
            source_crop=parent,
            crop_species=crop_species,
            original_language_code=original_language_code,
            companion_note_language=companion_note_language,
            include_recommendation=True,
            include_specific_properties=False,
        )
        seen = set(groups)
        for group_key in _contributed_provenance_groups_from_payload(general_payload):
            if group_key not in seen:
                seen.add(group_key)
                groups.append(group_key)
    return groups


def normalize_language_code(value: str | None) -> str:
    """A supported content language code, or '' when unsupported/missing."""
    return normalize_language_tag(value)


def sync_original_language_translation(public_crop: PublicCrop) -> None:
    """Mirror ``notes`` into the entry's original-language translation row.

    ``notes`` stays the original-language copy (imports into projects and
    older consumers read it directly); the translation rows are the
    multi-language source of truth. Writing both keeps the two consistent
    without a second free-text field in the publishing UI.

    Translations in *other* languages are never touched here — they are
    editorial content that belongs to the library entry, not to the
    publisher's project crop.
    """
    language_code = normalize_language_code(public_crop.original_language_code)
    if not language_code:
        return
    description = (public_crop.notes or '').strip()
    if description:
        PublicCropTranslation.objects.update_or_create(
            public_crop=public_crop,
            language_code=language_code,
            defaults={'description': description},
        )
    else:
        PublicCropTranslation.objects.filter(
            public_crop=public_crop,
            language_code=language_code,
        ).delete()


def public_crop_note_in_language(
    public_crop: PublicCrop,
    language_code: str | None,
) -> tuple[str, str]:
    """The entry's stored description in ``language_code`` without cross-language fallback.

    Returns ``(text, language_code_used)``. When ``language_code`` is empty or
    unsupported, returns ``(public_crop.notes, original_language_code)``.
    """
    original_lang = normalize_language_code(public_crop.original_language_code)
    target_lang = normalize_language_code(language_code)
    if not target_lang:
        return (public_crop.notes or ''), original_lang
    descriptions = public_crop.descriptions_by_language()
    if target_lang in descriptions:
        return descriptions[target_lang], target_lang
    if target_lang == original_lang:
        return (public_crop.notes or ''), original_lang
    return '', target_lang


def set_public_crop_note_translation(
    public_crop: PublicCrop,
    language_code: str | None,
    description: str,
) -> None:
    """Upsert or clear a single ``PublicCropTranslation`` row without touching other languages."""
    target_lang = (
        normalize_language_code(language_code)
        or normalize_language_code(public_crop.original_language_code)
    )
    if not target_lang:
        return
    cleaned = (description or '').strip()
    if cleaned:
        PublicCropTranslation.objects.update_or_create(
            public_crop=public_crop,
            language_code=target_lang,
            defaults={'description': cleaned},
        )
    else:
        PublicCropTranslation.objects.filter(
            public_crop=public_crop,
            language_code=target_lang,
        ).delete()


def _unambiguous_library_note_language(public_crop: PublicCrop, notes: str | None) -> str:
    """The unique supported language whose exact entry text equals ``notes``, or ''."""
    cleaned = (notes or '').strip()
    if not cleaned:
        return ''
    matches: set[str] = set()
    original_lang = normalize_language_code(public_crop.original_language_code)
    if original_lang and (public_crop.notes or '').strip() == cleaned:
        matches.add(original_lang)
    for lang, description in public_crop.descriptions_by_language().items():
        normalized = normalize_language_code(lang)
        if normalized and (description or '').strip() == cleaned:
            matches.add(normalized)
    return next(iter(matches)) if len(matches) == 1 else ''


def replace_public_crop_translations(
    *,
    public_crop: PublicCrop,
    user: User | None,
    descriptions: dict[str, str],
) -> PublicCrop:
    """Upsert the public description for the supplied languages.

    Languages present with blank text are removed; languages not mentioned at
    all are left untouched, because "I did not fill in English yet" must not
    mean "delete the English version". At least one non-empty language has to
    remain — an entry with no description in any language would render as an
    empty card.

    ``notes`` is kept in step with the original language so the import-into-a-
    project path keeps copying real text.
    """
    _validate_public_crop_edit_user(user)

    cleaned: dict[str, str] = {}
    for language_code, description in descriptions.items():
        normalized_code = normalize_language_code(language_code)
        if not normalized_code:
            continue
        cleaned[normalized_code] = (description or '').strip()

    with transaction.atomic():
        locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        existing = {
            row.language_code: row.description
            for row in PublicCropTranslation.objects.filter(public_crop=locked)
        }
        merged = {**existing, **cleaned}
        if not any(text.strip() for text in merged.values()):
            raise PublicCropStatusTransitionError(
                'At least one language version must have a description.',
                code='translation_required',
            )

        for language_code, description in cleaned.items():
            if description:
                PublicCropTranslation.objects.update_or_create(
                    public_crop=locked,
                    language_code=language_code,
                    defaults={'description': description},
                )
            else:
                PublicCropTranslation.objects.filter(
                    public_crop=locked,
                    language_code=language_code,
                ).delete()

        original_code = normalize_language_code(locked.original_language_code)
        if original_code and original_code in cleaned:
            locked.notes = cleaned[original_code]
            locked.save(update_fields=['notes', 'updated_at'])
        return locked


def detect_available_language_codes(crop: Crop) -> list[str]:
    """Languages a *project* crop already has public content for.

    Project crops are single-language by design (their text is the user's
    own input, never duplicated per UI language), so this reports the
    languages of the public entry that was already published from it, if any.
    """
    public_crop = (
        PublicCrop.objects
        .filter(source_project_crop=crop)
        .prefetch_related('translations')
        .order_by('-published_at', '-id')
        .first()
    )
    if public_crop is None:
        return []
    return sorted(public_crop.descriptions_by_language())


def get_public_required_field_gaps(crop: Crop, *, require_variety: bool = True) -> list[MissingRequiredField]:
    gaps: list[MissingRequiredField] = []
    if require_variety and not (crop.variety or '').strip():
        gaps.append(MissingRequiredField('variety', 'library.publishWizard.fields.variety'))

    is_perennial = (
        crop.recommended_planning_type if isinstance(crop, PublicCrop)
        else resolve_crop_planning_type(crop)
    ) == Crop.PLANNING_TYPE_PERENNIAL
    has_window = is_perennial and bool(resolve_crop_field(crop, 'annual_harvest_window'))
    if not has_window:
        missing_durations = [
            field for field in PUBLIC_REQUIRED_DURATIONS if resolve_crop_field(crop, field) is None
        ]
        if is_perennial and missing_durations:
            gaps.append(MissingRequiredField('annual_harvest_window', 'annualHarvest.window'))
        else:
            gaps.extend(
                MissingRequiredField(field, f'library.publishWizard.fields.{field}')
                for field in missing_durations
            )
    return gaps


PUBLISHABLE_CROP_SPECIES_STATUSES = (CropSpecies.STATUS_PUBLISHED, CropSpecies.STATUS_PROPOSED)


def resolve_publishing_crop_species(
    *, crop: Crop, crop_species_id: int | None, keep_species_id: int | None = None,
) -> CropSpecies | None:
    """A species usable as the publish target: published, or still pending moderation.

    A `proposed` species is intentionally allowed here so a user who just
    suggested a missing species inline doesn't have to wait for moderator
    approval before publishing their variety under it — the variety publishes
    right away and becomes fully official once the species is approved (the
    `CropSpecies` row is updated in place, so nothing needs to be relinked).
    `rejected` species are excluded, and so is a species a committed merge or
    swap retired (#2762), unless it is ``keep_species_id``: the species of the
    own entry this publish updates, which keeps its reference.
    """
    if crop_species_id:
        species = CropSpecies.objects.filter(
            id=crop_species_id, status__in=PUBLISHABLE_CROP_SPECIES_STATUSES,
        ).first()
    elif crop.crop_species and crop.crop_species.status in PUBLISHABLE_CROP_SPECIES_STATUSES:
        species = crop.crop_species
    else:
        species = None
    if species is not None and species.pk != keep_species_id and is_retired_species(species.pk):
        return None
    return species


def library_moved_entry_from(entry: PublicCrop, species_id: int | None) -> bool:
    """Whether the library itself moved ``entry`` away from ``species_id``.

    Among the relinks (single corrections or reviewed crop species changes)
    since the entry's last species change of any other kind, one left
    ``species_id``; later relinks may have moved it further. A species the
    entry got from a publish, or a project crop whose species was changed
    locally since, is no such evidence.
    """
    if species_id is None:
        return False
    revisions = (
        entry.revisions
        .order_by('-version', '-id')
        .values_list('action', 'changed_fields')
    )
    return revisions_moved_entry_from(revisions, species_id)


def revisions_moved_entry_from(
    revisions: Iterable[tuple[str, Any]], species_id: int | None,
) -> bool:
    """:func:`library_moved_entry_from` over an entry's ``(action, changed_fields)``
    revisions, newest first, so a caller checking many entries loads them in one query.
    """
    if species_id is None:
        return False
    for action, changed_fields in revisions:
        change = next(
            (
                item for item in changed_fields or []
                if isinstance(item, dict) and item.get('field') == 'crop_species'
            ),
            None,
        )
        if change is None:
            continue
        if action != PublicCropRevision.ACTION_SPECIES_RELINKED:
            return False
        if change.get('old_value') == species_id:
            return True
    return False


def library_species_for_update(
    *, crop: Crop, crop_species_id: int | None, update_target: PublicCrop | None,
) -> CropSpecies | None:
    """The species an existing own entry keeps on a renewed publish.

    A moderator may have moved the entry away from the crop's species since it
    was published (a relink or a reviewed crop species change) while the
    project crop keeps its own species. A republish without an explicit choice
    of another species (none sent, or the crop's own species the dialogs
    preselect) then keeps the library's species and name instead of writing
    the old ones back. Without such a library move, the crop's species wins as
    before: a species the project corrected itself is published.
    """
    if update_target is None or update_target.crop_species_id is None:
        return None
    if update_target.crop_species_id == crop.crop_species_id:
        return None
    explicit_other = crop_species_id not in (crop.crop_species_id, update_target.crop_species_id)
    if crop_species_id and explicit_other:
        return None
    if crop_species_id != update_target.crop_species_id and not library_moved_entry_from(
        update_target, crop.crop_species_id,
    ):
        return None
    return update_target.crop_species


def parent_entry_moved_by_library(parent: Crop | None, crop: Crop) -> bool:
    """Whether the library moved the general entry ``parent`` is linked to off the crop's species.

    The project keeps its crops on their species until it changes them itself,
    so a renewed publish of a variety must not follow that move on its own.
    A differing species alone is no evidence: the project may have moved its
    own group, which keeps the parent checks as they were.
    """
    if parent is None or not parent.source_public_crop_id or not crop.crop_species_id:
        return False
    entry = parent.source_public_crop
    if entry.crop_species_id is None or entry.crop_species_id == crop.crop_species_id:
        return False
    return library_moved_entry_from(entry, crop.crop_species_id)


def species_requested_under_parent(
    crop: Crop, parent: Crop | None, crop_species_id: int | None,
) -> int | None:
    """The species choice of a variety publish, with the crop's own species as no choice
    while the library has moved the parent's general entry off it.

    The publish dialogs preselect the crop's species; under such a parent the
    variety goes to the parent entry's species instead (the project crop
    keeps its own, see :func:`_prepare_variety_publication`).
    """
    if crop_species_id == crop.crop_species_id and parent_entry_moved_by_library(parent, crop):
        return None
    return crop_species_id


def _species_kept_under_moved_parent(
    parent: Crop | None, update_target: PublicCrop,
) -> CropSpecies | None:
    """An own variety entry already on the species the library moved its parent entry to."""
    parent_species_id = parent.source_public_crop.crop_species_id if parent else None
    if parent_species_id and update_target.crop_species_id == parent_species_id:
        return update_target.crop_species
    return None


def build_project_crop_payload(
    public_crop: PublicCrop,
    *,
    language_code: str | None = None,
) -> dict[str, Any]:
    payload = _copy_fields(public_crop)
    if is_species_level_entry(public_crop):
        payload.update(dict.fromkeys(VARIETY_ONLY_COPY_FIELDS, ''))
    if language_code is not None:
        description, used_language = public_crop.localized_description(language_code)
        payload['notes'] = description
        payload['notes_language_code'] = (
            normalize_language_code(used_language) if (description or '').strip() else ''
        )
    elif (public_crop.notes or '').strip():
        payload['notes_language_code'] = normalize_language_code(public_crop.original_language_code)
    else:
        description, used_language = public_crop.localized_description(None)
        payload['notes'] = description
        payload['notes_language_code'] = (
            normalize_language_code(used_language) if (description or '').strip() else ''
        )
    payload['crop_species'] = public_crop.crop_species
    payload['source_public_crop'] = public_crop
    payload['derived_from_public_crop'] = public_crop
    payload['source_public_version'] = public_crop.version
    payload['origin_type'] = Crop.ORIGIN_IMPORTED
    payload['is_modified_from_source'] = False
    # Taking a version over ends any earlier rejection: the copy is aligned again.
    payload['rejected_public_version'] = None
    return payload


class CropLinkConflictError(APIException):
    """A link/import decision no longer has an unambiguous target."""

    status_code = 409

    def __init__(self, code: str = 'crop_link_conflict') -> None:
        self.code = code
        self.message = 'Choose an unlinked existing crop before importing this entry.'
        super().__init__({'code': code, 'detail': self.message})

    def __str__(self) -> str:
        return self.message


class PublicCropSpeciesRetiredError(CropLinkConflictError):
    """The entry sits on a species a merge or swap retired, which the project does not use."""

    def __init__(self) -> None:
        self.code = 'crop_species_retired'
        self.message = (
            'This library entry belongs to a crop species that was merged into or '
            'replaced by another one; it can only be used in projects that already '
            'grow that crop species.'
        )
        APIException.__init__(self, {'code': self.code, 'detail': self.message})


def require_selectable_entry_species(
    public_crop: PublicCrop, *, project_id: int, current_species_id: int | None = None,
) -> None:
    """Refuse to bring a retired species into a project through a library entry (#2762).

    Importing, linking or copying an entry on a species a committed merge or
    swap retired would spread it to projects that never used it. A project
    that already grows the species (or a crop that already has it) may still
    take the entry, as with :func:`retired_choice_allowed` for project crops.
    """
    if not retired_choice_allowed(
        public_crop.crop_species_id,
        current_species_id=current_species_id,
        project_id=project_id,
    ):
        raise PublicCropSpeciesRetiredError()


class VarietyPublicationParentConflict(APIException):
    """The private parent or its public entry changed before publication."""

    status_code = 409

    def __init__(self, code: str, detail: str) -> None:
        super().__init__({'code': code, 'detail': detail})


IMPORT_CANDIDATE_MATCH_SPECIES = 'species'
IMPORT_CANDIDATE_MATCH_OFFICIAL_NAME = 'official_name'
IMPORT_CANDIDATE_MATCH_AMBIGUOUS_NAME = 'ambiguous_name'
IMPORT_CANDIDATE_MATCH_ALIAS = 'alias'

IMPORT_CANDIDATE_MATCH_TYPE_CHOICES: tuple[tuple[str, str], ...] = (
    (IMPORT_CANDIDATE_MATCH_SPECIES, 'Species match'),
    (IMPORT_CANDIDATE_MATCH_OFFICIAL_NAME, 'Unambiguous official species name match'),
    (IMPORT_CANDIDATE_MATCH_AMBIGUOUS_NAME, 'Ambiguous name match'),
    (IMPORT_CANDIDATE_MATCH_ALIAS, 'Synonym, regional name or alias match'),
)


def _official_species_names(species: CropSpecies) -> set[str]:
    """Normalized canonical name and supported-language common names of ``species``."""
    from config.languages import SUPPORTED_LANGUAGE_CODES
    from farm.utils import normalize_text

    names: set[str] = set()
    canonical = species.name_normalized or normalize_text(species.name)
    if canonical:
        names.add(canonical)
    for translation in species.translations.all():
        if translation.language_code not in SUPPORTED_LANGUAGE_CODES:
            continue
        common = translation.common_name_normalized or normalize_text(translation.common_name)
        if common:
            names.add(common)
    return names


def _ambiguous_published_species_names(
    *, names: set[str], exclude_species_id: int,
) -> set[str]:
    """Subset of ``names`` that also resolve to another published species."""
    if not names:
        return set()
    alias_filter = Q(name_normalized__in=names) | Q(
        translations__common_name_normalized__in=names,
    )
    for name in sorted(names):
        alias_filter |= Q(translations__search_text_normalized__icontains=f'\n{name}\n')
    rows = (
        CropSpecies.objects.filter(status=CropSpecies.STATUS_PUBLISHED)
        .exclude(pk=exclude_species_id)
        .filter(alias_filter)
        .values_list(
            'name_normalized',
            'translations__common_name_normalized',
            'translations__search_text_normalized',
        )
    )
    ambiguous: set[str] = set()
    for species_name, common_name, search_text in rows:
        if species_name in names:
            ambiguous.add(species_name)
        if common_name in names:
            ambiguous.add(common_name)
        if search_text:
            ambiguous.update(names.intersection(search_text.splitlines()))
    return ambiguous


def _unclassified_candidate_match_type(
    *,
    has_published_species: bool,
    normalized_name: str,
    official_names: set[str],
    ambiguous_names: set[str],
) -> str:
    if not has_published_species:
        return IMPORT_CANDIDATE_MATCH_AMBIGUOUS_NAME
    if normalized_name not in official_names:
        return IMPORT_CANDIDATE_MATCH_ALIAS
    if normalized_name in ambiguous_names:
        return IMPORT_CANDIDATE_MATCH_AMBIGUOUS_NAME
    return IMPORT_CANDIDATE_MATCH_OFFICIAL_NAME


def public_crop_import_candidates(*, public_crop: PublicCrop, project: Project) -> list[Crop]:
    """Identity matches first; names/aliases only suggest unclassified rows."""
    from farm.utils import normalize_text

    names = [public_crop.name]
    if public_crop.crop_species_id:
        names.extend(public_crop.crop_species.search_names())
    normalized = {normalize_text(name) for name in names if name}
    rows = (
        Crop.objects
        .filter(project=project)
        .select_related('crop_species')
        .prefetch_related('crop_species__translations')
    )
    if not public_crop.variety_normalized:
        rows = rows.filter(variety_normalized__isnull=True)
    else:
        rows = rows.filter(variety_normalized=public_crop.variety_normalized)
    identity = Q(pk__in=[])
    if public_crop.crop_species_id:
        identity = Q(crop_species_id=public_crop.crop_species_id)
    rows = rows.filter(identity | Q(crop_species__isnull=True, name_normalized__in=normalized))
    return sorted(
        rows, key=lambda row: (row.crop_species_id != public_crop.crop_species_id, row.pk),
    )


def classify_public_crop_import_candidates(
    *, public_crop: PublicCrop, candidates: Sequence[Crop],
) -> dict[int, str]:
    """Classify each ``import-preview`` candidate by how it matched ``public_crop``."""
    from farm.utils import normalize_text

    species = (
        public_crop.crop_species
        if public_crop.crop_species_id
        and public_crop.crop_species.status == CropSpecies.STATUS_PUBLISHED
        else None
    )
    official_names = _official_species_names(species) if species is not None else set()
    unclassified_names: dict[int, str] = {}
    official_candidates: set[str] = set()
    result: dict[int, str] = {}
    for crop in candidates:
        if public_crop.crop_species_id and crop.crop_species_id == public_crop.crop_species_id:
            result[crop.pk] = IMPORT_CANDIDATE_MATCH_SPECIES
            continue
        normalized = crop.name_normalized or normalize_text(crop.name) or ''
        unclassified_names[crop.pk] = normalized
        if normalized in official_names:
            official_candidates.add(normalized)
    ambiguous = (
        _ambiguous_published_species_names(
            names=official_candidates, exclude_species_id=species.pk,
        )
        if species is not None and official_candidates
        else set()
    )
    for crop_id, normalized in unclassified_names.items():
        result[crop_id] = _unclassified_candidate_match_type(
            has_published_species=species is not None,
            normalized_name=normalized,
            official_names=official_names,
            ambiguous_names=ambiguous,
        )
    return result


def _record_library_crop_revision(
    crop: Crop, before: dict[str, Any] | None, *, force: bool = False,
) -> list[str]:
    """Make the final crop and its preceding derived writes selectable together."""
    snapshot = _serialize_instance(crop)
    action = EntityRevision.ACTION_CREATED if before is None else EntityRevision.ACTION_UPDATED
    changed = _diff_changed_fields(before, snapshot) if before is not None else ['created']
    if changed or force:
        record_entity_revision(
            project=crop.project, entity_type='crop', object_id=crop.pk,
            action=action,
            snapshot=snapshot, display_name=_entity_display_name(crop), changed_fields=changed,
        )
    return changed


def _assign_unambiguous_notes_language(crop: Crop, public_crop: PublicCrop) -> None:
    if crop.notes_language_code or not (crop.notes or '').strip():
        return
    matched_lang = _unambiguous_library_note_language(public_crop, crop.notes)
    if matched_lang:
        crop.notes_language_code = matched_lang


def _resolve_pushed_notes_language(
    push_fields: Sequence[str],
    notes_language_code: str | None,
    crop: Crop,
    locked: PublicCrop,
) -> str | None:
    if 'notes' not in push_fields:
        return None
    return (
        normalize_language_code(notes_language_code)
        or normalize_language_code(crop.notes_language_code)
        or normalize_language_code(locked.original_language_code)
    )


def _validate_link_confirmation(
    *,
    establish_link: bool,
    pull_fields: Sequence[str] | None,
    push_fields: Sequence[str],
    pin_fields: Sequence[str],
    base_version: int | None,
    expected_updated_at: str | None,
) -> None:
    if push_fields and (
        not establish_link or pull_fields is None or type(base_version) is not int
        or not expected_updated_at
    ):
        raise CropLinkConflictError('invalid_link_confirmation')
    if not establish_link and (
        pull_fields is None or type(base_version) is not int
        or not expected_updated_at or pin_fields
    ):
        raise CropLinkConflictError('invalid_copy_confirmation')


def _copy_public_crop_fields_without_link(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    pull_fields: Sequence[str],
    before: dict[str, Any],
    language_code: str | None,
) -> Crop:
    crop.library_pinned_fields = []
    _validate_crop_identity_pull(crop, public_crop, pull_fields, initial_link=True)
    _pull_public_crop_fields(
        crop=crop, public_crop=public_crop, fields=pull_fields,
        language_code=language_code,
    )
    if crop.derived_from_public_crop_id is None:
        crop.derived_from_public_crop = public_crop
    crop.source_public_version = None
    crop.rejected_public_version = None
    crop.is_modified_from_source = (
        crop.is_modified_from_source
        or crop.derived_from_public_crop_id != public_crop.pk
        or bool(_public_crop_sync_changes(crop, public_crop))
    )
    errors = crop_specific_property_errors(crop)
    if errors:
        raise ApiValidationError(errors)
    crop.save(record_history=False)
    sync_crop_species_across_crop_group(crop)
    _record_library_crop_revision(crop, before, force=True)
    return crop


def _ensure_no_duplicate_general_crop_for_link(crop: Crop, public_crop: PublicCrop) -> None:
    if (crop.variety or '').strip() or not public_crop.crop_species_id:
        return
    if Crop.objects.filter(
        project_id=crop.project_id, crop_species_id=public_crop.crop_species_id,
        variety_normalized__isnull=True,
    ).exclude(pk=crop.pk).exists():
        raise CropLinkConflictError('duplicate_general_crop')


def link_project_crop_to_public_reference(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    pull_fields: Sequence[str] | None = None,
    base_version: int | None = None,
    expected_updated_at: str | None = None,
    pin_fields: Sequence[str] = (),
    establish_link: bool = True,
    push_fields: Sequence[str] = (),
    user: User | None = None,
    companion_note_language: str | None = None,
    contribution_policy: ContributionPolicy | None = None,
    proposed_provenance: Mapping[str, Any] | None = None,
    language_code: str | None = None,
    notes_language_code: str | None = None,
) -> Crop:
    """Resolve a private crop's explicit initial decisions and establish its link.

    This is a one-time baseline comparison (crop-as-linked vs. public
    source), not the same check as ``Crop._flag_source_divergence``, which
    compares a crop's *own* previous vs. current row on every save to
    detect edits made after an import. There is no "previous row" yet here.

    ``pull_fields`` is the user's per-field decision from the link
    confirmation: those fields take the entry's values. Explicit ``push_fields``
    publish only their selected values, and ``pin_fields`` retain private values
    against future synchronization. Unnamed differences remain local changes.
    The baseline is the resulting public version. All decisions, revisions and
    the link are committed together using the ordinary field-by-field sync.

    ``establish_link=False`` copies only the confirmed fields and preserves
    provenance without creating a sync link, baseline or pins. It requires
    both preview versions and refuses an already linked target.

    Without a decision (``None``, the per-Sorte "existing variety" link and
    older clients) no public value is copied — linking must never silently
    change local data. If the crop's own values then diverge from the entry,
    ``source_public_version`` is left unset so
    :func:`has_pending_public_crop_update` still offers the pull ("Kultur
    aktualisieren") flow.
    """
    _validate_link_confirmation(
        establish_link=establish_link,
        pull_fields=pull_fields,
        push_fields=push_fields,
        pin_fields=pin_fields,
        base_version=base_version,
        expected_updated_at=expected_updated_at,
    )
    if pull_fields is not None:
        pull_fields = _without_duration_alias(pull_fields, public_crop)
        _validate_sync_fields(crop, public_crop, pull_fields)
    with crop_identity_write(crop.project_id, nowait=False), revision_actor(user):
        public_crop = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        _validate_base_version(public_crop, base_version)
        Crop.objects.select_for_update().get(pk=crop.pk, project_id=crop.project_id)
        crop.refresh_from_db()
        if expected_updated_at is not None and crop.updated_at.isoformat() != expected_updated_at:
            raise CropLinkConflictError('crop_link_conflict')
        if public_crop.status != PublicCrop.STATUS_PUBLISHED or crop.source_public_crop_id:
            raise CropLinkConflictError()
        require_selectable_entry_species(
            public_crop, project_id=crop.project_id, current_species_id=crop.crop_species_id,
        )
        _ensure_no_duplicate_general_crop_for_link(crop, public_crop)
        if pull_fields is not None:
            _validate_sync_fields(crop, public_crop, pull_fields)
        source_payload = build_project_crop_payload(public_crop)
        tracked_fields = Crop._SOURCE_DIVERGENCE_TRACKED_FIELDS
        if not (public_crop.variety or '').strip():
            # A general (species-level) public entry has no variety of its own, so
            # the private crop naming a specific cultivar is an inherent
            # granularity difference between the two, not a sign the user edited
            # anything relative to the source it's being linked to.
            tracked_fields = tracked_fields - {'variety'} - VARIETY_ONLY_COPY_FIELDS

        before = _serialize_instance(crop)
        crop.crop_species = public_crop.crop_species
        if not establish_link:
            return _copy_public_crop_fields_without_link(
                crop=crop,
                public_crop=public_crop,
                pull_fields=pull_fields or (),
                before=before,
                language_code=language_code,
            )
        if pull_fields is not None:
            # Explicit initial decisions use the same validation, normalization,
            # direct-edit and baseline rules as a later field-by-field sync.
            crop.origin_type = Crop.ORIGIN_IMPORTED
            result = sync_crop_with_public_entry(
                crop=crop, public_crop=public_crop, user=user,
                pull_fields=pull_fields, push_fields=push_fields, pin_fields=pin_fields,
                base_version=base_version, initial_link=True,
                companion_note_language=companion_note_language,
                contribution_policy=contribution_policy,
                proposed_provenance=proposed_provenance,
                language_code=language_code,
                notes_language_code=notes_language_code,
            )
            return result.crop
        validate_library_pinned_fields(crop, pin_fields, is_linked=True)
        crop.library_pinned_fields = sorted(set(pin_fields))
        _assign_unambiguous_notes_language(crop, public_crop)
        is_modified = any(
            not _same_public_field_value(
                _PAYLOAD_FIELD_BY_ATTNAME.get(field, field),
                getattr(crop, field),
                source_payload.get(_PAYLOAD_FIELD_BY_ATTNAME.get(field, field)),
            )
            for field in tracked_fields
        )
        crop.source_public_crop = public_crop
        # Computed after crop_species is reassigned above, so this sees the same
        # species-invariant-field exclusions has_pending_public_crop_update() will
        # see later (public_crop_field_changes reads crop.crop_species_id).
        remaining_changes = public_crop_field_changes(crop, public_crop)
        crop.source_public_version = None if remaining_changes else public_crop.version
        crop.origin_type = Crop.ORIGIN_IMPORTED
        errors = crop_specific_property_errors(crop)
        if errors:
            raise ApiValidationError(errors)
        validate_crop_identity(crop)
        crop.save(record_history=False)
        # Crop.save() flags divergence against the pre-link row; the link sets
        # its own baseline flag instead of running the divergence pass again.
        Crop.objects.filter(pk=crop.pk).update(is_modified_from_source=is_modified)
        crop.is_modified_from_source = is_modified
        sync_crop_species_across_crop_group(crop)
        _record_library_crop_revision(crop, before, force=True)
    return crop


_UNRESOLVED_UPDATE_TARGET = object()


class PublicCropUnlinkError(Exception):
    """Raised when a crop's library link may not be removed."""

    def __init__(self, message: str, *, code: str) -> None:
        super().__init__(message)
        self.message = message
        self.code = code


_UNPUBLISHED_LINK_REASONS = {
    PublicCrop.STATUS_WITHDRAWN: 'entry_withdrawn',
    PublicCrop.STATUS_REMOVED: 'entry_removed',
}


def unpublished_link_reason(crop: Crop) -> str | None:
    """``entry_withdrawn`` / ``entry_removed`` while the linked entry is not published, else None.

    Reads ``crop.source_public_crop`` — the copy attached (and possibly cached)
    on ``crop`` itself. A caller that already holds a *freshly* fetched
    `PublicCrop` row for the same entry should read its status directly
    instead (see `unpublished_reason_for_status`): `crop` may have been loaded
    earlier in the request, before a concurrent status change.
    """
    public_crop = crop.source_public_crop
    if public_crop is None:
        return None
    return unpublished_reason_for_status(public_crop.status)


def unpublished_reason_for_status(status: str) -> str | None:
    """``entry_withdrawn`` / ``entry_removed`` for a `PublicCrop.status` value, else None."""
    return _UNPUBLISHED_LINK_REASONS.get(status)


def can_republish_withdrawn_entry(
    crop: Crop, user: User | None, update_target: PublicCrop | None = _UNRESOLVED_UPDATE_TARGET,
) -> bool:
    """Whether ``user`` may bring the crop's own withdrawn entry back by publishing again.

    A contributor's withdrawal is reversible (docs/crop-library-architecture.md
    §8); a removed entry is not (moderation decision), and a foreign withdrawn
    entry is not the user's to republish. The publish guard and the serializer's
    ``can_republish_public_crop`` both read this — the single predicate behind
    the offer and the endpoint — passing the same "entry a publish would
    target" value each already resolves for its own purposes
    (``find_owned_public_crop_for_update`` at write time,
    ``CropSerializer._resolve_owned_public_crop`` for the cheap list read), so
    neither call site adds an extra query.

    ``update_target`` narrows the check to "and that target is actually this
    withdrawn entry", not some other entry the user happens to own (e.g. their
    general Kultur's). Left at its sentinel default, that narrowing is skipped
    — only the caller in this module supplies it, since resolving it always
    costs a query and the serializer's list-safe resolver is a different
    per-request-cached function.
    """
    public_crop = crop.source_public_crop
    if (
        public_crop is None
        or public_crop.status != PublicCrop.STATUS_WITHDRAWN
        or user is None
        or public_crop.created_by_id != user.id
    ):
        return False
    if update_target is _UNRESOLVED_UPDATE_TARGET:
        return True
    return update_target is not None and update_target.id == public_crop.id


def resolve_public_crop_unlink_block(crop: Crop, user: User | None) -> str | None:
    """Why the crop's library link may not be removed right now, or None if it may.

    The single predicate behind both the ``unlink-public-crop`` endpoint and the
    serializer's ``can_unlink_public_crop``, so the UI offers the action exactly
    when the endpoint accepts it. A link to the user's own entry is refused only
    while that entry is published: withdrawing it is the way out then, and an
    unlinked copy would collide with it on its next publish. Once the entry is
    withdrawn or removed the duplicate risk is gone.
    """
    public_crop = crop.source_public_crop
    if public_crop is None:
        return 'crop_not_linked'
    if (
        user is not None
        and public_crop.status == PublicCrop.STATUS_PUBLISHED
        and public_crop.created_by_id == user.id
    ):
        return 'crop_link_owned'
    return None


_UNLINK_BLOCK_MESSAGES = {
    'crop_not_linked': 'The crop is not linked to a public entry.',
    'crop_link_owned': 'The crop is linked to your own public entry.',
}


def derive_written_link_markers(
    crop: Crop,
    previous_link_id: int | None,
    *,
    before: dict[str, Any] | None,
    record_history: bool,
) -> None:
    """Write the server-owned link markers of a crop write that changed its library link (#1252).

    ``origin_type``, ``source_public_version``, ``is_modified_from_source`` and
    ``rejected_public_version`` are never taken from the client. A crop saved
    with a new ``source_public_crop`` (the library pick of the crop form) gets
    the baseline of a sync link: the entry's version, modified when its values
    differ from the entry's (:func:`_public_crop_sync_changes`), as the link
    created with a new Kultur. A removed link clears what the update model
    reads, like :func:`unlink_crop_from_public_entry`; provenance stays.

    Runs after the caller saved the row without a revision, as
    :func:`link_project_crop_to_public_reference` does: the comparison reads
    the saved crop and its relations, and a queryset write keeps
    ``Crop._flag_source_divergence`` from reading a relink as a local edit.
    The revision is recorded once the markers are set (``before`` is ``None``
    for a new crop).
    """
    if crop.source_public_crop_id == previous_link_id:
        return
    public_crop = crop.source_public_crop
    if public_crop is None:
        markers: dict[str, Any] = {'source_public_version': None, 'rejected_public_version': None}
    else:
        markers = {
            'origin_type': Crop.ORIGIN_IMPORTED,
            'source_public_version': public_crop.version,
            'is_modified_from_source': bool(_public_crop_sync_changes(crop, public_crop)),
            'rejected_public_version': None,
        }
    Crop.all_objects.filter(pk=crop.pk).update(**markers)
    for field, value in markers.items():
        setattr(crop, field, value)
    if record_history:
        _record_library_crop_revision(crop, before, force=True)


def unlink_crop_from_public_entry(*, crop: Crop, user: User | None) -> Crop:
    """Remove a crop's sync link to a public entry.

    Clears only the link the update model reads (`source_public_crop`,
    `source_public_version`, `rejected_public_version`); no crop value, no
    provenance (`derived_from_public_crop`), no `origin_type` and nothing in
    the public library changes. `is_modified_from_source` stays: provenance
    readers (`description_language_code`) still need to know whether the
    copy's values are the library's, and a relink recomputes it anyway.
    Linked Sorten keep their own links. See
    :func:`resolve_public_crop_unlink_block` for when it is refused.

    Saved through `Crop.save()` so the change is a normal crop revision in the
    project history and can be restored from there.
    """
    with crop_identity_write(crop.project_id):
        crop.refresh_from_db()
        block = resolve_public_crop_unlink_block(crop, user)
        if block is not None:
            raise PublicCropUnlinkError(_UNLINK_BLOCK_MESSAGES[block], code=block)
        public_crop = crop.source_public_crop
        # Keep (or, for a link written by a queryset update, record) provenance.
        crop.derived_from_public_crop_id = crop.derived_from_public_crop_id or public_crop.id
        crop.source_public_crop = None
        crop.source_public_version = None
        crop.rejected_public_version = None
        # Pins only mean something against a link.
        crop.library_pinned_fields = []
        crop.save()
    return crop


class PublicCropSyncFieldsError(Exception):
    """Raised when a sync names fields outside the compared set or not pushable."""

    def __init__(self, fields: list[str], *, code: str = 'invalid_public_crop_sync_fields') -> None:
        super().__init__(f"Invalid public crop sync fields: {', '.join(fields)}")
        self.fields = fields
        self.code = code


def validate_contributed_values(crop: Crop, fields: Iterable[str]) -> None:
    """Refuse a contribution whose local values the crop's own validation rejects.

    The same for every account and every route (#2419): an invalid value is
    neither published nor queued. Only the contributed fields count, so an
    unrelated legacy value of the crop does not block sharing another one.
    ``Crop.clean`` normalizes values in place, so it runs on a copy: checking
    must not change what is published. Part of #2419, so inactive with it.
    """
    from django.core.exceptions import ValidationError as DjangoValidationError

    if not contributor_trust_enabled():
        return

    try:
        copy.deepcopy(crop).clean()
    except DjangoValidationError as error:
        invalid = sorted(set(getattr(error, 'error_dict', {})) & set(fields))
        if invalid:
            raise PublicCropSyncFieldsError(invalid, code='invalid_contribution_values') from error


@dataclass(frozen=True)
class PublicCropSyncField:
    """One differing field of a linked crop and its public entry."""

    field: str
    local_value: Any
    public_value: Any
    pushable: bool
    # Kept locally right now (``Crop.library_pinned_fields``); the sync can release it.
    pinned: bool = False
    # May be kept locally: a pinnable field with a local value.
    pinnable: bool = False
    # Why it may not be shared (``PUSH_BLOCKED_*``); ``None`` exactly when ``pushable``.
    push_blocked_reason: str | None = None
    # Why it may not (``PIN_BLOCKED_*``); ``None`` exactly when ``pinnable``.
    pin_blocked_reason: str | None = None
    # Why taking the library value leaves the project's (``PULL_BLOCKED_*``, #1252).
    pull_blocked_reason: str | None = None
    # The local value is inherited from the project's general Kultur, not set on
    # the Sorte: sharing it is an explicit choice, never a default (#2417).
    local_inherited: bool = False
    # Effectively protected on the entry or its general species entry (#2418).
    protected: bool = False
    protected_inherited: bool = False
    requires_review_for_push: bool = False
    # Why sharing this value would wait for review (``REASON_*`` of the
    # contribution policy, #2419); ``None`` when it would publish directly.
    push_review_reason: str | None = None
    # Why sharing this value would publish directly (``REASON_*``, #2578);
    # ``None`` when it would wait for review or contributor trust is inactive.
    push_live_reason: str | None = None
    provenance: dict[str, Any] | None = None
    # The project's value is one a moderator did not accept (#3232), with the
    # note written specifically for this field's group when the reader may see it (#3361).
    not_accepted: bool = False
    moderator_note: str = ''


@dataclass(frozen=True)
class PublicCropSyncPreview:
    """Field-level differences and general moderator notes for ``public-sync`` (#3361)."""

    changes: list[PublicCropSyncField]
    moderator_notes: list[GeneralDecisionNote]


@dataclass(frozen=True)
class PublicCropSyncResult:
    crop: Crop
    public_crop: PublicCrop
    # 'synced' (pushed live or nothing to push), 'pending_moderation', or 'no_op'.
    operation: str
    proposal: PublicCropChangeProposal | None = None
    proposal_outcome: str | None = None
    # Which pushed groups went live and which wait for review (#2419).
    contribution: ContributionOutcome | None = None


def _sync_comparison_crop(crop: Crop, public_crop: PublicCrop) -> Crop:
    """``crop`` as the sync compares it: with the species the link sets.

    The species decides which fields a species-linked Sorte compares, so the
    preview, the validation and the resulting baseline must all read it from
    the entry. Only the id is read by the comparison; assigning it on a shallow
    copy leaves the caller's instance (and its relation cache) untouched.
    """
    if crop.crop_species_id == public_crop.crop_species_id:
        return crop
    comparison_crop = copy.copy(crop)
    comparison_crop.crop_species_id = public_crop.crop_species_id
    return comparison_crop


def _sync_compared_fields(
    crop: Crop, public_crop: PublicCrop, *, include_pinned: bool = False,
) -> list[str]:
    """The fields a sync compares, pulls and pushes between ``crop`` and ``public_crop``.

    ``variety`` is left out against a general (species-level) entry, the same
    rule as :func:`_owned_entry_is_locally_modified`: a Sorte linked to it (a
    ``publish_as_general`` publish) differs by granularity, not by an edit, and
    neither pulling the blank nor pushing the Sorte's name would be a sync.
    Pinned fields are left out too unless ``include_pinned`` (the preview and
    the decision that may release a pin).
    """
    fields = _compared_public_update_fields(
        _sync_comparison_crop(crop, public_crop), include_pinned=include_pinned,
    )
    if is_species_level_entry(public_crop):
        fields = [
            field for field in fields
            if field != 'variety' and field not in VARIETY_ONLY_COPY_FIELDS
        ]
    if not _compares_companions(crop, public_crop):
        fields = [field for field in fields if field != COMPANIONS_FIELD]
    return fields


def _public_crop_sync_changes(
    crop: Crop, public_crop: PublicCrop, *, include_pinned: bool = False,
) -> list[tuple[str, Any, Any]]:
    """:func:`public_crop_field_changes` restricted to :func:`_sync_compared_fields`."""
    compared = set(_sync_compared_fields(crop, public_crop, include_pinned=include_pinned))
    comparison_crop = _sync_comparison_crop(crop, public_crop)
    return [
        change
        for change in public_crop_field_changes(
            comparison_crop, public_crop, include_pinned=include_pinned,
        )
        if change[0] in compared
    ]


# Why a compared field cannot be shared, as the sync preview reports it.
PUSH_BLOCKED_IDENTITY = 'identity'
PUSH_BLOCKED_EMPTY = 'empty'
PUSH_BLOCKED_OWN_NAMES = 'own_names'


def _sync_local_values(crop: Crop, public_crop: PublicCrop) -> dict[str, Any]:
    """``crop``'s effective value per compared field, exactly as the sync compares it."""
    comparison_crop = _sync_comparison_crop(crop, public_crop)
    values = _comparable_copy_fields(_resolved_comparison_fields(comparison_crop))
    if _compares_companions(comparison_crop, public_crop):
        _add_companion_values(values, {}, comparison_crop, public_crop)
    return values


def _sync_unset_local_fields(
    crop: Crop, public_crop: PublicCrop, fields: Sequence[str],
) -> list[str]:
    """The ``fields`` for which ``crop`` holds no (effective) value of its own.

    An empty local value is never shared or kept locally: pushing it would
    clear the library's value, pinning it would keep nothing. Removing a value
    from the library is an edit of the entry itself.
    """
    if not fields:
        return []
    local = _sync_local_values(crop, public_crop)
    return sorted(field for field in set(fields) if is_unset_crop_value(local.get(field)))


def _validate_sync_fields(
    crop: Crop, public_crop: PublicCrop, fields: Sequence[str], *, include_pinned: bool = False,
) -> None:
    compared = _sync_compared_fields(crop, public_crop, include_pinned=include_pinned)
    unknown = sorted(set(fields) - set(compared))
    if unknown:
        raise PublicCropSyncFieldsError(unknown)


def public_crop_pushable_sync_fields(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    user: User | None,
    require_moderation: bool,
) -> set[str]:
    """The compared fields a sync may write into ``public_crop``.

    ``name`` is fixed once published. ``variety`` is the entry's identity:
    only its publisher or a library admin may rename it, and never through the
    moderation queue (proposals carry no identity changes). A pinned field is
    listed as well: the sync decision that names it under ``push_fields``
    releases the pin in the same step (see :func:`sync_crop_with_public_entry`),
    so a value is only ever shared while it is not pinned.
    """
    fields = (
        set(_sync_compared_fields(crop, public_crop, include_pinned=True))
        & set(PUBLIC_CROP_EDITABLE_FIELDS)
    )
    can_rename_variety = bool(
        user is not None
        and not require_moderation
        and (public_crop.created_by_id == user.id or is_public_library_admin(user))
    )
    if not can_rename_variety:
        fields.discard('variety')
    return fields


def build_public_crop_sync_preview(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    user: User | None,
    require_moderation: bool,
    contribution_policy: ContributionPolicy | None = None,
) -> PublicCropSyncPreview:
    """Every compared field where ``crop`` and ``public_crop`` differ.

    Pinned fields are listed too (flagged ``pinned``), so the sync is also where
    a pin can be released. Also answers for an entry the crop is not linked to
    yet (the link confirmation): the comparison then assumes the species the
    link would set (see :func:`_sync_comparison_crop`). An entry the crop only
    owns and is not linked to yet still offers pins: the sync links the crop
    before it saves them (see :func:`sync_crop_with_public_entry`). A field
    without a local value can only take the library's value: it is neither
    ``pushable`` nor ``pinnable`` (reason ``empty``).
    """
    from farm.services.public_crop_provenance import (
        can_write_protected_public_crop,
        effective_group_provenance,
        field_group_key,
        find_published_species_entry,
        is_group_effectively_protected,
    )

    policy = contribution_policy or ContributionPolicy.legacy(
        require_moderation=require_moderation, user=user,
    )
    pushable = public_crop_pushable_sync_fields(
        crop=crop, public_crop=public_crop, user=user,
        require_moderation=require_moderation or not policy.publishes_everything,
    )
    pinned = effective_library_pinned_fields(crop)
    explicit_pins = get_library_pinned_fields(crop)
    inherited = set(build_inherited_crop_values(_sync_comparison_crop(crop, public_crop)))
    species_entry = find_published_species_entry(public_crop)
    can_edit_protected = can_write_protected_public_crop(user)
    sync_changes = list(_public_crop_sync_changes(crop, public_crop, include_pinned=True))
    # Inactive (#2419 activation): only protected values are flagged, as before.
    trust_active = contributor_trust_enabled()
    routing = _preview_push_routing(
        policy, public_crop=public_crop, species_entry=species_entry,
        values={
            field: local_value for field, local_value, _public in sync_changes
            if field in pushable and not is_unset_crop_value(local_value)
        },
    )
    visible_changes = [
        (field, local_value, public_value)
        for field, local_value, public_value in sync_changes
        if not is_derived_germination_difference(field, local_value, public_value)
    ]
    not_accepted = not_accepted_values(
        crop, public_crop, (change for change in visible_changes if change[0] not in pinned),
    )
    notes = readable_decision_notes(
        crop, not_accepted, user, field_order=[field for field, _, _ in visible_changes],
    )
    preview = []
    for field, local_value, public_value in visible_changes:
        pin_blocked_reason = library_pin_blocked_reason(
            _sync_comparison_crop(crop, public_crop), field, local_value,
        )
        push_blocked_reason = (
            PUSH_BLOCKED_IDENTITY if field not in pushable
            else None if not is_unset_crop_value(local_value)
            else PUSH_BLOCKED_OWN_NAMES
            if field == 'plant_health' and holds_only_own_names(get_crop_field_value(crop, field))
            else PUSH_BLOCKED_EMPTY
        )
        group_key = field_group_key(field)
        is_protected, protected_inherited = is_group_effectively_protected(
            public_crop, group_key, species_entry=species_entry,
        )
        provenance = effective_group_provenance(
            public_crop, group_key, species_entry=species_entry,
        )
        preview.append(PublicCropSyncField(
            field=field,
            local_value=_json_safe(local_value),
            public_value=_json_safe(public_value),
            pushable=push_blocked_reason is None,
            push_blocked_reason=push_blocked_reason,
            pinned=field in pinned and (field != 'germination_types' or field in explicit_pins),
            pinnable=pin_blocked_reason is None,
            pin_blocked_reason=pin_blocked_reason,
            pull_blocked_reason=(
                library_pull_blocked_reason(crop, field, public_value)
                or _identity_pull_blocked_reason(
                    _sync_comparison_crop(crop, public_crop), public_crop, field,
                )
            ),
            local_inherited=field in inherited,
            protected=is_protected,
            protected_inherited=protected_inherited,
            requires_review_for_push=bool(
                push_blocked_reason is None and (
                    (trust_active and routing.route_of(field) == ROUTE_REVIEW)
                    or (is_protected and not can_edit_protected)
                )
            ),
            push_review_reason=(
                _preview_review_reason(routing, field)
                if trust_active and push_blocked_reason is None else None
            ),
            push_live_reason=(
                _preview_live_reason(routing, field)
                if trust_active and push_blocked_reason is None else None
            ),
            provenance=provenance,
            not_accepted=field in not_accepted,
            moderator_note=notes.field_notes.get(field, ''),
        ))
    return PublicCropSyncPreview(changes=preview, moderator_notes=notes.general_notes)


def _preview_push_routing(
    policy: ContributionPolicy,
    *,
    public_crop: PublicCrop,
    species_entry: PublicCrop | None,
    values: Mapping[str, Any],
) -> ContributionRouting:
    """How sharing ``values`` would be routed; a preview, the push routes again."""
    from farm.services.public_crop_contribution_policy import route_entry_edit

    if policy.reviews_everything:
        return ContributionRouting.build(
            (
                GroupRoute(group=field, fields=(field,), route=ROUTE_REVIEW,
                           reason=policy.review_reason or '')
                for field in values
            ),
            whole_review_reason=policy.review_reason,
        )
    try:
        prepared = prepare_public_crop_edit_values(public_crop, values)
    except ApiValidationError:
        prepared = dict(values)
    return route_entry_edit(
        policy, public_crop=public_crop, species_entry=species_entry, changes=prepared,
    )


def _preview_review_reason(routing: ContributionRouting, field: str) -> str | None:
    for route in routing.routes:
        if field in route.fields:
            return route.reason if route.route == ROUTE_REVIEW else None
    return None


def _preview_live_reason(routing: ContributionRouting, field: str) -> str | None:
    for route in routing.routes:
        if field in route.fields:
            return route.reason if route.route == ROUTE_LIVE else None
    return None


def _set_project_library_value(
    crop: Crop, field: str, value: Any, *, index: GeneralCropIndex | None = None,
) -> None:
    if field == 'plant_health':
        if value is None and get_crop_field_value(crop, field) is None:
            return
        effective = resolve_crop_field(crop, field, index)
        comparison = effective
        if get_crop_field_value(crop, field) is None and not plant_health_identities(effective):
            comparison = None
        if _same_public_field_value(field, comparison, value):
            return
        try:
            value = merge_official_plant_health(effective, value)
        except ModelValidationError as error:
            raise ApiValidationError({'plant_health': error.messages}) from error
    if library_pull_blocked_reason(crop, field, value) is not None:
        return
    set_crop_field_value(crop, field, value)


def library_pull_blocked_reason(crop: Crop, field: str, value: Any) -> str | None:
    """Why ``value`` from the library is not pulled into ``crop`` (``PULL_BLOCKED_*``).

    Library edits are range-checked, but an older entry may still hold a number
    a project crop would refuse (#1252). Such a field is not pullable: the pull
    skips it, keeps the project's value and the previews report it, while every
    other field still pulls. The crop's own stored value is never blocked.
    """
    if crop_number_range_error(field, value) is None or get_crop_field_value(crop, field) == value:
        return None
    return PULL_BLOCKED_OUT_OF_RANGE


def _identity_pull_blocked_reason(crop: Crop, public_crop: PublicCrop, field: str) -> str | None:
    """The conflict code if taking the entry's name or variety would duplicate another crop.

    An imported copy is renamed ("... (2)") to avoid exactly that, so the library
    value cannot be taken back (#3515).
    """
    if field not in ('name', 'variety'):
        return None
    try:
        _validate_crop_identity_pull(crop, public_crop, [field])
    except GeneralCropIdentityConflict as error:
        return error.default_code
    return None


def library_pull_blocked_fields(
    crop: Crop, public_crop: PublicCrop, fields: Iterable[str],
) -> list[str]:
    """The ``fields`` whose value in ``public_crop`` :func:`library_pull_blocked_reason` blocks."""
    remote = _copy_fields(public_crop)
    return [
        field for field in fields
        if field in remote and library_pull_blocked_reason(crop, field, remote[field]) is not None
    ]


def _resolve_pulled_notes(
    crop: Crop,
    public_crop: PublicCrop,
    *,
    language_code: str | None = None,
) -> tuple[str, str]:
    crop_lang = normalize_language_code(crop.notes_language_code)
    if crop_lang:
        text, used_lang = public_crop_note_in_language(public_crop, crop_lang)
        original_lang = normalize_language_code(public_crop.original_language_code)
        if (text or '').strip() or crop_lang == original_lang:
            return text, (used_lang if (text or '').strip() else '')
    if language_code is not None:
        text, used_lang = public_crop.localized_description(language_code)
        return text, (normalize_language_code(used_lang) if (text or '').strip() else '')
    text = public_crop.notes or ''
    original_lang = normalize_language_code(public_crop.original_language_code)
    if text.strip():
        return text, original_lang
    fallback_text, fallback_lang = public_crop.localized_description(None)
    used_fallback = normalize_language_code(fallback_lang) if (fallback_text or '').strip() else ''
    return fallback_text, used_fallback


def _pull_public_crop_fields(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    fields: Sequence[str],
    index: GeneralCropIndex | None = None,
    language_code: str | None = None,
) -> list[str]:
    """Copy ``fields`` from ``public_crop`` onto ``crop`` (unsaved); returns the ones written.

    A field whose *effective* value already equals the entry's is left alone:
    on a Sorte that inherits it from its general Kultur, writing the same value
    as a raw one would turn live inheritance into a frozen local override.
    A pinned field is never overwritten; releasing the pin comes first.
    """
    remote = _copy_fields(public_crop)
    pulled_notes_lang: str | None = None
    if 'notes' in fields:
        remote['notes'], pulled_notes_lang = _resolve_pulled_notes(
            crop, public_crop, language_code=language_code,
        )
    effective = _resolved_comparison_fields(crop, index, public_crop=public_crop)
    pinned = effective_library_pinned_fields(crop)
    written = [
        field for field in fields
        if field != COMPANIONS_FIELD and field not in pinned
        and not _same_public_field_value(field, effective[field], remote[field])
        and library_pull_blocked_reason(crop, field, remote[field]) is None
    ]
    for field in written:
        _set_project_library_value(crop, field, remote[field], index=index)
    if 'notes' in fields and 'notes' not in pinned and pulled_notes_lang is not None:
        crop.notes_language_code = pulled_notes_lang
    if (
        COMPANIONS_FIELD in fields
        and COMPANIONS_FIELD not in pinned
        and _compares_companions(crop, public_crop)
        and replace_library_companions(crop, public_crop.companions)
    ):
        written.append(COMPANIONS_FIELD)
    return written


def _validate_crop_identity_pull(
    crop: Crop, public_crop: PublicCrop, fields: Sequence[str], *, initial_link: bool = False,
) -> None:
    from farm.utils import normalize_text

    prospective = copy.copy(crop)
    identity_fields = ['name', 'variety']
    _pull_public_crop_fields(
        crop=prospective, public_crop=public_crop,
        fields=[field for field in fields if field in identity_fields],
    )
    if initial_link or any(
        normalize_text(getattr(prospective, field)) != normalize_text(getattr(crop, field))
        for field in identity_fields
    ):
        validate_crop_identity(prospective)


def _queue_public_crop_edit_proposal(
    *,
    public_crop: PublicCrop,
    user: User | None,
    data: dict[str, Any],
    origin_api: bool,
    origin_declared_agent: bool,
    source_project: Project | None = None,
    source_crop: Crop | None = None,
    proposal_reason: str = '',
    proposed_provenance: Mapping[str, Any] | None = None,
) -> Any:
    from farm.services.public_crop_proposal_dedupe import submit_edit_proposal

    label = format_crop_display_name(public_crop.name, public_crop.variety)
    reason = (proposal_reason or '').strip()
    summary = (
        f'Update awaiting moderation: {label} — {reason}'
        if reason else f'Update awaiting moderation: {label}'
    )
    return submit_edit_proposal(
        public_crop=public_crop,
        user=user,
        data=data,
        summary=summary,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        source_project=source_project,
        source_crop=source_crop,
        proposed_provenance=proposed_provenance,
    )


def _apply_sync_push(
    *,
    crop: Crop,
    locked: PublicCrop,
    user: User | None,
    push_fields: Sequence[str],
    pushable: set[str],
    policy: ContributionPolicy,
    initial_link: bool,
    origin_api: bool,
    origin_declared_agent: bool,
    companion_note_language: str | None,
    proposal_reason: str,
    proposed_provenance: Mapping[str, Any] | None,
    notes_language_code: str | None = None,
) -> tuple[PublicCrop, PublicCropChangeProposal | None, str | None, ContributionOutcome]:
    """Write the pushed values: live groups as a new version, the rest as one proposal.

    The groups are routed by :mod:`farm.services.public_crop_contribution_policy`
    against the locked entry, so a mixed push publishes its low-risk groups and
    queues the others in the same transaction (#2419).
    """
    from farm.services.public_crop_contribution_policy import route_entry_edit
    from farm.services.public_crop_provenance import (
        find_published_species_entry,
        validate_contributor_proposed_provenance,
    )

    cleaned_provenance = validate_contributor_proposed_provenance(proposed_provenance, locked)
    validate_contributed_values(crop, push_fields)
    payload = build_public_crop_payload(
        crop, companion_note_language=companion_note_language, retained_public_crop=locked,
        explicit_fields=push_fields,
    )
    data = {field: payload[field] for field in push_fields if field in payload}
    target_notes_lang = (
        normalize_language_code(notes_language_code)
        or normalize_language_code(crop.notes_language_code)
        or normalize_language_code(locked.original_language_code)
    ) if 'notes' in data else ''
    species_entry = find_published_species_entry(locked, lock=True)
    previous_snapshot = build_public_crop_snapshot(locked)
    if target_notes_lang:
        previous_snapshot['notes'] = public_crop_note_in_language(locked, target_notes_lang)[0]
    prepared = prepare_public_crop_edit_values(locked, data)
    changes = {
        field: value for field, value in prepared.items()
        if not _same_public_field_value(field, previous_snapshot.get(field), _json_safe(value))
    }
    if policy.reviews_everything:
        routing = ContributionRouting.build(
            (), whole_review_reason=policy.review_reason,
        )
        live_data, review_data = {}, dict(data)
    else:
        routing = route_entry_edit(
            policy, public_crop=locked, species_entry=species_entry, changes=changes,
            sourced_groups=set(cleaned_provenance),
        )
        live_data, review_data = routing.split(data)
    if initial_link and review_data:
        _raise_link_review_required(routing)

    outcome = ContributionOutcome(routing=routing)
    updated = locked
    if live_data:
        updated, outcome.live_contribution = _publish_live_edit(
            crop=crop,
            locked=locked,
            user=user,
            data=live_data,
            routing=routing,
            policy=policy,
            allow_variety_rename='variety' in pushable,
            proposed_provenance=_provenance_for_fields(cleaned_provenance, live_data),
            origin_api=origin_api,
            origin_declared_agent=origin_declared_agent,
            notes_language_code=target_notes_lang if 'notes' in live_data else None,
        )
    if not review_data:
        return updated, None, None, outcome
    if 'notes' in review_data and target_notes_lang:
        review_data = {**review_data, NOTES_LANGUAGE_KEY: target_notes_lang}
    submission = _queue_public_crop_edit_proposal(
        public_crop=updated,
        user=user,
        data=review_data,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        source_project=crop.project,
        source_crop=crop,
        proposal_reason=proposal_reason,
        proposed_provenance=_provenance_for_fields(cleaned_provenance, review_data),
    )
    if submission.proposal is not None:
        from farm.services.live_contributions import record_contribution_routing

        record_contribution_routing(
            submission.proposal, routing, paired=outcome.live_contribution,
        )
    return updated, submission.proposal, submission.outcome, outcome


def _raise_link_review_required(routing: ContributionRouting) -> None:
    """Linking shares only what may go live; everything else waits for a sync."""
    from farm.services.public_crop_contribution_policy import REASON_PROTECTED

    reviewed = [route for route in routing.routes if route.route == 'review']
    if reviewed and all(route.reason == REASON_PROTECTED for route in reviewed):
        raise PublicCropProtectedFieldError([route.group for route in reviewed])
    raise PublicCropPermissionError(
        'Some shared values need review; link first and share them through the sync.',
        code='public_library_direct_edit_required',
    )


def _provenance_for_fields(
    provenance: Mapping[str, Any] | None, data: Mapping[str, Any],
) -> dict[str, Any]:
    from farm.services.public_crop_provenance import field_group_key

    if not provenance:
        return {}
    groups = {
        field_group_key(field)
        for field, value in data.items()
        if not is_unset_crop_value(_json_safe(value))
    }
    return {group: meta for group, meta in provenance.items() if group in groups}


def _publish_live_edit(
    *,
    crop: Crop | None,
    locked: PublicCrop,
    user: User | None,
    data: dict[str, Any],
    routing: ContributionRouting,
    policy: ContributionPolicy,
    allow_variety_rename: bool,
    proposed_provenance: Mapping[str, Any] | None,
    origin_api: bool,
    origin_declared_agent: bool,
    notes_language_code: str | None = None,
) -> tuple[PublicCrop, PublicCropChangeProposal | None]:
    """Apply the live groups as one version and record them for the moderators' feed."""
    from farm.services.live_contributions import record_live_edit
    from farm.services.public_crop_proposals import edit_proposal_base

    effective_notes_lang = (
        normalize_language_code(notes_language_code) if 'notes' in data else ''
    )
    base_info = edit_proposal_base(
        locked, data.keys(),
        notes_language_code=effective_notes_lang or None,
    )
    previous_version = locked.version
    updated = update_public_crop_directly(
        public_crop=locked,
        user=user,
        data=data,
        allow_variety_rename=allow_variety_rename,
        proposed_provenance=proposed_provenance or None,
        notes_language_code=effective_notes_lang or None,
    )
    if updated.version == previous_version or not policy.records_live_contributions:
        return updated, None
    recorded_data = (
        {**data, NOTES_LANGUAGE_KEY: effective_notes_lang}
        if effective_notes_lang else data
    )
    live = record_live_edit(
        public_crop=updated,
        user=user,
        data=recorded_data,
        base_info=base_info,
        routing=routing,
        source_crop=crop,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        proposed_provenance=proposed_provenance,
    )
    return updated, live


def _validate_and_compute_sync_pins(
    crop: Crop,
    public_crop: PublicCrop,
    pull_fields: Sequence[str],
    push_fields: Sequence[str],
    pin_fields: Sequence[str],
) -> tuple[set[str], set[str]]:
    from farm.germination import REQUIREMENT_LEGACY_VALUES

    not_pinnable = set(pin_fields) - set(library_pinnable_fields(crop))
    if not_pinnable:
        raise LibraryPinnedFieldsError(not_pinnable, code='library_pin_field_not_allowed')
    _validate_sync_fields(
        crop, public_crop, [*pull_fields, *push_fields, *pin_fields], include_pinned=True,
    )
    overlap = sorted(
        (set(pull_fields) & set(push_fields))
        | (set(pin_fields) & (set(pull_fields) | set(push_fields)))
        | (effective_library_pinned_fields(crop, fields=pin_fields) & set(push_fields))
        | (set(push_fields) & set(REQUIREMENT_LEGACY_VALUES)
           if 'germination_types' in pull_fields else set())
        | (set(pull_fields) & set(REQUIREMENT_LEGACY_VALUES)
           if 'germination_types' in push_fields else set())
    )
    if overlap:
        raise PublicCropSyncFieldsError(overlap)
    empty_pins = _sync_unset_local_fields(crop, public_crop, pin_fields)
    if empty_pins:
        raise LibraryPinnedFieldsError(empty_pins, code='library_pin_field_empty')
    empty_pushes = _sync_unset_local_fields(crop, public_crop, push_fields)
    if empty_pushes:
        raise PublicCropSyncFieldsError(empty_pushes, code='public_crop_sync_field_empty')
    previous_pins = get_library_pinned_fields(crop)
    next_pins = (previous_pins - set(pull_fields) - set(push_fields)) | set(pin_fields)
    decided = set(pull_fields) | set(push_fields)
    if 'germination_types' in decided:
        next_pins.difference_update(set(REQUIREMENT_LEGACY_VALUES) - set(pin_fields))
    if (
        'germination_types' in previous_pins and 'germination_types' not in pin_fields
        and decided.intersection(REQUIREMENT_LEGACY_VALUES)
    ):
        next_pins.discard('germination_types')
        next_pins.update(
            field for field in REQUIREMENT_LEGACY_VALUES
            if field not in decided and _has_effective_value(crop, field)
        )
    validate_library_pinned_fields(
        crop, sorted(next_pins), previous_fields=sorted(previous_pins), is_linked=True,
    )
    return previous_pins, next_pins


def _persist_synced_crop_baseline(
    *,
    crop: Crop,
    locked: PublicCrop,
    is_modified: bool,
    initial_link: bool,
    pushed_notes_lang: str | None,
) -> None:
    if initial_link:
        # Normalization precedes publication; history must also capture the
        # resulting version and divergence state as the completed link.
        crop.save(
            record_history=False,
            update_fields=[
                'source_public_crop', 'source_public_version', 'is_modified_from_source',
                'rejected_public_version', 'notes_language_code', 'updated_at',
            ],
        )
        sync_crop_species_across_crop_group(crop)
        return
    update_values: dict[str, Any] = {
        'source_public_crop': locked,
        'source_public_version': locked.version,
        'is_modified_from_source': is_modified,
        'rejected_public_version': None,
    }
    if pushed_notes_lang is not None:
        update_values['notes_language_code'] = crop.notes_language_code
    Crop.objects.filter(pk=crop.pk).update(**update_values)


def sync_crop_with_public_entry(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    user: User | None,
    pull_fields: Sequence[str],
    push_fields: Sequence[str],
    base_version: int | None,
    pin_fields: Sequence[str] = (),
    require_moderation: bool = False,
    origin_api: bool = False,
    origin_declared_agent: bool = False,
    companion_note_language: str | None = None,
    initial_link: bool = False,
    proposal_reason: str = '',
    proposed_provenance: Mapping[str, Any] | None = None,
    contribution_policy: ContributionPolicy | None = None,
    language_code: str | None = None,
    notes_language_code: str | None = None,
) -> PublicCropSyncResult:
    """Resolve every difference between a linked crop and its entry in one step.

    ``pull_fields`` take the entry's values locally (the same rules as the
    link's pull, :func:`_pull_public_crop_fields`); ``push_fields`` write the
    crop's effective values into the entry through the direct-edit path
    (:func:`update_public_crop_directly`), restricted to exactly those fields —
    or, for a contributor whose edits are moderated or touch an effectively
    protected field group (#2418), into one consolidated edit proposal.
    ``pin_fields`` keep the crop's value locally (``Crop.library_pinned_fields``).
    A pinned field the decision names under ``pull_fields`` or ``push_fields``
    is released first: that choice is the explicit "Fixierung lösen". Pinned
    fields the decision does not name stay pinned. Nothing to push creates no
    public version. Afterwards the crop's baseline is the entry's resulting
    version; a pin change is saved through :meth:`Crop.save`, so it shows in
    the project history. ``initial_link`` also saves the caller's new link,
    species and origin metadata when there are no pulls or changed pins.
    """
    if notes_language_code is not None and not normalize_language_code(notes_language_code):
        raise PublicCropSyncFieldsError(['notes_language_code'], code='invalid_notes_language_code')
    policy = contribution_policy or ContributionPolicy.legacy(
        require_moderation=require_moderation, user=user,
    )
    pull_fields, push_fields, pin_fields = (
        _without_duration_alias(fields, public_crop)
        for fields in (pull_fields, push_fields, pin_fields)
    )
    # Renaming the variety is an identity change: only library editors make it
    # live, and proposals never carry it.
    require_moderation = require_moderation or not policy.publishes_everything
    previous_pins, next_pins = _validate_and_compute_sync_pins(
        crop, public_crop, pull_fields, push_fields, pin_fields,
    )
    pushable = public_crop_pushable_sync_fields(
        crop=crop, public_crop=public_crop, user=user, require_moderation=require_moderation,
    )
    not_pushable = sorted(set(push_fields) - pushable)
    if not_pushable:
        raise PublicCropSyncFieldsError(not_pushable, code='public_crop_sync_field_not_pushable')

    proposal: PublicCropChangeProposal | None = None
    proposal_outcome: str | None = None
    contribution: ContributionOutcome | None = None
    pins_changed = False
    with crop_identity_write(crop.project_id), revision_actor(user):
        before = _serialize_instance(crop)
        previously_linked = before['source_public_crop_id'] == public_crop.pk
        pulled = []
        locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        _validate_base_version(locked, base_version)
        pins_changed = next_pins != previous_pins
        crop.library_pinned_fields = sorted(next_pins)
        # Before the save: it normalizes the pins and drops them on an unlinked crop.
        crop.source_public_crop = locked
        _validate_crop_identity_pull(crop, locked, pull_fields, initial_link=initial_link)
        if pull_fields:
            pulled = _pull_public_crop_fields(
                crop=crop, public_crop=locked, fields=pull_fields, language_code=language_code,
            )
        if initial_link and 'notes' not in pull_fields and 'notes' not in push_fields:
            _assign_unambiguous_notes_language(crop, locked)
        if pull_fields or pins_changed or initial_link:
            errors = crop_specific_property_errors(crop)
            if errors:
                raise ApiValidationError(errors)
            crop.save(record_history=False)
        pushed_notes_lang: str | None = None
        if push_fields:
            pushed_notes_lang = _resolve_pushed_notes_language(
                push_fields, notes_language_code, crop, locked,
            )
            locked, proposal, proposal_outcome, contribution = _apply_sync_push(
                crop=crop,
                locked=locked,
                user=user,
                push_fields=push_fields,
                pushable=pushable,
                policy=policy,
                initial_link=initial_link,
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                companion_note_language=companion_note_language,
                proposal_reason=proposal_reason,
                proposed_provenance=proposed_provenance,
                notes_language_code=pushed_notes_lang,
            )
            if pushed_notes_lang:
                crop.notes_language_code = pushed_notes_lang
        # A name that cannot be taken back is not a local change worth contributing.
        is_modified = any(
            _identity_pull_blocked_reason(crop, locked, field) is None
            for field, _local, _public in _public_crop_sync_changes(crop, locked)
        )
        crop.source_public_crop = locked
        crop.source_public_version = locked.version
        crop.is_modified_from_source = is_modified
        crop.rejected_public_version = None
        _persist_synced_crop_baseline(
            crop=crop,
            locked=locked,
            is_modified=is_modified,
            initial_link=initial_link,
            pushed_notes_lang=pushed_notes_lang,
        )
        changed = _record_library_crop_revision(
            crop, before, force=bool(pull_fields or pins_changed or initial_link),
        )
        applied = COMPANIONS_FIELD in pulled or bool(
            {crop_field_attname(field) for field in pulled}.intersection(changed)
        )
        record_crop_library_outcome(
            crop.project_id, CropLibraryUsageDay.Kind.LINKED_UPDATE,
            applied=bool(previously_linked and applied and user and not initial_link),
        )
    operation = _resolve_sync_operation(
        proposal=proposal,
        proposal_outcome=proposal_outcome,
        had_local_changes=bool(pull_fields or pins_changed or initial_link),
    )
    return PublicCropSyncResult(
        crop=crop,
        public_crop=locked,
        operation=operation,
        proposal=proposal,
        proposal_outcome=proposal_outcome,
        contribution=contribution,
    )


def _resolve_sync_operation(
    *,
    proposal: PublicCropChangeProposal | None,
    proposal_outcome: str | None,
    had_local_changes: bool,
) -> str:
    from farm.services.public_crop_proposal_dedupe import OUTCOME_NO_OP, OUTCOME_WITHDRAWN

    if proposal_outcome in (OUTCOME_NO_OP, OUTCOME_WITHDRAWN):
        return 'synced' if had_local_changes else proposal_outcome
    return 'pending_moderation' if proposal is not None else 'synced'


def _owned_entry_is_locally_modified(local_crop: Crop, entry: PublicCrop) -> bool:
    """Whether ``local_crop`` carries library-relevant content the entry lacks.

    Uses the same compared-field set and inheritance resolution as
    :func:`public_crop_update_changes`, so "nothing to contribute" stays
    consistent between the push gate and this baseline flag. ``variety`` is
    dropped when the entry is species-level: a specific Sorte linked to the
    general entry is an inherent granularity difference, not a local edit.
    ``name`` is dropped when the entry is linked to a ``crop_species``: the
    public entry's name is derived from the species while the private crop
    keeps its own name, so a naming difference is not a local edit.
    """
    local = _comparable_copy_fields(_resolved_comparison_fields(local_crop, public_crop=entry))
    remote = _comparable_copy_fields(_copy_fields(entry))
    if local_crop.notes_language_code:
        remote['notes'], _ = public_crop_note_in_language(entry, local_crop.notes_language_code)
    left_out = fields_left_out_of_comparison(local_crop, entry)
    fields = [
        field for field in _compared_public_update_fields(local_crop) if field not in left_out
    ]
    if _skip_legacy_seed_rate_fields(local, remote):
        fields = [field for field in fields if field not in _LEGACY_SEED_RATE_FIELDS]
    if entry.crop_species_id is not None:
        fields = [field for field in fields if field != 'name']
    if is_species_level_entry(entry):
        fields = [
            field for field in fields
            if field != 'variety' and field not in VARIETY_ONLY_COPY_FIELDS
        ]
    if COMPANIONS_FIELD in fields:
        if _compares_companions(local_crop, entry):
            _add_companion_values(local, remote, local_crop, entry)
        else:
            fields = [field for field in fields if field != COMPANIONS_FIELD]
    return any(not _same_public_field_value(field, local[field], remote[field]) for field in fields)


def link_local_crop_to_owned_public_entry(
    local_crop: Crop,
    entry: PublicCrop,
    *,
    is_published_row: bool = True,
) -> None:
    """Record ``entry`` as ``local_crop``'s library link after a publish/push.

    Mirrors an import link (``source_public_crop`` / ``source_public_version``)
    so the pull flow — update notice, diff dialog, reject — works for a crop the
    user *published*, not only for one they imported. Unlike an import it never
    sets ``origin_type='imported'``: the row stays the user's own and the
    "Importiert" chip must not appear. A queryset ``update`` keeps
    ``Crop.save``'s divergence pass out of it. The caller records the after-image.

    ``is_published_row`` is true for the row whose values were just written
    into ``entry``: they are the entry's values by definition, so the entry's
    version is always its baseline. Any other row (the general Kultur linked
    alongside a Sorte publish) only gets the baseline when its values match
    the entry. Otherwise the link is recorded without one, the same rule as
    :func:`link_project_crop_to_public_reference` without ``pull_fields``, so
    :func:`has_pending_public_crop_update` offers the pull instead of reading
    values the row never had in common with the entry as local changes.
    """
    notes_lang = local_crop.notes_language_code
    if (
        is_published_row
        and not notes_lang
        and (local_crop.notes or '').strip()
    ):
        notes_lang = normalize_language_code(entry.original_language_code)
        local_crop.notes_language_code = notes_lang
    is_modified = _owned_entry_is_locally_modified(local_crop, entry)
    baseline = entry.version if is_published_row or not is_modified else None
    update_values: dict[str, Any] = {
        'source_public_crop': entry,
        'source_public_version': baseline,
        'is_modified_from_source': is_modified,
        'rejected_public_version': None,
    }
    if notes_lang:
        update_values['notes_language_code'] = notes_lang
    Crop.objects.filter(pk=local_crop.pk).update(**update_values)
    local_crop.source_public_crop = entry
    local_crop.source_public_version = baseline
    local_crop.is_modified_from_source = is_modified
    local_crop.rejected_public_version = None


def _owned_general_entry_for_link(
    *,
    general_crop: Crop,
    created_general_entry: PublicCrop | None,
    user: User | None,
) -> PublicCrop | None:
    """The species-level entry a Sorte publish may link the general Kultur to.

    Only the entry :func:`ensure_general_public_crop` created in this same
    publish, or one that already belongs to this general Kultur and this user.
    Any other general entry of the species — above all another contributor's —
    is never linked implicitly; the user can still link it explicitly through
    "Mit diesem Eintrag verknüpfen".
    """
    if created_general_entry is not None:
        return created_general_entry
    if user is None:
        return None
    return PublicCrop.objects.filter(
        source_project_crop=general_crop,
        created_by=user,
        crop_species_id=general_crop.crop_species_id,
        variety_normalized='',
        status=PublicCrop.STATUS_PUBLISHED,
    ).order_by('-updated_at', '-id').first()


def _link_owned_entry_to_project_rows(
    *,
    crop: Crop,
    entry: PublicCrop,
    publish_as_general: bool,
    user: User | None,
    before: dict[str, Any],
    actor_label: str = '',
    created_general_entry: PublicCrop | None = None,
) -> None:
    """Link the local rows that own ``entry`` to it: the published crop, and —
    for a variety publish — its general Kultur against the species-level entry
    it owns, so a later library change to either surfaces as a pull on the
    right row. A general Kultur that already has a library link keeps it."""
    with revision_actor(user, public_label=actor_label):
        link_local_crop_to_owned_public_entry(crop, entry)
        if not publish_as_general and (crop.variety or '').strip():
            general_crop = get_general_crop(crop)
            if (
                general_crop is not None and general_crop.pk != crop.pk
                and not general_crop.source_public_crop_id
            ):
                general_entry = _owned_general_entry_for_link(
                    general_crop=general_crop,
                    created_general_entry=created_general_entry,
                    user=user,
                )
                if general_entry is not None:
                    general_before = _serialize_instance(general_crop)
                    with internal_project_versions():
                        link_local_crop_to_owned_public_entry(
                            general_crop, general_entry, is_published_row=False,
                        )
                        _record_library_crop_revision(general_crop, general_before)
        _record_library_crop_revision(crop, before, force=True)


def detect_public_crop_duplicates(
    crop: Crop,
    *,
    crop_species: CropSpecies | None = None,
    public_variety: str | None = None,
    user: User | None = None,
) -> list[DuplicateCandidate]:
    """Published entries that would be duplicates of this crop.

    Identity is the *language-independent* species plus a normalized variety
    name — never a localized name plus variety. Otherwise "Tomate +
    Moneymaker" and "Tomato + Moneymaker" would look like two different crops
    when they are one.

    When the caller did not pass a species, the crop's own name is resolved
    against every species translation first, so publishing an English-named
    crop still finds the German-named entry (and vice versa). Only if no
    species can be determined at all does this fall back to name matching, for
    legacy entries that predate species links.

    The variety matches an entry's original name or any of its trade names,
    so publishing ``Tomate + Poire jaune`` finds ``Gelbe Birne`` once that
    entry carries the French trade name; the candidate then reports it in
    ``matched_trade_name``.

    Normalization is intentionally shallow — trim, collapse whitespace,
    case-fold — and never touches the stored or displayed original name.
    """
    variety = public_variety if public_variety is not None else crop.variety
    queryset = PublicCrop.objects.filter(
        variety_identity_query(variety),
        status=PublicCrop.STATUS_PUBLISHED,
    )
    species = crop_species or crop.crop_species or find_species_by_common_name(crop.name)
    if species is not None:
        # Match the species either directly or through a legacy entry that
        # carries the same localized name but no species link yet.
        queryset = queryset.filter(
            Q(crop_species=species) | Q(crop_species__isnull=True, name_normalized=crop.name_normalized),
        )
    else:
        queryset = queryset.filter(name_normalized=crop.name_normalized)
    queryset = (
        queryset
        .distinct()
        .select_related('created_by', 'crop_species')
        .prefetch_related('trade_names', 'crop_species__translations')
        .order_by('-published_at', '-id')
    )

    candidates: list[DuplicateCandidate] = []
    for item in queryset:
        candidates.append(DuplicateCandidate(
            id=item.id,
            name=item.name,
            variety=item.variety,
            version=item.version,
            published_at=item.published_at,
            created_by_label=item.created_by_label,
            is_mine=bool(user and user.is_authenticated and item.created_by_id == user.id),
            matched_trade_name=matched_trade_name(item, variety),
            public_crop=item,
        ))
        if len(candidates) >= 5:
            break
    return candidates


def _resolve_public_variety(publish_as_general: bool) -> str | None:
    """The ``public_variety`` sentinel for :func:`build_public_crop_payload`.

    ``''`` forces a species-level (variety-less) entry; ``None`` means "keep
    the crop's own variety verbatim". Every publish/update call site needs
    this same mapping, so it lives in one place instead of being re-derived
    (and risking one call site falling out of sync with the others).
    """
    return '' if publish_as_general else None


def find_variety_publication_parent(crop: Crop) -> Crop | None:
    if not is_variety_crop(crop):
        return None
    general = get_general_crop(crop)
    if crop.crop_species_id:
        if general is not None and general.crop_species_id == crop.crop_species_id:
            return general
        return find_general_crop(crop.project_id, crop.crop_species_id)
    if general is not None:
        return general
    return Crop.objects.filter(
        project_id=crop.project_id, crop_species__isnull=True,
        name_normalized=crop.name_normalized, variety_normalized__isnull=True,
    ).order_by('pk').first()


def _linked_parent_publication_species(
    parent: Crop | None, requested_species_id: int | None,
) -> tuple[CropSpecies | None, str | None]:
    if parent is None or not parent.source_public_crop_id:
        return None, None
    entry = parent.source_public_crop
    if (
        entry.status != PublicCrop.STATUS_PUBLISHED or entry.variety_normalized
        or not entry.crop_species_id
        or entry.crop_species.status not in PUBLISHABLE_CROP_SPECIES_STATUSES
    ):
        return None, PUBLISH_BLOCKER_PARENT_ENTRY_UNAVAILABLE
    if requested_species_id and requested_species_id != entry.crop_species_id:
        return entry.crop_species, PUBLISH_BLOCKER_PARENT_SPECIES_MISMATCH
    return entry.crop_species, None


def _lock_variety_publication_parent(
    crop: Crop,
    requested_species_id: int | None,
    *,
    updates_existing_entry: bool = False,
    from_project: bool = False,
) -> Crop | None:
    """Lock the variety's parent Kultur's library entry and check it can carry the publish.

    A renewed publish of an existing entry does not follow a parent entry the
    library moved to another species (see :func:`parent_entry_moved_by_library`).
    A publish from the project (``from_project``) treats the crop's own,
    preselected species as no choice under such a parent; a queued draft's
    species is a choice already made.
    """
    parent = find_variety_publication_parent(crop)
    if parent is not None and parent.source_public_crop_id:
        species_id = parent.source_public_crop.crop_species_id
    else:
        species_id = requested_species_id or crop.crop_species_id
    if species_id:
        # Both direct general publications and varieties that create one use
        # this lock before looking for an existing library entry.
        CropSpecies.objects.select_for_update().filter(pk=species_id).first()

    if parent is not None and parent.source_public_crop_id:
        entry = PublicCrop.objects.select_for_update().filter(
            pk=parent.source_public_crop_id,
        ).first()
        if entry is None:
            raise VarietyPublicationParentConflict(
                PUBLISH_BLOCKER_PARENT_ENTRY_UNAVAILABLE,
                "The parent's linked library entry is unavailable.",
            )
        parent.source_public_crop = entry
        if parent_entry_moved_by_library(parent, crop):
            if updates_existing_entry:
                return parent
            if from_project:
                requested_species_id = species_requested_under_parent(
                    crop, parent, requested_species_id,
                )
    _species, blocker = _linked_parent_publication_species(parent, requested_species_id)
    if blocker:
        detail = (
            "Choose the crop species of the parent's library entry."
            if blocker == PUBLISH_BLOCKER_PARENT_SPECIES_MISMATCH
            else "The parent's linked library entry is unavailable."
        )
        raise VarietyPublicationParentConflict(blocker, detail)
    return parent


def _variety_publication_parent(
    parent: Crop | None, species: CropSpecies | None,
) -> VarietyPublicationParent | None:
    if parent is None:
        return None
    linked_entry = parent.source_public_crop if parent.source_public_crop_id else None
    return VarietyPublicationParent(
        crop=parent,
        entry=linked_entry or (find_general_public_crop(species) if species else None),
    )


def _variety_source_crop_changed(
    *,
    source_crop: Crop | None,
    public_crop: PublicCrop,
    expected_source_version: str | None,
    contributor_is_member: bool | None = None,
) -> bool:
    """Whether the project variety behind a parent decision can no longer be published as saved."""
    if (
        source_crop is None
        or source_crop.source_public_crop_id is not None
        or not public_crop.crop_species_id
        or not is_variety_crop(source_crop)
        or source_crop.updated_at.isoformat() != expected_source_version
    ):
        return True
    if contributor_is_member is None:
        contributor_is_member = ProjectMembership.objects.filter(
            project_id=source_crop.project_id,
            user_id=public_crop.created_by_id,
        ).exists()
    return not contributor_is_member


def _variety_parent_selection_conflict(
    target: VarietyPublicationParent | None,
    decision: Mapping[str, Any],
    species_id: int,
    *,
    review_against_current: bool = False,
) -> tuple[str, str] | None:
    """Return ``(code, detail)`` when ``target`` no longer matches ``decision``."""
    if target and target.entry:
        entry = target.entry
        if (
            entry.status != PublicCrop.STATUS_PUBLISHED
            or entry.crop_species_id != species_id
            or entry.variety_normalized
        ):
            return ('variety_parent_changed', 'The parent library entry changed.')
    already_linked = bool(decision.get('already_linked'))
    if (
        target is None
        or target.crop.pk != decision.get('crop_id')
        or target.crop.source_public_crop_id != (
            decision.get('public_crop_id') if already_linked else None
        )
        or (target.entry.pk if target.entry else None) != decision.get('public_crop_id')
    ):
        return (
            'variety_parent_changed',
            'The project crop or its library entry changed. Review the parent selection again.',
        )
    if not already_linked and not review_against_current and (
        target.crop.updated_at.isoformat() != decision.get('expected_updated_at')
        or (target.entry.version if target.entry else None) != decision.get('base_version')
    ):
        return (
            'variety_parent_changed',
            'The project crop or its library entry changed. Review the parent selection again.',
        )
    return None


def _check_variety_parent_selection(
    target: VarietyPublicationParent | None, decision: dict[str, Any], species: CropSpecies,
    *, review_against_current: bool = False,
) -> VarietyPublicationParent:
    """Check that the reviewed parent is still usable for the variety.

    An already-linked parent is not changed by the publication, so only its link
    and its entry's usability matter. A parent that still has to be linked is
    taken over at the reviewed versions, unless the moderator confirmed the
    current state (``review_against_current``).
    """
    if target and target.entry:
        entry = PublicCrop.objects.select_for_update().filter(pk=target.entry.pk).first()
        if entry is None:
            raise VarietyPublicationParentConflict(
                'variety_parent_changed', 'The parent library entry changed.',
            )
        target = VarietyPublicationParent(target.crop, entry)
    conflict = _variety_parent_selection_conflict(
        target, decision, species.pk, review_against_current=review_against_current,
    )
    if conflict is not None:
        raise VarietyPublicationParentConflict(*conflict)
    return target


@dataclass(frozen=True)
class VarietyParentReviewContext:
    """Preloaded rows for read-only parent checks across a batch of new-variety proposals."""

    source_crops: Mapping[int, Crop]
    general_crops_by_species: Mapping[tuple[int, int], Crop]
    general_crops_by_name: Mapping[tuple[int, str], Crop]
    memberships: frozenset[tuple[int, int]]
    general_crops_by_id: Mapping[int, Crop] = dataclass_field(default_factory=dict)

    def parent_for(self, source_crop: Crop) -> Crop | None:
        if not is_variety_crop(source_crop):
            return None
        if source_crop.general_crop_id:
            parent = self.general_crops_by_id.get(source_crop.general_crop_id)
            if parent is not None and parent.project_id == source_crop.project_id:
                return parent
        if source_crop.crop_species_id:
            return self.general_crops_by_species.get(
                (source_crop.project_id, source_crop.crop_species_id),
            )
        return self.general_crops_by_name.get(
            (source_crop.project_id, source_crop.name_normalized),
        )


def _proposal_source_crop_id(proposal: PublicCropChangeProposal) -> int | None:
    source_crop_id = (proposal.proposed_data or {}).get('_source_crop_id')
    if isinstance(source_crop_id, int) and not isinstance(source_crop_id, bool):
        return source_crop_id
    return None


def _parent_crop_lookup_query(source_crops: Iterable[Crop]) -> Q | None:
    general_ids: set[int] = set()
    species_pairs: set[tuple[int, int]] = set()
    name_pairs: set[tuple[int, str]] = set()
    for crop in source_crops:
        if not is_variety_crop(crop):
            continue
        if crop.general_crop_id:
            general_ids.add(crop.general_crop_id)
        if crop.crop_species_id:
            species_pairs.add((crop.project_id, crop.crop_species_id))
        else:
            name_pairs.add((crop.project_id, crop.name_normalized))
    query = Q()
    if general_ids:
        query |= Q(GENERAL_CROP_ROW_Q, pk__in=general_ids)
    if species_pairs:
        query |= Q(
            GENERAL_CROP_ROW_Q,
            project_id__in={pid for pid, _ in species_pairs},
            crop_species_id__in={sid for _, sid in species_pairs},
        )
    if name_pairs:
        query |= Q(
            project_id__in={pid for pid, _ in name_pairs},
            crop_species__isnull=True,
            name_normalized__in={name for _, name in name_pairs},
            variety_normalized__isnull=True,
        )
    return query if (general_ids or species_pairs or name_pairs) else None


def _load_parent_crops(
    source_crops: Iterable[Crop],
) -> tuple[dict[int, Crop], dict[tuple[int, int], Crop], dict[tuple[int, str], Crop]]:
    query = _parent_crop_lookup_query(source_crops)
    if query is None:
        return {}, {}, {}
    by_id: dict[int, Crop] = {}
    by_species: dict[tuple[int, int], Crop] = {}
    by_name: dict[tuple[int, str], Crop] = {}
    parents = (
        Crop.objects
        .filter(query)
        .select_related('source_public_crop', 'source_public_crop__crop_species')
        # Descending so the lowest primary key wins, matching find_general_crop.
        .order_by('-pk')
    )
    for parent in parents:
        by_id[parent.pk] = parent
        if parent.crop_species_id is not None:
            by_species[(parent.project_id, parent.crop_species_id)] = parent
        elif parent.variety_normalized is None:
            by_name[(parent.project_id, parent.name_normalized)] = parent
    return by_id, by_species, by_name


def _load_parent_memberships(
    proposals: Sequence[PublicCropChangeProposal],
    source_crops: Mapping[int, Crop],
) -> frozenset[tuple[int, int]]:
    project_ids: set[int] = set()
    user_ids: set[int] = set()
    for proposal in proposals:
        proposed_data = proposal.proposed_data or {}
        if proposed_data.get('_variety_parent') is None:
            continue
        source_crop_id = _proposal_source_crop_id(proposal)
        source_crop = source_crops.get(source_crop_id) if source_crop_id is not None else None
        created_by_id = proposal.public_crop.created_by_id
        if source_crop is not None and created_by_id is not None:
            project_ids.add(source_crop.project_id)
            user_ids.add(created_by_id)
    if not project_ids or not user_ids:
        return frozenset()
    return frozenset(
        ProjectMembership.objects.filter(
            project_id__in=project_ids,
            user_id__in=user_ids,
        ).values_list('project_id', 'user_id')
    )


def preload_variety_parent_review_context(
    proposals: Sequence[PublicCropChangeProposal],
) -> VarietyParentReviewContext:
    """Batch-load source crops, parents, linked entries and memberships in O(1) queries."""
    relevant = [
        proposal for proposal in proposals
        if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH
        and proposal.status == PublicCropChangeProposal.STATUS_PENDING
    ]
    source_crop_ids = {
        crop_id for proposal in relevant
        if (crop_id := _proposal_source_crop_id(proposal)) is not None
    }
    if not source_crop_ids:
        return VarietyParentReviewContext({}, {}, {}, frozenset())
    source_crops = {crop.pk: crop for crop in Crop.objects.filter(pk__in=source_crop_ids)}
    by_id, by_species, by_name = _load_parent_crops(source_crops.values())
    memberships = _load_parent_memberships(relevant, source_crops)
    return VarietyParentReviewContext(
        source_crops=source_crops,
        general_crops_by_species=by_species,
        general_crops_by_name=by_name,
        memberships=memberships,
        general_crops_by_id=by_id,
    )


def variety_parent_review_conflict(
    proposal: PublicCropChangeProposal,
    draft: PublicCrop,
    *,
    species_entry: PublicCrop | None = None,
    parent_context: VarietyParentReviewContext | None = None,
) -> str | None:
    """Return the parent conflict code when approving ``proposal`` would fail, or ``None``.

    Read-only counterpart of the parent checks in ``approve_new_publish_proposal``,
    ``_lock_variety_publication_parent`` and ``_check_variety_parent_selection``:
    reuses the same rules without row locks so review and bulk preview flag
    every stale or unconfirmed parent up front.
    """
    proposed_data = proposal.proposed_data or {}
    parent_decision = proposed_data.get('_variety_parent')
    source_crop_id = _proposal_source_crop_id(proposal)
    if parent_decision is None and source_crop_id is None:
        return None
    context = (
        parent_context
        if parent_context is not None
        else preload_variety_parent_review_context([proposal])
    )
    source_crop = context.source_crops.get(source_crop_id) if source_crop_id is not None else None
    if parent_decision is not None:
        contributor_is_member = (
            source_crop is not None
            and draft.created_by_id is not None
            and (source_crop.project_id, draft.created_by_id) in context.memberships
        )
        if _variety_source_crop_changed(
            source_crop=source_crop,
            public_crop=draft,
            expected_source_version=proposed_data.get('_source_updated_at'),
            contributor_is_member=contributor_is_member,
        ):
            return 'variety_parent_changed'
    if source_crop is None:
        return None
    parent = context.parent_for(source_crop)
    _species, blocker = _linked_parent_publication_species(parent, draft.crop_species_id)
    if blocker:
        return blocker
    if (
        parent_decision is not None
        and not bool(proposed_data.get('_publish_as_general'))
        and draft.crop_species_id
    ):
        linked_entry = (
            parent.source_public_crop if (parent and parent.source_public_crop_id) else None
        )
        general_entry = (
            species_entry
            if not is_species_level_entry(draft)
            else (find_general_public_crop(draft.crop_species) if draft.crop_species else None)
        )
        target = (
            VarietyPublicationParent(crop=parent, entry=linked_entry or general_entry)
            if parent is not None else None
        )
        conflict = _variety_parent_selection_conflict(
            target, parent_decision, draft.crop_species_id, review_against_current=False,
        )
        if conflict is not None:
            return conflict[0]
    return None


def _decision_against_current(
    target: VarietyPublicationParent, decision: dict[str, Any],
) -> dict[str, Any]:
    """The decision re-based onto the current parent and entry the moderator confirmed."""
    return {
        **decision,
        'base_version': target.entry.version if target.entry else None,
        'expected_updated_at': target.crop.updated_at.isoformat(),
    }


def _confirmed_variety_parent(
    target: VarietyPublicationParent | None, decision: dict[str, Any], species: CropSpecies,
    review_against_current: bool,
) -> tuple[VarietyPublicationParent, dict[str, Any]]:
    """The checked parent and the decision to apply, re-based when the moderator confirmed."""
    checked = _check_variety_parent_selection(
        target, decision, species, review_against_current=review_against_current,
    )
    if review_against_current and not decision['already_linked']:
        decision = _decision_against_current(checked, decision)
    return checked, decision


def _drop_empty_variety_parent_pins(
    crop: Crop,
    public_crop: PublicCrop,
    pull_fields: Sequence[str],
    pin_fields: Sequence[str],
) -> list[str]:
    """Drop valid pin fields whose local value was emptied before approval (#3160).

    Emptying a pinned field already releases its pin everywhere else in the app
    (``normalize_library_pinned_fields``). Restricting the drop to valid,
    pinnable, non-overlapping compared fields ensures disallowed or invalid
    fields still fail explicitly with ``LibraryPinnedFieldsError`` or
    ``PublicCropSyncFieldsError``.
    """
    if not pin_fields:
        return []
    comparison_crop = _sync_comparison_crop(crop, public_crop)
    pinnable = set(library_pinnable_fields(comparison_crop))
    compared = set(_sync_compared_fields(crop, public_crop, include_pinned=True))
    pulled = set(pull_fields)
    candidates = [
        field for field in pin_fields
        if field in pinnable and field in compared and field not in pulled
    ]
    empty = set(_sync_unset_local_fields(crop, public_crop, candidates))
    if not empty:
        return list(pin_fields)
    return [field for field in pin_fields if field not in empty]


def _apply_variety_parent_link(
    target: VarietyPublicationParent, decision: dict[str, Any], user: User | None,
) -> None:
    if target.entry is None or target.crop.source_public_crop_id:
        return
    pin_fields = _drop_empty_variety_parent_pins(
        target.crop, target.entry, decision['pull_fields'],
        _without_duration_alias(decision['pin_fields'], target.entry),
    )
    link_project_crop_to_public_reference(
        crop=target.crop, public_crop=target.entry,
        base_version=decision['base_version'],
        expected_updated_at=decision['expected_updated_at'],
        pull_fields=decision['pull_fields'], pin_fields=pin_fields, user=user,
    )


def _prepare_variety_publication(
    crop: Crop, species: CropSpecies, target: VarietyPublicationParent | None,
    decision: dict[str, Any] | None, user: User | None,
) -> None:
    if decision is not None and target is not None:
        parent = target.crop
        siblings_to_move = _varieties_of_reclassified_parent(crop, parent, species)
        if target.entry is not None:
            _apply_variety_parent_link(target, decision, user)
        elif parent.crop_species_id != species.pk:
            _link_crop_to_crop_species(
                crop=parent, crop_species=species, previous_species_id=parent.crop_species_id,
            )
        with internal_project_versions():
            for sibling in siblings_to_move:
                sibling.refresh_from_db()
                if sibling.crop_species_id != species.pk:
                    before = _serialize_instance(sibling)
                    _link_crop_to_crop_species(crop=sibling, crop_species=species)
                    _record_library_crop_revision(sibling, before)
        crop.refresh_from_db()
        crop.__dict__.pop('_resolved_general_crop', None)
    elif target is not None and parent_entry_moved_by_library(target.crop, crop):
        # The variety follows its parent entry in the library; the project
        # keeps its crops until it changes them itself (#2762).
        return
    _link_crop_to_crop_species(crop=crop, crop_species=species)


def _varieties_of_reclassified_parent(crop: Crop, parent: Crop, species: CropSpecies) -> list[Crop]:
    if parent.crop_species_id is None or parent.crop_species_id == species.pk:
        return []
    siblings = list(Crop.objects.filter(
        project_id=parent.project_id, crop_species_id=parent.crop_species_id,
        variety_normalized__isnull=False,
    ).exclude(pk=crop.pk).order_by('pk'))
    if any(sibling.source_public_crop_id for sibling in siblings):
        raise VarietyPublicationParentConflict(
            'linked_variety_parent_species_conflict',
            'Review the parent and its linked varieties before changing crop species.',
        )
    return siblings


def build_publishing_check_result(
    *,
    crop: Crop,
    crop_species_id: int | None,
    original_language_code: str | None,
    user: User | None = None,
    publish_as_general: bool = False,
) -> PublishingCheckResult:
    parent = find_variety_publication_parent(crop)
    update_target = find_owned_public_crop_for_update(crop=crop, user=user)
    requested_species_id = species_requested_under_parent(crop, parent, crop_species_id)
    kept_species = None
    if update_target is not None and parent_entry_moved_by_library(parent, crop):
        parent_species, parent_blocker = None, None
        if requested_species_id in (None, update_target.crop_species_id):
            kept_species = _species_kept_under_moved_parent(parent, update_target)
    else:
        parent_species, parent_blocker = _linked_parent_publication_species(
            parent, requested_species_id,
        )
    if parent_species and publish_as_general:
        parent_blocker = PUBLISH_BLOCKER_LINKED_PARENT_REQUIRES_VARIETY
    crop_species = library_species_for_update(
        crop=crop, crop_species_id=crop_species_id, update_target=update_target,
    ) or kept_species or parent_species or resolve_publishing_crop_species(
        crop=crop, crop_species_id=crop_species_id,
        keep_species_id=update_target.crop_species_id if update_target else None,
    )
    language_code = normalize_language_code(original_language_code)
    available_language_codes = detect_available_language_codes(crop)
    if language_code and language_code not in available_language_codes:
        available_language_codes = [language_code, *available_language_codes]
    public_variety = _resolve_public_variety(publish_as_general)
    duplicates = detect_public_crop_duplicates(
        crop,
        crop_species=crop_species,
        public_variety=public_variety,
        user=user,
    ) if crop_species else []
    if update_target:
        duplicates = [item for item in duplicates if item.id != update_target.id]
    name_suggestions, type_name_match = _advisory_name_hints(
        crop=crop,
        crop_species=crop_species,
        publish_as_general=publish_as_general,
        is_update=update_target is not None,
    )
    missing_required_fields = get_public_required_field_gaps(crop, require_variety=not publish_as_general)
    blocking_reasons = _publishing_blocking_reasons(
        crop=crop,
        crop_species_id=crop_species_id,
        crop_species=crop_species,
        language_code=language_code,
        missing_required_fields=missing_required_fields,
        duplicates=duplicates,
        is_new_entry=update_target is None,
    )
    if parent_blocker:
        blocking_reasons.insert(0, parent_blocker)
    general_crop_notice = (
        build_general_crop_notice(crop_species) if crop_species and not publish_as_general else None
    )
    kultur = parent if is_variety_crop(crop) else crop
    contributed_provenance_groups = contributed_provenance_groups_for_publication(
        crop=crop,
        crop_species=crop_species,
        original_language_code=language_code,
        publish_as_general=publish_as_general,
        parent=parent,
        update_target=update_target,
    )
    return PublishingCheckResult(
        crop_species=crop_species,
        original_language_code=language_code,
        available_language_codes=available_language_codes,
        missing_required_fields=missing_required_fields,
        duplicates=duplicates,
        name_suggestions=name_suggestions,
        type_name_match=type_name_match,
        blocking_reasons=blocking_reasons,
        general_crop_notice=general_crop_notice,
        variety_parent=_variety_publication_parent(parent, crop_species),
        unpublishable_companion_count=(
            library_companions(kultur, _linked_entry_companions(kultur))[1] if kultur else 0
        ),
        unpublishable_plant_health_count=publication_plant_health(
            resolve_crop_field(crop, 'plant_health'),
            existing_value=update_target.plant_health if update_target else None,
        )[1],
        contributed_provenance_groups=contributed_provenance_groups,
    )


def _advisory_name_hints(
    *,
    crop: Crop,
    crop_species: CropSpecies | None,
    publish_as_general: bool,
    is_update: bool,
) -> tuple[list[NameSuggestion], TypeNameMatch | None]:
    """Name hints for a *new* variety entry; never blocking (#2421)."""
    variety = (crop.variety or '').strip()
    if crop_species is None or publish_as_general or is_update or not variety:
        return [], None
    suggestions = find_name_suggestions(
        crop_species=crop_species,
        variety=variety,
        exclude_ids=[crop.source_public_crop_id] if crop.source_public_crop_id else [],
    )
    return suggestions, find_type_name_match(crop_species=crop_species, variety=variety)


def _publishing_blocking_reasons(
    *,
    crop: Crop,
    crop_species_id: int | None,
    crop_species: CropSpecies | None,
    language_code: str,
    missing_required_fields: list[MissingRequiredField],
    duplicates: list[DuplicateCandidate],
    is_new_entry: bool = True,
) -> list[str]:
    """Every reason the publish is blocked, in the order the UI should name them.

    Duplicates are only detected once a species is known, so a missing species
    never hides behind an empty duplicate list: it is always reported itself.
    """
    reasons: list[str] = []
    if crop_species is None:
        requested_or_linked = crop_species_id or crop.crop_species_id
        reasons.append(
            PUBLISH_BLOCKER_CROP_SPECIES_UNAVAILABLE if requested_or_linked
            else PUBLISH_BLOCKER_MISSING_CROP_SPECIES,
        )
    elif is_new_entry and crop_species.is_species_group:
        reasons.append(PUBLISH_BLOCKER_SPECIES_GROUP_NOT_PUBLISHABLE)
    if not language_code:
        reasons.append(PUBLISH_BLOCKER_MISSING_ORIGINAL_LANGUAGE)
    if missing_required_fields:
        reasons.append(PUBLISH_BLOCKER_MISSING_REQUIRED_FIELDS)
    if duplicates:
        reasons.append(PUBLISH_BLOCKER_DUPLICATES)
    if crop_species is not None and specific_property_errors(
        crop.specific_properties, crop_species.specific_property_profile,
    ):
        reasons.append(PUBLISH_BLOCKER_SPECIFIC_PROPERTIES)
    return reasons


GENERAL_CROP_STALE_THRESHOLD_DAYS = 730  # ~24 months


def find_general_public_crop(crop_species: CropSpecies) -> PublicCrop | None:
    """The species-level (variety-less) published entry for `crop_species`, if any."""
    return PublicCrop.objects.filter(
        crop_species=crop_species,
        variety_normalized='',
        status=PublicCrop.STATUS_PUBLISHED,
    ).order_by('-updated_at', '-id').first()


def general_public_crops_by_species(species_ids: Collection[int]) -> dict[int, PublicCrop]:
    """:func:`find_general_public_crop` for several species in one query."""
    if not species_ids:
        return {}
    return {
        entry.crop_species_id: entry for entry in PublicCrop.objects.filter(
            crop_species_id__in=species_ids, variety_normalized='',
            status=PublicCrop.STATUS_PUBLISHED,
        ).order_by('updated_at', 'id')
    }


def build_general_crop_notice(crop_species: CropSpecies) -> GeneralCropNotice | None:
    """Surface a dismissible hint when the species-level public data looks neglected.

    Only reports on an *existing* general entry — a missing one is handled by
    `ensure_general_public_crop` creating it automatically on publish, not
    by warning about it here.
    """
    general = find_general_public_crop(crop_species)
    if general is None:
        return None
    is_stale = (timezone.now() - general.updated_at).days > GENERAL_CROP_STALE_THRESHOLD_DAYS
    is_incomplete = bool(get_public_required_field_gaps(general, require_variety=False))
    if not is_stale and not is_incomplete:
        return None
    return GeneralCropNotice(
        public_crop_id=general.id,
        updated_at=general.updated_at,
        is_stale=is_stale,
        is_incomplete=is_incomplete,
    )


def ensure_general_public_crop(
    *,
    crop_species: CropSpecies,
    crop: Crop,
    original_language_code: str,
    user: User | None,
    parent: Crop | None = None,
    proposed_provenance: Mapping[str, Any] | None = None,
) -> PublicCrop | None:
    """Create the species-level public entry from `crop`'s values if it doesn't exist yet.

    Publishing a variety must never touch an *existing* general entry — other
    contributors may already have curated it — so this is a no-op whenever one
    is found, regardless of how different `crop`'s own values are.

    The general Kultur owns the entry and supplies its values. A legacy
    variety without a private general row keeps its existing fallback.
    """
    if find_general_public_crop(crop_species) is not None:
        return None

    parent = parent or find_variety_publication_parent(crop)
    if parent is not None:
        parent.refresh_from_db()
    public_crop = PublicCrop.objects.create(
        created_by=user,
        status=PublicCrop.STATUS_PUBLISHED,
        version=1,
        crop_species=crop_species,
        original_language_code=original_language_code,
        **crop_model_kwargs(build_public_crop_payload(
            parent or crop,
            public_variety='',
            source_crop=parent,
            crop_species=crop_species,
            original_language_code=original_language_code,
            include_recommendation=True,
            include_specific_properties=False,
        )),
    )
    if proposed_provenance:
        initial_prov = _initial_field_provenance_for_new_entry(
            public_crop=public_crop,
            user=user,
            proposed_provenance=proposed_provenance,
        )
        if initial_prov:
            public_crop.field_provenance = initial_prov
            public_crop.save(update_fields=['field_provenance', 'updated_at'])
    sync_original_language_translation(public_crop)
    _record_public_crop_status_event(
        public_crop=public_crop,
        from_status='',
        to_status=PublicCrop.STATUS_PUBLISHED,
        user=user,
    )
    create_public_crop_revision(
        public_crop=public_crop,
        user=user,
        action=PublicCropRevision.ACTION_CREATED,
    )
    return public_crop


def _sync_single_public_crop_name_if_stale(
    locked: PublicCrop,
    *,
    crop_species: CropSpecies | None = None,
    user: User | None = None,
    record_revision: bool = True,
) -> bool:
    """Align ``locked.name`` / ``name_normalized`` to its linked species if stale.

    The caller must hold a row lock on ``locked`` inside ``transaction.atomic()``.
    Returns True when the stored name was updated.
    """
    from farm.utils import normalize_text

    species = crop_species or locked.crop_species
    if species is None:
        return False
    target_name = species.canonical_name(locked.original_language_code)
    target_normalized = normalize_text(target_name) or ''
    if locked.name == target_name and locked.name_normalized == target_normalized:
        return False
    if record_revision:
        ensure_public_crop_revision(locked)
        previous_snapshot = build_public_crop_snapshot(locked)
        locked.name = target_name
        locked.name_normalized = target_normalized
        locked.version = max(locked.version, 1) + 1
        locked.save(update_fields=['name', 'name_normalized', 'version', 'updated_at'])
        create_public_crop_revision(
            public_crop=locked,
            user=user,
            action=PublicCropRevision.ACTION_UPDATED,
            previous_snapshot=previous_snapshot,
        )
        return True
    locked.name = target_name
    locked.name_normalized = target_normalized
    locked.save(update_fields=['name', 'name_normalized', 'updated_at'])
    return True


@transaction.atomic
def sync_public_crop_names_for_species(
    *,
    crop_species: CropSpecies,
    user: User | None = None,
) -> list[PublicCrop]:
    """Keep linked published and draft entries aligned after a species rename.

    Historical ``withdrawn`` and ``removed`` entries stay untouched; if one is
    later republished or restored, those paths re-derive its name from the
    species before returning it to ``published``.
    """
    species = CropSpecies.objects.prefetch_related('translations').get(pk=crop_species.pk)
    entries = list(
        PublicCrop.objects
        .select_for_update()
        .filter(
            crop_species=species,
            status__in=[PublicCrop.STATUS_PUBLISHED, PublicCrop.STATUS_DRAFT],
        )
        .order_by('id')
    )
    updated: list[PublicCrop] = []
    for entry in entries:
        if _sync_single_public_crop_name_if_stale(
            entry,
            crop_species=species,
            user=user,
            record_revision=entry.status == PublicCrop.STATUS_PUBLISHED,
        ):
            updated.append(entry)
    return updated


def find_owned_public_crop_for_update(*, crop: Crop, user: User | None) -> PublicCrop | None:
    """Return the public crop that this user is allowed to update for the given crop."""
    if user is None:
        return None

    if crop.source_public_crop_id:
        source_public = PublicCrop.objects.filter(
            id=crop.source_public_crop_id,
            status__in=[PublicCrop.STATUS_PUBLISHED, PublicCrop.STATUS_WITHDRAWN],
        ).first()
        if source_public and source_public.created_by_id == user.id:
            return source_public
        # source_public_crop points at an entry owned by someone else (e.g. a
        # collaborator imported/linked it): that doesn't rule out the user having
        # already published their own copy of this same project crop, so fall
        # through to the source_project_crop lookup below instead of bailing.

    linked_public_crop = PublicCrop.objects.filter(
        source_project_crop=crop,
        created_by=user,
        status__in=[PublicCrop.STATUS_PUBLISHED, PublicCrop.STATUS_WITHDRAWN],
    ).order_by('-updated_at', '-id').first()
    if linked_public_crop is not None:
        return linked_public_crop

    return find_owned_general_public_crop_for_update(crop=crop, user=user)


def find_owned_general_public_crop_for_update(
    *,
    crop: Crop,
    user: User | None,
) -> PublicCrop | None:
    """Return this user's species-level public entry for a local general Kultur."""
    if user is None or not getattr(user, 'is_authenticated', False):
        return None
    if not crop.crop_species_id or (crop.variety or '').strip():
        return None
    return (
        PublicCrop.objects
        .filter(
            Q(variety_normalized__isnull=True) | Q(variety_normalized=''),
            crop_species_id=crop.crop_species_id,
            created_by=user,
            status__in=[PublicCrop.STATUS_PUBLISHED, PublicCrop.STATUS_WITHDRAWN],
        )
        .order_by('-updated_at', '-id')
        .first()
    )


def _record_public_crop_status_event(
    *,
    public_crop: PublicCrop,
    from_status: str,
    to_status: str,
    user: User | None,
    reason: str = '',
    note: str = '',
) -> None:
    PublicCropStatusEvent.objects.create(
        public_crop=public_crop,
        from_status=from_status,
        to_status=to_status,
        reason=reason,
        note=note,
        created_by=user,
    )


def _set_public_crop_status(
    *,
    public_crop: PublicCrop,
    status: str,
    user: User | None,
    reason: str = '',
    note: str = '',
) -> PublicCrop:
    previous_status = public_crop.status
    public_crop.status = status
    public_crop.status_changed_at = timezone.now()
    public_crop.status_changed_by = user
    public_crop.removal_reason = reason if status == PublicCrop.STATUS_REMOVED else ''
    public_crop.status_note = note
    if status == PublicCrop.STATUS_PUBLISHED:
        public_crop.published_at = timezone.now()
    public_crop.save(update_fields=[
        'status',
        'status_changed_at',
        'status_changed_by',
        'removal_reason',
        'status_note',
        'published_at',
        'updated_at',
    ])
    _record_public_crop_status_event(
        public_crop=public_crop,
        from_status=previous_status,
        to_status=status,
        user=user,
        reason=reason,
        note=note,
    )
    return public_crop


def _is_public_library_moderator(user: User | None) -> bool:
    return is_public_library_moderator(user)


def _provenance_target_fields_for_update(
    public_crop: PublicCrop,
    changed_fields: list[str],
    next_snapshot: Mapping[str, Any],
    cleaned_provenance: Mapping[str, Any],
) -> list[str]:
    """Include unchanged unreviewed groups when republishing a withdrawn entry with citations."""
    from farm.services.public_crop_provenance import (
        PROVENANCE_REVIEWED_STATUSES,
        field_group_key,
    )

    if public_crop.status != PublicCrop.STATUS_WITHDRAWN or not cleaned_provenance:
        return changed_fields
    existing_prov = (
        public_crop.field_provenance
        if isinstance(public_crop.field_provenance, Mapping) else {}
    )
    changed_set = set(changed_fields)
    targets = list(changed_fields)
    for field in PUBLIC_CROP_EDITABLE_FIELDS:
        if field in changed_set or is_unset_crop_value(next_snapshot.get(field)):
            continue
        group_key = field_group_key(field)
        if group_key not in cleaned_provenance:
            continue
        existing_entry = existing_prov.get(group_key)
        if (
            isinstance(existing_entry, Mapping)
            and existing_entry.get('status') in PROVENANCE_REVIEWED_STATUSES
        ):
            continue
        targets.append(field)
    return targets


@transaction.atomic
def _update_public_crop_from_project_crop(
    *,
    public_crop: PublicCrop,
    crop: Crop,
    public_variety: str | None = None,
    crop_species: CropSpecies | None = None,
    original_language_code: str | None = None,
    companion_note_language: str | None = None,
    user: User | None = None,
    proposed_provenance: Mapping[str, Any] | None = None,
) -> PublicCrop:
    from farm.services.public_crop_provenance import (
        apply_provenance_for_edit,
        can_write_protected_public_crop,
        validate_contributor_proposed_provenance,
    )

    cleaned_provenance = validate_contributor_proposed_provenance(proposed_provenance, crop)
    public_crop = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    ensure_public_crop_revision(public_crop)
    previous_snapshot = build_public_crop_snapshot(public_crop)
    previous_translations = public_crop.descriptions_by_language()
    previous_snapshot['translations'] = previous_translations
    effective_species = crop_species or public_crop.crop_species
    effective_language = (
        original_language_code
        if original_language_code is not None
        else public_crop.original_language_code
    )
    payload = build_public_crop_payload(
        crop,
        public_variety=public_variety,
        crop_species=effective_species,
        original_language_code=effective_language,
        companion_note_language=companion_note_language,
        retained_public_crop=public_crop,
    )
    if COMPANIONS_FIELD in payload:
        payload[COMPANIONS_FIELD] = merge_library_notes(
            payload[COMPANIONS_FIELD], public_crop.companions, companion_note_language or 'de',
        )
    translation_note_update = _extract_translation_note_update(
        payload,
        target_lang=normalize_language_code(crop.notes_language_code),
        original_lang=normalize_language_code(effective_language),
        previous_translations=previous_translations,
    )
    cleaned_provenance = _filter_provenance_to_groups(
        cleaned_provenance, _contributed_provenance_groups_from_payload(payload),
    )
    payload.pop('published_at', None)
    for field, value in payload.items():
        set_crop_field_value(public_crop, field, value)
    if crop_species is not None:
        public_crop.crop_species = crop_species
    if original_language_code is not None:
        public_crop.original_language_code = original_language_code
    next_version = max(public_crop.version, 1) + 1
    next_snapshot = build_public_crop_snapshot(public_crop)
    changed_fields = [
        field for field in PUBLIC_CROP_EDITABLE_FIELDS
        if previous_snapshot.get(field) != next_snapshot.get(field)
    ]
    if translation_note_update is not None and 'notes' not in changed_fields:
        changed_fields.append('notes')
    provenance_fields = _provenance_target_fields_for_update(
        public_crop, changed_fields, next_snapshot, cleaned_provenance,
    )
    actor = user or public_crop.created_by
    next_provenance, prov_changed = apply_provenance_for_edit(
        public_crop.field_provenance,
        changed_fields=provenance_fields,
        provenance_updates=None,
        current_snapshot=next_snapshot,
        user=actor,
        new_version=next_version,
        is_moderator=can_write_protected_public_crop(actor),
        proposed_provenance=cleaned_provenance or None,
    )
    if prov_changed:
        public_crop.field_provenance = next_provenance
    public_crop.version = next_version
    if public_crop.status == PublicCrop.STATUS_WITHDRAWN:
        public_crop.status = PublicCrop.STATUS_PUBLISHED
        public_crop.published_at = timezone.now()
        public_crop.status_changed_at = timezone.now()
    public_crop.save()
    if translation_note_update is not None:
        set_public_crop_note_translation(
            public_crop, translation_note_update[0], translation_note_update[1],
        )
    if previous_snapshot.get('variety') != public_crop.variety:
        prune_trade_names_for_variety(public_crop, user=actor)
    create_public_crop_revision(
        public_crop=public_crop,
        user=actor,
        action=PublicCropRevision.ACTION_UPDATED,
        previous_snapshot=previous_snapshot,
    )
    return public_crop


@transaction.atomic
def _link_crop_to_crop_species(
    *,
    crop: Crop,
    crop_species: CropSpecies,
    previous_species_id: int | None = None,
) -> None:
    """Record the species the crop was published under, group and all.

    Publishing must leave the project's own Kulturen exactly as they were apart
    from this link, so the rest of the crop's Kultur group adopts the species
    with it — otherwise publishing one Sorte would leave a second Kultur of the
    same name behind for the Sorten that stayed unpublished.

    ``previous_species_id`` carries the same guarantee through a reclassified
    parent, where the group's rows already hold the species being moved away
    from instead of none.
    """
    lock_crop_project(crop.project_id)
    member_ids = _crop_group_member_ids(
        crop, target_species_id=crop_species.pk, previous_species_id=previous_species_id,
    )
    for values in Crop.objects.filter(pk__in=member_ids).exclude(specific_properties={}).values_list('specific_properties', flat=True):
        errors = specific_property_errors(values, crop_species.specific_property_profile)
        if errors:
            raise ApiValidationError({'specific_properties': errors})
    crop.crop_species = crop_species
    validate_crop_identity(crop)
    crop.save(update_fields=['crop_species', 'updated_at'], record_history=False)
    sync_crop_species_across_crop_group(crop, previous_species_id=previous_species_id)


@dataclass(frozen=True)
class PublicCropSpeciesRelinkResult:
    """Outcome of a "Kulturart korrigieren" request.

    ``status`` is ``RELINKED`` when the correction was applied, or
    ``PENDING_SPECIES_PROPOSAL`` when the target species is still awaiting
    moderation and the relink was recorded to run on approval instead.
    """

    STATUS_RELINKED = 'relinked'
    STATUS_PENDING_SPECIES_PROPOSAL = 'pending_species_proposal'

    public_crop: PublicCrop
    status: str
    relink_request: PublicCropSpeciesRelinkRequest | None = None


def _require_species_relink_moderator(user: User | None) -> None:
    if not _is_public_library_moderator(user):
        raise PublicCropPermissionError(
            'Moderator privileges are required to correct a crop species mapping.',
            code='moderator_required',
        )


def _validate_public_crop_species_relink(
    *,
    public_crop: PublicCrop,
    user: User | None,
    crop_species: CropSpecies,
    variety: str | None = None,
) -> None:
    """Everything that makes a relink inapplicable, before anything is written.

    Moderator-gated rather than admin-gated on purpose: correcting a wrong
    species mapping (or reconciling a stale entry name from its linked species)
    never accepts an arbitrary free-text name — the canonical species name is
    always derived from ``crop_species``. The ``variety`` may move alongside it
    (splitting a too-general species, e.g. "Gurke", into more specific ones
    means each Sorte's variety often needs correcting in the same step, not
    just its species) — but an actual variety *change* still mutates that part
    of the identity, so it stays behind the same admin gate
    :func:`update_public_crop_directly` uses for a direct variety rename
    (``public_crop_identity_admin_required``). A moderator who is not an admin
    may still relink the species or repair a stale name alone.

    ``variety`` is ``None`` when the caller is not touching it, which keeps
    the "nothing actually changed" check — and the permission check above —
    about the species and derived name alone in that case.
    """
    _require_species_relink_moderator(user)
    if (
        variety is not None
        and variety != public_crop.variety
        and not is_public_library_admin(user)
    ):
        raise PublicCropPermissionError(
            'Administrator privileges are required to rename a public crop variety.',
            code='public_crop_identity_admin_required',
        )
    check_public_crop_species_relink_target(
        public_crop=public_crop, crop_species=crop_species, variety=variety,
    )


def validate_public_crop_species_relink(
    *,
    public_crop: PublicCrop,
    user: User | None,
    crop_species: CropSpecies,
    variety: str | None = None,
) -> None:
    """Refuse a crop species correction ``user`` could not apply now, writing nothing.

    A token that prepares library changes (#2931) is checked with its owner's
    rights before the correction is queued; the confirming moderator's
    approval runs :func:`relink_public_crop_species` and its checks again.
    """
    _validate_public_crop_species_relink(
        public_crop=public_crop, user=user, crop_species=crop_species, variety=variety,
    )


def check_public_crop_species_relink_target(
    *,
    public_crop: PublicCrop,
    crop_species: CropSpecies,
    variety: str | None = None,
) -> None:
    """The checks of a crop species correction that do not depend on who applies it.

    Raises the same errors as :func:`relink_public_crop_species` for an entry
    that is not published, a rejected or retired target, a correction that
    changes nothing and an identity another entry already has. The review of
    a prepared correction (#2931) uses it without a moderator at hand.
    """
    from farm.utils import normalize_text

    if public_crop.status != PublicCrop.STATUS_PUBLISHED:
        raise PublicCropStatusTransitionError(
            'Only published entries can have their crop species corrected.',
        )
    if crop_species.status == CropSpecies.STATUS_REJECTED:
        raise PublicCropSpeciesRelinkError(
            'A rejected crop species cannot be used as a mapping target.',
            code='crop_species_rejected',
        )
    if crop_species.pk != public_crop.crop_species_id and is_retired_species(crop_species.pk):
        raise PublicCropSpeciesRelinkError(
            'A crop species that was merged into or replaced by another one cannot be '
            'used as a mapping target.',
            code='crop_species_retired',
        )
    target_variety = variety if variety is not None else public_crop.variety
    target_name = crop_species.canonical_name(public_crop.original_language_code)
    target_name_normalized = normalize_text(target_name) or ''
    species_changed = crop_species.pk != public_crop.crop_species_id
    variety_changed = target_variety != public_crop.variety
    name_is_stale = (
        public_crop.name != target_name
        or public_crop.name_normalized != target_name_normalized
    )
    if not species_changed and not variety_changed and not name_is_stale:
        raise PublicCropSpeciesRelinkError(
            'This entry is already mapped to that crop species and variety.',
            code='crop_species_unchanged',
        )
    if species_changed or variety_changed:
        conflict = find_public_crop_identity_conflict(
            public_crop,
            variety=target_variety,
            crop_species_id=crop_species.pk,
        )
        if conflict is not None:
            raise PublicCropIdentityConflictError(conflicting_public_crop=conflict)


def _clear_variety_only_fields_on_species_relink(
    locked: PublicCrop,
    update_fields: list[str],
) -> None:
    from farm.services.public_crop_provenance import field_group_key

    for field in VARIETY_ONLY_COPY_FIELDS:
        set_crop_field_value(locked, field, '')
    update_fields.extend(VARIETY_ONLY_COPY_FIELDS)
    if not isinstance(locked.field_provenance, dict) or not locked.field_provenance:
        return
    cleared_groups = {field_group_key(field) for field in VARIETY_ONLY_COPY_FIELDS}
    if any(group in locked.field_provenance for group in cleared_groups):
        locked.field_provenance = {
            key: val for key, val in locked.field_provenance.items()
            if key not in cleared_groups
        }
        update_fields.append('field_provenance')


def _apply_public_crop_species_relink(
    *,
    public_crop: PublicCrop,
    user: User | None,
    crop_species: CropSpecies,
    variety: str | None = None,
    species_change: CropSpeciesChange | None = None,
) -> PublicCrop:
    """Move a library entry onto ``crop_species`` (or repair a stale name) and audit it.

    The entry's ``name`` and ``name_normalized`` are always derived from
    ``crop_species`` in the entry's ``original_language_code`` so public
    entries can never diverge from their linked species.

    The audit is a :class:`PublicCropRevision`, not a
    :class:`PublicCropStatusEvent`: the entry's status does not change, and the
    revision's ``changed_fields`` already carry exactly what has to be on
    record — who, when, and the old and new ``crop_species``/``name``/``variety``.

    The species being corrected away from is deliberately left untouched: other
    entries may still map to it correctly, and taking it out of circulation is
    the separate species reject/lifecycle decision.

    Only the library entry moves (#2762). Project crops linked to it, the
    publishing project's source crop group included, keep their species until
    somebody in that project changes it; the callers notify those projects.

    ``variety`` is ``None`` when the caller is not touching it.
    ``species_change`` is the crop species change committing or reverting
    this move; the revision references it.
    """
    from farm.utils import normalize_text

    with transaction.atomic():
        locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        previous_species_id = locked.crop_species_id
        target_variety = variety if variety is not None else locked.variety
        target_name = crop_species.canonical_name(locked.original_language_code)
        target_name_normalized = normalize_text(target_name) or ''
        species_changed = previous_species_id != crop_species.pk
        variety_changed = target_variety != locked.variety
        name_changed = (
            locked.name != target_name
            or locked.name_normalized != target_name_normalized
        )
        if not species_changed and not variety_changed and not name_changed:
            return locked
        if species_changed or variety_changed:
            # Re-asked under the row lock: the caller's check ran before it, so a
            # concurrent publish or relink could have claimed this identity since.
            conflict = find_public_crop_identity_conflict(
                locked,
                variety=target_variety,
                crop_species_id=crop_species.pk,
            )
            if conflict is not None:
                raise PublicCropIdentityConflictError(conflicting_public_crop=conflict)
        ensure_public_crop_revision(locked)
        previous_snapshot = build_public_crop_snapshot(locked)
        locked.crop_species = crop_species
        locked.name = target_name
        locked.name_normalized = target_name_normalized
        locked.variety = target_variety
        update_fields = [
            'crop_species', 'name', 'name_normalized',
            'variety', 'variety_normalized', 'version', 'updated_at',
        ]
        if is_species_level_entry(locked) and (species_changed or variety_changed):
            _clear_variety_only_fields_on_species_relink(locked, update_fields)
        if species_changed:
            errors = crop_specific_property_errors(locked)
            if errors:
                raise ApiValidationError(errors)
        locked.version = max(locked.version, 1) + 1
        locked.save(update_fields=update_fields)
        if variety_changed:
            prune_trade_names_for_variety(locked, user=user)
        revision_action = (
            PublicCropRevision.ACTION_SPECIES_RELINKED
            if species_changed or variety_changed
            else PublicCropRevision.ACTION_UPDATED
        )
        create_public_crop_revision(
            public_crop=locked,
            user=user,
            action=revision_action,
            previous_snapshot=previous_snapshot,
            species_change=species_change,
        )
        return locked


def _crop_group_member_ids(
    crop: Crop,
    *,
    target_species_id: int,
    previous_species_id: int | None,
) -> list[int]:
    """``crop`` plus every row the group sync will move with it."""
    sibling_ids = crop_group_rows_to_sync(
        crop,
        target_species_id=target_species_id,
        previous_species_id=previous_species_id,
    ).values_list('pk', flat=True)
    return [crop.pk, *sibling_ids]


def _relink_and_notify_linked_projects(
    *,
    public_crop: PublicCrop,
    user: User | None,
    crop_species: CropSpecies,
    variety: str | None,
) -> PublicCrop:
    """Apply one correction and tell the projects linked to the entry.

    The correction moves only the library entry; every project linked to it,
    the publishing one included, keeps its crops as they are and is told once.
    A name-only repair changes no species and notifies nobody.
    """
    from farm.services.crop_species_change_notifications import (
        CHANGE_KIND_RELINK,
        LibrarySpeciesMove,
        notify_projects_of_library_species_change,
    )

    previous_species_id = public_crop.crop_species_id
    updated = _apply_public_crop_species_relink(
        public_crop=public_crop,
        user=user,
        crop_species=crop_species,
        variety=variety,
    )
    if previous_species_id != updated.crop_species_id:
        notify_projects_of_library_species_change(
            moves=[LibrarySpeciesMove(
                public_crop=updated,
                from_species_id=previous_species_id,
                to_species_id=updated.crop_species_id,
            )],
            change_kind=CHANGE_KIND_RELINK,
        )
    return updated


def relink_public_crop_species(
    *,
    public_crop: PublicCrop,
    user: User | None,
    crop_species: CropSpecies,
    note: str = '',
    variety: str | None = None,
    base_version: int | None = None,
) -> PublicCropSpeciesRelinkResult:
    """Correct a published entry's crop species mapping ("Kulturart korrigieren")
    or reconcile a stale stored name from its linked species.

    A species that is still ``proposed`` is not applied right away when moving
    from another species — see :class:`~farm.models.PublicCropSpeciesRelinkRequest`
    for why the entry has to stay on its current species until the proposal is
    decided; ``variety`` is parked on the same request and applied together
    with it.

    ``variety`` is ``None`` when the caller is not touching it (only the
    species and/or derived canonical name is being corrected). ``base_version``
    guards against overwriting a newer entry version.
    """
    # Before the version check, whose conflict names the entry's current version.
    _require_species_relink_moderator(user)
    normalized_variety = variety.strip() if variety is not None else None
    with transaction.atomic():
        locked = (
            PublicCrop.objects
            .select_for_update(of=('self',))
            .select_related('crop_species')
            .get(pk=public_crop.pk)
        )
        target_species = (
            CropSpecies.objects.prefetch_related('translations').get(pk=crop_species.pk)
        )
        _validate_base_version(locked, base_version)
        _validate_public_crop_species_relink(
            public_crop=locked,
            user=user,
            crop_species=target_species,
            variety=normalized_variety,
        )
        relink_request = _record_species_relink_request(
            public_crop=locked,
            user=user,
            crop_species=target_species,
            note=note,
            variety=normalized_variety,
        )
        if target_species.is_pending and target_species.pk != locked.crop_species_id:
            return PublicCropSpeciesRelinkResult(
                public_crop=locked,
                status=PublicCropSpeciesRelinkResult.STATUS_PENDING_SPECIES_PROPOSAL,
                relink_request=relink_request,
            )
        updated = _relink_and_notify_linked_projects(
            public_crop=locked,
            user=user,
            crop_species=target_species,
            variety=normalized_variety,
        )
        _resolve_relink_request(
            relink_request,
            status=PublicCropSpeciesRelinkRequest.STATUS_COMPLETED,
        )
        return PublicCropSpeciesRelinkResult(
            public_crop=updated,
            status=PublicCropSpeciesRelinkResult.STATUS_RELINKED,
            relink_request=relink_request,
        )


def _record_species_relink_request(
    *,
    public_crop: PublicCrop,
    user: User | None,
    crop_species: CropSpecies,
    note: str,
    variety: str | None = None,
) -> PublicCropSpeciesRelinkRequest:
    """Record the correction itself, before it is applied or parked.

    Every relink gets a row, not just the ones waiting on a species proposal:
    it is where the moderator's ``note`` (the *why* of the correction) lives —
    :class:`PublicCropRevision` has no free-text field — and it keeps "which
    entries were remapped, by whom, from what, and why" answerable with one
    query instead of a scan through revision diffs.

    An entry has at most one *pending* correction: a moderator who changes
    their mind about the target replaces the earlier request rather than
    queueing a second one that would fight it on approval.
    """
    with transaction.atomic():
        PublicCropSpeciesRelinkRequest.objects.filter(
            public_crop=public_crop,
            status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        ).update(
            status=PublicCropSpeciesRelinkRequest.STATUS_CANCELLED,
            resolution_note='Superseded by a newer crop species correction.',
            resolved_at=timezone.now(),
        )
        return PublicCropSpeciesRelinkRequest.objects.create(
            public_crop=public_crop,
            from_crop_species_id=public_crop.crop_species_id,
            to_crop_species=crop_species,
            to_variety=variety,
            requested_by=user,
            note=note,
        )


def _resolve_relink_request(
    request: PublicCropSpeciesRelinkRequest,
    *,
    status: str,
    resolution_note: str = '',
) -> None:
    request.status = status
    request.resolution_note = resolution_note
    request.resolved_at = timezone.now()
    request.save(update_fields=['status', 'resolution_note', 'resolved_at'])


def _notify_relink_request_cancelled(
    request: PublicCropSpeciesRelinkRequest,
    *,
    reason_context: str,
    visible_at: datetime | None = None,
) -> Any:
    """Tell the moderator their parked correction will not happen after all.

    The dialog promises the entry is relinked automatically once the species is
    approved. When that promise cannot be kept — the proposal was rejected, the
    entry is gone, or somebody else claimed the identity meanwhile — the
    moderator has to hear it, or they are left believing a correction was made
    that silently was not. Nothing else surfaces a resolved request.

    Imported locally for the same reason the rest of this module's cross-app
    calls are: `notifications` is a separate app and this keeps the public crop
    library's import surface unchanged.
    """
    from notifications.models import Notification
    from notifications.services import create_notification

    public_crop = request.public_crop
    species_name = request.to_crop_species.name
    return create_notification(
        recipient=request.requested_by,
        notification_type=Notification.TYPE_PUBLIC_CROP_SPECIES_RELINK_CANCELLED,
        message=(
            f'The crop species correction of "{public_crop.name}" to '
            f'"{species_name}" was not applied: {reason_context}'
        ),
        context={
            'name': public_crop.name,
            'species_name': species_name,
            'species_id': request.to_crop_species_id,
        },
        target_type=Notification.TARGET_PUBLIC_CROP,
        target_id=public_crop.id,
        visible_at=visible_at,
    )


def cancel_pending_species_relink(public_crop: PublicCrop, *, resolution_note: str) -> None:
    """Cancel the correction parked on ``public_crop``, if any, and tell its moderator."""
    pending = PublicCropSpeciesRelinkRequest.objects.filter(
        public_crop=public_crop, status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
    ).select_related('public_crop', 'to_crop_species', 'requested_by')
    for request in pending:
        _cancel_relink_request(request, resolution_note=resolution_note)


def _cancel_relink_request(
    request: PublicCropSpeciesRelinkRequest,
    *,
    resolution_note: str,
    visible_at: datetime | None = None,
) -> Any:
    _resolve_relink_request(
        request,
        status=PublicCropSpeciesRelinkRequest.STATUS_CANCELLED,
        resolution_note=resolution_note,
    )
    return _notify_relink_request_cancelled(
        request, reason_context=resolution_note, visible_at=visible_at,
    )


def complete_public_crop_species_relinks(
    *,
    crop_species: CropSpecies,
    user: User | None,
) -> list[PublicCrop]:
    """Apply every correction that was waiting for this species to be approved.

    Called from the species approval so the moderator who filed the correction
    never has to repeat it. Each request is re-validated: the entry may have
    been removed, or another entry may have claimed the same species+variety
    identity in the meantime, and neither may be forced through just because
    the request is older — nor may either fail the approval itself.
    """
    from farm.utils import normalize_text

    target_species = (
        CropSpecies.objects.prefetch_related('translations').get(pk=crop_species.pk)
    )
    pending = (
        PublicCropSpeciesRelinkRequest.objects
        .filter(
            to_crop_species=target_species,
            status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        )
        .select_related('public_crop', 'to_crop_species', 'requested_by')
    )
    relinked: list[PublicCrop] = []
    for request in pending:
        public_crop = request.public_crop
        if public_crop.status != PublicCrop.STATUS_PUBLISHED:
            _cancel_relink_request(request, resolution_note='The entry is no longer published.')
            continue
        target_variety = request.to_variety if request.to_variety is not None else public_crop.variety
        target_name = target_species.canonical_name(public_crop.original_language_code)
        target_name_normalized = normalize_text(target_name) or ''
        name_matches = (
            public_crop.name == target_name
            and public_crop.name_normalized == target_name_normalized
        )
        if (
            public_crop.crop_species_id == target_species.pk
            and target_variety == public_crop.variety
            and name_matches
        ):
            _resolve_relink_request(request, status=PublicCropSpeciesRelinkRequest.STATUS_COMPLETED)
            continue
        try:
            relinked.append(_relink_and_notify_linked_projects(
                public_crop=public_crop,
                user=request.requested_by or user,
                crop_species=target_species,
                variety=request.to_variety,
            ))
        except PublicCropIdentityConflictError:
            # Someone published that identity while the proposal was in review.
            # The approval itself is sound, so drop the correction rather than
            # failing the moderator's decision.
            _cancel_relink_request(
                request,
                resolution_note=(
                    'Another published entry already uses this crop species and variety.'
                ),
            )
            continue
        _resolve_relink_request(request, status=PublicCropSpeciesRelinkRequest.STATUS_COMPLETED)
    return relinked


def cancel_public_crop_species_relinks_for_rejection(
    *,
    crop_species: CropSpecies,
    visible_at: datetime | None = None,
) -> tuple[list[dict[str, Any]], list[int]]:
    """Cancel pending relinks targeting a rejected species and capture undo snapshots (#3400).

    Resolved one by one rather than with a bulk ``update()``: each requesting
    moderator is owed the news that their correction will not happen (held
    until ``visible_at`` while the rejection can still be undone).
    """
    pending = list(
        PublicCropSpeciesRelinkRequest.objects
        .select_for_update(of=('self',))
        .filter(
            to_crop_species=crop_species,
            status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        )
        .select_related('public_crop', 'to_crop_species', 'requested_by')
        .order_by('pk')
    )
    snapshots: list[dict[str, Any]] = []
    notification_ids: list[int] = []
    for request in pending:
        notification = _cancel_relink_request(
            request,
            resolution_note='The proposed crop species was rejected.',
            visible_at=visible_at,
        )
        if notification is not None:
            notification_ids.append(notification.pk)
        snapshots.append({
            'id': request.pk,
            'public_crop_id': request.public_crop_id,
            'public_crop_species_id': request.public_crop.crop_species_id,
            'resolved_at': request.resolved_at.isoformat() if request.resolved_at else None,
            'resolution_note': request.resolution_note,
        })
    return snapshots, notification_ids


def cancel_public_crop_species_relinks(*, crop_species: CropSpecies) -> int:
    """Drop the corrections waiting on a species proposal a moderator rejected."""
    cancelled, _ = cancel_public_crop_species_relinks_for_rejection(crop_species=crop_species)
    return len(cancelled)


def _initial_field_provenance_for_new_entry(
    *,
    public_crop: PublicCrop,
    user: User | None,
    provenance_updates: Mapping[str, Any] | None = None,
    proposed_provenance: Mapping[str, Any] | None = None,
    proposal_author: User | None = None,
) -> dict[str, Any]:
    from farm.services.public_crop_provenance import (
        apply_provenance_for_edit,
        can_write_protected_public_crop,
        validate_contributor_proposed_provenance,
        validate_moderator_provenance_updates,
    )

    if not provenance_updates and not proposed_provenance:
        return {}
    validated_updates = (
        validate_moderator_provenance_updates(provenance_updates, public_crop)
        if provenance_updates else None
    )
    cleaned_proposed = validate_contributor_proposed_provenance(proposed_provenance, public_crop)
    snapshot = build_public_crop_snapshot(public_crop)
    populated_fields = [
        field for field in PUBLIC_CROP_EDITABLE_FIELDS
        if not is_unset_crop_value(snapshot.get(field))
    ]
    next_prov, _ = apply_provenance_for_edit(
        {},
        changed_fields=populated_fields,
        provenance_updates=validated_updates,
        current_snapshot=snapshot,
        user=user,
        new_version=public_crop.version or 1,
        is_moderator=can_write_protected_public_crop(user),
        proposal_author=proposal_author,
        proposed_provenance=cleaned_proposed or None,
    )
    return next_prov


def _existing_publish_requires_protection_review(
    *,
    crop: Crop,
    user: User | None,
    checks: PublishingCheckResult,
    update_target: PublicCrop,
    publish_as_general: bool,
    companion_note_language: str | None,
) -> bool:
    from farm.services.public_crop_provenance import (
        can_write_protected_public_crop,
        find_published_species_entry,
        protected_groups_touched,
    )

    if can_write_protected_public_crop(user):
        return False
    public_variety = _resolve_public_variety(publish_as_general)
    previous_snapshot = build_public_crop_snapshot(update_target)
    payload = build_public_crop_payload(
        crop,
        public_variety=public_variety,
        crop_species=checks.crop_species or update_target.crop_species,
        original_language_code=checks.original_language_code,
        companion_note_language=companion_note_language,
        retained_public_crop=update_target,
    )
    if COMPANIONS_FIELD in payload:
        payload[COMPANIONS_FIELD] = merge_library_notes(
            payload[COMPANIONS_FIELD], update_target.companions, companion_note_language or 'de',
        )
    changing = [
        field for field, value in payload.items()
        if field in PUBLIC_CROP_EDITABLE_FIELDS
        and not _same_public_field_value(field, previous_snapshot.get(field), _json_safe(value))
    ]
    species_entry = find_published_species_entry(update_target)
    return bool(protected_groups_touched(update_target, changing, species_entry=species_entry))


def _preview_variety_draft_payload(
    *,
    crop: Crop,
    checks: PublishingCheckResult,
    target: VarietyPublicationParent | None,
    parent_decision: dict[str, Any] | None,
    public_variety: str | None,
    user: User | None,
) -> dict[str, Any]:
    if parent_decision is not None:
        with transaction.atomic(), revision_actor(user):
            _prepare_variety_publication(crop, checks.crop_species, target, parent_decision, user)
            payload = build_public_crop_payload(
                crop,
                public_variety=public_variety,
                crop_species=checks.crop_species,
                original_language_code=checks.original_language_code,
                include_recommendation=True,
            )
            transaction.set_rollback(True)
        crop.refresh_from_db()
        if target is not None and target.crop is not None:
            target.crop.refresh_from_db()
        return payload
    return build_public_crop_payload(
        crop,
        public_variety=public_variety,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        include_recommendation=True,
    )


@transaction.atomic
def publish_crop_to_public_library(
    *,
    crop: Crop,
    user: User | None,
    crop_species_id: int | None = None,
    original_language_code: str | None = None,
    publish_as_general: bool = False,
    require_moderation: bool = False,
    companion_note_language: str | None = None,
    parent_decision: dict[str, Any] | None = None,
    origin_api: bool = False,
    origin_declared_agent: bool = False,
    pending_parent_id: int | None = None,
    proposal_reason: str = '',
    proposed_provenance: Mapping[str, Any] | None = None,
    contribution_policy: ContributionPolicy | None = None,
) -> tuple[PublicCrop, list[DuplicateCandidate], str]:
    policy = contribution_policy or ContributionPolicy.legacy(
        require_moderation=require_moderation, user=user,
    )
    require_moderation = require_moderation or policy.reviews_everything
    # Resolve the private group and its link after the project lock, before any
    # species change can move the variety to another group.
    lock_crop_project(crop.project_id)
    crop = Crop.objects.get(pk=crop.pk, project_id=crop.project_id)
    update_target = find_owned_public_crop_for_update(crop=crop, user=user)
    parent = _lock_variety_publication_parent(
        crop, crop_species_id,
        updates_existing_entry=update_target is not None, from_project=True,
    )
    if publish_as_general and parent is not None and parent.source_public_crop_id:
        raise VarietyPublicationParentConflict(
            PUBLISH_BLOCKER_LINKED_PARENT_REQUIRES_VARIETY,
            'Publish this variety under the linked parent entry.',
        )
    # Checked before the quality gate: a copy that has not taken over the current
    # public version must not overwrite it, however complete its own fields are.
    unpublished_reason = unpublished_link_reason(crop)
    if unpublished_reason is not None and not can_republish_withdrawn_entry(crop, user, update_target):
        raise PublicCropLinkUnavailableError(reason=unpublished_reason)
    if update_target and has_pending_public_crop_update(crop):
        rejected = is_public_crop_update_rejected(crop)
        raise PublicCropUpdateBlockedError(
            reason='update_rejected' if rejected else 'update_pending',
        )

    check_result = build_publishing_check_result(
        crop=crop,
        crop_species_id=crop_species_id,
        original_language_code=original_language_code,
        user=user,
        publish_as_general=publish_as_general,
    )
    # Duplicates are reported separately (DuplicatePublicCropError, or an
    # update of the caller's own entry), so only the other blockers fail here.
    if any(reason != PUBLISH_BLOCKER_DUPLICATES for reason in check_result.blocking_reasons):
        raise PublicCropPublishingValidationError(check_result=check_result)
    validate_contributed_values(crop, PUBLIC_CROP_EDITABLE_FIELDS)
    target = check_result.variety_parent
    if parent_decision is not None:
        if publish_as_general or update_target:
            raise VarietyPublicationParentConflict(
                'variety_parent_changed',
                'The parent selection belongs to a new variety publication.',
            )
        target = _check_variety_parent_selection(target, parent_decision, check_result.crop_species)

    duplicates = check_result.duplicates
    if update_target:
        return _publish_existing_crop(
            crop, user, check_result, update_target,
            publish_as_general, require_moderation, companion_note_language,
            proposed_provenance=proposed_provenance,
            policy=policy,
            origin_api=origin_api,
            origin_declared_agent=origin_declared_agent,
        )

    if duplicates:
        raise DuplicatePublicCropError(
            duplicates=duplicates,
            normalized_identity={
                'name': crop.name_normalized,
                'variety': '' if publish_as_general else crop.variety_normalized,
                'crop_species': str(check_result.crop_species.id),
            },
        )
    return _publish_new_crop(
        crop=crop, user=user, checks=check_result, target=target,
        parent_decision=parent_decision, publish_as_general=publish_as_general,
        require_moderation=require_moderation,
        companion_note_language=companion_note_language,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        pending_parent_id=pending_parent_id,
        proposal_reason=proposal_reason,
        proposed_provenance=proposed_provenance,
        policy=policy,
    )


def _publish_new_crop(
    *,
    crop: Crop,
    user: User | None,
    checks: PublishingCheckResult,
    target: VarietyPublicationParent | None,
    parent_decision: dict[str, Any] | None,
    publish_as_general: bool,
    require_moderation: bool,
    companion_note_language: str | None = None,
    origin_api: bool = False,
    origin_declared_agent: bool = False,
    pending_parent_id: int | None = None,
    proposal_reason: str = '',
    proposed_provenance: Mapping[str, Any] | None = None,
    policy: ContributionPolicy,
) -> tuple[PublicCrop, list[DuplicateCandidate], str]:
    from farm.services.public_crop_provenance import validate_contributor_proposed_provenance

    cleaned_provenance = validate_contributor_proposed_provenance(proposed_provenance, crop)
    public_variety = _resolve_public_variety(publish_as_general)
    before = _serialize_instance(crop)
    split = _route_new_crop_publication(
        crop=crop, checks=checks, target=target, parent_decision=parent_decision,
        public_variety=public_variety, user=user, policy=policy,
        publish_as_general=publish_as_general, pending_parent_id=pending_parent_id,
        companion_note_language=companion_note_language,
        sourced_groups=set(cleaned_provenance), require_moderation=require_moderation,
    )
    whole_reason = split.whole_review_reason if split is not None else None
    whole_live = split is not None and split.whole_live_reason is not None
    if split is not None and whole_reason is None and not whole_live:
        return _publish_new_entry_split(
            crop=crop, user=user, checks=checks, target=target, parent_decision=parent_decision,
            publish_as_general=publish_as_general, public_variety=public_variety,
            companion_note_language=companion_note_language,
            policy=policy, routing=split, before=before,
            origin_api=origin_api, origin_declared_agent=origin_declared_agent,
            proposal_reason=proposal_reason, cleaned_provenance=cleaned_provenance,
        )
    require_moderation = whole_reason is not None
    if not (publish_as_general or require_moderation) and _new_variety_overrides_protected(
        crop=crop, checks=checks, target=target, parent_decision=parent_decision,
        public_variety=public_variety, user=user,
    ):
        # Fall through to the moderated path below so the private link and
        # species preparation stay identical to an ordinary queued publish.
        require_moderation = True
        whole_reason = REASON_PROTECTED
    if require_moderation:
        return _queue_new_crop_publication(
            crop=crop, user=user, checks=checks, target=target, parent_decision=parent_decision,
            publish_as_general=publish_as_general, public_variety=public_variety, before=before,
            origin_api=origin_api, origin_declared_agent=origin_declared_agent,
            pending_parent_id=pending_parent_id, proposal_reason=proposal_reason,
            cleaned_provenance=cleaned_provenance, whole_reason=whole_reason,
        )

    with revision_actor(user):
        _prepare_variety_publication(crop, checks.crop_species, target, parent_decision, user)
    created_general_entry: PublicCrop | None = None
    if not publish_as_general:
        created_general_entry = ensure_general_public_crop(
            crop_species=checks.crop_species,
            crop=crop,
            original_language_code=checks.original_language_code,
            user=user,
            parent=target.crop if target else None,
            proposed_provenance=cleaned_provenance or None,
        )

    public_crop = PublicCrop.objects.create(
        created_by=user,
        status=PublicCrop.STATUS_PUBLISHED,
        version=1,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        **crop_model_kwargs(build_public_crop_payload(
            crop,
            public_variety=public_variety,
            crop_species=checks.crop_species,
            original_language_code=checks.original_language_code,
            include_recommendation=True,
        )),
    )
    if cleaned_provenance:
        initial_prov = _initial_field_provenance_for_new_entry(
            public_crop=public_crop,
            user=user,
            proposed_provenance=cleaned_provenance,
        )
        if initial_prov:
            public_crop.field_provenance = initial_prov
            public_crop.save(update_fields=['field_provenance', 'updated_at'])
    sync_original_language_translation(public_crop)
    _record_public_crop_status_event(
        public_crop=public_crop,
        from_status='',
        to_status=PublicCrop.STATUS_PUBLISHED,
        user=user,
    )
    create_public_crop_revision(
        public_crop=public_crop,
        user=user,
        action=PublicCropRevision.ACTION_CREATED,
    )
    _link_owned_entry_to_project_rows(
        crop=crop,
        entry=public_crop,
        publish_as_general=publish_as_general,
        user=user,
        before=before,
        created_general_entry=created_general_entry,
    )
    if whole_live and split is not None:
        _record_trusted_new_entries(
            public_crop=public_crop, created_general_entry=created_general_entry, user=user,
            crop=crop, routing=split, origin_api=origin_api,
            origin_declared_agent=origin_declared_agent, cleaned_provenance=cleaned_provenance,
        )
    return public_crop, checks.duplicates, 'created'


def _queue_new_crop_publication(
    *,
    crop: Crop,
    user: User | None,
    checks: PublishingCheckResult,
    target: VarietyPublicationParent | None,
    parent_decision: dict[str, Any] | None,
    publish_as_general: bool,
    public_variety: str | None,
    before: dict[str, Any],
    origin_api: bool,
    origin_declared_agent: bool,
    pending_parent_id: int | None,
    proposal_reason: str,
    cleaned_provenance: Mapping[str, Any],
    whole_reason: str | None,
) -> tuple[PublicCrop, list[DuplicateCandidate], str]:
    """Queue a whole new publication as a draft and one new-publish proposal."""
    draft_payload = _preview_variety_draft_payload(
        crop=crop, checks=checks, target=target, parent_decision=parent_decision,
        public_variety=public_variety, user=user,
    )
    if parent_decision is None:
        with revision_actor(user):
            _prepare_variety_publication(
                crop, checks.crop_species, target, parent_decision, user,
            )
        draft_payload = build_public_crop_payload(
            crop,
            public_variety=public_variety,
            crop_species=checks.crop_species,
            original_language_code=checks.original_language_code,
            include_recommendation=True,
        )
    from farm.services.public_crop_proposal_dedupe import (
        OUTCOME_UNCHANGED,
        submit_new_publish_proposal,
    )

    allowed_groups = contributed_provenance_groups_for_publication(
        crop=crop,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        publish_as_general=publish_as_general,
        parent=target.crop if target else find_variety_publication_parent(crop),
        primary_payload=draft_payload or {},
        pending_parent_id=pending_parent_id,
    )
    queued_provenance = _filter_provenance_to_groups(cleaned_provenance, allowed_groups)
    submission = submit_new_publish_proposal(
        crop=crop,
        user=user,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        draft_payload=draft_payload or {},
        publish_as_general=publish_as_general,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        parent_decision=parent_decision,
        pending_parent_id=pending_parent_id,
        proposed_provenance=queued_provenance,
        proposal_reason=proposal_reason,
    )
    draft_public_crop = submission.proposal.public_crop
    draft_public_crop._pending_proposal_result = submission  # type: ignore[attr-defined]
    draft_public_crop._contribution_outcome = ContributionOutcome(  # type: ignore[attr-defined]
        routing=ContributionRouting.build((), whole_review_reason=whole_reason),
    )
    if parent_decision is None and submission.outcome != OUTCOME_UNCHANGED:
        with revision_actor(user):
            _record_library_crop_revision(crop, before, force=True)
    return draft_public_crop, checks.duplicates, 'pending_moderation'


def _record_trusted_new_entries(
    *,
    public_crop: PublicCrop,
    created_general_entry: PublicCrop | None,
    user: User | None,
    crop: Crop,
    routing: ContributionRouting,
    origin_api: bool,
    origin_declared_agent: bool,
    cleaned_provenance: Mapping[str, Any],
) -> None:
    """Record a trusted contributor's live new entries for the moderators' feed."""
    from farm.services.live_contributions import record_live_new_publish

    variety_provenance = {
        group: meta for group, meta in cleaned_provenance.items()
        if group in (public_crop.field_provenance or {})
    }
    live = record_live_new_publish(
        public_crop=public_crop, user=user, routing=routing, source_crop=crop,
        origin_api=origin_api, origin_declared_agent=origin_declared_agent,
        proposed_provenance=variety_provenance,
    )
    if created_general_entry is not None:
        general_provenance = {
            group: meta for group, meta in cleaned_provenance.items()
            if group in (created_general_entry.field_provenance or {})
        }
        record_live_new_publish(
            public_crop=created_general_entry, user=user, routing=routing, source_crop=crop,
            origin_api=origin_api, origin_declared_agent=origin_declared_agent,
            proposed_provenance=general_provenance,
        )
    public_crop._contribution_outcome = ContributionOutcome(  # type: ignore[attr-defined]
        routing=routing, live_contribution=live,
    )


def _new_variety_overrides_protected(
    *,
    crop: Crop,
    checks: PublishingCheckResult,
    target: VarietyPublicationParent | None,
    parent_decision: dict[str, Any] | None,
    public_variety: str | None,
    user: User | None,
) -> bool:
    """Whether a library editor without moderator rights would override a protected value."""
    from farm.services.public_crop_provenance import (
        can_write_protected_public_crop,
        new_variety_overrides_protected_general_groups,
    )

    if can_write_protected_public_crop(user):
        return False
    candidate_payload = _preview_variety_draft_payload(
        crop=crop, checks=checks, target=target, parent_decision=parent_decision,
        public_variety=public_variety, user=user,
    )
    return bool(
        new_variety_overrides_protected_general_groups(checks.crop_species, candidate_payload),
    )


def _new_variety_identity_review_reason(
    *,
    crop: Crop,
    checks: PublishingCheckResult,
    target: VarietyPublicationParent | None,
    parent_decision: dict[str, Any] | None,
    general_entry: PublicCrop | None,
    user: User | None,
    variety: str,
    publish_as_general: bool,
    policy: ContributionPolicy,
) -> str | None:
    """Why the exact identity safeguards leave a new entry's identity to a moderator.

    The exact checks and the official-species requirement decide first. The
    advisory name hints (#2421) never block, but a new variety that resembles
    an existing entry or carries the crop type's name is ambiguous and is
    reviewed as a whole, whatever the contributor explains.
    """
    from farm.services.public_crop_contribution_policy import (
        REASON_IDENTITY_AMBIGUOUS,
        REASON_POSSIBLE_DUPLICATE,
    )
    from farm.services.public_crop_proposal_dedupe import pending_exact_identity_matches

    if checks.crop_species is None or checks.crop_species.status != CropSpecies.STATUS_PUBLISHED:
        return REASON_SPECIES_PENDING
    # Explicit choices on how the private Kultur joins the library entry are
    # left to a moderator unless a moderator trusts the contributor.
    if parent_decision is not None and policy.tier != TIER_TRUSTED:
        return REASON_IDENTITY_AMBIGUOUS
    parent_entry = target.entry if target is not None else None
    if (
        parent_entry is not None and general_entry is not None
        and parent_entry.pk != general_entry.pk
    ):
        return REASON_IDENTITY_AMBIGUOUS
    species_id = checks.crop_species.id
    if pending_exact_identity_matches(crop_species_id=species_id, variety=variety):
        return REASON_POSSIBLE_DUPLICATE
    if not publish_as_general and general_entry is None:
        if pending_exact_identity_matches(crop_species_id=species_id, variety=''):
            return REASON_POSSIBLE_DUPLICATE
    if not publish_as_general:
        if checks.name_suggestions:
            return REASON_POSSIBLE_DUPLICATE
        if checks.type_name_match is not None:
            return REASON_IDENTITY_AMBIGUOUS
    return None


def _route_new_crop_publication(
    *,
    crop: Crop,
    checks: PublishingCheckResult,
    target: VarietyPublicationParent | None,
    parent_decision: dict[str, Any] | None,
    public_variety: str | None,
    user: User | None,
    policy: ContributionPolicy,
    publish_as_general: bool,
    pending_parent_id: int | None,
    companion_note_language: str | None,
    sourced_groups: set[str],
    require_moderation: bool,
) -> ContributionRouting | None:
    """How a new entry is routed, or ``None`` for a library editor's own publication.

    A new general entry for an official species without a published general
    entry publishes directly under the same field-group rules as a new variety,
    and a variety published together with its new general entry is routed under
    that general entry instead of being reviewed as a whole (#2578).
    """
    from farm.services.public_crop_contribution_policy import (
        REASON_LEGACY_REVIEWED,
        route_new_general_entry,
        route_new_variety,
    )

    if require_moderation:
        return ContributionRouting.build(
            (), whole_review_reason=policy.review_reason or REASON_LEGACY_REVIEWED,
        )
    if policy.publishes_everything:
        return None
    general_entry = (
        find_general_public_crop(checks.crop_species) if checks.crop_species is not None else None
    )
    if pending_parent_id is not None:
        return ContributionRouting.build((), whole_review_reason=REASON_NEW_GENERAL_ENTRY)
    identity_reason = _new_variety_identity_review_reason(
        crop=crop, checks=checks, target=target, parent_decision=parent_decision,
        general_entry=general_entry, user=user,
        variety='' if publish_as_general else crop.variety_normalized,
        publish_as_general=publish_as_general, policy=policy,
    )
    if identity_reason is not None:
        return ContributionRouting.build((), whole_review_reason=identity_reason)
    if publish_as_general:
        payload = build_public_crop_payload(
            crop,
            public_variety='',
            crop_species=checks.crop_species,
            original_language_code=checks.original_language_code,
            include_recommendation=True,
            companion_note_language=companion_note_language,
        )
        return route_new_general_entry(policy, payload=payload, sourced_groups=sourced_groups)
    if general_entry is None:
        # The new general entry is published first in `_publish_new_entry_split`,
        # then this variety is routed against the published general entry.
        return ContributionRouting.build(())
    payload = _preview_variety_draft_payload(
        crop=crop, checks=checks, target=target, parent_decision=parent_decision,
        public_variety=public_variety, user=user,
    )
    return route_new_variety(
        policy, payload=payload, general_entry=general_entry, sourced_groups=sourced_groups,
    )


def _create_split_public_entry(
    *,
    crop: Crop,
    user: User | None,
    crop_species: CropSpecies,
    original_language_code: str,
    payload: Mapping[str, Any],
    routing: ContributionRouting,
    origin_api: bool,
    origin_declared_agent: bool,
    proposal_reason: str,
    cleaned_provenance: Mapping[str, Any],
    link_project_rows: Any | None = None,
) -> tuple[PublicCrop, Any, Any]:
    """Create one live entry with its live groups and queue its reviewed groups (#2419, #2578)."""
    from farm.services.live_contributions import (
        record_contribution_routing,
        record_live_new_publish,
    )
    from farm.services.public_crop_proposal_dedupe import submit_edit_proposal
    from farm.services.public_crop_proposals import _unset_value

    live_payload, review_data = routing.split(payload)
    entry_payload = {
        name: (_unset_value(name) if name in review_data else value)
        for name, value in payload.items()
    }
    public_crop = PublicCrop.objects.create(
        created_by=user,
        status=PublicCrop.STATUS_PUBLISHED,
        version=1,
        crop_species=crop_species,
        original_language_code=original_language_code,
        **crop_model_kwargs(entry_payload),
    )
    live_provenance = _provenance_for_fields(cleaned_provenance, live_payload)
    if live_provenance:
        initial_prov = _initial_field_provenance_for_new_entry(
            public_crop=public_crop, user=user, proposed_provenance=live_provenance,
        )
        if initial_prov:
            public_crop.field_provenance = initial_prov
            public_crop.save(update_fields=['field_provenance', 'updated_at'])
    applied_live_provenance = {
        group: meta for group, meta in live_provenance.items()
        if group in (public_crop.field_provenance or {})
    }
    sync_original_language_translation(public_crop)
    _record_public_crop_status_event(
        public_crop=public_crop, from_status='', to_status=PublicCrop.STATUS_PUBLISHED, user=user,
    )
    create_public_crop_revision(
        public_crop=public_crop, user=user, action=PublicCropRevision.ACTION_CREATED,
    )
    if link_project_rows is not None:
        link_project_rows(public_crop)
    live = record_live_new_publish(
        public_crop=public_crop,
        user=user,
        routing=routing,
        source_crop=crop,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        proposed_provenance=applied_live_provenance,
    )
    submission = None
    if review_data:
        label = format_crop_display_name(public_crop.name, public_crop.variety)
        reason = (proposal_reason or '').strip()
        submission = submit_edit_proposal(
            public_crop=public_crop,
            user=user,
            data=review_data,
            summary=(
                f'Update awaiting moderation: {label} — {reason}'
                if reason else f'Update awaiting moderation: {label}'
            ),
            origin_api=origin_api,
            origin_declared_agent=origin_declared_agent,
            source_project=crop.project,
            source_crop=crop,
            proposed_provenance=_provenance_for_fields(cleaned_provenance, review_data),
        )
        if submission.proposal is not None:
            record_contribution_routing(submission.proposal, routing, paired=live)
    return public_crop, live, submission


def _create_live_general_entry_split(
    *,
    crop: Crop,
    parent: Crop | None,
    checks: PublishingCheckResult,
    user: User | None,
    policy: ContributionPolicy,
    companion_note_language: str | None,
    origin_api: bool,
    origin_declared_agent: bool,
    proposal_reason: str,
    cleaned_provenance: Mapping[str, Any],
) -> tuple[PublicCrop, ContributionRouting, Any]:
    """Create the species-level general entry directly with split live/reviewed groups (#2578)."""
    from farm.services.public_crop_contribution_policy import route_new_general_entry

    parent = parent or find_variety_publication_parent(crop)
    if parent is not None:
        parent.refresh_from_db()
    source = parent or crop
    general_payload = build_public_crop_payload(
        source,
        public_variety='',
        source_crop=parent,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        include_recommendation=True,
        include_specific_properties=False,
        companion_note_language=companion_note_language,
    )
    general_routing = route_new_general_entry(
        policy,
        payload=general_payload,
        sourced_groups=set(cleaned_provenance),
    )
    general_entry, _live, general_submission = _create_split_public_entry(
        crop=source,
        user=user,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        payload=general_payload,
        routing=general_routing,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        proposal_reason=proposal_reason,
        cleaned_provenance=cleaned_provenance,
    )
    return general_entry, general_routing, general_submission


def _combine_variety_and_general_routing(
    variety_routing: ContributionRouting,
    general_routing: ContributionRouting | None,
) -> ContributionRouting:
    """Include pending groups from an implicitly created general entry in the response outcome."""
    if general_routing is None:
        return variety_routing
    existing_review = {
        route.group for route in variety_routing.routes if route.route == ROUTE_REVIEW
    }
    extra_review = [
        route for route in general_routing.routes
        if route.route == ROUTE_REVIEW and route.group not in existing_review
    ]
    if not extra_review:
        return variety_routing
    return ContributionRouting.build(
        (*variety_routing.routes, *extra_review),
        whole_review_reason=variety_routing.whole_review_reason,
        whole_live_reason=variety_routing.whole_live_reason,
    )


def _publish_new_entry_split(
    *,
    crop: Crop,
    user: User | None,
    checks: PublishingCheckResult,
    target: VarietyPublicationParent | None,
    parent_decision: dict[str, Any] | None,
    publish_as_general: bool,
    public_variety: str | None,
    companion_note_language: str | None,
    policy: ContributionPolicy,
    routing: ContributionRouting,
    before: dict[str, Any],
    origin_api: bool,
    origin_declared_agent: bool,
    proposal_reason: str,
    cleaned_provenance: Mapping[str, Any],
) -> tuple[PublicCrop, list[DuplicateCandidate], str]:
    """Publish a new general or variety entry live and queue its reviewed values (#2419, #2578).

    When a variety is published before a general entry exists for its official
    species, the general entry is created first under the same split rules and
    the variety is then routed as a new variety under that general entry.
    """
    from farm.services.public_crop_contribution_policy import route_new_variety

    with revision_actor(user):
        _prepare_variety_publication(crop, checks.crop_species, target, parent_decision, user)
    created_general_entry: PublicCrop | None = None
    general_routing: ContributionRouting | None = None
    general_submission: Any = None
    if not publish_as_general and find_general_public_crop(checks.crop_species) is None:
        created_general_entry, general_routing, general_submission = (
            _create_live_general_entry_split(
                crop=crop,
                parent=target.crop if target else None,
                checks=checks,
                user=user,
                policy=policy,
                companion_note_language=companion_note_language,
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                proposal_reason=proposal_reason,
                cleaned_provenance=cleaned_provenance,
            )
        )
    payload = build_public_crop_payload(
        crop,
        public_variety=public_variety,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        include_recommendation=True,
        companion_note_language=companion_note_language,
    )
    if created_general_entry is not None:
        routing = route_new_variety(
            policy,
            payload=payload,
            general_entry=created_general_entry,
            sourced_groups=set(cleaned_provenance),
        )
    public_crop, live, submission = _create_split_public_entry(
        crop=crop,
        user=user,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        payload=payload,
        routing=routing,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        proposal_reason=proposal_reason,
        cleaned_provenance=cleaned_provenance,
        link_project_rows=lambda entry: _link_owned_entry_to_project_rows(
            crop=crop,
            entry=entry,
            publish_as_general=publish_as_general,
            user=user,
            before=before,
            created_general_entry=created_general_entry,
        ),
    )
    effective_submission = submission if submission is not None else general_submission
    outcome_routing = _combine_variety_and_general_routing(routing, general_routing)
    public_crop._contribution_outcome = ContributionOutcome(  # type: ignore[attr-defined]
        routing=outcome_routing, live_contribution=live,
    )
    if effective_submission is not None:
        public_crop._pending_proposal_result = effective_submission  # type: ignore[attr-defined]
    return public_crop, checks.duplicates, 'created'


def owned_entry_edit_data(
    crop: Crop,
    public_crop: PublicCrop,
    *,
    publish_as_general: bool,
    companion_note_language: str | None,
) -> dict[str, Any]:
    """The values a renewed publish of ``crop`` proposes for its own entry ``public_crop``."""
    from farm.crops.serializers.public import PUBLIC_CROP_PROPOSABLE_FIELDS

    payload = build_public_crop_payload(
        crop, public_variety=None if publish_as_general else crop.variety,
        companion_note_language=companion_note_language,
        retained_public_crop=public_crop,
    )
    return {
        field: value for field, value in payload.items()
        if field in PUBLIC_CROP_PROPOSABLE_FIELDS
        and not (is_species_level_entry(public_crop) and field in VARIETY_ONLY_COPY_FIELDS)
    }


def _publish_owned_entry_split(
    *,
    crop: Crop,
    user: User | None,
    update_target: PublicCrop,
    publish_as_general: bool,
    companion_note_language: str | None,
    duplicates: list[DuplicateCandidate],
    policy: ContributionPolicy,
    proposed_provenance: Mapping[str, Any] | None,
    origin_api: bool,
    origin_declared_agent: bool,
) -> tuple[PublicCrop, list[DuplicateCandidate], str]:
    """Renewed publish of an own entry: live groups now, the rest for the view to queue (#2419)."""
    from farm.services.public_crop_contribution_policy import route_entry_edit
    from farm.services.public_crop_provenance import (
        find_published_species_entry,
        validate_contributor_proposed_provenance,
    )

    cleaned_provenance = validate_contributor_proposed_provenance(proposed_provenance, crop)
    locked = PublicCrop.objects.select_for_update().get(pk=update_target.pk)
    species_entry = find_published_species_entry(locked, lock=True)
    data = owned_entry_edit_data(
        crop, locked, publish_as_general=publish_as_general,
        companion_note_language=companion_note_language,
    )
    target_notes_lang = (
        normalize_language_code(crop.notes_language_code)
        or normalize_language_code(locked.original_language_code)
    ) if 'notes' in data else ''
    previous_snapshot = build_public_crop_snapshot(locked)
    if target_notes_lang:
        previous_snapshot['notes'] = public_crop_note_in_language(locked, target_notes_lang)[0]
    prepared = prepare_public_crop_edit_values(locked, data)
    changes = {
        field: value for field, value in prepared.items()
        if not _same_public_field_value(field, previous_snapshot.get(field), _json_safe(value))
    }
    routing = route_entry_edit(
        policy, public_crop=locked, species_entry=species_entry, changes=changes,
        sourced_groups=set(cleaned_provenance),
    )
    live_data, review_data = routing.split(data)
    outcome = ContributionOutcome(routing=routing)
    updated = locked
    if live_data:
        with revision_actor(user):
            before = _serialize_instance(crop)
        updated, outcome.live_contribution = _publish_live_edit(
            crop=crop, locked=locked, user=user, data=live_data, routing=routing, policy=policy,
            allow_variety_rename=False,
            proposed_provenance=_provenance_for_fields(cleaned_provenance, live_data),
            origin_api=origin_api, origin_declared_agent=origin_declared_agent,
            notes_language_code=target_notes_lang if 'notes' in live_data else None,
        )
        # The crop that published the live part now owns the entry, as on the
        # editor path; a queued-only publish leaves the ownership unchanged.
        updated.source_project_crop = crop
        updated.source_project = crop.project
        PublicCrop.objects.filter(pk=updated.pk).update(
            source_project_crop=crop, source_project=crop.project,
        )
        _link_owned_entry_to_project_rows(
            crop=crop, entry=updated, publish_as_general=publish_as_general,
            user=user, before=before,
        )
    updated._contribution_outcome = outcome  # type: ignore[attr-defined]
    remaining = [item for item in duplicates if item.id != update_target.id]
    if review_data or not live_data:
        # The view queues exactly these fields; nothing to share is a no-op there.
        updated._review_fields = set(review_data)  # type: ignore[attr-defined]
        if 'notes' in review_data and target_notes_lang:
            updated._review_notes_language_code = target_notes_lang  # type: ignore[attr-defined]
        return updated, remaining, 'pending_moderation_edit'
    return updated, remaining, 'updated'


def _publish_existing_crop(
    crop: Crop, user: User | None, checks: PublishingCheckResult,
    update_target: PublicCrop, publish_as_general: bool, require_moderation: bool,
    companion_note_language: str | None,
    *,
    proposed_provenance: Mapping[str, Any] | None = None,
    policy: ContributionPolicy | None = None,
    origin_api: bool = False,
    origin_declared_agent: bool = False,
) -> tuple[PublicCrop, list[DuplicateCandidate], str]:
    public_variety = _resolve_public_variety(publish_as_general)
    duplicates = checks.duplicates
    policy = policy or ContributionPolicy.legacy(require_moderation=require_moderation, user=user)
    whole_reason = policy.review_reason if require_moderation else None
    # A trusted contributor may bring back an entry they withdrew themselves;
    # an entry a moderator removed, or anyone else's, stays reviewed (#2419).
    republishes_live = (
        not require_moderation
        and policy.tier == TIER_TRUSTED
        and update_target.status == PublicCrop.STATUS_WITHDRAWN
    )
    if not require_moderation and not policy.publishes_everything and not republishes_live:
        if update_target.status != PublicCrop.STATUS_PUBLISHED:
            require_moderation = True
            whole_reason = REASON_ENTRY_NOT_PUBLISHED
        else:
            return _publish_owned_entry_split(
                crop=crop, user=user, update_target=update_target,
                publish_as_general=publish_as_general,
                companion_note_language=companion_note_language,
                duplicates=duplicates, policy=policy,
                proposed_provenance=proposed_provenance,
                origin_api=origin_api, origin_declared_agent=origin_declared_agent,
            )
    if not require_moderation and _existing_publish_requires_protection_review(
        crop=crop,
        user=user,
        checks=checks,
        update_target=update_target,
        publish_as_general=publish_as_general,
        companion_note_language=companion_note_language,
    ):
        require_moderation = True
        whole_reason = REASON_PROTECTED
    if require_moderation:
        update_target._contribution_outcome = ContributionOutcome(  # type: ignore[attr-defined]
            routing=ContributionRouting.build((), whole_review_reason=whole_reason),
        )
        # Must come before any mutation below: an untrusted contributor who
        # already owns a published entry (or a trusted contributor whose edit
        # touches a protected field group) must go through moderation review.
        return (
            update_target,
            [item for item in duplicates if item.id != update_target.id],
            'pending_moderation_edit',
        )
    previous_status = update_target.status
    with revision_actor(user):
        before = _serialize_instance(crop)
        keeps_library_species = (
            library_species_differs(crop, update_target)
            and checks.crop_species is not None
            and checks.crop_species.pk == update_target.crop_species_id
        )
        if not keeps_library_species:
            _link_crop_to_crop_species(crop=crop, crop_species=checks.crop_species)
    updated_public_crop = _update_public_crop_from_project_crop(
        public_crop=update_target,
        crop=crop,
        public_variety=public_variety,
        crop_species=checks.crop_species,
        original_language_code=checks.original_language_code,
        companion_note_language=companion_note_language,
        user=user,
        proposed_provenance=proposed_provenance,
    )
    was_published = previous_status == PublicCrop.STATUS_PUBLISHED
    if not was_published:
        updated_public_crop.status_changed_by = user
        updated_public_crop.save(update_fields=['status_changed_by', 'updated_at'])
    if not was_published and updated_public_crop.status == PublicCrop.STATUS_PUBLISHED:
        _record_public_crop_status_event(
            public_crop=updated_public_crop,
            from_status=previous_status,
            to_status=PublicCrop.STATUS_PUBLISHED,
            user=user,
        )
    sync_original_language_translation(updated_public_crop)
    _link_owned_entry_to_project_rows(
        crop=crop,
        entry=updated_public_crop,
        publish_as_general=publish_as_general,
        user=user,
        before=before,
    )
    if republishes_live:
        _record_trusted_new_entries(
            public_crop=updated_public_crop, created_general_entry=None, user=user, crop=crop,
            routing=ContributionRouting.build((), whole_live_reason=REASON_TRUSTED_CONTRIBUTOR),
            origin_api=origin_api, origin_declared_agent=origin_declared_agent,
            cleaned_provenance=_filter_provenance_to_groups(
                proposed_provenance, checks.contributed_provenance_groups,
            ),
        )
    non_target_duplicates = [item for item in duplicates if item.id != update_target.id]
    return updated_public_crop, non_target_duplicates, 'updated'


@transaction.atomic
def approve_new_publish_proposal(
    *,
    public_crop: PublicCrop,
    source_crop: Crop | None,
    publish_as_general: bool,
    user: User | None,
    parent_decision: dict[str, Any] | None = None,
    expected_source_version: str | None = None,
    provenance_updates: Mapping[str, Any] | None = None,
    proposed_provenance: Mapping[str, Any] | None = None,
    proposal_author: User | None = None,
    review_against_current: bool = False,
    undo_collector: dict[str, Any] | None = None,
) -> PublicCrop:
    """Publish a draft PublicCrop created for a `KIND_NEW_PUBLISH` proposal.

    Mirrors the tail of `publish_crop_to_public_library`'s create branch
    (status transition, revision, project-crop link) for the
    moderation-approval path, since the draft was created without any of
    that — including the species-level entry a variety hangs off, which the
    publish path deliberately skips while the contribution is only queued.
    """
    before_project_crops: dict[int, dict[str, Any]] | None = None
    if source_crop is not None:
        lock_crop_project(source_crop.project_id)
        source_crop.refresh_from_db()
        if undo_collector is not None:
            before_project_crops = {
                row['id']: _json_safe(row)
                for row in Crop.all_objects.filter(project_id=source_crop.project_id).values()
            }
    if parent_decision is not None and _variety_source_crop_changed(
        source_crop=source_crop,
        public_crop=public_crop,
        expected_source_version=expected_source_version,
    ):
        raise VarietyPublicationParentConflict(
            'variety_parent_changed', 'The project variety changed before it was reviewed.',
        )
    # A draft a crop species change moved is approved like an update of an own
    # entry: its source crop's parent link describes the old species, so it
    # neither blocks nor decides anything, and the project crop is not moved.
    moved_by_library = source_crop is not None and library_moved_entry_from(
        public_crop, source_crop.crop_species_id,
    )
    parent = _lock_draft_approval_parent(
        public_crop, source_crop, moved_by_library=moved_by_library,
        publish_as_general=publish_as_general,
    )
    if public_crop.crop_species_id and _publication_identity_is_taken(public_crop):
        raise VarietyPublicationParentConflict(
            'duplicate_public_crop', 'Another published library entry already has this identity.',
        )
    created_general_entry: PublicCrop | None = None
    before = _serialize_instance(source_crop) if source_crop is not None else {}
    if (
        not publish_as_general and not moved_by_library
        and source_crop is not None and public_crop.crop_species is not None
    ):
        if parent_decision is not None:
            target, parent_decision = _confirmed_variety_parent(
                _variety_publication_parent(parent, public_crop.crop_species),
                parent_decision, public_crop.crop_species, review_against_current,
            )
            with revision_actor(public_crop.created_by):
                _prepare_variety_publication(
                    source_crop, public_crop.crop_species, target, parent_decision,
                    public_crop.created_by,
                )
        created_general_entry = ensure_general_public_crop(
            crop_species=public_crop.crop_species,
            crop=source_crop,
            original_language_code=public_crop.original_language_code,
            user=public_crop.created_by or user,
            parent=parent,
            proposed_provenance=proposed_provenance or None,
        )
    _sync_single_public_crop_name_if_stale(public_crop, record_revision=False)
    initial_prov = _initial_field_provenance_for_new_entry(
        public_crop=public_crop,
        user=user,
        provenance_updates=provenance_updates,
        proposed_provenance=proposed_provenance,
        proposal_author=proposal_author or public_crop.created_by,
    )
    if initial_prov:
        public_crop.field_provenance = initial_prov
        public_crop.save(update_fields=['field_provenance', 'updated_at'])
    _set_public_crop_status(public_crop=public_crop, status=PublicCrop.STATUS_PUBLISHED, user=user)
    sync_original_language_translation(public_crop)
    created_revision = _record_draft_publication_revision(public_crop, user)
    if source_crop is not None and public_crop.crop_species is not None:
        from farm.history.project_restore import ensure_project_checkpoint

        ensure_project_checkpoint(source_crop.project)
        _link_owned_entry_to_project_rows(
            crop=source_crop,
            entry=public_crop,
            publish_as_general=publish_as_general,
            user=public_crop.created_by,
            before=before,
            actor_label=get_public_user_label(user) or _LIBRARY_MODERATION_LABEL,
            created_general_entry=created_general_entry,
        )
    if undo_collector is not None:
        _collect_new_publish_undo_state(
            undo_collector=undo_collector,
            created_revision=created_revision,
            created_general_entry=created_general_entry,
            source_crop=source_crop,
            before_project_crops=before_project_crops,
        )
    return public_crop


def _collect_new_publish_undo_state(
    *,
    undo_collector: dict[str, Any],
    created_revision: PublicCropRevision,
    created_general_entry: PublicCrop | None,
    source_crop: Crop | None,
    before_project_crops: dict[int, dict[str, Any]] | None,
) -> None:
    undo_collector['created_revision_id'] = created_revision.pk
    if created_general_entry is not None:
        created_general_entry.refresh_from_db()
        undo_collector['general_entry'] = {
            'id': created_general_entry.pk,
            'crop_species_id': created_general_entry.crop_species_id,
            'after_updated_at': created_general_entry.updated_at.isoformat(),
            'after_translations': created_general_entry.descriptions_by_language(),
        }
    else:
        undo_collector['general_entry'] = None
    mutated_crops: list[dict[str, Any]] = []
    if source_crop is not None and before_project_crops is not None:
        after_project_crops = {
            row['id']: _json_safe(row)
            for row in Crop.all_objects.filter(project_id=source_crop.project_id).values()
        }
        for crop_id, before_row in sorted(before_project_crops.items()):
            after_row = after_project_crops.get(crop_id)
            if after_row is None:
                continue
            changed_fields = sorted(
                key for key in set(before_row) | set(after_row)
                if key != 'updated_at' and before_row.get(key) != after_row.get(key)
            )
            if not changed_fields:
                continue
            mutated_crops.append({
                'id': crop_id,
                'project_id': source_crop.project_id,
                'changed_fields': changed_fields,
                'before': {key: before_row.get(key) for key in changed_fields},
                'after': {key: after_row.get(key) for key in changed_fields},
                'after_updated_at': after_row.get('updated_at'),
            })
    undo_collector['project_crops'] = mutated_crops


def _lock_draft_approval_parent(
    public_crop: PublicCrop, source_crop: Crop | None, *,
    moved_by_library: bool, publish_as_general: bool,
) -> Crop | None:
    """Lock what a draft's approval publishes against; the parent Kultur when it applies."""
    parent = None
    if source_crop is not None and not moved_by_library:
        parent = _lock_variety_publication_parent(source_crop, public_crop.crop_species_id)
    elif public_crop.crop_species_id:
        CropSpecies.objects.select_for_update().filter(pk=public_crop.crop_species_id).first()
    if moved_by_library and not publish_as_general:
        _require_general_entry_for_moved_draft(public_crop)
    return parent


def _require_general_entry_for_moved_draft(public_crop: PublicCrop) -> None:
    """A moved variety draft is not published while its species lacks a general entry.

    The crop species change required one when it moved the draft; if it is
    gone since, the old parent Kultur's values must not create one (they
    describe the old species), so the moderator reviews the contribution again.
    """
    if is_species_level_entry(public_crop) or public_crop.crop_species is None:
        return
    if find_general_public_crop(public_crop.crop_species) is None:
        raise VarietyPublicationParentConflict(
            PUBLISH_BLOCKER_PARENT_ENTRY_UNAVAILABLE,
            'The crop species of this variety has no published general entry.',
        )


def _record_draft_publication_revision(
    public_crop: PublicCrop, user: User | None,
) -> PublicCropRevision:
    """The ``created`` revision of an approved draft, on a version of its own.

    A draft a crop species change moved already has revisions (#2762), so the
    publication must not reuse their version.
    """
    if public_crop.revisions.filter(version=public_crop.version).exists():
        public_crop.version += 1
        public_crop.save(update_fields=['version', 'updated_at'])
    return create_public_crop_revision(
        public_crop=public_crop,
        user=user,
        action=PublicCropRevision.ACTION_CREATED,
    )


def _publication_identity_is_taken(public_crop: PublicCrop) -> bool:
    if is_species_level_entry(public_crop):
        return find_general_public_crop(public_crop.crop_species) is not None
    return find_variety_identity_conflict(
        public_crop, names=[public_crop.variety], crop_species_id=public_crop.crop_species_id,
    ) is not None


def reject_new_publish_proposal(*, public_crop: PublicCrop, user: User | None) -> PublicCrop:
    """Non-destructively discard a rejected draft `KIND_NEW_PUBLISH` entry.

    The draft was never visible (STATUS_DRAFT is filtered out of every
    listing), so this only needs to leave it in a terminal, non-published
    state — matching the library's existing non-destructive-removal
    convention instead of hard-deleting the row, which would cascade-delete
    the PublicCropChangeProposal audit record pointing at it.
    """
    return _set_public_crop_status(
        public_crop=public_crop,
        status=PublicCrop.STATUS_REMOVED,
        user=user,
        reason=PublicCrop.REMOVAL_REASON_PROPOSAL_REJECTED,
    )


def restore_rejected_new_publish_draft(*, public_crop: PublicCrop, user: User | None) -> PublicCrop:
    """Restore a rejected `KIND_NEW_PUBLISH` draft from `removed` back to `draft` (#2380)."""
    return _set_public_crop_status(
        public_crop=public_crop,
        status=PublicCrop.STATUS_DRAFT,
        user=user,
    )


def restore_public_crop_for_undone_species_rejection(
    *,
    public_crop: PublicCrop,
    user: User | None,
    previous_published_at: datetime | None = None,
) -> PublicCrop:
    """Restore a published entry removed by a species rejection that was just undone (#3400)."""
    restored = _set_public_crop_status(
        public_crop=public_crop,
        status=PublicCrop.STATUS_PUBLISHED,
        user=user,
    )
    if previous_published_at is not None and restored.published_at != previous_published_at:
        restored.published_at = previous_published_at
        restored.save(update_fields=['published_at'])
    return restored


def withdraw_new_publish_proposal(*, public_crop: PublicCrop, user: User | None) -> PublicCrop:
    """Non-destructively retire a still-draft `KIND_NEW_PUBLISH` entry withdrawn by its author.

    Uses STATUS_REMOVED (not STATUS_WITHDRAWN) because the entry was never
    published, so it must not match ``find_owned_public_crop_for_update`` or
    offer a republish-withdrawn-entry flow while keeping the proposal audit row
    and draft values intact for contribution history (#2502).
    """
    return _set_public_crop_status(
        public_crop=public_crop,
        status=PublicCrop.STATUS_REMOVED,
        user=user,
        reason=PublicCrop.REMOVAL_REASON_PROPOSAL_WITHDRAWN,
    )


def notify_moderators_of_change_proposal(
    proposal: PublicCropChangeProposal,
    *,
    updated: bool = False,
) -> None:
    """Tell every public library moderator that contributions are waiting for review.

    One updated summary per moderator instead of one notification per
    contribution (#2419); a new or updated proposal moves it to the top.
    While contributor trust is inactive, one notification per proposal as before.
    """
    from farm.services.live_contributions import refresh_moderation_summary

    if not contributor_trust_enabled():
        _notify_moderators_per_proposal(proposal, updated=updated)
        return
    refresh_moderation_summary(bump=True, exclude_user_id=proposal.proposed_by_id)


def _notify_moderators_per_proposal(
    proposal: PublicCropChangeProposal, *, updated: bool,
) -> None:
    """One notification per pending proposal and moderator, updated in place (#2416)."""
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update
    from notifications.services import create_notification

    revision = proposal.revision or 1
    context = {
        'name': proposal.public_crop.name,
        'kind': proposal.kind,
        'revision': revision,
        **({'updated': True} if updated or revision > 1 else {}),
    }
    message = (
        f'An updated change proposal (rev. {revision}) for "{proposal.public_crop.name}" '
        f'is waiting for review.'
        if updated or revision > 1
        else f'A change proposal for "{proposal.public_crop.name}" is waiting for review.'
    )
    existing_by_recipient = {
        row.recipient_id: row
        for row in Notification.objects.filter(
            notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED,
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            target_id=proposal.id,
        )
    }
    now = timezone.now()
    for recipient in public_library_moderator_users().exclude(pk=proposal.proposed_by_id):
        existing = existing_by_recipient.get(recipient.pk)
        if existing is not None:
            existing.message = message
            existing.context = context
            existing.is_read = False
            existing.created_at = now
            existing.save(update_fields=['message', 'context', 'is_read', 'created_at'])
            schedule_notification_update(recipient.pk, existing.pk)
            continue
        create_notification(
            recipient=recipient,
            notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED,
            message=message,
            context=context,
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            target_id=proposal.id,
        )


def dismiss_change_proposal_notifications(proposal: PublicCropChangeProposal) -> None:
    """Mark pending-submission notifications for a resolved/withdrawn/merged proposal as read."""
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update

    unread_qs = Notification.objects.filter(
        notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED,
        target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
        target_id=proposal.id,
        is_read=False,
    )
    from farm.services.contribution_messages import CLOSED_STATUSES, resolve_reply_notifications
    from farm.services.live_contributions import refresh_moderation_summary

    refresh_moderation_summary(bump=False)
    if proposal.status in CLOSED_STATUSES:
        # A withdrawn or merged contribution leaves "New replies" (#2753).
        resolve_reply_notifications(proposal.id)
    recipient_ids = list(unread_qs.values_list('recipient_id', flat=True).distinct())
    if not recipient_ids:
        return
    unread_qs.update(is_read=True)
    for recipient_id in recipient_ids:
        schedule_notification_update(recipient_id, None)


def _recipient_language(user: User) -> str:
    """The recipient's chosen UI language, or '' when it follows the browser."""
    return explicit_ui_language(user)


def notify_change_proposal_reviewed(
    proposal: PublicCropChangeProposal,
    *,
    visible_at: Any = None,
) -> Any:
    """Tell the proposer how their proposal was decided, with the moderator's notes."""
    from farm.services.contributions import decision_group_outcomes
    from notifications.models import Notification
    from notifications.services import create_notification

    if proposal.proposed_by_id is None:
        return None
    public_crop = proposal.public_crop
    # The crop named in the contributor's own language; the variety name is
    # never translated.
    species_name = public_crop.display_name(_recipient_language(proposal.proposed_by))[0]
    label = format_crop_display_name(species_name, public_crop.variety) or public_crop.name
    context = {
        'name': label,
        'status': proposal.status,
        'kind': proposal.kind,
        'proposal': str(proposal.pk),
    }
    message = f'Your contribution to "{label}" was {proposal.status.replace("_", " ")}.'
    if proposal.review_note:
        # Verbatim, in the language the moderator wrote it in (#2422).
        context['review_note'] = proposal.review_note
        message = f'{message} Moderator note: {proposal.review_note}'
    if proposal.group_decisions:
        # Which proposed values were taken over and which were not (#2415).
        context['groups'] = decision_group_outcomes(proposal)
    # A rejected draft or an entry no longer in the library cannot be opened;
    # the notification itself then carries the whole decision.
    linked = public_crop.status == PublicCrop.STATUS_PUBLISHED
    return create_notification(
        recipient=proposal.proposed_by,
        notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
        message=message,
        context=context,
        target_type=Notification.TARGET_PUBLIC_CROP if linked else '',
        target_id=proposal.public_crop_id if linked else None,
        visible_at=visible_at,
    )


def notify_change_proposal_closed(proposal: PublicCropChangeProposal) -> Any:
    """Tell another user their pending proposal closed when the entry was withdrawn (#2598)."""
    from notifications.models import Notification
    from notifications.services import create_notification

    if proposal.proposed_by_id is None:
        return None
    public_crop = proposal.public_crop
    species_name = public_crop.display_name(_recipient_language(proposal.proposed_by))[0]
    label = format_crop_display_name(species_name, public_crop.variety) or public_crop.name
    return create_notification(
        recipient=proposal.proposed_by,
        notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_CLOSED,
        message=(
            f'Your proposal for “{label}” was closed because the entry '
            f'was withdrawn from the crop library.'
        ),
        context={
            'name': label,
            'kind': proposal.kind,
            'proposal': str(proposal.pk),
        },
        target_type=Notification.TARGET_CONTRIBUTION,
        target_id=proposal.pk,
    )


def _dismiss_closed_proposal_notifications(
    proposals: Sequence[PublicCropChangeProposal],
) -> None:
    """Mark stale moderator submission and reply notifications read for closed proposals (#2598)."""
    if not proposals:
        return
    from farm.services.contribution_messages import CLOSED_STATUSES, resolve_reply_notifications
    from farm.services.live_contributions import refresh_moderation_summary
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update

    proposal_ids = [proposal.pk for proposal in proposals]
    unread_qs = Notification.objects.filter(
        notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED,
        target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
        target_id__in=proposal_ids,
        is_read=False,
    )
    refresh_moderation_summary(bump=False)
    for proposal in proposals:
        if proposal.status in CLOSED_STATUSES:
            resolve_reply_notifications(proposal.pk)
    recipient_ids = list(unread_qs.values_list('recipient_id', flat=True).distinct())
    if not recipient_ids:
        return
    unread_qs.update(is_read=True)
    for recipient_id in recipient_ids:
        schedule_notification_update(recipient_id, None)


@transaction.atomic
def _withdraw_public_crop_locked(
    *,
    public_crop: PublicCrop,
    user: User | None,
) -> tuple[PublicCrop, list[PublicCropChangeProposal]]:
    """Withdraw the contributor's entry and close all pending proposals in one transaction (#2598).

    Locks ``PublicCrop`` before its ``PublicCropChangeProposal`` rows (in PK order),
    matching proposal decision/merge locking so a concurrent withdrawal and moderator
    decision serialize cleanly without deadlocking.
    """
    locked = (
        PublicCrop.objects
        .select_for_update(of=('self',))
        .select_related('crop_species')
        .get(pk=public_crop.pk)
    )
    if locked.status != PublicCrop.STATUS_PUBLISHED:
        raise PublicCropStatusTransitionError(
            'Only published public crops can be removed from the library.',
        )
    _set_public_crop_status(
        public_crop=locked,
        status=PublicCrop.STATUS_WITHDRAWN,
        user=user,
    )
    pending_proposals = list(
        PublicCropChangeProposal.objects
        .select_for_update(of=('self',))
        .select_related('proposed_by')
        .filter(public_crop=locked, status=PublicCropChangeProposal.STATUS_PENDING)
        .order_by('pk')
    )
    now = timezone.now()
    user_pk = getattr(user, 'pk', None)
    proposal_by_other_user: dict[int, PublicCropChangeProposal] = {}
    for proposal in pending_proposals:
        proposal.active_dedupe_key = None
        proposal.rejection_undo_token = None
        proposal.rejection_undo_expires_at = None
        proposal.rejection_notification_id = None
        proposal.approval_undo_token = None
        proposal.approval_undo_expires_at = None
        proposal.approval_notification_id = None
        proposal.approval_undo_snapshot = {}
        if user_pk is not None and proposal.proposed_by_id == user_pk:
            proposal.status = PublicCropChangeProposal.STATUS_WITHDRAWN
            proposal.withdrawn_at = now
            proposal.save(update_fields=[
                'status',
                'active_dedupe_key',
                'withdrawn_at',
                'rejection_undo_token',
                'rejection_undo_expires_at',
                'rejection_notification_id',
                'approval_undo_token',
                'approval_undo_expires_at',
                'approval_notification_id',
                'approval_undo_snapshot',
                'updated_at',
            ])
        else:
            proposal.status = PublicCropChangeProposal.STATUS_CLOSED
            proposal.save(update_fields=[
                'status',
                'active_dedupe_key',
                'rejection_undo_token',
                'rejection_undo_expires_at',
                'rejection_notification_id',
                'approval_undo_token',
                'approval_undo_expires_at',
                'approval_notification_id',
                'approval_undo_snapshot',
                'updated_at',
            ])
            if proposal.proposed_by_id is not None:
                proposal.public_crop = locked
                # Keep one notification per affected user (newest proposal as link target).
                proposal_by_other_user[proposal.proposed_by_id] = proposal

    for proposal in proposal_by_other_user.values():
        notify_change_proposal_closed(proposal)

    return locked, pending_proposals


def is_public_crop_contributor(*, public_crop: PublicCrop, user: User | None) -> bool:
    """Whether `user` is the contributor who published this public crop."""
    return bool(user and user.is_authenticated and public_crop.created_by_id == user.id)


def unavailable_entry_details(
    *,
    public_crop: PublicCrop,
    is_moderator: bool,
    is_contributor: bool,
    language_code: str,
    region: str,
) -> dict[str, str | None]:
    """What the caller may learn about an unpublished entry, so a notice can name it.

    Moderators see the name and why the entry was removed; the contributor sees
    the name of an entry they withdrew. Everyone else gets nulls.
    """
    may_see_name = is_moderator or (
        is_contributor and public_crop.status == PublicCrop.STATUS_WITHDRAWN
    )
    return {
        'display_name': (
            public_crop.display_name(language_code, region)[0] if may_see_name else None
        ),
        'variety': public_crop.variety if may_see_name else None,
        'removal_reason': (public_crop.removal_reason or None) if is_moderator else None,
    }


def remove_public_crop(
    *,
    public_crop: PublicCrop,
    user: User | None,
    reason: str = '',
    force_moderator_reason: bool = False,
) -> PublicCrop:
    """Remove a public crop from the public library.

    This is the single entry point for both removal paths, so the UI only has
    to offer one "remove from library" action:

    - the contributor withdraws their own entry (`withdrawn`), which stays
      reversible: publishing the project crop again republishes it. All pending
      proposals for the entry leave the moderation queue in the same transaction
      (own proposals become `withdrawn`, other users' proposals become `closed`
      with one notification per user; #2598);
    - a moderator removes somebody else's entry (`removed`) and must supply a
      structured moderation reason.

    ``force_moderator_reason`` skips the contributor auto-detection and always
    takes the moderator/``removed`` path. Needed for system-driven cascades
    (e.g. withdrawing every entry under a just-rejected species) that must
    record the real reason even when the acting moderator happens to also be
    the entry's own contributor — otherwise the contributor branch would
    silently downgrade it to a self-reversible `withdrawn` with no reason.
    """
    if not force_moderator_reason and is_public_crop_contributor(public_crop=public_crop, user=user):
        from farm.services.change_packages import settle_packages

        locked, closed_proposals = _withdraw_public_crop_locked(
            public_crop=public_crop,
            user=user,
        )
        _dismiss_closed_proposal_notifications(closed_proposals)
        # Prepared changes closed with the entry may leave their package done (#2931).
        settle_packages([proposal.package_id for proposal in closed_proposals], user)
        return locked

    if not _is_public_library_moderator(user):
        raise PublicCropPermissionError(
            'Only the contributor or a moderator may remove this public crop.',
        )
    if reason not in {item[0] for item in PublicCrop.REMOVAL_REASON_CHOICES}:
        raise PublicCropStatusTransitionError('A valid removal reason is required.', code='removal_reason_required')
    if public_crop.status == PublicCrop.STATUS_REMOVED:
        return public_crop
    return _set_public_crop_status(
        public_crop=public_crop,
        status=PublicCrop.STATUS_REMOVED,
        user=user,
        reason=reason,
    )


@transaction.atomic
def reinstate_removed_public_crop(*, public_crop: PublicCrop, user: User | None) -> PublicCrop:
    """Moderator-only undo for `remove_public_crop`'s moderator path.

    Unlike a contributor's own withdrawal (self-service, reversible by simply
    publishing again), a moderator-removed entry has no self-service way
    back — `find_owned_public_crop_for_update` deliberately excludes
    `removed` so a moderation decision can't be bypassed by republishing.
    This is the moderator-side counterpart: no time limit, moderator-only.
    """
    if not _is_public_library_moderator(user):
        raise PublicCropPermissionError('Only a moderator may restore a removed public crop.')
    locked = (
        PublicCrop.objects
        .select_for_update(of=('self',))
        .select_related('crop_species')
        .get(pk=public_crop.pk)
    )
    if locked.status not in {PublicCrop.STATUS_REMOVED, PublicCrop.STATUS_WITHDRAWN}:
        raise PublicCropStatusTransitionError(
            'Only a removed or withdrawn public crop can be restored.',
        )
    if (
        locked.crop_species is not None
        and locked.crop_species.status == CropSpecies.STATUS_REJECTED
    ):
        # Published again under a rejected species, `visible_public_crop_species_query`
        # would still hide the entry from the library while removing it from the
        # removed-entries list. It stays removed until the species is proposed
        # again or approved (#3399).
        raise PublicCropStatusTransitionError(
            'This entry belongs to a rejected crop species and cannot be published on it again.',
            code='crop_species_rejected',
        )
    if is_retired_species(locked.crop_species_id):
        # Published again on a retired species, the entry would be importable
        # into any project. Only a published entry can be relinked, so it stays
        # removed until the change is reverted.
        raise PublicCropStatusTransitionError(
            'This entry belongs to a crop species that was merged into or replaced by '
            'another one and cannot be published on it again.',
            code='crop_species_retired',
        )
    _sync_single_public_crop_name_if_stale(locked, user=user, record_revision=True)
    return _set_public_crop_status(
        public_crop=locked,
        status=PublicCrop.STATUS_PUBLISHED,
        user=user,
    )


def hard_delete_public_crop(*, public_crop: PublicCrop, user: User | None) -> None:
    if not _is_public_library_moderator(user):
        raise PublicCropPermissionError('Only administrators may permanently delete public crops.')
    if public_crop.imported_crops.exists():
        raise PublicCropStatusTransitionError(
            'This public crop has already been imported into projects and must remain auditable.',
            code='public_crop_has_imports',
        )
    if public_crop.source_project_crop_id or public_crop.source_project_id:
        raise PublicCropStatusTransitionError(
            'This public crop still has project provenance and should be removed instead of deleted.',
            code='public_crop_has_provenance',
        )
    public_crop.delete()


class PublicCropImportConfirmationRequiredError(Exception):
    """Raised when re-importing would silently overwrite local changes.

    The caller already has a crop in this project imported from this same
    public crop, and that crop has been edited since import
    (``is_modified_from_source``) — resolving this automatically either way
    would be a guess, so the API surfaces it as a 409 for the frontend to ask
    the user instead.
    """

    def __init__(self, *, existing_crop: Crop) -> None:
        super().__init__('This public crop was already imported and has local changes.')
        self.existing_crop = existing_crop
        self.code = 'import_requires_confirmation'


class PublicCropImportTargetError(Exception):
    """Raised when ``target_crop_id`` cannot be targeted by an import/update."""

    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class PublicCropMultipleLinkedCropsError(Exception):
    """Raised when a targetless update/re-import matches more than one linked crop."""

    def __init__(self, *, linked_crop_ids: Sequence[int]) -> None:
        self.code = 'multiple_linked_crops'
        self.linked_crop_ids = list(linked_crop_ids)
        self.message = (
            'Several crops in this project are linked to this library entry. '
            'Specify target_crop_id.'
        )
        super().__init__(self.message)


def _unique_project_crop_name(*, name: str, variety: str, project: Project) -> str:
    """Append " (2)", " (3)", ... to `name` until name+variety no longer collides
    with an existing crop in this project."""
    from farm.utils import normalize_text

    variety_normalized = normalize_text(variety)
    candidate_name = name
    suffix = 2
    while Crop.objects.filter(
        project=project,
        name_normalized=normalize_text(candidate_name) or '',
        variety_normalized=variety_normalized,
    ).exists():
        candidate_name = f'{name} ({suffix})'
        suffix += 1
    return candidate_name


def _imported_planning_type(crop: Crop, public_crop: PublicCrop) -> str:
    """The default planning type a crop imported from ``public_crop`` starts with (#2395).

    The entry's effective recommendation; a Sorte that would inherit the same
    from the project's Kultur stays blank. Later library updates never change it.
    """
    general = (
        find_general_crop(crop.project_id, crop.crop_species_id)
        if (crop.variety or '').strip() and crop.crop_species_id else None
    )
    return initial_crop_planning_type(
        public_crop,
        inherited_default=resolve_crop_planning_type(general) if general is not None else None,
    )


def _create_crop_from_public(
    *, public_crop: PublicCrop, project: Project, unique_name: bool = False,
    establish_link: bool = True, language_code: str | None = None,
) -> Crop:
    with crop_identity_write(project.pk, nowait=False):
        payload = build_project_crop_payload(public_crop, language_code=language_code)
        if not establish_link:
            payload['source_public_crop'] = None
            payload['source_public_version'] = None
        if unique_name:
            payload['name'] = _unique_project_crop_name(
                name=payload['name'],
                variety=payload.get('variety') or '',
                project=project,
            )
        values = crop_model_kwargs(payload)
        if errors := crop_number_range_errors(values):
            raise ApiValidationError(errors)
        crop = Crop(project=project, creation_origin=Crop.CREATION_LIBRARY_IMPORT, **values)
        crop.planning_type = _imported_planning_type(crop, public_crop)
        validate_crop_identity(crop)
        crop.save(force_insert=True, record_history=False)
        if not (crop.variety or '').strip():
            if public_crop.companions:
                apply_library_companions(crop, public_crop.companions)
            link_free_text_companions(project.id, [crop.name])
        for package in public_crop.seed_packages or []:
            seed_package = crop.seed_packages.create(
                project=project,
                size_value=package.get('size_value'),
                size_unit=package.get('size_unit') or 'g',
                evidence_text=package.get('evidence_text') or '',
                last_seen_at=package.get('last_seen_at') or None,
            )
            record_entity_revision(
                project=project, entity_type='seed_package', object_id=seed_package.pk,
                action=EntityRevision.ACTION_CREATED, snapshot=_serialize_instance(seed_package),
                display_name=_entity_display_name(seed_package),
            )
        return crop


def _ensure_local_general_crop(
    *, crop: Crop, public_crop: PublicCrop, project: Project, establish_link: bool = True,
    language_code: str | None = None,
) -> None:
    """Companion to importing a variety: also import the species' general entry if missing.

    Importing a variety-specific public crop directly (rather than via the
    Add Crop dialog's Sorte field, which already does this) used to leave the
    species with no variety-less local Crop at all — clicking the species
    group in the crop tree would then silently fall back to its first
    variety instead of showing real species-level data. Only acts when this
    import is genuinely introducing the species locally for the first time;
    an existing general crop (however it got there) is left untouched.
    """
    if not public_crop.variety_normalized or public_crop.crop_species_id is None:
        return
    existing = find_general_crop(project.pk, public_crop.crop_species_id)
    if existing is not None:
        if crop.general_crop_id != existing.pk:
            Crop.objects.filter(pk=crop.pk).update(general_crop_id=existing.pk)
            crop.general_crop_id = existing.pk
        return
    general_public = find_general_public_crop(public_crop.crop_species)
    if general_public is None:
        ensure_general_crop_for_variety(crop, creation_origin=Crop.CREATION_LIBRARY_IMPORT)
        return
    # The name already belongs to a general crop of another species (or of
    # none): adding a second one is impossible, and a renamed copy would only
    # confuse. The variety is imported without it, as when no entry exists.
    from farm.utils import normalize_text

    name_taken = Crop.objects.filter(
        project=project,
        name_normalized=normalize_text(general_public.name) or '',
        variety_normalized__isnull=True,
    ).exists()
    if name_taken:
        return
    general = _create_crop_from_public(
        public_crop=general_public, project=project, establish_link=establish_link,
        language_code=language_code,
    )
    if crop.general_crop_id != general.pk:
        Crop.objects.filter(pk=crop.pk).update(general_crop_id=general.pk)
        crop.general_crop_id = general.pk
    _record_library_crop_revision(general, None)


def _library_copied_fields(payload: dict[str, Any]) -> set[str]:
    """Get history field names for library data fields, excluding link metadata."""
    metadata = {
        'source_public_crop', 'source_public_version', 'is_modified_from_source',
        'rejected_public_version',
    }
    fields = {crop_field_attname(field) for field in payload.keys() - metadata}
    if 'crop_species' in fields:
        fields.add('crop_species_id')
    return fields


def _align_cultivation_type(crop: Crop, pins: set[str]) -> set[str]:
    """Keep the single ``cultivation_type`` inside ``cultivation_types`` after a mixed decision.

    The list and its deprecated single-value echo are compared and kept locally
    as separate fields, so a decision can take one side from the library and
    keep the other locally. The list is authoritative (as in
    ``Crop._clean_cultivation_types``): a single type it does not contain
    follows its first entry. A single type derived from a kept list is pinned
    with it, so it does not come back as a library difference; a kept single
    type that the library's list excludes is released. Without a kept side the
    library's values stay as they are. Returns the pins after the alignment.
    """
    types = crop.cultivation_types
    if (
        not isinstance(types, list) or not types or crop.cultivation_type in types
        or not pins.intersection(CULTIVATION_TYPE_FIELDS)
    ):
        return pins
    crop.cultivation_type = types[0]
    if 'cultivation_types' in pins:
        return pins | {'cultivation_type'}
    return pins - {'cultivation_type'}


def _public_crop_update_payload(
    crop: Crop, public_crop: PublicCrop, *, language_code: str | None,
) -> dict[str, Any]:
    """What an update of ``crop`` writes: the entry's values the crop does not keep."""
    payload = build_project_crop_payload(public_crop, language_code=language_code)
    if 'notes' not in effective_library_pinned_fields(crop):
        pulled_notes, pulled_notes_lang = _resolve_pulled_notes(
            crop, public_crop, language_code=language_code,
        )
        payload['notes'] = pulled_notes
        payload['notes_language_code'] = pulled_notes_lang
    else:
        payload.pop('notes_language_code', None)
    for field in effective_library_pinned_fields(crop):
        payload.pop(field, None)
    for field in (
        growth_durations_only_in_crop(crop, public_crop)
        | _growth_durations_left_out(crop, public_crop)
    ):
        payload.pop(field, None)
    if is_species_level_entry(public_crop):
        payload.pop('variety', None)
        for field in VARIETY_ONLY_COPY_FIELDS:
            payload.pop(field, None)
    # A crop the user *published* is linked to its own entry the same way an
    # import is, but pulling a later library change into it must not relabel it
    # as imported — `origin_type` stays whatever it was. Provenance is where the
    # crop came from, not the entry it syncs with, so an update leaves it alone.
    payload.pop('origin_type', None)
    payload.pop('derived_from_public_crop', None)
    if library_species_differs(crop, public_crop):
        payload.pop('crop_species', None)
        payload.pop('name', None)
    return payload


def _apply_public_crop_update(
    *,
    crop: Crop,
    public_crop: PublicCrop,
    user: User | None = None,
    unpin_fields: Sequence[str] = (),
    pin_fields: Sequence[str] = (),
    language_code: str | None = None,
) -> Crop:
    """Overwrite `crop`'s library-sourced fields with the current public crop.

    Pinned fields keep the crop's value. ``unpin_fields`` (the pull dialog's
    "Bibliothek" on an already pinned field) release those pins first, so they
    take the entry's value like every other field; ``pin_fields`` (the pull
    dialog's "Nur lokal" on a differing field, validated by
    :func:`validate_public_update_pin_fields`) pin those fields so they keep
    the crop's value. Both are part of the same, history-recorded save.
    """
    with crop_identity_write(crop.project_id):
        before = _serialize_instance(crop)
        pinned = get_library_pinned_fields(crop)
        not_pinned = set(unpin_fields) - pinned
        if not_pinned:
            raise LibraryPinnedFieldsError(not_pinned, code='library_unpin_field_not_pinned')
        remaining_pins = (pinned - set(unpin_fields)) | set(pin_fields)
        crop.library_pinned_fields = sorted(remaining_pins)
        payload = _public_crop_update_payload(crop, public_crop, language_code=language_code)
        only_local = growth_durations_only_in_crop(crop, public_crop)
        # A value the crop ranges refuse is not pulled; the project keeps its own.
        blocked = [
            field for field, value in payload.items()
            if library_pull_blocked_reason(crop, field, value) is not None
        ]
        for field, value in payload.items():
            _set_project_library_value(crop, field, value)
        crop.library_pinned_fields = sorted(_align_cultivation_type(crop, remaining_pins))
        errors = crop_specific_property_errors(crop)
        if errors:
            raise ApiValidationError(errors)
        validate_crop_identity(crop)
        crop.save(record_history=False)
        companions_changed = (
            COMPANIONS_FIELD not in remaining_pins
            and _compares_companions(crop, public_crop)
            and replace_library_companions(crop, public_crop.companions)
        )
        # Crop._flag_source_divergence() runs inside save() and, seeing the tracked
        # fields differ from the pre-update row, may have just flipped this back to True —
        # wrong here, since syncing to a newer library version isn't a local edit. A
        # queryset update avoids triggering the divergence pass again.
        # A blocked field or a duration only the project knows still differs from the
        # entry, so the copy stays modified.
        is_modified = bool(blocked) or bool(
            only_local - _growth_durations_left_out(crop, public_crop)
            - effective_library_pinned_fields(crop)
        )
        Crop.objects.filter(pk=crop.pk).update(is_modified_from_source=is_modified)
        crop.is_modified_from_source = is_modified
        changed = _record_library_crop_revision(crop, before, force=True)
        fields_applied = _library_copied_fields(payload).intersection(changed)
        if user and (fields_applied or companions_changed):
            record_crop_library_outcome(crop.project_id, CropLibraryUsageDay.Kind.LINKED_UPDATE)
        return crop


@dataclass(frozen=True)
class PublicCropFieldChange:
    field: str
    local_value: Any
    public_value: Any
    # The copy changed this field since its baseline version: a local edit,
    # not only a library change. Applying the update overwrites it unless it
    # is kept locally ("Nur lokal").
    locally_changed: bool = False
    # Deprecated: ``locally_changed`` and ``pinnable``. Kept for clients of the
    # earlier dialog, which could only keep locally changed fields.
    can_keep_local: bool = False
    # Any differing field with a project value that may be kept locally.
    pinnable: bool = False
    # Why it may not (``PIN_BLOCKED_*``); ``None`` exactly when ``pinnable``.
    pin_blocked_reason: str | None = None
    # Why applying the update leaves this field alone (``PULL_BLOCKED_*``, #1252).
    pull_blocked_reason: str | None = None
    # See :class:`PublicCropSyncField`.
    not_accepted: bool = False
    moderator_note: str = ''


@dataclass(frozen=True)
class PublicCropPinnedFieldChange:
    """A pinned field whose library value moved since the copy's baseline."""

    field: str
    local_value: Any
    previous_public_value: Any
    public_value: Any


@dataclass(frozen=True)
class PublicCropUpdateStatus:
    """A pending library update for one imported project crop.

    ``changes`` comes from :func:`public_crop_update_changes` — the fields an
    apply overwrites, minus the ones an apply deliberately leaves alone
    (``display_color``, and ``crop_family`` / ``nutrient_demand`` on a
    species-linked Sorte). So the preview can never show a field the update
    would not touch, nor hide one it rewrites (which is what let a public
    variety rename reach a project copy unannounced), and it is never empty:
    a bump with no compared-field change is not a pending update at all.
    """

    public_crop: PublicCrop
    public_version: int
    local_version: int | None
    has_local_changes: bool
    is_rejected: bool
    changes: list[PublicCropFieldChange]
    # Not applied (the copy keeps its value); listed so the user can release a pin.
    pinned_changes: list[PublicCropPinnedFieldChange]
    moderator_notes: list[GeneralDecisionNote] = dataclass_field(default_factory=list)


def _compared_public_update_fields(crop: Crop, *, include_pinned: bool = False) -> list[str]:
    """The fields whose difference counts as a real library update for ``crop``.

    - ``display_color`` stays on the project and is absent from the copy fields.
    - ``crop_family`` / ``nutrient_demand`` on a species-linked Sorte belong to
      the species-level public entry, not the variety one (see
      :func:`build_public_crop_payload`).
    - Fields the user pinned locally (``Crop.library_pinned_fields``) are kept
      on purpose and are neither a library update nor a local change to push.
      Only the sync preview, where a pin can be released, asks for them
      (``include_pinned``).
    """
    excluded = set()
    if (crop.variety or '').strip() and crop.crop_species_id:
        excluded |= set(PUBLIC_SPECIES_INVARIANT_FIELDS)
    if not include_pinned:
        excluded |= effective_library_pinned_fields(crop)
    fields = [*CROP_COPY_FIELDS, COMPANIONS_FIELD] if is_kultur(crop) else CROP_COPY_FIELDS
    return [field for field in fields if field not in excluded]


def public_crop_field_changes(
    crop: Crop,
    public_crop: PublicCrop,
    index: GeneralCropIndex | None = None,
    *,
    include_pinned: bool = False,
) -> list[tuple[str, Any, Any]]:
    """``(field, local_value, public_value)`` for every compared field that differs
    between ``crop`` and ``public_crop``.

    The local side is resolved through inheritance, so a Sorte field that only
    takes its value from the general Kultur is not reported as a local change.
    Takes the public entry explicitly so a caller that already holds it (a
    serializer rendering that entry's rows) compares without dereferencing
    ``crop.source_public_crop`` once per row.
    """
    local = _comparable_copy_fields(
        _resolved_comparison_fields(crop, index, public_crop=public_crop),
    )
    remote = _comparable_copy_fields(_copy_fields(public_crop))
    if crop.notes_language_code:
        remote['notes'], _ = public_crop_note_in_language(public_crop, crop.notes_language_code)
    left_out = fields_left_out_of_comparison(crop, public_crop, index)
    fields = [
        field for field in _compared_public_update_fields(crop, include_pinned=include_pinned)
        if field not in left_out
    ]
    if _skip_legacy_seed_rate_fields(local, remote):
        explicit_pins = get_library_pinned_fields(crop) if include_pinned else set()
        fields = [
            field for field in fields
            if field not in _LEGACY_SEED_RATE_FIELDS or field in explicit_pins
        ]
    if is_species_level_entry(public_crop):
        fields = [
            field for field in fields
            if field != 'variety' and field not in VARIETY_ONLY_COPY_FIELDS
        ]
    if library_species_differs(crop, public_crop):
        fields = [field for field in fields if field != 'name']
    if COMPANIONS_FIELD in fields:
        if _compares_companions(crop, public_crop):
            _add_companion_values(local, remote, crop, public_crop)
        else:
            fields = [field for field in fields if field != COMPANIONS_FIELD]
    return [
        (field, local[field], remote[field])
        for field in fields
        if not _same_public_field_value(field, local[field], remote[field])
    ]


def library_species_differs(crop: Crop, public_crop: PublicCrop) -> bool:
    """Whether the library moved ``crop``'s linked entry to another crop species (#2762).

    The entry's ``name`` is derived from its species, so after such a move the
    name differs too. Taking that name over without the species would rename
    the crop while it stays on the old species, and the species itself is
    changed only deliberately in the project, never by a library update.
    """
    return bool(
        crop.crop_species_id
        and public_crop.crop_species_id
        and crop.crop_species_id != public_crop.crop_species_id
    )


def public_crop_update_changes(
    crop: Crop,
    index: GeneralCropIndex | None = None,
) -> list[tuple[str, Any, Any]]:
    """:func:`public_crop_field_changes` against ``crop``'s linked public entry.

    Empty when the crop is not linked to one.
    """
    public_crop = crop.source_public_crop
    if public_crop is None:
        return []
    return public_crop_field_changes(crop, public_crop, index)


def _changes_an_update_applies(
    crop: Crop, public_crop: PublicCrop, changes: Iterable[tuple[str, Any, Any]],
) -> list[tuple[str, Any, Any]]:
    """``changes`` without the durations an update leaves to the project."""
    only_local = growth_durations_only_in_crop(crop, public_crop)
    return [change for change in changes if change[0] not in only_local]


def is_project_crop_up_to_date(
    crop: Crop,
    public_crop: PublicCrop,
    index: GeneralCropIndex | None = None,
) -> bool:
    """Whether importing ``public_crop`` into ``crop`` again would change nothing.

    Mirrors the ``unchanged`` outcome of
    :func:`import_public_crop_into_project` in ``auto`` mode, so the UI can
    disable the "update in project" action up front instead of letting the user
    discover the no-op by clicking. A locally modified copy with changes of its
    own is *not* up to date: that import path raises the conflict the dialog
    resolves. One that matches the entry is, and so is one whose only
    differences were not accepted by a moderator (#3232).
    """
    same_version = crop.source_public_version == public_crop.version
    if same_version and not crop.is_modified_from_source:
        return True
    changes = public_crop_field_changes(crop, public_crop, index)
    if not same_version and is_library_update(
        crop, _changes_an_update_applies(crop, public_crop, changes),
    ):
        return False
    return (
        not crop.is_modified_from_source or not changes
        or bool(_all_not_accepted_values(crop, public_crop, changes))
    )


def _all_not_accepted_values(
    crop: Crop, public_crop: PublicCrop, changes: Sequence[tuple[str, Any, Any]],
) -> dict[str, NotAcceptedValue]:
    """The not accepted value of every difference, or nothing when another one is open."""
    changes = [change for change in changes if not is_derived_germination_difference(*change)]
    values = not_accepted_values(crop, public_crop, changes)
    return values if len(values) == len(changes) else {}


def has_pending_public_crop_update(
    crop: Crop,
    index: GeneralCropIndex | None = None,
) -> bool:
    """Whether the linked library entry carries content this copy has not taken.

    Version-based first — the entry moved past the version this copy imported —
    but a bump that changed none of the compared fields (a translation-only
    edit, or a value the copy already matches) is not a pending update: there is
    nothing to review, to block a push over, or to announce. Neither is a
    difference only the copy made: the library must have changed a differing
    field since that version (:func:`is_library_update`, #3232). Lists attach a
    ``LibrarySyncIndex`` so the baseline costs no query per row.
    """
    public_crop = crop.source_public_crop
    if public_crop is None or public_crop.status != PublicCrop.STATUS_PUBLISHED:
        return False
    if crop.source_public_version == public_crop.version:
        return False
    return is_library_update(crop, _changes_an_update_applies(
        crop, public_crop, public_crop_update_changes(crop, index),
    ))


def is_public_crop_update_rejected(
    crop: Crop,
    index: GeneralCropIndex | None = None,
) -> bool:
    """Whether the user explicitly declined exactly the version that is pending.

    The rejection is stored as a version number rather than a flag, so a later
    public edit produces a new version the user never decided on and the notice
    comes back on its own.
    """
    if not has_pending_public_crop_update(crop, index):
        return False
    return crop.rejected_public_version == crop.source_public_crop.version


def has_open_public_crop_update(
    crop: Crop,
    index: GeneralCropIndex | None = None,
) -> bool:
    """A pending library update the user has not decided on yet (drives the notice)."""
    if not has_pending_public_crop_update(crop, index):
        return False
    return not is_public_crop_update_rejected(crop, index)


VALUES_NOT_ACCEPTED = 'values_not_accepted'


def resolve_public_publish_block(
    crop: Crop,
    owned_public_crop: PublicCrop | None,
    index: GeneralCropIndex | None = None,
) -> str | None:
    """Why pushing this crop into the public library is currently blocked, if it is.

    ``owned_public_crop`` is the entry an actual publish would target —
    callers resolve it themselves (respecting per-request ownership/moderator
    rules, and any prefetching they already did for it), so this stays a pure
    comparison and never issues its own query when ``index`` is supplied (and a
    single general-Kultur lookup per crop otherwise). The reasons are ordered by how
    the versions relate, so the UI can explain the exact situation instead of a
    generic hint:

    - ``update_pending``: this copy also tracks the entry as its import source
      and the library moved on without a decision yet; pushing now would
      overwrite an unreviewed public change.
    - ``update_rejected``: the user deliberately declined that public version;
      pushing would silently undo the very change they declined.
    - ``no_local_changes``: the copy's published fields already match the
      public entry, so there is nothing to contribute.
    - ``values_not_accepted``: every difference is a value a moderator did not
      accept (#3232). A hint for the UI like ``no_local_changes``: proposing
      one of them again stays possible.

    ``entry_withdrawn`` / ``entry_removed`` rank before all of them: the link
    is kept but the entry is not published, so neither pushing nor pulling is
    possible until it is restored (or the link is removed).
    """
    unpublished_reason = unpublished_link_reason(crop)
    if unpublished_reason is not None:
        return unpublished_reason

    if owned_public_crop is None:
        # No entry of the user's own to update. A push would fork a new entry,
        # so it is only worth offering when the copy actually diverges from the
        # public source it was imported from.
        if not crop.source_public_crop_id or has_open_public_crop_update(crop, index):
            return None
        return _linked_entry_publish_block(crop, index)

    if crop.source_public_crop_id == owned_public_crop.id:
        if has_pending_public_crop_update(crop, index):
            return (
                'update_rejected' if is_public_crop_update_rejected(crop, index)
                else 'update_pending'
            )
        # `is_modified_from_source` is a sticky flag (an edit sets it, only an
        # apply clears it) — a copy edited then edited back, or overtaken by a
        # matching public edit, still carries it. Compare the actual fields so
        # a copy that matches the entry reports nothing to contribute.
        if not crop.is_modified_from_source:
            return 'no_local_changes'
        return _linked_entry_publish_block(crop, index)

    pinned = effective_library_pinned_fields(crop)
    local = _comparable_copy_fields(
        _resolved_comparison_fields(crop, index, public_crop=owned_public_crop),
    )
    remote = _comparable_copy_fields(_copy_fields(owned_public_crop))
    if crop.notes_language_code:
        remote['notes'], _ = public_crop_note_in_language(
            owned_public_crop, crop.notes_language_code,
        )
    skipped = (
        _LEGACY_SEED_RATE_FIELDS if _skip_legacy_seed_rate_fields(local, remote) else frozenset()
    ) | _growth_durations_left_out(crop, owned_public_crop, index)
    if all(
        _same_public_field_value(field, local[field], remote[field])
        for field in local if field not in pinned and field not in skipped
    ):
        return 'no_local_changes'
    return None


def _linked_entry_publish_block(crop: Crop, index: GeneralCropIndex | None) -> str | None:
    """Whether the copy differs from its linked entry by anything still worth contributing."""
    changes = public_crop_update_changes(crop, index)
    if not changes:
        return 'no_local_changes'
    if _all_not_accepted_values(crop, crop.source_public_crop, changes):
        return VALUES_NOT_ACCEPTED
    return None


def not_accepted_value_count(crop: Crop, index: GeneralCropIndex | None = None) -> int:
    """How many values a copy in the ``values_not_accepted`` state has."""
    return len(_all_not_accepted_values(
        crop, crop.source_public_crop, public_crop_update_changes(crop, index),
    ))


def reject_public_crop_update(crop: Crop, *, user: User | None = None) -> Crop:
    """Record that the user declined the pending public version for this copy.

    Deliberately does not touch a single library-sourced field: rejecting is a
    decision about the notice. The write skips the divergence pass, and history
    captures the rejected version so restoring the crop preserves that decision.
    """
    public_crop = crop.source_public_crop
    if public_crop is None or crop.rejected_public_version == public_crop.version:
        return crop
    with crop_identity_write(crop.project_id), revision_actor(user):
        before = _serialize_instance(crop)
        Crop.objects.filter(pk=crop.pk).update(rejected_public_version=public_crop.version)
        crop.rejected_public_version = public_crop.version
        _record_library_crop_revision(crop, before)
    return crop


def build_public_crop_update_status(
    crop: Crop, *, user: User | None = None,
) -> PublicCropUpdateStatus | None:
    """The field-level preview of the pending library update, or None if there is none.

    Still built after a rejection so the user can reopen the diff and change
    their mind without waiting for another public edit. Returns None when the
    linked entry only bumped its version without changing a compared field.
    ``user`` is the reader, who decides which moderator notes are included.
    """
    if not has_pending_public_crop_update(crop):
        return None
    public_crop = crop.source_public_crop
    local_changes = public_update_local_changes(crop, public_crop)
    keepable = public_update_keepable_fields(crop, public_crop)
    field_changes = _changes_an_update_applies(
        crop, public_crop, public_crop_update_changes(crop),
    )
    not_accepted = not_accepted_values(crop, public_crop, field_changes)
    notes = readable_decision_notes(
        crop, not_accepted, user, field_order=[field for field, _, _ in field_changes],
    )
    changes = [
        PublicCropFieldChange(
            field=field,
            local_value=_json_safe(local_value),
            public_value=_json_safe(public_value),
            locally_changed=field in local_changes,
            can_keep_local=field in local_changes and field in keepable,
            pinnable=field in keepable,
            pin_blocked_reason=(
                None if field in keepable
                else library_pin_blocked_reason(crop, field, local_value) or PIN_BLOCKED_EMPTY
            ),
            pull_blocked_reason=library_pull_blocked_reason(crop, field, public_value),
            not_accepted=field in not_accepted,
            moderator_note=notes.field_notes.get(field, ''),
        )
        for field, local_value, public_value in field_changes
    ]
    return PublicCropUpdateStatus(
        public_crop=public_crop,
        public_version=public_crop.version,
        local_version=crop.source_public_version,
        has_local_changes=bool(crop.is_modified_from_source),
        is_rejected=is_public_crop_update_rejected(crop),
        changes=changes,
        pinned_changes=_pinned_public_crop_changes(crop, public_crop),
        moderator_notes=notes.general_notes,
    )


def public_update_local_changes(crop: Crop, public_crop: PublicCrop) -> set[str]:
    """Fields of a pending update the copy changed locally since it was last synced.

    A field qualifies when the copy differs from the entry now *and* from the
    entry's value it holds as synced (:func:`synced_snapshot`) — a local edit,
    whether or not the library changed the same field too. A field only the
    library changed is a plain update.
    Without a known baseline every differing field of a locally modified copy
    counts, so a local edit is never silently treated as a library change.
    A Sorte value that is only inherited from its Kultur, where the baseline
    was empty too, is no local edit: the Sorte still stores nothing of its own.
    """
    if not crop.is_modified_from_source:
        return set()
    differing = {field for field, _local, _public in public_crop_field_changes(crop, public_crop)}
    # An update adds library names next to own ones, so it replaces nothing of the crop's.
    if holds_only_own_names(get_crop_field_value(crop, 'plant_health')):
        differing.discard('plant_health')
    baseline = synced_snapshot(crop)
    if baseline is None:
        return differing
    local = _resolved_comparison_fields(crop)
    if COMPANIONS_FIELD in differing:
        _add_companion_values(local, {}, crop, public_crop)
    inherited = set(build_inherited_crop_values(crop))

    def changed_since_baseline(field: str) -> bool:
        if field not in baseline:
            return True
        if field in inherited and is_unset_crop_value(baseline[field]):
            return False
        if field == COMPANIONS_FIELD:
            return _companion_key(local[field]) != _companion_key(
                entry_companions_for(crop, baseline[field]),
            )
        return not _same_snapshot_value(_json_safe(local[field]), baseline[field], field=field)

    return {field for field in differing if changed_since_baseline(field)}


def public_update_keepable_fields(crop: Crop, public_crop: PublicCrop) -> set[str]:
    """The differing fields of a pending update the copy may keep ("Nur lokal").

    Every field that differs between the copy and the entry qualifies when the
    crop may pin it and it holds a value: a local edit, a value only the
    library changed, or one both sides changed. Already pinned fields are not
    part of the update (see :func:`public_crop_field_changes`).
    """
    pinnable = set(library_pinnable_fields(crop))
    return {
        field for field, _local, _public in public_crop_field_changes(crop, public_crop)
        if field in pinnable and _has_effective_value(crop, field)
    }


def validate_public_update_pin_fields(
    crop: Crop, public_crop: PublicCrop, pin_fields: Sequence[str],
) -> None:
    """Reject ``pin_fields`` of a pull that are not keepable fields of this update."""
    requested = set(pin_fields)
    if not requested:
        return
    validate_library_pinned_fields(crop, sorted(requested))
    not_keepable = requested - public_update_keepable_fields(crop, public_crop)
    if not_keepable:
        raise LibraryPinnedFieldsError(not_keepable, code='library_pin_field_not_in_update')


def _pinned_public_crop_changes(
    crop: Crop, public_crop: PublicCrop,
) -> list[PublicCropPinnedFieldChange]:
    """Pinned fields whose library value changed between the copy's baseline and now.

    The old value is the one the copy holds as synced (:func:`synced_snapshot`).
    Without a baseline (or its revision) nothing is known to have changed "in
    this version", so nothing is listed: the pin is not a notice, only the
    pull is.
    """
    pinned = get_library_pinned_fields(crop)
    if not pinned:
        return []
    baseline = synced_snapshot(crop)
    if baseline is None:
        return []
    local = _resolved_copy_fields(crop)
    remote = _copy_fields(public_crop)
    if COMPANIONS_FIELD in pinned and _compares_companions(crop, public_crop):
        _add_companion_values(local, remote, crop, public_crop)
    changes = []
    for field in [*CROP_COPY_FIELDS, COMPANIONS_FIELD]:
        if field not in pinned or field not in baseline or field not in remote:
            continue
        previous_value = baseline[field]
        public_value = _json_safe(remote[field])
        if field == COMPANIONS_FIELD:
            previous_value = entry_companions_for(crop, previous_value)
            changed = _companion_key(previous_value) != _companion_key(public_value)
        else:
            changed = not _same_public_field_value(field, previous_value, public_value)
        if changed:
            changes.append(PublicCropPinnedFieldChange(
                field=field,
                local_value=_json_safe(local[field]),
                previous_public_value=previous_value,
                public_value=public_value,
            ))
    return changes


def _validate_import_link_choice(
    *, establish_link: bool, has_link: bool, has_candidates: bool, mode: str,
    base_version: int | None, pin_fields: Sequence[str], unpin_fields: Sequence[str],
    target_crop_id: int | None = None,
) -> None:
    if establish_link:
        return
    if (
        type(base_version) is not int or mode == 'update' or has_link
        or pin_fields or unpin_fields or target_crop_id is not None
    ):
        raise CropLinkConflictError('invalid_copy_confirmation')
    if has_candidates and mode != 'new':
        raise CropLinkConflictError('existing_crop_requires_link')


MAX_DB_BIGINT = 2**63 - 1


def _validate_target_crop_id(target_crop_id: object) -> None:
    if (
        not isinstance(target_crop_id, int)
        or isinstance(target_crop_id, bool)
        or not (1 <= target_crop_id <= MAX_DB_BIGINT)
    ):
        raise PublicCropImportTargetError(
            code='invalid_target_crop_id',
            message='target_crop_id must be a positive integer.',
        )


def _resolve_import_target_crop(
    *,
    public_crop: PublicCrop,
    project: Project,
    mode: str,
    target_crop_id: int | None,
    base_version: int | None,
    establish_link: bool,
    pin_fields: Sequence[str],
    unpin_fields: Sequence[str],
) -> Crop | None:
    """Return the linked project crop to update, or None when creating a new crop."""
    linked = Crop.objects.filter(project=project, source_public_crop=public_crop)
    if target_crop_id is not None:
        _validate_target_crop_id(target_crop_id)
        if not establish_link:
            raise CropLinkConflictError('invalid_copy_confirmation')
        if mode == 'new':
            raise PublicCropImportTargetError(
                code='invalid_target_crop_id',
                message='target_crop_id cannot be used with mode "new".',
            )
        existing = linked.filter(pk=target_crop_id).first()
        if existing is None:
            raise PublicCropImportTargetError(
                code='target_crop_not_linked',
                message=(
                    'The target crop is not linked to this public entry in the active project.'
                ),
            )
        _validate_base_version(public_crop, base_version)
        return existing

    _validate_base_version(public_crop, base_version)
    candidates = public_crop_import_candidates(public_crop=public_crop, project=project)
    _validate_import_link_choice(
        establish_link=establish_link, has_link=not establish_link and linked.exists(),
        has_candidates=bool(candidates), mode=mode, base_version=base_version,
        pin_fields=pin_fields, unpin_fields=unpin_fields, target_crop_id=target_crop_id,
    )
    species_matches = [
        crop for crop in candidates
        if public_crop.crop_species_id and crop.crop_species_id == public_crop.crop_species_id
    ]
    if not public_crop.variety_normalized and len(species_matches) > 1:
        raise CropLinkConflictError('duplicate_general_crop')
    if (
        (not public_crop.variety_normalized and mode == 'new' and species_matches)
        or (mode != 'new' and candidates and not linked.exists())
    ):
        raise CropLinkConflictError('existing_crop_requires_link')
    if mode == 'new':
        return None
    linked_crops = list(linked.order_by('pk'))
    if len(linked_crops) > 1:
        raise PublicCropMultipleLinkedCropsError(
            linked_crop_ids=[crop.pk for crop in linked_crops],
        )
    # Deprecated compatibility shim (CLAUDE.md): targetless update/re-import
    # stays supported only when a single crop is linked to `public_crop`.
    # Remove once open browser tabs of the previous frontend and external
    # API/MCP callers pass `target_crop_id`.
    return linked_crops[0] if linked_crops else None


@transaction.atomic
def import_public_crop_into_project(
    *,
    public_crop: PublicCrop,
    project: Project,
    mode: str = 'auto',
    target_crop_id: int | None = None,
    unpin_fields: Sequence[str] = (),
    pin_fields: Sequence[str] = (),
    base_version: int | None = None,
    establish_link: bool = True,
    user: User | None = None,
    language_code: str | None = None,
) -> tuple[Crop, str]:
    """Import a public crop into a project, or resolve a re-import.

    `mode`:
    - 'auto' (default): look for an existing crop in this project imported
      from this same public crop. None found -> create. Found and
      unmodified -> sync if the library version changed, or no-op if already
      identical. Found and locally modified -> raise
      PublicCropImportConfirmationRequiredError instead of guessing. A matching
      unlinked crop requires an explicit link/copy decision instead of a duplicate.
    - 'update': overwrite the targeted linked crop with the current
      library version regardless of local changes (the confirmed "yes,
      overwrite" choice from the conflict or update dialog).
    - 'new': always create a fresh crop, uniquifying the name if it
      collides with an existing one in the project.

    ``target_crop_id`` names the exact project crop to update (required when
    several crops in the project are linked to ``public_crop``). It must belong
    to ``project`` and be linked to ``public_crop``; otherwise
    :class:`PublicCropImportTargetError` is raised. Omitting ``target_crop_id``
    for an update is a deprecated compatibility shim that only succeeds when
    exactly one crop in the project is linked; with multiple linked crops
    :class:`PublicCropMultipleLinkedCropsError` is raised instead of guessing.

    ``unpin_fields`` releases those pins of the existing copy before an
    update applies (see :func:`_apply_public_crop_update`); pinned fields keep
    the copy's value otherwise. ``pin_fields`` ('update' only) pins differing
    pinnable fields so they keep the copy's value instead of being overwritten
    ("Nur lokal behalten"). ``base_version`` is the entry version the pull
    dialog showed: the update applies under a row lock on the entry and is
    refused with :class:`PublicCropEditConflictError` when the entry moved on,
    so a decision is never applied to values the user has not seen.

    ``establish_link=False`` requires a current ``base_version`` and an
    explicit new-copy decision when candidates exist. It keeps provenance
    without subscribing the new crop or its implicit general crop to updates.
    Already linked crops keep the existing update/conflict/pin workflow.

    Returns (crop, operation) where operation is one of
    'created' | 'unchanged' | 'updated'.
    """
    Project.objects.select_for_update().get(pk=project.pk)
    public_crop = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    if public_crop.status != PublicCrop.STATUS_PUBLISHED:
        raise CropLinkConflictError()
    require_selectable_entry_species(public_crop, project_id=project.pk)
    pin_fields, unpin_fields = (
        _without_duration_alias(fields, public_crop) for fields in (pin_fields, unpin_fields)
    )
    existing = _resolve_import_target_crop(
        public_crop=public_crop,
        project=project,
        mode=mode,
        target_crop_id=target_crop_id,
        base_version=base_version,
        establish_link=establish_link,
        pin_fields=pin_fields,
        unpin_fields=unpin_fields,
    )

    if existing is None:
        # A project holds one general crop per name, whatever its species: a
        # general entry whose name is already taken (by an own crop, or one of
        # another species) is imported under a free name, as with mode 'new'.
        with revision_actor(user):
            with internal_project_versions():
                crop = _create_crop_from_public(
                    public_crop=public_crop,
                    project=project,
                    unique_name=mode == 'new' or not public_crop.variety_normalized,
                    establish_link=establish_link,
                    language_code=language_code,
                )
                _ensure_local_general_crop(
                    crop=crop, public_crop=public_crop, project=project,
                    establish_link=establish_link,
                    language_code=language_code,
                )
            _record_library_crop_revision(crop, None)
        return crop, 'created'

    if mode == 'update':
        with transaction.atomic(), revision_actor(user):
            locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
            _validate_base_version(locked, base_version)
            validate_public_update_pin_fields(existing, locked, pin_fields)
            crop = _apply_public_crop_update(
                crop=existing, public_crop=locked, user=user,
                unpin_fields=unpin_fields, pin_fields=pin_fields,
                language_code=language_code,
            )
        return crop, 'updated'

    if pin_fields:
        raise LibraryPinnedFieldsError(pin_fields, code='library_pin_field_not_in_update')

    # A version bump that changed none of the compared fields (a
    # translation-only edit, or values this copy already matches) is not a real
    # update: applying it would clear species-invariant overrides and record a
    # spurious revision. It would also contradict has_pending_public_crop_update
    # -- which the detail badge reads -- so `is_project_crop_up_to_date` gates
    # the auto-sync on the same comparison, and the serializer's
    # `project_import_status.is_up_to_date` reads it to disable the action.
    if is_project_crop_up_to_date(existing, public_crop) and not unpin_fields:
        return existing, 'unchanged'
    if existing.is_modified_from_source:
        raise PublicCropImportConfirmationRequiredError(existing_crop=existing)

    with revision_actor(user):
        crop = _apply_public_crop_update(
            crop=existing, public_crop=public_crop, user=user, unpin_fields=unpin_fields,
            language_code=language_code,
        )
    return crop, 'updated'
