"""Library history that still names the single ``growth_duration_days`` (#3500).

Entries have one growth duration per cultivation type since farm 0241. Their
revisions and change proposals from before are never rewritten: they are read
as if they had named the type's own field, so a comparison, a review or a
restore meets one spelling only. Only a row that names the old field costs a
query, and a whole result page shares it.

A revision's snapshot carries the cultivation types itself. A proposal means
the types it proposes, else those of the entry version it was made for, else
the entry's. A variety without own types uses its general entry's.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import TYPE_CHECKING, Any, NamedTuple

from farm.growth_durations import (
    GROWTH_DURATION_ALIAS,
    GROWTH_DURATION_FIELDS,
    PRE_CULTIVATION,
    growth_duration_type,
    names_growth_duration_alias,
    rename_growth_duration_alias,
    upgrade_growth_duration_snapshot,
)

if TYPE_CHECKING:
    from farm.models import PublicCropChangeProposal

PROPOSAL_JSON_FIELDS = (
    'proposed_data', 'base_state', 'consolidation_events', 'routing', 'revert_result',
    'group_decisions', 'proposed_provenance', 'approval_undo_snapshot',
)
REVISION_JSON_FIELDS = ('snapshot', 'field_provenance', 'changed_fields')
_TYPE_FIELDS = ('cultivation_types', 'cultivation_type')


class EntryTypes(NamedTuple):
    cultivation_types: list[str] | None
    cultivation_type: str

    @property
    def named(self) -> bool:
        return bool(self.cultivation_types or self.cultivation_type)


_NO_TYPES = EntryTypes(None, '')


def _types_in(values: Any) -> EntryTypes:
    if not isinstance(values, Mapping):
        return _NO_TYPES
    types, default = (values.get(field) for field in _TYPE_FIELDS)
    return EntryTypes(
        types if isinstance(types, list) else None, default if isinstance(default, str) else '',
    )


class _Row:
    """One result row, a model instance or a ``values()`` dict, without loading more of it."""

    def __init__(self, row: Any) -> None:
        self._values: dict[str, Any] = row if isinstance(row, dict) else row.__dict__

    def get(self, name: str) -> Any:
        return self._values.get(name)

    def names_alias(self, fields: Iterable[str]) -> bool:
        return any(names_growth_duration_alias(self._values.get(name)) for name in fields)

    def replace(self, fields: Iterable[str], change: Callable[[str, Any], Any]) -> None:
        for name in fields:
            if self._values.get(name):
                self._values[name] = change(name, self._values[name])


def _current_types(entry_ids: Iterable[int]) -> dict[int, tuple[EntryTypes, EntryTypes]]:
    """``(own, general)`` types per entry; the general ones only where the own are missing."""
    from farm.models import PublicCrop
    from farm.services.public_crops import general_public_crops_by_species

    rows = list(PublicCrop.objects.filter(pk__in=set(entry_ids)).values_list(
        'pk', 'variety_normalized', 'crop_species_id', *_TYPE_FIELDS,
    ))
    general = {
        species_id: EntryTypes(entry.cultivation_types, entry.cultivation_type)
        for species_id, entry in general_public_crops_by_species({
            species_id for _pk, variety, species_id, *_types in rows if variety and species_id
        }).items()
    }
    return {
        pk: (EntryTypes(*types), general.get(species_id, _NO_TYPES) if variety else _NO_TYPES)
        for pk, variety, species_id, *types in rows
    }


def _base_types(keys: set[tuple[int, int]]) -> dict[tuple[int, int], EntryTypes]:
    """The types of each ``(entry, version)``, from its revision."""
    from farm.models import PublicCropRevision

    if not keys:
        return {}
    rows = PublicCropRevision.objects.filter(
        public_crop_id__in={entry for entry, _version in keys},
        version__in={version for _entry, version in keys},
    ).values_list('public_crop_id', 'version', *(f'snapshot__{name}' for name in _TYPE_FIELDS))
    return {
        (entry, version): _types_in(dict(zip(_TYPE_FIELDS, types, strict=True)))
        for entry, version, *types in rows
    }


def _first_named(*candidates: EntryTypes) -> str:
    for types in candidates:
        if types.named:
            return growth_duration_type(*types)
    return PRE_CULTIVATION


def _base_version(row: _Row) -> int | None:
    version = row.get('base_version')
    if version is None and isinstance(row.get('proposed_data'), dict):
        version = row.get('proposed_data').get('_restore_base_version')
    return version


def upgrade_proposals(rows: Sequence[Any]) -> None:
    """Let old change proposals among ``rows`` name the growth duration they mean."""
    legacy = [
        row for row in map(_Row, rows) if row.names_alias(PROPOSAL_JSON_FIELDS)
    ]
    if not legacy:
        return
    current = _current_types(
        row.get('public_crop_id') for row in legacy if row.get('public_crop_id')
    )
    at_base = _base_types({
        (row.get('public_crop_id'), _base_version(row)) for row in legacy
        if row.get('public_crop_id') and _base_version(row) is not None
    })
    for row in legacy:
        own, general = current.get(row.get('public_crop_id'), (_NO_TYPES, _NO_TYPES))
        base = at_base.get((row.get('public_crop_id'), _base_version(row)), _NO_TYPES)
        based_on = _first_named(base, own, general)
        proposed = _types_in(row.get('proposed_data'))
        meant = growth_duration_type(
            proposed.cultivation_types, proposed.cultivation_type or based_on,
        ) if proposed.named else based_on

        def change(name: str, value: Any, based_on: str = based_on, meant: str = meant) -> Any:
            renamed = rename_growth_duration_alias(value, meant)
            if name == 'base_state':
                return _base_state(value, renamed, based_on, meant)
            if name == 'proposed_data' and '_variety_parent' in value:
                # The decision on the parent is resolved with the parent's types when applied.
                renamed['_variety_parent'] = value['_variety_parent']
            return renamed

        row.replace(PROPOSAL_JSON_FIELDS, change)


def _base_state(
    stored: Mapping[str, Any], renamed: dict[str, Any], based_on: str, meant: str,
) -> dict[str, Any]:
    """The base of a proposal that also changes the type its one duration counts for.

    The recorded value was the previous type's; the proposed one's was not known.
    """
    fields = stored.get('fields')
    if based_on == meant or not isinstance(fields, Mapping) or GROWTH_DURATION_ALIAS not in fields:
        return renamed
    unset = {'value': None, 'effective': None, 'inherited_from': None, 'inherited_version': None}
    return {**renamed, 'fields': {
        **renamed['fields'],
        GROWTH_DURATION_FIELDS[based_on]: fields[GROWTH_DURATION_ALIAS],
        GROWTH_DURATION_FIELDS[meant]: unset,
    }}


def upgrade_group_decisions(decisions: Any, proposal: PublicCropChangeProposal) -> Any:
    """Decisions stored beside ``proposal`` (an AI suggestion) with its own group names."""
    if not names_growth_duration_alias(decisions):
        return decisions
    proposed = proposal.proposed_data or {}
    meant = next(
        (item for item, field in GROWTH_DURATION_FIELDS.items() if field in proposed), None,
    ) or proposal.public_crop.default_growth_duration_type()
    return rename_growth_duration_alias(decisions, meant)


def upgrade_revisions(rows: Sequence[Any]) -> None:
    """Let old entry revisions among ``rows`` name the growth duration they hold."""
    legacy = [row for row in map(_Row, rows) if row.names_alias(REVISION_JSON_FIELDS)]
    without_types = {
        row.get('public_crop_id') for row in legacy
        if not _types_in(row.get('snapshot')).named and row.get('public_crop_id')
    }
    current = _current_types(without_types) if without_types else {}
    for row in legacy:
        own, general = current.get(row.get('public_crop_id'), (_NO_TYPES, _NO_TYPES))
        in_snapshot = _types_in(row.get('snapshot'))
        # A snapshot without types is a variety's: its general entry decides.
        others = general if row.get('snapshot') else _first_of(own, general)
        meant = _first_named(in_snapshot, others)

        def change(
            name: str, value: Any, in_snapshot: EntryTypes = in_snapshot,
            others: EntryTypes = others, meant: str = meant,
        ) -> Any:
            if name == 'snapshot':
                return upgrade_growth_duration_snapshot(value, others._asdict())
            if name == 'changed_fields':
                return _changed_fields(value, in_snapshot, meant)
            return rename_growth_duration_alias(value, meant)

        row.replace(REVISION_JSON_FIELDS, change)


def _first_of(*candidates: EntryTypes) -> EntryTypes:
    return next((types for types in candidates if types.named), _NO_TYPES)


def _changed_fields(changes: Any, now: EntryTypes, meant: str) -> Any:
    """A version that moved the duration to another type cleared it on the previous one."""
    if not isinstance(changes, list):
        return changes
    by_field = {
        item['field']: item for item in changes if isinstance(item, Mapping) and 'field' in item
    }
    old = by_field.get(GROWTH_DURATION_ALIAS)
    if old is None:
        return changes
    previous = _types_in({
        field: by_field[field].get('old_value') if field in by_field else value
        for field, value in zip(_TYPE_FIELDS, now, strict=True)
    })
    before = growth_duration_type(*previous) if previous.named else meant
    if before == meant:
        moved = [{**old, 'field': GROWTH_DURATION_FIELDS[meant]}]
    else:
        moved = [
            {**old, 'field': GROWTH_DURATION_FIELDS[before], 'new_value': None},
            {**old, 'field': GROWTH_DURATION_FIELDS[meant], 'old_value': None},
        ]
    return [entry for item in changes for entry in (moved if item is old else [item])]
