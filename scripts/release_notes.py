"""Validate and assemble localized user-facing release notes from per-change fragments.

Fragments live in ``release-notes/*.toml`` and release summaries in
``release-summaries/*.toml``; the manifest is assembled from the exact Git
revision it describes. Rules and contract: docs/user-release-notes.md.
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import tomllib
import unicodedata
import urllib.request
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

FRAGMENT_DIR = 'release-notes'
SUMMARY_DIR = 'release-summaries'
FILE_KINDS = {FRAGMENT_DIR: 'fragment', SUMMARY_DIR: 'summary'}
LANGUAGES = ('de', 'en', 'fr', 'es', 'it', 'pt', 'nl')
# Older publications have no Swedish text. Preserve their content and validation rules.
TRANSLATION_LANGUAGES = (*LANGUAGES, 'sv')
CATEGORIES = ('new', 'improved', 'fixed')
MANIFEST_FORMAT = 'openfarmplanner.user-release-notes'
SCHEMA_VERSION = 1
ID_PATTERN = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*')
ID_MAX_LENGTH = 80
FILENAME_PATTERN = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*\.toml')
TITLE_MAX_LENGTH = 80
SUMMARY_MAX_LENGTH = 160
DETAILS_MAX_LENGTH = 1200
AREA_LABEL_MAX_LENGTH = 40
AREA_TEXT_MAX_LENGTH = 160
MAX_AREAS = 5
AUDIENCES = ('moderators',)
LEGAL_DOCUMENTS = ('privacy', 'terms')
LEGAL_DOCUMENT_LABELS = {'privacy': 'privacy policy', 'terms': 'terms of use'}
LEGAL_LOCALE_FILE = re.compile(r'frontend/src/i18n/locales/(?P<language>[a-z]{2})/home\.json')
LEGAL_KEY_LIMIT = 6
CONSENT_FILE = 'backend/accounts/consent.py'
# DocumentConsent.DOCUMENT_* constants whose value is not the lowercased name.
DOCUMENT_VALUES = {'PUBLIC_LIBRARY': 'public_library_terms'}
STAMP_LOCALE_FILE = 'frontend/src/i18n/locales/de/home.json'
STAMP_PATTERN = re.compile(r'(\d{1,2})\. (\w+) (\d{4})')
GERMAN_MONTHS = ('Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September',
                 'Oktober', 'November', 'Dezember')
CONSENT_VERSION_PATTERN = re.compile(r'\d{4}-\d{2}-\d{2}')
SEGMENT = r'[A-Za-z0-9_~-][A-Za-z0-9._~-]*'
LINK_PATTERN = re.compile(
    rf'/app(?:/{SEGMENT})*/?(?:\?[A-Za-z0-9._~=&-]*)?(?:#[A-Za-z0-9._~-]*)?'
)
UNSAFE_TEXT = (
    (re.compile(r'[<>]'), 'HTML markup (< or >)'),
    (re.compile(r'`'), 'code markup (backticks)'),
    (re.compile(r'\]\('), 'Markdown link markup'),
    (re.compile(r'\{\{|\}\}'), 'template placeholders'),
    (re.compile(r'&#?[A-Za-z0-9]+;'), 'HTML entities'),
    (re.compile(r'://'), 'URLs (use the link field)'),
    (re.compile(r'(?i)\b(?:javascript|data|vbscript):'), 'script URLs'),
)
FRAGMENT_KEYS = {'id', 'category', 'highlight', 'link', 'replaces', 'audience', 'languages', 'legal',
                 'legal_document', 'consent_version', 'text'}
REQUIRED_KEYS = {'id', 'category', 'highlight', 'text'}
TEXT_KEYS = {'title', 'summary', 'details'}
SUMMARY_KEYS = {'id', 'covers', 'replaces', 'areas'}
SUMMARY_REQUIRED_KEYS = {'id', 'covers', 'areas'}
AREA_KEYS = {'label', 'text'}
VERSION_FILE = 'backend/config/version.py'
VERSION_LINE = re.compile(r'^VERSION = "(\d+\.\d+\.\d+)"$', re.MULTILINE)
RELEASE_TYPES = {'feat', 'fix', 'perf'}
TITLE_PATTERN = re.compile(r'^(?P<type>[a-z]+)(?:\([^()\n]*\))?(?P<breaking>!)?: \S')
REVERT_TITLE = re.compile(r'^Revert "')
NO_NOTE_MARKER = re.compile(
    r'^[ \t]*Release note:[ \t]*none[ \t]*[-–—:][ \t]*(?P<reason>[^\n]*?)[ \t]*$',
    re.IGNORECASE | re.MULTILINE,
)
NO_NOTE_REASON_MIN_LENGTH = 10
PRODUCTION_VERSION_URL = 'https://openfarmplanner.org/api/version/'
VERSION_RESPONSE_LIMIT = 4096
FETCH_TIMEOUT_SECONDS = 20
SUMMARY_FREE_ENTRY_LIMIT = 3
STABLE_VERSION = re.compile(r'(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)')
LANGUAGE_LIST_CONJUNCTIONS = {
    'de': 'und', 'en': 'and', 'fr': 'et', 'es': 'y', 'it': 'e', 'pt': 'e', 'nl': 'en', 'sv': 'och',
}
LANGUAGE_NAME_MAX_LENGTH = 40
LANGUAGE_NAME_MAX_WORDS = 3


class ReleaseNotesError(Exception):
    """Raised with every problem found, so CI reports them all at once."""

    def __init__(self, problems: list[str]) -> None:
        super().__init__('\n'.join(problems))
        self.problems = problems


@dataclass(frozen=True)
class Entry:
    id: str
    category: str
    highlight: bool
    link: str | None
    replaces: tuple[str, ...]
    text: Mapping[str, Mapping[str, str | None]]
    path: str
    audience: str | None = None
    legal_document: str | None = None
    consent_version: str | None = None
    languages: tuple[str, ...] = ()

    def as_manifest(self) -> dict[str, Any]:
        manifest: dict[str, Any] = {
            'id': self.id,
            'category': self.category,
            # A legal notice is always a highlight, whatever the fragment says.
            'highlight': self.highlight or self.legal_document is not None,
            'link': self.link,
            'replaces': list(self.replaces),
            'text': {language: dict(self.text[language]) for language in self.text},
        }
        if self.audience is not None:
            # Only present when set, so manifests and digests without audiences stay unchanged.
            manifest['audience'] = self.audience
        if self.languages:
            # Only present when set, so manifests and digests without language targeting stay unchanged.
            manifest['languages'] = list(self.languages)
        if self.legal_document is not None:
            # Only present for legal notices, so manifests and digests without them stay unchanged.
            manifest['legal'] = True
            manifest['legal_document'] = self.legal_document
        if self.consent_version is not None:
            manifest['consent_version'] = self.consent_version
        return manifest


@dataclass(frozen=True)
class Summary:
    """A release summary: one to five areas, each a short label and one sentence per language."""

    id: str
    covers: tuple[str, ...]
    replaces: tuple[str, ...]
    areas: tuple[Mapping[str, Mapping[str, str]], ...]
    path: str

    def as_manifest(self) -> dict[str, Any]:
        return {
            'id': self.id,
            'covers': list(self.covers),
            'replaces': list(self.replaces),
            'areas': [{language: dict(area[language]) for language in area} for area in self.areas],
        }


@dataclass(frozen=True)
class ReleaseNotes:
    entries: list[Entry]
    replaced: dict[str, str]
    summaries: list[Summary]
    replaced_summaries: dict[str, str]


@dataclass(frozen=True)
class Source:
    commit: str
    tree: str
    app_version: str
    files: Mapping[str, bytes]
    summary_files: Mapping[str, bytes] = field(default_factory=dict)


def git(repo: Path, *args: str, input_bytes: bytes | None = None) -> bytes:
    result = subprocess.run(
        ['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', *args],
        cwd=repo, input=input_bytes, capture_output=True, timeout=120, check=False,
    )
    if result.returncode:
        message = result.stderr.decode(errors='replace').strip()
        raise ReleaseNotesError([f'git {" ".join(args[:2])} failed: {message[-500:]}'])
    return result.stdout


def git_text(repo: Path, *args: str) -> str:
    return git(repo, *args).decode().strip()


def check_text(value: object, where: str, *, multiline: bool, max_length: int) -> list[str]:
    if value is None:
        return [f'{where} is required']
    if not isinstance(value, str) or not value.strip():
        return [f'{where} must be a non-empty string']
    return check_text_shape(value, where, multiline=multiline, max_length=max_length) + check_text_content(
        value, where)


def check_text_shape(value: str, where: str, *, multiline: bool, max_length: int) -> list[str]:
    checks = (
        (value != value.strip(), 'must not start or end with whitespace'),
        (unicodedata.normalize('NFC', value) != value, 'must be Unicode NFC-normalized'),
        (len(value) > max_length, f'is {len(value)} characters; the limit is {max_length}'),
        (not multiline and '\n' in value, 'must be a single line'),
        (multiline and '\n\n\n' in value, 'must separate paragraphs with a single blank line'),
    )
    return [f'{where} {message}' for failed, message in checks if failed]


def check_text_content(value: str, where: str) -> list[str]:
    problems = [f'{where} contains the control or formatting character U+{ord(character):04X}'
                for character in sorted(set(value) - {'\n'})
                if unicodedata.category(character) in {'Cc', 'Cf', 'Co', 'Cs', 'Zl', 'Zp'}]
    problems += [f'{where} contains {label}; release notes are plain text'
                 for pattern, label in UNSAFE_TEXT if pattern.search(value)]
    return problems


def check_link(value: object, where: str) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, str) or not LINK_PATTERN.fullmatch(value):
        return [f'{where} must be an application path such as "/app/crops" (no scheme, host or "..")']
    return []


def check_language_text(data: object, path: str) -> tuple[dict[str, dict[str, str | None]], list[str]]:
    if not isinstance(data, dict):
        return {}, [f'{path}: [text] must contain a table per language']
    problems = [f'{path}: text.{language} is not a supported language'
                for language in sorted(set(data) - set(TRANSLATION_LANGUAGES))]
    text: dict[str, dict[str, str | None]] = {}
    for language in TRANSLATION_LANGUAGES:
        if language not in LANGUAGES and language not in data:
            continue
        values = data.get(language)
        where = f'{path}: text.{language}'
        if not isinstance(values, dict):
            problems.append(f'{where} is missing (all of {", ".join(LANGUAGES)} are required)')
            continue
        problems += [f'{where}.{key} is not a known field' for key in sorted(set(values) - TEXT_KEYS)]
        title = values.get('title')
        if title is not None:
            problems += check_text(title, f'{where}.title', multiline=False, max_length=TITLE_MAX_LENGTH)
        problems += check_text(values.get('summary'), f'{where}.summary', multiline=False,
                               max_length=SUMMARY_MAX_LENGTH)
        details = values.get('details')
        if details is not None:
            problems += check_text(details, f'{where}.details', multiline=True, max_length=DETAILS_MAX_LENGTH)
        entry_text: dict[str, str | None] = {'summary': values.get('summary'), 'details': details}
        if title is not None:
            entry_text['title'] = title
        text[language] = entry_text
    with_title = {language for language, values in text.items() if 'title' in values}
    if with_title and with_title != set(text):
        problems.append(f'{path}: title must be given in every language or in none '
                        f'(missing: {", ".join(sorted(set(text) - with_title))})')
    with_details = {language for language, values in text.items() if values['details'] is not None}
    if with_details and with_details != set(text):
        problems.append(f'{path}: details must be given in every language or in none '
                        f'(missing: {", ".join(sorted(set(text) - with_details))})')
    return text, problems


def check_legal(data: Mapping[str, Any], path: str) -> tuple[str | None, list[str]]:
    """Validate ``legal``/``legal_document``; return the document of a legal notice, otherwise None."""
    legal, document = data.get('legal'), data.get('legal_document')
    if 'legal' not in data:
        return None, ([] if document is None else [f'{path}: legal_document needs legal = true'])
    if legal is not True:
        return None, [f'{path}: legal must be true (or omitted for an ordinary entry)']
    problems: list[str] = []
    if document not in LEGAL_DOCUMENTS:
        problems.append(f'{path}: a legal notice needs legal_document = '
                        f'{" or ".join(json.dumps(item) for item in LEGAL_DOCUMENTS)}')
    if data.get('audience') is not None:
        problems.append(f'{path}: a legal notice must be visible to everyone; remove audience')
    return (document if document in LEGAL_DOCUMENTS else None), problems


def is_consent_version(value: object) -> bool:
    if not isinstance(value, str) or not CONSENT_VERSION_PATTERN.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def check_consent_version(data: Mapping[str, Any], path: str) -> tuple[str | None, list[str]]:
    """Validate the optional ``consent_version`` of a legal notice."""
    if 'consent_version' not in data:
        return None, []
    version = data['consent_version']
    if data.get('legal') is not True:
        return None, [f'{path}: consent_version needs legal = true']
    if not is_consent_version(version):
        return None, [f'{path}: consent_version must be a quoted date such as "2027-01-31"']
    return version, []


def check_entry_languages(data: Mapping[str, Any], path: str) -> tuple[tuple[str, ...], list[str]]:
    """Validate optional ``languages`` targeting; must name distinct supported base codes."""
    if 'languages' not in data:
        return (), []
    raw = data['languages']
    if not isinstance(raw, list) or not raw:
        return (), [f'{path}: languages must be a non-empty list of supported language codes']
    problems: list[str] = []
    if not all(isinstance(item, str) for item in raw):
        return (), [f'{path}: languages must list supported language codes as strings']
    unknown = sorted({item for item in raw if item not in TRANSLATION_LANGUAGES})
    if unknown:
        problems.append(f'{path}: unknown language code(s) in languages: {", ".join(unknown)} '
                        f'(supported: {", ".join(TRANSLATION_LANGUAGES)})')
    if len(set(raw)) != len(raw):
        problems.append(f'{path}: languages must list distinct language codes')
    if data.get('legal') is True:
        problems.append(f'{path}: a legal notice must be visible to everyone; remove languages')
    if problems:
        return (), problems
    return tuple(sorted(raw)), []


def parse_fragment(path: str, content: bytes) -> tuple[Entry | None, list[str]]:
    try:
        data = tomllib.loads(content.decode('utf-8'))
    except (UnicodeDecodeError, tomllib.TOMLDecodeError) as error:
        return None, [f'{path}: not valid UTF-8 TOML ({error})']
    problems = [f'{path}: "{key}" is not a known field' for key in sorted(set(data) - FRAGMENT_KEYS)]
    problems += [f'{path}: "{key}" is required' for key in sorted(REQUIRED_KEYS - set(data))]
    entry_id = data.get('id')
    if not isinstance(entry_id, str) or not ID_PATTERN.fullmatch(entry_id) or len(entry_id) > ID_MAX_LENGTH:
        problems.append(f'{path}: id must be lowercase words joined by hyphens, at most {ID_MAX_LENGTH} characters')
    if data.get('category') not in CATEGORIES:
        problems.append(f'{path}: category must be one of {", ".join(CATEGORIES)}')
    if not isinstance(data.get('highlight'), bool):
        problems.append(f'{path}: highlight must be true or false')
    problems += check_link(data.get('link'), f'{path}: link')
    audience = data.get('audience')
    if audience is not None and audience not in AUDIENCES:
        problems.append(f'{path}: audience must be {" or ".join(AUDIENCES)} (or omitted for everyone)')
    languages, language_problems = check_entry_languages(data, path)
    problems += language_problems
    legal_document, legal_problems = check_legal(data, path)
    problems += legal_problems
    consent_version, consent_field_problems = check_consent_version(data, path)
    problems += consent_field_problems
    replaces = data.get('replaces', [])
    if not isinstance(replaces, list) or not all(
            isinstance(item, str) and ID_PATTERN.fullmatch(item) for item in replaces):
        problems.append(f'{path}: replaces must be a list of entry IDs')
        replaces = []
    elif len(set(replaces)) != len(replaces) or entry_id in replaces:
        problems.append(f'{path}: replaces must list distinct IDs other than the entry itself')
    text, text_problems = check_language_text(data.get('text'), path)
    problems += text_problems
    if problems:
        return None, problems
    return Entry(entry_id, data['category'], data['highlight'], data.get('link'),
                 tuple(sorted(replaces)), text, path, audience, legal_document,
                 consent_version, languages), []


def check_id_list(value: object, where: str, own_id: object, *, required: bool) -> tuple[list[str], list[str]]:
    """Validate a list of distinct IDs that does not name ``own_id``."""
    if not isinstance(value, list) or not all(
            isinstance(item, str) and ID_PATTERN.fullmatch(item) for item in value):
        return [], [f'{where} must be a list of IDs']
    if required and not value:
        return [], [f'{where} must name at least one ID']
    if len(set(value)) != len(value) or own_id in value:
        return [], [f'{where} must list distinct IDs' + ('' if own_id is None else ' other than the summary itself')]
    return sorted(value), []


def check_area(data: object, where: str) -> tuple[dict[str, dict[str, str]], list[str]]:
    if not isinstance(data, dict):
        return {}, [f'{where} must contain a table per language']
    problems = [f'{where}.{language} is not a supported language' for language in sorted(set(data) - set(TRANSLATION_LANGUAGES))]
    area: dict[str, dict[str, str]] = {}
    for language in TRANSLATION_LANGUAGES:
        if language not in LANGUAGES and language not in data:
            continue
        values = data.get(language)
        place = f'{where}.{language}'
        if not isinstance(values, dict):
            problems.append(f'{place} is missing (all of {", ".join(LANGUAGES)} are required)')
            continue
        problems += [f'{place}.{key} is not a known field' for key in sorted(set(values) - AREA_KEYS)]
        problems += check_text(values.get('label'), f'{place}.label', multiline=False,
                               max_length=AREA_LABEL_MAX_LENGTH)
        problems += check_text(values.get('text'), f'{place}.text', multiline=False,
                               max_length=AREA_TEXT_MAX_LENGTH)
        area[language] = {'label': values.get('label'), 'text': values.get('text')}
    return area, problems


def parse_summary(path: str, content: bytes) -> tuple[Summary | None, list[str]]:
    try:
        data = tomllib.loads(content.decode('utf-8'))
    except (UnicodeDecodeError, tomllib.TOMLDecodeError) as error:
        return None, [f'{path}: not valid UTF-8 TOML ({error})']
    problems = [f'{path}: "{key}" is not a known field' for key in sorted(set(data) - SUMMARY_KEYS)]
    problems += [f'{path}: "{key}" is required' for key in sorted(SUMMARY_REQUIRED_KEYS - set(data))]
    summary_id = data.get('id')
    if not isinstance(summary_id, str) or not ID_PATTERN.fullmatch(summary_id) or len(summary_id) > ID_MAX_LENGTH:
        problems.append(f'{path}: id must be lowercase words joined by hyphens, at most {ID_MAX_LENGTH} characters')
    covers, cover_problems = check_id_list(data.get('covers', []), f'{path}: covers', None,
                                           required='covers' in data)
    replaces, replace_problems = check_id_list(data.get('replaces', []), f'{path}: replaces', summary_id,
                                               required=False)
    problems += cover_problems + replace_problems
    raw_areas = data.get('areas', [])
    areas: list[dict[str, dict[str, str]]] = []
    if not isinstance(raw_areas, list) or not 1 <= len(raw_areas) <= MAX_AREAS:
        problems.append(f'{path}: areas must list between 1 and {MAX_AREAS} areas ([[areas]] tables)')
        raw_areas = raw_areas[:MAX_AREAS] if isinstance(raw_areas, list) else []
    for index, item in enumerate(raw_areas, start=1):
        area, area_problems = check_area(item, f'{path}: areas[{index}]')
        problems += area_problems
        areas.append(area)
    if problems:
        return None, problems
    return Summary(summary_id, tuple(covers), tuple(replaces), tuple(areas), path), []


def collect_entries(files: Mapping[str, bytes]) -> tuple[list[Entry], dict[str, str]]:
    notes = collect_release_notes(files, {})
    return notes.entries, notes.replaced


def collect_release_notes(files: Mapping[str, bytes], summary_files: Mapping[str, bytes]) -> ReleaseNotes:
    """Validate fragments and release summaries together, reporting every problem at once."""
    entries, problems = parse_files(files, parse_fragment, FRAGMENT_DIR, 'entry-id')
    replaced, replacement_problems = collect_replacements(entries, 'entry')
    problems += duplicate_problems(entries, 'entry') + replacement_problems
    problems += legal_replacement_problems(entries, replaced)
    problems += consent_replacement_problems(entries, replaced)
    summaries, summary_problems = parse_files(summary_files, parse_summary, SUMMARY_DIR, 'summary-id')
    replaced_summaries, summary_replacement_problems = collect_replacements(summaries, 'summary')
    problems += summary_problems + duplicate_problems(summaries, 'summary') + summary_replacement_problems
    problems += coverage_problems(summaries, entries, replaced)
    if problems:
        raise ReleaseNotesError(problems)
    return ReleaseNotes(entries, replaced, summaries, replaced_summaries)


def parse_files(files: Mapping[str, bytes], parse: Callable[[str, bytes], tuple[Any, list[str]]],
                directory: str, placeholder: str) -> tuple[list[Any], list[str]]:
    problems: list[str] = []
    items: list[Any] = []
    for path in sorted(files):
        if not FILENAME_PATTERN.fullmatch(path.rsplit('/', 1)[-1]):
            problems.append(f'{path}: only lowercase "<{placeholder}>.toml" files belong in {directory}/')
            continue
        item, item_problems = parse(path, files[path])
        problems += item_problems
        if item is not None:
            items.append(item)
    return items, problems


def parse_fragments(files: Mapping[str, bytes]) -> tuple[list[Entry], list[str]]:
    return parse_files(files, parse_fragment, FRAGMENT_DIR, 'entry-id')


def duplicate_problems(items: list[Entry] | list[Summary], kind: str = 'entry') -> list[str]:
    first_path: dict[str, str] = {}
    problems: list[str] = []
    for item in items:
        if item.id in first_path:
            problems.append(f'duplicate {kind} ID "{item.id}" in {first_path[item.id]} and {item.path}')
        first_path.setdefault(item.id, item.path)
    return problems


def collect_replacements(items: list[Entry] | list[Summary], kind: str = 'entry') -> tuple[dict[str, str], list[str]]:
    """Map each replaced ID to its replacement; chains and double replacements are ambiguous."""
    problems: list[str] = []
    replaced: dict[str, str] = {}
    for item in items:
        for old in item.replaces:
            if old in replaced and replaced[old] != item.id:
                problems.append(f'{kind} ID "{old}" is replaced by both "{replaced[old]}" and "{item.id}" '
                                f'({item.path})')
            replaced.setdefault(old, item.id)
    replacing = {item.id for item in items if item.replaces}
    plural = 'entries' if kind == 'entry' else 'summaries'
    problems += [f'"{new}" replaces "{old}", which itself replaces other {plural}; '
                 f'list every replaced ID on the newest {kind} instead'
                 for old, new in replaced.items() if old in replacing]
    return dict(sorted(replaced.items())), problems


def legal_replacement_problems(entries: list[Entry], replaced: Mapping[str, str]) -> list[str]:
    """A legal notice may only be replaced by another legal notice, so it never silently disappears."""
    by_id = {entry.id: entry for entry in entries}
    return [f'{by_id[new].path}: replaces the legal notice "{old}" but is not a legal notice itself; '
            'a legal notice can only be replaced by another entry with legal = true'
            for old, new in replaced.items()
            if old in by_id and new in by_id and by_id[old].legal_document and not by_id[new].legal_document]


def consent_replacement_problems(entries: list[Entry], replaced: Mapping[str, str]) -> list[str]:
    """The consent page lists one notice per missed version, so a replacement must keep the version."""
    by_id = {entry.id: entry for entry in entries}
    return [f'{by_id[new].path}: replaces "{old}", which explains a consent version; the replacing entry '
            f'needs the same legal_document and consent_version = "{by_id[old].consent_version}"'
            for old, new in replaced.items()
            if old in by_id and new in by_id and by_id[old].consent_version
            and consent_marker(by_id[new]) != consent_marker(by_id[old])]


def consent_marker(entry: Entry) -> tuple[str, str] | None:
    if entry.legal_document is None or entry.consent_version is None:
        return None
    return entry.legal_document, entry.consent_version


def coverage_problems(summaries: list[Summary], entries: list[Entry], replaced: Mapping[str, str]) -> list[str]:
    """Summaries cover shipped entries only and never reuse an entry ID."""
    entry_ids = {entry.id for entry in entries}
    problems: list[str] = []
    for summary in summaries:
        if summary.id in entry_ids or summary.id in replaced:
            problems.append(f'{summary.path}: id "{summary.id}" is already used by a release-note entry')
        for covered in summary.covers:
            if covered in replaced:
                problems.append(f'{summary.path}: covers "{covered}", which "{replaced[covered]}" replaces; '
                                f'cover "{replaced[covered]}" instead')
            elif covered not in entry_ids:
                problems.append(f'{summary.path}: covers unknown entry ID "{covered}"')
    return problems


def working_tree_files(repo: Path, directory_name: str = FRAGMENT_DIR) -> dict[str, bytes]:
    directory = repo / directory_name
    if not directory.exists():
        return {}
    files: dict[str, bytes] = {}
    problems: list[str] = []
    for item in sorted(directory.iterdir()):
        relative = f'{directory_name}/{item.name}'
        if item.is_symlink() or not item.is_file():
            problems.append(f'{relative}: only regular {FILE_KINDS[directory_name]} files belong in {directory_name}/')
            continue
        files[relative] = item.read_bytes()
    if problems:
        raise ReleaseNotesError(problems)
    return files


def revision_objects(repo: Path, commit: str, directory: str) -> tuple[list[tuple[str, str]], list[str]]:
    listing = git(repo, 'ls-tree', '-z', '--full-tree', commit, '--', f'{directory}/')
    problems: list[str] = []
    objects: list[tuple[str, str]] = []
    for record in filter(None, listing.decode().split('\0')):
        meta, path = record.split('\t', 1)
        mode, kind, oid = meta.split()
        if kind != 'blob' or mode not in {'100644', '100755'}:
            problems.append(f'{path}: only regular {FILE_KINDS[directory]} files belong in {directory}/')
        else:
            objects.append((path, oid))
    return objects, problems


def revision_source(repo: Path, revision: str) -> Source:
    commit = git_text(repo, 'rev-parse', '--verify', '--end-of-options', f'{revision}^{{commit}}')
    tree = git_text(repo, 'rev-parse', f'{commit}^{{tree}}')
    objects, problems = revision_objects(repo, commit, FRAGMENT_DIR)
    summary_objects, summary_problems = revision_objects(repo, commit, SUMMARY_DIR)
    problems += summary_problems
    version_match = VERSION_LINE.findall(git(repo, 'show', f'{commit}:{VERSION_FILE}').decode())
    if len(version_match) != 1:
        problems.append(f'{VERSION_FILE} at {commit} must declare exactly one VERSION')
    if problems:
        raise ReleaseNotesError(problems)
    return Source(commit, tree, version_match[0], read_blobs(repo, objects), read_blobs(repo, summary_objects))


def read_blobs(repo: Path, objects: list[tuple[str, str]]) -> dict[str, bytes]:
    if not objects:
        return {}
    output = git(repo, 'cat-file', '--batch', input_bytes=''.join(f'{oid}\n' for _, oid in objects).encode())
    files: dict[str, bytes] = {}
    offset = 0
    for path, oid in objects:
        header_end = output.index(b'\n', offset)
        header_oid, _, size = output[offset:header_end].decode().split()
        if header_oid != oid:
            raise ReleaseNotesError([f'{path}: unexpected Git object while reading the revision'])
        start = header_end + 1
        files[path] = output[start:start + int(size)]
        offset = start + int(size) + 1
    return files


def canonical_json(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()


def assemble(source: Source) -> dict[str, Any]:
    notes = collect_release_notes(source.files, source.summary_files)
    shipped = [entry.as_manifest() for entry in sorted(notes.entries, key=lambda item: item.id)
               if entry.id not in notes.replaced]
    content: dict[str, Any] = {'entries': shipped, 'replaced': notes.replaced}
    summaries = [summary.as_manifest() for summary in sorted(notes.summaries, key=lambda item: item.id)
                 if summary.id not in notes.replaced_summaries]
    if summaries:
        # Optional (schema version 1 stays valid): omitted when there is no summary, so older
        # manifests and their content hashes are unchanged.
        content['summaries'] = summaries
    languages = set(LANGUAGES)
    for entry in shipped:
        languages.update(entry['text'])
    for summary in summaries:
        for area in summary['areas']:
            languages.update(area)
    return {
        'format': MANIFEST_FORMAT,
        'schema_version': SCHEMA_VERSION,
        'source': {'commit': source.commit, 'tree': source.tree, 'app_version': source.app_version},
        'languages': [code for code in TRANSLATION_LANGUAGES if code in languages],
        'content_sha256': hashlib.sha256(canonical_json(content)).hexdigest(),
        **content,
    }


def render(manifest: Mapping[str, Any]) -> bytes:
    return (json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode()


def build(repo: Path, revision: str) -> bytes:
    return render(assemble(revision_source(repo, revision)))


@dataclass(frozen=True)
class FragmentChanges:
    added: tuple[str, ...]
    modified: tuple[str, ...]
    deleted: tuple[str, ...]


def fragment_changes(repo: Path, base: str, head: str, directory: str = FRAGMENT_DIR) -> FragmentChanges:
    output = git_text(repo, 'diff', '--name-status', '--no-renames', base, head, '--', f'{directory}/')
    changes: dict[str, list[str]] = {'A': [], 'M': [], 'D': []}
    for line in filter(None, output.splitlines()):
        status, path = line.split('\t', 1)
        changes.setdefault(status[0], []).append(path)
    return FragmentChanges(tuple(changes['A']), tuple(changes['M'] + changes.get('T', [])), tuple(changes['D']))


def requires_note(title: str, body: str) -> bool | None:
    """True for a release-triggering title, False for internal ones, None if unclassifiable."""
    if REVERT_TITLE.match(title):
        return False
    match = TITLE_PATTERN.match(title)
    if match is None:
        return None
    breaking = bool(match['breaking']) or re.search(r'^BREAKING[ -]CHANGE:', body, re.MULTILINE) is not None
    return match['type'] in RELEASE_TYPES or breaking


def no_note_reason(body: str) -> str | None:
    match = NO_NOTE_MARKER.search(body)
    return None if match is None else match['reason']


def check_pull_request(title: str, body: str, changes: FragmentChanges,
                       replaced: Iterable[str], added_ids: Iterable[str]) -> tuple[list[str], list[str]]:
    """Return (problems, notices) for the PR's release-note declaration."""
    problems: list[str] = []
    notices: list[str] = []
    reason = no_note_reason(body)
    declared = bool(changes.added or changes.modified)
    if reason is not None and len(reason) < NO_NOTE_REASON_MIN_LENGTH:
        problems.append('The "Release note: none - <reason>" line needs a short reason '
                        f'(at least {NO_NOTE_REASON_MIN_LENGTH} characters).')
    if reason is not None and changes.added:
        problems.append('The PR adds a release-note fragment and also declares "Release note: none"; keep one.')
    reused = sorted(set(added_ids) & set(replaced))
    if reused:
        problems.append(f'Entry IDs are never reused; {", ".join(reused)} was already replaced by another entry.')
    required = requires_note(title, body)
    if required is None:
        notices.append('The PR title is not a Conventional Commit, so no release-note requirement applies; '
                       'a feat/fix/perf title needs a fragment or a no-note reason.')
    elif required and not declared and reason is None:
        problems.append(
            'This PR triggers a release (feat, fix, perf or breaking change) but adds no user-facing '
            f'release note. Add {FRAGMENT_DIR}/<entry-id>.toml in all seven languages, or add the line '
            '"Release note: none - <reason>" to the PR description. See docs/user-release-notes.md.')
    if changes.deleted:
        notices.append(f'Removed fragments (revert or withdrawal): {", ".join(changes.deleted)}')
    if declared:
        notices.append(f'Release-note fragments: {", ".join(changes.added + changes.modified)}')
    elif reason is not None:
        notices.append(f'No user-facing release note: {reason}')
    elif not required:
        notices.append('Internal change: no user-facing release note is required.')
    return problems, notices


