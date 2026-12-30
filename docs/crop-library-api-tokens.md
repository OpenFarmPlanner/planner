# Crop Library API Tokens

A second, independent bearer-token type for the crop-taxonomy API
(`CropSpecies`, its translations, synonyms, regional names, and the
[plant-health catalogue](./plant-health-catalogue.md)). Implements
the design decided in
[`rfc-crop-taxonomy-admin-api.md`](./rfc-crop-taxonomy-admin-api.md); read
that first for the "why" and the alternatives considered.

## Plant-family translations

Platform admins can also use a write-scoped crop-library token with
`PATCH /api/plant-families/<botanical_name>/translations/`:

```json
{"translations": {"fr": "Solanacées", "es": "Solanáceas", "it": "Solanacee", "pt": "Solanáceas", "nl": "Nachtschadefamilie"}}
```

This action upserts only the supplied language labels; omitted languages are
preserved. All language codes must be in `SUPPORTED_LANGUAGE_CODES`, and names
must be nonempty and at most 200 characters. The complete payload is validated
before an atomic update. An unsupported language, blank label, or extra field
rejects the request without applying its other translations. Repeat requests
update the same translation rows rather than creating duplicates.

The response is the family representation, including all stored translations.
GET first and record the old values, PATCH only reviewed labels, then read back
the family in each written language. This does not create, delete or rename
families, change crop-rotation defaults, or alter any crop's family reference.
Those structural operations remain outside this API. Regular users, moderators
without platform-admin rights, read-only catalogue tokens and all project API
tokens cannot write family translations. Existing project-token family reads
remain available. A revoked token or loss of the bound account's admin rights
is enforced on the next request.

This API is the only way to maintain crop-species names, synonyms, regional
names and languages: the database is their sole source, and the bootstrap
snapshot under `backend/crops/migrations/data/` is frozen. Which name belongs
where follows [`crop-taxonomy-guidelines.md`](./crop-taxonomy-guidelines.md).

## Why a second token type

[`agent-api.md`](./agent-api.md)'s `ProjectApiToken` is irreducibly bound to
a `(user, project)` pair — `CropSpecies` is global library data with no
project at all, so that token can never reach it, and the crop-library
moderation surface is explicitly excluded from it on purpose. This token
exists instead:

| | `ProjectApiToken` | `CropLibraryApiToken` |
|---|---|---|
| Bound to | one user, one project | one user only |
| Reaches | project data (`/api/crops/`, …) | `/api/crop-species/` and `/api/plant-health/{entries,hosts}/` |
| Scopes | `read` / `write` / `delete` | `read` / `write` |
| Created by | any project member, for themselves | a superuser, for themselves |
| Header prefix | `ofp_pat_` | `ofp_clt_` |

The two are deliberately kept independent end to end — separate models,
separate authenticators, separate deny-by-default surface middleware,
separate throttle scopes — rather than adding an optional project FK to
`ProjectApiToken`, which would have made every "a token is always bound to
exactly one project" invariant in `agent-api.md` false for this one row
type.

## Authorization rides on the user, not the token

The token carries no role of its own. Every request it authenticates still
goes through exactly the same checks a browser session would:
`is_public_library_moderator(request.user)` for editing a species,
`is_public_library_admin(request.user)` for granting moderator access. A
token is therefore only ever as powerful as the account it is bound to —
revoking someone's moderator status also revokes what their token can do,
with no separate step.

## What is and isn't reachable

Reachable (`write` scope required for anything but GET):

