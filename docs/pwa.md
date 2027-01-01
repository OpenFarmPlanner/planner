# Progressive Web App

OpenFarmPlanner ships a deliberately small PWA layer: the app is
**installable**, and repeat visits start faster because the build assets come
from a local cache instead of the network.

It is **not** an offline mode. No project data is cached, and an offline
session cannot read or write planning data. The
[connection indicator](#connection-indicator) exists so users are told that
directly rather than discovering it through a failing save.

## Build Tooling

| | |
| --- | --- |
| Build tool | **Vite 8** (`frontend/vite.config.ts`) |
| Package manager | **npm** (`package-lock.json`; see [Backend Rules](../CLAUDE.md) for the backend's PDM) |
| Node.js | **22 LTS** — CI pins `lts/*` (`.github/workflows/ci.yml`) and `'22'` (`frontend-build.yml`); the README's floor is Node 22.22.2 (or 24.15) with npm 10. `engines` in `frontend/package.json` repeats the strictest range among the dependencies, currently that of `jsdom` 31 |
| PWA plugin | `vite-plugin-pwa` in `generateSW` mode, wrapping Workbox |
| TypeScript | **7** — installed as `@typescript/native` (`npm:typescript@7.x`); its `tsc` owns `node_modules/.bin/tsc`, so `npm run build` (`tsc -b`) and `npx tsc -b` type-check with TypeScript 7. See [TypeScript 6 side by side](#typescript-6-side-by-side). |

There is no Webpack anywhere in the repository.

### TypeScript 6 side by side

TypeScript 7 no longer ships the classic JavaScript compiler API
(`ts.createSourceFile`, `ts.ScriptTarget`, …): its `typescript` entry point
exports only the version, and its API lives in `typescript/ast` and
`typescript/sync`. typescript-eslint (whose 8.x line declares
`typescript <6.1.0` and refuses to load on 7), madge and Stryker's
TypeScript checker still `require('typescript')` for that classic API.
`frontend/package.json` therefore follows the side-by-side layout
typescript-eslint documents for TypeScript 7:

- `"@typescript/native": "npm:typescript@~7.x"` — the compiler that builds
  and type-checks the app.
- `"typescript": "npm:@typescript/typescript6@~6.0.x"` — Microsoft's
  TypeScript 6 compatibility package. It re-exports the classic TypeScript 6
  API (from its own dependency `@typescript/old`, which is `typescript@6`)
  for the tools above and installs a `tsc6` command.

**Which `tsc` runs.** `@typescript/native` and `@typescript/old` both declare
a `tsc` bin. npm links bins in a fixed order (shallowest first, then by
path) and never overwrites a link another package already claimed, so
`node_modules/@typescript/native` (sorted before `@typescript/old`) owns
`node_modules/.bin/tsc`. This was deterministic across fresh installs, an
in-place upgrade from TypeScript 5.9 and a revert. `npx tsc --version` must
print 7.x; `npx tsc6` runs TypeScript 6 when a comparison is needed.

**Editors.** The only `tsserver` installed is TypeScript 6
(`node_modules/.bin/tsserver`, from `@typescript/old`), and
`node_modules/typescript/lib` holds only the compatibility shim, so an
editor's "workspace TypeScript version" is not TypeScript 7. Editor
diagnostics can differ from `tsc -b`, which is authoritative.

**Lint.** ESLint parses with the TypeScript 6 parser; the configuration
enables no type-aware rules, so no rule depends on which checker is
installed. `@typescript-eslint/typescript-estree` already declares an
optional `@typescript/native` peer for its experimental TypeScript 7 type
backend, so this alias name may stay even after typescript-eslint supports
TypeScript 7.

**Install.** The committed `frontend/.npmrc` (`legacy-peer-deps=true`) is
required: install from `frontend/` so npm reads it. madge declares an
optional `typescript ^5.4.4` peer that the TypeScript 6 package does not
satisfy, and other dependencies already had conflicting peers (for example
`@babel/core`); without the `.npmrc`, `npm install` stops with `ERESOLVE`, and
`npm ci` already failed on `main` before this layout. Do not narrow madge's
peer with an `overrides` entry: a nested override applies to madge's whole
subtree, so regenerating the lockfile dedupes the `typescript@5.9` copies of
madge's own dependencies onto the root package and `npm ci` then fails until a
second `npm install`.

**Updates.** Dependabot skips manifest entries whose version starts with
`npm:` (dependabot-core's npm file parser; aliased packages are a known
gap), so neither alias gets version-update PRs: bump `@typescript/native`
(and, when needed, `@typescript/typescript6`) by hand with
`npm install -D "@typescript/native@npm:typescript@~7.x"`. The
`.github/dependabot.yml` `ignore` entry for `typescript` semver-major keeps
Dependabot from proposing TypeScript 7 for the `typescript` key again.

Code of our own that needs the TypeScript AST uses the TypeScript 7 API
(`@typescript/native/ast` and `@typescript/native/sync`), as the translation
key scanner in `src/__tests__/i18nKeyUsage.test.ts` does.

**Undoing the layout** once typescript-eslint, madge and Stryker support
TypeScript 7:

1. Point `typescript` at TypeScript 7 (`"typescript": "~7.x"`) and drop the
   `@typescript/native` alias (or keep it only if typescript-eslint's native
   backend still wants it).
2. Change the scanner's imports from `@typescript/native/ast` and
   `@typescript/native/sync` to `typescript/ast` and `typescript/sync`.
3. Remove the `typescript` `ignore` entry in `.github/dependabot.yml`.
4. Update the madge skipped specifiers in
   [quality-baseline.md](./quality-baseline.md) (`typescript/ast` and
   `typescript/sync` replace the `@typescript/native/*` entries).
5. Drop the `tsc6` hint and this section, and check that `npx tsc --version`
   prints 7.x.

## What is cached

The service worker is generated into `dist/sw.js` at build time and precaches
the fingerprinted build output only:

```
assets/**/*.{js,css,woff,woff2}   the app's own chunks, styles and fonts
favicon.png                        plus the manifest and its three icons
```

Roughly 353 entries (~11.0 MB uncompressed, ~3.6 MB gzip over the wire;
measured on the `#841` production build, up from 277 entries / ~3.56 MB gzip on
`7c9d06a` because route and layout splitting emits smaller shared chunks).
The files are content-hashed and therefore immutable, which is what makes
precaching them safe: a new deploy emits new filenames, and
`cleanupOutdatedCaches` drops the previous generation.

Route-level lazy loading (`RootLayout` and split Growing Areas
list/mobile/graphic views plus `GrowingAreaImportDialog`) reduces the initial
JavaScript downloaded and parsed on first visit (for example, `index.html` and
public pages preload ~367 kB gzip instead of ~446 kB gzip, and `FieldsBedsPage`
no longer bundles list and graphic views together). Because `globPatterns`
still covers all built assets, the service worker continues to precache the
remaining lazy chunks in the background during install; narrowing that
precache would be a separate policy decision.

The production build limits each minified entry chunk to 1,500,000 bytes
(1.5 MB), leaving room below Workbox's per-file ceiling of 2,097,152 bytes
(2 MiB). Workbox fails the build when a file matched by its precache globs
exceeds that ceiling. The build also checks the web manifest and its icons,
which the PWA plugin adds separately. Both checks count uncompressed bytes.

MUI X DataGrid and its internal packages share a vendor chunk. Table routes
load it when needed. The service worker precaches it with the other chunks.

## What is deliberately *not* cached

### API responses — and the rule any future change must follow

The app's short-lived response cache lives in memory only and is unrelated to
the service worker; see "In-memory API response cache" in
`docs/architecture-overview.md`.

Everything under the API prefix is pinned to Workbox's `NetworkOnly`
strategy. Nothing routes API traffic into a cache today, so that rule is
belt-and-braces; it is written down because of what would otherwise have to
be rediscovered:

> **API requests are scoped by the multi-tenancy headers `X-Project-Id` and
> `X-Season-Id`** (`frontend/src/api/httpClient.ts`). The URL alone does not
> identify a response. Any future API caching **MUST** fold those headers
> into the cache key.

Caching an API response by URL would let one project's or season's data be
served to another — a cross-tenant leak — and would hand users stale planning
figures with no signal that they are stale. Between a plan that is slow and a
plan that is quietly wrong, this app takes slow.

A deploy refusal (`503` with `Cache-Control: no-store`, see
[maintenance-mode.md](./maintenance-mode.md)) is never cached either.

The same applies to anything that would need a per-user cache key: the
authenticated session is a cookie, and a shared cache does not know about it.

### HTML documents

No HTML is precached and there is no `navigateFallback`, so every navigation
goes to the network. Two reasons:

- `postbuild` (`build/prerender.ts`) rewrites `dist/index.html` and the
  prerendered public routes *after* Vite emits them, so a precache entry
  captured during the build would carry the wrong revision.
- The authenticated shell is served through the reverse proxy's SPA-fallback
  rewriting. A cached document would pin a user to one deploy's markup until
  the cache was cleared.

### Landing-page imagery

`public/landing/**` (hero image, demo screenshots) is several megabytes of
WebP for a page an installed app never starts on. Precaching it would cost
exactly the startup time this is meant to save.

## Manifest

Generated by the plugin into `dist/manifest.json` from the `manifest` block in
`vite.config.ts`:

| Field | Value | Why |
| --- | --- | --- |
| `name` / `short_name` | `OpenFarmPlanner` / `OFP` | |
| `display` | `standalone` | |
| `start_url` | `<base>/app/dashboard` | The installed app is the authenticated planner, not the public landing page. `/app` only redirects here. |
| `theme_color` | `palette.primary.main` | |
| `background_color` | `palette.surface.rootBackground` | |
| `scope` | the configured base path | Honours `VITE_BASE_PATH` sub-path deployments. |

Both colours come from `frontend/src/brandColors.ts`, which `theme.ts` also
reads — the manifest is generated in Node, where the MUI theme cannot be
imported, and the two must not drift.

### Icons

`public/icons/` holds three PNGs derived from the existing brand mark
(`public/favicon.png`), not placeholders: 192×192 and 512×512 `any` variants
(the flat favicon, background included, inset slightly), plus a 512×512
`maskable` variant. The `any` variants just shrink the flat favicon onto a
transparent canvas; the `maskable` one is generated differently, because
Android's adaptive-icon mask can crop it down to a circle inscribed in the
canvas — shrinking the *whole* flat favicon (rounded corners, background and
all) the same way would leave the actual motif tiny, floating in a sea of
background. Instead `generatePwaIcons.ts` chroma-keys the motif out of the
flat favicon in-browser (Canvas 2D, no image-processing dependency added)
and redraws it full-bleed on its own background colour at 85% of the
canvas — checked against both a circular and a squircle mask with no
clipping of the roof peak, leaf tips, or field lines. iOS ignores manifest
icons for "Add to Home Screen", so `pwa-192x192.png` is also linked as
`apple-touch-icon` in `index.html`.

The brand mark and every icon derived from it are excluded from the AGPL-3.0
and listed in [`TRADEMARKS.md`](../TRADEMARKS.md); add any new derived icon
to that list.

Regenerate them after a brand change with:

```bash
cd frontend && node --experimental-strip-types build/generatePwaIcons.ts
```

This is not part of the build. The icons are committed, reviewed assets, and
a build step that rewrote them silently would ship an unreviewed brand change.

## Registration

`src/pwa/registerServiceWorker.ts`, called from `main.tsx`. It registers on
`load` (so it does not compete with the app's own startup requests), only in
production builds (`npm run dev` ships no worker), and swallows failures —
installability and asset caching are progressive enhancements that must never
keep the app from booting.

`registerType: 'autoUpdate'` means a new deploy's worker takes over on the
next load. Open tabs still hit the existing chunk-load recovery path
(`RuntimeErrorState variant="applicationUpdated"`). That path's `reloadPage`
(`src/runtime/chunkLoadErrors.ts`) now also unregisters every service worker
on this origin before reloading: `clientsClaim`/`skipWaiting` mean an *older*
worker can take over immediately and keep serving its own precached, now
mismatched, assets on every reload, so a plain reload alone would not recover
from that worker itself being the stale part.

## New version after a deploy

Open tabs keep running the build they loaded. The
[deploy announcement](./realtime-updates.md#deploy-announcement) (#2653, #3155)
warns them before a deploy and brings them to the new version afterwards,
without caching anything: the announcement is read from
`GET /api/deploy-announcement/` (`NetworkOnly` like all API calls) and the
socket.

Banner (`src/deployAnnouncement/`, rendered by `RootLayout` right under the
topbar): a countdown in whole minutes including the expected lock duration, then
"is being updated" with the remaining minutes and a thin decorative bar (no
percentage, `aria-hidden="true"`), switching to "taking a little longer than
usual" with the bar hidden once the expected duration has elapsed, and finally
"has been updated. You can save again." with a reload button. It sits in the
page flow, so on phones it pushes content down instead of covering controls,
and it never blocks. Screen readers hear each state once (including "longer
than expected"), through a separate `role="status"` region; the visible text
changes every minute but is not a live region.

**How "the update is finished" is detected.** Every answer carries the running
backend `version`, `maintenance_locked`, `expected_duration_seconds` and
`update_remaining_seconds` (server-computed seconds, so device clocks never
matter). While `maintenance_locked` is `true`, the tab stays in the updating
state even if the server already answers with a new version, the announcement
expired, or there was no announcement. Only when the lock is gone **and** the
server version differs from `import.meta.env.CLIENT_RELEASE` does the banner
offer **Neu laden** and allow automatic reloads. This is checked on every
answer (socket event, mount, reconnect, the 5-second poll during the update,
a tab becoming visible, or after a refused write). A missing
`maintenance_locked` field (older backend after rollback) counts as unlocked.
A build that does not know its own version (a development checkout, `unknown`)
cannot compare; it takes the end of an active update as the signal instead.

When a form, dialog, inline grid editor or snackbar displays a write-lock
refusal (`common:errors.maintenanceSave`), it switches automatically to a
non-error message ("You can save now.") once the lock ends, without saving
automatically or losing input. While a known update runs, safe reads failing
with 502/503/504 keep retrying automatically and the banner shows
`common:errors.loadingAfterUpdate` until the backend answers again.

Once the update is detected:

| Tab | Behaviour |
| --- | --- |
| Visible | Never reloads under the user. The next in-app page change (a link or Back/Forward, not a redirect by the app, not a change of query only) reloads the document on the requested URL, so the new version opens on the page the user asked for. Until then the banner offers **Neu laden**. |
| Hidden (background) | Reloads at once if it holds no unsaved work, open dialog or menu, active edit or typed text (`isSafeBackgroundReloadPoint()` in `whatsNew/safeOpeningPoint.ts`, which shares its checks with `isSafeAppOpeningPoint()`, the visible-tab variant). A visible tab that becomes hidden while still idle reloads then. |
| Unsaved work | No tab reloads by itself, hidden or not; the reload button stays. The existing leave-page prompt keeps working. After saving, a visible tab follows the visible row above. |

Every reload goes through `reloadPage()` in `runtime/chunkLoadErrors.ts`, which
unregisters stale service workers first. An automatic reload happens **once per
server version** (`sessionStorage`, `deployAnnouncement/deployReloadGuard.ts`),
so a stale cache cannot loop; the user's own click on the button is never
guarded. Writes are never replayed: a refused save keeps its input as described in
[maintenance-mode.md](./maintenance-mode.md#what-the-app-shows).

## Connection indicator

`src/pwa/ConnectionStatusIndicator.tsx`, fed by `useOnlineStatus`
(`navigator.onLine` through `useSyncExternalStore`).

- **Full topbar** — not rendered here; the always-visible icon in the trailing
  status cluster was removed as noise once online (it only ever needs to say
  something when the connection is actually lost).
- **Compact topbar** — rendered only while offline, via `hideWhenOnline`. That
  topbar already folded the notification bell into the "Mehr" menu for space,
  so a permanent status icon does not fit; the offline state is when it earns
  its place.

It reports the browser's *link* state, not backend reachability. The wording
is about the connection, never about the server.

## Install button

`src/pwa/InstallAppButton.tsx`, fed by `usePwaInstall`. Rendered on the
landing page's hero below the account actions, signed in or out, as a more
visible install affordance than the browser's own (easy to miss) UI.

It is offered on **phones and tablets only**, whatever the window width
(`isPhoneOrTablet`, `src/pwa/devicePlatform.ts`): an Android, iPhone or iPad
user agent; iPadOS with its Mac user agent (more than one touch point); or a
Linux desktop user agent, which large Android tablets send, when the primary
pointer is also coarse. A touchscreen laptop keeps a fine primary pointer and
counts as desktop, as do Windows and ChromeOS devices. Known limit: an Android
tablet that asks for the desktop site while a mouse or trackpad is its primary
pointer gets no button. Desktop Chrome and Edge have their own address-bar
install icon.

The hook returns one `mode`:

- **`unavailable`** — already running installed (`display-mode: standalone`,
  or `navigator.standalone` on iOS), or nothing to offer. Renders nothing.
- **`native`** (Chrome/Edge/Samsung Internet) — the browser offered the
  installation with `beforeinstallprompt`. The button calls `event.prompt()`;
  an event can be used once.
- **`manual-firefox-android`** / **`manual-ios`** — browsers that never fire
  `beforeinstallprompt` but can still install manually: Firefox on Android,
  and every browser on iOS/iPadOS. The button opens a dialog with
  platform-specific steps. Detection is purely user-agent based
  (`detectManualInstallPlatform`), so Chromium never lands in this branch.
  These browsers do not tell a page whether the app is already installed, so
  the button stays visible there.

### Capturing the browser's offer

`beforeinstallprompt` fires once per page load, often before the home page is
mounted, so `src/pwa/installPromptStore.ts` listens from app start
(`main.tsx`) and holds the event for the whole tab, until it is used or
`appinstalled` fires. On desktop the listener does nothing, so the browser's
own install icon stays.

`preventDefault()`, which hides the browser's own hint (the mini-infobar), is
called only when the event arrives on the home page, where our button replaces
the hint. On every other page the hint stays, and the stored event still serves
the button later: Chromium accepts `prompt()` for an event that was not
cancelled
([`before_install_prompt_event.cc`](https://github.com/chromium/chromium/blob/main/components/webapps/browser/banners/before_install_prompt_event.cc),
state `kPendingPromptNotCanceled`). MDN and web.dev describe only the
cancel-then-prompt pattern; if a browser turns out to refuse the later prompt,
cancel on every page instead, as the button takes precedence over the hint.

The signed-in hero has no demo button. `HeroHeightKeeper` puts half of that
row above and below the card, so the hero keeps its height when the session
check finishes.

## Testing it locally

See [`../frontend/README.md`](../frontend/README.md#testing-the-pwa-locally)
for the Chrome DevTools and real-device walkthrough. Automated coverage lives
in `frontend/e2e/pwa.spec.ts` (manifest, icons, and an assertion that no API
or HTML response reaches a cache) and `frontend/src/pwa/__tests__/`.

The E2E suites block the service worker by default; a spec that needs it, such
as `pwa.spec.ts`, opts back in with `test.use({ serviceWorkers: 'allow' })`
(see [testing and CI](testing-and-ci.md#service-workers-are-blocked-by-default-2980)).
