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

[text.de]
summary = "Die Beetplanung warnt jetzt, wenn eine Pflanzenfamilie zu früh auf dasselbe Beet zurückkehrt."
details = """
Beim Planen einer Kultur siehst du sofort, ob die Fruchtfolge auf diesem Beet eingehalten wird."""

[text.en]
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
- **All seven languages** (de, en, fr, es, it, pt as European Portuguese, nl)
  are required, German first. Use the terms and forms of address in
  [`i18n-glossary.md`](./i18n-glossary.md) (*du*, *vous*, *tú*, *tu*, neutral
  pt-PT, *je*), as for UI text.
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

Check locally before pushing:

```bash
python3 scripts/release_notes.py check
PR_TITLE='feat(crops): …' PR_BODY="$(cat pr-body.md)" \
  python3 scripts/release_notes.py pr-check --base origin/main --head HEAD
```

## CI

The required `quality` job (`.github/workflows/ci.yml`) runs on every PR,
metadata-only ones included, and on pushes to `main`:

1. the unit tests in `tests/test_release_notes.py`;
2. `check` of every fragment (missing languages or fields, unknown fields,
   invalid categories, unsafe text or links, duplicate IDs, ambiguous
   replacements), listing every problem with its file;
3. on PRs, `pr-check` against the merge commit's base (`HEAD^1`): a
   release-triggering title without a new or updated fragment and without a
   no-note reason fails with instructions. Editing the PR description re-runs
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

`build` reads `release-notes/*.toml` and `backend/config/version.py` from the
Git objects of the given revision (default `HEAD`), never from the working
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
  "content_sha256": "<sha256 of the canonical entries and replaced map>",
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
  "replaced": {"older-entry-id": "2101-bed-rotation-warning"}
}
```

- `source.commit` is the identity of the build; `app_version` is informative
  only. A hotfix keeps the stable app version, so consumers must never use the
  version to decide whether there is something new.
- `entries` holds **every** valid fragment in the revision, sorted by `id`,
  not just this release's. A deploy that skips several repository releases
  still contains all their entries.
- `replaced` maps IDs that a present entry supersedes to that entry; those IDs
  are omitted from `entries`.
- `content_sha256` changes whenever any text changes, including translation
  corrections; the entry IDs do not.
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

## Synthetic example and tests

`tests/test_release_notes.py` builds throwaway Git repositories with fixed
author/committer names and dates, so their commit SHAs are reproducible. The
fixtures in `tests/fixtures/release_notes/` cover a highlighted feature with
details and link, an improvement and a fix used for revert, full backport and
partial backport scenarios. `expected-manifest.json` is the golden output of
the synthetic two-fragment example; the test rebuilds it after dirtying the
working tree and compares byte for byte.

```bash
python3 -m unittest discover -s tests -p test_release_notes.py
```
