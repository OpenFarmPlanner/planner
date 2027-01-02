# Crop Library / Farm Planning Architecture

Date: 2026-07-03 (implementation status reviewed against the code 2026-08-12)
Scope: `backend/`, `frontend/src/`

## Implementation status at a glance

This document describes **shipped behaviour**; where it talks about future
work it says so explicitly (mainly §5, "Deliberately NOT done"). The separate
[public-crop-library-data-model.md](./public-crop-library-data-model.md) is the
opposite: apart from the parts it explicitly marks as shipped, it is a *target
model and migration plan*, not a description of the current schema. When the
two disagree about what exists, this file wins.

| Area | Status |
|---|---|
| `crops` Django app with `CropSpecies` (+ translations) and a moderator-request model | **implemented** |
| Publishing wizard (species mapping, original language, duplicate gate, species proposals) | **implemented** |
| Duplicate detection on `crop_species` + normalized `variety` (cross-language) | **implemented** |
| Advisory name hints for new varieties (composite, spelling, type-name) | **implemented** (#2421), see [Name hints for new varieties](#name-hints-for-new-varieties) |
| Per-language variety trade names (`PublicCropTradeName`): read API, search, duplicate detection, unmoderated editing API with history, revert, reports and throttles | **implemented** (phases 1–2 of [rfc-variety-trade-names.md](./rfc-variety-trade-names.md)); the frontend follows in phase 3 |
| Direct editing of public entries (library moderators only since #2417) + immutable `PublicCropRevision` history + revert | **implemented** |
| Threaded discussions (`PublicCropDiscussionTopic` → `…Comment`, soft delete) | **implemented** |
| Non-destructive lifecycle (`draft`/`published`/`withdrawn`/`removed`) + status events + staff hard delete | **implemented** |
| Moderation surfaces: species proposals, moderator-access requests, restoring removed entries (`/app/public-library-moderation`) | **implemented** |
| Moderator crop-species correction of a published entry ("Andere Kulturart zuordnen", §9) | **implemented** |
| Crop species changes: reviewed split, merge and swap of crop species with a mapped, previewed, atomic and revertible move of the library entries (§10) | **implemented, parts 1–2** (#2762): library side, project notifications, the per-project crop species review with restore point, the automatic application of swaps, successor pointers of withdrawn entries, draft/preview access for moderators' direct-edit tokens, and hiding the input species of a committed merge or swap from new choices (part 2d) |
| Locally pinned fields of a linked crop ("Nur lokal", `Crop.library_pinned_fields`) | **implemented** — see "Locally pinned fields" in §0 |
| Full library workspace at `/app/crop-library` (browse, import, discuss, edit, versions) | **implemented** |
| Curated global plant-family list (`PlantFamily`) referenced by `crop_family` on project and public crops | **implemented** — see "Plant families" below |
| `PublicCropChangeProposal` review workflow | **implemented** — queues contributions from new accounts, protected field-group edits (#2418), and API tokens, reviewed in the contributions queue on the moderation page (see [account-trust-levels.md](./account-trust-levels.md)) |
| Field-level provenance, curation status (`community`/`reviewed`/`curated`) and write protection (`PublicCrop.field_provenance`, inherited species protection, moderator curation dialog & review comparison, #2418) | **implemented** |
| `/api/crop-library/` as the *only* library surface; frontend switched off `/api/public-crops/` | **not done** — see §5 |
| Unauthenticated public `/crops` route | **not done** — see §5 |
| Separate `CropVariety` entity and species→variety attribute inheritance | **not done** — planned in public-crop-library-data-model.md §2 |

### Naming: code/domain term vs. UI label

Throughout this repository the *domain* term is "public Crop Library": it names
the `crops` Django app boundary, the `Public*` models, the `/api/crop-library/`
surface, and the `PublicCropLibraryPage` component. The *user-facing* label,
however, is plain **"Kulturbibliothek"** (German) / **"Crop library"**
(English) — the word "öffentlich"/"public" was dropped from the UI because the
library is the only crop library users navigate to. Legal texts in
`home.json` (privacy policy, terms of service) deliberately keep the explicit
"öffentliche Kulturbibliothek" / "public crop library" wording, because the
public nature of publishing is what those sections describe. Do not rename
code identifiers to match the UI label.

Goal: prepare and evolve the architecture for a public Crop Library
(`/crops`) without splitting the repository unnecessarily. The library is
now treated as a long-lived, community-built knowledge base for crop data.
Users can withdraw their own accidental publications through a non-destructive
status transition; moderation and cleanup use stronger staff-only states.
The collaborative editing model is now direct: public entries have discussion
comments and immutable version history, while the import picker stays optimized
for quickly copying a crop into the active project.

Germination fields (temperature and day ranges, requirements and pre-treatment)
are shared library data, including revision, import, field sync and pinning.
Their contract and planning hints are documented in [Germination](./germination.md).
Temperature pretreatment and germination light requirements are independent
enums, with optional stratification day/temperature endpoints. Their pins
also protect against indirect overwrites through the deprecated composite
`germination_types` list; unpinned axes can still sync independently.

Typed [crop-specific properties](./crop-specific-properties.md) are stored in
record-local JSON dictionaries validated against a shared versioned registry.
General entries and varieties own their values independently; publication,
import, sync, pins and history use the existing explicit workflows.

## 0. Product and legal model

The public Crop Library follows an open-data model:

- Published crop data becomes part of a shared knowledge base intended to
  persist beyond the contributing user's project or account.
- Contributors may take their own publications back out of the library when a
  publication was accidental or needs correction. Withdrawal is
  non-destructive: the entry disappears from discovery, but attribution,
  license evidence, import lineage, and already-imported project copies remain
  intact. The UI frames own entries as "Aus Bibliothek zurückziehen" without a
  moderation reason, while moderator removals of other entries keep "Aus
  Bibliothek entfernen" with the required reason.
- Moderator removal is reserved for exceptional cases such as test data,
  duplicates, unlawful content, personal data in a published record, spam,
  obvious abuse, or another moderation decision. It is also non-destructive.
- Farm-specific planning decisions are not library data and are neither
  published nor served by the public API. The seed safety margin
  (`sowing_calculation_safety_percent` and its direct/pre-cultivation
  variants) is the concrete case: it depends on the farm's germination
  expectations, seeding technique and risk appetite, not on the crop, so
  publishing leaves it in the project crop and importing never overwrites
  it. The shared `CropForm`/`SeedingSection` and `CropSeedDetails` hide
  the field entirely in the public-library variant (`showSeedSafetyMargin`),
  and keep it for project crops. See "Private project data that remains
  private" in
  [`public-crop-library-data-model.md`](public-crop-library-data-model.md).
- Public entries can be edited directly by logged-in users. Each edit is
  immediately published as the current public version and records an immutable
  `PublicCropRevision` snapshot with author, timestamp, changed fields,
  old/new values where they are displayable, and its origin (API token,
  declared agent).
- The public entry identity is anchored to its linked `CropSpecies`:
  `PublicCrop.name` and `name_normalized` are derived compatibility fields
  resolved from `crop_species.canonical_name(original_language_code)` — the
  species' canonical, non-regional name in the entry's original language
  (never a private synonym or regional display override, #2404). `name` can
  never be set independently through the wiki-style edit payload or
  `relink-species` — the API rejects manipulated requests that try to send an
  arbitrary `name`, and the UI shows it as static, read-only context in the
  shared crop form. Publishing a general entry or variety under an existing
  species derives `name` from that species while leaving the private project
  crop's name untouched; renaming a `CropSpecies` (or approving a pending
  species) propagates the canonical name to all linked published and draft
  entries (bumping version and recording an `updated` revision on published
  rows, leaving historical withdrawn/removed entries untouched until restored
  or republished). `variety` (`Sorte`) is the one exception: an admin editing
  a public entry may correct the variety name (typo fixes) through the same
  edit payload as any other editable field. The identity uniqueness invariant
  from publish time still applies — `update_public_crop_directly()`
  rejects a rename that would collide with another published entry for the
  same species/name (`find_public_crop_identity_conflict()`, 409
  `public_crop_variety_conflict`). Because imported project crops are
  linked by a stable `source_public_crop` foreign key rather than by name,
  a variety rename or species-name update propagates through the existing
  re-import/update model (`import_public_crop_into_project()`) exactly like
  any other field edit: the linked project crop picks it up only on an
  explicit update/re-import, or the confirm-required conflict dialog if it
  has local edits (the 409 response there also flags `variety_changed` so the
  frontend can call the identity change out explicitly instead of blending it
  into a generic warning). Private project crop names are never silently
  overwritten.
- Initial imports first check project identities and unclassified name/alias
  suggestions. A name-only match is preselected only as the sole candidate
  and still requires explicit confirmation in single import, variety selection,
  publish/link, API and MCP; it never silently links or merges rows. As a
  deliberate exception in the bulk-import preview only (#2841), a single
  unlinked unclassified candidate whose normalized name equals an unambiguous
  official name of the entry's published species (and whose differing own values
  can all be kept locally) is ready without an extra review step; the grower
  still confirms the import with **Import**. An explicit new-copy
  choice can use a free name ("Paprika (2)"). Importing a variety leaves out
  its general crop when that name belongs to another general culture.
- Library sync, initial link/copy and library updates use the same project
  identity lock and general-name conflict recognition as ordinary editing.
  Sync validates the prospective name/variety before companion or crop writes.
  Taking a library name already held by another active general culture returns
  HTTP 409 `crop_name_conflict`, preserving both cultures and their references.
  Only that recognized constraint is translated after the transaction rolls
  back; unrelated integrity errors remain errors. Public revisions/proposals,
  private revisions, companions, pins and source metadata commit or roll back
  together. No automatic rename, merge or deletion repairs legacy numbered copies.
- A rejected sync stays open with its selected values and a localized inline
  error. Name conflicts retain the comparison and allow correction or cancel;
  only `stale_public_crop_version` reloads the differences for a fresh decision.
- Nothing about that model is automatic, but it is no longer invisible.
  `CropSerializer.public_update_available` is true when the linked entry's
  `version` moved past the copy's `source_public_version` **and**
  `public_crop_update_changes()` finds an actual compared-field difference — a
  translation-only bump, or a value the copy already matches, is not a pending
  update (nothing to review, nothing to disable the push over). The **library
  itself must have changed** one of the differing fields since that version
  (`is_library_update()`, #3232): each differing value is compared with the
  entry's `PublicCropRevision` at `source_public_version`, so a value only the
  copy changed never reads as an update, such as the rejected part of the
  user's own contribution after the accepted part raised the version. Without
  a synced version or its revision, nothing can be told apart and every
  difference counts, as before. The bulk update, the library page and the
  import endpoint use the same rule.
  **Accepted values count as synced** (#3257): an approval does not move the
  copy's `source_public_version`, so the revision at that version is read with
  the values of the copy's own contributions (`source_crop`) that a moderator
  accepted after it was written, fully or per field group, completed as the
  approval writes them (germination list, upper sowing depth, neighbour and
  note languages). Editing such a value is then an own change to contribute,
  not an update that would take the contributed value back. A later library
  change of the field, a return to the earlier value included, is an update,
  and so is every field the copy did not contribute. Nothing is stored and the
  version stays, so other fields and other projects are unaffected. The
  overlay is part of the one baseline (`synced_snapshot`), which the pull
  dialog's "changed locally" and pinned changes and the bulk update's
  classification read too. It applies only to a copy with changes of its own
  (`is_modified_from_source`). The compared
  set comes from `CROP_COPY_FIELDS`. On a species-linked Sorte it excludes
  `crop_family` / `nutrient_demand` (they live on the species entry). A pull
  applies that same set, including variety renames shown in the preview.
  Display colour is project-local and excluded from publishing, importing,
  linking and sync. An imported general crop owns a base colour and an
  imported variety can inherit it.
  Fields the user pinned locally (`Crop.library_pinned_fields`, see "Locally
  pinned fields" below) drop out of this set as well. A Kultur compared with a
  species-level entry adds the virtual field `companions`, its good and bad
  neighbours, including all saved note languages (`COMPANIONS_FIELD`; rules in
  [crop-companions.md](./crop-companions.md#crop-library)).
  `GET /api/crops/<id>/public-update/` returns that diff and is read-only:
  confirming in the dialog calls `public-crops/<id>/import/` with
  `mode=update` and `target_crop_id=<crop.id>`, so the private crop page,
  batch-import row update and the library page share one import/update path
  while always validating and writing against the exact reviewed crop (other
  crops linked to the same entry stay untouched). `target_crop_id` must belong
  to the active project and be linked to that entry (400
  `target_crop_not_linked`); omitting `target_crop_id` for an update is a
  deprecated compatibility shim that only succeeds when exactly one project
  crop is linked and answers 409 `multiple_linked_crops` otherwise.
- **Bulk-updating selected project crops from the library (#2466, #2604).** In
  multi-selection mode on My crops, "Aus Bibliothek übernehmen (N)" /
  "Take from library (N)" (the single-crop pull label) counts unique selected linked crops/varieties
  with actionable incoming updates (`resolveCropLibraryAction` → `pullUpdate`,
  not disabled) and opens one compact batch confirmation dialog backed by the
  session-only endpoints `POST /api/crops/bulk-library-update/preview/`
  (read-only, constant query count) and `POST /api/crops/bulk-library-update/`
  (`farm/services/public_crop_bulk_update.py`). Logical field groups
  (ranges such as `sowing_depth`, `germination_days`, `stratification_*`,
  `cultivation`, `seed_rate`, `seeding_requirement`, and `companions`) are
  classified per crop against the trusted `PublicCropRevision` baseline at
  `source_public_version` into safe updates, safe fills of genuinely missing
  effective values (never equating an empty variety override with an empty
  effective value, never silently restoring intentionally cleared fields, and
  never silently deleting values removed in the library), protected local pins
  (always preserved and never unpinned by bulk apply), and unpinned conflicts
  (including any differing values lacking a trusted baseline). A Sorte value
  that is only inherited from its Kultur, with an empty trusted baseline, counts
  as locally unchanged, so an incoming library value is a safe fill (the
  details mark the old value as inherited). `library_removed` requires a
  trusted baseline that had a value: a local value the library never had (empty
  baseline and entry) is a local-only difference that is neither listed nor
  pulled, so taking library values can never clear it; without a baseline it
  stays a `missing_baseline` conflict that keeps the local value. The
  single-crop pull dialog applies the inherited-value rule to its
  `locally_changed` flags (`public_update_local_changes`); it has no
  library-removed classification and lists other differing values explicitly
  with both values. General crops
  update before varieties so live inheritance picks up parent changes without
  double-applying or freezing variety overrides. When conflicts exist, the user
  chooses **Keep local values** (default, without auto-pinning, publishing, or
  advancing `source_public_version` past unresolved incoming changes),
  **Take library values** (unpinned conflicts only), or **Decide individually**
  per crop and group (`take_library`, `keep_local`, `keep_local_and_pin`). A
  signed preview token and row locks guard against concurrent local or library
  edits (`409 bulk_library_update_stale_preview`), per-crop identity/lifecycle
  conflicts isolate via savepoints, writes record one grouped `BatchOperation`
  (`source="public_library_bulk_update"`, selectively undoable via project
  history), and the workflow never mutates public entries, proposals, or links.
- **The preview counts the crops the current choice changes (#3366).** A crop
  counts when a value is written (`writes_library_value` per group, pins
  included, or through its updated general crop); moving only the synced version
  on does not, and such a crop is reported `skipped` (`blocked`, `kept_local`
  or `unchanged`). The result names kept values and every skipped crop once.
- **Out-of-range library values are not pullable (#1252).** An older entry
  may still hold a number the crop ranges (`farm/crop_number_ranges.py`)
  refuse. Every pull (single update, field-by-field sync, bulk update) skips
  that field and keeps the project's value; all other fields and crops still
  pull, and the copy stays "modified" because the field still differs. The
  previews mark the field with `pull_blocked_reason:
  "library_value_out_of_range"`, the bulk result lists it per crop in
  `blocked_fields` (`library_pull_blocked_reason`). The bulk preview's
  safe update and safe fill counts leave out a group whose every field is
  skipped, and such a conflict does not count as something the update would
  apply (#3236). Importing such an entry
  as a new crop is refused with a field error.
- **A library name that is taken is not pullable (#3515).** An imported copy
  is renamed ("... (2)") when its name and variety exist already, so the sync
  preview marks the name (or variety) row with `pull_blocked_reason:
  "crop_variety_conflict"` or `"crop_name_conflict"`; the row preselects
  nothing and the other fields can be synced. Such a name also does not leave
  the copy "modified" after a sync.
- The library page's "Im Projekt aktualisieren" button is disabled when there
  is nothing to pull. `PublicCropSerializer.project_import_status` carries
  `is_up_to_date`, computed by `is_project_crop_up_to_date()` — the same
  predicate `import_public_crop_into_project()` uses to decide its `unchanged`
  outcome, so the button state and the endpoint can never disagree. A locally
  modified copy with values worth contributing is deliberately *not* up to
  date: re-importing it raises the confirm-required conflict, which is a real
  choice to offer. A modified copy that matches the entry again, or differs
  only in values a moderator did not accept (case 4b below), is up to date. The
  field comparison behind it runs against the general-crop index the serializer
  builds once per page, and not at all for pristine copies at their entry's
  `version` — `test_public_crops_list_query_count` pins that it stays
  one query per page rather than one per imported copy. The library page
  replaces its row from the response of an edit, a version revert or a
  status change, so `PublicCropViewSet._public_crop_response` re-attaches
  the project-import prefetch those write paths lose when the service
  returns a freshly locked row — otherwise the button would fall back to
  its "import" label until the next list reload.
- **Sync link vs. provenance.** `Crop.source_public_crop` (with
  `source_public_version` and `rejected_public_version`) is the *sync link*
  everything in this update model reads. `is_modified_from_source` belongs to
  both: `Crop.save()` sets it on the first tracked edit of a crop that is
  linked *or* derived from an entry, and an unlink keeps it, so provenance
  readers can still tell the library's values from the user's own. Where a
  crop came from is recorded separately in
  `Crop.derived_from_public_crop` (FK, `SET_NULL`, read-only in the API):
  `Crop.save()` fills it from the first sync link a row gets (import, link,
  form autofill), and migration `0109_crop_derived_from_public_crop`
  backfilled it for every crop linked at the time. Provenance readers use it —
  `CropSerializer.description_language_code` (reads `Crop.notes_language_code`
  stored on import, pull, publish, or sync push — never derived from the
  entry's `original_language_code`, #3069) and the engagement dashboard's
  imported/self-entered split — so values taken from the library stay
  attributed as CC BY-SA data after an unlink. `origin_type` is independent of
  both and never reset.
- **Removing a library link ("Verknüpfung aufheben").** `POST
  /api/crops/<id>/unlink-public-crop/` (`unlink_crop_from_public_entry()`,
  same permission as editing the crop) clears only the sync link fields above
  (`is_modified_from_source` stays) and the locally pinned fields, which mean
  nothing without a link;
  no crop value, no provenance, no `origin_type` and nothing in the public
  library changes, and linked Sorten keep their own links (live inheritance
  runs over `crop_species`, not the link). It is a normal `Crop.save()`, so the
  project history records it and the existing restore puts the link back
  (`restore_crop_from_revision` restores the two library FKs from the
  snapshot's `_id` keys while the entry still exists). Errors:
  `crop_not_linked` (no sync link) and `crop_link_owned` (the linked entry is
  *published* by this user — withdrawing it is the path there, and an unlinked
  copy would collide with the user's own entry on its next publish; once that
  entry is withdrawn or removed the collision risk is gone and the unlink is
  allowed). One predicate, `resolve_public_crop_unlink_block()`, backs both the
  endpoint and the serializer fields `can_unlink_public_crop` /
  `unlink_public_crop_blocked_reason`; the UI offers "Verknüpfung aufheben" in
  the crop's ⋮ menu exactly when `can_unlink_public_crop` is true
  (`canUnlinkPublicCrop` reads only that flag), behind a
  confirmation that lists what stays ("Verknüpfte Sorten bleiben verknüpft."
  only when the Kultur has linked Sorten). The dialog names the entry from
  `source_public_crop_title`, and shows a backend rejection inline. Afterwards the crop resolves to
  case 1 ("In Bibliothek teilen"), the "Importiert" badge stays, and the
  wizard offers the duplicate's "Mit diesem Eintrag verknüpfen" again. A farm
  that deliberately keeps only *some* of its own values does not need to
  unlink: it pins those fields ("Locally pinned fields" below) and stays
  synced in all others.
- This link is recorded on **publish**, not only on import.
  `publish_crop_to_public_library` calls `link_local_crop_to_owned_public_entry`
  for the published crop, setting `source_public_crop` /
  `source_public_version` without ever flipping `origin_type` to `imported` —
  the row stays the user's own and the "Importiert" chip must not appear.
  `_apply_public_crop_update` therefore also pops `origin_type` from the pull
  payload. The published (or pushed) row always gets the entry's version as
  its baseline on create, update and republish. A newly published variety uses
  its parent's existing library entry when the parent is linked. The API
  checks that species under the project lock and returns
  `linked_parent_species_mismatch` for a different selection. The wizard can
  link an unlinked parent to an existing general entry, without showing a
  comparison (deliberate exception, #2707, to "choose each value when linking"
  and "pin only in the sync dialogs"; the explicit link and sync dialogs keep
  theirs). The decision comes from `buildKeepOwnValuesSelection`: an empty
  field takes the library value, a field with a value is pinned locally, and a
  field that cannot be pinned (the crop name, ...) is left out of
  `pull_fields` and `pin_fields`, so an existing project value is never
  replaced. `cultivation_type` and `cultivation_types` stay a pair. The
  versioned preview is still loaded for the stale-version check. The dialog
  shows the species field, then the duplicate warning or name hints, then the
  link sentence. If the species has no general library entry,
  `ensure_general_public_crop()` creates one from the private parent's own
  values and links that parent. Legacy varieties with no private parent still
  supply the species-level values themselves. The private parent link, field
  decisions and variety publication commit together.

  The general-crop wizard sends its selected varieties in the same publish
  request. A stale version, duplicate or failed selected variety rolls back
  the general entry and the entire selection. The response distinguishes
  newly published varieties, varieties linked to existing entries, and
  proposals queued for review. New accounts and API tokens queue new entries
  through the regular review flow. A variety in a co-published set can be
  approved once its general entry is published. An explicit parent decision
  on a queued variety is rechecked and applied on approval.
  A parent that is already linked is only checked for its link and a still
  usable general entry of the same crop species, so a newer entry version or a
  later save of the parent crop does not block the approval. A parent that
  still has to be linked is checked against the reviewed entry version and
  save time. Any failed parent check — whether an unlinked parent awaiting
  confirmation, a missing or unlinked parent crop, an unavailable parent entry
  or a species mismatch — is reported as `parent_changed` in the review and
  left to single review by bulk approval (#2846). In single review, the
  moderator can confirm an unlinked parent's current state
  (`review_against_current`), and the link then uses the current entry version.
  Any other failed parent check answers `409` (`variety_parent_changed`,
  `linked_parent_entry_unavailable`, `linked_parent_species_mismatch`), which
  the moderation page explains and reloads the queue for; if the parent changes
  concurrently during bulk approval, the apply step still skips the proposal as
  `stale` (#2789).

  Migration
  `0103_link_published_crops_to_owned_entries` backfills the link for
  entries published before this change (skipping rows already linked or
  imported), taking the entry's current `version` as the new baseline.
  Migration `0110_repair_implicit_general_kultur_links` repairs what the
  earlier unconditional general-Kultur link and 0103 left behind: it removes
  a non-imported general Kultur's link to a general entry whose
  `source_project_crop` is another row, and clears the baseline of a general
  Kultur linked to its own general entry when stored data proves the values
  never matched since the link (baseline is the entry's current version, the
  values differ, and the row has neither an `updated_at` nor a history
  revision after that version was created). Anything it cannot decide from
  stored data stays unchanged.
- **One control carries all of this.** The crop detail badge row has a single
  `CropLibraryActionButton` (next to the "Importiert" badge) whose label,
  colour, enabled state and target follow the context — it replaced the header
  overflow entry, a standalone "Update verfügbar" banner, a sync marker chip
  and the separate state badges. Local changes have no badge of their own: the
  push button of case 3/4 is what shows them.
  `resolveCropLibraryAction` decides, first match wins (every state carries a
  tooltip, on hover and on keyboard focus):
  1. **not linked** -> button "In Bibliothek teilen", up arrow, opens
     the publishing wizard.
  1a. **crop species change waiting for review** (`library_species_review`,
     §10 "Project review") -> button "Kulturart prüfen", blue, down arrow,
     opens the project's crop species review. Ranked before a withdrawn entry
     because a split withdraws entries it replaces, and before every push and
     pull case because an update cannot settle the species.
  1b. **linked entry replaced by a crop species change**
     (`source_public_crop_replaced_by`, §10 "Successor pointer") -> neutral
     status chip "Eintrag ersetzt" (link-off icon) whose tooltip names the
     successors ("Der Eintrag wurde in Kopfsalat und Römersalat aufgeteilt.")
     and that the link can be removed. It takes the place of "Eintrag entfernt"
     once the project has decided in the review; while the crop still waits
     there, 1a wins.
  1c. **linked entry withdrawn or removed** (`public_publish_blocked_reason`
     `entry_withdrawn` / `entry_removed`, with `source_public_crop_status`) ->
     no push/pull button, only a neutral status chip "Eintrag zurückgezogen" /
     "Eintrag entfernt" (link-off icon) whose tooltip says the entry is no longer in the
     library and the link can be removed or the entry restored. The link is
     kept because withdrawal and removal are restorable; after a restore the
     crop resolves normally again, and a crop unlinked meanwhile stays
     unlinked. Ranked before every push and pull case. The one exception is a
     contributor's **own withdrawn** entry (`can_republish_public_crop`, the same
     `can_republish_withdrawn_entry()` predicate the publish guard uses): there
     the chip is replaced by the button "Wieder veröffentlichen", which asks for
     one confirmation and calls `publish-public` (the single push path), bringing
     the entry back as published. The confirmation (`RepublishPublicCropDialog`)
     first runs `publish-public/preview/` without a species: when its
     `blocking_reasons` contain `missing_crop_species` or
     `crop_species_unavailable` (the crop has no species, or its species was
     rejected meanwhile — rejecting a species also withdraws its entries, see
     `remove_public_crops_for_rejected_species`), the dialog shows the required
     "Offizielle Kulturart" picker and keeps the confirm button disabled until a
     species is chosen or proposed. It keeps the entry's own original language
     (`source_public_crop_original_language`) rather than the UI's current
     language, which could otherwise retag an entry published in one language
     while the contributor now browses in another. A removed entry is a
     moderation decision and is never republishable by its contributor. Like
     every other frozen/disabled state in this row, it disables (with the
     species-pending tooltip) while `public_crop_species_pending` is true. The backend backs this:
     `public-sync` (GET and POST) and `publish-public` answer 409
     `public_crop_link_unavailable` (with `reason`) for such a link — except
     `publish-public` for the contributor's own withdrawn entry (§8). Status
     changes of a `PublicCrop` never modify the private crop.
  2. **`public_update_available`** (an undecided pending version) -> button
     "Kultur aktualisieren", blue, down arrow (pull), opens the pull diff/apply
     dialog. Wins over any push offer.
  2b. **`public_update_rejected`** -> no button at all, only a neutral
     "Update abgelehnt" status chip (`crop-detail-library-status`, sync-disabled
     icon). Declining is a decision the UI has to respect, so the action
     disappears until the facts change: because the rejection is stored as the
     public *version* number, the pull button of case 2 comes back on its own
     the moment the entry changes into a version the user never decided on, and
     an identical re-publish (same version, or a bump with no compared-field
     change) does not bring it back. The chip stays clickable and reopens the
     same diff, so a change of mind never needs another public edit. It is
     ranked above the push cases deliberately: pushing a declined copy would
     silently undo the very change the user declined.
  2c. **own proposal under review** (`public_change_proposal_pending` while a
     push would otherwise be offered) -> no button, only a neutral
     "Vorschlag in Prüfung" status chip (clock icon), tooltip "Deine Änderungen
     an der Kulturbibliothek warten auf Freigabe." A contributor whose edits go
     to the `PublicCropChangeProposal` queue (see
     [account-trust-levels.md](./account-trust-levels.md)) still differs from
     the entry after a sync — the proposal is not a new version — so without
     this state the badge row would offer the same push again. The serializer
     flag is true when the requesting user has a pending `edit` proposal for
     the crop's linked or owned entry, resolved with one query per response
     (only when a row on the page is linked at all). Once a moderator applies
     the proposal the crop resolves to case 5 on its own (the values now
     match); a complete or partial rejection leads to case 4b. Values that were
     not accepted do not count as newer local changes of a later proposal.
  3./4. **linked with local changes** (`public_publish_blocked_reason` is
     `null` — the `update_pending` reason always coincides with case 2 and
     `update_rejected` with case 2b, which also catches an imported foreign
     copy whose decline leaves the reason `null`) -> button "Zur Bibliothek
     beitragen", green, up arrow (push),
     opens the wizard, which for any connected crop (own entry or a foreign
     one it was imported from or linked to) is the field-by-field sync
     "Mit Kulturbibliothek abgleichen" (§7, "Field-by-field sync"). Own entry
     vs a foreign one is the same direct-update path, so the label does not
     distinguish them.
  4b. **only values a moderator did not accept are left**
     (`public_publish_blocked_reason` `values_not_accepted`, #3232) -> no
     button, only a neutral status chip "{n} Werte nicht übernommen"
     (`public_not_accepted_count`, minus icon in the crop list). It opens the
     sync of case 3/4. The rule lives in `public_crop_sync_state.py` and needs
     no stored state: the crop's own contributions (`source_crop`) to the
     linked entry are read newest first, and the first one that contains a
     field settles it. The value counts as not accepted when that contribution
     was rejected as a whole or in the field's group, the crop still holds
     exactly the proposed value and the library a different one. A newer
     pending, accepted or directly published contribution of the field replaces
     the decision; withdrawn, closed and merged ones do not. Every other
     unpinned difference is a new local change and brings case 3/4 back, so
     editing one of the values does too. A value that *was* accepted counts as
     synced (#3257, above), so editing it also leads to case 3/4, not to a
     pull. Undoing an approval or reopening a
     rejection returns the contribution to pending, i.e. case 2c. Lists load
     the baselines and the decisions once per page (`LibrarySyncIndex`).
     Like `no_local_changes`, the reason is a hint for the UI: proposing a
     value again stays possible through `public-sync` and `publish-public`.
  5. **linked, nothing pending, nothing to contribute** -> not a button but a
     plain "Aktuell" status chip (`crop-detail-library-status`), tooltip
     "Diese Kultur entspricht dem aktuellen Stand in der Kulturbibliothek."
     There is no action, so no dialog opens. Differences in locally pinned
     fields do not count: a crop that differs only there is case 5, and the
     tooltip adds "Lokal fixiert: {fields}." A second chip "{n} Felder lokal
     fixiert" (violet, pin icon, `CropLibraryPinnedChip`) sits next to the
     status and lists the fields in its tooltip ("Diese Werte gelten nur für
     deinen Betrieb und werden bei Updates der Kulturbibliothek nicht
     überschrieben: {fields}."); each pinned value in the detail itself
     carries its own pin (see *Read view* under "Locally pinned fields"). The crop list deliberately
     shows no pin: its status icon (`CropLibraryStatusIcon`) says whether a
     crop needs an action, and a pinned field is a decision already made, so
     a synced crop with pins shows the plain check like any other, and neither
     its label nor its tooltip mentions the pins.

  A crop species still under moderation (`public_crop_species_pending`) freezes
  cases 2-4b as a disabled button with the existing "Vorschlag in Prüfung"
  tooltip (cases 2b and 4b as an inert, non-clickable chip carrying the same tooltip);
  the `CropSpeciesPendingChip` stays in the row as the explanation.

  **The crop list shows the same state per row.** `CropLibraryStatusIcon` is
  the compact form of the button: an 18px circle in a fixed-width column
  after the name and before the "(N)" count of every row in the private crop
  list (`CropDetail` passes it through `CropHierarchyRow`'s `statusAdornment`;
  the public library list does not). It sits on the right rather than before
  the name so its position depends on neither tree depth nor name length, and
  the name stays the row's first scan point.
  It resolves through the same `resolveCropLibraryAction` — list rows have no
  `usePublicCropUpdate` controller, so the pull flags come from the crop
  itself via `readCropLibrarySyncFlags`, which the controller also uses — and
  `resolveCropLibraryStatusVisual` maps the result to a look: dashed circle
  (not linked), blue down arrow (pull), orange up arrow (push), grey
  sync-disabled (declined), grey minus (values not accepted), a bare green check (in sync — no filled circle, so
  synced rows stay quiet) and a brown clock for any state frozen by a species
  under moderation. Tooltips are the button's tooltips. Clicking opens the
  same dialog as the button; both dialogs act on the selected crop, so the
  icon of another row selects that row first and opens the dialog once the
  selection has landed. The "Aktuell" and moderation states are inert, the
  latter still focusable so its tooltip is reachable by keyboard. The icon
  stops click propagation, so it never also triggers the row's selection. A
  Kultur header without its own entry keeps an empty slot of the same width,
  so the counts stay aligned. The list
  endpoint needs nothing extra for this: `CropViewSet` serves the list with
  the same `CropSerializer`, and
  `test_crops_list_carries_library_status_fields` pins that every row carries
  the library fields at the unchanged query count.
  The phone list (`CropMobileSelectorDialog`, #3362) shows the same circle at
  the right edge of each row with a crop of its own, also while selecting
  several crops. There it only shows the state: a tap anywhere in the row
  selects the crop, and the tooltip text is part of the row's accessible name.
- Declining a public change is a third, explicit outcome next to applying and
  cancelling. `POST /api/crops/<id>/public-update/reject/` stores
  `Crop.rejected_public_version` and touches no library-sourced field, so the
  notice disappears for exactly that version while the local copy stays as it
  was. Because the decision is a *version number* rather than a flag, a later
  public edit produces a version the user never decided on and the notice comes
  back on its own; taking an update over (`build_project_crop_payload`)
  clears the rejection again. Cancelling remains the "no decision" path — the
  notice returns on the next visit.
- The diff stays reachable after a decision: `build_public_crop_update_status()`
  is still built for a rejected version, and case 2b's "Update abgelehnt" chip
  reopens the same dialog (with the "already declined" hint and a disabled
  "Ablehnen" button). Reachable, but no longer offered as an open action — that
  is the whole difference between "Ablehnen" and "Abbrechen" in the dialog:
  cancelling stores nothing and leaves the "Kultur aktualisieren" button
  standing, declining stores `rejected_public_version` and retires it.
- **Field-by-field sync resolves every difference in one step.** The push
  dialog does not push "all differences" any more: `GET
  /api/crops/<id>/public-sync/?public_crop_id=` lists every compared field that
  differs (the same set as the pull diff: `CROP_COPY_FIELDS` minus
  `crop_family` / `nutrient_demand` on a species-linked
  Sorte, `variety` and `name` included — except `variety` against a general
  (species-level) entry, where a linked Sorte, e.g. after a
  `publish_as_general` publish, differs by granularity, not by an edit
  (`_sync_compared_fields`); multilingual `notes` as one field)
  with a `pushable` flag, and `POST` applies the user's per-field choice via
  `sync_crop_with_public_entry()`: `pull_fields` take the entry's values
  locally, `push_fields` write the crop's effective values
  (`build_public_crop_payload`, restricted to exactly those fields) into the
  entry through `update_public_crop_directly()` — the wiki-style edit path,
  which records a revision naming only those fields. A moderated contributor's
  push becomes one `edit` `PublicCropChangeProposal` instead (case 2c). Pulling
  and pushing run in one transaction under a row lock on the entry, guarded by
  `base_version` (409 `stale_public_crop_version` if the entry moved since the
  preview). Afterwards the baseline is the entry's resulting version and
  `is_modified_from_source` is whatever difference is left, so a fully
  decided live sync resolves to case 5. Choosing "Aus Bibliothek" for every
  field pushes nothing and creates no public version. This also repairs crops
  linked before the sync existed, with no migration.
  **Empty local values only take the library's value.** A field the crop
  holds no effective value for (`is_unset_crop_value`: nothing, blank or
  whitespace-only text, the unit placeholder, an empty list or object) is
  neither shared nor kept locally: pushing it would clear the library's
  value, pinning it would keep nothing. The preview reports it with
  `pushable: false` / `push_blocked_reason: "empty"` and `pinnable: false` /
  `pin_blocked_reason: "empty"`; `POST` rejects it under `push_fields` (400
  `public_crop_sync_field_empty`) or `pin_fields` (400
  `library_pin_field_empty`), each with `fields`. The row stays in the dialog
  with "Bibliothek" chosen, "Meine Kultur" and "Nur lokal" disabled under one
  tooltip ("…Um einen Wert in der Kulturbibliothek zu entfernen, bearbeite den
  Eintrag direkt."), and the bulk buttons leave it on the library side. The
  frontend's `isEmptyPublicValue` follows the same definition. Removing a
  library value is an edit of the entry itself, never a side effect of a sync.
  `name` is never pushable (fixed after publication); `variety` only for the
  entry's publisher or a library admin and never through the queue
  (`public_crop_pushable_sync_fields`; `update_public_crop_directly` takes
  `allow_variety_rename` for the publisher). The endpoint is session-only, like
  `link-public-crop` (not in `CropViewSet.api_token_actions`).
- **Resolving an initial import link.** The import browser uses the existing
  field sync for explicit take/share/pin choices when linking an existing crop.
  `link-public-crop` accepts optional `push_fields` only alongside an explicit
  `pull_fields` decision, `base_version` and `expected_updated_at`. The same
  project, entry and crop locks protect the entire change. Direct contribution
  permissions and current library terms apply; a contributor who requires
  moderation cannot share through this initial-link action and may still pull
  or pin. No proposal is created here. Consent and all data/revision writes
  roll back together. Private defaults, canceled sharing intent and copy-only
  choices never become implicit publication. The normalized resulting values
  and public version form the baseline, including compatibility-derived fields.
  A final crop revision records this completed baseline after normalization and
  any public edit, so restoring the link restores its resolved status and pins.
  See [the initial-link matrix](./crop-library-state-matrix.md#linking-an-existing-culture).
- **Direct new linked imports.** Both library surfaces preview matches before
  importing. With no match, their explicitly labeled Import and link action
  creates the linked culture in one operation, without a method dialog or
  separate confirmation. Existing matches keep the comparison and copy/link
  choice. The displayed public version, captured active-project ID and existing
  atomic project/source locks protect the import; the server also rejects a
  stale unlinked variety match. Repeated clicks are ignored while pending.
  Search, filters and the open browser survive success, and the entry becomes
  linked and up to date. If the subsequent status refresh fails, the imported
  culture, selection and search stay visible; retrying the refresh does not
  repeat the import, including when a retry also fails. Definitive removal or
  access loss instead accepts the refreshed catalog and clears the unavailable
  library selection; the imported project culture is retained. No project values are
  published. Unlinking retains the
  culture, while explicit copy APIs retain their existing behavior.
- **Reproducible local import acceptance data.** The guarded
  `seed_library_import_acceptance` management command supports
  `--include-resolution` to add a third isolated project alongside the existing
  once/link cases. Each has one culture, twelve varieties and twelve plans;
  the resolution case provides a local harvest duration to explicitly share,
  a library growth duration to take and private notes to pin. Use an established
  local session account and a disposable local library entry. The command
  changes no contribution permissions, consent or library values, and repeated
  applies preserve existing fixtures and manual edits. Follow the existing
  [local test-data handoff](./work-execution-queue.md#local-test-data-handoff):
  preview with `DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1`, `--username`,
  `--public-crop-id`, `--database-name` matching the actual local database and
  `--include-resolution`; review the target before adding `--apply`. Cloud
  validation uses isolated data and does not prepare the user's localhost.
  Add `--include-direct-import` for an extra empty project and use a published
  general Carrot entry to verify one-click import, the active link and unlink
  without deletion. The existing link project is the matching-Carrot control,
  where the comparison still opens. Preview before applying with the actual
  local user, entry ID and database name; this option can be combined with
  `--include-resolution`. Repeated runs keep prior manual imports and edits,
  so they do not reset an already used direct-import project to empty. The guard
  accepts the application’s fixed SQLite concurrency options; other connection
  options and PostgreSQL routing overrides remain unsupported.
  Add `--include-name-conflicts` for separate unclassified picker/page targets
  and a `legacy-sync` project with both an unclassified manual general culture
  and a numbered linked copy. The former require an explicit existing target;
  taking the library name in the latter must return a conflict with both rows
  unchanged. These scenarios have twelve private varieties and twelve plan
  references, preserve manual edits on repeat, and never repair legacy data.
- **Pulling never breaks live inheritance.** `_pull_public_crop_fields()` (used
  by the link's and the sync's pull) writes a raw value only when the entry's
  value differs from the crop's *effective* one. A Sorte that inherits a field
  from its general Kultur, and whose library value equals that inherited
  value, keeps inheriting instead of gaining a frozen local override.
- **Growth durations (#3500).** See
  [growth durations of an entry](#growth-durations-of-an-entry-3500).
- **Locally pinned fields ("Nur lokal").** A linked crop can keep single
  values locally on purpose — a growing or harvest duration, a yield or a
  spacing that differs because of climate or altitude — while every other
  field stays synced with the library. This replaced the earlier rule that the
  update model has no "linked but intentionally different" state (the only
  way out used to be removing the whole link).
  - *Data.* `Crop.library_pinned_fields` is a JSON list of model field names
    (names only, never values; migration `0117_crop_library_pinned_fields`).
    Only compared fields can be pinned (`LIBRARY_PINNABLE_FIELDS`:
    `CROP_COPY_FIELDS` minus `name` and `variety`, plus
    `companions` on a Kultur), and the
    species-invariant `crop_family` / `nutrient_demand` never on a Sorte
    linked to its Kultur (`forces_species_invariant_inheritance`); a general
    Kultur and a free-text Sorte may pin them (`library_pinnable_fields()`).
    `rotation_break_years` is not a compared field and cannot be pinned at
    all. The backend validates every write (`validate_library_pinned_fields`,
    400 `library_pin_requires_link` / `library_pin_field_not_allowed` /
    `library_pin_field_empty`, each with `fields`). The crop serializer adds
    read-only `library_pinnable_fields` (empty while unlinked) and
    `library_pinned_values` — the entry's current value per pinned field,
    read from the already `select_related` entry, so the list endpoints keep
    their query count.
  - *Diffs.* `_compared_public_update_fields()` drops pinned fields, and with
    it every reader built on it: `public_crop_field_changes` /
    `public_crop_update_changes`, `has_pending_public_crop_update`,
    `is_project_crop_up_to_date`, `resolve_public_publish_block`,
    `_owned_entry_is_locally_modified`, `build_public_crop_update_status` and
    `_sync_compared_fields`. `Crop._flag_source_divergence` ignores edits of
    pinned fields, so `is_modified_from_source` keeps meaning "unpinned local
    changes" (and `description_language_code` treats pinned `notes` as the
    user's own text). Consequences: a crop that differs only in pinned fields
    is case 5; a library change of only a pinned field brings no pull and no
    notice (the baseline stays where it was, which is harmless because the
    comparison ignores the field); case 2 is triggered by unpinned fields only.
  - *Pull.* An apply (`import/` with `mode=update`, `_apply_public_crop_update`)
    never overwrites a pinned field. `unpin_fields` releases named pins first
    (400 `library_unpin_field_not_pinned` for a field that is not pinned); the
    release is part of the same, history-recorded save.
    *Reviewing the update ("Nur lokal").* Case 2 ranks before the push, so a
    crop with an unpinned local change whose library entry moved on never
    reaches the sync dialog — the pull is its only way to pin. The pull dialog
    (`PublicCropUpdateDialog`, from "Kultur aktualisieren", the crop library
    and "Aktualisieren" in the bulk-import preview; it fills the screen below
    the `sm` breakpoint, #3451) therefore reviews the
    update with the presentation of the sync dialog: the shared
    `PublicCropSyncPanel` with two columns, "Bibliothek" (blue) and "Nur
    lokal" (violet), the column shortcuts "Alle aus Bibliothek" / "Alle nur
    lokal", and the crop form's labels, units and number format. Sharing is
    deliberately not offered (`allowShare={false}`): the newer library version
    is reviewed first, and sharing stays in the sync dialog afterwards. One
    list holds every entry of `changes` (a local edit, a value only the
    library changed, or one both sides changed) and every entry of
    `pinned_changes`; the renamed-variety notice and the hint for a declined
    version stay above it. Each entry of `changes` carries `locally_changed`
    (the copy differs from the entry's baseline revision as well as from the
    entry now; without a baseline revision every differing field of a modified
    copy counts; the dialog's summary needs it), `pinnable` and, when it is
    not, `pin_blocked_reason` (the sync preview's `identity` / `species_invariant` /
    `empty` / `own_names`, from `library_pin_blocked_reason()`; the frontend never derives it).
    `pinnable` is true for every differing field the crop may pin that holds
    a value (`public_update_keepable_fields`). `can_keep_local` (a locally
    changed, pinnable field) is deprecated: the dialog no longer reads it; it
    stays for clients of the earlier dialog and can go once no open tab of the
    previous frontend and no API or MCP integration reads it.
    *Preselection* (`publicCropUpdateChoices.ts`): the library value, except
    when it is empty or the field is already pinned — then the project value
    ("Nur lokal"), so confirming alone never replaces a value with an empty
    one — or a moderator did not accept the project's value (`not_accepted`,
    marked as in the sync, see §7). A field that cannot be pinned, or has no project value, stays on the
    library side with the "Nur lokal" option disabled and the sync dialog's
    reason as tooltip. Choosing "Nur lokal" on a field that is not pinned yet
    sends it as `pin_fields`; choosing "Bibliothek" on a pinned field sends
    it as `unpin_fields`; a pinned field left on "Nur lokal" sends nothing.
    The summary replaces the old warning box ("4 Werte werden in deine Kultur
    übernommen, davon ersetzen 3 deine eigenen Werte. 1 Wert bleibt nur
    lokal."): "own" are the library values chosen for a locally changed or
    pinned field. "Übernehmen" keeps the primary colour; "Abbrechen" and
    "Ablehnen" are unchanged, and opening or closing stores nothing. With
    every value on "Nur lokal" the apply keeps all project values, pins them
    and still records the version as reviewed (no pending update is left).
    `import/` with `mode=update` takes `pin_fields` for any differing,
    pinnable field with a project value of the pending update (400
    `library_pin_field_not_in_update` for any other field, an already pinned
    one included; `library_pin_field_not_allowed` / `library_pin_field_empty`
    from the general pin rule come first) and `base_version`, the entry
    version the dialog showed: the apply runs in one transaction under a row
    lock on the entry and is refused with 409 `stale_public_crop_version` when
    the entry moved on, so no decision is applied to values the user has not
    seen. `cultivation_types` and the deprecated single `cultivation_type` are
    two rows with independent choices; `_align_cultivation_type` keeps the
    stored pair consistent after a mixed decision: the list is authoritative,
    a single type it does not contain follows its first entry, a single type
    derived from a kept list is pinned with it, and a kept single type that
    the library's list excludes is released. A decision that keeps neither
    stores the library's values untouched.
    `GET public-update/` adds `pinned_changes` — pinned fields whose library
    value moved between the copy's baseline revision and now
    (`previous_public_value` → `public_value`), and only those: the pin is not
    a notice. Without a baseline revision nothing is listed. There is
    deliberately no other hint when a pinned field's library value changes;
    the value is only shown passively (the pin's tooltip in the form and in
    the read view).
  - *Push.* `build_public_crop_payload` drops pinned fields, so no publish,
    republish, owned-entry update or moderated proposal shares them. In the
    sync, a pinned field is shared only when the decision names it under
    `push_fields`, which releases the pin in the same step (see below) — a
    value is never shared while it is pinned.
  - *Sync.* `GET public-sync/` lists pinned fields too (`pinned: true`), with
    `pinnable` (a pinnable field with a local value) and, when it is not,
    `pin_blocked_reason` (`identity` for `name`/`variety`,
    `species_invariant` on a linked Sorte, `empty` without a local value,
    `own_names` for a crop with only own pest names —
    `library_pin_blocked_reason()`, the one rule the panel's "Nur lokal"
    column and its tooltips read; the frontend never derives it). `POST`
    checks `pin_fields` against the same rule first (400
    `library_pin_field_not_allowed` with `fields`) and takes them as a third
    list `pin_fields` next to `pull_fields` / `push_fields`, in the same
    transaction and under the same `base_version` check. The resulting pins are
    *(previous pins − pull − push) ∪ pin_fields*: choosing "Bibliothek" or
    "Meine Kultur" for a pinned row is the explicit release, and pins the
    decision does not name stay. A field in two lists is rejected. A pin
    change is saved through `Crop.save()`, so it is a normal, visible history
    entry. The sync links the crop to the entry before that save, so pins
    also hold on a crop syncing with its own entry it was not linked to yet.
    The panel shows every value in the crop form's units and the UI locale
    (`formatPublicCropValueInFormUnits`: distances in cm, decimal comma in
    German, translated choice values).
  - *Form.* Pinning happens only in the sync dialogs (the sync and the
    pull); the form only shows a pin and lets the user release it, to keep
    the form quiet. An unpinned field renders exactly as on an unlinked crop:
    no pin, no helper line. A pinned field gets a violet border and a filled
    pin at its end (`libraryFieldPinProps.tsx`, `LibraryPinButton`), with no
    helper line; the pin's tooltip and accessible name carry the library
    value ("Lokal fixiert. Bibliothek: {Wert}."). Clicking or tapping the pin
    never releases it directly — touch has no hover and a stray tap must not
    undo a decision — but opens a small popover ("Lokal fixiert",
    "Bibliothek: {Wert}", text button "Fixierung lösen", keyboard-focusable,
    closed with Escape). The release changes the form state only and takes
    effect with "Speichern"; afterwards the normal sync logic counts the field
    as a local change or as in sync again. A pinned field whose value equals
    the library value again stays pinned. Inherited fields of a Sorte
    (`inherited_fields`) never show a pin, and their green marking is
    unchanged. One form control can stand for several model fields (the
    cultivation picker covers `cultivation_types` and `cultivation_type`
    together). A pin on a field the form clears is dropped on save. Unlinked
    crops show no pin at all.
  - *Read view.* The crop detail (read mode of the crops page) marks each
    pinned value with the same filled pin in the "local" colour right after
    the value, e.g. after "35 Tage" (`LibraryPinIndicator`, laid out by
    `ValueWithLibraryPin`; for `notes` the pin sits next to the section
    heading). It follows the form's rule (`isLibraryFieldPinned`: a pinned
    field with a value, on a linked crop) and reads the library value from the
    same `library_pinned_values`, formatted by the same helper, so the detail
    makes no extra request. The pin is passive: tooltip and accessible name
    are the form's "Lokal fixiert. Bibliothek: {Wert}.", it is
    keyboard-focusable so the tooltip opens on focus, and a tap opens the
    tooltip on touch; there is no popover and no release here. Unpinned values
    render exactly as before, and the green own-value marking of a Sorte is
    unchanged — the pin only adds to it, with no background of its own.
  - *Lifecycle.* `Crop.save()` normalizes the list on every save
    (`normalize_library_pinned_fields`): it is empty without a sync link,
    and a pinned field whose *effective* value is cleared loses its pin
    ("Leeren löst die Fixierung"). Unlink clears the list explicitly.
    Restoring a crop revision restores the list with the link (a snapshot from
    before this feature restores no pins; one whose link cannot be restored
    keeps none).
  - *Inheritance.* A Sorte that inherits a field from a Kultur that pins it
    simply inherits the pinned value. Pins are per row and never reach
    another row's link: a Sorte linked to its own variety entry compares
    that inherited value against its entry like any other value, so it is
    offered a push or pull for it. To keep it, the Sorte pins the field
    itself; because an inherited value still counts as a value, the pin holds
    while the Sorte keeps inheriting (no raw override is written). If the
    Kultur later clears the field, the Sorte's pin is dropped on its next save.
- `CropSerializer.public_publish_blocked_reason` reports why a *push* is not on
  offer: `update_pending` / `update_rejected` (the library is ahead — the
  button shows case 2 instead), `values_not_accepted` (only values a moderator
  did not accept differ — case 4b) and `no_local_changes` (aligned copy with
  nothing to contribute — case 5). The lock is not only cosmetic:
  `publish_crop_to_public_library()` raises `PublicCropUpdateBlockedError`
  (409 `public_crop_update_blocked`) for the two divergence cases before the
  quality gate runs. A push becomes available again once the copy is aligned
  with the current public version *and* carries local edits made after that.
  The comparison behind `no_local_changes` runs over the Sorte's *effective*
  fields (`_resolved_copy_fields` / `public_crop_update_changes`), but leaves
  out every field the Sorte only inherits from its general Kultur while its
  variety entry leaves it unset (`variety_fields_left_to_general_entry`), so
  an inherited value is never mistaken for a local override to push. The
  serializer threads the per-project general-Kultur index in, so the check
  adds no query per row.
- **Inherited private values are no variety data** (#2417). A value a
  species-linked Sorte only inherits from the project's general Kultur is a
  project default, not a property of the variety. `build_public_crop_payload`
  leaves such fields out of a variety entry, so a new publication leaves them
  unset and the library resolves them through the general entry, which a
  first publication builds from the Kultur (#953); an update keeps the entry's
  own values. Six Sorten inheriting one Kultur therefore publish no six
  identical override sets, and later edits of the Kultur raise no pending
  contribution on them. Two exceptions: a required value (growth and harvest
  duration, harvest window, standing time) that an *existing* general entry
  lacks stays on the variety so the entry remains complete, and a field the
  user names explicitly in a sync push (`push_fields`, the `explicit_fields`
  of the payload) is shared on purpose. The sync preview keeps showing an
  inherited value that differs from a value the variety entry sets itself,
  marked `local_inherited` ("von der Kultur übernommen"); the panel never
  preselects sharing it.
- **Contributor sources follow the published payload** (#2706).
  `contributed_provenance_groups_for_publication()` derives the contributed
  field-group list from the same `build_public_crop_payload()` rules (omitting
  species-invariant fields, inherited fields unless a new general entry is
  created alongside the variety or an existing general entry lacks a required
  value, and locally pinned fields), and `build_publishing_check_result()`
  returns it as `contributed_provenance_groups` on `publish-public/preview/`.
  Both `CropsPublishingWizardDialog` and `RepublishPublicCropDialog` use that
  list (merged with any inline required-field values entered in the dialog) for
  the "Gilt für" / "Applies to" chips and main-source expansion so absent
  groups are not offered and no assigned citation is silently dropped. Queued
  new-entry publications (`_queue_new_crop_publication`) and direct republishes
  filter `proposed_provenance` to the same contributed groups so moderators
  never see sources for values outside the contribution. Sync push and link
  push stay unchanged because they already scope sources to their explicit
  `push_fields`.
- The publishing wizard's comparison covers `variety` too. Before the Sorte
  became editable it was left out as immutable, which meant publishing an
  update could rename the public entry without the change ever appearing in
  the "Änderungen vor der Veröffentlichung" table. It is skipped only for a
  species-level publish, where the backend forces an empty variety anyway.
- The comparison resolves inheritance before diffing: `buildPublicCropUpdatePayload`
  overlays `effective_values` for every field in `inherited_fields`, so a Sorte
  that only inherits e.g. `harvest_duration_days` from its general Kultur is not
  shown as clearing the public value (`privateValue` "Nicht angegeben"). The
  server-side payload resolves the same fields through `resolve_crop_field`,
  except the inherited values of a species-linked Sorte, which stay with the
  general entry (see above).
- Only library moderators use the direct editor (`PUT`/`PATCH
  /api/public-crops/{id}/`, explicit change proposals; #2417). The library
  page keeps the **Bearbeiten** button visible but disabled for everyone else,
  with the tooltip "Nur Moderatoren können Bibliothekseinträge direkt
  bearbeiten."; the editor's primary action reads **Bibliothek aktualisieren**.
  Ordinary users contribute from their own crops ("Meine Kulturen"): the crop's
  library action reads **Aus Bibliothek übernehmen** for a pull and **Zur
  Bibliothek beitragen** for a push, so taking and contributing values are
  never confused. Server rule: see
  [account-trust-levels.md](./account-trust-levels.md#the-direct-library-editor-is-moderator-only).
- Reverting a public entry restores an older snapshot as a new version.
  Only a moderator restores live; anyone else's restore goes to moderation first. The approval checks
  the version the proposal was based on before appending a restore revision.
- Public crop data is intended to be reusable through the app, future
  public APIs, future downloads/exports, and external open-source or
  commercial projects.
- Contributions are licensed under Creative Commons
  Attribution-ShareAlike 4.0 International (CC BY-SA 4.0). The license is
  suitable here because it allows copying, adaptation, redistribution, and
  commercial use while preserving attribution and share-alike conditions.
- A user's first publication must be a conscious act: the UI explains the
  persistence and license terms, and the backend records acceptance as
  `DocumentConsent.DOCUMENT_PUBLIC_LIBRARY`. This contribution consent is
  separate from the global Terms consent so it can be versioned and audited
  without blocking users who never publish.

Moderation uses non-destructive state transitions (`draft`, `published`,
`withdrawn`, `removed`) over hard deletes, so attribution, license evidence,
import lineage, and revision history remain auditable where legally
permissible. Hard delete is intentionally exceptional and only available to
administrators when no imports, source-project provenance, or other
dependencies remain.

Structured discussions use `PublicCropDiscussionTopic` as a crop-owned
container and `PublicCropDiscussionComment` for both top-level contributions
and replies. A nullable self-referencing `parent` preserves the exact reply
target while the frontend renders a real reply tree with capped visual
indentation, so deep discussions keep their logical parent chain without
shrinking the content column indefinitely.
The topic overview is activity-oriented: the API returns topics ordered by the
newest comment activity and includes the comment count, latest activity time,
latest comment preview, and optional revision reference needed for the compact
discussion list without per-topic comment fetches.
Topics may reference an immutable `PublicCropRevision`, so the version being
discussed remains stable when newer revisions are created. Comments use soft
deletion (`deleted_at`/`deleted_by`) and retain their row and replies; the API
never returns the body of a deleted comment and the UI shows a placeholder
naming who removed it. Only the author may edit a comment — moderators, staff
and superusers included get `403 comment_owner_required` on someone else's
comment. Authors may soft-delete their replies (the body is cleared) and may
delete the root discussion post only while no visible, non-deleted replies
remain. Public-library moderators (staff, superusers, or the crop-species
moderation permission) may remove someone else's comment, including root posts
with visible replies, through the same DELETE endpoint; a moderation removal
keeps the original text in the database for review. Each comment carries
`can_edit`, `can_delete` (author actions) and `can_moderate` (moderator removal
of a foreign comment), and the UI offers actions from these flags only; the
service is `farm/services/public_discussions.py`. Discussion topics with no
visible comments are hidden from the normal topic overview so users do not see
threads made only of deletion placeholders. Edits keep the original author and
creation timestamp and record `edited_at`. Existing pre-topic comments are
grouped per crop by migration 0081 into an `Allgemeine Diskussion` topic
without changing their authors, timestamps, text, or chronological order.


### Prepared changes from moderator tokens (#2931)

Owner decision of 2026-12-22: changes a moderator sends through an API token
(or MCP with that token) are only **prepared**; they go live once a moderator
confirms them in the app, ideally all at once. Browser editing stays live, and
only a superuser's `library_direct_edit` token (#1650) still writes live.

- **Who prepares.** `ProjectApiToken.prepares_library_changes()`: a `write` or
  `delete` token with `library_prepare_changes` (moderators and superusers)
  or a moderator's legacy `library_direct_edit` token (#2761), an active
  owner who is still a moderator, and an expiry within 365 days of creation
  (`library_prepare_changes`, #3161) or seven days for a legacy
  `library_direct_edit` token (#2761). `farm.crops.moderation.prepared_change_token(request)`
  routes the entry editor (`PUT`/`PATCH`, `relink-species`) to
  `farm/services/change_packages.py`. Any other token keeps its own path; the
  option and the superuser's direct option exclude each other.
- **Packages.** `PublicCropChangePackage` groups the open changes of one
  token (one `open` package per token, a unique constraint). Its changes are
  ordinary `PublicCropChangeProposal` rows with `package` set: an `edit`
  (submitted through `submit_edit_proposal`, consolidated per entry with a
  package-scoped dedupe key) or a `species_correction` (kind new in #2931,
  `proposed_data._species_correction` with the target species, an optional
  variety and the note). A prepared change never merges with an ordinary
  contribution. The package keeps the token's name and prefix, so deleting
  the token (`api_token` → `NULL`) leaves the package readable.
- **Limits.** Prepared changes count against
  `PUBLIC_CROP_MAX_PREPARED_CHANGES_PER_USER` (200 open changes per account,
  `429 prepared_change_limit_exceeded`) instead of the ordinary limit of 20.
- **Confirming.** The contributions queue lists one row per package above the
  ordinary contributions (`GET /api/public-crops/change-packages/`, session
  moderators only; `GET .../pending-change-proposals/?without_packages=1` omits
  packaged changes from the ordinary list). *Review all* opens the bulk review
  of #2394 for the package: old and new values with their sources, and for a
  species correction the old and new crop species and the resulting entry
  name. Single changes can be deselected; *Confirm all* applies the rest in
  server batches of 50, the last one with `complete_package`; a batch naming
  a package whose items are not all changes of that package is refused
  (`400 complete_package_mismatch`). The #2394 rules
  stay: each item is reviewed again under row locks in its own savepoint;
  conflicts, outdated changes, possible duplicates and open questions are left
  with their reason. For packaged changes, a reviewed or curated group blocks
  like a protected one (`protected`), and a species correction that also
  changes the variety is left as `identity_change`. Each needs a decision of
  its own in the single review.
- **Species corrections** are validated with the preparer's rights when they
  are prepared and confirmed through `relink_public_crop_species` with the
  confirming moderator's rights and the entry's current version, after checking
  that the entry's species, variety, name and status still equal the prepared
  base (otherwise `conflict`). The result equals the browser's relink.
- **Completion.** A package closes as soon as none of its changes waits
  (`change_packages.settle_packages`, run after every bulk batch and after
  each single approval, rejection, withdrawal, undone or reopened rejection
  and the contributor's withdrawal of the entry; a package left unsettled is
  closed the same way when its token prepares its next change):
  `confirmed` when any of its changes went live, otherwise `empty`, and its
  notifications are marked read. The token's next change then starts a new
  package. While a change waits — one left or deselected in *Confirm all*, or
  one the token sent while a moderator was reviewing — the package stays
  open: the token's new changes join it and the moderators' notification
  shows the remaining count. A rejection undone or reopened after it closed
  the package puts the change back in the package's queue row and marks the
  notification unread again with the waiting count; the package itself stays
  closed. Settling runs after the decision's transaction commits
  (`transaction.on_commit`), so it never takes the package lock while the
  request still holds entry and proposal locks; submitting locks the entry
  before the package. A package whose preparer's account was deleted gets no
  notification again. The preparer can discard
  the remaining changes in one step (`POST .../change-packages/{id}/discard/`,
  `discarded`); confirmed changes stay.
- **Notifications.** One `crop_library_change_package` notification per
  package and moderator, updated in place as the package grows; none for the
  preparer. Decisions on a packaged change notify the preparer only when
  another moderator decides it individually, never for *Confirm all* or the
  preparer's own decision. A package that closes or is discarded marks its
  notifications read. Without a public display name the preparer is shown
  like the queue row's author (`library.anonymousAuthor`), never by account
  name.
- **Version history.** The confirmed version is authored by the confirming
  moderator and records `origin_api`, the token prefix and `prepared_by` (the
  preparer), shown to moderators only. Confirmed changes are not listed in the
  live-contributions feed as directly published.
- **Personal data.** Account deletion clears the preparer from packages and
  the token name; the data export lists the account's packages; the
  `cleanup_history` command purges packages left without any change after a
  day ([account-deletion.md](./account-deletion.md)).

### Anonymous pseudonyms and author badges

Attribution is opt-in (`PublicProfile.public_display_name`). Authors without a
public name are not all collapsed into one "Anonym": each gets a number scoped
to **one** discussion topic, assigned in order of their first comment there
(the topic starter is always number 1, deleted comments keep their slot so
numbers never shift). The version history does the same per library entry, in
order of the author's first revision. The API exposes this as
`created_by_anonymous_number` (int, or null when a public name is set) on
comments, topics (the starter, always 1 if anonymous) and revisions, next to
the unchanged `created_by_label`; the frontend renders "Anonym 2" /
"Anonymous 2" and falls back to the plain label without a number. The numbers
are computed once per topic or entry in `farm/services/public_pseudonyms.py`
and handed to the serializer through its context, so lists cost no extra query
per row.

Data minimisation is the reason for the per-thread scope: a global or
per-crop number would let readers link one person's contributions across
topics and entries, so no user id or other stable identifier leaves the API.
Comments also carry `is_own` (always false for visitors) and
`is_topic_starter`; the UI shows a "Du" or "Themenstarter" chip ("Du" wins,
the opening post itself gets none). Signed-in authors without a public name
see a notice above the comment fields with an inline field to set one through
the account endpoint; posting anonymously stays allowed. Public names starting
with "Anonym"/"Anonymous" (case-insensitive) are rejected as reserved so they
cannot be mistaken for a pseudonym.

**Moderation area (#3159).** Inside the crop-library moderation area,
moderator *browser sessions* (`crops.permissions.is_moderator_browser_session`)
see anonymous contributors under their stable account ID with a `#` prefix
(`Anonym #412` / `Anonymous #412`, via the shared frontend helper
`formatModeratedContributorLabel`) and deleted accounts as `Gelöschtes Konto` /
`Deleted account`, so moderators can recognize contributions from the same
account without lifting anonymity (no username, email or legal name, and no
account link). The `#` distinguishes this stable number from the per-topic or
per-entry `Anonym 2` pseudonyms above, which stay unchanged. It applies to
contributors in the queue, review dialog, merge candidates, bulk approval,
directly published contributions, crop species proposals, the moderator message
thread, and the contributor trust list/dialog; moderator labels stay unchanged.
`contributor_id` (proposals), `proposed_by_id` (crop species, omitted entirely
outside moderator browser sessions), `contributor.id` (merge candidates and
live contributions), and `author_id` on contributor entries in the moderator
message thread are strictly omitted/null for non-moderators, visitors, project
views, API tokens, crop-library tokens and MCP connections (#2750).

**Moderation team & internal notes (#3166).** Applying for or accepting a
moderator role requires a team name (max 255 characters, separate from the
public display name) and at least one supported moderation language, stored in
`PublicLibraryModeratorProfile` (and temporarily on
`PublicLibraryModeratorRequest` while pending; cleared on rejection, role end or
account deletion). Moderators manage both in account settings and see their team
in the *Contributors* tab (available to every moderator) via the session-only
`GET /api/public-library/moderators/team/` endpoint (`user_id`, `name`,
`languages`, `is_admin` — never emails, usernames, invitations or role history).
Admins keep their existing *Moderators* card enhanced with team name and
languages. Internal notes on contributions live in their own table
(`PublicCropChangeProposalInternalNote`), accessed strictly through moderator
browser-session endpoints (`/api/public-crops/contribution-notes/<id>/` and
`.../<note_id>/`), with `internal_note_count` annotated on the session queue
only.

**Unsaved text in the contribution dialogs (#3390).** A typed note, question or
reply is never kept hidden and never dropped without asking. **Cancel** below the
field discards it after a confirmation (an empty field closes at once). In the
review dialog, approving, rejecting and reopening ask first while a note is
unsaved or a message unsent; the feedback text and field decisions do not count,
the decision uses them. The contributor's dialog asks before it is closed or left
for another entry or contribution, and ignores clicks beside it while a reply is
unsent. A refused save or send keeps the field open with its text while writing
is still allowed. Browser Back and reloading the page do not ask.

**A failed decision (#3510).** When approving or rejecting fails with a network
or server error, the review dialog stays open with the feedback and field
decisions and shows the error itself, above its buttons. A contribution changed
meanwhile reloads the review; one already decided (`proposal_not_pending`, also
the answer to a retry whose first response was lost) closes the dialog and
reloads the queue.

**Keyboard focus (#3391).** Where the focused control of these dialogs
disappears, focus moves on: after deleting an internal note to the next own
note's delete button, else the previous one, else the add button; after
canceling or sending a question or reply, and after marking a reply as done, to
the button that opens the field, else the section heading
(`useFocusAfterUpdate.ts`). Focus the user has moved meanwhile stays.

Discussion records and public revisions (`PublicCropRevision`) do not
touch project-owned `Crop` rows. Editing or reverting a public entry changes
only the shared public-library row; projects that already imported an entry
continue using their private copied snapshot until a future explicit
update/merge flow is built.

The public crop-library page treats URL state as the source of truth for
navigable selections (`cropId`, `tab`, `discussionId`). When users return
through the main navigation to the bare library route, the last valid
crop-library view state is restored from local storage and written back into
the URL; explicit URLs always override that saved state. Temporary UI state
such as drafts, edit forms, and reply targets is intentionally not restored.

Official `CropSpecies` rows are global master data and remain moderated. Users
may propose missing species from the publishing wizard, but proposed species
stay out of the official list until a public-library moderator approves them.
Approving a proposal promotes that same `CropSpecies` row to `published`;
rejecting it keeps an auditable rejected proposal.

`CropSpecies` also carries optional reference metadata for the official
suggestion list: `scientific_name`, optional `eppo_code` + `eppo_source_url`,
botanical `family`, and a list of broad `categories` such as `vegetable`. These
fields belong to the moderated species identity. They are not copied into every
variety row. `CropSpecies.family` is still free text (a botanical name), not a
reference to the plant-family list below; the crop's own `crop_family`
reference is what rotation reads.

`CropSpecies.eppo_code` (#2467, schema-only migration `crops.0022_crop_species_eppo_code`)
stores an optional 5–6 character uppercase alphanumeric EPPO taxon code
(indexed, **not unique**: crop species represent use forms while EPPO codes are
taxonomic, so e.g. `Schlangengurke` and `Einlegegurke` may share `CUMSA`, and
the code is never used as an identity or merge key). Setting an `eppo_code`
requires a structurally valid matching `https://gd.eppo.int/taxon/<CODE>`
`eppo_source_url`; the server validates structure only and never fetches
external URLs. Clearing `eppo_code` clears or allows a blank `eppo_source_url`.
EPPO fields are editable only by moderators through the `CropSpecies` API
(including `CropLibraryApiToken` bound to a moderator/admin), never by ordinary
users. The UI has one editor for shared species data, `CropSpeciesEditDialog`
("Kulturart bearbeiten", #2660, #2709): EPPO code, the species' Latin name
(`scientific_name`, labelled "Lateinischer Name der Kulturart" so it is not
confused with the entry's own Latin name), and every language from
`SUPPORTED_LANGUAGES` in the shared row layout (`SpeciesLanguageFieldRow`,
current UI language first, remaining languages in shared order). Existing
stored names stay read-only text (renaming remains out of scope), while
missing languages show an editable name field alongside a synonym field that
stays disabled with visible helper text until a name is entered; clearing a
newly entered name while synonyms remain blocks saving with an inline error at
that name field instead of dropping the synonyms. No language is mandatory in
this dialog, so changing only EPPO code or Latin name sends no translations
and omitted languages create no empty translations. It is opened from the
identity box of "Öffentliche Kultur bearbeiten" (only when the entry has a
linked species; the box shows the code read-only, or "Kein EPPO-Code
hinterlegt") and from the "Kulturarten" section of the moderation page. It
loads the species with `GET /api/crop-species/<id>/` when it opens, saves
separately from the entry with a `PATCH` that carries only the changed fields,
and warns that a change applies to all entries and varieties of the species.
On `PUT`/`PATCH`, `CropSpeciesViewSet` checks newly added or changed
translation `common_name` values against other published species in the same
language (same spelling in another language is allowed; unchanged stored names
are skipped so existing data never blocks an unrelated save) and rejects
conflicts with `409 duplicate_species_translation` naming the conflicting
species per language so the dialog shows localized inline errors while keeping
the moderator's other input. Adding a translation runs
`sync_public_crop_names_for_species` on save so linked library entries pick up
the new canonical name. Moderators never type the source URL: the client
derives `eppo_source_url` as `https://gd.eppo.int/taxon/<CODE>` (cleared with
the code), the species approval dialog works the same way, and a "In der
EPPO-Datenbank prüfen" link lets the moderator check the code, because the
server validates the format only.
The code is exposed read-only on `PublicCropSerializer`,
`crops.serializers.CropSerializer`, and project `CropSerializer` (for exports),
rendered read-only in public crop library details next to the scientific name
with a canonical `https://gd.eppo.int/taxon/<CODE>` link and in
`CropSpeciesPicker` / moderation tables, and intentionally omitted from project
crop details ("Meine Kulturen"). Both public crop library search and species
search match `eppo_code` using the same search-folding rules as the plant-health
catalogue (`normalize_search_text`). Crop spreadsheet exports (CSV/XLSX/ODS),
JSON exports, and project tabular exports include a read-only EPPO code column
derived from `crop.crop_species.eppo_code` (blank when unlinked or unset), and
crop import cleanly ignores that column without errors or warnings.

**Flagged species groups (Sammelarten, #2781).** Moderators can mark a
published `CropSpecies` whose `scientific_name` is a plain binomial (genus +
epithet without `subsp.`/`var.`/`f.`/`cv.`/parenthetical group; hybrid `×`
preserved, at most one group per binomial) with `is_species_group = True` via
`CropSpeciesEditDialog` or a moderator-bound `CropLibraryApiToken`. Membership
is derived dynamically by matching binomial keys across published species (e.g.
*Solanum lycopersicum* covers *Solanum lycopersicum var. cerasiforme*);
unflagged species never form groups. `CropSpeciesSerializer` exposes
`is_species_group`, `can_be_species_group`, and `species_group` (group ID,
localized name, member count including the group itself; the flagged group
itself also carries `member_names`, the covered species in the request
language without itself and retired species), and
`PublicCropSerializer` exposes `crop_species_group` read-only. Editing a
species' `scientific_name` in `CropSpeciesEditDialog` warns before saving when
the change moves the species into, out of, or between flagged groups. New
library publications exclude flagged species groups from the picker
(`?exclude_species_groups=true`) and reject them server-side with
`species_group_not_publishable` (existing entries on flagged species remain
unaffected until withdrawn). Removing `is_species_group` is strictly
session-only in the web UI (`GET /api/crop-species/{id}/unflag-preview/`,
`POST /api/crop-species/{id}/unflag/`; API tokens receive `403`, and direct
`PATCH` to `false` returns `400`), previews every affected library entry and
privacy-safe project relation summary, splits dependent relations across member
species/crops atomically, and records a `CropSpeciesRevision`.

Crop species display names are language- and region-aware at the API boundary.
The canonical German translation is standard Germany terminology; Austria and
Switzerland are explicit regional overrides on `CropSpeciesTranslation`, while
free synonyms are search/matching aliases only. Project-scoped requests resolve
the active `Project.region` from the normal project context (`X-Project-Id` /
`request.active_project`) and pass it through shared display helpers, so Gantt,
planning, crop detail, public-library and import surfaces render the same
name without frontend-specific region logic.

Those synonyms are the crop library's answer to regional naming: searching
`Erdapfel`, `Karfiol` or `Porree` resolves to the official `Kartoffel`,
`Blumenkohl`/`Karfiol` and `Lauch` species instead of offering to create a
second one. The database is the only source of these names. A fresh database
receives the initial German (AT/DE/CH) list from the frozen bootstrap snapshot
(`crops/migrations/data/species_bootstrap_v1.json`) via migration
`0014_crop_species_search_aliases`; from then on moderators curate it in the
"Kulturarten" section of `/app/public-library-moderation` (button "Kulturart
bearbeiten", the shared species dialog below), which PATCHes
`translations[].synonyms` through the existing species endpoint, or through a
crop-library API token. The snapshot itself is never edited.

Whether a name becomes an alias or its own species is a *use* question, not a
botanical one:

- **Alias** when it is the same product under a regional or colloquial name —
  same growing time, cultivation, plant part and harvest method
  (Erdapfel/Kartoffel, Karfiol/Blumenkohl, Porree/Lauch, Paradeiser/Tomate).
- **Own species** when the use form differs, even for the same botanical
  species: `Pfefferoni` (own growing time and spacing, searched deliberately),
  `Schnittkohl` (repeated cuts of young leaves instead of one whole-plant
  harvest), `Zuckererbse` (eaten pod and all), `Puntarelle` and `Radicchio`.
  `Kohlrübe` is therefore *not* an alias of `Kohlrabi` — it names the swede,
  a species the library does not seed yet.

Ambiguous terms are aliases of *every* candidate rather than being forced onto
one: `Peperoni` maps to Paprika, Chili and Pfefferoni, `Fisole(n)` to Busch-,
Stangen- and Grüne Bohne. The picker then offers all of them, and because an
alias hit counts as a strong identity match, the "Neue Kulturart
vorschlagen" entry disappears (`hasStrongCropSpeciesIdentityMatch`).

**Why a species search result matched.** Users who named their crop by a synonym have to recognise the official species
as the same one, or they propose a duplicate. So the "Offizielle Kulturart"
picker (`CropSpeciesPicker`) never glues the alias onto the name — an earlier
"Lauch (Porree)" label read as if the parenthetical were part of the official
name. Each option instead has two lines (`CropSpeciesOptionContent`):

- **Primary:** the official name only, in the UI language
  (`getCropSpeciesResultLabel`; the backend's `official_species_name`).
- **Secondary** (caption, secondary text colour), by match source:
  `Synonym: Porree` for a synonym hit, followed by the botanical name in
  italics after ` · `, or the botanical name alone. Fuzzy matching still ranks
  results, without repeating a generic similar-name caption.
- The typed text is bold where it matched: in the name for a name hit, in the
  synonym for a synonym hit, in the botanical name for a scientific-name hit,
  nowhere for a fuzzy hit. Both lines are plain option text, so they are part
  of the option's accessible name.

Once a species is selected whose official name differs from the user's crop
name, the field's helper text confirms it: "Deine Kultur „Porree“ wird als
„Lauch“ veröffentlicht."

The publishing wizard's result list only ever shows the results of the query
that is in the field. `useCropSpeciesSearch` returns no results and `loading`
until the current query has settled, instead of keeping the previous query's
list: that stale list, swapped for the fresh one while the user was clicking,
moved another option under the pointer and the click selected nothing (the
field kept the typed text, the publish button stayed disabled). For the same
reason the wizard searches for what the user *types* only
(`speciesSearchQuery`, fed by the picker's `'input'`/`'clear'` changes):
picking an option writes its canonical `name` into the field, and searching
for that would replace the list the user just picked from. Every opening of
the wizard resolves the crop's own name afresh. A unique exact species match is
preselected, even if no library entry exists yet. The picker starts without a
selection only when that species identity is unresolved.
A manual pick is never carried over from an earlier opening.

The match source comes from the search itself. `GET /api/crop-species/?q=…`
(`crops.services.search_crop_species`) returns every result with a
`search_match` object — `null` on the plain, unsearched list:

| `source` | Meaning | `synonym` |
|---|---|---|
| `name` | Query is (part of) the official name in the request language | `''` |
| `synonym` | Query is (part of) another name: synonym, regional name, another language's common name, or the canonical `name` when it is not the displayed one | the name that matched |
| `botanical` | Query is part of `scientific_name` | `''` |
| `fuzzy` | Similarity only (`"Porr"` → `Portulak`) | `''` |

Results normally follow source order, with name first, followed by synonym,
botanical and fuzzy matches. Within a group, exact matches lead, then higher
similarity. If the result limit would hide an exact name or synonym, the list
starts with the exact names and synonyms, in that order. Each match still shows
its official name in the requested language. The literal query precedes its alias,
plural and token variants (`build_crop_search_terms`). Typing `Paradeiser` shows
the matching synonym `Paradeiser`. The moderators'
"Andere Kulturart zuordnen" dialog filters the full catalogue client-side instead;
`getCropSpeciesSearchMatch` applies the same rules there, and also covers a
species the wizard prepends outside the search (the user's own fresh proposal).

Private project crops are intentionally independent from that public master
data. `Crop.crop_species` stays nullable and the "Add crop" dialog never
requires linking to a public entry — free text remains valid at all times and
never creates or proposes a public entry.

The "Add crop" dialog's `Kulturart` ("Name") and `Sorte` ("Variety") fields
are two separate suggestion sources
(`frontend/src/crops/publicCropNameSuggestions.ts`,
wired up in `CropForm.tsx`/`BasicInfoSection.tsx`): the Name field
suggests deduplicated public crop species names only (one option per
`crop_species`, never a "Species · Variety" combination), and the variety
fields offer suggestions — fetched via
`GET /api/public-crops/?crop_species=<id>` — for the species the draft is
already linked to (Add variety, editing a variety), whatever name the crop
carries, or else once the typed name exactly matches one of those species
suggestions; otherwise they stay free text. For a linked species the entries
load when the Sorte field is first focused, not when the dialog opens, and the
open dialog requests each species once (#3520).
Both suggestion sources filter out entries whose name or variety looks like
manual-QA test data (`isLikelyTestPublicCropEntry`) — a display-only
filter; no public-library rows are deleted for this.

In the Add-**crop** dialog ("Kultur hinzufügen") a matching library entry is
offered as a **link**, not as a copy. The link target is the species' general
("no variety") public entry, read from the species rows the Variety field
fetches anyway (guarded by `loadedVarietySpeciesId`, since an empty list is
otherwise ambiguous between "still loading" and "no entries"), so no extra
request is made.

- **Picking a Name suggestion** is an explicit choice and links right away.
  **Typed text** that matches a species without having been picked shows the
  hint "„{name}“ gibt es in der Kulturbibliothek. Ohne Verknüpfung legst du
  eine eigene Kultur an." with the button "Mit Kulturbibliothek verknüpfen".
  Not linking is a valid path: the user then creates an ordinary own Kultur.
- Both paths run the same `linkLibraryEntry()` (`CropForm.tsx`, planned by
  `planLibraryLink()` in `crops/libraryLink.ts`): empty fields take the
  library values and a short note says how many were filled. When values the
  user already entered differ from the entry, the shared per-field
  `PublicCropSyncPanel` opens first, with the link flow's preselection
  (`getDefaultSyncChoice`); nothing is overwritten without that choice, and
  "mine" keeps the value in the new crop (`keepMineLocally`).
- The linked state reads "Verknüpft mit „{name}“ aus der Kulturbibliothek."
  with "Verknüpfung aufheben", which drops only the pending link; the form
  values stay. Editing the Name after a pick drops the link the same way, and
  text that matches an entry again shows the unlinked hint.
- On "Erstellen" the crop is created already linked: `POST /api/crops/` takes a
  write-only `link_public_crop` (published entries only, create only) and runs
  `link_project_crop_to_public_reference(pull_fields=[])` inside the create
  transaction, so the entry's version is the baseline and any value the user
  kept reads as a local change (4-case update model). There is no second
  request that could fail on its own.
- With a first Sorte, the link and the entry's values go to the general Kultur
  (`FirstVarietyDraft.libraryLinkValues`); the Sorte drops the values that only
  repeat the entry (`omitInheritedLibraryValues`) and keeps inheriting them.
  "Zeit-, Ertrags- und Saatgutwerte auch als allgemeine Kulturwerte
  übernehmen" keeps its meaning for the Sorte's own values.
- A species without a general entry, or a legacy entry without a species, has
  nothing to link to, so no link is offered (the former "Werte übernehmen"
  button was shown for those too and did nothing).

Other forms (editing a crop, the Add-variety dialog) keep copying a picked
entry into the draft — baseline values plus `source_public_crop`, the shape
the "Import from library" button produces. The link markers
(`origin_type`, `source_public_version`, `is_modified_from_source`,
`rejected_public_version`) are read-only in the crop API since #1252: when a
create or update sets or changes `source_public_crop`, the server derives
them like a sync link (`derive_written_link_markers`, after the save, so a
relink is never read as a local edit): `imported`, the entry's current
version as the baseline, and modified when the saved values differ from the
entry's. So a draft the user edited before saving offers
"Zur Bibliothek beitragen" right away. Removing the link through the crop API clears
the version like the unlink action. Species-level prefill never overwrites a
variety the user already typed (`preserveVariety`).

**Typing an own name after such a pick** takes the pick's link back (#3502):
the form restores the link markers the dialog was opened with
(`libraryLinkMarkers`), which may be none. A link the crop already had
therefore stays, also when the crop is only renamed; removing that one remains
"Verknüpfung aufheben". Editing the Name drops any pick; editing "Sorte" drops
only a picked Sorte entry, not the general entry a Name suggestion linked. The
note below disappears with the link; the values the pick filled in stay,
unless the picked entry names no cultivation type (below).
A changed `source_public_crop` alone counts as an unsaved change
(`cropFormChangeDetection.ts`), so a pick that changes no value is saved too.

**What a copy into the draft replaces** (`applyLibraryValues`,
`crops/libraryValueFill.ts`; #3454). A value the entry does not have never
replaces one of the crop.

- *Empty* means missing, `null`, `''` or blank text, an empty list or object,
  and a plant-health selection without catalogue entries. `0` and `false` are
  values. The primary and possible cultivation types count as empty when the
  entry names none; the draft's `pre_cultivation` default is not an entry value.
- Values that only mean something together come from one side as a whole, the
  entry's as soon as it has the leading value: cultivation types with the
  primary one, each seed rate with its unit (legacy, direct, pre-cultivation),
  seeding requirement with its type and expected yield with the harvest method
  (the number leads). Without a leading value on either side, a lone unit is
  still copied.
- Range ends (germination days, optimal germination temperature, stratification
  days and temperature, sowing depth) are filled one by one, so an entry with
  only a minimum keeps the crop's maximum. A resulting minimum above the maximum
  is reported by the form's range validation.
- `seed_rate_by_cultivation` is merged per method. Saving rebuilds that map from
  the flat per-method fields once one of them is set (`seedRatePayload.ts`), and
  neither the backend nor the form derives a project crop's flat fields from the
  map or the legacy rate. So when the entry brings a method rate, a method it
  lacks gets the crop's own map or legacy rate written into its flat fields.
  The legacy rate only goes to methods the crop had itself; a crop that names
  none has it for every method, as seed demand reads it.
  Entry rates for a method the resulting cultivation types leave out are still
  dropped on save.
- Specific properties are merged per property; plant health keeps the crop's
  selection when the entry has none, and otherwise keeps the project's own
  names beside the entry's.
- Name, variety, species, its specific-property profile and the provenance
  markers always follow the picked entry.
- A second pick in the same dialog first takes back what the previous pick
  wrote and the user left unchanged (per group), so one species' values do not
  stay on as the crop's own under another. Removing the species keeps the form
  values as they are; a value the entry did replace is not restored by that.
- `crop_family` / `nutrient_demand` on a species-linked Sorte still follow the
  project's general Kultur (`syncSpeciesInvariantFieldsForLinkedVariety`).
  The next pick takes those values back too, with `rotation_break_years`.

**An entry that names no cultivation type** (#3597) stores its only growth
duration as the one for transplanting, but it counts for the crop's own type in
the form, with two types the default one. This applies to a copy, to linking a
new Kultur and to the first variety created with it, which also keep the
form's cultivation types.

- While the user leaves the value untouched, it moves along when its type is
  no longer offered, and the old field returns to what it held. A typed value,
  and one of an entry with types, stays with its type.
- After a copy, typing an own name takes back everything the pick wrote and the
  user left unchanged (not only the link), so no value of the entry stays. A
  Kultur being created keeps its form values, as for every entry.

Import and library updates are decided by the backend and are not covered by
this rule.

Linking a new Kultur (above) is planned by `planLibraryLink()`, which asks
before replacing and does not use this rule.

Right after such a pick — and only then, never for a crop that was already
linked when the dialog opened — the form shows a neutral grey info (an
`Alert` on `action.hover`; the theme's info Alert and the variety highlight
are both green): "Werte aus der
Kulturbibliothek übernommen. Die Kultur bleibt mit dem Eintrag verknüpft.
Abweichende Werte kannst du später teilen oder nur lokal behalten.", with
"Sorte" in the Add-variety dialog and for a picked first Sorte. Saving keeps
`source_public_crop`, so the crop really is linked afterwards. A Kultur being
created shows its own linked state ("Verknüpft mit …") instead.

Which variety field is shown depends on `formKind`. The Add-**variety** dialog
renders the real `variety` field, and selecting a suggestion there copies that
concrete `PublicCrop` row. The Add-**crop** dialog has no `variety` field at
all; its optional "Sorte (optional)" field names a *second* crop created
after the crop, so picking a suggestion there only records which library entry
it came from and the linked draft is built at save time
(`FirstVarietyDraft.draft`, applied in `Crops.tsx`'s `handleSave`). Leaving
it as free text keeps the pre-existing behavior of inheriting the crop's own
values. This split is why the Add-crop dialog must prefill from the Name field:
regression `#444`-era code put prefill exclusively on the `variety` field,
which that dialog never renders, leaving the public library unreachable from
"Kultur hinzufügen" while suggestions still appeared to work.

When the typed crop name already matches a private crop in the project, the
dialog shows a non-blocking info hint offering the existing "+ Add variety"
flow for that crop (`onSwitchToAddVariety`, resolved to the species-level row).
The match is computed against the already-loaded `crops` prop — the
`duplicate_check` endpoint cannot serve this, since it returns `exists: false`
whenever `variety` is empty. Creating a free-text duplicate stays possible.

Only the publishing wizard requires a public-library decision: users either
link the private crop to an existing published `PublicCrop`, or continue
the existing new-public-entry flow after choosing an official `CropSpecies`.
When the user owns the linked public entry, the publishing wizard loads that
entry before submission and shows a field-by-field comparison of changed
public values against the private crop. An unchanged private crop cannot
create a redundant public version; confirmation explicitly updates the linked
public entry rather than merely linking it again.

Publishing a general Kultur can take the project's Sorten along. The wizard
lists the Kultur group's Sorten below the species picker, all pre-checked, and
publishes the checked ones right after the Kultur itself — the Kultur
publication is what creates the species-level entry a Sorte hangs off. A Sorte
whose name matches a published entry for that species is linked to that entry
instead of being proposed as a duplicate, and says so in its row. That match is
the strict identity rule (`normalizeCropIdentityValue` — casing and whitespace
only, the same normalization the duplicate check uses), deliberately *not* the
species picker's fuzzy matcher: linking points the user's own Sorte at somebody
else's entry and flips `origin_type` to `imported` for good (the link itself
can be removed again, `origin_type` stays), so two
cultivars a letter apart ("Matina"/"Marina") must stay two Sorten. Sorten
already connected to the library (`owned_public_crop_id` or
`source_public_crop`) are not offered at all: re-linking would flip an owned
row's `origin_type` the same way. The section is hidden for a Sorte publish (a
Sorte has no Sorten of its own), for a Kultur without Sorten, and for the
owned-entry update flow, which keeps its existing scope — a Sorte added after
publication is published from its own page.

Because that match is only as good as the public entries the wizard has, the
publish button stays disabled while the species' entries are still loading, and
a failed lookup blocks publication with an explicit retry instead of silently
offering every Sorte as new. The backend's duplicate gate also answers 409 for
a Sorte created concurrently; the wizard counts that as "was already in the
library" rather than as a failure. The license acceptance is
collected on every path that publishes a Sorte — including the one that only
*links* the Kultur to an existing public entry, which needs no acceptance for
itself but whose Sorten would otherwise be rejected with
`public_library_terms_required`. The frontend owns this end to end
(`frontend/src/crops/publishVarieties.ts`): each Sorte goes through the same
`publish-public` / `link-public-crop` endpoints as a manual single publish, one
at a time, a failing Sorte does not abort the rest, and the outcome is folded
into the Kultur's own snackbar message rather than replacing it (the snackbar
holds one message at a time).

The project Crop Library and the full public Crop Library now render the same
species → variety hierarchy. A public or private row with a selected
`crop_species` and an empty `variety` is the current "general crop" entry for
that species. Rows with a variety are rendered below that species. The UI uses
plain user-facing wording and a subtle visual cue for variety-specific values;
it does not expose implementation terms from the target data model. Until the
future `CropVariety` entity and persisted nullable override chain exist,
value-source cues are resolved from the current row plus the matching
no-variety general crop row.

The project page's "Kultur suchen" field has no dropdown of its own. It is a
plain text field, and its results are the hierarchy list already sitting under
it in the same card (`CropDetail.tsx`, rows rendered by
`CropHierarchyRow.tsx`): one row per Kultur group header, its Sorten
underneath. The list keeps its own fixed, scrollable container, so typing
re-filters it in place instead of floating an overlay over the surrounding
content — and nothing around it reflows. An earlier `CropSearchSelect`
Autocomplete did exactly that and was removed: it duplicated the list beneath
it and covered it while typing.

That container also keeps its scroll offset across a refetch. Saving,
importing or publishing a crop reloads the crop list, and two things would
otherwise send the user back to the top of it: the page swapping itself for
its loading card (which unmounts the list), and the remounted list starting at
offset 0. So `Crops.tsx` shows the loading card only for the first load — later
refetches keep the current rows on screen — and the list itself is wired to
`usePreservedScrollPosition`, which restores the last offset (clamped to the
new content height) whenever the container remounts anyway.

The search filters live, from the first character typed:

- **Groups, not rows, are the unit of a hit.** A group matches when its Kultur
  name or any one of its Sorten does, and a hit is then shown with *all* of its
  Sorten (`withGroupSiblingCrops`) — searching a Sorte name is a way of
  finding its Kultur, so hiding that Kultur's other Sorten would answer a
  narrower question than the one asked. The widening runs on top of the other
  filters, never past them.
- **A hit opens once** (`useSearchExpandedGroups`). Closing it again is the
  user's call and sticks for as long as that group keeps matching; a group that
  drops out of the results is forgotten, so a later hit opens it again as a
  fresh one — and clearing the field closes everything the search opened. Only
  that: a group the user had already expanded before searching is theirs, and
  so is the group holding the current selection, whose row would otherwise
  vanish from the list while the detail view still shows it.
- **The matched substring is marked** in the Kultur and Sorte names
  (`HighlightedText`), and every group header carries its Sorten count,
  including `(0)` for a Kultur that has none.
- **Arrow keys walk exactly what is on screen**, group headers included: a
  header is a focus stop, Enter on one opens or closes the group and leaves the
  selection alone, and Enter on a Sorte selects it without collapsing the list.
  Clicking a header still selects the general Kultur, unchanged.

Filtering the page by a Sorte name keeps that Sorte's Kultur in the list
(`withGroupGeneralCrops`), in the tree and the search results alike. Without
it a group whose Kultur row was filtered away left a Kultur node with no data
of its own: clicking it selected the first matching Sorte instead of the
Kultur. The re-added Kultur is context for the matches and never a match
itself, so an otherwise empty result still shows the "no crops found"
state.

Public-library moderators are granted through the Django group
`Public Library Moderators`, which carries only the `crops.moderate_crop_species`
permission. Staff/superusers inherit moderation capability for operational
management, but ordinary moderators do not receive Django admin or staff
rights. Normal users can request moderator access from account settings; admins
review those requests through the public-library moderation queue and approval
grants only the moderator group.

Discoverability of pending items is deliberately reused, not duplicated: the
"Moderation" topbar button (`PublicCropLibraryPage.tsx`) shows an MUI `Badge`
with the same counts the moderation queue itself lists — proposed species
always, pending moderator-access requests only for admins, since only admins
can review those — fetched with `page_size: 1` against the existing
`/api/crop-species/` and `/api/public-library/moderator-requests/` list
endpoints rather than a separate count endpoint. Submitting either kind of
item also fans out an in-app notification (see `docs/notifications.md`) to
every moderator/admin, so the queue is discoverable even off the crop library
page — the button badge and the bell read the same underlying pending state,
just through two different existing surfaces.

Reviewed change proposals (`PublicCropChangeProposal`) were dormant for a
long stretch — retained for audit and transition safety, with no UI creating
or reviewing them. **They are in use again.** Rather than build a parallel
structure, the account-trust-level work revived this queue: a crop-library
contribution from an account at the `new` trust level (every account without
an explicit grant, since #2413 however old or active), or from any
`ProjectApiToken`-authenticated request, is now routed into it instead of
applying live. The model gained a `kind` field (`edit` vs. `new_publish`) and
the `origin_api`/`origin_declared_agent` provenance flags. A `new_publish`
proposal points at a `PublicCrop` created with `status=STATUS_DRAFT`, which
every listing filters out until a moderator approves it.

`farm/crops/moderation.py` holds the routing decision; see
[`account-trust-levels.md`](./account-trust-levels.md) for the full rules,
the approve/reject paths, and the draft lifecycle. An edit proposal records
the base it was submitted against, and approval compares base, current and
proposed values per field group in `farm/services/public_crop_proposals.py`,
so a queued edit cannot overwrite values that changed while it waited
([conflict-safe approval](./account-trust-levels.md#conflict-safe-approval-2414)).

Moderators review them in the contributions queue at the top of
`/app/public-library-moderation`, which lists everything pending across
entries via `GET /public-crops/pending-change-proposals/` and opens a review
dialog per row. See
[`account-trust-levels.md`](./account-trust-levels.md#where-a-moderator-actually-reviews-them).
The queue can be filtered, and a moderator can approve a selection of
proposals that need no decision of their own at once, after a compact review
of each; every item still goes through the single conflict-safe approval
([bulk approval](./account-trust-levels.md#bulk-approval-2394), #2394).
For external pre-assessment (for example by a moderator's AI client via MCP),
`GET /api/public-crops/moderation-queue/` and
`GET /api/public-crops/moderation-queue/{id}/` (and the matching MCP tools
`list_moderation_queue` / `get_moderation_queue_item`) expose a filterable,
strictly read-only view of pending and decided contributions with the same
field-group diff, decision history and `available_actions` list — accessible
only to moderator sessions, a moderator's opted-in
`ProjectApiToken(library_moderation_read=True)` (#2503) or a moderator's MCP
connection with the same switch (#2750). Moderator sessions also see the
moderator comments and the contributor's display name and trust level; tokens
and connections get no personal data at all (contributors as a per-response
label such as `contributor_1` with their explicit UI language setting, or
`null` when unknown, #3163; notes replaced by flags, see
[agent-api.md](./agent-api.md#moderation-queue-read-access-moderator-opt-in)).
Decisions remain web-UI-only.

### Suggested moderation decisions (#2751)

With a second opt-in (`library_moderation_suggest` on the token or connection,
only together with the queue access) a moderator's AI client can prepare a
decision that the moderator confirms in the app
(`PUT /api/public-crops/moderation-queue/{id}/suggestion/`, MCP
`suggest_moderation_decision`; contract in
[agent-api.md](./agent-api.md#suggested-moderation-decisions-second-moderator-opt-in)).
The rules live in `farm/services/moderation_suggestions.py`:

- **Data.** `PublicCropModerationSuggestion` (one per proposal, `OneToOne`,
  deleted with it) stores the recommendation (`approve`, `reject`, `unclear`), a
  plain-text reason, optional field-group decisions, http(s) sources and a note
  draft, the `proposal_revision` and `entry_version` it was made for, the kind
  and name of the connection (the OAuth client name or the token name, no
  account) and the time. A new suggestion replaces the earlier one. It never
  changes the proposal, the entry, its status, notifications or bulk-approval
  eligibility.
- **Outdated.** A suggestion is outdated once the proposal is no longer pending
  or its revision or the entry version differs from the stored one; the queue
  marks it, and the review dialog says *Veraltet, der Beitrag wurde seither
  geändert* and refuses to take it over.
- **Moderation view.** Pending rows carry a marker (`ai_suggestion:
  {recommendation, outdated, partial}` on `pending-change-proposals`, sessions
  only; `partial` is `true` when a suggested approval rejects at least one field
  group, and missing values are treated as complete approvals) and the queue
  filter *KI-Vorschlag* (*Annehmen*, *Teilweise annehmen*, *Ablehnen*, *Unklar*,
  *Ohne KI-Vorschlag*). A partial approval carries the label **KI-Vorschlag:
  Teilweise annehmen** (outlined `warning` color alongside the text) in the
  queue, the bulk summary and the review panel heading; *Annehmen* lists only
  complete approvals. The review (`.../change-proposals/{id}/review/`, sessions
  only) returns the full suggestion; the dialog shows it next to the comparison
  with reason, sources (only public http/https URLs without credentials become
  links, everything else is plain text), connection name and date. The panel
  appears only for pending contributions in the *Offen* view. **KI-Vorschlag übernehmen** reloads the review
  first: if the contribution changed meanwhile, the suggestion is marked
  outdated; if the AI client stored a newer suggestion while the dialog was
  open, the first click shows the new version with a notice
  (*Der Vorschlag wurde inzwischen erneuert. Prüfe ihn und übernimm ihn dann.*)
  and leaves the form unchanged until a second click; otherwise it fills the
  field-group decisions (only those each group allows) and the feedback note.
  For a suggested rejection every individually rejectable open group is set to
  *Nicht übernehmen* (non-rejectable groups keep their defaults), *Ablehnen*
  becomes the prominent (`contained`) button while *Annehmen* drops to
  `outlined`, and the status line states *Vorschlag übernommen: Ablehnen.
  Gespeichert wird erst mit „Ablehnen“.* (switching a rejectable group back to
  *Übernehmen* restores the normal button emphasis; *Ablehnen* still sends no
  group decisions). On an edit with every group rejected *Annehmen* stays
  blocked by `noGroupAccepted`; on a new entry with non-rejectable identity
  groups it stays possible at lower emphasis. Nothing is saved until the
  moderator chooses *Annehmen* or *Ablehnen*. If the moderator took over a
  suggested rejection and then approves, or took over a suggested approval and
  then rejects, while the feedback field still holds the unchanged draft from
  the suggestion, a confirmation dialog warns first and offers *Rückmeldung
  bearbeiten* (returning focus to the note field) or *Trotzdem senden*. After a
  single whole or partial approval in a browser session (not bulk approvals,
  confirmed change packages, version restores, crop species corrections or
  API-token/MCP calls), the snackbar offers *Rückgängig* for 12 seconds
  (`APPROVAL_UNDO_WINDOW_SECONDS = 12`, `POST .../undo-approve/`,
  `approval_undo_token` / `approval_undo_expires_at` /
  `approval_notification_id` / `approval_undo_snapshot`). The server accepts
  the undo for `APPROVAL_UNDO_ACCEPTED_SECONDS = 17` and holds the
  contributor's review notification via `visible_at` until then (see
  [offered and accepted undo time](#offered-and-accepted-undo-time)).
  Undoing within that time deletes the held notification, removes the AI
  suggestion outcome via `forget_decision_outcome()` while keeping the
  suggestion and contribution messages intact, clears the review fields and
  restores the proposal to `pending` with its `active_dedupe_key`. For an edit
  of an existing entry, history stays append-only: undo writes a new
  `PublicCropRevision` with `action = 'approval_undone'` and the previous
  values, translations and any pruned trade names. For a new entry, undo
  returns the entry to `draft`, deletes the exact created general entry and
  publication revision if untouched, and restores every mutated project crop
  row (including its links and species) to its pre-approval state. Only the
  approving moderator in a browser session can undo; concurrent calls serialize
  on the entry and proposal row locks, and undo is refused with `409`
  (`approval_undo_conflict` / `approval_undo_expired`) or `403`
  (`session_required`) if the accepted time is over, another moderator or credential
  tried, or the entry, contribution, created general entry or any linked
  project crop changed or was imported in the meantime. The bulk approval lists
  each contribution's suggestion; the backend eligibility rules are unchanged,
  while the summary starts contributions whose current (not outdated)
  suggestion is a partial approval, a rejection or unclear unchecked with the
  reason *Der KI-Vorschlag weicht von „ganz annehmen“ ab.*, a **Prüfen** action
  and a checkbox to include the whole contribution anyway. Outdated suggestions
  do not change the preselection. The moderation page
  loads the evaluation totals alongside the queue, never holding it up.
- **Contributors never see it.** My contributions, project contributions, the
  data export and the minimized queue responses of tokens and connections leave
  it out.
- **Evaluation.** A decision is compared only with the suggestion the moderator
  saw: approve and reject send its `submitted_at` as
  `ai_suggestion_submitted_at`, and an outcome is recorded only when that is
  still the stored, current suggestion. A decision without it (bulk approval,
  no suggestion shown) or after the AI client replaced the suggestion records
  nothing. Each counted approval or rejection records one
  `PublicCropModerationSuggestionOutcome` (no person):
  `matched` (same direction and, for an approval, the same rejected groups),
  `changed` (approved with other groups), `opposite` or, for an `unclear`
  suggestion, `unclear`. Undoing a rejection or reopening a contribution drops
  it; outdated suggestions and merges are not counted. Moderators see only the
  totals of the last 90 days
  (`GET /api/public-crops/pending-change-proposals/ai-suggestion-evaluation/`,
  sessions only), never per moderator.
- **Retention.** The daily `cleanup_history` deletes a suggestion 30 days after
  its contribution was decided, withdrawn or merged (by the proposal's
  `updated_at`) and outcomes after 90 days.

Contributors follow up on their own submissions via the **"My contributions"**
topbar action of the crop library (`/app/crop-library?view=contributions`, #2502,
#2571; the view has a back link to the library), linked directly from
contribution review notifications (`public_crop_change_proposal_reviewed`) and
from the clickable "Vorschlag in Prüfung" chip on project crops. It lists all
own proposals newest first across statuses (`pending`, `live`, `approved`,
`partially_approved`, `rejected`, `reverted`, `withdrawn`, `closed`, `merged`) with header status
counts, status/crop filters, the #2415 field-group diff against the base
revision (reusing `ChangeProposalGroupReview` in read-only mode), per-field
outcomes, verbatim moderator comments, and a link to the live library entry.
A `live` row is the part of a contribution the risk-based policy published
directly (#2419, #2578, only once [activated](./account-trust-levels.md#activation)): it reads *Direkt veröffentlicht – nicht von der Moderation
geprüft*, never shows a reviewer or decision, cannot be withdrawn, and names
its queued half when the submission was split (`paired_contribution`) and
explicit live reasons such as `own_unused_entry`; a moderator's revert turns it
into `reverted`. New general entries for official `CropSpecies` without an
existing published general entry publish directly under the same split rules
(and a variety published alongside its new general entry routes under that
general entry instead of being reviewed as a whole), while proposed species
(`species_pending`) and exact identity safeguards stay reviewed. On a
contributor's own published entry that nobody else uses yet (no other project
linked, no other account's revision or approved proposal, no `reviewed`/
`curated` provenance, and no published variety from another account for a
general entry), changes and removals in the tier's live groups apply live
(`own_unused_entry`), while protected/inherited-protected groups, identity
changes, non-live groups and restricted/token/agent/paused callers stay
reviewed. See
[account-trust-levels.md](./account-trust-levels.md#risk-based-contributions).
Pending proposals can be withdrawn with explicit confirmation
(`POST /api/public-crops/my-contributions/{id}/withdraw/`), which removes them
from the moderation queue, non-destructively retires a still-draft new publish
entry (`REMOVAL_REASON_PROPOSAL_WITHDRAWN`), clears the pending chip, and keeps
the proposal in history. When a contributor withdraws their own published
library entry (`POST /api/public-crops/{id}/remove/`, status `withdrawn`), all
pending proposals for that entry leave the moderation queue in the same
transaction (#2598): the contributor's own pending proposals become `withdrawn`
without an extra notification, while other users' pending proposals become
`closed` with one `public_crop_change_proposal_closed` notification per user.
Republishing the entry does not reopen closed proposals. Project admins can switch to the read-only
**"Contributions from this project"** view
(`GET /api/public-crops/project-contributions/`), strictly filtered to
`source_project=active_project` so contributions a member made from other
projects stay private. Both read-only surfaces are available to session auth,
project API tokens, and remote MCP tools (`list_my_contributions`,
`get_my_contribution`, `list_project_contributions`, `get_project_contribution`)
with identical permission and tenancy rules.

Pending contributions are deduplicated and safely consolidated in
`farm/services/public_crop_proposal_dedupe.py` (#2416):
- **Canonical no-op dropping**: field groups whose normalized values match the
  entry's current/inherited baseline (including Decimal precision, whitespace,
  unordered lists, effective inherited values and, for the Latin name, the
  species' scientific name as taxonomy fallback, #2420) are dropped before saving;
  if no effective groups remain, no proposal is created and moderators are not
  notified.
- **Single active edit proposal per contributor and target entry**: repeated
  `edit` / `sync_push` submissions by the same contributor on the same
  `PublicCrop` consolidate under row locking and a partial `UniqueConstraint`
  on `active_dedupe_key`. Identical repeats are idempotent; explicit updates
  replace only the submitted field groups while preserving omitted groups and
  each group's original `base_state` / `base_version`; explicitly restoring a
  group back to its baseline cancels that group and withdraws the proposal if
  none remain. Proposals from different contributors are never merged, and live
  library edits never silently rebase an open proposal's baseline.
- **Single active new-publish draft per contributor and originating project
  crop**: re-publishing the same project crop at the same granularity
  (`publish_as_general`) updates the single pending draft `PublicCrop` in place
  (keeping its PK stable for co-published variety dependencies), while distinct
  varieties, projects, and contributors stay separate.
- **Revision bumps, stale review invalidation, and safe moderator merge**:
  every effective update increments `PublicCropChangeProposal.revision`,
  advances `updated_at`, appends to `consolidation_events`, and updates the
  existing moderator notification in place. Both approve and reject reject
  stale snapshots with `409 proposal_review_stale`. When the contributor makes
  newer local edits while a proposal is pending, the crop detail header shows
  both **"Update proposal"** (`updateProposal`) and the clickable
  **"Proposal under review"** chip. Legacy or cross-contributor overlaps are
  surfaced as privacy-safe `merge_candidates` in the moderation UI and
  `/api/public-crops/moderation-queue/{id}/`; moderators can safely merge only
  same-contributor pending duplicates (`POST .../merge/`), marking the absorbed
  row `status='merged'` with `merged_into`.

### Sorte → Kultur value inheritance

The crop's **Latin name** (`Crop.botanical_name`, "Lateinischer Name") is one
of the inheritable fields: free text as the grower writes it, down to
subspecies or variety ("Beta vulgaris var. flavescens"), so a Sorte may set
its own. It is separate from the crop species' `scientific_name`, travels
through publishing, import, the spreadsheet column (also read under
"Lateinische Bezeichnung") and the library like the other copied fields, and
can be pinned locally.

**Taxonomy fallback (#2420).** While the *effective* Latin name is empty (no
own value, none inherited from the Kultur or the species entry), clients show
the linked `CropSpecies.scientific_name` as a derived fallback, captioned
"Aus der Kulturart". It is derived data, not a value:

- `botanical_name`, `effective_values.botanical_name` and `inherited_fields`
  keep meaning the stored/inherited value only, so an empty field stays empty
  and a Sorte's explicit or inherited name always wins. Nothing is copied onto
  crops or library entries, which keeps snapshots, history, restore, the
  spreadsheet/JSON export and import unchanged and lets the display follow
  every taxonomy correction.
- `CropSerializer` and `PublicCropSerializer` expose the read-only
  `crop_species_scientific_name` (empty without a species or a name; it reads
  the already joined species, so no extra query). The client applies the
  one rule `resolveBotanicalNameDisplay()` (`frontend/src/crops/botanicalNameFallback.ts`):
  effective name, else this value, marked as derived. The crop form only uses
  it as the field's placeholder; it is never written into the field.
- A library contribution whose Latin name equals the fallback (whitespace
  normalized, case-sensitive) while the entry has no effective name is a
  canonical no-op in `submit_edit_proposal`: `_field_states()` records the
  fallback as `taxonomy_fallback` in the base state and `_holds()` counts it as
  already shown (`taxonomy_botanical_name_fallback()` in
  `farm/services/crop_inheritance.py`). A different or more precise name is a
  normal proposal; a direct editor/moderator write stays an explicit, stored
  choice.

The species → variety pairing described above (a general "no variety" row plus
the rows that carry a variety) is also the **value** fallback for project
crops, not only a display cue.
`backend/farm/services/crop_inheritance.py` owns the rule so the API, the
planning calculations and the UI resolve it identically:

- Every Sorte (`variety` set) belongs to a general Kultur of the same project,
  stored directly on `Crop.general_crop` (nullable self-FK, `on_delete=SET_NULL`,
  migrations `0235_crop_general_crop` and `0236_backfill_crop_general_crop`,
  #3387). A Sorte therefore inherits from its general Kultur whether or not a
  `crop_species` is set; `crop_species` stays optional and identifies the plant
  (e.g. for the crop library) rather than gating inheritance. Legacy #3013
  groups with several general crops of one species still fall back to the
  lowest-ID active general crop when `general_crop` is archived or unset.
- `CROP_INHERITABLE_FIELDS` lists the planning fields that participate. It
  mirrors the frontend's `VARIETY_INHERITABLE_FIELDS`
  (`frontend/src/crops/varietyValueSource.ts`), which prefills a *new*
  Sorte from the same set, minus the legacy `seed_rate_value`/`seed_rate_unit`
  pair and the derived
  `seed_rate_by_cultivation` map (validated as a subset of the row's own
  `cultivation_types`, so inheriting it separately could produce a combination
  the model rejects).
- "Unset" means `None`, blank text, the legacy `'-'` unit placeholder, or an
  empty collection. `0` and `False` are real values and are never replaced.
- Nothing is copied onto the Sorte. Clearing a field removes the override, and
  the Sorte follows later edits of the general Kultur automatically.
  `CropSerializer` therefore leaves `cultivation_types` empty when a new
  Sorte is created without any (with or without `crop_species`, instead of the
  `pre_cultivation` default a general crop gets), so it inherits them; existing
  values already stored on older varieties remain own values.
- Spreadsheet/JSON imports from the crops page identify in-file duplicates by
  normalized name and variety (case and whitespace are ignored; supplier is
  not part of the identity). Preview marks later occurrences as `duplicate`
  with a zero-based `duplicate_of_index`; the dialog shows source row numbers
  separately from new crops and updates. Apply always keeps the first row,
  even if it fails validation, and skips later occurrences, including rows
  with differing supplier, notes, timing windows or companions. No values are
  merged. `duplicate_count` is a subset of `skipped_count`; the result message
  reports duplicates separately from unconfirmed existing-crop updates.
- Both steps of that import show progress, since a long list can take
  seconds: after a file is chosen the start dialog stays open with a spinner
  ("Importvorschau wird vorbereitet…") while the file is read and previewed,
  accepts no other file and cannot be closed; it hands over to the preview
  once that is ready. During apply the preview stays visible, "Import
  starten" turns into a disabled "Kulturen werden importiert…" with a
  spinner and "Schließen" is locked. A failed request leaves the previewed
  entries in place for a retry. There is no per-row progress to report (one
  request each), so both indicators are indeterminate.
- The crops page's spreadsheet import (`services/crop_import/spreadsheet.py`)
  has no species column: a new row is linked to the species its name resolves
  to through `find_species_by_common_name`, as the crop form and the demo
  template do, so an imported Sorte inherits like one created in the form.
- The three species-invariant fields (`CROP_SPECIES_INVARIANT_FIELDS`:
  `crop_family`, `nutrient_demand`, `rotation_break_years`; `crop_family` is a
  reference to the plant-family list, unset = `NULL`, see "Plant families"
  below) go further: on a
  species-linked Sorte (`crop_species` set) they are **not overridable at all**.
  They describe the crop species, so `resolve_crop_field` /
  `build_effective_crop_values` return the general Kultur's value whenever that
  inheritance source exists and ignore any stale raw value the Sorte still
  carries. On a Sorte *without* `crop_species` (or a linked orphan without a
  general Kultur), the three fields stay editable and the Sorte's own value
  wins while an empty field still inherits from the general Kultur (#3387).
  The form renders the three fields read-only only for a species-linked Sorte
  (`speciesInvariantFieldsReadOnly`, with an info icon next to the
  "Fruchtfolge-Eigenschaften" heading). On the write side
  `CropSerializer._validate_species_invariant_fields` routes a value sent for a
  species-linked Sorte to the general Kultur instead of storing it on the Sorte:
  it is accepted while it fills a gap on that Kultur (or repeats what the Kultur
  already says) and **rejected with a field error** (`species_invariant_conflict`)
  when it would contradict the stored value, so the API neither drops the value
  silently nor overwrites
  the Kultur behind the other Sorten's back. `promote_species_invariant_values`
  (create routes through `ensure_general_crop_for_variety`, which may still have
  to create the Kultur) then moves the accepted value across and clears it from
  the Sorte — only for the fields the write actually sent, so an unrelated edit
  never relocates or clears a legacy raw column. A legacy linked orphan
  continues to use and edit its raw value until an explicit workflow creates
  its Kultur. Migration `0101_clear_variety_species_invariant_overrides`
  cleared the columns on existing linked Sorten only when a general Kultur
  already held the inheritance source. A variety without `crop_species` or a
  linked orphan without a general Kultur retains its raw values so no value
  entered by the user is hidden or locked.
- The same rule reaches the **public** side. `PublicCrop` only has
  `crop_family` and `nutrient_demand` (not `rotation_break_years`), and only
  the species-level (general) public entry carries them:
  `build_public_crop_payload` omits them from a variety entry whenever a
  `crop_species` is assigned, omits any value the Sorte only inherited from its
  private general Kultur (#2417, #3387), and sources species-invariant fields
  for the general entry from the project's general Kultur, not from the Sorte
  being published. `build_public_crop_update_status` drops them from the pull
  diff for an imported linked Sorte, and `buildPublicCropComparison` drops them
  from the publish diff. The library detail view resolves a variety entry's
  blank value from its species entry (`getPublicFieldValue` in
  `PublicCropLibraryPage`). Migration
  `0102_clear_public_variety_species_invariant_fields` blanked existing
  variety entries whose species already has a general entry.
- Creating a Sorte via API or import ensures that its project has a general
  Kultur row (`ensure_general_crop_for_variety`, with or without `crop_species`)
  and links `Sorte.general_crop` to it. For a species-linked Sorte, the
  species-invariant fields a write sent fill empty general values (from the
  payload, before they are cleared off the Sorte) because they describe the
  crop species, not a variety.
  Variety-variable timing, yield, spacing, and seed fields flow back only
  through the create API's optional `copy_values_to_crop` flag (default
  `false`), and then only into general fields that are still unset. Existing
  general values are never overwritten.
- Choosing or removing `crop_species` keeps the crop group intact (#3387):
  setting a species on a general Kultur applies it to its varieties
  (`sync_crop_species_across_crop_group`), and removing it again clears it on
  unlinked varieties (`clear_crop_species_on_group_varieties`) while keeping
  their `general_crop` link and inherited values. Setting a species on a Sorte
  moves that Sorte to the project's existing general Kultur of that species if
  one exists; otherwise its whole group adopts the species. Publishing or
  linking a Sorte to the public library uses the same group sync.

Renaming any private crop row through PUT/PATCH cascades its name to active
siblings in the original group (`crop_group_query`: linked via `general_crop`
and/or `crop_species`, with normalized-name fallback for legacy orphans). Before
saving, a target normalized name belonging to an active general crop outside
that group in the same project is rejected with 409 `crop_name_conflict`. The
edited row, sibling updates and history share one transaction. A concurrent
write that reaches the same general-name database constraint is translated to
the same 409 after rollback; unrelated database errors are not converted. The
form keeps the rejected edit open and uses its existing localized conflict hint.

`CropSerializer` exposes the raw and the resolved value side by side, so a
client can tell them apart per field:

| Field | Meaning |
|---|---|
| the plain crop fields | always the row's **own** stored values (for the three species-invariant fields on a species-linked Sorte this is a dead column — read `effective_values` instead) |
| `general_crop` | read-only id of the general Kultur this Sorte belongs to and inherits from, else `null` |
| `inherited_fields` | API field names whose effective value comes from that Kultur; the species-invariant fields are always listed for a species-linked Sorte when the Kultur has a value, whatever the Sorte's own column holds |
| `effective_values` | effective value per inheritable field, in the same API units as the plain fields (centimeters, normalized seed-rate units) |

`effective_values` and `inherited_fields` are empty whenever `general_crop`
is `null` (general Kulturen or unattached legacy orphans). Resolving a whole
list page costs **one** extra query: the serializer builds a per-request
`GeneralCropIndex` (`by_id` and `by_species`, `build_general_crop_index`) for
the active project instead of looking up a sibling per row.

Public crop storage and update payloads keep SI units for distances
(`*_m`) in the database. Read responses additionally expose read-only
centimeter aliases (`distance_within_row_cm`, `row_spacing_cm`,
`sowing_depth_cm`, `sowing_depth_max_cm`) plus the same seed-rate convenience fields as
`CropSerializer`, so frontend form/import code can consume public and
project crops through the same shape without changing stored units.

**Planning reads effective values.** `PlantingPlan.calculate_effective_harvest_dates()`
is the shared side-effect-free calculation behind
`recalculate_harvest_dates()` and `_get_active_period()`. The
`PlantingPlanSerializer` uses the same calculation as a read-time fallback when
the stored `harvest_date`/`harvest_end_date` snapshot is empty, so old plans
also show a computed Erntende once their Sorte can inherit the missing timing
from its Kultur. The `crop_*` timing/cultivation fields the Gantt calendar
plans from and the plant-count conversions also resolve through the service. On
the frontend the same is true of `ganttChartUtils.ts`,
`locationDerivedTasks.ts` and the "missing duration" tooltip in Anbaupläne, via
`getEffectiveCropValue`. The Anbauplan cultivation selector and the project
crop list's family, nutrient, cultivation, duration, and yield filters use the
same accessor; a Sorte is therefore filtered and constrained by the values it
currently inherits, not by blank raw override columns.

`Crop.plants_per_m2` is part of that: the model property still computes from
the row's own spacing, but the serializer publishes the **effective** value.
Both sides of the plants/area coupling have to agree — the Anbaupläne grid
decides whether the "Pflanzen" cell is editable from `crop.plants_per_m2`
while the row's `plants_count` comes from the plan serializer, so leaving the
crop field on own spacing makes an inheriting Sorte show a plant count the
grid then refuses to let the user edit (and Tab skips the cell).

Stored harvest dates remain a **write-time snapshot**, but reads can derive a
missing date from the current effective timing without writing it back. The
snapshot (including the stored operational dates used for bed occupancy, the
crop calendar and Graphic) is recomputed when a plan is saved, when its own
crop or growing-method timing changes, when a general Kultur timing change
affects Sorten that inherit that field, and when a crop save (creating,
linking, unlinking, moving, soft-deleting or restoring a Kultur or Sorte, or
changing a variety name between general and variety, including a group species
sync) changes which general Kultur a Sorte inherits from. Existing plans that
were already stale before a save are not bulk-recalculated during deployment or
from GET endpoints.

**The edit dialog.** `CropForm` merges the resolved values into the form
(`buildInheritedValueBaseline`), so a field the Sorte does not override shows
the Kultur's value rather than an empty input. Those values equal the Kultur's,
so `getVarietyOwnValueSource` reports no override and the green highlight keeps
marking genuine per-Sorte values only. On save, anything still matching the
baseline is cleared again (`stripValuesMatchingBaseline`, the same mechanism the
add-variety prefill uses), so displaying an inherited value never freezes it as
an override, and clearing a field simply removes the override. The highlight
and the legend above the form ("Markierte Werte = gelten nur für diese
Sorte.") are the only markers: fields carry no "inherited"/"own value" hover
tooltip, and an inherited value is a real field value, never a placeholder.
Kultur and Sorte share one form with the same section order: general
information, crop rotation, timing (cultivation type, growth, harvest and
propagation durations), seasonal time windows (project-only), plant spacing, yield, seed demand,
germination, site and plant health, companion planting, display colour, notes
(project form only).

### Growth durations of an entry (#3500)

An entry stores one growth duration per cultivation type, in the same two columns
as a project crop ([data-model.md](data-model.md#growth-durations-per-cultivation-type-3500)).
Each is a library field of its own: compared, pulled, shared, pinned, reviewed
and sourced separately.

- **Shown** are the durations of the types the entry offers; a variety without
  own types uses its general entry's. Labels name the type only where both occur,
  for a review via `growth_duration_types` in its payload.
- **Required for publishing** stays one duration: the value of the only or the
  default type (`growth_duration_days` in the gate). A missing second value
  neither blocks publishing nor marks the entry as incomplete.
- **Compared** (`_growth_durations_left_out()` in `public_crops.py`) are the types
  both sides offer. While the cultivation types differ openly, the durations of
  both sides' types are listed, because they belong to that decision. Where the
  types differ without being shown (pinned, or not named by the entry) and no type
  has a value on both sides, nothing is compared. A pinned duration stays listed,
  so that its pin can be released.
- **A duration only the project knows**, beside the one the entry has, is no value
  the library removed (`growth_durations_only_in_crop()`): an update never clears
  it and it is no available update; the sync offers to share it.
- **The former name** `growth_duration_days` stays a deprecated alias for the
  default type's value in entry edits, contributions, sync, link and import field
  lists, pins and provenance keys. Remove it once no API or MCP client sends it
  any more. Group decisions are not translated: a tab from before the deploy gets
  the fresh review or preview instead.
- **Stored history is not rewritten.** Revisions, proposals (also decided ones and
  not accepted values) and synced baselines that name `growth_duration_days` are
  upgraded when read (`farm/services/legacy_growth_durations.py`): the value
  belongs to the default type of that snapshot, for a proposal to the types it
  proposes or else those of the version it was made for.
- **Migration.** `0241` renames the column and adds the second, `0242` moves the
  value of entries whose default type is direct sowing and renames the pins and
  the entries' provenance keys. A pin goes to the duration it protected. They are
  separate because PostgreSQL does not mix data and schema changes on one table.
  Reversing keeps the default type's value, or the only one there is.

### Plant families (Pflanzenfamilien)

`crop_family` on `Crop` and `PublicCrop` is a foreign key to
`crops.PlantFamily`, a curated, **global** catalogue (no project FK) shared by
private crops and the public library. The accepted botanical name is the
primary key, so the stored reference *is* the stable name (`"Brassicaceae"`,
`"Aizoaceae"`, `"Polypodiaceae"`). Display names live in
`PlantFamilyTranslation` (one row per language); unlike editorial crop-species
copy, `PlantFamily.localized_name()` falls back directly to `botanical_name`
when no attested translation exists in the requested language (never to English
or another locale). The starter 16 families were seeded by
`crops.0019_plant_family` and expanded in `crops.0023_expand_vascular_plant_families`
(and the idempotent `sync_plant_families` command) to all **496 accepted
vascular plant families** from the pinned CC0 World Flora Online Plant List
June 2026 (`2026-06`, DOI `10.5281/zenodo.20782718`). See
[`plant-families.md`](./plant-families.md) for source metadata, filtering rules,
and validation. The catalogue is **not user-editable**: structural changes go
through the Django admin, where the botanical name is read-only once created
because every crop references it. Platform admins can maintain only language
labels through `PATCH /api/plant-families/<botanical_name>/translations/` with
a session or write-scoped crop-library token. Omitted languages are kept; the
complete request is validated before an atomic upsert. See
[`crop-library-api-tokens.md`](crop-library-api-tokens.md#plant-family-translations).

Initial reference `default_rotation_break_years` values remain on the original
16 families below; all 480 newly imported vascular families keep `NULL`
(unknown, never `0`) unless agronomically justified:

| Botanical name | German name | `default_rotation_break_years` |
|---|---|---|
| Brassicaceae | Kreuzblütler | 4 |
| Solanaceae | Nachtschattengewächse | 3 |
| Apiaceae | Doldenblütler | 3 |
| Amaryllidaceae | Lauchgewächse | 3 |
| Fabaceae | Hülsenfrüchtler | 3 |
| Amaranthaceae | Fuchsschwanzgewächse | 3 |
| Cucurbitaceae | Kürbisgewächse | 2 |
| Asteraceae | Korbblütler | 2 |
| Poaceae | Süßgräser | – |
| Lamiaceae | Lippenblütler | – |
| Caprifoliaceae | Geißblattgewächse (Feldsalat) | – |
| Boraginaceae | Raublattgewächse | – |
| Polygonaceae | Knöterichgewächse | – |
| Malvaceae | Malvengewächse | – |
| Montiaceae | Quellkrautgewächse | – |
| Tropaeolaceae | Kapuzinerkressengewächse | – |

**The default breaks are initial reference values, not verified data.** They
still have to be checked against LfL Bayern and Bio Austria through the
`crop-data` workflow (see [rfc-crop-taxonomy-admin-api.md](./rfc-crop-taxonomy-admin-api.md))
before a rotation check relies on them. `NULL` means "no default" (unknown).

**Definition of `rotation_break_years`** (same on `Crop.rotation_break_years`
and `PlantFamily.default_rotation_break_years`): the number of **calendar
years without this plant family on the same bed in between**. A family grown
last in year *Y* may be grown again from year *Y + break + 1*. A source that
says "only every 4 years" therefore means a break of **3**. The **effective
break** of a crop is its own (effective, i.e. Kultur-resolved for a linked
Sorte) `rotation_break_years`, otherwise its family's default, otherwise none
— `resolve_effective_rotation_break_years()` in `crop_inheritance.py`,
mirrored by `resolveEffectiveRotationBreakYears()` in
`frontend/src/crops/plantFamilies.ts`, and exposed read-only as
`CropSerializer.effective_rotation_break_years`. The bed-level rotation check
that uses these values is described in [crop-rotation.md](./crop-rotation.md).
In the crop form the definition lives in the tooltip of an info button next to
the "Anbaupause (Jahre)" label (the shared `FieldInfoButton`, #1342) (plus "Standard für {Familie}: {n} Jahre."
when the family has a default), not in a helper text under the field; the
family default stays the placeholder of an empty field. A read-only field (a
linked Sorte) shows no icon of its own — the section heading's icon explains
it.

**API.** `crop_family` is read and written as the botanical name
(`PlantFamilyField`: case/whitespace-insensitive, `""`/`null` clear it, any
other unknown value is a `400` naming `/api/plant-families/`). Responses add
`crop_family_display_name` (the row's own family in the request language).
`GET /api/plant-families/` lists every family with `display_name`,
`translations`, `default_rotation_break_years` and `is_common`; the list
remains read-only, unpaginated, and on both API-token allowlists. The separate
translation action does not accept project tokens or non-admin accounts. The
crop serializers load the list once per response (`get_plant_families_by_key`),
so the list endpoints pay two constant queries for it. Imports are more lenient
than the plain API: the agent import (`crop_import/analysis.py`) and the
crops-page spreadsheet import map attested vernacular names and unambiguous
synonyms ("Kreuzblütler", "Cruciferae", "IJskruidfamilie") to the botanical
name with the same rule as `coerce_plant_family_key()`.

**Generic copy/compare code.** Publishing, pulling, syncing, revisions and the
inheritance service move field values around by name. They read and write
`crop_family` through `get_crop_field_value()` / `set_crop_field_value()` /
`crop_model_kwargs()` (`farm/models/crops.py`), which use the raw key
(`crop_family_id`), so payloads, diffs and snapshots keep a plain string
under the field name `crop_family` and no `PlantFamily` row is loaded.
`Crop._SOURCE_DIVERGENCE_TRACKED_FIELDS` names it by its attname, like the
other foreign keys there.

**Migration of the old free text** (`farm.0112_crop_family_plant_family_reference`):

- The old text column is renamed to `legacy_crop_family` (read-only,
  `editable=False`, shown read-only in the crop admin and returned read-only
  by the crop API) so nothing is lost. It is temporary and can be dropped in a later release once
  the unmapped values below are resolved.
- `resolve_plant_family_key()` (`crops/plant_families.py`) maps the text:
  botanical names, German and English display names, common variants and
  historical synonyms ("Kreuzblütengewächse", "Kohlgewächse", "Leguminosen",
  "Schmetterlingsblütler", "Gänsefußgewächse", "Zwiebelgewächse",
  "Alliaceae", "Umbelliferae", "Compositae", "Valerianaceae", …), compared
  case-, whitespace- and umlaut-insensitively. A compound value
  ("Kreuzblütler (Brassicaceae)") maps only when every part names the same
  family. Ambiguous names ("Liliengewächse", which covered onions *and*
  asparagus) are deliberately not mapped.
- Private and public crops (soft-deleted ones included) go through the **same**
  rule, so an imported copy and its library entry end up on the same family
  and the 4-case update model sees no spurious `crop_family` difference.
- Unmapped values leave the reference empty and are printed with the affected
  row ids. The form shows the old text as a hint ("Bisheriger Freitext …")
  until a family is chosen.
- Pending public edit proposals are re-keyed the same way (approval
  re-validates them); an unmappable family is dropped from the proposal.
- Old data written before the switch is mapped on the way back in as well:
  restoring an old `PublicCropRevision` or a crop history entry
  (`coerce_plant_family_key()`), and persisted crop-page filters holding free
  text are dropped (`isBotanicalFamilyKey`).

### Seed type (Saatguttyp)

`seed_type` on `Crop` and `PublicCrop` says whether a Sorte is open-pollinated
(`open_pollinated`) or an F1 hybrid (`f1_hybrid`). It is always set explicitly,
never derived from the name ("F1" in a variety name sets nothing). It is not
the supplier [seed status](supplier-seed-status.md), which describes one
supplier's offer.

- **Unknown is blank.** A blank value is stored and sent as `''`, so it counts
  as unset: an unknown value is never pushed over a library value and cannot be
  pinned. A literal `unknown` would be a real value to `is_unset_crop_value`.
- **Sorten only.** `Crop.clean()` and `PublicCropUpdateSerializer` reject a value
  on a row without a variety. The field is in none of the inheritance lists
  (`CROP_INHERITABLE_FIELDS`, `VARIETY_INHERITABLE_FIELDS`,
  `CROP_OPTIONAL_GENERAL_COPY_FIELDS`), so it is absent from `effective_values`
  and a new Sorte starts blank.
- **Library.** It is a normal copy field between a Sorte and a variety entry, so
  publish, import, diff, pull, push, pinning and revisions follow the 4-case
  update model. `VARIETY_ONLY_COPY_FIELDS` keeps it off species-level entries: the
  payload blanks it there, and against such an entry it is neither compared,
  pushed, proposed nor overwritten by an update. A Sorte linked to a general
  entry therefore keeps its value and shows no permanent difference.
- **Identity correction.** A relink that makes an entry general clears its
  seed type in the relink revision. The preceding revisions keep their original
  values. Fresh project copies ignore a stray seed type on a legacy general
  entry, and linked local varieties keep their name and seed type when synced.
- **Filter.** A plain select in the crop list and library filter menus, not the
  trait filter of [the RFC](rfc-variety-trade-names.md#71-variety-list-with-trait-filter),
  which is not built. "Unbekannt" is its own option, so a Sorte without a value
  is never treated as a different type. Only rows with a variety match.

To inventory older general entries that stored a seed type, use the read-only
query `PublicCrop.objects.filter(variety_normalized='').exclude(seed_type='')`.
For a published entry, an authorized edit that explicitly sets `seed_type`
to `''` records the correction as a new revision.

### Site, life cycle and plant health

Site fields are shared by `Crop` and `PublicCrop` (#838). `light_requirement`
stores any selection of `full_sun`, `partial_shade` and `shade`.
The single-choice fields remain
`water_requirement` (`low` / `medium` / `high`), `life_cycle` (`annual` /
`biennial` / `perennial`), `winter_hardiness` (`hardy` / `with_protection` /
`not_hardy`). `pests_diseases` is free text. Blank means unspecified. Clearing
all light choices on a variety restores inheritance. Selecting even the same
choices as the parent stores an explicit override.

- **Life-cycle selection (#1008, #2395).** The shared project/library form
  offers Annual, Biennial and Perennial (blank still means unknown). Since the
  life cycle no longer decides how a crop is planned (#2395), Biennial is an
  ordinary choice again; #1008 had hidden it for new selections. Next to it
  the form shows the planning type: the project's default (*Planungsart*,
  blank shows as single-cycle, a species-linked variety may inherit its
  Kultur's) or, in the library form, the optional recommendation
  (*Empfohlene Planungsart*). The standing time and the perennial harvest
  fields follow the planning type, not the life cycle. Current crop/library
  filter popovers have no life-cycle selector; this change does not introduce
  one.
- **Recurring perennial harvest.** In the shared timing form, the start and
  end fields accept a localized month and day by typing or through a calendar
  picker. Errors appear on the affected endpoint. Both dates may be blank, and
  either date alone requires its counterpart. The two fields store one
  `annual_harvest_window` (`MM-DD/MM-DD`) and share its inheritance and pin.
  The window supports February 29 and can cross the calendar-year boundary.
  Years until first harvest accepts a nonnegative whole number or a blank value.
  Page help on Crops and Crop Library explains annual window rollover and
  first-harvest eligibility. Standing time puts its calculation hint on the
  field's info button and shows validation below the input.
- **Inherited, not species-invariant.** They are in `CROP_INHERITABLE_FIELDS`
  (and the frontend's `VARIETY_INHERITABLE_FIELDS`): a Sorte shows its Kultur's
  value until it sets its own, because varieties can differ (a more
  winter-hardy leek, a variety resistant to a disease). They are not locked on
  linked Sorten the way `crop_family` is.
- **Library.** Normal copy fields (`CROP_COPY_FIELDS`,
  `PUBLIC_CROP_EDITABLE_FIELDS`, proposable), so publish, import, diff, pull,
  push, pinning and revisions follow the 4-case update model. Older revisions
  without the keys restore as blank.
- **Spreadsheet and API.** The existing light column accepts localized choices
  separated by the canonical in-cell list delimiter `;`. Legacy headers and
  single values are still accepted. JSON accepts a scalar or a list. The crop
  and library endpoints keep a string for zero or one choice and use an array
  for several. Existing scalar snapshots restore to a one-choice list.
- **Planning.** [Site suitability](./growing-area-site-conditions.md#site-suitability-in-planning)
  compares the effective crop light and water choices with the selected bed.
  The life cycle is botanical information only. How a crop is planned is its
  planning type (#2395, [data model](./data-model.md#planning-type-2395)).
- **Recommended planning type.** `PublicCrop.recommended_planning_type`
  (`single_cycle` / `perennial`, optional) is edited and moderated in the
  `life_cycle` provenance group and inherited by a variety entry from its
  general entry; without one the recommendation is single-cycle. It is
  editable library data (`PUBLIC_CROP_EDITABLE_FIELDS`, proposable,
  revisions) but **not** a copy field: a crop imported from the library
  starts with the effective recommendation as its own `Crop.planning_type`,
  and afterwards neither the update diff, pull, push, pins nor `public-sync`
  touch the project's default. A new library entry is seeded with the
  publishing crop's chosen default.

### Project-only crop data

Some crop data deliberately never reaches the crop library: it is left out of
publishing, the library import, the sync (`public-sync`, pull and push), the
update diff and the sync dialogs.

- **Timing windows** (`CropTimingWindow`: Anzucht, Direktsaat, Pflanzung, Ernte).
  Sowing and planting times depend on the local climate (altitude,
  last frost date, greenhouse), not on the country, so windows copied from
  someone else's farm would mislead. They are a related model, not a `Crop`
  column, so no copy/compare field set (`CROP_COPY_FIELDS`,
  `public_crop_update_changes()`) ever lists them; keep it that way. Windows
  relative to the last frost date, which the library could carry, are
  planned in #872. Rules: [timing-windows.md](./timing-windows.md).
- **Growing methods** (`CropGrowingMethod`, with their own windows), for the
  same reason and also a related model. Rules:
  [growing-methods.md](./growing-methods.md).
- **Tags** and **display colour**, see [crop-tags.md](./crop-tags.md) and the
  compared set above.
- **Planning type** (`Crop.planning_type`) after the first import: the
  library's recommendation only prefills it (see above).

## 1. The current situation (before this pass)

The domain split the long-term vision asks for — a public Crop Library
vs. project-scoped Farm Planning — **already existed at the data model
level**, just not as a formalized service/app boundary:

- **`Crop`** (`backend/farm/models/crops.py`) is project-owned: it has a
  required `project` FK. Every project has its own private copy of every
  variety it grows, with growing parameters, supplier links, seed
  packages, and revision history (`CropRevision`). This is Farm
  Planning data.
- **`PublicCrop`** (same file) is the shared library: no `project` FK
  of its own, only nullable *provenance* links (`source_project_crop`,
  `source_project`) recording where a published entry came from. This is
  Crop Library data.
- A bridge, `backend/farm/services/public_crops.py`, copies data both
  ways: `publish_crop_to_public_library()` (a project's `Crop` →
  the library) and `import_public_crop_into_project()` (a library
  entry → a new project-owned `Crop`).
- `PublicCropViewSet` (`/api/public-crops/`) was already read-only
  and required only authentication — no project scoping at all, since a
  published crop isn't owned by any one project.
- The frontend already has an equivalent precedent for "routes outside
  the authenticated app": `frontend/src/pages/public/` (landing page,
  imprint, privacy policy) and `frontend/src/pages/auth/` (login,
  registration, ...) both render outside `/app`, gated only by
  `<ProtectedRoute />` wrapping the `/app` branch specifically. `/app` is
  already the prefix for the entire authenticated Farm Planning app; `/`
  is already the public root.

So the real work here was formalizing an existing, correct data split
into an explicit service/app boundary — not inventing the split from
scratch.

## 2. What this pass added

### Backend — a new `crops` Django app

`backend/crops/` is a real Django app (`INSTALLED_APPS`). It owns the official
language-independent species list used at the publishing boundary, plus the
moderator-access queue. `PublicCrop` stays in `farm.models` — moving that
existing model to a different app changes its migration state and (without
careful `SeparateDatabaseAndState` migrations) its `app_label`-derived
`db_table`. That's a real risk to existing data, and still isn't
justified until the crop library is actually extracted into its own
service.

```
backend/crops/
  apps.py          CropsConfig
  models.py        CropSpecies              official species list (published /
                                             proposed / rejected), used by the
                                             Publishing Wizard
                   CropSpeciesTranslation   (species, language_code) → common_name,
                                             regional_names, synonyms/search index
                   PublicLibraryModeratorRequest  moderator-access requests
  permissions.py   is_public_library_moderator() / is_public_library_admin(),
                    the `Public Library Moderators` group and the
                    `crops.moderate_crop_species` permission
  migrations/data/ frozen bootstrap snapshot (species_bootstrap_v1.json) of
                    the starter species catalogue, read only by historical
                    migrations — never edited, see its README
  services.py      list_published_crops(), get_published_crop(),
                    find_exact_crop_match() — reads farm.models.PublicCrop,
                    trade-name queries; late bridge calls finish/cancel
                    species relinks and remove rejected entries
  serializers.py   CropSerializer (read-only; deliberately excludes
                    source_project/source_project_crop — see §3),
                    CropSpecies + moderator-request serializers
  views.py         CropViewSet (ReadOnlyModelViewSet, IsAuthenticated)
                    CropSpeciesViewSet (list/propose + moderator approve/reject)
                    PublicLibraryModeratorRequestViewSet (request/mine +
                     admin approve/reject)
  urls.py            router → /api/crop-library/
  species_urls.py    router → /api/crop-species/
  moderation_urls.py router → /api/public-library/moderator-requests/
  migrations/, tests/
```

Note that only `CropViewSet` is read-only. `CropSpeciesViewSet` and
`PublicLibraryModeratorRequestViewSet` are `ModelViewSet`s that accept writes
(species proposals, moderation decisions, access requests), so "the crops app
is a read-only surface" — true when this doc was first written — no longer
describes it.

The `/api/crop-library/` surface is **additive**: `/api/public-crops/` keeps working
exactly as before (still defined in `farm/crops/views/public.py` and mounted
through `farm/urls.py`, untouched) — the current frontend keeps using it.
`/api/crop-library/` and `/api/crop-library/<id>/` are parallel endpoints with the same
`IsAuthenticated` requirement as everything else — **not actually public yet**.
Making them public later is a one-line permission-class change, not a rewrite.

`config/settings.py` (`INSTALLED_APPS`) and `config/urls.py` register the app.
All three crops mounts exist twice in `config/urls.py`, plain and
legacy-prefixed, matching how `farm.urls` is already double-mounted.

### Frontend — `frontend/src/crop-library/`

```
frontend/src/crop-library/
  api/cropsApi.ts        client for /api/crop-library (list/get/match) —
                         still NOT wired into any page; only its own test
                         imports it
  components/
    PublicCropLibraryDialog.tsx     the quick import picker, moved from
                                        src/crops/ (see §3)
    PublicCropFiltersPopover.tsx    library filter UI
    MultilingualTextFieldSection.tsx   per-language text editing
    publicCropLibrary/                 detail/discussion/version building
                                        blocks (CommentForm, DiscussionComment,
                                        VersionCard, ImportConflictDialog,
                                        DetailPrimitives, the mobile selector,
                                        formatters)
  pages/
    PublicCropLibraryPage.tsx      /app/crop-library — the full workspace
    PublicLibraryModerationPage.tsx /app/public-library-moderation
  hooks/
    usePublicCropDiscussion.ts  one public crop's discussion topics,
                                comments and versions: the REST loads,
                                the socket refresh, and the reloads that
                                follow a comment or topic mutation
  publicCropDisplay.ts, publicCropFilters.ts,
  publicCropListMerge.ts, publicCropLibraryCommandSpecs.ts
  index.ts               barrel (mirrors src/crops/index.ts's convention
                         of exporting only the public-facing pieces)
```

`cropsApi.ts` exists so future code has somewhere to import from, but
`Crops.tsx` / `PublicCropLibraryDialog` still call the existing
`publicCropAPI` in `api/api.ts` — switching the data source is a
separate, deliberate future step (see §5), not bundled into this
architecture pass.

`App.tsx` exposes `/app/crop-library` as an authenticated full-page public
library workspace. The existing
`PublicCropLibraryDialog` remains the quick import picker from the project
Crop Library page and links to the full page for details, version history, and
discussion. Until an entry is selected, its detail pane invites users to
contribute ("Die Kulturbibliothek wächst mit der Community", the same text in
every layout) and the import button's disabled tooltip asks for a selection;
the sharing hint below it is secondary (caption, `text.secondary`) and names the real
publish paths, rendering the list's "not linked" `CropLibraryStatusCircle`
inline (`aria-hidden`) next to "In Bibliothek teilen". It never points at the
⋮ menu, which has no publish entry (see "One control carries all of this").

## 3. The domain rule, and where it bites

The confirmed design is a modular monolith: reuse crop facts, forms and pure
display/validation helpers, while keeping project ownership and public
moderation workflows distinct. The application bridge owns interactions
between them. The [incremental boundary audit](crop-library-boundaries.md)
records the current dependencies and accepted exceptions (#1117).

Applied concretely:

- `crops/services.py` reads `farm.models.PublicCrop`, text normalization and
  trade-name query helpers. Species moderation intentionally makes late
  calls to `farm.services.public_crops` to finish/cancel relinks and remove
  rejected entries. The bridge imports species lookup at module scope; the
  reverse workflow calls stay late. This is a real logical dependency cycle,
  not evidence of a failing runtime circular import. Do not move transaction
  or project policy into a duplicate library implementation.
- Public contributor labels come from the model-free
  `accounts.public_identity.get_public_user_label`, shared by account and
  library serializers and anonymous-author classification. The old
  `farm.crops.serializers.public` import remains a compatibility alias, but
  `crops.serializers` no longer imports that web serializer module.
- Accepted adapters remain explicit: `crops/views.py` uses
  `accounts.demo_access` for guest-account restrictions; request-region
  resolution in `crops.serializers` can consult the optional active project.
  Shared companion notes, plant-family and crop-value helpers are reused.
  These are not permission-free replacements for the bridge.
- `crops/serializers.py`'s `CropSerializer` is **not** a re-export or
  subclass of `farm.crops.serializers.PublicCropSerializer`, even though
  they're currently near-identical — importing it would create exactly
  that backwards dependency. It's a small, deliberate duplication.
- `CropSerializer` also deliberately **excludes**
  `source_project_crop`/`source_project` (present in the legacy
  `PublicCropSerializer`) — those are project-provenance fields, and
  exposing them on the crop-library-facing surface would leak Farm
  Planning knowledge outward.
- The publish/import bridge itself (`farm/services/public_crops.py`)
  is **not** moved into `crops`. It inherently needs both `Crop` and
  `Project` — it's a bridge, not a pure citizen of either domain. It's
  called "farm's dependency on the crop library" already
  (`farm/crops/views/crops.py` imports it), which is the correct
  direction; deciding whether it should
  someday become a real network call (once crops is an actual separate
  service) is future work, documented in §5, not solved now.
  Pure snapshot encoding/comparison lives in the model-free internal
  `farm/services/public_crop_values.py`; the original helper names remain
  importable through the bridge façade. Locks, validation, permissions and
  writes remain in the application service.
- `frontend/src/pages/usePublicCropLibrary.ts` — the hook driving
  publish/import from the project Crop Library page — stays in `pages/` for the same
  reason: it's the Farm-Planning-side integration point, not
  crop-library-only logic (it reads/writes a project's `Crop` and
  needs a `selectedCrop`/`onImportSuccess` callback tied to that
  page's state).
- `frontend/src/crops/CropDetail.tsx` also stays where it is: it's
  reusable, prop-driven code, but the *data* it displays (a project's own
  crops) is Farm Planning data, not the library. Only
  `PublicCropLibraryDialog.tsx` — which genuinely only ever renders
  `PublicCrop[]` — moved to `crop-library/components/`.

## 4. Naming

The whole codebase now speaks "Crop". The domain concept used to be called
"Culture" — misleading in English, where it reads as microbiology or
anthropology — and was renamed end to end: models, serializers, viewsets,
services, URLs, query parameters, React components, hooks, API clients and
i18n keys. Highlights:

| Was | Is |
|---|---|
| `Culture`, `PublicCulture`, `CultureSupplierData`, … | `Crop`, `PublicCrop`, `CropSupplierData`, … |
| `/api/cultures/`, `/api/public-cultures/` | `/api/crops/`, `/api/public-crops/` |
| `cultureId`, `culture_id` | `cropId`, `crop_id` |
| `frontend/src/cultures/`, `Cultures.tsx`, `cultureAPI` | `frontend/src/crops/`, `Crops.tsx`, `cropAPI` |
| route `/app/cultures` | route `/app/crops` |

Tables, columns and the stored history/notification values moved with it
(`farm/migrations/0098`–`0100`, `notifications/migrations/0004`).

Two things shifted to make room, because the project-owned rows took over the
`crops` name: this app's read-only API moved from `/api/crops/` to
**`/api/crop-library/`**, and its frontend package from `src/crops/` to
**`src/crop-library/`**. `/api/crop-species/` and `/api/public-library/` are
unchanged. The `/app/crops` route alias for the library page is gone —
`/app/crop-library` is its only route, and `/app/crops` is the project crop
page.

German UI text (`"Kultur"`, `"Kulturbibliothek"`) is untouched, as required:
the rename covers i18n *keys* and interpolation placeholders only, never a
translated string.

### Deprecated aliases kept for the transition

A deploy restarts the backend but does not reload open browser tabs, and
external agent integrations are not ours to update, so every renamed public
name keeps a deprecated alias:

| Alias | Serves | Remove when |
|---|---|---|
| `/api/cultures/`, `/api/public-cultures/`, `/api/culture-supplier-data/` (`legacy_router` in `farm/urls.py`) | Browsers still on the pre-rename bundle | No pre-rename bundle can still be open |
| `/api/culture-imports/…` | External agents, plus drafts created before the rename — migration 0100 keeps their stored preview applicable, which only helps if the apply path still resolves | Agent integrations are updated |
| `ws/public-cultures/<id>/discussions/` (`config/routing.py`) | Open discussion sockets from a pre-rename bundle | As above |
| Route `/app/cultures` → `/app/crops`, query `?cultureId=` → `?cropId=` (`App.tsx`, `compat/legacyCropNames.ts`) | Bookmarks and pasted deep links | Judged not worth keeping |
| Storage keys `selectedCultureId`, `selectedPublicCultureId`, `culturesDetailFiltersV1` (`compat/legacyCropNames.ts`) | A returning user's selected crop and saved filters; read-through, so each browser migrates once | Long enough that returning users have all migrated |

The legacy API routes live on a `SimpleRouter`, so they stay out of the
browsable API index and only the current names are discoverable.

**One thing did change meaning rather than move:** `/api/crops/` used to be
this app's read-only library surface and now serves project-owned crops. A
client that predates the rename gets a 200 with different data instead of a
404. Live exposure is nil — `cropsApi` had no callers outside its own test —
but it is the one rename in this set that a stale client cannot detect.

## 5. Deliberately NOT done (and why)

| Not done | Why | Future path |
|---|---|---|
| Moving `PublicCrop` (or `Crop`) into `crops.models` | Changes migration state / `app_label`-derived `db_table`; real risk to existing data for zero current benefit | A dedicated migration using `SeparateDatabaseAndState` to move the model's Django state into `crops` while keeping (or explicitly renaming, in one controlled step) the actual table |
| Removing/renaming `/api/public-crops/` | Would break the current frontend (`publicCropAPI`) — a functional change the task forbids | Once `Crops.tsx`/`PublicCropLibraryDialog` are switched to `cropsApi`/`/api/crop-library`, deprecate and remove the legacy path |
| Switching the frontend to actually call `/api/crop-library` | Not required to "prepare" the architecture, and swapping a working data source is exactly the kind of change to do deliberately and separately, with its own testing pass | Point `Crops.tsx` at `cropsApi` instead of `publicCropAPI`, delete the old client, delete `/api/public-crops/` |
| A public, unauthenticated `/crops` route/page | The current collaboration and import workflow still needs an authenticated user and active project context | Split browsing from importing later: expose read-only public pages under `/crops`, keep project import under `/app` |
| Splitting `i18n/locales/*/crops.json` into a separate crop-library namespace | Namespace holds both library- and farm-planning-flavored strings today; splitting now is pure churn for zero user-visible benefit | Split when `crop-library/pages/` gets real UI text to hold |
| Moving `Crop`/`CropViewSet`/`CropSupplierData`/`SeedPackage` into `crops` | These are genuinely Farm Planning (project-owned, or only meaningful attached to a project-owned `Crop`) — moving them would be the large, risky refactor the task asks to avoid | Not planned; these belong in Farm Planning long-term too |
| Fixing the crop library's cross-import of the markdown helpers from `components/data-grid/markdown` (today in `LocalizedMarkdownNotes.tsx`, formerly in `PublicCropLibraryDialog.tsx`), or its two pre-existing `react-hooks/set-state-in-effect` lint errors | Both pre-date this move (confirmed by lint-checking the file at its old path before moving it) — fixing them isn't in scope for an architecture-only pass | A future cleanup could move the markdown helper to a shared, domain-neutral location |

## 6. Current user-facing surfaces

- The API paths are `/api/crops/...` (project-owned crops, formerly
  `/api/cultures/...`), `/api/public-crops/...` (formerly
  `/api/public-cultures/...`) and `/api/crop-library/...` (this app's
  read-only surface, formerly `/api/crops/...`). New collaboration actions are additive child endpoints on
  `/api/public-crops/<id>/`.
- The project Crop Library page still uses `PublicCropLibraryDialog` for quick
  import into the active project.
- `/app/crop-library` is the full authenticated library workspace for
  browsing, importing, discussing entries, editing public crop data directly,
  reviewing versions, and restoring older versions.
- Library lists order species by the name shown in the UI language and varieties
  by their name (`buildCropHierarchy(crops, language)`, #3318), not by the API's
  order of the contributed names. Both surfaces load the whole catalogue before
  sorting; a paged list would need the same order from the server. My crops
  passes no language and keeps its load order.

## 7. Publishing Wizard quality gate

Publishing a project-owned `Crop` is no longer a direct copy action from
the project Crop Library page. The frontend opens `CropsPublishingWizardDialog`,
which keeps the normal path intentionally small: the user selects the
official `CropSpecies` and clicks publish. New publications and species or
plant-health name proposals automatically use the current UI language; these
dialogs have no language selector or original-language summary. Linking and
synchronizing an existing entry preserve its language metadata and stored
content without automatic translation.
The wizard follows the project crop's granularity: a crop without a variety
publishes a general entry; a Sorte publishes its variety. There is no separate
"general crop or variety" choice in the UI. The dialog runs
`/api/crops/<id>/publish-public/preview/` automatically on open and whenever
the species or inline gap inputs change, returning both blocking and
non-blocking gaps in one response:

- official `CropSpecies` selected;
- a supported original language supplied automatically from the current UI language;
- public-library **required (blocking)** fields complete: `growth_duration_days`,
  the value of the crop's only or default cultivation type
  (or, for perennial crops, `annual_harvest_window` instead) and `variety` for
  a variety-level publication. Missing required fields appear together with
  inline inputs directly inside the dialog.
- The dialog asks only for required fields: a missing required field is shown
  as a plain outlined input, fixed at dialog open (it stays visible while the
  user types) and no recommended or optional timing fields are offered
  (#2629; the former `missing_recommended_fields` payload is gone).
- Required fields are checked against the crop's *effective*
  value, so a Sorte that inherits timing from its general Kultur passes the
  gate and the published entry stores the resolved value
  (`get_public_required_field_gaps` / `build_public_crop_payload` resolve
  through `resolve_crop_field`).
- Values entered in the dialog's inline inputs stay in dialog state while
  re-running `publish-public/preview/` (`field_updates` overlay, never saved
  silently) and are persisted on the user's private `Crop` atomically inside
  `publish-public/` when the user explicitly confirms publication.
- no published public duplicate for the same `CropSpecies` + normalized
  variety.

`can_publish` is derived from `blocking_reasons`, a list of machine-readable
codes with one entry per failed check: `missing_crop_species`,
`crop_species_unavailable` (a species was requested or is linked but is
rejected or unknown), `missing_original_language`, `missing_required_fields`
and `duplicates`. `can_publish` is false exactly when the list is non-empty, so
no rejection is ever unexplained — duplicates are only detected once a species
is known, which is why a missing species has its own code instead of showing
up as an empty duplicate list. The same `checks` object travels in the 400
`public_crop_publishing_checks_failed` response; the frontend turns the codes
into localized sentences in `crops/publishChecks.ts` and never displays the
English `detail`.

The initial wizard has one species dropdown, without a second library-target
or existing-variety selector. Once a species is chosen, its published entries
are loaded through all result pages. A unique entry with the project's exact
normalized variety (blank for a general crop) becomes the link target. The
main action then reads "Weiter zum Abgleich" instead of offering a new
publication. Failed lookups block publication and offer retry; an in-flight or
stale lookup cannot be interpreted as absence of an entry.

On opening, a unique exact species name or alias match is preselected without
requiring the user to pick the same name again. The selected species dropdown
starts closed; the user can publish a new entry with the final action or change
the species explicitly. When exactly one published entry matches the crop's
granularity and variety, the existing field comparison opens directly instead. An existing
`crop_species` identity takes precedence over names. Similar names, ambiguous
aliases and incomplete species-search pages still require an explicit species
choice; multiple matching library entries never choose a link target automatically. Typing or choosing manually stops this shortcut
for that opening; returning from the comparison keeps the explicit choice.
Initial linking preselects "Nur lokal" for private-only, pinnable values such
as notes, so confirmation preserves them without publishing them or leaving a
pending contribution. Empty local values keep the library choice; the picker
respects the preview's disabled keep/share and pin choices. The explicit
"keep now, compare later" choice still leaves a real outstanding difference
and therefore a push indicator. A fully resolved comparison, including local
pins, returns the crop and its list icon to "Aktuell".

These lookups and comparisons do not write the crop. Only final confirmation
links it and applies the chosen values atomically; cancel discards staged
mappings. A new publication records its library link through the existing
publication service. Existing duplicate checks and version/timestamp conflict
handling remain authoritative if an entry changes after discovery.

The species `Autocomplete` keeps its proposal button in a fixed footer outside
its scrollable results (`AutocompleteActionPaper`, shared with plant-health
mapping). Partial matches leave it available; an exact existing name or alias
suppresses a duplicate proposal. The action uses the typed name and is reached
with Tab, then activated with Enter or Space. Tabbing alone does not submit or
select a proposal. Its accessible name names the proposed species. The popup
stays inside the dialog's focus boundary while fixed positioning and viewport
constraints prevent the dialog's scroll container from clipping the action,
including in short phone landscape. When private health mappings precede the
species field, the species popup opens on explicit focus instead of covering
those mappings on mount. Proposal errors remain at the input.

The proposal is **not** sent when that footer action is activated. It only puts
the wizard into "propose a new species" mode: the typed name stays in the
field, a hint explains what will happen, and the dialog's main button changes
to "Kulturart vorschlagen". Pressing it files the proposal *and* publishes the
variety under it in one action. Submitting on pick (the earlier behaviour)
meant a user who then closed the wizard left a stray proposal in the
moderation queue for a variety that was never published.

A user does not have to wait for moderation to publish once they've proposed
a species: `resolve_publishing_crop_species()` (`farm.services.public_crops`)
accepts a `CropSpecies` in either `PUBLISHED` or `PROPOSED` status as a
publish target (`PUBLISHABLE_CROP_SPECIES_STATUSES`) — `REJECTED` species
remain excluded. `PROPOSED` already is the "pending moderation" state
(`CropSpecies.STATUS_PROPOSED`); no separate status was introduced for this.
On the frontend, a successful proposal immediately appends the new species to
the wizard's local options and selects it, so publishing continues right away
instead of staying blocked; a dismissible success `Alert`
(`library.publishWizard.proposedSpeciesNotice`) explains that the variety
will appear provisionally under the not-yet-approved species name. This is
safe because `CropSpeciesViewSet.approve()`/`reject()`
(`backend/crops/views.py`) mutate the same `CropSpecies` row in place — the
id never changes — so once a moderator approves the species, everything
already published under it (including the general entry auto-created below)
keeps working with no relinking; nothing else in the publish path
(`detect_public_crop_duplicates()`, `ensure_general_public_crop()`,
`PublicCropViewSet`'s list queryset) filters on `crop_species.status` at
all, so this was already the only gate. `CropSpeciesViewSet.get_queryset()`
still hides non-`PUBLISHED` species from every other user/surface (including
the wizard's own initial species list) until a moderator approves or rejects
them, so a pending species is not otherwise discoverable/searchable in the
meantime.

Species proposals are language-aware at the review boundary. When the wizard
creates a proposal it stores the typed name as a `CropSpeciesTranslation` in
the currently selected original language, so an English publication pre-fills
the English name and a German publication pre-fills the German name. A
moderator cannot approve the proposal until all
`REQUIRED_PUBLIC_CROP_SPECIES_LANGUAGE_CODES` (`de`, `en`, `fr`, `es`) have non-empty names; `CropSpeciesViewSet.approve()` writes
those translations in the same transaction as the status change and uses the
English common name as the canonical `CropSpecies.name`. That keeps approved
species immediately usable in the four required languages instead of
publishing a single-language lookup row that has to be cleaned up later. The
list stays explicit rather than following `SUPPORTED_LANGUAGE_CODES`, so a new
UI language does not silently block every older proposal.
The approval merges each sent language field by field into the stored
translation: `synonyms` and `regional_names` that a request leaves out keep
their stored values (for example aliases written through the crop library API
before review), while a field that is sent, even empty, replaces the stored
one.

The moderation queue's approval dialog also lets the moderator correct the
Latin name (`scientific_name`) above the language fields; `approve()` stores
it when the request sends one and leaves it untouched when it does not (bulk
approval). A Latin name is deliberately **not** a species identity — cabbage,
kale and kohlrabi are all *Brassica oleracea* — so the duplicate check above
still runs on the common names only. A Latin name that published species
already carry is therefore **information**, not a blocker (#2791): the approval
dialog shows "Gleiche botanische Art wie: …" with a link per species (or the
flagged species group instead of the list) and approves in one click. The
information comes from `GET /api/crop-species/{id}/shared-scientific-name/?scientific_name=…`
(moderators only, read-only, proposals included).

Only a **real duplicate signal** asks for a confirmation: besides the shared
Latin name, a common name, synonym or regional name of the species (as
approved) is similar to one of those of a sharing species. The similarity is
the one of the proposal hint `similar_species` (`crops/species_similarity.py`:
the sharing species' name contains the proposed one, or a typo-sized edit
distance), in any language and directional on purpose, so "Snackgurke" is not
similar to "Gurke". The check lives in `crops/shared_scientific_name.py`. In
that case `approve()` answers 409 `shared_scientific_name` with `species`,
`species_total`, `species_group` and `duplicate_signals` (the own name, the
resembling name and the species), the dialog names species and names, the
button turns into "Trotzdem annehmen", and the repeated request carries
`confirm_shared_scientific_name`. Editing the name again drops the
confirmation. Before #2791 every shared Latin name answered 409; an agent client
that sends `confirm_shared_scientific_name` keeps working unchanged.
`PATCH /api/crop-species/{id}/` applies the same rule when it changes the
Latin name of a published species (409 `shared_scientific_name` with the same
payload, repeated with `confirm_shared_scientific_name: true`; the species
editor shows the same warning with "Trotzdem speichern"). Bulk approval sends
no Latin name and is never asked.

Both approval forms (the moderation queue's dialog and the relink dialog
below) use the shared `SpeciesApprovalFields`: per language the common name and
the synonyms, plus the Austrian and Swiss regional names on the German
translation, all prefilled from the proposal and editable. The form sends
every language with its synonyms and regional names, so approving never drops
aliases a proposal already carries. The queue's proposal table shows one chip
per required language, so a moderator sees missing translations before
opening a proposal; hovering, focusing or tapping a chip shows that
language's name, synonyms and regional names. A "show all languages" switch
(remembered in the browser under `moderationSpeciesAllLanguages`) replaces the
chips with one column per language, so a large batch of proposals can be
checked language by language before approving them together.

The queue can also approve several proposals at once. Only proposals that
already have a name in every required language are selectable; after a
confirmation listing the names, the frontend calls the unchanged `approve()`
endpoint once per proposal with its stored names, synonyms and regional names
(the payload the single dialog would send unedited). Calls run one after the
other so a failure, such as a duplicate name, only affects that species; the
result snackbar names the failed ones and they stay selected in the reloaded
queue. There is no bulk endpoint.

### While a species is `PROPOSED`

Publishing under an unreviewed species is allowed, but everything that treats
the species as *settled reference data* is not. The state is visible and the
three affected actions are blocked on both sides:

- **Visible.** `PublicCropSerializer.crop_species_status` and
  `CropSerializer.public_crop_species_pending` expose it. The frontend
  renders "Vorschlag in Prüfung" through one shared `CropSpeciesPendingChip`
  — as a labelled chip in the library detail header and on the proposer's own
  crop, and icon-only (tooltip + `aria-label` carry the text) on the crop
  list row, where the sidebar is 230px wide on `md` and a labelled chip would
  push the crop name out. There the icon takes the slot the "(N)" variety
  count normally occupies instead of trailing it, so pending and non-pending
  rows stay aligned; the count still shows alongside the icon once the
  species has more than one variety (`CropHierarchyRow`'s
  `isPendingSuggestion` prop), so that number isn't lost.
- **Blocked.** Import, the library update/sync, and starting or answering a
  discussion. The UI disables the controls with a tooltip; the backend rejects
  the same three with 409 `crop_species_pending`
  (`PublicCropViewSet._crop_species_pending_forbidden`), so the disabled
  button is a hint rather than the actual protection. Reading an existing
  discussion stays available.
- **Self-clearing on approve.** `approve()` moves the row out of `PROPOSED`,
  which lifts every block above without any per-object cleanup — the gate
  reads the species' current status, it does not cache a flag.
- **Cleaned up on reject.** `reject()` also moves the row out of `PROPOSED`,
  but a rejected species is never a valid thing to keep publishing under, so
  it goes further: `crops.services.remove_public_crops_for_rejected_species()`
  runs every `PublicCrop` still `published` under that species through the
  same path as a manual moderator removal
  (`farm.services.public_crops.remove_public_crop()`, reason
  `species_rejected`) — or, if the acting moderator happens to be the
  entry's own contributor, the self-service withdrawal path instead, since
  `remove_public_crop()` checks contributorship before moderator rights.
  Both are non-destructive: the entry stays in the moderation queue's
  "removed" list, and `restore/` refuses it with 400 `crop_species_rejected`
  while the species remains `REJECTED` (otherwise
  `visible_public_crop_species_query()` would still hide the republished entry
  while dropping it from the removed list). Once the species is proposed again
  or approved, the entry can be restored from the moderation queue or the
  library page (#3399). This exists because
  `PublicCrop.display_name()` always defers to the linked species' name
  (see below) — without this cleanup, an entry published while a proposal was
  still under review would keep showing the rejected species' name forever.
- **Confirmed before reject (#3245) and short undo window (#3400).** Because
  rejecting removes other contributors' published entries, the moderation page
  first counts the published entries of the species
  (`GET /public-crops/?crop_species=<id>&page_size=1`, the same set the removal
  takes) and asks for confirmation when there are any. Without entries,
  **Reject** applies at once, like the other rejections on that page.
  In both cases, `reject()` issues a short-lived `rejection_undo` token that the
  page offers for `REJECTION_UNDO_WINDOW_SECONDS` (12 s, shared with
  contribution rejection undo) and the server accepts for
  `REJECTION_UNDO_ACCEPTED_SECONDS` (17 s). It holds the proposer,
  removed-entry contributor, and cancelled-relink notifications until the
  accepted time is over (`visible_at`). Calling
  `POST /api/crop-species/<id>/undo-reject/` with that token within that time
  (same rejecting moderator, session-only) atomically restores the species
  proposal to `proposed` with cleared review metadata, republishes only the
  entries removed by that rejection, restores only the species relink requests
  cancelled by that rejection, and deletes the held notifications. If the window
  expired (`409 rejection_undo_expired`) or the species or any affected
  entry/relink changed in the meantime (`409 rejection_undo_conflict`), nothing
  is modified.

<a id="offered-and-accepted-undo-time"></a>

- **Offered and accepted undo time (#3475).** Both times are defined in
  `crops/services.py` and apply to species rejections, contribution rejections
  and approvals. Responses send the offered time as `window_seconds`; the stored
  `*_undo_expires_at`, the response's `expires_at` and the notifications'
  `visible_at` use the accepted one. The 5 s in between cover the response's way
  to the page, which starts counting only then, and a last-moment click's way
  back. The message closes at its own deadline (`DeleteUndoSnackbar`
  `expiresAt`): hover, focus and a background window do not extend it, and it
  checks the deadline again on returning to the page. If focus was inside it,
  focus returns to the decision list (`useDecisionFocus`).

Either decision also notifies the proposer through
`crops.services.notify_species_proposal_reviewed()` — see
[notifications.md](./notifications.md).

When publishing a variety and the species has no species-level ("general",
empty-`variety`) published entry yet, the backend
(`ensure_general_public_crop()` in `farm.services.public_crops`)
creates one automatically from the crop's own current values, in the same
transaction as the variety publish. If a general entry already exists for
that species, it is left untouched — publishing a variety never overwrites
another contributor's general data.

The auto-created entry takes its **values** from the Sorte, but records the
project's own general Kultur (when the project has one) as its
`source_project_crop`. That link is what the crop list reads back as
`owned_public_crop_id`, so the Kultur the user sees as published is
recognized as published: its badge-row action shows a "Kulturbibliothek
aktualisieren" state instead of "In Bibliothek teilen", and a later
publish from that Kultur updates the existing entry instead of tripping the
duplicate check. Without a general Kultur in the project there is
no other row to own the entry, so it stays linked to the Sorte. Migration
`0093_relink_general_public_crops` re-points entries created before this.

`ensure_general_public_crop()` returns the entry it created, and the publish
passes exactly that entry on to the general Kultur's sync link (§0, "This
link is recorded on publish") instead of looking the species' general entry
up again — a lookup would find whichever published general entry is newest,
including another contributor's. Because the entry's values come from the
Sorte, a general Kultur whose own values differ is linked without a baseline
and is offered the pull ("Kultur aktualisieren"), never a push of values it
never had.

`publish_as_general=True` remains supported by the backend (and by `publishPreview`/`publishPublic` in
`api/api.ts`) for backward compatibility, but the wizard no longer sends it.

`build_publishing_check_result()` also returns an optional
`general_crop_notice` (`public_crop_id`, `updated_at`, `is_stale`,
`is_incomplete`) whenever the species' general entry hasn't been updated in
over 24 months (`GENERAL_CROP_STALE_THRESHOLD_DAYS`) or is missing one of the
public-required fields. The wizard shows this as a dismissible info `Alert`
linking to `/app/crop-library?cropId=<id>` — it never blocks publishing.

Duplicate candidates (`DuplicateCandidate`/`PublicCropDuplicateCandidate`)
now carry an `is_mine` flag (`created_by_id == user.id`). Since a user's own
matching entry for the same source crop is already resolved as an update
target rather than surfaced as a duplicate, `is_mine: false` is the common
case in the blocking-duplicates list; the wizard renders each duplicate with
a "View entry" link to `/app/crop-library?cropId=<id>` so a name collision
with someone else's entry points at a concrete place to look, rather than
only naming it in text.

Each blocking duplicate also gets a "Mit diesem Eintrag verknüpfen" ("Link to
this entry") action, so a general Kultur that collides with someone else's
general public entry — the common case once `ensure_general_public_crop()`
has auto-created that entry from a Sorte someone else published first — is
never simply stuck behind the disabled submit button. Picking it fetches the
full `PublicCrop` and switches the dialog into a confirmation view instead of
opening a nested dialog: a heading, a sentence naming the local and public
entry ("Wähle für jeden abweichenden Wert, welcher gelten soll."), the
field-by-field sync component (below), and an info notice "Du kannst die
Verknüpfung später wieder aufheben. Bereits übernommene Werte bleiben dabei
erhalten." — the link can be removed again with "Verknüpfung aufheben" (§0,
"Removing a library link"), while `origin_type` flips to `imported` and stays
so. The "Sorten mitveröffentlichen" checklist stays
visible and keeps its selection; the CC BY-SA consent step is shown before the
final action only if at least one checked Sorte still needs to be newly
published — or at least one field is set to "Meinen Wert übernehmen", since
that contributes content too. The primary button reads "Verknüpfen" or
"Verknüpfen und Sorten veröffentlichen" depending on whether any Sorte is
selected, and "Zurück" returns to the (re-checked) warning view without
submitting anything.

**Field-by-field sync (`PublicCropSyncPanel`).** One shared component, used
here and in the "Mit Kulturbibliothek abgleichen" dialog below. It loads the
differences from `GET /api/crops/<id>/public-sync/` (which also answers for a
not-yet-linked candidate, comparing as if the link had set the entry's
species) and shows one row per differing field: the label, then the
"Bibliothek" and "Meine Kultur" values side by side, and the values *are* the
choice. Clicking a value selects that side. Each column speaks the colour of
its direction, the same as the crop list's status icon
(`publicCropSyncStyles.ts`): "Bibliothek" is pull (`info`, blue), "Meine
Kultur" is push (`warning`, orange), "Nur lokal" is `libraryLocal` (violet);
green does not appear in the panel. The headings show the direction icon, a
bold title and the bulk text button in that colour (text uses the palette's
dark shade, darkened until it reads at ≥ 4.5:1) above a small secondary
description, and stay visible while a long list scrolls (sticky). A chosen
value gets a border, a light tint and a check mark in its column colour, the
same in every column; an unchosen one keeps a thin neutral `divider` frame
and primary text, with a light column tint on hover, so it reads as
clickable; a disabled one shows disabled text. This replaced a full-width segmented toggle per row ("Aus
Bibliothek übernehmen" / "Meinen Wert übernehmen"), which repeated the column
headings in every row and, with one filled green bar per field, drew more
attention than the values themselves. Each side is a visually hidden native
radio (row = `radiogroup`, accessible names are the former toggle labels), so
focus, arrow keys and screen readers behave like any radio group; a click on a
link inside a Markdown value opens the link without switching sides.
In the sync of an already linked crop ("Mit Kulturbibliothek abgleichen",
`allowLocal`) each row has a third choice, "Nur lokal" (keep, do not share;
pin icon, the theme's violet `libraryLocal` colour): the column headings
carry an icon and a short description ("Bibliothek / in meine Kultur
übernehmen", "Meine Kultur / in der Bibliothek teilen", "Nur lokal /
behalten, nicht teilen"), the bulk buttons read "Alle aus Bibliothek", "Alle
teilen", "Alle nur lokal", already pinned rows start on "Nur lokal" with the
hint "bisher lokal fixiert", an info line in the violet tint (pin icon)
explains what a local value means while at least one row is on "Nur lokal",
and the summary gains "… Werte bleiben nur lokal." "Nur lokal" is disabled
with a tooltip for `name` / `variety`, for a row without a local value (which
also disables "Meine Kultur", see the empty-value rule above), and
for species-invariant fields on a Sorte. On phones the three headings put the
icon in front of the label. The link confirmation and the add-crop dialog
keep the two choices.

**Values a moderator did not accept (#3232, #3361).** `public-sync` and
`public-update` mark such a field (case 4b above) with `not_accepted` and
`moderator_note` (only the note written specifically for that field's group,
never a fallback to the contribution's general review note). The contribution's
general review note is returned separately once in top-level `moderator_notes`
(`[{note, fields}]`, grouped by note text with the listed fields it applies to)
and shown once above the list of values — naming the fields per note when
listed fields come from several contributions with different general notes. The
row says "Vorschlag nicht übernommen" and shows only its own field note below
it; "Meine Kultur" is described as "Erneut vorschlagen" and submits the value
like any other contribution, with its sources. Choosing "Erneut vorschlagen"
opens the optional **Quelle angeben (optional)** section automatically without
moving focus; the section stays optional, can be closed again, and disappears
when all fields return to "Nur lokal" or "Bibliothek". Both notes are only sent
to the contributor and to admins of the project the contribution came from, the
same readers as in "Beiträge aus diesem Projekt"
(`can_read_project_contributions`); other members get the mark with empty notes
and an empty `moderator_notes` list. A pinned field is not marked: that
decision is already made.

Preselection (`getDefaultSyncChoice` in `crops/publicCropSync.ts`):
- Initial linking and importing (`preferOwnValues: false`): only the library
  has a value -> library; only the local crop has one -> mine (or "Nur lokal"
  when `keepPrivateValuesLocally` is set during initial linking); both set and
  different -> library (library entries are reviewed data, #730).
- Syncing / contributing on an already-linked crop (`preferOwnValues: true`,
  opened via **Zur Bibliothek beitragen**, #3365): both set and different ->
  "Meine Kultur" (share) when `pushable`, otherwise "Nur lokal" where
  `pinnable`, otherwise library. Only the library has a value (empty local
  value) -> library with the other two options disabled and the empty-value
  tooltip. A value a variety only inherits from its private general crop
  (`local_inherited`) stays on the library side so it is never shared by
  accident (#2417). An already pinned field and a value a moderator did not
  accept (`not_accepted`, #3232) stay on "Nur lokal" where pinnable (otherwise
  library, never preselected for re-proposing).
- A field the user may not push (`name`, a foreign `variety`, an empty local
  value) disables "Meine Kultur" with a tooltip on the disabled option. Whenever
  a link is recorded for values that differ from the entry (a link without
  `pull_fields`, or the general Kultur linked alongside a Sorte publish to the
  entry created from the Sorte's values), the baseline is withheld, the pull
  case 2 opens instead, and the library values are what that dialog applies.
  "Alle aus Bibliothek" / "Alle meine Werte" (or "Alle teilen" / "Alle nur
  lokal") sit as text buttons under the column headings and set every row at
  once, and a live summary below counts the chosen directions with i18n plurals
  ("… werden in deine Kultur übernommen, … werden in der Kulturbibliothek
  aktualisiert.", a part is dropped when its count is 0; for a moderated
  contributor the push part reads "… werden zur Prüfung eingereicht"). In
  every flow where the panel writes the summary (first-time link, import into
  an existing crop, link conflict in the crop form, contribution from a linked
  crop), when one or more chosen library values replace a non-empty,
  non-inherited value of the crop, the pull part adds the update dialog's count
  ("…, davon ersetzt 1 deinen eigenen Wert.", reusing
  `library.publicUpdate.summaryApplyWithOwn` and
  `library.publicUpdate.summaryReplacesOwn`, #3365, #3476). The update dialog
  passes its own summary and counts only values that were changed or pinned
  locally. Without differences it
  shows "Keine Abweichungen zum öffentlichen Eintrag." and no choice UI. "Nur
  lokal" (above) is the "linked but intentionally different" state: a pinned
  field is excluded from every later diff, so it never leaves a standing push
  or pull action.

On confirm the link runs in three steps. (1) `link-public-crop` with
`pull_fields`: `link_project_crop_to_public_reference()` links the crop
(`crop_species`, `source_public_crop`, `origin_type=imported`) *and* applies
the "Aus Bibliothek" fields in one transaction, with the entry's current
version as the baseline, so the remaining differences — exactly the "Meinen
Wert" fields — read as local changes to contribute. (2) Those fields go
through `public-sync` with `push_fields` only (above), never a separate push
path. (3) The selected Sorten are published or linked as before. A failing
push does not roll the link back — it keeps link and pulled values: the
snackbar says the values could not be applied, and the crop shows the
ordinary "Zur Bibliothek beitragen" action (case 3/4) to retry. The link
accepts a varietyless local crop and a public entry owned by a different user
without extra checks beyond the entry being `published`, and needs no CC BY-SA
consent of its own. If the candidate was withdrawn or removed between the
preview and the confirm click, the backend 404s; the parent shows the error as
a snackbar and the dialog (which awaits the link, unlike the ordinary publish
submit) drops back to the warning view with a freshly re-run duplicate check,
since the stale candidate should no longer be offered.

**Changed words in notes (#3445).** The panel and the moderation review mark
what differs between the two texts. One helper,
`frontend/src/utils/textComparison.ts`, compares words and punctuation (case
counts, whitespace and line breaks do not); it is a small Myers diff of its own,
so no dependency is needed. It does not mark:

- texts that share too little to count as two states of one text (fewer than
  five common words at the start and end together and less than half of the
  shorter text's words);
- a side that has no value, and notes in different languages: in the panel while
  "Als Version auf … hinzufügen" is chosen for a replacement-language text; in
  the review a new language version (its original notes stay unmarked), an
  inherited current value, a new entry and an already decided contribution;
- texts over 50,000 characters (the server's limit) or with more than 2,000
  changed words. The panel and the review then say that there are too many
  changes to mark.

In the panel the "Bibliothek" column strikes through removed words; "Meine
Kultur" and "Nur lokal" underline added ones. In the update dialog
(`allowShare={false}`) the library text is the newer one, so the marks are the
other way round. The review underlines added words in "Vorschlag" and strikes
through removed ones in "Aktuell". `<ins>`/`<del>` carry visually hidden start
and end labels, so the difference does not rest on colour. A difference without
a changed word says "Nur Formatierung oder Links unterscheiden sich." (in the
review's plain text only whitespace can differ this way; Markdown syntax is
visible there and marked).

The panel compares the text a grower reads, not the Markdown source. The marks
are added to the parsed tree by `crops/noteChangeMarkup.ts` (never as an HTML
string), and `RichTextViewer` renders it, so its elements, URL filter and
raw-HTML handling apply to marked notes too. When the first change would be hidden by the line
clamp, `crops/useChangeExcerpt.ts` starts the shortened text near it, with "…"
for the left-out beginning, moving closer only as far as a narrow column needs.
The cut never falls inside a link, emphasis, code or table row. Short values and
other fields are not marked.

A link *without* `pull_fields` (the per-Sorte "existing variety" picker and
older clients) still copies no value: it only sets `source_public_version`
when the content already matches the entry exactly and otherwise leaves it
unset, so `public_update_available` (§0, "One control carries all of this")
offers the pull ("Kultur aktualisieren") direction for the divergence.

Missing translations remain optional and are not shown as a normal blocking
step. The existing CC BY-SA public-library contribution consent is also not
shown permanently; if it has not already been accepted, the dialog reveals it
immediately before the final publication action.

The backend enforces the same checks in
`farm.services.public_crops.publish_crop_to_public_library()`, so the
wizard is not only a UI affordance. Private project crops remain
flexible: `Crop.crop_species` is nullable, and incomplete project
crops can still be created and edited. The strictness lives at the
public-library boundary where durable shared data is created. The official
species dropdown reads published `CropSpecies` from the database, the only
source of species names. A fresh database starts from a starter catalogue for
common DACH crop species, frozen as
`crops/migrations/data/species_bootstrap_v1.json` (formerly
`crops/seed_data.py`); every later change goes through the crop-species API.
The starter catalogue is intentionally
aligned with the crop categories covered by established German, Austrian,
and Swiss organic seed suppliers such as ReinSaat, Bingenheimer, Samen Maier,
Austrosaat, Dreschflegel, Culinaris, and Sativa Rheinau. Snapshot entries carry
stable keys and de/en translation maps.
The catalogue stores concrete crop species only: usage categories such as
`Gründüngung` / `Green manure` are represented by concrete species like
Buchweizen, Phacelia, Inkarnatklee, or Ölrettich instead of becoming upload
targets themselves.

Naming conventions for crop species (applied in moderation):

- No slash collective names unless both terms are genuine synonyms for the
  same species. `Asiatisches Blattgemüse/Senfkohl` was not a synonym pair but
  a bundle, and is therefore replaced by `Blattsenf` / `Mustard greens`
  (*Brassica juncea*).
- No supplier or shop categories as a crop species when they mix several
  botanical species or clearly different growing and harvest logic. The
  Asia-greens shelf covers Blattsenf, Pak Choi, Tatsoi, Mizuna, Mibuna,
  Komatsuna and Chinakohl — species that are planned, spaced and harvested
  differently.
- No parent crop name when the catalogue represents all practical choices as
  complete, disjoint child entries. For fennel, use `Knollenfenchel` /
  `Florence fennel` for the bulb crop and `Gewürzfenchel` / `Common fennel`
  for the herb/seed crop; do not keep generic `Fenchel` / `Fennel` beside
  them.
- Add the concrete, user-recognizable species instead, one entry per species,
  and do not introduce an umbrella entry alongside them.

- Alias names (`Porree` for `Lauch`, `Blumenkohl` for `Karfiol`) are never
  their own entry. They live on the species' translation, in one of two fields:
  `synonyms` for search-only aliases, and `regional_names` for terms that
  *replace* the canonical name for projects in that region
  (`austria` / `switzerland`). A term can be in
  both. When a term means different crops in different regions — `Peperoni` and
  `Fisolen` are the standing examples — it may be a search alias of several
  species, but never a displayed regional name.

[`crop-taxonomy-guidelines.md`](./crop-taxonomy-guidelines.md) is the full
decision rule behind these conventions: crop species vs. alias vs. variety, and
how AT/DE/CH terminology is stored. `crops/tests/test_species_bootstrap_snapshot.py`
enforces the first two rules plus the alias rules for the frozen starter
catalogue (and that the snapshot stays unchanged), and the
`0011_replace_asian_greens_collective_species` migration rejects such collective
species already stored in a database so they stop being public mapping targets.
`python manage.py audit_crop_species_coverage` reports crop names used in
projects that the catalogue does not know yet.

When a project crop is already connected to a public entry — its own
(`owned_public_crop_id`) or one it was imported from or linked to
(`source_public_crop`) — the wizard is not a mapping flow but the sync dialog
with the field-by-field sync component above. It is named after the action that
opened it (#3477): "Zur Bibliothek beitragen" or "Vorschlag aktualisieren",
and otherwise (the "values not accepted" chip) "Mit Kulturbibliothek
abgleichen". The primary button reads "Beitragen" while at least one value will
be shared and "Übernehmen" otherwise, at a constant width; it is disabled with
an explanatory tooltip while loading or when nothing differs. Confirming sends one `public-sync` request
with both `pull_fields` and `push_fields`; if the entry changed since the
preview (409) or the request fails, the dialog stays open and reloads the
differences. There is no species picker, variety selection or Sorten
co-publication in this dialog, which also rules out accidentally relinking to a
different public crop. Pushing own values asks for the CC BY-SA contribution
consent first when it has not been accepted yet.

### Name hints for new varieties

The exact identity check (normalized original name or trade name within the
same `CropSpecies`, `variety_identity_query`) stays the only *blocking*
duplicate rule, including its recheck at approval. #2421 adds advisory hints
beyond it, in `farm/services/public_crop_name_suggestions.py`; a hint never
says two entries are identical and never merges anything.

- **Scope.** Only a *new variety* entry, only published varieties of the same
  species (never other species), and never the exact identity matches or the
  caller's own entry. A general (variety-less) publication or an update of the
  caller's own entry gets no hints.
- **Kinds** (`name_suggestions[].kind`): `spelling_variant` (equal after
  folding case, accents, ligatures, punctuation and spacing, e.g.
  `Black-Krim` / `Black Krim`), `composite_name` (one name is a `/`, `|`, `;`,
  ` + ` or parenthesis composite that contains the other, e.g. `Nantaise 2` /
  `Nantaise 2/Milan`) and `similar_spelling` (edit distance 1, or 2 from ten
  compact characters, at least five). Trade names of the other entries are
  compared the same way and reported in `matched_trade_name`.
- **F1/F2 and numbers.** Names whose digit groups differ are never hinted
  (`Sungold F1` / `Sungold F2`, `Nantaise 2` / `Nantaise 3`, and `Sungold F1`
  / `Sungold`), so generations and numbered selections stay distinct.
- **Type-name match** (`type_name_match`): the variety equals (folded, no fuzzy
  matching) the canonical species name, a translation, a synonym or a regional
  name from `CropSpecies` / `CropSpeciesTranslation`. A variety named like its
  crop type can be legitimate (`Zuckerhut`), so it is only flagged.
- **Bounds.** At most five hints; two queries over at most 5000 entries and
  5000 trade names of the species, plus one exact-identity query and, for the
  type-name match, one translation query. Constant in the number of entries.
- **Routing.** `publish-public/preview/` returns `name_suggestions` and
  `type_name_match` next to `duplicates` (never in `blocking_reasons`). A new
  variety with a hint goes to whole-entry review (`possible_duplicate` for
  similar names, `identity_ambiguous` for a type-name match) for every
  account that does not publish everything directly, whatever the contributor
  explains. The same review is recomputed live for moderators
  (`review.name_suggestions`, `review.type_name_match`) and blocks bulk
  approval (`possible_duplicate`).
- **Link or explain.** The wizard lists each hint with the entry's name, the
  evidence and, per entry, "Eintrag ansehen" and the existing link action
  ("Mit diesem Eintrag verknüpfen"). An optional explanation (200 characters,
  `proposal_reason`) is stored with the new-publish proposal as
  `proposed_data._contributor_note` (private metadata, also in the proposal
  summary) and shown to moderators as `review.contributor_note`. It routes
  nothing and cannot bypass exact-identity validation, permissions or stale
  version checks.

## 8. Withdrawal, removal, and hard delete

`PublicCrop.status` models the public-library lifecycle:

- `draft`: reserved for future review workflows;
- `published`: visible and importable from the public library;
- `withdrawn`: hidden by the contributor who published it;
- `removed`: hidden by an administrator or moderator with a required reason.

The status-change API lives on `/api/public-crops/<id>/`:

- `remove/` is the single entry point for taking an entry out of the library,
  so the crop overflow menu only needs one "Aus Bibliothek entfernen"
  action. The actor decides the transition: the contributor of the entry
  withdraws it (`withdrawn`, no reason required, reversible by publishing the
  project crop again), while a moderator removing somebody else's entry
  must pass a structured reason (`accidental_publication`, `test_data`,
  `duplicate`, `wrong_mapping`, `unlawful_content`, `other`) and produces
  `removed`. The system-only reasons (`species_rejected`,
  `proposal_rejected`, `proposal_withdrawn`, `contribution_reverted`,
  `species_change`) are set by the flows that own them, never chosen in the
  dialog. Contributor intent wins for moderators acting on their own
  entries — a moderator who wants the stronger `removed` state for their own
  publication uses the admin surface.
  `CropSerializer.owned_public_crop_role` (`contributor` / `moderator` /
  `null`) and `PublicCropSerializer.is_contributor` tell the UI which of the
  two paths applies, so own entries show a reversible withdrawal dialog without
  asking for a moderation reason, while moderator removal of another user's
  entry keeps the required reason.
- `GET /api/public-crops/<id>/` continues to return 404 for non-published
  entries; only for the entry's own contributor or a moderator does the 404
  payload include structured `public_crop_withdrawn` / `public_crop_removed`
  metadata (`source_crop_id` in the active project, `can_restore`) so the
  library page can deselect the stale entry once and offer the republish link
  or restore action without exposing unpublished entries to other users.
- The same payload lets the notice say which entry it means (#3474):
  `display_name` (request language), `variety` (original name) and
  `removal_reason`. `unavailable_entry_details()` limits them: moderators get
  all three, the contributor gets the name and variety of an entry they
  withdrew, and everyone else gets `null`, including readers who only see a
  `replaced_by` pointer. API tokens and MCP connections never get them in this
  404, a superuser's direct-edit token included.
- `restore/` is the inverse of a moderator removal: it puts a `withdrawn` or
  `removed` entry back into `published`. It is the action behind the "removed
  entries" table on `/app/public-library-moderation` and the unavailable-entry
  view on `/app/crop-library`, so a wrong removal does not need a database fix.
  It refuses entries on a rejected species (400 `crop_species_rejected`, until
  the species is proposed again or approved, #3399) or on a retired species
  (400 `crop_species_retired`, #2762). The removed list says so under the
  reason while the row's `crop_species_status` is `rejected` (#3474); a row
  with a `replaced_by` pointer shows the pointer instead.
- `hard-delete/` is staff-only and intentionally narrow. It is blocked when
  the public entry has imported project copies or source-project provenance;
  ordinary cleanup and moderation should use `removed` instead.
  Because it is exceptional, the normal crop overflow menu does not expose
  hard delete; it should live in a dedicated moderation/admin surface if a
  human-facing UI is needed later.

`remove/`, `restore/`, `relink-species/`, `hard-delete/` and `DELETE` answer
an entry that is not publicly visible (draft, withdrawn, removed, or under a
rejected species) exactly like a missing ID for everyone but its contributor
and moderators, so these writes cannot probe for unpublished entries (#3035).
On a visible entry a caller without the action's permission gets a 403, which
`relink-species/` decides before comparing `base_version`.

Every status transition writes `PublicCropStatusEvent`, establishing the
audit trail needed for later moderation queues, review steps, duplicate
merges, restore actions, or richer status history. Public lists, duplicate
checks, match endpoints, and imports only expose `published` rows. Project
imports remain protected because importing creates a private `Crop` copy
with its own fields; status changes on `PublicCrop` never mutate already
imported project data.

## 9. Correcting a wrong crop species mapping ("Andere Kulturart zuordnen")

An entry can be published under a species that is plainly wrong or simply too
broad ("Bohne" where "Feuerbohne" was meant), or an older entry can carry a
stale stored `name` that diverged from its linked species (#2404). The identity
lock on `name` and `variety` deliberately stops contributors from editing
their way into an arbitrary independent public name, so species corrections
and stale-name reconciliation use one dedicated action:

- **Where.** `POST /api/public-crops/<id>/relink-species/`, behind
  `PublicCropViewSet.relink_species`, with
  `farm.services.public_crops.relink_public_crop_species()` doing the work.
  In the UI it is "Andere Kulturart zuordnen" (formerly "Kulturart korrigieren"; renamed in
  #2660 so it is not confused with "Kulturart bearbeiten", which edits the species
  itself) in the moderator context menu of the
  public library page, next to "Aus Bibliothek entfernen". It is also opted
  into `api_token_library_editor_actions` so a superuser's or moderator's
  `library_direct_edit` project API token (#1650, #2761) can relink entries or
  repair stale names without shell access; moving the variety stays
  admin-only through a token as in the browser.
- **Moderator-gated for sessions; direct-edit token for automation.**
  A relink invents nothing: it points the entry at the species it belongs to
  and derives `name` and `name_normalized` from `crop_species.canonical_name(original_language_code)`.
  `name` is never accepted in the payload — unknown fields (including `name`)
  are rejected with 400 so independent public names cannot be injected.
  `variety` *is* an optional part of the payload: splitting a too-general
  species (e.g. "Gurke" into "Schlangengurke", "Gewürzgurke", …) usually means
  each Sorte's variety needs relabelling in the same step, not only moving it,
  so the dialog carries a variety field alongside the species picker rather
  than requiring a second trip through the ordinary edit form. Omitting
  `variety` from the payload leaves it untouched, matching the pre-existing
  behavior. The dialog's own variety field only renders for an entry that
  already has one — an entry with a *blank* variety is the species-level
  "general" entry (`find_general_public_crop()` keys off exactly
  `variety_normalized=''`), not a Sorte waiting to be named, and filling one in
  there would silently turn it into a named variety instead of correcting a
  mapping. `base_version` is optional for browser sessions and required for API
  tokens (`400 base_version_required` when missing, `409 stale_public_crop_version`
  when stale). API token calls draw on `library_admin_token_write`.
- **Same identity rule as publishing.** When the species or variety changes,
  the relink runs `find_public_crop_identity_conflict()` against the *target*
  species plus the (possibly also corrected) variety — the same check publish
  and variety-rename already run — and is rejected with the same 409
  `public_crop_variety_conflict` shape, including `conflicting_public_crop_id`.
  The dialog shows that inline rather than closing.
- **"Unchanged" includes stale-name reconciliation.** The request is rejected
  with `crop_species_unchanged` only when the species, variety, *and* derived
  canonical `name` / `name_normalized` are already up to date. Sending the
  entry's current `crop_species` when its stored `name` is stale repairs `name`
  and `name_normalized` from the species, bumps `version`, and records an
  `updated` revision (without touching the owner's private crop group). A
  variety-only correction (species left as-is) is likewise a real, applicable
  relink, not a no-op. The dialog applies the same rule up front:
  "Kulturart ändern" stays disabled (tooltip "Wähle eine andere Kulturart oder
  Sorte aus.") while the picked species equals the entry's and the variety —
  which only counts when the user may edit it — is unchanged. The dialog
  preselects the entry's current species once the species list has *loaded*
  (`useCropSpeciesOptions().loaded`, not `!loading`, which is also true before
  the fetch starts).
- **Target species that does not exist yet, or is still pending.** The picker
  is the publishing wizard's own `CropSpeciesPicker`, propose affordance
  included, so a missing species is filed through the existing "Kulturart
  vorschlagen" flow (`CropSpecies.STATUS_PROPOSED`) instead of a second
  species-creation path — and (moderator-only, via `useCropSpeciesOptions`'s
  `includeProposed`) the picker also lists species someone already proposed,
  selectable the same way. Either way, the *frontend* self-approves it right
  there: a moderator who can open this dialog already has authority to
  approve a proposal through `CropSpeciesViewSet.approve()` (that action has
  no self-approval ban), so the dialog collects the same required
  translations the moderation queue's own approval dialog asks for, calls
  `propose()` (only for a brand-new name) then `approve()`, and only then
  calls `relink-species` — three existing, unchanged endpoints chained by the
  client, no new backend surface for this. The relink therefore reports
  `relink_status='relinked'` immediately in the common case.
  `PublicCropSpeciesRelinkRequest`'s park-until-approved path (reported as
  `relink_status='pending_species_proposal'`, completed later by
  `crops.services.apply_public_crop_species_relinks_for_approved_species()`)
  still exists and still runs whenever a relink targets a different species
  that is `proposed` and the approve step is skipped or itself fails — it is
  not dead code, just no longer the path this dialog takes on the happy path.
  Entry is *not* moved onto a species still `proposed` for that reason: it
  would block import, update and discussion for everyone (see "While a
  species is `PROPOSED`") and a rejection would sweep the entry out with
  `remove_public_crops_for_rejected_species()`, even though nothing was wrong
  with the entry. A rejection cancels a parked request; an entry holds at
  most one pending request, and a newer one supersedes the older.
- **A cancelled correction is announced.** The dialog promises the relink
  happens automatically on approval, so every way that promise can break — the
  species was rejected, the entry is no longer published, or another entry
  claimed the identity while the proposal was in review — notifies the
  requesting moderator (`public_crop_species_relink_cancelled`, see
  [notifications.md](./notifications.md)). A correction the same moderator
  deliberately superseded is not a broken promise and stays silent.
- **Audit.** Moving species or variety writes a `PublicCropRevision` with
  action `species_relinked`; repairing only a stale name on the same species
  writes an `updated` revision. In both cases `changed_fields` carry the old
  and new `crop_species`, `name`, and `variety` values as applicable, plus
  `origin_api`/`origin_declared_agent` when written via an API token. No
  `PublicCropStatusEvent` is written: the entry's status does not change.
  `PublicCropSpeciesRelinkRequest` is written for *every* correction, not only
  the parked ones (an immediately applied one is created and resolved as
  `completed` in the same transaction). It is where the moderator's free-text
  `note` lives — `PublicCropRevision` has no such field — and it makes "which
  entries were remapped, by whom, from what, and why" one query instead of a
  scan through revision diffs. When a variety correction is parked alongside a
  species proposal, `PublicCropSpeciesRelinkRequest.to_variety` carries it
  through to `apply_public_crop_species_relinks_for_approved_species()`, so
  approval applies species, derived canonical name, and variety together.
- **Projects keep their crops; they are told (#2762).** A relink moves only
  the library entry. Neither the publishing project's crop group nor any
  importing project's crop is changed: their rows keep their crop species and
  their own general Kultur, so nothing a farm plans with moves under it. The
  links (`source_public_crop`, `derived_from_public_crop`, the entry's
  `source_project_crop`) stay, and when `crop_species` actually changed every
  active member of every linked project gets one bundled
  `crop_library_species_changed` notification per project (see
  [notifications.md](./notifications.md)). Before #2762 the publishing
  project's whole crop group silently followed the entry and only that project
  heard about it (`crop_species_reassigned`, kept for old rows). While a linked
  crop's species differs from its entry's, the update notice offers no
  name-only update: `public_crop_field_changes()` drops `name` and an applied
  update keeps the crop's species and name (`library_species_differs()`), so a
  library correction never renames a project crop behind the species change it
  has not adopted. The other way round, a republish from the publishing
  project keeps the entry's library species and name while the library itself
  last moved the entry away from the crop's species (its latest species change
  is a `species_relinked` revision leaving that species), unless the user picks
  a third species (`library_species_for_update()`; the publish dialogs
  preselect the crop's species, so that counts as no choice). The project crop
  keeps its species. "Last moved" looks through the run of relinks since the
  entry's last species change of another kind, so two moves in a row still
  count. Without such a library move the crop's species is published, so a
  species the project corrected itself still reaches its entry. A parent
  general entry the library moved off the crop's species
  (`parent_entry_moved_by_library()`, on the same relink evidence; a group the
  project moved itself keeps the usual parent checks, including
  `linked_parent_species_mismatch` for an explicit species) is handled the
  same way: a republish of
  an existing variety entry neither follows nor fights it (the entry stays on
  its species, or on the parent's if it already is there, and there is no
  `linked_parent_species_mismatch`), while a first publish of a new variety
  goes onto the parent entry's species, the crop's own species counting as no
  choice. In both cases the project variety keeps its species. Repairing only a stale public name never
  notifies.
- **The old species is left alone.** It stays published and usable by whatever
  else maps to it correctly. Taking it out of circulation is the separate
  species reject/lifecycle decision, not something this action triggers.

### Spreadsheet templates and field labels (#1017)

`importTemplate.ts` uses `buildSheetData` and the same `CROP_COLUMNS` as normal
export and import. ODS and XLSX contain identical logical headers and sample
values (their empty-cell encodings may differ). The three samples are a general
tomato, a carrot variety with a supplier, and a potato with its typed profile.
When the carrot name resolves to a catalog species, importing its variety
also creates its general crop through the existing variety-import behavior
(three file rows, four project crops). Without a catalog match it remains an
unlinked variety, giving three project crops. Every row's notes mark it as an example to replace/delete; the
download help also gives that instruction before upload. The typed potato
sample takes its resolved name from the live catalog API,
so it remains recognizable even where the catalog lacks a UI-language
translation. A failed catalog read or missing profile yields a localized
error with retry, rather than downloading an invalid file. The retry action
sits below the message on phones and beside it on wider screens. Template buttons
are disabled while that request runs. The typed sample does not invent a
catalog name or change bootstrap files. Preview writes nothing, and apply preserves
matched crops unless `confirm_updates` is true; samples do not introduce an
automatic overwrite path.

The columns use the following presentation owners:

| Columns | Label / meaning |
| --- | --- |
| `name`, `variety`, `supplier_name`, `botanical_name`, `crop_family`, `seed_type`, `nutrient_demand`, `cultivation_types`, `tags` | Existing shared form labels; choices remain localized. |
| `growth_duration_pre_cultivation_days`, `growth_duration_direct_sowing_days`, `harvest_duration_days`, `propagation_duration_days` | Form/germination duration labels, in days (Pflanzung: Wachstumsdauer, Direktsaat: Wachstumsdauer, Erntedauer, Anzuchtdauer (Tage)); harvest is a duration, not a harvest window. Import also reads the former single column **Wachstumsdauer (Tage)** (`growth_duration_days`) as the default cultivation type's value (#3500). |
| `pre_cultivation_windows`, `direct_sowing_windows`, `planting_windows`, `harvest_windows` | Standalone timing-window names (Anzuchtfenster, …), shared with the editor's accessible labels. See the [localized labels](timing-windows.md#kinds-and-terms). |
| Germination's five numeric endpoints, two requirement enums, four stratification endpoints and `germination_pretreatment` | Shared germination field labels, Celsius and whole days. |
| `germination_temperature_optimal`, `germination_days`, `germination_types`, `germination_cold`, `germination_frost`, `germination_light`, `germination_dark` | Existing range/compatibility columns; examples agree with the canonical requirements. Explicit No demonstrates a valid negative flag without inventing a frost requirement. |
| `light_requirement`, `water_requirement`, `life_cycle`, `winter_hardiness`, `pests_diseases` | Shared site/health labels; sample life cycles use Annual/Perennial. |
| `harvest_method`, `expected_yield` | Shared yield-unit and generic expected-yield labels. Values are kg per plant or m² (up to 3 decimal places, 1 g) according to the row's unit; the header no longer assumes kg/m². |
| `distance_within_row_cm`, `row_spacing_cm`, `sowing_depth` | Shared spacing/depth labels in cm; the single depth column demonstrates a range. |
| `thousand_kernel_weight_g`, `sowing_calculation_safety_percent`, and the direct/pre-cultivation amount, unit and safety fields | Shared form labels; per-method headers prepend the cultivation context so the two Amount/Unit fields remain unambiguous. |
| `display_color`, `notes`, `good_companions`, `bad_companions` | Project color, notes and companion labels, with hex, inheritance, text and neighbour examples. |
| `specific_properties.cooking_type`, `specific_properties.maturity_group` | Registry-owned localized labels, as in form/details; actual potato values, not template-only fields. |

The potato notes explicitly describe propagation from botanical seed rather
than tubers, providing context for its germination/stratification examples.
Other empty optional cells retain normal import/inheritance behavior. Timing
examples demonstrate numeric thirds and ISO weeks; no day dates are invented.
Default harvest units/weights from #918 are not added until they are importable.

Prior canonical headers remain aliases when labels are aligned (for example
Direktsaatzeitraum and Erntezeit (Tage) after #2133). The one explicit
exception required by #1017 is **Aussaat Freiland**, which is no longer recognized,
including case/whitespace variants; use Direktsaatfenster. The underlying
`direct_sowing_windows` and `CropTimingWindow.kind = direct_sowing` are unchanged.
Tests require a nonempty example for every current column (including registry
columns), localized collision-free headers, identical ODS/XLSX logical data,
and accepted imports in all supported languages, so schema growth exposes missing
examples rather than silently leaving blank columns.

## 10. Crop species changes: split, merge, swap (#2762)

A taxonomy correction that concerns a crop species as a whole — "Salat" turns
out to be "Kopfsalat", "Eissalat" and "Römersalat"; two species are the same;
one name was simply wrong — goes through one reviewed change instead of many
single relinks. The library side is described first, the project's review of
its own crops under "Project review" below.

- **Model.** `farm.CropSpeciesChange` (`change_type` `split`/`merge`/`swap`,
  `status` `draft`/`committed`/`reverted`/`cancelled`, M2M `input_species` and
  `output_species`, `reason`, who and when for create/commit/revert) with one
  `CropSpeciesChangeEntry` per library entry (`action` `move`/`keep`/
  `withdraw`, blank while unmapped; `target_species`; `suggested_species`; and,
  once committed, `before_species`, `before_state` and `applied_version`).
  Every revision a commit or revert writes points back through
  `PublicCropRevision.species_change`. Deleting an entry for good clears the
  row's `public_crop` (`SET_NULL`) instead of erasing the record of the change.
- **Shapes.** A split has one input and at least two outputs, a merge at least
  two inputs and one output (which may be one of the inputs), a swap one and
  one. Inputs must be published species; outputs must not be rejected, and a
  still proposed output blocks the commit until it is approved. Neither may be
  a species an earlier committed merge or swap retired (see "Retired input
  species"): drafting answers `input_species_retired`/`output_species_retired`,
  and a draft one of whose species was retired since shows the same codes as
  preview blockers.
- **Draft and mapping.** Creating a change lists every active (`published` or
  `draft`) entry of the inputs. A swap or merge maps everything to its single
  output; a split suggests an output only when exactly one output name is a
  whole word of the entry's variety, botanical name or notes (words shared
  with an input do not count) and otherwise leaves the entry unmapped. The
  moderator decides per entry: move to an output, keep under the input, or
  withdraw (published entries only; drafts are moved or kept).
- **Preview.** `GET …/species-changes/<id>/preview/` is read-only and lists
  per entry the new name, the general entry a variety inherits from afterwards,
  how often it was imported, the publishing project's crop and which inherited
  values would change for it, open contributions, and a parked relink that
  would be cancelled. Blockers: an unmapped, unlisted or stale entry, a
  proposed or rejected output, a variety left without a general entry, an
  identity conflict (including two moves onto one identity and a general entry
  onto a species that keeps its own), crop-specific properties the target
  species' profile does not allow, and a change that moves nothing.
- **Commit.** One transaction locks the change and every entry it maps or
  should map, re-checks the blockers and then each entry under its lock (still
  active, still on an input), so two overlapping drafts cannot both apply to
  one entry; a stale draft answers `species_change_blocked`. It then cancels
  pending relink requests of the moved entries (their requester is told), moves
  each entry with the relink service (`species_relinked` revision) or removes
  it (`removed`, reason `species_change`, so a contributor cannot simply
  republish it), records what it did per entry and notifies the linked
  projects once. Project crops change only for a swap, through the project
  review (see "Automatic application" below). A moved draft stays approvable: its
  approval is handled like an update of an own entry (the source crop's parent
  link, which describes the old species, neither blocks nor creates a general
  entry, and the project crop keeps its species), and it gets a version of its
  own because the move already wrote revisions. If the target species lost its
  published general entry since the commit, the approval is refused with
  `linked_parent_entry_unavailable` (the moderation page asks to review the
  contribution again) rather than creating one from the old species' Kultur.
- **Revert.** A committed change can be reverted while nothing was built on
  it: an entry with a newer version, another species or status, a withdrawn
  entry no longer removed for `species_change` with the status timestamp the
  commit left (`before_state.applied_status_changed_at`, so one reinstated and
  removed again is not republished), or an old identity meanwhile taken by
  another entry (a returning general entry by a new general entry of the old
  species, a moved or withdrawn variety by the identity rule) blocks the revert
  (`revert_blockers` on the detail). Entries move back and get their earlier
  status, reason and note; an entry deleted since is skipped; projects are
  told again. A revert is never applied to project crops on its own, with one
  exception: what the commit of a swap applied automatically is undone again
  (see "Automatic application" below); every other crop the revert concerns
  waits in the review. Variety-only fields a move cleared on an entry that
  became general are not restored.
- **Successor pointer.** An entry the commit withdrew stays in the library as
  `removed` (reason `species_change`) and points to where it went, like a
  Wikidata redirect: "split into Kopfsalat and Römersalat". Nothing extra is
  stored; `farm/services/crop_species_change_pointers.py` derives the pointer
  from the change row of the newest committed change that withdrew the entry
  (`action` `withdraw`), as long as the entry still has the status timestamp
  the commit left (`before_state.applied_status_changed_at`) and at least one
  successor is selectable. The successors are the change's output species as
  they stand now: an output a later merge or swap retired is replaced by the
  species it went to, followed along the chain, and only published species
  that are not retired are named (a chain that ends in a rejected or proposed
  species names nothing for that output). An output whose general entry was
  withdrawn by a later split stays named with `public_crop_id: null`, since
  a split keeps its input selectable. The pointer
  (`change_id`, `change_type`, `committed_at` and, for each selectable
  successor species, its localized name and published general entry, or
  `null`) is served as
  `replaced_by` on library entries (the moderators' removed list), as
  `replaced_by` in the structured 404 of `GET /api/public-crops/<id>/`, and as
  `source_public_crop_replaced_by` on project crops linked to the entry. The
  404 carries it for every signed-in browser user, not only the contributor
  and moderators: the entry was published until the change, and the pointer
  names only published species and entries. Ordinary API tokens keep the
  plain 404 and read the pointer on their project crops. The library page
  shows it with a button per successor that has a general entry, the
  moderators' removed list under the removal reason, and a linked crop as the
  "Eintrag ersetzt" chip once the review is decided. Because it is derived, a
  revert (change `reverted`, entry published again) clears it everywhere at
  once, and so does a moderator restoring the entry; an entry restored and
  removed again later no longer points anywhere. Lists resolve the pointers
  of a whole page in a constant number of queries.
- **Access.** `/api/public-crops/species-changes/` (list, create, update,
  `entries`, `preview`, `commit`, `revert`, `cancel`) is for library
  moderators. In a browser session they reach every action. A project API
  token reaches the drafts (list, retrieve, create; update and `entries` only
  on drafts its owner created, `403 species_change_not_own_draft` otherwise) and the
  preview when its owner opted it into direct library edits and is still an
  active moderator with a bounded token (`edits_library_entries_directly()`,
  #2761, view attribute `api_token_library_editor_actions`), with the same
  rules and error codes; for other projects' crops its preview carries only
  ids and the names of the inherited fields that would change, never the
  project or crop name or any value. `commit`, `revert` and `cancel` answer 403 to every
  token and have no MCP tool: they stay in the app. The moderation page lists
  the changes and opens one dialog for mapping, preview, commit and revert.
- **Project review.** A project's own crops never change with the library by
  themselves; each project decides in its crop species review
  (`farm/services/crop_species_review.py`, `GET /api/crops/library-species-review/`).
  A crop waits there when it is linked to a library entry
  (`source_public_crop`) and that entry either sits on another crop species
  with a `species_relinked` revision that moved it away from the crop's
  species (a committed change, its revert or a single moderator relink), or
  was withdrawn by a committed split (`removed`, reason `species_change`,
  entry action `withdraw`). A moved entry suggests its new species and, when
  a committed change moved it, also offers that change's other outputs; a
  withdrawn entry offers the outputs without a suggestion. The crop list marks
  waiting crops with `library_species_review`, which the library action of the
  crop ("Kulturart prüfen") and the species-change notification open
  (`/app/crops?speciesReview=1`).
  - **Preview per option.** The rename to the species' official name in the
    request language (unless the name is taken in the project), the general
    crop a variety inherits from afterwards (the project's own, the target's
    library general entry that would be imported, or none), the effective
    values that change, and blockers: a general crop onto a species that
    already has one in the project (`general_crop_exists`) and crop-specific
    properties the target's profile does not allow. A general crop's options
    also list the reviewed varieties of its species it would leave behind
    (`left_behind_varieties`, with the effective values each one loses,
    because it then has no general crop to inherit from). `GET …/option/?crop_id=&species_id=`
    previews any other published species the user picks.
  - **Decisions.** Per crop: apply an offered or another published species,
    keep, or leave it undecided (it stays in the review). "Keep" stores the
    entry's species in `Crop.library_species_kept`; the crop returns to the
    review only when its entry moves to yet another species. A general crop
    takes the project's not-reviewed varieties of its species along when the
    request lists them (the dialog lists and preselects them), so a crop group
    is not split by accident; reviewed varieties are decided one by one. A
    general crop is applied only when every reviewed variety it leaves behind
    has a decision of its own in the same request (keep or a species; "decide
    later" is none), otherwise `species_review_group_undecided`. Each decision
    sends the entry's crop species the review showed
    (`expected_entry_species_id`, from `library_entry.crop_species_id`); a
    library change since then answers `species_review_stale`, so "keep" stores
    the species the user actually saw.
  - **Apply.** `POST …/apply/` (`expected_project_id`, `request_id`, at most
    500 decisions) runs as one `crop_import` history group with
    `source: library_species_review`: project checkpoints before and after
    (the restore point), one revision per changed crop, general crops first,
    a variety moving to a species without a project general crop imports that
    species' library general entry. The whole request rolls back on any
    conflict (`species_review_stale` when the review changed meanwhile,
    `species_review_identity_conflict`,
    `species_review_invalid_specific_properties`,
    `species_review_group_undecided`); an exact retry with the same
    `request_id` returns the first receipt. A crop that now matches its entry
    again counts as unmodified from its source.
  - **Undo.** The crops page offers Undo right after applying, also to a
    member who is not a project admin when they applied the review themselves;
    history shows the group as "Kulturart-Prüfung" with the admin-only
    selective undo of import groups.
  - **Access.** Browser session only, like the library side.
  - **Automatic application.** A swap is unambiguous (owner decision
    2026-12-17), so committing one applies it to the linked crops of every
    project that does not confirm crop library changes first
    (`Project.confirm_crop_library_changes`, project settings "Anbauplanung", group "Kulturbibliothek",
    admin-only like the other project settings, off by default). Splits,
    merges, single relinks and reverts only notify. The commit runs
    `apply_species_change_automatically` per project in a savepoint of its own
    and with the review's own apply path, so the result is the same history
    group, restore point and undo as a manual review, marked
    `automatic: true` with the `change_id`, attributed to nobody in the project
    (`initiated_by` empty, no user name; history shows "Kulturbibliothek") and
    therefore undone by a project admin only. It decides per crop group (every
    crop of the project on one crop species): a group is applied only when
    each of its crops is linked to an entry this change moved to the same
    species, no other crop of the project already sits on the target species
    (it would start or stop inheriting from the moved general crop, which can
    also shift crop rotation breaks), none is blocked, and a group without its
    general crop would neither need the target's general crop imported from
    the library nor inherit other values; otherwise the whole group stays in
    the review, so a group with a local, unlinked crop, a crop already on the
    target species, a blocked crop (`general_crop_exists`, crop-specific
    properties), a general import or a value change asks first. The automatic path only changes crop species: it
    never imports or creates a crop, and crops keep their names (renames stay
    a review decision). The setting is read again under the project lock. A
    project that is busy, changed meanwhile or fails for any other reason
    (lock held, stale review, identity conflict, a database or validation
    error, a data ceiling) is left to the review; the library commit and the
    other projects are not affected. The notification reports `applied` when
    nothing of the change is left in the project's review, otherwise
    `applied_partly`. Companion entries that name a crop species follow the
    crops' species, as with a manual review: after a swap they stop matching
    the moved crops, and after its undo they match again. For a swap the
    moderation dialog tells the moderator that linked crops are switched (back)
    automatically, before the commit (preview and confirmation) and before a
    revert, instead of "crops stay unchanged".
  - **Revert of an automatic application.** Reverting the swap undoes each
    project's automatic group of that change (`change_id`, not yet undone)
    with the project's own selective undo (`undo_crop_import`), in a savepoint
    per project and attributed to nobody, so the crops return to their
    previous species. A project that confirms crop library changes first by the
    time of the revert gets no automatic undo; its crops wait in the review. A
    group is also kept when another crop of the project sits on
    a crop species the group moved crops from or to (any such crop, for
    example a variety a member added after the swap, would otherwise lose or
    gain inherited values; nobody is there to confirm that. A person's
    selective undo instead names the varieties added or edited since that sit
    on a species whose general crop the group changed in an inherited field,
    and asks to confirm them, #2904; see
    [versioning-and-history.md](./versioning-and-history.md)), and
    when the undo
    refuses it (a crop edited since, a dependency) or fails; its crops then wait in the review with
    the way back. A project whose group was undone and that has nothing left
    to review gets the `undone` notification, one with crops still waiting in the
    review `undone_partly`, instead of `reverted`.
- **Retired input species.** Like an iNaturalist swap or merge deactivating
  its input taxon, the input crop species of a committed merge or swap is
  hidden from new choices (owner decision 2026-12-21); a split keeps its
  input selectable, and so does a merge for the input that is also its
  output. Nothing is stored: `farm/services/crop_species_retirement.py`
  derives "retired" from the committed changes (an input that is not an
  output of the same committed merge or swap), so a revert makes the species
  selectable again at once. Existing crops and library entries keep their
  reference and keep showing it; only new choices change:
  - **Species lists and search** (`GET /api/crop-species/`, with and without
    `q`, species groups included) leave retired species out, so no picker
    offers them: new crops, the publishing wizard, proposals, relinks, the
    review's "other species" and the species change dialog. A library
    moderator may ask for them with `include_retired=1` (the moderation
    page's species list does, and marks them "Nicht mehr wählbar");
    `is_retired` is on every species. Retrieve and update still find a
    retired species, so moderators can keep editing it.
  - **Project crops** (form, REST, MCP, imports) refuse a retired species as
    a new choice with the field error `crop_species_retired`. A crop keeps
    the species it already has, and a crop may join a crop group the project
    already has on it (a new variety under an existing general crop).
  - **Names resolved without a picker** (spreadsheet and agent imports, the
    demo/new-project templates, duplicate and library-match lookups): a name
    or synonym of a retired species resolves to the species its merge or swap
    went to, following chains, or to nothing when that species is not
    published; a project that already has a crop group on the retired species
    keeps it. Companion lookups of existing crops still find the retired
    species, but a neighbour name (import, library sync) no longer resolves
    to a retired species group. A retired species group keeps its binomial
    (and its members) until a moderator unflags it; only then can the
    successor be flagged as the group for that binomial, so no species ever
    belongs to two groups. The templates themselves are unchanged (#2763). The sheet
    import preview (`POST /api/crops/import/preview/`) marks such a new row
    with `species_successor` (the retired and the successor species, with
    its display name), which the import dialog shows as a non-blocking
    warning naming the species the crop is created with.
  - **Library entries:** a new entry, a species proposal and a moderator
    relink (`crop_species_retired`) cannot use a retired species; an own
    entry already on it keeps it on a renewed publish. Proposing a name whose
    every match is a retired species answers `crop_species_name_retired`
    (400) with the selectable `successor` (`id`, `name`, `display_name`), so
    the dialogs say which species to choose instead; search itself does not
    map old names to successors.
    A merge or swap cannot keep an entry on the input it retires
    (`keep_on_retired_species`; a draft mapped earlier shows the preview
    blocker `kept_on_retired_species`), so every entry moves or is withdrawn.
    A moderator cannot restore an entry removed or withdrawn on a retired
    species (`crop_species_retired`). Importing (single, selection, batch),
    linking or copying an entry on a retired species answers
    `crop_species_retired` (409, or the batch group's `error_code`) unless
    the project already grows that species or the linked crop already has it.
  - **Project review:** an offered species a later merge or swap retired is
    replaced by its selectable successors, following chains like the
    successor pointer (left out when none is selectable), unless the library
    entry itself sits on it; choosing a retired species answers
    `species_review_species_unavailable`.
  - **Plant-health host links:** a new host link cannot use a retired species
    (`crop_species_retired` on `species`); existing links stay, can be edited
    and an archived one can be restored.
  - **Synonyms** stay on the retired species and stop matching in pickers; a
    moderator who wants them on the successor adds them there in the species
    editor.
- **Not yet (rest of #2762).** Committing a change through the API stays
  app-only.

## Explicit linking from publish and import

The existing status icon opens the publish/link wizard. Existing public entries
are offered inside that dialog. Library imports first call `import-preview` for
project-scoped candidates: stable species identity first, followed by unclassified
crops matching a localized name, synonym or regional name. The comparison
preselects an unambiguous target (`preselectedImportTarget`, #2308): the only
candidate, even when it matches only by name, or the only species match among
name-only suggestions. Two species matches, two name-only suggestions, or a
species match already linked elsewhere stay unselected; ties are never broken
by order, ID or a linked row. A preselected target only fills the dropdown:
the field comparison, the explicit confirmation and every server guard stay as
before, and the user can still choose another culture or, where allowed, a new
copy. Names never link automatically in single import, variety selection,
publish/link, API or MCP (for the bulk-import preview exception on unambiguous
official names, see "Bulk import across cultures" below). Already-linked targets cannot
be claimed by a different entry.

Both entry points reuse `PublicCropSyncPanel` without publishing private fields
or varieties or requesting contribution consent. IDs, planning references,
project-only values, variety overrides and existing variety links remain intact.
The publish/link wizard establishes a link as before. The library import dialog
explains the existing-crop decision and offers two explicit methods:

- **Import values once** (default): compare library/local values, then
  `POST /crops/<id>/copy-public-crop/` applies only `pull_fields`. Both the
  library `base_version` and crop `expected_updated_at` are required. The
  shared link service's `establish_link=False` path keeps the target unlinked,
  with no update baseline, rejected-version marker or pins. Provenance
  `derived_from_public_crop` is set only when missing, retaining earlier
  lineage. A remaining local difference marks the copy as modified for
  description provenance; it never creates a pending library update.
- **Import values and link**: uses the existing `link-public-crop` endpoint,
  including its local-only/pin choices and future explicit-update behavior.

The decision dialog also covers no-match imports. It creates a new crop through
`public-crops/<id>/import/`, with `link_to_library` and `base_version`. False
creates an imported crop with provenance but no sync link or baseline, including
an implicit general crop when importing a new variety. The new-crop confirmation also carries the project ID captured when opening
the dialog; a cross-tab project switch is rejected before writing. Omitted
flags preserve legacy linked imports. A version supplied for a new import is checked too.
One-time import cannot silently remove or replace an existing link; already
linked candidates are disabled with an explanation and a route back to the
existing re-import/update action. No matching selectable candidate and no safe
new-copy path leaves confirmation disabled. Name-only suggestions may be
rejected by explicitly choosing a new copy; stable general matches never allow
this duplicate-creation escape hatch. Cancellation is read-only.

The library page reloads authoritative project-import status after either
method. A one-time copy continues to offer import, rather than pretending to
have an update subscription. Linked re-imports keep their prior update,
conflict and pin semantics. Both copy paths retain the project/entry lock and
identity guards. Concurrent or repeated confirmations cannot duplicate a
general crop or overwrite a stale existing target. The new crop-side copy
endpoint, like linking, is unavailable to project API tokens.

Import/link serialize on the project row before locking the entry. A general
import with an existing candidate returns 409 `existing_crop_requires_link`.
A stable general-crop species match also blocks `mode=new`; a name-only suggestion permits
an explicit new-copy choice when the user rejects the suggested identity. Linked re-import retains its existing update/conflict flow.
Current link clients send the preview's library `base_version` and local
`expected_updated_at`; stale confirmation is rejected before any field changes.
Companion writes advance the timestamps of both related general crops, including
unlinked candidates, and share the project lock with linking. A neighbour edit
after the preview therefore invalidates confirmation before relations are replaced.
Project-wide history recovery also advances crop timestamps, including crops whose
shared relations changed without their own snapshot being restored.
Older clients may omit these optional preconditions.

Project history records the resulting private crop link, applied or rejected
library version, divergence and species after publish, link, copy, sync,
import, decline or species correction. A completed project version includes
the seed packages copied on import and any private sibling crops that adopted
the species. The shared entry and its revisions stay in the library's own
history during a project restore. See [Versioning and History](./versioning-and-history.md).

Ordinary crop CRUD, implicit general creation, library species changes and
history/undelete restores share the project lock and validate prospective general
identities. These writers use a non-waiting project lock and return 409 when busy,
so callers already holding a library lock cannot deadlock with an import holding
the project lock. A crop rename reloads its current group identity after taking
the lock, then validates and renames the crop and its active siblings together.
A conflicting restore rolls back the entire operation, including
varieties, history and media state. Project-wide history recovery retains its
established skip for a hard-deleted ghost snapshot whose general-crop name is
already occupied; no second row is inserted. Existing legacy rows remain representable;
no data migration chooses a canonical general crop. Project-wide restore preserves
unchanged legacy general identities while validating the complete final crop
set before writing. Valid species/name exchanges are restored together; temporary
normalized names inside the transaction avoid transient unique-name collisions.
New ambiguity is rejected, including conflicts with retained untracked rows. Variety re-import as a new
copy remains supported and reuses the existing general crop.

Legacy duplicate general rows are not merged or repaired. Extra general rows
render as general entries rather than varieties. Renaming a crop of such a group
is still rejected. Users clean the data up themselves by deleting the surplus
general crop (#3013, owner decision 2026-12-24; no production repair script):

- While a group holds several general crops, deleting one of them archives only
  that row; the other general crops and all varieties stay. Deleting the last
  remaining general crop keeps the cascade to its varieties, and deleting a
  variety archives only that variety. Single deletion, the delete preview and
  bulk deletion share these rules (`crops_affected_by_delete` and
  `_affected_crops` in `farm/services/crop_deletion.py`), so the preview and the
  deletion always name the same rows. Bulk deletion ends a group only when every
  general crop of it is selected; "delete all" is never blocked by a duplicate.
- Varieties inherit from the lowest-ID general crop (`find_general_crop`). When
  exactly that row is deleted, the next general crop becomes their source. The
  delete preview returns it as `inheritance_source` (stored name) and sets
  `inherited_values_change` when any kept variety's effective inheritable
  fields, timing windows or offered growing methods would differ; the generated
  display colour is not compared. `kept_variety_count` counts the varieties that
  stay and `ambiguous_general_group` still reports the duplicate, without
  blocking anything.
- The dialog names the crop by its stored name when another general crop of the
  group shows the same name (for example "Porree" instead of a second "Lauch")
  and says that the varieties are kept. The bulk preview uses the stored names
  for such rows as well.
- Undo (single undelete and bulk recovery) passes the archive time to
  `validate_crop_identity(restored_from=…)`. A general crop may then come back
  beside the general crops of its species that were active with it at that time,
  read from their latest history revision strictly before the archive time. A
  general crop that has revisions, but none before that time (for example once
  `cleanup_history` pruned it), blocks the undo: the check fails closed.
  Retention keeps each row's latest revision before its cutoff, so an undo
  within the retention window always has the evidence. A general crop with no
  revision at all never had history (older writes did not record any, and
  cleanup never removes an entity's last revision), so it never changed and
  counts as active from its `created_at` if that lies before the archive time. A name conflict, or a general crop created or restored after the
  deletion, still returns `409 crop_name_conflict`. Every other write keeps
  rejecting new duplicates.

Initial linking offers **Nur lokal** using the same pin rules as an existing
link's sync. The explicit sharing column updates only selected library fields;
the third choice persists `library_pinned_fields`, excludes that field from later
library pulls/pushes and can be released explicitly through the existing sync UI.
`link-public-crop` validates all decisions and applies them with the link and
normalized final baseline in one transaction. Identity fields, empty values and
species-invariant variety fields retain their existing restrictions. Taking
library values or pinning private ones requires no contribution consent; explicit
sharing uses the ordinary direct-edit permissions and current contribution terms.
Copy-only choices remain private when switching back to linking.

Germination comparisons show temperature and light requirements independently.
Their deprecated `germination_types` projection is omitted when both lists are
unambiguous; historical conflicting flags remain reviewable. A canonical pin
also protects its legacy projection, without pinning the other canonical axis.
Explicit new pins survive compatibility pulls. Opposite pull/share decisions
through overlapping legacy and canonical fields are rejected atomically, so
normalization cannot overwrite a confirmed share or leak a private pinned value.

## Moderation page behaviour (#2935)

The page is split into tabs (MUI `Tabs`, `crop-library/moderationTabs.ts`):

| `?tab=` | Label | Sections | Count |
| --- | --- | --- | --- |
| `contributions` (default) | Contributions | contributions queue | open contributions |
| `species` | Crop species | species proposals, species list, species changes | open proposals |
| `plant-health` | Diseases & pests | pest and disease catalogue | open proposals |
| `published` | Published & removed (*Removed* while contributor trust is off) | direct publications, removed crops | none |
| `contributors` | Contributors | moderator requests, moderators (#2923), contribution rules | open requests |

An unknown or unavailable value shows the default tab; `contributors` exists
only for platform admins or with contributor trust on. The deep links
`contributionId` and `speciesId` pick their tab themselves and keep it in the
URL once handled. All panels of the available tabs stay mounted and the
inactive ones are hidden, so filters and search text survive a switch; nothing
is stored in the browser. Counts are server counts (`page_size=1` or the
list's `count`), so they also cover rows beyond the shown page; the open
contributions count is shared with the crop library's topbar badge
(`moderationCounts.ts`). The same count fetch provides the total shown on the
*New replies* view switch (every contribution with an unhandled reply,
including open ones; hidden when zero, while *Pending* and *Rejected* show no
number; #3359). Removed crops appear after the live feed above them
has loaded, so it cannot push them away (#2730).

`/app/public-library-moderation` (`PublicLibraryModerationPage.tsx`) shows
its spinner on the first load only. A decision removes its row from the shown
list at once, and the refresh runs behind it, so scroll position, filters,
search text and the remaining selection stay. The same holds for the lists
inside the page's panels (pest and disease catalogue, directly published
contributions, contribution rules). Three rules keep this safe:

- A decided row is removed locally and never comes back as open because the
  refresh failed; the failure is reported in a snackbar with a retry action.
- Every list keeps a request sequence; a response overtaken by a newer one is
  dropped.
- Keyboard focus moves only when it was lost: to the row that took the
  decided row's place, or to the section heading, **never onto an action**, so
  a second Enter cannot approve, reject or grant anything unseen.
  `useDecisionFocus` does this; `data-decision-list`, `-row` and `-heading`
  mark the elements, and rows and headings are focusable (`tabIndex={-1}`,
  rows named after their entry). A new list with decisions uses the same hook.

The "new replies" view keeps a decided contribution with its new status, as
it still waits for the reply to be handled.

#### Sorting and complete lists (#3223, #3359)

The column headers of the moderation tables sort in the browser
(`crop-library/moderationSort.ts`, `SortableTableCell`):

| Table | Sortable columns | Default |
| --- | --- | --- |
| Contributions (each of the three views) | Entry, Type, Proposed by, Date | the server's order: oldest first, latest decision first (*Rejected*), longest waiting reply first (*New replies*) |
| Crop species proposals | Name, Proposed by | name |
| Removed crops | Name, Reason, Date | name |
| Moderator requests | User, Date | newest first |

- Text is compared as the row shows it, with the UI locale and numbers by
  value ("#2" before "#12"); dates by the value the view's date column shows.
  Rows with the same value keep the table's default order in both directions,
  rows without a value come last in both.
- The default of the contributions, species proposals and requests leaves the
  server's order untouched. Removed crops are always pre-sorted by their
  localized display name here, because the server orders them by their stored
  name; rows with the same reason or date therefore stay in alphabetical name
  order in both directions (#3359).
- The order is remembered per table and browser (`moderationSort.<table>`,
  `viewStateStorage.ts`), the three contribution views separately. Filters are
  not stored ([search](./search.md)).
- Below `md` the contributions table hides the *Proposed by* and *Date*
  columns, shows both values in a small secondary line below the entry's name
  (using the view's date), and adds a *Sort by* field over the same state to
  the filters (#3223, #3359).
- The bulk approval dialog lists the selection in the visible order. Changes
  of the **same entry** are still approved in the queue's order, so sorting
  never applies an older change on top of a newer one.
- Change packages above the queue are not sorted.

Sorting needs the whole list, so the three contribution views and the species
proposals load every page (`fetchAllPaginated`). The server orderings are
unique (`created_at, id`; `reviewed_at, updated_at, id`; reply time, `id`; the
unique species name), so pages do not overlap by themselves. A decision made
by someone else while pages load can still shift the offsets: repeated rows
are dropped by id, and a skipped row appears with the next refresh.

### Moderator role: invitations, removal and record (#2923)

The role is the `Public Library Moderators` group (or the permission
`crops.moderate_crop_species` granted directly; `moderator_role_query`). It is
given by an approved application or an accepted invitation, never by the
invitation alone, and it never changes the contributor trust level.
`crops/moderator_services.py` holds every transition; each locks the affected
user row, so double submits and concurrent admins cannot act twice.

| Endpoint under `/api/public-library/` | Who |
| --- | --- |
| `GET moderators/`, `POST moderators/<user_id>/remove/` | library admins |
| `POST moderator-invitations/`, `POST …/<id>/withdraw/` | library admins |
| `GET moderator-role-events/` | library admins |
| `POST moderator-invitations/<id>/accept/` and `…/decline/` | the invited user |
| `POST moderators/give-up/` | a moderator |

Applications themselves (`moderator-requests/`) can be created, read and
decided, never changed or deleted.

All are session-only: API tokens and MCP have no access. Invitations go to
existing, active, non-demo accounts; nobody is emailed. Staff and superusers
are listed as admins and can neither be removed nor give up the role, so no
one can lock the library out. Removal drops the group and any direct
permission; tokens and AI connections check the role on every request, so they
lose moderator access at once. Contributions and past decisions stay. After
removal the account can apply or be invited again.

## Plant-health catalogue and crop selections (#1011)

The global, moderated plant-health catalogue uses separate entry, translation,
host-evidence and revision models in `crops/plant_health_models.py`. It reuses
the crop-library moderator role and platform token surface, with session-only
approval. Its eight-language editor is in the moderation page's *Diseases & pests* tab.
Private structured crop selections preserve free names and explicit catalogue
UUIDs. Public selections contain only UUID references; publication offers
explicit private mapping and one-language proposals while unresolved names stay
private. Library comparison, pins, history and full/selected-field updates use
official UUID sets and retain private names and unchanged variety inheritance.
Legacy `pests_diseases` prose and omitted public language versions are preserved.
Filters and a confirmed shared-pathogen view remain a subsequent #1011 part. See
[Plant-health catalogue](./plant-health-catalogue.md) for evidence, identity,
partial-name writes, archival, API and migration contracts.

## Selecting a culture's varieties during import

The library page and compact picker share `PublicCropVarietyImportDialog`.
It loads every published entry for the selected species independently of search,
preselects missing varieties, and stages existing-culture decisions through
`ExistingCropLinkDialog` without issuing its normal individual writes. The
original direct flow remains for cultures without varieties and for individual
variety imports. The varieties-section action can complete an already linked
culture without updating its parent.

The dialog reads the import previews of all entries as soon as the list shows
(unless more than 500 varieties can be imported), so its note about comparisons
appears only when a selected entry needs one (#3332). The first submit uses that
result; a retry reads them again. Once something was imported, the import
dialog's leave button says **Close** instead of **Cancel**.

The scoped `import-selection` action validates an explicit parent and at most
500 varieties, then `public_crop_import_selection` reuses the ordinary import
and initial link/copy services inside one project-locked transaction. All local
snapshots are validated before writes; existing variety decisions are applied
before changing their parent's inherited values, while new varieties follow the
parent. Already linked rows are read without updating them. Authorization,
explicit sharing, private pins, terms, public versions and rollback retain the
existing service boundaries. See the [state matrix](crop-library-state-matrix.md#selecting-varieties-during-import-1141)
for cancellation, retry and concurrency behavior.

Library identity pulls, initial links and applied updates share the project crop
identity guard. A conflicting nonempty variety returns `crop_variety_conflict`
(HTTP 409), independent of supplier. Validation precedes companion writes; the
transaction rolls back proposals, public/private revisions, pins and source
metadata if a recognized database identity race is detected after validation.

New library-created rows use the same prospective identity guard, including
when a differently classified local variety was excluded from link candidates.
An automatic duplicate import is rejected; an explicit new-copy request retains
its existing unique-name behavior.

### Bulk import across cultures

The library page, mobile selector and compact picker share selection scoped to
the active project. The toolbar reports the number of eligible parents in the
current search and filters. The preview expands selected parents to their
published varieties when **Include varieties** is selected. **Link** (import and
link) is the default for new entries, unambiguous existing species matches
(`match_type: "species"`), and — as a deliberate exception to the single-import
rule (#2841) — a single unlinked unclassified candidate whose normalized name
equals an official name of the entry's published species (canonical name or
common name in any supported language) and does not also resolve to another
published species as a name, synonym or regional name
(`match_type: "official_name"`). An existing match uses its field comparison
and versioned target snapshot. Empty project fields can take library values,
and differing project values are pinned where supported; own values are never
replaced without an explicit choice (for an `official_name` match whose stored
name is the species' official name in another supported language, link mode
aligns the canonical name without counting it as a replaced own value while
one-time copy keeps the local name). A conflicting value that cannot be pinned,
an already-linked candidate, an alias/regional-name match (`match_type: "alias"`),
an ambiguous official or legacy name (`match_type: "ambiguous_name"`), or
multiple candidates needs review before that entry can be imported. If its
parent needs review, its varieties also wait; once a parent is ready (including
via an unambiguous official-name match), its varieties are selectable. Ready
entries can be imported immediately.

The dialog lists crops in three groups: **Decision needed** (the general entry or
one of its varieties needs review; only shown while something does), **Ready**, and
**Already linked** (a crop and all its varieties are linked, last, with the update
action). Group counts are numbers of crops; "Ready" counts crops with at least one
entry to import, so skipping a row lowers the count but never moves it. Varieties
are collapsed behind one line below their crop (names, shortened after three, plus
how many differ from **For all**, how many have an update, or that they wait for
or share the fate of a blocked general crop). A crop is expanded from the start
when a variety needs its own review, and stays as the user left it across action
changes and preview reloads. The header holds **Include varieties** and **For
all** (the default action, accessible name "Default action for all crops"); it
never overrides a row's own choice. The footer button names the number of entries
to import, and while decisions are open a note says what is left out.

Every row in which an action is possible shows the action selection (**Link**,
**Import once**, **Skip**; accessible name "Action for <name>"). Choosing values is
separate from the action: the store keeps them independently
(`BatchImportChoice` with `action` and `selection` in `batchImport.ts`), so a row
with own values but no own action follows **For all**, including **Skip**, and a
value selection survives action changes, **Skip** and back, **Include varieties**
and a preview reload. A library value stays a library value and a kept project
value stays kept (pinned when linking); only the canonical name alignment of a
linked import is never carried into a one-time copy. A field that cannot be
pinned can only be kept by a one-time import: a selection that keeps one while
the row's action is **Link** puts the row back to review (the same rule as for
**For all**), and **Review** then offers only the library value for that field
in link mode. A selection is re-checked against the public
version and the local snapshot after a reload, and a stale one returns the row to
review.

| Row | Below the name | Link | Selection |
| --- | --- | --- | --- |
| Match with differing values | what happens to the values ("Adds to your crop: 8 new fields, 3 own values stay") | **Choose values** | yes |
| Own value selection | "Your selection: …" | **Change values** | yes |
| Match without differing values | "No differing values" | none | yes |
| New general crop / new variety | "New in your project" / nothing | none | yes |
| Skipped | nothing | none | yes, set to **Skip** |
| Needs review | the question, or "Needs review" | none (**Review** button instead of the selection) | no |
| Resolved through **Review** | value result | **Review** | yes |
| Variety of a skipped or unresolved general crop | why it is blocked | none | no |

**Choose values** opens the comparison in a values-only mode for the row's current
action (no target, link / one-time choice or skip), with **Apply selection**,
**Cancel** and **Reset to preselection** (which removes the own selection). The
**Review** dialog decides target, action and values together, and what was chosen
there shows up in the row. When review is needed because of a synonym/regional-name
match, an ambiguous name or several selectable candidates, the row and the
dialog ask that question and name the project crop or crops; other review causes
(a non-pinnable value conflict or an already-linked candidate) keep the generic
label. An entry that needs a target or conflict decision stays in review even when
a candidate has zero differing values. One-time import through **For all** is the
safe copy: differing project values are kept and only empty project fields are
filled. A preview reload keeps a reviewed target only while it can verify the same
public version and local snapshot.

Already linked entries stay unchanged and show whether a library update is
available. A row marked "Linked · update available"
(`project_import_status.is_up_to_date` is false) also offers **Update**
(`BatchImportUpdateAction`). It opens the single-entry update flow
(`usePublicCropUpdate` / `PublicCropUpdateDialog`, with version check, local and
pinned values) for that row's project crop only, even while **Import** is
disabled. It is not part of the batch plan. After an update the preview reloads
in place, so the row statuses refresh while the selection, individual choices
and **Include varieties** stay, and **Import** is disabled until the reload
finishes. Bulk updates from My crops are a separate workflow.

`POST /api/public-crops/import-batch/` takes `expected_project_id`, a client UUID
in `request_id`, and explicit `groups` containing `parent_id` and versioned
`decisions`. Each group contains its parent and up to 500 varieties, with a
request limit of 2,000 entries. Existing targets carry their comparison
timestamps. Decisions that would share project fields are rejected before any
write. The service applies the ordinary import and link/copy rules under the
project lock, with one savepoint per culture and its selected varieties. The
response lists each group's entry operations or an error code for that culture.

Confirmed changes share one selectively undoable history operation. If the
response is lost, retrying the original request retrieves its receipt. Closing
the confirmation leaves **Check import result** available in the same library
view for the current project. After a
confirmed partial result, the browser previews only the failed cultures for a
new request. Explicit field or mode decisions in a failed group need fresh
review before being submitted again. It refreshes project link indicators
while retaining search and filters. [Import history and receipt replay](versioning-and-history.md#grouped-operations-and-imports)

The Django admin dashboard counts successful bulk imports and import undos by
receipt completion time. Older undo receipts use their creation time. It adds
selection imports and applied linked updates from `CropLibraryUsageDay`, which
stores counts by project, UTC date and outcome. The server assigns the date
after applying the changes. The counter is saved in the same transaction, so
the count and its changes become visible together on commit. These counters omit
identities of individual users and crop details. Project deletion removes its
counters, and `cleanup_history` retains 30 UTC dates of counters.

For local acceptance, reuse the guarded `seed_library_import_acceptance`
command with `--include-variety-selection`. In **Carrot variety selection
(partial)**, search for the synthetic Carrot entry and select it together with a
library crop absent from that project. Preview with **Include varieties**
enabled. The linked parent and first variety are skipped, the missing variety
and fresh crop can link, and review shows the existing Rodelika's private note
and growth duration. Switch the missing variety to a one-time import, then
confirm. Check the existing crop IDs, plan reference and private values in
Cultures. Use the command's `--include-name-conflicts` fixture to verify a
name-only match waits for review. [Local fixture command](work-execution-queue.md#local-test-data-handoff)

### Multilingual species moderation table

The proposal table uses the languages in the shared UI configuration.
With “Show all languages” off, only the current UI language is displayed.
Changing the language or toggle preserves selection. Each fixed
identity cell shows how many supported languages have a nonblank common name.
Synonyms do not count. Approval still requires names in the four languages
listed above. Optional Italian, Portuguese, Dutch and Swedish names remain
visible when present and are preserved on approval.

The table scrolls horizontally within a focusable region. Selection and identity
stay fixed on the left; approve/reject stay fixed on the right. Narrow screens
use labelled icon actions and narrower identity cells to leave room for readable
translation columns. Synonyms and regional names remain visible below each name.

Local acceptance: preview `seed_species_moderation_acceptance --username
<existing-local-moderator> --database-name <exact-local-database>` with
`DJANGO_ENV=development` and `OFP_LOCAL_TEST_DATA=1`; inspect the target, then
repeat with `--apply`. The inherited database guard requires local data and
current migrations. It creates a private marker project and three synthetic
pending proposals with 8/8 names, 6/8 including all required names, and 6/8
missing English.
Existing library rows and user roles are unchanged; repeats preserve manual
edits and approval/rejection decisions. In local moderation, toggle languages,
scroll both ways on phone/desktop and check pinned identity/actions, synonyms,
counts and unchanged single/bulk approval rules. Never run this in production.