@dataclass(frozen=True)
class LegalTextChanges:
    """Changed keys of the privacy policy and terms texts, per document, with the languages touched."""

    keys: Mapping[str, Mapping[str, tuple[str, ...]]]

    @property
    def documents(self) -> tuple[str, ...]:
        return tuple(document for document in LEGAL_DOCUMENTS if self.keys.get(document))

    def version_changed(self, document: str) -> bool:
        return f'legal.{document}.version' in self.keys.get(document, {})


def flatten_legal(value: object, prefix: str) -> dict[str, object]:
    if isinstance(value, dict):
        items = value.items()
    elif isinstance(value, list):
        items = enumerate(value)
    else:
        return {prefix: value}
    flat: dict[str, object] = {}
    for key, item in items:
        flat.update(flatten_legal(item, f'{prefix}.{key}'))
    return flat


def legal_texts(content: bytes | None, path: str) -> dict[str, dict[str, object]]:
    """The flattened ``legal.<document>`` keys of one locale file; an absent file has none."""
    if content is None:
        return {document: {} for document in LEGAL_DOCUMENTS}
    try:
        legal = json.loads(content.decode('utf-8')).get('legal', {})
    except (UnicodeDecodeError, ValueError, AttributeError) as error:
        raise ReleaseNotesError([f'{path}: not valid UTF-8 JSON ({error})']) from error
    return {document: flatten_legal(legal.get(document), f'legal.{document}') for document in LEGAL_DOCUMENTS}


