# Community Board

Backend for the public community board (#2930, part of #1286): bug reports,
ideas, questions, threaded replies, votes, moderation, notifications, privacy
boundaries, and account lifecycle handling.

Code: `backend/community/` (`models.py`, `permissions.py`, `queries.py`,
`serializers.py`, `services.py`, `notifications.py`, `views.py`, `urls.py`).

## Feature Flag

Public writing is controlled by `COMMUNITY_BOARD_WRITING_ENABLED` (environment
variable of the same name, `False` by default in `backend/config/settings.py`
and `backend/config/settings_test.py`).

While `COMMUNITY_BOARD_WRITING_ENABLED` is `False`:

- `GET` requests (listing, reading, searching, similar-topic lookup, reading
  replies) work as normal.
- `DELETE` requests (author deleting an own post, withdrawing an own vote, or a
  moderator removing a post) stay available because they only remove content or
  votes.
- All other writes (`POST`, `PUT`, `PATCH`) return HTTP 403 with code
  `community_writing_disabled`.

This lets the backend ship ahead of the public frontend and its legal texts
(#1286) without allowing public submissions in production until both are ready.

## Data Model

The board lives in its own Django app (`community`) with dedicated tables rather
than reusing the crop-library discussion tables (`PublicCropDiscussionTopic` /
`PublicCropDiscussionComment`), which belong to a `PublicCrop`. Soft-deletion
helpers (`farm/services/public_discussions.py`) and per-topic anonymous author
numbering (`farm/services/public_pseudonyms.py`) are shared.

### `CommunityTopic`

| Field | Notes |
| --- | --- |
| `title`, `body` | Plain text (`title` max 240 chars, whitespace collapsed; `body` max `MAX_FREE_TEXT_LENGTH`). Cleared to `''` on author deletion. |
| `category` | `bug`, `idea`, or `question`. |
| `status` | Constrained at the database level (`community_topic_status_fits_category`) to fit `category`. |
| `status_reason` | Plain text (max 500 chars), required for `closed` and `not_planned`, disallowed for other statuses. Links are rejected (`links_not_allowed`); link a related topic or GitHub issue via the structured fields instead. |
| `status_related_topic` | Optional self-FK (`SET_NULL`) to another visible topic (e.g. duplicate target). Omitted from responses if the target was deleted. |
| `status_changed_at` | Timestamp of the last status change. |
| `github_issue_number` | Optional positive integer set manually by a moderator; serialized as `github_issue_url` pointing to `https://github.com/OpenFarmPlanner/planner/issues/{number}`. Topics never create GitHub issues automatically. |
| `is_locked` | Blocks new replies (`topic_locked`, HTTP 409). |
| `search_title`, `search_body` | Normalized copies built with `farm.utils.normalize_search_text` ([search rules](./search.md)). |
| `created_by`, `deleted_by` | Nullable FKs to `User` (`SET_NULL`), never exposed by any serializer. |
| `edited_at`, `deleted_at` | Edit and soft-deletion timestamps. |

Category/status matrix and voting availability:

| Category | Statuses (initial first) | Voting |
| --- | --- | --- |
| `bug` | `reported`, `confirmed`, `fixed`, `closed` | Yes |
| `idea` | `open`, `planned`, `implemented`, `not_planned` | Yes |
| `question` | `open`, `answered` | No |

`"fixed"` and `"implemented"` mean available in production, not merely merged,
and are set manually by moderators.

Moving a topic to `question` hides its `vote_count` (returns `0`, `has_voted: false`,
`can_vote: false`) without deleting stored `CommunityVote` rows, so reversing a
mistaken category change restores existing votes.

### `CommunityReply`

Threaded replies (`topic` CASCADE, optional same-topic `parent` `SET_NULL`,
`body`, `created_by`/`deleted_by` `SET_NULL`, `edited_at`, `deleted_at`).
Soft-deleted replies keep their slot in the thread with empty `body`, empty
author fields, and `deletion_kind` (`author`, `moderator`, or `unknown` if the
deleting account no longer exists).

### `CommunityVote`

One row per `(topic, user)` enforced by `UniqueConstraint`
`unique_community_vote_per_topic_and_user` and `select_for_update()` on the
topic row inside `services.add_vote`. Both `topic` and `user` use `CASCADE`.
Responses return only `vote_count` and the requesting user's `has_voted`; who
voted never leaves the server.

## API Surface

Mounted at `/api/community/` (and `/openfarmplanner/api/community/`):

- `GET /api/community/topics/` — paginated list (`page_size=20`, max `100`),
  filterable by repeated `category` and `status` (OR within a filter, AND across
  filters and `q` search), sortable by `activity` (default) or `votes`, plus
  `can_create_topic`.
- `POST /api/community/topics/` — create a topic (public immediately, no
  approval queue).
- `GET /api/community/topics/similar/?title=...` — up to 5 visible topics whose
  normalized title shares at least half of the query's terms (length ≥ 3,
  capped at 12 terms).
- `GET /api/community/topics/<id>/` — topic detail with viewer action flags
  (`can_edit`, `can_delete`, `delete_blocked_reason`, `can_reply`,
  `can_moderate`, `can_vote`).
- `PATCH /api/community/topics/<id>/` — author edits `title` and/or `body`.
- `DELETE /api/community/topics/<id>/` — author deletes only while no visible
  replies exist (`visible_replies_exist`, HTTP 409), clearing text and deleting
  votes; a moderator removes regardless of replies, keeping the original text
  and votes in the database for review.
- `PATCH /api/community/topics/<id>/moderation/` — community moderator changes
  `category`, `status`, `status_reason`, `status_related_topic`,
  `github_issue_number`, and/or `is_locked`.
- `PUT /api/community/topics/<id>/vote/` and `DELETE /api/community/topics/<id>/vote/` —
  idempotent vote and withdrawal.
- `GET /api/community/topics/<id>/replies/` and `POST /api/community/topics/<id>/replies/` —
  paginated replies and reply creation.
- `PATCH /api/community/replies/<id>/` and `DELETE /api/community/replies/<id>/` —
  author edit, author soft-delete (clears `body`), or moderator removal (keeps
  `body` only in the database).

## Permissions, Throttles, and Privacy

- **Access:** Everyone may read. Authenticated non-demo browser sessions may
  write and vote (when `COMMUNITY_BOARD_WRITING_ENABLED` is on). Guest demo
  sessions are refused (`guest_demo_forbidden`).
- **API tokens and MCP:** `CommunityViewSet` declares no `api_token_actions`
  and `CommunityBoardPermission` rejects every request with `request.auth is not None`
  (reading and writing alike), keeping the board inaccessible to project API
  tokens, crop-library API tokens, and MCP connections, and out of the public
  API reference.
- **Moderation permission:** `community.moderate_community` (distinct from
  crop-library moderation and `is_staff`; superusers have all permissions).
- **Throttles:** Standard user write budget plus dedicated scoped write
  throttles (`community_topic`, `community_post`, `community_vote`) configured in
  `backend/config/settings.py`.
- **Author identity and privacy:** Serializers explicitly list output fields
  and never emit user IDs, emails, private names, or project data. Authors
  appear under `PublicProfile.public_display_name` when set, otherwise as an
  anonymous per-topic number (`1` for the topic starter, sequential by first
  appearance within that topic only) that cannot be correlated across topics.

## Notifications

Produced in `backend/community/notifications.py` (never naming any person, and
never notifying an actor about their own action):

- `community_topic_created` — sent to every active user with
  `community.moderate_community` when a topic is created.
- `community_topic_reply` — sent to the topic author (coalesced to at most one
  unread row per topic, bumping `created_at` on further replies).
- `community_topic_status` — sent to the topic author on any status change.
- `community_voted_topic_status` — sent to voters (excluding author and actor)
  on final outcomes only (`fixed`, `implemented`, `closed`, `not_planned`) when
  voting applies to the topic's category.

Topic titles are not stored inside `Notification.message` or `Notification.context`;
`resolve_topic_titles` enriches them on read so edited titles stay current, and
`delete_notifications_of_topic` removes all notifications targeting a deleted
topic.

## Account Deletion and Data Export

- **Account deletion** ([account-deletion.md](./account-deletion.md)):
  `CommunityTopic` and `CommunityReply` stay with `created_by` and `deleted_by`
  cleared (`SET_NULL`); `CommunityVote` rows are cascade-deleted with the user.
- **Personal data export** ([account-data-export.md](./account-data-export.md)):
  `accounts/data_export.py` includes `community_topics`, `community_replies`
  (including removed ones, excluding `created_by_id`, `deleted_by_id`, and
  internal search columns), and `community_votes` (excluding `user_id`).
