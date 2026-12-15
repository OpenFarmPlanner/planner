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
2. If needed, download a template with examples (**ODS**, **XLSX**, **CSV** or **JSON**) and edit it in LibreOffice, Excel or a text editor.
3. Choose the file. Locations, fields and beds may appear in any row order; empty site conditions stay inherited instead of becoming overrides.
4. The preview shows the target project, effective season, new areas, unchanged skipped entries and any conflicts or errors. Confirm with **Import**.

Unchanged existing areas are skipped; differing existing areas are reported as conflicts and never overwritten. A completed import can be undone as a single entry from **Project history**.

A new project comes with one empty location named after the project. If your file brings its own locations and you have never used that location, the preview shows a checkbox (checked by default): “The empty location “…” will be replaced by the locations from the file.” Uncheck it to keep the location. The replacement is part of the import and is undone together with it.

## Export and import planting plans

On the **Planting Plans** page you can export the current view, the active season or all seasons as **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** or **JSON**, and import them back:

1. Choose **Import planting plans** next to the table (or directly from the empty-state view).
2. If needed, download a template with examples (**ODS**, **XLSX**, **CSV** or **JSON**) and edit it in LibreOffice, Excel or a text editor. Column headers are recognized in any supported UI language.
3. Choose the file. Without a season column, all rows go to the active season; with a season column, rows are grouped per season. Missing seasons are created only after your explicit confirmation.
4. Resolve any unknown or ambiguous crops or beds directly in the preview (pick a target or skip those rows); each choice applies to all rows with the same source value. Row errors block only their own row.

Historical rows (past seasons or actual-only dates) are imported as history: they generate **no open tasks** and **no seed or young plant demand**, and crop rotation or capacity notices stay informational only. Duplicate rows (same season, crop, bed and planting date) are skipped. A confirmed import can be undone as a single entry from **Project history**, including any seasons it created.

## Export crops

Under **Crops → Import/Export** you export the current crop or all crops:

- **Excel**, **OpenDocument** or **CSV (.zip)** for editing in a spreadsheet.
- **JSON** for exchanging crop data between projects without loss.

## Import crops

1. Open **Crops → Import/Export** and choose **Import from file**.
2. If needed, download the template, replace the sample rows and fill it in with LibreOffice, Excel or another spreadsheet.
3. Choose the file. OpenDocument (.ods), Excel (.xlsx), CSV (.csv or .zip) and JSON are supported.
4. The preview shows how each value was recognized. Then start the import with **Start import**.

Duplicate rows with the same name and variety are skipped; only the first row counts.

## Download all your data

Under **Account settings → Privacy & data export**, **Download my data** downloads a copy of your account, project and crop library data as a JSON file.

## Programming interface

OpenFarmPlanner has a documented API. Create your own access key for scripts, automation and AI agents under **Account settings → API access**.

### Connect external AI clients via MCP

You can connect compatible external AI clients (such as ChatGPT, Claude or other MCP clients) to a single project through the remote MCP endpoint (`/api/mcp`). Sign-in uses OAuth 2.1 with explicit consent for one project and permission scope (**Read**, **Read and write** or **Read, write and delete**); compatible clients can also authenticate with a project API token.

Data from the selected project is transferred to the connected external AI client within the granted scope. You can end any MCP connection or API token immediately under **Account settings → API access** using **Revoke**.