def legal_section_object(content: bytes | None, document: str, section: str) -> dict[str, object] | None:
    """Return one raw ``legal.<document>.sections.<section>`` dict if present."""
    if content is None:
        return None
    try:
        value = json.loads(content.decode('utf-8')).get('legal', {}).get(document, {}).get('sections', {}).get(section)
    except (UnicodeDecodeError, ValueError, AttributeError):
        return None
    return value if isinstance(value, dict) else None


def _is_valid_language_name(value: object) -> bool:
    if not isinstance(value, str):
        return False
    if not value or value != value.strip() or len(value) > LANGUAGE_NAME_MAX_LENGTH:
        return False
    if len(value.split()) > LANGUAGE_NAME_MAX_WORDS:
        return False
    return all(character.isalpha() or character in " -'’" for character in value)


def _format_language_list(items: list[str], language: str) -> str:
    conjunction = LANGUAGE_LIST_CONJUNCTIONS.get(language)
    if not conjunction or not items:
        return ''
    if len(items) == 1:
        return items[0]
    return f'{", ".join(items[:-1])} {conjunction} {items[-1]}'


def _added_language_entries(before: list[str], after: list[str]) -> list[str] | None:
    """Return newly added items when ``before`` is preserved in order inside a longer ``after`` list."""
    if len(after) <= len(before) or len(set(after)) != len(after):
        return None
    added: list[str] = []
    index = 0
    for item in after:
        if index < len(before) and item == before[index]:
            index += 1
        else:
            added.append(item)
    return added if index == len(before) else None


