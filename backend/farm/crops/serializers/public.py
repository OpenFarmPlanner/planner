"""Serializer for the public crop library."""

from typing import Any
from urllib.parse import urlparse

from django.core.exceptions import ValidationError as ModelValidationError
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from accounts.public_identity import get_public_user_label as get_public_user_label
from config.languages import (
    DEFAULT_LANGUAGE_CODE,
    SUPPORTED_LANGUAGE_CODES,
    explicit_ui_language,
    normalize_language_tag,
    resolve_request_language,
)
from crops.models import CropSpecies
from crops.permissions import is_public_library_moderator
from crops.plant_family_serializers import PlantFamilyField, plant_family_display_name
from crops.serializers import (
    CropSpeciesGroupSummarySerializer,
    get_request_language,
    get_request_region,
)
from crops.species_groups import get_request_species_group_index
from crops.specific_properties import crop_specific_property_errors
from farm.agent_api.permissions import is_ordinary_api_credential
from farm.common.serializer_fields import (
    CentimetersField,
    CropLightField,
    EntryGrowthDurationAliasField,
    KeepStoredValuesMixin,
    LocalizedDecimalField,
    merge_field_kwargs,
    text_length_kwargs,
)
from farm.companion_notes import (
    localize_companions,
    note_language,
    validate_notes,
)
from farm.crop_number_ranges import CROP_NUMBER_RANGES
from farm.germination import complete_germination_write, germination_errors
from farm.growth_durations import GROWTH_DURATION_ALIAS, GROWTH_DURATION_FIELDS
from farm.models import (
    CropCompanion,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    PublicCropDiscussionComment,
    PublicCropDiscussionTopic,
    PublicCropReport,
    PublicCropRevision,
    PublicCropSpeciesRelinkRequest,
    PublicCropTradeNameEvent,
    SeedPackage,
    format_crop_display_name,
)
from farm.project_context import get_active_project_optional
from farm.services.crop_companions import CompanionRelationIndex, attach_relation_index
from farm.services.crop_display import format_crop_label
from farm.services.crop_inheritance import (
    GeneralCropIndex,
    build_general_crop_index,
    taxonomy_botanical_name_fallback,
)
from farm.services.crop_plant_health import canonical_public_plant_health
from farm.services.crop_species_change_pointers import cached_species_change_pointer
from farm.services.planning_type import PERENNIAL, apply_legacy_planning_type
from farm.services.public_crop_proposal_dedupe import values_updated_at
from farm.services.public_crop_proposals import proposal_base_status
from farm.services.public_crop_sync_state import LibrarySyncIndex, attach_library_sync_index
from farm.services.public_crops import (
    IMPORT_CANDIDATE_MATCH_TYPE_CHOICES,
    PUBLIC_CROP_EDITABLE_FIELDS,
    expand_entry_growth_duration,
    find_general_public_crop,
    is_project_crop_up_to_date,
    is_public_crop_contributor,
    public_crop_proposed_restore_version,
)
from farm.services.public_discussions import deletion_kind
from farm.services.public_pseudonyms import has_public_name, number_topic_authors
from farm.sowing_depth import SOWING_DEPTH_FIELDS, complete_single_depth_write, sowing_depth_errors

from .crops import CropSerializer, serialized_siblings
from .species_changes import SpeciesChangePointerSerializer

PUBLIC_CROP_PROPOSABLE_FIELDS = {
    'seed_type',
    'notes',
    'botanical_name',
    'crop_family',
    'nutrient_demand',
    'cultivation_type',
    'cultivation_types',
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
}


class PublicCropSeedPackageSerializer(serializers.Serializer):
    """Validate one seed-package snapshot embedded in public library JSON."""

    size_value = serializers.FloatField(min_value=1e-12)
    size_unit = serializers.ChoiceField(choices=SeedPackage.UNIT_CHOICES)
    evidence_text = serializers.CharField(required=False, allow_blank=True, max_length=200)
    last_seen_at = serializers.DateTimeField(required=False, allow_null=True)

    def to_internal_value(self, data: Any) -> dict[str, Any]:
        if not isinstance(data, dict):
            return super().to_internal_value(data)
        unknown_fields = sorted(set(data) - set(self.fields))
        if unknown_fields:
            raise serializers.ValidationError(
                f"Unsupported seed package fields: {', '.join(unknown_fields)}",
            )
        return super().to_internal_value(data)


class PublicCropCompanionSerializer(serializers.Serializer):
    """Validate one neighbour embedded in a public entry: a crop species or a family."""

    species = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    species_name = serializers.CharField(
        required=False, allow_blank=True, max_length=200, default='',
    )
    family = PlantFamilyField(required=False, allow_null=True)
    kind = serializers.ChoiceField(choices=CropCompanion.KIND_CHOICES)
    reason = serializers.ChoiceField(
        choices=CropCompanion.REASON_CHOICES, default=CropCompanion.REASON_OTHER,
    )
    note = serializers.CharField(required=False, allow_blank=True, max_length=500, trim_whitespace=False)
    notes = serializers.JSONField(required=False)
    note_language_code = serializers.CharField(required=False)
    is_species_group = serializers.BooleanField(required=False, write_only=True)

    def validate_notes(self, value: Any) -> dict[str, str]:
        return validate_notes(value)

    def validate_note_language_code(self, value: str) -> str:
        return note_language({}, value)

    def to_internal_value(self, data: Any) -> dict[str, Any]:
        if isinstance(data, dict):
            unknown_fields = sorted(set(data) - set(self.fields))
            if unknown_fields:
                raise serializers.ValidationError(
                    f"Unsupported neighbour fields: {', '.join(unknown_fields)}",
                )
        value = super().to_internal_value(data)
        value.pop('is_species_group', None)
        if bool(value.get('species')) == bool(value.get('family')):
            raise serializers.ValidationError('A neighbour names either a species or a family.')
        value.setdefault('species', None)
        # Stored as JSON: keep the family's botanical name, not the model instance.
        family = value.get('family')
        value['family'] = getattr(family, 'pk', family)
        return value


