"""What's New: manifest validation, operator activation and account-synced state.

Uses a synthetic publication timeline; see docs/user-release-notes.md.
"""

from __future__ import annotations

import io
import json
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest import mock

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import CommandError, call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APITestCase

from accounts.models import (
    ReleaseNoteEntry,
    ReleaseNoteFeed,
    ReleaseNotePublication,
    UserProjectSettings,
)
from accounts.release_note_activation import (
    ActivationRejected,
    DeploymentIdentity,
    RunningRelease,
    activate_manifest,
)
from accounts.release_note_manifest import LANGUAGES, ManifestError, content_digest, parse_manifest
from config.version import get_version

ROOT = '/openfarmplanner/api/auth/account/whats-new/'
FIXTURE = (
    Path(settings.BASE_DIR).parent
    / 'tests'
    / 'fixtures'
    / 'release_notes'
    / 'expected-manifest.json'
)
COMMIT_A, COMMIT_B, COMMIT_C = 'a' * 40, 'b' * 40, 'c' * 40
START = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)


def entry(
    entry_id: str, category: str = 'new', highlight: bool = True, details: bool = False
) -> dict[str, Any]:
    return {
        'id': entry_id,
        'category': category,
        'highlight': highlight,
        'link': '/app/crops',
        'replaces': [],
        'text': {
            language: {
                'summary': f'{entry_id} {language}',
                'details': f'Details {language}\n\nMore' if details else None,
            }
            for language in LANGUAGES
        },
    }


def manifest_bytes(
    entries: list[dict[str, Any]],
    commit: str = COMMIT_A,
    *,
    replaced: dict[str, str] | None = None,
    version: str | None = None,
    **overrides: Any,
) -> bytes:
    replaced = replaced or {}
    data = {
        'format': 'openfarmplanner.user-release-notes',
        'schema_version': 1,
        'source': {'commit': commit, 'tree': 'f' * 40, 'app_version': version or get_version()},
        'languages': list(LANGUAGES),
        'content_sha256': content_digest(entries, replaced),
        'entries': entries,
        'replaced': replaced,
        **overrides,
    }
    return json.dumps(data).encode()


def running(commit: str | None = None, version: str | None = None) -> RunningRelease:
    return RunningRelease(
        environment=settings.DEPLOYMENT_ENVIRONMENT,
        app_version=version or get_version(),
        checkout_commit=commit,
    )


def identity(
    deployment: str, commit: str = COMMIT_A, hours: int = 0, **fields: Any
) -> DeploymentIdentity:
    values = {
        'environment': settings.DEPLOYMENT_ENVIRONMENT,
        'deployment_id': deployment,
        'deployed_at': START + timedelta(hours=hours),
        'commit': commit,
        **fields,
    }
    return DeploymentIdentity(**values)


def activate(
    entries: list[dict[str, Any]],
    deployment: str,
    commit: str = COMMIT_A,
    hours: int = 0,
    **fields: Any,
) -> str:
    replaced = fields.pop('replaced', None)
    version = fields.pop('version', None)
    manifest = parse_manifest(manifest_bytes(entries, commit, replaced=replaced, version=version))
    return activate_manifest(
        manifest, identity(deployment, commit, hours, **fields), running(version=version)
    ).status


