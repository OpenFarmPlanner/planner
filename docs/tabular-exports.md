# Tabular exports

The Crops dialog and its import template use the browser writers in
`frontend/src/export/`. The format order is ODS, XLSX, CSV. The Crops dialog
also offers its portable JSON format and saves the last successful choice
under `ofp.crops.exportFormat`. Other dialogs can use `TABULAR_FORMATS` and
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
sheets. Supply a single sheet for each CSV. Workbook names are cleaned and
shortened to the 31-character Excel limit. Case-insensitive collisions receive
numbered suffixes. Use `buildDownloadFilename` with the same translator for
the download.

| Source value | ODS and XLSX | UTF-8 CSV |
| --- | --- | --- |
| String, including a textual ID | Literal string | Text, quoted when needed |
| Finite number | Numeric cell | Decimal text with a dot |
| Boolean | Boolean cell | `true` or `false` |
| Calendar date (JS `Date` at midnight UTC) | Date cell | `YYYY-MM-DD` |
| Null or missing field | Blank cell | Empty field |

Use text for identifiers with leading zeros or numbers that require precision
beyond a spreadsheet's numeric type. CSV readers must import such columns as
text. CSV represents null and an empty string alike. Formula-like text
receives a leading apostrophe in CSV, including in headers. Workbook string
cells keep the literal value. Culture-specific enum and boolean labels come
from the crop adapter in the chosen language.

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
