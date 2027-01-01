"""Field-group provenance, curation status and protection for public crop entries (#2418).

Stores structured provenance metadata per canonical field group on
``PublicCrop.field_provenance`` and snapshots it on every
``PublicCropRevision.field_provenance`` without duplicating the typed crop
columns.

Rules enforced across all write paths:
- Review statuses are ``community``, ``reviewed`` and ``curated``.
- Protection (``protected: True``) is explicit and requires ``reviewed`` or
  ``curated`` status; moderators can set or remove it explicitly.
- Adding a source URL (e.g. a seed supplier link) never grants ``reviewed`` or
  ``curated`` status automatically; ``source_provided`` and
  ``moderator_reviewed`` are tracked separately.
- Effective protection includes inherited values from the published general
  (species-level) entry so an ordinary or trusted contributor cannot bypass a
  protected general value via a variety override, sync, publish, or restore.
- Changing a group's value never carries stale citations, verified status, or
  protection onto the new value unless a moderator explicitly curates it.
- Conflict-aware version revert restores revision-bound provenance for the
  target revision without leaking newer badges onto older values.
"""

from __future__ import annotations

import copy
from collections.abc import Iterable, Mapping
from typing import Any
from urllib.parse import urlparse

from django.utils import timezone
from rest_framework.exceptions import ValidationError as ApiValidationError

from accounts.public_identity import get_public_user_label
from crops.permissions import is_public_library_moderator
from farm.growth_durations import (
    GROWTH_DURATION_ALIAS,
    GROWTH_DURATION_FIELDS,
    GrowthDurationAliasMixin,
)
from farm.models import PublicCrop, PublicCropRevision, format_crop_display_name
from farm.services.crop_inheritance import CROP_INHERITABLE_FIELDS, is_unset_crop_value
from farm.services.public_crop_values import json_safe, same_snapshot_value

PROVENANCE_STATUS_COMMUNITY = 'community'
PROVENANCE_STATUS_REVIEWED = 'reviewed'
PROVENANCE_STATUS_CURATED = 'curated'
PROVENANCE_STATUS_CHOICES: tuple[str, ...] = (
    PROVENANCE_STATUS_COMMUNITY,
    PROVENANCE_STATUS_REVIEWED,
    PROVENANCE_STATUS_CURATED,
)
PROVENANCE_REVIEWED_STATUSES = frozenset({
    PROVENANCE_STATUS_REVIEWED,
    PROVENANCE_STATUS_CURATED,
})

SOURCE_KIND_REFERENCE = 'reference'
SOURCE_KIND_EXTENSION = 'extension'
SOURCE_KIND_TRIAL = 'trial'
SOURCE_KIND_SEED_SUPPLIER = 'seed_supplier'
SOURCE_KIND_COMMUNITY = 'community'
SOURCE_KIND_OTHER = 'other'
SOURCE_KIND_CHOICES: tuple[str, ...] = (
    SOURCE_KIND_REFERENCE,
    SOURCE_KIND_EXTENSION,
    SOURCE_KIND_TRIAL,
    SOURCE_KIND_SEED_SUPPLIER,
    SOURCE_KIND_COMMUNITY,
    SOURCE_KIND_OTHER,
)

MAX_SOURCES_PER_GROUP = 10
MAX_SOURCE_URL_LENGTH = 500
MAX_SOURCE_TITLE_LENGTH = 200
MAX_SOURCE_NOTE_LENGTH = 300
MAX_SCOPE_LENGTH = 300

# Canonical multi-field groups shared with proposal review (#2415, #2418).
# Every other editable PublicCrop field is its own single-field group.
PROVENANCE_FIELD_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ('cultivation', (
        'cultivation_types', 'cultivation_type', 'seed_rate_by_cultivation',
        'propagation_duration_days',
    )),
    ('life_cycle', (
        'life_cycle', 'recommended_planning_type', 'standing_time_years',
        'first_harvest_delay_years', 'annual_harvest_window',
    )),
    ('germination_temperature_optimal', (
        'germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c',
    )),
    ('germination_days', ('germination_days_min', 'germination_days_max')),
    ('germination_requirements', (
        'germination_types', 'germination_temperature_requirement',
        'germination_light_requirement',
    )),
    ('stratification_days', ('stratification_days_min', 'stratification_days_max')),
    ('stratification_temperature', (
        'stratification_temperature_min_c', 'stratification_temperature_max_c',
    )),
    ('expected_yield', ('harvest_method', 'expected_yield')),
    ('sowing_depth', ('sowing_depth_m', 'sowing_depth_max_m')),
    ('seed_rate', ('seed_rate_value', 'seed_rate_unit')),
    ('seeding_requirement', ('seeding_requirement', 'seeding_requirement_type')),
)