class PublicCropSerializer(serializers.ModelSerializer):
    """Public library entry, with both the resolved and the raw translations.

    ``display_name``/``description`` are what the app renders in the caller's
    language (after the standard fallback chain), while ``translations`` and
    ``crop_species_translations`` carry every stored language so editorial and
    moderation screens can edit any of them. ``variety`` (the original name),
    supplier, spacings and every numeric field are language-independent and
    served verbatim; ``variety_display`` adds the trade name of the request
    language, when one exists, without any language fallback.
    """

    growth_duration_days = EntryGrowthDurationAliasField(read_only=True)
    created_by_label = serializers.SerializerMethodField()
    is_contributor = serializers.SerializerMethodField(
        help_text='Whether the requesting user is the contributor who published this entry.',
    )
    crop_family = PlantFamilyField(read_only=True)
    light_requirement = CropLightField(read_only=True)
    crop_family_display_name = serializers.SerializerMethodField(
        help_text='Name of crop_family in the request language, or null.',
    )
    companions = serializers.SerializerMethodField()
    replaced_by = serializers.SerializerMethodField(
        help_text=(
            'For an entry a committed crop species change withdrew (status removed, reason '
            'species_change): the change and its output species, each with its published '
            'general entry (#2762). Null otherwise; a revert clears it.'
        ),
    )

    def get_companions(self, obj: PublicCrop) -> list[dict[str, Any]]:
        group_ids = get_request_species_group_index(self.context).group_ids()
        return localize_companions(
            obj.companions,
            note_language(self.context),
            obj.original_language_code or 'de',
            species_group_ids=group_ids,
        )

    crop_species_name = serializers.SerializerMethodField()
    crop_species_canonical_name = serializers.CharField(
        source='crop_species.name',
        read_only=True,
        default='',
    )
    specific_property_profile = serializers.CharField(
        source='crop_species.specific_property_profile', read_only=True, default='',
    )
    crop_species_translations = serializers.SerializerMethodField()
    crop_species_search_names = serializers.SerializerMethodField()
    # A `proposed` species is one a user suggested and no moderator has
    # reviewed yet. Entries published under it are usable but provisional, so
    # the UI marks them and blocks import/update/discussion until it is
    # reviewed — see docs/crop-library-architecture.md.
    crop_species_status = serializers.CharField(
        source='crop_species.status',
        read_only=True,
        default='',
    )
    crop_species_group = serializers.SerializerMethodField()
    eppo_code = serializers.SerializerMethodField()
    crop_species_scientific_name = serializers.SerializerMethodField(
        help_text=(
            'Read-only scientific name of the linked crop species, or empty string. A client '
            'shows it, marked as derived, only while the effective botanical_name is empty; '
            'it is never stored on the entry.'
        ),
    )
    display_name = serializers.SerializerMethodField()
    display_language_code = serializers.SerializerMethodField()
    description = serializers.SerializerMethodField()
    description_language_code = serializers.SerializerMethodField()
    translations = serializers.SerializerMethodField()
    variety_trade_name = serializers.SerializerMethodField(
        help_text=(
            'Trade name of the variety in the request language, or null. '
            'Never another language.'
        ),
    )
    variety_display = serializers.SerializerMethodField(
        help_text=(
            '"Trade name (original)" when a trade name exists in the request '
            'language, else the original name.'
        ),
    )
    trade_names = serializers.SerializerMethodField(
        help_text=(
            'Every stored trade name, keyed by language code: '
            '{"fr": {"name": ..., "source_url": ...}}.'
        ),
    )
    project_import_status = serializers.SerializerMethodField()
    imported_crops_count = serializers.SerializerMethodField()
    distance_within_row_cm = CentimetersField(source='distance_within_row_m', read_only=True)
    row_spacing_cm = CentimetersField(source='row_spacing_m', read_only=True)
    sowing_depth_cm = CentimetersField(source='sowing_depth_m', read_only=True)
    sowing_depth_max_cm = CentimetersField(source='sowing_depth_max_m', read_only=True)
    seed_requirements = serializers.SerializerMethodField()
    seed_rate_direct_value = serializers.SerializerMethodField()
    seed_rate_direct_unit = serializers.SerializerMethodField()
    seed_rate_pre_cultivation_value = serializers.SerializerMethodField()
    seed_rate_pre_cultivation_unit = serializers.SerializerMethodField()
    thousand_kernel_weight_g = LocalizedDecimalField(
        max_digits=6,
        decimal_places=2,
        read_only=True,
        allow_null=True,
    )
    field_provenance = serializers.SerializerMethodField(
        help_text='Own field-group provenance, curation status and protection flags (#2418).',
    )
    effective_field_provenance = serializers.SerializerMethodField(
        help_text=(
            'Effective field-group provenance including inherited species-level curation (#2418).'
        ),
    )

    class Meta:
        model = PublicCrop
        fields = [
            'id',
            'status',
            'removal_reason',
            'replaced_by',
            'name',
            'variety',
            'variety_trade_name',
            'variety_display',
            'trade_names',
            'notes',
            'crop_species',
            'crop_species_name',
            'crop_species_canonical_name',
            'crop_species_translations',
            'specific_property_profile',
            'crop_species_search_names',
            'crop_species_status',
            'crop_species_group',
            'eppo_code',
            'crop_species_scientific_name',
            'display_name',
            'display_language_code',
            'description',
            'description_language_code',
            'translations',
            'original_language_code',
            'botanical_name',
            'seed_type',
            'crop_family',
            'crop_family_display_name',
            'nutrient_demand',
            'cultivation_types',
            'cultivation_type',
            'growth_duration_days',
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
            'recommended_planning_type',
            'standing_time_years',
            'winter_hardiness',
            'harvest_method',
            'expected_yield',
            'average_harvest_piece_weight_g',
            'average_harvest_bunch_weight_g',
            'distance_within_row_m',
            'distance_within_row_cm',
            'row_spacing_m',
            'row_spacing_cm',
            'sowing_depth_m',
            'sowing_depth_cm',
            'sowing_depth_max_m',
            'sowing_depth_max_cm',
            'seed_rate_value',
            'seed_rate_unit',
            'seed_rate_by_cultivation',
            'seed_requirements',
            'seed_rate_direct_value',
            'seed_rate_direct_unit',
            'seed_rate_pre_cultivation_value',
            'seed_rate_pre_cultivation_unit',
            'thousand_kernel_weight_g',
            'seeding_requirement',
            'seeding_requirement_type',
            'display_color',
            'seed_packages',
            'companions',
            'field_provenance',
            'effective_field_provenance',
            'version',
            'published_at',
            'created_at',
            'updated_at',
            'created_by_label',
            'is_contributor',
            'source_project_crop',
            'source_project',
            'project_import_status',
            'imported_crops_count',
        ]
        read_only_fields = fields

    def _seed_rate_for_method(self, obj: PublicCrop, method: str) -> dict[str, Any] | None:
        method_specific = (obj.seed_rate_by_cultivation or {}).get(method)
        if method_specific:
            return method_specific
        if obj.cultivation_type == method or method in (obj.cultivation_types or []):
            if obj.seed_rate_value is not None or obj.seed_rate_unit:
                return {
                    'value': obj.seed_rate_value,
                    'unit': obj.seed_rate_unit,
                }
        return None

    def get_seed_requirements(self, obj: PublicCrop) -> dict[str, dict[str, Any]]:
        requirements = {}
        for method in ('direct_sowing', 'pre_cultivation'):
            entry = self._seed_rate_for_method(obj, method)
            if entry and entry.get('value') is not None and entry.get('unit'):
                requirements[method] = {
                    'value': entry['value'],
                    'unit': entry['unit'],
                }
        return requirements

    def get_seed_rate_direct_value(self, obj: PublicCrop) -> float | None:
        entry = self._seed_rate_for_method(obj, 'direct_sowing')
        return entry.get('value') if entry else None

    def get_seed_rate_direct_unit(self, obj: PublicCrop) -> str | None:
        entry = self._seed_rate_for_method(obj, 'direct_sowing')
        return entry.get('unit') if entry else None

    def get_seed_rate_pre_cultivation_value(self, obj: PublicCrop) -> float | None:
        entry = self._seed_rate_for_method(obj, 'pre_cultivation')
        return entry.get('value') if entry else None

    def get_seed_rate_pre_cultivation_unit(self, obj: PublicCrop) -> str | None:
        entry = self._seed_rate_for_method(obj, 'pre_cultivation')
        return entry.get('unit') if entry else None

    def get_crop_family_display_name(self, obj: PublicCrop) -> str | None:
        return plant_family_display_name(self.context, obj.crop_family_id)

    def get_created_by_label(self, obj: PublicCrop) -> str:
        return obj.created_by_label

    def get_is_contributor(self, obj: PublicCrop) -> bool:
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        return is_public_crop_contributor(public_crop=obj, user=user)

    def _general_crop_index(self, project_id: int | None) -> GeneralCropIndex:
        """The project's Sorte-to-Kultur fallback map, built at most once per project.

        Only the ``is_up_to_date`` field comparison needs it, and only for rows
        whose imported copy is behind the library version — so it is built
        lazily and shared across the whole list instead of once per row.
        """
        cache: dict[int | None, GeneralCropIndex] = getattr(self, '_cached_general_crop_indexes', None) or {}
        if project_id not in cache:
            cache[project_id] = build_general_crop_index(project_id)
            self._cached_general_crop_indexes = cache
        return cache[project_id]

    def get_project_import_status(self, obj: PublicCrop) -> dict[str, Any] | None:
        """Whether the active project already imported this entry, for the import button state.

        Relies on the view prefetching ``prefetched_project_crops`` (the
        active project's Crops linked to this public entry via
        ``source_public_crop``) so this stays a single extra query for
        the whole list rather than one per row.

        ``is_up_to_date`` answers what a re-import would do without performing
        one: true means the "update in project" action is a no-op, so the UI
        disables it instead of surfacing the no-op as a snackbar after the
        click.
        """
        crops = getattr(obj, 'prefetched_project_crops', None)
        if not crops:
            return None
        entry_is_general = not obj.variety_normalized
        crop = next(
            (item for item in crops if (item.variety_normalized is None) == entry_is_general),
            crops[0],
        )
        relation_indexes = self.context.setdefault('_companion_relation_index_by_project', {})
        if crop.project_id not in relation_indexes:
            relation_indexes[crop.project_id] = CompanionRelationIndex(crop.project_id)
        attach_relation_index(crop, relation_indexes[crop.project_id])
        attach_library_sync_index(crop, self._library_sync_index())
        # `is_project_crop_up_to_date` answers from these two fields alone for
        # a pristine copy at the library version, so the index query is only
        # worth paying for otherwise.
        needs_field_diff = (
            crop.is_modified_from_source or crop.source_public_version != obj.version
        )
        return {
            'crop_id': crop.id,
            'crop_name': format_crop_label(crop, self._language(), self._region()),
            'is_modified_from_source': crop.is_modified_from_source,
            'is_up_to_date': is_project_crop_up_to_date(
                crop,
                obj,
                self._general_crop_index(crop.project_id) if needs_field_diff else None,
            ),
        }

    def _library_sync_index(self) -> LibrarySyncIndex:
        """Baselines and contribution decisions of every project copy on the page."""
        return self.context.setdefault('_library_sync_index', LibrarySyncIndex(lambda: [
            crop for entry in serialized_siblings(self)
            for crop in getattr(entry, 'prefetched_project_crops', None) or ()
        ]))

    def _language(self) -> str:
        request = self.context.get('request')
        return resolve_request_language(request) if request is not None else DEFAULT_LANGUAGE_CODE

    def _region(self) -> str:
        request = self.context.get('request')
        if request is None:
            return ''
        active_project = getattr(request, 'active_project', None)
        if active_project is None:
            active_project = get_active_project_optional(request)
        return getattr(active_project, 'region', '') if active_project is not None else ''

    @extend_schema_field(SpeciesChangePointerSerializer(allow_null=True))
    def get_replaced_by(self, obj: PublicCrop) -> dict[str, Any] | None:
        return cached_species_change_pointer(
            self.context,
            obj,
            batch=lambda: serialized_siblings(self),
            language_code=self._language(),
        )

    def get_crop_species_name(self, obj: PublicCrop) -> str:
        """Species name in the caller's language; never empty, never an id."""
        return obj.display_name(self._language(), self._region())[0]

    def get_display_name(self, obj: PublicCrop) -> str:
        return obj.display_name(self._language(), self._region())[0]

    def get_display_language_code(self, obj: PublicCrop) -> str:
        """Language the name came from — '' means "no real translation exists"."""
        return obj.display_name(self._language(), self._region())[1]

    def get_description(self, obj: PublicCrop) -> str:
        return obj.localized_description(self._language())[0]

    def get_description_language_code(self, obj: PublicCrop) -> str | None:
        return obj.localized_description(self._language())[1]

    def get_translations(self, obj: PublicCrop) -> dict[str, str]:
        return obj.descriptions_by_language()

    def get_variety_trade_name(self, obj: PublicCrop) -> str | None:
        return obj.variety_trade_name(self._language())

    def get_variety_display(self, obj: PublicCrop) -> str:
        return obj.variety_display(self._language())

    def get_trade_names(self, obj: PublicCrop) -> dict[str, dict[str, str]]:
        return obj.trade_names_by_language()

    def get_crop_species_translations(self, obj: PublicCrop) -> dict[str, str]:
        if obj.crop_species is None:
            return {}
        return obj.crop_species.translations_by_language()

    def get_crop_species_search_names(self, obj: PublicCrop) -> list[str]:
        if obj.crop_species is None:
            return []
        return obj.crop_species.search_names()

    @extend_schema_field(CropSpeciesGroupSummarySerializer(allow_null=True))
    def get_crop_species_group(self, obj: PublicCrop) -> dict[str, Any] | None:
        if obj.crop_species is None:
            return None
        index = get_request_species_group_index(self.context)
        return index.serialize_group_for(
            obj.crop_species,
            get_request_language(self.context),
            get_request_region(self.context),
        )

    def get_crop_species_scientific_name(self, obj: PublicCrop) -> str:
        if not obj.crop_species_id:
            return ''
        return taxonomy_botanical_name_fallback(obj.crop_species, None)

    def get_eppo_code(self, obj: PublicCrop) -> str:
        return obj.crop_species.eppo_code if obj.crop_species_id else ''

    def get_imported_crops_count(self, obj: PublicCrop) -> int:
        """How many project crops (across all projects) are linked to this entry.

        Shown to admins editing a public entry so a rename's blast radius is
        visible before saving. The list/retrieve queryset annotates this
        directly (a single JOIN, no per-row query); the fallback count only
        runs for objects built outside that queryset, such as the instance
        returned right after a direct edit.
        """
        annotated = getattr(obj, 'imported_crops_count', None)
        if annotated is not None:
            return annotated
        return obj.imported_crops.filter(deleted_at__isnull=True).count()

    def get_field_provenance(self, obj: PublicCrop) -> dict[str, dict[str, Any]]:
        from farm.services.public_crop_provenance import sanitize_field_provenance_map

        return sanitize_field_provenance_map(obj.field_provenance)

    def _species_entry_from_page(self, obj: PublicCrop) -> PublicCrop | None:
        attached = getattr(obj, '_species_entry_for_provenance', None)
        if attached is not None:
            return attached
        if not (obj.variety or '').strip() or not obj.crop_species_id:
            return None
        cache = self.context.get('_page_species_entries')
        if cache is None:
            cache = {}
            parent_items = getattr(getattr(self, 'parent', None), 'instance', None)
            if isinstance(parent_items, list | tuple):
                for item in parent_items:
                    if (
                        isinstance(item, PublicCrop)
                        and item.crop_species_id
                        and not (item.variety or '').strip()
                        and item.status == PublicCrop.STATUS_PUBLISHED
                    ):
                        cache[item.crop_species_id] = item
            self.context['_page_species_entries'] = cache
        return cache.get(obj.crop_species_id)

    def get_effective_field_provenance(self, obj: PublicCrop) -> dict[str, dict[str, Any]]:
        from farm.services.public_crop_provenance import effective_field_provenance_map

        return effective_field_provenance_map(
            obj, species_entry=self._species_entry_from_page(obj),
        )

    def to_representation(self, instance: PublicCrop) -> dict[str, Any]:
        """Hide the publisher's project and crop IDs from ordinary API credentials (#2693).

        Both IDs point into another account's project and are of no use to an
        agent, so a token or MCP connection without direct library edit gets
        ``null``; browser sessions and direct-edit tokens keep them.
        """
        data = super().to_representation(instance)
        if is_ordinary_api_credential(self.context.get('request')):
            data['source_project_crop'] = None
            data['source_project'] = None
        return data


