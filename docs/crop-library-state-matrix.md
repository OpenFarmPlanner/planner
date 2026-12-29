# Crop Library State Matrix

Scope: the lifecycle of a private crop (`Crop`) and its link to a public
library entry (`PublicCrop`). This is the checklist behind the tests: every
cell below exists once in `backend/farm/dev_fixtures/library_state_matrix.py`
and is used by the backend matrix tests
(`backend/farm/tests/test_crop_library_state_matrix.py`), the dev seed command
(`python manage.py seed_library_state_matrix`, `DEBUG=True` only, idempotent) and
the Playwright exploration (`frontend/e2e/library-matrix.explore.ts`, a dev
tool, not part of the CI suite). Behaviour itself is described in
[crop-library-architecture.md](./crop-library-architecture.md); trust levels in
[account-trust-levels.md](./account-trust-levels.md).

## Invariants every cell satisfies

1. **One source of truth.** Every offered action succeeds; every rejected
   action is not offered or is disabled with a tooltip. Visibility comes from
   serializer fields computed by the endpoint's own predicate
   (`can_unlink_public_crop` ↔ `unlink-public-crop`, `public_publish_blocked_reason`
   ↔ `publish-public` / `public-sync`), never from a frontend rule.
2. `resolveCropLibraryAction`, the sidebar status icon and the detail badge row
   resolve through the same function and cannot disagree.
3. The crop detail page needs no public endpoint to show its link:
   `source_public_crop_status` and `source_public_crop_title` ship with the crop.
4. A `PublicCrop` status change never changes private values or plans; private
   values change only through pull/sync.
5. Live inheritance is preserved by `_pull_public_crop_fields`.
6. Identity (species, normalized variety) stays unique among published
   entries; one general entry per species.
7. Provenance (`derived_from_public_crop`) survives unlink, removal and species
   relink.
8. Rejections use `api_error_response` with a stable code and show inline in
   their dialog.
9. Disabled controls carry a tooltip.

## Dimensions

