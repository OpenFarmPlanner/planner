import { formatIsoDate } from './isoDate';

/**
 * Names of files the app generates for download. The application-owned words
 * come from `common:downloadFilenames.*` in the active UI language at the
 * moment of the download; extensions, dates and user-provided parts stay as
 * they are (docs/i18n.md, #1185).
 */
export type DownloadFilenameKey =
  | 'cropTemplate'
  | 'cropExport'
  | 'crop'
  | 'unknown'
  | 'projectExport'
  | 'project'
  | 'accountDataExport';

type FilenameT = (key: string) => string;

// Characters no common file system or browser accepts in a file name;
// control characters are dropped separately.
const UNSAFE_CHARACTERS = /[\\/:*?"<>|]+/g;

const withoutControlCharacters = (value: string): string => (
  Array.from(value).filter((character) => character.charCodeAt(0) >= 0x20).join('')
);

/**
 * The translated word(s) for `key`, made safe for a file name. Accents are
 * removed: Chromium replaces a blob download name with non-ASCII letters by
 * "download" (#1185).
 */
export function downloadFilenameWord(t: FilenameT, key: DownloadFilenameKey): string {
  return sanitizeWord(t(`common:downloadFilenames.${key}`));
}

function sanitizeWord(word: string) {
  return withoutControlCharacters(word)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(UNSAFE_CHARACTERS, '_')
    .replace(/\s+/g, '_');
}

/** `<translated stem>[_<part>…].<extension>`; empty parts are dropped. */
export function buildDownloadFilename(
  t: FilenameT,
  key: DownloadFilenameKey,
  extension: string,
  parts: readonly string[] = [],
): string {
  return buildLocalizedDownloadFilename(t(`common:downloadFilenames.${key}`), extension, parts);
}

export function buildLocalizedDownloadFilename(title: string, extension: string, parts: readonly string[] = []): string {
  if (!/^[a-z0-9]{1,10}$/i.test(extension)) throw new Error('Invalid download extension.');
  const safeParts = parts.map(part => withoutControlCharacters(part).replace(UNSAFE_CHARACTERS, '_').trim());
  const fullStem = [sanitizeWord(title), ...safeParts.filter(Boolean)].join('_');
  // Reserve space for the extension and a possible Windows device-name prefix.
  const { read } = new TextEncoder().encodeInto(fullStem, new Uint8Array(253 - extension.length));
  let stem = fullStem.slice(0, read).replace(/[. ]+$/g, '') || 'export';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  return `${stem}.${extension}`;
}

interface ProjectFilenameOptions {
  projectName: string | null | undefined;
  parts?: readonly string[];
  date?: Date;
}

/** Project and scope names use filesystem-safe ASCII without changing the source text. */
function projectFilenamePart(value: string): string {
  return sanitizeWord(value.replace(/ß/g, 'ss'))
    .replace(/[^a-z0-9._-]+/gi, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
}

/** <project>_<localized subject>[_<scope>…]_<ISO date>.<extension>. */
export function buildProjectDownloadFilename(
  t: FilenameT,
  subject: string,
  extension: string,
  { projectName, parts = [], date }: ProjectFilenameOptions,
): string {
  const name = projectFilenamePart(projectName ?? '')
    || projectFilenamePart(t('common:downloadFilenames.project'));
  const subjectPart = projectFilenamePart(subject).slice(0, 48) || 'export';
  const scope = parts.map(part => projectFilenamePart(part).slice(0, 40)).filter(Boolean).join('_').slice(0, 122);
  const suffix = [subjectPart, scope, formatIsoDate(date)].filter(Boolean);
  // Size the project name last so long names cannot consume the subject, scope, date or extension.
  const available = 253 - extension.length - suffix.join('_').length - 1;
  return buildLocalizedDownloadFilename(name.slice(0, available).replace(/[._-]+$/g, ''), extension, suffix);
}
