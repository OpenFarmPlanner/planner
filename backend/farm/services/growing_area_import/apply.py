"""Atomic apply for growing-area imports with revalidation and history batching."""

from __future__ import annotations

import json
from hashlib import sha256
from typing import Any

from farm.history.import_operations import execute_import_request
from farm.history.records import current_revision_batch
from farm.models import Bed, BedLayout, Field, FieldLayout, Location, Project, Season
from farm.services.bed_capacity import lock_crop_layout_project
from farm.services.growing_area_geometry import batched_initial_versions, geometry_creation_season

from .limits import GrowingAreaImportBlockedError, ParsedArea, ResolvedArea
from .resolution import PreviewPlan, build_preview_plan


def _request_fingerprint(
    project_id: int,
    season_id: int | None,
    source_project_id: int | None,
    raw_areas: list[Any],
) -> str:
    canonical = json.dumps(
        {
            'project_id': project_id,
            'season_id': season_id,
            'source_project_id': source_project_id,
            'areas': raw_areas,
        },
        sort_keys=True,
        separators=(',', ':'),
    )
    return sha256(canonical.encode('utf-8')).hexdigest()


def _create_location(project: Project, parsed: ParsedArea) -> Location:
    return Location.objects.create(
        project=project,
        name=parsed.name,
        length_m=parsed.length_m,
        width_m=parsed.width_m,
        light_condition=parsed.light_condition,
        soil_moisture=parsed.soil_moisture,
        irrigation=parsed.irrigation,
        soil_type=parsed.soil_type,
        exposure=parsed.exposure,
        address=parsed.address,
        description=parsed.description,
        latitude=parsed.latitude,
        longitude=parsed.longitude,
        soil_description=parsed.soil_description,
        wind_exposure=parsed.wind_exposure,
        water_supply=parsed.water_supply,
        notes=parsed.notes,
        boundary_x=parsed.layout.x if parsed.layout else None,
        boundary_y=parsed.layout.y if parsed.layout else None,
    )


def _create_field(project: Project, parent_location: Location, parsed: ParsedArea) -> Field:
    area_sqm = None if (parsed.length_m and parsed.width_m) else parsed.area_sqm
    fld = Field.objects.create(
        project=project,
        location=parent_location,
        name=parsed.name,
        length_m=parsed.length_m,
        width_m=parsed.width_m,
        area_sqm=area_sqm,
        light_condition=parsed.light_condition,
        soil_moisture=parsed.soil_moisture,
        irrigation=parsed.irrigation,
        soil_type=parsed.soil_type,
        cultivation_environment=parsed.cultivation_environment,
        soil_description=parsed.soil_description,
        wind_exposure=parsed.wind_exposure,
        water_supply=parsed.water_supply,
        notes=parsed.notes,
    )
    if parsed.layout is not None:
        FieldLayout.objects.create(
            project=project,
            location=parent_location,
            field=fld,
            x=parsed.layout.x,
            y=parsed.layout.y,
        )
    return fld


def _create_bed(project: Project, parent_field: Field, parsed: ParsedArea) -> Bed:
    area_sqm = None if (parsed.length_m and parsed.width_m) else parsed.area_sqm
    bed = Bed.objects.create(
        project=project,
        field=parent_field,
        name=parsed.name,
        length_m=parsed.length_m,
        width_m=parsed.width_m,
        area_sqm=area_sqm,
        light_condition=parsed.light_condition,
        soil_moisture=parsed.soil_moisture,
        irrigation=parsed.irrigation,
        soil_type=parsed.soil_type,
        soil_description=parsed.soil_description,
        wind_exposure=parsed.wind_exposure,
        water_supply=parsed.water_supply,
        notes=parsed.notes,
    )
    if parsed.layout is not None:
        BedLayout.objects.create(
            project=project,
            location=parent_field.location,
            bed=bed,
            x=parsed.layout.x,
            y=parsed.layout.y,
            runs_across_parcel=parsed.layout.runs_across_parcel,
        )
    return bed


def _resolve_created_parent_location(
    item: ResolvedArea, plan: PreviewPlan, created_locations: dict[int, Location],
) -> Location:
    if item.parent_file_index is not None and item.parent_file_index in created_locations:
        return created_locations[item.parent_file_index]
    return plan.target.locations_by_id[item.parent_target_id]  # type: ignore[index]


def _resolve_created_parent_field(
    item: ResolvedArea, plan: PreviewPlan, created_fields: dict[int, Field],
) -> Field:
    if item.parent_file_index is not None and item.parent_file_index in created_fields:
        return created_fields[item.parent_file_index]
    return plan.target.fields_by_id[item.parent_target_id]  # type: ignore[index]


def _write_plan(project: Project, season: Season | None, plan: PreviewPlan) -> dict[str, list[int]]:
    created_locations: dict[int, Location] = {}
    created_fields: dict[int, Field] = {}
    created_bed_ids: list[int] = []
    with geometry_creation_season(season), batched_initial_versions():
        for item in plan.items:
            if item.status == 'create' and item.parsed.area_type == 'location':
                created_locations[item.parsed.index] = _create_location(project, item.parsed)
        for item in plan.items:
            if item.status == 'create' and item.parsed.area_type == 'field':
                parent_loc = _resolve_created_parent_location(item, plan, created_locations)
                created_fields[item.parsed.index] = _create_field(project, parent_loc, item.parsed)
        for item in plan.items:
            if item.status == 'create' and item.parsed.area_type == 'bed':
                parent_fld = _resolve_created_parent_field(item, plan, created_fields)
                created_bed_ids.append(_create_bed(project, parent_fld, item.parsed).pk)
    return {
        'locations': [loc.pk for loc in created_locations.values()],
        'fields': [fld.pk for fld in created_fields.values()],
        'beds': created_bed_ids,
    }


def apply_growing_area_import(
    project: Project,
    season: Season | None,
    raw_areas: list[Any],
    *,
    request_id: Any,
    actor_id: int,
    actor_label: str,
    source_project_id: int | None = None,
) -> dict[str, Any]:
    """Revalidate under lock and atomically commit new growing areas in one batch."""
    fingerprint = _request_fingerprint(
        project.pk, season.pk if season else None, source_project_id, raw_areas,
    )

    def _run() -> dict[str, Any]:
        lock_crop_layout_project(project.pk)
        plan = build_preview_plan(
            project, season, raw_areas, source_project_id=source_project_id,
        )
        summary = plan.summary()
        if summary['error'] > 0 or summary['conflict'] > 0:
            raise GrowingAreaImportBlockedError(plan.as_dict())
        created_ids = (
            _write_plan(project, season, plan)
            if summary['create'] > 0
            else {'locations': [], 'fields': [], 'beds': []}
        )
        batch = current_revision_batch()
        return {
            'source': 'growing_area_import',
            'batch_id': batch.pk if batch is not None and summary['create'] > 0 else None,
            'created_count': summary['create'],
            'skipped_count': summary['skip'],
            'location_count': len(created_ids['locations']),
            'field_count': len(created_ids['fields']),
            'bed_count': len(created_ids['beds']),
            'season_label': season.label if season is not None else None,
            'created_ids': created_ids,
            'project': {'id': project.pk, 'name': project.name},
            'season': plan.as_dict()['season'],
        }

    return execute_import_request(
        project,
        request_id=request_id,
        actor_id=actor_id,
        actor_label=actor_label,
        phase=None,
        run=_run,
        request_fingerprint=fingerprint,
    )
