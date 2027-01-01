"""Serializer for crops (unit conversion, seed rates, supplier rows)."""

import copy
import math
from collections.abc import Callable, Mapping, Sequence
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from django.core.exceptions import ValidationError
from django.db import IntegrityError, models, transaction
from django.utils import timezone
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers
from rest_framework.exceptions import APIException, ErrorDetail
from rest_framework.fields import empty

from config.languages import DEFAULT_LANGUAGE_CODE, resolve_request_language
from crops.models import CropSpecies
from crops.permissions import is_public_library_moderator
from crops.plant_family_serializers import (
    PlantFamilyField,
    plant_family_default_breaks,
    plant_family_display_name,
)
from farm.common.serializer_fields import (
    CentimetersField,
    CropLightField,
    LocalizedDecimalField,
    MeasurementSerializerMixin,
    _resolve_active_project_from_serializer,
    keep_stored_values,
    text_length_kwargs,
)
from farm.common.validation_codes import coded, validate_nested_serializer
from farm.crop_number_ranges import CROP_DURATION_FIELDS
from farm.enum_normalization import normalize_seed_rate_unit
from farm.germination import complete_germination_write
from farm.growth_durations import (
    GROWTH_DURATION_ALIAS,
    GROWTH_DURATION_FIELDS,
    growth_duration_type,
)
from farm.history.records import (
    _serialize_instance,
    internal_project_versions,
    record_completed_crop_revision,
    record_entity_revision,
    revision_actor,
)
from farm.models import (
    Crop,
    CropGrowingMethod,
    CropSupplierData,
    MediaFile,
    PublicCrop,
    PublicCropChangeProposal,
    SeedPackage,
    Supplier,
    is_supplier_domain,
)
from farm.models.crops import (
    DISPLAY_COLOR_PATTERN,
    PLANT_FAMILY_REFERENCE_FIELDS,
    crop_field_attname,
    get_crop_field_value,
    set_crop_field_value,
)
from farm.seed_units import (
    SEED_PACKAGE_UNIT_GRAMS,
    SEED_PACKAGE_UNIT_SEEDS,
    SEED_RATE_UNITS,
)
from farm.services.crop_companions import (
    CompanionRelationIndex,
    attach_relation_index,
    is_kultur,
    link_free_text_companions,
)
from farm.services.crop_display import format_public_crop_label, resolve_crop_display_name
from farm.services.crop_inheritance import (
    CROP_INHERITABLE_FIELDS,
    CROP_SPECIES_INVARIANT_FIELDS,
    CropNameConflict,
    GeneralCropIndex,
    build_effective_crop_values,
    build_general_crop_index,
    build_inherited_crop_values,
    clear_crop_species_on_group_varieties,
    clear_species_invariant_overrides,
    default_growth_duration_type,
    ensure_general_crop_for_variety,
    find_general_crop,
    find_general_crop_for_variety,
    get_general_crop,
    has_variety_identity_conflict,
    inherits_from_general_crop,
    is_unset_crop_value,
    is_variety_crop,
    lock_crop_project,
    promote_species_invariant_values,
    raise_crop_identity_conflict,
    resolve_crop_display_color,
    resolve_crop_field,
    resolve_effective_rotation_break_years,
    resolve_effective_timing_windows,
    resolve_plants_per_m2,
    sync_crop_species_across_crop_group,
    taxonomy_botanical_name_fallback,
    validate_crop_identity,
)
from farm.services.crop_plant_health import canonical_plant_health
from farm.services.crop_species_change_pointers import cached_species_change_pointer
from farm.services.crop_species_retirement import retired_choice_allowed
from farm.services.crop_species_review import species_review_crop_ids
from farm.services.crop_tags import canonical_tags
from farm.services.growing_methods import (
    METHOD_WINDOW_KINDS,
    GrowingMethodIndex,
    growing_method_name_key,
    load_growing_method_index,
    offering_crop,
)
from farm.services.planning_type import (
    PERENNIAL,
    apply_legacy_planning_type,
    resolve_crop_planning_type,
)
from farm.services.public_crop_sync_state import (
    LibrarySyncIndex,
    attach_library_sync_index,
    is_synced_library_note,
)
from farm.services.public_crops import (
    VALUES_NOT_ACCEPTED,
    LibraryPinnedFieldsError,
    can_republish_withdrawn_entry,
    derive_written_link_markers,
    get_library_pinned_fields,
    has_open_public_crop_update,
    is_public_crop_contributor,
    is_public_crop_update_rejected,
    library_pinnable_fields,
    library_pinned_public_values,
    link_project_crop_to_public_reference,
    not_accepted_value_count,
    resolve_public_crop_unlink_block,
    resolve_public_publish_block,
    validate_library_pinned_fields,
)
from farm.services.timing_windows import (
    SOWING_KINDS,
    TIMING_WINDOW_ENVIRONMENTS,
    MethodTimingWindowIndex,
    TimingWindow,
    TimingWindowIndex,
    applicable_windows,
    load_method_timing_window_index,
    load_timing_window_index,
    method_timing_windows,
    months_covered,
)
from farm.sowing_depth import complete_single_depth_write

from .crop_read_names import apply_crop_read_names, rename_supplier_data_errors
from .growing_methods import (
    MAX_GROWING_METHOD_DAYS,
    EffectiveGrowingMethodSerializer,
    GrowingMethodListField,
    growing_method_representation,
)
from .seed_packages import SeedPackageSerializer
from .seed_rates import (
    EMPTY_SEED_RATE_UNIT_VALUES,
    PRE_CULTIVATION_SEED_RATE_UNITS,
    SEED_RATE_UNIT_REQUIRED,
    SEED_RATE_UNIT_UNSUPPORTED,
    SEED_RATE_VALUE_POSITIVE,
    _normalize_seed_rate_unit_value,
    _seed_rate_entry_error,
)
from .species_changes import SpeciesChangePointerSerializer
from .suppliers import (
    CropSupplierDataSerializer,
    SupplierSerializer,
    _is_empty_supplier_data_payload,
    _supplier_data_payload_has_information,
    _supplier_data_payload_has_supplier,
    build_supplier_candidate,
    save_supplier_candidate,
)
from .timing_windows import EffectiveTimingWindowSerializer, TimingWindowListField

# Sentinel so a resolved `None` is cached instead of re-queried per field.
_UNRESOLVED = object()
_REQUEST_LANGUAGE_CONTEXT_KEY = '_crop_request_language'


class MediaFileReferenceSerializer(serializers.Serializer):
    """Shape of ``CropSerializer.get_image_file`` (documents the schema only)."""

    id = serializers.IntegerField()
    storage_path = serializers.CharField()


class LibraryPinnedFieldsInvalid(APIException):
    """A write names locally pinned fields that cannot be pinned on this crop."""

    status_code = 400
    default_code = 'library_pin_field_not_allowed'

    def __init__(self, *, code: str, fields: Sequence[str]) -> None:
        super().__init__({
            'code': code,
            'detail': LibraryPinnedFieldsError.MESSAGES[code],
            'fields': sorted(fields),
        })


# The inheritable model fields whose API name differs from the model field name
# (distances are stored in meters and exposed in centimeters).
INHERITABLE_API_FIELD_NAMES = {
    'distance_within_row_m': 'distance_within_row_cm',
    'row_spacing_m': 'row_spacing_cm',
    'sowing_depth_m': 'sowing_depth_cm',
    'sowing_depth_max_m': 'sowing_depth_max_cm',
}

_SEED_RATE_UNIT_FIELDS = (
    'seed_rate_unit',
    'seed_rate_direct_unit',
    'seed_rate_pre_cultivation_unit',
)
CROP_TEXT_LIMITS = text_length_kwargs(
    notes=('notes',), texts=('germination_pretreatment', 'pests_diseases'),
)


def _normalized_seed_rate_unit_representation(raw_value: Any) -> Any:
    """Apply the same unit normalization the own-value representation uses."""
    if raw_value in EMPTY_SEED_RATE_UNIT_VALUES:
        return None
    return normalize_seed_rate_unit(raw_value) or raw_value


def _add_seed_rate_unit_constraint_error(
    errors: dict[str, str],
    error_field: str,
    method: str,
    value: object,
    unit: object,
) -> None:
    """Add a unit-specific seed-rate error for flat crop fields."""
    if value is None or not unit or error_field in errors:
        return
    entry_error = _seed_rate_entry_error(method, {'value': value, 'unit': unit})
    if entry_error:
        errors[error_field] = entry_error


# Serializer context flag for callers that never read the review flag (the
# spreadsheet import diff serializes one crop per row, #2762).
SKIP_SPECIES_REVIEW_CONTEXT = 'skip_library_species_review'


def serialized_siblings(serializer: serializers.BaseSerializer) -> list[Any]:
    """The rows a list serializer is serializing alongside ``serializer``'s object.

    Empty for a single object; lets a per-row field resolve a lookup for the
    whole page at once instead of once per row.
    """
    parent = serializer.parent
    if not isinstance(parent, serializers.ListSerializer) or parent.instance is None:
        return []
    rows = parent.instance
    # A Manager is not iterable; ListSerializer.to_representation calls .all() too.
    return list(rows.all() if isinstance(rows, models.manager.BaseManager) else rows)


class GrowthDurationAliasField(serializers.IntegerField):
    """``Crop.growth_duration_days``, read with the request's general-crop index."""

    def get_attribute(self, instance: Crop) -> int | None:
        index = self.parent._general_crop_index(instance)
        return getattr(
            instance, GROWTH_DURATION_FIELDS[default_growth_duration_type(instance, index)],
        )


