"""
Defined independently from `farm.crops.serializers.PublicCropSerializer` on
purpose, even though the two are currently near-identical: this app must
depend on `farm.models` only, never on farm's domain serializer/view packages
(that would put the dependency arrow backwards — see
docs/crop-library-architecture.md). The small duplication is the
deliberate cost of keeping that direction correct until `PublicCrop`
itself moves into this app.
"""
from typing import Any

from django.db.models import Q
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from accounts.public_identity import get_public_user_label
from config.languages import (
    DEFAULT_LANGUAGE_CODE,
    SUPPORTED_LANGUAGE_CODES,
    normalize_language_tag,
    resolve_request_language,
)
from farm.common.serializer_fields import CropLightField, EntryGrowthDurationAliasField
from farm.companion_notes import localize_companions, note_language
from farm.growth_durations import GROWTH_DURATION_FIELDS
from farm.models import PublicCrop

from . import services
from .models import (
    SUPPORTED_REGIONAL_NAME_KEYS,
    CropSpecies,
    CropSpeciesRevision,
    CropSpeciesTranslation,
    PublicLibraryModeratorInvitation,
    PublicLibraryModeratorRequest,
    PublicLibraryModeratorRoleEvent,
)
from .plant_family_serializers import PlantFamilyField, plant_family_display_name
from .species_groups import get_request_species_group_index, validate_species_group_flag
from .species_similarity import species_fuzzy_distance, species_search_terms

# Serializer context key: ids of the species a committed merge or swap retired (#2762).
RETIRED_SPECIES_CONTEXT_KEY = 'retired_species_ids'


def get_request_language(context: dict) -> str:
    """Preferred content language for the request behind a serializer context."""
    request = context.get('request')
    if request is None:
        return DEFAULT_LANGUAGE_CODE
    return resolve_request_language(request)


def get_request_region(context: dict) -> str:
    """Active project's regional terminology setting, when a project context exists."""
    request = context.get('request')
    if request is None:
        return ''
    active_project = getattr(request, 'active_project', None)
    if active_project is not None:
        return getattr(active_project, 'region', '') or ''
    try:
        from farm.project_context import get_active_project_optional
        active_project = get_active_project_optional(request)
    except Exception:  # noqa: BLE001
        return ''
    return getattr(active_project, 'region', '') if active_project is not None else ''


class CropSpeciesTranslationSerializer(serializers.ModelSerializer):
    """One language version of a species name.

    Editorial and moderation views need every translation, so this is exposed
    alongside the single resolved ``display_name`` the app UI uses.
    """

    class Meta:
        model = CropSpeciesTranslation
        fields = ['id', 'language_code', 'common_name', 'synonyms', 'regional_names']
        read_only_fields = ['id']

    def validate_language_code(self, value: str) -> str:
        normalized = normalize_language_tag(value)
        if not normalized:
            allowed = ', '.join(SUPPORTED_LANGUAGE_CODES)
            raise serializers.ValidationError(
                f'Unsupported language code. Allowed values: {allowed}.',
            )
        return normalized

    def validate_common_name(self, value: str) -> str:
        trimmed = ' '.join((value or '').split())
        if not trimmed:
            raise serializers.ValidationError('A common name is required.')
        return trimmed

    def validate_synonyms(self, value: list) -> list[str]:
        if not isinstance(value, list):
            raise serializers.ValidationError('Synonyms must be a list of strings.')
        cleaned: list[str] = []
        seen: set[str] = set()
        for entry in value:
            if not isinstance(entry, str):
                raise serializers.ValidationError('Synonyms must be strings.')
            synonym = ' '.join(entry.split())
            key = synonym.casefold()
            if synonym and key not in seen:
                cleaned.append(synonym)
                seen.add(key)
        return cleaned

    def validate_regional_names(self, value: dict) -> dict[str, str]:
        if not isinstance(value, dict):
            raise serializers.ValidationError('Regional names must be an object.')
        cleaned: dict[str, str] = {}
        for key, raw_name in value.items():
            region = str(key or '').strip().lower()
            if region not in SUPPORTED_REGIONAL_NAME_KEYS:
                allowed = ', '.join(sorted(SUPPORTED_REGIONAL_NAME_KEYS))
                raise serializers.ValidationError(
                    f'Unsupported region "{key}". Allowed values: {allowed}.',
                )
            if not isinstance(raw_name, str):
                raise serializers.ValidationError('Regional names must be strings.')
            name = ' '.join(raw_name.split())
            if name:
                cleaned[region] = name
        return cleaned


