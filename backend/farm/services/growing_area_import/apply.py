"""Atomic apply for growing-area imports with revalidation and history batching."""

from __future__ import annotations

import json
from decimal import Decimal
from hashlib import sha256
from typing import Any

from farm.history.import_operations import execute_import_request
from farm.history.records import current_revision_batch
from farm.models import Bed, BedLayout, Field, FieldLayout, Location, Project, Season
from farm.services.bed_capacity import lock_crop_layout_project
from farm.services.growing_area_geometry import (
    batched_initial_versions,
    derive_area,
    geometry_creation_season,
    sync_saved_area,
)

from .limits import GrowingAreaImportBlockedError, ParsedArea, ResolvedArea
from .resolution import PreviewPlan, build_preview_plan


def _request_fingerprint(
    project_id: int,
    season_id: int | None,
    source_project_id: int | None,
    raw_areas: list[Any],
    replace_default_location_id: int | None,
) -> str:
    canonical = json.dumps(
        {
            'project_id': project_id,
            'season_id': season_id,
            'source_project_id': source_project_id,
            'areas': raw_areas,
            'replace_default_location_id': replace_default_location_id,
        },
        sort_keys=True,
        separators=(',', ':'),
    )
    return sha256(canonical.encode('utf-8')).hexdigest()


