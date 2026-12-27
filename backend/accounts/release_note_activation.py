"""Operator-only activation of a release-notes manifest for one deployment.

Ops calls this through ``manage.py activate_release_notes`` after a verified
deployment (#2055). Contract and failure modes: docs/user-release-notes.md.
"""

from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from django.db import transaction
from django.utils import timezone

from .models import ReleaseNoteEntry, ReleaseNoteFeed, ReleaseNotePublication, ReleaseNoteSummary
from .release_note_manifest import Manifest, ManifestEntry, ManifestSummary

DEPLOYMENT_ID_PATTERN = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}')
ENVIRONMENT_PATTERN = re.compile(r'[a-z][a-z0-9-]{0,31}')
ENTRY_FIELDS = [
    'category',
    'highlight',
    'link',
    'text',
    'audience',
    'languages',
    'legal_document',
    'consent_version',
    'available',
    'superseded_by',
]
SUMMARY_FIELDS = ['covers', 'replaces', 'areas', 'available', 'superseded_by']


class ActivationRejected(Exception):
    """The activation was refused; ``stale`` marks a superseded or conflicting attempt."""

    def __init__(self, message: str, *, stale: bool = False) -> None:
        super().__init__(message)
        self.stale = stale


@dataclass(frozen=True)
class DeploymentIdentity:
    environment: str
    deployment_id: str
    deployed_at: datetime
    commit: str
    historical: bool = False


@dataclass(frozen=True)
class RunningRelease:
    environment: str
    app_version: str
    checkout_commit: str | None


@dataclass(frozen=True)
class ActivationResult:
    status: str
    publication: ReleaseNotePublication


