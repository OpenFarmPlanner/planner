"""Debug-only E2E fixture: a synthetic What's New publication timeline.

Reached only through the token-guarded ``__e2e__`` endpoint (DEBUG and
E2E_TEST_TOKEN). It activates manifests through the real activation service
with scenario-scoped deployment and entry IDs, so the browser specs exercise
the same path as ``manage.py activate_release_notes``.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta
from typing import Any

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from config.version import get_version

from .models import (
    ReleaseNoteEntry,
    ReleaseNoteFeed,
    ReleaseNotePublication,
    ReleaseNoteSummary,
)
from .release_note_activation import DeploymentIdentity, RunningRelease, activate_manifest
from .release_note_manifest import (
    AUDIENCES,
    CATEGORIES,
    LANGUAGES,
    LEGAL_DOCUMENTS,
    MAX_AREAS,
    content_digest,
    is_entry_id,
    parse_manifest,
)

JOINED_DAYS_AGO = 30


def _is_release_version(value: str) -> bool:
    """``X.Y.Z`` with ASCII digits, checked without a regex on request input."""
    parts = value.split('.')
    return len(parts) == 3 and all(part.isascii() and part.isdigit() for part in parts)


def _prefix(scenario: str) -> str:
    return f'e2e-{scenario}-'


def _entry(entry_id: str, key: str, spec: dict[str, Any]) -> dict[str, Any]:
    category = spec.get('category', 'new')
    if category not in CATEGORIES or not is_entry_id(entry_id):
        raise ValidationError({'entries': f'Invalid entry {key!r}.'})
    title_spec = spec.get('title')
    has_details = spec.get('details', True)
    link = spec['link'] if 'link' in spec else '/app/crops'
    text: dict[str, dict[str, str | None]] = {}
    for language in LANGUAGES:
        item: dict[str, str | None] = {
            'summary': f'Neuerung {key} ({language})',
            'details': (
                f'Details zu {key} ({language}).\n\nZweiter Absatz.' if has_details else None
            ),
        }
        if title_spec is True:
            item['title'] = f'Titel {key} ({language})'
        elif isinstance(title_spec, str) and title_spec.strip():
            item['title'] = title_spec
        text[language] = item
    item = {
        'id': entry_id,
        'category': category,
        'highlight': bool(spec.get('highlight', True)),
        'link': link,
        'replaces': [],
        'text': text,
    }
    _apply_entry_flags(item, key, spec)
    return item


def _apply_entry_flags(item: dict[str, Any], key: str, spec: dict[str, Any]) -> None:
    if 'audience' in spec:
        if spec['audience'] not in AUDIENCES:
            raise ValidationError({'entries': f'Invalid audience for {key!r}.'})
        item['audience'] = spec['audience']
    if 'languages' in spec:
        item['languages'] = list(spec['languages'])
    if 'legal' in spec:
        if spec['legal'] not in LEGAL_DOCUMENTS:
            raise ValidationError({'entries': f'Invalid legal document for {key!r}.'})
        item.update({'highlight': True, 'legal': True, 'legal_document': spec['legal']})
    if 'consent_version' in spec:
        item['consent_version'] = spec['consent_version']


def _summary(prefix: str, spec: dict[str, Any]) -> dict[str, Any]:
    """A synthetic release summary with ``areas`` numbered areas covering ``covers`` keys."""
    key = str(spec.get('key', ''))
    count = spec.get('areas', 3)
    covers = [f'{prefix}{covered}' for covered in spec.get('covers', [])]
    if (
        not is_entry_id(f'{prefix}{key}')
        or not isinstance(count, int)
        or not 1 <= count <= MAX_AREAS
        or not covers
        or not all(is_entry_id(covered) for covered in covers)
    ):
        raise ValidationError({'summaries': f'Invalid summary {key!r}.'})
    return {
        'id': f'{prefix}{key}',
        'covers': covers,
        'replaces': [f'{prefix}{old}' for old in spec.get('replaces', [])],
        'areas': [
            {
                language: {
                    'label': f'Bereich {index} {key}',
                    'text': f'Zusammenfassung {index} von {key} ({language}).',
                }
                for language in LANGUAGES
            }
            for index in range(1, count + 1)
        ],
    }


def _backdate_users(emails: list[str]) -> None:
    joined = timezone.now() - timedelta(days=JOINED_DAYS_AGO)
    get_user_model().objects.filter(email__in=emails, date_joined__gt=joined).update(
        date_joined=joined
    )


@transaction.atomic
def publish(
    scenario: str,
    release: str,
    specs: list[dict[str, Any]],
    emails: list[str],
    version: str = '',
    activated_at: str = '',
    summaries: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Activate the scenario's next deployment containing exactly ``specs``.

    ``version`` stands in for the application version the installation runs
    at that deployment (default: the real one); the manifest and the running
    release carry the same value, so the activation checks stay unchanged.
    """
    if version and not _is_release_version(version):
        raise ValidationError({'version': 'Use X.Y.Z.'})
    activation_time = None
    if activated_at:
        invalid_time = {'activated_at': 'Use an ISO timestamp with a UTC offset.'}
        try:
            activation_time = datetime.fromisoformat(activated_at)
        except ValueError as exc:
            raise ValidationError(invalid_time) from exc
        if timezone.is_naive(activation_time):
            raise ValidationError(invalid_time)
    app_version = version or get_version()
    _backdate_users(emails)
    entries = sorted(
        (_entry(f'{_prefix(scenario)}{spec["key"]}', str(spec['key']), spec) for spec in specs),
        key=lambda item: item['id'],
    )
    summary_items = sorted(
        (_summary(_prefix(scenario), spec) for spec in summaries or []),
        key=lambda item: item['id'],
    )
    raw: dict[str, Any] = {
        'format': 'openfarmplanner.user-release-notes',
        'schema_version': 1,
        'source': {
            'commit': hashlib.sha1(f'{scenario}:{release}'.encode()).hexdigest(),
            'tree': hashlib.sha1(release.encode()).hexdigest(),
            'app_version': app_version,
        },
        'languages': list(LANGUAGES),
        'content_sha256': content_digest(entries, {}, summary_items or None),
        'entries': entries,
        'replaced': {},
    }
    if summary_items:
        raw['summaries'] = summary_items
    manifest = parse_manifest(json.dumps(raw).encode())
    identity = DeploymentIdentity(
        environment=settings.DEPLOYMENT_ENVIRONMENT,
        deployment_id=f'{_prefix(scenario)}{release}',
        deployed_at=timezone.now(),
        commit=manifest.commit,
    )
    running = RunningRelease(settings.DEPLOYMENT_ENVIRONMENT, app_version, checkout_commit=None)
    result = activate_manifest(manifest, identity, running)
    if activation_time is not None and result.status == 'activated':
        # Order the synthetic deployment normally and control the visible publication time.
        result.publication.activated_at = activation_time
        result.publication.save(update_fields=['activated_at'])
    return {
        'status': result.status,
        'entries': [e['id'] for e in entries],
    }


@transaction.atomic
def reset(scenario: str) -> None:
    """Remove the scenario's synthetic entries and publications only."""
    prefix = _prefix(scenario)
    ReleaseNoteEntry.objects.filter(entry_id__startswith=prefix).delete()
    ReleaseNoteSummary.objects.filter(summary_id__startswith=prefix).delete()
    publications = ReleaseNotePublication.objects.filter(deployment_id__startswith=prefix)
    ReleaseNoteFeed.objects.filter(active__in=publications).update(active=None)
    publications.filter(
        introduced_entries__isnull=True, introduced_summaries__isnull=True
    ).delete()
