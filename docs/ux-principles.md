# Product UX principles

This document records **product behavior decisions**, not visual tokens or component APIs. For appearance and layout, see [Design System](design-system.md); for implementation and i18n rules, see [CLAUDE.md](../CLAUDE.md) and [i18n](i18n.md).

These principles apply when drafting/reviewing issues and implementing user-facing features. **An explicit, confirmed owner decision or issue acceptance criterion takes precedence.** If a principle appears to conflict with a confirmed requirement, do not silently change the product; document the conflict and request a specific decision. Heuristics are not unconditional rules.

## Product principles

1. **Minimize unnecessary decisions and clicks.** Prefer a safe, useful default over a setting or modal that merely asks the user to restate an existing preference. Do not invent configuration switches “just in case.” When an action is reversible and unambiguous, avoid an extra confirmation step; use the app's existing undo/feedback pattern where appropriate. Do confirm destructive, irreversible or high-impact changes.

2. **Use the active UI language for UI-owned workflows.** Labels, help, generated filenames and language-dependent UI output should follow the current UI language. **Do not introduce a language picker into ordinary culture publishing, import or export flows by default.** This does *not* mean erasing translated content, choosing the language of arbitrary third-party source files, or suppressing a needed per-translation editor. When source language is genuinely ambiguous and affects data correctness, use existing data semantics or document a specific need for an explicit choice. Preserve confirmed format contracts; JSON exports can contain multilingual data independently of the UI language.