| Endpoint | Notes |
|---|---|
| `GET /api/crop-species/`, `GET /api/crop-species/{id}/` | Same visibility rules as a session request — a non-moderator only sees published, mapping-eligible species; pass `?include_proposed=true` to see pending proposals as a moderator. The list and search leave out a species a committed merge or swap retired (#2762); a moderator passes `?include_retired=1` to include them. Every species carries `is_retired`, and retrieve and update still find a retired species. |
| `POST /api/crop-species/` | Propose a new species. Any authenticated user may propose; not moderator-gated. A name whose every match is a retired species is answered `400 crop_species_name_retired` with the selectable `successor` (`id`, `name`, `display_name`). |
| `PATCH`/`PUT /api/crop-species/{id}/` | Edit a species, including its nested `translations` — `common_name`, **`synonyms`**, and **`regional_names`** — and setting `is_species_group: true` on a published plain-binomial species. Requires the bound user to be a moderator. Removing `is_species_group` is rejected (`403`) on API tokens and stays web-UI-only. Changing the Latin name of a published species to one that other species carry and with a similar common name or synonym is answered `409 shared_scientific_name` until the request repeats with `confirm_shared_scientific_name: true` (#2791). |

The plant-health surface also allows list/retrieve, proposal creation and
moderator-bound entry/host updates under `/api/plant-health/`. A new host link
cannot use a retired crop species (`400`, `crop_species_retired` on `species`). The same read/write
scope and bound-user role checks apply. Entry approval, rejection, archival,
reopening and history, plus host archival, remain session-only. Neither token
can bypass the seven-language/source checks. Project tokens cannot reach these
global endpoints at all, even when their owner is a moderator.

Explicitly **not** reachable with this token, in this version (decided in
the RFC's §6, not an oversight):

- `POST /api/crop-species/{id}/approve/`, `POST /api/crop-species/{id}/reject/`,
  `POST /api/crop-species/{id}/undo-reject/`
  — publishing, rejecting, or undoing the rejection of a proposal stays a human
  review step, even for automated syncs.
- `GET /api/crop-species/{id}/unflag-preview/`, `POST /api/crop-species/{id}/unflag/`,
  and `PATCH`/`PUT` clearing `is_species_group` (any value DRF reads as false,
  e.g. `false`, `0`, `"no"`, `"off"`) — removing a species-group flag
  requires the moderator web UI's dependent-relation preview and split confirmation.
  Project API tokens (`ofp_pat_…`) cannot reach `/api/crop-species/` at all.
- `DELETE /api/crop-species/{id}/` — species deletion stays
  session/moderator-only, consistent with how `ProjectApiToken` treats
  deletion as its narrowest, most deliberately restricted scope.
- Everything else in the API. `CropLibraryTokenSurfaceMiddleware` refuses
  this token outright for any view that doesn't declare
  `crop_library_token_actions` — including `/api/crops/`,
  `/api/public-crops/`, and token self-service itself (a crop-library token
  cannot mint another token, same rule as `ProjectApiToken`).

The `Crop.crop_species` link (a project's own crop pointing at an official
species) is a separate piece of work, deferred in the RFC — it isn't part of
this token's surface, and doesn't need to be: it fits the existing
`ProjectApiToken` surface instead, since it's project data.

## Getting a token

Session-authenticated only, and restricted to **superusers** — deliberately
stricter than the `is_staff`-or-`is_superuser` shape
`is_public_library_admin`/`is_public_library_moderator` use elsewhere in the
crop library, because this token is platform-wide, not scoped to library
moderation.

In the app: **Account settings → Crop library API token** (visible only to
superusers). Choose a name, `read` or `write`, and optionally an expiry date.
The plaintext is shown once, in a dialog, exactly like `ProjectApiToken`'s
card.

Without the UI (e.g. scripting token creation), the same endpoint works from
an authenticated session with `curl`:

```bash
curl -sS -X POST "$OFP_API/crop-library-tokens/" \
  -H "Content-Type: application/json" \
  -H "X-CSRFToken: $CSRF_TOKEN" \
  -b "$SESSION_COOKIE" \
  -d '{"name": "crop-data sync", "scope": "write"}'
```

The plaintext token is returned exactly once, in the response body — it is
not stored and cannot be retrieved again. Tokens are always bound to the
creating superuser; there is no "create for another user" option.

```bash
curl -sS "$OFP_API/crop-library-tokens/" -b "$SESSION_COOKIE"
curl -sS -X DELETE "$OFP_API/crop-library-tokens/<id>/" \
  -H "X-CSRFToken: $CSRF_TOKEN" -b "$SESSION_COOKIE"
```

## Using a token (curl)

```bash
read -rs OFP_CROP_LIBRARY_TOKEN && export OFP_CROP_LIBRARY_TOKEN
curl -sS "$OFP_API/crop-species/?include_proposed=true" \
  -H "Authorization: Bearer $OFP_CROP_LIBRARY_TOKEN"

curl -sS -X PATCH "$OFP_API/crop-species/42/" \
  -H "Authorization: Bearer $OFP_CROP_LIBRARY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
        "translations": [
          {
            "language_code": "de",
            "common_name": "Tomate",
            "synonyms": ["Paradeiser"],
            "regional_names": {"austria": "Paradeiser"}
          }
        ]
      }'
```

If a token is wrong, expired, or revoked, the API answers `401` with
`WWW-Authenticate: Bearer realm="api"` (same contract as `ProjectApiToken`).
If the token is valid but the endpoint, action, or scope is not, it answers
`403`.

## Known limitations

- **Not published in the general `/api/schema/` reference.** That schema is
  filtered to the `ProjectApiToken` allowlist (`api_token_actions`) by
  construction — see `farm/agent_api/schema.py`. This token uses its own,
  separately-named allowlist (`crop_library_token_actions`), so it does not
  appear there. Nothing prevents adding a dedicated schema extension later
  if this token grows a wider audience.
- **One scope split, no delete.** Only `read`/`write` — there was no
  decided use case for token-driven species deletion; see the RFC if that
  changes.
- **`Crop.crop_species` linking is not part of this surface** — deferred
  separately, see above.

## Where the code lives

| Path | Contents |
|---|---|
| `backend/crops/models.py` | `CropLibraryApiToken` |
| `backend/crops/agent_api/authentication.py` | bearer authentication |
| `backend/crops/agent_api/permissions.py` | scope/action allowlist rules |
| `backend/crops/agent_api/middleware.py` | surface allowlist above DRF |
| `backend/crops/agent_api/throttling.py` | per-token read/write rate limits |
| `backend/crops/agent_api/views.py`, `backend/crops/agent_api/serializers.py` | token self-service |
| `backend/crops/token_urls.py` | mounts the self-service viewset |
| `backend/crops/views.py::CropSpeciesViewSet` | the one opted-in view (`crop_library_token_actions`) |
| `frontend/src/pages/accountSettingsCropLibraryTokenCard.tsx` | superuser-only token management UI |
