# Exporting a table

Use the download button beside the table controls. On a phone, the Growing Areas list puts **Export table** in its workspace menu. In Crops, open the existing Import/Export menu or the selected crop’s menu.

**Current view** includes every saved row matching the active filters, across API pages, grid pages and collapsed groups. **All records in this table** ignores search and filters. Both use the current project and the page’s season context. The export fetches the data again with the signed-in user’s access. A failed request or a context change interrupts the download. Recoverable errors and empty selections keep the dialog open for retry. An expired session returns you to sign-in.

Files use the current interface language for headers, choice values and the export subject. The download name starts with the active project name and ends with the export date and file extension. Calendar dates are date cells shown without a time in that language's date format (20.05.2023 in German). ODS, XLSX and CSV appear in that order. The table dialogs remember the last successful format in this browser. Crops retains its own saved preference and its portable JSON option. Copy table remains available in the existing row context menus.

| Page | Exported rows and columns |
| --- | --- |
| Planting plans | The active season’s plans, in the list’s order where available. Includes the crop and variety, cultivation type, growing-area path, dates for the selected date mode, area, plant count, season status, actual harvest, crop loss count and full notes. |
| Growing Areas, list | Location, field, bed and individual-plan rows in hierarchy order, in ODS, XLSX, CSV or area-scoped JSON. A filtered match keeps its ancestors for context. Includes area types, IDs, names, dimensions/area, own site conditions (without flattening inherited values on area rows; plan rows keep effective conditions), site texts, location metadata, notes, optional schematic placement, plant counts and parcel rotation group. Aligned with the [growing-area interchange schema](./growing-area-import-export.md). |
| Locations | Season-available locations, including address, coordinates, description, site conditions, dimensions and notes. |
| Crops and varieties | The existing crop exchange columns or portable JSON. All crops and current crop keep their original meaning. Current view applies the crop selector's search and filters to the full list and includes matching varieties even when their group is collapsed. |
| Harvests | One row per harvest with crop, date, quantity, unit, weights, unallocated quantity, plan assignments, assigned quantities, harvested areas and note. Multiple assignments are listed on corresponding lines within their cells. |
| Dashboard, Tasks | The active season’s tasks, with title, description, due date, status, origin, crop, field, linked plan and assignee. Current view follows the board’s filters and status-column order, including cards beyond **Show more**. All records also includes cancelled tasks returned by the API. |
| Suppliers | Supplier name, website and allowed domains. |
| Seed demand and young plant demand | The calculated season lists, including supplier/package choices or crop, variety, planting week, quantity and plan/bed summary. Young plant demand keeps the selected reserve percentage and includes the plan details from the expandable rows. |

Column visibility controls only the screen. Buttons, menus, selection, expanders, unsaved edits, attachment files, tooltip contents and placement graphics do not have spreadsheet cells. Crop exports retain the existing round-trip schema. The graphical Growing Areas view, Gantt timeline and yield charts are visualizations. Their source records are available on the corresponding list pages. Plan and area detail panels show contextual slices of those records. Public crop library and moderation lists, notifications, project membership and account settings have their own access and privacy contexts. There is currently no standalone seed-stock table.

## Adding another table

Use `TableExportAction` with the active project ID, a localized table title and a loader. Its `list<T>(path)` follows the page API’s pagination under the captured project and season. Apply the page’s existing filters to the complete records for the view scope. Return the localized header row followed by data rows in stable order. Use numbers or calendar dates for numeric and date values, and strings for identifiers. Supply a menu trigger when the page already has a compact overflow menu. The shared [tabular writers](./tabular-exports.md) handle the formats and escaping.