def checkout_commit(repository: Path) -> str | None:
    """Return HEAD of the running checkout, or None outside a readable Git checkout."""
    try:
        result = subprocess.run(
            [
                'git',
                '-c',
                'core.hooksPath=/dev/null',
                '-c',
                'core.fsmonitor=false',
                '-C',
                str(repository),
                'rev-parse',
                '--verify',
                'HEAD^{commit}',
            ],
            capture_output=True,
            timeout=20,
            check=False,
            text=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    commit = result.stdout.strip()
    return commit if result.returncode == 0 and re.fullmatch(r'[0-9a-f]{40}', commit) else None


def validate_identity(
    manifest: Manifest, identity: DeploymentIdentity, running: RunningRelease
) -> None:
    checks = (
        (
            not ENVIRONMENT_PATTERN.fullmatch(identity.environment),
            'The environment name is invalid.',
        ),
        (
            identity.environment != running.environment,
            f'This installation is "{running.environment}", not "{identity.environment}".',
        ),
        (
            not DEPLOYMENT_ID_PATTERN.fullmatch(identity.deployment_id),
            'The deployment ID is invalid.',
        ),
        (timezone.is_naive(identity.deployed_at), 'The deployment time needs a UTC offset.'),
        (
            identity.commit != manifest.commit,
            'The manifest was built from a different commit than the deployment.',
        ),
        (
            running.checkout_commit is not None and running.checkout_commit != identity.commit,
            'The running checkout is not the deployed commit.',
        ),
        (
            manifest.app_version != running.app_version,
            'The manifest was built for a different application version than the one running.',
        ),
    )
    problems = [message for failed, message in checks if failed]
    if problems:
        raise ActivationRejected(' '.join(problems))


def _publication_matches(
    publication: ReleaseNotePublication, manifest: Manifest, identity: DeploymentIdentity
) -> bool:
    return (
        publication.source_commit,
        publication.content_sha256,
        publication.historical,
        publication.deployed_at,
    ) == (manifest.commit, manifest.content_sha256, identity.historical, identity.deployed_at)


def _check_order(
    feed: ReleaseNoteFeed, manifest: Manifest, identity: DeploymentIdentity
) -> str | None:
    """Return 'unchanged' for an idempotent retry, raise for stale or conflicting attempts."""
    previous = ReleaseNotePublication.objects.filter(
        environment=identity.environment,
        deployment_id=identity.deployment_id,
    ).first()
    if previous is not None:
        if not _publication_matches(previous, manifest, identity):
            raise ActivationRejected(
                'This deployment ID was already activated with different content.', stale=True
            )
        if feed.active_id == previous.pk:
            return 'unchanged'
        raise ActivationRejected('A later deployment has already replaced this one.', stale=True)
    active = feed.active
    if active is not None and identity.deployed_at <= active.deployed_at:
        raise ActivationRejected(
            f'The active deployment "{active.deployment_id}" started at or after this one.',
            stale=True,
        )
    return None


def _entry_values(item: ManifestEntry) -> dict[str, object]:
    return {
        'category': item.category,
        'highlight': item.highlight,
        'link': item.link,
        'text': item.text,
        'audience': item.audience,
        'languages': list(item.languages),
        'legal_document': item.legal_document,
        'consent_version': item.consent_version,
        'available': True,
        'superseded_by': '',
    }


def _apply_entries(publication: ReleaseNotePublication, manifest: Manifest) -> None:
    known = {
        row.entry_id: row
        for row in ReleaseNoteEntry.objects.filter(environment=publication.environment)
    }
    created: list[ReleaseNoteEntry] = []
    changed: list[ReleaseNoteEntry] = []
    for item in manifest.entries:
        row = known.pop(item.id, None)
        if row is None:
            created.append(
                ReleaseNoteEntry(
                    environment=publication.environment,
                    entry_id=item.id,
                    introduced_by=publication,
                    **_entry_values(item),
                )
            )
            continue
        for field, value in _entry_values(item).items():
            setattr(row, field, value)
        changed.append(row)
    for entry_id, row in known.items():
        row.available = False
        row.superseded_by = manifest.replaced.get(entry_id, '')
        changed.append(row)
    ReleaseNoteEntry.objects.bulk_create(created)
    ReleaseNoteEntry.objects.bulk_update(changed, ENTRY_FIELDS, batch_size=500)


def _summary_values(item: ManifestSummary) -> dict[str, object]:
    return {
        'covers': list(item.covers),
        'replaces': list(item.replaces),
        'areas': list(item.areas),
        'available': True,
        'superseded_by': '',
    }


def _summary_publication(
    item: ManifestSummary,
    known: dict[str, ReleaseNoteSummary],
    publication: ReleaseNotePublication,
) -> ReleaseNotePublication:
    """A correction takes over the publication of the earliest summary it replaces here."""
    predecessors = [known[old] for old in item.replaces if old in known]
    if not predecessors:
        return publication
    return min(predecessors, key=lambda row: row.introduced_by.activated_at).introduced_by


def _apply_summaries(publication: ReleaseNotePublication, manifest: Manifest) -> None:
    known = {
        row.summary_id: row
        for row in ReleaseNoteSummary.objects.filter(
            environment=publication.environment
        ).select_related('introduced_by')
    }
    replaced = {old: item.id for item in manifest.summaries for old in item.replaces}
    created: list[ReleaseNoteSummary] = []
    changed: list[ReleaseNoteSummary] = []
    for item in manifest.summaries:
        row = known.get(item.id)
        if row is None:
            created.append(
                ReleaseNoteSummary(
                    environment=publication.environment,
                    summary_id=item.id,
                    introduced_by=_summary_publication(item, known, publication),
                    **_summary_values(item),
                )
            )
            continue
        for field, value in _summary_values(item).items():
            setattr(row, field, value)
        changed.append(row)
    shipped = {item.id for item in manifest.summaries}
    for summary_id, row in known.items():
        if summary_id in shipped:
            continue
        row.available = False
        row.superseded_by = replaced.get(summary_id, '')
        changed.append(row)
    ReleaseNoteSummary.objects.bulk_create(created)
    ReleaseNoteSummary.objects.bulk_update(changed, SUMMARY_FIELDS, batch_size=500)


def activate_manifest(
    manifest: Manifest, identity: DeploymentIdentity, running: RunningRelease
) -> ActivationResult:
    """Make the manifest the environment's active publication, atomically and idempotently."""
    validate_identity(manifest, identity, running)
    ReleaseNoteFeed.objects.get_or_create(environment=identity.environment)
    with transaction.atomic():
        feed = ReleaseNoteFeed.objects.select_for_update().get(environment=identity.environment)
        if _check_order(feed, manifest, identity) == 'unchanged':
            return ActivationResult('unchanged', feed.active)
        publication = ReleaseNotePublication.objects.create(
            environment=identity.environment,
            deployment_id=identity.deployment_id,
            deployed_at=identity.deployed_at,
            source_commit=manifest.commit,
            source_tree=manifest.tree,
            app_version=manifest.app_version,
            content_sha256=manifest.content_sha256,
            historical=identity.historical,
            activated_at=timezone.now(),
        )
        _apply_entries(publication, manifest)
        _apply_summaries(publication, manifest)
        feed.active = publication
        feed.save(update_fields=['active', 'updated_at'])
    return ActivationResult('activated', publication)
