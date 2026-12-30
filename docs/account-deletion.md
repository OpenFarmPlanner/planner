# Account deletion

How a self-service account deletion ends (#2307): what is deleted, what stays
without the account's identity, and how to roll the cleanup out.

## Lifecycle

1. **Request.** *Account settings → Delete account* confirms with the
   password (accounts without a usable password skip it, see
   [social login](./social-login.md)) and the typed confirmation phrase.
   `AccountDeleteRequestView` deactivates the account at once, signs out every
   session and stores `AccountDeletionRequest.scheduled_deletion_at` 14 days
   ahead (`ACCOUNT_DELETION_GRACE_DAYS`).
2. **Recovery window.** Sign-in answers `account_pending_deletion`; the login
   page offers *Restore account*, which needs email and password and
   reactivates the account unchanged, including its memberships and its
   contributor trust level. The restore locks the deletion request, so it and
   the final deletion of the same account cannot interleave.
3. **Final deletion.** The nightly `purge_deleted_accounts` command (which
   afterwards also applies the [trust history retention](./account-trust-levels.md#retention-of-trust-and-moderation-data))
   calls
   `accounts.services.finalize_account_deletion` for every request whose
   window has ended. Each account is deleted in its own transaction with the
   request and the `User` row locked (`SELECT … FOR UPDATE`). The function
   re-checks under the lock that the request is still due, so a retry, a
   second run or a restore that won the race leaves nothing half done: it
   returns `None` and changes nothing. A failure rolls the whole account back;
   the command logs it, continues with the other accounts and exits non-zero,
   and the next run retries.

After the deletion there is no account: sign-in and restore answer as for an
unknown address, a provider sign-in no longer finds a linked identity, and a
new registration with the same address starts a new, empty account at the
ordinary contributor level. The `AccountDeletionRequest` row goes with the
account; only the application log keeps the event
(`account_deletion_event=finalized`, numeric user and request id, timestamps,
number of deleted projects), never an address or name.

## What happens to each reference

The account row is deleted with `User.delete()`. Everything below runs first,
in the same transaction. Rows are found by exact account references only,
never by matching a name or label (#1891).

| Data | On final deletion |
| --- | --- |
| `User` (email, username, names, password hash, `last_login`, groups, permissions) | Deleted. The email-derived username goes with it. |
| `EmailAddress`, `SocialAccount`/`SocialToken` (Google, Microsoft) | Deleted (cascade). |
| Sessions | Deleted for the account (`_logout_all_user_sessions`), as already at the request. |
| `PublicProfile`, `UserProjectSettings`, `DocumentConsent`, `PendingActivation`, `AccountEmailChangeRequest`, `AccountDeletionRequest`, `GuestDemoSession` | Deleted (cascade). |
| `ProjectApiToken`, `CropLibraryApiToken`, MCP grants and tokens, `CropImportDraft` | Deleted (cascade). |
| `Notification` (recipient) | Deleted (cascade). |
| Admins' *moderator access requested* notifications naming the account | Deleted, by the request ids, together with any such notification whose request no longer exists (it cannot be attributed to an account). |
| Admins' *moderator invitation accepted/declined* notifications naming the account | Deleted, by the account id in `target_id`. |
| `PublicLibraryModeratorInvitation` and `PublicLibraryModeratorRoleEvent` about the account | Deleted (cascade); `invited_by` and `actor` on records about others are cleared. |
| `PublicLibraryModeratorRequest` (own) | Deleted (cascade); `reviewed_by` on others' requests is cleared. |
| `PublicLibraryModeratorProfile` (#3166) | Deleted (cascade), as well as when the moderator role ends. |
| `ProjectMembership` | Deleted. A remaining project without an admin gets its oldest member promoted (remaining-admin safeguard). |
| Projects left without members | Deleted with all project data. Django admin `LogEntry` rows about the project and every row deleted with it go first (their `object_repr` copies e.g. the project name), from the same deletion collection. |
| `ProjectInvitation` accepted by the account, and never-accepted ones (pending, expired, revoked) addressed to one of its addresses (`User.email` and its `EmailAddress` rows, exact normalized match) | Deleted: they store the address and have no purpose without the account. Nothing in history depends on them; they only drop out of the project's invitation list. `invited_by`/`revoked_by` on other invitations are cleared. An invitation another account accepted with the same address stays. |
| `ProjectActiveUserDay` | Deleted (cascade). |
| `EntityRevision` linked by `actor_account`, `BatchOperation` initiated by the account and its revisions | Account link and recorded label cleared; the event, action, snapshot and time stay. The history shows *Unknown user*. |
| Account ids inside history snapshots (`created_by_id`, `updated_by_id`, `rotation_conflict_accepted_by_id`, `assigned_to_id` of seasons, planting plans, tasks and notes) | Set to `null` in per-entity snapshots and in every retained complete project checkpoint, also of projects the account left earlier, matching the live rows that `SET_NULL` clears. Undo checks keep matching unchanged records, and a restore cannot write the id back. |
| Legacy `ProjectRevision` snapshots (drain-only whole-project JSON, kept up to 30 days by `cleanup_history`) | The account's id is set to `null` in every account column of the listed rows; the revision stays. Nothing restores from these rows. |
| `Season.created_by`, `PlantingPlan.created_by`/`updated_by`/`rotation_conflict_accepted_by`, `Task.assigned_to`, `NoteAttachment.created_by`/`updated_by` | Cleared (`SET_NULL`). |
| `PublicCrop`, its revisions, trade names, reports, status events, discussions, change proposals, species and plant-health proposals and revisions | Kept, with every account reference cleared (`SET_NULL`). Public views show the anonymous label; curation state, sources, outcomes and moderator notes stay. |
| `field_provenance` on `PublicCrop` and `PublicCropRevision` (#2418) | `author_id`/`author_label` and `reviewed_by_id`/`reviewed_by_label` of the account cleared; status, protection, sources, scope and revision stay. |
| Contributions (#2416, #2502) | The proposal stays with its outcome, source project and moderator notes; contributor and project read views show no name. |
| Messages on contributions (`PublicCropChangeProposalMessage`, #2753) | Messages the account wrote as contributor are deleted (`farm.services.contribution_messages.erase_contributor_messages_of_account`), and moderator reply notifications left without an open reply are marked read. Messages it wrote as moderator stay with the contribution, with the author reference cleared (`SET_NULL`). |
| Internal notes on contributions (`PublicCropChangeProposalInternalNote`, #3166) | Notes on the account's own contributions are deleted (`farm.services.contribution_notes.erase_internal_notes_of_contributor`), and their unread `public_crop_contribution_internal_note` notifications are marked read. Notes the account wrote as a moderator on other contributors' contributions stay with `author` cleared (`SET_NULL`). **Manual data access requests (DSAR):** the self-service export includes only a user's own team name, languages and written notes — never notes other moderators wrote about their contributions — so a manual access request must check `PublicCropChangeProposalInternalNote` for the requester's contributions. |
| Change packages (`PublicCropChangePackage`, #2931) | The token label the account chose is cleared and the moderators' `crop_library_change_package` notifications about the account's packages, which name the preparer and the token label, are deleted (`farm.services.change_packages.erase_account_from_change_packages`); the packages stay listed in the moderation queue. Then the preparer, token and completing-moderator references are cleared (`SET_NULL`); the non-secret token prefix stays with the package and its changes. `PublicCropRevision.prepared_by` is cleared too. Packages left without any change are deleted by `cleanup_history`. |
| AI suggestions on contributions (`PublicCropModerationSuggestion`, #2751) and their evaluation | Not linked to any account: a suggestion stores only the connection's client or token name and stays with its contribution until `cleanup_history` deletes it 30 days after the decision; evaluation rows hold no person and expire after 90 days. |
| `AccountTrustProfile` and `AccountTrustTransition` about the account (#2419) | Deleted, current and superseded decisions and their reasons included (`accounts.trust.erase_trust_data_of_account`). The subject reference also cascades, so deleting the account row any other way deletes them too (#2531). |
| `AccountTrustTransition` decided by the account, `CropLibraryPublicationSwitchEvent` changed by it | Kept for the other accounts' current state and justification; the actor reference is cleared. Superseded ones expire six calendar months after supersession like all trust history ([account-trust-levels.md](./account-trust-levels.md#retention-of-trust-and-moderation-data)). |
| The account's email addresses inside the remaining trust and switch reasons | Replaced by `[…]` (exact, case-insensitive match of `User.email` and its `EmailAddress` rows). Names are not matched; moderators are asked not to name other accounts in reasons. |
| `CommunityTopic` and `CommunityReply` (#2930) | Kept with `created_by` and `deleted_by` cleared (`SET_NULL`). Public views show no name. |
| `CommunityVote` (#2930) | Deleted (cascade). |
| `Feedback` | Message, route and project name stay for product evaluation. On the account's feedback, and on anonymous feedback whose contact address exactly matches one of its addresses (case-insensitive), the account link, contact address and contact consent are cleared. |
| Django admin `LogEntry` by the account | Deleted (cascade). |
| Django admin `LogEntry` about the account or the rows deleted with it | Deleted; their `object_repr` copies the address or username. |

### Not erased: labels without an account link

`EntityRevision.user_name` and `BatchOperation.user_name` hold the writer's
display name, name or email as recorded. Only rows linked to the account
(`actor_account`, `initiated_by`) can be cleared. Labels without a link stay:

- revisions written before `actor_account` existed (migration `farm` 0185,
  2026-12-02),
- project checkpoints and other internal versions that leave the account
  reference empty on purpose, and
- library moderation entries in other projects, which carry the moderator's
  public display name or the neutral moderation label.

They are visible only to members of a project that still exists. Matching them
by name could hit another member with the same name, so they are kept; the
privacy policy says that such names can remain visible. Revisions older than
30 days expire through `cleanup_history`, except the latest revision per
record and the latest checkpoint, which stay as restore anchors.

The application log and the hosting provider's process logs keep the numeric
user id of the deletion event under their own retention (see the privacy
policy). Database backups are covered below.

## Earlier anonymized accounts

Before #2307 the final step anonymized the account and kept the row:
`deleted_at` set, email `deleted-user-<id>@deleted.local`, names cleared,
username, trust profile and the subject's trust decisions (without reason)
kept. `finalize_account_deletion` treats such a request as due, so the same
code deletes them. The nightly run does not include them; an operator runs the
one-off cleanup:

```bash
cd backend
pdm run python manage.py purge_deleted_accounts --legacy-anonymized --dry-run
pdm run python manage.py purge_deleted_accounts --legacy-anonymized
```

Trust decisions whose subject no longer exists (left by finalizations before
the subject reference cascaded) are deleted by every run of the command, as
part of the trust history retention (#2531). The cleanup is idempotent; a
second run reports `Finalized 0 accounts.`

A management command rather than a data migration, because it runs the same
tested code as every new deletion (a migration could only use historical
models), can be previewed with `--dry-run`, runs after the backup the operator
chose and not as part of a deploy, and retries failed accounts without
blocking migrations.

The anonymization replaced the address and removed the `EmailAddress` rows, so invitations and feedback addressed to the original address cannot be found exactly; they are not matched against the username, which was only derived from the address. What the earlier anonymization already cleared cannot be traced back: its
history links were removed, and labels it left behind fall under "Not erased"
above. Accounts that requested deletion before migration 0185 had no linked
revisions, because they were deactivated before links existed.

## Rollout, rollback and backups

1. Deploy as usual. From the next nightly run, newly expired accounts are
   deleted instead of anonymized. No migration is involved; the
   `deleted_at` column stays until the legacy cleanup has run everywhere.
2. Take and verify a database backup.
3. Run the legacy cleanup with `--dry-run`, compare the listed ids with
   `AccountDeletionRequest.objects.filter(deleted_at__isnull=False)`, then run
   it without `--dry-run`. Do it on staging first.

Rolling back the code stops further deletions; deleted accounts are not
restored by a rollback. The only way back is a database restore, which would
also bring back every account deleted since that backup. After restoring a
backup, run `purge_deleted_accounts` again (and `--legacy-anonymized` if the
backup predates the cleanup) so that accounts whose deletion was already due
are deleted again before the restored data is used.

Database backups are not edited. Deleted accounts remain in them until those
backups expire under the backup retention configured in the operations
repository.
