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
| `smallWeight` | weight per piece or bunch, seed amounts and packages | g | oz | 2, eighths and below 0.1: 3 |
| `smallHarvestWeight` | harvests recorded in g | g | oz | 2, eighths 3 |
| `yieldPerArea` | yield per area | kg/m² | lb/ft² | 2 |
| `seedWeightPerArea` | seed rate per area | g/m² | oz/100 ft² | 2, eighths and below 0.1: 3 |
| `seedWeightPerRow` | seed rate per row | g/m | oz/100 ft | 2, eighths and below 0.1: 3 |
| `countPerArea` | seeds or plants per area | /m² | /ft² | 2 |
| `countPerRow` | seeds per row | /m | /ft | 2 |
| `temperature` | germination and stratification | °C | °F | 0 |

Decimals are a maximum; trailing zeros are dropped. "Eighths" means that 1/8,
3/8, 5/8 and 7/8 keep their third decimal. Seed weights below 0.1 show three
decimals, because 1 g of seed is 0.035 oz. The metric decimals stay the choice of each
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
  A resized strip of any other width can match an area in ft² by chance (about one in
  5,000); its area is then also exact, not rounded.
- The automatic edge margin is half the larger of spacing and plant diameter. It
  is still rounded up to a millimetre, unless twice the margin is a whole
  0.005 in: 5 in then keep 2.5 in, and a side of 30 in holds 6 rows.
  In centimetres this concerns multiples of 12.7 mm only.
- A text whose German word contains the metre has a second key (`rowMetres`, `rowFeet`).
- A corner drawn within 0.005 m of an edge of the bed ends exactly at that edge, because
  the edge of a bed measured in metres is not on the grid of feet.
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

## Crops, crop library and seed demand

- **One table of fields:** `crops/cropMeasurements.ts` knows the kind of every
  crop field, with the seed-rate unit and the harvest method that decide it.
  Forms, filters, comparisons, history and diagnostics ask it.
- **Spacings** of a crop form are whole centimetres in a metric project, as
  before, and keep 0.0001 cm in a US customary project. A library spacing of
  6.35 cm therefore opens as 6 cm in a metric form and as 2.5 in here.
- **Rounding is not a change** (`readsTheSame`). It exists only in a project
  with US customary units; a metric project compares the stored values.
  - Forms: a value that reads like the opened one is unchanged, for the
    unsaved-changes prompt and for library edits.
  - Saving: a value that reads like the stored value, or like that of the linked
    library entry, is saved as exactly that value (`storedMeasurements.ts`). The
    stored value comes first, so a field the user did not change never moves. The
    API compares exact numbers, so the crop stays "up to date".
  - Comparing, linking and updating from the library: fields that differ by
    rounding only are not listed. When the user applies the comparison, they
    take the exact library value, except pinned ones. Bulk updates send the
    hidden conflicts as "take library" (`bulkLibraryRounding.ts`).
- **The library is metric.** Contributions are sent in metric; its pages show
  the units of the active project and metric without one.
- **Switching a unit keeps the number,** as in a metric project: 1.5 lb per plant
  becomes 1.5 lb/ft² when the harvest method changes, 1.25 g/m² becomes 1.25 g
  per metre. The same holds for the unit of a package.
- **A yield needs its harvest method.** A history entry or comparison that does
  not have it shows the stored number in kg.
- **Yield filters** keep their bounds in kg/m² and compare the shown numbers.
- **Seed demand** shows ounces, and pounds from 16 oz. Packages stay in ounces,
  so that a 20 oz bag reads as on the order. `SeedDemand` copies to the clipboard
  what the screen shows.
- **Files are metric:** headings and value names come from `cropFileLabel`; the
  import preview shows the numbers and units of the file.
- **Thousand kernel weight:** grams everywhere, also next to ounces.
- Example numbers in placeholders are round in each system (16 and 24 in, 40 and
  60 cm).

## Harvests, yields and the calendar

- **Recorded unit:** a harvest keeps its own unit. `kg` is shown and entered as
  lb, `g` as oz; pieces and bunches stay. The unit list names pounds and ounces
  (`harvests:units.lb`, `units.oz`), the stored code does not change.
  `smallHarvestWeight` differs from `smallWeight` only in its 12 stored
  decimals: with 0.001 g, three shares of 1 oz would exceed 3 oz.
- **Entered amounts** (`harvests/harvestAmounts.ts`): a weight in US units takes
  two decimals (eighths in oz) and a finer entry is refused, not rounded, so that
  it always reads back as typed. Metric amounts and counts keep three decimals. A
  text that reads like the stored amount or like the plan's area means that value.
- **Shares** are added in whole 10⁻¹², like the exact sum on the server, and
  compared with the harvest as the user reads them (`fitAllocations`). 2 lb and
  1.31 lb of a harvest stored as 1.5 kg (3.31 lb) are 0.0014 kg too much, but
  nothing the user can see or correct: the difference goes on an entered share
  that still reads the same, otherwise off the largest one. A difference of
  0.01 lb is an error or a remainder as before.
- **Small amounts:** a positive amount below the shown decimals is `< 0.01`,
  never 0.
- **Yield per area** is lb/ft². Its texts say "per ft²" with the symbol of `area`.
- **Axes:** the season comparison ends at 1, 2 or 5 times a power of ten in the
  shown unit. The forecast chart has four equal steps; in lb the step is a round
  number, in kg the axis still ends at the tallest column.
- **Sorting** by harvest uses the stored kilograms, which gives the same order.
- **Calendar:** accepting the free area of a bed sends the same area as the
  planting plan does (`fittingPlanArea`, `planAreaInput`).
- Task titles and generated notes contain no measurements.
- `common:tableExport` holds file headings only and stays metric, in the ratchet
  list too. The table export of the harvests and the project export fill the shared
  texts with `metricUnit`.

## Parts still to do

Parts 1 (growing areas and planting plans), 2 (crops, library, seed demand,
young plants, germination), 3 (harvests, yield overview, calendar, tasks) and 4
(Graphic) are converted, their manual chapters are not: `growing-areas.md`,
`planting-plans.md`, `projects-and-seasons.md`, `crops.md`, `purchasing.md`,
`harvest-and-yield.md`, `season-cycle.md` and `graphic.md` follow with the last
part, so that they do not describe a setting nobody can find.

Part numbers follow the issue. Convert the remaining texts with their tests, remove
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

### Last: show the setting

Add the control to Project settings > General next to the currency, with release
note, manual and page help, and offer US customary units when a user with
English (US) creates a project. Neither exists yet.

Texts with fixed units that this part has to reword: the page help of the
planting plans (`help:pages.plantingPlans`, bed metres in m and spacings in cm)
and of Graphic (`help:pages.graphical`), the manual chapters of parts 1 to 4, and
the sample table on the public home page, which stays metric (`metricUnit`).