| Dimension | Values |
|---|---|
| Private crop kind | general Kultur · Sorte with own values · Sorte inheriting from its Kultur |
| Link kind | one-time import (provenance only, no sync) · not linked · own published entry (`origin_type` stays manual) · imported foreign entry · linked through "Mit diesem Eintrag verknüpfen" (foreign or own) |
| Entry state | published · withdrawn · removed · restored · reverted to an older version · species relinked (with/without variety change) · species rejected · parked relink request |
| Version state | aligned · linked without baseline · library ahead · library ahead but rejected · local changes · local and library changed · local changes after a declined update · proposed values not accepted (partly approved · completely rejected) · accepted value edited since (#3257) |
| Local pins (`library_pinned_fields`) | none · pinned and otherwise aligned · pinned, library ahead in another field · pinned, library changed only the pinned field · pinned plus a local change elsewhere · pinned Sorte inheriting from a pinned Kultur |
| Actor | established account · `new` trust account · API token (queued proposal) · project member without edit rights |
| Actions | publish · link · sync (all pull / all push / all local / mixed) · pull (with/without releasing a pin, with/without keeping a local change) · unpin a field · reject update · unlink · re-link · relink species · remove · restore · revert · withdraw · rename variety · delete crop |

## Cells and expected outcome

`Seeded` cells are built by the fixture and asserted by the matrix test. The
columns are what the crop serializer must report.

| Cell (fixture key) | Entry | Version state | `public_publish_blocked_reason` | `can_unlink` | UI state (resolver) |
|---|---|---|---|---|---|
| `unlinked` | – | – | `null` | no | button "In Bibliothek teilen" |
| `own_published_aligned` | own, published | aligned | `no_local_changes` | no (`crop_link_owned`) | chip "Aktuell" |
| `own_published_local_changes` | own, published | local changes | `null` | no | button "Zur Bibliothek beitragen" |
| `own_published_baseline_withheld` | own, published | linked without baseline (general Kultur whose values differ from the entry its Sorte's publish created) | `update_pending`, `public_update_available` | no | button "Kultur aktualisieren" |
| `own_withdrawn` | own, withdrawn | aligned | `entry_withdrawn`, `can_republish_public_crop` | **yes** | button "Wieder veröffentlichen" |
| `own_removed` | own, removed | aligned | `entry_removed` | **yes** | chip "Eintrag entfernt" |
| `foreign_published_aligned` | foreign, published | aligned | `no_local_changes` | yes | chip "Aktuell" |
| `foreign_published_local_changes` | foreign, published | local changes | `null` | yes | button "Zur Bibliothek beitragen" |
| `foreign_library_ahead` | foreign, published | library ahead | `null`, `public_update_available` | yes | button "Kultur aktualisieren" |
| `foreign_library_ahead_local_changes` | foreign, published | local change in one field, library ahead in another | `null`, `public_update_available` | yes | button "Kultur aktualisieren" (the pull wins; its dialog offers "Nur lokal" per value) |
| `foreign_library_ahead_rejected` | foreign, published | ahead, declined | `null`, `public_update_rejected` | yes | chip "Update abgelehnt" |
| `foreign_withdrawn` | foreign, withdrawn | aligned | `entry_withdrawn` | yes | chip "Eintrag zurückgezogen" |
| `foreign_removed` | foreign, removed | aligned | `entry_removed` | yes | chip "Eintrag entfernt" |
| `foreign_restored` | foreign, published again | aligned | `no_local_changes` | yes | chip "Aktuell" (as if never removed) |
| `new_account_proposal_pending` | foreign, published | local changes + queued proposal | `null`, `public_change_proposal_pending` | yes | chip "Vorschlag in Prüfung" |
| `contribution_partly_accepted` | foreign, published | proposal partly approved: the accepted value raised the version, one value is still different | `values_not_accepted`, `public_not_accepted_count` 1 | yes | chip "1 Wert nicht übernommen" |
| `contribution_rejected` | foreign, published | proposal with two values completely rejected | `values_not_accepted`, `public_not_accepted_count` 2 | yes | chip "2 Werte nicht übernommen" |
| `pinned_aligned` | foreign, published | harvest duration pinned and different, everything else aligned | `no_local_changes` | yes | chip "Aktuell" + chip "1 Feld lokal fixiert" |
| `pinned_library_ahead_other_field` | foreign, published | pinned; library ahead in an unpinned field | `null`, `public_update_available` | yes | button "Kultur aktualisieren" (the pinned field is not in the diff) |
| `pinned_library_changed_pinned_only` | foreign, published | pinned; library changed only the pinned field | `no_local_changes` | yes | chip "Aktuell" (no pull, no notice) |
| `pinned_local_changes` | foreign, published | pinned plus a local change in an unpinned field | `null` | yes | button "Zur Bibliothek beitragen" (sync lists the pinned row preselected "Nur lokal") |
| `pinned_sorte_vs_pinned_kultur` | foreign variety entry, published | Sorte inherits its Kultur's pinned value and pins it against its own entry | `no_local_changes` | yes | chip "Aktuell" + chip "1 Feld lokal fixiert" |

Every cell also reports its `library_pinned_fields` (`[]` outside the pinned
cells). The pinned-Sorte cell's general Kultur is a helper row named
`Matrix-helper …`, so cell counts by name stay exact.

Rules that cut across cells:

- **Unpublished link** (`entry_withdrawn` / `entry_removed`) ranks before every
  push and pull state. `public-sync` (GET/POST) and `publish-public` answer 409
  `public_crop_link_unavailable` with `reason`. Unlink is always allowed here,
  including for the user's own entry.
- **Republish**: the contributor's own withdrawn entry gets a "Wieder veröffentlichen" button (one confirmation, `publish-public`; the confirmation requires "Offizielle Kulturart" when the crop's species is missing or rejected); foreign withdrawn and removed entries never do.
- **Restore** puts a still-linked crop back to its normal state (values are
  untouched); a crop unlinked meanwhile stays unlinked.
- **Pins** never change the case on their own: a difference only in pinned
  fields is "Aktuell", a library change of only a pinned field brings no pull,
  and a pull or push never touches a pinned field. They are released only
  explicitly — the sync's "Bibliothek"/"Meine Kultur" choice, the pull
  dialog's "Bibliothek" choice on a pinned value, "Fixierung lösen" in the form pin's popover, clearing
  the field — or by an unlink. They are set only in the sync ("Nur lokal")
  and in the pull dialog ("Nur lokal" on any differing value).
- **Values a moderator did not accept** (#3232): after a partial approval or a
  complete rejection the `proposalPending` chip disappears. A crop that differs
  from the entry only in values that were not accepted shows the neutral chip
  "{n} Werte nicht übernommen", which opens the sync — never a pull (the
  library did not change those values) and never "Aktuell". Every other local
  difference, including a new value in such a field, brings "Zur Bibliothek
  beitragen" back; a real library update ranks first. Keeping all of them
  "Nur lokal" ends in "Aktuell" with pins. Undoing the approval or reopening
  the rejection leads back to "Vorschlag in Prüfung".
- **Accepted values** (#3257): after a full or partial approval the accepted
  values count as synced. Changing one brings "Zur Bibliothek beitragen", never
  a pull of the value the crop contributed itself; a library change of that or
  any other field still brings the pull. Covered in
  `test_public_crop_not_accepted_values.py`.
- **Rejected species**: a rejected species withdraws/removes the entries under it, which
  the unpublished-link state shows.

## Collapsed combinations

- **Kultur / Sorte with own values / Sorte inheriting**: the link, the entry
  status and the unlink predicate read only `source_public_crop` and the
  entry, never the crop kind. The kinds differ only in *which fields* the
  compare covers, which the sync and inheritance tests
  (`PublicCropFieldSyncApiTest`, `test_crop_inheritance`) already pin. One
  seeded Kultur per state therefore covers all three kinds.
- **Imported vs linked-via-"Mit diesem Eintrag verknüpfen"**: both write the
  same `source_public_crop`/`source_public_version`; only `origin_type`
  differs and no predicate reads it.
- **Restored** and **reverted to an older version**: after a restore the row
  is the published row it was; a revert is an ordinary new version, i.e.
  `library ahead`.
- **Species relinked / rejected / parked**: they change `crop_species`, not
  the link; covered by `PublicCropSpeciesRelinkApiTest`; the crop-side effect
  (notification, group species sync) is unchanged by this matrix.
- **Project member without edit rights**: `CropViewSet` permissions reject the
  write actions before any library logic runs (covered by the project
  permission tests); the read fields above are the same.
- **`new` trust account / API token**: differ only in the queue-vs-live push
  route. One seeded cell (`new_account_proposal_pending`, with an API token
  created for the same account) covers the queued state.

## Open questions

1. **Pull against an unpublished entry via the library page.**
   `public-crops/<id>/import/` still answers a plain 404 for anything not
   published; no crop-side control reaches it any more.
2. **API-token push into a removed entry** follows the same 409 as a session
   push; the token surface itself was not changed.

### Linking an existing culture

| Case | Expected result |
|---|---|
| Unlinked crop, existing public entry | Select entry in publish wizard; compare fields; link without publishing local fields or varieties |
| General import, existing project species | Explain match, compare, explicitly choose one-time copy or link; direct import/new returns 409 rather than creating a second general row |
| One-time import into unlinked existing crop | Apply selected fields in place; retain/set provenance; no sync link, baseline or pins; later library changes produce no update action |
| No matching project crop | One click on Import and link creates a linked crop from library values, without another dialog; an implicit general parent is linked only when newly created |
| Single stable unlinked candidate | Display selected target clearly; no write until explicit confirmation |
| Single unlinked name-only candidate | Preselect it (#2308); no write until explicit confirmation; an explicit new copy stays selectable |
| One species match among name-only suggestions | Preselect the species match (#2308); the user may choose a suggestion instead |
| Tied candidates (two species matches, two name-only suggestions, or a species match linked elsewhere) | Require explicit target selection; name-only suggestions permit explicit new-copy choice |
| All candidates already linked | Preserve links; explain existing update path; never replace or remove a link through one-time copy |
| Unclassified crop matches a translated name/synonym | Suggest target (preselected only as the sole candidate); require explicit confirmation |
| Already-linked target | Retain re-import conflict/update behavior; reject another initial link |
| Multiple candidates | No preselected target unless one species match is decisive; reject links retaining duplicate general rows of one species |
| Entry/local row changed after preview | Refuse stale confirmation; reload comparison; no partial mutation |
| General identity writers | CRUD, initial link/copy, library sync/update, implicit general creation, species assignment and restore serialize on the project row and reject a conflicting active general identity. Busy projects return 409 rather than waiting in reverse library/project lock order. Legacy duplicates remain readable; no canonical row is selected. |
| Legacy numbered import beside a manual general culture | Pulling the occupied library name through public-sync returns 409 crop_name_conflict; both rows, references, pins, history and public data stay unchanged, including on retry. The comparison stays open with decisions intact and a localized inline error. Correction is explicit; cancel writes nothing. |
| Restore after replacement | Undelete and historical restore reject a conflicting general identity atomically, leaving deleted rows and their varieties unchanged. |
| Legacy duplicate generals | Display as general entries; reject rename/delete; expose full delete scope and block confirmation |

Synthetic regressions cover a general Tomato and twelve varieties, explicit
linking, repeated import, project-scoped alias suggestions, stale versions, and
legacy duplicate rename/deletion rollback.

The import browser selects **Import values and link** first for a matched
existing culture. Its comparison offers library values, explicitly shared project
values, and **Nur lokal** (persistently pinned). Default private values and choices
carried over from one-time import remain private; switching modes expires earlier
sharing intent. The comparison lists what will become public and requires the
current contribution consent. Only an account allowed to edit directly can share
here; other accounts can pull or pin without creating a moderation proposal.

Pulls, explicit shares, pins, the link and consent are atomic under the same
version and local snapshot guards. The final normalized values establish the
resulting public-version baseline. Germination pins exclude their compatibility
projection from divergence tracking, while the other unpinned axis still counts.
The browser stays open with its search and filters, shows the linked row and
disables an up-to-date import. Resizing an open comparison also preserves the
browser search, filters and selected entry. Later unpinned changes still enable the existing
update workflow.

For a new culture, the page and picker action explicitly say **Import and link**
before the click. They preview matches in the captured active project and import
directly only when none exist, with the displayed library version and expected
project ID. Repeated clicks share one pending operation. The server rechecks
general and variety matches under its existing project/source locks; a newly
matching unlinked row requires comparison rather than creating a duplicate.
Failures roll back crop creation and its related writes. The linked result is
shown immediately, with the browser's search and filters retained. Unlinking
through the existing action keeps the culture and its imported values.
Explicit one-time copy APIs and existing-culture comparison choices remain
available; a direct new import never publishes project values.

The publish wizard's separate initial-link confirmation retains its private
middle-column behavior. Older link clients that omit sharing fields also publish
nothing. Copy-only import never publishes or creates pins. Invalid selections,
empty shares and overlapping pull/share/pin fields reject the complete request;
valid pins survive later library updates until explicitly released.

### Selecting varieties during import (#1141)

A general library culture with published varieties opens one selection dialog on
both the full library page and project picker. All missing varieties start
selected; select-all has an indeterminate state and excludes already linked
rows. Clearing the selection imports only the parent. A culture without
varieties retains its direct initial import. The **Import varieties** action in
the varieties section also works when the parent is already linked, even when
that parent's ordinary import action is disabled. Fetching this scope is
independent of the browser's search and filters; the browser stays open.

Import previews load in batches of at most eight concurrent read requests. A
failed batch drains before retry is possible; a project switch stops the next
batch. Closing the selection during preview loading also prevents the final
write. The same attempt reuses those previews across comparison steps.
Comparisons reuse the existing target, copy/link, pull/share/private-pin and
consent controls. An explicit contribution consent carries into later comparisons
in the same attempt and is persisted only with a successful complete commit.
In this workflow **Continue** stages a decision without a
write. Only after every selected match has an explicit decision does
`public-crops/<parent>/import-selection/` commit the complete selection in one
transaction. Cancellation before that request writes nothing. A failed request
rolls back crops, companion/package writes, history, explicit public shares and
consent together. Retrying previews the selection again. A lost response may be
retried safely: linked entries are skipped without updating them or creating
another copy. Explicit copy decisions retain their existing snapshot guards.

The server serializes on the project, locks library entries in ID order, checks
that every selected variety belongs to the published parent species, and
validates all local timestamps before applying decisions. Existing variety
comparisons run before parent changes so their original inherited values are
used. Internal species adoption can update sibling timestamps; those changes
must not invalidate another decision from the same transaction. New varieties
are created after resolving the parent. Already linked entries, including an
outdated or privately edited parent, remain untouched. Completion counts report
only entries actually created, linked or copied. A successful commit is reported
even if a later refresh fails; the dialog stays busy through that refresh, and
an abandoned dialog cannot close a subsequently opened selection. Later library varieties always
require a new explicit selection; there is no subscription or automatic import.

The endpoint is session-only, project-scoped and limited to the parent plus
500 explicit variety decisions. If more missing varieties are selected, the dialog
explains the limit and disables confirmation before making any preview request.
The user can add the remaining varieties in a later explicit import. Sharing keeps the existing established-account,
field permission and current contribution-consent checks. This is a single
culture import action, not a general batch-write endpoint. List serializers and
query counts are unchanged.
