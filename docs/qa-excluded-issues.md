# QA – Won't Fix Issues

Issues the project owner has explicitly decided not to fix. Do not re-report these in future test sessions.

---

## From qa-report-2026-06-18

| ID | Area | Description |
|----|------|-------------|
| BUG-02 | Anbaupläne (Desktop) | Right-click "Bearbeiten" does nothing on Desktop – row gets selection outline but no modal opens |
| BUG-03 | Anbauflächen – Inline-Edit | Pressing Escape while in inline-edit mode also toggles the sidebar (event bubbles to global handler) |
| BUG-16 | Anbauflächen, Anbaupläne | Context menus differ across pages; right-click discovery hint only shows on Anbauflächen |

---

## From qa-report-2026-06-20-new-user

| Area | Description |
|------|-------------|
| Anbauflächen – table editing | Inline create rows (new parcel/bed) have no visible Save/Cancel controls; Enter/Escape only |
| Anbaupläne – accessibility | Inline planting-plan editor inputs have no accessible names / aria-labels |
| Mobile top bars | The green `+` add action is icon-only with no label explaining what will be created |

---

## From qa-report-2026-06-manual-tester

| ID | Area | Description |
|----|------|-------------|
| T-07 | Anbauflächen – Onboarding | The highlighted "Parzelle anlegen" element is confusing on first visit (looks clickable) |
| T-09 | Anbauflächen | Adding a bed is initially not intuitive |

## Graphic camera panning

Users can pan the camera with a mouse or touch gesture, or with arrow keys
when the Graphic has focus and those keys are free for pan. The owner removed
directional buttons at all widths to give the canvas more drawing space.
Pointer users have no drag-free single-pointer camera pan, a documented gap
under WCAG 2.2 SC 2.5.7 (Dragging Movements). Zoom, fit, fullscreen and rotation
remain available through buttons, including More Graphic Tools on compact
screens. Measured beds and parcels have exact numeric positioning in Edit
areas. [#1958](https://github.com/OpenFarmPlanner/planner/issues/1958)
