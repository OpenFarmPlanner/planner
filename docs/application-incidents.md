# Application incident email

Use the incident category and operation in the email to choose the first investigation.

| Category | Triage |
| --- | --- |
| `unknown_field`, `unknown_code`, `unknown_message`, `invalid_shape`, `missing_translation` (API operations) | Reproduce the operation on the indicated API release with synthetic data. Compare its request mapper, serializer, field-label map and active-language resources. A crop save that rejects a normalized rotation break is a regression candidate. |
| `missing_translation` (`app_runtime`) | Check the reported `Translation namespace` and `Translation key` against the German reference bundle, dynamic field-label maps (`tests/fixtures/i18n_field_labels.json`), and `i18nKeyUsage.test.ts`. The UI renders a readable last-segment stand-in instead of the raw key path. |
| `save_failure` | Inspect the core save handler for a caught JavaScript failure, missing row ID or unsupported method/content type. The original form keeps its failed-save state. |
| `route_render`, `application_error`, `application_rejection` | Exercise route rendering and recovery in a clean browser. Global events need an originating application bundle or development source. |
| `chunk_recovery` | Check the deployment's HTML, service worker and asset availability. The browser has already used its automatic reload budget. |
| `mail_delivery` | Check the mail transport for project invitations, password resets or email changes. For an invitation the admin can still share the link or retry. A failed email change discards the pending change. The password-reset acknowledgement stays identical for existing and unknown accounts. |

The browser resolver translates recognized DRF field errors, including lists and nested
field errors, stable codes and known legacy messages. Unresolved content that triggers an
incident report shows a localized notice that saving or the action failed and that we were
notified automatically (`common:errors.unresolvedSave` for save operations,
`common:errors.unresolvedAction` for `api_action`), without asking the user to retry;
non-reported fallbacks (transport failures, HTTP 5xx, maintenance, non-Axios `api_action`
errors) keep the generic retry wording (`common:errors.generic`). Crop editing,
planting-plan editing and notes, growing-area editing, supplier editing, project
invitation/member actions and the shared data grid use this path. The renderer never
submits the payload that caused the error. Operation-specific conflict, spacing,
library-pinning and auth handlers retain their existing recovery. Session expiry,
permission failures, transport cancellation, offline and maintenance responses, and HTTP
5xx are excluded. Django continues to handle server errors and the existing
registration/activation alerts retain their own filtering.

The route error boundaries (a nested content-area boundary inside `RootLayout` so the app navigation stays usable, plus the outer root boundary for layout, auth, public and demo errors) cover a render/loader failure even when a window event is absent.
Global listeners only attribute errors to the first application-owned source location.
Third-party scripts, browser extensions, HTTP rejections and deliberate navigation
are excluded. Error objects are deduplicated across handlers in the current document.
There is no console interception. Browser delivery requires a reachable API and a
browser that does not block the report. A rejected save the API itself recognizes as
unexplained does not depend on the browser, see below.

## Rejected saves the API reports itself

Content blockers and privacy filter lists can drop the browser's report, and an old
tab may run a client without it. For crop, planting-plan and growing-area (site,
parcel and bed) create, update and partial-update requests the API therefore checks
each HTTP 400 validation error itself. It reports the rejection when an error has no
stable rule that the browser can localize:

- `unknown_message`: uncoded prose or tokens, unless the shared
  [registry](../backend/farm/common/save_diagnostics.json) maps it under
  `localized_messages` (read by both `backend/farm/common/save_diagnostics.py` and
  `frontend/src/api/errors.ts`, so the two sides cannot drift);
- `unknown_code`: a code outside the registry's `rules`.

Registered rules, the fields' own DRF messages and structured `{code, detail}`
envelopes stay quiet, so a fully localized rejection sends nothing. Requests with
a project API token are excluded because agents do not use the UI.

The email reads **Detected by: api**. Its operation follows the resource
(`crop_save`, `plan_save` or `area_save`) and its sample carries the action,
endpoint, registered top-level field (or `unmapped`) and rule `unavailable`. It
contains no message, value, object ID, URL or account. Browser incidents read
**Detected by: browser**. The API event uses the same category/operation/field/code
grouping, 15-minute cooldown, occurrence counts and hourly browser mail quota. The
browser may classify the same rejection differently, for example as `unknown_field`
when a field label is missing, so deduplication pairs the reports by action instead.

