# Crop spreadsheet and JSON import

The crops page parses CSV, XLSX, ODS, ZIP archives of CSV files and JSON
locally. It sends sequential
preview and apply batches through `cropImportBatches.ts`, bounded by **200
rows and 1 MiB of serialized UTF-8 request body**, including the envelope,
options and companion name context. A single oversized row or context is
rejected before that phase sends requests. Server body-limit rejections have
a localized explanation. Global server upload limits remain unchanged.

The page captures its project ID when preparing the file and sends
`expected_project_id` in every preview/apply request. The server returns
`409 crop_import_project_changed` before processing when the active project
differs. A switch in another browser tab therefore stops later batches instead
of writing into the new project. Legacy requests may omit this additive guard.

The server takes at most 500 rows per preview or apply request
(`400 crop_import_too_many_rows`) and one import request per project at a
time: a concurrent one gets `409 crop_import_in_progress` with a retry hint,
which the page shows as "another import is running" and leaves the unsent rows
unsaved. The browser's 200-row batches stay below the cap, and its phases are
sequential requests, so one import never blocks itself (#2378).

This is the crops page's stateless import, distinct from the external agent
API's draft-based preview/apply protocol, which accepts the same supplier
offers, windows and seed requirements.

## Editable ODS and XLSX template (#2210)

Each download uses the same localized columns and values as the portable
export. It contains **Crops**, **Supplier data**, **Package sizes**,
**Pests and diseases** and **Editing help**. The hidden file info sheet maps
headings to fields. Users fill the visible names and values. The generated
reference keys and navigation links belong to exports.

Replace or delete sample rows on each data sheet before importing. A supplier
row names its crop and variety. A package row uses the same crop, variety and
supplier. For example, enter *Example Seeds* for *Carrot*, *Nantes 2* in
**Supplier data**, then use those names in **Package sizes** for *100 seeds*
at *EUR 4.50*. The preview checks conflicting or missing references and
requires confirmation before changing existing crops.

The supplier, package and plant health sheets in a template can be empty or
removed. A blank seed demand supplier cell in a template keeps the current
selection. A populated selection needs matching supplier data. A blank
selection in a portable export still clears it. Template plant health names
are private entries. Their source cell can express inheritance or an explicit
empty selection, as in exports. Single-sheet crop files remain supported.

A whole-project export (project settings) is not a crop file: the import refuses
it with a message naming the separate exports.

## Multi-value cells

Inside a CSV, XLSX or ODS culture cell, `;` is the one separator between
several values (`LIST_CELL_SEPARATOR` in `crops/spreadsheetColumns.ts`). Export
and template write `; ` in every list-valued column:

- cultivation types: `Direktsaat; Pflanzung`;
- suitable light conditions: `Sonnig; Halbschattig` (historical one-value rows and column headers still import);
- tags: `Kräuter; Blumen`;
- several timing windows of one kind: `Mitte März bis Mitte April; KW 20 bis 24`;
- good/bad neighbours: `Tomate | Schutz vor Schädlingen; Gurke | Quelle 2025; Basilikum`
  (grammar and quoting in [crop-companions.md](crop-companions.md));
- pest and disease entries: `Blattläuse; "Rost; Blätter"` (see
  [below](#pest-and-disease-entries-2065)).

This is a separator *within* a cell. It does not change the CSV column
delimiter, decimal commas or JSON, and the help's comma-joined lists of
allowed enum labels are not list syntax. Older files stay importable: list
columns also split at `,` and line breaks, and neighbour cells keep reading
line-separated entries, comma-separated names without a note and the legacy
dash form. The help describes only the canonical `;`.

The planning type column (`planning_type` in JSON: `single_cycle` or
`perennial`, also the localized labels such as *Satzkultur* and
*Dauerkultur*) sets the crop's default for new plans
([planning type](data-model.md#planning-type-2395)); the life cycle column is
botanical information only. A file without the planning type column but with a
life cycle derives it as before (deprecated: `perennial` -> `perennial`,
`annual`/`biennial` -> `single_cycle`).

For perennials, the annual harvest window is one text cell in the form
`MM-DD/MM-DD`, for example `09-01/10-15` or `12-15/01-20`. The first harvest
delay is a separate column in whole years. Empty spreadsheet cells preserve
existing values on update. JSON can send an empty string as
`annual_harvest_window` and `null` as `first_harvest_delay_years` to clear
them. See [perennial harvest planning](crop-detail.md#perennial-harvest-planning)
for inheritance, cross-year windows and leap days.

The display color column (`display_color` in JSON) accepts a `#RRGGBB` color
for a general crop or an explicit variety override. A blank or absent cell
preserves the stored color on an existing crop. A new general crop gets an
automatic base color and a new variety inherits. Enter `inherit` on a variety
to remove a saved override. The preview identifies that reset, and exports
use `inherit` so a reimport preserves the inheritance setting. An explicit
general row is applied before its varieties, regardless of its position in
the file.

## Supplier data (#2000, #2135)

The supplier's own homepage can contain up to 2,048 characters once trimmed
and given a scheme. Blank homepages are valid. This limit applies to the
supplier homepage column and portable JSON field.


Crop exports carry every crop-specific supplier record ("supplier data",
internally an offer) of a crop or variety and the saved seed-demand
selection, so a file restores them in another project.

- **ODS and XLSX** hold the cultures, **Supplier data** (one row per supplier
  and crop or variety), **Package sizes** (one row per package), the pest and
  disease entries (#2065, one row per entry), an editing help sheet and the
  hidden **File info** sheet (the manifest, below).
- **CSV (.zip)** holds the same tables, without the editing help, as one UTF-8
  CSV file each at the archive root; the manifest is the **File info** file.
  The formula guard of the CSV writer is undone on import.
- **JSON** (`schemaVersion: 2`) nests `supplier_offers` with their `packages`
  in each crop and adds `selected_supplier_name`. It is unchanged by #2135.

## Growing methods (#2912)

A crop's own growing methods travel as a **Growing methods** table (one row
per method: crop, variety, method name, cultivation type, the durations, the
spacings and one readable window cell per kind) and as `growing_methods` in
JSON (without ids). The table exists only when an exported crop has methods;
the spreadsheet `schema_version` stays 3 because older files simply have no
such table. A row needs a method name, and a name appears once per culture.
Import merges by method name and never removes or reorders methods; see
[growing-methods.md](./growing-methods.md#history-restore-and-exports).

### Readable rows and the manifest

Since #2135 (spreadsheet `schema_version = 3`) sheet names, headings and coded
values are plain labels in the export language; no heading shows a bracketed
key. Every related row names its culture by **Crop** and **Variety** (empty for
a general crop), and a package row also names its **Supplier**. Package rows
show size, unit, price and currency. The culture **Supplier** column of these
files is headed **Seed demand supplier**, so it reads as the selection and not
as one of the linked suppliers.

Export-local keys (`C1`… for cultures, `O1`… for supplier data, never
database IDs) stay in columns headed **Crop key** and **Supplier data key**,
collapsed in workbooks. The manifest lists, in sections that start with a
heading row:

- the properties `format = openfarmplanner.crops`, `schema_version`,
  `exported_at` and the sheet name of each table;
- every column with its table, sheet, position, heading and canonical field
  key (`supplier_offers`, `offer_ref`, `size_value`, … stay the internal
  names); duplicate headings are numbered at export, so each maps to one field;
- every coded value with its label, for other tools;
- each key with the crop, variety and supplier it named at export.

The import finds the manifest by its `format` row and its sections by their
heading rows in any supported language; it reads headings through the
manifest first and through the localized labels of all languages otherwise,
and recognizes coded values by their labels in every language. Without the
manifest (deleted sheet, CSV files without it) a file with several tables and
a key column still imports by its labels, matching rows by their visible
values only. A newer `schema_version` blocks the file.

### Matching rows

The import links rows by what they show, using the backend's identity
normalization (`normalize_text`, `normalize_supplier_name`): case and
surrounding or repeated whitespace do not count, accents and punctuation do,
and a supplier's trailing legal form ("GmbH", "KG", …) does not count either.
`crops/exchangeIdentity.ts` mirrors it, pinned by
`tests/fixtures/crop_exchange_identity.json`. With that:

- crop and variety must match exactly one culture row; a crop without variety
  matches the general crop only, and identical variety names of different
  crops stay apart;
- a package row joins the supplier data of its crop, variety and supplier;
  one crop or variety may have several suppliers.

A hidden key only keeps a row with its record while the row still shows what
the manifest says the key named at export. So a crop renamed on the cultures
sheet, or a supplier renamed on the supplier data sheet, keeps its untouched
related rows, which follow the record; a row whose crop, variety or supplier
was edited follows the visible values and never the stale key. Copied rows
carry the key of their original; among rows sharing a key only the one still
matching the export keeps it.

Each of these blocks the whole file before any request, with one localized
message naming the sheet, row and value: a missing crop or supplier, a crop
and variety not in the cultures (`crop_not_found`) or there more than once
(`crop_ambiguous`), a package without matching supplier data
(`supplier_data_not_found`), the same package size twice for one supplier data
(`duplicate_package`), a package currency other than its supplier data's
(`currency_mismatch`; an empty supplier data currency takes the package's),
two rows of one supplier for one crop (`duplicate_supplier`), an unknown
status or unit, a non-numeric value, a formula in a read cell or an
unsupported version. Nothing is guessed.

### Values and merging

A supplier data row carries the supplier name and homepage, product name and
link, supplier link for this crop, source link, seed status, exemption note,
germination rate, currency, notes and its
package sizes with optional prices. `0` is a price and an empty cell is no
price. The former legacy price column ("Price without package size", JSON
`legacy_price`) is no longer exported; a file that still has it imports without
an error or a listed change, and the value is ignored and never stored. The culture **Seed demand supplier** column states the selection: a
name selects that supplier, an empty cell is an explicit "no selection". JSON
sends `null` for that. Older flat sheets and #1986 JSON omit the key and
leave the selection unchanged. The selection has to name a supplier with
supplier data on that crop (`selected_supplier_without_offer`).

Import resolves supplier names in the active project and creates a missing
supplier with the file's homepage; it never edits an existing supplier. On an
existing crop the import merges, after the normal update confirmation:

- new supplier data is added with all its values;
- on existing supplier data, each nonempty value from the file replaces the
  stored one; empty cells and the status `unknown` never clear stored data;
- packages are matched by unit and size: new ones are added, a different
  nonempty price replaces the stored one, packages only in the target stay;
- supplier data only in the target stays.

A currency change on supplier data whose target-only packages have prices is
refused (`supplier_offer_currency_conflict`), because those prices would
silently change currency. Invalid values report `invalid_supplier_offers`.
Reimporting the same file is a no-op: the preview shows the crop as unchanged
and apply skips it without a write (see [Preview groups](#preview-groups-2109)).

The preview lists new supplier data with their package count, changed values,
added and repriced packages and a changed selection. A new or changed exemption
note has an inline hint by the affected supplier data. It is a manual record
whose applicability to the target farm, use and period needs a separate check.
Supplier data, suppliers and the selection are written in the same
transaction and grouped history entry as the crop, so the grouped undo
reverts them together.

### Older files

Exports of #2000–#2092 (`schema_version = 2`, headings such as
`Kultur-Schlüssel [crop_ref]`, a key/value info sheet) still import. They link
rows by key only, as before: the crop, variety, supplier and currency columns
on their related sheets were context, often lookup formulas, and stay
unread; a #2001 selection label (`C1 · Karotte`) counts by its key. Legacy
flat sheets with the **Associated seed suppliers** column and #1986 JSON
`supplier_names` still add name-only associations as before.

Archives are read with bounded extraction (`utils/safeUnzip.ts`): at most 16
entries, root-level `.csv` files only, no duplicate (case-insensitive),
absolute or traversal names, and size limits checked from the declared sizes
before inflating. ODS and XLSX containers use the same reader with wider
limits.

## Pest and disease entries (#2065)

The cultures table shows a crop's individual pest and disease names
(`plant_health`, see [plant-health catalogue](plant-health-catalogue.md#private-crop-selections))
in two readable columns; the explanatory **Pest and disease notes** column
(`pests_diseases`) stays separate prose and is never split.

- **Pest and disease entries**: the effective names, separated by `; `, for
  an inheriting variety the culture's names. A name containing `;`, a quote,
  a backslash, a line break or surrounding spaces is written as a JSON string
  (`"Rost; Blätter"`); a quote inside an otherwise plain name is literal.
  Storage collapses line breaks and repeated spaces inside names. An empty
  cell lists no entries; it never claims resistance.
- **Source of pest and disease entries**: *Own selection*, *Inherited from
  crop* (variety without own selection), *Explicitly no entries* (empty
  override) or *Not specified* (culture without a selection). Workbooks offer
  these labels as a dropdown; any UI language is accepted.
- The related table **Pests and diseases** has one row per shown entry, own or
  inherited: crop and variety (matched like the supplier data, with the
  collapsed crop key), the entry name and, in a collapsed column, its
  catalogue reference (UUID), empty for a private name. Workbooks add
  **Entries (n) →** / **← Crop** links like the supplier data; the culture's
  link column is headed **Go to catalogue references**.

The source decides the state, the names cell decides which entries an own
selection has, and the related table only supplies the catalogue identity of
each listed name, matched by crop and name (ignoring case and spacing):

| Source | Names cell | Import |
|---|---|---|
| Own selection | names | these names; matched names keep their reference, others become private names |
| Own selection | empty | explicit empty override |
| Inherited from crop, Not specified | empty, as exported, or the general crop's names in the same file | `null`: inherit / unspecified |
| Explicitly no entries | empty or as exported | explicit empty override |
| empty | names | own selection |
| empty | empty | no change |

Changed names under any other source than *Own selection* block the file
(`plant_health_edited`), so an edited inherited list is never discarded or
silently frozen: choose *Own selection* to keep the edit. A related row whose
name is no longer listed is reported as a warning and not imported. If one
name has rows with different references (two catalogue entries sharing a
label, or a catalogue entry and a private name) and the cell lists fewer of
them, the file is blocked (`plant_health_ambiguous`); delete the rows that no
longer apply. Entries sharing a name keep their references and follow the
related table's row order. A missing, unknown or ambiguous crop (in files
before #2135: crop key), an invalid UUID, a broken quote, an unknown source
and formulas in these cells block the file like the supplier data. A file without both columns and the table leaves stored
selections unchanged. Typing a catalogue name never creates a reference: a
new reference needs a UUID in the related table, and the backend still
refuses unavailable identities in the preview.

Older flat files keep the deprecated **Pest and disease entries (JSON)**
column (`plant_health`), which is read but no longer written: blank keeps,
`null` restores inheritance/unspecified, `[]` clears, and a JSON array or
selections object sets the entries. JSON exports are unchanged. Flat files
and the import template may use the readable columns, too; their names
become private names.

Manual acceptance with synthetic data: seed the **Private plant-health
acceptance** project (see
[plant-health catalogue](plant-health-catalogue.md#local-private-selection-acceptance-data)),
export it as ODS, XLSX and CSV (.zip) and check names, blank cells and sources.
In LibreOffice change one entry, clear another explicitly (*Explicitly no
entries*), set an own variety to *Inherited from crop*, sort both tables and
save. Import into a new and into the same project: the preview lists only the
intended changes, references and notes stay, and a repeated import shows no
change; undo the grouped import. Finally import a flat CSV with the JSON
column holding `null`, `[]` and an empty cell.

## Workbook navigation (#2001)

ODS and XLSX exports add editing help to the same tables; CSV and JSON stay
the plain data. Everything added is generated by `crops/cropWorkbook.ts` and
is never read back as data:

- The key columns (**Crop key**, **Supplier data key** and the catalogue
  reference) are grouped and collapsed; the manifest sheet **File info** is
  hidden, not protected (#2135).
- Links jump between related rows: **Suppliers (2) →** from a culture to its
  first supplier data row, **← Crop** back, **Package sizes (n) →** from
  supplier data to its first package and **← Supplier data** back (column
  **Go to supplier data**). Zero related rows show "No suppliers" or "No
  package sizes" without a link. They are `HYPERLINK` formulas that look the
  target row up by the hidden key (`COUNTIF`, `MATCH`), so they keep working
  after sorting, and target `#'Sheet'!C5`, which Excel and LibreOffice both
  follow (LibreOffice needs Ctrl+click by default). Rows added by hand have
  no key and get their links at the next export.
- Seed status, exemption status, package unit and the pest and disease
  source are dropdowns of the localized labels. They only warn. Crop,
  variety and supplier are typed like any other text; #2135 removed the
  composite reference dropdowns, their selection labels and input prompts.
- Every sheet has a bold, frozen header row, and an **Editing help** sheet
  explains links, renaming, hidden keys and how to add crops, supplier data
  and package sizes.

Only literal values are imported: row positions, link targets and formula
results are not. A formula in any cell the import reads, or anywhere in the
manifest, blocks the file (`formula_cell`), because its cached result may be
stale or come from another application: every heading of the cultures, supplier data, package
sizes and pest and disease sheets and of an older info sheet, whether or not
its text maps to a column (a heading decides whether and where a column is
read; one that maps to none is named by its text, or its letter when blank),
the values of every read column (keys, crop, variety, supplier and the other
values), every cell of the manifest, its coded-values section included (a
stale cached section heading would shift the sections; a manifest with a
formula is not used), and the key and value columns of an older info sheet.
The export writes every heading as literal text. Not read, and free to hold
anything: the cells below the headings of navigation links and of the context
columns of older files, the editing help sheet and sheets the import does
not recognise.
Generated formulas use only references built by the writer
(`export/workbookFormula.ts`); user text, including text that starts with
`=`, is always written as a literal string cell.

Checked for #2135 with LibreOffice Calc 24.2.7.2 (headless, through its UNO
API) on a German export in both formats: the files open with the sheets
**Kulturen**, **Lieferantendaten**, **Packungsgrößen**, **Schädlinge und
Krankheiten**, **Bearbeitungshilfe** and the hidden **Dateiinfo**; all 17
formulas evaluate without errors; links such as **Lieferanten (2) →**, **Keine
Lieferanten** and **← Lieferantendaten** resolve through the same jump the
click uses, also after sorting three sheets; the collapsed key columns, the
dropdowns and the hidden manifest survive saving. A file edited in Calc
(parsnip renamed on the cultures sheet only, a 250-seed package added to an
existing supplier, new supplier data with a package for a crop without any,
a package repriced, three sheets sorted) and saved as ODS and as XLSX imports
without errors or warnings and with the intended values. Excel was not
available; the XLSX uses Excel's documented syntax but is unverified there.
Not supported: a dropdown for the culture's **Seed demand supplier** (its
choices depend on the row's supplier data), and links for rows added by hand
before the next export.

For manual acceptance, prepare a source project with complete supplier data
and an empty target project in a local development database:

```bash
cd backend
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_portable_crop_suppliers_acceptance --username LOCAL_ACCOUNT \
  --database-name LOCAL_DATABASE --apply
```

Without `--apply` the command only previews. Rerunning it keeps both projects
and any edits.

## Preview and identity

`POST /crops/import/preview/` still accepts the legacy array. The optional
`{items, known_crop_names}` envelope supplies all unique names in the file
when companion fields exist. This keeps legacy companion parsing and unknown
name warnings consistent across batches. Preview never saves crops or suppliers.

Every result includes `normalized_identity` (`name`, nullable `variety`, or
null for a malformed identity), using the backend's normalization and Unicode
case folding. The frontend uses it to detect duplicates across the whole file:
the first occurrence wins, even if it later fails validation. Supplier names
do not distinguish crops. Results use zero-based payload indexes; the UI maps
them back to the original spreadsheet row or JSON array position, including
positions skipped while parsing.

If a later batch temporarily planned a companion relation from a row already
seen in an earlier batch, the browser previews the retained rows in that batch
again. For an existing pair that appeared in an earlier batch, the browser
also sends that pair's earlier preview state, splitting batches when the
additional context would exceed the request size limit. Discarded duplicates
therefore cannot suppress another row's changes or produce a companion warning. Apply never accepts the browser's plan.

## Preview groups (#2109)

An `update_candidate` carries the existing field diff (`compute_crop_diff`)
plus one entry per neighbour the import would add
(`{field: 'good_companions'|'bad_companions', action: 'add', neighbour}`) and
one per note language whose text it would change (`action: 'update'`,
`language`, `current`, `new`), the import's note language first. A JSON note
map can change a language other than the UI language; the dialog then names
that language with its localized name. Reciprocal existing crops, including
varieties whose Kultur stays the same, share the first planned relation and
its kind. If a row both changes its crop species and specifies neighbours,
the preview flags those additional fields for confirmation without comparing
them against the old Kultur. Other existing rows with neighbour inputs also
require confirmation when the file changes a crop species reference, since
the new Kultur can change what a neighbour name resolves to. A conflicting
kind in a later row produces a warning when the pair can be compared. The
preview does not count the same pair twice. An empty diff with no additional
writable fields means the row has no detected changes. The frontend partitions
the preview in `cropImportPreview.ts` and never compares values itself:

- **New crops** to add, with their values.
- **Changed crops** (heading "Überschreiben möglich"), listing only the
  changed values; timing windows appear only when they change. Updates keep
  the existing confirmation checkbox. For JSON/API rows that explicitly
  supply an image, legacy supplier or crop species, each reference is
  compared by ID, including an explicit null. The preview describes the
  image change and displays supplier and species names. Media and supplier
  references must belong to the active project.
- **Unchanged crops**: a count in a collapsed disclosure that lists them on
  demand. They are never called overwrite candidates.
- **Duplicate rows**, as before.
- **Invalid entries**: rows without a valid name and one line per rejected
  row with its reason where the UI knows it.
- **Warnings** (heading "Hinweise"): neighbours kept as text, neighbours
  stored with the other kind (`companions.conflicts`; apply keeps the stored
  kind), dropped cells and timing-window notes. A warning never counts as an
  invalid entry, so the app's own export round-trips without one.

Spreadsheet rows containing only empty cells or whitespace are ignored,
including formatted padding produced by office applications. A populated row
without a crop name still appears in the count of rejected rows. The preview
shows meaningful display-colour changes for existing crops and invalid colour
values that need correcting.

When every row is unchanged and nothing is new, changed, rejected, duplicate or
unreadable, the dialog says that all crops are already current and offers
only Close; warnings stay visible. It never says so while any row was
rejected or skipped, or names a neighbour stored with the other kind: such a
row is unchanged, but the file and the farm disagree.

Apply decides "unchanged" again, against the crop as it is then: the browser
sends every valid row, neighbours included, and the `crops` phase skips a
confirmed match whose diff (fields, timing windows, supplier data and
neighbours, as in the preview) is still empty. It counts as `skipped`
("übersprungen") without a write, revision or `updated_at` change. If any crop
write changed its species, the companion phase checks skipped rows' neighbour
inputs against the updated relations too. A phased import keeps its own plan
of reciprocal pairs across successful crop requests so a repeated relation
does not cause a second crop write or inflate the update count. A crop edited
in another tab after the preview is updated like any other confirmed match.
A row that sets another
writable field the diff does not compare is flagged in the preview for update
confirmation and still passed to the serializer. The legacy unphased request
skips the same rows and still reports their neighbour conflicts.

## Apply phases

`POST /crops/import/apply/` keeps the legacy unphased behavior. The crops page
uses the following `phase` values with the existing update confirmation. It
captures the current UI language when reading a file and uses that language
through preview and apply, even if the UI language changes afterward. CSV,
XLSX and ODS nonempty neighbour notes update only that language; empty or
missing notes preserve existing text. There is no language selector,
replacement checkbox or replacement hint in the import dialog. JSON retains
all explicit note-language maps and their existing merge/explicit-empty
semantics; it is not restricted to the captured UI language.

The browser no longer sends `replace_companion_notes`. The backend retains
this deprecated option for old open tabs and external integrations; remove it
only once those clients no longer send it. New imports use the non-destructive
default for scalar notes.

Phases:

1. `crops`: general crops first, then varieties. Companion fields are read
   only to recognize an unchanged row (see above); linking them is deferred.
   Crop writes return one `results` receipt per item: `created`, `updated`,
   `skipped`, `duplicate` or `error`; successful writes and skipped matches
   include `crop_id`. Writes that change an existing species reference also
   return `species_changed: true`. Existing crops still require `confirm_updates`.
2. `companions`: acknowledged created/updated rows with companion fields,
   plus confirmed skipped rows with companion fields after a species change,
   in original file order, using `{crop_id, good_companions?, bad_companions?}`.
   IDs must belong to the active project. Existing additive merge, reciprocal
   pairs, first-kind-wins conflicts, reasons and localized note rules apply.
   This phase does not update crop fields or increment crop write counts.
3. `finalize`: empty `items`, linking pre-existing free-text neighbours only
   after every submitted companion row. This preserves explicit row precedence.

All phases retain the existing crop-action authentication and permissions.
The current browser sends one `import_operation_id` UUID across every apply
phase/batch. `BatchOperation` binds it to the initiating user and project and
retains the server-owned before/after evidence for one grouped history entry
and selective undo. Legacy requests without this additive field remain
compatible and ungrouped. There is no global taxonomy write. See
[Versioning and History](./versioning-and-history.md#grouped-operations-and-imports)
for checkpoints, preview/revalidation, conflicts and restore semantics.

## Interrupted imports

Only validated, internally consistent row receipts contribute to confirmed
counts. On a failed request, processing stops: earlier confirmations remain;
unstarted and rejected rows are reported as unsaved; a network error, server
error or invalid response leaves that request's write outcomes unknown.
Companion failures distinguish saved crops from incomplete neighbours.
Finalization and list-refresh failures never erase acknowledged crop writes.

The result names source rows and confirmed row ranges. Once apply finishes,
the dialog offers Close. For an unconfirmed outcome, reload the page and check
the crops before importing again. Each new file requires fresh update
confirmation. The crop list refreshes once after a submitted apply in the
same project, including uncertain outcomes. If that read fails, the dialog
keeps the confirmed counts and ranges visible with a localized reload message.
Closing the result and reloading the page reads the current crops without
resubmitting the import.