class CropSerializer(MeasurementSerializerMixin, serializers.ModelSerializer):
    """Serializer for crop data with unit conversion and supplier helpers."""
    crop_display_name = serializers.SerializerMethodField(read_only=True)
    crop_display_language_code = serializers.SerializerMethodField(read_only=True)
    description_language_code = serializers.SerializerMethodField(read_only=True)
    specific_property_profile = serializers.CharField(
        source='crop_species.specific_property_profile', read_only=True, default='',
    )
    eppo_code = serializers.SerializerMethodField(
        read_only=True,
        help_text='Read-only EPPO code of the linked crop species, or empty string.',
    )
    crop_species_scientific_name = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Read-only scientific name of the linked crop species, or empty string. A client '
            'shows it, marked as derived, only while the effective botanical_name is empty; '
            'it is never stored on the crop.'
        ),
    )
    crop_species_translations = serializers.SerializerMethodField(read_only=True)
    crop_species_search_names = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Every name of the linked crop species (canonical, scientific, translations, '
            'synonyms, regional names) used by page search to find a crop under another '
            'name, e.g. "Paradeiser" for Tomate. Empty when no species is linked.'
        ),
    )
    variety = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        default='',
        help_text='Crop variety; blank or null for species-level general data'
    )
    display_color_override = serializers.CharField(
        required=False, allow_null=True, max_length=7,
        help_text='Project-local variety color. Null restores the general crop color.',
    )
    effective_display_color = serializers.SerializerMethodField()
    crop_family = PlantFamilyField()
    light_requirement = CropLightField(required=False)
    crop_family_display_name = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Name of this row\'s own crop_family in the request language, or null. '
            'Like crop_family itself it is the stored value; a linked Sorte resolves '
            'its family through effective_values.'
        ),
    )
    effective_rotation_break_years = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Rotation break a rotation check uses: the effective rotation_break_years, '
            'otherwise the default of the effective crop_family, otherwise null. Counts '
            'calendar years without the family on the same bed in between.'
        ),
    )
    distance_within_row_cm = CentimetersField(
        source='distance_within_row_m',
        required=False,
        allow_null=True,
        help_text='Distance within row in centimeters'
    )
    row_spacing_cm = CentimetersField(
        source='row_spacing_m',
        required=False,
        allow_null=True,
        help_text='Row spacing in centimeters'
    )
    sowing_depth_cm = CentimetersField(
        source='sowing_depth_m',
        required=False,
        allow_null=True,
        help_text=(
            'Sowing depth in centimeters, the lower bound of the range. Sent without '
            'sowing_depth_max_cm it is a single depth and sets both bounds.'
        ),
    )
    sowing_depth_max_cm = CentimetersField(
        source='sowing_depth_max_m',
        required=False,
        allow_null=True,
        help_text=(
            'Upper bound of the sowing depth in centimeters; '
            'equal to sowing_depth_cm for one depth'
        ),
    )
    
    image_file = serializers.SerializerMethodField()
    image_file_id = serializers.PrimaryKeyRelatedField(
        queryset=MediaFile.objects.all(),
        source='image_file',
        write_only=True,
        required=False,
        allow_null=True,
    )

    supplier = SupplierSerializer(read_only=True)
    supplier_id = serializers.PrimaryKeyRelatedField(
        queryset=Supplier.objects.all(),
        source='supplier',
        write_only=True,
        required=False,
        allow_null=True,
        help_text=(
            'Deprecated: retired legacy supplier reference, accepted for old clients. '
            'It does not change selected_seed_demand_supplier.'
        ),
    )
    supplier_name = serializers.CharField(
        write_only=True,
        required=False,
        allow_blank=True,
        allow_null=True,
        help_text=(
            'Deprecated: legacy supplier name for get-or-create, accepted for old '
            'clients. It does not change selected_seed_demand_supplier.'
        ),
    )

    origin_type = serializers.CharField(read_only=True)
    growth_duration_days = GrowthDurationAliasField(
        required=False,
        allow_null=True,
        max_value=MAX_GROWING_METHOD_DAYS,
        help_text=(
            'Alias for the growth duration of the crop\'s only or default cultivation type '
            '(the first of cultivation_types); a write leaves the other type\'s duration alone. '
            'Prefer growth_duration_pre_cultivation_days (days from planting) and '
            'growth_duration_direct_sowing_days (days from sowing).'
        ),
    )
    seed_rate_value = serializers.FloatField(
        required=False,
        allow_null=True,
        help_text='Seed rate value (per m², per meter, or per plant, depending on unit)'
    )
    seed_rate_unit = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        help_text="Unit for seed rate (e.g. 'g/m²', 'seeds/m', 'seeds_per_plant')"
    )
    cultivation_types = serializers.ListField(
        child=serializers.CharField(),
        required=False,
        allow_empty=True,
        allow_null=True,
        help_text=(
            "Allowed cultivation methods ('pre_cultivation', 'direct_sowing'). "
            'On a variety, omitting this field keeps an empty list inheriting '
            'from its general crop, and sending [] or null resets it to inherit. '
            "General crops default an empty list or null to ['pre_cultivation']."
        ),
    )
    seed_rate_by_cultivation = serializers.JSONField(required=False, allow_null=True)
    tags = serializers.ListField(
        child=serializers.CharField(allow_blank=True, max_length=200),
        required=False,
        max_length=100,
        help_text=(
            "The user's own tags. Names are trimmed, list markers and "
            'duplicates dropped, and a name the project already uses takes its spelling. '
            "An empty list on a Sorte means it uses its Kultur's tags."
        ),
    )
    sowing_calculation_safety_percent = serializers.FloatField(
        required=False,
        allow_null=True,
        min_value=0,
        help_text='Safety margin for seeding calculation in percent (0 or more)'
    )
    seed_rate_direct_value = serializers.FloatField(required=False, allow_null=True)
    seed_rate_direct_unit = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    sowing_calculation_safety_percent_direct = serializers.FloatField(
        required=False,
        allow_null=True,
        min_value=0,
    )
    seed_rate_pre_cultivation_value = serializers.FloatField(required=False, allow_null=True)
    seed_rate_pre_cultivation_unit = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
    )
    sowing_calculation_safety_percent_pre_cultivation = serializers.FloatField(
        required=False,
        allow_null=True,
        min_value=0,
    )
    seed_requirements = serializers.JSONField(
        required=False,
        help_text=(
            'Preferred agent-facing seed-rate object keyed by cultivation method. '
            'Example: {"pre_cultivation": {"value": 2, "unit": "seeds_per_plant"}}. '
            'This is a rate, not the total amount to buy.'
        ),
    )
    thousand_kernel_weight_g = LocalizedDecimalField(
        max_digits=6,
        decimal_places=2,
        required=False,
        allow_null=True,
        help_text='Weight of 1000 kernels in grams'
    )
    seeding_requirement = serializers.FloatField(
        required=False,
        allow_null=True,
        help_text='Total seeding requirement (g or seeds, depending on type)'
    )
    seeding_requirement_type = serializers.CharField(
        required=False,
        allow_blank=True,
        help_text="Type of seeding requirement (e.g. 'g', 'seeds')"
    )
    seed_packages = SeedPackageSerializer(many=True, required=False)
    timing_windows = TimingWindowListField(
        source='pending_timing_windows',
        required=False,
        help_text=(
            "The crop's own Anzucht, Direktsaat, Pflanzung and Ernte windows. A write "
            'replaces the whole list. Project data only: never published to or synced '
            "with the crop library. A Sorte without own windows of a kind uses its Kultur's "
            '(see effective_timing_windows).'
        ),
    )
    effective_timing_windows = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'The windows this crop plans with: per kind its own, otherwise (for a Sorte) '
            "its general Kultur's, flagged inherited."
        ),
    )
    growing_methods = GrowingMethodListField(
        source='pending_growing_methods',
        required=False,
        help_text=(
            "The crop's own named growing methods (#2912), each with a cultivation type, its "
            'own windows and optional durations and spacing that replace the crop values for '
            'plans that choose it. A write replaces the whole list; an item with the id of an '
            'existing method updates it. A variety has none and offers its general crop\'s '
            '(see effective_growing_methods). Project data only: never published to or synced '
            'with the crop library.'
        ),
    )
    effective_growing_methods = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'The growing methods a plan of this crop can choose: its own, or for a '
            "variety its general Kultur's, flagged inherited."
        ),
    )
    sowing_months = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Months (1-12) of the current year that one of the effective Anzucht or '
            'Direktsaat windows overlaps, whatever its growing environment, including the '
            'windows of the growing methods it offers; week windows are resolved in the '
            'current year.'
        ),
    )
    sowing_months_by_environment = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Per growing environment (open_field, polytunnel, greenhouse), the months of '
            'sowing_months that apply there: per kind the windows limited to that '
            'environment, otherwise the general ones, as the planting-plan hints resolve them.'
        ),
    )
    supplier_data = serializers.SerializerMethodField()
    supplier_data_input = serializers.ListField(
        child=serializers.DictField(),
        write_only=True,
        required=False,
    )
    copy_values_to_crop = serializers.BooleanField(
        write_only=True,
        required=False,
        default=False,
        help_text=(
            'When creating a variety, also fill currently empty timing, '
            'yield, and seed fields on its general crop from the variety values.'
        ),
    )

    link_public_crop = serializers.PrimaryKeyRelatedField(
        queryset=PublicCrop.objects.filter(status=PublicCrop.STATUS_PUBLISHED),
        write_only=True,
        required=False,
        allow_null=True,
        help_text=(
            'Create only: link the new crop to this published library entry in '
            'the same transaction, with the same baseline rules as '
            '`link-public-crop`. The submitted values are the user\'s per-field '
            'decision; any remaining difference counts as a local change.'
        ),
    )

    plants_per_m2 = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        read_only=True,
        help_text=(
            'Calculated plants per square meter from the effective spacing — a Sorte '
            'without its own spacing uses the general Kultur\'s (read-only)'
        ),
    )
    general_crop = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'ID of the general Kultur this Sorte belongs to and inherits unset '
            'field values from, or null.'
        ),
    )
    inherited_fields = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Fields whose effective value comes from the general Kultur, not from this row.'
        ),
    )
    effective_values = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Effective value per inheritable field: this row\'s own value when set, '
            'otherwise the general Kultur\'s. Empty when there is no general Kultur '
            'to inherit from, in which case the raw fields already are the effective values.'
        ),
    )
    library_pinned_fields = serializers.ListField(
        child=serializers.CharField(),
        required=False,
        help_text=(
            'Model field names (e.g. growth_duration_days, distance_within_row_m) this '
            'linked crop keeps locally: they stay out of every library diff, pull and '
            'push. Only fields from library_pinnable_fields; a field without a value '
            'cannot be pinned, and clearing a pinned field releases the pin. Rejected '
            'with 400 library_pin_requires_link / library_pin_field_not_allowed / '
            'library_pin_field_empty.'
        ),
    )
    library_pinnable_fields = serializers.SerializerMethodField(
        help_text='Fields this crop may pin (empty while it is not linked to a library entry).',
    )
    library_pinned_values = serializers.SerializerMethodField(
        help_text=(
            "The linked entry's current value per pinned field (model units), shown "
            'passively next to the local value.'
        ),
    )
    owned_public_crop_id = serializers.SerializerMethodField()
    owned_public_crop_role = serializers.SerializerMethodField()
    public_update_available = serializers.SerializerMethodField()
    public_update_rejected = serializers.SerializerMethodField()
    library_species_review = serializers.SerializerMethodField(
        help_text=(
            'The library moved or withdrew the linked entry in a crop species change and the '
            'project has not decided yet; the crop species review lists it (#2762).'
        ),
    )
    public_publish_blocked_reason = serializers.SerializerMethodField()
    public_not_accepted_count = serializers.SerializerMethodField(
        help_text=(
            'Number of values a moderator did not accept, when public_publish_blocked_reason '
            'is values_not_accepted; otherwise 0.'
        ),
    )
    public_crop_species_pending = serializers.SerializerMethodField()
    public_change_proposal_pending = serializers.SerializerMethodField()
    public_change_proposal_has_updates = serializers.SerializerMethodField()
    source_public_crop_status = serializers.SerializerMethodField()
    source_public_crop_replaced_by = serializers.SerializerMethodField(
        help_text=(
            'Where the linked library entry went when a committed crop species change '
            'withdrew it (split, merge or swap, #2762): the change and its output species. '
            'Null otherwise.'
        ),
    )
    source_public_crop_title = serializers.SerializerMethodField()
    source_public_crop_original_language = serializers.SerializerMethodField()
    can_unlink_public_crop = serializers.SerializerMethodField()
    can_republish_public_crop = serializers.SerializerMethodField()
    unlink_public_crop_blocked_reason = serializers.SerializerMethodField()

    # Per-row values while `to_representation` serializes a row (see `_row_value`).
    _row_cache: dict[tuple[str, int | None], Any] | None = None

    @extend_schema_field(MediaFileReferenceSerializer(allow_null=True))
    def get_image_file(self, obj: Crop) -> dict[str, Any] | None:
        if not obj.image_file_id:
            return None
        return {
            'id': obj.image_file_id,
            'storage_path': obj.image_file.storage_path,
        }

    def _get_supplier_data_serializer(self) -> serializers.BaseSerializer:
        serializer = getattr(self, '_supplier_data_serializer', None)
        if serializer is None:
            serializer = CropSupplierDataSerializer(many=True)
            self._supplier_data_serializer = serializer
        return serializer

    @extend_schema_field(CropSupplierDataSerializer(many=True))
    def get_supplier_data(self, obj: Crop) -> list[dict[str, Any]]:
        rows = obj.supplier_data.all()
        if not rows:
            return []
        return self._get_supplier_data_serializer().to_representation(rows)

    creation_origin = serializers.SerializerMethodField()
    effective_planning_type = serializers.SerializerMethodField(
        help_text=(
            'The default planning type new plans of this crop start with: the own value, '
            "else the general crop's, else single_cycle (#2395)."
        ),
    )

    @extend_schema_field(serializers.ChoiceField(choices=Crop.PLANNING_TYPE_CHOICES))
    def get_effective_planning_type(self, obj: Crop) -> str:
        return resolve_crop_planning_type(obj, self._general_crop_index(obj))

    @extend_schema_field(serializers.CharField(allow_null=True))
    def get_creation_origin(self, obj: Crop) -> str | None:
        if obj.creation_origin is None and getattr(obj, '_recorded_file_import', False):
            return Crop.CREATION_FILE_IMPORT
        return obj.creation_origin

    class Meta:
        model = Crop
        fields = '__all__'
        # `project` is assigned server-side from the active project on create
        # (see CropViewSet.perform_create) and must never be settable by the
        # client, otherwise a member could reassign a record to another project
        # via update and inject data across tenant boundaries.
        # `derived_from_public_crop` is provenance: set server-side from the
        # library link a crop is created or linked with, never by a client.
        # `library_species_kept` is written only by the crop species review (#2762).
        # `deleted_at` changes only through delete/undelete, so a write-scope
        # API token cannot soft-delete a crop without the delete scope (#1252).
        # The library link markers are server-owned: derived from
        # `source_public_crop` on a write (`derive_written_link_markers`) and
        # otherwise set by the link and sync services (#1252).
        read_only_fields = [
            'project', 'derived_from_public_crop', 'library_species_kept', 'deleted_at',
            'source_public_version', 'rejected_public_version', 'is_modified_from_source',
            'notes_language_code',
        ]
        # Longer durations overflow the plan date calculations; the growing
        # methods' limit (#1252).
        extra_kwargs = {
            **{name: {'max_value': MAX_GROWING_METHOD_DAYS} for name in CROP_DURATION_FIELDS},
            **CROP_TEXT_LIMITS,
        }

    def get_fields(self) -> dict[str, serializers.Field]:
        fields = super().get_fields()
        keep_stored_values(fields, (*CROP_DURATION_FIELDS, *CROP_TEXT_LIMITS))
        source_field = fields.get('source_public_crop')
        if source_field is not None and not source_field.read_only:
            source_field.queryset = self._linkable_public_crops()
        return fields

    def _linkable_public_crops(self) -> models.QuerySet[PublicCrop]:
        """Library entries a crop may name as `source_public_crop` (#1252).

        Published entries, the crop's current link and entries the project
        already links to (a first variety's new general crop copies its link).
        Any other entry reads as nonexistent, so an unpublished entry's title
        and status never reach a project that could not see it.
        """
        visible = models.Q(status=PublicCrop.STATUS_PUBLISHED)
        project = _resolve_active_project_from_serializer(self)
        if project is not None:
            visible |= models.Q(
                pk__in=Crop.all_objects.filter(
                    project=project, source_public_crop__isnull=False,
                ).values('source_public_crop'),
            )
        current_link = getattr(self.instance, 'source_public_crop_id', None)
        if current_link is not None:
            visible |= models.Q(pk=current_link)
        return PublicCrop.objects.filter(visible)

    def _request_language(self) -> str:
        """The request's content language, resolved once per serializer context (#3012)."""
        request = self.context.get('request')
        if request is None:
            return DEFAULT_LANGUAGE_CODE
        language = self.context.get(_REQUEST_LANGUAGE_CONTEXT_KEY)
        if language is None:
            language = resolve_request_language(request)
            self.context[_REQUEST_LANGUAGE_CONTEXT_KEY] = language
        return language

    def _request_region(self) -> str:
        request = self.context.get('request')
        active_project = getattr(request, 'active_project', None) if request is not None else None
        if active_project is None:
            active_project = _resolve_active_project_from_serializer(self)
        return getattr(active_project, 'region', '') if active_project is not None else ''

    def _get_crop_species(self, obj: Crop) -> CropSpecies | None:
        if obj.crop_species_id:
            return obj.crop_species
        return None

    def _row_value(self, key: str, obj: Crop, compute: Callable[[], Any]) -> Any:
        """``compute()`` for ``obj``, once per row while ``to_representation`` serializes it.

        Several fields derive from the same per-row value (#3012). The cache is
        reset for every row and dropped after it, so a value never outlives its
        row; keyed by ``obj`` too, so a value computed for another crop during
        the row is never mistaken for this one's.
        """
        row_cache = self._row_cache
        if row_cache is None:
            return compute()
        cache_key = (key, obj.pk)
        if cache_key not in row_cache:
            # Written to the local dict: a nested representation may reset the attribute.
            row_cache[cache_key] = compute()
        return row_cache[cache_key]

    def _get_localized_crop_name(self, obj: Crop) -> tuple[str | None, str]:
        return self._row_value('localized_crop_name', obj, lambda: resolve_crop_display_name(
            obj, self._request_language(), self._request_region(),
        ))

    def get_crop_display_name(self, obj: Crop) -> str | None:
        return self._get_localized_crop_name(obj)[0]

    def get_crop_display_language_code(self, obj: Crop) -> str:
        return self._get_localized_crop_name(obj)[1]

    def get_description_language_code(self, obj: Crop) -> str | None:
        # Read the language stored on the crop itself (#3069); never derive it
        # from the library entry's original language, which mislabels user notes
        # and imported translations.
        if not (obj.notes or '').strip() or 'notes' in get_library_pinned_fields(obj):
            return None
        # The marker stays set after a moderator accepted the change (#3389),
        # so ask whether these are the notes the library holds for this crop.
        if (
            obj.is_modified_from_source
            and not is_synced_library_note(self._with_library_indexes(obj))
        ):
            return None
        return obj.notes_language_code or None

    def get_eppo_code(self, obj: Crop) -> str:
        species = self._get_crop_species(obj)
        return species.eppo_code if species is not None else ''

    def get_crop_species_scientific_name(self, obj: Crop) -> str:
        species = self._get_crop_species(obj)
        return taxonomy_botanical_name_fallback(species, None) if species is not None else ''

    def get_crop_species_translations(self, obj: Crop) -> dict[str, str]:
        species = self._get_crop_species(obj)
        if species is None:
            return {}
        return species.translations_by_language()

    def get_crop_species_search_names(self, obj: Crop) -> list[str]:
        species = self._get_crop_species(obj)
        if species is None:
            return []
        return species.search_names()

    def _general_crop_index(self, obj: Crop) -> GeneralCropIndex:
        """The active project's general Kulturen, built once per request.

        A list response would otherwise cost one sibling lookup per Sorte; the
        index turns that into a single query for the whole page.
        """
        cache = self.context.setdefault('_general_crop_index_by_project', {})
        if obj.project_id not in cache:
            cache[obj.project_id] = build_general_crop_index(obj.project_id)
        return cache[obj.project_id]

    def _with_library_indexes(self, obj: Crop) -> Crop:
        """``obj`` with the project's neighbour relations attached, loaded once per request.

        The library comparisons below include a Kultur's neighbours, the
        entries' earlier versions and the moderators' decisions; each index is
        only queried when one of them gets that far.
        """
        cache = self.context.setdefault('_companion_relation_index_by_project', {})
        if obj.project_id not in cache:
            cache[obj.project_id] = CompanionRelationIndex(obj.project_id)
        sync_index = self.context.setdefault(
            '_library_sync_index', LibrarySyncIndex(lambda: serialized_siblings(self)),
        )
        attach_library_sync_index(obj, sync_index)
        return attach_relation_index(obj, cache[obj.project_id])

    def _resolve_general_crop(self, obj: Crop) -> Crop | None:
        cached = getattr(obj, '_serialized_general_crop', _UNRESOLVED)
        if cached is not _UNRESOLVED:
            return cached
        resolved = get_general_crop(obj, self._general_crop_index(obj))
        obj._serialized_general_crop = resolved
        return resolved

    def _inherited_values(self, obj: Crop) -> dict[str, Any]:
        """Inherited values keyed by model field name (see the resolver service)."""
        cached = getattr(obj, '_serialized_inherited_values', None)
        if cached is not None:
            return cached
        if self._resolve_general_crop(obj) is None:
            resolved: dict[str, Any] = {}
        else:
            resolved = build_inherited_crop_values(obj, self._general_crop_index(obj))
        obj._serialized_inherited_values = resolved
        return resolved

    def _api_representation(self, model_field: str, value: Any) -> Any:
        """Render a raw model value the way this serializer renders the own value."""
        api_field = INHERITABLE_API_FIELD_NAMES.get(model_field, model_field)
        if value is None:
            return None
        representation = self.fields[api_field].to_representation(value)
        if api_field in _SEED_RATE_UNIT_FIELDS:
            return _normalized_seed_rate_unit_representation(representation)
        return representation

    def _timing_window_index(self, obj: Crop) -> TimingWindowIndex:
        """Every timing window of the crop's project, loaded once per request."""
        cache = self.context.setdefault('_timing_window_index_by_project', {})
        if obj.project_id not in cache:
            cache[obj.project_id] = load_timing_window_index(project_id=obj.project_id)
        return cache[obj.project_id]

    def own_timing_windows(self, obj: Crop) -> list[dict[str, Any]]:
        return [window.as_dict() for window in self._timing_window_index(obj).get(obj.pk, [])]

    def _growing_method_index(
        self, obj: Crop,
    ) -> tuple[GrowingMethodIndex, MethodTimingWindowIndex]:
        """Every growing method of the crop's project and their windows, loaded once per request."""
        cache = self.context.setdefault('_growing_method_index_by_project', {})
        if obj.project_id not in cache:
            methods = load_growing_method_index(project_id=obj.project_id)
            windows = load_method_timing_window_index(
                method.pk for crop_methods in methods.values() for method in crop_methods
            )
            cache[obj.project_id] = (methods, windows)
        return cache[obj.project_id]

    def _offered_growing_methods(self, obj: Crop) -> list[tuple[CropGrowingMethod, bool]]:
        return self._row_value(
            'offered_growing_methods', obj, lambda: self._find_offered_growing_methods(obj),
        )

    def _find_offered_growing_methods(self, obj: Crop) -> list[tuple[CropGrowingMethod, bool]]:
        owner = offering_crop(obj, self._general_crop_index(obj))
        if owner is None:
            return []
        methods, _windows = self._growing_method_index(obj)
        return [(method, owner.pk != obj.pk) for method in methods.get(owner.pk, [])]

    def own_growing_methods(self, obj: Crop) -> list[dict[str, Any]]:
        methods, windows = self._growing_method_index(obj)
        return [
            growing_method_representation(method, windows.get(method.pk, []))
            for method in methods.get(obj.pk, [])
        ]

    @extend_schema_field(EffectiveGrowingMethodSerializer(many=True))
    def get_effective_growing_methods(self, obj: Crop) -> list[dict[str, Any]]:
        _methods, windows = self._growing_method_index(obj)
        return [
            {
                **growing_method_representation(method, windows.get(method.pk, [])),
                'inherited': inherited,
            }
            for method, inherited in self._offered_growing_methods(obj)
        ]

    def _effective_timing_windows(self, obj: Crop) -> list[tuple[TimingWindow, bool]]:
        return self._row_value(
            'effective_timing_windows', obj, lambda: resolve_effective_timing_windows(
                obj, self._timing_window_index(obj), self._general_crop_index(obj),
            ),
        )

    @extend_schema_field(EffectiveTimingWindowSerializer(many=True))
    def get_effective_timing_windows(self, obj: Crop) -> list[dict[str, Any]]:
        return [
            {**window.as_dict(), 'inherited': inherited}
            for window, inherited in self._effective_timing_windows(obj)
        ]

    @extend_schema_field(serializers.ListField(child=serializers.IntegerField(min_value=1, max_value=12)))
    def get_sowing_months(self, obj: Crop) -> list[int]:
        year = timezone.localdate().year
        return sorted({
            month for windows in self._sowing_window_sets(obj)
            for month in months_covered(windows, year)
        })

    @extend_schema_field(serializers.DictField(
        child=serializers.ListField(child=serializers.IntegerField(min_value=1, max_value=12)),
    ))
    def get_sowing_months_by_environment(self, obj: Crop) -> dict[str, list[int]]:
        window_sets = self._sowing_window_sets(obj)
        year = timezone.localdate().year
        return {
            environment: sorted({
                month for windows in window_sets
                for month in months_covered(applicable_windows(windows, environment), year)
            })
            for environment in TIMING_WINDOW_ENVIRONMENTS
        }

    def _sowing_window_sets(self, obj: Crop) -> list[list[TimingWindow]]:
        """The sowing windows of the crop itself and of each growing method it offers.

        Each set resolves applicability on its own, as a plan with or without
        that method would. A method contributes only the window kinds of its
        cultivation type, so a stale window of another kind never moves the
        sowing-month filter. Both sowing-month fields read it, so it is kept
        for the row being serialized (#3012).
        """
        return self._row_value(
            'sowing_window_sets', obj, lambda: self._build_sowing_window_sets(obj),
        )

    def _build_sowing_window_sets(self, obj: Crop) -> list[list[TimingWindow]]:
        crop_windows = [window for window, _inherited in self._effective_timing_windows(obj)]
        _methods, method_windows = self._growing_method_index(obj)
        window_sets = [crop_windows] + [
            method_timing_windows(crop_windows, [
                window for window in method_windows.get(method.pk, [])
                if window.kind in METHOD_WINDOW_KINDS.get(method.cultivation_type, ())
            ])
            for method, _inherited in self._offered_growing_methods(obj)
        ]
        return [
            [window for window in windows if window.kind in SOWING_KINDS]
            for windows in window_sets
        ]

    def get_crop_family_display_name(self, obj: Crop) -> str | None:
        return plant_family_display_name(self.context, obj.crop_family_id)

    def get_effective_rotation_break_years(self, obj: Crop) -> int | None:
        return resolve_effective_rotation_break_years(
            obj,
            self._general_crop_index(obj),
            plant_family_default_breaks(self.context),
        )

    def get_general_crop(self, obj: Crop) -> int | None:
        general_crop = self._resolve_general_crop(obj)
        return general_crop.pk if general_crop else None

    def get_effective_display_color(self, obj: Crop) -> str:
        return resolve_crop_display_color(obj, self._general_crop_index(obj))

    def get_inherited_fields(self, obj: Crop) -> list[str]:
        return [
            INHERITABLE_API_FIELD_NAMES.get(model_field, model_field)
            for model_field in CROP_INHERITABLE_FIELDS
            if model_field in self._inherited_values(obj)
        ]

    def get_effective_values(self, obj: Crop) -> dict[str, Any]:
        if self._resolve_general_crop(obj) is None:
            return {}
        effective = build_effective_crop_values(obj, self._general_crop_index(obj))
        return {
            INHERITABLE_API_FIELD_NAMES.get(model_field, model_field): self._api_representation(
                model_field, value,
            )
            for model_field, value in effective.items()
        }
    
    def _resolve_owned_public_crop(self, obj: Crop) -> PublicCrop | None:
        """The published public-library entry the requesting user may act on for this crop."""
        cached = getattr(obj, '_resolved_owned_public_crop', _UNRESOLVED)
        if cached is not _UNRESOLVED:
            return cached

        resolved = self._query_owned_public_crop(obj)
        obj._resolved_owned_public_crop = resolved
        return resolved

    def _query_owned_public_crop(self, obj: Crop) -> PublicCrop | None:
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not user or not user.is_authenticated:
            return None

        if obj.source_public_crop_id:
            source_public = obj.source_public_crop
            if (
                source_public
                and source_public.status == PublicCrop.STATUS_PUBLISHED
                and (
                    source_public.created_by_id == user.id
                    or self._can_moderate_public_crops(user)
                )
            ):
                return source_public
            return None

        prefetched = getattr(obj, '_prefetched_owned_public_crops', None)
        if prefetched is not None:
            if prefetched:
                return prefetched[0]
            return self._resolve_owned_general_public_crop(obj, user)

        linked_public = PublicCrop.objects.filter(
            source_project_crop=obj,
            status=PublicCrop.STATUS_PUBLISHED,
        )
        if not self._can_moderate_public_crops(user):
            linked_public = linked_public.filter(created_by=user)
        resolved = linked_public.order_by('-updated_at', '-id').first()
        if resolved is not None:
            return resolved
        return self._resolve_owned_general_public_crop(obj, user)

    def _resolve_owned_general_public_crop(self, obj: Crop, user) -> PublicCrop | None:
        """A user's species-level public entry can belong to another source project.

        Publishing a Sorte does not overwrite an existing general public entry.
        When that entry is already the user's own entry from a different
        project, the current project's general Kultur should still act on that
        public Kultur instead of offering a duplicate publication.
        """
        if not obj.crop_species_id or (obj.variety or '').strip():
            return None

        cache = self.context.setdefault('_owned_general_public_crop_index_by_project_user', {})
        cache_key = (obj.project_id, user.id)
        if cache_key not in cache:
            general_row_filter = (
                models.Q(variety_normalized__isnull=True)
                | models.Q(variety_normalized='')
            )
            species_ids = (
                Crop.objects
                .filter(general_row_filter, project_id=obj.project_id, crop_species__isnull=False)
                .values_list('crop_species_id', flat=True)
                .distinct()
            )
            index: dict[int, PublicCrop] = {}
            public_rows = (
                PublicCrop.objects
                .filter(
                    general_row_filter,
                    crop_species_id__in=species_ids,
                    created_by=user,
                    status=PublicCrop.STATUS_PUBLISHED,
                )
                .select_related('crop_species')
                .order_by('crop_species_id', '-updated_at', '-id')
            )
            for public_crop in public_rows:
                index.setdefault(public_crop.crop_species_id, public_crop)
            cache[cache_key] = index
        return cache[cache_key].get(obj.crop_species_id)

    def get_owned_public_crop_id(self, obj: Crop) -> int | None:
        public_crop = self._resolve_owned_public_crop(obj)
        return public_crop.id if public_crop else None

    def get_owned_public_crop_role(self, obj: Crop) -> str | None:
        """How the requesting user relates to the linked public entry.

        `contributor` means they published it themselves and can withdraw it
        without a reason; `moderator` means removing it is a moderation action
        that requires a structured reason.
        """
        public_crop = self._resolve_owned_public_crop(obj)
        if public_crop is None:
            return None
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if is_public_crop_contributor(public_crop=public_crop, user=user):
            return 'contributor'
        return 'moderator'

    def get_public_update_available(self, obj: Crop) -> bool:
        """Whether an undecided library update should be announced for this crop.

        Reads the already `select_related`ed `source_public_crop`, so the
        flag costs no extra query per row. The field-level preview behind it
        lives on the `public-update` detail endpoint and is only fetched when
        the user opens it. A version the user rejected is excluded here — the
        notice is gone, but `public_update_rejected` keeps the divergence
        visible so the diff stays reachable.
        """
        return has_open_public_crop_update(
            self._with_library_indexes(obj), self._general_crop_index(obj),
        )

    def get_public_update_rejected(self, obj: Crop) -> bool:
        """Whether the pending library version was explicitly declined by the user."""
        return is_public_crop_update_rejected(
            self._with_library_indexes(obj), self._general_crop_index(obj),
        )

    def get_library_species_review(self, obj: Crop) -> bool:
        """Whether the crop waits in the project's crop species review, built once per request."""
        if (
            not obj.source_public_crop_id or not obj.crop_species_id
            or self.context.get(SKIP_SPECIES_REVIEW_CONTEXT)
        ):
            return False
        cache = self.context.setdefault('_species_review_crop_ids_by_project', {})
        if obj.project_id not in cache:
            cache[obj.project_id] = species_review_crop_ids(obj.project_id)
        return obj.pk in cache[obj.project_id]

    def get_public_crop_species_pending(self, obj: Crop) -> bool:
        """Whether this crop's own public entry sits under an unreviewed species.

        True only while a moderator has not decided on the species proposal:
        the publication is real but provisional, which the crop detail
        marks with a "proposal under review" chip.
        """
        public_crop = self._resolve_owned_public_crop(obj)
        species = public_crop.crop_species if public_crop else None
        return bool(species and species.is_pending)

    def _resolve_pending_edit_target(
        self, obj: Crop,
    ) -> tuple[PublicCrop | None, dict[str, Any] | None]:
        """Return (target_public_crop, merged_proposed_data) when user has a pending edit."""
        candidates: list[tuple[int, PublicCrop]] = []
        if obj.source_public_crop_id:
            candidates.append((obj.source_public_crop_id, obj.source_public_crop))
        owned = self._resolve_owned_public_crop(obj)
        if owned is not None and owned.id != obj.source_public_crop_id:
            candidates.append((owned.id, owned))
        if not candidates:
            return None, None
        edit_by_entry, _draft_by_crop = self._pending_user_proposals()
        for entry_id, target in candidates:
            if entry_id in edit_by_entry:
                return target, edit_by_entry[entry_id]
        return None, None

    def get_public_change_proposal_pending(self, obj: Crop) -> bool:
        """Whether the user's own edit or new-publish proposal for this crop awaits review."""
        target, _proposed = self._resolve_pending_edit_target(obj)
        if target is not None:
            return True
        if obj.source_public_crop_id or self._resolve_owned_public_crop(obj) is not None:
            return False
        annotated = getattr(obj, '_has_pending_new_publish', None)
        if annotated is not None:
            return bool(annotated)
        _edit_by_entry, draft_by_crop = self._pending_user_proposals()
        return obj.pk in draft_by_crop

    def _has_unsubmitted_edit_changes(
        self, obj: Crop, target: PublicCrop, proposed_data: dict[str, Any],
    ) -> bool:
        from farm.services.crop_inheritance import is_unset_crop_value
        from farm.services.public_crop_sync_state import not_accepted_values
        from farm.services.public_crop_values import json_safe, same_snapshot_value
        from farm.services.public_crops import (
            PUBLIC_CROP_EDITABLE_FIELDS,
            VARIETY_ONLY_COPY_FIELDS,
            is_species_level_entry,
            public_crop_field_changes,
        )

        changes = public_crop_field_changes(
            self._with_library_indexes(obj),
            target,
            index=self._general_crop_index(obj),
            include_pinned=False,
        )
        not_accepted = not_accepted_values(obj, target, changes)
        species_level = is_species_level_entry(target)
        for field, local_value, _public_value in changes:
            if field in not_accepted:
                continue
            if field not in PUBLIC_CROP_EDITABLE_FIELDS or field in {'name', 'variety'}:
                continue
            if species_level and field in VARIETY_ONLY_COPY_FIELDS:
                continue
            if is_unset_crop_value(local_value):
                continue
            if field not in proposed_data or not same_snapshot_value(
                json_safe(local_value), proposed_data.get(field), field=field,
            ):
                return True
        return False

    def get_public_change_proposal_has_updates(self, obj: Crop) -> bool:
        """Whether the crop has newer local changes beyond its active pending proposal (#2416)."""
        target, proposed_data = self._resolve_pending_edit_target(obj)
        if target is not None and proposed_data is not None:
            return self._has_unsubmitted_edit_changes(obj, target, proposed_data)
        if obj.source_public_crop_id or self._resolve_owned_public_crop(obj) is not None:
            return False
        if getattr(obj, '_has_pending_new_publish', None) is False:
            return False
        _edit_by_entry, draft_by_crop = self._pending_user_proposals()
        draft_updated_at = draft_by_crop.get(obj.pk)
        return bool(draft_updated_at and obj.updated_at and obj.updated_at > draft_updated_at)

    @staticmethod
    def _record_pending_proposal_row(
        row: dict[str, Any],
        edit_by_entry: dict[int, dict[str, Any]],
        draft_by_crop: dict[int, Any],
    ) -> None:
        data = row['proposed_data'] if isinstance(row['proposed_data'], dict) else {}
        if row['kind'] == PublicCropChangeProposal.KIND_EDIT:
            if '_restore_version' in data:
                return
            merged = edit_by_entry.setdefault(row['public_crop_id'], {})
            for key, value in data.items():
                if not str(key).startswith('_'):
                    merged[key] = value
            return
        if row['kind'] == PublicCropChangeProposal.KIND_NEW_PUBLISH:
            crop_id = row['source_crop_id']
            if crop_id is None:
                raw_id = data.get('_source_crop_id')
                if isinstance(raw_id, int) and not isinstance(raw_id, bool):
                    crop_id = raw_id
            if crop_id is not None:
                draft_by_crop[crop_id] = row['updated_at']

    def _pending_user_proposals(
        self,
    ) -> tuple[dict[int, dict[str, Any]], dict[int, Any]]:
        """User's pending edit & new-publish proposals — one query per request."""
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if user is None or not user.is_authenticated:
            return {}, {}
        cache_attribute = '_pending_user_proposals'
        cached = getattr(request, cache_attribute, None)
        if cached is None:
            edit_by_entry: dict[int, dict[str, Any]] = {}
            draft_by_crop: dict[int, Any] = {}
            rows = (
                PublicCropChangeProposal.objects
                .filter(
                    proposed_by=user,
                    status=PublicCropChangeProposal.STATUS_PENDING,
                )
                .order_by('created_at', 'id')
                .values('public_crop_id', 'source_crop_id', 'kind', 'proposed_data', 'updated_at')
            )
            for row in rows:
                self._record_pending_proposal_row(row, edit_by_entry, draft_by_crop)
            cached = (edit_by_entry, draft_by_crop)
            setattr(request, cache_attribute, cached)
        return cached

    def get_public_publish_blocked_reason(self, obj: Crop) -> str | None:
        """Why publishing/updating the public entry from this copy is blocked, if it is."""
        cached = getattr(obj, '_resolved_publish_block', _UNRESOLVED)
        if cached is _UNRESOLVED:
            cached = obj._resolved_publish_block = resolve_public_publish_block(
                self._with_library_indexes(obj),
                self._resolve_owned_public_crop(obj),
                self._general_crop_index(obj),
            )
        return cached

    def get_public_not_accepted_count(self, obj: Crop) -> int:
        if self.get_public_publish_blocked_reason(obj) != VALUES_NOT_ACCEPTED:
            return 0
        return not_accepted_value_count(
            self._with_library_indexes(obj), self._general_crop_index(obj),
        )

    def get_library_pinnable_fields(self, obj: Crop) -> list[str]:
        return library_pinnable_fields(obj) if obj.source_public_crop_id else []

    @extend_schema_field(serializers.DictField(child=serializers.JSONField()))
    def get_library_pinned_values(self, obj: Crop) -> dict[str, Any]:
        return library_pinned_public_values(self._with_library_indexes(obj))

    def get_source_public_crop_status(self, obj: Crop) -> str | None:
        """Lifecycle status of the linked entry, so the client never needs the
        public endpoint (404 for anything but ``published``) to describe the link."""
        return obj.source_public_crop.status if obj.source_public_crop_id else None

    @extend_schema_field(SpeciesChangePointerSerializer(allow_null=True))
    def get_source_public_crop_replaced_by(self, obj: Crop) -> dict[str, Any] | None:
        if not obj.source_public_crop_id:
            return None
        return cached_species_change_pointer(
            self.context,
            obj.source_public_crop,
            batch=lambda: (
                sibling.source_public_crop
                for sibling in serialized_siblings(self)
                if sibling.source_public_crop_id
            ),
            language_code=self._request_language(),
        )

    def get_source_public_crop_title(self, obj: Crop) -> str | None:
        """Localized display name (Kultur, or "Kultur (Sorte)") of the linked entry."""
        if not obj.source_public_crop_id:
            return None
        return (
            format_public_crop_label(
                obj.source_public_crop,
                self._request_language(),
                self._request_region(),
            )
            or None
        )

    def get_source_public_crop_original_language(self, obj: Crop) -> str | None:
        """The linked entry's own original language, so a republish (see
        `can_republish_public_crop`) can keep it instead of guessing from the
        current UI language, which would mistag an entry published in a
        different language than the one the contributor is now browsing in."""
        if not obj.source_public_crop_id:
            return None
        return obj.source_public_crop.original_language_code or None

    def _unlink_block(self, obj: Crop) -> str | None:
        # Read by both get_can_unlink_public_crop and
        # get_unlink_public_crop_blocked_reason, so cache it on the row like
        # _resolve_owned_public_crop above.
        cached = getattr(obj, '_resolved_unlink_block', _UNRESOLVED)
        if cached is not _UNRESOLVED:
            return cached
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        resolved = resolve_public_crop_unlink_block(obj, user if user and user.is_authenticated else None)
        obj._resolved_unlink_block = resolved
        return resolved

    def get_can_unlink_public_crop(self, obj: Crop) -> bool:
        """Same predicate as the ``unlink-public-crop`` endpoint."""
        return self._unlink_block(obj) is None

    def get_can_republish_public_crop(self, obj: Crop) -> bool:
        """Same predicate as the publish guard, minus the guard's extra "and the resolved
        update target is actually this entry" narrowing: that target only comes from
        `find_owned_public_crop_for_update`, a write-time lookup that costs a query and
        has no list-safe, per-request-cached equivalent here (`_resolve_owned_public_crop`
        only resolves *published* entries, never a withdrawn one). The gap this leaves is
        the same one every other field on this serializer already accepts for the same
        reason — see `get_public_publish_blocked_reason`."""
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        return can_republish_withdrawn_entry(obj, user if user and user.is_authenticated else None)

    def get_unlink_public_crop_blocked_reason(self, obj: Crop) -> str | None:
        """Error code the endpoint would answer with (``crop_not_linked`` / ``crop_link_owned``)."""
        return self._unlink_block(obj)

    def _can_moderate_public_crops(self, user) -> bool:
        request = self.context.get('request')
        if request is None:
            return is_public_library_moderator(user)
        cache_attribute = '_can_moderate_public_crops'
        cached = getattr(request, cache_attribute, None)
        if cached is None:
            cached = is_public_library_moderator(user)
            setattr(request, cache_attribute, cached)
        return cached

    def to_representation(self, instance):
        self._row_cache = {}
        try:
            data = super().to_representation(instance)
        finally:
            self._row_cache = None
        general_crops = self._general_crop_index(instance)
        data['display_color_override'] = (
            instance.display_color or None if is_variety_crop(instance) else None
        )
        for field_name in _SEED_RATE_UNIT_FIELDS:
            data[field_name] = _normalized_seed_rate_unit_representation(data.get(field_name))
        data['seed_requirements'] = self._build_seed_requirements_representation(data)
        # Plant counts must agree with the planting-plan side, which plans from
        # the effective spacing; leaving this on the row's own spacing would let
        # a Sorte show a plant count the grid then refuses to edit.
        data['plants_per_m2'] = self._api_representation(
            'plants_per_m2', resolve_plants_per_m2(instance, general_crops),
        )
        return data

    def _build_seed_requirements_representation(self, data: dict[str, Any]) -> dict[str, Any]:
        """Return the preferred agent-facing seed-rate object."""
        requirements = {}
        for method, value_field, unit_field, safety_field in (
            (
                'direct_sowing',
                'seed_rate_direct_value',
                'seed_rate_direct_unit',
                'sowing_calculation_safety_percent_direct',
            ),
            (
                'pre_cultivation',
                'seed_rate_pre_cultivation_value',
                'seed_rate_pre_cultivation_unit',
                'sowing_calculation_safety_percent_pre_cultivation',
            ),
        ):
            value = data.get(value_field)
            unit = data.get(unit_field)
            if value is None or not unit:
                continue
            entry = {'value': value, 'unit': unit}
            safety_percent = data.get(safety_field)
            if safety_percent is not None:
                entry['safety_percent'] = safety_percent
            requirements[method] = entry
        return requirements

    def validate_seed_packages(self, value):
        seen: set[str] = set()
        normalized_packages = []
        quantum = Decimal('0.1')

        for idx, item in enumerate(value):
            raw_size_value = item.get('size_value')
            size_unit = item.get('size_unit') or SeedPackage.UNIT_GRAMS

            try:
                size_value = Decimal(str(raw_size_value))
            except (InvalidOperation, TypeError):
                raise serializers.ValidationError({idx: 'size_value must be a valid number.'})

            if size_value <= 0:
                raise serializers.ValidationError({idx: 'size_value must be > 0'})
            if size_unit not in {SEED_PACKAGE_UNIT_GRAMS, SEED_PACKAGE_UNIT_SEEDS}:
                raise serializers.ValidationError({idx: 'Unsupported package size unit.'})

            normalized_size = size_value
            if size_unit == SEED_PACKAGE_UNIT_GRAMS:
                normalized_size = size_value.quantize(quantum, rounding=ROUND_HALF_UP)
                if size_value != normalized_size:
                    raise serializers.ValidationError({idx: 'Gram package sizes must have at most one decimal place.'})

            uniqueness_key = f"{size_unit}:{normalized_size}"
            if uniqueness_key in seen:
                raise serializers.ValidationError({idx: 'Duplicate package size.'})
            seen.add(uniqueness_key)

            normalized_item = dict(item)
            normalized_item['size_unit'] = size_unit
            normalized_item['size_value'] = normalized_size
            normalized_item.pop('crop', None)
            normalized_packages.append(normalized_item)

        return normalized_packages

    def save(self, **kwargs):
        has_children = {'supplier_data_input', 'seed_packages'}.intersection(self.validated_data)
        changes_general = (
            self._promotable_species_invariant_fields
            or self._creates_inheriting_variety(self.validated_data)
        )
        if not has_children and not changes_general:
            return super().save(**kwargs)
        from farm.models import EntityRevision

        creating = self.instance is None
        project = kwargs.get('project') or self.validated_data.get('project')
        if project is None:
            project = self.instance.project
        with transaction.atomic():
            lock_crop_project(project.pk)
            children = (
                (CropSupplierData, 'crop_supplier_data'), (SeedPackage, 'seed_package'),
            ) if has_children else ()
            before = {
                model: {
                    row.pk: _serialize_instance(row)
                    for row in model.objects.filter(crop=self.instance)
                } if self.instance is not None else {}
                for model, _label in children
            }
            with internal_project_versions():
                crop = super().save(_record_crop_history=False, **kwargs)
                for model, label in children:
                    after = {
                        row.pk: _serialize_instance(row)
                        for row in model.objects.filter(crop=crop)
                    }
                    for pk in before[model].keys() | after.keys():
                        old, new = before[model].get(pk), after.get(pk)
                        if old == new:
                            continue
                        record_entity_revision(
                            project=project, entity_type=label, object_id=pk,
                            action=('created' if old is None else
                                    'deleted' if new is None else 'updated'),
                            snapshot=new or old, display_name=crop.name,
                        )
            record_completed_crop_revision(
                crop, before=None if creating else self._before_crop,
                action=EntityRevision.ACTION_CREATED if creating else EntityRevision.ACTION_UPDATED,
                promoted=None if creating else self._promoted_species_changes,
            )
            return crop

    def create(self, validated_data):
        validated_data.setdefault('creation_origin', Crop.CREATION_MANUAL)
        record_history = validated_data.pop('_record_crop_history', True)
        copy_values_to_crop = validated_data.pop('copy_values_to_crop', False)
        link_public_crop = validated_data.pop('link_public_crop', None)
        supplier_data_input = validated_data.pop('supplier_data_input', [])
        seed_packages = validated_data.pop('seed_packages', [])
        try:
            crop = self._create_crop_row(
                validated_data, copy_values_to_crop, link_public_crop,
                record_history=record_history,
            )
        except IntegrityError as exc:
            self._raise_identity_conflict_if_named_constraint(exc)
            raise
        self._link_free_text_companions(crop, getattr(crop, '_auto_general_crop', None))
        if isinstance(supplier_data_input, list):
            self._sync_supplier_data_rows(crop, supplier_data_input)
        if isinstance(seed_packages, list):
            for package_data in seed_packages:
                if isinstance(package_data, dict):
                    package_data = dict(package_data)
                    package_data.pop('crop', None)
                    package_data.setdefault('project', crop.project)
                    SeedPackage.objects.create(crop=crop, **package_data)
        return crop

    def _create_crop_row(
        self,
        validated_data: dict[str, Any],
        copy_values_to_crop: bool,
        link_public_crop: PublicCrop | None,
        *,
        record_history: bool,
    ) -> Crop:
        """Create the crop, its implicit general Kultur and its library link atomically."""
        with transaction.atomic():
            lock_crop_project(validated_data['project'].pk)
            self._save_implicit_supplier(validated_data)
            crop = Crop(**validated_data)
            validate_crop_identity(crop)
            derives_link_markers = (
                link_public_crop is None and crop.source_public_crop_id is not None
            )
            crop.save(force_insert=True, record_history=record_history and not derives_link_markers)
            promote_fields = self._promotable_species_invariant_fields
            crop._auto_general_crop = ensure_general_crop_for_variety(
                crop,
                copy_values=copy_values_to_crop,
                promote_fields=promote_fields,
                creation_origin=crop.creation_origin,
                record_link_revision=False,
            )
            if crop._auto_general_crop is not None:
                clear_species_invariant_overrides(crop, fields=promote_fields)
            if derives_link_markers:
                derive_written_link_markers(
                    crop, previous_link_id=None, before=None, record_history=record_history,
                )
            elif link_public_crop is not None:
                # An empty decision: the form already holds the values the
                # user chose, so nothing is pulled and the entry's version
                # becomes the baseline (see link_project_crop_to_public_reference).
                link_project_crop_to_public_reference(
                    crop=crop, public_crop=link_public_crop, pull_fields=[],
                    user=getattr(self.context.get('request'), 'user', None),
                )
        return crop

    def update(self, instance, validated_data):
        record_history = validated_data.pop('_record_crop_history', True)
        supplier_data_input = validated_data.pop('supplier_data_input', None)
        seed_packages = validated_data.pop('seed_packages', None)
        previous_identity = (instance.name_normalized, instance.variety_normalized)
        try:
            with transaction.atomic():
                lock_crop_project(instance.project_id)
                instance.refresh_from_db()
                if not record_history:
                    self._before_crop = _serialize_instance(instance)
                previous_identity = (instance.name_normalized, instance.variety_normalized)
                previous_species_id = instance.crop_species_id
                identity_fields = {'name', 'variety', 'crop_species', 'deleted_at'}
                if identity_fields.intersection(validated_data):
                    prospective = copy.copy(instance)
                    for field in identity_fields.intersection(validated_data):
                        setattr(prospective, field, validated_data[field])
                    if any(
                        getattr(prospective, field) != getattr(instance, field)
                        for field in ('name', 'variety', 'crop_species_id', 'deleted_at')
                    ):
                        validate_crop_identity(prospective)
                self._save_implicit_supplier(validated_data)
                crop = self._save_and_sync_updated_crop(
                    instance,
                    validated_data,
                    previous_species_id=previous_species_id,
                    record_history=record_history,
                )
                self._promoted_species_changes = promote_species_invariant_values(
                    crop,
                    self._promotable_species_invariant_fields,
                )
        except IntegrityError as exc:
            self._raise_identity_conflict_if_named_constraint(exc)
            raise
        if supplier_data_input is not None:
            self._sync_supplier_data_rows(crop, supplier_data_input)
        if seed_packages is not None:
            self._replace_seed_packages(crop, seed_packages)
        if (crop.name_normalized, crop.variety_normalized) != previous_identity:
            self._link_free_text_companions(crop)
        return crop

    def _save_and_sync_updated_crop(
        self,
        instance: Crop,
        validated_data: dict[str, Any],
        *,
        previous_species_id: int | None,
        record_history: bool,
    ) -> Crop:
        target_species_id = (
            getattr(validated_data['crop_species'], 'pk', None)
            if 'crop_species' in validated_data
            else previous_species_id
        )
        existing_target_general = (
            find_general_crop(instance.project_id, target_species_id, exclude_pk=instance.pk)
            if target_species_id is not None and target_species_id != previous_species_id
            else None
        )
        will_be_variety = bool((validated_data.get('variety', instance.variety) or '').strip())
        syncs_group = target_species_id != previous_species_id and (
            not will_be_variety
            or (target_species_id is not None and existing_target_general is None)
        )
        before_sync = _serialize_instance(instance) if record_history and syncs_group else None
        self._save_updated_crop(
            instance, validated_data, record_history=record_history and not syncs_group,
        )
        if instance.crop_species_id != previous_species_id:
            if not instance.variety_normalized:
                if instance.crop_species_id is not None:
                    sync_crop_species_across_crop_group(
                        instance, previous_species_id=previous_species_id,
                    )
                else:
                    clear_crop_species_on_group_varieties(
                        instance, previous_species_id=previous_species_id,
                    )
            elif instance.crop_species_id is not None and existing_target_general is None:
                sync_crop_species_across_crop_group(
                    instance, previous_species_id=previous_species_id,
                )
        if record_history and syncs_group:
            current = _serialize_instance(instance)
            changed_fields = instance._compute_changed_fields(before_sync, current)
            instance._record_save_revision(current, before_sync, changed_fields)
        return instance

    @staticmethod
    def _save_updated_crop(
        instance: Crop, validated_data: dict[str, Any], *, record_history: bool,
    ) -> None:
        """Save the written values; a changed library link derives its markers afterwards."""
        previous_link_id = instance.source_public_crop_id
        changes_link = 'source_public_crop' in validated_data and getattr(
            validated_data['source_public_crop'], 'pk', None,
        ) != previous_link_id
        before_link = _serialize_instance(instance) if changes_link else None
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.save(record_history=record_history and not changes_link)
        if changes_link:
            derive_written_link_markers(
                instance, previous_link_id, before=before_link, record_history=record_history,
            )

    def _link_free_text_companions(self, *crops: Crop | None) -> None:
        """Link free-text neighbours named like a Kultur this write created or renamed.

        An import defers it (``defer_companion_linking``) and links once for
        the whole file instead of once per row.
        """
        if self.context.get('defer_companion_linking'):
            return
        kulturen = [crop for crop in crops if crop is not None and is_kultur(crop)]
        if kulturen:
            with revision_actor(getattr(self.context.get('request'), 'user', None)):
                link_free_text_companions(kulturen[0].project_id, [crop.name for crop in kulturen])

    def _sync_supplier_data_rows(self, crop, supplier_data_input):
        """Validate final supplier state, then sync rows without intermediate conflicts."""
        if not isinstance(supplier_data_input, list):
            supplier_data_input = []
        existing_by_id = {row.id: row for row in crop.supplier_data.all()}
        prepared = self._prepare_supplier_data_rows(crop, supplier_data_input, existing_by_id)

        kept_ids = {
            entry['instance'].id for entry in prepared if entry['instance'] is not None
        }
        ids_to_delete = [row_id for row_id in existing_by_id if row_id not in kept_ids]

        with transaction.atomic():
            # Save any implicitly named suppliers only after every row passed validation.
            for entry in prepared:
                serializer = entry['serializer']
                serializer._save_named_supplier(serializer.validated_data)
                supplier = (
                    serializer.validated_data.get('supplier')
                    if 'supplier' in serializer.validated_data
                    else entry['instance'].supplier
                )
                entry['target_supplier_id'] = supplier.pk

            if ids_to_delete:
                CropSupplierData.objects.filter(id__in=ids_to_delete).delete()

            occupied_by_supplier = {
                row.supplier_id: row.id
                for row_id, row in existing_by_id.items()
                if row_id in kept_ids
            }
            pending_moves = []
            new_entries = []
            for entry in prepared:
                instance = entry['instance']
                if instance is None:
                    new_entries.append(entry)
                elif instance.supplier_id == entry['target_supplier_id']:
                    entry['serializer'].save(crop=crop, project=crop.project)
                else:
                    pending_moves.append(entry)

            # Apply conflict-free moves iteratively; break any remaining swap cycle by
            # temporarily deleting one row inside this transaction and reinserting it
            # with its original primary key and created_at once the cycle drains.
            self._apply_supplier_data_moves(crop, pending_moves, occupied_by_supplier)

            for entry in new_entries:
                entry['serializer'].save(crop=crop, project=crop.project)

    @staticmethod
    def _apply_supplier_data_moves(crop, pending_moves, occupied_by_supplier):
        """Update rows whose supplier changed without colliding on the unique constraint."""
        parked = []
        while pending_moves:
            for idx, entry in enumerate(pending_moves):
                target_id = entry['target_supplier_id']
                if target_id not in occupied_by_supplier:
                    instance = entry['instance']
                    old_supplier_id = instance.supplier_id
                    entry['serializer'].save(crop=crop, project=crop.project)
                    occupied_by_supplier.pop(old_supplier_id, None)
                    occupied_by_supplier[target_id] = instance.id
                    pending_moves.pop(idx)
                    break
            else:
                entry = pending_moves.pop(0)
                instance = entry['instance']
                old_id = instance.id
                old_created_at = instance.created_at
                CropSupplierData.objects.filter(pk=old_id).delete()
                occupied_by_supplier.pop(instance.supplier_id, None)
                parked.append(
                    (instance, old_id, old_created_at, entry['serializer'].validated_data),
                )

        for instance, old_id, old_created_at, validated_data in parked:
            for attr, value in validated_data.items():
                setattr(instance, attr, value)
            instance.pk = old_id
            instance.crop = crop
            instance.project = crop.project
            instance.save(force_insert=True)
            CropSupplierData.objects.filter(pk=old_id).update(created_at=old_created_at)

    def _prepare_supplier_data_rows(self, crop, supplier_data_input, existing_by_id):
        """Validate every row and reject duplicates in the submitted final state."""
        prepared = []
        matched_existing_ids: set[int] = set()
        seen_supplier_keys: set[tuple[str, Any]] = set()
        for row in supplier_data_input:
            if not isinstance(row, dict):
                continue
            row_data = dict(row)
            if _is_empty_supplier_data_payload(row_data):
                continue
            raw_row_id = row_data.get('id')
            try:
                row_id = int(raw_row_id)
            except (TypeError, ValueError):
                row_id = None
            instance_row = (
                existing_by_id.get(row_id)
                if row_id is not None and row_id not in matched_existing_ids
                else None
            )
            if instance_row is not None:
                matched_existing_ids.add(instance_row.id)
            serializer = CropSupplierDataSerializer(
                instance=instance_row,
                data=row_data,
                context={**self.context, 'parent_crop': crop, 'defer_supplier_uniqueness': True},
                partial=instance_row is not None,
            )
            validate_nested_serializer(serializer)
            supplier = (
                serializer.validated_data.get('supplier')
                if 'supplier' in serializer.validated_data
                else instance_row.supplier
            )
            key = (
                ('id', supplier.pk)
                if supplier.pk is not None
                else ('name', supplier.name_normalized)
            )
            if key in seen_supplier_keys:
                exc = serializers.ValidationError({
                    'supplier_id': [ErrorDetail('supplier_data_duplicate', code='invalid')],
                })
                exc.validation_serializer = serializer  # type: ignore[attr-defined]
                raise exc
            seen_supplier_keys.add(key)
            prepared.append({'instance': instance_row, 'serializer': serializer})
        return prepared

    def _replace_seed_packages(self, crop, seed_packages):
        """Delete all existing seed packages and recreate them from the payload."""
        crop.seed_packages.all().delete()
        if isinstance(seed_packages, list):
            for package_data in seed_packages:
                if isinstance(package_data, dict):
                    package_data = dict(package_data)
                    package_data.pop('crop', None)
                    package_data.setdefault('project', crop.project)
                    SeedPackage.objects.create(crop=crop, **package_data)

    def validate_link_public_crop(self, value: PublicCrop | None) -> PublicCrop | None:
        if value is not None and self.instance is not None:
            raise serializers.ValidationError(
                'Only a new crop can be linked here; use link-public-crop for an existing one.',
            )
        return value

    def validate_display_color(self, value: str | None) -> str | None:
        """Reject what the model's clean() rejects; the serializer never calls clean()."""
        if value and not DISPLAY_COLOR_PATTERN.match(value):
            raise serializers.ValidationError('Display color must be in hex format (#RRGGBB).')
        return value

    def validate_display_color_override(self, value: str | None) -> str | None:
        return self.validate_display_color(value)

    def validate_seed_rate_unit(self, value):
        """Normalize legacy seed rate unit values and validate supported units."""
        return _normalize_seed_rate_unit_value(value)

    def validate_seed_rate_direct_unit(self, value):
        """Normalize direct-sowing seed rate units and legacy empty placeholders."""
        return _normalize_seed_rate_unit_value(value)

    def validate_seed_rate_pre_cultivation_unit(self, value):
        """Normalize pre-cultivation seed rate units and legacy empty placeholders."""
        return _normalize_seed_rate_unit_value(value)

    def validate_growth_duration_days(self, value: int | None) -> int | None:
        if value is not None and value < 0:
            raise serializers.ValidationError('Growth duration must be non-negative.')
        return value

    def validate_growth_duration_pre_cultivation_days(self, value: int | None) -> int | None:
        return self.validate_growth_duration_days(value)

    def validate_growth_duration_direct_sowing_days(self, value: int | None) -> int | None:
        return self.validate_growth_duration_days(value)

    def validate_harvest_duration_days(self, value):
        if value is None:
            return value
        if value < 0:
            raise serializers.ValidationError('Harvest duration must be non-negative.')
        return value
    
    def validate_rotation_break_years(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError('Rotation break must be non-negative.')
        return value

    def validate_germination_rate(self, value):
        if value is not None and (value < 0 or value > 100):
            raise serializers.ValidationError('Germination rate must be between 0 and 100.')
        return value
    
    def validate_safety_margin(self, value):
        if value is not None and (not math.isfinite(value) or value < 0):
            raise serializers.ValidationError('Safety margin must not be negative.')
        return value
    
    def run_validation(self, data: Any = empty) -> Any:
        """Accept the read names a client copied from a crop response (#2377)."""
        if not isinstance(data, Mapping):
            return super().run_validation(data)
        payload, supplier_data_aliased = apply_crop_read_names(data, self.instance)
        try:
            return super().run_validation(payload)
        except serializers.ValidationError as exc:
            if not supplier_data_aliased:
                raise
            raise rename_supplier_data_errors(exc) from exc

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        """Validate cross-field rules and resolve the supplier candidate.

        Split into one helper per field group. The intermediate error gates
        (raise-before-continuing) mirror the original monolithic method:
        later phases assume the earlier ones produced consistent data.
        """
        errors = {}
        complete_germination_write(attrs, self.instance)
        complete_single_depth_write(attrs)

        self._promotable_species_invariant_fields = self._validate_species_invariant_fields(
            attrs, errors,
        )

        self._validate_crop_species_selectable(attrs, errors)
        general_name_conflict = self._validate_name_and_duplicates(attrs, errors)
        cultivation_types = self._validate_cultivation_types(attrs, errors)
        self._apply_growth_duration_alias(attrs, errors)
        self._validate_growing_methods(attrs, errors, cultivation_types)
        self._apply_seed_requirements_alias(attrs, errors, cultivation_types)
        self._validate_seed_rate_by_cultivation(attrs, errors, cultivation_types)
        self._validate_seed_rate_fields(attrs, errors, cultivation_types)
        self._validate_supplier_data_rows(attrs, errors)
        self._resolve_supplier_from_name(attrs)
        self._normalize_variety(attrs)
        if 'display_color_override' in attrs:
            override = attrs.pop('display_color_override')
            variety = attrs.get('variety', getattr(self.instance, 'variety', ''))
            if variety:
                attrs['display_color'] = override or ''
            elif override is not None:
                errors['display_color_override'] = 'Only crop varieties can have a color override.'
        self._validate_standing_time(attrs, errors)
        self._normalize_tags(attrs)
        if 'plant_health' in attrs:
            project = self._resolve_project(attrs, instance_first=True)
            try:
                attrs['plant_health'] = canonical_plant_health(
                    attrs['plant_health'], getattr(project, 'id', None),
                    existing_value=getattr(self.instance, 'plant_health', None),
                )
            except ValidationError as error:
                errors['plant_health'] = error.messages
        if general_name_conflict and set(errors) == {'name'}:
            raise CropNameConflict()
        if errors:
            raise serializers.ValidationError(errors)

        self._validate_supplier_consistency(attrs, errors)
        if errors:
            raise serializers.ValidationError(errors)

        self._validate_seeding_requirement(attrs, errors)
        if errors:
            raise serializers.ValidationError(errors)

        self._validate_library_pinned_fields(attrs)
        self._run_model_clean(attrs)
        return attrs

    def _validate_crop_species_selectable(self, attrs: dict[str, Any], errors: dict) -> None:
        """A crop species a committed merge or swap retired is no new choice (#2762).

        A crop keeps the species it already has, and a crop may join a crop
        group the project already has on it (a new variety under an existing
        general crop); choosing it anew is refused with ``crop_species_retired``.
        """
        if 'crop_species' not in attrs:
            return
        species = attrs['crop_species']
        project = self._resolve_project(attrs, instance_first=True)
        if retired_choice_allowed(
            getattr(species, 'pk', None),
            current_species_id=getattr(self.instance, 'crop_species_id', None),
            project_id=getattr(project, 'pk', None),
        ):
            return
        errors['crop_species'] = [ErrorDetail(
            'This crop species was merged into or replaced by another one and can no '
            'longer be chosen for a new crop.',
            code='crop_species_retired',
        )]

    def _validate_standing_time(self, attrs: dict[str, Any], errors: dict) -> None:
        """A perennial default planning type needs a productive lifespan (#2395).

        The botanical life cycle no longer decides it, and a single-cycle
        default keeps a stored lifespan for perennial plans of the crop.
        """
        apply_legacy_planning_type(attrs, getattr(self, 'initial_data', None))
        fields = ('crop_species', 'variety', 'planning_type', 'standing_time_years')
        if self.instance is not None and not any(
            field in attrs and attrs[field] != getattr(self.instance, field) for field in fields
        ):
            return
        candidate = Crop(
            project=self._resolve_project(attrs, instance_first=True),
            **{field: attrs.get(field, getattr(self.instance, field, None)) for field in fields},
        )
        candidate.pk = getattr(self.instance, 'pk', None)
        if self._is_variety(attrs):
            general = self._resolve_validation_general_crop(attrs)
            candidate.general_crop_id = general.pk if general is not None else None
        if resolve_crop_planning_type(candidate) == PERENNIAL and not resolve_crop_field(
            candidate, 'standing_time_years',
        ):
            errors['standing_time_years'] = (
                'A productive lifespan is required for a perennial default planning type.'
            )

    def validate_library_pinned_fields(self, value: list[str]) -> list[str]:
        return list(dict.fromkeys(value))

    def _validate_library_pinned_fields(self, attrs: dict[str, Any]) -> None:
        """Check the requested pins against the crop as this write will save it."""
        if 'library_pinned_fields' not in attrs:
            return
        requested = attrs['library_pinned_fields']
        if self.instance is None:
            # The create-time link is recorded inside the create transaction;
            # pins are set afterwards, on the linked crop.
            if requested:
                raise LibraryPinnedFieldsInvalid(code='library_pin_requires_link', fields=requested)
            return
        candidate = copy.copy(self.instance)
        model_fields = {field.name for field in Crop._meta.fields}
        for field_name, value in attrs.items():
            if field_name in model_fields:
                set_crop_field_value(candidate, field_name, value)
        try:
            validate_library_pinned_fields(
                candidate,
                requested,
                previous_fields=sorted(get_library_pinned_fields(self.instance)),
            )
        except LibraryPinnedFieldsError as error:
            raise LibraryPinnedFieldsInvalid(code=error.code, fields=error.fields) from error

    def _normalize_tags(self, attrs: dict[str, Any]) -> None:
        """Clean up the tags and adopt the project's spelling of a known one (case-insensitive)."""
        if 'tags' not in attrs:
            return
        project = self._resolve_project(attrs, instance_first=True)
        attrs['tags'] = canonical_tags(
            attrs['tags'],
            getattr(project, 'id', None),
            exclude_crop_id=getattr(self.instance, 'pk', None),
        )

    def _resolve_project(self, attrs, *, instance_first: bool):
        """Resolve the project the way the original inline blocks did.

        The name/duplicate check prefers attrs -> request -> instance, while
        the supplier get-or-create prefers attrs -> instance -> request.
        """
        project = attrs.get('project')
        if instance_first:
            if project is None and self.instance is not None:
                project = self.instance.project
            if project is None:
                project = self._project_from_context()
            return project
        if project is None:
            project = self._project_from_context()
        if project is None and self.instance is not None:
            project = self.instance.project
        return project

    def _project_from_context(self):
        """Return the caller-supplied project: the request's, or an explicit one.

        Services running outside a request cycle pass
        `context={'project': project}` — the same contract
        `_resolve_active_project_from_serializer` honours, so both resolvers in
        this serializer agree on what the active project is.
        """
        request = self.context.get('request')
        active_project = getattr(request, 'active_project', None)
        if active_project is not None:
            return active_project
        return self.context.get('project')

    # Species-invariant values this write may lift onto the general Kultur.
    # Filled by validate(); create()/update() consume it right after saving.
    _promotable_species_invariant_fields: tuple[str, ...] = ()

    def _validate_species_invariant_fields(self, attrs, errors) -> tuple[str, ...]:
        """Route species-invariant values for a linked Sorte to the general Kultur.

        ``crop_family`` / ``nutrient_demand`` / ``rotation_break_years`` describe
        the species, so a linked Sorte never stores them itself. A value sent for
        one is accepted while it fills a gap on the general Kultur (or repeats
        what that row already says) and is rejected when it would contradict the
        stored value: the API neither drops the value silently nor overwrites the
        Kultur behind the other Sorten's back. Returns the field names the caller
        may promote once the row is saved.

        A linked orphan (no general Kultur) and a free-text Sorte keep editing
        the columns normally - there is nothing to inherit from, so the raw
        column is the value.
        """
        crop_species = attrs.get('crop_species', getattr(self.instance, 'crop_species', None))
        variety = attrs.get('variety', getattr(self.instance, 'variety', ''))
        if crop_species is None or not (variety or '').strip():
            return ()

        written = [
            field
            for field in CROP_SPECIES_INVARIANT_FIELDS
            if field in attrs and not is_unset_crop_value(attrs[field])
        ]
        if not written:
            return ()

        general = self._resolve_validation_general_crop(attrs)

        promotable: list[str] = []
        for field in written:
            general_value = None if general is None else get_crop_field_value(general, field)
            sent_value = getattr(attrs[field], 'pk', attrs[field])
            if general is None or is_unset_crop_value(general_value) or general_value == sent_value:
                promotable.append(field)
            else:
                errors[field] = coded(
                    'This field belongs to the general crop, which already holds a different '
                    'value. Change it on the general crop instead.',
                    'species_invariant_conflict',
                )
        return tuple(promotable)

    def _validate_name_and_duplicates(self, attrs, errors) -> bool:
        """Require a name and reject duplicate crop identities per project.

        Returns whether the only problem found was a general-crop name
        conflict, so ``validate()`` can still raise the dedicated
        ``CropNameConflict`` (409) for that case alone, while any other
        validation errors discovered by later phases get aggregated into the
        normal ``errors`` dict instead of being swallowed by an early raise.
        """
        from farm.utils import normalize_text

        raw_name = attrs.get(
            'name',
            getattr(self.instance, 'name', None) if self.instance else None,
        )
        raw_variety = attrs.get(
            'variety',
            getattr(self.instance, 'variety', '') if self.instance else '',
        )
        normalized_name = normalize_text(raw_name)
        normalized_variety = normalize_text(raw_variety)
        if not normalized_name:
            errors['name'] = 'Name is required.'
            return False
        attrs['name'] = ' '.join(str(raw_name).split())
        attrs['variety'] = ' '.join(str(raw_variety or '').split())
        project = self._resolve_project(attrs, instance_first=False)
        if project is None:
            return False

        # Keep existing duplicate records editable when the normalized identity is
        # unchanged on update. This preserves compatibility with legacy data that
        # may already contain duplicates.
        if (
            self.instance is not None
            and normalize_text(getattr(self.instance, 'name', None)) == normalized_name
            and normalize_text(getattr(self.instance, 'variety', None)) == normalized_variety
        ):
            return False
        if normalized_variety is None:
            existing_general_query = Crop.all_objects.filter(
                project=project,
                deleted_at__isnull=True,
                name_normalized=normalized_name,
            ).filter(models.Q(variety_normalized__isnull=True) | models.Q(variety_normalized=''))
            if self.instance is not None:
                existing_general_query = existing_general_query.exclude(pk=self.instance.pk)
            if existing_general_query.exists():
                errors['name'] = 'A general crop with this name already exists in this project.'
                return True
        if has_variety_identity_conflict(
            project.pk, raw_name, raw_variety,
            exclude_pk=self.instance.pk if self.instance is not None else None,
        ):
            errors['name'] = coded(
                'A crop with this name and variety already exists.', 'crop_variety_conflict',
            )
        return False

    @staticmethod
    def _raise_identity_conflict_if_named_constraint(exc: IntegrityError) -> None:
        raise_crop_identity_conflict(exc)

    def _is_variety(self, attrs: dict[str, Any]) -> bool:
        variety = attrs.get(
            'variety',
            getattr(self.instance, 'variety', '') if self.instance is not None else '',
        )
        return bool((variety or '').strip())

    def _creates_inheriting_variety(self, attrs: dict[str, Any]) -> bool:
        return self.instance is None and self._is_variety(attrs)

    def _resolve_validation_general_crop(self, attrs: dict[str, Any]) -> Crop | None:
        from farm.services.crop_inheritance import GENERAL_CROP_ROW_Q
        from farm.utils import normalize_text

        project = self._resolve_project(attrs, instance_first=True)
        if project is None:
            return None
        exclude_pk = self.instance.pk if self.instance is not None else None
        crop_species = attrs.get(
            'crop_species',
            getattr(self.instance, 'crop_species', None) if self.instance is not None else None,
        )
        species_id = getattr(crop_species, 'pk', None)
        if species_id is not None:
            by_species = find_general_crop(
                getattr(project, 'id', None), species_id, exclude_pk=exclude_pk,
            )
            if by_species is not None:
                return by_species
        general_crop_id = (
            getattr(self.instance, 'general_crop_id', None) if self.instance is not None else None
        )
        if general_crop_id is not None:
            candidate = (
                Crop.objects
                .filter(GENERAL_CROP_ROW_Q, pk=general_crop_id, project_id=project.id)
                .exclude(pk=exclude_pk)
                .first()
            )
            if candidate is not None and not (
                species_id is not None
                and candidate.crop_species_id is not None
                and candidate.crop_species_id != species_id
            ):
                return candidate
        raw_name = attrs.get(
            'name',
            getattr(self.instance, 'name', '') if self.instance is not None else '',
        )
        return find_general_crop_for_variety(
            getattr(project, 'id', None),
            crop_species_id=species_id,
            name_normalized=normalize_text(raw_name) or '',
            exclude_pk=exclude_pk,
        )

    def _effective_cultivation_types(
        self,
        attrs: dict[str, Any],
        cultivation_types: list[str] | None,
    ) -> list[str]:
        own = attrs.get('cultivation_types') if 'cultivation_types' in attrs else cultivation_types
        if own:
            return list(own)
        if not self._is_variety(attrs):
            return []
        general = self._resolve_validation_general_crop(attrs)
        if general is None:
            return []
        if general.cultivation_types:
            return list(general.cultivation_types)
        return [general.cultivation_type] if general.cultivation_type else []

    def _resolve_cultivation_type_inputs(
        self,
        attrs: dict[str, Any],
    ) -> tuple[Any, str, bool]:
        """Return (raw_types, legacy_type, explicitly_sent) for cultivation_types validation."""
        has_types = 'cultivation_types' in attrs
        has_legacy = 'cultivation_type' in attrs
        if has_types:
            raw_types = attrs['cultivation_types']
            legacy = attrs.get('cultivation_type', '') if has_legacy else ''
        elif has_legacy:
            raw_types = None
            legacy = attrs['cultivation_type'] or ''
        else:
            raw_types = getattr(self.instance, 'cultivation_types', None) if self.instance else None
            legacy = getattr(self.instance, 'cultivation_type', '') if self.instance else ''
        if raw_types is None:
            raw_types = [legacy] if legacy else []
        return raw_types, str(legacy or '').strip(), has_types or has_legacy

    def _validate_growing_methods(
        self, attrs: dict[str, Any], errors: dict, cultivation_types: list[str] | None,
    ) -> None:
        """Methods belong to a general crop, never a variety, with unique names (#2912).

        Each method's cultivation type must be one of the crop's, also when a
        write changes only the crop's cultivation types.
        """
        writes_methods = 'pending_growing_methods' in attrs
        is_variety = self._is_variety(attrs)
        becomes_variety = is_variety and not inherits_from_general_crop(self.instance)
        if not (writes_methods or becomes_variety or 'cultivation_types' in attrs):
            return
        if writes_methods:
            methods = attrs['pending_growing_methods'] or []
        elif self.instance is not None:
            methods = list(self.instance.growing_methods.values('id', 'name', 'cultivation_type'))
        else:
            methods = []
        if not methods:
            return
        if is_variety and (writes_methods or becomes_variety):
            errors['growing_methods'] = ErrorDetail(
                'A variety offers the growing methods of its general crop and has none of its own.',
                code='growing_methods_on_variety',
            )
            return
        own_ids = set(
            self.instance.growing_methods.values_list('id', flat=True)
        ) if self.instance is not None and writes_methods else set()
        error = self._growing_method_list_error(
            methods, own_ids if writes_methods else None, cultivation_types,
        )
        if error is not None:
            errors['growing_methods'] = error

    @staticmethod
    def _growing_method_list_error(
        methods: list[dict[str, Any]], own_ids: set[int] | None,
        cultivation_types: list[str] | None,
    ) -> ErrorDetail | None:
        """The (last) problem of a method list; ``own_ids`` is None unless it is written."""
        error = None
        names: set[str] = set()
        seen_ids: set[int] = set()
        for method in methods:
            name_key = growing_method_name_key(method['name'])
            method_id = method.get('id') if own_ids is not None else None
            if method_id is not None and method_id in seen_ids:
                error = ErrorDetail(
                    'A growing method can be listed only once.',
                    code='growing_method_id_duplicate',
                )
            elif method_id is not None and method_id not in own_ids:
                error = ErrorDetail(
                    'Unknown growing method of this crop.', code='growing_method_unknown',
                )
            elif name_key in names:
                error = ErrorDetail(
                    'Growing method names must be unique within a crop.',
                    code='growing_method_name_duplicate',
                )
            elif isinstance(cultivation_types, list) and cultivation_types and (
                method['cultivation_type'] not in cultivation_types
            ):
                error = ErrorDetail(
                    "A growing method's cultivation type must be one of the crop's.",
                    code='growing_method_cultivation_type_not_offered',
                )
            names.add(name_key)
            if method_id is not None:
                seen_ids.add(method_id)
        return error

    def _validate_cultivation_types(self, attrs, errors):
        """Normalize cultivation_types; returns the resolved own value."""
        cultivation_types, legacy_type, has_explicit_input = self._resolve_cultivation_type_inputs(
            attrs,
        )
        if not isinstance(cultivation_types, list):
            errors['cultivation_types'] = 'Cultivation types must be a list.'
            return cultivation_types
        normalized_types = [str(item).strip() for item in cultivation_types if str(item).strip()]
        if not normalized_types and legacy_type and 'cultivation_types' not in attrs:
            normalized_types = [legacy_type]
        if not normalized_types and self._is_variety(attrs):
            # Left empty on a Sorte (on create, omitted on update, or
            # explicitly reset via [] / null), the variety inherits its general
            # Kultur's cultivation types instead of defaulting to pre_cultivation.
            if has_explicit_input:
                attrs['cultivation_types'] = []
                attrs['cultivation_type'] = ''
            return []
        if not normalized_types:
            normalized_types = ['pre_cultivation']
        allowed_types = {'pre_cultivation', 'direct_sowing'}
        if len(set(normalized_types)) != len(normalized_types):
            errors['cultivation_types'] = 'Cultivation types must be unique.'
        elif any(item not in allowed_types for item in normalized_types):
            errors['cultivation_types'] = 'Cultivation types contain unsupported values.'
        else:
            attrs['cultivation_types'] = normalized_types
            attrs['cultivation_type'] = normalized_types[0]
        return normalized_types

    def _apply_growth_duration_alias(self, attrs: dict[str, Any], errors: dict) -> None:
        """Write ``growth_duration_days`` to the duration of the default type (#3500).

        A client that sends back every field it read must not undo another one: an
        unchanged alias is no edit, and a changed one wins over the unchanged field.
        """
        if GROWTH_DURATION_ALIAS not in attrs:
            return
        value = attrs.pop(GROWTH_DURATION_ALIAS)
        types, default = attrs.get('cultivation_types'), attrs.get('cultivation_type')
        if not types and self._is_variety(attrs):
            general = self._resolve_validation_general_crop(attrs)
            types = general.cultivation_types if general is not None else None
            default = general.cultivation_type if general is not None else None
        field = GROWTH_DURATION_FIELDS[growth_duration_type(types, default)]
        stored = self.instance
        if stored is not None and value == stored.growth_duration_days:
            previous_type = stored.default_growth_duration_type()
            per_type_sent = not attrs.keys().isdisjoint(GROWTH_DURATION_FIELDS.values())
            # A client that knows one duration replaces the cultivation type: it stays the
            # crop's duration. It is never copied to a type offered beside the previous one.
            if per_type_sent or previous_type in (types or ()) or (
                getattr(stored, field) is not None
            ):
                return
            attrs[field] = value
            return
        sent = attrs.get(field)
        if sent is not None and sent != value and (
            (stored is None and value is not None)
            or (stored is not None and sent != getattr(stored, field))
        ):
            errors[GROWTH_DURATION_ALIAS] = f'{GROWTH_DURATION_ALIAS} conflicts with {field}.'
        elif value is not None or stored is not None:
            attrs[field] = value

    def _apply_seed_requirements_alias(
        self,
        attrs: dict[str, Any],
        errors: dict[str, str],
        cultivation_types: list[str] | None,
    ) -> None:
        """Map the preferred nested seed-rate object onto the stored fields."""
        if 'seed_requirements' not in attrs:
            return

        seed_requirements = attrs.pop('seed_requirements')
        if not isinstance(seed_requirements, dict):
            errors['seed_requirements'] = 'Seed requirements must be an object.'
            return

        method_error = self._seed_requirements_method_error(
            attrs,
            cultivation_types,
            seed_requirements,
        )
        if method_error:
            errors['seed_requirements'] = method_error
            return

        normalized_requirements = {}
        for method, payload in seed_requirements.items():
            normalized_entry, entry_error = self._normalize_seed_requirement_entry(
                method,
                payload,
            )
            if entry_error:
                errors['seed_requirements'] = entry_error
                return
            value = normalized_entry['value']
            unit = normalized_entry['unit']
            safety_percent = normalized_entry.get('safety_percent')
            value_field, unit_field, safety_field = self._seed_requirement_method_fields()[method]
            conflict = self._seed_requirement_conflict(
                attrs,
                value_field=value_field,
                unit_field=unit_field,
                safety_field=safety_field,
                value=value,
                unit=unit,
                safety_percent=safety_percent,
            )
            if conflict:
                errors['seed_requirements'] = conflict
                return

            attrs[value_field] = value
            attrs[unit_field] = unit
            if safety_percent is not None:
                attrs[safety_field] = safety_percent
            normalized_requirements[method] = normalized_entry

        if normalized_requirements:
            attrs['seed_rate_by_cultivation'] = {
                method: {
                    'value': entry['value'],
                    'unit': entry['unit'],
                }
                for method, entry in normalized_requirements.items()
            }

    def _seed_requirement_method_fields(self) -> dict[str, tuple[str, str, str]]:
        """Return storage fields for each seed requirement method."""
        return {
            'direct_sowing': (
                'seed_rate_direct_value',
                'seed_rate_direct_unit',
                'sowing_calculation_safety_percent_direct',
            ),
            'pre_cultivation': (
                'seed_rate_pre_cultivation_value',
                'seed_rate_pre_cultivation_unit',
                'sowing_calculation_safety_percent_pre_cultivation',
            ),
        }

    def _seed_requirements_method_error(
        self,
        attrs: dict[str, Any],
        cultivation_types: list[str] | None,
        seed_requirements: dict[str, Any],
    ) -> str | None:
        """Return a method-level validation error for the seed requirements object."""
        target_types = set(self._effective_cultivation_types(attrs, cultivation_types))
        allowed_methods = set(self._seed_requirement_method_fields())
        unknown_methods = set(seed_requirements) - allowed_methods
        if unknown_methods:
            return 'Seed requirements contain unsupported methods.'
        if target_types and not set(seed_requirements).issubset(target_types):
            return 'Seed requirement methods must be subset of cultivation_types.'
        return None

    def _normalize_seed_requirement_entry(
        self,
        method: str,
        payload: Any,
    ) -> tuple[dict[str, Any] | None, str | None]:
        """Normalize one seed requirement entry or return a validation message."""
        if not isinstance(payload, dict):
            return None, 'Seed requirement entries must be objects.'
        try:
            value = float(payload.get('value'))
        except (TypeError, ValueError):
            return None, 'Seed requirement values must be numeric.'
        if value <= 0:
            return None, 'Seed requirement values must be positive.'
        try:
            unit = _normalize_seed_rate_unit_value(payload.get('unit'))
        except serializers.ValidationError:
            return None, 'Seed requirement unit is unsupported.'
        if unit is None:
            return None, 'Seed requirement unit is required.'

        entry_error = _seed_rate_entry_error(method, {'value': value, 'unit': unit})
        if entry_error:
            return None, entry_error

        normalized_entry = {'value': value, 'unit': unit}
        safety_percent, safety_error = self._normalize_seed_requirement_safety(payload)
        if safety_error:
            return None, safety_error
        if safety_percent is not None:
            normalized_entry['safety_percent'] = safety_percent
        return normalized_entry, None

    def _normalize_seed_requirement_safety(
        self,
        payload: dict[str, Any],
    ) -> tuple[float | None, str | None]:
        """Normalize optional seed requirement safety_percent."""
        safety_percent = payload.get('safety_percent')
        if safety_percent is None:
            return None, None
        try:
            safety_percent = float(safety_percent)
        except (TypeError, ValueError):
            return None, 'Seed requirement safety_percent must be numeric.'
        if not math.isfinite(safety_percent) or safety_percent < 0:
            return None, 'Seed requirement safety_percent must not be negative.'
        return safety_percent, None

    def _seed_requirement_conflict(
        self,
        attrs,
        *,
        value_field: str,
        unit_field: str,
        safety_field: str,
        value: float,
        unit: str,
        safety_percent: float | None,
    ) -> str | None:
        """Return a validation message when nested and flat seed rates disagree."""
        if value_field in attrs and attrs[value_field] is not None:
            try:
                existing_value = float(attrs[value_field])
            except (TypeError, ValueError):
                existing_value = None
            if existing_value != value:
                return f'{value_field} conflicts with seed_requirements.'
        if unit_field in attrs:
            try:
                existing_unit = _normalize_seed_rate_unit_value(attrs[unit_field])
            except serializers.ValidationError:
                existing_unit = attrs[unit_field]
            if existing_unit != unit:
                return f'{unit_field} conflicts with seed_requirements.'
        if safety_percent is not None and safety_field in attrs and attrs[safety_field] is not None:
            try:
                existing_safety = float(attrs[safety_field])
            except (TypeError, ValueError):
                existing_safety = None
            if existing_safety != safety_percent:
                return f'{safety_field} conflicts with seed_requirements.'
        return None

    def _validate_seed_rate_by_cultivation(self, attrs, errors, cultivation_types):
        """Validate the per-cultivation seed rate map and derive the legacy fields."""
        seed_rate_by_cultivation = attrs.get(
            'seed_rate_by_cultivation',
            getattr(self.instance, 'seed_rate_by_cultivation', None) if self.instance else None,
        )
        if seed_rate_by_cultivation is None:
            return
        if not isinstance(seed_rate_by_cultivation, dict):
            errors['seed_rate_by_cultivation'] = 'Seed rate by cultivation must be an object.'
            return
        target_types = set(self._effective_cultivation_types(attrs, cultivation_types))
        if not set(seed_rate_by_cultivation.keys()).issubset(target_types):
            errors['seed_rate_by_cultivation'] = 'Seed rate keys must be subset of cultivation_types.'
        else:
            for method, payload in seed_rate_by_cultivation.items():
                entry_error = _seed_rate_entry_error(method, payload)
                if entry_error:
                    errors['seed_rate_by_cultivation'] = entry_error
                    break

        if 'seed_rate_by_cultivation' not in errors:
            self._mirror_primary_seed_rate_to_legacy(attrs, seed_rate_by_cultivation)

    def _mirror_primary_seed_rate_to_legacy(self, attrs, seed_rate_by_cultivation):
        """Keep populated legacy seed-rate fields synced with the primary cultivation entry."""
        effective_legacy_value = attrs.get(
            'seed_rate_value',
            getattr(self.instance, 'seed_rate_value', None) if self.instance else None,
        )
        if effective_legacy_value is None:
            return
        if 'pre_cultivation' in seed_rate_by_cultivation:
            primary = seed_rate_by_cultivation['pre_cultivation']
        elif 'direct_sowing' in seed_rate_by_cultivation:
            primary = seed_rate_by_cultivation['direct_sowing']
        else:
            primary = None
        if isinstance(primary, dict):
            attrs['seed_rate_value'] = float(primary.get('value'))
            attrs['seed_rate_unit'] = primary.get('unit')

    def _validate_flat_seed_rate_pair(
        self,
        attrs: dict[str, Any],
        errors: dict[str, Any],
        *,
        method: str,
        label: str,
        value_field: str,
        unit_field: str,
        allowed_units: set[str] | frozenset[str],
        active: bool,
    ) -> None:
        """Validate one flat seed-rate value/unit pair with stable error codes."""
        value = attrs.get(
            value_field,
            getattr(self.instance, value_field, None) if self.instance else None,
        )
        raw_unit = attrs.get(
            unit_field,
            getattr(self.instance, unit_field, None) if self.instance else None,
        )
        try:
            unit = _normalize_seed_rate_unit_value(raw_unit)
        except serializers.ValidationError:
            errors[unit_field] = coded(
                f'{label} seed rate unit is unsupported.',
                SEED_RATE_UNIT_UNSUPPORTED,
            )
            unit = None
        else:
            if unit_field in attrs:
                attrs[unit_field] = unit

        if active and value is not None and not unit and unit_field not in errors:
            errors[unit_field] = coded(
                f'{label} seed rate unit is required when {label.lower()} value is set.',
                SEED_RATE_UNIT_REQUIRED,
            )
        if value is not None and value <= 0:
            errors[value_field] = coded(
                f'{label} seed rate value must be greater than zero.',
                SEED_RATE_VALUE_POSITIVE,
            )
        if value is not None and unit and unit not in allowed_units:
            errors[unit_field] = coded(
                f'{label} seed rate unit is unsupported.',
                SEED_RATE_UNIT_UNSUPPORTED,
            )
        _add_seed_rate_unit_constraint_error(errors, value_field, method, value, unit)

    def _validate_seed_rate_fields(self, attrs, errors, cultivation_types):
        """Validate the flat direct-sowing / pre-cultivation seed rate fields."""
        active_types = set(self._effective_cultivation_types(attrs, cultivation_types))
        self._validate_flat_seed_rate_pair(
            attrs,
            errors,
            method='direct_sowing',
            label='Direct sowing',
            value_field='seed_rate_direct_value',
            unit_field='seed_rate_direct_unit',
            allowed_units=SEED_RATE_UNITS,
            active='direct_sowing' in active_types,
        )
        self._validate_flat_seed_rate_pair(
            attrs,
            errors,
            method='pre_cultivation',
            label='Pre-cultivation',
            value_field='seed_rate_pre_cultivation_value',
            unit_field='seed_rate_pre_cultivation_unit',
            allowed_units=PRE_CULTIVATION_SEED_RATE_UNITS,
            active='pre_cultivation' in active_types,
        )

    def _validate_supplier_data_rows(self, attrs, errors):
        """Require a supplier on any non-empty supplier_data_input row."""
        supplier_data_input = attrs.get('supplier_data_input')
        if not isinstance(supplier_data_input, list):
            return
        existing_supplier_rows = {}
        if self.instance is not None:
            existing_supplier_rows = {row.id: row for row in self.instance.supplier_data.all()}

        supplier_data_errors = {}
        for index, row in enumerate(supplier_data_input):
            if not isinstance(row, dict) or _is_empty_supplier_data_payload(row):
                continue

            has_supplier = _supplier_data_payload_has_supplier(row)
            raw_row_id = row.get('id')
            try:
                row_id = int(raw_row_id)
            except (TypeError, ValueError):
                row_id = None
            if (
                not has_supplier
                and row_id is not None
                and row_id in existing_supplier_rows
                and 'supplier_id' not in row
                and 'supplier' not in row
            ):
                has_supplier = True

            if not has_supplier and _supplier_data_payload_has_information(row):
                supplier_data_errors[index] = {
                    'supplier_id': 'supplier_data_missing_supplier',
                }

        if supplier_data_errors:
            errors['supplier_data_input'] = supplier_data_errors

    def _resolve_supplier_from_name(self, attrs):
        """Prepare supplier_name without writing until the crop is saved.

        If supplier_id was explicitly provided (including null), respect it and
        do not implicitly override from supplier_name.
        """
        supplier_name = attrs.pop('supplier_name', None)
        supplier_explicitly_set = 'supplier' in attrs
        if not supplier_name or supplier_explicitly_set or attrs.get('supplier'):
            return
        project = self._resolve_project(attrs, instance_first=True)
        # No project means no tenant to own the supplier. This used to fall
        # back to re-creating the pre-multi-tenancy bootstrap project
        # (`gelawi-zwiebelzopf`, see migrations 0047/0051) and put the supplier
        # there, which silently gave the crop a supplier owned by a different
        # project — the same cross-tenant reference the validators below exist
        # to prevent. Callers outside a request cycle pass
        # `context={'project': project}` instead.
        if project is None:
            raise serializers.ValidationError(
                {'supplier_name': 'project_scope_unresolved'}
            )
        attrs['supplier'] = build_supplier_candidate(supplier_name, project)

    def _save_implicit_supplier(self, attrs: dict[str, Any]) -> None:
        candidate = attrs.get('supplier')
        if candidate is None or candidate.pk is not None:
            return
        attrs['supplier'] = save_supplier_candidate(candidate)
        errors: dict[str, Any] = {}
        self._validate_supplier_consistency(attrs, errors)
        if errors:
            raise serializers.ValidationError(errors)

    def _normalize_variety(self, attrs):
        """Keep variety optional for compatibility with existing API/tests."""
        if 'variety' not in attrs and not self.instance:
            attrs['variety'] = ''
        elif 'variety' in attrs:
            attrs['variety'] = (attrs.get('variety') or '').strip()

    def _validate_supplier_consistency(self, attrs, errors):
        """Suppliers and the product URL must match the active project/domains."""
        supplier = attrs.get('supplier', getattr(self.instance, 'supplier', None) if self.instance else None)
        project = attrs.get('project') or _resolve_active_project_from_serializer(self)
        image_file = attrs.get(
            'image_file',
            getattr(self.instance, 'image_file', None) if self.instance else None,
        )
        selected_supplier = attrs.get(
            'selected_seed_demand_supplier',
            getattr(self.instance, 'selected_seed_demand_supplier', None) if self.instance else None,
        )
        # These three fields accept any id in the deployment, so the project
        # comparison below is the only thing keeping a caller from pointing a
        # crop at another tenant's supplier or upload. If the project cannot be
        # resolved the comparison cannot run, and skipping it would silently
        # hand out exactly that: refuse instead, so a caller that forgets the
        # request/project context fails loudly rather than unguarded.
        scoped_relations = (
            ('image_file_id', image_file, 'image_file_project_mismatch'),
            ('supplier', supplier, 'supplier_project_mismatch'),
            (
                'selected_seed_demand_supplier',
                selected_supplier,
                'selected_supplier_project_mismatch',
            ),
        )
        for field_name, value, mismatch_code in scoped_relations:
            if value is None:
                continue
            if project is None:
                errors[field_name] = 'project_scope_unresolved'
            elif value.project_id != project.id:
                errors[field_name] = mismatch_code
        supplier_product_url = attrs.get(
            'supplier_product_url',
            getattr(self.instance, 'supplier_product_url', None) if self.instance else None,
        )
        if supplier_product_url:
            if not supplier or not is_supplier_domain(supplier_product_url, supplier):
                errors['supplier_product_url'] = {
                    'code': 'supplier_product_url_domain_mismatch',
                    'message': 'Supplier product URL must match supplier allowed domains.',
                }

    def _validate_seeding_requirement(self, attrs, errors):
        seeding_requirement = attrs.get('seeding_requirement', getattr(self.instance, 'seeding_requirement', None) if self.instance else None)
        seeding_requirement_type = attrs.get('seeding_requirement_type', getattr(self.instance, 'seeding_requirement_type', '') if self.instance else '')
        if seeding_requirement is None and seeding_requirement_type:
            errors['seeding_requirement'] = 'Seeding requirement value is required when seeding requirement type is set.'
        if seeding_requirement is not None and not seeding_requirement_type:
            errors['seeding_requirement_type'] = 'Seeding requirement type is required when seeding requirement is set.'

    def _run_model_clean(self, attrs):
        """Run Crop.clean on a throwaway instance without mutating the real one."""
        try:
            model_field_names = {field.name for field in Crop._meta.fields}

            if self.instance:
                temp_attrs = {}
                for field_name in model_field_names:
                    if field_name in attrs:
                        temp_attrs[field_name] = attrs[field_name]
                    elif field_name in (*PLANT_FAMILY_REFERENCE_FIELDS, 'general_crop'):
                        # The raw key is enough for clean(); no need to load the row.
                        attname = crop_field_attname(field_name)
                        temp_attrs[attname] = getattr(self.instance, attname)
                    elif hasattr(self.instance, field_name):
                        temp_attrs[field_name] = getattr(self.instance, field_name)
                temp_instance = Crop(**temp_attrs)
                temp_instance.pk = self.instance.pk
            else:
                temp_instance = Crop(**{k: v for k, v in attrs.items() if k in model_field_names})

            if not (temp_instance.variety or '').strip():
                temp_instance.general_crop_id = None

            # Validate without mutating the real instance.
            temp_instance.clean()
        except ValidationError as e:
            raise serializers.ValidationError(e.message_dict) from e


class CompactCropSerializer(CropSerializer):
    """Crop list record for agents (#2747): what identifies, filters and chooses a crop.

    Leaves out the notes, species translations and search names, supplier offers,
    pinned and pinnable library fields and the other long or nested values; the
    crop detail endpoint returns them.
    """

    class Meta(CropSerializer.Meta):
        fields = [
            'id',
            'name',
            'variety',
            'crop_display_name',
            'crop_species',
            'crop_species_scientific_name',
            'crop_family',
            'cultivation_types',
            'effective_planning_type',
            'growth_duration_days',
            'growth_duration_pre_cultivation_days',
            'growth_duration_direct_sowing_days',
            'tags',
            'source_public_crop',
            'deleted_at',
        ]
        read_only_fields = fields

    def to_representation(self, instance: Crop) -> dict[str, Any]:
        # Skip CropSerializer's additions (seed requirements, spacing and colour extras).
        return serializers.ModelSerializer.to_representation(self, instance)
