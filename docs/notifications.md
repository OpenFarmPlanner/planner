# In-App Notifications

A small, deliberately generic system: one model, one self-scoped API, one
topbar bell. It exists because moderation decisions happen asynchronously —
a user proposes a crop species, closes the app, and a moderator decides hours
later. Without a notification, the outcome is only discoverable by chance.

## Why the stored text is English

`Notification.message` holds an **English** sentence, and the app UI never
renders it. This is not an oversight:

- CLAUDE.md requires API responses to stay English, while the UI must be
  German through i18n resources. A German sentence baked into the row would
  violate both halves — an English UI would show German, and the API would
  ship German.
- The language a notification should read in is the language of whoever is
  looking at it *now*, not the language in effect when it was created.

So the row carries `notification_type` plus a `context` dict, and the frontend
builds the sentence from `notifications:messages.<type>` with `context` as the
interpolation values (`frontend/src/notifications/notificationDisplay.ts`).
`message` remains for the Django admin, logs, and any non-UI API consumer, and
doubles as the fallback if an unknown type ever reaches an older client — a
raw enum value must never surface at the user.

Adding a notification kind is therefore a `TYPE_CHOICES` entry plus two
translation keys, no serializer change. Django still generates a migration for
the `choices` metadata change, but it alters no column and is instant to
apply.

## Model

`backend/notifications/models.py`

| Field | Purpose |
|---|---|
| `recipient` | The user the notification belongs to. Cascade-deleted with the account. |
| `notification_type` | Extensible `choices` field; the key the UI translates. |
| `message` | English fallback (admin/API only). |
| `context` | JSON interpolation values, e.g. `{"name": "Kürbis"}`. |
| `target_type` / `target_id` | Loose reference to the affected object. Deliberately not a `GenericForeignKey`: the target may be gone by the time it is read, and a dangling row should degrade to "no link", not to a broken query. |
| `is_read` | Set only by an explicit action: clicking one notification, or "Alle als gelesen markieren". |
| `created_at` | Ordering key (newest first). |

Routes are resolved on the frontend, not stored: the backend has no business
knowing what `/app/crop-library?cropId=…` means.

## API

`/api/notifications/` — list plus mark-read, all strictly scoped to
`request.user`. There is **no create endpoint**; notifications are produced
server-side through `notifications.services.create_notification`.

- `GET /api/notifications/` — paginated, newest first, with `unread_count`
  folded into the same payload. The bell needs both numbers on every app load,
  and one request beats two. `?is_read=false` narrows the rows (what the
  dropdowns request); `unread_count` deliberately stays account-wide, so the
  badge never disagrees with the list it sits on.
- `POST /api/notifications/<id>/read/` — marks exactly one as read. Someone
  else's id 404s (it is filtered out of the queryset, not merely rejected).
- `POST /api/notifications/read-all/` — marks every unread notification of the
  caller as read in a single `UPDATE` and returns `{"marked_read": <n>}`. Its
  scope is exactly what `unread_count` counts (own rows, `is_read=false`, an
  `is_read` query parameter is ignored), so the badge is zero afterwards.
  Idempotent: a repeat finds nothing and returns `0`. The logic lives in
  `notifications.services.mark_all_notifications_read`; because a queryset
  `update()` fires no `post_save`, that service sends the WebSocket
  invalidation itself — once, and only when something changed.

## Producers

All but one producer live in `crops.services`:

- `notify_species_proposal_reviewed(species)`, called from
  `CropSpeciesViewSet.approve()`/`reject()`. Tells the *proposer* the outcome.
  Does nothing for species nobody proposed (seeded/admin rows) or for a status
  that is not a review outcome, so the call sites stay unconditional. Links to
  the proposer's own published variety under that species when one exists —
  that variety is what the decision actually affects — and falls back to the
  species itself otherwise (`target_type` `public_crop` / `crop_species`).
