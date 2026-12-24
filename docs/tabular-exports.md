# Tabular exports

The Crops dialog and its import template use the browser writers in
`frontend/src/export/`. The format order is ODS, XLSX, CSV. The Crops dialog
writes its CSV choice as a ZIP of CSV files, labelled **CSV (.zip)**, because
the export has several tables (see
[crop spreadsheet import](crop-spreadsheet-import.md#supplier-data-2000-2135)).
It also offers its portable JSON format and saves the last successful choice
under `ofp.crops.exportFormat`; the stored value `csv` keeps meaning this
archive. The import template stays a single sheet. Other dialogs can use `TABULAR_FORMATS` and
the format-preference helpers with their own storage key. JSON is the
full-fidelity project backup and restore format.

## Supplying data

Build the schema with the translator for the UI language at export time.
`sheetFromRecords(name, columns, records)` takes an ordered array of
`{ key, header, type }` columns and an iterable of records. Column keys stay
language-neutral. Supply reference IDs and human-readable names in separate
columns, using the same ID representation on both sides. The `id` column type writes strings and
safe integer IDs as text. Other column types are `string`, `number`,
`boolean` and `date`. A type mismatch stops the export. A caller that
already formats rows can supply `{ name, rows }` directly, starting with
the header row. The crop adapter uses its existing localized exchange schema.

`writeTabularFile(sheets, format)` and `downloadTabularFile(sheets, format, filename)`
consume sheets and rows in their supplied order. Workbooks can contain multiple
sheets. Supply a single sheet for each CSV, or pass `'zip'` to
`downloadTabularFile` (`writeCsvArchive`) for one CSV file per sheet. Workbook names are cleaned and
shortened to the 31-character Excel limit. Case-insensitive collisions receive
numbered suffixes. Use `buildDownloadFilename` with the same translator for
the download.

| Source value | ODS and XLSX | UTF-8 CSV |
| --- | --- | --- |
| String, including a textual ID | Literal string | Text, quoted when needed |
| Finite number | Numeric cell | Decimal text with a dot |
| Boolean | Boolean cell | `true` or `false` |
| Calendar date (JS `Date` at midnight UTC) | Date cell, date-only style of the UI locale | `YYYY-MM-DD` |
| Null or missing field | Blank cell | Empty field |

Date cells keep their typed value (`office:date-value`, XLSX `t="d"`) and get a
date-only number style built from the UI's formatting locale
(`getActiveFormattingLocale()`, or `TabularWriteOptions.locale`): 20.05.2023 in
German, 05/20/2023 in English, never a 00:00:00 time. The ODS paragraph holds
the same display text; the ODS reader reads the date value, so imports still
receive `YYYY-MM-DD`. Timestamps stay ISO text.

Use text for identifiers with leading zeros or numbers that require precision
beyond a spreadsheet's numeric type. CSV readers must import such columns as
text. CSV represents null and an empty string alike. Formula-like text
receives a leading apostrophe in CSV, including in headers. Workbook string
cells keep the literal value. Culture-specific enum and boolean labels come
from the crop adapter in the chosen language.

## Workbook formulas and layout

A sheet can carry a `layout` (ignored by CSV): a bold, frozen header row,
`hiddenColumns` written as a collapsed column group, `hidden` for a technical
sheet (never the first; hidden, not protected, and still read back by the
readers), and `validations`, list dropdowns over another sheet's column or
fixed labels with an optional input hint. Dropdowns only warn.
`distinctHeadings` numbers repeated headings of one sheet, so every heading
maps to one column; the crop export records that mapping in its manifest. A cell can also be a `TabularFormula`, built from
the expression tree in `export/workbookFormula.ts` and rendered as Excel A1
syntax (XLSX) or OpenFormula (ODS); the formula carries its export-time value,
which CSV writes instead. Formulas are generated only from that tree, never
from user text, so formula-like strings stay literal cells. XLSX sets
`fullCalcOnLoad`; the readers mark formula cells (`SpreadsheetTable.formulas`)
so an import can refuse cached results. The crop workbook uses this for its
navigation, see [crop spreadsheet import](crop-spreadsheet-import.md#workbook-navigation-2001).

## Project scope and size

Dataset loaders own authorization. Use the existing membership-enforced API
endpoints, capture the project displayed in the UI, pass `expectedProjectId`
on every contributing request (including pagination), and check it again
before download. The HTTP client rejects a changed active project and
bypasses the page cache for these reads. The Crops dialog resolves a selected
ID against that fresh list before exporting it. The crop/companion loaders
retain their existing paged crop read and single project-wide relation read.

The writer consumes each row iterable once while collecting widths. Browser
workbooks and the final download Blob still occupy memory. Serialization
stops on an oversized cell (32,767 UTF-16 code units), worksheet dimensions
over 1,048,576 × 16,384, or a cumulative 32 Mi-code-unit budget for row
content and markup. Failure produces no partial download.

## Whole-project spreadsheets

In **Project settings → Export project data**, select ODS, XLSX or a ZIP of
UTF-8 CSV files. The first spreadsheet defaults to ODS. A successful export
remembers its format under `ofp.project.exportFormat`, independently of the
Crops dialog. The current UI language determines the filename, manifest,
worksheet or CSV names, headings and choice values; there is no separate
export language. The download name includes the project name, localized export subject and export date. Headings carry no field keys. A reference becomes two
columns, `<Target> · ID` and `<Target> · Name` (e.g. "Kultur · ID",
"Kultur · Name"); the text IDs support joins across sheets and languages.

`GET /api/project-tabular-export/` is a session-authenticated, membership-scoped
read of the active project, across all seasons. It reads one database snapshot
and checks every project foreign key against its exported target rows. Each
domain has a column schema even when empty. The manifest (first sheet, or
the manifest CSV in the ZIP) has three tables separated by an empty row:
export properties; one row per written column with its sheet, domain key,
1-based position, localized heading and canonical field key (reference name
columns use `<field>_name`, e.g. `crop_name`); and one row per choice code
with its domain key, field key, code and localized label. Decimal measures are numeric in the workbooks, calendar
dates are date cells and timestamps are ISO text. Collections, localized notes,
properties and saved plan layouts use JSON in cells, retaining their keys and
structure. Choice values are written with the UI's labels
(`projects/projectExportValues.ts`; crop choices reuse the crop spreadsheet's
vocabulary); a code without a label, IDs, foreign keys, taxonomy codes, JSON
cells and user text stay unchanged, and an empty value stays empty. Headings
come from `projects/projectExportLabels.ts`. `tests/fixtures/project_export_schema.json`
pins the backend's columns and choices: a backend test compares it with the
API, and the frontend tests check every heading (distinct per sheet) and
every choice label in all seven languages. A remaining heading collision
gets a numbered suffix. Archived crops, seasons, templates
and tasks retain their deletion timestamps.

The inventory includes project settings, locations, plots, beds, rotation
groups and members, schematic layouts, dated geometry, suppliers and offers,
crops and varieties, timing windows, companion relationships, seed package
sizes, seasons and their settings, planting plans, losses, harvests and their
allocations, task templates, tasks and media/attachment metadata. Media IDs,
captions, types and dimensions identify attachments where available. Files,
private accounts and task assignees, invitations, access tokens, library
records and private moderation data, revision history and operational metadata
are excluded. A variety’s `general_crop_id` identifies its live private defaults,
and the species and family codes reference the global taxonomy. Crop rows distinguish
the current linked source from the permanent origin ID retained after unlinking. Each visible
published source has its own attribution cell with the entry ID, title, variety,
opt-in public author name, source URL and CC BY-SA 4.0 license. Hidden or withdrawn entries
contribute no public metadata. Copied
plans may retain a historical source ID after that plan has been removed.
No separate seed-lot stock ledger exists in the project schema.

The server bounds the snapshot to 100,000 rows and 16 MiB of UTF-8 encoded
row values, in addition to the writers' limits above. Exceeding a limit or
finding a broken tenant-local reference stops the download.

Use **Open version history** for project restoration from the server's JSON
checkpoints. See [versioning and history](versioning-and-history.md). The
personal JSON download in Account settings includes account data and multiple
projects. It has no project-file restore operation. Spreadsheet interchange
does not change either JSON workflow. Every domain listed here must also be in
the [account data export](account-data-export.md).