_GROUP_OF_FIELD: dict[str, str] = {
    field: key for key, fields in PROVENANCE_FIELD_GROUPS for field in fields
}
_FIELDS_OF_GROUP: dict[str, tuple[str, ...]] = dict(PROVENANCE_FIELD_GROUPS)

_ALLOWED_SOURCE_KEYS = frozenset({'url', 'title', 'kind', 'note'})
_ALLOWED_MODERATOR_GROUP_KEYS = frozenset({'status', 'protected', 'sources', 'scope'})
_ALLOWED_CONTRIBUTOR_GROUP_KEYS = frozenset({'sources', 'scope'})
_INTERNAL_PROVENANCE_KEYS = frozenset({'author_id', 'reviewed_by_id'})


def _editable_fields() -> tuple[str, ...]:
    from farm.services.public_crops import PUBLIC_CROP_EDITABLE_FIELDS

    return PUBLIC_CROP_EDITABLE_FIELDS


def _inheritable_public_fields() -> frozenset[str]:
    # A variety entry also inherits its general entry's recommendation (#2395).
    return (
        frozenset(CROP_INHERITABLE_FIELDS) | {'recommended_planning_type'}
    ) & frozenset(_editable_fields())


def field_group_key(field: str) -> str:
    """Return the canonical provenance/proposal group key for ``field``."""
    return _GROUP_OF_FIELD.get(field, field)


def group_fields_for_key(group_key: str) -> tuple[str, ...]:
    """Return all editable PublicCrop fields belonging to ``group_key``."""
    return _FIELDS_OF_GROUP.get(group_key, (group_key,))


def valid_provenance_group_keys() -> frozenset[str]:
    """Return every canonical group key eligible for field-level provenance."""
    return frozenset(field_group_key(field) for field in _editable_fields())


def is_group_inheritable(group_key: str) -> bool:
    """Whether a variety inherits ``group_key`` from its species-level entry."""
    inheritable = _inheritable_public_fields()
    return any(field in inheritable for field in group_fields_for_key(group_key))


def can_write_protected_public_crop(user: Any) -> bool:
    """Whether ``user`` may directly edit protected values or curation status."""
    return is_public_library_moderator(user)


def find_published_species_entry(
    public_crop: PublicCrop,
    *,
    lock: bool = False,
) -> PublicCrop | None:
    """Return the published species-level entry for a variety entry, if any."""
    if not (public_crop.variety or '').strip() or not public_crop.crop_species_id:
        return None
    queryset = (
        PublicCrop.objects
        .filter(
            crop_species_id=public_crop.crop_species_id,
            variety_normalized='',
            status=PublicCrop.STATUS_PUBLISHED,
        )
        .exclude(pk=public_crop.pk)
        .order_by('-updated_at', '-id')
    )
    if lock:
        queryset = queryset.select_for_update()
    return queryset.first()


def _clean_text(value: Any, *, field_name: str, max_length: int) -> str:
    if value is None:
        return ''
    if not isinstance(value, str):
        raise ApiValidationError({field_name: 'Must be a string.'})
    cleaned = value.strip()
    if len(cleaned) > max_length:
        raise ApiValidationError({
            field_name: f'Must be at most {max_length} characters.',
        })
    return cleaned


