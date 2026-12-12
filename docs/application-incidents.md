# Application incident email

Use the incident category and operation in the email to choose the first investigation.

| Category | Triage |
| --- | --- |
| `unknown_field`, `unknown_code`, `unknown_message`, `invalid_shape`, `missing_translation` | Reproduce the operation on the indicated API release with synthetic data. Compare its request mapper, serializer, field-label map and active-language resources. A crop save that rejects a normalized rotation break is a regression candidate. |
| `save_failure` | Inspect the core save handler for a caught JavaScript failure, missing row ID or unsupported method/content type. The original form keeps its failed-save state. |
| `route_render`, `application_error`, `application_rejection` | Exercise route rendering and recovery in a clean browser. Global events need an originating application bundle or development source. |
| `chunk_recovery` | Check the deployment's HTML, service worker and asset availability. The browser has already used its automatic reload budget. |
| `mail_delivery` | Check the mail transport for project invitations, password resets or email changes. For an invitation the admin can still share the link or retry. A failed email change discards the pending change. The password-reset acknowledgement stays identical for existing and unknown accounts. |

The browser resolver translates recognized DRF field errors, including lists and nested
field errors, stable codes and known legacy messages. Unresolved content gets localized
recovery text. Crop editing, planting-plan editing and notes, growing-area editing,
supplier editing, project invitation/member actions and the shared data grid use this
path. The renderer never submits the payload that caused the error. Operation-specific
conflict, spacing, library-pinning and auth handlers retain their existing recovery.
Session expiry, permission failures, transport cancellation, offline and maintenance
responses, and HTTP 5xx are excluded. Django continues to handle server errors and
the existing registration/activation alerts retain their own filtering.

The route boundary covers a render/loader failure even when a window event is absent.
Global listeners only attribute errors to the first application-owned source location.
Third-party scripts, browser extensions, HTTP rejections and deliberate navigation
are excluded. Error objects are deduplicated across handlers in the current document.
There is no console interception. Delivery requires a reachable API.

## Interpreting a rejected save

A crop or planting-plan validation email can include a sample from the HTTP 400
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

For `route_render`, the area and frontend release comparison describe **only the
event that triggered the email**. Neither value enters the grouping key. The
occurrence count can include other areas, releases and clients.

- **Sampled route area** comes from the matched leaf route's static
  [registration](../frontend/src/App.tsx). A wildcard, missing registration or
  old client gives `unknown`. Use the area to choose a synthetic recovery test.
  It identifies where the failure surfaced. Shared layouts and loaders can also
  fail there. There is no stable application-owned error-site ID in the current
  boundary, so it sends no script or stack location.
- **Sampled frontend release vs API** compares the version embedded by
  [Vite](../frontend/vite.config.ts) from `backend/config/version.py` at build
  time with the serving API release. Check for an old tab or cached assets on
  `older`, or a deployment mismatch on `newer`. The comparison is a client
  hint. `same` means equal release numbers and cannot distinguish rebuilds of
  that release. Missing information gives `unknown`.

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
[registry](../backend/farm/common/save_diagnostics.json). For standard create,
update and partial-update validation errors the API sends `X-Save-Validation`
with the action and up to eight space-separated `field:rule` pairs. This
captures DRF codes before JSON rendering without changing either API body.
The header is exposed to already allowed CORS origins. The browser forwards
only the matched sample, never the header itself.

Only `route_render` accepts the optional `area` and `client_release`.
The browser sends only registered areas or `unknown`. Django checks the area
allowlist, accepts only `unknown` or three bounded decimal version components,
then discards the raw version. The recipient and subject are fixed by the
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
category/operation/field/code combinations share a 15-minute cooldown across clients,
languages and releases. The next eligible event reports its own occurrence plus the
ones suppressed since the previous send. Pending counts expire after 24 hours of
inactivity. Quiet periods send no recovery email. A recurrence can notify again,
including in a later release. The cache holds only finite fingerprints, expiry times
and counters. The browser endpoint permits 12 reports per hour per keyed peer bucket
and 120 across all peers. It uses 256 fixed buckets derived from the trusted proxy
middleware's resolved peer. Peers sharing a bucket share the limit. Twelve new
emails per hour are allowed for browser incidents, with a separate twelve for
transactional delivery failures. Cache failure drops reports. The mailbox follows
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
2. Run `npx vitest run src/__tests__/errors.test.ts src/__tests__/RouteErrorBoundary.test.tsx src/__tests__/runtimeIncidents.test.tsx` to check recognized validation without alerts, every supported language, and browser recovery. The boundary cases exercise two registered areas and an unknown route, including private path and query values that must stay out of the report.
3. From `backend/`, run `pdm run pytest -o addopts= accounts/tests/test_operator_alerts.py accounts/tests/test_registration_alerts.py farm/tests/test_validation_codes.py`. The in-memory transport checks the first alert, repeated events, cooldown, later-release recurrence, mail exceptions and zero sends. The registration suite also exercises the existing independent generic 500 mail path.