def _exempt_language_versions_keys(before_raw: bytes | None, after_raw: bytes | None,
                                   document: str, language: str) -> set[str]:
    """Keys under ``languageVersions`` whose change only lists available languages."""
    before = legal_section_object(before_raw, document, 'languageVersions')
    after = legal_section_object(after_raw, document, 'languageVersions')
    if before is None or after is None:
        return set()
    prefix = f'legal.{document}.sections.languageVersions'
    # Exact verbatim split from a combined `content` string into `available` + `languages` + `content`.
    if (
        set(before) == {'title', 'content'}
        and set(after) == {'title', 'available', 'languages', 'content'}
        and before.get('title') == after.get('title')
        and isinstance(before.get('content'), str)
        and isinstance(after.get('available'), str)
        and '{{languages}}' in after['available']
        and isinstance(after.get('content'), str)
        and isinstance(after.get('languages'), list)
        and after['languages']
        and all(_is_valid_language_name(item) for item in after['languages'])
    ):
        formatted = _format_language_list(after['languages'], language)
        rendered = f"{after['available'].replace('{{languages}}', formatted)} {after['content']}"
        if formatted and rendered == before['content']:
            return {
                f'{prefix}.available',
                f'{prefix}.content',
                *(f'{prefix}.languages.{idx}' for idx in range(len(after['languages']))),
            }
    # Future PRs adding valid language names to the separated `languages` list only.
    old_langs, new_langs = before.get('languages'), after.get('languages')
    if (
        isinstance(old_langs, list)
        and isinstance(new_langs, list)
        and all(isinstance(item, str) for item in old_langs)
        and all(isinstance(item, str) for item in new_langs)
    ):
        added = _added_language_entries(old_langs, new_langs)
        if added and all(_is_valid_language_name(item) for item in added):
            return {f'{prefix}.languages.{idx}' for idx in range(max(len(old_langs), len(new_langs)))}
    return set()


