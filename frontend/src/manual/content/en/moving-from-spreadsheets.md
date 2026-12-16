If your farm has planned in spreadsheets so far, you do not need to re-enter everything by hand. Using the fictional **Bachwiese Market Garden**, this chapter explains what to gather first, the right import order and how the three import flows differ. Step-by-step details live in [Import and export](manual:import-and-export).

## What to gather before moving

Before her first import, Hanna pulls three things together from Bachwiese Market Garden's existing spreadsheets:

- **Area list:** sites, parcels and beds with widths, lengths and growing environment (open field, polytunnel, greenhouse).
- **Crop list:** crops and varieties with spacings, growing duration, propagation duration and expected yields.
- **Earlier seasons:** past planting plans (at least the last one to three years) so crop-rotation checks and season comparisons work from day one.

## The right order

Always import your data in this order:

1. **Growing areas first:** beds and parcels must exist before planting plans can point to them. See [Growing areas](manual:growing-areas).
2. **Crops second:** import common crops from the [Crop library](manual:crops#crop-library) or import your own spreadsheet via **My crops → Import/Export**.
3. **Planting plans last—oldest season first:** start with your oldest season (for Bachwiese Market Garden, 2024 first, then 2025, then the current season), or upload a single file with a season column. That way, crop-rotation checks see prior years as soon as you plan the active season.

## How the three imports differ

All three areas provide downloadable templates and a preview before saving, but they deliberately differ in how they handle conflicts, duplicates and undo:

- **Growing areas ([Export and import growing areas](manual:import-and-export#export-and-import-growing-areas)):** supports ODS, XLSX, CSV and JSON; sites, parcels and beds can appear in any order, and empty site conditions stay inherited rather than overwritten. The preview shows the target project, effective season, new areas, unchanged skipped rows and any conflicts or errors. Differing existing areas are reported as conflicts and never overwritten. A confirmed import can be undone in one step from **Version history**.
- **Crops ([Import crops](manual:import-and-export#import-crops)):** supports ODS, XLSX, CSV (`.csv` or `.zip`) and JSON. The preview shows how each value was parsed; confirm with **Start import**. Duplicate rows with the same crop name and variety are skipped (only the first row counts). Unlike growing areas and planting plans, crop import does not have a single-step batch undo; edit or remove individual crops afterwards or inspect [Version history](manual:projects-and-seasons#version-history).
- **Planting plans ([Export and import planting plans](manual:import-and-export#export-and-import-planting-plans)):** supports ODS, XLSX, CSV and JSON with column headers recognized in all supported languages. Without a season column, all rows go into the active season; with a season column, rows are grouped per season and missing seasons are created only after your explicit confirmation. Unknown or ambiguous crops and beds are resolved per source value right in the preview (map to a target or skip); errors block only the affected row. Past rows (past seasons or actual-dates-only rows) are imported as history with **no open tasks** and **no seed or transplant demand**. Duplicate entries (same season, crop, bed and planting/sowing date) are skipped. A confirmed import can be undone in one step from **Version history**, including newly created seasons.

## Typical pitfalls

- **Inconsistent names:** standardize spellings like "Carrot" vs. "Carrots" or "Bed 1" vs. "B1" beforehand—or map them cleanly in the planting-plan import preview.
- **Missing bed widths:** without a recorded bed width, the **Bed meters** column stays empty; include widths when importing growing areas.
- **Importing the current season before past years:** bring in earlier seasons too, otherwise [Crop rotation and suitable beds](manual:planting-plans#crop-rotation-and-suitable-beds) cannot flag recent families.
- **Past years entered as active plans:** import completed years into their past seasons or with actual dates so they do not create old open tasks or purchasing demand.
- **Skipping the preview:** always review conflicts, skipped rows and new seasons in the preview before confirming.
