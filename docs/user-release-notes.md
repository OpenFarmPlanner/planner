# User-facing release notes

Growers get short, localized explanations of useful product changes. The
source is one small file per change, written by whoever implements the change
(human, Codex or Claude) in the same PR. A build step turns the files of one
exact Git revision into a versioned JSON manifest for the Planner app (#2054)
and the Ops deployment handoff (#2055). The pattern follows
[Towncrier's news fragments](https://towncrier.readthedocs.io/en/stable/)
without adopting the package. Assembly is a plain Python script
(`scripts/release_notes.py`, standard library only): no AI, no GitHub request
and no paid service at build, deploy or page-load time.

`CHANGELOG.md` keeps its separate, technical purpose: python-semantic-release
generates it from commit messages for the GitHub release notes and developers.
Never copy user-facing note text into it or derive the notes from it; the
fragments are the only source of the text growers see.

## When a PR needs a note

The PR's Conventional Commit title is the classification, because it is also
what decides whether the squash merge creates a release:

| PR | What it supplies |
|---|---|
| `feat`, `fix`, `perf`, or any breaking change (`type!:` / `BREAKING CHANGE:`) | A new or updated fragment in `release-notes/`, **or** the line `Release note: none - <reason>` in the PR description. |
| `docs`, `refactor`, `test`, `chore`, `ci`, `build` | Nothing. Internal by definition; a fragment is still allowed if such a PR changes something growers notice. |
| The generated `chore(release): vX.Y.Z` PR on `automation/release` | Nothing. It changes version metadata only and passes unchanged. |
| A GitHub revert (`Revert "…"`) | Nothing. Reverting the original squash commit deletes its fragment. |

Use the no-note line only when a release-triggering change really has nothing
to tell growers, for example a fix for a change that never reached production,
an admin-only screen, or a follow-up that the existing entry already
describes. The reason must be at least 10 characters; `-`, `–`, `—` or `:` may
separate it. A PR that adds a fragment cannot also declare "none".

## Writing a fragment

Create `release-notes/<entry-id>.toml`. Use a new file per coherent change so
that parallel PRs never edit the same file. Recommended ID:
`<issue-number>-<short-slug>`, for example `2101-bed-rotation-warning`.

```toml
id = "2101-bed-rotation-warning"  # stable, lowercase words and hyphens, max. 80 characters
category = "new"                  # new | improved | fixed
highlight = true                  # worth an automatic highlight in the app
link = "/app/fields-beds"         # optional: where in the app to try it
# replaces = ["older-entry-id"]   # optional, see "Lifecycle" below
# audience = "moderators"         # optional, see "Audience" below
# legal = true                    # optional: privacy policy or terms change, see "Legal notices" below
# legal_document = "privacy"      # required with legal = true: privacy | terms
# consent_version = "2027-01-31"  # only for a change that needs renewed consent

[text.de]
title = "Fruchtfolge-Warnung bei der Beetplanung"  # optional: short title, max. 80 characters, all languages or none
summary = "Die Beetplanung warnt jetzt, wenn eine Pflanzenfamilie zu früh auf dasselbe Beet zurückkehrt."
details = """
Beim Planen einer Kultur siehst du sofort, ob die Fruchtfolge auf diesem Beet eingehalten wird."""

[text.en]
title = "Crop rotation warning during bed planning"
summary = "Bed planning now warns you when a plant family returns to the same bed too early."
details = """
When you plan a crop, you immediately see whether the crop rotation on that bed is kept."""

# … [text.fr], [text.es], [text.it], [text.pt], [text.nl]
```

Content rules:

- **Describe what a grower can now do or what now works**, in the grower's
  words. Not the PR title, not the implementation, not CI or refactoring.
  Several PRs that build one feature share one entry: edit the existing,
  not-yet-shipped fragment instead of adding another.
- **Swedish** (`sv`) is also supported for entries and summary areas. Include it for new notes. Older publications without Swedish text keep their original content and are shown in English to Swedish readers.
- **All seven languages** (de, en, fr, es, it, pt as European Portuguese, nl)
  are required, German first. Use the terms and forms of address in
  [`i18n-glossary.md`](./i18n-glossary.md) (*du*, *vous*, *tú*, *tu*, neutral
  pt-PT, *je*), as for UI text.
- `title`: optional, one line, at most 80 characters, given in every language
  or in none. When present, the app renders it as the bold entry heading above
  `summary`; avoid redundant "New:" prefixes when the category already conveys
  this. Omitting `title` keeps backward-compatible manifests and renders
  `summary` alone without duplication.
- `summary`: one line, at most 160 characters. `details`: optional, at most
  1200 characters, paragraphs separated by one blank line, and given in every
  language or in none.
- **Plain text only.** The validator rejects `<` and `>`, backticks, Markdown
  links, `{{…}}` placeholders, HTML entities, URLs and `javascript:`/`data:`
  schemes, control and invisible formatting characters (including bidi
  overrides), and text that is not Unicode NFC. Consumers must still render
  the text as text, never as HTML.
- `link` is an application path under `/app/` with an optional query and
  fragment (`/app/crops?view=seed-demand`, `/app/dashboard#help`). Schemes,
  hosts, `//` and `..` are rejected; the app resolves the user's language.
- `highlight` marks entries the app may surface prominently; keep it for
  changes most growers benefit from.
- Unknown fields are errors, so typos never pass silently. Publication state
  (shipped, seen, activated) never belongs in a fragment.

### Audience

Without `audience` an entry is for everyone. `audience = "moderators"` (the
only accepted value) marks an entry that only describes crop-library
moderation tools, for example bulk approval, undoing a rejection, reopening
rejected contributions, the moderation queue API or editing a crop species
from the library editor. The app shows such entries only to accounts with
crop-library moderator rights (`is_public_library_moderator`) and leaves them
out of every other account's history, unread count and overview; an account
that becomes a moderator later finds them in its history. An entry about what
contributors experience (a notification they receive, their own
contributions, a review that now happens before publication) stays visible to
everyone, even when moderators trigger it.

### Language-targeted entries

Use `languages = ["sv"]` (one or more supported base language codes: `de`, `en`,
`fr`, `es`, `it`, `pt`, `nl`, `sv`) for news that only concerns users of those
languages, for example announcing a newly added interface language.

- The automatic overview shows the entry only when the account's app language
  or one of the browser's preferred languages (`Accept-Language` /
  `navigator.languages`, including regional variants such as `sv-SE` or `sv-FI`)
  matches.
- The full history ("See all changes") still shows it to everyone. For accounts
  it does not concern, it does not raise the unread count and is not marked
  unread.
- `languages` cannot be combined with `legal = true` (a change to the content of
  the privacy policy or terms must reach everyone); `check` and the backend
  manifest validator reject unknown codes, empty lists, duplicates and
  `legal = true` with `languages`.
- The editorial pass and `release-gate` exclude language-specific entries from
  the summary count and required coverage. When a language-specific entry has
  `highlight = true`, matching accounts still see it alongside the release
  summary of the same publication (unless a summary explicitly covers it).

### Legal notices

A change to the text of the privacy policy or the terms of use must reach every
existing account, whatever the release summary says and whatever the
account's "Show updates automatically" setting is (#2868). The entry for such
a change declares both fields:

```toml
legal = true
legal_document = "privacy"   # or "terms"
```

- `legal = true` entries are **always treated as highlighted** (the manifest
  carries `highlight = true` whatever the fragment says), must be visible to
  everyone (`audience` and `languages` are rejected) and can only be **replaced by another
  `legal = true` entry**; `check` reports each violation with its file.
  `legal_document` names the document the entry's link opens; it is required
  with `legal = true` and not allowed without it. A PR that changes both
  documents adds one entry per document. Existing fragments stay valid.
- The `link` field keeps its `/app/` rule. The link to the policy comes from
  `legal_document` and the public-page registry in the app, never from the
  fragment.
- **CI.** `pr-check` compares the `legal.privacy.*` and `legal.terms.*` keys of
  every `frontend/src/i18n/locales/<lang>/home.json` (including the version
  stamp `legal.<document>.version`) between the PR's base and head. A change
  without an added or updated `legal = true` fragment for the same document
  fails with the changed keys and the fix, whatever the PR title says.
  In `legal.<document>.sections.languageVersions`, the list of available
  languages (`languages`) is stored separately from the sentence frame
  (`available`) and the prevailing-language rule (`content`): a PR that only
  appends or inserts valid plain language names in `languages` (leaving all
  existing entries, `available`, `content`, `title` and the version stamp
  unchanged) needs no `legal = true` entry. Any change to `available`,
  `content`, `title`, the version stamp or another legal section still does.
  The only other exception is a pure wording fix that changes no content: with
  `Release note: none - <reason>` it passes **as long as the version stamp of
  that document is unchanged**; a changed stamp always needs the fragment.
  Prefer the fragment: it costs one file and tells every account.
- **Whether renewed consent is needed stays a separate decision** per change,
  taken by the owner (see [Changes that need renewed consent](#changes-that-need-renewed-consent)).
  The overview only informs. Mention consent in the entry or a release summary
  **only when renewed consent is required**; otherwise leave it out (no "you do
  not need to accept again"). Record the consent decision in the PR or issue.
- Do not edit a legal entry that already reached production to change its
  content: write a new one. The overview shows an entry once per account, so a
  corrected text under the old ID would never reach the accounts that saw it.
  The one exception is a pure wording correction without any change of meaning
  (for example removing a consent remark that should not have been there): it
  may edit the shipped entry in place, under the same ID and without
  `replaces`, so accounts that already saw it are not shown it again.

### Changes that need renewed consent

For a document in `REQUIRED_DOCUMENTS` (`backend/accounts/consent.py`; today
only the terms) the change and the announcement are decided by the version
stamp (#2925):

| Change | Stamp and consent version | Consent page | What's New |
|---|---|---|---|
| Substantial change to the terms | both get the same new date | yes, with the entry's text | history only, never announced |
| Minor clarification of the terms | both unchanged | no | announced as above |
| Privacy policy | stamp may change | no | announced as above |

- **A new stamp always asks every user to accept again**, so give a new date
  only to a change that alters rights or duties. A minor clarification (clearer
  wording, a corrected reference, no change of rights or duties) keeps the old
  stamp and consent version.
- **One PR** changes `legal.terms.version` (all seven languages),
  `CURRENT_VERSIONS[DOCUMENT_TERMS]` to the same date and adds the legal entry
  with `consent_version = "<that date>"`. `consent_version` is a quoted
  `YYYY-MM-DD` date and needs `legal = true`.
- **The entry is the summary on the consent page.** The page shows its title,
  `summary` and `details` above the link, under "Version of <date>", for every
  version newer than the one the user accepted, newest first. Write it for
  someone deciding whether to accept: name each change in `details`, and keep
  it short. The next terms version also has to name two earlier changes; they
  are listed next to `CURRENT_VERSIONS`.
- **Corrections** that replace the entry (`replaces`) keep its
  `legal_document` and `consent_version`; `check` enforces it.
- **CI (`pr-check`)** compares only what the PR changes and fails when the
  date of the German stamp and the consent version do not change together to
  the same date, when both change without a `consent_version` entry for that
  date, or when an entry newly gets `consent_version` without such a new
  version (or for a document that is not required). Rewording a shipped
  consent entry stays possible; it announces nothing, so it does not count as
  the note for a further text change.

The label `2026-07-15` of the current terms consent version differs from their
stamp (17 July 2026). It stays: aligning it would ask everyone to accept again.

## Release summaries

The automatic overview answers "what changed, roughly, and in which areas?".
For a release, that answer is written once, as part of the release flow, in a
summary file next to the fragments: `release-summaries/<summary-id>.toml`. It
is a separate directory so that `release-notes/` keeps holding fragments only.
Nothing generates summaries in the app, at build time or at deploy time; a
release without a summary (a hotfix, a small release) keeps the overview of up
to three highlights. **One summary per release, covering only that release's
own entries.** The overview shows the summary of every deploy an account
missed, so the editorial pass never writes a combined summary across shipped
releases (no "unseen since v1.362.1" text): a release that shipped without a
summary stays without one, and its entries are reached through the highlights
or the history.

```toml
id = "release-1-361-0"                                   # stable, never reused
covers = ["2125-growing-area-import", "2497-planting-plan-import"]  # entry IDs it sums up
# replaces = ["release-1-361-0-draft"]                   # optional, see below

[[areas]]                                               # 1 to 5 areas, in display order
de = { label = "Import und Export", text = "Anbauflächen und Anbaupläne kannst du jetzt aus Tabellen importieren." }
en = { label = "Import and export", text = "You can now import growing areas and planting plans from spreadsheets." }
# … fr, es, it, pt, nl

[[areas]]
de = { label = "Hilfe", text = "Es gibt ein neues Handbuch und eine globale Suche." }
# …
```

- **ID.** Lowercase words and hyphens like entry IDs, never the ID of an entry.
  Recommended: `release-<version with hyphens>`. When one activation
  introduces several summaries (a deploy that skipped a release), the overview
  lists them newest first, ordering the IDs with digit runs compared as
  numbers, so this convention also puts the newest release first.
- **`covers`** lists the entries the summary sums up. Every ID must be an entry
  in the same revision that no other entry replaces (cover the replacing entry
  instead). The overview adds its closing sentence ("Dazu kommen viele
  kleinere Verbesserungen und Korrekturen.") only when the release has unread
  entries the summary does not cover.
- **`areas`**: one to five, in the order they are shown, each with a short
  `label` (one line, at most 40 characters) and one `text` sentence (one line,
  at most 160 characters) in all seven languages. The plain-text rules of
  fragments apply. The label is rendered bold, followed by a colon and the
  sentence; no category headings and no counts.
- **`replaces`.** A summary that has not reached production is corrected by a
  new file with a new ID that lists the old ID in `replaces` (delete the old
  file in the same change). Staging then shows only the correction, in the
  release section of the summary it replaces and without announcing it again;
  production, which never saw the old one, only ever receives the last one.
  Chains and double replacements are rejected as for entries; CI rejects a new
  summary that reuses a replaced ID.
- `check` reports missing languages, more than five areas, unsafe text,
  unknown or replaced covered IDs, duplicate or reused IDs and unknown fields,
  each with its file.

Check locally before pushing:

```bash
python3 scripts/release_notes.py check
PR_TITLE='feat(crops): …' PR_BODY="$(cat pr-body.md)" \
  python3 scripts/release_notes.py pr-check --base origin/main --head HEAD
```

## Editorial pass and release gate

Fragments are written one PR at a time, so nobody sees the whole set. Before
every regular release the agent that prepares it runs an editorial pass over
the entries production does not have yet and writes the release summary (steps:
the "Editorial release-note pass" in the
[`release-deploy` skill](../.claude/skills/release-deploy/SKILL.md)). The pass
comes before the release tag because the manifest is built from the exact tag
and production requires the commit verified on staging, so a text change after
the tag needs a new release. It is an ordinary PR that changes only
`release-notes/` and `release-summaries/`, runs under the preparing agent's
existing subscription, needs no approval of the texts (the owner sees the result
on staging) and adds no AI, secret or metered call to build, deploy or app.

**Unshipped entries.** The comparison base is what production runs, not the
previous release (several releases can lie between two production deploys):

```bash
python3 scripts/release_notes.py unshipped [--revision HEAD] [--base <revision>] [--json]
```

lists every fragment and summary of the candidate revision whose ID is not in
the base, split into the entries that stay visible, the ones a newer unshipped
entry replaces and the unshipped summaries. Without `--base` it reads the
version from `https://openfarmplanner.org/api/version/` and takes the tag
`vX.Y.Z`, or the highest `vX.Y.Z-hotfix.N` tag when one exists (a hotfix keeps
the app version and its backported entries count as shipped). If the version
cannot be read or the tag is not in the checkout, the command stops with a
message and never guesses; pass the verified live tag with `--base`. Entries
already in the base are never listed, so the pass leaves them unchanged; a
shipped entry that a shipped summary covers must not be added to `replaces`
(`check` rejects it).

**Gate.** `release-gate` applies the same lookup and is run by
`scripts/ci/release_pr.py prepare` in **Release** with `merge=true`, before the
version PR's auto-merge is enabled, and for a regenerated version PR whose
auto-merge is already enabled (it is disabled again when the gate fails). It
fails, naming the missing step and the uncovered IDs, when

- more than three user-visible unshipped entries exist and no unshipped
  release summary is present, or
- an unshipped entry with `highlight = true` is not in the `covers` of an
  unshipped summary.

Visible means shown to everyone (no `audience`) and not hidden by `replaces`.
`legal = true` entries are announced by the overview's own legal block, so the
gate neither counts them towards the three entries nor asks the summary to
cover them (it prints them as a notice); a summary may still cover one, and the
editorial pass needs no manual privacy area any more. Up to three entries need no summary. Visible entries without `highlight` that the summary
does not cover are only printed as a notice, so a late small fix does not block
the release. Pushes to main without `merge=true` and the protected hotfix
workflow are not gated; a hotfix without a summary falls back to its entries.

| Rule | Enforced by | Covered by the editorial pass |
|---|---|---|
| Valid fragments and summaries, all seven languages, 1-5 areas, covered IDs exist | CI `check` on every PR | writing the summary |
| A release-triggering PR has a note or a reason | CI `pr-check` | - |
| More than three visible unshipped entries have a summary | `release-gate` (release only) | writing it |
| Every unshipped highlight is covered (a `legal = true` entry is exempt) | `release-gate` (release only) | choosing `covers` |
| A privacy or terms text change has a `legal = true` entry | CI `pr-check` | - |
| A new terms stamp, consent version and `consent_version` entry belong together | CI `pr-check` | - |
| A `legal = true` entry is visible to everyone and only replaced by another one | CI `check` | never put one into `replaces` of an ordinary entry |
| One feature, one entry; no duplicates | no check | `replaces` |
| No intermediate state users never saw | no check | folding it into the feature entry |
| `link` leads to the place the text describes; `audience` and `highlight` fit | no check (only the path shape) | review of each entry |
| Areas ordered by relevance for growers | no check | writing the summary |

## CI

The required `quality` job (`.github/workflows/ci.yml`) runs on every PR,
metadata-only ones included, and on pushes to `main`:

1. the unit tests in `tests/test_release_notes.py`;
2. `check` of every fragment and release summary (missing languages or
   fields, unknown fields, invalid categories or audiences, unsafe text or
   links, duplicate or reused IDs, ambiguous replacements, more than five
   summary areas, covered IDs that are not shipped entries), listing every
   problem with its file;
3. on PRs, `pr-check` against the merge commit's base (`HEAD^1`): a
   release-triggering title without a new or updated fragment and without a
   no-note reason fails with instructions, and a changed privacy or terms text
   without a `legal = true` fragment fails naming the changed keys (see
   [Legal notices](#legal-notices)), as does a mismatch between stamp, consent
   version and `consent_version` (see
   [Changes that need renewed consent](#changes-that-need-renewed-consent)). Editing the PR description re-runs
   CI, so adding the reason is enough;
4. `build` of the exact commit twice and a byte comparison of both outputs.
   The manifest is part of the `quality-reports` artifact.

Merging only updates the prepared source. Nothing in the repository, the
manifest or CI marks an entry as shipped or published.

## Assembly from an exact revision

```bash
python3 scripts/release_notes.py build --revision v1.320.0 --output release-notes.json
make release-notes REVISION=v1.320.0-hotfix.1 OUTPUT=/path/release-notes.json
```

`build` reads `release-notes/*.toml`, `release-summaries/*.toml` and
`backend/config/version.py` from the Git objects of the given revision (default `HEAD`), never from the working
tree, current `main`, the highest version or the latest GitHub release. An
uncommitted edit therefore cannot leak into a deploy artifact, and a protected
hotfix tag yields exactly the fragments its reviewed backport contains. The
output has no timestamps, environment data or tag names and uses sorted keys,
so rebuilding the same commit produces byte-identical output. An invalid
fragment fails the build. The release PR allowlist in
`scripts/ci/release_pr.py` is unchanged: the manifest is a build artifact and
is never committed or carried by the version PR.

## Manifest contract (schema version 1)

```json
{
  "format": "openfarmplanner.user-release-notes",
  "schema_version": 1,
  "source": {"commit": "<40-hex commit>", "tree": "<40-hex tree>", "app_version": "1.320.0"},
  "languages": ["de", "en", "fr", "es", "it", "pt", "nl"],
  "content_sha256": "<sha256 of the canonical entries, replaced map and summaries>",
  "entries": [
    {
      "id": "2101-bed-rotation-warning",
      "category": "new",
      "highlight": true,
      "link": "/app/fields-beds",
      "replaces": [],
      "text": {"de": {"summary": "…", "details": "… or null"}, "…": {}}
    }
  ],
  "replaced": {"older-entry-id": "2101-bed-rotation-warning"},
  "summaries": [
    {
      "id": "release-1-361-0",
      "covers": ["2101-bed-rotation-warning"],
      "replaces": [],
      "areas": [{"de": {"label": "…", "text": "…"}, "…": {}}]
    }
  ]
}
```

- `source.commit` is the identity of the build; `app_version` is informative
  only. A hotfix keeps the stable app version, so consumers must never use the
  version to decide whether there is something new. The app shows it only as
  a label beside the activation date (see
  [What's New in the app](#whats-new-in-the-app)).
- `entries` holds **every** valid fragment in the revision, sorted by `id`,
  not just this release's. A deploy that skips several repository releases
  still contains all their entries.
- `replaced` maps IDs that a present entry supersedes to that entry; those IDs
  are omitted from `entries`.
- An entry carries `audience` only when its fragment sets it
  (`"moderators"`); a consumer must reject any other value.
- An entry carries `legal: true` and `legal_document` (`"privacy"` or
  `"terms"`) only for a legal notice, so manifests and hashes without one are
  unchanged. A consumer must reject one field without the other, an unknown
  document and a legal notice with an `audience`; `highlight` is `true` for it.
- A legal notice carries `consent_version` only when its fragment sets it; a
  consumer must reject it on any other entry or when it is not a `YYYY-MM-DD`
  date.
- `summaries` is optional and omitted when the revision has no summary file,
  so a manifest without summaries is byte-identical to one built before
  summaries existed (the golden `expected-manifest.json` still passes). It
  lists the summaries sorted by `id`, without the replaced ones; every
  `covers` ID is an entry of the same manifest.
- `content_sha256` is the SHA-256 of the canonical JSON (sorted keys, no
  spaces, UTF-8) of `{"entries", "replaced"}`, plus `"summaries"` when the
  manifest has that field. It changes whenever any text changes, including
  translation corrections; the entry IDs do not.
- A consumer must reject a manifest whose `format` it does not know or whose
  `schema_version` is higher than it supports. Adding optional fields is
  backward compatible; renaming or removing fields bumps `schema_version`.

### Planner and Ops responsibilities

- **Planner build (this document):** source fragments, validation, assembly
  for the exact revision.
- **Ops (#2055, Ops #53):** build the manifest from the exact checked-out
  release or hotfix tag while packaging the deploy candidate and keep it with
  that deployment. Only after successful production verification does Ops
  activate it, recording the activation (environment, commit, time) outside
  this repository.
- **Planner app (#2054):** reads only the activated manifest. Which entries a
  user has seen is user state in the app; "new" means "an ID the user has not
  seen", never "a higher version". Rollbacks therefore do not re-announce.
  The app side is described in [Activation in the app](#activation-in-the-app)
  and [What's New in the app](#whats-new-in-the-app).

## Lifecycle rules

- **Stable IDs.** An ID never changes and is never reused for a different
  change; translation corrections and wording fixes edit the text only. CI
  rejects a new fragment that reuses an ID listed in another entry's
  `replaces`.
- **One feature, several PRs.** Before the entry has shipped, edit the same
  fragment. After it has shipped, a material extension gets a new entry; it may
  list the old ID in `replaces` when the new text fully covers it.
- **Revert.** Reverting the squash commit deletes the fragment, so the entry
  disappears from later manifests. A partial revert edits the fragment so it
  stays true, or deletes it.
- **Withdrawn entry.** Delete the fragment (with "Release note: none" if the PR
  is release-triggering). If the change had already shipped and growers lose a
  capability, the PR that removes it writes a new entry instead.
- **Full backport.** The hotfix cherry-picks the source commit including its
  fragment. The hotfix manifest gets the entry even though the app version is
  unchanged, and the later regular release carries the same ID, so nobody sees
  it twice.
- **Partial backport.** When only part of a change is backported, its note
  must describe only that part. Add a dedicated fragment for the backported
  part on `main` (e.g. `…-date-fix`, category `fixed`) and list its ID in the
  full entry's `replaces`. The hotfix plan carries only that fragment's path;
  main's manifest shows the full entry and maps the backport ID to it. Users
  who saw the backport entry then see the full entry as one new item; others
  see only the full entry.

## Bootstrap and baseline

Collection starts with this mechanism (#2053); there is no backfill from
`CHANGELOG.md` or older releases. A revision without `release-notes/` builds a
valid empty manifest. All entries in the first manifest Ops activates were
therefore written after production's previous release and are genuinely new
there. From then on, the user's seen IDs (not a version comparison) are the
baseline.

In the app, an entry counts as new for an account only when its environment
first activated it **after the account was created** and the activation was
not a historical baseline (`--historical`, below). Existing accounts therefore
start from the first activation, newly registered accounts start at whatever is
already active, and the earlier history stays readable in the app without
being announced.

## Activation in the app

Planner never activates anything by itself: until an operator activates a
manifest, the What's New menu entry shows a quiet empty history and nothing is
announced. Activation is a management command on the deployed installation, so
it is reachable only with shell access to that host; there is no HTTP endpoint
and the admin shows the activations read-only.

```bash
python manage.py activate_release_notes \
  --manifest /path/release-notes.json \
  --environment production \
  --deployment-id <stable id of this deployment, e.g. the Ops run id> \
  --deployed-at 2026-12-03T10:15:00Z \
  --commit <40-hex SHA of the deployed commit> \
  [--historical] [--check]
```

| Check | Rejects with |
|---|---|
| Manifest: known `format`, `schema_version` 1, all seven languages, every entry field and `audience` value, plain text only (the same rules as fragments), `/app/` links only, `replaced` consistent, summaries with 1–5 complete areas, covered IDs present and no replaced summary left, `content_sha256` recomputed over `entries`, `replaced` and (when present) `summaries`, at most 5 MB | exit 3 |
| `--environment` equals the installation's `DEPLOYMENT_ENVIRONMENT` (staging activates only on staging, with its own database and account state) | exit 3 |
| `--commit` equals `source.commit`; when the backend runs from a Git checkout, its `HEAD` must equal it too; `source.app_version` equals the running version | exit 3 |
| `--deployed-at` has a UTC offset; `--deployment-id` matches `[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}` | exit 3 (argparse errors: exit 2) |
| The environment's active deployment started at or after `--deployed-at` | exit 4 (stale) |
| The same `--deployment-id` was activated with a different commit, content, time or baseline flag, or was already replaced by a later deployment | exit 4 (stale/conflict) |

On success the command prints one JSON line with `status` `activated`, or
`unchanged` when exactly this deployment is already active (a retry is a
no-op), or `valid` with `--check`, which validates without writing. Ordering
uses the deployment start time the operator states, never the app version,
tag names or commit dates: a rollback is a newer deployment of an older commit
and is accepted. One transaction locks the environment's feed row, stores the
publication, updates the entries and moves the active pointer, so concurrent
attempts are serialized and a failed attempt changes nothing.

Entries are kept per environment and entry ID. An entry missing from the newly
active manifest becomes unavailable: it leaves the automatic overview and the
unread count and stays in the history marked "no longer available"; an ID
listed in `replaced` is hidden instead. Deploying it again makes it available
with its original first-activation date, and accounts that saw it never see it
as new again. `--historical` marks the entries this activation introduces as
history only (an explicit baseline, for example for a first activation that
should announce nothing).

Release summaries are kept the same way (`ReleaseNoteSummary`): a summary
belongs to the publication that first activated it, a rollback makes it
unavailable (it leaves the history until a redeploy restores it in place) and
a redeploy or an unchanged-version hotfix never moves it. A summary that
replaces one already known in this environment takes over that summary's
publication, and the replaced one is hidden.

Ops (#2055) calls the command after a successful production verification,
with the manifest built from the exact deployed tag (`make release-notes`),
and treats exit 4 as "a newer deployment is already active", not as a failure
to retry.

## What's New in the app

- **Menu.** "Was ist neu?" sits in the App group of the existing topbar menu
  (desktop and compact layouts). While the account has unread entries, the
  menu button carries a small dot (on the compact layout only when no
  notification count is shown) and the entry a "Neu" marker.
- **History.** A dialog titled "Was ist neu?" lists every active or retained
  entry as a compact activity feed with one section per publication that first
  activated it, newest first, and within it by New / Improved / Fixed, in the
  active UI language. Each section uses the localized activation date as the
  primary heading with the short version (`v1.8.0`) as a secondary label; when
  two headings would read alike (an unchanged-version hotfix on the same day),
  both also show the time, with seconds if they share the minute, and are
  numbered in activation order ("(1)", "(2)") if they share even the second.
  Sections are keyed by the publication's identity, never by version or date,
  so identical versions and same-day publications stay separate. Highlighted
  entries stand out above divider-separated compact rows; entries with an
  optional localized `title` render it bold above `summary`, while older
  untitled entries render `summary` alone. Unread entries carry a subtle green
  dot with an accessible text equivalent (no extra tab stop). Entries with
  details expand inline via a compact chevron button; destination links use
  localized route names (visible inline for highlights and detail-less entries,
  and inside expanded details for routine entries with details). Highlighted
  new entries targeting a route currently marked Beta in `mainNavigation.ts`
  show a small Beta label only while that route remains in Beta. Opening the
  history acknowledges exactly the unread entries of that fetched snapshot;
  content activated afterwards stays unread.
- **Release attribution.** The version is the activated manifest's
  `source.app_version` and the date the activation in this environment
  (`ReleaseNotePublication.activated_at`), never a build, merge or tag time or
  an assumed next version. An entry always belongs to the publication that
  first activated it: a rollback, an identical redeploy or a later release
  changes at most its availability marker, never its section, version or
  date, and a rejected stale activation or a `--check` adds nothing.
- **Legal notices.** Every available `legal = true` entry of a publication
  activated after the account was created (not a baseline) that no
  automatic overview has shown to this account yet appears in the overview as
  its own block "Rechtliche Änderungen", above the release summary or the
  highlights, grouped by document (privacy policy before terms) without an upper
  limit. Each document appears once with its name, a short list of its unseen
  changes (newest first) and one link "Datenschutzerklärung lesen" /
  "Nutzungsbedingungen lesen" (all supported languages) to that document in the UI
  language, from `usePublicPagePath` and never from the fragment; the link
  opens in a new tab, so the overview, the history and unsaved work stay as
  they are. The history entries stay individual and each shows the same link. Notices open an
  overview on their own when nothing else is due, and they appear **even when
  "Show updates automatically" is off**: the overview then holds only this
  block, never the summary or highlights, and turning the setting on later
  still offers the summary missed meanwhile. The single claim, safe points and
  "once per app opening" are unchanged; a block that is not at a safe point
  waits for the next opening. Shown notices are recorded in
  `whats_new_legal_shown`, apart from `whats_new_seen`: opening the history
  marks a notice read but does not remove it from the next overview, and
  showing the overview leaves it unread in the history until the history is
  opened. A legal notice is never one of the three highlights, never needs a
  summary area and never counts towards the closing sentence or the "N more
  updates" label. The overview only informs.
- **Notices that need consent** (`consent_version`, document in
  `REQUIRED_DOCUMENTS`) are never in the overview, never open one and never
  count as unread, whether the user accepted before or after the activation.
  The history lists them with their link.
- **Consent page.** `GET /api/auth/consent/changes/?language=` returns, per
  document the signed-in user still has to accept, the `id`, `version`,
  `title`, `summary` and `details` of the activated consent notices newer than
  the accepted version (all of them without a recorded acceptance), newest
  first. The page renders them above the link to the full text. Without any,
  for example before the activation, or when the request fails, the page is
  unchanged; accepting and signing out never wait for it.
- **Audience.** Entries with `audience = "moderators"` exist only for accounts
  with crop-library moderator rights; for every other account they are left
  out of the history, the unread count, the menu indicator and the overview,
  and they never count towards a summary's closing sentence.
- **Release summaries in the overview.** The overview lists the summary of
  every due release, newest first, at most three, each list item being the
  areas in the stored order and the UI language (bold label with a colon, then
  the sentence). When more than one release is represented, each section has
  its own heading "Version 1.9.0 · 4. Dezember 2026" (the highlight overview's
  per-publication pattern); a single summary has no heading because the line
  under the title already names it. The closing sentence appears once, at the
  end, when any represented release has unread entries its summary does not
  cover. Buttons "Schließen" and "Alle Änderungen ansehen" (no count; it keeps
  the initial focus) and the title are unchanged, and the legal block stays
  above all summaries. A summary is due when its publication is new for the
  account (not a baseline, activated after the account was created and after
  the last overview), it was never shown to the account (nor one it replaces),
  and at least one covered entry is still unread. So an account that saw the
  previous overview gets only the new summary, an account that missed two
  deploys gets both, and a summary whose covered entries were all read in the
  history is left out. With more than three due summaries the newest three are
  shown; the older ones stay in the history behind "Alle Änderungen ansehen"
  and never open a later overview. The claim records every shown summary in
  `whats_new_summaries_shown`. Highlights of a newer publication without a
  summary keep appearing beside the summaries (at most three, each publication
  under its own heading, newest first, recorded as the highlight overview
  below does); highlights a presented or due summary covers, and those of a
  publication that has a due summary, are left out. Showing
  summaries marks nothing as read: the covered entries stay unread until the
  history is opened. Safe points, the "Show updates automatically" setting and
  the single claim are the same as below. There is no waiting period between
  overviews: each publication with new content opens at most one, however
  recently the previous one was shown.
- **Release summary in the history.** Each history section shows its
  summaries first, under a small "Auf einen Blick" heading, so a summary can
  be read again (for example after the overview was dismissed).
- **Automatic overview.** After sign-in or a restored session, once per app
  opening, the app may show one dialog titled "OpenFarmPlanner wurde
  aktualisiert" with release summaries (above) or at most three highlights (`highlight = true`, newest
  activation first). A secondary line below the title names the represented
  version and publication date ("Version 1.8.0 · 4. Dezember 2026"). When the
  highlights come from several missed publications, the line lists each
  version once in publication order, never as a range, because hotfixes keep
  their version and a rollback can go back ("Versionen 1.8.0 und 1.9.0 ·
  1.–4. Dezember 2026"), and the highlights are grouped under their own
  publication's version and date, so earlier highlights are never attributed
  to the latest update. When additional unread available entries remain after
  the claim across eligible publications (the post-claim `status.unread`
  returned by the summary endpoint, including omitted highlights and ordinary
  improvements/fixes), the existing Read more button shows that localized
  count (e.g. "12 weitere Neuerungen ansehen" / "See 12 more updates"); when
  zero remain, it keeps the unnumbered Read more label. It appears only when an
  unread highlight (or release summary) was activated after the last overview
  and after the account was created, the account has "Show updates automatically" on, a
  project is open outside onboarding/setup prompts, and the page is at a safe
  point: no unsaved edits (anything using `useNavigationBlocker` or
  `useBeforeUnloadProtection`), no pressed pointer or drag, no open dialog,
  menu or grid cell edit and no typing. If it is not safe at that moment, it
  waits for the next app opening; a status refresh later in the session never
  opens it. The claim is a single locked request, so parallel tabs and devices
  show it at most once. It records only the shown entries; omitted highlights
  stay unread in the history and can fill a later overview, but never trigger
  one alone.
- **Account state** lives on `UserProjectSettings` (`whats_new_seen`,
  `whats_new_summarized`, `whats_new_summaries_shown`, `whats_new_legal_shown`,
  `whats_new_summary_at`, `whats_new_auto_show`), so it
  follows the account across projects, devices and tabs (tabs reconcile on
  focus, visibility and a `BroadcastChannel` message after each write), and
  resetting hints does not touch it. Language switches and translation
  corrections change no state. A failed status or history request leaves the
  app usable; the history dialog then shows the error with a retry.
- **API** (session-authenticated, `account` must be the signed-in user):
  `GET /api/auth/account/whats-new/status/?account=`,
  `GET /api/auth/account/whats-new/?account=&language=`,
  `POST /api/auth/account/whats-new/` with `{"event": "seen", "entries": [...]}`
  or `{"event": "auto_show", "enabled": bool}`, and
  `POST /api/auth/account/whats-new/summary/` (the claim; the body carries
  `legal: true` from a client that renders the legal block, and an older
  client without it never claims legal notices, so a browser tab running a
  bundle from before the deploy cannot discard them unseen). GET requests never
  write; responses are never cached by the service worker. Each history
  section in `releases` and each publication in the claim's `releases`
  (the represented ones, newest first) carries `id` (the publication's
  identity), `version` and `date` (ISO activation time); every entry carries
  `release`, the `id` of the publication that first activated it. Each
  history section also carries `summaries` (`id`, `release`, `areas` in the
  requested language). The claim carries `summaries`: empty for a highlight
  overview, otherwise up to three items (newest first) with `id`, `release`,
  `areas` in all seven languages and `more` (closing sentence), with `entries`
  empty and `releases` naming the summaries' publications, newest first. The
  claim body's `summaries: true` says the client renders the list; a client
  without it (a tab running a bundle from before the deploy) gets and records
  the newest summary only. Deprecated: `summary` (the first item of
  `summaries`, or `null`; a client without the request flag also gets no highlights beside it) and that request flag stay until no bundle that lacks
  them is served, i.e. one full release cycle after the release that
  introduced `summaries` reached production. `legal` lists the notices of the legal block (every
  language, newest first, empty when there are none), and every entry carries
  `legal` (`"privacy"`, `"terms"` or `null`); `releases` names only the
  publications of the summary or highlights. The dates
  are formatted in the UI language on the client, so a language switch
  changes no state.

### Reproducing the cases without production data

- **Backend tests** (`backend/accounts/tests/test_whats_new.py`) run a
  synthetic timeline with mocked clocks: exact identity, unchanged-version
  hotfix, stale and conflicting activations, retries, rollback and redeploy,
  replacement, baseline, an overview shown the day before not delaying the next one, two accounts, opt-out,
  another environment's rows, the release attribution of every case (single
  and several missed publications, same-day hotfix with the same version,
  rollback and redeploy) and the query counts of the history and the claim;
  `WhatsNewSummaryApiTest` covers release summaries (order, languages,
  closing sentence, two and four missed releases, an already presented one,
  partly and fully read history, rollback, redeploy, hotfix, replacement) and moderator-only entries; `WhatsNewLegalNoticeApiTest` covers
  the legal block (a notice the summary ignores, two missed deploys, the
  opt-out with only the block, shown once across clients, history before the
  overview, baselines and new accounts, rollback and replacement, stale
  clients and the query counts).
- **Browser** (`frontend/e2e/whats-new.spec.ts`) uses the debug-only E2E
  fixture (`whats_new_publish` with an optional synthetic `version`, which the
  manifest and the simulated running release share, optional `summaries`
  (`key`, `covers`, `areas`), an entry `audience` and an entry
  `legal` (`"privacy"` or `"terms"`) with an optional `consent_version`, and
  `outdate_terms_consent`; only with `DEBUG=True` and `E2E_TEST_TOKEN`) with two accounts and two
  browser contexts. It covers the title and metadata line of a single update,
  an unchanged-version hotfix in its own section, one overview for two missed
  publications, a language switch, rollback, redeploy, a new version and the
  legal block (with and without the opt-out, links in de, en and nl) and four
  missed summaries (three shown under the legal block at 375x800, 800x375 and
  1440x900, the oldest in the history, only the newest after the next deploy).
- **Manually on a local or throwaway database:** build a manifest from a
  local commit (`python3 scripts/release_notes.py build --revision HEAD
  --output /tmp/notes.json`), make sure `config/version.py` of the running
  backend matches its `app_version`, and activate it with
  `--environment development --commit "$(git rev-parse HEAD)"` and an
  increasing `--deployed-at`. To see the overview again for the same
  publication, clear `whats_new_summary_at` and the shown ids of your own local
  account in the Django shell. Never do this on production data. Check that the overview's
  line and the history headings show the running version and the date of the
  activation (not of the commit), that a second activation of the same
  version gets its own section, and that switching the UI language reformats
  the dates without reopening the overview.

## Synthetic example and tests

`tests/test_release_notes.py` builds throwaway Git repositories with fixed
author/committer names and dates, so their commit SHAs are reproducible. The
fixtures in `tests/fixtures/release_notes/` cover a highlighted feature with
details and link, an improvement and a fix used for revert, full backport and
partial backport scenarios. `expected-manifest.json` is the golden output of
the synthetic two-fragment example; the test rebuilds it after dirtying the
working tree and compares byte for byte. `summary-release-1-2-0.toml` and
`expected-manifest-with-summary.json` do the same with a release summary, and
`privacy-policy-update.toml` and `expected-manifest-with-legal.json` with a
legal notice; the backend tests parse all golden manifests, so producer and
consumer agree on the content hash.

```bash
python3 -m unittest discover -s tests -p test_release_notes.py
```