# The same text limits as project crops, so a published crop always fits.
LIBRARY_TEXT_LIMITS = text_length_kwargs(
    notes=('notes',), texts=('germination_pretreatment', 'pests_diseases'),
)


class PublicCropUpdateSerializer(KeepStoredValuesMixin, serializers.ModelSerializer):
    # The project crops' ranges and text limits (#1252); stored values still pass.
    stored_value_fields = (*CROP_NUMBER_RANGES, *LIBRARY_TEXT_LIMITS)
    base_version = serializers.IntegerField(required=False, min_value=1, write_only=True)
    field_provenance = serializers.JSONField(required=False, write_only=True)
    seed_packages = PublicCropSeedPackageSerializer(many=True, required=False)
    companions = PublicCropCompanionSerializer(many=True, required=False)
    crop_family = PlantFamilyField()
    light_requirement = CropLightField(required=False)
    growth_duration_days = serializers.IntegerField(
        required=False, allow_null=True, **CROP_NUMBER_RANGES[GROWTH_DURATION_ALIAS],
        help_text='Deprecated alias for the growth duration of the default cultivation type.',
    )

    class Meta:
        model = PublicCrop
        fields = [
            *PUBLIC_CROP_EDITABLE_FIELDS, GROWTH_DURATION_ALIAS, 'base_version',
            'field_provenance',
        ]
        extra_kwargs = merge_field_kwargs({
            'notes': {'required': False, 'allow_blank': True},
            'nutrient_demand': {'required': False, 'allow_blank': True},
            'seed_type': {'required': False, 'allow_blank': True},
            'cultivation_type': {'required': False, 'allow_blank': True},
            'harvest_method': {'required': False, 'allow_blank': True},
            'pests_diseases': {'required': False, 'allow_blank': True},
            'water_requirement': {'required': False, 'allow_blank': True},
            'life_cycle': {'required': False, 'allow_blank': True},
            'recommended_planning_type': {'required': False, 'allow_blank': True},
            'winter_hardiness': {'required': False, 'allow_blank': True},
            'seed_rate_unit': {'required': False, 'allow_null': True, 'allow_blank': True},
            'seeding_requirement_type': {'required': False, 'allow_blank': True},
            'display_color': {'read_only': True},
        }, CROP_NUMBER_RANGES, LIBRARY_TEXT_LIMITS)

    def validate_field_provenance(self, value: Any) -> dict[str, dict[str, Any] | None]:
        from farm.services.public_crop_provenance import validate_moderator_provenance_updates

        return validate_moderator_provenance_updates(value)

    def validate_plant_health(self, value: Any) -> dict | None:
        try:
            return canonical_public_plant_health(
                value, existing_value=getattr(self.instance, 'plant_health', None),
            )
        except ModelValidationError as error:
            raise serializers.ValidationError(error.messages) from error

    def validate_companions(self, value: list[dict[str, Any]]) -> list[dict[str, Any]]:
        language = note_language(self.context, self.context.get('companion_legacy_language'))
        return [
            item if 'notes' in item and 'note_language_code' not in item
            else {**item, 'note_language_code': item.get('note_language_code', language)}
            for item in value
        ]

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if self.instance is not None:
            attrs = expand_entry_growth_duration(self.instance, attrs)
        complete_germination_write(attrs, self.instance)
        complete_single_depth_write(attrs)
        errors = {
            **germination_errors(self.instance, attrs),
            **crop_specific_property_errors(self.instance, attrs),
            **sowing_depth_errors(self.instance, attrs),
        }
        seed_type = attrs.get('seed_type', getattr(self.instance, 'seed_type', ''))
        variety = attrs.get('variety', getattr(self.instance, 'variety', ''))
        if seed_type and not (variety or '').strip():
            errors['seed_type'] = 'Seed type can only be set on a variety.'
        self._validate_standing_time(attrs, errors)
        if errors:
            raise serializers.ValidationError(errors)
        incoming_fields = set(getattr(self, 'initial_data', {}) or {})
        allowed_fields = set(self.Meta.fields)
        unknown_fields = sorted(incoming_fields - allowed_fields)
        if unknown_fields:
            raise serializers.ValidationError({
                'non_field_errors': [f"Unsupported public crop fields: {', '.join(unknown_fields)}"],
            })
        if 'crop_family' in attrs:
            # The edit service compares and snapshots plain values, so hand it
            # the botanical-name key rather than the PlantFamily row.
            attrs['crop_family'] = getattr(attrs['crop_family'], 'pk', None)
        return attrs

    def _validate_standing_time(self, attrs: dict[str, Any], errors: dict) -> None:
        """A perennial recommendation needs a productive lifespan, own or inherited (#2395).

        A single-cycle recommendation keeps a stored lifespan; the botanical
        life cycle no longer decides either.
        """
        apply_legacy_planning_type(
            attrs, getattr(self, 'initial_data', None), target='recommended_planning_type',
        )
        fields = ('variety', 'recommended_planning_type', 'standing_time_years')
        if self.instance is not None and not any(
            field in attrs and attrs[field] != getattr(self.instance, field) for field in fields
        ):
            return
        variety, recommendation, standing_time = (
            attrs.get(field, getattr(self.instance, field, None)) for field in fields
        )
        species = getattr(self.instance, 'crop_species', None)
        needs_parent_value = not recommendation or (
            recommendation == PERENNIAL and not standing_time
        )
        general = None
        if variety and species and needs_parent_value:
            general = find_general_public_crop(species)
        effective = recommendation or getattr(general, 'recommended_planning_type', '')
        if effective != PERENNIAL:
            return
        effective_standing_time = standing_time or getattr(general, 'standing_time_years', None)
        if not effective_standing_time:
            errors['standing_time_years'] = (
                'A productive lifespan is required for a perennial planting recommendation.'
            )
        elif standing_time is None:
            attrs['standing_time_years'] = effective_standing_time