class CropSpeciesSearchMatchSerializer(serializers.Serializer):
    """Why a ``?q=`` search result matched — see `services.CropSpeciesSearchHit`."""

    source = serializers.ChoiceField(choices=services.SPECIES_MATCH_SOURCE_ORDER)
    synonym = serializers.CharField(
        allow_blank=True,
        help_text=(
            'The synonym, regional or other-language name that matched; '
            'empty unless source is "synonym".'
        ),
    )


class CropSpeciesGroupSummarySerializer(serializers.Serializer):
    """Species group (Sammelart) membership summary attached to a species or library entry."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    display_name = serializers.CharField()
    scientific_name = serializers.CharField(allow_blank=True)
    member_count = serializers.IntegerField()
    member_names = serializers.ListField(
        child=serializers.CharField(),
        required=False,
        help_text='Covered species in the request language; only on the flagged group itself.',
    )


class CropSpeciesRevisionSerializer(serializers.ModelSerializer):
    """Read-only audit entry for moderator edits and species-group flag changes."""

    actor_label = serializers.SerializerMethodField()

    class Meta:
        model = CropSpeciesRevision
        fields = [
            'id',
            'action',
            'actor_label',
            'origin_api',
            'changes',
            'snapshot',
            'created_at',
        ]
        read_only_fields = fields

    def get_actor_label(self, obj: CropSpeciesRevision) -> str:
        return get_public_user_label(obj.actor)


class CropSpeciesSerializer(serializers.ModelSerializer):
    """Official species that project crops may link to before publication.

    Exposes both shapes on purpose: ``display_name`` is the single resolved
    name the app renders, ``translations`` is the full set that editorial and
    moderation screens need in order to edit any language.
    """

    proposed_by_label = serializers.SerializerMethodField()
    reviewed_by_label = serializers.SerializerMethodField()
    similar_species = serializers.SerializerMethodField()
    translations = CropSpeciesTranslationSerializer(many=True, required=False)
    display_name = serializers.SerializerMethodField()
    display_language_code = serializers.SerializerMethodField()
    search_names = serializers.SerializerMethodField()
    search_match = serializers.SerializerMethodField()
    species_group = serializers.SerializerMethodField()
    can_be_species_group = serializers.SerializerMethodField()
    is_retired = serializers.SerializerMethodField()

    class Meta:
        model = CropSpecies
        fields = [
            'id',
            'name',
            'scientific_name',
            'eppo_code',
            'eppo_source_url',
            'specific_property_profile',
            'family',
            'categories',
            'is_species_group',
            'can_be_species_group',
            'species_group',
            'status',
            'proposed_by_label',
            'reviewed_by_label',
            'review_note',
            'reviewed_at',
            'similar_species',
            'translations',
            'display_name',
            'display_language_code',
            'search_names',
            'search_match',
            'is_retired',
        ]
        read_only_fields = [
            'specific_property_profile',
            'id',
            'can_be_species_group',
            'species_group',
            'status',
            'proposed_by_label',
            'reviewed_by_label',
            'review_note',
            'reviewed_at',
            'similar_species',
            'display_name',
            'display_language_code',
            'search_names',
            'search_match',
            'is_retired',
        ]

    def get_display_name(self, obj: CropSpecies) -> str:
        return obj.localized_name(
            get_request_language(self.context),
            get_request_region(self.context),
        )[0]

    def get_display_language_code(self, obj: CropSpecies) -> str:
        """The language actually rendered — '' when only the canonical name existed.

        The UI uses this to note "only available in another language" instead
        of passing a German name off as an English one.
        """
        return obj.localized_name(
            get_request_language(self.context),
            get_request_region(self.context),
        )[1]

    def get_search_names(self, obj: CropSpecies) -> list[str]:
        return obj.search_names()

    @extend_schema_field(CropSpeciesSearchMatchSerializer(allow_null=True))
    def get_search_match(self, obj: CropSpecies) -> dict[str, str] | None:
        """How this row matched the list's ``q`` search; null outside a search."""
        hit = self.context.get('search_matches', {}).get(obj.pk)
        if hit is None:
            return None
        return {'source': hit.match_source, 'synonym': hit.matched_synonym}

    @extend_schema_field(CropSpeciesGroupSummarySerializer(allow_null=True))
    def get_species_group(self, obj: CropSpecies) -> dict | None:
        index = get_request_species_group_index(self.context)
        return index.serialize_group_for(
            obj,
            get_request_language(self.context),
            get_request_region(self.context),
            include_member_names=obj.is_species_group,
        )

    def get_can_be_species_group(self, obj: CropSpecies) -> bool:
        index = get_request_species_group_index(self.context)
        return index.can_be_species_group(obj)

    def get_is_retired(self, obj: CropSpecies) -> bool:
        """True once a committed merge or swap retired the species from new choices (#2762).

        The ids are resolved once per serializer context, so a list costs one
        query however many species it holds.
        """
        from farm.services.crop_species_retirement import retired_species_ids

        retired = self.context.get(RETIRED_SPECIES_CONTEXT_KEY)
        if retired is None:
            retired = retired_species_ids()
            self.context[RETIRED_SPECIES_CONTEXT_KEY] = retired
        return obj.pk in retired

    def create(self, validated_data: dict) -> CropSpecies:
        translations = validated_data.pop('translations', [])
        species = super().create(validated_data)
        self._write_translations(species, translations)
        return species

    def update(self, instance: CropSpecies, validated_data: dict) -> CropSpecies:
        translations = validated_data.pop('translations', None)
        species = super().update(instance, validated_data)
        if translations is not None:
            self._write_translations(species, translations)
        return species

    def validate_categories(self, value: list) -> list[str]:
        if not isinstance(value, list):
            raise serializers.ValidationError('Categories must be a list of strings.')
        cleaned: list[str] = []
        seen: set[str] = set()
        for entry in value:
            if not isinstance(entry, str):
                raise serializers.ValidationError('Categories must be strings.')
            category = ' '.join(entry.split()).lower()
            if category and category not in seen:
                cleaned.append(category)
                seen.add(category)
        return cleaned

    @staticmethod
    def _write_translations(species: CropSpecies, translations: list[dict]) -> None:
        """Upsert the supplied languages; languages left out stay untouched.

        Not filling in every supported language is a normal state — one
        language version is enough to publish — so omitted languages must not
        be interpreted as "delete this translation".
        """
        for entry in translations:
            language_code = entry.get('language_code')
            common_name = entry.get('common_name')
            if not language_code or not common_name:
                continue
            CropSpeciesTranslation.objects.update_or_create(
                species=species,
                language_code=language_code,
                defaults={
                    'common_name': common_name,
                    'synonyms': entry.get('synonyms', []),
                    'regional_names': entry.get('regional_names', {}),
                },
            )
        if hasattr(species, '_prefetched_objects_cache'):
            species._prefetched_objects_cache.pop('translations', None)

    def validate_translations(self, value: list[dict]) -> list[dict]:
        seen: set[str] = set()
        for entry in value:
            language_code = entry.get('language_code')
            if language_code in seen:
                raise serializers.ValidationError(
                    f'Duplicate translation for language "{language_code}".',
                )
            seen.add(language_code)
        return value

    def get_proposed_by_label(self, obj: CropSpecies) -> str:
        return get_public_user_label(obj.proposed_by)

    def get_reviewed_by_label(self, obj: CropSpecies) -> str:
        return get_public_user_label(obj.reviewed_by)

    def to_representation(self, instance: CropSpecies) -> dict[str, Any]:
        data = super().to_representation(instance)
        # Only a moderator's browser session sees the proposer's stable account
        # number (or None for a deleted account); public, project, token and MCP
        # responses omit the key completely (#2750, #3159).
        from crops.permissions import is_moderator_browser_session

        if is_moderator_browser_session(self.context.get('request')):
            data['proposed_by_id'] = instance.proposed_by_id
        return data

    def get_similar_species(self, obj: CropSpecies) -> list[dict[str, str | int]]:
        """Published species that a pending proposal probably duplicates.

        Matches across *all* languages: proposing "Tomato" when "Tomate"
        already exists is a duplicate of the same species, not a new one.
        """
        if obj.status != CropSpecies.STATUS_PROPOSED:
            return []
        language = get_request_language(self.context)
        query = (
            CropSpecies.objects
            .filter(status=CropSpecies.STATUS_PUBLISHED)
            .exclude(pk=obj.pk)
            .prefetch_related('translations')
        )
        exact = query.filter(
            Q(name_normalized=obj.name_normalized)
            | Q(translations__common_name_normalized=obj.name_normalized)
            | Q(translations__search_text_normalized__icontains=f'\n{obj.name_normalized}\n'),
        ).distinct().first()
        if exact is not None:
            return [{
                'id': exact.id,
                'name': exact.name,
                'display_name': exact.localized_name(language, get_request_region(self.context))[0],
                'match_type': 'exact',
            }]
        if not obj.name:
            return []
        needle = obj.name[:24]
        normalized_needle = obj.name_normalized[:24]
        similar_items = list(query.filter(
            Q(name__icontains=needle)
            | Q(translations__common_name__icontains=needle)
            | Q(translations__search_text_normalized__icontains=normalized_needle),
        ).distinct().order_by('name')[:5])
        if len(similar_items) < 5 and obj.name_normalized:
            seen_ids = {item.id for item in similar_items}
            for candidate in query.order_by('name'):
                if candidate.id in seen_ids:
                    continue
                if any(
                    species_fuzzy_distance(obj.name_normalized, term)
                    <= (1 if min(len(obj.name_normalized), len(term)) < 8 else 2)
                    for term in species_search_terms(candidate)
                ):
                    similar_items.append(candidate)
                    seen_ids.add(candidate.id)
                    if len(similar_items) >= 5:
                        break
        return [
            {
                'id': item.id,
                'name': item.name,
                'display_name': item.localized_name(language, get_request_region(self.context))[0],
                'match_type': 'similar',
            }
            for item in similar_items
        ]

    def validate_name(self, value: str) -> str:
        from farm.utils import normalize_text

        trimmed = ' '.join(value.split())
        if not trimmed:
            raise serializers.ValidationError('A crop species name is required.')
        normalized = normalize_text(trimmed)
        # A name that already exists as *any* language's common name is the
        # same species — reject it rather than creating a parallel record.
        clashes = services.species_with_name(normalized)
        if self.instance is not None:
            clashes = clashes.exclude(pk=self.instance.pk)
        if clashes.exists():
            raise serializers.ValidationError(
                'This crop species already exists or has already been proposed.',
            )
        return trimmed

    def validate_eppo_code(self, value: str) -> str:
        from .eppo import is_valid_eppo_code, normalize_eppo_code

        normalized = normalize_eppo_code(value)
        if normalized and not is_valid_eppo_code(normalized):
            raise serializers.ValidationError(
                'An EPPO code must have five or six letters or digits.',
            )
        return normalized

    def validate_eppo_source_url(self, value: str) -> str:
        from .eppo import normalize_eppo_source_url

        return normalize_eppo_source_url(value)

    def validate(self, attrs: dict) -> dict:
        from .eppo import collect_eppo_validation_errors

        attrs = super().validate(attrs)
        if 'eppo_code' in attrs and not attrs['eppo_code'] and 'eppo_source_url' not in attrs:
            attrs['eppo_source_url'] = ''

        effective_code = attrs.get(
            'eppo_code',
            self.instance.eppo_code if self.instance is not None else '',
        )
        effective_url = attrs.get(
            'eppo_source_url',
            self.instance.eppo_source_url if self.instance is not None else '',
        )
        code, url, errors = collect_eppo_validation_errors(effective_code, effective_url)
        effective_is_group = attrs.get(
            'is_species_group',
            self.instance.is_species_group if self.instance is not None else False,
        )
        effective_scientific = attrs.get(
            'scientific_name',
            self.instance.scientific_name if self.instance is not None else '',
        )
        effective_status = (
            self.instance.status
            if self.instance is not None
            else CropSpecies.STATUS_PROPOSED
        )
        errors.update(
            validate_species_group_flag(
                self.instance,
                is_species_group=bool(effective_is_group),
                scientific_name=effective_scientific,
                status=effective_status,
            ),
        )
        if errors:
            raise serializers.ValidationError(errors)
        if 'eppo_code' in attrs:
            attrs['eppo_code'] = code
        if 'eppo_source_url' in attrs:
            attrs['eppo_source_url'] = url
        return attrs


