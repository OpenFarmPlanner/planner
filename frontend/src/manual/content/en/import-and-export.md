Your data belong to you. You can download them as a spreadsheet at any time and import crops from spreadsheets.

## Export tables

Most pages have an **Export table** button next to the table:

1. Choose **Export table**.
2. Choose the scope: **Current view (filtered)** or **All records in this table**.
3. Choose the format: OpenDocument (.ods), Excel (.xlsx) or CSV.

You can export planting plans, growing areas, locations, crops, harvests, tasks, suppliers and seed and young plant demand, among others. Column headers and dates follow the app language. The file name starts with the project name and ends with the export date.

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