class PublicCropTranslationsUpdateSerializer(serializers.Serializer):
    """Validates a ``{language_code: description}`` map before it is stored."""

    translations = serializers.DictField(child=serializers.CharField(allow_blank=True, trim_whitespace=False))

    def validate_translations(self, value: dict[str, str]) -> dict[str, str]:
        cleaned: dict[str, str] = {}
        for language_code, description in value.items():
            normalized = normalize_language_tag(language_code)
            if not normalized:
                allowed = ', '.join(SUPPORTED_LANGUAGE_CODES)
                raise serializers.ValidationError(
                    f'Unsupported language code "{language_code}". Allowed values: {allowed}.',
                )
            cleaned[normalized] = description
        if not cleaned:
            raise serializers.ValidationError('At least one language version is required.')
        return cleaned


def _supported_language_code(value: str) -> str:
    normalized = normalize_language_tag(value)
    if not normalized:
        allowed = ', '.join(SUPPORTED_LANGUAGE_CODES)
        raise serializers.ValidationError(
            f'Unsupported language code "{value}". Allowed values: {allowed}.',
        )
    return normalized


class PublicCropTradeNameValueSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200, allow_blank=True)
    source_url = serializers.URLField(max_length=500, allow_blank=True, required=False, default='')

    def validate_source_url(self, value: str) -> str:
        # URLField also accepts ftp:// and friends; a source link is rendered
        # as a clickable link for every library user, so only web links pass.
        if value and urlparse(value).scheme not in {'http', 'https'}:
            raise serializers.ValidationError('Only http and https links are allowed.')
        return value


class PublicCropTradeNamesUpdateSerializer(serializers.Serializer):
    """``{language_code: {name, source_url} | null}`` plus optional ``expected`` names.

    Omitted languages stay untouched; ``null`` or a blank name removes one.
    """

    trade_names = serializers.DictField(
        child=PublicCropTradeNameValueSerializer(allow_null=True),
        allow_empty=False,
    )
    expected = serializers.DictField(
        child=serializers.CharField(allow_null=True, allow_blank=True, max_length=200),
        required=False,
    )

    def validate_trade_names(self, value: dict[str, Any]) -> dict[str, dict[str, str] | None]:
        cleaned: dict[str, dict[str, str] | None] = {}
        for language_code, entry in value.items():
            normalized = _supported_language_code(language_code)
            if normalized in cleaned:
                raise serializers.ValidationError(f'Duplicate language "{normalized}".')
            cleaned[normalized] = dict(entry) if entry is not None else None
        return cleaned

    def validate_expected(self, value: dict[str, str | None]) -> dict[str, str | None]:
        return {
            _supported_language_code(language_code): name
            for language_code, name in value.items()
        }


class PublicCropTradeNameEventSerializer(serializers.ModelSerializer):
    """Expects ``anonymous_numbers`` (see ``public_pseudonyms``) in the context."""

    created_by_label = serializers.SerializerMethodField()
    created_by_anonymous_number = serializers.SerializerMethodField()

    class Meta:
        model = PublicCropTradeNameEvent
        fields = [
            'id',
            'language_code',
            'action',
            'old_name',
            'new_name',
            'old_source_url',
            'new_source_url',
            'reverted_event',
            'origin_api',
            'created_by_label',
            'created_by_anonymous_number',
            'created_at',
        ]
        read_only_fields = fields

    def get_created_by_label(self, obj: PublicCropTradeNameEvent) -> str:
        return get_public_user_label(obj.created_by)

    def get_created_by_anonymous_number(self, obj: PublicCropTradeNameEvent) -> int | None:
        return _anonymous_number(self.context.get('anonymous_numbers', {}), obj.created_by_id)


class PublicCropTradeNameReportCreateSerializer(serializers.Serializer):
    language_code = serializers.CharField(max_length=10)
    reason = serializers.ChoiceField(choices=PublicCropReport.REASON_CHOICES)
    note = serializers.CharField(max_length=2000, allow_blank=True, required=False, default='')

    def validate_language_code(self, value: str) -> str:
        return _supported_language_code(value)


