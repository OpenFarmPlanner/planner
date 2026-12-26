"""Response shapes for the published OpenAPI reference only.

These serializers are never used to render or validate a request; they
describe payloads that the views build as plain dicts, so the generated schema
matches what the endpoints actually return. Keep them in sync with the view
code they reference.
"""

from __future__ import annotations

from rest_framework import serializers


class ApiErrorSerializer(serializers.Serializer):
    """Standard error envelope built by ``config.responses.api_error_response``."""

    code = serializers.CharField(help_text='Stable machine-readable error code.')
    detail = serializers.CharField(help_text='Human-readable English explanation.')


# One enum for every token scope field in the published schema (ENUM_NAME_OVERRIDES).
TOKEN_SCOPES = ['read', 'write', 'delete']


class AgentContextSerializer(serializers.Serializer):
    """``AgentContextView`` payload."""

    project_id = serializers.IntegerField()
    project_name = serializers.CharField()
    token_scope = serializers.ChoiceField(choices=TOKEN_SCOPES)


class ConnectedProjectSerializer(serializers.Serializer):
    """One project a token or MCP connection reaches (#2752)."""

    id = serializers.IntegerField()
    name = serializers.CharField()
    scope = serializers.ChoiceField(choices=TOKEN_SCOPES)


class AgentProjectsSerializer(serializers.Serializer):
    """``AgentProjectsView`` payload."""

    projects = ConnectedProjectSerializer(many=True)


class CropImportDraftSerializer(serializers.Serializer):
    """``farm.agent_api.views._draft_payload``."""

    draft_id = serializers.UUIDField()
    checksum = serializers.CharField(help_text='Send back unchanged to the apply endpoint.')
    status = serializers.CharField()
    source_label = serializers.CharField(allow_blank=True)
    created_at = serializers.DateTimeField()
    expires_at = serializers.DateTimeField()
    applied_at = serializers.DateTimeField(allow_null=True)
    has_errors = serializers.BooleanField()
    has_warnings = serializers.BooleanField()
    requires_confirmation = serializers.BooleanField()
    summary = serializers.DictField(help_text='Row counts per planned action and severity.')
    items = serializers.ListField(
        child=serializers.DictField(),
        help_text='Per-row analysis: planned action, matched crop, normalized fields, issues.',
    )
    result = serializers.DictField(allow_null=True, help_text='Apply result once applied.')


class CropImportApplyResultSerializer(serializers.Serializer):
    """Result of ``farm.services.crop_import.apply.apply_import_draft``."""

    draft_id = serializers.UUIDField()
    created_count = serializers.IntegerField()
    updated_count = serializers.IntegerField()
    already_applied = serializers.BooleanField(
        required=False,
        help_text='Present and true when the draft had already been applied; nothing was written.',
    )


class CropDuplicateCheckSerializer(serializers.Serializer):
    """``CropViewSet.duplicate_check`` payload."""

    exists = serializers.BooleanField(help_text='A crop with this exact name and variety exists.')
    name_exists = serializers.BooleanField(
        required=False,
        help_text='A general crop (empty variety) with this name exists.',
    )


class SeedRateConstraintsSerializer(serializers.Serializer):
    """``CropViewSet.seed_rate_constraints`` payload."""

    units = serializers.DictField(help_text='Value constraints keyed by seed-rate unit.')


class CropDeletePreviewVarietySerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()