class PublicLibraryModeratorRequestSerializer(serializers.ModelSerializer):
    user_label = serializers.SerializerMethodField()
    reviewed_by_label = serializers.SerializerMethodField()
    team_name = serializers.CharField(
        required=True,
        allow_blank=False,
        max_length=255,
    )
    languages = serializers.ListField(
        child=serializers.CharField(),
        required=True,
        allow_empty=False,
    )

    class Meta:
        model = PublicLibraryModeratorRequest
        fields = [
            'id',
            'user',
            'user_label',
            'motivation',
            'team_name',
            'languages',
            'status',
            'reviewed_by_label',
            'review_note',
            'reviewed_at',
            'created_at',
            'updated_at',
        ]
        read_only_fields = [
            'id',
            'user',
            'user_label',
            'status',
            'reviewed_by_label',
            'review_note',
            'reviewed_at',
            'created_at',
            'updated_at',
        ]
        extra_kwargs = {
            'motivation': {'required': True, 'allow_blank': False, 'max_length': 2000},
        }

    def validate_team_name(self, value: str) -> str:
        from .moderator_services import ModeratorRoleError, clean_team_name

        try:
            return clean_team_name(value)
        except ModeratorRoleError as error:
            raise serializers.ValidationError(error.detail, code=error.code) from error

    def validate_languages(self, value: list[str]) -> list[str]:
        from .moderator_services import ModeratorRoleError, clean_moderation_languages

        try:
            return clean_moderation_languages(value)
        except ModeratorRoleError as error:
            raise serializers.ValidationError(error.detail, code=error.code) from error

    def get_user_label(self, obj: PublicLibraryModeratorRequest) -> str:
        return (
            get_public_user_label(obj.user)
            or getattr(obj.user, 'email', '')
            or getattr(obj.user, 'username', '')
        )

    def get_reviewed_by_label(self, obj: PublicLibraryModeratorRequest) -> str:
        return get_public_user_label(obj.reviewed_by)


