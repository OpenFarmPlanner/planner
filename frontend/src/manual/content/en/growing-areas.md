The areas of your farm have three levels:

- **Location**: one site of your farm, such as the farmyard or a leased field. A project has at least one location.
- **Field**: part of a location, such as a field or a polytunnel.
- **Bed**: the smallest area where crops grow. Planting plans are assigned to beds.

You find everything under **Fields** in the navigation. The list view shows the structure as a tree, the [Graphic](manual:graphic) as a plan to scale. Both use the same data.

## Add fields and beds

1. Open **Fields**.
2. Hover over a location or field and choose the plus icon to add a field or bed below it. On a phone, tap the location or field and select **Add field** or **Add bed** in the three-dot menu.
3. Enter the name, length and width directly in the table.

### Several beds at once

In a field's context menu, **Add multiple beds** creates beds of the same size in one go. **Duplicate field** copies a field together with its beds.

### More locations

If you farm several sites, add more under **Locations** with address, coordinates, soil type or description. Then assign fields to the right location.

## Edit and remove

- Edit entries directly in the table.
- There is no fixed maximum size. A bed cannot be larger than its field and a field not larger than its location; if a size does not fit, the message names the area of the parent.
- When started cultivation or executed tasks block a measurement change in the selected season, the dialog explains the reason and the next step (choose a later season, create the next season, or record a missing harvest end or crop removal date). If the measurements were simply entered wrongly, you can switch directly to **Correct measurements** in the same dialog without re-entering the values.
- When you change the length of a field, beds that are just as long change with it. Shorter beds stay as long as they still fit; otherwise they get the new length. The message names the number of beds and the lengths. After lengthening, **Set beds back to …** there returns only the beds; after shortening, you can undo everything together. If planting plans no longer fit, the dialog shows the new values first, and **Shorten all together** saves in one step. Beds without length and width and beds across the field stay unchanged.
- When you shorten a bed and its planting plans no longer fit, the dialog lists the new values. **Shorten bed and planting plans** saves both in one step: each plan keeps its share of the bed, and rows that are too long get the new bed length. You can undo everything together in the version history. Crops placed in the Graphic and started cultivation are not shortened.
- The icon **Create a planting plan for this bed** plans straight on a bed.
- Rename, remove and other actions are in the right-click context menu.
- When removing an area, choose whether to keep its entries. Keeping them preserves the area on recorded work and clears purely planned assignments.
- Remove several beds or several fields of one location in one step: select them with `Shift`, `Ctrl` or `⌘` + click (on touchscreens, long-press and choose **Select multiple**), then choose **Remove areas**. You confirm at most once, and **Undo** restores all of them together.

## Cultivation environment and crop rotation

Set the cultivation environment of a field: **open field**, **polytunnel** or **greenhouse**. Enable the optional **Cultivation environment** column via **Columns** in the table or change it under **Site conditions** in field details. Beds display their field's cultivation environment read-only. Crops can have their own time windows for it, see [Crops](manual:crops#seasonal-time-windows).

Crop rotation is checked per bed as soon as you assign a bed to a planting plan. See [Planting plans](manual:planting-plans#crop-rotation-and-suitable-beds).