class CropDeletePreviewSerializer(serializers.Serializer):
    """``CropViewSet._delete_preview_payload``."""

    crop_ids = serializers.ListField(
        child=serializers.IntegerField(), help_text='Every crop row the deletion archives.',
    )
    varieties = CropDeletePreviewVarietySerializer(many=True)
    variety_count = serializers.IntegerField()
    kept_variety_count = serializers.IntegerField(
        help_text=(
            'Varieties of the group that stay because another general crop of the '
            'same crop species remains. 0 unless a general crop is deleted.'
        ),
    )
    inheritance_source = CropDeletePreviewVarietySerializer(
        allow_null=True,
        help_text=(
            'The general crop (stored name) the kept varieties inherit from after '
            'the deletion, when that changes; null otherwise.'
        ),
    )
    inherited_values_change = serializers.BooleanField(
        help_text='Whether effective inherited values of the kept varieties change.',
    )
    planning_data_count = serializers.IntegerField()
    deletes_general_crop = serializers.BooleanField()
    group_without_general = serializers.BooleanField()
    ambiguous_general_group = serializers.BooleanField(
        help_text=(
            'The group holds several general crops (legacy data). Deleting one of '
            'them archives only that row; deletion is not blocked.'
        ),
    )
    preview_token = serializers.CharField(
        read_only=True,
        help_text=(
            'Signed token binding the previewed deletion set so DELETE can reject '
            'a confirm when the affected rows changed (#3029).'
        ),
    )


class VarietyParentPublicationSerializer(serializers.Serializer):
    crop_id = serializers.IntegerField(min_value=1)
    public_crop_id = serializers.IntegerField(allow_null=True, min_value=1)
    already_linked = serializers.BooleanField()
    expected_updated_at = serializers.CharField(max_length=64)
    base_version = serializers.IntegerField(required=False, min_value=1)
    pull_fields = serializers.ListField(child=serializers.CharField(max_length=80), default=list)
    pin_fields = serializers.ListField(child=serializers.CharField(max_length=80), default=list)

    def validate(self, attrs):
        has_entry = attrs['public_crop_id'] is not None
        if has_entry != ('base_version' in attrs) or (attrs['already_linked'] and not has_entry):
            raise serializers.ValidationError('Confirm the parent and the public entry version.')
        if (
            (not has_entry or attrs['already_linked'])
            and (attrs['pull_fields'] or attrs['pin_fields'])
        ):
            raise serializers.ValidationError('Field choices require an unlinked parent and entry.')
        return attrs


class CoPublishedVarietySerializer(serializers.Serializer):
    crop_id = serializers.IntegerField(min_value=1)
    expected_updated_at = serializers.DateTimeField()
    public_crop_id = serializers.IntegerField(allow_null=True, min_value=1)
    base_version = serializers.IntegerField(required=False, min_value=1)

    def validate(self, attrs):
        if (attrs['public_crop_id'] is not None) != ('base_version' in attrs):
            raise serializers.ValidationError('Confirm the version of the existing variety.')
        return attrs


class PublishFieldUpdatesSerializer(serializers.Serializer):
    """Inline timing fields a user may fill directly in the publishing dialog (#2576)."""

    growth_duration_days = serializers.IntegerField(required=False, allow_null=True, min_value=0)
    harvest_duration_days = serializers.IntegerField(required=False, allow_null=True, min_value=0)
    standing_time_years = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    annual_harvest_window = serializers.CharField(
        required=False, allow_blank=True, max_length=11,
    )

    def validate_annual_harvest_window(self, value: str) -> str:
        from django.core.exceptions import ValidationError as ModelValidationError

        from farm.harvest_window import validate_annual_harvest_window

        if value:
            try:
                validate_annual_harvest_window(value)
            except ModelValidationError as error:
                raise serializers.ValidationError(error.messages) from error
        return value

    def validate(self, attrs: dict) -> dict:
        if isinstance(self.initial_data, dict):
            unknown = sorted(set(self.initial_data) - set(self.fields))
            if unknown:
                raise serializers.ValidationError({
                    key: 'This field cannot be updated during publication.'
                    for key in unknown
                })
        return attrs


class PublishPublicRequestSerializer(serializers.Serializer):
    """Body fields ``CropViewSet.publish_public`` reads."""

    accepted_public_library_terms = serializers.BooleanField(required=False)
    publish_as_general = serializers.BooleanField(required=False)
    crop_species_id = serializers.IntegerField(required=False, allow_null=True)
    original_language_code = serializers.CharField(required=False)
    expected_updated_at = serializers.CharField(required=False, allow_blank=True)
    field_updates = PublishFieldUpdatesSerializer(required=False)
    variety_parent = VarietyParentPublicationSerializer(required=False)
    varieties = CoPublishedVarietySerializer(many=True, required=False)


