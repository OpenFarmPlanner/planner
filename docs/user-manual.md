# User manual

The public user manual explains the grower workflows step by step, and in a
chapter of its own (`library-moderation`) how to moderate the crop library. It is part
of the public website, readable without an account, indexable, and searchable
in all eight languages. It extends the in-app help; it does not replace it.

| Language | Start page | Example chapter |
| --- | --- | --- |
| German (`x-default`) | `/handbuch` | `/handbuch/anbauflaechen` |
| English | `/en/manual` | `/en/manual/growing-areas` |
| French | `/fr/manuel` | `/fr/manuel/surfaces-de-culture` |
| Spanish | `/es/manual` | `/es/manual/superficies-de-cultivo` |
| Italian | `/it/manuale` | `/it/manuale/superfici-coltivate` |
| Portuguese | `/pt/manual` | `/pt/manual/areas-de-cultivo` |
| Dutch | `/nl/handleiding` | `/nl/handleiding/teeltoppervlakken` |
| Swedish | `/sv/handbok` | `/sv/handbok/odlingsytor` |

## Four help levels

Each level answers a different question. Do not repeat a longer level in a
shorter one.

| Level | Answers | Where |
| --- | --- | --- |
| Tooltip | What does this icon-only control do? | [Tooltip roles](ux-principles.md#tooltip-roles) |
| Global search and shortcut overview | How do I reach a function or setting, which keys and gestures exist? | Topbar magnifier, `Alt`/`Ctrl` + `K` and `?` ([keyboard architecture](keyboard-architecture.md)) |
| Page help (`?` next to the title) | What are the key concepts of this page? | `help` namespace; ends with a link to the matching manual chapter |
| Manual | How do I do the whole workflow, with examples? | This document |

The app links the manual from the menu at the top right (**Handbuch**, below
the app help), the app help dialog and every page help; an open moderator
invitation in the account settings links the moderation chapter, so it can be
read before accepting. The links open the chapter in the app's language
in a new tab, so reading never interrupts the work on the page. The public
topbar links the manual next to "About".

## Where the code lives

| Piece | File |
| --- | --- |
| Chapters, reading order, localized paths, page-help mapping | `frontend/src/manual/manualChapters.ts` |
| Chapter text, one Markdown file per language and chapter | `frontend/src/manual/content/<lang>/<chapter>.md` |
| Chapter titles and descriptions, page labels | `home` namespace, `manual.*` |
| Page (chapter list, search, pager) | `frontend/src/pages/public/ManualPage.tsx` |
| Markdown rendering | `frontend/src/manual/ManualMarkdown.tsx` |
| Anchors, `manual:` links, sections | `frontend/src/manual/manualMarkdown.ts` |
| Search index and ranking | `frontend/src/manual/manualSearch.ts` |
| Shortcut reference generated from the command definitions | `frontend/src/manual/ShortcutReference.tsx`, `frontend/src/commands/shortcutReference.ts` |
| Public page registration (routes, sitemap, hreflang, prerendering) | `frontend/src/seo/seoConfig.ts` |
| Tests | `frontend/src/manual/__tests__/`, `frontend/e2e/user-manual.spec.ts`, `frontend/e2e/public-page-prerendering.spec.ts` |

Every chapter in every language is a public page of the
[registry](seo-and-indexing.md#the-public-page-registry): it gets its own
prerendered HTML, canonical URL, hreflang alternates and sitemap entry. The
language switcher of the public pages leads to the same chapter in the other
language. Each chapter's Markdown is a separate build chunk, so a reader loads
only the chapter they open.

## Writing a chapter

- **One source.** The Markdown under `content/` is the only manual text. There
  is no PDF, wiki or second help system to keep in step.
- **German first**, then the other six languages, with the terms and forms of
  address of the [glossary](i18n-glossary.md). Quote UI labels exactly as the
  locale files spell them.
- **Same structure in every language.** No `#` heading (the page renders the
  chapter title as its only `h1`); every language has as many `##`/`###`
  headings as German. Headings become anchors: lower case, diacritics removed,
  everything else turned into `-` (`## Saisonale Zeiträume` →
  `#saisonale-zeitraume`). Renaming a heading changes its anchor, so update the
  links to it.
- **Links between chapters** are written as `manual:<chapter>` or
  `manual:<chapter>#<anchor>` with the anchor of the same language; the page
  turns them into the localized path. External links must be `https://` and
  open in a new tab.
- **Keys** are written as code (`` `Alt` + `V` ``); raw HTML is not rendered.
  A blockquote becomes an info box.
- **Shortcuts are never listed by hand.** The fenced block
  ```` ```ofp-shortcuts ```` renders the same lists as the in-app `?`
  overview from `commands/shortcutReference.ts`. Gestures without a key
  (touch, mouse) are described in prose or the gesture table.
- **Concise and current.** Short steps and examples; describe only what the
  product does today, including its limits and a Beta status. Screenshots are
  added only where text cannot explain a step, from synthetic or demo data,
  never from a real account.

## Release-aware publication

The manual is bundled into the frontend build. Production therefore serves
exactly the manual of the deployed release tag, staging the manual of the
staged tag; there is no separate manual release or publication step. A pull
request documents the behavior it ships, in the same pull request. Merged but
undeployed features thus never appear in the production manual, and the
manual never lags behind a deployed release.

## Keeping the manual current

A pull request that changes user-visible behavior, terminology, a workflow or
a shortcut updates in the same pull request:

- the affected manual chapters in all eight languages,
- the page help (`help` namespace) and the command metadata
  (`commands/shortcutReference.ts`, command labels), and
- their translations,

or says in its description why the manual stays unchanged
(`Manual: unchanged - <reason>`). Reviews check this like the release note.

## Search

The search field above the chapter list searches all chapters of the page's
language. It follows the [search rules](search.md): the same normalization
(case, diacritics), every term must occur (AND), and a term may occur inside a
word. Each `##`/`###` section is one entry. Ranking: a heading (for a chapter's
introduction: its title) with a word starting with a term, then a heading
containing the term mid-word, then a section text with a word-start match, then
other text matches; reading order breaks ties.
Results link to the section's anchor.

The prerendered page shows the search field before the app has loaded, and the
app then replaces the page. `frontend/src/startup/earlySearchField.ts` hands the
text typed by then, and the focus, to the new field (#3283).

The index is built in the browser from the same Markdown on the first query,
so it can never drift from the published text. `buildManualSearchIndex` and
`searchManual` are the index for every manual search; the app-wide search
(#2369) reuses them instead of building a second one.

## Tests

- `manualContent.test.ts`: every chapter exists in every language, the
  heading structure matches German, anchors are unique, every `manual:` link
  points to an existing chapter and section, the shortcut block is present,
  paths are distinct ASCII, every page help links to a chapter, and the search
  rules hold.
- `ManualMarkdown.test.tsx`: links, external links and anchors as rendered.
- `src/seo` tests and `npm run build`: the chapters pass the SEO guard, the
  sitemap lists them, and every language version is prerendered.
- `e2e/user-manual.spec.ts`: anonymous access from the public topbar, chapter
  navigation, cross-chapter links, deep links, search, language switching, the
  phone layout and keyboard access.
