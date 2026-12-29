"""Contributor-facing crop-library contribution queries and serialization helpers (#2502).

Serves both "My contributions" (own contributions across projects) and the
project-admin read-only "Contributions from this project" view across REST
(session and project API tokens) and remote MCP tools.

Privacy and tenancy invariants:
- Project view is strictly filtered to ``source_project=project``; contributions
  a member made from another project or outside any project are never included.
- Contributors are never represented by email address or username.
- Only contributor-visible moderator feedback (``review_note`` and
  ``group_decisions`` notes) is ever returned; any moderator-internal notes are
  excluded by allowlist.
"""

from __future__ import annotations

from typing import Any

from django.db.models import Count, Q, QuerySet

from accounts.public_identity import get_public_user_label
from farm.models import Project, ProjectMembership, PublicCropChangeProposal
from farm.services import moderation_queue
from farm.services.crop_display import format_public_crop_label

CONTRIBUTION_STATUS_ALL = 'all'
CONTRIBUTION_STATUS_ORDER: tuple[str, ...] = (
    PublicCropChangeProposal.STATUS_PENDING,
    PublicCropChangeProposal.STATUS_APPROVED,
    PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
    PublicCropChangeProposal.STATUS_REJECTED,
    PublicCropChangeProposal.STATUS_WITHDRAWN,
    PublicCropChangeProposal.STATUS_CLOSED,
    PublicCropChangeProposal.STATUS_MERGED,
    # Published directly without a moderator decision, and its undo (#2419).
    PublicCropChangeProposal.STATUS_LIVE,
    PublicCropChangeProposal.STATUS_REVERTED,
)
LIVE_CONTRIBUTION_STATUSES = frozenset({
    PublicCropChangeProposal.STATUS_LIVE, PublicCropChangeProposal.STATUS_REVERTED,
})
CONTRIBUTION_STATUS_FILTER_CHOICES: tuple[str, ...] = (
    CONTRIBUTION_STATUS_ALL,
    *CONTRIBUTION_STATUS_ORDER,
)


def can_read_project_contributions(user: Any, project_id: int) -> bool:
    """Whether ``user`` reads "Contributions from this project" with its moderator notes."""
    return ProjectMembership.objects.filter(
        user=user, project_id=project_id, role=ProjectMembership.ROLE_ADMIN,
    ).exists()


def contributions_base_queryset() -> QuerySet[PublicCropChangeProposal]:
    """Return proposals with all FK relations prefetched for constant-query list views."""
    return (
        PublicCropChangeProposal.objects.select_related(
            'public_crop',
            'public_crop__crop_species',
            'proposed_by__public_profile',
            'reviewed_by__public_profile',
            'source_project',
            'merged_into',
            'merged_into__public_crop',
            'merged_into__public_crop__crop_species',
            'paired_contribution',
        )
        .prefetch_related(
            'public_crop__crop_species__translations',
            'merged_into__public_crop__crop_species__translations',
        )
    )


def own_contributions_queryset(user: Any) -> QuerySet[PublicCropChangeProposal]:
    """Return all crop-library contributions submitted by ``user``."""
    return contributions_base_queryset().filter(proposed_by=user)


def project_contributions_queryset(project: Project) -> QuerySet[PublicCropChangeProposal]:
    """Return all crop-library contributions submitted specifically from ``project``."""
    return contributions_base_queryset().filter(source_project=project)


def apply_contribution_crop_filters(
    queryset: QuerySet[PublicCropChangeProposal],
    *,
    crop_species_id: int | None = None,
    public_crop_id: int | None = None,
    search: str | None = None,
) -> QuerySet[PublicCropChangeProposal]:
    """Filter contributions by crop species, target library entry, or crop name search."""
    filtered = queryset
    if crop_species_id is not None:
        filtered = filtered.filter(public_crop__crop_species_id=crop_species_id)
    if public_crop_id is not None:
        filtered = filtered.filter(public_crop_id=public_crop_id)
    if search:
        filtered = filtered.filter(
            Q(public_crop__name__icontains=search)
            | Q(public_crop__variety__icontains=search)
            | Q(public_crop__crop_species__name__icontains=search)
            | Q(summary__icontains=search),
        )
    return filtered


