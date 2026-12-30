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
- A component reads the setting with `useUnitSystem()`
  (`frontend/src/hooks/useUnitSystem.ts`), which takes it from the membership
  already loaded (`project_unit_system`). Pass the system on to plain helpers.
- A text never contains a unit. It takes the symbol as a placeholder, filled
  with `t(measurementUnitKey(kind, system))` (`common:units.*`).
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
| `PlantingPlan.layout`, `individual_positions` | JSON, mostly 0.01 m | unchanged | open, see part 4 |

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

## Parts still to do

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

### 1. Growing areas and planting plans

Texts: `hierarchy`, `beds`, `fields:columns`, `plantingPlans`, and the area
fields of `common:errorFieldLabels`.

- Growing areas, in `components/hierarchy/`: `HierarchyColumns.tsx`,
  `BulkBedCreateDialog.tsx`, `BulkBedLayoutPreview.tsx`,
  `DuplicateFieldDialog.tsx`, `details/GrowingAreaDetailForm.tsx`,
  `geometryChange/GeometryChangeDialog.tsx`,
  `geometryChange/AffectedPlanList.tsx`, `mobile/HierarchyEditSheet.tsx`,
  `mobile/hierarchyMobileFormatting.ts`, `hooks/useBedOperations.ts`,
  `hooks/useFieldOperations.ts`, `hooks/useHierarchyRowUpdate.ts`,
  `utils/bedDimensions.ts`, `utils/bulkBedCreatePlan.ts`,
  `utils/dimensionCellState.ts`, `utils/hierarchyAreaParsing.ts` (rounds to
  0.1 m²), `utils/hierarchyLockedCells.ts`, `utils/hierarchyRowDraft.ts`,
  `utils/hierarchyRowSave.ts`, `utils/hierarchyUtils.ts`,
  `utils/locationPathSpacing.ts`.
- Pages: `pages/FieldsBedsHierarchy.tsx`, `pages/FieldsBedsHierarchyMobile.tsx`,
  `pages/GrowingAreaDetailPage.tsx`, `pages/GrowingAreaCoverageRows.tsx`,
  `pages/Locations.tsx`, `pages/useAreaValidationDialog.ts`,
  `pages/ProjectSettingsPage.tsx` (default bed), `api/errors.ts` (limits in
  messages).
- Planting plans: `pages/PlantingPlans.tsx`, `pages/plantingPlansUtils.ts`,
  `pages/usePlantingPlanHierarchy.ts`, `pages/bedCapacityIntervals.ts` (counts
  hundredths of m²), `components/data-grid/areaM2EditCellValue.ts`,
  `components/planting-plans/InlineBedPicker.tsx`, `bedPickerOptions.ts`,
  `MobilePlanFormDialog.tsx`, `rotation/rotationCopy.ts`,
  `rotation/useRotationQueries.ts`; in `planting-plans/`: `BedMetresCell.tsx`,
  `bedMetres.ts`, `bedCapacityStatus.ts`, `explicitRows.ts` (0.01 m²),
  `PlantingPlanRows.tsx` (three decimals in metres), `PlacedPlanRows.tsx`,
  `PlantingPlanDetails.tsx`, `PreviousSeasonReference.tsx`, `plantDensity.ts`,
  `planGrowingMethod.ts`, `plantingPlanLockedCells.ts`,
  `usePlantingPlanGridAPI.ts`, `CropLossDialog.tsx` and `cropLossDisplay.ts`
  (area); `seasons/ParcelRotationCopyPreview.tsx`.
- `area_input_value` accepts 0.01 m² only. A US client sends `area_usage_sqm`,
  which takes the full precision.
- Decide: an area derived from a plant count is rounded to 0.01 m²
  (`PlantingPlanSerializer`, `plant_count.py`), so 900 plants at 10 × 4 in are
  23.23 m² and do not fit their bed of exactly 250 ft². The plan import rounds
  areas to 0.01 m² as well.
- Manual: `growing-areas.md`, `planting-plans.md`, `projects-and-seasons.md`.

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
  `PlantingPlanDetails.tsx` and `CropLossDialog.tsx`.
- Task titles and notes hold no converted amounts; check generated texts.
- Manual: `harvest-and-yield.md`, `season-cycle.md`.

### 4. Graphic

Texts: `fields:graphical`, `fields:individualPlants`, the Graphic shortcut in
`navigation`.

- In `pages/`: every `Graphical*.tsx`, `graphical*.ts`,
  `cropLayoutPlantingValues.ts`, `cropLayoutSnapping.ts`,
  `individualPlantGeneration.ts`, `individualPlantGeometry.ts`,
  `individualPlantTools.ts`, `schematicRowDirection.ts`, `toolNoticeMessage.ts`,
  `useBedCapacityNotices.ts`, `useCropLayoutEdit.ts`, `useIndividualPlants.ts`;
  in `planting-plans/`: `automaticBedLayouts.ts`, `cropLayoutPlacement.ts`,
  `cropLayoutCorrectionMessage.ts`, `CropLayoutConversionDialog.tsx`,
  `CropLayoutCorrectionContent.tsx`, `IndividualPlanGenerationRequest.tsx`,
  `IndividualPlantGenerationDialog.tsx`, `plantLayouts.ts`,
  `plantingPattern.ts`; `seasons/SeasonCopyUnplacedLayouts.tsx`;
  `commands/shortcutReference.ts`.
- Decide: layouts and positions are stored in whole centimetres
  (`CropLayoutSerializer`, `individual_positions`), so a layout that fills a bed
  2.5 ft wide is 0.76 m wide and its area is not 250 ft². Snapping steps need US
  values.
- Manual: `graphic.md`.

### Last: show the setting

Add the control to Project settings > General next to the currency, with release
note, manual and page help, and offer US customary units when a user with
English (US) creates a project. Neither exists yet.