class ManifestValidationTest(TestCase):
    def test_accepts_the_producers_golden_manifest(self):
        data = json.loads(FIXTURE.read_text())
        data['source']['app_version'] = get_version()
        manifest = parse_manifest(json.dumps(data).encode())
        self.assertEqual(
            [item.id for item in manifest.entries], ['bed-rotation-hint', 'seed-export-date-fix']
        )
        self.assertEqual(manifest.content_sha256, data['content_sha256'])

    def test_rejects_tampered_unsafe_or_unknown_input(self):
        unsafe = entry('unsafe')
        unsafe['text']['fr']['summary'] = 'Voir <script>alert(1)</script>'
        bad_link = entry('bad-link')
        bad_link['link'] = 'https://example.org'
        missing_language = entry('missing')
        del missing_language['text']['nl']
        cases = {
            'hash': manifest_bytes([entry('one')], content_sha256='0' * 64),
            'markup': manifest_bytes([unsafe]),
            'link': manifest_bytes([bad_link]),
            'language': manifest_bytes([missing_language]),
            'schema': manifest_bytes([], schema_version=2),
            'format': manifest_bytes([], format='other'),
            'duplicate': manifest_bytes([entry('one'), entry('one')]),
            'replaced': manifest_bytes([entry('one')], replaced={'old': 'missing'}),
            'json': b'{not json',
        }
        for name, raw in cases.items():
            with self.subTest(name), self.assertRaises(ManifestError):
                parse_manifest(raw)

    def test_ignores_unknown_optional_fields(self):
        item = {**entry('one'), 'future_field': 1}
        self.assertEqual(len(parse_manifest(manifest_bytes([item], future=True)).entries), 1)


class ActivationTest(TestCase):
    def entries(self) -> dict[str, ReleaseNoteEntry]:
        return {
            row.entry_id: row for row in ReleaseNoteEntry.objects.select_related('introduced_by')
        }

    def active(self) -> ReleaseNotePublication:
        return ReleaseNoteFeed.objects.get(environment=settings.DEPLOYMENT_ENVIRONMENT).active

    def test_exact_identity_is_required(self):
        manifest = parse_manifest(manifest_bytes([entry('one')]))
        rejected = {
            'environment': (identity('d1', environment='staging-preview'), running()),
            'commit': (identity('d1', COMMIT_B), running()),
            'checkout': (identity('d1'), running(COMMIT_B)),
            'naive time': (
                DeploymentIdentity(
                    settings.DEPLOYMENT_ENVIRONMENT, 'd1', datetime(2026, 12, 1), COMMIT_A
                ),
                running(),
            ),
            'deployment id': (identity('../x'), running()),
        }
        for name, (deploy, release) in rejected.items():
            with self.subTest(name), self.assertRaises(ActivationRejected) as raised:
                activate_manifest(manifest, deploy, release)
            self.assertFalse(raised.exception.stale)
        other_version = parse_manifest(manifest_bytes([entry('one')], version='0.0.1'))
        with self.assertRaises(ActivationRejected):
            activate_manifest(other_version, identity('d1'), running())
        self.assertFalse(ReleaseNotePublication.objects.exists())
        self.assertEqual(
            activate_manifest(manifest, identity('d1'), running(COMMIT_A)).status, 'activated'
        )

    def test_retry_is_a_noop_and_stale_or_conflicting_attempts_never_replace_newer(self):
        self.assertEqual(activate([entry('one')], 'd1', hours=0), 'activated')
        self.assertEqual(activate([entry('one')], 'd1', hours=0), 'unchanged')
        self.assertEqual(
            activate([entry('one'), entry('two')], 'd2', COMMIT_B, hours=2), 'activated'
        )
        for deploy, commit, hours in (
            ('d0', COMMIT_C, 1),
            ('d1', COMMIT_A, 0),
            ('d2', COMMIT_C, 2),
        ):
            with self.subTest(deploy), self.assertRaises(ActivationRejected) as raised:
                activate([entry('three')], deploy, commit, hours=hours)
            self.assertTrue(raised.exception.stale)
        self.assertEqual(self.active().deployment_id, 'd2')
        self.assertEqual(set(self.entries()), {'one', 'two'})
        self.assertEqual(ReleaseNotePublication.objects.count(), 2)

    def test_hotfix_with_unchanged_version_rollback_and_redeploy(self):
        activate([entry('one')], 'release', COMMIT_A, hours=0)
        activate([entry('one'), entry('hotfix-fix', 'fixed', False)], 'hotfix', COMMIT_B, hours=1)
        first = self.entries()
        self.assertEqual(first['hotfix-fix'].introduced_by.deployment_id, 'hotfix')
        activate([entry('one')], 'rollback', COMMIT_A, hours=2)
        rolled_back = self.entries()
        self.assertFalse(rolled_back['hotfix-fix'].available)
        self.assertTrue(rolled_back['one'].available)
        activate([entry('one'), entry('hotfix-fix', 'fixed', False)], 'redeploy', COMMIT_B, hours=3)
        redeployed = self.entries()
        self.assertTrue(redeployed['hotfix-fix'].available)
        self.assertEqual(redeployed['hotfix-fix'].introduced_by.deployment_id, 'hotfix')
        self.assertEqual(ReleaseNoteEntry.objects.count(), 2)

    def test_replaced_entries_are_superseded(self):
        activate([entry('date-fix', 'fixed', False)], 'hotfix', COMMIT_A, hours=0)
        full = {**entry('seed-export'), 'replaces': ['date-fix']}
        activate([full], 'release', COMMIT_B, hours=1, replaced={'date-fix': 'seed-export'})
        rows = self.entries()
        self.assertEqual(
            (rows['date-fix'].available, rows['date-fix'].superseded_by), (False, 'seed-export')
        )