class PublicCropReportResolveSerializer(serializers.Serializer):
    status = serializers.ChoiceField(
        choices=[PublicCropReport.STATUS_RESOLVED, PublicCropReport.STATUS_DISMISSED],
    )
    note = serializers.CharField(max_length=2000, allow_blank=True, required=False, default='')


class PublicCropReportSerializer(serializers.ModelSerializer):
    """A report as the moderation queue shows it, with the name it is about now.

    Reporter identity stays as private as everywhere else in the library: the
    public display name only, never an email address or username.
    """

    public_crop_name = serializers.CharField(source='public_crop.name', read_only=True)
    public_crop_variety = serializers.CharField(source='public_crop.variety', read_only=True)
    current_name = serializers.SerializerMethodField()
    reported_by_label = serializers.SerializerMethodField()

    class Meta:
        model = PublicCropReport
        fields = [
            'id',
            'public_crop',
            'public_crop_name',
            'public_crop_variety',
            'subject',
            'language_code',
            'reported_name',
            'current_name',
            'reason',
            'note',
            'status',
            'reported_by_label',
            'resolution_note',
            'resolved_at',
            'created_at',
        ]
        read_only_fields = fields

    def get_current_name(self, obj: PublicCropReport) -> str | None:
        for trade_name in obj.public_crop.trade_names.all():
            if trade_name.language_code == obj.language_code:
                return trade_name.name
        return None

    def get_reported_by_label(self, obj: PublicCropReport) -> str:
        return get_public_user_label(obj.reported_by)


class PublicCropRevertSerializer(serializers.Serializer):
    version = serializers.IntegerField(min_value=1)
    base_version = serializers.IntegerField(required=False, min_value=1)


class PublicCropSpeciesRelinkSerializer(serializers.Serializer):
    """Payload of the moderator/admin species-relink and name-repair action.

    Deliberately carries no ``name``: the public crop-type name is always
    derived from ``crop_species``, so unknown fields (including ``name``) are
    explicitly rejected. ``variety`` may move alongside the species correction
    — splitting a too-general species into more specific ones usually means
    each Sorte's variety needs correcting in the same step. ``base_version`` is
    optional for browser sessions and required for API tokens.
    """

    crop_species = serializers.PrimaryKeyRelatedField(queryset=CropSpecies.objects.all())
    variety = serializers.CharField(required=False, allow_blank=True, max_length=200)
    note = serializers.CharField(required=False, allow_blank=True, max_length=2000)
    base_version = serializers.IntegerField(required=False, min_value=1, write_only=True)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        incoming_fields = set(getattr(self, 'initial_data', {}) or {})
        unknown_fields = sorted(incoming_fields - set(self.fields))
        if unknown_fields:
            raise serializers.ValidationError({
                'non_field_errors': [
                    f"Unsupported relink fields: {', '.join(unknown_fields)}",
                ],
            })
        return attrs


class PublicCropSpeciesRelinkRequestSerializer(serializers.ModelSerializer):
    requested_by_label = serializers.SerializerMethodField()

    class Meta:
        model = PublicCropSpeciesRelinkRequest
        fields = [
            'id',
            'public_crop',
            'from_crop_species',
            'to_crop_species',
            'to_variety',
            'status',
            'note',
            'resolution_note',
            'requested_by_label',
            'created_at',
            'resolved_at',
        ]
        read_only_fields = fields

    def get_requested_by_label(self, obj: PublicCropSpeciesRelinkRequest) -> str:
        return get_public_user_label(obj.requested_by)


def _anonymous_number(numbers: dict[int, int], user_id: int | None) -> int | None:
    return numbers.get(user_id) if user_id is not None else None


class PublicCropRevisionSerializer(serializers.ModelSerializer):
    """Expects ``anonymous_numbers`` (see ``public_pseudonyms``) in the context.

    ``show_api_token_prefix`` in the context reveals which API token wrote a
    version (#2761) and who prepared a change a moderator confirmed (#2931);
    without it both are ``None``. The confirming moderator is ``created_by``.
    """

    created_by_label = serializers.SerializerMethodField()
    created_by_anonymous_number = serializers.SerializerMethodField()
    field_provenance = serializers.SerializerMethodField()
    origin_api_token_prefix = serializers.SerializerMethodField()
    prepared_by_label = serializers.SerializerMethodField()

    class Meta:
        model = PublicCropRevision
        fields = [
            'id',
            'public_crop',
            'version',
            'action',
            'snapshot',
            'field_provenance',
            'changed_fields',
            'restored_from_version',
            'created_by_label',
            'created_by_anonymous_number',
            'origin_api',
            'origin_declared_agent',
            'origin_api_token_prefix',
            'prepared_by_label',
            'created_at',
        ]
        read_only_fields = fields

    def get_created_by_label(self, obj: PublicCropRevision) -> str:
        return get_public_user_label(obj.created_by)

    def get_prepared_by_label(self, obj: PublicCropRevision) -> str | None:
        if not self.context.get('show_api_token_prefix') or obj.prepared_by_id is None:
            return None
        return get_public_user_label(obj.prepared_by)

    def get_origin_api_token_prefix(self, obj: PublicCropRevision) -> str | None:
        if not self.context.get('show_api_token_prefix'):
            return None
        return obj.origin_api_token_prefix or None

    def get_created_by_anonymous_number(self, obj: PublicCropRevision) -> int | None:
        return _anonymous_number(self.context.get('anonymous_numbers', {}), obj.created_by_id)

    def get_field_provenance(self, obj: PublicCropRevision) -> dict[str, dict[str, Any]]:
        from farm.services.public_crop_provenance import sanitize_field_provenance_map

        return sanitize_field_provenance_map(obj.field_provenance)


class PublicCropDiscussionCommentSerializer(serializers.ModelSerializer):
    created_by_label = serializers.SerializerMethodField()
    created_by_anonymous_number = serializers.SerializerMethodField()
    is_own = serializers.SerializerMethodField()
    is_topic_starter = serializers.SerializerMethodField()
    deletion_kind = serializers.SerializerMethodField()
    delete_blocked_reason = serializers.SerializerMethodField()
    is_edited = serializers.SerializerMethodField()
    can_edit = serializers.SerializerMethodField()
    can_delete = serializers.SerializerMethodField()
    can_moderate = serializers.SerializerMethodField()

    class Meta:
        model = PublicCropDiscussionComment
        fields = [
            'id',
            'topic',
            'parent',
            'body',
            'created_by_label',
            'created_by_anonymous_number',
            'is_own',
            'is_topic_starter',
            'created_at',
            'updated_at',
            'deleted_at',
            'deletion_kind',
            'delete_blocked_reason',
            'is_edited',
            'can_edit',
            'can_delete',
            'can_moderate',
        ]
        read_only_fields = [
            'id',
            'topic',
            'created_by_label',
            'created_by_anonymous_number',
            'is_own',
            'is_topic_starter',
            'created_at',
            'updated_at',
            'deleted_at',
            'deletion_kind',
            'delete_blocked_reason',
            'is_edited',
            'can_edit',
            'can_delete',
            'can_moderate',
        ]

    def get_fields(self) -> dict[str, serializers.Field]:
        fields = super().get_fields()
        if self.instance is not None:
            # A reply keeps its place: an edit changes the body only (#1252).
            fields['parent'] = serializers.PrimaryKeyRelatedField(read_only=True)
        return fields

    def to_representation(self, instance: PublicCropDiscussionComment) -> dict[str, Any]:
        data = super().to_representation(instance)
        if instance.deleted_at:
            # Moderation removals keep the original text in the database only.
            data['body'] = ''
        return data

    def get_created_by_label(self, obj: PublicCropDiscussionComment) -> str:
        return get_public_user_label(obj.created_by)

    def get_created_by_anonymous_number(self, obj: PublicCropDiscussionComment) -> int | None:
        # List views pass the topic's numbers once; single comments compute them.
        numbers = self.context.get('anonymous_numbers')
        if numbers is None:
            numbers = number_topic_authors(obj.topic)
        return _anonymous_number(numbers, obj.created_by_id)

    def get_is_own(self, obj: PublicCropDiscussionComment) -> bool:
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        return bool(user and user.is_authenticated and obj.created_by_id == user.id)

    def get_is_topic_starter(self, obj: PublicCropDiscussionComment) -> bool:
        return obj.created_by_id is not None and obj.created_by_id == obj.topic.created_by_id

    def get_deletion_kind(self, obj: PublicCropDiscussionComment) -> str | None:
        return deletion_kind(obj)

    def get_delete_blocked_reason(self, obj: PublicCropDiscussionComment) -> str | None:
        if obj.deleted_at:
            return None
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not user or not user.is_authenticated:
            return None
        if obj.created_by_id != user.id:
            return None
        root_comment_id = self.context.get('root_comment_id')
        visible_reply_exists = bool(self.context.get('visible_reply_exists'))
        if root_comment_id == obj.id and visible_reply_exists:
            return 'visible_replies'
        return None

    def get_is_edited(self, obj: PublicCropDiscussionComment) -> bool:
        return bool(obj.edited_at and not obj.deleted_at)

    def get_can_edit(self, obj: PublicCropDiscussionComment) -> bool:
        return not obj.deleted_at and self._is_author(obj)

    def get_can_delete(self, obj: PublicCropDiscussionComment) -> bool:
        if obj.deleted_at or not self._is_author(obj):
            return False
        root_comment_id = self.context.get('root_comment_id')
        if root_comment_id is None:
            root_comment_id = obj.topic.comments.order_by('created_at', 'id').values_list('id', flat=True).first()
        if obj.id != root_comment_id:
            return True
        return not bool(self.context.get('visible_reply_exists'))

    def get_can_moderate(self, obj: PublicCropDiscussionComment) -> bool:
        if obj.deleted_at or self._is_author(obj):
            return False
        request = self.context.get('request')
        return is_public_library_moderator(getattr(request, 'user', None))

    def _is_author(self, obj: PublicCropDiscussionComment) -> bool:
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        return bool(user and user.is_authenticated and obj.created_by_id == user.id)

    def validate_body(self, value: str) -> str:
        value = value.strip()
        if not value:
            raise serializers.ValidationError('Comment must not be empty.')
        return value


