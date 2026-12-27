"""User-facing release notes: fragment validation, exact-revision assembly and PR policy."""

from __future__ import annotations

import http.client
import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import release_notes as notes

FIXTURES = Path(__file__).parent / 'fixtures' / 'release_notes'
FIXED_DATE = '2026-12-01T12:00:00+00:00'
GIT_ENV = {
    'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1',
    'GIT_AUTHOR_NAME': 'Synthetic', 'GIT_AUTHOR_EMAIL': 'synthetic@example.invalid',
    'GIT_COMMITTER_NAME': 'Synthetic', 'GIT_COMMITTER_EMAIL': 'synthetic@example.invalid',
    'GIT_AUTHOR_DATE': FIXED_DATE, 'GIT_COMMITTER_DATE': FIXED_DATE,
}
REPLACES_DATE_FIX = 'replaces = ["seed-export-date-fix"]\nhighlight = '


def fixture(name: str) -> str:
    return (FIXTURES / f'{name}.toml').read_text(encoding='utf-8')


def fragment_files(*names: str) -> dict[str, bytes]:
    return {f'release-notes/{name}.toml': fixture(name).encode() for name in names}


SUMMARY = 'summary-release-1-2-0'
SUMMARY_PATH = 'release-summaries/release-1-2-0.toml'


def summary_files(content: str | None = None, path: str = SUMMARY_PATH) -> dict[str, bytes]:
    return {path: (fixture(SUMMARY) if content is None else content).encode()}


class SyntheticRepo:
    """A throwaway repository with fixed identities and dates, so commit SHAs are reproducible."""

    def __init__(self, directory: str) -> None:
        self.path = Path(directory)
        self.git('init', '-q', '-b', 'main')
        self.write('backend/config/version.py', 'VERSION = "1.0.0"\n')
        self.write('app.txt', 'base\n')
        self.commit('chore: initial import')

    def git(self, *args: str) -> str:
        return subprocess.run(['git', *args], cwd=self.path, check=True, capture_output=True,
                              text=True, env={**os.environ, **GIT_ENV}).stdout.strip()

    def write(self, path: str, content: str) -> None:
        target = self.path / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding='utf-8')

    def add_fragment(self, name: str, content: str | None = None) -> None:
        self.write(f'release-notes/{name}.toml', fixture(name) if content is None else content)

    def add_summary(self, content: str | None = None, path: str = SUMMARY_PATH) -> None:
        self.write(path, fixture(SUMMARY) if content is None else content)

    def commit(self, message: str) -> str:
        self.git('add', '-A')
        self.git('commit', '-q', '-m', message)
        return self.git('rev-parse', 'HEAD')

    def set_version(self, version: str) -> None:
        self.write('backend/config/version.py', f'VERSION = "{version}"\n')

    def manifest(self, revision: str = 'HEAD') -> dict:
        return json.loads(notes.build(self.path, revision))

    @staticmethod
    def ids(manifest: dict) -> list[str]:
        return [entry['id'] for entry in manifest['entries']]


class FragmentValidationTests(unittest.TestCase):
    def assert_problem(self, content: str, expected: str) -> None:
        with self.assertRaises(notes.ReleaseNotesError) as raised:
            notes.collect_entries({'release-notes/broken.toml': content.encode()})
        self.assertTrue(any(expected in problem for problem in raised.exception.problems),
                        raised.exception.problems)

    def test_fixture_fragments_are_valid(self) -> None:
        entries, replaced = notes.collect_entries(fragment_files(
            'bed-rotation-hint', 'seed-export-columns', 'seed-export-date-fix'))
        self.assertEqual([entry.id for entry in entries],
                         ['bed-rotation-hint', 'seed-export-columns', 'seed-export-date-fix'])
        self.assertEqual(replaced, {})

    def test_swedish_text_is_optional_for_older_entries_and_validated_when_present(self) -> None:
        base = fixture('seed-export-date-fix')
        content = base + '\n[text.sv]\nsummary = "Datum visas korrekt."\n'
        item, problems = notes.parse_fragment('seed-export-date-fix.toml', content.encode())
        self.assertEqual(problems, [])
        self.assertEqual(item.as_manifest()['text']['sv']['summary'], 'Datum visas korrekt.')
        self.assert_problem(content.replace('Datum visas korrekt.', ''), 'text.sv.summary')

    def test_every_language_and_required_field_is_reported(self) -> None:
        content = fixture('seed-export-date-fix').split('[text.nl]')[0].replace('category = "fixed"\n', '')
        self.assert_problem(content, 'text.nl is missing')
        self.assert_problem(content, '"category" is required')
        self.assert_problem(fixture('seed-export-date-fix') + '\n[text.ru]\nsummary = "x"\n',
                            'text.ru is not a supported language')

    def test_categories_ids_highlight_and_unknown_fields_are_checked(self) -> None:
        base = fixture('seed-export-date-fix')
        self.assert_problem(base.replace('"fixed"', '"changed"'), 'category must be one of new, improved, fixed')
        self.assert_problem(base.replace('"seed-export-date-fix"', '"Seed Export"'), 'id must be lowercase')
        self.assert_problem(base.replace('highlight = false', 'highlight = "no"'), 'highlight must be true or false')
        self.assert_problem(base.replace('highlight = false', 'highlight = false\npublished = true'),
                            '"published" is not a known field')
        self.assert_problem('id = [', 'not valid UTF-8 TOML')

    def test_unsafe_markup_and_text_shape_are_rejected(self) -> None:
        base = fixture('seed-export-date-fix')
        original = 'The seed demand export shows dates correctly again.'
        for unsafe, expected in [
            ('<script>alert(1)</script>', 'HTML markup'),
            ('Click <a href="x">here</a>', 'HTML markup'),
            ('See [docs](https://example.com)', 'Markdown link markup'),
            ('Run `rm -rf`', 'code markup'),
            ('Hello {{name}}', 'template placeholders'),
            ('Tom &amp; Jerry', 'HTML entities'),
            ('Visit https://example.com', 'URLs'),
            ('Open javascript:alert(1)', 'script URLs'),
            ('Hidden‮override', 'U+202E'),
            ('Two\nlines', 'single line'),
            ('x' * 161, 'the limit is 160'),
            (' padded', 'whitespace'),
            ('Café', 'NFC'),
        ]:
            with self.subTest(unsafe=unsafe):
                self.assert_problem(base.replace(json.dumps(original), json.dumps(unsafe)), expected)

    def test_details_are_all_or_nothing_and_limited(self) -> None:
        base = fixture('bed-rotation-hint')
        without_french = base.replace(
            'details = """\nLorsque vous planifiez une culture, vous voyez immédiatement si la rotation des '
            'cultures est respectée sur cette planche.\n\nLa pause de rotation de la famille de plantes est prise '
            'en compte automatiquement."""\n', '')
        self.assertNotEqual(base, without_french)
        self.assert_problem(without_french, 'details must be given in every language or in none')
        self.assert_problem(base.replace('The plant family', '\n\nThe plant family'), 'single blank line')

    def test_title_is_optional_all_or_nothing_and_plain_text(self) -> None:
        base = fixture('seed-export-date-fix')
        with_titles = base
        for lang in notes.LANGUAGES:
            marker = f'[text.{lang}]\n'
            with_titles = with_titles.replace(marker, f'{marker}title = "Title {lang}"\n', 1)
        entries, _ = notes.collect_entries({'release-notes/titled.toml': with_titles.encode()})
        self.assertEqual(entries[0].as_manifest()['text']['de']['title'], 'Title de')
        # Omitting title in one language is rejected.
        missing_nl = with_titles.replace('title = "Title nl"\n', '')
        self.assert_problem(missing_nl, 'title must be given in every language or in none')
        # Markup, newlines, whitespace and >80 chars are rejected in title.
        for bad, expected in [
            ('<b>Title</b>', 'HTML markup'),
            ('Line 1\nLine 2', 'single line'),
            ('x' * 81, 'the limit is 80'),
            (' padded', 'whitespace'),
            ('Café', 'NFC'),
        ]:
            with self.subTest(bad=bad):
                self.assert_problem(with_titles.replace('"Title en"', json.dumps(bad)), expected)
        # Untitled fragments omit the title key in the manifest so digests stay backward-compatible.
        untitled, _ = notes.collect_entries({'release-notes/untitled.toml': base.encode()})
        self.assertNotIn('title', untitled[0].as_manifest()['text']['de'])

    def test_links_must_stay_inside_the_application(self) -> None:
        base = fixture('bed-rotation-hint')
        for link in ['https://evil.example/app', '//evil.example/app', 'javascript:alert(1)', '/app/../admin',
                     '/admin', 'app/crops', '/app/crops?x=<y>', '/app/cr ops', '/app/./x', '/app/.hidden']:
            with self.subTest(link=link):
                self.assert_problem(base.replace('"/app/fields-beds"', json.dumps(link)),
                                    'must be an application path')
        for link in ['/app/fields-beds', '/app/crops?view=seed-demand', '/app/dashboard#help']:
            with self.subTest(link=link):
                notes.collect_entries({'release-notes/x.toml': base.replace('/app/fields-beds', link).encode()})

    def test_duplicate_ids_and_replacement_conflicts_are_reported(self) -> None:
        duplicate = fragment_files('seed-export-date-fix')
        duplicate['release-notes/another-name.toml'] = duplicate['release-notes/seed-export-date-fix.toml']
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'duplicate entry ID "seed-export-date-fix"'):
            notes.collect_entries(duplicate)
        twice = fragment_files('bed-rotation-hint', 'seed-export-columns')
        for path in twice:
            twice[path] = twice[path].replace(b'highlight = ', REPLACES_DATE_FIX.encode())
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'replaced by both'):
            notes.collect_entries(twice)
        chain = fragment_files('seed-export-columns', 'seed-export-date-fix')
        for path, older in [('release-notes/seed-export-columns.toml', REPLACES_DATE_FIX),
                            ('release-notes/seed-export-date-fix.toml', 'replaces = ["older-note"]\nhighlight = ')]:
            chain[path] = chain[path].replace(b'highlight = ', older.encode())
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'itself replaces other entries'):
            notes.collect_entries(chain)
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'distinct IDs other than the entry itself'):
            notes.collect_entries({'release-notes/x.toml': fixture('seed-export-date-fix').replace(
                'highlight = ', 'replaces = ["seed-export-date-fix"]\nhighlight = ').encode()})

    def test_only_lowercase_toml_files_belong_in_the_directory(self) -> None:
        files = fragment_files('seed-export-date-fix')
        files['release-notes/README.md'] = b'notes'
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'README.md: only lowercase'):
            notes.collect_entries(files)


    def test_audience_is_optional_and_limited_to_moderators(self) -> None:
        base = fixture('seed-export-date-fix')
        moderators = base.replace('highlight = false', 'highlight = false\naudience = "moderators"')
        entries, _ = notes.collect_entries({'release-notes/moderators.toml': moderators.encode()})
        self.assertEqual(entries[0].as_manifest()['audience'], 'moderators')
        untargeted, _ = notes.collect_entries({'release-notes/everyone.toml': base.encode()})
        self.assertNotIn('audience', untargeted[0].as_manifest())
        for audience in ('"admins"', '"Moderators"', '""', 'true'):
            with self.subTest(audience=audience):
                self.assert_problem(base.replace('highlight = false', f'highlight = false\naudience = {audience}'),
                                    'broken.toml: audience must be moderators')


