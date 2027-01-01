# Timing Windows (Saisonale Zeiträume)

A crop can carry general **windows** from seed packets and growing guides.
They describe propagation, direct sowing, transplanting and, for crops
planned as single-cycle crops, harvest. A window is general or limited to one growing environment
(open field, polytunnel, greenhouse; #2361). The crop list filters by sowing
month and environment, and the planting plan points out sowing and
transplanting dates outside the windows that apply to its parcel.
Frost-relative windows are tracked in #872 and #1707.

## Kinds and terms

In the project crop form, the harvest windows come last among the windows. When
the form splits its timing into single-cycle and perennial tabs
(`shouldShowPlanningTypeTabs`, `crops/planningTypeTabs.ts`), they sit in the
single-cycle tab instead, headed "Saisonale Erntefenster", because perennial
plantings do not use them (#3096).

The section is **Saisonale Zeiträume** / **Seasonal time windows** in the
editor, the read-only crop and variety details, the import help, the history
and the project export (#2133). Inside it the categories, the detail summary
and the year-bar lanes use the short activity names in chronological order
(`crops:timingWindows.categoryHeadings`): Anzucht, Direktsaat, Pflanzung,
Ernte. Wherever a label stands on its own (crop spreadsheet headers, history
and import-preview labels, the editor's accessible group and action names,
planting-plan hints) it is the full window name (`crops:timingWindows.kinds`):

| Kind (code) | DE | EN | FR | ES | IT | PT | NL | SV |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `pre_cultivation` | Anzuchtfenster | Propagation window | Période de semis en pépinière | Periodo de siembra en semillero | Periodo di semina in vivaio | Período de sementeira em viveiro | Opkweekperiode | Period för förkultivering |
| `direct_sowing` | Direktsaatfenster | Direct sowing window | Période de semis direct | Periodo de siembra directa | Periodo di semina diretta | Período de sementeira direta | Periode voor directe zaai | Period för direktsådd |
| `planting` | Pflanzfenster | Transplanting window | Période de plantation | Periodo de trasplante | Periodo di trapianto | Período de transplantação | Periode voor uitplanten | Period för utplantering |
| `harvest` | Erntefenster | Harvest window | Période de récolte | Periodo de cosecha | Periodo di raccolta | Período de colheita | Oogstperiode | Skördeperiod |

Each language keeps one concept word for all four (German *-fenster*, English
*window*, the others their word for period); the German compound pattern is
not copied into other languages. A window is a general calendar range; the
durations **Anzuchtdauer**, **Wachstumsdauer** and **Erntedauer (Tage)** are
numbers of days for one planting. The harvest duration is how many days one
planting stays harvestable, not the harvest window. See the
[glossary](i18n-glossary.md#seasonal-time-windows-and-durations).

A harvest window describes a general period for the crop. Concrete harvest
dates come from the individual planting plan, using explicit dates or its
planting date and the effective durations. For perennial plantings, the
separate annual month/day window and first-bearing delay govern the seasonal
harvest. What counts is the planning type (#2395), never the botanical life
cycle: a crop whose default planning type is perennial hides its general
harvest windows, and a plan's timing hints use the plan's own stored
`planning_type`. Previously saved general harvest windows stay stored when
the default becomes perennial and appear again when it returns to
single-cycle.

"Anzucht", not "Vorkultur": the glossary uses *Vorkultur* for the previous
crop on a bed. Column names from seed catalogues ("Vorkultur", "Voranzucht",
"Auspflanzung", "start indoors", "sow outdoors", "plant out", and French and
Spanish equivalents) are spreadsheet column aliases; `spreadsheetColumns.test.ts`
checks that no alias or localized header of any language belongs to two
columns. A kind holds any number of windows (e.g. a spring and a late-summer
sowing).

The prior canonical headers stay import aliases: "Anzuchtzeitraum",
"Direktsaatzeitraum", "Pflanzzeitraum", "Wachstumszeit (Tage)" and
"Erntezeit (Tage)" (German before #2133) and "Fenêtre de récolte" and
"Finestra di raccolta" (French and Italian before #2133). The former
spreadsheet header "Aussaat Freiland" is deliberately no longer recognized
(#1017); users must change it to "Direktsaatfenster". The backend kinds, the
`<kind>_windows` column keys and the API/JSON keys are unchanged.

## Units

A window has exactly **one** unit, stored with it:

- **`decade`** (Monatsdrittel): start and end month (1–12), each with a third
  of the month: `early` = day 1–10 (Anfang), `mid` = 11–20 (Mitte), `late` =
  21 to the last day (Ende).
- **`iso_week`** (Kalenderwoche): start and end ISO week, 1–52. Week 53 is
  neither offered nor accepted; a window across the year end covers it anyway.

There are no day dates, neither in the form nor in the import. A window is
stored in its unit, never as a converted date (`CropTimingWindow`, with
`CheckConstraint`s per unit: exactly the unit's own fields are set and in
range, the other unit's are empty; the API serializer applies the same rules
with readable errors).

## Resolution

Only a check resolves a window to real dates, always for a concrete year
(`farm/services/timing_windows.py`, the single backend implementation):

- Month ends and leap years come from the real calendar (Ende Februar 2024 is
  21–29 February).
- ISO weeks run from the Monday of the start week to the Sunday of the end
  week (`date.fromisocalendar`). A date is also checked against a week window
  resolved in its ISO year, which differs from the calendar year around New
  Year (31 December 2025 lies in week 1 of 2026).
- A start after the end wraps the year end. For a date in year `Y` both
  candidates count: start in `Y-1` to end in `Y`, and start in `Y` to end in
  `Y+1`. That is how "KW 50 bis 2" contains 31 December 2026, which lies in
  ISO week 53. Start equal to end is allowed (one third or one week).
- **Month overlap** (the sowing-month filter): a window resolved in `Y`
  overlaps a month of `Y` when they share a day. Week windows in the filter
  use the current calendar year; decade windows do not depend on it.

The frontend keeps a small equivalent (`frontend/src/crops/timingWindows.ts`)
for the form's "Über den Jahreswechsel" note, the canonical text and the
detail view's year bar. `tests/fixtures/timing_windows.json` holds shared
cases (text in all eight languages, ranges, containment, months) that both
`backend/farm/tests/test_timing_windows.py` and
`frontend/src/__tests__/timingWindows.test.ts` run, so the two cannot drift.

## Growing environments

A window optionally applies to one **growing environment** (`environment`):
`open_field`, `polytunnel` or `greenhouse`, the values of a parcel's
cultivation environment (#1075, `CULTIVATION_ENVIRONMENT_CHOICES`), labelled
like the parcel field (`hierarchy:siteConditions.values.cultivation_environment`).
`null` means **general** (Allgemein); every window from before #2361 is
general, with its dates, unit and meaning unchanged. Each kind can hold any
number of general windows and any number per environment, in either unit.
For Anzucht the environment is the plan's final growing environment, not the
nursery where the young plants are raised.

Which windows apply in an environment (`applicable_windows` in
`farm/services/timing_windows.py`, twin `applicableTimingWindows` in
`timingWindows.ts`, both pinned by the `applicable` cases of
`tests/fixtures/timing_windows.json`):

- per kind, the windows of that environment when the crop has any;
- otherwise that kind's general windows;
- an unknown environment (no parcel environment, a site plan) uses only the
  general windows.

So a crop with only tunnel windows of a kind has none of that kind in the
open field, and gives no hint there. The planting-plan check, the germination
cold-period check and the crop list's sowing-month filter all use this one
resolver.

A plan's environment is its parcel's `cultivation_environment`: the bed's
parcel for a bed plan, the parcel itself for a direct parcel plan
(`plan_environment` in `farm/services/timing_window_check.py`). A plan has
exactly one bed, parcel or site, so there is no plan spanning areas in
different environments. Changing the bed or the parcel's environment changes
the hints on the next read; the plan's dates are never changed.

## Recommended period at the date

While a planned sowing or planting date is edited, the field shows the windows
that date is recommended to lie in, for example "Recommended: early March to
mid May" (#3209): in the planting-plan table as a passive note below the
focused date input, in the plan form as a helper line under the field. Both are
the input's accessible description. It is a recommendation only, nothing is
filled in or blocked, and without a window nothing is shown.

`planting-plans/recommendedPeriod.ts` picks the windows with the helpers above
(the method's windows per kind, otherwise the effective crop windows, then
[environment applicability](#growing-environments) of the bed's or parcel's
parcel) from the values as entered, so an unsaved crop, cultivation type,
growing method or bed counts at once. Which date gets which kind follows the
check (`dates_to_check`), pinned by the fixture's `planDates` cases:

| Plan | Sowing date | Planting date |
| --- | --- | --- |
| Direct sowing (one date, #3208) | Direktsaat | Direktsaat |
| Own transplants | Anzucht | Pflanzung |
| Bought-in plants | no sowing date | Pflanzung |

Actual dates, read-only and disabled date fields and harvest dates show none.

## Canonical text

Used for display, the planting hints and the spreadsheet export, in the UI
language (frontend: `crops:timingWindows.text.*` with `common:months`;
backend: the same forms in `timing_windows.py`):

| Window | DE | EN | FR | ES | IT | PT | NL | SV |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| whole month | März | March | mars | marzo | marzo | março | maart | mars |
| whole months | März bis Mai | March to May | mars à mai | marzo a mayo | marzo a maggio | de março a maio | maart tot mei | mars till maj |
| one third | Mitte März | mid March | mi-mars | mediados de marzo | metà marzo | meados de março | midden maart | mitten av mars |
| otherwise | Anfang März bis Mitte Mai | early March to mid May | début mars à mi-mai | principios de marzo a mediados de mayo | inizio marzo a metà maggio | de início de março a meados de maio | begin maart tot midden mei | början av mars till mitten av maj |
| one week | KW 10 | week 10 | semaine 10 | semana 10 | settimana 10 | semana 10 | week 10 | vecka 10 |
| weeks | KW 10 bis 14 | week 10 to 14 | semaines 10 à 14 | semanas 10 a 14 | settimana 10 a 14 | semana 10 a 14 | week 10 tot 14 | vecka 10 till 14 |

A window limited to an environment starts with its label and a colon
(`crops:timingWindows.text.withEnvironment`; French puts a narrow no-break space,
U+202F, before the colon; the importer accepts any space or none): "Folientunnel:
März bis April", "Tunnel : mars à avril",
"Kas: week 10 tot 14". General windows have no prefix. Where the windows of one
environment are shown together (the detail view, the planting hints) the
label stands once: "Folientunnel: Februar bis März; KW 36 bis 38".

Several windows of a kind are joined with "; ". Dutch mid-month text follows the glossary
("midden maart"); the importer also accepts "half maart". Dutch "of" splits
complete alternatives ("maart of oktober"), while English filler phrases
such as "end of August" remain a single window.

## Kultur and Sorte

A Sorte without own windows **of a kind and environment** (or general) uses its
general Kultur's windows of that kind and environment, live and per group (`INHERITABLE_TIMING_WINDOW_KINDS` and
`resolve_effective_timing_windows()` in `farm/services/crop_inheritance.py`;
frontend `VARIETY_INHERITABLE_TIMING_WINDOW_KINDS` in `varietyValueSource.ts`).
They are rows, not a scalar field, so they are kept outside
`CROP_INHERITABLE_FIELDS` but follow the same principle: the edit form shows
the inherited windows, highlights a kind the Sorte overrides, and strips a
group that still equals the inherited windows on save, so the Sorte keeps
inheriting it. A Sorte's own tunnel windows therefore leave the inherited
general and greenhouse windows of the same kind in place. Applicability is
resolved after inheritance, on the effective windows.

## API

`CropSerializer` (also used by the agent API's crop endpoints):

- `timing_windows`: the crop's own windows. A write replaces the whole list.
  Each item: `kind`, `unit`, `start_month`, `start_decade`, `end_month`,
  `end_decade`, `start_week`, `end_week` (the other unit's fields `null`) and
  `environment` (`open_field`, `polytunnel`, `greenhouse` or `null` for
  general; omitted on write means general). The list is returned by kind,
  then general before each environment, keeping the order within.
- `effective_timing_windows` (read-only): the windows the crop plans with,
  each with `inherited`.
- `sowing_months` (read-only): months of the current year an effective
  Anzucht or Direktsaat window overlaps, in any environment; the crop list's
  filter reads it.
- `sowing_months_by_environment` (read-only): per environment, the months its
  applicable Anzucht and Direktsaat windows cover (see
  [Growing environments](#growing-environments)).

The crop list loads every window of the project in one query
(`load_timing_window_index`), pinned in the list query-count tests.
`months_covered` resolves each window once per year (and keeps the months of a
window it has seen), instead of once per month: the list asks it for every crop
and growing method, once for `sowing_months` and once per environment, and the
per-month resolution was the largest cost of a full crop list (#3012).
`MonthsCoveredTest` pins it to the per-month `window_overlaps_month` check for
every decade and week window.

## Growing methods

A crop's growing methods (#2912) have windows of their own: `CropTimingWindow`
rows with `method` set, never part of the crop's `timing_windows`. Per kind, a
plan with a method uses the method's windows when it has any of that kind,
otherwise the crop's effective ones (`method_timing_windows`, frontend
`methodTimingWindows`, pinned by the fixture's `method` cases); environment
applicability follows. `sowing_months` and `sowing_months_by_environment` also
cover the windows of the offered methods, each only of the kinds its
cultivation type uses (`METHOD_WINDOW_KINDS`). The plan form and the
planting-plan table send the chosen method to the live check as
`growing_method_id`, so the hint checks only that method's windows.
Details: [growing-methods.md](./growing-methods.md#planting-plans).

## History and undo

The crop's own windows are part of its revision snapshot (`timing_windows`,
written by `Crop.save()`), so they show up in the change history and are
restored by "Wiederherstellen", project restores and batch undo like any
other crop field. A snapshot from before windows existed has no such key and
leaves the current windows alone. A general window's snapshot has no
`environment` key (`TimingWindow.snapshot_dict`), so revisions written before
#2361 do not read as changed; an environment window carries it. The project
export's `timing_window` table has an `environment` column and a `method_id`
column for a growing method's windows.

## Crop library

Windows stay in the project. They are left out of publishing, the library
import, the sync, the update diff and the sync dialogs. Reason: sowing times
depend on the local climate (altitude, last frost, greenhouse), not on the
country, so months copied from someone else's farm would mislead. See
[crop-library-architecture.md](./crop-library-architecture.md#project-only-crop-data).

## Crop form and detail view

- The project crop and variety forms show **Seasonal time windows** immediately
  after the durations, under the same title as the detail view. Propagation,
  Direct sowing, Transplanting and Harvest stay in a single vertical list at
  every width. Perennials show the first three categories and keep their
  separate annual harvest controls, with start and end grouped under the heading
  **Jährliches Erntefenster** (`annualHarvest.window`).
- Add a window directly in its category. Each configured window has its own
  localized range summary, edit action and remove action. Opening a summary
  or adding another window leaves other open rows and draft values in place.
  The editor uses the same native From/To selectors for month thirds or ISO
  weeks 1–52. Switching the unit clears only that row. A new row uses the
  last added row's unit (initially Month). Cross-year ranges are valid.
- **Done** collapses a complete row. Missing endpoints keep the editor open
  and block saving. All changes, including deletions, follow the crop or
  variety form's existing Save and Cancel actions.
- Each open row has a **Cultivation environment** selector under its unit
  switch, defaulting to **General**; switching the unit keeps it. The
  collapsed summary names the environment ("Folientunnel: März bis April").
- The detail view hides the section when the crop has no effective window and,
  for perennials, no effective annual harvest window
  ([crop-detail.md](crop-detail.md)).
- Under each kind the detail view lists one line per environment, general
  first ("April bis Mai", then "Folientunnel: Februar bis März"). For a Sorte
  the variety highlight marks only the lines with own windows. The year bar
  keeps one lane per kind with every window of that kind.
- The detail view lists the effective windows per kind under the short
  activity names and draws a year bar (January to December) with one lane per
  kind, labelled with the same short names; week windows are
  drawn in the current year. Each kind has its own activity colour from the
  theme's `cropActivity` tokens (`timingWindowStyles.ts`), never a generic
  primary/success/warning/info state colour: Anzucht blue, Direktsaat violet,
  Pflanzung orange, Ernte green. Every window and both pieces of a window
  across the year end keep the colour of their kind. The lanes are labelled,
  so there is no separate legend and the colour is never the only cue (see
  [design-system.md](design-system.md#crop-activity-colours) for contrast and
  colour-vision checks). Lane labels wrap rather than truncating, which keeps
  "Ernte (berechnet)" and longer translations whole. The phone label column is
  intentionally widened from 96px to 128px; the desktop column and
  proportional tracks are unchanged.
- A saved **Erntefenster** is the crop's harvest reference lane ("Ernte"),
  drawn solid. For perennials (by effective planning type), an effective annual
  harvest window (own or inherited on a variety) is likewise drawn as a solid
  "Ernte" lane in the harvest green—as two pieces when it crosses the year
  end—both on the crop detail and on its growing methods' year bars; it
  appears even when it is the crop's only seasonal information, and its dates
  are not repeated as text under **Saisonale Zeiträume**.
  The **"Ernte (berechnet)"** lane, hatched with a dashed border in the same
  harvest green and labelled in italics, is the fallback
  (`computedHarvestYearSegments` in `timingWindows.ts`),
  from the effective windows and durations (Sorte before Kultur): per
  Direktsaat or Pflanzung window, start + growth duration to end + growth
  duration + harvest duration, each with the
  [growth duration of its type](growing-methods.md#growth-duration-per-cultivation-type-3500); Anzucht windows count, plus the propagation
  duration, only when the crop has no Pflanzung windows. Windows are resolved
  in the previous and the current year, so a harvest reaching into January
  from last autumn's sowing shows too. Without a growth duration there is no
  lane; without a harvest duration it shows only the harvest start. When a
  perennial has an effective annual harvest window, no **"Ernte (berechnet)"**
  lane is shown; without one, the fallback stays unchanged.

### Local editor acceptance

From `backend/`, preview the fixture against the exact local database, then
repeat with `--apply` after verifying the printed target.

```bash
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_timing_windows_acceptance --username LOCAL_ACCOUNT --database-name EXACT_LOCAL_DATABASE
```

In **Timing window editor acceptance**, open **Timing windows empty**,
**Timing windows partial** and **Timing windows full** for editing. Check the four compact categories at desktop and phone widths. On the partial
crop, open the second propagation summary, edit it, remove the first and add
a row to another category. The edited value remains in the
same row. Switch that row between Month and Week to verify it clears only
its own values. Repeating the seed preserves edits.

The private annual harvest fixture provides a reference crop and an inheriting
variety, a duration-only annual crop, a perennial crop, and a planting plan
without exact harvest dates. Preview it with an existing local published
species, confirm the printed database, then repeat with `--apply`.

```bash
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_annual_harvest_window_acceptance --username LOCAL_ACCOUNT \
  --species-id LOCAL_PUBLISHED_SPECIES_ID --database-name EXACT_LOCAL_DATABASE
```

## Spreadsheet import and export

One localized column per kind, headed with the full window name
("Anzuchtfenster", "Direktsaatfenster", "Pflanzfenster", "Erntefenster"; the
durations are "Anzuchtdauer (Tage)", "Wachstumsdauer (Tage)" and
"Erntedauer (Tage)"). Separate several windows in one cell with
`;` (also accepted
on import: a line break or the word "or": "oder", "o.", "or", "ou", "oppure", "of", so
"02a o. 11a" is two windows). Only "or" is accepted, not "and", which could
also be read as one range ("Mitte März und April"); a bare Spanish "o" is
left out as too easy to misread. The
export writes the canonical text in the UI language; importing it again gives
the same windows (tested in all eight languages and in CSV, XLSX and ODS,
backend and frontend). The import help explains that the harvest duration
counts days of one planting while the usual harvest months belong in the
harvest window column.

The parser (`farm/services/crop_import/timing_windows.py`) accepts the
vocabulary of all eight app languages whatever the UI language, case- and
space-insensitively:

- Separators "–", "—", "-", "bis", "to", "à", "a", "hasta", "jusqu'à".
- Month names and common abbreviations, with or without a dot ("Mär", "Mrz",
  "Jänner", "Jän", "Mar", "Sept", "févr.", "dic").
- Thirds: Anfang/Mitte/Ende, early/mid/late, début/mi/fin,
  principios/mediados/finales.
- Forms: third to third, one third, month to month, one month, month to third
  and the reverse (a month alone means Anfang as a start and Ende as an end).
- Import-only numeric thirds: `04a-04c` (all April), `4a-4c` (same),
  `03b-05a` (mid March to early May), `04b` (one third), `10a-03c`
  (across New Year). Month 1–12, optional leading zero; letters are
  case-insensitive: **a = days 1–10, b = days 11–20, c = day 21 to month end**.
  Hyphen, en/em dash and `bis` separate endpoints, with optional surrounding
  spaces. Other letters, invalid months and incomplete ranges are rejected.
- Formats are detected per window: `04b-04c; KW10-14; Anfang Mai` is valid,
  as are mixed formats in one column or file. No format selector or new unit.
  The preview displays parsed windows in the UI language, including new crops.
  Export always writes the canonical long form in the export language;
  shorthand is for import only. All eight languages import back identically.
- Weeks: `KW10-14`, `W10-14`, `KW10–14`, `W10–14`, "KW 10", "KW10", "KW 10 bis 14", "KW 10 bis KW 14", "CW 10",
  "week 10 to 14", "semaine(s) 10 à 14", "semana(s) 10 a 14".

Nothing is guessed. A cell that does not fit is rejected as a whole and
reported once per cell (row, column, value) in the import preview; only that
cell is dropped, the rest of the row is imported. A cell replaces the windows
of its kind, in every environment; kinds without a cell keep their windows.

A window limited to an environment starts with its label and a colon, in any
of the eight languages and with common aliases ("Folientunnel: März bis
April; Mai", "Tunnel: 02a-03c", "Gewächshaus: KW 10-14"). The prefix belongs
to that window only; "Allgemein:", "General:" etc. mark a general window
explicitly. An unknown label before the colon rejects the cell. The export
writes the prefix for every environment window.

Codes and German texts:

| Code | Example | Message |
| --- | --- | --- |
| `timing_window_not_recognized` | "Frühjahr" | „…“ ist keine Zeitangabe. … |
| `timing_window_open_end` | "ab März", "bis April" | „…“: Bitte Anfang und Ende angeben … |
| `timing_window_ambiguous_slash` | "März/April" | „…“ ist mehrdeutig. … |
| `timing_window_day_dates` | "15.03. bis 30.04." | Tagesdaten werden nicht unterstützt. … |
| `timing_window_mixed_units` | "Anfang März bis KW 16" | Monate und Kalenderwochen bitte nicht … mischen. |
| `timing_window_invalid_week` | "KW 53" | Kalenderwochen von 1 bis 52 angeben. |
| `timing_window_unknown_environment` | "Balkon: März" | Vor dem Doppelpunkt steht keine Anbauumgebung. … |

"Erntezeitraum" remains an alias of the harvest duration in days
(`harvest_duration_days`), like the prior header "Erntezeit (Tage)". Numeric
cells, including numeric strings, continue to set days. The reader sends text
separately as `harvest_duration_days_text`.
A supported period such as "Juli bis September" becomes a harvest reference.
A valid value in the dedicated Erntefenster column takes precedence. The
historical handling of other text in the duration column is unchanged.

The JSON export carries the structured `timing_windows` list instead.

## Planning hints

Never blocking (`farm/services/timing_window_check.py`). The windows are the
crop's effective windows, per kind replaced by the plan's growing method's
(see [Growing methods](#growing-methods)), that apply in the plan's growing
environment (see [Growing environments](#growing-environments)). A date is checked only when
such windows of the matching kind exist:

- direct sowing: the planting date (= sowing date) against Direktsaat;
- transplanting from own propagation: the planting date against Pflanzung and
  the sowing date against Anzucht, one hint per wrong date (#3209; before, the
  sowing date was checked only without Pflanzung windows).
  Use the planned nursery sowing date when present,
  then the planned propagation start, then the planting date minus the
  effective propagation duration (Sorte before Kultur). Germination uses
  the same date for expected emergence and cold-period hints;
- bought-in plants: the planting date against Pflanzung.

Planning hints use the sowing and transplanting windows. Anzucht windows
also count for the filter, the crop details and import.

Each date is resolved in its own year. The findings are
`PlantingPlanSerializer.timing_window_findings`, each with the `environment`
of the windows used (`null` for general); the warning names it ("… außerhalb der
Direktsaatfenster (Folientunnel: Februar bis März)"). The dialog asks
`GET planting-plans/timing-window-check/` live, with the chosen `bed_id` or
`parcel_id` so the warnings follow the target; an id outside the project falls
back to the general windows. Outside-window findings use the theme's advisory
warning/orange treatment with an icon so colour is not the only signal: a
warning-underlined date with a warning icon and tooltip in the table, a compact
warning icon on collapsed mobile cards, and a warning alert (`severity="warning"`)
in the plan dialog and expanded mobile cards. Saving remains allowed without
extra confirmation, and unrelated neutral date hints, harvest-overlap info
hints and germination-only hints keep their info styling. The planting-plan
filter "Zeiträume" → "Außerhalb der Zeiträume" shows only plans with such a
finding.

## Crop list filter

**Aussaat möglich im Monat** keeps every crop whose effective Anzucht or
Direktsaat windows overlap the month, in any environment (`sowing_months`).
Once a month is chosen, a **Cultivation environment** selector narrows it:
**All environments** (the default) or one environment, which uses
`sowing_months_by_environment`, the windows that apply there with the same
fallback as the planting hints. The choice is kept with the other filters in
the session (`sowingEnvironment`; older sessions without it read as all).

## Planned harvest dates

Open the non-perennial planting plan's details and choose **Edit harvest dates**.
Enter a start and end for this plan. A blank date uses the existing duration
calculation if the inputs are available: when the harvest start is fixed and
the end is not, the end follows the fixed harvest start plus the effective
harvest duration (growing method, else crop) rather than the planting date;
clearing the fixed start recalculates both from the planting date. When no exact date is available,
the existing missing-duration hint remains visible. A start entered in the
table or the plan form is different: it moves the planting date and never fixes
the harvest date ([planning from the harvest start](datagrid-architecture.md#planning-from-the-harvest-start-3212)).
Tasks and yield forecasts
use concrete plan dates. Neither consumes the crop's general harvest windows.
Recorded harvest dates stay independent of these planned values.

The plan API accepts `planned_harvest_start_date` and `planned_harvest_end_date`
on create and update. Send `null` to return a field to calculation or omit it
to keep its value. Reads continue to return `harvest_date` and
`harvest_end_date`, along with the two explicit-date flags.

### Excel date cells

The XLSX reader does not interpret number formats or date styles. An Excel
serial date arrives as a number and is sent as its numeric text in a window
column; it is rejected by the window parser, never converted to a month or
third. An ISO date stored with XLSX type `d` remains text and is rejected as a
day date. Enter window values as text. This behavior is unchanged.