class ActivationCommandTest(TestCase):
    def run_command(self, raw: bytes, *extra: str, commit: str = COMMIT_A) -> dict[str, Any]:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'manifest.json'
            path.write_bytes(raw)
            output = io.StringIO()
            with mock.patch(
                'accounts.management.commands.activate_release_notes.checkout_commit',
                return_value=None,
            ):
                call_command(
                    'activate_release_notes',
                    '--manifest',
                    str(path),
                    '--environment',
                    settings.DEPLOYMENT_ENVIRONMENT,
                    '--deployment-id',
                    'run-7',
                    '--deployed-at',
                    '2026-12-03T10:15:00Z',
                    '--commit',
                    commit,
                    *extra,
                    stdout=output,
                )
            return json.loads(output.getvalue())

    def test_check_activate_retry_and_exit_codes(self):
        raw = manifest_bytes([entry('one')])
        self.assertEqual(self.run_command(raw, '--check')['status'], 'valid')
        self.assertFalse(ReleaseNotePublication.objects.exists())
        self.assertEqual(self.run_command(raw)['status'], 'activated')
        self.assertEqual(self.run_command(raw)['status'], 'unchanged')
        with self.assertRaises(CommandError) as invalid:
            self.run_command(b'{}')
        self.assertEqual(invalid.exception.returncode, 3)
        with self.assertRaises(CommandError) as mismatch:
            self.run_command(raw, commit=COMMIT_B)
        self.assertEqual(mismatch.exception.returncode, 3)
        with self.assertRaises(CommandError) as conflict:
            self.run_command(manifest_bytes([entry('two')]))
        self.assertEqual(conflict.exception.returncode, 4)


