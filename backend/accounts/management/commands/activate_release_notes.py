import json
from argparse import ArgumentParser, ArgumentTypeError
from datetime import datetime
from pathlib import Path
from typing import Any

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from accounts.release_note_activation import (
    ActivationRejected,
    DeploymentIdentity,
    RunningRelease,
    activate_manifest,
    checkout_commit,
    validate_identity,
)
from accounts.release_note_manifest import (
    MAX_MANIFEST_BYTES,
    Manifest,
    ManifestError,
    parse_manifest,
)
from config.version import get_version

EXIT_INVALID = 3
EXIT_STALE = 4


def _timestamp(value: str) -> datetime:
    try:
        return datetime.fromisoformat(value)
    except ValueError as error:
        raise ArgumentTypeError(
            'use an ISO 8601 time with UTC offset, e.g. 2026-12-03T10:15:00Z'
        ) from error


class Command(BaseCommand):
    help = (
        'Activate the user release-notes manifest of a verified deployment (operator only). '
        'See docs/user-release-notes.md, "Activation in the app".'
    )

    def add_arguments(self, parser: ArgumentParser) -> None:
        parser.add_argument(
            '--manifest', required=True, type=Path, help='Manifest built for the deployed commit.'
        )
        parser.add_argument(
            '--environment',
            required=True,
            help='Must equal this installation\'s DEPLOYMENT_ENVIRONMENT.',
        )
        parser.add_argument(
            '--deployment-id', required=True, help='Stable ID of the deployment, e.g. its run ID.'
        )
        parser.add_argument(
            '--deployed-at',
            required=True,
            type=_timestamp,
            help='Start of the deployment (ISO 8601 with offset); orders activations.',
        )
        parser.add_argument('--commit', required=True, help='Full SHA of the deployed commit.')
        parser.add_argument(
            '--historical',
            action='store_true',
            help='Baseline: show the newly introduced entries in the history only.',
        )
        parser.add_argument('--check', action='store_true', help='Validate only; change nothing.')

    def handle(self, *args: Any, **options: Any) -> None:
        manifest = self._read_manifest(options['manifest'])
        identity = DeploymentIdentity(
            environment=options['environment'],
            deployment_id=options['deployment_id'],
            deployed_at=options['deployed_at'],
            commit=options['commit'],
            historical=options['historical'],
        )
        running = RunningRelease(
            environment=settings.DEPLOYMENT_ENVIRONMENT,
            app_version=get_version(),
            checkout_commit=checkout_commit(Path(settings.BASE_DIR).parent),
        )
        try:
            if options['check']:
                validate_identity(manifest, identity, running)
                status = 'valid'
            else:
                status = activate_manifest(manifest, identity, running).status
        except ActivationRejected as error:
            raise CommandError(
                str(error), returncode=EXIT_STALE if error.stale else EXIT_INVALID
            ) from error
        self.stdout.write(
            json.dumps(
                {
                    'status': status,
                    'environment': identity.environment,
                    'deployment_id': identity.deployment_id,
                    'commit': manifest.commit,
                    'content_sha256': manifest.content_sha256,
                    'entries': len(manifest.entries),
                    'historical': identity.historical,
                },
                sort_keys=True,
            )
        )

    @staticmethod
    def _read_manifest(path: Path) -> Manifest:
        try:
            with path.open('rb') as handle:
                raw = handle.read(MAX_MANIFEST_BYTES + 1)
            return parse_manifest(raw)
        except OSError as error:
            raise CommandError(
                f'Cannot read the manifest: {error.strerror}', returncode=EXIT_INVALID
            ) from error
        except ManifestError as error:
            raise CommandError(f'Invalid manifest: {error}', returncode=EXIT_INVALID) from error