def moderator_account_label(user: Any) -> str:
    """The chosen public name, else what identifies the account to an admin."""
    if user is None:
        return ''
    return get_public_user_label(user) or user.email or user.username


class PublicLibraryModeratorSerializer(serializers.Serializer):
    """One account that can moderate, as the admins' list shows it."""

    user_id = serializers.IntegerField(source='pk')
    user_label = serializers.SerializerMethodField()
    email = serializers.EmailField()
    is_admin = serializers.SerializerMethodField()
    team_name = serializers.SerializerMethodField()
    languages = serializers.SerializerMethodField()

    def get_user_label(self, obj: Any) -> str:
        return moderator_account_label(obj)

    def get_is_admin(self, obj: Any) -> bool:
        return bool(obj.is_staff or obj.is_superuser)

    def get_team_name(self, obj: Any) -> str:
        from .moderator_services import moderator_team_name

        return moderator_team_name(obj)

    def get_languages(self, obj: Any) -> list[str]:
        from .moderator_services import moderator_languages

        return moderator_languages(obj)


class PublicLibraryModeratorTeamMemberSerializer(serializers.Serializer):
    """Privacy-safe moderator team entry for non-admin moderators (#3166).

    Never exposes email addresses, usernames, or invitations.
    """

    user_id = serializers.IntegerField(source='pk')
    name = serializers.SerializerMethodField()
    languages = serializers.SerializerMethodField()
    is_admin = serializers.SerializerMethodField()

    def get_name(self, obj: Any) -> str:
        from .moderator_services import moderator_team_name

        return moderator_team_name(obj)

    def get_languages(self, obj: Any) -> list[str]:
        from .moderator_services import moderator_languages

        return moderator_languages(obj)

    def get_is_admin(self, obj: Any) -> bool:
        return bool(obj.is_staff or obj.is_superuser)