def git_blob(repo: Path, revision: str, path: str) -> bytes | None:
    try:
        return git(repo, 'show', f'{revision}:{path}')
    except ReleaseNotesError:
        return None


def legal_text_changes(repo: Path, base: str, head: str) -> LegalTextChanges:
    """Compare ``legal.privacy.*`` and ``legal.terms.*`` of every ``home.json`` between two revisions."""
    output = git_text(repo, 'diff', '--name-only', '--no-renames', base, head, '--', 'frontend/src/i18n/locales/')
    languages: dict[str, dict[str, set[str]]] = {document: {} for document in LEGAL_DOCUMENTS}
    for path in filter(None, output.splitlines()):
        match = LEGAL_LOCALE_FILE.fullmatch(path)
        if match is None:
            continue
        before_raw, after_raw = git_blob(repo, base, path), git_blob(repo, head, path)
        before, after = legal_texts(before_raw, path), legal_texts(after_raw, path)
        for document in LEGAL_DOCUMENTS:
            exempt = _exempt_language_versions_keys(before_raw, after_raw, document, match['language'])
            for key in before[document].keys() | after[document].keys():
                if key not in exempt and before[document].get(key) != after[document].get(key):
                    languages[document].setdefault(key, set()).add(match['language'])
    return LegalTextChanges({
        document: {key: tuple(sorted(found)) for key, found in sorted(keys.items())}
        for document, keys in languages.items()})


def describe_legal_keys(keys: Mapping[str, tuple[str, ...]]) -> str:
    shown = [f'{key} ({", ".join(found)})' for key, found in list(keys.items())[:LEGAL_KEY_LIMIT]]
    more = len(keys) - len(shown)
    return ', '.join(shown) + (f' and {more} more' if more > 0 else '')