class LegalNoticeValidationTests(unittest.TestCase):
    def collect(self, **files: str) -> tuple[list[notes.Entry], dict[str, str]]:
        return notes.collect_entries({f'release-notes/{name}.toml': text.encode() for name, text in files.items()})

    def assert_problem(self, expected: str, **files: str) -> None:
        with self.assertRaises(notes.ReleaseNotesError) as raised:
            self.collect(**files)
        self.assertTrue(any(expected in problem for problem in raised.exception.problems), raised.exception.problems)

    def test_a_legal_notice_is_always_a_highlight_and_visible_to_everyone(self) -> None:
        (privacy,), _ = self.collect(**{'privacy-change': entry_toml('privacy-change', legal='privacy')})
        manifest = privacy.as_manifest()
        self.assertTrue(manifest['highlight'])
        self.assertTrue(manifest['legal'])
        self.assertEqual(manifest['legal_document'], 'privacy')
        self.assertNotIn('audience', manifest)
        ordinary, _ = self.collect(**{'plain': entry_toml('plain')})
        self.assertNotIn('legal', ordinary[0].as_manifest())
        self.assertNotIn('legal_document', ordinary[0].as_manifest())

    def test_the_legal_fields_are_checked(self) -> None:
        base = entry_toml('x')
        self.assert_problem('legal_document needs legal = true',
                            x=base.replace('highlight = false', 'highlight = false\nlegal_document = "terms"'))
        self.assert_problem('a legal notice needs legal_document = "privacy" or "terms"',
                            x=base.replace('highlight = false', 'highlight = false\nlegal = true'))
        for document in ('"imprint"', '"Privacy"', 'true'):
            with self.subTest(document=document):
                self.assert_problem('a legal notice needs legal_document', x=base.replace(
                    'highlight = false', f'highlight = false\nlegal = true\nlegal_document = {document}'))
        for legal in ('false', '"yes"', '1'):
            with self.subTest(legal=legal):
                self.assert_problem('legal must be true', x=base.replace(
                    'highlight = false', f'highlight = false\nlegal = {legal}'))

    def test_a_legal_notice_cannot_be_moderator_only(self) -> None:
        self.assert_problem('a legal notice must be visible to everyone; remove audience',
                            x=entry_toml('x', legal='privacy', audience='moderators'))

    def test_only_another_legal_notice_may_replace_a_legal_notice(self) -> None:
        old = entry_toml('old-privacy', legal='privacy')
        self.assert_problem('can only be replaced by another entry with legal = true', **{
            'old-privacy': old, 'newer': entry_toml('newer', replaces=('old-privacy',))})
        _, replaced = self.collect(**{
            'old-privacy': old, 'newer': entry_toml('newer', legal='privacy', replaces=('old-privacy',))})
        self.assertEqual(replaced, {'old-privacy': 'newer'})
        _, replaced = self.collect(**{
            'ordinary': entry_toml('ordinary'), 'newer': entry_toml('newer', legal='terms', replaces=('ordinary',))})
        self.assertEqual(replaced, {'ordinary': 'newer'})

    def test_the_manifest_carries_the_legal_fields_and_the_hash_covers_them(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            repo = SyntheticRepo(directory)
            repo.write('release-notes/plain.toml', entry_toml('plain'))
            repo.commit('feat: plain entry')
            plain = repo.manifest()
            repo.write('release-notes/privacy-change.toml', entry_toml('privacy-change', legal='privacy'))
            repo.commit('feat: privacy notice')
            manifest = repo.manifest()
        self.assertNotIn('legal', plain['entries'][0])
        legal = next(item for item in manifest['entries'] if item['id'] == 'privacy-change')
        self.assertEqual((legal['legal'], legal['legal_document'], legal['highlight']), (True, 'privacy', True))
        self.assertNotEqual(plain['content_sha256'], manifest['content_sha256'])


class SummaryValidationTests(unittest.TestCase):
    ENTRIES = fragment_files('bed-rotation-hint', 'seed-export-columns', 'seed-export-date-fix')

    def collect(self, content: str | None = None, files: dict[str, bytes] | None = None) -> notes.ReleaseNotes:
        return notes.collect_release_notes(self.ENTRIES if files is None else files, summary_files(content))

    def assert_problem(self, content: str | None, expected: str, files: dict[str, bytes] | None = None) -> None:
        with self.assertRaises(notes.ReleaseNotesError) as raised:
            self.collect(content, files)
        self.assertTrue(any(expected in problem for problem in raised.exception.problems),
                        raised.exception.problems)
        self.assertTrue(all(SUMMARY_PATH in problem or 'summary ID' in problem
                            for problem in raised.exception.problems), raised.exception.problems)

    def test_fixture_summary_is_valid_and_keeps_the_area_order(self) -> None:
        summary = self.collect().summaries[0].as_manifest()
        self.assertEqual(summary['id'], 'release-1-2-0')
        self.assertEqual(summary['covers'], ['bed-rotation-hint', 'seed-export-date-fix'])
        self.assertEqual(summary['replaces'], [])
        self.assertEqual([area['de']['label'] for area in summary['areas']], ['Beetplanung', 'Export'])
        self.assertEqual(set(summary['areas'][0]), set(notes.LANGUAGES))

    def test_every_language_and_field_is_required(self) -> None:
        base = fixture(SUMMARY)
        self.assert_problem(base.replace('nl = { label = "Export"', 'xx = { label = "Export"'),
                            'areas[2].nl is missing')
        self.assert_problem(base.replace('nl = { label = "Export"', 'xx = { label = "Export"'),
                            'areas[2].xx is not a supported language')
        self.assert_problem(base.replace('{ label = "Bed planning", ', '{ '), 'areas[1].en.label is required')
        self.assert_problem(base.replace('label = "Bedplanning", ', 'label = "Bedplanning", note = "x", '),
                            'areas[1].nl.note is not a known field')
        self.assert_problem(base.replace('covers = [', 'published = true\ncovers = ['), '"published" is not a known field')
        self.assert_problem(base.replace('id = "release-1-2-0"\n', ''), '"id" is required')
        self.assert_problem(base.replace('covers = ["bed-rotation-hint", "seed-export-date-fix"]', 'covers = []'),
                            'covers must name at least one ID')

    def test_one_to_five_areas(self) -> None:
        base = fixture(SUMMARY)
        area = '\n[[areas]]' + base.split('[[areas]]')[1]
        self.collect(base + area * 3)
        self.assert_problem(base + area * 4, 'areas must list between 1 and 5 areas')
        self.assert_problem(base.split('[[areas]]')[0], 'areas must list between 1 and 5 areas')

    def test_unsafe_or_overlong_text_is_rejected(self) -> None:
        base = fixture(SUMMARY)
        for old, new, expected in [
            ('"Bed planning warns you', '"<b>Bed</b> planning warns you', 'areas[1].en.text contains HTML markup'),
            ('"Bed planning"', '"[Bed](https://example.org)"', 'areas[1].en.label contains Markdown link markup'),
            ('"Export", text = "The', '"Ex\u202eport", text = "The', 'areas[2].en.label contains the control'),
            ('"Bed planning"', '"' + 'x' * 41 + '"', 'areas[1].en.label is 41 characters; the limit is 40'),
            ('"Bed planning warns you when a plant family returns too early."', '"' + 'x' * 161 + '"',
             'the limit is 160'),
            ('"Bed planning"', '"Bed\\nplanning"', 'must be a single line'),
        ]:
            with self.subTest(expected=expected):
                self.assertIn(old, base)
                self.assert_problem(base.replace(old, new), expected)

    def test_covered_ids_must_be_shipped_entries(self) -> None:
        base = fixture(SUMMARY)
        self.assert_problem(base.replace('"seed-export-date-fix"]', '"no-such-entry"]'),
                            'covers unknown entry ID "no-such-entry"')
        replacing = dict(self.ENTRIES)
        replacing['release-notes/seed-export-columns.toml'] = fixture('seed-export-columns').replace(
            'highlight = ', REPLACES_DATE_FIX).encode()
        self.assert_problem(base, 'covers "seed-export-date-fix", which "seed-export-columns" replaces', replacing)

    def test_reused_or_duplicate_ids_are_rejected(self) -> None:
        base = fixture(SUMMARY)
        self.assert_problem(base.replace('"release-1-2-0"', '"bed-rotation-hint"'),
                            'id "bed-rotation-hint" is already used by a release-note entry')
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'duplicate summary ID "release-1-2-0"'):
            notes.collect_release_notes(self.ENTRIES, {**summary_files(),
                                                       'release-summaries/copy.toml': base.encode()})
        self.assert_problem(base.replace('covers = [', 'replaces = ["release-1-2-0"]\ncovers = ['),
                            'replaces must list distinct IDs other than the summary itself')
        chain = {
            'release-summaries/a.toml': base.replace('"release-1-2-0"', '"summary-a"').replace(
                'covers = [', 'replaces = ["summary-b"]\ncovers = [').encode(),
            'release-summaries/b.toml': base.replace('"release-1-2-0"', '"summary-b"').replace(
                'covers = [', 'replaces = ["summary-c"]\ncovers = [').encode(),
        }
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'which itself replaces other summaries'):
            notes.collect_release_notes(self.ENTRIES, chain)

    def test_only_lowercase_toml_files_belong_in_the_summary_directory(self) -> None:
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'Notes.md: only lowercase "<summary-id>.toml" files'):
            notes.collect_release_notes(self.ENTRIES, summary_files(path='release-summaries/Notes.md'))


class AssemblyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.repo = SyntheticRepo(self.directory.name)

    def test_synthetic_example_matches_the_golden_manifest_byte_for_byte(self) -> None:
        self.repo.add_fragment('bed-rotation-hint')
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.commit('feat: warn about early crop rotation')
        first = notes.build(self.repo.path, 'HEAD')
        self.repo.write('scratch.txt', 'uncommitted working-tree change\n')
        (self.repo.path / 'release-notes/bed-rotation-hint.toml').write_text('broken', encoding='utf-8')
        self.assertEqual(notes.build(self.repo.path, 'HEAD'), first)
        self.assertEqual(first, (FIXTURES / 'expected-manifest.json').read_bytes())

    def test_a_legal_notice_matches_the_golden_manifest_and_leaves_the_others_unchanged(self) -> None:
        self.repo.add_fragment('bed-rotation-hint')
        self.repo.add_fragment('privacy-policy-update')
        self.repo.commit('feat: privacy notice')
        built = notes.build(self.repo.path, 'HEAD')
        self.assertEqual(built, (FIXTURES / 'expected-manifest-with-legal.json').read_bytes())
        entries = {entry['id']: entry for entry in json.loads(built)['entries']}
        self.assertEqual((entries['privacy-policy-update']['legal'], entries['privacy-policy-update']['legal_document']),
                         (True, 'privacy'))
        self.assertNotIn('legal', entries['bed-rotation-hint'])

    def test_summaries_are_optional_ordered_and_covered_by_the_content_hash(self) -> None:
        self.repo.add_fragment('bed-rotation-hint')
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.commit('feat: warn about early crop rotation')
        without = self.repo.manifest()
        self.assertNotIn('summaries', without)
        self.repo.add_summary()
        self.repo.commit('docs: summarize release 1.2.0')
        first = notes.build(self.repo.path, 'HEAD')
        self.assertEqual(first, (FIXTURES / 'expected-manifest-with-summary.json').read_bytes())
        manifest = json.loads(first)
        self.assertEqual(without['entries'], manifest['entries'])
        self.assertNotEqual(without['content_sha256'], manifest['content_sha256'])
        self.assertEqual([summary['id'] for summary in manifest['summaries']], ['release-1-2-0'])
        corrected = fixture(SUMMARY).replace('"Export", text = "The', '"Exports", text = "The')
        self.repo.add_summary(corrected)
        self.repo.commit('docs: correct the summary label')
        self.assertNotEqual(self.repo.manifest()['content_sha256'], manifest['content_sha256'])

    def test_a_replacing_summary_supersedes_the_unpublished_one(self) -> None:
        self.repo.add_fragment('bed-rotation-hint')
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.add_summary()
        self.repo.commit('feat: release 1.2.0 with its summary')
        replacement = fixture(SUMMARY).replace('"release-1-2-0"', '"release-1-2-0-corrected"').replace(
            'covers = [', 'replaces = ["release-1-2-0"]\ncovers = [')
        self.repo.add_summary(replacement, 'release-summaries/release-1-2-0-corrected.toml')
        self.repo.commit('docs: correct the release summary')
        manifest = self.repo.manifest()
        self.assertEqual([summary['id'] for summary in manifest['summaries']], ['release-1-2-0-corrected'])
        self.assertEqual(manifest['summaries'][0]['replaces'], ['release-1-2-0'])

    def test_manifest_identifies_the_exact_commit_without_publication_state(self) -> None:
        self.repo.add_fragment('seed-export-date-fix')
        commit = self.repo.commit('fix: dates in seed export')
        manifest = self.repo.manifest()
        self.assertEqual(set(manifest), {'format', 'schema_version', 'source', 'languages',
                                         'content_sha256', 'entries', 'replaced'})
        self.assertEqual(manifest['source']['commit'], commit)
        self.assertEqual(manifest['source']['tree'], self.repo.git('rev-parse', 'HEAD^{tree}'))
        self.assertEqual(manifest['source']['app_version'], '1.0.0')
        self.assertEqual(manifest['languages'], list(notes.LANGUAGES))
        self.assertNotIn('published', json.dumps(manifest))

    def test_empty_fragment_directory_bootstraps_an_empty_manifest(self) -> None:
        manifest = self.repo.manifest()
        self.assertEqual((manifest['entries'], manifest['replaced']), ([], {}))

    def test_independent_pull_requests_merge_without_touching_a_shared_file(self) -> None:
        self.repo.git('switch', '-q', '-c', 'pr-a')
        self.repo.add_fragment('bed-rotation-hint')
        self.repo.commit('feat: rotation hint')
        self.repo.git('switch', '-q', '-c', 'pr-b', 'main')
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.commit('fix: export dates')
        self.repo.git('switch', '-q', 'main')
        self.repo.git('merge', '-q', '--no-edit', 'pr-a')
        self.repo.git('merge', '-q', '--no-edit', 'pr-b')
        self.assertEqual(self.repo.ids(self.repo.manifest()), ['bed-rotation-hint', 'seed-export-date-fix'])

    def test_build_uses_the_selected_revision_and_keeps_entries_of_intervening_releases(self) -> None:
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.set_version('1.1.0')
        self.repo.commit('fix: export dates')
        self.repo.git('tag', 'v1.1.0')
        self.repo.add_fragment('bed-rotation-hint')
        self.repo.set_version('1.2.0')
        self.repo.commit('feat: rotation hint')
        self.repo.git('tag', 'v1.2.0')
        self.repo.add_fragment('seed-export-columns')
        self.repo.commit('feat: export columns (unreleased on main)')
        old = self.repo.manifest('v1.1.0')
        self.assertEqual(self.repo.ids(old), ['seed-export-date-fix'])
        self.assertEqual(old['source']['commit'], self.repo.git('rev-parse', 'v1.1.0^{commit}'))
        across = self.repo.manifest('v1.2.0')
        self.assertEqual(self.repo.ids(across), ['bed-rotation-hint', 'seed-export-date-fix'])
        self.assertEqual(across['source']['app_version'], '1.2.0')

    def test_revert_removes_the_entry(self) -> None:
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.commit('fix: export dates')
        self.repo.add_fragment('bed-rotation-hint')
        feature = self.repo.commit('feat: rotation hint')
        self.repo.git('revert', '--no-edit', feature)
        self.assertEqual(self.repo.ids(self.repo.manifest()), ['seed-export-date-fix'])

    def test_translation_correction_keeps_the_entry_id(self) -> None:
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.commit('fix: export dates')
        before = self.repo.manifest()
        corrected = fixture('seed-export-date-fix').replace('de nouveau correctement', 'à nouveau correctement')
        self.repo.add_fragment('seed-export-date-fix', corrected)
        self.repo.commit('docs: correct French release note')
        after = self.repo.manifest()
        self.assertEqual(self.repo.ids(before), self.repo.ids(after))
        self.assertNotEqual(before['content_sha256'], after['content_sha256'])
        self.assertIn('à nouveau', after['entries'][0]['text']['fr']['summary'])

    def test_full_backport_adds_an_entry_to_a_hotfix_with_an_unchanged_version(self) -> None:
        self.repo.set_version('1.1.0')
        self.repo.commit('chore(release): v1.1.0')
        self.repo.git('tag', 'v1.1.0')
        self.repo.add_fragment('bed-rotation-hint')
        self.repo.commit('feat: rotation hint')
        self.repo.write('app.txt', 'dates fixed\n')
        self.repo.add_fragment('seed-export-date-fix')
        fix = self.repo.commit('fix: export dates')
        self.repo.git('switch', '-q', '-c', 'hotfix', 'v1.1.0')
        self.repo.git('cherry-pick', fix)
        hotfix = self.repo.manifest()
        stable = self.repo.manifest('v1.1.0')
        self.assertEqual(hotfix['source']['app_version'], stable['source']['app_version'])
        self.assertEqual(self.repo.ids(stable), [])
        self.assertEqual(self.repo.ids(hotfix), ['seed-export-date-fix'])
        main = self.repo.manifest('main')
        self.assertEqual(self.repo.ids(main), ['bed-rotation-hint', 'seed-export-date-fix'])
        self.assertEqual(hotfix['entries'][0], main['entries'][1])

    def test_partial_backport_ships_its_own_entry_that_main_replaces(self) -> None:
        self.repo.git('tag', 'v1.0.0')
        self.repo.write('app.txt', 'dates fixed\ncolumns added\n')
        self.repo.add_fragment('seed-export-columns')
        feature = self.repo.commit('feat: export columns and date fix')
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.add_fragment('seed-export-columns',
                               fixture('seed-export-columns').replace('highlight = ', REPLACES_DATE_FIX))
        backport_note = self.repo.commit('docs: release note for the date-fix backport')
        self.repo.git('switch', '-q', '-c', 'hotfix', 'v1.0.0')
        self.repo.write('app.txt', 'dates fixed\n')
        self.repo.commit(f'fix: export dates (partial backport of {feature[:12]})')
        self.repo.git('checkout', backport_note, '--', 'release-notes/seed-export-date-fix.toml')
        self.repo.commit(f'docs: backport note from {backport_note[:12]}')
        hotfix = self.repo.manifest()
        self.assertEqual(self.repo.ids(hotfix), ['seed-export-date-fix'])
        self.assertEqual(hotfix['replaced'], {})
        main = self.repo.manifest('main')
        self.assertEqual(self.repo.ids(main), ['seed-export-columns'])
        self.assertEqual(main['replaced'], {'seed-export-date-fix': 'seed-export-columns'})
        self.assertEqual(main['entries'][0]['replaces'], ['seed-export-date-fix'])

    def test_invalid_or_non_file_entries_fail_the_build(self) -> None:
        self.repo.add_fragment('seed-export-date-fix', fixture('seed-export-date-fix').replace('"fixed"', '"x"'))
        self.repo.commit('fix: broken note')
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'category must be one of'):
            notes.build(self.repo.path, 'HEAD')
        self.repo.git('rm', '-q', '-r', 'release-notes')
        self.repo.write('release-notes/nested/x.toml', fixture('seed-export-date-fix'))
        self.repo.commit('chore: nested fragment')
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'only regular fragment files'):
            notes.build(self.repo.path, 'HEAD')

    def test_command_line_builds_checks_and_reports_errors(self) -> None:
        self.repo.add_fragment('seed-export-date-fix')
        self.repo.commit('fix: export dates')
        output = self.repo.path / 'out' / 'manifest.json'
        repo = str(self.repo.path)
        with patch('sys.stdout'):
            self.assertEqual(notes.main(['--repo', repo, 'build', '--output', str(output)]), 0)
            self.assertEqual(notes.main(['--repo', repo, 'check']), 0)
            self.assertEqual(notes.main(['--repo', repo, 'check', '--revision', 'HEAD']), 0)
        self.assertEqual(output.read_bytes(), notes.build(self.repo.path, 'HEAD'))
        self.repo.write('release-notes/bad.toml', 'id = "bad"\n')
        with patch('sys.stdout'), patch('sys.stderr') as stderr:
            self.assertEqual(notes.main(['--repo', repo, 'check']), 1)
        self.assertIn('"category" is required', ''.join(call.args[0] for call in stderr.write.call_args_list))


