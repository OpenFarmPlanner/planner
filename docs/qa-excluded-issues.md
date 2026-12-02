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

## Compact Graphic camera navigation

The compact canvas groups zoom, fit, fullscreen and rotation under More Graphic
Tools. Panning uses touch gestures or an external keyboard. Compact pointer
users have no single-pointer, drag-free way to pan the camera, so this interaction
has a known gap under WCAG 2.2 SC 2.5.7 (Dragging Movements). Wide canvases retain
directional pan buttons. Object positioning has its own destination picker.
See [#1935](https://github.com/OpenFarmPlanner/planner/issues/1935).