def validate_source_reference(raw: Any) -> dict[str, str]:
    """Validate and normalize one supporting source reference."""
    if not isinstance(raw, Mapping):
        raise ApiValidationError({'sources': 'Each source must be an object.'})
    unknown = sorted(set(raw) - _ALLOWED_SOURCE_KEYS)
    if unknown:
        raise ApiValidationError({
            'sources': f"Unsupported source fields: {', '.join(unknown)}",
        })
    url = _clean_text(raw.get('url'), field_name='url', max_length=MAX_SOURCE_URL_LENGTH)
    if url:
        parsed = urlparse(url)
        if parsed.scheme not in {'http', 'https'} or not parsed.netloc:
            raise ApiValidationError({'sources': 'Only valid http and https URLs are allowed.'})
    title = _clean_text(raw.get('title'), field_name='title', max_length=MAX_SOURCE_TITLE_LENGTH)
    note = _clean_text(raw.get('note'), field_name='note', max_length=MAX_SOURCE_NOTE_LENGTH)
    explicit_kind = _clean_text(raw.get('kind'), field_name='kind', max_length=40)
    kind = explicit_kind or SOURCE_KIND_OTHER
    if kind not in SOURCE_KIND_CHOICES:
        raise ApiValidationError({
            'sources': f"Invalid source kind '{kind}'.",
        })
    if not url and not title and not explicit_kind:
        raise ApiValidationError({
            'sources': 'Each source requires a source kind, a URL or a title.',
        })
    return {'url': url, 'title': title, 'kind': kind, 'note': note}


def _source_dedupe_key(source: Mapping[str, str]) -> tuple[str, str, str]:
    """Identity of a source; a kind-only source is distinguished by its kind."""
    url, title = source['url'], source['title']
    return (url, title, '' if url or title else source['kind'])


