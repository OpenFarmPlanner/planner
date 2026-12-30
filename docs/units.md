# Units of measurement

A project shows and accepts measurements in metric or US customary units
(#3231). This page holds the rules, the precision decisions and the plan for
converting the screens. The setting has no control in the interface until all
parts below are done.

## Rules

- `Project.unit_system` (`metric` by default, `us_customary`) is a project
  setting like the currency: every member sees the same units, only a project
  admin changes it (`PATCH /projects/<id>/`). New, demo and existing projects
  are metric.
- The setting changes how a value is shown and entered, nothing else. Stored
  values, calculations, API and MCP answers and exported files are SI/metric in
  both settings. No backend code may read the setting to decide what to store
  or answer.
- All conversion goes through `frontend/src/utils/measurementConversion.ts`.
  Every value handed to it or returned by it is in the metric unit of the table
  below, so a screen converts only where it formats, parses or names a limit.
  In a metric project the helpers return their input: a converted screen must
  render exactly what it rendered before.
- A component calls `useMeasurements()` (`frontend/src/hooks/useMeasurements.ts`)
  and passes the returned `Measurements` on to column builders and other plain
  helpers. It binds the conversion helpers to the units of the active project
  (`project_unit_system` of the membership already loaded) and the UI language:
  `number`, `text`, `input`, `parse`, `toMetric`, `unit`. Decimal fields are a
  `MeasurementField` (`components/inputs/`), with metric values in and out.
  Texts built outside a component (API errors) read `getActiveUnitSystem()`.
- A text never contains a unit. It takes the symbol as the placeholder
  `{{unit}}`, filled with `measurements.unit(kind)` (`common:units.*`). A word
  that contains the unit has one key per system: "Bed metres" and "Bed feet".
- A key that a file or a screen not converted yet shares with a converted
  screen is filled with `metricUnit(kind, t)`: files keep metric headings.
- A stored value that reads the same as the edited one was not changed
  (`isSameMeasurement`): keep the stored value, and do not list the field as
  different from the library.

## Kinds of measurement

| Kind | Used for | Metric | US customary | Shown decimals (US) |
| --- | --- | --- | --- | --- |
| `length` | sides of locations, parcels and beds, paths, row length, bed metres ("bed feet"), canopy diameter | m | ft | 2 |
| `smallLength` | row spacing, in-row spacing, sowing depth | cm | in | 2, eighths 3 |
| `area` | areas | m² | ft² | 2 |
| `weight` | harvests, yields, yield per plant, large seed amounts | kg | lb | 2 |
| `smallWeight` | weight per piece or bunch, seed amounts and packages | g | oz | 2, eighths 3 |
| `yieldPerArea` | yield per area | kg/m² | lb/ft² | 2 |
| `seedWeightPerArea` | seed rate per area | g/m² | oz/100 ft² | 2, eighths 3 |
| `seedWeightPerRow` | seed rate per row | g/m | oz/100 ft | 2, eighths 3 |
| `countPerArea` | seeds or plants per area | /m² | /ft² | 2 |
| `countPerRow` | seeds per row | /m | /ft | 2 |
| `temperature` | germination and stratification | °C | °F | 0 |

Decimals are a maximum; trailing zeros are dropped. "Eighths" means that 1/8,
3/8, 5/8 and 7/8 keep their third decimal. The metric decimals stay the choice of each
screen. The two count kinds are not in the table of the issue; without them a
seed rate would mix ft² and m² in one field.

Symbols differ in three languages: French uses `pi`/`po`, Portuguese `pol.`,
Swedish `fot`/`tum`. All others use `ft`, `in`; `lb`, `oz` and `°F` are the same
everywhere.

**Never converted:** the thousand kernel weight (always grams), the API, MCP and
webhooks, import and export files with their column names and format help,
history snapshots. Areas have no acres.

## Stored precision

A value typed with normal US precision must read back as typed, and sums must
still fit exactly: five plans of 50 ft² fill a bed of 250 ft², three shares of
1 lb are a harvest of 3 lb, and 8 ft hold 24 plants at 4 in. Rounded storage
fails the second kind of requirement long before the first, so the columns are
fine enough to hold 0.01 ft, 1/8 in, 0.01 ft² and 0.01 lb exactly.

| Field | Before | Now | Why |
| --- | --- | --- | --- |
| `Bed`/`Field.area_sqm` | (10,1) | (19,10) | 250 ft² = 23.22576 m² was 23.2 (249.72 ft²) |
| `GrowingAreaGeometryVersion.confirmed_area_sqm` | (14,2) | (22,10) | mirrors the row above |
| `PlantingPlan.area_usage_sqm` | (10,2) | (18,10) | 5 × 50 ft² = 23.25 m² did not fit 250 ft² |
| `PlantingPlan.row_spacing_m`, `in_row_spacing_m` | (6,3) | (9,6) | 2.5 in = 0.0635 m was 0.064 (2.52 in) |
| `PlantingPlan.row_length_m` | (8,3) | (11,6) | 8 ft = 2.4384 m was 2.438: 23 plants at 4 in |
| `Crop`/`PlantingPlan.estimated_canopy_diameter_m` | (7,2) | (11,6) | 2.5 ft = 0.762 m was 0.76 (2.49 ft) |
| `HarvestRecord`/`HarvestAllocation.quantity` | (12,3) | (21,12) | 3 × 1 lb = 1.362 kg exceeded 3 lb = 1.361 kg |
| `HarvestAllocation.harvested_area_sqm` | (10,3) | (17,10) | as the plan area |
| `CropLoss.extent_value` | (12,3) | (19,10) | as the plan area |
| spacings, depths, seed rates, temperatures of crops; sides; path widths; bed defaults | float | unchanged | nothing is rounded |
| `expected_yield` | (11,3) | unchanged | 0.001 kg/m² = 0.0002 lb/ft²; 0.001 kg = 0.002 lb |
| average weight per piece or bunch, `grams_per_unit` | (10,3) | unchanged | 0.001 g = 0.00004 oz |
| supplier package sizes | JSON number | unchanged | nothing is rounded |
| `SeedPackage.size_value` | (10,1) | unchanged | legacy, not written by the interface |
| sides and offsets in `PlantingPlan.layout` | JSON, 0.01 m (`y_m`, `length_m`: 0.000000001 m) | 0.000000001 m | 2.5 ft = 0.762 m was 0.76: a layout could not fill the bed |
| margins in `layout` | JSON, 0.001 m | 0.000001 m | 2.5 in = 0.0635 m |
| `plant_diameter_m` in `layout`, `individual_positions` | JSON, 0.01 m | 0.000001 m | 4 in = 0.1016 m |

How metric output stays the same:

- `MeasurementDecimalField` (`farm/models/measurement_fields.py`) reads a value
  with the decimals of the old column and adds digits only when the value has
  them: 12.5 m² is `12.50`, 50 ft² is `4.645152`. Values from `.values()`,
  history snapshots and exports follow automatically. A serializer uses
  `MeasurementSerializerMixin` (or `MeasurementField`) for the same notation; a
  test fails for one that does not.
- `area_from_sides` rounds length × width as before, unless both sides are
  whole hundredths of a foot; then the exact area is kept. This depends on the
  sides only. Sides in whole centimetres qualify only when both are multiples
  of 3.81 m, and get the exact area then (3.81 × 7.62 m = 29.0322 m²).
- A declared parcel or bed area and a crop-loss area take the metric decimals or
  an area measured in feet; 23.25 m² is still refused for a bed. Plan areas,
  rows, spacings, canopy and harvest quantities accept more decimals from API
  clients than before.
- One intended difference: the row length of a generated layout is no longer
  rounded to millimetres. It shows only for in-row spacings with fractions of a
  millimetre (possible through the API), where rounding could lose a plant:
  3 × 3.35 cm was stored as 0.100 m, which holds 2.

Migration 0232 changes column types only and no value. PostgreSQL rewrites the
tables under an exclusive lock (18 s for 200,000 plans, beds and harvests each on
a development machine, PostgreSQL 16). Rolling back rounds to the old decimals.

Rejected: tolerances in every capacity, share and count check (many places, and
each hides real errors); fewer decimals (4 decimals for areas still overfill the
bed); a unit column or storage in US units; precision that depends on the
setting.

## Calculated areas and comparisons

These rules depend on the values only, never on the setting. The backend and the
frontend have the same rule twice; the shared fixtures in `tests/fixtures/` pin
them.

- **Sides:** `foot_grid_area` (`farm/measurements.py`) and `footGridArea`
  (`measurementConversion.ts`): exact when both sides are whole 0.01 ft. An area
  that was measured in feet (`isFootArea`) is not rounded again to 0.1 or
  0.01 m². Bed metres × width and a series of beds use the same rule.
- **Plant count:** `area_for_plant_count` (`plant_count.py`) and `areaFor`
  (`plantDensity.ts`) keep the exact area when both spacings are whole 0.005 in,
  rounded down to ten decimals so that it never exceeds its bed: 900 plants at
  10 × 4 in are 250 ft². Any other spacing gives 0.01 m² as before. Spacings in
  whole or half centimetres qualify only as multiples of 63.5 cm.
- **Rows:** the area of explicit rows is exact when both sides are whole
  0.005 in (`inchSideArea`), and a suggested row length in inches is not cut to
  millimetres.
- **Sums:** the capacity of a bed, the parcel area and the calendar's capacity
  band compare sums with a tolerance of 0.000001 m² (`exceedsArea`,
  `planting-plans/areaUnits.ts`), which is floating-point noise and not a
  rounding allowance.
- **Free area in a plan:** a metric project takes it rounded down to 0.01 m²,
  unless it was measured in feet; a project with US units takes it exactly. An
  entry that reads like the free area means the free area: 107.64 ft² in a bed
  of 10 m² is 10 m², not 10.00008 m².
- **Requests:** `area_input_value` accepts 0.01 m² only and reports a finer
  entry. An area converted from ft², stored or calculated goes to
  `area_usage_sqm` when it has more decimals (`planAreaInput`).
- **Import** of growing areas and planting plans: files are metric; an area
  measured in feet keeps its decimals.

The rows of the two tables hold metric numbers in both settings. The growing-area
grid converts in `valueGetter`/`valueSetter`; the area and bed-metre editors of
the planting plans show the converted number and write the metric one. Copying
rows to the clipboard uses the numbers and headings of the screen.

## Graphic

Two roles of metres, both from `useMetreDisplay(role)` (`utils/metreDisplay.ts`):

| Role | Used for | Metric | US customary |
| --- | --- | --- | --- |
| `extent` | sides, positions, row length, canopy diameter, measured distances of areas | m | ft |
| `spacing` | plant and row distances, edge margins, the distance guide and notice of single plants | m | in |

Path width and the snap distance stay in cm, or in. `SpacingField` is the
field for the second role; it takes and returns metres.

**Steps** (`utils/metreGrid.ts`) belong to the interface of a project and are
never sent as a setting. Values already stored are not moved to them.

| Step | Metric | US customary |
| --- | --- | --- |
| Draw or resize an area freely; smallest side | 0.1 m | 3 in (0.25 ft) |
| Draw or resize with a snapping edge | 0.01 m | 0.01 ft |
| Arrow key; larger step | 0.1 m; 1 m | 3 in; 1 ft |
| Plant cursor of the keyboard | 0.5 m | 1 ft |
| Plant position; its moves | 0.01 m | 0.000001 m as clicked; 0.005 in |
| Row spacing spread from a fixed count | 0.001 m | 0.005 in |
| Scale bar | 1, 2, 5 × 10ⁿ m or cm | 1, 2, 5 × 10ⁿ ft; 6, 3, 2, 1 in below 1 ft |

Reason: garden planners for the US show a grid of 1 ft squares and home-design
programs snap to 12 in with inches in between. 3 in is a whole 0.25 ft, reads
exactly in both units and is as fine as the metric 0.1 m. 0.005 in holds every
0.01 ft, 1/8 in and 0.01 in.

**Layouts that fill a bed.** The sides of a layout are as fine as those of a bed,
so a layout that fills a bed of 100 × 2.5 ft is 30.48 × 0.762 m. No migration:
the values are JSON, stored metric layouts and their API notation stay the same
(0.76 stays `0.76`), and older rows are valid as they are.

- `rectangles_area` (`farm/measurements.py`) and `rectanglesArea`
  (`planting-plans/plantLayouts.ts`) sum the footprints of a layout: exact when
  all are measured in feet or inches (whole 0.01 ft or 0.005 in) or are strips of
  an area entered in ft², otherwise rounded to 0.01 m² as before. Sides in whole
  centimetres qualify only as multiples of 3.81 m.
- The automatic edge margin is half the larger of spacing and plant diameter. It
  is still rounded up to a millimetre, unless twice the margin is a whole
  0.005 in: 5 in then keep 2.5 in, and a side of 30 in holds 6 rows.
  In centimetres this concerns multiples of 12.7 mm only.
- A text whose German word contains the metre has a second key (`rowMetres`, `rowFeet`).
- A field accepts the remaining side of its parent as it reads: 3.94 ft in a bed
  of 1.2 m is 1.2 m, not 1.200912 m.
- Requests of the drag tools for single plants carry `coordinate_places: 6` in a
  project with US units, because the server derives the stored position itself.
  Without it, it rounds to 0.01 m as before, so other clients see no change.
- Moves of layouts and plants keep the decimals of the distance: a layout moved
  by whole centimetres stays on centimetres.
- Conversion of a layout to single plants keeps inch spacings exactly and places
  every other plant on centimetres.

An entry that would not read back as typed is refused as invalid instead of
being rounded.

## Parts still to do

Parts 1 (growing areas and planting plans) and 4 (Graphic) are converted, their
manual chapters are not: `growing-areas.md`, `planting-plans.md`,
`projects-and-seasons.md` and `graphic.md` follow with the last part, so that they
do not describe a setting nobody can find.

Part numbers follow the issue. Convert the listed files with their tests, remove
their keys from `frontend/src/__tests__/i18nFixedMetricUnits.json` (a ratchet:
the list may only get shorter) and update the manual chapter in all languages.
Texts per namespace are the keys of that list. A key that a file export shares
with a screen needs a separate metric text for the file; those files are
`crops/cropExchangeColumns.ts`, `crops/spreadsheetColumns.ts`,
`components/hierarchy/growingAreaExchange.ts`,
`planting-plans/plantingPlanExchange.ts`, `projects/projectExportLabels.ts`,
`projects/projectExportValues.ts`, `projects/projectTabularExport.ts` and
`export/foreignImportFile.ts`.

Paths are relative to `frontend/src/`.

### 2. Crops, library, seed demand, germination

Texts: `crops` without `export.columns` and `import.help`; `help` for seed demand.

- In `crops/`: `CropDetail.tsx`, `CropForm.tsx`, `CropFiltersPopover.tsx`,
  `CropGrowingMethodsSection.tsx`, `CropSeedDetails.tsx`,
  `CropSupplierOfferEditor.tsx`, `GrowingMethodDialog.tsx`,
  `sections/GerminationSection.tsx`, `sections/SeedingSection.tsx`,
  `sections/SpacingSection.tsx` (canopy with two decimals),
  `sections/SupplierOffersSection.tsx`, `sections/YieldSection.tsx`,
  `bulkLibraryUpdateFormatters.ts`, `cropDetailFormatters.ts`,
  `cropFormChangeDetection.ts`, `cropFormDraft.ts` and
  `publicCropFormAdapter.ts` (both round spacings to whole centimetres: 2.5 in
  would become 6 cm), `cropLibraryAction.ts`, `germination.ts`,
  `growingMethods.ts`, `historyFieldLabels.ts`, `libraryFieldPin.ts`,
  `libraryLink.ts`, `supplierDataRows.ts`, `validation.ts`,
  `varietyComparisonFields.ts`, `varietyValueSource.ts`.
- In `crop-library/`: `components/publicCropLibrary/formatters.ts`,
  `components/PublicCropFiltersPopover.tsx`, `pages/PublicCropLibraryPage.tsx`,
  `provenanceGroups.ts`, `publicCropFilters.ts`. The library stays metric;
  comparisons use `isSameMeasurement`.
- In `pages/`: `cropsHistoryUtils.ts`, `cropsSaveUtils.ts`, `SeedDemand.tsx`,
  `SeedDemandCells.tsx`, `seedDemandDiagnostics.ts`, `seedDemandFormat.ts`,
  `YoungPlantDemand.tsx`, `plantingSpacingDiagnostics.ts`.
- Manual: `crops.md`, `purchasing.md`.

### 3. Harvests, yield overview, calendar, tasks

Texts: `harvests`, `yieldOverview`, `ganttChart`, `help` for the yield overview,
`common:tableExport` (file headings, metric).

- `harvests/HarvestDialog.tsx` (counts thousandths), `harvests/HarvestRecords.tsx`,
  `harvests/harvestDisplay.ts`; the record's own unit is `kg`, `g`, `piece` or
  `bunch`, of which only the first two convert.
- In `pages/`: `YieldComparisonSummary.tsx`, `YieldCropMatrix.tsx`,
  `YieldDistributionChart.tsx`, `YieldSeasonChart.tsx`, `YieldSeasonDetails.tsx`,
  `yieldOverviewUtils.ts`, `yieldSeasonChartData.ts`, `ganttChartUtils.ts`,
  `useCalendarMoveCapacity.tsx`, `IndividualMoveDialog.tsx`;
  `components/gantt/BedCapacityBand.tsx`; harvest amounts in
  `planting-plans/PlantingPlanDateCells.tsx`, `plantingPlanSortValue.ts`,
  `PlantingPlanDetails.tsx`, `CropLossDialog.tsx` and
  `PreviousSeasonReference.tsx`. `formatAreaM2` (`plantingPlansUtils.ts`) stays
  metric for `useCalendarMoveCapacity.tsx` only and goes with it.
- `formatCropLossExtent` is metric unless it gets `measurements`:
  `YieldSeasonDetails.tsx` and `IndividualMoveDialog.tsx` do not pass them yet.
- Task titles and notes hold no converted amounts; check generated texts.
- Manual: `harvest-and-yield.md`, `season-cycle.md`.

### Last: show the setting

Add the control to Project settings > General next to the currency, with release
note, manual and page help, and offer US customary units when a user with
English (US) creates a project. Neither exists yet.

Texts with fixed units that this part has to reword: the page help of the
planting plans (`help:pages.plantingPlans`, bed metres in m and spacings in cm)
and of Graphic (`help:pages.graphical`), the manual chapters of parts 1 and 4, and the
sample table on the public home page, which stays metric (`metricUnit`).