class ConsentNoticeValidationTests(unittest.TestCase):
    def collect(self, **files: str) -> tuple[list[notes.Entry], dict[str, str]]:
        return notes.collect_entries({f'release-notes/{name}.toml': text.encode() for name, text in files.items()})

    def assert_problem(self, expected: str, **files: str) -> None:
        with self.assertRaises(notes.ReleaseNotesError) as raised:
            self.collect(**files)
        self.assertTrue(any(expected in problem for problem in raised.exception.problems), raised.exception.problems)

    def test_only_a_consent_notice_carries_the_version_in_the_manifest(self) -> None:
        (plain, consent), _ = self.collect(**{
            'a': entry_toml('a', legal='terms'), 'b': entry_toml('b', legal='terms', consent='2027-01-31')})
        self.assertNotIn('consent_version', plain.as_manifest())
        self.assertEqual(consent.as_manifest()['consent_version'], '2027-01-31')

    def test_the_consent_version_is_a_date_on_a_legal_notice(self) -> None:
        self.assert_problem('consent_version needs legal = true', x=entry_toml('x', consent='2027-01-31'))
        notice = entry_toml('x', legal='terms', consent='2027-01-31')
        for value in ('2027-01-31', '"31.01.2027"', '"2027-02-30"', '"20270131"', 'true'):
            with self.subTest(value=value):
                self.assert_problem('consent_version must be a quoted date',
                                    x=notice.replace('"2027-01-31"', value))

    def test_a_replacement_keeps_the_explained_version(self) -> None:
        old = entry_toml('old', legal='terms', consent='2027-01-31')
        for replacement in (entry_toml('new', legal='terms', replaces=('old',)),
                            entry_toml('new', legal='terms', consent='2027-05-01', replaces=('old',))):
            self.assert_problem('needs the same legal_document and consent_version = "2027-01-31"',
                                old=old, new=replacement)
        _, replaced = self.collect(old=old, new=entry_toml('new', legal='terms', consent='2027-01-31',
                                                           replaces=('old',)))
        self.assertEqual(replaced, {'old': 'new'})