def validate_sources(raw: Any) -> list[dict[str, str]]:
    """Validate and deduplicate a list of supporting source references."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ApiValidationError({'sources': 'Sources must be a list.'})
    if len(raw) > MAX_SOURCES_PER_GROUP:
        raise ApiValidationError({
            'sources': f'At most {MAX_SOURCES_PER_GROUP} sources are allowed per field group.',
        })
    deduped: list[dict[str, str]] = []
    seen: set[tuple[str, str, str]] = set()
    for item in raw:
        cleaned = validate_source_reference(item)
        key = _source_dedupe_key(cleaned)
        if key not in seen:
            seen.add(key)
            deduped.append(cleaned)
    return deduped


def _validate_group_key(
    raw_key: Any, valid_keys: frozenset[str], *,
    error_field: str, row: GrowthDurationAliasMixin | None,
) -> str:
    if not isinstance(raw_key, str):
        raise ApiValidationError({error_field: 'Field group keys must be strings.'})
    if raw_key == GROWTH_DURATION_ALIAS:
        # Deprecated alias (#3500) for the default type's duration of ``row``, the entry
        # or crop described; a request serializer leaves it to the service to name it.
        if row is None:
            return raw_key
        return GROWTH_DURATION_FIELDS[row.default_growth_duration_type()]
    canonical = field_group_key(raw_key)
    if canonical not in valid_keys:
        raise ApiValidationError({error_field: f"Unsupported field group '{raw_key}'."})
    return canonical


def validate_moderator_provenance_updates(
    raw: Any, row: GrowthDurationAliasMixin | None = None,
) -> dict[str, dict[str, Any] | None]:
    """Validate moderator/admin provenance & protection updates keyed by group key."""
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise ApiValidationError({'field_provenance': 'Must be an object keyed by field group.'})
    valid_keys = valid_provenance_group_keys()
    cleaned: dict[str, dict[str, Any] | None] = {}
    for raw_key, spec in raw.items():
        group_key = _validate_group_key(
            raw_key, valid_keys, error_field='field_provenance', row=row,
        )
        if spec is None:
            cleaned[group_key] = None
            continue
        cleaned[group_key] = _validate_moderator_group_spec(group_key, spec)
    return cleaned


def _validate_moderator_group_spec(group_key: str, spec: Any) -> dict[str, Any]:
    if not isinstance(spec, Mapping):
        raise ApiValidationError({
            'field_provenance': f"Provenance for '{group_key}' must be an object or null.",
        })
    unknown = sorted(set(spec) - _ALLOWED_MODERATOR_GROUP_KEYS)
    if unknown:
        raise ApiValidationError({
            'field_provenance': f"Unsupported provenance keys for '{group_key}': "
            f"{', '.join(unknown)}",
        })
    status = spec.get('status', PROVENANCE_STATUS_COMMUNITY)
    if status not in PROVENANCE_STATUS_CHOICES:
        raise ApiValidationError({
            'field_provenance': f"Invalid provenance status '{status}' for '{group_key}'.",
        })
    protected = spec.get('protected', False)
    if not isinstance(protected, bool):
        raise ApiValidationError({
            'field_provenance': f"Protection flag for '{group_key}' must be a boolean.",
        })
    if protected and status not in PROVENANCE_REVIEWED_STATUSES:
        raise ApiValidationError({
            'field_provenance': (
                f"Field group '{group_key}' must be reviewed or curated to be protected."
            ),
        })
    return {
        'status': status,
        'protected': protected,
        'sources': validate_sources(spec.get('sources')),
        'scope': _clean_text(spec.get('scope'), field_name='scope', max_length=MAX_SCOPE_LENGTH),
    }


def validate_contributor_proposed_provenance(
    raw: Any, row: GrowthDurationAliasMixin | None = None,
) -> dict[str, dict[str, Any]]:
    """Validate contributor-supplied sources/scope on a proposal.

    Contributors may attach supporting sources and context, but can never
    self-assign ``status`` or ``protected`` flags.
    """
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise ApiValidationError({
            'proposed_provenance': 'Must be an object keyed by field group.',
        })
    valid_keys = valid_provenance_group_keys()
    cleaned: dict[str, dict[str, Any]] = {}
    for raw_key, spec in raw.items():
        group_key = _validate_group_key(
            raw_key, valid_keys, error_field='proposed_provenance', row=row,
        )
        if not isinstance(spec, Mapping):
            raise ApiValidationError({
                'proposed_provenance': f"Provenance for '{group_key}' must be an object.",
            })
        forbidden = sorted(set(spec) - _ALLOWED_CONTRIBUTOR_GROUP_KEYS)
        if forbidden:
            raise ApiValidationError({
                'proposed_provenance': (
                    f"Contributors cannot set {', '.join(forbidden)} on '{group_key}'."
                ),
            })
        sources = validate_sources(spec.get('sources'))
        scope = _clean_text(spec.get('scope'), field_name='scope', max_length=MAX_SCOPE_LENGTH)
        if sources or scope:
            cleaned[group_key] = {'sources': sources, 'scope': scope}
    return cleaned


def extract_contributor_provenance_from_raw(raw: Any) -> dict[str, dict[str, Any]]:
    """Strip review/protection flags when queueing an API-token edit payload."""
    if not isinstance(raw, Mapping):
        return {}
    stripped: dict[str, dict[str, Any]] = {}
    for key, spec in raw.items():
        if isinstance(spec, Mapping):
            stripped[key] = {
                field: spec[field]
                for field in ('sources', 'scope')
                if field in spec
            }
    return validate_contributor_proposed_provenance(stripped)


def _group_has_value(snapshot: Mapping[str, Any], group_key: str) -> bool:
    return any(
        not is_unset_crop_value(snapshot.get(field))
        for field in group_fields_for_key(group_key)
    )


def _entry_has_group_value(entry: PublicCrop, group_key: str) -> bool:
    from farm.models.crops import get_crop_field_value

    return any(
        not is_unset_crop_value(get_crop_field_value(entry, field))
        for field in group_fields_for_key(group_key)
    )


def sanitize_provenance_entry(
    raw_entry: Mapping[str, Any],
    *,
    inherited: bool = False,
    inherited_from: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Return a privacy-safe public representation of one group provenance record."""
    data = {
        key: copy.deepcopy(value)
        for key, value in raw_entry.items()
        if key not in _INTERNAL_PROVENANCE_KEYS
    }
    status = data.get('status') or PROVENANCE_STATUS_COMMUNITY
    sources = list(data.get('sources') or [])
    data['status'] = status
    data['protected'] = bool(data.get('protected'))
    data['sources'] = sources
    data['scope'] = data.get('scope') or ''
    data['author_label'] = data.get('author_label') or ''
    data['reviewed_by_label'] = data.get('reviewed_by_label') or ''
    data['reviewed_at'] = data.get('reviewed_at')
    data['revision'] = data.get('revision')
    data['updated_at'] = data.get('updated_at')
    data['source_provided'] = bool(sources)
    data['moderator_reviewed'] = status in PROVENANCE_REVIEWED_STATUSES
    data['inherited'] = inherited
    data['inherited_from'] = inherited_from
    return data


