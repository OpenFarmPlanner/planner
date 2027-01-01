"""Allowlisted project data for spreadsheet interchange, including archived domain rows."""
from __future__ import annotations

import json

from django.core.serializers.json import DjangoJSONEncoder
from django.db import connection, models, transaction
from django.utils import timezone
from django.utils.decorators import method_decorator
from rest_framework.authentication import SessionAuthentication
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from farm.models import (
    Bed,
    BedLayout,
    Crop,
    CropCompanion,
    CropGrowingMethod,
    CropLoss,
    CropSupplierData,
    CropTaskTemplate,
    CropTimingWindow,
    Field,
    FieldLayout,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    HarvestRecord,
    Location,
    MediaFile,
    NoteAttachment,
    ParcelRotationGroup,
    ParcelRotationMember,
    PlantingPlan,
    Project,
    Season,
    SeasonPattern,
    SeedPackage,
    Supplier,
    Task,
)
from farm.project_context import get_active_project_or_400

from .export_crop_relations import CROP_RELATION_COLUMNS, with_crop_export_relations

# Both model and column lists are deliberate. A new private field must never
# become downloadable just because it was added to one of these models.
DOMAINS = (
    ("project", Project, (
        "id name description region default_currency default_bed_length_m default_bed_width_m "
        "deleted_at allow_succession_during_harvest succession_min_days_after_harvest_start"
    ).split()),
    ("media_file", MediaFile, (
        "id project_id uploaded_at"
    ).split()),
    ("location", Location, (
        "id light_condition soil_moisture irrigation soil_description wind_exposure water_supply "
        "name address description soil_type exposure latitude longitude length_m width_m "
        "boundary_x boundary_y bed_path_spacing_m parcel_path_spacing_m snap_to_path_spacing "
        "notes project_id"
    ).split()),
    ("field", Field, (
        "id light_condition soil_moisture irrigation soil_description wind_exposure water_supply "
        "name location_id area_sqm length_m width_m notes soil_type cultivation_environment "
        "project_id"
    ).split()),
    ("bed", Bed, (
        "id light_condition soil_moisture irrigation soil_description wind_exposure water_supply "
        "name field_id area_sqm length_m width_m notes soil_type project_id"
    ).split()),
    ("parcel_rotation_group", ParcelRotationGroup, (
        "id project_id name"
    ).split()),
    ("parcel_rotation_member", ParcelRotationMember, (
        "id project_id group_id field_id position bed_order"
    ).split()),
    ("bed_layout", BedLayout, (
        "id bed_id location_id project_id x y version scale runs_across_parcel"
    ).split()),
    ("field_layout", FieldLayout, (
        "id field_id location_id project_id x y version scale"
    ).split()),
    ("supplier", Supplier, (
        "id name homepage_url allowed_domains project_id"
    ).split()),
    ("crop", Crop, (
        "id name variety seed_type notes seed_supplier deleted_at image_file_id supplier_id "
        "selected_seed_demand_supplier_id supplier_product_url project_id crop_species_id "
        "source_public_crop_id derived_from_public_crop_id source_public_version "
        "is_modified_from_source origin_type "
        "creation_origin library_pinned_fields botanical_name crop_family_id nutrient_demand "
        "rotation_break_years cultivation_types tags cultivation_type "
        "growth_duration_pre_cultivation_days growth_duration_direct_sowing_days "
        "harvest_duration_days annual_harvest_window first_harvest_delay_years "
        "propagation_duration_days germination_temperature_optimal_min_c "
        "germination_temperature_optimal_max_c germination_temperature_min_c germination_days_min "
        "germination_days_max germination_temperature_requirement germination_light_requirement "
        "stratification_days_min stratification_days_max stratification_temperature_min_c "
        "stratification_temperature_max_c germination_types germination_pretreatment "
        "specific_properties plant_health pests_diseases light_requirement water_requirement "
        "life_cycle planning_type standing_time_years estimated_canopy_diameter_m winter_hardiness "
        "harvest_method expected_yield default_harvest_unit average_harvest_piece_weight_g "
        "average_harvest_bunch_weight_g allow_deviation_delivery_weeks distance_within_row_m "
        "row_spacing_m sowing_depth_m sowing_depth_max_m seed_rate_value seed_rate_unit "
        "seed_rate_by_cultivation sowing_calculation_safety_percent seed_rate_direct_value "
        "seed_rate_direct_unit sowing_calculation_safety_percent_direct "
        "seed_rate_pre_cultivation_value seed_rate_pre_cultivation_unit "
        "sowing_calculation_safety_percent_pre_cultivation thousand_kernel_weight_g "
        "seeding_requirement seeding_requirement_type display_color"
    ).split()),
    ("crop_supplier_data", CropSupplierData, (
        "id seed_status seed_exemption_status crop_id supplier_id project_id supplier_name "
        "supplier_url supplier_product_name supplier_product_url packaging_sizes package_currency "
        "thousand_kernel_weight_g germination_rate price notes source_url"
    ).split()),
    ("seed_package", SeedPackage, (
        "id crop_id project_id size_value size_unit evidence_text last_seen_at"
    ).split()),
    ("crop_task_template", CropTaskTemplate, (
        "id project_id crop_id title description reference_event day_offset repeat_yearly "
        "calendar_month_day repeat_interval_days repeat_until repeat_count deleted_at"
    ).split()),
    ("crop_companion", CropCompanion, (
        "id project_id crop_id companion_crop_id companion_species_id companion_family_id "
        "companion_text kind reason note notes"
    ).split()),
    ("season_pattern", SeasonPattern, (
        "id project_id start_day start_month"
    ).split()),
    ("season", Season, (
        "id project_id start_date end_date custom_label deleted_at"
    ).split()),
    ("planting_plan", PlantingPlan, (
        "id crop_id bed_id parcel_id site_id individual_bed individual_count individual_positions "
        "estimated_canopy_diameter_m cultivation_type planning_type planting_date "
        "planned_propagation_start_date planned_sowing_date harvest_date harvest_end_date "
        "clearing_date harvest_window_overrides "
        "harvest_occurrence_actuals harvest_date_is_explicit harvest_end_date_is_explicit "
        "actual_propagation_start_date actual_sowing_date actual_transplanting_date "
        "actual_harvest_start_date recorded_harvest_end_date quantity area_usage_sqm row_count "
        "row_length_m row_spacing_m in_row_spacing_m row_plant_count row_area_is_explicit layout "
        "parcel_rotation_basis notes rotation_conflict_accepted_at project_id season_id "
        "copied_from_plan_id growing_method_id"
    ).split()),
    ("crop_loss", CropLoss, (
        "id project_id planting_plan_id date loss_type cause extent_value extent_unit note"
    ).split()),
    ("harvest_record", HarvestRecord, (
        "id project_id crop_id date quantity unit note grams_per_unit conversion_source"
    ).split()),
    ("harvest_allocation", HarvestAllocation, (
        "id project_id harvest_id planting_plan_id quantity harvested_area_sqm"
    ).split()),
    ("task", Task, (
        "id title description planting_plan_id due_date status project_id season_id crop_id "
        "field_id origin template_id deleted_at calculated_due_date due_date_overridden "
        "occurrence_index suppressed_by_harvest_configuration"
    ).split()),
    ("note_attachment", NoteAttachment, (
        "id planting_plan_id caption width height size_bytes mime_type project_id"
    ).split()),
    ("growing_method", CropGrowingMethod, (
        "id crop_id name cultivation_type growth_duration_days harvest_duration_days "
        "propagation_duration_days row_spacing_m distance_within_row_m position"
    ).split()),
    ("timing_window", CropTimingWindow, (
        "id crop_id method_id kind unit start_month start_decade end_month end_decade start_week "
        "end_week environment position"
    ).split()),
    ("geometry_version", GrowingAreaGeometryVersion, (
        "id project_id location_id field_id bed_id parent_location_id parent_field_id "
        "effective_from state length_m width_m confirmed_area_sqm measurement_basis origin "
        "original_season_id superseded"
    ).split()),
)