@dataclass(frozen=True)
class ConsentState:
    """Required documents, consent versions and German version stamps of accounts and legal pages."""

    required: frozenset[str]
    versions: Mapping[str, str]
    stamps: Mapping[str, object]


def consent_declarations(source: str) -> tuple[frozenset[str], dict[str, str]]:
    """Read ``REQUIRED_DOCUMENTS`` and ``CURRENT_VERSIONS`` of accounts/consent.py without importing it."""
    def document(node: ast.expr) -> str:
        if isinstance(node, ast.Attribute) and node.attr.startswith('DOCUMENT_'):
            name = node.attr.removeprefix('DOCUMENT_')
            return DOCUMENT_VALUES.get(name, name.lower())
        return str(ast.literal_eval(node))

    values: dict[str, ast.expr] = {}
    try:
        for node in ast.parse(source).body:
            if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value:
                values[node.target.id] = node.value
            elif isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
                values[node.targets[0].id] = node.value
        required = frozenset(document(item) for item in values['REQUIRED_DOCUMENTS'].elts)
        versions = values['CURRENT_VERSIONS']
        return required, {document(key): str(ast.literal_eval(value))
                          for key, value in zip(versions.keys, versions.values, strict=True)}
    except (SyntaxError, KeyError, AttributeError, ValueError) as error:
        raise ReleaseNotesError([f'{CONSENT_FILE}: cannot read REQUIRED_DOCUMENTS and CURRENT_VERSIONS '
                                 f'({error!r}); keep both as plain literals or adapt pr-check.']) from error


def stamp_date(stamp: object, document: str) -> str | None:
    """The date a German version stamp names; an absent stamp names none."""
    if stamp is None:
        return None
    match = STAMP_PATTERN.search(stamp) if isinstance(stamp, str) else None
    if match and match[2] in GERMAN_MONTHS:
        value = f'{match[3]}-{GERMAN_MONTHS.index(match[2]) + 1:02d}-{int(match[1]):02d}'
        if is_consent_version(value):
            return value
    raise ReleaseNotesError([f'{STAMP_LOCALE_FILE}: legal.{document}.version must name a date such as '
                             f'"Stand: 31. Januar 2027", not {stamp!r}'])


def consent_state(repo: Path, revision: str) -> ConsentState | None:
    source = git_blob(repo, revision, CONSENT_FILE)
    if source is None:
        return None
    required, versions = consent_declarations(source.decode('utf-8'))
    texts = legal_texts(git_blob(repo, revision, STAMP_LOCALE_FILE), STAMP_LOCALE_FILE)
    stamps = {document: texts[document].get(f'legal.{document}.version') for document in LEGAL_DOCUMENTS}
    return ConsentState(required, versions, stamps)


def declared_markers(repo: Path, revision: str) -> dict[str, tuple[str, str]]:
    """Consent markers per entry ID at a revision, read leniently like ``declared_ids``."""
    objects, _ = revision_objects(repo, revision, FRAGMENT_DIR)
    markers = {}
    for content in read_blobs(repo, objects).values():
        try:
            data = tomllib.loads(content.decode('utf-8'))
        except (UnicodeDecodeError, tomllib.TOMLDecodeError):
            continue
        if 'consent_version' in data:
            markers[str(data.get('id'))] = (str(data.get('legal_document')), str(data['consent_version']))
    return markers


@dataclass(frozen=True)
class ConsentCheck:
    problems: tuple[str, ...]
    silent: frozenset[str]
    """IDs of changed consent notices that announce nothing in What's New and belong to no new version."""


def stamp_and_version_problems(base: ConsentState, head: ConsentState, document: str,
                               marked: frozenset[tuple[str, str]]) -> list[str]:
    """A new stamp and a new consent version of a required document come together, with a notice."""
    stamp, version = stamp_date(head.stamps.get(document), document), head.versions.get(document)
    stamp_changed = stamp_date(base.stamps.get(document), document) != stamp
    version_changed = base.versions.get(document) != version
    if not (stamp_changed or version_changed):
        return []
    if not (stamp_changed and version_changed and stamp == version):
        return [f'The {LEGAL_DOCUMENT_LABELS[document]} version stamp legal.{document}.version and '
                f'CURRENT_VERSIONS[DOCUMENT_{document.upper()}] in {CONSENT_FILE} must change together to '
                f'the same date: the stamp names {stamp or "no date"}'
                f'{"" if stamp_changed else " (unchanged)"}, the consent version is {version}'
                f'{"" if version_changed else " (unchanged)"}. A new stamp always asks for renewed consent; '
                'a minor clarification keeps both (docs/user-release-notes.md, "Legal notices").']
    if (document, version) not in marked:
        return [f'CURRENT_VERSIONS[DOCUMENT_{document.upper()}] changed to {version}, so every user is asked '
                f'to accept the {LEGAL_DOCUMENT_LABELS[document]} again. Add or update a release note in '
                f'{FRAGMENT_DIR}/ with legal = true, legal_document = "{document}" and '
                f'consent_version = "{version}"; the consent page shows its text '
                '(docs/user-release-notes.md, "Legal notices").']
    return []


def marker_problems(entry: Entry, base: ConsentState, head: ConsentState) -> list[str]:
    """A newly marked notice needs the new consent version it names."""
    document, version = entry.legal_document, entry.consent_version
    if document not in head.required:
        return [f'{entry.path}: consent_version is set, but the {LEGAL_DOCUMENT_LABELS[document]} is not in '
                f'REQUIRED_DOCUMENTS ({CONSENT_FILE}), so no consent page asks for it; remove the field.']
    if base.versions.get(document) == version or head.versions.get(document) != version:
        return [f'{entry.path}: consent_version = "{version}" marks the entry as requiring consent, but this '
                f'PR introduces no {LEGAL_DOCUMENT_LABELS[document]} version of that date (CURRENT_VERSIONS is '
                f'{head.versions.get(document)}). A marked entry never appears in the What\'s New overview; '
                'remove the field for a change that keeps the version stamp.']
    return []


def check_consent(repo: Path, base: str, head: str, changed: Iterable[Entry]) -> ConsentCheck:
    """Compare what the PR changes, never the values already on the base."""
    before, after = consent_state(repo, base), consent_state(repo, head)
    if before is None or after is None:
        return ConsentCheck((), frozenset())
    changed = list(changed)
    markers = declared_markers(repo, base)
    marked = frozenset(marker for entry in changed if (marker := consent_marker(entry)))
    problems: list[str] = []
    for document in LEGAL_DOCUMENTS:
        if document in after.required:
            problems += stamp_and_version_problems(before, after, document, marked)
    silent = set()
    for entry in changed:
        marker = consent_marker(entry)
        if marker is None:
            continue
        carried = any(markers.get(old) == marker for old in (entry.id, *entry.replaces))
        if not carried:
            problems += marker_problems(entry, before, after)
        if carried and entry.legal_document in after.required:
            silent.add(entry.id)
    return ConsentCheck(tuple(problems), frozenset(silent))