class WhatsNewApiTest(APITestCase):
    def setUp(self):
        users = get_user_model().objects
        self.user = users.create_user(username='grower', password='testpass')
        self.other = users.create_user(username='second', password='testpass')
        joined = START - timedelta(days=30)
        users.filter(pk__in=[self.user.pk, self.other.pk]).update(date_joined=joined)
        self.user.refresh_from_db()
        self.other.refresh_from_db()
        self.client.force_authenticate(self.user)
        self.now = START

    def publish(
        self,
        entries: list[dict[str, Any]],
        deployment: str,
        commit: str = COMMIT_A,
        *,
        at: datetime,
        **fields: Any,
    ) -> None:
        with mock.patch('django.utils.timezone.now', return_value=at):
            activate(
                entries,
                deployment,
                commit,
                hours=int((at - START).total_seconds() // 3600),
                **fields,
            )

    def at(self, moment: datetime):
        return mock.patch('django.utils.timezone.now', return_value=moment)

    def status(self, user=None) -> dict[str, Any]:
        user = user or self.user
        return self.client.get(f'{ROOT}status/?account={user.pk}').data

    def claim(self, user=None) -> dict[str, Any]:
        return self.client.post(
            f'{ROOT}summary/', {'account': (user or self.user).pk}, format='json'
        ).data

    def feed(self, language: str = 'de') -> dict[str, Any]:
        return self.client.get(f'{ROOT}?account={self.user.pk}&language={language}').data

    def event(self, **data: Any):
        return self.client.post(ROOT, {'account': self.user.pk, **data}, format='json')

    def test_unpublished_state_is_quiet_and_reads_write_nothing(self):
        self.assertEqual(
            self.status(),
            {
                'account': self.user.pk,
                'published': False,
                'auto_show': True,
                'unread': 0,
                'summary_due': False,
            },
        )
        self.assertEqual(self.feed()['releases'], [])
        self.assertFalse(self.claim()['shown'])
        self.assertFalse(UserProjectSettings.objects.exclude(user=self.user).exists())

    def test_overview_shows_three_highlights_once_and_respects_the_cooldown(self):
        self.publish(
            [
                entry('a'),
                entry('b'),
                entry('c'),
                entry('d', 'improved'),
                entry('fix', 'fixed', False),
            ],
            'r1',
            at=START,
        )
        with self.at(START + timedelta(hours=1)):
            self.assertEqual(self.status()['unread'], 5)
            first = self.claim()
            self.assertTrue(first['shown'])
            self.assertEqual([item['id'] for item in first['entries']], ['a', 'b', 'c'])
            self.assertEqual(set(first['entries'][0]['text']), set(LANGUAGES))
            self.assertFalse(self.claim()['shown'])
            self.assertEqual(first['status']['unread'], 2)
        self.publish(
            [
                entry('a'),
                entry('b'),
                entry('c'),
                entry('d', 'improved'),
                entry('fix', 'fixed', False),
                entry('e'),
            ],
            'r2',
            COMMIT_B,
            at=START + timedelta(days=2),
        )
        with self.at(START + timedelta(days=3)):
            self.assertFalse(self.status()['summary_due'])
            self.assertEqual(self.status()['unread'], 3)
            self.assertFalse(self.claim()['shown'])
        with self.at(START + timedelta(days=8)):
            second = self.claim()
        self.assertEqual([item['id'] for item in second['entries']], ['e', 'd'])
        with self.at(START + timedelta(days=20)):
            self.assertFalse(self.claim()['shown'])
            self.assertEqual(self.status()['unread'], 1)

    def test_fixes_and_omitted_highlights_never_trigger_an_overview_alone(self):
        self.publish(
            [entry('fix', 'fixed', False), entry('tweak', 'improved', False)], 'r1', at=START
        )
        with self.at(START + timedelta(hours=1)):
            self.assertFalse(self.status()['summary_due'])
            self.assertEqual(self.status()['unread'], 2)

    def test_baseline_suppresses_backlog_for_new_accounts_and_historical_activations(self):
        self.publish([entry('old')], 'baseline', at=START, historical=True)
        self.assertEqual(self.status()['unread'], 0)
        self.publish([entry('old'), entry('fresh')], 'r1', COMMIT_B, at=START + timedelta(hours=1))
        newcomer = get_user_model().objects.create_user(username='newcomer', password='testpass')
        self.assertEqual(self.status()['unread'], 1)
        self.client.force_authenticate(newcomer)
        self.assertEqual(self.status(newcomer)['unread'], 0)
        feed = self.client.get(f'{ROOT}?account={newcomer.pk}&language=en').data
        self.assertEqual(
            {item['id'] for release in feed['releases'] for item in release['entries']},
            {'old', 'fresh'},
        )

    def test_acknowledgement_covers_only_the_fetched_snapshot_and_is_account_scoped(self):
        self.publish([entry('a'), entry('b')], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            snapshot = [
                item['id'] for release in self.feed()['releases'] for item in release['entries']
            ]
        self.publish(
            [entry('a'), entry('b'), entry('c')], 'r2', COMMIT_B, at=START + timedelta(hours=2)
        )
        result = self.event(event='seen', entries=[*snapshot, 'unknown-entry']).data
        self.assertEqual(result['unread'], 1)
        self.assertEqual(UserProjectSettings.objects.get(user=self.user).whats_new_seen, ['a', 'b'])
        self.client.force_authenticate(self.other)
        self.assertEqual(self.status(self.other)['unread'], 3)
        self.assertEqual(self.client.get(f'{ROOT}status/?account={self.user.pk}').status_code, 403)
        self.assertEqual(self.claim(self.user).get('shown'), None)
        self.assertEqual(self.event(event='seen', entries=['a']).status_code, 403)

    def test_opt_out_suppresses_only_the_automatic_overview(self):
        self.publish([entry('a')], 'r1', at=START)
        self.assertTrue(self.event(event='auto_show', enabled=False).data['auto_show'] is False)
        status = self.status()
        self.assertEqual((status['summary_due'], status['unread']), (False, 1))
        self.assertFalse(self.claim()['shown'])
        self.assertEqual(self.feed()['releases'][0]['entries'][0]['unread'], True)

    def test_rollback_removes_highlights_and_redeploy_does_not_reannounce(self):
        self.publish([entry('a'), entry('b')], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            self.assertEqual(len(self.claim()['entries']), 2)
        self.publish([entry('a')], 'rollback', COMMIT_C, at=START + timedelta(hours=2))
        feed = self.feed()
        flags = {
            item['id']: (item['available'], item['unread'])
            for r in feed['releases']
            for item in r['entries']
        }
        self.assertEqual(flags, {'a': (True, False), 'b': (False, False)})
        self.publish([entry('a'), entry('b')], 'redeploy', COMMIT_A, at=START + timedelta(days=9))
        with self.at(START + timedelta(days=10)):
            self.assertEqual(self.status()['unread'], 0)
            self.assertFalse(self.claim()['shown'])

    def test_feed_is_localized_dated_and_plain(self):
        self.publish([entry('a', details=True), entry('fix', 'fixed', False)], 'r1', at=START)
        feed = self.feed('fr')
        self.assertEqual(feed['language'], 'fr')
        release = feed['releases'][0]
        self.assertTrue(release['date'].startswith('2026-12-01'))
        self.assertEqual(
            release['entries'][0]['text'],
            {'fr': {'summary': 'a fr', 'details': 'Details fr\n\nMore'}},
        )
        self.assertEqual(
            self.client.get(f'{ROOT}?account={self.user.pk}&language=xx').status_code, 400
        )

    def release(self, deployment: str) -> dict[str, Any]:
        publication = ReleaseNotePublication.objects.get(deployment_id=deployment)
        return {
            'id': publication.pk,
            'version': publication.app_version,
            'date': publication.activated_at.isoformat(),
        }

    def sections(self) -> list[tuple[int, str, str, list[str]]]:
        return [
            (
                release['id'],
                release['version'],
                release['date'],
                [item['id'] for item in release['entries']],
            )
            for release in self.feed()['releases']
        ]

    def test_single_release_names_its_activated_version_and_activation_date(self):
        # Deployed at 08:00, activated after verification at 08:30: the date is the activation.
        self.publish(
            [entry('a'), entry('fix', 'fixed', False)],
            'r1',
            at=START + timedelta(minutes=30),
            version='1.8.0',
        )
        expected = {
            'id': ReleaseNotePublication.objects.get().pk,
            'version': '1.8.0',
            'date': '2026-12-01T08:30:00+00:00',
        }
        with self.at(START + timedelta(hours=1)):
            summary = self.claim()
        self.assertEqual(summary['releases'], [expected])
        self.assertEqual([item['release'] for item in summary['entries']], [expected['id']])
        self.assertEqual(self.sections(), [(*expected.values(), ['a', 'fix'])])
        self.assertEqual(
            {item['release'] for item in self.feed()['releases'][0]['entries']}, {expected['id']}
        )

    def test_overview_attributes_highlights_of_several_missed_releases(self):
        self.publish([entry('a')], 'r1', at=START, version='1.7.0')
        second = [entry('a'), entry('b'), entry('c', 'improved')]
        self.publish(second, 'r2', COMMIT_B, at=START + timedelta(days=1), version='1.8.0')
        third = [*second, entry('d'), entry('e')]
        self.publish(third, 'r3', COMMIT_C, at=START + timedelta(days=2), version='1.8.1')
        r1, r2, r3 = self.release('r1'), self.release('r2'), self.release('r3')
        with self.at(START + timedelta(days=3)):
            summary = self.claim()
        self.assertEqual(
            [(item['id'], item['release']) for item in summary['entries']],
            [('d', r3['id']), ('e', r3['id']), ('b', r2['id'])],
        )
        # Only the represented publications, newest first; r1's highlight was left out.
        self.assertEqual(summary['releases'], [r3, r2])
        self.assertEqual(
            self.sections(),
            [
                (*r3.values(), ['d', 'e']),
                (*r2.values(), ['b', 'c']),
                (*r1.values(), ['a']),
            ],
        )

    def test_identical_version_hotfix_on_the_same_day_stays_a_separate_release(self):
        self.publish([entry('a')], 'release', at=START, version='1.8.0')
        self.publish(
            [entry('a'), entry('b'), entry('hotfix-fix', 'fixed', False)],
            'hotfix',
            COMMIT_B,
            at=START + timedelta(hours=3),
            version='1.8.0',
        )
        release, hotfix = self.release('release'), self.release('hotfix')
        self.assertNotEqual(release['id'], hotfix['id'])
        self.assertEqual(
            self.sections(),
            [(*hotfix.values(), ['b', 'hotfix-fix']), (*release.values(), ['a'])],
        )
        with self.at(START + timedelta(hours=4)):
            summary = self.claim()
        self.assertEqual(summary['releases'], [hotfix, release])
        self.assertEqual(
            [(item['id'], item['release']) for item in summary['entries']],
            [('b', hotfix['id']), ('a', release['id'])],
        )

    def test_rollback_redeploy_and_stale_attempts_keep_the_original_attribution(self):
        self.publish([entry('a')], 'r1', at=START, version='1.8.0')
        self.publish(
            [entry('a'), entry('b')], 'r2', COMMIT_B, at=START + timedelta(hours=2), version='1.9.0'
        )
        r1, r2 = self.release('r1'), self.release('r2')
        original = [(*r2.values(), ['b']), (*r1.values(), ['a'])]
        self.assertEqual(self.sections(), original)
        with self.assertRaises(ActivationRejected):
            self.publish(
                [entry('a'), entry('b'), entry('stale')],
                'stale',
                COMMIT_C,
                at=START + timedelta(hours=1),
                version='1.9.0',
            )
        self.publish(
            [entry('a')], 'rollback', COMMIT_A, at=START + timedelta(hours=4), version='1.8.0'
        )
        rolled_back = self.feed()['releases']
        self.assertEqual([release['id'] for release in rolled_back], [r2['id'], r1['id']])
        self.assertFalse(rolled_back[0]['entries'][0]['available'])
        for _ in range(2):  # the identical retry is a no-op
            self.publish(
                [entry('a'), entry('b')],
                'redeploy',
                COMMIT_B,
                at=START + timedelta(hours=6),
                version='1.9.0',
            )
        self.assertEqual(self.sections(), original)
        self.assertTrue(self.feed()['releases'][0]['entries'][0]['available'])
        with self.at(START + timedelta(hours=7)):
            summary = self.claim()
        self.assertEqual(summary['releases'], [r2, r1])
        self.assertEqual([item['id'] for item in summary['entries']], ['b', 'a'])

    def test_publications_of_other_environments_are_never_announced(self):
        self.publish([entry('a')], 'r1', at=START, version='1.8.0')
        elsewhere = ReleaseNotePublication.objects.create(
            environment=f'{settings.DEPLOYMENT_ENVIRONMENT}-other',
            deployment_id='other-1',
            deployed_at=START,
            source_commit=COMMIT_B,
            source_tree='f' * 40,
            app_version='9.9.9',
            content_sha256='0' * 64,
            activated_at=START + timedelta(hours=1),
        )
        ReleaseNoteEntry.objects.create(
            environment=elsewhere.environment,
            entry_id='elsewhere',
            category='new',
            highlight=True,
            text=entry('elsewhere')['text'],
            introduced_by=elsewhere,
        )
        with self.at(START + timedelta(hours=2)):
            summary = self.claim()
        self.assertEqual([item['id'] for item in summary['entries']], ['a'])
        self.assertEqual([release['version'] for release in summary['releases']], ['1.8.0'])
        self.assertEqual([section[1] for section in self.sections()], ['1.8.0'])

    def test_summary_query_count_is_constant(self):
        for user in (self.user, self.other):
            UserProjectSettings.objects.create(user=user)
        entries = [entry(f'first-{index}') for index in range(3)]
        self.publish(entries, 'r1', at=START)
        with self.at(START + timedelta(hours=1)), self.assertNumQueries(9):
            self.assertEqual(len(self.claim()['releases']), 1)
        for index in range(2, 6):
            entries = [*entries, entry(f'r{index}-a'), entry(f'r{index}-b', 'improved')]
            self.publish(entries, f'r{index}', COMMIT_B, at=START + timedelta(hours=index))
        self.client.force_authenticate(self.other)
        with self.at(START + timedelta(hours=10)), self.assertNumQueries(9):
            self.assertEqual(len(self.claim(self.other)['releases']), 2)

    def test_feed_query_count_is_constant(self):
        self.publish([entry(f'entry-{index}') for index in range(3)], 'r1', at=START)
        self.feed()
        with self.assertNumQueries(5):
            self.feed()
        self.publish(
            [entry(f'entry-{index}') for index in range(12)],
            'r2',
            COMMIT_B,
            at=START + timedelta(hours=1),
        )
        with self.assertNumQueries(5):
            self.feed()

    def test_concurrent_claims_present_the_overview_once(self):
        self.publish([entry('a')], 'r1', at=START)
        results = [self.claim()['shown'] for _ in range(3)]
        self.assertEqual(results, [True, False, False])
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(row.whats_new_summarized, ['a'])
        self.assertEqual(row.whats_new_seen, [])
        self.assertIsNotNone(row.whats_new_summary_at)
        self.assertLessEqual(row.whats_new_summary_at, timezone.now())

    def test_optional_title_roundtrips_and_text_update_preserves_read_state(self):
        titled = entry('with-title', details=True)
        for lang in LANGUAGES:
            titled['text'][lang]['title'] = f'Title {lang}'
        untitled = entry('without-title', category='improved', highlight=False)
        self.publish([titled, untitled], 'r1', at=START, version='1.8.0')

        feed = self.feed('en')
        by_id = {item['id']: item for item in feed['releases'][0]['entries']}
        self.assertEqual(by_id['with-title']['text']['en']['title'], 'Title en')
        self.assertNotIn('title', by_id['without-title']['text']['en'])

        # Mark read, then publish a text-only update that adds titles to the older entry.
        self.client.post(
            ROOT,
            {
                'account': self.user.pk,
                'event': 'seen',
                'entries': ['with-title', 'without-title'],
            },
            format='json',
        )
        updated_untitled = entry('without-title', category='improved', highlight=False)
        for lang in LANGUAGES:
            updated_untitled['text'][lang]['title'] = f'Added {lang}'
        self.publish(
            [titled, updated_untitled],
            'r2',
            COMMIT_B,
            at=START + timedelta(hours=2),
            version='1.8.1',
        )
        after = self.feed('de')
        self.assertEqual(after['unread'], 0)
        self.assertEqual(len(after['releases']), 1)
        self.assertEqual(after['releases'][0]['version'], '1.8.0')
        updated_by_id = {item['id']: item for item in after['releases'][0]['entries']}
        self.assertEqual(updated_by_id['without-title']['text']['de']['title'], 'Added de')
        self.assertFalse(updated_by_id['without-title']['unread'])

        # Partial or unsafe titles are rejected by parse_manifest.
        partial = entry('partial-title')
        partial['text']['de']['title'] = 'Nur Deutsch'
        unsafe = entry('unsafe-title')
        for lang in LANGUAGES:
            unsafe['text'][lang]['title'] = '<b>Bad</b>'
        too_long = entry('long-title')
        for lang in LANGUAGES:
            too_long['text'][lang]['title'] = 'x' * 81
        for bad in (partial, unsafe, too_long):
            with self.assertRaises(ManifestError):
                parse_manifest(manifest_bytes([bad]))

    def test_claim_summary_post_claim_unread_counts_remaining_across_publications(self):
        # Publish an older seen entry and an entry that will become unavailable.
        seen_old = entry('seen-old', category='improved', highlight=False)
        removed = entry('removed-old', category='fixed', highlight=False)
        self.publish([seen_old, removed], 'r0', at=START, version='1.7.0')
        self.client.post(
            ROOT, {'account': self.user.pk, 'event': 'seen', 'entries': ['seen-old']},
            format='json',
        )
        # Across two missed publications: 5 eligible unread highlights + 10 other unread entries.
        r1_entries = [
            seen_old,
            entry('hl-1', 'new', True),
            entry('hl-2', 'new', True),
            *(entry(f'imp-{i}', 'improved', False) for i in range(1, 6)),
        ]
        self.publish(r1_entries, 'r1', COMMIT_B, at=START + timedelta(hours=2), version='1.8.0')
        r2_entries = [
            *r1_entries,
            entry('hl-3', 'new', True),
            entry('hl-4', 'new', True),
            entry('hl-5', 'new', True),
            *(entry(f'fix-{i}', 'fixed', False) for i in range(1, 6)),
        ]
        self.publish(r2_entries, 'r2', COMMIT_C, at=START + timedelta(hours=4), version='1.9.0')

        with self.at(START + timedelta(hours=5)):
            summary = self.claim()
        self.assertTrue(summary['shown'])
        self.assertEqual([item['id'] for item in summary['entries']], ['hl-3', 'hl-4', 'hl-5'])
        # 5 highlights + 10 others = 15 unread before claim; 3 shown -> 12 remaining
        # (2 omitted highlights + 10 others). Excludes seen-old and removed-old (unavailable).
        self.assertEqual(summary['status']['unread'], 12)
        self.assertFalse(summary['status']['summary_due'])
        # Dismissing without opening history leaves all 12 unread entries untouched.
        status_after = self.client.get(f'{ROOT}status/?account={self.user.pk}').json()
        self.assertEqual(status_after['unread'], 12)


class E2ETimelineFixtureTest(TestCase):
    def test_publishes_scenario_timeline_and_resets_only_its_rows(self):
        from accounts import e2e_whats_new

        user = get_user_model().objects.create_user(
            username='e2e', email='s1-admin@e2e.local', password='x'
        )
        first = e2e_whats_new.publish(
            's1',
            'r1',
            [{'key': 'a'}, {'key': 'fix', 'category': 'fixed', 'highlight': False}],
            [user.email],
        )
        self.assertEqual(first, {'status': 'activated', 'entries': ['e2e-s1-a', 'e2e-s1-fix']})
        e2e_whats_new.publish('s1', 'r2', [{'key': 'a'}], [user.email], version='1.8.0')
        self.assertEqual(
            ReleaseNotePublication.objects.get(deployment_id='e2e-s1-r2').app_version, '1.8.0'
        )
        with self.assertRaises(ValidationError):
            e2e_whats_new.publish('s1', 'r3', [{'key': 'a'}], [user.email], version='latest')
        user.refresh_from_db()
        self.assertLess(user.date_joined, timezone.now() - timedelta(days=29))
        UserProjectSettings.objects.create(user=user, whats_new_summary_at=timezone.now())
        e2e_whats_new.expire_cooldown([user.email])
        row = UserProjectSettings.objects.get(user=user)
        self.assertLess(row.whats_new_summary_at, timezone.now() - timedelta(days=7))
        e2e_whats_new.reset('s1')
        self.assertFalse(ReleaseNoteEntry.objects.exists())
        self.assertFalse(ReleaseNotePublication.objects.exists())
        self.assertIsNone(ReleaseNoteFeed.objects.get().active)
