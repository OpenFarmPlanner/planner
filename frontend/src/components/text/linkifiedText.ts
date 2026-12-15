/**
 * Pure URL detection and shortening helpers for free-text notes (#2572).
 * Only `http:` and `https:` URLs are recognized; all other text and schemes stay plain text.
 */

export type LinkifiedSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; href: string; host: string; pdfPage: string | null };

const HTTP_URL_RE = /https?:\/\/[^\s<>"{}|\\^`[\]]+/gi;
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', '\'', '"', '»', '”', '’', ']', '}']);
const PDF_PAGE_HASH_RE = /(?:^|&)page=([1-9]\d*)(?:&|$)/i;

function trimTrailingPunctuation(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (TRAILING_PUNCTUATION.has(ch)) {
      end -= 1;
      continue;
    }
    if (ch === ')') {
      const slice = raw.slice(0, end);
      const opens = (slice.match(/\(/g) ?? []).length;
      const closes = (slice.match(/\)/g) ?? []).length;
      if (closes > opens) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

function extractPdfPage(parsed: URL): string | null {
  if (!parsed.pathname.toLowerCase().endsWith('.pdf')) return null;
  if (!parsed.hash || parsed.hash.length < 2) return null;
  const match = PDF_PAGE_HASH_RE.exec(parsed.hash.slice(1));
  return match ? match[1] : null;
}

function parseSafeHttpUrl(raw: string): { href: string; host: string; pdfPage: string | null } | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.replace(/^www\./i, '');
  if (!host) return null;
  return {
    href: raw,
    host,
    pdfPage: extractPdfPage(parsed),
  };
}

/**
 * Split plain text into alternating text and safe `http(s)` link segments.
 * Preserves all surrounding text verbatim and never links non-http(s) schemes.
 */
export function parseLinkifiedSegments(text: string): LinkifiedSegment[] {
  if (!text) return [];
  const segments: LinkifiedSegment[] = [];
  let cursor = 0;
  HTTP_URL_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = HTTP_URL_RE.exec(text)) !== null) {
    const start = match.index;
    const rawMatch = match[0];

    // Do not link URLs embedded right after an identifier or another scheme (e.g. `javascript:https://...`).
    if (start > 0 && /[\w:]/.test(text[start - 1])) {
      continue;
    }

    const { url, trailing } = trimTrailingPunctuation(rawMatch);
    const parsed = parseSafeHttpUrl(url);
    if (!parsed) {
      continue;
    }

    if (start > cursor) {
      segments.push({ kind: 'text', text: text.slice(cursor, start) });
    }
    segments.push({ kind: 'link', ...parsed });
    cursor = start + rawMatch.length - trailing.length;
  }

  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor) });
  }
  return segments;
}

/**
 * Short display label for a detected URL: hostname without `www.`, plus optional
 * localized PDF page number when `#page=N` is present.
 */
export function formatShortUrlLabel(
  segment: { host: string; pdfPage: string | null },
  formatPage?: (host: string, page: string) => string,
): string {
  if (segment.pdfPage && formatPage) {
    return formatPage(segment.host, segment.pdfPage);
  }
  return segment.host;
}
