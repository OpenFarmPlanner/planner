# Growing methods (Anbauverfahren)

A crop can describe several named **growing methods** (#2912): onions grown as
seed onions or as pickling onions, both direct-sown, each with its own sowing
period, growth duration and spacing. A planting plan chooses one of them and
then plans with that method's values. A crop without methods works exactly as
before; only its page has the add button.

Delivered in three parts: the data model, the value resolution, the planning
hints, the API, history, restore and the project exports (part 1); the
editing and detail view and the crop spreadsheet and JSON exchange (part 2); the
method choice in planting plans and the plan spreadsheet exchange (part 3).

## Crop page

Methods are managed on the crop page, one at a time, and not in the crop form
(#3096): with every method expanded inside the form, the form nearly doubled
and the add button was not found.

- The **Growing methods** section (`CropGrowingMethodsSection`) shows on the
  page of a Kultur and of a crop without one, with its add button also when no
  method exists yet. Each method is one entry with its cultivation type, its
  own values, the windows it plans with and its year bar; a kind without own
  windows shows the crop's, as a plan would use them.
- Adding and editing open `GrowingMethodDialog` for exactly one method: name
  and cultivation type, the durations, the two spacings and the windows of the
  kinds its cultivation type uses (direct sowing and harvest, or
  pre-cultivation, planting and harvest). An empty value shows the crop's and
  says so, since the plan falls back to it.
- The entry's menu duplicates, moves up or down and deletes. A duplicate opens
  in the dialog under a name the crop does not use yet and is stored only on
  save. Deleting names the consequence for the plans that use the method.
- The API replaces the whole list, so every change first reads the stored crop
  and applies only itself to that list (`applyGrowingMethodChange`). A method
  added or changed elsewhere in the meantime stays; a method deleted elsewhere
  is reported on save.
- Changing a method's cultivation type drops its windows of kinds the new type
  does not use, and its propagation duration when it is no longer
  pre-cultivation. Every API and import write applies the same rule
  (`fit_method_to_cultivation_type`, kinds in `METHOD_WINDOW_KINDS`; the
  frontend twin `growingMethodWindowKinds` is pinned to it by
  `tests/fixtures/timing_windows.json`), so a stale window never stays
  invisible on a method.
- The dialog checks names (required on submit, unique ignoring case and
  spaces, at most 100 characters), cultivation types, day ranges (0–3650),
  negative spacings and incomplete windows at the field; server codes map to
  the same localized messages (`growingMethodServerErrors.ts`).
- The crop form never writes methods. It refuses to deselect a cultivation
  type that one of the crop's methods uses and names that method.
- A linked Sorte shows its Kultur's methods read-only with a hint that they
  are edited in the Kultur.

## Planting plans

- The plan form (mobile create, edit and duplicate) and the planting-plan table
  choose cultivation type and method in one **Cultivation type** field
  (`planCultivationOptions()` in
  `frontend/src/planting-plans/planGrowingMethod.ts`): every method the crop
  offers with each type it can be grown as ("Direct sowing · Seed onion"; a
  transplanting method also as bought-in plants), then the crop's types
  "· no method". A crop without methods offers its plain types. A Sorte offers
  its Kultur's methods (see [Who offers which
  methods](#who-offers-which-methods)).
- The plan still stores both fields. Only the control holds them as one value
  (`type` or `type:methodId`, `planCultivationValue()`), and the table's value
  setter splits it. Changing the crop clears a method the new crop does not
  offer (`keptGrowingMethodId()`), as the API does (see [Cultivation type of a
  plan](#cultivation-type-of-a-plan)).
- The table sorts and searches that column by the text it shows. The filter
  panel keeps filtering by cultivation type, and copying a row, the spreadsheet
  and the JSON exchange keep two separate values.
- The frontend resolves durations and plants per m² like the backend, plan
  over method over Sorte over Kultur (`planCropDuration()`,
  `planPlantsPerSqm()`): the sowing date of a pre-cultivation plan, the plant
  count from the area and the area from the plant count use the method's
  values. Harvest dates are calculated by the backend on save.
- The live checks carry the method as `growing_method_id`: timing windows,
  rotation and companion check, bed suggestions, harvest overlap and the
  remaining-area check. For `remaining-area`, `rotation-check` and
  `bed-suggestions`, an omitted parameter keeps the stored method of an edited
  plan of the same crop, blank means none and a method the crop does not offer
  is ignored. `timing-window-check` answers a method the crop does not offer
  with 404 `growing_method_not_found`, and omitted means none.
- API tokens and MCP connections set, change or clear a plan's method with
  `growing_method` on `PATCH /planting-plans/{id}/` (`update_planting_plan`),
  under the same rules as the app.
- The plan detail shows the method's name under the crop context; the plan
  API returns it as `growing_method_name`.
- The plan spreadsheet and JSON exchange has a **Growing method** column after
  the cultivation type: the export writes the name, the import matches it to
  the crop's offered methods (ignoring case and spaces) and reports
  `unknown_growing_method`, or `growing_method_cultivation_type_mismatch` for
  an explicit cultivation type the method does not fit. A row without a
  cultivation type takes the method's. See
  [planting-plan import/export](./planting-plan-import-export.md).

## Model

`CropGrowingMethod` (`farm/models/crops.py`) belongs to one crop:

| Field | Meaning |
| --- | --- |
| `name` | Required, at most 100 characters, unique per crop ignoring case and surrounding spaces (checked by the serializer). |
| `cultivation_type` | `pre_cultivation` or `direct_sowing`; one of the crop's cultivation types. |
| `growth_duration_days`, `harvest_duration_days`, `propagation_duration_days` | Optional, replace the crop value. |
| `row_spacing_m`, `distance_within_row_m` | Optional, in metres (SI); the API reads and writes centimetres. |
| `position` | Display order. |

A method's windows are `CropTimingWindow` rows with `method` set. The crop's
own windows have `method = NULL`; every crop-level reader
(`load_timing_window_index`, `replace_crop_timing_windows`) filters on that, so
method windows never appear as crop windows.

`PlantingPlan.growing_method` is a nullable FK (`SET_NULL`).

Seed rate, sowing depth and yield stay crop values in this version: the
handbook rows that motivated the feature differ mainly in calendar, duration
and spacing, and a per-method seed rate would split the seed demand logic.

## Who offers which methods

Methods are stored on a general Kultur or on a crop without one. A linked
Sorte has no methods of its own and offers its general Kultur's
(`offering_crop()` in `farm/services/growing_methods.py`); the crop API
refuses methods on a linked Sorte (`growing_methods_on_variety`) and returns
the offered ones as `effective_growing_methods` with `inherited: true`.

## Value resolution for a plan

For a plan, the first value found wins (`resolve_plan_crop_field()`):

1. an explicit value on the plan (its own row spacing and distance, explicit
   harvest dates);
2. the chosen method's value;
3. the Sorte's own value;
4. the general Kultur's value.

The growth duration also depends on the plan's cultivation type, see
[below](#growth-duration-per-cultivation-type-3500).

Everything that reads a crop duration or spacing for a plan goes through this
resolver: harvest date calculation (`PlantingPlan._effective_crop_days`), the
propagation start of hints, tasks and germination, plant counts (rows and the
area estimate, `resolve_plan_plants_per_m2`), an area entered as a plant count,
the recommended layout spacing, the seed and young-plant demand and the yield
comparison.

A plan never keeps or reports a method its crop does not offer:

- Choosing another crop in a plan clears a method that crop does not offer.
- A change to which methods a crop offers runs
  `reconcile_offered_growing_methods`: deleting the general Kultur, moving a
  Sorte or Kultur to another crop species (species review, library swap, the
  crop group's species sync) or renaming its variety. It clears the method of
  every plan whose crop no longer offers it, with a plan revision that names
  the lost method (`_cleared_growing_method_id`). When the crop offers that
  method again (the Kultur restored, the Sorte moved back) and the plan has not
  changed since, the plan gets it back.
- Value resolution (`plan_growing_method`) and the plan API's `growing_method`
  ignore a method the crop does not offer, should a stored link still point to
  one.

### Growth duration per cultivation type (#3500)

A crop has one growth duration for transplanting, counted from the planting,
and one for direct sowing, counted from the sowing in the bed. Neither is ever
converted into the other, and harvest duration and spacing stay shared. Where
they are stored and why, and what the alias `growth_duration_days` does, is in
[data-model.md](data-model.md#growth-durations-per-cultivation-type-3500). An
import from the crop library brings both, see
[growth durations of an entry](crop-library-architecture.md#growth-durations-of-an-entry-3500).

A plan uses the duration of its cultivation type; bought-in plants use the one
for transplanting. The first value found wins (owner decision 2026-12-31):

1. an explicit value on the plan;
2. the chosen method's value;
3. the Sorte's value for the plan's type;
4. the general Kultur's value for the plan's type;
5. the Sorte's value for the other type, with the note below;
6. the general Kultur's value for the other type, with the note.

So the Kultur's value for the right type comes before the Sorte's for the other
one. `resolve_growth_duration()` in `crop_inheritance.py` applies steps 3 to 6,
`cropGrowthDuration()` in `frontend/src/crops/growthDurations.ts` is its twin. A
plan without a cultivation type is calculated as the crop's default type.

A duration also counts while the crop does not offer its type: it stays stored
when a type is deselected, hidden in the form and the crop page, and shows again
once the type is back.

### A growth duration meant for the other cultivation type (#3500)

`missing_growth_duration_type()`, next to the resolver, names the type whose
duration is missing in steps 5 and 6: `direct_sowing`, or `pre_cultivation` for
both kinds of transplanting. It only informs and changes no date. There is
nothing to name when the method supplies the duration, the plan or the crop has
no cultivation type, no crop duration or no start to count from, the harvest
start is fixed or recorded, or a perennial follows its annual harvest window. A
perennial without such a window, a carried-over plan and individual plants are
calculated like any other plan and get the note.

Adding the missing duration to the crop recalculates the stored harvest dates of
its plans like any other change to a duration, in the same undoable step, and
the note disappears. Fixed harvest dates stay.

- The plan detail endpoint returns it as `missing_growth_duration_type`, for
  the plan details, agents and MCP. The plan lists do not.
- Table, phone card and plan form decide in the browser from the loaded crops,
  so the note follows an open edit without a request:
  `missingGrowthDurationType()` in `planting-plans/plantingPlanActualDates.ts`
  with `cropGrowthDurationGap()` in `planGrowingMethod.ts`.
- `tests/fixtures/growth_duration_types.json` pins both sides to the same cases.
- The table marks the harvest start with the dotted hint underline and explains
  it in the tooltip, or below the date editor; form, phone card and details show
  the text. The calendar, Graphic, filters and exports do not.

A later seasonal duration (#2776) attaches to the method, or to the crop when
no method is chosen.

### Windows

Per kind, a plan with a method uses the method's windows when the method has
any of that kind, in every growing environment; otherwise the crop's
effective windows of that kind (`method_timing_windows()` in
`farm/services/timing_windows.py`, frontend twin `methodTimingWindows()` in
`frontend/src/crops/timingWindows.ts`, both pinned by the `method` cases of
`tests/fixtures/timing_windows.json`). Applicability for the plan's growing
environment is resolved afterwards, as for crop windows. A method's general
window therefore replaces the crop's tunnel window of the same kind: a method
describes a different season, not a different place.

Perennial plantings ignore a method's harvest windows; they keep the annual
harvest window of the crop.

The crop's `sowing_months` and `sowing_months_by_environment` also cover the
windows of every offered method, so the sowing-month filter finds a crop by
any of its methods.

## Cultivation type of a plan

The last change wins:

- choosing a method sets the plan's cultivation type to the method's; a
  transplanting method also allows bought-in young plants
  (`purchased_transplant`);
- a method and an explicit cultivation type that does not match it in the same
  request is an error (`growing_method_cultivation_type_mismatch`);
- changing only the crop or the cultivation type to one the method does not
  offer clears the method.

A method of another crop is refused (`growing_method_not_offered`); a method of
another project reads as nonexistent.

## Changing methods

`CropSerializer.growing_methods` replaces the crop's whole list. An item with
the `id` of one of the crop's methods updates that method in place, so plans
keep it; other items become new methods. At most 20 methods per crop and 50
windows per method.

A write is refused with `400` and one code under `growing_methods`:

| Code | Rule |
| --- | --- |
| `growing_methods_on_variety` | A linked Sorte has no methods of its own (it offers its Kultur's); linking a crop that has methods is refused too. |
| `growing_method_id_duplicate` | An `id` appears only once in one write. |
| `growing_method_unknown` | An `id` must be one of this crop's methods. |
| `growing_method_name_duplicate` | Names are unique per crop, trimmed, with inner spaces collapsed and ignoring case (`growing_method_name_key`), as the method dialog compares them. |
| `growing_method_cultivation_type_not_offered` | A method's cultivation type is one of the crop's, also when a write changes only the crop's cultivation types. |

Errors of a single method's fields (name, durations, spacing, its windows)
come under `growing_methods` as an object keyed by the item's index, as DRF
reports list items (`{"growing_methods": {"1": {"name": [...]}}}`). The method
dialog maps every code to a localized message, at the field where there is one.

- Removing a method clears it on its plans; their calculated harvest dates are
  recalculated from the crop values. Explicit harvest dates stay. Each such
  plan gets a revision naming the cleared method, even when its dates stay.
- Changing a method's growth or harvest duration recalculates the calculated
  harvest dates of its plans.
- Changing a plan's method or cultivation type recalculates its calculated dates
  and keeps explicit ones, like a crop change.

## History, restore and exports

- A crop's revision snapshot holds its methods under `growing_methods`, each
  with its windows (`method_snapshot()`). Crop restore, batch undo and project
  restore write them back; a restored method keeps its id, so project restore
  can also restore the plans' references. A crop restore or undo that brings a
  method back relinks the plans whose latest revision is the one that cleared
  that method (`relink_cleared_growing_methods`); a plan changed since then
  keeps what it has now. A snapshot from before methods
  existed has no such key and leaves the current methods alone.
- The plan snapshot holds `growing_method_id`.
- The project spreadsheet export has a `growing_method` table, a `method_id`
  column in `timing_window` and a `growing_method_id` column in
  `planting_plan`. The account data export has `crop_growing_methods`.
- A season copy or split keeps the plan's method; an individual-plant append
  joins only a plan with the same method.

The crop spreadsheet and JSON exchange carry a crop's own methods (part 2):

- A JSON export lists them under `growing_methods` without ids; a linked Sorte
  carries none. A spreadsheet export adds a **Growing methods** table (one row
  per method, window cells as readable text like the cultures table) only when
  an exported crop has methods.
- An import matches each item to the crop's methods by name (compared like
  the uniqueness rule) and updates it in place, so plans keep it; a value it
  carries replaces the stored one and a missing or empty value keeps it.
  Unmatched items are added; one without a cultivation type gets the crop's
  default, as in the method dialog. Two items of one row with the same name refuse
  the row with `growing_method_name_duplicate` instead of merging.
  Methods the file does not name stay, and the import never reorders or
  removes them; ids in a file are ignored. A row without `growing_methods`
  keeps the crop's methods.
- Window cells are parsed per kind on the server; a rejected cell is a preview
  issue at the method's column (`growing_methods.<n>.<kind>_windows`).
- A reimported unchanged export changes nothing; a changed list is one
  `growing_methods` entry in the preview diff, naming the methods before and
  after.

## Crop library

Methods are project data, like timing windows: never published, imported,
synced or diffed with the crop library. See
[crop-library-architecture.md](./crop-library-architecture.md#project-only-crop-data).