3. **Progressive disclosure, not hidden essentials.** Show only relevant read-only information, but make all editable fields discoverable when editing. Avoid global “Show all fields” / “Alle Angaben anzeigen” switches unless an established, validated workflow genuinely needs one. Put rarely used actions into contextual menus or secondary sections; keep the primary action obvious. Do not hide errors, destructive consequences or requirements behind tooltips. Keep supporting explanations short and out of the way, as described in [Prefer concise UI copy](#prefer-concise-ui-copy): no paragraphs, and no new info icon by default.

4. **Reuse existing concepts and controls.** Before adding a new dialog, toolbar, view or selector, inspect the closest comparable workflow and shared components. Align labels, ordering, defaults, validation and results across project cultures, public library, growing areas and planting plans. Do not introduce a second way of configuring the same preference without an explicit reason.

5. **Respect spreadsheet-like interactions.** In editable grids, single click selects/focuses a cell; double click edits where applicable; keyboard navigation must keep working. Open details from the established row menu or clear explicit navigation elements, not by converting ordinary cells into surprising links. Keep advanced fields in optional columns or detail views instead of expanding every row by default.

6. **Make outcomes clear and recoverable.** After an action, indicate success/failure where the user is looking. Prefer actionable errors, sensible preserved selections, undo when safe, and transparent previews for bulk actions. Do not silently overwrite user data, change sync links, map uncertain imports or merge incomparable quantities. Show consequences where a decision matters.

7. **Design for both phone and desktop, plus keyboard and touch.** Preserve intentional differences. Never rely exclusively on hover; provide tap/focus access to useful explanations. Check overflow, long translations, menus and reachable controls at the repository's required breakpoints. Favor responsive patterns already implemented.

8. **Keep all eight languages consistent.** All new or revised UI strings must cover de, en, fr, es, it, pt-PT, nl and sv, matching the current i18n resources and glossary. An issue that mentions only an older subset of locales does not override the project-wide rule. Ensure copy is short and domain-specific, not developer jargon.

9. **Keep complexity proportional to user benefit.** Every new field, preference, menu, toggle and confirmation needs a concrete user scenario. Prefer defaults and optional advanced capability over comprehensive upfront configuration. Accessibility, data integrity and informed consent take precedence over shaving off clicks.

## Preserve space for primary content

Give controls space and prominence in proportion to their importance and frequency of use. Before adding a persistent row, panel, toolbar, card, large button or explanation, look for room in an existing structure. Vertical space above tables, lists and calendars is especially valuable because extra controls can push records below the fold.

Editing dialogs use a readily accessible Cancel action as the default exit. Keep it reachable while the form scrolls and use the same draft protection for Cancel, Escape and Back where supported. Informational dialogs may use a labelled Close icon.

For occasional settings such as a table's date display mode, consider a useful default and a compact selector alongside Search, Filter or Columns. Use an established contextual menu when users can still find the action easily. Keep primary actions visible and allow controls to wrap or use an extra row when the viewport, readable translations or accessible touch and keyboard targets need the space.

## Pragmatic accessibility

Use semantic controls and existing accessible components. Preserve accessible
names, useful keyboard operation and visible focus, readable contrast and
status messages, and touch targets that work on narrow screens. Keep useful
existing accessibility features when changing a workflow.

Prefer alternatives that also help users with the task. For example, entering
an exact bed position helps with measured layouts and provides a way to move
the bed without dragging. Reuse keyboard shortcuts and existing list or table
flows where they fit. Add persistent controls or duplicate workflows only
when the concrete benefit justifies the space and maintenance.

Record a material limitation when fixing it would require disproportionate
complexity. Seek a concrete owner decision before dropping an existing
capability or accepting a substantial gap. This policy preserves data
validation, informed consent, security and applicable legal obligations.
Assess individual interactions and document their limits without claiming
WCAG 2.2 AA conformance. See [Graphic camera panning](qa-excluded-issues.md#graphic-camera-panning).

## Prefer concise UI copy

Clear labels and compact facts usually explain enough. Every sentence of explanation costs reading time, vertical space or column width, so add one only when the user would otherwise go wrong.

- **Labels and facts first.** Use clear domain-specific labels and compact label/value pairs. Leave out text that repeats a heading, field, value or obvious action. Detail views, forms, cards, tables, dialogs and inspectors carry no paragraphs of routine background, formulas or examples: a detail view is not a help article.
- **A short tooltip on what is already there.** When a detail is genuinely not obvious, put a short explanatory tooltip on the existing label, column header or control. Do not add a separate info icon or persistent space for it. A header tooltip keeps the column's measured width, sorting, column menu, resizing and keyboard navigation; the same explanation stays reachable on touch and keyboard through page help, without an extra header icon.
- **Full explanations in page help.** Formulas, examples, background and workflow instructions belong in the existing page help (the question mark beside the page title), not in a new help system. A record's details show its own facts, at most a short source of a calculated value, not the general theory repeated for every record.
- **Essentials stay visible.** Errors, required inputs, actionable warnings, destructive or high-impact consequences and informed consent stay visible and concise at the decision they concern; never move them into a tooltip. An intentional short first-use hint can be right ([#1582](https://github.com/OpenFarmPlanner/planner/issues/1582)); keep approved onboarding.
- **Narrow exceptions.** Keep an explicit contextual control where no existing element can carry the explanation and a concrete accessibility need justifies it. Never remove essential action icons, data previews, meaningful affordances or accessible names in the name of brevity. There is no character limit and no license to delete useful content wholesale; the [tooltip roles](#tooltip-roles) and all eight languages still apply.

Examples:

| Situation | Concise default | Instead of |
| --- | --- | --- |
| Planting-plan details | "Plant count: 240 (area × density)" | A paragraph on all three ways a plant count can be calculated |
| Plant count column | A header tooltip explaining that ≈ marks an estimate | A list of calculation methods or an extra info icon |
| How plant counts are calculated | The formulas and a worked example in the planting plans page help | The same text in each detail view or dialog |
| Removing beds in Graphic | The confirmation lists visibly which beds are deleted and which are retired from the season | The consequences hidden in a tooltip |

## Tooltip roles

- **Explanatory help.** Use a brief, optional explanation for genuinely non-obvious behavior, such as entering “max” to use the available bed area. Attach it to the existing label, header or control rather than to a separate info icon ([Prefer concise UI copy](#prefer-concise-ui-copy)). Put longer explanations in the existing page help opened from the question mark beside the page title. Where appropriate, delay the explanatory tooltip by about 600 ms on pointer entry to avoid triggering it as the pointer passes over the control. Keep the explanation usable on keyboard focus and touch.
- **Hint icons and chips.** An icon or chip whose only action is showing its tooltip uses `TapTooltip` (`frontend/src/components/TapTooltip.tsx`), so a short tap opens it until the next tap elsewhere; MUI's touch listener alone misses short taps ([#3344](https://github.com/OpenFarmPlanner/planner/issues/3344)). A help button inside a form uses `FieldInfoButton`.
- **Action identification.** Give icon-only controls a concise hover and focus label when their action needs clarification, and give each control an accessible name. A text button's visible label generally provides the action name on its own. Keep shortcut reminders in the existing keyboard-shortcuts help. Owner-approved exception: the Growing Areas List row quick actions (add, delete, the three-dot Actions button) show no tooltip; their icons, accessible names and the labelled context menu identify them ([#1576](https://github.com/OpenFarmPlanner/planner/issues/1576)).
- **Data previews.** Keep previews that reveal record details, such as planting dates and plan information in the Crop Calendar. Preserve their responsive hover behavior and make the same details available with keyboard focus and touch.

**Table cells** ([#2373](https://github.com/OpenFarmPlanner/planner/issues/2373)). A cell tooltip must add something the cell does not already show:

- No tooltip that repeats a fully visible value. A clipped value, or a multi-part value such as an area path with an ellipsised part, gets a preview only while something is actually cut off, measured on hover and focus.
- Keep record-specific hints: a deviating or expected date, a timing window, a missing value's reason, a read-only reason, a calculation basis. Mark them before hover: bold marks a date deviation, grey a read-only cell, a warning icon a warning; any other hint gets the shared dotted hint underline (`cellHintUnderlineSx`, `CellHint`).
- No generic instructions such as which field a mode edits; that belongs to the control that sets the mode or the page help.
- Passive cell tooltips open after about 600 ms on hover, so moving across the table opens nothing; keyboard focus shows them at once. Header help keeps its own behavior.
- Owner-approved exception: the Crop Calendar's −/+ buttons next to the Areas heading show no tooltip; they explain themselves there and change the tree at once. They keep their accessible names. Growing Areas keeps its −/+ tooltips.
- Owner-approved exception: the Planting Plans cultivation-type column shows its compact labels without a full-label tooltip or dotted hint underline; full choice labels remain in the cell editor ([#2561](https://github.com/OpenFarmPlanner/planner/issues/2561)).
- Owner-approved refinement: the Planting Plans Bed metres column renders values computed from a recorded bed width as ordinary cells without a tooltip or dotted hint underline; cells using the assumed project default width (`≈`) and cells without a valid width (`—`) keep their tooltip and dotted underline ([#2596](https://github.com/OpenFarmPlanner/planner/issues/2596)).
- Locked cells explain themselves on every edit attempt (double click, tablet tap, Enter, F2 or typing) with a cell-anchored bubble stating the specific reason — and an action button when the cell must be edited elsewhere (for example a continued plan's originating season). Single mouse clicks show no bubble, there is no generic "Not editable" fallback, and the bubble never retires per account ([#3106](https://github.com/OpenFarmPlanner/planner/issues/3106)).

Put essential warnings, requirements, errors and reasons an action is unavailable in the visible UI or behind an explicit control that supports keyboard and touch (for form submit actions, see [Form submission and field errors](#form-submission-and-field-errors)). Use the active UI language for tooltip text and accessible names. Keep explanatory tooltip availability independent of account age and feature use. Use one shared behavior across accounts and revisit a personal opt-out only if targeted cleanup leaves demonstrable overload.

## Form submission and field errors

Owner decision (2026-12-16, [#2711](https://github.com/OpenFarmPlanner/planner/issues/2711)): keep primary submit buttons enabled for correctable in-form input so mouse, touch and keyboard users are told directly at the field what is missing or invalid. Disable a button only when the user cannot fix the cause in the form.

| Cause | Button | Feedback |
| --- | --- | --- |
| Correctable in the form: required field empty, value invalid, required choice or consent missing | enabled | Error at the field after pressing the button |
| Not correctable in the form: missing permission, missing prerequisite, data still loading or failed to load | disabled | Reason as today (tooltip), visible in the UI where it is essential |
| Request running | disabled | Loading state on the button |

This refines the standing rule that disabled buttons explain why; buttons that remain disabled (permissions, prerequisites, loading, or deliberate locks such as "nothing has changed" save buttons, confirmation phrases or bulk actions waiting for a list selection) keep their explanation.

After pressing the button with missing or invalid input:

1. No request is sent and the input is kept.
2. **All** affected fields show an error at once, each with a specific localized text linked to its field (`aria-invalid` and an accessible error description).
3. The first affected field in visual order scrolls into view and receives focus.
4. A field's error disappears as soon as its input is corrected.
5. Nothing is red when the form opens. Fields that already validate while typing (for example a negative number) may keep doing so.
6. Existing helper text that carries information stays visible alongside the error, in its normal color.
7. Pressing Enter in a form behaves like pressing the button, without double submission. Forms with `type="submit"` set `noValidate` so browser-native validation bubbles do not replace localized field errors.

## UX issue preflight

When creating or revising a user-facing issue, review the **whole flow** rather than only the requested component:

- Identify the user's goal and the shortest safe happy path. Count added choices, dialogs, confirmations and steps; justify each.
- Compare with the current application and adjacent issues/epics. Check prerequisites, shared patterns, ownership and explicit owner decisions. Inspect current code or screenshots when the existing behavior matters; do not assume a described UI exists.
- Check defaults, use of UI language, import/export round trips, consistency of labels/actions, empty and error states, undo and data preservation.
- Check each planned explanation against [Prefer concise UI copy](#prefer-concise-ui-copy): can it be left out, shortened, carried by an existing label's tooltip or moved to page help? Plan no paragraph or new info icon by default, and keep essentials visible.
- Apply [pragmatic accessibility](#pragmatic-accessibility). Check
  mobile, touch and keyboard behavior, multilingual text lengths, new-user
  discoverability and efficient repeat use.
- Specify the minimum necessary acceptance criteria and relevant tests. Avoid deciding domain ambiguities through a generic UX rule.
- For a material user-facing feature (a new capability or a substantial change
  to one), check the public homepage feature overview
  (`frontend/src/pages/public/HomePage.tsx` and `home.json`) and the
  [README feature overview](../README.md#main-features).
  Add an acceptance criterion for the overview that needs an update.
  Bug fixes, small refinements, and internal changes can skip this check.
  [#1583](https://github.com/OpenFarmPlanner/planner/issues/1583) · [#1714](https://github.com/OpenFarmPlanner/planner/issues/1714)

**Review outcomes:** `Pass` (already coherent), `Refine` (precise, low-risk issue edit with rationale), or `Needs owner decision` (specific alternatives and trade-offs). Don't add a vague `needs-decision` for normal implementation judgment.

## Backlog audit and queue safety

For a batch audit, read open issues **and their parent epics**, compare with each other and the shipped UI, then check duplicates, contradictions, unjustified controls, missing defaults and cross-screen drift. Prioritize items that will be implemented soon. Record an issue-numbered finding, evidence, proposed change and scope impact for each finding. Update not-yet-started issues only when the intended behavior is already established; otherwise propose alternatives for the owner.

Do **not** change the ordered Work Queue (#1058), check off the owner's manual acceptance, broaden a live implementation PR, merge, deploy or bypass review gates as part of a UX audit. If an issue is already being implemented, coordinate the finding instead of rewriting its contract mid-flight. Keep editorial changes to backlog issues separate from code implementation.

## External heuristics

- Nielsen Norman Group: [Ten usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) (feedback, consistency, prevention, recognition, minimalism, user control).
- Nielsen Norman Group: [Progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/) (advanced functions when needed, without losing discoverability).
