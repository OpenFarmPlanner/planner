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

from accounts.consent import CURRENT_VERSIONS, record_acceptance
from accounts.models import (
    DocumentConsent,
    ReleaseNoteEntry,
    ReleaseNoteFeed,
    ReleaseNotePublication,
    ReleaseNoteSummary,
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
from crops.permissions import grant_public_library_moderator_access

ROOT = '/openfarmplanner/api/auth/account/whats-new/'
FIXTURES = Path(settings.BASE_DIR).parent / 'tests' / 'fixtures' / 'release_notes'
FIXTURE = FIXTURES / 'expected-manifest.json'
SUMMARY_FIXTURE = FIXTURES / 'expected-manifest-with-summary.json'
LEGAL_FIXTURE = FIXTURES / 'expected-manifest-with-legal.json'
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


def summary(
    summary_id: str, covers: list[str], areas: int = 2, replaces: list[str] | None = None
) -> dict[str, Any]:
    return {
        'id': summary_id,
        'covers': covers,
        'replaces': replaces or [],
        'areas': [
            {
                language: {'label': f'Area {index} {language}', 'text': f'{summary_id} {index}.'}
                for language in LANGUAGES
            }
            for index in range(1, areas + 1)
        ],
    }


def moderators_only(item: dict[str, Any]) -> dict[str, Any]:
    return {**item, 'audience': 'moderators'}


def legal(entry_id: str, document: str = 'privacy', **overrides: Any) -> dict[str, Any]:
    """A legal notice as the producer writes it: always a highlight, with its document."""
    return {
        **entry(entry_id, 'improved'),
        'highlight': True,
        'legal': True,
        'legal_document': document,
        **overrides,
    }


def consent(
    entry_id: str, version: Any, document: str = 'terms', **overrides: Any
) -> dict[str, Any]:
    """A legal notice of a change the consent page asks to accept."""
    return legal(entry_id, document, consent_version=version, **overrides)


def manifest_bytes(
    entries: list[dict[str, Any]],
    commit: str = COMMIT_A,
    *,
    replaced: dict[str, str] | None = None,
    version: str | None = None,
    summaries: list[dict[str, Any]] | None = None,
    **overrides: Any,
) -> bytes:
    replaced = replaced or {}
    data = {
        'format': 'openfarmplanner.user-release-notes',
        'schema_version': 1,
        'source': {'commit': commit, 'tree': 'f' * 40, 'app_version': version or get_version()},
        'languages': list(LANGUAGES),
        'content_sha256': content_digest(entries, replaced, summaries),
        'entries': entries,
        'replaced': replaced,
        **({'summaries': summaries} if summaries is not None else {}),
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
    summaries = fields.pop('summaries', None)
    manifest = parse_manifest(
        manifest_bytes(entries, commit, replaced=replaced, version=version, summaries=summaries)
    )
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

    def test_accepts_the_producers_golden_manifest_with_a_summary(self):
        data = json.loads(SUMMARY_FIXTURE.read_text())
        data['source']['app_version'] = get_version()
        manifest = parse_manifest(json.dumps(data).encode())
        (parsed,) = manifest.summaries
        self.assertEqual(parsed.id, 'release-1-2-0')
        self.assertEqual(parsed.covers, ('bed-rotation-hint', 'seed-export-date-fix'))
        self.assertEqual([area['de']['label'] for area in parsed.areas], ['Beetplanung', 'Export'])
        # The content hash covers the summaries: a changed area text no longer matches.
        data['summaries'][0]['areas'][1]['fr']['text'] = 'Autre texte.'
        with self.assertRaisesRegex(ManifestError, 'content_sha256 does not match'):
            parse_manifest(json.dumps(data).encode())

    def test_accepts_the_producers_golden_manifest_with_a_legal_notice(self):
        data = json.loads(LEGAL_FIXTURE.read_text())
        data['source']['app_version'] = get_version()
        manifest = parse_manifest(json.dumps(data).encode())
        self.assertEqual(
            {item.id: item.legal_document for item in manifest.entries},
            {'bed-rotation-hint': '', 'privacy-policy-update': 'privacy'},
        )
        # The hash covers the legal fields: dropping one no longer matches.
        for item in data['entries']:
            item.pop('legal', None)
        with self.assertRaisesRegex(ManifestError, 'content_sha256 does not match|legal'):
            parse_manifest(json.dumps(data).encode())

    def test_rejects_invalid_summaries_and_audiences(self):
        items = [entry('one'), entry('two')]
        missing_language = summary('s1', ['one'])
        del missing_language['areas'][0]['nl']
        unsafe = summary('s1', ['one'])
        unsafe['areas'][1]['de']['text'] = 'Siehe <a href="x">hier</a>'
        long_label = summary('s1', ['one'])
        long_label['areas'][0]['en']['label'] = 'x' * 41
        cases = {
            'language': (items, [missing_language]),
            'areas': (items, [summary('s1', ['one'], areas=6)]),
            'no areas': (items, [summary('s1', ['one'], areas=0)]),
            'unsafe': (items, [unsafe]),
            'label': (items, [long_label]),
            'unknown covered': (items, [summary('s1', ['missing'])]),
            'no covered': (items, [summary('s1', [])]),
            'duplicate': (items, [summary('s1', ['one']), summary('s1', ['two'])]),
            'replaced present': (
                items, [summary('s1', ['one']), summary('s2', ['two'], replaces=['s1'])]
            ),
            'self replacing': (items, [summary('s1', ['one'], replaces=['s1'])]),
            'not a list': (items, {'s1': summary('s1', ['one'])}),
            'audience': ([entry('one'), {**entry('two'), 'audience': 'admins'}], None),
        }
        for name, (manifest_entries, summaries) in cases.items():
            with self.subTest(name), self.assertRaises(ManifestError):
                parse_manifest(manifest_bytes(manifest_entries, summaries=summaries))
        parsed = parse_manifest(manifest_bytes([moderators_only(entry('one'))]))
        self.assertEqual(parsed.entries[0].audience, 'moderators')

    def test_legal_notices_carry_their_document_and_reject_inconsistent_fields(self):
        parsed = parse_manifest(manifest_bytes([legal('a'), legal('b', 'terms'), entry('c')]))
        self.assertEqual([item.legal_document for item in parsed.entries], ['privacy', 'terms', ''])
        cases = {
            'document without legal': {**entry('a'), 'legal_document': 'privacy'},
            'legal without document': {**entry('a'), 'legal': True},
            'unknown document': legal('a', 'imprint'),
            'legal false': legal('a', legal=False),
            'document as bool': legal('a', True),
            'moderators only': legal('a', audience='moderators'),
        }
        for name, item in cases.items():
            with self.subTest(name), self.assertRaises(ManifestError):
                parse_manifest(manifest_bytes([item]))

    def test_consent_version_is_an_optional_date_on_a_legal_notice(self):
        parsed = parse_manifest(
            manifest_bytes([consent('a', '2027-01-31'), legal('b', 'terms'), entry('c')])
        )
        self.assertEqual([item.consent_version for item in parsed.entries], ['2027-01-31', '', ''])
        cases = {
            'without legal': {**entry('a'), 'consent_version': '2027-01-31'},
            'not a date': consent('a', '2027-02-30'),
            'other format': consent('a', '31.01.2027'),
            'compact date': consent('a', '20270131'),
            'number': consent('a', 2027),
        }
        for name, item in cases.items():
            with self.subTest(name), self.assertRaises(ManifestError):
                parse_manifest(manifest_bytes([item]))

    def test_ignores_unknown_optional_fields(self):
        item = {**entry('one'), 'future_field': 1}
        self.assertEqual(len(parse_manifest(manifest_bytes([item], future=True)).entries), 1)

    def test_languages_targeting_is_optional_and_rejects_invalid_or_legal_entries(self):
        parsed = parse_manifest(
            manifest_bytes([{**entry('sv-news'), 'languages': ['sv', 'de']}, entry('all')])
        )
        self.assertEqual([item.languages for item in parsed.entries], [('de', 'sv'), ()])
        cases = {
            'unknown': {**entry('a'), 'languages': ['xx']},
            'regional': {**entry('a'), 'languages': ['sv-SE']},
            'empty': {**entry('a'), 'languages': []},
            'duplicate': {**entry('a'), 'languages': ['sv', 'sv']},
            'not a list': {**entry('a'), 'languages': 'sv'},
            'non-string': {**entry('a'), 'languages': [1]},
            'legal with languages': legal('a', languages=['sv']),
        }
        for name, item in cases.items():
            with self.subTest(name), self.assertRaises(ManifestError):
                parse_manifest(manifest_bytes([item]))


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


class LegalActivationTest(TestCase):
    def test_the_legal_document_is_stored_and_follows_a_corrected_redeploy(self):
        activate([legal('privacy-change'), entry('plain')], 'd1', hours=0)
        rows = {row.entry_id: row for row in ReleaseNoteEntry.objects.all()}
        self.assertEqual(
            (rows['privacy-change'].legal_document, rows['plain'].legal_document), ('privacy', '')
        )
        # The same entry shipped again as a terms notice keeps its row and publication.
        activate([legal('privacy-change', 'terms'), entry('plain')], 'd2', COMMIT_B, hours=1)
        row = ReleaseNoteEntry.objects.get(entry_id='privacy-change')
        self.assertEqual(row.legal_document, 'terms')
        self.assertEqual(row.introduced_by.deployment_id, 'd1')


class SummaryActivationTest(TestCase):
    def summaries(self) -> dict[str, ReleaseNoteSummary]:
        return {
            row.summary_id: row
            for row in ReleaseNoteSummary.objects.select_related('introduced_by')
        }

    def test_summary_keeps_its_first_publication_across_rollback_and_redeploy(self):
        items = [entry('one'), entry('two')]
        activate(items, 'release', COMMIT_A, hours=0, summaries=[summary('s1', ['one', 'two'])])
        activate(items, 'hotfix', COMMIT_B, hours=1, summaries=[summary('s1', ['one', 'two'])])
        self.assertEqual(self.summaries()['s1'].introduced_by.deployment_id, 'release')
        activate([entry('one')], 'rollback', COMMIT_C, hours=2)
        self.assertFalse(self.summaries()['s1'].available)
        activate(items, 'redeploy', COMMIT_A, hours=3, summaries=[summary('s1', ['one', 'two'])])
        row = self.summaries()['s1']
        self.assertEqual((row.available, row.introduced_by.deployment_id), (True, 'release'))
        self.assertEqual(row.areas[0]['de'], {'label': 'Area 1 de', 'text': 's1 1.'})

    def test_a_replacing_summary_takes_over_the_replaced_publication(self):
        items = [entry('one'), entry('two')]
        activate(items, 'staging-1', COMMIT_A, hours=0, summaries=[summary('draft', ['one'])])
        corrected = summary('final', ['one', 'two'], replaces=['draft'])
        activate([*items, entry('three')], 'staging-2', COMMIT_B, hours=1, summaries=[corrected])
        rows = self.summaries()
        self.assertEqual((rows['draft'].available, rows['draft'].superseded_by), (False, 'final'))
        self.assertEqual(rows['final'].introduced_by.deployment_id, 'staging-1')
        # Where the replaced summary never arrived (production), the replacement is simply new.
        ReleaseNoteSummary.objects.all().delete()
        activate(items, 'production', COMMIT_C, hours=2, summaries=[corrected])
        self.assertEqual(self.summaries()['final'].introduced_by.deployment_id, 'production')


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


class WhatsNewApiBase(APITestCase):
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

    def claim(
        self, user=None, *, legal: bool = True, summaries: bool = True
    ) -> dict[str, Any]:
        """Claim as the current client does: it renders the legal block and several summaries."""
        return self.client.post(
            f'{ROOT}summary/',
            {'account': (user or self.user).pk, 'legal': legal, 'summaries': summaries},
            format='json',
        ).data

    def feed(self, language: str = 'de') -> dict[str, Any]:
        return self.client.get(f'{ROOT}?account={self.user.pk}&language={language}').data

    def event(self, **data: Any):
        return self.client.post(ROOT, {'account': self.user.pk, **data}, format='json')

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


class WhatsNewApiTest(WhatsNewApiBase):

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

    def test_overview_shows_three_highlights_once_per_publication(self):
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
            self.assertEqual(set(first['entries'][0]['text']), {*LANGUAGES, 'sv'})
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
            self.assertTrue(self.status()['summary_due'])
            self.assertEqual(self.status()['unread'], 3)
            second = self.claim()
            self.assertEqual([item['id'] for item in second['entries']], ['e', 'd'])
            self.assertFalse(self.claim()['shown'])
        with self.at(START + timedelta(days=20)):
            self.assertFalse(self.claim()['shown'])
            self.assertEqual(self.status()['unread'], 1)

    def test_account_with_an_overview_yesterday_gets_the_summary_of_todays_publication(self):
        self.publish([entry('a')], 'r1', at=START, version='1.8.0')
        with self.at(START + timedelta(hours=1)):
            self.assertTrue(self.claim()['shown'])
        self.publish(
            [entry('a'), entry('b')],
            'r2',
            COMMIT_B,
            at=START + timedelta(days=1),
            version='1.9.0',
            summaries=[summary('s-1-9', ['b'])],
        )
        with self.at(START + timedelta(days=1, hours=1)):
            self.assertTrue(self.status()['summary_due'])
            claimed = self.claim()
            self.assertEqual(claimed['summary']['id'], 's-1-9')
            self.assertFalse(self.status()['summary_due'])
            self.assertFalse(self.claim()['shown'])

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

    def test_swedish_feed_shows_translations_and_falls_back_to_english_for_older_entries(self):
        item = entry('translated')
        item['text']['sv'] = {'summary': 'Svenska', 'details': None}
        self.publish([item, entry('old')], 'r1', at=START)
        feed = self.feed('sv')
        labels = {row['id']: row['text']['sv']['summary'] for row in feed['releases'][0]['entries']}
        self.assertEqual(labels, {'translated': 'Svenska', 'old': 'old en'})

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
        with self.assertNumQueries(6):
            self.feed()
        self.publish(
            [entry(f'entry-{index}') for index in range(12)],
            'r2',
            COMMIT_B,
            at=START + timedelta(hours=1),
        )
        with self.assertNumQueries(6):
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


class WhatsNewSummaryApiTest(WhatsNewApiBase):
    """Release summaries in the overview and history, and moderator-only entries."""

    def overview_areas(self, claimed: dict[str, Any], language: str = 'de') -> list[str]:
        return [area[language]['label'] for area in claimed['summary']['areas']]

    def feed_summaries(self, language: str = 'de') -> list[tuple[str, list[str], list[str]]]:
        return [
            (
                release['version'],
                [item['id'] for item in release['summaries']],
                [
                    area[language]['label']
                    for item in release['summaries']
                    for area in item['areas']
                ],
            )
            for release in self.feed(language)['releases']
        ]

    def test_overview_shows_the_summary_areas_in_order_without_marking_entries_read(self):
        items = [
            entry('a'),
            entry('b'),
            entry('c', 'improved', False),
            entry('fix', 'fixed', False),
        ]
        areas = summary('release', ['a', 'b', 'c'], areas=3)
        areas['areas'].reverse()
        self.publish(items, 'r1', at=START, version='1.8.0', summaries=[areas])
        with self.at(START + timedelta(hours=1)):
            self.assertTrue(self.status()['summary_due'])
            claimed = self.claim()
            self.assertFalse(self.claim()['shown'])
        self.assertTrue(claimed['shown'])
        self.assertEqual(claimed['entries'], [])
        self.assertEqual(self.overview_areas(claimed), ['Area 3 de', 'Area 2 de', 'Area 1 de'])
        self.assertEqual(
            self.overview_areas(claimed, 'pt'), ['Area 3 pt', 'Area 2 pt', 'Area 1 pt']
        )
        self.assertEqual(set(claimed['summary']['areas'][0]), {*LANGUAGES, 'sv'})
        self.assertEqual(claimed['summary']['id'], 'release')
        self.assertTrue(claimed['summary']['more'])  # the fix is not covered
        self.assertEqual(claimed['releases'], [self.release('r1')])
        self.assertEqual(claimed['summary']['release'], self.release('r1')['id'])
        # Showing the summary marks nothing as read: every entry stays unread.
        self.assertEqual(claimed['status']['unread'], 4)
        self.assertFalse(claimed['status']['summary_due'])
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual((row.whats_new_seen, row.whats_new_summarized), ([], []))
        self.assertEqual(row.whats_new_summaries_shown, ['release'])
        # The history shows the summary at the top of its release, in the requested language.
        release = self.feed('fr')['releases'][0]
        self.assertEqual(
            release['summaries'],
            [
                {
                    'id': 'release',
                    'release': release['id'],
                    'areas': [{'fr': area['fr']} for area in areas['areas']],
                }
            ],
        )
        self.assertEqual(self.status()['unread'], 4)

    def test_closing_sentence_only_when_unread_entries_remain_outside_the_summary(self):
        items = [entry('a'), entry('fix', 'fixed', False)]
        self.publish(items, 'r1', at=START, summaries=[summary('s1', ['a', 'fix'])])
        with self.at(START + timedelta(hours=1)):
            self.assertFalse(self.claim()['summary']['more'])
        self.client.force_authenticate(self.other)
        self.client.post(
            ROOT, {'account': self.other.pk, 'event': 'seen', 'entries': ['fix']}, format='json'
        )
        self.publish(
            [*items, entry('late', 'improved', False)],
            'r2',
            COMMIT_B,
            at=START + timedelta(hours=2),
            summaries=[summary('s1', ['a', 'fix'])],
        )
        with self.at(START + timedelta(hours=3)):
            claimed = self.claim(self.other)
        # 'late' belongs to r2, not to the summary's publication.
        self.assertEqual(claimed['summary']['id'], 's1')
        self.assertFalse(claimed['summary']['more'])

    def shown_summaries(self, claimed: dict[str, Any]) -> list[str]:
        return [item['id'] for item in claimed['summaries']]

    def publish_releases(self, count: int, *, first: int = 1) -> None:
        """Publish releases 1.1.0 to 1.<count>.0, each with a summary of its own entry.

        Releases below ``first`` are republished unchanged context but not activated again.
        """
        entries: list[dict[str, Any]] = []
        summaries: list[dict[str, Any]] = []
        for index in range(1, count + 1):
            entries = [*entries, entry(f'e{index}'), entry(f'x{index}', 'fixed', False)]
            summaries = [*summaries, summary(f's{index}', [f'e{index}'], areas=1)]
            if index < first:
                continue
            self.publish(
                entries, f'r{index}', COMMIT_B if index % 2 else COMMIT_A,
                at=START + timedelta(days=index), version=f'1.{index}.0', summaries=summaries,
            )

    def test_swedish_overview_falls_back_to_english_per_summary(self):
        older = summary('old', ['a'], areas=1)
        newer = summary('new', ['b'], areas=1)
        newer['areas'][0]['sv'] = {'label': 'Odling', 'text': 'Nya grödor.'}
        self.publish([entry('a')], 'r1', at=START, summaries=[older])
        self.publish(
            [entry('a'), entry('b')], 'r2', COMMIT_B, at=START + timedelta(days=1),
            summaries=[older, newer],
        )
        with self.at(START + timedelta(days=2)):
            claimed = self.claim()
        self.assertEqual(
            [item['areas'][0]['sv']['label'] for item in claimed['summaries']],
            ['Odling', 'Area 1 en'],
        )
        self.assertEqual(self.overview_areas(claimed, 'sv'), ['Odling'])

    def test_two_missed_summaries_are_shown_newest_first_and_recorded(self):
        self.publish_releases(2)
        with self.at(START + timedelta(days=3)):
            self.assertTrue(self.status()['summary_due'])
            claimed = self.claim()
            self.assertFalse(self.claim()['shown'])
        self.assertEqual(self.shown_summaries(claimed), ['s2', 's1'])
        self.assertEqual(claimed['summary']['id'], 's2')
        self.assertEqual(claimed['entries'], [])
        self.assertEqual(claimed['releases'], [self.release('r2'), self.release('r1')])
        self.assertEqual(
            [item['release'] for item in claimed['summaries']],
            [self.release('r2')['id'], self.release('r1')['id']],
        )
        # Every unread entry stays unread, each release has an uncovered fix.
        self.assertEqual(claimed['status']['unread'], 4)
        self.assertTrue(all(item['more'] for item in claimed['summaries']))
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(sorted(row.whats_new_summaries_shown), ['s1', 's2'])
        self.assertEqual((row.whats_new_seen, row.whats_new_summarized), ([], []))
        self.assertEqual(
            [item[1] for item in self.feed_summaries()], [['s2'], ['s1']]
        )

    def test_an_account_that_saw_the_first_overview_gets_only_the_new_summary(self):
        self.publish_releases(1)
        with self.at(START + timedelta(days=1, hours=1)):
            self.assertEqual(self.shown_summaries(self.claim()), ['s1'])
        self.publish_releases(2, first=2)
        with self.at(START + timedelta(days=3)):
            claimed = self.claim()
            # An account that missed both still gets both.
            self.client.force_authenticate(self.other)
            other = self.claim(self.other)
        self.assertEqual(self.shown_summaries(claimed), ['s2'])
        self.assertEqual(claimed['releases'], [self.release('r2')])
        self.assertEqual(self.shown_summaries(other), ['s2', 's1'])

    def test_a_summary_whose_covered_entries_were_all_read_is_left_out(self):
        self.publish_releases(2)
        self.assertEqual(self.event(event='seen', entries=['e1']).status_code, 200)
        with self.at(START + timedelta(days=3)):
            claimed = self.claim()
        self.assertEqual(self.shown_summaries(claimed), ['s2'])
        self.assertEqual(claimed['releases'], [self.release('r2')])

    def test_partly_read_covered_entries_keep_the_summary_due(self):
        entries = [entry('a'), entry('b'), entry('fix', 'fixed', False)]
        self.publish(
            entries, 'r1', at=START, version='1.1.0', summaries=[summary('s1', ['a', 'b'])]
        )
        self.event(event='seen', entries=['a'])
        with self.at(START + timedelta(hours=1)):
            self.assertEqual(self.shown_summaries(self.claim()), ['s1'])

    def test_all_summaries_read_in_the_history_open_no_overview(self):
        self.publish_releases(2)
        self.event(event='seen', entries=['e1', 'e2'])
        with self.at(START + timedelta(days=3)):
            self.assertFalse(self.status()['summary_due'])
            self.assertFalse(self.claim()['shown'])

    def test_four_missed_summaries_show_three_and_leave_the_oldest_in_the_history(self):
        self.publish_releases(4)
        with self.at(START + timedelta(days=5)):
            claimed = self.claim()
            self.assertFalse(self.claim()['shown'])
        self.assertEqual(self.shown_summaries(claimed), ['s4', 's3', 's2'])
        self.assertEqual(
            claimed['releases'], [self.release('r4'), self.release('r3'), self.release('r2')]
        )
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(sorted(row.whats_new_summaries_shown), ['s2', 's3', 's4'])
        # The fourth stays reachable in the history and never opens a later overview.
        self.assertEqual(
            [item[1] for item in self.feed_summaries()], [['s4'], ['s3'], ['s2'], ['s1']]
        )
        with self.at(START + timedelta(days=30)):
            self.assertFalse(self.status()['summary_due'])

    def test_a_client_without_the_summaries_flag_gets_and_records_the_newest_only(self):
        self.publish_releases(2)
        with self.at(START + timedelta(days=3)):
            claimed = self.claim(summaries=False)
        self.assertEqual(self.shown_summaries(claimed), ['s2'])
        self.assertEqual(claimed['summary']['id'], 's2')
        self.assertEqual(claimed['releases'], [self.release('r2')])
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(row.whats_new_summaries_shown, ['s2'])

    def test_replaced_summaries_are_shown_once_in_their_original_release(self):
        self.publish_releases(2)
        with self.at(START + timedelta(days=3)):
            self.assertEqual(self.shown_summaries(self.claim()), ['s2', 's1'])
        self.publish(
            [entry('e1'), entry('x1', 'fixed', False), entry('e2'), entry('x2', 'fixed', False)],
            'r3', COMMIT_C, at=START + timedelta(days=4), version='1.2.0',
            summaries=[
                summary('s1b', ['e1'], areas=1, replaces=['s1']),
                summary('s2b', ['e2'], areas=1, replaces=['s2']),
            ],
        )
        with self.at(START + timedelta(days=5)):
            self.assertFalse(self.claim()['shown'])
            self.client.force_authenticate(self.other)
            other = self.claim(self.other)
        self.assertEqual(self.shown_summaries(other), ['s2b', 's1b'])
        self.assertEqual(other['releases'], [self.release('r2'), self.release('r1')])

    def test_the_closing_sentence_flag_is_per_summary(self):
        self.publish_releases(1)
        self.publish(
            [entry('e1'), entry('x1', 'fixed', False), entry('e2')],
            'r2', COMMIT_A, at=START + timedelta(days=2), version='1.2.0',
            summaries=[summary('s1', ['e1']), summary('s2', ['e2'])],
        )
        with self.at(START + timedelta(days=3)):
            claimed = self.claim()
        self.assertEqual(
            [(item['id'], item['more']) for item in claimed['summaries']],
            [('s2', False), ('s1', True)],
        )

    def test_the_legal_block_comes_with_several_summaries(self):
        self.publish_releases(2)
        self.publish(
            [entry('e1'), entry('x1', 'fixed', False), entry('e2'), entry('x2', 'fixed', False),
             legal('privacy-update')],
            'r3', COMMIT_C, at=START + timedelta(days=3), version='1.3.0',
            summaries=[summary('s1', ['e1']), summary('s2', ['e2'])],
        )
        with self.at(START + timedelta(days=4)):
            claimed = self.claim()
        self.assertEqual([item['id'] for item in claimed['legal']], ['privacy-update'])
        self.assertEqual(self.shown_summaries(claimed), ['s2', 's1'])

    def test_one_activation_with_several_new_summaries_shows_the_newest_release(self):
        items = [entry('a'), entry('b')]
        self.publish(
            items,
            'r1',
            at=START,
            summaries=[summary('release-1-100-0', ['b']), summary('release-1-99-0', ['a'])],
        )
        with self.at(START + timedelta(hours=1)):
            self.assertEqual(self.claim()['summary']['id'], 'release-1-100-0')
        self.assertEqual(
            self.feed_summaries()[0][1], ['release-1-100-0', 'release-1-99-0']
        )

    def test_a_newer_publication_without_a_summary_adds_its_highlights_to_the_due_summary(self):
        self.publish(
            [entry('a')], 'r1', at=START, version='1.1.0', summaries=[summary('s1', ['a'])]
        )
        self.publish(
            [entry('a'), entry('hotfix-highlight'), entry('hotfix-fix', 'fixed', False)],
            'r2', COMMIT_B, at=START + timedelta(hours=1), version='1.2.0',
            summaries=[summary('s1', ['a'])],
        )
        with self.at(START + timedelta(hours=2)):
            claimed = self.claim()
            self.assertFalse(self.claim()['shown'])
        # The summary's own highlight is covered, so only the newer one is listed beside it.
        self.assertEqual(self.shown_summaries(claimed), ['s1'])
        self.assertEqual([item['id'] for item in claimed['entries']], ['hotfix-highlight'])
        self.assertEqual(claimed['releases'], [self.release('r2'), self.release('r1')])
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(row.whats_new_summaries_shown, ['s1'])
        self.assertEqual(row.whats_new_summarized, ['hotfix-highlight'])
        self.assertEqual(claimed['status']['unread'], 2)  # the shown highlight counts as presented

    def test_highlights_a_shown_summary_covers_are_not_listed_again(self):
        items = [entry('a'), entry('b'), entry('uncovered-highlight')]
        self.publish(
            items, 'r1', at=START, version='1.1.0', summaries=[summary('s1', ['a', 'b'])]
        )
        with self.at(START + timedelta(hours=1)):
            claimed = self.claim()
        self.assertEqual(self.shown_summaries(claimed), ['s1'])
        # Same publication: the closing sentence stands for the uncovered highlight.
        self.assertEqual(claimed['entries'], [])
        self.assertTrue(claimed['summaries'][0]['more'])

    def test_a_client_without_the_summaries_flag_gets_no_highlights_beside_the_summary(self):
        self.publish([entry('a')], 'r1', at=START, summaries=[summary('s1', ['a'])])
        self.publish(
            [entry('a'), entry('hotfix-highlight')], 'r2', COMMIT_B, at=START + timedelta(hours=1),
            summaries=[summary('s1', ['a'])],
        )
        with self.at(START + timedelta(hours=2)):
            claimed = self.claim(summaries=False)
        self.assertEqual(self.shown_summaries(claimed), ['s1'])
        self.assertEqual(claimed['entries'], [])
        self.assertEqual(UserProjectSettings.objects.get(user=self.user).whats_new_summarized, [])

    def test_redeploy_rollback_and_hotfix_never_announce_a_summary_twice(self):
        items = [entry('a'), entry('b', 'improved', False)]
        summaries = [summary('s1', ['a', 'b'])]
        self.publish(items, 'r1', at=START, version='1.8.0', summaries=summaries)
        with self.at(START + timedelta(hours=1)):
            self.assertEqual(self.claim()['summary']['id'], 's1')
        self.publish([entry('a')], 'rollback', COMMIT_C, at=START + timedelta(days=8))
        self.assertEqual(self.feed_summaries(), [('1.8.0', [], [])])
        self.publish(
            items, 'redeploy', COMMIT_A, at=START + timedelta(days=9), summaries=summaries
        )
        self.assertEqual(self.feed_summaries()[0][1], ['s1'])
        with self.at(START + timedelta(days=10)):
            self.assertFalse(self.status()['summary_due'])
            self.assertFalse(self.claim()['shown'])
        # An unchanged-version hotfix: its new highlight opens an overview, never the summary
        # again, and the highlights the summary already covered do not fill it.
        self.publish(
            [*items, entry('hotfix-fix', 'fixed', False), entry('hotfix-highlight')],
            'hotfix',
            COMMIT_B,
            at=START + timedelta(days=11),
            version='1.8.0',
            summaries=summaries,
        )
        with self.at(START + timedelta(days=12)):
            claimed = self.claim()
        self.assertEqual(claimed['summaries'], [])
        self.assertEqual([item['id'] for item in claimed['entries']], ['hotfix-highlight'])
        self.assertEqual(ReleaseNoteSummary.objects.get().introduced_by.deployment_id, 'r1')

    def test_a_replaced_summary_disappears_and_the_correction_is_not_announced_again(self):
        items = [entry('a'), entry('b')]
        self.publish(items, 's1', at=START, version='1.8.0', summaries=[summary('draft', ['a'])])
        with self.at(START + timedelta(hours=1)):
            self.assertEqual(self.claim()['summary']['id'], 'draft')
        corrected = summary('final', ['a', 'b'], areas=3, replaces=['draft'])
        self.publish(
            items, 's2', COMMIT_B, at=START + timedelta(days=8), version='1.8.0',
            summaries=[corrected],
        )
        self.assertEqual(
            self.feed_summaries(), [('1.8.0', ['final'], ['Area 1 de', 'Area 2 de', 'Area 3 de'])]
        )
        with self.at(START + timedelta(days=9)):
            self.assertFalse(self.claim()['shown'])
            # An account that missed the draft sees the correction under the original release.
            self.client.force_authenticate(self.other)
            claimed = self.claim(self.other)
        self.assertEqual(claimed['summary']['id'], 'final')
        self.assertEqual(claimed['releases'], [self.release('s1')])

    def test_moderator_entries_are_hidden_from_other_accounts(self):
        items = [
            entry('everyone'),
            moderators_only(entry('queue-tools')),
            moderators_only(entry('bulk-approve', 'improved', False)),
        ]
        self.publish(items, 'r1', at=START)
        grant_public_library_moderator_access(self.other)
        with self.at(START + timedelta(hours=1)):
            status = self.status()
            claimed = self.claim()
        self.assertEqual(status['unread'], 1)
        self.assertEqual([item['id'] for item in claimed['entries']], ['everyone'])
        self.assertEqual(
            [item['id'] for release in self.feed()['releases'] for item in release['entries']],
            ['everyone'],
        )
        self.client.force_authenticate(self.other)
        self.assertEqual(self.status(self.other)['unread'], 3)
        with self.at(START + timedelta(hours=1)):
            moderator = self.claim(self.other)
        self.assertEqual([item['id'] for item in moderator['entries']], ['everyone', 'queue-tools'])
        # A user who becomes a moderator later finds the entries in the history.
        grant_public_library_moderator_access(self.user)
        self.user = get_user_model().objects.get(pk=self.user.pk)
        self.client.force_authenticate(self.user)
        self.assertEqual(
            {item['id'] for release in self.feed()['releases'] for item in release['entries']},
            {'everyone', 'queue-tools', 'bulk-approve'},
        )

    def test_moderator_entries_never_count_for_a_summary_shown_to_others(self):
        items = [entry('a'), moderators_only(entry('queue', 'improved', False))]
        self.publish(items, 'r1', at=START, summaries=[summary('s1', ['a'])])
        with self.at(START + timedelta(hours=1)):
            claimed = self.claim()
        self.assertFalse(claimed['summary']['more'])
        self.assertEqual(claimed['status']['unread'], 1)
        # A summary covering only moderator entries never opens an overview for others.
        self.publish(
            [*items, moderators_only(entry('mod-only'))],
            'r2',
            COMMIT_B,
            at=START + timedelta(days=8),
            summaries=[summary('s1', ['a']), summary('s2', ['mod-only'])],
        )
        with self.at(START + timedelta(days=9)):
            self.assertFalse(self.status()['summary_due'])

    def test_summary_queries_stay_constant(self):
        for user in (self.user, self.other):
            UserProjectSettings.objects.create(user=user)
        entries = [entry('first-a'), moderators_only(entry('first-b'))]
        summaries = [summary('s1', ['first-a'])]
        self.publish(entries, 'r1', at=START, summaries=summaries)
        with self.at(START + timedelta(hours=1)), self.assertNumQueries(11):
            self.assertEqual(self.claim()['summary']['id'], 's1')
        with self.assertNumQueries(6):
            self.assertEqual(len(self.feed()['releases']), 1)
        for index in range(2, 6):
            entries = [*entries, entry(f'r{index}-a'), moderators_only(entry(f'r{index}-b'))]
            summaries = [*summaries, summary(f's{index}', [f'r{index}-a'], areas=5)]
            self.publish(
                entries, f'r{index}', COMMIT_B, at=START + timedelta(hours=index),
                summaries=summaries,
            )
        self.client.force_authenticate(self.other)
        with self.at(START + timedelta(hours=10)), self.assertNumQueries(11):
            self.assertEqual(self.claim(self.other)['summary']['id'], 's5')
        self.client.force_authenticate(self.user)
        with self.assertNumQueries(6):
            self.assertEqual(len(self.feed()['releases']), 5)


class WhatsNewLegalNoticeApiTest(WhatsNewApiBase):
    """Privacy and terms notices: their own overview block, independent of summaries and opt-out."""

    def legal_ids(self, claimed: dict[str, Any]) -> list[str]:
        return [item['id'] for item in claimed['legal']]

    def test_a_privacy_change_reaches_the_overview_even_when_the_summary_ignores_it(self):
        items = [entry('a'), entry('b'), legal('privacy-change')]
        self.publish(items, 'r1', at=START, summaries=[summary('s1', ['a', 'b'])])
        with self.at(START + timedelta(hours=1)):
            status = self.status()
            self.assertTrue(status['summary_due'])
            claimed = self.claim()
        self.assertTrue(claimed['shown'])
        self.assertEqual(self.legal_ids(claimed), ['privacy-change'])
        self.assertEqual(claimed['summary']['id'], 's1')
        self.assertEqual(claimed['entries'], [])
        notice = claimed['legal'][0]
        self.assertEqual((notice['legal'], notice['highlight']), ('privacy', True))
        self.assertEqual(set(notice['text']), {*LANGUAGES, 'sv'})
        self.assertFalse(claimed['status']['summary_due'])
        self.assertFalse(self.claim()['shown'])

    def test_legal_notices_never_appear_as_highlights_or_in_the_closing_sentence(self):
        self.publish(
            [entry('a'), legal('privacy-change')],
            'r1',
            at=START,
            version='1.8.0',
            summaries=[summary('s1', ['a'])],
        )
        with self.at(START + timedelta(hours=1)):
            claimed = self.claim()
        self.assertFalse(claimed['summary']['more'])
        self.assertEqual(self.legal_ids(claimed), ['privacy-change'])
        self.publish(
            [entry('b'), legal('terms-change', 'terms')],
            'r2',
            COMMIT_B,
            at=START + timedelta(days=1),
        )
        with self.at(START + timedelta(days=1, hours=1)):
            highlights = self.claim()
        self.assertEqual([item['id'] for item in highlights['entries']], ['b'])
        self.assertEqual(self.legal_ids(highlights), ['terms-change'])

    def test_a_release_with_only_a_privacy_change_opens_the_overview(self):
        self.publish([legal('privacy-change')], 'r1', at=START, version='1.8.0')
        with self.at(START + timedelta(hours=1)):
            self.assertTrue(self.status()['summary_due'])
            claimed = self.claim()
        self.assertEqual((claimed['entries'], claimed['summary']), ([], None))
        self.assertEqual(claimed['releases'], [])
        self.assertEqual(self.legal_ids(claimed), ['privacy-change'])

    def test_a_summary_covering_only_a_legal_notice_opens_nothing_by_itself(self):
        self.publish(
            [legal('privacy-change'), entry('fix', 'fixed', False)],
            'r1',
            at=START,
            summaries=[summary('s1', ['privacy-change'])],
        )
        with self.at(START + timedelta(hours=1)):
            claimed = self.claim()
        self.assertEqual(self.legal_ids(claimed), ['privacy-change'])
        self.assertIsNone(claimed['summary'])

    def test_a_user_who_missed_two_deploys_sees_both_notices_newest_first_without_a_limit(self):
        self.publish([legal('privacy-one')], 'r1', at=START)
        self.publish(
            [legal('privacy-one'), legal('terms-two', 'terms')],
            'r2',
            COMMIT_B,
            at=START + timedelta(days=3),
        )
        extras = [legal(f'privacy-extra-{index}') for index in range(4)]
        self.publish(
            [legal('privacy-one'), legal('terms-two', 'terms'), *extras],
            'r3',
            COMMIT_C,
            at=START + timedelta(days=5),
        )
        with self.at(START + timedelta(days=6)):
            claimed = self.claim()
        self.assertEqual(
            self.legal_ids(claimed),
            [*(f'privacy-extra-{index}' for index in range(4)), 'terms-two', 'privacy-one'],
        )
        self.assertEqual([item['legal'] for item in claimed['legal']][-2:], ['terms', 'privacy'])

    def test_the_legal_block_survives_the_opt_out_and_carries_nothing_else(self):
        """Offline for months, opened the history once, then turned the automatic overview off."""
        self.publish([legal('privacy-one'), entry('a')], 'r1', at=START)
        self.publish(
            [legal('privacy-one'), entry('a'), legal('terms-two', 'terms'), entry('b')],
            'r2',
            COMMIT_B,
            at=START + timedelta(days=60),
            summaries=[summary('s1', ['a', 'b'])],
        )
        with self.at(START + timedelta(days=90)):
            self.event(event='seen', entries=['privacy-one', 'a'])
            self.event(event='auto_show', enabled=False)
        self.publish(
            [
                legal('privacy-one'),
                entry('a'),
                legal('terms-two', 'terms'),
                entry('b'),
                legal('privacy-three'),
            ],
            'r3',
            COMMIT_C,
            at=START + timedelta(days=170),
        )
        with self.at(START + timedelta(days=180)):
            status = self.status()
            self.assertTrue(status['summary_due'])
            self.assertFalse(status['auto_show'])
            claimed = self.claim()
        self.assertEqual(self.legal_ids(claimed), ['privacy-three', 'terms-two', 'privacy-one'])
        self.assertEqual(
            (claimed['entries'], claimed['summary'], claimed['releases']), ([], None, [])
        )
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(row.whats_new_summarized, [])
        self.assertEqual(row.whats_new_summaries_shown, [])
        self.assertIsNone(row.whats_new_summary_at)
        # Neither the status nor a later claim presents the same notices again.
        with self.at(START + timedelta(days=181)):
            self.assertFalse(self.status()['summary_due'])
            self.assertFalse(self.claim()['shown'])

    def test_turning_updates_back_on_still_offers_the_summary_missed_while_off(self):
        self.event(event='auto_show', enabled=False)
        self.publish(
            [entry('a'), legal('privacy-change')], 'r1', at=START, summaries=[summary('s1', ['a'])]
        )
        with self.at(START + timedelta(hours=1)):
            self.assertEqual(self.legal_ids(self.claim()), ['privacy-change'])
        self.event(event='auto_show', enabled=True)
        with self.at(START + timedelta(hours=2)):
            claimed = self.claim()
        self.assertEqual(claimed['summary']['id'], 's1')
        self.assertEqual(claimed['legal'], [])

    def test_a_client_without_the_legal_block_never_consumes_the_notices(self):
        self.publish([legal('privacy-change'), entry('a', 'fixed', False)], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            self.assertTrue(self.status()['summary_due'])
            stale = self.claim(legal=False)
            self.assertFalse(stale['shown'])
            self.assertEqual(stale['legal'], [])
            row = UserProjectSettings.objects.get(user=self.user)
            self.assertEqual(row.whats_new_legal_shown, [])
            self.assertTrue(self.status()['summary_due'])
            self.assertEqual(self.legal_ids(self.claim()), ['privacy-change'])
        # Without the flag the request is the one older clients send.
        response = self.client.post(f'{ROOT}summary/', {'account': self.user.pk}, format='json')
        self.assertFalse(response.data['shown'])

    def test_entries_are_shown_once_across_tabs_devices_and_requests(self):
        self.publish([legal('privacy-change'), entry('a')], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            results = [self.claim() for _ in range(3)]
        self.assertEqual([bool(result['legal']) for result in results], [True, False, False])
        self.assertEqual(
            UserProjectSettings.objects.get(user=self.user).whats_new_legal_shown,
            ['privacy-change'],
        )
        # Another account still gets its own presentation.
        self.client.force_authenticate(self.other)
        with self.at(START + timedelta(hours=2)):
            self.assertEqual(self.legal_ids(self.claim(self.other)), ['privacy-change'])

    def test_opening_the_history_marks_the_notice_read_but_keeps_it_for_the_overview(self):
        self.publish([legal('privacy-change')], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            feed = self.feed()
            self.assertTrue(feed['releases'][0]['entries'][0]['unread'])
            seen = self.event(event='seen', entries=['privacy-change']).data
            self.assertEqual(seen['unread'], 0)
            self.assertTrue(seen['summary_due'])
            claimed = self.claim()
        self.assertEqual(self.legal_ids(claimed), ['privacy-change'])
        self.assertFalse(claimed['legal'][0]['unread'])
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(row.whats_new_seen, ['privacy-change'])

    def test_showing_the_overview_leaves_the_notice_unread_in_the_history(self):
        self.publish([legal('privacy-change'), entry('a')], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            claimed = self.claim()
            self.assertEqual(claimed['status']['unread'], 1)
            entries = self.feed()['releases'][0]['entries']
        self.assertEqual(
            {item['id']: (item['unread'], item['legal']) for item in entries},
            {'privacy-change': (True, 'privacy'), 'a': (False, None)},
        )

    def test_accounts_created_after_the_publication_and_baselines_get_nothing(self):
        self.publish([legal('baseline-notice')], 'baseline', at=START, historical=True)
        self.publish([legal('privacy-change')], 'r1', COMMIT_B, at=START + timedelta(hours=1))
        newcomer = get_user_model().objects.create_user(username='newcomer', password='testpass')
        self.client.force_authenticate(newcomer)
        self.assertFalse(self.status(newcomer)['summary_due'])
        self.assertFalse(self.claim(newcomer)['shown'])
        self.client.force_authenticate(self.user)
        with self.at(START + timedelta(hours=2)):
            self.assertEqual(self.legal_ids(self.claim()), ['privacy-change'])

    def test_a_rolled_back_or_replaced_notice_is_not_shown(self):
        self.publish([legal('privacy-one')], 'r1', at=START)
        self.publish(
            [entry('a', 'fixed', False)], 'rollback', COMMIT_B, at=START + timedelta(hours=1)
        )
        with self.at(START + timedelta(hours=2)):
            self.assertFalse(self.status()['summary_due'])
        newer = legal('privacy-two', replaces=['privacy-one'])
        self.publish(
            [newer],
            'r2',
            COMMIT_C,
            at=START + timedelta(hours=3),
            replaced={'privacy-one': 'privacy-two'},
        )
        with self.at(START + timedelta(hours=4)):
            claimed = self.claim()
        self.assertEqual(self.legal_ids(claimed), ['privacy-two'])
        self.assertEqual(claimed['legal'][0]['id'], 'privacy-two')

    def test_the_history_marks_every_legal_notice_with_its_document(self):
        items = [legal('privacy-change'), legal('terms-change', 'terms'), entry('a')]
        self.publish(items, 'r1', at=START)
        entries = {item['id']: item for item in self.feed('nl')['releases'][0]['entries']}
        self.assertEqual(
            {key: item['legal'] for key, item in entries.items()},
            {'privacy-change': 'privacy', 'terms-change': 'terms', 'a': None},
        )
        self.assertTrue(entries['privacy-change']['highlight'])

    def test_a_legal_notice_without_the_highlight_flag_is_still_a_highlight(self):
        self.publish([legal('privacy-change', highlight=False)], 'r1', at=START)
        item = self.feed()['releases'][0]['entries'][0]
        self.assertTrue(item['highlight'])

    def test_legal_queries_stay_constant(self):
        for user in (self.user, self.other):
            UserProjectSettings.objects.create(user=user)
        entries = [legal('privacy-0'), entry('a')]
        self.publish(entries, 'r1', at=START)
        with self.at(START + timedelta(hours=1)), self.assertNumQueries(9):
            self.assertEqual(len(self.claim()['legal']), 1)
        for index in range(2, 7):
            entries = [*entries, legal(f'privacy-{index}'), legal(f'terms-{index}', 'terms')]
            self.publish(entries, f'r{index}', COMMIT_B, at=START + timedelta(hours=index + 1))
        self.client.force_authenticate(self.other)
        with self.at(START + timedelta(hours=10)), self.assertNumQueries(9):
            self.assertEqual(len(self.claim(self.other)['legal']), 11)
        self.client.force_authenticate(self.user)
        with self.assertNumQueries(6):
            self.assertEqual(len(self.feed()['releases']), 6)

    def test_three_privacy_and_one_terms_across_deploys_are_recorded_individually(self):
        p1, p2, p3 = legal('privacy-1'), legal('privacy-2'), legal('privacy-3')
        t1 = legal('terms-1', 'terms')
        self.publish([p1], 'r1', at=START)
        self.publish([p1, t1, p2], 'r2', COMMIT_B, at=START + timedelta(days=1))
        self.publish([p1, t1, p2, p3], 'r3', COMMIT_C, at=START + timedelta(days=2))
        with self.at(START + timedelta(days=3)):
            claimed = self.claim()
        self.assertEqual(
            set(self.legal_ids(claimed)), {'privacy-1', 'privacy-2', 'privacy-3', 'terms-1'}
        )
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(
            set(row.whats_new_legal_shown), {'privacy-1', 'privacy-2', 'privacy-3', 'terms-1'}
        )
        with self.at(START + timedelta(days=4)):
            self.assertFalse(self.status()['summary_due'])
            self.assertFalse(self.claim()['shown'])
        self.publish(
            [p1, t1, p2, p3, legal('privacy-4')], 'r4', COMMIT_A, at=START + timedelta(days=5)
        )
        with self.at(START + timedelta(days=6)):
            later = self.claim()
        self.assertEqual(self.legal_ids(later), ['privacy-4'])


class WhatsNewLanguageTargetingApiTest(WhatsNewApiBase):
    """Language-targeted entries: filtered in overview and unread count, visible in full history."""

    def sv_entry(self, entry_id: str = 'sv-ui', highlight: bool = True) -> dict[str, Any]:
        return {**entry(entry_id, 'new', highlight), 'languages': ['sv']}

    def set_ui_language(self, user, language: str) -> None:
        settings_row, _ = UserProjectSettings.objects.get_or_create(user=user)
        settings_row.ui_language = language
        settings_row.save(update_fields=['ui_language'])

    def status_with(self, accept_language: str, user=None) -> dict[str, Any]:
        target = user or self.user
        return self.client.get(
            f'{ROOT}status/?account={target.pk}', HTTP_ACCEPT_LANGUAGE=accept_language
        ).data

    def claim_with(self, accept_language: str, user=None) -> dict[str, Any]:
        target = user or self.user
        return self.client.post(
            f'{ROOT}summary/',
            {'account': target.pk, 'legal': True, 'summaries': True},
            format='json',
            HTTP_ACCEPT_LANGUAGE=accept_language,
        ).data

    def feed_with(self, language: str, accept_language: str) -> dict[str, Any]:
        return self.client.get(
            f'{ROOT}?account={self.user.pk}&language={language}',
            HTTP_ACCEPT_LANGUAGE=accept_language,
        ).data

    def test_activation_persists_languages_and_defaults_to_empty(self):
        self.publish([self.sv_entry(), entry('all')], 'r1', at=START)
        rows = {row.entry_id: row.languages for row in ReleaseNoteEntry.objects.all()}
        self.assertEqual(rows, {'sv-ui': ['sv'], 'all': []})

    def test_german_account_and_browser_does_not_see_sv_in_overview_or_unread_count(self):
        self.set_ui_language(self.user, 'de')
        self.publish([self.sv_entry()], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            status = self.status_with('de, de-DE')
            self.assertEqual((status['summary_due'], status['unread']), (False, 0))
            claimed = self.claim_with('de, de-DE')
            self.assertFalse(claimed['shown'])
            feed = self.feed_with('de', 'de, de-DE')
        self.assertEqual(feed['unread'], 0)
        items = feed['releases'][0]['entries']
        self.assertEqual([(item['id'], item['unread']) for item in items], [('sv-ui', False)])

    def test_english_account_with_swedish_regional_browser_sees_sv_in_overview(self):
        self.set_ui_language(self.user, 'en')
        self.set_ui_language(self.other, 'en')
        self.publish([self.sv_entry()], 'r1', at=START)
        for user, header in ((self.user, 'en, sv-SE, en-US'), (self.other, 'en, sv-FI')):
            with self.subTest(header):
                self.client.force_authenticate(user)
                with self.at(START + timedelta(hours=1)):
                    status = self.status_with(header, user)
                    self.assertEqual((status['summary_due'], status['unread']), (True, 1))
                    claimed = self.claim_with(header, user)
                    self.assertTrue(claimed['shown'])
                    self.assertEqual([item['id'] for item in claimed['entries']], ['sv-ui'])

    def test_swedish_account_sees_sv_even_with_german_browser_and_q_zero_is_ignored(self):
        self.set_ui_language(self.user, 'sv')
        self.set_ui_language(self.other, 'auto')
        self.publish([self.sv_entry()], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            self.assertTrue(self.status_with('de')['summary_due'])
        self.client.force_authenticate(self.other)
        with self.at(START + timedelta(hours=1)):
            self.assertEqual(self.status_with('de;q=1, sv;q=0', self.other)['unread'], 0)
            self.assertFalse(self.status_with('de;q=1, sv;q=0', self.other)['summary_due'])

    def test_matching_language_highlight_appears_alongside_same_release_summary(self):
        self.set_ui_language(self.user, 'en')
        self.set_ui_language(self.other, 'de')
        self.publish(
            [entry('a'), self.sv_entry()],
            'r1',
            at=START,
            summaries=[summary('s1', ['a'])],
        )
        with self.at(START + timedelta(hours=1)):
            sv_claimed = self.claim_with('en, sv-SE')
        self.assertEqual([s['id'] for s in sv_claimed['summaries']], ['s1'])
        self.assertEqual([e['id'] for e in sv_claimed['entries']], ['sv-ui'])
        self.client.force_authenticate(self.other)
        with self.at(START + timedelta(hours=1)):
            de_claimed = self.claim_with('de', self.other)
        self.assertEqual([s['id'] for s in de_claimed['summaries']], ['s1'])
        self.assertEqual(de_claimed['entries'], [])

    def test_older_client_without_accept_language_keeps_working(self):
        self.publish([self.sv_entry(), entry('all')], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            status = self.status()
            self.assertEqual((status['summary_due'], status['unread']), (True, 1))
            claimed = self.claim()
        self.assertEqual([e['id'] for e in claimed['entries']], ['all'])


class ConsentNoticeOverviewTest(WhatsNewApiBase):
    """A change the consent page asks to accept is history only, never announced."""

    def history(self) -> dict[str, tuple[bool, str | None]]:
        return {
            item['id']: (item['unread'], item['legal'])
            for release in self.feed()['releases']
            for item in release['entries']
        }

    def test_it_neither_opens_an_overview_nor_counts_as_unread(self):
        self.publish([consent('terms-v2', '2027-01-31')], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            status = self.status()
            self.assertEqual((status['summary_due'], status['unread']), (False, 0))
            self.assertFalse(self.claim()['shown'])
        self.assertEqual(self.history(), {'terms-v2': (False, 'terms')})

    def test_it_stays_silent_whether_accepted_before_or_after_the_activation(self):
        record_acceptance(self.user, DocumentConsent.DOCUMENT_TERMS)
        self.publish([consent('terms-v2', '2027-01-31')], 'r1', at=START)
        for user in (self.user, self.other):
            self.client.force_authenticate(user)
            with self.at(START + timedelta(hours=1)):
                self.assertFalse(self.claim(user)['shown'])
        record_acceptance(self.other, DocumentConsent.DOCUMENT_TERMS)
        with self.at(START + timedelta(hours=2)):
            self.assertFalse(self.claim(self.other)['shown'])

    def test_the_overview_shows_only_the_other_due_notices(self):
        self.publish(
            [
                consent('terms-v2', '2027-01-31'),
                legal('terms-clarified', 'terms'),
                legal('privacy-change'),
                entry('a'),
            ],
            'r1',
            at=START,
            summaries=[summary('s1', ['a', 'terms-v2'])],
        )
        with self.at(START + timedelta(hours=1)):
            claimed = self.claim()
        self.assertEqual(
            [item['id'] for item in claimed['legal']], ['privacy-change', 'terms-clarified']
        )
        self.assertEqual(claimed['summary']['id'], 's1')
        self.assertFalse(claimed['summary']['more'])
        self.assertEqual(claimed['status']['unread'], 3)

    def test_a_document_without_required_consent_stays_announced(self):
        self.publish([consent('privacy-change', '2027-01-31', 'privacy')], 'r1', at=START)
        with self.at(START + timedelta(hours=1)):
            self.assertEqual([item['id'] for item in self.claim()['legal']], ['privacy-change'])


@mock.patch.dict(CURRENT_VERSIONS, {DocumentConsent.DOCUMENT_TERMS: '2027-05-01'})
class ConsentChangesApiTest(WhatsNewApiBase):
    URL = '/openfarmplanner/api/auth/consent/changes/'

    def accepted(self, version: str, user=None) -> None:
        DocumentConsent.objects.create(
            user=user or self.user, document=DocumentConsent.DOCUMENT_TERMS, version=version
        )

    def changes(self, language: str = 'de') -> dict[str, Any]:
        response = self.client.get(self.URL, {'language': language})
        self.assertEqual(response.status_code, 200)
        return response.data['changes']

    def publish_versions(self, *versions: str) -> None:
        self.publish(
            [consent(f'terms-{version}', version) for version in versions]
            + [legal('clarified', 'terms'), legal('privacy-change'), entry('a')],
            'r1',
            at=START,
        )

    def ids(self) -> list[str]:
        return [item['id'] for item in self.changes().get('terms', [])]

    def test_lists_every_version_since_the_accepted_one_newest_first(self):
        self.publish_versions('2026-10-01', '2027-01-31', '2027-05-01', '2027-09-01')
        self.accepted('2026-10-01')
        self.assertEqual(self.ids(), ['terms-2027-05-01', 'terms-2027-01-31'])
        self.assertEqual(
            self.changes('fr')['terms'][0],
            {
                'id': 'terms-2027-05-01',
                'version': '2027-05-01',
                'title': None,
                'summary': 'terms-2027-05-01 fr',
                'details': None,
            },
        )

    def test_an_account_without_a_recorded_acceptance_gets_every_marked_version(self):
        self.publish_versions('2027-01-31', '2027-05-01')
        self.assertEqual(self.ids(), ['terms-2027-05-01', 'terms-2027-01-31'])

    def test_is_empty_without_notes_once_accepted_or_in_another_environment(self):
        self.accepted('2026-07-15')
        self.assertEqual(self.changes(), {})
        self.publish_versions('2027-05-01')
        self.assertEqual(self.ids(), ['terms-2027-05-01'])
        ReleaseNoteEntry.objects.update(environment='elsewhere')
        self.assertEqual(self.changes(), {})
        ReleaseNoteEntry.objects.update(environment=settings.DEPLOYMENT_ENVIRONMENT)
        self.accepted('2027-05-01')
        self.assertEqual(self.changes(), {})

    def test_a_rolled_back_notice_is_left_out(self):
        self.publish_versions('2027-05-01')
        self.publish([entry('a')], 'rollback', COMMIT_B, at=START + timedelta(hours=1))
        self.assertEqual(self.changes(), {})

    def test_needs_a_signed_in_user_and_a_supported_language(self):
        self.assertEqual(self.client.get(self.URL, {'language': 'xx'}).status_code, 400)
        self.assertEqual(self.client.get(self.URL).status_code, 400)
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(self.URL, {'language': 'de'}).status_code, (401, 403))

    def test_queries_stay_constant(self):
        self.accepted('2026-07-15')
        self.publish_versions('2027-01-31')
        with self.assertNumQueries(4):  # savepoint, consent, notices, release
            self.assertEqual(len(self.ids()), 1)
        self.publish(
            [consent(f'more-{day}', f'2027-04-{day:02d}') for day in range(1, 6)],
            'r2',
            COMMIT_B,
            at=START + timedelta(hours=1),
        )
        with self.assertNumQueries(4):
            self.assertEqual(len(self.ids()), 5)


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
        e2e_whats_new.publish(
            's1',
            'r3',
            [{'key': 'a'}, {'key': 'mod', 'audience': 'moderators'}],
            [user.email],
            summaries=[{'key': 'sum', 'covers': ['a'], 'areas': 2}],
        )
        self.assertEqual(ReleaseNoteSummary.objects.get().summary_id, 'e2e-s1-sum')
        self.assertEqual(ReleaseNoteEntry.objects.get(entry_id='e2e-s1-mod').audience, 'moderators')
        e2e_whats_new.publish(
            's1', 'r5', [{'key': 'a'}, {'key': 'law', 'legal': 'terms'}], [user.email]
        )
        law = ReleaseNoteEntry.objects.get(entry_id='e2e-s1-law')
        self.assertEqual((law.legal_document, law.highlight), ('terms', True))
        with self.assertRaises(ValidationError):
            e2e_whats_new.publish('s1', 'r6', [{'key': 'a', 'legal': 'imprint'}], [user.email])
        invalid = ([{'key': 'x', 'covers': []}], [{'key': 'x', 'covers': ['a'], 'areas': 6}])
        for summaries in invalid:
            with self.assertRaises(ValidationError):
                e2e_whats_new.publish('s1', 'r4', [{'key': 'a'}], [user.email], summaries=summaries)
        user.refresh_from_db()
        self.assertLess(user.date_joined, timezone.now() - timedelta(days=29))
        e2e_whats_new.reset('s1')
        self.assertFalse(ReleaseNoteEntry.objects.exists())
        self.assertFalse(ReleaseNoteSummary.objects.exists())
        self.assertFalse(ReleaseNotePublication.objects.exists())
        self.assertIsNone(ReleaseNoteFeed.objects.get().active)
