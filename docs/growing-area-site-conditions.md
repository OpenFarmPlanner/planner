# Growing areas: site conditions, list toolbar and details

Issue #1075 (epic #912). This page records how site conditions of locations
(Standorte), fields (Parzellen) and beds (Beete) are stored and inherited, how
the Growing Areas list searches and filters them, and how the entity detail
pages work.

## Site-condition data

All values are optional. Legacy rows without them stay valid and unchanged.

| Property | Stored on | Values | Inherited |
| --- | --- | --- | --- |
| `light_condition` | location, field, bed | `sunny`, `partial_shade`, `shade` | yes |
| `soil_moisture` | location, field, bed | `dry`, `normal`, `moist` | yes |
| `irrigation` | location, field, bed | `available`, `unavailable` | yes |
| `soil_type` | location (existing field), field, bed | `sand`, `loam`, `clay` | yes |
| `soil_description` | location, field, bed | free text | no |
| `wind_exposure` | location, field, bed | free text | no |
| `water_supply` | location, field, bed | free text | no |
| `cultivation_environment` | field only | `open_field`, `polytunnel`, `greenhouse` | no |
| `exposure` (slope orientation) | location only (existing field) | `north`, `south`, `east`, `west`, `flat` | no |

`soil_moisture` is the soil's **typical long-term** moisture, not a measured
current value. Its UI label is just "Feuchtigkeit" / "Moisture" (the site
context already says it is about the soil), with the values Trocken / Frisch /
Feucht (en: Dry / Moderately moist / Moist); the stored values stay `dry`,
`normal`, `moist`. Wherever the label appears (column header, filter, detail
form and page) an info tooltip states the long-term meaning
(`hierarchy:siteConditions.help.soil_moisture`).

Decisions:

- **Empty means "not specified here", never a value.** `irrigation = null`
  is unknown; `unavailable` is an explicit statement. Filters and the UI keep
  the two apart ("Not specified" vs "Not available"). Irrigation availability
  is not proof that a bed is watered and says nothing about soil moisture.
- **`Location.exposure` is slope orientation**, not light. It is shown as
  "Slope orientation" and stays separate from the light conditions and from the
  graphical view's rotation. It is not inherited.
- **Soil type reuses `Location.soil_type`** as the location default; fields and
  beds got their own nullable override column with the same choices. There is
  no second soil-type model.