- `notify_moderators_of_species_proposal(species)`, called from
  `CropSpeciesViewSet.create()`. Tells every *public-library moderator*
  (`crops.permissions.public_library_moderator_users()`) that a new proposal
  is waiting.
- `notify_admins_of_moderator_request(moderator_request)`, called from
  `PublicLibraryModeratorRequestViewSet.create()`. Tells every *public-library
  admin* (`crops.permissions.public_library_admin_users()`) — not every
  moderator, since only admins can review these requests.
- `crops.moderator_services` raises the moderator role notifications (#2923):
  `moderator_request_approved` / `moderator_request_rejected` to the applicant
  (context `review_note` when the admin wrote one), `moderator_invitation` to
  the invited user, `moderator_invitation_accepted` / `_declined` to the
  inviting admin (all library admins if that account no longer administers;
  `target_id` is the answering user, so account deletion can remove them) and
  `moderator_role_removed` to a removed moderator, without naming the admin.
  Withdrawing an invitation and giving up the role notify nobody. No emails.
- `farm.services.contribution_notes.notify_moderators_of_internal_note()` raises
  `public_crop_contribution_internal_note` (#3166) to every other active
  public-library moderator when an internal note is saved on a contribution.
  At most one unread row per contribution and moderator (updating its timestamp
  on subsequent notes). Never contains the note text; carries `name`, `kind`
  and `proposal`, targets `public_crop_contribution`, opens
  `/app/public-library-moderation?contributionId=<id>`, and is marked read when
  that moderator opens the contribution. No emails.

Further producers are the exception, and live next to the code that raises
the situation rather than in `crops.services`:

- `farm.services.public_crops._notify_relink_request_cancelled()`, reached
  whenever a parked "Andere Kulturart zuordnen" correction
  (`PublicCropSpeciesRelinkRequest`, see
  [crop-library-architecture.md §9](./crop-library-architecture.md)) is
  cancelled instead of applied — the proposed target species was rejected, the
  entry is no longer published, or another entry claimed the same
  species+variety identity while the proposal was in review. Tells the
  *requesting moderator*, because the dialog told them the entry would be
  relinked automatically on approval and nothing else ever surfaces a resolved
  request. A correction the same moderator deliberately superseded with a newer
  one is not a broken promise and is not notified.

- `farm.services.crop_species_change_notifications.notify_projects_of_library_species_change()`
  (`crop_library_species_changed`, #2762), called when the crop library moves
  entries to another crop species: a single "Andere Kulturart zuordnen"
  correction (`change_kind` `relink`) and the commit or revert of a crop
  species change (`split`/`merge`/`swap`, `status` `committed`/`reverted`,
  see [crop-library-architecture.md §10](./crop-library-architecture.md)).
  Nothing in the project changes, except that a committed swap is applied
  first to the crop groups a project takes over automatically (unless the
  project confirms crop library changes first); the notification then says so
  with `status` `applied` (nothing of the change is left in the project's
  review) or `applied_partly` (crops of the change still wait in the review)
  and `applied_count`/`applied_crop_ids`. A linked crop the project had
  already moved itself is no review item, so it does not make an
  application partial. Reverting such a swap undoes the automatic
  application again where the project's undo allows it; that project then
  gets `status` `undone` (nothing left to review) or `undone_partly` (crops
  linked to the change's entries still wait in the review) with
  `undone_count`/`undone_crop_ids` instead of `reverted`. It
  opens the project's crop species review (`/app/crops?speciesReview=1`, with
  `cropId` when a single crop is affected), where the project decides per
  crop; an `applied` or `undone` notification has nothing left to review and
  opens the crop list (or the single crop) instead. Every
  active member of every project linked to a moved entry — by import
  (`source_public_crop`) or as the publishing project (the entry's
  `source_project_crop`) — gets **one** notification per project and event,
  not one per crop; crops of a deleted project are left out. `context`
  carries `project_id`, `project_name`, `crop_count`/`count`, `crop_ids`, the
  species `from_species_ids`/`to_species_ids` with their stored names
  `from_names`/`to_names` and, for a change, `change_id`. When the list is
  read, `notification_localization.py` replaces the names with the species
  names in the reader's language (the stored names stay when a species no
  longer exists); the frontend picks the committed, reverted, applied,
  partly applied, undone or partly undone wording from `status` and the plural from `count`. With exactly one linked
  crop the target is that crop (`target_type` `crop`), otherwise the link opens
  the project's crop list. A name-only repair notifies nobody.

- `crop_species_reassigned` (legacy): written before #2762 by
  `notify_project_of_crop_species_reassignment()`, when a correction silently
  moved the publishing project's crop group and changed inherited values.
  Nothing produces it any more; existing rows still render (with
  `context.changed_fields` formatted by `formatPublicCropFieldChanges()`).

- `farm.services.public_crops.notify_change_proposal_reviewed(proposal)`,
  called by the review service `farm.services.public_crop_proposals` after
  every approval or rejection of a crop-library contribution. Tells the
  *contributor* the decision. `context` carries `name` (the crop in the
  contributor's chosen UI language, with its variety), `status`
  (`approved`/`partially_approved`/`rejected`, which picks the localized
  sentence), `kind` (`edit`/`new_publish`) and `proposal` (the proposal id),
  so a contributor with several contributions can tell them apart, and
  `review_note` when the moderator wrote one (#2422). The note is plain text,
  rendered verbatim and never translated: in full on the history page,
  clamped to three lines in the dropdowns. A notification that carries the
  contribution's ID opens that contribution under "Meine Beiträge"
  (`getNotificationLink()`), whatever the decision; only a decision on a
  published entry also targets that entry (`target_type` `public_crop`). Older
  notifications without `proposal` or `review_note` render as before.
  A field-group decision (#2415) adds `groups`: one
  `{fields, decision, note?}` per decided group, rendered as the applied and
  the not-applied field labels, each group with a note on its own line.
  Undoing a rejection (#2380) and bulk decisions (#2394) reuse this producer
  rather than adding another. See
  [account-trust-levels.md](./account-trust-levels.md#feedback-to-the-contributor).

- `farm.services.public_crops.notify_change_proposal_closed(proposal)` (#2598),
  called inside the contributor-withdrawal transaction of `remove_public_crop`
  for other users' pending proposals on the withdrawn entry (one notification
  per affected user, never sent to the withdrawing contributor). Uses
  `public_crop_change_proposal_closed`, `context` with `name`, `kind` and
  `proposal`, and `target_type='public_crop_contribution'` so clicking opens
  the closed contribution under "My contributions" without wording it like a
  moderator rejection.

- `farm.services.live_contributions.refresh_moderation_summary()` (#2419)
  replaces the per-submission `public_crop_change_proposal_submitted` rows
  for crop-library contributions once
  [`CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED`](./account-trust-levels.md#activation)
  is on; while it is off (the default), the per-submission rows stay. Each *public-library moderator* keeps at
  most one unread `crop_library_moderation_summary` whose `context` holds the
  current `pending` and `unseen_live` counts. A new submission or direct
  publication updates the counts and moves the summary to the top (or starts
  a new one once the previous was read), except for the moderator who caused
  it; a decision, a revert or "seen" only updates the counts, and the summary
  is marked read once nothing is left. It runs inside the request, so no Cron
  or Celery job is involved. The summary has no target row and always opens
  the moderation page. Reports (`public_crop_trade_name_reported`) keep their
  own notification. `notify_change_proposal_reviewed` also tells a
  contributor about a reverted direct publication (`status` `reverted`).

- `farm.services.contribution_messages` (#2753) produces the messages
  between moderators and a contributor about one contribution, all with
  `target_type` `public_crop_contribution` and the contribution id.
  `notify_contributor_of_message()` tells the *contributor* about each
  moderator message: `public_crop_contribution_question` while the
  contribution is undecided, `public_crop_contribution_message` after the
  decision. `context` carries `name` (as for the decision), `kind`,
  `proposal` and `text`, the message verbatim (plain text, never
  translated, clamped in the dropdowns like a note). It links to the
  contribution under *My contributions*.
  `notify_moderators_of_reply()` tells every *public-library moderator*
  except the sender about a reply: `public_crop_contribution_reply` without
  the reply text (it is erased with the contributor's account, so it does not
  belong in another person's notification). Each moderator keeps at most one
  unread row per contribution; another reply moves it to the top. Once a
  moderator answers, marks the reply as done or reopens the contribution, or
  the contribution is withdrawn or merged, `resolve_reply_notifications()`
  marks the row read for all. It opens the contribution on the moderation
  page (`/app/public-library-moderation?contributionId=<id>`). See
  [account-trust-levels.md](./account-trust-levels.md#messages-on-a-contribution-2753).

- `farm.services.token_expiry_reminders.send_token_expiry_reminders()`
  (#3161), called inside the existing daily `cleanup_history` management
  command (no new cron schedule needed). Sends one `api_token_expiring`
  notification to the active owner of each unrevoked, unexpired project API
  token whose expiry is within seven days and whose total lifetime exceeds
  seven whole days (`expires_at - created_at >= 8 days`, matching the
  end-of-day date-picker convention so 7-day direct-edit tokens never trigger a
  reminder). Claimed atomically via `ProjectApiToken.expiry_reminder_sent_at`,
  so repeated runs, catch-up after missed runs, and concurrent workers emit at
  most one reminder per token. Never stores the token value, hash, or prefix.
  Uses `target_type = 'api_tokens'` and `target_id = token.pk`, opening
  `/app/account-settings#api-access`. `context` carries `name` and
  `expires_at` (formatted in the reader's locale by `notificationDisplay.ts`).
  No emails.

- `community.notifications` (#2930) produces the public community board
  notifications (`target_type = 'community_topic'`, `target_id = topic.pk`,
  never naming any person and never notifying an actor about their own action):
  `community_topic_created` to active `community.moderate_community` holders,
  `community_topic_reply` to the topic author (at most one unread row per
  topic, bumping `created_at` on further replies), `community_topic_status` to
  the author on any status change (`context.status`), and
  `community_voted_topic_status` to voters on final outcomes (`fixed`,
  `implemented`, `closed`, `not_planned`). Topic titles are resolved on read by
  `resolve_topic_titles` so edited titles stay current, and
  `delete_notifications_of_topic` deletes all notifications for a deleted
  topic. See [community-board.md](./community-board.md#notifications).

The moderation-queue producers all use
`target_type = Notification.TARGET_PUBLIC_LIBRARY_MODERATION`,
which the frontend resolves to `/app/public-library-moderation`. There is no
per-item detail route; the notification type picks the page's tab (#2935):
crop species proposals open `?tab=species`, moderator requests
`?tab=contributors`, everything else the default contributions tab
(`getNotificationLink` in `notifications/notificationDisplay.ts`). Invitation
answers open `?tab=contributors` too; an invitation, a rejected request and a
removed role open `/app/account-settings#moderator-role` (#2923).

`create_notification` skips missing and inactive recipients, so producers do
not each re-implement that check.

## Real-time invalidation

Signed-in clients can subscribe to:

```text
/<URL_PREFIX>/ws/notifications/
```

The consumer accepts only authenticated Django sessions and joins a group
derived from `request.user.id`, never from a client-supplied id. When a
`Notification` row is created, updated, or deleted, a post-commit signal emits:

```json
{
  "type": "notifications.updated",
  "notification_id": 123
}
```

The event is an invalidation only. The frontend reloads `/api/notifications/`
after receiving it, so list ordering, unread counts, localization inputs, and
target links remain controlled by the existing REST serializer and permission
boundary.

## Frontend

`frontend/src/notifications/`

- `NotificationBell.tsx` — the **full topbar** only: an icon with an unread
  `Badge` (no badge at zero, which is MUI's default for `badgeContent={0}`)
  and a `Menu` of the unread entries plus a link to the full history. The
  panel is a compact preview (#2401): at most 480px and never taller than the
  viewport allows. The title row with "Alle als gelesen markieren" and the
  "show all" footer are `position: sticky` inside the menu's own scroll area, so
  they stay visible at every scroll position; a short or empty list shrinks the
  panel to its content. They stay direct children of the `Menu` list, and the
  rows are `MenuItem`s, because MUI only gives arrow-key focus to registered
  items; a separate scrolling wrapper would cut rows or footer off the keyboard.
- `useNotificationMenuItems.tsx` — a single row at the top of the **compact
  topbar's** "Mehr" (⋮) menu (followed by a divider), with the bell icon, the
  "Benachrichtigungen" label, and the unread count as a red pill on the right
  (capped at `99+`, hidden at zero or after a load error). The unread `Badge`
  stays on the ⋮ button too. The compact topbar has no room for another icon:
  adding a standalone bell collapsed the page title to a single letter at 375px
  on action-heavy pages (Anbauflächen), which is what made the responsive
  screenshot baseline fail. Collapsing notifications into one row (instead of
  inlining up to 20 unread items) keeps project actions, help and logout
  visible right away without scrolling (#3180). Tapping the row closes the
  menu and opens `/app/notifications` filtered to unread entries when there are
  any (and `!hasError`), or unfiltered otherwise; the page itself reports load
  errors. Its accessible name includes the unread count (`bell.unreadAriaLabel`),
  matching the bell and ⋮ button.
  It is a hook returning an array, not a component, because MUI's `Menu` reads
  its direct children for keyboard navigation. `RootLayout` calls it and hands
  the result to `GlobalMenu` as `notificationItems`, so `GlobalMenu` itself
  needs neither router nor data-fetching context — it renders what it is
  given.
- `RootLayout` owns one `useNotifications` controller and feeds both entry
  points, so the list is fetched once regardless of breakpoint.
- `useNotifications.ts` — loads on mount, again on every dropdown open, and
  after `notifications.updated` WebSocket invalidations. While the socket is
  unavailable it falls back to the shared low-frequency polling behaviour. It
  asks the backend for **unread** rows only (see below). Mark-read is applied
  optimistically so the badge reacts immediately. "Mark all as read" is
  deliberately *not* optimistic: the rows and the badge change only after the
  request succeeded, so a failure (standard error snackbar) leaves the previous
  state exactly as it was instead of rolling back a partial guess.
- `NotificationItemContent.tsx` — the message + relative time of one row,
  shared by the bell dropdown and the history page so unread emphasis and
  timestamp formatting cannot drift apart. Unread rows are bold;
  `showUnreadDot` adds a `primary.main` dot on the left (reserved but
  transparent once read, so the text never shifts).
- `MarkAllNotificationsReadButton.tsx` — "Alle als gelesen markieren", in the
  bell dropdown's title row and in the history page header, both wired through
  `useMarkAllNotificationsRead`. It stays visible when nothing is unread —
  disabled, with the tooltip "Keine ungelesenen Benachrichtigungen" — so the
  header does not reflow. Inside the bell it is a `MenuItem`, not a `Button`:
  MUI's menu only gives registered items arrow-key focus and closes itself on
  Tab, so a plain button there would be unreachable from the keyboard. The
  compact "Mehr" menu does not carry it; on mobile the action is on the
  history page that menu links to.
- `pages/NotificationHistoryPage.tsx` + `useNotificationHistory.ts` — the full
  archive at `/app/notifications`, read and unread alike, paged 20 at a time
  through the same list endpoint, with a two-way "Alle" / "Ungelesen" filter on
  all screen sizes (#3180). The active filter lives in the URL
  (`?filter=unread` for unread, omitted for "Alle") so navigating back from an
  opened notification preserves it; changing the filter resets to page 1.
  "Ungelesen" passes `is_read=false` to filter across the whole account (not
  only the current page). When "Ungelesen" is active and nothing is unread, the
  page shows "Keine neuen Benachrichtigungen" and keeps the filter visible.
  The page is account-scoped, so it is listed in
  `PROJECT_INDEPENDENT_APP_ROUTES` (`navigation/mainNavigation.ts`).
- `notificationDisplay.ts` — type + context → localized text,
  target → in-app route, and `NOTIFICATION_HISTORY_ROUTE` plus filter helpers
  (`NOTIFICATION_FILTER_PARAM`, `resolveNotificationFilter`,
  `getNotificationHistoryRoute`) as the one place the history path and filter
  query parameter are defined.

**The bell dropdown and the "Ungelesen" filter show unread entries only**,
filtered by the backend rather than out of a page of the full history: the
badge counts the whole account, so a client-side filter would show an empty
list next to a non-zero badge as soon as no unread row sits on the newest page.
The bell dropdown is the "what is new" surface; everything already seen lives
on the history page, which it links to unconditionally (also when nothing is
unread, where the list is replaced by a plain "keine neuen Benachrichtigungen"
hint rather than an alarm or an empty section). That is what keeps the dropdown
short enough to stay a glance instead of a page.

**Rows read while the dropdown or "Ungelesen" filter is open stay in place.**
After marking a row read or clicking "Alle als gelesen markieren", rows switch
to the read style in place without disappearing or refetching. On the bell,
the controller keeps rows it marked read across a background reload (the
WebSocket invalidation the bulk update itself triggers would otherwise empty
the list under the user's pointer) and drops them only when the dropdown is
opened again (`refresh`), so the next open is the "what is new" list again. On
the history page, `applyRead` / `applyAllRead` update the loaded rows locally
until the list is reloaded.

**Marking read has one owner.** The history page holds its own paginated list
but does *not* call the mark-read endpoint itself: it reuses
`useNotificationSelection` with the topbar's controller, handed down through
`RootLayoutOutletContext.notifications`, so clicking a row there moves the
bell's badge too. `markRead` therefore takes the notification rather than its
id — the row may be on a page the controller never loaded, and only the row
itself knows whether it was still unread. Since that copy can be *stale* (the
history page fetched it before the same row was read in the dropdown), the
controller also remembers the ids it already handled: replaying one is a
no-op, never a second badge decrement or a second POST. The same holds for "mark all as read": the controller
does the request and bumps `allReadVersion`, which `useNotificationHistory`
follows, so the action taken in the bell restyles the history page too. The
outlet context is optional like everywhere else in the app; without it the
page marks rows read directly, and only the badge — which then does not
exist — is missed.

Two further behaviours are load-bearing and easy to "fix" wrongly:

- **Opening the dropdown marks nothing as read.** Only clicking one entry
  does — on the history page exactly as in the dropdowns — or the explicit
  "Alle als gelesen markieren" action. An implicit bulk "seen" on open would
  silently bury a decision the user glanced past.
- **`GlobalMenu` renders its `Menu` as `variant="menu"`.** MUI's default
  (`selectedMenu`) hands the initial focus to a *selected* item further down
  the list (originally the active language) and focusing it scrolls the menu
  there, so the dropdown opened showing its bottom instead of its first section.
- **Relative timestamps use `Intl.RelativeTimeFormat` with
  `numeric: 'always'`** (`frontend/src/utils/relativeTime.ts`), not translated
  strings. Wording, plural rules and word order differ per language and the
  platform already knows them. `'always'` rather than `'auto'` keeps the count
  visible ("vor 2 Tagen" instead of "vorgestern"), which is what a list mixing
  several ages needs; sub-minute ages fall back to `'auto'` so they read
  "jetzt" instead of "vor 0 Sekunden".
