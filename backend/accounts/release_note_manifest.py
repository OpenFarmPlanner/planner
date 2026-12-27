"""Strict consumer-side validation of the user release-notes manifest (schema v1).

The producer is ``scripts/release_notes.py`` (docs/user-release-notes.md). The
app re-validates every field it stores because an activated manifest is
operator input: text must stay plain, links must stay inside the app and the
content hash must match the entries and release summaries exactly.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any

MANIFEST_FORMAT = 'openfarmplanner.user-release-notes'
SUPPORTED_SCHEMA_VERSION = 1
LANGUAGES = ('de', 'en', 'fr', 'es', 'it', 'pt', 'nl')
# Older publications have no Swedish text. Preserve their content and validation rules.
TRANSLATION_LANGUAGES = (*LANGUAGES, 'sv')
CATEGORIES = ('new', 'improved', 'fixed')
MAX_MANIFEST_BYTES = 5 * 1024 * 1024
MAX_ENTRIES = 5000
MAX_SUMMARIES = 1000
MAX_AREAS = 5
AREA_LABEL_MAX_LENGTH = 40
AREA_TEXT_MAX_LENGTH = 160
AUDIENCES = ('moderators',)
LEGAL_DOCUMENTS = ('privacy', 'terms')
ID_PATTERN = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*')
ID_MAX_LENGTH = 80
SHA1_PATTERN = re.compile(r'[0-9a-f]{40}')
SHA256_PATTERN = re.compile(r'[0-9a-f]{64}')
VERSION_PATTERN = re.compile(r'\d+\.\d+\.\d+')
CONSENT_VERSION_PATTERN = re.compile(r'\d{4}-\d{2}-\d{2}')
TITLE_MAX_LENGTH = 80
SUMMARY_MAX_LENGTH = 160
DETAILS_MAX_LENGTH = 1200
LINK_MAX_LENGTH = 500
SEGMENT = r'[A-Za-z0-9_~-][A-Za-z0-9._~-]*'
LINK_PATTERN = re.compile(rf'/app(?:/{SEGMENT})*/?(?:\?[A-Za-z0-9._~=&-]*)?(?:#[A-Za-z0-9._~-]*)?')
UNSAFE_TEXT = (
    re.compile(r'[<>`]'),
    re.compile(r'\]\('),
    re.compile(r'\{\{|\}\}'),
    re.compile(r'&#?[A-Za-z0-9]+;'),
    re.compile(r'://'),
    re.compile(r'(?i)\b(?:javascript|data|vbscript):'),
)
FORBIDDEN_CATEGORIES = {'Cc', 'Cf', 'Co', 'Cs', 'Zl', 'Zp'}


class ManifestError(ValueError):
    """Raised with every problem found in a manifest."""

    def __init__(self, problems: list[str]) -> None:
        super().__init__('; '.join(problems))
        self.problems = problems


@dataclass(frozen=True)
class ManifestEntry:
    id: str
    category: str
    highlight: bool
    link: str
    text: dict[str, dict[str, str | None]]
    audience: str = ''
    legal_document: str = ''
    consent_version: str = ''
    languages: tuple[str, ...] = ()


@dataclass(frozen=True)
class ManifestSummary:
    """A release summary: ordered areas, each a label and one sentence per language."""

    id: str
    covers: tuple[str, ...]
    replaces: tuple[str, ...]
    areas: tuple[dict[str, dict[str, str]], ...]


@dataclass(frozen=True)
class Manifest:
    commit: str
    tree: str
    app_version: str
    content_sha256: str
    entries: tuple[ManifestEntry, ...]
    replaced: dict[str, str]
    summaries: tuple[ManifestSummary, ...] = ()


def is_entry_id(value: object) -> bool:
    return (
        isinstance(value, str) and len(value) <= ID_MAX_LENGTH and bool(ID_PATTERN.fullmatch(value))
    )


def _text_problems(value: object, where: str, *, multiline: bool, max_length: int) -> list[str]:
    if not isinstance(value, str) or not value.strip():
        return [f'{where} must be a non-empty string']
    checks = (
        (value != value.strip(), 'has surrounding whitespace'),
        (unicodedata.normalize('NFC', value) != value, 'is not NFC-normalized'),
        (len(value) > max_length, f'exceeds {max_length} characters'),
        (not multiline and '\n' in value, 'must be a single line'),
        (
            any(unicodedata.category(char) in FORBIDDEN_CATEGORIES for char in set(value) - {'\n'}),
            'contains control or formatting characters',
        ),
        (
            any(pattern.search(value) for pattern in UNSAFE_TEXT),
            'contains markup, URLs or script text',
        ),
    )
    return [f'{where} {message}' for failed, message in checks if failed]


def _entry_text(data: object, where: str) -> tuple[dict[str, dict[str, str | None]], list[str]]:
    if not isinstance(data, Mapping):
        return {}, [f'{where}.text must be an object']
    problems: list[str] = []
    text: dict[str, dict[str, str | None]] = {}
    for language in TRANSLATION_LANGUAGES:
        if language not in LANGUAGES and language not in data:
            continue
        values = data.get(language)
        place = f'{where}.text.{language}'
        if not isinstance(values, Mapping):
            problems.append(f'{place} is missing')
            continue
        title, summary, details = values.get('title'), values.get('summary'), values.get('details')
        if title is not None:
            problems += _text_problems(
                title, f'{place}.title', multiline=False, max_length=TITLE_MAX_LENGTH
            )
        problems += _text_problems(
            summary, f'{place}.summary', multiline=False, max_length=SUMMARY_MAX_LENGTH
        )
        if details is not None:
            problems += _text_problems(
                details, f'{place}.details', multiline=True, max_length=DETAILS_MAX_LENGTH
            )
        entry_text: dict[str, str | None] = {'summary': summary, 'details': details}
        if title is not None:
            entry_text['title'] = title
        text[language] = entry_text
    with_title = {language for language, values in text.items() if 'title' in values}
    if with_title and with_title != set(text):
        problems.append(f'{where}.text: title must be given in every language or in none')
    return text, problems


def _legal_document(data: Mapping[str, Any], where: str) -> tuple[str, list[str]]:
    """``legal`` and ``legal_document`` go together: both absent, or true and a known document."""
    legal, document = data.get('legal'), data.get('legal_document')
    if legal is None and document is None:
        return '', []
    if legal is True and document in LEGAL_DOCUMENTS:
        return document, []
    return '', [
        f'{where}: legal must be true together with legal_document {" or ".join(LEGAL_DOCUMENTS)}'
    ]


def is_consent_version(value: object) -> bool:
    if not isinstance(value, str) or not CONSENT_VERSION_PATTERN.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def _consent_version(data: Mapping[str, Any], where: str) -> tuple[str, list[str]]:
    """Optional, only on a legal notice: the document version it asks consent for."""
    version = data.get('consent_version')
    if version is None:
        return '', []
    if data.get('legal') is True and is_consent_version(version):
        return version, []
    return '', [f'{where}: consent_version must be a YYYY-MM-DD date on a legal notice']


def _entry_languages(data: Mapping[str, Any], where: str) -> tuple[tuple[str, ...], list[str]]:
    """Optional base language codes limiting the overview and unread count to matching accounts."""
    if 'languages' not in data:
        return (), []
    raw = data['languages']
    if not isinstance(raw, list) or not raw or not all(isinstance(item, str) for item in raw):
        return (), [f'{where}.languages must be a non-empty list of supported language codes']
    if any(item not in TRANSLATION_LANGUAGES for item in raw) or len(set(raw)) != len(raw):
        return (), [f'{where}.languages must list distinct supported language codes']
    return tuple(sorted(raw)), []


def _entry(data: object, index: int) -> tuple[ManifestEntry | None, list[str]]:
    where = f'entries[{index}]'
    if not isinstance(data, Mapping):
        return None, [f'{where} must be an object']
    problems: list[str] = []
    if not is_entry_id(data.get('id')):
        problems.append(f'{where}.id is not a valid entry ID')
    if data.get('category') not in CATEGORIES:
        problems.append(f'{where}.category must be one of {", ".join(CATEGORIES)}')
    if not isinstance(data.get('highlight'), bool):
        problems.append(f'{where}.highlight must be a boolean')
    link = data.get('link')
    if link is not None and not (
        isinstance(link, str) and len(link) <= LINK_MAX_LENGTH and LINK_PATTERN.fullmatch(link)
    ):
        problems.append(f'{where}.link must be an application path under /app/')
    replaces = data.get('replaces')
    if not isinstance(replaces, list) or not all(is_entry_id(item) for item in replaces):
        problems.append(f'{where}.replaces must be a list of entry IDs')
    audience = data.get('audience')
    if audience is not None and audience not in AUDIENCES:
        problems.append(f'{where}.audience must be one of {", ".join(AUDIENCES)} or absent')
    languages, language_problems = _entry_languages(data, where)
    problems += language_problems
    legal_document, legal_problems = _legal_document(data, where)
    problems += legal_problems
    consent_version, consent_problems = _consent_version(data, where)
    problems += consent_problems
    if legal_document and (audience or languages):
        problems.append(f'{where}: a legal notice must be visible to everyone')
    text, text_problems = _entry_text(data.get('text'), where)
    problems += text_problems
    if problems:
        return None, problems
    return ManifestEntry(
        data['id'], data['category'], data['highlight'], link or '', text, audience or '',
        legal_document, consent_version, languages,
    ), []


def _is_id_list(value: object) -> bool:
    return (
        isinstance(value, list)
        and all(is_entry_id(item) for item in value)
        and len(set(value)) == len(value)
    )


def _area(data: object, where: str) -> tuple[dict[str, dict[str, str]], list[str]]:
    if not isinstance(data, Mapping):
        return {}, [f'{where} must be an object']
    problems: list[str] = []
    area: dict[str, dict[str, str]] = {}
    for language in TRANSLATION_LANGUAGES:
        if language not in LANGUAGES and language not in data:
            continue
        values = data.get(language)
        place = f'{where}.{language}'
        if not isinstance(values, Mapping):
            problems.append(f'{place} is missing')
            continue
        label, text = values.get('label'), values.get('text')
        problems += _text_problems(
            label, f'{place}.label', multiline=False, max_length=AREA_LABEL_MAX_LENGTH
        )
        problems += _text_problems(
            text, f'{place}.text', multiline=False, max_length=AREA_TEXT_MAX_LENGTH
        )
        area[language] = {'label': label, 'text': text}
    return area, problems


def _summary(
    data: object, index: int, entry_ids: set[str]
) -> tuple[ManifestSummary | None, list[str]]:
    where = f'summaries[{index}]'
    if not isinstance(data, Mapping):
        return None, [f'{where} must be an object']
    problems: list[str] = []
    if not is_entry_id(data.get('id')):
        problems.append(f'{where}.id is not a valid summary ID')
    covers = data.get('covers')
    if not _is_id_list(covers) or not covers:
        problems.append(f'{where}.covers must be a non-empty list of distinct entry IDs')
    elif not set(covers) <= entry_ids:
        problems.append(f'{where}.covers names entries that are not in the manifest')
    replaces = data.get('replaces')
    if not _is_id_list(replaces) or data.get('id') in replaces:
        problems.append(f'{where}.replaces must be a list of other summary IDs')
    raw_areas = data.get('areas')
    areas: list[dict[str, dict[str, str]]] = []
    if not isinstance(raw_areas, list) or not 1 <= len(raw_areas) <= MAX_AREAS:
        problems.append(f'{where}.areas must list between 1 and {MAX_AREAS} areas')
        raw_areas = []
    for area_index, item in enumerate(raw_areas):
        area, area_problems = _area(item, f'{where}.areas[{area_index}]')
        problems += area_problems
        areas.append(area)
    if problems:
        return None, problems
    return ManifestSummary(data['id'], tuple(covers), tuple(replaces), tuple(areas)), []


def _summaries(data: object, entry_ids: set[str]) -> tuple[list[ManifestSummary], list[str]]:
    if not isinstance(data, list) or len(data) > MAX_SUMMARIES:
        return [], [f'summaries must be a list of at most {MAX_SUMMARIES} summaries']
    problems: list[str] = []
    summaries: list[ManifestSummary] = []
    for index, item in enumerate(data):
        summary, summary_problems = _summary(item, index, entry_ids)
        problems += summary_problems
        if summary:
            summaries.append(summary)
    ids = {summary.id for summary in summaries}
    if len(ids) != len(summaries):
        problems.append('summaries contain duplicate IDs')
    if any(old in ids for summary in summaries for old in summary.replaces):
        problems.append('summaries replace a summary that is still in the manifest')
    return summaries, problems


def _source(data: object) -> tuple[tuple[str, str, str], list[str]]:
    if not isinstance(data, Mapping):
        return ('', '', ''), ['source must be an object']
    commit, tree, version = data.get('commit'), data.get('tree'), data.get('app_version')
    problems = [
        message
        for failed, message in (
            (
                not (isinstance(commit, str) and SHA1_PATTERN.fullmatch(commit)),
                'source.commit must be a full SHA',
            ),
            (
                not (isinstance(tree, str) and SHA1_PATTERN.fullmatch(tree)),
                'source.tree must be a full SHA',
            ),
            (
                not (isinstance(version, str) and VERSION_PATTERN.fullmatch(version)),
                'source.app_version must be X.Y.Z',
            ),
        )
        if failed
    ]
    return (str(commit), str(tree), str(version)), problems


def _header_problems(data: Mapping[str, Any]) -> list[str]:
    problems: list[str] = []
    if data.get('format') != MANIFEST_FORMAT:
        problems.append(f'format must be {MANIFEST_FORMAT}')
    version = data.get('schema_version')
    if (
        not isinstance(version, int)
        or isinstance(version, bool)
        or version != SUPPORTED_SCHEMA_VERSION
    ):
        problems.append(
            f'schema_version {version!r} is not supported (expected {SUPPORTED_SCHEMA_VERSION})'
        )
    languages = data.get('languages')
    if not isinstance(languages, list) or not set(LANGUAGES) <= set(languages):
        problems.append(f'languages must include {", ".join(LANGUAGES)}')
    if not (
        isinstance(data.get('content_sha256'), str)
        and SHA256_PATTERN.fullmatch(data['content_sha256'])
    ):
        problems.append('content_sha256 must be a SHA-256 hex digest')
    return problems


def _replaced(data: object, ids: set[str]) -> tuple[dict[str, str], list[str]]:
    if not isinstance(data, Mapping):
        return {}, ['replaced must be an object']
    problems = [
        f'replaced.{old} is invalid'
        for old, new in data.items()
        if not is_entry_id(old) or new not in ids or old in ids
    ]
    return dict(data), problems


def content_digest(entries: object, replaced: object, summaries: object = None) -> str:
    """SHA-256 of the canonical content; ``summaries`` counts only when the manifest has them."""
    content = {'entries': entries, 'replaced': replaced}
    if summaries is not None:
        content['summaries'] = summaries
    canonical = json.dumps(
        content,
        ensure_ascii=False,
        sort_keys=True,
        separators=(',', ':'),
    )
    return hashlib.sha256(canonical.encode()).hexdigest()


def _optional_summaries(
    data: Mapping[str, Any], entry_ids: set[str]
) -> tuple[list[ManifestSummary], list[str]]:
    if 'summaries' not in data:
        return [], []
    return _summaries(data['summaries'], entry_ids)


def _digest(data: Mapping[str, Any], raw_entries: object) -> str:
    return content_digest(raw_entries, data.get('replaced'), data.get('summaries'))


def parse_manifest(raw: bytes) -> Manifest:
    """Return the validated manifest or raise ``ManifestError`` listing every problem."""
    if len(raw) > MAX_MANIFEST_BYTES:
        raise ManifestError([f'manifest exceeds {MAX_MANIFEST_BYTES} bytes'])
    try:
        data = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ManifestError([f'manifest is not valid UTF-8 JSON ({error})']) from error
    if not isinstance(data, dict):
        raise ManifestError(['manifest must be a JSON object'])
    problems = _header_problems(data)
    (commit, tree, version), source_problems = _source(data.get('source'))
    problems += source_problems
    raw_entries = data.get('entries')
    entries: list[ManifestEntry] = []
    if not isinstance(raw_entries, list) or len(raw_entries) > MAX_ENTRIES:
        problems.append(f'entries must be a list of at most {MAX_ENTRIES} entries')
        raw_entries = []
    for index, item in enumerate(raw_entries):
        entry, entry_problems = _entry(item, index)
        problems += entry_problems
        if entry:
            entries.append(entry)
    ids = [entry.id for entry in entries]
    if len(set(ids)) != len(ids):
        problems.append('entries contain duplicate IDs')
    replaced, replaced_problems = _replaced(data.get('replaced'), set(ids))
    problems += replaced_problems
    summaries, summary_problems = _optional_summaries(data, set(ids))
    problems += summary_problems
    if not problems and _digest(data, raw_entries) != data['content_sha256']:
        problems.append('content_sha256 does not match the entries and summaries')
    if problems:
        raise ManifestError(problems)
    return Manifest(
        commit,
        tree,
        version,
        data['content_sha256'],
        tuple(entries),
        replaced,
        tuple(summaries),
    )