class PullRequestPolicyTests(unittest.TestCase):
    def check(self, title: str, body: str = '', *, added: tuple[str, ...] = (), modified: tuple[str, ...] = (),
              deleted: tuple[str, ...] = (), replaced: tuple[str, ...] = (),
              added_ids: tuple[str, ...] = ()) -> list[str]:
        problems, _ = notes.check_pull_request(
            title, body, notes.FragmentChanges(added, modified, deleted), replaced, added_ids)
        return problems

    def test_release_triggering_titles_need_a_fragment_or_a_reason(self) -> None:
        for title, body in [('feat(crops): add rotation hint', ''), ('fix: export dates', ''),
                            ('perf: faster gantt', ''), ('refactor!: drop old API', ''),
                            ('refactor: drop old API', 'BREAKING CHANGE: removed')]:
            with self.subTest(title=title):
                problems = self.check(title, body)
                self.assertEqual(len(problems), 1)
                self.assertIn('adds no user-facing release note', problems[0])
        self.assertEqual(self.check('feat: rotation hint', added=('release-notes/a.toml',)), [])
        self.assertEqual(self.check('fix: rotation hint wording', modified=('release-notes/a.toml',)), [])
        self.assertEqual(self.check('fix: admin-only report',
                                    'Release note: none - only visible to platform admins'), [])
        self.assertEqual(self.check('fix: x', 'release note: NONE — fixes an unreleased change'), [])

    def test_internal_release_and_revert_pull_requests_pass_unchanged(self) -> None:
        release_body = ('Prepare **v1.320.0** from main.\n\n<!-- ofp-release-plan:v1 {"files": {}, '
                        '"source": "' + 'a' * 40 + '", "version": "1.320.0"} -->\n')
        self.assertEqual(self.check('chore(release): v1.320.0', release_body), [])
        for title in ['ci: cache npm', 'docs: explain release notes', 'refactor(api): split views',
                      'test: cover export', 'build(deps): bump vite', 'chore: tidy']:
            self.assertEqual(self.check(title), [])
        self.assertEqual(self.check('Revert "feat: rotation hint"', deleted=('release-notes/a.toml',)), [])
        problems, notices = notes.check_pull_request('Update stuff', '', notes.FragmentChanges((), (), ()), (), ())
        self.assertEqual(problems, [])
        self.assertIn('not a Conventional Commit', notices[0])

    def test_contradictory_or_weak_declarations_are_rejected(self) -> None:
        self.assertIn('needs a short reason', self.check('fix: x', 'Release note: none - n/a')[0])
        self.assertIn('keep one', self.check('feat: x', 'Release note: none - internal admin page only',
                                             added=('release-notes/a.toml',))[0])
        self.assertIn('never reused', self.check('feat: x', added=('release-notes/a.toml',),
                                                 replaced=('old-id',), added_ids=('old-id',))[0])

    def test_pr_check_rejects_a_summary_that_reuses_a_replaced_summary_id(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            repo = SyntheticRepo(directory)
            repo.add_fragment('bed-rotation-hint')
            repo.add_fragment('seed-export-date-fix')
            repo.add_summary(fixture(SUMMARY).replace('"release-1-2-0"', '"release-1-2-0-corrected"').replace(
                'covers = [', 'replaces = ["release-1-2-0"]\ncovers = ['), 'release-summaries/corrected.toml')
            base = repo.commit('feat: rotation hint')
            repo.add_summary()
            repo.commit('docs: add a summary under the replaced ID')
            args = ['--repo', directory, 'pr-check', '--base', base, '--head', 'HEAD', '--title', 'docs: x',
                    '--body', '']
            with patch('sys.stdout'), patch('sys.stderr') as stderr:
                self.assertEqual(notes.main(args), 1)
            self.assertIn('release-1-2-0 was already replaced',
                          ''.join(call.args[0] for call in stderr.write.call_args_list))

    def test_pr_check_reads_the_git_diff_and_the_environment(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            repo = SyntheticRepo(directory)
            base = repo.git('rev-parse', 'HEAD')
            repo.add_fragment('seed-export-date-fix')
            repo.commit('fix: export dates')
            args = ['--repo', directory, 'pr-check', '--base', base, '--head', 'HEAD']
            with patch('sys.stdout'), patch('sys.stderr'):
                with patch.dict(os.environ, {'PR_TITLE': 'fix: export dates', 'PR_BODY': ''}):
                    self.assertEqual(notes.main(args), 0)
                self.assertEqual(notes.main([*args[:-2], '--head', base, '--title', 'feat: x', '--body', '']), 1)
            changes = notes.fragment_changes(repo.path, base, 'HEAD')
            self.assertEqual(changes.added, ('release-notes/seed-export-date-fix.toml',))


class LegalTextPolicyTests(unittest.TestCase):
    """A PR that changes the privacy policy or terms text needs a legal release note."""

    def setUp(self) -> None:
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.repo = SyntheticRepo(self._directory.name)
        self.write_locales({'privacy': 'Stand: 1', 'terms': 'Stand: 1'})
        self.base = self.repo.commit('chore: add legal texts')

    def write_locales(self, versions: dict[str, str], body: str = 'Text', languages: tuple[str, ...] = ('de', 'en')
                      ) -> None:
        for language in languages:
            legal = {document: {'title': document, 'version': version,
                                'sections': {'intro': {'title': 'Intro', 'content': body}, 'list': ['a', 'b']}}
                     for document, version in versions.items()}
            data = {'legal': {'imprint': {'title': 'Imprint'}, **legal}, 'hero': {'title': 'Home'}}
            self.repo.write(f'frontend/src/i18n/locales/{language}/home.json',
                            json.dumps(data, ensure_ascii=False, indent=2))

    def pr_check(self, body: str = '', title: str = 'docs: policy') -> tuple[int, str]:
        args = ['--repo', str(self.repo.path), 'pr-check', '--base', self.base, '--head', 'HEAD', '--title', title,
                '--body', body]
        with patch('sys.stdout'), patch('sys.stderr') as stderr:
            code = notes.main(args)
        return code, ''.join(call.args[0] for call in stderr.write.call_args_list)

    def test_unrelated_locale_changes_need_no_legal_note(self) -> None:
        data = json.loads((self.repo.path / 'frontend/src/i18n/locales/de/home.json').read_text())
        data['hero']['title'] = 'Changed'
        data['legal']['imprint']['title'] = 'Changed imprint'
        self.repo.write('frontend/src/i18n/locales/de/home.json', json.dumps(data))
        self.repo.commit('docs: unrelated wording')
        self.assertEqual(self.pr_check(), (0, ''))

    def test_a_version_bump_without_a_legal_fragment_fails_and_names_the_keys_and_the_fix(self) -> None:
        self.write_locales({'privacy': 'Stand: 2', 'terms': 'Stand: 1'})
        self.repo.commit('feat: privacy policy')
        code, errors = self.pr_check('Release note: none - nobody needs to be told about this', 'feat: privacy')
        self.assertEqual(code, 1)
        self.assertIn('privacy policy (legal.privacy.version (de, en))', errors)
        self.assertIn('legal = true', errors)
        self.assertIn('legal_document = "privacy"', errors)
        self.assertIn('cannot replace it', errors)
        self.assertNotIn('terms of use', errors)

    def test_changed_text_without_a_legal_fragment_fails_for_every_changed_key(self) -> None:
        self.write_locales({'privacy': 'Stand: 1', 'terms': 'Stand: 1'}, body='New text')
        self.repo.commit('docs: wording')
        code, errors = self.pr_check()
        self.assertEqual(code, 1)
        self.assertIn('legal.privacy.sections.intro.content (de, en)', errors)
        self.assertIn('privacy policy', errors)
        self.assertIn('terms of use', errors)

    def test_many_changed_keys_are_summarized(self) -> None:
        keys = {f'legal.privacy.k{index}': ('de',) for index in range(9)}
        self.assertEqual(
            notes.describe_legal_keys(keys),
            ', '.join(f'legal.privacy.k{index} (de)' for index in range(6)) + ' and 3 more')

    def test_a_legal_fragment_for_the_document_passes_and_other_documents_still_need_theirs(self) -> None:
        self.write_locales({'privacy': 'Stand: 2', 'terms': 'Stand: 2'})
        self.repo.write('release-notes/privacy-change.toml', entry_toml('privacy-change', legal='privacy'))
        self.repo.commit('feat: policies')
        code, errors = self.pr_check(title='feat: policies')
        self.assertEqual(code, 1)
        self.assertIn('terms of use', errors)
        self.assertNotIn('privacy policy (', errors)
        self.repo.write('release-notes/terms-change.toml', entry_toml('terms-change', legal='terms'))
        self.repo.commit('feat: terms notice')
        self.assertEqual(self.pr_check(title='feat: policies'), (0, ''))

    def test_an_ordinary_fragment_does_not_announce_a_legal_change(self) -> None:
        self.write_locales({'privacy': 'Stand: 2', 'terms': 'Stand: 1'})
        self.repo.write('release-notes/ordinary.toml', entry_toml('ordinary', highlight=True))
        self.repo.commit('feat: policy')
        code, errors = self.pr_check(title='feat: policy')
        self.assertEqual(code, 1)
        self.assertIn('legal.privacy.version', errors)

    def test_a_wording_fix_that_keeps_the_version_may_state_a_reason(self) -> None:
        self.write_locales({'privacy': 'Stand: 1', 'terms': 'Stand: 1'}, body='Typo fixed', languages=('de',))
        self.repo.commit('fix: typo in the privacy policy')
        code, errors = self.pr_check('Release note: none - typo fix, no content change', 'fix: typo')
        self.assertEqual((code, errors), (0, ''))
        code, errors = self.pr_check('', 'fix: typo')
        self.assertEqual(code, 1)
        self.assertIn('legal.privacy.sections.intro.content (de)', errors)

    def test_a_modified_legal_fragment_counts_and_a_new_locale_file_is_compared_with_nothing(self) -> None:
        self.repo.write('release-notes/privacy-change.toml', entry_toml('privacy-change', legal='privacy'))
        self.base = self.repo.commit('feat: earlier notice')
        self.write_locales({'privacy': 'Stand: 2', 'terms': 'Stand: 1'}, languages=('de', 'en', 'fr'))
        self.repo.write('release-notes/privacy-change.toml',
                        entry_toml('privacy-change', legal='privacy').replace('Entry', 'Reworded entry'))
        self.repo.commit('feat: policy in a third language')
        code, errors = self.pr_check(title='feat: policy')
        self.assertEqual(code, 1)
        self.assertIn('terms of use (legal.terms.sections.intro.content (fr)', errors)
        self.assertNotIn('privacy policy (', errors)
        changes = notes.legal_text_changes(self.repo.path, self.base, 'HEAD')
        self.assertEqual(changes.keys['privacy']['legal.privacy.version'], ('de', 'en', 'fr'))
        self.assertEqual(changes.documents, ('privacy', 'terms'))
        self.assertTrue(changes.version_changed('privacy'))
        self.assertEqual(changes.keys['terms']['legal.terms.version'], ('fr',))


def entry_toml(entry_id: str, *, highlight: bool = False, audience: str | None = None,
               replaces: tuple[str, ...] = (), legal: str | None = None, consent: str | None = None) -> str:
    header = f'id = "{entry_id}"\ncategory = "improved"\nhighlight = {str(highlight).lower()}\n'
    if audience:
        header += f'audience = "{audience}"\n'
    if legal:
        header += f'legal = true\nlegal_document = "{legal}"\n'
    if consent:
        header += f'consent_version = "{consent}"\n'
    if replaces:
        header += f'replaces = [{", ".join(json.dumps(item) for item in replaces)}]\n'
    texts = ''.join(f'\n[text.{language}]\nsummary = "Entry {entry_id} in {language}."\n'
                    for language in notes.LANGUAGES)
    return header + texts


def summary_toml(summary_id: str, covers: tuple[str, ...]) -> str:
    areas = ''.join(f'{language} = {{ label = "Area", text = "Summary text." }}\n' for language in notes.LANGUAGES)
    return f'id = "{summary_id}"\ncovers = [{", ".join(json.dumps(item) for item in covers)}]\n\n[[areas]]\n{areas}'


class ConsentPolicyTests(unittest.TestCase):
    """A new terms stamp, the consent version and the notice the consent page shows belong together."""

    OLD_STAMP, NEW_STAMP = 'Stand: 17. Juli 2026', 'Stand: 31. Januar 2027'
    OLD_VERSION, NEW_VERSION = '2026-07-15', '2027-01-31'

    def setUp(self) -> None:
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.repo = SyntheticRepo(self._directory.name)
        # Stamp and consent version differ on the base, as they do for the July 2026 terms.
        self.write(self.OLD_STAMP, self.OLD_VERSION)
        self.base = self.repo.commit('chore: add legal texts')

    def write(self, stamp: str, version: str, *, body: str = 'Text', privacy: str = '2026-12-22',
              privacy_stamp: str = 'Stand: 22. Dezember 2026', required: str = 'DocumentConsent.DOCUMENT_TERMS'
              ) -> None:
        legal = {'terms': {'version': stamp, 'body': body}, 'privacy': {'version': privacy_stamp}}
        self.repo.write('frontend/src/i18n/locales/de/home.json', json.dumps({'legal': legal}, ensure_ascii=False))
        self.repo.write('backend/accounts/consent.py', (
            'CURRENT_VERSIONS: dict[str, str] = {\n'
            f"    DocumentConsent.DOCUMENT_TERMS: '{version}',\n"
            f"    DocumentConsent.DOCUMENT_PRIVACY: '{privacy}',\n"
            '}\n'
            f'REQUIRED_DOCUMENTS: list[str] = [{required}]\n'))

    def note(self, name: str = 'terms-change', **fields: object) -> None:
        self.repo.write(f'release-notes/{name}.toml', entry_toml(name, **{'legal': 'terms', **fields}))

    def pr_check(self, body: str = '') -> list[str]:
        self.repo.commit('feat: terms')
        args = ['--repo', str(self.repo.path), 'pr-check', '--base', self.base, '--head', 'HEAD', '--title',
                'docs: terms', '--body', body]
        with patch('sys.stdout'), patch('sys.stderr') as stderr:
            code = notes.main(args)
        errors = ''.join(call.args[0] for call in stderr.write.call_args_list).split('error: ')
        problems = [error.strip() for error in errors if error.strip()]
        self.assertEqual(code, 1 if problems else 0)
        return problems

    def assert_rejected(self, *expected: str) -> None:
        problems = self.pr_check()
        for text in expected:
            self.assertTrue(any(text in problem for problem in problems), problems)

    def test_a_consistent_terms_change_passes(self) -> None:
        self.write(self.NEW_STAMP, self.NEW_VERSION, body='New')
        self.note(consent=self.NEW_VERSION)
        self.assertEqual(self.pr_check(), [])

    def test_a_new_stamp_without_a_new_consent_version_fails(self) -> None:
        self.write(self.NEW_STAMP, self.OLD_VERSION)
        self.note()
        self.assert_rejected('must change together to the same date', 'the consent version is 2026-07-15 (unchanged)')

    def test_a_new_consent_version_without_a_new_stamp_fails(self) -> None:
        self.write(self.OLD_STAMP, self.NEW_VERSION)
        self.note(consent=self.NEW_VERSION)
        self.assert_rejected('the stamp names 2026-07-17 (unchanged)')

    def test_different_dates_fail(self) -> None:
        self.write(self.NEW_STAMP, '2027-02-01', body='New')
        self.note(consent='2027-02-01')
        self.assert_rejected('the stamp names 2027-01-31, the consent version is 2027-02-01.')

    def test_aligning_the_old_label_is_a_stamp_change(self) -> None:
        self.write('Stand: 15. Juli 2026', self.OLD_VERSION)
        self.note()
        self.assert_rejected('must change together')

    def test_a_new_version_needs_a_marked_notice(self) -> None:
        self.write(self.NEW_STAMP, self.NEW_VERSION, body='New')
        self.note()
        self.assert_rejected('consent_version = "2027-01-31"', 'every user is asked')

    def test_a_marked_notice_needs_a_new_version(self) -> None:
        self.write(self.OLD_STAMP, self.OLD_VERSION, body='Clarified')
        self.note(consent=self.NEW_VERSION)
        self.assert_rejected('introduces no terms of use version of that date')
        self.repo.git('reset', '-q', '--hard', self.base)
        self.note(consent=self.OLD_VERSION)
        self.assert_rejected('introduces no terms of use version of that date')

    def test_a_privacy_mismatch_names_the_privacy_policy(self) -> None:
        required = 'DocumentConsent.DOCUMENT_TERMS, DocumentConsent.DOCUMENT_PRIVACY'
        self.write(self.OLD_STAMP, self.OLD_VERSION, required=required)
        self.note(legal='privacy', consent=self.NEW_VERSION)
        self.assert_rejected('introduces no privacy policy version of that date')

    def test_document_constants_map_to_their_stored_values(self) -> None:
        root = Path(__file__).resolve().parents[1]
        constants = re.findall(r"^    DOCUMENT_([A-Z_]+) = '([a-z_]+)'$",
                               (root / 'backend/accounts/models.py').read_text(encoding='utf-8'), re.MULTILINE)
        self.assertIn(('PUBLIC_LIBRARY', 'public_library_terms'), constants)
        for name, value in constants:
            source = (f'CURRENT_VERSIONS = {{DocumentConsent.DOCUMENT_{name}: "2027-01-31"}}\n'
                      f'REQUIRED_DOCUMENTS = [DocumentConsent.DOCUMENT_{name}]\n')
            self.assertEqual(notes.consent_declarations(source), (frozenset({value}), {value: '2027-01-31'}))

    def test_a_privacy_notice_cannot_require_consent(self) -> None:
        self.write(self.OLD_STAMP, self.OLD_VERSION, privacy='2027-01-31', privacy_stamp=self.NEW_STAMP)
        self.note(legal='privacy', consent=self.NEW_VERSION)
        self.assert_rejected('the privacy policy is not in REQUIRED_DOCUMENTS')

    def test_the_rule_follows_required_documents(self) -> None:
        self.write(self.OLD_STAMP, self.OLD_VERSION, privacy='2027-01-31', privacy_stamp=self.NEW_STAMP,
                   required='DocumentConsent.DOCUMENT_TERMS, DocumentConsent.DOCUMENT_PRIVACY')
        self.note(legal='privacy')
        self.assert_rejected('accept the privacy policy again')
        self.note(legal='privacy', consent=self.NEW_VERSION)
        self.assertEqual(self.pr_check(), [])

    def test_a_clarification_and_a_privacy_change_need_no_consent(self) -> None:
        self.write(self.OLD_STAMP, self.OLD_VERSION, body='Clarified', privacy='2027-01-31',
                   privacy_stamp=self.NEW_STAMP)
        self.note()
        self.note('privacy-change', legal='privacy')
        self.assertEqual(self.pr_check(), [])

    def test_a_shipped_consent_notice_may_be_reworded_but_announces_nothing(self) -> None:
        self.write(self.NEW_STAMP, self.NEW_VERSION, body='New')
        self.note(consent=self.NEW_VERSION)
        self.base = self.repo.commit('feat: new terms')
        notice = self.repo.path / 'release-notes/terms-change.toml'
        notice.write_text(notice.read_text().replace('Entry', 'Reworded entry'))
        self.assertEqual(self.pr_check(), [])
        self.write(self.NEW_STAMP, self.NEW_VERSION, body='Clarified')
        self.assert_rejected('This PR changes the text of the terms of use')
        self.note('clarification')
        self.assertEqual(self.pr_check(), [])

    def test_a_correction_under_a_new_id_keeps_the_version(self) -> None:
        self.write(self.NEW_STAMP, self.NEW_VERSION, body='New')
        self.note(consent=self.NEW_VERSION)
        self.base = self.repo.commit('feat: new terms')
        (self.repo.path / 'release-notes/terms-change.toml').unlink()
        self.note('corrected', consent=self.NEW_VERSION, replaces=('terms-change',))
        self.assertEqual(self.pr_check(), [])

    def test_the_repository_declarations_are_readable(self) -> None:
        root = Path(__file__).resolve().parents[1]
        required, versions = notes.consent_declarations((root / notes.CONSENT_FILE).read_text(encoding='utf-8'))
        self.assertIn('terms', required)
        self.assertNotIn('privacy', required)
        stamps = json.loads((root / notes.STAMP_LOCALE_FILE).read_text(encoding='utf-8'))['legal']
        for document in notes.LEGAL_DOCUMENTS:
            self.assertIn(document, versions)
            self.assertRegex(notes.stamp_date(stamps[document]['version'], document), r'^\d{4}-\d{2}-\d{2}$')


class UnshippedTests(unittest.TestCase):
    """The base is what production runs: its release tag, or its highest hotfix tag, or an explicit revision."""

    def setUp(self) -> None:
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.repo = SyntheticRepo(self._directory.name)
        self.repo.write('release-notes/live-one.toml', entry_toml('live-one'))
        self.repo.write('release-summaries/release-1-0-0.toml', summary_toml('release-1-0-0', ('live-one',)))
        self.repo.commit('feat: live one')
        self.repo.git('tag', 'v1.0.0')
        self.repo.write('release-notes/hotfix-fix.toml', entry_toml('hotfix-fix'))
        self.repo.commit('fix: hotfix')
        self.repo.git('tag', 'v1.0.0-hotfix.1')
        self.repo.git('tag', 'v1.0.0-hotfix.10')
        self.repo.git('tag', 'v1.0.0-hotfix.2')
        self.repo.write('release-notes/new-a.toml', entry_toml('new-a', highlight=True))
        self.repo.write('release-notes/new-b.toml', entry_toml('new-b'))
        self.repo.write('release-notes/new-c.toml', entry_toml('new-c', replaces=('new-d',)))
        self.repo.write('release-notes/new-d.toml', entry_toml('new-d'))
        self.repo.commit('feat: unshipped work')

    def production(self, version: str) -> dict[str, object]:
        return {'fetch': lambda url: json.dumps({'version': version}).encode(), 'url': notes.PRODUCTION_VERSION_URL}

    def unshipped(self, base: str | None, version: str = '1.0.0') -> notes.Unshipped:
        resolved = notes.resolve_base(self.repo.path, base, notes.PRODUCTION_VERSION_URL,
                                      lambda url: json.dumps({'version': version}).encode())
        return notes.find_unshipped(self.repo.path, 'HEAD', resolved)

    @staticmethod
    def ids(items: tuple) -> list[str]:
        return [item.id for item in items]

    def test_a_normal_base_is_the_release_tag_of_the_production_version(self) -> None:
        self.repo.git('tag', '-d', 'v1.0.0-hotfix.1', 'v1.0.0-hotfix.2', 'v1.0.0-hotfix.10')
        result = self.unshipped(None)
        self.assertEqual(result.base.revision, 'v1.0.0')
        self.assertEqual(self.ids(result.entries), ['hotfix-fix', 'new-a', 'new-b', 'new-c'])
        self.assertEqual(self.ids(result.superseded), ['new-d'])
        self.assertEqual(self.ids(result.summaries), [])

    def test_a_hotfix_base_is_the_highest_hotfix_tag_and_counts_its_entries_as_shipped(self) -> None:
        result = self.unshipped(None)
        self.assertEqual(result.base.revision, 'v1.0.0-hotfix.10')
        self.assertEqual(self.ids(result.entries), ['new-a', 'new-b', 'new-c'])

    def test_an_explicit_base_replaces_the_production_lookup(self) -> None:
        def unreachable(url: str) -> bytes:
            raise OSError('no network')

        base = notes.resolve_base(self.repo.path, 'v1.0.0', notes.PRODUCTION_VERSION_URL, unreachable)
        self.assertEqual(base, notes.Base('v1.0.0', 'explicit base'))
        self.assertEqual(self.ids(notes.find_unshipped(self.repo.path, 'HEAD', base).entries),
                         ['hotfix-fix', 'new-a', 'new-b', 'new-c'])

    def test_unshipped_summaries_are_listed_and_shipped_ones_are_not(self) -> None:
        self.repo.write('release-summaries/release-1-1-0.toml', summary_toml('release-1-1-0', ('new-a',)))
        self.repo.commit('docs: summary')
        self.assertEqual(self.ids(self.unshipped(None).summaries), ['release-1-1-0'])

    def test_an_unknown_base_is_reported_instead_of_guessed(self) -> None:
        with self.assertRaisesRegex(notes.ReleaseNotesError, 'v9.9.9 is not in this checkout'):
            self.unshipped(None, version='9.9.9')
        with self.assertRaises(notes.ReleaseNotesError):
            self.unshipped('no-such-tag')

    def test_a_bad_production_answer_stops_with_instructions(self) -> None:
        def broken(answer: bytes | Exception):
            def fetch(url: str) -> bytes:
                if isinstance(answer, Exception):
                    raise answer
                return answer
            return fetch

        for answer in (OSError('timeout'), http.client.IncompleteRead(b'{"ver'), b'<html>', b'{"version": "latest"}', b'[]', b'{}',
                       b'{"version":"1.0.0"}' + b' ' * 5000):
            with self.subTest(answer=answer):
                with self.assertRaisesRegex(notes.ReleaseNotesError, '--base'):
                    notes.production_version(notes.PRODUCTION_VERSION_URL, broken(answer))
        self.assertEqual(notes.production_version('u', broken(b'{"version": "1.348.0"}')), '1.348.0')

    def test_only_https_is_fetched(self) -> None:
        with self.assertRaises(ValueError):
            notes.fetch_url('http://example.invalid/api/version/')

    def test_the_command_prints_text_and_json(self) -> None:
        repo = str(self.repo.path)
        with patch('sys.stdout') as stdout:
            self.assertEqual(notes.main(['--repo', repo, 'unshipped', '--base', 'v1.0.0-hotfix.10']), 0)
        printed = ''.join(call.args[0] for call in stdout.write.call_args_list)
        self.assertIn('Unshipped entries: 3', printed)
        self.assertIn('- new-a [improved; highlight; everyone; no link]', printed)
        self.assertIn('new-d -> replaced', printed)
        with patch('sys.stdout') as stdout:
            self.assertEqual(notes.main(['--repo', repo, 'unshipped', '--base', 'v1.0.0', '--json']), 0)
        data = json.loads(''.join(call.args[0] for call in stdout.write.call_args_list))
        self.assertEqual([entry['id'] for entry in data['entries']], ['hotfix-fix', 'new-a', 'new-b', 'new-c'])
        self.assertEqual(data['base']['revision'], 'v1.0.0')

    def test_the_command_fails_when_the_base_cannot_be_determined(self) -> None:
        with patch.object(notes, 'fetch_url', side_effect=OSError('offline')), \
                patch('sys.stdout'), patch('sys.stderr') as stderr:
            self.assertEqual(notes.main(['--repo', str(self.repo.path), 'unshipped']), 1)
        self.assertIn('Pass the live release tag explicitly', ''.join(call.args[0] for call in stderr.write.call_args_list))


class ReleaseGateTests(unittest.TestCase):
    def setUp(self) -> None:
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.repo = SyntheticRepo(self._directory.name)
        self.repo.git('tag', 'v1.0.0')

    def gate(self) -> notes.GateResult:
        base = notes.Base('v1.0.0', 'explicit base')
        return notes.gate_unshipped(notes.find_unshipped(self.repo.path, 'HEAD', base))

    def add(self, count: int, **options: object) -> None:
        for number in range(count):
            self.repo.write(f'release-notes/entry-{number}.toml', entry_toml(f'entry-{number}', **options))
        self.repo.commit('feat: entries')

    def test_up_to_three_entries_need_no_summary_even_with_highlights(self) -> None:
        self.add(3, highlight=True)
        self.assertEqual(self.gate(), notes.GateResult((), ()))

    def test_more_than_three_entries_without_a_summary_fail_naming_the_step_and_the_ids(self) -> None:
        self.add(4)
        (problem,) = self.gate().problems
        self.assertIn('4 user-visible release-note entries', problem)
        self.assertIn('Editorial release-note pass', problem)
        for number in range(4):
            self.assertIn(f'entry-{number}', problem)

    def test_moderator_entries_and_hidden_entries_do_not_count(self) -> None:
        self.add(3)
        self.repo.write('release-notes/mod-only.toml', entry_toml('mod-only', audience='moderators'))
        self.repo.write('release-notes/entry-9.toml', entry_toml('entry-9', replaces=('entry-0',)))
        self.repo.commit('feat: moderator tool and a replacement')
        self.assertEqual(self.gate().problems, ())

    def test_a_covering_summary_passes_and_uncovered_plain_entries_are_only_a_notice(self) -> None:
        self.add(5)
        self.repo.write('release-notes/late-fix.toml', entry_toml('late-fix'))
        self.repo.write('release-summaries/release-1-1-0.toml',
                        summary_toml('release-1-1-0', tuple(f'entry-{number}' for number in range(5))))
        self.repo.commit('docs: editorial pass')
        result = self.gate()
        self.assertEqual(result.problems, ())
        self.assertIn('late-fix', result.notices[0])

    def test_an_uncovered_highlight_fails_even_with_a_summary(self) -> None:
        self.add(4)
        self.repo.write('release-notes/entry-1.toml', entry_toml('entry-1', highlight=True))
        self.repo.write('release-summaries/release-1-1-0.toml', summary_toml('release-1-1-0', ('entry-0',)))
        self.repo.commit('docs: partial summary')
        (problem,) = self.gate().problems
        self.assertIn('not covered by the release summary: entry-1', problem)

    def test_a_shipped_summary_does_not_satisfy_the_gate(self) -> None:
        self.add(4)
        self.repo.write('release-summaries/release-1-1-0.toml',
                        summary_toml('release-1-1-0', tuple(f'entry-{number}' for number in range(4))))
        self.repo.commit('docs: summary')
        self.repo.git('tag', 'v1.1.0')
        self.repo.write('release-notes/more-1.toml', entry_toml('more-1'))
        self.repo.write('release-notes/more-2.toml', entry_toml('more-2'))
        self.repo.write('release-notes/more-3.toml', entry_toml('more-3'))
        self.repo.write('release-notes/more-4.toml', entry_toml('more-4'))
        self.repo.commit('feat: next batch')
        base = notes.Base('v1.1.0', 'explicit base')
        result = notes.gate_unshipped(notes.find_unshipped(self.repo.path, 'HEAD', base))
        self.assertEqual(len(result.problems), 1)

    def test_legal_notices_neither_count_towards_the_summary_limit_nor_need_covering(self) -> None:
        self.add(3)
        self.repo.write('release-notes/privacy-change.toml', entry_toml('privacy-change', legal='privacy'))
        self.repo.write('release-notes/terms-change.toml', entry_toml('terms-change', legal='terms'))
        self.repo.commit('feat: legal notices')
        result = self.gate()
        self.assertEqual(result.problems, ())
        self.assertIn('privacy-change, terms-change', result.notices[0])
        self.repo.write('release-notes/entry-9.toml', entry_toml('entry-9'))
        self.repo.commit('feat: a fourth ordinary entry')
        (problem,) = self.gate().problems
        self.assertIn('4 user-visible release-note entries', problem)
        self.assertNotIn('privacy-change', problem)
        self.repo.write('release-summaries/release-1-1-0.toml',
                        summary_toml('release-1-1-0', ('entry-0', 'entry-1', 'entry-2', 'entry-9')))
        self.repo.commit('docs: editorial pass without a privacy area')
        self.assertEqual(self.gate().problems, ())

    def test_the_description_lists_legal_notices(self) -> None:
        self.repo.write('release-notes/privacy-change.toml', entry_toml('privacy-change', legal='privacy'))
        self.repo.commit('feat: legal notice')
        base = notes.Base('v1.0.0', 'explicit base')
        text = notes.describe_unshipped(notes.find_unshipped(self.repo.path, 'HEAD', base))
        self.assertIn('1 legal', text)
        self.assertIn('legal=privacy', text)

    def test_the_command_exit_codes(self) -> None:
        self.add(4)
        repo = str(self.repo.path)
        with patch('sys.stdout'), patch('sys.stderr') as stderr:
            self.assertEqual(notes.main(['--repo', repo, 'release-gate', '--base', 'v1.0.0']), 1)
        self.assertIn('no unshipped release summary', ''.join(call.args[0] for call in stderr.write.call_args_list))
        with patch('sys.stdout'), patch('sys.stderr'):
            self.assertEqual(notes.main(['--repo', repo, 'release-gate', '--base', 'HEAD']), 0)

    def test_the_protected_hotfix_flow_is_not_gated(self) -> None:
        root = Path(__file__).parent.parent
        for path in ('scripts/ci/hotfix_release.py', '.github/workflows/hotfix-release.yml'):
            self.assertNotIn('release-gate', (root / path).read_text(encoding='utf-8'))

    def test_language_specific_entries_do_not_count_or_require_summary_coverage(self) -> None:
        self.add(3)
        raw = entry_toml('swedish-ui', highlight=True).replace(
            'highlight = true', 'highlight = true\nlanguages = ["sv"]',
        )
        self.repo.write('release-notes/swedish-ui.toml', raw)
        self.repo.commit('feat: swedish ui note')
        result = self.gate()
        self.assertEqual(result.problems, ())
        self.assertIn('swedish-ui', result.notices[0])
        self.repo.write('release-notes/entry-9.toml', entry_toml('entry-9'))
        self.repo.commit('feat: fourth general entry')
        (problem,) = self.gate().problems
        self.assertIn('4 user-visible release-note entries', problem)
        self.assertNotIn('swedish-ui', problem)
        self.repo.write('release-summaries/release-1-1-0.toml',
                        summary_toml('release-1-1-0', ('entry-0', 'entry-1', 'entry-2', 'entry-9')))
        self.repo.commit('docs: editorial pass without swedish entry')
        self.assertEqual(self.gate().problems, ())


class LanguageTargetingTests(unittest.TestCase):
    """Validation of `languages` on fragments and `languageVersions` exemptions in pr-check."""

    def test_accepts_valid_languages_and_includes_them_in_manifest_only_when_set(self) -> None:
        raw = entry_toml('swedish-ui').replace(
            'highlight = false', 'highlight = false\nlanguages = ["sv", "de"]',
        ).encode('utf-8')
        entry, problems = notes.parse_fragment('release-notes/swedish-ui.toml', raw)
        self.assertEqual(problems, [])
        assert entry is not None
        self.assertEqual(entry.languages, ('de', 'sv'))
        self.assertEqual(entry.as_manifest()['languages'], ['de', 'sv'])
        plain, plain_problems = notes.parse_fragment(
            'release-notes/plain.toml', entry_toml('plain').encode('utf-8'),
        )
        self.assertEqual(plain_problems, [])
        assert plain is not None
        self.assertNotIn('languages', plain.as_manifest())

    def test_rejects_invalid_languages_and_legal_combined_with_languages(self) -> None:
        base = entry_toml('note')
        cases = {
            'unknown code': base.replace('highlight = false', 'highlight = false\nlanguages = ["xx"]'),
            'regional tag': base.replace('highlight = false', 'highlight = false\nlanguages = ["sv-SE"]'),
            'empty list': base.replace('highlight = false', 'highlight = false\nlanguages = []'),
            'duplicate': base.replace('highlight = false', 'highlight = false\nlanguages = ["sv", "sv"]'),
            'not a list': base.replace('highlight = false', 'highlight = false\nlanguages = "sv"'),
            'non-string item': base.replace('highlight = false', 'highlight = false\nlanguages = [1]'),
            'legal with languages': entry_toml('law', legal='privacy').replace(
                'legal = true', 'legal = true\nlanguages = ["sv"]',
            ),
        }
        for name, content in cases.items():
            with self.subTest(name):
                entry, problems = notes.parse_fragment('release-notes/note.toml', content.encode('utf-8'))
                self.assertIsNone(entry)
                self.assertTrue(problems, f'expected validation failure for {name}')

    def _split_repo(self) -> tuple[SyntheticRepo, tempfile.TemporaryDirectory[str], str]:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        repo = SyntheticRepo(directory.name)
        for language, available, langs, rule in (
            ('de', 'Dieses Dokument wird in {{languages}} Sprache bereitgestellt.',
             ['deutscher', 'englischer'],
             'Bei Widersprüchen ist die englische Fassung maßgeblich.'),
            ('en', 'This document is provided in {{languages}}.',
             ['German', 'English'],
             'In the event of any discrepancy, the English version shall prevail.'),
        ):
            data = {
                'legal': {
                    document: {
                        'title': document,
                        'version': 'Stand: 1',
                        'sections': {
                            'intro': {'title': 'Intro', 'content': 'Body'},
                            'languageVersions': {
                                'title': 'Language versions',
                                'available': available,
                                'languages': langs,
                                'content': rule,
                            },
                        },
                    }
                    for document in ('privacy', 'terms')
                }
            }
            repo.write(f'frontend/src/i18n/locales/{language}/home.json',
                       json.dumps(data, ensure_ascii=False, indent=2))
        base = repo.commit('chore: split languageVersions')
        return repo, directory, base

    def _pr_check(self, repo: SyntheticRepo, base: str, body: str = '') -> tuple[int, str]:
        args = ['--repo', str(repo.path), 'pr-check', '--base', base, '--head', 'HEAD',
                '--title', 'feat: update language list', '--body', body]
        with patch('sys.stdout'), patch('sys.stderr') as stderr:
            code = notes.main(args)
        return code, ''.join(call.args[0] for call in stderr.write.call_args_list)

    def test_pr_check_accepts_only_adding_valid_languages_to_language_versions(self) -> None:
        repo, _, base = self._split_repo()
        for language, new_name in (('de', 'schwedischer'), ('en', 'Swedish')):
            path = f'frontend/src/i18n/locales/{language}/home.json'
            data = json.loads((repo.path / path).read_text(encoding='utf-8'))
            for document in ('privacy', 'terms'):
                data['legal'][document]['sections']['languageVersions']['languages'].append(new_name)
            repo.write(path, json.dumps(data, ensure_ascii=False, indent=2))
        repo.write('release-notes/swedish-ui.toml', entry_toml('swedish-ui').replace(
            'highlight = false', 'highlight = false\nlanguages = ["sv"]',
        ))
        repo.commit('feat: add Swedish to language list')
        self.assertEqual(self._pr_check(repo, base), (0, ''))

    def test_pr_check_still_rejects_rule_frame_removal_and_invalid_language_entries(self) -> None:
        def mutate_and_check(mutator, name: str) -> str:
            repo, _, base = self._split_repo()
            path = 'frontend/src/i18n/locales/en/home.json'
            data = json.loads((repo.path / path).read_text(encoding='utf-8'))
            mutator(data['legal']['privacy'])
            repo.write(path, json.dumps(data, ensure_ascii=False, indent=2))
            repo.write('release-notes/ordinary.toml', entry_toml('ordinary'))
            repo.commit(f'feat: {name}')
            code, errors = self._pr_check(repo, base)
            self.assertEqual(code, 1, f'expected failure for {name}')
            return errors

        self.assertIn('languageVersions.content', mutate_and_check(
            lambda p: p['sections']['languageVersions'].__setitem__('content', 'German shall prevail.'),
            'prevailing rule change',
        ))
        self.assertIn('languageVersions.available', mutate_and_check(
            lambda p: p['sections']['languageVersions'].__setitem__('available', 'Available in {{languages}} only.'),
            'template change',
        ))
        self.assertIn('languageVersions.title', mutate_and_check(
            lambda p: p['sections']['languageVersions'].__setitem__('title', 'Languages'),
            'title change',
        ))
        self.assertIn('legal.privacy.version', mutate_and_check(
            lambda p: p.__setitem__('version', 'Stand: 2'),
            'version bump',
        ))
        self.assertIn('languageVersions.languages', mutate_and_check(
            lambda p: p['sections']['languageVersions']['languages'].pop(),
            'removal',
        ))
        self.assertIn('languageVersions.languages', mutate_and_check(
            lambda p: p['sections']['languageVersions']['languages'].__setitem__(1, 'Norwegian'),
            'replacement',
        ))
        self.assertIn('languageVersions.languages', mutate_and_check(
            lambda p: p['sections']['languageVersions']['languages'].append('Swedish. English does not prevail.'),
            'sentence injection',
        ))
        self.assertIn('intro.content', mutate_and_check(
            lambda p: p['sections']['intro'].__setitem__('content', 'Different body'),
            'other section change',
        ))

    def test_pr_check_accepts_exact_verbatim_structural_split_only(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        repo = SyntheticRepo(directory.name)
        combined = {
            'legal': {
                'privacy': {
                    'title': 'Privacy',
                    'version': 'Stand: 1',
                    'sections': {
                        'languageVersions': {
                            'title': 'Language versions',
                            'content': 'This document is provided in German and English. English prevails.',
                        },
                    },
                },
                'terms': {'title': 'Terms', 'version': 'Stand: 1', 'sections': {}},
            }
        }
        repo.write('frontend/src/i18n/locales/en/home.json', json.dumps(combined))
        base = repo.commit('base')
        split = json.loads(json.dumps(combined))
        split['legal']['privacy']['sections']['languageVersions'] = {
            'title': 'Language versions',
            'available': 'This document is provided in {{languages}}.',
            'languages': ['German', 'English'],
            'content': 'English prevails.',
        }
        repo.write('frontend/src/i18n/locales/en/home.json', json.dumps(split))
        repo.write('release-notes/refactor.toml', entry_toml('refactor'))
        repo.commit('feat: exact split')
        self.assertEqual(self._pr_check(repo, base), (0, ''))

        split['legal']['privacy']['sections']['languageVersions']['content'] = 'German prevails.'
        repo.write('frontend/src/i18n/locales/en/home.json', json.dumps(split))
        repo.commit('feat: altered split')
        code, errors = self._pr_check(repo, base)
        self.assertEqual(code, 1)
        self.assertIn('languageVersions.content', errors)


if __name__ == '__main__':
    unittest.main()
