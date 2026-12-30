# Account data export

**Account settings → Privacy & data export → Download my data**
(`GET /api/auth/account/data-export/`) returns the signed-in user's copy of
account, project and crop-library data as JSON. It is for records and data
portability; nothing imports it. Guest demo accounts cannot download it.
Code: `backend/accounts/data_export.py`.

## Scope

- `projects` has one entry per active, not deleted project the user is a
  member of. Leaving a project removes it from the export.
- Every other top-level key holds rows that carry the user's own account
  reference.
- Records are written with their stored field values. Change only by adding
  keys; renaming or removing one raises `schema_version` (currently 1).

## Project entries

`PROJECT_EXPORT_DOMAINS` is the list of keys. It holds every domain of the
[whole-project spreadsheet export](./tabular-exports.md#whole-project-spreadsheets)
plus memberships, the invitations involving the user and the version history.
Archived seasons, crops and task templates are included. `media_files` is
metadata only (`id`, `project_id`, `uploaded_at`); image and attachment files,
storage paths and content hashes are not exported.

The number of queries depends on the number of projects, not on the number of
records.

### References

A reference between project records (`season_id`, `crop_id`,
`planting_plan_id`, `template_id`, …) points at a row in the same project
entry. Ids are exported as stored, without the reference validation of the
spreadsheet export, so this holds for consistent data. Exceptions:

- References to shared data that is not part of a project: accounts
  (`created_by_id`, `user_id`, …), crop species, plant families and crop
  library entries (`crop_species_id`, `source_public_crop_id`, …).
- `history` entries describe past states: `object_id` and the values inside
  `snapshot` can name records that were deleted since, and
  `batch_operation_id` names an undo group that is not exported.
- `planting_plans.copied_from_plan_id` can name a deleted plan.

## Account-level data

| Key | Content |
| --- | --- |
| `account`, `memberships` | Profile, settings, consents, linked sign-in providers, deletion request, project roles. |
| `feedback` | Feedback the user sent. |
| `public_library_contributions`, `public_library_trade_name_changes`, `public_library_reports` | Library entries, trade-name changes and reports by the user. |
| `public_library_change_proposals` | The user's contributions, with the content "My contributions" shows, including moderator notes, without the moderator's account. `contributor_note`, `rejected_new_entry_values` and `species_correction` hold the user's own note on a new entry, the submitted values a moderator did not accept and a prepared crop species correction. |
| `public_library_change_packages` | Packages of changes the user's API tokens prepared, with the token label and non-secret prefix and the ids of their changes; the completing moderator is not named. |
| `public_library_contribution_messages` | Messages the user wrote on contributions. |
| `public_library_species_relink_requests`, `public_library_discussion_topics`, `public_library_discussion_comments` | The user's requests, topics and comments. |
| `community_topics`, `community_replies`, `community_votes` | The user's community board topics, replies (removed ones included, without any moderator account) and votes (#2930). |
| `crop_species_proposals`, `plant_health_proposals`, `moderator_requests` | The user's proposals and moderator requests with their outcome, without the reviewer's account. |
| `moderator_invitations`, `moderator_role_events` | The user's open moderator invitation and the record of their moderator role, without the acting accounts. |

## Deliberately left out

- Other members' names and email addresses are not added to any list. Two
  older lists can contain them: `history` (the recorded writer label) and
  `invitations` (the addresses of invitations the user sent, accepted or
  revoked).
- Credentials: API tokens, crop-library tokens and AI connections. They are
  listed and revoked in account settings. The one deliberate exception is
  `token` in `invitations`: the key predates this rule and existing keys stay
  unchanged, and the token alone does not grant access, because accepting also
  requires the invited email address.
- Short-lived or internal records: import drafts, pending activation and email
  change, storage cleanup rows, deprecated revision tables, usage statistics.
- Notifications: generated messages about data that is exported elsewhere;
  their text can name other people.
- Moderation and library history written while acting on shared data: entry,
  species and plant-health revisions, status events, species changes.
- Trust level, trust history and the publication switch, as decided in
  [account trust levels](./account-trust-levels.md#retention-of-trust-and-moderation-data).

## Adding a model

`accounts/tests/test_data_export.py` fails when a model with a relation to
`Project` or to an exported project model is in neither
`PROJECT_EXPORT_DOMAINS` nor `PROJECT_EXPORT_EXCLUSIONS`. Export it, or add it
with a reason. The test does not see account-level models without such a
relation: decide for those here when adding one that stores what a user wrote.
