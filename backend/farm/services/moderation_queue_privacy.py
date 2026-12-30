"""Moderation queue responses without personal data, for API tokens and MCP connections (#2750).

A token or an OAuth connection passes what it reads on to an external AI
provider, which neither the contributors nor the other moderators agreed to.
A technical review needs no person: contributors appear only as a label that
is meaningful within one response (``contributor_1``), moderators and other
actors not at all, and free text written about or by people is replaced by a
flag that points the moderator to the app. Everything is built from allowlists,
so a new key in a stored record stays out until someone adds it here.
Browser sessions keep the full responses (``farm/services/moderation_queue.py``).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from config.languages import explicit_ui_language
from farm.models import PublicCropChangeProposal

CONTRIBUTOR_LABEL_PREFIX = 'contributor_'
# System-composed summaries; a contributor's reason follows the separator.
SYSTEM_SUMMARY_PREFIXES = (
    'Update awaiting moderation:',
    'New publish awaiting moderation:',
    'Direct edit awaiting moderation',
)
SUMMARY_REASON_SEPARATOR = ' — '

_PROVENANCE_PERSON_KEYS = frozenset({
    'author_label',
    'author_id',
    'reviewed_by_label',
    'reviewed_by_id',
})
_CONSOLIDATION_EVENT_KEYS = (
    'at',
    'revision',
    'action',
    'origin_api',
    'origin_declared_agent',
    'changed_fields',
    'cancelled_groups',
    'merged_proposal_id',
)
_MERGE_CANDIDATE_KEYS = (
    'proposal_id',
    'kind',
    'public_crop_id',
    'public_crop_label',
    'revision',
    'fields',
    'match_reason',
    'can_merge',
    'blocks_bulk_approval',
    'created_at',
    'updated_at',
)
_PROPOSAL_DECISION_KEYS = (
    'event_type',
    'proposal_id',
    'status',
    'kind',
    'reviewed_at',
)
_STATUS_CHANGE_KEYS = ('event_type', 'from_status', 'to_status', 'reason', 'created_at')


class ContributorLabels:
    """Neutral contributor labels, numbered in order of appearance within one response."""

    def __init__(self) -> None:
        self._labels: dict[int, str] = {}

    def label(self, user_id: int | None) -> str | None:
        """Return the label of ``user_id``; ``None`` when the account no longer exists."""
        if user_id is None:
            return None
        if user_id not in self._labels:
            self._labels[user_id] = f'{CONTRIBUTOR_LABEL_PREFIX}{len(self._labels) + 1}'
        return self._labels[user_id]

    def contributor(
        self,
        user_id: int | None,
        *,
        language: str | None = None,
    ) -> dict[str, str | None]:
        """Return the contributor object of a minimized response.

        Adds only the contributor's explicit UI language setting (``None`` when
        ``auto``, missing or deleted) alongside the neutral label (#3163).
        """
        return {'label': self.label(user_id), 'language': language}


def _has_text(value: Any) -> bool:
    return bool(str(value or '').strip())


def _pick(record: Mapping[str, Any], keys: Iterable[str]) -> dict[str, Any]:
    return {key: record[key] for key in keys if key in record}


def minimal_summary(summary: str) -> tuple[str, bool]:
    """Return the system-composed part of ``summary`` and whether contributor text was cut.

    A summary the contributor wrote, or the reason they appended to a composed
    one, is their own explanation and stays in the app.
    """
    text = summary or ''
    if not text.startswith(SYSTEM_SUMMARY_PREFIXES):
        return '', _has_text(text)
    head, separator, _reason = text.partition(SUMMARY_REASON_SEPARATOR)
    return head, bool(separator)


def without_people(value: Any) -> Any:
    """Return ``value`` without author and reviewer names or IDs, at any depth.

    Provenance records (``field_provenance``, ``current_provenance``) name the
    author and the reviewing moderator of a field group.
    """
    if isinstance(value, Mapping):
        return {
            key: without_people(item)
            for key, item in value.items()
            if key not in _PROVENANCE_PERSON_KEYS
        }
    if isinstance(value, list | tuple):
        return [without_people(item) for item in value]
    return value


def minimal_group_decisions(records: Any) -> list[dict[str, Any]]:
    """Field-group decisions without the moderator's note, flagged by ``has_note``."""
    return [
        {
            'group': record.get('group'),
            'fields': list(record.get('fields') or ()),
            'decision': record.get('decision'),
            'has_note': _has_text(record.get('note')),
        }
        for record in records or ()
        if isinstance(record, Mapping)
    ]


def minimal_consolidation_events(events: Any) -> list[dict[str, Any]]:
    """The proposal's consolidation trail, limited to its technical keys."""
    return [
        _pick(event, _CONSOLIDATION_EVENT_KEYS)
        for event in events or ()
        if isinstance(event, Mapping)
    ]


def minimal_merge_candidates(
    candidates: Iterable[Mapping[str, Any]],
    labels: ContributorLabels,
) -> list[dict[str, Any]]:
    """Merge candidates with a contributor label instead of the contributor's identity.

    ``match_reason`` and ``can_merge`` still say whether a candidate comes from
    the same contributor; the label makes it visible across candidates.
    """
    items = list(candidates)
    proposers = {
        proposal.pk: proposal.proposed_by
        for proposal in (
            PublicCropChangeProposal.objects
            .filter(pk__in=[item.get('proposal_id') for item in items])
            .select_related('proposed_by__project_settings')
        )
    } if items else {}
    return [
        {
            **_pick(item, _MERGE_CANDIDATE_KEYS),
            'contributor': labels.contributor(
                proposer.pk if (proposer := proposers.get(item.get('proposal_id'))) else None,
                language=explicit_ui_language(proposer) or None,
            ),
        }
        for item in items
    ]


def minimal_review(
    review: Mapping[str, Any],
    merge_candidates: list[dict[str, Any]],
) -> dict[str, Any]:
    """The field-level review without the contributor's note, decision notes and suggestion.

    A suggested decision (#2751) is for the moderator in the app only.
    """
    data = without_people({
        key: value for key, value in review.items()
        if key not in {
            'contributor_note',
            'decisions',
            'merge_candidates',
            'ai_suggestion',
            'earlier_declined_values',
        }
    })
    data['has_contributor_note'] = _has_text(review.get('contributor_note'))
    data['decisions'] = minimal_group_decisions(review.get('decisions'))
    data['merge_candidates'] = merge_candidates
    return data


def minimal_decision_history(history: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Past decisions and status changes without moderator names and notes."""
    minimal: list[dict[str, Any]] = []
    for event in history:
        if event.get('event_type') == 'proposal_decision':
            summary, has_reason = minimal_summary(event.get('summary') or '')
            minimal.append({
                **_pick(event, _PROPOSAL_DECISION_KEYS),
                'summary': summary,
                'has_contributor_reason': has_reason,
                'has_review_note': _has_text(event.get('review_note')),
                'group_decisions': minimal_group_decisions(event.get('group_decisions')),
            })
        elif event.get('event_type') == 'status_change':
            minimal.append({
                **_pick(event, _STATUS_CHANGE_KEYS),
                'has_note': _has_text(event.get('note')),
            })
    return minimal