class PublicCropDiscussionTopicSerializer(serializers.ModelSerializer):
    created_by_label = serializers.SerializerMethodField()
    created_by_anonymous_number = serializers.SerializerMethodField()
    version = serializers.IntegerField(source='revision.version', read_only=True)
    comment_count = serializers.IntegerField(read_only=True)
    last_activity_at = serializers.DateTimeField(read_only=True)
    last_comment_preview = serializers.CharField(read_only=True, allow_blank=True, allow_null=True)

    class Meta:
        model = PublicCropDiscussionTopic
        fields = [
            'id',
            'public_crop',
            'title',
            'created_by_label',
            'created_by_anonymous_number',
            'created_at',
            'revision',
            'version',
            'comment_count',
            'last_activity_at',
            'last_comment_preview',
        ]
        read_only_fields = [
            'id',
            'public_crop',
            'created_by_label',
            'created_by_anonymous_number',
            'created_at',
            'version',
            'comment_count',
            'last_activity_at',
            'last_comment_preview',
        ]

    def get_created_by_label(self, obj: PublicCropDiscussionTopic) -> str:
        return get_public_user_label(obj.created_by)

    def get_created_by_anonymous_number(self, obj: PublicCropDiscussionTopic) -> int | None:
        # The starter is always the first participant of their own topic.
        if obj.created_by is None or has_public_name(obj.created_by):
            return None
        return 1


class PublicCropChangeProposalBulkApprovalItemSerializer(serializers.Serializer):
    """One proposal of a bulk approval with the state the moderator reviewed (#2394)."""

    proposal = serializers.IntegerField(min_value=1)
    expected_version = serializers.IntegerField(min_value=0)
    expected_proposal_updated_at = serializers.CharField()
    expected_proposal_revision = serializers.IntegerField(min_value=1)


class PublicCropChangeProposalBulkApprovalSerializer(serializers.Serializer):
    """The explicitly selected proposals of a bulk approval (#2394).

    ``complete_package`` names the change package a moderator confirmed
    (#2931): every item must be a change of that package. A package closes
    once none of its changes waits, after this batch or a later decision, so
    the token's next change starts a new one.
    """

    items = serializers.ListField(
        child=PublicCropChangeProposalBulkApprovalItemSerializer(), allow_empty=False,
    )
    complete_package = serializers.IntegerField(min_value=1, required=False)

    def validate_items(self, value: list[dict[str, Any]]) -> list[dict[str, Any]]:
        ids = [item['proposal'] for item in value]
        if len(ids) != len(set(ids)):
            raise serializers.ValidationError('Each proposal can be selected only once.')
        return value


def _stored_name_language(entry: PublicCrop, stored_name: str) -> str:
    """Language the entry's stored name really is in, or ``''`` if no translation shows it."""
    if entry.crop_species_id is None or entry.crop_species is None:
        return entry.original_language_code or ''
    wanted = stored_name.casefold()
    matching = [
        translation.language_code
        for translation in entry.crop_species.translations.all()
        if (translation.common_name or '').strip().casefold() == wanted
    ]
    if entry.original_language_code in matching:
        return entry.original_language_code
    return matching[0] if matching else ''


