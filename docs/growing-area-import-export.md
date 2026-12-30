# Growing-area import and export

Issue [#2125](https://github.com/OpenFarmPlanner/planner/issues/2125) (epic #912).
This document defines the unified interchange schema for growing areas
(locations, parcels/fields and beds) across **ODS**, **XLSX**, **CSV** and
**JSON**, and specifies how export, template generation, validation, preview,
atomic import and history undo work.

## Supported formats

The Growing Areas page (`/app/fields-beds`) offers both export and import in the
same four formats, with **ODS first**:

1. **OpenDocument (.ods)** — single-sheet workbook with localized headings and values
2. **Excel (.xlsx)** — single-sheet workbook with localized headings and values
3. **CSV (.csv)** — UTF-8 single table (comma- or semicolon-delimited on import)
4. **JSON (.json)** — area-scoped interchange document (`openfarmplanner.growing_areas`, `schema_version: 1`)

Export and templates use the active UI language (`de`, `en`, `fr`, `es`, `it`,
`pt`, `nl`) with no separate language selector. Import recognizes canonical
English field keys as well as localized headings and choice labels from all
supported UI languages.

## Templates and files from elsewhere

The import dialog offers a template with examples in all four formats. It refuses
a **planting-plan file** before the preview (JSON with
`format: openfarmplanner.planting_plans`, or a spreadsheet with a
planting-plan-only column and no *Type*, parent ID, length or width column) and a
**whole-project export**; see
[files from elsewhere](planting-plan-import-export.md#templates-and-files-from-elsewhere).

## Interchange schema

### Supported stored fields

| Canonical key | Applies to | Type / values | Semantics |
| --- | --- | --- | --- |
| `type` | all | `location`, `field`, `bed` | Record level. Tabular exports write the localized label (`Standort`/`Parzelle`/`Beet`, etc.). Optional in hand-written tables: inferred from the deepest populated name column (`bed` → `field` → `location`). |
| `id` | all | optional text / integer string | Source record identifier for intra-file parent links and same-project disambiguation. Cross-project imports allocate new target IDs and remap `parent_id`. |
| `parent_id` | `field`, `bed` | optional text / integer string | Source identifier of the parent (`location` for `field`, `field` for `bed`). Resolved inside the file first; same-project target lookups require authorized project membership and never attach to an unrelated record. |
| `location` | all | string (max 200) | Location name. Required on `location` rows; readable ancestor reference on `field` and `bed` rows. |
| `field` | `field`, `bed` | string (max 200) | Parcel/field name. Required on `field` rows; readable parent reference on `bed` rows. |
| `bed` | `bed` | string (max 200) | Bed name. Required on `bed` rows. |
| `length_m` | all | optional positive number (`> 0`) | Length in metres. Fractional values preserved; absent values stay `null` (never filled from project defaults). |
| `width_m` | all | optional positive number (`> 0`) | Width in metres. Fractional values preserved; absent values stay `null`. |
| `area_sqm` | `field`, `bed` (stored when declared); `location` (derived) | optional positive decimal (`≥ 0.01`, max 1 decimal place unless it is an area [measured in feet](units.md#stored-precision), no fixed upper size; only what the area column stores, 999,999,999.9, is refused as `area_too_large`) | **Derived** whenever both `length_m` and `width_m` are supplied (`length × width`, rounded to 0.01 m² on locations and 0.1 m² on fields/beds; exact when both sides are measured in feet). Stored as declared area on `field`/`bed` only when at least one side is absent. Locations cannot store a declared area without both sides. |
| `light_condition` | all | `sunny`, `partial_shade`, `shade`, or empty/`null` | **Own value only.** Empty/`null` means *not specified here (inherited)*. Exports never flatten inherited parent values into child overrides. |
| `soil_moisture` | all | `dry`, `normal`, `moist`, or empty/`null` | **Own value only** (typical long-term soil moisture). Empty/`null` means inherited. |
| `irrigation` | all | `available`, `unavailable`, or empty/`null` | **Own value only.** Empty/`null` means unknown/inherited (`unavailable` is explicit). |
| `soil_type` | all | `sand`, `loam`, `clay`, or empty/`null` | **Own value only.** Empty/`null` means inherited. |
| `cultivation_environment` | `field` only | `open_field`, `polytunnel`, `greenhouse`, or empty/`null` | Not inherited. Rejected if set on `location` or `bed`. |
| `exposure` | `location` only | `north`, `south`, `east`, `west`, `flat`, or empty/`null` | Slope orientation, not inherited. Rejected if set on `field` or `bed`. |
| `soil_description` | all | optional text | Descriptive soil peculiarities. Not inherited. |
| `wind_exposure` | all | optional text | Wind exposure / protection notes. Not inherited. |
| `water_supply` | all | optional text | Water supply notes. Not inherited. |
| `address` | `location` only | optional text | Location address. Rejected if set on `field` or `bed`. |
| `description` | `location` only | optional text | Location description. Rejected if set on `field` or `bed`. |
| `latitude` | `location` only | optional finite number (`-90` to `90`) | Geographic latitude. Rejected if set on `field` or `bed`. |
| `longitude` | `location` only | optional finite number (`-180` to `180`) | Geographic longitude. Rejected if set on `field` or `bed`. |
| `notes` | all | optional text (multiline preserved) | Free-text notes. Not inherited. |
| `layout_x` | all | optional finite number (`≥ 0` for `field`/`bed`) | Schematic X coordinate (`Location.boundary_x`, `FieldLayout.x`, `BedLayout.x`). Must be paired with `layout_y`. |
| `layout_y` | all | optional finite number (`≥ 0` for `field`/`bed`) | Schematic Y coordinate (`Location.boundary_y`, `FieldLayout.y`, `BedLayout.y`). Must be paired with `layout_x`. |
| `runs_across_parcel` | `bed` only | optional boolean (`false` default) | Bed orientation inside its parcel (`BedLayout.runs_across_parcel`). Rejected if `true` on `location` or `field`. |

### Derived / read-only fields

The Growing Areas table export (ODS, XLSX, CSV) also includes read-only context
columns from the table view. Import explicitly ignores these columns and skips
planting-plan context rows:

- `crop` (only populated on read-only `planting_plan` context rows)
- `planned_plant_count` (season summary)
- `parcel_rotation_group` (managed in parcel rotation settings)
- `area_sqm` when both `length_m` and `width_m` are supplied (checked for consistency; recomputed by the model)

### Explicitly excluded data

The following data are outside the growing-area interchange scope and are not
imported or mutated by this workflow:

- `project` ownership (always bound to the authorized active target project)
- `effective_site_conditions` (computed at runtime from own values + hierarchy)
- `created_at`, `updated_at`, and export timestamps
- Historical geometry timelines (`GrowingAreaGeometryVersion` revisions)
- `image_file` / media attachments
- Graphic snapping defaults on locations (`bed_path_spacing_m`, `parcel_path_spacing_m`, `snap_to_path_spacing`)
- Parcel rotation groups and memberships (`ParcelRotationGroup`, `ParcelRotationMember`)
- Crops, planting plans, individual plants, crop layouts, harvests, crop losses, tasks and audit history
- Full-project backup restoration (handled by version history)

## JSON envelope (`growing_areas_v1`)

```json
{
  "format": "openfarmplanner.growing_areas",
  "schema_version": 1,
  "exported_at": "2026-12-10T12:00:00.000Z",
  "source_project_id": 42,
  "season": {
    "id": 7,
    "label": "2026",
    "start_date": "2026-01-01",
    "end_date": "2026-12-31"
  },
  "areas": [
    {
      "type": "location",
      "id": "1",
      "name": "North Farm",
      "length_m": 120.5,
      "width_m": 80,
      "area_sqm": 9640,
      "light_condition": "sunny",
      "soil_moisture": "normal",
      "irrigation": "available",
      "soil_type": "loam",
      "exposure": "south",
      "address": "Field Lane 12",
      "description": "Main production site",
      "latitude": 48.137,
      "longitude": 11.576,
      "soil_description": "",
      "wind_exposure": "",
      "water_supply": "",
      "notes": "Line 1\nLine 2",
      "layout": { "x": 40, "y": 60 }
    },
    {
      "type": "field",
      "id": "10",
      "parent_id": "1",
      "location": "North Farm",
      "name": "Parcel A",
      "length_m": 40,
      "width_m": 15.5,
      "area_sqm": 620,
      "cultivation_environment": "open_field",
      "light_condition": null,
      "soil_moisture": null,
      "irrigation": null,
      "soil_type": null,
      "soil_description": "",
      "wind_exposure": "",
      "water_supply": "",
      "notes": "",
      "layout": { "x": 50, "y": 80 }
    },
    {
      "type": "bed",
      "id": "100",
      "parent_id": "10",
      "location": "North Farm",
      "field": "Parcel A",
      "name": "Bed 1",
      "length_m": 12.5,
      "width_m": 1.2,
      "area_sqm": 15,
      "light_condition": "partial_shade",
      "soil_moisture": null,
      "irrigation": null,
      "soil_type": null,
      "soil_description": "",
      "wind_exposure": "",
      "water_supply": "",
      "notes": "",
      "layout": { "x": 10, "y": 20, "runs_across_parcel": false }
    }
  ]
}
```

## Resolution, conflict and safety rules

- **Order-independent hierarchy:** rows/entries may appear in any order,
  including beds before parcels and parcels before locations. The server builds
  the parent-child graph first and creates records top-down (`location` →
  `field` → `bed`).
- **Safe creation and reuse:** initial scope is creation with safe reuse of
  exact unchanged matches.
  - Missing in target project → `create`
  - Existing record in target project with all supplied fields matching → `skip`
  - Existing record in target project with differing fields, or retired/not yet
    available in the selected season → `conflict` (no overwrite, resize,
    reparent or deletion)
  - Missing parent, ambiguous parent, duplicate record in file, invalid
    measurements/enums, disallowed cross-level fields, formula cells or
    invalid schematic placement → `error`
- **Project-scoped IDs:** source IDs identify records inside the file. Across
  projects (or when a numeric ID collides with an unrelated target record),
  natural hierarchy identity (`location` name, `(location, field)`, `(field,
  bed)`) governs matching; new target IDs are allocated and all `parent_id`
  references are remapped.
- **Season-effective creation:** new areas use `geometry_creation_season` with
  the active season (`X-Season-Id`), leaving earlier seasons' geometry and
  history untouched.
- **Placement validation:** supplied schematic coordinates (`layout_x`/`layout_y`,
  `runs_across_parcel`) are validated with `check_child_area_position` against
  any existing direct planting layouts on the parent. Files without positions
  import cleanly and can be arranged afterward in Graphic.
- **Atomic commit & history undo:** `POST /api/growing-area-imports/preview/`
  is read-only. `POST /api/growing-area-imports/apply/` revalidates the whole
  payload under project locks inside one database transaction; any error or
  conflict leaves zero partial rows. Committed imports record one
  `BatchOperation` (with `source: "growing_area_import"`) via
  `execute_import_request`, visible and selectively undoable in Project History.
- **Per-file limit:** one import request accepts up to 5,000 growing areas
  (`MAX_IMPORT_AREAS`, with `DATA_UPLOAD_MAX_MEMORY_SIZE` set to 10 MiB so
  5,000-area JSON payloads are accepted). Larger farms split files by location.
- **Session-only API:** the preview and apply endpoints are session-authenticated
  and require active project membership (`X-Project-Id`); they are not exposed
  on project API tokens or MCP.

## Replacing the untouched default location (#2639)

Every new project gets one location named after it (`perform_create` in
`farm/projects/views.py`, the list fallback `ensure_active_project_location`). A file
that brings its own locations would leave that location behind, empty. The preview
therefore offers to replace it:

- **Offer:** `replaceable_default_location` (`{id, name}` or `null`) in the preview
  response, decided by `find_replaceable_default_location`
  (`farm/services/growing_area_import/default_location.py`) on the same plan that apply
  revalidates. The line appears only when the import can be applied, creates at least
  one location, and still leaves the default location empty.
- **"Untouched" is decided conservatively; any doubt means no offer.** All of these must
  hold: it is the project's only location and the project has no parcels, beds or
  layouts; no stored value differs from what a new location starts with (measurements,
  boundary, coordinates, texts, site conditions, path spacing and snapping; only the
  name is free); `updated_at` is within seconds of `created_at` (or of the verified
  restore that brought it back); its revision history holds nothing beyond `created`
  entries and `deleted`/`restored` entries from a reverted growing-area import (or a
  single unambiguous point-in-time project restore that reversed a replacing import)
  (#2712) — any `updated` revision, non-import deletion, ambiguous or redone revert, or
  later save keeps blocking the offer; the manual-deletion guard (`area_removal_preserves_records`: planting plans,
  tasks, dated geometry changes) finds nothing to keep; and a deletion cascades to
  nothing but its own setup geometry version. No file entry may match, fill or name it
  (same location name, parcels or beds placed in it), so a file that reuses the default
  location's name keeps today's matching behavior.
- **Apply:** `POST /api/growing-area-imports/apply/` takes the optional
  `replace_default_location_id` (the id shown in the preview; part of the request
  fingerprint). The row is locked, the plan is revalidated and the location is deleted
  after the new areas are created, inside the same transaction and import batch. The
  deletion is recorded like any other change of the batch (a `deleted` revision), so
  Project History shows it and undoing the import restores the location. A stale or
  different id is ignored; the response reports `replaced_default_location`.
- **Frontend:** the dialog shows the checkbox (checked by default) and sends the id
  only while it is checked. After a replacement, `forgetRemovedLocation`
  (`components/hierarchy/removedLocationState.ts`) removes the session-persisted
  references to the removed location (Graphic selection and camera, expanded rows,
  list filters, workspace origins). The location-list fallback never recreates the
  location because the project has locations after the import.

