The Graphic shows your growing areas as a plan to scale, the way they lie on the ground. You find it under **Planting planning → Graphic**.

> The Graphic is marked **Beta** and still in development. It is optional: you can plan your entire cultivation in the tables. Both use the same data; positions are never added automatically.

## Choose location and mode

1. If you have several locations, choose the location in the toolbar above the Graphic. A single location is selected automatically.
2. Choose the mode:
   - **Planning**: place plants in beds and position planting plans.
   - **Edit areas**: add, move and rotate fields and beds and change their dimensions.

The calendar button sets the **Crop reference date**. If today is inside the selected season, the Graphic opens on **Today**, otherwise on **Entire season**. A choice you make is kept.

## Select

- Click a bed, field or planting to see its details and tasks in the sidebar. On a phone, they appear in a panel at the bottom.
- Click or tap the name of a field or bed to select that area even when it is completely covered by beds or plantings, or when the field name sits outside with a leader line. In addition, a link in the sidebar (or the bottom panel or toolbar on narrow screens) jumps from a selected planting or bed straight to its containing area.
- Tick tasks directly in the sidebar. Completed tasks move below the open ones into a collapsible group (collapsed by default on a new selection) and can be reopened by unticking them; completed tasks can also be reopened on growing-area detail pages.
- `Shift`, `Ctrl` or `⌘` + click adds objects to the selection or removes them.
- Drag a selection rectangle from empty space, and in **Edit areas** also from inside an unselected field; with `Shift` it adds to the selection.
- On touchscreens, long-press an object, choose **Select multiple** and tap other objects. **Select with a box** is in the canvas tools.

## Pan and zoom

- **Pan**: drag with the middle mouse button, while holding `Space` or with the hand tool (`H`). This also works over objects and while you edit something. On touchscreens, drag with one finger.
- **Arrow keys**: with focus in the Graphic, they move a movable selection, otherwise the view. `Ctrl` + arrow key (`⌘` + arrow key on a Mac) always moves the view.
- **Zoom**: with the mouse wheel, a pinch gesture or the zoom buttons. **Fit whole view** shows the entire location.
- Zoom in to see planned rows and plant centers.

## Add plants

**Add plants** works in the selected area:

- **Single** places one plant per click, for example a fruit tree. Every plant is saved as you place it, as described below for rows and areas (**Cancel** or **Done**, no **Save**); all plants of a growing area go into the same plan. If several existing plans match the crop and date, the sidebar asks once after the first plant whether it joins one of them or starts a new plan; until you answer, the plant stays unsaved, and the answer applies to this growing area for the session. If saving fails, the plant stays visible as not saved, with **Try again** and **Discard**. **Undo** removes exactly the last placed plant, and for the first plant of a new plan also the plan; **Redo** restores it. Single plants can only be saved if the location has a length and width; without them, Graphic places no plant and says so in the sidebar.
- **Row** and **Area** take two points: drag, or click or tap twice. Without a selection, they draw into the growing area where you start, which the Graphic highlights and names as the target. Every row or area is saved when you release it: the first creates the planting plan, and each further one in the same growing area joins it. Starting in another growing area creates a separate plan with the same crop, date and settings; returning to an area continues its plan. At the top of the sidebar, the title (“Add plants”, the crop once the first row is drawn) and, on the trailing side, the button that ends drawing: **Cancel** while nothing has been drawn in this session, **Done** afterwards; pressing `Esc` twice ends it too (the first press drops a row or area you have started). Saved layouts stay either way. A short **Saved** beside the summary (“3 rows · 501 plants”) confirms saving. If saving fails, an error box naming the layout that is not saved takes its place, with **Try again** and **Discard**. Without a crop, only the hint “Choose a crop first.” shows. **Undo** removes exactly the last drawn row or area, and for the first one also the plan it created; **Redo** restores it.
- To keep drawing into a saved plan later, select its layout and choose **Draw another row** or **Draw another area**. If the plan cannot be changed (read-only access, recorded work, maximum number of layouts), the action names the reason.
- **Fill the whole area** plants the whole area.

Vegetables drawn as an area in a bed become a planting layout. For individual plants, the dot shows the stem position and the translucent circle the plant diameter.