class PublicCropChangeProposalSerializer(serializers.ModelSerializer):
    proposed_by_label = serializers.SerializerMethodField()
    reviewed_by_label = serializers.SerializerMethodField()
    restore_version = serializers.SerializerMethodField()
    # The moderation queue lists proposals across crops, so a row has to name
    # its entry without a second request per row. Reads a FK, so the listing
    # queryset must `select_related('public_crop')` — see
    # farm/tests/test_api_query_counts.py.
    public_crop_label = serializers.SerializerMethodField()
    # The entry's own stored name, never localized (#2757).
    public_crop_name = serializers.CharField(source='public_crop.name', read_only=True)
    # The crop species behind the entry, for the queue's crop filter (#2757).
    public_crop_species_id = serializers.IntegerField(
        source='public_crop.crop_species_id', read_only=True, allow_null=True,
    )
    # Species name in the moderator's language; the stored name without a species.
    public_crop_species_name = serializers.SerializerMethodField()
    # The stored name and its language, only when it differs from the species
    # name shown (#2757); ``''`` language when the name's origin is unknown.
    public_crop_original_name = serializers.SerializerMethodField()
    public_crop_original_language_code = serializers.SerializerMethodField()
    # The entry version a moderator reviews, sent back on approval (#2414).
    public_crop_version = serializers.IntegerField(source='public_crop.version', read_only=True)
    base_status = serializers.SerializerMethodField()
    proposed_provenance = serializers.JSONField(required=False, default=dict)
    # The account behind the proposal, for a moderator's trust decision
    # (#2419); ``None`` for everyone else and for every API token.
    contributor_id = serializers.SerializerMethodField()
    # The contributor's explicit UI language setting, for a moderator's browser
    # session only (#3163); ``None`` when ``auto``, missing, deleted, or for
    # anyone else and for every API token.
    contributor_language = serializers.SerializerMethodField()
    paired_contribution = serializers.PrimaryKeyRelatedField(read_only=True)
    routing = serializers.JSONField(read_only=True)
    # The change package of a change a moderator's token prepared (#2931).
    package = serializers.PrimaryKeyRelatedField(read_only=True)
    # A prepared crop species correction: target species and its name, the
    # variety it sets (absent: unchanged) and the note; ``None`` otherwise.
    species_correction = serializers.SerializerMethodField()
    values_updated_at = serializers.SerializerMethodField()

    class Meta:
        model = PublicCropChangeProposal
        fields = [
            'id',
            'public_crop',
            'public_crop_label',
            'public_crop_name',
            'public_crop_species_id',
            'public_crop_species_name',
            'public_crop_original_name',
            'public_crop_original_language_code',
            'public_crop_version',
            'kind',
            'origin_api',
            'origin_declared_agent',
            'summary',
            'proposed_data',
            'proposed_provenance',
            'base_version',
            'base_status',
            'revision',
            'status',
            'proposed_by_label',
            'reviewed_by_label',
            'restore_version',
            'review_note',
            'group_decisions',
            'reviewed_at',
            'contributor_id',
            'contributor_language',
            'paired_contribution',
            'routing',
            'package',
            'species_correction',
            'values_updated_at',
            'created_at',
            'updated_at',
        ]
        read_only_fields = [
            'id',
            'public_crop',
            'public_crop_label',
            'public_crop_name',
            'public_crop_species_id',
            'public_crop_species_name',
            'public_crop_original_name',
            'public_crop_original_language_code',
            'public_crop_version',
            'kind',
            'origin_api',
            'origin_declared_agent',
            'base_version',
            'base_status',
            'revision',
            'status',
            'proposed_by_label',
            'reviewed_by_label',
            'restore_version',
            'review_note',
            'group_decisions',
            'reviewed_at',
            'created_at',
            'updated_at',
        ]

    @extend_schema_field(serializers.DateTimeField(allow_null=True))
    def get_values_updated_at(self, obj: PublicCropChangeProposal) -> str | None:
        return values_updated_at(obj)

    def _localized_names(self, obj: PublicCropChangeProposal) -> tuple[str, str, str]:
        """``(species name, original name, original language)`` in the caller's language.

        Resolved like the crop library (``PublicCrop.display_name``). The
        original name is ``''`` when it equals the shown name; its language is
        ``''`` when no species translation attests where the stored name comes
        from, so a fallback name is never labelled with a language it is not in.
        """
        cached = getattr(obj, '_localized_names_cache', None)
        if cached is not None:
            return cached
        entry = obj.public_crop
        request = self.context.get('request')
        language = (
            resolve_request_language(request) if request is not None else DEFAULT_LANGUAGE_CODE
        )
        shown = (entry.display_name(language)[0] or entry.name or '').strip() or entry.name
        original = (entry.name or '').strip()
        if not original or original.casefold() == shown.casefold():
            result = (shown, '', '')
        else:
            result = (shown, original, _stored_name_language(entry, original))
        obj._localized_names_cache = result  # type: ignore[attr-defined]
        return result

    def get_public_crop_label(self, obj: PublicCropChangeProposal) -> str:
        shown = self._localized_names(obj)[0]
        return format_crop_display_name(shown, obj.public_crop.variety) or ''

    def get_public_crop_species_name(self, obj: PublicCropChangeProposal) -> str:
        return self._localized_names(obj)[0]

    def get_public_crop_original_name(self, obj: PublicCropChangeProposal) -> str:
        return self._localized_names(obj)[1]

    def get_public_crop_original_language_code(self, obj: PublicCropChangeProposal) -> str:
        return self._localized_names(obj)[2]

    def get_restore_version(self, obj: PublicCropChangeProposal) -> int | None:
        return public_crop_proposed_restore_version(obj)

    def get_base_status(self, obj: PublicCropChangeProposal) -> str:
        """``recorded``, ``unknown`` (submitted before bases existed) or ``not_applicable``."""
        return proposal_base_status(obj)

    def validate_proposed_provenance(self, value: Any) -> dict[str, dict[str, Any]]:
        from farm.services.public_crop_provenance import validate_contributor_proposed_provenance

        return validate_contributor_proposed_provenance(value)

    def validate_proposed_data(self, value: Any) -> dict[str, Any]:
        if not isinstance(value, dict):
            raise serializers.ValidationError('Proposed data must be an object.')
        unknown_fields = sorted(
            set(value) - PUBLIC_CROP_PROPOSABLE_FIELDS - {GROWTH_DURATION_ALIAS},
        )
        if unknown_fields:
            raise serializers.ValidationError(f"Unsupported proposal fields: {', '.join(unknown_fields)}")
        if not value:
            raise serializers.ValidationError('At least one changed field is required.')
        typed_serializer = PublicCropUpdateSerializer(
            self.context.get('public_crop'), data=value, partial=True, context=self.context,
        )
        typed_serializer.is_valid(raise_exception=True)
        cleaned = {
            field: item for field, item in value.items() if field != GROWTH_DURATION_ALIAS
        }
        # Persist both depth bounds, the normalized perennial timing inputs and the
        # duration an old client named by its alias.
        for field in (
            *SOWING_DEPTH_FIELDS, 'annual_harvest_window', 'first_harvest_delay_years',
            *GROWTH_DURATION_FIELDS.values(),
        ):
            if field in typed_serializer.validated_data:
                cleaned[field] = typed_serializer.validated_data[field]
        if 'crop_family' in typed_serializer.validated_data:
            cleaned['crop_family'] = typed_serializer.validated_data['crop_family']
        if 'plant_health' in typed_serializer.validated_data:
            cleaned['plant_health'] = typed_serializer.validated_data['plant_health']
        if 'seed_packages' in typed_serializer.validated_data:
            cleaned['seed_packages'] = PublicCropSeedPackageSerializer(
                typed_serializer.validated_data['seed_packages'],
                many=True,
            ).data
        if 'companions' in typed_serializer.validated_data:
            cleaned['companions'] = typed_serializer.validated_data['companions']
        return cleaned

    def get_proposed_by_label(self, obj: PublicCropChangeProposal) -> str:
        return get_public_user_label(obj.proposed_by)

    def get_contributor_id(self, obj: PublicCropChangeProposal) -> int | None:
        from crops.permissions import is_moderator_browser_session

        if not is_moderator_browser_session(self.context.get('request')):
            return None
        return obj.proposed_by_id

    def get_contributor_language(self, obj: PublicCropChangeProposal) -> str | None:
        from crops.permissions import is_moderator_browser_session

        if not is_moderator_browser_session(self.context.get('request')):
            return None
        return explicit_ui_language(obj.proposed_by) or None

    def get_reviewed_by_label(self, obj: PublicCropChangeProposal) -> str:
        return get_public_user_label(obj.reviewed_by)

    def get_species_correction(self, obj: PublicCropChangeProposal) -> dict[str, Any] | None:
        if obj.kind != PublicCropChangeProposal.KIND_SPECIES_CORRECTION:
            return None
        from farm.services.change_packages import SPECIES_CORRECTION_KEY

        correction = (obj.proposed_data or {}).get(SPECIES_CORRECTION_KEY)
        return dict(correction) if isinstance(correction, dict) else None

    def to_representation(self, instance: PublicCropChangeProposal) -> dict[str, Any]:
        data = super().to_representation(instance)
        # Only the moderators' session queue shows whether a question is open
        # or a reply arrived (#2753); other responses stay unchanged.
        if self.context.get('include_message_state'):
            from farm.services.contribution_messages import annotated_summary

            data['message_state'] = annotated_summary(instance).state(instance.status)
            waiting_since = getattr(instance, 'thread_reply_waiting_since', None)
            data['reply_waiting_since'] = waiting_since.isoformat() if waiting_since else None
        # Internal note count for moderator browser sessions only (#3166);
        # contributors, tokens and MCP clients never see the count or the notes.
        if self.context.get('include_internal_note_count'):
            from crops.permissions import is_moderator_browser_session

            if is_moderator_browser_session(self.context.get('request')):
                data['internal_note_count'] = int(
                    getattr(instance, 'internal_note_count', 0) or 0,
                )
        # The AI suggestion marker of the session moderation queue (#2751); a
        # contributor's or a token's response never carries it.
        if self.context.get('include_ai_suggestion'):
            from farm.services.moderation_suggestions import queue_marker

            data['ai_suggestion'] = queue_marker(instance)
        return data


class PublicCropChangePackageSerializer(serializers.ModelSerializer):
    """A package of prepared changes in the moderation queue (#2931).

    Expects ``pending_proposals`` (``packages_with_pending_changes``) and the
    proposal serializer's context.
    """

    prepared_by_label = serializers.SerializerMethodField()
    # Only the preparer may discard the remaining changes.
    is_mine = serializers.SerializerMethodField()
    pending_count = serializers.IntegerField(read_only=True)
    confirmed_count = serializers.IntegerField(read_only=True)
    proposals = serializers.SerializerMethodField()

    class Meta:
        model = PublicCropChangePackage
        fields = [
            'id',
            'token_name',
            'token_prefix',
            'status',
            'prepared_by_label',
            'is_mine',
            'pending_count',
            'confirmed_count',
            'proposals',
            'created_at',
            'updated_at',
        ]
        read_only_fields = fields

    def get_prepared_by_label(self, obj: PublicCropChangePackage) -> str:
        return get_public_user_label(obj.prepared_by)

    def get_is_mine(self, obj: PublicCropChangePackage) -> bool:
        request = self.context.get('request')
        user_id = getattr(getattr(request, 'user', None), 'pk', None)
        return user_id is not None and obj.prepared_by_id == user_id

    def get_proposals(self, obj: PublicCropChangePackage) -> list[dict[str, Any]]:
        return PublicCropChangeProposalSerializer(
            obj.pending_proposals, many=True, context=self.context,
        ).data


