A planting plan sets which crop grows in which bed and when. You plan in three views under **Planting planning**: **Table**, **Calendar** and [Graphic](manual:graphic). They show the planting plans of the active season.

## Create a planting plan

1. Open **Planting planning → Table** and add a row with the plus icon.
2. Choose the crop and variety.
3. Choose the **cultivation type**: **Direct sowing**, **Transplant (home-raised)** or **Transplant with bought-in plants**.
4. Enter the planting date – for direct sowing the sowing date – and choose the bed.
5. Enter the area used or the plant count. The other value is calculated from the spacing.

On a crop, **Add planting plan** opens the new planting plan with that crop. Without a season, the button on touch devices first takes you through creating the first season.

Right-click to duplicate a planting plan, for example for a succession sowing. The search field and **Filter** find individual entries again. Umlauts are also found as ae, oe, ue (“Moehre” finds “Möhre”).

On a phone, the form for a new planting plan preselects the **cultivation type** along with the crop. A type you pick yourself stays when you change the crop, if the new crop offers it. As in the table, the form offers only the crop's cultivation types; a plan's saved type stays, even if the crop no longer offers it, until you change it.

Each planting plan has its own **Planning type**, initially that of its crop. Show the **Planning type** column through **Columns** to change it or filter by it; on a phone you choose it in the plan form. You can change it only in the season the plan was created in and as long as no harvest is recorded. When you choose a crop, the row shows its planning type; a type you pick yourself stays until you change the crop.

If the crop offers [growing methods](manual:crops), choose one under **Cultivation type**, in the table or in the plan form, for example “Direct sowing · Seed onion”. The plan then uses the method's cultivation type, durations, spacings and seasonal time windows; calculated dates are recalculated, harvest dates you entered stay. An entry with “no method” uses the crop's values. Switching to a crop that does not have the method removes it.

When you change the crop, cultivation type or growing method in a row, the sowing date, harvest start, harvest end and the plant count or area update at once. Of area and plant count, the value you entered last stays and the other is calculated; recalculated cells are highlighted. What cannot be calculated without a spacing or duration stays empty. **Esc** restores all values. The plan form calculates the same way.

## Changing the bed

A planting plan placed in a bed in the Graphic view can also be moved to another bed in the table or in the form. If the unchanged placement fits at the same position in the new bed and is free there for its period, it moves along. If the bed is too small, has no length and width, or the position is occupied, a dialog names the reason. **Move without placement** changes the bed and removes only the placement; area, rows and plant count stay, and the bed area is checked as usual. Nothing is shifted, turned or scaled automatically. Individual plants and areas drawn directly on plots or locations are changed in the [Graphic](manual:graphic) view.

## Dates

- Sowing date, planting date and harvest start are linked: when you change one, the others follow.
- For your own transplants, an explicitly planned propagation start takes precedence. Otherwise the sowing date follows from the planting date and propagation duration.
- A direct sowing has only one date, the sowing date. It is listed under **Sowing**, and **Planting** shows “—”. If only one of the two columns is visible, that column shows the date. The plan form has only the sowing date field for it.
- If the harvest should start on a certain day, enter it under **Harvest start**, in the table or in the plan form. The planting date follows from the growth duration and, for your own transplants, the sowing date from the propagation duration. The harvest end is calculated. The harvest start is locked if the growth duration is missing, if the harvest start is fixed, or if propagation, sowing or transplanting is already recorded. If the harvest start is fixed and the harvest end is not, the harvest end follows the fixed start plus the harvest duration. Perennial plantings use their annual harvest months. Fixed harvest dates carry a lock in the table and in **Plan details** and do not move when you move the planting date. **Calculate again** at the locked cell (harvest start or end), or at the harvest start in the phone form, releases the date; in the table **Undo** brings it back, in the form the change applies only with **Save**. You can also change or remove the dates in **Plan details** under **Edit harvest dates**.
- The plan uses the growth duration of its cultivation type. Bought-in plants count as transplanting. If the crop only has a growth duration for the other cultivation type, that one is used, and a note at the harvest start names the missing one. In the table, the date then has a dotted underline. When you enter the missing growth duration in the [crop](manual:crops), the dates of existing planting plans follow and the note disappears. Fixed harvest dates stay.
- Planting dates fall within the active season. If the planned planting or sowing date of a new planting plan belongs to another existing season, or to the next one you have not created yet, you are offered to save it there (creating the season for it). The view then switches to that season. **Cancel** keeps your entry open.
- While you enter a planned sowing or planting date, the field shows the recommended period, if the crop has one. For your own transplants, sowing shows the propagation window and planting the transplanting window. The warning checks both dates.
- If a sowing or planting date falls outside the crop's applicable seasonal time windows (for the parcel's cultivation environment, otherwise general), an orange warning shows the recommended window. With a growing method, its time windows apply. Saving remains possible without extra confirmation.