def check_legal_changes(changes: LegalTextChanges, announced: Iterable[str],
                        reason: str | None) -> tuple[list[str], list[str]]:
    """Return (problems, notices): a changed legal text needs a legal release note for its document.

    ``announced`` holds the documents of the PR's added or updated ``legal = true`` fragments. Only a
    wording fix that keeps the version stamp may use ``Release note: none - <reason>`` instead.
    """
    problems: list[str] = []
    notices: list[str] = []
    announced = set(announced)
    for document in changes.documents:
        label = LEGAL_DOCUMENT_LABELS[document]
        keys = describe_legal_keys(changes.keys[document])
        if document in announced:
            notices.append(f'The {label} changed ({keys}) and a legal release note announces it.')
            continue
        fragment = (f'Add {FRAGMENT_DIR}/<entry-id>.toml in all seven languages with legal = true and '
                    f'legal_document = "{document}" (docs/user-release-notes.md, "Legal notices"), so every '
                    'existing user is told in the What\'s New overview.')
        if reason is None or changes.version_changed(document):
            exception = ('' if reason is None else ' A "Release note: none" line cannot replace it: the version '
                         f'stamp legal.{document}.version changed, so this is a content change.')
            problems.append(f'This PR changes the text of the {label} ({keys}) but adds or updates no release-note '
                            f'fragment for it. {fragment} Only a pure wording fix that changes no content and '
                            f'leaves legal.{document}.version unchanged may instead state '
                            f'"Release note: none - <reason>".{exception}')
        else:
            notices.append(f'Wording fix to the {label} ({keys}) without a legal release note: {reason}')
    return problems, notices


@dataclass(frozen=True)
class Base:
    """The revision whose notes count as shipped, and how it was determined."""

    revision: str
    origin: str


@dataclass(frozen=True)
class Unshipped:
    """Entries and summaries of a candidate revision that the base revision does not contain."""

    base: Base
    base_commit: str
    candidate_commit: str
    entries: tuple[Entry, ...]
    superseded: tuple[Entry, ...]
    summaries: tuple[Summary, ...]
    superseded_summaries: tuple[Summary, ...]


@dataclass(frozen=True)
class GateResult:
    problems: tuple[str, ...]
    notices: tuple[str, ...]


def fetch_url(url: str) -> bytes:
    """Read a small HTTPS response; the only network access of the editorial tooling."""
    if not url.startswith('https://'):
        raise ValueError('only https URLs are fetched')
    request = urllib.request.Request(url, headers={'Accept': 'application/json',
                                                   'User-Agent': 'openfarmplanner-release-notes'})
    with urllib.request.urlopen(request, timeout=FETCH_TIMEOUT_SECONDS) as response:  # noqa: S310
        return response.read(VERSION_RESPONSE_LIMIT + 1)


def production_version(url: str, fetch: Callable[[str], bytes]) -> str:
    """The application version production reports; any doubt stops the command."""
    try:
        raw = fetch(url)
    except (OSError, ValueError, http.client.HTTPException) as error:
        raise ReleaseNotesError([f'Cannot read the production version from {url} ({error}). Pass the live '
                                 'release tag explicitly with --base (for example --base v1.348.0).']) from error
    try:
        version = json.loads(raw[:VERSION_RESPONSE_LIMIT]).get('version')
    except (ValueError, AttributeError):
        version = None
    if len(raw) > VERSION_RESPONSE_LIMIT or not isinstance(version, str) or not STABLE_VERSION.fullmatch(version):
        raise ReleaseNotesError([f'{url} did not return a version such as {{"version": "1.2.3"}}; '
                                 'pass the live release tag explicitly with --base.'])
    return version


def production_base_tag(repo: Path, version: str) -> str:
    """The highest ``-hotfix.N`` tag of the version, otherwise its release tag (a hotfix keeps the version)."""
    hotfix = re.compile(rf'v{re.escape(version)}-hotfix\.(\d+)')
    hotfixes = [(int(match[1]), match[0]) for name in git_text(repo, 'tag', '--list', f'v{version}-hotfix.*').split()
                if (match := hotfix.fullmatch(name))]
    tag = max(hotfixes)[1] if hotfixes else f'v{version}'
    if not git_text(repo, 'tag', '--list', tag):
        raise ReleaseNotesError([f'Production runs {version} but the tag {tag} is not in this checkout. '
                                 'Fetch the tags (git fetch --tags origin) or pass --base explicitly.'])
    return tag


def resolve_base(repo: Path, explicit: str | None, url: str, fetch: Callable[[str], bytes]) -> Base:
    if explicit:
        return Base(explicit, 'explicit base')
    version = production_version(url, fetch)
    return Base(production_base_tag(repo, version), f'production reports {version}')


def declared_ids(files: Mapping[str, bytes]) -> set[str]:
    """IDs declared by the files of a revision, read leniently: old files may predate today's rules."""
    ids: set[str] = set()
    for path, content in files.items():
        try:
            declared = tomllib.loads(content.decode('utf-8')).get('id')
        except (UnicodeDecodeError, tomllib.TOMLDecodeError):
            declared = None
        ids.add(declared if isinstance(declared, str) else path.rsplit('/', 1)[-1].removesuffix('.toml'))
    return ids


def unshipped_between(candidate: Source, base: Source, base_info: Base) -> Unshipped:
    notes = collect_release_notes(candidate.files, candidate.summary_files)
    shipped = declared_ids(base.files) | declared_ids(base.summary_files)
    new_entries = [entry for entry in sorted(notes.entries, key=lambda item: item.id) if entry.id not in shipped]
    new_summaries = [summary for summary in sorted(notes.summaries, key=lambda item: item.id)
                     if summary.id not in shipped]
    return Unshipped(
        base_info, base.commit, candidate.commit,
        tuple(entry for entry in new_entries if entry.id not in notes.replaced),
        tuple(entry for entry in new_entries if entry.id in notes.replaced),
        tuple(summary for summary in new_summaries if summary.id not in notes.replaced_summaries),
        tuple(summary for summary in new_summaries if summary.id in notes.replaced_summaries))


def find_unshipped(repo: Path, revision: str, base: Base) -> Unshipped:
    return unshipped_between(revision_source(repo, revision), revision_source(repo, base.revision), base)


def user_visible(entries: Iterable[Entry]) -> list[Entry]:
    """Entries every account sees; moderator-only entries never belong in the grower overview."""
    return [entry for entry in entries if entry.audience is None]


def summary_relevant(entries: Iterable[Entry]) -> list[Entry]:
    """Visible entries a release summary has to account for.

    A legal notice is announced by the overview's own block, and a language-specific entry only
    concerns accounts using that language, so the summary neither needs to cover them nor do they
    count towards the number of entries that require a summary.
    """
    return [
        entry for entry in user_visible(entries)
        if entry.legal_document is None and not entry.languages
    ]


def gate_unshipped(unshipped: Unshipped) -> GateResult:
    """Release gate: a summary above three visible entries; highlights covered; the rest is a notice."""
    visible = summary_relevant(unshipped.entries)
    covered = {entry_id for summary in unshipped.summaries for entry_id in summary.covers}
    problems: list[str] = []
    notices: list[str] = []
    fix = ('Run the editorial release-note pass (release-deploy skill, section "Editorial release-note pass"): '
           'merge the entries into a short list and add a release summary in release-summaries/, '
           'merge that PR, then start the release again.')
    legal = [entry.id for entry in user_visible(unshipped.entries) if entry.legal_document]
    if legal:
        notices.append(f'Legal notices the overview announces on its own, no summary area needed: {", ".join(legal)}')
    language_specific = [entry.id for entry in user_visible(unshipped.entries) if entry.languages]
    if language_specific:
        notices.append(f'Language-specific entries excluded from the summary gate: {", ".join(language_specific)}')
    if len(visible) > SUMMARY_FREE_ENTRY_LIMIT and not unshipped.summaries:
        problems.append(f'{len(visible)} user-visible release-note entries are not in production '
                        f'(base {unshipped.base.revision}), more than {SUMMARY_FREE_ENTRY_LIMIT}, and no unshipped '
                        f'release summary exists. {fix} Uncovered entries: {", ".join(entry.id for entry in visible)}')
    if unshipped.summaries:
        uncovered = [entry.id for entry in visible if entry.highlight and entry.id not in covered]
        if uncovered:
            problems.append(f'Highlighted entries are not covered by the release summary: {", ".join(uncovered)}. '
                            f'Add them to "covers" of the summary (or replace it). {fix}')
        plain = [entry.id for entry in visible if not entry.highlight and entry.id not in covered]
        if plain:
            notices.append(f'Entries without highlight that the summary does not cover (allowed): {", ".join(plain)}')
    return GateResult(tuple(problems), tuple(notices))


