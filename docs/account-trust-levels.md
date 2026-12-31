# Account Trust Levels

How OpenFarmPlanner decides whether an account's public crop-library
contributions go live or are reviewed first, and how fast any account may
write.

This is anti-abuse plumbing, not a permission system. Trust level never
decides *whether* someone may do something in their project; project
membership and the moderator/admin roles still do that. It only decides how a
crop-library contribution is routed: which field groups apply immediately,
which wait in a queue, and (for a restricted account) whether the account
contributes at all. Trust never grants a moderator role, token decision
permissions or the moderator-only library editor. Write rates are the same
for every account ([Rate limits](#rate-limits)).

## Contents

- [The levels](#the-levels)
- [No automatic promotion](#no-automatic-promotion)
- [Rate limits](#rate-limits)
- [Data-growth guard rails](#data-growth-guard-rails)
- [What the "new" level restricts](#what-the-new-level-restricts)
- [Moderated crop-library contributions](#moderated-crop-library-contributions)
- [Risk-based contributions](#risk-based-contributions) (#2419)
  - [Activation](#activation)
- [Retention of trust and moderation data](#retention-of-trust-and-moderation-data) (#2531)
- [Privacy policy text and informing existing accounts](#privacy-policy-text-and-informing-existing-accounts) (#2528)
- [Provenance flags](#provenance-flags)
- [Registration hardening](#registration-hardening) (incl. activation email resend)
- [Settings reference](#settings-reference)
- [Known gaps](#known-gaps)

## The levels

`accounts.models.AccountTrustProfile` holds one row per user, created lazily.
The stored values `new` and `established` keep their spelling; the UI calls
them *Standard* and *Vertrauenswürdig*.

| Level | Constant | Meaning |
|---|---|---|
| `new` | `AccountTrustProfile.TRUST_NEW` | The default for every account (*ordinary contributor*). Low-risk, genuinely missing values, new non-conflicting entries (varieties and general entries for official species), and changes or removals in low-risk groups on the contributor's own unused entries publish directly; everything else is reviewed ([Risk-based contributions](#risk-based-contributions)). |
| `established` | `AccountTrustProfile.TRUST_ESTABLISHED` | *Trusted contributor*, granted explicitly only. May additionally change unprotected values, add cultivation methods, and remove own values on own unused entries; protected values, removals on used entries and identity changes stay reviewed. Together with the moderator role it makes a library editor whose contributions publish completely. |
| `review_required` | `AccountTrustProfile.TRUST_REVIEW_REQUIRED` | Restricted: every contribution is queued, whatever it changes. |
| `contributions_disabled` | `AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED` | Restricted: publish, the push part of a sync or link, trade names, translations and restores of library entries are refused with `403 library_contributions_disabled`. The account's own projects, imports and private crops are unaffected. |

Moderators change a level in the moderation page (*Beitragsstufe*), always
with a reason; `accounts.trust.set_contributor_trust()` records each change
as an `AccountTrustTransition` (subject, actor, from, to, reason, time) and
refuses a stale decision and a change of the moderator's own level. The
dialog sends back the level and the current decision it loaded
(`current_decision_id`); a different level answers `409 trust_level_changed`,
a different current decision (for example a reason another moderator
replaced in the meantime) `409 trust_decision_changed`, and the dialog
reloads; the reason is kept. After a successful save the dialog closes with a
snackbar and focus returns to the opening button (or its row or section once
the lists have reloaded), while a failure keeps it open with the input.
Keeping the current level with a new reason
(*Grund ersetzen*) replaces the reason of the current decision, for example
to remove details it no longer needs; it is recorded as a decision with the
same from and to level, and is refused without a current decision
(`trust_level_unchanged`) or with the same reason (`trust_reason_unchanged`).
The newest decision is the current one; every earlier one is superseded and
expires ([Retention](#retention-of-trust-and-moderation-data)). Changing the level of another moderator,
staff member or superuser needs a library admin. A decision takes effect on
the account's next request: the policy reads the stored level every time.
`grant_established_trust()` remains for tests, E2E fixtures and local
development data. Final account deletion deletes the account's trust profile
and every transition about it, reasons included, clears it as the actor of
transitions about other accounts and of switch changes, whose reasons still
justify those accounts' state, and removes its exact email addresses from
those reasons (#2307, #2531, [account-deletion.md](./account-deletion.md)).
Only complete addresses are replaced: an address that merely contains the
deleted one (`joann@example.com`, `jo#ann@example.com`,
`ann@example.com.au`, `"ann@example.com"@example.org`) stays unchanged. The
quoted-local-part exception needs an opening quote before the address on the
same line, so a later `"@` (`ann@example.com; see "@admin"`) does not protect it.
Restoring the account within the recovery window keeps its level.

## No automatic promotion

Until #2413, `resolve_trust_level()` promoted an account to `established`
the first time it ran after the account was 7 days old with 3 crops and
planting plans. A production moderation review on 2026-12-08 showed why that
is not evidence of contribution quality: three recent accounts submitted 29
proposals that changed general lettuce spacing again and again, claimed
implausible yields and would have overwritten researched recommendations,
and project templates satisfy the activity count on their own. Those
accounts would have edited the library directly a few days later, without a
moderator deciding it.

Now `accounts.trust.resolve_trust_level(user)` only reads the stored level
and never changes it (nor creates the profile row), so the GET preview that
asks "will this publish be moderated?" no longer writes. An account becomes
established only through a moderator's explicit decision
(`set_contributor_trust()`) or, in tests and fixtures,
`grant_established_trust()`. Nothing in #2419 counts contributions, age or
activity towards a level.

Migration `accounts/0022_no_automatic_library_trust` revoked the automatic
promotions that already existed. Production had no other way to become
established — the profile is not in the Django admin, and the explicit grant
was only used by tests, E2E fixtures and local development data — so every
established account was reset to `new`, except staff, superusers and
crop-library moderators (`crops.moderate_crop_species`, directly or through a
group), who keep their level. A reset account keeps `established_at` as the
record of the revoked promotion and gets `automatic_trust_revoked_at`, the
audit marker of this migration. Its pending proposals, drafts and histories
are untouched. Reversing the migration restores exactly these accounts.

### The former new-account write cap

Until #2376 the age and activity rule also lifted a separate new-account
write cap (100 writes an hour until the account was 7 days old with 3 crops
or planting plans). It blocked a fresh account's seed-catalogue import and
plain Graphic autosave, so it was replaced by one write budget for every
account ([below](#rate-limits)), together with the age and activity rule and
its `TRUST_ESTABLISHED_MIN_*` settings. The `write_limit_lifted_at` column
stays in place, unused, so a code rollback still finds it; a later
migration drops it.

## Rate limits

Private project data does not depend on account age or trust level: after
activation every account gets the same limits. All write throttles are
global default classes in `REST_FRAMEWORK['DEFAULT_THROTTLE_CLASSES']`, so
they cover every endpoint without a per-view opt-in.

| Scope | Class | Counted per | Default | Applies to |
|---|---|---|---|---|
| `user_write_burst` | `accounts.throttling.UserWriteBurstRateThrottle` | user | 120/minute | every write |
| `user_write` | `accounts.throttling.UserWriteRateThrottle` | user | 2000/hour | every write |
| `library_write` | `accounts.throttling.LibraryWriteRateThrottle` | user | 60/hour | public crop library contributions |
| `api_token_read` | `farm.agent_api.throttling.ApiTokenReadRateThrottle` | token | 2000/hour | reads with a `ProjectApiToken` |

- **One write budget per user.** A write is any method other than `GET`,
  `HEAD` and `OPTIONS`, invalid requests included. The browser session and
  all of the user's project API tokens draw on the same two windows, so
  creating a second token does not double the budget. 2,000 an hour covers
  a 1,000-variety import sent one request at a time and heavy Graphic
  autosave; 120 a minute keeps one client at about two writes a second and
  means the wait after a burst is under a minute.
- **The library write scope** applies to every trust level, on top of the
  write budget and of moderation. A view opts a request in through
  `is_library_write(request)`: `PublicCropViewSet` for entry edits,
  translations and change proposals, `CropViewSet` for `publish-public` and
  a `public-sync` that pushes fields (a preview or a pull-only sync is not
  counted), and `CropSpeciesChangeViewSet` for an API token's crop species
  change drafts (create, update, `entries`; #2762). Trade-name edits and reports keep their own
  `public_crop_trade_name_write` / `public_crop_report` scopes.
- **`X-Client-Declared-Type: agent` changes no limit.** It only sets the
  `origin_declared_agent` provenance flag, so automation and people get the
  same limits.
- **A direct library edit token has its own library scope.** A superuser's
  `ProjectApiToken` with `library_direct_edit` draws on
  `library_admin_token_write` per token instead of `library_write`, so a
  research batch does not exhaust the browser's contribution budget; the
  per-user write budget still applies (#1650). A token that prepares
  changes (#2931, including a moderator's legacy #2761 direct-edit token)
  keeps drawing on `library_write`, like the moderator's browser edits, and
  holds at most `PUBLIC_CROP_MAX_PREPARED_CHANGES_PER_USER` (200) open
  prepared changes per account, apart from the ordinary limit of 20 pending
  contributions.
- **The crop-library token is outside the user budget.** The platform
  admin's `CropLibraryApiToken` keeps its own `crop_library_token_read` /
  `crop_library_token_write` ceilings (#1650).
- **No database work.** The write throttles key on `request.user.pk` and
  read nothing else; `resolve_trust_level()` does not run on private writes.

Every throttle in `config/rate_limit_headers.py`'s `RateLimitHeadersMixin`
records its budget once it has counted a request, and
`RateLimitHeadersMiddleware` answers with the IETF `RateLimit-Policy` and
`RateLimit` headers (draft-ietf-httpapi-ratelimit-headers, structured form),
one item per scope that counted the request. A `429` keeps DRF's
`Retry-After` header and the `retry_after` body field from
`config.exceptions`. The client-facing description is the
[Rate limits section of the API guide](./api.md#rate-limits).

## Data-growth guard rails

Rate limits bound requests, not storage: within its write budget one account
could still create tens of thousands of rows a day, and each crop costs
2.5–6 KB including its history. Three guard rails close that gap (#2379).
They are not plan limits; no normal user should ever meet them, and
containment stays manual (deactivate the account, revoke its tokens).

**Ceilings.** `farm/services/data_ceilings.py` holds them, read from
settings so operators can raise them without a deploy:

| Ceiling | Setting | Default | Counts |
|---|---|---|---|
| Crops per project | `MAX_CROPS_PER_PROJECT` | 20,000 | active crops (Kulturen and Sorten; crops in the trash do not count) |
| Projects per account | `MAX_PROJECTS_PER_USER` | 50 | active projects the account administers, which includes every project it created; shared projects where it is a member do not count |

The defaults are the examples from #2379. The crop ceiling is far above the
largest production project measured for #1607 (a few hundred imported
crops); projects per account were not measured from here, so check
production before lowering either value. A write that would cross a
ceiling is refused with `409` and a stable code, `project_crop_limit_reached`
or `user_project_limit_reached`, plus the numeric `limit`; the frontend
shows its own localized message. The crop ceiling is checked in
`Crop.save()` for every new crop, whatever path creates it (crop form, API
token, spreadsheet import, token import, library import, implicit Kultur),
and DRF rolls the request transaction back, so a request never leaves half
an import behind. The imports also check up front: the spreadsheet preview
returns `crop_capacity` (`limit`, `available`) and the browser refuses a file
whose new crops do not fit before it writes its first batch; a token import
draft is refused at apply time when its `create` rows do not fit. The
project ceiling is checked with the account row locked when a project is
created, a demo project is loaded into the account, or a project is restored
from the trash. Accepting an invitation is never refused.

**One log line per 429.** `config/throttle_log.py`'s
`ThrottledRequestLogMiddleware` writes `Request throttled scope=<scope>
user_id=<id>` (logger `config.throttle_log`, `-` for anonymous requests)
for every `429`, whichever throttle or view produced it. Throttles record
the refusing scope through `RateLimitHeadersMixin`; a hand-written `429`
names its error code instead. The line carries no IP address, path or
payload.

**Daily growth check.** `python manage.py check_data_growth` (optionally
`--day YYYY-MM-DD`, default yesterday in UTC) sends one email to
`OPERATOR_ALERT_EMAILS` listing account and project ids, never names or
content, when on that day:

- an account created at least `GROWTH_ALERT_ROWS_PER_DAY` rows (default
  5,000), counted as `created` entries it recorded in project history;
- an account was refused with `429` at least `GROWTH_ALERT_THROTTLED_PER_DAY`
  times (default 200), counted per UTC day in the cache by the log
  middleware, so a client hammering a limit causes no database writes; with
  Redis unreachable this count lapses like the limits themselves;
- or, at the time of the check, a project holds more than
  `GROWTH_ALERT_CEILING_SHARE` (default 0.5) of the crop ceiling, or an
  account more than that share of the project ceiling.

Below every threshold it sends nothing. Without recipients it prints the
report. The schedule lives in the Ops repo (`cron.d/`), next to the other
operational checks (#2012, #2021); run it shortly after midnight UTC.

The superuser [usage overview](./usage-analytics.md#rows-per-project) lists
the projects with the most rows, with their crops and history size.

## What the "new" level restricts

**1. Crop-library contributions are routed by risk.** Only low-risk,
genuinely missing values, new non-conflicting entries (varieties and general
entries for official species) and low-risk changes/removals on the
contributor's own unused entries publish directly; see
[Risk-based contributions](#risk-based-contributions).

**2. A cap on standing moderation backlog per account.**
`farm.crops.moderation.pending_queue_limit_exceeded()` rejects a new
`PublicCropChangeProposal` (edit or new-publish) with
`429 pending_proposal_limit_exceeded` once the submitting account already has
`PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER` (default 20) proposals sitting
at `STATUS_PENDING`. This is deliberately independent of the
[rate limits](#rate-limits): those bound requests per hour, so a slow drip that never
trips the hourly rate could still, given enough hours, pile up an unbounded
backlog for moderators to work through. The cap is checked per-request in
`PublicCropViewSet._queue_edit_proposal`, `CropViewSet.publish_public` and the
push part of `CropViewSet.public_sync` rather than in
`requires_moderation_queue()` itself, since only a request
already routed into the queue needs it.

## Moderated crop-library contributions

### The direct library editor is moderator-only

Editing a library entry's data directly (`PUT`/`PATCH
/api/public-crops/{id}/`) and creating an explicit change proposal (`POST
.../change-proposals/`) require library moderator rights
(`crops.permissions.is_public_library_moderator`: the moderator group,
staff or superuser) since #2417. Everyone else, established accounts
included, gets `403 library_editor_moderator_required` and contributes from
their own project crop instead: `publish-public` and the push part of
`public-sync`, which keep the moderation and trust rules below. The rule is a
permission, not a trust level: trust decides whether a contribution applies
live or waits for review, never who may use the editor. Removing the
moderator role takes effect on the next request. A moderator's own token or
new-trust session still queues its editor writes, as before; a moderator's
token with the prepare option collects them in a package instead (#2931).

Restoring an older version (`revert/`) stays open to everyone, but only a
moderator restores live; anyone else's restore is queued for review whatever
their trust level. Trade names, translations, reports and discussions are
not part of the editor and keep their own rules.

### Live or queued

`farm.crops.moderation.requires_moderation_queue(request)` is the single
decision point. It returns true for:

- any request authenticated with a `ProjectApiToken` — **regardless of the
  token's scopes, and regardless of the account's trust level**. A token
  belonging to a long-established member still queues. The single exception
  is a token whose owner is an active superuser and opted it into
  `library_direct_edit` (`ProjectApiToken.edits_library_directly()`, #1650);
  it never comes from trust, and losing the superuser role ends it on the
  next request. A token with `library_prepare_changes` (moderators and
  superusers, #2931) or a moderator's legacy `library_direct_edit` token
  (#2761) never writes live either: in the library entry editor
  (`PUT`/`PATCH` on an entry and `relink-species`,
  `farm.crops.moderation.prepared_change_token`), with an expiry less than 8
  days after its creation, i.e. by the end of the seventh day
  (`ProjectApiToken.prepares_library_changes()`), it **prepares** the change
  in the token's package for a moderator to confirm in the app
  ([Prepared changes from moderator tokens](./crop-library-architecture.md#prepared-changes-from-moderator-tokens-2931)).
  Losing the moderator role ends it on the next request.
- any session-authenticated user still at the `new` trust level, however
  old or active the account is.

Explicitly established moderators on a normal session keep the live editor
behavior; trust alone never opens the editor (#2417).

| Caller | Editor write, restore (`requires_moderation_queue`) |
|---|---|
| Moderator session, `established` | Applies live |
| Session, `new` (including revoked automatic promotions) | Queued as a `PublicCropChangeProposal` |
| API token, any trust level | Queued as a `PublicCropChangeProposal` |
| Superuser's token with `library_direct_edit` | Applies live; `base_version` required, origin recorded in the version |
| Moderator's or superuser's token with `library_prepare_changes`, or a moderator's legacy `library_direct_edit` token (#2761, #2931) | Entry edits and species corrections are prepared in the token's package and go live once a moderator confirms them in the app; protected, reviewed and curated values are prepared too and each needs its own decision; `base_version` required; restores are not reachable |
| Anonymous | Rejected earlier by authentication, never reaches this check |

Since #2419 this decision only covers the moderator-only editor and
`revert/`. Contributions from a project crop (`publish-public`, the push part
of `public-sync` and of `link-public-crop`) are routed per field group by the
contribution policy described in
[Risk-based contributions](#risk-based-contributions).

Queued edits and explicit change proposals both validate the proposed fields
against the published target and use the submitting request's language for
legacy companion notes. An existing variety accepts a `seed_type`-only edit.
General entries reject a nonblank seed type, and both routes reject identity
fields in the proposal. The library edit form sends only changed values. When
the API returns a proposal, the form confirms that it awaits approval and
continues to show the published crop. The live entry changes only after approval.

Restoring an earlier version of a published crop is live only for a
moderator on a session that does not need the queue; every other restore is
queued. The `revert/` action returns the updated crop for an immediate
restore, or `202` with an edit proposal for a restore awaiting moderation.
The proposal is bound to the reviewed current version. Approval checks its
version and identity again and records a new restore revision with the source
version. The `revert/` action remains session-only. Reinstating a removed
entry remains a moderator action.

**Exception: variety trade names are never queued.** Adding, changing,
removing or reverting a trade name
(`/api/public-crops/{id}/trade-names/`) applies live for every signed-in
session user, `new` accounts included, and never consults
`requires_moderation_queue()`. That is a deliberate product decision
([rfc-variety-trade-names.md](./rfc-variety-trade-names.md), D4). The
safeguards act afterwards instead: an append-only history with revert, a
report action that notifies moderators, and the per-user
`public_crop_trade_name_write` / `public_crop_report` throttles (on top of
the per-user write budget). `ProjectApiToken` cannot reach these
actions at all.

**Owning the entry is not a blanket bypass.** `publish_crop_to_public_library`
resolves `find_owned_public_crop_for_update` before it publishes, and that
branch used to return `'updated'` without ever consulting `require_moderation`
— so a contributor who had already published an entry could overwrite the live
row on the next publish, token included. The contribution gate runs before any
mutation in that branch. While `CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED` is off,
a moderated caller's renewed publish is queued as a `KIND_EDIT` proposal. Once
risk-based contributions are active (#2578), the contributor may change or
remove values they already set in their tier's live groups **only while nobody
else relies on the entry** ([Risk-based contributions](#risk-based-contributions));
protected groups, identity changes, non-live groups, tokens, declared agents
and restricted accounts stay reviewed regardless of ownership.

The field-by-field sync of a linked crop (`public-sync`, see
crop-library-architecture.md §0 and §7) follows the same rule: for a moderated
caller its "Meinen Wert" fields become one `KIND_EDIT` proposal instead of a new
version (the "Aus Bibliothek" fields still apply locally right away), and the
crop's `public_change_proposal_pending` flag replaces the push action with a
"Vorschlag in Prüfung" chip until a moderator decides.

For the same reason, a queued **variety** publish no longer runs
`ensure_general_public_crop`. That helper creates the species-level entry
*published*, from the contributing crop's own values, so running it on the
queued path put untrusted values live under the species name while the
variety they arrived with was still a draft. It is deferred to
`approve_new_publish_proposal`.

### The two proposal kinds

The branch revived the legacy `PublicCropChangeProposal` queue rather than
building a parallel structure, and widened it with a `kind` field:

- **`KIND_EDIT`** — an edit to an entry that already exists. The live entry is
  untouched; the submitted fields are stored in `proposed_data`.
- **`KIND_NEW_PUBLISH`** — a brand-new publish. This one needs a row to point
  at, so `publish_crop_to_public_library(require_moderation=True)` creates the
  `PublicCrop` with `status=STATUS_DRAFT` and returns the operation
  `pending_moderation`. `PublicCropViewSet.queryset` filters to
  `STATUS_PUBLISHED`, so the draft is invisible on every listing until it is
  approved. No status event, revision, or project-crop link is created yet.

`STATUS_DRAFT` had been declared on `PublicCrop` for a long time without a
writer; this is its first real use.

### Approval and rejection

Both live on `PublicCropViewSet` as moderator-only actions
(`change-proposals/<id>/approve` and `.../reject`).

- **Approving a `KIND_NEW_PUBLISH`** calls `approve_new_publish_proposal()`,
  which does the tail of a normal publish that the draft skipped: status
  transition to published, original-language translation sync, an
  `ACTION_CREATED` revision, and the link back to the source project crop.
- **Rejecting a `KIND_NEW_PUBLISH`** calls `reject_new_publish_proposal()`,
  which moves the draft to `STATUS_REMOVED` with
  `REMOVAL_REASON_PROPOSAL_REJECTED` rather than deleting it. A hard delete
  would cascade to the `PublicCropChangeProposal` row and destroy the audit
  record of the decision.

### Conflict-safe approval (#2414)

A queued edit may wait while the entry changes, so approving it must never
silently overwrite newer values. `farm/services/public_crop_proposals.py` is
the one service for reviewing and approving a proposal; the single approval
and the bulk approval (#2394, see "Bulk approval") both use it.

- **Base at submission.** Every edit proposal records `base_version` and
  `base_state`: for each proposed field group the stored value, the effective
  value (a variety entry inherits unset values from its published species
  entry), the entry it was inherited from, and the entry's species and status.
  The base is the version the contributor saw: the `base_version` sent with a
  moderated edit (an older one is read from its revision; an unknown one is
  refused with `stale_public_crop_version`), the version a moderated
  publish's linked crop last synced with, otherwise the current entry.
- **Field groups.** Values that only make sense together are judged as one
  group: range ends, quantity and unit or basis (`seed_rate`,
  `seeding_requirement`, `expected_yield` with `harvest_method`), and the
  cultivation methods with the values that depend on them. Every other field
  is its own group.
- **Three-way diff per group.** `unchanged` (the proposal equals the base)
  and `already_applied` (the entry already holds it) are no-ops; `apply`
  when the stored and effective values, the inheritance source, the species
  and the status still match the base; otherwise `conflict`. One conflicting
  group refuses the whole approval with `409 proposal_base_conflict` and the
  group-level `review`; unrelated changes to other groups do not. A moderator
  who saw the values may still take the proposed one, group by group (see
  "Resolving a conflict").
- **Reviewed state.** An approval sends `expected_version` (the entry version,
  `public_crop_version` in the proposal listing) and
  `expected_proposal_updated_at`; a missing value is
  `400 review_state_required`, a changed entry or proposal
  `409 proposal_review_stale`. Everything is rechecked under row locks in the
  transaction that writes the entry, its revision, the decision and the
  proposal status.
- **Unknown base.** Proposals from before #2414 have `base_status: unknown`.
  They are never `bulk_eligible`; a moderator approves one only with
  `review_against_current: true` (`409 proposal_base_unknown` otherwise),
  which the review dialog sends after showing that the proposal predates the
  conflict check. No base is invented for them.
- **Unchanged checks.** A new publication keeps its exact identity check and
  its wait for a co-published species entry; a restore stays bound to the
  exact version it was requested on.

`GET .../change-proposals/<id>/review/` (moderators only) returns the review
as data: the status (`approvable`, `conflict`, `unknown_base`, `invalid`,
`identity_conflict`, `dependency_pending`, `not_pending`), `bulk_eligible`
with its `bulk_blocker` (see "Bulk approval"), and base, current and proposed
values per group. The review dialog shows it
(see "Field-group review").

### Field-group review (#2415)

A moderator decides each open field group on its own, so a useful addition is
not lost because another value in the same proposal is wrong. The review data
says, per group, whether it is `decidable` (no-op groups are not), whether it
is `rejectable`, and per proposed field how the value changes what the entry
shows (`changes`): `added`, `changed`, `removed`, `inherits` (a variety clears
its own value and falls back to its species entry), `overrides_inherited` or
`same_as_inherited`. It also names the species entry a variety inherits from
(`inherits_from`) and, for a new entry, the published entry that already has
its identity (`identity_conflict`, from the existing identity check).

- **New entries.** A new publication's review lists every value of the draft
  as a group with status `new`, compared with what the entry would show
  without it, and the values it would inherit (`inherited`).
- **Decisions.** The approval may carry `group_decisions`: one
  `{group, decision: accept|reject, note}` per open group, exactly once
  (`409 group_decisions_mismatch` otherwise, also when the review changed in
  the meantime; `400 invalid_group_decisions` for a malformed list). A note
  follows the rules of the review note. Without `group_decisions` the
  proposal is approved as a whole, as before.
- **Rules.** A `conflict` group is accepted only with its `conflict_token`
  (see "Resolving a conflict"); an `unknown_base` group needs
  `review_against_current`; an edit needs at least one accepted group
  (`400 no_group_accepted`; reject the whole proposal instead). A new entry's
  identity (`variety`) and a version restore are never decided in parts
  (`400 group_not_rejectable`).
- **Validation.** The accepted groups of an edit are validated together as a
  change of the current entry. A new entry's rejected values are cleared
  (the variety then inherits them, or leaves them empty), and the rest is
  validated before the draft is published. An invalid result is
  `400 group_result_invalid` with the serializer `errors`, and nothing is
  written.
- **Outcome.** Only the accepted groups are written, as one new version and
  revision by the moderator. The proposal becomes `partially_approved` when
  any group was rejected, otherwise `approved`, and stores every decision in
  `group_decisions`. The contributor's notification lists the applied and the
  not-applied groups with their notes (see "Feedback to the contributor").
- **Undoing a rejection (#2380)** must only reopen rejected groups or a
  rejected whole proposal; accepted groups are already part of the entry's
  history and stay applied.

Both actions widen `get_queryset()` to all statuses, because a pending
`KIND_NEW_PUBLISH` proposal points at a draft the class-level published-only
queryset would hide. Moderator privileges are already checked before that
queryset is reached.

Notifications reuse the existing `Notification`/`create_notification`
plumbing: `TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED` to every moderator on
submission, `TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED` back to the proposer
on the decision.

#### Resolving a conflict (#2936)

The current value of a conflicting group stays unless the moderator explicitly
takes the proposed one, as merge tools that show a conflict do.

- **Which conflicts.** A conflicting group of an edit has a `conflict_token`
  in the review. A version restore, and every group of an entry whose crop
  species or status changed since submission, have none and can only be
  rejected. Bulk approval and AI suggestions never accept a conflicting group.
- **The statement.** `{group, decision: "accept", conflict_token}` says the
  conflict was reviewed. Without a token, for a group without one, or for an
  approval of the whole proposal the answer is `409 proposal_base_conflict`.
  The token is a digest of the group's current stored and effective values and
  their inheritance source; if they differ under the row locks, the answer is
  `409 proposal_review_stale`. This catches a change of the species entry a
  variety inherits from, which leaves the variety's version unchanged.
  `expected_version`, `expected_proposal_updated_at` and the revision are
  checked as before.
- **Record.** The stored decision of such a group carries
  `replaced_newer_value: true`. Validation, protection and provenance are
  those of any accepted group.

#### Feedback to the contributor

Approval and rejection both go through `farm/services/public_crop_proposals.py`,
which records the decision once under a row lock and then notifies the
contributor (#2422). The moderator's optional note (`review_note`) is the
feedback: plain text, at most 2000 characters (`REVIEW_NOTE_MAX_LENGTH`;
`400 invalid_review_note` for anything but text, `400 review_note_too_long`
beyond the bound), stored and delivered verbatim apart from outer whitespace.
The review dialog shows the contributor's explicit UI language setting (or
`unknown` when it is `auto`, missing or the account was deleted; never guessed
from the entry, project region or browser) and the name the note will appear
under (the moderator's public display name, or `Moderation` / `Moderators` when
none is set; the message thread shows the same sender line). The moderator
writes in the contributor's language if they speak it, otherwise in English —
and English is recommended when the language is unknown. The note is optional,
stored and delivered verbatim, and never translated. The notification carries it with the crop name in the
contributor's chosen language (and the variety), the decision, the contribution's kind and its number, so a
contributor can read the reason even for a rejected draft that can no longer
be opened. A retried decision fails with `400 proposal_not_pending` and sends
nothing twice.

The note is private to the contributor and the moderators. Notifications are
listed only for their recipient, and the per-entry
`GET /public-crops/<id>/change-proposals/` returns every proposal to a
moderator but only a signed-in user's own proposals to anyone else. No public
library history or discussion endpoint exposes proposals.

Field-group decisions (#2415) use it: their notification adds the applied
and not-applied groups with their notes. Undoing a rejection (#2380) and bulk
decisions (#2394) must reuse this service and its notification instead of
adding another path. Undoing a rejection has to send its own decision notification,
so the earlier rejection feedback is not left as the last word.

#### Messages on a contribution (#2753)

Moderators and the contributor can exchange short messages about one
contribution (`PublicCropChangeProposalMessage`, rules in
`farm/services/contribution_messages.py`). It is not a chat: a moderator asks
before deciding (*Rückfrage stellen*) or writes after it, and the contributor
replies (*Antworten*).

- **Text.** Plain text, at most 2000 characters, stored verbatim apart from
  outer whitespace and never translated: `400 message_required`,
  `message_too_long` or `invalid_message` with `field: "body"`. No markup,
  links or attachments are rendered, and a message is never edited or
  deleted.
- **Who.** Only the contributor and the public-library moderators, in a
  signed-in browser session. Moderator status is checked on every request.
  Every API token (project, MCP OAuth, crop-library token) gets
  `403 session_required`; token and MCP responses are unchanged, and
  project admins, other users and the public crop history or discussion
  never see the messages. Names follow the reviewer/contributor rules (the
  public display name, never an email). The guest demo and accounts whose
  contributions are disabled cannot send.
- **Endpoints.** The contributor uses
  `GET/POST /public-crops/my-contributions/<id>/messages/`; moderators use
  `GET/POST /public-crops/contribution-messages/<id>/` and
  `POST …/<id>/mark-done/`. Each returns the whole thread: the messages in
  time order plus the decision at its place in time, the thread state
  and what the caller may do next. The moderator `GET` also returns the
  contribution, so a reply notification opens it directly
  (`/app/public-library-moderation?contributionId=<id>`).
- **Decision in the conversation (#3233).** A partial approval always has a
  decision entry, with or without a general note: the status, the accepted and
  not accepted fields with their notes, then the general note. The entry
  carries the same `groups` as the decision notification
  (`contributions.decision_group_outcomes`), and the browser words them with
  the same function. A complete approval or rejection has an entry only with a
  note. The project admins' read-only view shows the same summary under
  *Rückmeldung der Moderation*, built from the detail's `group_decisions`,
  which it already returned to them.
- **When.** Moderators may write while a contribution is not withdrawn or
  merged. The contributor may reply once a moderator wrote or the
  contribution is decided (approved, partially approved, rejected,
  reverted, also without a note; `409 contribution_reply_not_available`
  before that). After five contributor messages in a row the moderators
  answer next (`409 contribution_reply_limit_reached`); the field says so.
  Withdrawn and merged contributions show their thread read-only
  (`409 contribution_messages_closed`). A message changes neither the
  status, the values, the revision nor `updated_at` of the contribution, so
  a question keeps its queue place and a reviewed state stays current; a new
  revision keeps the thread. Sending locks the contribution row like a
  decision, withdrawal or merge, so a message and such an action are
  serialized: a reply racing a withdrawal is refused, a question racing a
  decision is stored after it and announced as a message.
- **Queue state.** A pending contribution whose latest message is the
  moderators' shows *Rückfrage offen*; one with a reply no moderator has
  handled shows *Antwort erhalten*. Neither blocks a single decision. A reply
  is handled when a moderator answers, marks it as done
  (*Als erledigt markieren*) or reopens the rejected contribution; it is
  then handled for every moderator. A decision alone does not handle it.
- **Internal notes (#3166).** Moderators can also leave internal notes on a
  contribution (`PublicCropChangeProposalInternalNote`, separate table from
  `PublicCropChangeProposalMessage`, rules in
  `farm/services/contribution_notes.py`). Only active moderators in a signed-in
  browser session can read, create or delete their own note; contributors,
  project admins, API tokens and MCP connections see neither notes nor note
  counts. Same plain-text rules (max 2000 characters, never translated, never
  edited); read-only when withdrawn, merged or closed. Notes never touch status,
  values, revision or queue position, do not block single decisions, and
  exclude the contribution from bulk-approval preselection (*There are internal
  notes.*). Queue rows show a lock marker with the count (loaded via a single
  correlated subquery). Author labels show the moderator's team name (or public
  display name, else `Moderator #<id>`), *Former moderator* after the role
  ends, or *Deleted account* after account deletion.
- **Notifications.** The contributor gets an in-app notification per
  moderator message, with its text, linked to the contribution:
  `public_crop_contribution_question` before the decision,
  `public_crop_contribution_message` after it. Moderators get
  `public_crop_contribution_reply` without the reply text, at most one unread
  per contribution and moderator; handling the reply marks it read for all.
  No email is sent.
- **Privacy.** Messages are deleted with their contribution. Account
  deletion erases the messages the account wrote as contributor; messages it
  wrote as moderator stay without the account reference. The data export
  lists the account's own messages. The privacy policy describes this in the
  crop-library section (`legal.privacy.sections.publicLibrary.bullets.moderationMessages`,
  version 2026-12-18 together with #2748; information only, no renewed
  consent).

### Where a moderator actually reviews them

`/app/public-library-moderation` opens on its contributions tab with the queue
(`crop-library/components/ChangeProposalQueue.tsx`), because that is where the
submission notification links (tabs:
[Moderation page behaviour](crop-library-architecture.md#moderation-page-behaviour-2935)). Each row names the entry, its kind and provenance, and
opens a review dialog. The dialog loads the field-group review and shows each
open group with its current, submitted and proposed values, a conflict
marker, an *Übernehmen / Nicht übernehmen* choice and an optional reason;
no-op groups and a new entry's inherited values are folded away. A resolvable
conflict offers *Aktuellen Wert behalten* (preselected) and *Vorschlag
übernehmen* instead. When any group is not taken over, *Annehmen* becomes
*Teilweise annehmen*. `group_decisions` are sent when a group is not taken
over or a conflict is; the approval confirms the version and revision of the
review the dialog showed. If it is refused because that state changed, the
dialog stays open and loads the review again.
Approve/reject post to the per-entry actions above, with optional feedback
that reaches the proposer through the reviewed notification (see "Feedback
to the contributor"). The library page's moderation badge counts this queue too.

When an open contribution proposes a value that a moderator previously declined
for the same library entry and the same contributor (#3360, #3432), the browser
review response adds `earlier_declined_values` (per field: `proposal_id`,
`reviewed_at`, `note`, `general_note`) via
`public_crop_sync_state.earlier_declined_for_review()`, using the same value
comparison and "newest decision wins" rule as the contributor's sync state in
one query regardless of the number of fields. The review dialog marks only
matching unchanged fields with the date, any note written specifically for that
field (`note`) and a link to
`/app/public-library-moderation?contributionId=<id>` (which also opens decided
and partially approved contributions with their per-field outcomes and
messages). Any earlier general note (`general_note`) appears once above the
field list via the shared `ModeratorGeneralNotesBox` (the same block used in
`PublicCropSyncPanel`), naming the affected fields whenever marked values come
from several contributions with different general notes or a note applies to
only part of the marked values. Undone approvals and reopened rejections no
longer count; API token and MCP responses stay unchanged (`minimal_review()`
omits `earlier_declined_values`).

The queue has three views: *Offen* (pending), *Abgelehnt* (#2603) and
*Neue Antworten* (#2753, `?status=new_replies`): contributions of any status
except withdrawn and merged whose contributor reply no moderator has handled,
oldest reply first. Decided ones there open read-only with the thread; a
rejected one can be reopened. The badge adds the response's `decided_count`
to the pending count, so a pending contribution with a reply counts once.
The thread state per row (`message_state`, `reply_waiting_since`) is
annotated on the list query and returned only to a moderator's session.

The list behind it is `GET /public-crops/pending-change-proposals/`, a
moderator-only action added for this screen: the per-entry
`change-proposals` endpoint needs an entry id, which a queue asking "what is
waiting?" does not have. It is queried off `PublicCropChangeProposal`
directly rather than through `get_queryset()`, since a pending
`new_publish` proposal points at a `draft` entry the published-only queryset
hides — without that, exactly the proposals that most need review would be
the ones missing from the queue.

The dialog renders `proposed_data` through `formatHistoryChangeValue`, the
same formatter the crop history uses. That is not only about consistency:
the proposable fields store SI units, so a raw render shows `row_spacing_m:
0.5` under a label reading "Reihenabstand (cm)" — 50 cm presented as 0.5 cm,
to the one person whose job is to judge whether the value is right. Keys
prefixed `_` are approval plumbing (`_source_crop_id`,
`_publish_as_general`) and are filtered out of the diff.

### Bulk approval (#2394)

The contributions queue lets a moderator approve several proposals at once.
It adds no approval logic of its own: every item goes through
`approve_change_proposal()` with the entry version and proposal revision the
moderator saw, so all history, validation, attribution, decisions and
notifications are those of a single approval
(`farm/services/public_crop_proposal_bulk.py`).

- **Selection.** The queue filters the loaded rows by contributor, kind,
  crop and submission date; the header checkbox selects every shown row.
  Only shown rows count as selected, so nothing hidden by a filter is
  approved.
- **Preview.** `GET /public-crops/pending-change-proposals/bulk-review/?ids=…`
  (moderators only, read-only) returns, per selected proposal, its
  field-group review with merge candidates, `eligible`, the `blocker` and,
  for a variety waiting for its general entry, `depends_on`. The dialog shows
  the compact review of every eligible proposal (base, proposed and current
  values, protection and sources, every value of a new entry, the exact
  revision) and the reason for every other one.
- **Eligibility.** `ProposalReview.bulk_blocker` is the single rule; `None`
  means eligible. A proposal stays in single review when it is not pending,
  has a conflicting group (`conflict`), gives an invalid entry (`invalid`),
  has no recorded base (`unknown_base`), duplicates a published identity
  (`identity_conflict`), changes a protected group (`protected`, #2418), has
  another pending edit of the same entry that shares a field group (#2936),
  another pending proposal for the same new identity, a similar name within
  its species or the crop type's own name (`possible_duplicate`, #2416,
  #2421) or waits for an unpublished general entry
  (`dependency_pending`). An open question (`question_open`) or an unhandled
  reply (`reply_unread`, #2753) keeps it in single review too; that check
  lives in `contribution_messages.thread_bulk_blocker`, outside
  `ProposalReview`, so the moderation-read token's review stays unchanged.
  A waiting variety is eligible when its general
  entry's proposal is selected and eligible too. Nothing is ever approved in
  part: a bulk approval sends no `group_decisions`, so proposals needing a
  group decision stay in single review. Edits of one entry that share no
  field group (`proposal_field_groups`, so both ends of a range are one
  group) do not block each other; the single review still lists all of them
  as merge candidates, marked `blocks_bulk_approval: false`.
- **Approval.** `POST /public-crops/pending-change-proposals/bulk-approve/`
  takes `items` of `{proposal, expected_version,
  expected_proposal_updated_at, expected_proposal_revision}`, all required,
  at most `BULK_APPROVAL_LIMIT` (50, `400 bulk_approval_limit_exceeded`), each
  proposal once. General entries are approved before the varieties waiting
  for them. Each item is its own transaction (a savepoint of the request):
  under the row locks, `require_bulk_eligible` reviews the proposal again
  against everything written so far, earlier items of the same batch
  included, and refuses it unless it is still eligible. When an earlier item
  of the batch changed the same entry, the next one is checked against the
  version that item wrote instead of the previewed one, so a change by anyone
  else is still refused. The app keeps the items of one entry in one request. A refused item is
  `skipped` with its blocker or `stale` (the entry or proposal changed after
  the preview); an unexpected error is `failed` and logged. Neither undoes
  another item. A retried or concurrent batch finds decided proposals
  `not_pending` and notifies nobody twice.
- **Single review from the summary (#2936).** A blocked row has *Prüfen*,
  which opens the single review above the summary. Once it closes, the preview
  is loaded again: decided proposals leave the list, newly eligible ones are
  approved with the rest, and the summary closes when none is left. Focus goes
  to the same row, else the next one, else the title.
- **Access.** Session moderators only. The action is in no token surface, so
  every API token is refused, a moderation-read token (#2503) included; the
  #1650 direct-edit token stays a separate path. Bulk rejection is not
  offered.
- **Packages of prepared changes (#2931).** *Confirm all* on a package of a
  moderator token's prepared changes uses the same endpoint, batch by batch;
  the last batch sends `complete_package` so the token's next change starts a
  new package. Packaged changes are also bulk-blocked as `protected` when a
  group is reviewed or curated (not only protected), and a species
  correction that also changes the variety as `identity_change`. Details:
  [crop-library-architecture.md](./crop-library-architecture.md#prepared-changes-from-moderator-tokens-2931).

### Why `PublicCropViewSet` lists `ApiTokenAccessPermission` explicitly

`PublicCropViewSet` overrides `permission_classes`, which drops the project
default — so `ApiTokenAccessPermission` has to be named there by hand.
`ApiTokenSurfaceMiddleware` only gates at the class level ("does this view
declare *any* `api_token_actions`"), never per action. Without the explicit
listing, the moment `api_token_actions` became non-empty **every** action on
the view — `list`, `retrieve`, `destroy` — would have been reachable by a
token, not just the opted-in `update`/`partial_update`. This was a latent
gap in the permission wiring, not something the moderation work introduced;
it only became reachable once the view opted into the token surface.

Opting `update`/`partial_update` into the token surface does not give
ordinary tokens a live editor: `_library_editor_forbidden` admits only
library moderators (#2417), and `requires_moderation_queue()` queues every
ordinary token write. Other contributors use the authorized project path
(`publish-public`, the push part of `public-sync`). The only token that
writes the library live is a superuser's opted-in direct library edit token
(#1650); its extra reads and syncs are listed in
`api_token_library_admin_actions` and granted by `ApiTokenAccessPermission`
only while `edits_library_directly()` holds. Widening that exception needs an
owner decision. Reading the published library (`list`, `retrieve`) and importing
one entry into the token's own project (`import_preview`, `import_to_project`)
are open to every token and MCP connection since #2693; they change no library
content, show only published entries (also to a moderator's token, see
`is_ordinary_api_credential`) and use the owner's ordinary read and write
budgets.

## Risk-based contributions

### Activation

Everything in this section is behind `CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED`
(`backend/config/settings.py`). It is **off by default** in every
environment, production included. While it is off:

- every contribution is queued or published live exactly as before #2419
  (`ContributionPolicy.legacy` from `requires_moderation_queue`): no direct
  publication by standard accounts, no live/queued split, no live rows;
- moderators get one notification per pending proposal as before, never the
  grouped summary;
- the trust, emergency-switch, live-feed, revert and counts endpoints answer
  `404`, and the trust services refuse with `contributor_trust_inactive`, so
  no `AccountTrustTransition` or switch event is written;
- the user payload (`/auth/me/`) reports
  `crop_library_contributor_trust_enabled: false`, and the frontend hides the
  new moderation panels, the trust dialog, the "Direkt veröffentlicht" status
  and the routing hints, keeping the earlier wording.

The schema migrations ship either way. The owner decided (#2528) that the
boundary is production processing, not merge order: switch the setting on in
production only after the privacy text (#2528), the decided way of
[informing existing accounts](#informing-existing-accounts)
and the retention rule for the new records (#2531) are live. Production
activation was configured on 2026-12-16 (OpenFarmPlanner/ops#67, #2577) for
the next production deploy; on the same day the owner decided to proceed
without holding activation for the user-manual chapter, which follows in
#2720. Tests and the E2E backend (`frontend/playwright.webservers.ts`)
enable it explicitly where they cover the activated flow.

### The policy

Issue #2419 replaced "the whole contribution is live or queued" for
contributions from a project crop with a decision per coherent field group,
against the entry's actual effective value and provenance. The policy lives
in `farm/services/public_crop_contribution_policy.py`; the writes, the
recent-live feed, the conflict-aware revert, the counts and the summary
notification live in `farm/services/live_contributions.py`.

**Who contributes** (`resolve_contribution_policy(request)`, read on every
request):

| Tier | Who | Routing |
|---|---|---|
| `moderator` | Moderator session with `established` trust | Everything live (library editor) |
| `direct_token` | Superuser's token with `library_direct_edit` (#1650) | Everything live, unchanged |
| `trusted` | Session, `established`, no moderator role | Live: missing values, unprotected changes, cultivation-method additions, new unambiguous entries (varieties and general entries for official species), and removals of own values on own unused entries (`own_unused_entry`). Reviewed: protected or inherited-protected values, removals on used entries, proposed species (`species_pending`), identity changes, ambiguous identities |
| `ordinary` | Session, `new` | Live: missing values in the low-risk groups (`ORDINARY_LOW_RISK_GROUPS`), a value equal to the inherited one, new non-conflicting entries for official species (both general entries and varieties — including a variety published alongside its new general entry), and changes or removals of own values in low-risk groups on own unused entries (`own_unused_entry`). Reviewed: everything else |
| `review_required` | Restricted account | Everything reviewed |
| `contributions_disabled` | Restricted account | Refused (`403 library_contributions_disabled`) |
| `api_token` | Any other project token, including a token that prepares changes (#2931) | Everything reviewed |
| `declared_agent` | `X-Client-Declared-Type: agent` on a session | Everything reviewed (a declaration only ever makes routing stricter) |

**What is reviewed for an ordinary contributor:** a change to an existing
effective value on a used entry, a local value overriding an inherited one, a
removal on a used entry (only possible through renewed publication of an own
entry; a sync push of an empty value is refused), any protected or
inherited-protected group, cultivation-method additions or removals, free text,
plant health, neighbours, quantities outside the low-risk list, a
proposed/pending crop species (`species_pending`), a variety waiting for a
queued general entry (`new_general_entry`), a possible duplicate and an
ambiguous identity. Trade names keep their own live policy (D4 below). Citing a
source (#2579, simplified in #2629: one kind chip, optional title and link; a
kind alone or a link alone is a valid source) is optional and never changes
routing or curation status: a live
group carries its contributor source live as unreviewed `community` provenance
(`protected=False`), while a reviewed group carries it in
`proposal.proposed_provenance` and applies it on approval. Invalid values fail
validation with `400 invalid_contribution_values` for every account before
anything is published or queued.

**New general entries and own unused entries (#2578).** A brand-new general
entry for an official `CropSpecies` without an existing published general entry
publishes directly under the same field-group split as a new variety: identity
plus the tier's live groups go live, while non-live groups wait in one paired
pending proposal. A variety published together with its new general entry
(standalone or co-published) is then routed as a new variety under that general
entry instead of being reviewed as a whole; proposed `CropSpecies` stay
moderated (`species_pending`). On a contributor's own published entry, values
they already set count like missing values while nobody else relies on the
entry (`own_unused_entry`), evaluated on every request with no time window:

- no active crop in a project the contributor is not a member of links to it
  (`source_public_crop`),
- no other account (or erased author) has a revision or an approved /
  partially-approved proposal on the entry,
- no field group of the entry has `reviewed` or `curated` provenance,
- for a general entry: no published variety from another account (or erased
  author) inherits from it.

As soon as any of those conditions stops holding, normal routing applies again.
The own-unused rule never covers protected or inherited-protected groups,
identity changes, groups the tier cannot publish live (so publishing an empty
entry and then filling reviewed groups as owner stays reviewed), restricted
levels, API tokens, declared agents or the emergency switch.

**Mixed submissions.** The live groups are applied first, in the same
transaction, and recorded as a `PublicCropChangeProposal` with status `live`
(`live_version`, `routing`); the reviewed groups become one consolidated
pending proposal on the entry. Both rows point at each other through
`paired_contribution`, so My contributions shows the published half as
*Direkt veröffentlicht – nicht von der Moderation geprüft* and the queued half
as *In Prüfung*, and the moderator's review dialog names the published half.
Example: a fresh account publishes the new variety *Spinat (Matador)*: the
variety goes live and inherits the general entry's values; its own growth
duration fills a gap and goes live too, while its override of the protected
germination temperature waits as an edit proposal. No intermediate state is
invalid: the variety exists only once its identity is accepted, and an
override that is not yet accepted is simply inherited.

**Duplicates and name hints.** The identity checks stay exact (normalized
name and variety, trade names included) and block. Beyond them, #2421 adds
advisory name hints for a new variety within its species (see
[Crop library architecture](./crop-library-architecture.md#name-hints-for-new-varieties)):
a hint never blocks, but an existing pending identity, an exact duplicate, a
similar name (`possible_duplicate`), a variety named like its crop type
(`identity_ambiguous`), a proposed crop species (`species_pending`) or an
ambiguous identity sends the whole publication to review, whatever the
contributor explains.

**Budgets.** The #2376 write budgets apply to every route
(`is_library_write` now also counts `link-public-crop` with shared fields).
The pending cap of `PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER` is checked
before any live part of a mixed submission is written, so a full queue
returns `429` and publishes nothing.

**Emergency switch.** `accounts.trust.set_direct_publication_enabled()`
pauses direct publication for ordinary contributors (`CropLibraryPublicationSwitchEvent`,
with actor, reason and time; stale toggles get `409
publication_switch_changed`). While it is off, ordinary contributions are
reviewed completely; trusted contributors, moderators and the #1650 token are
unaffected. The moderation page shows the switch and its last change.

**Moderator surfaces** (`farm/crops/views/library_contribution_moderation.py`,
moderator browser sessions only; every token, including the read-only
moderation token of #2503, and MCP are refused, so trust can never be
granted or used through a token):

- `GET /public-crops/live-contributions/` — the recent-live feed, filtered by
  status (`live`, `reverted`, `all`), seen state, kind, date range,
  contributor's public name or `#<id>` account number (#3159), entry and open
  reports. `POST .../mark-seen/`
  records that a moderator looked at rows; *seen* is separate from
  *reviewed* and never approves anything. Live rows never enter the
  moderation queue.
- `GET .../<id>/revert-preview/` and `POST .../<id>/revert/` — the
  conflict-aware revert through the existing version history. Only groups
  that still show the contributed value are restored, together with the
  provenance the restored version had (none if it had none); a group a later
  edit changed is reported as a conflict and stays. A live new entry is
  removed (`removal_reason=contribution_reverted`) unless it has later
  versions, published varieties or a pending paired proposal. The revert
  confirms the previewed entry version (`409 live_contribution_revert_stale`).
  The contributor gets the reviewed notification with status `reverted`.
- `GET /public-crops/contribution-stats/` — queued, live, partial submissions,
  accepted, partially accepted, rejected, reverted and conflict counts.
- `GET/POST /public-crops/contribution-policy/` — the emergency switch.
- `GET /public-crops/contributor-trust/` and `GET/POST
  .../contributor-trust/<user_id>/` — accounts with a non-default level, and
  one account's level, counts and history.

Anonymous contributors appear in these moderator browser-session surfaces under
their stable account number (`Anonym #<id>` / `Anonymous #<id>`) and deleted
accounts as `Gelöschtes Konto` / `Deleted account` (#3159); moderator labels
stay unchanged, and tokens/MCP/project/public responses never receive the
account ID (#2750). The privacy policy (`2026-12-27`, no renewed consent) and
account settings inform contributors of this.

**Notifications without Cron/Celery.** Instead of one notification per
submission, each moderator keeps one unread
`crop_library_moderation_summary` with the current queued and unseen-live
counts; a new submission updates and bumps it in the request that caused it,
a decision or "seen" only updates the counts, and it is marked read once
nothing is left. Reports (trade names, entries) keep their own, separate
notifications.

**Role and policy regression matrix** (`farm/tests/test_live_crop_library_contributions.py`):
ordinary vs. protected spinach germination, missing vs. changed values, free
text, removals, trusted unprotected vs. protected, trust never re-enabling the
moderator-only editor (#2417), API token and declared agent, restricted
levels (private project writes still allowed), the emergency switch, invalid
values, the pending cap, grant/revoke audit and authorization, the feed,
"seen", the revert with conflicts and provenance, and the grouped summary.

## Retention of trust and moderation data

Issue #2531 sets how long the trust records of #2419 are kept while the
account exists. The owner approved the period on 2026-12-11: **superseded
classifications and reasons are deleted at the latest six calendar months
after they were superseded**, earlier when their purpose ends. Six months
leaves room for follow-up questions and the review of recent moderation
decisions while limiting the stored history; it is the chosen operational
maximum, not a statutory retention period. The current level and the reason
that justifies it are kept separately, as long as the account exists and the
classification is needed for moderating it. No other retention exception,
hashed ban list, reputation score or automatic promotion exists.

The privacy policy text for this rule is published by #2528 from the strings
fixed in #2531 ([see below](#privacy-policy-text-and-informing-existing-accounts)); this implementation matches them, including the 14-day
recovery window of the final deletion ([account-deletion.md](./account-deletion.md)).

### What is stored, why and for how long

| Data | Where | Purpose | Retention |
| --- | --- | --- | --- |
| Current level | `AccountTrustProfile.trust_level` | Routes the account's library contributions | While the account exists; deleted with it |
| Current decision: from/to level, reason, moderator, time | Newest `AccountTrustTransition` of the account (`superseded_at` empty) | Explains and lets moderators review the current level | Non-default levels (`established` or restricted): while current, until superseded or account deletion. Resets back to the default level (`new`): deleted six calendar months after the reset at the latest (#2638) |
| Superseded decisions and reasons | Older `AccountTrustTransition` rows (`superseded_at` set) | Follow-up questions and review of recent decisions | Deleted six calendar months after `superseded_at` at the latest |
| `established_at` | `AccountTrustProfile` | When the current trusted level was granted | Only while the account is trusted; cleared when a moderator sets another level. After a promotion that migration 0022 revoked: until six calendar months after `automatic_trust_revoked_at` |
| `automatic_trust_revoked_at` | `AccountTrustProfile` | Audit marker of the revoked automatic promotion (#2413) | Cleared six calendar months after the revocation |
| `write_limit_lifted_at` | `AccountTrustProfile` | None since #2376 | Cleared by the next cleanup run |
| Emergency switch: state, reason, moderator, time | `CropLibraryPublicationSwitchEvent` | The newest row is the current switch state and its reason | Current row kept; superseded rows deleted six calendar months after `superseded_at` at the latest |
| Moderator role record: action, affected account, acting account, time | `PublicLibraryModeratorRoleEvent` | Lets library admins see who invited, accepted, removed or gave up (#2923) | The newest row per account is kept while the account exists; superseded rows deleted six calendar months after `superseded_at` at the latest |
| Moderation markers on contributions (seen/reverted by and at) | `PublicCropChangeProposal` | Part of the contribution record | Follow the contribution ([account-deletion.md](./account-deletion.md) clears the account references) |
| Moderator summary notification | `Notification` | Counts for the moderator | Follows notification retention |

Moderators read the current and superseded decisions in the trust dialog
(`GET /public-crops/contributor-trust/<user_id>/`, at most the newest
entries) and the switch history on the moderation page. The records are not
part of project history, undo or the self-service data export, and nothing
restores them. Database backups follow the deletion contract in
[account-deletion.md](./account-deletion.md#rollout-rollback-and-backups):
after a restore, the next cleanup run deletes again what is due.

Moderators record factual, contribution-related reasons and leave out details
about the contributor's private life or sensitive data; the reason field says
so. When a level is reviewed or challenged and its reason contains details it
no longer needs, the moderator replaces the reason; the old one is then
superseded and expires like any other.

### Supersession and the deadline

- `superseded_at` is set in the same transaction that records the newer
  decision (with the subject's account row locked) or the newer switch change
  (with the newest switch row locked). The clock starts then; signing in,
  viewing the account or contributing never moves it.
- The deadline is `superseded_at` plus six calendar months in UTC, same day
  and time of day; a day the target month lacks becomes its last day
  (31 August → 28 or 29 February). `accounts.trust_retention.retention_deadline()`
  is the one implementation.
- The cleanup deletes a record once its deadline is less than two days away
  (`TRUST_HISTORY_CLEANUP_LEAD`), so a daily run keeps the maximum even when
  one run fails. Earlier deletion is allowed by the rule; later is not.
- Expiry never touches the profile's level or the current non-default
  decision of an account, nor the newest switch row. The only current
  decision it deletes is a reset to the default level `new`, six calendar
  months after the reset (#2638), so it cannot lift
  `review_required` or `contributions_disabled`, promote an account, resume
  direct publication or change project permissions. Expiring a profile
  timestamp never changes the level or `updated_at`.

### The cleanup

`accounts.trust_retention.expire_trust_history()` runs at the end of the daily
`purge_deleted_accounts` command, after the due account deletions:

1. **Mark.** A record that is not the newest of its chain (per account, or the
   switch) but has no `superseded_at` gets its successor's `created_at`. This
   is the one-time path for rows written before migration `accounts/0024`
   and repairs a concurrent first switch change; afterwards it finds nothing.
2. **Delete** superseded decisions and switch changes that are due, in
   batches of 500 rows per transaction, oldest first. Every candidate is
   checked: month-end clamping can make a later supersession due earlier
   (31 August 08:00 before 29 August 20:00), so a row that is not yet due
   never hides due rows behind it. The delete re-checks
   `superseded_at`, so a decision that becomes current during the run is
   never removed.
3. **Delete** decisions without an account (left by deletions before the
   subject reference cascaded).
4. **Clear** the profile timestamps above.

Every step is idempotent: a second run finds nothing, and a failed run is
completed by the next one. The command prints one `Trust history:` line with
the counts; `--dry-run` prints what it would do and changes nothing: it
runs the same steps in one transaction and rolls it back, so its counts match
a real run, including older rows that step 1 marks and step 2 then deletes.
It holds the run's row locks until it ends. A failure is logged and makes the command exit non-zero after the
account deletions were attempted, and the next run retries.

**Schedule (Ops).** The schedule lives in the Ops repository, not here. The
six-month maximum holds only if `purge_deleted_accounts` runs **at least once
a day** in production and staging and a non-zero exit **alerts the operator**
the same way as the other nightly jobs; two consecutive failed runs use up the
two-day lead. Production activation of contributor trust (#2528) presupposes
this schedule.

## Privacy policy text and informing existing accounts

Issue #2528 corrects the privacy policy. The owner decided on 2026-12-11 to
**inform, not to ask for renewed consent**.

### What the policy says now

All in `legal.privacy.sections` of the seven `home.json` bundles, rendered by
`PrivacyPolicyPage`:

| Key | Content |
| --- | --- |
| `publicLibrary.bullets.moderation` | Replaces the false "no review" promise (`noReview`): contributions may be published at once in whole or in part or reviewed first, may be reviewed afterwards, undone or removed, and further contributions of an account may need prior review or be blocked (library only) |
| `publicLibrary.trustHeading` / `trust` | The internal trust level and the moderation history (previous and new level, time, reason, moderator), Art. 6(1)(f) GDPR, internal access only |
| `publicLibrary.objectionHeading` / `objection` | Right to object under Art. 21 GDPR for this processing, via the existing contact address |
| `storageDuration.storageHeading` / `storage` | The retention rule of [the section above](#retention-of-trust-and-moderation-data): six months at the latest after supersession, the 14-day recovery window of the final deletion |

The texts are the strings fixed in #2528 and #2531, used verbatim; a change
of wording is a change of the privacy policy and needs the owner. They
describe only the manual process: no automatic promotion, no score.

### Version stamp and consent

`legal.privacy.version` (all seven languages) and
`CURRENT_VERSIONS[DOCUMENT_PRIVACY]` in `accounts/consent.py` carry the same
date. Privacy stays out of `REQUIRED_DOCUMENTS`: bumping its stamp asks for no
acceptance, and Terms are not asked again. For the terms, a new stamp always
comes with the same new consent version and a release note the consent page
shows ([rules](./user-release-notes.md#changes-that-need-renewed-consent)).

### Informing existing accounts

*Superseded for later changes (2026-12-20, #2868):* every change to the text of
the privacy policy or the terms now reaches every existing account in the
What's New overview through a `legal = true` release note (see
[Legal notices](./user-release-notes.md#legal-notices)); CI enforces it. This
section records the earlier decision for the #2528 change.

On 2026-12-16 the owner decided that **existing accounts are not informed
separately** — neither by email nor by an in-app notice (#2577, #2720).
#2528 had added an in-app dialog, but it interrupted every account including
those that never use the crop library, so the owner removed it again (#2669,
2026-12-15) before it was released, leaving no setting, API field or stored
state. The updated privacy policy and its version stamp remain in place and
no renewed consent is requested; nothing in the app or in this document
claims that a separate notice was delivered.

Production activation of `CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED` was
configured on 2026-12-16 in OpenFarmPlanner/ops#67 to take effect with the
next production deploy (#2577). On the same day the owner decided that
activation proceeds without holding for the user-manual chapter, which
follows in #2720.

### Rollout (activation boundary)

The processing boundary is production activation of
`CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED`, not merge order. Before switching it
on in production:

1. the privacy text and its version stamp are deployed;
2. the owner has decided how existing accounts are informed (see above) and
   has carried it out for the lead time the owner chose;
3. the daily `purge_deleted_accounts` schedule exists in Ops (see
   [the cleanup](#the-cleanup));
4. the owner has confirmed the assessment below.

Informing accounts later does not retroactively authorise earlier processing.

### Legitimate-interest assessment (draft, owner review required)

Not complete until the owner has confirmed it; the privacy text does not
replace it.

- **Purposes:** quality of the public library, protection against abusive
  contributions, review of moderation decisions.
- **Data and access:** current level, and per decision from/to level, time,
  a factual reason and the moderator; internal, moderators only; never public,
  not part of the self-service export.
- **Less intrusive alternatives:** none equally effective was found for
  restricting an abusive account; no score, no automatic promotion and no
  ban list of hashed identifiers are used.
- **Impact and expectations:** a restriction changes only how contributions
  to the public library are routed; private projects are unaffected. The old
  "no review" promise was already inaccurate; the corrected text addresses that.
- **Storage limitation:** [six calendar months](#retention-of-trust-and-moderation-data)
  after supersession; deletion with the account after the 14-day window.
- **Human review and rights:** every change is a moderator decision with a
  reason; access and correction requests and Art. 21 objections go to the
  contact address and are assessed by a person.

## Provenance flags

`describe_contribution_origin(request)` stamps two booleans onto each
proposal so a moderator can weigh the source. Each `PublicCropRevision`
written by the request carries the same pair (`ContributionOriginMixin`,
#1650), so live token writes stay visible and restorable in the version
history:

- **`origin_api`** — the request carried a `ProjectApiToken`. Trustworthy;
  derived from the authenticated credential.
- **`origin_declared_agent`** — the request sent
  `X-Client-Declared-Type: agent`. This is a **self-declaration and nothing
  more.** It is honored for its own incentive (be honest, get treated
  predictably) and shown to moderators as context. It must never be used for
  anything security-relevant — any client can send or omit it at will.

## Registration hardening

Layered deliberately, so no single check is load-bearing:

- **Honeypot.** `RegisterSerializer` declares a `website` field that is hidden
  in the real form. If it arrives filled, `RegisterView` returns the normal
  success response without creating anything, so a bot cannot tell it was
  caught and adapt.
- **Disposable domains.** `accounts.disposable_domains` holds a curated
  frozenset of ~100 throwaway providers, rejected in `validate_email`. Not
  exhaustive by design — it raises the cost of casual mass registration, it
  does not claim to catch everything.
- **Per-IP successful-registration cap.**
  `accounts.registration_abuse` counts registrations that actually created an
  account (the `auth_register` DRF scope counts *attempts*, successful or
  not). It is a plain cache counter, not a DRF throttle — which matters,
  because `config/settings_test.py` clears `DEFAULT_THROTTLE_CLASSES` and so
  would not neutralize it. It carries its own environment-aware default
  instead (effectively unlimited in `development`/`test`, 3/hour otherwise).
- **Per-email-domain throttle.** `EmailDomainRateThrottle` bounds an attacker
  who rotates IPs but reuses one throwaway-domain family.
- **Cloudflare Turnstile.** See [below](#cloudflare-turnstile).

### Cloudflare Turnstile

An invisible, behavior-based bot check on the registration form only (not
login, password reset, or any other form). It adds a layer on top of the
checks above; it does not replace the throttles.

- **Frontend.** `components/auth/TurnstileWidget.tsx` loads Cloudflare's
  script on demand (`auth/turnstile.ts`) and renders the widget in
  `interaction-only` mode just above the submit button, so nothing is visible
  unless Cloudflare asks for an interaction. The token goes out as
  `turnstile_token` with the other registration fields. Turnstile itself
  retries failed checks and refreshes expired tokens; the widget additionally
  retries a failed script load (3 attempts, 10 s apart), shows a warning while
  a check is failing, and `RegisterPage` resets the widget after every submit
  attempt because the backend consumes each token once. A widget error code
  that means the widget itself is misconfigured (see
  [registration failure alerts](#registration-failure-alerts)) is not retried
  silently: the widget shows an error that the operators were informed, reports
  the code to `POST /api/client-errors/turnstile/` once per page view, and
  `RegisterPage` disables the submit button with a tooltip explaining why.
- **Backend.** `RegisterView` calls `accounts.turnstile.verify_turnstile_token`
  after the honeypot and per-IP cap and *before* the serializer, so a bot
  cannot use the form to probe for existing email addresses without passing
  the check. It posts the secret, the token, and the client IP (`REMOTE_ADDR`,
  after `TrustedProxyRemoteAddrMiddleware`) to Cloudflare's `siteverify` API.
  - missing, oversized, or rejected token (`invalid-input-response`,
    `timeout-or-duplicate`, `missing-input-response`, or no/unknown code) →
    `400` with code `turnstile_failed`;
  - Cloudflare unreachable, timeout, non-JSON answer, or a server-side error
    code (`internal-error`, `invalid-input-secret`, `missing-input-secret`,
    `bad-request`) → `503` with code `turnstile_unavailable`. Both are mapped
    to German/English messages in the frontend; neither creates an account.
    `bad-request` means *our* siteverify request was malformed, so it counts
    as server-side, not as the visitor's failure.
  - Every rejection logs one `WARNING` on the `accounts.turnstile` logger
    (`Rejected registration: Turnstile verification failed (reason=…,
    error_codes=…)`), with no token, IP, or email in it, so the rejection
    rate can be counted from the logs. Unavailability logs at `ERROR`.
- **Enabled per deployment.** The backend enforces the check only when
  `TURNSTILE_SECRET_KEY` is set, and the frontend renders the widget only when
  it was built with `VITE_TURNSTILE_SITE_KEY`. Local development, the test
  suite (`settings_test.py` forces both keys empty), and E2E run without it.
  Staging and production each have their own Turnstile widget (one per
  hostname) and therefore their own key pair: the backend `.env` of each gets
  that widget's `TURNSTILE_SITE_KEY`/`TURNSTILE_SECRET_KEY`, and the frontend
  build for the same deployment gets the matching `VITE_TURNSTILE_SITE_KEY`.
  A secret without a site key (or the reverse) raises the Django system-check
  warning `accounts.W001`/`accounts.W002`. Outside `DJANGO_ENV=development`/
  `test`, a deployment with neither key reports the informational check
  `accounts.I001` (not a warning, so `check --deploy --fail-level WARNING`
  still passes), and one using a Cloudflare test key (`1x…`/`2x…`/`3x…`
  dummy site keys or secrets) raises the warning `accounts.W004`.
- **Cloudflare dashboard, per deployment.** The widget's *Hostname
  Management* list must contain every domain the registration form is served
  from — production **and** `staging.openfarmplanner.org`; a missing hostname
  makes the widget fail with error `110200` for every visitor. Each
  environment needs its own matching site key (frontend build) and secret
  (backend `.env`); a site key from one widget with the secret of another
  makes every token fail verification. Roll out on staging first: a
  backend that enforces the check while its frontend was built without the
  site key rejects every registration with `turnstile_failed`.
- **Privacy.** Covered by the "Bot-Schutz bei der Registrierung (Cloudflare
  Turnstile)" section of the privacy policy.

### Registration failure alerts

For browser validation/runtime incidents and transactional mail failures, see
[application incident email](application-incidents.md).

`accounts/registration_alerts.py` emails the operators when registration
fails for a reason that is **not the visitor's fault**, so a broken signup is
noticed within minutes instead of through complaints. The motivating incident
was a wrong Turnstile site key that silently blocked every registration.

| Failure type | Raised when |
|---|---|
| `server_error` | An unhandled exception or a 5xx response in `RegisterView`, `ActivateView` or `ResendActivationView` (via `RegistrationAlertMixin`), unless a more specific alert below already covered the request |
| `verification_email` | Sending the activation email fails on registration or on resend (SMTP error, timeout, misconfiguration) |
| `turnstile_client_config` | The browser reports a widget configuration error (below) |
| `turnstile_server_config` | `siteverify` answers `missing-input-secret`, `invalid-input-secret` or `bad-request` |
| `turnstile_unreachable` | `siteverify` times out, cannot be reached, answers non-JSON/non-2xx, or answers `internal-error` |
| `turnstile_missing_token` | More than 5 registration attempts **without any** Turnstile token within 15 minutes (a broken widget, not a single visitor) |

Never alerted, because they are the visitor's own failures: validation errors
(weak password, email already registered, invalid input), throttled requests,
and the user-side `siteverify` codes `invalid-input-response`,
`timeout-or-duplicate` and `missing-input-response`.

The Turnstile codes follow Cloudflare's docs ("Server-side validation → Error
codes reference" and "Client-side errors → Error codes"). The client-side
configuration codes are `110100`/`110110`/`400020` (invalid or unknown site
key), `110200` (domain not authorized), `400021` (site key/domain region
mismatch) and `400070` (site key disabled). Everything else the widget can
report (`110600`/`110620` timeouts, `200100` clock, `200500` iframe load,
`300*`/`600*` challenge failures) is transient or about the visitor and is
neither reported nor alerted. The list exists twice and must stay in sync:
`TURNSTILE_CLIENT_CONFIG_ERROR_CODES` in `accounts/turnstile.py` and
`TURNSTILE_CONFIG_ERROR_CODES` in `frontend/src/auth/turnstile.ts`.

**Client reports.** `POST /api/client-errors/turnstile/` takes
`{error_code, page_path, hostname, site_key}`. It is unauthenticated,
throttled per IP (`client_error_report`, `10/hour`) and globally
(`client_error_report_global`, `60/hour`), and answers `400` without an alert
for any code outside the allowlist. `page_path` is cut at `?`/`#` (a query
string could carry an activation token) and rejected if it contains
whitespace or control characters, so a newline cannot forge lines in the
alert email or log; `hostname` and `site_key` are character-restricted. A valid report answers `204` and goes through the same
pipeline as every other alert.

**Delivery.**

- Subject `[OpenFarmPlanner] Registrierung fehlgeschlagen: <failure type>`;
  the body lists timestamp (UTC), environment (`DEPLOYMENT_ENVIRONMENT`),
  failure type, exception class, message and traceback where available,
  request method and path. Turnstile alerts add the site key the backend
  expects (`TURNSTILE_SITE_KEY`) next to the one the browser reported and its
  hostname, so a mismatch is visible at a glance.
- Never included: passwords, request bodies, tokens, IP addresses. Email
  addresses are masked (`ma***@gmx.at`), also inside exception messages and
  tracebacks; IPv4/IPv6 addresses there are replaced with `[IP removed]`.
- Recipients come from `REGISTRATION_ALERT_EMAILS` (comma-separated). Empty —
  the default, and forced in `settings_test.py` — sends no email.
- At most one email per failure type per 15 minutes. Failures during the
  cooldown are counted, and the next email of that type carries the count.
  The cooldown and counters live in Django's default cache, which is
  per-process (`LocMemCache`), so each worker process throttles on its own.
- Sending runs on a background thread with a 10 s SMTP timeout, and any
  failure is caught and logged: an alert never breaks or slows down the
  visitor's request.
- Every reported failure is also logged at `ERROR` on the
  `accounts.registration_alerts` logger with the same masked fields, so there
  is a record even when outgoing mail is what is broken.

**Generic error emails (`ADMINS`).** `config.error_reports.OperatorEmailHandler`
emails each unhandled exception anywhere in the app to `ADMINS` (comma-separated
addresses, empty by default) when `DEBUG=False`. It replaces the report of
Django's `AdminEmailHandler` (#3398). The email contains only:

- time (UTC), environment (`DEPLOYMENT_ENVIRONMENT`) and app release;
- request method and path, without the query string; a path parameter named
  `token` (invitation links) is shown as `<token>`;
- the internal user ID, only if the request had already loaded the signed-in
  user (the report runs no query of its own);
- exception type and message and Python's plain traceback with chained
  exceptions, without local variables. A record without an exception shows its
  log message instead.

It contains no IP addresses, cookies, CSRF values, headers (the browser and
operating system are left out too), request data, uploaded files or settings,
and never an HTML part. The subject holds the level, exception type, method and
path, not the message. Exception messages are sent unchanged, so one raised by
the database or by application code can still quote a stored or entered value.

`settings.LOGGING` attaches two email-only filters.
`config.logging_filters.SkipRegistrationAlertedRequests` skips requests already
covered by a dedicated registration or transactional alert.
`SkipDisallowedHostEmails` skips records from Django's
`django.security.DisallowedHost` logger, which reports requests rejected by
hostname validation. These rejected requests still return HTTP 400 and remain
in the server error log. Unused hostnames such as `openfarm.uber.space` must
remain outside `ALLOWED_HOSTS`; suppressing emails does not authorize a host.
Other application errors, including `IntegrityError` and HTTP 500 failures,
and other security logger events still generate admin emails. Suppression is
based on the dedicated logger name, not words in an application's error message.

**Error log.** The `error_console` handler writes the same unhandled exceptions,
with their traceback, to stderr when `DEBUG=False`, which is Gunicorn's error log
under Supervisor. It does not depend on `ADMINS` or on outgoing mail.

**Checks and verification.** Outside `development`/`test`, an empty
`REGISTRATION_ALERT_EMAILS` reports the informational system check
`accounts.I002` (deliberately not a warning, so deploy checks with
`--fail-level WARNING` pass before the variable is set).
To verify delivery on a server, run:

```bash
pdm run python manage.py send_test_registration_alert --type turnstile_client_config
```

It sends one alert marked `(TEST)` synchronously through the configured email
backend, ignoring the cooldown, and fails loudly if delivery fails or no
recipient is configured. `--type` accepts every failure type above (default
`server_error`).

### Activation email resend

`POST /api/auth/resend-activation/` is what the post-registration confirmation
view and the login page's "account not activated" state call through the shared
`components/auth/ActivationEmailResendPanel.tsx`. On top of the IP-scoped
`auth_resend_activation` DRF throttle, `accounts.activation_resend` enforces two
per-address limits in the cache (keyed on a SHA-256 of the normalized address,
so no plaintext email lands in the cache):

- a cooldown of `ACTIVATION_RESEND_COOLDOWN_SECONDS` (60) after each accepted
  request → `429` with code `activation_resend_cooldown`;
- at most `ACTIVATION_RESEND_MAX_PER_HOUR` (5) accepted requests in a rolling
  hour → `429` with code `activation_resend_limit_reached`.

Both carry `retry_after` in the body and a `Retry-After` header. A `200`
carries `sender_email` and `cooldown_seconds`. The limits are checked and
recorded **before** the account lookup, so an unknown, an already active and a
pending address get byte-identical responses and share the same limits — the
endpoint cannot be used to enumerate accounts. Only a pending account actually
receives an email. The one remaining difference is the pre-existing `503
email_send_failed` answer when SMTP fails for a pending account.

`sender_email` is the bare address from `DEFAULT_FROM_EMAIL`; the register
response and the login `account_not_activated` error carry it too, so the
spam-folder hint names the real sender without a hardcoded address in the
frontend. Like the per-IP registration cap, these limits live in the default
cache, which is per-process with the default local-memory backend.

### The domain throttle is opt-in per view

`EmailDomainRateThrottle` is registered in `DEFAULT_THROTTLE_CLASSES`, so it
runs on **every** view. It therefore checks `view.throttle_email_domain`,
which only `RegisterView` sets.

That gate is load-bearing, and removing it is a production incident, not a
tuning change. Without it the throttle keys on "does the request body have an
`email`?", which is also true of login, password reset, and resend-activation
— so every user sharing an email domain (a company domain, `gmail.com`) would
share one 10/hour login bucket and lock each other out. This is not
hypothetical: it shipped that way briefly on this branch and took the E2E
suite down, whose fixture accounts all sit on one domain
(`test_per_email_domain_throttle_does_not_apply_to_login` is the regression
test).

The same applies to any future throttle added to `DEFAULT_THROTTLE_CLASSES`:
a global throttle class needs a per-view opt-in unless it genuinely belongs
on every endpoint.

### Client IPs behind reverse proxies

`TrustedProxyRemoteAddrMiddleware` resolves one canonical `REMOTE_ADDR` before
registration, Turnstile verification and API throttling. DRF explicitly sets
`NUM_PROXIES=0`, so IP-scoped throttles (`auth_login`, `auth_register`, guest
demos and client error reports) use that address instead of re-reading raw
`X-Forwarded-For`. User/account, token, email-domain and global buckets keep
their existing identities.

Trust is opt-in. `TRUSTED_PROXY_CIDRS` contains the exact immediate proxy peers.
Only a connection from one of these peers may supply `X-Forwarded-For` (XFF).
Starting at its rightmost entry, the middleware skips explicitly trusted
proxy hops and selects the first untrusted IP. Additional upstream proxies,
such as Cloudflare behind Uberspace, belong in `TRUSTED_PROXY_UPSTREAM_CIDRS`;
this list alone never authorizes an immediate connection to supply headers.
A provider must reliably append the real upstream caller, including when the
incoming request already contains XFF or repeated header lines.

For Cloudflare → Uberspace → Django, XFF is normally `<visitor>, <Cloudflare>`.
A direct-origin request can forge a prefix, but Uberspace appends the actual
caller: `<forged prefix>, <caller>`. The walk stops at `<caller>` and ignores
the prefix. `CF-Connecting-IP`, `Forwarded`, `X-Real-IP` and the deprecated
`TRUSTED_PROXY_IP_HEADER` setting never override the chain. This deliberately
replaces the old single-header behavior; existing direct-CDN deployments must
supply a valid XFF chain too.

IP literals are canonicalized, including IPv4-mapped IPv6. Scoped IPv6, quoted
addresses, ports and malformed entries are not reinterpreted. An invalid
entry encountered before identifying a client, a missing chain, an all-trusted
chain, or a suffix exceeding the 32-entry traversal limit retains the peer
as the bucket.
Malformed/unbounded prefixes left of an already identified caller are ignored.
With trust disabled, forwarding headers are ignored and DRF still uses the
peer. This can conservatively share buckets behind an unconfigured proxy;
it never grants header-based identity merely because a header is present.

These runtime settings belong in each remote backend `.env`, not in ops
Supervisor templates. Populate both lists from `backend/.env.example`, using
the immediate peer for that environment and rechecking the official
[Cloudflare IPv4](https://www.cloudflare.com/ips-v4/) and
[IPv6](https://www.cloudflare.com/ips-v6/) ranges. There is no request-time
fetch or automatic range update. A stale range conservatively stops the walk
at that proxy. The ops repository does not provision backend `.env` files.

The scheduled workflow `.github/workflows/cloudflare-ranges.yml` (Mondays, also
runnable by hand) compares the example list with Cloudflare's published ranges
(`scripts/ci/check_cloudflare_ranges.py`) and opens one issue when they differ,
with the new value and the update steps. It cannot see the servers' `.env`
files, so keep them in step with `backend/.env.example` whenever it changes.

## Settings reference

All are read from the environment in `backend/config/settings.py`.

| Setting | Default | Effect |
|---|---|---|
| `THROTTLE_USER_WRITE_BURST` | `120/minute` | Burst window of the per-user write budget (browser and tokens together) |
| `THROTTLE_USER_WRITE` | `2000/hour` | Sustained window of the per-user write budget |
| `THROTTLE_LIBRARY_WRITE` | `60/hour` | Public crop library contributions per user (every trust level) |
| `THROTTLE_LIBRARY_ADMIN_TOKEN_WRITE` | `600/hour` | Live library writes per superuser direct library edit token |
| `THROTTLE_AUTH_REGISTER` | `5/minute` | Registration attempts per IP |
| `THROTTLE_AUTH_REGISTER_DOMAIN` | `10/hour` | Registration attempts per email domain |
| `THROTTLE_AUTH_REGISTER_SUCCESS_PER_IP` | `3/hour` (`100000/hour` in dev/test) | Successful registrations per IP |
| `ACTIVATION_RESEND_COOLDOWN_SECONDS` | `60` | Wait between activation-email resends per address |
| `ACTIVATION_RESEND_MAX_PER_HOUR` | `5` | Activation-email resends per address in a rolling hour |
| `THROTTLE_API_TOKEN_READ` | `2000/hour` | Read ceiling per `ProjectApiToken` |
| `PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER` | `20` | Cap on one account's standing moderation-queue backlog |
| `THROTTLE_PUBLIC_CROP_TRADE_NAME_WRITE` | `30/hour` | Trade-name edits and reverts per user (every trust level) |
| `THROTTLE_PUBLIC_CROP_REPORT` | `20/hour` | Library reports per user |
| `TRUSTED_PROXY_CIDRS` | *(empty)* | Immediate peers authorized to append XFF; also trusted during the chain walk |
| `TRUSTED_PROXY_UPSTREAM_CIDRS` | *(empty)* | Additional proxy hops skipped only behind a trusted immediate peer |
| `TRUSTED_PROXY_IP_HEADER` | `HTTP_CF_CONNECTING_IP` | Deprecated compatibility setting; ignored for identity |
| `CACHE_REDIS_URL` | *(empty)* | Redis used for rate limits and registration counters, shared by all Gunicorn workers. Required as soon as more than one worker runs, otherwise every limit is multiplied by the worker count. If Redis is unreachable, limits lapse and the app keeps working (`config.cache.FailOpenRedisCache`). Empty uses Django's per-process cache (development, tests) |
| `CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED` | `False` | Activates [risk-based contributions and contributor trust](#activation) (#2419); production only after #2528 and #2531 |
| `TURNSTILE_SITE_KEY` | *(empty)* | This deployment's Turnstile widget key; must match the frontend's `VITE_TURNSTILE_SITE_KEY` |
| `TURNSTILE_SECRET_KEY` | *(empty)* | Turnstile secret; when set, registration requires a verified token |
| `TURNSTILE_VERIFY_TIMEOUT_SECONDS` | `5` | Timeout for the `siteverify` call before answering `turnstile_unavailable` |
| `REGISTRATION_ALERT_EMAILS` | *(empty)* | Comma-separated recipients of [registration failure alerts](#registration-failure-alerts); empty only logs |
| `ADMINS` | *(empty)* | Comma-separated recipients of Django's generic 500-error emails (`DEBUG=False` only) |
| `DEPLOYMENT_ENVIRONMENT` | `staging` if the `PUBLIC_FRONTEND_URL` host starts with `staging.`, else `DJANGO_ENV` | Environment label in alerts |
| `THROTTLE_CLIENT_ERROR_REPORT` | `10/hour` | Turnstile client error reports per IP |
| `THROTTLE_CLIENT_ERROR_REPORT_GLOBAL` | `60/hour` | Turnstile client error reports across all clients |
| `MAX_CROPS_PER_PROJECT` | `20000` | [Crop ceiling](#data-growth-guard-rails) per project |
| `MAX_PROJECTS_PER_USER` | `50` | [Project ceiling](#data-growth-guard-rails) per account (administered, active projects) |
| `GROWTH_ALERT_ROWS_PER_DAY` | `5000` | Rows one account may create in a UTC day before the daily growth check reports it |
| `GROWTH_ALERT_THROTTLED_PER_DAY` | `200` | `429` answers one account may get in a UTC day before the check reports it |
| `GROWTH_ALERT_CEILING_SHARE` | `0.5` | Share of a ceiling above which the check reports a project or account |

The E2E backend raises the write and registration rates in
`frontend/playwright.webservers.ts` alongside the auth rates already raised
there. Every fixture account is created moments before use, so the whole
suite runs at the `new` trust level against one shared email domain — the
production defaults would throttle it. See
[`testing-and-ci.md`](./testing-and-ci.md).

## Known gaps

Stated plainly so nobody re-derives them from the code:

- **Name hints are advisory.** Close spellings, composite names and
  type-name matches of a new variety (#2421) route it to review, but only
  within the same species and only up to the documented bounds; a different
  spelling beyond them can still publish directly as a new entry, and
  moderators catch it in the recent-live feed and revert it.
- **The live feed is a review aid, not a queue.** Unseen live contributions
  are counted in the summary notification, but nothing forces a moderator to
  look at them.
- **Write budgets are per user, not per project.** A member of several
  projects shares one budget across all of them, and a project's members
  each bring their own.

## Related documentation

- [`agent-api.md`](./agent-api.md) — the `ProjectApiToken` credential, its
  scopes, and the token surface these rules narrow.
- [`crop-library-architecture.md`](./crop-library-architecture.md) — the
  `Crop`/`PublicCrop` split and the change-proposal queue's history.
- [`notifications.md`](./notifications.md) — the `Notification` model the
  moderator/proposer messages reuse.

### Uberspace activation and verification

The 2026-11-04 investigation (#880) found both environments with empty proxy
trust and a successful-registration cap of 3/hour, merging visitors into the
Uberspace peer bucket. Trusting Uberspace's CF header alone was unsafe because
the origin remained directly reachable. The chain resolver above addresses
identity verification; it does not block direct origin access or explain the
HTTP 504s investigated in #879.

On 2026-11-05, temporary staging Gunicorn and Daphne backends confirmed that
Uberspace appends the real caller to XFF for direct requests, forged CF headers,
repeated XFF lines and malformed prefixes. Genuine Cloudflare requests supplied
the expected visitor/edge suffix. Replaying these observed headers through the
candidate middleware and DRF resolved the test caller for both server types.
Recent production Daphne logs and the gateway were read-only confirmed as
`100.64.217.1`; staging's
observed immediate peer was `100.65.136.1`. Reconfirm production's immediate
application peer before activation; a gateway alone is not proof of every
future incoming connection's source.

Operator rollout after review, in a maintenance/deploy window:

Pair the code and configuration change. With empty trust, the fixed DRF setup
conservatively shares the proxy's attempt bucket (for example, login 10/minute).
Avoid leaving the new code running with empty trust on a busy deployment.
Conversely, never restart the old single-header code with Uberspace trusted:
that would activate the original CF-header spoofing vulnerability.

1. On staging, edit `~/openfarmplanner/backend/.env` over `ssh uberspace.staging`.
   Set `TRUSTED_PROXY_CIDRS=100.65.136.1/32` and set
   `TRUSTED_PROXY_UPSTREAM_CIDRS` to the full reviewed Cloudflare list in
   `backend/.env.example`. Remove any old `TRUSTED_PROXY_IP_HEADER` entry.
2. Deploy the reviewed application version before restarting either process
   with these settings. Do not restart the old version after preparing the
   environment file. The normal application deploy restarts both processes;
   for an already copied new version, the explicit command is
   `supervisorctl restart openfarmplanner openfarmplanner-asgi`.
3. Confirm real Cloudflare and direct-origin requests, including spoofed and
   duplicate headers, yield the correct caller. Check that different visitors
   have separate buckets and one visitor cannot rotate buckets with prefixes.
4. On production, use `ssh uberspace.openfarm` and `~/backend/.env`, setting
   `TRUSTED_PROXY_CIDRS=100.64.217.1/32` only after reconfirming that peer.
   Use the same reviewed upstream list. Restart both applications yourself
   after the application code and settings are present.

Until those environment settings and restarts are applied, trust remains off
and the proxy bucket remains shared. No production environment or services
were changed by the agent. Keep #880 open until deployed behavior is verified.