class PublishPublicResponseSerializer(serializers.Serializer):
    """``CropViewSet.publish_public`` payload.

    API tokens always receive ``operation: pending_moderation`` (HTTP 202) with
    ``change_proposal``; ``public_crop`` is only returned for live publishes by
    established session users.
    """

    operation = serializers.CharField()
    public_crop = serializers.DictField(required=False)
    change_proposal = serializers.DictField(required=False)
    duplicates = serializers.ListField(child=serializers.DictField())
    varieties = serializers.DictField(required=False)


class PlantingPlanImportRowSerializer(serializers.Serializer):
    """One planned planting plan. Any other key makes the row an error; it is not ignored.

    Actual dates and accepting a crop rotation conflict are left to the app.
    """

    season = serializers.CharField(
        required=False,
        help_text=(
            'Label of an existing season (for example "2027"); without it the season given '
            'as season_id (X-Season-Id) is used.'
        ),
    )
    location = serializers.CharField(required=False, help_text='Location name.')
    parcel = serializers.CharField(required=False, help_text='Parcel name within the location.')
    bed = serializers.CharField(required=False, help_text='Bed name within the parcel.')
    bed_id = serializers.IntegerField(
        required=False, help_text='Bed ID of the connected project, for example from suggest_beds.',
    )
    crop = serializers.CharField(
        required=False, help_text='Crop name, common name or synonym, matched without case.',
    )
    variety = serializers.CharField(required=False, help_text='Variety name.')
    crop_id = serializers.IntegerField(
        required=False, help_text='Crop ID of the connected project, for example from list_crops.',
    )
    cultivation_type = serializers.CharField(
        required=False,
        help_text=(
            'direct_sowing, pre_cultivation or purchased_transplant; defaults to the crop\'s '
            'only cultivation type.'
        ),
    )
    planning_type = serializers.ChoiceField(
        choices=['single_cycle', 'perennial'], required=False,
        help_text=(
            'single_cycle (one continuous cultivation cycle) or perennial (a planting kept for '
            "years with a yearly harvest); defaults to the crop's default planning type."
        ),
    )
    growing_method = serializers.CharField(
        required=False,
        help_text=(
            "Name of one of the crop's growing methods (a variety offers its general crop's); "
            "its durations and windows replace the crop's and it sets the cultivation type."
        ),
    )
    planned_planting_date = serializers.DateField(
        help_text='Planned sowing or planting date in the bed (required).',
    )
    planned_harvest_start = serializers.DateField(
        required=False, help_text='Estimated from the crop when omitted.',
    )
    planned_harvest_end = serializers.DateField(
        required=False, help_text='Estimated from the crop when omitted.',
    )
    area_usage_sqm = serializers.FloatField(
        required=False, min_value=0.01,
        help_text='Area in m². Required unless bed_share is given.',
    )
    bed_share = serializers.CharField(
        required=False,
        help_text='Share of the bed area instead of area_usage_sqm: 0.5, "50%" or "1/2".',
    )
    notes = serializers.CharField(required=False)


class PlantingPlanImportRequestSerializer(serializers.Serializer):
    """Planned planting plans to check or create."""

    plans = PlantingPlanImportRowSerializer(
        many=True, help_text='At most 50 rows per call for API tokens and MCP connections.',
    )
    resolutions = serializers.DictField(
        required=False,
        help_text=(
            'Explicit choices for unresolved names: {"crops": {source_key: crop_id or "skip"}, '
            '"beds": {source_key: bed_id or "skip"}}, with source_key and the candidates '
            'taken from unresolved_references.'
        ),
    )
    expected_project_id = serializers.IntegerField(
        required=False,
        help_text='Refused with 409 when the connection is bound to another project.',
    )
    expected_season_id = serializers.IntegerField(
        required=False, help_text='Refused with 409 when season_id names another season.',
    )