The browser still sends its own report of the rejection. Within five minutes
the API's report absorbs one browser report with the same sampled action from the
same account. The endpoint answers 204 and neither mails nor counts it.
The pairing key is the action plus a salted, keyed hash of the account (the full
digest, so accounts never absorb each other's report); the account ID itself never
enters the cache, and each key expires after five minutes. Without a matching API
report, for example for a missing field label or translation, the browser's report
counts as before. The API cannot see those frontend failures, nor a registered rule
that a page fails to localize. Those still depend on browser delivery.
`frontend/src/__tests__/saveDiagnosticsRegistry.test.ts` pins every
`localized_messages` entry to a localized browser message on each registered page.

### Missing report of December 13, 2026

Two bed creations in Growing Areas → List on API 1.348.0 were rejected with an
uncoded area limit message. No browser report reached the access log. In 1.348.0
the list's bed create and update path never called the error resolver. Its save
helper set the fixed bed save message and rethrew the request error, and the grid
error handler only displayed that error without classifying it. In the list only
parcel updates and the notes editor used `area_save`; the growing-area detail page
did as well. The browser therefore had nothing to report, whatever a content
blocker did.
The bed path has used the resolver since #2506 (December 10), which was not yet
deployed. A real privacy filter list could not be loaded in the reproduction
environment. The blocked delivery was emulated by aborting requests to
`/api/client-errors/`. The API's own report above covers both causes.

## Interpreting a rejected save

A crop, planting-plan or growing-area validation email can include a sample from the HTTP 400
that triggered it. Read the **sampled action** and **sampled endpoint** together.
For example, `grid_save` with `plan_update` identifies a full
`PUT /api/planting-plans/{id}/` from the grid. The API derives the normalized
method and route from the action. The browser never supplies a URL or object ID.
All sample values are client hints. They describe only the triggering event and
leave the existing grouping, cooldown and quotas unchanged.

The browser's **field** and **code** still describe the localization failure and
may both say `unknown`. For the first unresolved error, inspect these extra lines.

- **Sampled backend field** is the registered top-level field. `unmapped` means
  there is no registered field for this error.
- **Sampled backend rule** is the DRF code for that field. `unavailable` means
  the browser has no unambiguous registered rule. Examples include uncoded
  prose, nested errors, multiple errors on the field and fields beyond the
  header limit. A different field's rule never substitutes for the missing one.
- Older clients and responses without the optional header have no sample.
  A fully localized rejection stays quiet.

The December 9 and 11, 2026 planting-plan PUTs and December 11 project-crop
PUT on API 1.348.0 cannot be attributed to a validation rule from the available
reports or normalized logs. A synthetic project variety edit on `caa83264`
reproduced a crop PUT with the same unknown field and code. The editor accepted
a thousand-kernel weight of 4.234 g and DRF rejected the third decimal place.
The new sample identifies `crop_update`, `thousand_kernel_weight_g` and
`max_decimal_places`. This reproduction does not establish a historical cause.
The separate supplier-offer PATCH uses a different editor and endpoint.

## Interpreting a route failure

For `route_render`, the area, frontend release comparison and error class
describe **only the event that triggered the email**. None of these values
enters the grouping key. The occurrence count can include other areas,
releases and clients.

- **Sampled route area** comes from the matched leaf route's static
  [registration](../frontend/src/App.tsx). A wildcard, missing registration or
  old client gives `unknown`. Use the area to choose a synthetic recovery test.
  It identifies where the failure surfaced in either the nested app-content
  boundary or the outer root boundary. Shared layouts and loaders can also
  fail there. There is no stable application-owned error-site ID in either
  boundary, so it sends no script or stack location.
- **Sampled error class** is the JavaScript error's `name` from a fixed list.
  Any other name is `other`; reports from old clients give `unknown`. No message
  or stack is sent. `NotFoundError` points to React failing to insert or remove a
  DOM node that something else replaced, typically browser translation or an
  extension (see [translated pages](i18n.md#browser-translation)).
- **Sampled frontend release vs API** compares the version embedded by
  [Vite](../frontend/vite.config.ts) from `backend/config/version.py` at build
  time with the serving API release. Check for an old tab or cached assets on
  `older`, or a deployment mismatch on `newer`. The comparison is a client
  hint. `same` means equal release numbers and cannot distinguish rebuilds of
  that release. Missing information gives `unknown`.

Production's web server access log (Uberspace, `~/logs/webserver/access_log`,
local time, kept 7 days; enabled 2026-12-22) adds what a report leaves out: the
`POST /api/client-errors/application/` line carries the browser and operating
system, its referrer the site origin, and the reload after the error page logs
the page path. The privacy policy's hosting section covers this log.

The December 8 and 10, 2026 reports on API 1.348.0 predate these diagnostics.
Both reports were accepted (HTTP 204). Neither identified a route or bundle.
The later Firefox/WebKit delivery correction changed the referrer policy.
There is insufficient evidence to assign either failure to a page or a shared cause.

## Configuration and data

Production inherits `REGISTRATION_ALERT_EMAILS`, then `ADMINS`, unless
`OPERATOR_ALERT_EMAILS` explicitly sets the comma-separated recipients. An explicit
empty value disables the new mail. Staging and local environments default to no
recipients. Set `DEPLOYMENT_ENVIRONMENT=staging` and a dedicated capture/test
recipient in staging. Local tests use Django's memory or console mail backend.
Production uses the existing shared `CACHE_REDIS_URL` across workers.

The browser sends a JSON POST of at most 768 bytes to the first-party
`/api/client-errors/application/` endpoint. API incidents require an authenticated
session. Runtime incidents also work before login. Session CSRF checks apply.
The body carries allowlisted category, operation, status, field, code and UI
locale. Only unresolved HTTP 400 validation reports accept the optional
`action`, `source_field` and `rule` together. Both sides check a shared
[registry](../backend/farm/common/save_diagnostics.json). For standard crop,
planting-plan and growing-area create, update and partial-update validation errors
the API sends `X-Save-Validation`
with the action and up to eight space-separated `field:rule` pairs. This
captures DRF codes before JSON rendering without changing either API body.
The header is exposed to already allowed CORS origins. The browser forwards
only the matched sample, never the header itself.

Only `route_render` accepts the optional `area`, `client_release` and
`error_class`. The browser sends only registered areas or `unknown`, and only an
allowlisted error name or `other`. Django checks the area
allowlist, accepts only `unknown` or three bounded decimal version components,
then discards the raw version. Only `missing_translation` with operation
`app_runtime` (emitted by i18next in production builds once the namespace's
lazy bundle has finished loading, never for `i18n.exists` or explicit
`defaultValue` fallbacks) accepts `namespace` (allowlisted against
`I18N_NAMESPACES`) and `translation_key` (strictly syntax-bounded to
`[A-Za-z0-9_.-]{1,160}`). No rendered text, interpolation values, URLs, object
IDs or account data are included. Like other `app_runtime` incidents, it also
works before login. The recipient and subject are fixed by the
server, which adds UTC time and its installed API release.
There are no project IDs, full URLs, field values, accounts, exception messages,
stacks, or script paths in the incident data. Request cookies and the CSRF token
are used only by the ordinary same-origin session transport. The reporter sends no
project headers, and its `strict-origin` referrer policy limits the Referer to the
bare site origin, without path or query. It must not use `no-referrer`: Firefox and
WebKit then send `Origin: null`, which Django's session CSRF origin check rejects
with 403, so logged-in reports never arrive. The server deliberately does not trust
`null` or exempt the endpoint from CSRF. The cross-browser suite
(`e2e-cross-browser/application-incident-report.spec.ts`) checks authenticated
delivery in Chromium, Firefox and WebKit. WebKit runs it without the service worker,
because Playwright cannot route requests that pass through a worker there.

Django sends the first eligible event immediately on a background thread. Identical
category/operation/field/code combinations (and for runtime `missing_translation`,
each finite allowlisted `namespace`, sampling the triggering event's `translation_key`
into the email body without adding unbounded keys to the cache) share a 15-minute cooldown across clients,
languages and releases. The next eligible event reports its own occurrence plus the
ones suppressed since the previous send. Pending counts expire after 24 hours of
inactivity. Quiet periods send no recovery email. A recurrence can notify again,
including in a later release. The cache holds only finite fingerprints, expiry times
and counters, including the five-minute pairing counters keyed by action and hashed account. The browser endpoint permits 12 reports per hour per keyed peer bucket
and 120 across all peers. It uses 256 fixed buckets derived from the trusted proxy
middleware's resolved peer. Peers sharing a bucket share the limit. Twelve new
emails per hour are allowed for browser incidents and API-detected rejected saves
together, with a separate twelve for transactional delivery failures and a separate
three per hour (`incident:mail:quota:missing_translation`) for runtime
`missing_translation` reports so unauthenticated bursts cannot starve other alerts.
Cache failure drops reports. The mailbox follows
the operator's mailbox retention policy.

Registration mail uses its existing dedicated alerts. Invitation failures were
caught by a project logger, password reset and email change by an accounts logger.
Those loggers do not route failures to Django's generic admin mail. The new path
handles both raised send errors and zero accepted messages. Deliberate local
non-delivery is excluded. SMTP acceptance cannot confirm inbox delivery. An SMTP
outage may also prevent the incident email itself from arriving. The safe server
log records the affected transactional operation.

## Synthetic local verification

Use a separate development checkout and disposable SQLite database, with a loopback
frontend and backend. Keep the staging and production services out of this check.
For the browser journey set `DJANGO_ENV=development`, `DEPLOYMENT_ENVIRONMENT=development`,
`EMAIL_BACKEND=django.core.mail.backends.console.EmailBackend` and
`OPERATOR_ALERT_EMAILS=capture@example.invalid`. The console captures mail locally.

1. From `frontend/`, run `npm run build` then `npx playwright test crop-rotation-break-save.spec.ts planting-plan-details.spec.ts --project=chromium --grep 'seed requirements save|opening details keeps'`. Both cases use the real API and authenticated reporter. The variety form submits the weight above, keeps the draft, then saves 4.2 g and reopens. The grid case substitutes an obsolete cultivation choice in the outgoing PUT and verifies that the edit remains visible. In the console capture check for the crop sample above and a separate `plan_update` with `cultivation_type` and `invalid_choice`.
2. Run `npx playwright test fields-beds-unexplained-rejection.spec.ts --project=chromium`. A bed creation whose outgoing POST carries a negative length is rejected with uncoded prose. The console capture holds one `Detected by: api` email for `bed_create` and `length_m`, whether the browser report is aborted or delivered and absorbed.
3. Run `npx vitest run src/__tests__/errors.test.ts src/__tests__/saveDiagnosticsRegistry.test.ts src/__tests__/RouteErrorBoundary.test.tsx src/__tests__/runtimeIncidents.test.tsx` to check recognized validation without alerts, every supported language, and browser recovery. The boundary cases exercise two registered areas and an unknown route, including private path and query values that must stay out of the report.
4. From `backend/`, run `pdm run pytest -o addopts= accounts/tests/test_operator_alerts.py accounts/tests/test_registration_alerts.py farm/tests/test_validation_codes.py`. The in-memory transport checks the first alert, repeated events, cooldown, later-release recurrence, mail exceptions and zero sends. The registration suite also exercises the existing independent generic 500 mail path.

The data these reports and emails contain, and the short-lived counters behind deduplication and rate limiting, are disclosed in the privacy policy (`legal.privacy.sections.hosting.legalBasis`); change both together.

## Sustained authentication abuse alerts

`backend/accounts/auth_abuse_alerts.py` emits bounded operator emails when sustained abnormal authentication patterns occur (#2021). It complements, and does not replace, the existing operational alerts:

- `accounts/registration_alerts.py` keeps Turnstile configuration/outage alerts and activation-email delivery alerts.
- `config/logging_filters.py` (`SkipDisallowedHostEmails`) keeps suppressing `DisallowedHost` email noise (#1054).
- `config/throttle_log.py` keeps structured 429 logging and daily per-account counts (#2379).
- `accounts/operator_alerts.py` keeps browser/API save-validation incidents and transactional mail failures.

### Rules and default thresholds

All rules evaluate fixed-window counters (`AUTH_ABUSE_WINDOW_SECONDS`, default `900` s; cache counter TTL `window_seconds * 2`, i.e. 30 minutes at default so hashed peer counters expire within the existing one-hour disclosure). Client identity uses only `request.META['REMOTE_ADDR']` populated by `TrustedProxyMiddleware` (#880); `X-Forwarded-For` and `Forwarded` headers are never read directly. Peers are mapped via `salted_hmac('auth_abuse:peer', ip).hexdigest()[:2]` into 256 fixed buckets, and distinct buckets are tracked inside a single 256-bit integer cache key per window.

| Rule | Signal hooks | Default trigger threshold | Known false positives | What it cannot establish |
| --- | --- | --- | --- | --- |
| `sustained_login_failures` | Invalid credentials on login (`401`) and account restore (`400`) | Global `>= 40` (`AUTH_ABUSE_LOGIN_FAILURE_GLOBAL_THRESHOLD`) with `>= 3` distinct peer buckets (`AUTH_ABUSE_MIN_DISTINCT_BUCKETS`), **or** single peer bucket `>= 25` (`AUTH_ABUSE_LOGIN_FAILURE_PEER_THRESHOLD`) corroborated by `>= 3` `auth_login` 429s (`AUTH_ABUSE_CORROBORATING_THROTTLE_THRESHOLD`) | Large shared-NAT office/school retrying a mistyped password, password-manager outage | Whether any login succeeded or an account was compromised |
| `sustained_auth_rate_limits` | 429 responses from `ThrottledRequestLogMiddleware` for allowlisted scopes (`auth_login`, `auth_register`, `auth_register_domain`, `auth_activation`, `auth_resend_activation`, `auth_password_reset_request`, `auth_password_reset_confirm`) | `>= 15` (`AUTH_ABUSE_THROTTLE_THRESHOLD`) auth 429s in window | Legitimate traffic burst behind a shared proxy or misbehaving client retry loop | Which client or account triggered the throttle, or whether requests were malicious |
| `sustained_token_failures` | Invalid or expired UID/token on activation, password-reset confirm, and email-change confirm | `>= 15` (`AUTH_ABUSE_TOKEN_FAILURE_THRESHOLD`) in window | Users clicking expired email links after a delayed mail delivery or broken link rewriting by a mail scanner | Whether a real token was guessed or leaked |
| `sustained_registration_abuse` | Honeypot hits, `turnstile_failed` rejections (never config/outage), and per-IP registration-success cap hits | `>= 15` (`AUTH_ABUSE_REGISTRATION_ABUSE_THRESHOLD`) in window | Automated accessibility/link checks hitting hidden fields, corporate NAT onboarding many users from one IP | Whether spam accounts were created outside the guarded paths |

Normal isolated failed logins, routine 401/403 responses, expired sessions, malformed input, and routine registration validation errors never trigger these alerts.

### Email safety, deduplication and limits

- Recipients reuse `OPERATOR_ALERT_EMAILS` (empty in staging/development/test unless explicitly configured).
- Each rule has an independent cooldown (`AUTH_ABUSE_ALERT_COOLDOWN_SECONDS`, default `1800` s) and a 24-hour non-personal follow-up counter (`auth_abuse:rule:<rule>:count`). Suppressed triggers are reported in the next alert as `Occurrences since previous alert`.
- A dedicated hourly quota (`incident:mail:quota:auth_abuse`, `AUTH_ABUSE_ALERT_HOURLY_QUOTA`, default `6`) prevents authentication bursts from starving application-incident or transactional-mail alerts.
- Subject: `[OpenFarmPlanner] Security signal: suspected authentication abuse`.
- Body contains only allowlisted metadata: UTC timestamp, environment, API release, category (`auth_abuse`), rule, allowlisted operation/scope, severity (`suspected_abuse (unconfirmed)`), window seconds, window event count, follow-up count, corroboration label, explicit limitation notice, recommended next action, and this runbook path. No IPs, emails, usernames, account IDs, tokens, cookies, URLs, headers, or request payloads are included in cache keys, logs, or emails.
- Alerting fails closed on cache or SMTP errors: HTTP status codes, bodies, anti-enumeration responses, and existing throttles never change.

### Operator next actions

1. Treat the signal as suspected abnormal traffic, not confirmed compromise; silence alone does not prove an account is safe or an incident is resolved.
2. Check aggregate counts by rule/scope in application logs and, if warranted, inspect web server access logs on the host (`~/logs/webserver/access_log`) under the normal access-log retention policy.
3. Confirm existing throttles, Turnstile verification, and email delivery alerts remain healthy. If a single misbehaving source continues, handle mitigation at the proxy/host boundary rather than weakening authentication controls.

### Synthetic local verification

Use a disposable local SQLite test run with captured mail (`EMAIL_BACKEND=django.core.mail.backends.locmem.EmailBackend` or console backend and `OPERATOR_ALERT_EMAILS=capture@example.invalid`). Do not test against staging or production accounts.

From `backend/`, run:

```bash
pdm run pytest -o addopts= accounts/tests/test_auth_abuse_alerts.py accounts/tests/test_operator_alerts.py accounts/tests/test_registration_alerts.py
```

