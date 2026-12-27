---
name: release-note
description: Write the user-facing release note for a feat, fix, perf or breaking PR as a fragment in release-notes/ in all supported languages (de, en, fr, es, it, pt, nl), or declare the allowed no-note reason. Use whenever you implement or open a PR whose Conventional Commit type triggers a release, or edit, revert or backport a change that has a note, or add or correct a release summary in release-summaries/.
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
   characters) and optional `details` (all languages or none). Add
   `audience = "moderators"` when the entry only describes crop-library
   moderation tools; anything contributors experience stays for everyone. Add
   `languages = ["<code>"]` when an entry only concerns users of specific
   languages (for example a newly added UI language); it then appears in the
   overview and unread count only when the account language or browser
   preferred languages match (including regional variants such as `sv-SE` /
   `sv-FI`), while staying in the full history for everyone.
6. **Privacy policy or terms text changed?** (`legal.privacy.*` or
   `legal.terms.*` in a `home.json`, including the version stamp.) The note is
   mandatory and must carry `legal = true` and `legal_document = "privacy"`
   (or `"terms"`; one entry per document): CI `pr-check` fails otherwise, and
   the app then shows it to every existing account in the What's New overview
   (grouped by document, privacy policy before terms, one link per document)
   regardless of the release summary and the "Show updates automatically"
   setting. `languages` cannot be combined with `legal = true`. Adding a new
   language name only to `legal.<document>.sections.languageVersions.languages`
   (leaving `available`, `content`, `title` and the version stamp unchanged)
   needs no `legal = true` entry. Mention consent in `details` only when renewed consent is required;
   otherwise leave it out (the consent decision is recorded in the PR or issue,
   not in the text). Never edit a `legal` entry that reached production to
   change its content; write a new one. The one exception is a pure wording
   correction without change of meaning, which may edit it in place (same ID,
   no `replaces`). Only a pure wording fix that leaves the
   version stamp unchanged may use `Release note: none - <reason>`. Rules:
   "Legal notices" in the doc.
   **New terms stamp?** A new date always asks everyone to accept again (a
   minor clarification keeps the old one): change `CURRENT_VERSIONS` to the
   same date in this PR and add `consent_version = "<date>"`. The consent page
   shows the entry's text, so name every change in `details`, including those
   listed next to `CURRENT_VERSIONS`. Rules: "Changes that need renewed
   consent" in the doc.
7. **Write German first**, then en, fr, es, it, pt (pt-PT), nl, sv. Say what the
   grower can now do or what now works; no PR titles, code names, markup or
   URLs.
8. **Validate**: `python3 scripts/release_notes.py check`, then
   `PR_TITLE='<title>' PR_BODY='<body>' python3 scripts/release_notes.py pr-check --base origin/main --head HEAD`.
9. **Reverts and backports**: follow "Lifecycle rules" in the doc (revert
   deletes the fragment; a partial backport gets its own entry that the full
   entry lists in `replaces`).
10. **Release summaries** (`release-summaries/<summary-id>.toml`: `covers`,
   one to five `[[areas]]` with `label` and `text` in all languages) belong to
   the release flow, not to a feature PR. To correct one that has not reached
   production, add a new ID that lists the old one in `replaces` and delete the
   old file; never reuse an ID. See "Release summaries" in the doc. Merging,
   folding and the summary of a whole release follow the "Editorial
   release-note pass" in the `release-deploy` skill.