_MODEL_KEYS = {model: key for key, model, _ in DOMAINS}
MAX_EXPORT_BYTES = 16 * 1024 * 1024
MAX_EXPORT_ROWS = 100_000


class ExportTooLarge(APIException):
    status_code = 413
    default_detail = "This project exceeds the spreadsheet export limit."


def _column_type(field: models.Field) -> str:
    if field.primary_key or field.is_relation or field.attname.endswith("_id"):
        return "id"
    if isinstance(field, models.JSONField):
        return "json"
    if isinstance(field, models.DateTimeField):
        return "string"
    if isinstance(field, models.DateField):
        return "date"
    if isinstance(field, models.BooleanField):
        return "boolean"
    if isinstance(field, models.IntegerField | models.FloatField | models.DecimalField):
        return "number"
    return "string"


def _validate_references(domains: dict) -> None:
    # Old or inconsistent links must never reveal an identifier from another
    # tenant. Resolve only against the IDs already read for this project.
    ids = {key: {row[0] for row in domain["rows"]} for key, domain in domains.items()}
    for domain in domains.values():
        for i, column in enumerate(domain["columns"]):
            target = column["target"]
            if target and any(
                row[i] is not None and row[i] not in ids[target] for row in domain["rows"]
            ):
                raise ValidationError("This project contains an unresolved record reference.")