def sanitize_field_provenance_map(raw_map: Mapping[str, Any] | None) -> dict[str, dict[str, Any]]:
    """Sanitize a stored ``field_provenance`` mapping for public API output."""
    if not isinstance(raw_map, Mapping):
        return {}
    return {
        group_key: sanitize_provenance_entry(entry)
        for group_key, entry in raw_map.items()
        if isinstance(entry, Mapping)
    }


def _entry_ref(entry: PublicCrop) -> dict[str, Any]:
    return {'id': entry.pk, 'label': format_crop_display_name(entry.name, entry.variety)}


def effective_group_provenance(
    public_crop: PublicCrop,
    group_key: str,
    *,
    species_entry: PublicCrop | None = None,
) -> dict[str, Any] | None:
    """Resolve effective sanitized provenance for ``group_key``, including inheritance."""
    own_map = (
        public_crop.field_provenance
        if isinstance(public_crop.field_provenance, Mapping) else {}
    )
    own = own_map.get(group_key)
    if isinstance(own, Mapping) and _entry_has_group_value(public_crop, group_key):
        return sanitize_provenance_entry(own, inherited=False, inherited_from=None)
    if (
        species_entry is not None
        and (public_crop.variety or '').strip()
        and is_group_inheritable(group_key)
    ):
        species_map = (
            species_entry.field_provenance
            if isinstance(species_entry.field_provenance, Mapping) else {}
        )
        inherited_entry = species_map.get(group_key)
        if (
            isinstance(inherited_entry, Mapping)
            and _entry_has_group_value(species_entry, group_key)
        ):
            return sanitize_provenance_entry(
                inherited_entry,
                inherited=True,
                inherited_from=_entry_ref(species_entry),
            )
    if isinstance(own, Mapping):
        return sanitize_provenance_entry(own, inherited=False, inherited_from=None)
    return None


def effective_field_provenance_map(
    public_crop: PublicCrop,
    *,
    species_entry: PublicCrop | None = None,
) -> dict[str, dict[str, Any]]:
    """Merge own and inherited species provenance into one sanitized map."""
    result = sanitize_field_provenance_map(public_crop.field_provenance)
    if species_entry is None or not (public_crop.variety or '').strip():
        return result
    species_map = (
        species_entry.field_provenance
        if isinstance(species_entry.field_provenance, Mapping) else {}
    )
    ref = _entry_ref(species_entry)
    for group_key, entry in species_map.items():
        if not isinstance(entry, Mapping) or not is_group_inheritable(group_key):
            continue
        if _entry_has_group_value(public_crop, group_key):
            continue
        if _entry_has_group_value(species_entry, group_key):
            result[group_key] = sanitize_provenance_entry(
                entry, inherited=True, inherited_from=ref,
            )
    return result


def is_group_protected_in_map(raw_map: Mapping[str, Any], group_key: str) -> bool:
    """Whether a raw ``field_provenance`` mapping marks ``group_key`` as protected."""
    meta = raw_map.get(group_key)
    return isinstance(meta, Mapping) and bool(meta.get('protected'))


def is_group_protected_on_entry(entry: PublicCrop | None, group_key: str) -> bool:
    """Whether ``entry`` directly marks ``group_key`` as protected."""
    if entry is None:
        return False
    raw = entry.field_provenance if isinstance(entry.field_provenance, Mapping) else {}
    meta = raw.get(group_key)
    return isinstance(meta, Mapping) and bool(meta.get('protected'))


def is_group_effectively_protected(
    public_crop: PublicCrop,
    group_key: str,
    *,
    species_entry: PublicCrop | None = None,
) -> tuple[bool, bool]:
    """Return ``(is_protected, inherited_from_species)`` for ``group_key``."""
    if is_group_protected_on_entry(public_crop, group_key):
        return True, False
    if (
        species_entry is not None
        and (public_crop.variety or '').strip()
        and is_group_inheritable(group_key)
        and is_group_protected_on_entry(species_entry, group_key)
    ):
        return True, True
    return False, False