def _build_location(project: Project, parsed: ParsedArea) -> Location:
    return Location(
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


def _computed_area(parsed: ParsedArea) -> Decimal | None:
    if parsed.length_m is not None and parsed.width_m is not None:
        return derive_area('bed', parsed.length_m, parsed.width_m)
    return parsed.area_sqm


def _build_field(project: Project, parent_location: Location, parsed: ParsedArea) -> Field:
    return Field(
        project=project,
        location=parent_location,
        name=parsed.name,
        length_m=parsed.length_m,
        width_m=parsed.width_m,
        area_sqm=_computed_area(parsed),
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


def _build_bed(project: Project, parent_field: Field, parsed: ParsedArea) -> Bed:
    return Bed(
        project=project,
        field=parent_field,
        name=parsed.name,
        length_m=parsed.length_m,
        width_m=parsed.width_m,
        area_sqm=_computed_area(parsed),
        light_condition=parsed.light_condition,
        soil_moisture=parsed.soil_moisture,
        irrigation=parsed.irrigation,
        soil_type=parsed.soil_type,
        soil_description=parsed.soil_description,
        wind_exposure=parsed.wind_exposure,
        water_supply=parsed.water_supply,
        notes=parsed.notes,
    )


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


def _bulk_create_locations(
    project: Project,
    plan: PreviewPlan,
) -> dict[int, Location]:
    loc_items = [
        item for item in plan.items
        if item.status == 'create' and item.parsed.area_type == 'location'
    ]
    if not loc_items:
        return {}
    locs = Location.objects.bulk_create(
        [_build_location(project, item.parsed) for item in loc_items],
        batch_size=500,
    )
    created: dict[int, Location] = {}
    for item, loc in zip(loc_items, locs, strict=True):
        sync_saved_area(loc, created=True)
        created[item.parsed.index] = loc
    return created


def _bulk_create_fields(
    project: Project,
    plan: PreviewPlan,
    created_locations: dict[int, Location],
) -> dict[int, Field]:
    field_items = [
        item for item in plan.items
        if item.status == 'create' and item.parsed.area_type == 'field'
    ]
    if not field_items:
        return {}
    field_parents = [
        _resolve_created_parent_location(item, plan, created_locations)
        for item in field_items
    ]
    fields = Field.objects.bulk_create(
        [
            _build_field(project, parent_loc, item.parsed)
            for item, parent_loc in zip(field_items, field_parents, strict=True)
        ],
        batch_size=500,
    )
    created: dict[int, Field] = {}
    field_layouts: list[FieldLayout] = []
    for item, parent_loc, fld in zip(field_items, field_parents, fields, strict=True):
        sync_saved_area(fld, created=True)
        created[item.parsed.index] = fld
        if item.parsed.layout is not None:
            field_layouts.append(FieldLayout(
                project=project,
                location=parent_loc,
                field=fld,
                x=item.parsed.layout.x,
                y=item.parsed.layout.y,
            ))
    if field_layouts:
        FieldLayout.objects.bulk_create(field_layouts, batch_size=500)
    return created


def _bulk_create_beds(
    project: Project,
    plan: PreviewPlan,
    created_fields: dict[int, Field],
) -> list[int]:
    bed_items = [
        item for item in plan.items
        if item.status == 'create' and item.parsed.area_type == 'bed'
    ]
    if not bed_items:
        return []
    bed_parents = [
        _resolve_created_parent_field(item, plan, created_fields)
        for item in bed_items
    ]
    beds = Bed.objects.bulk_create(
        [
            _build_bed(project, parent_fld, item.parsed)
            for item, parent_fld in zip(bed_items, bed_parents, strict=True)
        ],
        batch_size=500,
    )
    created_ids: list[int] = []
    bed_layouts: list[BedLayout] = []
    for item, parent_fld, bed in zip(bed_items, bed_parents, beds, strict=True):
        sync_saved_area(bed, created=True)
        created_ids.append(bed.pk)
        if item.parsed.layout is not None:
            bed_layouts.append(BedLayout(
                project=project,
                location_id=parent_fld.location_id,
                bed=bed,
                x=item.parsed.layout.x,
                y=item.parsed.layout.y,
                runs_across_parcel=item.parsed.layout.runs_across_parcel,
            ))
    if bed_layouts:
        BedLayout.objects.bulk_create(bed_layouts, batch_size=500)
    return created_ids


def _write_plan(project: Project, season: Season | None, plan: PreviewPlan) -> dict[str, list[int]]:
    with geometry_creation_season(season), batched_initial_versions():
        created_locations = _bulk_create_locations(project, plan)
        created_fields = _bulk_create_fields(project, plan, created_locations)
        created_bed_ids = _bulk_create_beds(project, plan, created_fields)

    return {
        'locations': [loc.pk for loc in created_locations.values()],
        'fields': [fld.pk for fld in created_fields.values()],
        'beds': created_bed_ids,
    }


def _agreed_default_location(
    plan: PreviewPlan, replace_default_location_id: int | None,
) -> Location | None:
    """The untouched default location the grower agreed to replace, if it still qualifies."""
    location = plan.replaceable_default_location
    if location is None or location.pk != replace_default_location_id:
        return None
    return location


def apply_growing_area_import(
    project: Project,
    season: Season | None,
    raw_areas: list[Any],
    *,
    request_id: Any,
    actor_id: int,
    actor_label: str,
    source_project_id: int | None = None,
    replace_default_location_id: int | None = None,
) -> dict[str, Any]:
    """Revalidate under lock and atomically commit new growing areas in one batch.

    ``replace_default_location_id`` names the untouched default location the grower agreed
    to replace; it is removed in the same transaction and history batch only when the
    revalidated plan still finds it replaceable (#2639).
    """
    fingerprint = _request_fingerprint(
        project.pk, season.pk if season else None, source_project_id, raw_areas,
        replace_default_location_id,
    )

    def _run() -> dict[str, Any]:
        lock_crop_layout_project(project.pk)
        if replace_default_location_id is not None:
            # Hold the row so no edit slips in between the untouched check and the removal.
            list(Location.objects.select_for_update().filter(
                project=project, pk=replace_default_location_id,
            ))
        plan = build_preview_plan(
            project, season, raw_areas, source_project_id=source_project_id,
        )
        summary = plan.summary()
        if summary['error'] > 0 or summary['conflict'] > 0:
            raise GrowingAreaImportBlockedError(plan.as_dict())
        agreed_location = _agreed_default_location(plan, replace_default_location_id)
        created_ids = (
            _write_plan(project, season, plan)
            if summary['create'] > 0
            else {'locations': [], 'fields': [], 'beds': []}
        )
        replaced = None
        if agreed_location is not None:
            replaced = {'id': agreed_location.pk, 'name': agreed_location.name}
            agreed_location.delete()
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
            'replaced_default_location': replaced,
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