def apply_contribution_status_filter(
    queryset: QuerySet[PublicCropChangeProposal],
    status_filter: str = CONTRIBUTION_STATUS_ALL,
) -> QuerySet[PublicCropChangeProposal]:
    """Filter contributions by status and order newest first."""
    ordered = queryset.order_by('-created_at', '-id')
    if status_filter == CONTRIBUTION_STATUS_ALL:
        return ordered
    return ordered.filter(status=status_filter)


def status_counts_for_queryset(queryset: QuerySet[PublicCropChangeProposal]) -> dict[str, int]:
    """Compute counts per contribution status in a single GROUP BY query.

    The direct-publication statuses are counted only while #2419 is active.
    """
    from accounts.trust import contributor_trust_enabled

    statuses = CONTRIBUTION_STATUS_ORDER if contributor_trust_enabled() else tuple(
        key for key in CONTRIBUTION_STATUS_ORDER if key not in LIVE_CONTRIBUTION_STATUSES
    )
    counts: dict[str, int] = {status_key: 0 for status_key in statuses}
    total = 0
    rows = queryset.order_by().values('status').annotate(total=Count('id'))
    for row in rows:
        status_key = row['status']
        row_count = int(row['total'])
        total += row_count
        if status_key in counts:
            counts[status_key] = row_count
    return {CONTRIBUTION_STATUS_ALL: total, **counts}


def decision_group_outcomes(proposal: PublicCropChangeProposal) -> list[dict[str, Any]]:
    """Which proposed values a field-group review took over, with the contributor-visible notes.

    Shared by the decision notification and the conversation, so both list the
    same result (#3233). Empty when the proposal was not decided group by group.
    """
    return [
        {
            'fields': record['fields'],
            'decision': record['decision'],
            **({'note': record['note']} if record.get('note') else {}),
        }
        for record in proposal.group_decisions or []
    ]


def serialize_contribution_contributor(
    proposal: PublicCropChangeProposal,
    *,
    requesting_user: Any,
    include_project_member_name: bool = False,
) -> dict[str, Any]:
    """Return privacy-safe contributor identity (never email or username)."""
    author = proposal.proposed_by
    if author is None:
        return {'display_name': None, 'is_self': False}
    display_name = get_public_user_label(author) or None
    if display_name is None and include_project_member_name:
        full_name = (author.get_full_name() or '').strip()
        display_name = full_name or None
    is_self = bool(
        requesting_user is not None
        and getattr(requesting_user, 'pk', None) is not None
        and proposal.proposed_by_id == requesting_user.pk
    )
    return {'display_name': display_name, 'is_self': is_self}


def serialize_source_project(
    proposal: PublicCropChangeProposal,
    *,
    token_project_id: int | None = None,
) -> dict[str, Any] | None:
    """Return source project summary, hiding foreign projects on project-scoped tokens."""
    project = proposal.source_project
    if project is None or project.deleted_at is not None:
        return None
    if token_project_id is not None and project.pk != token_project_id:
        return None
    return {'id': project.pk, 'name': project.name}


def serialize_merged_into(
    proposal: PublicCropChangeProposal,
    *,
    language_code: str | None = None,
) -> dict[str, Any] | None:
    """Return merged target proposal summary when merged (#2416), otherwise None."""
    target = proposal.merged_into
    if target is None:
        return None
    target_crop = target.public_crop
    return {
        'id': target.pk,
        'status': target.status,
        'summary': target.summary,
        'public_crop_id': target.public_crop_id,
        'public_crop_label': format_public_crop_label(target_crop, language_code),
    }


def serialize_public_crop_summary(
    proposal: PublicCropChangeProposal,
    *,
    language_code: str | None = None,
) -> dict[str, Any]:
    """Return summary of the target public crop entry without extra queries."""
    entry = proposal.public_crop
    species = entry.crop_species
    return {
        'id': entry.pk,
        'label': format_public_crop_label(entry, language_code),
        'name': entry.name,
        'variety': entry.variety,
        'status': entry.status,
        'version': entry.version,
        'crop_species_id': entry.crop_species_id,
        'crop_species_name': (
            entry.display_name(language_code)[0] if species is not None else None
        ),
    }


def classify_contribution_kind(proposal: PublicCropChangeProposal) -> str:
    """Delegate contribution kind classification to the shared moderation queue helper."""
    return moderation_queue.classify_contribution_kind(proposal)