class PublicLibraryModeratorProfileSerializer(serializers.Serializer):
    """Own moderation team profile (team name and languages)."""

    team_name = serializers.CharField(max_length=255)
    languages = serializers.ListField(child=serializers.CharField())


class PublicLibraryModeratorInvitationSerializer(serializers.ModelSerializer):
    user_label = serializers.SerializerMethodField()
    email = serializers.EmailField(source='user.email')
    invited_by_label = serializers.SerializerMethodField()

    class Meta:
        model = PublicLibraryModeratorInvitation
        fields = ['id', 'user_label', 'email', 'invited_by_label', 'created_at']

    def get_user_label(self, obj: PublicLibraryModeratorInvitation) -> str:
        return moderator_account_label(obj.user)

    def get_invited_by_label(self, obj: PublicLibraryModeratorInvitation) -> str:
        return moderator_account_label(obj.invited_by)


class PublicLibraryModeratorInviteSerializer(serializers.Serializer):
    email = serializers.EmailField()


class PublicLibraryModeratorRoleEventSerializer(serializers.ModelSerializer):
    user_label = serializers.SerializerMethodField()
    actor_label = serializers.SerializerMethodField()

    class Meta:
        model = PublicLibraryModeratorRoleEvent
        fields = ['id', 'action', 'user_label', 'actor_label', 'created_at']

    def get_user_label(self, obj: PublicLibraryModeratorRoleEvent) -> str:
        return moderator_account_label(obj.user)

    def get_actor_label(self, obj: PublicLibraryModeratorRoleEvent) -> str:
        return moderator_account_label(obj.actor)