class PublicCropImportDecisionSerializer(serializers.Serializer):
    public_crop_id = serializers.IntegerField(min_value=1)
    base_version = serializers.IntegerField(min_value=1)
    target_id = serializers.IntegerField(min_value=1, required=False)
    expected_updated_at = serializers.CharField(required=False)
    link_to_library = serializers.BooleanField(default=True)
    mode = serializers.ChoiceField(choices=["auto", "new"], default="auto")
    pull_fields = serializers.ListField(child=serializers.CharField(), default=list, max_length=100)
    pin_fields = serializers.ListField(child=serializers.CharField(), default=list, max_length=100)
    push_fields = serializers.ListField(child=serializers.CharField(), default=list, max_length=100)

    def validate(self, attrs):
        if attrs.get("target_id") and not attrs.get("expected_updated_at"):
            raise serializers.ValidationError("An existing target requires its preview timestamp.")
        if not attrs.get("target_id") and any(
            attrs[key] for key in ("pull_fields", "pin_fields", "push_fields")
        ):
            raise serializers.ValidationError("Field choices require an existing target.")
        return attrs


class PublicCropImportRequestSerializer(serializers.Serializer):
    """Body of ``POST /public-crops/{id}/import/``, for the published reference only.

    The view reads these keys straight from the request body; this class
    documents them and is never used to validate a request.
    """

    mode = serializers.ChoiceField(
        choices=['auto', 'update', 'new'], required=False, default='auto',
        help_text=(
            '`auto` creates the crop, or syncs an unmodified linked crop, and answers 409 '
            'instead of guessing when the project already has a matching crop (or several '
            'linked crops without `target_crop_id`). `update` overwrites the linked crop named '
            'by `target_crop_id` with the current library version after you reviewed the local '
            'changes. `new` always creates another crop.'
        ),
    )
    target_crop_id = serializers.IntegerField(
        required=False, min_value=1, max_value=2**63 - 1,
        help_text=(
            'Project crop ID to update (`mode=update`, or `mode=auto` for an already linked '
            'crop). Must belong to the active project and be linked to this library entry '
            '(otherwise 400 `target_crop_not_linked`); cannot be combined with `mode=new` '
            '(400 `invalid_target_crop_id`). Required when several crops in the project are '
            'linked to this entry — omitting it for an update is deprecated and only works '
            'when exactly one crop is linked (otherwise 409 `multiple_linked_crops`).'
        ),
    )
    expected_project_id = serializers.IntegerField(
        required=False, min_value=1,
        help_text=(
            'The project you intend to import into (see `GET /api/agent/context/`). A '
            'different bound project is refused with 409 `public_crop_import_project_changed`.'
        ),
    )
    link_to_library = serializers.BooleanField(
        required=False, default=True,
        help_text='Keep the crop linked to the library entry. `false` requires `base_version`.',
    )
    base_version = serializers.IntegerField(
        required=False, min_value=1,
        help_text='Library entry version you reviewed; a newer entry is refused with 409.',
    )
    unpin_fields = serializers.ListField(
        child=serializers.CharField(), required=False,
        help_text=(
            'With `mode=update`: locally pinned fields to release, so they take the library '
            'value too. Other pins keep the project value. A field that is not pinned is '
            'refused with 400 `library_unpin_field_not_pinned`.'
        ),
    )
    pin_fields = serializers.ListField(
        child=serializers.CharField(), required=False,
        help_text=(
            'With `mode=update`: fields to keep locally ("Nur lokal") instead of taking the '
            'library value. Any field the pending update changes (`GET /api/crops/{id}/'
            'public-update/` -> `changes`) qualifies when the crop may pin it and it holds a '
            'value (`pinnable`); anything else is refused with 400 '
            '`library_pin_field_not_in_update` (or `library_pin_field_not_allowed` / '
            '`library_pin_field_empty`).'
        ),
    )


class PublicCropImportResultSerializer(serializers.Serializer):
    """Payload of ``POST /public-crops/{id}/import/``."""

    crop = CropSerializer(read_only=True)
    operation = serializers.ChoiceField(
        choices=['created', 'unchanged', 'updated'], read_only=True,
    )


class PublicCropImportCandidateSerializer(serializers.Serializer):
    """One project crop that an import of the entry would collide with."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    crop_display_name = serializers.CharField(
        help_text='Localized display name of the project crop.',
    )
    variety = serializers.CharField(allow_blank=True)
    source_public_crop = serializers.IntegerField(
        allow_null=True, help_text='Library entry the crop is linked to, or null when unlinked.',
    )
    species_match = serializers.BooleanField()
    match_type = serializers.ChoiceField(
        choices=IMPORT_CANDIDATE_MATCH_TYPE_CHOICES,
        help_text=(
            'How the candidate matched the entry: `species` (same crop species), '
            '`official_name` (unclassified crop matching an unambiguous official species name '
            'in any supported language), `ambiguous_name` (official or legacy name that also '
            'resolves to another published species or lacks a published species), or `alias` '
            '(matched only through a synonym, regional name or scientific name).'
        ),
    )


class PublicCropImportPreviewSerializer(serializers.Serializer):
    """Payload of ``GET /public-crops/{id}/import-preview/``."""

    candidates = PublicCropImportCandidateSerializer(many=True)


class PublicCropImportSelectionSerializer(serializers.Serializer):
    expected_project_id = serializers.IntegerField(min_value=1)
    decisions = PublicCropImportDecisionSerializer(many=True, allow_empty=False, max_length=501)
    accepted_public_library_terms = serializers.BooleanField(default=False)


class PublicCropBatchImportGroupSerializer(serializers.Serializer):
    parent_id = serializers.IntegerField(min_value=1)
    decisions = PublicCropImportDecisionSerializer(many=True, allow_empty=False, max_length=501)


class PublicCropBatchImportSerializer(serializers.Serializer):
    expected_project_id = serializers.IntegerField(min_value=1)
    request_id = serializers.UUIDField()
    groups = PublicCropBatchImportGroupSerializer(many=True, allow_empty=False, max_length=2000)

    def validate_groups(self, groups):
        seen = set()
        for group in groups:
            entries = {decision['public_crop_id'] for decision in group['decisions']}
            if (
                group['parent_id'] not in entries
                or len(entries) != len(group['decisions'])
                or entries & seen
            ):
                raise serializers.ValidationError(
                    'Include each library entry only once, with its parent.'
                )
            if any(decision['push_fields'] for decision in group['decisions']):
                raise serializers.ValidationError(
                    'A batch import cannot share project fields to the library.'
                )
            seen.update(entries)
        if len(seen) > 2000:
            raise serializers.ValidationError('Choose up to 2000 library entries.')
        return groups


class CompactPublicCropSerializer(PublicCropSerializer):
    """Library list record for agents (#2747): what identifies, filters and chooses an entry.

    Leaves out the notes, translations, trade-name maps, provenance and the other
    long or nested values; the entry detail endpoint returns them.
    """

    class Meta(PublicCropSerializer.Meta):
        fields = [
            'id',
            'name',
            'variety',
            'variety_display',
            'display_name',
            'crop_species',
            'crop_species_scientific_name',
            'crop_family',
            'original_language_code',
            'cultivation_types',
            'growth_duration_days',
            *GROWTH_DURATION_FIELDS.values(),
            'version',
            'project_import_status',
        ]
        read_only_fields = fields

    def to_representation(self, instance: PublicCrop) -> dict[str, Any]:
        # Skip PublicCropSerializer's source-project keys; the compact record has none.
        return serializers.ModelSerializer.to_representation(self, instance)