def describe_unshipped(unshipped: Unshipped) -> str:
    lines = [f'Base: {unshipped.base.revision} at {unshipped.base_commit} ({unshipped.base.origin})',
             f'Candidate: {unshipped.candidate_commit}',
             f'Unshipped entries: {len(unshipped.entries)} '
             f'({len(user_visible(unshipped.entries))} visible to everyone, '
             f'{len([entry for entry in unshipped.entries if entry.legal_document])} legal, '
             f'{len([entry for entry in unshipped.entries if entry.languages])} language-specific), '
             f'unshipped summaries: {len(unshipped.summaries)}']
    for entry in unshipped.entries:
        flags = [entry.category, 'highlight' if entry.highlight else 'plain',
                 f'audience={entry.audience}' if entry.audience else 'everyone',
                 f'link={entry.link}' if entry.link else 'no link']
        if entry.languages:
            flags.append(f'languages={",".join(entry.languages)}')
        if entry.legal_document:
            flags.append(f'legal={entry.legal_document}')
        if entry.consent_version:
            flags.append(f'consent_version={entry.consent_version}')
        if entry.replaces:
            flags.append(f'replaces={",".join(entry.replaces)}')
        lines += [f'- {entry.id} [{"; ".join(flags)}] {entry.path}', f'    de: {entry.text["de"]["summary"]}']
    lines += [f'Hidden by newer unshipped entries: {entry.id} -> replaced ({entry.path})'
              for entry in unshipped.superseded]
    for summary in unshipped.summaries:
        lines.append(f'- summary {summary.id} covers {len(summary.covers)} entries {summary.path}')
    lines += [f'Hidden unshipped summary: {summary.id} ({summary.path})' for summary in unshipped.superseded_summaries]
    return '\n'.join(lines)


def unshipped_as_json(unshipped: Unshipped) -> dict[str, Any]:
    def entry_json(entry: Entry) -> dict[str, Any]:
        return {**entry.as_manifest(), 'path': entry.path}

    return {
        'base': {'revision': unshipped.base.revision, 'commit': unshipped.base_commit,
                 'origin': unshipped.base.origin},
        'candidate': unshipped.candidate_commit,
        'entries': [entry_json(entry) for entry in unshipped.entries],
        'superseded_entries': [entry_json(entry) for entry in unshipped.superseded],
        'summaries': [{**summary.as_manifest(), 'path': summary.path} for summary in unshipped.summaries],
        'superseded_summaries': [summary.id for summary in unshipped.superseded_summaries],
    }


def command_check(args: argparse.Namespace) -> None:
    repo = Path(args.repo)
    if args.revision:
        source = revision_source(repo, args.revision)
        files, summary_files = source.files, source.summary_files
    else:
        files, summary_files = working_tree_files(repo), working_tree_files(repo, SUMMARY_DIR)
    notes = collect_release_notes(files, summary_files)
    print(f'{len(notes.entries)} release-note fragment(s) valid; {len(notes.replaced)} replaced ID(s); '
          f'{len(notes.summaries)} release summary file(s) valid.')


def command_build(args: argparse.Namespace) -> None:
    content = build(Path(args.repo), args.revision)
    if args.output == '-':
        sys.stdout.buffer.write(content)
        return
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(content)
    manifest = json.loads(content)
    print(f'Wrote {output}: {len(manifest["entries"])} entries from {manifest["source"]["commit"]}.')


def command_pr_check(args: argparse.Namespace) -> None:
    repo = Path(args.repo)
    title = os.environ.get('PR_TITLE', '') if args.title is None else args.title
    body = os.environ.get('PR_BODY', '') if args.body is None else args.body
    changes = fragment_changes(repo, args.base, args.head)
    summary_changes = fragment_changes(repo, args.base, args.head, SUMMARY_DIR)
    source = revision_source(repo, args.head)
    notes = collect_release_notes(source.files, source.summary_files)
    added_ids = [item.id for item in [*notes.entries, *notes.summaries]
                 if item.path in changes.added + summary_changes.added]
    replaced = [*notes.replaced, *notes.replaced_summaries]
    problems, notices = check_pull_request(title, body, changes, replaced, added_ids)
    changed = [entry for entry in notes.entries if entry.path in changes.added + changes.modified]
    consent = check_consent(repo, args.base, args.head, changed)
    problems += consent.problems
    announced = {entry.legal_document for entry in changed
                 if entry.legal_document and entry.id not in consent.silent}
    legal_problems, legal_notices = check_legal_changes(
        legal_text_changes(repo, args.base, args.head), announced, no_note_reason(body))
    problems += legal_problems
    notices += legal_notices
    for notice in notices:
        print(notice)
    if problems:
        raise ReleaseNotesError(problems)


def selected_unshipped(args: argparse.Namespace) -> Unshipped:
    repo = Path(args.repo)
    base = resolve_base(repo, args.base, args.production_url, fetch_url)
    return find_unshipped(repo, args.revision, base)


def command_unshipped(args: argparse.Namespace) -> None:
    unshipped = selected_unshipped(args)
    if args.json:
        print(json.dumps(unshipped_as_json(unshipped), ensure_ascii=False, indent=2, sort_keys=True))
    else:
        print(describe_unshipped(unshipped))


def command_release_gate(args: argparse.Namespace) -> None:
    unshipped = selected_unshipped(args)
    result = gate_unshipped(unshipped)
    print(f'Release-note gate: base {unshipped.base.revision} ({unshipped.base.origin}), '
          f'{len(unshipped.entries)} unshipped entries, {len(unshipped.summaries)} unshipped summaries.')
    for notice in result.notices:
        print(notice)
    if result.problems:
        raise ReleaseNotesError(list(result.problems))
    print('Release-note gate passed.')


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    root.add_argument('--repo', default='.', help='repository checkout (default: current directory)')
    commands = root.add_subparsers(dest='command', required=True)
    check = commands.add_parser('check', help='validate fragments in the working tree or a revision')
    check.add_argument('--revision', help='validate this Git revision instead of the working tree')
    check.set_defaults(handler=command_check)
    build_command = commands.add_parser('build', help='assemble the manifest of an exact Git revision')
    build_command.add_argument('--revision', default='HEAD')
    build_command.add_argument('--output', required=True, help='manifest path, or - for stdout')
    build_command.set_defaults(handler=command_build)
    pr_check = commands.add_parser('pr-check', help="check a PR's release-note declaration")
    pr_check.add_argument('--base', required=True)
    pr_check.add_argument('--head', default='HEAD')
    pr_check.add_argument('--title', help='PR title (default: $PR_TITLE)')
    pr_check.add_argument('--body', help='PR description (default: $PR_BODY)')
    pr_check.set_defaults(handler=command_pr_check)
    for name, handler, text in (
            ('unshipped', command_unshipped, 'list the entries and summaries that production does not have yet'),
            ('release-gate', command_release_gate, 'fail when the unshipped notes need an editorial summary')):
        command = commands.add_parser(name, help=text)
        command.add_argument('--revision', default='HEAD', help='candidate revision (default: HEAD)')
        command.add_argument('--base', help='explicit base revision; default: the tag of the version production '
                                            'reports, including its highest -hotfix.N tag')
        command.add_argument('--production-url', default=PRODUCTION_VERSION_URL, help=argparse.SUPPRESS)
        if name == 'unshipped':
            command.add_argument('--json', action='store_true', help='machine-readable output')
        command.set_defaults(handler=handler)
    return root


def printable(problem: str) -> str:
    """Escape line breaks so file names or keys from a PR cannot inject workflow commands."""
    return problem.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        args.handler(args)
    except ReleaseNotesError as error:
        prefix = '::error::' if os.environ.get('GITHUB_ACTIONS') == 'true' else 'error: '
        for problem in error.problems:
            print(f'{prefix}{printable(problem)}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
