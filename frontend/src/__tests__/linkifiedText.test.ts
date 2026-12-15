import { describe, expect, it } from 'vitest';
import { formatShortUrlLabel, parseLinkifiedSegments } from '../components/text/linkifiedText';

describe('linkifiedText (#2572)', () => {
  it('detects a PDF URL with #page=N, strips www., and preserves surrounding text', () => {
    const note = 'Anbaupraxis. Quelle: https://www.maison-artemisia.org/wp-content/uploads/2023/10/Manual_2023.pdf#page=18.';
    const segments = parseLinkifiedSegments(note);
    expect(segments).toEqual([
      { kind: 'text', text: 'Anbaupraxis. Quelle: ' },
      {
        kind: 'link',
        href: 'https://www.maison-artemisia.org/wp-content/uploads/2023/10/Manual_2023.pdf#page=18',
        host: 'maison-artemisia.org',
        pdfPage: '18',
      },
      { kind: 'text', text: '.' },
    ]);
    const link = segments[1];
    expect(link.kind).toBe('link');
    if (link.kind === 'link') {
      expect(formatShortUrlLabel(link, (host, page) => `${host}, S. ${page}`)).toBe('maison-artemisia.org, S. 18');
      expect(formatShortUrlLabel(link, (host, page) => `${host}, p. ${page}`)).toBe('maison-artemisia.org, p. 18');
    }
  });

  it('shortens non-PDF http(s) URLs to the host without www. and preserves balanced parentheses', () => {
    const note = 'Siehe (http://www.example.org/guide#page=3) und https://en.wikipedia.org/wiki/Artemisia_(genus).';
    const segments = parseLinkifiedSegments(note);
    expect(segments).toEqual([
      { kind: 'text', text: 'Siehe (' },
      { kind: 'link', href: 'http://www.example.org/guide#page=3', host: 'example.org', pdfPage: null },
      { kind: 'text', text: ') und ' },
      { kind: 'link', href: 'https://en.wikipedia.org/wiki/Artemisia_(genus)', host: 'en.wikipedia.org', pdfPage: null },
      { kind: 'text', text: '.' },
    ]);
  });

  it('never links javascript:, data:, ftp:, mailto: or scheme-prefixed strings', () => {
    const unsafe = [
      'javascript:alert(1)',
      'JAVASCRIPT:https://example.org',
      'data:text/html,<script>alert(1)</script>',
      'ftp://files.example.org/manual.pdf#page=2',
      'mailto:info@example.org',
    ];
    for (const value of unsafe) {
      expect(parseLinkifiedSegments(value)).toEqual([{ kind: 'text', text: value }]);
    }
  });

  it('extracts page numbers from multi-parameter PDF hashes and ignores non-positive pages', () => {
    const [valid] = parseLinkifiedSegments('https://docs.example.org/handbook.PDF#zoom=100&page=42&view=FitH');
    expect(valid).toEqual({
      kind: 'link',
      href: 'https://docs.example.org/handbook.PDF#zoom=100&page=42&view=FitH',
      host: 'docs.example.org',
      pdfPage: '42',
    });
    const [zero] = parseLinkifiedSegments('https://docs.example.org/handbook.pdf#page=0');
    expect(zero).toEqual({
      kind: 'link',
      href: 'https://docs.example.org/handbook.pdf#page=0',
      host: 'docs.example.org',
      pdfPage: null,
    });
  });
});
