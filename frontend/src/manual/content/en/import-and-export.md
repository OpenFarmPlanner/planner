Your data belong to you. You can download them as a spreadsheet at any time and import crops from spreadsheets.

## Export tables

Most pages have an **Export table** button next to the table:

1. Choose **Export table**.
2. Choose the scope: **Current view (filtered)** or **All records in this table**.
3. Choose the format: OpenDocument (.ods), Excel (.xlsx) or CSV.

You can export planting plans, growing areas, locations, crops, harvests, tasks, suppliers and seed and young plant demand, among others. Column headers and dates follow the app language. The file name starts with the project name and ends with the export date.

## Export and import growing areas

On the **Fields & Beds** page you can export locations, fields and beds as **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** or **JSON**, and import them back:

1. Choose **Import growing areas** next to the table (or in the phone workspace menu).
2. If needed, download a template with examples (**ODS**, **Excel**, **CSV** or **JSON**) and edit it in LibreOffice, Excel or a text editor.
3. Choose the file. Locations, fields and beds may appear in any row order; empty site conditions stay inherited instead of becoming overrides. Planting-plan files and project exports are recognized and refused with a hint.
4. The preview shows the target project, effective season, new areas, unchanged skipped entries and any conflicts or errors. Confirm with **Import**.

Unchanged existing areas are skipped; differing existing areas are reported as conflicts and never overwritten. A completed import can be undone as a single entry from **Version history**.

A new project comes with one empty location named after the project. If your file brings its own locations and you have never used that location, the preview shows a checkbox (checked by default): “The empty location “…” will be replaced by the locations from the file.” Uncheck it to keep the location. The replacement is part of the import and is undone together with it.

## Export and import planting plans

On the **Planting Plans** page you can export the current view, the active season or all seasons as **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** or **JSON**, and import them back:

1. Choose **Import planting plans** next to the table (or directly from the empty-state view).
2. If needed, download a template with examples (**ODS**, **Excel**, **CSV** or **JSON**) and edit it in LibreOffice, Excel or a text editor. Column headers are recognized in any supported UI language. Beds and crops must already exist in the project. The example rows use the areas and crops of the growing-area and crop templates; replace them with your own data.
3. Choose the file. Without season information, all rows go to the active season. To import several seasons at once, use a **Season** column or one sheet per season (see below). Missing seasons are created only after your explicit confirmation. Import the **oldest season first**. Growing-area files and project exports are recognized and refused with a hint.
4. Resolve any unknown or ambiguous crops or beds directly in the preview (pick a target or skip those rows); each choice applies to all rows with the same source value. Rows that only lack this choice count as **Assignment open**, not as errors, and are imported only once assigned. Row errors block only their own row.

### What the file needs

- **Per row:** a bed (or **Bed ID**), a crop (or **Crop ID**) and at least one planting date, planned (**Planned sowing/planting date**) or actual (**Actual sowing/planting date**). Location, parcel, variety, cultivation type, growing method, area, bed share, harvest dates and notes are optional. If **Area** and **Bed share** are left empty, the import uses the bed's full area; if the bed has no area configured, the preview shows a notice.
- **Several seasons, option 1:** a **Season** column with the season in every row.
- **Several seasons, option 2:** in an ODS or XLSX workbook, one sheet per season, named after the season, for example `2025` or `2025/26`. The sheet name only counts when the file has no season column; sheets with any other name go to the active season.
- **Season format:** the year (`2025`), the label of an existing season or, for seasons spanning the new year, `2025/26`, `2025-2026` or `25/26`.
- **Date format:** `2025-05-10`, `10.05.2025`, `10/05/2025` (day first) or real date cells. Any other date text is reported as a row error.

### Which rows become history

OpenFarmPlanner decides this automatically for each row; there is no setting per season or row. A row is imported as history if at least one of these applies:

1. Its season has already ended.
2. It has actual dates only, without a planned sowing/planting date.
3. Its planting date and its harvest end both lie in the past. If the file gives no harvest end, it is estimated from the crop's growth and harvest duration.

History rows generate **no open tasks** and **no seed or young plant demand**, and crop rotation or capacity notices stay informational only. Their planned dates are stored as **actual dates** (sowing, transplanting and harvest) and are no longer planned dates. In the Planting Plans table you therefore see them in the date views **Actual** and **Actual or planned**. In **Planned**, the date cells of such rows stay empty but marked; hover over a cell, focus it or press and hold to see the recorded actual date. On a phone, the plan card shows the actual date directly. In the import preview, each season shows how many of its new rows will be imported as history.

**Crops from before your first season:** A row with actual dates only whose actual sowing or planting date lies before your first season is assigned to the first season and keeps its date. A season created by the same import also counts as the first season; no earlier season is created for such a row. The preview names the season and the reason. If a perennial crop is already past its usual productive lifespan, the preview says so too; if it is still standing, enter its crop removal date in **Plan details** after importing. The result is the same planting plan you get by entering the row with its actual date in the table. Rows with a planned date outside their season remain errors.

Duplicate rows (same season, crop, bed and planting date) are skipped. A confirmed import can be undone as a single entry from **Version history**, including any seasons it created.

## Export crops

Under **Crops → Import/Export** you export the current crop or all crops:

- **Excel**, **OpenDocument** or **CSV (.zip)** for editing in a spreadsheet.
- **JSON** for exchanging crop data between projects without loss.

## Import crops

1. Open **Crops → Import/Export** and choose **Import from file**.
2. If needed, download the template, replace the sample rows and fill it in with LibreOffice, Excel or another spreadsheet.
3. Choose the file. OpenDocument (.ods), Excel (.xlsx), CSV (.csv or .zip) and JSON are supported. A project export cannot be imported.
4. The preview shows how each value was recognized. Then start the import with **Start import**.

Duplicate rows with the same name and variety are skipped; only the first row counts.

If a new row names a crop species that was merged or replaced, the import creates the crop with the crop species it went to; the preview shows a notice about it.

A crop's own **Growing methods** are in a table of their own in the file. The import matches them by name: it changes methods of the same name, adds new ones and leaves methods the file does not name unchanged.

## Download all your data

Under **Account settings → Privacy & data export**, **Download my data** downloads a copy of your account, project and crop library data as a JSON file.

## Programming interface

OpenFarmPlanner has a documented API. Create your own access key for scripts, automation and AI agents under **Account settings → API access**.

How to connect AI assistants such as Claude or ChatGPT to a project via MCP is described in [Connect AI assistants](manual:ai-assistants).