## Area and plant count

Leaving the area blank or entering **max** uses the remaining area of the bed. If nothing is free, a dialog says so. It names the planting plans on the bed with their dates. In a new table row, choosing a bed suggests the free area with its plant count. The suggestion follows bed and dates until you enter an area or plant count yourself.

Without rows, the plant count is estimated from the area and spacing (≈). If you set rows in the details, it is the number of rows × plants per row.

> Example: 3 rows of 5 m at 25 cm in-row spacing give 3 × 20 = 60 plants.

In the row editor you can also enter a fixed total in the **Plants** field, for example when planting a bought-in batch of young plants. The value entered last always stays fixed and the calculated field carries the **auto** marker. Entering a plant count adapts the row length first; entering a row length afterwards adapts the in-row spacing (rounded down so all plants fit). Changing the in-row spacing or row count afterwards adapts the row length again; clearing **Plants** returns to calculating the count from the rows. The row length and in-row spacing then go back to the values you last entered, or else to those from when you opened the editor. If you already entered a plant count in the table, **Specify rows** keeps it and suggests the smallest fitting number of rows. If the rows would exceed the measured bed length, a field error names the maximum number of plants that fit. While you type, a hint under **Occupied area** names the free bed area when the rows need more, and one under **Row length** names the length of the bed side the rows run along when they are longer. These hints do not block **Save**. If that many rows do not fit side by side in the bed at their spacing, or a row is shorter than the in-row spacing, the editor warns you; you can still save.

When you change the row count, row length or row spacing in the details, the editable **Occupied area** field follows rows × row length × row spacing (rounded, at most the measured bed area). If the strip left beside the rows is narrower than one row spacing, that side of the bed counts as full. In-row spacing does not affect the area; without a known row spacing the area stays unchanged. A value you type into the area field (in the row editor or the table) is remembered without showing a mismatch notice until the row count, row length or row spacing changes again. In the row editor a calculated area carries the **auto** marker. Emptying the field brings back the area calculated from the rows, which follows them again; without a known row spacing the plan’s previous area returns. Rows and area are saved together, and an enlargement is checked against the free bed area. Existing plans never change on their own: if an older row plan’s stored area differs from this rule, a neutral notice offers a one-click adjustment without changing rows, spacings or plant count.

Show the **Bed metres** column (**Bed feet** with US customary units) through **Columns**. It shows area ÷ bed width: how long a fully used bed with this area would be – not the occupied length of a partly used bed, and not the total row length. Entering bed metres changes the area and the plant count. The width of the bed on the planting date applies; without a bed, the default bed width from the project settings (≈). If the bed has no recorded width, the field stays empty. The same applies if the width is only recorded from a date after the planting date; the hint names that date.

The read-only **Rows** column is also shown through **Columns**. It shows the planting plan's number of rows. Without rows it shows “—” with a hint. You set rows in the details, or in the Graphic view for placed plans.

You can also show the read-only **Expected harvest** column through **Columns**. It shows the calculated amount in the crop's **Default harvest unit** (whole pieces or bunches via the average weight, grams or ounces directly, otherwise kg or lb) and sorts by the calculated amount. Non-perennial plantings show the whole planting even before harvest dates are known; perennials show the active season's projection. Changes to area, bed metres, plant count, crop or planning type update the value as soon as the row is saved. When data such as expected yield, yield unit, area or plant count is missing, no amount is shown and the tooltip (reachable by keyboard) gives the reason. The same amount appears in the **planting-plan details** on desktop and phone.

## Planned and actual

The table has three date views:

- **Planned**: view and edit planned dates. This is the default view.
- **Actual**: recorded dates; missing values stay blank.
- **Actual or planned**: the actual date, or the planned date where it is missing; for harvests, the expected harvest based on the actual dates.

Edit actual dates in **Actual** and **Actual or planned**. The table remembers the last view in this browser. On a phone, record actual dates in the opened planting plan. In **Planned**, the date cells of imported history rows stay empty but marked: they have actual dates only, shown in **Actual** and **Actual or planned**.

If a crop is already in the ground, add a row in **Actual** or **Actual or planned** and enter the actual sowing or transplanting date. The row is saved without a planned date; add further actual dates afterwards. If the date lies in another season, you choose the season. Actual dates move the calendar, occupancy and yield forecast; the planned dates stay unchanged. If they reveal a conflict with other planting plans, the row is still saved and a notice appears. Propagation alone does not occupy any area yet. If you enter a planned date before the season in **Planned** that is not in the future, the error notice asks whether the crop is already in the bed. **Use as actual date** turns the date into the actual date and removes the planned date; the row stays in edit mode and is saved only afterwards. For a saved planting plan this is one step you can undo. On a phone, the form offers the same button.

An actual date cannot lie in the future. If you enter one, nothing is saved. For the propagation start, sowing date and planting date the error notice offers **Use as planned date**: the date becomes the planned date and the table switches to **Planned**, so the following rows are planned too; saving stays with you. Harvest dates have no such button, because the planned harvest follows the planting date. The planting plan details and the import refuse future actual dates as well.

This also works for crops planted before your first season, such as a blackberry hedge from 2006: enter the real actual date. The planting plan belongs to the first season, keeps its date and needs no earlier season; if you add it in a later season, the first season is offered. The calendar and the Graphic show it from the start of the selected season, and it creates no tasks and no seed or young plant demand. For perennial crops the crop removal date is proposed from the actual planting date plus the **Productive lifespan**, and the bearing age counts from planting. If that date already lies before the season, a warning icon appears next to the crop and the plan does not occupy the area yet. If the crop is still standing, open **Plan details** and enter the expected date with **Edit crop removal date**. In later seasons it then continues like other perennial crops.

## Crop rotation and suitable beds

Assigning a bed checks the crop rotation. If the same crop family returns to the bed too early, a notice appears. **Show suitable beds** lists beds that are free in the period and fit the crop rotation. Crops of the same family that grow on the bed at the same time do not cause a notice for each other. If one only follows during the harvest phase of the other, it is still checked. A perennial planting is checked too, once, when it is planted. A later crop of the same family counts its rotation break from the year of the perennial planting’s crop removal date.

## Planting calendar

**Planting planning → Calendar** shows your planting plans on a timeline. It helps you spot occupancy, propagation phases, harvest periods and overlaps.

- Switch between the occupancy and propagation views.
- The propagation view shows home-raised transplants; direct sowings and bought-in plants have no propagation. If a planting plan has no planned planting date or no propagation duration, a line above the calendar gives the number and the reason, for example “3 plans are not shown: 2 without a planned planting date, 1 without a propagation duration”. Select a reason to get to the planting plan or the crop; if there are several, you choose from a list first. An actual date alone is not enough.
- Hover over an entry to see details.
- **Move period** drags a planting plan to the left or right. All phases move together.
- If the bed's free area is too small in the new period, the calendar outlines the bar in red and shows how much area is missing. After you release it, **Use remaining area** saves the new period and the reduced area together; **Cancel** leaves the planting plan unchanged. If no area is free, if the area comes from rows, the Graphic or individual plants, or if dates, harvests or crop losses are already recorded, you can only cancel.
- If a bar starts with an actual date, a dashed line marks a different planned start. If the actual start is later, a dashed outline reaches from the planned start to the bar. The bar’s tooltip gives the difference in days. You do not move such a bar in the calendar; change the actual date in the table instead.

## Notes and photos

The notes icon of a row keeps observations, photos and attachments right on the planting plan. If you delete a photo, **Undo** in the message brings it straight back.

## Record harvests and crop losses directly

From the row context menu (right-click or three-dot menu) and the mobile card menu of a saved planting plan, **Record harvest** and **Record loss** open the recording dialog directly without going through plan details. Crop, assignment and season-aware date are prefilled; existing records remain editable in plan details or under **Harvests**.