- Descriptive texts and notes belong to the entity they were entered on and
  are never copied down the hierarchy. Dimensions (#1190) are geometry, not
  inherited environment.
- The cultivation environment is recorded only; no climate or frost
  adjustment is derived from it (#872).

## Inheritance

For each inherited property the **effective value** is the nearest explicitly
set value along bed → field → location, otherwise unknown. Changing a parent
never touches explicit child values. "Reset to inherited" clears the child's
own value (`null`).

The rule lives in exactly one backend service,
`backend/farm/services/site_conditions.py`. Every structure serializer exposes
the read-only `effective_site_conditions` (value, source level, source id and
name per property); the list endpoints read the parent chain from their
existing `select_related`, so the query count is flat
(`test_api_query_counts.py`). Crop-to-bed hints read the same effective
conditions from this service.

The frontend recomputes the same values locally in
`frontend/src/components/hierarchy/utils/siteConditions.ts`, so a changed
location default shows on its fields and beds at once. Both implementations
are pinned to the same cases by `tests/fixtures/site_conditions.json`.

Duplicating a field or a bed copies the structured conditions (like the
dimensions) but not the texts or notes.

## Site suitability in planning

The planting plan's site hints use `check_site_suitability` for saved plans
and for previews, including drafts with a crop and bed but no date. A known
effective light value outside the crop's suitable choices produces an
advisory hint. `sunny` on the bed maps to
`full_sun` on the crop. The water hint requires high crop water needs, dry soil
and explicit unavailability of irrigation. A missing required input suppresses
its hint. The explanation shows inherited sources, and plans remain saveable.

For a local check, preview this fixture from `backend/`, then repeat with
`--apply` after confirming the printed database target.

```bash
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_crop_site_acceptance --username LOCAL_ACCOUNT --database-name EXACT_LOCAL_DATABASE
```

In **Crop site suitability acceptance**, edit **Site suitability crop** and
confirm that Full sun and Partial shade are selected. In Planting Plans, open
the saved plan's area assignment. **Inherited bed** shows light and water hints
with their sources. Selecting **Sunny override bed** removes both hints and
the plan can still be saved. Re-running the fixture preserves manual edits.

## Growing Areas list: Search / Filter / Columns

The toolbar above the grid is the shared
`components/data-grid/DataGridSearchToolbar.tsx`, also used by the planting
plans (`PlantingPlanSearchToolbar` is a thin wrapper). The filter chip groups
(`components/filters/FilterChipGroup.tsx`) and the active-filter chips
(`components/filters/ActiveFilterChips.tsx`) are shared as well; the domain
logic stays separate: `components/hierarchy/utils/growingAreaSearch.ts` here,
`pages/plantingPlanSearch.ts` for plans.

- Search and filters follow [search.md](./search.md#growing-areas): AND across
  terms and filters, OR within a filter. Filters: location, field, light, soil
  moisture, irrigation; the three condition filters match the **effective**
  value, also while their columns are hidden, and offer "Not specified".
- Every match keeps its parent rows, which are expanded once when the matches
  change (a parent collapsed afterwards stays collapsed). Unsaved draft rows
  are never filtered out.
- The filters apply only to the list (desktop grid and mobile list), never to
  the graphical view.
- On the touch-friendly list, the view switch, Search, Filter and workspace
  menu share a row. The workspace menu opens rotation management. The result
  count appears below the row while search or filters are active, including
  zero results. Desktop keeps Search, Filter, Columns, rotation management
  and the total count above the grid. Compact actions have localized names
  and 44 px targets.
- Cultivation environment, Light, Moisture and Irrigation available are
  optional grid columns, hidden by default (`useColumnVisibility`'s
  `defaultHiddenFields`, persisted under `tableColumns.fieldsBedsHierarchy`).
  Light, Moisture and Irrigation show the effective value (inherited values are
  grey with an "Inherited from …" tooltip) and edit inline with "Inherit (…)"
  as the reset option. Cultivation environment is stored on parcels only:
  location rows show `—` (read-only), parcel rows edit inline with
  Not specified / Open field / Polytunnel / Greenhouse, and bed rows display
  their parcel's effective environment in the same read-only inherited
  presentation without bed overrides. New, unsaved rows get their conditions
  after the first save. Soil type and the texts are edited on the detail page
  only.

## Graphic workspace toolbar

List and Graphic stay in the shared topbar. Add location appears there in List
and in Edit areas. The Graphic workspace has exactly one content toolbar
(#1993). Its left side holds the location selector (only with more than one
location; a single location has no control there, #2352) and a two-option mode selector, **Planning** (default) and **Edit
areas**; from 1200 px it also holds the icon group Undo, Redo and the
multi-selection rectangle, which stays reachable whether the sidebar is open or
not. Its right side holds the reference date (Planning only), the save status
and Graphic settings. When the date is irrelevant, the other controls stay in
place. Narrow toolbars show the mode options as icons with tooltips; a visible
text label never gets a redundant tooltip. Compact dates include a two-digit
year when space allows, and the date button's accessible name includes the full
date. In fullscreen, date, save status and settings stay together beside the
canvas tools.

The save status is an indicator, not an action: saved, saving, failed (error
colour), unsaved draft or confirmation required. It only reports the
workspace's own checked writes and stays empty until something was saved in
this session; there is no Save button and no success toast for routine saves.

Add plants (Planning) and Add parcel / Add bed (Edit areas) live in the
Graphic sidebar, see [architecture overview](./architecture-overview.md).

The Legend button stays in the bottom-left corner of the canvas during pan,
zoom and fullscreen. It opens a scrollable popover with the current display
mode's symbols and the bed details selector. In graphic edit mode it describes
the schematic layout. The narrow layout uses a labeled icon button. Escape or
clicking outside closes the popover.

## Default bed dimensions

Under Project settings → General, project admins can set either or both
default bed dimensions. Clear either field and save to unset that side. The
project API stores an explicit `null` and leaves omitted settings untouched.
The desktop draft, mobile create sheet and bulk dialog prefill the configured
sides when opened. Sides without a default still use
the form's existing suggestions. User edits and cleared inputs persist in the
draft. Duplication, imports and existing beds retain their own dimensions.

## Detail pages

Routes (`components/hierarchy/details/hierarchyDetailRoutes.ts`):
`/app/fields-beds/locations/:id`, `/app/fields-beds/fields/:id`,
`/app/fields-beds/beds/:id`. They are shareable and open from the top entry of
each row's three-dot/context menu ("Location details" …), separated from the
other actions; the mobile list's sheet shows the same entry. A normal cell
click, double click or keyboard action in the grid does not navigate.

- Back and the first breadcrumb return to `/app/fields-beds?highlight=<type>:<id>`,
  which focuses and flashes the row; search and filters come back from the
  session (see search.md). There is no separate Locations menu entry; the
  single location of a project keeps its row and its Details action.
- Read mode shows sections only when they have content: general (parent,
  description, address), dimensions (#1190's location dimensions included),
  site conditions (including parcel cultivation environment, shown read-only
  with its parcel source on beds) with their source, soil and site texts, the direct children,
  the planting plans of the active season on the covered beds (linking to
  `/app/planting-plans?planId=`, to be pointed at the #1043 detail page once
  it exists), and notes. There is no "show all fields" toggle.
- The planting-plan section indicates loading and offers Retry if the request
  fails. A successful empty result hides the section. Retry stays available
  while editing and preserves the draft and the selected area.
- Edit mode shows every optional field, including empty ones, with parcel
  cultivation environment under Site conditions (without offering bed overrides)
  and "Reset to inherited" next to an own value of a field or bed. Leaving with
  unsaved changes is guarded by `useNavigationBlocker`.
- Unknown or foreign ids show a not-found state with a way back (the API is
  project-scoped, so another project's entity is never loaded).
- The section primitives (`components/layout/DetailPrimitives.tsx`) are shared
  with the crop library; there is no universal detail-page abstraction.

Kept extensible for later: pH measurements with date, photos and soil-analysis
attachments are new sections, not new inheritance rules.