def protected_groups_touched(
    public_crop: PublicCrop,
    changed_fields: Iterable[str],
    *,
    species_entry: PublicCrop | None = None,
) -> list[str]:
    """Return sorted protected group keys touched by ``changed_fields``.

    Includes both directly protected groups on ``public_crop`` and protected
    inheritable groups on its published species-level entry.
    """
    groups = {field_group_key(field) for field in changed_fields}
    return sorted(
        group_key
        for group_key in groups
        if is_group_effectively_protected(public_crop, group_key, species_entry=species_entry)[0]
    )


def is_group_status_on_entry_reviewed(entry: PublicCrop | None, group_key: str) -> bool:
    """Whether ``entry`` directly records a reviewed or curated status for ``group_key``."""
    if entry is None:
        return False
    raw = entry.field_provenance if isinstance(entry.field_provenance, Mapping) else {}
    meta = raw.get(group_key)
    return isinstance(meta, Mapping) and meta.get('status') in PROVENANCE_REVIEWED_STATUSES


def is_group_effectively_reviewed(
    public_crop: PublicCrop,
    group_key: str,
    *,
    species_entry: PublicCrop | None = None,
) -> bool:
    """Whether ``group_key`` is reviewed or curated, directly or inherited from the species.

    Mirrors :func:`is_group_effectively_protected`: an inheritable group of a
    variety also counts when its published species-level entry marks it.
    """
    if is_group_status_on_entry_reviewed(public_crop, group_key):
        return True
    return bool(
        species_entry is not None
        and (public_crop.variety or '').strip()
        and is_group_inheritable(group_key)
        and is_group_status_on_entry_reviewed(species_entry, group_key)
    )


def reviewed_or_protected_groups_touched(
    public_crop: PublicCrop,
    changed_fields: Iterable[str],
    *,
    species_entry: PublicCrop | None = None,
) -> list[str]:
    """Return sorted group keys touched by ``changed_fields`` that are protected,
    reviewed or curated, including what a variety inherits from its species entry.
    """
    groups = {field_group_key(field) for field in changed_fields}
    return sorted(
        group_key
        for group_key in groups
        if is_group_effectively_protected(public_crop, group_key, species_entry=species_entry)[0]
        or is_group_effectively_reviewed(public_crop, group_key, species_entry=species_entry)
    )


def new_variety_overrides_protected_general_groups(
    crop_species: Any,
    draft_payload: Mapping[str, Any],
    *,
    species_entry: PublicCrop | None = None,
) -> list[str]:
    """Protected general-entry groups that a new variety payload would override."""
    from farm.models.crops import get_crop_field_value
    from farm.services.public_crops import find_general_public_crop

    general = species_entry
    if general is None and crop_species is not None:
        general = find_general_public_crop(crop_species)
    if general is None:
        return []
    raw_prov = general.field_provenance if isinstance(general.field_provenance, Mapping) else {}
    overridden: list[str] = []
    for group_key, meta in raw_prov.items():
        if not (isinstance(meta, Mapping) and meta.get('protected')):
            continue
        if not is_group_inheritable(group_key):
            continue
        if _payload_overrides_group(general, group_key, draft_payload, get_crop_field_value):
            overridden.append(group_key)
    return sorted(overridden)


def _payload_overrides_group(
    general: PublicCrop,
    group_key: str,
    draft_payload: Mapping[str, Any],
    get_field_value: Any,
) -> bool:
    for field in group_fields_for_key(group_key):
        if field not in draft_payload:
            continue
        proposed_val = draft_payload[field]
        if is_unset_crop_value(proposed_val):
            continue
        general_val = json_safe(get_field_value(general, field))
        if not same_snapshot_value(json_safe(proposed_val), general_val, field=field):
            return True
    return False