def project_domain_rows(model: type[models.Model], project: Project) -> models.QuerySet:
    """Return every row of one domain that belongs to ``project``.

    Shared with the account data export (``accounts.data_export``).
    """
    manager = model._base_manager  # Includes archived crops and seasons referenced by plans.
    if model is Project:
        return manager.filter(pk=project.pk)
    if model in (CropTimingWindow, CropGrowingMethod):
        return manager.filter(crop__project_id=project.pk)
    if model is MediaFile:
        # Project history can retain pre-tenancy crop images. Include metadata only
        # for global media actually referenced by this project's own crops.
        used = Crop.all_objects.filter(project=project).values("image_file_id")
        return manager.filter(
            models.Q(project_id=project.pk) | models.Q(project__isnull=True, pk__in=used)
        )
    return manager.filter(project_id=project.pk)


def build_project_dataset(project: Project) -> dict:
    domains = {}
    byte_count = row_count = 0
    encoder = DjangoJSONEncoder(ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    for key, model, keys in DOMAINS:
        fields = [model._meta.get_field(name) for name in keys]
        columns = [
            {"key": field.attname, "type": _column_type(field),
             "target": _MODEL_KEYS.get(field.related_model)}
            for field in fields
        ]
        source = project_domain_rows(model, project).order_by("pk")
        if model is Crop:
            source = with_crop_export_relations(source)
            columns.extend(CROP_RELATION_COLUMNS)
        source = source.values_list(*(column["key"] for column in columns))
        rows = []
        for values in source.iterator(chunk_size=256):
            row = [
                str(value) if column["type"] == "id" and value is not None else value
                for column, value in zip(columns, values, strict=True)
            ]
            encoded = encoder.encode(row)
            byte_count += len(encoded.encode("utf-8"))
            row_count += 1
            if byte_count > MAX_EXPORT_BYTES or row_count > MAX_EXPORT_ROWS:
                raise ExportTooLarge()
            rows.append(json.loads(encoded))
        domains[key] = {"columns": columns, "rows": rows}
    _validate_references(domains)
    return {
        "version": 1, "project_id": str(project.pk), "timestamp": timezone.now().isoformat(),
        "domains": domains,
    }


@method_decorator(transaction.non_atomic_requests, name="dispatch")
class ProjectTabularExportView(APIView):
    authentication_classes = [SessionAuthentication]
    permission_classes = [IsAuthenticated]

    def dispatch(self, *args, **kwargs):
        # Establish the snapshot before DRF authenticates or checks membership.
        # PostgreSQL's ordinary READ COMMITTED requests take a new snapshot on
        # each SELECT. SQLite already uses one snapshot for the transaction.
        start_snapshot = connection.vendor == "postgresql" and not connection.in_atomic_block
        with transaction.atomic():
            if start_snapshot:
                with connection.cursor() as cursor:
                    cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            return super().dispatch(*args, **kwargs)

    def get(self, request):
        project = get_active_project_or_400(request)
        return Response(
            build_project_dataset(project), headers={"Cache-Control": "private, no-store"}
        )
