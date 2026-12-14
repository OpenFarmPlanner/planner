"""Validate and assemble localized user-facing release notes from per-change fragments.

Fragments live in ``release-notes/*.toml``; the manifest is assembled from the
exact Git revision it describes. Rules and contract: docs/user-release-notes.md.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tomllib
import unicodedata
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

FRAGMENT_DIR = 'release-notes'
LANGUAGES = ('de', 'en', 'fr', 'es', 'it', 'pt', 'nl')
CATEGORIES = ('new', 'improved', 'fixed')
MANIFEST_FORMAT = 'openfarmplanner.user-release-notes'
SCHEMA_VERSION = 1
ID_PATTERN = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*')
ID_MAX_LENGTH = 80
FILENAME_PATTERN = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*\.toml')
TITLE_MAX_LENGTH = 80
SUMMARY_MAX_LENGTH = 160
DETAILS_MAX_LENGTH = 1200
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
FRAGMENT_KEYS = {'id', 'category', 'highlight', 'link', 'replaces', 'text'}
REQUIRED_KEYS = {'id', 'category', 'highlight', 'text'}
TEXT_KEYS = {'title', 'summary', 'details'}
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

    def as_manifest(self) -> dict[str, Any]:
        return {
            'id': self.id,
            'category': self.category,
            'highlight': self.highlight,
            'link': self.link,
            'replaces': list(self.replaces),
            'text': {language: dict(self.text[language]) for language in LANGUAGES},
        }


@dataclass(frozen=True)
class Source:
    commit: str
    tree: str
    app_version: str
    files: Mapping[str, bytes]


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
                for language in sorted(set(data) - set(LANGUAGES))]
    text: dict[str, dict[str, str | None]] = {}
    for language in LANGUAGES:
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
                 tuple(sorted(replaces)), text, path), []


def collect_entries(files: Mapping[str, bytes]) -> tuple[list[Entry], dict[str, str]]:
    entries, problems = parse_fragments(files)
    replaced, replacement_problems = collect_replacements(entries)
    problems += duplicate_problems(entries) + replacement_problems
    if problems:
        raise ReleaseNotesError(problems)
    return entries, replaced


def parse_fragments(files: Mapping[str, bytes]) -> tuple[list[Entry], list[str]]:
    problems: list[str] = []
    entries: list[Entry] = []
    for path in sorted(files):
        if not FILENAME_PATTERN.fullmatch(path.rsplit('/', 1)[-1]):
            problems.append(f'{path}: only lowercase "<entry-id>.toml" fragment files belong in {FRAGMENT_DIR}/')
            continue
        entry, entry_problems = parse_fragment(path, files[path])
        problems += entry_problems
        if entry is not None:
            entries.append(entry)
    return entries, problems


def duplicate_problems(entries: list[Entry]) -> list[str]:
    first_path: dict[str, str] = {}
    problems: list[str] = []
    for entry in entries:
        if entry.id in first_path:
            problems.append(f'duplicate entry ID "{entry.id}" in {first_path[entry.id]} and {entry.path}')
        first_path.setdefault(entry.id, entry.path)
    return problems


def collect_replacements(entries: list[Entry]) -> tuple[dict[str, str], list[str]]:
    """Map each replaced ID to its replacing entry; chains and double replacements are ambiguous."""
    problems: list[str] = []
    replaced: dict[str, str] = {}
    for entry in entries:
        for old in entry.replaces:
            if old in replaced and replaced[old] != entry.id:
                problems.append(f'entry ID "{old}" is replaced by both "{replaced[old]}" and "{entry.id}"')
            replaced.setdefault(old, entry.id)
    replacing = {entry.id for entry in entries if entry.replaces}
    problems += [f'"{new}" replaces "{old}", which itself replaces other entries; '
                 'list every replaced ID on the newest entry instead'
                 for old, new in replaced.items() if old in replacing]
    return dict(sorted(replaced.items())), problems


def working_tree_files(repo: Path) -> dict[str, bytes]:
    directory = repo / FRAGMENT_DIR
    if not directory.exists():
        return {}
    files: dict[str, bytes] = {}
    problems: list[str] = []
    for item in sorted(directory.iterdir()):
        relative = f'{FRAGMENT_DIR}/{item.name}'
        if item.is_symlink() or not item.is_file():
            problems.append(f'{relative}: only regular fragment files belong in {FRAGMENT_DIR}/')
            continue
        files[relative] = item.read_bytes()
    if problems:
        raise ReleaseNotesError(problems)
    return files


def revision_source(repo: Path, revision: str) -> Source:
    commit = git_text(repo, 'rev-parse', '--verify', '--end-of-options', f'{revision}^{{commit}}')
    tree = git_text(repo, 'rev-parse', f'{commit}^{{tree}}')
    listing = git(repo, 'ls-tree', '-z', '--full-tree', commit, '--', f'{FRAGMENT_DIR}/')
    problems: list[str] = []
    objects: list[tuple[str, str]] = []
    for record in filter(None, listing.decode().split('\0')):
        meta, path = record.split('\t', 1)
        mode, kind, oid = meta.split()
        if kind != 'blob' or mode not in {'100644', '100755'}:
            problems.append(f'{path}: only regular fragment files belong in {FRAGMENT_DIR}/')
        else:
            objects.append((path, oid))
    version_match = VERSION_LINE.findall(git(repo, 'show', f'{commit}:{VERSION_FILE}').decode())
    if len(version_match) != 1:
        problems.append(f'{VERSION_FILE} at {commit} must declare exactly one VERSION')
    if problems:
        raise ReleaseNotesError(problems)
    return Source(commit, tree, version_match[0], read_blobs(repo, objects))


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
    entries, replaced = collect_entries(source.files)
    shipped = [entry.as_manifest() for entry in sorted(entries, key=lambda item: item.id)
               if entry.id not in replaced]
    content = {'entries': shipped, 'replaced': replaced}
    return {
        'format': MANIFEST_FORMAT,
        'schema_version': SCHEMA_VERSION,
        'source': {'commit': source.commit, 'tree': source.tree, 'app_version': source.app_version},
        'languages': list(LANGUAGES),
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


def fragment_changes(repo: Path, base: str, head: str) -> FragmentChanges:
    output = git_text(repo, 'diff', '--name-status', '--no-renames', base, head, '--', f'{FRAGMENT_DIR}/')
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


def command_check(args: argparse.Namespace) -> None:
    repo = Path(args.repo)
    files = revision_source(repo, args.revision).files if args.revision else working_tree_files(repo)
    entries, replaced = collect_entries(files)
    print(f'{len(entries)} release-note fragment(s) valid; {len(replaced)} replaced ID(s).')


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
    entries, replaced = collect_entries(revision_source(repo, args.head).files)
    added_ids = [entry.id for entry in entries if entry.path in changes.added]
    problems, notices = check_pull_request(title, body, changes, replaced, added_ids)
    for notice in notices:
        print(notice)
    if problems:
        raise ReleaseNotesError(problems)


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