class CropSerializer(serializers.ModelSerializer):
    """Read-only representation of a published crop, for the /api/crop-library/ surface.

    ``variety`` (the original name) is served verbatim in every language.
    The species common name and the public description are resolved per
    language; ``variety_display`` adds the variety's trade name in the request
    language, when one exists, without any language fallback.
    """

    growth_duration_days = EntryGrowthDurationAliasField(read_only=True)
    created_by_label = serializers.SerializerMethodField()
    crop_family = PlantFamilyField(read_only=True)
    light_requirement = CropLightField(read_only=True)
    crop_family_display_name = serializers.SerializerMethodField()
    display_name = serializers.SerializerMethodField()
    companions = serializers.SerializerMethodField()

    def get_companions(self, obj: PublicCrop) -> list[dict]:
        group_ids = get_request_species_group_index(self.context).group_ids()
        return localize_companions(
            obj.companions,
            note_language(self.context),
            obj.original_language_code or 'de',
            species_group_ids=group_ids,
        )

    display_language_code = serializers.SerializerMethodField()
    description = serializers.SerializerMethodField()
    description_language_code = serializers.SerializerMethodField()
    specific_property_profile = serializers.CharField(
        source='crop_species.specific_property_profile', read_only=True, default='',
    )
    crop_species_translations = serializers.SerializerMethodField()
    crop_species_search_names = serializers.SerializerMethodField()
    crop_species_group = serializers.SerializerMethodField()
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
    # Mirrors `PublicCropSerializer.crop_species_status`: `proposed` marks a
    # species that is still awaiting moderation, which the UI shows as pending.
    crop_species_status = serializers.CharField(
        source='crop_species.status',
        read_only=True,
        default='',
    )
    eppo_code = serializers.SerializerMethodField()

    class Meta:
        model = PublicCrop
        fields = [
            'id',
            'status',
            'name',
            'variety',
            'variety_trade_name',
            'variety_display',
            'trade_names',
            'notes',
            'crop_species',
            'crop_species_name',
            'crop_species_status',
            'crop_species_group',
            'eppo_code',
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
            'light_requirement',
            'water_requirement',
            'life_cycle',
            'recommended_planning_type',
            'winter_hardiness',
            'harvest_method',
            'expected_yield',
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
            'display_color',
            'seed_packages',
            'companions',
            'version',
            'published_at',
            'created_at',
            'updated_at',
            'created_by_label',
            'display_name',
            'display_language_code',
            'description',
            'description_language_code',
            'crop_species_translations',
            'specific_property_profile',
            'crop_species_search_names',
        ]
        read_only_fields = fields

    crop_species_name = serializers.CharField(
        source='crop_species.name',
        read_only=True,
        default='',
    )

    def get_eppo_code(self, obj: PublicCrop) -> str:
        return obj.crop_species.eppo_code if obj.crop_species_id else ''

    def get_created_by_label(self, obj: PublicCrop) -> str:
        return obj.created_by_label

    def get_crop_family_display_name(self, obj: PublicCrop) -> str | None:
        return plant_family_display_name(self.context, obj.crop_family_id)

    def get_display_name(self, obj: PublicCrop) -> str:
        return obj.display_name(
            get_request_language(self.context),
            get_request_region(self.context),
        )[0]

    def get_display_language_code(self, obj: PublicCrop) -> str:
        return obj.display_name(
            get_request_language(self.context),
            get_request_region(self.context),
        )[1]

    def get_description(self, obj: PublicCrop) -> str:
        return obj.localized_description(get_request_language(self.context))[0]

    def get_description_language_code(self, obj: PublicCrop) -> str | None:
        return obj.localized_description(get_request_language(self.context))[1]

    def get_crop_species_translations(self, obj: PublicCrop) -> dict[str, str]:
        """All species names, so editorial screens can show every language."""
        if obj.crop_species is None:
            return {}
        return obj.crop_species.translations_by_language()

    def get_crop_species_search_names(self, obj: PublicCrop) -> list[str]:
        if obj.crop_species is None:
            return []
        return obj.crop_species.search_names()

    @extend_schema_field(CropSpeciesGroupSummarySerializer(allow_null=True))
    def get_crop_species_group(self, obj: PublicCrop) -> dict | None:
        if obj.crop_species is None:
            return None
        index = get_request_species_group_index(self.context)
        return index.serialize_group_for(
            obj.crop_species,
            get_request_language(self.context),
            get_request_region(self.context),
        )

    def get_variety_trade_name(self, obj: PublicCrop) -> str | None:
        return obj.variety_trade_name(get_request_language(self.context))

    def get_variety_display(self, obj: PublicCrop) -> str:
        return obj.variety_display(get_request_language(self.context))

    def get_trade_names(self, obj: PublicCrop) -> dict[str, dict[str, str]]:
        return obj.trade_names_by_language()
