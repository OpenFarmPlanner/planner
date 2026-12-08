---
name: release-note
description: Write the user-facing release note for a feat, fix, perf or breaking PR as a fragment in release-notes/ in all supported languages (de, en, fr, es, it, pt, nl), or declare the allowed no-note reason. Use whenever you implement or open a PR whose Conventional Commit type triggers a release, or edit, revert or backport a change that has a note.
---

# User-facing release note

Rules, schema and lifecycle: [`docs/user-release-notes.md`](../../../docs/user-release-notes.md).
Terminology and forms of address: [`docs/i18n-glossary.md`](../../../docs/i18n-glossary.md).

## Steps

1. **Classify the PR** by its Conventional Commit title. `feat`, `fix`,
   `perf` or a breaking change need a note or a no-note reason; other types
   need nothing. The generated `chore(release)` PR is never touched.
2. **Check the user manual.** A change growers notice updates the affected
   chapters of [`docs/user-manual.md`](../../../docs/user-manual.md) in the
   same PR, or the PR description states `Manual: unchanged - <reason>`.
3. **Decide whether growers notice it.** If not (admin-only, fix of an
   unshipped change, already covered by an existing entry), put
   `Release note: none - <reason>` on its own line in the PR description and
   stop.
4. **Reuse before adding.** `grep -rl "<topic>" release-notes/` — if an
   unshipped entry already describes this feature, edit that file and keep its
   `id`.
5. **Otherwise create** `release-notes/<issue>-<slug>.toml` with `id`,
   `category` (`new`/`improved`/`fixed`), `highlight`, optional `link`
   (`/app/...`) and `[text.<lang>]` tables with `summary` (one line, ≤ 160
   characters) and optional `details` (all languages or none).
6. **Write German first**, then en, fr, es, it, pt (pt-PT), nl. Say what the
   grower can now do or what now works; no PR titles, code names, markup or
   URLs.
7. **Validate**: `python3 scripts/release_notes.py check`, then
   `PR_TITLE='<title>' PR_BODY='<body>' python3 scripts/release_notes.py pr-check --base origin/main --head HEAD`.
8. **Reverts and backports**: follow "Lifecycle rules" in the doc (revert
   deletes the fragment; a partial backport gets its own entry that the full
   entry lists in `replaces`).