def _build_stored_provenance_entry(
    *,
    status: str,
    protected: bool,
    sources: list[dict[str, str]],
    scope: str,
    author: Any,
    reviewer: Any,
    revision: int,
    now_iso: str,
    existing: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    if author is not None:
        author_label = get_public_user_label(author)
        author_id = getattr(author, 'id', None)
    elif existing is not None:
        author_label = existing.get('author_label') or ''
        author_id = existing.get('author_id')
    else:
        author_label = ''
        author_id = None
    is_reviewed = status in PROVENANCE_REVIEWED_STATUSES
    return {
        'status': status,
        'protected': bool(protected and is_reviewed),
        'sources': copy.deepcopy(sources),
        'scope': scope,
        'author_label': author_label,
        'author_id': author_id,
        'reviewed_by_label': get_public_user_label(reviewer) if (is_reviewed and reviewer) else '',
        'reviewed_by_id': getattr(reviewer, 'id', None) if (is_reviewed and reviewer) else None,
        'reviewed_at': now_iso if is_reviewed else None,
        'revision': revision,
        'updated_at': now_iso,
    }


def apply_provenance_for_edit(
    existing_provenance: Mapping[str, Any] | None,
    *,
    changed_fields: Iterable[str],
    provenance_updates: Mapping[str, dict[str, Any] | None] | None,
    current_snapshot: Mapping[str, Any],
    user: Any,
    new_version: int,
    is_moderator: bool,
    proposal_author: Any = None,
    proposed_provenance: Mapping[str, Any] | None = None,
) -> tuple[dict[str, Any], bool]:
    """Compute next ``field_provenance`` for a value and/or curation edit.

    Guarantees that a changed value never inherits a stale citation, verified
    badge, or protection flag from the previous value.
    """
    before = (
        copy.deepcopy(dict(existing_provenance))
        if isinstance(existing_provenance, Mapping) else {}
    )
    next_prov = copy.deepcopy(before)
    updates = dict(provenance_updates or {}) if is_moderator else {}
    proposed = dict(proposed_provenance or {})
    changed_groups = {field_group_key(field) for field in changed_fields}
    now_iso = timezone.now().isoformat()

    for group_key in changed_groups:
        _apply_changed_group_provenance(
            next_prov, group_key, updates=updates, proposed=proposed,
            current_snapshot=current_snapshot, user=user,
            proposal_author=proposal_author, new_version=new_version, now_iso=now_iso,
        )

    for group_key, spec in updates.items():
        if group_key in changed_groups:
            continue
        _apply_metadata_only_provenance(
            next_prov, group_key, spec=spec, before=before,
            current_snapshot=current_snapshot, user=user,
            new_version=new_version, now_iso=now_iso,
        )

    for group_key in list(next_prov):
        if not _group_has_value(current_snapshot, group_key):
            next_prov.pop(group_key, None)

    return next_prov, next_prov != before


def _apply_changed_group_provenance(
    next_prov: dict[str, Any],
    group_key: str,
    *,
    updates: Mapping[str, dict[str, Any] | None],
    proposed: Mapping[str, Any],
    current_snapshot: Mapping[str, Any],
    user: Any,
    proposal_author: Any,
    new_version: int,
    now_iso: str,
) -> None:
    if group_key in updates:
        spec = updates[group_key]
        if spec is None or not _group_has_value(current_snapshot, group_key):
            next_prov.pop(group_key, None)
            return
        next_prov[group_key] = _build_stored_provenance_entry(
            status=spec['status'],
            protected=spec['protected'],
            sources=spec['sources'],
            scope=spec['scope'],
            author=proposal_author or user,
            reviewer=user,
            revision=new_version,
            now_iso=now_iso,
        )
        return
    contrib = proposed.get(group_key)
    if (
        isinstance(contrib, Mapping)
        and (contrib.get('sources') or contrib.get('scope'))
        and _group_has_value(current_snapshot, group_key)
    ):
        # Contributor-supplied sources stay unreviewed community evidence until
        # a moderator explicitly reviews or curates the group.
        next_prov[group_key] = _build_stored_provenance_entry(
            status=PROVENANCE_STATUS_COMMUNITY,
            protected=False,
            sources=list(contrib.get('sources') or []),
            scope=str(contrib.get('scope') or ''),
            author=proposal_author or user,
            reviewer=None,
            revision=new_version,
            now_iso=now_iso,
        )
        return
    # Never carry over stale provenance/protection onto a changed value.
    next_prov.pop(group_key, None)


def _apply_metadata_only_provenance(
    next_prov: dict[str, Any],
    group_key: str,
    *,
    spec: dict[str, Any] | None,
    before: Mapping[str, Any],
    current_snapshot: Mapping[str, Any],
    user: Any,
    new_version: int,
    now_iso: str,
) -> None:
    if spec is None:
        next_prov.pop(group_key, None)
        return
    if not _group_has_value(current_snapshot, group_key):
        raise ApiValidationError({
            'field_provenance': f"Cannot set provenance on empty field group '{group_key}'.",
        })
    if (
        spec['status'] == PROVENANCE_STATUS_COMMUNITY
        and not spec['sources']
        and not spec['scope']
        and not spec['protected']
    ):
        next_prov.pop(group_key, None)
        return
    prev = before.get(group_key) if isinstance(before.get(group_key), Mapping) else None
    next_prov[group_key] = _build_stored_provenance_entry(
        status=spec['status'],
        protected=spec['protected'],
        sources=spec['sources'],
        scope=spec['scope'],
        author=None if prev is not None else user,
        reviewer=user,
        revision=new_version,
        now_iso=now_iso,
        existing=prev,
    )


def apply_provenance_for_revert(
    current_provenance: Mapping[str, Any] | None,
    target_revision_provenance: Mapping[str, Any] | None,
    *,
    changed_fields: Iterable[str],
    restored_snapshot: Mapping[str, Any],
    target_has_recorded_provenance: bool,
) -> dict[str, Any]:
    """Restore revision-bound provenance on conflict-aware version revert.

    If the target revision carries its own provenance snapshot, restore it for
    every populated group. If the target revision predates provenance tracking
    (empty snapshot), preserve current provenance only for groups whose values
    did not change and drop provenance for groups whose values reverted so a
    newer badge is never attached to an older unverified value.
    """
    current = (
        copy.deepcopy(dict(current_provenance))
        if isinstance(current_provenance, Mapping) else {}
    )
    target = (
        copy.deepcopy(dict(target_revision_provenance))
        if isinstance(target_revision_provenance, Mapping) else {}
    )
    changed_groups = {field_group_key(field) for field in changed_fields}

    if target_has_recorded_provenance or target:
        restored = copy.deepcopy(target)
    else:
        restored = {
            group_key: meta
            for group_key, meta in current.items()
            if group_key not in changed_groups
        }

    for group_key in list(restored):
        if not _group_has_value(restored_snapshot, group_key):
            restored.pop(group_key, None)
    return restored


def _erase_account_from_map(raw_map: Any, user_id: int) -> bool:
    if not isinstance(raw_map, dict):
        return False
    changed = False
    for entry in raw_map.values():
        if not isinstance(entry, dict):
            continue
        if entry.get('author_id') == user_id:
            entry['author_id'] = None
            entry['author_label'] = ''
            changed = True
        if entry.get('reviewed_by_id') == user_id:
            entry['reviewed_by_id'] = None
            entry['reviewed_by_label'] = ''
            changed = True
    return changed


def erase_account_from_provenance(user_id: int) -> None:
    """Remove a deleted account's id and public-name snapshot from stored provenance (#2307).

    Sources, scope, review status, protection and revision numbers stay, so
    the curation state of public entries is unchanged. Only entries whose
    stored ``author_id``/``reviewed_by_id`` is exactly this account change.

    :param user_id: Primary key of the account being deleted.
    :return: None.
    """
    for model in (PublicCrop, PublicCropRevision):
        rows = model._base_manager.exclude(field_provenance={}).only('id', 'field_provenance')
        changed = []
        for row in rows.iterator(chunk_size=500):
            if _erase_account_from_map(row.field_provenance, user_id):
                changed.append(row)
            if len(changed) >= 500:
                model._base_manager.bulk_update(changed, ['field_provenance'])
                changed = []
        if changed:
            model._base_manager.bulk_update(changed, ['field_provenance'])