Select a saved planting layout to change it directly: drag it to move it or drag its handles to resize it, or enter exact values in the sidebar. The Graphic saves when you release, press `Enter` or leave the fields; `Esc` discards typed values and `Ctrl` + `Z` (`⌘` + `Z` on a Mac) undoes a saved change. **Planting allocation** stays at the top of the sidebar and shows how area, rows, total row length and plant count change (saved → new); the Graphic only asks first when work has already been recorded. Under **More actions** for the selected layout, **Convert to individual plants** turns a row layout into individual positions when needed.

A planting that the Graphic arranges automatically (**Automatically arranged**) is selected and changed the same way. Selecting it, zooming, another date and reloading save nothing. The first change you finish (moving, resizing, an entered value, rows or direction) fixes its position for the same planting plan, and the label disappears. `Ctrl` + `Z` (`⌘` + `Z` on a Mac) restores the automatic arrangement.

In a row layout, the value you entered last stays fixed and the other one adapts. If you enter the **Number of rows**, exactly that many rows are spread evenly across the unchanged rectangle and the **Row spacing** is calculated (rounded down slightly; an entered edge margin is kept). If you enter the **Row spacing**, it is kept exactly and the number of rows follows from the size. The calculated field carries the marker "auto". When you resize the layout, also with the keyboard or in **Position and dimensions**, the fixed value is kept: with a fixed spacing rows are added or removed, with a fixed number of rows the rows spread apart or move together. Clear the number of rows to return to the automatic count. If the calculated spacing is closer than recommended, a notice appears, but the entry is not blocked.

## Move saved plants

Drag a saved plant to correct its position; on touchscreens, tap it first. If it then lies in another growing area, its planting plan is split or the plant joins a matching planting plan. Assigned harvest is divided by plant count.

## Edit areas

In **Edit areas** mode you add fields and beds, move them or change their dimensions. Move a field by its edge, by its name or, once selected, from inside — including by dragging from one of its beds (to move a single bed inside a selected field, click the bed first, then drag it). `Delete` checks removal of the selection.

- While creating a field or bed, enter length and width or drag a rectangle directly on free space inside its parent (on touchscreens, tap two corners). The draft stays within free space, updates live dimensions in the same form, can be moved or resized with its handles and is only created when you click **Save**; `Esc` cancels.
- When you change the length of a field, beds of the same length change with it while you drag. In a shorter field, beds that would stick out move inside and only get shorter if they no longer fit. `Esc` cancels the drag, and `Ctrl` + `Z` (`⌘` + `Z` on a Mac) restores the field, beds and planting plans together. Changing the width leaves the beds as they are. After you type a length or width and it is saved, the shortcut also works while the cursor is still in the input; as long as it is not saved, it only undoes your typing.
- If a location has no fields yet, the card above the graphic offers **Add field** and **Go to growing areas**. You can also plan directly at the location without fields.
- Light blue shows free space outside fields, light green free space inside fields outside the beds.
- Fields without full dimensions appear as hatched placeholders with a dashed border and a chip next to their name (not listed as a layout warning). When selected, **Enter dimensions** in the sidebar jumps straight to the dimension editor.
- A layout warning points to paths that are too narrow, a layout problem to overlaps or areas outside the boundary.
- When started cultivation or executed tasks block a dimension change in the selected season, the dialog names the reason, suggests the matching next step (an eligible later season, creating the next season, or recording a missing harvest end or crop removal date), and offers **Correct measurements** directly with the entered values.

## Record a crop loss in the Graphic

For a selected individual plant or planting layout, **Record loss** is available directly in the sidebar as well as the context and three-dot menus. The incident is saved on the underlying planting plan for the active season without deleting plant markers or reducing planned quantities; for selected individual plants, you can explicitly apply the selected plant count as the loss extent.

## When saving fails

If saving a change in the Graphic fails (drawing, moving, resizing, removing, dimensions, path spacing or task status), the first sentence names what was affected and the second line gives the cause and next step: no connection, timeout, server error, maintenance update, expired session, missing permission or a record that no longer exists. **Try again** is offered only where a retry can succeed; for missing permission or a deleted record, the drawing error box offers only **Discard**. After a timeout, the message does not claim that nothing was saved, and retrying the first drawn layout never creates a second planting plan.