class PlantingPlanImportApplyRequestSerializer(PlantingPlanImportRequestSerializer):
    """Planned planting plans to create, with the request_id that makes a retry safe."""

    request_id = serializers.UUIDField(
        help_text=(
            'Generate once per batch and reuse it on a retry: the same request_id never '
            'creates the plans twice.'
        ),
    )


class PlantingPlanImportPreviewSerializer(serializers.Serializer):
    """``PreviewPlan.as_dict`` in ``farm/services/planting_plan_import/resolution.py``."""

    project = serializers.DictField()
    active_season = serializers.DictField(allow_null=True)
    summary = serializers.DictField(
        help_text=(
            'Row counts: create, duplicate, skipped, error, open_assignment_rows (the error '
            'rows that only lack a crop or bed assignment).'
        ),
    )
    can_apply = serializers.BooleanField()
    seasons = serializers.ListField(child=serializers.DictField())
    missing_seasons = serializers.ListField(child=serializers.DictField())
    first_season_assignment = serializers.DictField(
        allow_null=True,
        help_text=(
            'Actual-only rows established before the first season and assigned to it: season, '
            'row_count, standing_time_expired_count; null when there are none.'
        ),
    )
    unresolved_references = serializers.DictField(
        help_text='Unknown or ambiguous crop and bed names with their candidates.',
    )
    items = serializers.ListField(
        child=serializers.DictField(),
        help_text=(
            'Per row: status, assignment_open (an error row that only needs a crop or bed '
            'from unresolved_references), resolved crop and bed, errors and warnings.'
        ),
    )


class PlantingPlanImportApplyResultSerializer(serializers.Serializer):
    """``apply_planting_plan_import`` in ``farm/services/planting_plan_import/apply.py``."""

    source = serializers.CharField()
    batch_id = serializers.IntegerField(
        allow_null=True, help_text='The project-history entry that can be undone in the app.',
    )
    created_count = serializers.IntegerField()
    duplicate_count = serializers.IntegerField()
    skipped_count = serializers.IntegerField()
    error_count = serializers.IntegerField()
    task_count = serializers.IntegerField()
    items = serializers.ListField(
        child=serializers.DictField(), required=False,
        help_text=(
            'API tokens and MCP connections: every row with its status (created, duplicate, '
            'skipped, error), planting_plan_id, errors and warnings.'
        ),
    )
    unresolved_references = serializers.DictField(required=False)


class BedSuggestionsSerializer(serializers.Serializer):
    """``PlantingPlanViewSet.bed_suggestions`` payload."""

    count = serializers.IntegerField()
    available_count = serializers.IntegerField(help_text='Beds with enough free area.')
    start_date = serializers.DateField()
    end_date = serializers.DateField()
    results = serializers.ListField(
        child=serializers.DictField(),
        help_text='One row per bed, best crop rotation fit first, with its free area in m².',
    )


class RotationCheckSerializer(serializers.Serializer):
    """``PlantingPlanViewSet.rotation_check`` payload."""

    status = serializers.CharField(help_text='conflict, accepted, hint, info or ok.')
    findings = serializers.ListField(child=serializers.DictField())
    bed_history = serializers.ListField(child=serializers.DictField())
    companion_findings = serializers.ListField(child=serializers.DictField())
    site_suitability_findings = serializers.ListField(child=serializers.DictField())


class TimingWindowCheckSerializer(serializers.Serializer):
    """``PlantingPlanViewSet.timing_window_check`` payload."""

    timing_window_findings = serializers.ListField(
        child=serializers.DictField(),
        help_text='Dates outside the crop timing windows; empty when the date fits.',
    )
    germination_findings = serializers.ListField(child=serializers.DictField())
    expected_emergence = serializers.DictField(
        allow_null=True, help_text='Earliest and latest expected emergence date.',
    )
